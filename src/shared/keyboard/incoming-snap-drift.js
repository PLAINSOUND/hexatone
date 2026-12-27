// MIDI with Incoming Tuning + Snap to Current Hexatone Tuning: Chord Drift.
//
// The Sequencer's chord search (chooseChordSteps) places incoming notes as a
// chord rather than each on its own nearest degree. Live notes arrive one at
// a time, so the chord is the incoming notes already sounding plus the new one:
// - "new" (New Notes Adapt): sounding notes keep their keys; the new note's
//   key is chosen to fit them. Releases move nothing.
// - "all" (All Notes Adapt): every sounding note, held or sustained, is placed
//   again from its played pitch when a note is added or released, or a Chord
//   Drift setting changes. At 0 Stability the keys depend only on the sounding
//   notes' played pitches and the settings, never on the order they arrived
//   in; Stability limits how far a sounding note may move from the key it
//   got when it was played (its entry key), so the same notes and settings
//   always give the same keys, whatever the fader did before.
// Modulation (testing): with Modulation Depth above 0, the chord may instead be
// placed in a frame, the scale transposed by an interval between two of its
// degrees (shared/tuning/adaptive/frames.js); it lights the keys it is placed on and
// sounds the transposition higher. Each frame costs Modulation Cost × its
// radius from home, added to the chord's radius; the lowest total wins.
// Frames holding a tone of the sounding (or last) chord are tried first,
// simplest first, at most MAX_FRAMES_TRIED of them.
//
// Modules: incoming-snap-settings.js (defaults, accessors, shared helpers),
// incoming-snap-search.js (placing a chord, choosing a frame),
// incoming-snap-labels.js (HEJI labels in a frame), and the shared maths in
// shared/tuning/adaptive/ (chord search, radius, protected ratios, frames).
// This module handles notes: snapping, moving, and the Chord Window.
// A moved note is always retuned in place and its light moves. Switching Snap
// itself retunes sounding notes in place, or rearticulates held ones when
// `Change patches immediately and rearticulate` is on (followIncomingSnapChange
// in incoming-tuning-runtime.js).

import { frameIdentity, stepMonzo } from "../tuning/adaptive/frames.js";
import { incomingSnapFrameLabel } from "./incoming-snap-labels.js";
import { fixSoundingFifthsOctaves, movesFor, settleFrame, solve, solveNewNotes, soundingChord } from "./incoming-snap-search.js";
import {
  adaptsAll, adaptsAuto, collectionOf, driftOf, frameCentsOf, frameOf, placementKey, shiftByFrame, stepCents, windowOf,
} from "./incoming-snap-settings.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import { scaleIdentityForDegree } from "./live-hex-runtime.js";
import { moveSustainedHexCoords } from "./sounding-note-runtime.js";

export {
  INCOMING_ADAPT_ALL, INCOMING_ADAPT_AUTO, INCOMING_ADAPT_NEW, INCOMING_AUTO_MAX_MOVE, INCOMING_DEFAULT_ADAPT, INCOMING_DEFAULT_DEVIATION, INCOMING_DEFAULT_DRIFT,
  INCOMING_DEFAULT_MOD_COST, INCOMING_DEFAULT_MOD_DEPTH, INCOMING_DEFAULT_PROTECT, INCOMING_DEFAULT_RADIUS,
  INCOMING_DEFAULT_WINDOW_MS, INCOMING_FRAME_EVENT, MAX_INCOMING_CHORD_WINDOW_MS, MAX_INCOMING_MOD_COST,
  incomingSnapFrameOffset,
} from "./incoming-snap-settings.js";
export { MAX_FRAMES_TRIED } from "./incoming-snap-search.js";
export { incomingSnapFrameLabel };

