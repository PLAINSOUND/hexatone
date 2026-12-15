import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  commitWorkspaceImport, importWorkspaceReport, openWorkspaceSelection, planWorkspaceImport, readWorkspaceFile,
  replaceLosses,
} from "./workspace-import.js";
import { loadUserTunings, saveUserTunings } from "../../hexatone_tab/user-tunings.js";
import { tuningFileRecord, normalizeTuningRecord } from "../../hexatone_tab/tuning-record.js";
import { loadUserSequences, normalizeSequenceRecord, saveUserSequences } from "../../sequencer_tab/library/sequence-library.jsx";
import { BUILTIN_USER_SOUNDS, loadUserSounds, saveUserSounds } from "../persistence/user-sounds.js";
import { WORKSPACE_AREAS } from "./workspace-export.js";
import { BINDINGS_LIBRARY } from "../input/keybindings.js";

const tuning = (name, scale) => normalizeTuningRecord({ name, scale, equivSteps: scale.length });
const recallTuning = (name) => ({
  target: { id: `recall:tuning:user:${name}`, label: `Recall User Tuning · ${name}`, min: 0, max: 1, step: 1 },
  source: { type: "Key", code: "KeyA" }, low: 0, high: 1, mode: "recall",
});

function manager(presets = []) {
  return {
    presets,
    setPresets: vi.fn(function (library) { this.presets = library; }),
    selectPreset: vi.fn(),
  };
}

function source({ bindings = manager() } = {}) {
  return {
    tuning: { onLoadUser: vi.fn(), onLoadBuiltin: vi.fn() },
    sequence: { onLoad: vi.fn() },
    sound: { recall: vi.fn() },
    bindings,
  };
}

function workspace(sections, extra = {}) {
  return { name: "w.json", value: { type: "hexatone-workspace", version: 1, writtenBy: "Hexatone test", sections, ...extra } };
}

const fileOf = (value, name = "w.json") => new File([JSON.stringify(value)], name);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  saveUserTunings([tuning("Mine", ["9/8", "2/1"]), tuning("Alpha", ["3/2", "2/1"])]);
});

describe("reading a workspace file", () => {
  it("accepts a workspace and refuses other files with a reason", async () => {
    const read = await readWorkspaceFile(fileOf({ type: "hexatone-workspace", version: 1, sections: {} }));
    expect(read.name).toBe("w.json");
    await expect(readWorkspaceFile(new File(["{"], "bad.json"))).rejects.toThrow("bad.json is not valid JSON.");
    await expect(readWorkspaceFile(fileOf({ type: "hexatone-tuning", version: 1 }, "t.json")))
      .rejects.toThrow("t.json is not a Hexatone workspace file.");
    await expect(readWorkspaceFile(fileOf({ type: "hexatone-workspace", version: 99, sections: {} })))
      .rejects.toThrow();
  });
});

