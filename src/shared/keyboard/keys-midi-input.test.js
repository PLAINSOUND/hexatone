import { getDegreePreview } from "../tuning/tuning-preview-runtime.js";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import Keys from "./keys.js";
import * as KeysBrowserInput from "./keys-browser-input.js";
import Point from "./point.js";
import { WebMidi } from "webmidi";
import { createMonoSynth } from "../audio/mono/index.js";
import { create_composite_synth } from "../audio/composite/index.js";
import { releaseExpiredExquisInput } from "../controllers/exquis-app-mode-lifecycle.js";
import { createExquisModeGate } from "../input/exquis-mode-gate.js";
import {
  ensureMidiInputBinding,
  rebuildControllerMap,
  syncControllerAutoColors,
} from "../input/keys-midi-listeners.js";
import { parseExactInterval } from "../tuning/interval.js";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { settingsImpactSnapshot } from "../persistence/settings-impact-registry.js";
import { buildLumatoneBypassLayoutEntries } from "./keys-controller-leds.js";
import {
  applyContinuumPitchShape,
  applyContinuumRasterPitchShape,
  computeContinuumPitchBendCents,
  resolveHakenXGlideMode,
} from "../input/keys-expression-runtime.js";

const edo12 = Array.from({ length: 12 }, (_, i) => i * 100);

function makeCanvas() {
  const context = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    clip: vi.fn(),
    stroke: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    fillText: vi.fn(),
    scale: vi.fn(),
    clearRect: vi.fn(),
  };

  return {
    width: 0,
    height: 0,
    style: {},
    getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
}

function makeSettings(overrides = {}) {
  return {
    hexSize: 40,
    rSteps: 1,
    drSteps: 1000,
    reference_degree: 0,
    center_degree: 0,
    scale: edo12,
    equivSteps: 12,
    equivInterval: 1200,
    octave_offset: 0,
    rotation: 0,
    fundamental: 440,
    fundamental_color: "ff0000",
    name: "Test",
    sysex_type: 127,
    device_id: 0,
    tuning_map_number: 0,
    output_mts: false,
    sysex_auto: false,
    midi_device: "OFF",
    midi_channel: -1,
    midiin_device: "OFF",
    hakenaudio_raster_attack_suppression_ms: 0,
    midiin_modwheel_value: 0,
    midiin_modwheel_source: "",
    midiin_anchor_note: 60,
    midiin_anchor_channel: 1,
    midi_mapping: "MTS_BULK",
    midi_passthrough: false,
    ...overrides,
  };
}

function makeMidiEvent(note, channel = 1, velocity = 96, release = 64) {
  return {
    note: {
      number: note,
      rawAttack: velocity,
      rawRelease: release,
    },
    message: {
      channel,
      dataBytes: [0, 0],
    },
  };
}

function makePitchBendEvent(val14, channel = 1) {
  return {
    message: {
      channel,
      dataBytes: [val14 & 0x7f, (val14 >> 7) & 0x7f],
    },
  };
}

function createKeys(
  settingsOverrides = {},
  inputRuntimeOverrides = {},
  synth = {},
  initialModulationLibrary = null,
  tuningRuntime = null,
) {
  const canvas = makeCanvas();
  const keys = new Keys(
    canvas,
    makeSettings(settingsOverrides),
    synth,
    null,
    null,
    null,
    null,
    {
      target: "hex_layout",
      layoutMode: "controller_geometry",
      mpeInput: false,
      seqAnchorNote: 60,
      seqAnchorChannel: 1,
      stepsPerChannel: 0,
      channelGroupSize: 1,
      legacyChannelMode: true,
      pressureMode: "all",
      wheelToRecent: false,
      wheelRange: "28/27",
      perChannelExpression: false,
      scaleBendRange: 48,
      wheelUsesInterval: false,
      wheelSemitones: 2,
      bendRange: "28/27",
      ...inputRuntimeOverrides,
    },
    null,
    tuningRuntime,
    null,
    initialModulationLibrary,
  );
  return keys;
}

describe("Keys MIDI input integration", () => {
  it("uses a live preset geometry anchor for bypass export without Learn or saved anchors", () => {
    localStorage.clear();
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Lumatone", addListener: vi.fn(), removeListener: vi.fn(),
    });
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "lumatone",
      rSteps: 9, drSteps: 5, midiin_anchor_note: 41, midiin_anchor_channel: 2 });
    // The live anchor was already correct; only the preset-specific fields
    // arrive now. They must be forwarded even without a surface rebuild.
    const geometry = { ...keys.settings, lumatone_anchor_note: 41, lumatone_anchor_channel: 2 };
    keys.updateInputRuntime({ ...keys.inputRuntime }, settingsImpactSnapshot(geometry, "inputRuntime"));
    keys.updateInputRuntime({ ...keys.inputRuntime, layoutMode: "sequential", seqAnchorNote: 60,
      seqAnchorChannel: 4, perChannelExpression: true, perChannelPitchBend: false },
    settingsImpactSnapshot({ ...geometry, midi_passthrough: true,
      midiin_anchor_note: 60, midiin_anchor_channel: 4 }, "inputRuntime"));
    keys._getLumatoneHexColor = () => "#abcdef";
    const payload = buildLumatoneBypassLayoutEntries.call(keys);
    expect(payload.entries.find(entry => entry.board === 2 && entry.key === 41))
      .toMatchObject({ note: 60, channel: 3, keyType: 1 });
    expect(localStorage.getItem("lumatone_anchor")).toBeNull();
    keys.deconstruct();
  });

  it.each([true, false])("gates live notes on a single degree when sequenceOnlyPlayback is %s", sequenceOnlyPlayback => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const keys = createKeys({ midiin_device: "input-1", scale: [0], equivSteps: 1, sequenceOnlyPlayback });
    try {
      keys.settings.keyCodeToCoords = { KeyH: new Point(2, 1) };
      keys.hexOn = vi.fn(() => null);
      keys.midinoteOn = vi.fn();
      keys.midinoteOff = vi.fn();
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      listeners.noteon(makeMidiEvent(60));
      listeners.noteoff(makeMidiEvent(60));
      for (const handler of [keys.hexOn, keys.midinoteOn, keys.midinoteOff]) {
        expect(handler).toHaveBeenCalledTimes(sequenceOnlyPlayback ? 0 : 1);
      }
    } finally { keys.deconstruct(); }
  });

  it("delivers MIDI attacks and releases in order during a canvas activation", () => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Lumatone",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "lumatone" });
    vi.stubGlobal("navigator", Object.create(navigator, { userActivation: { value: { isActive: true } } }));
    const events = [];
    try {
      keys._onFirstInteraction = vi.fn();
      keys.synth.ensureAwake = vi.fn(() => new Promise(() => {}));
      keys.midinoteOn = () => events.push("on");
      keys.midinoteOff = () => events.push("off");
      listeners.noteon(makeMidiEvent(60, 1));
      listeners.noteoff(makeMidiEvent(60, 1));
      expect(events).toEqual(["on", "off"]);
      expect(keys._onFirstInteraction).not.toHaveBeenCalled();
      expect(keys.synth.ensureAwake).not.toHaveBeenCalled();
    } finally { keys.deconstruct(); }
  });

  it("plays MIDI while a native select is focused without borrowing its audio-start gesture", () => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Lumatone",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "lumatone" });
    const menu = document.body.appendChild(document.createElement("select"));
    try {
      menu.focus();
      keys._onFirstInteraction = vi.fn();
      keys.synth.ensureAwake = vi.fn();
      keys.midinoteOn = vi.fn();
      listeners.noteon(makeMidiEvent(60, 1));
      expect(keys.midinoteOn).toHaveBeenCalledOnce();
      expect(keys._onFirstInteraction).not.toHaveBeenCalled();
      expect(keys.synth.ensureAwake).not.toHaveBeenCalled();
    } finally { menu.remove(); keys.deconstruct(); }
  });

  it.each([false, true])("respects pitch-bend bypass on Lumatone wheel movement and the next attack (bypass: %s)", bypassBend => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Lumatone",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const voices = [];
    const synth = { makeHex: (coords, cents) => {
      const voice = { coords, cents, release: false,
        retune: vi.fn(function (next) { this.cents = next; }),
        noteOn: vi.fn(function () { this.onsetCents = this.cents; }), noteOff: vi.fn(),
        aftertouch: vi.fn(), cc74: vi.fn() };
      voices.push(voice);
      return voice;
    }, rememberControllerState: vi.fn() };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "lumatone",
      midi_passthrough: true, midiin_anchor_note: 60, midiin_anchor_channel: 4 }, {
      layoutMode: "sequential", seqAnchorNote: 60, seqAnchorChannel: 4,
      perChannelExpression: true, perChannelPitchBend: false,
      bypassBend, wheelToRecent: true, wheelPortamento: false,
    }, synth);
    listeners.noteon(makeMidiEvent(60, 4));
    const first = voices.at(-1);
    listeners.pitchbend(makePitchBendEvent(12000, 1));
    expect(first.retune).toHaveBeenCalled();
    expect(first.cents === first._baseCents).toBe(bypassBend);
    listeners.noteon(makeMidiEvent(61, 5));
    const second = voices.at(-1);
    expect(second.onsetCents === second._baseCents).toBe(bypassBend);
    expect(second.cents === second._baseCents).toBe(bypassBend);
    expect(second._inputChannel).toBe(5);
    expect(keys.state.activeMidiByChannel.has(4)).toBe(true);
    expect(keys.state.activeMidiByChannel.has(5)).toBe(true);
    keys.deconstruct();
  });

  it("keeps a held Haken glide-flip pedal across setting changes but not across a new input", () => {
    const runtime = { layoutMode: "sequential", wheelToRecent: false };
    const { keys } = wheelSetup(runtime);
    try {
      keys.inputRuntime.hakenPedalGlideFlip = true;
      keys.updateInputRuntime({ ...runtime, wheelSemitones: 7 });
      expect(keys.inputRuntime.hakenPedalGlideFlip).toBe(true);
      keys.updateInputRuntime({ ...runtime }, { midiin_device: "input-2" });
      expect(keys.inputRuntime.hakenPedalGlideFlip).toBe(false);
    } finally { keys.deconstruct(); }
  });

  it("does not glide a shared wheel output when Bend Bypass changes on per-row bends", () => {
    const row = { layoutMode: "sequential", wheelToRecent: false, perChannelExpression: true, perChannelPitchBend: true };
    const { listeners, keys } = wheelSetup(row);
    try {
      listeners.noteon(makeMidiEvent(60, 3));
      listeners.pitchbend(makePitchBendEvent(half, 3));
      keys.updateInputRuntime({ ...row, bypassBend: true });
      expect(keys._bendBypassWheelGlide ?? null).toBeNull();
    } finally { keys.deconstruct(); }
  });

  function pressureSetup(runtime) {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic Keyboard",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const synth = { makeHex: vi.fn((coords, cents) => ({
      coords, cents, release: false, retune(next) { this.cents = next; }, noteOn: vi.fn(),
      noteOff: vi.fn(function () { this.release = true; }),
      aftertouch: vi.fn(function (value) { this.at = value; }),
      pressure: vi.fn(function (value) { this.at = value; }),
    })) };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic" },
      { layoutMode: "sequential", ...runtime }, synth);
    const passthrough = vi.spyOn(keys, "_passthroughChannelPressure").mockImplementation(() => {});
    const press = value => listeners.channelaftertouch({ message: { channel: 1, dataBytes: [value] } });
    const at = note => keys.state.activeMidi.get(note).at;
    return { listeners, keys, press, at, passthrough };
  }

  it("sends channel pressure to the most recent note only, so replaying a note revoices the chord", () => {
    const { listeners, keys, press, at, passthrough } = pressureSetup({ pressureMode: "recency", pressureFadeTime: 0 });
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      listeners.noteon(makeMidiEvent(64, 1));
      press(100);
      expect(at(64)).toBe(100);
      expect(at(60)).toBeUndefined();
      listeners.noteon(makeMidiEvent(67, 1));
      press(30);
      expect(at(67)).toBe(30);
      expect(at(64)).toBe(100);
      // Releasing the newest note hands the pressure back to the one before it.
      listeners.noteoff(makeMidiEvent(67, 1));
      press(50);
      expect(at(64)).toBe(50);
      expect(passthrough).not.toHaveBeenCalled();
    } finally { keys.deconstruct(); }
  });

  it("fades a note exposed by a release to the held pressure over Pressure Fade", () => {
    vi.useFakeTimers();
    const { listeners, keys, press, at } = pressureSetup({ pressureMode: "recency", pressureFadeTime: 100 });
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      press(20);
      listeners.noteon(makeMidiEvent(64, 1));
      press(100);
      expect(at(60)).toBe(20);
      listeners.noteoff(makeMidiEvent(64, 1));
      expect(at(60)).toBe(20);
      vi.advanceTimersByTime(50);
      expect(at(60)).toBeGreaterThan(40);
      expect(at(60)).toBeLessThan(80);
      // Pressure moving during the fade changes its end, not its length.
      press(60);
      vi.advanceTimersByTime(60);
      expect(at(60)).toBe(60);
      press(10);
      expect(at(60)).toBe(10);
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("jumps an exposed note to the held pressure when Pressure Fade is 0", () => {
    const { listeners, keys, press, at } = pressureSetup({ pressureMode: "recency", pressureFadeTime: 0 });
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      press(20);
      listeners.noteon(makeMidiEvent(64, 1));
      press(100);
      listeners.noteoff(makeMidiEvent(64, 1));
      expect(at(60)).toBe(100);
    } finally { keys.deconstruct(); }
  });

  it("starts a new note at the held pressure in Most Recent Note mode", () => {
    const { listeners, keys, press, at } = pressureSetup({ pressureMode: "recency" });
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      press(80);
      listeners.noteon(makeMidiEvent(64, 1));
      expect(at(64)).toBe(80);
      expect(at(60)).toBe(80);
      press(20);
      expect(at(64)).toBe(20);
      expect(at(60)).toBe(80);
      // Pressure sent with no note held still sets the next attack.
      listeners.noteoff(makeMidiEvent(60, 1));
      listeners.noteoff(makeMidiEvent(64, 1));
      press(0);
      listeners.noteon(makeMidiEvent(67, 1));
      expect(at(67)).toBe(0);
    } finally { keys.deconstruct(); }
  });

  it("starts a new note at its normal attack when Most Recent Note is off", () => {
    const { listeners, keys, press, at } = pressureSetup({ pressureMode: "all" });
    try {
      press(80);
      listeners.noteon(makeMidiEvent(60, 1));
      expect(at(60)).toBeUndefined();
    } finally { keys.deconstruct(); }
  });

  it("keeps channel pressure out of the shared controller state in Most Recent Note mode", () => {
    const { listeners, keys, press } = pressureSetup({ pressureMode: "recency" });
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      press(100);
      expect(keys._getControllerState().channelPressure).toBeUndefined();
      keys.updateInputRuntime({ ...keys.inputRuntime, pressureMode: "all" });
      expect(keys._getControllerState().channelPressure).toBeUndefined();
      press(40);
      expect(keys._getControllerState().channelPressure).toBe(40);
    } finally { keys.deconstruct(); }
  });

  it("does not carry Most Recent Note pressure into the shared state of another route", () => {
    const { listeners, keys, press } = pressureSetup({ pressureMode: "recency" });
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      press(99);
      keys.updateInputRuntime({ ...keys.inputRuntime, pressureMode: "all", mpeInput: true });
      expect(keys._getControllerState().channelPressure).toBeUndefined();
      keys.updateInputRuntime({ ...keys.inputRuntime, mpeInput: false });
      expect(keys._getControllerState().channelPressure).toBeUndefined();
    } finally { keys.deconstruct(); }
  });

  it("sends channel pressure to every note and to MIDI outputs when Most Recent Note is off", () => {
    const { listeners, keys, press, at, passthrough } = pressureSetup({ pressureMode: "all" });
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      listeners.noteon(makeMidiEvent(64, 1));
      press(90);
      expect(at(60)).toBe(90);
      expect(at(64)).toBe(90);
      expect(passthrough).toHaveBeenCalledWith(90);
    } finally { keys.deconstruct(); }
  });

  function wheelSetup(runtime, settings = {}) {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic Keyboard",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const synth = { makeHex: vi.fn((coords, cents) => ({
      coords, cents, retune(next) { this.cents = next; },
      noteOn() { this.onsetCents = this.cents; }, noteOff: vi.fn(),
    })) };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic",
      midi_device: "out-1", midi_channel: 0, ...settings }, runtime, synth);
    const sendPitchBend = vi.fn();
    keys.midiout_data = { sendPitchBend, sendControlChange: vi.fn(), sendNoteOff: vi.fn(), sendNoteOn: vi.fn() };
    const offset = (note, channel = 1) => {
      const v = keys.state.activeMidi.get(note + 128 * (channel - 1));
      return v.cents - v._baseCents;
    };
    return { listeners, keys, sendPitchBend, offset };
  }
  const half = 8192 + 4096;

  it.each(["hex_layout", "scale"])("ignores MPE pitch bend when MPE Pitch Bend Range is 0 (%s)", (target) => {
    const runtime = { layoutMode: "sequential", mpeInput: true, target, scaleBendRange: 0, bendRange: "2/1" };
    const { listeners, keys, offset } = wheelSetup(runtime, { midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 15 });
    try {
      listeners.noteon(makeMidiEvent(60, 2));
      listeners.pitchbend(makePitchBendEvent(half, 2));
      expect(offset(60, 2)).toBeCloseTo(0);
      keys.updateInputRuntime({ ...runtime, scaleBendRange: 48 });
      listeners.pitchbend(makePitchBendEvent(half, 2));
      expect(Math.abs(offset(60, 2))).toBeGreaterThan(1);
    } finally { keys.deconstruct(); }
  });

  it("keeps a Scala-interval wheel's bend off the MTS port, which retunes its notes instead", () => {
    const runtime = { layoutMode: "sequential", wheelToRecent: false, wheelUsesInterval: true,
      wheelRange: "9/8", wheelPortamento: false };
    const { listeners, keys, sendPitchBend, offset } = wheelSetup(runtime);
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      sendPitchBend.mockClear();
      listeners.pitchbend(makePitchBendEvent(half, 1));
      expect(sendPitchBend).not.toHaveBeenCalled();
      expect(offset(60)).toBeCloseTo(203.91 / 2, 1);
      listeners.pitchbend(makePitchBendEvent(8192, 1));
      expect(sendPitchBend).toHaveBeenCalledWith(0, { channels: 1 });
    } finally { keys.deconstruct(); }
  });

  it("does not pre-bend an attack when MPE Pitch Bend Range is 0", () => {
    const runtime = { layoutMode: "sequential", mpeInput: true, target: "hex_layout", scaleBendRange: 0, bendRange: "2/1" };
    const { listeners, keys, offset } = wheelSetup(runtime, { midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 15 });
    try {
      listeners.pitchbend(makePitchBendEvent(half, 2));
      listeners.noteon(makeMidiEvent(60, 2));
      const hex = keys.state.activeMidi.get(60 + 128);
      expect(hex.onsetCents - hex._baseCents).toBeCloseTo(0);
      expect(offset(60, 2)).toBeCloseTo(0);
    } finally { keys.deconstruct(); }
  });

  it("re-maps held MPE bends when the range or bending interval changes", () => {
    const runtime = { layoutMode: "sequential", mpeInput: true, target: "hex_layout", scaleBendRange: 48, bendRange: "2/1" };
    const { listeners, keys, offset } = wheelSetup(runtime, { midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 15 });
    try {
      listeners.noteon(makeMidiEvent(60, 2));
      listeners.pitchbend(makePitchBendEvent(half, 2));
      expect(offset(60, 2)).toBeCloseTo(600);
      keys.updateInputRuntime({ ...runtime, bendRange: "4/1" });
      expect(offset(60, 2)).toBeCloseTo(1200);
      keys.updateInputRuntime({ ...runtime, bendRange: null });
      expect(offset(60, 2)).toBeCloseTo(2400);
      keys.updateInputRuntime({ ...runtime, bendRange: null, scaleBendRange: 1 });
      expect(offset(60, 2)).toBeCloseTo(50);
      keys.updateInputRuntime({ ...runtime, bendRange: "4/1", scaleBendRange: 0 });
      expect(offset(60, 2)).toBeCloseTo(0);
      keys.updateInputRuntime({ ...runtime, scaleBendRange: 48 });
      expect(offset(60, 2)).toBeCloseTo(600);
    } finally { keys.deconstruct(); }
  });

  it("re-maps held bends when Most Recent Note is switched on mid-bend", () => {
    const runtime = { layoutMode: "sequential", wheelToRecent: false,
      wheelPortamento: false, wheelSemitones: 2 };
    const { listeners, keys, sendPitchBend, offset } = wheelSetup(runtime);
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      listeners.noteon(makeMidiEvent(64, 1));
      listeners.pitchbend(makePitchBendEvent(half, 1));
      expect(offset(60)).toBeCloseTo(100);
      expect(offset(64)).toBeCloseTo(100);
      sendPitchBend.mockClear();
      keys.updateInputRuntime({ ...runtime, wheelToRecent: true });
      expect(sendPitchBend).toHaveBeenCalledWith(0, { channels: 1 });
      expect(offset(60)).toBeCloseTo(0);
      listeners.pitchbend(makePitchBendEvent(8192, 1));
      expect(offset(60)).toBeCloseTo(0);
      expect(offset(64)).toBeCloseTo(0);
    } finally { keys.deconstruct(); }
  });

  it("applies a new wheel range to a held bend at once", () => {
    const runtime = { layoutMode: "sequential", wheelToRecent: false,
      wheelPortamento: false, wheelSemitones: 2 };
    const { listeners, keys, sendPitchBend, offset } = wheelSetup(runtime);
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      listeners.pitchbend(makePitchBendEvent(half, 1));
      expect(offset(60)).toBeCloseTo(100);
      keys.updateInputRuntime({ ...runtime, wheelSemitones: 12 });
      expect(offset(60)).toBeCloseTo(600);
      expect(keys._wheelBend).toBeCloseTo(600);
      expect(sendPitchBend).toHaveBeenLastCalledWith(0.5, { channels: 1 });
      // Back to Most Recent Note: the held wheel now bends by the 28/27 interval.
      keys.updateInputRuntime({ ...runtime, wheelSemitones: 12, wheelToRecent: true });
      expect(sendPitchBend).toHaveBeenLastCalledWith(0, { channels: 1 });
      expect(offset(60)).toBeCloseTo(1200 * Math.log2(28 / 27) / 2);
    } finally { keys.deconstruct(); }
  });

  it("retunes the intended note when two LinnStrument notes share a bent row", () => {
    const { listeners, keys, offset } = wheelSetup({
      layoutMode: "sequential", perChannelExpression: true, perChannelPitchBend: true, bendRange: "1600.",
    }, { midiin_controller_override: "linnstrument", midi_passthrough: true });
    try {
      listeners.noteon(makeMidiEvent(60, 2));
      listeners.noteon(makeMidiEvent(64, 2));
      listeners.pitchbend(makePitchBendEvent(half, 2));
      for (const note of [60, 64]) {
        const hex = keys.state.activeMidi.get(note + 128);
        keys._retuneHexFromBase(hex, hex._baseCents + 25);
        expect(offset(note, 2)).toBeCloseTo(800);
      }
    } finally { keys.deconstruct(); }
  });

  it("rejects LinnStrument lift spikes per row without delaying pre-bends or ordinary glides", () => {
    const { listeners, keys, offset } = wheelSetup({
      layoutMode: "sequential", perChannelExpression: true, perChannelPitchBend: true, bendRange: "1600.",
    }, { midiin_controller_override: "linnstrument", midi_passthrough: true, linnstrument_x_spike_reduction: 25 });
    const bend = (channel, value) => listeners.pitchbend(makePitchBendEvent(8192 + value, channel));
    const cents = value => value * 1600 / 8192;
    try {
      bend(12, -252);
      listeners.noteon(makeMidiEvent(72, 12));
      expect(offset(72, 12)).toBeCloseTo(cents(-252));
      for (const value of [-513, -759, -765]) {
        bend(12, value);
        expect(offset(72, 12)).toBeCloseTo(cents(value));
      }
      bend(12, 2730);
      expect(offset(72, 12)).toBeCloseTo(cents(-765));
      bend(15, 2277);
      listeners.noteon(makeMidiEvent(65, 15));
      bend(15, 5808);
      expect(offset(65, 15)).toBeCloseTo(cents(2277));
      listeners.noteoff(makeMidiEvent(72, 12));
      bend(12, 2731);
      listeners.noteon(makeMidiEvent(70, 12));
      expect(offset(70, 12)).toBeCloseTo(cents(2731));
      bend(12, 3500);
      bend(12, 4300);
      expect(offset(70, 12)).toBeCloseTo(cents(4300));
      bend(12, 0);
      expect(offset(70, 12)).toBeCloseTo(0);
      keys.settings.linnstrument_x_spike_reduction = 0;
      bend(12, 5808);
      expect(offset(70, 12)).toBeCloseTo(cents(5808));
    } finally { keys.deconstruct(); }
  });

  it("drops row bends when LinnStrument changes between Channel Per Row and Single Channel", () => {
    const row = { layoutMode: "sequential", wheelToRecent: false,
      perChannelExpression: true, perChannelPitchBend: true, wheelRange: "2/1", wheelUsesInterval: false };
    const single = { ...row, perChannelExpression: false, perChannelPitchBend: false, wheelUsesInterval: true };
    const { listeners, keys, offset } = wheelSetup(row);
    try {
      listeners.noteon(makeMidiEvent(60, 3));
      listeners.pitchbend(makePitchBendEvent(half, 3));
      keys.updateInputRuntime({ ...single });
      listeners.pitchbend(makePitchBendEvent(8192, 3));
      keys.updateInputRuntime({ ...row });
      expect(keys._mpeInputBendByChannel.size).toBe(0);
      listeners.noteon(makeMidiEvent(62, 3));
      expect(offset(62, 3)).toBeCloseTo(0);
    } finally { keys.deconstruct(); }
  });

  it.each([
    ["standard", false],
    ["most recent", true],
  ])("starts a new input route with the %s wheel centred", (_mode, wheelToRecent) => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic Keyboard",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const synth = { makeHex: vi.fn((coords, cents) => ({
      coords, cents, retune(next) { this.cents = next; },
      noteOn() { this.onsetCents = this.cents; }, noteOff: vi.fn(),
    })) };
    const runtime = { layoutMode: "sequential", wheelToRecent, wheelPortamento: false };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic",
      midi_device: "out-1", midi_channel: 0 }, runtime, synth);
    const sendPitchBend = vi.fn();
    keys.midiout_data = { sendPitchBend, sendControlChange: vi.fn(), sendNoteOff: vi.fn(), sendNoteOn: vi.fn() };
    try {
      listeners.noteon(makeMidiEvent(60, 1));
      listeners.pitchbend(makePitchBendEvent(12288, 1));
      expect(keys._wheelValue14).toBe(12288);
      sendPitchBend.mockClear();
      // Another controller takes the input.
      keys.updateInputRuntime({ ...runtime }, { midiin_device: "input-2", midiin_controller_override: "lumatone" });
      expect(keys._wheelValue14).toBe(8192);
      expect(keys._wheelBend).toBe(0);
      if (!wheelToRecent) expect(sendPitchBend).toHaveBeenCalledWith(0, { channels: 1 });
      listeners.noteon(makeMidiEvent(62, 1));
      const voice = keys.state.activeMidi.get(62);
      expect(voice.onsetCents).toBe(voice._baseCents);
      expect(voice.cents).toBe(voice._baseCents);
      // The new controller's first wheel move bends from centre, not from the old value.
      listeners.pitchbend(makePitchBendEvent(8192 + 410, 1));
      expect(voice.cents).toBeGreaterThan(voice._baseCents);
      expect(voice.cents - voice._baseCents).toBeLessThan(20);
    } finally { keys.deconstruct(); }
  });

  it.each([
    ["standard", false],
    ["most recent", true],
  ])("keeps generic keyboard attacks at base pitch with a bypassed %s wheel", (_mode, wheelToRecent) => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic Keyboard",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const synth = { makeHex: vi.fn((coords, cents) => ({
      coords, cents, retune(next) { this.cents = next; },
      noteOn() { this.onsetCents = this.cents; }, noteOff: vi.fn(),
    })) };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic" },
      { layoutMode: "sequential", bypassBend: true, wheelToRecent }, synth);
    try {
      listeners.pitchbend(makePitchBendEvent(12288, 1));
      expect(keys._wheelValue14).toBe(12288);
      for (const note of [60, 62]) {
        listeners.noteon(makeMidiEvent(note, 1));
        const voice = keys.state.activeMidi.get(note);
        expect(voice.onsetCents).toBe(voice._baseCents);
        expect(voice.cents).toBe(voice._baseCents);
      }
    } finally { keys.deconstruct(); }
  });

  it("plays live input through the raw dispatcher and gates WebMidi.js parsing", () => {
    class FakePort extends EventTarget { onmidimessage = null; }
    const native = new FakePort();
    const webMidiHandler = vi.fn();
    native.onmidimessage = webMidiHandler;
    const input = { name: "Generic Keyboard", _midiInput: native, eventMap: {}, channels: [],
      addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn(() => false) };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);
    const send = (...bytes) => {
      const event = new Event("midimessage");
      Object.defineProperty(event, "data", { value: new Uint8Array(bytes) });
      native.dispatchEvent(event);
      native.onmidimessage?.(event);
    };
    const synth = { makeHex: vi.fn((coords, cents) => ({
      coords, cents, retune(next) { this.cents = next; },
      noteOn: vi.fn(), noteOff: vi.fn(),
    })) };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic" },
      { layoutMode: "sequential" }, synth);
    try {
      expect(input.addListener).not.toHaveBeenCalled();
      send(0x90, 60, 100);
      const voice = keys.state.activeMidi.get(60);
      expect(voice.noteOn).toHaveBeenCalled();
      send(0x90, 60, 0);
      expect(voice.noteOff).toHaveBeenCalled();
      expect(keys.state.activeMidi.has(60)).toBe(false);
      expect(webMidiHandler).not.toHaveBeenCalled();
      expect(ensureMidiInputBinding.call(keys)).toBe(true);
    } finally { keys.deconstruct(); }
    expect(native.onmidimessage).toBe(webMidiHandler);
    send(0x90, 62, 100);
    expect(synth.makeHex).toHaveBeenCalledTimes(1);
  });

  it("clears output voices on Exquis heartbeat loss even without a MIDI-held record", () => {
    const synth = { allSoundOff: vi.fn() };
    const keys = createKeys({}, {}, synth);
    expect(keys.state.activeMidi.size).toBe(0);
    releaseExpiredExquisInput(createExquisModeGate(), keys);
    expect(synth.allSoundOff).toHaveBeenCalledOnce();
    keys.deconstruct();
  });

  it("clears MIDI-held and MIDI-sustained notes on disconnect without releasing other sources", () => {
    const keys = createKeys();
    const held = { coords: new Point(0, 0), _notePlayed: 60, noteOff: vi.fn() };
    const sustained = { coords: new Point(1, 0), _notePlayed: 61, noteOff: vi.fn() };
    const mouse = { coords: new Point(2, 0), noteOff: vi.fn() };
    keys.state.sustain = true;
    keys.state.activeMidi.set(60, held);
    keys.state.sustainedNotes = [[sustained, 64], [mouse, 64]];
    keys.state.sustainedCoords = new Set(["1,0", "2,0"]);
    keys.hexOff = vi.fn();
    keys.disconnectMidiInput();
    expect(held.noteOff).toHaveBeenCalledExactlyOnceWith(0);
    expect(sustained.noteOff).toHaveBeenCalledExactlyOnceWith(0);
    expect(mouse.noteOff).not.toHaveBeenCalled();
    expect(keys.state.activeMidi.size).toBe(0);
    expect(keys.state.sustainedNotes).toEqual([[mouse, 64]]);
    expect([...keys.state.sustainedCoords]).toEqual(["2,0"]);
    keys.disconnectMidiInput();
    expect(held.noteOff).toHaveBeenCalledOnce();
    keys.deconstruct();
  });
  let drawGridSpy;

  beforeEach(() => {
    drawGridSpy = vi.spyOn(Keys.prototype, "drawGrid").mockImplementation(() => {});
  });

  it.each(["a menu press", "Space key-up", "Shift+Space unlatching"])(
    "keeps MIDI-pedal sustain when %s ends the computer keyboard's sustain", how => {
      const listeners = {};
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic keyboard",
        addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
      const synth = { makeHex: vi.fn((coords, cents) => ({
        coords, cents, retune(next) { this.cents = next; }, noteOn() {}, noteOff: vi.fn(),
      })) };
      const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic" },
        { layoutMode: "sequential" }, synth);
      keys.settings.keyCodeToCoords = { KeyH: new Point(2, 1) };
      const cc = (number, value) => listeners.controlchange({ message: { channel: 1, dataBytes: [number, value] } });
      const voices = () => synth.makeHex.mock.results.map(result => result.value);
      const menu = document.body.appendChild(document.createElement("select"));
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        cc(64, 127);
        for (const note of [60, 64]) { listeners.noteon(makeMidiEvent(note, 1)); listeners.noteoff(makeMidiEvent(note, 1)); }
        if (how === "Shift+Space unlatching") {
          keys.onKeyDown({ code: "Space", shiftKey: true, preventDefault: vi.fn() });
          keys.onKeyUp({ code: "Space", preventDefault: vi.fn() });
          keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
          keys.onKeyUp({ code: "KeyH" });
          keys.onKeyDown({ code: "Space", shiftKey: true, preventDefault: vi.fn() });
          keys.onKeyUp({ code: "Space", preventDefault: vi.fn() });
        } else {
          keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
          keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
          if (how === "a menu press") menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          keys.onKeyUp({ code: "KeyH" });
          keys.onKeyUp({ code: "Space", preventDefault: vi.fn() });
        }
        expect(voices()).toHaveLength(3);
        for (const voice of voices()) expect(voice.noteOff).not.toHaveBeenCalled();
        expect(keys.state.sustain).toBe(true);
        expect(keys.state.sustainedNotes).toHaveLength(3);
        cc(64, 0);
        for (const voice of voices()) expect(voice.noteOff).toHaveBeenCalledOnce();
        expect(keys.state.sustainedNotes).toHaveLength(0);
        expect(keys.state.sustain).toBe(false);
      } finally { unbind(); menu.remove(); keys.deconstruct(); }
    });

  describe("combined sustain sources", () => {
    const setup = () => {
      const listeners = {};
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic keyboard",
        addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
      const synth = { makeHex: vi.fn((coords, cents) => ({
        coords, cents, retune(next) { this.cents = next; }, noteOn() {}, noteOff: vi.fn(),
      })), allSoundOff: vi.fn() };
      const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic" },
        { layoutMode: "sequential" }, synth);
      keys.settings.keyCodeToCoords = { KeyH: new Point(2, 1) };
      keys.onLatchChange = vi.fn();
      const cc = (number, value) => listeners.controlchange({ message: { channel: 1, dataBytes: [number, value] } });
      const voice = () => synth.makeHex.mock.results.at(-1).value;
      const playKey = () => { keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() }); keys.onKeyUp({ code: "KeyH" }); };
      return { keys, cc, voice, playKey, listeners };
    };

    const ends = {
      midi: ({ cc }) => cc(64, 0),
      latch: ({ keys }) => { if (keys.state.latch) keys.latchToggle(); },
      space: ({ keys }) => keys.onKeyUp({ code: "Space", preventDefault: vi.fn() }),
    };
    const orders = [["midi", "latch", "space"], ["midi", "space", "latch"], ["latch", "midi", "space"],
      ["latch", "space", "midi"], ["space", "midi", "latch"], ["space", "latch", "midi"]];
    it.each(orders)("releases the note only when the last source ends: %s, %s, %s", (...order) => {
      const t = setup();
      try {
        t.cc(64, 127);
        t.keys.latchToggle();
        t.keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
        t.playKey();
        const note = t.voice();
        for (const [index, source] of order.entries()) {
          ends[source](t);
          const last = index >= Math.max(order.indexOf("space"), order.indexOf("midi"));
          expect(note.noteOff).toHaveBeenCalledTimes(last ? 1 : 0);
          expect(t.keys.state.sustain).toBe(!last);
          // SUSTAIN lights for the latch alone.
          expect(t.keys.onLatchChange).toHaveBeenLastCalledWith(Math.min(order.indexOf("latch"), order.indexOf("space")) > index);
        }
        expect(t.keys.state.sustainedNotes).toHaveLength(0);
      } finally { t.keys.deconstruct(); }
    });

    it("leaves a pedal bound to the SUSTAIN latch to its binding: no pedal sustain, nothing forwarded", () => {
      const t = setup();
      const forward = vi.spyOn(t.keys, "_passthroughCC");
      t.keys.latchTakesPedal = vi.fn((port, channel, cc) => port === "input-1" && channel === 1 && cc === 64);
      try {
        t.cc(64, 127);
        expect(t.keys.state.sustain).toBe(false);
        expect(t.keys._midiSustainActive).toBeFalsy();
        expect(forward).not.toHaveBeenCalledWith(64, 127);
        t.keys.latchTakesPedal = null;
        t.cc(64, 127);
        expect(t.keys.state.sustain).toBe(true);
      } finally { t.keys.deconstruct(); }
    });

    it("ends a pedal held when it was bound to the SUSTAIN latch with its own release", () => {
      const t = setup();
      const forward = vi.spyOn(t.keys, "_passthroughCC");
      try {
        t.cc(64, 127);
        t.playKey();
        t.keys.latchTakesPedal = () => true;
        t.cc(64, 0);
        expect(t.voice().noteOff).toHaveBeenCalledOnce();
        expect(t.keys.state.sustain).toBe(false);
        expect(forward).toHaveBeenCalledWith(64, 0);
        // From now on the pedal belongs to its binding.
        t.cc(64, 127);
        expect(t.keys.state.sustain).toBe(false);
      } finally { t.keys.deconstruct(); }
    });

    it("lets a held pedal's release end it before CC learning takes the message", () => {
      const t = setup();
      try {
        t.cc(64, 127);
        t.playKey();
        const learned = vi.fn();
        t.keys.setMidiCcLearnMode(true, learned);
        t.cc(64, 0);
        expect(learned).toHaveBeenCalledWith(64, 1, 0);
        expect(t.voice().noteOff).toHaveBeenCalledOnce();
        expect(t.keys.state.sustain).toBe(false);
      } finally { t.keys.deconstruct(); }
    });

    it("keeps sustain until every channel's pedal is up", () => {
      const t = setup();
      const ccOn = (channel, value) => t.listeners.controlchange({ message: { channel, dataBytes: [64, value] } });
      try {
        ccOn(1, 127);
        ccOn(2, 127);
        t.playKey();
        ccOn(1, 0);
        expect(t.keys.state.sustain).toBe(true);
        expect(t.voice().noteOff).not.toHaveBeenCalled();
        ccOn(2, 0);
        expect(t.keys.state.sustain).toBe(false);
        expect(t.voice().noteOff).toHaveBeenCalledOnce();
      } finally { t.keys.deconstruct(); }
    });

    it("does not light SUSTAIN for the MIDI pedal or Space", () => {
      const t = setup();
      try {
        t.cc(64, 127);
        t.keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
        expect(t.keys.state.sustain).toBe(true);
        expect(t.keys.onLatchChange).not.toHaveBeenCalledWith(true);
        t.keys.latchToggle();
        expect(t.keys.onLatchChange).toHaveBeenLastCalledWith(true);
      } finally { t.keys.deconstruct(); }
    });

    it.each([[1, false], [63, false], [64, true], [127, true]])("treats CC64 value %s as pedal down: %s", (value, down) => {
      const t = setup();
      try {
        t.cc(64, 127);
        t.playKey();
        t.cc(64, value);
        expect(t.keys.state.sustain).toBe(down);
        expect(t.voice().noteOff).toHaveBeenCalledTimes(down ? 0 : 1);
      } finally { t.keys.deconstruct(); }
    });

    it("releases a keyboard note held by the MIDI pedal when the MIDI input is disconnected", () => {
      const t = setup();
      try {
        t.cc(64, 127);
        t.playKey();
        t.keys.disconnectMidiInput();
        expect(t.voice().noteOff).toHaveBeenCalledOnce();
        expect(t.keys.state.sustain).toBe(false);
        expect(t.keys.state.sustainedNotes).toHaveLength(0);
      } finally { t.keys.deconstruct(); }
    });

    it("keeps Space sustain when the MIDI input is disconnected", () => {
      const t = setup();
      try {
        t.keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
        t.cc(64, 127);
        t.playKey();
        t.keys.disconnectMidiInput();
        expect(t.keys.state.sustain).toBe(true);
        expect(t.voice().noteOff).not.toHaveBeenCalled();
        t.keys.onKeyUp({ code: "Space", preventDefault: vi.fn() });
        expect(t.voice().noteOff).toHaveBeenCalledOnce();
      } finally { t.keys.deconstruct(); }
    });
  });

  it("lets PANIC end a MIDI pedal whose release was lost, so Space releases again", () => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic keyboard",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const synth = { makeHex: vi.fn((coords, cents) => ({
      coords, cents, retune(next) { this.cents = next; }, noteOn() {}, noteOff: vi.fn(),
    })), allSoundOff: vi.fn() };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "generic" },
      { layoutMode: "sequential" }, synth);
    keys.settings.keyCodeToCoords = { KeyH: new Point(2, 1) };
    try {
      listeners.controlchange({ message: { channel: 1, dataBytes: [64, 127] } });
      keys.panic();
      keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      keys.onKeyUp({ code: "Space", preventDefault: vi.fn() });
      expect(synth.makeHex.mock.results.at(-1).value.noteOff).toHaveBeenCalledOnce();
      expect(keys.state.sustain).toBe(false);
    } finally { keys.deconstruct(); }
  });

  it("blocks mode/config CCs at the real forwarding boundary while allowing pedals", () => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Generic keyboard",
      addListener: (name, handler) => { listeners[name] = handler; },
      removeListener: vi.fn(),
    });
    const sendControlChange = vi.fn();
    const keys = createKeys({ midiin_device: "input-1", midi_device: "output", midi_channel: 0 });
    keys.midiout_data = { sendControlChange };
    for (const cc of [12, 87, 98, 99, 100, 101, 120, 121, 123, 124, 125, 126, 127]) {
      listeners.controlchange({ message: { channel: 1, dataBytes: [cc, 1] } });
    }
    expect(sendControlChange).not.toHaveBeenCalled();
    for (const cc of [1, 2, 3, 4, 7, 11, 64, 66, 67]) {
      listeners.controlchange({ message: { channel: 1, dataBytes: [cc, 64] } });
      expect(sendControlChange).toHaveBeenCalledWith(cc, 64, { channels: 1 });
    }
  });

  it.each([[0, 0, 0], [1, 0, 200], [0, 1, 100], [6, 0, 1200], [-1, 0, -200]])(
    "uses live Keys pitch math for (%s,%s)", (x, y, expected) => {
      const keys = createKeys({ rSteps: 2, drSteps: 1 });
      const [cents, , distance, , , prev, next] = keys.hexCoordsToCents(new Point(x, y));
      expect(cents).toBe(expected);
      expect(distance).toBe(x * 2 + y);
      expect(prev).toBe(expected - 100);
      expect(next).toBe(expected + 100);
    },
  );

  it.each([false, true])(
    "releases repeated sustained voices at one coordinate (second held: %s)",
    (secondHeld) => {
      const keys = createKeys();
      const first = { coords: new Point(0, 0), noteOff: vi.fn(), cents: 0 };
      const second = { coords: new Point(0, 0), noteOff: vi.fn(), cents: 0 };
      keys.sustainOn();
      keys.noteOff(first, 30);
      if (secondHeld) keys.state.activeMidi.set(19, second);
      else keys.noteOff(second, 40);
      expect(first.noteOff).not.toHaveBeenCalled();
      expect(second.noteOff).not.toHaveBeenCalled();
      keys.sustainOff();
      expect(first.noteOff).toHaveBeenCalledExactlyOnceWith(30);
      if (secondHeld) {
        expect(second.noteOff).not.toHaveBeenCalled();
        keys.state.activeMidi.delete(19);
        keys.noteOff(second, 40);
      }
      expect(second.noteOff).toHaveBeenCalledExactlyOnceWith(40);
      expect(keys.state.sustainedNotes).toEqual([]);
      expect(keys.state.sustainedCoords.size).toBe(0);
    },
  );

  it("latch toggle releases every sustained voice at the selected coordinate", () => {
    const keys = createKeys();
    const first = { coords: new Point(0, 0), noteOff: vi.fn(), cents: 0 };
    const second = { coords: new Point(0, 0), noteOff: vi.fn(), cents: 0 };
    const controllerHeld = { coords: new Point(0, 0), noteOff: vi.fn(), cents: 0, _notePlayed: 19 };
    const touchHeld = { coords: new Point(0, 0), noteOff: vi.fn(), cents: 0 };
    const touchId = 7;
    keys.sustainOn();
    keys.noteOff(first, 30);
    keys.noteOff(second, 40);
    keys.state.latch = true;
    keys.state.activeMidi.set(19, controllerHeld);
    keys.state.activeTouch.set(touchId, touchHeld);
    keys.state.touchCoords.set(touchId, new Point(0, 0));
    expect(keys._midiLatchToggle(first.coords, 50)).toBe(true);
    expect(first.noteOff).toHaveBeenCalledExactlyOnceWith(50);
    expect(second.noteOff).toHaveBeenCalledExactlyOnceWith(50);
    expect(controllerHeld.noteOff).toHaveBeenCalledExactlyOnceWith(50);
    expect(touchHeld.noteOff).toHaveBeenCalledExactlyOnceWith(50);
    expect(keys.state.sustainedNotes).toEqual([]);
    expect(keys.state.activeMidi.size).toBe(0);
    expect(keys.state.activeTouch.size).toBe(0);
    // The physical contact remains tracked until its own pointer-up.
    expect(keys.state.touchCoords.has(touchId)).toBe(true);
    expect(keys._suppressedMidiNotes.has(19)).toBe(true);
  });

  it("lets a controller trigger toggle off a note still held by touch in latch mode", () => {
    const keys = createKeys();
    const touchId = 3;
    const touchHex = {
      coords: new Point(0, 0),
      cents: 0,
      noteOff: vi.fn(function noteOff() {
        this.release = true;
      }),
    };
    keys.sustainOn();
    keys.state.latch = true;
    keys.state.activeTouch.set(touchId, touchHex);
    keys.state.touchCoords.set(touchId, touchHex.coords);
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    vi.spyOn(keys, "drawHex").mockImplementation(() => {});
    vi.spyOn(keys, "centsToColor").mockReturnValue(["#000", "#fff"]);

    const event = makeMidiEvent(60);
    keys.midinoteOn(event);
    expect(touchHex.noteOff).toHaveBeenCalledOnce();
    expect(keys.state.activeTouch.size).toBe(0);
    expect(keys.state.activeMidi.size).toBe(0);
    expect(keys._suppressedMidiNotes.has(60)).toBe(true);

    // The controller's eventual physical key-up must not create a new release
    // or leave a latched voice behind.
    keys.midinoteOff(event);
    expect(touchHex.noteOff).toHaveBeenCalledOnce();
    expect(keys.state.sustainedNotes).toHaveLength(0);
    keys.deconstruct();
  });

  it("lets an onscreen click toggle off a controller note before controller key-up", () => {
    const canvas = makeCanvas();
    const keys = createKeys();
    const controllerHex = {
      coords: new Point(0, 0),
      cents: 0,
      noteOff: vi.fn(function noteOff() {
        this.release = true;
      }),
      _notePlayed: 60,
    };
    keys.state.latch = true;
    keys.state.sustain = true;
    keys.state.activeMidi.set(60, controllerHex);
    keys.getHexCoordsAt = vi.fn(() => new Point(0, 0));
    vi.spyOn(keys, "drawHex").mockImplementation(() => {});
    vi.spyOn(keys, "centsToColor").mockReturnValue(["#000", "#fff"]);

    KeysBrowserInput.mouseActive.call(keys, {
      currentTarget: canvas,
      clientX: 5,
      clientY: 5,
    });
    expect(controllerHex.noteOff).toHaveBeenCalledOnce();
    expect(keys.state.activeMidi.size).toBe(0);
    expect(keys.state.activeMouse).toBeNull();
    expect(keys.state.sustainedNotes).toHaveLength(0);
    expect(keys._suppressedMidiNotes.has(60)).toBe(true);

    keys.midinoteOff(makeMidiEvent(60));
    expect(controllerHex.noteOff).toHaveBeenCalledOnce();
    keys.deconstruct();
  });

  it("treats a repeated held MIDI identity as a latch toggle, not a retrigger", () => {
    const keys = createKeys();
    const controllerHex = {
      coords: new Point(0, 0),
      cents: 0,
      noteOff: vi.fn(function noteOff() {
        this.release = true;
      }),
      _notePlayed: 60,
    };
    keys.state.latch = true;
    keys.state.sustain = true;
    keys.state.activeMidi.set(60, controllerHex);
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    vi.spyOn(keys, "drawHex").mockImplementation(() => {});
    vi.spyOn(keys, "centsToColor").mockReturnValue(["#000", "#fff"]);

    keys.midinoteOn(makeMidiEvent(60));
    expect(controllerHex.noteOff).toHaveBeenCalledOnce();
    expect(keys.state.activeMidi.size).toBe(0);
    expect(keys.state.sustainedNotes).toHaveLength(0);
    expect(keys._suppressedMidiNotes.has(60)).toBe(true);
    keys.deconstruct();
  });

  it("shapes Continuum pitch bend around raster-filter degrees instead of every scale degree", () => {
    const inputRuntime = {
      hakenXGlideShaping: 100,
      hakenRasterFilterMode: "filter",
      hakenRasterFilter: "0,4,7",
      hakenShapeXGlideToRaster: true,
    };

    expect(applyContinuumRasterPitchShape(1, inputRuntime, 12)).toBeLessThan(0.001);
    expect(applyContinuumRasterPitchShape(3, inputRuntime, 12)).toBeGreaterThan(3.999);
    expect(applyContinuumRasterPitchShape(4, inputRuntime, 12)).toBe(4);
  });

  it("keeps the ordinary every-degree shaping grid when Shape X Glide to Raster is disabled", () => {
    const inputRuntime = {
      hakenXGlideShaping: 100,
      hakenRasterFilterMode: "filter",
      hakenRasterFilter: "0,4,7",
      hakenShapeXGlideToRaster: false,
    };

    expect(applyContinuumRasterPitchShape(1.25, inputRuntime, 12)).toBe(
      applyContinuumPitchShape(1.25, inputRuntime),
    );
  });

  it("reports active degrees only when the sounding set changes", async () => {
    const keys = createKeys({}, {}, {
      makeHex: vi.fn((coords, cents) => ({
        coords, cents, release: false, noteOn: vi.fn(),
        noteOff: vi.fn(function noteOff() { this.release = true; }),
        retune: vi.fn(function retune(newCents) { this.cents = newCents; }),
      })),
    });
    const reports = [];
    const unsubscribe = keys.subscribeActiveDegrees((degrees) => reports.push(degrees));
    expect(reports).toEqual([[]]);

    keys.midinoteOn(makeMidiEvent(60));
    await Promise.resolve();
    expect(reports).toHaveLength(2);
    const [degree] = reports[1];
    expect(Number.isFinite(degree)).toBe(true);

    // Retuning the sounding degree keeps the set: no report.
    keys.updateScaleDegree(degree, (keys.tuning.scale[degree] ?? 0) + 15);
    await Promise.resolve();
    expect(reports).toHaveLength(2);

    keys.midinoteOff(makeMidiEvent(60));
    await Promise.resolve();
    expect(reports.at(-1)).toEqual([]);
    unsubscribe();
  });

  it("still resizes on visualViewport width changes while a text input is focused", () => {
    let settleFrame = null;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback) => {
        settleFrame = callback;
        return 17;
      }),
    );
    vi.stubGlobal("visualViewport", {
      width: 800,
      height: 600,
      offsetLeft: 0,
      offsetTop: 0,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();

    const keys = createKeys();
    const resizeSpy = vi.spyOn(keys, "resizeHandler");
    resizeSpy.mockClear();

    globalThis.visualViewport.width = 720;
    keys.visualViewportResizeHandler();

    expect(resizeSpy).toHaveBeenCalledTimes(1);
    settleFrame();
    expect(resizeSpy).toHaveBeenCalledTimes(2);
    input.remove();
  });

  it("repairs the DPR backing store even when the viewport dimensions are unchanged", () => {
    vi.stubGlobal("visualViewport", {
      width: 800,
      height: 600,
      offsetLeft: 0,
      offsetTop: 0,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("devicePixelRatio", 2);

    const keys = createKeys();
    expect(keys.state.canvas.width).toBe(1600);
    expect(keys.state.canvas.height).toBe(1200);

    keys.state.canvas.width = 1;
    keys.state.canvas.height = 1;
    keys.resizeHandler();

    expect(keys.state.canvas.width).toBe(1600);
    expect(keys.state.canvas.height).toBe(1200);
  });

  it("coalesces same-frame browser zoom resize signals into one immediate repaint", () => {
    let settleFrame = null;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback) => {
        settleFrame = callback;
        return 17;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const keys = createKeys();
    const resizeSpy = vi.spyOn(keys, "resizeHandler");
    keys.windowResizeHandler();
    keys.visualViewportResizeHandler();

    expect(resizeSpy).toHaveBeenCalledTimes(2);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    settleFrame();
    expect(resizeSpy).toHaveBeenCalledTimes(3);
  });

  it("ignores height-only visualViewport changes while a text input is focused", () => {
    vi.stubGlobal("visualViewport", {
      width: 800,
      height: 600,
      offsetLeft: 0,
      offsetTop: 0,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();

    const keys = createKeys();
    const resizeSpy = vi.spyOn(keys, "resizeHandler");
    resizeSpy.mockClear();

    globalThis.visualViewport.height = 520;
    keys.visualViewportResizeHandler();

    expect(resizeSpy).not.toHaveBeenCalled();
    input.remove();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    drawGridSpy.mockRestore();
  });

  it("maps generic keyboard input through step arithmetic", () => {
    const keys = createKeys({}, { layoutMode: "sequential" });
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 100,
      noteOff: vi.fn(),
    }));
    const hexOff = vi.fn();
    keys.hexOn = hexOn;
    keys.hexOff = hexOff;

    keys.midinoteOn(makeMidiEvent(61));

    expect(hexOn).toHaveBeenCalledTimes(1);
    expect(hexOn.mock.calls[0][0]).toEqual(new Point(1, 0));

    keys.midinoteOff(makeMidiEvent(61));

    expect(hexOff).toHaveBeenCalledWith(new Point(1, 0));
  });

  it("keeps calling the gesture audio callback on repeated touches", () => {
    const onFirstInteraction = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings(),
      {},
      null,
      null,
      null,
      null,
      null,
      onFirstInteraction,
      null,
      null,
    );

    keys.handleTouch({
      preventDefault: vi.fn(),
      targetTouches: [],
    });
    keys.handleTouch({
      preventDefault: vi.fn(),
      targetTouches: [],
    });

    expect(onFirstInteraction).toHaveBeenCalledTimes(2);
  });

  it("releases an existing MIDI voice before replacing it on same-note retrigger", () => {
    const keys = createKeys({}, { layoutMode: "sequential" });
    const firstHex = {
      coords: new Point(1, 0),
      cents: 100,
      _baseCents: 100,
      release: false,
      noteOff: vi.fn(function () {
        this.release = true;
      }),
      retune: vi.fn(),
    };
    const secondHex = {
      coords: new Point(1, 0),
      cents: 100,
      _baseCents: 100,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(),
    };
    const hexOn = vi.fn().mockReturnValueOnce(firstHex).mockReturnValueOnce(secondHex);
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();

    keys.midinoteOn(makeMidiEvent(61));
    keys.midinoteOn(makeMidiEvent(61));

    expect(firstHex.noteOff).toHaveBeenCalledWith(0);
    expect(keys.state.activeMidi.get(61)).toBe(secondHex);
  });

  it("toggles modulation armed state via Backquote and reports it", () => {
    const onModulationArmChange = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings(),
      {},
      true,
      null,
      onModulationArmChange,
      null,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "64/63",
        wheelSemitones: 2,
        bendRange: "64/63",
      },
      null,
      null,
    );

    keys.recencyStack.push({
      coords: new Point(2, 0),
      pressed_interval: 2,
    });
    const preventDefault = vi.fn();
    keys.onKeyDown({
      code: "Backquote",
      repeat: false,
      shiftKey: false,
      preventDefault,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });
    keys.onKeyDown({
      code: "Backquote",
      repeat: false,
      shiftKey: false,
      preventDefault,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });

    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(onModulationArmChange).toHaveBeenNthCalledWith(1, true);
    expect(onModulationArmChange).toHaveBeenNthCalledWith(2, false);
  });

  it.each(["Backspace", "Delete"])("treats %s as Panic, but not with Cmd, Ctrl or Alt", code => {
    const keys = createKeys();
    const panic = vi.spyOn(keys, "panic");
    const preventDefault = vi.fn();
    const press = extra => keys.onKeyDown({ code, key: code, repeat: false, shiftKey: false, metaKey: false,
      ctrlKey: false, altKey: false, preventDefault, ...extra });

    for (const modifier of ["metaKey", "ctrlKey", "altKey"]) press({ [modifier]: true });
    press({ repeat: true });
    if (code === "Delete") press({ shiftKey: true });
    expect(panic).not.toHaveBeenCalled();
    press({});
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(panic).toHaveBeenCalledTimes(1);

    // With the switch off, Delete and Shift+Backspace stay PANIC; plain Backspace does not.
    keys.keyboardPlays = false;
    press({});
    expect(panic).toHaveBeenCalledTimes(code === "Delete" ? 2 : 1);
    if (code === "Backspace") {
      press({ shiftKey: true });
      expect(panic).toHaveBeenCalledTimes(2);
    }
    const field = document.createElement("input");
    document.body.append(field);
    try {
      press({ target: field });
      press({ target: field, shiftKey: true });
      expect(panic).toHaveBeenCalledTimes(2);
    } finally { field.remove(); }
  });

  it("toggles sustain on Shift+Space, decided by the press, and leaves F8 to the keyboard switch", () => {
    const keys = createKeys();
    const latchToggle = vi.spyOn(keys, "latchToggle");
    const preventDefault = vi.fn();
    const key = (code, shiftKey, extra = {}) => ({ code, key: code, repeat: false, shiftKey, metaKey: false, ctrlKey: false, altKey: false, preventDefault, ...extra });

    keys.onKeyDown(key("Escape", true));
    expect(latchToggle).not.toHaveBeenCalled();
    keys.onKeyDown(key("Space", true));
    expect(latchToggle).toHaveBeenCalledTimes(1);
    expect(keys.state.latch).toBe(true);
    expect(keys.state.sustainKeyHeld).toBe(true);
    // Releasing Shift first: the repeats and the release leave the latch on.
    keys.onKeyDown(key("Space", false, { repeat: true }));
    keys.onKeyUp(key("Space", false));
    expect(keys.state.sustainKeyHeld).toBe(false);
    expect(keys.state.spaceSustainHeld).toBe(false);
    expect(keys.state.latch).toBe(true);
    expect(latchToggle).toHaveBeenCalledTimes(1);
    keys.onKeyDown(key("Space", true));
    keys.onKeyUp(key("Space", true));
    expect(keys.state.latch).toBe(false);

    keys.onKeyDown(key("F8", false));
    expect(latchToggle).toHaveBeenCalledTimes(2);

    // The latch stays available with the switch off, except in a text field.
    keys.keyboardPlays = false;
    keys.onKeyDown(key("Space", true));
    expect(latchToggle).toHaveBeenCalledTimes(3);
    keys.onKeyUp(key("Space", true));
    const field = document.createElement("input");
    document.body.append(field);
    try {
      keys.onKeyDown(key("Space", true, { target: field }));
      expect(latchToggle).toHaveBeenCalledTimes(3);
    } finally { field.remove(); }
  });

  it.each(["keyboard", "shift-keyboard", "canvas"])(
    "keeps Shift-latched notes releasable by %s after the on-screen sustain is toggled",
    (releaseSource) => {
      const keys = createKeys();
      keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
      const noteOff = vi.fn();
      const hex = { coords: new Point(0, 0), cents: 0, noteOff };
      keys.hexOn = vi.fn(() => hex);
      keys.drawHex = vi.fn();
      keys.hexOff = vi.fn();
      const event = { code: "KeyH", shiftKey: true, preventDefault: vi.fn() };
      keys.onKeyDown(event);
      keys.onKeyUp(event);

      // The on-screen button uses latchToggle. Repeated pedal cycles must not
      // discard the per-note latch or turn it into an unreachable held voice.
      for (let cycle = 0; cycle < 2; cycle++) {
        keys.latchToggle();
        keys.latchToggle();
        expect(noteOff).not.toHaveBeenCalled();
        expect(keys.state.sustainedNotes).toEqual([[hex, 0]]);
        expect(keys.state.sustainedCoords.has("0,0")).toBe(true);
      }

      if (releaseSource === "canvas") {
        keys.getPointerPosition = () => new Point(0, 0);
        keys.getHexCoordsAt = () => hex.coords;
        keys.mouseActive({});
      } else {
        keys.onKeyDown({ ...event, shiftKey: releaseSource === "shift-keyboard" });
        keys.onKeyUp(event);
      }
      expect(noteOff).toHaveBeenCalledExactlyOnceWith(0);
      expect(keys.state.sustainedNotes).toEqual([]);
      expect(keys.state.sustainedCoords.size).toBe(0);
      expect(keys.state.activeKeyboard.size).toBe(0);
      expect(keys.state.shiftSustainedKeys.size).toBe(0);
      expect(keys.state.pressedKeys.size).toBe(0);
      expect(keys.state.activeMouse).toBeNull();
    },
  );

  it.each([false, true])(
    "releases pedal-held MIDI notes while preserving a Shift latch (pedal first: %s)",
    (pedalFirst) => {
      const keys = createKeys();
      keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
      keys.hexOn = vi.fn((coords) => ({ coords, cents: 0, noteOff: vi.fn() }));
      keys.drawHex = vi.fn();
      keys.hexOff = vi.fn();
      const event = { code: "KeyH", shiftKey: true, preventDefault: vi.fn() };
      if (pedalFirst) keys.latchToggle();
      keys.onKeyDown(event);
      const shiftHex = keys.state.activeKeyboard.get("KeyH");
      if (!pedalFirst) keys.latchToggle();

      keys.midinoteOn(makeMidiEvent(61));
      const midiHex = keys.state.activeMidi.get(61);
      keys.midinoteOff(makeMidiEvent(61, 1, 96, 55));
      // Pedal-up while the Shift-latched keyboard key is still physically down.
      keys.latchToggle();
      keys.onKeyUp(event);

      expect(midiHex.noteOff).toHaveBeenCalledExactlyOnceWith(55);
      expect(shiftHex.noteOff).not.toHaveBeenCalled();
      expect(keys.state.sustainedNotes).toEqual([[shiftHex, 0]]);
      expect(keys.state.latch).toBe(false);
      expect(keys.state.sustain).toBe(false);
      keys.onKeyDown({ ...event, shiftKey: false });
      keys.onKeyUp(event);
      expect(shiftHex.noteOff).toHaveBeenCalledExactlyOnceWith(0);
      expect(keys.state.sustainedNotes).toEqual([]);
      expect(keys.state.activeKeyboard.size).toBe(0);
    },
  );

  it.each([false, true])(
    "Space sustains while pressed, lights SUSTAIN only for the latch, and releases MIDI and Shift latches (global latch: %s)",
    (globalLatch) => {
      const keys = createKeys();
      keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
      keys.hexOn = vi.fn((coords) => ({ coords, cents: 0, noteOff: vi.fn() }));
      keys.drawHex = vi.fn();
      keys.hexOff = vi.fn();
      keys.onLatchChange = vi.fn();
      const noteEvent = { code: "KeyH", shiftKey: true, preventDefault: vi.fn() };
      keys.onKeyDown(noteEvent);
      keys.onKeyUp(noteEvent);
      const shiftHex = keys.state.activeKeyboard.get("KeyH");
      if (globalLatch) keys.latchToggle();
      keys.midinoteOn(makeMidiEvent(61));
      const midiHex = keys.state.activeMidi.get(61);

      const space = { code: "Space", preventDefault: vi.fn() };
      keys.onKeyDown(space);
      keys.onKeyDown({ ...space, repeat: true });
      expect(space.preventDefault).toHaveBeenCalledTimes(2);
      expect(keys.state.spaceSustainHeld).toBe(true);
      expect(keys.state.sustain).toBe(true);
      expect(keys.onLatchChange).toHaveBeenLastCalledWith(globalLatch);
      keys.midinoteOff(makeMidiEvent(61, 1, 96, 55));
      // MIDI pedal-up cannot cancel a still-depressed computer pedal.
      keys.sustainOff();
      expect(keys.state.sustain).toBe(true);
      expect(shiftHex.noteOff).not.toHaveBeenCalled();
      expect(midiHex.noteOff).not.toHaveBeenCalled();

      // A focus/modifier change must not swallow the matching pedal-up.
      keys.onKeyUp({ ...space, metaKey: true });
      expect(shiftHex.noteOff).toHaveBeenCalledExactlyOnceWith(0);
      expect(midiHex.noteOff).toHaveBeenCalledExactlyOnceWith(55);
      expect(keys.state.sustain).toBe(false);
      expect(keys.state.latch).toBe(false);
      expect(keys.state.spaceSustainHeld).toBe(false);
      expect(keys.onLatchChange).toHaveBeenLastCalledWith(false);
      expect(keys.state.sustainedNotes).toEqual([]);
      expect(keys.state.sustainedCoords.size).toBe(0);
      expect(keys.state.shiftSustainedKeys.size).toBe(0);
      expect(keys.state.activeKeyboard.size).toBe(0);
    },
  );

  it("Space-up clears a physically held key's Shift latch and lets its normal key-up release it", () => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
    const hex = { coords: new Point(0, 0), cents: 0, noteOff: vi.fn() };
    keys.hexOn = vi.fn(() => hex);
    keys.drawHex = vi.fn();
    keys.hexOff = vi.fn();
    const space = { code: "Space", preventDefault: vi.fn() };
    const note = { code: "KeyH", shiftKey: true, preventDefault: vi.fn() };
    keys.onKeyDown(space);
    keys.onKeyDown(note);
    keys.onKeyUp(space);
    expect(hex.noteOff).not.toHaveBeenCalled();
    expect(keys.state.shiftSustainedKeys.size).toBe(0);
    expect(keys.state.sustainedNotes).toEqual([]);
    expect(keys.state.activeKeyboard.get("KeyH")).toBe(hex);
    keys.onKeyUp(note);
    expect(hex.noteOff).toHaveBeenCalledExactlyOnceWith(0);
    expect(keys.state.activeKeyboard.size).toBe(0);
  });

  it("releases Space sustain and its indicator when browser input is interrupted", () => {
    const keys = createKeys();
    keys.onLatchChange = vi.fn();
    keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
    keys.releaseActiveBrowserNotes();
    expect(keys.state.spaceSustainHeld).toBe(false);
    expect(keys.state.sustain).toBe(false);
    expect(keys.onLatchChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps a released mouse note sustained until Space is lifted", () => {
    const keys = createKeys();
    const hex = { coords: new Point(0, 0), cents: 0, noteOff: vi.fn() };
    keys.drawHex = vi.fn();
    keys.hexOff = vi.fn();
    const space = { code: "Space", preventDefault: vi.fn() };
    keys.onKeyDown(space);
    keys.state.activeMouse = hex;
    keys.state.isMouseDown = true;
    keys.mouseUp({});
    expect(keys.state.sustain).toBe(true);
    expect(hex.noteOff).not.toHaveBeenCalled();
    keys.onKeyUp(space);
    expect(hex.noteOff).toHaveBeenCalledExactlyOnceWith(0);
    expect(keys.state.sustainedNotes).toEqual([]);
  });

  it("leaves text fields and modified Space shortcuts alone", () => {
    const keys = createKeys();
    const field = document.createElement("input");
    document.body.append(field);
    try {
      const space = { code: "Space", preventDefault: vi.fn() };
      keys.onKeyDown({ ...space, target: field });
      keys.onKeyUp({ code: "Space", target: field });
      keys.onKeyDown({ ...space, metaKey: true });
      keys.onKeyDown({ ...space, ctrlKey: true });
      keys.onKeyDown({ ...space, altKey: true });
      expect(keys.state.spaceSustainHeld).toBe(false);
      expect(keys.state.sustain).toBe(false);
      expect(space.preventDefault).not.toHaveBeenCalled();
    } finally { field.remove(); }
  });

  it("plays Space without a canvas click, leaves it alone when the switch is off, and releases the pedal on demand", () => {
    const keys = createKeys();
    keys.onLatchChange = vi.fn();
    const space = { code: "Space", preventDefault: vi.fn() };
    keys.keyboardPlays = false;
    keys.onKeyDown(space);
    expect(keys.state.spaceSustainHeld).toBe(false);
    expect(space.preventDefault).not.toHaveBeenCalled();
    keys.onKeyUp(space);

    keys.keyboardPlays = true;
    keys.onKeyDown(space);
    expect(keys.state.spaceSustainHeld).toBe(true);
    expect(keys.state.sustain).toBe(true);
    // Keyboard's switch effect does this when the switch turns off.
    keys.releaseAllKeyboardNotes();
    expect(keys.state.spaceSustainHeld).toBe(false);
    expect(keys.state.sustain).toBe(false);
    expect(keys.onLatchChange).toHaveBeenLastCalledWith(false);
    keys.onKeyUp(space);
    expect(keys.state.sustain).toBe(false);
  });

  it.each(["checkbox", "range", "select", "button", "slider"].flatMap(kind =>
    ["pointer", "keyboard"].map(origin => ({ kind, origin }))))("with a $kind focused by $origin: notes play, and the control keeps only its own keys", ({ kind, origin }) => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
    keys.onCanvasCommand = vi.fn();
    const control = document.createElement(["checkbox", "range"].includes(kind) ? "input" : kind === "slider" ? "div" : kind);
    if (control.tagName === "INPUT") control.type = kind;
    if (kind === "slider") { control.setAttribute("role", "slider"); control.tabIndex = 0; }
    document.body.append(control);
    const hex = { coords: new Point(0, 0), cents: 0, noteOff: vi.fn() };
    keys.hexOn = vi.fn(() => hex);
    keys.hexOff = vi.fn();
    keys.drawHex = vi.fn();
    const press = code => {
      const event = new KeyboardEvent("keydown", { code, cancelable: true, bubbles: true });
      control.dispatchEvent(event);
      return event.defaultPrevented;
    };
    try {
      document.dispatchEvent(origin === "pointer" ? new MouseEvent("mousedown") : new KeyboardEvent("keydown", { code: "Tab" }));
      control.focus();
      expect(press("KeyH")).toBe(true);
      expect(keys.hexOn).toHaveBeenCalledOnce();
      control.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyH", bubbles: true }));
      expect(hex.noteOff).toHaveBeenCalledOnce();
      const fader = ["range", "slider"].includes(kind);
      const keeps = origin === "keyboard" && !fader;
      expect(press("Tab")).toBe(false);
      for (const code of ["ArrowRight", "Home", "End"]) {
        if (fader || keeps) expect(press(code)).toBe(false);
      }
      expect(keys.onCanvasCommand).not.toHaveBeenCalled();
      if (!fader && !keeps) {
        expect(press("ArrowUp")).toBe(true);
        expect(keys.onCanvasCommand).toHaveBeenCalledWith("transport:step-back");
      }
      // Enter with no notes sounding: a clicked control does not receive it.
      expect(press("Enter")).toBe(!keeps);
      expect(press("Space")).toBe(!keeps);
      expect(keys.state.spaceSustainHeld).toBe(!keeps);
      keys.onKeyUp(new KeyboardEvent("keyup", { code: "Space", cancelable: true }));
      expect(keys.state.spaceSustainHeld).toBe(false);
      // Esc gives up the control's focus.
      expect(press("Escape")).toBe(true);
      expect(document.activeElement).not.toBe(control);
    } finally { control.remove(); }
  });

  it.each(["text", "number", "textarea", "contenteditable"])("types in a %s field and keeps latched notes sounding", kind => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0), KeyJ: new Point(1, 0) };
    const field = document.createElement(kind === "contenteditable" ? "div" : kind === "textarea" ? "textarea" : "input");
    if (field.tagName === "INPUT") field.type = kind;
    if (kind === "contenteditable") Object.defineProperty(field, "isContentEditable", { value: true });
    document.body.append(field);
    const hex = { coords: new Point(0, 0), cents: 0, noteOff: vi.fn() };
    keys.hexOn = vi.fn(() => hex);
    keys.hexOff = vi.fn();
    keys.drawHex = vi.fn();
    try {
      keys.onKeyDown({ code: "KeyH", shiftKey: true, preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      expect(keys.state.sustainedNotes).toHaveLength(1);
      const typed = { code: "KeyJ", target: field, preventDefault: vi.fn() };
      keys.onKeyDown(typed);
      expect(typed.preventDefault).not.toHaveBeenCalled();
      expect(keys.hexOn).toHaveBeenCalledOnce();
      expect(keys.state.sustainedNotes).toHaveLength(1);
      expect(hex.noteOff).not.toHaveBeenCalled();
    } finally { field.remove(); }
  });

  it("keeps Enter with typing after a field commits and gives up focus", () => {
    const keys = createKeys();
    keys.onTakeSnapshot = vi.fn();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
    keys.hexOn = vi.fn(coords => ({ coords, cents: 0, noteOff: vi.fn() }));
    keys.drawHex = vi.fn();
    keys.hexOff = vi.fn();
    const field = document.createElement("input");
    document.body.append(field);
    try {
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      // The field commits on Enter and blurs in its own handler; the event still names it.
      const enter = { code: "Enter", shiftKey: false, target: field, preventDefault: vi.fn() };
      keys.onKeyDown(enter);
      keys.onKeyDown({ ...enter, target: document.body, repeat: true });
      expect(keys.onTakeSnapshot).not.toHaveBeenCalled();
      keys.onKeyUp({ code: "Enter", target: document.body });
      keys.onKeyDown({ ...enter, target: document.body });
      expect(keys.onTakeSnapshot).toHaveBeenCalledOnce();
    } finally { field.remove(); }
  });

  it("releases the original hex while the menu owns focus and consumes key-up", () => {
    const keys = createKeys();
    keys.hexOn = vi.fn(coords => ({ coords, cents: 0, noteOff: vi.fn() }));
    keys.hexOff = vi.fn();
    keys.settings.keyCodeToCoords = { KeyA: new Point(1, 0) };
    const menu = document.createElement("select");
    menu.addEventListener("keyup", e => e.stopPropagation());
    document.body.append(menu);
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA", cancelable: true }));
      const hex = keys.state.activeKeyboard.get("KeyA");
      menu.focus();
      menu.dispatchEvent(new Event("change", { bubbles: true }));
      expect(hex.noteOff).not.toHaveBeenCalled();
      keys.settings.centerHexOffset = new Point(2, 0);
      menu.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA", bubbles: true }));
      expect(hex.noteOff).toHaveBeenCalledOnce();
      expect(keys.hexOff).toHaveBeenCalledWith(hex.coords);
      expect(keys.state.activeKeyboard.size).toBe(0);
      expect(keys.state.pressedKeys.size).toBe(0);
      expect(document.activeElement).toBe(menu);
    } finally { menu.remove(); }
  });

  it("releases a note key held while focus moves into a field", () => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
    const hex = { coords: new Point(0, 0), cents: 0, noteOff: vi.fn() };
    keys.hexOn = vi.fn(() => hex);
    keys.hexOff = vi.fn();
    keys.drawHex = vi.fn();
    const field = document.createElement("input");
    document.body.append(field);
    try {
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      keys.onKeyDown({ code: "KeyH", repeat: true, target: field, preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH", target: field });
      expect(hex.noteOff).toHaveBeenCalledOnce();
      expect(keys.state.activeKeyboard.size).toBe(0);
    } finally { field.remove(); }
  });

  it("forgets a typing key whose release was lost", () => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
    keys.hexOn = vi.fn(coords => ({ coords, cents: 0, noteOff: vi.fn() }));
    keys.drawHex = vi.fn();
    const field = document.createElement("input");
    document.body.append(field);
    try {
      keys.onKeyDown({ code: "KeyH", target: field, preventDefault: vi.fn() });
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      expect(keys.hexOn).toHaveBeenCalledOnce();
    } finally { field.remove(); }
  });

  it("releases notes held by keys when a menu is pressed, keeps Shift latches, and ignores those keys until pressed afresh", () => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0), KeyJ: new Point(1, 0) };
    const made = [];
    keys.hexOn = vi.fn(coords => { const hex = { coords, cents: 0, noteOff: vi.fn() }; made.push(hex); return hex; });
    keys.hexOff = vi.fn();
    keys.drawHex = vi.fn();
    const canvas = document.createElement("canvas");
    const menu = document.createElement("select");
    document.body.append(canvas, menu);
    keys.state.canvas = canvas;
    const unbind = KeysBrowserInput.bindCanvasFocus(keys);
    try {
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      keys.onKeyDown({ code: "KeyJ", shiftKey: true, preventDefault: vi.fn() });
      keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
      const [held, latched] = made;
      menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(held.noteOff).toHaveBeenCalledOnce();
      expect(keys.state.spaceSustainHeld).toBe(false);
      expect(keys.state.pressedKeys.size).toBe(0);
      // The pedal release follows the pedal's own rule and frees the Shift latch too.
      expect(latched.noteOff).toHaveBeenCalledOnce();

      // Late repeats and releases from the menu's time are ignored.
      keys.onKeyDown({ code: "KeyH", repeat: true, preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      keys.onKeyUp({ code: "Space", preventDefault: vi.fn() });
      expect(keys.hexOn).toHaveBeenCalledTimes(2);
      // A fresh press plays again.
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      expect(keys.hexOn).toHaveBeenCalledTimes(3);
    } finally { unbind(); canvas.remove(); menu.remove(); }
  });

  it("releases notes held by keys when the window loses focus, keeping Shift latches", () => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0), KeyJ: new Point(1, 0) };
    const made = [];
    keys.hexOn = vi.fn(coords => { const hex = { coords, cents: 0, noteOff: vi.fn() }; made.push(hex); return hex; });
    keys.hexOff = vi.fn();
    keys.drawHex = vi.fn();
    const unbind = KeysBrowserInput.bindCanvasFocus(keys);
    try {
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      keys.onKeyDown({ code: "KeyJ", shiftKey: true, preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyJ" });
      const [held, latched] = made;
      window.dispatchEvent(new Event("blur"));
      expect(held.noteOff).toHaveBeenCalledOnce();
      expect(latched.noteOff).not.toHaveBeenCalled();
      expect(keys.state.pressedKeys.size).toBe(0);
      keys.onKeyUp({ code: "KeyH" });
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      expect(keys.hexOn).toHaveBeenCalledTimes(3);
    } finally { unbind(); }
  });

  it("keeps a Shift latch when a menu is pressed without the pedal", () => {
    const keys = createKeys();
    keys.settings.keyCodeToCoords = { KeyJ: new Point(1, 0) };
    const latched = { coords: new Point(1, 0), cents: 0, noteOff: vi.fn() };
    keys.hexOn = vi.fn(() => latched);
    keys.hexOff = vi.fn();
    keys.drawHex = vi.fn();
    const menu = document.createElement("select");
    document.body.append(menu);
    const unbind = KeysBrowserInput.bindCanvasFocus(keys);
    try {
      keys.onKeyDown({ code: "KeyJ", shiftKey: true, preventDefault: vi.fn() });
      menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(latched.noteOff).not.toHaveBeenCalled();
      expect(keys.state.sustainedNotes).toHaveLength(1);
      keys.onKeyUp({ code: "KeyJ" });
      keys.onKeyDown({ code: "KeyJ", preventDefault: vi.fn() });
      expect(latched.noteOff).toHaveBeenCalledOnce();
    } finally { unbind(); menu.remove(); }
  });

  describe("computer-keyboard voice ownership", () => {
    const setup = (codes = { KeyH: new Point(0, 0) }) => {
      const keys = createKeys();
      keys.settings.keyCodeToCoords = codes;
      const made = [];
      keys.hexOn = vi.fn(coords => { const hex = { coords, cents: 0, noteOff: vi.fn() }; made.push(hex); return hex; });
      keys.hexOff = vi.fn();
      keys.drawHex = vi.fn();
      return { keys, made };
    };
    const expectNoKeyboardOwnership = keys => {
      expect(keys.state.activeKeyboard.size).toBe(0);
      expect(keys.state.shiftSustainedKeys.size).toBe(0);
      expect(keys.state.pressedKeys.size).toBe(0);
      expect(keys.state.sustainedNotes).toHaveLength(0);
      expect(keys.state.sustainedCoords.size).toBe(0);
    };

    it("keeps a physically held Shift latch whole when the keyboard is switched off", () => {
      const { keys, made } = setup();
      keys.onKeyDown({ code: "KeyH", shiftKey: true, preventDefault: vi.fn() });
      keys.keyboardPlays = false;
      keys.releaseAllKeyboardNotes();
      const [latched] = made;
      expect(latched.noteOff).not.toHaveBeenCalled();
      expect(keys.state.sustainedNotes).toHaveLength(1);
      expect(keys.state.activeKeyboard.get("KeyH")).toBe(latched);
      expect(keys.state.shiftSustainedKeys.has("KeyH")).toBe(true);
      keys.onKeyUp({ code: "KeyH" });
      keys.keyboardPlays = true;
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      expect(latched.noteOff).toHaveBeenCalledOnce();
      expectNoKeyboardOwnership(keys);
    });

    it("ends a Shift latch on its own voice when a pedal voice sounds at the same hex", () => {
      const { keys, made } = setup();
      keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      keys.onKeyDown({ code: "KeyH", shiftKey: true, preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      const [pedalled, latched] = made;
      expect(keys.state.sustainedNotes.map(([hex]) => hex)).toEqual([pedalled, latched]);
      const pedalledOffs = pedalled.noteOff.mock.calls.length;
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      expect(latched.noteOff).toHaveBeenCalledOnce();
      expect(pedalled.noteOff).toHaveBeenCalledTimes(pedalledOffs);
      expect(keys.state.sustainedNotes.map(([hex]) => hex)).toEqual([pedalled]);
      expect(keys.state.sustainedCoords.has("0,0")).toBe(true);
    });

    it("ends a Shift latch on its own voice and hex after the centre moves", () => {
      const { keys, made } = setup();
      keys.onKeyDown({ code: "KeyH", shiftKey: true, preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      keys.settings.centerHexOffset = new Point(1, 0);
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      const [latched] = made;
      expect(latched.noteOff).toHaveBeenCalledOnce();
      expect(keys.hexOff).toHaveBeenCalledWith(latched.coords);
      expect(keys.hexOff).not.toHaveBeenCalledWith(new Point(1, 0));
      expectNoKeyboardOwnership(keys);
    });

    it("repaints the sounding hex, not the key's new position, when a menu is pressed", () => {
      const { keys, made } = setup();
      const menu = document.createElement("select");
      document.body.append(menu);
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
        keys.settings.centerHexOffset = new Point(1, 0);
        menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        expect(made[0].noteOff).toHaveBeenCalledOnce();
        expect(keys.hexOff).toHaveBeenCalledWith(made[0].coords);
        expect(keys.hexOff).not.toHaveBeenCalledWith(new Point(1, 0));
      } finally { unbind(); menu.remove(); }
    });

    it.each([
      ["right-click", { button: 2 }],
      ["Ctrl-click", { ctrlKey: true }],
      ["Option-click", { altKey: true }],
    ])("leaves held notes alone on a menu %s, which opens the binding dialog", (_name, init) => {
      const { keys, made } = setup();
      const menu = document.createElement("select");
      document.body.append(menu);
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
        menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, ...init }));
        expect(made[0].noteOff).not.toHaveBeenCalled();
        expect(keys.state.pressedKeys.has("KeyH")).toBe(true);
      } finally { unbind(); menu.remove(); }
    });

    it("releases held notes when a menu reached with Tab is opened from the keyboard", () => {
      const { keys, made } = setup();
      const menu = document.createElement("select");
      document.body.append(menu);
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Tab" }));
        menu.focus();
        keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
        const open = { code: "Space", target: menu, preventDefault: vi.fn() };
        keys.onKeyDown(open);
        expect(open.preventDefault).not.toHaveBeenCalled();
        expect(made[0].noteOff).toHaveBeenCalledOnce();
        keys.onKeyUp({ code: "KeyH" });
        expect(made[0].noteOff).toHaveBeenCalledOnce();
      } finally { unbind(); menu.remove(); }
    });

    it("records a click on a control that already had keyboard focus", () => {
      const { keys } = setup();
      const menu = document.createElement("select");
      document.body.append(menu);
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Tab" }));
        menu.focus();
        menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 }));
        const arrow = { code: "ArrowUp", target: menu, preventDefault: vi.fn() };
        keys.onCanvasCommand = vi.fn();
        keys.onKeyDown(arrow);
        expect(keys.onCanvasCommand).toHaveBeenCalledWith("transport:step-back");
      } finally { unbind(); menu.remove(); }
    });

    it("releases a mouse-held note when the window loses focus", () => {
      const { keys } = setup();
      const canvas = document.createElement("canvas");
      keys.state.canvas = canvas;
      const hex = { coords: new Point(0, 0), cents: 0, noteOff: vi.fn() };
      keys.state.activeMouse = hex;
      keys.state.isMouseDown = true;
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        window.dispatchEvent(new Event("blur"));
        expect(hex.noteOff).toHaveBeenCalledOnce();
        expect(keys.state.activeMouse).toBe(null);
        expect(keys.state.isMouseDown).toBe(false);
        expect(keys.hexOff).toHaveBeenCalledWith(hex.coords);
      } finally { unbind(); }
    });

    it("sends one note-off to a Shift-latched voice on PANIC", () => {
      const { keys, made } = setup();
      keys.onKeyDown({ code: "KeyH", shiftKey: true, preventDefault: vi.fn() });
      keys.panic();
      expect(made[0].noteOff).toHaveBeenCalledOnce();
      expectNoKeyboardOwnership(keys);
    });

    it.each([false, true])("owns no voice when a modulation gesture suppresses the attack (Shift %s), so PANIC and a rebuild complete", shiftKey => {
      for (const end of ["panic", "deconstruct"]) {
        const { keys } = setup();
        keys.hexOn = vi.fn(() => null);
        keys.synth = { allSoundOff: vi.fn() };
        keys.onKeyDown({ code: "KeyH", shiftKey, preventDefault: vi.fn() });
        keys.onKeyUp({ code: "KeyH" });
        expectNoKeyboardOwnership(keys);
        expect(() => keys[end]()).not.toThrow();
        if (end === "panic") expect(keys.synth.allSoundOff).toHaveBeenCalledOnce();
      }
    });

    it.each(["mouse", "touch"])("ends the Shift latch under a pedal voice when its hex is played by %s", input => {
      const { keys, made } = setup();
      keys.onKeyDown({ code: "Space", preventDefault: vi.fn() });
      keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      keys.onKeyDown({ code: "KeyH", shiftKey: true, preventDefault: vi.fn() });
      keys.onKeyUp({ code: "KeyH" });
      const [pedalled, latched] = made;
      const pedalledOffs = pedalled.noteOff.mock.calls.length;
      if (input === "mouse") {
        keys.usesPointerTouchInput = false;
        keys.state.canvas = document.createElement("canvas");
        keys.getPointerPosition = () => new Point(0, 0);
        keys.getHexCoordsAt = () => new Point(0, 0);
        keys.mouseActive({});
      } else {
        keys._touchStartOnCoords(1, new Point(0, 0));
      }
      expect(latched.noteOff).toHaveBeenCalledOnce();
      expect(pedalled.noteOff).toHaveBeenCalledTimes(pedalledOffs);
      expect(keys.hexOn).toHaveBeenCalledTimes(2);
      expect(keys.state.shiftSustainedKeys.size).toBe(0);
      expect(keys.state.sustainedNotes.map(([hex]) => hex)).toEqual([pedalled]);
    });

    it.each([
      ["F4", { code: "F4" }],
      ["Alt+↓", { code: "ArrowDown", altKey: true }],
    ])("releases held notes when a clicked menu is opened with %s", (_name, init) => {
      const { keys, made } = setup();
      const menu = document.createElement("select");
      document.body.append(menu);
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
        menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 }));
        menu.focus();
        const open = { ...init, target: menu, preventDefault: vi.fn() };
        keys.onKeyDown(open);
        expect(open.preventDefault).not.toHaveBeenCalled();
        expect(made[0].noteOff).toHaveBeenCalledOnce();
      } finally { unbind(); menu.remove(); }
    });

    it("plays Space as the pedal on a clicked menu, leaving held notes", () => {
      const { keys, made } = setup();
      const menu = document.createElement("select");
      document.body.append(menu);
      const unbind = KeysBrowserInput.bindCanvasFocus(keys);
      try {
        keys.onKeyDown({ code: "KeyH", preventDefault: vi.fn() });
        menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 }));
        menu.focus();
        keys.onKeyDown({ code: "Space", target: menu, preventDefault: vi.fn() });
        expect(made[0].noteOff).not.toHaveBeenCalled();
        expect(keys.state.spaceSustainHeld).toBe(true);
      } finally { unbind(); menu.remove(); }
    });

    it("sends one note-off to a Shift-latched voice when Keys is rebuilt", () => {
      const { keys, made } = setup();
      keys.onKeyDown({ code: "KeyH", shiftKey: true, preventDefault: vi.fn() });
      keys.deconstruct();
      expect(made[0].noteOff).toHaveBeenCalledOnce();
    });
  });

  it("takes focus from a control when the canvas is touched, so Space cannot press it", () => {
    const keys = createKeys();
    const canvas = document.createElement("canvas");
    const button = document.createElement("button");
    document.body.append(canvas, button);
    keys.state.canvas = canvas;
    const unbind = KeysBrowserInput.bindCanvasFocus(keys);
    try {
      button.focus();
      canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(document.activeElement).not.toBe(button);
      button.focus();
      keys.keyboardPlays = false;
      canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(document.activeElement).toBe(button);
    } finally { unbind(); canvas.remove(); button.remove(); }
  });

  it("consumes the original Space repeat and key-up after the pedal is released early", () => {
    const keys = createKeys();
    keys.onKeyDown(new KeyboardEvent("keydown", { code: "Space", cancelable: true }));
    keys.releaseAllKeyboardNotes();
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    try {
      const repeat = new KeyboardEvent("keydown", {
        code: "Space", repeat: true, cancelable: true,
      });
      keys.onKeyDown(repeat);
      expect(repeat.defaultPrevented).toBe(true);
      const up = new KeyboardEvent("keyup", { code: "Space", cancelable: true });
      keys.onKeyUp(up);
      expect(up.defaultPrevented).toBe(true);
      expect(keys.state.spaceSustainReleasePending).toBe(false);
      expect(keys.state.sustain).toBe(false);
    } finally {
      button.remove();
    }
  });

  it("lets a canvas click release a note latched with Shift on the computer keyboard", () => {
    const createdHexes = [];
    const synth = {
      makeHex: vi.fn((coords, cents) => {
        const hex = {
          coords,
          cents,
          release: false,
          noteOn: vi.fn(),
          noteOff: vi.fn(function noteOff() {
            this.release = true;
          }),
        };
        createdHexes.push(hex);
        return hex;
      }),
    };
    const keys = createKeys({}, {}, synth);
    keys.settings.keyCodeToCoords = { KeyH: new Point(0, 0) };
    const keyEvent = {
      code: "KeyH",
      key: "H",
      repeat: false,
      shiftKey: true,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      preventDefault: vi.fn(),
    };

    keys.onKeyDown(keyEvent);
    keys.onKeyUp(keyEvent);

    expect(keys.state.latch).toBe(false);
    expect(keys.state.sustainedNotes).toHaveLength(1);
    expect(keys.state.activeKeyboard.get("KeyH")).toBe(createdHexes[0]);

    const coords = createdHexes[0].coords;
    keys.getPointerPosition = vi.fn(() => new Point(0, 0));
    keys.getHexCoordsAt = vi.fn(() => coords);
    keys.mouseActive({});

    expect(synth.makeHex).toHaveBeenCalledOnce();
    expect(createdHexes[0].noteOff).toHaveBeenCalledOnce();
    expect(keys.state.sustainedNotes).toHaveLength(0);
    expect(keys.state.sustainedCoords.size).toBe(0);
    expect(keys.state.activeKeyboard.size).toBe(0);
    expect(keys.state.shiftSustainedKeys.size).toBe(0);
    expect(keys.state.activeMouse).toBeNull();
  });

  it("arms modulation with plain Backquote", () => {
    const onModulationArmChange = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings(),
      {},
      false,
      null,
      onModulationArmChange,
      null,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "64/63",
        wheelSemitones: 2,
        bendRange: "64/63",
      },
      null,
      null,
    );

    keys.recencyStack.push({
      coords: new Point(2, 0),
      pressed_interval: 2,
    });

    const preventDefault = vi.fn();
    keys.onKeyDown({
      code: "Backquote",
      repeat: false,
      shiftKey: false,
      preventDefault,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onModulationArmChange).toHaveBeenCalledWith(true);
  });

  it("also arms modulation with IntlBackslash for ISO layouts", () => {
    const onModulationArmChange = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings(),
      {},
      false,
      null,
      onModulationArmChange,
      null,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "64/63",
        wheelSemitones: 2,
        bendRange: "64/63",
      },
      null,
      null,
    );

    keys.recencyStack.push({
      coords: new Point(2, 0),
      pressed_interval: 2,
    });

    const preventDefault = vi.fn();
    keys.onKeyDown({
      code: "IntlBackslash",
      repeat: false,
      shiftKey: false,
      preventDefault,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onModulationArmChange).toHaveBeenCalledWith(true);
  });

  it("ignores Shift+Backquote for modulation arming", () => {
    const onModulationArmChange = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings(),
      {},
      false,
      null,
      onModulationArmChange,
      null,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "64/63",
        wheelSemitones: 2,
        bendRange: "64/63",
      },
      null,
      null,
    );

    const preventDefault = vi.fn();
    keys.onKeyDown({
      code: "Backquote",
      repeat: false,
      shiftKey: true,
      preventDefault,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(onModulationArmChange).not.toHaveBeenCalled();
  });

  it("can toggle modulation armed state directly without affecting sustain latch", () => {
    const onLatchChange = vi.fn();
    const onModulationArmChange = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings(),
      {},
      true,
      onLatchChange,
      onModulationArmChange,
      null,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "64/63",
        wheelSemitones: 2,
        bendRange: "64/63",
      },
      null,
      null,
    );

    keys.recencyStack.push({
      coords: new Point(2, 0),
      pressed_interval: 2,
    });
    keys.toggleModulationArm();

    expect(onModulationArmChange).toHaveBeenCalledWith(true);
    expect(onLatchChange).not.toHaveBeenCalled();
  });

  it("arms modulation from degree zero when no notes have been played yet", () => {
    const onModulationArmChange = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings(),
      {},
      true,
      null,
      onModulationArmChange,
      null,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "64/63",
        wheelSemitones: 2,
        bendRange: "64/63",
      },
      null,
      null,
    );

    expect(keys.armModulation()).toBe(true);
    expect(keys.getModulationState().mode).toBe("awaiting_target");
    expect(keys.getModulationState().sourceDegree).toBeNull();
    expect(onModulationArmChange).toHaveBeenCalledWith(true);
  });

  it("does not reuse the last played degree as the modulation source when no notes are sounding", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys({}, {}, synth);
    const sourceCoords = new Point(7, 0);

    const sourceHex = keys.hexOn(sourceCoords);
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    keys.noteOff(sourceHex, 0);
    keys.state.activeKeyboard.delete("KeyA");

    expect(keys.armModulation()).toBe(true);
    expect(keys.getModulationState().sourceHex).toBeNull();
    expect(keys.getModulationState().sourceDegree).toBeNull();
  });

  it("waits for a first note to define the source and requires overlap before moveable-do commits", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys({}, {}, synth);

    expect(keys.armModulation()).toBe(true);
    expect(keys.getModulationState().sourceDegree).toBeNull();

    const sourceHex = keys.hexOn(new Point(0, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);

    expect(keys.getModulationState().mode).toBe("awaiting_target");
    expect(keys.getModulationState().sourceDegree).toBe(0);
    expect(keys.getModulationState().history).toEqual([]);

    keys.noteOff(sourceHex, 0);
    keys.state.activeKeyboard.delete("KeyA");

    expect(keys.getModulationState().mode).toBe("awaiting_target");
    expect(keys.getModulationState().sourceDegree).toBeNull();

    const newSourceHex = keys.hexOn(new Point(2, 0));
    keys.state.activeKeyboard.set("KeyS", newSourceHex);
    expect(keys.getModulationState().sourceDegree).toBe(2);

    const targetHex = keys.hexOn(new Point(3, 0));
    keys.state.activeKeyboard.set("KeyD", targetHex);

    expect(keys.getModulationState().mode).toBe("pending_settlement");
    expect(keys.getModulationState().currentRoute).toMatchObject({
      sourceDegree: 2,
      targetDegree: 3,
    });
  });

  it("commits a source-to-target modulation without rebuilding Keys and keeps labels stable in moveable-surface mode", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {},
      synth,
    );

    const sourceCoords = new Point(2, 0);
    const targetCoords = new Point(5, 0);
    const nextCoords = new Point(6, 0);

    const sourceHex = keys.hexOn(sourceCoords);
    keys.state.activeKeyboard.set("KeyA", sourceHex);

    expect(keys.armModulation()).toBe(true);
    expect(keys.getModulationState().mode).toBe("awaiting_target");

    const targetHex = keys.hexOn(targetCoords);
    keys.state.activeKeyboard.set("KeyB", targetHex);

    expect(keys.getModulationState().mode).toBe("pending_settlement");
    expect(targetHex.cents).toBeCloseTo(200, 5);
    expect(keys.getEffectiveFundamental()).toBeCloseTo(440 * Math.pow(2, -300 / 1200), 5);
    expect(keys.getDisplayLabelAtCoords(targetCoords)).toBe("n5");

    const nextHex = keys.hexOn(nextCoords);
    expect(nextHex.cents).toBeCloseTo(300, 5);
    expect(keys.getDisplayLabelAtCoords(nextCoords)).toBe("n6");
  });

  it("keeps already-sounding notes at their onset pitch during pending-settlement modulation", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        keyCodeToCoords: {},
      },
      {},
      synth,
    );

    const sourceCoords = new Point(2, 0);
    const targetCoords = new Point(5, 0);

    const sourceHex = keys.hexOn(sourceCoords);
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    const sourceCentsBefore = sourceHex.cents;

    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(targetCoords);
    keys.state.activeKeyboard.set("KeyB", targetHex);

    expect(keys.getModulationState().mode).toBe("pending_settlement");
    expect(sourceHex.cents).toBeCloseTo(sourceCentsBefore, 5);
  });

  it("retunes sustained legacy notes in place when the fundamental changes during pending-settlement modulation", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        fundamental: 440,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        keyCodeToCoords: {},
      },
      {},
      synth,
    );

    const sourceHex = keys.hexOn(new Point(0, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    keys.sustainOn();
    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(new Point(7, 0));
    keys.state.activeKeyboard.set("KeyB", targetHex);
    expect(keys.getModulationState().mode).toBe("pending_settlement");

    keys.state.activeKeyboard.delete("KeyA");
    keys.state.sustainedNotes.push([sourceHex, 0]);
    keys.state.sustainedCoords.add("0,0");

    expect(keys.state.sustainedNotes).toHaveLength(1);
    expect(sourceHex._onsetFrameId).toBe(keys.getModulationState().oldFrame?.id);
    expect(sourceHex._noteContext?.frameId).toBe(keys.getModulationState().oldFrame?.id);
    const futurePitchBefore = keys.hexCoordsToLiveCents(new Point(0, 0))[0];

    keys.previewFundamental(50);
    expect(keys._liveCentsForHex(sourceHex)[0]).toBeCloseTo(50, 5);
    expect(keys.hexCoordsToLiveCents(new Point(0, 0))[0]).toBeCloseTo(futurePitchBefore + 50, 5);

    const newFundamental = 440 * Math.pow(2, 50 / 1200);
    keys.updateFundamental(newFundamental);

    expect(sourceHex.cents).toBeCloseTo(0, 5);
    expect(keys.hexCoordsToLiveCents(new Point(0, 0))[0]).toBeCloseTo(futurePitchBefore, 5);
    expect(sourceHex.fundamental).toBeCloseTo(newFundamental, 8);
  });

  it("keeps old sustained notes in the old frame while a new pending-frame note retunes separately", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        fundamental: 440,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        keyCodeToCoords: {},
      },
      {},
      synth,
    );

    const oldA = keys.hexOn(new Point(0, 0));
    const oldB = keys.hexOn(new Point(4, 0));
    keys.state.activeKeyboard.set("KeyA", oldA);
    keys.state.activeKeyboard.set("KeyB", oldB);
    keys.sustainOn();

    expect(keys.armModulation()).toBe(true);
    const targetHex = keys.hexOn(new Point(7, 0));
    keys.state.activeKeyboard.set("KeyC", targetHex);
    expect(keys.getModulationState().mode).toBe("pending_settlement");

    keys.state.activeKeyboard.delete("KeyA");
    keys.state.activeKeyboard.delete("KeyB");
    keys.state.sustainedNotes.push([oldA, 0], [oldB, 0]);
    keys.state.sustainedCoords.add("0,0");
    keys.state.sustainedCoords.add("4,0");

    const newHex = keys.hexOn(new Point(1, 0));
    keys.state.activeKeyboard.set("KeyD", newHex);

    expect(oldA._onsetFrameId).toBe(keys.getModulationState().oldFrame?.id);
    expect(oldB._onsetFrameId).toBe(keys.getModulationState().oldFrame?.id);
    expect(newHex._onsetFrameId).toBe(keys.getModulationState().pendingFrame?.id);
    expect(newHex._noteContext?.frameId).toBe(keys.getModulationState().pendingFrame?.id);
    expect(newHex._noteContext?.transpositionCents).toBe(
      keys.getModulationState().pendingFrame?.transpositionCents,
    );

    keys.previewFundamental(50);

    expect(keys._liveCentsForHex(oldA)[0]).toBeCloseTo(50, 5);
    expect(keys._liveCentsForHex(oldB)[0]).toBeCloseTo(450, 5);
    const newHexPreview = keys._liveCentsForHex(newHex)[0];

    const newFundamental = 440 * Math.pow(2, 50 / 1200);
    keys.updateFundamental(newFundamental);

    expect(oldA.cents).toBeCloseTo(0, 5);
    expect(oldB.cents).toBeCloseTo(400, 5);
    expect(newHex.cents).toBeCloseTo(newHexPreview - 50, 5);
  });

  it("retunes a sustained old-frame degree-0 note in place during degree-0 preview after modulation", () => {
    vi.useFakeTimers();
    try {
      const synth = {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          retune(newCents) {
            this.cents = newCents;
          },
        })),
      };
      const keys = createKeys(
        {
          key_labels: "heji",
        },
        {},
        synth,
      );

      const oldHex = keys.hexOn(new Point(0, 0));
      keys.state.activeKeyboard.set("KeyA", oldHex);
      keys.sustainOn();

      expect(keys.armModulation()).toBe(true);
      const targetHex = keys.hexOn(new Point(7, 0));
      keys.state.activeKeyboard.set("KeyB", targetHex);
      expect(keys.getModulationState().mode).toBe("pending_settlement");

      keys.state.activeKeyboard.delete("KeyA");
      keys.state.sustainedNotes.push([oldHex, 0]);
      keys.state.sustainedCoords.add("0,0");

      const futurePitchBefore = keys.hexCoordsToLiveCents(new Point(0, 0))[0];
      expect(oldHex._onsetFrameId).toBe(keys.getModulationState().oldFrame?.id);
      expect(futurePitchBefore).not.toBeCloseTo(oldHex.cents, 5);

      keys.previewDegree0(50);
      vi.advanceTimersByTime(800);

      expect(keys._liveCentsForHex(oldHex)[0]).toBeCloseTo(50, 5);
      expect(oldHex.cents).toBeCloseTo(50, 0);
      expect(keys.hexCoordsToLiveCents(new Point(0, 0))[0]).toBeCloseTo(futurePitchBefore + 50, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a degree preview on a sustained note, back to the keyboard's committed pitch", () => {
    vi.useFakeTimers();
    try {
      const synth = {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          retune(newCents) {
            this.cents = newCents;
          },
        })),
      };
      const keys = createKeys({}, {}, synth);
      const coords = new Point(1, 0);
      const [, degree] = keys.hexCoordsToCents(coords);
      expect(degree).toBeGreaterThan(0);
      const hex = keys.hexOn(coords);
      keys.state.sustainedNotes.push([hex, 0]);
      keys.state.sustainedCoords.add(`${coords.x},${coords.y}`);
      const committedPitch = hex.cents;
      const retune = vi.spyOn(hex, "retune");

      // Nothing to cancel: no retune.
      keys.cancelDegreePreview(degree);
      vi.advanceTimersByTime(800);
      expect(retune).not.toHaveBeenCalled();

      keys.updateScaleDegree(degree, keys.tuning.scale[degree] + 20);
      vi.advanceTimersByTime(800);
      expect(hex.cents).toBeCloseTo(committedPitch + 20, 3);

      keys.cancelDegreePreview(degree);
      vi.advanceTimersByTime(800);
      expect(hex.cents).toBeCloseTo(committedPitch, 3);
      expect(keys._liveCentsForHex(hex)[0]).toBeCloseTo(committedPitch, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops degree previews when the fundamental changes, retuning held notes once", () => {
    vi.useFakeTimers();
    try {
      const keys = createKeys({}, {}, {
        makeHex: vi.fn((coords, cents) => ({
          coords, cents, noteOn: vi.fn(), noteOff: vi.fn(), retune(c) { this.cents = c; },
        })),
      });
      const coords = new Point(1, 0);
      const [, degree] = keys.hexCoordsToCents(coords);
      const hex = keys.hexOn(coords);
      keys.state.sustainedNotes.push([hex, 0]);
      keys.state.sustainedCoords.add(`${coords.x},${coords.y}`);
      const committedPitch = hex.cents;
      keys.updateScaleDegree(degree, keys.tuning.scale[degree] + 15);
      vi.advanceTimersByTime(800);
      expect(hex.cents).toBeCloseTo(committedPitch + 15, 3);

      keys.updateFundamental(keys.settings.fundamental * 1.01);
      vi.advanceTimersByTime(800);
      expect(getDegreePreview(keys._tuningPreviewState, degree)).toBeNull();
      expect(keys._liveCentsForHex(hex)[0]).toBeCloseTo(committedPitch, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retunes a note held across a modulation by the degree of its own frame", () => {
    vi.useFakeTimers();
    try {
      const synth = {
        makeHex: vi.fn((coords, cents) => ({
          coords, cents, noteOn: vi.fn(), noteOff: vi.fn(),
          retune(newCents) { this.cents = newCents; },
        })),
      };
      const keys = createKeys({}, {}, synth);
      const coords = new Point(1, 0);
      const [, activeDegree] = keys.hexCoordsToCents(coords);
      const hex = keys.hexOn(coords);
      keys.state.sustainedNotes.push([hex, 0]);
      keys.state.sustainedCoords.add(`${coords.x},${coords.y}`);
      // Held from a frame two steps up on a stable surface.
      hex._noteContext = {
        frame: { id: "held", transpositionSteps: 2, transpositionCents: 0,
          strategy: "reinterpret_surface_from_target" },
        geometryMode: "stable_surface",
      };
      const [ownPitch, ownDegree] = keys._liveCentsForHex(hex);
      expect(ownDegree).toBe(activeDegree + 2);
      hex.cents = ownPitch;

      // Previewing the degree it shows in the current frame leaves it alone.
      keys.updateScaleDegree(activeDegree, keys.tuning.scale[activeDegree] + 20);
      vi.advanceTimersByTime(800);
      expect(hex.cents).toBeCloseTo(ownPitch, 5);

      keys.updateScaleDegree(ownDegree, keys.tuning.scale[ownDegree] + 20);
      vi.advanceTimersByTime(800);
      expect(hex.cents).toBeCloseTo(ownPitch + 20, 3);
      // Its neighbours come from the same frame.
      const [, , , , , prev, next] = keys._liveCentsForHex(hex);
      expect(hex.cents_prev).toBeCloseTo(prev, 5);
      expect(hex.cents_next).toBeCloseTo(next, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("redraws only a previewed degree's keys right away, even while notes sound", () => {
    const keys = createKeys({}, {}, {
      makeHex: vi.fn((coords, cents) => ({
        coords, cents, noteOn: vi.fn(), noteOff: vi.fn(), retune(c) { this.cents = c; },
      })),
    });
    keys.hexOn(new Point(1, 0));
    keys._snapshotHighlights = { invalidate: vi.fn() };
    const partial = vi.spyOn(keys, "scheduleColorPreviewRedraw").mockImplementation(() => {});
    const full = vi.spyOn(keys, "scheduleGridRedraw").mockImplementation(() => {});
    keys.updateScaleDegree(2, keys.tuning.scale[2] + 10);
    expect(partial).toHaveBeenCalledWith(2);
    expect(full).not.toHaveBeenCalled();
    // Snap's pitch index is rebuilt, here and after a fundamental change.
    expect(keys._snapshotHighlights.invalidate).toHaveBeenCalledTimes(1);
    keys.updateFundamental(keys.settings.fundamental * 1.01);
    expect(keys._snapshotHighlights.invalidate).toHaveBeenCalledTimes(2);
    // Degree 0 moves every other degree's cents label.
    keys.updateScaleDegree(0, 5);
    expect(full).toHaveBeenCalled();
  });

  it("lets a wheel handoff finish its curve when a tuning glide starts on the same note", () => {
    const keys = createKeys({}, { wheelToRecent: true, wheelPortamento: true, wheelPortamentoTime: 80 });
    const makeHex = (x, cents) => ({
      coords: new Point(x, 0), cents, _baseCents: cents, release: false, noteOff: vi.fn(),
      retune: vi.fn(function (newCents) { this.cents = newCents; }),
    });
    const aHex = makeHex(1, 1000);
    const bHex = makeHex(2, 2000);
    keys.recencyStack.push(aHex);
    keys.recencyStack.push(bHex);
    keys._wheelTarget = bHex;
    keys._wheelValue14 = 12000;
    vi.spyOn(keys, "_kickRetuneGlides").mockImplementation(() => {});
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      keys.recencyStack.remove(bHex);
      keys._updateWheelTarget(true);
      const bend = keys._wheelHandoffGlides.get(aHex).to - 1000;

      clock.mockReturnValue(120);
      keys._queueRetuneGlide(aHex, 1100);
      keys._tickRetuneGlides();
      // Still early on the handoff curve, not snapped to the bent pitch.
      expect(keys._wheelHandoffGlides.has(aHex)).toBe(true);
      expect(aHex.cents - 1000).toBeLessThan(bend * 0.25);

      for (let time = 124; time <= 400; time += 4) {
        clock.mockReturnValue(time);
        keys._tickRetuneGlides();
      }
      expect(aHex._baseCents).toBe(1100);
      expect(aHex.cents).toBeCloseTo(1100 + bend, 3);
      expect(keys._wheelHandoffGlides.size).toBe(0);
      expect(keys._retuneGlides.size).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });

  it("stores cumulative rational modulation identity in new note contexts when available", () => {
    const keys = createKeys();
    const exactInterval = parseExactInterval("15/8");
    keys._modulationState.history = [
      { sourceDegree: 0, targetDegree: 1, count: 1, transpositionRatioText: "3/2" },
      { sourceDegree: 1, targetDegree: 2, count: 1, transpositionRatioText: "5/4" },
    ];

    const noteContext = keys._createNoteContext({
      id: "frame:rational",
      transpositionCents: exactInterval.cents,
      effectiveFundamental: 440 * Math.pow(2, exactInterval.cents / 1200),
    });

    expect(noteContext?.ratioText).toBe("15/8");
    expect(noteContext?.monzo).toEqual([-3, 1, 1]);
  });

  it("redraws sustained notes from their stored onset frame during pending settlement", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
      },
      {},
      synth,
    );
    const drawHexSpy = vi.spyOn(keys, "drawHex");

    const sourceHex = keys.hexOn(new Point(0, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    keys.sustainOn();
    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(new Point(7, 0));
    keys.state.activeKeyboard.set("KeyB", targetHex);
    expect(keys.getModulationState().mode).toBe("pending_settlement");

    keys.noteOff(sourceHex, 0);

    const lastCall = drawHexSpy.mock.calls.at(-1);
    expect(lastCall?.[4]?.frame?.id).toBe(keys.getModulationState().oldFrame?.id);
    expect(lastCall?.[4]?.geometryMode).toBe(sourceHex._noteContext?.geometryMode);
  });

  it("redraws the non-sounding canvas immediately when modulation history changes under a held note", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys({}, {}, synth, [
      {
        sourceDegree: 0,
        targetDegree: 7,
        strategy: "retune_surface_to_source",
        count: 0,
        transpositionDeltaCents: -700,
      },
    ]);
    const redrawSpy = vi.spyOn(keys, "scheduleImmediateGridRedraw");

    const sourceHex = keys.hexOn(new Point(0, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    expect(keys.getModulationState().mode).toBe("idle");

    redrawSpy.mockClear();
    expect(keys.setModulationRouteCount(0, 2)).toBe(true);
    expect(redrawSpy).toHaveBeenCalledTimes(1);
  });

  it("requires overlap and suppresses the target note for fixed-do sequential modulation", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      synth,
    );

    keys.midinoteOn(makeMidiEvent(60));
    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(62));

    expect(keys.getModulationState().mode).toBe("pending_settlement");
    expect(keys.getModulationState().lastDecision?.articulation).toBe("reanchor_hold_source");
    expect(keys.state.activeMidi.get(62)).toBeUndefined();
    expect(keys._suppressedMidiNotes.has(62)).toBe(true);
    expect(keys.settings.midiin_anchor_note).toBe(60);
    expect(keys.getModulationState().pendingFrame.geometryShiftRSteps).toBe(2);
    expect(keys.getModulationState().pendingFrame.geometryShiftDrSteps).toBe(0);
    expect(keys.state.activeMidi.get(60)?.cents).toBeCloseTo(0, 5);

    const shifted61 = keys.coordResolver.coordForSteps(keys.coordResolver.noteToSteps(63, 1));
    keys.midinoteOn(makeMidiEvent(61));
    expect(keys.state.activeMidi.get(61)?.coords).toEqual(shifted61);

    keys.midinoteOff(makeMidiEvent(62));
    expect(keys._suppressedMidiNotes.has(62)).toBe(false);
    expect(keys.state.activeMidi.get(60)).toBeTruthy();
  });

  it("keeps fixed-do armed and redefines the source when no overlap is present", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      synth,
    );

    const sourceHex = keys.hexOn(new Point(0, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    keys.noteOff(sourceHex, 0);
    keys.state.activeKeyboard.delete("KeyA");

    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(62));

    expect(keys.getModulationState().mode).toBe("awaiting_target");
    expect(keys.getModulationState().sourceDegree).toBe(2);
    expect(keys.state.activeMidi.get(62)).toBeTruthy();
    expect(keys.settings.midiin_anchor_note).toBe(60);
  });

  it("replays fixed-do geometry shifts when stepping modulation history and resetting counts", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      synth,
    );

    keys.midinoteOn(makeMidiEvent(60));
    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(62));
    keys.noteOff(keys.state.activeMidi.get(60), 0);
    keys.state.activeMidi.delete(60);
    keys._maybeSettleModulation();

    expect(keys.getModulationState().mode).toBe("idle");
    expect(keys.settings.midiin_anchor_note).toBe(60);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(2);

    expect(keys.stepModulationHistory(-1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(0);

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(2);

    expect(keys.resetModulationRouteCounts()).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(0);
  });

  it("replays the same saved modulation route as moveable or fixed depending on current style", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        modulation_style: "moveable_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      synth,
      [
        {
          sourceDegree: 0,
          targetDegree: 2,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: -200,
          deltaRSteps: 2,
          deltaDrSteps: 0,
        },
      ],
    );

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(0);

    expect(keys.stepModulationHistory(-1)).toBe(true);
    keys.updateInputRuntime(keys.inputRuntime, { modulation_style: "fixed_do" });
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(0);

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(2);

    keys.updateInputRuntime(keys.inputRuntime, { modulation_style: "moveable_do" });
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(0);
  });

  it("captures the surface delta for reusable fixed-do history replay", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      synth,
    );

    keys.midinoteOn(makeMidiEvent(60));
    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(62));

    expect(keys.getModulationState().history.at(-1)).toMatchObject({
      sourceDegree: 0,
      targetDegree: 2,
      deltaRSteps: 2,
      deltaDrSteps: 0,
    });
  });

  it("stores the exact geometry shift for large fixed-do sequential intervals", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(function () {
            this.release = true;
          }),
          retune(newCents) {
            this.cents = newCents;
          },
        })),
      },
    );

    keys.midinoteOn(makeMidiEvent(60));
    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(79));

    expect(keys.settings.midiin_anchor_note).toBe(60);
    expect(keys.state.activeMidi.get(60)?.cents).toBeCloseTo(0, 5);
    const shifted61 = keys.coordResolver.coordForSteps(keys.coordResolver.noteToSteps(80, 1));
    keys.midinoteOn(makeMidiEvent(61));
    expect(keys.state.activeMidi.get(61)?.coords).toEqual(shifted61);
    expect(keys.getModulationState().history.at(-1)).toMatchObject({
      sourceDegree: 0,
      targetDegree: 7,
      deltaRSteps: 19,
      deltaDrSteps: 0,
      transpositionDeltaCents: -1900,
    });
  });

  it("keeps the source sequential controller key on the same frequency after fixed-do modulation", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(function () {
            this.release = true;
          }),
          retune(newCents) {
            this.cents = newCents;
          },
        })),
      },
    );

    const sourceCoords = keys.coordResolver.coordForSteps(keys.coordResolver.noteToSteps(60, 1));
    const targetCoords = keys.coordResolver.coordForSteps(keys.coordResolver.noteToSteps(62, 1));
    keys.midinoteOn(makeMidiEvent(60));
    expect(keys.state.activeMidi.get(60)?.coords).toEqual(sourceCoords);
    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(62));

    keys.midinoteOff(makeMidiEvent(60));
    keys.midinoteOff(makeMidiEvent(62));
    keys.midinoteOn(makeMidiEvent(60));

    expect(keys.state.activeMidi.get(60)?.coords).toEqual(targetCoords);
  });

  it("replays fixed-do history from the stored geometry delta", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
        rSteps: 1,
        drSteps: 2,
      },
      {
        layoutMode: "sequential",
      },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 2,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: -200,
          deltaRSteps: 1,
          deltaDrSteps: 1,
        },
      ],
    );

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(1);
    expect(keys.getModulationState().currentFrame.geometryShiftDrSteps).toBe(1);
  });

  it("replays routes without stored geometry delta as moveable-do even in fixed-do mode", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 7,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: 500,
        },
      ],
    );

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(0);
    expect(keys.getModulationState().currentFrame.transpositionCents).toBe(500);
  });

  it("accumulates the stored geometry shift on each additional fixed-do replay step", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 7,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: 500,
          deltaRSteps: 5,
          deltaDrSteps: 0,
        },
      ],
    );

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(5);

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(10);

    expect(keys.stepModulationHistory(-2)).toBe(true);
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(0);
  });

  it("keeps the controller map static while fixed-do history shifts the interpreted lattice on LinnStrument", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "linnstrument",
        midiin_device: "test-input",
        midiin_anchor_note: 2,
        midiin_anchor_note: 2,
        midiin_anchor_channel: 4,
      },
      { layoutMode: "controller_geometry" },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 7,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: 500,
          deltaRSteps: 1,
          deltaDrSteps: 0,
        },
      ],
    );
    keys.midiin_data = {
      name: "LinnStrument 128",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    rebuildControllerMap.call(keys);

    expect(keys.controller?.id).toBe("linnstrument");
    expect(keys.controllerMap.get("4.1")).toEqual(new Point(-1, 0));

    expect(keys.stepModulationRoute(0, 1)).toBe(true);
    expect(keys.settings.midiin_anchor_note).toBe(2);
    expect(keys.controllerMap.get("4.1")).toEqual(new Point(-1, 0));
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(1);
    expect(keys.settings.runtime_display_offset_x).toBe(1);

    expect(keys.stepModulationRoute(0, 1)).toBe(true);
    expect(keys.settings.midiin_anchor_note).toBe(2);
    expect(keys.controllerMap.get("4.1")).toEqual(new Point(-1, 0));
    expect(keys.getModulationState().currentFrame.geometryShiftRSteps).toBe(2);
    expect(keys.settings.runtime_display_offset_x).toBe(2);
  });

  it("keeps the controller map static while fixed-do history shifts the interpreted lattice on Lumatone", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "lumatone",
        midiin_device: "test-input",
        midiin_anchor_note: 0,
        midiin_anchor_note: 0,
        midiin_anchor_channel: 3,
      },
      { layoutMode: "controller_geometry" },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 7,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: 500,
          deltaRSteps: 0,
          deltaDrSteps: 1,
        },
      ],
    );
    keys.midiin_data = {
      name: "Lumatone MIDI Function",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    rebuildControllerMap.call(keys);

    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.controllerMap.get("3.0")).toEqual(new Point(0, 0));

    expect(keys.stepModulationRoute(0, 1)).toBe(true);
    expect(keys.settings.midiin_anchor_note).toBe(0);
    expect(keys.controllerMap.get("3.0")).toEqual(new Point(0, 0));
    expect(keys.getModulationState().currentFrame.geometryShiftDrSteps).toBe(1);
    expect(keys.settings.runtime_display_offset_y).toBe(1);

    expect(keys.stepModulationRoute(0, 1)).toBe(true);
    expect(keys.settings.midiin_anchor_note).toBe(0);
    expect(keys.controllerMap.get("3.0")).toEqual(new Point(0, 0));
    expect(keys.getModulationState().currentFrame.geometryShiftDrSteps).toBe(2);
    expect(keys.settings.runtime_display_offset_y).toBe(2);

    expect(keys.stepModulationRoute(0, 4)).toBe(true);
    expect(keys.settings.midiin_anchor_note).toBe(0);
    expect(keys.controllerMap.get("3.0")).toEqual(new Point(0, 0));
    expect(keys.getModulationState().currentFrame.geometryShiftDrSteps).toBe(6);
  });

  it("keeps the source Lumatone controller key on the same frequency after fixed-do modulation", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "lumatone",
        midiin_device: "test-input",
      },
      { layoutMode: "controller_geometry" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(function () {
            this.release = true;
          }),
          retune(newCents) {
            this.cents = newCents;
          },
        })),
      },
    );
    keys.midiin_data = {
      name: "Lumatone MIDI Function",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    rebuildControllerMap.call(keys);

    const sourceCoords = keys.controllerMap.get("3.26");
    const targetCoords = keys.controllerMap.get("3.27");
    keys.midinoteOn(makeMidiEvent(26, 3));
    expect(keys.state.activeMidi.get(26 + 128 * (3 - 1))?.coords).toEqual(sourceCoords);
    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(27, 3));

    keys.midinoteOff(makeMidiEvent(26, 3));
    keys.midinoteOff(makeMidiEvent(27, 3));
    keys.midinoteOn(makeMidiEvent(26, 3));

    expect(keys.state.activeMidi.get(26 + 128 * (3 - 1))?.coords).toEqual(targetCoords);
  });

  it("auto-syncs Lumatone controller colors when fixed-do history changes", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "lumatone",
        midiin_device: "test-input",
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 7,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: 500,
          deltaRSteps: 0,
          deltaDrSteps: 1,
        },
      ],
    );
    keys.midiin_data = {
      name: "Lumatone MIDI Function",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    rebuildControllerMap.call(keys);
    keys.autoSyncLumatoneLEDs = vi.fn();

    expect(keys.stepModulationRoute(0, 1)).toBe(true);
    expect(keys.autoSyncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("auto-syncs Lumatone controller colors when a live fixed-do modulation is committed", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "lumatone",
        midiin_device: "test-input",
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(function () {
            this.release = true;
          }),
          retune(newCents) {
            this.cents = newCents;
          },
        })),
      },
    );
    keys.midiin_data = {
      name: "Lumatone MIDI Function",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    rebuildControllerMap.call(keys);
    keys.autoSyncLumatoneLEDs = vi.fn();

    keys.midinoteOn(makeMidiEvent(38, 3));
    expect(keys.armModulation()).toBe(true);
    keys.midinoteOn(makeMidiEvent(39, 3));

    expect(keys.autoSyncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("redraws normally when fixed-do history replay changes geometry with sounding notes held", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
        midiin_controller_override: "generic",
      },
      {
        layoutMode: "sequential",
      },
      synth,
      [
        {
          sourceDegree: 0,
          targetDegree: 2,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: -200,
        },
      ],
    );
    const redraw = vi.spyOn(keys, "scheduleImmediateGridRedraw");

    keys.midinoteOn(makeMidiEvent(60));
    expect(keys.state.activeMidi.get(60)).toBeTruthy();

    expect(keys.stepModulationHistory(1)).toBe(true);

    expect(redraw).toHaveBeenCalled();
  });

  it("settles a takeover modulation when the source key is released so stored-route arrows remain usable", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function () {
          this.release = true;
        }),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = new Keys(
      makeCanvas(),
      makeSettings({
        keyCodeToCoords: {
          KeyA: { x: 2, y: 0 },
          KeyB: { x: 5, y: 0 },
        },
      }),
      synth,
      true,
      null,
      null,
      null,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "64/63",
        wheelSemitones: 2,
        bendRange: "64/63",
      },
      null,
      null,
    );

    const sourceHex = keys.hexOn(new Point(2, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    keys.state.pressedKeys.add("KeyA");
    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(new Point(5, 0));
    keys.state.activeKeyboard.set("KeyB", targetHex);
    keys.state.pressedKeys.add("KeyB");
    expect(keys.getModulationState().mode).toBe("pending_settlement");

    keys.onKeyUp({ code: "KeyA" });

    expect(keys.getModulationState().mode).toBe("idle");
    expect(keys.stepModulationRoute(0, -1)).toBe(true);
    expect(keys.getModulationState().history[0].count).toBe(0);
  });

  it("can step modulation history back home and forward again without rebuilding Keys", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {},
      synth,
    );

    const sourceCoords = new Point(2, 0);
    const targetCoords = new Point(5, 0);

    const sourceHex = keys.hexOn(sourceCoords);
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(targetCoords);
    keys.state.activeKeyboard.set("KeyB", targetHex);
    sourceHex.noteOff(0);
    targetHex.noteOff(0);
    keys.state.activeKeyboard.clear();
    keys._maybeSettleModulation();

    expect(keys.getModulationState().mode).toBe("idle");
    expect(keys.getModulationState().historyIndex).toBe(1);
    expect(keys.getEffectiveFundamental()).toBeCloseTo(440 * Math.pow(2, -300 / 1200), 5);

    expect(keys.stepModulationHistory(-1)).toBe(true);
    expect(keys.getModulationState().historyIndex).toBe(0);
    expect(keys.getEffectiveFundamental()).toBeCloseTo(440, 5);

    expect(keys.stepModulationHistory(1)).toBe(true);
    expect(keys.getModulationState().historyIndex).toBe(1);
    expect(keys.getEffectiveFundamental()).toBeCloseTo(440 * Math.pow(2, -300 / 1200), 5);

    expect(keys.clearModulationHistory()).toBe(false);
    expect(keys.stepModulationHistory(-1)).toBe(true);
    expect(keys.clearModulationHistory()).toBe(true);
    expect(keys.getModulationState().history).toEqual([]);
    expect(keys.getModulationState().historyIndex).toBe(0);
    expect(keys.getEffectiveFundamental()).toBeCloseTo(440, 5);
  });

  it("can reset all modulation route counts to zero while preserving the history rows", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys({}, {}, synth, [
      { sourceDegree: 2, targetDegree: 5, strategy: "retune_surface_to_source", count: 1 },
      { sourceDegree: 5, targetDegree: 9, strategy: "retune_surface_to_source", count: -1 },
    ]);

    expect(keys.getModulationState().history.map((entry) => entry.count)).toEqual([1, -1]);
    expect(keys.resetModulationRouteCounts()).toBe(true);
    expect(keys.getModulationState().history.map((entry) => entry.count)).toEqual([0, 0]);
    expect(keys.getModulationState().historyIndex).toBe(0);
    expect(keys.getEffectiveFundamental()).toBeCloseTo(440, 5);
  });

  it("keeps scale-cents labels pinned to the committed degree-0 frame under modulation", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        key_labels: "cents",
        cents: true,
        no_labels: false,
        keyCodeToCoords: {},
      },
      {},
      synth,
    );

    const sourceCoords = new Point(2, 0);
    const targetCoords = new Point(5, 0);

    const sourceHex = keys.hexOn(sourceCoords);
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(targetCoords);
    keys.state.activeKeyboard.set("KeyB", targetHex);
    sourceHex.noteOff(0);
    targetHex.noteOff(0);
    keys.state.activeKeyboard.clear();
    keys._maybeSettleModulation();

    expect(keys.getModulationState().mode).toBe("idle");
    expect(keys.getDisplayLabelAtCoords(new Point(0, 0))).toBe("0.");
    expect(keys.getDisplayLabelAtCoords(new Point(5, 0))).toBe("500.");
  });

  it("hydrates a saved modulation library with zero-count routes that can be stepped immediately", () => {
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {},
      {},
      [
        {
          sourceDegree: 2,
          targetDegree: 5,
          strategy: "retune_surface_to_source",
          count: 0,
        },
      ],
    );

    expect(keys.getModulationState().history).toEqual([
      {
        sourceDegree: 2,
        targetDegree: 5,
        strategy: "retune_surface_to_source",
        count: 0,
      },
    ]);
    expect(keys.getModulationState().mode).toBe("idle");
    expect(keys.stepModulationRoute(0, 1)).toBe(true);
    expect(keys.getModulationState().history[0].count).toBe(1);
  });

  it("keeps already-sounding notes stable when modulation palette route counts change", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        keyCodeToCoords: {},
      },
      {},
      synth,
      [
        {
          sourceDegree: 0,
          targetDegree: 7,
          strategy: "retune_surface_to_source",
          count: 0,
          transpositionDeltaCents: 700,
        },
      ],
    );

    const hex = keys.hexOn(new Point(0, 0));
    keys.state.activeKeyboard.set("KeyA", hex);
    const before = hex.cents;

    expect(keys.stepModulationRoute(0, 1)).toBe(true);

    expect(hex.cents).toBe(before);

    const nextHex = keys.hexOn(new Point(1, 0));
    expect(nextHex.cents).not.toBe(100);
  });

  it("keeps active modulation applied when the fundamental is previewed and committed", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        fundamental: 440,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        keyCodeToCoords: {},
      },
      {},
      synth,
      [
        {
          sourceDegree: 0,
          targetDegree: 7,
          strategy: "retune_surface_to_source",
          count: 1,
          transpositionDeltaCents: 700,
        },
      ],
    );

    const hex = keys.hexOn(new Point(0, 0));
    keys.state.activeKeyboard.set("KeyA", hex);
    const modulatedCents = hex.cents;

    keys.previewFundamental(50);
    expect(keys.hexCoordsToLiveCents(new Point(0, 0))[0]).toBeCloseTo(modulatedCents + 50, 5);

    const newFundamental = 440 * Math.pow(2, 50 / 1200);
    keys.updateFundamental(newFundamental);

    expect(hex.cents).toBeCloseTo(modulatedCents, 5);
    expect(hex.fundamental).toBeCloseTo(newFundamental, 8);
    expect(keys.getEffectiveFundamental()).toBeCloseTo(newFundamental * Math.pow(2, 700 / 1200), 8);
  });

  it("measures scale-cents labels from degree 0 instead of reference_degree", () => {
    const keys = createKeys({
      key_labels: "cents",
      cents: true,
      no_labels: false,
      reference_degree: 9,
      keyCodeToCoords: {},
    });

    expect(keys.getDisplayLabelAtCoords(new Point(0, 0))).toBe("0.");
    expect(keys.getDisplayLabelAtCoords(new Point(5, 0))).toBe("500.");
    expect(keys.getDisplayLabelAtCoords(new Point(9, 0))).toBe("900.");
  });

  it("returns to the starting surface when an inverse modulation pair is applied", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {},
      synth,
    );

    const firstSource = keys.hexOn(new Point(4, 0));
    keys.state.activeKeyboard.set("KeyA", firstSource);
    expect(keys.armModulation()).toBe(true);
    const firstTarget = keys.hexOn(new Point(7, 0));
    keys.state.activeKeyboard.set("KeyB", firstTarget);
    firstSource.noteOff(0);
    firstTarget.noteOff(0);
    keys.state.activeKeyboard.clear();
    keys._maybeSettleModulation();

    const afterFirst = keys.getEffectiveFundamental();
    expect(afterFirst).not.toBeCloseTo(440, 5);

    const secondSource = keys.hexOn(new Point(7, 0));
    keys.state.activeKeyboard.set("KeyC", secondSource);
    expect(keys.armModulation()).toBe(true);
    const secondTarget = keys.hexOn(new Point(4, 0));
    keys.state.activeKeyboard.set("KeyD", secondTarget);
    secondSource.noteOff(0);
    secondTarget.noteOff(0);
    keys.state.activeKeyboard.clear();
    keys._maybeSettleModulation();

    expect(keys.getEffectiveFundamental()).toBeCloseTo(440, 5);
    expect(keys.hexCoordsToCents(new Point(0, 0))[0]).toBeCloseTo(0, 5);
    expect(keys.hexCoordsToCents(new Point(4, 0))[0]).toBeCloseTo(400, 5);
    expect(keys.hexCoordsToCents(new Point(7, 0))[0]).toBeCloseTo(700, 5);
  });

  it("takes over the sustaining source voice at the target without rearticulating", () => {
    const sourceNoteOn = vi.fn();
    const sourceNoteOff = vi.fn();
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: sourceNoteOn,
        noteOff: sourceNoteOff,
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {},
      synth,
    );

    const sourceHex = keys.hexOn(new Point(2, 0));
    expect(sourceNoteOn).toHaveBeenCalledTimes(1);
    keys.state.activeKeyboard.set("KeyA", sourceHex);

    expect(keys.armModulation()).toBe(true);
    const targetHex = keys.hexOn(new Point(5, 0));
    keys.state.activeKeyboard.set("KeyB", targetHex);

    expect(synth.makeHex).toHaveBeenCalledTimes(1);
    expect(sourceNoteOn).toHaveBeenCalledTimes(1);
    expect(targetHex).not.toBe(sourceHex);
    expect(targetHex._noteContext?.frameId).toBe(keys.getModulationState().pendingFrame?.id);
    expect(targetHex.coords).toEqual(new Point(5, 0));

    keys.noteOff(sourceHex, 0);
    expect(sourceNoteOff).not.toHaveBeenCalled();

    keys.noteOff(targetHex, 0);
    expect(sourceNoteOff).toHaveBeenCalledTimes(1);
  });

  it("soft-handoffs transferred poly aftertouch from source to target pressure", () => {
    const sourceAftertouch = vi.fn();
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
        aftertouch: sourceAftertouch,
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {},
      synth,
    );

    const sourceHex = keys.hexOn(new Point(2, 0));
    sourceHex._lastAftertouch = 80;
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(new Point(5, 0));
    keys.state.activeKeyboard.set("KeyB", targetHex);
    sourceAftertouch.mockClear();

    keys._applyPolyAftertouch(targetHex, 20);
    expect(sourceAftertouch).not.toHaveBeenCalled();

    keys._applyPolyAftertouch(sourceHex, 90);
    expect(sourceAftertouch).toHaveBeenLastCalledWith(90);

    keys._applyPolyAftertouch(targetHex, 90);
    expect(sourceAftertouch).toHaveBeenLastCalledWith(90);

    keys._applyPolyAftertouch(sourceHex, 127);
    expect(sourceAftertouch).toHaveBeenCalledTimes(2);

    keys._applyPolyAftertouch(targetHex, 60);
    expect(sourceAftertouch).toHaveBeenLastCalledWith(60);
  });

  it("soft-handoffs transferred MPE CC74 and pitch bend expression", () => {
    const sourceCC74 = vi.fn();
    const sourceRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune: sourceRetune,
        cc74: sourceCC74,
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      { mpeInput: true, bendRange: "2/1" },
      synth,
    );

    const sourceHex = keys.hexOn(new Point(2, 0));
    sourceHex._lastCC74 = 80;
    sourceHex._lastPitchBend14 = 12000;
    sourceHex._lastPitchBendCents = sourceHex.cents + 50;
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    expect(keys.armModulation()).toBe(true);

    const targetHex = keys.hexOn(new Point(5, 0));
    keys.state.activeKeyboard.set("KeyB", targetHex);
    sourceCC74.mockClear();
    sourceRetune.mockClear();

    keys._applyTimbreCC74(targetHex, 20);
    expect(sourceCC74).not.toHaveBeenCalled();

    keys._applyTimbreCC74(sourceHex, 90);
    expect(sourceCC74).toHaveBeenLastCalledWith(90);

    keys._applyTimbreCC74(targetHex, 90);
    expect(sourceCC74).toHaveBeenLastCalledWith(90);

    keys._applyTimbreCC74(sourceHex, 127);
    expect(sourceCC74).toHaveBeenCalledTimes(2);

    keys._applyTimbreCC74(targetHex, 60);
    expect(sourceCC74).toHaveBeenLastCalledWith(60);

    // NOTE: pitch bend routing through the modulation transfer proxy cannot be
    // directly tested via _applyMpePitchBend here because these hexes were
    // activated via keyboard (hexOn), not MIDI, so activeMidiByChannel is empty.
    // The transfer proxy (_transferProxy/_transferSourcePitchBend) is installed
    // on sourceHex when armModulation+hexOn creates the target, but the
    // applyMpePitchBend path routes through activeMidiByChannel entries.
    // Transferred pitch bend expression is covered by the existing note-transfer
    // integration tests and by the end-to-end MPE listener tests.
  });

  it("moves recency pitch-wheel bend onto the transferred target proxy", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {
        wheelToRecent: true,
      },
      synth,
    );

    const sourceHex = keys.hexOn(new Point(2, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    keys._handleWheelBend(12000);
    expect(keys._wheelTarget).toBe(sourceHex);

    expect(keys.armModulation()).toBe(true);
    const targetHex = keys.hexOn(new Point(5, 0));

    expect(keys._wheelTarget).toBe(targetHex);
    expect(targetHex.cents).toBeCloseTo((targetHex._baseCents ?? 0) + keys._wheelBend, 5);
  });

  it("preserves an in-flight non-MPE wheel bend when a transferred source key releases", () => {
    const sourceRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune: sourceRetune,
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {
        wheelToRecent: true,
      },
      synth,
    );

    const sourceHex = keys.hexOn(new Point(2, 0));
    keys.state.activeKeyboard.set("KeyA", sourceHex);
    keys._handleIncomingWheelBend(12000);

    expect(keys.armModulation()).toBe(true);
    const targetHex = keys.hexOn(new Point(5, 0));
    keys.state.activeKeyboard.set("KeyB", targetHex);
    const expectedBentCents = targetHex._lastPitchBendCents;
    sourceRetune.mockClear();

    keys.noteOff(sourceHex, 64);

    expect(sourceRetune).toHaveBeenCalled();
    expect(sourceRetune).toHaveBeenLastCalledWith(expectedBentCents, true);
  });

  it("uses the first played note as the source when modulation was armed without one", () => {
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        retune(newCents) {
          this.cents = newCents;
        },
      })),
    };
    const keys = createKeys(
      {
        key_labels: "note_names",
        note: true,
        no_labels: false,
        keyCodeToCoords: {},
        note_names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10", "n11"],
      },
      {},
      synth,
    );

    expect(keys.armModulation()).toBe(true);
    const sourceHex = keys.hexOn(new Point(0, 0));

    expect(sourceHex).toBeTruthy();
    expect(keys.getModulationState().mode).toBe("awaiting_target");
    expect(keys.getModulationState().sourceDegree).toBe(0);
    expect(keys.getModulationState().history).toEqual([]);
    expect(keys.getModulationState().currentRoute).toBeNull();
    expect(keys.getEffectiveFundamental()).toBeCloseTo(440, 5);
  });

  it("does not throw when a MIDI port is selected while WebMidi is temporarily disabled", () => {
    const enabledDescriptor = Object.getOwnPropertyDescriptor(WebMidi, "enabled");
    const getInputSpy = vi.spyOn(WebMidi, "getInputById");
    try {
      Object.defineProperty(WebMidi, "enabled", {
        configurable: true,
        get: () => false,
      });

      let keys;
      expect(() => {
        keys = createKeys({
          midiin_device: "test-input",
        });
      }).not.toThrow();
      expect(getInputSpy).toHaveBeenCalledWith("test-input");
      expect(keys.midiin_data).toBeNull();
    } finally {
      if (enabledDescriptor) {
        Object.defineProperty(WebMidi, "enabled", enabledDescriptor);
      } else {
        delete WebMidi.enabled;
      }
    }
  });

  it("does not bootstrap fixed-do history through live MIDI rebuild before geometry is ready", () => {
    expect(() =>
      createKeys(
        {
          midiin_device: "test-input",
          midiin_controller_override: "generic",
        },
        {},
        {},
        [
          {
            sourceDegree: 0,
            targetDegree: 2,
            strategy: "retune_surface_to_source",
            count: 1,
            transpositionDeltaCents: -200,
          },
        ],
      ),
    ).not.toThrow();
  });

  it("uses controller-provided scale pitch cents in nearest-scale mode", () => {
    const keys = createKeys({}, { target: "scale" });
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 100,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.controller = {
      resolveScaleInputPitchCents: vi.fn(() => 100),
    };
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(4, 0));

    keys.midinoteOn(makeMidiEvent(60, 9));

    expect(keys.controller.resolveScaleInputPitchCents).toHaveBeenCalledWith(9, 60, keys.settings);
    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(1, {
      channel: 9,
      note: 60,
    });
    expect(hexOn).toHaveBeenCalledWith(
      new Point(4, 0),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      { liveInputAddress: null },
    );
  });

  it("keeps nearest-scale note identity fixed under modulation when fixed-do is enabled", () => {
    const keys = createKeys(
      {
        modulation_style: "fixed_do",
      },
      { target: "scale" },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 5,
          strategy: "retune_surface_in_place",
          count: 1,
          transpositionDeltaCents: 500,
        },
      ],
    );
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 0,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.controller = {
      resolveScaleInputPitchCents: vi.fn(() => 500),
    };
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));

    keys.midinoteOn(makeMidiEvent(60, 9));

    expect(keys.getModulationState().currentFrame.transpositionCents).toBe(500);
    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(0, {
      channel: 9,
      note: 60,
    });
    expect(hexOn).toHaveBeenCalledWith(
      new Point(0, 0),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      { liveInputAddress: null },
    );
  });

  it("still follows the modulated nearest degree in scale mode when moveable-do is enabled", () => {
    const keys = createKeys(
      {
        modulation_style: "moveable_do",
      },
      { target: "scale" },
      {},
      [
        {
          sourceDegree: 0,
          targetDegree: 5,
          strategy: "retune_surface_to_source",
          count: 1,
          transpositionDeltaCents: 500,
        },
      ],
    );
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 500,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.controller = {
      resolveScaleInputPitchCents: vi.fn(() => 500),
    };
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(5, 0));

    keys.midinoteOn(makeMidiEvent(60, 9));

    expect(keys.getModulationState().currentFrame.transpositionCents).toBe(500);
    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(5, {
      channel: 9,
      note: 60,
    });
  });

  it("rescales held Continuum bends across all four built-in outputs, including zero", () => {
    const voices = [];
    const layers = ["sample", "dsf", "mts", "osc"].map(family => ({ family,
      makeHex: (coords, cents) => {
        const hex = { coords, cents, release: false, noteOn: vi.fn(), noteOff: vi.fn(),
          retune: vi.fn(function (value) { this.cents = value; }) };
        voices.push(hex);
        return hex;
      } }));
    const keys = createKeys({}, { target: "scale", mpeInput: true, scaleBendRange: 96,
      hakenXGlideMode: "pitch_bending" }, create_composite_synth(layers));
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keys._scaleModePreBend.set(9, 8192);
    keys._mpeInputBendByChannel.set(9, 8192);
    keys.midinoteOn(makeMidiEvent(60, 9));
    const entry = keys.state.activeMidiByChannel.get(9);
    const base = entry.hex._baseCents;
    keys._applyMpePitchBend(entry, 9, 9216);
    expect(voices).toHaveLength(4);
    for (const voice of voices) expect(voice.retune.mock.calls.at(-1)[0]).toBeCloseTo(base + 1200);
    keys.updateInputRuntime({ ...keys.inputRuntime, scaleBendRange: 48 });
    for (const voice of voices) expect(voice.retune.mock.calls.at(-1)[0]).toBeCloseTo(base + 600);
    keys.updateInputRuntime({ ...keys.inputRuntime, scaleBendRange: 0 });
    for (const voice of voices) {
      expect(voice.retune.mock.calls.at(-1)[0]).toBeCloseTo(base);
      expect(voice.noteOn).toHaveBeenCalledOnce();
    }
  });

  it("uses the dedicated MPE pitch-bend semitone range when resolving pre-bent MPE nearest-scale note-ons", () => {
    const keys = createKeys(
      {},
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 12,
        bendRange: "4/1",
      },
    );
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 600,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(-3, 0));
    keys._scaleModePreBend.set(9, 12288);

    keys.midinoteOn(makeMidiEvent(60, 9));

    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(-3, {
      channel: 9,
      note: 60,
    });
    expect(hexOn).toHaveBeenCalledWith(
      new Point(-3, 0),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      {
        liveInputAddress: {
          channel: 9,
          note: 60,
        },
      },
    );
  });

  it("anchors Continuum nearest-scale bend at the snapped onset note instead of reapplying absolute bend from center", () => {
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {},
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "2/1",
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(-3, 0));
    keys._scaleModePreBend.set(9, 12288);
    keys._mpeInputBendByChannel.set(9, 12288);

    keys.midinoteOn(makeMidiEvent(60, 9));

    const hex = makeHex.mock.results[0].value;
    expect(hex.retune).not.toHaveBeenCalled();
    expect(hex._scaleModeBendAnchor14).toBe(12288);

    // bend14=13312, anchor=12288 → norm=(13312-12288)/8192=0.125
    // scaleFactor=1 (default), shaping=0 → bentCents = baseCents + 0.125 * 4800 = baseCents + 600
    const entry = keys.state.activeMidiByChannel.get(9);
    const baseCents = hex._baseCents ?? hex.cents;
    keys._applyMpePitchBend(entry, 9, 13312);
    expect(hex.retune).toHaveBeenCalledTimes(1);
    expect(hex.retune.mock.calls[0][0]).toBeCloseTo(baseCents + 600, 5);
    expect(hex.retune.mock.calls[0][1]).toBe(true);
  });

  it("chooses an alternate visible coord for a new Continuum pitch-bending touch when the preferred coord is already held by another channel", () => {
    const makeHex = vi.fn((coords) => ({
      coords,
      cents: 0,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
    }));
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    const preferred = new Point(0, 0);
    const alternate = new Point(4, 0);
    keys.coordResolver.coordForSteps = vi.fn(() => preferred);
    keys.coordResolver.stepsToFullyVisibleCoords = vi.fn(() => [preferred, alternate]);
    keys.coordResolver.stepsToVisibleCoords = vi.fn(() => [preferred, alternate]);
    keys.coordResolver._displayScreen = vi.fn((coords) => ({ x: coords.x, y: coords.y }));
    keys.state.activeMidi.set(60 + 128 * (6 - 1), {
      coords: preferred,
      release: false,
      _inputChannel: 6,
    });

    keys.midinoteOn(makeMidiEvent(60, 3));

    expect(makeHex).toHaveBeenCalledTimes(1);
    expect(makeHex.mock.calls[0][0]).toEqual(alternate);
  });

  it("holds the tuned attack during suppression then resumes discrete raster crossings", () => {
    const keys = createKeys(
      {},
      { target: "scale", mpeInput: true, hakenXGlideMode: "raster_to_notes" },
    );
    keys.controller = { id: "hakenaudio" };
    const retune = vi.fn();
    const entry = {
      hex: {
        release: false,
        cents: 0,
        _baseCents: 0,
        _rasterAttackSuppressionUntil: Date.now() + 80,
        retune,
      },
      baseCents: 0,
    };
    const raster = vi.spyOn(keys, "_hakenRasterBend").mockImplementation(() => {});
    const prime = vi.spyOn(keys, "_primeHakenRasterModeEntry").mockImplementation(() => {});
    keys._applyMpePitchBend(entry, 2, 8192);
    expect(retune).not.toHaveBeenCalled();
    expect(raster).not.toHaveBeenCalled();
    entry.hex._rasterAttackSuppressionUntil = Date.now() - 1;
    keys._applyMpePitchBend(entry, 2, 8192);
    expect(prime).not.toHaveBeenCalled();
    expect(raster).toHaveBeenCalledTimes(1);
    keys._applyMpePitchBend(entry, 2, 8192);
    expect(prime).not.toHaveBeenCalled();
    expect(raster).toHaveBeenCalledTimes(2);
  });

  it("routes Continuum raster X glide through discrete retrigger handling instead of continuous retune", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
      },
    );
    keys.controller = { id: "hakenaudio" };
    const entry = {
      hex: {
        release: false,
      },
      baseCents: 0,
    };
    const rasterSpy = vi.spyOn(keys, "_hakenRasterBend").mockImplementation(() => {});

    keys._applyMpePitchBend(entry, 9, 12288);

    expect(rasterSpy).toHaveBeenCalledTimes(1);
    expect(rasterSpy).toHaveBeenCalledWith(entry, 9, 12288, true);
  });

  it("derives Continuum raster nearest-scale retriggers from absolute incoming note plus bend", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        scaleBendRange: 48,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    const newHex = {
      coords: new Point(12, 0),
      cents: 1200,
      _baseCents: 1200,
      release: false,
    };
    keys.hexOn = vi.fn(() => newHex);
    const baseHz = 440 * Math.pow(2, (60 - 69) / 12);
    const pitchCentsSpy = vi
      .spyOn(keys, "_resolveScaleInputPitchCents")
      .mockImplementation((_channel, _note, fallbackPitchHz) => {
        expect(fallbackPitchHz).toBeCloseTo(baseHz * 2, 8);
        return 1200;
      });

    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 99999,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _lastAftertouch: 127,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    // With a 48-semitone MPE bend range, +12 semitones corresponds to val14=10240.
    keys._hakenRasterBend(entry, 5, 10240, true);

    expect(pitchCentsSpy).toHaveBeenCalledTimes(1);
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(keys.hexOn.mock.calls[0][0]).toEqual(new Point(12, 0));
    expect(keys.state.activeMidi.get(60)).toBe(newHex);
  });

  it("uses continuous Continuum X bend in nearest-scale raster mode so non-12edo degrees can be selected", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: [0, 30, 130],
        equivSteps: 3,
        equivInterval: 1200,
      },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        scaleBendRange: 12,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    vi.spyOn(keys, "_resolveScaleInputPitchCents").mockReturnValue(70);
    const newHex = {
      coords: new Point(1, 0),
      cents: 30,
      _baseCents: 30,
      release: false,
    };
    keys.hexOn = vi.fn(() => newHex);

    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _lastAftertouch: 127,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    // About +70 cents with a 12-semitone bend range.
    // Continuous pitch should snap to scale degree 30c (step 1),
    // whereas semitone rounding would incorrectly jump to 130c (step 2).
    keys._hakenRasterBend(entry, 5, 8670, true);

    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(1, {
      channel: 5,
      note: 60,
    });
    expect(keys.hexOn.mock.calls[0][0]).toEqual(new Point(1, 0));
    expect(keys.state.activeMidi.get(60)).toBe(newHex);
  });

  it("snaps Continuum nearest-scale raster onset to the nearest allowed filter degree", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: [0, 100, 210, 330, 500],
        equivSteps: 5,
        equivInterval: 1200,
      },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,3",
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    vi.spyOn(keys, "_resolveScaleInputPitchCents").mockReturnValue(210);
    const hex = {
      coords: new Point(3, 0),
      cents: 330,
      _baseCents: 330,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
    };
    keys.hexOn = vi.fn(() => hex);
    keys.hexCoordsToCents = vi.fn((coords) => [coords.x * 110, 0, coords.x]);

    keys.midinoteOn(makeMidiEvent(60, 5));

    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(3, {
      channel: 5,
      note: 60,
    });
    expect(hex._rasterOnsetSteps).toBe(3);
    expect(hex._rasterSteps).toBe(3);
  });

  it("applies the Continuum raster filter to a Rastered Attack + Pitch Bend onset", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: [0, 100, 210, 330, 500],
        equivSteps: 5,
        equivInterval: 1200,
      },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "pitch_bending",
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,3",
        hakenApplyRasterInPitchBending: true,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    vi.spyOn(keys, "_resolveScaleInputPitchCents").mockReturnValue(210);
    const hex = {
      coords: new Point(3, 0),
      cents: 330,
      _baseCents: 330,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
    };
    keys.hexOn = vi.fn(() => hex);
    keys.hexCoordsToCents = vi.fn((coords) => [coords.x * 105, 0, coords.x]);

    keys.midinoteOn(makeMidiEvent(60, 5));

    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(3, {
      channel: 5,
      note: 60,
    });
    expect(hex._rasterOnsetSteps).toBe(3);
  });

  it("applies the Continuum raster filter to a Hex Layout Rastered Attack + Pitch Bend onset", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: [0, 100, 210, 330, 500],
        equivSteps: 5,
        equivInterval: 1200,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "pitch_bending",
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,3",
        hakenApplyRasterInPitchBending: true,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.coordResolver.noteToSteps = vi.fn(() => 2);
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    keys.hexCoordsToCents = vi.fn((coords) => [coords.x * 105, 0, coords.x]);
    const hex = {
      coords: new Point(3, 0),
      cents: 330,
      _baseCents: 330,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
    };
    keys.hexOn = vi.fn(() => hex);

    keys.midinoteOn(makeMidiEvent(60, 5));

    expect(keys.coordResolver.coordForSteps).toHaveBeenLastCalledWith(3, {
      channel: 5,
      note: 60,
      rawChannel: 5,
    });
    expect(keys.hexOn.mock.calls[0][0]).toEqual(new Point(3, 0));
    expect(hex._rasterOnsetSteps).toBe(3);
  });

  it("does not apply the raster filter in pitch-bending mode when its option is disabled", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: [0, 100, 210, 330, 500],
        equivSteps: 5,
        equivInterval: 1200,
      },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "pitch_bending",
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,3",
        hakenApplyRasterInPitchBending: false,
        hakenShapeXGlideToRaster: true,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    vi.spyOn(keys, "_resolveScaleInputPitchCents").mockReturnValue(210);
    const hex = {
      coords: new Point(2, 0),
      cents: 210,
      _baseCents: 210,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
    };
    keys.hexOn = vi.fn(() => hex);
    keys.hexCoordsToCents = vi.fn((coords) => [coords.x * 105, 0, coords.x]);

    keys.midinoteOn(makeMidiEvent(60, 5));

    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(2, {
      channel: 5,
      note: 60,
    });
    expect(hex._rasterOnsetSteps).toBe(2);
  });

  it("skips disallowed Continuum raster filter degrees without retriggering intermediate notes", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        hakenRasterThrottleMs: 0,
        hakenRasterStability: 0,
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,4",
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    const newHex = {
      coords: new Point(4, 0),
      cents: 400,
      _baseCents: 400,
      release: false,
    };
    keys.hexOn = vi.fn(() => newHex);

    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _lastAftertouch: 127,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      _rasterStartedAt: Date.now() - 100,
      _rasterLastTriggerAt: Date.now() - 100,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    // +1 semitone would normally raster to degree 1, but degree 1 is filtered out.
    keys._hakenRasterBend(entry, 5, 8363, false);
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(keys.state.activeMidi.get(60)).toBe(oldHex);

    // +4 semitones reaches the next allowed degree and retriggers directly there.
    keys._hakenRasterBend(entry, 5, 8875, false);
    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(4, {
      channel: 5,
      note: 60,
    });
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(keys.hexOn.mock.calls[0][0]).toEqual(new Point(4, 0));
    expect(keys.state.activeMidi.get(60)).toBe(newHex);
  });

  it.each(["hex_layout", "scale"])("attacks at the tuned raster pitch with the Continuum pedal already down (%s)", target => {
    const pitches = [];
    const makeHex = (coords, cents) => ({
      coords, cents, release: false,
      retune(value) { this.cents = value; },
      noteOn() { pitches.push(this.cents); },
      noteOff: vi.fn(),
    });
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      { target, mpeInput: true, hakenXGlideMode: "pitch_bending" },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    keys._setHakenPedalGlideFlip(true);
    const channel = 3;
    const bend = 8230;
    keys._mpeInputBendByChannel.set(channel, bend);
    keys._scaleModePreBend.set(channel, bend);
    keys.midinoteOn(makeMidiEvent(67, channel));
    const hex = keys.state.activeMidiByChannel.get(channel).hex;
    const [rasterCents] = keys.hexCoordsToCents(hex.coords);
    expect(pitches).toEqual([rasterCents]);
    expect(hex.cents).toBe(rasterCents);
    expect(keys._mpeInputBendByChannel.get(channel)).toBe(bend);
  });

  it.each([false, true])("keeps repeated G attacks a pure fifth above a held C (pedal flip: %s)", flip => {
    const fifth = 1200 * Math.log2(3 / 2);
    const scale = [...edo12];
    scale[7] = fifth;
    const attacks = [];
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio", scale, fundamental: 440 * 2 ** (-9 / 12) },
      { target: "scale", mpeInput: true, hakenXGlideMode: flip ? "pitch_bending" : "raster_to_notes",
        hakenRasterAttackSuppressionMs: 80 },
      { makeHex: (coords, cents) => ({
        coords, cents, release: false, retune(value) { this.cents = value; },
        noteOn() { attacks.push(this.cents); }, noteOff() { this.release = true; },
      }) },
    );
    keys.controller = { id: "hakenaudio" };
    keys.midinoteOn(makeMidiEvent(60, 2));
    const c = keys.state.activeMidiByChannel.get(2).hex;
    if (flip) keys._setHakenPedalGlideFlip(true);
    for (const bend of [8192, 8220, 8164]) {
      keys._mpeInputBendByChannel.set(3, bend);
      keys._scaleModePreBend.set(3, bend);
      keys.midinoteOn(makeMidiEvent(67, 3));
      const g = keys.state.activeMidiByChannel.get(3);
      expect(attacks.at(-1) - c.cents).toBeCloseTo(fifth, 8);
      keys._applyMpePitchBend(g, 3, bend + 12);
      expect(g.hex.cents - c.cents).toBeCloseTo(fifth, 8);
      keys.midinoteOff(makeMidiEvent(67, 3));
    }
  });

  it("uses Space for sustain without changing Continuum glide mode or its pedal flip", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      { target: "hex_layout", mpeInput: true, hakenXGlideMode: "pitch_bending" },
    );
    keys.controller = { id: "hakenaudio" };
    const event = { code: "Space", preventDefault: vi.fn() };
    keys.onKeyDown(event);
    expect(keys.state.sustain).toBe(true);
    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("pitch_bending");
    keys._setHakenPedalGlideFlip(true);
    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("raster_to_notes");
    keys.onKeyUp(event);
    expect(keys.state.sustain).toBe(false);
    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("raster_to_notes");
    keys._setHakenPedalGlideFlip(false);
    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("pitch_bending");
  });

  it("preserves an active Continuum pedal raster flip across live raster parameter updates", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "pitch_bending",
        hakenRasterThrottleMs: 35,
        hakenRasterStability: 50,
        hakenNoteOffDelay: 45,
      },
    );
    keys.controller = { id: "hakenaudio" };
    const bendSpy = vi.spyOn(keys, "_applyMpePitchBend").mockImplementation(() => {});
    const hex = {
      coords: new Point(2, 0),
      cents: 200,
      release: false,
    };
    const entry = { hex, baseCents: 200, hexes: new Set([hex]) };
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 10240);
    keys.midiin_data = { id: "input-1" };

    keys._setHakenPedalGlideFlip(true);
    bendSpy.mockClear();

    const nextRuntime = {
      ...keys.inputRuntime,
      hakenRasterThrottleMs: 60,
      hakenRasterStability: 75,
      hakenNoteOffDelay: 55,
    };
    keys.updateInputRuntime(nextRuntime, {
      hakenaudio_raster_throttle_ms: 60,
      hakenaudio_raster_stability: 75,
      hakenaudio_note_off_delay: 55,
    });

    expect(keys.inputRuntime.hakenPedalGlideFlip).toBe(true);
    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("raster_to_notes");
    expect(bendSpy).toHaveBeenCalledWith(entry, 5, 10240);
  });

  it("reanchors Continuum nearest-scale glide to the current rastered note when leaving raster mode", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: [0, 100, 300, 610],
        equivSteps: 4,
        equivInterval: 1200,
      },
      {
        target: "scale",
        mpeInput: true,
        hakenXGlideMode: "pitch_bending",
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.inputRuntime.hakenPedalGlideFlip = true;
    const hex = {
      coords: new Point(3, 0),
      cents: 300,
      _baseCents: 300,
      _notePlayed: 69,
      _rasterOnsetSteps: 0,
      _rasterSteps: 2,
      _scaleModeBendAnchor14: 8192,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex, baseCents: 300, hexes: new Set([hex]) };
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 8704);
    keys.hexCoordsToCents = vi.fn(() => [300, 0, 2]);

    keys._setHakenPedalGlideFlip(false);

    expect(keys.inputRuntime.hakenPedalGlideFlip).toBe(false);
    expect(hex._scaleModeBendAnchor14).toBe(8704);
    expect(hex._continuumPitchAnchor14).toBe(8704);
    expect(hex._continuumPitchAnchorSteps).toBe(2);
    expect(hex.retune).not.toHaveBeenCalled();
  });

  it("reanchors Continuum hex-layout glide to the current rastered note when leaving raster mode", () => {
    const irregularScale = [0, 70, 300, 610];
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: irregularScale,
        equivSteps: irregularScale.length,
        equivInterval: 1200,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 4,
        hakenXGlideMode: "pitch_bending",
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.inputRuntime.hakenPedalGlideFlip = true;
    const hex = {
      coords: new Point(1, 0),
      cents: 300,
      _baseCents: 300,
      _rasterOnsetSteps: 0,
      _rasterSteps: 2,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex, baseCents: 300, hexes: new Set([hex]) };
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 12288); // current rastered note is already offset
    keys.hexCoordsToCents = vi.fn(() => [300, 0, 2]);

    keys._setHakenPedalGlideFlip(false);

    expect(keys.inputRuntime.hakenPedalGlideFlip).toBe(false);
    expect(hex._continuumPitchAnchor14).toBe(12288);
    expect(hex._continuumPitchAnchorSteps).toBe(2);
    expect(hex.retune).not.toHaveBeenCalled();
  });

  it("hands off Continuum Rastered Attack + Pitch Bend into Rastered Notes without snapping before the next raster center", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midiin_scale_bend_range: 4,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 4,
        hakenXGlideMode: "pitch_bending",
        hakenRasterStability: 0,
      },
    );
    keys.controller = { id: "hakenaudio" };
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex: oldHex, baseCents: 0, hexes: new Set([oldHex]) };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 9000);
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    keys.coordResolver.rememberCoordsForInputAddress = vi.fn();
    const newHex = {
      coords: new Point(1, 0),
      cents: 100,
      _baseCents: 100,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    keys.hexOn = vi.fn(() => newHex);

    keys._setHakenPedalGlideFlip(true);

    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("raster_to_notes");
    expect(oldHex._continuumRasterPendingHandoff).toBe(true);
    expect(oldHex.noteOff).not.toHaveBeenCalled();
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.retune).toHaveBeenCalledTimes(0);

    keys._applyMpePitchBend(entry, 5, 9800);

    expect(oldHex.noteOff).not.toHaveBeenCalled();
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.retune).toHaveBeenCalledTimes(1);
    expect(oldHex.retune.mock.calls[0][0]).toBeCloseTo(
      computeContinuumPitchBendCents(keys, entry, 5, 9800),
      5,
    );

    keys._applyMpePitchBend(entry, 5, 10240);

    expect(oldHex.noteOff).toHaveBeenCalled();
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(newHex._continuumRasterPendingHandoff).toBe(false);
    expect(newHex._rasterSteps).toBe(1);
  });

  it("continues Continuum glide through filtered degrees when entering raster mode", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midiin_scale_bend_range: 8,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 8,
        hakenXGlideMode: "pitch_bending",
        hakenRasterStability: 0,
        hakenRasterThrottleMs: 0,
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,4",
        hakenXGlideShaping: 0,
      },
    );
    keys.controller = { id: "hakenaudio" };
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex: oldHex, baseCents: 0, hexes: new Set([oldHex]) };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 9000);
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    keys.coordResolver.rememberCoordsForInputAddress = vi.fn();
    const newHex = {
      coords: new Point(4, 0),
      cents: 400,
      _baseCents: 400,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    keys.hexOn = vi.fn(() => newHex);

    keys._setHakenPedalGlideFlip(true);
    keys._applyMpePitchBend(entry, 5, 9800);

    expect(oldHex.noteOff).not.toHaveBeenCalled();
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.retune).toHaveBeenCalledTimes(1);

    keys._applyMpePitchBend(entry, 5, 12288);

    expect(oldHex.noteOff).toHaveBeenCalled();
    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(keys.hexOn.mock.calls[0][0]).toEqual(new Point(4, 0));
    expect(newHex._rasterSteps).toBe(4);
  });

  it("does not snap back to a filtered raster degree already passed before entering raster mode", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midiin_scale_bend_range: 8,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 8,
        hakenXGlideMode: "pitch_bending",
        hakenRasterStability: 0,
        hakenRasterThrottleMs: 0,
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,4,6",
      },
    );
    keys.controller = { id: "hakenaudio" };
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex: oldHex, baseCents: 0, hexes: new Set([oldHex]) };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 12600);
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    keys.coordResolver.rememberCoordsForInputAddress = vi.fn();
    const newHex = {
      coords: new Point(6, 0),
      cents: 600,
      _baseCents: 600,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    keys.hexOn = vi.fn(() => newHex);

    keys._setHakenPedalGlideFlip(true);
    expect(oldHex._continuumRasterEntryTargetFloat).toBeCloseTo(
      applyContinuumPitchShape(8 * ((12600 - 8192) / 8192), keys.inputRuntime),
      5,
    );
    keys._applyMpePitchBend(entry, 5, 13000);

    expect(oldHex.noteOff).not.toHaveBeenCalled();
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.retune).toHaveBeenCalledTimes(1);

    keys._applyMpePitchBend(entry, 5, 14336);

    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(keys.hexOn.mock.calls[0][0]).toEqual(new Point(6, 0));
    expect(newHex._rasterSteps).toBe(6);
  });

  it("retargets Continuum raster entry after glide direction changes before rastering", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midiin_scale_bend_range: 8,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 8,
        hakenXGlideMode: "pitch_bending",
        hakenRasterStability: 0,
        hakenRasterThrottleMs: 0,
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,4",
      },
    );
    keys.controller = { id: "hakenaudio" };
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex: oldHex, baseCents: 0, hexes: new Set([oldHex]) };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 11264);
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    keys.coordResolver.rememberCoordsForInputAddress = vi.fn();
    const newHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    keys.hexOn = vi.fn(() => newHex);

    keys._setHakenPedalGlideFlip(true);
    keys._applyMpePitchBend(entry, 5, 12000);

    expect(keys.hexOn).not.toHaveBeenCalled();

    keys._applyMpePitchBend(entry, 5, 7000);

    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex._continuumRasterPendingHandoff).toBe(false);
    const retuneCount = oldHex.retune.mock.calls.length;

    keys._applyMpePitchBend(entry, 5, 6500);

    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.retune).toHaveBeenCalledTimes(retuneCount);
  });

  it("cancels Continuum entry handoff smoothly when the pedal is released before rastering", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midiin_scale_bend_range: 8,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 8,
        hakenXGlideMode: "pitch_bending",
        hakenRasterStability: 0,
        hakenRasterThrottleMs: 0,
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,4",
      },
    );
    keys.controller = { id: "hakenaudio" };
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex: oldHex, baseCents: 0, hexes: new Set([oldHex]) };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 9800);
    keys.hexOff = vi.fn();
    keys.hexOn = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));

    keys._setHakenPedalGlideFlip(true);
    expect(oldHex._continuumRasterPendingHandoff).toBe(true);

    keys._setHakenPedalGlideFlip(false);

    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("pitch_bending");
    expect(oldHex._continuumRasterPendingHandoff).toBe(false);
    expect(oldHex._continuumRasterPendingExitHandoff).toBe(false);
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.noteOff).not.toHaveBeenCalled();
    expect(oldHex.retune).toHaveBeenCalledTimes(1);
    expect(oldHex.retune.mock.calls[0][0]).toBeCloseTo(
      computeContinuumPitchBendCents(keys, entry, 5, 9800),
      5,
    );
  });

  it("keeps filtered Continuum raster active after pedal release until the next allowed raster point", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midiin_scale_bend_range: 8,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 8,
        hakenXGlideMode: "pitch_bending",
        hakenPedalGlideFlip: true,
        hakenRasterStability: 0,
        hakenRasterThrottleMs: 0,
        hakenRasterFilterMode: "filter",
        hakenRasterFilter: "0,4",
      },
    );
    keys.controller = { id: "hakenaudio" };
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex: oldHex, baseCents: 0, hexes: new Set([oldHex]) };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 9216);
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    keys.coordResolver.rememberCoordsForInputAddress = vi.fn();
    const newHex = {
      coords: new Point(4, 0),
      cents: 400,
      _baseCents: 400,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    keys.hexOn = vi.fn(() => newHex);

    keys._setHakenPedalGlideFlip(false);

    expect(resolveHakenXGlideMode(keys.inputRuntime)).toBe("pitch_bending");
    expect(oldHex._continuumRasterPendingExitHandoff).toBe(true);
    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.retune).not.toHaveBeenCalled();

    keys._applyMpePitchBend(entry, 5, 12288);

    expect(keys.hexOn).toHaveBeenCalledTimes(1);
    expect(newHex._continuumRasterPendingExitHandoff).toBe(false);
    expect(newHex._continuumPitchAnchor14).toBe(12288);
    expect(newHex._continuumPitchAnchorSteps).toBe(4);

    keys._applyMpePitchBend(entry, 5, 13312);

    expect(newHex.retune).toHaveBeenCalledTimes(1);
  });

  it("keeps Continuum entry handoff continuous through the current center before retriggering", () => {
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midiin_scale_bend_range: 4,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 4,
        hakenXGlideMode: "pitch_bending",
        hakenRasterStability: 0,
      },
    );
    keys.controller = { id: "hakenaudio" };
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      release: false,
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    };
    const entry = { hex: oldHex, baseCents: 0, hexes: new Set([oldHex]) };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    keys._mpeInputBendByChannel.set(5, 9000);
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn((steps) => new Point(steps, 0));
    keys.coordResolver.rememberCoordsForInputAddress = vi.fn();
    keys.hexOn = vi.fn();

    keys._setHakenPedalGlideFlip(true);
    keys._applyMpePitchBend(entry, 5, 8500);

    expect(oldHex.retune).toHaveBeenCalledTimes(1);
    expect(oldHex.retune.mock.calls[0][0]).toBeGreaterThan(0);

    keys._applyMpePitchBend(entry, 5, 8192);

    expect(oldHex.retune).toHaveBeenCalledTimes(2);
    expect(oldHex.retune.mock.calls[1][0]).toBeCloseTo(0, 5);

    keys._applyMpePitchBend(entry, 5, 8100);

    expect(oldHex.retune).toHaveBeenCalledTimes(2);
    expect(oldHex.noteOff).not.toHaveBeenCalled();
    expect(keys.hexOn).not.toHaveBeenCalled();
  });

  it("varies Continuum raster retrigger velocities around onset attack according to current pressure", () => {
    const makeEntry = () => {
      const oldHex = {
        coords: new Point(0, 0),
        cents: 0,
        _baseCents: 0,
        _notePlayed: 60,
        _velocityPlayed: 96,
        _lastAftertouch: 40,
        _pressureSeenSinceOnset: true,
        _rasterOnsetSteps: 0,
        _rasterSteps: 0,
        noteOff: vi.fn(),
        release: false,
      };
      return {
        oldHex,
        entry: {
          hex: oldHex,
          baseCents: oldHex._baseCents,
          hexes: new Set([oldHex]),
        },
      };
    };

    const keysFlat = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        scaleBendRange: 48,
        hakenPressureVelocity: 0,
      },
    );
    keysFlat.controller = { id: "hakenaudio" };
    keysFlat.noteOff = vi.fn();
    keysFlat.hexOff = vi.fn();
    keysFlat.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const flatNewHex = { coords: new Point(1, 0), cents: 100, _baseCents: 100, release: false };
    keysFlat.hexOn = vi.fn(() => flatNewHex);
    const { oldHex: oldHexFlat, entry: entryFlat } = makeEntry();
    keysFlat.state.activeMidi.set(60, oldHexFlat);
    keysFlat.state.activeMidiByChannel.set(5, entryFlat);

    keysFlat._hakenRasterBend(entryFlat, 5, 9045, false);

    expect(keysFlat.noteOff).toHaveBeenCalledWith(oldHexFlat, 96);
    expect(keysFlat.hexOn.mock.calls[0][2]).toBe(96);

    const keysPressure = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        scaleBendRange: 48,
        hakenPressureVelocity: 127,
      },
    );
    keysPressure.controller = { id: "hakenaudio" };
    keysPressure.noteOff = vi.fn();
    keysPressure.hexOff = vi.fn();
    keysPressure.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const pressureNewHex = {
      coords: new Point(1, 0),
      cents: 100,
      _baseCents: 100,
      release: false,
    };
    keysPressure.hexOn = vi.fn(() => pressureNewHex);
    const { oldHex: oldHexPressure, entry: entryPressure } = makeEntry();
    keysPressure.state.activeMidi.set(60, oldHexPressure);
    keysPressure.state.activeMidiByChannel.set(5, entryPressure);

    keysPressure._hakenRasterBend(entryPressure, 5, 9045, false);

    expect(keysPressure.noteOff).toHaveBeenCalledWith(oldHexPressure, 40);
    expect(keysPressure.hexOn.mock.calls[0][2]).toBe(40);
  });

  it("keeps Continuum raster retrigger velocity at the raw onset attack until this touch has received pressure", () => {
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _lastAftertouch: 0,
      _pressureSeenSinceOnset: false,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        scaleBendRange: 48,
        hakenPressureVelocity: 127,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const newHex = { coords: new Point(1, 0), cents: 100, _baseCents: 100, release: false };
    keys.hexOn = vi.fn(() => newHex);
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    keys._hakenRasterBend(entry, 5, 9045, false);

    expect(keys.noteOff).toHaveBeenCalledWith(oldHex, 96);
    expect(keys.hexOn.mock.calls[0][2]).toBe(96);
  });

  it("primes fresh per-channel Continuum Y/Z onto a new note onset", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      { target: "hex_layout", mpeInput: true },
    );
    keys.controller = { id: "hakenaudio" };
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    const hex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
      aftertouch: vi.fn(),
      cc74: vi.fn(),
    };
    keys.hexOn = vi.fn(() => hex);
    const applyAftertouchSpy = vi.spyOn(keys, "_applyPolyAftertouch");
    const applyCc74Spy = vi.spyOn(keys, "_applyTimbreCC74");
    const now = Date.now();
    keys._mpeInputAftertouchByChannel.set(5, { value: 88, time: now });
    keys._mpeInputCC74ByChannel.set(5, { value: 17, time: now });

    keys.midinoteOn(makeMidiEvent(60, 5));

    expect(applyAftertouchSpy).toHaveBeenCalledWith(hex, 88);
    expect(applyCc74Spy).toHaveBeenCalledWith(hex, 17);
    expect(hex._pressureSeenSinceOnset).toBe(true);
  });

  it("does not prime stale per-channel Continuum Y/Z onto a new note onset", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      { target: "hex_layout", mpeInput: true },
    );
    keys.controller = { id: "hakenaudio" };
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    const hex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
      aftertouch: vi.fn(),
      cc74: vi.fn(),
    };
    keys.hexOn = vi.fn(() => hex);
    const applyAftertouchSpy = vi.spyOn(keys, "_applyPolyAftertouch");
    const applyCc74Spy = vi.spyOn(keys, "_applyTimbreCC74");
    const staleTime = Date.now() - 500;
    keys._mpeInputAftertouchByChannel.set(5, { value: 88, time: staleTime });
    keys._mpeInputCC74ByChannel.set(5, { value: 17, time: staleTime });

    keys.midinoteOn(makeMidiEvent(60, 5));

    expect(applyAftertouchSpy).not.toHaveBeenCalledWith(hex, 88);
    expect(applyCc74Spy).not.toHaveBeenCalledWith(hex, 17);
    expect(hex._pressureSeenSinceOnset).toBe(false);
  });

  it("holds auto-generated Continuum raster notes only until the configured minimum duration is reached", () => {
    vi.useFakeTimers();
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        hakenNoteOffDelay: 40,
        hakenRasterThrottleMs: 0,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const newHex = { coords: new Point(1, 0), cents: 100, _baseCents: 100, release: false };
    keys.hexOn = vi.fn(() => newHex);
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60 + 128 * 4,
      _velocityPlayed: 96,
      _lastAftertouch: 127,
      _rasterStartedAt: Date.now(),
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    keys._hakenRasterBend(entry, 5, 9045, false);

    expect(oldHex.noteOff).not.toHaveBeenCalled();
    vi.advanceTimersByTime(39);
    expect(oldHex.noteOff).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(oldHex.noteOff).toHaveBeenCalledWith(96);
  });

  it("suppresses Continuum raster retriggers until the minimum retrigger interval has elapsed", () => {
    vi.useFakeTimers();
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        hakenRasterThrottleMs: 50,
        hakenRasterStability: 0,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const newHex = { coords: new Point(1, 0), cents: 100, _baseCents: 100, release: false };
    keys.hexOn = vi.fn(() => newHex);
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterStartedAt: Date.now(),
      _rasterLastTriggerAt: Date.now(),
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    keys._hakenRasterBend(entry, 5, 9045, false);

    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.noteOff).not.toHaveBeenCalled();

    vi.advanceTimersByTime(51);
    keys._hakenRasterBend(entry, 5, 9045, false);

    expect(keys.hexOn).toHaveBeenCalledTimes(1);
  });

  it("adds hysteresis so small Continuum raster boundary flutter does not retrigger adjacent notes", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        hakenRasterThrottleMs: 0,
        hakenRasterStability: 50,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const newHex = { coords: new Point(1, 0), cents: 100, _baseCents: 100, release: false };
    keys.hexOn = vi.fn(() => newHex);
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _rasterStartedAt: Date.now() - 100,
      _rasterLastTriggerAt: Date.now() - 100,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    keys._hakenRasterBend(entry, 5, 8294, false);

    expect(keys.hexOn).not.toHaveBeenCalled();
    expect(oldHex.noteOff).not.toHaveBeenCalled();
  });

  it("releases an auto-generated Continuum raster note immediately once it has already satisfied the minimum duration", () => {
    vi.useFakeTimers();
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        hakenNoteOffDelay: 40,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const newHex = { coords: new Point(1, 0), cents: 100, _baseCents: 100, release: false };
    keys.hexOn = vi.fn(() => newHex);
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60 + 128 * 4,
      _velocityPlayed: 96,
      _lastAftertouch: 127,
      _rasterStartedAt: Date.now(),
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    vi.advanceTimersByTime(50);
    keys._hakenRasterBend(entry, 5, 9045, false);

    expect(oldHex.noteOff).toHaveBeenCalledWith(96);
  });

  it("flushes pending Continuum raster auto-releases immediately when a real note-off arrives", () => {
    vi.useFakeTimers();
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
        hakenNoteOffDelay: 100,
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const newHex = {
      coords: new Point(1, 0),
      cents: 100,
      _baseCents: 100,
      noteOff: vi.fn(),
      release: false,
    };
    keys.hexOn = vi.fn(() => newHex);
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60 + 128 * 4,
      _velocityPlayed: 96,
      _lastAftertouch: 127,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60 + 128 * 4, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);
    const actualCurrentHex = {
      coords: new Point(1, 0),
      cents: 100,
      _baseCents: 100,
      noteOff: vi.fn(),
      release: false,
    };

    keys._hakenRasterBend(entry, 5, 9045, false);

    keys.state.activeMidi.set(60 + 128 * 4, actualCurrentHex);
    keys.state.activeMidiByChannel.set(5, {
      hex: actualCurrentHex,
      baseCents: 100,
      hexes: new Set([actualCurrentHex]),
    });
    keys.noteOff = vi.fn();

    keys.midinoteOff(makeMidiEvent(60, 5, 96, 55));

    expect(oldHex.noteOff).toHaveBeenCalledWith(96);
    expect(actualCurrentHex.noteOff).not.toHaveBeenCalled();
    expect(keys.noteOff).toHaveBeenCalledWith(actualCurrentHex, 55);
    vi.advanceTimersByTime(100);
    expect(oldHex.noteOff).toHaveBeenCalledTimes(1);
  });

  it("applies current Continuum Y and Z expression immediately to raster retriggered notes", () => {
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "hex_layout",
        mpeInput: true,
        hakenXGlideMode: "raster_to_notes",
      },
    );
    keys.controller = { id: "hakenaudio" };
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    const aftertouch = vi.fn();
    const polyTimbre = vi.fn();
    const newHex = {
      coords: new Point(1, 0),
      cents: 100,
      _baseCents: 100,
      release: false,
      aftertouch,
      polyTimbre,
    };
    keys.hexOn = vi.fn(() => newHex);
    const oldHex = {
      coords: new Point(0, 0),
      cents: 0,
      _baseCents: 0,
      _notePlayed: 60,
      _velocityPlayed: 96,
      _lastAftertouch: 53,
      _lastCC74: 91,
      _rasterOnsetSteps: 0,
      _rasterSteps: 0,
      noteOff: vi.fn(),
      release: false,
    };
    const entry = {
      hex: oldHex,
      baseCents: oldHex._baseCents,
      hexes: new Set([oldHex]),
    };
    keys.state.activeMidi.set(60, oldHex);
    keys.state.activeMidiByChannel.set(5, entry);

    keys._hakenRasterBend(entry, 5, 9045, false);

    expect(aftertouch).toHaveBeenCalledWith(53);
    expect(polyTimbre).toHaveBeenCalledWith(91);
    expect(newHex._lastAftertouch).toBe(53);
    expect(newHex._lastCC74).toBe(91);
  });

  it("applies Continuum nearest-scale X glide shaping after snap", () => {
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
      },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "2/1",
        hakenXGlideShaping: 100,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(-3, 0));
    keys._scaleModePreBend.set(9, 12288);
    keys._mpeInputBendByChannel.set(9, 12288);

    keys.midinoteOn(makeMidiEvent(60, 9));

    const hex = makeHex.mock.results[0].value;
    const entry = keys.state.activeMidiByChannel.get(9);
    keys._applyMpePitchBend(entry, 9, 13312);

    expect(hex.retune).toHaveBeenCalledTimes(1);
    const bent = hex.retune.mock.calls[0][0];
    expect(bent).toBeGreaterThan(hex._baseCents ?? hex.cents);
  });

  it("Continuum bend is symmetric: equal magnitude up and down from anchor", () => {
    const makeHexUp = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keysUp = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "2/1",
        hakenXGlideShaping: 0,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex: makeHexUp },
    );
    keysUp.controller = { id: "hakenaudio" };
    keysUp.hexOff = vi.fn();
    keysUp.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keysUp._scaleModePreBend.set(5, 8192);
    keysUp._mpeInputBendByChannel.set(5, 8192);
    keysUp.midinoteOn(makeMidiEvent(60, 5));
    const hexUp = makeHexUp.mock.results[0].value;
    const entryUp = keysUp.state.activeMidiByChannel.get(5);
    const baseCentsUp = hexUp._baseCents ?? hexUp.cents;
    keysUp._applyMpePitchBend(entryUp, 5, 8192 + 1024); // +1024 up
    const upDelta = hexUp.retune.mock.calls[0][0] - baseCentsUp;

    const makeHexDown = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keysDown = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "2/1",
        hakenXGlideShaping: 0,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex: makeHexDown },
    );
    keysDown.controller = { id: "hakenaudio" };
    keysDown.hexOff = vi.fn();
    keysDown.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keysDown._scaleModePreBend.set(5, 8192);
    keysDown._mpeInputBendByChannel.set(5, 8192);
    keysDown.midinoteOn(makeMidiEvent(60, 5));
    const hexDown = makeHexDown.mock.results[0].value;
    const entryDown = keysDown.state.activeMidiByChannel.get(5);
    const baseCentsDown = hexDown._baseCents ?? hexDown.cents;
    keysDown._applyMpePitchBend(entryDown, 5, 8192 - 1024); // -1024 down
    const downDelta = hexDown.retune.mock.calls[0][0] - baseCentsDown;

    expect(Math.abs(upDelta)).toBeCloseTo(Math.abs(downDelta), 5);
    expect(upDelta).toBeGreaterThan(0);
    expect(downDelta).toBeLessThan(0);
  });

  it("Continuum shaped bend remains symmetric up and down from anchor", () => {
    const makeHexUp = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keysUp = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "2/1",
        hakenXGlideShaping: 100,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex: makeHexUp },
    );
    keysUp.controller = { id: "hakenaudio" };
    keysUp.hexOff = vi.fn();
    keysUp.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keysUp._scaleModePreBend.set(5, 8192);
    keysUp._mpeInputBendByChannel.set(5, 8192);
    keysUp.midinoteOn(makeMidiEvent(60, 5));
    const hexUp = makeHexUp.mock.results[0].value;
    const entryUp = keysUp.state.activeMidiByChannel.get(5);
    const baseCentsUp = hexUp._baseCents ?? hexUp.cents;
    keysUp._applyMpePitchBend(entryUp, 5, 8192 + 1024);
    const upDelta = hexUp.retune.mock.calls[0][0] - baseCentsUp;

    const makeHexDown = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keysDown = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "2/1",
        hakenXGlideShaping: 100,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex: makeHexDown },
    );
    keysDown.controller = { id: "hakenaudio" };
    keysDown.hexOff = vi.fn();
    keysDown.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keysDown._scaleModePreBend.set(5, 8192);
    keysDown._mpeInputBendByChannel.set(5, 8192);
    keysDown.midinoteOn(makeMidiEvent(60, 5));
    const hexDown = makeHexDown.mock.results[0].value;
    const entryDown = keysDown.state.activeMidiByChannel.get(5);
    const baseCentsDown = hexDown._baseCents ?? hexDown.cents;
    keysDown._applyMpePitchBend(entryDown, 5, 8192 - 1024);
    const downDelta = hexDown.retune.mock.calls[0][0] - baseCentsDown;

    expect(Math.abs(upDelta)).toBeCloseTo(Math.abs(downDelta), 5);
    expect(upDelta).toBeGreaterThan(0);
    expect(downDelta).toBeLessThan(0);
  });

  it("Continuum X glide shaping creates more stability near note centers", () => {
    const makeHexFlat = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keysFlat = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 5,
        bendRange: "2/1",
        hakenXGlideShaping: 0,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex: makeHexFlat },
    );
    keysFlat.controller = { id: "hakenaudio" };
    keysFlat.hexOff = vi.fn();
    keysFlat.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keysFlat._scaleModePreBend.set(5, 8192);
    keysFlat._mpeInputBendByChannel.set(5, 8192);
    keysFlat.midinoteOn(makeMidiEvent(60, 5));
    const hexFlat = makeHexFlat.mock.results[0].value;
    const entryFlat = keysFlat.state.activeMidiByChannel.get(5);
    const baseCentsFlat = hexFlat._baseCents ?? hexFlat.cents;
    keysFlat._applyMpePitchBend(entryFlat, 5, 10240);
    const flatBend = Math.abs(hexFlat.retune.mock.calls[0][0] - baseCentsFlat);

    const makeHexShaped = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keysShaped = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 5,
        bendRange: "2/1",
        hakenXGlideShaping: 100,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex: makeHexShaped },
    );
    keysShaped.controller = { id: "hakenaudio" };
    keysShaped.hexOff = vi.fn();
    keysShaped.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keysShaped._scaleModePreBend.set(5, 8192);
    keysShaped._mpeInputBendByChannel.set(5, 8192);
    keysShaped.midinoteOn(makeMidiEvent(60, 5));
    const hexShaped = makeHexShaped.mock.results[0].value;
    const entryShaped = keysShaped.state.activeMidiByChannel.get(5);
    const baseCentsShaped = hexShaped._baseCents ?? hexShaped.cents;
    keysShaped._applyMpePitchBend(entryShaped, 5, 10240);
    const shapedBend = Math.abs(hexShaped.retune.mock.calls[0][0] - baseCentsShaped);

    // At a quarter of the way to the next note, shaping should hold the pitch
    // closer to the current note than the linear response does.
    expect(shapedBend).toBeLessThan(flatBend);
  });

  it("Continuum Rastered Attack + Pitch Bend follows scale degrees in MIDI to Hex Layout", () => {
    const irregularScale = [0, 70, 300, 610];
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: irregularScale,
        equivSteps: irregularScale.length,
        equivInterval: 1200,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 4,
        hakenXGlideShaping: 0,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.midinoteOn(makeMidiEvent(60, 5));
    const hex = makeHex.mock.results[0].value;
    const entry = keys.state.activeMidiByChannel.get(5);
    const baseCents = hex._baseCents ?? hex.cents;
    keys._applyMpePitchBend(entry, 5, 10240); // norm 0.25 => +1 scale degree

    expect(hex.retune).toHaveBeenCalledTimes(1);
    expect(hex.retune.mock.calls[0][0]).toBeCloseTo(baseCents + 70, 5);
  });

  it("Continuum shaped X Glide centers match rastered note centers in fixed-do transposed scales", () => {
    const irregularScale = [0, 70, 300, 610];
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        modulation_style: "fixed_do",
        scale: irregularScale,
        equivSteps: irregularScale.length,
        equivInterval: 1200,
      },
      {
        target: "hex_layout",
        mpeInput: true,
        scaleBendRange: 4,
        hakenXGlideShaping: 0,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
      [
        {
          sourceDegree: 0,
          targetDegree: 5,
          strategy: "retune_surface_in_place",
          count: 1,
          transpositionDeltaCents: 500,
        },
      ],
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.midinoteOn(makeMidiEvent(60, 5));
    const hex = makeHex.mock.results[0].value;
    const entry = keys.state.activeMidiByChannel.get(5);
    const expectedRasterCenterCents = keys.hexCoordsToCents(new Point(1, 0))[0];

    keys._applyMpePitchBend(entry, 5, 10240); // norm 0.25 => +1 scale degree

    expect(hex.retune).toHaveBeenCalledTimes(1);
    expect(expectedRasterCenterCents).toBeCloseTo(570, 5);
    expect(hex.retune.mock.calls[0][0]).toBeCloseTo(expectedRasterCenterCents, 5);
  });

  it("Continuum nearest-scale Rastered Attack + Pitch Bend follows incoming bend range while staying scale-aware", () => {
    const irregularScale = [0, 70, 300, 610];
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: irregularScale,
        equivSteps: irregularScale.length,
        equivInterval: 1200,
      },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 4,
        bendRange: "2/1",
        hakenXGlideShaping: 0,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    keys._scaleModePreBend.set(5, 8192);
    keys._mpeInputBendByChannel.set(5, 8192);

    keys.midinoteOn(makeMidiEvent(60, 5));

    const hex = makeHex.mock.results[0].value;
    const entry = keys.state.activeMidiByChannel.get(5);
    const baseCents = hex._baseCents ?? hex.cents;
    keys._applyMpePitchBend(entry, 5, 10240); // norm 0.25 with span 4 => +1 scale degree

    expect(hex.retune).toHaveBeenCalledTimes(1);
    expect(hex.retune.mock.calls[0][0]).toBeCloseTo(baseCents + 100, 5);
  });

  it("Continuum nearest-scale X glide shaping holds near the same snapped scale degree as raster mode", () => {
    const irregularScale = [0, 70, 300, 610];
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        scale: irregularScale,
        equivSteps: irregularScale.length,
        equivInterval: 1200,
      },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 4,
        bendRange: "2/1",
        hakenXGlideShaping: 100,
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(1, 0));
    keys._scaleModePreBend.set(5, 8192);
    keys._mpeInputBendByChannel.set(5, 8192);

    keys.midinoteOn(makeMidiEvent(60, 5));

    const hex = makeHex.mock.results[0].value;
    const entry = keys.state.activeMidiByChannel.get(5);
    keys._applyMpePitchBend(entry, 5, 10240); // quarter bend: still nearer the lower snapped degree

    expect(hex.retune).toHaveBeenCalledTimes(1);
    const bent = hex.retune.mock.calls[0][0];
    expect(bent).toBeLessThan(170);
    expect(Math.abs(bent - 70)).toBeLessThan(Math.abs(bent - 300));
  });

  it("Continuum scale mode does not apply retune when bend is exactly at anchor", () => {
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      { midiin_controller_override: "hakenaudio" },
      {
        target: "scale",
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "2/1",
        hakenXGlideMode: "pitch_bending",
      },
      { makeHex },
    );
    keys.controller = { id: "hakenaudio" };
    keys.hexOff = vi.fn();
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(0, 0));
    keys._scaleModePreBend.set(5, 10000);
    keys._mpeInputBendByChannel.set(5, 10000);

    keys.midinoteOn(makeMidiEvent(60, 5));
    const hex = makeHex.mock.results[0].value;
    const entry = keys.state.activeMidiByChannel.get(5);
    const baseCents = hex._baseCents ?? hex.cents;

    // Sending same value as anchor → norm=0 → no pitch change
    keys._applyMpePitchBend(entry, 5, 10000);
    expect(hex.retune).toHaveBeenCalledTimes(1);
    expect(hex.retune.mock.calls[0][0]).toBeCloseTo(baseCents, 5);
  });

  it("Continuum channel filter does not block notes on the global channel (ch 1) outside MPE zone", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Haken Audio Continuum",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 0,
      _baseCents: 0,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      release: false,
    }));
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "hakenaudio",
        midiin_mpe_lo_ch: 2,
        midiin_mpe_hi_ch: 14,
      },
      { layoutMode: "sequential", mpeInput: true },
      { makeHex: hexOn, rememberControllerState: vi.fn() },
    );
    keys.hexOn = hexOn;

    // ch 16 is outside zone — should be filtered
    listeners.noteon(makeMidiEvent(60, 16));
    // ch 2 is inside zone — should pass
    listeners.noteon(makeMidiEvent(60, 2));
    // ch 3 is inside zone — should pass
    listeners.noteon(makeMidiEvent(61, 3));

    expect(keys.controller?.id).toBe("hakenaudio");
    expect(hexOn).toHaveBeenCalledTimes(2);
  });

  it("releases the originally lit hex in nearest-scale mode even if pitch has changed since note-on", () => {
    const keys = createKeys({}, { target: "scale", mpeInput: true });
    const originalCoords = new Point(3, 4);
    const recomputedCoords = new Point(9, 9);
    const releaseHex = {
      coords: originalCoords,
      cents: 0,
      noteOff: vi.fn(),
      release: false,
    };

    keys.state.activeMidi.set(60 + 128, releaseHex);
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();
    keys._resolveScaleInputPitchCents = vi.fn(() => 100);
    keys.coordResolver.stepsToVisibleCoords = vi.fn(() => [recomputedCoords]);

    keys.midinoteOff(makeMidiEvent(60, 2, 96, 55));

    expect(keys.noteOff).toHaveBeenCalledWith(releaseHex, 55);
    expect(keys.hexOff).toHaveBeenCalledWith(originalCoords);
    expect(keys.hexOff).not.toHaveBeenCalledWith(recomputedCoords);
  });

  it("releases the originally lit hex in hex-layout mode instead of recomputing release coords", () => {
    const keys = createKeys(
      {},
      {
        target: "hex_layout",
        mpeInput: true,
        layoutMode: "controller_geometry",
      },
    );
    const originalCoords = new Point(8, -3);
    const recomputedCoords = new Point(2, 11);
    const releaseHex = {
      coords: originalCoords,
      cents: 0,
      noteOff: vi.fn(),
      release: false,
    };

    keys.state.activeMidi.set(60 + 128, releaseHex);
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();
    keys.coordResolver.noteToCoords = vi.fn(() => recomputedCoords);

    keys.midinoteOff(makeMidiEvent(60, 2, 96, 55));

    expect(keys.noteOff).toHaveBeenCalledWith(releaseHex, 55);
    expect(keys.hexOff).toHaveBeenCalledWith(originalCoords);
    expect(keys.hexOff).not.toHaveBeenCalledWith(recomputedCoords);
  });

  it("does not keep a hex visually active when only a released MIDI hex remains at those coords", () => {
    const keys = createKeys();
    const coords = new Point(2, 3);
    const releasedHex = {
      coords,
      release: true,
    };
    keys.state.activeMidi.set(60, releasedHex);
    const colorSpy = vi.spyOn(keys, "centsToColor").mockReturnValue(["base", "text"]);
    keys.drawHex = vi.fn();

    keys.hexOff(coords);

    expect(colorSpy).toHaveBeenCalledWith(expect.any(Number), false, expect.anything());
  });

  it("does not retarget global recency wheel state when releasing one MPE nearest-scale note", () => {
    const keys = createKeys(
      {},
      {
        target: "scale",
        mpeInput: true,
        wheelToRecent: true,
      },
    );
    const aHex = {
      coords: new Point(3, 4),
      cents: 100,
      _baseCents: 100,
      _inputChannel: 2,
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };
    const bHex = {
      coords: new Point(6, 7),
      cents: 200,
      _baseCents: 200,
      _inputChannel: 3,
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };

    keys.state.activeMidi.set(60 + 128, aHex);
    keys.state.activeMidi.set(60 + 256, bHex);
    keys.state.activeMidiByChannel.set(2, { hex: aHex, baseCents: 100, hexes: new Set([aHex]) });
    keys.state.activeMidiByChannel.set(3, { hex: bHex, baseCents: 200, hexes: new Set([bHex]) });
    keys.recencyStack.push(aHex);
    keys.recencyStack.push(bHex);
    keys._wheelTarget = bHex;
    keys._wheelValue14 = 12000;
    keys._wheelBend = 37;
    keys.hexOff = vi.fn();

    keys.midinoteOff(makeMidiEvent(60, 3, 96, 55));

    expect(keys._wheelTarget).toBe(null);
    expect(aHex.retune).not.toHaveBeenCalled();
    expect(bHex.retune).not.toHaveBeenCalled();
  });

  it("falls back to synthesized off-screen coords for high nearest-scale targets", () => {
    const keys = createKeys({}, { target: "scale" });
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 2400,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.controller = {
      resolveScaleInputPitchCents: vi.fn(() => 2400),
    };
    keys.coordResolver.coordForSteps = vi.fn(() => new Point(24, 0));

    keys.midinoteOn(makeMidiEvent(60, 9));

    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledWith(24, {
      channel: 9,
      note: 60,
    });
    expect(hexOn).toHaveBeenCalledWith(
      new Point(24, 0),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      { liveInputAddress: null },
    );
  });

  it("groups sequential channel transposition by channel pairs when configured", () => {
    const keys = createKeys(
      { midiin_anchor_note: 60, equivSteps: 12 },
      {
        layoutMode: "sequential",
        seqAnchorChannel: 10,
        stepsPerChannel: null,
        channelGroupSize: 2,
        legacyChannelMode: false,
      },
    );

    expect(keys.coordResolver.noteToSteps(60, 9)).toBe(0);
    expect(keys.coordResolver.noteToSteps(60, 10)).toBe(0);
    expect(keys.coordResolver.noteToSteps(60, 11)).toBe(12);
    expect(keys.coordResolver.noteToSteps(60, 12)).toBe(12);
    expect(keys.coordResolver.noteToSteps(60, 7)).toBe(-12);
    expect(keys.coordResolver.noteToSteps(60, 8)).toBe(-12);
  });

  it("updates sequential MIDI transposition runtime without rebuilding Keys", () => {
    const keys = createKeys(
      { midiin_anchor_note: 60, equivSteps: 12 },
      {
        layoutMode: "sequential",
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: false,
      },
    );

    const nextRuntime = {
      ...keys.inputRuntime,
      seqAnchorChannel: 10,
      stepsPerChannel: null,
      channelGroupSize: 2,
      legacyChannelMode: false,
    };
    keys.updateInputRuntime(nextRuntime, {
      midiin_anchor_channel: 10,
      midiin_steps_per_channel: null,
      midiin_channel_group_size: 2,
      midiin_channel_legacy: false,
    });

    expect(keys.inputRuntime).toBe(nextRuntime);
    expect(keys.coordResolver.inputRuntime).toBe(nextRuntime);
    expect(keys.coordResolver.noteToSteps(60, 9)).toBe(0);
    expect(keys.coordResolver.noteToSteps(60, 10)).toBe(0);
    expect(keys.coordResolver.noteToSteps(60, 11)).toBe(12);
    expect(keys.coordResolver.noteToSteps(60, 8)).toBe(-12);
  });

  it("uses controller geometry maps directly for known controller input", () => {
    const keys = createKeys();
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 300200,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.controller = { multiChannel: false };
    keys.controllerMap = new Map([["1.64", new Point(2, 3)]]);

    keys.midinoteOn(makeMidiEvent(64));

    expect(hexOn).toHaveBeenCalledTimes(1);
    expect(hexOn.mock.calls[0][0]).toEqual(new Point(2, 3));
  });

  it("does not drop known-controller keys just because their coords are off the visible grid", () => {
    const keys = createKeys();
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 300200,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.controller = { multiChannel: false };
    keys.controllerMap = new Map([["1.64", new Point(200, 200)]]);

    keys.midinoteOn(makeMidiEvent(64));

    expect(hexOn).toHaveBeenCalledTimes(1);
    expect(hexOn.mock.calls[0][0]).toEqual(new Point(200, 200));
  });

  it("honors manual controller override even when the MIDI port name is unknown", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "USB MIDI Interface",
      addListener: vi.fn(),
    });
    const keys = createKeys({
      midiin_device: "input-1",
      midiin_controller_override: "tonalplexus",
      midiin_anchor_channel: 9,
      midiin_anchor_note: 7,
    });

    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 300200,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();

    keys.midinoteOn(makeMidiEvent(7, 9));

    expect(keys.controller?.id).toBe("tonalplexus");
    expect(hexOn).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("preserves Exquis voices across an anchor change (sustain: %s)", sustain => {
    const input = { name: "Exquis", addListener: vi.fn(), removeListener: vi.fn() };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);
    const synth = { makeHex: vi.fn((coords, cents) => ({ coords, cents, release: false,
      noteOn: vi.fn(), noteOff: vi.fn(function () { this.release = true; }),
      retune: vi.fn(function (value) { this.cents = value; }),
    })) };
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "exquis",
      midiin_anchor_note: 26 }, {}, synth);
    keys.midinoteOn(makeMidiEvent(31));
    const hex = synth.makeHex.mock.results[0].value;
    const initialCents = hex.cents;
    const retunes = hex.retune.mock.calls.length;
    if (sustain) {
      keys.sustainOn();
      keys.midinoteOff(makeMidiEvent(31));
    }
    keys.updateInputRuntime({ ...keys.inputRuntime, seqAnchorNote: 31 },
      { midiin_anchor_note: 31, exquis_anchor_note: 31 });
    expect(synth.makeHex).toHaveBeenCalledOnce();
    expect(hex.noteOn).toHaveBeenCalledOnce();
    expect(hex.noteOff).not.toHaveBeenCalled();
    expect(hex.retune).toHaveBeenCalledTimes(retunes);
    expect(hex.cents).toBe(initialCents);
    if (sustain) keys.sustainOff();
    else keys.midinoteOff(makeMidiEvent(31));
    expect(hex.noteOff).toHaveBeenCalledOnce();
  });

  it("rebuilds controller maps live when the controller anchor changes", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "USB MIDI Interface",
      addListener: vi.fn(),
    });
    const keys = createKeys({
      midiin_device: "input-1",
      midiin_controller_override: "axis49",
      midiin_anchor_note: 53,
    });
    const initialMap = keys.controllerMap;
    const initialAnchorCoords = keys.controllerMap.get("1.53");

    keys.updateInputRuntime(
      { ...keys.inputRuntime, seqAnchorNote: 60 },
      { midiin_anchor_note: 60 },
    );

    expect(keys.controller?.id).toBe("axis49");
    expect(keys.controllerMap).not.toBe(initialMap);
    expect(keys.controllerMap.get("1.60")).toEqual(initialAnchorCoords);
  });

  it("syncs Lumatone colors after a live anchor-map change in 2D geometry", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "MIDI Function",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
        midi_passthrough: false,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.autoSyncLumatoneLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, seqAnchorNote: 30, seqAnchorChannel: 4 },
      {
        midiin_anchor_note: 30,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 30,
      },
    );

    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.autoSyncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("auto-sends Lumatone colors for manual Lumatone 2D geometry override", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "MIDI Function",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.autoSyncLumatoneLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, seqAnchorNote: 30, seqAnchorChannel: 4 },
      {
        midiin_anchor_note: 30,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 30,
      },
    );

    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.autoSyncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("does not auto-send Lumatone colors for manual geometry on an unrelated input", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "USB MIDI Interface",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.autoSyncLumatoneLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, seqAnchorNote: 30, seqAnchorChannel: 4 },
      {
        midiin_anchor_note: 30,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 30,
      },
    );

    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.autoSyncLumatoneLEDs).not.toHaveBeenCalled();
  });

  it("auto-sends Lumatone colors when returning from Generic Keyboard to Lumatone 2D geometry", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "MIDI Function",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "generic",
        midi_passthrough: true,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "sequential" },
    );
    expect(keys.controller?.id).toBe("generic");
    keys.autoSyncLumatoneLEDs = vi.fn();

    keys.updateInputRuntime(
      {
        ...keys.inputRuntime,
        layoutMode: "controller_geometry",
        seqAnchorNote: 26,
        seqAnchorChannel: 3,
      },
      {
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
        midiin_anchor_note: 26,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
      },
    );

    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.controllerMap).toBeInstanceOf(Map);
    expect(keys.autoSyncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("auto-sends Lumatone colors when returning from Generic Keyboard bypass semantics without passthrough toggled", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "MIDI Function",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "generic",
        midi_passthrough: false,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    expect(keys.controller?.id).toBe("generic");
    keys.autoSyncLumatoneLEDs = vi.fn();

    keys.updateInputRuntime(
      {
        ...keys.inputRuntime,
        layoutMode: "controller_geometry",
        seqAnchorNote: 26,
        seqAnchorChannel: 3,
      },
      {
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
        midiin_anchor_note: 26,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
      },
    );

    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.controllerMap).toBeInstanceOf(Map);
    expect(keys.autoSyncLumatoneLEDs).toHaveBeenCalledTimes(1);
  });

  it("allows manual Lumatone Send Colours for manual 2D geometry override", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "USB MIDI Interface",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.lumatoneLEDs = { sendAll: vi.fn() };
    keys._buildLumatoneColorEntries = vi.fn(() => [{ board: 3, key: 26, hexColor: "#ffffff" }]);

    keys.autoSyncLumatoneLEDs();
    expect(keys.lumatoneLEDs.sendAll).not.toHaveBeenCalled();

    keys.syncLumatoneLEDs();
    expect(keys.lumatoneLEDs.sendAll).toHaveBeenCalledWith([
      { board: 3, key: 26, hexColor: "#ffffff" },
    ]);
  });

  it("does not auto-send Lumatone colors when geometry is bypassed", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "MIDI Function",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
        midi_passthrough: true,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "sequential" },
    );
    keys.autoSyncLumatoneLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, layoutMode: "sequential", seqAnchorNote: 30, seqAnchorChannel: 4 },
      {
        midiin_anchor_note: 30,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 30,
      },
    );

    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.autoSyncLumatoneLEDs).not.toHaveBeenCalled();
  });

  it("does not auto-send Lumatone colors during passive midi input rebinding", () => {
    const input = {
      id: "input-1",
      name: "MIDI Function",
      addListener: vi.fn(),
      removeListener: vi.fn(),
      hasListener: vi.fn().mockReturnValue(false),
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
        midi_passthrough: false,
        midiin_anchor_channel: 3,
        midiin_anchor_note: 26,
        lumatone_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.autoSyncLumatoneLEDs = vi.fn();

    ensureMidiInputBinding.call(keys, { force: true });

    expect(keys.autoSyncLumatoneLEDs).not.toHaveBeenCalled();
    expect(input.addListener).toHaveBeenCalled();
  });

  it("syncs Exquis colors after a live anchor-map change when auto-send is enabled", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Intuitive Instruments Exquis",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
        midi_passthrough: false,
        midiin_anchor_note: 19,
        exquis_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.syncExquisLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, seqAnchorNote: 24 },
      {
        midiin_anchor_note: 24,
      },
    );

    expect(keys.controller?.id).toBe("exquis");
    expect(keys.syncExquisLEDs).toHaveBeenCalledTimes(1);
  });

  it("auto-sends Exquis colors for manual 2D geometry override", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Intuitive Instruments Exquis",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "exquis",
        midi_passthrough: false,
        midiin_anchor_note: 19,
        exquis_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.syncExquisLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, seqAnchorNote: 24 },
      {
        midiin_anchor_note: 24,
      },
    );

    expect(keys.controller?.id).toBe("exquis");
    expect(keys.syncExquisLEDs).toHaveBeenCalledTimes(1);
  });

  it("auto-sends Exquis colors when returning from Generic Keyboard to Exquis 2D geometry", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Intuitive Instruments Exquis",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "generic",
        midi_passthrough: true,
        midiin_anchor_note: 60,
        exquis_led_sync: true,
      },
      { layoutMode: "sequential" },
    );
    expect(keys.controller?.id).toBe("generic");
    keys.syncExquisLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, layoutMode: "controller_geometry", seqAnchorNote: 19 },
      {
        midiin_controller_override: "exquis",
        midi_passthrough: false,
        midiin_anchor_note: 19,
      },
    );

    expect(keys.controller?.id).toBe("exquis");
    expect(keys.controllerMap).toBeInstanceOf(Map);
    expect(keys.syncExquisLEDs).toHaveBeenCalledTimes(1);
  });

  it("syncs LinnStrument colors after a live anchor-map change when auto-send is enabled", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Roger Linn Design LinnStrument 128",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
        midi_passthrough: false,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 9,
        linnstrument_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    keys.syncLinnstrumentLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, seqAnchorNote: 12, seqAnchorChannel: 5 },
      {
        midiin_anchor_note: 12,
        midiin_anchor_channel: 5,
        midiin_anchor_note: 12,
      },
    );

    expect(keys.controller?.id).toBe("linnstrument");
    expect(keys.syncLinnstrumentLEDs).toHaveBeenCalledTimes(1);
  });

  it("auto-sends LinnStrument colors when returning from Generic Keyboard to LinnStrument 2D geometry", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Roger Linn Design LinnStrument 128",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "generic",
        midi_passthrough: true,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 9,
        linnstrument_led_sync: true,
      },
      { layoutMode: "sequential" },
    );
    expect(keys.controller?.id).toBe("generic");
    keys.syncLinnstrumentLEDs = vi.fn();

    keys.updateInputRuntime(
      {
        ...keys.inputRuntime,
        layoutMode: "controller_geometry",
        seqAnchorNote: 9,
        seqAnchorChannel: 4,
      },
      {
        midiin_controller_override: "linnstrument",
        midi_passthrough: false,
        midiin_anchor_note: 9,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 9,
      },
    );

    expect(keys.controller?.id).toBe("linnstrument");
    expect(keys.controllerMap).toBeInstanceOf(Map);
    expect(keys.syncLinnstrumentLEDs).toHaveBeenCalledTimes(1);
  });

  it("auto-sends LinnStrument colors when returning from Generic Keyboard bypass semantics without passthrough toggled", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Roger Linn Design LinnStrument 128",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "generic",
        midi_passthrough: false,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 9,
        linnstrument_led_sync: true,
      },
      { layoutMode: "controller_geometry" },
    );
    expect(keys.controller?.id).toBe("generic");
    keys.syncLinnstrumentLEDs = vi.fn();

    keys.updateInputRuntime(
      {
        ...keys.inputRuntime,
        layoutMode: "controller_geometry",
        seqAnchorNote: 9,
        seqAnchorChannel: 4,
      },
      {
        midiin_controller_override: "linnstrument",
        midi_passthrough: false,
        midiin_anchor_note: 9,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 9,
      },
    );

    expect(keys.controller?.id).toBe("linnstrument");
    expect(keys.controllerMap).toBeInstanceOf(Map);
    expect(keys.syncLinnstrumentLEDs).toHaveBeenCalledTimes(1);
  });

  it("does not auto-send LinnStrument colors when geometry is bypassed", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Roger Linn Design LinnStrument 128",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
        midi_passthrough: true,
        midiin_anchor_channel: 4,
        midiin_anchor_note: 9,
        linnstrument_led_sync: true,
      },
      { layoutMode: "sequential" },
    );
    keys.syncLinnstrumentLEDs = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, layoutMode: "sequential", seqAnchorNote: 12, seqAnchorChannel: 5 },
      {
        midiin_anchor_note: 12,
        midiin_anchor_channel: 5,
        midiin_anchor_note: 12,
      },
    );

    expect(keys.controller?.id).toBe("linnstrument");
    expect(keys.syncLinnstrumentLEDs).not.toHaveBeenCalled();
  });

  it("does not rebuild controller maps for unrelated input runtime changes", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "USB MIDI Interface",
      addListener: vi.fn(),
    });
    const keys = createKeys({
      midiin_device: "input-1",
      midiin_controller_override: "axis49",
      midiin_anchor_note: 53,
    });
    const initialMap = keys.controllerMap;

    keys.updateInputRuntime(
      { ...keys.inputRuntime, wheelPortamentoTime: 90 },
      { wheel_portamento_time: 90 },
    );

    expect(keys.controllerMap).toBe(initialMap);
  });

  it("clears the geometry map when switching from Lumatone to Generic Keyboard", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "MIDI Function",
      addListener: vi.fn(),
    });
    const keys = createKeys({
      midiin_device: "input-1",
      midiin_controller_override: "lumatone",
      midi_passthrough: false,
      midiin_anchor_channel: 3,
      midiin_anchor_note: 26,
    });
    expect(keys.controller?.id).toBe("lumatone");
    expect(keys.controllerMap).toBeInstanceOf(Map);

    keys.updateInputRuntime(
      { ...keys.inputRuntime, layoutMode: "sequential", seqAnchorNote: 60 },
      {
        midiin_controller_override: "generic",
        midi_passthrough: true,
        midiin_anchor_note: 60,
        midiin_anchor_channel: 1,
      },
    );

    expect(keys.controller?.id).toBe("generic");
    expect(keys.controllerMap).toBeNull();
  });

  it("releases active MIDI notes before switching controller routing", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "MIDI Function",
      addListener: vi.fn(),
    });
    const keys = createKeys({
      midiin_device: "input-1",
      midiin_controller_override: "lumatone",
      midi_passthrough: false,
      midiin_anchor_channel: 3,
      midiin_anchor_note: 26,
    });
    keys.allnotesOff = vi.fn();

    keys.updateInputRuntime(
      { ...keys.inputRuntime, layoutMode: "sequential", seqAnchorNote: 60 },
      {
        midiin_controller_override: "generic",
        midi_passthrough: true,
        midiin_anchor_note: 60,
        midiin_anchor_channel: 1,
      },
    );

    expect(keys.allnotesOff).toHaveBeenCalledTimes(1);
  });

  it("uses step arithmetic for Generic Keyboard even if passthrough is false", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "USB MIDI Interface",
      addListener: vi.fn(),
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "generic",
        midi_passthrough: false,
        midiin_anchor_note: 60,
      },
      { layoutMode: "controller_geometry", seqAnchorNote: 60 },
    );
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 100,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.coordResolver.bestVisibleCoord = vi.fn(() => new Point(0, 0));

    keys.midinoteOn(makeMidiEvent(60));

    expect(keys.controller?.id).toBe("generic");
    expect(keys.controllerMap).toBeNull();
    expect(keys.coordResolver.bestVisibleCoord).toHaveBeenCalledWith(0, {
      channel: 1,
      note: 60,
    });
    expect(hexOn).toHaveBeenCalledTimes(1);
  });

  it("rebinds MIDI input listeners live when the selected input device changes", () => {
    const oldInput = {
      name: "Old Input",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    const newInput = {
      name: "C-Thru AXIS-49 2A",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    vi.spyOn(WebMidi, "getInputById").mockImplementation((id) =>
      id === "input-new" ? newInput : oldInput,
    );
    const keys = createKeys({
      midiin_device: "input-old",
      midiin_controller_override: "auto",
    });

    keys.updateInputRuntime({ ...keys.inputRuntime }, { midiin_device: "input-new" });

    expect(oldInput.removeListener).toHaveBeenCalledWith("noteon");
    expect(oldInput.removeListener).toHaveBeenCalledWith("pitchbend");
    expect(newInput.addListener).toHaveBeenCalledWith("noteon", expect.any(Function));
    expect(newInput.addListener).toHaveBeenCalledWith("pitchbend", expect.any(Function));
    expect(keys.midiin_data).toBe(newInput);
    expect(keys.controller?.id).toBe("axis49");
  });

  it("rebinds MIDI input listeners when runtime refresh finds a previously missing selected device", () => {
    const input = {
      name: "Roger Linn Design LinnStrument 128",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    const getInputById = vi
      .spyOn(WebMidi, "getInputById")
      .mockReturnValueOnce(null)
      .mockReturnValue(input);
    const keys = createKeys({
      midiin_device: "input-1",
      midiin_controller_override: "auto",
      linnstrument_led_sync: true,
    });
    keys.syncLinnstrumentLEDs = vi.fn();

    expect(keys.midiin_data).toBeNull();
    expect(keys.controllerMap).toBeNull();

    keys.updateInputRuntime(
      { ...keys.inputRuntime },
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
      },
    );

    expect(getInputById).toHaveBeenCalledTimes(3);
    expect(input.addListener).toHaveBeenCalledWith("noteon", expect.any(Function));
    expect(input.addListener).toHaveBeenCalledWith("pitchbend", expect.any(Function));
    expect(keys.midiin_data).toBe(input);
    expect(keys.controller?.id).toBe("linnstrument");
    expect(keys.controllerMap).toBeInstanceOf(Map);
    expect(keys.syncLinnstrumentLEDs).toHaveBeenCalledTimes(1);
  });

  it("rebinds MIDI input listeners when the selected input object is replaced under the same id", () => {
    const staleInput = {
      name: "Lumatone",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    const refreshedInput = {
      name: "Lumatone",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    const getInputById = vi
      .spyOn(WebMidi, "getInputById")
      .mockReturnValueOnce(staleInput)
      .mockReturnValue(refreshedInput);

    const keys = createKeys({
      midiin_device: "input-1",
      midiin_controller_override: "auto",
    });

    expect(keys.midiin_data).toBe(staleInput);

    keys.updateInputRuntime(
      { ...keys.inputRuntime },
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
      },
    );

    expect(getInputById).toHaveBeenCalledTimes(3);
    expect(staleInput.removeListener).toHaveBeenCalledWith("noteon");
    expect(staleInput.removeListener).toHaveBeenCalledWith("pitchbend");
    expect(refreshedInput.addListener).toHaveBeenCalledWith("noteon", expect.any(Function));
    expect(refreshedInput.addListener).toHaveBeenCalledWith("pitchbend", expect.any(Function));
    expect(keys.midiin_data).toBe(refreshedInput);
  });

  it("applies channel offsets for generic keyboard step arithmetic without a controller map", () => {
    const keys = createKeys(
      {
        midiin_anchor_note: 60,
        midiin_anchor_channel: 4,
      },
      {
        stepsPerChannel: null,
        seqAnchorChannel: 4,
      },
    );
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 100,
      noteOff: vi.fn(),
    }));
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys.controller = null;
    keys.controllerMap = null;
    keys.coordResolver.noteToSteps = vi.fn(() => 12);
    keys.coordResolver.bestVisibleCoord = vi.fn(() => new Point(12, 0));

    keys.midinoteOn(makeMidiEvent(60, 5));

    expect(hexOn).toHaveBeenCalledTimes(1);
    expect(keys.coordResolver.noteToSteps).toHaveBeenCalledWith(60, 5);
    expect(keys.coordResolver.bestVisibleCoord).toHaveBeenCalledWith(12, {
      channel: 5,
      note: 60,
    });
    expect(hexOn.mock.calls[0][0]).toEqual(new Point(12, 0));
  });

  it("seeds joining outputs with selected timbre before held-note handover", () => {
    const retained = { applyZoneModwheel: vi.fn() };
    const keys = createKeys({}, {}, { childSynths: () => [retained] });
    keys._controllerCCValues.set(1, 93); // selected wheel or calibrated/picked-up pedal
    const order = [];
    const joining = { rememberControllerState: vi.fn(() => order.push("remember")),
      applyControllerState: vi.fn(() => order.push("controllers")),
      applyZoneModwheel: vi.fn(() => order.push("timbre")) };
    keys.state.activeMouse = { release: false, reconcileSynths: () => order.push("attack") };
    keys.updateLiveOutputState(null, { childSynths: () => [retained, joining] });
    expect(order).toEqual(["remember", "controllers", "timbre", "attack"]);
    expect(joining.applyZoneModwheel).toHaveBeenCalledWith(93);
    expect(retained.applyZoneModwheel).not.toHaveBeenCalled();
  });
  it("rejoins onscreen sustained notes after audio recovery without a toggle", () => {
    const fluid = { audioBackend: "fluidsynth" };
    const muted = { audioBackend: "supersonic", isOutputPaused: () => true };
    const keys = createKeys({}, {}, { childSynths: () => [fluid, muted] });
    const held = { release: false, rejoinRecoveredSynths: vi.fn() };
    keys.state.sustainedNotes = [[held, 0]];
    keys.rejoinRecoveredAudio(["fluidsynth", "supersonic"]);
    expect(held.rejoinRecoveredSynths).toHaveBeenCalledWith([fluid], expect.any(Number));
  });

  it.each(["preserve", "rearticulate"])("hands all sounding notes the same %s patch policy", policy => {
    const oldGraph = { childSynths: () => [] };
    const keys = createKeys({}, {}, oldGraph);
    const voice = () => ({ release: false, reconcileSynths: vi.fn() });
    const played = voice(), sustained = voice(), snapshot = voice(), sequence = voice();
    const released = { ...voice(), release: true };
    keys.state.activeMouse = played;
    keys.state.sustainedNotes = [[sustained, 64]];
    keys._snapshotHexes = [snapshot, sequence, released];
    keys._soundingSnapshotHexes = new Set([sequence]);
    const children = [{}];
    const signal = new AbortController().signal;
    keys.updateLiveOutputState(null, { childSynths: () => children }, policy, signal);
    const timestamp = played.reconcileSynths.mock.calls[0][1];
    for (const note of [played, sustained, snapshot, sequence]) {
      expect(note.reconcileSynths).toHaveBeenCalledExactlyOnceWith(children, timestamp, policy, signal);
    }
    expect(released.reconcileSynths).not.toHaveBeenCalled();
  });

  it("replays remembered controller state to a newly swapped synth", () => {
    const oldSynth = {
      rememberControllerState: vi.fn(),
      applyControllerState: vi.fn(),
    };
    const keys = createKeys({}, {}, oldSynth);

    keys._controllerCCValues.set(1, 93);
    keys._channelPressureValue = 54;
    keys._wheelValue14 = 12000;

    const newSynth = {
      rememberControllerState: vi.fn(),
      applyControllerState: vi.fn(),
    };

    keys.updateLiveOutputState(null, newSynth);

    expect(newSynth.rememberControllerState).toHaveBeenCalledWith({
      ccValues: { 1: 93 },
      channelPressure: 54,
      pitchBend14: 12000,
      mtsRawWheel: true,
    });
    expect(newSynth.applyControllerState).toHaveBeenCalledWith({
      ccValues: { 1: 93 },
      channelPressure: 54,
      pitchBend14: 12000,
      mtsRawWheel: true,
    });
  });

  it("enables mono over a held snapshot with only the final voice attack", () => {
    const output = { send: vi.fn() };
    const mono = createMonoSynth({ output, schedulerOptions: { worker: false } });
    output.send.mockClear();
    const keys = createKeys({}, {}, {});
    const voices = [60, 64, 67, 71].map((pitch, i) => {
      const voice = mono.makeHex({ x: i, y: 0 }, (pitch - 69) * 100,
        0, 0, 0, 0, 0, pitch, 70 + i);
      return { release: false, reconcileSynths: (_children, at) => {
        voice.noteOn(at);
        voice.applySnapshotPressure(100);
      } };
    });
    keys._snapshotHexes = voices;
    keys._soundingSnapshotHexes = new Set(voices);
    try {
      keys.updateLiveOutputState(null, { childSynths: () => [mono] });
      const ons = output.send.mock.calls.filter(([bytes]) => bytes[0] === 0x90);
      expect(ons).toHaveLength(1);
      // Carrier 69 covers held notes 67 and 71; maximum bend selects final 71.
      expect(ons[0][0]).toEqual([0x90, 69, 73]);
      expect(output.send.mock.calls.filter(([bytes]) => bytes[0] === 0xe0)
        .map(([bytes]) => bytes)).toEqual([[0xe0, 127, 127]]);
      expect(output.send.mock.calls.filter(([bytes]) => bytes[0] === 0x80)).toHaveLength(0);
    } finally {
      mono.shutdown();
    }
  });

  it("reconciles held and sustained live voices once each when outputs change", () => {
    const keys = createKeys({}, {}, {});
    const voices = Array.from({ length: 5 }, () => ({
      release: false,
      reconcileSynths: vi.fn(),
    }));
    keys.state.activeMouse = voices[0];
    keys.state.activeTouch.set(1, voices[1]);
    keys.state.activeKeyboard.set("KeyA", voices[2]);
    keys.state.activeMidi.set(60, voices[3]);
    keys.state.sustainedNotes = [
      [voices[4], 0],
      [voices[0], 0],
    ];
    const children = [{ family: "sample" }];
    keys.updateLiveOutputState(null, { childSynths: () => children });
    for (const voice of voices) {
      expect(voice.reconcileSynths).toHaveBeenCalledOnce();
      expect(voice.reconcileSynths.mock.calls[0][0]).toBe(children);
    }
  });

  it("reconciles sounding snapshot voices into a newly swapped output graph", () => {
    const oldSynth = {
      rememberControllerState: vi.fn(),
      applyControllerState: vi.fn(),
    };
    const keys = createKeys({}, {}, oldSynth);
    const soundingHex = { release: false, reconcileSynths: vi.fn() };
    const nextChildren = [{ family: "osc" }, { family: "mpe" }];
    const newSynth = {
      childSynths: vi.fn(() => nextChildren),
      rememberControllerState: vi.fn(),
      applyControllerState: vi.fn(),
    };
    keys._snapshotHexes = [soundingHex];
    keys._soundingSnapshotHexes = new Set([soundingHex]);

    keys.updateLiveOutputState(null, newSynth);

    expect(soundingHex.reconcileSynths).toHaveBeenCalledOnce();
    expect(soundingHex.reconcileSynths.mock.calls[0][0]).toBe(nextChildren);
    expect(Number.isFinite(soundingHex.reconcileSynths.mock.calls[0][1])).toBe(true);
  });

  it("restores persisted mod wheel state on refresh for the same MIDI input device", () => {
    const synth = {
      rememberControllerState: vi.fn(),
      applyControllerState: vi.fn(),
    };
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_modwheel_value: 91,
        midiin_modwheel_source: "input-1",
      },
      {},
      synth,
    );

    keys.updateLiveOutputState(null, synth);

    expect(synth.rememberControllerState).toHaveBeenCalledWith({
      ccValues: { 1: 91 },
      channelPressure: 0,
      pitchBend14: 8192,
      mtsRawWheel: true,
    });
    expect(synth.applyControllerState).toHaveBeenCalledWith({
      ccValues: { 1: 91 },
      channelPressure: 0,
      pitchBend14: 8192,
      mtsRawWheel: true,
    });
  });

  it("does not throw while refreshing live output state before WebMidi is enabled", () => {
    const keys = createKeys({
      output_mts: true,
      midi_device: "output-1",
      midi_channel: 1,
    });
    const getOutputSpy = vi.spyOn(WebMidi, "getOutputById").mockImplementation(() => {
      throw new Error("WebMidi is not enabled.");
    });

    expect(() => keys.updateLiveOutputState(null, {})).not.toThrow();
    expect(getOutputSpy).toHaveBeenCalledWith("output-1");
    expect(keys.midiout_data).toBeNull();
  });

  it("uses the configured standard wheel semitone range when wheel-to-recent is off", () => {
    const standardWheelRetuneA = vi.fn();
    const standardWheelRetuneB = vi.fn();
    const keys = createKeys(
      {},
      {
        wheelToRecent: false,
        wheelSemitones: 12,
      },
    );
    const hexA = {
      release: false,
      _baseCents: 1000,
      cents: 1000,
      standardWheelRetune: standardWheelRetuneA,
    };
    const hexB = {
      release: false,
      _baseCents: 2200,
      cents: 2200,
      standardWheelRetune: standardWheelRetuneB,
    };
    keys.state.activeMidi.set(60, hexA);
    keys.state.activeMidi.set(61, hexB);

    keys._handleWheelBend(16383);

    expect(standardWheelRetuneA).toHaveBeenCalledTimes(1);
    expect(standardWheelRetuneB).toHaveBeenCalledTimes(1);
    expect(standardWheelRetuneA.mock.calls[0][0]).toBeCloseTo(2200, 0);
    expect(standardWheelRetuneB.mock.calls[0][0]).toBeCloseTo(3400, 0);
  });

  it("applies standard wheel bend immediately when wheel-to-recent is off", () => {
    const keys = createKeys(
      {},
      {
        wheelToRecent: false,
      },
    );
    const handleSpy = vi.spyOn(keys, "_handleWheelBend");
    const applySpy = vi.spyOn(keys, "_applyWheelInputNow");

    keys._handleIncomingWheelBend(12000);

    expect(handleSpy).toHaveBeenCalledWith(12000);
    expect(applySpy).not.toHaveBeenCalled();
  });

  it("applies wheel-to-recent bend immediately without rAF scheduling", () => {
    const keys = createKeys(
      {},
      {
        wheelToRecent: true,
      },
    );
    const handleSpy = vi.spyOn(keys, "_handleWheelBend");
    const applySpy = vi.spyOn(keys, "_applyWheelInputNow");
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    keys._wheelValue14 = 8192;
    keys._handleIncomingWheelBend(12000);

    expect(handleSpy).toHaveBeenCalledWith(12000);
    expect(applySpy).not.toHaveBeenCalled();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(keys._wheelInputValue14).toBe(12000);
  });

  it("falls back to direct retune for non-sample hexes in standard wheel mode", () => {
    const standardWheelRetune = vi.fn();
    const retune = vi.fn();
    const keys = createKeys(
      {},
      {
        wheelToRecent: false,
        wheelSemitones: 2,
      },
    );
    const sampleLikeHex = {
      release: false,
      _baseCents: 1000,
      cents: 1000,
      standardWheelRetune,
      retune,
    };
    const mpeLikeHex = {
      release: false,
      _baseCents: 1500,
      cents: 1500,
      retune: vi.fn(),
    };
    keys.state.activeMidi.set(60, sampleLikeHex);
    keys.state.activeMidi.set(61, mpeLikeHex);

    keys._handleWheelBend(16383);

    expect(standardWheelRetune).toHaveBeenCalledTimes(1);
    expect(retune).not.toHaveBeenCalled();
    expect(mpeLikeHex.retune).toHaveBeenCalledTimes(1);
    expect(mpeLikeHex.retune.mock.calls[0][0]).toBeCloseTo(1700, 0);
    expect(mpeLikeHex.retune.mock.calls[0][1]).toBe(true);
  });

  it("primes new standard-wheel notes before note-on for retune-based outputs", () => {
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {},
      {
        wheelToRecent: false,
        wheelSemitones: 2,
      },
      { makeHex },
    );

    keys._handleWheelBend(16383);
    keys.hexOn(new Point(1, 0), 60, 96, 0);

    expect(makeHex).toHaveBeenCalledTimes(1);
    const createdHex = makeHex.mock.results[0].value;
    expect(createdHex.retune).toHaveBeenCalledTimes(1);
    expect(createdHex.retune.mock.calls[0][0]).toBeCloseTo(300, 0);
    expect(createdHex.retune.mock.calls[0][1]).toBe(true);
    expect(createdHex.noteOn).toHaveBeenCalledTimes(1);
  });

  it("primes pre-note-on per-channel bend before note-on for retune-based outputs", () => {
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {},
      {
        mpeInput: true,
        bendRange: "9/8",
      },
      { makeHex },
    );

    const bend14 = 12288;
    keys._mpeInputBendByChannel.set(3, bend14);
    keys.midinoteOn(makeMidiEvent(60, 3));

    expect(makeHex).toHaveBeenCalledTimes(1);
    const createdHex = makeHex.mock.results[0].value;
    expect(createdHex.retune).toHaveBeenCalledTimes(1);
    expect(createdHex.retune.mock.calls[0][0]).toBeCloseTo(101.955, 3);
    expect(createdHex.retune.mock.calls[0][1]).toBe(true);
    expect(createdHex.noteOn).toHaveBeenCalledTimes(1);
  });

  it("scales generic MPE live bend by Pitch Bend Interval instead of hardware MPE range", () => {
    const makeHex = vi.fn((coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(function retune(newCents) {
        this.cents = newCents;
      }),
    }));
    const keys = createKeys(
      {
        midiin_controller_override: "exquis",
      },
      {
        mpeInput: true,
        scaleBendRange: 48,
        bendRange: "9/8",
      },
      { makeHex },
    );

    keys.midinoteOn(makeMidiEvent(60, 3));

    const createdHex = makeHex.mock.results[0].value;
    createdHex.retune.mockClear();
    const entry = keys.state.activeMidiByChannel.get(3);
    const baseCents = createdHex._baseCents ?? createdHex.cents;

    keys._applyMpePitchBend(entry, 3, 12288);

    expect(createdHex.retune).toHaveBeenCalledTimes(1);
    expect(createdHex.retune.mock.calls[0][0]).toBeCloseTo(baseCents + 101.955, 3);
    expect(createdHex.retune.mock.calls[0][1]).toBe(true);
  });

  it("primes a held recency wheel before fresh attacks", () => {
    const onsets = [];
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords, cents, release: false,
        retune: vi.fn(function (value) { this.cents = value; }),
        noteOn() { onsets.push(this.cents); },
        noteOff: vi.fn(),
      })),
    };
    const keys = createKeys({}, {
      wheelToRecent: true,
      wheelRange: "2/1", mpeInput: false,
    }, synth);
    keys._handleWheelBend(12288);
    for (const coords of [new Point(1, 0), new Point(2, 0)]) {
      keys.hexOn(coords, 60, 96, 0);
      const hex = synth.makeHex.mock.results.at(-1).value;
      const { bentCents } = keys._resolveRecencyWheelTarget(hex, 12288);
      expect(onsets.at(-1)).toBeCloseTo(bentCents, 6);
      expect(onsets.at(-1)).not.toBe(hex._baseCents);
      expect(hex.retune).toHaveBeenCalledTimes(1);
    }
  });

  it("starts a new note at the held standard wheel on every output", () => {
    const retune = vi.fn();
    const keys = createKeys(
      {},
      {
        wheelToRecent: false,
        wheelSemitones: 2,
      },
      {
        makeHex: vi.fn(() => ({
          coords: new Point(1, 0),
          cents: 100,
          release: false,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          retune,
        })),
      },
    );

    keys._handleWheelBend(16383);
    keys.hexOn(new Point(1, 0), 60, 96, 0);

    // MPE Output included: no output relies on a manager-channel bend.
    expect(retune).toHaveBeenCalledWith(expect.closeTo(100 + 200, 0), true);
  });

  it("does not passthrough raw pitch bend in wheel-to-recent mode", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Lumatone MIDI Function",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune(newCents) {
          this.cents = newCents;
        },
      })),
      rememberControllerState: vi.fn(),
    };

    const keys = createKeys(
      {
        midiin_device: "input-1",
      },
      {
        wheelToRecent: true,
      },
      synth,
    );

    const passthroughSpy = vi.spyOn(keys, "_passthroughPitchBend");
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    keys.hexOn(new Point(1, 0), 60, 96, 0);

    listeners.pitchbend(makePitchBendEvent(12000));

    expect(passthroughSpy).not.toHaveBeenCalled();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(keys._wheelBend).not.toBe(0);
  });

  it("routes LinnStrument bypass CC1 zone-wide, with poly aftertouch and pitch bend as generic input", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const modwheel = vi.fn();
    const applyZoneModwheel = vi.fn();
    const cc74 = vi.fn();
    const aftertouch = vi.fn();
    const standardWheelRetune = vi.fn(function standardWheelRetune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      applyZoneModwheel,
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        modwheel,
        cc74,
        aftertouch,
        standardWheelRetune,
      })),
      rememberControllerState: vi.fn(),
    };

    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        midi_passthrough: true,
      },
      {
        layoutMode: "sequential",
        wheelToRecent: false,
        wheelRange: "2/1",
        wheelUsesInterval: true,
        mpeInput: false,
      },
      synth,
    );

    listeners.noteon(makeMidiEvent(60, 1));
    const hex = keys.state.activeMidi.get(60);
    const baseCents = hex._baseCents;

    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 64] } });
    listeners.keyaftertouch({ message: { channel: 1, dataBytes: [60, 80] } });
    listeners.pitchbend(makePitchBendEvent(16383, 1));

    expect(keys.controller?.id).toBe("linnstrument");
    expect(keys.controllerMap).toBeNull();
    expect(applyZoneModwheel).toHaveBeenCalledWith(64);
    expect(modwheel).not.toHaveBeenCalled();
    expect(cc74).not.toHaveBeenCalled();
    expect(aftertouch).toHaveBeenCalledWith(80);
    expect(standardWheelRetune).toHaveBeenCalledTimes(1);
    expect(standardWheelRetune.mock.calls[0][0]).toBeCloseTo(baseCents + 1200, 0);
  });

  it("routes Lumatone foot timbre through CC1 once and gates waiting pickup values", () => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Lumatone",
      addListener: vi.fn((name, options, handler) => {
        listeners[name] = typeof options === "function" ? options : handler;
      }),
      removeListener: vi.fn(),
    });
    const applyZoneModwheel = vi.fn();
    const keys = createKeys(
      { midiin_device: "input-1", lumatone_foot_timbre: true },
      { layoutMode: "sequential", mpeInput: false },
      { applyZoneModwheel, rememberControllerState: vi.fn() },
    );
    keys.onModWheelChange = vi.fn();
    const forward = vi.spyOn(keys, "_passthroughCC").mockImplementation(() => {});
    const send = (cc, value) =>
      listeners.controlchange({ message: { channel: 1, dataBytes: [cc, value] } });
    send(1, 80);
    send(4, 10);
    send(4, 86); // Calibrated to 81 before pickup and forwarding.
    expect(forward.mock.calls).toEqual([
      [1, 80],
      [1, 81],
    ]);
    expect(applyZoneModwheel.mock.calls).toEqual([[80], [81]]);
    // The sequencer consumes this same callback, including picked-up CC4.
    expect(keys.onModWheelChange.mock.calls).toEqual([[80], [81]]);
    expect(keys._getControllerState().ccValues[1]).toBe(81);
    expect(keys._getControllerState().ccValues[4]).toBeUndefined();
  });

  it("dispatches MPE zone-wide CC1 once instead of once per active note", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Generic MPE Controller",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const noteModwheel = vi.fn();
    const applyZoneModwheel = vi.fn();
    const synth = {
      applyZoneModwheel,
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        modwheel: noteModwheel,
      })),
      rememberControllerState: vi.fn(),
    };
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_mpe_manager_ch: 1,
        midiin_mpe_lo_ch: 2,
        midiin_mpe_hi_ch: 16,
      },
      { layoutMode: "sequential", mpeInput: true },
      synth,
    );
    const passthroughSpy = vi.spyOn(keys, "_passthroughCC");
    keys.onModWheelChange = vi.fn();

    listeners.noteon(makeMidiEvent(60, 2));
    listeners.noteon(makeMidiEvent(64, 3));
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 96] } });

    expect(passthroughSpy).toHaveBeenCalledTimes(1);
    expect(passthroughSpy).toHaveBeenCalledWith(1, 96);
    expect(applyZoneModwheel).toHaveBeenCalledTimes(1);
    expect(applyZoneModwheel).toHaveBeenCalledWith(96);
    expect(keys.onModWheelChange).toHaveBeenCalledWith(96);
    expect(noteModwheel).not.toHaveBeenCalled();
    const stored = sessionStorage.getItem("midiin_modwheel_value");
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 92] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 89] } });
    expect(keys._getControllerState().ccValues[1]).toBe(89);
    expect(sessionStorage.getItem("midiin_modwheel_value")).toBe(stored);
    keys.settings.midiin_device = "replacement";
    window.dispatchEvent(new Event("pagehide"));
    expect(sessionStorage.getItem("midiin_modwheel_source")).toBe("input-1");
    expect(sessionStorage.getItem("midiin_modwheel_value")).toBe("89");
    keys.onModWheelChange.mockClear();
    listeners.controlchange({ message: { channel: 2, dataBytes: [74, 30] } });
    listeners.controlchange({ message: { channel: 3, dataBytes: [74, 110] } });
    expect(keys.onModWheelChange).not.toHaveBeenCalled();
  });

  it("ignores Continuum note input on reserved non-member channels outside the selected MPE zone", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Haken Audio Continuum",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 0,
      _baseCents: 0,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      release: false,
    }));

    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "hakenaudio",
        midiin_mpe_lo_ch: 2,
        midiin_mpe_hi_ch: 14,
      },
      {
        layoutMode: "sequential",
        mpeInput: true,
      },
      { makeHex: hexOn, rememberControllerState: vi.fn() },
    );

    keys.hexOn = hexOn;

    listeners.noteon(makeMidiEvent(60, 1));
    listeners.noteon(makeMidiEvent(60, 15));
    listeners.noteon(makeMidiEvent(60, 2));

    expect(keys.controller?.id).toBe("hakenaudio");
    expect(hexOn).toHaveBeenCalledTimes(1);
  });

  it("ignores Continuum per-channel expression outside the selected member-channel range", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Haken Audio Continuum",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const polyTimbre = vi.fn();
    const aftertouch = vi.fn();
    const retune = vi.fn();
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        polyTimbre,
        aftertouch,
        retune,
      })),
      rememberControllerState: vi.fn(),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "hakenaudio",
        midiin_mpe_lo_ch: 2,
        midiin_mpe_hi_ch: 14,
      },
      {
        layoutMode: "sequential",
        mpeInput: true,
        bendRange: "2/1",
      },
      synth,
    );

    listeners.noteon(makeMidiEvent(60, 2));
    listeners.controlchange({ message: { channel: 1, dataBytes: [74, 80] } });
    listeners.channelaftertouch({ message: { channel: 1, dataBytes: [70] } });
    listeners.pitchbend(makePitchBendEvent(16383, 1));
    listeners.controlchange({ message: { channel: 2, dataBytes: [74, 81] } });
    listeners.channelaftertouch({ message: { channel: 2, dataBytes: [71] } });
    listeners.pitchbend(makePitchBendEvent(16383, 2));

    expect(polyTimbre).toHaveBeenCalledTimes(1);
    expect(polyTimbre).toHaveBeenCalledWith(81);
    expect(aftertouch).toHaveBeenCalledTimes(1);
    expect(aftertouch).toHaveBeenCalledWith(71);
    expect(retune).toHaveBeenCalledTimes(1);
  });

  it.each(["scale", "hex_layout"])("ignores non-MPE Exquis pitch bend in %s without suppressing poly aftertouch", target => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Exquis", removeListener: vi.fn(),
      addListener: vi.fn((event, options, handler) => {
        listeners[event] = typeof options === "function" ? options : handler;
      }),
    });
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "exquis" },
      { target, mpeInput: false, wheelToRecent: true });
    const wheel = vi.spyOn(keys, "_handleIncomingWheelBend").mockImplementation(() => {});
    const passthrough = vi.spyOn(keys, "_passthroughPitchBend").mockImplementation(() => {});
    const mpe = vi.spyOn(keys, "_applyMpePitchBend").mockImplementation(() => {});
    const pressure = vi.spyOn(keys, "_applyPolyAftertouch").mockImplementation(() => {});
    const hex = {};
    keys.state.activeMidi.set(60, hex);
    listeners.pitchbend(makePitchBendEvent(16383, 1));
    listeners.pitchbend(makePitchBendEvent(4096, 1));
    expect(wheel).not.toHaveBeenCalled();
    expect(passthrough).not.toHaveBeenCalled();
    expect(mpe).not.toHaveBeenCalled();
    listeners.keyaftertouch({ message: { channel: 1, dataBytes: [60, 72] } });
    expect(pressure).toHaveBeenCalledWith(hex, 72);
  });

  it("binds Exquis CC32 to shared bend bypass without forwarding or duplicate transitions", () => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      name: "Exquis", removeListener: vi.fn(),
      addListener: vi.fn((event, options, handler) => {
        listeners[event] = typeof options === "function" ? options : handler;
      }),
    });
    const keys = createKeys({ midiin_device: "input-1", midiin_controller_override: "exquis" },
      { target: "hex_layout", mpeInput: true, bypassBend: false });
    keys.onBendBypassChange = vi.fn();
    const forward = vi.spyOn(keys, "_passthroughCC").mockImplementation(() => {});
    const send = (value, channel = 1) => listeners.controlchange({ message: { channel, dataBytes: [32, value] } });
    send(127, 16); // host binding is global, not a voice-channel expression
    expect(keys.inputRuntime.bypassBend).toBe(true);
    expect(keys.settings.midiin_bend_bypass).toBe(true);
    expect(keys.onBendBypassChange).toHaveBeenLastCalledWith(true);
    send(64);
    expect(keys.onBendBypassChange).toHaveBeenCalledTimes(1);
    send(63);
    expect(keys.inputRuntime.bypassBend).toBe(false);
    expect(keys.onBendBypassChange).toHaveBeenLastCalledWith(false);
    expect(forward).not.toHaveBeenCalled();
    keys._midiLearnCcCallback = vi.fn();
    send(127);
    expect(keys.inputRuntime.bypassBend).toBe(false); // learning takes precedence
  });

  it.each([33, 22])("routes Exquis sustain CC%s without remapping modulation", (sustainCC) => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Exquis",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "exquis",
        exquis_sustain_cc: sustainCC,
      },
      { layoutMode: "2d", mpeInput: true },
      { rememberControllerState: vi.fn() },
    );
    const forward = vi.spyOn(keys, "_passthroughCC").mockImplementation(() => {});
    keys.onModWheelChange = vi.fn();
    const send = (cc, value) =>
      listeners.controlchange({ message: { channel: 1, dataBytes: [cc, value] } });
    send(43, 95);
    expect(forward).toHaveBeenCalledWith(43, 95);
    expect(keys.onModWheelChange).not.toHaveBeenCalled();
    send(1, 95);
    expect(forward).toHaveBeenCalledWith(1, 95);
    expect(keys.onModWheelChange).toHaveBeenCalledWith(95);
    send(sustainCC, 127);
    expect(keys._midiSustainActive).toBe(true);
    expect(keys.state.sustain).toBe(true);
    send(sustainCC, 0);
    expect(forward).toHaveBeenCalledWith(64, 127);
    expect(forward).toHaveBeenCalledWith(64, 0);
    expect(keys._midiSustainActive).toBe(false);
    expect(keys.state.sustain).toBe(false);
    const learned = vi.fn();
    keys.setMidiCcLearnMode(true, learned);
    forward.mockClear();
    send(sustainCC, 60);
    expect(learned).toHaveBeenCalledWith(sustainCC, 1, 60);
    expect(forward).not.toHaveBeenCalled();
  });

  it("filters Continuum engine CCs before forwarding, caching and state replay", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((name, options, handler) => {
        listeners[name] = typeof options === "function" ? options : handler;
      }),
      removeListener: vi.fn(),
      name: "UM-ONE",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "hakenaudio",
        hakenaudio_glide_flip_cc: 68,
      },
      { mpeInput: true },
      { rememberControllerState: vi.fn() },
    );
    const forward = vi.spyOn(keys, "_passthroughCC").mockImplementation(() => {});
    const send = (cc, value = 64) =>
      listeners.controlchange({ message: { channel: 1, dataBytes: [cc, value] } });
    const allowed = [1, 2, 3, 4, 7, 11, 74];
    const blocked = [
      8, 9, 10, 12, 13, 18, 26, 31, 56, 64, 65, 66, 69, 81, 82, 83, 84, 85, 90, 91, 92, 93, 111,
      114, 117, 118,
    ];
    for (const cc of blocked) send(cc);
    expect(forward).not.toHaveBeenCalled();
    expect(keys._controllerCCValues.size).toBe(0);
    for (const cc of allowed) send(cc);
    expect(forward.mock.calls.map(([cc]) => cc)).toEqual(allowed);
    keys._controllerCCValues.set(13, 99); // stale state from before recognition
    expect(Object.keys(keys._getControllerState().ccValues).map(Number)).toEqual(allowed);
    const flip = vi.spyOn(keys, "_setHakenPedalGlideFlip");
    forward.mockClear();
    send(68, 127);
    send(68, 0);
    expect(flip).toHaveBeenNthCalledWith(1, true);
    expect(flip).toHaveBeenNthCalledWith(2, false);
    expect(forward).not.toHaveBeenCalled();
    const learned = vi.fn();
    keys.setMidiCcLearnMode(true, learned);
    send(12, 127);
    expect(learned).toHaveBeenCalledWith(12, 1, 127);
    expect(forward).not.toHaveBeenCalled();
  });

  it("ignores Continuum test CCs for both pedal flipping and CC learn while keeping CC66 active", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Haken Audio Continuum",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const learned = vi.fn();
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "hakenaudio",
        hakenaudio_glide_flip_cc: 67,
      },
      {
        layoutMode: "sequential",
        mpeInput: true,
      },
      { rememberControllerState: vi.fn() },
    );

    const pedalFlip = vi.spyOn(keys, "_setHakenPedalGlideFlip");
    keys.setMidiCcLearnMode(true, learned);

    listeners.controlchange({ message: { channel: 2, dataBytes: [111, 127] } });
    listeners.controlchange({ message: { channel: 2, dataBytes: [114, 127] } });
    listeners.controlchange({ message: { channel: 2, dataBytes: [117, 127] } });
    listeners.controlchange({ message: { channel: 2, dataBytes: [118, 127] } });

    expect(learned).not.toHaveBeenCalled();
    expect(pedalFlip).not.toHaveBeenCalled();

    listeners.controlchange({ message: { channel: 2, dataBytes: [67, 127] } });
    expect(learned).toHaveBeenCalledWith(67, 2, 127);

    keys.setMidiCcLearnMode(false, null);
    listeners.controlchange({ message: { channel: 2, dataBytes: [67, 127] } });
    listeners.controlchange({ message: { channel: 2, dataBytes: [67, 0] } });

    expect(pedalFlip).toHaveBeenNthCalledWith(1, true);
    expect(pedalFlip).toHaveBeenNthCalledWith(2, false);
  });

  it("consumes Continuum CC87 as hi-res LSBs for Y, Z, and X", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Haken Audio Continuum",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const polyTimbre = vi.fn();
    const aftertouch = vi.fn();
    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        polyTimbre,
        aftertouch,
        retune,
      })),
      rememberControllerState: vi.fn(),
    };

    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "hakenaudio",
      },
      {
        layoutMode: "sequential",
        mpeInput: true,
        bendRange: "2/1",
      },
      synth,
    );

    listeners.noteon(makeMidiEvent(60, 2));
    listeners.controlchange({ message: { channel: 2, dataBytes: [87, 45] } });
    listeners.controlchange({ message: { channel: 2, dataBytes: [74, 81] } });
    listeners.controlchange({ message: { channel: 2, dataBytes: [87, 23] } });
    listeners.channelaftertouch({ message: { channel: 2, dataBytes: [71] } });
    listeners.controlchange({ message: { channel: 2, dataBytes: [87, 11] } });
    listeners.pitchbend(makePitchBendEvent(12000, 2));

    expect(polyTimbre).toHaveBeenCalledWith(81, (81 << 7) | 45);
    expect(aftertouch).toHaveBeenCalledWith(71, (71 << 7) | 23);
    expect(keys._hakenMpeCC7414ByChannel.get(2)).toBe((81 << 7) | 45);
    expect(keys._hakenMpePressure14ByChannel.get(2)).toBe((71 << 7) | 23);
    expect(keys._hakenMpeBend21ByChannel.get(2)).toBe((12000 << 7) | 11);
  });

  it("smooths Exquis MPE bend only for real-time MTS outputs", () => {
    const listenersMts = {};
    const listenersRaw = {};
    const makeInput = (name, listeners) => ({
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name,
    });
    const inputs = new Map([
      ["mts-in", makeInput("Exquis", listenersMts)],
      ["raw-in", makeInput("Exquis", listenersRaw)],
    ]);
    vi.spyOn(WebMidi, "getInputById").mockImplementation((id) => inputs.get(id));

    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);

    const makeSynth = () => ({
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune: vi.fn(function retune(newCents) {
          this.cents = newCents;
        }),
      })),
      rememberControllerState: vi.fn(),
    });

    const mtsKeys = createKeys(
      {
        midiin_device: "mts-in",
        midiin_controller_override: "exquis",
        output_mts: true,
        midi_mapping: "MTS1",
      },
      {
        mpeInput: true,
        bendRange: "2/1",
      },
      makeSynth(),
    );
    const rawKeys = createKeys(
      {
        midiin_device: "raw-in",
        midiin_controller_override: "exquis",
      },
      {
        mpeInput: true,
        bendRange: "2/1",
      },
      makeSynth(),
    );

    listenersMts.noteon(makeMidiEvent(60, 10));
    listenersRaw.noteon(makeMidiEvent(60, 10));

    const mtsSpy = vi.spyOn(mtsKeys, "_applyMpePitchBend").mockImplementation(() => {});
    const rawSpy = vi.spyOn(rawKeys, "_applyMpePitchBend").mockImplementation(() => {});

    now = 1015;
    listenersMts.pitchbend(makePitchBendEvent(12288, 10));
    listenersRaw.pitchbend(makePitchBendEvent(12288, 10));

    expect(mtsSpy).toHaveBeenCalledTimes(1);
    expect(rawSpy).toHaveBeenCalledTimes(1);
    expect(mtsSpy.mock.calls[0][2]).toBe(10781);
    expect(rawSpy.mock.calls[0][2]).toBe(12288);
    expect(mtsKeys._mpeInputBendByChannel.get(10)).toBe(10781);
    expect(rawKeys._mpeInputBendByChannel.get(10)).toBe(12288);
  });

  it("routes LinnStrument channel-per-row bend to all active notes on that row channel", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const createdHexes = [];
    const synth = {
      makeHex: vi.fn((coords, cents) => {
        const hex = {
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune: vi.fn(function retune(newCents) {
            this.cents = newCents;
          }),
        };
        createdHexes.push(hex);
        return hex;
      }),
      rememberControllerState: vi.fn(),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        midi_passthrough: true,
      },
      {
        layoutMode: "sequential",
        mpeInput: false,
        perChannelExpression: true,
        bendRange: "2/1",
      },
      synth,
    );

    listeners.noteon(makeMidiEvent(60, 2));
    listeners.noteon(makeMidiEvent(61, 3));
    const row2First = createdHexes[0];
    const row3 = createdHexes[1];

    listeners.pitchbend(makePitchBendEvent(16383, 2));
    expect(row2First.retune).toHaveBeenCalledTimes(1);
    expect(row3.retune).not.toHaveBeenCalled();

    listeners.noteon(makeMidiEvent(62, 2));
    const row2Second = createdHexes[2];
    listeners.pitchbend(makePitchBendEvent(12000, 2));
    expect(row2Second.retune).toHaveBeenCalledTimes(2);
    expect(row2First.retune).toHaveBeenCalledTimes(2);

    listeners.noteoff(makeMidiEvent(62, 2));
    listeners.pitchbend(makePitchBendEvent(4096, 2));
    expect(row2First.retune).toHaveBeenCalledTimes(3);
    expect(row2Second.retune).toHaveBeenCalledTimes(2);
  });

  it("ignores LinnStrument UF X-data bend when row glide is off", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "off",
      },
      { layoutMode: "controller_geometry" },
      synth,
    );

    keys.midinoteOn(makeMidiEvent(9, 4));
    listeners.controlchange({ message: { channel: 4, dataBytes: [41, 0] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [9, 12] } });

    expect(keys.controller?.id).toBe("linnstrument");
    expect(retune).not.toHaveBeenCalled();
  });

  it("applies LinnStrument UF X-data bend when row glide follows scale/geometry", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    keys.midinoteOn(makeMidiEvent(9, 4));
    listeners.controlchange({ message: { channel: 4, dataBytes: [41, 0] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [9, 12] } });

    expect(keys.controller?.id).toBe("linnstrument");
    expect(retune).toHaveBeenCalledTimes(1);
  });

  it("parses LinnStrument UF X-data when MSB arrives before LSB", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    keys.midinoteOn(makeMidiEvent(12, 4));
    listeners.controlchange({ message: { channel: 4, dataBytes: [12, 12] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [44, 0] } });

    expect(keys.controller?.id).toBe("linnstrument");
    expect(retune).toHaveBeenCalledTimes(2);
  });

  it("updates LinnStrument UF bend from MSB changes using the latest known LSB", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(12, 4));
    listeners.controlchange({ message: { channel: 4, dataBytes: [44, 64] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [12, 12] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [12, 13] } });

    expect(retune).toHaveBeenCalledTimes(1);
  });

  it("does not bend a new LinnStrument UF note until one fresh X pair has arrived", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(12, 4));
    listeners.controlchange({ message: { channel: 4, dataBytes: [12, 12] } });
    expect(retune).not.toHaveBeenCalled();

    listeners.controlchange({ message: { channel: 4, dataBytes: [44, 64] } });
    expect(retune).toHaveBeenCalledTimes(1);
  });

  it("suppresses single-sample LinnStrument UF X spikes while keeping nearby updates", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(7, 7));
    listeners.keyaftertouch({ message: { channel: 7, dataBytes: [7, 80] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 16] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [7, 9] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 30] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 17] } });
    expect(retune).toHaveBeenCalledTimes(2);
  });

  it("applies a large LinnStrument UF X move after a confirming second sample", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(7, 7));
    listeners.keyaftertouch({ message: { channel: 7, dataBytes: [7, 80] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 16] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [7, 9] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 30] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 31] } });
    expect(retune).toHaveBeenCalledTimes(2);
  });

  it("uses a stricter LinnStrument UF X outlier threshold at low aftertouch", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
        aftertouch(value) {
          this._lastAftertouch = value;
        },
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(7, 7));
    listeners.keyaftertouch({ message: { channel: 7, dataBytes: [7, 18] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 16] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [7, 9] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 30] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 31] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 30] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 16] } });
    expect(retune).toHaveBeenCalledTimes(2);
  });

  it("can disable LinnStrument UF X spike reduction for raw-data testing", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
        aftertouch(value) {
          this._lastAftertouch = value;
        },
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_x_spike_reduction: 0,
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(7, 7));
    listeners.keyaftertouch({ message: { channel: 7, dataBytes: [7, 18] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 16] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [7, 9] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 30] } });
    expect(retune).toHaveBeenCalledTimes(2);
  });

  it("preserves one-bit LinnStrument X changes while rejecting spikes at maximum strength", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
        aftertouch(value) {
          this._lastAftertouch = value;
        },
      })),
    };

    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_x_spike_reduction: 100,
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(7, 7));
    listeners.keyaftertouch({ message: { channel: 7, dataBytes: [7, 18] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [39, 16] } });
    listeners.controlchange({ message: { channel: 7, dataBytes: [7, 9] } });
    expect(retune).toHaveBeenCalledTimes(1);
    const move = lsb => listeners.controlchange({ message: { channel: 7, dataBytes: [39, lsb] } });
    const accepted = () => keys._linnUfXFilterState.get("7.7").filtered;
    expect(accepted()).toBe((9 << 7) + 16);
    move(17);
    expect(accepted()).toBe((9 << 7) + 17);
    move(100);
    expect(accepted()).toBe((9 << 7) + 17);
    move(18);
    expect(accepted()).toBe((9 << 7) + 18);
    keys.deconstruct();
  });

  it("can smooth accepted LinnStrument UF X input without timers", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const unsmoothedRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const unsmoothedKeys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 0,
        linnstrument_x_spike_reduction: 0,
        linnstrument_x_input_smoothing: 0,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune: unsmoothedRetune,
          aftertouch(value) {
            this._lastAftertouch = value;
          },
        })),
      },
    );

    unsmoothedKeys.midinoteOn(makeMidiEvent(1, 1));
    const unsmoothedBaseCents = unsmoothedKeys.state.activeMidi.get(1)?._baseCents ?? 0;
    listeners.keyaftertouch({ message: { channel: 1, dataBytes: [1, 18] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [33, 76] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 1] } });
    const unsmoothedInitialCents = unsmoothedRetune.mock.calls.at(-1)[0];
    listeners.controlchange({ message: { channel: 1, dataBytes: [33, 16] } });
    const unsmoothedMovedCents = unsmoothedRetune.mock.calls.at(-1)[0];

    const smoothedListeners = {};
    const smoothedInput = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        smoothedListeners[eventName] =
          typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(smoothedInput);

    const smoothedRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const smoothedKeys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 0,
        linnstrument_x_spike_reduction: 0,
        linnstrument_x_input_smoothing: 100,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune: smoothedRetune,
          aftertouch(value) {
            this._lastAftertouch = value;
          },
        })),
      },
    );

    smoothedKeys.midinoteOn(makeMidiEvent(1, 1));
    const smoothedBaseCents = smoothedKeys.state.activeMidi.get(1)?._baseCents ?? 0;
    smoothedListeners.keyaftertouch({ message: { channel: 1, dataBytes: [1, 18] } });
    smoothedListeners.controlchange({ message: { channel: 1, dataBytes: [33, 76] } });
    smoothedListeners.controlchange({ message: { channel: 1, dataBytes: [1, 1] } });
    const smoothedInitialCents = smoothedRetune.mock.calls.at(-1)[0];
    smoothedListeners.controlchange({ message: { channel: 1, dataBytes: [33, 16] } });
    const smoothedMovedCents = smoothedRetune.mock.calls.at(-1)[0];

    expect(Math.abs(unsmoothedMovedCents - unsmoothedInitialCents)).toBeGreaterThan(0);
    expect(Math.abs(smoothedMovedCents - smoothedInitialCents)).toBeLessThan(
      Math.abs(unsmoothedMovedCents - unsmoothedInitialCents),
    );
    expect(Math.abs(smoothedMovedCents - smoothedBaseCents)).toBeLessThanOrEqual(
      Math.abs(unsmoothedMovedCents - unsmoothedBaseCents),
    );
  });

  it("starts a LinnStrument UF note at the finger position, then damps only later movement during onset", () => {
    const now = { value: 0 };
    vi.spyOn(performance, "now").mockImplementation(() => now.value);

    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 50,
        linnstrument_x_spike_reduction: 0,
        linnstrument_x_input_smoothing: 100,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune,
          aftertouch(value) {
            this._lastAftertouch = value;
          },
        })),
      },
    );

    listeners.noteon(makeMidiEvent(1, 1));
    const baseCents = keys.state.activeMidi.get(1)?._baseCents ?? 0;
    listeners.keyaftertouch({ message: { channel: 1, dataBytes: [1, 40] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [33, 112] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 1] } });
    const attackCents = retune.mock.calls.at(-1)[0];
    // No scoop: the attack is already bent to where the finger landed.
    expect(attackCents).not.toBeCloseTo(baseCents, 3);

    // Holding the same spot after the onset ramp keeps the attack pitch.
    now.value = 400;
    listeners.controlchange({ message: { channel: 1, dataBytes: [33, 112] } });
    expect(retune.mock.calls.at(-1)[0]).toBeCloseTo(attackCents, 6);
  });

  it("damps LinnStrument UF finger movement early in the onset ramp, then follows it fully", () => {
    const now = { value: 0 };
    vi.spyOn(performance, "now").mockImplementation(() => now.value);
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    });
    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const settings = {
      midiin_device: "input-1",
      midiin_controller_override: "linnstrument",
      linnstrument_pitch_bend_mode: "follow_scale_geometry",
      linnstrument_pitch_bend_shape: 0,
      linnstrument_x_spike_reduction: 0,
      linnstrument_x_input_smoothing: 100,
    };
    const makeHex = vi.fn((coords, cents) => ({
      coords, cents, _baseCents: cents, noteOn: vi.fn(), noteOff: vi.fn(), release: false, retune,
    }));
    createKeys(settings, { layoutMode: "controller_geometry", wheelRange: "2/1" }, { makeHex });

    // Pad column 8 centre is X = 7.5 * 2727 / 16 ≈ 1278 (msb 9, lsb 126).
    const sendX = (msb, lsb) => {
      listeners.controlchange({ message: { channel: 1, dataBytes: [40, lsb] } });
      listeners.controlchange({ message: { channel: 1, dataBytes: [8, msb] } });
    };
    listeners.noteon(makeMidiEvent(8, 1));
    sendX(9, 126);
    const attack = retune.mock.calls.at(-1)[0];

    now.value = 5; // early: a move is damped
    sendX(10, 40);
    const early = retune.mock.calls.at(-1)[0] - attack;

    now.value = 400; // after the ramp: the same move is followed in full
    sendX(10, 41);
    const late = retune.mock.calls.at(-1)[0] - attack;

    expect(Math.abs(early)).toBeGreaterThan(0);
    expect(Math.abs(early)).toBeLessThan(Math.abs(late) / 2);
  });

  it("holds the last LinnStrument UF bent pitch through low-pressure release motion until note-off", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(function noteOff() {
          this.release = true;
        }),
        release: false,
        retune,
        aftertouch(value) {
          this._lastAftertouch = value;
        },
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(8, 4));
    listeners.keyaftertouch({ message: { channel: 4, dataBytes: [8, 30] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [40, 74] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [8, 10] } });
    expect(retune).toHaveBeenCalledTimes(1);
    const bentCents = retune.mock.calls.at(-1)[0];

    listeners.keyaftertouch({ message: { channel: 4, dataBytes: [8, 12] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [40, 56] } });

    expect(retune).toHaveBeenCalledTimes(1);
    expect(retune.mock.calls.at(-1)[0]).toBe(bentCents);
  });

  it("updates LinnStrument UF glide shape at runtime without rebuilding Keys", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function runtimeShapeRetune(newCents) {
      this.cents = newCents;
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 0,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune,
        })),
      },
    );

    keys.midinoteOn(makeMidiEvent(1, 1));
    const lowShapeBaseCents = keys.state.activeMidi.get(1)?._baseCents ?? 0;
    listeners.controlchange({ message: { channel: 1, dataBytes: [33, 76] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 0] } });
    const lowShapeCents = retune.mock.calls.at(-1)[0];

    keys.updateInputRuntime(keys.inputRuntime, {
      linnstrument_pitch_bend_shape: 100,
    });
    keys.midinoteOff(makeMidiEvent(1, 1));
    retune.mockClear();

    keys.midinoteOn(makeMidiEvent(1, 1));
    const highShapeBaseCents = keys.state.activeMidi.get(1)?._baseCents ?? 0;
    listeners.controlchange({ message: { channel: 1, dataBytes: [33, 76] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 0] } });
    const highShapeCents = retune.mock.calls.at(-1)[0];

    expect(Math.abs(lowShapeCents - lowShapeBaseCents)).toBeGreaterThanOrEqual(
      Math.abs(highShapeCents - highShapeBaseCents),
    );
  });

  it("clears LinnStrument UF cached X state on note-off before a repeated press", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const retune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const synth = {
      makeHex: vi.fn((coords, cents) => ({
        coords,
        cents,
        _baseCents: cents,
        noteOn: vi.fn(),
        noteOff: vi.fn(),
        release: false,
        retune,
      })),
    };

    createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
      },
      { layoutMode: "controller_geometry", wheelRange: "64/63" },
      synth,
    );

    listeners.noteon(makeMidiEvent(12, 4));
    listeners.controlchange({ message: { channel: 4, dataBytes: [44, 64] } });
    listeners.controlchange({ message: { channel: 4, dataBytes: [12, 12] } });
    expect(retune).toHaveBeenCalledTimes(1);

    listeners.noteoff(makeMidiEvent(12, 4));
    listeners.noteon(makeMidiEvent(12, 4));
    listeners.controlchange({ message: { channel: 4, dataBytes: [12, 12] } });

    expect(retune).toHaveBeenCalledTimes(1);
  });

  it("uses LinnStrument row glide shape to control the bend curve", () => {
    const listeners = {};
    const input = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);

    const lowShapeRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const highShapeRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });

    const lowShapeKeys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 0,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune: lowShapeRetune,
        })),
      },
    );

    lowShapeKeys.midinoteOn(makeMidiEvent(1, 1));
    const lowShapeBaseCents = lowShapeKeys.state.activeMidi.get(1)?._baseCents ?? 0;
    listeners.controlchange({ message: { channel: 1, dataBytes: [33, 76] } });
    listeners.controlchange({ message: { channel: 1, dataBytes: [1, 0] } });
    expect(lowShapeRetune).not.toHaveBeenCalledTimes(0);
    const lowShapeCents = lowShapeRetune.mock.calls.at(-1)[0];

    const highShapeListeners = {};
    const highShapeInput = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        highShapeListeners[eventName] =
          typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(highShapeInput);

    const highShapeKeys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 100,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune: highShapeRetune,
        })),
      },
    );

    highShapeKeys.midinoteOn(makeMidiEvent(1, 1));
    const highShapeBaseCents = highShapeKeys.state.activeMidi.get(1)?._baseCents ?? 0;
    highShapeListeners.controlchange({ message: { channel: 1, dataBytes: [33, 76] } });
    highShapeListeners.controlchange({ message: { channel: 1, dataBytes: [1, 0] } });
    expect(highShapeRetune).not.toHaveBeenCalledTimes(0);
    const highShapeCents = highShapeRetune.mock.calls.at(-1)[0];

    expect(Math.abs(lowShapeCents - lowShapeBaseCents)).toBeGreaterThanOrEqual(
      Math.abs(highShapeCents - highShapeBaseCents),
    );
  });

  it("extends LinnStrument UF edge glide toward virtual off-grid columns", () => {
    const leftListeners = {};
    const leftInput = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        leftListeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(leftInput);

    const leftRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const leftKeys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 0,
        linnstrument_x_spike_reduction: 0,
        linnstrument_x_input_smoothing: 0,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune: leftRetune,
        })),
      },
    );

    leftListeners.noteon(makeMidiEvent(1, 1));
    const leftBaseCents = leftKeys.state.activeMidi.get(1)?._baseCents ?? 0;
    leftListeners.controlchange({ message: { channel: 1, dataBytes: [33, 0] } });
    leftListeners.controlchange({ message: { channel: 1, dataBytes: [1, 0] } });
    const leftEdgeCents = leftRetune.mock.calls.at(-1)?.[0];

    expect(leftRetune).toHaveBeenCalledTimes(1);
    expect(leftEdgeCents).toBeLessThan(leftBaseCents);

    const rightListeners = {};
    const rightInput = {
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        rightListeners[eventName] =
          typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(rightInput);

    const rightRetune = vi.fn(function retune(newCents) {
      this.cents = newCents;
    });
    const rightKeys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_pitch_bend_shape: 0,
        linnstrument_x_spike_reduction: 0,
        linnstrument_x_input_smoothing: 0,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      {
        makeHex: vi.fn((coords, cents) => ({
          coords,
          cents,
          _baseCents: cents,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          release: false,
          retune: rightRetune,
        })),
      },
    );

    rightListeners.noteon(makeMidiEvent(16, 1));
    const rightBaseCents = rightKeys.state.activeMidi.get(16)?._baseCents ?? 0;
    rightListeners.controlchange({ message: { channel: 1, dataBytes: [48, 39] } });
    rightListeners.controlchange({ message: { channel: 1, dataBytes: [16, 21] } });
    const rightEdgeCents = rightRetune.mock.calls.at(-1)?.[0];

    expect(rightRetune).toHaveBeenCalledTimes(1);
    expect(rightEdgeCents).toBeGreaterThan(rightBaseCents);
  });

  it("keeps sustained MIDI notes lit until sustain is released", () => {
    const keys = createKeys({}, { layoutMode: "sequential" });
    const hexNoteOff = vi.fn();
    const hexOn = vi.fn((coords) => ({
      coords,
      cents: 100,
      noteOff: hexNoteOff,
    }));
    const hexOff = vi.fn();

    keys.hexOn = hexOn;
    keys.hexOff = hexOff;
    keys.drawHex = vi.fn();

    keys.midinoteOn(makeMidiEvent(61));
    keys.sustainOn();
    keys.midinoteOff(makeMidiEvent(61, 1, 96, 55));

    expect(keys.state.activeMidi.size).toBe(0);
    expect(hexNoteOff).not.toHaveBeenCalled();
    expect(keys.state.sustainedNotes).toHaveLength(1);
    expect(hexOff).not.toHaveBeenCalled();

    keys.sustainOff();

    expect(hexNoteOff).toHaveBeenCalledWith(55);
    expect(keys.state.sustainedNotes).toHaveLength(0);
  });

  it("does not note-off MIDI-held notes when sustain is toggled off", () => {
    const keys = createKeys({ midi_velocity: 72 });
    const drawHex = vi.fn();
    const noteOff = vi.fn();
    const hex = {
      coords: new Point(0, 0),
      cents: 0,
      noteOff,
    };
    keys.drawHex = drawHex;
    keys.state.activeMidi.set(60, hex);
    keys.recencyStack.push(hex);
    keys.state.sustainedNotes.push([hex, 31]);
    keys.state.sustainedCoords.add("0,0");

    keys.sustainOff();

    expect(noteOff).not.toHaveBeenCalled();
    expect(keys.state.activeMidi.get(60)).toBe(hex);
    expect(keys.state.sustainedNotes).toHaveLength(0);
    expect(keys.recencyStack.front).toBe(hex);
    expect(drawHex).toHaveBeenCalled();
  });

  it("captures snapshot attack velocity from active hexes", () => {
    const keys = createKeys({ midi_velocity: 72 });
    keys.state.activeMidi.set(60, {
      coords: new Point(0, 0),
      cents: 0,
      velocity: 118,
      release: false,
    });

    const snapshot = keys.getSnapshot();

    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({
      attackVelocity: 118,
      releaseVelocity: 118,
      velocity: 118,
    });
  });

  it("captures the live scale ratio for chord proportion snapshot labels", () => {
    const synth = {
      makeHex: vi.fn(
        (coords, cents, _steps, _equaves, _equivSteps, _prev, _next, _label, velocity) => ({
          coords,
          cents,
          velocity,
          release: false,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
        }),
      ),
    };
    const tuningRuntime = {
      scale: [0, parseExactInterval("5/4").cents, parseExactInterval("3/2").cents],
      equivInterval: 1200,
      equivSteps: 3,
      degreeIntervals: [
        parseExactInterval("1/1"),
        parseExactInterval("5/4"),
        parseExactInterval("3/2"),
      ],
      equaveInterval: parseExactInterval("2/1"),
      equaveCents: 1200,
    };
    const keys = createKeys(
      {
        scale: tuningRuntime.scale,
        equivSteps: 3,
        rSteps: 1,
        drSteps: 1000,
      },
      {},
      synth,
      null,
      tuningRuntime,
    );

    const hex = keys.hexOn(new Point(1, 0), 60, 96, 0);

    expect(hex._noteContext?.scaleRatioText).toBe("5/4");
    expect(hex._noteContext?.scaleMonzo?.slice(0, 3)).toEqual([-2, 0, 1]);
  });

  it("captures the live scale ratio above the first equave for chord proportion snapshot labels", () => {
    const synth = {
      makeHex: vi.fn(
        (coords, cents, _steps, _equaves, _equivSteps, _prev, _next, _label, velocity) => ({
          coords,
          cents,
          velocity,
          release: false,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
        }),
      ),
    };
    const tuningRuntime = {
      scale: [0, parseExactInterval("5/4").cents, parseExactInterval("3/2").cents],
      equivInterval: 1200,
      equivSteps: 3,
      degreeIntervals: [
        parseExactInterval("1/1"),
        parseExactInterval("5/4"),
        parseExactInterval("3/2"),
      ],
      equaveInterval: parseExactInterval("2/1"),
      equaveCents: 1200,
    };
    const keys = createKeys(
      {
        scale: tuningRuntime.scale,
        equivSteps: 3,
        rSteps: 1,
        drSteps: 1000,
      },
      {},
      synth,
      null,
      tuningRuntime,
    );

    const hex = keys.hexOn(new Point(4, 0), 60, 96, 0);

    expect(hex._noteContext?.scaleRatioText).toBe("5/2");
    expect(hex._noteContext?.scaleMonzo?.slice(0, 3)).toEqual([-1, 0, 1]);
  });

  it("prevents the browser default action when Enter captures a snapshot", () => {
    const onTakeSnapshot = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings({ midi_velocity: 72 }),
      {},
      true,
      null,
      null,
      onTakeSnapshot,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "28/27",
        perChannelExpression: false,
        scaleBendRange: 48,
        wheelUsesInterval: false,
        wheelSemitones: 2,
        bendRange: "28/27",
      },
      null,
      null,
      null,
    );
    const preventDefault = vi.fn();
    keys.state.activeMidi.set(60, {
      coords: new Point(0, 0),
      cents: 0,
      velocity: 100,
      release: false,
    });
    keys.settings.keyCodeToCoords = {};

    keys.onKeyDown({
      code: "Enter",
      key: "Enter",
      repeat: false,
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      preventDefault,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onTakeSnapshot).toHaveBeenCalledTimes(1);
  });

  it("does not capture a snapshot on Shift+Enter", () => {
    const onTakeSnapshot = vi.fn();
    const keys = new Keys(
      makeCanvas(),
      makeSettings({ midi_velocity: 72 }),
      {},
      true,
      null,
      null,
      onTakeSnapshot,
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: false,
        seqAnchorNote: 60,
        seqAnchorChannel: 1,
        stepsPerChannel: 0,
        channelGroupSize: 1,
        legacyChannelMode: true,
        pressureMode: "recency",
        wheelToRecent: false,
        wheelRange: "28/27",
        perChannelExpression: false,
        scaleBendRange: 48,
        wheelUsesInterval: false,
        wheelSemitones: 2,
        bendRange: "28/27",
      },
      null,
      null,
      null,
    );
    keys.state.activeMidi.set(60, {
      coords: new Point(0, 0),
      cents: 0,
      velocity: 100,
      release: false,
    });

    keys.onKeyDown({
      code: "Enter",
      key: "Enter",
      repeat: false,
      shiftKey: true,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      preventDefault: vi.fn(),
    });

    expect(onTakeSnapshot).not.toHaveBeenCalled();
  });

  it("captures sustained snapshot release velocity separately from attack velocity", () => {
    const keys = createKeys({ midi_velocity: 72 });
    const hex = {
      coords: new Point(0, 0),
      cents: 0,
      velocity_played: 104,
      release: false,
    };
    keys.state.sustainedNotes.push([hex, 37]);

    const snapshot = keys.getSnapshot();

    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({
      attackVelocity: 104,
      releaseVelocity: 37,
      velocity: 104,
    });
  });

  it("plays snapshots with captured attack velocity and stops with release velocity", () => {
    const noteOff = vi.fn();
    const synth = {
      makeHex: vi.fn(() => ({
        coords: new Point(9000, 9000),
        cents: 0,
        noteOn: vi.fn(),
        noteOff,
      })),
    };
    const keys = createKeys({}, {}, synth);

    keys.playSnapshot([{ midicents: 69, attackVelocity: 111, releaseVelocity: 39 }]);
    keys.stopSnapshot();

    expect(synth.makeHex.mock.calls[0][8]).toBe(111);
    expect(noteOff).toHaveBeenCalledWith(39);
  });

  it("captures playing snapshot material together with active Continuum MPE notes", () => {
    const aftertouch = vi.fn();
    const polyTimbre = vi.fn();
    const synth = {
      makeHex: vi.fn(
        (coords, cents, _i, _j, _period, _baseCents, _untransposedCents, _label, velocity) => ({
          coords,
          cents,
          _baseCents: cents,
          velocity,
          release: false,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
          aftertouch,
          polyTimbre,
        }),
      ),
    };
    const keys = createKeys(
      {
        midiin_controller_override: "hakenaudio",
        midi_velocity: 72,
      },
      {
        target: "hex_layout",
        layoutMode: "controller_geometry",
        mpeInput: true,
        bendRange: "2/1",
      },
      synth,
    );

    keys.playSnapshot([
      {
        midicents: 69,
        attackVelocity: 111,
        releaseVelocity: 39,
        pressure: 66,
        timbre: 91,
      },
    ]);
    keys.midinoteOn(makeMidiEvent(32, 7, 88));

    const snapshot = keys.getSnapshot();

    expect(snapshot).toHaveLength(2);
    expect(snapshot.map((note) => Math.round(note.midicents * 1000) / 1000)).toContain(69);
    expect(snapshot.some((note) => note.attackVelocity === 88)).toBe(true);
    expect(
      snapshot.some(
        (note) => note.attackVelocity === 111 && note.expression.pressure === 66 / 127 &&
          note.expression.timbre === 91 / 127,
      ),
    ).toBe(true);

    aftertouch.mockClear();
    polyTimbre.mockClear();
    keys.playSnapshot(snapshot);

    expect(aftertouch).toHaveBeenCalledWith(66, 66 * 128);
    expect(polyTimbre).toHaveBeenCalledWith(91, 91 * 128);
  });

  it.each([[false, 1200, 0], [true, 1200, 0], [false, 1902, 0], [true, 1902, 1]])(
    "redraws only for changed octave colours (Spectrum %s, equave %i)", (spectrum, equave, redraws) => {
      const keys = createKeys({ spectrum_colors: spectrum });
      keys.tuning.equivInterval = equave;
      keys._snapshotHighlights = { invalidate: vi.fn() };
      keys.scheduleGridRedraw = vi.fn();
      keys.shiftOctave(1);
      expect(keys._snapshotHighlights.invalidate).toHaveBeenCalledTimes(1);
      expect(keys.scheduleGridRedraw).toHaveBeenCalledTimes(redraws);
      keys.resetOctave();
      expect(keys._snapshotHighlights.invalidate).toHaveBeenCalledTimes(2);
      expect(keys.scheduleGridRedraw).toHaveBeenCalledTimes(2 * redraws);
    },
  );

  it("keeps sounding static-bulk notes as the heard reference during immediate OCT", () => {
    const directOut = { id: "direct-out" };
    vi.spyOn(WebMidi, "getOutputById").mockReturnValue(directOut);

    const keys = createKeys({
      output_mts_bulk: true,
      mts_bulk_mode: "static",
      mts_bulk_device: "direct-out",
      mts_bulk_channel: 0,
    });
    const hex = {
      coords: new Point(1, 0),
      cents: 2500,
      retune: vi.fn(),
      noteOff: vi.fn(),
      mts: [61, 61, 0, 0],
      _baseCents: 2500,
    };
    keys.state.activeMidi.set(61, hex);
    keys.mtsSendMap = vi.fn();

    keys.shiftOctave(1, false);

    expect(hex.retune).toHaveBeenCalledWith(3700);
    expect(hex._baseCents).toBe(3700);
    expect(keys.mtsSendMap).toHaveBeenCalledWith(directOut, false, false);
    expect(keys._deferredBulkMapRefresh).toBe(false);
  });

  it("sends a protected static bulk map immediately in deferred OCT mode", () => {
    const directOut = { id: "direct-out" };
    vi.spyOn(WebMidi, "getOutputById").mockReturnValue(directOut);

    const keys = createKeys({
      output_mts_bulk: true,
      mts_bulk_mode: "static",
      mts_bulk_device: "direct-out",
      mts_bulk_channel: 0,
    });
    const hex = {
      coords: new Point(1, 0),
      cents: 100,
      retune: vi.fn(),
      noteOff: vi.fn(),
      mts: [61, 61, 0, 0],
    };
    keys.state.activeMidi.set(61, hex);
    keys.mtsSendMap = vi.fn();

    keys.shiftOctave(1, true);

    expect(hex.retune).not.toHaveBeenCalled();
    expect(keys.mtsSendMap).toHaveBeenCalledWith(directOut, true, false);
    expect(keys._deferredBulkMapRefresh).toBe(false);

    keys.state.activeMidi.delete(61);
    keys.noteOff(hex, 64);

    expect(hex.noteOff).toHaveBeenCalledWith(64);
    expect(keys.mtsSendMap).toHaveBeenCalledTimes(1);
  });

  it("also resends the bulk map for dynamic MTS bulk octave shifts", () => {
    const directOut = { id: "direct-out" };
    vi.spyOn(WebMidi, "getOutputById").mockReturnValue(directOut);

    const keys = createKeys({
      output_mts_bulk: true,
      mts_bulk_mode: "dynamic",
      mts_bulk_device: "direct-out",
      mts_bulk_channel: 0,
    });
    keys.mtsSendMap = vi.fn();

    keys.shiftOctave(1, true);

    expect(keys.mtsSendMap).toHaveBeenCalledWith(directOut, false, true);
  });

  it("protects recently released dynamic MTS bulk notes from OCT bulk-map resends during release tails", () => {
    vi.useFakeTimers();
    const directOut = { id: "direct-out" };
    vi.spyOn(WebMidi, "getOutputById").mockReturnValue(directOut);

    const keys = createKeys({
      output_mts_bulk: true,
      mts_bulk_mode: "dynamic",
      mts_bulk_device: "direct-out",
      mts_bulk_channel: 0,
    });
    const hex = {
      coords: new Point(1, 0),
      cents: 100,
      retune: vi.fn(),
      noteOff: vi.fn(),
      mts: [61, 61, 0, 0],
    };
    keys.mtsSendMap = vi.fn();

    keys.noteOff(hex, 64);
    keys.shiftOctave(1, false);

    expect(keys.mtsSendMap).toHaveBeenCalledWith(directOut, true, true);

    keys.mtsSendMap.mockClear();
    vi.advanceTimersByTime(800);
    keys.shiftOctave(1, false);

    expect(keys.mtsSendMap).toHaveBeenCalledWith(directOut, false, true);
  });

  it("updates the wheel target base after immediate OCT so older sustained notes do not snap back", () => {
    const keys = createKeys();
    const oldHex = {
      coords: new Point(1, 0),
      cents: 2500,
      _baseCents: 2500,
      retune: vi.fn(),
      noteOff: vi.fn(),
      release: false,
    };
    const newHex = {
      coords: new Point(2, 0),
      cents: 100,
      retune: vi.fn(),
      noteOff: vi.fn(),
      release: false,
    };

    keys.state.sustainedNotes = [[oldHex, 0]];
    keys.recencyStack.push(oldHex);
    keys._wheelTarget = oldHex;
    keys._wheelBaseCents = 2500;

    keys.shiftOctave(1, false);
    expect(keys._wheelBaseCents).toBe(3700);

    oldHex.retune.mockClear();
    keys.recencyStack.push(newHex);
    keys._updateWheelTarget();

    expect(oldHex.retune).not.toHaveBeenCalled();
    expect(oldHex.cents).toBe(2500);
    expect(keys._wheelTarget).toBe(newHex);
  });

  it("keeps the previous recency target at its current bent pitch when a new note takes over", () => {
    const keys = createKeys(
      {},
      {
        wheelToRecent: true,
      },
    );
    const oldHex = {
      coords: new Point(1, 0),
      cents: 1000,
      _baseCents: 1000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };
    const newHex = {
      coords: new Point(2, 0),
      cents: 2000,
      _baseCents: 2000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };

    keys.recencyStack.push(oldHex);
    keys._updateWheelTarget();
    keys._handleWheelBend(12000);
    const frozenBentPitch = oldHex.cents;

    oldHex.retune.mockClear();
    keys.recencyStack.push(newHex);
    keys._updateWheelTarget();

    expect(oldHex.retune).not.toHaveBeenCalled();
    expect(oldHex.cents).toBeCloseTo(frozenBentPitch, 5);
    expect(newHex.cents).toBeCloseTo(2000 + keys._wheelBend, 5);
  });

  it("reapplies recency wheel bend from the note base when an older note becomes front again", () => {
    const keys = createKeys(
      {},
      {
        wheelToRecent: true,
      },
    );
    const oldHex = {
      coords: new Point(1, 0),
      cents: 1000,
      _baseCents: 1000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };
    const newHex = {
      coords: new Point(2, 0),
      cents: 2000,
      _baseCents: 2000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };

    keys.recencyStack.push(oldHex);
    keys._updateWheelTarget();
    keys._handleWheelBend(12000);
    const oldFrozenPitch = oldHex.cents;

    keys.recencyStack.push(newHex);
    keys._updateWheelTarget();
    keys._handleWheelBend(14000);
    const currentWheelBend = keys._wheelBend;

    oldHex.retune.mockClear();
    keys.recencyStack.remove(newHex);
    keys._updateWheelTarget();

    expect(oldHex.retune).toHaveBeenCalledTimes(1);
    expect(oldHex.cents).toBeCloseTo(1000 + currentWheelBend, 5);
    expect(oldHex.cents).not.toBeCloseTo(oldFrozenPitch + currentWheelBend, 5);
  });

  it("does not overwrite note base with an already-bent pitch when wheel is moved before note-on", () => {
    const keys = createKeys(
      {},
      {
        wheelToRecent: true,
      },
    );
    const aHex = {
      coords: new Point(1, 0),
      cents: 1000,
      _baseCents: 1000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };
    const bHex = {
      coords: new Point(2, 0),
      cents: 2000,
      _baseCents: 2000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };
    const hexOn = vi.fn().mockReturnValueOnce(aHex).mockReturnValueOnce(bHex);
    keys.hexOn = hexOn;
    keys.hexOff = vi.fn();
    keys._wheelValue14 = 12000;
    keys._wheelBend = 0;

    keys.midinoteOn(makeMidiEvent(61));
    const aPitchAfterOnset = aHex.cents;
    expect(aHex._baseCents).toBe(1000);

    keys.midinoteOn(makeMidiEvent(62));
    keys.midinoteOff(makeMidiEvent(62));

    expect(aHex._baseCents).toBe(1000);
    expect(aHex.cents).toBeCloseTo(aPitchAfterOnset, 5);
  });

  it.each([[false, 80], [true, 80], [true, 0]])("uses optional wheel handoff portamento (%s, %s ms)", (enabled, duration) => {
    const keys = createKeys(
      {},
      {
        wheelToRecent: true,
        wheelPortamento: enabled,
        wheelPortamentoTime: duration,
      },
    );
    const aHex = {
      coords: new Point(1, 0),
      cents: 1000,
      _baseCents: 1000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };
    const bHex = {
      coords: new Point(2, 0),
      cents: 2000,
      _baseCents: 2000,
      retune: vi.fn(function (newCents) {
        this.cents = newCents;
      }),
      noteOff: vi.fn(),
      release: false,
    };

    keys.recencyStack.push(aHex);
    keys.recencyStack.push(bHex);
    keys._wheelTarget = bHex;
    keys._wheelValue14 = 12000;

    const kickSpy = vi.spyOn(keys, "_kickRetuneGlides").mockImplementation(() => {});
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);

    keys.recencyStack.remove(bHex);
    keys._updateWheelTarget(true);

    if (enabled && duration > 0) {
      expect(kickSpy).toHaveBeenCalled();
      expect(aHex.retune).not.toHaveBeenCalled();
      const target = keys._wheelHandoffGlides.get(aHex).to;
      clock.mockReturnValue(140);
      keys._tickRetuneGlides();
      expect(aHex.cents).toBeCloseTo(1000 + (target - 1000) * 0.5 ** 2.5);
      clock.mockReturnValue(180);
      keys._tickRetuneGlides();
      expect(aHex.cents).toBeCloseTo(target);
      expect(keys._wheelHandoffGlides.size).toBe(0);
    } else {
      expect(kickSpy).not.toHaveBeenCalled();
      expect(aHex.retune).toHaveBeenCalled();
    }
    expect(aHex._baseCents).toBe(1000);
    clock.mockRestore();
  });

  it.each([false, true])("retargets a wheel handoff during continuous movement without extending it (downward: %s)", (downward) => {
    const keys = createKeys({}, {
      wheelToRecent: true,
      wheelPortamento: true, wheelPortamentoTime: 80,
    });
    const hex = {
      coords: new Point(1, 0),
      cents: 1000, _baseCents: 1000, release: false,
      retune: vi.fn(function (cents) { this.cents = cents; }),
    };
    keys.recencyStack.push(hex);
    keys._wheelTarget = {};
    keys._wheelValue14 = downward ? 4000 : 12000;
    vi.spyOn(keys, "_kickRetuneGlides").mockImplementation(() => {});
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);
    keys._updateWheelTarget(true);
    const initialTarget = keys._wheelHandoffGlides.get(hex).to;
    for (const time of [105, 110, 115]) {
      clock.mockReturnValue(time);
      keys._handleWheelBend(downward ? 4000 : 12000);
      expect(hex.cents).toBeCloseTo(
        1000 + (initialTarget - 1000) * ((time - 100) / 80) ** 2.5,
      );
    }
    clock.mockReturnValue(120);
    keys._handleWheelBend(downward ? 3000 : 13000);
    expect(hex.cents).toBeCloseTo(1000 + (initialTarget - 1000) * 0.25 ** 2.5);
    for (const time of [130, 140, 150, 160, 170]) {
      clock.mockReturnValue(time);
      const value = time === 150 ? 8192 :
        time > 150 ? (downward ? 12000 : 4000) :
        (downward ? 2000 + time : 14000 - time);
      keys._handleWheelBend(value);
      const glide = keys._wheelHandoffGlides.get(hex);
      expect(glide.startAt + glide.duration).toBe(180);
    }
    const finalTarget = keys._resolveRecencyWheelTarget(hex, keys._wheelValue14).bentCents;
    clock.mockReturnValue(180);
    keys._tickRetuneGlides();
    expect(hex.cents).toBeCloseTo(finalTarget);
    expect(keys._wheelHandoffGlides.size).toBe(0);
    keys._handleWheelBend(8192);
    expect(hex.cents).toBe(1000);
    expect(hex._baseCents).toBe(1000);
    clock.mockRestore();
  });

  it("keeps the main MTS output on real-time transport even if sysex_type is stale at 126", () => {
    const output = {
      id: "mts-out",
      sendSysex: vi.fn(),
      send: vi.fn(),
    };
    vi.spyOn(WebMidi, "getOutputById").mockReturnValue(output);

    const keys = createKeys({
      output_mts: true,
      sysex_auto: false,
      midi_device: "mts-out",
      midi_channel: 0,
      midi_mapping: "MTS1",
      sysex_type: 126,
    });
    keys.midiout_data = output;

    keys.mtsSendMap();

    expect(output.sendSysex).toHaveBeenCalledTimes(128);
    expect(output.send).not.toHaveBeenCalled();
  });

  it("registers one poly-pressure listener when real-time MTS output is enabled", () => {
    const input = {
      addListener: vi.fn(),
      removeListener: vi.fn(),
      name: "Lumatone",
    };
    const output = { id: "mts-out", send: vi.fn() };
    vi.spyOn(WebMidi, "getInputById").mockReturnValue(input);
    vi.spyOn(WebMidi, "getOutputById").mockReturnValue(output);

    createKeys({
      midiin_device: "lumatone-in",
      output_mts: true,
      midi_device: "mts-out",
      midi_channel: 0,
      midi_mapping: "MTS1",
    });

    const keyAftertouchRegistrations = input.addListener.mock.calls.filter(
      ([eventName]) => eventName === "keyaftertouch",
    );
    expect(keyAftertouchRegistrations).toHaveLength(1);
  });

  it("assigns same-pitch sequential Lumatone notes on different channels to distinct hexes", () => {
    const keys = createKeys(
      {},
      {
        target: "scale",
        layoutMode: "sequential",
        perChannelExpression: true,
      },
    );
    const firstHex = { coords: new Point(0, 0), cents: 0, noteOff: vi.fn() };
    const secondHex = { coords: new Point(1, 0), cents: 0, noteOff: vi.fn() };
    keys.coordResolver.coordForSteps = vi.fn(() => firstHex.coords);
    keys.coordResolver.stepsToFullyVisibleCoords = vi.fn(() => [firstHex.coords, secondHex.coords]);
    keys.hexOn = vi.fn().mockReturnValueOnce(firstHex).mockReturnValueOnce(secondHex);
    keys.noteOff = vi.fn();
    keys.hexOff = vi.fn();

    // Both channels resolve to the same scale degree, but channel+note is the
    // voice identity, so the second live voice must get another hex of that pitch.
    keys.midinoteOn(makeMidiEvent(60, 2));
    keys.midinoteOn(makeMidiEvent(60, 3));

    expect(keys.coordResolver.coordForSteps).toHaveBeenCalledTimes(2);
    expect(keys.coordResolver.coordForSteps.mock.calls[1][0]).toBe(
      keys.coordResolver.coordForSteps.mock.calls[0][0],
    );
    expect(keys.hexOn.mock.calls[1][0]).toEqual(secondHex.coords);
    expect(firstHex.coords).not.toEqual(secondHex.coords);
    expect(keys.state.activeMidi.get(60 + 128)).toBe(firstHex);
    expect(keys.state.activeMidi.get(60 + 256)).toBe(secondHex);
    expect(firstHex._inputChannel).toBe(2);
    expect(secondHex._inputChannel).toBe(3);
    expect(keys.state.activeMidiByChannel.get(2).hexes.has(firstHex)).toBe(true);
    expect(keys.state.activeMidiByChannel.get(3).hexes.has(secondHex)).toBe(true);

    keys.midinoteOff(makeMidiEvent(60, 2, 96, 55));

    expect(keys.noteOff).toHaveBeenCalledWith(firstHex, 55);
    expect(keys.state.activeMidi.has(60 + 128)).toBe(false);
    expect(keys.state.activeMidi.get(60 + 256)).toBe(secondHex);
    expect(keys.state.activeMidiByChannel.has(3)).toBe(true);
  });
});

describe("LinnStrument 2D attack waits for the first finger position", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(overrides = {}) {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    });
    const voices = [];
    const makeHex = vi.fn((coords, cents) => {
      const hex = {
        coords, cents, _baseCents: cents, release: false,
        noteOn: vi.fn(),
        noteOff: vi.fn(function noteOff() { this.release = true; }),
        retune: vi.fn(function retune(next) { this.cents = next; }),
        aftertouch: vi.fn(function aftertouch(value) { this._lastAftertouch = value; }),
      };
      voices.push(hex);
      return hex;
    });
    const keys = createKeys(
      {
        midiin_device: "input-1",
        midiin_controller_override: "linnstrument",
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_x_spike_reduction: 0,
        ...overrides,
      },
      { layoutMode: "controller_geometry", wheelRange: "2/1" },
      { makeHex },
    );
    // Column 10, row 4, as captured from hardware: note-on, pressure, X LSB, X MSB.
    const noteOn = () => listeners.noteon({ ...makeMidiEvent(10, 4, 40), timestamp: 0 });
    const pressure = (value) => listeners.keyaftertouch({ message: { channel: 4, dataBytes: [10, value] } });
    const sendX = (msb, lsb) => {
      listeners.controlchange({ message: { channel: 4, dataBytes: [42, lsb] } });
      listeners.controlchange({ message: { channel: 4, dataBytes: [10, msb] } });
    };
    const noteOff = () => listeners.noteoff(makeMidiEvent(10, 4, 0));
    return { keys, voices, makeHex, noteOn, pressure, sendX, noteOff };
  }

  it("drops an attack still waiting for X when the input route changes", () => {
    vi.useFakeTimers();
    const { keys, makeHex, noteOn, sendX } = setup();
    noteOn();
    keys.updateInputRuntime({ ...keys.inputRuntime, layoutMode: "sequential" }, { midi_passthrough: true });
    sendX(64, 0);
    vi.advanceTimersByTime(50);
    expect(makeHex).not.toHaveBeenCalled();
    keys.deconstruct();
  });

  it("starts the note only when the X pair arrives, already at the finger pitch, with its pressure", () => {
    const { voices, makeHex, noteOn, pressure, sendX } = setup();
    noteOn();
    pressure(23);
    expect(makeHex).not.toHaveBeenCalled();

    sendX(13, 54); // x = 1718: near the right edge of column 10
    expect(makeHex).toHaveBeenCalledTimes(1);
    const hex = voices[0];
    expect(hex._lastAftertouch).toBe(23);
    expect(hex.retune).toHaveBeenCalledTimes(1);
    expect(hex.retune.mock.calls[0][0]).toBeGreaterThan(hex._baseCents);
  });

  it("starts at the pad centre when no X arrives within the wait", () => {
    vi.useFakeTimers();
    const { makeHex, voices, noteOn } = setup();
    noteOn();
    vi.advanceTimersByTime(14);
    expect(makeHex).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(makeHex).toHaveBeenCalledTimes(1);
    expect(voices[0].retune).not.toHaveBeenCalled();
  });

  it("still sounds a tap released before its first X, then ends it", () => {
    const { voices, noteOn, noteOff } = setup();
    noteOn();
    noteOff();
    expect(voices).toHaveLength(1);
    expect(voices[0].noteOn).toHaveBeenCalled();
    expect(voices[0].noteOff).toHaveBeenCalled();
  });

  it("drops a waiting note on PANIC", () => {
    vi.useFakeTimers();
    const { keys, makeHex, noteOn, sendX } = setup();
    noteOn();
    keys.panic();
    vi.advanceTimersByTime(20);
    sendX(13, 54);
    expect(makeHex).not.toHaveBeenCalled();
  });

  it("does not wait when row glide is off", () => {
    const { makeHex, noteOn } = setup({ linnstrument_pitch_bend_mode: "off" });
    noteOn();
    expect(makeHex).toHaveBeenCalledTimes(1);
  });
});

describe("MIDI In MPE manager channel", () => {
  function setup(zone) {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({
      addListener: vi.fn((eventName, maybeOptions, maybeHandler) => {
        listeners[eventName] = typeof maybeOptions === "function" ? maybeOptions : maybeHandler;
      }),
      removeListener: vi.fn(),
      name: "Roger Linn Design LinnStrument 128",
    });
    const hexOn = vi.fn((coords) => ({ coords, cents: 0, _baseCents: 0, noteOn: vi.fn(), noteOff: vi.fn(), release: false }));
    const keys = createKeys({ midiin_device: "input-1", midi_passthrough: true, ...zone },
      { layoutMode: "sequential", mpeInput: true }, { makeHex: hexOn, rememberControllerState: vi.fn() });
    keys.hexOn = hexOn;
    return { listeners, hexOn, keys };
  }
  afterEach(() => vi.restoreAllMocks());

  it("plays notes on every channel when the manager is Off and members are 1–16", () => {
    const { listeners, hexOn } = setup({ midiin_mpe_input_manager_ch: "off", midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 16 });
    for (const channel of [1, 2, 9, 16]) listeners.noteon(makeMidiEvent(60, channel));
    expect(hexOn).toHaveBeenCalledTimes(4);
  });

  it("uses Exquis' fixed voice channels, not a zone stored for another controller", () => {
    const { keys } = setup({ midiin_controller_override: "exquis", midiin_mpe_lo_ch: 3, midiin_mpe_hi_ch: 4 });
    expect(keys.controller?.id).toBe("exquis");
    expect(keys._acceptsMpeInputChannel(9)).toBe(true);
    expect(keys._acceptsMpeInputChannel(15)).toBe(true);
    expect(keys._acceptsMpeInputChannel(16)).toBe(false);
  });

  it("releases a note and a pedal whose channel left the zone while held", () => {
    const { listeners, keys } = setup({ midiin_mpe_input_manager_ch: "1", midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 15 });
    const cc = (channel, number, value) => listeners.controlchange({ message: { channel, dataBytes: [number, value] } });
    listeners.noteon(makeMidiEvent(60, 2));
    cc(2, 64, 127);
    expect(keys.state.activeMidi.size).toBe(1);
    expect(keys._midiSustainActive).toBe(true);
    keys.settings.midiin_mpe_lo_ch = 3;
    listeners.noteon(makeMidiEvent(62, 2));
    expect(keys.state.activeMidi.size).toBe(1);
    listeners.noteoff(makeMidiEvent(60, 2));
    cc(2, 64, 0);
    expect(keys.state.activeMidi.size).toBe(0);
    expect(keys._midiSustainActive).toBe(false);
  });

  it("lets only the held pedal's own release through on a channel that left the zone", () => {
    const { listeners, keys } = setup({ midiin_mpe_input_manager_ch: "1", midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 15 });
    const cc = (channel, number, value) => listeners.controlchange({ message: { channel, dataBytes: [number, value] } });
    keys.onModWheelChange = vi.fn();
    listeners.noteon(makeMidiEvent(60, 2));
    cc(2, 64, 127);
    keys.settings.midiin_mpe_lo_ch = 3;
    cc(2, 1, 10);
    expect(keys.onModWheelChange).not.toHaveBeenCalled();
    expect(keys._midiSustainActive).toBe(true);
    cc(2, 64, 0);
    expect(keys._midiSustainActive).toBe(false);
  });

  it("follows MIDI In's own manager, not MPE output's", () => {
    const { keys } = setup({ midiin_mpe_input_manager_ch: "16", midiin_mpe_manager_ch: "1", midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 15 });
    expect(keys._acceptsMpeInputChannel(16, { includeManager: true })).toBe(true);
    expect(keys._acceptsMpeInputChannel(1, { includeManager: true })).toBe(false);
  });
});

describe("syncControllerAutoColors", () => {
  const lumatoneKeys = (extra = {}) => ({
    controller: { id: "lumatone" },
    settings: { lumatone_led_sync: true },
    _canAutoSendLumatoneColors: () => true,
    autoSyncLumatoneLEDs: vi.fn(),
    ...extra,
  });

  it("lets App choose layout or colours for the Lumatone", () => {
    const requestLumatoneAutoSync = vi.fn();
    const keys = lumatoneKeys({ requestLumatoneAutoSync });
    syncControllerAutoColors.call(keys);
    expect(requestLumatoneAutoSync).toHaveBeenCalledWith(keys);
    expect(keys.autoSyncLumatoneLEDs).not.toHaveBeenCalled();
  });

  it("sends colours without an App hook", () => {
    const keys = lumatoneKeys();
    syncControllerAutoColors.call(keys);
    expect(keys.autoSyncLumatoneLEDs).toHaveBeenCalledOnce();
  });
});

describe("MIDI with Incoming Tuning", () => {
  const hzOf = midicents => 440 * Math.pow(2, (midicents - 69) / 12);
  const centsOf = midicents => (midicents - 69) * 100; // fundamental 440 = degree 0
  const recordingSynth = (voices) => create_composite_synth([{ family: "sample",
    makeHex: (coords, cents) => {
      const hex = { coords, cents, release: false, noteOn: vi.fn(), noteOff: vi.fn(),
        retune: vi.fn(function (value) { this.cents = value; }) };
      voices.push(hex);
      return hex;
    } }]);
  const incomingKeys = (voices, runtime = {}, settings = {}, tuningRuntime = null) => {
    const listeners = {};
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic",
      addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
    const keys = createKeys({ midiin_device: "input-1", ...settings },
      { target: "scale", incomingTuning: true, ...runtime }, recordingSynth(voices), null, tuningRuntime);
    keys.hexOff = vi.fn();
    return { keys, listeners };
  };
  const mtsNote = (note, midicents) => {
    const semis = Math.floor(midicents);
    const fine = Math.round((midicents - semis) * 16384);
    return { message: { data: [0xf0, 0x7f, 0x7f, 0x08, 0x02, 0, 1, note, semis, fine >> 7, fine & 0x7f, 0xf7] } };
  };

  it("plays an MTS-tuned note at its incoming pitch without lighting a key", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices);
    keys.drawHex = vi.fn();
    try {
      listeners.sysex(mtsNote(60, 60.31));
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(voices).toHaveLength(2);
      expect(voices[0].cents).toBeCloseTo(centsOf(60.31), 2);
      expect(voices[1].cents).toBeCloseTo(centsOf(64), 6);
      // Placeholder keys, as for Sequencer voices: one per note, never drawn.
      expect(voices[0].coords.x).toBeLessThanOrEqual(-9000);
      expect(voices[1].coords).not.toEqual(voices[0].coords);
      expect(keys.drawHex).not.toHaveBeenCalled();
    } finally { keys.deconstruct(); }
  });

  it("plays notes without MTS tuning in 12edo", () => {
    const voices = [];
    const { keys } = incomingKeys(voices, {}, { scale: [0, 386.3137, 701.955], equivSteps: 3 });
    try {
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(voices[0].cents).toBeCloseTo(centsOf(64), 6);
    } finally { keys.deconstruct(); }
  });

  it("retunes a sounding note when MTS changes it", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices);
    try {
      keys.midinoteOn(makeMidiEvent(62, 1));
      const coords = voices[0].coords;
      listeners.sysex(mtsNote(62, 61.8));
      expect(voices[0].retune.mock.calls.at(-1)[0]).toBeCloseTo(centsOf(61.8), 2);
      expect(voices[0].coords).toBe(coords);
      expect(keys._mtsInputTable.get(62)).toBeCloseTo(hzOf(61.8), 3);
    } finally { keys.deconstruct(); }
  });

  it("follows MPE bends from the incoming note, not from its key", () => {
    const voices = [];
    const { keys } = incomingKeys(voices, { mpeInput: true, scaleBendRange: 12 });
    try {
      keys._scaleModePreBend.set(2, 8192 + 2048); // +3 semitones before the note
      keys._mpeInputBendByChannel.set(2, 8192 + 2048);
      keys.midinoteOn(makeMidiEvent(60, 2));
      expect(voices[0].cents).toBeCloseTo(centsOf(63), 6);
      expect(voices[0].retune).not.toHaveBeenCalled();
      const entry = keys.state.activeMidiByChannel.get(2);
      keys._applyMpePitchBend(entry, 2, 8192 + 1024); // +1.5 semitones
      expect(voices[0].retune.mock.calls.at(-1)[0]).toBeCloseTo(centsOf(61.5), 6);
      keys._applyMpePitchBend(entry, 2, 8192);
      expect(voices[0].retune.mock.calls.at(-1)[0]).toBeCloseTo(centsOf(60), 6);
    } finally { keys.deconstruct(); }
  });

  it.each([
    ["Snap", { incomingTuning: false, incomingSnap: true, incomingSnapDrift: 0, incomingSnapWindowMs: 0 }],
    ["Nearest Scale Degree", { incomingTuning: false, incomingSnap: false }],
  ])("%s: an MPE bend moves the note from the bend held at its attack, as without Snap", (_, mode) => {
    const voices = [];
    const { keys } = incomingKeys(voices, { mpeInput: true, scaleBendRange: 12, bendRange: null, ...mode });
    try {
      const semis = value => Math.round(8192 + value / 12 * 8192);
      keys._scaleModePreBend.set(2, semis(3));
      keys._mpeInputBendByChannel.set(2, semis(3));
      keys.midinoteOn(makeMidiEvent(60, 2));
      // The attack takes the key nearest its bent pitch.
      expect(voices[0].cents).toBeCloseTo(centsOf(63), 6);
      const entry = keys.state.activeMidiByChannel.get(2);
      keys._applyMpePitchBend(entry, 2, semis(3));
      expect(voices[0].retune.mock.calls.at(-1)[0]).toBeCloseTo(centsOf(63), 1);
      keys._applyMpePitchBend(entry, 2, semis(1.5));
      expect(voices[0].retune.mock.calls.at(-1)[0]).toBeCloseTo(centsOf(61.5), 1);
      keys._applyMpePitchBend(entry, 2, semis(0));
      expect(voices[0].retune.mock.calls.at(-1)[0]).toBeCloseTo(centsOf(60), 1);
    } finally { keys.deconstruct(); }
  });

  it("keeps incoming pitch when the key's scale degree is retuned", () => {
    const voices = [];
    const { keys } = incomingKeys(voices);
    try {
      keys.midinoteOn(makeMidiEvent(69, 1)); // degree 0
      keys.updateScaleDegree(0, 20);
      keys._tickRetuneGlides?.();
      expect(voices[0].retune).not.toHaveBeenCalled();
      expect(voices[0].cents).toBeCloseTo(0, 6);
    } finally { keys.deconstruct(); }
  });

  it("takes no part in MOD: never its source and never its target", () => {
    const voices = [];
    const { keys } = incomingKeys(voices);
    try {
      keys.midinoteOn(makeMidiEvent(60, 1));
      expect(keys.armModulation()).toBe(true);
      expect(keys.getModulationState().sourceHex ?? null).toBeNull();
      const commit = vi.spyOn(keys, "_commitPendingModulationTarget");
      keys.midinoteOn(makeMidiEvent(67, 1));
      expect(commit).not.toHaveBeenCalled();
      expect(keys.getModulationState().mode).toBe("awaiting_target");
      expect(voices).toHaveLength(2);
    } finally { keys.deconstruct(); }
  });

  it("snaps to the nearest key and lights it with Snap to Current Hexatone Tuning, still outside MOD", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, { incomingTuning: false, incomingSnap: true, incomingSnapWindowMs: 0 });
    keys.drawHex = vi.fn();
    try {
      listeners.sysex(mtsNote(60, 60.31));
      keys.midinoteOn(makeMidiEvent(60, 1));
      expect(voices[0].cents).toBeCloseTo(centsOf(60), 6);
      expect(voices[0].coords.x).toBeGreaterThan(-9000);
      expect(keys.drawHex).toHaveBeenCalled();
      expect(keys.armModulation()).toBe(true);
      expect(keys.getModulationState().sourceHex ?? null).toBeNull();
      const commit = vi.spyOn(keys, "_commitPendingModulationTarget");
      keys.midinoteOn(makeMidiEvent(67, 1));
      expect(commit).not.toHaveBeenCalled();
    } finally { keys.deconstruct(); }
  });

  it.each([true, false])("switching Snap retunes held notes in place, rearticulation %s", (rearticulate) => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices);
    localStorage.setItem("hexatone_rearticulate_patch_changes", String(rearticulate));
    try {
      listeners.sysex(mtsNote(60, 60.31));
      keys.midinoteOn(makeMidiEvent(60, 1, 90));
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: false, incomingSnap: true, incomingSnapWindowMs: 0 });
      expect(voices).toHaveLength(1);
      expect(voices[0].noteOff).not.toHaveBeenCalled();
      // Snapped, retuned in place on its key.
      expect(voices.at(-1).cents).toBeCloseTo(centsOf(60), 2);
      expect([...keys.state.activeMidi.values()][0].coords.x).toBeGreaterThan(-9000);
      expect(keys.state.activeMidi.size).toBe(1);
      // New notes follow the switch either way.
      keys.midinoteOn(makeMidiEvent(62, 1));
      expect(voices.at(-1).coords.x).toBeGreaterThan(-9000);
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("switching Snap off and on without rearticulation retunes sounding notes in place, sustained ones too", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, { incomingSnapWindowMs: 0 });
    localStorage.setItem("hexatone_rearticulate_patch_changes", "false");
    try {
      listeners.sysex(mtsNote(60, 60.31));
      keys.midinoteOn(makeMidiEvent(60, 1, 90));
      keys.sustainOn();
      keys.midinoteOn(makeMidiEvent(64, 1, 90));
      keys.midinoteOff(makeMidiEvent(64, 1));
      const exact = keys.inputRuntime;
      const snap = { ...exact, incomingTuning: false, incomingSnap: true };
      for (let pass = 0; pass < 2; pass++) {
        keys.updateInputRuntime(snap);
        expect(voices).toHaveLength(2);
        expect(voices[0].cents).toBeCloseTo(centsOf(60), 6);
        expect(voices[1].cents).toBeCloseTo(centsOf(64), 6);
        const held = keys.state.activeMidi.get(60);
        expect(held.coords.x).toBeGreaterThan(-9000);
        const lit = held.coords;
        keys.updateInputRuntime(exact);
        expect(voices).toHaveLength(2);
        expect(voices[0].cents).toBeCloseTo(centsOf(60.31), 2);
        expect(voices[1].cents).toBeCloseTo(centsOf(64), 6);
        expect(held.coords.x).toBeLessThanOrEqual(-9000);
        expect(keys.hexOff).toHaveBeenCalledWith(lit);
        // Snapped again, it enters afresh.
        expect(held._incomingSnapEntryCents).toBeUndefined();
      }
      // Back at its incoming pitch, the note follows MTS again.
      listeners.sysex(mtsNote(60, 59.8));
      expect(voices[0].cents).toBeCloseTo(centsOf(59.8), 2);
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("switching Snap with rearticulation on still retunes held and sustained notes in place, both ways", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, { incomingSnapWindowMs: 0 });
    localStorage.setItem("hexatone_rearticulate_patch_changes", "true");
    try {
      listeners.sysex(mtsNote(60, 60.31));
      listeners.sysex(mtsNote(64, 64.2));
      keys.sustainOn();
      keys.midinoteOn(makeMidiEvent(64, 1, 90));
      keys.midinoteOff(makeMidiEvent(64, 1));
      keys.midinoteOn(makeMidiEvent(60, 1, 90));
      const [sustained] = voices;
      const [, held] = voices;
      const exact = keys.inputRuntime;
      keys.updateInputRuntime({ ...exact, incomingTuning: false, incomingSnap: true });
      // No new attack: both retune where they are.
      expect(voices).toHaveLength(2);
      expect(held.cents).toBeCloseTo(centsOf(60), 6);
      expect(sustained.cents).toBeCloseTo(centsOf(64), 6);
      expect(held.noteOff).not.toHaveBeenCalled();
      expect(sustained.noteOff).not.toHaveBeenCalled();
      keys.updateInputRuntime(exact);
      expect(voices).toHaveLength(2);
      expect(held.cents).toBeCloseTo(centsOf(60.31), 2);
      expect(sustained.cents).toBeCloseTo(centsOf(64.2), 2);
      // The key still owns its note: letting go ends it under the pedal.
      keys.midinoteOff(makeMidiEvent(60, 1));
      expect(keys.state.activeMidi.size).toBe(0);
      expect(keys.state.sustainedNotes.map(([hex]) => hex)).toHaveLength(2);
      keys.sustainOff();
      expect(held.noteOff).toHaveBeenCalled();
      expect(sustained.noteOff).toHaveBeenCalled();
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  // 60.55 alone snaps to 61. With 64.40 (a 385¢ interval), the chord search
  // prefers a 400¢ pair: New Notes Adapt keeps 61 and lifts the new note to 65;
  // All Notes Adapt places both from their played pitches: 60 and 64.
  const snapRuntime = (adapt, extra = {}) => ({ incomingTuning: false, incomingSnap: true,
    incomingSnapDrift: 66, incomingSnapAdapt: adapt, incomingSnapWindowMs: 0, ...extra });
  const tuneChord = listeners => { listeners.sysex(mtsNote(60, 60.55)); listeners.sysex(mtsNote(64, 64.4)); };

  it("Chord Drift 0 snaps each incoming note to its nearest key", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapDrift: 0 }));
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(voices.map(v => v.cents)).toEqual([centsOf(61), centsOf(64)]);
    } finally { keys.deconstruct(); }
  });

  it("New Notes Adapt places a new note to fit the sounding chord", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new"));
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(voices.map(v => v.cents)).toEqual([centsOf(61), centsOf(65)]);
    } finally { keys.deconstruct(); }
  });

  it.each([false, true])("All Notes Adapt places all notes again, in place (rearticulate %s)", (rearticulate) => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("all"));
    localStorage.setItem("hexatone_rearticulate_patch_changes", String(rearticulate));
    try {
      tuneChord(listeners);
      const sounding = () => [...keys.state.activeMidi.values()].map(hex => hex.cents).sort((a, b) => a - b);
      // Either order gives the same keys.
      keys.midinoteOn(makeMidiEvent(64, 1));
      keys.midinoteOn(makeMidiEvent(60, 1));
      expect(sounding()).toEqual([centsOf(60), centsOf(64)]);
      keys.midinoteOff(makeMidiEvent(64, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(sounding()).toEqual([centsOf(60), centsOf(64)]);
      // Alone, 60.55 returns to its nearest key, retuned without a new attack.
      keys.midinoteOff(makeMidiEvent(64, 1));
      expect(sounding()).toEqual([centsOf(61)]);
      expect(voices).toHaveLength(4);
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("All Notes Adapt follows the drift fader at once, the same way each time", () => {
    const voices = [];
    const runtime = snapRuntime("all");
    const { keys, listeners } = incomingKeys(voices, runtime);
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      const sounding = () => [...keys.state.activeMidi.values()].map(hex => hex.cents).sort((a, b) => a - b);
      for (let pass = 0; pass < 2; pass++) {
        keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapDrift: 0 });
        expect(sounding()).toEqual([centsOf(61), centsOf(64)]);
        keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapDrift: 66 });
        expect(sounding()).toEqual([centsOf(60), centsOf(64)]);
      }
    } finally { keys.deconstruct(); }
  });

  it("All Notes Adapt follows Interval Deviation the same way each time", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("all", { incomingSnapDrift: 30 }));
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      const sounding = () => [...keys.state.activeMidi.values()].map(hex => hex.cents).sort((a, b) => a - b);
      const shared = sounding();
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapDeviation: 66 });
      const deviated = sounding();
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapDeviation: 0 });
      expect(sounding()).toEqual(shared);
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapDeviation: 66 });
      expect(sounding()).toEqual(deviated);
    } finally { keys.deconstruct(); }
  });

  it("All Notes Adapt Stability measures from each note's entry key, so the fader retraces", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("all", { incomingSnapStability: 100 }));
    try {
      tuneChord(listeners);
      const sounding = () => [...keys.state.activeMidi.values()].map(hex => hex.cents).sort((a, b) => a - b);
      // 60.55 enters alone on its nearest key; 100% keeps it there.
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      const stable = sounding();
      expect(stable[0]).toBe(centsOf(61));
      for (let pass = 0; pass < 2; pass++) {
        keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapStability: 0 });
        expect(sounding()).toEqual([centsOf(60), centsOf(64)]);
        keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapStability: 100 });
        expect(sounding()).toEqual(stable);
      }
    } finally { keys.deconstruct(); }
  });

  it("Auto Adapt retunes a sounding note in place, by at most a comma and within Chord Drift, when a new note cannot avoid a false fifth", () => {
    // 5-limit JI on A with both 10/9 and 9/8. 12edo B then F#: B takes 9/8 and
    // F# 5/3, a 40/27; no key makes 3/2 above 9/8, but B can drop a comma to
    // 10/9, 17.6¢ below the B played: Chord Drift 18 allows it, 14 does not.
    const ji13 = normalizeWorkspaceForKeys(createScaleWorkspace({
      scale: ["16/15", "10/9", "9/8", "6/5", "5/4", "4/3", "45/32", "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"],
      equivSteps: 13, fundamental: 440,
    }));
    const cents = ratio => 1200 * Math.log2(ratio);
    const heard = (adapt, drift = 18) => {
      const voices = [];
      const { keys } = incomingKeys(voices, snapRuntime(adapt, { incomingSnapDrift: drift, incomingSnapDeviation: 18,
        incomingSnapRadius: "harmonic", incomingSnapProtect: "quarter", incomingSnapModDepth: 0 }), { equivSteps: 13 }, ji13);
      try {
        keys.midinoteOn(makeMidiEvent(71, 1));
        keys.midinoteOn(makeMidiEvent(78, 1));
        return { count: voices.length, pitches: [71, 78].map(note => keys.state.activeMidi.get(note).cents) };
      } finally { keys.deconstruct(); }
    };
    const fresh = heard("new");
    expect(fresh.pitches[0]).toBeCloseTo(cents(9 / 8), 6);
    expect(fresh.pitches[1]).toBeCloseTo(cents(5 / 3), 6);
    const auto = heard("auto");
    expect(auto.count).toBe(2);
    expect(auto.pitches[0]).toBeCloseTo(cents(10 / 9), 6);
    expect(auto.pitches[1]).toBeCloseTo(cents(5 / 3), 6);
    expect(heard("auto", 14).pitches[0]).toBeCloseTo(cents(9 / 8), 6);
  });

  it("Auto Adapt ends 31-Vicentino's meantone fifth on 3/2 in the 55-tone 19-limit set (fifths before thirds)", async () => {
    // Degrees 4 22 11, then 19 and 1 over 11, then 11 released. Degree 1 cannot
    // keep both its 5/4 to 11 and its 3/2 to 19: Auto keeps the fifth.
    const vic = (await import("../../hexatone_tab/preset-tunings/extended-meantone/31-vicentino-i-1555-1-4-comma-g-a.json")).default;
    const set = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/55-19-limit-256.json")).default;
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace({ ...set, fundamental: 260.7, reference_degree: 0 }));
    const vc = deg => deg === 0 ? 0 : Number(vic.scale[deg - 1]);
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("auto", { incomingSnapDrift: 20, incomingSnapDeviation: 20,
      incomingSnapProtect: "quarter", incomingSnapModDepth: 100, incomingSnapModSteps: 2 }),
    { scale: set.scale, equivSteps: 55, fundamental: 260.7, reference_degree: 0 }, tuning);
    const note = deg => 40 + deg;
    [4, 22, 11, 19, 1].forEach(deg =>
      listeners.sysex(mtsNote(note(deg), 69 + 12 * Math.log2(260.7 * 2 ** (vc(deg) / 1200) / 440))));
    try {
      [4, 22, 11].forEach(deg => keys.midinoteOn(makeMidiEvent(note(deg), 1)));
      keys.midinoteOff(makeMidiEvent(note(4), 1));
      keys.midinoteOff(makeMidiEvent(note(22), 1));
      keys.midinoteOn(makeMidiEvent(note(19), 1));
      keys.midinoteOn(makeMidiEvent(note(1), 1));
      keys.midinoteOff(makeMidiEvent(note(11), 1));
      const fifth = keys.state.activeMidi.get(note(19)).cents - keys.state.activeMidi.get(note(1)).cents;
      expect(fifth).toBeCloseTo(1200 * Math.log2(3 / 2), 6);
    } finally { keys.deconstruct(); }
  });

  it("snaps an incoming note to its own pitch after a Moveable Do / Fixed Layout modulation", () => {
    for (const style of ["moveable_do", "fixed_do"]) for (const snap of [false, true]) {
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic", addListener: vi.fn(), removeListener: vi.fn() });
      const voices = [];
      const route = [{ sourceDegree: 0, targetDegree: 7, count: 0, transpositionDeltaCents: -700, deltaRSteps: 1, deltaDrSteps: 0,
        strategy: style === "fixed_do" ? "reinterpret_surface_from_target" : "retune_surface_to_source" }];
      const keys = createKeys({ midiin_device: "input-1", modulation_style: style, equivSteps: 12,
        scale: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200] },
      snap ? { target: "scale", incomingSnap: true, incomingSnapDrift: 0, incomingSnapWindowMs: 0 } : { target: "scale" },
      recordingSynth(voices), route);
      keys.hexOff = vi.fn();
      try {
        keys.stepModulationHistory(1);
        keys.midinoteOn(makeMidiEvent(69, 1));
        // Plain scale input under Moveable Do follows the moved scale.
        const expected = style === "moveable_do" && !snap ? centsOf(69) - 700 : centsOf(69);
        expect(voices.at(-1).cents).toBeCloseTo(expected, 6);
      } finally { keys.deconstruct(); }
    }
  });

  it("a note held in the Chord Window keeps its pitch when the modulation changes before it sounds", () => {
    vi.useFakeTimers();
    for (const style of ["moveable_do", "fixed_do"]) {
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic", addListener: vi.fn(), removeListener: vi.fn() });
      const voices = [];
      const route = [{ sourceDegree: 0, targetDegree: 5, count: 0, transpositionDeltaCents: -500, deltaRSteps: 1, deltaDrSteps: 0,
        strategy: "retune_surface_to_source" }];
      const keys = createKeys({ midiin_device: "input-1", modulation_style: style, equivSteps: 12,
        scale: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200] },
      { target: "scale", incomingSnap: true, incomingSnapDrift: 10, incomingSnapWindowMs: 40 },
      recordingSynth(voices), route);
      keys.hexOff = vi.fn();
      try {
        keys.midinoteOn(makeMidiEvent(69, 1));
        expect(voices).toHaveLength(0);
        keys.stepModulationHistory(1);
        vi.advanceTimersByTime(50);
        expect(voices.at(-1).cents).toBeCloseTo(centsOf(69), 6);
      } finally { keys.deconstruct(); }
    }
    vi.useRealTimers();
  });

  it("Snap's chord search relates only notes of the current modulation", async () => {
    const { soundingChord } = await import("./incoming-snap-search.js");
    for (const style of ["moveable_do", "fixed_do"]) {
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic", addListener: vi.fn(), removeListener: vi.fn() });
      const voices = [];
      const route = [{ sourceDegree: 0, targetDegree: 5, count: 0, transpositionDeltaCents: 498.045, deltaRSteps: 1, deltaDrSteps: 0,
        strategy: "retune_surface_to_source" }];
      const keys = createKeys({ midiin_device: "input-1", modulation_style: style, equivSteps: 12,
        scale: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200] },
      { target: "scale", incomingSnap: true, incomingSnapDrift: 10, incomingSnapAdapt: "all", incomingSnapWindowMs: 0 },
      recordingSynth(voices), route);
      keys.hexOff = vi.fn();
      try {
        const chord = () => soundingChord(keys, false).map(entry => entry.hex._notePlayed % 128);
        keys.midinoteOn(makeMidiEvent(69, 1));
        expect(chord()).toEqual([69]);
        keys.stepModulationHistory(1);
        // A sounds on at its pitch, outside the new modulation's chord.
        const a = voices.at(-1).cents;
        keys.midinoteOn(makeMidiEvent(76, 1));
        expect(chord()).toEqual([76]);
        expect(voices[0].cents).toBeCloseTo(a, 9);
        expect(soundingChord(keys, false, { everyModulation: true })).toHaveLength(2);
        // Back in A's modulation, A belongs again, E no longer.
        keys.stepModulationHistory(-1);
        expect(chord()).toEqual([69]);
      } finally { keys.deconstruct(); }
    }
  });

  it("a HISTORY row mended to fit the scale steps with its new interval, at count 0 only", () => {
    vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic", addListener: vi.fn(), removeListener: vi.fn() });
    const voices = [];
    const route = [{ sourceDegree: 0, targetDegree: 7, count: 0, transpositionDeltaCents: -700, deltaRSteps: 1, deltaDrSteps: 0,
      strategy: "retune_surface_to_source" }];
    const keys = createKeys({ midiin_device: "input-1", equivSteps: 12,
      scale: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200] }, { target: "scale" }, recordingSynth(voices), route);
    keys.hexOff = vi.fn();
    try {
      expect(keys.replaceModulationRoute(0, { ...route[0], targetDegree: 5, transpositionDeltaCents: -500 })).toBe(true);
      expect(keys.getModulationState().history[0]).toMatchObject({ targetDegree: 5, transpositionDeltaCents: -500, count: 0 });
      keys.stepModulationRoute(0, 1);
      expect(keys._activeFrame().transpositionCents).toBeCloseTo(-500, 9);
      expect(keys.replaceModulationRoute(0, route[0])).toBe(false);
      expect(keys.getModulationState().history[0].targetDegree).toBe(5);
      // A route following its pitches to new degrees keeps its count and frame.
      expect(keys.replaceModulationRoute(0, { ...keys.getModulationState().history[0], targetDegree: 6 }, { keepCount: true })).toBe(true);
      expect(keys.getModulationState().history[0]).toMatchObject({ targetDegree: 6, count: 1 });
      expect(keys._activeFrame().transpositionCents).toBeCloseTo(-500, 9);
    } finally { keys.deconstruct(); }
  });

  it("switching Snap on after a modulation places a held incoming note as a note played now", async () => {
    const tree = (await import("../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json")).default;
    for (const style of ["moveable_do", "fixed_do"]) {
      const base = { ...tree, modulation_style: style, modulation_library: undefined, midiin_device: "input-1" };
      const routes = tree.modulation_library.map(entry => ({ ...entry, count: 0 }));
      const listeners = {};
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic",
        addListener: (name, handler) => { listeners[name] = handler; }, removeListener: vi.fn() });
      const voices = [];
      const keys = createKeys(base, { target: "scale", incomingTuning: true, incomingSnapWindowMs: 0 },
        recordingSynth(voices), routes, normalizeWorkspaceForKeys(createScaleWorkspace(base)));
      keys.hexOff = vi.fn();
      try {
        keys.midinoteOn(makeMidiEvent(69, 1));
        keys.setModulationRouteCount(0, 1);
        keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: false, incomingSnap: true });
        keys.midinoteOn(makeMidiEvent(69, 2));
        expect(voices).toHaveLength(2);
        expect(voices[0].cents, style).toBeCloseTo(voices[1].cents, 6);
      } finally { keys.deconstruct(); }
    }
  });

  it("Commit in place keeps every key, sounding note, and screen position", async () => {
    const { commitModulationHistoryToPreset, committedCenter } = await import("../tuning/commit-modulation.js");
    const { resolveSequenceSnapRuntime } = await import("../../sequencer_tab/runtime-pitch-map.js");
    // Sequencer Snap's runtime, as App resolves it from the tuning and the live surface.
    const sequencerFundamental = (keys, tuning) => resolveSequenceSnapRuntime(tuning,
      keys._effectiveScaleRuntimeForFrame(keys._activeFrame()),
      { ...keys.settings, fundamental: keys.tuningFundamental() }).fundamental;
    const { normalizeStructural } = await import("../persistence/normalize-settings.js");
    const tree = (await import("../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json")).default;
    const centre = keys => ({ x: keys.settings.centerHexOffset.x + (keys.settings.runtime_display_offset_x ?? 0),
      y: keys.settings.centerHexOffset.y + (keys.settings.runtime_display_offset_y ?? 0) });
    // Hz as the outputs play it: App's fundamental, Keys' cents.
    const hzOf = (keys, fundamental, cents) => fundamental * 2 ** ((cents - keys.tuning.degree0toRef_asArray[0]) / 1200);
    const grid = (keys, fundamental) => {
      const c = centre(keys);
      const out = [];
      for (let x = -6; x <= 6; x++) for (let y = -6; y <= 6; y++) {
        out.push(hzOf(keys, fundamental, keys.hexCoordsToCents(new Point(x + c.x, y + c.y))[0]));
      }
      return out;
    };
    let checked = 0;
    let wrapped = 0;
    for (const style of ["moveable_do", "fixed_do"]) for (let row = 0; row < tree.modulation_library.length; row++) {
      const base = { ...tree, modulation_style: style, modulation_library: undefined, midiin_device: "input-1" };
      const st = normalizeStructural({ ...base });
      const routes = tree.modulation_library.map(entry => ({ ...entry, count: 0 }));
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name: "Generic", addListener: vi.fn(), removeListener: vi.fn() });
      const voices = [];
      const keys = createKeys(base, { target: "scale" }, recordingSynth(voices), routes,
        normalizeWorkspaceForKeys(createScaleWorkspace(base)));
      keys.hexOff = vi.fn();
      try {
        keys.midinoteOn(makeMidiEvent(60, 1));
        keys.setModulationRouteCount(row, 1);
        keys.midinoteOn(makeMidiEvent(64, 1));
        const frame = keys._activeFrame();
        const shift = { rSteps: frame.geometryShiftRSteps ?? 0, drSteps: frame.geometryShiftDrSteps ?? 0 };
        const history = routes.map((entry, i) => ({ ...entry, count: i === row ? 1 : 0 }));
        // Fixed Do past the scale's ends: whole equaves in the fundamental.
        wrapped += committedCenter(base, shift, keys.tuning.scale.length).equaves !== 0 ? 1 : 0;
        const committed = commitModulationHistoryToPreset(base, createScaleWorkspace(base), history, {
          geometryShift: shift, anchorSettings: keys._extractCurrentAnchorSettings(),
          hejiAnchorLabel: st.heji_anchor_label_effective, hejiAnchorRatio: st.heji_anchor_ratio_effective });
        const sounding = () => [...keys._allSoundingHexes()];
        expect(sounding()).toHaveLength(2);
        const before = grid(keys, base.fundamental);
        const voicesBefore = sounding().map(hex => hzOf(keys, base.fundamental, keys._liveCentsForHex(hex)[0]));
        const offset = centre(keys);
        const sequencerBefore = sequencerFundamental(keys, base);
        // Let the modulation's own retunes settle first.
        await new Promise(resolve => setTimeout(resolve, 80));
        const childCents = voices.map(voice => voice.cents);
        voices.forEach(voice => voice.retune.mockClear());
        expect(keys.commitModulationInPlace({ fundamental: committed.fundamental, history: committed.modulation_library })).toBe(true);
        expect(centre(keys)).toEqual(offset);
        expect(keys.getModulationState().history.every(entry => entry.count === 0)).toBe(true);
        // Sequencer Snap hears the committed tuning where the keys sound, once.
        expect(sequencerFundamental(keys, committed)).toBeCloseTo(sequencerBefore, 6);
        const home = keys._activeFrame().transpositionCents;
        expect(home).toBeCloseTo(frame.transpositionCents, 9);
        // The outputs keep their fundamental: every key and voice sounds as before.
        grid(keys, base.fundamental).forEach((hz, i) => expect(hz).toBeCloseTo(before[i], 6));
        sounding().forEach((hex, i) => expect(hzOf(keys, base.fundamental, keys._liveCentsForHex(hex)[0]))
          .toBeCloseTo(voicesBefore[i], 6));
        // The outputs hear nothing: no retune, so no glide.
        await new Promise(resolve => setTimeout(resolve, 80));
        voices.forEach((voice, i) => {
          expect(voice.cents).toBeCloseTo(childCents[i], 9);
          for (const [cents] of voice.retune.mock.calls) expect(cents).toBeCloseTo(childCents[i], 9);
        });
        // A rebuild from the committed tuning gives the same keys around its centre.
        const fresh = createKeys(committed, { target: "scale" }, recordingSynth([]), committed.modulation_library,
          normalizeWorkspaceForKeys(createScaleWorkspace(committed)));
        try {
          grid(fresh, committed.fundamental).forEach((hz, i) => expect(hz).toBeCloseTo(before[i], 6));
        } finally { fresh.deconstruct(); }
        // The routes step on from the new home.
        keys.setModulationRouteCount(row, 1);
        expect(keys._activeFrame().transpositionCents - home).toBeCloseTo(frame.transpositionCents, 6);
        keys.setModulationRouteCount(row, 0);
        // Another modulation, committed on top of the first.
        const next = (row + 1) % routes.length;
        keys.setModulationRouteCount(next, 1);
        const frame2 = keys._activeFrame();
        const shift2 = { rSteps: frame2.geometryShiftRSteps ?? 0, drSteps: frame2.geometryShiftDrSteps ?? 0 };
        const st2 = normalizeStructural({ ...committed });
        const twice = commitModulationHistoryToPreset(committed, createScaleWorkspace(committed),
          routes.map((entry, i) => ({ ...entry, count: i === next ? 1 : 0 })), {
            geometryShift: shift2, anchorSettings: keys._extractCurrentAnchorSettings(),
            hejiAnchorLabel: st2.heji_anchor_label_effective, hejiAnchorRatio: st2.heji_anchor_ratio_effective });
        const before2 = grid(keys, base.fundamental);
        const sequencerBefore2 = sequencerFundamental(keys, committed);
        expect(keys.commitModulationInPlace({ fundamental: twice.fundamental, history: twice.modulation_library })).toBe(true);
        grid(keys, base.fundamental).forEach((hz, i) => expect(hz).toBeCloseTo(before2[i], 6));
        expect(sequencerFundamental(keys, twice)).toBeCloseTo(sequencerBefore2, 6);
        // A new Reference Frequency: the outputs now take the tuning's, and the
        // keys sound as a keyboard rebuilt with it would.
        const edited = twice.fundamental * 1.01;
        keys.updateFundamental(edited);
        const rebuilt = createKeys({ ...twice, fundamental: edited }, { target: "scale" }, recordingSynth([]),
          twice.modulation_library, normalizeWorkspaceForKeys(createScaleWorkspace({ ...twice, fundamental: edited })));
        try {
          const expected = grid(rebuilt, edited);
          grid(keys, edited).forEach((hz, i) => expect(hz).toBeCloseTo(expected[i], 6));
        } finally { rebuilt.deconstruct(); }
        checked += 1;
      } finally { keys.deconstruct(); }
    }
    expect(checked).toBe(12);
    expect(wrapped).toBeGreaterThan(0);
  });

  it.each(["moveable_do", "fixed_do"])("after Commit, any Reference Frequency sounds as a keyboard built with it (%s)", async style => {
    const { commitModulationHistoryToPreset } = await import("../tuning/commit-modulation.js");
    const { normalizeStructural } = await import("../persistence/normalize-settings.js");
    const tree = (await import("../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json")).default;
    const base = { ...tree, modulation_style: style, modulation_library: undefined };
    const st = normalizeStructural({ ...base });
    const routes = tree.modulation_library.map(entry => ({ ...entry, count: 0 }));
    const grid = (keys, fundamental) => {
      const out = [];
      for (let x = -4; x <= 4; x++) for (let y = -4; y <= 4; y++) {
        const [cents] = keys.hexCoordsToCents(new Point(
          x + keys.settings.centerHexOffset.x + (keys.settings.runtime_display_offset_x ?? 0),
          y + keys.settings.centerHexOffset.y + (keys.settings.runtime_display_offset_y ?? 0)));
        out.push(fundamental * 2 ** ((cents - keys.tuning.degree0toRef_asArray[0]) / 1200));
      }
      return out;
    };
    const rebuilt = (settings, fundamental) => {
      const tuning = { ...settings, fundamental };
      const keys = createKeys(tuning, { target: "scale" }, {}, settings.modulation_library,
        normalizeWorkspaceForKeys(createScaleWorkspace(tuning)));
      try { return grid(keys, fundamental); } finally { keys.deconstruct(); }
    };
    const keys = createKeys(base, { target: "scale" }, {}, routes, normalizeWorkspaceForKeys(createScaleWorkspace(base)));
    try {
      keys.setModulationRouteCount(0, 1);
      const frame = keys._activeFrame();
      const committed = commitModulationHistoryToPreset(base, createScaleWorkspace(base),
        routes.map((entry, i) => ({ ...entry, count: i === 0 ? 1 : 0 })), {
          geometryShift: { rSteps: frame.geometryShiftRSteps ?? 0, drSteps: frame.geometryShiftDrSteps ?? 0 },
          hejiAnchorLabel: st.heji_anchor_label_effective, hejiAnchorRatio: st.heji_anchor_ratio_effective });
      keys.commitModulationInPlace({ fundamental: committed.fundamental, history: committed.modulation_library });
      // App passes the committed fundamental on: nothing changes.
      const committedGrid = grid(keys, base.fundamental);
      keys.updateFundamental(committed.fundamental);
      grid(keys, base.fundamental).forEach((hz, i) => expect(hz).toBeCloseTo(committedGrid[i], 6));
      // Back to the outputs' own fundamental, then to the committed one again.
      for (const fundamental of [base.fundamental, committed.fundamental, base.fundamental * 1.01]) {
        keys.updateFundamental(fundamental);
        const expected = rebuilt(committed, fundamental);
        grid(keys, fundamental).forEach((hz, i) => expect(hz).toBeCloseTo(expected[i], 6));
        expect(keys.tuningFundamental()).toBe(fundamental);
      }
    } finally { keys.deconstruct(); }
  });

  it.each([
    ["Lumatone", "lumatone", { midiin_anchor_note: 26, midiin_anchor_channel: 3 }, {}],
    ["LinnStrument", "linnstrument", { midiin_anchor_note: 60, midiin_anchor_channel: 1 }, {}],
    ["Generic MIDI", "generic", { midiin_anchor_note: 60, midiin_anchor_channel: 1 }, { layoutMode: "sequential" }],
    // OCT is not part of a tuning: Commit keeps it, a recall starts at 0.
    ["Lumatone at OCT +1", "lumatone", { midiin_anchor_note: 26, midiin_anchor_channel: 3, octave_offset: 1 }, {}],
  ])("Commit keeps every %s key's pitch, in place and after reload", async (label, override, anchors, runtime) => {
    const name = label.split(" at ")[0];
    const { commitModulationHistoryToPreset } = await import("../tuning/commit-modulation.js");
    const { normalizeStructural } = await import("../persistence/normalize-settings.js");
    const tree = (await import("../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json")).default;
    // Every physical key: what it sounds, in Hz, as the outputs play it.
    const addresses = [];
    for (let channel = 1; channel <= 5; channel++) for (let note = 0; note < 128; note += 5) addresses.push([note, channel]);
    const play = (keys, voices, fundamental) => addresses.map(([note, channel]) => {
      const count = voices.length;
      keys.midinoteOn(makeMidiEvent(note, channel));
      const voice = voices.length > count ? voices.at(-1) : null;
      keys.midinoteOff(makeMidiEvent(note, channel));
      return voice ? fundamental * 2 ** ((voice.cents - keys.tuning.degree0toRef_asArray[0]) / 1200) : null;
    });
    const same = (a, b) => a.forEach((hz, i) => {
      expect(b[i] === null).toBe(hz === null);
      if (hz !== null) expect(b[i]).toBeCloseTo(hz, 6);
    });
    for (const style of ["moveable_do", "fixed_do"]) for (let row = 0; row < tree.modulation_library.length; row++) {
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name, addListener: vi.fn(), removeListener: vi.fn() });
      const base = { ...tree, modulation_style: style, modulation_library: undefined, midiin_device: "input-1",
        midiin_controller_override: override, ...anchors };
      const st = normalizeStructural({ ...base });
      const routes = tree.modulation_library.map(entry => ({ ...entry, count: 0 }));
      const voices = [];
      const keys = createKeys(base, runtime, recordingSynth(voices), routes, normalizeWorkspaceForKeys(createScaleWorkspace(base)));
      keys.hexOff = vi.fn();
      try {
        keys.setModulationRouteCount(row, 1);
        const frame = keys._activeFrame();
        const committed = commitModulationHistoryToPreset(base, createScaleWorkspace(base),
          routes.map((entry, i) => ({ ...entry, count: i === row ? 1 : 0 })), {
            geometryShift: { rSteps: frame.geometryShiftRSteps ?? 0, drSteps: frame.geometryShiftDrSteps ?? 0 },
            anchorSettings: keys._extractCurrentAnchorSettings(),
            hejiAnchorLabel: st.heji_anchor_label_effective, hejiAnchorRatio: st.heji_anchor_ratio_effective });
        const before = play(keys, voices, base.fundamental);
        expect(before.filter(hz => hz !== null).length).toBeGreaterThan(10);
        expect(keys.commitModulationInPlace({ fundamental: committed.fundamental, history: committed.modulation_library })).toBe(true);
        same(before, play(keys, voices, base.fundamental));
        // Reloaded: a fresh keyboard from the committed tuning.
        const fresh = [];
        const reloaded = createKeys(committed, runtime, recordingSynth(fresh), committed.modulation_library,
          normalizeWorkspaceForKeys(createScaleWorkspace(committed)));
        reloaded.hexOff = vi.fn();
        try {
          same(before, play(reloaded, fresh, committed.fundamental));
          if (anchors.octave_offset) {
            const recalled = createKeys({ ...committed, octave_offset: 0 }, runtime, recordingSynth(fresh),
              committed.modulation_library, normalizeWorkspaceForKeys(createScaleWorkspace(committed)));
            recalled.hexOff = vi.fn();
            try {
              same(before.map(hz => hz && hz / 2 ** anchors.octave_offset), play(recalled, fresh, committed.fundamental));
            } finally { recalled.deconstruct(); }
          }
          // The routes step on alike from the new home, in place or reloaded.
          keys.setModulationRouteCount(row, 1);
          reloaded.setModulationRouteCount(row, 1);
          same(play(reloaded, fresh, committed.fundamental), play(keys, voices, base.fundamental));
        } finally { reloaded.deconstruct(); }
      } finally { keys.deconstruct(); }
    }
  });

  it.each([
    ["Lumatone", "lumatone", { midiin_anchor_note: 26, midiin_anchor_channel: 3 }, {}],
    ["LinnStrument", "linnstrument", { midiin_anchor_note: 60, midiin_anchor_channel: 1 }, {}],
    ["Generic MIDI", "generic", { midiin_anchor_note: 60, midiin_anchor_channel: 1 }, { layoutMode: "sequential" }],
  ])("a keyboard rebuilt during a modulation plays every %s key as the live one", async (name, override, anchors, runtime) => {
    const tree = (await import("../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json")).default;
    const addresses = [];
    for (let channel = 1; channel <= 5; channel++) for (let note = 0; note < 128; note += 5) addresses.push([note, channel]);
    const play = (keys, voices) => addresses.map(([note, channel]) => {
      const count = voices.length;
      keys.midinoteOn(makeMidiEvent(note, channel));
      const voice = voices.length > count ? voices.at(-1) : null;
      keys.midinoteOff(makeMidiEvent(note, channel));
      return voice ? voice.cents : null;
    });
    const routes = tree.modulation_library.map(entry => ({ ...entry, count: 0 }));
    for (const style of ["moveable_do", "fixed_do"]) for (let row = 0; row < routes.length; row++) {
      vi.spyOn(WebMidi, "getInputById").mockReturnValue({ name, addListener: vi.fn(), removeListener: vi.fn() });
      const base = { ...tree, modulation_style: style, modulation_library: undefined, midiin_device: "input-1",
        midiin_controller_override: override, ...anchors };
      const workspace = () => normalizeWorkspaceForKeys(createScaleWorkspace(base));
      const liveVoices = [], rebuiltVoices = [];
      const live = createKeys(base, runtime, recordingSynth(liveVoices), routes, workspace());
      // Reconnected or reloaded: built with the route already stepped.
      const rebuilt = createKeys(base, runtime, recordingSynth(rebuiltVoices),
        routes.map((entry, i) => ({ ...entry, count: i === row ? 1 : 0 })), workspace());
      live.hexOff = rebuilt.hexOff = vi.fn();
      try {
        live.setModulationRouteCount(row, 1);
        const expected = play(live, liveVoices);
        expect(expected.filter(cents => cents !== null).length).toBeGreaterThan(10);
        play(rebuilt, rebuiltVoices).forEach((cents, i) => {
          expect(cents === null).toBe(expected[i] === null);
          if (cents !== null) expect(cents).toBeCloseTo(expected[i], 6);
        });
        expect(rebuilt.settings.midiin_anchor_note).toBe(anchors.midiin_anchor_note);
      } finally { live.deconstruct(); rebuilt.deconstruct(); }
    }
  });

  it("Spectrum colours stay on every key through Commit and recall", async () => {
    const { commitModulationHistoryToPreset } = await import("../tuning/commit-modulation.js");
    const { normalizeStructural } = await import("../persistence/normalize-settings.js");
    const tree = (await import("../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json")).default;
    const routes = tree.modulation_library.map(entry => ({ ...entry, count: 0 }));
    const rgbOf = text => String(text).match(/\d+/g).map(Number);
    const colours = keys => {
      const out = [];
      const cx = keys.settings.centerHexOffset.x + (keys.settings.runtime_display_offset_x ?? 0);
      const cy = keys.settings.centerHexOffset.y + (keys.settings.runtime_display_offset_y ?? 0);
      for (let x = -4; x <= 4; x++) for (let y = -4; y <= 4; y++) {
        const [cents, degree] = keys.hexCoordsToCents(new Point(x + cx, y + cy));
        out.push(rgbOf(keys.centsToColor(cents, false, degree)[0]));
      }
      return out;
    };
    // Each channel within 2 of 255: the fundamental colour is stored as 8-bit RGB.
    const same = (a, b) => a.forEach((rgb, i) => rgb.forEach((c, j) => expect(Math.abs(c - b[i][j])).toBeLessThanOrEqual(2)));
    for (const style of ["moveable_do", "fixed_do"]) for (let row = 0; row < routes.length; row++) {
      const base = { ...tree, modulation_style: style, modulation_library: undefined,
        key_colors_mode: "spectrum", spectrum_colors: true, fundamental_color: "3a7bd5" };
      const st = normalizeStructural({ ...base });
      const keys = createKeys(base, { target: "scale" }, {}, routes, normalizeWorkspaceForKeys(createScaleWorkspace(base)));
      try {
        keys.setModulationRouteCount(row, 1);
        const frame = keys._activeFrame();
        const committed = commitModulationHistoryToPreset(base, createScaleWorkspace(base),
          routes.map((entry, i) => ({ ...entry, count: i === row ? 1 : 0 })), {
            geometryShift: { rSteps: frame.geometryShiftRSteps ?? 0, drSteps: frame.geometryShiftDrSteps ?? 0 },
            hejiAnchorLabel: st.heji_anchor_label_effective, hejiAnchorRatio: st.heji_anchor_ratio_effective });
        expect(committed.fundamental_color).not.toBe(base.fundamental_color);
        const before = colours(keys);
        keys.commitModulationInPlace({ fundamental: committed.fundamental, history: committed.modulation_library });
        // App hands the live Keys the turned colour.
        keys.settings.fundamental_color = committed.fundamental_color;
        same(before, colours(keys));
        const recalled = createKeys(committed, { target: "scale" }, {}, committed.modulation_library,
          normalizeWorkspaceForKeys(createScaleWorkspace(committed)));
        try { same(before, colours(recalled)); } finally { recalled.deconstruct(); }
        // A new Reference Frequency keeps them too.
        keys.updateFundamental(committed.fundamental * 1.5);
        const rebuilt = createKeys({ ...committed, fundamental: committed.fundamental * 1.5 }, { target: "scale" }, {},
          committed.modulation_library, normalizeWorkspaceForKeys(createScaleWorkspace(committed)));
        try { same(colours(rebuilt), colours(keys)); } finally { rebuilt.deconstruct(); }
      } finally { keys.deconstruct(); }
    }
  });

  it("Commit keeps a Fixed Do modulation's layout and pitch on every key", async () => {
    const { commitModulationHistoryToPreset } = await import("../tuning/commit-modulation.js");
    const { normalizeStructural } = await import("../persistence/normalize-settings.js");
    const tree = (await import("../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json")).default;
    const base = { ...tree, modulation_style: "fixed_do", modulation_library: undefined };
    const st = normalizeStructural({ ...base });
    const hz = (keys, coords) => {
      const [cents] = keys.hexCoordsToCents(coords);
      return keys.settings.fundamental * 2 ** ((cents - keys.tuning.degree0toRef_asArray[0]) / 1200);
    };
    // The grid's centre as drawn: the central degree's offset plus Fixed Do's screen shift.
    const centre = keys => ({ x: keys.settings.centerHexOffset.x + (keys.settings.runtime_display_offset_x ?? 0),
      y: keys.settings.centerHexOffset.y + (keys.settings.runtime_display_offset_y ?? 0) });
    for (const row of [0, 1, 3]) {
      const route = { ...tree.modulation_library[row], count: 0 };
      const live = createKeys(base, {}, {}, [route], normalizeWorkspaceForKeys(createScaleWorkspace(base)));
      live.stepModulationHistory(1);
      const frame = live._activeFrame();
      const committed = commitModulationHistoryToPreset(base, createScaleWorkspace(base), [{ ...route, count: 1 }], {
        geometryShift: { rSteps: frame.geometryShiftRSteps, drSteps: frame.geometryShiftDrSteps },
        hejiAnchorLabel: st.heji_anchor_label_effective, hejiAnchorRatio: st.heji_anchor_ratio_effective });
      const next = createKeys(committed, {}, {}, null, normalizeWorkspaceForKeys(createScaleWorkspace(committed)));
      try {
        expect(committed.modulation_library.every(entry => entry.count === 0)).toBe(true);
        const a = centre(live), b = centre(next);
        for (let x = -6; x <= 6; x++) for (let y = -6; y <= 6; y++) {
          expect(hz(next, new Point(x + b.x, y + b.y))).toBeCloseTo(hz(live, new Point(x + a.x, y + a.y)), 6);
        }
      } finally { live.deconstruct(); next.deconstruct(); }
    }
  });

  describe("Modulation Depth", () => {
    // 12-tone 5-limit JI; 12edo D F# A (B, D#, F# above A 440) has no 4:5:6 at home.
    const ji12 = normalizeWorkspaceForKeys(createScaleWorkspace({
      scale: ["16/15", "9/8", "6/5", "5/4", "4/3", "45/32", "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"],
      equivSteps: 12, fundamental: 440,
    }));
    const cents = ratio => 1200 * Math.log2(ratio);
    const modRuntime = (adapt, extra = {}) => snapRuntime(adapt, { incomingSnapDrift: 12.8, incomingSnapDeviation: 15.7,
      incomingSnapRadius: "harmonic", incomingSnapModDepth: 100, incomingSnapModCost: 1, ...extra });
    const sounding = keys => [...keys.state.activeMidi.values()].map(hex => hex.cents).sort((a, b) => a - b);

    it("Chord Window places a repeated note without the voice it replaces", () => {
      vi.useFakeTimers();
      const { keys } = incomingKeys([], modRuntime("auto", { incomingSnapWindowMs: 8 }), { equivSteps: 12 }, ji12);
      try {
        [71, 75, 78].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        vi.advanceTimersByTime(10);
        const earlier = keys.state.activeMidi.get(71);
        keys.midinoteOn(makeMidiEvent(71, 1));
        vi.advanceTimersByTime(10);
        expect(keys.state.activeMidi.get(71)).not.toBe(earlier);
        // The chord it was placed in: the two other notes and itself.
        expect(keys._incomingSnapLastChord.notes).toHaveLength(3);
      } finally { keys.deconstruct(); vi.useRealTimers(); }
    });

    it("All Notes Adapt sounds the chord in a frame: keys light, pitches transposed", () => {
      const voices = [];
      const { keys } = incomingKeys(voices, modRuntime("all"), { equivSteps: 12 }, ji12);
      try {
        [71, 75, 78].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        const heard = sounding(keys);
        [9 / 8, 45 / 32, 27 / 16].forEach((ratio, i) => expect(heard[i]).toBeCloseTo(cents(ratio), 6));
        expect(keys._incomingSnapFrame.ratioText).toBe("3/2");
        // The frame sounds its keys 3/4 lower (within a tritone): 9/8 lights 3/2's key.
        const lit = [...keys.state.activeMidi.values()].map(hex => hex._incomingSnapSteps).sort((a, b) => a - b);
        expect(lit).toEqual([7, 11, 14]);
        expect(voices).toHaveLength(3);
        // Depth 0: home again, retuned in place.
        const previous = keys.inputRuntime;
        keys.updateInputRuntime({ ...previous, incomingSnapModDepth: 0 });
        const home = sounding(keys);
        [9 / 8, 45 / 32, 5 / 3].forEach((ratio, i) => expect(home[i]).toBeCloseTo(cents(ratio), 6));
        expect(voices).toHaveLength(3);
      } finally { keys.deconstruct(); }
    });

    it("New Notes and Auto Adapt show held notes in the new note's frame, sounding as before", () => {
      for (const adapt of ["new", "auto"]) {
        const voices = [];
        const { keys } = incomingKeys(voices, modRuntime(adapt), { equivSteps: 12 }, ji12);
        try {
          [71, 75].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
          const held = [71, 75].map(note => keys.state.activeMidi.get(note));
          const before = held.map(hex => hex.cents);
          expect(held.every(hex => hex._incomingSnapFrame.index === 0)).toBe(true);
          const retunes = held.map(hex => vi.spyOn(hex, "retune"));
          keys.midinoteOn(makeMidiEvent(78, 1));
          const fresh = keys.state.activeMidi.get(78);
          expect(fresh.cents).toBeCloseTo(cents(27 / 16), 6);
          expect(fresh._incomingSnapFrame.ratioText).toBe("3/2");
          // One frame for the chord: the held notes show on the keys that sound them there.
          const all = [...held, fresh];
          expect(all.every(hex => hex._incomingSnapFrame.key === fresh._incomingSnapFrame.key)).toBe(true);
          expect(all.map(hex => hex._incomingSnapSteps).sort((a, b) => a - b)).toEqual([7, 11, 14]);
          expect(new Set(all.map(hex => `${hex.coords.x},${hex.coords.y}`)).size).toBe(3);
          held.forEach((hex, i) => expect(hex.cents).toBe(before[i]));
          retunes.forEach(spy => expect(spy).not.toHaveBeenCalled());
          expect(voices).toHaveLength(3);
        } finally { keys.deconstruct(); }
      }
    });

    it("a held note shown in another frame keeps its key when the raster would substitute another degree", async () => {
      const { showChordInFrame } = await import("./incoming-snap-drift.js");
      const { collectionOf } = await import("./incoming-snap-settings.js");
      const voices = [];
      const { keys } = incomingKeys(voices, modRuntime("auto"), { equivSteps: 12 }, ji12);
      try {
        [71, 75, 78].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        const held = [71, 75, 78].map(note => keys.state.activeMidi.get(note));
        expect(held.every(hex => hex._incomingSnapFrame.index !== 0)).toBe(true);
        const before = held.map(hex => ({ coords: hex.coords, steps: hex._incomingSnapSteps,
          frame: hex._incomingSnapFrame.key, cents: hex.cents }));
        // A raster that always lands on the next degree.
        keys._placeScaleSteps = steps => ({ steps: steps + 1, coords: { x: 99, y: 99 } });
        showChordInFrame(keys, collectionOf(keys).home);
        held.forEach((hex, i) => {
          expect(hex.coords).toBe(before[i].coords);
          expect(hex._incomingSnapSteps).toBe(before[i].steps);
          expect(hex._incomingSnapFrame.key).toBe(before[i].frame);
          expect(hex.cents).toBe(before[i].cents);
        });
      } finally { keys.deconstruct(); }
    });

    it("HEJI labels show a modulated note's sounding pitch, and the key's own at home", async () => {
      const { spelledHejiLabel } = await import("../notation/key-label.js");
      const { createReferenceFrame } = await import("../notation/reference-frame.js");
      const reference = createReferenceFrame({ anchorLabel: "nA", anchorRatio: "1/1" });
      const spell = (ratio, value) => spelledHejiLabel(reference, ratio, cents(value) % 1200, { suppressDeviation: true });
      const voices = [];
      const { keys } = incomingKeys(voices, modRuntime("all"), { equivSteps: 12, heji: true,
        heji_anchor_label_eff: "nA", heji_anchor_ratio_eff: "1/1", heji_show_cents: false }, ji12);
      try {
        [71, 75, 78].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        const labelOf = note => keys.state.activeMidi.get(note)._noteContext.displayLabel;
        expect(labelOf(78)).toBe(spell("27/16", 27 / 16));
        expect(labelOf(78)).not.toBe(spell("9/8", 9 / 8));
        expect(labelOf(71)).toBe(spell("9/8", 9 / 8));
        keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapModDepth: 0 });
        expect(labelOf(78)).toBe(keys.getDisplayLabelAtCoords(keys.state.activeMidi.get(78).coords));
        // A label refresh keeps a modulated note's spelling.
        keys.updateInputRuntime({ ...keys.inputRuntime, incomingSnapModDepth: 100 });
        keys.updateLabels({ heji: true, heji_anchor_label_eff: "nA", heji_anchor_ratio_eff: "1/1", heji_show_cents: false });
        expect(labelOf(78)).toBe(spell("27/16", 27 / 16));
        // A fresh attack close to a home key must lose the old frame's spelling.
        [71, 75, 78].forEach(note => keys.midinoteOff(makeMidiEvent(note, 1)));
        keys.midinoteOn(makeMidiEvent(71, 1));
        const lone = keys.state.activeMidi.get(71);
        expect(lone._incomingSnapFrame.index).toBe(0);
        expect(lone.cents).toBeCloseTo(cents(9 / 8), 6);
        expect(labelOf(71)).toBe(keys.getDisplayLabelAtCoords(lone.coords));
      } finally { keys.deconstruct(); }
    });

    it("HEJI labels of modulated notes follow the keyboard's spelling frame and its anchor offset", async () => {
      const { deriveBaseHejiFrame } = await import("../tuning/modulation-frame-runtime.js");
      const { spellSlotForFrame } = await import("../notation/notation-frame-runtime.js");
      const workspace = createScaleWorkspace({ scale: ji12.scale ?? ["16/15", "9/8", "6/5", "5/4", "4/3", "45/32",
        "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"], equivSteps: 12, fundamental: 440 });
      const frameFor = offset => deriveBaseHejiFrame(workspace, { hejiEnabled: true, anchorLabel: "nA",
        anchorRatioText: "1/1", anchorCentsOffset: offset });
      const shifted = frameFor(30);
      const labels = { heji: true, heji_anchor_label_eff: "nA", heji_anchor_ratio_eff: "1/1",
        heji_show_cents: true, heji_frame: shifted };
      const voices = [];
      const { keys } = incomingKeys(voices, modRuntime("all"), { equivSteps: 12, ...labels }, ji12);
      try {
        [71, 75, 78].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        const hex = keys.state.activeMidi.get(78);
        expect(hex._incomingSnapFrame.index).not.toBe(0);
        const spell = frame => spellSlotForFrame({ cents: cents(27 / 16), sourceText: "27/16" }, frame,
          { suppressDeviation: false }).label;
        expect(spell(shifted)).not.toBe(spell(frameFor(0)));
        expect(hex._noteContext.displayLabel).toBe(spell(shifted));
        keys.updateLabels({ ...labels, heji_frame: frameFor(0) });
        expect(hex._noteContext.displayLabel).toBe(spell(frameFor(0)));
      } finally { keys.deconstruct(); }
    });

    it("keeps played fifths within 1/4-comma of 3/2 when a chord can, Stability first", async () => {
      const tree = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json")).default;
      const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
      const tolerance = cents(81 / 80) / 4 + 1e-6;
      for (const [depth, stability] of [[0, 0], [0, 78], [5, 78]]) {
        const voices = [];
        // The nearest keys' fifth (63–70) misses 3/2 by 6.35¢; a lower radius kept it before.
        const { keys } = incomingKeys(voices, modRuntime("all", { incomingSnapRadius: "prime",
          incomingSnapModDepth: depth, incomingSnapStability: stability }), {}, tuning);
        try {
          [63, 66, 70, 73].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
          const hexes = [63, 66, 70, 73].map(note => keys.state.activeMidi.get(note));
          const fifth = hexes[2].cents - hexes[0].cents;
          // Stability is absolute: no note moves past (1 − 0.78)·66¢ from its entry pitch.
          for (const hex of hexes)
            expect(Math.abs(hex.cents - hex._incomingSnapEntryCents)).toBeLessThanOrEqual((1 - stability / 100) * 66 + 1e-6);
          // At depth 0 the only pure fifth would move note 63 by 19¢: Stability wins.
          if (depth === 0 && stability) expect(Math.abs(fifth - cents(3 / 2))).toBeGreaterThan(tolerance);
          else expect(Math.abs(fifth - cents(3 / 2))).toBeLessThanOrEqual(tolerance);
        } finally { keys.deconstruct(); }
      }
    });

    it("First Note Pull: an empty pedal or Latch release does not end a phrase, and an MTS retune only bends", async () => {
      const tree = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json")).default;
      const C = 440 / 2 ** (9 / 12);
      const tuning = normalizeWorkspaceForKeys(createScaleWorkspace({ ...tree, fundamental: C, reference_degree: 0 }));
      const names = ["1/1", ...tree.scale];
      const runtime = snapRuntime("auto", { incomingSnapDrift: 14, incomingSnapDeviation: 18, incomingSnapRadius: "prime",
        incomingSnapModDepth: 100, incomingSnapModCost: 1, incomingSnapFirstPull: 14 });
      const setup = () => incomingKeys([], runtime, { scale: tree.scale, equivSteps: 81, fundamental: C, reference_degree: 0 }, tuning);
      const nameOf = hex => names[((hex._incomingSnapSteps % 81) + 81) % 81];
      for (const release of ["sustainOff", "latchToggle"]) {
        const { keys, listeners } = setup();
        try {
          keys[release]();
          if (release === "latchToggle") keys.latchToggle();
          listeners.sysex(mtsNote(64, 64));
          keys.midinoteOn(makeMidiEvent(64, 1));
          expect(nameOf(keys.state.activeMidi.get(64))).toBe("5/4");
        } finally { keys.deconstruct(); }
      }
      const { keys, listeners } = setup();
      try {
        listeners.sysex(mtsNote(60, 60));
        keys.midinoteOn(makeMidiEvent(60, 1));
        const hex = keys.state.activeMidi.get(60);
        expect(nameOf(hex)).toBe("1/1");
        // The held note retuned to 400¢ bends there on its key.
        listeners.sysex(mtsNote(60, 64));
        expect(nameOf(hex)).toBe("1/1");
        expect(hex.cents).toBeCloseTo(400, 6);
      } finally { keys.deconstruct(); }
      // A lone note after a chord of the phrase is pulled too, Modulation Depth 0 too.
      for (const depth of [0, 15]) {
        const { keys: k, listeners: l } = incomingKeys([], { ...runtime, incomingSnapModDepth: depth },
          { scale: tree.scale, equivSteps: 81, fundamental: C, reference_degree: 0 }, tuning);
        try {
          [[60, 60], [67, 67.02]].forEach(([note, value]) => { l.sysex(mtsNote(note, value)); k.midinoteOn(makeMidiEvent(note, 1)); });
          [60, 67].forEach(note => k.midinoteOff(makeMidiEvent(note, 1)));
          l.sysex(mtsNote(64, 64));
          k.midinoteOn(makeMidiEvent(64, 1));
          expect(nameOf(k.state.activeMidi.get(64))).toBe("5/4");
        } finally { k.deconstruct(); }
      }
    });

    it("C G D E played in turn finds 5/4 with Protect on (no protected 9/8)", async () => {
      const tree = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json")).default;
      const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
      const names = ["1/1", ...tree.scale];
      const voices = [];
      const { keys } = incomingKeys(voices, snapRuntime("all", { incomingSnapDrift: 12.8, incomingSnapDeviation: 18,
        incomingSnapRadius: "prime", incomingSnapProtect: "quarter" }),
      { scale: tree.scale, equivSteps: 81, fundamental: 440, reference_degree: 56 }, tuning);
      try {
        [60, 67, 74, 76].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        expect([60, 67, 74, 76].map(note => names[((keys.state.activeMidi.get(note)._incomingSnapSteps % 81) + 81) % 81]))
          .toEqual(["1/1", "3/2", "9/8", "5/4"]);
      } finally { keys.deconstruct(); }
    });

    it("a modulated note keeps its pitch when tuning previews clear (leaving the Hexatone tab)", async () => {
      const voices = [];
      const { keys } = incomingKeys(voices, modRuntime("all"), { equivSteps: 12 }, ji12);
      try {
        [71, 75, 78].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        const before = sounding(keys);
        keys.previewFundamental(0, true);
        await new Promise(resolve => setTimeout(resolve, 50));
        sounding(keys).forEach((value, i) => expect(value).toBeCloseTo(before[i], 6));
        expect(before[2]).toBeCloseTo(cents(27 / 16), 6);
      } finally { keys.deconstruct(); }
    });

    it("a frame keeps Chord Drift and Interval Deviation from the played pitches", async () => {
      // 12-Septimal-Quintal, Cost 0: after releasing D from C D E, the 7/4 frame
      // offered 63/64 and 21/16 (a 3:4) for C and E, 33¢ and 65¢ from what was played.
      const preset = (await import("../../hexatone_tab/preset-tunings/12-note-scales/12-septimal-quintal.json")).default;
      const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(preset));
      const voices = [];
      const { keys } = incomingKeys(voices, snapRuntime("all", { incomingSnapDrift: 14, incomingSnapDeviation: 18,
        incomingSnapRadius: "prime", incomingSnapModDepth: 5, incomingSnapModCost: 0 }),
      { scale: preset.scale, equivSteps: 12, fundamental: preset.fundamental, reference_degree: 0 }, tuning);
      try {
        [60, 62, 64].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        keys.midinoteOff(makeMidiEvent(62, 1));
        for (const hex of keys.state.activeMidi.values()) {
          expect(Math.abs(hex.cents - hex._incomingSnapCents)).toBeLessThanOrEqual(14 + 18);
        }
        expect(keys.state.activeMidi.get(64).cents - keys.state.activeMidi.get(60).cents).toBeCloseTo(cents(5 / 4), 6);
      } finally { keys.deconstruct(); }
    });

    it("New Notes Adapt keeps sounding pitches: a frame must hold them", () => {
      const voices = [];
      const { keys } = incomingKeys(voices, modRuntime("new"), { equivSteps: 12 }, ji12);
      try {
        [71, 75, 78].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        const heard = sounding(keys);
        // D stays 9/8 as it arrived alone; the chord then fits it.
        expect(heard[0]).toBeCloseTo(cents(9 / 8), 6);
        expect(heard[2]).toBeCloseTo(cents(27 / 16), 6);
      } finally { keys.deconstruct(); }
    });
  });

  it("New Notes Adapt moves nothing on release", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new"));
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      expect(keys.state.activeMidi.get(64).cents).toBe(centsOf(65));
    } finally { keys.deconstruct(); }
  });

  it("All Notes Adapt includes sustained notes and follows the pedal's release", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("all"));
    try {
      tuneChord(listeners);
      keys.sustainOn();
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      // The sustained 60.55 moves with the new note, as a held one would.
      expect(voices[0].cents).toBe(centsOf(60));
      keys.midinoteOff(makeMidiEvent(64, 1));
      expect(voices[0].cents).toBe(centsOf(60));
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      // Pedal up: everything sustained ends; nothing is left to place.
      keys.sustainOff();
      expect(keys.state.sustainedNotes).toHaveLength(0);
    } finally { keys.deconstruct(); }
  });

  it("New Notes Adapt fits a new note to notes held by the sustain pedal", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new"));
    try {
      tuneChord(listeners);
      keys.sustainOn();
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(voices.map(v => v.cents)).toEqual([centsOf(61), centsOf(65)]);
    } finally { keys.deconstruct(); }
  });

  it("All Notes Adapt retunes per-channel input in place on release", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("all", { perChannelExpression: true }));
    localStorage.setItem("hexatone_rearticulate_patch_changes", "true");
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 2));
      keys.midinoteOff(makeMidiEvent(64, 2));
      expect(voices).toHaveLength(2);
      expect(voices[0].cents).toBe(centsOf(61));
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("Chord Window does not play after Keys is torn down", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.deconstruct();
      vi.advanceTimersByTime(10);
      expect(voices).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it("Chord Window places notes played together as one chord", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(voices).toHaveLength(0);
      vi.advanceTimersByTime(10);
      expect(voices.map(v => v.cents)).toEqual([centsOf(60), centsOf(64)]);
      // A note released inside the window still sounds, for as long as it was held.
      keys.midinoteOn(makeMidiEvent(67, 1));
      vi.advanceTimersByTime(3);
      keys.midinoteOff(makeMidiEvent(67, 1));
      expect(voices).toHaveLength(2);
      vi.advanceTimersByTime(7);
      expect(voices).toHaveLength(3);
      expect(keys.state.activeMidi.has(67)).toBe(true);
      vi.advanceTimersByTime(3);
      expect(keys.state.activeMidi.has(67)).toBe(false);
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("switching Snap keeps an MPE note's bend measured from its attack, both ways", () => {
    // Notes: played pre-bent up 3 semitones (12edo E♭), or straight and then bent there.
    const up = 8192 + 2048, note = 60, id = note + 128;
    const start = (snapped, before, after) => {
      const { keys, listeners } = incomingKeys([], { ...(snapped ? snapRuntime("new", { incomingSnapDrift: 14 }) : { incomingSnapWindowMs: 0 }),
        mpeInput: true, scaleBendRange: 12, bendRange: null }, { midiin_mpe_input_manager_ch: "off", midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 16 });
      const bend = value => listeners.pitchbend(makePitchBendEvent(value, 2));
      if (before != null) bend(before);
      keys.midinoteOn(makeMidiEvent(note, 2));
      if (after != null) bend(after);
      const snap = on => keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: !on, incomingSnap: on,
        incomingSnapDrift: 14, incomingSnapAdapt: "new", incomingSnapWindowMs: 0 });
      return { keys, bend, snap, cents: () => keys.state.activeMidi.get(id).cents };
    };
    for (const [before, after] of [[up, null], [null, up], [8192, null], [up, 8192]]) {
      const plain = start(true, before, after), switched = start(false, before, after);
      try {
        for (let pass = 0; pass < 2; pass++) {
          switched.snap(true);
          for (const value of [null, 8192, 9216, up, 8192]) {
            if (value != null) { plain.bend(value); switched.bend(value); }
            expect(switched.cents()).toBeCloseTo(plain.cents(), 6);
          }
          expect(switched.cents()).toBeCloseTo(centsOf(note), 6);
          // Off again: the played pitch, bent from the unbent note.
          switched.snap(false);
          expect(switched.cents()).toBeCloseTo(centsOf(note), 6);
          switched.bend(up);
          expect(switched.cents()).toBeCloseTo(centsOf(note + 3), 2);
          switched.bend(8192);
          expect(switched.cents()).toBeCloseTo(centsOf(note), 6);
        }
      } finally { plain.keys.deconstruct(); switched.keys.deconstruct(); }
    }
  });

  it("Chord Window measures an MPE bend from where it stood as the note arrived", () => {
    // Bend before the note, inside the window, and after it; with and without the window.
    const play = (ms, before, inside, after) => {
      vi.useFakeTimers();
      const { keys, listeners } = incomingKeys([], snapRuntime("new", { incomingSnapWindowMs: ms, incomingSnapDrift: 14,
        mpeInput: true, scaleBendRange: 12, bendRange: null }), { midiin_mpe_input_manager_ch: "off", midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 16 });
      const bend = value => { if (value != null) listeners.pitchbend(makePitchBendEvent(value, 2)); };
      try {
        bend(before);
        keys.midinoteOn(makeMidiEvent(60, 2));
        vi.advanceTimersByTime(4);
        bend(inside);
        vi.advanceTimersByTime(200);
        const hex = keys.state.activeMidi.get(60 + 128);
        const moved = [hex.cents - hex._baseCents];
        bend(after);
        vi.advanceTimersByTime(200);
        moved.push(hex.cents - hex._baseCents);
        return moved.map(value => Number(value.toFixed(3)));
      } finally { keys.deconstruct(); vi.useRealTimers(); }
    };
    for (const bends of [[8192, 10240, 8192], [null, 10240, 8192], [9216, 8192, 9216], [9216, null, 8192], [8192, null, 10240]]) {
      expect(play(8, ...bends)).toEqual(play(0, ...bends));
    }
    const [bent, centred] = play(8, 8192, 10240, 8192);
    expect(bent).toBeGreaterThan(0);
    expect(centred).toBe(0);
  });

  it("PANIC and a lost input make Snap start again at home, without the last chord", async () => {
    const { incomingSnapFrameNow } = await import("./incoming-snap-search.js");
    for (const end of [keys => keys.panic(), keys => keys.allnotesOff({ disconnect: true })]) {
      const { keys } = incomingKeys([], snapRuntime("auto", { incomingSnapDrift: 14 }));
      try {
        [62, 66, 69].forEach(note => keys.midinoteOn(makeMidiEvent(note, 1)));
        keys._incomingSnapFrame = keys._incomingSnapPhraseFrame = { key: "elsewhere", index: 3, cents: 702, monzo: [-1, 1] };
        // The frames are not built for it (they may take a while).
        let lookedUp = false;
        const degreeIntervals = () => { lookedUp ||= new Error().stack.includes("snapFrames"); return null; };
        keys.tuning = Object.defineProperty({ ...keys.tuning }, "degreeIntervals", { get: degreeIntervals });
        end(keys);
        expect(lookedUp).toBe(false);
        expect(keys._incomingSnapFrame).toBeNull();
        expect(incomingSnapFrameNow()).toEqual({ ratioText: "1/1", cents: 0, index: 0 });
        expect([keys._incomingSnapPhraseChord, keys._incomingSnapPhraseFrame, keys._incomingSnapLastChord,
          keys._incomingSnapLastMonzos, keys._incomingSnapReleasedAt]).toEqual([false, null, null, null, null]);
      } finally { keys.deconstruct(); }
    }
  });

  it("Chord Window plays both attacks of a note repeated inside it", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      vi.advanceTimersByTime(2);
      keys.midinoteOff(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(60, 1));
      // The first attack plays at once; the second waits for its own window.
      expect(voices).toHaveLength(1);
      vi.advanceTimersByTime(10);
      expect(voices).toHaveLength(2);
      // The first attack's release does not end the second.
      expect(keys.state.activeMidi.get(60)).toBeDefined();
      expect(keys._incomingChordReleases?.size ?? 0).toBe(0);
      keys.midinoteOff(makeMidiEvent(60, 1));
      expect(keys.state.activeMidi.has(60)).toBe(false);
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("switching Snap plays notes waiting in the Chord Window once, then follows the new mode", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    localStorage.setItem("hexatone_rearticulate_patch_changes", "false");
    try {
      tuneChord(listeners);
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: true, incomingSnap: false });
      expect(keys._incomingChordWindow ?? null).toBeNull();
      expect(voices).toHaveLength(1);
      expect(voices[0].cents).toBeCloseTo(centsOf(60.55), 2);
      vi.advanceTimersByTime(20);
      expect(voices).toHaveLength(1);
    } finally {
      keys.deconstruct();
      vi.useRealTimers();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("MTS retuning a sounding snapped note bends it on its key", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new"));
    try {
      listeners.sysex(mtsNote(60, 60.55));
      keys.midinoteOn(makeMidiEvent(60, 1));
      expect(voices[0].cents).toBe(centsOf(61));
      const hex = keys.state.activeMidi.get(60);
      const steps = hex._incomingSnapSteps;
      listeners.sysex(mtsNote(60, 59.6));
      expect(voices).toHaveLength(1);
      // 95¢ down from where it sounded, on the same key.
      expect(voices[0].cents).toBeCloseTo(centsOf(61) - 95, 2);
      expect(hex._incomingSnapSteps).toBe(steps);
      expect(hex._incomingSnapCents).toBeCloseTo(centsOf(60.55), 2);
      // A dump resending the same tuning moves nothing.
      const retunes = voices[0].retune.mock.calls.length;
      listeners.sysex(mtsNote(60, 59.6));
      expect(voices[0].retune.mock.calls.length).toBe(retunes);
    } finally { keys.deconstruct(); }
  });

  it.each([false, true])("an MTS change to a snapped note survives the wheel (Most Recent Note: %s) and Snap off", (wheelToRecent) => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { wheelSemitones: 2, wheelRange: "9/8", wheelToRecent }));
    localStorage.setItem("hexatone_rearticulate_patch_changes", "false");
    try {
      listeners.sysex(mtsNote(60, 60.55));
      keys.midinoteOn(makeMidiEvent(60, 1));
      listeners.sysex(mtsNote(60, 59.6));
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05), 2);
      // Half the wheel: 100¢ (2 semitones), or half of 9/8 (Most Recent Note).
      const up = wheelToRecent ? 1200 * Math.log2(9 / 8) / 2 : 100;
      listeners.pitchbend(makePitchBendEvent(8192 + 4096, 1));
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05) + up, 2);
      listeners.pitchbend(makePitchBendEvent(8192, 1));
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05), 2);
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: true, incomingSnap: false });
      expect(voices[0].cents).toBeCloseTo(centsOf(59.6), 2);
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("an MTS change to a snapped note survives OCT up and down", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new"));
    try {
      listeners.sysex(mtsNote(60, 60.55));
      keys.midinoteOn(makeMidiEvent(60, 1));
      listeners.sysex(mtsNote(60, 59.6));
      keys.shiftOctave(1);
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05) + 1200, 2);
      keys.shiftOctave(-1);
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05), 2);
    } finally { keys.deconstruct(); }
  });

  it.each([false, true])("a held wheel bend survives OCT up and down (Most Recent Note: %s)", (wheelToRecent) => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { wheelSemitones: 2, wheelRange: "9/8", wheelToRecent }));
    try {
      listeners.sysex(mtsNote(60, 60.55));
      keys.midinoteOn(makeMidiEvent(60, 1));
      listeners.sysex(mtsNote(60, 59.6));
      const up = wheelToRecent ? 1200 * Math.log2(9 / 8) / 2 : 100;
      listeners.pitchbend(makePitchBendEvent(8192 + 4096, 1));
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05) + up, 2);
      keys.shiftOctave(1);
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05) + up + 1200, 2);
      keys.shiftOctave(-1);
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05) + up, 2);
      // Released, the wheel returns to the base the octave moved.
      keys.shiftOctave(1);
      listeners.pitchbend(makePitchBendEvent(8192, 1));
      expect(voices[0].cents).toBeCloseTo(centsOf(60.05) + 1200, 2);
    } finally { keys.deconstruct(); }
  });

  it("switching Snap off after MTS bent a snapped note plays the pitch MTS gave it, once", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new"));
    localStorage.setItem("hexatone_rearticulate_patch_changes", "false");
    try {
      listeners.sysex(mtsNote(60, 60.55));
      keys.midinoteOn(makeMidiEvent(60, 1));
      listeners.sysex(mtsNote(60, 59.6));
      expect(voices[0].cents).toBeCloseTo(centsOf(61) - 95, 2);
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: true, incomingSnap: false });
      expect(voices).toHaveLength(1);
      expect(voices[0].cents).toBeCloseTo(centsOf(59.6), 2);
      // Snapped again, it enters from that pitch.
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: false, incomingSnap: true });
      expect(voices[0].cents).toBe(centsOf(60));
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("MTS retuning one note bends only that note, in All Notes Adapt too", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("all"));
    try {
      listeners.sysex(mtsNote(60, 60.55));
      listeners.sysex(mtsNote(64, 64.2));
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOn(makeMidiEvent(64, 1));
      const sounding = () => [...keys.state.activeMidi.values()].map(hex => hex.cents).sort((a, b) => a - b);
      const before = sounding();
      listeners.sysex(mtsNote(64, 64.4));
      const after = sounding();
      expect(after[0]).toBe(before[0]);
      expect(after[1]).toBeCloseTo(before[1] + 20, 2);
      expect(voices).toHaveLength(2);
    } finally { keys.deconstruct(); }
  });

  it("switching Snap on places a note from the pitch MTS last gave it", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, { incomingSnapWindowMs: 0 });
    localStorage.setItem("hexatone_rearticulate_patch_changes", "false");
    try {
      listeners.sysex(mtsNote(60, 60.31));
      keys.midinoteOn(makeMidiEvent(60, 1));
      listeners.sysex(mtsNote(60, 61.2));
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: false, incomingSnap: true });
      expect(voices).toHaveLength(1);
      expect(voices[0].cents).toBe(centsOf(61));
    } finally {
      keys.deconstruct();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it("Chord Window plays a note released under the sustain pedal", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      keys.state.sustain = true;
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      // The pedal is down as it is let go: the window plays at once, and the note rings on.
      expect(voices.map(v => v.cents)).toEqual([centsOf(61)]);
      vi.advanceTimersByTime(10);
      expect(voices).toHaveLength(1);
      expect(keys.state.sustainedNotes.map(([hex]) => hex.cents)).toEqual([centsOf(61)]);
      expect(voices[0].noteOff).not.toHaveBeenCalled();
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  // A note let go 3 ms into a 10 ms window: it plays at 10 ms and ends at 13 ms.
  const shortNote = keys => {
    keys.midinoteOn(makeMidiEvent(60, 1));
    vi.advanceTimersByTime(3);
    keys.midinoteOff(makeMidiEvent(60, 1));
  };

  it("Chord Window: a note let go before the pedal goes down still ends", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      shortNote(keys);
      keys.sustainOn();
      vi.advanceTimersByTime(7);
      expect(voices).toHaveLength(1);
      vi.advanceTimersByTime(3);
      expect(keys.state.activeMidi.size).toBe(0);
      expect(keys.state.sustainedNotes).toHaveLength(0);
      expect(voices[0].noteOff).toHaveBeenCalled();
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("Chord Window: a note let go under the pedal rings until the pedal goes up, even if that is inside the window", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      keys.sustainOn();
      shortNote(keys);
      expect(voices).toHaveLength(1);
      keys.sustainOff();
      expect(voices[0].noteOff).toHaveBeenCalled();
      vi.advanceTimersByTime(20);
      expect(keys.state.activeMidi.size).toBe(0);
      expect(keys.state.sustainedNotes).toHaveLength(0);
      expect(voices).toHaveLength(1);
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("Chord Window: Latch switched on before a delayed release does not latch the note", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      shortNote(keys);
      vi.advanceTimersByTime(8);
      expect(voices).toHaveLength(1);
      keys.latchToggle();
      expect(keys.state.latch).toBe(true);
      vi.advanceTimersByTime(5);
      expect(keys.state.activeMidi.size).toBe(0);
      expect(keys.state.sustainedNotes).toHaveLength(0);
      expect(voices[0].noteOff).toHaveBeenCalled();
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("Chord Window: switching Snap with rearticulation on still ends a note let go inside the window", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    localStorage.setItem("hexatone_rearticulate_patch_changes", "true");
    try {
      tuneChord(listeners);
      shortNote(keys);
      keys.updateInputRuntime({ ...keys.inputRuntime, incomingTuning: true, incomingSnap: false });
      // It retunes in place rather than restarting: it is no longer held.
      expect(voices).toHaveLength(1);
      expect(voices[0].cents).toBeCloseTo(centsOf(60.55), 2);
      vi.advanceTimersByTime(50);
      expect(keys.state.activeMidi.size).toBe(0);
      expect(voices[0].noteOff).toHaveBeenCalled();
      expect(keys._incomingChordReleases?.size ?? 0).toBe(0);
    } finally {
      keys.deconstruct();
      vi.useRealTimers();
      localStorage.removeItem("hexatone_rearticulate_patch_changes");
    }
  });

  it.each([
    ["PANIC", keys => keys.panic()],
    ["a new input device", keys => keys.allnotesOff({ disconnect: true })],
  ])("Chord Window: %s during a delayed release leaves nothing sounding or pending", (_, reset) => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      tuneChord(listeners);
      shortNote(keys);
      vi.advanceTimersByTime(8);
      expect(voices).toHaveLength(1);
      reset(keys);
      expect(keys._incomingChordReleases?.size ?? 0).toBe(0);
      expect(keys.state.activeMidi.size).toBe(0);
      expect(voices[0].noteOff).toHaveBeenCalled();
      vi.advanceTimersByTime(20);
      expect(voices).toHaveLength(1);
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("Chord Window keeps the pitch a note arrived with when MTS retunes it before the window ends", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      listeners.sysex(mtsNote(60, 60.55));
      keys.midinoteOn(makeMidiEvent(60, 1));
      listeners.sysex(mtsNote(60, 59.6));
      vi.advanceTimersByTime(10);
      expect(voices.map(v => v.cents)).toEqual([centsOf(61)]);
      expect(keys.state.activeMidi.get(60)._incomingSnapCents).toBeCloseTo(centsOf(60.55), 2);
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("Chord Window lets a latched note toggle off at once", () => {
    vi.useFakeTimers();
    const voices = [];
    const { keys } = incomingKeys(voices, snapRuntime("new", { incomingSnapWindowMs: 10 }));
    try {
      keys.state.latch = true;
      keys.midinoteOn(makeMidiEvent(60, 1));
      vi.advanceTimersByTime(10);
      expect(keys.state.activeMidi.has(60)).toBe(true);
      keys.midinoteOn(makeMidiEvent(60, 1));
      expect(keys._incomingChordWindow ?? null).toBeNull();
      expect(voices[0].noteOff).toHaveBeenCalled();
    } finally { keys.deconstruct(); vi.useRealTimers(); }
  });

  it("a sustained snapped note that moves leaves its old key dark", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("all"));
    try {
      tuneChord(listeners);
      keys.sustainOn();
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      const [[hex]] = keys.state.sustainedNotes;
      const before = { ...hex.coords };
      // With 64 the chord places 60.55 on 60, not 61.
      keys.midinoteOn(makeMidiEvent(64, 1));
      expect(hex.cents).toBe(centsOf(60));
      const key = coords => `${coords.x},${coords.y}`;
      expect(keys.state.sustainedCoords.has(key(before))).toBe(false);
      expect(keys.state.sustainedCoords.has(key(hex.coords))).toBe(true);
    } finally { keys.deconstruct(); }
  });

  it("with Latch, Snap toggles a latched note by its note number, not by the key a new note lands on", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, snapRuntime("new"));
    try {
      tuneChord(listeners);
      keys.latchToggle();
      keys.midinoteOn(makeMidiEvent(60, 1));
      keys.midinoteOff(makeMidiEvent(60, 1));
      expect(voices[0].noteOff).not.toHaveBeenCalled();
      // 61 lands on 60.55's key (61): both sound.
      keys.midinoteOn(makeMidiEvent(61, 1));
      expect(voices[0].noteOff).not.toHaveBeenCalled();
      expect(voices).toHaveLength(2);
      // 60 again releases its key, as Latch does: one key, one toggle.
      keys.midinoteOn(makeMidiEvent(60, 1));
      expect(voices[0].noteOff).toHaveBeenCalled();
      expect(voices).toHaveLength(2);
    } finally { keys.deconstruct(); }
  });

  it("Panic forgets incoming MTS tuning", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, { incomingTuning: false });
    try {
      listeners.sysex(mtsNote(61, 61.6));
      keys.midinoteOn(makeMidiEvent(61, 1));
      keys.midinoteOff(makeMidiEvent(61, 1));
      keys.panic();
      keys.midinoteOn(makeMidiEvent(61, 1));
      expect(voices.map(v => v.cents)).toEqual([centsOf(62), centsOf(61)]);
    } finally { keys.deconstruct(); }
  });

  it("leaves MIDI to Nearest Scale Degree on the key's pitch", () => {
    const voices = [];
    const { keys, listeners } = incomingKeys(voices, { incomingTuning: false });
    try {
      listeners.sysex(mtsNote(60, 60.31));
      keys.midinoteOn(makeMidiEvent(60, 1));
      expect(voices[0].cents).toBeCloseTo(centsOf(60), 6);
    } finally { keys.deconstruct(); }
  });
});
