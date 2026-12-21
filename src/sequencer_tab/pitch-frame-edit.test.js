import { moveSnapshotRangeInWorkspace, buildSnapshotCopyBlock } from "./snapshot-workspace-runtime.js";
import { describe, expect, it } from "vitest";
import { applySequencePitchFrameEdit } from "./pitch-frame-edit.js";

import { restoreEventPitchLabelInSnapshot, updateEventFieldInSnapshot } from "./sequence-mutations.js";

const frame = {
  id: "frame-1",
  referenceLabel: "A4",
  referenceFrequency: 440,
  referenceInterval: "1/1",
  hejiAnchorLabel: "*nA",
  hejiAnchorInterval: "1/1",
};
const otherFrame = { ...frame, id: "frame-2", referenceFrequency: 441 };
const mc = (hz) => 69 + 12 * Math.log2(hz / 440);

function snapshotsFixture() {
  return [
    {
      id: 1,
      pitchFrame: frame,
      notes: [
        {
          id: 1,
          midicents: mc(440),
          ratioText: "1/1",
          hejiName: "A4",
          rationalContext: { version: 1, midiCentsOffset: 6900 },
        },
        { id: 2, midicents: mc(660), ratioText: "3/2", hejiName: "E5" },
      ],
    },
    {
      id: 2,
      pitchFrame: frame,
      notes: [{ id: 3, midicents: mc(550), ratioText: "5/4", hejiName: "C" + "5" }],
    },
    { id: 3, pitchFrame: otherFrame, notes: [{ id: 4, midicents: mc(441) }] },
  ];
}

describe("sequence pitch frame edits", () => {
  it("transposes every note of the frame's run and keeps spellings", () => {
    const result = applySequencePitchFrameEdit(snapshotsFixture(), 0, "referenceFrequency", "392");
    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual([1, 2]);
    expect(result.frame).toMatchObject({ referenceFrequency: 392, referenceLabel: "G4" });
    const [first, second] = result.snapshots;
    expect(first.notes[0].midicents).toBeCloseTo(mc(392), 9);
    expect(first.notes[1].midicents).toBeCloseTo(mc(588), 9);
    expect(second.notes[0].midicents).toBeCloseTo(mc(490), 9);
    expect(first.notes.map((note) => note.hejiName)).toEqual(["A4", "E5"]);
    expect(first.notes[0].ratioText).toBe("1/1");
    expect(first.notes[0].rationalContext.midiCentsOffset).toBeCloseTo(
      6900 + 1200 * Math.log2(392 / 440),
      9,
    );
    expect(first.pitchFrame).toBe(result.frame);
  });

  it("respells existing pitches when the HEJI Anchor spelling changes", () => {
    const result = applySequencePitchFrameEdit(snapshotsFixture(), 0, "hejiAnchorLabel", "Bb");
    const [first] = result.snapshots;
    expect(result.frame.hejiAnchorLabel).not.toBe(frame.hejiAnchorLabel);
    expect(first.notes[0].midicents).toBe(mc(440));
    expect(first.notes[0].hejiName).toMatch(/B4$/u);
    expect(first.notes[0].hejiName).not.toBe("A4");
    expect(first.notes[1].hejiName).toMatch(/F5$/u);
  });

  it("repositions the anchor when its ratio changes, keeping pitches", () => {
    const result = applySequencePitchFrameEdit(
      snapshotsFixture(),
      0,
      "hejiAnchorInterval",
      "11/6",
    );
    const [first] = result.snapshots;
    expect(first.notes[0].midicents).toBe(mc(440));
    // The anchor A now sounds at 440 · 11/6 ≈ 806.7 Hz (A5), so 1/1 = A5 · 6/11
    // is B4 with the 11-limit lowering arrow.
    expect(first.notes[0].hejiName).toBe("B4");
    const cents = applySequencePitchFrameEdit(snapshotsFixture(), 0, "hejiAnchorInterval", "50.0");
    expect(cents.snapshots[0].notes[0].hejiName).toMatch(/[−+]\d+(\.\d+)?$/u);
  });

  it("rejects invalid or unchanged values", () => {
    expect(applySequencePitchFrameEdit(snapshotsFixture(), 0, "referenceFrequency", "0")).toBeNull();
    expect(applySequencePitchFrameEdit(snapshotsFixture(), 0, "referenceFrequency", "440")).toBeNull();
    expect(applySequencePitchFrameEdit(snapshotsFixture(), 0, "hejiAnchorLabel", "xyz")).toBeNull();
    expect(applySequencePitchFrameEdit(snapshotsFixture(), 0, "referenceLabel", "G4")).toBeNull();
    expect(applySequencePitchFrameEdit(snapshotsFixture(), 0, "referenceInterval", "x")).toBeNull();
  });

  it("transposes when the Reference Ratio changes, keeping ratios and spellings", () => {
    const result = applySequencePitchFrameEdit(snapshotsFixture(), 0, "referenceInterval", "3/2");
    const [first] = result.snapshots;
    expect(result.frame.referenceInterval).toBe("3/2");
    // 440 Hz is now 3/2, so 1/1 sounds at 293.33 Hz.
    expect(first.notes[0].midicents).toBeCloseTo(mc(440 / 1.5), 9);
    expect(first.notes[1].midicents).toBeCloseTo(mc(440), 9);
    expect(first.notes[0].ratioText).toBe("1/1");
    expect(first.notes.map((note) => note.hejiName)).toEqual(["\uE261A3", "\uE261E4"]);
  });

  it("moves name octaves with the register when the reference drops an octave", () => {
    const result = applySequencePitchFrameEdit(snapshotsFixture(), 0, "referenceFrequency", "220");
    expect(result.snapshots[0].notes.map((note) => note.hejiName)).toEqual([
      "\uE261A3",
      "\uE261E4",
    ]);
  });
});

