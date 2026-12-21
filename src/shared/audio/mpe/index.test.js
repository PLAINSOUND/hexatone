import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { applyInputBend } from "../../input/bend-bypass.js";
import { create_mpe_synth } from "./index.js";
import { playSnapshot, stopSnapshot } from "../../../sequencer_tab/snapshots.js";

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
  sessionStorage.clear();
});

describe("mpe_synth startup state", () => {
  it("sends per-note input bend on the sounding MPE member channel", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12, "standard", 48);
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, 0, 100, 60, 80);
    hex.noteOn();
    const attack = output.send.mock.calls.map(([data]) => data).find(data => (data[0] & 0xf0) === 0x90);
    output.send.mockClear();
    applyInputBend({ inputRuntime: {} }, hex, hex.cents + 1200, { mpe: true });
    expect(output.send.mock.calls.map(([data]) => data)).toEqual([[0xe0 | (attack[0] & 15), 0, 80]]);
    synth.shutdown();
  });

  it("restores the selected timbre through the Eagan mapping when enabled", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12);
    output.send.mockClear();
    synth.applyControllerState({ ccValues: { 1: 93 } }, { eaganModwheelBrightness: true });
    expect(output.send.mock.calls.map(([data]) => data)).toEqual([[0xb0, 13, 93], [0xb0, 83, 93]]);
    synth.shutdown();
  });
  it("releases pending note-offs when permission shutdown cancels the MIDI queue", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12);
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, 0, 100, 60, 80);
    hex.noteOff(0, performance.now() + 1000);
    output.send.mockClear();
    synth.shutdown({ disconnected: true });
    const offs = output.send.mock.calls.filter(([data]) => (data[0] & 0xf0) === 0x80);
    expect(offs).toHaveLength(1);
    expect(offs[0]).toHaveLength(1);
    output.send.mockClear();
    synth.makeHex({ x: 1, y: 0 }, 100, 1, 0, 12, 0, 200, 61, 80).noteOn();
    expect(output.send).not.toHaveBeenCalled();
  });
  it("releases immediately on permission shutdown after queued attacks are cleared", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12);
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, 0, 100, 60, 80,
      undefined, undefined, { deferNoteOn: true });
    hex.noteOn(performance.now() + 1000);
    output.send.mockClear();
    synth.shutdown({ disconnected: true });
    const offs = output.send.mock.calls.filter(([data]) => (data[0] & 0xf0) === 0x80);
    expect(offs).toHaveLength(1);
    expect(offs[0]).toHaveLength(1);
  });
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears the manager and every member channel before configuring a fresh MPE session", async () => {
    const midi_output = { send: vi.fn() };

    await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      12,
      2,
      12,
      2,
      500,
    );

    expect(midi_output.send.mock.calls.slice(0, 8)).toEqual([
      [[0xb0, 123, 0]],
      [[0xb0, 120, 0]],
      [[0xb1, 123, 0]],
      [[0xb1, 120, 0]],
      [[0xb2, 123, 0]],
      [[0xb2, 120, 0]],
      [[0xb3, 123, 0]],
      [[0xb3, 120, 0]],
    ]);
    expect(midi_output.send.mock.calls[8][0]).toEqual([0xb0, 101, 0]);
  });

  it("centers every voice channel immediately when the MPE synth is created", async () => {
    const midi_output = { send: vi.fn() };

    await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "Ableton_workaround",
      48,
      2,
      12,
      2,
      500,
    );

    expect(midi_output.send).toHaveBeenCalledWith([0xe0 + 1, 0, 64]);
    expect(midi_output.send).toHaveBeenCalledWith([0xe0 + 2, 0, 64]);
    expect(midi_output.send).toHaveBeenCalledWith([0xe0 + 3, 0, 64]);
  });

  it("explicitly releases persisted voices when a new MPE session starts", async () => {
    const firstOutput = { id: "reload-output", send: vi.fn() };
    const firstSynth = await create_mpe_synth(
      firstOutput,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      12,
      2,
    );
    const soundingHex = firstSynth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    soundingHex.noteOn();

    const reloadedOutput = { id: "reload-output", send: vi.fn() };
    await create_mpe_synth(reloadedOutput, "1", 2, 2, 440, 0, 0, 60, scale12, "standard", 12, 2);

    expect(reloadedOutput.send.mock.calls[0][0]).toEqual([
      0x80 + soundingHex.channel - 1,
      soundingHex.note,
      0,
    ]);
    expect(reloadedOutput.send).toHaveBeenCalledWith([0xb0 + soundingHex.channel - 1, 123, 0]);
    expect(reloadedOutput.send).toHaveBeenCalledWith([0xb0 + soundingHex.channel - 1, 120, 0]);
  });

  it("sends full RPN sequences for manager and member pitch-bend setup", async () => {
    const midi_output = { send: vi.fn() };

    await create_mpe_synth(
      midi_output,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      12,
      2,
      12,
      2,
      500,
    );

    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 101, 0]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 100, 6]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 6, 1]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 38, 0]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 101, 127]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 100, 127]);

    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 101, 0]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 100, 0]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 6, 12]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 38, 0]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 101, 127]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 100, 127]);
  });

  it("re-centers every voice channel again after the release guard", async () => {
    const midi_output = { send: vi.fn() };

    await create_mpe_synth(
      midi_output,
      "1",
      2,
      3,
      440,
      0,
      0,
      60,
      scale12,
      "Ableton_workaround",
      48,
      2,
      12,
      2,
      500,
    );

    const initialCallCount = midi_output.send.mock.calls.length;
    vi.advanceTimersByTime(500);

    const laterCalls = midi_output.send.mock.calls.slice(initialCallCount);
    expect(laterCalls).toEqual(expect.arrayContaining([[[0xe0 + 1, 0, 64]], [[0xe0 + 2, 0, 64]]]));
  });

  it("deduplicates repeated identical MPE+ bend, pressure, and CC74 updates", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      true,
    );

    midi_output.send.mockClear();
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    midi_output.send.mockClear();

    hex.retune(45, true);
    hex.retune(45, true);
    hex.aftertouch(90, 90 << 7);
    hex.aftertouch(90, 90 << 7);
    hex.cc74(81, 81 << 7);
    hex.cc74(81, 81 << 7);
    vi.advanceTimersByTime(5);

    const cc87Pitch = midi_output.send.mock.calls.filter(
      (call) => call[0][0] === 0xb0 + 1 && call[0][1] === 87,
    );
    const pitchBends = midi_output.send.mock.calls.filter((call) => call[0][0] === 0xe0 + 1);
    const channelPressure = midi_output.send.mock.calls.filter((call) => call[0][0] === 0xd0 + 1);
    const cc74 = midi_output.send.mock.calls.filter(
      (call) => call[0][0] === 0xb0 + 1 && call[0][1] === 74,
    );

    expect(cc87Pitch.length).toBe(3);
    expect(pitchBends.length).toBe(1);
    expect(channelPressure.length).toBe(1);
    expect(cc74.length).toBe(1);
  });

  it("does not defer-reset a channel that has become active before the timeout", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      3,
      440,
      0,
      0,
      60,
      scale12,
      "Ableton_workaround",
      48,
      2,
      12,
      2,
      500,
    );

    midi_output.send.mockClear();
    synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    const activePbStatus = midi_output.send.mock.calls[0][0][0];
    const callsBeforeTimeout = midi_output.send.mock.calls.length;

    vi.advanceTimersByTime(500);

    const laterCalls = midi_output.send.mock.calls.slice(callsBeforeTimeout);
    expect(laterCalls).not.toEqual(expect.arrayContaining([[[activePbStatus, 0, 64]]]));
  });

  it("centers a released channel once its release guard has elapsed", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      48,
      2,
      12,
      2,
      500,
    );
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    vi.advanceTimersByTime(500);
    midi_output.send.mockClear();

    hex.noteOff(64);
    vi.advanceTimersByTime(510);

    expect(midi_output.send).toHaveBeenCalledWith([0xe0 + 1, 0, 64]);
  });

  it("cancels deferred pitch resets when the synth shuts down", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      48,
      2,
      12,
      2,
      500,
    );
    midi_output.send.mockClear();

    synth.shutdown();
    midi_output.send.mockClear();
    vi.advanceTimersByTime(1000);

    expect(midi_output.send).not.toHaveBeenCalled();
  });
});

