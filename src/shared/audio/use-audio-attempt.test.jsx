import { act, cleanup, render } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import useAudioAttempt, { ATTEMPT_POLL_MS, ATTEMPT_SETTLE_MS } from "./use-audio-attempt.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const setup = () => {
  vi.useFakeTimers();
  let starting = true;
  let attempt;
  const onPhase = vi.fn();
  function Harness() {
    attempt = useAudioAttempt(() => starting, { onPhase });
    return null;
  }
  render(<Harness />);
  return { attempt: () => attempt, started: () => { starting = false; }, onPhase,
    wait: ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); }) };
};

it("stays open while the work runs, then closes as soon as audio starts", async () => {
  const { attempt, started, wait } = setup();
  act(() => attempt().begin({ tap: true }));
  expect(attempt()).toMatchObject({ phase: "running", open: true, running: true });
  await wait(ATTEMPT_SETTLE_MS * 2);
  expect(attempt().phase).toBe("running");
  act(() => attempt().end());
  expect(attempt()).toMatchObject({ phase: "settling", open: true, running: false });
  started();
  await wait(ATTEMPT_POLL_MS);
  expect(attempt()).toMatchObject({ phase: "idle", open: false });
});

it("closes at once when audio already runs as the work returns", async () => {
  const { attempt, started } = setup();
  act(() => attempt().begin());
  started();
  act(() => attempt().end());
  expect(attempt().phase).toBe("idle");
});

it("asks for Retry when a tapped attempt runs out of time, until audio starts", async () => {
  const { attempt, started, wait } = setup();
  act(() => attempt().begin({ tap: true }));
  act(() => attempt().end());
  await wait(ATTEMPT_SETTLE_MS - ATTEMPT_POLL_MS);
  expect(attempt().phase).toBe("settling");
  await wait(ATTEMPT_POLL_MS);
  expect(attempt()).toMatchObject({ phase: "unstarted", open: false, unstarted: true });
  started();
  await wait(ATTEMPT_POLL_MS);
  expect(attempt().phase).toBe("idle");
});

it("returns to the tap prompt when the first interaction's wake runs out of time", async () => {
  const { attempt, wait } = setup();
  act(() => attempt().begin());
  act(() => attempt().end());
  await wait(ATTEMPT_SETTLE_MS);
  expect(attempt().phase).toBe("idle");
});

it("settles only when overlapping work has all returned", async () => {
  const { attempt } = setup();
  act(() => { attempt().begin(); attempt().begin({ tap: true }); });
  act(() => attempt().end());
  expect(attempt().phase).toBe("running");
  act(() => attempt().end());
  expect(attempt().phase).toBe("settling");
});

it("reports each step of an attempt, with times, for the audio report", async () => {
  const { attempt, started, wait, onPhase } = setup();
  act(() => attempt().begin({ tap: true }));
  await wait(400);
  act(() => attempt().end());
  await wait(2 * ATTEMPT_POLL_MS);
  started();
  await wait(ATTEMPT_POLL_MS);
  expect(onPhase.mock.calls).toEqual([
    ["audio-attempt-start", { tap: true }],
    ["audio-attempt-settling", { runningMs: 400 }],
    ["audio-attempt-end", { outcome: "started", totalMs: 400 + 3 * ATTEMPT_POLL_MS, settlingMs: 3 * ATTEMPT_POLL_MS }],
  ]);
});

it("reports a tapped attempt that ran out of time, and a later start", async () => {
  const { attempt, started, wait, onPhase } = setup();
  act(() => attempt().begin({ tap: true }));
  act(() => attempt().end());
  await wait(ATTEMPT_SETTLE_MS);
  expect(onPhase).toHaveBeenLastCalledWith("audio-attempt-end",
    { outcome: "unstarted", totalMs: ATTEMPT_SETTLE_MS, settlingMs: ATTEMPT_SETTLE_MS });
  started();
  await wait(ATTEMPT_POLL_MS);
  expect(onPhase).toHaveBeenLastCalledWith("audio-attempt-end", expect.objectContaining({ outcome: "started-later" }));
});

it("reports the first interaction's wake giving up", async () => {
  const { attempt, wait, onPhase } = setup();
  act(() => attempt().begin());
  act(() => attempt().end());
  await wait(ATTEMPT_SETTLE_MS);
  expect(onPhase).toHaveBeenLastCalledWith("audio-attempt-end", expect.objectContaining({ outcome: "gave-up" }));
});
