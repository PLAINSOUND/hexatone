import { decodeSequenceFile } from "./library/sequence-file.js";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { rebuildSnapshotRationalIdentity } from "./snapshot-rational-identity.js";
import { resolveSequenceHejiName, resolveSequenceScalaInterval } from "./pitch-frame.js";

const BUILT_IN_SEQUENCE_PATHS = [
  "src/sequencer_tab/library/preset-sequences/marc-sabat/flight.json",
  "src/sequencer_tab/library/preset-sequences/marc-sabat/fall.json",
  "src/sequencer_tab/library/preset-sequences/marc-sabat/seeds-of-skies-alibis.json",
];

describe("snapshot rational identity", () => {
  it.each(BUILT_IN_SEQUENCE_PATHS)(
    "resolves every v6 HEJI name in %s through its declared pitch frame",
    (path) => {
      const sequence = decodeSequenceFile(JSON.parse(fs.readFileSync(path, "utf8")));
      const frames = new Map(sequence.pitchFrames.map((frame) => [frame.id, frame]));
      expect(sequence.version).toBe(6);
      expect(sequence.pitchFrames).toHaveLength(1);
      // Preset scores repeat the same written pitches across many snapshots.
      // Resolve each spelling once, then continue checking every occurrence
      // against its stored pitch so this integrity test stays deterministic on
      // slower CI workers without weakening its coverage.
      const hejiResolutionByName = new Map();
      const scalaResolutionByInterval = new Map();
      for (const [snapshotIndex, snapshot] of sequence.snapshots.entries()) {
        const frame = frames.get(snapshot.pitchFrameId);
        expect(frame, `snapshot ${snapshotIndex + 1}`).toBeTruthy();
        for (const [noteIndex, note] of (snapshot.notes ?? []).entries()) {
          if (!hejiResolutionByName.has(note.hejiName)) {
            hejiResolutionByName.set(note.hejiName, resolveSequenceHejiName(note.hejiName, frame));
          }
          const resolved = hejiResolutionByName.get(note.hejiName);
          expect(resolved, `snapshot ${snapshotIndex + 1}, note ${noteIndex + 1}`).toBeTruthy();
          expect(
            Math.abs(resolved.midicents - note.midicents) * 100,
            `snapshot ${snapshotIndex + 1}, note ${noteIndex + 1}`,
          ).toBeLessThanOrEqual(0.001);
          expect(
            note.scalaInterval,
            `snapshot ${snapshotIndex + 1}, note ${noteIndex + 1} stored Scala interval`,
          ).toBeTruthy();
          if (!scalaResolutionByInterval.has(note.scalaInterval)) {
            scalaResolutionByInterval.set(
              note.scalaInterval,
              resolveSequenceScalaInterval(note.scalaInterval, frame),
            );
          }
          const scalaResolved = scalaResolutionByInterval.get(note.scalaInterval);
          expect(
            Math.abs(scalaResolved.midicents - note.midicents) * 100,
            `snapshot ${snapshotIndex + 1}, note ${noteIndex + 1} Scala pitch`,
          ).toBeLessThanOrEqual(0.001);
        }
      }
    },
  );

  it.each(BUILT_IN_SEQUENCE_PATHS)(
    "keeps every HEJI note in %s reconstructible within 0.01 cents",
    (path) => {
      const sequence = decodeSequenceFile(JSON.parse(fs.readFileSync(path, "utf8")));
      for (const [snapshotIndex, snapshot] of sequence.snapshots.entries()) {
        for (const [noteIndex, note] of (snapshot.notes ?? []).entries()) {
          const rebuilt = rebuildSnapshotRationalIdentity(note, note.rationalContext);
          expect(rebuilt, `snapshot ${snapshotIndex + 1}, note ${noteIndex + 1}`).toBeTruthy();
          expect(
            rebuilt.pitchMatches,
            `snapshot ${snapshotIndex + 1}, note ${noteIndex + 1}: ${rebuilt.pitchErrorCents} cents`,
          ).toBe(true);
          expect(rebuilt.ratioText).toBe(note.ratioText);
          expect(rebuilt.monzo).toEqual(note.monzo);
          expect(note.rationalContext?.version).toBe(1);
        }
      }
    },
  );

  it("stores the two corrected FALL pitches at the exact 441 Hz Tree reference", () => {
    const sequence = decodeSequenceFile(JSON.parse(fs.readFileSync(BUILT_IN_SEQUENCE_PATHS[1], "utf8")));
    const cases = [
      { snapshotId: 112, noteIndex: 1, frequency: 228 + 2 / 3, ratioText: "7/8" },
      { snapshotId: 119, noteIndex: 0, frequency: 555 + 1 / 3, ratioText: "17/8" },
    ];
    for (const fixture of cases) {
      const note = sequence.snapshots.find((snapshot) => snapshot.id === fixture.snapshotId).notes[
        fixture.noteIndex
      ];
      const frequency = 440 * Math.pow(2, (note.midicents - 69) / 12);
      expect(frequency).toBeCloseTo(fixture.frequency, 9);
      expect(note.ratioText).toBe(fixture.ratioText);
    }
  });

  it("preserves the Seeds of Skies score structure and exact 440/27 reference", () => {
    const sequence = decodeSequenceFile(JSON.parse(fs.readFileSync(BUILT_IN_SEQUENCE_PATHS[2], "utf8")));
    expect(sequence.name).toBe("Seeds of skies, alibis");
    expect(sequence.snapshots).toHaveLength(147);
    expect(sequence.snapshots.filter((snapshot) => snapshot.notes.length === 0)).toHaveLength(0);
    expect(sequence.manualArpeggiation).toMatchObject({
      mode: "all",
      initialSpreadMs: 1500,
      spreadVariation: 0.5,
      timingVariation: 0.4,
      decayMode: "timed",
      decayMs: 5000,
      decayVariation: 0.35,
    });
    expect(sequence.legatoMode).toBe("off");

    const firstNote = sequence.snapshots[0].notes[0];
    const frequency = 440 * Math.pow(2, (firstNote.midicents - 69) / 12);
    expect(firstNote.ratioText).toBe("18/1");
    expect(frequency).toBeCloseTo((440 / 27) * 18, 10);

    const duplicateChord = sequence.snapshots.find(
      (snapshot) => snapshot.notes.filter((note) => note.ratioText === "18/1").length === 2,
    );
    expect(duplicateChord).toBeTruthy();
    expect(new Set(duplicateChord.notes.map((note) => note.instanceKey)).size).toBe(
      duplicateChord.notes.length,
    );

    const twoNoteChord = sequence.snapshots.find((snapshot) => snapshot.notes.length === 2);
    const fourNoteChord = sequence.snapshots.find((snapshot) => snapshot.notes.length === 4);
    expect(twoNoteChord.notes.map((note) => note.start)).toEqual([0, 0.25]);
    expect(fourNoteChord.notes.map((note) => note.start)).toEqual([0, 0.125, 0.25, 0.375]);
    expect(fourNoteChord.notes.map((note) => note.sequenceSlot)).toEqual([0, 1, 2, 3]);
  });
});
