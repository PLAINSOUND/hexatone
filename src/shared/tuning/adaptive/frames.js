// Modulation frames (testing; used by live MIDI Snap's Chord Drift).
//
// A frame is the current scale transposed by one interval between two of its
// degrees (degree j − degree i, octave-reduced), so every frame lies one step
// from home and the collection never grows. With Modulation Steps 2, sums of
// two such transpositions join them (each still measured from home). Frames are
// sorted by the radius of that transposition (Frame Ordering: Harmonic or Prime
// Radius, with or without the factors of 2), so Modulation Depth selects the
// simplest ones first. Equal radii go first to a frame that keeps 1/1, then to
// the simpler numerator, then to the smaller move.
//
// Pitches here are monzos on CANONICAL_MONZO_BASIS; index 0 is the power of 2.
// Frames need exact ratios on every degree and a 2/1 equave.

import { chordDegreeMonzos, CHORD_RADIUS_HARMONIC, CHORD_RADIUS_PRIME } from "./radius.js";
import { CANONICAL_MONZO_BASIS, monzoToSafeFractionOnBasis } from "../interval.js";

const LOG2 = CANONICAL_MONZO_BASIS.map(prime => Math.log2(prime));
const cache = new WeakMap();

const oddKey = monzo => monzo.slice(1).join(",");
const centsOfMonzo = monzo => monzo.reduce((sum, e, p) => sum + e * LOG2[p], 0) * 1200;

function padded(monzo, length) {
  return Array.from({ length }, (_, p) => Number(monzo?.[p] ?? 0));
}

/** Octave-reduce a monzo so its cents lie in (−600, 600]. */
function nearOctave(monzo) {
  const out = [...monzo];
  out[0] -= Math.round(centsOfMonzo(monzo) / 1200 - 1e-9);
  return out;
}

// Frame Ordering: the chord search's two measures, and the same without the
// factors of 2 (octave-reduced pitch classes; 3/2 and 4/3 tie).
export const FRAME_ORDER_HARMONIC = CHORD_RADIUS_HARMONIC;
export const FRAME_ORDER_PRIME = CHORD_RADIUS_PRIME;
export const FRAME_ORDER_HARMONIC_ODD = "harmonic-odd";
export const FRAME_ORDER_PRIME_ODD = "prime-odd";
export const FRAME_ORDERS = [FRAME_ORDER_HARMONIC, FRAME_ORDER_PRIME, FRAME_ORDER_HARMONIC_ODD, FRAME_ORDER_PRIME_ODD];
const withoutTwos = measure => measure === FRAME_ORDER_HARMONIC_ODD || measure === FRAME_ORDER_PRIME_ODD;
const primeMeasure = measure => measure === FRAME_ORDER_PRIME || measure === FRAME_ORDER_PRIME_ODD;

/** Numerator and denominator terms of 1 : T, T octave-reduced into [1, 2) (without 2s for the odd orders). */
function transpositionSides(monzo, measure) {
  const reduced = [...monzo];
  reduced[0] = withoutTwos(measure) ? 0 : reduced[0] - Math.floor(centsOfMonzo(monzo) / 1200 + 1e-9);
  let numerator = 0, denominator = 0, topN = 0, topD = 0;
  reduced.forEach((e, p) => {
    if (e > 0) { numerator += e * LOG2[p]; topN = LOG2[p]; }
    if (e < 0) { denominator += -e * LOG2[p]; topD = LOG2[p]; }
  });
  return primeMeasure(measure) ? [(numerator + topN) / 2, (denominator + topD) / 2] : [numerator, denominator];
}

/** Radius of the dyad 1 : T, T octave-reduced into [1, 2), in the chord search's units. */
export function transpositionRadius(monzo, measure) {
  const [numerator, denominator] = transpositionSides(monzo, measure);
  return (numerator + denominator) / 2;
}

