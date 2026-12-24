import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { SC_DISPLAY_ORDER, SC_LAYERS, scLayerGain } from "./supercollider-layers.js";

it("gives every SuperCollider layer its own port, node range, group and keys, with a packaged SynthDef", () => {
  for (const field of ["id", "port", "nodeBase", "group", "volumeKey", "enabledKey", "soundKey", "synthDef"])
    expect(new Set(SC_LAYERS.map(layer => layer[field])).size).toBe(SC_LAYERS.length);
  expect([...SC_DISPLAY_ORDER].sort()).toEqual(SC_LAYERS.map(layer => layer.index));
  for (const { synthDef } of SC_LAYERS)
    expect(existsSync(`vendor/supersonic/synthdefs/hexlab_${synthDef}.scsyndef`)).toBe(true);
});

it("maps layer faders by a squared law that keeps 0.5 at the old level", () => {
  expect(scLayerGain(0)).toBe(0);
  expect(scLayerGain(0.5)).toBe(0.5);
  expect(scLayerGain(1)).toBe(2);
  // Halving the fader lowers the level by 12 dB, as FluidSynth's CC7 does.
  expect(20 * Math.log10(scLayerGain(0.25) / scLayerGain(0.5))).toBeCloseTo(-12.04, 2);
});
