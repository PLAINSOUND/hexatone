import { useCallback, useEffect, useReducer, useRef, useState } from "preact/hooks";
import { createAudioRecovery, saveAudioReport } from "./recovery.js";
import { getPendingSuperSonicDiagnostics } from "./supersonic/startup-diagnostics.js";
import { createOutputOnsetMonitor } from "./output-onset.js";
import { setOutputOnsetMonitor, recordTouchRender, recordRenderTiming, audioRuntimeReport, recordAudioRuntime, captureInputTiming, recordEventLoopGap,
  getLatencyMeasurementEnabled, subscribeLatencyMeasurement } from "./runtime-diagnostics.js";
import { blockAudioAttacks, allowAudioAttacks } from "./attack-gate.js";
import { fadeFluidSynthAfterRecovery, forceFluidSynthEngineRebuild, muteFluidSynthForRecovery,
  panicFluidSynth, peekFluidSynthEngine } from "./fluidsynth/index.js";
import { needsMobileBackgroundRecovery } from "./background-policy.js";
import { serviceWorkerDiagnostics } from "./report-environment.js";
import { audioSuspensionFor, registerAudioContextProvider } from "./audio-suspension.js";

// Engine errors are full sentences; the status line adds its own full stop.
const withoutFinalStop = text => String(text).replace(/\.+\s*$/, "");

