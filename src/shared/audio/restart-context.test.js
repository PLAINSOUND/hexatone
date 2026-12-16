import { afterEach, expect, it, vi } from "vitest";
import { restartAudioContext, verifyAudioClock } from "./restart-context.js";
import { createAudioRecovery } from "./recovery.js";

afterEach(() => vi.useRealTimers());

function context({ frozen = false } = {}) {
  let running = true;
  return {
    get state() {
      return running ? "running" : "suspended";
    },
    get currentTime() {
      return frozen || !running ? 0 : Date.now() / 1000;
    },
    suspend: vi.fn(async () => {
      running = false;
    }),
    resume: vi.fn(async () => {
      running = true;
    }),
  };
}

it("cycles an existing running context and verifies clock progress", async () => {
  vi.useFakeTimers();
  const audio = context();
  const work = restartAudioContext(audio);
  expect(audio.suspend).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(100);
  await work;
  expect(audio.resume).toHaveBeenCalledOnce();
});

it("rejects a frozen clock even when the context claims running", async () => {
  vi.useFakeTimers();
  const work = verifyAudioClock(context({ frozen: true }));
  const assertion = expect(work).rejects.toThrow("clock did not advance");
  await vi.advanceTimersByTimeAsync(1300);
  await assertion;
});

it("bounds a stalled suspend and does not resume it after abandonment", async () => {
  vi.useFakeTimers();
  const audio = context();
  let complete;
  audio.suspend.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const work = restartAudioContext(audio, 100);
  const assertion = expect(work).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(101);
  await assertion;
  complete();
  await vi.advanceTimersByTimeAsync(1);
  expect(audio.resume).not.toHaveBeenCalled();
});

it("cycles a shared context once, preserving healthy engines instead of rebuilding", async () => {
  vi.useFakeTimers();
  const audio = context();
  const samples = {
    family: "sample",
    getAudioContext: () => audio,
    ensureAwake: vi.fn(async () => {}),
    forceAudioRebuild: vi.fn(),
  };
  const fluid = {
    audioBackend: "fluidsynth",
    getAudioContext: () => audio,
    resumeAfterAudioRestart: vi.fn(async () => {}),
    forceAudioRebuild: vi.fn(),
  };
  const work = createAudioRecovery().restore({ childSynths: () => [samples, fluid] });
  // FluidSynth follows sample recovery; both now include a silent drain and
  // another clock check. Advance until recovery settles, within a bounded window.
  let settled = false;
  void work.then(() => { settled = true; });
  for (let elapsed = 0; elapsed < 2000 && !settled; elapsed += 50) {
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(settled).toBe(true);
  expect((await work).every((result) => result.ok)).toBe(true);
  expect(audio.suspend).toHaveBeenCalledOnce();
  expect(audio.resume).toHaveBeenCalledOnce();
  expect(samples.forceAudioRebuild).not.toHaveBeenCalled();
  expect(fluid.forceAudioRebuild).not.toHaveBeenCalled();
});

it("does not report a frozen replacement as successful recovery", async () => {
  vi.useFakeTimers();
  const audio = context({ frozen: true });
  const synth = {
    audioBackend: "fluidsynth",
    getAudioContext: () => audio,
    forceAudioRebuild: vi.fn(async () => {}),
  };
  const work = createAudioRecovery().restore(synth);
  await vi.advanceTimersByTimeAsync(3000);
  expect((await work)[0]).toMatchObject({ ok: false });
  expect(synth.forceAudioRebuild).toHaveBeenCalledOnce();
});

it("forces replacement of running contexts instead of cycling them", async () => {
  vi.useFakeTimers();
  const old = context();
  let current = old;
  const replacement = context();
  const synth = {
    family: "sample",
    usesSharedAudioContext: true,
    getAudioContext: () => current,
    getDiagnostics: () => ({ audioContext: { state: current.state } }),
    forceAudioRebuild: vi.fn(async ({ sharedContext }) => { current = sharedContext; }),
  };
  const recoverSharedContext = vi.fn(async () => replacement);
  const log = createAudioRecovery({ recoverSharedContext });
  const work = log.restore(synth, { forceRecreate: true });
  expect(recoverSharedContext).toHaveBeenCalledExactlyOnceWith({ forceRecreate: true });
  expect(synth.forceAudioRebuild).not.toHaveBeenCalled();
  expect(old.suspend).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect((await work)[0].ok).toBe(true);
  expect(synth.forceAudioRebuild).toHaveBeenCalledExactlyOnceWith({ sharedContext: replacement });
  const events = log.report(synth).events;
  expect(events.find(e => e.name === "before-recovery").outputs[0].contextId).toBe(1);
  expect(events.find(e => e.name === "after-recovery").outputs[0].contextId).toBe(2);
});

it("reports missing engines as a failure, not restored audio", async () => {
  expect((await createAudioRecovery().restore(null))[0]).toMatchObject({ ok: false });
});

it("diagnostically cycles each context once without engine preparation or rebuilding", async () => {
  vi.useFakeTimers();
  const shared = context(), separate = context();
  const make = (audioBackend, audio) => ({ audioBackend, getAudioContext: () => audio,
    usesSharedAudioContext: audio === shared, ensureAwake: vi.fn(), prepare: vi.fn(),
    resumeAfterAudioRestart: vi.fn(), forceAudioRebuild: vi.fn(),
    muteForRecovery: vi.fn(), clearRecoveryEvents: vi.fn(async () => {}), fadeAfterRecovery: vi.fn() });
  const children = [make("samples", shared), make("fluidsynth", shared), make("supersonic", separate)];
  const recoverSharedContext = vi.fn();
  const log = createAudioRecovery({ recoverSharedContext });
  const work = log.restore({ childSynths: () => children }, { restartOnly: true });
  expect(shared.suspend).toHaveBeenCalledOnce();
  expect(separate.suspend).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1500);
  expect((await work).every(result => result.ok)).toBe(true);
  expect(shared.resume).toHaveBeenCalledOnce();
  expect(separate.resume).toHaveBeenCalledOnce();
  expect(recoverSharedContext).not.toHaveBeenCalled();
  for (const child of children) {
    for (const method of ["ensureAwake", "prepare", "resumeAfterAudioRestart", "forceAudioRebuild"])
      expect(child[method]).not.toHaveBeenCalled();
    expect(child.clearRecoveryEvents).toHaveBeenCalledOnce();
    expect(child.fadeAfterRecovery).toHaveBeenCalledOnce();
  }
});

