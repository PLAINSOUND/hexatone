// This module owns browser-native keyboard, mouse, and touch input for Keys.
// It translates DOM events into already-resolved hex coords and calls the live
// note lifecycle methods on Keys. It does not derive MIDI/controller mappings
// or harmonic frames.

import Point from "./point.js";
import { withTouchTiming, markInputHandler } from "../audio/runtime-diagnostics.js";
import { getTouchInputMode, setTouchInputMode } from "./touch-input-mode.js";
import { recordAudioRuntime } from "../audio/runtime-diagnostics.js";
import { controlKeepsKey, isFormControl, isTypingKey, releaseControlFocus, trackFocusOrigin } from "../ui/canvas-keyboard-focus.js";
import { isAppleTouchDevice } from "../ui/device.js";

// Windows benefits from Pointer Events plus pointer capture: preventDefault and
// touch-action:none keep the OS from interpreting multi-touch canvas gestures
// as scrolling. iOS's established Touch Events path has more reliable tap/latch
// semantics across Safari-based browsers, so retain it there.
export function shouldUsePointerTouchInput(windowObject, navigatorObject, mode = "auto") {
  if (typeof windowObject?.PointerEvent !== "function") return false;
  if (mode !== "auto") return mode === "pointer";
  return !isAppleTouchDevice(navigatorObject);
}

export function removeTouchInputListeners(keys) {
  const canvas = keys.state.canvas;
  for (const [type, handler] of [
    ["pointerdown", keys.handlePointerDown], ["pointermove", keys.handlePointerMove],
    ["pointerup", keys.handlePointerEnd], ["pointercancel", keys.handlePointerEnd],
    ["lostpointercapture", keys.handlePointerEnd], ["touchstart", keys.handleTouch],
    ["touchmove", keys.handleTouch], ["touchend", keys.handleTouch],
    ["touchcancel", keys.handleTouchCancel],
  ]) canvas.removeEventListener(type, handler, false);
}

export function configureTouchInput(mode = getTouchInputMode()) {
  this.releaseActiveBrowserNotes?.();
  removeTouchInputListeners(this);
  setTouchInputMode(mode);
  this.usesPointerTouchInput = shouldUsePointerTouchInput(window, navigator, mode);
  this._pointerMouseInput = false;
  const canvas = this.state.canvas;
  // Set before the next contact starts; changing this during a gesture is too late.
  canvas.style.touchAction = "none";
  const listeners = this.usesPointerTouchInput
    ? [["pointerdown", this.handlePointerDown], ["pointermove", this.handlePointerMove],
      ["pointerup", this.handlePointerEnd], ["pointercancel", this.handlePointerEnd],
      ["lostpointercapture", this.handlePointerEnd]]
    : [["touchstart", this.handleTouch], ["touchmove", this.handleTouch],
      ["touchend", this.handleTouch], ["touchcancel", this.handleTouchCancel]];
  for (const [type, handler] of listeners) canvas.addEventListener(type, handler, { passive: false });
  recordAudioRuntime("touch-input-mode", { requested: mode,
    active: this.usesPointerTouchInput ? "pointer" : "touch" });
}

function isModulationToggleKeyCode(code) {
  return code === "Backquote" || code === "IntlBackslash";
}

// Commands use plain keys: Shift means latch, and Cmd, Ctrl or Alt leave the
// key to the browser.
function isPlainKey(e) {
  return !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
}

function isPanicKeyEvent(e) {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return false;
  return e.code === "Delete" ? !e.shiftKey : e.code === "Backspace";
}

// Delete and Shift+Backspace are PANIC at all times; plain Backspace, the
// editing key, only while the computer keyboard plays the canvas.
function isAlwaysPanic(e) {
  return e.code === "Delete" || e.shiftKey;
}

function isSnapshotKeyEvent(e) {
  return !e.repeat && isPlainKey(e) && (e.code === "Enter" || e.code === "NumpadEnter");
}

