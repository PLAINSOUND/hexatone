/**
 * Microphone round-trip measurement for the audio diagnostics report. Plays
 * clicks through the shared AudioContext and detects them in microphone input
 * on the same timeline. Includes output buffering, the acoustic path and input
 * buffering, so it is a reference for before/after comparisons on one device
 * and route, not an absolute speaker latency.
 */
import processorUrl from "./acoustic-probe-processor.js?worker&url";
import { ensureSharedAudioContext } from "./shared-context.js";
import { recordAcousticProbe } from "./runtime-diagnostics.js";

const modules = new WeakMap();
export const ACOUSTIC_PROBE_DEFAULTS = Object.freeze({
  count: 8, intervalMs: 700, leadMs: 300, timeoutMs: 500, amplitude: 0.5,
});

export function summarizeAcousticClicks(clicks) {
  const delays = clicks.filter(click => !click.missed).map(click => click.delayMs).sort((a, b) => a - b);
  if (!delays.length) return null;
  return { median: delays[Math.floor(delays.length / 2)], min: delays[0], max: delays.at(-1) };
}

export async function measureAcousticRoundTrip(options = {}) {
  const settings = { ...ACOUSTIC_PROBE_DEFAULTS, ...options };
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone input is not available here (it needs HTTPS).");
  const context = ensureSharedAudioContext();
  if (context.state !== "running") await context.resume();
  // Raw input: processing would add its own delay and could remove the click.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  let source;
  let node;
  try {
    if (!modules.has(context)) modules.set(context, context.audioWorklet.addModule(processorUrl)
      .catch(error => { modules.delete(context); throw error; }));
    await modules.get(context);
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, "hexatone-acoustic-probe",
      { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    source.connect(node);
    node.connect(context.destination);
    const clicks = await new Promise((resolve) => {
      const received = [];
      const limit = setTimeout(() => resolve(received),
        settings.leadMs + settings.count * settings.intervalMs + settings.timeoutMs + 2000);
      node.port.onmessage = ({ data }) => {
        if (data.type === "click") received.push(data);
        if (data.type === "done") { clearTimeout(limit); resolve(received); }
      };
      node.port.postMessage({ start: settings });
    });
    const track = stream.getAudioTracks()[0];
    const inputLatency = track?.getSettings?.().latency;
    const result = {
      at: new Date().toISOString(),
      clicks: settings.count,
      detected: clicks.filter(click => !click.missed).length,
      roundTripMs: summarizeAcousticClicks(clicks),
      delaysMs: clicks.map(click => click.missed ? null : click.delayMs),
      sampleRate: context.sampleRate,
      baseLatencyMs: Number.isFinite(context.baseLatency) ? context.baseLatency * 1000 : null,
      outputLatencyMs: Number.isFinite(context.outputLatency) ? context.outputLatency * 1000 : null,
      reportedInputLatencyMs: Number.isFinite(inputLatency) ? inputLatency * 1000 : null,
      noise: clicks.map(click => click.noise),
    };
    recordAcousticProbe(result);
    return result;
  } finally {
    node?.port.postMessage({ stop: true });
    node?.disconnect();
    source?.disconnect();
    for (const track of stream.getTracks()) track.stop();
  }
}
