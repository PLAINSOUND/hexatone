import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportWorkspace, findUnsavedWork, workspaceFile } from "./workspace-export.js";
import { importLibraryFiles } from "../persistence/library-io.js";
import { loadUserTunings, saveUserTunings, TUNING_LIBRARY } from "../../hexatone_tab/user-tunings.js";
import { normalizeTuningRecord } from "../../hexatone_tab/tuning-record.js";
import { loadUserSequences, normalizeSequenceRecord, SEQUENCE_LIBRARY } from "../../sequencer_tab/library/sequence-library.jsx";
import { builtinTunings } from "../../hexatone_tab/preset-tunings/index.js";
import { presetSequenceGroups } from "../../sequencer_tab/library/preset-sequences/index.js";
import { BINDINGS_LIBRARY } from "../input/keybindings.js";
import { saveLibraryOrder } from "../persistence/library-order.js";

const tuning = (name, scale) => normalizeTuningRecord({ name, scale, equivSteps: scale.length });

function manager({ presets = [], selected = "", builtin = false, dirty = false, name = selected } = {}) {
  return {
    presets, selected, builtin, dirty,
    metadata: { name, description: "" },
    savePreset(saveName, copy) {
      const record = { name: copy ? `${saveName} 2` : saveName, description: "", bindings: [] };
      this.presets = copy ? [...this.presets, record]
        : [...this.presets.filter((preset) => preset.name !== this.selected), record];
      this.selected = record.name;
      this.builtin = false;
      this.dirty = false;
      return record;
    },
  };
}

function source({ tuningSettings, tuningState = {}, sequence = {}, bindings = manager() } = {}) {
  return {
    tuning: {
      settings: tuningSettings ?? { ...tuning("Mine", ["9/8", "2/1"]) },
      controllerId: null,
      hejiNames: [],
      modulationLibrary: [],
      activeSource: "user",
      activePresetName: "Mine",
      isPresetDirty: false,
      onSaved: vi.fn(),
      ...tuningState,
    },
    sequence: {
      name: "", savedName: "", source: "", builtInName: "", description: "", snapshotLabelMode: "labels",
      autoCreateBars: true, manualArpeggiation: undefined, legatoMode: "per-note", tempi: [], snapshots: [],
      bars: [], repeats: [], onSaved: vi.fn(), ...sequence,
    },
    sound: { settings: {}, mixer: {}, bankMix: undefined, markSaved: vi.fn() },
    bindings,
  };
}

// The sound area reads the browser's sound state; these tests cover the other three.
const withoutSounds = (items) => items.filter((item) => item.id !== "sounds");

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  saveUserTunings([tuning("Mine", ["9/8", "2/1"]), tuning("Alpha", ["3/2", "2/1"])]);
});

describe("workspace file", () => {
  it("holds every library in its stored order, with its order setting and the open item", () => {
    const presets = [{ name: "Live", description: "", bindings: [] }];
    const file = workspaceFile(source({ bindings: manager({ presets, selected: "Live" }) }), { writtenBy: "Hexatone test" });
    expect(file).toMatchObject({ type: "hexatone-workspace", version: 1, writtenBy: "Hexatone test" });
    // The stored order is the custom order, kept while the menu shows A–Z.
    expect(file.sections.tunings.records.map((record) => record.name)).toEqual(["Mine", "Alpha"]);
    expect(file.sections.tunings.order).toBe("az");
    expect(file.sections.tunings.records[0].type).toBe("hexatone-tuning");
    expect(file.sections.tunings.selected).toEqual({ source: "user", name: "Mine" });
    expect(file.sections.sequences).toEqual({ order: "az", records: [], selected: null });
    expect(file.sections.bindings.selected).toEqual({ source: "user", name: "Live" });

    saveLibraryOrder("tunings", "custom");
    const custom = workspaceFile(source()).sections.tunings;
    expect(custom.records.map((record) => record.name)).toEqual(["Mine", "Alpha"]);
    expect(custom.order).toBe("custom");
  });

  it("opens in each tab's Open File(s), which takes only its own section", async () => {
    const file = workspaceFile(source({ bindings: manager({ presets: [{ name: "Live", description: "", bindings: [] }] }) }));
    const json = new File([JSON.stringify(file)], "workspace.json");
    const tunings = await importLibraryFiles([json], [], TUNING_LIBRARY);
    expect(tunings.library.map((record) => record.name)).toEqual(["Mine", "Alpha"]);
    const bindings = await importLibraryFiles([json], [], BINDINGS_LIBRARY);
    expect(bindings.library.map((record) => record.name)).toEqual(["Live"]);
    const sequences = await importLibraryFiles([json], [], SEQUENCE_LIBRARY);
    expect(sequences.report).toEqual({ text: "No sequences imported. Skipped 1: workspace.json: no sequences found.", isError: true });
  });

  it("says when a workspace has no section for the library", async () => {
    const json = new File([JSON.stringify({ type: "hexatone-workspace", version: 1, sections: {} })], "w.json");
    const result = await importLibraryFiles([json], [], TUNING_LIBRARY);
    expect(result.skipped).toEqual([{ source: "w.json", reason: "no tunings in this workspace." }]);
  });
});

