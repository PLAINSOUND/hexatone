// Protect Simple Ratios: which played intervals count as near a simple ratio,
// how near they must stay, and how far a placed chord misses.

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
export const excessScore = (excess, fifthOrOctave, fifthsFirst) =>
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
