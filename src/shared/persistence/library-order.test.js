import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadLibraryOrder,
  moveLibraryRecord,
  orderedLibrary,
  orderLibrary,
  replaceInLibrary,
  saveLibraryOrder,
  saveLibraryRecord,
  subscribeLibraryOrder,
} from "./library-order.js";

const lib = (...names) => names.map((name) => ({ name }));
const names = (records) => records.map((record) => record.name);

beforeEach(() => localStorage.clear());

describe("order mode", () => {
  it("defaults to A–Z and remembers Custom per library", () => {
    expect(loadLibraryOrder("tunings")).toBe("az");
    const changed = vi.fn();
    const stop = subscribeLibraryOrder(changed);
    saveLibraryOrder("tunings", "custom");
    stop();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(loadLibraryOrder("tunings")).toBe("custom");
    expect(loadLibraryOrder("sounds")).toBe("az");
  });

  it("ignores unreadable storage", () => {
    localStorage.setItem("hexatone_library_order", "{");
    expect(loadLibraryOrder("tunings")).toBe("az");
  });
});

describe("ordering", () => {
  it("sorts A–Z naturally or keeps the stored order", () => {
    const records = lib("b 10", "a", "b 2");
    expect(names(orderLibrary(records, "az"))).toEqual(["a", "b 2", "b 10"]);
    expect(names(orderLibrary(records, "custom"))).toEqual(["b 10", "a", "b 2"]);
    saveLibraryOrder("sequences", "custom");
    expect(names(orderedLibrary("sequences", records))).toEqual(["b 10", "a", "b 2"]);
    expect(names(orderedLibrary("tunings", records))).toEqual(["a", "b 2", "b 10"]);
  });

  it("moves a record one place and stops at the ends", () => {
    const records = lib("a", "b", "c");
    expect(names(moveLibraryRecord(records, "b", -1))).toEqual(["b", "a", "c"]);
    expect(names(moveLibraryRecord(records, "b", 1))).toEqual(["a", "c", "b"]);
    expect(moveLibraryRecord(records, "a", -1)).toBe(records);
    expect(moveLibraryRecord(records, "missing", 1)).toBe(records);
  });
});

describe("saveLibraryOrder", () => {
  it("says whether the setting was stored", () => {
    expect(saveLibraryOrder("tunings", "custom")).toBe(true);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    });
    try {
      expect(saveLibraryOrder("sounds", "custom")).toBe(false);
    } finally { write.mockRestore(); }
    expect(loadLibraryOrder("sounds")).toBe("az");
  });
});

describe("saveLibraryRecord", () => {
  const nameOptions = { reserved: ["Pelog"] };
  it("numbers a new name that a built-in uses, in either conflict mode", () => {
    for (const conflict of ["overwrite", "rename"]) {
      const result = saveLibraryRecord(lib("a", "Pelog 2"), { name: "Pelog" }, { conflict, nameOptions });
      expect(names(result.library)).toEqual(["a", "Pelog 2", "Pelog 3"]);
      expect(result.renamed).toEqual({ from: "Pelog", to: "Pelog 3" });
    }
    const renamed = saveLibraryRecord(lib("a", "b"), { name: "Pelog" }, { attachedName: "b", nameOptions });
    expect(names(renamed.library)).toEqual(["a", "Pelog 2"]);
  });

  it("lets an entry that already has a built-in's name keep it", () => {
    const result = saveLibraryRecord(lib("Pelog", "a"), { name: "Pelog" }, { attachedName: "Pelog", nameOptions });
    expect(names(result.library)).toEqual(["Pelog", "a"]);
    expect(result.renamed).toBeNull();
  });
});

describe("replaceInLibrary", () => {
  it("keeps the place on save and rename, and drops an overwritten entry", () => {
    const records = lib("a", "b", "c");
    expect(names(replaceInLibrary(records, "b", { name: "b" }))).toEqual(["a", "b", "c"]);
    expect(names(replaceInLibrary(records, "b", { name: "x" }))).toEqual(["a", "x", "c"]);
    expect(names(replaceInLibrary(records, "b", { name: "c" }))).toEqual(["a", "c"]);
    expect(names(replaceInLibrary(records, "", { name: "d" }))).toEqual(["a", "b", "c", "d"]);
    expect(names(replaceInLibrary(records, "", { name: "a" }))).toEqual(["a", "b", "c"]);
  });
});
