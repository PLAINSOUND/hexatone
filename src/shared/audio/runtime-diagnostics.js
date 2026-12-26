// Bounded, session-only telemetry. No note pitches, MIDI payloads or assets.
import { playbackClockDiagnostics } from "./report-environment.js";
import { audioContextId } from "./output-onset.js";
import { registeredAudioContexts } from "./audio-suspension.js";
import { getTouchInputMode } from "../keyboard/touch-input-mode.js";
const events = [];
const latency = [];
const idleMidiAttacks = [];
const MIDI_IDLE_MS = 5000;
const stages = [];
const measurementClocks = new WeakMap();
let currentStage = null;
let onsetMonitor;
export function setOutputOnsetMonitor(monitor) { onsetMonitor = monitor; }

// Render timing per AudioContext, from the output taps (measurement only).
const renderTiming = new Map(); // contextId -> { watch, seconds, stalls }
const acousticProbes = [];
const RENDER_SECONDS_KEPT = 300;
const RENDER_EVENTS_KEPT = 50;
const ACOUSTIC_PROBES_KEPT = 20;
const eventToSound = [];
// Played notes, for the microphone event-to-sound measurement. Each attack is
// { source, epochMs } with the input event's time on the wall clock.
const attackListeners = new Set();
export function subscribeInputAttacks(listener) {
  attackListeners.add(listener);
  return () => attackListeners.delete(listener);
}
export function notifyInputAttack(source, eventTimeStamp) {
  if (!attackListeners.size || !Number.isFinite(eventTimeStamp)) return;
  const epochMs = Date.now() - (performance.now() - eventTimeStamp);
  for (const listener of attackListeners) listener({ source, epochMs });
}
const keep = (list, value, limit) => {
  list.push(value);
  if (list.length > limit) list.shift();
};
export function recordRenderTiming(detail) {
  if (!latencyEnabled || detail?.contextId == null) return;
  const { type, contextId, ...rest } = detail;
  let entry = renderTiming.get(contextId);
  if (!entry) renderTiming.set(contextId, entry = { contextId, watch: null, seconds: [], stalls: [] });
  const row = { at: new Date().toISOString(), stageId: currentStage?.id ?? null, ...rest };
  if (type === "render-watch") entry.watch = row;
  else if (type === "render-timing") keep(entry.seconds, row, RENDER_SECONDS_KEPT);
  else if (type === "render-stall") {
    keep(entry.stalls, row, RENDER_EVENTS_KEPT);
    recordAudioRuntime("render-stall", { contextId, backends: rest.backends, excessMs: rest.excessMs });
  }
}
// SoundFont load traces: one per bank load, stage timings in milliseconds.
const soundfontLoads = [];
const SOUNDFONT_LOADS_KEPT = 20;
let awaitingFirstNote = null;
export function recordSoundfontLoad(trace) {
  if (!latencyEnabled) return;
  keep(soundfontLoads, { at: new Date().toISOString(), stageId: currentStage?.id ?? null, ...trace },
    SOUNDFONT_LOADS_KEPT);
  // The next timed FluidSynth attack fills firstNoteAfterLoadMs.
  if (trace.outcome === "loaded" && !trace.prepareOnly)
    awaitingFirstNote = { trace: soundfontLoads.at(-1), loadedAt: performance.now() };
}

// One record per engine start: total time and the time for each stage.
// Cheap and bounded, so recorded with or without latency measurement.
export function startEngineTiming(backend) {
  const startedAt = performance.now();
  const stages = {};
  let last = startedAt;
  return {
    mark(stage) {
      const now = performance.now();
      stages[stage] = Math.round(now - last);
      last = now;
    },
    done(detail = {}) {
      recordAudioRuntime("engine-ready", { backend, totalMs: Math.round(performance.now() - startedAt),
        stagesMs: { ...stages }, ...detail });
    },
  };
}

