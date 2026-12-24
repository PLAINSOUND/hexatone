import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create_osc_synth } from "./index.js";
import { playSnapshot } from "../../../sequencer_tab/snapshots.js";
import { setBridgeToken } from "./bridge-auth.js";

class MockWebSocket {
  static instances = [];
  static OPEN = 1;

  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.readyState = MockWebSocket.OPEN;
    this.sent = [];
    this.close = vi.fn(() => {
      this.readyState = 3;
    });
    MockWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }

  send(message) {
    this.sent.push(JSON.parse(message));
  }
}

class DelayedWebSocket {
  static instances = [];
  static OPEN = 1;

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.close = vi.fn(() => {
      this.readyState = 3;
    });
    DelayedWebSocket.instances.push(this);
  }

  open() {
    this.readyState = DelayedWebSocket.OPEN;
    this.onopen?.();
  }

  send(message) {
    this.sent.push(JSON.parse(message));
  }
}

function makeSnapshotRuntime(synth, overrides = {}) {
  return {
    settings: {
      fundamental: 440,
      midi_velocity: 72,
      ...overrides.settings,
    },
    tuning: {
      equivSteps: 12,
      degree0toRef_asArray: [0, 1],
      ...overrides.tuning,
    },
    synth,
    stopSnapshot() {
      this._snapshotHexes.forEach((hex) => hex.noteOff(hex._snapshotReleaseVelocity ?? 0));
      this._snapshotHexes = [];
      this._snapshotNotes = [];
    },
    _snapshotHexes: overrides._snapshotHexes ?? [],
    _snapshotNotes: overrides._snapshotNotes ?? [],
    _snapshotCoordSeed: overrides._snapshotCoordSeed ?? 0,
  };
}

