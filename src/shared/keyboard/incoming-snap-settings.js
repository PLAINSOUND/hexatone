// Live Snap Chord Drift: defaults, settings accessors, and the small helpers
// the search, labels, and note handling share (incoming-snap-drift.js is the
// public entry point and re-exports the constants).

import { CHORD_RADIUS_PRIME } from "../tuning/adaptive/radius.js";
import { CHORD_PROTECT_QUARTER } from "../tuning/adaptive/protect.js";
import { clampChordDrift, clampChordStability } from "../tuning/adaptive/chord-search.js";
import { FRAME_ORDERS, FRAME_ORDER_PRIME, MAX_MODULATION_DEPTH, snapFrames, stepMonzo } from "../tuning/adaptive/frames.js";

export const INCOMING_ADAPT_NEW = "new";
export const INCOMING_ADAPT_ALL = "all";
// New Notes Adapt, but a false 2/1 or 3/2 the new note cannot avoid is fixed
// by retuning sounding notes in place, each at most INCOMING_AUTO_MAX_MOVE.
export const INCOMING_ADAPT_AUTO = "auto";
// 64/63 (27.3¢), a little more than a syntonic comma.
export const INCOMING_AUTO_MAX_MOVE = 1200 * Math.log2(64 / 63);
// Pull Home (Auto Adapt, away from home): sounding notes may retune in place
// by at most this when that brings the chord home or into a simpler frame.
// Default 1¢ (testing); at most 64/63; 0 turns it off.
export const INCOMING_DEFAULT_HOMEWARD = 1;
// Up to 10¢: walks of pumping progressions keep the most chords pure at 3–6¢,
// fewer from 9¢ up; 10¢ still covers 225/224 (7.7¢).
export const MAX_INCOMING_HOMEWARD = 10;
// First Note Pull: a note played alone takes, within this many cents of
// its pitch (and within Chord Drift), the pitch simplest against 1/1. A note
// within FIRST_NOTE_EXACT of a home key keeps it: exact input, allowing for
// pitch bend's resolution, but not a pitch of another tuning that happens to
// lie near (Pythagorean G♯ lies 0.26¢ from The Tree's 205/128). 0 turns it off.
export const INCOMING_DEFAULT_FIRST_PULL = 6;
export const FIRST_NOTE_EXACT = 0.25;
// Enharmonic Substitution: a note in a frame whose HEJI spelling is too
// complex (enharmonicSubstitute in frames.js) takes a simpler pitch within
// this many cents (at most MAX_INCOMING_SUBSTITUTE and Chord Drift), if there
// is one; where nothing keeps Interval Deviation, or Chord Drift forces an
// impure chord, new notes may pivot to a frame whose keys lie this near the held notes (pivot in incoming-snap-search.js). Up to
// 10¢: past 225/224 (7.7¢) and the kleisma 15625/15552 (8.1¢), commas 53-Tertial
// tempers, and short of 81/80. 0 turns it off.
export const INCOMING_DEFAULT_SUBSTITUTE = 6;
export const MAX_INCOMING_SUBSTITUTE = 10;
// Silence this long (ms, from the last release) ends a phrase: the next notes
// start at home, with no last chord as their context.
export const INCOMING_PAUSE_MS = 300;

// Live defaults (the Sequencer keeps 33¢ drift and Harmonic Radius). Drift and
// Deviation suit 12edo, the tuning of MIDI that brings none: its septimal
// intervals (7/6, 7/4, 9/7) lie 31 to 35.1¢ from just.
export const INCOMING_DEFAULT_DRIFT = 30;
export const INCOMING_DEFAULT_DEVIATION = 36;
export const INCOMING_DEFAULT_MOD_DEPTH = 100;
export const INCOMING_DEFAULT_MOD_STEPS = 2;
export const INCOMING_DEFAULT_WINDOW_MS = 0; // no added latency
export const INCOMING_DEFAULT_RADIUS = CHORD_RADIUS_PRIME;
// Frame Ordering (testing): how frames are ranked for Modulation Depth and Cost.
export const INCOMING_DEFAULT_FRAME_ORDER = FRAME_ORDER_PRIME;
export const INCOMING_DEFAULT_ADAPT = INCOMING_ADAPT_AUTO;
export const INCOMING_DEFAULT_PROTECT = CHORD_PROTECT_QUARTER;

// Modulation (testing): Depth selects the simplest frames (framesAtDepth),
// Cost weighs each frame's radius from home against the chord's radius.
export const INCOMING_DEFAULT_MOD_COST = 0.25;
export const MAX_INCOMING_MOD_COST = 4;

// Chord Window: notes arriving within this time of the first are held back and
// placed together, as a chord, then played. 0 plays each note at once.
export const MAX_INCOMING_CHORD_WINDOW_MS = 50;

/** Event telling the settings panel which frame live Snap is in. */
export const INCOMING_FRAME_EVENT = "hexatone:incoming-snap-frame";

export const driftOf = runtime => clampChordDrift(runtime?.incomingSnapDrift ?? INCOMING_DEFAULT_DRIFT);
export const adaptsAll = runtime => (runtime?.incomingSnapAdapt ?? INCOMING_DEFAULT_ADAPT) === INCOMING_ADAPT_ALL;
export const adaptsAuto = runtime => (runtime?.incomingSnapAdapt ?? INCOMING_DEFAULT_ADAPT) === INCOMING_ADAPT_AUTO;
export const radiusOf = runtime => runtime?.incomingSnapRadius ?? INCOMING_DEFAULT_RADIUS;
export const frameOrderOf = runtime => FRAME_ORDERS.includes(runtime?.incomingSnapFrameOrder)
  ? runtime.incomingSnapFrameOrder : INCOMING_DEFAULT_FRAME_ORDER;
