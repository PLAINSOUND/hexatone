// MIDI with Incoming Tuning + Snap to Current Hexatone Tuning: Chord Drift.
//
// The Sequencer's chord search (chooseChordSteps) places incoming notes as a
// chord rather than each on its own nearest degree. Live notes arrive one at
// a time, so the chord is the incoming notes already sounding plus the new one:
// - "new" (New Notes Adapt): sounding notes keep their keys; the new note's
//   key is chosen to fit them.
// - "all" (All Notes Adapt): physically held notes are placed again with the
//   new one and move if their key changes. Sustained notes stay where they are.
// A moved note restarts on its new key when `Change patches immediately and
// rearticulate` is on (and sustain is not holding notes); otherwise it is
// retuned in place and its light moves.

import { CHORD_RADIUS_PRIME, chooseChordSteps, chordSearchWithinBudget, clampChordDrift } from "../../sequencer_tab/chord-snap.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import { PATCH_REARTICULATION_KEY } from "../persistence/io-reload-policy.js";
import { scaleIdentityForDegree } from "./live-hex-runtime.js";

export const INCOMING_ADAPT_NEW = "new";
export const INCOMING_ADAPT_ALL = "all";

// Live defaults (the Sequencer keeps 33¢ drift and Harmonic Radius).
export const INCOMING_DEFAULT_DRIFT = 8;
export const INCOMING_DEFAULT_WINDOW_MS = 8;
export const INCOMING_DEFAULT_RADIUS = CHORD_RADIUS_PRIME;
export const INCOMING_DEFAULT_ADAPT = INCOMING_ADAPT_ALL;

const readRearticulation = () => {
  try { return localStorage.getItem(PATCH_REARTICULATION_KEY) === "true"; } catch { return false; }
};

const snapped = hex => hex && !hex.release && hex._incomingSnap &&
  Number.isFinite(hex._incomingSnapCents) && Number.isFinite(hex._incomingSnapSteps);

const driftOf = runtime => clampChordDrift(runtime?.incomingSnapDrift ?? INCOMING_DEFAULT_DRIFT);
const adaptsAll = runtime => (runtime?.incomingSnapAdapt ?? INCOMING_DEFAULT_ADAPT) === INCOMING_ADAPT_ALL;
const radiusOf = runtime => runtime?.incomingSnapRadius ?? INCOMING_DEFAULT_RADIUS;

/** Incoming snapped notes sounding now: held (movable in "all") and sustained. */
function soundingChord(keys, movable) {
  const held = [...(keys.state.activeMidi?.entries?.() ?? [])]
    .filter(([, hex]) => snapped(hex))
    .map(([notePlayed, hex]) => ({ hex, notePlayed, movable }));
  const heldHexes = new Set(held.map(entry => entry.hex));
  // sustainedNotes holds [hex, release velocity] pairs.
  const sustained = (keys.state.sustainedNotes ?? []).map(([hex]) => hex)
    .filter(hex => snapped(hex) && !heldHexes.has(hex))
    .map(hex => ({ hex, notePlayed: null, movable: false }));
  return [...held, ...sustained];
}

/** Steps for the sounding chord followed by the new pitches. */
function solve(keys, chord, newPitches = []) {
  const drift = driftOf(keys.inputRuntime);
  const tuning = { ...keys.tuning, chordRadius: radiusOf(keys.inputRuntime) };
  const pitches = [...chord.map(entry => entry.hex._incomingSnapCents), ...newPitches];
  // Over the search budget, sounding notes stay put rather than all jumping
  // back to their nearest keys; new notes take their nearest keys.
  const searchable = !(drift > 0) ||
    chordSearchWithinBudget(pitches.length, tuning.scale.length, drift, tuning.equivInterval);
  const fixed = [...chord.map(entry => entry.movable && searchable ? null : entry.hex._incomingSnapSteps),
    ...newPitches.map(() => null)];
  // Notes that stay where they are count as held pairs, as in the Sequencer.
  const held = fixed.map(step => step != null);
  return chooseChordSteps(pitches, tuning, drift, held, fixed);
}

const movesFor = (chord, steps) => chord
  .map((entry, i) => ({ ...entry, steps: steps[i] }))
  .filter(entry => entry.movable && entry.steps !== entry.hex._incomingSnapSteps);