describe("mpe_synth first-note ordering", () => {
  it("sends pitch bend before noteOn for a newly allocated note", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "Ableton_workaround",
      48,
      2,
      12,
      2,
      500,
    );

    midi_output.send.mockClear();

    synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1).noteOn();

    expect(midi_output.send).toHaveBeenCalledTimes(2);
    expect(midi_output.send.mock.calls[0][0][0] & 0xf0).toBe(0xe0);
    expect(midi_output.send.mock.calls[1][0][0] & 0xf0).toBe(0x90);
  });

  it("can prepare pitch bend and defer note-on to a shared chord timestamp", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "Ableton_workaround",
      48,
      2,
      12,
      2,
      500,
    );
    midi_output.send.mockClear();

    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1, {
      deferNoteOn: true,
    });

    expect(midi_output.send).toHaveBeenCalledTimes(1);
    expect(midi_output.send.mock.calls[0][0][0] & 0xf0).toBe(0xe0);

    hex.noteOn(1234.5);

    expect(midi_output.send.mock.calls[1]).toEqual([[0x91, hex.note, 72], 1234.5]);
  });

  it("keeps every destination chord voice on a unique member channel", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      9,
      440,
      0,
      0,
      60,
      scale12,
      "Ableton_workaround",
      48,
      2,
      12,
      2,
      500,
    );
    const runtime = {
      settings: { fundamental: 440, midi_velocity: 72 },
      tuning: { equivSteps: 12, degree0toRef_asArray: [0, 1] },
      synth,
      _snapshotHexes: [],
      _snapshotNotes: [],
      stopSnapshot() {},
    };

    runtime._snapshotHexes = playSnapshot(
      runtime,
      [72, 70, 69, 64, 60].map((midicents) => ({ midicents })),
      { legato: true },
    );
    // The next cue comes after the first chord has sounded.
    const later = performance.now() + 1000;
    const clock = vi.spyOn(performance, "now").mockReturnValue(later);
    midi_output.send.mockClear();
    runtime._snapshotHexes = playSnapshot(
      runtime,
      [72, 62, 58, 48, 45, 38, 33].map((midicents) => ({ midicents })),
      { legato: true },
    );
    clock.mockRestore();

    expect(new Set(runtime._snapshotHexes.map((hex) => hex.channel)).size).toBe(7);
    const noteOns = midi_output.send.mock.calls.filter(([message]) => (message[0] & 0xf0) === 0x90);
    const destinationChannels = noteOns.map(([message]) => (message[0] & 0x0f) + 1);
    expect(new Set(destinationChannels).size).toBe(6);
    expect(noteOns.every(([, timestamp]) => Number.isFinite(timestamp))).toBe(true);
    expect(new Set(noteOns.map(([, timestamp]) => timestamp)).size).toBe(1);

    synth.shutdown();
  });

  it("restores a continuing cue voice after a mandatory new attack displaces it", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );
    const runtime = {
      settings: { fundamental: 440, midi_velocity: 72 },
      tuning: { equivSteps: 12, degree0toRef_asArray: [0, 1] },
      synth,
      _snapshotHexes: [],
      _snapshotNotes: [],
      stopSnapshot() {},
    };
    const held = { instanceKey: "held-e", midicents: 76, attackVelocity: 66 };

    runtime._snapshotHexes = playSnapshot(runtime, [held], { legato: true });
    runtime._snapshotHexes = playSnapshot(
      runtime,
      [held, { instanceKey: "new-d", midicents: 62, attackVelocity: 90 }],
      { legato: true },
    );
    midi_output.send.mockClear();
    runtime._snapshotHexes = playSnapshot(runtime, [held], { legato: true });

    const restored = midi_output.send.mock.calls.find(
      ([message]) => (message[0] & 0xf0) === 0x90 && message[1] === 76,
    );
    expect(restored).toBeDefined();
    expect(restored[1]).toEqual(expect.any(Number));
    expect(runtime._snapshotHexes[0].hasDisplacedVoice()).toBe(false);
    synth.shutdown();
  });
});