describe("planning an import", () => {
  const file = () => workspace({
    tunings: { records: [tuningFileRecord(tuning("Alpha", ["5/4", "2/1"])), tuningFileRecord(tuning("Beta", ["7/4", "2/1"]))],
      selected: { source: "user", name: "Alpha" } },
    bindings: { records: [BINDINGS_LIBRARY.toFile({ name: "Live", description: "", bindings: [recallTuning("Alpha")] })],
      selected: { source: "user", name: "Live" } },
  });

  it("adds by default, renames taken names and changes nothing until committed", () => {
    const state = source();
    const plan = planWorkspaceImport(file(), state);
    const tunings = plan.sections.find((section) => section.id === "tunings");
    expect(tunings).toMatchObject({ present: true, mode: "add", count: 2, renamed: [{ from: "Alpha", to: "Alpha 2" }] });
    expect(tunings.opens).toEqual({ source: "user", name: "Alpha 2" });
    expect(plan.sections.find((section) => section.id === "sequences")).toMatchObject({ present: false, mode: "skip" });
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Alpha"]);
    expect(state.bindings.setPresets).not.toHaveBeenCalled();
  });

  it("lists sections this version does not read, and plans again without parsing again", () => {
    const value = workspace({ tunings: { records: [tuningFileRecord(tuning("Beta", ["5/4", "2/1"]))], selected: null },
      midi: { setup: {} } });
    const first = planWorkspaceImport(value, source());
    expect(first.ignored).toEqual(["midi"]);
    expect(importWorkspaceReport(first)).toContain("Ignored (not read by this version): midi.");
    const again = planWorkspaceImport(value, source(), { tunings: "replace" });
    expect(again.sections.find((section) => section.id === "tunings").added[0])
      .toBe(first.sections.find((section) => section.id === "tunings").added[0]);
  });

  it("leaves out items already present unchanged, so importing your own export changes nothing", () => {
    saveUserSequences([normalizeSequenceRecord({
      name: "Fall", snapshots: [{ id: 1, notes: [] }], bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
    })]);
    saveUserSounds([{ ...BUILTIN_USER_SOUNDS[0], id: undefined, name: "My Sound" }]);
    const live = BINDINGS_LIBRARY.normalize({ name: "Live", description: "", bindings: [recallTuning("Mine")] });
    const state = source({ bindings: manager([live]) });
    const sections = Object.fromEntries(WORKSPACE_AREAS.map((area) =>
      [area.id, { records: area.load(state).map(area.library.toFile), selected: null }]));
    const plan = planWorkspaceImport(workspace(sections), state);
    for (const section of plan.sections) {
      expect(section.added, section.id).toEqual([]);
      expect(section.unchanged.length, section.id).toBe(section.count);
    }
    expect(importWorkspaceReport(plan)).toBe("Imported workspace: nothing new.\n" +
      "Already present: 2 tunings, 1 sequence, 1 sound, 1 keybinding set.");
    commitWorkspaceImport(plan, state);
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Alpha"]);
    expect(loadUserSounds().map((record) => record.name)).toEqual(["My Sound"]);
  });

  it("still adds a changed item under a new name", () => {
    const sections = { tunings: { records: [tuningFileRecord(tuning("Alpha", ["5/4", "2/1"]))], selected: null } };
    const tunings = planWorkspaceImport(workspace(sections), source()).sections[0];
    expect(tunings).toMatchObject({ unchanged: [], renamed: [{ from: "Alpha", to: "Alpha 2" }] });
  });

  it("points recall bindings at a renamed tuning", () => {
    const plan = planWorkspaceImport(file(), source());
    const set = plan.sections.find((section) => section.id === "bindings").library[0];
    expect(set.bindings[0].target).toMatchObject({ id: "recall:tuning:user:Alpha 2", label: "Recall User Tuning · Alpha 2" });
    expect(plan.missingTargets).toEqual([]);
  });

  it("names recall targets that nothing will answer", () => {
    const plan = planWorkspaceImport(file(), source(), { tunings: "skip" });
    expect(plan.missingTargets).toEqual([]);
    const lonely = workspace({ bindings: { records: [
      BINDINGS_LIBRARY.toFile({ name: "Live", description: "", bindings: [recallTuning("Gone")] }),
    ], selected: null } });
    expect(planWorkspaceImport(lonely, source()).missingTargets).toEqual(["tuning “Gone”"]);
  });

  it("lists what Replace would remove", () => {
    const plan = planWorkspaceImport(file(), source(), { tunings: "replace" });
    expect(replaceLosses(plan)).toEqual(["2 tunings"]);
    expect(plan.sections[0].renamed).toEqual([]);
    expect(plan.sections[0].library.map((record) => record.name)).toEqual(["Alpha", "Beta"]);
  });

  it("skips unreadable records and imports the rest", () => {
    const plan = planWorkspaceImport(workspace({ tunings: { records: [{ type: "hexatone-tuning", version: 1, name: "Bad" },
      tuningFileRecord(tuning("Good", ["2/1"]))], selected: null } }), source());
    expect(plan.sections[0].count).toBe(1);
    expect(plan.sections[0].skipped).toHaveLength(1);
  });
});

