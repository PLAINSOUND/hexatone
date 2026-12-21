import { removeRangeMarkers } from "./editor/structure-editing.js";
import { describe, expect, it } from "vitest";

import {
  appendSnapshotToWorkspace,
  updateSnapshotsInWorkspace,
  buildSnapshotCopyBlock,
  buildClearedSequenceWorkspaceState,
  deleteSnapshotRangeFromWorkspace,
  deleteSnapshotFromWorkspace,
  duplicateSnapshotInWorkspace,
  insertSnapshotCopyBlock,
  moveSnapshotInWorkspace,
  moveSnapshotRangeInWorkspace,
  resolveSnapshotCopyRange,
  resetSnapshotDescriptionInWorkspace,
  updateSnapshotInWorkspace,
} from "./snapshot-workspace-runtime.js";

describe("snapshot workspace runtime", () => {
  it("appends empty snapshots together, preserving existing bars and selecting the last rest", () => {
    const result = appendSnapshotToWorkspace({
      count: 3, nextSnapshotId: 7, nextBarId: 4,
      sequenceBars: [{ id: 4, position: 1, numerator: 3, denominator: 8 }],
    });
    expect(result.snapshots.map(s => s.id)).toEqual([7, 8, 9]);
    expect(result.snapshots[0].notes).not.toBe(result.snapshots[1].notes);
    expect(result.bars.map(b => b.position)).toEqual([1, 2, 3]);
    expect(result.ids).toEqual({ snapshotId: 9, barId: 6 });
    expect(result.selectedSnapshotId).toBe(9);
    expect(appendSnapshotToWorkspace({ count: 3, sequenceAutoCreateBars: false }).bars).toEqual([]);
  });

  it("appends a snapshot and auto-creates a matching bar when needed", () => {
    const result = appendSnapshotToWorkspace({
      snapshots: [{ id: 1, length: 1, description: "a", descriptionManual: false, notes: [] }],
      notes: [{ midicents: 6900 }],
      snapshotLabelMode: "proportion",
      sequenceAutoCreateBars: true,
      sequenceBars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
      nextSnapshotId: 2,
      nextBarId: 1,
    });

    expect(result.snapshots.at(-1)).toMatchObject({
      id: 2,
      descriptionManual: false,
    });
    expect(result.bars.at(-1)).toEqual({
      id: 2,
      position: 2,
      numerator: 4,
      denominator: 4,
    });
    expect(result.ids).toEqual({ snapshotId: 2, barId: 2 });
  });

  it("gives captured notes HEJI names from the snapshot's pitch frame", () => {
    const pitchFrame = {
      id: "frame-1",
      referenceLabel: "B3",
      referenceFrequency: 240,
      referenceInterval: "1/1",
      hejiAnchorLabel: "A",
      hejiAnchorInterval: "11/6",
    };
    const result = appendSnapshotToWorkspace({
      notes: [
        { midicents: 69 + 12 * Math.log2(80 / 440), ratioText: "1/3", displayLabel: "16°" },
        { midicents: 69 + 12 * Math.log2(440 / 440), ratioText: "11/6", displayLabel: "A" },
      ],
      nextSnapshotId: 1,
      pitchFrame,
    });
    expect(result.snapshots[0].notes.map((note) => note.hejiName)).toEqual([
      "\uE2E2E2",
      "\uE261A4",
    ]);
    expect(result.snapshots[0].notes[0].displayLabel).toBe("16°");
  });

  it("applies several snapshot updates in one pass", () => {
    const untouched = { id: 2, notes: [{ midicents: 60 }], description: "x", descriptionManual: false };
    const next = updateSnapshotsInWorkspace({
      snapshots: [
        { id: 1, notes: [], description: "", descriptionManual: false },
        untouched,
        { id: 3, notes: [], description: "", descriptionManual: true },
      ],
      updates: [
        { id: 1, updates: { notes: [{ midicents: 69 }] } },
        { id: 3, updates: { notes: [{ midicents: 71 }] } },
      ],
    });
    expect(next[0].notes).toEqual([{ midicents: 69 }]);
    expect(next[0].description).not.toBe("");
    expect(next[1]).toBe(untouched);
    expect(next[2].description).toBe("");
  });

  it("appends a snapshot without creating a bar when automatic bars are disabled", () => {
    const existingBars = [{ id: 1, position: 1, numerator: 3, denominator: 4 }];
    const result = appendSnapshotToWorkspace({
      snapshots: [
        {
          id: 1,
          length: 1,
          description: "a",
          descriptionManual: false,
          notes: [],
        },
      ],
      notes: [{ midicents: 6900 }],
      sequenceAutoCreateBars: false,
      sequenceBars: existingBars,
      nextSnapshotId: 2,
      nextBarId: 1,
    });

    expect(result.snapshots).toHaveLength(2);
    expect(result.bars).toBe(existingBars);
    expect(result.ids).toEqual({ snapshotId: 2, barId: 1 });
  });

  it("deletes a snapshot and shifts structural markers", () => {
    const result = deleteSnapshotFromWorkspace({
      snapshots: [{ id: 1 }, { id: 2 }, { id: 3 }],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 3, numerator: 4, denominator: 4 },
      ],
      tempi: [{ id: 1, position: 3, bpm: 72 }],
      repeats: [{ id: 1, position: 2.5, kind: "end", repeatCount: 2 }],
      snapshotId: 2,
      selectedSnapshotId: 2,
      selectedSnapshotMarker: { snapshotId: 2, time: 0 },
    });

    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual([1, 3]);
    expect(result.bars.map((bar) => bar.position)).toEqual([1, 2]);
    expect(result.tempi.map((tempo) => tempo.position)).toEqual([2]);
    expect(result.repeats.map((repeat) => repeat.position)).toEqual([2]);
    expect(result.selectedSnapshotId).toBe(3);
    expect(result.selectedSnapshotMarker).toBeNull();
  });

  it("builds the cleared workspace state", () => {
    expect(buildClearedSequenceWorkspaceState()).toEqual({
      snapshots: [],
      selectedSnapshotId: null,
      selectedSnapshotMarker: null,
      bars: [],
      tempi: [],
      repeats: [],
      ids: {
        snapshotId: 0,
        barId: 0,
      },
      activeSequenceSource: "",
      activeSequenceBuiltInName: "",
      activeSequenceName: "",
      activeSequenceSavedName: "",
      activeSequenceDescription: "",
      manualArpeggiation: {
        mode: "off",
        styleId: "positional",
        initialSpreadMs: 2000,
        spreadVariation: 0.3,
        timingVariation: 0.5,
        decayMode: "timed",
        decayMs: 500,
        decayVariation: 0.3,
        styleParameters: {},
      },
    });
  });

  it("moves and duplicates snapshots while keeping ids stable", () => {
    const moved = moveSnapshotInWorkspace({
      snapshots: [{ id: 1 }, { id: 2 }, { id: 3 }],
      fromId: 1,
      toId: 3,
      side: "after",
    });
    expect(moved.map((snapshot) => snapshot.id)).toEqual([2, 3, 1]);

    const duplicated = duplicateSnapshotInWorkspace({
      snapshots: [
        { id: 1, length: 1, notes: [] },
        { id: 2, length: 1, notes: [] },
      ],
      bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
      tempi: [{ id: 1, position: 2, bpm: 60 }],
      repeats: [{ id: 1, position: 2, kind: "end", repeatCount: 2 }],
      fromId: 1,
      toId: 2,
      side: "before",
      nextSnapshotId: 3,
    });
    expect(duplicated.snapshots.map((snapshot) => snapshot.id)).toEqual([1, 3, 2]);
    expect(duplicated.bars.map((bar) => bar.position)).toEqual([1]);
    expect(duplicated.tempi.map((tempo) => tempo.position)).toEqual([3]);
    expect(duplicated.repeats.map((repeat) => repeat.position)).toEqual([3]);
    expect(duplicated.ids.snapshotId).toBe(3);
  });

  it("updates and resets derived descriptions", () => {
    const snapshots = [
      {
        id: 1,
        length: 1,
        description: "old",
        descriptionManual: false,
        notes: [{ midicents: 6900 }],
      },
    ];
    const updated = updateSnapshotInWorkspace({
      snapshots,
      snapshotId: 1,
      updates: { description: "manual" },
      snapshotLabelMode: "proportion",
    });
    expect(updated[0]).toMatchObject({
      description: "manual",
      descriptionManual: true,
    });

    const reset = resetSnapshotDescriptionInWorkspace({
      snapshots: updated,
      snapshotId: 1,
      snapshotLabelMode: "proportion",
    });
    expect(reset[0].descriptionManual).toBe(false);
  });

  it("deletes the exact tail range, including with bars or an oversized endpoint", () => {
    const snapshots = Array.from({ length: 277 }, (_, index) => ({ id: index + 1, length: 1, notes: [] }));
    for (const endPosition of [277, 999]) {
      for (const includeBars of [false, true]) {
        const result = deleteSnapshotRangeFromWorkspace({
          snapshots,
          bars: [{ id: 1, position: 1 }, { id: 2, position: 200 }],
          startPosition: 148, endPosition, includeBars,
        });
        expect(result.snapshots).toHaveLength(147);
        expect(result.snapshots.at(-1).id).toBe(147);
        expect(result.range).toMatchObject({ startPosition: 148, endPosition: 277, length: 130 });
      }
    }
  });

  it("expands a copied snapshot range to full bar boundaries when requested", () => {
    const range = resolveSnapshotCopyRange({
      snapshots: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 3, numerator: 3, denominator: 2 },
        { id: 3, position: 5, numerator: 5, denominator: 4 },
      ],
      startPosition: 2,
      endPosition: 4,
      includeBars: true,
    });

    expect(range).toMatchObject({
      startPosition: 1,
      endPosition: 4,
      length: 4,
      includeBars: true,
    });
  });

  it("builds a copied block with expanded bars, optional markers, and reset note offsets", () => {
    const block = buildSnapshotCopyBlock({
      snapshots: [
        {
          id: 1,
          length: 1,
          description: "a",
          notes: [
            {
              id: "n1",
              start: 0.25,
              end: 0.75,
              startFractionDenominator: 4,
              endFractionDenominator: 4,
            },
          ],
        },
        {
          id: 2,
          length: 1,
          description: "b",
          notes: [
            {
              id: "n2",
              start: 0.5,
              end: 0.9,
              startFractionDenominator: 6,
              endFractionDenominator: 6,
            },
          ],
        },
        { id: 3, length: 1, description: "c", notes: [] },
        { id: 4, length: 1, description: "d", notes: [] },
      ],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 3, numerator: 3, denominator: 2 },
      ],
      tempi: [{ id: 1, position: 2.5, bpm: 72 }],
      repeats: [{ id: 1, position: 3, kind: "end", repeatCount: 2 }],
      startPosition: 2,
      endPosition: 3,
      includeBars: true,
      includeTempi: true,
      includeRepeats: true,
      resetNoteOffsets: true,
    });

    expect(block?.range).toMatchObject({ startPosition: 1, endPosition: 4 });
    expect(block?.snapshots).toHaveLength(4);
    expect(block?.snapshots[0].notes[0]).toMatchObject({
      start: 0,
      end: 1,
      startFractionDenominator: 1,
      endFractionDenominator: 1,
    });
    expect(block?.bars.map((bar) => bar.position)).toEqual([1, 3]);
    expect(block?.tempi.map((tempo) => tempo.position)).toEqual([1, 2.5]);
    expect(block?.repeats).toEqual([]);
  });

  it("sets articulation across a selected snapshot range while preserving trigger styles", () => {
    const snapshots = [
      {
        id: 1,
        manualTrigger: { articulation: "chord", styleId: "one", styleParameters: { a: 1 } },
      },
      {
        id: 2,
        manualTrigger: { articulation: "chord", styleId: "two", styleParameters: { b: 2 } },
      },
      { id: 3, manualTrigger: { articulation: "chord", styleId: "three", styleParameters: null } },
    ];

    const result = moveSnapshotRangeInWorkspace({
      snapshots,
      startPosition: 1,
      endPosition: 2,
      articulation: "arpeggiate",
    });

    expect(result.error).toBeNull();
    expect(result.snapshots[0].manualTrigger).toEqual({
      articulation: "arpeggiate",
      styleId: "one",
      styleParameters: { a: 1 },
    });
    expect(result.snapshots[1].manualTrigger).toEqual({
      articulation: "arpeggiate",
      styleId: "two",
      styleParameters: { b: 2 },
    });
    expect(result.snapshots[2]).toBe(snapshots[2]);
  });

  it("inserts a snapshot-only copied block and shifts later markers by its length", () => {
    const block = buildSnapshotCopyBlock({
      snapshots: [
        { id: 1, length: 1, description: "a", notes: [] },
        { id: 2, length: 1, description: "b", notes: [] },
        { id: 3, length: 1, description: "c", notes: [] },
      ],
      startPosition: 1,
      endPosition: 2,
    });

    const result = insertSnapshotCopyBlock({
      snapshots: [{ id: 10 }, { id: 11 }, { id: 12 }],
      bars: [{ id: 1, position: 2, numerator: 4, denominator: 4 }],
      tempi: [{ id: 1, position: 3, bpm: 60 }],
      repeats: [{ id: 1, position: 2.5, kind: "start", repeatCount: null }],
      block,
      insertionPosition: 2,
      nextSnapshotId: 20,
      nextBarId: 1,
    });

    expect(result.error).toBeNull();
    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual([10, 20, 21, 11, 12]);
    expect(result.bars.map((bar) => bar.position)).toEqual([4]);
    expect(result.tempi.map((tempo) => tempo.position)).toEqual([5]);
    expect(result.repeats.map((repeat) => repeat.position)).toEqual([4.5]);
    expect(result.selectedSnapshotId).toBe(20);
  });

  it("moves a copied range to the right while preserving identities and correcting marker positions", () => {
    const result = moveSnapshotRangeInWorkspace({
      snapshots: [1, 2, 3, 4, 5, 6].map((id) => ({ id, description: String(id), notes: [] })),
      bars: [
        { id: 10, position: 1, numerator: 4, denominator: 4 },
        { id: 11, position: 2, numerator: 3, denominator: 4 },
        { id: 12, position: 4, numerator: 5, denominator: 4 },
        { id: 13, position: 6, numerator: 2, denominator: 4 },
      ],
      tempi: [
        { id: 20, position: 2.5, bpm: 72 },
        { id: 21, position: 4.5, bpm: 90 },
      ],
      repeats: [
        { id: 30, position: 3, kind: "end", repeatCount: 2 },
        { id: 31, position: 5, kind: "start", repeatCount: null },
      ],
      startPosition: 2,
      endPosition: 3,
      insertionPosition: 6,
      includeBars: true,
      includeTempi: true,
      includeRepeats: true,
      nextSnapshotId: 7,
      nextBarId: 13,
    });

    expect(result.error).toBeNull();
    expect(result.changed).toBe(true);
    expect(result.insertionPosition).toBe(4);
    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual([1, 4, 5, 2, 3, 6]);
    expect(result.bars.map(({ id, position }) => ({ id, position }))).toEqual([
      { id: 10, position: 1 },
      { id: 12, position: 2 },
      { id: 11, position: 4 },
      { id: 13, position: 6 },
    ]);
    expect(result.tempi.map(({ id, position }) => ({ id, position }))).toEqual([
      { id: 21, position: 2.5 },
      { id: 22, position: 4 },
      { id: 20, position: 4.5 },
      { id: 23, position: 6 },
    ]);
    expect(result.repeats.map(({ id, position }) => ({ id, position }))).toEqual([
      { id: 30, position: 2 },
      { id: 31, position: 3 },
    ]);
    expect(result.selectedSnapshotId).toBe(2);
  });

  it("moves a copied range to the left and treats destinations within it as unchanged", () => {
    const workspace = {
      snapshots: [1, 2, 3, 4, 5].map((id) => ({ id, notes: [] })),
      bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
      tempi: [{ id: 2, position: 3.5, bpm: 80 }],
      repeats: [{ id: 3, position: 4, kind: "start", repeatCount: null }],
    };
    const moved = moveSnapshotRangeInWorkspace({
      ...workspace,
      startPosition: 4,
      endPosition: 5,
      insertionPosition: 2,
      nextSnapshotId: 6,
      nextBarId: 1,
    });

    expect(moved.snapshots.map((snapshot) => snapshot.id)).toEqual([1, 4, 5, 2, 3]);
    expect(moved.insertionPosition).toBe(2);
    expect(moved.tempi.map((tempo) => tempo.position)).toEqual([5.5]);
    expect(moved.repeats.map((repeat) => repeat.position)).toEqual([6]);

    const unchanged = moveSnapshotRangeInWorkspace({
      ...workspace,
      startPosition: 2,
      endPosition: 3,
      insertionPosition: 3,
      nextSnapshotId: 6,
      nextBarId: 1,
    });
    expect(unchanged.changed).toBe(false);
    expect(unchanged.snapshots).toBe(workspace.snapshots);
    expect(unchanged.insertionPosition).toBe(2);
  });

  it("inserts a bar-bounded copied block with copied bars, tempi, and repeats", () => {
    const block = buildSnapshotCopyBlock({
      snapshots: [
        { id: 1, length: 1, description: "a", notes: [] },
        { id: 2, length: 1, description: "b", notes: [] },
        { id: 3, length: 1, description: "c", notes: [] },
        { id: 4, length: 1, description: "d", notes: [] },
      ],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 3, numerator: 3, denominator: 2 },
      ],
      tempi: [{ id: 5, position: 2, bpm: 90 }],
      repeats: [{ id: 6, position: 3, kind: "end", repeatCount: 2 }],
      startPosition: 1,
      endPosition: 4,
      includeBars: true,
      includeTempi: true,
      includeRepeats: true,
    });

    const result = insertSnapshotCopyBlock({
      snapshots: [{ id: 10 }, { id: 11 }, { id: 12 }, { id: 13 }],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 3, numerator: 3, denominator: 2 },
      ],
      tempi: [{ id: 1, position: 3.5, bpm: 60 }],
      repeats: [{ id: 1, position: 3, kind: "start", repeatCount: null }],
      block,
      insertionPosition: 3,
      nextSnapshotId: 20,
      nextBarId: 2,
    });

    expect(result.error).toBeNull();
    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual([
      10, 11, 20, 21, 22, 23, 12, 13,
    ]);
    expect(result.bars.map((bar) => ({ id: bar.id, position: bar.position }))).toEqual([
      { id: 1, position: 1 },
      { id: 3, position: 3 },
      { id: 4, position: 5 },
      { id: 2, position: 7 },
    ]);
    expect(result.tempi.map((tempo) => tempo.position)).toEqual([3, 4, 7, 7.5]);
    expect(result.repeats.map((repeat) => repeat.position)).toEqual([7]);
    expect(result.ids).toEqual({ snapshotId: 23, barId: 4 });
  });

  it("keeps end repeats and gradual tempi at the insertion point before the inserted block", () => {
    const block = buildSnapshotCopyBlock({
      snapshots: [
        { id: 1, length: 1, description: "a", notes: [] },
        { id: 2, length: 1, description: "b", notes: [] },
      ],
      startPosition: 1,
      endPosition: 2,
    });

    const result = insertSnapshotCopyBlock({
      snapshots: [{ id: 10 }, { id: 11 }, { id: 12 }],
      bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
      tempi: [{ id: 1, position: 2, bpm: 72, beatLength: 1, mode: "gradual" }],
      repeats: [{ id: 1, position: 2, kind: "end", repeatCount: 2 }],
      block,
      insertionPosition: 2,
      nextSnapshotId: 20,
      nextBarId: 1,
    });

    expect(result.tempi.map((tempo) => tempo.position)).toEqual([2]);
    expect(result.repeats.map((repeat) => repeat.position)).toEqual([2]);
  });

  it("bumps bars and immediate tempi at the insertion point to the end of the inserted block", () => {
    const block = buildSnapshotCopyBlock({
      snapshots: [
        { id: 1, length: 1, description: "a", notes: [] },
        { id: 2, length: 1, description: "b", notes: [] },
      ],
      startPosition: 1,
      endPosition: 2,
    });

    const result = insertSnapshotCopyBlock({
      snapshots: [{ id: 10 }, { id: 11 }, { id: 12 }],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 2, numerator: 3, denominator: 4 },
      ],
      tempi: [{ id: 1, position: 2, bpm: 60, beatLength: 1, mode: "immediate" }],
      repeats: [],
      block,
      insertionPosition: 2,
      nextSnapshotId: 20,
      nextBarId: 2,
    });

    expect(result.bars.map((bar) => bar.position)).toEqual([1, 4]);
    expect(result.tempi.map((tempo) => tempo.position)).toEqual([4]);
  });

  it("rejects inserting a bar-bounded block away from a bar boundary", () => {
    const block = buildSnapshotCopyBlock({
      snapshots: [{ id: 1, length: 1, description: "a", notes: [] }],
      bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
      startPosition: 1,
      endPosition: 1,
      includeBars: true,
    });

    const result = insertSnapshotCopyBlock({
      snapshots: [{ id: 10 }, { id: 11 }, { id: 12 }],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 3, numerator: 3, denominator: 2 },
      ],
      block,
      insertionPosition: 2,
      nextSnapshotId: 20,
      nextBarId: 2,
    });

    expect(result.error).toBe("bar-boundary-required");
    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual([10, 11, 12]);
  });

  it("resets note offsets in place across the resolved selection range", () => {
    const result = moveSnapshotRangeInWorkspace({
      insertionPosition: 2, resetNoteOffsets: true,
      snapshots: [
        {
          id: 1,
          notes: [
            {
              id: "a",
              start: 0.25,
              end: 0.75,
              startFractionDenominator: 4,
              endFractionDenominator: 4,
            },
          ],
        },
        {
          id: 2,
          notes: [
            {
              id: "b",
              start: 0.5,
              end: 0.9,
              startFractionDenominator: 6,
              endFractionDenominator: 6,
            },
          ],
        },
        {
          id: 3,
          notes: [
            { id: "c", start: 0.1, end: 1, startFractionDenominator: 8, endFractionDenominator: 1 },
          ],
        },
      ],
      bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
      startPosition: 2,
      endPosition: 3,
    });

    expect(result.error).toBeNull();
    expect(result.snapshots[0].notes[0]).toMatchObject({ start: 0.25, end: 0.75 });
    expect(result.snapshots[1].notes[0]).toMatchObject({
      start: 0,
      end: 1,
      startFractionDenominator: 1,
      endFractionDenominator: 1,
    });
    expect(result.snapshots[2].notes[0]).toMatchObject({
      start: 0,
      end: 1,
      startFractionDenominator: 1,
      endFractionDenominator: 1,
    });
  });

  it("deletes a selected snapshot range and optionally removes structural markers in that range", () => {
    const result = deleteSnapshotRangeFromWorkspace({
      snapshots: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
      bars: [
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 3, numerator: 3, denominator: 4 },
        { id: 3, position: 5, numerator: 5, denominator: 4 },
      ],
      tempi: [
        { id: 1, position: 2.5, bpm: 72 },
        { id: 2, position: 5, bpm: 84 },
      ],
      repeats: [
        { id: 1, position: 3, kind: "start", repeatCount: null },
        { id: 2, position: 4.5, kind: "end", repeatCount: 2 },
      ],
      startPosition: 2,
      endPosition: 4,
      includeBars: true,
      includeTempi: true,
      includeRepeats: false,
      selectedSnapshotId: 3,
      selectedSnapshotMarker: { snapshotId: 4, time: 0 },
    });

    expect(result.error).toBeNull();
    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual([1, 5]);
    expect(result.bars.map((bar) => bar.position)).toEqual([1, 2]);
    expect(result.tempi.map((tempo) => tempo.position)).toEqual([2]);
    expect(result.repeats.map((repeat) => repeat.position)).toEqual([2, 2]);
    expect(result.selectedSnapshotId).toBe(5);
    expect(result.selectedSnapshotMarker).toBeNull();
    expect(result.focus).toEqual({
      kind: "snapshot",
      snapshotIndex: 1,
      snapshotId: 5,
      snapshotCount: 2,
    });
  });

  it("focuses the insertion point and the deletion boundary", () => {
    const inserted = insertSnapshotCopyBlock({
      snapshots: [{ id: 1 }, { id: 2 }],
      block: {
        length: 1,
        snapshots: [{ id: 1 }],
      },
      insertionPosition: 2,
      nextSnapshotId: 3,
    });
    expect(inserted.focus).toEqual({
      kind: "snapshot",
      snapshotIndex: 1,
      snapshotId: 3,
      snapshotCount: 3,
    });

    const deletedMiddle = deleteSnapshotFromWorkspace({
      snapshots: [{ id: 1 }, { id: 2 }, { id: 3 }],
      snapshotId: 2,
    });
    expect(deletedMiddle.focus).toEqual({
      kind: "snapshot",
      snapshotIndex: 1,
      snapshotId: 3,
      snapshotCount: 2,
    });

    const deletedEnd = deleteSnapshotFromWorkspace({
      snapshots: [{ id: 1 }, { id: 2 }],
      snapshotId: 2,
    });
    expect(deletedEnd.focus).toEqual({
      kind: "end",
      snapshotIndex: 1,
      snapshotId: null,
      snapshotCount: 1,
    });
    expect(deletedEnd.selectedSnapshotId).toBeNull();
  });
});

