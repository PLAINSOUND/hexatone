// Prototype: bounded shared-shift search, not independent per-note tolerance.
// Input/output are absolute cents in the same tuning frame. See B09 in
// docs/app-context.md. No clocks, voice mutation, or source-data mutation here.
import { findNearestDegree } from "../shared/input/scale-mapper.js";
import { CANONICAL_MONZO_BASIS } from "../shared/tuning/interval.js";

// Radius of a chord h1:h2:…:hn in lowest integer terms, in log2 form:
// - harmonic: (1/n)·Σ log2(hi). For an interval n/d, ½·log2(n·d), half the
//   Tenney height.
// - prime: (1/n)·Σ ½·(log2(hi) + log2(gpf(hi))), gpf the greatest prime factor:
//   each partial is weighed with its prime limit (log2_prime_limit_radius in
//   _harmonic-analysis/src/radius.py).
// Null when any note has no exact ratio (cents, edo steps, residuals).
export const CHORD_RADIUS_HARMONIC = "harmonic";
export const CHORD_RADIUS_PRIME = "prime";
const LOG2_BASIS = CANONICAL_MONZO_BASIS.map(prime => Math.log2(prime));
const monzoCache = new WeakMap();
// interval.residual: primes beyond the monzo basis (a Fraction, or null).
const hasResidual = residual => Array.isArray(residual) ? residual.some(Boolean) : residual != null;
const exactMonzo = (interval, cents) => interval?.exact && Array.isArray(interval.monzo) &&
  !hasResidual(interval.residual) &&
  // A tuning preview can retune a degree away from its stored ratio.
  !(Number.isFinite(Number(interval.cents)) && Number.isFinite(cents) &&
    Math.abs(Number(interval.cents) - cents) > 0.001) ? interval.monzo : null;