describe("committing an import", () => {
  it("saves every library and reports counts, renames and replaced libraries", () => {
    const state = source({ bindings: manager([{ name: "Old", description: "", bindings: [] }]) });
    const plan = planWorkspaceImport(workspace({
      tunings: { records: [tuningFileRecord(tuning("Alpha", ["5/4", "2/1"]))], selected: null },
      bindings: { records: [BINDINGS_LIBRARY.toFile({ name: "Live", description: "", bindings: [] })], selected: null },
    }), state, { bindings: "replace" });
    const report = commitWorkspaceImport(plan, state);
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Alpha", "Alpha 2"]);
    expect(state.bindings.presets.map((preset) => preset.name)).toEqual(["Live"]);
    expect(report).toBe("Imported workspace: 1 tuning, 1 keybinding set.\nReplaced: keybinding sets.\nRenamed: Alpha → Alpha 2.");
  });

  it("puts the previous libraries back when storage fails", () => {
    const state = source();
    state.bindings.setPresets = vi.fn(() => { throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); });
    const plan = planWorkspaceImport(workspace({
      tunings: { records: [tuningFileRecord(tuning("Gamma", ["2/1"]))], selected: null },
      bindings: { records: [BINDINGS_LIBRARY.toFile({ name: "Live", description: "", bindings: [] })], selected: null },
    }), state);
    expect(() => commitWorkspaceImport(plan, state))
      .toThrow("Nothing was imported: browser storage is full. Your libraries are unchanged.");
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Alpha"]);
  });
});

describe("opening the selected items", () => {
  it("opens the tuning and sequence, and the keybinding set only when asked", async () => {
    const state = source();
    const sequence = { type: "hexatone-sequence", version: 7, name: "Draft", snapshots: [], bars: [], tempi: [], repeats: [] };
    const plan = planWorkspaceImport(workspace({
      tunings: { records: [tuningFileRecord(tuning("Alpha", ["5/4", "2/1"]))], selected: { source: "user", name: "Alpha" } },
      sequences: { records: [sequence], selected: { source: "user", name: "Draft" } },
      bindings: { records: [BINDINGS_LIBRARY.toFile({ name: "Live", description: "", bindings: [] })],
        selected: { source: "user", name: "Live" } },
    }), state);
    commitWorkspaceImport(plan, state);
    expect(loadUserSequences().map((record) => record.name)).toEqual(["Draft"]);
    expect(await openWorkspaceSelection(plan, state)).toEqual(["Tuning “Alpha 2”", "Sequence “Draft”"]);
    expect(state.tuning.onLoadUser).toHaveBeenCalledWith(expect.objectContaining({ name: "Alpha 2" }));
    expect(state.sequence.onLoad).toHaveBeenCalledWith(expect.objectContaining({ name: "Draft" }), { source: "user" });
    expect(state.bindings.selectPreset).not.toHaveBeenCalled();
    state.tuning.onLoadUser.mockClear();
    expect(await openWorkspaceSelection(plan, state, { tabs: false, bindings: true }))
      .toEqual(["Keybinding set “Live”"]);
    expect(state.bindings.selectPreset).toHaveBeenCalledWith("Live", false);
    expect(state.tuning.onLoadUser).not.toHaveBeenCalled();
  });

  it("opens a built-in tuning by name", async () => {
    const state = source();
    const { presetTuningGroups } = await import("../../hexatone_tab/preset-tunings/index.js");
    const name = presetTuningGroups[0].settings[0].name;
    const plan = planWorkspaceImport(workspace({ tunings: { records: [], selected: { source: "builtin", name } } }), state);
    await openWorkspaceSelection(plan, state);
    expect(state.tuning.onLoadBuiltin).toHaveBeenCalledWith({ name });
  });
});
