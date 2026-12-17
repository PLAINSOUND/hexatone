// One place for releasing computer-keyboard voices. Every key press owns the
// exact Hex it started, and every release addresses that Hex: never the key's
// current coordinate, which can change with the layout or centre while the
// voice sounds, and never the first voice found at a coordinate, which can be
// another voice of the same pitch.

import { releaseSpacePedal } from "./sustain-runtime.js";

function coordKey(coords) {
  return `${coords.x},${coords.y}`;
}

// A coordinate stays marked as sustained while any sustained voice sits there.
export function refreshSustainedCoordinate(state, coords) {
  if (!state.sustainedNotes.some(([hex]) => hex.coords.x === coords.x && hex.coords.y === coords.y)) {
    state.sustainedCoords.delete(coordKey(coords));
  }
}

// Releases one sustained voice: removes it from the sustained list, sends its
// note-off and repaints its own hex.
export function releaseSustainedVoice(keys, hex) {
  const state = keys.state;
  const index = state.sustainedNotes.findIndex(([held]) => held === hex);
  const velocity = index === -1 ? 0 : state.sustainedNotes[index][1];
  if (index !== -1) {
    state.sustainedNotes.splice(index, 1);
    refreshSustainedCoordinate(state, hex.coords);
  }
  hex.noteOff(velocity);
  finishVoiceRelease(keys, hex);
}

// Bookkeeping after a sustained voice is released.
export function finishVoiceRelease(keys, hex) {
  keys._trackRecentlyReleasedHex?.(hex);
  keys.recencyStack?.remove?.(hex);
  keys._updateWheelTarget?.(true);
  keys._syncAwaitingModulationSource?.();
  keys._scheduleDeferredBulkRefresh?.();
  keys._settleModulationAfterActiveRelease?.();
  keys.hexOff(hex.coords);
  keys._emitLiveNoteDisplayState?.();
}

// The key is no longer physically held. A Shift-latched voice keeps sounding;
// an ordinary voice is released through the normal note lifecycle, so an
// active pedal or latch can still sustain it.
export function releasePhysicalKey(keys, code) {
  const state = keys.state;
  if (!state.pressedKeys.delete(code) || state.shiftSustainedKeys.has(code)) return;
  const hex = state.activeKeyboard.get(code);
  if (!hex) return;
  state.activeKeyboard.delete(code);
  keys.noteOff(hex, 0);
  keys._settleModulationAfterActiveRelease?.();
  if (!state.sustain) keys.hexOff(hex.coords);
}

// Ends the Shift latch the key started, releasing that voice only.
export function releaseShiftLatch(keys, code) {
  const state = keys.state;
  const hex = state.activeKeyboard.get(code);
  state.shiftSustainedKeys.delete(code);
  state.activeKeyboard.delete(code);
  state.pressedKeys.delete(code);
  if (hex) releaseSustainedVoice(keys, hex);
}

// A click or touch on a hex ends the Shift latch sounding there, whatever
// other voices share the hex.
export function releaseShiftLatchAt(keys, coords) {
  for (const code of keys.state.shiftSustainedKeys) {
    const hex = keys.state.activeKeyboard.get(code);
    if (hex && hex.coords.x === coords.x && hex.coords.y === coords.y) {
      releaseShiftLatch(keys, code);
      return true;
    }
  }
  return false;
}

// The page is about to lose the keyboard: a native menu list opens, the
// window loses focus, or the computer keyboard stops playing the canvas. Key
// releases may never arrive, so release the notes held by keys now and ignore
// those keys until they are pressed afresh. Shift-latched notes, the SUSTAIN
// latch, and MIDI, mouse and touch notes stay. Releasing a held Space pedal
// does what its key-up does.
export function releaseHeldKeyboardNotes(keys) {
  const state = keys.state;
  state.sustainKeyHeld = false;
  for (const code of [...state.pressedKeys]) {
    state.typingKeys.add(code);
    releasePhysicalKey(keys, code);
  }
  if (state.spaceSustainHeld) {
    state.spaceSustainReleasePending = true;
    releaseSpacePedal(keys);
  }
}

// Every distinct sounding voice once, with the release velocity it is owed:
// a Shift-latched voice is both active and sustained.
export function collectVoices(keys) {
  const voices = new Map();
  for (const hex of keys._allActiveHexes()) if (hex) voices.set(hex, 0);
  for (const [hex, velocity] of keys.state.sustainedNotes) {
    if (hex && !voices.has(hex)) voices.set(hex, velocity);
  }
  return voices;
}
