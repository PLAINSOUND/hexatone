import { describe, expect, it } from "vitest";
import { divideScale } from "./divide-scale.js";
import { createScaleWorkspace } from "../../shared/tuning/workspace.js";
import { createTuningPreviewState, getEffectiveFrequencyAtDegree } from "../../shared/tuning/tuning-preview-runtime.js";
import { createReferenceFrame } from "../../shared/notation/reference-frame.js";
import { spelledHejiLabel } from "../../shared/notation/key-label.js";
import { parseScalaInterval } from "../../shared/tuning/parse-scale.js";

// 5-limit just chromatic scale on C; A (5/3, degree 9) is 440 Hz and is the
// HEJI anchor (0 cents). Central degree 4 (5/4) lies a pure fourth below A:
// E+2.
const just = {
  scale: ["16/15", "9/8", "6/5", "5/4", "4/3", "45/32", "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"],
  fundamental: 440,
  reference_degree: 9,
  center_degree: 4,
};
const heji = { hejiAnchorLabel: "nA", hejiAnchorRatio: "5/3" };

const frequency = (settings, degree) => getEffectiveFrequencyAtDegree(
  createScaleWorkspace({ scale: settings.scale, reference_degree: settings.reference_degree,
    fundamental: settings.fundamental }), createTuningPreviewState(), degree);
const cents = text => parseScalaInterval(text, "interval").cents;
const degreeCents = (scale, degree) => degree === 0 ? 0 : cents(scale[degree - 1]);
const after = (result) => ({ ...just, scale: result.scale, fundamental: result.fundamental });
// The spelling of a degree, as tempered HEJI + cents, from a given anchor.
const spelling = (scale, degree, label, ratio) => spelledHejiLabel(
  createReferenceFrame({ anchorLabel: label, anchorRatio: ratio }), null,
  degreeCents(scale, degree) - cents(ratio));
const meanDeviation = (result) => {
  let total = 0;
  for (let degree = 0; degree < 12; degree++)
    total += Math.abs(1200 * Math.log2(frequency(after(result), degree) / frequency(just, degree)));
  return total / 12;
};

describe("Divide Equave / Octave anchoring", () => {
  it.each([["degree0", 0], ["center", 4], ["reference", 9]])(
    "keeps the frequency of the %s degree", (anchor, degree) => {
      for (const divide of ["equave", "octave"]) {
        const result = divideScale(just, { divide, anchor, ...heji });
        expect(result.scale).toHaveLength(12);
        expect(result.scale.at(-1)).toBe("1200.0");
        expect(frequency(after(result), degree)).toBeCloseTo(frequency(just, degree), 9);
      }
    });

  it("keeps the reference frequency itself exactly when the reference degree is kept", () => {
    expect(divideScale(just, { divide: "octave", anchor: "reference" }).fundamental).toBe(440);
  });

  it("keeps the spelling (tempered HEJI + cents) of the kept degree", () => {
    for (const [anchor, degree] of [["degree0", 0], ["center", 4], ["reference", 9]]) {
      const result = divideScale(just, { divide: "octave", anchor, ...heji });
      const before = spelling(just.scale, degree, heji.hejiAnchorLabel, heji.hejiAnchorRatio);
      expect(spelling(result.scale, degree, result.heji_anchor_label, result.heji_anchor_ratio)).toBe(before);
    }
    // E (5/4), a pure fourth below the anchor A (5/3): +2 cents, kept as such.
    const center = divideScale(just, { divide: "octave", anchor: "center", ...heji });
    expect(spelling(center.scale, 4, center.heji_anchor_label, center.heji_anchor_ratio)).toMatch(/E\+2$/u);
  });

  it("gives every degree its derived tempered HEJI name, keeping the kept degree's", () => {
    for (const [anchor, degree] of [["degree0", 0], ["center", 4], ["reference", 9]]) {
      const result = divideScale(just, { divide: "octave", anchor, ...heji });
      expect(result.note_names).toHaveLength(12);
      result.note_names.forEach((name, d) => expect(name).toBe(
        spelling(result.scale, d, result.heji_anchor_label, result.heji_anchor_ratio)));
      expect(result.note_names[degree]).toBe(
        spelling(just.scale, degree, heji.hejiAnchorLabel, heji.hejiAnchorRatio));
    }
  });

  it("keeps the HEJI anchor at its absolute pitch, as tempered cents", () => {
    for (const anchor of ["degree0", "center", "reference", "bestfit"]) {
      const result = divideScale(just, { divide: "octave", anchor, ...heji });
      expect(result.heji_anchor_ratio).toMatch(/^\d+\.\d+$/);
      const moved = ((cents(result.heji_anchor_ratio) + result.offsetCents) % 1200 + 1200) % 1200;
      expect(moved).toBeCloseTo(cents("5/3"), 2);
      expect(result.heji_anchor_label).toBe("nA");
      expect(result.heji_anchor_root_label).toBe("");
    }
  });

  it("Best Fit gives the smallest mean deviation in cents", () => {
    const best = divideScale(just, { divide: "octave", anchor: "bestfit" });
    const bestDeviation = meanDeviation(best);
    for (const anchor of ["degree0", "center", "reference"])
      expect(bestDeviation).toBeLessThanOrEqual(meanDeviation(divideScale(just, { divide: "octave", anchor })) + 1e-9);
    // No other placement of the same division does better.
    const root = 440 / 2 ** (cents("5/3") / 1200);
    for (let offset = -50; offset <= 50; offset += 0.5) {
      const fundamental = root * 2 ** ((offset + 900) / 1200);
      expect(bestDeviation).toBeLessThanOrEqual(
        meanDeviation({ scale: best.scale, fundamental }) + 1e-9);
    }
  });

  it("divides a non-octave equave and repeats degrees beyond it", () => {
    const tritave = { scale: ["9/7", "5/3", "15/7", "3/1"], fundamental: 300, reference_degree: 0, center_degree: 6 };
    const result = divideScale(tritave, { divide: "equave", anchor: "center" });
    expect(result.scale.at(-1)).toBe("1902.0");
    // Degree 6 lies in the second tritave: 3/1 above degree 2 (5/3).
    const before = 300 * 3 * 5 / 3;
    const step = 1901.955 / 4;
    const after6 = result.fundamental * 2 ** ((step * 4 + Number(result.scale[1])) / 1200);
    expect(after6).toBeCloseTo(before, 0);
  });

  it("leaves the HEJI anchor alone when there is none", () => {
    const result = divideScale(just, { divide: "octave", anchor: "degree0" });
    expect(result).not.toHaveProperty("heji_anchor_ratio");
    expect(result).not.toHaveProperty("note_names");
    expect(result.fundamental).toBeCloseTo(frequency(just, 0) * 2 ** (900 / 1200), 9);
  });
});
