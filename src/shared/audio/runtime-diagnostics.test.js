import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { audioRuntimeReport, beginTouchTiming, recordTouchAudio, recordTouchRender,
  traceAudioImport, withMidiAttackTiming, withTouchTiming, captureInputTiming, markInputHandler,
  countAudioTestEvent, recordEventLoopGap, setLatencyMeasurementEnabled, recordAudioRuntime, markAudioTestStage } from "./runtime-diagnostics.js";

beforeEach(() => setLatencyMeasurementEnabled(true));
afterEach(() => setLatencyMeasurementEnabled(false));

it("does no timing work when disabled and still executes the attack", () => {
  setLatencyMeasurementEnabled(false);
  const clock = vi.spyOn(performance, "now");
  const action = vi.fn(() => 42);
  try {
    captureInputTiming({});
    markInputHandler({});
    beginTouchTiming({});
    recordEventLoopGap(0, 10);
    expect(withTouchTiming({}, action)).toBe(42);
    expect(recordTouchAudio("samples", {})).toBeUndefined();
    recordTouchRender(1, {});
    expect(clock).not.toHaveBeenCalled();
    expect(audioRuntimeReport().touchLatency).toEqual([]);
    expect(audioRuntimeReport().eventLoopGaps).toEqual([]);
  } finally { clock.mockRestore(); }
});

it("bounds engine events and timer history", () => {
  for (let i = 0; i < 200; i++) {
    recordAudioRuntime("test");
    recordEventLoopGap(i, i + 10);
  }
  expect(audioRuntimeReport().events).toHaveLength(120);
  expect(audioRuntimeReport().eventLoopGaps).toHaveLength(120);
});

it("separates pre-capture, propagation, preparation and submission timing", () => {
  const clock = vi.spyOn(performance, "now");
  try {
    const event = { type: "touchstart", timeStamp: 1000 };
    clock.mockReturnValue(1030);
    captureInputTiming(event);
    clock.mockReturnValue(1032);
    markInputHandler(event);
    recordEventLoopGap(1010, 1020);
    clock.mockReturnValue(1035);
    withTouchTiming(event, () => {
      clock.mockReturnValue(1036);
      recordTouchAudio("samples", { state: "running" });
    });
    expect(audioRuntimeReport().touchLatency.at(-1)).toMatchObject({
      inputAgeMs: 32, eventToCaptureMs: 30, captureToHandlerMs: 2,
      handlerPreparationMs: 3, dispatchMs: 4, recentEventLoopDelayMs: 10,
    });
    expect(recordTouchAudio("fluidsynth", {})).toBeUndefined();
  } finally { clock.mockRestore(); }
});

it("times the actual Touch Events handler and closes its scope synchronously", async () => {
  await Promise.resolve();
  const context = { state: "running" };
  let id;
  withTouchTiming({ type: "touchstart", timeStamp: performance.now() }, () => {
    id = recordTouchAudio("samples", context);
  });
  expect(id).toEqual(expect.any(Number));
  expect(recordTouchAudio("fluidsynth", context)).toBeUndefined();
});

it("separates input-to-render time from the return-message delay and samples playback buffering", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  const wall = vi.spyOn(Date, "now").mockReturnValue(100000);
  try {
    const event = { type: "mousedown", timeStamp: 990 };
    markInputHandler(event);
    clock.mockReturnValue(1005);
    wall.mockReturnValue(100005);
    const context = { state: "running", currentTime: 2, baseLatency: 0.003, outputLatency: 0.02,
      getOutputTimestamp: () => ({ contextTime: 1.98, performanceTime: 1000 }) };
    let id;
    withTouchTiming(event, () => { id = recordTouchAudio("fluidsynth", context); });
    clock.mockReturnValue(1050);
    wall.mockReturnValue(100050);
    recordTouchRender(id, { renderedAtEpochMs: 100020 });
    recordTouchRender(id, { firstSignalAtEpochMs: 100025 });
    expect(audioRuntimeReport().touchLatency[0]).toMatchObject({ inputAgeMs: 10,
      dispatchMs: 5, handlerToRenderMs: 20, inputToRenderMs: 30,
      renderReplyDelayMs: 30, inputToFirstSignalRenderMs: 35,
      inputToRenderConfirmationMs: 60, reportedRenderAheadMs: expect.closeTo(15),
      playbackClock: { playbackTimestampMatchesRenderClock: false } });
  } finally { clock.mockRestore(); wall.mockRestore(); }
});

it("rejects implausible wall-clock jumps in render timing", () => {
  beginTouchTiming({ timeStamp: performance.now() });
  const id = recordTouchAudio("fluidsynth", {});
  recordTouchRender(id, { renderedAtEpochMs: Date.now() - 120000 });
  expect(audioRuntimeReport().touchLatency[0].renderClockInvalid).toBe(true);
  expect(audioRuntimeReport().touchLatency[0].inputToRenderMs).toBeUndefined();
});

