import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WorkspaceExportPanel from "./workspace-export-panel.jsx";
import { registerWorkspaceSource } from "../workspace/workspace-source.js";
import { loadUserTunings, saveUserTunings } from "../../hexatone_tab/user-tunings.js";
import { normalizeTuningRecord } from "../../hexatone_tab/tuning-record.js";

const tuning = (name, scale) => normalizeTuningRecord({ name, scale, equivSteps: scale.length });
let unregister;
let downloads;

function register({ tuningDirty = false } = {}) {
  unregister = registerWorkspaceSource(() => ({
    tuning: {
      settings: { ...tuning("Mine", ["9/8", "2/1"]) }, controllerId: null, hejiNames: [], modulationLibrary: [],
      activeSource: tuningDirty ? "" : "user", activePresetName: tuningDirty ? "" : "Mine", isPresetDirty: false,
      onSaved: vi.fn(),
    },
    sequence: {
      name: "", savedName: "", source: "", builtInName: "", description: "", snapshotLabelMode: "labels",
      autoCreateBars: true, legatoMode: "per-note", tempi: [], snapshots: [], bars: [], repeats: [], onSaved: vi.fn(),
    },
    sound: { settings: {}, mixer: {}, markSaved: vi.fn() },
    bindings: { presets: [], selected: "", builtin: false, dirty: false, metadata: { name: "", description: "" } },
  }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  saveUserTunings([tuning("Mine", ["9/8", "2/1"])]);
  downloads = [];
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() {
    downloads.push(this.download);
  });
});

afterEach(() => {
  unregister?.();
  cleanup();
  vi.restoreAllMocks();
});

it("shows what would be exported, then saves ticked work and exports in one click", async () => {
  register({ tuningDirty: true });
  render(<WorkspaceExportPanel />);
  expect((await screen.findByText(/^1 tuning, 0 sequences, \d+ sounds?, 0 keybinding sets$/))).toBeTruthy();
  const option = await screen.findByLabelText(/^Automatically save current tabs \(Mine/);
  expect(option.checked).toBe(true);
  expect(downloads).toEqual([]);
  fireEvent.click(screen.getByText("Export Workspace"));
  const report = await screen.findByRole("status");
  expect(report.textContent).toMatch(/^Exported workspace: 2 tunings, /);
  expect(report.textContent).toContain("Saved: Tuning “Mine 2”");
  expect(report.textContent).toContain("Mine → Mine 2");
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Mine 2"]);
  expect(downloads[0]).toMatch(/^hexatone-workspace-/);
});

it("with automatic saving off, leaves out unsaved work, names it, and remembers the choice", async () => {
  register({ tuningDirty: true });
  render(<WorkspaceExportPanel />);
  fireEvent.click(await screen.findByLabelText(/^Automatically save current tabs \(Mine/));
  expect(localStorage.getItem("hexatone_workspace_autosave")).toBe("false");
  fireEvent.click(screen.getByText("Export Workspace"));
  expect((await screen.findByRole("status")).textContent).toMatch(/Not included \(unsaved\): Tuning “Mine”/);
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine"]);
});
