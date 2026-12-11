import { expect, it } from "vitest";
import { soundfontAdmission, soundfontCacheBudget } from "./cache-budget.js";

it.each([
  [{ userAgent: "iPhone" }, 1024],
  [{ userAgent: "iPad" }, 1024],
  [{ userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 }, 1024],
  [{ userAgent: "Android" }, 1024],
  [{ userAgent: "Android", deviceMemory: 8 }, 2048],
  [{ userAgent: "Android", deviceMemory: 4 }, 1024],
  [{ userAgent: "Android", deviceMemory: 2 }, 512],
  [{ userAgent: "Macintosh", maxTouchPoints: 0 }, 3072],
  [{ userAgent: "Windows NT", maxTouchPoints: 10 }, 3072],
])("chooses a cache budget for %j", (device, mib) => {
  expect(soundfontCacheBudget(device)).toBe(mib * 1024 * 1024);
});

it("ignores a stored allotment from earlier versions", () => {
  localStorage.setItem("fluidsynth_soundfont_memory_limit", String(384 * 1024 * 1024));
  expect(soundfontCacheBudget({ userAgent: "iPhone" })).toBe(1024 * 1024 * 1024);
  localStorage.removeItem("fluidsynth_soundfont_memory_limit");
});

it("distinguishes a full preload budget from a bank too large to play alone", () => {
  const cache = { budgetBytes: 100, estimatedBytes: 60 };
  expect(soundfontAdmission(20, cache)).toMatchObject({ fitsAlone: true, fitsAlongside: true });
  expect(soundfontAdmission(21, cache)).toMatchObject({ fitsAlone: true, fitsAlongside: false });
  expect(soundfontAdmission(51, cache)).toMatchObject({ fitsAlone: false, fitsAlongside: false });
});
