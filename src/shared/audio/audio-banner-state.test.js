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
    .toBe("Tap or click the keyboard, or press Start Audio, to play the built-in sounds.");
  expect(audioBannerMessage({ startPrompt: false, starting: true, needsStart: true })).toBe("Starting audio…");
  expect(audioBannerMessage({ startPrompt: false, starting: false, needsStart: false })).toBeNull();
  expect(audioBannerMessage({ needsStart: true })).toContain("Retry");
});

it("asks for a gesture before the first one, even while sounds load or a restore runs", () => {
  const state = { needsStart: true, beforeGesture: true };
  expect(audioBannerMessage(state)).toBe("Tap or click the keyboard, or press Start Audio, to play the built-in sounds.");
  expect(audioBannerMessage({ ...state, starting: true }))
    .toBe("Loading sounds. Tap or click the keyboard, or press Start Audio, to play them.");
  expect(audioBannerMessage({ ...state, starting: true, kind: "starting", status: "Starting audio…" })).toMatch(/^Loading sounds\. Tap/);
  // Audio already running before any gesture: nothing to ask for.
  expect(audioBannerMessage({ beforeGesture: true, needsStart: false })).toBeNull();
  // After a gesture, starting is real.
  expect(audioBannerMessage({ needsStart: true, starting: true })).toBe("Starting audio…");
});
