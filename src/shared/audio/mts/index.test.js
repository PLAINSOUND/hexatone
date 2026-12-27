import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { create_mts_synth } from "./index.js";
import { withOutputTransaction } from "../../midi/output-transaction.js";

const scale12 = [
  "100.",
  "200.",
  "300.",
  "400.",
  "500.",
  "600.",
  "700.",
  "800.",
  "900.",
  "1000.",
  "1100.",
  "1200.",
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-06T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("mts_synth controller-state replay", () => {
  it.each(["single_note_realtime", "bulk_static_map", "bulk_dynamic_map"])(
    "panic clears owned notes and pedals for %s, including untracked receiver voices", async transportMode => {
      const output = { send: vi.fn() };
      const synth = await create_mts_synth({
        outputMode: { output, channel: 2, midiMapping: transportMode === "single_note_realtime" ? "MTS1" : "MTS_BULK",
          transportMode, velocity: 72, mapNumber: 0, anchorNote: 60 },
        tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1],
          scale: scale12, equivInterval: 1200, name: "test" },
        legacyInput: { midiin_anchor_note: 60 },
      });
      const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
      hex.noteOn();
      output.send.mockClear();
      synth.allSoundOff();
      expect(hex.release).toBe(true);
      expect(output.send.mock.calls.some(([message]) => message[0] === 0x82)).toBe(true);
      expect(output.send.mock.calls.slice(-4).map(([message]) => message)).toEqual([
        [0xb2, 64, 0], [0xb2, 66, 0], [0xb2, 123, 0], [0xb2, 120, 0],
      ]);
      output.send.mockClear();
      synth.allSoundOff(); // receiver may still have a voice absent from the host pool
      expect(output.send).toHaveBeenCalledWith([0xb2, 120, 0]);
      synth.shutdown();
    },
  );
  it.each(["MTS1", "MTS_BULK"])("retires pending %s attacks after their onset without clearing a shared port", async (mapping) => {
    const output = { send: vi.fn(), clear: vi.fn() };
    const make = channel => create_mts_synth({
      outputMode: { output, channel, midiMapping: mapping,
        transportMode: mapping === "MTS1" ? "single_note_realtime" : "bulk_static_map",
        velocity: 72, mapNumber: 0, anchorNote: 60 },
      tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1],
        scale: scale12, equivInterval: 1200, name: "test" },
      legacyInput: { midiin_anchor_note: 60 },
    });
    const old = await make(2);
    const hex = old.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
    const attack = performance.now() + 1000;
    hex.noteOn(attack);
    output.send.mockClear();
    old.shutdown();
    const carrier = hex.steps ?? hex.carrier;
    expect(output.send).toHaveBeenCalledWith([0x82, carrier, 0], attack + 1);
    const next = await make(3);
    next.makeHex({ x: 1, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1).noteOn();
    output.send.mockClear();
    hex.noteOn(attack + 2000);
    old.makeHex({ x: 2, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1).noteOn();
    expect(output.send.mock.calls.filter(([message]) => (message[0] & 0xf0) === 0x90)).toEqual([]);
    expect(output.clear).not.toHaveBeenCalled();
    next.shutdown();
  });
  it("keeps same-hex MTS triggers on separate carriers and releases independently", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 0,
        midiMapping: "MTS1",
        transportMode: "single_note_realtime",
        velocity: 72,
        sysexType: 127,
        deviceId: 127,
        mapNumber: 0,
        anchorNote: 60,
        pitchBendRange: 2,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
    });
    const coords = { x: 0, y: 0 };
    const controllerHex = synth.makeHex(coords, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
    const pointerHex = synth.makeHex(coords, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
    controllerHex.noteOn();
    pointerHex.noteOn();
    expect(controllerHex.steps).not.toBe(pointerHex.steps);

    output.send.mockClear();
    controllerHex.noteOff(40);

    expect(output.send.mock.calls.map(([message]) => message)).toEqual([
      [0x80, controllerHex.steps, 40],
    ]);
    const releaseAt = performance.now() + 200;
    pointerHex.noteOff(50, releaseAt);
    expect(output.send.mock.calls.at(-1)[0]).toEqual([0x80, pointerHex.steps, 50]);
    expect(output.send.mock.calls.at(-1)[1]).toBe(releaseAt);
  });

  it("sends a full pitch-bend-range RPN on synth creation", async () => {
    const output = { send: vi.fn() };
    await create_mts_synth({
      outputMode: {
        output,
        channel: 2,
        midiMapping: "MTS1",
        transportMode: "single_note_realtime",
        velocity: 72,
        sysexType: 127,
        deviceId: 127,
        mapNumber: 0,
        anchorNote: 60,
        pitchBendRange: 12,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 101, 0]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 100, 0]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 6, 12]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 38, 0]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 101, 127]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 100, 127]);
  });

  it("sends FluidSynth tuning-bank and tuning-program RPN selection on synth creation", async () => {
    const output = { send: vi.fn() };
    await create_mts_synth({
      outputMode: {
        output,
        channel: 6,
        midiMapping: "MTS1",
        transportMode: "single_note_realtime",
        velocity: 72,
        sysexType: 127,
        deviceId: 127,
        mapNumber: 7,
        isFluidsynthMirror: true,
        anchorNote: 60,
        pitchBendRange: 12,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    expect(output.send).toHaveBeenCalledWith([0xb0 + 6, 101, 0]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 6, 100, 4]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 6, 6, 0]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 6, 38, 0]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 6, 100, 3]);
    expect(output.send).toHaveBeenCalledWith([0xb0 + 6, 6, 7]);
  });

  it("replays saved CC, channel pressure, and pitch bend to the output channel", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 2,
        midiMapping: "MTS1",
        transportMode: "single_note_realtime",
        velocity: 72,
        sysexType: 127,
        deviceId: 127,
        mapNumber: 0,
        anchorNote: 60,
        pitchBendRange: 2,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    synth.applyControllerState({
      ccValues: { 1: 99, 64: 127, 126: 1, 127: 0, 12: 73 },
      channelPressure: 33,
      pitchBend14: 10000,
    });

    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 1, 99]);
    for (const cc of [12, 126, 127]) {
      expect(output.send.mock.calls.some(([bytes]) => bytes[0] === 0xb2 && bytes[1] === cc)).toBe(false);
    }
    expect(output.send).toHaveBeenCalledWith([0xb0 + 2, 64, 127]);
    expect(output.send).toHaveBeenCalledWith([0xd0 + 2, 33]);
    expect(output.send).toHaveBeenCalledWith([0xe0 + 2, 10000 & 0x7f, (10000 >> 7) & 0x7f]);
  });
});

