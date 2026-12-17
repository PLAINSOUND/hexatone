import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WorkspaceExportPanel from "./workspace-export-panel.jsx";
import { registerWorkspaceSource } from "../workspace/workspace-source.js";
import { loadUserTunings, saveUserTunings } from "../../hexatone_tab/user-tunings.js";
import { normalizeTuningRecord, tuningFileRecord } from "../../hexatone_tab/tuning-record.js";

const tuning = (name, scale) => normalizeTuningRecord({ name, scale, equivSteps: scale.length });
let unregister;
let downloads;

function register({ tuningDirty = false, bindings = [], onLoadUser = vi.fn(), release = vi.fn() } = {}) {
  unregister = registerWorkspaceSource(() => ({
    tuning: {
      settings: { ...tuning("Mine", ["9/8", "2/1"]) }, controllerId: null, hejiNames: [], modulationLibrary: [],
      activeSource: tuningDirty ? "" : "user", activePresetName: tuningDirty ? "" : "Mine", isPresetDirty: false,
      onSaved: vi.fn(), onLoadUser,
    },
    sequence: {
      name: "", savedName: "", source: "", builtInName: "", description: "", snapshotLabelMode: "labels",
      autoCreateBars: true, legatoMode: "per-note", tempi: [], snapshots: [], bars: [], repeats: [], onSaved: vi.fn(),
    },
    sound: { settings: {}, mixer: {}, markSaved: vi.fn() },
    bindings: { presets: [], selected: "", builtin: false, dirty: bindings.length > 0, bindings,
      metadata: { name: "", description: "" },
      setPresets: vi.fn(), selectPreset: vi.fn() },
    release,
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
  delete window.showSaveFilePicker;
  unregister?.();
  cleanup();
  vi.restoreAllMocks();
});

it("shows what would be exported, then saves ticked work and exports in one click", async () => {
  register({ tuningDirty: true });
  render(<WorkspaceExportPanel />);
  expect((await screen.findByText(/^Current Workspace: 1 tuning, 0 sequences, \d+ sounds?, 0 keybinding sets$/))).toBeTruthy();
  const option = await screen.findByLabelText(/^Automatically save current tabs \(Mine/);
  expect(option.checked).toBe(true);
  expect(downloads).toEqual([]);
  fireEvent.click(screen.getByText("Export Workspace"));
  const report = await screen.findByRole("status");
  expect(report.textContent).toMatch(/^Workspace download started: 2 tunings, /);
  expect(report.textContent).toContain("Saved: Tuning “Mine 2”");
  expect(report.textContent).toContain("Mine → Mine 2");
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Mine 2"]);
  expect(downloads[0]).toMatch(/^hexatone-workspace-/);
});

it("writes through the save dialog, and a cancel there saves nothing and reports nothing", async () => {
  register({ tuningDirty: true });
  const abort = Object.assign(new Error("cancelled"), { name: "AbortError" });
  window.showSaveFilePicker = vi.fn().mockRejectedValueOnce(abort);
  render(<WorkspaceExportPanel />);
  await screen.findByLabelText(/^Automatically save current tabs \(Mine/);
  fireEvent.click(screen.getByText("Export Workspace"));
  await waitFor(() => expect(window.showSaveFilePicker).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByText("Export Workspace").disabled).toBe(false));
  expect(screen.queryByRole("status")).toBeNull();
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine"]);

  const written = [];
  window.showSaveFilePicker.mockResolvedValueOnce({
    createWritable: async () => ({ write: async (json) => written.push(json), close: async () => {} }),
  });
  fireEvent.click(screen.getByText("Export Workspace"));
  expect((await screen.findByRole("status")).textContent).toMatch(/^Exported workspace: 2 tunings, /);
  expect(window.showSaveFilePicker).toHaveBeenLastCalledWith(expect.objectContaining({
    suggestedName: expect.stringMatching(/^hexatone-workspace-/),
  }));
  expect(JSON.parse(written[0]).type).toBe("hexatone-workspace");
  expect(downloads).toEqual([]);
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

const workspaceFile = (value) => new File([JSON.stringify(value)], "shared.json");
const chooseFile = (file) => fireEvent.change(screen.getByLabelText("Workspace file"), { target: { files: [file] } });

it("previews a workspace file, changes nothing until Import, then adds and reports", async () => {
  register();
  render(<WorkspaceExportPanel />);
  chooseFile(workspaceFile({ type: "hexatone-workspace", version: 1, writtenBy: "Hexatone 3", sections: {
    tunings: { records: [tuningFileRecord(tuning("Mine", ["5/4", "2/1"]))], selected: { source: "user", name: "Mine" } },
  } }));
  expect(await screen.findByText("shared.json · Hexatone 3")).toBeTruthy();
  expect(screen.getByText("1 tuning (1 renamed)")).toBeTruthy();
  expect(screen.getByLabelText("Import sequences").disabled).toBe(true);
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine"]);
  fireEvent.click(screen.getByText("Import"));
  expect((await screen.findByRole("status")).textContent).toBe("Imported workspace: 1 tuning.\nRenamed: Mine → Mine 2.");
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Mine 2"]);
  expect(screen.queryByText("shared.json · Hexatone 3")).toBeNull();
  // Starting another import, or cancelling it, clears the last report.
  fireEvent.click(screen.getByText("Import Workspace"));
  expect(screen.queryByRole("status")).toBeNull();
});

it("warns about unsaved work only when Load Tabs would open over it", async () => {
  register({ tuningDirty: true });
  render(<WorkspaceExportPanel />);
  chooseFile(workspaceFile({ type: "hexatone-workspace", version: 1, sections: {
    tunings: { records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: { source: "user", name: "Other" } },
  } }));
  const loadTabs = await screen.findByLabelText("Load Tabs");
  expect(screen.queryByText("Unsaved work will be replaced.")).toBeNull();
  fireEvent.click(loadTabs);
  expect(screen.getByText("Unsaved work will be replaced.")).toBeTruthy();
  expect(screen.queryByLabelText("Load Keybinding")).toBeNull();
});

it("asks before Replace removes saved items", async () => {
  register();
  render(<WorkspaceExportPanel />);
  chooseFile(workspaceFile({ type: "hexatone-workspace", version: 1, sections: {
    tunings: { records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: null },
  } }));
  const mode = await screen.findByLabelText("Import tunings");
  expect(screen.queryByLabelText(/^Automatically save current tabs/)).toBeNull();
  expect(screen.getByText("Export Workspace").disabled).toBe(true);
  fireEvent.change(mode, { target: { value: "replace" } });
  await waitFor(() => expect(screen.getByText(/replaces 1/)).toBeTruthy());
  fireEvent.click(screen.getByText("Import"));
  expect(await screen.findByText("Replace 1 tuning with 1?")).toBeTruthy();
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine"]);
  fireEvent.click(screen.getByText("Yes, replace"));
  await waitFor(() => expect(loadUserTunings().map((record) => record.name)).toEqual(["Other"]));
});

it("does not offer Replace for a library whose records are all unreadable", async () => {
  register();
  render(<WorkspaceExportPanel />);
  chooseFile(workspaceFile({ type: "hexatone-workspace", version: 1, sections: {
    tunings: { records: [{ type: "hexatone-tuning", version: 1, name: "Bad" }], selected: null },
  } }));
  const mode = await screen.findByLabelText("Import tunings");
  const replace = [...mode.options].find((option) => option.value === "replace");
  expect(replace.disabled).toBe(true);
  expect(replace.title).toBe("No tunings in this file can be read.");
  expect([...mode.options].find((option) => option.value === "add").disabled).toBe(false);
});

it("says which keybindings Replace would leave recalling a missing tuning", async () => {
  register({ bindings: [{
    target: { id: "recall:tuning:user:Mine", label: "Recall User Tuning · Mine", min: 0, max: 1, step: 1 },
    source: { type: "Key", code: "KeyA" }, low: 0, high: 1, mode: "recall",
  }] });
  render(<WorkspaceExportPanel />);
  chooseFile(workspaceFile({ type: "hexatone-workspace", version: 1, sections: {
    tunings: { records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: null },
  } }));
  const mode = await screen.findByLabelText("Import tunings");
  expect(screen.queryByText(/recall missing items/)).toBeNull();
  expect(screen.queryByText(/^Keybinding sets in this file/)).toBeNull();
  fireEvent.change(mode, { target: { value: "replace" } });
  expect(await screen.findByText("After import, your keybindings recall missing items: " +
    "tuning “Mine” in the keybindings in use (unsaved).")).toBeTruthy();
});

it("keeps the import report when opening a selected item fails, and says what failed", async () => {
  const release = vi.fn();
  register({ onLoadUser: vi.fn(() => { throw new Error("no canvas"); }), release });
  render(<WorkspaceExportPanel />);
  chooseFile(workspaceFile({ type: "hexatone-workspace", version: 1, sections: {
    tunings: { records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: { source: "user", name: "Other" } },
  } }));
  fireEvent.click(await screen.findByLabelText("Load Tabs"));
  fireEvent.click(screen.getByText("Import"));
  expect((await screen.findByRole("status")).textContent).toBe("Imported workspace: 1 tuning.");
  expect(screen.getByRole("alert").textContent).toBe("Imported, but could not open: Tuning “Other” (no canvas).");
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Other"]);
  expect(release).toHaveBeenCalledTimes(1);
});

it("offers the file's library order, on by default, and plans again without it", async () => {
  register();
  render(<WorkspaceExportPanel />);
  chooseFile(workspaceFile({ type: "hexatone-workspace", version: 1, sections: {
    tunings: { order: "custom", records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: null },
  } }));
  const option = await screen.findByLabelText("Use the file's library order");
  expect(option.checked).toBe(true);
  expect(option.closest("label").title).toContain("tunings (custom)");
  fireEvent.click(option);
  await waitFor(() => expect(screen.getByLabelText("Use the file's library order").checked).toBe(false));
  fireEvent.click(screen.getByText("Import"));
  expect((await screen.findByRole("status")).textContent).toBe("Imported workspace: 1 tuning.");
  expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Other"]);
});

it("refuses a file that is not a workspace", async () => {
  register();
  render(<WorkspaceExportPanel />);
  chooseFile(new File([JSON.stringify({ type: "hexatone-tuning", version: 1 })], "t.json"));
  expect((await screen.findByRole("alert")).textContent).toBe("t.json is not a Hexatone workspace file.");
});
