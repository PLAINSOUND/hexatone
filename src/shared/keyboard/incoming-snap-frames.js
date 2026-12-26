// Chord Drift modulation frames for live Snap (testing).
//
// A frame is the current scale transposed by one interval between two of its
// degrees (degree j − degree i, octave-reduced), so every frame lies one step
// from home and the collection never grows. With Modulation Steps 2, sums of
// two such transpositions join them (each still measured from home). Frames are sorted by the radius
// of that transposition (Harmonic or Prime Radius, as the chord search), so
// Modulation Depth selects the simplest ones first.
//
// Pitches here are monzos on CANONICAL_MONZO_BASIS; index 0 is the power of 2.
// Frames need exact ratios on every degree and a 2/1 equave.

import { chordDegreeMonzos, CHORD_RADIUS_PRIME } from "../../sequencer_tab/chord-snap.js";
import { CANONICAL_MONZO_BASIS, monzoToSafeFractionOnBasis } from "../tuning/interval.js";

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

/** Radius of the dyad 1 : T, T octave-reduced into [1, 2), in the chord search's units. */
function transpositionRadius(monzo, measure) {
  const reduced = [...monzo];
  reduced[0] -= Math.floor(centsOfMonzo(monzo) / 1200 + 1e-9);
  let numerator = 0, denominator = 0, topN = 0, topD = 0;
  reduced.forEach((e, p) => {
    if (e > 0) { numerator += e * LOG2[p]; topN = LOG2[p]; }
    if (e < 0) { denominator += -e * LOG2[p]; topD = LOG2[p]; }
  });
  return measure === CHORD_RADIUS_PRIME
    ? ((numerator + topN) / 2 + (denominator + topD) / 2) / 2
    : (numerator + denominator) / 2;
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
    return { monzo: near, key: oddKey(near), cents: centsOfMonzo(near),
      radius: transpositionRadius(near, measure), ratioText: ratioText(near) };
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
    const base = [...byKey.values()].sort((a, b) => a.radius - b.radius || a.cents - b.cents)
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
  const frames = [...byKey.values()].sort((a, b) => a.radius - b.radius || a.cents - b.cents);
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