it("records all three backends once per touch and excludes unrelated async attacks", async () => {
  beginTouchTiming({ timeStamp: performance.now() });
  const context = { state: "running", baseLatency: 0.003, outputLatency: 0.02 };
  const ids = ["samples", "fluidsynth", "supersonic"].map(name => recordTouchAudio(name, context, 2));
  expect(ids.every(Number.isFinite)).toBe(true);
  expect(recordTouchAudio("samples", context)).toBeUndefined();
  recordTouchRender(ids[1], { renderQueueLateMs: 1 });
  const rows = audioRuntimeReport().touchLatency.slice(-3);
  expect(rows.map(row => row.backend)).toEqual(["samples", "fluidsynth", "supersonic"]);
  expect(rows[0].estimatedOutputMs).toBeGreaterThanOrEqual(25);
  expect(rows[1].renderQueueLateMs).toBe(1);
  await Promise.resolve();
  expect(recordTouchAudio("samples", context)).toBeUndefined();
});

it("does not claim audible output when latency is unknown or context is interrupted", () => {
  beginTouchTiming({});
  recordTouchAudio("samples", { state: "running", baseLatency: 0.003 });
  recordTouchAudio("supersonic", { state: "interrupted", outputLatency: 0.02 });
  expect(audioRuntimeReport().touchLatency.slice(-2).map(row => row.estimatedOutputMs)).toEqual([null, null]);
});

it("reports pending imports, their URL and failed stage without swallowing errors", async () => {
  let reject;
  const load = traceAudioImport("test-backend", "/engine.js", () => new Promise((_, fail) => { reject = fail; }));
  expect(audioRuntimeReport().pendingImports[0]).toMatchObject({ backend: "test-backend", url: "/engine.js" });
  reject(new Error("Import failed"));
  await expect(load).rejects.toThrow("Import failed");
  expect(audioRuntimeReport().pendingImports).toEqual([]);
  expect(audioRuntimeReport().events.at(-1)).toMatchObject({ name: "module-import-failed", url: "/engine.js" });
});

it("bounds touch history", () => {
  for (let i = 0; i < 200; i++) { beginTouchTiming({}); recordTouchAudio("samples", {}); }
  expect(audioRuntimeReport().touchLatency).toHaveLength(180);
});

it("preserves five bounded passes and summarizes late acknowledgements by stage", () => {
  for (const label of ["Baseline", "FluidSynth loaded", "Contexts resumed", "FluidSynth worklet restarted", "Contexts recreated"]) {
    markAudioTestStage(label);
    for (let i = 0; i < 200; i++) {
      beginTouchTiming({});
      const id = recordTouchAudio("supersonic", {});
      recordTouchRender(id, { nodeStartAcknowledgementMs: label === "Baseline" ? 4 : 10 });
    }
  }
  const report = audioRuntimeReport();
  expect(report.touchLatency).toHaveLength(900);
  expect(report.testStages.map(stage => stage.backends.supersonic.nodeStartAcknowledgementMs.median)).toEqual([4, 10, 10, 10, 10]);
  setLatencyMeasurementEnabled(false);
  expect(audioRuntimeReport().testStages).toEqual([]);
});


it("keeps expressive event counts and timer delays separate by test pass", () => {
  setLatencyMeasurementEnabled(true);
  try {
    markAudioTestStage("Steady playing");
    recordEventLoopGap(25, 27);
    markAudioTestStage("Expressive glides");
    countAudioTestEvent("midiPitchBendMessages");
    countAudioTestEvent("midiPitchBendMessages");
    countAudioTestEvent("midiPressureMessages");
    recordEventLoopGap(50, 63);
    recordEventLoopGap(75, 79);
    expect(audioRuntimeReport().testStages).toMatchObject([
      { label: "Steady playing", counts: {}, maxEventLoopDelayMs: 2 },
      { label: "Expressive glides", counts: { midiPitchBendMessages: 2, midiPressureMessages: 1 },
        maxEventLoopDelayMs: 13 },
    ]);
  } finally {
    setLatencyMeasurementEnabled(false);
  }
});

