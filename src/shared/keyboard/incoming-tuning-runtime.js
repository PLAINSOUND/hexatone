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
 * pitch bend it has on top of its new tuning.
 * @param {Map<number, number>} updates  MIDI note → Hz
 */
export function retuneIncomingNotes(keys, updates) {
  if (!keys.inputRuntime?.incomingTuning || keys.inputRuntime.mpeInput || !updates?.size) return;
  const hexes = new Set([
    ...(keys.state?.activeMidi?.values?.() ?? []),
    ...(keys.state?.sustainedNotes ?? []).map(([hex]) => hex),
  ]);
  for (const hex of hexes) {
    if (!hex || hex.release || !Number.isFinite(hex._incomingNoteHz)) continue;
    const hz = updates.get((hex._notePlayed ?? -1) % 128);
    if (!Number.isFinite(hz)) continue;
    const cents = incomingTuningCents(keys, hz);
    if (cents == null) continue;
    const base = hex._baseCents ?? hex.cents;
    const bend = Number.isFinite(hex.cents) && Number.isFinite(base) ? hex.cents - base : 0;
    hex._incomingNoteHz = hz;
    hex._baseCents = cents;
    hex.retune?.(cents + bend);
  }
}

const incomingMode = (runtime) => runtime?.incomingTuning ? "exact" : runtime?.incomingSnap ? "snap" : null;

/**
 * Snap was switched while incoming notes are held. With rearticulation on
 * (Change patches immediately and rearticulate), each held note restarts in
 * the new mode, at its own velocity; otherwise held notes keep sounding as
 * they are and only new notes follow.
 */
export function followIncomingSnapChange(keys, previousRuntime, rearticulate) {
  const before = incomingMode(previousRuntime), after = incomingMode(keys.inputRuntime);
  if (!rearticulate || !before || !after || before === after) return;
  for (const [notePlayed, hex] of [...keys.state.activeMidi.entries()]) {
    const message = { channel: Math.floor(notePlayed / 128) + 1 };
    const number = notePlayed % 128;
    const velocity = hex._velocityPlayed ?? 100;
    keys.midinoteOff({ note: { number, rawRelease: 64 }, message });
    keys.midinoteOn({ note: { number, rawAttack: velocity }, message });
  }
}
