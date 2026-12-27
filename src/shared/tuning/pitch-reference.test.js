import { describe, expect, it } from "vitest";
import { keepOutputReference, liveTuningFields, outputSettingsFor, pruneOutputReference } from "./pitch-reference.js";

describe("pitch reference", () => {
  const before = { fundamental: 441, center_degree: 0, name: "Tree" };
  const committed = { fundamental: 588, center_degree: 11, name: "Tree" };
  const reference = keepOutputReference(before, committed);

  it("keeps the outputs' fields while the tuning has the committed ones", () => {
    expect(outputSettingsFor(committed, reference)).toEqual({ ...committed, fundamental: 441, center_degree: 0 });
    expect(outputSettingsFor(committed, null)).toBe(committed);
  });

  it("hands a changed field back to the tuning, for good", () => {
    // Back at exactly the outputs' own value: still the tuning's change.
    const edited = { ...committed, fundamental: 441 };
    expect(outputSettingsFor(edited, reference)).toEqual({ ...edited, center_degree: 0 });
    const pruned = pruneOutputReference(reference, edited);
    expect(pruned).toEqual({ committed: { center_degree: 11 }, kept: { center_degree: 0 } });
    // The committed value typed in again does not bring the old one back.
    expect(outputSettingsFor(committed, pruned)).toEqual({ ...committed, center_degree: 0 });
    expect(pruneOutputReference(pruned, { ...committed, center_degree: 3 })).toBeNull();
    expect(pruneOutputReference(reference, committed)).toBe(reference);
  });

  it("reports the live keyboard's tuning fields", () => {
    const keys = { settings: { scale: [1200], reference_degree: 0, fundamental: 441, other: 1 }, tuningFundamental: () => 588 };
    expect(liveTuningFields(keys)).toEqual({ scale: [1200], reference_degree: 0, fundamental: 588 });
    expect(liveTuningFields(null)).toBeUndefined();
  });
});
