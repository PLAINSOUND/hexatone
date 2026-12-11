import { afterEach, describe, expect, it, vi } from "vitest";
import { registeredAudioContexts, withAudioSuspended } from "../audio-suspension.js";
import { createSuperSonicOutput, disposeSuperSonicOutputs, getPendingSuperSonicDiagnostics, SUPERSONIC_MAX_BUFFER_MEMORY } from "./index.js";

afterEach(() => {
  disposeSuperSonicOutputs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup({ stallSecond = false, initialisation, blocked = false } = {}) {
  const contexts = [];
  const engines = [];
  class Context {
    createGain() {
      return {
        gain: {
          value: 1,
          cancelScheduledValues: vi.fn(),
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    }
    constructor() {
      contexts.push(this);
      this.state = "suspended";
      this.currentTime = 0;
      this.resume = vi.fn(async () => {
        if (!blocked) this.state = "running";
      });
      this.close = vi.fn(async () => {
        this.state = "closed";
      });
    }
    // The device presents output as soon as the context runs.
    getOutputTimestamp() {
      if (this.state === "running") this.currentTime += 0.01;
      return { contextTime: this.currentTime, performanceTime: this.currentTime ? 1 : 0 };
    }
  }
  class Sonic {
    static osc = { encodeBundle: vi.fn(() => new Uint8Array()) };
    constructor({ audioContext, ...options }) {
      engines.push(this);
      this.options = options;
      this.audioContext = audioContext;
      this.node = { connect: vi.fn(), disconnect: vi.fn() };
      this.clock = { now: () => 1 };
      this.init = vi.fn(async () => {});
      if (initialisation) this.init = vi.fn(() => initialisation);
      this.loadSynthDef = vi.fn(async () => {});
      if (stallSecond && engines.length === 2)
        this.loadSynthDef = vi.fn(() => new Promise(() => {}));
      this.sync = vi.fn(async () => {});
      this.send = vi.fn();
      this.sendOSC = vi.fn();
      this.on = vi.fn();
      this.destroy = vi.fn(async () => {});
      this.purge = vi.fn(async () => {});
    }
  }
  vi.stubGlobal("AudioContext", Context);
  return {
    contexts,
    engines,
    Sonic,
    create: () =>
      createSuperSonicOutput(Sonic, "https://test/", [
        undefined,
        undefined,
        undefined,
        0,
        0.1,
        false,
        440,
        0,
        [0],
        1,
        {},
      ]),
  };
}

describe("recoverable SuperSonic engine", () => {
  it("keeps the unused sample-buffer memory small and releases the engine on page unload", async () => {
    const { create, engines } = setup();
    await create();
    expect(engines[0].options.maxBufferMemory).toBe(SUPERSONIC_MAX_BUFFER_MEMORY);
    expect(SUPERSONIC_MAX_BUFFER_MEMORY).toBeLessThanOrEqual(16 * 1024 * 1024);
    // A page kept in the back/forward cache keeps its engine; a real unload releases it.
    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
    expect(engines[0].destroy).not.toHaveBeenCalled();
    window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: false }));
    await vi.waitFor(() => expect(engines[0].destroy).toHaveBeenCalled());
  });
  it("waits for a cold bank commit before creating a context and exposes it during startup", async () => {
    let finishInit;
    const initialisation = new Promise(resolve => { finishInit = resolve; });
    const { contexts, create } = setup({ initialisation });
    let building;
    await withAudioSuspended(async () => {
      building = create();
      await Promise.resolve();
      expect(contexts).toHaveLength(0);
    });
    await vi.waitFor(() => expect(contexts).toHaveLength(1));
    expect(registeredAudioContexts()).toContain(contexts[0]);
    finishInit();
    await building;
    disposeSuperSonicOutputs();
    expect(registeredAudioContexts()).not.toContain(contexts[0]);
  });

  it("leaves native menu gestures alone and wakes only a sleeping context", async () => {
    const { create, contexts } = setup();
    await create();
    const context = contexts[0];
    context.resume.mockClear();
    const menu = document.body.appendChild(document.createElement("select"));
    try {
      document.dispatchEvent(new Event("pointerdown"));
      expect(context.resume).not.toHaveBeenCalled();
      context.state = "suspended";
      for (const type of ["pointerdown", "keydown", "touchend"])
        menu.dispatchEvent(new Event(type, { bubbles: true }));
      expect(context.resume).not.toHaveBeenCalled();
      document.dispatchEvent(new Event("pointerdown"));
      expect(context.resume).toHaveBeenCalledOnce();
    } finally { menu.remove(); }
  });
  it("can rebuild after a failed purge retires the current engine", async () => {
    const { create, engines } = setup();
    const synth = await create();
    engines[0].purge.mockRejectedValueOnce(new Error("Worklet unresponsive"));
    await synth.clearRecoveryEvents();
    await synth.forceAudioRebuild();
    expect(engines).toHaveLength(2);
    expect(synth.getAudioContext().state).toBe("running");
    synth.shutdown({ panic: true });
  });
  it("primes cold output before publishing so the first attack has no startup delay", async () => {
    const { create, engines, contexts } = setup();
    const synth = await create();
    expect(engines[0].options.autoConnect).toBe(false);
    const gate = engines[0].node.connect.mock.calls[0][0];
    expect(gate.gain.value).toBe(0);
    // The gate opens once the device presents output, not after a fixed hold.
    const opened = gate.gain.setValueAtTime.mock.calls.at(-1)[1];
    expect(opened).toBeGreaterThan(0);
    expect(opened).toBeLessThan(0.1);
    expect(gate.gain.linearRampToValueAtTime.mock.calls.at(-1)[0]).toBe(1);
    expect(gate.gain.linearRampToValueAtTime.mock.calls.at(-1)[1]).toBeCloseTo(opened + 0.04);
    contexts[0].currentTime = 0.54;
    const hex = synth.makeHex({ x: 0, y: 0 }, 0, 0, 0, 1, 0, 0, 60, 64, 0, 1);
    hex.noteOn();
    expect(gate.gain.setValueAtTime).toHaveBeenLastCalledWith(1, 0.54);
    expect(gate.gain.linearRampToValueAtTime.mock.calls.at(-1)[1]).toBeCloseTo(0.545);
    synth.shutdown({ panic: true });
  });
  it("cancels a blocked initial context and clears its pending diagnostics", async () => {
    vi.useFakeTimers();
    const { Sonic, contexts, engines } = setup({ blocked: true });
    const controller = new AbortController();
    const work = createSuperSonicOutput(Sonic, "https://test/", [
      undefined, undefined, undefined, 0, 0.1, false, 440, 0, [0], 1,
      { signal: controller.signal },
    ]);
    const rejection = expect(work).rejects.toThrow("superseded");
    await vi.advanceTimersByTimeAsync(100);
    expect(getPendingSuperSonicDiagnostics()[0]).toMatchObject({
      phase: "waiting-for-context", version: "0.105",
      contexts: [{ state: "suspended" }],
    });
    document.dispatchEvent(new Event("touchend"));
    expect(contexts[0].resume).toHaveBeenCalledTimes(2);
    expect(getPendingSuperSonicDiagnostics()[0].gestureReceived).toBe(true);
    controller.abort();
    await vi.advanceTimersByTimeAsync(100);
    await rejection;
    expect(contexts[0].close).toHaveBeenCalledOnce();
    expect(engines[0].init).not.toHaveBeenCalled();
    expect(getPendingSuperSonicDiagnostics()).toEqual([]);
  });
  it("bounds activation after a gesture without timing out passive startup", async () => {
    vi.useFakeTimers();
    const { create, contexts } = setup({ blocked: true });
    const work = create();
    const rejection = expect(work).rejects.toThrow("did not resume (suspended)");
    await vi.advanceTimersByTimeAsync(40000);
    expect(contexts[0].close).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(30100);
    await rejection;
    expect(contexts[0].close).toHaveBeenCalledOnce();
  });
  it("cancels a stalled engine init without waiting for its timeout", async () => {
    const { Sonic, contexts } = setup({ initialisation: new Promise(() => {}) });
    const controller = new AbortController();
    const work = createSuperSonicOutput(Sonic, "https://test/", [
      undefined, undefined, undefined, 0, 0.1, false, 440, 0, [0], 1,
      { signal: controller.signal },
    ]);
    const rejection = expect(work).rejects.toThrow("startup cancelled");
    await vi.waitFor(() => expect(getPendingSuperSonicDiagnostics()[0]?.phase).toBe("initialising-engine"));
    controller.abort();
    await rejection;
    expect(contexts[0].close).toHaveBeenCalledOnce();
  });
  it("closes audio immediately but keeps the engine port alive until a pending purge settles", async () => {
    const { create, contexts, engines } = setup();
    const synth = await create();
    let finish;
    engines[0].purge.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    synth.allSoundOff();
    synth.shutdown({ panic: true });
    expect(contexts[0].close).toHaveBeenCalledOnce();
    expect(engines[0].destroy).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(engines[0].destroy).toHaveBeenCalledOnce());
  });
  it("waits for initial browser activation and wakes the pending context on a tap", async () => {
    const { create, contexts, engines } = setup({ blocked: true });
    const work = create();
    await vi.waitFor(() => expect(engines).toHaveLength(1));
    contexts[0].state = "interrupted";
    expect(engines[0].init).not.toHaveBeenCalled();
    contexts[0].resume.mockImplementation(async () => { contexts[0].state = "running"; });
    document.dispatchEvent(new Event("pointerdown"));
    await work;
    expect(contexts[0].resume).toHaveBeenCalledTimes(2);
    expect(engines[0].init).toHaveBeenCalledOnce();
  });
  it("disposes a pending initialisation and prevents its late publication", async () => {
    let finish;
    const initialisation = new Promise((resolve) => { finish = resolve; });
    const { create, contexts, engines } = setup({ initialisation });
    const work = create();
    const rejection = expect(work).rejects.toThrow("superseded");
    await vi.waitFor(() => expect(engines).toHaveLength(1));
    disposeSuperSonicOutputs();
    finish();
    await rejection;
    expect(contexts[0].close).toHaveBeenCalledOnce();
    expect(engines[0].loadSynthDef).not.toHaveBeenCalled();
  });
  it("awaits old engine teardown before allocating its replacement", async () => {
    const { create, engines } = setup();
    const synth = await create();
    let finish;
    engines[0].destroy.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const rebuilding = synth.forceAudioRebuild();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(engines).toHaveLength(1);
    finish();
    await rebuilding;
    expect(engines).toHaveLength(2);
  });
  it("immediately disposes active outputs before a development reload", async () => {
    const { create, contexts, engines } = setup();
    const synth = await create();
    disposeSuperSonicOutputs();
    await Promise.resolve();
    expect(contexts[0].close).toHaveBeenCalledOnce();
    expect(engines[0].destroy).toHaveBeenCalledOnce();
    await expect(synth.forceAudioRebuild()).rejects.toThrow("shutting down");
  });
  it("closes the new context if constructor allocation fails and reports the actual error", async () => {
    const { contexts } = setup();
    class FailedSonic {
      constructor() { throw new Error("Out of memory"); }
    }
    await expect(createSuperSonicOutput(FailedSonic, "https://test/", []))
      .rejects.toThrow("SuperSonic could not start: Out of memory");
    expect(contexts[0].close).toHaveBeenCalledOnce();
  });
  it("creates and resumes a replacement in the gesture, keeping the synth and transport usable", async () => {
    const { create, contexts, engines } = setup();
    const synth = await create();
    const restoring = synth.forceAudioRebuild();
    expect(contexts).toHaveLength(2);
    expect(contexts[1].resume).toHaveBeenCalledOnce();
    expect(synth.forceAudioRebuild()).toBe(restoring);
    await restoring;
    expect(engines[0].destroy).toHaveBeenCalledOnce();
    expect(contexts[0].close).toHaveBeenCalledOnce();
    expect(engines[1].loadSynthDef).toHaveBeenCalledTimes(4);
    synth.applyZoneModwheel(127);
    expect(engines[1].send).toHaveBeenCalledWith("/n_set", 9100, "expressionY", 1);
    synth.shutdown({ panic: true });
    await vi.waitFor(() => expect(engines[1].destroy).toHaveBeenCalledOnce());
  });
  it("rejects a stalled replacement and permits a retry", async () => {
    vi.useFakeTimers();
    const { create, contexts } = setup({ stallSecond: true });
    const starting = create();
    await vi.advanceTimersByTimeAsync(540);
    const synth = await starting;
    const restoring = synth.forceAudioRebuild();
    const rejection = expect(restoring).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(30001);
    await rejection;
    expect(contexts[1].close).toHaveBeenCalled();
    await synth.forceAudioRebuild();
    synth.shutdown({ panic: true });
  });
});
