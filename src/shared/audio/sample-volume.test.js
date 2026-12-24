import { afterEach, expect, it } from "vitest";
import { readSampleVolume, sampleVolumeGain } from "./sample-volume.js";

afterEach(() => localStorage.removeItem("synth_volume"));

it("defaults sample volume to one half", () => {
  localStorage.removeItem("synth_volume");
  expect(readSampleVolume()).toBe(0.5);
});

it.each([["0", 0], ["0.73", 0.73], ["1", 1], ["bad", 0.5]])(
  "preserves saved sample volume %s", (stored, expected) => {
    localStorage.setItem("synth_volume", stored);
    expect(readSampleVolume()).toBe(expected);
  },
);

it("maps the Internal Sounds fader by a squared law that keeps 0.5 at the old level", () => {
  expect(sampleVolumeGain(0)).toBe(0);
  expect(sampleVolumeGain(0.5)).toBe(0.5);
  expect(sampleVolumeGain(1)).toBe(2);
  expect(20 * Math.log10(sampleVolumeGain(0.25) / sampleVolumeGain(0.5))).toBeCloseTo(-12.04, 2);
});