describe("descending snapshot copies", () => {
  const snapshots = Array.from({ length: 7 }, (_, i) => ({
    id: i + 1, notes: [{ id: "n", start: 0.25, end: 0.75, midicents: 60 + i }],
  }));
  it.each([[2, 4], [4, 2]])("deletes only the owned markers of snapshots %i through %i", (startPosition, endPosition) => {
    const source = {
      bars: [1, 2, 4, 5].map(position => ({ position })),
      repeats: [
        { position: 1, kind: "start" }, { position: 2, kind: "end" },
        { position: 2, kind: "start" }, { position: 5, kind: "end", repeatCount: 3 },
        { position: 5, kind: "start" }, { position: 7, kind: "end" },
      ],
      tempi: [
        { position: 2, mode: "gradual" }, { position: 2, mode: "immediate" },
        { position: 3.5, mode: "immediate" },
        { position: 5, mode: "gradual" }, { position: 5, mode: "immediate" },
      ],
    };
    const range = resolveSnapshotCopyRange({ snapshots, startPosition, endPosition });
    const result = removeRangeMarkers(source, range, { bars: true, repeats: true, tempi: true });
    expect(result.bars.map(b => b.position)).toEqual([1, 5]);
    expect(result.repeats).toEqual([...source.repeats.slice(0, 2), ...source.repeats.slice(4)]);
    expect(result.tempi).toEqual([source.tempi[0], source.tempi[4]]);
    const block = buildSnapshotCopyBlock({ snapshots, ...source, startPosition, endPosition, includeRepeats: true });
    expect(block.repeats.map(r => [r.kind, r.position])).toEqual([["start", 1], ["end", 4]]);
    expect(block.repeats[1].repeatCount).toBe(3);
  });

  it("preserves repeats crossing either boundary of a marker deletion", () => {
    const repeats = [
      { position: 1, kind: "start" }, { position: 3, kind: "end" },
      { position: 4, kind: "start" }, { position: 6, kind: "end" },
    ];
    const range = resolveSnapshotCopyRange({ snapshots, startPosition: 2, endPosition: 4 });
    expect(removeRangeMarkers({ repeats }, range, { repeats: true })).toEqual({});
  });

  it("reverses whole bars with their meters and paired repeats including the closing boundary", () => {
    const block = buildSnapshotCopyBlock({
      snapshots, startPosition: 5, endPosition: 3, includeBars: true, includeRepeats: true,
      bars: [1, 2, 4, 7].map((position, i) => ({ id: i + 1, position, numerator: i + 1, denominator: 4 })),
      repeats: [
        { id: 1, position: 2, kind: "start" },
        { id: 2, position: 4, kind: "end", repeatCount: 3 },
        { id: 3, position: 4, kind: "start" },
        { id: 4, position: 7, kind: "end", repeatCount: 5 },
      ],
    });
    expect(block.snapshots.map(s => s.id)).toEqual([6, 5, 4, 3, 2]);
    expect(block.snapshots[0].notes).toEqual(snapshots[5].notes);
    expect(block.snapshots[0].notes).not.toBe(snapshots[5].notes);
    expect(block.bars.map(b => [b.position, b.numerator])).toEqual([[1, 3], [4, 2]]);
    const inserted = insertSnapshotCopyBlock({ snapshots, block, insertionPosition: 8, nextSnapshotId: 8 });
    expect(inserted.repeats.map(r => [r.position, r.kind, r.repeatCount])).toEqual([
      [8, "start", null], [11, "end", 5], [11, "start", null], [13, "end", 3],
    ]);
  });

  it("moves a reverse repeat once and leaves adjacent repeat signs outside the block", () => {
    const moved = moveSnapshotRangeInWorkspace({
      snapshots, startPosition: 4, endPosition: 2, insertionPosition: 8, includeRepeats: true,
      repeats: [
        { id: 1, kind: "start", position: 2 }, { id: 2, kind: "end", position: 5, repeatCount: 4 },
        { id: 3, kind: "start", position: 5 },
      ],
    });
    expect(moved.snapshots.map(row => row.id)).toEqual([1, 5, 6, 7, 4, 3, 2]);
    expect(moved.repeats.map(row => [row.id, row.position])).toEqual([[3, 2], [1, 5], [2, 8]]);
  });

  it("interpolates both ends of a partially selected ramp", () => {
    const block = buildSnapshotCopyBlock({
      snapshots, startPosition: 4, endPosition: 3, includeTempi: true,
      tempi: [{ position: 1, bpm: 60 }, { position: 7, bpm: 120, mode: "gradual" }],
    });
    expect(block.tempi.map(t => [t.position, t.bpm, t.mode])).toEqual([
      [1, 100, "immediate"], [3, 80, "gradual"],
    ]);
  });

  it("retains the preceding tempo when a reversed ramp ends at a jump", () => {
    const block = buildSnapshotCopyBlock({
      snapshots, startPosition: 5, endPosition: 1, includeTempi: true,
      tempi: [{ position: 1, bpm: 80 }, { position: 3, bpm: 60 },
        { position: 6, bpm: 120, mode: "gradual" }],
    });
    expect(block.tempi.map(t => [t.position, t.bpm, t.mode])).toEqual([
      [1, 120, "immediate"], [3.999999, 60, "gradual"], [4, 80, "immediate"],
    ]);
  });

  it("mirrors tempo spans and reverses the gradual target", () => {
    const block = buildSnapshotCopyBlock({
      snapshots, startPosition: 5, endPosition: 2, includeTempi: true,
      tempi: [{ position: 2, bpm: 60 }, { position: 4, bpm: 120, mode: "gradual" },
        { position: 5.5, bpm: 90 }],
    });
    expect(block.tempi.map(t => [t.position, t.bpm, t.mode])).toEqual([
      [1, 90, "immediate"], [1.5, 120, "immediate"], [3, 120, "immediate"], [5, 60, "gradual"],
    ]);
  });
});