// Arrows: octave up and down, OCT mode on the next note or at once.
const octaveCommands = { ArrowUp: "octave-up", ArrowDown: "octave-down", ArrowLeft: "octave-next", ArrowRight: "octave-now" };
export function resolveOctaveShortcut(e) {
  if (!isPlainKey(e) || e.repeat) return null;
  return octaveCommands[e.code] ?? null;
}

// Keyboard commands run the same app actions as the on-screen buttons.
function runCommand(keys, id, fallback) {
  if (keys.onCanvasCommand) keys.onCanvasCommand(id);
  else fallback?.();
}

// Shift+Space latches sustain, as Shift+note latches a note.
function isSustainToggleShortcut(e) {
  return e.code === "Space" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
}

function keyboardCoordsForCode(keys, code) {
  const kbOffset = keys.settings.centerHexOffset;
  const kbRaw = keys.settings.keyCodeToCoords[code];
  return new Point(kbRaw.x + kbOffset.x, kbRaw.y + kbOffset.y);
}

function findSustainedIndexAt(state, coords) {
  return state.sustainedNotes.findIndex(
    ([h]) => h.coords.x === coords.x && h.coords.y === coords.y,
  );
}

function isShiftLatchedAt(keys, coords) {
  const hexIndex = findSustainedIndexAt(keys.state, coords);
  if (hexIndex === -1) return false;
  const [hex] = keys.state.sustainedNotes[hexIndex];
  for (const [code, activeHex] of keys.state.activeKeyboard) {
    if (activeHex === hex && keys.state.shiftSustainedKeys.has(code)) return true;
  }
  return false;
}

function releaseSustainedAt(keys, coords) {
  if (keys.state.latch && keys._latchToggleAtCoord?.(coords)) return true;
  const hexIndex = findSustainedIndexAt(keys.state, coords);
  if (hexIndex === -1) return false;
  const [hex, vel] = keys.state.sustainedNotes[hexIndex];
  keys.state.sustainedNotes.splice(hexIndex, 1);
  keys.state.sustainedCoords.delete(`${coords.x},${coords.y}`);

  // A note latched with Shift remains in activeKeyboard after physical key-up
  // so it can still participate in retuning and snapshots. If another input
  // source toggles that sustained note off, release this stale ownership too;
  // otherwise the canvas and PANIC continue to treat the released Hex as held.
  for (const [code, activeHex] of keys.state.activeKeyboard) {
    if (activeHex !== hex) continue;
    keys.state.activeKeyboard.delete(code);
    keys.state.shiftSustainedKeys.delete(code);
    keys.state.pressedKeys.delete(code);
  }

  hex.noteOff(vel);
  keys._trackRecentlyReleasedHex?.(hex);
  keys.recencyStack?.remove?.(hex);
  keys._updateWheelTarget?.(true);
  keys._syncAwaitingModulationSource?.();
  keys._scheduleDeferredBulkRefresh?.();
  keys._settleModulationAfterActiveRelease?.();
  keys.hexOff(coords);
  keys._emitLiveNoteDisplayState?.();
  return true;
}

function toggleLatchedAt(keys, coords) {
  if (!keys.state.latch) return false;
  return keys._latchToggleAtCoord
    ? keys._latchToggleAtCoord(coords)
    : releaseSustainedAt(keys, coords);
}

export function isTypingKeyEvent(event) {
  return isTypingKey(event);
}

// The computer keyboard plays the canvas whenever the BIND switch is on,
// except in text fields. Touching the canvas takes focus from a control, so
// Space cannot press it. Key releases always reach the canvas, so moving into
// a field leaves held and latched notes sounding.
// The page is about to lose the keyboard: a native menu list opens, or the
// window loses focus. Key releases would never reach the canvas, so release
// the notes held by keys now (Shift-latched notes stay), and ignore those keys
// until they are pressed afresh.
export function releaseHeldKeys(keys) {
  const state = keys.state;
  state.sustainKeyHeld = false;
  for (const code of [...state.pressedKeys]) {
    state.typingKeys.add(code);
    state.pressedKeys.delete(code);
    if (state.shiftSustainedKeys.has(code)) continue;
    const hex = state.activeKeyboard.get(code);
    if (!hex) continue;
    keys.noteOff(hex, 0);
    state.activeKeyboard.delete(code);
    keys._settleModulationAfterActiveRelease?.();
    if (!state.sustain) keys.hexOff(keyboardCoordsForCode(keys, code));
  }
  if (state.spaceSustainHeld) {
    state.spaceSustainHeld = false;
    state.spaceSustainReleasePending = true;
    keys.sustainOff(!state.latch, { releaseShiftLatches: !state.latch });
  }
}

