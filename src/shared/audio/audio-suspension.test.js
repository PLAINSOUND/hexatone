import { afterEach, describe, expect, it, vi } from "vitest";
import { audioSuspendedForWork, isSuspendedForWork, registerAudioContextProvider,
  withAudioSuspended } from "./audio-suspension.js";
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
});
