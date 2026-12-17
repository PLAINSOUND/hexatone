import { afterEach, describe, expect, it, vi } from "vitest";
import Point from "./point.js";
import { createSoundingNoteState } from "./sounding-note-runtime.js";
import * as input from "./keys-browser-input.js";
import { setTouchInputMode } from "./touch-input-mode.js";
import { setLatencyMeasurementEnabled, recordTouchAudio, audioRuntimeReport } from "../audio/runtime-diagnostics.js";

afterEach(() => setLatencyMeasurementEnabled(false));

function makeKeys() {
  const canvas = document.createElement("canvas");
  const keys = {
    state: { ...createSoundingNoteState(), canvas },
    getHexCoordsAt: (point) => new Point(Math.floor(point.x / 10), Math.floor(point.y / 10)),
    hexOn: vi.fn((coords) => ({ coords, noteOff: vi.fn() })),
    noteOff: vi.fn((hex) => hex.noteOff(0)),
    hexOff: vi.fn(),
    _settleModulationAfterActiveRelease: vi.fn(),
    _onFirstInteraction: vi.fn(),
    sustainOff: vi.fn(),
    isTypingKey: () => false,
  };
  // Stands in for Keys' latch toggle: releases the sustained voice at the hex.
  keys._latchToggleAtCoord = coords => {
    if (!keys.state.latch) return false;
    const index = keys.state.sustainedNotes.findIndex(([hex]) => hex.coords.equals(coords));
    if (index === -1) return false;
    const [[hex, velocity]] = keys.state.sustainedNotes.splice(index, 1);
    if (!keys.state.sustainedNotes.some(([held]) => held.coords.equals(coords)))
      keys.state.sustainedCoords.delete(`${coords.x},${coords.y}`);
    hex.noteOff(velocity);
    return true;
  };
  keys._touchStartOnCoords = input.touchStartOnCoords.bind(keys);
  keys.mouseActive = input.mouseActive.bind(keys);
  keys.getPointerPosition = input.getPointerPosition.bind(keys);
  return keys;
}

const touch = (identifier, clientX = 5, clientY = 5) => ({ identifier, clientX, clientY });
const event = (...touches) => ({ preventDefault: vi.fn(), targetTouches: touches });

describe("browser input latency attribution", () => {
  it("records mouse clicks and drags but not a move within the same hex", async () => {
    setLatencyMeasurementEnabled(true);
    const keys = makeKeys();
    keys.hexOn.mockImplementation(coords => {
      recordTouchAudio("samples", { state: "running" });
      return { coords, noteOff: vi.fn() };
    });
    const mouse = { type: "mousedown", clientX: 5, clientY: 5,
      currentTarget: keys.state.canvas, timeStamp: performance.now() };
    await input.mouseDown.call(keys, mouse);
    input.mouseActive.call(keys, { ...mouse, type: "mousemove", clientX: 15 });
    input.mouseActive.call(keys, { ...mouse, type: "mousemove", clientX: 16 });
    expect(audioRuntimeReport().touchLatency.map(row => [row.eventType, row.inputSource]))
      .toEqual([["mousedown", "mouse"], ["mousemove", "mouse"]]);
    expect(recordTouchAudio("fluidsynth", {})).toBeUndefined();
  });
  it("records computer keyboard attacks and excludes held-key repeats", () => {
    setLatencyMeasurementEnabled(true);
    const keys = makeKeys();
    keys.settings = { centerHexOffset: new Point(0, 0), keyCodeToCoords: { KeyA: new Point(0, 0) } };
    keys.hexOn.mockImplementation(coords => {
      recordTouchAudio("fluidsynth", { state: "running" });
      return { coords, noteOff: vi.fn() };
    });
    const keyboard = { type: "keydown", code: "KeyA", timeStamp: performance.now(), preventDefault: vi.fn() };
    input.onKeyDown.call(keys, keyboard);
    input.onKeyDown.call(keys, { ...keyboard, repeat: true });
    expect(audioRuntimeReport().touchLatency).toHaveLength(1);
    expect(audioRuntimeReport().touchLatency[0]).toMatchObject({ eventType: "keydown", inputSource: "keyboard" });
    expect(recordTouchAudio("samples", {})).toBeUndefined();
  });
});