export function bindCanvasFocus(keys) {
  trackFocusOrigin();
  const pointer = event => {
    if (keys.keyboardPlays === false) return;
    if (event.target instanceof Element && event.target.closest("select")) {
      releaseHeldKeys(keys);
      return;
    }
    if (event.target !== keys.state.canvas) return;
    const active = document.activeElement;
    if (active && active !== document.body) active.blur?.();
  };
  const blur = () => releaseHeldKeys(keys);
  const pointerEvents = ["pointerdown", "mousedown", "touchstart"];
  for (const type of pointerEvents) document.addEventListener(type, pointer, true);
  window.addEventListener("blur", blur);
  return () => {
    for (const type of pointerEvents) document.removeEventListener(type, pointer, true);
    window.removeEventListener("blur", blur);
  };
}

export function setTuneDragging(active) {
  this.state.isTuneDragging = active;
}

export function onKeyDown(e) {
  markInputHandler(e);
  return withTouchTiming(e, () => keyDown.call(this, e));
}

function keyDown(e) {
  if (e.code === "Space") {
    // Own the entire press, even after opening the sidebar clears the pedal.
    // Otherwise repeats/key-up can activate the newly focused sidebar button.
    if (e.repeat && (this.state.spaceSustainReleasePending || this.state.sustainKeyHeld)) {
      e.preventDefault();
      return;
    }
    // A fresh key-down also recovers from a key-up lost outside the browser.
    if (!e.repeat) this.state.spaceSustainReleasePending = false;
  }
  // A fresh physical press proves a previous key-up was lost (e.g. to
  // an OS picker). Retire that voice before accepting the next attack.
  if (!e.repeat && this.state.pressedKeys.has(e.code)) releaseNoteKey(this, e.code);
  // A key pressed in a field stays with typing until it is released, even
  // after the field gives up focus. A fresh press means its release was lost.
  const typingKeys = this.state.typingKeys;
  if (typingKeys.has(e.code)) {
    if (e.repeat) return;
    typingKeys.delete(e.code);
  }
  if (this.isTypingKey(e)) {
    // Repeats of a note key held before focus moved here still end with its release.
    if (!e.repeat) typingKeys.add(e.code);
    return;
  }
  // The sustain latch and PANIC on Delete work with the switch off too.
  // The press decides: releasing Shift before Space leaves the latch as set.
  if (!e.repeat && isSustainToggleShortcut(e)) {
    e.preventDefault?.();
    this.state.sustainKeyHeld = true;
    this.latchToggle();
    return;
  }
  if (isPanicKeyEvent(e) && (isAlwaysPanic(e) || this.keyboardPlays !== false)) {
    e.preventDefault?.();
    runCommand(this, "panic", () => this.panic());
    return;
  }
  // Esc gives up focus from a menu, fader, checkbox or button, and does nothing else.
  if (releaseControlFocus(e)) return;
  if (this.keyboardPlays === false) return;
  // Faders keep their arrows; a control reached with Tab keeps arrows, Space and Enter.
  if (controlKeepsKey(e)) return;
  const octave = resolveOctaveShortcut(e);
  if (octave) {
    e.preventDefault();
    runCommand(this, octave);
    return;
  }

  if (e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    if (!e.repeat && !this.state.spaceSustainHeld) {
      this.state.spaceSustainReleasePending = true;
      this.state.spaceSustainHeld = true;
      this.sustainOn();
      this.onLatchChange?.(true);
    }
    return;
  }

  if (isSnapshotKeyEvent(e)) {
    const hasNotes =
      this.state.activeMouse !== null ||
      this.state.activeTouch.size > 0 ||
      this.state.activeKeyboard.size > 0 ||
      this.state.activeMidi.size > 0 ||
      this.state.sustainedNotes.length > 0;
    if (hasNotes && (this.onCanvasCommand || this.onTakeSnapshot)) {
      e.preventDefault?.();
      runCommand(this, "snapshot", () => this.onTakeSnapshot());
      return;
    }
    // A clicked button or menu must not take Enter meant for a snapshot.
    if (isFormControl(document.activeElement)) e.preventDefault?.();
    return;
  }

  if (isModulationToggleKeyCode(e.code) && !e.repeat && isPlainKey(e)) {
    e.preventDefault();
    runCommand(this, "mod", () => this.toggleModulationArm());
    return;
  }

  if (e.metaKey || e.ctrlKey || e.altKey) return;

  // Only note keys are taken; Tab, F-keys and every other key reach the page.
  if (!Object.hasOwn(this.settings?.keyCodeToCoords ?? {}, e.code)) return;
  e.preventDefault();
  if (e.repeat) return;

  if (e.shiftKey) {
    const coords = keyboardCoordsForCode(this, e.code);
    if (this.state.shiftSustainedKeys.has(e.code)) {
      this.state.shiftSustainedKeys.delete(e.code);
      releaseSustainedAt(this, coords);
      this.state.activeKeyboard.delete(e.code);
      return;
    }

    this.state.pressedKeys.add(e.code);
    this.state.shiftSustainedKeys.add(e.code);
    const hex = this.hexOn(coords);
    this.state.activeKeyboard.set(e.code, hex);
    this.state.sustainedNotes.push([hex, 0]);
    this.state.sustainedCoords.add(`${coords.x},${coords.y}`);
    return;
  }

  if (this.state.shiftSustainedKeys.has(e.code)) {
    this.state.shiftSustainedKeys.delete(e.code);
    const coords = keyboardCoordsForCode(this, e.code);
    releaseSustainedAt(this, coords);
    this.state.activeKeyboard.delete(e.code);
    return;
  }

  const coords = keyboardCoordsForCode(this, e.code);
  if (toggleLatchedAt(this, coords)) return;

  this.state.pressedKeys.add(e.code);
  const hex = this.hexOn(coords);
  this.state.activeKeyboard.set(e.code, hex);
}

