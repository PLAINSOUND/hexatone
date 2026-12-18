// Input events paired with microphone onsets, and the onset listener worklet.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchEventOnsets, summarizeEventToSound } from "./event-to-sound.js";
import { notifyInputAttack, subscribeInputAttacks } from "./runtime-diagnostics.js";

describe("matchEventOnsets", () => {
  it("pairs each onset with the latest earlier event in the window", () => {
    const attacks = [{ source: "touch", epochMs: 1000 }, { source: "midi", epochMs: 2000 }, { source: "midi", epochMs: 2100 }];
    const onsets = [{ epochMs: 1040 }, { epochMs: 2130 }];
    expect(matchEventOnsets(attacks, onsets)).toEqual([
      { source: "touch", delayMs: 40 }, { source: "midi", delayMs: 30 }]);
  });
  it("ignores onsets with no event in the window and never reuses an event", () => {
    const attacks = [{ source: "mouse", epochMs: 1000 }];
    expect(matchEventOnsets(attacks, [{ epochMs: 500 }, { epochMs: 1050 }, { epochMs: 1300 }, { epochMs: 3000 }]))
      .toEqual([{ source: "mouse", delayMs: 50 }]);
  });
});

it("summarizes delays per input source", () => {
  expect(summarizeEventToSound([{ source: "midi", delayMs: 30 }, { source: "midi", delayMs: 10 },
    { source: "midi", delayMs: 20 }, { source: "touch", delayMs: 60 }, { source: "touch", delayMs: 40 }])).toEqual({
    midi: { count: 3, median: 20, min: 10, max: 30 }, touch: { count: 2, median: 50, min: 40, max: 60 } });
});

it("passes input attacks to listeners on the wall clock", () => {
  // Fixed clocks: a loaded CI runner must not move them between the two reads.
  const perf = vi.spyOn(performance, "now").mockReturnValue(1000);
  const wall = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
  try {
    const seen = [];
    const unsubscribe = subscribeInputAttacks(attack => seen.push(attack));
    notifyInputAttack("midi", 995);
    unsubscribe();
    notifyInputAttack("midi", 1000);
    expect(seen).toEqual([{ source: "midi", epochMs: 1_700_000_000_000 - 5 }]);
  } finally {
    perf.mockRestore();
    wall.mockRestore();
  }
});

describe("onset listener processor", () => {
  let processor;
  let frame;
  const quantum = 128;
  const sr = 48000;
  // level(t) gives the input amplitude for the quantum starting at t ms.
  function run(ms, level) {
    for (let n = 0; n < ms * sr / 1000; n += quantum) {
      vi.stubGlobal("currentFrame", frame);
      const amplitude = level(frame * 1000 / sr);
      const input = new Float32Array(quantum).map((_, i) => amplitude * (i % 2 ? 1 : -1));
      processor.process([[input]], [[new Float32Array(quantum)]]);
      frame += quantum;
    }
  }
  const onsets = () => processor.port.postMessage.mock.calls.map(([d]) => d).filter(d => d.type === "onset");
  beforeEach(async () => {
    frame = 0;
    vi.stubGlobal("sampleRate", sr);
    vi.stubGlobal("currentFrame", 0);
    vi.stubGlobal("AudioWorkletProcessor", class { port = { postMessage: vi.fn() }; });
    vi.stubGlobal("registerProcessor", (_name, Processor) => { processor = new Processor(); });
    vi.resetModules();
    await import("./onset-listener-processor.js");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reports a sustained note once, at its first loud quantum", () => {
    run(1000, t => t >= 300 && t < 700 ? 0.2 : 0.001);
    const found = onsets();
    expect(found).toHaveLength(1);
    expect(found[0].frame * 1000 / sr).toBeGreaterThanOrEqual(300);
    expect(found[0].frame * 1000 / sr).toBeLessThan(303);
  });

  it("ignores a short click and re-arms after quiet", () => {
    run(1600, t => (t >= 100 && t < 108) || (t >= 300 && t < 500) || (t >= 800 && t < 1000) ? 0.2 : 0.001);
    expect(onsets().map(onset => Math.floor(onset.frame * 1000 / sr / 100))).toEqual([3, 8]);
  });
});