describe("mts_synth bulk-dump retune policy", () => {
  it("keeps dynamic bulk retune state local without sending a live bulk dump", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 0,
        midiMapping: "MTS_BULK",
        transportMode: "bulk_dynamic_map",
        velocity: 72,
        sysexType: 126,
        deviceId: 127,
        mapNumber: 0,
        mapName: "test",
        anchorNote: 60,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    const hex = synth.makeHex({ x: 0, y: 0 }, 100, 1, 0, 12, 0, 200, 60, 72, 0, 1);
    hex.noteOn();

    output.send.mockClear();
    hex.retune(130);

    expect(hex.cents).toBe(130);
    expect(hex.mts).toHaveLength(4);
    expect(output.send).not.toHaveBeenCalled();
  });

  it("keeps dynamic bulk carrier tuning cached for the next note-on dump after an OCT-style retune", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 0,
        midiMapping: "MTS_BULK",
        transportMode: "bulk_dynamic_map",
        velocity: 72,
        sysexType: 126,
        deviceId: 127,
        mapNumber: 0,
        mapName: "test",
        anchorNote: 60,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    const firstHex = synth.makeHex({ x: 0, y: 0 }, 100, 1, 0, 12, 0, 200, 60, 72, 0, 1);
    firstHex.noteOn();
    firstHex.retune(1300);

    output.send.mockClear();

    const secondHex = synth.makeHex({ x: 1, y: 0 }, 400, 4, 0, 12, 300, 500, 61, 72, 0, 1);
    secondHex.noteOn();

    const dump = output.send.mock.calls[0][0];
    const offset = 22 + firstHex.carrier * 3;

    expect(dump[offset]).toBe(firstHex.mts[1]);
    expect(dump[offset + 1]).toBe(firstHex.mts[2]);
    expect(dump[offset + 2]).toBe(firstHex.mts[3]);
  });

  it("restarts large real-time MTS retunes synchronously without a delayed timestamped note-on", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 0,
        midiMapping: "MTS1",
        transportMode: "single_note_realtime",
        velocity: 72,
        sysexType: 127,
        deviceId: 127,
        mapNumber: 0,
        anchorNote: 60,
        pitchBendRange: 2,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    const hex = synth.makeHex({ x: 0, y: 0 }, 100, 1, 0, 60, 0, 200, 60, 72, 0, 1);
    hex.noteOn();
    output.send.mockClear();

    hex.retune(700);

    expect(output.send).toHaveBeenCalledTimes(3);
    expect(output.send.mock.calls[0]).toEqual([[0x80, hex.steps, hex.velocity]]);
    expect(output.send.mock.calls[1][0][0]).toBe(0xf0);
    expect(output.send.mock.calls[2]).toEqual([[0x90, hex.steps, hex.velocity]]);
  });

  it("retunes a sounding MTS carrier across tuning-note boundaries without retriggering it", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 0,
        midiMapping: "MTS1",
        transportMode: "single_note_realtime",
        velocity: 72,
        sysexType: 127,
        deviceId: 127,
        mapNumber: 0,
        anchorNote: 60,
        pitchBendRange: 2,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
    });
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 60, -100, 100, 60, 72, 0, 1);
    hex.noteOn();
    const carrier = hex.steps;
    output.send.mockClear();

    hex.sequenceRetune(747);

    expect(output.send).toHaveBeenCalledTimes(1);
    const sysex = output.send.mock.calls[0][0];
    expect(sysex[0]).toBe(0xf0);
    expect(sysex[7]).toBe(carrier);
    expect(sysex[8]).toBe(hex.mts[1]);
    expect(sysex[8]).not.toBe(carrier);
    expect(output.send.mock.calls.some(([bytes]) => (bytes[0] & 0xf0) === 0x80)).toBe(false);
    expect(output.send.mock.calls.some(([bytes]) => (bytes[0] & 0xf0) === 0x90)).toBe(false);
  });

  it("avoids immediately reusing a recently released dynamic bulk carrier", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 0,
        midiMapping: "MTS_BULK",
        transportMode: "bulk_dynamic_map",
        velocity: 72,
        sysexType: 126,
        deviceId: 127,
        mapNumber: 0,
        mapName: "test",
        anchorNote: 60,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    const firstHex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
    firstHex.noteOn();
    const firstCarrier = firstHex.carrier;
    firstHex.noteOff(0);

    const secondHex = synth.makeHex({ x: 1, y: 0 }, 0, 0, 0, 12, -100, 100, 61, 72, 0, 1);
    secondHex.noteOn();

    expect(secondHex.carrier).not.toBe(firstCarrier);
  });

  it("static bulk note-ons do not send a fresh tuning map after an OCT-style retune", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: {
        output,
        channel: 0,
        midiMapping: "MTS_BULK",
        transportMode: "bulk_static_map",
        velocity: 72,
        sysexType: 126,
        deviceId: 127,
        mapNumber: 0,
        mapName: "test",
        anchorNote: 60,
      },
      tuningContext: {
        fundamental: 440,
        degree0toRefAsArray: [0, 1],
        scale: scale12,
        equivInterval: 1200,
        name: "test",
      },
      legacyInput: {
        midiin_device: "input-1",
        midiin_anchor_note: 60,
      },
    });

    const firstHex = synth.makeHex({ x: 0, y: 0 }, 100, 1, 0, 12, 0, 200, 60, 72, 0, 1);
    firstHex.noteOn();
    firstHex.retune(2500);
    const firstMts = [...firstHex.mts];

    output.send.mockClear();

    const secondHex = synth.makeHex({ x: 1, y: 0 }, 400, 4, 0, 12, 300, 500, 61, 72, 0, 1);
    secondHex.noteOn();

    expect(output.send).toHaveBeenCalledTimes(1);
    expect(output.send).toHaveBeenCalledWith([0x90, secondHex.carrier, secondHex.velocity]);
    expect(firstHex.mts).toEqual(firstMts);
  });

  it("sends live sequencer PITCH updates for dynamic and static bulk carriers", async () => {
    const makeSynth = async (transportMode) => {
      const output = { send: vi.fn() };
      const synth = await create_mts_synth({
        outputMode: {
          output,
          channel: 0,
          midiMapping: "MTS_BULK",
          transportMode,
          velocity: 72,
          sysexType: 126,
          deviceId: 127,
          mapNumber: 3,
          mapName: "test",
          anchorNote: 60,
        },
        tuningContext: {
          fundamental: 440,
          degree0toRefAsArray: [0, 1],
          scale: scale12,
          equivInterval: 1200,
          name: "test",
        },
        legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
      });
      return { output, synth };
    };

    const dynamic = await makeSynth("bulk_dynamic_map");
    const dynamicHex = dynamic.synth.makeHex({ x: 0, y: 0 }, 100, 1, 0, 12, 0, 200, 60, 72, 0, 1);
    dynamicHex.noteOn();
    dynamic.output.send.mockClear();
    dynamicHex.sequenceRetune(247);
    vi.runAllTimers();
    expect(dynamic.output.send.mock.calls.some(([bytes]) => bytes[0] === 0xf0)).toBe(true);

    const staticMap = await makeSynth("bulk_static_map");
    const staticHex = staticMap.synth.makeHex({ x: 1, y: 0 }, 100, 1, 0, 12, 0, 200, 61, 72, 0, 1);
    staticHex.noteOn();
    staticMap.output.send.mockClear();
    staticHex.sequenceRetune(247);
    expect(staticMap.output.send).toHaveBeenCalledTimes(1);
    expect(staticMap.output.send.mock.calls[0][0].slice(0, 8)).toEqual([
      0xf0,
      127,
      127,
      0x08,
      0x02,
      3,
      0x01,
      staticHex.carrier,
    ]);
  });
});

