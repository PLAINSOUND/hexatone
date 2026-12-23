import { act, cleanup, render, screen } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import useAudioRecovery, { audioRunsWithoutGesture, canJudgeAudioWithoutGesture, needsInitialAudioStart } from "./use-audio-recovery.js";
import { setAudioSuspensionPolicy, withAudioSuspended } from "./audio-suspension.js";
import { audioAttackAllowed } from "./attack-gate.js";
import { setLatencyMeasurementEnabled } from "./runtime-diagnostics.js";

it("checks enabled engine readiness rather than whether a gesture occurred", () => {
  const settings = { output_sample: true, output_osc: true, osc_local: true, output_fluidsynth: true };
  const sample = { family: "sample", getAudioContext: () => ({ state: "running" }) };
  const sonic = { audioBackend: "supersonic", getAudioContext: () => ({ state: "suspended" }) };
  const synth = { childSynths: () => [sample, sonic] };
  expect(needsInitialAudioStart(synth, settings)).toBe(true);
  sonic.getAudioContext = () => ({ state: "running" });
  expect(needsInitialAudioStart(synth, settings)).toBe(false);
  expect(needsInitialAudioStart(null, { output_fluidsynth: true })).toBe(false);
  expect(needsInitialAudioStart(synth, { output_dsf: true })).toBe(true);
  synth.childSynths = () => [{ audioBackend: "dsf", getAudioContext: () => ({ state: "running" }) }];
  expect(needsInitialAudioStart(synth, { output_dsf: true })).toBe(false);
});

afterEach(() => { cleanup(); setLatencyMeasurementEnabled(false); vi.useRealTimers(); });

it("does not count an unprepared sample engine as ready while DSF runs the shared context", () => {
  // After a reload with Hammond (samples + DSF, FluidSynth off), DSF runs the
  // shared context before any gesture; the samples have decoded nothing yet.
  const context = { state: "running" };
  let prepared = false;
  const sample = { family: "sample", getAudioContext: () => context, isPrepared: () => prepared };
  const dsf = { audioBackend: "dsf", getAudioContext: () => context };
  const synth = { childSynths: () => [dsf, sample] };
  const settings = { output_dsf: true, output_sample: true, instrument: "hammond" };
  expect(needsInitialAudioStart(synth, settings)).toBe(true);
  prepared = true;
  expect(needsInitialAudioStart(synth, settings)).toBe(false);
});

it("does not count a SuperSonic engine with a closed transport as ready", () => {
  const sonic = { audioBackend: "supersonic", getAudioContext: () => ({ state: "running" }), transportClosed: () => true };
  const settings = { output_osc: true, osc_local: true };
  expect(needsInitialAudioStart({ childSynths: () => [sonic] }, settings)).toBe(true);
  sonic.transportClosed = () => false;
  expect(needsInitialAudioStart({ childSynths: () => [sonic] }, settings)).toBe(false);
});