it("tags each row with input mode, context, engine order and time since the previous attack", async () => {
  const { recordSoundfontLoad, timeTouchDraw } = await import("./runtime-diagnostics.js");
  const { registerAudioContextProvider } = await import("./audio-suspension.js");
  const shared = { state: "running", sampleRate: 48000 };
  const supersonic = { state: "running", sampleRate: 48000 };
  const unregister = registerAudioContextProvider(() => [shared, supersonic]);
  const clock = vi.spyOn(performance, "now");
  try {
    clock.mockReturnValue(1000);
    withTouchTiming({ type: "pointerdown", timeStamp: 1000 }, () => {
      recordTouchAudio("samples", shared);
      recordTouchAudio("supersonic", supersonic);
      timeTouchDraw(() => clock.mockReturnValue(1003));
    });
    recordSoundfontLoad({ bank: "Organ", outcome: "loaded", prepareOnly: false, stagesMs: { read: 5 } });
    clock.mockReturnValue(1250);
    withTouchTiming({ type: "pointerdown", timeStamp: 1250 }, () => recordTouchAudio("fluidsynth", shared));
    const [first, second, third] = audioRuntimeReport().touchLatency.slice(-3);
    expect(first).toMatchObject({ dispatchOrder: 1, touchInputMode: "auto", sampleRate: 48000,
      liveContexts: 2, msSincePreviousAttack: null, drawMs: 3 });
    expect(second).toMatchObject({ dispatchOrder: 2, drawMs: 3 });
    expect(first.contextId).not.toBe(second.contextId);
    expect(third).toMatchObject({ dispatchOrder: 1, msSincePreviousAttack: 250 });
    expect(audioRuntimeReport().soundfontLoads.at(-1)).toMatchObject({ bank: "Organ", firstNoteAfterLoadMs: 247 });
  } finally {
    clock.mockRestore();
    unregister();
  }
});

it("records SoundFont load traces only while measuring, and engine starts always", async () => {
  const { recordSoundfontLoad, startEngineTiming } = await import("./runtime-diagnostics.js");
  setLatencyMeasurementEnabled(false);
  recordSoundfontLoad({ bank: "Ignored", outcome: "loaded" });
  const timing = startEngineTiming("dsf");
  timing.mark("module");
  timing.done({ contextState: "running" });
  expect(audioRuntimeReport().soundfontLoads).toEqual([]);
  expect(audioRuntimeReport().events.at(-1)).toMatchObject({ name: "engine-ready", backend: "dsf",
    stagesMs: { module: expect.any(Number) }, contextState: "running" });
});

it("measures MIDI input handlers only while measurement is on", async () => {
  const { measureMidiInput } = await import("./runtime-diagnostics.js");
  expect(measureMidiInput("pitchBend", performance.now() - 3, () => 7)).toBe(7);
  measureMidiInput("pitchBend", performance.now(), () => {});
  measureMidiInput("noteOn", undefined, () => {});
  const report = audioRuntimeReport().midiInput;
  expect(report.byType.pitchBend.count).toBe(2);
  expect(report.byType.pitchBend.inputAgeMs.count).toBe(2);
  expect(report.byType.pitchBend.inputAgeMs.max).toBeGreaterThanOrEqual(3);
  expect(report.byType.noteOn.inputAgeMs).toBeNull();
  expect(report.peakMessagesPerSecond).toBeGreaterThanOrEqual(1);
  setLatencyMeasurementEnabled(false);
  measureMidiInput("cc", 0, () => {});
  expect(audioRuntimeReport().midiInput.byType).toEqual({});
});

it("keeps all four outputs of the first post-idle MIDI note after ordinary history rolls over", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  const shared = { state: "running" }, sonic = { state: "running" };
  try {
    withMidiAttackTiming(100, () => recordTouchAudio("dsf", shared));
    clock.mockReturnValue(10100);
    let id;
    withMidiAttackTiming(10098, () => {
      for (const backend of ["dsf", "samples", "fluidsynth", "supersonic"])
        id = recordTouchAudio(backend, backend === "supersonic" ? sonic : shared);
    });
    for (let i = 0; i < 185; i++)
      withMidiAttackTiming(10100, () => recordTouchAudio("dsf", shared));
    recordTouchRender(id, { outputProbeStatus: "measured", inputToOutputFirstSignalMs: 16 });
    const report = audioRuntimeReport();
    expect(report.idleMidiAttacks).toHaveLength(2);
    const attack = report.idleMidiAttacks[1];
    expect(attack).toMatchObject({ msSincePreviousAttack: 10000, inputAgeMs: 2 });
    expect(attack.outputs.map(row => row.backend)).toEqual(["dsf", "samples", "fluidsynth", "supersonic"]);
    expect(attack.outputs.every(row => row.touchId === attack.touchId && row.inputSource === "midi")).toBe(true);
    expect(attack.outputs[3]).toMatchObject({ outputProbeStatus: "measured", inputToOutputFirstSignalMs: 16 });
    expect(new Set(attack.outputs.map(row => row.contextId)).size).toBe(2);
    expect(report.touchLatency.some(row => row.id === id)).toBe(false);
  } finally { clock.mockRestore(); }
});