/** Record where a new note sounds: its frame, and its entry pitch for Stability. */
export function recordIncomingSnapEntry(keys, hex, frame) {
  const collection = collectionOf(keys);
  const steps = hex._incomingSnapSteps;
  const offset = frameCentsOf(frame);
  hex._incomingSnapFrame = frame ?? null;
  hex._incomingSnapEntrySteps = steps;
  hex._incomingSnapEntryCents = stepCents(keys.tuning, steps) + offset;
  hex._incomingSnapEntryMonzo = collection ? stepMonzo(collection, frameOf(collection, hex), steps) : null;
  if (collection && frame && frame !== collection.home && hex._noteContext) {
    const identity = frameIdentity(collection, frame, steps);
    hex._noteContext.scaleRatioText = identity.ratioText;
    hex._noteContext.scaleMonzo = identity.monzo;
    const label = incomingSnapFrameLabel(keys, hex);
    if (label != null) {
      hex._noteContext.displayLabel = label;
      keys._drawSoundingHex?.(hex);
    }
  }
}

/**
 * The scale step for a new incoming snapped note, and the held notes that move
 * with it ("all"). Without drift or other sounding notes: the nearest degree.
 * `settle`, when given, records the chord's frame: call it once the note sounds.
 */
export function snapIncomingNote(keys, notePlayed, pitchCents) {
  const forced = keys._incomingSnapForcedSteps?.get(notePlayed);
  if (forced != null) {
    keys._incomingSnapForcedSteps.delete(notePlayed);
    // Played as it arrived in the Chord Window.
    return { steps: forced.steps, frame: forced.frame, moves: [], pitch: forced.pitch, hz: forced.hz };
  }
  const nearest = findNearestDegree(pitchCents, keys.tuning.scale, keys.tuning.equivInterval);
  if (nearest === null) return null;
  const chord = driftOf(keys.inputRuntime) > 0 ? soundingChord(keys, adaptsAll(keys.inputRuntime)) : [];
  // A lone note sounds at home, on its nearest key.
  if (!chord.length) {
    const home = collectionOf(keys)?.home ?? null;
    const settle = home ? () => settleFrame(keys, [], { steps: [nearest.steps], frame: home }, 1) : null;
    return { steps: nearest.steps, frame: home, moves: [], settle };
  }
  const { result, chord: placed } = place(keys, chord, [pitchCents]);
  return { steps: result.steps.at(-1), frame: result.frame, moves: movesFor(placed, result),
    settle: () => settleFrame(keys, placed, result, 1) };
}

/** The sounding chord with new pitches, by the Adapt mode: { result, chord } (chord marks notes that may move). */
function place(keys, chord, pitches) {
  const runtime = keys.inputRuntime;
  if (adaptsAll(runtime)) return { result: solve(keys, chord, pitches), chord };
  return solveNewNotes(keys, chord, pitches, adaptsAuto(runtime));
}

const inputAddressOf = (hex, notePlayed) => hex._liveInputAddress ??
  (notePlayed != null ? { channel: Math.floor(notePlayed / 128) + 1, note: notePlayed % 128 } : null);

