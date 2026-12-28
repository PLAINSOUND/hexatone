import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("../sample/prime-shared-audio.js");
  vi.resetModules();
});

const makeContext = () => ({
  state: "running",
  currentTime: 1,
  sampleRate: 48000,
  destination: {},
  createGain: () => ({
    gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
    connect: vi.fn(),
    disconnect: vi.fn(),
  }),
  audioWorklet: { addModule: vi.fn(async () => {}) },
});

async function openEngine() {
  vi.resetModules();
  const shared = { context: makeContext() };
  vi.doMock("../sample/prime-shared-audio.js", () => ({
    primeSharedSampleAudio: () => Promise.resolve(shared.context),
    recoverSharedAudioContext: () => Promise.resolve(shared.context),
    peekSharedAudioContextNow: () => shared.context,
  }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
  const nodes = [];
  class Node {
    constructor() {
      nodes.push(this);
      const listeners = new Set();
      this.emit = data => listeners.forEach(listener => listener({ data }));
      this.port = {
        addEventListener: (_, listener) => listeners.add(listener),
        removeEventListener: (_, listener) => listeners.delete(listener),
        start: vi.fn(),
        close: vi.fn(),
        postMessage: vi.fn(message => {
          if (message.type === "dispose") queueMicrotask(() => this.emit({ type: "processor-disposed" }));
        }),
      };
      queueMicrotask(() => this.emit({ type: "ready" }));
      this.connect = vi.fn();
      this.disconnect = vi.fn();
    }
  }
  vi.stubGlobal("AudioWorkletNode", Node);
  const fluid = await import("./index.js");
  await fluid.getFluidSynthEngine();
  return { fluid, nodes, shared };
}

it("a worklet replaced while FluidSynth plays joins the speakers again", async () => {
  const { fluid, nodes, shared } = await openEngine();
  // The first note opens the output.
  fluid.fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs: 40 });
  expect(fluid.getFluidSynthAudioDiagnostics().outputOpen).toBe(true);
  // Another engine replaced the shared context (after a long idle, say); the
  // next wake-up rebinds FluidSynth, not through recovery.
  shared.context = makeContext();
  expect(await fluid.ensureFluidSynthEngineAwake()).toBe(true);
  expect(nodes).toHaveLength(2);
  expect(fluid.getFluidSynthAudioContext()).toBe(shared.context);
  expect(fluid.getFluidSynthAudioDiagnostics().outputOpen).toBe(true);
});

it("a worklet replaced while muted for recovery or parked stays muted", async () => {
  const { fluid, nodes, shared } = await openEngine();
  fluid.fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs: 40 });
  fluid.muteFluidSynthForRecovery();
  shared.context = makeContext();
  await fluid.ensureFluidSynthEngineAwake();
  expect(nodes).toHaveLength(2);
  // Recovery fades it up itself, once the new worklet renders.
  expect(fluid.getFluidSynthAudioDiagnostics().outputOpen).toBe(false);
});

it("a worklet that stops rendering is reported failed and replaced on the next wake-up", async () => {
  const { fluid, nodes } = await openEngine();
  expect(fluid.getFluidSynthAudioDiagnostics().engine.metrics.engineProcessCount).toBe(0);
  nodes[0].emit({ type: "render-stats", blocks: 64 });
  expect(fluid.getFluidSynthAudioDiagnostics().engine.metrics.engineProcessCount).toBe(64);
  nodes[0].emit({ type: "render-failed", reason: "render", result: -1 });
  expect(fluid.getFluidSynthAudioDiagnostics().processorFailed).toBe(true);
  expect(fluid.isFluidSynthEngineRunning()).toBe(false);
  await fluid.ensureFluidSynthEngineAwake();
  expect(nodes).toHaveLength(2);
  const diagnostics = fluid.getFluidSynthAudioDiagnostics();
  expect(diagnostics.processorFailed).toBe(false);
  // The new worklet's own count starts again from its ready.
  expect(diagnostics.engine.metrics.engineProcessCount).toBe(0);
});

it("a mute or fade-up during a rebuild decides the new worklet's output", async () => {
  for (const [before, during, expected] of [[true, "mute", false], [false, "fade", true]]) {
    const { fluid, nodes, shared } = await openEngine();
    if (before) fluid.fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs: 40 });
    shared.context = makeContext();
    const rebuilding = fluid.ensureFluidSynthEngineAwake();
    // The old worklet is still the engine's while the new one loads.
    await Promise.resolve();
    expect(fluid.getFluidSynthAudioContext()).not.toBe(shared.context);
    if (during === "mute") fluid.muteFluidSynthForRecovery();
    else fluid.fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs: 40 });
    await rebuilding;
    expect(nodes).toHaveLength(2);
    const diagnostics = fluid.getFluidSynthAudioDiagnostics();
    expect(diagnostics.outputWanted).toBe(expected);
    expect(diagnostics.outputOpen).toBe(expected);
  }
});

it("an output wanted at the speakers but shut is reopened without a rebuild", async () => {
  const gates = [];
  vi.doMock("../recovery-gate.js", async () => {
    const actual = await vi.importActual("../recovery-gate.js");
    return { createRecoveryGate: (...args) => {
      const gate = actual.createRecoveryGate(...args);
      gates.push(gate);
      return gate;
    } };
  });
  try {
    const { fluid, nodes } = await openEngine();
    // Not wanted yet (no note): nothing to reopen.
    expect(fluid.reopenFluidSynthOutputIfWanted()).toBe(false);
    fluid.fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs: 40 });
    expect(fluid.reopenFluidSynthOutputIfWanted()).toBe(false);
    // The gate shut behind the engine's back, as the rebuild once left it.
    gates.at(-1).mute();
    expect(fluid.getFluidSynthAudioDiagnostics()).toMatchObject({ outputWanted: true, outputOpen: false });
    expect(fluid.reopenFluidSynthOutputIfWanted()).toBe(true);
    expect(fluid.getFluidSynthAudioDiagnostics().outputOpen).toBe(true);
    expect(nodes).toHaveLength(1);
    // A wake-up repairs it too.
    gates.at(-1).mute();
    await fluid.ensureFluidSynthEngineAwake();
    expect(fluid.getFluidSynthAudioDiagnostics().outputOpen).toBe(true);
  } finally {
    vi.doUnmock("../recovery-gate.js");
  }
});
