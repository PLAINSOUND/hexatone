import { TAP_TO_RESTART } from "./audio-banner-state.js";
import { useCallback, useEffect, useReducer, useRef, useState } from "preact/hooks";
import { createAudioRecovery, saveAudioReport, verifyEngineProgress } from "./recovery.js";
import { getPendingSuperSonicDiagnostics } from "./supersonic/startup-diagnostics.js";
import { createOutputOnsetMonitor } from "./output-onset.js";
import { setOutputOnsetMonitor, recordTouchRender, recordRenderTiming, audioRuntimeReport, recordAudioRuntime, captureInputTiming, recordEventLoopGap,
  getLatencyMeasurementEnabled, subscribeLatencyMeasurement } from "./runtime-diagnostics.js";
import { blockAudioAttacks, allowAudioAttacks } from "./attack-gate.js";
import { fadeFluidSynthAfterRecovery, forceFluidSynthEngineRebuild, getFluidSynthAudioDiagnostics,
  muteFluidSynthForRecovery, panicFluidSynth, peekFluidSynthEngine } from "./fluidsynth/index.js";
import { needsMobileBackgroundRecovery } from "./background-policy.js";
import { serviceWorkerDiagnostics } from "./report-environment.js";
import { audioSuspensionFor, isWebKitAudio, onAudioResumeFailed, registerAudioContextProvider, registerSilenceCheck } from "./audio-suspension.js";
import { canLoadColdSoundfont } from "./fluidsynth/performance-banks.js";

// Engine errors are full sentences; the status line adds its own full stop.
const withoutFinalStop = text => String(text).replace(/\.+\s*$/, "");

export function needsInitialAudioStart(synth, settings = {}, soundfontLookupComplete = false) {
  const outputs = (synth?.childSynths?.() ?? [synth]).filter(Boolean);
  const ready = backend => outputs.some(output => {
    if ((output.audioBackend ?? (output.family === "sample" ? "samples" : null)) !== backend) return false;
    try {
      if (output.transportClosed?.()) return false;
      // A running shared context is not enough: an unprepared sample engine
      // has no decoded instrument and plays nothing (after a reload, DSF can
      // run the shared context before any gesture).
      if (output.isPrepared?.() === false) return false;
      const state = output.getAudioContext?.()?.state ?? output.getDiagnostics?.()?.audioContext?.state;
      return state === "running";
    } catch { return false; }
  });
  if (settings.output_sample && settings.instrument && settings.instrument !== "OFF" && !ready("samples")) return true;
  if (settings.output_dsf && !ready("dsf")) return true;
  if (settings.output_osc && !settings.osc_server_off && settings.osc_local && !ready("supersonic")) return true;
  // A remembered bank awaits activation/restoration, even before its worklet
  // appears in the live graph. A genuinely unselected bank needs a file picker.
  if (!soundfontLookupComplete && settings.output_fluidsynth && !outputs.some(output => output.audioBackend === "fluidsynth")) {
    try {
      if (JSON.parse(localStorage.getItem("fluidsynth_last_soundfont_source") || "null")?.name ||
          localStorage.getItem("fluidsynth_last_hosted_soundfont")) return true;
    } catch { /* Malformed or unavailable storage is not an audio engine. */ }
  }
  return !!settings.output_fluidsynth && outputs.some(output =>
    output.audioBackend === "fluidsynth" && !ready("fluidsynth"));
}

