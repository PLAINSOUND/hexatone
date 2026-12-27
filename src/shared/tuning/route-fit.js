// Whether the routes saved in the HISTORY palette still fit the scale.
//
// A route names a source and a target degree and the transposition between
// them: transpositionDeltaCents (or, failing that, transpositionRatioText),
// the source degree's pitch less the target's, plus whole equaves. A route
// fits while both degrees exist and the scale still has that interval
// between them. Editing a degree's pitch, or adding or removing degrees,
// can break that: the route then needs to be changed or deleted.

import { routeTranspositionDeltaCents } from "./modulation-frame-runtime.js";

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

/**
 * How `entry` fits `workspace`: { fits: true } or { fits: false, reason,
 * storedCents, currentCents, targets }. reason "missing_degree": a degree is
 * not in the scale; "interval_changed": both are, but their interval is not
 * the stored one. currentCents: the transposition the route's degrees give
 * now (null if a degree is missing). targets: degrees that, from the same
 * source, give the stored transposition (empty if the source is missing).
 */
export function routeFit(entry, workspace, tolerance = ROUTE_FIT_TOLERANCE_CENTS) {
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
  if (!misses(source - target)) return { fits: true };
  return { fits: false, reason: "interval_changed", storedCents: stored, currentCents: source - target, targets };
}

/**
 * `entry` pointed at `targetDegree` of `workspace`, from its source degree,
 * at count 0: the transposition is the interval the scale has between the
 * two, in the equave nearest the stored one (exactly the stored one for a
 * degree from routeFit's targets). The key step to the target
 * (deltaRSteps·rSteps + deltaDrSteps·drSteps = target − source + equaves ·
 * degrees) is the one of that size nearest the stored one, so Fixed Layout
 * lands on the new target. `layout`: { rSteps, drSteps }. Null if a degree
 * is missing.
 */
export function refitRoute(entry, targetDegree, workspace, layout = {}) {
  const source = degreeCents(workspace, entry?.sourceDegree);
  const target = degreeCents(workspace, targetDegree);
  const equave = Number(workspace?.baseScale?.equaveCents);
  const degreeCount = workspace?.slots?.length ?? 0;
  if (source === null || target === null || !Number.isFinite(equave) || equave <= 0 || degreeCount < 1) return null;
  const stored = routeTranspositionDeltaCents(entry);
  const equaves = Number.isFinite(stored) ? Math.round((source - target - stored) / equave) : 0;
  const { transpositionRatioText: _ratio, ...rest } = entry;
  const next = {
    ...rest,
    targetDegree,
    count: 0,
    transpositionDeltaCents: source - target - equaves * equave,
  };
  // The ratio still names the interval only when the interval is the stored one.
  if (_ratio && Number.isFinite(stored) && Math.abs(next.transpositionDeltaCents - stored) <= ROUTE_FIT_TOLERANCE_CENTS) {
    next.transpositionRatioText = _ratio;
  }
  const r = Math.trunc(Number(layout.rSteps));
  const dr = Math.trunc(Number(layout.drSteps));
  if (!r && !dr) return next;
  const steps = targetDegree - entry.sourceDegree + equaves * degreeCount;
  const fromR = Number.isFinite(entry.deltaRSteps) ? entry.deltaRSteps : 0;
  const fromDr = Number.isFinite(entry.deltaDrSteps) ? entry.deltaDrSteps : 0;
  let best = null;
  const span = Math.max(degreeCount, Math.abs(steps)) + 2;
  for (let x = -span; x <= span; x += 1) for (let y = -span; y <= span; y += 1) {
    if (x * r + y * dr !== steps) continue;
    const distance = Math.hypot(x - fromR, y - fromDr) * 1e3 + Math.hypot(x, y);
    if (!best || distance < best.distance) best = { x, y, distance };
  }
  if (best) {
    next.deltaRSteps = best.x;
    next.deltaDrSteps = best.y;
  }
  return next;
}

/** The routes of `library` that no longer fit, each { index, entry, ...routeFit }. */
export function unfitRoutes(library, workspace, tolerance = ROUTE_FIT_TOLERANCE_CENTS) {
  return (Array.isArray(library) ? library : []).flatMap((entry, index) => {
    const fit = routeFit(entry, workspace, tolerance);
    return fit.fits ? [] : [{ index, entry, ...fit }];
  });
}