describe("real-time MTS pitch safety", () => {
  const makeSynth = async (output) => create_mts_synth({
    outputMode: { output, channel: 0, midiMapping: "MTS1", transportMode: "single_note_realtime",
      velocity: 72, sysexType: 127, deviceId: 127, mapNumber: 0, anchorNote: 60, pitchBendRange: 2 },
    tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "test" },
    legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
  });
  // Hexatone cents are relative to A440 here: MIDI note n is (n - 69) * 100.
  const centsFor = note => (note - 69) * 100;
  const tuningNote = (output) => output.send.mock.calls.map(([m]) => m).filter(m => m[0] === 0xf0).at(-1)[8];
  const attacks = (output) => output.send.mock.calls.filter(([m]) => (m[0] & 0xf0) === 0x90).length;
  const releases = (output) => output.send.mock.calls.filter(([m]) => (m[0] & 0xf0) === 0x80).length;

  it.each([118, 119, 120, 121, 125, 127])("tunes MIDI note %i without wrapping an octave", async (note) => {
    const output = { send: vi.fn() };
    const synth = await makeSynth(output);
    synth.makeHex({ x: 0, y: 0 }, centsFor(note), 0, 0, 12, centsFor(note) - 100, centsFor(note) + 100, 60, 72, 0, 1).noteOn();
    expect(tuningNote(output)).toBe(note);
    synth.shutdown();
  });

  it("clamps pitches beyond MIDI and never sends the reserved no-change value", async () => {
    const output = { send: vi.fn() };
    const synth = await makeSynth(output);
    const hex = synth.makeHex({ x: 0, y: 0 }, centsFor(130), 0, 0, 12, 0, 0, 60, 72, 0, 1);
    hex.noteOn();
    const high = output.send.mock.calls.map(([m]) => m).filter(m => m[0] === 0xf0).at(-1).slice(8, 11);
    expect(high).toEqual([127, 127, 126]);
    hex.retune(centsFor(-5));
    expect(tuningNote(output)).toBe(0);
    synth.shutdown();
  });

  it("sends one attack when a voice is bent before its note-on", async () => {
    const output = { send: vi.fn() };
    const synth = await makeSynth(output);
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
    hex.retune(500, true);
    hex.retune(-500);
    expect(output.send.mock.calls.filter(([m]) => m[0] === 0xf0 || (m[0] & 0xe0) === 0x80)).toEqual([]);
    hex.noteOn();
    expect(attacks(output)).toBe(1);
    expect(releases(output)).toBe(0);
    expect(tuningNote(output)).toBe(64);
    synth.shutdown();
  });

  it("bends a sounding note any distance without rearticulating it", async () => {
    const output = { send: vi.fn() };
    const synth = await makeSynth(output);
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
    hex.noteOn();
    output.send.mockClear();
    hex.retune(1200, true);
    expect(attacks(output) + releases(output)).toBe(0);
    expect(tuningNote(output)).toBe(81);
    synth.shutdown();
  });

  it("does not let a displaced voice retune its replacement's carrier", async () => {
    const output = { send: vi.fn() };
    const synth = await makeSynth(output);
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
    hex.noteOn();
    hex._pool = { ownsVoice: () => false, noteOff: vi.fn() };
    output.send.mockClear();
    hex.sequenceRetune(200);
    expect(output.send).not.toHaveBeenCalled();
    synth.shutdown();
  });
});

