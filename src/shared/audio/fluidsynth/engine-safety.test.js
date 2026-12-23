import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("../sample/prime-shared-audio.js");
  vi.resetModules();
});

// A frozen worklet: it stages loads and answers nothing else, not even "dispose".
async function setup({ fetchImpl } = {}) {
  vi.resetModules();
  const context = {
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
    suspend: vi.fn(async () => { context.state = "suspended"; }),
    resume: vi.fn(async () => { context.state = "running"; }),
  };
  vi.doMock("../sample/prime-shared-audio.js", () => ({
    primeSharedSampleAudio: () => Promise.resolve(context),
    recoverSharedAudioContext: () => Promise.resolve(context),
    peekSharedAudioContextNow: () => context,
  }));
  vi.stubGlobal("fetch", fetchImpl ?? vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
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
          if (["load-soundfont", "replace-soundfont"].includes(message.type))
            queueMicrotask(() => this.emit({ type: "soundfont-staged", requestId: message.requestId, deferred: true }));
        }),
      };
      queueMicrotask(() => this.emit({ type: "ready" }));
      this.connect = vi.fn();
      this.disconnect = vi.fn();
    }
  }
  vi.stubGlobal("AudioWorkletNode", Node);
  return { context, nodes, fluid: await import("./index.js") };
}

it("turning FluidSynth off during a staged bank commit resumes every engine at once", async () => {
  const { context, nodes, fluid } = await setup();
  const { audioSuspendedForWork } = await import("../audio-suspension.js");
  const engine = await fluid.getFluidSynthEngine();
  const source = { name: "large.sf2", url: "https://example.com/large.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
  const load = fluid.loadFluidSynthSoundFont(source, {});
  await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
  const [request] = nodes[0].port.postMessage.mock.lastCall;
  nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
  await vi.waitFor(() => expect(context.state).toBe("suspended"));
  expect(audioSuspendedForWork()).toBe(true);
  await fluid.stopFluidSynthEngine();
  await expect(load).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(audioSuspendedForWork()).toBe(false));
  expect(context.state).toBe("running");
});

it("points new notes at the current bank after the worklet reports a stale patch", async () => {
  const { nodes, fluid } = await setup();
  const engine = await fluid.getFluidSynthEngine();
  engine.soundfontId = 4;
  engine.selectedPreset = { bank: 0, program: 9 };
  engine.output.attackProgram = { soundfontId: 3, bank: 0, program: 2 };
  nodes[0].emit({ type: "attack-rejected", reason: "stale-soundfont", requestedSoundfontId: 3,
    currentSoundfontId: 4, channel: 0, key: 60 });
  expect(engine.output.attackProgram).toEqual({ soundfontId: 4, bank: 0, program: 9 });
  expect(fluid.getFluidSynthAudioDiagnostics().lastRejectedAttack)
    .toMatchObject({ reason: "stale-soundfont", requestedSoundfontId: 3 });
});

