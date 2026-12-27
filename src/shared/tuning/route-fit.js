// Whether the routes saved in the HISTORY palette still fit the scale and
// the layout.
//
// A route names a source and a target degree and the transposition between
// them: transpositionDeltaCents (or, failing that, transpositionRatioText),
// the source degree's pitch less the target's, plus whole equaves. It also
// stores the key step from source to target (deltaRSteps, deltaDrSteps),
// which Fixed Do / Moveable Layout moves the layout by. A route fits while
// both degrees exist, the scale still has that interval between them, and
// the key step still reaches the target: deltaRSteps·rSteps +
// deltaDrSteps·drSteps = target − source + equaves · degrees. Editing a
// degree's pitch, adding or removing degrees, or changing the layout's
// steps can break that.

import { routeTranspositionDeltaCents } from "./modulation-frame-runtime.js";
import { keyStepNear } from "./key-steps.js";

// Cents within which an edited degree still counts as the same interval.
export const ROUTE_FIT_TOLERANCE_CENTS = 0.01;

function equaveRemainder(cents, equave) {
  const reduced = ((cents % equave) + equave) % equave;
  return Math.min(reduced, equave - reduced);
}

function degreeCents(workspace, degree) {
  const slot = workspace?.slots?.[degree];
  return Number.isFinite(slot?.cents) ? slot.cents : null;
}

function layoutSteps(layout) {
  const r = Math.trunc(Number(layout?.rSteps));
  const dr = Math.trunc(Number(layout?.drSteps));
  return Number.isFinite(r) && Number.isFinite(dr) && (r || dr) ? { r, dr } : null;
}

// The equaves between the route's stored transposition and the scale's interval.
function equavesOf(source, target, stored, equave) {
  return Number.isFinite(stored) ? Math.round((source - target - stored) / equave) : 0;
}

/**
 * How `entry` fits `workspace` and `layout` ({ rSteps, drSteps }; without
 * one the key step is not checked): { fits: true } or { fits: false,
 * reason, storedCents, currentCents, targets }.
 * - "missing_degree": a degree is not in the scale.
 * - "interval_changed": both are, but their interval is not the stored one.
 * - "geometry_changed": the interval is right, but the key step no longer
 *   reaches the target; `repair` is the route with the key step that does
 *   (null if the layout has none).
 * currentCents: the transposition the route's degrees give now (null if a
 * degree is missing). targets: degrees that, from the same source, give the
 * stored transposition (empty if the source is missing).
 */
export function routeFit(entry, workspace, layout = null, tolerance = ROUTE_FIT_TOLERANCE_CENTS) {
  const equave = Number(workspace?.baseScale?.equaveCents);
  const degreeCount = workspace?.slots?.length ?? 0;
  const stored = routeTranspositionDeltaCents(entry);
  const source = degreeCents(workspace, entry?.sourceDegree);
  const target = degreeCents(workspace, entry?.targetDegree);
  // Without a stored interval only the degrees themselves can be checked.
  if (!Number.isFinite(stored) || !Number.isFinite(equave) || equave <= 0) {
    return source !== null && target !== null
      ? { fits: true }
      : { fits: false, reason: "missing_degree", storedCents: null, currentCents: null, targets: [] };
  }
  const misses = cents => equaveRemainder(cents - stored, equave) > tolerance;
  const targets = [];
  if (source !== null) {
    for (let degree = 0; degree < degreeCount; degree += 1) {
      const cents = degreeCents(workspace, degree);
      if (cents !== null && !misses(source - cents)) targets.push(degree);
    }
  }
  if (source === null || target === null) {
    return { fits: false, reason: "missing_degree", storedCents: stored, currentCents: null, targets };
  }
  if (misses(source - target)) {
    return { fits: false, reason: "interval_changed", storedCents: stored, currentCents: source - target, targets };
  }
  const steps = layoutSteps(layout);
  if (steps && Number.isFinite(entry.deltaRSteps) && Number.isFinite(entry.deltaDrSteps)) {
    const wanted = entry.targetDegree - entry.sourceDegree + equavesOf(source, target, stored, equave) * degreeCount;
    if (entry.deltaRSteps * steps.r + entry.deltaDrSteps * steps.dr !== wanted) {
      return { fits: false, reason: "geometry_changed", storedCents: stored, currentCents: source - target, targets,
        repair: refitRoute(entry, entry.targetDegree, workspace, layout) };
    }
  }
  return { fits: true };
}

/**
 * `entry` pointed at `targetDegree` of `workspace`, from its source degree,
 * at count 0: the transposition is the interval the scale has between the
 * two, in the equave nearest the stored one (exactly the stored one for a
 * degree from routeFit's targets). With a `layout` ({ rSteps, drSteps }),
 * the key step is the one nearest the stored one that reaches the target,
 * so Fixed Layout lands on it. Null if a degree is missing, or if the
 * layout has no key step to the target.
 */
