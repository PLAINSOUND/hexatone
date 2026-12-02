import { expect, it } from "vitest";
import { soundfontAdmission, soundfontCacheBudget } from "./cache-budget.js";

it.each([
  [{ userAgent: "iPhone" }, 384],
  [{ userAgent: "Android" }, 384],
  [{ userAgent: "iPad" }, 384],
  [{ userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 }, 384],
  [{ userAgent: "Macintosh", maxTouchPoints: 0 }, 2048],
  [{ userAgent: "Windows NT", maxTouchPoints: 10 }, 2048],
])("chooses a cache budget for %j", (device, mib) => {
  expect(soundfontCacheBudget(device)).toBe(mib * 1024 * 1024);
});

it("distinguishes a full preload budget from a bank too large to play alone", () => {
  const cache = { budgetBytes: 100, estimatedBytes: 60 };
  expect(soundfontAdmission(20, cache)).toMatchObject({ fitsAlone: true, fitsAlongside: true });
  expect(soundfontAdmission(21, cache)).toMatchObject({ fitsAlone: true, fitsAlongside: false });
  expect(soundfontAdmission(51, cache)).toMatchObject({ fitsAlone: false, fitsAlongside: false });
});
