import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSoundSelector, selectActiveProgram, selectInternalInstrument } from "./sound-selector.js";
import { instruments } from "./sample/instruments.js";
import { peekFluidSynthEngine } from "./fluidsynth/index.js";

vi.mock("./fluidsynth/index.js", () => ({ peekFluidSynthEngine: vi.fn() }));

const samples = instruments.flatMap(group => group.instruments.map(instrument => instrument.fileName));
const knob = index => index * 127 / (samples.length - 1);

let selector;
beforeEach(() => {
  vi.useFakeTimers();
  selector = createSoundSelector();
});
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
  selector.step("select:instrument", {}, null, change, 127);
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
    selector.step("select:instrument", settings, recall, vi.fn(), knob(i));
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
  selector.step("select:fluid-program", {}, { state: { phase: "waiting" } }, change, 127);
  expect(engine.selectPreset).not.toHaveBeenCalled();
  selector.step("select:fluid-program", {}, recall, change, 127);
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
    selector.step("select:fluid-program", settings, recall, vi.fn(), program * 127 / 7);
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
  selector.step("select:fluid-program", { output_fluidsynth: true }, recall, vi.fn(), 127);
  engine.soundfontId = 2;
  vi.advanceTimersByTime(150);
  expect(recall.applyActiveProgram).not.toHaveBeenCalled();
});

// A stand-in for the sound recall's selection counter.
function samplesRecall() {
  let revision = 0;
  return {
    applyInstrumentChange: vi.fn(),
    get selectionRevision() { return revision; },
    noteSelection() { revision++; },
    recall() { revision++; },
  };
}
const applied = recall => recall.applyInstrumentChange.mock.calls.map(([u]) => u.instrument);

it("does not let a sweep's pending instrument overwrite a menu pick made meanwhile", () => {
  const settings = { output_sample: true, instrument: samples[0] };
  const recall = samplesRecall();
  for (let i = 1; i <= 4; i++) selector.step("select:instrument", settings, recall, vi.fn(), knob(i));
  selectInternalInstrument(samples[10], settings, recall, vi.fn());
  vi.advanceTimersByTime(200);
  expect(applied(recall)).toEqual([samples[1], samples[10]]);
});

it("does not let a sweep's pending instrument overwrite a recalled sound", () => {
  const settings = { output_sample: true, instrument: samples[0] };
  const recall = samplesRecall();
  for (let i = 1; i <= 4; i++) selector.step("select:instrument", settings, recall, vi.fn(), knob(i));
  recall.recall();
  vi.advanceTimersByTime(200);
  expect(applied(recall)).toEqual([samples[1]]);
});

it("drops a pending instrument when its owner cancels (engine off or app closed)", () => {
  const settings = { output_sample: true, instrument: samples[0] };
  const recall = samplesRecall();
  for (let i = 1; i <= 4; i++) selector.step("select:instrument", settings, recall, vi.fn(), knob(i));
  selector.cancel();
  vi.advanceTimersByTime(200);
  expect(applied(recall)).toEqual([samples[1]]);
});

it("starts a new sweep from the menu pick when the knob moves again", () => {
  const settings = { output_sample: true, instrument: samples[0] };
  const recall = samplesRecall();
  selector.step("select:instrument", settings, recall, vi.fn(), knob(1));
  selector.step("select:instrument", settings, recall, vi.fn(), knob(3));
  selectInternalInstrument(samples[10], settings, recall, vi.fn());
  selector.step("select:instrument", { ...settings, instrument: samples[10] }, recall, vi.fn(), knob(11));
  vi.advanceTimersByTime(200);
  expect(applied(recall)).toEqual([samples[1], samples[10], samples[11]]);
});

it("keeps two selectors' sweeps apart", () => {
  const settings = { output_sample: true, instrument: samples[0] };
  const first = samplesRecall(), second = samplesRecall();
  const other = createSoundSelector();
  selector.step("select:instrument", settings, first, vi.fn(), knob(1));
  selector.step("select:instrument", settings, first, vi.fn(), knob(2));
  other.step("select:instrument", settings, second, vi.fn(), knob(5));
  vi.advanceTimersByTime(200);
  expect(applied(first)).toEqual([samples[1], samples[2]]);
  expect(applied(second)).toEqual([samples[5]]);
});

it("does not save a swept program after a menu pick of the same program", () => {
  const presets = Array.from({ length: 4 }, (_, program) => ({ bank: 0, program }));
  const engine = fluidEngine(presets);
  peekFluidSynthEngine.mockReturnValue(engine);
  const recall = Object.assign(samplesRecall(), { markManualBankSelection: vi.fn(), applyActiveProgram: vi.fn() });
  const settings = { output_fluidsynth: true };
  selector.step("select:fluid-program", settings, recall, vi.fn(), 127);
  selectActiveProgram(engine, presets[3], recall, vi.fn(), settings);
  expect(recall.applyActiveProgram).toHaveBeenCalledExactlyOnceWith("0:3");
  vi.advanceTimersByTime(200);
  expect(recall.applyActiveProgram).toHaveBeenCalledOnce();
});

it("merges keyboard and MIDI steps on the same selector into one sweep", () => {
  const settings = { output_sample: true, instrument: samples[0] };
  const recall = samplesRecall();
  selector.step("select:instrument", settings, recall, vi.fn(), knob(3)); // MIDI knob
  selector.step("select:instrument", settings, recall, vi.fn(), knob(5)); // key binding
  expect(selector.step("select:instrument", settings, recall, vi.fn())).toBeCloseTo(knob(5));
  selector.step("select:instrument", settings, recall, vi.fn(), knob(4)); // MIDI knob
  vi.advanceTimersByTime(200);
  expect(applied(recall)).toEqual([samples[3], samples[4]]);
});
