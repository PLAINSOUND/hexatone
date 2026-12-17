import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { soundSelector } from "./sound-selector.js";
import { instruments } from "./sample/instruments.js";
import { peekFluidSynthEngine } from "./fluidsynth/index.js";

vi.mock("./fluidsynth/index.js", () => ({ peekFluidSynthEngine: vi.fn() }));

const samples = instruments.flatMap(group => group.instruments.map(instrument => instrument.fileName));
const knob = index => index * 127 / (samples.length - 1);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

function fluidEngine(presets) {
  return {
    soundfontId: 1, presets, selectedPreset: presets[0],
    selectPreset: vi.fn(function selectPreset(preset) { this.selectedPreset = { bank: preset.bank, program: preset.program }; }),
  };
}

it("selects samples in menu order without enabling the engine", () => {
  const change = vi.fn();
  soundSelector("select:instrument", {}, null, change, 127);
  expect(change.mock.calls).toEqual([
    ["instrument", instruments.at(-1).instruments.at(-1).fileName],
    ["sample_attack_ms", null],
    ["sample_release_ms", null],
  ]);
});

it("applies the first instrument step at once and only the last of a fast sweep", () => {
  const settings = { output_sample: true, instrument: samples[0] };
  const recall = { applyInstrumentChange: vi.fn() };
  for (let i = 1; i <= 6; i++) {
    soundSelector("select:instrument", settings, recall, vi.fn(), knob(i));
    vi.advanceTimersByTime(20);
  }
  expect(recall.applyInstrumentChange.mock.calls.map(([u]) => u.instrument)).toEqual([samples[1]]);
  vi.advanceTimersByTime(100);
  expect(recall.applyInstrumentChange.mock.calls.map(([u]) => u.instrument)).toEqual([samples[1], samples[6]]);
});

it("selects a current bank's sparse programs in menu order and ignores a pending recall", () => {
  const presets = [{ bank: 0, program: 2 }, { bank: 3, program: 64 }];
  const engine = fluidEngine(presets);
  peekFluidSynthEngine.mockReturnValue(engine);
  const recall = { markManualBankSelection: vi.fn() }, change = vi.fn();
  soundSelector("select:fluid-program", {}, { state: { phase: "waiting" } }, change, 127);
  expect(engine.selectPreset).not.toHaveBeenCalled();
  soundSelector("select:fluid-program", {}, recall, change, 127);
  expect(engine.selectPreset).toHaveBeenCalledExactlyOnceWith(presets[1]);
  vi.advanceTimersByTime(150);
  expect(change).toHaveBeenCalledWith("fluidsynth_preset", "3:64");
  expect(recall.markManualBankSelection).toHaveBeenCalledOnce();
});

it("changes FluidSynth programs audibly at every step but saves and rearticulates once the knob rests", () => {
  const presets = Array.from({ length: 8 }, (_, program) => ({ bank: 0, program }));
  const engine = fluidEngine(presets);
  peekFluidSynthEngine.mockReturnValue(engine);
  const recall = { markManualBankSelection: vi.fn(), applyActiveProgram: vi.fn() };
  const settings = { output_fluidsynth: true };
  for (let program = 1; program < 8; program++) {
    soundSelector("select:fluid-program", settings, recall, vi.fn(), program * 127 / 7);
    vi.advanceTimersByTime(20);
  }
  expect(engine.selectPreset).toHaveBeenCalledTimes(7);
  expect(recall.applyActiveProgram).not.toHaveBeenCalled();
  vi.advanceTimersByTime(150);
  expect(recall.applyActiveProgram).toHaveBeenCalledExactlyOnceWith("0:7");
});

it("does not save a swept program once a different bank has taken over", () => {
  const presets = [{ bank: 0, program: 0 }, { bank: 0, program: 1 }];
  const engine = fluidEngine(presets);
  peekFluidSynthEngine.mockReturnValue(engine);
  const recall = { markManualBankSelection: vi.fn(), applyActiveProgram: vi.fn() };
  soundSelector("select:fluid-program", { output_fluidsynth: true }, recall, vi.fn(), 127);
  engine.soundfontId = 2;
  vi.advanceTimersByTime(150);
  expect(recall.applyActiveProgram).not.toHaveBeenCalled();
});
