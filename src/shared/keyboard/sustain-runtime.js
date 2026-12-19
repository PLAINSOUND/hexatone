// Sustain has one owner: this module. Each source changes only its own flag:
//   - MIDI sustain pedals (CC64 at 64 or more; the Exquis sustain CC stands for
//     CC64): keys._midiPedals, one entry per held pedal, keyed by input, channel
//     and the CC as sent, so each release ends exactly the press it made.
//     keys._midiSustainActive mirrors whether any is held.
//   - the Space pedal: state.spaceSustainHeld
//   - the SUSTAIN latch (button, Shift+Space or a binding): state.latch
// Sustain is on while any source holds, and the sustained voices are released
// only when the last source ends, whatever the order. Shift+note latches hold
// single notes and are owned by keyboard-note-lifecycle.js. Hexatone alone holds
// sustained voices: internal engines never receive the pedal. PANIC ends every
// source at once.

import { addSustainedHex, clearSustainedHexes } from "./sounding-note-runtime.js";

export function sustainHeld(keys) {
  const state = keys.state;
  return !!(state.latch || state.spaceSustainHeld || keys._midiSustainActive);
}

// SUSTAIN lights for the latch only: a pedal is held by the player, who knows.
function publish(keys) {
  keys.onLatchChange?.(!!keys.state.latch);
  keys._emitLiveNoteDisplayState?.();
}

export function holdSustain(keys) {
  keys.state.sustain = true;
  publish(keys);
}

export const midiPedalId = (port, channel, cc) => `${port}|${channel}|${cc}`;

function midiPedals(keys) {
  keys._midiPedals ??= new Set();
  return keys._midiPedals;
}

export function midiPedalHeld(keys, id) {
  return midiPedals(keys).has(id);
}

function updateMidiPedals(keys, change) {
  const pedals = midiPedals(keys);
  const wasHeld = pedals.size > 0;
  change(pedals);
  keys._midiSustainActive = pedals.size > 0;
  if (keys._midiSustainActive === wasHeld) return;
  if (keys._midiSustainActive) holdSustain(keys);
  else settleSustain(keys);
}

export function setMidiPedal(keys, down, id = "zone") {
  updateMidiPedals(keys, pedals => (down ? pedals.add(id) : pedals.delete(id)));
}

// Ends held pedals whose id starts with prefix (all when omitted): a reset,
// or an input that is gone.
export function releaseMidiPedals(keys, prefix = "") {
  updateMidiPedals(keys, pedals => {
    for (const id of [...pedals]) if (id.startsWith(prefix)) pedals.delete(id);
  });
}

// Space up frees Shift-latched notes into whatever sustain remains, as
// documented: releasing Space clears sustained notes, including Shift latches.
export function releaseSpacePedal(keys, { clearLatch = false } = {}) {
  if (!keys.state.spaceSustainHeld) return;
  keys.state.spaceSustainHeld = false;
  // A real pedal-up unlatches. Focus loss and menu cleanup only release
  // the temporary pedal. MIDI pedals continue holding their own notes.
  if (clearLatch) keys.state.latch = false;
  settleSustain(keys, { releaseShiftLatches: true });
}

export function toggleLatch(keys) {
  const state = keys.state;
  if (state.latch) {
    state.latch = false;
    settleSustain(keys);
    return;
  }
  state.latch = true;
  // Notes sounding when the latch goes on stay latched.
  for (const hex of keys._allActiveHexes()) {
    if (hex && !state.sustainedNotes.some(([held]) => held === hex)) addSustainedHex(state, hex, 0);
  }
  holdSustain(keys);
}

// A source has ended, or sustain was set without one (motion, tests). Releases
// the sustained voices unless another source still holds them.
export function settleSustain(keys, { releaseShiftLatches = false } = {}) {
  const state = keys.state;
  if (releaseShiftLatches) {
    for (const code of state.shiftSustainedKeys) {
      // Keep physically depressed keys owned until their normal key-up.
      if (!state.pressedKeys.has(code)) state.activeKeyboard.delete(code);
    }
    state.shiftSustainedKeys.clear();
  }
  if (sustainHeld(keys)) {
    state.sustain = true;
    publish(keys);
    return;
  }
  state.sustain = false;
  releaseSustainedVoices(keys);
  publish(keys);
}

function releaseSustainedVoices(keys) {
  const state = keys.state;
  // Shift latches outlive the pedal: keep their entries so the next explicit
  // toggle can send the matching note-off.
  const shiftLatchedHexes = new Set([...state.shiftSustainedKeys].map(code => state.activeKeyboard.get(code)));
  const notesToRelease = clearSustainedHexes(state);
  if (keys._deferredBulkMapRefresh && !keys._staticDeferredBulkActive && notesToRelease.length > 0) {
    keys._sendBulkDumpOctaveRefresh(true);
  }
  for (const [hex, velocity] of notesToRelease) {
    if (shiftLatchedHexes.has(hex)) {
      addSustainedHex(state, hex, velocity);
      keys._drawSoundingHex(hex);
      continue;
    }
    if (keys._isHexActivelyHeld(hex)) {
      keys._drawSoundingHex(hex);
      continue;
    }
    const [cents, pressed_interval] = keys.hexCoordsToCents(hex.coords);
    const [color, text_color] = keys.centsToColor(cents, false, pressed_interval);
    keys.drawHex(hex.coords, color, text_color);
    hex.noteOff(velocity);
    keys._trackRecentlyReleasedHex(hex);
    keys.recencyStack.remove(hex);
  }
  keys._updateWheelTarget(true);
  keys._syncAwaitingModulationSource();
  if (keys._staticDeferredBulkActive) {
    keys._deferredBulkMapRefresh = keys._hasSoundingNotes();
    if (!keys._deferredBulkMapRefresh) keys._staticDeferredBulkActive = false;
  } else {
    keys._scheduleDeferredBulkRefresh();
  }
  keys._settleModulationAfterActiveRelease();
}
