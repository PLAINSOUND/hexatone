import { afterEach, expect, it, vi } from "vitest";
import { createOutputOnsetMonitor } from "./output-onset.js";
import { audioRuntimeReport, markAudioTestStage, recordTouchAudio, recordTouchRender,
  setLatencyMeasurementEnabled, setOutputOnsetMonitor, withTouchTiming } from "./runtime-diagnostics.js";

afterEach(() => {
  setOutputOnsetMonitor(null);
  setLatencyMeasurementEnabled(false);
  vi.unstubAllGlobals();
});

it("attributes both thresholds to each engine independently across shared and separate contexts", async () => {
  vi.stubGlobal("AudioWorkletNode", class {
    port = { postMessage: vi.fn(), close: vi.fn() };
    connect = vi.fn();
    disconnect = vi.fn();
  });
  const context = () => ({ currentTime: 1, sampleRate: 48000, state: "running",
    destination: {}, audioWorklet: { addModule: vi.fn(async () => {}) } });
  const shared = context();
  const sonic = context();
  const engines = ["dsf", "samples", "fluidsynth", "supersonic"].map(backend => {
    const source = { context: backend === "supersonic" ? sonic : shared, connect: vi.fn(), disconnect: vi.fn() };
    return { audioBackend: backend, getDiagnosticOutput: () => source };
  });
  const monitor = createOutputOnsetMonitor(() => ({ childSynths: () => engines }), recordTouchRender);
  setLatencyMeasurementEnabled(true);
  setOutputOnsetMonitor(monitor);
  markAudioTestStage("Baseline");
  monitor.refresh();
  await vi.waitFor(() => expect(engines[3].getDiagnosticOutput().connect).toHaveBeenCalledOnce());
  withTouchTiming({ type: "mousedown", timeStamp: performance.now() }, () => {
    for (const engine of engines) {
      const source = engine.getDiagnosticOutput();
      const id = recordTouchAudio(engine.audioBackend, source.context);
      const node = source.connect.mock.calls[0][0];
      expect(node.port.postMessage).toHaveBeenCalledWith({ id, frame: 48000 });
      node.port.onmessage({ data: { id, outputFirstSignalEpochMs: Date.now(), outputFirstSignalAudioTime: 1 } });
      node.port.onmessage({ data: { id, outputAttackLevelEpochMs: Date.now(),
        outputAttackLevelAudioTime: 1.01, outputProbeStatus: "measured" } });
    }
  });
  const report = audioRuntimeReport();
  expect(report.touchLatency).toHaveLength(4);
  for (const engine of engines) {
    const summary = report.testStages[0].backends[engine.audioBackend];
    expect(summary.inputToOutputFirstSignalMs.count).toBe(1);
    expect(summary.inputToOutputAttackLevelMs.count).toBe(1);
    expect(summary.outputAttackRiseMs.median).toBeCloseTo(10);
  }
  expect(shared.audioWorklet.addModule).toHaveBeenCalledOnce();
  expect(sonic.audioWorklet.addModule).toHaveBeenCalledOnce();
  monitor.close();
  for (const engine of engines) expect(engine.getDiagnosticOutput().disconnect).toHaveBeenCalledOnce();
});