it("fetches the WASM again after a failed download instead of repeating the failure", async () => {
  let calls = 0;
  const fetchImpl = vi.fn(async () => {
    calls++;
    if (calls === 1) throw new TypeError("network down");
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  });
  const { fluid } = await setup({ fetchImpl });
  await expect(fluid.getFluidSynthEngine()).rejects.toThrow("network down");
  const engine = await fluid.getFluidSynthEngine();
  expect(engine.node).toBeTruthy();
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it("defers a bank commit while audio cannot be paused, then gives up after five attempts", async () => {
  const { context, nodes, fluid } = await setup();
  const engine = await fluid.getFluidSynthEngine();
  context.suspend = vi.fn(async () => { throw new Error("cannot suspend"); });
  const source = { name: "large.sf2", url: "https://example.com/large.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
  const load = fluid.loadFluidSynthSoundFont(source, {});
  const failure = expect(load).rejects.toThrow("Audio could not be paused for the SoundFont load");
  await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
  const [request] = nodes[0].port.postMessage.mock.lastCall;
  const sent = type => nodes[0].port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
  for (let attempt = 1; attempt <= 5; attempt++) {
    nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
    await vi.waitFor(() => expect(sent("defer-pending-soundfont")).toHaveLength(attempt));
  }
  expect(sent("commit-pending-soundfont")).toEqual([]);
  expect(sent("defer-pending-soundfont").map(message => message.giveUp)).toEqual([false, false, false, false, true]);
  expect(context.state).toBe("running");
  // The worklet answers a give-up with a switch error, which fails the load.
  const last = sent("defer-pending-soundfont").at(-1);
  nodes[0].emit({ type: "soundfont-switch-error", requestId: request.requestId, message: last.reason });
  await failure;
});

it("fails a load that needs room for a new bank when the worklet gives up on the eviction", async () => {
  const { context, nodes, fluid } = await setup();
  const engine = await fluid.getFluidSynthEngine();
  // A resident bank large enough that the new one only fits after eviction.
  nodes[0].emit({ type: "soundfont-cache", supportsBankReservation: true,
    estimatedBytes: 600, budgetBytes: 1000, keys: [], preparedKeys: [], banks: [] });
  expect(engine.soundfontCache?.supportsBankReservation).toBe(true);
  context.suspend = vi.fn(async () => { throw new Error("cannot suspend"); });
  const source = { name: "next.sf2", url: "https://example.com/next.sf2", size: 400,
    arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
  const load = fluid.loadFluidSynthSoundFont(source, {});
  const failure = expect(load).rejects.toThrow("Audio could not be paused for the SoundFont load");
  const sent = type => nodes[0].port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
  await vi.waitFor(() => expect(sent("make-soundfont-room")).toHaveLength(1));
  const { requestId } = sent("make-soundfont-room")[0];
  for (let attempt = 1; attempt <= 5; attempt++) {
    nodes[0].emit({ type: "soundfont-commit-ready", requestId });
    await vi.waitFor(() => expect(sent("defer-pending-soundfont")).toHaveLength(attempt));
  }
  const last = sent("defer-pending-soundfont").at(-1);
  expect(last.giveUp).toBe(true);
  nodes[0].emit({ type: "soundfont-switch-error", requestId, message: last.reason });
  await failure;
  expect(source.arrayBuffer).not.toHaveBeenCalled();
});

it("does not send a bank commit to a worklet turned off while audio was being paused", async () => {
  const { context, nodes, fluid } = await setup();
  const { audioSuspendedForWork } = await import("../audio-suspension.js");
  const engine = await fluid.getFluidSynthEngine();
  let finishSuspend;
  context.suspend = vi.fn(() => new Promise(resolve => {
    finishSuspend = () => { context.state = "suspended"; resolve(); };
  }));
  const source = { name: "large.sf2", url: "https://example.com/large.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
  const load = fluid.loadFluidSynthSoundFont(source, {});
  void load.catch(() => {});
  await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
  const [request] = nodes[0].port.postMessage.mock.lastCall;
  nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
  await vi.waitFor(() => expect(context.suspend).toHaveBeenCalled());
  await fluid.stopFluidSynthEngine();
  finishSuspend();
  // Everything resumes at once, not after the 60-second commit timeout.
  await vi.waitFor(() => expect(audioSuspendedForWork()).toBe(false), { timeout: 500 });
  expect(context.state).toBe("running");
  const sent = nodes[0].port.postMessage.mock.calls.map(([message]) => message.type);
  expect(sent).not.toContain("commit-pending-soundfont");
});

it("runs one FluidSynth rebuild at a time: a second request joins the first", async () => {
  const { context, nodes, fluid } = await setup();
  await fluid.getFluidSynthEngine();
  nodes[0].onprocessorerror(); // The worklet failed: both paths rebuild it.
  // Retry and a keyboard wake arrive together.
  const retry = fluid.forceFluidSynthEngineRebuild({ sharedContext: context });
  const wake = fluid.resumeFluidSynthAfterAudioRestart();
  await expect(retry).resolves.toBe(true);
  await expect(wake).resolves.toBeUndefined();
  expect(nodes).toHaveLength(2); // One replacement worklet, not two.
  expect(fluid.peekFluidSynthEngine().node).toBe(nodes[1]);
});

it("holds a bank switch until every other engine is silent, without pausing audio", async () => {
  const { context, nodes, fluid } = await setup();
  const { registerSilenceCheck } = await import("../audio-suspension.js");
  let silent = false;
  const unregister = registerSilenceCheck(() => silent);
  try {
    const engine = await fluid.getFluidSynthEngine();
    const source = { name: "next.sf2", url: "https://example.com/next.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
    const load = fluid.loadFluidSynthSoundFont(source, {});
    void load.catch(() => {});
    await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
    const [request] = nodes[0].port.postMessage.mock.lastCall;
    const sent = type => nodes[0].port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
    nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
    nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
    expect(sent("defer-pending-soundfont")).toEqual([
      expect.objectContaining({ retryAfterMs: 50, giveUp: false, waiting: true }),
      expect.objectContaining({ retryAfterMs: 50, giveUp: false, waiting: true })]);
    expect(context.suspend).not.toHaveBeenCalled();
    expect(sent("commit-pending-soundfont")).toEqual([]);
    silent = true;
    nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
    await vi.waitFor(() => expect(sent("commit-pending-soundfont")).toHaveLength(1));
  } finally { unregister(); }
});

it("Load Now commits a staged bank at once, while notes still sound, and only once", async () => {
  const { nodes, fluid } = await setup();
  const { registerSilenceCheck, overrideSilenceWait, silenceWaitOverridden, setAudioSuspensionPolicy } =
    await import("../audio-suspension.js");
  setAudioSuspensionPolicy(false);
  const unregister = registerSilenceCheck(() => false);
  try {
    const engine = await fluid.getFluidSynthEngine();
    const source = { name: "next.sf2", url: "https://example.com/next.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
    const load = fluid.loadFluidSynthSoundFont(source, {});
    await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
    const [request] = nodes[0].port.postMessage.mock.lastCall;
    const sent = type => nodes[0].port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
    // The worklet has not reported its own silence, and other engines sound.
    nodes[0].emit({ type: "soundfont-waiting", requestId: request.requestId });
    overrideSilenceWait();
    await vi.waitFor(() => expect(sent("commit-pending-soundfont")).toEqual([
      expect.objectContaining({ requestId: request.requestId })]));
    // A late ready report does not commit twice.
    nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
    expect(sent("commit-pending-soundfont")).toHaveLength(1);
    // Load Now lasts until the load finishes, then the next load waits again.
    expect(silenceWaitOverridden()).toBe(true);
    nodes[0].emit({ type: "soundfont-loaded", requestId: request.requestId, soundfontId: 1,
      presets: [{ bank: 0, program: 0, name: "Piano" }] });
    await load;
    expect(silenceWaitOverridden()).toBe(false);
  } finally { unregister(); setAudioSuspensionPolicy(null); }
});

it("one Load Now covers a bank staged after it was pressed", async () => {
  const { nodes, fluid } = await setup();
  const { registerSilenceCheck, overrideSilenceWait, setAudioSuspensionPolicy } = await import("../audio-suspension.js");
  setAudioSuspensionPolicy(false);
  const unregister = registerSilenceCheck(() => false); // Playback still sounds.
  try {
    await fluid.getFluidSynthEngine();
    const sent = type => nodes[0].port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
    // Pressed during the first wait, before any bank reached the worklet.
    overrideSilenceWait();
    const source = { name: "next.sf2", url: "https://example.com/next.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
    const load = fluid.loadFluidSynthSoundFont(source, {});
    await vi.waitFor(() => expect(sent("commit-pending-soundfont")).toHaveLength(1));
    const { requestId } = sent("commit-pending-soundfont")[0];
    nodes[0].emit({ type: "soundfont-loaded", requestId, soundfontId: 1, presets: [{ bank: 0, program: 0, name: "Piano" }] });
    await load;
  } finally { unregister(); setAudioSuspensionPolicy(null); }
});

it("one Load Now makes room and then loads the bank while other engines still report sound", async () => {
  const { context, nodes, fluid } = await setup();
  const { registerSilenceCheck, overrideSilenceWait, silenceWaitOverridden, setAudioSuspensionPolicy } =
    await import("../audio-suspension.js");
  setAudioSuspensionPolicy(true); // WebKit: audio pauses for each commit.
  const unregister = registerSilenceCheck(() => false);
  try {
    const engine = await fluid.getFluidSynthEngine();
    // Two banks resident; the third fits only once one is unloaded.
    nodes[0].emit({ type: "soundfont-cache", supportsBankReservation: true,
      estimatedBytes: 600, budgetBytes: 1000, keys: [], preparedKeys: [], banks: [] });
    expect(engine.soundfontCache?.supportsBankReservation).toBe(true);
    const sent = type => nodes[0].port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
    const source = { name: "next.sf2", url: "https://example.com/next.sf2", size: 400,
      arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
    const onWaitingForSilence = vi.fn();
    const load = fluid.loadFluidSynthSoundFont(source, { onWaitingForSilence });
    await vi.waitFor(() => expect(sent("make-soundfont-room")).toHaveLength(1));
    const { requestId } = sent("make-soundfont-room")[0];
    nodes[0].emit({ type: "soundfont-waiting", requestId });
    expect(onWaitingForSilence).toHaveBeenCalled();
    overrideSilenceWait();
    // Room needs the worklet's own silence, which the released notes bring.
    expect(sent("commit-pending-soundfont")).toEqual([]);
    nodes[0].emit({ type: "soundfont-commit-ready", requestId });
    await vi.waitFor(() => expect(sent("commit-pending-soundfont")).toHaveLength(1));
    nodes[0].emit({ type: "soundfont-room-result", requestId, fits: true });
    // The bank load that follows commits without a second press.
    await vi.waitFor(() => expect(sent("commit-pending-soundfont")).toHaveLength(2));
    expect(sent("defer-pending-soundfont")).toEqual([]);
    nodes[0].emit({ type: "soundfont-loaded", requestId, soundfontId: 3, presets: [{ bank: 0, program: 0, name: "Next" }] });
    await load;
    expect(engine.soundfontId).toBe(3);
    expect(context.suspend).toHaveBeenCalledTimes(2);
    expect(silenceWaitOverridden()).toBe(false);
  } finally { unregister(); setAudioSuspensionPolicy(null); }
});

it("reports that notes still sounding blocked the room for a bank", async () => {
  const { nodes, fluid } = await setup();
  const engine = await fluid.getFluidSynthEngine();
  nodes[0].emit({ type: "soundfont-cache", supportsBankReservation: true,
    estimatedBytes: 600, budgetBytes: 1000, keys: [], preparedKeys: [], banks: [] });
  expect(engine.soundfontCache?.supportsBankReservation).toBe(true);
  const sent = type => nodes[0].port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === type);
  const source = { name: "next.sf2", url: "https://example.com/next.sf2", size: 400,
    arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
  const load = fluid.loadFluidSynthSoundFont(source, {});
  const failure = expect(load).rejects.toMatchObject({ blockedBy: "sounding",
    message: "SoundFont memory budget exceeded: notes still sounding." });
  await vi.waitFor(() => expect(sent("make-soundfont-room")).toHaveLength(1));
  const { requestId } = sent("make-soundfont-room")[0];
  nodes[0].emit({ type: "soundfont-room-result", requestId, fits: false, blockedBy: "sounding" });
  await failure;
});

it("Load Now ends the wait for a gap before a load", async () => {
  const { fluid } = await setup();
  const { overrideSilenceWait, endSilenceOverride } = await import("../audio-suspension.js");
  const onReady = vi.fn();
  const wait = fluid.waitForColdBankGap(() => false, undefined, vi.fn(), onReady);
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(onReady).not.toHaveBeenCalled();
  overrideSilenceWait();
  await wait;
  expect(onReady).toHaveBeenCalledOnce();
  endSilenceOverride();
});

it("commits a bank without pausing other audio outside WebKit", async () => {
  const { context, nodes, fluid } = await setup();
  const { setAudioSuspensionPolicy, audioSuspendedForWork } = await import("../audio-suspension.js");
  setAudioSuspensionPolicy(false);
  try {
    const engine = await fluid.getFluidSynthEngine();
    const source = { name: "next.sf2", url: "https://example.com/next.sf2", arrayBuffer: vi.fn(async () => new ArrayBuffer(8)) };
    const load = fluid.loadFluidSynthSoundFont(source, {});
    await vi.waitFor(() => expect(engine.pendingSoundfont).toBeTruthy());
    const [request] = nodes[0].port.postMessage.mock.lastCall;
    nodes[0].emit({ type: "soundfont-commit-ready", requestId: request.requestId });
    await vi.waitFor(() => expect(nodes[0].port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "commit-pending-soundfont", requestId: request.requestId })));
    expect(context.suspend).not.toHaveBeenCalled();
    expect(audioSuspendedForWork()).toBe(false);
    nodes[0].emit({ type: "soundfont-loaded", requestId: request.requestId, soundfontId: 1,
      presets: [{ bank: 0, program: 0, name: "Piano" }] });
    await load;
    expect(engine.soundfontId).toBe(1);
  } finally { setAudioSuspensionPolicy(null); }
});

async function residentSetup() {
  const { nodes, fluid } = await setup();
  const { soundfontStorageKey } = await import("./soundfont-storage.js");
  const engine = await fluid.getFluidSynthEngine();
  const node = nodes[0];
  const post = node.port.postMessage.getMockImplementation();
  node.port.postMessage.mockImplementation(message => {
    post(message);
    if (message.type === "select-cached-soundfont") queueMicrotask(() => node.emit({ type: "soundfont-cache-result",
      requestId: message.requestId, hit: true, soundfontId: 1, presets: [{ bank: 0, program: 0 }],
      selectedPreset: { bank: 0, program: 0 } }));
  });
  const bank = name => ({ name, url: `https://example.com/${name}`, size: 8, arrayBuffer: async () => new ArrayBuffer(8) });
  const resident = bank("Resident.sf2");
  node.emit({ type: "soundfont-cache", keys: [soundfontStorageKey(resident)], preparedKeys: [], estimatedBytes: 8,
    budgetBytes: 1e9 });
  const sent = type => node.port.postMessage.mock.calls.map(([m]) => m).filter(m => m.type === type);
  return { engine, fluid, bank, resident, sent };
}

it("switches to a loaded bank at once while a bank prepared in the background waits for silence", async () => {
  const { engine, fluid, bank, resident, sent } = await residentSetup();
  const preload = fluid.loadFluidSynthSoundFont(bank("Background.sf2"), { prepareOnly: true, canLoadColdBank: () => false });
  preload.catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 20));
  const onWaitingForSilence = vi.fn();
  const result = await fluid.loadFluidSynthSoundFont(resident, { canLoadColdBank: () => false, onWaitingForSilence });
  expect(result.hit).toBe(true);
  expect(engine.soundfontSource).toBe(resident);
  expect(onWaitingForSilence).not.toHaveBeenCalled();
  expect(sent("cancel-pending-soundfont")).toEqual([]);
});

it("a loaded bank does not overtake a chosen bank still loading", async () => {
  const { fluid, bank, resident, sent } = await residentSetup();
  const chosen = fluid.loadFluidSynthSoundFont(bank("Chosen.sf2"), { canLoadColdBank: () => false });
  chosen.catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 20));
  let switched = false;
  void fluid.loadFluidSynthSoundFont(resident, { canLoadColdBank: () => false }).then(() => { switched = true; }, () => {});
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(switched).toBe(false);
  expect(sent("select-cached-soundfont")).toEqual([]);
});

it("a too-large room result says so", async () => {
  const { soundfontMemoryError } = await import("./index.js");
  const error = soundfontMemoryError("too-large");
  expect(error.message).toBe("SoundFont memory budget exceeded: too large for this device.");
  expect(error.blockedBy).toBe("too-large");
});

it("a loaded bank does not overtake a chosen bank queued behind a background preload", async () => {
  const { fluid, bank, resident, sent } = await residentSetup();
  fluid.loadFluidSynthSoundFont(bank("Background.sf2"), { prepareOnly: true, canLoadColdBank: () => false }).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 20));
  fluid.loadFluidSynthSoundFont(bank("Chosen.sf2"), { canLoadColdBank: () => false }).catch(() => {});
  let switched = false;
  void fluid.loadFluidSynthSoundFont(resident, { canLoadColdBank: () => false }).then(() => { switched = true; }, () => {});
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(switched).toBe(false);
  expect(sent("select-cached-soundfont")).toEqual([]);
});

it("a cancelled choice does not hold back a loaded bank", async () => {
  const { engine, fluid, bank, resident } = await residentSetup();
  fluid.loadFluidSynthSoundFont(bank("Background.sf2"), { prepareOnly: true, canLoadColdBank: () => false }).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 20));
  const controller = new AbortController();
  fluid.loadFluidSynthSoundFont(bank("Chosen.sf2"), { signal: controller.signal, canLoadColdBank: () => false }).catch(() => {});
  controller.abort();
  await fluid.loadFluidSynthSoundFont(resident, { canLoadColdBank: () => false });
  expect(engine.soundfontSource).toBe(resident);
});

it("Load Now is not kept on by a background load that only downloads", async () => {
  const { fluid } = await setup();
  const { overrideSilenceWait, silenceWaitOverridden } = await import("../audio-suspension.js");
  await fluid.getFluidSynthEngine();
  let finishDownload;
  const downloading = { name: "Download.sf2", url: "https://example.com/Download.sf2",
    arrayBuffer: () => new Promise(resolve => { finishDownload = () => resolve(new ArrayBuffer(8)); }) };
  fluid.loadFluidSynthSoundFont(downloading, { prepareOnly: true }).catch(() => {});
  await vi.waitFor(() => expect(finishDownload).toBeTypeOf("function"));
  // Another wait for silence, ended by Load Now.
  let sounding = true;
  const onWaiting = vi.fn();
  const gap = fluid.waitForColdBankGap(() => !sounding, undefined, onWaiting);
  await vi.waitFor(() => expect(onWaiting).toHaveBeenCalled());
  overrideSilenceWait();
  await gap;
  expect(silenceWaitOverridden()).toBe(false);
  sounding = false;
  finishDownload();
});