describe("recurring pitch frames", () => {
  const regionFrame = (id, referenceFrequency) => ({ ...frame, id, referenceFrequency });
  const abaSnapshots = (ids) => [
    { id: 1, pitchFrameId: ids[0], pitchFrame: regionFrame(ids[0], 440), notes: [{ id: 1, midicents: 69 }] },
    { id: 2, pitchFrameId: ids[1], pitchFrame: regionFrame(ids[1], 441), notes: [{ id: 2, midicents: 69 }] },
    { id: 3, pitchFrameId: ids[2], pitchFrame: regionFrame(ids[2], 440), notes: [{ id: 3, midicents: 69 }] },
  ];
  const applyEdit = (snapshots, edit) =>
    snapshots.map((snapshot) => {
      const update = edit.snapshots.find((candidate) => candidate.id === snapshot.id);
      return update ? { ...snapshot, ...update } : snapshot;
    });

  it.each([
    [["frame-1", "frame-2", "frame-1"]],
    [["frame-1", "frame-1", "frame-1"]],
    [["frame-3", "frame-1", "frame-3"]],
    [["frame-1", "frame-3", "frame-1"]],
  ])("editing only the last A of A–B–A survives export and reload (%j)", async (ids) => {
    const { buildSequencePitchFrameRegistry, hydrateSequencePitchFrames } = await import(
      "./pitch-frame.js"
    );
    const edit = applySequencePitchFrameEdit(abaSnapshots(ids), 2, "referenceFrequency", "442");
    expect(edit.snapshots.map((snapshot) => snapshot.id)).toEqual([3]);
    const edited = applyEdit(abaSnapshots(ids), edit);
    expect(edited[2].pitchFrame.id).not.toBe(edited[0].pitchFrame.id);
    const registry = buildSequencePitchFrameRegistry(edited);
    expect(new Set(registry.pitchFrames.map((entry) => entry.id)).size).toBe(3);
    const reloaded = hydrateSequencePitchFrames(registry.snapshots, registry.pitchFrames);
    expect(reloaded.map((snapshot) => snapshot.pitchFrame.referenceFrequency)).toEqual([
      440, 441, 442,
    ]);
  });

  it("joins an identical frame elsewhere instead of inventing a new one", () => {
    const edit = applySequencePitchFrameEdit(
      abaSnapshots(["frame-1", "frame-2", "frame-1"]),
      1,
      "referenceFrequency",
      "440",
    );
    expect(edit.frame.id).toBe("frame-1");
  });
});

