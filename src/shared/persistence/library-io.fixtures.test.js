// The shared import path against each area's real normalizer, with the file
// shapes Hexatone has written over time. Keybindings join in Phase 2, when
// their record check leaves BindTab.
import { describe, expect, it } from "vitest";
import { parseLibraryRecords } from "./library-io.js";
import { SEQUENCE_FILE, SOUND_FILE, TUNING_FILE } from "./file-types.js";
import { normalizeTuningRecord } from "../../hexatone_tab/tuning-record.js";
import { normalizeSequenceRecord } from "../../sequencer_tab/library/sequence-library.jsx";
import { encodeSequenceFile } from "../../sequencer_tab/library/sequence-file.js";
import { normalizeUserSound, BUILTIN_USER_SOUNDS } from "./user-sounds.js";
import { toUserSoundFile } from "./user-sound-format.js";

const parse = (value, name, area) =>
  parseLibraryRecords(typeof value === "string" ? value : JSON.stringify(value), name, area);
const names = (result) => result.records.map((record) => record.name);

const tunings = { kind: TUNING_FILE, normalize: (r) => normalizeTuningRecord(r) };
const sequences = { kind: SEQUENCE_FILE, normalize: normalizeSequenceRecord, accepts: (r) => Array.isArray(r.snapshots) };
const sounds = { kind: SOUND_FILE, normalize: normalizeUserSound };

describe("tuning files", () => {
  it("reads untyped (v0), typed v1 and array files", () => {
    expect(names(parse({ name: "Old", scale: ["2/1"] }, "old.json", tunings))).toEqual(["Old"]);
    expect(names(parse({ type: "hexatone-tuning", version: 1, name: "New", scale: ["2/1"] }, "new.json", tunings))).toEqual(["New"]);
    expect(names(parse([{ name: "A", scale: ["2/1"] }, { name: "B", scale: ["3/1"] }], "all.json", tunings))).toEqual(["A", "B"]);
  });

  it("skips a tuning without a scale and a sequence file", () => {
    expect(parse({ name: "Empty", scale: [] }, "e.json", tunings).skipped[0].reason).toBe("not a valid tuning.");
    expect(parse(encodeSequenceFile(normalizeSequenceRecord({ name: "S", snapshots: [] })), "s.json", tunings).skipped[0].reason)
      .toBe("This is a Hexatone sequence file, not a tuning file.");
  });
});

describe("sequence files", () => {
  const record = normalizeSequenceRecord({ name: "Seq", snapshots: [{ id: 1, notes: [] }] });

  it("reads compact v7, older v6 and array files", () => {
    expect(names(parse(encodeSequenceFile(record), "seq.json", sequences))).toEqual(["Seq"]);
    expect(names(parse(record, "seq.json", sequences))).toEqual(["Seq"]);
    expect(names(parse([encodeSequenceFile(record), { ...record, name: "Two" }], "all.json", sequences))).toEqual(["Seq", "Two"]);
  });

  it("names an unnamed single sequence after its file", () => {
    expect(names(parse({ snapshots: [] }, "Untitled Score.json", sequences))).toEqual(["Untitled Score"]);
  });

  it("refuses an untyped tuning file", () => {
    expect(parse({ name: "T", scale: ["2/1"] }, "t.json", sequences).skipped[0].reason).toBe("not a Hexatone sequence file.");
  });
});

describe("sound files", () => {
  const file = toUserSoundFile({ ...BUILTIN_USER_SOUNDS[0], name: "Mine" });

  it("reads a sound file and an array", () => {
    expect(names(parse(file, "mine.json", sounds))).toEqual(["Mine"]);
    expect(names(parse([file, { ...file, name: "Other" }], "all.json", sounds))).toEqual(["Mine", "Other"]);
  });

  it("skips an untyped record with the sound reader's reason", () => {
    expect(parse({ name: "X", settings: {} }, "x.json", sounds).skipped[0].reason).toBe("Not a supported Hexatone User Sound.");
  });
});