// Frames by radius; equal radii (within 1e-9): one keeping 1/1 first, then the
// simpler numerator, then the smaller move, then the lower one.
const TIE = 1e-9;
function compareFrames(a, b) {
  if (Math.abs(a.radius - b.radius) > TIE) return a.radius - b.radius;
  if (a.keepsUnison !== b.keepsUnison) return a.keepsUnison ? -1 : 1;
  if (Math.abs(a.numerator - b.numerator) > TIE) return a.numerator - b.numerator;
  if (Math.abs(Math.abs(a.cents) - Math.abs(b.cents)) > TIE) return Math.abs(a.cents) - Math.abs(b.cents);
  return a.cents - b.cents;
}

function ratioText(monzo) {
  const reduced = [...monzo];
  reduced[0] -= Math.floor(centsOfMonzo(monzo) / 1200 + 1e-9);
  const ratio = monzoToSafeFractionOnBasis(reduced);
  const text = ratio?.toFraction?.();
  return text ? (text.includes("/") ? text : `${text}/1`) : null;
}

// Two steps: sums of two one-step transpositions, from at most this many of
// the simplest one-step frames (pairs: about its square / 2).
export const MAX_TWO_STEP_BASE = 500;

function build(tuning, measure, steps = 1) {
  const data = chordDegreeMonzos(tuning);
  if (!data || data.degrees.some(monzo => !monzo)) return null;
  const length = Math.max(CANONICAL_MONZO_BASIS.length, data.equave.length,
    ...data.degrees.map(monzo => monzo.length));
  const equave = padded(data.equave, length);
  if (equave[0] !== 1 || equave.slice(1).some(Boolean)) return null;
  const degrees = data.degrees.map(monzo => padded(monzo, length));
  const degreeByKey = new Map();
  degrees.forEach((monzo, k) => { if (!degreeByKey.has(oddKey(monzo))) degreeByKey.set(oddKey(monzo), k); });
  const make = monzo => {
    const near = nearOctave(monzo);
    const [numerator, denominator] = transpositionSides(near, measure);
    return { monzo: near, key: oddKey(near), cents: centsOfMonzo(near),
      radius: (numerator + denominator) / 2, numerator, ratioText: ratioText(near),
      // 1/1 sounds in the frame when T⁻¹ is a degree.
      keepsUnison: degreeByKey.has(oddKey(near.map(e => -e))) };
  };
  const home = make(new Array(length).fill(0));
  const byKey = new Map();
  for (let i = 0; i < degrees.length; i++) {
    for (let j = 0; j < degrees.length; j++) {
      if (i === j) continue;
      const key = oddKey(degrees[j].map((e, p) => e - degrees[i][p]));
      if (key === home.key || byKey.has(key)) continue;
      byKey.set(key, { ...make(degrees[j].map((e, p) => e - degrees[i][p])), steps: 1 });
    }
  }
  if (steps >= 2) {
    const base = [...byKey.values()].sort(compareFrames)
      .slice(0, MAX_TWO_STEP_BASE);
    for (let a = 0; a < base.length; a++) {
      for (let b = a; b < base.length; b++) {
        const monzo = base[a].monzo.map((e, p) => e + base[b].monzo[p]);
        const key = oddKey(monzo);
        if (key === home.key || byKey.has(key)) continue;
        byKey.set(key, { ...make(monzo), steps: 2 });
      }
    }
  }
  const frames = [...byKey.values()].sort(compareFrames);
  frames.forEach((frame, index) => { frame.index = index + 1; });
  home.index = 0;
  byKey.set(home.key, home);
  return { home, frames, byKey, degrees, degreeByKey, size: degrees.length, length };
}

/**
 * The frame collection for a tuning (cached per tuning and radius measure), or
 * null when the tuning lacks exact ratios on every degree or a 2/1 equave.
 */