it.each([
  ["referenceFrequency", "220", 57],
  ["hejiAnchorLabel", "Bb", 69],
])("restores the original spelling in the edited %s frame", (field, value, pitch) => {
  const snapshot = snapshotsFixture()[0];
  const note = { ...snapshot.notes[0], id: "a" };
  snapshot.notes = [{ ...note, displayLabel: note.hejiName }];
  snapshot.notes = updateEventFieldInSnapshot(snapshot, note.id, "scalaInterval", "3/2");
  expect(snapshot.notes[0].originalDisplayLabel).toBe(note.hejiName);
  const [changed] = applySequencePitchFrameEdit([snapshot], 0, field, value).snapshots;
  const [restored] = restoreEventPitchLabelInSnapshot(changed, note.id);
  expect(restored.midicents).toBeCloseTo(pitch);
  expect(restored.hejiName).not.toBe(note.hejiName);
  expect(restored.displayLabel).toBe(restored.hejiName);
});

it("preserves a custom label across respelling and pitch restoration", () => {
  const snapshot = snapshotsFixture()[0];
  snapshot.notes = [{ ...snapshot.notes[0], id: "a", displayLabel: "Pedal" }];
  snapshot.notes = updateEventFieldInSnapshot(snapshot, "a", "scalaInterval", "3/2");
  const [changed] = applySequencePitchFrameEdit([snapshot], 0, "hejiAnchorLabel", "Bb").snapshots;
  expect(restoreEventPitchLabelInSnapshot(changed, "a")[0].displayLabel).toBe("Pedal");
});

it("transposes even when replacing a legacy cents reference, then preserves that pitch on anchor edits", () => {
  const legacy = { ...otherFrame, referenceInterval: String(1200 * Math.log2(215 / 128)), hejiAnchorLabel: "*nC" };
  const snapshots = [{ id: 1, pitchFrame: legacy, notes: [{ midicents: mc(441), ratioText: "27/16" }] }];
  const moved = applySequencePitchFrameEdit(snapshots, 0, "referenceInterval", "27/16");
  const named = applySequencePitchFrameEdit(moved.snapshots, 0, "hejiAnchorLabel", "*nA");
  const anchored = applySequencePitchFrameEdit(named.snapshots, 0, "hejiAnchorInterval", "27/16");
  expect(anchored.snapshots[0].notes[0].midicents).toBeCloseTo(mc(441 * 215 / 216), 9);
});

describe("transposing a passage", () => {
  const score = [1,2,3].map(id => ({ id, pitchFrame: frame, pitchFrameId: frame.id,
    notes: [{ midicents: 69, originalMidicents: 69, scalaInterval: "1/1", hejiName: "*nA4" }] }));
  it("keeps exact ratios and restores the original reference outside the selection", () => {
    const result = moveSnapshotRangeInWorkspace({ snapshots: score, startPosition: 2, endPosition: 2,
      insertionPosition: 2, transposition: "3/2" });
    const [before, middle, after] = result.snapshots;
    expect(before).toBe(score[0]);
    expect(after).toBe(score[2]);
    expect(middle.pitchFrameId).not.toBe(frame.id);
    expect(middle.pitchFrame).toMatchObject({ referenceInterval: "2/3", hejiAnchorInterval: "2/3" });
    expect(middle.notes[0].hejiName).toContain("E");
    expect(middle.notes[0].midicents).toBeCloseTo(mc(660), 9);
    expect(middle.notes[0].originalMidicents).toBeCloseTo(mc(660), 9);
  });
  it("shifts frequency for cents and preserves ratios within the reference", () => {
    const block = buildSnapshotCopyBlock({ snapshots: score, transposition: "-50.0" });
    expect(block.snapshots[0].pitchFrame.referenceFrequency).toBeCloseTo(440 * 2 ** (-50 / 1200));
    expect(block.snapshots[0].pitchFrame.referenceInterval).toBe("1/1");
    expect(block.snapshots[0].notes[0].midicents).toBeCloseTo(68.5);
    expect(score[0].notes[0].midicents).toBe(69);
  });
});
