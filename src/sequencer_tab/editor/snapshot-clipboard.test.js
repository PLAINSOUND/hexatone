import { describe, expect, it } from "vitest";
import { insertSnapshotCopyBlock } from "../snapshot-workspace-runtime.js";
import { captureClipboardLink, clipboardLinkHolds, prepareClipboardBlock } from "./snapshot-clipboard.js";

const snapshots = [1, 2, 3, 4].map(id => ({ id, length: 1, notes: [{ id: `n${id}`, midicents: 60 + id }] }));
const settings = (extra = {}) => ({
  reversed: false, includeBars: false, includeTempi: false, includeRepeats: false,
  resetNoteOffsets: false, articulation: null, addMeter: null, deleteMarkers: false,
  transposition: null, snap: false, ...extra,
});

describe("Copy & Insert clipboard", () => {
  it("prepares each change from the kept score, so transpositions never accumulate", () => {
    const link = captureClipboardLink({ snapshots, lower: 2, upper: 3 });
    const first = prepareClipboardBlock(link, settings({ transposition: "100.0" }));
    const second = prepareClipboardBlock(link, settings({ transposition: "100.0" }));
    expect(first.snapshots.map(s => s.notes[0].midicents)).toEqual([63, 64]);
    expect(second.snapshots.map(s => s.notes[0].midicents)).toEqual([63, 64]);
    expect(snapshots[1].notes[0].midicents).toBe(62);
  });

  it("reverses from the kept range, and not a single snapshot", () => {
    const link = captureClipboardLink({ snapshots, lower: 2, upper: 4 });
    expect(prepareClipboardBlock(link, settings({ reversed: true })).snapshots.map(s => s.id))
      .toEqual([4, 3, 2]);
    const single = captureClipboardLink({ snapshots, lower: 2, upper: 2 });
    expect(prepareClipboardBlock(single, settings({ reversed: true })).range.reversed).toBe(false);
  });

  const markers = { bars: [], tempi: [], repeats: [] };
  const score = (rows = snapshots) => ({ snapshots: rows, ...markers });

  it("keeps the score from Copy; an edit in the copied range unlinks it", () => {
    const link = captureClipboardLink({ ...score(), lower: 1, upper: 1 });
    const edited = snapshots.map(s => (s.id === 1 ? { ...s, notes: [] } : s));
    expect(clipboardLinkHolds(link, score(edited), 1, 1)).toBe(false);
    expect(prepareClipboardBlock(link, settings()).snapshots[0].notes).toHaveLength(1);
  });

  it("holds while the selection covers the copied snapshots, by ID", () => {
    const link = captureClipboardLink({ ...score(), lower: 2, upper: 3 });
    expect(clipboardLinkHolds(link, score(), 2, 3)).toBe(true);
    expect(clipboardLinkHolds(link, score(), 2, 4)).toBe(false);
    // Same numbers after an insert before them cover other snapshots.
    expect(clipboardLinkHolds(link, score([{ id: 9, notes: [] }, ...snapshots]), 2, 3)).toBe(false);
    expect(clipboardLinkHolds(link, score(), null, null)).toBe(false);
  });

  it("ignores edits outside the copied span, but not inside a full-bar expansion", () => {
    const link = captureClipboardLink({ ...score(), lower: 2, upper: 2 });
    const editAt = position => snapshots.map((s, i) => (i === position - 1 ? { ...s } : s));
    expect(clipboardLinkHolds(link, score(editAt(4)), 2, 2)).toBe(true);
    expect(clipboardLinkHolds(link, score(editAt(3)), 2, 2, { startPosition: 1, endPosition: 3 })).toBe(false);
  });

  it("unlinks when markers are edited", () => {
    const link = captureClipboardLink({ ...score(), lower: 2, upper: 2 });
    expect(clipboardLinkHolds(link, { ...score(), bars: [{ id: 1, position: 3 }] }, 2, 2)).toBe(false);
  });

  it("stays linked through a marker edit that does not change what Copy takes", () => {
    const tempi = [{ id: 1, position: 1, bpm: 60 }, { id: 2, position: 4, bpm: 90 }];
    const link = captureClipboardLink({ ...score(), tempi, lower: 1, upper: 2 });
    // Later in the score: the copy is unchanged.
    const later = [tempi[0], { ...tempi[1], bpm: 100 }];
    expect(clipboardLinkHolds(link, { ...score(), tempi: later }, 1, 2)).toBe(true);
    // In force in the copied range: Copy would take another tempo.
    const inRange = [{ ...tempi[0], bpm: 72 }, tempi[1]];
    expect(clipboardLinkHolds(link, { ...score(), tempi: inRange }, 1, 2)).toBe(false);
    // A ramp into the range's end now cuts it.
    const ramp = [tempi[0], { ...tempi[1], mode: "gradual" }];
    expect(clipboardLinkHolds(link, { ...score(), tempi: ramp }, 1, 2)).toBe(false);
  });

  it("cannot snap without the tuning captured at Copy", () => {
    const link = captureClipboardLink({ snapshots, lower: 1, upper: 1 });
    expect(prepareClipboardBlock(link, settings({ snap: true }))).toBeNull();
  });

  it("can be inserted repeatedly: fresh IDs and objects each time, the copy unchanged", () => {
    const link = captureClipboardLink({ snapshots, lower: 2, upper: 3 });
    const block = prepareClipboardBlock(link, settings());
    const before = JSON.stringify(block);
    const once = insertSnapshotCopyBlock({ snapshots, block, insertionPosition: 5, nextSnapshotId: 5 });
    const twice = insertSnapshotCopyBlock({ ...once, block, insertionPosition: 7,
      nextSnapshotId: 7 });
    const inserted = twice.snapshots.slice(4);
    expect(new Set(twice.snapshots.map(row => row.id)).size).toBe(8);
    expect(inserted[0]).not.toBe(inserted[2]);
    expect(inserted[0].notes[0]).not.toBe(inserted[2].notes[0]);
    expect(JSON.stringify(block)).toBe(before);
  });

  it("holds for a score without marker arrays", () => {
    const link = captureClipboardLink({ snapshots, lower: 1, upper: 2 });
    expect(clipboardLinkHolds(link, { snapshots }, 1, 2)).toBe(true);
  });
});
