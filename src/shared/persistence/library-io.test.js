import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addToLibrary,
  downloadJson,
  importLibraryFiles,
  importReport,
  libraryExportFile,
  parseLibraryRecords,
  readImportFiles,
  uniqueLibraryName,
  isNumberedCopyName,
} from "./library-io.js";
import { BINDINGS_FILE, SEQUENCE_FILE, SOUND_FILE, TUNING_FILE } from "./file-types.js";
import { MAX_TEXT_BATCH_BYTES, MAX_TEXT_IMPORT_BYTES } from "./import-limits.js";

const file = (name, value, size) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return { name, size: size ?? text.length, text: vi.fn(async () => text) };
};
const tuning = { kind: TUNING_FILE, normalize: (r) => (Array.isArray(r.scale) ? { name: r.name, scale: r.scale } : null) };

describe("readImportFiles", () => {
  it("reads text and skips oversized or unreadable files", async () => {
    const broken = { name: "broken.json", size: 2, text: vi.fn(async () => { throw new Error("io"); }) };
    const { texts, skipped } = await readImportFiles([
      file("a.json", "{}"), file("big.json", "{}", MAX_TEXT_IMPORT_BYTES + 1), broken,
    ]);
    expect(texts).toEqual([{ name: "a.json", text: "{}" }]);
    expect(skipped).toEqual([
      { source: "big.json", reason: "larger than 4 MiB." },
      { source: "broken.json", reason: "could not be read." },
    ]);
  });

  it("rejects a selection over the batch limit", async () => {
    const files = Array.from({ length: MAX_TEXT_BATCH_BYTES / MAX_TEXT_IMPORT_BYTES + 1 },
      (_, i) => file(`${i}.json`, "{}", MAX_TEXT_IMPORT_BYTES));
    await expect(readImportFiles(files)).rejects.toThrow("32 MiB");
  });

  it("rejects more than 10000 files", async () => {
    await expect(readImportFiles(Array(10001).fill(file("a.json", "{}")))).rejects.toThrow("10000");
  });
});

describe("parseLibraryRecords", () => {
  it("reads an untyped single record and names it after the file when unnamed", () => {
    expect(parseLibraryRecords(JSON.stringify({ scale: ["2/1"] }), "Octave.json", tuning))
      .toEqual({ records: [{ name: "Octave", scale: ["2/1"] }], skipped: [] });
  });

  it("reads arrays and skips bad records by position", () => {
    const text = JSON.stringify([
      { type: "hexatone-tuning", version: 1, name: "A", scale: ["2/1"] },
      { name: "B" },
      { type: "hexatone-tuning", version: 99, name: "C", scale: ["2/1"] },
      "text",
    ]);
    const { records, skipped } = parseLibraryRecords(text, "set.json", tuning);
    expect(records.map((r) => r.name)).toEqual(["A"]);
    expect(skipped).toEqual([
      { source: "set.json #2", reason: "not a valid tuning." },
      { source: "set.json #3", reason: expect.stringContaining("newer Hexatone (version 99)") },
      { source: "set.json #4", reason: "not a Hexatone tuning file." },
    ]);
  });

  it("names unreadable JSON, empty arrays and files of another area", () => {
    expect(parseLibraryRecords("{", "x.json", tuning).skipped)
      .toEqual([{ source: "x.json", reason: "not valid JSON." }]);
    expect(parseLibraryRecords("[]", "x.json", tuning).skipped)
      .toEqual([{ source: "x.json", reason: "no tunings found." }]);
    expect(parseLibraryRecords(JSON.stringify({ type: "hexatone-bindings", version: 1, name: "K" }), "k.json", tuning).skipped)
      .toEqual([{ source: "k.json", reason: "This is a Hexatone keybindings file, not a tuning file." }]);
  });

  it("lets an area reject untyped records that belong elsewhere", () => {
    const sequence = { kind: SEQUENCE_FILE, normalize: (r) => r, accepts: (r) => Array.isArray(r.snapshots) };
    expect(parseLibraryRecords(JSON.stringify({ name: "T", scale: [] }), "t.json", sequence).skipped)
      .toEqual([{ source: "t.json", reason: "not a Hexatone sequence file." }]);
  });

  it("reports a normalizer's own error", () => {
    const sound = { kind: SOUND_FILE, normalize: () => { throw new Error("Unknown engine"); } };
    expect(parseLibraryRecords("{}", "s.json", sound).skipped)
      .toEqual([{ source: "s.json", reason: "Unknown engine." }]);
  });
});