describe("MTS output on MIDI disable", () => {
  it.each(["single_note_realtime", "bulk_static_map", "bulk_dynamic_map"])(
    "resends a %s release that was scheduled for later when the port queue is cleared", async (transportMode) => {
      const output = { send: vi.fn() };
      const synth = await create_mts_synth({
        outputMode: { output, channel: 2, midiMapping: transportMode === "single_note_realtime" ? "MTS1" : "MTS_BULK",
          transportMode, velocity: 72, mapNumber: 0, anchorNote: 60 },
        tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "test" },
        legacyInput: { midiin_anchor_note: 60 },
      });
      const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 72, 0, 1);
      hex.noteOn();
      hex.noteOff(0, performance.now() + 1000);
      output.send.mockClear();
      synth.shutdown({ disconnected: true });
      const carrier = hex.steps ?? hex.carrier;
      expect(output.send).toHaveBeenCalledWith([0x82, carrier, 0]);
    },
  );
});

describe("mts_synth bulk-map lifecycle", () => {
  const bulkSynth = (output, transportMode) => create_mts_synth({
    outputMode: { output, channel: 0, midiMapping: "MTS_BULK", transportMode, velocity: 72,
      sysexType: 126, deviceId: 127, mapNumber: 0, mapName: "test", anchorNote: 60 },
    tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12,
      equivInterval: 1200, name: "test" },
    legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
  });
  const isDump = ([bytes]) => bytes[0] === 0xf0 && bytes[2] === 0x7f && bytes[3] === 0x08 && bytes[4] === 0x01;
  const isSingle = ([bytes]) => bytes[0] === 0xf0 && bytes[3] === 0x08 && bytes[4] === 0x02;
  const playAt = (synth, steps) =>
    synth.makeHex({ x: steps, y: 0 }, steps * 100, steps, 0, 12, 0, 0, 60 + steps, 72, 0, 1);

  it("restores a static carrier left retuned by sequencer PITCH with its next attack", async () => {
    const output = { send: vi.fn() };
    const synth = await bulkSynth(output, "bulk_static_map");
    const first = playAt(synth, 9);
    first.noteOn();
    first.sequenceRetune(1100);
    first.noteOff(0);
    output.send.mockClear();
    const second = playAt(synth, 9);
    const at = performance.now() + 20;
    second.noteOn(at);
    const calls = output.send.mock.calls;
    expect(calls).toHaveLength(2);
    expect(isSingle(calls[0])).toBe(true);
    expect(calls[0][0].slice(7, 11)).toEqual(second._mapMts);
    expect(calls[0][1]).toBe(at);
    expect(calls[1]).toEqual([[0x90, second.carrier, 72], at]);
    output.send.mockClear();
    playAt(synth, 9).noteOn(); // restored once: no further tuning traffic
    expect(output.send.mock.calls.filter(isSingle)).toHaveLength(0);
  });

  it("sends one dynamic map for a chord, then its attacks", async () => {
    const output = { send: vi.fn() };
    const synth = await bulkSynth(output, "bulk_dynamic_map");
    output.send.mockClear();
    const hexes = withOutputTransaction(() => [0, 4, 7, 11].map((steps) => {
      const hex = playAt(synth, steps);
      hex.noteOn();
      return hex;
    }));
    const calls = output.send.mock.calls;
    expect(calls.filter(isDump)).toHaveLength(1);
    expect(isDump(calls[0])).toBe(true);
    expect(calls.slice(1).map(([bytes]) => bytes[0])).toEqual([0x90, 0x90, 0x90, 0x90]);
    for (const hex of hexes) {
      const offset = 22 + hex.carrier * 3;
      expect(calls[0][0].slice(offset, offset + 3)).toEqual(hex.mts.slice(1));
    }
  });

  it("releases a chord note after its batched attack", async () => {
    const output = { send: vi.fn() };
    const synth = await bulkSynth(output, "bulk_dynamic_map");
    output.send.mockClear();
    withOutputTransaction(() => {
      const hex = playAt(synth, 0);
      hex.noteOn();
      hex.noteOff(0);
    });
    expect(output.send.mock.calls.map(([bytes]) => bytes[0])).toEqual([0xf0, 0x90, 0x80]);
  });

  it("sends no map after shutdown, even one already scheduled", async () => {
    const output = { send: vi.fn() };
    const synth = await bulkSynth(output, "bulk_dynamic_map");
    const hex = playAt(synth, 0);
    hex.noteOn();
    hex.sequenceRetune(50);
    output.send.mockClear();
    synth.shutdown();
    vi.runAllTimers();
    expect(output.send.mock.calls.filter(isDump)).toHaveLength(0);
    expect(output.send.mock.calls.map(([bytes]) => bytes[0])).toEqual([0x80]);
  });
});