export function snapFrames(tuning, measure, steps = 1) {
  const intervals = tuning?.degreeIntervals;
  if (!Array.isArray(intervals)) return null;
  // Keys and the settings panel hold different copies of the same scale.
  const scaleKey = Array.isArray(tuning.scale) ? tuning.scale.join(",") : "";
  let entry = cache.get(intervals);
  if (!entry || entry.scaleKey !== scaleKey) {
    entry = { scaleKey, byMeasure: new Map() };
    cache.set(intervals, entry);
  }
  const key = `${measure}|${steps >= 2 ? 2 : 1}`;
  if (!entry.byMeasure.has(key)) entry.byMeasure.set(key, build(tuning, measure, steps >= 2 ? 2 : 1));
  return entry.byMeasure.get(key);
}

// Modulation Depth is a fader position, 0–100: one frame per step up to
// DEPTH_LINEAR_STEPS, then a constant ratio per step up to all frames.
export const MAX_MODULATION_DEPTH = 100;
export const DEPTH_LINEAR_STEPS = 24;

/** How many of the frames (simplest first) Modulation Depth selects. */
export function framesAtDepth(collection, depth) {
  const total = collection?.frames.length ?? 0;
  const position = Math.max(0, Math.min(MAX_MODULATION_DEPTH, Math.round(Number(depth) || 0)));
  if (!total || position === 0) return 0;
  if (position <= DEPTH_LINEAR_STEPS || total <= DEPTH_LINEAR_STEPS) return Math.min(total, position);
  if (position === MAX_MODULATION_DEPTH) return total;
  const fraction = (position - DEPTH_LINEAR_STEPS) / (MAX_MODULATION_DEPTH - DEPTH_LINEAR_STEPS);
  return Math.max(DEPTH_LINEAR_STEPS, Math.min(total,
    Math.round(DEPTH_LINEAR_STEPS * (total / DEPTH_LINEAR_STEPS) ** fraction)));
}

/** The pitch of scale step `step` in `frame`, as a monzo. */
export function stepMonzo(collection, frame, step) {
  const { size, degrees } = collection;
  const k = ((step % size) + size) % size;
  const equaves = Math.floor(step / size);
  return degrees[k].map((e, p) => e + frame.monzo[p] + (p === 0 ? equaves : 0));
}

/** The scale step that sounds `monzo` in `frame`, or null when the frame lacks it. */
export function stepInFrame(collection, frame, monzo) {
  const inHome = monzo.map((e, p) => e - frame.monzo[p]);
  const k = collection.degreeByKey.get(oddKey(inHome));
  if (k == null) return null;
  return k + collection.size * (inHome[0] - collection.degrees[k][0]);
}

/** Frames containing `monzo`: one per degree it could sound on. */
export function framesContaining(collection, monzo) {
  const found = [];
  for (const degree of collection.degrees) {
    const frame = collection.byKey.get(oddKey(monzo.map((e, p) => e - degree[p])));
    if (frame) found.push(frame);
  }
  return found;
}

/** The sounding identity of a step in a frame, for the note's ratio text. */
export function frameIdentity(collection, frame, step) {
  const monzo = stepMonzo(collection, frame, step);
  const ratio = monzoToSafeFractionOnBasis(monzo);
  const text = ratio?.toFraction?.();
  return { ratioText: text ? (text.includes("/") ? text : `${text}/1`) : null, monzo };
}

// Enharmonic Substitution: a pitch whose HEJI spelling needs more than
// MAX_HEJI_ACCIDENTALS accidentals for primes 7 and up (7² counts as one;
// powers of 3 and 5 count none), or more than MAX_HIGH_ACCIDENTALS for primes
// 17 and up, takes the nearest pitch within the window spelled within both
// limits, else (when over the first) within the first; no more complex
// against 1/1, from home or any frame Modulation Depth allows. With
// neither in the window it keeps its spelling.
export const MAX_HEJI_ACCIDENTALS = 3;
export const MAX_HIGH_ACCIDENTALS = 1;
const SEVEN = CANONICAL_MONZO_BASIS.indexOf(7);
const SEVENTEEN = CANONICAL_MONZO_BASIS.indexOf(17);

