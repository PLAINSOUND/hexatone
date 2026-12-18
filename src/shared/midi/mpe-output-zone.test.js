import { describe, expect, it } from "vitest";
import { mpeOutputManagerChannel, resolveMpeOutputZone } from "./mpe-output-zone.js";
import { midiOutputTargets } from "./output-targets.js";

describe("MPE output zone", () => {
  it("resolves members inside the zone the manager allows", () => {
    expect(resolveMpeOutputZone({ midiin_mpe_manager_ch: "1", mpe_lo_ch: 2, mpe_hi_ch: 16 }))
      .toMatchObject({ manager: 1, lo: 2, hi: 16 });
    expect(resolveMpeOutputZone({ midiin_mpe_manager_ch: "16", mpe_lo_ch: 2, mpe_hi_ch: 16 }))
      .toMatchObject({ manager: 16, lo: 2, hi: 8 });
    expect(resolveMpeOutputZone({ midiin_mpe_manager_ch: "1", mpe_lo_ch: 1, mpe_hi_ch: 4 }))
      .toMatchObject({ lo: 2, hi: 4 });
    expect(resolveMpeOutputZone({ midiin_mpe_manager_ch: "-1", mpe_lo_ch: 1, mpe_hi_ch: 16 }))
      .toMatchObject({ manager: null, managerKey: "-1", lo: 1, hi: 16 });
    expect(resolveMpeOutputZone({ midiin_mpe_manager_ch: "1", mpe_lo_ch: 9, mpe_hi_ch: 3 }))
      .toMatchObject({ lo: 9, hi: 9 });
  });

  it("has no zone-wide channel with Manager None", () => {
    expect(mpeOutputManagerChannel({ midiin_mpe_manager_ch: "-1" })).toBeNull();
    expect(mpeOutputManagerChannel({ midiin_mpe_manager_ch: "16" })).toBe(16);
    expect(mpeOutputManagerChannel({})).toBe(1);
  });

  it("panics the zone as played, never an invalid manager channel", () => {
    const targets = midiOutputTargets({ output_mpe: true, mpe_device: "out",
      midiin_mpe_manager_ch: "-1", mpe_lo_ch: 1, mpe_hi_ch: 3 });
    expect(targets.map(t => t.channel)).toEqual([0, 1, 2]);
    const moved = midiOutputTargets({ output_mpe: true, mpe_device: "out",
      midiin_mpe_manager_ch: "16", mpe_lo_ch: 2, mpe_hi_ch: 16 });
    expect(moved.map(t => t.channel).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 15]);
  });
});