describe("mts_synth release with a failing port", () => {
  it("returns the carrier and forgets the voice even when the Note Off cannot be sent", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: { output, channel: 0, midiMapping: "MTS1", transportMode: "single_note_realtime",
        velocity: 72, sysexType: 127, deviceId: 127, mapNumber: 0, anchorNote: 60 },
      tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "t" },
      legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
    });
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    hex.noteOn();
    output.send.mockImplementation(() => { throw new Error("port disconnected"); });
    expect(() => hex.noteOff(0)).toThrow("port disconnected");
    expect(hex._pool.ownsVoice(hex._poolSlot, hex)).toBe(false);
    output.send.mockImplementation(() => {});
    output.send.mockClear();
    synth.releaseAll(); // the failed voice is no longer owned, so nothing is resent
    expect(output.send).not.toHaveBeenCalled();
  });
});

describe("mts_synth scheduled attacks", () => {
  const realtimeSynth = (output, midiMapping = "MTS2") => create_mts_synth({
    outputMode: { output, channel: 0, midiMapping, transportMode: "single_note_realtime",
      velocity: 72, sysexType: 127, deviceId: 127, mapNumber: 0, anchorNote: 60 },
    tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "t" },
    legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
  });
  const note = (synth, midi) =>
    synth.makeHex({ x: midi, y: 0 }, (midi - 69) * 100, midi - 60, 0, 12, 0, 0, midi, 72, 0, 1);
  const onCarrier = (output, carrier) => output.send.mock.calls
    .filter(([bytes]) => (bytes[0] & 0xe0) === 0x80 && bytes[1] === carrier)
    .map(([bytes, at]) => [bytes[0] & 0xf0, at]);

  it("releases a stolen MTS2 carrier after its scheduled attack, then attacks the replacement", async () => {
    const output = { send: vi.fn() };
    const synth = await realtimeSynth(output);
    const at = performance.now() + 30;
    const hexes = Array.from({ length: 19 }, (_, i) => {
      const hex = note(synth, 89 + i);
      hex.noteOn(at);
      return hex;
    });
    const stolen = hexes.find((hex, i) => i < 18 && hex.steps === hexes[18].steps);
    expect(stolen).toBeDefined();
    expect(onCarrier(output, stolen.steps)).toEqual([[0x90, at], [0x80, at + 0.5], [0x90, at + 1]]);
    const tuning = output.send.mock.calls.filter(([bytes]) => bytes[0] === 0xf0 && bytes[7] === stolen.steps);
    // The replacement's pitch arrives after the stolen release, before its attack.
    expect(tuning.at(-1)[1]).toBe(at + 0.5);
    hexes[18].retune(hexes[18].cents + 30, true); // a retune before its onset
    const retuned = output.send.mock.calls.filter(([bytes]) => bytes[0] === 0xf0 && bytes[7] === stolen.steps);
    expect(retuned.at(-1)[1]).toBe(at + 0.75);
    stolen.noteOff(0);
    hexes[18].noteOff(0);
    expect(onCarrier(output, stolen.steps).at(-1)).toEqual([0x80, at + 2]);
    expect(onCarrier(output, stolen.steps).filter(([status]) => status === 0x80)).toHaveLength(2);
  });

  it("drops the attack of a carrier stolen before it was sent", async () => {
    const output = { send: vi.fn() };
    const synth = await realtimeSynth(output);
    const hexes = Array.from({ length: 19 }, (_, i) => note(synth, 89 + i));
    const stolen = hexes.find((hex, i) => i < 18 && hex.steps === hexes[18].steps);
    output.send.mockClear();
    hexes.forEach((hex) => hex.noteOn());
    expect(onCarrier(output, stolen.steps)).toEqual([[0x90, undefined]]);
  });

  it("retunes a scheduled attack before its onset instead of restarting it", async () => {
    const output = { send: vi.fn() };
    const synth = await realtimeSynth(output, "MTS1");
    const hex = note(synth, 60);
    const at = performance.now() + 30;
    hex.noteOn(at);
    output.send.mockClear();
    hex.retune(hex.cents + 1200);
    expect(output.send.mock.calls).toHaveLength(1);
    const [[bytes, sentAt]] = output.send.mock.calls;
    expect(bytes[0]).toBe(0xf0);
    expect(sentAt).toBeUndefined(); // now, so it precedes the queued attack
    hex.noteOff(0);
    expect(onCarrier(output, hex.steps)).toEqual([[0x80, at + 1]]);
  });

  it("releases a stolen dynamic bulk carrier after its scheduled attack", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: { output, channel: 0, midiMapping: "MTS_BULK", transportMode: "bulk_dynamic_map",
        velocity: 72, sysexType: 126, deviceId: 127, mapNumber: 0, mapName: "t", anchorNote: 60 },
      tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "t" },
      legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
    });
    const at = performance.now() + 30;
    const hexes = Array.from({ length: 129 }, (_, i) => {
      const hex = synth.makeHex({ x: i, y: 0 }, (i - 69) * 100, i - 60, 0, 12, 0, 0, i, 72, 0, 1);
      hex.noteOn(at);
      return hex;
    });
    const carrier = hexes[128].carrier;
    expect(onCarrier(output, carrier)).toEqual([[0x90, at], [0x80, at + 0.5], [0x90, at + 1]]);
    // The map retuning that carrier waits for the stolen release, before the new attack.
    const dumps = output.send.mock.calls.filter(([bytes]) => bytes[0] === 0xf0 && bytes[4] === 0x01);
    expect(dumps.at(-1)[1]).toBe(at + 0.75);
  });
});