describe("mpe_synth controller-state replay", () => {
  it("replays saved CC and channel pressure on the manager channel, never the pitch wheel", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "Ableton_workaround",
      48,
      2,
      12,
      2,
      500,
    );

    midi_output.send.mockClear();
    synth.applyControllerState({
      ccValues: { 1: 88, 64: 127, 126: 1, 127: 0, 12: 73 },
      channelPressure: 31,
      pitchBend14: 9000,
    });

    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 1, 88]);
    expect(midi_output.send).toHaveBeenCalledTimes(3);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0, 64, 127]);
    expect(midi_output.send).toHaveBeenCalledWith([0xd0, 31]);
    // The wheel bends each note on its member channel instead.
    expect(midi_output.send.mock.calls.some(([bytes]) => (bytes[0] & 0xf0) === 0xe0)).toBe(false);
  });
});

describe("mpe_synth MPE+ emission", () => {
  it("does not emit CC87 before pitch bend when MPE+ PB is disabled", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );

    midi_output.send.mockClear();
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    midi_output.send.mockClear();

    hex.retune(52.5, true);

    expect(midi_output.send.mock.calls.some(([msg]) => msg[1] === 87)).toBe(false);
    expect(midi_output.send.mock.calls.some(([msg]) => (msg[0] & 0xf0) === 0xe0)).toBe(true);
  });

  it("retains CC87 for hi-res timbre and pressure when MPE+ PB is disabled", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );

    midi_output.send.mockClear();
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    midi_output.send.mockClear();

    hex.cc74(64, 9000);
    hex.aftertouch(55, 7000);

    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 87, 9000 & 0x7f]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 74, (9000 >> 7) & 0x7f]);
    expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 87, 7000 & 0x7f]);
    expect(midi_output.send).toHaveBeenCalledWith([0xd0 + 1, (7000 >> 7) & 0x7f]);
  });

  it("emits CC87 ahead of hi-res bend when MPE+ PB is enabled", async () => {
    vi.useFakeTimers();
    try {
      const midi_output = { send: vi.fn() };

      const synth = await create_mpe_synth(
        midi_output,
        "1",
        2,
        4,
        440,
        0,
        0,
        60,
        scale12,
        "standard",
        96,
        2,
        12,
        2,
        500,
        true,
        true,
      );

      midi_output.send.mockClear();
      const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
      midi_output.send.mockClear();

      hex.cc74(64, 9000);
      hex.aftertouch(55, 7000);
      hex.retune(52.5, true);
      vi.advanceTimersByTime(5);

      expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 87, 9000 & 0x7f]);
      expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 74, (9000 >> 7) & 0x7f]);
      expect(midi_output.send).toHaveBeenCalledWith([0xb0 + 1, 87, 7000 & 0x7f]);
      expect(midi_output.send).toHaveBeenCalledWith([0xd0 + 1, (7000 >> 7) & 0x7f]);
      expect(
        midi_output.send.mock.calls.some(([msg]) => msg[0] === 0xb0 + 1 && msg[1] === 87),
      ).toBe(true);
      expect(midi_output.send.mock.calls.some(([msg]) => (msg[0] & 0xf0) === 0xe0)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends every MPE+ pitch-bend packet immediately when MPE+ PB is enabled", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      true,
    );

    midi_output.send.mockClear();
    const first = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    const second = synth.makeHex({ x: 1, y: 0 }, 237.5, 2, 0, 12, 100, 300, 62, 72, 0, 1);
    midi_output.send.mockClear();

    first.retune(52.5, true);
    second.retune(252.5, true);

    expect(midi_output.send.mock.calls.filter(([msg]) => (msg[0] & 0xf0) === 0xe0)).toHaveLength(2);
    expect(midi_output.send.mock.calls.filter(([msg]) => msg[1] === 87)).toHaveLength(2);
  });

  it("updates MPE+ PB live without rebuilding", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );

    midi_output.send.mockClear();
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    midi_output.send.mockClear();

    synth.setMpePlusPitchBendEnabled(true);
    expect(midi_output.send).not.toHaveBeenCalled();

    hex.retune(52.5, true);
    expect(midi_output.send.mock.calls.some(([msg]) => msg[1] === 87)).toBe(true);
    midi_output.send.mockClear();

    hex.retune(53.5, true);
    expect(midi_output.send.mock.calls.some(([msg]) => msg[1] === 87)).toBe(true);

    synth.setMpePlusPitchBendEnabled(false);
    midi_output.send.mockClear();

    hex.retune(54.5, true);
    expect(midi_output.send.mock.calls.some(([msg]) => msg[1] === 87)).toBe(false);
    expect(midi_output.send.mock.calls.some(([msg]) => (msg[0] & 0xf0) === 0xe0)).toBe(true);
  });

  it("applies live MPE+ PB toggles to notes created after the toggle", async () => {
    const midi_output = { send: vi.fn() };

    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );

    synth.setMpePlusPitchBendEnabled(true);
    midi_output.send.mockClear();

    synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);

    const cc87Index = midi_output.send.mock.calls.findIndex(
      ([msg]) => msg[0] === 0xb0 + 1 && msg[1] === 87,
    );
    const pitchBendIndex = midi_output.send.mock.calls.findIndex(
      ([msg]) => (msg[0] & 0xf0) === 0xe0,
    );

    expect(cc87Index).toBeGreaterThanOrEqual(0);
    expect(pitchBendIndex).toBeGreaterThan(cc87Index);
  });

  it("keeps an octave's live sequencer bends on two distinct owned channels", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      3,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );
    const upper = synth.makeHex({ x: 0, y: 0 }, 1901.955, 19, 0, 12, 1800, 2000, 88, 72, 0, 1);
    const lower = synth.makeHex({ x: 1, y: 0 }, 701.955, 7, 0, 12, 600, 800, 76, 72, 0, 1);
    midi_output.send.mockClear();

    upper.sequenceRetune(2048.955);
    lower.sequenceRetune(848.955);

    const bends = midi_output.send.mock.calls
      .map(([message]) => message)
      .filter((message) => (message[0] & 0xf0) === 0xe0);
    expect(bends).toHaveLength(2);
    expect(bends.map((message) => (message[0] & 0x0f) + 1)).toEqual([2, 3]);
    expect(bends[0].slice(1)).toEqual(bends[1].slice(1));
  });

  it("never lets a displaced MPE hex bend or note-off the channel's new owner", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );
    const displaced = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 69, 72, 0, 1);
    const owner = synth.makeHex({ x: 1, y: 0 }, 400, 4, 0, 12, 300, 500, 73, 72, 0, 1);
    midi_output.send.mockClear();

    displaced.sequenceRetune(147);
    owner.sequenceRetune(547);
    displaced.noteOff(40);

    const messages = midi_output.send.mock.calls.map(([message]) => message);
    expect(messages.filter((message) => (message[0] & 0xf0) === 0xe0)).toHaveLength(1);
    expect(messages.filter((message) => (message[0] & 0xf0) === 0x80)).toHaveLength(0);
    expect(displaced.release).toBe(true);
    expect(owner.release).toBe(false);
  });

  it("buffers a displaced voice until a channel can be recovered without stealing", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      2,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );
    const displaced = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 69, 60, 0, 1);
    const owner = synth.makeHex({ x: 1, y: 0 }, 400, 4, 0, 12, 300, 500, 73, 72, 0, 1);

    expect(displaced.hasDisplacedVoice()).toBe(true);
    expect(displaced.recoverDisplacedVoice({ attackVelocity: 90 }, 1234)).toBe(false);

    owner.noteOff(44);
    midi_output.send.mockClear();
    expect(displaced.recoverDisplacedVoice({ attackVelocity: 90 }, 1234)).toBe(true);

    const calls = midi_output.send.mock.calls;
    expect(calls[0][0][0] & 0xf0).toBe(0xe0);
    expect(calls[1]).toEqual([[0x90 + 1, displaced.note, 90], 1234]);
    expect(displaced.hasDisplacedVoice()).toBe(false);
  });

  it("keeps distinct same-coordinate triggers in independent MPE voices", async () => {
    const midi_output = { send: vi.fn() };
    const synth = await create_mpe_synth(
      midi_output,
      "1",
      2,
      3,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
    );
    const older = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 69, 72, 0, 1);
    const newer = synth.makeHex({ x: 0, y: 0 }, 400, 4, 0, 12, 300, 500, 73, 72, 0, 1);
    expect(older.channel).not.toBe(newer.channel);
    midi_output.send.mockClear();

    older.noteOff(40);
    newer.sequenceRetune(547);
    newer.noteOff(50);

    const messages = midi_output.send.mock.calls.map(([message]) => message);
    const noteOffs = messages.filter((message) => (message[0] & 0xf0) === 0x80);
    const bends = messages.filter((message) => (message[0] & 0xf0) === 0xe0);
    expect(noteOffs).toEqual([
      [0x80 + older.channel - 1, older.note, 40],
      [0x80 + newer.channel - 1, newer.note, 50],
    ]);
    expect(bends).toHaveLength(1);
    expect(older.release).toBe(true);
    expect(newer.release).toBe(true);
  });
});

