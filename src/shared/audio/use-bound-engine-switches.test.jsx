import { render } from "@testing-library/preact";
import { expect, it, vi } from "vitest";
import { useBoundEngineSwitches } from "./use-bound-engine-switches.js";
import { enableFluidPlayer } from "./fluidsynth/enable-player.js";
import { loadFluidSynthSoundFont } from "./fluidsynth/index.js";

vi.mock("./fluidsynth/enable-player.js", () => ({ enableFluidPlayer: vi.fn() }));
vi.mock("./fluidsynth/index.js", () => ({ loadFluidSynthSoundFont: vi.fn() }));

it("discards the late result of a bound restart after another patch is selected", async () => {
  const selectionChanges = new EventTarget();
  const reference = { name: "Organ", preset: "0:3" };
  const setSettings = vi.fn();
  const onError = vi.fn();
  let switchEngine, finish;
  loadFluidSynthSoundFont.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  enableFluidPlayer.mockImplementation((_canLoad, signal, load) => load({ name: "Organ" }, signal, "0:3"));
  function Harness() {
    switchEngine = useBoundEngineSwitches({ settings: { output_fluidsynth: true }, keysRef: { current: null },
      soundRecall: { selectionChanges, state: { reference } }, setSettings, onChange: vi.fn(), onError });
    return null;
  }
  render(<Harness />);
  switchEngine("output_fluidsynth", true);
  const signal = enableFluidPlayer.mock.calls[0][1];
  expect(enableFluidPlayer.mock.calls[0][3]).toBe(reference);
  selectionChanges.dispatchEvent(new Event("change"));
  expect(signal.aborted).toBe(true);
  finish({ selectedPreset: { bank: 0, program: 3 } });
  await enableFluidPlayer.mock.results[0].value;
  expect(setSettings).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});