// Automatic wake: a desktop browser other than WebKit lets a page that has
// already been clicked resume or restart its audio without another gesture.
// Mobile devices and WebKit keep asking for a tap.
export function canWakeAudioWithoutGesture(device = globalThis.navigator) {
  return !needsMobileBackgroundRecovery() && !isWebKitAudio(device) &&
    device?.userActivation?.hasBeenActive !== false;
}
// Only desktop browsers other than WebKit may run audio after a reload
// without a gesture; elsewhere a tap is always needed.
export function canJudgeAudioWithoutGesture(device = globalThis.navigator) {
  return !needsMobileBackgroundRecovery() && !isWebKitAudio(device);
}
// After a reload the page has not been clicked, but the browser may still let
// audio run: Chromium keeps a click across a reload of the same site, and a
// site may be allowed to autoplay. Audio contexts that already run show it.
// On desktop browsers other than WebKit, true means audio can start now;
// false means it needs a gesture (or nothing to judge by yet).
export function audioRunsWithoutGesture(contexts, device = globalThis.navigator) {
  if (!canJudgeAudioWithoutGesture(device)) return false;
  return contexts.length > 0 && contexts.every(context => context?.state === "running");
}
// The banner while a targeted recovery waits for notes to end before it
// rebuilds an engine (FluidSynth reloads its SoundFont only in a pause).
export const waitingForNotesMessage = backend =>
  `${backend === "fluidsynth" ? "FluidSynth" : backend} waiting for notes to end…`;
// An automatic wake shows its banner only if it takes longer than this. A
// healthy context resumes and passes recovery's checks in 50–300 ms.
export const AUTO_WAKE_QUIET_MS = 500;

