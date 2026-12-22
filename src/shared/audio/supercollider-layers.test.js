import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { SC_DISPLAY_ORDER, SC_LAYERS } from "./supercollider-layers.js";

it("gives every SuperCollider layer its own port, node range, group and keys, with a packaged SynthDef", () => {
  for (const field of ["id", "port", "nodeBase", "group", "volumeKey", "enabledKey", "soundKey", "synthDef"])
    expect(new Set(SC_LAYERS.map(layer => layer[field])).size).toBe(SC_LAYERS.length);
  expect([...SC_DISPLAY_ORDER].sort()).toEqual(SC_LAYERS.map(layer => layer.index));
  for (const { synthDef } of SC_LAYERS)
    expect(existsSync(`vendor/supersonic/synthdefs/hexlab_${synthDef}.scsyndef`)).toBe(true);
});
