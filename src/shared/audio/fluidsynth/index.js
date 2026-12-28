/**
 * Main-thread control bridge for the FluidSynth AudioWorklet.
 * The worklet owns the FluidSynth/WASM instance; this module exposes a virtual
 * MIDI output so Hexatone can reuse its existing MTS allocator and note lifecycle.
 */

import {
  peekSharedAudioContextNow,
  primeSharedSampleAudio,
  recoverSharedAudioContext,
} from "../sample/prime-shared-audio.js";
import { warnLog } from "../../../debug/logging.js";
import { createRecoveryGate } from "../recovery-gate.js";
import { createFluidMidiScheduler } from "./midi-scheduler.js";
import { readFluidSynthReverb } from "./reverb.js";
import { normalizeFluidSynthSmoothing, readFluidSynthSmoothing } from "./smoothing.js";
import { readWorkingSoundfont, soundfontDatabaseTiming, soundfontStorageKey } from "./soundfont-storage.js";
import { HOSTED_SOUNDFONTS, LAST_BANK_KEY, LAST_SOUNDFONT_KEY, rememberBankPreset } from "./soundfont-catalog.js";
import { createSoundfontSource } from "./soundfont-source.js";
import { readRecoverySoundfont } from "./recovery-source.js";
import { soundfontAdmission, soundfontCacheBudget } from "./cache-budget.js";
import { recordAudioRuntime, recordSoundfontLoad, registerFluidSynthLifecycleDiagnostics,
  startEngineTiming } from "../runtime-diagnostics.js";
import { heavyWorkSuspendsAudio, holdSilenceOverride, onSilenceWaitOverride, otherAudioSilent, silenceOverrideHoldOnWait,
  silenceWaitOverridden, withAudioSuspended } from "../audio-suspension.js";
import { waitForAudioTime } from "../audio-readiness.js";
import { getLatencyMeasurementEnabled, subscribeLatencyMeasurement } from "../runtime-diagnostics.js";

subscribeLatencyMeasurement(() => {
  engine?.node?.port.postMessage({ type: "latency-diagnostics", enabled: getLatencyMeasurementEnabled() });
});

let nextProcessorId = 0;
let disposedProcessors = 0;
let stoppedProcessors = 0;
const processorLifecycle = new Map();
export function getFluidSynthLifecycleDiagnostics() {
  return { created: nextProcessorId, disposalAcknowledged: disposedProcessors,
    finalCallbackAcknowledged: stoppedProcessors, processors: [...processorLifecycle.values()],
    meaning: "Disposed confirms synth/buffer destruction. Processing-stopped confirms a callback returned false; a disconnected processor may receive no further callback. Missing acknowledgements are unknown, not proof of continued processing." };
}
registerFluidSynthLifecycleDiagnostics(getFluidSynthLifecycleDiagnostics);

let enginePromise = null;
let engine = null;
let pendingLoad = null;
// Chosen (not prepared) loads in progress, queued or running. A loaded bank
// does not switch ahead of one that was not cancelled: it would replace that
// newer choice when it finished.
const chosenLoads = new Set();
// Only bank identities survive explicit shutdown. Sample data is reread from
// the browser library when the player is started again.
const restartBanks = new Map();
let restoringBanks;
let wasmBytesPromise = null;
let rebindGeneration = 0;
let nextSoundfontRequest = 0;
const engineListeners = new Set();
const failedNodes = new WeakSet();
const recoveryGates = new WeakMap();

function notifyEngineListeners(reason = "engine") {
  engineListeners.forEach((listener) => listener(engine, reason));
}

export function subscribeFluidSynthEngine(listener) {
  engineListeners.add(listener);
  return () => engineListeners.delete(listener);
}

// OFF disposes only FluidSynth, never the shared sample AudioContext.
export async function stopFluidSynthEngine({ naturalRelease = false, rememberBank = false } = {}) {
  recordAudioRuntime("fluidsynth-shutdown-start", { naturalRelease });
  if (enginePromise && !engine) {
    try { await enginePromise; } catch { /* Nothing left to dispose. */ }
  }
  restoringBanks?.controller.abort();
  restoringBanks = null;
  if (!rememberBank) restartBanks.clear();
  else {
    const cache = engine?.soundfontCache;
    const pinned = new Set(cache?.preparedKeys);
    const entries = cache?.restartEntries ?? (cache?.keys ?? []).map(key => [key, 0]);
    for (const [key] of [...entries].sort((a, b) => a[1] - b[1])) restartBanks.set(key, pinned.has(key));
  }
  ++rebindGeneration;
  const previous = engine;
  if (naturalRelease && previous?.node && !failedNodes.has(previous.node) && previous.soundfontId != null) {
    previous.stopping = true;
    previous.output?.resetClock();
    const released = waitForMessage(previous.node, message => message?.type === "release-complete", true);
    previous.node.port.postMessage({ type: "release-for-shutdown" });
    try { await released; }
    catch (error) { previous.stopping = false; throw error; }
  }
  engine = null;
  enginePromise = null;
  pendingLoad = null;
  if (!naturalRelease) previous?.output?.panic?.();
  if (previous?.node) {
    recoveryGates.get(previous.node)?.disconnect();
    previous.node.disconnect();
    markFluidNodeRetiring(previous.node);
    previous.node.port.postMessage({ type: "dispose" });
    retireFluidNode(previous.node);
    previous.node = null;
  }
  try {
    if (!rememberBank) {
      localStorage.removeItem(LAST_SOUNDFONT_KEY);
      sessionStorage.removeItem(LAST_SOUNDFONT_KEY);
      localStorage.removeItem(LAST_BANK_KEY);
    }
  } catch { /* Storage restrictions must not prevent shutdown. */ }
  notifyEngineListeners();
  recordAudioRuntime("fluidsynth-shutdown-detached");
}

// Release the worklet and its WASM heap when the page really unloads, so a
// reload on a phone does not start while this page's memory is still held.
// Remembered banks in storage are kept (rememberBank).
globalThis.addEventListener?.("pagehide", event => {
  if (!event.persisted && (engine || enginePromise)) void stopFluidSynthEngine({ rememberBank: true });
});

const baseUrl = import.meta.env.BASE_URL || "/";

// Breadcrumb for loads that never finish: if iOS kills the tab while a large
// bank loads, the next start of this tab finds it and reports it. A reload
// during a load leaves the same trace.
const LOAD_BREADCRUMB = "hexatone_soundfont_load_in_progress";
function markSoundfontLoad(detail) {
  try {
    if (detail) sessionStorage.setItem(LOAD_BREADCRUMB, JSON.stringify({ ...detail, startedAt: new Date().toISOString() }));
    else sessionStorage.removeItem(LOAD_BREADCRUMB);
  } catch { /* Session storage may be unavailable. */ }
}
try {
  const previous = sessionStorage.getItem(LOAD_BREADCRUMB);
  if (previous) {
    sessionStorage.removeItem(LOAD_BREADCRUMB);
    recordAudioRuntime("previous-soundfont-load-interrupted", JSON.parse(previous));
  }
} catch { /* Unavailable or malformed storage is not a load failure. */ }