describe("keyboard releases during sound selection", () => {
  it("recovers a lost release on the next press but never on auto-repeat", () => {
    const keys = makeKeys();
    keys.settings = { centerHexOffset: new Point(0, 0), keyCodeToCoords: { KeyA: new Point(0, 0) } };
    const press = { code: "KeyA", repeat: false, preventDefault: vi.fn() };
    input.onKeyDown.call(keys, press);
    const first = keys.state.activeKeyboard.get("KeyA");
    input.onKeyDown.call(keys, { ...press, repeat: true });
    expect(first.noteOff).not.toHaveBeenCalled();
    input.onKeyDown.call(keys, press);
    expect(first.noteOff).toHaveBeenCalledOnce();
    expect(keys.hexOn).toHaveBeenCalledTimes(2);
    input.onKeyUp.call(keys, press);
    expect(keys.state.activeKeyboard.size).toBe(0);
  });
});

describe("computer keyboard switch", () => {
  it("leaves note keys and Space to the page when off", () => {
    const keys = makeKeys();
    keys.keyboardPlays = false;
    keys.sustainOn = vi.fn();
    keys.settings = { centerHexOffset: new Point(0, 0), keyCodeToCoords: { KeyA: new Point(0, 0) } };
    for (const code of ["KeyA", "Space"]) {
      const press = { type: "keydown", code, timeStamp: performance.now(), preventDefault: vi.fn() };
      input.onKeyDown.call(keys, press);
      expect(press.preventDefault).not.toHaveBeenCalled();
    }
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(keys.sustainOn).not.toHaveBeenCalled();
  });
});

describe("keyboard commands", () => {
  const key = (code, extra = {}) => ({ code, shiftKey: false, repeat: false, preventDefault: vi.fn(), ...extra });

  it("maps plain arrows to octave commands and ignores other forms", () => {
    expect(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].map(code => input.resolveOctaveShortcut(key(code))))
      .toEqual(["octave-up", "octave-down", "octave-next", "octave-now"]);
    expect(input.resolveOctaveShortcut(key("ArrowUp", { shiftKey: true }))).toBeNull();
    expect(input.resolveOctaveShortcut(key("ArrowUp", { repeat: true }))).toBeNull();
    for (const modifier of ["metaKey", "ctrlKey", "altKey"])
      expect(input.resolveOctaveShortcut(key("ArrowUp", { [modifier]: true }))).toBeNull();
    expect(input.resolveOctaveShortcut(key("KeyA"))).toBeNull();
  });

  it("runs PANIC, MOD, Snapshot and octave through the app's on-screen actions", () => {
    const keys = makeKeys();
    keys.settings = { centerHexOffset: new Point(0, 0), keyCodeToCoords: {} };
    keys.onCanvasCommand = vi.fn();
    keys.panic = vi.fn();
    keys.toggleModulationArm = vi.fn();
    keys.state.activeMidi.set(60, {});
    for (const event of [key("Backspace"), key("Backquote"), key("Enter"), key("ArrowUp"), key("ArrowLeft")])
      input.onKeyDown.call(keys, event);
    expect(keys.onCanvasCommand.mock.calls.map(([id]) => id))
      .toEqual(["panic", "mod", "snapshot", "octave-up", "octave-next"]);
    expect(keys.panic).not.toHaveBeenCalled();
    expect(keys.toggleModulationArm).not.toHaveBeenCalled();
  });

  it("leaves arrows to a focused fader and follows the switch", () => {
    const keys = makeKeys();
    keys.settings = { centerHexOffset: new Point(0, 0), keyCodeToCoords: {} };
    keys.onCanvasCommand = vi.fn();
    const fader = document.createElement("div");
    fader.setAttribute("role", "slider");
    fader.tabIndex = 0;
    document.body.append(fader);
    try {
      fader.focus();
      input.onKeyDown.call(keys, key("ArrowUp", { target: fader }));
      fader.blur();
      keys.keyboardPlays = false;
      input.onKeyDown.call(keys, key("ArrowUp"));
      expect(keys.onCanvasCommand).not.toHaveBeenCalled();
    } finally { fader.remove(); }
  });
});