describe("isNumberedCopyName", () => {
  it("recognises every name uniqueLibraryName gives", () => {
    const cases = [
      ["Alpha", ["Alpha"]], ["Alpha", ["Alpha", "Alpha 2"]], ["Pelog 12", ["Pelog 12"]],
      ["Pelog (2)", ["Pelog (2)"]], ["Default 5", ["Default", "Default 5"]], ["Default 5", ["Default", "Default 5", "Default 6"]],
    ];
    for (const [base, taken] of cases) {
      const name = uniqueLibraryName(base, taken);
      expect(isNumberedCopyName(name, base), `${base} → ${name}`).toBe(true);
    }
    const long = "S".repeat(20);
    const short = uniqueLibraryName(long, [long], { maxLength: 20 });
    expect(short).toBe(`${"S".repeat(18)} 2`);
    expect(isNumberedCopyName(short, long, { maxLength: 20 })).toBe(true);
  });

  it("refuses names it could not give", () => {
    expect(isNumberedCopyName("Pelog 12", "Pelog 13")).toBe(false);
    // "Pelog 12" continues to "Pelog 13" only when a plain "Pelog" is taken.
    expect(isNumberedCopyName("Pelog 13", "Pelog 12", { taken: ["Pelog 12", "Pelog 13"] })).toBe(false);
    expect(isNumberedCopyName("Pelog 13", "Pelog 12", { taken: ["Pelog", "Pelog 12", "Pelog 13"] })).toBe(true);
    expect(isNumberedCopyName("Pelog 13", "Pelog 12", { reserved: ["Pelog"], taken: [] })).toBe(true);
    expect(isNumberedCopyName("Default 4", "Default 5")).toBe(false);
    expect(isNumberedCopyName("Alpha 1", "Alpha")).toBe(false);
    expect(isNumberedCopyName("Alpha Beta", "Alpha")).toBe(false);
    expect(isNumberedCopyName("Alpha 2", "Alpha B")).toBe(false);
    expect(isNumberedCopyName("Pelog (1)", "Pelog")).toBe(false);
    expect(isNumberedCopyName(`${"S".repeat(18)} 2`, "S".repeat(20))).toBe(false);
  });
});

describe("uniqueLibraryName", () => {
  it("keeps a number that belongs to the name and counts copies in brackets", () => {
    expect(uniqueLibraryName("Pelog 12", ["Pelog 12"])).toBe("Pelog 12 (2)");
    expect(uniqueLibraryName("Pelog 12", ["Pelog 12", "Pelog 12 (2)"])).toBe("Pelog 12 (3)");
    expect(uniqueLibraryName("Pelog 12 (2)", ["Pelog 12", "Pelog 12 (2)"])).toBe("Pelog 12 (3)");
    expect(uniqueLibraryName("Pelog 12", ["Pelog 12"], { maxLength: 10 })).toBe("Pelog (2)");
  });

  it("keeps a free name and numbers a taken or built-in one", () => {
    expect(uniqueLibraryName("Pelog", [])).toBe("Pelog");
    expect(uniqueLibraryName("Pelog", ["Pelog"])).toBe("Pelog 2");
    expect(uniqueLibraryName("Pelog", ["Pelog", "Pelog 2"])).toBe("Pelog 3");
    expect(uniqueLibraryName("12-EDO", [], { reserved: ["12-EDO"] })).toBe("12-EDO 2");
    expect(uniqueLibraryName("12-EDO", [], { reserved: (n) => n.startsWith("12-EDO") && n !== "12-EDO 3" }))
      .toBe("12-EDO 3");
  });

  it("continues a trailing number and uses the fallback for blank names", () => {
    expect(uniqueLibraryName("Set 4", ["Set", "Set 4"])).toBe("Set 5");
    expect(uniqueLibraryName("Set 4", ["Set", "Set 4", "Set 5"])).toBe("Set 6");
    expect(uniqueLibraryName("  ", ["User Tuning"], { fallback: "User Tuning" })).toBe("User Tuning 2");
  });

  it("shortens the stem to fit a length limit", () => {
    expect(uniqueLibraryName("abcdef", ["abcdef"], { maxLength: 6 })).toBe("abcd 2");
    expect(uniqueLibraryName("abcdefgh", [], { maxLength: 6 })).toBe("abcdef");
  });
});