// A native SoundFont load blocks the worklet thread for up to seconds. On
// WebKit, doing that while audio renders adds output delay that persists until
// Safari quits, so there every load runs with all audio contexts suspended
// (WEBKIT-ONLY PAUSE, see audio-suspension.js). Elsewhere it blocks the render
// thread FluidSynth shares with DSF and samples. On every browser a staged
// bank therefore commits only when every engine is silent, not just
// FluidSynth: the worklet checks its own output, the main thread the rest.
const COMMIT_RESULT_TYPES = ["soundfont-loaded", "soundfont-switch-error", "soundfont-room-result",
  "soundfont-commit-skipped"];
// If audio cannot be paused, the commit does not run: the staged bank stays in
// the worklet and is offered again after COMMIT_RETRY_MS, up to
// COMMIT_ATTEMPTS times; then the load fails with that reason.
const COMMIT_RETRY_MS = 1000;
const COMMIT_ATTEMPTS = 5;
// While another engine sounds, the commit is offered again this often. There
// is no limit: a bank switch waits for a gap, as it does for FluidSynth.
const SILENCE_RETRY_MS = 50;
const commitAttempts = new Map();
const waitingForSilence = new Set();
// Banks staged in a worklet, waiting to be switched in. Load Now commits a
// staged bank load at once, without waiting for the worklet to report its own
// silence: the bank loads alongside the notes still sounding. A reservation
// that must unload banks ("room") still waits for the worklet's silence, since
// a bank cannot be unloaded while any voice sounds; Load Now releases every
// note first, so that silence follows within a few render blocks.
const stagedRequests = new Map();
// A commit in progress: a second one for the same request would wait for an
// answer the worklet never sends, holding audio paused on WebKit.
const committingRequests = new Set();
onSilenceWaitOverride(() => {
  for (const [requestId, { node, context, kind }] of stagedRequests) {
    if (kind === "load") commitStagedBank(node, context, requestId);
  }
});
function commitStagedBank(node, context, requestId) {
  // Only a staged request can commit: a late ready report for a bank already
  // switched in, or for a cancelled one, is ignored.
  if (retiringNodes.has(node) || committingRequests.has(requestId) || !stagedRequests.has(requestId)) return;
  const overridden = silenceWaitOverridden();
  if (!overridden && !otherAudioSilent()) {
    if (!waitingForSilence.has(requestId)) {
      waitingForSilence.add(requestId);
      recordAudioRuntime("fluidsynth-commit-waiting-for-silence", { requestId });
    }
    node.port.postMessage({ type: "defer-pending-soundfont", requestId, retryAfterMs: SILENCE_RETRY_MS,
      giveUp: false, waiting: true });
    return;
  }
  waitingForSilence.delete(requestId);
  committingRequests.add(requestId);
  const committedKind = stagedRequests.get(requestId)?.kind;
  // A reservation and the bank load after it share a request id. If the load
  // was staged while the reservation's commit was still resuming audio, Load
  // Now commits it once that commit has finished.
  const commitFollowingLoad = () => {
    const staged = stagedRequests.get(requestId);
    if (staged?.kind === "load" && committedKind !== "load" && silenceWaitOverridden()) {
      commitStagedBank(staged.node, staged.context, requestId);
    }
  };
  recordAudioRuntime("fluidsynth-suspended-commit", { requestId, paused: heavyWorkSuspendsAudio(),
    ...(overridden ? { loadNow: true } : {}) });
  let done;
  void withAudioSuspended(async () => {
    // FluidSynth may have been turned off or replaced while audio was being
    // paused. A retired worklet never answers: resume everything at once.
    if (retiringNodes.has(node)) return;
    done = waitForMessage(node, data => data?.requestId === requestId &&
      COMMIT_RESULT_TYPES.includes(data.type), false, 60000);
    node.port.postMessage({ type: "commit-pending-soundfont", requestId });
    await done;
  }, [context]).then(() => {
    committingRequests.delete(requestId);
    commitAttempts.delete(requestId);
    commitFollowingLoad();
  }, error => {
    committingRequests.delete(requestId);
    if (error?.name !== "AudioSuspendFailedError" || retiringNodes.has(node)) {
      commitAttempts.delete(requestId);
      return; // The load request reports its own failure.
    }
    const attempts = (commitAttempts.get(requestId) ?? 0) + 1;
    const giveUp = attempts >= COMMIT_ATTEMPTS;
    if (giveUp) commitAttempts.delete(requestId);
    else commitAttempts.set(requestId, attempts);
    recordAudioRuntime("fluidsynth-commit-deferred", { requestId, attempts, giveUp });
    node.port.postMessage({ type: "defer-pending-soundfont", requestId, retryAfterMs: COMMIT_RETRY_MS,
      giveUp, reason: giveUp ? error.message : undefined });
  });
}

// Waits on each worklet, ended when the main thread retires it. A frozen or
// dead worklet cannot send "processor-disposed", and a wait held open on it
// would keep every engine suspended until its timeout.
const nodeWaits = new WeakMap();
// Marked before "dispose" is posted: no new work is sent to these worklets.
const retiringNodes = new WeakSet();
// Retired: their waits have ended, and a new one fails at once.
const retiredNodes = new WeakSet();
// Blocks each worklet has rendered, from its render-stats reports.
const renderedBlocks = new WeakMap();
function markFluidNodeRetiring(node) {
  if (node) retiringNodes.add(node);
}
function retireFluidNode(node) {
  if (!node) return;
  retiringNodes.add(node);
  retiredNodes.add(node);
  const waits = nodeWaits.get(node);
  if (!waits) return;
  nodeWaits.delete(node);
  for (const end of waits) end();
}

