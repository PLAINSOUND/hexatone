// Render-timing watch and induced stalls in the output tap, and their report.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOutputOnsetMonitor } from "./output-onset.js";
import { audioRuntimeReport, induceRenderStall, recordRenderTiming,
  setLatencyMeasurementEnabled, setOutputOnsetMonitor } from "./runtime-diagnostics.js";

describe("output tap render timing", () => {
  let processor;
  let frame;
  let wall;
  const quantum = 128;
  const render = () => {
    vi.stubGlobal("currentFrame", frame);
    processor.process([[new Float32Array(quantum)]], [[new Float32Array(quantum)]]);
    frame += quantum;
  };
  const posted = type => processor.port.postMessage.mock.calls.map(([data]) => data).filter(data => data.type === type);
  beforeEach(async () => {
    frame = 0;
    wall = 1_000_000;
    vi.stubGlobal("sampleRate", 48000);
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    vi.stubGlobal("AudioWorkletProcessor", class { port = { postMessage: vi.fn() }; });
    vi.stubGlobal("registerProcessor", (_name, Processor) => { processor = new Processor(); });
    vi.resetModules();
    await import("./output-onset-processor.js");
    processor.port.onmessage({ data: { watchRender: true } });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  // Device buffers of four quanta: rendered back to back, then a gap.
  const steadyBuffers = count => {
    for (let b = 0; b < count; b++) {
      for (let q = 0; q < 4; q++) render();
      wall += 4 * quantum * 1000 / 48000;
    }
  };

  it("summarises buffer timing each second without reporting a stall", () => {
    steadyBuffers(120);
    const [summary] = posted("render-timing");
    expect(summary).toMatchObject({ quantumFrames: 128, sampleRate: 48000, maxBurstQuanta: 4, stalls: 0, skippedFrames: 0 });
    expect(summary.maxCallbackGapMs).toBeCloseTo(10.67, 1);
    expect(summary.maxLagAboveBaselineMs).toBeLessThan(15);
    expect(posted("render-stall")).toEqual([]);
  });

  it("reports a stall once when the render thread falls behind real time", () => {
    steadyBuffers(10);
    wall += 185; // render thread blocked
    steadyBuffers(10);
    const stalls = posted("render-stall");
    expect(stalls).toHaveLength(1);
    expect(stalls[0].excessMs).toBeGreaterThanOrEqual(185);
  });

  it("blocks the render thread once for an induced stall and reports it", () => {
    const now = Date.now;
    Date.now.mockImplementation(() => (wall += 1));
    processor.port.onmessage({ data: { induceStallMs: 50 } });
    render();
    render();
    const [induced] = posted("render-stall-induced");
    expect(induced).toMatchObject({ requestedMs: 50 });
    expect(induced.blockedMs).toBeGreaterThanOrEqual(50);
    expect(posted("render-stall-induced")).toHaveLength(1);
    expect(now).toBe(Date.now);
  });

  it("caps induced stalls at one second", () => {
    Date.now.mockImplementation(() => (wall += 10));
    processor.port.onmessage({ data: { induceStallMs: 60000 } });
    render();
    expect(posted("render-stall-induced")[0].requestedMs).toBe(1000);
  });
});

describe("render timing across contexts", () => {
  afterEach(() => {
    setOutputOnsetMonitor(null);
    setLatencyMeasurementEnabled(false);
    vi.unstubAllGlobals();
  });
  function setup() {
    const nodes = [];
    vi.stubGlobal("AudioWorkletNode", class {
      port = { postMessage: vi.fn(), close: vi.fn() };
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() { nodes.push(this); }
    });
    const context = () => ({ currentTime: 1, sampleRate: 48000, state: "running",
      destination: {}, audioWorklet: { addModule: vi.fn(async () => {}) } });
    const shared = context();
    const sonic = context();
    const engines = ["supersonic", "dsf", "fluidsynth"].map(backend => {
      const source = { context: backend === "supersonic" ? sonic : shared, connect: vi.fn(), disconnect: vi.fn() };
      return { audioBackend: backend, getDiagnosticOutput: () => source };
    });
    const renderEvents = [];
    const monitor = createOutputOnsetMonitor(() => ({ childSynths: () => engines }), vi.fn(),
      detail => { renderEvents.push(detail); recordRenderTiming(detail); });
    return { nodes, engines, monitor, renderEvents, shared, sonic };
  }

  it("watches each context with exactly one tap and records its timing", async () => {
    setLatencyMeasurementEnabled(true);
    const { nodes, monitor, renderEvents, engines } = setup();
    setOutputOnsetMonitor(monitor);
    monitor.refresh();
    await vi.waitFor(() => expect(nodes).toHaveLength(3));
    await vi.waitFor(() => expect(renderEvents.filter(e => e.type === "render-watch")).toHaveLength(2));
    const watched = nodes.filter(node => node.port.postMessage.mock.calls.some(([m]) => m.watchRender));
    expect(watched).toHaveLength(2);
    const sharedWatcher = watched.find(node => engines[1].getDiagnosticOutput().connect.mock.calls[0][0] === node
      || engines[2].getDiagnosticOutput().connect.mock.calls[0][0] === node);
    sharedWatcher.port.onmessage({ data: { type: "render-timing", maxCallbackGapMs: 10.7, stalls: 0 } });
    sharedWatcher.port.onmessage({ data: { type: "render-stall", excessMs: 190 } });
    const report = audioRuntimeReport();
    const shared = report.renderTiming.find(entry => entry.watch?.backends.includes("fluidsynth"));
    expect(shared.watch.backends).toEqual(expect.arrayContaining(["dsf", "fluidsynth"]));
    expect(shared.seconds).toHaveLength(1);
    expect(shared.stalls[0]).toMatchObject({ excessMs: 190 });
    expect(report.events.some(event => event.name === "render-stall" && event.excessMs === 190)).toBe(true);
    monitor.close();
  });

  it("induces a stall on the shared engine context, not SuperSonic's", async () => {
    setLatencyMeasurementEnabled(true);
    const { monitor, engines, nodes } = setup();
    setOutputOnsetMonitor(monitor);
    monitor.refresh();
    await vi.waitFor(() => expect(nodes).toHaveLength(3));
    const target = induceRenderStall(200);
    expect(target.backends).toEqual(expect.arrayContaining(["dsf", "fluidsynth"]));
    const sonicNode = engines[0].getDiagnosticOutput().connect.mock.calls[0][0];
    expect(sonicNode.port.postMessage).not.toHaveBeenCalledWith({ induceStallMs: 200 });
    expect(nodes.some(node => node.port.postMessage.mock.calls.some(([m]) => m.induceStallMs === 200))).toBe(true);
    monitor.close();
  });

  it("records nothing and induces nothing while measurement is off", () => {
    recordRenderTiming({ type: "render-stall", contextId: 1, excessMs: 100 });
    expect(induceRenderStall(200)).toBeNull();
    setLatencyMeasurementEnabled(true);
    expect(audioRuntimeReport().renderTiming).toEqual([]);
  });
});

describe("output tap stall from the message handler", () => {
  it("blocks the worklet thread once and reports it as a suspended stall", async () => {
    let processor;
    let wall = 1_000_000;
    vi.stubGlobal("sampleRate", 48000);
    vi.stubGlobal("currentFrame", 4800);
    vi.spyOn(Date, "now").mockImplementation(() => (wall += 1));
    vi.stubGlobal("AudioWorkletProcessor", class { port = { postMessage: vi.fn() }; });
    vi.stubGlobal("registerProcessor", (_name, Processor) => { processor = new Processor(); });
    vi.resetModules();
    await import("./output-onset-processor.js");
    processor.port.onmessage({ data: { blockPortMs: 40 } });
    const [message] = processor.port.postMessage.mock.calls.map(([data]) => data);
    expect(message).toMatchObject({ type: "render-stall-induced", requestedMs: 40, whileSuspended: true, audioTime: 0.1 });
    expect(message.blockedMs).toBeGreaterThanOrEqual(40);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});