describe("mts_synth dynamic map timing", () => {
  const dynamicSynth = (output) => create_mts_synth({
    outputMode: { output, channel: 0, midiMapping: "MTS_BULK", transportMode: "bulk_dynamic_map",
      velocity: 72, sysexType: 126, deviceId: 127, mapNumber: 0, mapName: "t", anchorNote: 60 },
    tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "t" },
    legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
  });
  const note = (synth, i) =>
    synth.makeHex({ x: i, y: 0 }, (i - 69) * 100, i - 60, 0, 12, 0, 0, i, 72, 0, 1);
  const dumps = (output) => output.send.mock.calls
    .filter(([bytes]) => bytes[0] === 0xf0 && bytes[4] === 0x01);
  // Fill `count` carriers with attacks scheduled at `at`.
  const occupy = (synth, count, at) => Array.from({ length: count }, (_, i) => {
    const hex = note(synth, i);
    hex.noteOn(at);
    return hex;
  });

  it("starts every chord note after the map its stolen carrier waits for", async () => {
    const output = { send: vi.fn() };
    const synth = await dynamicSynth(output);
    const at = performance.now() + 30;
    occupy(synth, 127, at);
    output.send.mockClear();
    // The high note takes the free carrier; the low one steals a scheduled one.
    const chord = withOutputTransaction(() => [note(synth, 127),
      synth.makeHex({ x: 200, y: 0 }, -6850, -60, 0, 12, 0, 0, 0, 72, 0, 1)].map((hex) => {
      hex.noteOn();
      return hex;
    }));
    expect(dumps(output).map(([, sentAt]) => sentAt)).toEqual([at + 0.75]);
    const attacks = output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0xf0) === 0x90);
    expect(attacks).toHaveLength(2);
    for (const [, sentAt] of attacks) expect(sentAt).toBeGreaterThanOrEqual(at + 1);
    // Each release still follows its own, now later, attack.
    output.send.mockClear();
    for (const hex of chord) hex.noteOff(0);
    const releases = output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0xf0) === 0x80);
    expect(releases).toHaveLength(2);
    for (const [, sentAt] of releases) expect(sentAt).toBeGreaterThanOrEqual(at + 2);
  });

  it("keeps each carrier's tuning correct on both sides of a scheduled handover", async () => {
    const output = { send: vi.fn() };
    const synth = await dynamicSynth(output);
    const at = performance.now() + 30;
    const hexes = occupy(synth, 129, at); // the last one steals: its map waits until at + 0.75
    const replacement = hexes[128];
    const handed = replacement.carrier;
    const victim = hexes.find((hex) => hex !== replacement && hex.carrier === handed);
    const retuned = hexes.find((hex) => hex !== victim && hex !== replacement);
    const entry = (bytes, carrier) => bytes.slice(22 + carrier * 3, 25 + carrier * 3);
    const before = retuned.mts.slice(1);
    output.send.mockClear();
    retuned.sequenceRetune(retuned.cents + 37);
    vi.runAllTimers();
    const sent = dumps(output);
    expect(sent.map(([, sentAt]) => sentAt)).toEqual([undefined, at + 0.75]);
    const [[now], [later]] = sent;
    // Before the handover the carrier still plays its scheduled note.
    expect(entry(now, handed)).toEqual(victim.mts.slice(1));
    expect(entry(later, handed)).toEqual(replacement.mts.slice(1));
    // The retune reaches the receiver now and survives the older queued map.
    expect(entry(now, retuned.carrier)).toEqual(retuned.mts.slice(1));
    expect(entry(later, retuned.carrier)).toEqual(retuned.mts.slice(1));
    expect(entry(now, retuned.carrier)).not.toEqual(before);
  });
});