const waitForMessage = (node, predicate, failOnError = false, timeoutMs = 30000,
  { signal, observe } = {}) =>
  new Promise((resolve, reject) => {
    if (retiredNodes.has(node)) {
      reject(new DOMException("FluidSynth was turned off", "AbortError"));
      return;
    }
    let timeout;
    const onRetired = () => {
      cleanUp();
      reject(new DOMException("FluidSynth was turned off", "AbortError"));
    };
    if (!nodeWaits.has(node)) nodeWaits.set(node, new Set());
    nodeWaits.get(node).add(onRetired);
    const cleanUp = () => {
      nodeWaits.get(node)?.delete(onRetired);
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      node.port.removeEventListener("message", onMessage);
      node.removeEventListener?.("processorerror", onProcessorError);
    };
    const onAbort = () => {
      cleanUp();
      reject(signal.reason);
    };
    const onProcessorError = () => {
      cleanUp();
      reject(new Error("FluidSynth stopped responding. Restart the audio engine and try again."));
    };
    const onMessage = ({ data }) => {
      observe?.(data);
      if (data?.type === "error" && failOnError) {
        cleanUp();
        reject(new Error(data.message || "FluidSynth AudioWorklet failed"));
      } else if (predicate(data)) {
        cleanUp();
        resolve(data);
      } else if (data?.type === "processor-disposed") {
        cleanUp();
        reject(new DOMException("FluidSynth was turned off", "AbortError"));
      }
    };
    if (signal?.aborted) return onAbort();
    if (Number.isFinite(timeoutMs)) timeout = setTimeout(() => {
      cleanUp();
      reject(new Error("FluidSynth AudioWorklet did not respond in time"));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    node.port.addEventListener("message", onMessage);
    node.addEventListener?.("processorerror", onProcessorError);
    node.port.start();
  });

function adoptSoundfont(active, source, result, preferredPreset, retainSoundingVoices = false) {
  active.soundfontId = result.soundfontId;
  active.presets = result.presets || [];
  active.soundfontSource = source;
  active.pendingSoundfont = null;
  const requested = typeof preferredPreset === "string" ? preferredPreset.split(":").map(Number) : null;
  const selected = active.presets.find(p => p.bank === result.selectedPreset?.bank && p.program === result.selectedPreset?.program) ??
    active.presets.find(p => p.bank === requested?.[0] && p.program === requested?.[1]) ?? active.presets[0];
  if (selected) active.selectPreset(selected, { deferAttackProgram: retainSoundingVoices });
  if (!retainSoundingVoices) {
    active.setVolume(active.volume);
    active.setReverb(active.reverb);
  }
  try {
    const remembered = JSON.stringify({ name: source.name, url: source.url || "" });
    localStorage.setItem(LAST_SOUNDFONT_KEY, remembered);
    sessionStorage.setItem(LAST_SOUNDFONT_KEY, remembered);
    if (HOSTED_SOUNDFONTS.includes(source.name)) localStorage.setItem(LAST_BANK_KEY, source.name);
  } catch { /* Persistence must not interrupt playback. */ }
  if (selected) rememberBankPreset(soundfontStorageKey(source), `${selected.bank}:${selected.program}`);
  notifyEngineListeners("bank-selected");
}

async function createWorkletNode(context) {
  recordAudioRuntime("fluidsynth-worklet-module-start");
  wasmBytesPromise ??= (async () => {
    const wasmUrl = `${baseUrl}fluidsynth/fluidsynth.wasm`;
    let response;
    try {
      response = await fetch(wasmUrl);
    } catch (error) {
      throw new Error(`Could not fetch FluidSynth WASM from ${wasmUrl}: ${error.message}`, {
        cause: error,
      });
    }
    if (!response.ok) {
      throw new Error(`FluidSynth WASM request failed (${response.status}): ${wasmUrl}`);
    }
    return response.arrayBuffer();
  })().catch(error => {
    // Keep a successful download, never a failed one: Retry fetches again.
    wasmBytesPromise = null;
    throw error;
  });
  const wasmBytes = await wasmBytesPromise;
  const processorUrl = `${baseUrl}fluidsynth/processor.js`;
  try {
    await context.audioWorklet.addModule(processorUrl);
  } catch (error) {
    throw new Error(`Could not load FluidSynth AudioWorklet module ${processorUrl}: ${error.message}`, {
      cause: error,
    });
  }
  const node = new AudioWorkletNode(context, "hexatone-fluidsynth", {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: { wasmBytes, latencyDiagnostics: getLatencyMeasurementEnabled(),
      soundfontCacheBudget: soundfontCacheBudget() },
  });
  const processorId = ++nextProcessorId;
  const lifecycle = { processorId, createdAt: new Date().toISOString(), state: "created" };
  processorLifecycle.set(processorId, lifecycle);
  if (processorLifecycle.size > 24) processorLifecycle.delete(processorLifecycle.keys().next().value);
  recordAudioRuntime("fluidsynth-processor-created", { processorId });
  node.port.addEventListener("message", ({ data }) => {
    // From ready, recovery waits for this count to advance before it reports
    // FluidSynth recovered.
    if (data?.type === "ready") renderedBlocks.set(node, 0);
    if (data?.type === "render-stats") renderedBlocks.set(node, data.blocks);
    if (data?.type === "render-failed") {
      // The worklet still runs but renders silence: treat it as failed, so the
      // watchdog offers recovery and a wake-up replaces it.
      failedNodes.add(node);
      warnLog("FluidSynth stopped rendering", data.reason);
      recordAudioRuntime("fluidsynth-render-failed", { processorId, reason: data.reason,
        result: data.result ?? null, frames: data.frames ?? null, frame: data.frame ?? null });
    }
    if (data?.type === "soundfont-commit-ready") commitStagedBank(node, context, data.requestId);
    const active = engine?.node === node ? engine : null;
    if (data?.type === "attack-rejected") {
      // Recorded even with latency measurement off: the last note that could
      // not sound, and why. Never replayed later, which could sound mid-piece.
      const { type: _type, ...detail } = data;
      recordAudioRuntime("fluidsynth-attack-rejected", detail);
      if (active) {
        active.lastRejectedAttack = { ...detail, at: new Date().toISOString() };
        // A stale patch would reject every later note: point new attacks at
        // the current bank and preset.
        if (data.reason === "stale-soundfont" && active.soundfontId != null && active.selectedPreset)
          active.output.attackProgram = { soundfontId: active.soundfontId, ...active.selectedPreset };
      }
    }
    if (data?.type === "soundfont-unloaded" && active?.soundfontId === data.soundfontId) {
      // The worklet sends the full cache report after this notification.
      // Do not offer the just-unloaded bank as a resident replacement.
      const removedKey = active.soundfontSource && soundfontStorageKey(active.soundfontSource);
      if (removedKey && active.soundfontCache) {
        const cache = active.soundfontCache;
        active.soundfontCache = { ...cache,
          keys: (cache.keys ?? []).filter(key => key !== removedKey),
          restartEntries: cache.restartEntries?.filter(([key]) => key !== removedKey),
          preparedKeys: (cache.preparedKeys ?? []).filter(key => key !== removedKey),
        };
      }
      active.soundfontId = null;
      active.soundfontSource = null;
      active.selectedPreset = null;
      active.presets = [];
      notifyEngineListeners();
    }
    if (data?.type === "soundfont-cache" && active) {
      const previous = active.soundfontCache;
      const previousPrepared = previous?.preparedKeys ?? [];
      active.soundfontCache = data;
      const prepared = data.preparedKeys ?? [];
      const previousKeys = previous?.keys ?? [];
      const keys = data.keys ?? [];
      if (previous?.estimatedBytes !== data.estimatedBytes || previous?.preparedBytes !== data.preparedBytes ||
          previous?.wasmHeapCapacityBytes !== data.wasmHeapCapacityBytes || previous?.budgetBytes !== data.budgetBytes ||
          previousKeys.length !== keys.length || previousKeys.some((key, index) => key !== keys[index]) ||
          previousPrepared.length !== prepared.length || previousPrepared.some((key, index) => key !== prepared[index])) {
        notifyEngineListeners("cache");
      }
    }
    if (!["ready", "processor-disposed", "processing-stopped", "soundfont-loaded", "release-complete", "memory-snapshot", "soundfont-cache", "soundfont-staged"].includes(data?.type)) return;
    Object.assign(lifecycle, { state: data.type, updatedAt: new Date().toISOString() });
    if (data.type === "processor-disposed" && !lifecycle.disposedAt) {
      lifecycle.disposedAt = lifecycle.updatedAt;
      disposedProcessors++;
    }
    if (data.type === "processing-stopped" && !lifecycle.processingStoppedAt) {
      lifecycle.processingStoppedAt = lifecycle.updatedAt;
      stoppedProcessors++;
    }
    if (data.memory) lifecycle.memory = data.memory;
    if (data.loadTimingMs) lifecycle.loadTimingMs = data.loadTimingMs;
    recordAudioRuntime(`fluidsynth-${data.type}`, { processorId, frame: data.frame ?? null,
      ...(data.memory ? { memory: data.memory } : {}),
      ...(data.loadTimingMs ? { loadTimingMs: data.loadTimingMs } : {}),
      ...(data.phase ? { phase: data.phase, inputBytes: data.inputBytes } : {}) });
  });
  const ready = waitForMessage(node, (message) => message?.type === "ready", true);
  // A new worklet must never join the speakers at full gain. The owning
  // output fades up on its first note; recovery also explicitly fades up.
  const recoveryGate = createRecoveryGate(context, true);
  recoveryGates.set(node, recoveryGate);
  node.connect(recoveryGate.node);
  node.onprocessorerror = () => {
    failedNodes.add(node);
    warnLog("FluidSynth AudioWorklet processor error");
  };
  try { await ready; } catch (error) {
    recoveryGate.disconnect();
    node.disconnect();
    node.port.close();
    throw error;
  }
  return node;
}

async function installSoundFont(active, source, preset = null, { notify = true } = {}) {
  const replacing = active.soundfontId != null;
  const bytes = await readRecoverySoundfont(source);
  const loaded = waitForMessage(
    active.node,
    (message) => message?.type === "soundfont-loaded",
    true,
  );
  markSoundfontLoad({ bank: source?.name ?? null, bytes: bytes.byteLength, operation: "restore" });
  const result = await withAudioSuspended(() => {
    active.node.port.postMessage(
      { type: replacing ? "replace-soundfont" : "load-soundfont", bytes, reverbSend: active.reverb,
        cacheKey: soundfontStorageKey(source) },
      [bytes],
    );
    return loaded;
  }, [active.context]).finally(() => markSoundfontLoad(null));
  active.soundfontId = result.soundfontId;
  active.presets = result.presets || [];
  const selected = active.presets.find(
    (item) => item.bank === preset?.bank && item.program === preset?.program,
  ) ?? active.presets[0];
  if (selected) active.selectPreset(selected);
  active.setVolume(active.volume);
  active.setReverb?.(active.reverb);
  active.setSmoothing?.(active.smoothing);
  if (notify) notifyEngineListeners();
  return result;
}

// One rebind at a time. A second request for the same context joins the one
// in flight, which already installs a fresh worklet: superseding it would
// fail the first caller (often Retry) although FluidSynth recovers. A request
// for another context waits for it, then rebinds again.
let rebindInFlight = null;
async function rebindEngineToContext(context, signal) {
  while (rebindInFlight) {
    const current = rebindInFlight;
    if (current.context === context) return current.promise;
    await current.promise.catch(() => {});
    signal?.throwIfAborted();
  }
  if (!engine) throw new DOMException("FluidSynth was turned off", "AbortError");
  const entry = { context };
  entry.promise = rebindEngineNow(context, signal).finally(() => {
    if (rebindInFlight === entry) rebindInFlight = null;
  });
  rebindInFlight = entry;
  return entry.promise;
}

async function rebindEngineNow(context, signal) {
  const generation = ++rebindGeneration;
  const oldNode = engine.node;
  // Recovery is already silent. Retire the old synth before loading a second
  // sample bank, rather than retaining both until replacement succeeds.
  if (oldNode) {
    failedNodes.add(oldNode);
    markFluidNodeRetiring(oldNode);
    const disposed = waitForMessage(oldNode, message => message?.type === "processor-disposed", false, 250);
    try { oldNode.port.postMessage({ type: "dispose" }); } catch { /* Dead worklet. */ }
    let acknowledged = false;
    try { await disposed; acknowledged = true; } catch { /* A frozen worklet cannot acknowledge. */ }
    recoveryGates.get(oldNode)?.disconnect();
    oldNode.disconnect?.();
    retireFluidNode(oldNode);
    recordAudioRuntime("fluidsynth-recovery-retired-old-processor", { acknowledged });
  }
  const nextNode = await createWorkletNode(context);
  const discard = () => {
    markFluidNodeRetiring(nextNode);
    try { nextNode.port.postMessage({ type: "dispose" }); } catch { /* Dead worklet. */ }
    retireFluidNode(nextNode);
    recoveryGates.get(nextNode)?.disconnect();
    nextNode.disconnect?.();
    try { nextNode.port.close?.(); } catch { /* Already closed by the browser. */ }
  };
  const checkCurrent = () => {
    if (signal?.aborted || generation !== rebindGeneration) {
      discard();
      throw new Error("FluidSynth recovery superseded or timed out");
    }
  };
  checkCurrent();
  signal?.addEventListener("abort", discard, { once: true });
  const source = engine.soundfontSource;
  const previousPreset = engine.selectedPreset;

  if (source) {
    // Keep the current engine's visible/selected state intact while the new
    // worklet loads. Some mobile browsers interrupt this longer operation.
    const candidate = {
      node: nextNode,
      soundfontId: null,
      presets: [],
      selectedPreset: null,
      volume: engine.volume,
      reverb: engine.reverb,
      smoothing: engine.smoothing,
      setSmoothing(value) {
        candidate.smoothing = normalizeFluidSynthSmoothing(value);
        candidate.node.port.postMessage({ type: "set-smoothing", ...candidate.smoothing });
      },
      setReverb(value) {
        candidate.reverb = value;
        candidate.node.port.postMessage({ type: "set-reverb", value });
      },
      selectPreset(preset) {
        if (!preset || candidate.soundfontId == null) return;
        candidate.selectedPreset = { bank: preset.bank, program: preset.program };
        candidate.node.port.postMessage({
          type: "select-program",
          soundfontId: candidate.soundfontId,
          bank: preset.bank,
          program: preset.program,
        });
      },
      setVolume(value) {
        const volume = Math.max(0, Math.min(127, Math.round(Number(value) || 0)));
        candidate.volume = volume;
        candidate.node.port.postMessage({ type: "midi", command: { op: "volume", b: volume } });
      },
    };
    try {
      await installSoundFont(candidate, source, previousPreset, { notify: false });
      checkCurrent();
    } catch (error) {
      recoveryGates.get(nextNode)?.disconnect();
      markFluidNodeRetiring(nextNode);
      try { nextNode.port.postMessage({ type: "dispose" }); } catch { /* Port already closed. */ }
      retireFluidNode(nextNode);
      nextNode.disconnect?.();
      try {
        nextNode.port.close?.();
      } catch {
        // The candidate worklet may already have failed or closed its port.
      }
      signal?.removeEventListener("abort", discard);
      throw error;
    }
    engine.context = context;
    engine.node = nextNode;
    engine.pendingSoundfont = null;
    engine.soundfontCache = null;
    engine.soundfontId = candidate.soundfontId;
    engine.presets = candidate.presets;
    engine.selectedPreset = candidate.selectedPreset;
    engine.output.attackProgram = engine.selectedPreset && { soundfontId: engine.soundfontId, ...engine.selectedPreset };
    engine.volume = candidate.volume;
  } else {
    engine.context = context;
    engine.node = nextNode;
    engine.pendingSoundfont = null;
    engine.soundfontCache = null;
  }

  signal?.removeEventListener("abort", discard);

  engine.setSmoothing?.(engine.smoothing);
  // The output as it is wanted now, not as it was when the rebind began: a
  // mute or a fade-up may have come while the new worklet loaded.
  syncOutputGate(engine, { durationMs: 40 });
  try {
    oldNode?.port?.close?.();
  } catch {
    // The old AudioContext may already have closed its message port.
  }
  notifyEngineListeners();
}

export function isFluidSynthEngineRunning(active = engine) {
  return !!active?.node && !active.stopping && !failedNodes.has(active.node) &&
    active.context?.state === "running";
}

export async function ensureFluidSynthEngineAwake() {
  if (!engine) return false;
  const context = await recoverSharedAudioContext();
  if (context.state !== "running") await context.resume();
  if (engine.context === context && engine.node && !failedNodes.has(engine.node) && context.state === "running") {
    if (engine.soundfontSource && engine.soundfontId == null) {
      await installSoundFont(engine, engine.soundfontSource, engine.selectedPreset);
    }
    reopenFluidSynthOutputIfWanted();
    return true;
  }
  await rebindEngineToContext(context);
  return context.state === "running";
}

// waitForSilence: a rebuild while other engines play (targeted recovery)
// loads its bank only in a gap, as a staged bank commits only then. The wait
// lasts as long as the playing does: it comes before the rebuild's time
// limit, and onSilenceWait(true/false) lets the caller pause its own.
export async function forceFluidSynthEngineRebuild({
  sharedContext = null,
  waitForSilence = false,
  onSilenceWait = null,
} = {}) {
  if (!engine) return false;
  const checkContext = () => {
    if (sharedContext && (sharedContext !== peekSharedAudioContextNow() || sharedContext.state === "closed"))
      throw new Error("FluidSynth recovery received a stale context");
  };
  checkContext();
  if (waitForSilence && !otherAudioSilent()) {
    // Turning FluidSynth off, or replacing its engine, ends the wait: there
    // is nothing left to rebuild, so the recovery is abandoned, not failed.
    const waitingEngine = engine;
    const obsolete = () => engine !== waitingEngine;
    recordAudioRuntime("fluidsynth-recovery-waiting-for-silence");
    onSilenceWait?.(true);
    try { await waitForColdBankGap(() => obsolete() || otherAudioSilent()); }
    finally { onSilenceWait?.(false); }
    if (obsolete()) {
      recordAudioRuntime("fluidsynth-recovery-abandoned");
      throw new DOMException("FluidSynth was turned off or replaced while waiting for notes to end", "AbortError");
    }
    recordAudioRuntime("fluidsynth-recovery-silence-reached");
    // The context may have been replaced meanwhile.
    checkContext();
  }
  const controller = new AbortController();
  let timer;
  const currentContext = peekSharedAudioContextNow();
  // If another backend has already replaced the shared context, only rebind
  // FluidSynth. Otherwise this is a FluidSynth-only graph, so request the same
  // explicit iOS context recreation the sample backend performs.
  const contextWasAlreadyRebuilt = engine.context !== currentContext;
  // Start replacement/resume synchronously, while this call still owns the tap.
  const contextWork = sharedContext
    ? Promise.resolve(sharedContext)
    : recoverSharedAudioContext({ forceRecreate: !contextWasAlreadyRebuilt });
  const work = (async () => {
    const context = await contextWork;
    controller.signal.throwIfAborted();
    // Running contexts can contain a failed/stalled worklet. Explicit recovery
    // always replaces it, restoring the retained SoundFont and selected preset.
    await rebindEngineToContext(context, controller.signal);
    return context.state === "running";
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("FluidSynth audio recovery timed out"));
      }, 35000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export function getFluidSynthAudioDiagnostics() {
  return { backend: "fluidsynth", audioContext: engine ? {
    state: engine.context.state, currentTime: engine.context.currentTime,
    sampleRate: engine.context.sampleRate, baseLatency: engine.context.baseLatency,
  } : null, soundfontLoaded: engine?.soundfontId != null,
  selectedPreset: engine?.selectedPreset ?? null, volume: engine?.volume ?? null,
  soundfontCache: engine?.soundfontCache ?? null,
  pendingSoundfont: engine?.pendingSoundfont?.source.name ?? null,
  lastRejectedAttack: engine?.lastRejectedAttack ?? null,
  processorFailed: engine?.node ? failedNodes.has(engine.node) : false,
  // The watchdog and recovery check this count advances.
  ...(renderedBlocks.has(engine?.node)
    ? { engine: { metrics: { engineProcessCount: renderedBlocks.get(engine.node) } } } : {}),
  outputOpen: engine?.node ? recoveryGates.get(engine.node)?.isOpen() ?? false : null,
  outputWanted: engine ? !!engine.outputWanted : null };
}

// PANIC must reach this persistent engine even after its output was disabled.
export function panicFluidSynth() {
  engine?.output?.panic?.();
}

export const getFluidSynthDiagnosticOutput = () => recoveryGates.get(engine?.node)?.node;

export function getFluidSynthAudioContext() {
  return engine?.context ?? null;
}

// Whether the engine's output should reach the speakers: the last request,
// kept on the engine rather than on one worklet's gate, so a worklet built in
// the meantime takes it over. Off until the first note; a parked output and a
// recovery mute set it off, until their resume or fade-up.
export function muteFluidSynthForRecovery(durationMs) {
  if (!engine) return;
  engine.outputWanted = false;
  if (engine.node) return recoveryGates.get(engine.node)?.mute(durationMs);
}

export function fadeFluidSynthAfterRecovery(options) {
  if (!engine) return;
  engine.outputWanted = true;
  if (engine.node) return recoveryGates.get(engine.node)?.fadeIn(options);
}

/**
 * Bring the current worklet's gate to the wanted state, if it differs (a new
 * worklet starts muted). Returns whether it changed anything.
 */
function syncOutputGate(active, fade = { fromCurrent: true, durationMs: 40 }) {
  const gate = active?.node && recoveryGates.get(active.node);
  if (!gate || gate.isOpen() === !!active.outputWanted) return false;
  if (active.outputWanted) gate.fadeIn(fade);
  else gate.mute();
  return true;
}

/**
 * The watchdog's repair for an output that should sound but is cut off from
 * the speakers while its worklet runs: open it, without a rebuild.
 */
export function reopenFluidSynthOutputIfWanted() {
  if (!engine?.outputWanted || !engine.node || failedNodes.has(engine.node)) return false;
  const reopened = syncOutputGate(engine);
  if (reopened) recordAudioRuntime("fluidsynth-output-reopened");
  return reopened;
}

// Finish the output envelope before publishing a new voice owner. Otherwise a
// short first note can finish while the persistent worklet is still fading up.
export async function prepareFluidSynthOutput() {
  if (!engine?.node) return;
  const context = engine.context;
  const { endTime } = fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs: 40 }) ?? {};
  if (context && Number.isFinite(endTime)) await waitForAudioTime(context, endTime, { maxWaitMs: 60 });
}

export async function clearFluidSynthRecoveryEvents() {
  if (!engine?.node) return;
  engine.output?.resetClock();
  const node = engine.node;
  const cleared = waitForMessage(node, message => message?.type === "recovery-cleared", true, 1500);
  node.port.postMessage({ type: "clear-recovery-events" });
  return cleared;
}

export async function resumeFluidSynthAfterAudioRestart() {
  if (!engine) throw new Error("FluidSynth engine is unavailable");
  engine.output?.resetClock();
  const context = peekSharedAudioContextNow() ?? engine.context;
  if (engine.context !== context || !engine.node || failedNodes.has(engine.node)) {
    await rebindEngineToContext(context);
  }
}

async function openFluidSynthEngine() {
  if (engine) return engine;
  if (!enginePromise) {
    enginePromise = (async () => {
      const timing = startEngineTiming("fluidsynth");
      let context;
      try {
        context = await primeSharedSampleAudio();
      } catch (error) {
        throw new Error(`Could not prepare the shared audio context: ${error.message}`, {
          cause: error,
        });
      }
      timing.mark("context");
      const node = await createWorkletNode(context);
      timing.mark("worklet");
      timing.done({ note: "Engine only; bank loads appear in soundfontLoads and fluidsynth-soundfont events." });
      engine = {
        context,
        node,
        soundfontId: null,
        presets: [],
        selectedPreset: null,
        soundfontSource: null,
        volume: 100,
        reverb: readFluidSynthReverb(),
        smoothing: readFluidSynthSmoothing(),
      };
      notifyEngineListeners();

      const ownedEngine = engine;
      engine.setSmoothing = (value) => {
        const next = normalizeFluidSynthSmoothing({ ...ownedEngine.smoothing, ...value });
        if (ownedEngine.smoothingSentNode === ownedEngine.node &&
          ownedEngine.smoothingSent?.pressureMs === next.pressureMs &&
          ownedEngine.smoothingSent?.expressionMs === next.expressionMs &&
          ownedEngine.smoothingSent?.minimumMs === next.minimumMs) return;
        ownedEngine.smoothing = next;
        ownedEngine.smoothingSentNode = ownedEngine.node;
        ownedEngine.smoothingSent = next;
        ownedEngine.node.port.postMessage({ type: "set-smoothing", ...ownedEngine.smoothing });
      };
      engine.setSmoothing(engine.smoothing);
      engine.output = createFluidMidiScheduler(() => ownedEngine.node ? ownedEngine : null,
        () => engine === ownedEngine ? ensureFluidSynthEngineAwake() : false);
      engine.setReverb = (value) => {
        engine.reverb = Math.max(0, Math.min(127, Math.round(Number(value) || 0)));
        engine.output.reverbSend = engine.reverb;
        engine.node.port.postMessage({ type: "set-reverb", value: engine.reverb });
      };
      engine.output.reverbSend = engine.reverb;
      engine.output.volume = engine.volume;
      engine.setPatchMix = ({ volume, reverb }) => {
        engine.output.attackProgram = engine.selectedPreset && { soundfontId: engine.soundfontId, ...engine.selectedPreset };
        engine.volume = Math.round(volume);
        engine.reverb = Math.round(reverb);
        engine.output.volume = engine.volume;
        engine.output.reverbSend = engine.reverb;
        // A recalled sound's mix (with its smoothing, set next) may equal the
        // last one's volume and reverb; announce it anyway, so views that
        // compare the sound with its saved copy check again.
        notifyEngineListeners("mix");
      };
      engine.setVolume = (value) => {
        engine.volume = Math.max(0, Math.min(127, Math.round(Number(value) || 0)));
        engine.output.volume = engine.volume;
        engine.output.sendCommand({ op: "volume", b: engine.volume });
      };
      engine.selectPreset = (preset, { deferAttackProgram = false } = {}) => {
        if (!preset || engine.soundfontId == null) return;
        engine.selectedPreset = { bank: preset.bank, program: preset.program };
        if (deferAttackProgram) return;
        engine.output.attackProgram = { soundfontId: engine.soundfontId, ...engine.selectedPreset };
        engine.node.port.postMessage({
          type: "select-program",
          soundfontId: engine.soundfontId,
          bank: preset.bank,
          program: preset.program,
        });
      };
      return engine;
    })().catch((error) => {
      enginePromise = null;
      engine = null;
      throw error;
    });
  }
  return enginePromise;
}

export async function getFluidSynthEngine(canLoadColdBank, { signal, onWaitingForSilence, onLoadingBank } = {}) {
  signal?.throwIfAborted();
  // Compiling WASM on the audio worklet also needs a gap on first activation.
  if (!engine && !enginePromise) await waitForColdBankGap(canLoadColdBank, signal, onWaitingForSilence, onLoadingBank);
  signal?.throwIfAborted();
  const active = await openFluidSynthEngine();
  if (restoringBanks) await restoringBanks.promise;
  else if (restartBanks.size) {
    const controller = new AbortController();
    const restore = { controller };
    restoringBanks = restore;
    // Load Now pressed while a bank waits covers the rest of the restore. The
    // caller waits for the restore, so it reports the wait.
    const overrideHold = silenceOverrideHoldOnWait();
    const waiting = () => {
      overrideHold.wait();
      onWaitingForSilence?.();
    };
    restore.promise = (async () => {
      const { signal } = controller;
      for (const [key, pinned] of restartBanks) {
        signal.throwIfAborted();
        try {
          const cachedBank = await readWorkingSoundfont(key);
          signal.throwIfAborted();
          if (cachedBank?.blob && restartBanks.has(key)) {
            const source = createSoundfontSource({ name: cachedBank.name, url: key, cachedBank, signal });
            await loadBankIntoEngine(active, source, { signal, canLoadColdBank, prepareOnly: true, pinned,
              onWaitingForSilence: waiting });
            signal.throwIfAborted();
            if (!restartBanks.has(key)) clearPreparedSoundfonts(key);
          }
        } catch (error) {
          signal.throwIfAborted();
          warnLog("Could not restore SoundFont", key, error);
        }
        restartBanks.delete(key);
      }
    })().finally(() => {
      overrideHold.end();
      if (restoringBanks === restore) restoringBanks = null;
    });
    await restore.promise;
  }
  if (active !== engine) throw new DOMException("FluidSynth was turned off", "AbortError");
  return active;
}

// The worklet could not make room for a bank. blockedBy says why: "sounding"
// (a bank can be unloaded only while no voice sounds), "in-use" (the banks
// that could go are still needed) or "too-large" (it does not fit even
// alone). The message keeps "memory budget exceeded", which callers match to
// offer the bank on demand instead.
export function soundfontMemoryError(blockedBy) {
  const detail = blockedBy === "sounding" ? ": notes still sounding" :
    blockedBy === "in-use" ? ": banks still in use" :
    blockedBy === "too-large" ? ": too large for this device" : "";
  return Object.assign(new Error(`SoundFont memory budget exceeded${detail}.`), { blockedBy: blockedBy ?? null });
}

// A worklet load error; blockedBy says why a bank found no room, if it did not.
function switchError(result) {
  const error = new Error(result.message || "The SoundFont could not be loaded.");
  return result.blockedBy ? Object.assign(error, { blockedBy: result.blockedBy }) : error;
}

export async function waitForColdBankGap(canLoad, signal, onWaiting, onReady) {
  if (!canLoad || canLoad() || silenceWaitOverridden()) return;
  // Load Now pressed during this wait lasts at least until the wait ends.
  const releaseOverride = holdSilenceOverride();
  try { await waitForGap(canLoad, signal, onWaiting); }
  finally { releaseOverride(); }
  onReady?.();
}

async function waitForGap(canLoad, signal, onWaiting) {
  onWaiting?.();
  do {
    if (silenceWaitOverridden()) break;
    signal?.throwIfAborted();
    await new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", abort);
        resolve();
      }, 50);
      signal?.addEventListener("abort", abort, { once: true });
    });
    signal?.throwIfAborted();
  } while (!canLoad() && !silenceWaitOverridden());
}