/**
 * The scale step for a new incoming snapped note, and the held notes that move
 * with it ("all"). Without drift or other sounding notes: the nearest degree.
 */
export function snapIncomingNote(keys, notePlayed, pitchCents) {
  const forced = keys._incomingSnapForcedSteps?.get(notePlayed);
  if (forced != null) {
    keys._incomingSnapForcedSteps.delete(notePlayed);
    return { steps: forced, moves: [] };
  }
  const nearest = findNearestDegree(pitchCents, keys.tuning.scale, keys.tuning.equivInterval);
  if (nearest === null) return null;
  const chord = driftOf(keys.inputRuntime) > 0 ? soundingChord(keys, adaptsAll(keys.inputRuntime)) : [];
  if (!chord.length) return { steps: nearest.steps, moves: [] };
  const steps = solve(keys, chord, [pitchCents]);
  return { steps: steps.at(-1), moves: movesFor(chord, steps) };
}

const inputAddressOf = (hex, notePlayed) => hex._liveInputAddress ??
  (notePlayed != null ? { channel: Math.floor(notePlayed / 128) + 1, note: notePlayed % 128 } : null);

function moveInPlace(keys, hex, notePlayed, targetSteps) {
  // The same placement a new note gets: raster filter and distinct hexes.
  const address = inputAddressOf(hex, notePlayed);
  const placed = typeof keys._placeScaleSteps === "function"
    ? keys._placeScaleSteps(targetSteps, address)
    : { steps: targetSteps, coords: keys.coordResolver?.coordForSteps(targetSteps, address) };
  const { steps, coords } = placed;
  if (!coords) return;
  const previous = hex.coords;
  const [cents, , , , , centsPrev, centsNext] = typeof keys.hexCoordsToLiveCents === "function"
    ? keys.hexCoordsToLiveCents(coords) : keys.hexCoordsToCents(coords);
  const base = hex._baseCents ?? hex.cents;
  const bend = Number.isFinite(hex.cents) && Number.isFinite(base) ? hex.cents - base : 0;
  hex.coords = coords;
  hex._baseCents = cents;
  hex._incomingSnapSteps = steps;
  hex.cents_prev = centsPrev;
  hex.cents_next = centsNext;
  if (hex._noteContext && typeof keys.getDisplayLabelAtCoords === "function") {
    hex._noteContext.displayLabel = keys.getDisplayLabelAtCoords(coords, {
      frame: hex._noteContext.frame,
      geometryMode: hex._noteContext.geometryMode,
    });
    // Snapshot capture reads the key's ratio from here.
    const identity = scaleIdentityForDegree(keys, steps);
    hex._noteContext.scaleRatioText = identity?.ratioText;
    hex._noteContext.scaleMonzo = identity?.monzo;
  }
  if (Number.isFinite(hex._rasterOnsetSteps)) {
    hex._rasterOnsetSteps = steps;
    hex._rasterSteps = steps;
  }
  hex.retune?.(cents + bend);
  const entry = keys.state.activeMidiByChannel?.get(hex._inputChannel);
  if (entry?.hex === hex) entry.baseCents = cents;
  if (previous) keys.hexOff(previous);
  if (hex._liveInputAddress) keys.coordResolver?.rememberCoordsForInputAddress?.(hex._liveInputAddress, coords);
  keys._drawSoundingHex?.(hex);
}

function restart(keys, notePlayed, hex, steps) {
  keys._incomingSnapForcedSteps ??= new Map();
  keys._incomingSnapForcedSteps.set(notePlayed, steps);
  const message = { channel: Math.floor(notePlayed / 128) + 1 };
  const number = notePlayed % 128;
  keys.midinoteOff({ note: { number, rawRelease: 64 }, message });
  keys.midinoteOn({ note: { number, rawAttack: hex._velocityPlayed ?? 100 }, message });
  keys._incomingSnapForcedSteps.delete(notePlayed);
}

/**
 * Move held notes to their new keys. Fader moves always retune in place, and
 * so does per-channel (MPE) input: a restart's note-off would clear the
 * channel's pressure, timbre, and fine bend.
 */
