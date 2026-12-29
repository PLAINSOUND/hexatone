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
// This module handles notes: snapping and moving them; incoming-chord-window.js
// holds new notes back for the Chord Window.
// A moved note is always retuned in place and its light moves. Notes kept
// where they sound (New Notes and Auto Adapt) are shown in the chord's frame
// all the same (showChordInFrame), so a chord never shows two frames at once.
// Switching Snap
// itself retunes every sounding note in place, whatever the rearticulation
// setting (followIncomingSnapChange in incoming-tuning-runtime.js).

import {
  FRAME_ORDER_HARMONIC_ODD, FRAME_ORDER_PRIME_ODD, enharmonicSubstitute, frameIdentity, framesAtDepth, stepInFrame, stepMonzo, transpositionRadius,
} from "../tuning/adaptive/frames.js";
import { incomingSnapFrameLabel } from "./incoming-snap-labels.js";
import { MAX_FRAMES_TRIED, fixSoundingFifthsOctaves, movesFor, settleFrame, solve, solveNewNotes, soundingChord,
  startCleanAfterPause } from "./incoming-snap-search.js";
import {
  FIRST_NOTE_EXACT, adaptsAll, adaptsAuto, collectionOf, depthOf, driftOf, firstPullOf, frameAt, frameCentsOf, frameOf, placementKey,
  radiusOf, shiftByFrame, soundingMonzo, stepCents, substituteOf,
} from "./incoming-snap-settings.js";
import { CHORD_RADIUS_PRIME, chordDegreeMonzos } from "../tuning/adaptive/radius.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import { scaleIdentityForDegree } from "./live-hex-runtime.js";
import { moveSustainedHexCoords } from "./sounding-note-runtime.js";

export {
  INCOMING_ADAPT_ALL, INCOMING_ADAPT_AUTO, INCOMING_ADAPT_NEW, INCOMING_AUTO_MAX_MOVE, INCOMING_DEFAULT_ADAPT, INCOMING_DEFAULT_DEVIATION, INCOMING_DEFAULT_DRIFT,
  INCOMING_DEFAULT_FIRST_PULL, INCOMING_DEFAULT_FRAME_ORDER, INCOMING_DEFAULT_HOMEWARD, INCOMING_DEFAULT_MOD_COST, INCOMING_DEFAULT_MOD_DEPTH, INCOMING_DEFAULT_MOD_STEPS, INCOMING_DEFAULT_PROTECT, INCOMING_DEFAULT_RADIUS,
  INCOMING_DEFAULT_SUBSTITUTE, INCOMING_DEFAULT_WINDOW_MS, INCOMING_FRAME_EVENT, MAX_INCOMING_CHORD_WINDOW_MS, MAX_INCOMING_HOMEWARD,
  MAX_INCOMING_MOD_COST, MAX_INCOMING_SUBSTITUTE, incomingSnapFrameOffset,
} from "./incoming-snap-settings.js";
export { MAX_FRAMES_TRIED, incomingSnapFrameNow } from "./incoming-snap-search.js";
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
    return { steps: forced.steps, frame: forced.frame, moves: [], pitch: forced.pitch, hz: forced.hz, bend: forced.bend };
  }
  const nearest = findNearestDegree(pitchCents, keys.tuning.scale, keys.tuning.equivInterval);
  if (nearest === null) return null;
  const chord = driftOf(keys.inputRuntime) > 0 ? soundingChord(keys, adaptsAll(keys.inputRuntime)) : [];
  // A lone note: placed against the last chord (placeLone), or on its nearest key.
  if (!chord.length) {
    startCleanAfterPause(keys);
    const { steps, frame } = placeLone(keys, pitchCents, nearest);
    const settle = frame ? () => settleFrame(keys, [], { steps: [steps], frame }, 1) : null;
    return { steps, frame, moves: [], settle };
  }
  const { result, chord: placed } = place(keys, chord, [pitchCents]);
  // `frame`: the note's own (a substitute's); `chordFrame`: the chord's, as the Chord Window shows it.
  return { steps: result.steps.at(-1), frame: frameAt(result, result.steps.length - 1), chordFrame: result.frame,
    moves: movesFor(placed, result), settle: () => settleFrame(keys, placed, result, 1) };
}

/**
 * The last chord's notes as fixed chord entries, sounding where they did:
 * the context for a lone note. Empty when there is none, or it belongs to
 * another tuning or Modulation Steps.
 */
