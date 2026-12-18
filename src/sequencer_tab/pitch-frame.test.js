import { describe, expect, it } from "vitest";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../shared/tuning/workspace.js";
import tree from "../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json";
import fallSequenceFile from "./library/preset-sequences/marc-sabat/fall.json";
import { decodeSequenceFile, encodeSequenceFile } from "./library/sequence-file.js";
import {
  buildSequencePitchFrameRegistry,
  formatEditableSequenceScalaInterval,
  formatSequenceHejiNameForDisplay,
  formatSequenceScalaInterval,
  formatSequencePitchFrameCompact,
  captureSequencePitchFrame,
  displayFrameInterval,
  captureSequenceNoteHejiName,
  sequenceDisplayHejiName,
  sequencePitchFrameReferenceName,
  sequencePitchFrameUnison,
  formatSequencePitchFrameUnison,
  formatSequenceHejiNameWithCents,
  hydrateSequencePitchFrames,
  normalizeSequenceHejiName,
  resolveSequenceScalaInterval,
  resolveSequenceHejiName,
  sequenceIntervalCentsFromMidicents,
  sequenceHejiNameAtMidicents,
  splitOctaveHejiName,
} from "./pitch-frame.js";

const fallSequence = decodeSequenceFile(fallSequenceFile);

const frame = {
  id: "frame-1",
  referenceLabel: "A4",
  referenceFrequency: 441,
  referenceInterval: "27/16",
  hejiAnchorLabel: "*nE",
  hejiAnchorInterval: "81/64",
};

