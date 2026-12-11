import { allowAudioAttacks } from "./attack-gate.js";

// Blocking an audio thread while its context renders (as a SoundFont load
// does) leaves WebKit's output with extra delay that only quitting Safari
// clears. The same block with every context suspended leaves none, and Safari
// stalls all of a page's contexts together. Heavy worklet work therefore runs
// inside withAudioSuspended, which suspends every app context first.

const providers = new Set();
const lastSuspension = new WeakMap();
let session = null;

// The app registers its engines' contexts. Returns an unregister function.
export function registerAudioContextProvider(provider) {
  providers.add(provider);
  return () => providers.delete(provider);
}

// Every registered app context that is not closed (for diagnostics).
export function registeredAudioContexts() {
  const contexts = new Set();
  for (const provider of providers) {
    try { for (const context of provider() ?? []) if (context && context.state !== "closed") contexts.add(context); }
    catch { /* A failed provider has nothing to report. */ }
  }
  return [...contexts];
}

// True while a context is suspended on purpose for heavy worklet work.
export function isSuspendedForWork(context) {
  return lastSuspension.get(context)?.pending === true;
}
// A watchdog sample from before a bank commit cannot establish render progress
// after it, even when the entire commit falls between two watchdog samples.
export function audioSuspensionFor(context) {
  return lastSuspension.get(context);
}
// True while any such suspension is in progress.
export function audioSuspendedForWork() {
  return session !== null;
}

// A new engine can itself start rendering as soon as its context is created.
export function pendingAudioSuspension() {
  return session?.released;
}

function collectContexts(extra) {
  const contexts = new Set(extra);
  for (const provider of providers) {
    try { for (const context of provider() ?? []) contexts.add(context); }
    catch { /* A failed provider has nothing to suspend. */ }
  }
  return [...contexts].filter(context => context && context.state !== "closed" &&
    typeof context.suspend === "function" && typeof context.resume === "function");
}

function hold(context) {
  const running = context.state === "running";
  const own = Object.getOwnPropertyDescriptor(context, "resume");
  const original = context.resume;
  let wake;
  let resumeRequested;
  context.resume = () => {
    if (!resumeRequested) resumeRequested = new Promise((resolve, reject) => {
      wake = { resolve, reject };
    });
    return resumeRequested;
  };
  const suspension = { pending: true, resumeFailed: false };
  lastSuspension.set(context, suspension);
  return {
    suspended: running ? context.suspend().catch(() => {}) : Promise.resolve(),
    async restore() {
      if (own) Object.defineProperty(context, "resume", own);
      else delete context.resume;

      if (context.state === "closed" || (!running && !wake)) {
        suspension.pending = false;
        wake?.resolve();
        return;
      }
      try {
        await original.call(context);
        wake?.resolve();
      } catch (error) {
        suspension.resumeFailed = true;
        wake?.reject(error);
      } finally {
        suspension.pending = false;
      }
    },
  };
}

export async function withAudioSuspended(work, extraContexts = []) {
  if (!session) {
    let release;
    const released = new Promise(resolve => { release = resolve; });
    session = { depth: 0, holds: new Map(), release, released };
  }
  const current = session;
  current.depth++;
  try {
    for (const context of collectContexts(extraContexts)) {
      if (!current.holds.has(context)) current.holds.set(context, hold(context));
    }
    await Promise.all([...current.holds.values()].map(entry => entry.suspended));
    return await work();
  } finally {
    if (--current.depth === 0) {
      session = null;
      const resumes = [];
      for (const [context, entry] of current.holds) {
        resumes.push(Promise.resolve(entry.restore()).then(() => {
          if (context.state === "running") allowAudioAttacks(context);
        }).catch(() => {}));
      }
      current.release();
      await Promise.all(resumes);
    }
  }
}
