import { expect, it } from "vitest";
import { sameSnapshotTimeline } from "./dependency-token.js";

it("keeps the cursor for musical edits but invalidates changed event order and timing", () => {
  const a = { id: 1, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] };
  const b = { id: 2, notes: [] };
  const edited = { ...a, notes: [{ ...a.notes[0], midicents: 57, hejiName: "A3" }] };
  expect(sameSnapshotTimeline([a, b], [edited, b])).toBe(true);
  expect(sameSnapshotTimeline([a, b], [b, a])).toBe(false);
  expect(sameSnapshotTimeline([a, b], [b])).toBe(false);
  expect(sameSnapshotTimeline([a], [{ ...a, notes: [{ ...a.notes[0], start: 0.1 }] }])).toBe(false);
});