export function onKeyUp(e) {
  this.state.typingKeys.delete(e.code);
  // Release a pedal we started even if focus, modifiers or input mode changed.
  if (e.code === "Space" &&
      (this.state.spaceSustainReleasePending || this.state.spaceSustainHeld)) {
    e.preventDefault();
    this.state.spaceSustainReleasePending = false;
    if (this.state.spaceSustainHeld) {
      this.state.spaceSustainHeld = false;
      this.sustainOff(true, { releaseShiftLatches: true });
    }
    return;
  }
  if (e.code === "Space" && this.state.sustainKeyHeld) {
    e.preventDefault?.();
    this.state.sustainKeyHeld = false;
    return;
  }
  releaseNoteKey(this, e.code);
}

function releaseNoteKey(keys, code) {
  const state = keys.state;
  if (!state.pressedKeys.delete(code) || state.shiftSustainedKeys.has(code)) return;
  const hex = state.activeKeyboard.get(code);
  if (!hex) return;
  state.activeKeyboard.delete(code);
  keys.noteOff(hex, 0);
  keys._settleModulationAfterActiveRelease();
  if (!state.sustain) keys.hexOff(hex.coords);
}

export function mouseUp(_e) {
  if (_e?.sourceCapabilities?.firesTouchEvents) return;
  if (!this.state.isMouseDown) return;
  this.state.isMouseDown = false;
  this.state.mouseDownToggledCoord = null;
  this.state.canvas.removeEventListener("mousemove", this.mouseActive);

  if (this.state.activeMouse) {
    const coords = this.state.activeMouse.coords;
    this.noteOff(this.state.activeMouse, 0);
    this.state.activeMouse = null;
    this._settleModulationAfterActiveRelease();
    if (!this.state.sustain) this.hexOff(coords);
  }

  if (!this.state.sustainKeyHeld && !this.state.spaceSustainHeld && this.state.sustain && !this.state.isTuneDragging) {
    this.sustainOff();
  }
}

