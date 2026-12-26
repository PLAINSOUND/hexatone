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
function degreeMonzos(runtime) {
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
    degreeIntervals: Array.isArray(runtime.degreeIntervals) ? runtime.degreeIntervals.map(plain) : null,
    equaveInterval: plain(runtime.equaveInterval ?? runtime.equaveIdentity),
  };
}
export function chordHarmonicRadius(steps, runtime, measure = runtime?.chordRadius) {
  const data = degreeMonzos(runtime);
  if (!data || !steps.length) return null;
  const size = data.degrees.length;
  const monzos = [];
  for (const step of steps) {
    const degree = ((step % size) + size) % size;
    const base = data.degrees[degree];
    if (!base) return null;
    const equaves = Math.floor(step / size);
    const length = Math.max(base.length, data.equave.length);
    monzos.push(Array.from({ length }, (_, p) => (base[p] ?? 0) + equaves * (data.equave[p] ?? 0)));
  }
  // Partials above the chord's common root: subtract each prime's lowest exponent.
  const length = Math.max(...monzos.map(monzo => monzo.length));
  const lowest = Array.from({ length }, (_, p) => Math.min(...monzos.map(monzo => monzo[p] ?? 0)));
  const prime = measure === CHORD_RADIUS_PRIME;
  let total = 0;
  for (const monzo of monzos) {
    let log = 0;
    let top = 0;
    for (let p = 0; p < length; p++) {
      const exponent = (monzo[p] ?? 0) - lowest[p];
      if (exponent > 0) { log += exponent * LOG2_BASIS[p]; top = LOG2_BASIS[p]; }
    }
    total += prime ? (log + top) / 2 : log;
  }
  return total / monzos.length;
}

export const DEFAULT_CHORD_DRIFT = 33;
export const MAX_CHORD_DRIFT = 66;
export function clampChordDrift(value) {
  const number = Number(value);
  // Tenths of a cent: fine enough for the fader, stable as a cache key.
  return Number.isFinite(number)
    ? Math.round(Math.max(0, Math.min(MAX_CHORD_DRIFT, number)) * 10) / 10
    : DEFAULT_CHORD_DRIFT;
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
export function chooseChordSteps(pitches, runtime, drift = DEFAULT_CHORD_DRIFT, held = [], fixed = []) {
  const { scale, equivInterval: equave = 1200 } = runtime;
  const nearest = pitch => findNearestDegree(pitch, scale, equave).steps;
  const cents = steps => Math.floor(steps / scale.length) * equave +
    scale[((steps % scale.length) + scale.length) % scale.length];
  const keep = i => Number.isFinite(fixed[i]) ? fixed[i] : null;
  const baseline = pitches.map((pitch, i) => keep(i) ?? nearest(pitch));
  const allowance = clampChordDrift(drift);
  // Bound cold-cache work on large chords/scales; ordinary Snap is the fallback.
  // At zero, preserve the exact existing nearest-degree tie behaviour.
  if (!chordSearchWithinBudget(pitches.length, scale.length, allowance, equave))
    return baseline;
  const baseCents = baseline.map(cents);
  const weights = pitches.map((pitch, i) => pitches.map((other, j) =>
    intervalWeight(pitch - other, held[i] && held[j])));
  const score = values => {
    const movements = values.map((value, i) => value - baseCents[i]);
    const mean = movements.reduce((sum, value) => sum + value, 0) / values.length;
    if (Math.abs(mean) > allowance + 1e-7) return Infinity;
    let cost = mean * mean * 0.1;
    for (let i = 0; i < values.length; i++) {
      // Prefer a common displacement; do not reward individual wandering.
      cost += (movements[i] - mean) ** 2 * 0.1;
      for (let j = 0; j < i; j++) {
        const error = (values[i] - values[j]) - (pitches[i] - pitches[j]);
        cost += weights[i][j] * error * error;
      }
    }
    return cost;
  };
  // Within the drift, the chord with the lowest radius (runtime.chordRadius:
  // harmonic or prime) wins; the
  // interval-matching cost decides between equal radii, and decides alone
  // when the tuning has no exact ratios.
  const radiusOf = steps => chordHarmonicRadius(steps, runtime);
  const better = (radius, cost, bestRadius, bestCost) => {
    if (!Number.isFinite(cost)) return false;
    if (radius != null && bestRadius != null && Math.abs(radius - bestRadius) > 1e-9) return radius < bestRadius;
    return cost < bestCost - 1e-7;
  };
  let best = baseline;
  let bestScore = score(baseCents);
  let bestRadius = radiusOf(baseline);
  const seen = new Set([baseline.join(",")]);
  // Breakpoint sweep: a note changes key only where the shift carries it past
  // the midpoint of two neighbouring degrees. Between neighbouring breakpoints
  // the chord's keys are fixed, so one shift per gap reaches every chord a
  // shared shift can reach, however close the breakpoints lie.
  const breakpoints = [];
  pitches.forEach((pitch, i) => {
    if (keep(i) != null) return;
    for (let step = nearest(pitch - allowance) - 1; ; step++) {
      const shift = (cents(step) + cents(step + 1)) / 2 - pitch;
      if (shift >= allowance) break;
      if (shift > -allowance) breakpoints.push(shift);
    }
  });
  const edges = [-allowance, ...breakpoints.sort((x, y) => x - y), allowance]
    .filter((edge, i, list) => i === 0 || edge - list[i - 1] > 1e-9);
  // Search outward from no shift, downward first on equal distance, as before.
  const shifts = edges.slice(1).map((edge, i) => (edges[i] + edge) / 2)
    .sort((x, y) => Math.abs(x) - Math.abs(y) || x - y);
  for (const shift of shifts) {
    const candidate = pitches.map((pitch, i) => keep(i) ?? nearest(pitch + shift));
    const key = candidate.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    const values = candidate.map(cents);
    // Do not create a new crossing or collapse distinct source pitches. Two
    // fixed notes are not searched, so a crossing between them is not new.
    if (values.some((value, i) => values.some((other, j) =>
      (keep(i) == null || keep(j) == null) &&
      pitches[i] < pitches[j] - 1e-7 && value >= other - 1e-7))) continue;
    const cost = score(values);
    const radius = radiusOf(candidate);
    if (better(radius, cost, bestRadius, bestScore)) { bestScore = cost; best = candidate; bestRadius = radius; }
  }
  return best;
}
