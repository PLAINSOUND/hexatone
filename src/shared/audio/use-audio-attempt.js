import { useCallback, useEffect, useRef, useState } from "preact/hooks";

// How long engines may keep coming up after a gesture's work returns (a
// SoundFont loading, a slow worklet) before the attempt counts as failed.
export const ATTEMPT_SETTLE_MS = 15000;
// How often an open attempt checks whether audio has started.
export const ATTEMPT_POLL_MS = 250;

// One attempt to start audio, from the gesture that begins it (a tap on the
// banner, Retry, or the first interaction's wake) to audio running.
//
// phase:
// - "idle": no attempt.
// - "running": the gesture's work is in progress (begin until end).
// - "settling": the work returned; engines may still be coming up. Ends as
//   soon as stillStarting() is false, checked at once and every
//   ATTEMPT_POLL_MS, or after ATTEMPT_SETTLE_MS.
// - "unstarted": an attempt begun with tap (a tap on the banner or Retry,
//   as opposed to the first interaction's wake) that ran out of time. The
//   banner asks for a deliberate Retry rather than restarting on every tap.
//   Ends when audio starts by other means, or with the next attempt.
// While running or settling (open), the banner says "Starting audio…" and
// never asks for the tap.
//
// onPhase(name, detail) reports each step for the audio report, with times:
// "audio-attempt-start" { tap }, "audio-attempt-settling" { runningMs },
// "audio-attempt-end" { outcome: "started" | "unstarted" | "gave-up" |
// "started-later", totalMs, settlingMs }.
export default function useAudioAttempt(stillStarting, { settleMs = ATTEMPT_SETTLE_MS, pollMs = ATTEMPT_POLL_MS,
  onPhase = null } = {}) {
  const [phase, setPhase] = useState("idle");
  const check = useRef(stillStarting);
  check.current = stillStarting;
  const report = useRef(onPhase);
  report.current = onPhase;
  const startedAt = useRef(0);
  const settledAt = useRef(0);
  const emit = (name, detail) => {
    try { report.current?.(name, detail); } catch { /* Diagnostics cannot stop an attempt. */ }
  };
  // Overlapping work (the first interaction's wake and a tap) ends together.
  const running = useRef(0);
  const tapped = useRef(false);
  const deadline = useRef(0);
  const begin = useCallback(({ tap = false } = {}) => {
    if (!running.current) startedAt.current = Date.now();
    running.current++;
    if (tap) tapped.current = true;
    emit("audio-attempt-start", { tap });
    setPhase("running");
  }, []);
  const end = useCallback(() => {
    running.current = Math.max(0, running.current - 1);
    if (running.current) return;
    settledAt.current = Date.now();
    deadline.current = settledAt.current + settleMs;
    emit("audio-attempt-settling", { runningMs: settledAt.current - startedAt.current });
    setPhase("settling");
  }, [settleMs]);
  useEffect(() => {
    if (phase !== "settling" && phase !== "unstarted") return undefined;
    const tick = () => {
      let starting = true;
      try { starting = check.current(); } catch { /* Judge again on the next tick. */ }
      const now = Date.now();
      const times = { totalMs: now - startedAt.current, settlingMs: now - settledAt.current };
      if (!starting) {
        emit("audio-attempt-end", { outcome: phase === "settling" ? "started" : "started-later", ...times });
        tapped.current = false;
        setPhase("idle");
      } else if (phase === "settling" && now >= deadline.current) {
        emit("audio-attempt-end", { outcome: tapped.current ? "unstarted" : "gave-up", ...times });
        setPhase(tapped.current ? "unstarted" : "idle");
        tapped.current = false;
      }
    };
    tick();
    const timer = setInterval(tick, pollMs);
    return () => clearInterval(timer);
  }, [phase, pollMs]);
  return { phase, open: phase === "running" || phase === "settling", running: phase === "running",
    unstarted: phase === "unstarted", begin, end };
}
