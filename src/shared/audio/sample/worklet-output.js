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
// the live engines that claimed an instrument (from the claim on, while it is
// still being fetched or sent), which is never dropped.
const held = new WeakMap();
const heldIn = context => {
  if (!held.has(context)) held.set(context, new Map());
  return held.get(context);
};

// A processor that has not acknowledged an instrument by then is taken as
// failed: the engine builds a new node on its next use. The clock starts once
// the decoded samples are posted; the processor only wraps them.
export const SAMPLE_WORKLET_ACK_MS = 5000;

/**
 * Creates the processor node for one engine, connected to `destination`.
 * onEnded(ids) receives voices that finished or were stolen. onFailed() is
 * called once when the processor stops (an error, or no acknowledgement):
 * it reports no more ends, so its owner ends the voices and disposes it.
 */
export async function createSampleWorklet(context, destination, { onEnded, onStats, onFailed } = {}) {
  await loadModule(context);
  const node = new AudioWorkletNode(context, "hexatone-sample", {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
  });
  node.connect(destination);
  // key → { settle, timer }: instruments sent and not yet acknowledged.
  const waiting = new Map();
  // key → the entry this engine reserved (a later entry for the same key is another's).
  const using = new Map();
  const reserve = (key, entry) => {
    const previous = using.get(key);
    if (previous === entry) return;
    if (previous) previous.users--;
    using.set(key, entry);
    entry.users++;
  };
  // Every unacknowledged instrument is settled as never held, so its waiters
  // stop waiting and the next claim sends it again.
  const settleWaiting = () => {
    for (const { settle, timer } of waiting.values()) { clearTimeout(timer); settle(false); }
    waiting.clear();
  };
  const fail = () => {
    if (output.failed) return;
    output.failed = true;
    settleWaiting();
    onFailed?.();
  };
  const output = {
    context, node, failed: false, epoch: 0,
    post(data) { if (!output.failed) node.port.postMessage({ ...data, epoch: output.epoch }); },
    frameAt(time) { return Math.round(time * context.sampleRate); },
    // { ready } if the scope holds the instrument or another engine is
    // sending it; else { entry }: this engine sends it with send(entry, …),
    // or calls entry.settle(false) if it cannot. Either way the instrument is
    // reserved for this engine from now on, so sending another cannot drop it.
    claim(key) {
      const instruments = heldIn(context);
      let entry = instruments.get(key);
      if (entry) {
        // Most recently used last.
        instruments.delete(key);
        instruments.set(key, entry);
        reserve(key, entry);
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
      reserve(key, entry);
      return { entry };
    },
    // This engine plays the instrument until disposed: keep it (reserved since its claim).
    use(key) {
      const entry = heldIn(context).get(key);
      if (entry) reserve(key, entry);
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
      // A failed processor will never acknowledge it.
      if (output.failed) { entry.settle(false); return entry.ready; }
      const timer = setTimeout(() => { if (waiting.get(key)?.settle === entry.settle) fail(); }, SAMPLE_WORKLET_ACK_MS);
      waiting.set(key, { settle: entry.settle, timer });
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
      settleWaiting();
      for (const entry of using.values()) entry.users--;
      using.clear();
    },
  };
  // The node's processor has stopped: nothing it was sent will be acknowledged.
  node.onprocessorerror = fail;
  node.port.onmessage = ({ data }) => {
    if (data?.type === "ended") onEnded?.(data.ids ?? []);
    else if (data?.type === "buffers-ready") {
      const wait = waiting.get(data.key);
      if (!wait) return;
      clearTimeout(wait.timer);
      waiting.delete(data.key);
      wait.settle(true);
    } else if (data?.type === "stats") onStats?.(data);
  };
  return output;
}
