// Live Snap: what a finished chord placement sounds and how it ranks. Every
// path that places a chord (a frame's search, Enharmonic Substitution, the
// mixed-frame fallback, Pull Home, and Auto Adapt's fifth and octave fix)
// measures its candidates here and ranks them with `better`, so the rules are
// written once. The search inside one frame (chooseChordSteps) keeps its own
// faster ranking; its result is measured here too.

import { CHORD_RADIUS_PRIME, chordHarmonicRadius, monzoChordRadius } from "../tuning/adaptive/radius.js";
import { chordProtectExcess } from "../tuning/adaptive/protect.js";
import { MAX_CHORD_DRIFT, PITCH_ORDER_BREAK, clampChordStability } from "../tuning/adaptive/chord-search.js";
import { FRAME_ORDER_HARMONIC_ODD, FRAME_ORDER_PRIME_ODD, stepMonzo, transpositionRadius } from "../tuning/adaptive/frames.js";
import {
  adaptsAll, deviationOf, frameAt, frameCentsOf, frameOf, protectOf, radiusOf, stabilityOf, stepCents,
} from "./incoming-snap-settings.js";

/** Cents a snapped note sounds at now (its key plus its frame's transposition). */
export const soundingCents = (keys, collection, hex) => stepCents(keys.tuning, hex._incomingSnapSteps) +
  frameCentsOf(collection ? frameOf(collection, hex) : hex._incomingSnapFrame);

/** Cents each note of a result sounds at (its key plus its own frame). */
export const resultCents = (keys, result) =>
  result.steps.map((step, i) => stepCents(keys.tuning, step) + frameCentsOf(frameAt(result, i)));

/**
 * The ranking, for results of one chord: the least Interval Deviation and
 * pitch-order violation, then the least Protect Simple Ratios excess, then
 * Stability's limit (or Auto Adapt's hold) kept, then the lowest score
 * (radius plus Modulation Cost times the frame's distance from home; none
 * counts as worst). Equal scores (the same chord in several frames, or any
 * chord at Modulation Cost 0) go to the pitches simpler against 1/1 (`unison`:
 * their mean pitch-class radius, as First Note Pull's), then to the frame
 * nearer home. Where Stability is absolute, callers drop results that break
 * it before ranking.
 */
const finite = value => Number.isFinite(value) ? value : Infinity;
// Apart by more than 1e-9 (two missing values are equal).
const apart = (x, y) => x !== y && !(Math.abs(x - y) <= 1e-9);
export const better = (a, b) => Math.abs((a.violation ?? 0) - (b.violation ?? 0)) > 1e-7 ? (a.violation ?? 0) < (b.violation ?? 0)
  : Math.abs(a.excess - b.excess) > 1e-7 ? a.excess < b.excess
    : a.holds !== b.holds ? !!a.holds
      : apart(finite(a.score), finite(b.score)) ? finite(a.score) < finite(b.score)
        : apart(finite(a.unison), finite(b.unison)) ? finite(a.unison) < finite(b.unison)
          : (a.frame?.radius ?? 0) < (b.frame?.radius ?? 0) - 1e-9;

/**
 * Measures for one chord: `chord` the sounding notes (entry.movable: may
 * move), then `newPitches`. `hold` (cents, Auto Adapt): movable sounding notes
 * stay within it of where they sound now; else Stability (All Notes Adapt)
 * keeps them within its limit of their entry pitch. `cost`: Modulation Cost;
 * null gives no score (a fallback result, which ranks last on score).
 */