describe("mpe_synth automatic Y/Z output", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const createAutoYzSynth = (midiOutput, enabled = true) =>
    create_mpe_synth(
      midiOutput,
      "1",
      2,
      4,
      440,
      0,
      0,
      60,
      scale12,
      "standard",
      96,
      2,
      12,
      2,
      500,
      true,
      false,
      enabled,
    );

  it("hard-clears queued MPE data and explicitly resets every member on panic", async () => {
    const midiOutput = { send: vi.fn(), clear: vi.fn() };
    const synth = await createAutoYzSynth(midiOutput);
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 72, 0, 1);
    midiOutput.send.mockClear();
    midiOutput.clear.mockClear();

    synth.allSoundOff();

    expect(midiOutput.clear).toHaveBeenCalledOnce();
    const messages = midiOutput.send.mock.calls.map(([message]) => message);
    expect(messages).toContainEqual([0x80 + hex.channel - 1, hex.note, 0]);
    for (const channel of [2, 3, 4]) {
      expect(messages).toContainEqual([0xb0 + channel - 1, 74, 0]);
      expect(messages).toContainEqual([0xd0 + channel - 1, 0]);
      expect(messages).toContainEqual([0xb0 + channel - 1, 123, 0]);
      expect(messages).toContainEqual([0xb0 + channel - 1, 120, 0]);
    }
    const finalMemberReset = messages.findLastIndex(
      (message) => (message[0] & 0xf0) === 0xb0 && (message[1] === 120 || message[1] === 123),
    );
    const finalNoteOff = messages.findLastIndex((message) => (message[0] & 0xf0) === 0x80);
    expect(finalMemberReset).toBeGreaterThan(finalNoteOff);
  });

  it("schedules velocity-shaped CC74 and channel pressure after note-on", async () => {
    const midiOutput = { send: vi.fn() };
    const synth = await createAutoYzSynth(midiOutput);
    midiOutput.send.mockClear();

    synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 100, 0, 1).noteOn();
    vi.advanceTimersByTime(2);

    const calls = midiOutput.send.mock.calls;
    const noteOnIndex = calls.findIndex(([message]) => (message[0] & 0xf0) === 0x90);
    const generatedIndex = calls.findIndex(
      ([message], index) => index > noteOnIndex && message[1] === 74,
    );
    expect(noteOnIndex).toBeGreaterThanOrEqual(0);
    expect(generatedIndex).toBeGreaterThan(noteOnIndex);
    expect(calls[generatedIndex]).toHaveLength(2);
    expect(calls[generatedIndex + 1]).toHaveLength(2);
    expect(calls[generatedIndex][1]).toBe(calls[generatedIndex + 1][1]);
  });

  it("does not let a sequence's default zero pressure erase the velocity onset", async () => {
    const midiOutput = { send: vi.fn() };
    const synth = await createAutoYzSynth(midiOutput);
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 100, 0, 1);
    midiOutput.send.mockClear();

    hex.aftertouch(0, null, { initialSnapshotExpression: true });
    expect(midiOutput.send).not.toHaveBeenCalled();

    hex.aftertouch(80, null, { initialSnapshotExpression: true });
    vi.advanceTimersByTime(2);
    expect(midiOutput.send).toHaveBeenCalled();
  });

  it("sends note-off before the short generated release ramp", async () => {
    const midiOutput = { send: vi.fn() };
    const synth = await createAutoYzSynth(midiOutput);
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 120, 0, 1);
    midiOutput.send.mockClear();

    // The experimental release curve follows Note Off velocity, independently
    // of the stored attack velocity (120).
    hex.noteOff(1);
    vi.advanceTimersByTime(10);

    expect(midiOutput.send.mock.calls[0][0][0] & 0xf0).toBe(0x80);
    expect(midiOutput.send.mock.calls[0][0][2]).toBe(1);
    expect(midiOutput.send.mock.calls[1][0].slice(0, 2)).toEqual([0xb0 + 1, 74]);
    expect(midiOutput.send.mock.calls[1]).toHaveLength(2);
    expect(midiOutput.send.mock.calls.at(-2)[0][2]).toBe(0);
    expect(midiOutput.send.mock.calls.at(-1)[0][1]).toBe(0);
  });

  it("can be toggled live and leaves ordinary MPE expression unchanged when off", async () => {
    const midiOutput = { send: vi.fn() };
    const synth = await createAutoYzSynth(midiOutput, false);
    const hex = synth.makeHex({ x: 0, y: 0 }, 37.5, 0, 0, 12, 0, 100, 60, 100, 0, 1);
    midiOutput.send.mockClear();

    hex.aftertouch(71);
    hex.cc74(82);
    expect(midiOutput.send.mock.calls.map(([message]) => message)).toEqual([
      [0xd0 + 1, 71],
      [0xb0 + 1, 74, 82],
    ]);

    midiOutput.send.mockClear();
    synth.setAutoGenerateMpeYzEnabled(true);
    vi.advanceTimersByTime(2);
    expect(midiOutput.send.mock.calls.some(([message]) => message[1] === 74)).toBe(true);
  });
});

