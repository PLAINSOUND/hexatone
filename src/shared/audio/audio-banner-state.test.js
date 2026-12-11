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
