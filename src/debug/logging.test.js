import { afterEach, describe, expect, it, vi } from "vitest";
import { debugEnabled, refreshDebugFlags } from "./logging.js";

const stubStorage = (initial) => {
  const store = new Map(initial ? [["hexatone_debug", initial]] : []);
  const storage = {
    getItem: vi.fn((key) => store.get(key) ?? null),
    setItem: (key, value) => store.set(key, String(value)),
  };
  vi.stubGlobal("localStorage", storage);
  return storage;
};

describe("debugEnabled", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    refreshDebugFlags();
  });

  it("reads storage once for repeated checks", () => {
    const storage = stubStorage("midi");
    expect(debugEnabled("midi")).toBe(true);
    expect(debugEnabled("osc")).toBe(false);
    expect(debugEnabled("midi")).toBe(true);
    expect(storage.getItem).toHaveBeenCalledTimes(1);
  });

  it("picks up a console change within a second", () => {
    vi.useFakeTimers();
    const storage = stubStorage("");
    expect(debugEnabled("midi")).toBe(false);
    storage.setItem("hexatone_debug", "all");
    expect(debugEnabled("midi")).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(debugEnabled("midi")).toBe(true);
  });

  it("re-reads when storage is replaced", () => {
    stubStorage("");
    expect(debugEnabled("midi")).toBe(false);
    stubStorage("midi");
    expect(debugEnabled("midi")).toBe(true);
  });
});
