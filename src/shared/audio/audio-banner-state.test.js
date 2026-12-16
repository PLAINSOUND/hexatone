import { expect, it } from "vitest";
import { audioBannerState, TAP_TO_RESTART, TAP_TO_START } from "./audio-banner-state.js";

it("keeps a pending bank choice or startup failure visible during engine startup, with Retry and Report", () => {
  const state = { status: "Output unavailable", kind: "failed", starting: true, needsStart: true };
  expect(audioBannerState(state)).toEqual({ message: state.status, retry: true, report: true });
  expect(audioBannerState({ ...state, choice: "Choose a bank" }).message).toBe("Choose a bank");
});

it("shows startup progress, then asks for a tap if audio is still stopped", () => {
  const state = { status: TAP_TO_RESTART, kind: "stopped", needsStart: true };
  expect(audioBannerState({ ...state, starting: true })).toEqual({ message: "Starting audio…" });
  expect(audioBannerState(state)).toEqual({ message: TAP_TO_RESTART, tap: true });
  expect(audioBannerState({ needsStart: true })).toEqual({ message: TAP_TO_RESTART, tap: true });
  expect(audioBannerState({ status: "", kind: "" })).toBeNull();
});

it("asks Safari for its startup gesture", () => {
  expect(audioBannerState({ startPrompt: true, starting: true, needsStart: true })).toEqual({ message: TAP_TO_START, tap: true });
  expect(audioBannerState({ startPrompt: false, starting: false, needsStart: false })).toBeNull();
});

it("asks for a gesture before the first one, even while sounds load or a restore runs", () => {
  const state = { needsStart: true, beforeGesture: true };
  expect(audioBannerState(state)).toEqual({ message: TAP_TO_START, tap: true });
  expect(audioBannerState({ ...state, starting: true }).message).toBe(TAP_TO_START);
  expect(audioBannerState({ ...state, kind: "starting", status: "Starting audio…" }).message).toBe(TAP_TO_START);
  // Audio already running before any gesture: nothing to ask for.
  expect(audioBannerState({ beforeGesture: true, needsStart: false })).toBeNull();
  // After a gesture, starting is real.
  expect(audioBannerState({ needsStart: true, starting: true }).message).toBe("Starting audio…");
});

it("never asks for the tap again while an accepted tap's attempt runs", () => {
  // Restore returned but audio is not running yet; before and after the first gesture; Safari prompt.
  for (const state of [
    { needsStart: true },
    { needsStart: true, beforeGesture: true },
    { startPrompt: true, needsStart: true },
    { kind: "stopped", needsStart: true },
  ]) {
    expect(audioBannerState({ ...state, tapAccepted: true })).toEqual({ message: "Starting audio…" });
  }
  expect(audioBannerState({ needsStart: true, tapAccepted: true, status: "Restoring audio…", kind: "starting" }))
    .toEqual({ message: "Restoring audio…" });
  // A failure still offers Retry and Report.
  expect(audioBannerState({ needsStart: true, tapAccepted: true, status: "Couldn't restore FluidSynth.", kind: "failed" }))
    .toEqual({ message: "Couldn't restore FluidSynth.", retry: true, report: true });
  // Once the attempt ends, a stopped context asks again.
  expect(audioBannerState({ needsStart: true })).toEqual({ message: TAP_TO_RESTART, tap: true });
});

it("shows a recovery's own progress message while audio is restoring", () => {
  expect(audioBannerState({ status: "FluidSynth waiting for notes to end…", kind: "starting", starting: true }))
    .toEqual({ message: "FluidSynth waiting for notes to end…" });
});
