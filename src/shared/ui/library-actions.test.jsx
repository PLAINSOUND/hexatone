import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClearAllButton, ExportAllButton, ExportButton, LibraryMessage } from "./library-actions.jsx";
import { importLibraryFiles, libraryExportFile } from "../persistence/library-io.js";
import { TUNING_LIBRARY } from "../../hexatone_tab/user-tunings.js";
import { normalizeTuningRecord } from "../../hexatone_tab/tuning-record.js";
import { normalizeSequenceRecord, SEQUENCE_LIBRARY } from "../../sequencer_tab/library/sequence-library.jsx";
import { BUILTIN_USER_SOUNDS, SOUND_LIBRARY } from "../persistence/user-sounds.js";
import { BINDINGS_LIBRARY, builtinKeybindings } from "../input/keybindings.js";

const readBlob = (blob) => new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.readAsText(blob);
});

let downloads;
beforeEach(() => {
  downloads = [];
  URL.createObjectURL = vi.fn((blob) => {
    downloads.push({ blob });
    return "blob:test";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() {
    downloads.at(-1).filename = this.download;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("LibraryMessage", () => {
  it("shows a report as status and an error as alert", () => {
    const { rerender } = render(<LibraryMessage message={{ text: "Imported 2 tunings.", isError: false }} />);
    expect(screen.getByRole("status").className).toContain("settings-form__feedback");
    rerender(<LibraryMessage message={{ text: "No tunings found.", isError: true }} />);
    expect(screen.getByRole("alert").className).toBe("preset-error");
    rerender(<LibraryMessage message={null} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("ExportButton", () => {
  it("exports a saved item at once", () => {
    const onExport = vi.fn();
    const onSaveAndExport = vi.fn();
    render(<ExportButton dirty={false} onExport={onExport} onSaveAndExport={onSaveAndExport} />);
    fireEvent.click(screen.getByText("Export .json"));
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onSaveAndExport).not.toHaveBeenCalled();
  });

  it("asks Save first? for unsaved changes; Cancel does nothing", () => {
    const onExport = vi.fn();
    const onSaveAndExport = vi.fn();
    render(<ExportButton dirty onExport={onExport} onSaveAndExport={onSaveAndExport} />);
    fireEvent.click(screen.getByText("Export .json"));
    expect(screen.getByText("Save first?")).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel"));
    expect(onExport).not.toHaveBeenCalled();
    expect(onSaveAndExport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Export .json"));
    fireEvent.click(screen.getByText("Save and export"));
    expect(onSaveAndExport).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Export .json")).toBeTruthy();
  });
});

const tuning = (name, scale) => normalizeTuningRecord({ name, scale, equivSteps: scale.length });
const areas = [
  ["tunings", TUNING_LIBRARY, [tuning("Mine A", ["9/8", "5/4", "2/1"]), tuning("Mine B", ["3/2", "2/1"])]],
  ["sequences", SEQUENCE_LIBRARY, [
    normalizeSequenceRecord({ name: "Seq A", snapshots: [{ id: 1, notes: [{ id: "a", midicents: 6900, start: 0, end: 1 }] }] }),
    normalizeSequenceRecord({ name: "Seq B", snapshots: [{ id: 2, notes: [] }] }),
  ]],
  ["sounds", SOUND_LIBRARY, BUILTIN_USER_SOUNDS.slice(0, 2).map((sound, index) => ({ ...sound, name: `Sound ${index}` }))],
  ["keybindings", BINDINGS_LIBRARY, builtinKeybindings.slice(0, 2).map((set, index) => ({
    name: `Set ${index}`, description: set.description ?? "", bindings: set.bindings }))],
];

describe("Export All round trip", () => {
  it.each(areas)("%s: an exported library imports into an empty one unchanged", async (_label, library, records) => {
    const file = libraryExportFile(library.kind, records.map(library.toFile), "all",
      { indent: library.exportIndent ?? 2 });
    const result = await importLibraryFiles([new File([file.json], file.filename)], [], library);
    expect(result.skipped).toEqual([]);
    expect(result.renamed).toEqual([]);
    expect(result.library).toEqual(records.map(library.normalize));
  });

  it("writes the menu order and reports the count", async () => {
    const onReport = vi.fn();
    const [, library, records] = areas[0];
    render(<ExportAllButton library={library} records={[...records].reverse()} name="user-tunings" onReport={onReport} />);
    fireEvent.click(screen.getByText("Export All Tunings"));
    expect(downloads[0].filename).toBe("user-tunings.json");
    const written = JSON.parse(await readBlob(downloads[0].blob));
    expect(written.map((record) => record.name)).toEqual(["Mine B", "Mine A"]);
    expect(written[0].type).toBe("hexatone-tuning");
    expect(onReport).toHaveBeenCalledWith({ text: "Exported 2 tunings.", isError: false });
  });

  it("is hidden for an empty library", () => {
    render(<ExportAllButton library={TUNING_LIBRARY} records={[]} name="user-tunings" />);
    expect(screen.queryByText("Export All Tunings")).toBeNull();
  });
});

describe("ClearAllButton", () => {
  it("asks first, clears on Yes, and shows nothing for an empty library", () => {
    const onClear = vi.fn();
    const view = render(<ClearAllButton count={2} question="Clear all user sounds?" onClear={onClear} />);
    fireEvent.click(screen.getByText("Clear All"));
    expect(screen.getByText("Clear all user sounds?")).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Clear All"));
    fireEvent.click(screen.getByText("Yes, clear"));
    expect(onClear).toHaveBeenCalledTimes(1);
    view.rerender(<ClearAllButton count={0} question="Clear all user sounds?" onClear={onClear} />);
    expect(screen.queryByText("Clear All")).toBeNull();
  });
});
