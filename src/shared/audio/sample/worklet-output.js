// The Internal Sounds worklet node and the instruments its scope holds.
import processorUrl from "./sample-processor.js?worker&url";

// Developer setting while the worklet replaces the node graph:
// localStorage hexatone_sample_engine = "nodes" selects the old engine.
export const SAMPLE_ENGINE_KEY = "hexatone_sample_engine";
export function sampleEngineUsesWorklet() {
  try { return globalThis.localStorage?.getItem(SAMPLE_ENGINE_KEY) !== "nodes"; }
  catch { return true; }
}

const modules = new WeakMap();
async function loadModule(context) {
  if (!modules.has(context)) {
    const work = context.audioWorklet.addModule(processorUrl).catch(error => { modules.delete(context); throw error; });
    modules.set(context, work);
  }
  await modules.get(context);
}

// Instruments each context's worklet scope holds, oldest first:
// key → { bytes, ready (resolves true once the processor holds it, false if
// it never will), users }.
// The processor keeps them for every node in that context, so a rebuilt node
// does not need them sent again; a new context starts empty. `users` counts
// the live engines playing an instrument, which is never dropped.
const held = new WeakMap();
const heldIn = context => {
  if (!held.has(context)) held.set(context, new Map());
  return held.get(context);
};

/**
 * Creates the processor node for one engine, connected to `destination`.
 * onEnded(ids) receives voices that finished or were stolen.
 */
export async function createSampleWorklet(context, destination, { onEnded, onStats } = {}) {
  await loadModule(context);
  const node = new AudioWorkletNode(context, "hexatone-sample", {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
  });
  node.connect(destination);
  const waiting = new Map();
  const using = new Set();
  const output = {
    context, node, failed: false, epoch: 0,
    post(data) { if (!output.failed) node.port.postMessage({ ...data, epoch: output.epoch }); },
    frameAt(time) { return Math.round(time * context.sampleRate); },
    // { ready } if the scope holds the instrument or another engine is
    // sending it; else { entry }: this engine sends it with send(entry, …),
    // or calls entry.settle(false) if it cannot.
    claim(key) {
      const instruments = heldIn(context);
      let entry = instruments.get(key);
      if (entry) {
        // Most recently used last.
        instruments.delete(key);
        instruments.set(key, entry);
        return { ready: entry.ready };
      }
      let settle;
      entry = { bytes: 0, users: 0 };
      entry.ready = new Promise(resolve => { settle = resolve; }).then(held => {
        // Never held (the sender failed or was disposed first): send it again.
        if (!held && instruments.get(key) === entry) instruments.delete(key);
        return held;
      });
      entry.settle = settle;
      instruments.set(key, entry);
      return { entry };
    },
    // This engine plays the instrument until disposed: keep it.
    use(key) {
      const entry = heldIn(context).get(key);
      if (!entry || using.has(key)) return;
      using.add(key);
      entry.users++;
    },
    // Sends decoded AudioBuffers (one per zone) to the processor, without a
    // copy kept here, and resolves when the processor holds them. Older
    // instruments are dropped once the scope holds more than budgetBytes;
    // voices still playing them keep their data until they end.
    send(entry, key, buffers, zoneOptions, budgetBytes) {
      const transfer = [];
      let bytes = 0;
      const zones = buffers.map((buffer, index) => {
        const channels = [];
        for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
          const data = new Float32Array(buffer.length);
          buffer.copyFromChannel(data, c);
          channels.push(data);
          transfer.push(data.buffer);
          bytes += data.byteLength;
        }
        return { channels, ...zoneOptions[index] };
      });
      const instruments = heldIn(context);
      entry.bytes = bytes;
      waiting.set(key, entry.settle);
      node.port.postMessage({ command: "buffers", key, zones }, transfer);
      let total = 0;
      for (const { bytes: size } of instruments.values()) total += size;
      for (const [oldKey, old] of instruments) {
        if (total <= budgetBytes) break;
        if (oldKey === key || old.users > 0) continue;
        instruments.delete(oldKey);
        total -= old.bytes;
        node.port.postMessage({ command: "drop", key: oldKey });
      }
      return entry.ready;
    },
    clear() {
      output.epoch++;
      node.port.postMessage({ command: "clear", epoch: output.epoch });
    },
    dispose() {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      node.disconnect();
      for (const resolve of waiting.values()) resolve(false);
      waiting.clear();
      const instruments = heldIn(context);
      for (const key of using) {
        const entry = instruments.get(key);
        if (entry) entry.users--;
      }
      using.clear();
    },
  };
  node.onprocessorerror = () => { output.failed = true; };
  node.port.onmessage = ({ data }) => {
    if (data?.type === "ended") onEnded?.(data.ids ?? []);
    else if (data?.type === "buffers-ready") {
      waiting.get(data.key)?.(true);
      waiting.delete(data.key);
    } else if (data?.type === "stats") onStats?.(data);
  };
  return output;
}
