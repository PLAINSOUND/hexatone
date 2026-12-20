// Local transport must preserve layer isolation, timing and terminal cleanup.
import { afterEach, describe, it, expect, vi } from "vitest";
import { createLocalOscTransport, stopRetiredSuperSonicOutputs } from "./transport.js";
import { withOutputTransaction } from "../../midi/output-transaction.js";
import { create_osc_synth } from "../osc/index.js";
import { beginTouchTiming, audioRuntimeReport, setLatencyMeasurementEnabled } from "../runtime-diagnostics.js";

afterEach(() => setLatencyMeasurementEnabled(false));

const typed = (...values) => values.map(value => ({ value }));
function setup() {
  let incoming;
  const sonic = { send: vi.fn(), sendOSC: vi.fn(), purge: vi.fn(async () => {}), clock: { now: () => 1000 },
    audioContext: { state: "running", resume: vi.fn(async () => {}) }, on: (_, fn) => { incoming = fn; } };
  const encode = vi.fn(() => new Uint8Array([1]));
  const dispose = vi.fn();
  const transport = createLocalOscTransport(sonic, encode, dispose);
  return { sonic, encode, dispose, transport, incoming: message => incoming(message), ended: id => incoming(["/n_end", id]),
    started: id => incoming(["/n_go", id]) };
}
describe("local OSC transport", () => {
  it("reports itself closed after a failed purge, so readiness checks can see it", async () => {
    const { sonic, transport, dispose } = setup();
    expect(transport.isClosed()).toBe(false);
    sonic.purge.mockImplementation(async () => { throw new Error("worklet gone"); });
    await transport.cancelScheduled();
    expect(transport.isClosed()).toBe(true);
    expect(dispose).toHaveBeenCalled();
  });

  it("keeps all layers on one OSC timetag even if cue dispatch crosses its deadline", () => {
    const { sonic, transport, encode } = setup();
    sonic.audioContext.sampleRate = 48000;
    let now = 100;
    const timer = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      withOutputTransaction(() => {
        for (let layer = 0; layer < 4; layer++) {
          transport.send("/s_new", typed("tone", 100 + layer, 1, 1), 57101 + layer, 120);
          now += 8;
        }
      });
      expect(encode.mock.calls.map(([time]) => time)).toEqual(Array(4).fill(1000.02));
    } finally {
      timer.mockRestore();
      transport.release();
    }
  });
  it.each([["/n_set", "off_vel", 64, "gate", 0], ["/n_set", "gate", -1.05], ["/n_free"]])(
    "orders %s after its node's attack when separate cue batches see the same audio block",
    (address, ...controls) => {
      const { sonic, transport, encode } = setup();
      sonic.audioContext.sampleRate = 48000;
      let now = 100;
      const timer = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        withOutputTransaction(() => transport.send("/s_new", typed("tone", 101, 1, 1), 57101, 120));
        now += 2;
        withOutputTransaction(() => {
          transport.send(address, typed(101, ...controls), 57101, 121);
          transport.send("/s_new", typed("tone", 102, 1, 1), 57101, 121);
        });
        const [attack, release, other] = encode.mock.calls.map(([time]) => time);
        expect(attack).toBe(1000.02);
        expect(release - attack).toBeCloseTo(128 / 48000, 7);
        expect(other).toBe(1000.019);
        transport.send("/n_set", typed(102, "gate", 0), 57101, 160);
        expect(encode.mock.calls.at(-1)[0]).toBe(1000.058);
      } finally {
        timer.mockRestore();
        transport.release();
      }
    },
  );

  it("records synchronous send failures without swallowing or retrying them", () => {
    const { sonic, transport } = setup();
    sonic.send.mockImplementationOnce(() => { throw new Error("OSC message too large to send"); });
    expect(() => transport.send("/s_new", typed("tone", 100, 1, 1), 57104)).toThrow("too large");
    expect(transport.getDiagnostics().dispatch.queueRefusals).toMatchObject({
      sendErrorCount: 1,
      sendErrors: [{ address: "/s_new", message: "OSC message too large to send", scheduled: false }],
    });
    transport.release();
  });
  it("bounds queue refusals, preserves totals and reports them when metrics fail", () => {
    const { transport, incoming } = setup();
    for (let i = 0; i < 30; i++) incoming(["/clockwork/error", "/s_new", "ring full", i]);
    incoming(["/clockwork/error", "/d_recv", "too big", 30]);
    incoming(["/clockwork/error", "/n_set", "no instance", 31]);
    const report = transport.getDiagnostics().dispatch.queueRefusals;
    expect(report.counts).toEqual({ "ring full": 30, "too big": 1, "no instance": 1 });
    expect(report.recent).toHaveLength(24);
    expect(report.recent[0]).toMatchObject({ generation: 8, transient: true });
    expect(report.recent.at(-2)).toMatchObject({ address: "/d_recv", reason: "too big", transient: false });
    report.counts["ring full"] = 0;
    report.recent[0].reason = "changed";
    expect(transport.getDiagnostics().dispatch.queueRefusals.recent[0].reason).toBe("ring full");
    expect(transport.getDiagnostics().dispatch.queueRefusals.counts["ring full"]).toBe(30);
    transport.release();
  });
  it("records no per-attack history unless latency measurement is enabled", () => {
    const { sonic, transport } = setup();
    sonic.getMetrics = () => ({});
    sonic.getRawTree = () => ({ nodeCount: 0, droppedCount: 0, nodes: [] });
    transport.send("/s_new", typed("tone", 100, 1, 1, "freq", 440), 57104);
    const report = transport.getDiagnostics().dispatch;
    expect(report.recentAttacks).toEqual([]);
    expect(report.immediateMessages).toBe(1);
    transport.release();
  });
  it("captures bounded scheduled attacks, lifecycle replies and server failures for audio reports", () => {
    setLatencyMeasurementEnabled(true);
    const { sonic, transport, incoming, started, ended } = setup();
    sonic.getMetrics = () => ({});
    sonic.getRawTree = () => ({ nodeCount: 5, droppedCount: 0, nodes: [] });
    for (let id = 100; id < 130; id++) {
      transport.send("/s_new", typed("tone", id, 1, 1, "freq", 440, "vol", 0.5,
        "pressure", id === 129 ? NaN : 0), 57104, id < 105 ? undefined : performance.now() + 1000);
    }
    started(129);
    ended(129);
    for (let i = 0; i < 15; i++) incoming(["/fail", "/n_set", `Node ${i} not found`]);
    const report = transport.getDiagnostics().dispatch;
    expect(report.scheduledMessages).toBe(25);
    expect(report.immediateMessages).toBe(5);
    expect(report.recentAttacks).toHaveLength(24);
    expect(report.recentAttacks[0].nodeId).toBe(106);
    expect(report.recentAttacks.at(-1)).toMatchObject({ nodeId: 129, synthDef: "hexlab_tone",
      group: 9103, timestamped: true, acknowledgedAtMs: expect.any(Number), endedAtMs: expect.any(Number),
      controls: { freq: 440, vol: 0.5 }, nonFiniteControls: ["pressure"] });
    expect(report.serverFailures).toHaveLength(12);
    expect(report.serverFailures[0]).toMatchObject({ command: "/n_set", details: ["Node 3 not found"] });
    report.recentAttacks[0].controls.vol = 0;
    expect(transport.getDiagnostics().dispatch.recentAttacks[0].controls.vol).toBe(0.5);
    transport.release();
  });
  it("preserves queued silence when warm-output cleanup repeats an in-flight purge", async () => {
    const { sonic, transport } = setup();
    let finish;
    sonic.purge.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    transport.send("/s_new", typed("string", 101, 1, 1), 57101);
    const purge = transport.cancelScheduled();
    transport.send("/n_set", typed(101, "gate", 0), 57101);
    transport.panic();
    transport.send("/s_new", typed("string", 102, 1, 1), 57101);
    expect(transport.cancelScheduled()).toBe(purge);
    expect(sonic.purge).toHaveBeenCalledOnce();
    finish();
    await purge;
    expect(sonic.send).toHaveBeenCalledWith("/g_deepFree", 0);
    expect(sonic.send.mock.calls.filter(call => call[0] === "/s_new")).toHaveLength(1);
    transport.release();
  });
  it("drops interrupted attacks without tracking or replaying them, retaining cleanup", () => {
    const { sonic, transport } = setup();
    sonic.audioContext.state = "interrupted";
    transport.send("/s_new", typed("pluck", 101, 1, 1), 57101);
    sonic.audioContext.state = "running";
    transport.send("/s_new", typed("pluck", 102, 1, 1), 57101);
    expect(transport.hasNode(101)).toBe(false);
    expect(transport.hasNode(102)).toBe(false);
    expect(sonic.send.mock.calls.some(call => call[0] === "/s_new")).toBe(false);
    transport.send("/g_freeAll", typed(1), 57101);
    expect(sonic.send).toHaveBeenLastCalledWith("/g_freeAll", 9100);
    transport.release();
  });
  it("correlates a touch attack with its node-start acknowledgement", () => {
    const { transport, started } = setup();
    setLatencyMeasurementEnabled(true);
    beginTouchTiming({ timeStamp: performance.now() });
    transport.send("/s_new", typed("pluck", 101, 1, 1), 57101);
    started(101);
    expect(audioRuntimeReport().touchLatency.at(-1)).toMatchObject({ backend: "supersonic",
      nodeStartAcknowledgementMs: expect.any(Number) });
    transport.release();
  });
  it("recovers only an ended enabled layer, not pending or healthy layers", async () => {
    const { sonic, transport, ended } = setup();
    const synth = await create_osc_synth(undefined, undefined, undefined, 0, 0.1, false,
      440, 0, [0], 1, { transport });
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, undefined, 72, 1, 1);
    hex.noteOn(performance.now() + 100);
    expect(hex.needsRetainedVoiceRecovery()).toBe(false);
    const oldId = hex._nodeIds[0];
    ended(oldId);
    expect(hex.needsRetainedVoiceRecovery()).toBe(true);
    sonic.sendOSC.mockClear();
    hex.recoverRetainedVoice({}, performance.now() + 200);
    expect(hex._nodeIds[0]).not.toBe(oldId);
    expect(hex.needsRetainedVoiceRecovery()).toBe(false);
    expect(sonic.sendOSC).toHaveBeenCalledOnce();
    ended(oldId);
    expect(hex.needsRetainedVoiceRecovery()).toBe(false);
    synth.shutdown();
  });
  it("clears untracked synths after purge without deleting the layer groups", async () => {
    const { sonic, transport } = setup();
    let resolve;
    sonic.purge.mockImplementation(() => new Promise(done => { resolve = done; }));
    sonic.send.mockClear();
    transport.panic();
    transport.send("/s_new", typed("pluck", 101, 1, 1), 57101);
    expect(sonic.send).not.toHaveBeenCalled();
    resolve();
    await Promise.resolve();
    expect(sonic.send.mock.calls).toEqual([
      ["/clearSched"],
      ["/g_deepFree", 0], ["/s_new", "hexlab_pluck", 101, 1, 9100],
    ]);
    transport.release();
  });
  it("prunes oldest released tails more strongly at higher percentages, never held nodes", () => {
    const { sonic, transport, ended } = setup();
    transport.send("/s_new", typed("tone", 99, 1, 1), 57104);
    for (let id = 100; id < 120; id++) {
      transport.send("/s_new", typed("tone", id, 1, 1), 57104);
      transport.send("/n_set", typed(id, "gate", 0), 57104);
    }
    ended(100);
    sonic.send.mockClear();
    transport.setTailPruning(1);
    expect(sonic.send.mock.calls).toEqual([101, 102, 103].map(id => ["/n_set", id, "gate", -1.05]));
    transport.release();
  });
  it("forgets freed layers so stale releases cannot recreate tail pressure", () => {
    const { sonic, transport } = setup();
    transport.send("/s_new", typed("tone", 100, 1, 1), 57104);
    transport.send("/g_freeAll", typed(1), 57104);
    sonic.send.mockClear();
    transport.send("/n_set", typed(100, "gate", 0), 57104);
    transport.setTailPruning(1);
    expect(sonic.send).not.toHaveBeenCalled();
    transport.release();
  });
  it("lets ordinary shutdown tails finish, rejecting new attacks until disposal", async () => {
    const { sonic, transport, dispose, ended } = setup();
    transport.send("/s_new", typed("tone", 100, 1, 1), 57104);
    sonic.send.mockClear();
    transport.release({ graceful: true });
    await Promise.resolve();
    expect(dispose).not.toHaveBeenCalled();
    expect(sonic.send).toHaveBeenCalledWith("/n_set", 9103, "gate", 0);
    expect(sonic.send.mock.calls.some(call => call[0] === "/g_freeAll")).toBe(false);
    sonic.send.mockClear();
    transport.send("/s_new", typed("tone", 101, 1, 1), 57104);
    expect(sonic.send).not.toHaveBeenCalled();
    ended(100);
    expect(dispose).toHaveBeenCalledOnce();
  });
  it("keeps retiring tails reachable by PANIC", async () => {
    const { transport, dispose } = setup();
    transport.send("/s_new", typed("tone", 100, 1, 1), 57104);
    transport.release({ graceful: true });
    await Promise.resolve();
    stopRetiredSuperSonicOutputs();
    expect(dispose).toHaveBeenCalledOnce();
  });
  it("holds panic cleanup and fresh notes behind the scheduler purge", async () => {
    const { sonic, transport } = setup();
    let resolve;
    sonic.purge.mockImplementation(() => new Promise(done => { resolve = done; }));
    sonic.send.mockClear();
    transport.cancelScheduled();
    transport.send("/g_freeAll", typed(1), 57101);
    transport.send("/s_new", typed("pluck", 101, 1, 1), 57101);
    expect(sonic.send).not.toHaveBeenCalled();
    resolve();
    await Promise.resolve();
    expect(sonic.send.mock.calls).toEqual([
      ["/clearSched"],
      ["/g_freeAll", 9100], ["/s_new", "hexlab_pluck", 101, 1, 9100],
    ]);
  });
  it("namespaces definitions and maps layer broadcasts without touching root", () => {
    const { sonic, transport } = setup();
    transport.send("/s_new", typed("formant", 100, 1, 1, "freq", 440), 57103);
    expect(sonic.send).toHaveBeenLastCalledWith("/s_new", "hexlab_formant", 100, 1, 9102, "freq", 440);
    transport.send("/n_set", typed(1, "mod", 1.5), 57103);
    expect(sonic.send).toHaveBeenLastCalledWith("/n_set", 9102, "mod", 1.5);
  });
  it("schedules on the audio clock and suppresses updates after natural completion", () => {
    const { sonic, transport, encode, ended } = setup();
    transport.send("/s_new", typed("pluck", 100, 1, 1), 57101, performance.now() + 100);
    expect(encode.mock.calls[0][0]).toBeCloseTo(1000.1, 2);
    expect(sonic.sendOSC).toHaveBeenCalledOnce();
    ended(100);
    sonic.send.mockClear();
    transport.send("/n_set", typed(100, "gate", 0), 57101);
    expect(sonic.send).not.toHaveBeenCalled();
    transport.release();
    expect(sonic.send.mock.calls[0]).toEqual(["/clearSched"]);
    sonic.send.mockClear();
    transport.send("/s_new", typed("pluck", 101, 1, 1), 57101);
    expect(sonic.send).not.toHaveBeenCalled();
  });
  it("reuses OSC controls without a WebSocket and panics before transport disposal", async () => {
    const { sonic, transport, dispose } = setup();
    const synth = await create_osc_synth(undefined, undefined, undefined, 0, 0.1, false,
      440, 0, [0], 1, { transport });
    expect(synth.local).toBe(true);
    synth.applyZoneModwheel(127);
    expect(sonic.send).toHaveBeenCalledWith("/n_set", 9100, "expressionY", 1);
    await synth.ensureAwake();
    expect(sonic.audioContext.resume).toHaveBeenCalledOnce();
    synth.shutdown({ panic: true });
    await Promise.resolve();
    expect(dispose).toHaveBeenCalledOnce();
    synth.shutdown();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