describe("bar creation on copied range insertion", () => {
  const snapshots = [1, 2, 3].map(id => ({ id, notes: [] }));
  const bars = [{ id: 8, position: 1, numerator: 3, denominator: 8 }];
  for (const reversed of [false, true]) {
    it.each([
      [true, true, [[1, 3, 8]]],
      [true, false, [[1, 3, 8]]],
      [false, true, []],
      [false, false, []],
    ])(`reverse=${reversed}, include bars=%s, auto-create=%s`, (includeBars, sequenceAutoCreateBars, expected) => {
      const block = buildSnapshotCopyBlock({
        snapshots, bars, startPosition: reversed ? 3 : 1, endPosition: reversed ? 1 : 3, includeBars,
      });
      const result = insertSnapshotCopyBlock({
        snapshots, bars, block, sequenceAutoCreateBars, insertionPosition: 1,
        nextSnapshotId: 4, nextBarId: 8,
      });
      expect(result.bars.map(b => [b.position, b.numerator, b.denominator])).toEqual([
        ...expected, [4, 3, 8],
      ]);
      expect(result.ids.barId).toBe(8 + expected.length);
      expect(new Set(result.bars.map(b => b.id)).size).toBe(result.bars.length);
      expect(block.bars).toHaveLength(includeBars ? 1 : 0);
    });
  }

  it("keeps the exact reversed selection when a barless score receives Include Bars", () => {
    const snapshots = Array.from({ length: 10 }, (_, index) => ({ id: index + 1, notes: [] }));
    const block = buildSnapshotCopyBlock({ snapshots, startPosition: 5, endPosition: 4, includeBars: true });
    expect(block.includeBars).toBe(false);
    expect(block.snapshots.map(snapshot => snapshot.id)).toEqual([5, 4]);
  });

  it("respects an explicitly barless block when Include Bars is on", () => {
    const block = buildSnapshotCopyBlock({ snapshots, includeBars: true });
    const result = insertSnapshotCopyBlock({ block, sequenceAutoCreateBars: true });
    expect(result.bars).toEqual([]);
  });
});

