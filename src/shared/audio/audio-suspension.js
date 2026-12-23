import { allowAudioAttacks } from "./attack-gate.js";

// Blocking an audio thread while its context renders (as a SoundFont load
// does) leaves WebKit's output with extra delay that only quitting Safari
// clears. The same block with every context suspended leaves none, and Safari
// stalls all of a page's contexts together. Heavy worklet work therefore runs
// inside withAudioSuspended, which suspends every app context first.
//
// WEBKIT-ONLY PAUSE: only WebKit (Safari, and every browser on iOS/iPadOS)
// suspends the contexts. Elsewhere withAudioSuspended runs the work at once,
// without pausing other engines. Either way, a staged SoundFont commits only
// once every engine is silent (see otherAudioSilent and commitStagedBank in
// fluidsynth/index.js), so a pause or a blocked render thread cuts no sound.

// WebKit, as opposed to Blink or Gecko. Blink also advertises AppleWebKit;
// every iOS/iPadOS browser (including CriOS and FxiOS) is WebKit.
export function isWebKitAudio(device = globalThis.navigator) {
  const ua = device?.userAgent ?? "";
  const iOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && (device?.maxTouchPoints ?? 0) > 1);
  return iOS || (/AppleWebKit\//.test(ua) && !/(?:Chrome|Chromium|Edg|OPR|Android)\//.test(ua) && !/Android/.test(ua));
}
let suspensionPolicy = null;
// Tests can force the policy; null restores browser detection.
export function setAudioSuspensionPolicy(enabled) {
  suspensionPolicy = enabled == null ? null : !!enabled;
}
export function heavyWorkSuspendsAudio() {
  return suspensionPolicy ?? isWebKitAudio();
}

// Silence of every engine, as the app reports it: each check returns true
// when its engines are silent. A staged SoundFont commits only then.
const silenceChecks = new Set();
export function registerSilenceCheck(check) {
  silenceChecks.add(check);
  return () => silenceChecks.delete(check);
}
export function otherAudioSilent() {
  for (const check of silenceChecks) {
    try { if (check() === false) return false; }
    catch { /* A failed check cannot hold a bank switch forever. */ }
  }
  return true;
}

// Load Now: the user lets a SoundFont load that waits for silence go ahead.
// The app first pauses playback and releases every note (see
// setLoadNowPreparation), so room can be made for the bank. The override
// covers every wait of the loads in progress: for silence, for room, and for
// the switch. Each load, recall or restore that has waited holds it
// (silenceOverrideHoldOnWait) until it ends, however it ends; the override
// ends with the last hold, so one load finishing does not end it for another
// still waiting.
// SILENCE_OVERRIDE_MS is only a backstop against a hold never released.
// Pressed with nothing holding it, it lasts SILENCE_OVERRIDE_IDLE_MS.
export const SILENCE_OVERRIDE_MS = 60000;
export const SILENCE_OVERRIDE_IDLE_MS = 3000;
let silenceOverrideUntil = 0;
const overrideHolds = new Set();
// Holds from a load's first wait for silence until the load ends: a load
// that never waited (a download, a bank that fits) does not keep Load Now on.
// wait() takes the hold (once); end() releases it for good.
export function silenceOverrideHoldOnWait() {
  let release = null;
  let ended = false;
  return {
    wait() { if (!release && !ended) release = holdSilenceOverride(); },
    end() { ended = true; release?.(); },
  };
}
// Returns the release function; calling it more than once does nothing.
export function holdSilenceOverride() {
  const hold = {};
  overrideHolds.add(hold);
  return () => {
    if (!overrideHolds.delete(hold)) return;
    if (!overrideHolds.size) silenceOverrideUntil = 0;
  };
}
const overrideListeners = new Set();
let loadNowPreparation = null;
// The app's pause-and-release step, run before the override begins.
// Returns a function that removes it.
export function setLoadNowPreparation(prepare) {
  loadNowPreparation = prepare;
  return () => { if (loadNowPreparation === prepare) loadNowPreparation = null; };
}
// Whether Load Now will also stop playback, for its button label.
let loadNowStopsPlayback = false;
const loadNowLabelListeners = new Set();
export function setLoadNowStopsPlayback(stops) {
  if (loadNowStopsPlayback === !!stops) return;
  loadNowStopsPlayback = !!stops;
  for (const listener of loadNowLabelListeners) {
    try { listener(); } catch { /* One listener cannot stop the others. */ }
  }
}
export function loadNowLabel() {
  return loadNowStopsPlayback ? "Stop Playback & Load" : "Load Now";
}
export function onLoadNowLabelChange(listener) {
  loadNowLabelListeners.add(listener);
  return () => loadNowLabelListeners.delete(listener);
}
export function overrideSilenceWait() {
  try { loadNowPreparation?.(); }
  catch { /* A failed pause still lets the load go ahead. */ }
  silenceOverrideUntil = Date.now() + (overrideHolds.size ? SILENCE_OVERRIDE_MS : SILENCE_OVERRIDE_IDLE_MS);
  for (const listener of overrideListeners) {
    try { listener(); } catch { /* One listener cannot stop the others. */ }
  }
}
export function silenceWaitOverridden() {
  return Date.now() < silenceOverrideUntil;
}
// Ends the override at once, whatever holds it (tests, teardown).
export function endSilenceOverride() {
  silenceOverrideUntil = 0;
}
export function onSilenceWaitOverride(listener) {
  overrideListeners.add(listener);
  return () => overrideListeners.delete(listener);
}