function moveInPlace(keys, hex, notePlayed, targetSteps, frame, { unlight = true } = {}) {
  // The same placement a new note gets: raster filter and distinct hexes.
  const address = inputAddressOf(hex, notePlayed);
  // Same key, new frame: it stays where it is (placement would see its own key as taken).
  const sameKey = targetSteps === hex._incomingSnapSteps && hex.coords && unlight;
  const placed = sameKey ? { steps: targetSteps, coords: hex.coords }
    : typeof keys._placeScaleSteps === "function"
      ? keys._placeScaleSteps(targetSteps, address)
      : { steps: targetSteps, coords: keys.coordResolver?.coordForSteps(targetSteps, address) };
  const { steps, coords } = placed;
  if (!coords) return;
  const previous = sameKey ? null : hex.coords;
  const [keyCents, , , , , keyPrev, keyNext] = typeof keys.hexCoordsToLiveCents === "function"
    ? keys.hexCoordsToLiveCents(coords) : keys.hexCoordsToCents(coords);
  // In a frame the key sounds the frame's transposition higher.
  const offset = frameCentsOf(frame);
  const cents = shiftByFrame(keyCents, offset);
  const centsPrev = shiftByFrame(keyPrev, offset);
  const centsNext = shiftByFrame(keyNext, offset);
  const base = hex._baseCents ?? hex.cents;
  const bend = Number.isFinite(hex.cents) && Number.isFinite(base) ? hex.cents - base : 0;
  hex.coords = coords;
  hex._baseCents = cents;
  hex._incomingSnapSteps = steps;
  hex._incomingSnapFrame = frame ?? null;
  hex.cents_prev = centsPrev;
  hex.cents_next = centsNext;
  if (hex._noteContext && typeof keys.getDisplayLabelAtCoords === "function") {
    hex._noteContext.displayLabel = keys.getDisplayLabelAtCoords(coords, {
      frame: hex._noteContext.frame,
      geometryMode: hex._noteContext.geometryMode,
    });
    // Snapshot capture reads the sounding ratio from here.
    const collection = collectionOf(keys);
    const identity = collection && frame && frame !== collection.home
      ? frameIdentity(collection, frame, steps) : scaleIdentityForDegree(keys, steps);
    hex._noteContext.scaleRatioText = identity?.ratioText;
    hex._noteContext.scaleMonzo = identity?.monzo;
    hex._noteContext.displayLabel = incomingSnapFrameLabel(keys, hex) ?? hex._noteContext.displayLabel;
  }
  if (Number.isFinite(hex._rasterOnsetSteps)) {
    hex._rasterOnsetSteps = steps;
    hex._rasterSteps = steps;
  }
  hex.retune?.(cents + bend);
  const entry = keys.state.activeMidiByChannel?.get(hex._inputChannel);
  if (entry?.hex === hex) entry.baseCents = cents;
  // A sustained voice's old key must no longer count as sounding.
  moveSustainedHexCoords(keys.state, hex, previous);
  if (previous && unlight) keys.hexOff(previous);
  if (hex._liveInputAddress) keys.coordResolver?.rememberCoordsForInputAddress?.(hex._liveInputAddress, coords);
  keys._drawSoundingHex?.(hex);
}

/** Move held notes to their new keys, retuning in place (pressure, timbre, and bend stay). */
export function applyIncomingSnapMoves(keys, moves) {
  for (const { hex, notePlayed, steps, frame } of moves ?? []) moveInPlace(keys, hex, notePlayed, steps, frame);
}

/**
 * Snap switched on while incoming notes sound: each note (`{ hex, notePlayed }`,
 * sounding at its incoming pitch) moves to a key in place, without
 * rearticulating, placed as a chord as if all were played now.
 */
export function snapIncomingNotesInPlace(keys, notes) {
  const collection = collectionOf(keys);
  const home = collection?.home ?? null;
  const placed = [];
  for (const { hex, notePlayed } of notes) {
    const hz = hex?._incomingPlayedHz;
    if (!hex || hex.release || !Number.isFinite(hz) || notePlayed == null) continue;
    const cents = keys._resolveScaleInputPitchCents(Math.floor(notePlayed / 128) + 1, notePlayed % 128, hz);
    const nearest = Number.isFinite(cents) ? findNearestDegree(cents, keys.tuning.scale, keys.tuning.equivInterval) : null;
    if (!nearest) continue;
    hex._incomingTuning = false;
    hex._incomingNoteHz = undefined;
    hex._incomingSnap = true;
    hex._incomingSnapCents = cents;
    hex._incomingSnapSteps = nearest.steps;
    hex._incomingSnapFrame = home;
    // It enters on its nearest key, as a note played now would.
    recordIncomingSnapEntry(keys, hex, home);
    placed.push({ hex, notePlayed });
  }
  if (!placed.length) return;
  // Every sounding snapped note forms the chord, placed from its played pitch.
  const chord = soundingChord(keys, true);
  const result = driftOf(keys.inputRuntime) > 0 && chord.length > 1 ? solve(keys, chord) : null;
  const target = new Map(chord.map((entry, i) => [entry.hex, result
    ? { steps: result.steps[i], frame: result.frame } : { steps: entry.hex._incomingSnapSteps, frame: home }]));
  // Notes already snapped move as in All Notes Adapt; the new ones leave their placeholder keys.
  const switched = new Set(placed.map(note => note.hex));
  for (const entry of chord) {
    const { steps, frame } = target.get(entry.hex);
    if (switched.has(entry.hex)) {
      moveInPlace(keys, entry.hex, entry.notePlayed ?? entry.hex._notePlayed, steps, frame, { unlight: false });
      recordIncomingSnapEntry(keys, entry.hex, frame);
    } else if (steps !== entry.hex._incomingSnapSteps || frame?.key !== entry.hex._incomingSnapFrame?.key) {
      moveInPlace(keys, entry.hex, entry.notePlayed, steps, frame);
    }
  }
  if (result) settleFrame(keys, chord, result);
}