export async function loadFluidSynthSoundFont(file, options = {}) {
  const { canLoadColdBank, signal, onWaitingForSilence, onLoadingBank } = options;
  if (!file) throw new Error("Choose a SoundFont file first");
  const detail = { bank: file.name, operation: options.prepareOnly ? "preload" : "select" };
  recordAudioRuntime("fluidsynth-soundfont-load-start", detail);
  // Load Now pressed while this load waits covers it until it ends.
  const overrideHold = silenceOverrideHoldOnWait();
  const waiting = () => {
    overrideHold.wait();
    onWaitingForSilence?.();
  };
  options = { ...options, onWaitingForSilence: waiting };
  const chosen = { signal };
  try {
    // A suspended context cannot render the block that commits a waiting bank.
    if (engine?.context.state && engine.context.state !== "running") {
      if (!await ensureFluidSynthEngineAwake()) {
        throw new Error("Audio is suspended. Activate audio before loading SoundFonts.");
      }
    }
    if (!options.prepareOnly) chosenLoads.add(chosen);
    const resident = !options.prepareOnly && engine && await selectResidentBankNow(engine, file, options, chosen);
    if (resident) {
      recordAudioRuntime("fluidsynth-soundfont-load-complete", { ...detail, resident: true,
        currentBank: engine?.soundfontSource?.name });
      return resident;
    }
    const active = await getFluidSynthEngine(canLoadColdBank, { signal, onWaitingForSilence: waiting, onLoadingBank });
    const result = await loadBankIntoEngine(active, file, options);
    recordAudioRuntime("fluidsynth-soundfont-load-complete", { ...detail, currentBank: active.soundfontSource?.name });
    return result;
  } catch (error) {
    recordAudioRuntime(signal?.aborted ? "fluidsynth-soundfont-load-cancelled" : "fluidsynth-soundfont-load-failed",
      { ...detail, error: String(error.message ?? error), currentBank: engine?.soundfontSource?.name });
    throw error;
  } finally {
    chosenLoads.delete(chosen);
    overrideHold.end();
  }
}

