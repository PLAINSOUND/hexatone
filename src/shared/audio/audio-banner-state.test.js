import { expect, it } from "vitest";
import { audioBannerMessage } from "./audio-banner-state.js";

it("keeps a pending bank choice or startup failure visible during engine startup", () => {
  const state = { status: "Output unavailable", kind: "failed", starting: true, needsStart: true };
  expect(audioBannerMessage(state)).toBe(state.status);
  expect(audioBannerMessage({ ...state, choice: "Choose a bank" })).toBe("Choose a bank");
});

it("shows startup progress, then the stopped message if recovery is still needed", () => {
  const state = { status: "Audio paused", kind: "stopped", needsStart: true };
  expect(audioBannerMessage({ ...state, starting: true })).toBe("Starting audio…");
  expect(audioBannerMessage(state)).toBe(state.status);
  expect(audioBannerMessage({ status: "Recovery succeeded", kind: "" })).toBeNull();
});

it("offers Start Audio while Safari is waiting for its startup gesture", () => {
  expect(audioBannerMessage({ startPrompt: true, starting: true, needsStart: true }))
    .toBe("Tap the canvas or press Start Audio to play the built-in sounds.");
  expect(audioBannerMessage({ startPrompt: false, starting: true, needsStart: true })).toBe("Starting audio…");
  expect(audioBannerMessage({ startPrompt: false, starting: false, needsStart: false })).toBeNull();
  expect(audioBannerMessage({ needsStart: true })).toContain("Retry");
});