export function refitRoute(entry, targetDegree, workspace, layout = null) {
  const source = degreeCents(workspace, entry?.sourceDegree);
  const target = degreeCents(workspace, targetDegree);
  const equave = Number(workspace?.baseScale?.equaveCents);
  const degreeCount = workspace?.slots?.length ?? 0;
  if (source === null || target === null || !Number.isFinite(equave) || equave <= 0 || degreeCount < 1) return null;
  const stored = routeTranspositionDeltaCents(entry);
  const equaves = equavesOf(source, target, stored, equave);
  const { transpositionRatioText: ratio, ...rest } = entry;
  const next = {
    ...rest,
    targetDegree,
    count: 0,
    transpositionDeltaCents: source - target - equaves * equave,
  };
  // The ratio still names the interval only when the interval is the stored one.
  if (ratio && Number.isFinite(stored) && Math.abs(next.transpositionDeltaCents - stored) <= ROUTE_FIT_TOLERANCE_CENTS) {
    next.transpositionRatioText = ratio;
  }
  const steps = layoutSteps(layout);
  if (!steps) return next;
  const near = {
    x: Number.isFinite(entry.deltaRSteps) ? entry.deltaRSteps : 0,
    y: Number.isFinite(entry.deltaDrSteps) ? entry.deltaDrSteps : 0,
  };
  const step = keyStepNear(targetDegree - entry.sourceDegree + equaves * degreeCount, steps.r, steps.dr, near);
  if (!step) return null;
  next.deltaRSteps = step.x;
  next.deltaDrSteps = step.y;
  return next;
}

/** The routes of `library` that no longer fit, each { index, entry, ...routeFit }. */
export function unfitRoutes(library, workspace, layout = null, tolerance = ROUTE_FIT_TOLERANCE_CENTS) {
  return (Array.isArray(library) ? library : []).flatMap((entry, index) => {
    const fit = routeFit(entry, workspace, layout, tolerance);
    return fit.fits ? [] : [{ index, entry, ...fit }];
  });
}

/**
 * Where each degree of `before` went in `after` (two workspaces of one
 * edit): { moved: Map(old degree → new degree), lost: Set(old degrees) }.
 * A degree moved when `after` has its pitch on exactly one degree (or on
 * several, its own number among them). A degree whose pitch is gone was
 * changed when the scale kept its length, and is lost (removed) when it did not.
 */
export function degreeMoves(before, after, tolerance = ROUTE_FIT_TOLERANCE_CENTS) {
  const moved = new Map();
  const lost = new Set();
  const oldCount = before?.slots?.length ?? 0;
  const newCount = after?.slots?.length ?? 0;
  for (let degree = 0; degree < oldCount; degree += 1) {
    const cents = degreeCents(before, degree);
    const matches = [];
    for (let next = 0; next < newCount; next += 1) {
      const nextCents = degreeCents(after, next);
      if (cents !== null && nextCents !== null && Math.abs(nextCents - cents) <= tolerance) matches.push(next);
    }
    if (matches.length === 1) moved.set(degree, matches[0]);
    else if (matches.includes(degree)) moved.set(degree, degree);
    else if (!matches.length && newCount !== oldCount) lost.add(degree);
  }
  return { moved, lost };
}

/**
 * The routes of `library`, fitting `before`, that a scale edit leading to
 * `after` moves: { replacements: [{ index, entry }], missing: [{ index,
 * entry }] }. A route whose two pitches are both still in the scale follows
 * them to their new degrees (count kept; with a `layout`, the key step found
 * again). A route that lost a degree is missing: its source follows its
 * pitch if it can, and it waits for a new target or deletion. A route whose
 * degree was changed is left as it is: routeFit then finds its interval changed.
 */
export function remapRoutes(library, before, after, layout = null, tolerance = ROUTE_FIT_TOLERANCE_CENTS) {
  const { moved, lost } = degreeMoves(before, after, tolerance);
  const replacements = [];
  const missing = [];
  (Array.isArray(library) ? library : []).forEach((entry, index) => {
    if (!routeFit(entry, before, null, tolerance).fits) return;
    const source = moved.get(entry.sourceDegree);
    const target = moved.get(entry.targetDegree);
    if (source !== undefined && target !== undefined) {
      if (source === entry.sourceDegree && target === entry.targetDegree) return;
      const next = { ...entry, sourceDegree: source, targetDegree: target };
      const refit = layout ? refitRoute(next, target, after, layout) : null;
      replacements.push({ index, entry: refit ? { ...refit, count: entry.count ?? 0 } : next });
    } else if (lost.has(entry.sourceDegree) || lost.has(entry.targetDegree)) {
      const next = source !== undefined && source !== entry.sourceDegree ? { ...entry, sourceDegree: source } : null;
      if (next) replacements.push({ index, entry: next });
      missing.push({ index, entry: next ?? entry });
    }
  });
  return { replacements, missing };
}

// A route as the palette names it, to remember which ones lost a degree.
export const routeKey = entry =>
  `${entry?.sourceDegree}:${entry?.targetDegree}:${entry?.transpositionDeltaCents ?? entry?.transpositionRatioText ?? ""}`;