describe("sequence pitch frames", () => {
  it("adds the sounded octave to snapped pitch-class labels", () => {
    expect(sequenceHejiNameAtMidicents("A", 69)).toBe("A4");
    expect(sequenceHejiNameAtMidicents("*nA", 57)).toBe("*nA3");
    expect(sequenceHejiNameAtMidicents("*nA", 81)).toBe("*nA5");
    expect(sequenceHejiNameAtMidicents("B#", 60)).toBe("B#3");
    expect(sequenceHejiNameAtMidicents("Cb", 59)).toBe("Cb4");
    expect(sequenceHejiNameAtMidicents("A+12", 69.12)).toBe("A4+12");
  });
  it("anchors FALL to A at zero deviation, with E a Pythagorean fourth below", () => {
    const fallFrame = fallSequence.pitchFrames[0];
    expect(fallFrame).toMatchObject({
      referenceFrequency: 441,
      referenceInterval: "27/16",
      hejiAnchorLabel: "A",
      hejiAnchorInterval: "27/16",
    });
    expect(formatSequencePitchFrameCompact(fallFrame)).toBe(
      "Reference \uE261A4 = 441 Hz = 27/16 | 1/1 \uE261C4−6 = 261.333 Hz | HEJI Anchor A (0¢)",
    );
    const a = resolveSequenceHejiName("*nA4", fallFrame);
    const e = resolveSequenceHejiName("*nE4", fallFrame);
    expect(a.midicents).toBeCloseTo(69 + 12 * Math.log2(441 / 440), 10);
    expect((e.midicents - a.midicents) * 100 + 500).toBeCloseTo(1.955000865, 7);
  });

  it("deduplicates frames for export and hydrates them for editing", () => {
    const built = buildSequencePitchFrameRegistry([
      { id: 1, pitchFrame: frame, notes: [] },
      { id: 2, pitchFrame: { ...frame, id: "another-id" }, notes: [] },
    ]);
    expect(built.pitchFrames).toHaveLength(1);
    expect(built.snapshots.map((snapshot) => snapshot.pitchFrameId)).toEqual([
      "frame-1",
      "frame-1",
    ]);
    expect(hydrateSequencePitchFrames(built.snapshots, built.pitchFrames)[1].pitchFrame).toEqual(
      built.pitchFrames[0],
    );
  });

  it("describes the compact and expanded frame data without an octave on the anchor", () => {
    expect(formatSequencePitchFrameCompact(frame)).toBe(
      "Reference \uE261A4−2 = 441 Hz = 27/16 | 1/1 \uE261C4−8 = 261.333 Hz | HEJI Anchor E (0¢)",
    );
  });

  it("spells the reference in the frame's HEJI notation, with a tempered fallback", () => {
    const harmonicFrame = {
      id: "frame-1",
      referenceLabel: "B3",
      referenceFrequency: 240,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "11/6",
    };
    // 1/1 = A4 · 6/11: B3 with the 11-limit lowering arrow, not the 12-EDO "B3".
    expect(sequencePitchFrameReferenceName(harmonicFrame)).toBe("\uE2E2B3−49");
    expect(formatSequencePitchFrameCompact(harmonicFrame)).toBe(
      "Reference \uE2E2B3−49 = 240 Hz = 1/1 | 1/1 \uE2E2B3−49 = 240 Hz | HEJI Anchor \uE261A (0¢)",
    );
    // A cents anchor has no ratio to spell from: tempered natural with deviation.
    expect(
      sequencePitchFrameReferenceName({ ...harmonicFrame, hejiAnchorInterval: "1049.362941" }),
    ).toBe("\uE2F2B3−49");
  });

  it("derives where 1/1 sounds and how it is spelled", () => {
    // 441 Hz = 27/16 with anchor E = 81/64: 1/1 is C4 at 261.33 Hz.
    const unison = sequencePitchFrameUnison(frame);
    expect(unison.frequency).toBeCloseTo((441 * 16) / 27, 9);
    // 1/1 is a Pythagorean major third (81/64) below the E anchor: −8 cents,
    // formatted by the Key Label code.
    expect(unison.label).toBe("\uE261C4−8");
    expect(formatSequencePitchFrameUnison(frame)).toBe("\uE261C4−8 = 261.333 Hz");
  });

  it("spells a reference below octave 0 (10 Hz = 1/24, anchor A = 11/6)", () => {
    const deepFrame = {
      id: "frame-1",
      referenceLabel: "Eb-1",
      referenceFrequency: 10,
      referenceInterval: "1/24",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "11/6",
    };
    expect(sequencePitchFrameReferenceName(deepFrame)).toBe("\uE2E2E-1−51");
    expect(formatSequencePitchFrameUnison(deepFrame)).toBe("\uE2E2B3−49 = 240 Hz");
    expect(splitOctaveHejiName("\uE2E2E-1")).toMatchObject({ octave: -1, deviationCents: 0 });
    expect(splitOctaveHejiName("E4-1")).toBeNull();
    expect(resolveSequenceHejiName("\uE2E2E-1", deepFrame).midicents).toBeCloseTo(
      69 + 12 * Math.log2(10 / 440),
      9,
    );
  });

  it("formats a HEJI name with its cents from the anchor's tempered grid", () => {
    // Anchor E = 81/64 at 441 · 16/27 · 81/64 Hz; 1/1 is C4, 7.8¢ low.
    const unisonMidicents = 69 + 12 * Math.log2((441 * 16) / 27 / 440);
    expect(formatSequenceHejiNameWithCents("\uE261C4", unisonMidicents, frame)).toBe(
      "\uE261C4−8",
    );
    // The anchor itself is at 0¢.
    const anchorMidicents = unisonMidicents + (1200 * Math.log2(81 / 64)) / 100;
    expect(formatSequenceHejiNameWithCents("\uE261E4", anchorMidicents, frame)).toBe(
      "\uE261E4",
    );
    expect(formatSequenceHejiNameWithCents("32°", unisonMidicents, frame)).toBe("32°");
  });

  it("numbers octaves from where the HEJI anchor sounds", () => {
    const lowFrame = {
      id: "frame-1",
      referenceLabel: "A3",
      referenceFrequency: 220,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "1/1",
    };
    expect(sequencePitchFrameReferenceName(lowFrame)).toBe("\uE261A3");
    expect(resolveSequenceHejiName("A3", lowFrame).midicents).toBeCloseTo(57, 9);
    expect(resolveSequenceScalaInterval("3/2", lowFrame).hejiName).toBe("\uE261E4");
  });

  it("corrects names saved with the anchor assumed in octave 4", () => {
    const lowFrame = {
      id: "frame-1",
      referenceLabel: "A3",
      referenceFrequency: 220,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "1/1",
    };
    const [snapshot] = hydrateSequencePitchFrames([
      {
        id: 1,
        pitchFrame: lowFrame,
        notes: [
          { id: "a", midicents: 57, hejiName: "\uE261A4", ratioText: "1/1" },
          { id: "b", midicents: 57, hejiName: "\uE261A3", ratioText: "1/1" },
        ],
      },
    ]);
    expect(snapshot.notes.map((note) => note.hejiName)).toEqual(["\uE261A3", "\uE261A3"]);
  });

  it("fills a captured note's HEJI name from its ratio instead of a scale label", () => {
    const harmonicFrame = {
      id: "frame-1",
      referenceLabel: "B3",
      referenceFrequency: 240,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "11/6",
    };
    const note = {
      midicents: 69 + 12 * Math.log2(40 / 440),
      ratioText: "1/6",
      displayLabel: "32°",
    };
    const captured = captureSequenceNoteHejiName(note, harmonicFrame);
    expect(captured.displayLabel).toBe("32°");
    expect(captured.hejiName).toBe("\uE2E2E1");
    expect(formatSequenceHejiNameForDisplay(captured.hejiName)).toBe("\uE2E2E1");
    // A stored name is kept only when it sounds at the note's pitch.
    const matching = { ...note, hejiName: "\uE2E2E1" };
    expect(captureSequenceNoteHejiName(matching, harmonicFrame)).toBe(matching);
    const foreign = { ...note, hejiName: "E1" };
    expect(captureSequenceNoteHejiName(foreign, harmonicFrame).hejiName).toBe("\uE2E2E1");
  });

  it("falls back to a tempered accidental with cents from the HEJI anchor", () => {
    const harmonicFrame = {
      id: "frame-1",
      referenceLabel: "B3",
      referenceFrequency: 240,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "11/6",
    };
    // No ratio: 240 Hz · 2^(435.08/1200) spelled from A4 = 440 Hz.
    expect(
      captureSequenceNoteHejiName(
        { midicents: 58.506 + 4.3508, displayLabel: "33°" },
        harmonicFrame,
      ).hejiName,
    ).toMatch(/^\uE2F1E4−14\.\d+$/u);
    // A prime beyond HEJI's range is tempered as well.
    expect(resolveSequenceScalaInterval("59/32", harmonicFrame).hejiName).toMatch(
      /^\uE2F2A4\+9\.\d+$/u,
    );
  });

  it("shows a frame-derived HEJI name for notes stored with a scale label", () => {
    const harmonicFrame = {
      id: "frame-1",
      referenceLabel: "B3",
      referenceFrequency: 240,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "11/6",
    };
    const note = { midicents: 69 + 12 * Math.log2(40 / 440), ratioText: "1/6", displayLabel: "32°" };
    expect(sequenceDisplayHejiName(note, harmonicFrame)).toBe("\uE2E2E1");
    expect(sequenceDisplayHejiName(note, null)).toBe("32°");
    expect(sequenceDisplayHejiName({ ...note, hejiName: "\uE261E1" }, harmonicFrame)).toBe(
      "\uE261E1",
    );
    expect(
      sequenceDisplayHejiName({ ...note, displayLabel: "x", displayLabelEdited: true }, harmonicFrame),
    ).toBe("x");
  });

  it("uses scientific octave names and resolves rational pitches", () => {
    const resolved = resolveSequenceHejiName("E4", frame);
    expect(resolved.hejiName).toBe("E4");
    expect(resolved.midicents).toBeCloseTo(64.058851593, 8);
    expect(resolved.ratioText).toBe("81/64");
  });

  it("accepts tempered HEJI accidentals with a signed irrational deviation", () => {
    expect(splitOctaveHejiName("*stC5−12.5")).toMatchObject({
      spelling: "C",
      octave: 5,
      deviationCents: -12.5,
    });
    const resolved = resolveSequenceHejiName("*stC5−12.5", frame);
    expect(resolved.hejiName).toBe("C5−12.5");
    expect(resolved.ratioText).toBeUndefined();
    expect(resolved.monzo).toBeUndefined();
    expect(formatSequenceHejiNameForDisplay(resolved.hejiName)).toBe("C5−13");
    expect(formatSequenceHejiNameForDisplay("*ntA4+0.49")).toBe("A4+0");
  });

  it("resolves and formats Scala intervals from the stored 1/1", () => {
    const exact = resolveSequenceScalaInterval("3", frame);
    expect(exact).toMatchObject({ intervalText: "3/1", ratioText: "3/1" });
    expect(sequenceIntervalCentsFromMidicents(exact.midicents, frame)).toBeCloseTo(
      1200 * Math.log2(3),
      8,
    );
    expect(
      formatSequenceScalaInterval({ midicents: exact.midicents, ratioText: "3/1" }, frame),
    ).toBe("3/1");
    expect(formatSequenceScalaInterval({ midicents: 69, ratioText: "27/16" }, frame)).toBe("27/16");
    expect(formatSequenceScalaInterval({ midicents: 64, hejiName: "E4" }, frame)).toBe("81/64");

    const cents = resolveSequenceScalaInterval("701.955", frame);
    expect(cents.intervalText).toBe("701.955000");
    expect(cents.ratioText).toBeUndefined();
    expect(cents.hejiName).toBe("G4−5.865003");
    expect(formatSequenceScalaInterval({ midicents: cents.midicents }, frame)).toBe("702.0");
    expect(formatEditableSequenceScalaInterval({ midicents: cents.midicents }, frame)).toBe(
      "701.955000",
    );
  });

  it("shows the notation-resolved ratios for Bar 1 of FALL", () => {
    const [firstSnapshot] = hydrateSequencePitchFrames(
      fallSequence.snapshots,
      fallSequence.pitchFrames,
    );
    expect(
      firstSnapshot.notes.map((note) => [
        note.hejiName,
        formatSequenceScalaInterval(note, firstSnapshot.pitchFrame),
      ]),
    ).toEqual([
      ["F4", "45/32"],
      ["D4", "9/8"],
      ["A4", "27/16"],
      ["F4", "171/128"],
      ["D4", "153/128"],
    ]);
  });

  it("normalizes case, German H, bare naturals, aliases, and inherited octaves", () => {
    expect(normalizeSequenceHejiName("a", { fallbackOctave: 3 })).toBe("A3");
    expect(normalizeSequenceHejiName("h5")).toBe("B5");
    expect(normalizeSequenceHejiName("*fA2")).toBe("A2");
    expect(normalizeSequenceHejiName("*sC6")).toBe("C6");
    expect(normalizeSequenceHejiName("*nTd4")).toBe("D4+0");
    expect(normalizeSequenceHejiName("*ftE4+7")).toBe("E4+7");
    expect(normalizeSequenceHejiName("*stf4−19")).toBe("F4−19");
    expect(normalizeSequenceHejiName("*so5C4")).toBe("C4");
    expect(normalizeSequenceHejiName("*so25C4")).toBe("C4");
    expect(normalizeSequenceHejiName("*so125C4")).toBe("C4");
    expect(normalizeSequenceHejiName("*s*o7C4")).toBe("C4");
    expect(normalizeSequenceHejiName("*f*u11A4")).toBe("A4");
    expect(normalizeSequenceHejiName("*n*o49D4")).toBe("\uE2DE\uE2DED4");
    expect(normalizeSequenceHejiName("*stC4*-12")).toBe("C4−12");
    expect(normalizeSequenceHejiName("2", { fallbackName: "C4" })).toBe("C2");
    expect(normalizeSequenceHejiName("6", { fallbackName: "F4−19" })).toBe("F6−19");
  });

  it("rejects malformed names and cents attached to exact HEJI signs", () => {
    expect(normalizeSequenceHejiName("Q4")).toBeNull();
    expect(normalizeSequenceHejiName("A4oops")).toBeNull();
    expect(normalizeSequenceHejiName("*nA4+2")).toBeNull();
    expect(normalizeSequenceHejiName("A", { fallbackOctave: null })).toBeNull();
  });
});