it("asks for a restart when SuperSonic's transport closes while its clock runs", async () => {
  vi.useFakeTimers();
  const clock = { state: "running", currentTime: 1 };
  let closed = false;
  const sonic = { audioBackend: "supersonic", getAudioContext: () => clock,
    getDiagnostics: () => ({ audioContext: { ...clock }, engine: { transport: { closed } } }) };
  function Harness() {
    const recovery = useAudioRecovery({ current: sonic }, { current: null }, {}, undefined, { current: { loading: false } });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await tick();
  clock.currentTime = 3;
  await tick();
  expect(screen.getByTestId("status").textContent).toBe("");
  closed = true;
  clock.currentTime = 5;
  await tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
});

it("offers activation for a remembered SoundFont before its engine joins", () => {
  const key = "fluidsynth_last_soundfont_source";
  localStorage.setItem(key, JSON.stringify({ name: "Organ.sf2", url: "" }));
  try {
    expect(needsInitialAudioStart(null, { output_fluidsynth: true })).toBe(true);
    expect(needsInitialAudioStart(null, { output_fluidsynth: false })).toBe(false);
    expect(needsInitialAudioStart(null, { output_fluidsynth: true }, true)).toBe(false);
    const suspended = { audioBackend: "fluidsynth", getAudioContext: () => ({ state: "suspended" }) };
    expect(needsInitialAudioStart(suspended, { output_fluidsynth: true }, true)).toBe(true);
    expect(needsInitialAudioStart(null, { output_dsf: true }, true)).toBe(true);
  } finally { localStorage.removeItem(key); }
});

it("installs latency probes only while enabled and cleans them up", () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  try {
    harness();
    const baseline = vi.getTimerCount();
    expect(add.mock.calls.some(([type]) => type === "touchmove")).toBe(false);
    setLatencyMeasurementEnabled(true);
    // Heartbeat probe and the output-tap refresh.
    expect(vi.getTimerCount()).toBe(baseline + 2);
    expect(add.mock.calls.some(([type]) => type === "touchmove")).toBe(true);
    setLatencyMeasurementEnabled(false);
    expect(vi.getTimerCount()).toBe(baseline);
    expect(remove.mock.calls.some(([type]) => type === "touchmove")).toBe(true);
    setLatencyMeasurementEnabled(true);
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
    setLatencyMeasurementEnabled(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally { add.mockRestore(); remove.mockRestore(); }
});

// Taps during an attempt coalesce into one request, run after it as needed.
const queuedTaps = async ({ firstResult, tap = {} }) => {
  let finish;
  const initialise = Object.assign(vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ errors: [] }), { needed: () => true });
  let recovery;
  function Harness() {
    recovery = useAudioRecovery({ current: null }, { current: null }, {}, { current: initialise });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  let first;
  await act(async () => { first = recovery.restore(); });
  await act(async () => { await recovery.restore(tap); await recovery.restore(); });
  expect(initialise).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("status").textContent).toBe("Starting audio…");
  await act(async () => { finish(firstResult); await first; });
  await act(async () => {});
  return initialise;
};
it("drops Retry taps made during an attempt that succeeds", async () => {
  expect(await queuedTaps({ firstResult: { errors: [] } })).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("status").textContent).toBe("");
});
it("runs Retry taps made during an attempt that fails, once", async () => {
  expect(await queuedTaps({ firstResult: { errors: [{ error: "No output" }] } })).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("status").textContent).toBe("");
});
it("runs a full rebuild requested during an attempt that succeeds", async () => {
  expect(await queuedTaps({ firstResult: { errors: [] }, tap: { forceRecreate: true } })).toHaveBeenCalledTimes(2);
});

function harness() {
  vi.useFakeTimers();
  let audio = { state: "suspended", currentTime: 0 };
  const lifecycle = { current: { loading: false } };
  const synth = { audioBackend: "supersonic", getAudioContext: () => audio,
    getDiagnostics: () => ({ audioContext: { ...audio } }) };
  const synthRef = { current: synth };
  const keysRef = { current: null };
  const initialiseRef = { current: Object.assign(() => {}, { needed: () => false }) };
  function Harness() {
    const recovery = useAudioRecovery(synthRef, keysRef, {}, initialiseRef, lifecycle);
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  return { lifecycle, audio: () => audio, replace: (next) => { audio = next; },
    tick: () => act(async () => { await vi.advanceTimersByTimeAsync(2000); }) };
}

it("updates banner readiness when a SoundFont switch finishes between renders", async () => {
  vi.useFakeTimers();
  const context = { state: "suspended", currentTime: 0 };
  const synthRef = { current: { audioBackend: "fluidsynth", getAudioContext: () => context } };
  const keysRef = { current: null };
  function Harness() {
    const recovery = useAudioRecovery(synthRef, keysRef, { output_fluidsynth: true });
    return <span data-testid="ready">{recovery.needsStartForBanner ? "needs start" : "ready"}</span>;
  }
  render(<Harness />);
  expect(screen.getByTestId("ready").textContent).toBe("needs start");
  context.state = "running";
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.getByTestId("ready").textContent).toBe("ready");
  context.state = "interrupted";
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.getByTestId("ready").textContent).toBe("needs start");
});

it("starts a suspended engine on the first Start Audio gesture without cycling it again", async () => {
  const context = { state: "suspended", suspend: vi.fn() };
  const synth = { audioBackend: "dsf", getAudioContext: () => context };
  const initialise = Object.assign(vi.fn(async () => { context.state = "running"; }), { needed: () => true });
  const initialiseRef = { current: initialise };
  const synthRef = { current: synth };
  const keysRef = { current: null };
  let recovery;
  function Harness() {
    recovery = useAudioRecovery(synthRef, keysRef, { output_dsf: true }, initialiseRef);
    return null;
  }
  render(<Harness />);
  await act(async () => { expect(await recovery.restore({ cycleOnStart: true })).toBe(true); });
  expect(initialise).toHaveBeenCalledOnce();
  expect(context.suspend).not.toHaveBeenCalled();
  expect(recovery.needsStart()).toBe(false);
});

