// MIDI with Incoming Tuning: notes sound at the pitch they arrive with.
//
// As with the Sequencer's voices, a note has a placeholder key off the canvas,
// so no key lights up. With Snap to Current Hexatone Tuning, notes take the
// nearest scale degree instead, as in MIDI to Nearest Scale Degree, and light
// their key. Each
// note keeps the frequency of its MIDI note (hex._incomingNoteHz: from the MTS
// table, or 12edo), and MPE pitch bends and MTS retunings are measured from it.
// Pitches use the same cents as the Sequencer's voices: relative to degree 0,
// plus the OCT shift.

import Point from "./point.js";
import { snapIncomingNotesInPlace } from "./incoming-snap-drift.js";
import { moveSustainedHexCoords } from "./sounding-note-runtime.js";
import { awaitsChordWindowRelease } from "./incoming-chord-window.js";

/** A placeholder key for one incoming note, never on the canvas. */
export function nextIncomingCoords(keys) {
  const id = Number.isFinite(keys._incomingCoordSeed) ? keys._incomingCoordSeed : 0;
  keys._incomingCoordSeed = id + 1;
  // The Sequencer's placeholders count up from 9000; these count down.
  return new Point(-9000 - id, -9000 - id);
}

export const twelveEdoHz = (note) => 440 * Math.pow(2, (note - 69) / 12);

/** Synth cents for a frequency, with the current OCT shift. */
export function incomingTuningCents(keys, hz) {
  const fundamental = Number(keys.settings?.fundamental);
  if (!Number.isFinite(hz) || hz <= 0 || !Number.isFinite(fundamental) || fundamental <= 0) {
    return null;
  }
  const toReference = keys.tuning?.degree0toRef_asArray?.[0] ?? 0;
  const octaveShift = (keys.settings?.octave_offset || 0) * (keys.tuning?.equivInterval ?? 1200);
  return toReference + 1200 * Math.log2(hz / fundamental) + octaveShift;
}

/** The unbent frequency of an incoming MIDI note. MPE pitch comes from its bend. */
export function incomingNoteHz(keys, note) {
  if (keys.inputRuntime?.mpeInput) return twelveEdoHz(note);
  return keys._mtsInputTable?.get(note) ?? twelveEdoHz(note);
}

/** Synth cents for an incoming note bent by a normalized pitch bend (−1…+1). */
export function incomingBentCents(keys, hex, norm, rangeCents) {
  const hz = hex?._incomingNoteHz;
  if (!Number.isFinite(hz)) return null;
  return incomingTuningCents(keys, hz * Math.pow(2, (norm * rangeCents) / 1200));
}

/**
 * Retune sounding incoming notes after an MTS message. A note keeps any
 * pitch bend it has on top of its new tuning. A snapped note keeps its key and
 * frame and bends by the change, as an MTS pitch bend does; no other note moves.
 * @param {Map<number, number>} updates  MIDI note → Hz
 */
export function retuneIncomingNotes(keys, updates) {
  const runtime = keys.inputRuntime;
  if (!(runtime?.incomingTuning || runtime?.incomingSnap) || runtime.mpeInput || !updates?.size) return;
  const hexes = new Set([
    ...(keys.state?.activeMidi?.values?.() ?? []),
    ...(keys.state?.sustainedNotes ?? []).map(([hex]) => hex),
  ]);
  for (const hex of hexes) {
    if (!hex || hex.release || hex._notePlayed == null) continue;
    const hz = updates.get(hex._notePlayed % 128);
    // A bulk dump resends notes it leaves unchanged.
    if (!Number.isFinite(hz) || hz === hex._incomingPlayedHz) continue;
    if (hex._incomingSnap) {
      const resolve = value => keys._resolveScaleInputPitchCents?.(Math.floor(hex._notePlayed / 128) + 1, hex._notePlayed % 128, value);
      const cents = resolve(hz);
      const previous = resolve(hex._incomingPlayedHz);
      if (!Number.isFinite(cents) || !Number.isFinite(previous) || !Number.isFinite(hex.cents)) continue;
      // Switching Snap off, or on again, places the note from this pitch.
      hex._incomingPlayedHz = hz;
      // The change is part of the note's base pitch, as the wheel, Most
      // Recent Note, and OCT all bend from _baseCents; _incomingMtsBend keeps
      // it apart from the key's pitch for a move to another key (moveInPlace)
      // and for Snap off (unsnapInPlace: the played pitch already holds it).
      const delta = cents - previous;
      hex._incomingMtsBend = (hex._incomingMtsBend ?? 0) + delta;
      if (Number.isFinite(hex._baseCents)) hex._baseCents += delta;
      const entry = keys.state.activeMidiByChannel?.get(hex._inputChannel);
      if (entry?.hex === hex && Number.isFinite(entry.baseCents)) entry.baseCents += delta;
      // Most Recent Note keeps its target's base.
      if (keys._wheelTarget === hex && Number.isFinite(keys._wheelBaseCents)) keys._wheelBaseCents += delta;
      hex.retune?.(hex.cents + delta);
      continue;
    }
    if (!Number.isFinite(hex._incomingNoteHz)) continue;
    const cents = incomingTuningCents(keys, hz);
    if (cents == null) continue;
    const base = hex._baseCents ?? hex.cents;
    const bend = Number.isFinite(hex.cents) && Number.isFinite(base) ? hex.cents - base : 0;
    hex._incomingNoteHz = hz;
    // Switching Snap later places the note from this pitch.
    hex._incomingPlayedHz = hz;
    hex._baseCents = cents;
    hex.retune?.(cents + bend);
  }
}