describe("unsaved work", () => {
  it("finds nothing when every area matches its saved item", async () => {
    expect(withoutSounds(await findUnsavedWork(source()))).toEqual([]);
  });

  it("lists an edited tuning, a new sequence and an edited keybinding set", async () => {
    const found = await findUnsavedWork(source({
      tuningState: { isPresetDirty: true },
      sequence: { name: "Draft", snapshots: [{ id: 1, notes: [] }] },
      bindings: manager({ selected: "HEXATONE", builtin: true, dirty: true }),
    }));
    expect(withoutSounds(found)).toEqual([
      { id: "tunings", label: "Tuning", name: "Mine" },
      { id: "sequences", label: "Sequence", name: "Draft" },
      { id: "bindings", label: "Keybinding set", name: "HEXATONE" },
    ]);
  });

  it("saves the ticked items without overwriting, leaves out the rest and reports both", async () => {
    // A renamed tuning whose new name is taken: saved as "Alpha 2", not over Alpha.
    const settings = { ...tuning("Alpha", ["5/4", "2/1"]) };
    const state = source({
      tuningSettings: settings,
      tuningState: { isPresetDirty: true },
      sequence: { name: "Draft", snapshots: [{ id: 1, notes: [] }] },
    });
    const unsaved = withoutSounds(await findUnsavedWork(state));
    const download = vi.fn();
    const report = await exportWorkspace(state, { unsaved, save: ["tunings"], writtenBy: "Hexatone test", download });

    expect(loadUserTunings().map((record) => record.name)).toEqual(["Alpha 2", "Alpha"]);
    expect(state.tuning.onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: "Alpha 2" }));
    expect(loadUserSequences()).toEqual([]);
    const file = JSON.parse(download.mock.calls[0][0].json);
    expect(download.mock.calls[0][0].filename).toMatch(/^hexatone-workspace-\d{4}-\d{2}-\d{2}\.json$/);
    expect(file.sections.tunings.selected).toEqual({ source: "user", name: "Alpha 2" });
    expect(report).toEqual({ problem: "", text: "Exported workspace: 2 tunings, 0 sequences, 0 sounds, 0 keybinding sets.\n" +
      "Saved: Tuning “Alpha 2”.\nRenamed: Alpha → Alpha 2.\nNot included (unsaved): Sequence “Draft”." });
  });

  it("saves a new sequence and an edited built-in keybinding set as a copy", async () => {
    const bindings = manager({ selected: "HEXATONE", builtin: true, dirty: true });
    const state = source({ sequence: { name: "Draft", snapshots: [{ id: 1, notes: [] }] }, bindings });
    const unsaved = withoutSounds(await findUnsavedWork(state));
    const download = vi.fn();
    await exportWorkspace(state, { unsaved, save: ["sequences", "bindings"], download });
    expect(loadUserSequences().map((record) => record.name)).toEqual(["Draft"]);
    expect(state.sequence.onSaved).toHaveBeenCalledWith("Draft");
    const file = JSON.parse(download.mock.calls[0][0].json);
    expect(file.sections.sequences.records[0].type).toBe("hexatone-sequence");
    expect(file.sections.sequences.selected).toEqual({ source: "user", name: "Draft" });
    expect(file.sections.bindings.selected).toEqual({ source: "user", name: "HEXATONE 2" });
    expect(normalizeSequenceRecord(file.sections.sequences.records[0]).name).toBe("Draft");
  });
});

