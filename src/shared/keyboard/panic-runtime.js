// This module owns the destructive "stop/clear everything" keyboard actions.
// It handles panic, keyboard-note release sweeps, and latch-reset cleanup for
// the live Keys runtime. It does not resolve new input or derive tuning; it
// only tears down current note/activity state in a consistent order.

import { collectVoices, releaseHeldKeyboardNotes } from "./keyboard-note-lifecycle.js";
import { notes } from "../input/played-notes.js";
import { cancelLinnstrumentUfPendingNotes } from "../input/keys-midi-listeners.js";
import { cancelModulation } from "../tuning/modulation-runtime.js";
import { panicFluidSynth } from "../audio/fluidsynth/index.js";
import { cancelPressureHandoff } from "../input/pressure-handoff.js";
import { cancelChordWindow } from "./incoming-chord-window.js";
import { forgetSnapContext } from "./incoming-snap-search.js";

export function panic(keys) {
  keys._retuneGlides.clear();
  keys._wheelHandoffGlides?.clear();
  if (keys._retuneGlideTimer != null) {
    clearTimeout(keys._retuneGlideTimer);
    keys._retuneGlideTimer = null;
  }
  keys._resetAudibleWheelState();
  cancelPressureHandoff(keys);
  cancelChordWindow(keys);
  // Forget incoming MTS: notes play in 12edo until a source tunes them again.
  keys._mtsInputTable?.clear();
  keys._retuneGlideLastTime = 0;

  // Each voice gets one note-off: a Shift-latched voice is both active and sustained.
  for (const [hex, releaseVel] of collectVoices(keys)) {
    hex.noteOff(releaseVel);
    const [cents, pressed_interval] = keys.hexCoordsToCents(hex.coords);
    const [color, text_color] = keys.centsToColor(cents, false, pressed_interval);
    keys.drawHex(hex.coords, color, text_color);
  }
  keys.state.activeMouse = null;
  keys.state.activeTouch.clear();
  keys.state.touchCoords.clear();
  keys.state.activeKeyboard.clear();
  keys.state.activeMidi.clear();
  keys.state.activeMidiByChannel.clear();
  keys._mpeInputBendByChannel.clear();
  keys._mpeInputBendSmoothingByChannel.clear();
  keys.state.isMouseDown = false;
  keys.state.isTouchDown = false;
  keys.state.canvas.removeEventListener("mousemove", keys.mouseActive);

  // Hard output clearing must be last. Voice noteOff handlers may schedule
  // release expression; allSoundOff cancels that work and replaces it with
  // explicit note-offs plus controller resets on external outputs.
  keys.stopSnapshot();
  if (keys.synth?.allSoundOff) keys.synth.allSoundOff();
  panicFluidSynth();
  // Snap starts again at home, without the last chord.
  forgetSnapContext(keys);

  keys.state.sustainedNotes = [];
  keys.state.sustainedCoords.clear();
  keys.state.shiftSustainedKeys.clear();
  // Keys still physically down keep their gesture records (typingKeys,
  // sustainKeyHeld, spaceSustainReleasePending): each ends at its own key-up or
  // a fresh press, so a late repeat or key-up cannot reach a focused control.
  keys.state.pressedKeys.clear();
  keys.coordResolver.clearInputAddressMemory();
  notes.played = [];

  keys.recencyStack.clear();
  keys._wheelBend = 0;
  keys._wheelTarget = null;
  keys._wheelBaseCents = null;
  keys._wheelValue14 = 8192;
  keys._wheelInputValue14 = 8192;

  // Sustain restarts from nothing: a pedal whose release was lost must not
  // keep holding notes after PANIC. The next pedal message sets it again.
  keys.state.sustain = false;
  cancelLinnstrumentUfPendingNotes(keys);
  keys._midiPedals?.clear();
  keys._midiSustainActive = false;
  keys.state.spaceSustainHeld = false;
  keys.state.latch = false;
  if (keys.onLatchChange) keys.onLatchChange(false);
  keys._modulationState = cancelModulation(keys._modulationState, "panic");
  keys._emitModulationState();
  keys._emitLiveNoteDisplayState();
}

// Switching the computer keyboard off, or the browser interrupting input:
// release what keys hold; Shift latches stay.
export function releaseAllKeyboardNotes(keys) {
  releaseHeldKeyboardNotes(keys);
}

export function resetLatch(keys) {
  keys.state.spaceSustainHeld = false;
  keys.state.sustain = false;
  keys.state.latch = false;
  if (keys.onLatchChange) keys.onLatchChange(false);
}