function lastChordContext(keys, collection) {
  const context = keys._incomingSnapLastChord;
  if (!collection || context?.collection !== collection) return [];
  return context.notes.map(({ steps, frame }) => ({ movable: false, notePlayed: null, hex: {
    _incomingSnap: true, _incomingSnapSteps: steps, _incomingSnapFrame: frame,
    _incomingSnapCents: stepCents(keys.tuning, steps) + frameCentsOf(frame),
  } }));
}

// A lone note keeps its home key when that lies within half a syntonic comma
// of the played pitch: nearer the key than its comma-shifted neighbour, so
// tempered input (12edo) stays home. Past that, a frame wins only with a key
// nearer by more than LONE_HOME_MARGIN (cents).
const LONE_HOME_TOLERANCE = 1200 * Math.log2(81 / 80) / 2;
const LONE_HOME_MARGIN = 1;

/**
 * A lone new note, nothing else sounding, with Chord Drift on. Home's nearest
 * key when within LONE_HOME_TOLERANCE; else so too, unless a frame Modulation Depth allows (simplest first, at most
 * MAX_FRAMES_TRIED) has a key nearer the played pitch by more than
 * LONE_HOME_MARGIN. Then the last chord, as if it still sounded, picks the
 * frame (so a melody keeps the harmony just heard) when that beats home too;
 * else the nearest such key. All within Chord Drift. After a pause
 * (startCleanAfterPause) there is no last chord.
 */
function placeLone(keys, pitch, nearest = findNearestDegree(pitch, keys.tuning.scale, keys.tuning.equivInterval)) {
  if (!nearest) return null;
  const runtime = keys.inputRuntime;
  const drift = driftOf(runtime);
  const collection = collectionOf(keys);
  const home = { steps: nearest.steps, frame: collection?.home ?? null };
  // A note played alone, nothing else sounding: First Note Pull takes the
  // simplest pitch against 1/1 near it, the same each time. After a chord of
  // the phrase, the chord's frame goes first, so a melody keeps it on a tie,
  // if Modulation Depth still allows it. With no key in reach, the note is
  // placed as without the pull.
  const count = collection && drift > 0 ? framesAtDepth(collection, depthOf(runtime)) : 0;
  if (firstPullOf(runtime) > 0) {
    const last = keys._incomingSnapPhraseChord ? collection?.byKey.get(keys._incomingSnapPhraseFrame?.key) : null;
    const pulled = pulledFirstNote(keys, pitch, nearest.steps, last && last !== collection.home && last.index <= count ? last : null);
    if (pulled) return pulled;
  }
  if (!count) return home;
  const limit = drift + 1e-7;
  const distanceOf = (steps, frame) => Math.abs(stepCents(keys.tuning, steps) + frameCentsOf(frame) - pitch);
  if (distanceOf(home.steps, home.frame) <= LONE_HOME_TOLERANCE) return home;
  // Home is held to the margin: it wins unless a frame is clearly nearer.
  const homeDistance = distanceOf(home.steps, home.frame) - LONE_HOME_MARGIN;
  const window = substituteOf(runtime);
  let best = null;
  for (const frame of collection.frames.slice(0, Math.min(count, MAX_FRAMES_TRIED))) {
    const found = findNearestDegree(pitch - frameCentsOf(frame), keys.tuning.scale, keys.tuning.equivInterval);
    if (!found) continue;
    // Enharmonic Substitution: a key spelled too complex in this frame gives way to its substitute, if one lies within the window.
    let spot = { steps: found.steps, frame };
    if (window > 0) {
      const substitute = enharmonicSubstitute(collection, stepMonzo(collection, frame, found.steps), window, count, radiusOf(runtime));
      if (substitute) spot = { steps: substitute.steps, frame: substitute.frame };
    }
    const distance = distanceOf(spot.steps, spot.frame);
    if (distance <= limit && distance < homeDistance && (!best || distance < best.distance - 1e-7)) {
      best = { ...spot, distance };
    }
  }
  if (!best) return home;
  const context = lastChordContext(keys, collection);
  if (context.length) {
    const result = solve(keys, context, [pitch]);
    const steps = result?.steps.at(-1);
    const frame = result ? frameAt(result, result.steps.length - 1) : null;
    if (frame && frame.index <= count && collection.byKey.get(frame.key) === frame &&
        distanceOf(steps, frame) <= limit && distanceOf(steps, frame) < homeDistance) return { steps, frame };
  }
  return best;
}

