// Chord radius: how simple a chord's ratios are (lower is simpler).
// Pure functions of a tuning runtime (scale, degreeIntervals, equave identity).
import { CANONICAL_MONZO_BASIS } from "../interval.js";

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
export const hasResidual = residual => Array.isArray(residual) ? residual.some(Boolean) : residual != null;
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
export function chordHarmonicRadius(steps, runtime, measure = runtime?.chordRadius) {
  return chordRadiusScorer(runtime, measure)(steps);
}
/** A radius function for one search: each step's monzo is built once. */
export function chordRadiusScorer(runtime, measure = runtime?.chordRadius) {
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

/**
 * Radius of a chord given as monzos over CANONICAL_MONZO_BASIS (notes may
 * sound in different frames): the same measure as chordHarmonicRadius.
 */
export function monzoChordRadius(monzos, measure) {
  if (!monzos.length || monzos.some(monzo => !monzo)) return null;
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
