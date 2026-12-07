import { expect, it, vi } from "vitest";
import { soundSelector } from "./sound-selector.js";
import { instruments } from "./sample/instruments.js";
import { peekFluidSynthEngine } from "./fluidsynth/index.js";

vi.mock("./fluidsynth/index.js", () => ({ peekFluidSynthEngine: vi.fn() }));

it("selects samples in menu order without enabling the engine", () => {
  const change = vi.fn();
  soundSelector("select:instrument", {}, null, change, 127);
  expect(change.mock.calls).toEqual([
    ["instrument", instruments.at(-1).instruments.at(-1).fileName],
    ["sample_attack_ms", null],
    ["sample_release_ms", null],
  ]);
});

it("selects a current bank's sparse programs in menu order and ignores a pending recall", () => {
  const presets = [{ bank: 0, program: 2 }, { bank: 3, program: 64 }];
  const engine = { soundfontId: 1, presets, selectedPreset: presets[0], selectPreset: vi.fn() };
  peekFluidSynthEngine.mockReturnValue(engine);
  const recall = { markManualBankSelection: vi.fn() }, change = vi.fn();
  soundSelector("select:fluid-program", {}, { state: { phase: "waiting" } }, change, 127);
  expect(engine.selectPreset).not.toHaveBeenCalled();
  soundSelector("select:fluid-program", {}, recall, change, 127);
  expect(engine.selectPreset).toHaveBeenCalledExactlyOnceWith(presets[1]);
  expect(change).toHaveBeenCalledWith("fluidsynth_preset", "3:64");
  expect(recall.markManualBankSelection).toHaveBeenCalledOnce();
});
