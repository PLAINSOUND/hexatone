import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import AudioDiagnostics from "./audio-diagnostics.jsx";
import { measureEventToSound } from "../shared/audio/event-to-sound.js";
import { setTouchInputMode } from "../shared/keyboard/touch-input-mode.js";
import { getLatencyMeasurementEnabled, setLatencyMeasurementEnabled } from "../shared/audio/runtime-diagnostics.js";

vi.mock("../shared/audio/event-to-sound.js", () => ({ measureEventToSound: vi.fn() }));

afterEach(() => { cleanup(); setTouchInputMode("auto"); setLatencyMeasurementEnabled(false); });
it("keeps latency measurement opt-in", () => {
  render(<AudioDiagnostics keysRef={{ current: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "Show Diagnostics settings" }));
  const toggle = screen.getByRole("checkbox", { name: "Measure audio latency" });
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(getLatencyMeasurementEnabled()).toBe(true);
  fireEvent.click(toggle);
  expect(getLatencyMeasurementEnabled()).toBe(false);
});
it("switches input immediately and saves through the existing report action", () => {
  const configureTouchInput = vi.fn();
  const save = vi.fn();
  render(<AudioDiagnostics keysRef={{ current: { configureTouchInput } }} onSaveReport={save} />);
  fireEvent.click(screen.getByRole("button", { name: "Show Diagnostics settings" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Touchscreen events" }), { target: { value: "pointer" } });
  expect(configureTouchInput).toHaveBeenCalledWith("pointer");
  fireEvent.click(screen.getByRole("button", { name: "Save audio report" }));
  expect(save).toHaveBeenCalledOnce();
});

it("starts collapsed and keeps measurement state when closed", () => {
  render(<AudioDiagnostics keysRef={{ current: null }} />);
  const disclosure = screen.getByRole("button", { name: "Show Diagnostics settings" });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(disclosure);
  fireEvent.click(screen.getByRole("checkbox", { name: "Measure audio latency" }));
  fireEvent.click(screen.getByRole("button", { name: "Hide Diagnostics settings" }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(getLatencyMeasurementEnabled()).toBe(true);
});

it("keeps the microphone probe disabled until latency measurement is on", () => {
  render(<AudioDiagnostics keysRef={{ current: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "Show Diagnostics settings" }));
  const probe = screen.getByRole("button", { name: "Measure speaker-to-microphone delay" });
  expect(probe.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Measure audio latency" }));
  expect(probe.disabled).toBe(false);
});
it("reports a probe failure when microphone input is unavailable", async () => {
  render(<AudioDiagnostics keysRef={{ current: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "Show Diagnostics settings" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Measure audio latency" }));
  fireEvent.click(screen.getByRole("button", { name: "Measure speaker-to-microphone delay" }));
  await screen.findByText(/Measurement failed: Microphone input is not available/);
});

it("listens for event-to-sound delays until stopped, only while measuring", async () => {
  let resolve;
  measureEventToSound.mockImplementation(({ signal }) => new Promise(done => {
    resolve = done;
    signal.addEventListener("abort", () => done({ bySource: { midi: { count: 2, median: 21, min: 20, max: 22 } } }));
  }));
  render(<AudioDiagnostics keysRef={{ current: null }} />);
  fireEvent.click(screen.getByRole("button", { name: "Show Diagnostics settings" }));
  const button = screen.getByRole("button", { name: "Measure event-to-sound delay" });
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Measure audio latency" }));
  fireEvent.click(button);
  await screen.findByText(/Listening: play single notes/);
  expect(screen.getByRole("button", { name: "Measure speaker-to-microphone delay" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await screen.findByText("Event to sound: MIDI: median 21.0 ms (20.0–22.0 ms), 2 notes.");
  expect(resolve).toBeTypeOf("function");
});

it("serializes manual recovery and keeps each action connected to its own handler", async () => {
  let finish;
  const cycle = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const restart = vi.fn(), recreate = vi.fn();
  render(<AudioDiagnostics keysRef={{ current: null }} onCycleContexts={cycle}
    onRestartFluidSynthWorklet={restart} onRecreateContexts={recreate} />);
  fireEvent.click(screen.getByRole("button", { name: "Show Diagnostics settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Suspend & Resume Audio" }));
  const worklet = screen.getByRole("button", { name: "Restart FluidSynth worklet" });
  expect(worklet.disabled).toBe(true);
  finish();
  await screen.findByText("Suspend & Resume Audio completed.");
  fireEvent.click(worklet);
  await screen.findByText("Restart FluidSynth worklet completed.");
  fireEvent.click(screen.getByRole("button", { name: "Recreate audio contexts" }));
  await screen.findByText("Recreate audio contexts completed.");
  for (const action of [cycle, restart, recreate]) expect(action).toHaveBeenCalledOnce();
});