/**
 * First Note Pull: within the window around the played pitch, the key whose
 * sounding pitch class is simplest against 1/1 (the chosen radius measure,
 * without the factors of 2: a lone note's octave says nothing of how simple
 * it is), at home or in a frame Modulation Depth allows (at most
 * MAX_FRAMES_TRIED). Ties go to the simpler frame, then the nearer key. A
 * pitch within FIRST_NOTE_EXACT of its home key keeps that key. The nearest
 * home key competes too, outside the window if within Chord Drift: the pull
 * never takes a pitch less simple than that. `first` (the last chord's frame,
 * or null): tried before home, so it wins ties, and an exact home pitch it
 * holds sounds there. Null when no key lies within either limit.
 */
function pulledFirstNote(keys, pitch, nearestSteps, first = null) {
  const runtime = keys.inputRuntime;
  const window = firstPullOf(runtime);
  const collection = collectionOf(keys);
  const home = collection?.home ?? null;
  const distanceOf = (steps, frame) => Math.abs(stepCents(keys.tuning, steps) + frameCentsOf(frame) - pitch);
  const kept = { steps: nearestSteps, frame: home };
  if (!(distanceOf(nearestSteps, home) > FIRST_NOTE_EXACT)) {
    const there = first ? stepInFrame(collection, first, stepMonzo(collection, home, nearestSteps)) : null;
    return there != null ? { steps: there, frame: first } : kept;
  }
  const measure = radiusOf(runtime);
  const pitchClass = measure === CHORD_RADIUS_PRIME ? FRAME_ORDER_PRIME_ODD : FRAME_ORDER_HARMONIC_ODD;
  let radiusOf1 = null;
  if (collection) {
    radiusOf1 = (steps, frame) => transpositionRadius(stepMonzo(collection, frame, steps), pitchClass);
  } else {
    const size = keys.tuning.scale.length;
    const degrees = chordDegreeMonzos(keys.tuning)?.degrees ?? null;
    radiusOf1 = steps => {
      const monzo = degrees?.[((steps % size) + size) % size];
      return monzo ? transpositionRadius(monzo, pitchClass) : null;
    };
  }
  const frames = first ? [first, home] : [home];
  if (collection) {
    frames.push(...collection.frames.slice(0, Math.min(framesAtDepth(collection, depthOf(runtime)), MAX_FRAMES_TRIED))
      .filter(frame => frame !== first));
  }
  // Keys within the window compete with the nearest home key (within Chord Drift); with none simpler, the note keeps it.
  const homeNear = distanceOf(nearestSteps, home) <= driftOf(runtime) + 1e-9;
  let best = null, bestRadius = (homeNear ? radiusOf1(nearestSteps, home) : null) ?? Infinity, bestIndex = frames.indexOf(home);
  frames.forEach((frame, index) => {
    const found = findNearestDegree(pitch - frameCentsOf(frame), keys.tuning.scale, keys.tuning.equivInterval);
    if (!found) return;
    for (const direction of [-1, 1]) {
      for (let steps = direction < 0 ? found.steps : found.steps + 1; distanceOf(steps, frame) <= window + 1e-9; steps += direction) {
        const radius = radiusOf1(steps, frame);
        if (radius == null) continue;
        const better = radius < bestRadius - 1e-9 || (Math.abs(radius - bestRadius) <= 1e-9 &&
          (index < bestIndex || (index === bestIndex && best && distanceOf(steps, frame) < distanceOf(best.steps, best.frame) - 1e-9)));
        if (better) { best = { steps, frame }; bestRadius = radius; bestIndex = index; }
      }
    }
  });
  if (!best) return homeNear ? kept : null;
  // Enharmonic Substitution, as for any lone note: a pitch spelled too
  // complex takes its substitute, if that too lies within the window.
  const substitute = substituteOf(runtime);
  if (collection && substitute > 0) {
    const count = framesAtDepth(collection, depthOf(runtime));
    const found = enharmonicSubstitute(collection, stepMonzo(collection, best.frame, best.steps), substitute, count, measure);
    if (found && distanceOf(found.steps, found.frame) <= window + 1e-9) return { steps: found.steps, frame: found.frame };
  }
  return best;
}

