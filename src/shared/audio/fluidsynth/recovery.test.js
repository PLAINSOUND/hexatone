import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("../sample/prime-shared-audio.js");
  vi.resetModules();
});

it.each([
  { supplied: false },
  { supplied: true },
])(
  "replaces a worklet in a running context and restores its bank, preset and volume", async ( { supplied } ) => {
    vi.resetModules();
    const gains = [];
    const context = {
      state: "running",
      currentTime: 1,
      sampleRate: 48000,
      destination: {},
      createGain: () => {
        const gainNode = {
          gain: {
            value: 1,
            cancelScheduledValues: vi.fn(),
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        gains.push(gainNode);
        return gainNode;
      },
      audioWorklet: { addModule: vi.fn(async () => { }) },
    };
    const recover = vi.fn(() => Promise.resolve(context));
    vi.doMock("../sample/prime-shared-audio.js", () => ({
      primeSharedSampleAudio: () => Promise.resolve(context),
      recoverSharedAudioContext: recover,
      peekSharedAudioContextNow: () => context,
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })),
    );
    const nodes = [];
    class Node {
      constructor() {
        nodes.push(this);
        const listeners = new Set();
        const emit = (data) => listeners.forEach((listener) => listener({ data }));
        this.emit = emit;
        this.port = {
          addEventListener: (_, listener) => listeners.add(listener),
          removeEventListener: (_, listener) => listeners.delete(listener),
          start: vi.fn(),
          close: vi.fn(),
          postMessage: vi.fn((message) => {
            if (message.type === "dispose") queueMicrotask(() => emit({ type: "processor-disposed" }));
            if (message.type === "select-cached-soundfont") queueMicrotask(() => emit({
              type: "soundfont-cache-result", requestId: message.requestId, hit: !!this.cacheHit,
              soundfontId: 1, presets: [{ bank: 0, program: 0 }, { bank: 2, program: 7 }],
              selectedPreset: { bank: 2, program: 7 },
            }));
            if (["load-soundfont", "replace-soundfont"].includes(message.type) && this.deferNextLoad) {
              this.deferNextLoad = false;
              queueMicrotask(() => emit({ type: "soundfont-staged", requestId: message.requestId, deferred: true }));
              return;
            }
            if (["load-soundfont", "replace-soundfont"].includes(message.type))
              queueMicrotask(() =>
                emit({
                  type: "soundfont-loaded",
                  soundfontId: nodes.length,
                  presets: [
                    { bank: 0, program: 0 },
                    { bank: 2, program: 7 },
                  ],
                }),
              );
          }),
        };
        queueMicrotask(() => emit({ type: "ready" }));
        this.connect = vi.fn();
        this.disconnect = vi.fn();
      }
    }
    vi.stubGlobal("AudioWorkletNode", Node);
    const {
      getFluidSynthEngine,
      loadFluidSynthSoundFont,
      forceFluidSynthEngineRebuild,
      getFluidSynthAudioDiagnostics,
      panicFluidSynth,
      fadeFluidSynthAfterRecovery,
      stopFluidSynthEngine,
      peekFluidSynthEngine,
    } = await import("./index.js");
    const engine = await getFluidSynthEngine();
    expect(gains[0].gain.value).toBe(0);
    expect(gains[0].connect).not.toHaveBeenCalledWith(context.destination);
    fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs: 40 });
    expect(gains[0].gain.setValueAtTime).toHaveBeenCalledWith(0, 1);
    expect(gains[0].gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 1.04);
    // Panic reaches the retained engine directly, without a currently selected
    // FluidSynth synth in the composite, and drops main-thread pending attacks.
    nodes[0].port.postMessage.mockClear();
    engine.output.sendCommand({ channel: 7, op: "on", a: 60, b: 72 }, performance.now() + 1000, 42);
    panicFluidSynth();
    await Promise.resolve();
    expect(nodes[0].port.postMessage).toHaveBeenCalledWith({ type: "clear-recovery-events" });
    expect(nodes[0].port.postMessage.mock.calls.filter(([message]) => message.type === "midi-batch")
      .flatMap(([message]) => message.events)).toEqual([]);
    const source = { name: "retained.sf2", url: "https://example.com/retained.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
    engine.setReverb(17);
    expect(nodes[0].port.postMessage).toHaveBeenCalledWith({ type: "set-reverb", value: 17 });
    expect(engine.output.reverbSend).toBe(17);
    // A recalled mix is announced even when it repeats the current one.
    const { subscribeFluidSynthEngine } = await import("./index.js");
    const listener = vi.fn();
    const unsubscribe = subscribeFluidSynthEngine(listener);
    engine.setPatchMix({ volume: engine.volume, reverb: 17 });
    expect(listener).toHaveBeenCalledWith(engine, "mix");
    unsubscribe();
    const diagnostics = await import("../runtime-diagnostics.js");
    diagnostics.setLatencyMeasurementEnabled(true);
    await loadFluidSynthSoundFont(source, { preferredPreset: "2:7" });
    expect(diagnostics.audioRuntimeReport().soundfontLoads).toEqual([expect.objectContaining({
      bank: "retained.sf2", outcome: "loaded", bytes: 8, staged: true, prepareOnly: false,
      stagesMs: expect.objectContaining({ read: expect.any(Number), suspendedCommit: expect.any(Number) }) })]);
    diagnostics.setLatencyMeasurementEnabled(false);
    expect(nodes[0].port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "load-soundfont", reverbSend: 17 }), expect.any(Array));
    const waitForSilence = vi.fn();
    const readyToPlay = vi.fn();
    nodes[0].deferNextLoad = true;
    const quietRecall = loadFluidSynthSoundFont(source, {
      preferredPreset: "2:7", retainSoundingVoices: true, onWaitingForSilence: waitForSilence,
    }).then(readyToPlay);
    await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
    expect(waitForSilence).not.toHaveBeenCalled();
    expect(readyToPlay).not.toHaveBeenCalled();
    const [request] = nodes[0].port.postMessage.mock.lastCall;
    expect(request).toMatchObject({ type: "replace-soundfont", waitForSilence: true });
    nodes[0].emit({ type: "soundfont-waiting", requestId: request.requestId });
    expect(waitForSilence).toHaveBeenCalledOnce();
    nodes[0].emit({ type: "soundfont-loaded", requestId: request.requestId, deferredCommit: true,
      soundfontId: 1, presets: [{ bank: 2, program: 7 }] });
    await quietRecall;
    expect(readyToPlay).toHaveBeenCalledOnce();
    nodes[0].cacheHit = true;
    engine.soundfontCache = { keys: [source.url] };
    const beforeCachedLoad = source.arrayBuffer.mock.calls.length;
    await loadFluidSynthSoundFont(source, { preferredPreset: "2:7" });
    expect(source.arrayBuffer).toHaveBeenCalledTimes(beforeCachedLoad);
    nodes[0].cacheHit = false;
    engine.soundfontCache = null;
    const { createFluidSynth } = await import("./synth.js");
    const synth = await createFluidSynth({
      outputMode: { output: engine.output, velocity: 72 },
      tuningContext: { fundamental: 261.6255653 },
    });
    // The wrapper is only available after its startup fade was scheduled.
    expect(gains[0].gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 1.04);
    context.currentTime = 1.04;
    nodes[0].port.postMessage.mockClear();
    synth.makeHex("first", 0, 0, 0, 12, -100, 100, 60, 72, 0, 1).noteOn();
    await Promise.resolve();
    expect(gains[0].gain.setValueAtTime).toHaveBeenLastCalledWith(1, 1.04);
    expect(nodes[0].port.postMessage.mock.calls.filter(([message]) => message.type === "midi-batch")
      .flatMap(([message]) => message.events).some(event => event.command?.op === "on")).toBe(true);
    const held = synth.makeHex("held-sequence", 0, 0, 0, 12, -100, 100, 60, 72, 0, 1,
      { absoluteMidicents: 6000 });
    held.noteOn();
    await Promise.resolve();
    nodes[0].port.postMessage.mockClear();
    engine.selectPreset({ bank: 0, program: 0 });
    engine.selectPreset({ bank: 2, program: 7 });
    await Promise.resolve();
    expect(nodes[0].port.postMessage.mock.calls.some(([message]) => message.type === "midi-batch")).toBe(false);
    const sameSource = source.arrayBuffer.mock.calls.length;
    const resetClock = vi.spyOn(engine.output, "resetClock");
    nodes[0].deferNextLoad = true;
    const staged = loadFluidSynthSoundFont(source, { preferredPreset: "2:7" });
    await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
    expect(engine.pendingSoundfont.source).toBe(source);
    nodes[0].emit({ type: "soundfont-loaded", requestId: engine.pendingSoundfont.requestId,
      deferredCommit: true, soundfontId: 1, presets: [{ bank: 0, program: 0 }, { bank: 2, program: 7 }],
      selectedPreset: { bank: 2, program: 7 } });
    await staged;
    expect(engine.pendingSoundfont).toBeNull();
    expect(resetClock).not.toHaveBeenCalled();
    expect(held.sounding).toBe(true);
    expect(source.arrayBuffer).toHaveBeenCalledTimes(sameSource + 1);
    synth.shutdown({ panic: true });
    engine.setVolume(81);
    engine.setSmoothing({ pressureMs: 120, expressionMs: 60 });
    nodes[0].onprocessorerror();
    expect(getFluidSynthAudioDiagnostics().processorFailed).toBe(true);
    const restoring = forceFluidSynthEngineRebuild(
      supplied ? { sharedContext: context } : {},
    );
    if (supplied) {
      expect(recover).not.toHaveBeenCalled();
    } else {
      expect(recover).toHaveBeenCalledOnce();
    }
    await restoring;
    expect(engine.context).toBe(context);
    expect(nodes).toHaveLength(2);
    expect(nodes[1].port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "load-soundfont", reverbSend: 17 }), expect.any(Array));
    expect(nodes[1].port.postMessage).toHaveBeenCalledWith({
      type: "set-smoothing", pressureMs: 120, expressionMs: 60, minimumMs: 0,
    });
    expect(gains[3].gain.value).toBe(0);
    expect(gains[3].connect).not.toHaveBeenCalledWith(context.destination);
    expect(engine.node).toBe(nodes[1]);
    expect(nodes[0].disconnect).toHaveBeenCalledOnce();
    expect(nodes[0].port.close).toHaveBeenCalledOnce();
    expect(source.arrayBuffer).toHaveBeenCalledTimes(sameSource + 2);
    expect(engine.selectedPreset).toEqual({ bank: 2, program: 7 });
    expect(engine.volume).toBe(81);
    expect(getFluidSynthAudioDiagnostics().processorFailed).toBe(false);
    expect(nodes[1].port.postMessage).toHaveBeenCalledWith({
      type: "select-program",
      soundfontId: 2,
      bank: 2,
      program: 7,
    });
    await expect(forceFluidSynthEngineRebuild({ sharedContext: { ...context } }))
      .rejects.toThrow("FluidSynth recovery received a stale context");
    expect(engine.node).toBe(nodes[1]);
    expect(nodes).toHaveLength(2);
    const stopping = stopFluidSynthEngine({ naturalRelease: true });
    expect(nodes[1].port.postMessage).toHaveBeenCalledWith({ type: "release-for-shutdown" });
    expect(nodes[1].disconnect).not.toHaveBeenCalled();
    expect(peekFluidSynthEngine()).toBe(engine);
    nodes[1].emit({ type: "release-complete" });
    await stopping;
    expect(peekFluidSynthEngine()).toBeNull();
    expect(nodes[1].disconnect).toHaveBeenCalledOnce();
    expect(nodes[1].port.postMessage).toHaveBeenCalledWith({ type: "dispose" });
    expect(localStorage.getItem("fluidsynth_last_soundfont_source")).toBeNull();
    expect(context.state).toBe("running");
    await loadFluidSynthSoundFont(source);
    expect(nodes).toHaveLength(3);
    expect(peekFluidSynthEngine()).not.toBe(engine);
    expect(getFluidSynthAudioDiagnostics().soundfontLoaded).toBe(true);
    const freshNode = nodes[2];
    freshNode.port.postMessage.mockClear();
    // Old graph teardown and stale voice releases cannot target the new bank.
    const freshGains = gains.slice(-2);
    for (const gain of freshGains) gain.gain.setValueAtTime.mockClear();
    synth.shutdown({ panic: true });
    engine.output.sendCommand({ channel: 7, op: "off", a: 60 });
    await Promise.resolve();
    expect(freshNode.port.postMessage).not.toHaveBeenCalled();
    for (const gain of freshGains) expect(gain.gain.setValueAtTime).not.toHaveBeenCalled();
    const joining = await createFluidSynth({
      outputMode: { output: peekFluidSynthEngine().output, velocity: 72 },
      tuningContext: { fundamental: 261.6255653 },
    });
    joining.makeHex("rejoined", 0, 0, 0, 12, -100, 100, 60, 72, 0, 1).noteOn();
    await Promise.resolve();
    expect(freshNode.port.postMessage.mock.calls.filter(([message]) => message.type === "midi-batch")
      .flatMap(([message]) => message.events).some(event => event.command?.op === "on")).toBe(true);

    // Both the checkbox (open first) and a new preset (load directly) must
    // rebuild the old cache in usage order before selecting the requested bank.
    const older = "local:Older.sf2", newer = "local:Newer.sf2";
    const unloaded = peekFluidSynthEngine().soundfontSource;
    const removed = unloaded.url || "local:" + unloaded.name;
    freshNode.emit({ type: "soundfont-cache", keys: [newer, older, removed],
      restartEntries: [[newer, 3], [older, 1], [removed, 2]],
      preparedKeys: [newer], estimatedBytes: 32 });
    // Shut down before the next cache report arrives.
    freshNode.emit({ type: "soundfont-unloaded", soundfontId: peekFluidSynthEngine().soundfontId });
    const storage = await import("./soundfont-storage.js");
    const read = vi.spyOn(storage, "readWorkingSoundfont").mockImplementation(async key =>
      ({ name: key.slice(6), blob: { size: 8, arrayBuffer: async () => new ArrayBuffer(8) } }));
    await stopFluidSynthEngine({ rememberBank: true });
    if (supplied) await getFluidSynthEngine();
    await loadFluidSynthSoundFont({ name: "Next.sf2", arrayBuffer: async () => new ArrayBuffer(8) });
    const loads = nodes[3].port.postMessage.mock.calls.map(([message]) => message)
      .filter(message => message.bytes);
    expect(loads.map(message => [message.cacheKey, message.prepareOnly, message.pinned])).toEqual([
      [older, true, false], [newer, true, true], ["local:Next.sf2", false, false],
    ]);
    expect(peekFluidSynthEngine().soundfontSource.name).toBe("Next.sf2");
    read.mockRestore();
  });