export const protectOf = runtime => runtime?.incomingSnapProtect ?? INCOMING_DEFAULT_PROTECT;
export const deviationOf = runtime => clampChordDrift(runtime?.incomingSnapDeviation ?? INCOMING_DEFAULT_DEVIATION);
// Stored as a percent (0–100).
export const stabilityOf = runtime => clampChordStability(Number(runtime?.incomingSnapStability ?? 0) / 100);
export const depthOf = runtime => Math.max(0, Math.min(MAX_MODULATION_DEPTH,
  Math.round(Number(runtime?.incomingSnapModDepth ?? INCOMING_DEFAULT_MOD_DEPTH) || 0)));
export const costOf = runtime => {
  const cost = Number(runtime?.incomingSnapModCost ?? INCOMING_DEFAULT_MOD_COST);
  return Number.isFinite(cost) ? Math.max(0, Math.min(MAX_INCOMING_MOD_COST, cost)) : INCOMING_DEFAULT_MOD_COST;
};
export const homewardOf = runtime => {
  const cents = Number(runtime?.incomingSnapHomeward ?? INCOMING_DEFAULT_HOMEWARD);
  return Number.isFinite(cents) ? Math.max(0, Math.min(MAX_INCOMING_HOMEWARD, cents)) : INCOMING_DEFAULT_HOMEWARD;
};
/** First Note Pull's window in cents: never wider than Chord Drift. */
export const firstPullOf = runtime => {
  const cents = Number(runtime?.incomingSnapFirstPull ?? INCOMING_DEFAULT_FIRST_PULL);
  return Number.isFinite(cents) ? Math.max(0, Math.min(driftOf(runtime), cents)) : INCOMING_DEFAULT_FIRST_PULL;
};
/** Enharmonic Substitution's window in cents: at most MAX_INCOMING_SUBSTITUTE and Chord Drift. */
export const substituteOf = runtime => {
  const cents = Number(runtime?.incomingSnapSubstitute ?? INCOMING_DEFAULT_SUBSTITUTE);
  return Number.isFinite(cents) ? Math.max(0, Math.min(MAX_INCOMING_SUBSTITUTE, driftOf(runtime), cents)) : INCOMING_DEFAULT_SUBSTITUTE;
};
export const stepsOf = runtime => Number(runtime?.incomingSnapModSteps ?? INCOMING_DEFAULT_MOD_STEPS) === 2 ? 2 : 1;
export const windowOf = runtime => {
  const ms = Number(runtime?.incomingSnapWindowMs ?? INCOMING_DEFAULT_WINDOW_MS);
  return Number.isFinite(ms) ? Math.max(0, Math.min(MAX_INCOMING_CHORD_WINDOW_MS, ms)) : 0;
};

/** Every setting that places sounding notes, as one comparable key. */
export const placementKey = runtime => [driftOf(runtime), radiusOf(runtime), protectOf(runtime), deviationOf(runtime),
  stabilityOf(runtime), depthOf(runtime), costOf(runtime), stepsOf(runtime), frameOrderOf(runtime), adaptsAll(runtime), adaptsAuto(runtime),
  // Pull Home acts only in Auto Adapt.
  adaptsAuto(runtime) ? homewardOf(runtime) : null, substituteOf(runtime)].join("|");

/** Cents of scale step `step` (equaves included). */
export const stepCents = (tuning, step) => {
  const size = tuning.scale.length;
  return Math.floor(step / size) * (tuning.equivInterval ?? 1200) + tuning.scale[((step % size) + size) % size];
};

/**
 * The frame collection for the keys' tuning and settings: null without exact
 * ratios, and at Modulation Depth 0 unless the chord is still in a frame.
 */
export const collectionOf = keys => {
  const runtime = keys.inputRuntime;
  const away = keys._incomingSnapFrame != null && keys._incomingSnapFrame.index !== 0;
  return depthOf(runtime) > 0 || away ? snapFrames(keys.tuning, frameOrderOf(runtime), stepsOf(runtime)) : null;
};

/** Whether a frame (from any collection) can place pitches in this one. */
const fitsCollection = (collection, frame) => Array.isArray(frame?.monzo) && frame.monzo.length === collection.length;

/**
 * A frame as the current collection knows it: its own object when it has the
 * frame, else the frame itself (a note keeps sounding where it is after Modulation
 * Steps or the radius measure change), else home.
 */
export const resolveFrame = (collection, frame) => {
  if (!collection) return null;
  if (!frame) return collection.home;
  return collection.byKey.get(frame.key) ?? (fitsCollection(collection, frame) ? frame : collection.home);
};

/** A note's frame (home when unknown). */
export const frameOf = (collection, hex) => resolveFrame(collection, hex?._incomingSnapFrame);

/** The pitch a snapped note sounds, as a monzo; null without a collection. */
export const soundingMonzo = (collection, hex) =>
  collection ? stepMonzo(collection, frameOf(collection, hex), hex._incomingSnapSteps) : null;

/** The frame note `i` of a result sounds in: its substitute's (Enharmonic Substitution), else the chord's. */
export const frameAt = (result, i) => result?.frames?.[i] ?? result?.frame ?? null;

/** Cents a frame transposes by: 0 at home or without one. */
export const frameCentsOf = frame => Number.isFinite(frame?.cents) ? frame.cents : 0;

/** Cents a snapped incoming note sounds above its key (its frame's transposition); 0 otherwise. */
export const incomingSnapFrameOffset = hex => hex?._incomingSnap ? frameCentsOf(hex._incomingSnapFrame) : 0;

/** `value` moved by a frame offset; non-finite values (no neighbour) stay as they are. */
export const shiftByFrame = (value, offset) => offset && Number.isFinite(value) ? value + offset : value;
