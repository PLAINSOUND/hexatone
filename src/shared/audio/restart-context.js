import { audioSuspendedForWork, isSuspendedForWork } from "./audio-suspension.js";

// A context paused on purpose for heavy work (a SoundFont load, possibly by
// another engine's recovery) has a frozen clock that says nothing about its
// health. Recovery checks wait that pause out instead of counting it.
const pausedForWork = context => isSuspendedForWork(context) || audioSuspendedForWork();
// How often a recovery check samples the audio clock: a render quantum is
// about 3 ms, so a running clock shows progress at the first or second look.
export const PROGRESS_POLL_MS = 15;

export async function verifyAudioClock(context, timeoutMs = 1200) {
  if (!context || context.state === "closed")
    throw new Error("AudioContext is unavailable or closed");
  let initialTime = context.currentTime;
  let elapsed = 0;
  let paused = false;
  let last = Date.now();
  while (elapsed < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, PROGRESS_POLL_MS));
    const now = Date.now();
    const step = now - last;
    last = now;
    if (context.state === "closed") break;
    if (pausedForWork(context)) {
      paused = true;
      continue;
    }
    if (paused) {
      // Measure progress from the end of the pause.
      paused = false;
      initialTime = context.currentTime;
      continue;
    }
    elapsed += step;
    if (context.state === "running" && context.currentTime > initialTime) return;
  }
  throw new Error(
    `Audio clock did not advance (context ${context.state}, time ${context.currentTime})`,
  );
}

// Rejects after timeoutMs, not counting time while audio is paused for work.
export function activeTimeout(timeoutMs, message, context) {
  let timer;
  const promise = new Promise((_, reject) => {
    let elapsed = 0;
    let last = Date.now();
    timer = setInterval(() => {
      const now = Date.now();
      const step = now - last;
      last = now;
      if (pausedForWork(context)) return;
      elapsed += step;
      if (elapsed >= timeoutMs) {
        clearInterval(timer);
        reject(new Error(message));
      }
    }, 50);
  });
  return { promise, cancel: () => clearInterval(timer) };
}

// Resolves with the context once its clock advances again.
export async function restartAudioContext(context, timeoutMs = 2500) {
  if (!context || context.state === "closed")
    throw new Error("AudioContext is unavailable or closed");
  let active = true;
  // Call suspend in the original gesture, including running-but-frozen contexts.
  // During a pause for work, resume() waits for that pause to end.
  const work = (async () => {
    await context.suspend();
    if (!active) throw new Error("AudioContext restart was abandoned");
    await context.resume();
    await verifyAudioClock(context);
  })();
  const timeout = activeTimeout(timeoutMs, "AudioContext restart timed out", context);
  try {
    await Promise.race([work, timeout.promise]);
    return context;
  } finally {
    active = false;
    timeout.cancel();
  }
}
