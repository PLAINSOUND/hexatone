import processorUrl from "./output-onset-processor.js?worker&url";

const modules = new WeakMap();

// Observe the active graph, including replacements that reuse the same context.
export function createOutputOnsetMonitor(getSynth, report) {
  const taps = new Map();
  function remove(backend, tap) {
    taps.delete(backend);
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
        node.port.onmessage = ({ data: { id, ...detail } }) => report(id, detail);
        node.onprocessorerror = () => { tap.status = "unavailable"; };
        node.connect(context.destination); // Output is always silence.
        source.connect(node);
        tap.status = "ready";
      }).catch(() => { tap.status = "unavailable"; });
    }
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
    close() { for (const [backend, tap] of taps) remove(backend, tap); },
  };
}