it("cycles loaded audio from Start Audio without rebuilding", async () => {
  vi.useFakeTimers();
  const context = { state: "running", get currentTime() { return Date.now() / 1000; },
    suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}) };
  const synth = { audioBackend: "dsf", usesSharedAudioContext: true,
    getAudioContext: () => context, ensureAwake: vi.fn(), forceAudioRebuild: vi.fn(),
    clearRecoveryEvents: vi.fn(async () => {}), muteForRecovery: vi.fn(), fadeAfterRecovery: vi.fn() };
  const synthRef = { current: synth };
  const keysRef = { current: { releaseActiveBrowserNotes: vi.fn(), rejoinRecoveredAudio: vi.fn() } };
  const initialise = Object.assign(vi.fn(), { needed: () => true });
  const initialiseRef = { current: initialise };
  let recovery;
  function Harness() {
    recovery = useAudioRecovery(synthRef, keysRef, { output_dsf: true }, initialiseRef);
    return <span data-testid="cycle-status">{recovery.status}</span>;
  }
  render(<Harness />);
  let work;
  act(() => { work = recovery.restore({ cycleOnStart: true }); });
  expect(context.suspend).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); await work; });
  expect(context.resume).toHaveBeenCalledOnce();
  expect(initialise).not.toHaveBeenCalled();
  expect(synth.ensureAwake).not.toHaveBeenCalled();
  expect(synth.forceAudioRebuild).not.toHaveBeenCalled();
  expect(keysRef.current.releaseActiveBrowserNotes).toHaveBeenCalledOnce();
  expect(keysRef.current.rejoinRecoveredAudio).toHaveBeenCalledWith(["dsf"]);
  expect(screen.getByTestId("cycle-status").textContent).toBe("");
});

it.each([false, true])("only preemptively mutes mobile audio when hidden (mobile=$mobile)", async (mobile) => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(mobile ? "iPhone" : "Windows NT");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const mute = vi.fn();
  const context = { state: "running", currentTime: 1 };
  const synth = { audioBackend: "supersonic", getAudioContext: () => context,
    getDiagnostics: () => ({ audioContext: context }), muteForRecovery: mute, allSoundOff: vi.fn() };
  function Harness() {
    const recovery = useAudioRecovery({ current: synth }, { current: null }, {});
    return <span data-testid="status">{recovery.status}</span>;
  }
  try {
    render(<Harness />);
    hidden.mockReturnValue(true);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(mute).toHaveBeenCalledTimes(mobile ? 1 : 0);
    hidden.mockReturnValue(false);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    if (!mobile) {
      expect(screen.getByTestId("status").textContent).toBe("");
      hidden.mockReturnValue(true);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      context.state = "suspended";
      hidden.mockReturnValue(false);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      // Desktop first tries to restart on its own; this context cannot be
      // resumed, so only then does it ask for a tap.
      expect(screen.getByTestId("status").textContent).toBe("");
      await vi.waitFor(() =>
        expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart."));
    }
  } finally { cleanup(); ua.mockRestore(); hidden.mockRestore(); }
});

// A context whose clock runs while it is running.
const resumableContext = (state = "suspended") => {
  let time = 1;
  const context = { state, baseLatency: 0, outputLatency: 0,
    suspend: vi.fn(async () => { context.state = "suspended"; }),
    resume: vi.fn(async () => { context.state = "running"; }) };
  Object.defineProperty(context, "currentTime", { get: () => (context.state === "running" ? (time += 0.01) : time) });
  return context;
};
const wakeableSynth = (context) => ({ audioBackend: "supersonic", getAudioContext: () => context,
  getDiagnostics: () => ({ audioContext: context }), muteForRecovery: vi.fn(), allSoundOff: vi.fn(),
  fadeAfterRecovery: vi.fn(), ensureAwake: vi.fn(async () => {}) });