export function applyIncomingSnapMoves(keys, moves, { allowRestart = true } = {}) {
  if (!moves?.length) return;
  const perChannel = !!(keys.inputRuntime?.mpeInput || keys.inputRuntime?.perChannelExpression);
  const rearticulate = allowRestart && !perChannel && !keys.state.sustain && readRearticulation();
  for (const { hex, notePlayed, steps } of moves) {
    if (rearticulate && notePlayed != null) restart(keys, notePlayed, hex, steps);
    else moveInPlace(keys, hex, notePlayed, steps);
  }
}

/** All Notes Adapt: a changed drift, radius, or mode places the held notes again. */
export function followIncomingDriftChange(keys, previousRuntime) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap || !adaptsAll(runtime)) return;
  if (driftOf(previousRuntime) === driftOf(runtime) && radiusOf(previousRuntime) === radiusOf(runtime) &&
    adaptsAll(previousRuntime)) return;
  const chord = soundingChord(keys, true);
  if (chord.length < 2) return;
  applyIncomingSnapMoves(keys, movesFor(chord, solve(keys, chord)), { allowRestart: false });
}

// Chord Window: notes arriving within this time of the first are held back and
// placed together, as a chord, then played. 0 plays each note at once.
export const MAX_INCOMING_CHORD_WINDOW_MS = 50;
const windowOf = runtime => {
  const ms = Number(runtime?.incomingSnapWindowMs ?? INCOMING_DEFAULT_WINDOW_MS);
  return Number.isFinite(ms) ? Math.max(0, Math.min(MAX_INCOMING_CHORD_WINDOW_MS, ms)) : 0;
};

/** Hold a new snapped note for the Chord Window. Returns true when held. */
export function holdForChordWindow(keys, event, notePlayed, pitchOf) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap || driftOf(runtime) <= 0 || keys._incomingSnapForcedSteps?.has(notePlayed)) {
    return false;
  }
  const ms = windowOf(runtime);
  if (ms <= 0) return false;
  const pending = keys._incomingChordWindow ??= { events: new Map(), timer: null, pitchOf };
  pending.events.set(notePlayed, event);
  pending.pitchOf = pitchOf;
  if (pending.timer == null) pending.timer = setTimeout(() => flushChordWindow(keys), ms);
  return true;
}

/**
 * A note released inside the window never sounds; returns true when it was
 * dropped. With the sustain pedal down or Latch on, the window plays at once
 * instead, so the release that follows is held as usual.
 */
export function releaseFromChordWindow(keys, notePlayed) {
  const pending = keys._incomingChordWindow;
  if (!pending?.events.has(notePlayed)) return false;
  if (keys.state.sustain || keys.state.latch) {
    if (pending.timer != null) clearTimeout(pending.timer);
    flushChordWindow(keys);
    return false;
  }
  pending.events.delete(notePlayed);
  if (!pending.events.size) cancelChordWindow(keys);
  return true;
}

export function cancelChordWindow(keys) {
  const pending = keys._incomingChordWindow;
  if (pending?.timer != null) clearTimeout(pending.timer);
  keys._incomingChordWindow = null;
}

/** Place the held notes together with the sounding chord, then play them. */
export function flushChordWindow(keys) {
  const pending = keys._incomingChordWindow;
  keys._incomingChordWindow = null;
  if (!pending?.events.size) return;
  const group = [...pending.events.entries()]
    .map(([notePlayed, event]) => ({ notePlayed, event, pitch: pending.pitchOf(event) }))
    .filter(note => Number.isFinite(note.pitch));
  if (!group.length) return;
  const chord = soundingChord(keys, adaptsAll(keys.inputRuntime));
  // A lone note gets its nearest degree (the search needs two notes).
  const steps = solve(keys, chord, group.map(note => note.pitch));
  keys._incomingSnapForcedSteps ??= new Map();
  let sounded = false;
  group.forEach((note, i) => {
    const step = steps[chord.length + i];
    if (!Number.isFinite(step)) return;
    keys._incomingSnapForcedSteps.set(note.notePlayed, step);
    keys.midinoteOn(note.event);
    keys._incomingSnapForcedSteps.delete(note.notePlayed);
    sounded ||= keys.state.activeMidi?.has(note.notePlayed);
  });
  // Held notes move only for new notes that sound.
  if (sounded) applyIncomingSnapMoves(keys, movesFor(chord, steps));
}
