import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForAudioTime, waitForContextRunning, waitForOutputFlowing } from "./audio-readiness.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("waitForAudioTime", () => {
  it("resolves when the audio clock reaches the time", async () => {
    const context = { state: "running", currentTime: 1 };
    let done = false;
    const waiting = waitForAudioTime(context, 1.04).then(result => { done = result; });
    await vi.advanceTimersByTimeAsync(30);
    expect(done).toBe(false);
    context.currentTime = 1.04;
    await vi.advanceTimersByTimeAsync(20);
    await waiting;
    expect(done).toBe(true);
  });
  it("gives up after its bound when the clock is frozen", async () => {
    const context = { state: "running", currentTime: 1 };
    const waiting = waitForAudioTime(context, 1.04, { maxWaitMs: 60 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(waiting).resolves.toBe(false);
  });
});

describe("waitForContextRunning", () => {
  it("resolves on the statechange event", async () => {
    const context = Object.assign(new EventTarget(), { state: "suspended" });
    let done = false;
    const waiting = waitForContextRunning(context, { checkMs: 10_000 }).then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    context.state = "running";
    context.dispatchEvent(new Event("statechange"));
    await waiting;
    expect(done).toBe(true);
  });
  it("rejects when the check cancels it", async () => {
    const context = Object.assign(new EventTarget(), { state: "suspended" });
    let cancelled = false;
    const waiting = waitForContextRunning(context, { check: () => { if (cancelled) throw new Error("superseded"); } });
    const rejection = expect(waiting).rejects.toThrow("superseded");
    cancelled = true;
    await vi.advanceTimersByTimeAsync(60);
    await rejection;
  });
});

describe("waitForOutputFlowing", () => {
  it("resolves once the playback timestamp advances", async () => {
    const context = { state: "running", contextTime: 0,
      getOutputTimestamp() { return { contextTime: this.contextTime, performanceTime: this.contextTime ? 5 : 0 }; } };
    const waiting = waitForOutputFlowing(context, { maxWaitMs: 500 });
    await vi.advanceTimersByTimeAsync(50);
    context.contextTime = 0.01;
    await vi.advanceTimersByTimeAsync(20);
    context.contextTime = 0.02;
    await vi.advanceTimersByTimeAsync(20);
    const result = await waiting;
    expect(result.signal).toBe("output-flowing");
    expect(result.waitedMs).toBeLessThan(200);
  });
  it("waits the full bound without a playback timestamp", async () => {
    const waiting = waitForOutputFlowing({ state: "running" }, { maxWaitMs: 500 });
    await vi.advanceTimersByTimeAsync(500);
    await expect(waiting).resolves.toMatchObject({ signal: "unsupported" });
  });
  it("times out when output never starts", async () => {
    const context = { state: "running", getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }) };
    const waiting = waitForOutputFlowing(context, { maxWaitMs: 100 });
    await vi.advanceTimersByTimeAsync(120);
    await expect(waiting).resolves.toMatchObject({ signal: "timeout" });
  });
});
