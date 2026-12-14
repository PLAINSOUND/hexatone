import { describe, expect, it } from "vitest";
import { decodeSequenceFile, encodeSequenceFile } from "./sequence-file.js";
import { normalizeSequenceRecord } from "./sequence-library.jsx";

function score(notes) {
  return { version: 6, name: "Round trip", snapshots: [{ id: 1, notes }, { id: 2, notes: [] }] };
}

describe("compact sequence files", () => {
  it("preserves exact pitches, explicit overrides and independent editable notes", () => {
    const pitch = { midicents: 69.000000003, monzo: [0, 0], ratioText: "1/1", scalaInterval: "1/1",
      hejiName: "A4", displayLabel: "authored label", rationalContext: { globalOffsetMonzo: [1, 0] } };
    const source = score([{ ...pitch, attackVelocity: 80, velocity: 80, expression: { pressure: 0 } },
      { ...pitch, attackVelocity: 80, velocity: 0 }, { ...pitch, scalaInterval: "0.", attackVelocity: 1, velocity: 1 }]);
    const file = encodeSequenceFile(source);
    expect(file.pitches).toHaveLength(2);
    expect(file.rationalContexts).toHaveLength(1);
    expect(file.snapshots[0].notes[0][1]).not.toHaveProperty("velocity");
    expect(file.pitches[0]).not.toHaveProperty("scalaInterval");
    const result = decodeSequenceFile(JSON.parse(JSON.stringify(file)));
    expect(result).toStrictEqual(source);
    const [first, second] = result.snapshots[0].notes;
    first.rationalContext.globalOffsetMonzo[0] = 9;
    expect(second.rationalContext.globalOffsetMonzo[0]).toBe(1);
    expect(normalizeSequenceRecord(file)).toEqual(normalizeSequenceRecord(source));
  });

  it("keeps absent optional fields absent and reads older records", () => {
    const source = score([{ midicents: 63.5, attackVelocity: 45, ratioText: "7/6" }, {}]);
    expect(decodeSequenceFile(source)).toBe(source);
    expect(decodeSequenceFile(encodeSequenceFile(source))).toStrictEqual(source);
  });

  it("rejects a broken table reference before importing the score", () => {
    const file = encodeSequenceFile(score([{ midicents: 60 }]));
    file.snapshots[0].notes[0][0] = 20;
    expect(normalizeSequenceRecord(file)).toBeNull();
  });
});
