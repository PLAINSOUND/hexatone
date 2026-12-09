import { afterEach, beforeEach, expect, it, vi } from "vitest";

let processor;
let frame;
function render(samples) {
  vi.stubGlobal("currentFrame", frame);
  processor.process([[Float32Array.from(samples)]], [[new Float32Array(samples.length)]]);
  frame += samples.length;
}
const arm = (id, earliest = frame) => processor.port.onmessage({ data: { id, frame: earliest } });
beforeEach(async () => {
  frame = 0;
  vi.stubGlobal("sampleRate", 1000);
  vi.stubGlobal("AudioWorkletProcessor", class { port = { postMessage: vi.fn() }; });
  vi.stubGlobal("registerProcessor", (_name, Processor) => { processor = new Processor(); });
  vi.resetModules();
  await import("./output-onset-processor.js");
});
afterEach(() => vi.unstubAllGlobals());

it.each([false, true])("measures both sample crossings even if the marker arrives late (%s)", late => {
  render(new Float32Array(20));
  if (!late) arm(1);
  render([0, 0.0001, 0.003, 0.02]);
  if (late) arm(1, 20);
  expect(processor.port.postMessage.mock.calls.map(([detail]) => detail)).toEqual([
    // 21 silent frames at 1 kHz preceded the onset.
    expect.objectContaining({ id: 1, outputFirstSignalAudioTime: 0.021, outputPrecedingSilenceMs: 21 }),
    expect.objectContaining({ id: 1, outputAttackLevelAudioTime: 0.023, outputProbeStatus: "measured" }),
  ]);
  arm(2);
  expect(processor.port.postMessage).toHaveBeenLastCalledWith({ id: 2, outputProbeStatus: "no-quiet-baseline" });
});

it("keeps a quiet attack from borrowing the next note's louder peak", () => {
  render(new Float32Array(20));
  arm(1);
  render([0.001]);
  render(new Float32Array(20));
  render([0.5]);
  expect(processor.port.postMessage).toHaveBeenLastCalledWith({ id: 1, outputProbeStatus: "below-attack-level" });
});