describe("mts_synth overlapping scheduled maps", () => {
  const dynamicSynth = (output) => create_mts_synth({
    outputMode: { output, channel: 0, midiMapping: "MTS_BULK", transportMode: "bulk_dynamic_map",
      velocity: 72, sysexType: 126, deviceId: 127, mapNumber: 0, mapName: "t", anchorNote: 60 },
    tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "t" },
    legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
  });
  const dumps = (output) => output.send.mock.calls.filter(([bytes]) => bytes[0] === 0xf0 && bytes[4] === 0x01);
  const entry = (bytes, carrier) => bytes.slice(22 + carrier * 3, 25 + carrier * 3);

  it("keeps a live retune in every map already queued, not just the latest", async () => {
    const output = { send: vi.fn() };
    const synth = await dynamicSynth(output);
    const start = performance.now() + 30;
    // Carriers attacked at staggered times; three more notes steal scheduled ones.
    const hexes = Array.from({ length: 131 }, (_, i) => {
      const hex = synth.makeHex({ x: i, y: 0 }, (i % 120 - 60) * 100, i % 120 - 60, 0, 12, 0, 0, i % 128, 72, 0, 1);
      hex.noteOn(start + (i < 128 ? i * 0.1 : 0));
      return hex;
    });
    const queued = [...new Set(dumps(output).map(([, at]) => at).filter(at => at > performance.now()))];
    expect(queued.length).toBeGreaterThanOrEqual(3);
    const retuned = hexes[200 % 131];
    output.send.mockClear();
    retuned.sequenceRetune(retuned.cents + 37);
    vi.runAllTimers();
    const after = dumps(output);
    for (const at of queued) {
      const followUp = after.find(([, sentAt]) => sentAt === at);
      expect(followUp).toBeDefined();
      expect(entry(followUp[0], retuned.carrier)).toEqual(retuned.mts.slice(1));
    }
  });
});

