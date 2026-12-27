import { describe, expect, it } from "vitest";
import { buildSnapshotCopyBlock, resolveSnapshotCopyRange } from "../snapshot-workspace-runtime.js";
import { inspectSnapshotSelection } from "./range-markers.js";
import { describeClipboard, describeSnapshotSelection, describeTransformations } from "./copy-summary.js";

const snapshots = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, notes: [] }));
const bars = [{ id: 1, position: 1 }, { id: 2, position: 4 }, { id: 3, position: 8 }, { id: 4, position: 16 }];
const repeats = [
  { id: 1, position: 4, kind: "start" }, { id: 2, position: 8, kind: "end" }, // complete in 4–15
  { id: 3, position: 12, kind: "start" }, // no closing sign: not copied
];
const tempi = [{ id: 1, position: 1, bpm: 60 }, { id: 2, position: 6, bpm: 90 }, { id: 3, position: 9, bpm: 72 }];

const describe_ = (startPosition, endPosition, include = {}) => {
  const range = resolveSnapshotCopyRange({ snapshots, bars, startPosition, endPosition,
    includeBars: include.includeBars === true });
  return describeSnapshotSelection(range, inspectSnapshotSelection(range, { bars, tempi, repeats, snapshots, ...include }));
};

describe("Copy & Insert selection summary", () => {
  it("names a single snapshot and a plain range without marker counts", () => {
    expect(describe_(5, 5)).toBe("Snapshot 5");
    expect(describe_(5, 12)).toBe("Snapshots 5–12 · 8 snapshots");
  });

  it("shows a reversed range in its playing order", () => {
    expect(describe_(12, 5)).toBe("Snapshots 12–5 · 8 snapshots");
  });

  it("reports full-bar expansion and counts only the included marker types", () => {
    expect(describe_(5, 12, { includeBars: true }))
      .toBe("Snapshots 5–12 expanded to 4–15 · 12 snapshots · 2 bars");
    expect(describe_(5, 12, { includeBars: true, includeRepeats: true, includeTempi: true }))
      .toBe("Snapshots 5–12 expanded to 4–15 · 12 snapshots · 2 bars · 1 repeat · 3 tempi");
    expect(describe_(12, 5, { includeBars: true }))
      .toBe("Snapshots 12–5 expanded to 15–4 · 12 snapshots · 2 bars");
  });

  it("counts an included marker type even when the range has none", () => {
    expect(describe_(2, 3, { includeRepeats: true })).toBe("Snapshots 2–3 · 2 snapshots · 0 repeats");
  });

  it.each([[5, 12], [12, 5]])("counts what Copy takes for %i–%i", (startPosition, endPosition) => {
    const include = { includeBars: true, includeRepeats: true, includeTempi: true };
    const range = resolveSnapshotCopyRange({ snapshots, bars, startPosition, endPosition, includeBars: true });
    const counts = inspectSnapshotSelection(range, { bars, tempi, repeats, snapshots, ...include });
    const block = buildSnapshotCopyBlock({ snapshots, bars, tempi, repeats, startPosition, endPosition, ...include });
    expect(block.snapshots).toHaveLength(counts.snapshots);
    expect(block.bars).toHaveLength(counts.bars);
    expect(block.repeats).toHaveLength(counts.repeats * 2);
    // Tempi too: Copy adds the tempo in force where the range starts.
    expect(block.tempi).toHaveLength(counts.tempi);
  });

  it("counts the tempo Copy adds at a range start with no stored tempo marker", () => {
    expect(describe_(10, 12, { includeTempi: true })).toBe("Snapshots 10–12 · 3 snapshots · 1 tempo");
  });

  it("lists transformations compactly, in a fixed order", () => {
    expect(describeTransformations({})).toEqual([]);
    expect(describeTransformations({
      reversed: true, transposition: "3/2", snap: true, articulation: "arpeggiate",
      resetNoteOffsets: true, deleteMarkers: true, addMeter: { numerator: 3, denominator: 4 },
    }).join(" · ")).toBe(
      "reversed · transposed 3/2 · snapped to tuning · arpeggiated · offsets reset · markers removed · 3/4 bars added");
  });

  it("describes a copy by its size, transformations and included markers", () => {
    const include = { includeBars: true, includeRepeats: true, includeTempi: true };
    const block = buildSnapshotCopyBlock({ snapshots, bars, tempi, repeats, startPosition: 12, endPosition: 5,
      ...include, transposition: "3/2" });
    expect(describeClipboard(block, { transposition: "3/2" }))
      .toBe("15–4 · 12 snapshots · reversed · transposed 3/2 · 2 bars · 1 repeat · 3 tempi");
  });
});
