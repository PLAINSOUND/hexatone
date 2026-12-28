// Chord search: places a chord's played pitches on scale steps, as a whole
// within Chord Drift (and Interval Deviation), ranked by limits, Protect
// Simple Ratios, Stability, radius, then interval cost. Shared by the
// Sequencer's Snap (palette and Sequencer) and live MIDI Snap.
// Input/output are absolute cents in the same tuning frame. No clocks, voice
// mutation, or source-data mutation here. See B09 in docs/app-context.md.
import { findNearestDegree } from "../../input/scale-mapper.js";
import { CHORD_RADIUS_HARMONIC, chordRadiusScorer, hasResidual } from "./radius.js";
import { DEFAULT_CHORD_PROTECT, chordProtectTolerance, excessScore, protectedRatio } from "./protect.js";

export const DEFAULT_CHORD_DRIFT = 33;
export const MAX_CHORD_STABILITY = 1;
export function clampChordStability(value) {
  const number = Number(value);
  // Whole percent: stable as a cache key.
  return Number.isFinite(number) ? Math.round(Math.max(0, Math.min(MAX_CHORD_STABILITY, number)) * 100) / 100 : 0;
}
export const MAX_CHORD_DRIFT = 66;
export function clampChordDrift(value) {
  const number = Number(value);
  // Tenths of a cent: fine enough for the fader, stable as a cache key.
  return Number.isFinite(number)
    ? Math.round(Math.max(0, Math.min(MAX_CHORD_DRIFT, number)) * 10) / 10
    : DEFAULT_CHORD_DRIFT;
}

/** Plain data for the chord search (worker messages): no class instances. */
export function chordSearchRuntime(runtime) {
  const plain = interval => interval ? {
    exact: !!interval.exact, cents: Number(interval.cents),
    monzo: Array.isArray(interval.monzo) ? [...interval.monzo] : null,
    residual: hasResidual(interval.residual) ? [1] : null,
  } : null;
  return {
    scale: [...runtime.scale], equivInterval: runtime.equivInterval ?? 1200,
    chordRadius: runtime.chordRadius ?? CHORD_RADIUS_HARMONIC,
    chordProtect: runtime.chordProtect ?? DEFAULT_CHORD_PROTECT,
    chordIntervalDeviation: clampChordDrift(runtime.chordIntervalDeviation ?? 0),
    degreeIntervals: Array.isArray(runtime.degreeIntervals) ? runtime.degreeIntervals.map(plain) : null,
    equaveInterval: plain(runtime.equaveInterval ?? runtime.equaveIdentity),
  };
}

function intervalWeight(interval, heldPair) {
  const simple = [0, 1200, 1200 * Math.log2(3 / 2), 1200 * Math.log2(4 / 3)];
  const reduced = Math.abs(interval) % 1200;
  const distance = Math.min(...simple.map(target => Math.abs(reduced - target)));
  return (distance <= 15 ? 3 : 1) * (heldPair ? 2 : 1);
}

// The sweep tries one shift per gap between breakpoints: about
// 2·drift·scaleLength/equave + 2 per note. Each try places and scores the chord
// (n degree lookups, n² pair errors, n-note radius). Measured on Tree (81) and
// 311edo, the limit keeps the worst accepted search near 3 ms, since live MIDI
// runs it synchronously on note-on.
export const CHORD_SEARCH_MAX_NOTES = 32;
export const CHORD_SEARCH_MAX_SCALE = 512;
// Interval Deviation search: placements tried before keeping the shared shift's choice.
const CHORD_DEVIATION_VISITS = 150000;
// A crossing or collapse of distinct played pitches outweighs any Interval Deviation excess.
export const PITCH_ORDER_BREAK = 1e6;
export function chordSearchWithinBudget(noteCount, scaleLength, drift, equave = 1200) {
  const allowance = clampChordDrift(drift);
  if (!(allowance > 0) || noteCount < 2 || noteCount > CHORD_SEARCH_MAX_NOTES ||
      !(scaleLength > 0) || scaleLength > CHORD_SEARCH_MAX_SCALE) return false;
  const span = Number(equave) > 0 ? Number(equave) : 1200;
  const tries = noteCount * (2 * allowance * scaleLength / span + 2) + 1;
  return tries * noteCount * (noteCount + 24) <= 200000;
}