/** HEJI accidentals for primes 7 and up in a pitch (7² is one). */
export function hejiAccidentals(monzo) {
  let count = 0;
  for (let p = SEVEN; p < monzo.length; p++) {
    const e = Math.abs(monzo[p] ?? 0);
    count += p === SEVEN ? Math.ceil(e / 2) : e;
  }
  return count;
}

/** HEJI accidentals for primes 17 and up in a pitch. */
export function highAccidentals(monzo) {
  let count = 0;
  for (let p = SEVENTEEN; p < monzo.length; p++) count += Math.abs(monzo[p] ?? 0);
  return count;
}

/** 0: within both limits; 1: within MAX_HEJI_ACCIDENTALS only; 2: over it. */
export function spellingTier(monzo) {
  if (hejiAccidentals(monzo) > MAX_HEJI_ACCIDENTALS) return 2;
  return highAccidentals(monzo) > MAX_HIGH_ACCIDENTALS ? 1 : 0;
}

// Spelling tier of degree `degree` in a frame transposed by `shift`, without building the monzo.
function tierOfSum(degree, shift) {
  let all = 0, high = 0;
  for (let p = SEVEN; p < degree.length; p++) {
    const e = Math.abs(degree[p] + (shift[p] ?? 0));
    all += p === SEVEN ? Math.ceil(e / 2) : e;
    if (p >= SEVENTEEN) high += e;
  }
  return all > MAX_HEJI_ACCIDENTALS ? 2 : high > MAX_HIGH_ACCIDENTALS ? 1 : 0;
}

const pitchClass = cents => cents - 1200 * Math.floor(cents / 1200 + 1e-9);
const LOOKUP_CACHE = 4096;
// The pool of pitches spelled within MAX_HEJI_ACCIDENTALS: buckets this wide (cents).
const BUCKET_CENTS = 0.05;
const BUCKETS = Math.round(1200 / BUCKET_CENTS);
// Pool building outside a lookup: at most this long (ms) at a time.
const POOL_SLICE_MS = 4;
const lookups = new WeakMap();
const now = () => globalThis.performance?.now?.() ?? Date.now();

/**
 * Per collection, whatever the depth: the pitch class of each degree, a cache
 * of lookups, the frames sorted by pitch class (sortedFrames), and the pool:
 * home and the frames added so far (simplest first; `built`, the last index
 * added), each pitch spelled within MAX_HEJI_ACCIDENTALS once, with the first
 * frame that has it. It grows in the background up to the depth asked for.
 */
function lookupIndex(collection) {
  let index = lookups.get(collection);
  if (index) return index;
  index = { degreePc: collection.degrees.map(degree => pitchClass(centsOfMonzo(degree))), cache: new Map(), sorted: null,
    pool: { built: -1, target: 0, buckets: new Array(BUCKETS), pc: [], frame: [], degree: [], tier: [], radius: new Map(), timer: null } };
  addToPool(collection, index, collection.home);
  lookups.set(collection, index);
  return index;
}

const bucketOf = pc => Math.floor(pc / BUCKET_CENTS) % BUCKETS;

function addToPool(collection, index, frame) {
  const { pool, degreePc } = index;
  const framePc = pitchClass(frame.cents);
  collection.degrees.forEach((degree, k) => {
    const tier = tierOfSum(degree, frame.monzo);
    if (tier > 1) return;
    const pc = pitchClass(framePc + degreePc[k]);
    const b = bucketOf(pc);
    // A pitch already in the pool keeps its first (simpler) frame.
    for (const near of [b, (b + 1) % BUCKETS, (b + BUCKETS - 1) % BUCKETS]) {
      for (const id of pool.buckets[near] ?? []) {
        const d = Math.abs(pool.pc[id] - pc);
        if (Math.min(d, 1200 - d) < 1e-7) return;
      }
    }
    const id = pool.pc.length;
    pool.pc.push(pc);
    pool.frame.push(frame);
    pool.degree.push(k);
    pool.tier.push(tier);
    (pool.buckets[b] ??= []).push(id);
  });
  pool.built = frame.index;
}