describe("an export with omissions", () => {
  it("says so first, and names the work that could not be saved", async () => {
    const bindings = manager({ selected: "Live", dirty: true, presets: [{ name: "Live", description: "", bindings: [] }] });
    bindings.savePreset = () => { throw Object.assign(new Error("Browser storage is full."), { name: "QuotaExceededError" }); };
    const state = source({
      tuningSettings: { ...tuning("Alpha", ["5/4", "2/1"]) }, tuningState: { activePresetName: "Alpha", isPresetDirty: true },
      bindings,
    });
    const unsaved = withoutSounds(await findUnsavedWork(state));
    const writes = [];
    const report = await exportWorkspace(state, { unsaved, save: ["tunings", "bindings"],
      target: { write: async (json) => { writes.push(json); } } });
    expect(writes).toHaveLength(1);
    expect(report.text).toBe("Exported workspace, with omissions: 2 tunings, 0 sequences, 0 sounds, 1 keybinding set.\n" +
      "Saved: Tuning “Alpha”.");
    expect(report.problem).toBe("Could not be saved, so the file lacks these edits: Keybinding set “Live” (Browser storage is full).");
  });
});

describe("built-in names", () => {
  it("saves an edited built-in tuning and sequence under numbered names", async () => {
    const tuningName = builtinTunings[0].name;
    // Any built-in sequence will do; a registry category may be empty.
    const sequenceName = presetSequenceGroups.find((group) => group.sequences.length > 0)
      .sequences[0].name;
    const state = source({
      tuningSettings: { ...tuning(tuningName, ["5/4", "2/1"]) },
      tuningState: { activeSource: "builtin", activePresetName: tuningName, isPresetDirty: true },
      sequence: { name: sequenceName, source: "builtin", builtInName: sequenceName, snapshots: [{ id: 1, notes: [] }] },
    });
    const unsaved = withoutSounds(await findUnsavedWork(state));
    const report = await exportWorkspace(state, { unsaved, save: ["tunings", "sequences"], download: vi.fn() });
    expect(loadUserTunings().map((record) => record.name)).toContain(`${tuningName} 2`);
    expect(loadUserTunings().map((record) => record.name)).not.toContain(tuningName);
    expect(loadUserSequences().map((record) => record.name)).toEqual([`${sequenceName} 2`]);
    expect(report.text).toContain(`Renamed: ${tuningName} → ${tuningName} 2, ${sequenceName} → ${sequenceName} 2.`);
  });
});

describe("sounds", () => {
  it("finds an edited built-in sound and saves it as a user copy", async () => {
    const { BUILTIN_USER_SOUNDS, loadUserSounds, storeSoundSelection } = await import("../persistence/user-sounds.js");
    const builtin = BUILTIN_USER_SOUNDS[0];
    storeSoundSelection({ selection: "builtin:0", name: builtin.name, description: builtin.description });
    const state = source();
    state.sound.settings = { ...builtin.settings };
    state.sound.mixer = {};
    const clean = (await findUnsavedWork(state)).find((item) => item.id === "sounds");
    expect(clean).toBeUndefined();

    state.sound.settings = { ...builtin.settings, dsf_partials: 16, dsf_volumeEnvelope: true, dsf_timbreEnvelope: false,
      dsf_volume: (builtin.settings.dsf_volume ?? 0.5) / 2 };
    const unsaved = await findUnsavedWork(state);
    expect(unsaved.find((item) => item.id === "sounds")).toEqual({ id: "sounds", label: "Sound", name: builtin.name });
    const download = vi.fn();
    await exportWorkspace(state, { unsaved, save: ["sounds"], download });
    expect(loadUserSounds().map((sound) => sound.name)).toEqual([`${builtin.name} 2`]);
    expect(state.sound.markSaved).toHaveBeenCalledWith(expect.objectContaining({ selection: `user:${builtin.name} 2` }));
    const file = JSON.parse(download.mock.calls[0][0].json);
    expect(file.sections.sounds.selected).toEqual({ source: "user", name: `${builtin.name} 2` });
    expect(file.sections.sounds.records[0].settings).toMatchObject({
      dsf_harmonicPartials: 16, dsf_volumeAdsr: true, dsf_timbreAdsr: false,
    });
    expect(file.sections.sounds.records[0].type).toBe("hexatone-user-sound");
  });
});