// fixed[i], when given, keeps note i on that step (live input: notes already
// sounding); only the other notes are searched.
//
// The searched notes move together: a shared shift within ±drift, each note
// then taking its nearest key. With Interval Deviation
// (runtime.chordIntervalDeviation, cents), any chord whose intervals each move
// at most that much from the intervals played is a candidate too; 0 adds
// none. Limits:
// - the searched notes' mean movement from their played pitches is at most
//   the drift;
// - Protect Simple Ratios: a pair played near a simple ratio stays near it
//   (runtime.chordFifthsFirst: fifths and octaves before the other ratios);
// - no new crossing or collapse of distinct played pitches.
// The nearest-key chord always passes: where it already exceeds a limit, that
// limit becomes its excess. A larger drift only adds candidates. Among the
// chords that pass, the lowest radius (runtime.chordRadius: harmonic or prime)
// wins, and any chord with a radius beats one touching a cents-only degree;
// the interval-matching cost decides between equal radii, and decides alone
// when the tuning has no exact ratios. The result depends only on the
// arguments.
//
// Stability (runtime.chordStability, 0–1; live All Notes Adapt): sounding[i]
// is the step note i sounds on now. Above 0, no sounding note may move more
// than (1 − stability)·MAX_CHORD_DRIFT cents from its key: 66¢ at 0.01, none
// at 1. `stay`, when given, is the chord that moves none of them (New Notes
// Adapt's choice); it is always a candidate. The limit is absolute: a chord
// keeping it beats any that breaks it, whatever Chord Drift's `limits` or
// Protect Simple Ratios prefer. Next, Interval Deviation and pitch order: a
// chord keeping every interval with a searched note within the deviation, and
// distinct played pitches apart and in order, beats one that does not (the
// nearest keys and a shared shift can break them); with none, the least
// violation. `soundingCents`, when given,
// names each note's anchor in cents instead (null: not anchored), for anchors
// that lie off the scale's keys. `holdCents`, when given, is the limit in
// cents instead of Stability's (live Auto Adapt), ranked after `limits` and
// Protect Simple Ratios. Over the search budget (or for one note)
// the nearest keys are returned, or `stay` when they break Stability's limit.
//
// `limits` ({ mean, note }, cents; live modulation frames): the searched
// notes' mean movement must stay within `mean` (in place of the relaxed
// limit above) and each one's within `note`. A chord within them outranks
// any chord outside, before Protect Simple Ratios; the nearest keys may still
// lie outside, so the caller checks the result.
export function chooseChordSteps(pitches, runtime, drift = DEFAULT_CHORD_DRIFT, held = [], fixed = [],
  { sounding = [], soundingCents = null, stay = null, limits = null, holdCents = null } = {}) {
  const { scale, equivInterval: equave = 1200 } = runtime;
  const nearest = pitch => findNearestDegree(pitch, scale, equave).steps;
  const cents = steps => Math.floor(steps / scale.length) * equave +
    scale[((steps % scale.length) + scale.length) % scale.length];
  const keep = i => Number.isFinite(fixed[i]) ? fixed[i] : null;
  const baseline = pitches.map((pitch, i) => keep(i) ?? nearest(pitch));
  const allowance = clampChordDrift(drift);
  const stability = clampChordStability(runtime?.chordStability);
  const holdLimit = Number.isFinite(holdCents) ? holdCents + 1e-7
    : stability > 0 ? (1 - stability) * MAX_CHORD_DRIFT + 1e-7 : Infinity;
  const anchors = pitches.map((_, i) => soundingCents
    ? (Number.isFinite(soundingCents[i]) ? soundingCents[i] : null)
    : Number.isFinite(sounding[i]) ? cents(sounding[i]) : null);
  const holds = candidate => candidate.every((step, i) => anchors[i] == null ||
    Math.abs(cents(step) - anchors[i]) <= holdLimit);
  // Stability (not Auto's holdCents) is absolute: it outranks everything else.
  const holdsFirst = !Number.isFinite(holdCents) && stability > 0;
  const n = pitches.length;
  const stays = Array.isArray(stay) && stay.length === n && stay.every(Number.isFinite);
  // Bound cold-cache work on large chords/scales; ordinary Snap is the fallback.
  // At zero, preserve the exact existing nearest-degree tie behaviour.
  if (!chordSearchWithinBudget(n, scale.length, allowance, equave))
    return stays && !holds(baseline) ? [...stay] : baseline;
  const baseCents = baseline.map(cents);
  const weights = pitches.map((pitch, i) => pitches.map((other, j) =>
    intervalWeight(pitch - other, held[i] && held[j])));
  const free = pitches.map((_, i) => i).filter(i => keep(i) == null);
  const meanMove = values => free.reduce((sum, i) => sum + values[i] - pitches[i], 0) / free.length;
  const meanLimit = (limits ? limits.mean : Math.max(allowance, Math.abs(meanMove(baseCents)))) + 1e-7;
  const noteLimit = limits ? limits.note + 1e-7 : Infinity;
  const fitsLimits = values => !limits || !free.length ||
    (Math.abs(meanMove(values)) <= meanLimit && free.every(i => Math.abs(values[i] - pitches[i]) <= noteLimit));
  const tolerance = chordProtectTolerance(runtime?.chordProtect);
  const pairs = [];
  // Every protected pair, fixed ones included, for the excess.
  const protectedPairs = [];
  for (let j = 1; j < n; j++) {
    for (let i = 0; i < j; i++) {
      const played = pitches[j] - pitches[i];
      const sign = played < 0 ? -1 : 1;
      const ratio = protectedRatio(Math.abs(played), tolerance);
      if (ratio) protectedPairs.push({ i, j, sign, target: ratio.cents, window: ratio.tolerance, fifthOrOctave: ratio.fifthOrOctave });
      if (keep(i) != null && keep(j) != null) continue;
      const target = ratio?.cents ?? null;
      pairs.push({
        i, j, sign, target,
        guardLimit: target == null ? Infinity
          : Math.max(ratio.tolerance, Math.abs(sign * (baseCents[j] - baseCents[i]) - target)) + 1e-7,
        // Do not create a new crossing or collapse distinct source pitches.
        rising: played > 1e-7 ? 1 : played < -1e-7 ? -1 : 0,
      });
    }
  }
  const pairFits = ({ i, j, sign, target, guardLimit, rising }, values) => {
    const interval = values[j] - values[i];
    if (rising > 0 && interval <= 1e-7) return false;
    if (rising < 0 && interval >= -1e-7) return false;
    return target == null || Math.abs(sign * interval - target) <= guardLimit;
  };
  const allowed = values => Math.abs(meanMove(values)) <= meanLimit &&
    pairs.every(pair => pairFits(pair, values));
  const deviation = clampChordDrift(runtime?.chordIntervalDeviation ?? 0);
  // How far a chord breaks Interval Deviation and pitch order, over the pairs
  // with a searched note: each crossing or collapse of distinct played pitches
  // counts PITCH_ORDER_BREAK, each interval its cents past the deviation (off at 0).
  const violationOf = values => {
    let total = 0;
    for (const { i, j, rising } of pairs) {
      const interval = values[j] - values[i];
      if ((rising > 0 && interval <= 1e-7) || (rising < 0 && interval >= -1e-7)) total += PITCH_ORDER_BREAK;
      if (deviation > 0) {
        const past = Math.abs((values[j] - pitches[j]) - (values[i] - pitches[i])) - deviation;
        if (past > 1e-7) total += past;
      }
    }
    return total;
  };
  const score = values => {
    const movements = values.map((value, i) => value - pitches[i]);
    const mean = movements.reduce((sum, value) => sum + value, 0) / n;
    let cost = mean * mean * 0.1;
    for (let i = 0; i < n; i++) {
      // Prefer a common displacement; do not reward individual wandering.
      cost += (movements[i] - mean) ** 2 * 0.1;
      for (let j = 0; j < i; j++) {
        const error = (values[i] - values[j]) - (pitches[i] - pitches[j]);
        cost += weights[i][j] * error * error;
      }
    }
    return cost;
  };
  const radiusOf = chordRadiusScorer(runtime);
  // Ranking: Stability's limit first (absolute), then Interval Deviation and
  // pitch order (violationOf), then `limits`, then
  // protected pairs within tolerance, then Auto Adapt's `holdCents` limit,
  // then the lowest radius, then the interval-matching cost.
  // As chordProtectExcess, from the pairs found above.
  const fifthsFirst = !!runtime?.chordFifthsFirst;
  const excessOf = values => {
    let total = 0;
    for (const { i, j, sign, target, window, fifthOrOctave } of protectedPairs) {
      const excess = Math.abs(sign * (values[j] - values[i]) - target) - window;
      if (excess > 1e-7) total += excessScore(excess, fifthOrOctave, fifthsFirst);
    }
    return total;
  };
  let best = baseline;
  let bestFits = fitsLimits(baseCents);
  let bestScore = score(baseCents);
  let bestRadius = radiusOf(baseline);
  let bestExcess = excessOf(baseCents);
  let bestHolds = holds(baseline);
  let bestViolation = violationOf(baseCents);
  const seen = new Set([baseline.join(",")]);
  const consider = (candidate, values) => {
    const held = holds(candidate);
    if (holdsFirst && bestHolds && !held) return;
    // Stability's limit first: a chord keeping it beats any that breaks it.
    // Then Interval Deviation and pitch order (the least violation).
    const violation = violationOf(values);
    if (!(holdsFirst && held && !bestHolds) && violation > bestViolation + 1e-7) return;
    const first = (holdsFirst && held && !bestHolds) || violation < bestViolation - 1e-7;
    const fits = fitsLimits(values);
    if (!first && bestFits && !fits) return;
    const excess = excessOf(values);
    if (!first && fits === bestFits && excess > bestExcess + 1e-7) return;
    const cost = score(values);
    const radius = radiusOf(candidate);
    const wins = first ? true : fits !== bestFits ? fits : excess < bestExcess - 1e-7 ? true
      : held !== bestHolds ? held
        // A chord with a radius outranks one without (a cents-only degree), so
        // mixed tunings rank the same whatever order candidates come in.
        : (radius == null) !== (bestRadius == null) ? radius != null
          : radius != null && Math.abs(radius - bestRadius) > 1e-9
            ? radius < bestRadius : cost < bestScore - 1e-7;
    if (wins) {
      best = [...candidate]; bestScore = cost; bestRadius = radius; bestExcess = excess; bestHolds = held; bestFits = fits;
      bestViolation = violation;
    }
  };
  if (stays && stay.join(",") !== baseline.join(",")) {
    seen.add(stay.join(","));
    consider(stay, stay.map(cents));
  }
  // Breakpoint sweep: a note changes key only where the shift carries it past
  // the midpoint of two neighbouring degrees. Between neighbouring breakpoints
  // the chord's keys are fixed, so one shift per gap reaches every chord a
  // shared shift can reach, however close the breakpoints lie.
  const breakpoints = [];
  for (const i of free) {
    for (let step = nearest(pitches[i] - allowance) - 1; ; step++) {
      const shift = (cents(step) + cents(step + 1)) / 2 - pitches[i];
      if (shift >= allowance) break;
      if (shift > -allowance) breakpoints.push(shift);
    }
  }
  const edges = [-allowance, ...breakpoints.sort((x, y) => x - y), allowance]
    .filter((edge, i, list) => i === 0 || edge - list[i - 1] > 1e-9);
  // Search outward from no shift, downward first on equal distance.
  const shifts = edges.slice(1).map((edge, i) => (edges[i] + edge) / 2)
    .sort((x, y) => Math.abs(x) - Math.abs(y) || x - y);
  for (const shift of shifts) {
    const candidate = pitches.map((pitch, i) => keep(i) ?? nearest(pitch + shift));
    const key = candidate.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    const values = candidate.map(cents);
    if (allowed(values)) consider(candidate, values);
  }
  if (!(deviation > 0) || !free.length) return best;
  // Interval Deviation: notes placed one at a time, each key within
  // drift + deviation of its played pitch; a branch ends as soon as two notes'
  // movements differ by more than the deviation (an interval moved that far),
  // or a pair breaks Protect Simple Ratios or crosses.
  const reach = allowance + deviation;
  const lists = pitches.map((pitch, i) => {
    if (keep(i) != null) return [keep(i)];
    const list = [];
    for (let step = nearest(pitch - reach) - 1; cents(step) <= pitch + reach + 1e-7; step++)
      if (Math.abs(cents(step) - pitch) <= reach + 1e-7) list.push(step);
    return list.sort((x, y) => Math.abs(cents(x) - pitch) - Math.abs(cents(y) - pitch) || x - y);
  });
  const pairsAt = pitches.map(() => []);
  for (const pair of pairs) pairsAt[pair.j].push(pair);
  const later = pitches.map((_, k) => free.filter(i => i > k).length);
  const steps = new Array(n);
  const values = new Array(n);
  const moves = new Array(n);
  const visitLimit = Math.floor(CHORD_DEVIATION_VISITS / (n + 8));
  let visits = 0;
  let moved = 0;
  const visit = k => {
    if (k === n) {
      const key = steps.join(",");
      if (!seen.has(key) && Math.abs(moved / free.length) <= meanLimit) { seen.add(key); consider(steps, values); }
      return true;
    }
    for (const step of lists[k]) {
      if (++visits > visitLimit) return false;
      steps[k] = step;
      values[k] = cents(step);
      moves[k] = values[k] - pitches[k];
      const own = keep(k) == null ? moves[k] : 0;
      // The free notes still to place can pull the mean back by at most their reach.
      if (Math.abs(moved + own) - reach * later[k] > meanLimit * free.length) continue;
      let fits = true;
      for (let i = 0; i < k && fits; i++)
        if ((keep(i) == null || keep(k) == null) && Math.abs(moves[k] - moves[i]) > deviation + 1e-7) fits = false;
      if (!fits || !pairsAt[k].every(pair => pairFits(pair, values))) continue;
      moved += own;
      const done = visit(k + 1);
      moved -= own;
      if (!done) return false;
    }
    return true;
  };
  // Too many combinations: the best chord found before the visit limit stands
  // (a count, so the same arguments give the same result).
  visit(0);
  return best;
}
