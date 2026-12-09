// Click emission and microphone detection on one context timeline.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { summarizeAcousticClicks } from "./acoustic-probe.js";

describe("acoustic probe processor", () => {
  let processor;
  let frame;
  const sr = 48000;
  const quantum = 128;
  // Feed input that echoes the processor's output after `delay` frames.
  function run(frames, { delay, gain = 0.5, noise = 0 }) {
    const history = [];
    for (let n = 0; n < frames; n += quantum) {
      vi.stubGlobal("currentFrame", frame);
      const input = new Float32Array(quantum).map((_, i) => {
        const source = history[frame + i - delay] ?? 0;
        return source * gain + (noise ? noise * ((frame + i) % 2 ? 1 : -1) : 0);
      });
      const output = [new Float32Array(quantum)];
      processor.process([[input]], [output]);
      output[0].forEach((value, i) => { history[frame + i] = value; });
      frame += quantum;
    }
  }
  const clicks = () => processor.port.postMessage.mock.calls.map(([d]) => d).filter(d => d.type === "click");
  beforeEach(async () => {
    frame = 0;
    vi.stubGlobal("sampleRate", sr);
    vi.stubGlobal("currentFrame", 0);
    vi.stubGlobal("AudioWorkletProcessor", class { port = { postMessage: vi.fn() }; });
    vi.stubGlobal("registerProcessor", (_name, Processor) => { processor = new Processor(); });
    vi.resetModules();
    await import("./acoustic-probe-processor.js");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("measures the delay between emitted and detected clicks", () => {
    processor.port.onmessage({ data: { start: { count: 3, intervalMs: 300, leadMs: 150, timeoutMs: 200, amplitude: 0.5 } } });
    run(sr * 1.2, { delay: 480 }); // 10 ms
    const detected = clicks();
    expect(detected).toHaveLength(3);
    for (const click of detected) {
      expect(click.missed).toBeUndefined();
      expect(click.delayMs).toBeGreaterThanOrEqual(10);
      expect(click.delayMs).toBeLessThan(11);
    }
    expect(processor.port.postMessage).toHaveBeenCalledWith({ type: "done" });
  });

  it("reports a miss when nothing clears the noise threshold", () => {
    processor.port.onmessage({ data: { start: { count: 2, intervalMs: 300, leadMs: 150, timeoutMs: 100, amplitude: 0.5 } } });
    run(sr * 0.9, { delay: 480, gain: 0 });
    expect(clicks().map(click => click.missed)).toEqual([true, true]);
  });
});

describe("summarizeAcousticClicks", () => {
  it("ignores misses and reports median and range", () => {
    expect(summarizeAcousticClicks([{ delayMs: 30 }, { missed: true }, { delayMs: 10 }, { delayMs: 20 }]))
      .toEqual({ median: 20, min: 10, max: 30 });
    expect(summarizeAcousticClicks([{ missed: true }])).toBeNull();
  });
});
