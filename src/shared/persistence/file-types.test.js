import { describe, expect, it } from "vitest";
import { BINDINGS_FILE, checkFileType, fileTypeTag, TUNING_FILE } from "./file-types.js";
import { serializeTuningRecord, tuningExportFile } from "../../hexatone_tab/tuning-record.js";
import { parseTuningFile } from "../../hexatone_tab/user-tunings.js";
import { BINDINGS_LIBRARY, createKeybindings } from "../input/keybindings.js";
import { addToLibrary, parseLibraryRecords } from "./library-io.js";
import { parseSequenceJson } from "../../sequencer_tab/library/sequence-library.jsx";
import { parseUserSounds } from "./user-sounds.js";

const tuning = { name: "Typed", scale: ["9/8", "2/1"] };
const memoryStorage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key) };
};

describe("checkFileType", () => {
  it("accepts untyped files from older releases and the current version", () => {
    expect(() => checkFileType({ name: "Old" }, TUNING_FILE)).not.toThrow();
    expect(() => checkFileType(fileTypeTag(TUNING_FILE), TUNING_FILE)).not.toThrow();
  });

  it.each([
    [{ type: "hexatone-sequence", version: 7 }, "This is a Hexatone sequence file, not a tuning file."],
    [{ format: "hexatone-user-sound", version: 3 }, "This is a Hexatone sound file, not a tuning file."],
    [{ type: "hexatone-bindings", version: 1 }, "This is a Hexatone keybindings file, not a tuning file."],
    [{ type: "something-else" }, 'This is not a Hexatone tuning file (type "something-else").'],
    [{ type: "hexatone-tuning", version: 2 },
      "This tuning file was saved by a newer Hexatone (version 2). Update Hexatone to open it."],
    [{ type: "hexatone-tuning", version: "1" }, "This tuning file has an invalid version."],
  ])("rejects %j", (record, message) => {
    expect(() => checkFileType(record, TUNING_FILE)).toThrow(message);
  });
});

describe("tuning files", () => {
  it("start with their type and version, which are not stored in the library", () => {
    const text = tuningExportFile(tuning).json;
    expect(Object.keys(JSON.parse(text)).slice(0, 2)).toEqual(["type", "version"]);
    expect(JSON.parse(serializeTuningRecord(tuning))).toMatchObject({ type: "hexatone-tuning", version: 1 });
    const [record] = parseTuningFile(text, "typed.json").records;
    expect(record).toMatchObject(tuning);
    expect(record.type).toBeUndefined();
    expect(record.version).toBeUndefined();
  });

  it("still open without a type, singly or as a list", () => {
    expect(parseTuningFile(JSON.stringify(tuning), "t.json").records).toHaveLength(1);
    expect(parseTuningFile(JSON.stringify([tuning, { ...tuning, name: "Second" }]), "t.json").records).toHaveLength(2);
    expect(parseTuningFile("not json", "t.json")).toEqual({ records: [], skipped: [{ source: "t.json", reason: "not valid JSON." }] });
  });

  it("refuse another area's file or a newer version", () => {
    expect(parseTuningFile(JSON.stringify({ type: "hexatone-bindings", version: 1, name: "Keys", bindings: [] }), "k.json").skipped[0].reason)
      .toContain("keybindings file, not a tuning file");
    const mixed = parseTuningFile(JSON.stringify([tuning, { ...tuning, type: "hexatone-tuning", version: 9 }]), "m.json");
    expect(mixed.records).toHaveLength(1);
    expect(mixed.skipped[0]).toEqual({ source: "m.json #2", reason: expect.stringContaining("newer Hexatone (version 9)") });
  });
});

describe("keybinding files", () => {
  const read = (value) => parseLibraryRecords(JSON.stringify(value), "keys.json", BINDINGS_LIBRARY);

  it("open with or without a type, and add without the tag", () => {
    const { records } = read([{ ...fileTypeTag(BINDINGS_FILE), name: "Typed", bindings: [] }, { name: "Untyped", bindings: [] }]);
    const bindings = createKeybindings(memoryStorage(), () => {}, () => undefined);
    bindings.setPresets(addToLibrary(bindings.presets, records, BINDINGS_LIBRARY).library);
    expect(bindings.presets.map(preset => preset.name)).toEqual(["Typed", "Untyped"]);
    expect(bindings.presets[0]).not.toHaveProperty("type");
  });

  it("refuse a tuning file or a newer version", () => {
    expect(read({ ...fileTypeTag(TUNING_FILE), ...tuning }).skipped[0].reason)
      .toBe("This is a Hexatone tuning file, not a keybindings file.");
    expect(read({ type: "hexatone-bindings", version: 2, name: "Next", bindings: [] }).skipped[0].reason)
      .toContain("newer Hexatone (version 2)");
  });
});

describe("sequence files", () => {
  const sequence = { type: "hexatone-sequence", version: 6, name: "Seq", snapshots: [] };

  it("open typed, untyped and as a list", () => {
    expect(parseSequenceJson("Seq.json", JSON.stringify(sequence)).records).toHaveLength(1);
    const { type: _type, version: _version, ...untyped } = sequence;
    expect(parseSequenceJson("Seq.json", JSON.stringify(untyped)).records).toHaveLength(1);
    expect(parseSequenceJson("List.json", JSON.stringify([sequence, { ...sequence, name: "Two" }])).records).toHaveLength(2);
  });

  it("refuse a tuning file, typed or not, and a newer version", () => {
    expect(parseSequenceJson("T.json", tuningExportFile(tuning).json).skipped[0].reason)
      .toBe("This is a Hexatone tuning file, not a sequence file.");
    expect(parseSequenceJson("T.json", JSON.stringify(tuning)).skipped[0].reason).toBe("not a Hexatone sequence file.");
    expect(parseSequenceJson("S.json", JSON.stringify({ ...sequence, version: 8 })).skipped[0].reason)
      .toContain("newer Hexatone (version 8)");
  });
});

describe("sound files", () => {
  it("refuse a tuning or keybinding file by name", () => {
    expect(() => parseUserSounds(tuningExportFile(tuning).json))
      .toThrow("This is a Hexatone tuning file, not a sound file.");
    expect(() => parseUserSounds(JSON.stringify({ ...fileTypeTag(BINDINGS_FILE), name: "K", bindings: [] })))
      .toThrow("This is a Hexatone keybindings file, not a sound file.");
    expect(() => parseUserSounds(JSON.stringify({ format: "hexatone-user-sound", version: 4, name: "Next", settings: {} })))
      .toThrow("newer Hexatone (version 4)");
    expect(() => parseUserSounds(JSON.stringify(tuning))).toThrow("Not a supported Hexatone User Sound.");
  });
});