export function recordEventToSound(result) {
  keep(eventToSound, { stageId: currentStage?.id ?? null, ...result }, ACOUSTIC_PROBES_KEPT);
  recordAudioRuntime("event-to-sound", { notes: result.notes, bySource: result.bySource });
}
export function recordAcousticProbe(result) {
  keep(acousticProbes, { stageId: currentStage?.id ?? null, ...result }, ACOUSTIC_PROBES_KEPT);
  recordAudioRuntime("acoustic-round-trip", { roundTripMs: result.roundTripMs ?? null,
    detected: result.detected, clicks: result.clicks });
}
let fluidSynthLifecycleProvider = null;
export function registerFluidSynthLifecycleDiagnostics(provider) {
  fluidSynthLifecycleProvider = provider;
}
export function markAudioTestStage(label) {
  if (!latencyEnabled) return;
  currentStage = { id: stages.length ? stages.at(-1).id + 1 : 1,
    label, at: new Date().toISOString(), counts: {}, maxEventLoopDelayMs: 0 };
  stages.push(currentStage);
  if (stages.length > 6) stages.shift();
  recordAudioRuntime("audio-test-stage", currentStage);
  return currentStage.id;
}
const eventStages = new WeakMap();
const eventLoopGaps = [];
let latencyEnabled = false;
const latencyListeners = new Set();
export const getLatencyMeasurementEnabled = () => latencyEnabled;
export function subscribeLatencyMeasurement(listener) {
  latencyListeners.add(listener);
  return () => latencyListeners.delete(listener);
}
export function setLatencyMeasurementEnabled(enabled) {
  enabled = !!enabled;
  if (latencyEnabled === enabled) return;
  latencyEnabled = enabled;
  touch = null;
  latency.length = 0;
  idleMidiAttacks.length = 0;
  stages.length = 0;
  currentStage = null;
  eventLoopGaps.length = 0;
  renderTiming.clear();
  acousticProbes.length = 0;
  eventToSound.length = 0;
  soundfontLoads.length = 0;
  awaitingFirstNote = null;
  previousAttack = null;
  midiInput.clear();
  midiSecond = 0; midiSecondCount = 0; midiPeakPerSecond = 0;
  Object.assign(longTasks, { count: 0, maxMs: 0, totalMs: 0, supported: false });
  observeLongTasks(enabled);
  recordAudioRuntime("latency-measurement", { enabled });
  for (const listener of latencyListeners) listener();
}
export function captureInputTiming(event) {
  if (!latencyEnabled) return;
  if (!eventStages.has(event)) eventStages.set(event, { captureAt: performance.now() });
}
export function markInputHandler(event) {
  if (!latencyEnabled) return;
  const stages = eventStages.get(event) ?? {};
  stages.handlerAt ??= performance.now();
  eventStages.set(event, stages);
}
// MIDI input load while measuring: per message type, the synchronous handler
// time and the input age (event timestamp to handler start, which shows a
// backed-up main thread), plus the peak message rate and long tasks.
const MIDI_SAMPLES_KEPT = 2000;
const midiInput = new Map(); // kind -> { count, handlerMs: ring, ageMs: ring }
let midiSecond = 0, midiSecondCount = 0, midiPeakPerSecond = 0;
const longTasks = { count: 0, maxMs: 0, totalMs: 0, supported: false };
let longTaskObserver = null;
const ring = () => ({ values: [], next: 0 });
const ringPush = (target, value) => {
  if (target.values.length < MIDI_SAMPLES_KEPT) target.values.push(value);
  else target.values[target.next] = value;
  target.next = (target.next + 1) % MIDI_SAMPLES_KEPT;
};
function observeLongTasks(enabled) {
  longTaskObserver?.disconnect();
  longTaskObserver = null;
  if (!enabled || typeof PerformanceObserver !== "function" ||
      !PerformanceObserver.supportedEntryTypes?.includes?.("longtask")) return;
  longTasks.supported = true;
  longTaskObserver = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      longTasks.count++;
      longTasks.totalMs += entry.duration;
      longTasks.maxMs = Math.max(longTasks.maxMs, entry.duration);
    }
  });
  try { longTaskObserver.observe({ type: "longtask" }); } catch { longTaskObserver = null; }
}
export function measureMidiInput(kind, eventTimestamp, handler) {
  if (!latencyEnabled) return handler();
  const start = performance.now();
  try {
    return handler();
  } finally {
    const end = performance.now();
    let row = midiInput.get(kind);
    if (!row) midiInput.set(kind, row = { count: 0, handlerMs: ring(), ageMs: ring() });
    row.count++;
    ringPush(row.handlerMs, end - start);
    if (Number.isFinite(eventTimestamp) && eventTimestamp > 0)
      ringPush(row.ageMs, Math.max(0, start - eventTimestamp));
    const second = Math.floor(end / 1000);
    if (second !== midiSecond) { midiSecond = second; midiSecondCount = 0; }
    midiPeakPerSecond = Math.max(midiPeakPerSecond, ++midiSecondCount);
    if (currentStage) currentStage.counts.midiMessages = (currentStage.counts.midiMessages ?? 0) + 1;
  }
}
function midiInputReport() {
  const stats = values => {
    if (!values.length) return null;
    const sorted = [...values].sort((x, y) => x - y);
    const at = q => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)];
    const round = v => Math.round(v * 1000) / 1000;
    return { count: sorted.length, median: round(at(0.5)), p99: round(at(0.99)), max: round(sorted.at(-1)) };
  };
  return {
    peakMessagesPerSecond: midiPeakPerSecond,
    byType: Object.fromEntries([...midiInput].map(([kind, row]) => [kind, {
      count: row.count, handlerMs: stats(row.handlerMs.values), inputAgeMs: stats(row.ageMs.values),
    }])),
    longTasks: { ...longTasks, totalMs: Math.round(longTasks.totalMs) },
  };
}
export function countAudioTestEvent(kind) {
  if (!currentStage) return;
  const counts = currentStage.counts;
  counts[kind] = (counts[kind] ?? 0) + 1;
}
export function recordEventLoopGap(expectedAt, observedAt) {
  if (!latencyEnabled) return;
  const delayMs = Math.max(0, observedAt - expectedAt);
  if (currentStage) currentStage.maxEventLoopDelayMs = Math.max(currentStage.maxEventLoopDelayMs, delayMs);
  eventLoopGaps.push({ expectedAtMs: expectedAt, observedAtMs: observedAt, delayMs });
  if (eventLoopGaps.length > 120) eventLoopGaps.shift();
}
let touch = null;
let nextTouch = 0;
let nextMeasurement = 0;
let previousAttack = null; // { touchId, at } of the last timed attack
export function recordAudioRuntime(name, detail = {}) {
  events.push({ at: new Date().toISOString(), name, ...detail });
  if (events.length > 120) events.shift();
}
export async function traceAudioImport(backend, url, load) {
  const started = performance.now();
  const pending = { backend, url: String(url), started };
  imports.add(pending);
  recordAudioRuntime("module-import-start", { backend, url: pending.url });
  try {
    const result = await load();
    recordAudioRuntime("module-import-ready", { backend, url: pending.url,
      durationMs: performance.now() - started });
    return result;
  } catch (error) {
    recordAudioRuntime("module-import-failed", { backend, url: pending.url,
      durationMs: performance.now() - started, error: String(error.message ?? error),
      online: navigator.onLine, recentResources: performance.getEntriesByType?.("resource")
        .slice(-12).map(entry => ({ url: entry.name, initiatorType: entry.initiatorType,
          durationMs: entry.duration, transferSize: entry.transferSize,
          responseStatus: entry.responseStatus ?? null })) ?? [] });
    throw error;
  } finally { imports.delete(pending); }
}
const imports = new Set();
export function beginTouchTiming(event) {
  if (!latencyEnabled) return;
  // Only synchronous attacks caused by this browser input are attributed.
  // Async preparation/sequence playback must not borrow a recent touch.
  const now = performance.now();
  const stages = eventStages.get(event);
  const handlerAt = stages?.handlerAt ?? now;
  const token = { id: ++nextTouch, at: handlerAt, seen: new Set(),
    eventToCaptureMs: stages?.captureAt != null && Number.isFinite(event.timeStamp) && event.timeStamp <= stages.captureAt
      ? stages.captureAt - event.timeStamp : null,
    captureToHandlerMs: stages?.captureAt != null ? handlerAt - stages.captureAt : null,
    handlerPreparationMs: now - handlerAt,
    recentEventLoopDelayMs: Math.max(0, ...eventLoopGaps.filter(gap =>
      gap.observedAtMs <= now && gap.observedAtMs >= now - 1000).map(gap => gap.delayMs)),
    eventType: event.type ?? null, pointerType: event.pointerType ?? null,
    inputSource: event.type === "keydown" ? "keyboard"
      : event.type?.startsWith("mouse") ? "mouse" : event.pointerType ?? "touch",
    inputAgeMs: Number.isFinite(event.timeStamp) && event.timeStamp <= handlerAt
      ? Math.max(0, handlerAt - event.timeStamp) : null };
  touch = token;
  queueMicrotask(() => { if (touch === token) touch = null; });
}
export function withTouchTiming(event, action) {
  if (!latencyEnabled) return action();
  const previous = touch;
  beginTouchTiming(event);
  try { return action(); }
  finally { touch = previous; }
}
// Keep the first MIDI attack and each return after a gap, even if an engine
// declines the note before reaching its output probe.
export function withMidiAttackTiming(timestamp, action) {
  notifyInputAttack("midi", timestamp);
  if (!latencyEnabled) return action();
  const previous = touch;
  beginTouchTiming({ type: "noteon", timeStamp: timestamp });
  touch.inputSource = "midi";
  touch.msSincePreviousAttack = previousAttack ? touch.at - previousAttack.at : null;
  previousAttack = { touchId: touch.id, at: touch.at };
  if (touch.msSincePreviousAttack === null || touch.msSincePreviousAttack >= MIDI_IDLE_MS) {
    touch.idleRecord = { at: new Date().toISOString(), touchId: touch.id,
      msSincePreviousAttack: touch.msSincePreviousAttack, inputAgeMs: touch.inputAgeMs,
      contexts: registeredAudioContexts().map(context => ({
        contextId: audioContextId(context), state: context.state, currentTime: context.currentTime,
      })), outputs: [] };
    keep(idleMidiAttacks, touch.idleRecord, 20);
  }
  try { return action(); }
  finally { touch = previous; }
}
export function recordTouchAudio(backend, context, scheduledDelayMs = 0) {
  if (!latencyEnabled || !touch || touch.seen.has(backend)) return;
  touch.seen.add(backend);
  if (touch.seen.size === 1 && touch.inputSource !== "midi") notifyInputAttack(touch.inputSource, touch.at - (touch.inputAgeMs ?? 0));
  const submittedAt = performance.now();
  // Time since the previous attack from a different input event.
  if (touch.msSincePreviousAttack === undefined) {
    touch.msSincePreviousAttack = previousAttack ? touch.at - previousAttack.at : null;
    previousAttack = { touchId: touch.id, at: touch.at };
  }
  if (backend === "fluidsynth" && awaitingFirstNote) {
    awaitingFirstNote.trace.firstNoteAfterLoadMs = Math.round(touch.at - awaitingFirstNote.loadedAt);
    awaitingFirstNote = null;
  }
  const dispatchMs = submittedAt - touch.at;
  const baseLatencyMs = Number.isFinite(context?.baseLatency) ? context.baseLatency * 1000 : null;
  const outputLatencyMs = Number.isFinite(context?.outputLatency) ? context.outputLatency * 1000 : null;
  const playbackClock = playbackClockDiagnostics(context);
  const measurement = { id: ++nextMeasurement, touchId: touch.id, stageId: currentStage?.id ?? null, backend, at: new Date().toISOString(),
    eventType: touch.eventType, pointerType: touch.pointerType, inputSource: touch.inputSource,
    eventToCaptureMs: touch.eventToCaptureMs, captureToHandlerMs: touch.captureToHandlerMs,
    handlerPreparationMs: touch.handlerPreparationMs, recentEventLoopDelayMs: touch.recentEventLoopDelayMs,
    inputAgeMs: touch.inputAgeMs, dispatchMs, scheduledDelayMs: Math.max(0, scheduledDelayMs),
    dispatchOrder: touch.seen.size, msSincePreviousAttack: touch.msSincePreviousAttack,
    touchInputMode: getTouchInputMode(), contextId: context ? audioContextId(context) : null,
    sampleRate: context?.sampleRate ?? null, liveContexts: registeredAudioContexts().length,
    contextState: context?.state ?? null, baseLatencyMs, outputLatencyMs,
    playbackClock,
    reportedRenderAheadMs: playbackClock.renderAheadMs ?? null,
    playbackTimestampAgeMs: playbackClock.timestampAgeMs ?? null,
    estimatedOutputMs: context?.state === "running" && outputLatencyMs != null
      ? dispatchMs + Math.max(0, scheduledDelayMs) + (baseLatencyMs ?? 0) + outputLatencyMs : null };
  measurement.outputProbeStatus = onsetMonitor?.arm(backend, context, measurement.id, measurement.scheduledDelayMs) ?? "unavailable";
  latency.push(measurement);
  touch.idleRecord?.outputs.push(measurement);
  measurementClocks.set(measurement, { handlerAt: touch.at,
    handlerEpochMs: Date.now() - dispatchMs });
  // Preserve up to 180 rows per stage for a five-pass comparison, bounded
  // independently of how many stage markers the user adds.
  const sameStage = latency.filter(row => row.stageId === measurement.stageId);
  if (sameStage.length > 180) latency.splice(latency.indexOf(sameStage[0]), 1);
  if (latency.length > 900) latency.shift();
  return measurement.id;
}
// Time a canvas draw made for the current input event and attach it to
// that event's rows. Without measurement or a timed event, just draws.
export function timeTouchDraw(draw) {
  if (!latencyEnabled || !touch) return draw();
  const started = performance.now();
  try { return draw(); }
  finally {
    const drawMs = performance.now() - started;
    for (const row of latency) if (row.touchId === touch.id) row.drawMs = drawMs;
  }
}
export function recordTouchRender(id, detail) {
  if (!latencyEnabled) return;
  const measurement = latency.find(entry => entry.id === id) ??
    idleMidiAttacks.map(attack => attack.outputs.find(entry => entry.id === id)).find(Boolean);
  if (!measurement) return;
  Object.assign(measurement, detail);
  if (Number.isFinite(detail.outputAttackLevelAudioTime) && Number.isFinite(measurement.outputFirstSignalAudioTime))
    measurement.outputAttackRiseMs = 1000 * (detail.outputAttackLevelAudioTime - measurement.outputFirstSignalAudioTime);
  const clock = measurementClocks.get(measurement);
  if (!clock) return;
  // Confirmation arrival includes the message trip back to the main thread.
  if (!detail.outputProbeStatus) measurement.inputToRenderConfirmationMs ??= measurement.inputAgeMs == null ? null
    : measurement.inputAgeMs + performance.now() - clock.handlerAt;
  for (const [timestamp, field] of [[detail.renderedAtEpochMs, "inputToRenderMs"],
    [detail.outputFirstSignalEpochMs, "inputToOutputFirstSignalMs"],
    [detail.outputAttackLevelEpochMs, "inputToOutputAttackLevelMs"],
    [detail.firstSignalAtEpochMs, "inputToFirstSignalRenderMs"]]) {
    if (!Number.isFinite(timestamp)) continue;
    const elapsed = timestamp - clock.handlerEpochMs;
    // Wall-clock timestamps bridge main/worklet clocks. Reject obvious clock
    // jumps instead of presenting them as latency; precision is milliseconds.
    if (elapsed < -2 || elapsed > 60000) { measurement.renderClockInvalid = true; continue; }
    measurement[field] = measurement.inputAgeMs == null ? null : measurement.inputAgeMs + Math.max(0, elapsed);
    if (field === "inputToRenderMs") {
      measurement.handlerToRenderMs = Math.max(0, elapsed);
      measurement.renderReplyDelayMs = Math.max(0, Date.now() - timestamp);
    }
  }
}
export function audioRuntimeReport() {
  const summarize = rows => Object.fromEntries([
    "inputAgeMs", "dispatchMs", "drawMs", "msSincePreviousAttack", "outputPrecedingSilenceMs",
    "baseLatencyMs", "outputLatencyMs",
    "renderQueueLateMs", "nodeStartAcknowledgementMs",
    "inputToRenderMs", "handlerToRenderMs", "renderReplyDelayMs",
    "inputToOutputFirstSignalMs", "inputToOutputAttackLevelMs", "outputAttackRiseMs", "inputToFirstSignalRenderMs", "inputToRenderConfirmationMs",
    "reportedRenderAheadMs", "playbackTimestampAgeMs",
  ].map(key => {
    const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
    return [key, values.length ? { count: values.length,
      median: values[Math.floor(values.length / 2)],
      p95: values[Math.ceil(values.length * 0.95) - 1], max: values.at(-1) } : null];
  }));
  return { latencyMeasurementEnabled: latencyEnabled,
    fluidSynthLifecycle: fluidSynthLifecycleProvider?.() ?? null,
    testStages: stages.map(stage => ({ ...stage, counts: { ...stage.counts }, backends: Object.fromEntries(
      [...new Set(latency.filter(row => row.stageId === stage.id).map(row => row.backend))]
        .map(backend => [backend, summarize(latency.filter(row => row.stageId === stage.id && row.backend === backend))])) })),
    events: [...events], pendingImports: [...imports].map(({ backend, url, started }) =>
    ({ backend, url, elapsedMs: performance.now() - started })), touchLatency: [...latency],
    eventLoopGaps: [...eventLoopGaps],
    renderTiming: [...renderTiming.values()].map(entry => ({ ...entry,
      seconds: [...entry.seconds], stalls: [...entry.stalls] })),
    acousticProbes: acousticProbes.map(probe => ({ ...probe })),
    eventToSound: eventToSound.map(probe => ({ ...probe })),
    soundfontLoads: soundfontLoads.map(trace => ({ ...trace })),
    midiInput: midiInputReport(),
    idleMidiAttacks: [...idleMidiAttacks],
    midiInputMeaning: "Incoming MIDI while measurement is on. byType counts messages per type (noteOn, noteOff, polyPressure, cc, channelPressure, pitchBend, sysex). handlerMs is the synchronous time in Hexatone's handler, including dispatch to every engine; it excludes the MIDI library's own parsing and awaited work. inputAgeMs is the time from the message's timestamp to the start of its handler: a rising value means messages queue behind other main-thread work. Statistics cover the latest 2000 messages per type. peakMessagesPerSecond is the highest count in one wall-clock second. longTasks counts main-thread tasks over 50 ms where the browser reports them (supported: false in Safari and Firefox).",
    soundfontLoadMeaning: "One row per SoundFont load while measurement is on. stagesMs: cacheCheck (resident-bank query), gapWait (waiting for a pause in playing), read (database or network read into memory, including databaseOpenMs), transfer (posting the bytes to the worklet until it acknowledged or loaded), stagedWait (staged bank waiting for silence), suspendedCommit (all audio suspended while the worklet loaded). worklet holds the worklet's own virtualFile, nativeLoad, and presetSetup times. memoryBefore/memoryAfter are WASM heap sizes. firstNoteAfterLoadMs is the time to the next timed FluidSynth attack. outcome is loaded, cached, cancelled, or failed.",
    renderTimingMeaning: "One output tap per AudioContext compares wall-clock and audio time each render quantum. maxCallbackGapMs approximates the device buffer period and maxBurstQuanta the quanta rendered per buffer; a change in either after a stall suggests the output buffer changed. A render-stall is recorded when wall-clock time minus audio time rises at least 75 ms above its recent minimum: the render thread fell behind real time. skippedFrames counts audio frames the tap never saw. acousticProbes are microphone round trips from click output to detected input, including output, input, and acoustic delay; compare them before and after an event on the same device and route. eventToSound pairs each played note (touch, mouse, keyboard, or midi) with the next sustained onset the microphone heard; delays run from the input event's timestamp to the processing of that onset, so they include microphone input buffering and the speaker-to-microphone distance.",
  latencyMeaning: "Across engines, inputToOutputFirstSignalMs and inputToOutputAttackLevelMs measure time to rendering the first sample crossing 0.00001 and 0.01 full scale respectively at the individual engine output before master gain. These need 20 ms of preceding silence and exclude device buffering. outputProbeStatus explains unavailable or incomplete measurements. inputAgeMs is event timestamp to the browser note handler (mouse, keyboard, touch, or MIDI). eventToCaptureMs ends at window capture; captureToHandlerMs measures propagation to the canvas handler. handlerPreparationMs is included in dispatchMs (handler entry to backend submission). recentEventLoopDelayMs is the largest 25ms timer delay observed in the preceding second, contextual evidence only, not an additive latency. Pre-capture delay cannot distinguish OS/browser input processing from main-thread waiting. inputToRenderMs measures event to FluidSynth rendered attack block using millisecond wall clocks; handlerToRenderMs excludes input age, and renderReplyDelayMs measures the return-message delay. inputToFirstSignalRenderMs observes the first non-silent mixed-output block after an attack from silence; it includes the sound envelope but excludes browser/device output buffering. These wall-clock measurements are approximate and clock jumps invalidate them. inputToRenderConfirmationMs includes the return-message trip and main-thread waiting. estimatedOutputMs adds scheduling and browser latency estimates; it excludes envelopes, engine queues, and speaker measurement. Missing output latency is unknown, not zero. Async attacks are not attributed. Per-row context: dispatchOrder is the engine's position when one input event starts several engines (each later engine's dispatchMs includes the earlier ones); drawMs is the pressed-key canvas draw after the attacks; msSincePreviousAttack is the time from the previous timed input event; outputPrecedingSilenceMs is the silence at this engine's output before the onset; touchInputMode, contextId, sampleRate, and liveContexts describe the set-up. engine-ready events give per-engine start times by stage." };
}