it("persists once per chord and clears recovery state before stop returns", async () => {
  const output = { id: "batch-recovery", send: vi.fn() };
  const synth = await create_mpe_synth(
    output,
    "1",
    2,
    9,
    440,
    0,
    0,
    60,
    scale12,
    "standard",
    12,
    2,
  );
  const runtime = {
    settings: { fundamental: 440, midi_velocity: 72 },
    tuning: { equivSteps: 12, degree0toRef_asArray: [0, 1] },
    synth,
    _snapshotHexes: [],
    _snapshotNotes: [],
    stopSnapshot() {},
  };
  const read = vi.spyOn(Storage.prototype, "getItem");
  const write = vi.spyOn(Storage.prototype, "setItem");
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  try {
    const hexes = playSnapshot(
      runtime,
      [60, 64, 67].map((midicents) => ({ midicents })),
    );
    const recoveryKey = "hexatone_active_mpe_notes:batch-recovery";
    expect(read.mock.calls.filter(([key]) => key === recoveryKey)).toHaveLength(1);
    const recoveryWrites = write.mock.calls.filter(([key]) => key === recoveryKey);
    expect(recoveryWrites).toHaveLength(1);
    const stored = JSON.parse(recoveryWrites[0][1]);
    expect(Object.keys(stored)).toHaveLength(3);
    output.send.mockClear();
    stopSnapshot(hexes, runtime);
    expect(remove.mock.calls.filter(([key]) => key === recoveryKey)).toHaveLength(1);
    expect(output.send.mock.calls.filter(([message]) => (message[0] & 0xf0) === 0x80)).toHaveLength(
      3,
    );
  } finally {
    read.mockRestore();
    write.mockRestore();
    remove.mockRestore();
    synth.shutdown();
  }
});