export async function mouseDown(e) {
  markInputHandler(e);
  if (e.sourceCapabilities?.firesTouchEvents) return;
  // In Pointer Events mode only a preceding real mouse pointerdown may
  // enter this legacy path. Compatibility mouse events after a touch lift
  // need not expose sourceCapabilities.
  if (this.usesPointerTouchInput && !this._pointerMouseInput) return;
  if (this._onFirstInteraction) {
    // Do not block visual/touch responsiveness on audio wake/prepare work.
    // On iOS restore paths that async preparation can stall long enough to
    // swallow the first gesture entirely if we await it here.
    void this._onFirstInteraction();
  }

  if (this.state.activeMouse) {
    this.state.activeMouse.noteOff(0);
    this.state.activeMouse = null;
  }

  this.state.mouseDownToggledCoord = null;
  this.state.isMouseDown = true;
  this.state.canvas.addEventListener("mousemove", this.mouseActive, false);
  this.mouseActive(e);
}

export function mouseActive(e) {
  markInputHandler(e);
  return withTouchTiming(e, () => mouseActiveOnEvent.call(this, e));
}

function mouseActiveOnEvent(e) {
  if (e.sourceCapabilities?.firesTouchEvents) return;
  if (this.usesPointerTouchInput && !this._pointerMouseInput) return;
  let coords = this.getPointerPosition(e);
  coords = this.getHexCoordsAt(coords);

  if (this.state.activeMouse === null) {
    const key = `${coords.x},${coords.y}`;
    // Shift-latched notes are sustained independently of the global latch.
    // Playing the same canvas key must therefore toggle either kind off.
    if (
      toggleLatchedAt(this, coords) ||
      (!this.state.latch && isShiftLatchedAt(this, coords) && releaseSustainedAt(this, coords))
    ) {
      this.state.mouseDownToggledCoord = key;
      return;
    }
    if (this.state.mouseDownToggledCoord === key) return;
    this.state.activeMouse = this.hexOn(coords);
    return;
  }

  const first = this.state.activeMouse;
  if (coords.equals(first.coords)) return;

  if (this.state.latch) {
    const key = `${coords.x},${coords.y}`;
    if (toggleLatchedAt(this, coords)) {
      const oldCoords = first.coords;
      this.noteOff(first, 0);
      this.state.activeMouse = null;
      this._settleModulationAfterActiveRelease();
      this.hexOff(oldCoords);
      this.state.mouseDownToggledCoord = key;
      return;
    }
  }

  const oldCoords = first.coords;
  this.noteOff(first, 0);
  this.state.activeMouse = null;
  this._settleModulationAfterActiveRelease();
  this.hexOff(oldCoords);
  this.state.activeMouse = this.hexOn(coords);
}

export function getPointerPosition(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  return new Point(e.clientX - rect.left, e.clientY - rect.top);
}

export function getPosition(element) {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top };
}

function releaseTouch(keys, id) {
  const hex = keys.state.activeTouch.get(id);
  keys.state.activeTouch.delete(id);
  keys.state.touchCoords.delete(id);
  if (!hex) return;
  keys.noteOff(hex, 0);
  keys._settleModulationAfterActiveRelease();
  if (!keys.state.sustain) keys.hexOff(hex.coords);
}

function releaseCapturedPointer(canvas, pointerId) {
  try {
    if (canvas.hasPointerCapture?.(pointerId)) canvas.releasePointerCapture(pointerId);
  } catch {
    // Pointer capture may already have been released by the browser.
  }
}

export function handlePointerDown(e) {
  markInputHandler(e);
  this._pointerMouseInput = e.pointerType === "mouse";
  if (e.pointerType === "mouse") return;
  e.preventDefault?.();
  if (this._onFirstInteraction) void this._onFirstInteraction();

  const id = e.pointerId;
  // A reused pointer id should never leave an earlier voice owned.
  releaseTouch(this, id);
  const coords = this.getHexCoordsAt(this.getPointerPosition(e));
  this.state.touchCoords.set(id, coords);
  this.state.isTouchDown = true;
  withTouchTiming(e, () => this._touchStartOnCoords(id, coords));

  try {
    e.currentTarget.setPointerCapture?.(id);
  } catch {
    // Some synthetic/older pointer implementations do not support capture.
  }
}