it("can cancel direct engine activation during a cold-start wait before creating a worklet", async () => {
  const { getFluidSynthEngine, peekFluidSynthEngine } = await import("./index.js");
  const controller = new AbortController();
  const waiting = vi.fn();
  const start = getFluidSynthEngine(() => false, { signal: controller.signal, onWaitingForSilence: waiting });
  expect(waiting).toHaveBeenCalledOnce();
  controller.abort();
  await expect(start).rejects.toMatchObject({ name: "AbortError" });
  expect(peekFluidSynthEngine()).toBeNull();
});

it("rebuilds a failed worklet during targeted recovery only once the other engines are silent", async () => {
  vi.resetModules();
  const gain = () => ({ gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() });
  const context = { state: "running", currentTime: 1, sampleRate: 48000, destination: {}, createGain: gain,
    audioWorklet: { addModule: vi.fn(async () => {}) } };
  vi.doMock("../sample/prime-shared-audio.js", () => ({
    primeSharedSampleAudio: () => Promise.resolve(context),
    recoverSharedAudioContext: vi.fn(() => Promise.resolve(context)),
    peekSharedAudioContextNow: () => context,
  }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
  const nodes = [];
  vi.stubGlobal("AudioWorkletNode", class {
    constructor() {
      nodes.push(this);
      const listeners = new Set();
      const emit = data => listeners.forEach(listener => listener({ data }));
      this.port = {
        addEventListener: (_, listener) => listeners.add(listener),
        removeEventListener: (_, listener) => listeners.delete(listener),
        start: vi.fn(), close: vi.fn(),
        postMessage: vi.fn(message => {
          if (message.type === "dispose") queueMicrotask(() => emit({ type: "processor-disposed" }));
        }),
      };
      queueMicrotask(() => emit({ type: "ready" }));
      this.connect = vi.fn();
      this.disconnect = vi.fn();
    }
  });
  const { registerSilenceCheck } = await import("../audio-suspension.js");
  const { getFluidSynthEngine, forceFluidSynthEngineRebuild } = await import("./index.js");
  await getFluidSynthEngine();
  let silent = false;
  const unregister = registerSilenceCheck(() => silent);
  vi.useFakeTimers();
  try {
    const rebuilt = vi.fn();
    const failed = vi.fn();
    const onSilenceWait = vi.fn();
    const rebuilding = forceFluidSynthEngineRebuild({ sharedContext: context, waitForSilence: true, onSilenceWait })
      .then(rebuilt, failed);
    // Playing on for longer than the rebuild's 35 s limit is not a failure.
    await vi.advanceTimersByTimeAsync(60000);
    expect(nodes).toHaveLength(1);
    expect(rebuilt).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(onSilenceWait.mock.calls).toEqual([[true]]);
    silent = true;
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    await rebuilding;
    expect(onSilenceWait.mock.calls).toEqual([[true], [false]]);
    expect(nodes).toHaveLength(2);
    expect(rebuilt).toHaveBeenCalledWith(true);
  } finally { unregister(); vi.useRealTimers(); }
});

it("abandons a targeted rebuild's wait for silence when FluidSynth is turned off", async () => {
  vi.resetModules();
  const gain = () => ({ gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() });
  const context = { state: "running", currentTime: 1, sampleRate: 48000, destination: {}, createGain: gain,
    audioWorklet: { addModule: vi.fn(async () => {}) } };
  vi.doMock("../sample/prime-shared-audio.js", () => ({
    primeSharedSampleAudio: () => Promise.resolve(context),
    recoverSharedAudioContext: vi.fn(() => Promise.resolve(context)),
    peekSharedAudioContextNow: () => context,
  }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
  const nodes = [];
  vi.stubGlobal("AudioWorkletNode", class {
    constructor() {
      nodes.push(this);
      const listeners = new Set();
      const emit = data => listeners.forEach(listener => listener({ data }));
      this.port = {
        addEventListener: (_, listener) => listeners.add(listener),
        removeEventListener: (_, listener) => listeners.delete(listener),
        start: vi.fn(), close: vi.fn(),
        postMessage: vi.fn(message => {
          if (message.type === "dispose") queueMicrotask(() => emit({ type: "processor-disposed" }));
        }),
      };
      queueMicrotask(() => emit({ type: "ready" }));
      this.connect = vi.fn();
      this.disconnect = vi.fn();
    }
  });
  const { registerSilenceCheck } = await import("../audio-suspension.js");
  const { getFluidSynthEngine, forceFluidSynthEngineRebuild, stopFluidSynthEngine } = await import("./index.js");
  await getFluidSynthEngine();
  const unregister = registerSilenceCheck(() => false);
  try {
    const onSilenceWait = vi.fn();
    const rebuilding = forceFluidSynthEngineRebuild({ sharedContext: context, waitForSilence: true, onSilenceWait });
    await new Promise(resolve => setTimeout(resolve, 100));
    await stopFluidSynthEngine();
    await expect(rebuilding).rejects.toMatchObject({ name: "AbortError" });
    expect(onSilenceWait.mock.calls).toEqual([[true], [false]]);
    expect(nodes).toHaveLength(1);
  } finally { unregister(); }
});
