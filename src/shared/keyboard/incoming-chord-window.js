// Chord Window (MAX_INCOMING_CHORD_WINDOW_MS) for live Snap: notes arriving
// within it of the first are held back and placed together, as a chord, then
// played. 0 plays each note at once. This module owns every pending attack
// and every release it defers:
// - keys._incomingChordWindow: { events: notePlayed → { event, pitch, hz, bend, at, release }, timer }
// - keys._incomingChordReleases: notePlayed → { hex, timer }, notes released
//   inside the window, still sounding until their delayed release.
// A note keeps the pitch it arrived with, even if MTS retunes its note number
// before the window ends (a sender may retune a note number for its next use),
// or the modulation frame changes. Its bend is measured from where it stood as
// the note arrived (`bend`), so movement inside the window is heard.
// A release is decided by the sustain pedal and Latch as they are when the
// note is let go: with either on, the window plays at once and the release
// goes through them as usual; with both off, the note plays for as long as
// it was held and then ends, whatever the pedal or Latch do meanwhile.

import { applyIncomingSnapMoves, place, showChordInFrame } from "./incoming-snap-drift.js";
import { movesFor, settleFrame, soundingChord } from "./incoming-snap-search.js";
import { adaptsAll, driftOf, frameAt, windowOf } from "./incoming-snap-settings.js";

/** Cents the current modulation frame transposes Snap input by (see resolveScaleInputPitchCents). */
function transpositionOf(keys) {
  const cents = Number(keys._activeFrame?.()?.transpositionCents ?? 0);
  return Number.isFinite(cents) ? cents : 0;
}

/** Hold a new snapped note for the Chord Window. Returns true when held. */
export function holdForChordWindow(keys, event, notePlayed, pitchOf) {
  const runtime = keys.inputRuntime;
  if (!runtime?.incomingSnap || driftOf(runtime) <= 0 || keys._incomingSnapForcedSteps?.has(notePlayed)) {
    return false;
  }
  const ms = windowOf(runtime);
  if (ms <= 0) return false;
  // The same note again: the window holding it plays first, so both attacks sound.
  if (keys._incomingChordWindow?.events.has(notePlayed)) flushChordWindow(keys);
  const pending = keys._incomingChordWindow ??= { events: new Map(), timer: null };
  // pitchOf gives { cents, hz, bend }, as the note arrives.
  // The pitch is relative to the modulation frame it arrives in; `shift`
  // records that frame, so a modulation before the window ends keeps the pitch.
  const { cents, hz, bend } = pitchOf(event) ?? {};
  pending.events.set(notePlayed, { event, pitch: cents, hz, bend, shift: transpositionOf(keys), at: Date.now(), release: null });
  if (pending.timer == null) pending.timer = setTimeout(() => flushChordWindow(keys), ms);
  return true;
}

/**
 * A note released inside the window. With the pedal or Latch on, the window
 * plays at once and the release goes on as usual (returns false). Otherwise
 * the note plays with the window and ends as long after as it was held
 * (returns true: the release is taken).
 */
export function releaseFromChordWindow(keys, event, notePlayed) {
  const note = keys._incomingChordWindow?.events.get(notePlayed);
  if (!note || keys._incomingChordReleasing) return false;
  if (keys.state.sustain) {
    flushChordWindow(keys);
    return false;
  }
  note.release ??= { event, held: Date.now() - note.at };
  return true;
}

/** True while `hex` was let go inside the Chord Window and waits for its delayed release. */
export function awaitsChordWindowRelease(keys, hex) {
  if (!hex || !keys._incomingChordReleases?.size) return false;
  for (const entry of keys._incomingChordReleases.values()) if (entry.hex === hex) return true;
  return false;
}

/** Drop pending notes and delayed releases (PANIC, a new input, all notes off: the voices end there). */
export function cancelChordWindow(keys) {
  const pending = keys._incomingChordWindow;
  if (pending?.timer != null) clearTimeout(pending.timer);
  keys._incomingChordWindow = null;
  for (const { timer } of keys._incomingChordReleases?.values() ?? []) clearTimeout(timer);
  keys._incomingChordReleases?.clear();
}

/** End a note let go inside the window: no pedal or Latch holds it, as none did when it was let go. */
function releaseNow(keys, event) {
  const state = keys.state;
  const hex = state.activeMidi?.get(event.note.number + 128 * (event.message.channel - 1));
  // Latch, switched on meanwhile, took it into the sustained notes.
  if (hex) {
    const index = state.sustainedNotes.findIndex(([held]) => held === hex);
    if (index >= 0) state.sustainedNotes.splice(index, 1);
  }
  const sustain = state.sustain;
  state.sustain = false;
  keys._incomingChordReleasing = true;
  try { keys.midinoteOff(event); } finally {
    keys._incomingChordReleasing = false;
    state.sustain = sustain;
  }
}

/** Release a note from the Chord Window after `held` ms, unless it was played again meanwhile. */
function releaseLater(keys, notePlayed, { event, held }) {
  const hex = keys.state.activeMidi?.get(notePlayed);
  // A note that did not sound (a Latch toggle) still clears its bookkeeping at once.
  if (!hex) { releaseNow(keys, event); return; }
  const releases = keys._incomingChordReleases ??= new Map();
  const timer = setTimeout(() => {
    if (releases.get(notePlayed)?.timer !== timer) return;
    releases.delete(notePlayed);
    // Played again meanwhile: that attack has its own release.
    if (keys.state.activeMidi?.get(notePlayed) === hex) releaseNow(keys, event);
  }, Math.max(0, held));
  releases.set(notePlayed, { hex, timer });
}

/** Place the held notes together with the sounding chord, then play them. */
export function flushChordWindow(keys) {
  const pending = keys._incomingChordWindow;
  if (pending?.timer != null) clearTimeout(pending.timer);
  keys._incomingChordWindow = null;
  if (!pending?.events.size) return;
  const group = [...pending.events.entries()]
    .map(([notePlayed, { event, pitch, hz, bend, shift, release }]) =>
      ({ notePlayed, event, pitch: pitch + shift - transpositionOf(keys), hz, bend, release }));
  const placeable = group.filter(note => Number.isFinite(note.pitch));
  if (placeable.length) {
    // A note played again ends its earlier voice: that one takes no part, as without the window.
    const replaced = new Set(placeable.map(note => keys.state.activeMidi?.get(note.notePlayed)));
    const chord = soundingChord(keys, adaptsAll(keys.inputRuntime)).filter(entry => !replaced.has(entry.hex));
    // A lone note gets its nearest degree (the search needs two notes).
    const { result, chord: placed } = place(keys, chord, placeable.map(note => note.pitch));
    keys._incomingSnapForcedSteps ??= new Map();
    let sounded = false;
    placeable.forEach((note, i) => {
      const step = result.steps[chord.length + i];
      if (!Number.isFinite(step)) return;
      keys._incomingSnapForcedSteps.set(note.notePlayed, { steps: step, frame: frameAt(result, chord.length + i), pitch: note.pitch, hz: note.hz, bend: note.bend });
      keys.midinoteOn(note.event);
      keys._incomingSnapForcedSteps.delete(note.notePlayed);
      sounded ||= keys.state.activeMidi?.has(note.notePlayed);
    });
    // The frame settles, and held notes move, only for new notes that sound.
    if (sounded) {
      settleFrame(keys, placed, result, placeable.length);
      applyIncomingSnapMoves(keys, movesFor(placed, result));
      showChordInFrame(keys, result.frame);
    }
  }
  for (const note of group) if (note.release) releaseLater(keys, note.notePlayed, note.release);
}