/** The sounding chord with new pitches, by the Adapt mode: { result, chord } (chord marks notes that may move). */
export function place(keys, chord, pitches) {
  const runtime = keys.inputRuntime;
  if (!chord.length) startCleanAfterPause(keys);
  if (!chord.length && pitches.length === 1) {
    const lone = placeLone(keys, pitches[0]);
    if (lone) return { result: { steps: [lone.steps], frame: lone.frame }, chord };
  }
  if (adaptsAll(runtime)) return { result: solve(keys, chord, pitches), chord };
  return solveNewNotes(keys, chord, pitches, adaptsAuto(runtime));
}

const inputAddressOf = (hex, notePlayed) => hex._liveInputAddress ??
  (notePlayed != null ? { channel: Math.floor(notePlayed / 128) + 1, note: notePlayed % 128 } : null);

function moveInPlace(keys, hex, notePlayed, targetSteps, frame, { unlight = true, keepPitch = false } = {}) {
  // The same placement a new note gets: raster filter and distinct hexes.
  const address = inputAddressOf(hex, notePlayed);
  // Same key, new frame: it stays where it is (placement would see its own key as taken).
  const sameKey = targetSteps === hex._incomingSnapSteps && hex.coords && unlight;
  const placed = sameKey ? { steps: targetSteps, coords: hex.coords }
    : typeof keys._placeScaleSteps === "function"
      ? keys._placeScaleSteps(targetSteps, address)
      : { steps: targetSteps, coords: keys.coordResolver?.coordForSteps(targetSteps, address) };
  const { steps, coords } = placed;
  if (!coords) return false;
  // Shown in another frame (keepPitch): exactly this step's key. A raster
  // filter may substitute another degree, which would sound another pitch;
  // then the note keeps its key and identity.
  if (keepPitch && steps !== targetSteps) return false;
  const previous = sameKey ? null : hex.coords;
  const [keyCents, , , , , keyPrev, keyNext] = typeof keys.hexCoordsToLiveCents === "function"
    ? keys.hexCoordsToLiveCents(coords) : keys.hexCoordsToCents(coords);
  // In a frame the key sounds the frame's transposition higher.
  const offset = frameCentsOf(frame);
  const cents = shiftByFrame(keyCents, offset);
  const centsPrev = shiftByFrame(keyPrev, offset);
  const centsNext = shiftByFrame(keyNext, offset);
  const base = hex._baseCents ?? hex.cents;
  // An MTS change since the note was played (in its base) moves with it to the new key.
  const mts = hex._incomingMtsBend ?? 0;
  // The key must sound the note's pitch; if not, it keeps its identity.
  if (keepPitch && !(Math.abs(cents + mts - base) < 1e-6)) return false;
  const bend = Number.isFinite(hex.cents) && Number.isFinite(base) ? hex.cents - base : 0;
  hex.coords = coords;
  hex._baseCents = cents + mts;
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
  // A note shown in another frame sounds as before: nothing to retune.
  if (!keepPitch) hex.retune?.(cents + mts + bend);
  const entry = keys.state.activeMidiByChannel?.get(hex._inputChannel);
  if (entry?.hex === hex) entry.baseCents = cents + mts;
  // A sustained voice's old key must no longer count as sounding.
  moveSustainedHexCoords(keys.state, hex, previous);
  if (previous && unlight) keys.hexOff(previous);
  if (hex._liveInputAddress) keys.coordResolver?.rememberCoordsForInputAddress?.(hex._liveInputAddress, coords);
  keys._drawSoundingHex?.(hex);
  return true;
}

/**
 * Show every sounding snapped note of the current modulation in the chord's
 * `frame`: a note kept in another frame (New Notes and Auto Adapt keep
 * sounding notes where they are) moves to the key that sounds its pitch in
 * `frame`, spelled there. Only its light and label change, not its pitch, so
 * a new note never shares a key with a note of another frame. A frame without
 * the note's pitch leaves it where it is.
 */
export function showChordInFrame(keys, frame) {
  const collection = collectionOf(keys);
  if (!collection || !frame) return;
  const target = collection.byKey.get(frame.key) ?? frame;
  const chord = soundingChord(keys, false);
  let moved = false;
  for (const { hex, notePlayed } of chord) {
    if (hex.release || frameOf(collection, hex).key === target.key) continue;
    const steps = stepInFrame(collection, target, soundingMonzo(collection, hex));
    if (steps == null) continue;
    // A raster filter may keep it where it is: then nothing needs drawing again.
    if (moveInPlace(keys, hex, notePlayed ?? hex._notePlayed, steps, target, { keepPitch: true })) moved = true;
  }
  // A note that shared a key with a moved one was unlit with it: draw them all again.
  if (moved) for (const { hex } of chord) keys._drawSoundingHex?.(hex);
}

