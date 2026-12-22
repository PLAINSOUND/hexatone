/** Optional browser scsynth output. Reuses OSC's voice/controller implementation.
 * Owns an isolated AudioContext and engine; stale async candidates are disposed
 * by the existing output-request lifecycle. Assets are staged locally, no CDN.
 */
import { SC_SYNTH_DEFS } from "../supercollider-layers.js";
import { create_osc_synth } from "../osc/index.js";
import { createLocalOscTransport } from "./transport.js";
import { warnLog } from "../../../debug/logging.js";
import { pendingAudioSuspension, registerAudioContextProvider } from "../audio-suspension.js";
import { createRecoveryGate } from "../recovery-gate.js";
import { smoothOutputToggle } from "../output-toggle.js";
import { recordAudioRuntime, traceAudioImport } from "../runtime-diagnostics.js";
import { waitForContextRunning, waitForOutputFlowing, waitForAudioTime } from "../audio-readiness.js";
import { SUPERSONIC_VERSION } from "./version.js";
import { pendingSuperSonicStartups as pendingStartups } from "./startup-diagnostics.js";
export { getPendingSuperSonicDiagnostics } from "./startup-diagnostics.js";

const liveOutputs = new Set();
export function disposeSuperSonicOutputs() {
  for (const dispose of [...liveOutputs]) dispose();
}
if (import.meta.hot) {
  import.meta.hot.dispose(disposeSuperSonicOutputs);
  import.meta.hot.on("vite:beforeFullReload", disposeSuperSonicOutputs);
}
// A reload must not find this page's engine still holding its WASM memory:
// phones can refuse the next page's allocation. A page kept in the
// back/forward cache (persisted) keeps its engine.
globalThis.addEventListener?.("pagehide", event => {
  if (!event.persisted) disposeSuperSonicOutputs();
});

// scsynth sample buffers are unused here (synths only), so their growable
// memory stays small: the 768 MB default reservation can fail on phones.
export const SUPERSONIC_MAX_BUFFER_MEMORY = 16 * 1024 * 1024;

export async function create_supersonic_synth(...args) {
  const signal = args[10]?.signal;
  signal?.throwIfAborted();
  const base = new URL(`${import.meta.env.BASE_URL}supersonic/`, location.href).href;
  const url = `${base}client/supersonic.js`;
  const { SuperSonic } = await traceAudioImport("supersonic-client", url,
    () => import(/* @vite-ignore */ url));
  signal?.throwIfAborted();
  return createSuperSonicOutput(SuperSonic, base, args);
}