describe("addToLibrary", () => {
  it("appends, renames duplicates within the import too, and never overwrites", () => {
    const existing = [{ name: "A", v: 1 }];
    const { library, renamed } = addToLibrary(existing, [{ name: "A", v: 2 }, { name: "A", v: 3 }, { name: "B" }]);
    expect(library).toEqual([{ name: "A", v: 1 }, { name: "A 2", v: 2 }, { name: "A 3", v: 3 }, { name: "B" }]);
    expect(renamed).toEqual([{ from: "A", to: "A 2" }, { from: "A", to: "A 3" }]);
    expect(existing).toEqual([{ name: "A", v: 1 }]);
  });
});

describe("importReport", () => {
  it("says what was imported, renamed and skipped", () => {
    expect(importReport({
      label: "tuning", added: 3,
      renamed: [{ from: "Pelog", to: "Pelog 2" }],
      skipped: [{ source: "x.json", reason: "not valid JSON." }],
    })).toEqual({
      text: "Imported 3 tunings. Renamed 1: Pelog → Pelog 2. Skipped 1: x.json: not valid JSON.",
      isError: false,
    });
    expect(importReport({ label: "sound", added: 1 }).text).toBe("Imported 1 sound.");
  });

  it("is an error only when nothing was imported", () => {
    expect(importReport({ label: "sequence", skipped: [{ source: "a.json", reason: "not valid JSON." }] }))
      .toEqual({ text: "No sequences imported. Skipped 1: a.json: not valid JSON.", isError: true });
  });
});

describe("libraryExportFile", () => {
  it("writes one record as an object and several as an array", () => {
    const one = libraryExportFile(BINDINGS_FILE, { name: "Keys" }, "My Keys");
    expect(one).toEqual({ json: JSON.stringify({ name: "Keys" }, null, 2), filename: "my-keys.json" });
    const all = libraryExportFile(SEQUENCE_FILE, [{ name: "A" }], "All sequences", { indent: 0 });
    expect(all).toEqual({ json: '[{"name":"A"}]', filename: "all-sequences.json" });
    expect(libraryExportFile(TUNING_FILE, [], "x")).toBeNull();
  });
});

describe("downloadJson", () => {
  afterEach(() => vi.restoreAllMocks());

  it("downloads through a temporary link", () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    downloadJson({ json: "{}", filename: "a.json" });
    expect(click).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  });
});

describe("importLibraryFiles", () => {
  it("reads, parses, adds and reports in one step", async () => {
    const result = await importLibraryFiles(
      [file("A.json", { name: "A", scale: ["2/1"] }), file("bad.json", "{")],
      [{ name: "A", scale: ["3/1"] }],
      { ...tuning, reserved: ["12-EDO"] },
    );
    expect(result.library.map((r) => r.name)).toEqual(["A", "A 2"]);
    expect(result.report.text).toBe("Imported 1 tuning. Renamed 1: A → A 2. Skipped 1: bad.json: not valid JSON.");
  });

  it("uses an area's own file parser", async () => {
    const parseFile = vi.fn(async (text, name) => ({ records: [{ name: name.replace(".scl", ""), text }], skipped: [] }));
    const result = await importLibraryFiles([file("Just.scl", "! scl")], [], { kind: TUNING_FILE, parseFile });
    expect(result.library).toEqual([{ name: "Just", text: "! scl" }]);
    expect(parseFile).toHaveBeenCalledWith("! scl", "Just.scl");
  });
});