it("applies reversal at the source without moving unchecked markers and preserves IDs", () => {
  const snapshots = [1, 2, 3, 4].map(id => ({ id, notes: [] }));
  const bars = [1, 3, 4].map(position => ({ id: position, position, numerator: 3, denominator: 4 }));
  const tempi = [{ id: 2, position: 2, bpm: 72 }];
  const result = moveSnapshotRangeInWorkspace({ snapshots, bars, tempi,
    startPosition: 3, endPosition: 1, insertionPosition: 1, includeBars: true });
  expect(result.snapshots.map(row => row.id)).toEqual([3, 2, 1, 4]);
  expect(result.bars.map(bar => [bar.id, bar.position])).toEqual([[3, 1], [1, 2], [4, 4]]);
  expect(result.tempi).toBe(tempi);

});

it("clips forward ramps and restores the destination tempo after the inserted interval", () => {
  const snapshots = Array.from({ length: 7 }, (_, id) => ({ id, notes: [] }));
  const block = buildSnapshotCopyBlock({ snapshots, startPosition: 3, endPosition: 4,
    includeTempi: true, tempi: [{ position: 1, bpm: 60 }, { position: 7, bpm: 120, mode: "gradual" }] });
  expect(block.tempi.map(t => [t.position, t.bpm, t.mode])).toEqual([[1, 80, "immediate"], [3, 100, "gradual"]]);
  const result = insertSnapshotCopyBlock({ block, snapshots, insertionPosition: 2,
    tempi: [{ id: 4, position: 1, bpm: 72 }] });
  expect(result.tempi.map(t => [t.position, t.bpm])).toEqual([[1, 72], [2, 80], [3.999999, 100], [4, 72]]);
});