function sustain(keys, shift = false) {
  const hex = { coords: new Point(0, 0), noteOff: vi.fn() };
  keys.state.sustainedNotes.push([hex, 0]);
  keys.state.sustainedCoords.add("0,0");
  keys.state.latch = !shift;
  if (shift) {
    keys.state.activeKeyboard.set("KeyA", hex);
    keys.state.shiftSustainedKeys.add("KeyA");
  }
  return hex;
}

describe("canvas touch input", () => {
  it("allows an explicit iPhone pointer override, but falls back without support", () => {
    expect(input.shouldUsePointerTouchInput({ PointerEvent: function() {} },
      { userAgent: "iPhone" }, "pointer")).toBe(true);
    expect(input.shouldUsePointerTouchInput({}, { userAgent: "iPhone" }, "pointer")).toBe(false);
    expect(input.shouldUsePointerTouchInput({ PointerEvent: function() {} }, {}, "touch")).toBe(false);
  });
  it("switches listeners without duplicate touch input and releases held contacts", () => {
    const keys = makeKeys();
    keys.handleTouch = vi.fn();
    keys.handleTouchCancel = vi.fn();
    keys.handlePointerDown = vi.fn();
    keys.handlePointerMove = vi.fn();
    keys.handlePointerEnd = vi.fn();
    keys.releaseActiveBrowserNotes = vi.fn();
    vi.stubGlobal("PointerEvent", function() {});
    try {
      input.configureTouchInput.call(keys, "touch");
      input.configureTouchInput.call(keys, "pointer");
      keys.state.canvas.dispatchEvent(new Event("touchstart"));
      keys.state.canvas.dispatchEvent(new Event("pointerdown"));
      expect(keys.handleTouch).not.toHaveBeenCalled();
      expect(keys.handlePointerDown).toHaveBeenCalledOnce();
      expect(keys.releaseActiveBrowserNotes).toHaveBeenCalledTimes(2);
      expect(keys.state.canvas.style.touchAction).toBe("none");
      input.configureTouchInput.call(keys, "touch");
      keys.state.canvas.dispatchEvent(new Event("pointerdown"));
      keys.state.canvas.dispatchEvent(new Event("touchstart"));
      expect(keys.handlePointerDown).toHaveBeenCalledOnce();
      expect(keys.handleTouch).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); setTouchInputMode("auto"); }
  });
  it("keeps iPhone and iPad touch input on the established Touch Events path", () => {
    const pointerWindow = { PointerEvent: function PointerEvent() {} };
    expect(
      input.shouldUsePointerTouchInput(pointerWindow, {
        platform: "iPhone",
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        maxTouchPoints: 5,
      }),
    ).toBe(false);
    expect(
      input.shouldUsePointerTouchInput(pointerWindow, {
        platform: "MacIntel",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
        maxTouchPoints: 5,
      }),
    ).toBe(false);
  });

  it("keeps Windows touchscreen input on Pointer Events", () => {
    expect(
      input.shouldUsePointerTouchInput(
        { PointerEvent: function PointerEvent() {} },
        { platform: "Win32", userAgent: "Windows", maxTouchPoints: 10 },
      ),
    ).toBe(true);
  });

  it.each([false, true])("keeps a toggled-off note off through movement and other contacts (shift=%s)", async (shift) => {
    const keys = makeKeys();
    const hex = sustain(keys, shift);
    await input.handleTouch.call(keys, event(touch(1)));
    await input.handleTouch.call(keys, event(touch(1, 6)));
    await input.handleTouch.call(keys, event(touch(1, 6), touch(2, 25)));
    await input.handleTouch.call(keys, event(touch(1, 6)));
    expect(hex.noteOff).toHaveBeenCalledTimes(1);
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(keys.hexOn).toHaveBeenCalledWith(new Point(2, 0));
    expect(keys.state.sustainedNotes).toHaveLength(0);
    expect(keys.state.activeKeyboard.size).toBe(0);

    await input.handleTouch.call(keys, event());
    await input.handleTouch.call(keys, event(touch(1)));
    expect(keys.hexOn).toHaveBeenCalledTimes(2);
    expect(keys.state.activeTouch.get(1).coords).toEqual(new Point(0, 0));
  });

  it("allows phone-style stationary taps to toggle notes on and off under sustain", async () => {
    const keys = makeKeys();
    keys.state.latch = true;
    keys.state.sustain = true;
    keys.noteOff = vi.fn((hex, velocity) => {
      hex.noteOff(velocity);
      keys.state.sustainedNotes.push([hex, velocity]);
      keys.state.sustainedCoords.add(`${hex.coords.x},${hex.coords.y}`);
    });

    // First tap attacks the note; lifting the finger stores it under sustain.
    await input.handleTouch.call(keys, event(touch(1)));
    const hex = keys.state.activeTouch.get(1);
    await input.handleTouch.call(keys, event());
    expect(hex.noteOff).toHaveBeenCalledOnce();
    expect(keys.state.sustainedNotes).toEqual([[hex, 0]]);

    // A second stationary tap toggles the sustained note off, with no slide.
    await input.handleTouch.call(keys, event(touch(2)));
    await input.handleTouch.call(keys, event());
    expect(hex.noteOff).toHaveBeenCalledTimes(2);
    expect(keys.state.sustainedNotes).toHaveLength(0);
    expect(keys.state.activeTouch.size).toBe(0);
  });

  it("allows a toggling finger to slide to another key and back", async () => {
    const keys = makeKeys();
    sustain(keys);
    await input.handleTouch.call(keys, event(touch(1)));
    await input.handleTouch.call(keys, event(touch(1, 15)));
    const first = keys.state.activeTouch.get(1);
    await input.handleTouch.call(keys, event(touch(1, 5)));
    expect(first.noteOff).toHaveBeenCalledTimes(1);
    expect(keys.hexOn).toHaveBeenCalledTimes(2);
    expect(keys.state.activeTouch.get(1).coords).toEqual(new Point(0, 0));
  });

  it("triggers once per key and releases each finger exactly once", async () => {
    const keys = makeKeys();
    await input.handleTouch.call(keys, event(touch(1), touch(2, 25)));
    const first = keys.state.activeTouch.get(1);
    const second = keys.state.activeTouch.get(2);
    await input.handleTouch.call(keys, event(touch(1, 6), touch(2, 26)));
    await input.handleTouch.call(keys, event(touch(2, 26)));
    expect(first.noteOff).toHaveBeenCalledTimes(1);
    expect(second.noteOff).not.toHaveBeenCalled();
    await input.handleTouch.call(keys, event());
    await input.handleTouch.call(keys, event());
    expect(second.noteOff).toHaveBeenCalledTimes(1);
    expect(keys.hexOn).toHaveBeenCalledTimes(2);
    expect(keys.state.activeTouch.size).toBe(0);
    expect(keys.state.touchCoords.size).toBe(0);
    expect(keys.state.isTouchDown).toBe(false);
  });

  it("gracefully releases active canvas contacts when the page is backgrounded", async () => {
    const keys = makeKeys();
    await input.handleTouch.call(keys, event(touch(1), touch(2, 25)));
    const first = keys.state.activeTouch.get(1);
    const second = keys.state.activeTouch.get(2);

    input.releaseActiveBrowserNotes.call(keys);

    expect(first.noteOff).toHaveBeenCalledOnce();
    expect(second.noteOff).toHaveBeenCalledOnce();
    expect(keys.state.activeTouch.size).toBe(0);
    expect(keys.state.touchCoords.size).toBe(0);
    expect(keys.state.isTouchDown).toBe(false);
    expect(keys._settleModulationAfterActiveRelease).toHaveBeenCalledTimes(2);
  });

  it("keeps simultaneous pointer contacts on the canvas and releases them independently", () => {
    const keys = makeKeys();
    const canvas = keys.state.canvas;
    const pointer = (pointerId, clientX, type = "touch") => ({
      pointerId,
      pointerType: type,
      clientX,
      clientY: 5,
      currentTarget: canvas,
      preventDefault: vi.fn(),
    });
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0 });
    canvas.setPointerCapture = vi.fn();
    canvas.hasPointerCapture = vi.fn(() => false);
    canvas.releasePointerCapture = vi.fn();

    input.handlePointerDown.call(keys, pointer(11, 5));
    input.handlePointerDown.call(keys, pointer(12, 25));
    expect(keys.state.activeTouch.size).toBe(2);
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(11);
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(12);

    input.handlePointerMove.call(keys, pointer(11, 15));
    expect(keys.state.activeTouch.get(11).coords).toEqual(new Point(1, 0));
    expect(keys.state.activeTouch.get(12).coords).toEqual(new Point(2, 0));

    input.handlePointerEnd.call(keys, pointer(11, 15));
    expect(keys.state.activeTouch.has(11)).toBe(false);
    expect(keys.state.activeTouch.has(12)).toBe(true);
    input.handlePointerEnd.call(keys, pointer(12, 25));
    expect(keys.state.activeTouch.size).toBe(0);
    expect(keys.state.touchCoords.size).toBe(0);
    expect(keys.state.isTouchDown).toBe(false);
  });

  it("does not reattack on lift moves or unmarked compatibility mouse events", async () => {
    const keys = makeKeys();
    keys.usesPointerTouchInput = true;
    const pointer = { pointerId: 1, pointerType: "touch", buttons: 1,
      clientX: 5, clientY: 5, currentTarget: keys.state.canvas, preventDefault: vi.fn() };
    input.handlePointerDown.call(keys, pointer);
    input.handlePointerMove.call(keys, { ...pointer, buttons: 0, clientX: 25 });
    input.handlePointerEnd.call(keys, pointer);
    await input.mouseDown.call(keys, { currentTarget: keys.state.canvas, clientX: 5, clientY: 5 });
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(keys.noteOff).toHaveBeenCalledTimes(1);
    expect(keys.state.activeTouch.size).toBe(0);
    input.handlePointerDown.call(keys, { ...pointer, pointerType: "mouse" });
    await input.mouseDown.call(keys, { currentTarget: keys.state.canvas, clientX: 5, clientY: 5 });
    expect(keys.hexOn).toHaveBeenCalledTimes(2);
    input.mouseUp.call(keys, {});
  });

  it("cancels only the affected contact without retriggering the remaining finger", async () => {
    const keys = makeKeys();
    await input.handleTouch.call(keys, event(touch(1), touch(2, 25)));
    const first = keys.state.activeTouch.get(1);
    const second = keys.state.activeTouch.get(2);
    input.handleTouchCancel.call(keys, { changedTouches: [touch(1)] });
    expect(first.noteOff).toHaveBeenCalledTimes(1);
    expect(second.noteOff).not.toHaveBeenCalled();
    expect(keys.state.isTouchDown).toBe(true);
    await input.handleTouch.call(keys, event(touch(2, 26)));
    expect(keys.hexOn).toHaveBeenCalledTimes(2);
    input.handleTouchCancel.call(keys, { changedTouches: [touch(2)] });
    expect(second.noteOff).toHaveBeenCalledTimes(1);
    expect(keys.state.touchCoords.size).toBe(0);
    expect(keys.state.isTouchDown).toBe(false);
  });

  it("clears a cancelled toggle contact so its identifier can be reused", async () => {
    const keys = makeKeys();
    sustain(keys);
    await input.handleTouch.call(keys, event(touch(1)));
    input.handleTouchCancel.call(keys, { changedTouches: [touch(1)] });
    await input.handleTouch.call(keys, event(touch(1)));
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
  });

  it("does not retry a suppressed note-on or store a null voice", async () => {
    const keys = makeKeys();
    keys.hexOn.mockReturnValue(null);
    await input.handleTouch.call(keys, event(touch(1)));
    await input.handleTouch.call(keys, event(touch(1, 6)));
    await input.handleTouch.call(keys, event());
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(keys.noteOff).not.toHaveBeenCalled();
    expect(keys.state.activeTouch.size).toBe(0);
  });

  it("ignores touch-generated mouse events while allowing a real mouse", async () => {
    const keys = makeKeys();
    const mouse = { currentTarget: keys.state.canvas, clientX: 5, clientY: 5 };
    const synthetic = { ...mouse, sourceCapabilities: { firesTouchEvents: true } };
    await input.mouseDown.call(keys, synthetic);
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(keys._onFirstInteraction).not.toHaveBeenCalled();
    await input.mouseDown.call(keys, mouse);
    const hex = keys.state.activeMouse;
    input.mouseActive.call(keys, { ...synthetic, clientX: 25 });
    input.mouseUp.call(keys, synthetic);
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(hex.noteOff).not.toHaveBeenCalled();
    input.mouseUp.call(keys, mouse);
    expect(hex.noteOff).toHaveBeenCalledTimes(1);
  });
});
