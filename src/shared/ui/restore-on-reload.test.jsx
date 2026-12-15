import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, expect, it } from "vitest";
import RestoreOnReload, { resetRestoreOnReloadSession } from "./restore-on-reload.jsx";
import { restoresOnReload } from "../persistence/restore-preferences.js";

const labels = ["Tunings", "Sequences", "Built-in Sounds", "Keep downloaded SoundFonts", "MIDI settings", "Keybindings"];

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetRestoreOnReloadSession();
});

it("opens on a fresh start with everything restored", () => {
  render(<RestoreOnReload />);
  for (const label of labels) expect(screen.getByLabelText(label).checked).toBe(true);
});

it("stores each choice under its own key, keeping the existing Sound and MIDI keys", () => {
  render(<RestoreOnReload />);
  fireEvent.click(screen.getByLabelText("Built-in Sounds"));
  fireEvent.click(screen.getByLabelText("MIDI settings"));
  fireEvent.click(screen.getByLabelText("Keybindings"));
  expect(localStorage.getItem("hexatone_restore_sound_on_reload")).toBe("false");
  expect(localStorage.getItem("hexatone_restore_midi_on_reload")).toBe("false");
  expect(restoresOnReload("keybindings")).toBe(false);
  expect(restoresOnReload("tunings")).toBe(true);
});

it("honours an earlier choice not to restore tunings and sequences", () => {
  localStorage.setItem("hexatone_persist_on_reload", "false");
  render(<RestoreOnReload />);
  expect(screen.getByLabelText("Tunings").checked).toBe(false);
  expect(screen.getByLabelText("Sequences").checked).toBe(false);
  expect(screen.getByLabelText("Built-in Sounds").checked).toBe(true);
});

it("keeps every tab's fieldset in step", () => {
  render(<><RestoreOnReload /><RestoreOnReload /></>);
  fireEvent.click(screen.getAllByLabelText("Sequences")[0]);
  expect(screen.getAllByLabelText("Sequences")[1].checked).toBe(false);
  fireEvent.click(screen.getAllByRole("button", { name: "Hide Export & Reload Options" })[0]);
  expect(screen.queryAllByLabelText("Sequences")).toHaveLength(0);
});

it("stays collapsed on the next start, unless nothing is restored", () => {
  render(<RestoreOnReload />);
  fireEvent.click(screen.getByRole("button", { name: "Hide Export & Reload Options" }));
  cleanup();
  resetRestoreOnReloadSession();
  render(<RestoreOnReload />);
  expect(screen.queryByLabelText("Tunings")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show Export & Reload Options" }));
  for (const label of labels) fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("button", { name: "Hide Export & Reload Options" }));
  cleanup();
  resetRestoreOnReloadSession();
  render(<RestoreOnReload />);
  expect(screen.getByLabelText("Tunings").checked).toBe(false);
});

it("selects none, then all, with one button", () => {
  render(<RestoreOnReload />);
  fireEvent.click(screen.getByRole("button", { name: "Select None" }));
  for (const label of labels) expect(screen.getByLabelText(label).checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Select All" }));
  for (const label of labels) expect(screen.getByLabelText(label).checked).toBe(true);
  fireEvent.click(screen.getByLabelText("Keybindings"));
  expect(screen.getByRole("button", { name: "Select All" })).toBeTruthy();
});

it("keeps downloaded SoundFonts independently of which sound is restored", () => {
  render(<RestoreOnReload />);
  fireEvent.click(screen.getByLabelText("Built-in Sounds"));
  expect(restoresOnReload("sounds")).toBe(false);
  expect(restoresOnReload("soundfonts")).toBe(true);
});