it("preserves the tempo on both sides when reversing part of a gradual change", () => {
  const snapshots = Array.from({ length: 7 }, (_, id) => ({ id, notes: [] }));
  const result = moveSnapshotRangeInWorkspace({ snapshots, startPosition: 4, endPosition: 3,
    insertionPosition: 3, includeTempi: true,
    tempi: [{ id: 1, position: 1, bpm: 60 }, { id: 2, position: 7, bpm: 120, mode: "gradual" }] });
  expect(result.tempi.map(t => [t.position, t.bpm])).toEqual([
    [1, 60], [2.999999, 80], [3, 100], [4.999999, 80], [5, 100], [7, 120],
  ]);
});

describe("pending range transforms", () => {
  const snapshots = [1, 2, 3, 4].map(id => ({ id, notes: [] }));
  const bars = [{ id: 8, position: 2, numerator: 3, denominator: 4 }];
  const addMeter = { numerator: 5, denominator: 8 };
  it("fills missing positions without overwriting existing meters or reusing ids", () => {
    const result = moveSnapshotRangeInWorkspace({ snapshots, bars, startPosition: 1, endPosition: 3,
      insertionPosition: 1, addMeter });
    expect(result.bars.map(b => [b.position, b.numerator, b.id])).toEqual([[1, 5, 9], [2, 3, 8], [3, 5, 10]]);
    expect(result.ids.barId).toBe(10);
    expect(bars).toHaveLength(1);
  });

  it("strips included markers before adding new bars to the copy and move", () => {
    const options = { snapshots, bars, startPosition: 2, endPosition: 4, includeBars: true,
      includeRepeats: true, repeats: [{ id: 1, position: 2, kind: "start" }, { id: 2, position: 4, kind: "end" }],
      deleteMarkers: true, addMeter };
    const block = buildSnapshotCopyBlock(options);
    expect(block.repeats).toEqual([]);
    expect(block.bars.map(b => b.numerator)).toEqual([5,5,5]);
    const moved = moveSnapshotRangeInWorkspace({ ...options, insertionPosition: 1 });
    expect(moved.bars.map(b => b.id)).toEqual([9,10,11]);
    expect(moved.repeats).toEqual([]);
    expect(options.repeats).toHaveLength(2);
  });
});