describe("MPE scheduled attack ordering", () => {
  const deferred = { deferNoteOn: true };
  const notes = (output, status) => output.send.mock.calls
    .filter(([data]) => (data[0] & 0xf0) === status).map(([data, at]) => ({ note: data[1], at }));

  it("releases a stolen voice after its scheduled attack, never before", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 2, 440, 0, 0, 60, scale12, "standard", 48);
    const attack = performance.now() + 1000;
    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80, undefined, undefined, deferred);
    first.noteOn(attack);
    const firstNote = notes(output, 0x90)[0].note;
    const second = synth.makeHex({ x: 1, y: 0 }, 400, 4, 0, 12, 300, 500, 64, 80, undefined, undefined, deferred);
    second.noteOn(attack);
    const offs = notes(output, 0x80).filter(off => off.note === firstNote);
    expect(offs).toEqual([{ note: firstNote, at: attack + 0.5 }]);
    synth.shutdown();
  });

  it("times the MPE+ bend of a carrier change with its Note Off and Note On", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12, "standard", 48,
      2, 12, 2, undefined, true, true);
    const attack = performance.now() + 1000;
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80, undefined, undefined, deferred);
    hex.noteOn(attack);
    output.send.mockClear();
    hex.retune(300);
    const c = hex.channel - 1;
    const sent = output.send.mock.calls.map(([data, at]) => [data[0], data[0] === 0xb0 + c ? data[1] : null, at]);
    expect(sent).toEqual([
      [0x80 + c, null, attack + 0.5],
      [0xb0 + c, 87, attack + 0.5],
      [0xe0 + c, null, attack + 0.5],
      [0x90 + c, null, attack + 0.5],
    ]);
    synth.shutdown();
  });

  it("drops the attack of a voice stolen before it was sent", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 2, 440, 0, 0, 60, scale12, "standard", 48);
    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80, undefined, undefined, deferred);
    synth.makeHex({ x: 1, y: 0 }, 400, 4, 0, 12, 300, 500, 64, 80, undefined, undefined, deferred);
    expect(notes(output, 0x80)).toEqual([]);
    first.noteOn(performance.now() + 1000);
    expect(notes(output, 0x90)).toEqual([]);
    synth.shutdown();
  });

  it("moves a scheduled attack to a new carrier after it, and an unsent one silently", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12, "standard", 48);
    const attack = performance.now() + 1000;
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80, undefined, undefined, deferred);
    hex.noteOn(attack);
    const oldNote = hex.note;
    output.send.mockClear();
    hex.retune(300);
    expect(notes(output, 0x80)).toEqual([{ note: oldNote, at: attack + 0.5 }]);
    expect(notes(output, 0x90)).toEqual([{ note: hex.note, at: attack + 0.5 }]);

    const unsent = synth.makeHex({ x: 1, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80, undefined, undefined, deferred);
    output.send.mockClear();
    unsent.retune(300);
    expect(notes(output, 0x80).concat(notes(output, 0x90))).toEqual([]);
    unsent.noteOn();
    expect(notes(output, 0x90)).toEqual([{ note: unsent.note, at: undefined }]);
    synth.shutdown();
  });
});