/** Move held notes to their new keys, retuning in place (pressure, timbre, and bend stay). */
export function applyIncomingSnapMoves(keys, moves) {
  for (const { hex, notePlayed, steps, frame } of moves ?? []) moveInPlace(keys, hex, notePlayed, steps, frame);
}

/**
 * Snap switched on while incoming notes sound: each note (`{ hex, notePlayed }`,
 * sounding at its incoming pitch) moves to a key in place, without
 * rearticulating, placed as if all were played now: a lone note as any lone
 * note (First Note Pull), several as a Chord Window's.
 */
export function snapIncomingNotesInPlace(keys, notes) {
  const collection = collectionOf(keys);
  const home = collection?.home ?? null;
  startCleanAfterPause(keys);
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
    // As for a note played with Snap on: its key is nearest its pitch as bent
    // then, so an MPE bend moves it from the bend it began with.
    if (hex._incomingPlayedBend) {
      hex._scaleModeBendAnchor14 = hex._incomingPlayedBend.bend14;
      hex._scaleModeBendAnchor21 = hex._incomingPlayedBend.bend21;
    }
    hex._incomingSnapCents = cents;
    hex._incomingSnapSteps = nearest.steps;
    hex._incomingSnapFrame = home;
    // Placed as if played now, it belongs to the current modulation.
    hex._modulationCents = Number(keys._activeFrame?.()?.transpositionCents ?? 0);
    // It enters on its nearest key, as a note played now would.
    recordIncomingSnapEntry(keys, hex, home);
    placed.push({ hex, notePlayed });
  }
  if (!placed.length) return;
  // Every sounding snapped note forms the chord, placed from its played pitch.
  const chord = soundingChord(keys, true);
  const switched = new Set(placed.map(note => note.hex));
  const result = !(driftOf(keys.inputRuntime) > 0) ? null
    : chord.every(entry => switched.has(entry.hex)) ? place(keys, [], chord.map(entry => entry.hex._incomingSnapCents)).result
      : solve(keys, chord);
  const target = new Map(chord.map((entry, i) => [entry.hex, result
    ? { steps: result.steps[i], frame: frameAt(result, i) } : { steps: entry.hex._incomingSnapSteps, frame: home }]));
  // Notes already snapped move as in All Notes Adapt; the new ones leave their placeholder keys.
  for (const entry of chord) {
    const { steps, frame } = target.get(entry.hex);
    if (switched.has(entry.hex)) {
      moveInPlace(keys, entry.hex, entry.notePlayed ?? entry.hex._notePlayed, steps, frame, { unlight: false });
      recordIncomingSnapEntry(keys, entry.hex, frame);
    } else if (steps !== entry.hex._incomingSnapSteps || frame?.key !== entry.hex._incomingSnapFrame?.key) {
      moveInPlace(keys, entry.hex, entry.notePlayed, steps, frame);
    }
  }
  if (result) {
    settleFrame(keys, chord, result);
    showChordInFrame(keys, result.frame);
  }
}

/** All Notes Adapt: place every sounding note again from its played pitch. */
function replaceAll(keys) {
  const chord = soundingChord(keys, true);
  if (!chord.length) return;
  const result = solve(keys, chord);
  settleFrame(keys, chord, result);
  applyIncomingSnapMoves(keys, movesFor(chord, result));
  showChordInFrame(keys, result.frame);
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
/** How many snapped notes sound (held or sustained, any modulation): a pedal or Latch release counts only if it drops. */
export const incomingSnapSoundingCount = keys => soundingChord(keys, false, { everyModulation: true }).length;

export function followIncomingRelease(keys) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap) return;
  // A pause is timed from here (startCleanAfterPause).
  keys._incomingSnapReleasedAt = Date.now();
  if (adaptsAll(runtime)) { replaceAll(keys); return; }
  if (!adaptsAuto(runtime) || driftOf(runtime) <= 0) return;
  const fix = fixSoundingFifthsOctaves(keys, soundingChord(keys, false));
  if (!fix) return;
  settleFrame(keys, fix.chord, fix.result);
  applyIncomingSnapMoves(keys, movesFor(fix.chord, fix.result));
  showChordInFrame(keys, fix.result.frame);
}