export function chordDegreeMonzos(runtime) {
  const intervals = Array.isArray(runtime?.degreeIntervals) ? runtime.degreeIntervals : null;
  const scale = runtime?.scale;
  // Keys runtimes name the equave identity equaveIdentity; workspaces, equaveInterval.
  const equave = exactMonzo(runtime?.equaveInterval ?? runtime?.equaveIdentity,
    Number(runtime?.equivInterval ?? 1200));
  if (!intervals || !equave || intervals.length !== scale?.length) return null;
  let cached = monzoCache.get(intervals);
  if (cached?.scale !== scale) {
    cached = { scale, degrees: intervals.map((interval, k) => exactMonzo(interval, scale[k])) };
    monzoCache.set(intervals, cached);
  }
  return { degrees: cached.degrees, equave };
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
export function chordHarmonicRadius(steps, runtime, measure = runtime?.chordRadius) {
  return chordRadiusScorer(runtime, measure)(steps);
}
/** A radius function for one search: each step's monzo is built once. */
function chordRadiusScorer(runtime, measure = runtime?.chordRadius) {
  const data = chordDegreeMonzos(runtime);
  if (!data) return () => null;
  const size = data.degrees.length;
  const length = Math.max(data.equave.length, ...data.degrees.map(monzo => monzo?.length ?? 0));
  const cache = new Map();
  const monzoOf = step => {
    let monzo = cache.get(step);
    if (monzo !== undefined) return monzo;
    const base = data.degrees[((step % size) + size) % size];
    const equaves = Math.floor(step / size);
    monzo = base ? Float64Array.from({ length }, (_, p) => (base[p] ?? 0) + equaves * (data.equave[p] ?? 0)) : null;
    cache.set(step, monzo);
    return monzo;
  };
  const prime = measure === CHORD_RADIUS_PRIME;
  const lowest = new Float64Array(length);
  return steps => {
    if (!steps.length) return null;
    // Partials above the chord's common root: subtract each prime's lowest exponent.
    lowest.fill(Infinity);
    for (const step of steps) {
      const monzo = monzoOf(step);
      if (!monzo) return null;
      for (let p = 0; p < length; p++) if (monzo[p] < lowest[p]) lowest[p] = monzo[p];
    }
    let total = 0;
    for (const step of steps) {
      const monzo = monzoOf(step);
      let log = 0;
      let top = 0;
      for (let p = 0; p < length; p++) {
        const exponent = monzo[p] - lowest[p];
        if (exponent > 0) { log += exponent * LOG2_BASIS[p]; top = LOG2_BASIS[p]; }
      }
      total += prime ? (log + top) / 2 : log;
    }
    return total / steps.length;
  };
}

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

// Protect Simple Ratios: a pair played within the tolerance of a simple ratio
// must stay within it. Simple: both terms' odd parts at most 7 (no 9: a
// protected 9/8 would make whole tones Pythagorean and push thirds to 81/64)
// and harmonic radius at most that of 9/8 (n·d ≤ 72), measured on the actual
// interval, so wide voicings (24/5) lose protection. Each ratio's window
// shrinks with its radius: the full tolerance up to 4/3's radius (2/1, 3/1,
// 3/2, 4/3, 4/1, 6/1), then linearly less, to none at 9/8's. The same window
// decides whether a played pair is protected and how close it must stay.
export const CHORD_PROTECT_OFF = "off";
export const CHORD_PROTECT_QUARTER = "quarter";
export const CHORD_PROTECT_THIRD = "third";
export const DEFAULT_CHORD_PROTECT = CHORD_PROTECT_QUARTER;
const SYNTONIC_COMMA = 1200 * Math.log2(81 / 80);
export function chordProtectTolerance(protect = DEFAULT_CHORD_PROTECT) {
  if (protect === CHORD_PROTECT_QUARTER) return SYNTONIC_COMMA / 4;
  if (protect === CHORD_PROTECT_THIRD) return SYNTONIC_COMMA / 3;
  return 0;
}
const oddPart = value => { while (value % 2 === 0) value /= 2; return value; };
const gcd = (a, b) => b ? gcd(b, a % b) : a;
const FULL_PROTECT_RADIUS = Math.log2(12) / 2; // 4/3
const NO_PROTECT_RADIUS = Math.log2(72) / 2; // 9/8
const PROTECTED_RATIOS = [];
for (let d = 1; d * d <= 72; d++)
  for (let n = d; n * d <= 72; n++)
    if (gcd(n, d) === 1 && oddPart(n) <= 7 && oddPart(d) <= 7) {
      const radius = Math.log2(n * d) / 2;
      const weight = Math.max(0, Math.min(1, (NO_PROTECT_RADIUS - radius) / (NO_PROTECT_RADIUS - FULL_PROTECT_RADIUS)));
      // Fifths and octaves (Auto Adapt): 2/1, 3/2, and their octave compounds, not 4/3.
      const fifthOrOctave = (d === 1 || d === 2) && (oddPart(n) === 1 || oddPart(n) === 3);
      if (weight > 0) PROTECTED_RATIOS.push({ cents: 1200 * Math.log2(n / d), weight, fifthOrOctave });
    }
PROTECTED_RATIOS.sort((x, y) => x.cents - y.cents);
// A played pair counts as near a ratio up to this much past its window:
// 1/4-comma meantone fifths lie exactly 1/4 comma from 3/2, and MTS rounding
// (about 0.006¢ a note) would otherwise put each one inside or outside at random.
const PROTECT_MARGIN = 0.05;
/**
 * The protected ratio nearest `interval` (≥ 0) within its own window
 * (`tolerance` scaled by the ratio's weight, plus PROTECT_MARGIN):
 * { cents, tolerance (the window, which the pair must keep), fifthOrOctave }; else null.
 */
export function protectedRatio(interval, tolerance) {
  if (!(tolerance > 0)) return null;
  let best = null;
  for (const { cents, weight, fifthOrOctave } of PROTECTED_RATIOS) {
    const window = tolerance * weight;
    if (Math.abs(cents - interval) <= window + PROTECT_MARGIN &&
      (best == null || Math.abs(cents - interval) < Math.abs(best.cents - interval))) {
      best = { cents, tolerance: window, fifthOrOctave };
    }
  }
  return best;
}
/** Cents of the protected ratio nearest `interval` (≥ 0), within its window; else null. */
export function protectedRatioNear(interval, tolerance) {
  return protectedRatio(interval, tolerance)?.cents ?? null;
}

// Fifths first (live Auto Adapt): a cent of excess on a 2/1 or 3/2 (or an
// octave compound) outweighs everything else; each other ratio outside its
// window counts 1, however far, so radius decides between chords breaking
// as many (a third broken by 19¢ is no better than one broken by 23¢).
const FIFTHS_FIRST_WEIGHT = 1e6;
const excessScore = (excess, fifthOrOctave, fifthsFirst) =>
  !fifthsFirst ? excess : fifthOrOctave ? excess * FIFTHS_FIRST_WEIGHT : 1;

/**
 * How far a chord's protected pairs (played near a simple ratio, Protect
 * Simple Ratios) miss the tolerance, summed in cents; 0 when all are kept.
 * `values`: the cents each note sounds at, in the same frame as `pitches`.
 * `fifthsFirst`: fifths and octaves by FIFTHS_FIRST_WEIGHT per cent, other pairs 1 each (excessScore).
 */
export function chordProtectExcess(pitches, values, protect, fifthsFirst = false) {
  const tolerance = chordProtectTolerance(protect);
  if (!(tolerance > 0)) return 0;
  let total = 0;
  for (let j = 1; j < pitches.length; j++) {
    for (let i = 0; i < j; i++) {
      const played = pitches[j] - pitches[i];
      const ratio = protectedRatio(Math.abs(played), tolerance);
      if (!ratio) continue;
      const excess = Math.abs((played < 0 ? -1 : 1) * (values[j] - values[i]) - ratio.cents) - ratio.tolerance;
      if (excess > 1e-7) total += excessScore(excess, ratio.fifthOrOctave, fifthsFirst);
    }
  }
  return total;
}

/**
 * Pairs [i, j] played near 2/1 or 3/2 (or an octave compound of either) that
 * sound outside their Protect Simple Ratios window: false octaves and fifths.
 */
export function chordFalseFifthsOctaves(pitches, values, protect) {
  const tolerance = chordProtectTolerance(protect);
  const found = [];
  if (!(tolerance > 0)) return found;
  for (let j = 1; j < pitches.length; j++) {
    for (let i = 0; i < j; i++) {
      const played = pitches[j] - pitches[i];
      const ratio = protectedRatio(Math.abs(played), tolerance);
      if (!ratio?.fifthOrOctave) continue;
      if (Math.abs((played < 0 ? -1 : 1) * (values[j] - values[i]) - ratio.cents) - ratio.tolerance > 1e-7) found.push([i, j]);
    }
  }
  return found;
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
// Adapt's choice); it is always a candidate. Protect Simple Ratios outranks
// Stability: a chord keeping protected pairs within tolerance wins even if it
// moves a sounding note further. `soundingCents`, when given,
// names each note's anchor in cents instead (null: not anchored), for anchors
// that lie off the scale's keys. `holdCents`, when given, is the limit in
// cents instead of Stability's (live Auto Adapt). Over the search budget (or for one note)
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
  // Ranking: `limits` first, then protected pairs within tolerance (Protect
  // Simple Ratios outranks Stability and radius), then Stability's limit,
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
  const seen = new Set([baseline.join(",")]);
  const consider = (candidate, values) => {
    const fits = fitsLimits(values);
    if (bestFits && !fits) return;
    const excess = excessOf(values);
    if (fits === bestFits && excess > bestExcess + 1e-7) return;
    const held = holds(candidate);
    const cost = score(values);
    const radius = radiusOf(candidate);
    const wins = fits !== bestFits ? fits : excess < bestExcess - 1e-7 ? true
      : held !== bestHolds ? held
        // A chord with a radius outranks one without (a cents-only degree), so
        // mixed tunings rank the same whatever order candidates come in.
        : (radius == null) !== (bestRadius == null) ? radius != null
          : radius != null && Math.abs(radius - bestRadius) > 1e-9
            ? radius < bestRadius : cost < bestScore - 1e-7;
    if (wins) {
      best = [...candidate]; bestScore = cost; bestRadius = radius; bestExcess = excess; bestHolds = held; bestFits = fits;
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
  const deviation = clampChordDrift(runtime?.chordIntervalDeviation ?? 0);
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