describe("MPE output diagnostics", () => {
  it("names its port and channels on the engine and on each note", async () => {
    const output = { name: "Osmose", send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12, "standard", 48);
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, 0, 100, 60, 80);
    expect(synth.diagnosticId).toBe("MPE Out on Osmose, channel 2–4");
    expect(hex.diagnosticId).toBe(synth.diagnosticId);
    synth.shutdown();
  });
});

describe("MPE scheduling after PANIC", () => {
  const timed = (output, status) => output.send.mock.calls
    .filter(([data]) => (data[0] & 0xf0) === status).map(([, at]) => at);

  it("sends new notes at once when PANIC discarded the scheduled releases", async () => {
    const output = { send: vi.fn(), clear: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 2, 440, 0, 0, 60, scale12, "standard", 48);
    const later = performance.now() + 500;
    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80);
    first.noteOn(later);
    first.noteOff(0, later + 10);
    synth.allSoundOff();
    output.send.mockClear();
    const next = synth.makeHex({ x: 1, y: 0 }, 100, 1, 0, 12, 0, 200, 61, 80);
    next.noteOn();
    expect(timed(output, 0x90)).toEqual([undefined]);
    expect(timed(output, 0xe0)).toEqual([undefined]);
    synth.shutdown();
  });

  it("keeps waiting for scheduled releases when the port cannot discard them", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 2, 440, 0, 0, 60, scale12, "standard", 48);
    const later = performance.now() + 500;
    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80);
    first.noteOn(later);
    first.noteOff(0, later + 10);
    synth.allSoundOff();
    output.send.mockClear();
    synth.makeHex({ x: 1, y: 0 }, 100, 1, 0, 12, 0, 200, 61, 80).noteOn();
    expect(timed(output, 0x90)).toEqual([later + 10]);
    synth.shutdown();
  });
});

describe("MPE live attack timing", () => {
  it("prepares the voice without an attack, so the timed noteOn and a pre-bend come first", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12, "standard", 48);
    output.send.mockClear();
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80);
    expect(output.send.mock.calls.some(([m]) => (m[0] & 0xf0) === 0x90)).toBe(false);
    hex.retune(hex.cents + 600, true); // a controller pre-bend before the attack
    const at = performance.now() + 20; // the MIDI timing offset
    hex.noteOn(at);
    const calls = output.send.mock.calls;
    const attack = calls.findIndex(([m]) => (m[0] & 0xf0) === 0x90);
    const bends = calls.map(([m], i) => ((m[0] & 0xf0) === 0xe0 ? i : -1)).filter(i => i >= 0);
    expect(calls[attack][1]).toBe(at);
    expect(bends.at(-1)).toBeLessThan(attack);
    expect(calls[bends.at(-1)][0]).not.toEqual([calls[attack][0][0] - 0x90 + 0xe0, 0, 64]);
    synth.shutdown();
  });
});

describe("MPE release with a failing port", () => {
  it("frees the member channel even when the Note Off cannot be sent", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 2, 440, 0, 0, 60, scale12, "standard", 48);
    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80);
    first.noteOn();
    output.send.mockImplementation(() => { throw new Error("port disconnected"); });
    expect(() => first.noteOff(0)).toThrow("port disconnected");
    expect(first.release).toBe(true);
    output.send.mockImplementation(() => {});
    const second = synth.makeHex({ x: 1, y: 0 }, 100, 1, 0, 12, 0, 200, 61, 80);
    expect(second.channel).toBe(first.channel); // the only member channel is free again
    expect(second._stolenCoords ?? null).toBeNull();
    synth.shutdown();
  });
});