/** All Notes Adapt: place every sounding note again from its played pitch. */
function replaceAll(keys) {
  const chord = soundingChord(keys, true);
  if (!chord.length) return;
  const result = solve(keys, chord);
  settleFrame(keys, chord, result);
  applyIncomingSnapMoves(keys, movesFor(chord, result));
}

/**
 * MTS retuned the note numbers of sounding snapped notes (`retuned`:
 * [{ hex, notePlayed }], their played pitch already updated): each is placed
 * as if played again. All Notes Adapt places every sounding note again; New
 * Notes and Auto Adapt place the retuned notes against the others, which stay
 * (Auto may still fix a false octave or fifth). Stability measures a retuned
 * note from its new key.
 */
export function followIncomingRetune(keys, retuned) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap || !retuned?.length) return;
  for (const { hex } of retuned) {
    hex._incomingSnapEntryCents = hex._incomingSnapEntrySteps = hex._incomingSnapEntryMonzo = undefined;
  }
  const moved = new Set(retuned.map(note => note.hex));
  if (driftOf(runtime) <= 0) {
    const home = collectionOf(keys)?.home ?? null;
    for (const { hex, notePlayed } of retuned) {
      const nearest = findNearestDegree(hex._incomingSnapCents, keys.tuning.scale, keys.tuning.equivInterval);
      if (nearest) moveInPlace(keys, hex, notePlayed, nearest.steps, home);
    }
  } else if (adaptsAll(runtime)) {
    replaceAll(keys);
  } else {
    const others = soundingChord(keys, false).filter(entry => !moved.has(entry.hex));
    const { result, chord: placed } = place(keys, others, retuned.map(note => note.hex._incomingSnapCents));
    retuned.forEach(({ hex, notePlayed }, i) => {
      const step = result.steps[others.length + i];
      if (Number.isFinite(step)) moveInPlace(keys, hex, notePlayed, step, result.frame);
    });
    settleFrame(keys, placed, result, retuned.length);
    applyIncomingSnapMoves(keys, movesFor(placed, result));
  }
  for (const { hex } of retuned) recordIncomingSnapEntry(keys, hex, hex._incomingSnapFrame);
}

/** All Notes Adapt: a changed drift, deviation, stability, radius, protection, modulation, or mode places the sounding notes again. */
export function followIncomingDriftChange(keys, previousRuntime) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap || !adaptsAll(runtime)) return;
  if (placementKey(previousRuntime) === placementKey(runtime)) return;
  replaceAll(keys);
}

/**
 * After a release (key, sustain pedal, or Latch): All Notes Adapt places the
 * notes still sounding again; Auto Adapt fixes a false octave or fifth among
 * them, if a small move can.
 */
export function followIncomingRelease(keys) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap) return;
  if (adaptsAll(runtime)) { replaceAll(keys); return; }
  if (!adaptsAuto(runtime) || driftOf(runtime) <= 0) return;
  const fix = fixSoundingFifthsOctaves(keys, soundingChord(keys, false));
  if (!fix) return;
  settleFrame(keys, fix.chord, fix.result);
  applyIncomingSnapMoves(keys, movesFor(fix.chord, fix.result));
}

// Chord Window (MAX_INCOMING_CHORD_WINDOW_MS): notes arriving within it of the
// first are held back and placed together, as a chord, then played. 0 plays
// each note at once.