it.each(["clock", "cleanup"])("diagnostic cycling reports %s failure without rebuilding", async failure => {
  vi.useFakeTimers();
  const audio = context({ frozen: failure === "clock" });
  const synth = { audioBackend: "fluidsynth", getAudioContext: () => audio,
    forceAudioRebuild: vi.fn(), ensureAwake: vi.fn(), fadeAfterRecovery: vi.fn(),
    clearRecoveryEvents: vi.fn(async () => { if (failure === "cleanup") throw new Error("Worklet did not reply"); }) };
  const work = createAudioRecovery().restore(synth, { restartOnly: true });
  await vi.advanceTimersByTimeAsync(3000);
  expect((await work)[0].ok).toBe(false);
  expect(synth.forceAudioRebuild).not.toHaveBeenCalled();
  expect(synth.ensureAwake).not.toHaveBeenCalled();
  expect(synth.fadeAfterRecovery).not.toHaveBeenCalled();
});

// A running context whose clock follows the (fake) wall clock and freezes
// while suspended.
const pausableContext = () => {
  let frozenAt = 0;
  let offset = 0;
  let suspendedAt = 0;
  const context = {
    state: "running",
    get currentTime() { return context.state === "running" ? Date.now() / 1000 - offset : frozenAt; },
    suspend: vi.fn(async () => {
      frozenAt = context.currentTime;
      suspendedAt = Date.now() / 1000;
      context.state = "suspended";
    }),
    resume: vi.fn(async () => {
      if (context.state === "suspended") offset += Date.now() / 1000 - suspendedAt;
      context.state = "running";
    }),
  };
  return context;
};

it("does not fail another engine's clock check while a SoundFont load pauses audio", async () => {
  vi.useFakeTimers();
  const { registerAudioContextProvider, withAudioSuspended } = await import("./audio-suspension.js");
  const sonic = pausableContext();
  const unregister = registerAudioContextProvider(() => [sonic]);
  try {
    const check = verifyAudioClock(sonic).then(() => "ok", error => error.message);
    // FluidSynth's recovery reinstalls its bank with every context paused.
    const load = withAudioSuspended(() => new Promise(resolve => setTimeout(resolve, 2000)));
    await vi.advanceTimersByTimeAsync(5000);
    await load;
    expect(await check).toBe("ok");
    expect(sonic.state).toBe("running");
  } finally { unregister(); }
});

it("does not time out a context restart that waits for a SoundFont load to finish", async () => {
  vi.useFakeTimers();
  const { registerAudioContextProvider, withAudioSuspended } = await import("./audio-suspension.js");
  const sonic = pausableContext();
  const unregister = registerAudioContextProvider(() => [sonic]);
  try {
    const load = withAudioSuspended(() => new Promise(resolve => setTimeout(resolve, 4000)));
    await vi.advanceTimersByTimeAsync(10);
    // Retry during the load: resume() waits for the load's pause to end.
    const restart = restartAudioContext(sonic).then(() => "ok", error => error.message);
    await vi.advanceTimersByTimeAsync(8000);
    await load;
    expect(await restart).toBe("ok");
  } finally { unregister(); }
});

it("still fails a clock that does not advance once the pause is over", async () => {
  vi.useFakeTimers();
  const frozen = { state: "running", currentTime: 3, suspend: vi.fn(), resume: vi.fn() };
  const check = verifyAudioClock(frozen).then(() => "ok", error => error.message);
  await vi.advanceTimersByTimeAsync(1300);
  expect(await check).toMatch("Audio clock did not advance");
});