// Separate construction from asset loading so recovery can be exercised with
// a deterministic audio engine, without a real device or WASM in unit tests.
export async function createSuperSonicOutput(SuperSonic, base, args) {
  const signal = args[10]?.signal;
  signal?.throwIfAborted();
  let sonic;
  let context;
  let disposed = false;
  let stopping = false;
  let rebuilding = null;
  let generation = 0;
  let currentTransport;
  let pruning = 0;
  let recoveryGate;
  let recoveryMuted = false;
  let closeCurrent = () => {};
  const pendingCloses = new Set();
  const pendingContexts = new Set();
  const unregisterContexts = registerAudioContextProvider(() => [context, ...pendingContexts]);
  let phase = "creating-context";
  let gestureAt = null;
  const startupSince = performance.now();
  const startupDiagnostic = () => ({ backend: "supersonic", version: SUPERSONIC_VERSION, phase,
    elapsedMs: performance.now() - startupSince,
    gestureReceived: gestureAt != null,
    contexts: [...pendingContexts].map((candidate) => ({ state: candidate.state, currentTime: candidate.currentTime })),
  });
  pendingStartups.add(startupDiagnostic);
  const wake = event => {
    if (event.target?.closest?.("select, option")) return;
    if (gestureAt == null) gestureAt = performance.now();
    for (const candidate of new Set([context, ...pendingContexts])) {
      if (candidate && candidate.state !== "closed" && candidate.state !== "running") void candidate.resume().catch(() => {});
    }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopping = true;
    generation += 1;
    unregisterContexts();
    liveOutputs.delete(dispose);
    pendingStartups.delete(startupDiagnostic);
    signal?.removeEventListener("abort", dispose);
    window.removeEventListener("beforeunload", dispose);
    document.removeEventListener("pointerdown", wake, true);
    document.removeEventListener("touchend", wake, true);
    document.removeEventListener("keydown", wake, true);
    closeCurrent();
    for (const close of pendingCloses) close();
  };
  liveOutputs.add(dispose);
  signal?.addEventListener("abort", dispose, { once: true });
  window.addEventListener("beforeunload", dispose);
  try {
    let timing = {};
    const build = async () => {
      const ticket = ++generation;
      timing = { startedAt: performance.now() };
      // During a cold restore, FluidSynth can be committing a bank before
      // SuperSonic joins the graph. Create its context after that work exits.
      let suspension;
      while ((suspension = pendingAudioSuspension())) {
        await suspension;
        if (disposed || stopping || ticket !== generation) throw new Error("SuperSonic startup cancelled");
      }
      const nextContext = new AudioContext({ latencyHint: "interactive" });
      pendingContexts.add(nextContext);
      void nextContext.resume().catch(() => {});
      // A hard recovery must release the previous WASM engine before allocating
      // another one. Context activation above still begins on the user gesture.
      await closeCurrent();
      if (disposed || stopping) {
        pendingContexts.delete(nextContext);
        await nextContext.close();
        throw new Error("SuperSonic output is shutting down");
      }
      let nextSonic;
      try {
        nextSonic = new SuperSonic({
        baseURL: `${base}client/`,
        coreBaseURL: `${base}core/`,
        mode: "postMessage",
        audioContext: nextContext,
        // Never expose the worklet directly during init, before our silent
        // output gate has been installed. Clockwork supports manual routing.
        autoConnect: false,
        scsynthOptions: { maxNodes: 4096, realTimeMemorySize: 64 * 1024 },
        maxBufferMemory: SUPERSONIC_MAX_BUFFER_MEMORY,
        });
      } catch (error) {
        // Constructor allocation can fail before normal engine cleanup exists.
        pendingContexts.delete(nextContext);
        await nextContext.close().catch(() => {});
        throw error;
      }
      let closed = false;
      let closing;
      let nextGate;
      let nextTransport;
      const closeNext = () => {
        if (closed) return closing;
        closed = true;
        pendingCloses.delete(closeNext);
        pendingContexts.delete(nextContext);
        nextGate?.disconnect();
        const purge = nextTransport?.pendingPurge();
        const destroying = (purge ? Promise.resolve(purge) : Promise.resolve())
          .then(() => nextSonic.destroy()).catch((error) =>
          warnLog("SuperSonic shutdown:", error),
        );
        const closingContext = nextContext.state !== "closed" ? nextContext.close().catch(() => {}) : Promise.resolve();
        closing = Promise.all([destroying, closingContext]);
        return closing;
      };
      pendingCloses.add(closeNext);
      let deadline;
      // Initial iOS/private-browser activation may be blocked until another
      // gesture. Engine initialisation requires a running clock; do not start its timeout
      // while waiting for browser permission. Hard recovery remains bounded.
      try {
        phase = "waiting-for-context";
        const waitingSince = performance.now();
        await waitForContextRunning(nextContext, { check: () => {
          if (disposed || stopping || ticket !== generation || nextContext.state === "closed")
            throw new Error("SuperSonic recovery superseded");
          const activeWaitSince = context ? waitingSince : gestureAt;
          if (activeWaitSince != null && performance.now() - activeWaitSince > 30000)
            throw new Error(`SuperSonic audio context did not resume (${nextContext.state})`);
        } });
        timing.contextRunningAt = performance.now();
      } catch (error) {
        await closeNext();
        throw error;
      }
      const expired = new Promise((_, reject) => {
        deadline = setTimeout(() => {
          if (ticket === generation) generation += 1;
          reject(new Error("SuperSonic engine initialisation timed out"));
        }, 30000);
      });
      const step = async (work) => {
        let abort;
        const cancellation = new Promise((_, reject) => {
          abort = () => reject(new Error("SuperSonic startup cancelled"));
          signal?.addEventListener("abort", abort, { once: true });
          if (signal?.aborted) abort();
        });
        try {
          const result = await Promise.race([work, expired, cancellation]);
          if (disposed || stopping || ticket !== generation)
            throw new Error("SuperSonic recovery superseded");
          return result;
        } finally {
          signal?.removeEventListener("abort", abort);
        }
      };
      try {
        let failure = null;
        nextSonic.on("in", (msg) => {
          if (msg[0] === "/fail" && msg[1] === "/d_recv") failure = msg[2];
        });
        // SuperSonic's own view of its audio: device, none or requests, and
        // context suspensions it observed. Cheap, bounded runtime events.
        nextSonic.on("audio:source", ({ source, previous }) =>
          recordAudioRuntime("supersonic-audio-source", { source, previous, contextState: nextContext.state }));
        for (const name of ["audiocontext:suspended", "audiocontext:resumed", "audiocontext:interrupted"])
          nextSonic.on(name, () => recordAudioRuntime(`supersonic-${name.replace(":", "-")}`,
            { currentTime: nextContext.currentTime }));
        phase = "initialising-engine";
        await step(nextSonic.init());
        timing.engineReadyAt = performance.now();
        // Stay silent until the first note joins; output activation gets its
        // own fade rather than exposing the new engine at full gain.
        nextGate = createRecoveryGate(nextContext, true);
        nextSonic.node.disconnect();
        nextSonic.node.connect(nextGate.node);
        nextSonic.send("/notify", 1);
        for (const name of args[1] ?? SC_SYNTH_DEFS) {
          phase = `loading-synthdef:${name}`;
          if (!SC_SYNTH_DEFS.includes(name))
            throw new Error(`Local SuperSonic does not include SynthDef ${name}`);
          failure = null;
          await step(nextSonic.loadSynthDef(`${base}synthdefs/hexlab_${name}.scsyndef`));
          await step(nextSonic.sync());
          if (failure) throw new Error(failure);
        }
        if (disposed || stopping || ticket !== generation)
          throw new Error("SuperSonic recovery superseded");
        timing.synthDefsReadyAt = performance.now();
        const closeOld = closeCurrent;
        sonic = nextSonic;
        context = nextContext;
        pendingContexts.delete(nextContext);
        closeCurrent = closeNext;
        recoveryGate = nextGate;
        currentTransport = createLocalOscTransport(sonic, SuperSonic.osc.encodeBundle, () => {
          closeNext();
          // A failed purge retires this engine, not the recoverable output.
          // Explicit shutdown/dispose still owns the output lifetime.
        });
        nextTransport = currentTransport;
        currentTransport.setTailPruning(pruning);
        closeOld();
      } catch (error) {
        await closeNext();
        throw error;
      } finally {
        clearTimeout(deadline);
      }
    };
    // Restored settings may initialise before a gesture. Resume synchronously
    // from real input, alongside the composite prepare/ensureAwake hooks.
    document.addEventListener("pointerdown", wake, true);
    document.addEventListener("touchend", wake, true);
    document.addEventListener("keydown", wake, true);
    // Passive page startup is allowed to wait for browser permission. Only
    // an actual pointer/key gesture starts the context-activation deadline.
    await build();
    // Prime cold output before publishing the engine to Keys. Delaying the
    // gate at the first note would swallow its attack. Open the gate once the
    // device is presenting this context's output (at most 500 ms, the former
    // fixed hold), then publish when the fade has ended on the audio clock.
    const output = await waitForOutputFlowing(context, { maxWaitMs: 500 });
    if (disposed || stopping) throw new Error("SuperSonic startup superseded");
    const { endTime } = recoveryGate.fadeIn({ durationMs: 40 });
    await waitForAudioTime(context, endTime, { maxWaitMs: 60 });
    if (disposed || stopping) throw new Error("SuperSonic startup superseded");
    const readyAt = performance.now();
    const span = (from, to) => from != null && to != null ? Math.round(to - from) : null;
    recordAudioRuntime("engine-ready", { backend: "supersonic", totalMs: Math.round(readyAt - startupSince),
      waitForContextMs: span(timing.startedAt, timing.contextRunningAt),
      engineInitMs: span(timing.contextRunningAt, timing.engineReadyAt),
      synthDefsMs: span(timing.engineReadyAt, timing.synthDefsReadyAt),
      outputFlowingMs: Math.round(output.waitedMs), outputSignal: output.signal,
      gateOpenMs: span(timing.synthDefsReadyAt, readyAt) });
    phase = "ready";
    pendingStartups.delete(startupDiagnostic);
    signal?.removeEventListener("abort", dispose);
    // Stable transport keeps the OSC voice implementation and live fader values.
    const transport = {
      send: (...values) => {
        if (recoveryMuted && values[0] === "/s_new") return;
        return currentTransport.send(...values);
      },
      cancelScheduled: (...values) => currentTransport.cancelScheduled(...values),
      release: (...values) => currentTransport.release(...values),
      _flushBundles: () => currentTransport._flushBundles(),
      panic: () => currentTransport.panic(),
      prepare: () => context.resume(),
      hasVoices: () => currentTransport.hasVoices(),
      getDiagnostics: () => currentTransport.getDiagnostics(),
      setTailPruning: (value) => {
        pruning = value;
        currentTransport.setTailPruning(value);
      },
    };
    args[10] = { ...args[10], transport };
    const synth = await create_osc_synth(...args);
    synth.audioBackend = "supersonic";
    synth.getAudioContext = () => context;
    // A failed purge closes the transport and every later note is dropped:
    // such an engine is not ready, whatever its context state.
    synth.transportClosed = () => currentTransport.isClosed?.() ?? false;
    synth.getDiagnosticOutput = () => recoveryGate?.node;
    synth.muteForRecovery = (durationMs) => { recoveryMuted = true; return recoveryGate?.mute(durationMs); };
    synth.fadeAfterRecovery = () => {
      recoveryMuted = false;
      if (!synth.isOutputPaused?.()) return recoveryGate?.fadeIn();
    };
    synth.clearRecoveryEvents = async () => {
      await currentTransport.cancelScheduled();
      if (currentTransport.getDiagnostics().transport?.closed) throw new Error("SuperSonic purge failed");
    };
    const diagnostics = synth.getDiagnostics;
    synth.prepareDiagnostics = () => currentTransport.prepareDiagnostics();
    synth.getDiagnostics = () => ({
      ...diagnostics(),
      audioContext: {
        state: context?.state,
        currentTime: context?.currentTime,
        sampleRate: context?.sampleRate,
        baseLatency: context?.baseLatency,
        outputLatency: context?.outputLatency ?? null,
      },
    });
    const shutdown = synth.shutdown;
    synth.shutdown = (options) => {
      stopping = true;
      document.removeEventListener("pointerdown", wake, true);
      document.removeEventListener("touchend", wake, true);
      document.removeEventListener("keydown", wake, true);
      try { return shutdown(options); }
      finally { if (options?.panic) dispose(); }
    };
    synth.forceAudioRebuild = () => {
      if (stopping) return Promise.reject(new Error("SuperSonic output is shutting down"));
      if (rebuilding) return rebuilding;
      // Do not wait for a stale engine's purge acknowledgement.
      rebuilding = build().finally(() => {
        rebuilding = null;
      });
      return rebuilding;
    };
    return smoothOutputToggle(synth, {
      mute: (durationMs) => recoveryGate?.mute(durationMs),
      fadeIn: (options) => {
        if (recoveryMuted) return;
        recoveryGate?.fadeIn({ fromCurrent: true,
          delayMs: options?.delayMs ?? 0, durationMs: options.durationMs });
      },
      cutOnShutdown: true,
      reuseWindowMs: 5000,
      keepWarm: true,
    });
  } catch (error) {
    dispose();
    throw new Error(`SuperSonic could not start: ${error.message}`, { cause: error });
  }
}
