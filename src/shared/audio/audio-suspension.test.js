import { afterEach, describe, expect, it, vi } from "vitest";
import { RESUME_TIMEOUT_MS, SUSPEND_TIMEOUT_MS, audioSuspendedForWork, isSuspendedForWork, onAudioResumeFailed,
  pendingAudioSuspension, registerAudioContextProvider, withAudioSuspended } from "./audio-suspension.js";
import { allowAudioAttacks, audioAttackAllowed } from "./attack-gate.js";

function fakeContext(state = "running") {
  const context = { state, currentTime: 1, log: [] };
  context.suspend = vi.fn(async () => { context.log.push("suspend"); context.state = "suspended"; });
  context.resume = vi.fn(async () => { context.log.push("resume"); context.state = "running"; });
  return context;
}

describe("withAudioSuspended", () => {
  let unregister = () => {};
  afterEach(() => unregister());

  it("suspends every registered running context for the work, then resumes them", async () => {
    const shared = fakeContext();
    const supersonic = fakeContext();
    const idle = fakeContext("suspended");
    unregister = registerAudioContextProvider(() => [shared, supersonic, idle]);
    const seen = await withAudioSuspended(() => {
      expect(audioSuspendedForWork()).toBe(true);
      expect(isSuspendedForWork(shared)).toBe(true);
      return [shared.state, supersonic.state];
    });
    expect(seen).toEqual(["suspended", "suspended"]);
    expect(shared.log).toEqual(["suspend", "resume"]);
    expect(supersonic.log).toEqual(["suspend", "resume"]);
    expect(idle.suspend).not.toHaveBeenCalled();
    expect(idle.resume).not.toHaveBeenCalled();
    expect(audioSuspendedForWork()).toBe(false);
    expect(Object.hasOwn(shared, "resume")).toBe(true); // the fake's own method is restored
  });

  it("holds other resume calls until the work is done", async () => {
    const context = fakeContext();
    let finish;
    const work = withAudioSuspended(() => new Promise(resolve => { finish = resolve; }), [context]);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const gesture = context.resume();
    await Promise.resolve();
    expect(context.state).toBe("suspended");
    finish();
    await work;
    await gesture;
    expect(context.state).toBe("running");
  });

  it("defers a first canvas wake of a suspended startup context until the native load completes", async () => {
    const context = fakeContext("suspended");
    let wake;
    await withAudioSuspended(async () => {
      wake = context.resume();
      await Promise.resolve();
      expect(context.state).toBe("suspended");
    }, [context]);
    await wake;
    expect(context.log).toEqual(["resume"]);
  });

  it("includes a new context supplied by an overlapping restore", async () => {
    const first = fakeContext(), second = fakeContext();
    await withAudioSuspended(async () => {
      await withAudioSuspended(() => expect(second.state).toBe("suspended"), [second]);
      expect(second.state).toBe("suspended");
    }, [first]);
    expect(second.log).toEqual(["suspend", "resume"]);
  });

  it("shares one suspension between overlapping calls", async () => {
    const context = fakeContext();
    let finishFirst;
    const first = withAudioSuspended(() => new Promise(resolve => { finishFirst = resolve; }), [context]);
    await vi.waitFor(() => expect(finishFirst).toBeTypeOf("function"));
    await withAudioSuspended(() => expect(context.state).toBe("suspended"), [context]);
    expect(context.state).toBe("suspended");
    finishFirst();
    await first;
    expect(context.suspend).toHaveBeenCalledTimes(1);
    expect(context.log).toEqual(["suspend", "resume"]);
  });

  it("resumes and reopens attacks even when the work fails", async () => {
    const context = fakeContext();
    await expect(withAudioSuspended(() => {
      audioAttackAllowed(context);
      throw new Error("load failed");
    }, [context])).rejects.toThrow("load failed");
    expect(context.state).toBe("running");
    expect(audioAttackAllowed(context)).toBe(true);
    allowAudioAttacks(context);
  });

  it("keeps a successful load but reports a context that failed to resume", async () => {
    const shared = fakeContext();
    const supersonic = fakeContext();
    supersonic.resume = vi.fn(async () => { throw new Error("not allowed"); });
    const reported = [];
    const stop = onAudioResumeFailed(contexts => reported.push(...contexts));
    try {
      const result = await withAudioSuspended(() => "loaded", [shared, supersonic]);
      expect(result).toBe("loaded");
      expect(shared.state).toBe("running");
      expect(supersonic.state).toBe("suspended");
      expect(reported).toEqual([supersonic]);
    } finally { stop(); }
  });

  it("gives up on a resume that never settles", async () => {
    vi.useFakeTimers();
    try {
      const context = fakeContext();
      context.resume = vi.fn(() => new Promise(() => {}));
      const reported = [];
      const stop = onAudioResumeFailed(contexts => reported.push(...contexts));
      const work = withAudioSuspended(() => "loaded", [context]);
      await vi.advanceTimersByTimeAsync(RESUME_TIMEOUT_MS);
      await expect(work).resolves.toBe("loaded");
      expect(reported).toEqual([context]);
      stop();
    } finally { vi.useRealTimers(); }
  });

  it("releases waiting engines only after every resume has settled, with the outcome", async () => {
    const fast = fakeContext();
    const slow = fakeContext();
    let finishSlow;
    slow.resume = vi.fn(() => new Promise(resolve => {
      finishSlow = () => { slow.state = "running"; resolve(); };
    }));
    let finishWork;
    const work = withAudioSuspended(() => new Promise(resolve => { finishWork = resolve; }), [fast, slow]);
    await vi.waitFor(() => expect(finishWork).toBeTypeOf("function"));
    let outcome;
    void pendingAudioSuspension().then(value => { outcome = value; });
    finishWork();
    await vi.waitFor(() => expect(finishSlow).toBeTypeOf("function"));
    await Promise.resolve();
    expect(outcome).toBeUndefined();
    finishSlow();
    await work;
    expect(outcome).toEqual({ failed: [] });
    expect(slow.state).toBe("running");
  });
  it("keeps the suspension visible while a resume is pending, and queues new work behind it", async () => {
    const context = fakeContext();
    let finishResume;
    context.resume = vi.fn(() => new Promise(resolve => {
      finishResume = () => { context.state = "running"; context.log.push("resume"); resolve(); };
    }));
    const first = withAudioSuspended(() => "first", [context]);
    await vi.waitFor(() => expect(finishResume).toBeTypeOf("function"));
    // An engine arriving now must still see the barrier.
    expect(pendingAudioSuspension()).toBeInstanceOf(Promise);
    expect(audioSuspendedForWork()).toBe(true);
    const secondRan = vi.fn(() => context.state);
    const second = withAudioSuspended(secondRan, [context]);
    await Promise.resolve();
    expect(secondRan).not.toHaveBeenCalled();
    context.resume = vi.fn(async () => { context.log.push("resume"); context.state = "running"; });
    finishResume();
    await expect(first).resolves.toBe("first");
    await expect(second).resolves.toBe("suspended");
    expect(context.log).toEqual(["suspend", "resume", "suspend", "resume"]);
    expect(pendingAudioSuspension()).toBeUndefined();
  });

  it("does not run the work when a playing context cannot be paused, and resumes the others", async () => {
    const paused = fakeContext();
    const stubborn = fakeContext();
    stubborn.suspend = vi.fn(async () => { throw new Error("cannot suspend"); });
    const work = vi.fn();
    await expect(withAudioSuspended(work, [paused, stubborn])).rejects.toMatchObject({
      name: "AudioSuspendFailedError", contexts: [stubborn] });
    expect(work).not.toHaveBeenCalled();
    expect(paused.state).toBe("running");
    expect(paused.log).toEqual(["suspend", "resume"]);
    expect(audioSuspendedForWork()).toBe(false);
  });

  it("gives up on a suspend that never settles", async () => {
    vi.useFakeTimers();
    try {
      const context = fakeContext();
      context.suspend = vi.fn(() => new Promise(() => {}));
      const work = vi.fn();
      const result = withAudioSuspended(work, [context]);
      const check = expect(result).rejects.toMatchObject({ name: "AudioSuspendFailedError" });
      await vi.advanceTimersByTimeAsync(SUSPEND_TIMEOUT_MS);
      await check;
      expect(work).not.toHaveBeenCalled();
      expect(audioSuspendedForWork()).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

describe("WebKit-only pause", () => {
  it("pauses audio for heavy work on WebKit only", async () => {
    const { isWebKitAudio } = await import("./audio-suspension.js");
    const ua = userAgent => ({ userAgent, maxTouchPoints: 0 });
    expect(isWebKitAudio(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"))).toBe(true);
    expect(isWebKitAudio(ua("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1"))).toBe(true);
    expect(isWebKitAudio({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", maxTouchPoints: 5 })).toBe(true);
    expect(isWebKitAudio(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"))).toBe(false);
    expect(isWebKitAudio(ua("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"))).toBe(false);
    expect(isWebKitAudio(ua("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"))).toBe(false);
    expect(isWebKitAudio(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0"))).toBe(false);
  });

  it("runs the work at once, without suspending, when the policy is off", async () => {
    const { withAudioSuspended, setAudioSuspensionPolicy, audioSuspendedForWork } = await import("./audio-suspension.js");
    const context = { state: "running", suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}) };
    setAudioSuspensionPolicy(false);
    try {
      expect(await withAudioSuspended(() => {
        expect(audioSuspendedForWork()).toBe(false);
        return 7;
      }, [context])).toBe(7);
      expect(context.suspend).not.toHaveBeenCalled();
    } finally { setAudioSuspensionPolicy(null); }
  });
});

describe("Load Now (silence wait override)", () => {
  it("lasts while a load holds it, tells listeners, and can be ended", async () => {
    vi.useFakeTimers();
    const { overrideSilenceWait, silenceWaitOverridden, endSilenceOverride, onSilenceWaitOverride, holdSilenceOverride,
      SILENCE_OVERRIDE_MS } = await import("./audio-suspension.js");
    const listener = vi.fn();
    const stop = onSilenceWaitOverride(listener);
    const release = holdSilenceOverride();
    try {
      expect(silenceWaitOverridden()).toBe(false);
      overrideSilenceWait();
      expect(listener).toHaveBeenCalledOnce();
      expect(silenceWaitOverridden()).toBe(true);
      vi.advanceTimersByTime(SILENCE_OVERRIDE_MS + 1);
      expect(silenceWaitOverridden()).toBe(false);
      overrideSilenceWait();
      endSilenceOverride();
      expect(silenceWaitOverridden()).toBe(false);
    } finally { release(); stop(); vi.useRealTimers(); }
  });

  it("ends with the last load holding it, not the first to finish", async () => {
    const { overrideSilenceWait, silenceWaitOverridden, holdSilenceOverride } = await import("./audio-suspension.js");
    const background = holdSilenceOverride();
    const chosen = holdSilenceOverride();
    overrideSilenceWait();
    background();
    background();
    expect(silenceWaitOverridden()).toBe(true);
    chosen();
    expect(silenceWaitOverridden()).toBe(false);
  });

  it("is brief when nothing holds it", async () => {
    vi.useFakeTimers();
    const { overrideSilenceWait, silenceWaitOverridden, SILENCE_OVERRIDE_IDLE_MS } = await import("./audio-suspension.js");
    try {
      overrideSilenceWait();
      expect(silenceWaitOverridden()).toBe(true);
      vi.advanceTimersByTime(SILENCE_OVERRIDE_IDLE_MS + 1);
      expect(silenceWaitOverridden()).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});