// Two contexts on desktop: DSF on the shared one, SuperSonic on its own.
const twoContexts = () => {
  const shared = resumableContext("running");
  const own = resumableContext("running");
  const dsf = { ...wakeableSynth(shared), audioBackend: "dsf" };
  const sonic = wakeableSynth(own);
  function Harness() {
    useAudioRecovery({ current: { childSynths: () => [dsf, sonic] } }, { current: null }, {});
    return null;
  }
  render(<Harness />);
  return { shared, own, dsf, sonic };
};
it("on focus, restarts only the context that stopped", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    const { shared, own, dsf, sonic } = twoContexts();
    own.state = "suspended";
    act(() => window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(sonic.fadeAfterRecovery).toHaveBeenCalled());
    expect(own.state).toBe("running");
    for (const call of [shared.suspend, dsf.muteForRecovery, dsf.allSoundOff]) expect(call).not.toHaveBeenCalled();
  } finally { cleanup(); ua.mockRestore(); hidden.mockRestore(); }
});
it("after a SoundFont load, restarts only the context that failed to resume", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  setAudioSuspensionPolicy(true);
  try {
    const { shared, own, dsf, sonic } = twoContexts();
    own.resume = vi.fn().mockRejectedValueOnce(new Error("not allowed"))
      .mockImplementation(async () => { own.state = "running"; });
    await act(async () => { await withAudioSuspended(() => "loaded", [own]); });
    await vi.waitFor(() => expect(sonic.fadeAfterRecovery).toHaveBeenCalled());
    expect(own.state).toBe("running");
    expect(dsf.muteForRecovery).not.toHaveBeenCalled();
    expect(shared.state).toBe("running");
  } finally { cleanup(); ua.mockRestore(); hidden.mockRestore(); setAudioSuspensionPolicy(null); }
});
it("from the watchdog, restarts only the context that stopped", async () => {
  vi.useFakeTimers();
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  try {
    const { shared, own, dsf, sonic } = twoContexts();
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await tick();
    await tick();
    own.state = "suspended";
    await tick();
    await tick();
    expect(sonic.fadeAfterRecovery).toHaveBeenCalled();
    expect(own.state).toBe("running");
    for (const call of [shared.suspend, dsf.muteForRecovery, dsf.allSoundOff]) expect(call).not.toHaveBeenCalled();
  } finally { cleanup(); ua.mockRestore(); }
});
it("wakes a context that stopped while a targeted recovery was busy, once it ends", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const own = resumableContext("running");
  const shared = resumableContext("running");
  let finishRebuild;
  const failed = { ...wakeableSynth(own),
    forceAudioRebuild: vi.fn(() => new Promise(resolve => { finishRebuild = resolve; })) };
  const healthy = { ...wakeableSynth(shared), audioBackend: "dsf" };
  let recovery;
  function Harness() {
    recovery = useAudioRecovery({ current: { childSynths: () => [healthy, failed] } }, { current: null }, {});
    return <span data-testid="status">{recovery.status}</span>;
  }
  try {
    render(<Harness />);
    let targeted;
    act(() => { targeted = recovery.restore({ quiet: true, engines: [failed] }); });
    await vi.waitFor(() => expect(failed.forceAudioRebuild).toHaveBeenCalled());
    shared.state = "suspended";
    act(() => window.dispatchEvent(new Event("focus")));
    expect(shared.resume).not.toHaveBeenCalled();
    finishRebuild();
    expect(await targeted).toBe(true);
    await vi.waitFor(() => expect(shared.state).toBe("running"));
    expect(shared.resume).toHaveBeenCalled();
  } finally { cleanup(); ua.mockRestore(); hidden.mockRestore(); }
});

it("restarts a desktop context on its own when the page returns, without asking for a tap", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const context = resumableContext("running");
  const synth = wakeableSynth(context);
  const statuses = [];
  const wakings = [];
  function Harness() {
    const recovery = useAudioRecovery({ current: synth }, { current: null }, {});
    statuses.push(recovery.status);
    wakings.push(recovery.waking);
    return <span data-testid="status">{recovery.status}</span>;
  }
  try {
    render(<Harness />);
    hidden.mockReturnValue(true);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    context.state = "suspended";
    hidden.mockReturnValue(false);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(() => expect(context.state).toBe("running"));
    await vi.waitFor(() => expect(synth.fadeAfterRecovery).toHaveBeenCalled());
    expect(context.resume).toHaveBeenCalled();
    expect(statuses).not.toContain("Audio stopped. Tap anywhere to restart.");
    // Quiet: it reports a wake in progress (the app hides the banner) and
    // does not announce itself within AUTO_WAKE_QUIET_MS.
    expect(wakings).toContain(true);
    expect(statuses).not.toContain("Restoring audio…");
    await vi.waitFor(() => expect(wakings.at(-1)).toBe(false));
    expect(screen.getByTestId("status").textContent).toBe("");
  } finally { cleanup(); ua.mockRestore(); hidden.mockRestore(); }
});

