import { allowAudioAttacks } from "./attack-gate.js";

// Blocking an audio thread while its context renders (as a SoundFont load
// does) leaves WebKit's output with extra delay that only quitting Safari
// clears. The same block with every context suspended leaves none, and Safari
// stalls all of a page's contexts together. Heavy worklet work therefore runs
// inside withAudioSuspended, which suspends every app context first.

const providers = new Set();
const held = new Set();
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
  return held.has(context);
}
// True while any such suspension is in progress.
export function audioSuspendedForWork() {
  return session !== null;
}

function collectContexts(extra) {
  const contexts = new Set(extra);
  for (const provider of providers) {
    try { for (const context of provider() ?? []) contexts.add(context); }
    catch { /* A failed provider has nothing to suspend. */ }
  }
  return [...contexts].filter(context => context?.state === "running" &&
    typeof context.suspend === "function" && typeof context.resume === "function");
}

function hold(context, released) {
  const own = Object.getOwnPropertyDescriptor(context, "resume");
  const original = context.resume;
  // Other code resumes contexts on gestures and recovery. Until the work is
  // done, those calls wait rather than restart rendering mid-load.
  context.resume = () => released.then(() => original.call(context));
  held.add(context);
  return () => {
    if (own) Object.defineProperty(context, "resume", own);
    else delete context.resume;
    held.delete(context);
    return original.call(context);
  };
}

// Calls overlapping in time share one suspension. extraContexts are included
// with the registered ones when this call starts the suspension.
export async function withAudioSuspended(work, extraContexts = []) {
  if (!session) {
    let release;
    const released = new Promise(resolve => { release = resolve; });
    const contexts = collectContexts(extraContexts);
    const restores = contexts.map(context => hold(context, released));
    session = { depth: 0, contexts, restores, release,
      ready: Promise.all(contexts.map(context => context.suspend().catch(() => {}))) };
  }
  const current = session;
  current.depth++;
  try {
    await current.ready;
    return await work();
  } finally {
    if (--current.depth === 0) {
      session = null;
      // A resume that fails (no user activation) leaves the context suspended
      // and visible to the recovery watchdog, which offers Retry.
      await Promise.all(current.restores.map(restore => Promise.resolve(restore()).catch(() => {})));
      for (const context of current.contexts) if (context.state === "running") allowAudioAttacks(context);
      current.release();
    }
  }
}