it.each([[0, "1/1"], [1, "9/8"], [2, "400.000000"], [3, "3/2"]])(
  "captures reference degree %i from the zero-based Keys tuning",
  (degree, expected) => {
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace({
      scale: ["9/8", "400.0", "3/2", "2/1"],
    }));
    const frame = captureSequencePitchFrame({
      tuning, settings: { scale: tuning.scale, reference_degree: degree, fundamental: 441 },
    });
    expect(frame.referenceInterval).toBe(expected);
    const registry = buildSequencePitchFrameRegistry([{ pitchFrame: frame, notes: [] }]);
    const file = decodeSequenceFile(JSON.parse(JSON.stringify(encodeSequenceFile(registry))));
    const [snapshot] = hydrateSequencePitchFrames(file.snapshots, file.pitchFrames);
    expect(snapshot.pitchFrame.referenceInterval).toBe(expected);
    expect(sequenceIntervalCentsFromMidicents(69 + 12 * Math.log2(441 / 440), frame))
      .toBeCloseTo(tuning.scale[degree], 5);
  },
);

it("captures The Tree at degree 56 and keeps its ratio through file restore", () => {
  const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
  const frame = captureSequencePitchFrame({ tuning, settings: { ...tree, scale: tuning.scale } });
  expect(frame).toMatchObject({ referenceFrequency: 441, referenceInterval: "27/16" });
  const registry = buildSequencePitchFrameRegistry([{ pitchFrame: frame, notes: [] }]);
  const file = decodeSequenceFile(JSON.parse(JSON.stringify(encodeSequenceFile(registry))));
  const [snapshot] = hydrateSequencePitchFrames(file.snapshots, file.pitchFrames);
  expect(formatSequencePitchFrameCompact(snapshot.pitchFrame)).toContain("441 Hz = 27/16");
});

it("rounds only displayed frame cents, preserving the stored interval", () => {
  const frame = { referenceFrequency: 441, referenceInterval: "897.8314195073524" };
  expect(formatSequencePitchFrameCompact(frame)).toContain("441 Hz = 897.8");
  expect(displayFrameInterval("400.000000")).toBe("400.0");
  expect(displayFrameInterval("27/16")).toBe("27/16");
  expect(buildSequencePitchFrameRegistry([{ pitchFrame: frame, notes: [] }])
    .pitchFrames[0].referenceInterval).toBe(frame.referenceInterval);
});
