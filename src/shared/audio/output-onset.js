import processorUrl from "./output-onset-processor.js?worker&url";
import { allowAudioAttacks } from "./attack-gate.js";

const modules = new WeakMap();
const contextIds = new WeakMap();
let nextContextId = 0;
// Stable per-page identifiers so reports can group engines by AudioContext.
export function audioContextId(context) {
  if (!contextIds.has(context)) contextIds.set(context, ++nextContextId);
  return contextIds.get(context);
}
// Engines on the shared context are preferred for the induced-stall test.
const SHARED_CONTEXT_BACKENDS = ["fluidsynth", "dsf", "samples"];

// Observe the active graph, including replacements that reuse the same context.
// reportRender receives render-timing, render-stall and render-stall-induced
// messages from the one tap per context that watches render timing.
export function createOutputOnsetMonitor(getSynth, report, reportRender = () => {}) {
  const taps = new Map();
  const watchers = new Map(); // context -> tap
  function backendsOn(context) {
    return [...taps].filter(([, tap]) => tap.source.context === context).map(([backend]) => backend);
  }
  function assignWatchers() {
    for (const [backend, tap] of taps) {
      if (tap.status !== "ready") continue;
      const context = tap.source.context;
      if (watchers.has(context)) continue;
      watchers.set(context, tap);
      tap.watching = true;
      tap.node.port.postMessage({ watchRender: true });
      reportRender({ type: "render-watch", contextId: audioContextId(context), backend,
        backends: backendsOn(context), sampleRate: context.sampleRate ?? null,
        baseLatency: context.baseLatency ?? null, outputLatency: context.outputLatency ?? null });
    }
  }
  function remove(backend, tap) {
    taps.delete(backend);
    if (tap.watching) {
      watchers.delete(tap.source.context);
      tap.watching = false;
    }
    if (!tap.node) return;
    try { tap.source.disconnect(tap.node); }
    catch (error) { if (error.name !== "InvalidAccessError") throw error; } // Engine already disconnected.
    tap.node.port.onmessage = null;
    tap.node.port.postMessage({ stop: true });
    tap.node.port.close();
    tap.node.disconnect();
  }
  function refresh() {
    const synth = getSynth();
    const sources = new Map();
    for (const child of synth?.childSynths?.() ?? [synth]) {
      const source = child?.getDiagnosticOutput?.();
      if (source) sources.set(child.audioBackend ?? "samples", source);
    }
    for (const [backend, tap] of taps)
      if (sources.get(backend) !== tap.source) remove(backend, tap);
    for (const [backend, source] of sources) {
      if (taps.has(backend)) continue;
      const context = source.context;
      const tap = { source, status: "unavailable" };
      taps.set(backend, tap);
      if (!context?.audioWorklet) continue;
      tap.status = "warming";
      if (!modules.has(context)) modules.set(context, context.audioWorklet.addModule(processorUrl)
        .catch(error => { modules.delete(context); throw error; }));
      modules.get(context).then(() => {
        if (taps.get(backend) !== tap) return;
        const node = new AudioWorkletNode(context, "hexatone-output-onset", { outputChannelCount: [1] });
        tap.node = node;
        node.port.onmessage = ({ data }) => {
          if (data.type === "render-stall-induced" && data.whileSuspended) tap.onPortBlocked?.(data);
          if (typeof data.type === "string" && data.type.startsWith("render-")) {
            reportRender({ ...data, contextId: audioContextId(context), backends: backendsOn(context) });
            return;
          }
          const { id, ...detail } = data;
          report(id, detail);
        };
        node.onprocessorerror = () => { tap.status = "unavailable"; };
        node.connect(context.destination); // Output is always silence.
        source.connect(node);
        tap.status = "ready";
        assignWatchers();
      }).catch(() => { tap.status = "unavailable"; });
    }
    assignWatchers();
  }
  return {
    refresh,
    arm(backend, context, id, delayMs) {
      refresh();
      const tap = taps.get(backend);
      if (!tap || tap.source.context !== context) return "unavailable";
      if (tap.status !== "ready") return tap.status;
      tap.node.port.postMessage({ id, frame: Math.floor((context.currentTime + delayMs / 1000) * context.sampleRate) });
      return "awaiting-signal";
    },
    // Block one context's render thread once. Prefers the shared engine context.
    induceStall(ms) {
      refresh();
      const ready = [...taps].filter(([, tap]) => tap.status === "ready");
      const [, tap] = ready.find(([backend]) => SHARED_CONTEXT_BACKENDS.includes(backend)) ?? ready[0] ?? [];
      if (!tap) return null;
      tap.node.port.postMessage({ induceStallMs: ms });
      return { contextId: audioContextId(tap.source.context), backends: backendsOn(tap.source.context) };
    },
    // Suspend every monitored context, block the worklet thread from a
    // message handler, then resume: tests whether a stall with no render
    // call pending leaves output delay behind.
    async induceStallWhileSuspended(ms) {
      refresh();
      const ready = [...taps].filter(([, tap]) => tap.status === "ready");
      const [, tap] = ready.find(([backend]) => SHARED_CONTEXT_BACKENDS.includes(backend)) ?? ready[0] ?? [];
      if (!tap) return null;
      const contexts = [...new Set(ready.map(([, entry]) => entry.source.context))];
      let timer;
      try {
        await Promise.all(contexts.map(context => context.suspend()));
        await Promise.race([
          new Promise(resolve => {
            tap.onPortBlocked = resolve;
            tap.node.port.postMessage({ blockPortMs: ms });
          }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("The audio thread did not answer")), ms + 3000); }),
        ]);
      } finally {
        clearTimeout(timer);
        tap.onPortBlocked = null;
        await Promise.all(contexts.map(context => context.resume()));
        // The recovery watchdog may have seen the suspension; it was intended.
        for (const context of contexts) allowAudioAttacks(context);
      }
      return { contextId: audioContextId(tap.source.context), backends: backendsOn(tap.source.context),
        suspendedContexts: contexts.map(audioContextId) };
    },
    close() { for (const [backend, tap] of taps) remove(backend, tap); },
  };
}