export function evaluator(keys, collection, chord, newPitches = [], { hold = null, cost = null } = {}) {
  const runtime = keys.inputRuntime;
  const played = [...chord.map(entry => entry.hex._incomingSnapCents), ...newPitches];
  const measure = radiusOf(runtime);
  const protect = protectOf(runtime), fifthsFirst = !adaptsAll(runtime);
  const deviation = deviationOf(runtime);
  const movable = chord.some(entry => entry.movable);
  const stability = movable ? stabilityOf(runtime) : 0;
  const stableLimit = (1 - clampChordStability(stability)) * MAX_CHORD_DRIFT;
  // Where each sounding note must stay near, and how near.
  const anchors = played.map((_, i) => {
    if (i >= chord.length) return null;
    const hex = chord[i].hex;
    if (hold != null && movable) return { at: soundingCents(keys, collection, hex), limit: hold };
    if (hold == null && stability > 0 && Number.isFinite(hex._incomingSnapEntryCents)) return { at: hex._incomingSnapEntryCents, limit: stableLimit };
    return null;
  });
  const excessOf = cents => chordProtectExcess(played, cents, protect, fifthsFirst);
  // Notes kept where they sound: their intervals with each other are not this placement's.
  const kept = played.map((_, i) => i < chord.length && !chord[i].movable);
  // As the chord search's: each crossing or collapse of distinct played pitches
  // counts PITCH_ORDER_BREAK, each interval its cents past Interval Deviation (off at 0).
  const violationOf = cents => {
    let total = 0;
    for (let j = 1; j < cents.length; j++) {
      for (let i = 0; i < j; i++) {
        if (kept[i] && kept[j]) continue;
        const playedInterval = played[j] - played[i], interval = cents[j] - cents[i];
        if ((playedInterval > 1e-7 && interval <= 1e-7) || (playedInterval < -1e-7 && interval >= -1e-7)) total += PITCH_ORDER_BREAK;
        if (deviation > 0) {
          const past = Math.abs(interval - playedInterval) - deviation;
          if (past > 1e-7) total += past;
        }
      }
    }
    return total;
  };
  const holdsAt = cents => anchors.every((anchor, i) => !anchor || Math.abs(cents[i] - anchor.at) <= anchor.limit + 1e-7);
  // A single frame's radius is its keys' (frame-invariant); notes in several frames count by their monzos.
  const radiusOfResult = result => result.frames
    ? (collection ? monzoChordRadius(result.steps.map((step, i) => stepMonzo(collection, frameAt(result, i), step)), measure) : null)
    : chordHarmonicRadius(result.steps, { ...keys.tuning, chordRadius: measure });
  const scoreOf = result => cost == null ? undefined : (result.radius ?? Infinity) + cost * (result.frame?.radius ?? 0);
  // Mean pitch-class radius against 1/1 (factors of 2 left out); null without exact ratios.
  const pitchClass = measure === CHORD_RADIUS_PRIME ? FRAME_ORDER_PRIME_ODD : FRAME_ORDER_HARMONIC_ODD;
  const unisonOf = result => {
    if (!collection || !result.steps.length) return null;
    let total = 0;
    for (let i = 0; i < result.steps.length; i++) {
      const frame = frameAt(result, i);
      if (!frame?.monzo) return null;
      total += transpositionRadius(stepMonzo(collection, frame, result.steps[i]), pitchClass);
    }
    return total / result.steps.length;
  };
  return {
    played,
    excessOf,
    violationOf,
    /**
     * A candidate ({ steps, frame, frames? }) with its measures: excess,
     * violation, radius, holds, score, and `fits` (`limits`, Chord Drift and
     * Interval Deviation from what is played, frames away from home). The
     * only place a result's measures are made.
     */
    evaluate({ steps, frame, frames }, limits = null) {
      const cents = resultCents(keys, { steps, frame, frames });
      const result = { steps, frame, ...(frames ? { frames } : {}),
        excess: excessOf(cents), violation: violationOf(cents), holds: holdsAt(cents) };
      result.radius = radiusOfResult(result);
      const score = scoreOf(result);
      if (score !== undefined) result.score = score;
      result.unison = unisonOf(result);
      result.fits = !limits || limits.withinCents(cents);
      return result;
    },
    /**
     * Note i moved, from `original` (cents) to `next`: true when the chord
     * keeps every limit, or where `original` was already past one, gets no
     * worse: its anchor, `limits`, Interval Deviation against every other
     * note, and the order of distinct played pitches.
     */
    keepsLimits(i, next, original, limits = null) {
      const anchor = anchors[i];
      if (anchor && Math.abs(next[i] - anchor.at) > Math.max(anchor.limit, Math.abs(original[i] - anchor.at)) + 1e-7) return false;
      if (limits && !limits.withinCents(next)) return false;
      const moveOf = (values, k) => values[k] - played[k];
      for (let j = 0; j < next.length; j++) {
        if (j === i) continue;
        const moved = Math.abs(moveOf(next, i) - moveOf(next, j));
        if (moved > Math.max(deviation, Math.abs(moveOf(original, i) - moveOf(original, j))) + 1e-7) return false;
        const order = Math.sign(original[i] - original[j]);
        if (order && Math.sign(next[i] - next[j]) !== order) return false;
      }
      return true;
    },
  };
}