describe("MPE steal of a scheduled voice and pitch", () => {
  it("sends the replacement's bend and attack only after the stolen voice's release", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 2, 440, 0, 0, 60, scale12, "standard", 48);
    const at = performance.now() + 30;
    const first = synth.makeHex({ x: 0, y: 0 }, 30, 0, 0, 12, -100, 100, 60, 80);
    first.noteOn(at);
    output.send.mockClear();
    const second = synth.makeHex({ x: 1, y: 0 }, 470, 4, 0, 12, 400, 500, 64, 80);
    second.retune(480, true); // a pre-bend before its attack
    second.noteOn(at);
    second.retune(490, true); // a bend after the attack is scheduled
    const c = second.channel - 1;
    expect(second.channel).toBe(first.channel);
    const onChannel = output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0x0f) === c);
    const release = onChannel.findIndex(([bytes]) => (bytes[0] & 0xf0) === 0x80);
    expect(onChannel[release][1]).toBe(at + 0.5);
    for (const [bytes, sentAt] of onChannel.slice(release + 1)) {
      expect([bytes[0] & 0xf0, sentAt]).toEqual([bytes[0] & 0xf0, at + 0.5]);
    }
    expect(onChannel.slice(0, release)).toEqual([]); // nothing reaches the stolen attack
    expect(onChannel.some(([bytes]) => (bytes[0] & 0xf0) === 0x90)).toBe(true);
    synth.shutdown();
  });
});

describe("MPE shutdown with a failing port", () => {
  it("releases every voice and stops its timers even when one send fails", async () => {
    vi.useFakeTimers();
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12, "standard", 48);
    const hexes = [0, 4, 7].map((step) => {
      const hex = synth.makeHex({ x: step, y: 0 }, step * 100, step, 0, 12, 0, 0, 60 + step, 80);
      hex.noteOn();
      return hex;
    });
    output.send.mockClear();
    output.send.mockImplementationOnce(() => { throw new Error("port disconnected"); });
    expect(() => synth.shutdown()).toThrow();
    expect(hexes.every((hex) => hex.release)).toBe(true);
    expect(output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0xf0) === 0x80)).toHaveLength(3);
    output.send.mockClear();
    vi.advanceTimersByTime(2000);
    expect(output.send).not.toHaveBeenCalled(); // deferred bend resets were cancelled
    vi.useRealTimers();
  });
});

describe("MPE output and the standard pitch wheel", () => {
  it("bends a held note on its member channel through the composite wheel path", async () => {
    const { create_composite_synth } = await import("../composite/index.js");
    const output = { send: vi.fn() };
    const mpe = await create_mpe_synth(output, 1, 2, 4, 440, 0, 0, 60, scale12, "standard", 48);
    const hex = create_composite_synth([mpe]).makeHex({ x: 0, y: 0 }, 0, 0, 0, 12, -100, 100, 60, 80);
    hex.noteOn();
    output.send.mockClear();
    hex.standardWheelRetune(200); // the wheel two semitones up
    const bends = output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0xf0) === 0xe0);
    expect(bends).toHaveLength(1);
    expect(bends[0][0][0] & 0x0f).not.toBe(0); // a member channel, not manager 1
    mpe.shutdown();
  });
});

describe("MPE reuse of a channel whose release is scheduled", () => {
  it("keeps the replacement's bend off the channel until the scheduled release", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 2, 440, 0, 0, 60, scale12, "standard", 48);
    const now = performance.now();
    const first = synth.makeHex({ x: 0, y: 0 }, 30, 0, 0, 12, -100, 100, 60, 80);
    first.noteOn(now + 80);
    first.noteOff(0, now + 90);
    output.send.mockClear();
    const second = synth.makeHex({ x: 1, y: 0 }, 470, 4, 0, 12, 400, 500, 64, 80);
    second.noteOn(now + 100);
    expect(second.channel).toBe(first.channel);
    const sends = output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0x0f) === second.channel - 1);
    const bends = sends.filter(([bytes]) => (bytes[0] & 0xf0) === 0xe0);
    expect(bends.length).toBeGreaterThan(0);
    for (const [, at] of bends) expect(at).toBeGreaterThanOrEqual(now + 90);
    expect(sends.find(([bytes]) => (bytes[0] & 0xf0) === 0x90)[1]).toBe(now + 100);
    synth.shutdown();
  });
});

describe("MPE panic with a failing port", () => {
  it("sends every panic message even when one fails", async () => {
    const output = { send: vi.fn() };
    const synth = await create_mpe_synth(output, 1, 2, 3, 440, 0, 0, 60, scale12, "standard", 48);
    output.send.mockClear();
    output.send.mockImplementationOnce(() => { throw new Error("port disconnected"); });
    expect(() => synth.allSoundOff()).toThrow();
    const allOff = output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0xf0) === 0xb0 && bytes[1] === 120);
    expect(allOff.map(([bytes]) => bytes[0] & 0x0f)).toEqual([0, 1, 2]); // manager and both members
  });
});
