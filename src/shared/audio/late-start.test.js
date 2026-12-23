import { expect, it } from "vitest";
import { LATE_START_MAX_FRAMES, lateStartFrames } from "./late-start.js";

it("catches up late starts up to the limit only", () => {
  expect(lateStartFrames(100, 100)).toBe(0);
  expect(lateStartFrames(200, 100)).toBe(0);
  expect(lateStartFrames(100, 228)).toBe(128);
  expect(lateStartFrames(0, LATE_START_MAX_FRAMES)).toBe(LATE_START_MAX_FRAMES);
  expect(lateStartFrames(0, LATE_START_MAX_FRAMES + 1)).toBe(0);
});