it("commits snapped pitches only inside the range and keeps the copy independent of live SNAP", () => {
  const snapshots = [1, 2, 3].map(id => ({
    id, length: 1, notes: [{ id, midicents: 70.4, start: 0.25, end: 1 }],
  }));
  const selection = {
    snapshots, startPosition: 2, endPosition: 2,
    snapRange: () => ({
      runtime: { scale: [0, 200], equivInterval: 1200, referenceDegree: 0, fundamental: 440 },
      pitchFrame: { id: "current", referenceFrequency: 440, referenceDegree: 0 },
      snapshotLabelMode: "proportion",
    }),
  };
  const block = buildSnapshotCopyBlock(selection);
  const note = block.snapshots[0].notes[0];
  expect(note).toMatchObject({ midicents: 71, start: 0.25, end: 1 });
  expect(note).not.toHaveProperty("sequenceOriginalPitch");
  expect(note).not.toHaveProperty("sequenceSnapGroup");
  const result = moveSnapshotRangeInWorkspace({ ...selection, insertionPosition: 2 });
  expect(result.snapshots.map(s => s.notes[0].midicents)).toEqual([70.4, 71, 70.4]);
  expect(result.snapshots[1].pitchFrameId).toBe("current");
  expect(snapshots[1].notes[0].midicents).toBe(70.4);
});