export function handlePointerMove(e) {
  markInputHandler(e);
  if (e.pointerType === "mouse" || !this.state.touchCoords.has(e.pointerId)) return;
  // A final lift/hover move must not glide into a new key and attack it.
  if (e.buttons === 0) {
    handlePointerEnd.call(this, e);
    return;
  }
  e.preventDefault?.();
  const id = e.pointerId;
  const coords = this.getHexCoordsAt(this.getPointerPosition(e));
  if (this.state.touchCoords.get(id)?.equals(coords)) return;
  releaseTouch(this, id);
  this.state.touchCoords.set(id, coords);
  withTouchTiming(e, () => this._touchStartOnCoords(id, coords));
}

export function handlePointerEnd(e) {
  if (e.pointerType === "mouse") return;
  e.preventDefault?.();
  releaseTouch(this, e.pointerId);
  releaseCapturedPointer(e.currentTarget, e.pointerId);
  this.state.isTouchDown = this.state.touchCoords.size > 0;
}

export function releaseActiveBrowserNotes() {
  const canvas = this.state.canvas;
  for (const pointerId of [...this.state.touchCoords.keys()]) {
    releaseTouch(this, pointerId);
    releaseCapturedPointer(canvas, pointerId);
  }
  this.state.isTouchDown = false;

  if (this.state.activeMouse) {
    const hex = this.state.activeMouse;
    this.state.activeMouse = null;
    this.noteOff(hex, 0);
    if (!this.state.sustain) this.hexOff(hex.coords);
    this._settleModulationAfterActiveRelease();
  }
  this.state.isMouseDown = false;
  canvas?.removeEventListener("mousemove", this.mouseActive);
  this.releaseAllKeyboardNotes?.();
  if (this.state.spaceSustainHeld) {
    this.state.spaceSustainHeld = false;
    this.sustainOff(true, { releaseShiftLatches: true });
  }
}

export async function handleTouch(e) {
  markInputHandler(e);
  e.preventDefault();
  if (this._onFirstInteraction) {
    // Audio preparation must not delay the gesture's note lifecycle.
    void this._onFirstInteraction();
  }

  this.state.isTouchDown = e.targetTouches.length !== 0;
  const currentIds = new Set(Array.from(e.targetTouches, (touch) => touch.identifier));
  for (const id of this.state.touchCoords.keys()) {
    if (!currentIds.has(id)) releaseTouch(this, id);
  }

  const rect = this.state.canvas.getBoundingClientRect();
  for (const touch of e.targetTouches) {
    const id = touch.identifier;
    const coords = this.getHexCoordsAt(
      new Point(touch.clientX - rect.left, touch.clientY - rect.top),
    );
    // Track the contact even when it toggled a latched note off or its note-on
    // was suppressed. Stationary movement and other fingers' events must not
    // turn that same key back on.
    if (this.state.touchCoords.get(id)?.equals(coords)) continue;
    releaseTouch(this, id);
    this.state.touchCoords.set(id, coords);
    withTouchTiming(e, () => this._touchStartOnCoords(id, coords));
  }
}

export function touchStartOnCoords(id, coords) {
  if (
    toggleLatchedAt(this, coords) ||
    (!this.state.latch && isShiftLatchedAt(this, coords) && releaseSustainedAt(this, coords))
  ) {
    return;
  }
  const newHex = this.hexOn(coords);
  if (newHex) this.state.activeTouch.set(id, newHex);
}

export function handleTouchCancel(e) {
  // A browser may cancel just one contact while the other fingers remain down.
  const ids = e?.changedTouches
    ? Array.from(e.changedTouches, (touch) => touch.identifier)
    : [...this.state.touchCoords.keys()];
  for (const id of ids) releaseTouch(this, id);
  this.state.isTouchDown = this.state.touchCoords.size > 0;
}