describe("osc_synth pooled slot allocation", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("authenticates the shared socket and reconnects when its session token changes", async () => {
    const url = "ws://127.0.0.1:18089";
    setBridgeToken(url, "a".repeat(64));
    const synth = await create_osc_synth(url);
    const first = MockWebSocket.instances.at(-1);
    expect(first.protocols).toEqual(["hexatone-osc", `hexatone-token.${"a".repeat(64)}`]);
    setBridgeToken(url, "b".repeat(64));
    const next = MockWebSocket.instances.at(-1);
    expect(first.close).toHaveBeenCalledOnce();
    expect(next.protocols).toEqual(["hexatone-osc", `hexatone-token.${"b".repeat(64)}`]);
    synth.shutdown({ panic: true });
    const count = MockWebSocket.instances.length;
    setBridgeToken(url, "");
    expect(MockWebSocket.instances).toHaveLength(count);
  });

  it("updates the reference for new notes without retuning or releasing queued voices", async () => {
    const transport = { send: vi.fn(), _flushBundles: vi.fn(), release: vi.fn() };
    const synth = await create_osc_synth("ws://reference", ["pluck"], [0.5],
      0, 0.1, false, 440, 0, [0], 1, { transport });
    const old = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    synth.setTuningReference(432);
    expect(transport.send).not.toHaveBeenCalled();
    old.noteOn();
    const next = synth.makeHex({ x: 1, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    next.noteOn();
    const frequencies = transport.send.mock.calls.filter(([address]) => address === "/s_new")
      .map(([, args]) => args[args.findIndex((arg) => arg.value === "freq") + 1].value);
    expect(frequencies).toEqual([440, 432]);
    expect(transport.release).not.toHaveBeenCalled();
    synth.shutdown({ panic: true });
  });

  it("sends normalized expression controls at onset and for 14-bit updates", async () => {
    const transport = { send: vi.fn(), _flushBundles: vi.fn(), release: vi.fn() };
    const synth = await create_osc_synth("ws://expression", ["pluck"], [0.5],
      0, 0.1, false, 440, 0, [0], 1, { transport });
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.prepareSnapshotPressure(64);
    hex.noteOn();
    const args = transport.send.mock.calls.find(([address]) => address === "/s_new")[1];
    const value = (name) => args[args.findIndex(arg => arg.value === name) + 1]?.value;
    expect(value("pressure")).toBeCloseTo(64 / 127);
    expect(value("expressionY")).toBe(0);
    expect(args.some(arg => ["mod", "filter"].includes(arg.value))).toBe(false);
    transport.send.mockClear();
    hex.pressure(127, 16256);
    hex.cc74(127, 16256);
    expect(transport.send.mock.calls.map(([, args]) => args.slice(1).map(arg => arg.value)))
      .toEqual([["pressure", 1], ["expressionY", 1]]);
    synth.shutdown({ panic: true });
  });

  it("keeps the organ nodes and starts pluck only for attacks made after patch recall", async () => {
    const transport = { send: vi.fn(), _flushBundles: vi.fn(), release: vi.fn(),
      hasNode: id => id != null };
    const synth = await create_osc_synth("ws://patch-handoff", ["pluck", "tone"], [0, 0.2],
      0.25, 0.3, false, 440, 0, [0], 1, { transport });
    const held = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    held.noteOn();
    transport.send.mockClear();

    synth.setPatchControls({ volumes: [0.65, 0], releaseEnvelope: 0.5, releaseTime: 2 });
    expect(transport.send).not.toHaveBeenCalled();
    expect(held.needsRetainedVoiceRecovery()).toBe(false);

    const newNote = synth.makeHex({ x: 1, y: 0 }, 100, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    newNote.noteOn();
    expect(transport.send.mock.calls.filter(([address]) => address === "/s_new").map(([, args]) => args[0].value))
      .toEqual(["pluck"]);
    transport.send.mockClear();
    held.noteOff(64);
    expect(transport.send).toHaveBeenCalledWith("/n_set", expect.any(Array), 57102, undefined);
    synth.shutdown({ panic: true });
  });

  it("restores only an unmuted layer with current held-note pitch and expression", async () => {
    const transport = { send: vi.fn(), _flushBundles: vi.fn(), release: vi.fn() };
    const synth = await create_osc_synth("ws://layer-restore", ["pluck", "tone"], [0, 0.5],
      0.25, 0.3, false, 440, 0, [0], 1, { transport });
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    hex.retune(1200);
    hex.pitchbend(1.1);
    hex.pressure(127);
    hex.cc74(64);
    transport.send.mockClear();
    synth.setLayerVolume(0, 0.4);
    const attacks = transport.send.mock.calls.filter(([address]) => address === "/s_new");
    expect(attacks).toHaveLength(1);
    expect(attacks[0][2]).toBe(57101);
    const args = attacks[0][1].map(arg => arg.value);
    const parameter = name => args[args.indexOf(name) + 1];
    expect(parameter("freq")).toBe(880);
    expect(parameter("bend")).toBe(1.1);
    expect(parameter("pressure")).toBe(1);
    expect(parameter("expressionY")).toBeCloseTo(64 / 127);
    expect(parameter("vol")).toBeCloseTo(0.32); // 2 × 0.4²
    const nodeId = attacks[0][1][1].value;
    synth.setLayerVolume(0, 0.6);
    expect(transport.send.mock.calls.filter(([address]) => address === "/s_new")).toHaveLength(1);
    transport.send.mockClear();
    hex.noteOff(64);
    expect(transport.send.mock.calls.some(([address, args]) => address === "/n_set" && args[0].value === nodeId)).toBe(true);
    synth.setLayerVolume(0, 0);
    transport.send.mockClear();
    synth.setLayerVolume(0, 0.5);
    expect(transport.send.mock.calls.some(([address]) => address === "/s_new")).toBe(false);
    synth.shutdown({ panic: true });
  });

  it("restores muted held layers but does not resurrect notes cleared by panic", async () => {
    const transport = { send: vi.fn(), _flushBundles: vi.fn(), release: vi.fn() };
    const synth = await create_osc_synth("ws://layer-panic", ["pluck"], [0.5],
      0.25, 0.3, false, 440, 0, [0], 1, { transport });
    synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1).noteOn();
    synth.setLayerVolume(0, 0);
    transport.send.mockClear();
    synth.setLayerVolume(0, 0.5);
    expect(transport.send.mock.calls.filter(([address]) => address === "/s_new")).toHaveLength(1);
    synth.setLayerVolume(0, 0);
    synth.allSoundOff();
    transport.send.mockClear();
    synth.setLayerVolume(0, 0.5);
    expect(transport.send.mock.calls.some(([address]) => address === "/s_new")).toBe(false);
    synth.shutdown({ panic: true });
  });

  it("does not create muted layers and clears voices when a layer reaches zero", async () => {
    const transport = { send: vi.fn(), _flushBundles: vi.fn(), release: vi.fn(), setTailPruning: vi.fn() };
    const synth = await create_osc_synth("ws://muted", ["pluck", "tone"], [0, 0.5],
      0.25, 0.3, false, 440, 0, [0], 1, { transport });
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    expect(transport.send.mock.calls.filter(([address]) => address === "/s_new")).toHaveLength(1);
    expect(transport.setTailPruning).toHaveBeenCalledWith(0.25);
    const releasedNode = hex._nodeIds[1];
    transport.send.mockClear();
    synth.setLayerVolume(1, 0);
    expect(transport.send.mock.calls).toHaveLength(1);
    expect(transport.send.mock.calls[0]).toEqual([
      "/n_set", [
        { type: "i", value: releasedNode },
        { type: "s", value: "off_vel" }, { type: "f", value: 64 },
        { type: "s", value: "gate" }, { type: "i", value: 0 },
      ], 57102, expect.any(Number),
    ]);
    transport.send.mockClear();
    hex.noteOff(64);
    expect(transport.send).not.toHaveBeenCalled();
    synth.setLayerVolume(0, 0.5);
    transport.send.mockClear();
    synth.makeHex({ x: 1, y: 0 }, 100, 0, 0, 1, 0, 0, undefined, 72, 1, 1).noteOn();
    expect(transport.send.mock.calls.filter(([address]) => address === "/s_new")).toHaveLength(1);
    synth.shutdown({ panic: true });
  });

  it("allocates fresh per-layer node IDs even when the logical slot is pooled from pitch", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-pool",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();

    const sent = MockWebSocket.instances[0].sent.filter((msg) => msg.address === "/s_new");
    expect(sent).toHaveLength(4);
    expect(sent.map((msg) => msg.port)).toEqual([57101, 57102, 57103, 57104]);
    const nodeIds = sent.map((msg) => msg.args[1].value);
    expect(nodeIds[0]).toBeGreaterThanOrEqual(100000);
    expect(nodeIds[0]).toBeLessThan(300000);
    expect(nodeIds[1]).toBeGreaterThanOrEqual(300000);
    expect(nodeIds[1]).toBeLessThan(500000);
    expect(nodeIds[2]).toBeGreaterThanOrEqual(500000);
    expect(nodeIds[2]).toBeLessThan(700000);
    expect(nodeIds[3]).toBeGreaterThanOrEqual(700000);
    expect(nodeIds[3]).toBeLessThan(900000);
  });

  it("batches a timestamped chord atomically for each SuperCollider layer", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-timestamped-chord",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );
    await Promise.resolve();
    const ws = MockWebSocket.instances[0];
    ws.sent = [];

    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1, {
      deferNoteOn: true,
    });
    const second = synth.makeHex({ x: 1, y: 0 }, 700, 0, 0, 1, 0, 0, undefined, 72, 1, 1, {
      deferNoteOn: true,
    });
    first.noteOn(1234.5);
    second.noteOn(1234.5);
    await Promise.resolve();

    const bundles = ws.sent.filter((message) => Array.isArray(message.messages));
    expect(bundles).toHaveLength(4);
    expect(bundles.map(({ port }) => port)).toEqual([57101, 57102, 57103, 57104]);
    expect(new Set(bundles.map(({ timetagUnixMs }) => timetagUnixMs)).size).toBe(1);
    for (const bundle of bundles) {
      expect(bundle.messages.map(({ address }) => address)).toEqual(["/s_new", "/s_new"]);
    }

    synth.shutdown();
  });

  it("puts outgoing releases before destination attacks in one timestamped bundle", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-transition-bundle",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );
    await Promise.resolve();
    const runtime = makeSnapshotRuntime(synth);
    runtime._snapshotHexes = playSnapshot(runtime, [{ midicents: 69 }, { midicents: 72 }], {
      legato: true,
    });
    await Promise.resolve();
    const ws = MockWebSocket.instances[0];
    ws.sent = [];

    // The next chord comes after the first one's attacks have run.
    const now = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(now + 50);
    runtime._snapshotHexes = playSnapshot(runtime, [{ midicents: 76 }, { midicents: 79 }], {
      legato: true,
    });
    await Promise.resolve();
    clock.mockRestore();

    const bundles = ws.sent.filter((message) => Array.isArray(message.messages));
    expect(bundles).toHaveLength(4);
    for (const bundle of bundles) {
      expect(bundle.messages.map(({ address }) => address)).toEqual([
        "/n_set",
        "/n_set",
        "/s_new",
        "/s_new",
      ]);
    }

    synth.shutdown();
  });

  it("rejects SuperCollider note onsets outside 20–16000 Hz before slot allocation", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-frequency-range",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );
    await Promise.resolve();

    const centsForFrequency = (frequency) => 1200 * Math.log2(frequency / 261.6255653);
    const poolNoteOn = vi.spyOn(
      synth.makeHex({ x: -1, y: -1 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1)._pool,
      "noteOn",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    [
      { frequency: 19.999, coords: { x: 0, y: 0 } },
      { frequency: 16000.001, coords: { x: 1, y: 0 } },
      { frequency: Infinity, coords: { x: 2, y: 0 } },
    ].forEach(({ frequency, coords }) => {
      const cents = Number.isFinite(frequency) ? centsForFrequency(frequency) : Infinity;
      synth.makeHex(coords, cents, 0, 0, 1, 0, 0, undefined, 72, 1, 1).noteOn();
    });

    const sent = MockWebSocket.instances[0].sent.filter((msg) => msg.address === "/s_new");
    expect(sent).toHaveLength(0);
    expect(poolNoteOn).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it("accepts SuperCollider note onsets at the inclusive 20 Hz and 16000 Hz boundaries", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-frequency-boundaries",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );
    await Promise.resolve();

    const centsForFrequency = (frequency) => 1200 * Math.log2(frequency / 261.6255653);
    const low = synth.makeHex(
      { x: 0, y: 0 },
      centsForFrequency(20),
      0,
      0,
      1,
      0,
      0,
      undefined,
      72,
      1,
      1,
    );
    const high = synth.makeHex(
      { x: 1, y: 0 },
      centsForFrequency(16000),
      0,
      0,
      1,
      0,
      0,
      undefined,
      72,
      1,
      1,
    );
    low.noteOn();
    high.noteOn();

    const sent = MockWebSocket.instances[0].sent.filter((msg) => msg.address === "/s_new");
    expect(sent).toHaveLength(8);
    const frequencies = sent.map(
      (message) =>
        message.args.find((arg, index, args) => args[index - 1]?.value === "freq")?.value,
    );
    expect(frequencies.slice(0, 4)).toEqual(
      expect.arrayContaining(Array.from({ length: 4 }, () => expect.closeTo(20, 5))),
    );
    expect(frequencies.slice(4)).toEqual(
      expect.arrayContaining(Array.from({ length: 4 }, () => expect.closeTo(16000, 5))),
    );
  });

  it("follows an active voice's retunes and bends to the edge of the SuperCollider range", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-frequency-update-range",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );
    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    const ws = MockWebSocket.instances[0];
    const updates = name => ws.sent.filter(message => message.address === "/n_set" && message.args[1]?.value === name)
      .map(message => message.args[2].value);

    // A glide above 16 kHz holds at 16 kHz and comes back from there.
    ws.sent.length = 0;
    hex.retune(1200 * Math.log2(20000 / 261.6255653));
    hex.retune(0);
    expect(updates("freq")).toEqual([16000, 16000, 16000, 16000,
      expect.closeTo(261.6255653, 4), expect.closeTo(261.6255653, 4), expect.closeTo(261.6255653, 4), expect.closeTo(261.6255653, 4)]);

    // Bend reaches ±96 semitones (2^8) and stops there.
    ws.sent.length = 0;
    hex.pitchbend(2 ** 8);
    hex.pitchbend(1000);
    hex.pitchbend(2 ** -9);
    expect(new Set(updates("bend"))).toEqual(new Set([2 ** 8, 2 ** -8]));
    expect(updates("bend")).toHaveLength(12);
  });

  it("applies live layer volume changes to active note nodes and node 1 default state", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-live-volume",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    synth.setLayerVolume(0, 0.75);

    const ws = MockWebSocket.instances[0];
    const sNew = ws.sent.filter((msg) => msg.address === "/s_new" && msg.port === 57101);
    expect(sNew).toHaveLength(1);
    const activeNodeId = sNew[0].args[1].value;

    const volSets = ws.sent.filter((msg) => {
      return msg.address === "/n_set" && msg.port === 57101 && msg.args[1]?.value === "vol";
    });

    expect(volSets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          args: [
            { type: "i", value: activeNodeId },
            { type: "s", value: "vol" },
            { type: "f", value: 1.125 }, // 2 × 0.75²
          ],
        }),
        expect.objectContaining({
          args: [
            { type: "i", value: 1 },
            { type: "s", value: "vol" },
            { type: "f", value: 1.125 }, // 2 × 0.75²
          ],
        }),
      ]),
    );
  });

  it("routes per-note CC74 to expressionY rather than pressure", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-cc74",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    hex.cc74(64);

    const ws = MockWebSocket.instances[0];
    const modSets = ws.sent.filter((msg) => {
      return msg.address === "/n_set" && msg.args[1]?.value === "expressionY";
    });
    const filterSets = ws.sent.filter((msg) => {
      return (
        msg.address === "/n_set" && msg.args[1]?.value === "pressure" && msg.args[0]?.value !== 1
      );
    });

    expect(modSets.length).toBeGreaterThan(0);
    expect(filterSets).toHaveLength(0);
  });

  it("carries CC74 timbre forward into later note onsets", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-cc74-onset-state",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    first.noteOn();
    first.cc74(100);

    const second = synth.makeHex({ x: 1, y: 0 }, 100, 1, 0, 1, 100, 100, undefined, 72, 1, 1);
    second.noteOn();

    const ws = MockWebSocket.instances.at(-1);
    const sNews = ws.sent.filter((msg) => msg.address === "/s_new");
    expect(sNews.length).toBeGreaterThanOrEqual(8);
    const lastLayerStart = sNews.at(-1);
    const modIndex = lastLayerStart.args.findIndex((arg) => arg?.value === "expressionY");
    expect(modIndex).toBeGreaterThan(-1);
    expect(lastLayerStart.args[modIndex + 1]?.value).toBeCloseTo(100 / 127, 6);
  });

  it("broadcasts one group update per layer for each synth-level Mod Wheel event", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-modwheel-broadcast",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const first = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    first.noteOn();

    // Per-note timbre may share the same numeric value, but it must not
    // suppress the first genuinely global Mod Wheel broadcast.
    first.cc74(96);
    synth.applyZoneModwheel(96);

    const ws = MockWebSocket.instances.at(-1);
    const groupModSets = () =>
      ws.sent.filter(
        (msg) =>
          msg.address === "/n_set" && msg.args[0]?.value === 1 && msg.args[1]?.value === "expressionY",
      );

    expect(groupModSets()).toHaveLength(5);

    synth.applyZoneModwheel(96);
    expect(groupModSets()).toHaveLength(10);
  });

  it("applies stored timbre when cue playback reuses a sustaining note", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-cue-legato-timbre",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const runtime = makeSnapshotRuntime(synth);
    runtime._snapshotHexes = playSnapshot(
      runtime,
      [{ midicents: 69, attackVelocity: 100, releaseVelocity: 30, timbre: 20 }],
      { legato: true },
    );
    runtime._snapshotHexes = playSnapshot(
      runtime,
      [{ midicents: 69, attackVelocity: 100, releaseVelocity: 30, timbre: 100 }],
      { legato: true },
    );

    const ws = MockWebSocket.instances.at(-1);
    const modSets = ws.sent.filter(
      (msg) => msg.address === "/n_set" && msg.args[1]?.value === "expressionY",
    );
    expect(modSets.length).toBeGreaterThan(0);
    expect(modSets.at(-1)?.args[2]?.value).toBeCloseTo(100 / 127, 6);
  });

  it("uses a pre-note-on retune for the /s_new onset frequency", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-onset-retune",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.retune(1200, true);
    hex.noteOn();

    const sent = MockWebSocket.instances[0].sent.filter((msg) => msg.address === "/s_new");
    expect(sent).toHaveLength(4);
    const onsetFreq = sent[0].args.find((arg, i, arr) => arr[i - 1]?.value === "freq")?.value;
    expect(onsetFreq).toBeCloseTo(523.2511306, 3);
  });

  it("sends sequencer PITCH directly to every active OSC voice node", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-sequencer-pitch",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );
    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    const ws = MockWebSocket.instances.at(-1);
    ws.sent.length = 0;

    hex.sequenceRetune(1200);

    const updates = ws.sent.filter(
      (message) => message.address === "/n_set" && message.args[1]?.value === "freq",
    );
    expect(updates).toHaveLength(4);
    updates.forEach((message) => {
      expect(message.args[2]?.value).toBeCloseTo(523.2511306, 3);
    });
  });

  it("sends the same live sequencer offset to both notes of an OSC octave", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-sequencer-octave",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );
    await Promise.resolve();

    const upper = synth.makeHex({ x: 0, y: 0 }, 1901.955, 19, 0, 12, 1800, 2000, 88, 72, 0, 1);
    const lower = synth.makeHex({ x: 1, y: 0 }, 701.955, 7, 0, 12, 600, 800, 76, 72, 0, 1);
    upper.noteOn();
    lower.noteOn();
    const ws = MockWebSocket.instances.at(-1);
    ws.sent.length = 0;

    upper.sequenceRetune(2048.955);
    lower.sequenceRetune(848.955);

    const frequencies = ws.sent
      .filter((message) => message.address === "/n_set" && message.args[1]?.value === "freq")
      .map((message) => message.args[2]?.value);
    expect(frequencies).toHaveLength(8);
    for (let layer = 0; layer < 4; layer++) {
      expect(frequencies[layer] / frequencies[layer + 4]).toBeCloseTo(2, 12);
    }
  });

  it("forceFree sends /n_free for all active layer nodes", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-force-free",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    hex.forceFree();

    const frees = MockWebSocket.instances[0].sent.filter((msg) => msg.address === "/n_free");
    expect(frees).toHaveLength(4);
    expect(frees.map((msg) => msg.port)).toEqual([57101, 57102, 57103, 57104]);
  });

  it("allSoundOff also sends /g_freeAll to the target group on every OSC layer", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-panic-group-free",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      7,
    );

    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    synth.allSoundOff();

    const groupFrees = MockWebSocket.instances[0].sent.filter(
      (msg) => msg.address === "/g_freeAll",
    );
    expect(groupFrees).toHaveLength(5);
    expect(groupFrees.map((msg) => msg.port)).toEqual([57101, 57102, 57103, 57104, 57105]);
    expect(groupFrees.map((msg) => msg.args[0]?.value)).toEqual([7, 7, 7, 7, 7]);
  });

  it("still releases nodes when the voice-pool coord lookup misses", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-noteoff-fallback",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, 568, 72, 1, 1);
    hex.noteOn();

    const poolNoteOff = vi.spyOn(hex._pool, "noteOff").mockReturnValueOnce(null);
    hex.noteOff(18);

    const releases = MockWebSocket.instances[0].sent.filter((msg) => {
      return (
        msg.address === "/n_set" &&
        msg.args[1]?.value === "off_vel" &&
        msg.args[3]?.value === "gate"
      );
    });

    expect(poolNoteOff).toHaveBeenCalledTimes(1);
    expect(releases).toHaveLength(4);
    expect(releases.map((msg) => msg.port)).toEqual([57101, 57102, 57103, 57104]);
  });

  it("applies live quick release settings to active nodes and future note-ons", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-quick-release",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    await Promise.resolve();

    const firstHex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    firstHex.noteOn();
    synth.setReleaseEnvelope(0.75);
    synth.setReleaseTime(0.08);

    const ws = MockWebSocket.instances[0];
    const releaseEnvelopeSets = ws.sent.filter(
      (msg) => msg.address === "/n_set" && msg.args[1]?.value === "quick_release",
    );
    const releaseTimeSets = ws.sent.filter(
      (msg) => msg.address === "/n_set" && msg.args[1]?.value === "quick_release_time",
    );

    expect(releaseEnvelopeSets.length).toBeGreaterThan(0);
    expect(releaseTimeSets.length).toBeGreaterThan(0);
    expect([...releaseEnvelopeSets, ...releaseTimeSets].some(msg => msg.port === 57104)).toBe(false);

    synth.setReleaseTime(8);

    const secondHex = synth.makeHex({ x: 1, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    secondHex.noteOn();

    const attacks = ws.sent.filter((msg) => msg.address === "/s_new");
    const saw = attacks.at(-1);
    expect(saw.args[saw.args.findIndex(arg => arg.value === "quick_release") + 1].value).toBe(0);
    expect(saw.args[saw.args.findIndex(arg => arg.value === "quick_release_time") + 1].value).toBe(0.1);
    const latestSNew = attacks.filter(msg => msg.port === 57101).at(-1);
    const releaseEnvelopeArgIndex = latestSNew.args.findIndex((arg) => arg.value === "quick_release");
    const releaseTimeArgIndex = latestSNew.args.findIndex(
      (arg) => arg.value === "quick_release_time",
    );

    expect(latestSNew.args[releaseEnvelopeArgIndex + 1].value).toBeCloseTo(0.75, 5);
    expect(latestSNew.args[releaseTimeArgIndex + 1].value).toBeCloseTo(4, 5);
  });

  it("ignores legacy sustain and applies retrigger only to Buzz and Formant", async () => {
    const synth = await create_osc_synth(
      "ws://test-osc-buzz-formant-modes",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
      { sustainBuzzFormant: true, retriggerBuzzFormant: false },
    );
    await Promise.resolve();

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();

    const ws = MockWebSocket.instances[0];
    const noteOns = ws.sent.filter((message) => message.address === "/s_new");
    const valueAfter = (message, parameter) => {
      const index = message.args.findIndex((argument) => argument.value === parameter);
      return index < 0 ? undefined : message.args[index + 1]?.value;
    };

    expect(valueAfter(noteOns[0], "sustain_mode")).toBeUndefined();
    expect(valueAfter(noteOns[1], "sustain_mode")).toBeUndefined();
    expect(valueAfter(noteOns[2], "sustain_mode")).toBeUndefined();
    expect(valueAfter(noteOns[3], "sustain_mode")).toBeUndefined();
    expect(valueAfter(noteOns[1], "retrigger_mode")).toBe(0);
    expect(valueAfter(noteOns[2], "retrigger_mode")).toBe(0);

    synth.setRetriggerBuzzFormant(true);

    const modeUpdates = ws.sent.filter(
      (message) =>
        message.address === "/n_set" &&
        (message.args[1]?.value === "sustain_mode" || message.args[1]?.value === "retrigger_mode"),
    );
    expect(modeUpdates.map((message) => message.port)).toEqual([57102, 57103]);
    expect(modeUpdates.map((message) => message.args[2].value)).toEqual([1, 1]);
    synth.setRetriggerBuzzFormant(false);
    expect(ws.sent.filter(message => message.address === "/s_new")).toEqual(noteOns);
  });

  it("orders an immediate release after a future activation attack", async () => {
    const synth = await create_osc_synth("ws://future-release", ["tone"], [0.5]);
    await Promise.resolve();
    const ws = MockWebSocket.instances[0];
    ws.sent = [];
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1,
      { deferNoteOn: true });
    hex.noteOn(performance.now() + 100);
    hex.noteOff(0);
    await Promise.resolve();
    const attack = ws.sent.find(p => p.messages?.[0].address === "/s_new");
    const release = ws.sent.find(p => p.messages?.[0].address === "/n_set");
    expect(release.timetagUnixMs).toBeGreaterThan(attack.timetagUnixMs);
    synth.shutdown();
  });

  it("keeps a release a scsynth block after its scheduled attack, whatever its timestamp", async () => {
    const synth = await create_osc_synth("ws://release-guard", ["tone"], [0.5]);
    await Promise.resolve();
    const ws = MockWebSocket.instances[0];
    const at = performance.now() + 100;
    for (const releaseAt of [undefined, at - 50, at, at + 1, at + 10]) {
      ws.sent = [];
      const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1,
        { deferNoteOn: true });
      hex.noteOn(at);
      const node = hex._nodeIds[0];
      hex._socket.send("/n_set", [{ type: "i", value: node }, { type: "s", value: "gate" },
        { type: "i", value: 0 }], 57101, releaseAt);
      await Promise.resolve();
      const attack = ws.sent.find(p => p.messages?.some(m => m.address === "/s_new"));
      const release = ws.sent.find(p => p.messages?.some(m => m.address === "/n_set" &&
        m.args[0].value === node));
      expect(release.timetagUnixMs - attack.timetagUnixMs).toBeCloseTo(Math.max(2, (releaseAt ?? 0) - at), 6);
      expect(ws.sent.indexOf(attack)).toBeLessThan(ws.sent.indexOf(release));
      hex.noteOff(0);
    }
    synth.shutdown();
  });

  it("sends bundles in time order so late ones reach scsynth in order", async () => {
    const synth = await create_osc_synth("ws://bundle-order", ["tone"], [0.5]);
    await Promise.resolve();
    const ws = MockWebSocket.instances[0];
    ws.sent = [];
    const at = performance.now() - 20;
    for (const time of [at + 10, at, at + 5]) {
      synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1,
        { deferNoteOn: true }).noteOn(time);
    }
    await Promise.resolve();
    const times = ws.sent.filter(p => p.messages).map(p => p.timetagUnixMs);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    synth.shutdown();
  });

  it("compacts completed offline notes and retains held attacks beyond 64 packets", async () => {
    DelayedWebSocket.instances = [];
    vi.stubGlobal("WebSocket", DelayedWebSocket);
    const synth = await create_osc_synth("ws://offline-overflow", ["tone"], [0.5]);
    const make = x => synth.makeHex({ x, y: 0 }, x * 10, 0, 0, 1, 0, 0, undefined, 72, 1, 1,
      { deferNoteOn: true });
    for (let i = 0; i < 100; i++) {
      const hex = make(i);
      hex.noteOn();
      hex.noteOff(0);
    }
    const held = Array.from({ length: 80 }, (_, i) => make(i));
    held.forEach(hex => hex.noteOn());
    const ws = DelayedWebSocket.instances[0];
    ws.open();
    expect(ws.sent.filter(p => p.address === "/s_new")).toHaveLength(80);
    held.forEach(hex => hex.noteOff(0));
    const releases = ws.sent.filter(p => p.address === "/n_set" &&
      p.args.some((arg, i) => arg.value === "gate" && p.args[i + 1]?.value === 0));
    expect(releases).toHaveLength(80);
    synth.shutdown();
  });

  it("retains releases for already transmitted voices across a disconnect", async () => {
    vi.useFakeTimers();
    DelayedWebSocket.instances = [];
    vi.stubGlobal("WebSocket", DelayedWebSocket);
    const synth = await create_osc_synth("ws://offline-release", ["tone"], [0.5]);
    try {
      DelayedWebSocket.instances[0].open();
      const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1,
        { deferNoteOn: true });
      hex.noteOn();
      DelayedWebSocket.instances[0].onclose();
      hex.noteOff(0);
      await vi.advanceTimersByTimeAsync(2000);
      const reconnected = DelayedWebSocket.instances[1];
      reconnected.open();
      expect(reconnected.sent.some(p => p.address === "/n_set" &&
        p.args.some((arg, i) => arg.value === "gate" && p.args[i + 1]?.value === 0))).toBe(true);
    } finally {
      synth.shutdown();
      vi.useRealTimers();
    }
  });

  it("shutdown gates held voices without cutting existing release tails", async () => {
    const synth = await create_osc_synth("ws://graceful-shutdown", ["tone"], [0.5]);
    await Promise.resolve();
    const ws = MockWebSocket.instances[0];
    const make = x => synth.makeHex({ x, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1,
      { deferNoteOn: true });
    const tail = make(0);
    tail.noteOn();
    tail.noteOff(0);
    const held = make(1);
    held.noteOn(performance.now() + 100);
    synth.shutdown();
    const messages = ws.sent.flatMap(p => p.messages ?? [p]);
    expect(messages.filter(p => p.address === "/s_new")).toHaveLength(2);
    expect(messages.filter(p => p.address === "/n_set" &&
      p.args.some((arg, i) => arg.value === "gate" && p.args[i + 1]?.value === 0))).toHaveLength(2);
    expect(messages.some(p => ["/n_free", "/g_freeAll"].includes(p.address))).toBe(false);
    const attack = ws.sent.find(p => p.messages?.[0].address === "/s_new");
    const release = ws.sent.find(p => p.messages?.[0].address === "/n_set");
    expect(release.timetagUnixMs).toBeGreaterThan(attack.timetagUnixMs);
    expect(ws.close).toHaveBeenCalledTimes(1);
    const count = ws.sent.length;
    synth.shutdown();
    held.noteOff(0);
    await Promise.resolve();
    expect(ws.sent).toHaveLength(count);
  });

  it("releaseAll preserves envelopes and leaves the output usable", async () => {
    const synth = await create_osc_synth("ws://graceful-release", ["tone"], [0.5]);
    await Promise.resolve();
    const ws = MockWebSocket.instances[0];
    synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1).noteOn();
    synth.releaseAll();
    await Promise.resolve();
    expect(ws.sent.flatMap(p => p.messages ?? [p]).some(p => p.address === "/g_freeAll")).toBe(false);
    expect(ws.sent.flatMap(p => p.messages ?? [p]).some(p => p.address === "/n_set" &&
      p.args.some((arg, i) => arg.value === "gate" && p.args[i + 1]?.value === 0))).toBe(true);
    expect(ws.close).not.toHaveBeenCalled();
    synth.shutdown();
  });

  it("shutting down one owner does not silence another owner on the shared socket", async () => {
    const first = await create_osc_synth("ws://shared-release", ["tone"], [0.5]);
    const second = await create_osc_synth("ws://shared-release", ["tone"], [0.5]);
    const ws = MockWebSocket.instances[0];
    const make = synth => synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1,
      { deferNoteOn: true });
    make(first).noteOn();
    make(second).noteOn(performance.now() + 100);
    first.shutdown();
    const messages = ws.sent.flatMap(p => p.messages ?? [p]);
    const attacks = messages.filter(p => p.address === "/s_new");
    const releases = messages.filter(p => p.address === "/n_set" &&
      p.args.some((arg, i) => arg.value === "gate" && p.args[i + 1]?.value === 0));
    expect(attacks).toHaveLength(2);
    expect(releases).toHaveLength(1);
    expect(releases[0].args[0].value).toBe(attacks[0].args[1].value);
    expect(messages.some(p => p.address === "/g_freeAll")).toBe(false);
    expect(ws.close).not.toHaveBeenCalled();
    second.shutdown();
    expect(ws.close).toHaveBeenCalledTimes(1);
  });

  it("shutdown clears queued OSC messages and closes the socket so disabled OSC cannot leak on reopen", async () => {
    DelayedWebSocket.instances = [];
    vi.stubGlobal("WebSocket", DelayedWebSocket);

    const synth = await create_osc_synth(
      "ws://test-osc-shutdown",
      ["pluck", "string", "formant", "tone"],
      [0.5, 0.5, 0.5, 0.5],
      0,
      0.1,
      false,
      261.6255653,
      0,
      [0],
      1,
    );

    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn();
    const ws = DelayedWebSocket.instances[0];
    expect(ws.sent).toHaveLength(0);

    synth.shutdown();
    ws.open();

    expect(ws.sent).toHaveLength(0);
    expect(ws.close).toHaveBeenCalledTimes(1);
  });
});