describe("mts_synth controller-state replay and the wheel owner", () => {
  const replay = async (isFluidsynthMirror, state) => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: { output, channel: 0, midiMapping: "MTS1", transportMode: "single_note_realtime",
        velocity: 72, sysexType: 127, deviceId: 127, mapNumber: 0, anchorNote: 60, isFluidsynthMirror },
      tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "t" },
      legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
    });
    output.send.mockClear();
    synth.applyControllerState(state);
    return output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0xf0) === 0xe0);
  };
  it("sends the raw wheel only where the live wheel does", async () => {
    expect(await replay(false, { pitchBend14: 12288, mtsRawWheel: true })).toHaveLength(1);
    expect(await replay(false, { pitchBend14: 12288, mtsRawWheel: false })).toHaveLength(0);
    expect(await replay(true, { pitchBend14: 12288, mtsRawWheel: true })).toHaveLength(0);
  });
});

describe("mts_synth cleanup with a failing port", () => {
  it("attempts every release and the panic messages when one send fails", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mts_synth({
      outputMode: { output, channel: 0, midiMapping: "MTS1", transportMode: "single_note_realtime",
        velocity: 72, sysexType: 127, deviceId: 127, mapNumber: 0, anchorNote: 60 },
      tuningContext: { fundamental: 440, degree0toRefAsArray: [0, 1], scale: scale12, equivInterval: 1200, name: "t" },
      legacyInput: { midiin_device: "input-1", midiin_anchor_note: 60 },
    });
    [0, 4, 7].forEach((step) => synth.makeHex({ x: step, y: 0 }, step * 100, step, 0, 12, 0, 0, 60 + step, 72, 0, 1).noteOn());
    output.send.mockClear();
    output.send.mockImplementationOnce(() => { throw new Error("port disconnected"); });
    expect(() => synth.allSoundOff()).toThrow();
    const sent = output.send.mock.calls.map(([bytes]) => bytes[0] === 0xb0 ? `cc${bytes[1]}` : bytes[0]);
    expect(sent.filter((value) => value === 0x80)).toHaveLength(3); // the failed one was attempted too
    expect(sent.filter((value) => typeof value === "string")).toEqual(["cc64", "cc66", "cc123", "cc120"]);
  });
});