// One engine fails on a running desktop context, beside a healthy one.
const engineFailure = async ({ rebuildFails = false } = {}) => {
  vi.useFakeTimers();
  const clock = { state: "running", get currentTime() { return Date.now() / 1000; },
    suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}) };
  const time = () => clock.currentTime;
  let closed = false;
  const sonic = { audioBackend: "supersonic", getAudioContext: () => clock,
    forceAudioRebuild: vi.fn(async () => { if (rebuildFails) throw new Error("No transport"); closed = false; }),
    muteForRecovery: vi.fn(), fadeAfterRecovery: vi.fn(),
    getDiagnostics: () => ({ audioContext: { state: clock.state, currentTime: time() }, engine: { transport: { closed } } }) };
  const dsf = { audioBackend: "dsf", getAudioContext: () => clock, forceAudioRebuild: vi.fn(), muteForRecovery: vi.fn(),
    allSoundOff: vi.fn(), getDiagnostics: () => ({ audioContext: { state: clock.state, currentTime: time() } }) };
  const keys = { releaseActiveBrowserNotes: vi.fn(), rejoinRecoveredAudio: vi.fn() };
  let recovery;
  function Harness() {
    recovery = useAudioRecovery({ current: { childSynths: () => [dsf, sonic] } }, { current: keys }, {},
      undefined, { current: { loading: false } });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await tick();
  await tick();
  closed = true;
  await tick();
  await tick();
  // The engine reports healthy again, although its output is still muted.
  return { clock, sonic, dsf, keys, tick, recovery: () => recovery, heal: () => { closed = false; } };
};
it("rebuilds only a failed engine on a running desktop context, without a tap", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  try {
    const { clock, sonic, dsf, keys } = await engineFailure();
    expect(sonic.forceAudioRebuild).toHaveBeenCalledOnce();
    expect(keys.rejoinRecoveredAudio).toHaveBeenCalledWith(["supersonic"]);
    for (const call of [clock.suspend, dsf.forceAudioRebuild, dsf.muteForRecovery, dsf.allSoundOff,
      keys.releaseActiveBrowserNotes]) expect(call).not.toHaveBeenCalled();
    expect(screen.getByTestId("status").textContent).toBe("");
  } finally { cleanup(); ua.mockRestore(); }
});
it("asks for a tap when rebuilding a failed engine fails", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  try {
    const { clock, sonic } = await engineFailure({ rebuildFails: true });
    expect(sonic.forceAudioRebuild).toHaveBeenCalledOnce();
    expect(clock.suspend).not.toHaveBeenCalled();
    expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  } finally { cleanup(); ua.mockRestore(); }
});
it("says FluidSynth is waiting for notes to end, at once, until it has rebuilt", async () => {
  vi.useFakeTimers();
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  const clock = { state: "running", get currentTime() { return Date.now() / 1000; } };
  let failed = false;
  let silent;
  const fluid = { audioBackend: "fluidsynth", usesSharedAudioContext: true, getAudioContext: () => clock,
    muteForRecovery: vi.fn(), fadeAfterRecovery: vi.fn(), allSoundOff: vi.fn(),
    forceAudioRebuild: vi.fn(async ({ onSilenceWait }) => {
      onSilenceWait(true);
      await new Promise(resolve => { silent = resolve; });
      onSilenceWait(false);
      failed = false;
    }),
    getDiagnostics: () => ({ audioContext: { state: clock.state, currentTime: clock.currentTime }, processorFailed: failed }) };
  const statuses = [];
  function Harness() {
    const recovery = useAudioRecovery({ current: { childSynths: () => [fluid] } }, { current: null }, {},
      undefined, { current: { loading: false } });
    statuses.push(recovery.status);
    return <span data-testid="status">{recovery.status}</span>;
  }
  try {
    render(<Harness />);
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await tick();
    await tick();
    failed = true;
    await tick();
    expect(screen.getByTestId("status").textContent).toBe("FluidSynth waiting for notes to end…");
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(screen.getByTestId("status").textContent).toBe("FluidSynth waiting for notes to end…");
    await act(async () => { silent(); await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByTestId("status").textContent).toBe("");
    expect(statuses).not.toContain("Audio stopped. Tap anywhere to restart.");
    expect(fluid.fadeAfterRecovery).toHaveBeenCalled();
  } finally { cleanup(); ua.mockRestore(); }
});
it("keeps the warning after a failed recovery while the muted engine looks healthy again", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  try {
    const { sonic, tick, heal } = await engineFailure({ rebuildFails: true });
    heal();
    await tick();
    await tick();
    expect(sonic.fadeAfterRecovery).not.toHaveBeenCalled();
    expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
    // No automatic attempt after the failure: the warning asks for a tap.
    expect(sonic.forceAudioRebuild).toHaveBeenCalledOnce();
  } finally { cleanup(); ua.mockRestore(); }
});
it("keeps a failed Retry's message, with Report, rather than replacing it with the tap prompt", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT Chrome/131");
  try {
    const { tick, heal, recovery, clock } = await engineFailure({ rebuildFails: true });
    heal();
    // The context restart fails too, so SuperSonic must be rebuilt, and fails.
    clock.suspend = vi.fn(async () => { throw new Error("suspend failed"); });
    await act(async () => { const work = recovery().restore(); await vi.advanceTimersByTimeAsync(3000); await work; });
    expect(screen.getByTestId("status").textContent).toBe("Couldn't restore supersonic.");
    await tick();
    await tick();
    expect(screen.getByTestId("status").textContent).toBe("Couldn't restore supersonic.");
  } finally { cleanup(); ua.mockRestore(); }
});