// A loaded bank switches at once: the worklet only changes its current bank.
// It does not queue behind banks prepared in the background, which may be
// waiting for silence. A chosen bank still loading stays ahead of it, since
// it would replace this choice when it finished; with nothing queued, the
// usual path is as quick. Returns null to take the usual path.
async function selectResidentBankNow(active, source, { preferredPreset, signal, retainSoundingVoices = false }, self) {
  if (!pendingLoad && !restoringBanks) return null;
  if ((pendingLoad && !pendingLoad.prepareOnly) || active.pendingSoundfont ||
      [...chosenLoads].some(load => load !== self && !load.signal?.aborted)) return null;
  const cacheKey = soundfontStorageKey(source);
  if (!source.url || !active.soundfontCache?.keys.includes(cacheKey) || failedNodes.has(active.node)) return null;
  signal?.throwIfAborted();
  const requestId = ++nextSoundfontRequest;
  const requestedPreset = preferredPreset ?? (active.soundfontSource?.name === source.name && active.selectedPreset
    ? `${active.selectedPreset.bank}:${active.selectedPreset.program}` : undefined);
  const cached = waitForMessage(active.node,
    data => data?.type === "soundfont-cache-result" && data.requestId === requestId, true, 30000, { signal });
  active.node.port.postMessage({ type: "select-cached-soundfont", cacheKey, requestId,
    preferredPreset: requestedPreset, reverbSend: active.reverb, retainSoundingVoices, prepareOnly: false });
  const result = await cached;
  signal?.throwIfAborted();
  if (engine !== active) throw new DOMException("FluidSynth was turned off", "AbortError");
  if (!result.hit) return null;
  adoptSoundfont(active, source, result, requestedPreset, retainSoundingVoices);
  return result;
}

