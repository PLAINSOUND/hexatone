import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadLibraryOrder,
  moveLibraryRecord,
  orderedLibrary,
  orderLibrary,
  replaceInLibrary,
  saveLibraryOrder,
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