/** Add frames to the pool up to `count`, for at most `budget` ms (Infinity: all). */
function growPool(collection, index, count, budget = Infinity) {
  const { pool } = index;
  const start = now();
  while (pool.built < count) {
    addToPool(collection, index, collection.frames[pool.built]);
    if (now() - start > budget) return false;
  }
  return true;
}

// The one pool growing in the background: a newer request (another tuning,
// or settings) replaces it.
let growing = null;

function stopGrowing() {
  if (growing?.pool.timer != null) clearTimeout(growing.pool.timer);
  if (growing) growing.pool.timer = null;
  growing = null;
}

/** Grow `index`'s pool toward `count` frames in slices; `exact`: the target is `count`, lower or not. */
function schedulePool(collection, index, count, exact = false) {
  const { pool } = index;
  if (growing && growing !== index) stopGrowing();
  pool.target = exact ? count : Math.max(pool.target, count);
  if (pool.timer != null || pool.built >= pool.target || typeof setTimeout !== "function") return;
  growing = index;
  pool.timer = setTimeout(() => {
    pool.timer = null;
    if (growPool(collection, index, pool.target, POOL_SLICE_MS)) growing = null;
    else schedulePool(collection, index, pool.target, true);
  }, 0);
}

/**
 * Ahead of playing (while idle): sort the frames for lookups and start
 * growing the substitute pool up to `count` frames in the background, in
 * place of any other pool growing.
 */
export function warmSubstitutes(collection, count) {
  if (!collection) return;
  const index = lookupIndex(collection);
  sortedFrames(collection, index);
  schedulePool(collection, index, Math.min(count, collection.frames.length), true);
}

/** How far `collection`'s substitute pool is built, and toward what (tests). */
export function substitutePoolState(collection) {
  const pool = lookups.get(collection)?.pool;
  return pool ? { built: pool.built, target: pool.target, growing: pool.timer != null } : null;
}

/** Stop growing any substitute pool (its settings or tuning no longer apply). */
export function stopSubstitutes() {
  stopGrowing();
}

/** Build the substitute pool up to `count` frames now (tests). */
export function prepareSubstitutes(collection, count) {
  const index = lookupIndex(collection);
  growPool(collection, index, Math.min(count, collection.frames.length));
}

/** The frames by pitch class, sorted when a lookup first searches them. */
function sortedFrames(collection, index) {
  if (index.sorted) return index.sorted;
  const all = [collection.home, ...collection.frames];
  const pcs = all.map(frame => pitchClass(frame.cents));
  const order = all.map((_, i) => i).sort((a, b) => pcs[a] - pcs[b]);
  index.sorted = { frames: order.map(i => all[i]), pc: Float64Array.from(order, i => pcs[i]) };
  return index.sorted;
}

/**
 * Enharmonic Substitution for `monzo`: null when its spelling is within both
 * limits, or when no simpler-spelled pitch lies within `window` cents; else
 * { steps, frame, monzo } of the nearest pitch of the best tier below its own,
 * no more complex against 1/1 (ties: the simpler, then the frame nearer
 * home), from home and the first `count` frames (those Modulation Depth
 * allows). From the pool as far as it is built, the other frames searched
 * directly: the same result either way.
 */
