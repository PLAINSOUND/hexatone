/**
 * Event-to-sound measurement for the diagnostics report. While it listens,
 * each note played by touch, mouse, computer key or MIDI is matched with the
 * next sustained onset the microphone hears. The delay runs from the input
 * event's timestamp to the moment the onset was processed, so it includes
 * microphone input buffering (usually a few milliseconds) as well as the
 * speaker-to-microphone distance (about 3 ms per metre).
 */
import processorUrl from "./onset-listener-processor.js?worker&url";
import { ensureSharedAudioContext } from "./shared-context.js";
import { recordEventToSound, subscribeInputAttacks } from "./runtime-diagnostics.js";

const modules = new WeakMap();
export const EVENT_TO_SOUND_DEFAULTS = Object.freeze({ maxMs: 30000, maxNotes: 20, matchWindowMs: 1000 });

// Pair each onset with the latest unmatched input event before it inside the
// window. Events with no onset (missed or too quiet) are left out.
export function matchEventOnsets(attacks, onsets, windowMs = EVENT_TO_SOUND_DEFAULTS.matchWindowMs) {
  const used = new Set();
  const pairs = [];
  for (const onset of [...onsets].sort((a, b) => a.epochMs - b.epochMs)) {
    let match = null;
    for (const attack of attacks) {
      if (used.has(attack) || attack.epochMs > onset.epochMs || onset.epochMs - attack.epochMs > windowMs) continue;
      if (!match || attack.epochMs > match.epochMs) match = attack;
    }
    if (!match) continue;
    used.add(match);
    // Earlier unmatched events can no longer pair with a later onset.
    for (const attack of attacks) if (attack.epochMs < match.epochMs) used.add(attack);
    pairs.push({ source: match.source, delayMs: onset.epochMs - match.epochMs });
  }
  return pairs;
}

export function summarizeEventToSound(pairs) {
  const stats = values => {
    const sorted = [...values].sort((a, b) => a - b);
    return { count: sorted.length, median: (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2, min: sorted[0], max: sorted.at(-1) };
  };
  const bySource = {};
  for (const pair of pairs) (bySource[pair.source] ??= []).push(pair.delayMs);
  return Object.fromEntries(Object.entries(bySource).map(([source, values]) => [source, stats(values)]));
}

// Starts listening; resolves with the result once stopped, after maxNotes
// matched notes, or after maxMs. onProgress receives the matched count.
export async function measureEventToSound({ signal, onProgress, ...options } = {}) {
  const settings = { ...EVENT_TO_SOUND_DEFAULTS, ...options };
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone input is not available here (it needs HTTPS).");
  const context = ensureSharedAudioContext();
  if (context.state !== "running") await context.resume();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  let source;
  let node;
  let unsubscribe = () => {};
  try {
    if (!modules.has(context)) modules.set(context, context.audioWorklet.addModule(processorUrl)
      .catch(error => { modules.delete(context); throw error; }));
    await modules.get(context);
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, "hexatone-onset-listener",
      { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    source.connect(node);
    // Keeps the node processing; it outputs silence.
    node.connect(context.destination);
    const attacks = [];
    const onsets = [];
    unsubscribe = subscribeInputAttacks(attack => attacks.push(attack));
    const pairs = await new Promise(resolve => {
      const finish = () => { clearTimeout(limit); signal?.removeEventListener("abort", finish); resolve(matchEventOnsets(attacks, onsets, settings.matchWindowMs)); };
      const limit = setTimeout(finish, settings.maxMs);
      signal?.addEventListener("abort", finish, { once: true });
      if (signal?.aborted) finish();
      node.port.onmessage = ({ data }) => {
        if (data.type !== "onset") return;
        onsets.push(data);
        const matched = matchEventOnsets(attacks, onsets, settings.matchWindowMs).length;
        onProgress?.(matched);
        if (matched >= settings.maxNotes) finish();
      };
    });
    const inputLatency = stream.getAudioTracks()[0]?.getSettings?.().latency;
    const result = {
      at: new Date().toISOString(),
      notes: pairs.length,
      bySource: summarizeEventToSound(pairs),
      delaysMs: pairs.map(pair => ({ source: pair.source, delayMs: Math.round(pair.delayMs * 10) / 10 })),
      sampleRate: context.sampleRate,
      baseLatencyMs: Number.isFinite(context.baseLatency) ? context.baseLatency * 1000 : null,
      outputLatencyMs: Number.isFinite(context.outputLatency) ? context.outputLatency * 1000 : null,
      reportedInputLatencyMs: Number.isFinite(inputLatency) ? inputLatency * 1000 : null,
    };
    recordEventToSound(result);
    return result;
  } finally {
    unsubscribe();
    node?.port.postMessage({ stop: true });
    node?.disconnect();
    source?.disconnect();
    for (const track of stream.getTracks()) track.stop();
  }
}
