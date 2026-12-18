import { errorLog } from "../../debug/logging.js";

// Synchronous chord transactions share clocks and flush recovery state before returning.
let current = null;
let attackOrder = 0;
// A transaction is a simultaneous chord; independent attacks get newer groups.
export function outputAttackGroup() {
  if (!current) return ++attackOrder;
  current.attackGroup ??= ++attackOrder;
  return current.attackGroup;
}
export function getOutputTransaction() {
  return current;
}
export function withOutputTransaction(callback) {
  if (current) return callback();
  const transaction = {
    data: new Map(),
    finalizers: new Map(),
    audioTimes: new Map(),
    timestamp: globalThis.performance?.now?.(),
  };
  current = transaction;
  try {
    return callback();
  } finally {
    current = null;
    // Each output flushes its chord even if another output's port fails.
    for (const flush of transaction.finalizers.values()) {
      try { flush(); }
      catch (error) { errorLog("Hexatone output failed; other outputs continue", error); }
    }
  }
}
export function outputAudioTime(context) {
  if (!current) return context.currentTime;
  if (!current.audioTimes.has(context)) current.audioTimes.set(context, context.currentTime);
  return current.audioTimes.get(context);
}
export function outputTimestamp() {
  return current?.timestamp;
}

// Pair the audio and performance clocks at the same instant, once per output
// clock per chord. Convert equal deadlines to the same integer sample frame.
export function scheduledOutputTime(context, timestamp, clock = context) {
  if (!Number.isFinite(timestamp)) return clock === context ? context.currentTime : clock.now();
  const anchor = clockAnchor(context, clock);
  const time = anchor.time + Math.max(0, timestamp - anchor.now) / 1000;
  return context.sampleRate > 0 ? Math.round(time * context.sampleRate) / context.sampleRate : time;
}

function clockAnchor(context, clock) {
  let anchor = current?.data.get(clock);
  if (!anchor) {
    anchor = { time: clock === context ? context.currentTime : clock.now(), now: performance.now() };
    current?.data.set(clock, anchor);
  }
  return anchor;
}

// FluidSynth applies queued MIDI at the start of a Web Audio render quantum.
// Give sample-scheduled voices and the OSC clock that same musical deadline.
export function cueCommitDeadline(context, leadMs) {
  const deadline = performance.now() + leadMs;
  if (!context?.sampleRate || context.state !== "running") return deadline;
  const anchor = clockAnchor(context, context);
  const targetFrame = (anchor.time + (deadline - anchor.now) / 1000) * context.sampleRate;
  const quantum = context.renderQuantumSize || 128;
  const blockTime = Math.ceil(targetFrame / quantum) * quantum / context.sampleRate;
  return anchor.now + (blockTime - anchor.time) * 1000;
}