export default function useAudioRecovery(synthRef, keysRef, settings = {}, initialiseRef, engineLifecycleRef) {
  const recorder = useRef(null);
  if (!recorder.current) recorder.current = createAudioRecovery();
  const [{ status, kind }, setNotice] = useState({ status: "", kind: "" });
  const setStatus = useCallback((status, kind = "") => {
    setNotice(previous => previous.status === status && previous.kind === kind ? previous : { status, kind });
  }, []);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // The graph and AudioContext state can change after the patch UI has rendered.
  // Refresh the banner only when its readiness actually crosses that boundary.
  const needsStart = useCallback((currentSettings = settingsRef.current) =>
    needsInitialAudioStart(synthRef.current, currentSettings, engineLifecycleRef?.current?.soundfontLookupComplete),
  [synthRef, engineLifecycleRef]);
  const needsStartForBanner = needsStart();
  const lastReadiness = useRef(needsStartForBanner);
  lastReadiness.current = needsStartForBanner;
  const [, refreshReadiness] = useReducer(value => value + 1, 0);
  const [restoring, setRestoring] = useState(false);
  // A quiet automatic wake is running and has not yet announced itself: the
  // banner stays hidden, even though contexts read as needing a start.
  const [waking, setWaking] = useState(false);
  const dismiss = useCallback(() => {
    recorder.current.record("alert-dismissed");
    setStatus("");
  }, [setStatus]);
  const busy = useRef(false);
  // A request made during recovery: null, or { forceRecreate }.
  const retryRequested = useRef(null);
  // Runs a request made during recovery unless that recovery succeeded and
  // left nothing to do: no engine still waiting to start or still muted. A
  // request for a full rebuild always runs.
  const retryAfter = useCallback((succeeded, run) => {
    const request = retryRequested.current;
    retryRequested.current = null;
    if (!request) return;
    const needed = !succeeded || request.forceRecreate || needsStart() ||
      recorder.current.needsRestore(synthRef.current);
    recorder.current.record(needed ? "retry-queued" : "retry-dropped", { forceRecreate: request.forceRecreate });
    if (needed) void run({ forceRecreate: request.forceRecreate });
  }, [needsStart, synthRef]);
  // restore() is defined below the watchdog effect that calls it.
  const restoreRef = useRef(null);
  // One automatic attempt per incident: after it fails, ask for a tap until
  // audio is healthy again or the page returns to the foreground.
  const autoWakeFailed = useRef(false);
  // A context-level request that arrived while recovery was busy: it runs
  // afterwards if playback is still stopped (see wakeIfMissed).
  const missedWake = useRef(null);
  const playbackStopped = useCallback(() =>
    recorder.current.snapshot(synthRef.current, recorder.current.playbackOutputs(synthRef.current)).some(output =>
      ["suspended", "interrupted", "closed"].includes(
        (output.audioContext ?? output.engine?.audioContext)?.state)), [synthRef]);
  // The contexts that stopped, for a recovery of just their engines. null
  // (recover everything) when a muted engine needs restoring too, or a
  // stopped engine cannot name its context.
  const stoppedContexts = useCallback(() => {
    const log = recorder.current;
    if (log.needsRestore(synthRef.current)) return null;
    const contexts = new Set();
    for (const child of log.playbackOutputs(synthRef.current)) {
      let context;
      let state;
      try {
        context = child.getAudioContext?.();
        state = context?.state ?? child.getDiagnostics?.()?.audioContext?.state;
      } catch { return null; }
      if (!["suspended", "interrupted", "closed"].includes(state)) continue;
      if (!context) return null;
      contexts.add(context);
    }
    return contexts.size ? [...contexts] : null;
  }, [synthRef]);
  // A failure message stays: its Retry restarts audio just as a tap would,
  // and it keeps Report.
  const askForTap = useCallback(() => setNotice(previous => previous.kind === "failed" ? previous
    : previous.status === TAP_TO_RESTART && previous.kind === "stopped" ? previous
      : { status: TAP_TO_RESTART, kind: "stopped" }), []);
  // Audio stopped or stalled: restart it now if the browser allows that
  // without a gesture, otherwise (or if that fails) ask for a tap. With
  // engines, only those failed (their context runs): rebuild just them, so
  // the others play on. With contexts, only those stopped: restart just the
  // engines on them. A tap still recovers everything.
  const requestRestart = useCallback((reason, { engines = null, contexts = null } = {}) => {
    if (busy.current) {
      if (!engines) missedWake.current = reason;
      return;
    }
    if (autoWakeFailed.current || initialiseRef?.current?.needed?.() || !canWakeAudioWithoutGesture()) {
      askForTap();
      return;
    }
    const startedAt = performance.now();
    recorder.current.record("auto-wake-start", { reason,
      ...(engines ? { engines: engines.map(engine => engine.audioBackend ?? "samples") } : {}),
      ...(contexts ? { contexts: contexts.length } : {}) });
    void Promise.resolve(restoreRef.current?.({ quiet: true, engines, contexts })).then(ok => {
      recorder.current.record("auto-wake-result", { reason, ok: ok === true,
        durationMs: Math.round(performance.now() - startedAt) });
      if (ok !== true) {
        autoWakeFailed.current = true;
        askForTap();
      }
    });
  }, [askForTap, initialiseRef]);
  const wakeIfMissed = useCallback(() => {
    const reason = missedWake.current;
    missedWake.current = null;
    if (!reason || document.hidden) return;
    if (playbackStopped() || recorder.current.needsRestore(synthRef.current))
      requestRestart(`${reason}-after-recovery`, { contexts: stoppedContexts() });
  }, [playbackStopped, requestRestart, stoppedContexts, synthRef]);
  const startupFailed = useCallback((backend, error) => {
    const message = withoutFinalStop(String(error.message ?? error));
    recorder.current.record("engine-startup-failed", { backend, error: message });
    setStatus(`${backend} could not start: ${message}.`, "failed");
  }, [setStatus]);
  useEffect(() => {
    const log = recorder.current;
    const inputTypes = ["touchstart", "touchmove", "pointerdown", "pointermove", "mousedown", "mousemove", "keydown"];
    const capture = event => {
      if (event.type === "keydown" || event.target?.tagName === "CANVAS") captureInputTiming(event);
    };
    let heartbeatAt = performance.now();
    const heartbeatTick = () => {
      const now = performance.now();
      if (!document.hidden && now - heartbeatAt - 25 > 4)
        recordEventLoopGap(heartbeatAt + 25, now);
      heartbeatAt = now;
    };
    let heartbeat;
    let tapRefresh;
    let taskObserver;
    let onsetMonitor;
    const stopLatency = () => {
      onsetMonitor?.close();
      onsetMonitor = null;
      setOutputOnsetMonitor(null);
      clearInterval(heartbeat);
      heartbeat = undefined;
      clearInterval(tapRefresh);
      tapRefresh = undefined;
      for (const type of inputTypes) window.removeEventListener(type, capture, true);
      taskObserver?.disconnect();
      taskObserver = undefined;
    };
    const updateLatency = () => {
      stopLatency();
      if (!getLatencyMeasurementEnabled()) return;
      onsetMonitor = createOutputOnsetMonitor(() => synthRef.current, recordTouchRender, recordRenderTiming);
      setOutputOnsetMonitor(onsetMonitor);
      onsetMonitor.refresh();
      // Keep per-context render watching attached as engines start or are
      // rebuilt, including while nothing is played (e.g. during a bank load).
      tapRefresh = setInterval(() => onsetMonitor?.refresh(), 2000);
      heartbeatAt = performance.now();
      for (const type of inputTypes) window.addEventListener(type, capture, { capture: true, passive: true });
      heartbeat = setInterval(heartbeatTick, 25);
      if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes("longtask")) {
        taskObserver = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) recordAudioRuntime("main-thread-long-task",
            { startTimeMs: entry.startTime, durationMs: entry.duration });
        });
        taskObserver.observe({ entryTypes: ["longtask"] });
      }
      recordAudioRuntime("latency-diagnostics-capabilities", {
        longTasks: !!taskObserver, pointerEvents: "PointerEvent" in globalThis,
      });
    };
    updateLatency();
    const unsubscribeLatency = subscribeLatencyMeasurement(updateLatency);
    let previous = new Map();
    let wasHidden = false;
    let reportedStartupErrors = "";
    const lifecycle = (event) => {
      // Background timer throttling is not foreground input-processing delay.
      heartbeatAt = performance.now();
      log.record(event.type, {
        visibility: document.visibilityState,
        persisted: event.persisted ?? null,
        outputs: log.snapshot(synthRef.current),
      });
      if (document.hidden || event.type === "pagehide") {
        wasHidden = true;
        if (event.type === "pagehide" || needsMobileBackgroundRecovery()) log.hide(synthRef.current);
      }
      else if (wasHidden || event.persisted) {
        wasHidden = false;
        // A return to the foreground earns a fresh automatic attempt.
        autoWakeFailed.current = false;
        if (needsMobileBackgroundRecovery() && log.snapshot(synthRef.current).length)
          setStatus(TAP_TO_RESTART, "stopped");
        else if (playbackStopped()) requestRestart(event.type, { contexts: stoppedContexts() });
      }
      if (!document.hidden && log.needsRestore(synthRef.current)) requestRestart("muted");
    };
    // Some contexts stop while the page stays visible (sleep, an output
    // device change): check again whenever the window regains focus.
    const focus = () => {
      if (document.hidden || initialiseRef?.current?.needed?.()) return;
      if (playbackStopped() || log.needsRestore(synthRef.current)) requestRestart("focus", { contexts: stoppedContexts() });
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", lifecycle);
    window.addEventListener("pagehide", lifecycle);
    window.addEventListener("pageshow", lifecycle);
    const timer = setInterval(() => {
      if (document.hidden) {
        previous = new Map();
        return;
      }
      const awaitingStart = needsStart();
      if (lastReadiness.current !== awaitingStart) {
        lastReadiness.current = awaitingStart;
        refreshReadiness();
      }
      onsetMonitor?.refresh();
      const children = log.playbackOutputs(synthRef.current);
      const outputs = log.snapshot(synthRef.current, children);
      if (engineLifecycleRef?.current?.loading) {
        log.record("engines-loading", { outputs, pending: getPendingSuperSonicDiagnostics(),
          pendingImports: audioRuntimeReport().pendingImports });
      }
      const startupErrors = (engineLifecycleRef?.current?.errors ?? []).join("; ");
      if (startupErrors && startupErrors !== reportedStartupErrors) {
        reportedStartupErrors = startupErrors;
        startupFailed("Built-in audio", new Error(startupErrors));
      }
      if (log.needsRestore(synthRef.current)) requestRestart("muted");
      const next = new Map();
      let allHealthy = outputs.length > 0;
      // The watchdog's block on a context lifts on that context's own clock
      // progress. Recovery mutes and other engines do not hold it: recovery
      // keeps its own block, and a failed engine cannot sound anyway.
      const contextProgress = new Map();
      // Failed contexts, to recover just their engines; null once a failed
      // engine cannot name its context (recover everything).
      let failedContexts = new Set();
      const failedEngines = [];
      for (const [index, output] of outputs.entries()) {
        // Rendering, wanted at the speakers, but its gate is shut (no mute or
        // recovery asked for that): open it, without a rebuild.
        if (output.outputWanted && output.outputOpen === false && children[index].reopenOutputIfWanted?.())
          log.record("output-reopened", { backend: output.backend });
        const context = output.audioContext ?? output.engine?.audioContext;
        if (!context) { allHealthy = false; continue; }
        const suspension = audioSuspensionFor(children[index].getAudioContext?.());
        const baseline = previous.get(`${output.backend}:${output.contextId}`);
        const last = !suspension?.pending && baseline?.suspension === suspension ? baseline : undefined;
        const processCount = output.engine?.metrics?.engineProcessCount;
        const stalled =
          context.state === "running" &&
          last?.state === "running" &&
          context.currentTime === last.currentTime;
        const rendererStalled =
          context.state === "running" &&
          last?.state === "running" && Number.isFinite(processCount) &&
          last?.processCount === processCount;
        // A canvas gesture can resume or replace engines without using Retry.
        // Require observed progress from every output before clearing its warning.
        const outputHealthy = !(output.error || output.processorFailed || output.engine?.metricsError ||
            output.engine?.transport?.closed || context.state !== "running" ||
            last?.state !== "running" || !Number.isFinite(context.currentTime) ||
            !(context.currentTime > last.currentTime) ||
            (Number.isFinite(processCount) && !(processCount > last.processCount)));
        if (!outputHealthy) allHealthy = false;
        const liveContext = children[index].getAudioContext?.();
        const clockProgress = context.state === "running" && last?.state === "running" &&
          Number.isFinite(context.currentTime) && context.currentTime > last.currentTime;
        if (liveContext) contextProgress.set(liveContext, (contextProgress.get(liveContext) ?? true) && clockProgress);
        // The context itself stopped: no engine on it can sound. Block it.
        const contextFailed = stalled || ["interrupted", "closed"].includes(context.state) ||
          (context.state === "suspended" && (last?.state === "running" || suspension?.resumeFailed));
        if (!suspension?.pending)
          next.set(`${output.backend}:${output.contextId}`, { ...context, processCount, suspension });
        if (
          contextFailed ||
          // One engine failed while its context runs: warn, but do not block
          // the context, which DSF, samples and FluidSynth share. A closed
          // SuperSonic transport drops notes although the context runs.
          rendererStalled ||
          output.processorFailed ||
          output.engine?.transport?.closed
        ) {
          // The gate records the watchdog as this block's owner, so a re-run
          // of this effect cannot lose track of it.
          if (contextFailed && liveContext) blockAudioAttacks(liveContext, "watchdog");
          if (contextFailed) failedContexts = liveContext && failedContexts ? failedContexts.add(liveContext) : null;
          else failedEngines.push(children[index]);
          log.record("audio-needs-attention", {
            backend: output.backend,
            context,
            stalled,
            rendererStalled,
            contextFailed,
          });
        }
      }
      for (const [context, progressing] of contextProgress) {
        if (progressing) allowAudioAttacks(context, "watchdog");
      }
      // Before the first gesture, suspension is normal browser policy,
      // not an interruption requiring a recovery popup.
      if (!initialiseRef?.current?.needed?.()) {
        if (!failedContexts || failedContexts.size)
          requestRestart("watchdog", { contexts: failedContexts && [...failedContexts] });
        else if (failedEngines.length) requestRestart("engine-failed", { engines: failedEngines });
      }
      if (allHealthy && !busy.current && !log.needsRestore(synthRef.current) &&
          !engineLifecycleRef?.current?.loading && !startupErrors &&
          !initialiseRef?.current?.needed?.() &&
          !awaitingStart) {
        autoWakeFailed.current = false;
        setStatus("");
      } else if (!children.length && !awaitingStart && !busy.current) {
        setNotice(previous => previous.status === TAP_TO_RESTART
          ? { status: "", kind: "" } : previous);
      }
      previous = next;
      log.record("sample", { outputs });
    }, 2000);
    return () => {
      unsubscribeLatency();
      stopLatency();
      log.cancelHide();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", lifecycle);
      window.removeEventListener("pagehide", lifecycle);
      window.removeEventListener("pageshow", lifecycle);
      window.removeEventListener("focus", focus);
    };
  }, [setStatus, synthRef, initialiseRef, engineLifecycleRef, startupFailed, needsStart, requestRestart, playbackStopped,
    stoppedContexts]);
  // A context that did not resume after a SoundFont load needs a restart now,
  // not at the next watchdog sample. The loaded bank itself is kept.
  useEffect(() => onAudioResumeFailed(contexts => {
    for (const context of contexts) blockAudioAttacks(context, "watchdog");
    recorder.current.record("resume-after-load-failed", { contexts: contexts.map(context => context.state) });
    requestRestart("resume-after-load-failed", { contexts });
  }), [requestRestart]);
  // Heavy worklet work (SoundFont loads) suspends every engine's context.
  useEffect(() => registerAudioContextProvider(() => {
    const contexts = [];
    for (const output of synthRef.current?.childSynths?.() ?? [synthRef.current]) {
      try { contexts.push(output?.getAudioContext?.()); }
      catch { /* An engine without a context has nothing to suspend. */ }
    }
    return contexts.filter(Boolean);
  }), [synthRef]);
  // A staged SoundFont commits only when every engine is silent: no held or
  // recent keys, no sounding sequence notes, no voices or tails on DSF,
  // samples or SuperSonic. FluidSynth's worklet checks its own output.
  useEffect(() => registerSilenceCheck(() => canLoadColdSoundfont(keysRef.current)), [keysRef]);
  // quiet: an automatic wake. Its banner appears only if it takes longer than
  // AUTO_WAKE_QUIET_MS, and a failure returns false for the caller to ask for
  // a tap instead of reporting it.
  // engines: rebuild only these failed engines (see requestRestart).
  const restore = useCallback(async ({ forceRecreate = false, cycleOnStart = false, quiet = false, engines = null,
    contexts = null } = {}) => {
    if (busy.current) {
      // Serialize retries: concurrent context/worklet replacements can orphan
      // voices. Repeated taps coalesce into one fresh attempt, which runs only
      // if this one fails (see retryAfter).
      retryRequested.current = { forceRecreate: !!retryRequested.current?.forceRecreate || forceRecreate };
      setStatus("Starting audio…", "starting");
      return;
    }
    busy.current = true;
    let succeeded = false;
    const starting = !!initialiseRef?.current?.needed?.();
    const notice = starting ? "Starting audio…" : "Restoring audio…";
    // restoring also makes the banner say "Starting audio…": a quiet attempt
    // shows neither until it has taken AUTO_WAKE_QUIET_MS.
    const announce = () => {
      setWaking(false);
      setRestoring(true);
      setStatus(notice, "starting");
    };
    let noticeTimer;
    if (quiet) {
      setWaking(true);
      noticeTimer = setTimeout(announce, AUTO_WAKE_QUIET_MS);
    } else announce();
    try {
      keysRef.current?.recoverCanvas?.();
      let startupErrors = [];
      const graph = synthRef.current;
      const missingFluidOutput = settingsRef.current.output_fluidsynth &&
        !(graph?.childSynths?.() ?? [graph]).some(output => output?.audioBackend === "fluidsynth") &&
        needsStart({ output_fluidsynth: true });
      const needsPreparation = !engines && (cycleOnStart ? needsStart()
        : !recorder.current.snapshot(graph).length || starting || missingFluidOutput);
      if (initialiseRef?.current && needsPreparation) {
        recorder.current.record("audio-initialisation-start");
        let timer;
        const controller = new AbortController();
        try {
          const result = await Promise.race([
            initialiseRef.current(controller.signal),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                reject(new Error("Audio initialisation timed out"));
                controller.abort();
              }, 45000);
            }),
          ]);
          recorder.current.record("audio-initialisation-result", {
            ...result,
            outputs: recorder.current.snapshot(synthRef.current),
          });
          startupErrors = result?.errors?.map((entry) => entry.error) ?? [];
        } finally {
          clearTimeout(timer);
        }
      }
      // Initial preparation already wakes/builds the enabled outputs. Do not
      // immediately cycle those fresh contexts as though they had interrupted.
      const cycleOrRecover = cycleOnStart ? !needsPreparation : !starting;
      // A targeted FluidSynth rebuild waits for notes to end: say so at once,
      // as the banner's only message, while the other engines play on.
      const onSilenceWait = (waiting, backend) => {
        clearTimeout(noticeTimer);
        setWaking(false);
        setRestoring(true);
        setStatus(waiting ? waitingForNotesMessage(backend) : notice, "starting");
      };
      const results = !cycleOrRecover ? [] : await recorder.current.restore(synthRef.current, engines
        ? { engines, onSilenceWait }
        : { releaseNotes: () => keysRef.current?.releaseActiveBrowserNotes?.(),
          forceRecreate, restartOnly: cycleOnStart, contexts });
      // An abandoned engine (turned off or replaced meanwhile) is not a failure.
      const failed = results.filter((result) => !result.ok && !result.abandoned);
      const recoveredBackends = !cycleOrRecover
        ? recorder.current.snapshot(synthRef.current).filter(output =>
          output.audioContext?.state === "running").map(output => output.backend)
        : results.filter(result => result.ok).map(result => result.backend);
      keysRef.current?.rejoinRecoveredAudio?.(recoveredBackends);
      const ok = !startupErrors.length && !failed.length;
      succeeded = ok;
      clearTimeout(noticeTimer);
      if (ok) {
        autoWakeFailed.current = false;
        setStatus("");
        return ok;
      }
      // After a failed attempt the watchdog asks, rather than retrying on its
      // own every two seconds: an engine left muted keeps it asking.
      autoWakeFailed.current = true;
      if (quiet) return false;
      else if (startupErrors.length)
        setStatus(`Audio could not start: ${[...new Set(startupErrors.map(withoutFinalStop))].join("; ")}.`, "failed");
      else setStatus(`Couldn't restore ${failed.map((result) => result.backend).join(", ")}.`, "failed");
      return ok;
    } catch (error) {
      recorder.current.record("recovery-error", { error: String(error.message ?? error) });
      autoWakeFailed.current = true;
      if (quiet) return false;
      setStatus(`Audio recovery failed: ${withoutFinalStop(error.message ?? error)}.`, "failed");
    } finally {
      clearTimeout(noticeTimer);
      setWaking(false);
      busy.current = false;
      setRestoring(false);
      retryAfter(succeeded, restore);
      wakeIfMissed();
    }
  }, [setStatus, synthRef, keysRef, initialiseRef, needsStart, retryAfter, wakeIfMissed]);
  restoreRef.current = restore;
  const restartFluidSynthWorklet = useCallback(async () => {
    if (busy.current) throw new Error("Another audio recovery is already in progress");
    const outputs = synthRef.current?.childSynths?.() ?? [synthRef.current];
    const output = outputs.find(output => output?.audioBackend === "fluidsynth");
    const engine = peekFluidSynthEngine();
    const context = output?.getAudioContext?.() ?? engine?.context;
    if (!context || context.state !== "running" || (!output?.forceAudioRebuild && !engine))
      throw new Error("Load and enable FluidSynth with running audio first");
    busy.current = true;
    let succeeded = false;
    setRestoring(true);
    setStatus("Starting audio…", "starting");
    recorder.current.record("before-fluidsynth-worklet-restart", {
      outputs: recorder.current.snapshot(synthRef.current),
    });
    try {
      keysRef.current?.releaseActiveBrowserNotes?.();
      blockAudioAttacks(context);
      if (output) {
        output.allSoundOff?.();
        recorder.current.muteOutput(output, 0);
      } else {
        panicFluidSynth();
        muteFluidSynthForRecovery(0);
      }
      // Supplying the current context bypasses context recovery when the
      // FluidSynth adapter is in the graph. A bankless persistent engine has
      // no adapter, so rebuild its worklet directly.
      const ok = output
        ? await output.forceAudioRebuild({ sharedContext: context })
        : await forceFluidSynthEngineRebuild({ sharedContext: context });
      const recoveredContext = output?.getAudioContext?.() ?? peekFluidSynthEngine()?.context;
      if (!ok || recoveredContext !== context || context.state !== "running")
        throw new Error("FluidSynth did not restart on the original running context");
      await output?.clearRecoveryEvents?.();
      // Recovered only once the new worklet renders (its own block count).
      await verifyEngineProgress(output ?? { getDiagnostics: getFluidSynthAudioDiagnostics, getAudioContext: () => context });
      if (output) recorder.current.unmuteOutput(output, { durationMs: 80 });
      else fadeFluidSynthAfterRecovery({ durationMs: 80 });
      allowAudioAttacks(context);
      keysRef.current?.rejoinRecoveredAudio?.(["fluidsynth"]);
      recorder.current.record("after-fluidsynth-worklet-restart", {
        ok: true, contextPreserved: true, outputs: recorder.current.snapshot(synthRef.current),
      });
      setStatus("");
      succeeded = true;
    } catch (error) {
      recorder.current.record("fluidsynth-worklet-restart-error", { error: String(error.message ?? error) });
      // The context also serves samples; a failed worklet must not block them.
      allowAudioAttacks(context);
      setStatus(`Couldn't restart FluidSynth: ${withoutFinalStop(error.message ?? error)}.`, "failed");
      throw error;
    } finally {
      busy.current = false;
      setRestoring(false);
      retryAfter(succeeded, restore);
      wakeIfMissed();
    }
  }, [setStatus, synthRef, keysRef, restore, retryAfter, wakeIfMissed]);
  const save = useCallback(async () => {
    const audioSettings = Object.fromEntries(
      Object.entries(settings).filter(
        ([key]) =>
          key.startsWith("output_") ||
          key.startsWith("osc_") ||
          key.startsWith("dsf_") ||
          key.startsWith("fluidsynth_") ||
          ["volume", "instrument"].includes(key),
      ),
    );
    await recorder.current.prepareReport(synthRef.current);
    const report = { ...recorder.current.report(synthRef.current, audioSettings),
      canvas: keysRef.current?.getCanvasDiagnostics?.() ?? null,
      pending: getPendingSuperSonicDiagnostics() };
    report.serviceWorker = await serviceWorkerDiagnostics();
    saveAudioReport(report);
  }, [synthRef, keysRef, settings]);
  return { status, kind, restoring, waking, restore, restartFluidSynthWorklet, save, dismiss, startupFailed, needsStartForBanner,
    needsStart, record: recorder.current.record };
}