/** Hold a new snapped note for the Chord Window. Returns true when held. */
export function holdForChordWindow(keys, event, notePlayed, pitchOf) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap || driftOf(runtime) <= 0 || keys._incomingSnapForcedSteps?.has(notePlayed)) {
    return false;
  }
  const ms = windowOf(runtime);
  if (ms <= 0) return false;
  // The same note again: the window holding it plays first, so both attacks sound.
  if (keys._incomingChordWindow?.events.has(notePlayed)) {
    clearTimeout(keys._incomingChordWindow.timer);
    flushChordWindow(keys);
  }
  const pending = keys._incomingChordWindow ??= { events: new Map(), timer: null };
  // The pitch as the note arrives: MTS may retune its note number before the window ends.
  // pitchOf gives { cents, hz }.
  const { cents, hz } = pitchOf(event) ?? {};
  pending.events.set(notePlayed, { event, pitch: cents, hz, at: Date.now(), release: null });
  if (pending.timer == null) pending.timer = setTimeout(() => flushChordWindow(keys), ms);
  return true;
}

/**
 * A note released inside the window still sounds, as long as it was held: it
 * plays with the window and is released that long after. Returns true when
 * the release is held back this way.
 */
export function releaseFromChordWindow(keys, event, notePlayed) {
  const note = keys._incomingChordWindow?.events.get(notePlayed);
  if (!note || keys._incomingChordReleasing) return false;
  note.release ??= { event, held: Date.now() - note.at };
  return true;
}

export function cancelChordWindow(keys) {
  const pending = keys._incomingChordWindow;
  if (pending?.timer != null) clearTimeout(pending.timer);
  keys._incomingChordWindow = null;
  for (const timer of keys._incomingChordReleases ?? []) clearTimeout(timer);
  keys._incomingChordReleases?.clear();
}

/** Release a note from the Chord Window after `held` ms, unless it was played again meanwhile. */
function releaseLater(keys, notePlayed, { event, held }) {
  const hex = keys.state.activeMidi?.get(notePlayed);
  const release = () => {
    if (hex && keys.state.activeMidi?.get(notePlayed) !== hex) return;
    keys._incomingChordReleasing = true;
    try { keys.midinoteOff(event); } finally { keys._incomingChordReleasing = false; }
  };
  // A note that did not sound (a Latch toggle) still clears its bookkeeping at once.
  if (!hex) { release(); return; }
  keys._incomingChordReleases ??= new Set();
  const timer = setTimeout(() => {
    keys._incomingChordReleases.delete(timer);
    release();
  }, Math.max(0, held));
  keys._incomingChordReleases.add(timer);
}

/** Place the held notes together with the sounding chord, then play them. */
export function flushChordWindow(keys) {
  const pending = keys._incomingChordWindow;
  keys._incomingChordWindow = null;
  if (!pending?.events.size) return;
  const group = [...pending.events.entries()]
    .map(([notePlayed, { event, pitch, hz, release }]) => ({ notePlayed, event, pitch, hz, release }))
    .filter(note => Number.isFinite(note.pitch));
  if (!group.length) return;
  const chord = soundingChord(keys, adaptsAll(keys.inputRuntime));
  // A lone note gets its nearest degree (the search needs two notes).
  const { result, chord: placed } = place(keys, chord, group.map(note => note.pitch));
  keys._incomingSnapForcedSteps ??= new Map();
  let sounded = false;
  group.forEach((note, i) => {
    const step = result.steps[chord.length + i];
    if (!Number.isFinite(step)) return;
    keys._incomingSnapForcedSteps.set(note.notePlayed, { steps: step, frame: result.frame, pitch: note.pitch, hz: note.hz });
    keys.midinoteOn(note.event);
    keys._incomingSnapForcedSteps.delete(note.notePlayed);
    sounded ||= keys.state.activeMidi?.has(note.notePlayed);
  });
  // The frame settles, and held notes move, only for new notes that sound.
  if (sounded) {
    settleFrame(keys, placed, result, group.length);
    applyIncomingSnapMoves(keys, movesFor(placed, result));
  }
  for (const note of group) if (note.release) releaseLater(keys, note.notePlayed, note.release);
}