const incomingMode = (runtime) => runtime?.incomingTuning ? "exact" : runtime?.incomingSnap ? "snap" : null;

/** Incoming notes sounding now, held and sustained: [{ hex, notePlayed, held }]. */
function soundingIncoming(keys) {
  const held = [...(keys.state.activeMidi?.entries?.() ?? [])]
    .filter(([, hex]) => hex && !hex.release && (hex._incomingTuning || hex._incomingSnap))
    // Let go inside the Chord Window, it is no longer held: it retunes in
    // place and ends at its delayed release.
    .map(([notePlayed, hex]) => ({ hex, notePlayed, held: !awaitsChordWindowRelease(keys, hex) }));
  const heldHexes = new Set(held.map(note => note.hex));
  const sustained = (keys.state.sustainedNotes ?? []).map(([hex]) => hex)
    .filter(hex => hex && !hex.release && !heldHexes.has(hex) && (hex._incomingTuning || hex._incomingSnap))
    .map(hex => ({ hex, notePlayed: hex._notePlayed ?? null, held: false }));
  return [...held, ...sustained];
}

/** Snap switched off: snapped notes sound their incoming pitch again, in place, and their keys go dark. */
function unsnapInPlace(keys, notes) {
  for (const { hex, notePlayed } of notes) {
    const hz = hex._incomingPlayedHz;
    if (!hex._incomingSnap || !Number.isFinite(hz) || notePlayed == null) continue;
    const cents = incomingTuningCents(keys, hz);
    if (cents == null) continue;
    const base = hex._baseCents ?? hex.cents;
    // The wheel's bend carries over; the MTS changes (in the base) are in the played pitch.
    const bend = Number.isFinite(hex.cents) && Number.isFinite(base) ? hex.cents - base : 0;
    hex._incomingMtsBend = undefined;
    const previous = hex.coords;
    hex.coords = nextIncomingCoords(keys);
    hex._incomingSnap = false;
    hex._incomingTuning = true;
    hex._incomingNoteHz = incomingNoteHz(keys, notePlayed % 128);
    hex._incomingSnapCents = hex._incomingSnapSteps = hex._incomingSnapFrame = undefined;
    // Snapped again later, it enters afresh (Stability measures from there).
    hex._incomingSnapEntryCents = hex._incomingSnapEntrySteps = hex._incomingSnapEntryMonzo = undefined;
    hex._baseCents = cents;
    hex.cents_prev = cents;
    hex.cents_next = cents;
    if (hex._noteContext) {
      // As a note played at its incoming pitch: no key, so no label.
      hex._noteContext.displayLabel = undefined;
      hex._noteContext.scaleRatioText = undefined;
      hex._noteContext.scaleMonzo = undefined;
    }
    hex.retune?.(cents + bend);
    const entry = keys.state.activeMidiByChannel?.get(hex._inputChannel);
    if (entry?.hex === hex) entry.baseCents = cents;
    moveSustainedHexCoords(keys.state, hex, previous);
    if (previous) keys.hexOff(previous);
    if (hex._liveInputAddress) keys.coordResolver?.rememberCoordsForInputAddress?.(hex._liveInputAddress, hex.coords);
  }
}

/**
 * Snap was switched while incoming notes sound. Each note, held, sustained, or
 * latched, retunes in place to the new mode, as the Sequencer's voices do: a
 * Snap switch never restarts a note, whatever `Change patches immediately and
 * rearticulate` says (that setting is for patch changes).
 */
export function followIncomingSnapChange(keys, previousRuntime) {
  const before = incomingMode(previousRuntime), after = incomingMode(keys.inputRuntime);
  if (!before || !after || before === after) return;
  const notes = soundingIncoming(keys);
  if (after === "snap") snapIncomingNotesInPlace(keys, notes);
  else unsnapInPlace(keys, notes);
}