async function loadBankIntoEngine(active, file, {
  onDownloadProgress, onDownloadComplete, onBytesReady, preferredPreset, signal, retainSoundingVoices = false,
  onWaitingForSilence, onLoadingBank, canLoadColdBank, prepareOnly = false, pinned = prepareOnly, reserveForPreload = false,
}) {
  signal?.throwIfAborted();
  if (failedNodes.has(active.node)) throw new Error("FluidSynth stopped. Shut down FluidSynth and enable it again.");
  while (pendingLoad) {
    await pendingLoad.catch(() => {});
    signal?.throwIfAborted();
  }
  // Load trace (measurement only, see recordSoundfontLoad): stage timings.
  const trace = { bank: file?.name ?? null, prepareOnly, contextState: active.context?.state ?? null,
    stagesMs: {} };
  const traceStarted = performance.now();
  let stageAt = traceStarted;
  const stage = name => {
    const now = performance.now();
    trace.stagesMs[name] = (trace.stagesMs[name] ?? 0) + Math.round(now - stageAt);
    stageAt = now;
  };
  const databaseBefore = soundfontDatabaseTiming();
  const finishTrace = outcome => {
    const database = soundfontDatabaseTiming();
    recordSoundfontLoad({ ...trace, outcome, totalMs: Math.round(performance.now() - traceStarted),
      databaseOpens: database.opens - databaseBefore.opens,
      databaseOpenMs: Math.round(database.totalOpenMs - databaseBefore.totalOpenMs) });
  };
  const request = (async () => {
    if (engine !== active) throw new DOMException("FluidSynth was turned off", "AbortError");
    const source = file;
    const cacheKey = soundfontStorageKey(source);
    const requestId = ++nextSoundfontRequest;
    if (active.pendingSoundfont) {
      active.node.port.postMessage({ type: "cancel-pending-soundfont" });
      active.pendingSoundfont = null;
    }
    const requestedPreset = preferredPreset ?? (active.soundfontSource?.name === source.name && active.selectedPreset
      ? `${active.selectedPreset.bank}:${active.selectedPreset.program}` : undefined);
    // Hosted/browser-copy selections can reuse a native bank. A freshly chosen
    // local File is deliberately reread, so edits replace its previous version.
    // A page may still own a processor created before a development update.
    // Only query banks explicitly advertised by this worklet; older processors
    // cannot acknowledge the cache protocol and would otherwise lock the UI.
    if ((source.url || prepareOnly) && active.soundfontCache?.keys.includes(cacheKey)) {
      const cached = waitForMessage(active.node,
        data => data?.type === "soundfont-cache-result" && data.requestId === requestId,
        true, 30000, { signal });
      active.node.port.postMessage({ type: "select-cached-soundfont", cacheKey, requestId,
        preferredPreset: requestedPreset, reverbSend: active.reverb, retainSoundingVoices, prepareOnly });
      const result = await cached;
      stage("cacheCheck");
      signal?.throwIfAborted();
      if (engine !== active) throw new DOMException("FluidSynth was turned off", "AbortError");
      if (result.hit) {
        if (!prepareOnly) adoptSoundfont(active, source, result, requestedPreset, retainSoundingVoices);
        finishTrace("cached");
        return result;
      }
    }
    if (onLoadingBank) {
      await waitForColdBankGap(canLoadColdBank, signal, onWaitingForSilence);
      stage("gapWait");
      onLoadingBank();
    }
    const beforeRead = async fileBytes => {
      const admission = soundfontAdmission(fileBytes, active.soundfontCache);
      if (!admission.fitsAlone || admission.fitsAlongside) return;
      await waitForColdBankGap(canLoadColdBank, signal, onWaitingForSilence, onLoadingBank);
      const node = active.node;
      // The worklet ends a reservation with a room result, or with a switch
      // error when it gives up (audio could not be paused for the eviction).
      const room = waitForMessage(node, data => ["soundfont-room-result", "soundfont-switch-error"].includes(data?.type) &&
        data.requestId === requestId, true, Infinity, { signal, observe: data => {
          if (data.type === "soundfont-waiting" && data.requestId === requestId) onWaitingForSilence?.();
        } });
      node.port.postMessage({ type: "make-soundfont-room", fileBytes, requestId, commitOnRequest: true, prepareOnly });
      stagedRequests.set(requestId, { node, context: active.context, kind: "room" });
      try {
        const result = await room;
        if (result.type === "soundfont-switch-error") throw switchError(result);
        if (!result.fits) throw soundfontMemoryError(result.blockedBy);
      } finally {
        stagedRequests.delete(requestId);
        if (signal?.aborted) node.port.postMessage({ type: "cancel-pending-soundfont", requestId });
      }
    };
    const checkRoom = (!prepareOnly || reserveForPreload) && active.soundfontCache?.supportsBankReservation &&
      active.soundfontCache.estimatedBytes > 0;
    if (checkRoom && source.size) await beforeRead(source.size);
    stage("roomCheck");
    const bytes = await source.arrayBuffer(onDownloadProgress, checkRoom && !source.size ? beforeRead : undefined);
    stage("read");
    trace.bytes = bytes.byteLength;
    recordAudioRuntime("fluidsynth-soundfont-bytes-ready", { inputBytes: bytes.byteLength });
    signal?.throwIfAborted();
    onDownloadComplete?.();
    await onBytesReady?.(source, bytes);
    stage("storeCopy");
    signal?.throwIfAborted();
    if (engine !== active) throw new DOMException("FluidSynth was turned off", "AbortError");
    await waitForColdBankGap(canLoadColdBank, signal, onWaitingForSilence, onLoadingBank);
    stage("gapWait");
    if (engine !== active) throw new DOMException("FluidSynth was turned off", "AbortError");
    const replacing = active.soundfontId != null;
    const waitForSilence = replacing || prepareOnly || active.context.state === "running";
    const node = active.node;
    const matchRequest = data => data.requestId == null || data.requestId === requestId;
    const loaded = waitForMessage(node, data =>
      matchRequest(data) && (data.type === "soundfont-loaded" || data.type === "soundfont-switch-error"),
      true, waitForSilence ? Infinity : 30000, {
      signal,
      observe: data => {
        if (data?.type === "memory-snapshot" && data.phase === "before-soundfont-load") trace.memoryBefore = data.memory;
        if (data?.type === "soundfont-commit-ready" && matchRequest(data)) stage("stagedWait");
        if (data?.type === "soundfont-loading" && matchRequest(data)) onLoadingBank?.();
        if (data?.type === "soundfont-waiting" && matchRequest(data)) onWaitingForSilence?.();
        if (data?.type === "soundfont-staged" && matchRequest(data)) {
          stage("transfer");
          stagedRequests.set(requestId, { node, context: active.context, kind: "load" });
          // Load Now pressed before this bank was staged covers it too.
          if (silenceWaitOverridden()) queueMicrotask(() => commitStagedBank(node, active.context, requestId));
          if (!prepareOnly) active.pendingSoundfont = { source, cacheKey, requestId, preferredPreset: requestedPreset };
        }
      },
    });
    const send = () => node.port.postMessage({ type: replacing ? "replace-soundfont" : "load-soundfont",
      bytes, cacheKey, requestId, preferredPreset: requestedPreset,
      waitForSilence, commitOnRequest: true, retainSoundingVoices, prepareOnly, pinned,
      reuseAllowed: !!source.url || prepareOnly, reverbSend: active.reverb }, [bytes]);
    let result;
    trace.staged = waitForSilence;
    markSoundfontLoad({ bank: source.name ?? null, bytes: bytes.byteLength, prepareOnly });
    // A staged bank commits through commitStagedBank. An immediate load (the
    // context is not running) still suspends the other contexts.
    try { result = await (waitForSilence ? (send(), loaded) : withAudioSuspended(() => { send(); return loaded; }, [active.context])); }
    catch (error) {
      if (signal?.aborted && engine === active && active.node === node) {
        node.port.postMessage({ type: "cancel-pending-soundfont", requestId });
      }
      throw error;
    } finally {
      stagedRequests.delete(requestId);
      markSoundfontLoad(null);
      if (active.pendingSoundfont?.requestId === requestId) active.pendingSoundfont = null;
    }
    stage(waitForSilence ? "suspendedCommit" : "immediateLoad");
    trace.worklet = result.loadTimingMs ?? null;
    trace.memoryAfter = result.memory ?? null;
    signal?.throwIfAborted();
    if (result.type === "soundfont-switch-error") throw switchError(result);
    if (engine !== active) throw new DOMException("FluidSynth was turned off", "AbortError");
    if (!prepareOnly) adoptSoundfont(active, source, result, requestedPreset, retainSoundingVoices);
    finishTrace("loaded");
    return result;
  })().catch(error => {
    finishTrace(error?.name === "AbortError" || signal?.aborted ? "cancelled" : "failed");
    throw error;
  }).finally(() => {
    if (pendingLoad === request) pendingLoad = null;
  });
  request.prepareOnly = prepareOnly;
  pendingLoad = request;
  return request;
}

export const peekFluidSynthEngine = () => engine;


export function clearPreparedSoundfonts(cacheKey) {
  if (cacheKey) restartBanks.delete(cacheKey);
  else restartBanks.clear();
  engine?.node?.port.postMessage({ type: "unpin-soundfonts", cacheKey });
}
