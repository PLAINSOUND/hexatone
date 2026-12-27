import { describe, expect, it } from "vitest";
import { commitModulationHistoryToPreset } from "./commit-modulation.js";
import { createScaleWorkspace } from "./workspace.js";
import { parseExactInterval } from "./interval.js";
import { normalizeStructural } from "../persistence/normalize-settings.js";
import tree from "../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json";

describe("commitModulationHistoryToPreset", () => {
  it("Fixed Do keeps the scale and its degrees, with the screen shift as the central degree", () => {
    const workspace = createScaleWorkspace({ scale: ["9/8", "5/4", "4/3", "2/1"], fundamental: 440, reference_degree: 0 });
    const route = { sourceDegree: 0, targetDegree: 2, count: 1,
      transpositionDeltaCents: -parseExactInterval("5/4").cents, transpositionRatioText: "4/5" };
    const committed = commitModulationHistoryToPreset({
      scale: ["9/8", "5/4", "4/3", "2/1"], note_names: ["1/1", "9/8", "5/4", "4/3"],
      note_colors: ["#111111", "#222222", "#333333", "#444444"], key_labels: "note_names",
      fundamental: 440, reference_degree: 0, center_degree: 0, rSteps: 3, drSteps: 1, modulation_style: "fixed_do",
    }, workspace, [route], { hejiAnchorLabel: "A", hejiAnchorRatio: "1/1",
      geometryShift: { rSteps: 2, drSteps: -1 }, anchorSettings: { midiin_anchor_note: 62, controller_virtual_anchor_x: null } });
    expect(committed.scale).toEqual(["9/8", "5/4", "4/3", "2/1"]);
    expect(committed.note_names).toEqual(["1/1", "9/8", "5/4", "4/3"]);
    expect(committed.note_colors).toEqual(["#111111", "#222222", "#333333", "#444444"]);
    expect(committed.reference_degree).toBe(0);
    // Shifted 2 × 3 − 1 = 5 steps: central degree 1, one equave up in the fundamental.
    expect(committed.center_degree).toBe(1);
    expect(committed.fundamental).toBeCloseTo(440 / 1.25 * 2, 6);
    // The live controller anchor; unset ones are left alone.
    expect(committed.midiin_anchor_note).toBe(62);
    expect("controller_virtual_anchor_x" in committed).toBe(false);
    expect(committed.modulation_library).toMatchObject([{ ...route, count: 0 }]);
  });

  it("Moveable Do / Fixed Layout commits the same scale on the new fundamental, spelled as modulated", () => {
    const workspace = createScaleWorkspace(tree);
    // 1/1 ↔ 3/2: the 3/2 key takes 1/1's pitch, +498¢.
    const committed = commitModulationHistoryToPreset({ ...tree, key_labels: "heji", modulation_style: "moveable_do" },
      workspace, tree.modulation_library.map((entry, i) => ({ ...entry, count: i === 0 ? 1 : 0 })),
      { hejiAnchorLabel: "\ue261A", hejiAnchorRatio: "27/16" });
    // Letters without the HEJI accidental glyphs (private use area).
    const letters = text => text.replace(/[\ue000-\uf8ff]/gu, "");
    expect(committed.scale).toEqual(tree.scale);
    expect(committed.reference_degree).toBe(tree.reference_degree);
    expect(committed.fundamental).toBeCloseTo(tree.fundamental * 4 / 3, 9);
    expect(letters(committed.heji_anchor_label)).toBe("C");
    expect(committed.heji_anchor_ratio).toBe("3/2");
    // Colours stay with their degrees, as heard while modulated.
    expect(committed.note_colors).toEqual(tree.note_colors);
    // The history stays, every count at 0.
    expect(committed.modulation_library).toHaveLength(tree.modulation_library.length);
    expect(committed.modulation_library.every(entry => entry.count === 0)).toBe(true);
    expect([0, 43, 56].map(degree => letters(committed.note_names[degree]))).toEqual(["F", "C", "D"]);
    // Loaded again, its HEJI labels come from the committed anchor: the same spelling.
    const reloaded = normalizeStructural({ ...committed });
    expect([0, 43, 56].map(degree => letters(reloaded.heji_names[degree]).replace(/[−+]\d+$/u, ""))).toEqual(["F", "C", "D"]);
  });
});

describe("legacy modulation row interval fallback", () => {
  it("moves the fundamental from cents when ratio text was not stored", () => {
    const workspace = createScaleWorkspace({ scale: ["9/8", "5/4", "4/3", "2/1"], fundamental: 440, reference_degree: 0 });
    const committed = commitModulationHistoryToPreset(
      { scale: ["9/8", "5/4", "4/3", "2/1"], key_labels: "note_names", fundamental: 440, reference_degree: 0 },
      workspace,
      [{ sourceDegree: 0, targetDegree: 2, count: 1, transpositionDeltaCents: -parseExactInterval("5/4").cents }],
      { hejiAnchorLabel: "A", hejiAnchorRatio: "1/1" },
    );
    expect(committed.scale).toEqual(["9/8", "5/4", "4/3", "2/1"]);
    expect(committed.fundamental).toBeCloseTo(440 / 1.25, 6);
  });
});
