// Engine start signals, in place of fixed sleeps. Each waits on the audio
// state itself, with a wall-clock bound so a frozen context cannot hang.

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Resolve when the context's own clock reaches `time` (seconds): a gate ramp
// scheduled on the audio clock has then actually finished.
export async function waitForAudioTime(context, time, { maxWaitMs = 2000 } = {}) {
  const started = performance.now();
  while (context.state !== "closed" && !(context.currentTime >= time) &&
      performance.now() - started < maxWaitMs)
    await sleep(Math.min(50, Math.max(1, (time - context.currentTime) * 1000)));
  return context.currentTime >= time;
}

// Resolve when the context runs, on its statechange event. check() runs on
// each state change and every checkMs, and throws to cancel the wait.
export function waitForContextRunning(context, { check = () => {}, checkMs = 50 } = {}) {
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (error) => {
      clearInterval(timer);
      context.removeEventListener?.("statechange", update);
      if (error) reject(error);
      else resolve();
    };
    function update() {
      try { check(); }
      catch (error) { finish(error); return; }
      if (context.state === "running") finish();
    }
    context.addEventListener?.("statechange", update);
    timer = setInterval(update, checkMs);
    update();
  });
}

// Resolve once the device is presenting this context's output: the playback
// timestamp is valid and advancing. Browsers without getOutputTimestamp wait
// the full bound, as before. Returns how readiness was decided.
export async function waitForOutputFlowing(context, { maxWaitMs = 500, pollMs = 10 } = {}) {
  const started = performance.now();
  const elapsed = () => performance.now() - started;
  if (typeof context.getOutputTimestamp !== "function") {
    await sleep(maxWaitMs);
    return { signal: "unsupported", waitedMs: elapsed() };
  }
  let previous = null;
  while (elapsed() < maxWaitMs) {
    let stamp = null;
    try { stamp = context.getOutputTimestamp(); }
    catch { /* Treated as not yet flowing. */ }
    const valid = context.state === "running" && stamp?.contextTime > 0 && stamp?.performanceTime > 0;
    if (valid && previous !== null && stamp.contextTime > previous)
      return { signal: "output-flowing", waitedMs: elapsed() };
    previous = valid ? stamp.contextTime : null;
    await sleep(pollMs);
  }
  return { signal: "timeout", waitedMs: elapsed() };
}