export function needsInitialAudioStart(synth, settings = {}, soundfontLookupComplete = false) {
  const outputs = (synth?.childSynths?.() ?? [synth]).filter(Boolean);
  const ready = backend => outputs.some(output => {
    if ((output.audioBackend ?? (output.family === "sample" ? "samples" : null)) !== backend) return false;
    try {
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
  const dismiss = useCallback(() => {
    recorder.current.record("alert-dismissed");
    setStatus("");
  }, [setStatus]);
  const busy = useRef(false);
  const retryRequested = useRef(false);
  const startupFailed = useCallback((backend, error) => {
    const message = withoutFinalStop(String(error.message ?? error));
    recorder.current.record("engine-startup-failed", { backend, error: message });
    setStatus(`${backend} could not start: ${message}. Tap Retry, or Report to save diagnostics.`, "failed");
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
    const watchdogBlocks = new WeakSet();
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
        if (needsMobileBackgroundRecovery() && log.snapshot(synthRef.current).length)
          setStatus("Audio may have been interrupted. Tap Retry if sound is missing.", "stopped");
        else if (log.snapshot(synthRef.current, log.playbackOutputs(synthRef.current)).some(output =>
          ["suspended", "interrupted", "closed"].includes(
            (output.audioContext ?? output.engine?.audioContext)?.state)))
          setStatus("Audio paused while away. Tap Retry to resume.", "stopped");
      }
      if (!document.hidden && log.needsRestore(synthRef.current) && !busy.current)
        setStatus("Audio paused while away. Tap Retry to resume.", "stopped");
    };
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
      if (log.needsRestore(synthRef.current) && !busy.current)
        setStatus("Audio paused while away. Tap Retry to resume.", "stopped");
      const next = new Map();
      let allHealthy = outputs.length > 0;
      for (const [index, output] of outputs.entries()) {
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
        if (output.error || output.processorFailed || output.engine?.metricsError ||
            output.engine?.transport?.closed || context.state !== "running" ||
            last?.state !== "running" || !Number.isFinite(context.currentTime) ||
            !(context.currentTime > last.currentTime) ||
            (Number.isFinite(processCount) && !(processCount > last.processCount)))
          allHealthy = false;
        if (!suspension?.pending)
          next.set(`${output.backend}:${output.contextId}`, { ...context, processCount, suspension });
        if (
          stalled ||
          rendererStalled ||
          output.processorFailed ||
          ["interrupted", "closed"].includes(context.state) ||
          (context.state === "suspended" && (last?.state === "running" || suspension?.resumeFailed))
        ) {
          const failedContext = children[index].getAudioContext?.();
          if (failedContext) {
            watchdogBlocks.add(failedContext);
            blockAudioAttacks(failedContext);
          }
          // Before the first gesture, suspension is normal browser policy,
          // not an interruption requiring a recovery popup.
          if (!busy.current && !initialiseRef?.current?.needed?.())
            setStatus("Built-in audio needs attention.", "stopped");
          log.record("audio-needs-attention", {
            backend: output.backend,
            context,
            stalled,
            rendererStalled,
          });
        }
      }
      if (allHealthy && !busy.current && !log.needsRestore(synthRef.current) &&
          !engineLifecycleRef?.current?.loading && !startupErrors &&
          !initialiseRef?.current?.needed?.() &&
          !awaitingStart) {
        for (const child of children) {
          const context = child.getAudioContext?.();
          if (context && watchdogBlocks.delete(context)) allowAudioAttacks(context);
        }
        setStatus("");
      } else if (!children.length && !awaitingStart && !busy.current) {
        setNotice(previous => previous.status === "Built-in audio needs attention."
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
    };
  }, [setStatus, synthRef, initialiseRef, engineLifecycleRef, startupFailed, needsStart]);
  // Heavy worklet work (SoundFont loads) suspends every engine's context.
  useEffect(() => registerAudioContextProvider(() => {
    const contexts = [];
    for (const output of synthRef.current?.childSynths?.() ?? [synthRef.current]) {
      try { contexts.push(output?.getAudioContext?.()); }
      catch { /* An engine without a context has nothing to suspend. */ }
    }
    return contexts.filter(Boolean);
  }), [synthRef]);
  const restore = useCallback(async ({ forceRecreate = false, cycleOnStart = false } = {}) => {
    if (busy.current) {
      // Serialize retries: concurrent context/worklet replacements can orphan
      // voices. Repeated taps coalesce into one fresh attempt, not a no-op.
      retryRequested.current = true;
      setStatus("Retry requested… Waiting for the current audio attempt to finish.", "starting");
      return;
    }
    busy.current = true;
    const starting = !!initialiseRef?.current?.needed?.();
    setRestoring(true);
    setStatus(starting ? "Starting audio…" : "Restoring audio…", "starting");
    try {
      keysRef.current?.recoverCanvas?.();
      let startupErrors = [];
      const graph = synthRef.current;
      const missingFluidOutput = settingsRef.current.output_fluidsynth &&
        !(graph?.childSynths?.() ?? [graph]).some(output => output?.audioBackend === "fluidsynth") &&
        needsStart({ output_fluidsynth: true });
      const needsPreparation = cycleOnStart ? needsStart()
        : !recorder.current.snapshot(graph).length || starting || missingFluidOutput;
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
      const results = !cycleOrRecover ? [] : await recorder.current.restore(synthRef.current, {
        releaseNotes: () => keysRef.current?.releaseActiveBrowserNotes?.(),
        forceRecreate, restartOnly: cycleOnStart,
      });
      const failed = results.filter((result) => !result.ok);
      const recoveredBackends = !cycleOrRecover
        ? recorder.current.snapshot(synthRef.current).filter(output =>
          output.audioContext?.state === "running").map(output => output.backend)
        : results.filter(result => result.ok).map(result => result.backend);
      keysRef.current?.rejoinRecoveredAudio?.(recoveredBackends);
      setStatus(
        startupErrors.length
          ? `Audio startup failed: ${[...new Set(startupErrors.map(withoutFinalStop))].join("; ")}. Tap Retry, or Report to save diagnostics.`
          : failed.length
          ? `Could not restore ${failed.map((result) => result.backend).join(", ")}. Retry?`
          : "Audio engines restored. Try a note; if silent, save a diagnostic report.",
        startupErrors.length || failed.length ? "failed" : "",
      );
      return !startupErrors.length && !failed.length;
    } catch (error) {
      recorder.current.record("recovery-error", { error: String(error.message ?? error) });
      setStatus(`Audio recovery failed: ${error.message ?? error}. Retry?`, "failed");
    } finally {
      busy.current = false;
      setRestoring(false);
      if (retryRequested.current) {
        retryRequested.current = false;
        void restore();
      }
    }
  }, [setStatus, synthRef, keysRef, initialiseRef, needsStart]);
  const cycleContexts = useCallback(async () => {
    if (busy.current) throw new Error("Another audio recovery is already in progress");
    busy.current = true;
    setRestoring(true);
    setStatus("Suspending and resuming audio…", "starting");
    try {
      const results = await recorder.current.restore(synthRef.current, {
        restartOnly: true,
        releaseNotes: () => keysRef.current?.releaseActiveBrowserNotes?.(),
      });
      keysRef.current?.rejoinRecoveredAudio?.(results.filter(result => result.ok).map(result => result.backend));
      const failed = results.filter(result => !result.ok);
      if (failed.length) throw new Error(failed.map(result => `${result.backend}: ${result.error}`).join("; "));
      setStatus("Audio engines restored by suspend/resume. Compare the response with the same sound.");
      return results;
    } catch (error) {
      setStatus(`Audio suspend/resume failed: ${error.message ?? error}`, "failed");
      throw error;
    } finally {
      busy.current = false;
      setRestoring(false);
      if (retryRequested.current) {
        retryRequested.current = false;
        void restore();
      }
    }
  }, [setStatus, synthRef, keysRef, restore]);
  const restartFluidSynthWorklet = useCallback(async () => {
    if (busy.current) throw new Error("Another audio recovery is already in progress");
    const outputs = synthRef.current?.childSynths?.() ?? [synthRef.current];
    const output = outputs.find(output => output?.audioBackend === "fluidsynth");
    const engine = peekFluidSynthEngine();
    const context = output?.getAudioContext?.() ?? engine?.context;
    if (!context || context.state !== "running" || (!output?.forceAudioRebuild && !engine))
      throw new Error("Load and enable FluidSynth with running audio first");
    busy.current = true;
    setRestoring(true);
    setStatus("Restarting FluidSynth worklet…", "starting");
    recorder.current.record("before-fluidsynth-worklet-restart", {
      outputs: recorder.current.snapshot(synthRef.current),
    });
    try {
      keysRef.current?.releaseActiveBrowserNotes?.();
      blockAudioAttacks(context);
      if (output) {
        output.allSoundOff?.();
        output.muteForRecovery?.(0);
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
      if (output) output.fadeAfterRecovery?.({ durationMs: 80 });
      else fadeFluidSynthAfterRecovery({ durationMs: 80 });
      allowAudioAttacks(context);
      keysRef.current?.rejoinRecoveredAudio?.(["fluidsynth"]);
      recorder.current.record("after-fluidsynth-worklet-restart", {
        ok: true, contextPreserved: true, outputs: recorder.current.snapshot(synthRef.current),
      });
      setStatus("Audio engines restored: FluidSynth worklet restarted on the same context.");
    } catch (error) {
      recorder.current.record("fluidsynth-worklet-restart-error", { error: String(error.message ?? error) });
      // The context also serves samples; a failed worklet must not block them.
      allowAudioAttacks(context);
      setStatus(`FluidSynth worklet restart failed: ${error.message ?? error}`, "failed");
      throw error;
    } finally {
      busy.current = false;
      setRestoring(false);
      if (retryRequested.current) {
        retryRequested.current = false;
        void restore();
      }
    }
  }, [setStatus, synthRef, keysRef, restore]);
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
  return { status, kind, restoring, restore, cycleContexts, restartFluidSynthWorklet, save, dismiss, startupFailed, needsStartForBanner,
    needsStart };
}
