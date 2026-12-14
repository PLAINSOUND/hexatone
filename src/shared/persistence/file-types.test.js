import { describe, expect, it } from "vitest";
import { BINDINGS_FILE, checkFileType, fileTypeTag, TUNING_FILE } from "./file-types.js";
import { serializeTuningRecord, tuningExportFile } from "../../hexatone_tab/tuning-record.js";
import { parseTuningJson } from "../../hexatone_tab/user-tunings.js";
import { createKeybindings } from "../input/keybindings.js";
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
    const [record] = parseTuningJson(text);
    expect(record).toMatchObject(tuning);
    expect(record.type).toBeUndefined();
    expect(record.version).toBeUndefined();
  });

  it("still open without a type, singly or as a list", () => {
    expect(parseTuningJson(JSON.stringify(tuning))).toHaveLength(1);
    expect(parseTuningJson(JSON.stringify([tuning, { ...tuning, name: "Second" }]))).toHaveLength(2);
    expect(parseTuningJson("not json")).toEqual([]);
  });

  it("refuse another area's file or a newer version", () => {
    expect(() => parseTuningJson(JSON.stringify({ type: "hexatone-bindings", version: 1, name: "Keys", bindings: [] })))
      .toThrow("keybindings file, not a tuning file");
    expect(() => parseTuningJson(JSON.stringify([tuning, { ...tuning, type: "hexatone-tuning", version: 9 }])))
      .toThrow("newer Hexatone (version 9)");
  });
});

describe("keybinding files", () => {
  const manager = () => createKeybindings(memoryStorage(), () => {}, () => undefined);

  it("open with or without a type", () => {
    const bindings = manager();
    bindings.importPresets([{ ...fileTypeTag(BINDINGS_FILE), name: "Typed", bindings: [] }, { name: "Untyped", bindings: [] }]);
    expect(bindings.presets.map(preset => preset.name)).toEqual(["Typed", "Untyped"]);
    expect(bindings.presets[0]).not.toHaveProperty("type");
  });

  it("refuse a tuning file or a newer version", () => {
    const bindings = manager();
    expect(() => bindings.importPresets([{ ...fileTypeTag(TUNING_FILE), ...tuning }]))
      .toThrow("This is a Hexatone tuning file, not a keybindings file.");
    expect(() => bindings.importPresets([{ type: "hexatone-bindings", version: 2, name: "Next", bindings: [] }]))
      .toThrow("newer Hexatone (version 2)");
    expect(bindings.presets).toEqual([]);
  });
});

describe("sequence files", () => {
  const sequence = { type: "hexatone-sequence", version: 6, name: "Seq", snapshots: [] };

  it("open typed, untyped and as a list", () => {
    expect(parseSequenceJson("Seq.json", JSON.stringify(sequence))).toHaveLength(1);
    const { type: _type, version: _version, ...untyped } = sequence;
    expect(parseSequenceJson("Seq.json", JSON.stringify(untyped))).toHaveLength(1);
    expect(parseSequenceJson("List.json", JSON.stringify([sequence, { ...sequence, name: "Two" }]))).toHaveLength(2);
  });

  it("refuse a tuning file, typed or not, and a newer version", () => {
    expect(() => parseSequenceJson("T.json", tuningExportFile(tuning).json))
      .toThrow("This is a Hexatone tuning file, not a sequence file.");
    expect(parseSequenceJson("T.json", JSON.stringify(tuning))).toEqual([]);
    expect(() => parseSequenceJson("S.json", JSON.stringify({ ...sequence, version: 8 })))
      .toThrow("newer Hexatone (version 8)");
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