const providers = new Set();
const lastSuspension = new WeakMap();
const resumeFailureListeners = new Set();
let session = null;
// A suspend or resume that neither resolves nor rejects (a WebKit
// interruption can do this) must not hold the work's caller, or engines
// waiting to start, forever.
export const RESUME_TIMEOUT_MS = 3000;
export const SUSPEND_TIMEOUT_MS = 2000;

// The work did not run: a context that was playing could not be paused.
export class AudioSuspendFailedError extends Error {
  constructor(contexts) {
    super("Audio could not be paused for the SoundFont load");
    this.name = "AudioSuspendFailedError";
    this.contexts = contexts;
  }
}

const settleWithin = (promise, ms, message) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  })]).finally(() => clearTimeout(timer));
};

// Called with the contexts that did not run again after heavy work, as soon
// as that is known. The work itself still succeeds: a loaded bank stays
// loaded, and recovery needs only these contexts. Returns an unsubscribe.
export function onAudioResumeFailed(listener) {
  resumeFailureListeners.add(listener);
  return () => resumeFailureListeners.delete(listener);
}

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
// True while any such suspension is in progress, including its resume phase.
export function audioSuspendedForWork() {
  return session !== null;
}

// A new engine can itself start rendering as soon as its context is created.
// Present from the first suspend until every held context has resumed or
// failed to; resolves then with { failed: [contexts] }.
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
    running,
    // Settles in bounded time; whether the context paused is judged by its
    // state afterwards, not by the promise.
    suspended: running
      ? settleWithin(Promise.resolve().then(() => context.suspend()), SUSPEND_TIMEOUT_MS, "suspend timed out").catch(() => {})
      : Promise.resolve(),
    async restore() {
      if (own) Object.defineProperty(context, "resume", own);
      else delete context.resume;

      if (context.state === "closed" || (!running && !wake)) {
        suspension.pending = false;
        wake?.resolve();
        return;
      }
      try {
        await settleWithin(Promise.resolve().then(() => original.call(context)), RESUME_TIMEOUT_MS,
          `Audio did not resume (${context.state})`);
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
  // WEBKIT-ONLY PAUSE (see the top of this file).
  if (!heavyWorkSuspendsAudio()) return work();
  // A session that is already resuming cannot take new work: wait for it to
  // finish, then start a fresh suspension.
  while (session?.resuming) await session.released;
  if (!session) {
    let release;
    const released = new Promise(resolve => { release = resolve; });
    session = { depth: 0, holds: new Map(), release, released, resuming: false };
  }
  const current = session;
  current.depth++;
  try {
    for (const context of collectContexts(extraContexts)) {
      if (!current.holds.has(context)) current.holds.set(context, hold(context));
    }
    await Promise.all([...current.holds.values()].map(entry => entry.suspended));
    // Every context that was playing must have stopped before heavy work.
    const stillRunning = [...current.holds].filter(([context, entry]) =>
      entry.running && context.state === "running").map(([context]) => context);
    if (stillRunning.length) throw new AudioSuspendFailedError(stillRunning);
    return await work();
  } finally {
    if (--current.depth === 0) {
      // Stays visible to new arrivals until every context has settled.
      current.resuming = true;
      const failed = [];
      await Promise.all([...current.holds].map(async ([context, entry]) => {
        try { await entry.restore(); }
        catch { /* Judged by the context's state below. */ }
        // Notes met this deliberate suspension; recovery and watchdog blocks
        // stay with their owners.
        if (context.state === "running") allowAudioAttacks(context, "interruption");
        else if (lastSuspension.get(context)?.resumeFailed) failed.push(context);
      }));
      // Waiters learn the final outcome, not a resume still in flight.
      if (session === current) session = null;
      current.release({ failed });
      if (failed.length) {
        for (const listener of resumeFailureListeners) {
          try { listener(failed); }
          catch { /* One listener cannot stop the others. */ }
        }
      }
    }
  }
}