it("asks for a tap at once when the page has never been clicked or on mobile", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  for (const [agent, activation] of [["Windows NT Chrome/131", { hasBeenActive: false }], ["iPhone", undefined]]) {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    Object.defineProperty(navigator, "userActivation", { value: activation, configurable: true });
    const context = resumableContext("running");
    const synth = wakeableSynth(context);
    function Harness() {
      const recovery = useAudioRecovery({ current: synth }, { current: null }, {});
      return <span data-testid="status">{recovery.status}</span>;
    }
    try {
      render(<Harness />);
      hidden.mockReturnValue(true);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      context.state = "suspended";
      hidden.mockReturnValue(false);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
      expect(context.resume).not.toHaveBeenCalled();
    } finally { cleanup(); ua.mockRestore(); delete navigator.userActivation; }
  }
  hidden.mockRestore();
});

it("prepares first startup without rebuilding the freshly initialised engines", async () => {
  const rebuild = vi.fn();
  const initialise = Object.assign(vi.fn(async () => ({ errors: [] })), { needed: () => true });
  const synthRef = { current: { audioBackend: "supersonic", forceAudioRebuild: rebuild } };
  let recovery;
  function Harness() {
    recovery = useAudioRecovery(synthRef, { current: null }, {}, { current: initialise });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  await act(async () => { await recovery.restore(); });
  expect(initialise).toHaveBeenCalledOnce();
  expect(rebuild).not.toHaveBeenCalled();
  expect(screen.getByTestId("status").textContent).toBe("");
});

it("does not report a normally suspended initial engine as interrupted", async () => {
  const test = harness();
  await test.tick();
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("");
});
it("does not compare a new engine clock with the previous engine", async () => {
  const test = harness();
  test.audio().state = "running";
  test.audio().currentTime = 1;
  await test.tick();
  test.replace({ state: "running", currentTime: 1 });
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("");
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
});
it("starts a fresh clock comparison after a SoundFont load, including an asynchronous resume", async () => {
  const test = harness();
  const context = test.audio();
  context.state = "running";
  context.currentTime = 1;
  let finishResume;
  context.suspend = async () => { context.state = "suspended"; };
  context.resume = () => new Promise(resolve => {
    finishResume = () => { context.state = "running"; resolve(); };
  });
  await test.tick();
  const load = withAudioSuspended(() => {}, [context]);
  await test.tick(); // Native load finished, resume still pending.
  expect(screen.getByTestId("status").textContent).toBe("");
  finishResume();
  await load;
  await test.tick(); // Same clock value as before the load, first new observation.
  expect(screen.getByTestId("status").textContent).toBe("");
  context.currentTime = 2;
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("");
  await test.tick(); // A subsequent real stall still warns.
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
});

it("asks for a restart as soon as a context fails to resume after a SoundFont load", async () => {
  const test = harness();
  const context = test.audio();
  context.state = "running";
  context.currentTime = 1;
  context.suspend = async () => { context.state = "suspended"; };
  context.resume = async () => { throw new Error("not allowed"); };
  await test.tick();
  let result;
  await act(async () => { result = await withAudioSuspended(() => "loaded", [context]); });
  expect(result).toBe("loaded");
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  expect(audioAttackAllowed(context)).toBe(false);
});

it("checks installed engines for interruption while another engine loads", async () => {
  const test = harness();
  test.lifecycle.current.loading = true;
  test.audio().state = "interrupted";
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  test.lifecycle.current.loading = false;
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
});

it("clears a stale warning when every engine resumes outside Retry", async () => {
  const test = harness();
  test.audio().state = "interrupted";
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  test.audio().state = "running";
  test.audio().currentTime = 1;
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  test.audio().currentTime = 3;
  await test.tick();
  expect(screen.getByTestId("status").textContent).toBe("");
});

it("does not re-render a healthy app on each watchdog sample", async () => {
  // A render every two seconds can close an open native menu in Brave.
  vi.useFakeTimers();
  const audio = { state: "running", currentTime: 0 };
  const synth = { audioBackend: "supersonic", getAudioContext: () => audio,
    getDiagnostics: () => ({ audioContext: { ...audio } }) };
  const initialiseRef = { current: Object.assign(() => {}, { needed: () => false }) };
  const lifecycle = { current: { loading: false } };
  let renders = 0;
  function Harness() {
    renders++;
    useAudioRecovery({ current: synth }, { current: null }, {}, initialiseRef, lifecycle);
    return null;
  }
  render(<Harness />);
  for (let i = 1; i <= 3; i++) {
    audio.currentTime = i;
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  }
  const settled = renders;
  for (let i = 4; i <= 8; i++) {
    audio.currentTime = i;
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  }
  expect(renders).toBe(settled);
});

it("clears the watchdog alert and admits attacks after a gesture while an unused output remains parked", async () => {
  vi.useFakeTimers();
  const activeClock = { state: "interrupted", currentTime: 0 };
  const parkedClock = { state: "suspended", currentTime: 0 };
  const output = (backend, clock) => ({ audioBackend: backend, getAudioContext: () => clock,
    getDiagnostics: () => ({ audioContext: { ...clock } }) });
  const active = output("fluidsynth", activeClock);
  const parked = output("supersonic", parkedClock);
  const synthRef = { current: { childSynths: () => [active], getRecoveryOutputs: () => [active, parked] } };
  const keysRef = { current: null };
  function Harness() {
    const recovery = useAudioRecovery(synthRef, keysRef, { output_fluidsynth: true });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  activeClock.state = "running";
  expect(audioAttackAllowed(activeClock)).toBe(false);
  await tick();
  activeClock.currentTime = 2;
  await tick();
  expect(screen.getByTestId("status").textContent).toBe("");
  expect(audioAttackAllowed(activeClock)).toBe(true);
});

it("admits attacks on a recovered engine while another engine still fails", async () => {
  vi.useFakeTimers();
  const sharedClock = { state: "interrupted", currentTime: 0 };
  const sonicClock = { state: "interrupted", currentTime: 0 };
  const output = (backend, clock) => ({ audioBackend: backend, getAudioContext: () => clock,
    getDiagnostics: () => ({ audioContext: { ...clock } }) });
  const fluid = output("fluidsynth", sharedClock);
  const sonic = output("supersonic", sonicClock);
  const synthRef = { current: { childSynths: () => [fluid, sonic] } };
  function Harness() {
    const recovery = useAudioRecovery(synthRef, { current: null }, {}, undefined, { current: { loading: false } });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await tick();
  expect(audioAttackAllowed(sharedClock)).toBe(false);
  sharedClock.state = "running";
  sharedClock.currentTime = 1;
  await tick();
  sharedClock.currentTime = 3;
  await tick();
  // SuperSonic is still interrupted: its warning stays, FluidSynth plays.
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  expect(audioAttackAllowed(sharedClock)).toBe(true);
  expect(audioAttackAllowed(sonicClock)).toBe(false);
});

it("admits notes on a recovered SuperSonic while a failed FluidSynth recovery keeps it muted", async () => {
  vi.useFakeTimers();
  const sharedClock = { state: "running", currentTime: 1 };
  // SuperSonic's clock follows real (fake-timer) time while it runs.
  const sonicClock = { state: "running", get currentTime() { return Date.now() / 1000; },
    suspend: async () => { sonicClock.state = "suspended"; }, resume: async () => { sonicClock.state = "running"; } };
  const fluid = { audioBackend: "fluidsynth", getAudioContext: () => sharedClock,
    getDiagnostics: () => ({ audioContext: { ...sharedClock } }), muteForRecovery: vi.fn(() => ({})),
    forceAudioRebuild: vi.fn(async () => { throw new Error("worklet failed"); }) };
  const sonic = { audioBackend: "supersonic", getAudioContext: () => sonicClock,
    getDiagnostics: () => ({ audioContext: { ...sonicClock } }), forceAudioRebuild: vi.fn(async () => {}) };
  const synthRef = { current: { childSynths: () => [fluid, sonic] } };
  let recovery;
  function Harness() {
    recovery = useAudioRecovery(synthRef, { current: null }, {}, undefined, { current: { loading: false } });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  // Leaving the page mutes every engine for recovery; the restore that
  // follows fails for FluidSynth, which stays muted.
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  await act(async () => {
    const restoring = recovery.restore({ forceRecreate: false });
    await vi.advanceTimersByTimeAsync(5000);
    await restoring;
  });
  expect(fluid.forceAudioRebuild).toHaveBeenCalled();
  // Then SuperSonic alone is interrupted, and the watchdog blocks it.
  sonicClock.state = "interrupted";
  await tick();
  expect(audioAttackAllowed(sonicClock)).toBe(false);
  sonicClock.state = "running";
  sharedClock.currentTime = 10;
  await tick();
  sharedClock.currentTime = 12;
  await tick();
  expect(audioAttackAllowed(sonicClock)).toBe(true);
});

it("does not block the shared context when only FluidSynth's worklet fails", async () => {
  vi.useFakeTimers();
  const shared = { state: "running", currentTime: 1 };
  let failed = false;
  const fluid = { audioBackend: "fluidsynth", getAudioContext: () => shared,
    getDiagnostics: () => ({ audioContext: { ...shared }, processorFailed: failed }) };
  const samples = { family: "sample", getAudioContext: () => shared,
    getDiagnostics: () => ({ audioContext: { ...shared } }) };
  function Harness() {
    const recovery = useAudioRecovery({ current: { childSynths: () => [fluid, samples] } }, { current: null }, {},
      undefined, { current: { loading: false } });
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await tick();
  failed = true;
  shared.currentTime = 3;
  await tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  expect(audioAttackAllowed(shared)).toBe(true);
});

it("retains the warning until all renderers progress and startup finishes", async () => {
  vi.useFakeTimers();
  const context = { state: "interrupted", currentTime: 0 };
  let count = 1;
  const fluid = { audioBackend: "fluidsynth", getAudioContext: () => context,
    getDiagnostics: () => ({ audioContext: { ...context } }) };
  const sonic = { audioBackend: "supersonic", getAudioContext: () => context,
    getDiagnostics: () => ({ engine: { audioContext: { ...context }, metrics: { engineProcessCount: count } } }) };
  const synthRef = { current: { childSynths: () => [fluid, sonic] } };
  const lifecycle = { current: { loading: false } };
  function Harness() {
    const recovery = useAudioRecovery(synthRef, { current: null }, {}, undefined, lifecycle);
    return <span data-testid="status">{recovery.status}</span>;
  }
  render(<Harness />);
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await tick();
  context.state = "running";
  context.currentTime = 1;
  await tick();
  context.currentTime = 3;
  await tick(); // Context moves, SuperSonic processing is still frozen.
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  lifecycle.current.loading = true;
  context.currentTime = 5; count++;
  await tick();
  expect(screen.getByTestId("status").textContent).toBe("Audio stopped. Tap anywhere to restart.");
  lifecycle.current.loading = false;
  context.currentTime = 7; count++;
  await tick();
  expect(screen.getByTestId("status").textContent).toBe("");
});

it("restarts only FluidSynth on its existing context without startup or context cycling", async () => {
  const context = { state: "running", currentTime: 1, suspend: vi.fn(), resume: vi.fn() };
  const synth = { audioBackend: "fluidsynth", getAudioContext: () => context,
    forceAudioRebuild: vi.fn(async () => true), clearRecoveryEvents: vi.fn(async () => {}),
    fadeAfterRecovery: vi.fn(), muteForRecovery: vi.fn(), allSoundOff: vi.fn() };
  const other = { audioBackend: "supersonic", forceAudioRebuild: vi.fn() };
  const keys = { releaseActiveBrowserNotes: vi.fn(), rejoinRecoveredAudio: vi.fn() };
  const initialise = vi.fn();
  let recovery;
  const synthRef = { current: { childSynths: () => [synth, other] } };
  function Harness() {
    recovery = useAudioRecovery(synthRef, { current: keys }, {}, { current: initialise });
    return null;
  }
  render(<Harness />);
  await act(async () => { await recovery.restartFluidSynthWorklet(); });
  expect(synth.forceAudioRebuild).toHaveBeenCalledWith({ sharedContext: context });
  expect(context.suspend).not.toHaveBeenCalled();
  expect(context.resume).not.toHaveBeenCalled();
  expect(other.forceAudioRebuild).not.toHaveBeenCalled();
  expect(initialise).not.toHaveBeenCalled();
  expect(keys.releaseActiveBrowserNotes).toHaveBeenCalledOnce();
  expect(keys.rejoinRecoveredAudio).toHaveBeenCalledWith(["fluidsynth"]);
  expect(synth.clearRecoveryEvents).toHaveBeenCalledOnce();
  expect(synth.fadeAfterRecovery).toHaveBeenCalledOnce();
  synth.forceAudioRebuild.mockRejectedValueOnce(new Error("Restart failed"));
  await act(async () => { await expect(recovery.restartFluidSynthWorklet()).rejects.toThrow("Restart failed"); });
  expect(synth.forceAudioRebuild).toHaveBeenCalledTimes(2);
  expect(context.resume).not.toHaveBeenCalled();
});

it("starts audio after a reload only where its contexts already run, on desktop outside WebKit", () => {
  const chrome = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", maxTouchPoints: 0 };
  const running = { state: "running" };
  const suspended = { state: "suspended" };
  expect(audioRunsWithoutGesture([running, running], chrome)).toBe(true);
  expect(audioRunsWithoutGesture([running, suspended], chrome)).toBe(false);
  expect(audioRunsWithoutGesture([], chrome)).toBe(false);
  expect(audioRunsWithoutGesture([running], { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", maxTouchPoints: 0 })).toBe(false);
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
  try { expect(audioRunsWithoutGesture([running], { userAgent: "iPhone" })).toBe(false); }
  finally { ua.mockRestore(); }
  expect(canJudgeAudioWithoutGesture(chrome)).toBe(true);
  expect(canJudgeAudioWithoutGesture({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", maxTouchPoints: 0 })).toBe(false);
});