export function enharmonicSubstitute(collection, monzo, window, count, measure) {
  const own = spellingTier(monzo);
  if (own === 0) return null;
  const index = lookupIndex(collection);
  const key = `${count}|${measure}|${window}|${monzo.join(",")}`;
  if (index.cache.has(key)) return index.cache.get(key);
  const cents = centsOfMonzo(monzo);
  const pc = pitchClass(cents);
  const radius = transpositionRadius(monzo, measure);
  const { degrees } = collection;
  // Nearest of each tier below the pitch's own.
  const best = [null, null];
  // `tier` and `radiusOf` (a pooled pitch's, cached), when known.
  const consider = (frame, k, distance, tier = tierOfSum(degrees[k], frame.monzo), radiusOf = null) => {
    if (distance > window + 1e-9) return;
    if (tier >= own) return;
    const current = best[tier];
    if (current && distance > current.distance + 1e-9) return;
    const candidate = degrees[k].map((e, p) => e + frame.monzo[p]);
    const r = radiusOf ? radiusOf(candidate) : transpositionRadius(candidate, measure);
    if (r > radius + 1e-9) return;
    if (current && Math.abs(distance - current.distance) <= 1e-9 &&
      (r > current.radius + 1e-9 || (Math.abs(r - current.radius) <= 1e-9 && frame.index >= current.frame.index))) return;
    best[tier] = { frame, monzo: candidate, distance, radius: r };
  };
  const distanceOf = candidatePc => {
    const d = Math.abs(candidatePc - pc) % 1200;
    return Math.min(d, 1200 - d);
  };
  const { pool } = index;
  const pooled = Math.min(count, pool.built);
  // The pool's buckets within the window, nearest first, until one nearer
  // than the rest holds a pitch within both limits.
  let radii = pool.radius.get(measure);
  if (!radii) pool.radius.set(measure, radii = []);
  const center = Math.floor(pc / BUCKET_CENTS);
  const reach = Math.ceil(window / BUCKET_CENTS) + 1;
  for (let step = 0; step <= 2 * reach; step++) {
    const offset = step % 2 ? (step + 1) / 2 : -step / 2;
    // The nearest any pitch in this bucket can lie.
    if (best[0] && (Math.abs(offset) - 1) * BUCKET_CENTS > best[0].distance + 1e-9) break;
    const b = center + offset;
    for (const id of pool.buckets[((b % BUCKETS) + BUCKETS) % BUCKETS] ?? []) {
      const frame = pool.frame[id];
      if (frame.index > pooled) continue;
      consider(frame, pool.degree[id], distanceOf(pool.pc[id]), pool.tier[id],
        candidate => radii[id] ??= transpositionRadius(candidate, measure));
    }
  }
  // Frames past the pool: each one when few, else those whose degrees land within the window.
  if (count > pooled) {
    const direct = (count - pooled) * degrees.length;
    const searched = degrees.length * (2 * window + 1) * (collection.frames.length + 1) / 1200;
    if (direct <= searched) {
      for (const frame of collection.frames.slice(pooled, count)) {
        const framePc = pitchClass(frame.cents);
        degrees.forEach((_, k) => consider(frame, k, distanceOf(framePc + index.degreePc[k])));
      }
    } else {
      const sorted = sortedFrames(collection, index);
      degrees.forEach((_, k) => {
        const want = pc - index.degreePc[k];
        for (const shift of [-1200, 0, 1200]) {
          const from = want + shift - window - 1e-9, to = want + shift + window + 1e-9;
          let lo = 0, hi = sorted.pc.length;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted.pc[mid] < from) lo = mid + 1; else hi = mid; }
          for (let i = lo; i < sorted.pc.length && sorted.pc[i] <= to; i++) {
            const frame = sorted.frames[i];
            if (frame.index > pooled && frame.index <= count) consider(frame, k, Math.abs(sorted.pc[i] - want - shift));
          }
        }
      });
    }
    schedulePool(collection, index, count);
  }
  const chosen = best[0] ?? best[1];
  let found = null;
  if (chosen) {
    // The substitute in the octave nearest the pitch.
    const octaves = Math.round((cents - centsOfMonzo(chosen.monzo)) / 1200);
    const placed = chosen.monzo.map((e, p) => p === 0 ? e + octaves : e);
    const steps = stepInFrame(collection, chosen.frame, placed);
    if (steps != null) found = { steps, frame: chosen.frame, monzo: placed };
  }
  if (index.cache.size >= LOOKUP_CACHE) index.cache.clear();
  index.cache.set(key, found);
  return found;
}
