import tree from "../../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { captureSequencePitchFrame } from "../../sequencer_tab/pitch-frame.js";
import { buildLoadedSequenceWorkspace } from "../../sequencer_tab/workspace-runtime.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  commitWorkspaceImport, importWorkspaceReport, openWorkspaceSelection, planWorkspaceImport, readWorkspaceFile,
  replaceLosses,
} from "./workspace-import.js";
import {
  loadUserTunings, saveUserTunings, subscribeUserTunings, USER_TUNINGS_STORAGE_KEY,
} from "../../hexatone_tab/user-tunings.js";
import { tuningFileRecord, normalizeTuningRecord } from "../../hexatone_tab/tuning-record.js";
import { loadUserSequences, normalizeSequenceRecord, saveUserSequences } from "../../sequencer_tab/library/sequence-library.jsx";
import {
  BUILTIN_USER_SOUNDS, loadUserSounds, saveUserSounds, subscribeUserSounds, USER_SOUNDS_KEY,
} from "../persistence/user-sounds.js";
import { WORKSPACE_AREAS, workspaceFile } from "./workspace-export.js";
import { BINDINGS_LIBRARY } from "../input/keybindings.js";
import { loadLibraryOrder, orderedLibrary, saveLibraryOrder } from "../persistence/library-order.js";

const tuning = (name, scale) => normalizeTuningRecord({ name, scale, equivSteps: scale.length });
const recallTuning = (name) => ({
  target: { id: `recall:tuning:user:${name}`, label: `Recall User Tuning · ${name}`, min: 0, max: 1, step: 1 },
  source: { type: "Key", code: "KeyA" }, low: 0, high: 1, mode: "recall",
});

const recallSound = (name) => ({
  target: { id: `recall:user:${name}`, label: `Recall User Sound · ${name}`, min: 0, max: 1, step: 1 },
  source: { type: "Key", code: "KeyS" }, low: 0, high: 1, mode: "recall",
});

function manager(presets = [], current = {}) {
  return {
    selected: "Built-in Commands", builtin: true, dirty: false, bindings: [], ...current,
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
    release: vi.fn(),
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

  it("adds nothing when the same file is imported again after a rename", () => {
    const state = source();
    commitWorkspaceImport(planWorkspaceImport(file(), state), state);
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Alpha", "Alpha 2", "Beta"]);
    const again = planWorkspaceImport(file(), state);
    const tunings = again.sections.find((section) => section.id === "tunings");
    expect(tunings).toMatchObject({ added: [], renamed: [], unchanged: ["Alpha 2", "Beta"],
      reused: [{ from: "Alpha", to: "Alpha 2" }] });
    expect(tunings.opens).toEqual({ source: "user", name: "Alpha 2" });
    // The keybinding set recalls "Alpha", which is "Alpha 2" here, so it is present too.
    expect(again.sections.find((section) => section.id === "bindings")).toMatchObject({ added: [], unchanged: ["Live"] });
    expect(again.missingTargets).toEqual([]);
    expect(importWorkspaceReport(again)).toBe("Imported workspace: nothing new.\n" +
      "Already present: 2 tunings, 1 keybinding set.");
    commitWorkspaceImport(again, state);
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Alpha", "Alpha 2", "Beta"]);
    expect(state.bindings.presets.map((preset) => preset.name)).toEqual(["Live"]);
  });

  it("reuses a renamed copy only when its content matches and its name is a copy of that name", () => {
    saveUserTunings([tuning("Alpha", ["3/2", "2/1"]), tuning("Alpha 2", ["7/4", "2/1"]), tuning("Alpha Beta", ["5/4", "2/1"]),
      tuning("Pelog 12", ["4/3", "2/1"]), tuning("Pelog 12 (2)", ["9/8", "2/1"])]);
    const sections = { tunings: { records: [tuningFileRecord(tuning("Alpha", ["5/4", "2/1"])),
      tuningFileRecord(tuning("Alpha B", ["7/4", "2/1"])), tuningFileRecord(tuning("Pelog 12", ["9/8", "2/1"]))], selected: null } };
    const tunings = planWorkspaceImport(workspace(sections), source()).sections[0];
    // "Alpha 2" has other content; "Alpha Beta" has the content but is not a copy name.
    // "Alpha B" is free here, so nothing numbered is looked for.
    expect(tunings.reused).toEqual([{ from: "Pelog 12", to: "Pelog 12 (2)" }]);
    expect(tunings.renamed).toEqual([{ from: "Alpha", to: "Alpha 3" }]);
    expect(tunings.added.map((record) => record.name)).toEqual(["Alpha 3", "Alpha B"]);
  });

  it("keeps numbered presets apart: Pelog 13 is not Pelog 12, however alike", () => {
    saveUserTunings([tuning("Pelog 12", ["9/8", "2/1"])]);
    const sections = { tunings: { records: [tuningFileRecord(tuning("Pelog 13", ["9/8", "2/1"]))],
      selected: { source: "user", name: "Pelog 13" } } };
    const tunings = planWorkspaceImport(workspace(sections), source()).sections[0];
    expect(tunings).toMatchObject({ unchanged: [], reused: [], renamed: [] });
    expect(tunings.added.map((record) => record.name)).toEqual(["Pelog 13"]);
    expect(tunings.opens).toEqual({ source: "user", name: "Pelog 13" });
    // Taken by other content, "Pelog 13" still never matches the lower "Pelog 12".
    saveUserTunings([tuning("Pelog 12", ["9/8", "2/1"]), tuning("Pelog 13", ["4/3", "2/1"])]);
    const again = planWorkspaceImport(workspace(sections), source()).sections[0];
    expect(again).toMatchObject({ reused: [], renamed: [{ from: "Pelog 13", to: "Pelog 13 (2)" }] });
  });

  it("follows a continued number only when the bare name is in the library, for every record", () => {
    // Imported before: "Default 5" became "Default 6" because "Default" and "Default 5" were taken.
    saveUserTunings([tuning("Default", ["9/8", "2/1"]), tuning("Default 5", ["4/3", "2/1"]), tuning("Default 6", ["5/4", "2/1"]),
      tuning("Pad 1", ["8/7", "2/1"]), tuning("Pad 2", ["7/6", "2/1"])]);
    const sections = { tunings: { selected: null, records: [
      tuningFileRecord(tuning("Pad 1", ["7/6", "2/1"])), tuningFileRecord(tuning("Default 5", ["5/4", "2/1"]))] } };
    const tunings = planWorkspaceImport(workspace(sections), source()).sections[0];
    // No plain "Pad": "Pad 2" is its own preset, not a copy of "Pad 1".
    expect(tunings.reused).toEqual([{ from: "Default 5", to: "Default 6" }]);
    expect(tunings.renamed).toEqual([{ from: "Pad 1", to: "Pad 1 (2)" }]);
  });

  it("recognises a sound whose name was shortened to fit its number", () => {
    const long = "S".repeat(200);
    const sound = { ...BUILTIN_USER_SOUNDS[0], id: undefined };
    const other = { ...BUILTIN_USER_SOUNDS[1], id: undefined };
    saveUserSounds([{ ...other, name: long }, { ...sound, name: `${"S".repeat(198)} 2` }]);
    const records = WORKSPACE_AREAS.find((area) => area.id === "sounds").library.toFile({ ...sound, name: long });
    const sounds = planWorkspaceImport(workspace({ sounds: { records: [records], selected: null } }), source())
      .sections.find((section) => section.id === "sounds");
    expect(sounds).toMatchObject({ added: [], reused: [{ from: long, to: `${"S".repeat(198)} 2` }] });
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
    expect(replaceLosses(plan)).toEqual(["2 tunings with 2"]);
    expect(plan.sections[0].renamed).toEqual([]);
    expect(plan.sections[0].library.map((record) => record.name)).toEqual(["Alpha", "Beta"]);
  });

  it("refuses Replace when no record in that section can be read", () => {
    const plan = planWorkspaceImport(workspace({ tunings: { records: [
      { type: "hexatone-tuning", version: 1, name: "Bad" }, { type: "hexatone-tuning", version: 1, name: "Worse" },
    ], selected: null } }), source(), { tunings: "replace" });
    const tunings = plan.sections[0];
    expect(tunings.canReplace).toBe(false);
    expect(tunings.mode).toBe("add");
    expect(tunings.removed).toEqual([]);
    expect(tunings.library.map((record) => record.name)).toEqual(["Mine", "Alpha"]);
    expect(replaceLosses(plan)).toEqual([]);
  });

  it("names the unreadable records when Replace goes ahead without them", () => {
    const plan = planWorkspaceImport(workspace({ tunings: { records: [{ type: "hexatone-tuning", version: 1, name: "Bad" },
      tuningFileRecord(tuning("Good", ["2/1"]))], selected: null } }), source(), { tunings: "replace" });
    expect(plan.sections[0].canReplace).toBe(true);
    expect(replaceLosses(plan)).toEqual(["2 tunings with 1 (1 unreadable in the file)"]);
  });

  it("lets a section with no records replace, emptying that library", () => {
    const plan = planWorkspaceImport(workspace({ tunings: { records: [], selected: null } }), source(), { tunings: "replace" });
    expect(plan.sections[0].canReplace).toBe(true);
    expect(plan.sections[0].skipped).toEqual([]);
    expect(plan.sections[0].library).toEqual([]);
    expect(replaceLosses(plan)).toEqual(["2 tunings with none"]);
  });

  it("skips unreadable records and imports the rest", () => {
    const plan = planWorkspaceImport(workspace({ tunings: { records: [{ type: "hexatone-tuning", version: 1, name: "Bad" },
      tuningFileRecord(tuning("Good", ["2/1"]))], selected: null } }), source());
    expect(plan.sections[0].count).toBe(1);
    expect(plan.sections[0].skipped).toHaveLength(1);
  });
});

describe("library order", () => {
  const ordered = (names, order) => workspace({ tunings: {
    order, records: names.map((name, i) => tuningFileRecord(tuning(name, [`${i + 5}/4`, "2/1"]))), selected: null } });

  it("puts the file's items first in the file's order and takes its custom setting", () => {
    // Mine and Alpha are stored as ["Mine", "Alpha"]; the file brings Zeta, Alpha (changed) and Beta.
    const state = source();
    const plan = planWorkspaceImport(ordered(["Zeta", "Alpha", "Beta"], "custom"), state);
    const tunings = plan.sections[0];
    expect(tunings).toMatchObject({ order: "custom", useOrder: true });
    expect(tunings.library.map((record) => record.name)).toEqual(["Zeta", "Alpha 2", "Beta", "Mine", "Alpha"]);
    expect(importWorkspaceReport(plan)).toContain("Order as in the file: tunings (custom).");
    commitWorkspaceImport(plan, state);
    expect(loadLibraryOrder("tunings")).toBe("custom");
    expect(orderedLibrary("tunings", loadUserTunings()).map((record) => record.name))
      .toEqual(["Zeta", "Alpha 2", "Beta", "Mine", "Alpha"]);
  });

  it("moves items already present into the file's order", () => {
    saveUserTunings([tuning("Mine", ["9/8", "2/1"]), tuning("Two", ["6/4", "2/1"]), tuning("One", ["5/4", "2/1"])]);
    saveLibraryOrder("tunings", "custom");
    const plan = planWorkspaceImport(ordered(["One", "Two"], "az"), source());
    expect(plan.sections[0]).toMatchObject({ added: [], unchanged: ["One", "Two"] });
    expect(plan.sections[0].library.map((record) => record.name)).toEqual(["One", "Two", "Mine"]);
    commitWorkspaceImport(plan, source());
    expect(loadLibraryOrder("tunings")).toBe("az");
    expect(loadUserTunings().map((record) => record.name)).toEqual(["One", "Two", "Mine"]);
  });

  it("keeps the library's order when asked, and for a file without order", () => {
    saveLibraryOrder("tunings", "custom");
    const kept = planWorkspaceImport(ordered(["Zeta", "Beta"], "az"), source(), {}, { useOrder: false });
    expect(kept.sections[0]).toMatchObject({ useOrder: false });
    expect(kept.sections[0].library.map((record) => record.name)).toEqual(["Mine", "Alpha", "Zeta", "Beta"]);
    commitWorkspaceImport(kept, source());
    expect(loadLibraryOrder("tunings")).toBe("custom");
    const old = planWorkspaceImport(ordered(["Gamma"]), source());
    expect(old.sections[0]).toMatchObject({ order: null, useOrder: false });
    expect(importWorkspaceReport(old)).not.toContain("Order as in the file");
  });

  it("imports the libraries and names an order setting that could not be stored", () => {
    const setItem = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
      if (key === "hexatone_library_order") throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
      return setItem.call(this, key, value);
    });
    let report;
    try {
      report = commitWorkspaceImport(planWorkspaceImport(ordered(["Zeta", "Beta"], "custom"), source()), source());
    } finally { write.mockRestore(); }
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Zeta", "Beta", "Mine", "Alpha"]);
    expect(loadLibraryOrder("tunings")).toBe("az");
    expect(report.text).toBe("Imported workspace: 2 tunings.");
    expect(report.problem).toBe("Imported, but the order setting could not be saved: tunings (custom). " +
      "The items are in the file's order; choose the setting in the library's order control.");
  });

  it("leaves a library's order alone when its section brings nothing, unless it replaces", () => {
    saveLibraryOrder("tunings", "custom");
    const empty = planWorkspaceImport(ordered([], "az"), source());
    expect(empty.sections[0]).toMatchObject({ useOrder: false });
    commitWorkspaceImport(empty, source());
    expect(loadLibraryOrder("tunings")).toBe("custom");
    expect(importWorkspaceReport(empty)).not.toContain("Order as in the file");
    const replaced = planWorkspaceImport(ordered([], "az"), source(), { tunings: "replace" });
    expect(replaced.sections[0]).toMatchObject({ useOrder: true });
  });

  it("reproduces a custom order in an empty library from an exported workspace", () => {
    saveUserTunings([tuning("Intro", ["9/8", "2/1"]), tuning("Reed", ["5/4", "2/1"]), tuning("Finale", ["3/2", "2/1"])]);
    saveLibraryOrder("tunings", "custom");
    const exported = JSON.parse(JSON.stringify(workspaceFile(source())));
    localStorage.clear();
    const plan = planWorkspaceImport({ name: "w.json", value: exported }, source());
    commitWorkspaceImport(plan, source());
    expect(loadLibraryOrder("tunings")).toBe("custom");
    expect(orderedLibrary("tunings", loadUserTunings()).map((record) => record.name)).toEqual(["Intro", "Reed", "Finale"]);
  });

  it("orders the file's keybinding sets with Replace", () => {
    const state = source({ bindings: manager([{ name: "Old", description: "", bindings: [] }]) });
    const plan = planWorkspaceImport(workspace({ bindings: { order: "custom", selected: null,
      records: ["Song 3", "Song 1", "Song 2"].map((name) => BINDINGS_LIBRARY.toFile({ name, description: "", bindings: [] })) } }),
    state, { bindings: "replace" });
    commitWorkspaceImport(plan, state);
    expect(state.bindings.presets.map((preset) => preset.name)).toEqual(["Song 3", "Song 1", "Song 2"]);
    expect(loadLibraryOrder("bindings")).toBe("custom");
  });
});

describe("keybindings the import would break", () => {
  const set = (name, bindings) => BINDINGS_LIBRARY.normalize({ name, description: "", bindings });
  const otherTunings = () => workspace({ tunings: { records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: null } });

  it("names a kept set that recalls a tuning Replace removes", () => {
    const state = source({ bindings: manager([set("Live", [recallTuning("Alpha")])]) });
    const plan = planWorkspaceImport(otherTunings(), state, { tunings: "replace" });
    expect(plan.missingTargets).toEqual([]);
    expect(plan.brokenTargets).toEqual([{ set: "Live", targets: ["tuning “Alpha”"] }]);
    expect(importWorkspaceReport(plan)).toContain(
      "After import, your keybindings recall missing items: tuning “Alpha” in “Live”.");
    expect(planWorkspaceImport(otherTunings(), state).brokenTargets).toEqual([]);
  });

  it("does not blame the import for targets that were already missing", () => {
    const state = source({ bindings: manager([set("Live", [recallTuning("Gone"), recallTuning("Alpha")])]) });
    const plan = planWorkspaceImport(otherTunings(), state, { tunings: "replace" });
    expect(plan.brokenTargets).toEqual([{ set: "Live", targets: ["tuning “Alpha”"] }]);
  });

  it("checks the set in use when it is edited, and only once when it is saved unchanged", () => {
    saveUserSounds([{ ...BUILTIN_USER_SOUNDS[0], id: undefined, name: "Pad" }]);
    const sounds = workspace({ sounds: { records: [], selected: null } });
    const edited = source({ bindings: manager([set("Live", [])],
      { selected: "Live", builtin: false, dirty: true, bindings: [recallSound("Pad")] }) });
    expect(planWorkspaceImport(sounds, edited, { sounds: "replace" }).brokenTargets)
      .toEqual([{ set: "Live", inUse: true, unsaved: true, targets: ["sound “Pad”"] }]);
    const saved = source({ bindings: manager([set("Live", [recallSound("Pad")])],
      { selected: "Live", builtin: false, dirty: false, bindings: [recallSound("Pad")] }) });
    expect(planWorkspaceImport(sounds, saved, { sounds: "replace" }).brokenTargets)
      .toEqual([{ set: "Live", targets: ["sound “Pad”"] }]);
  });

  it("checks the set in use after Replace removes its saved copy", () => {
    const state = source({ bindings: manager([set("Live", [recallTuning("Alpha")])],
      { selected: "Live", builtin: false, dirty: false, bindings: [recallTuning("Alpha")] }) });
    const plan = planWorkspaceImport(workspace({
      tunings: { records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: null },
      bindings: { records: [], selected: null },
    }), state, { tunings: "replace", bindings: "replace" });
    expect(plan.brokenTargets).toEqual([{ set: "Live", inUse: true, unsaved: false, targets: ["tuning “Alpha”"] }]);
    expect(plan.brokenText).toBe("After import, your keybindings recall missing items: tuning “Alpha” in “Live” (in use).");
  });

  it("counts a file set already present as incoming, not as broken", () => {
    const live = set("Live", [recallTuning("Alpha")]);
    const state = source({ bindings: manager([live]) });
    const plan = planWorkspaceImport(workspace({
      tunings: { records: [tuningFileRecord(tuning("Other", ["5/4", "2/1"]))], selected: null },
      bindings: { records: [BINDINGS_LIBRARY.toFile(live)], selected: null },
    }), state, { tunings: "replace" });
    expect(plan.sections.find((section) => section.id === "bindings").unchanged).toEqual(["Live"]);
    expect(plan.missingTargets).toEqual(["tuning “Alpha”"]);
    expect(plan.brokenTargets).toEqual([]);
  });
});

describe("committing an import", () => {
  it("saves every library and reports counts, renames and replaced libraries", () => {
    const state = source({ bindings: manager([{ name: "Old", description: "", bindings: [] }]) });
    const plan = planWorkspaceImport(workspace({
      tunings: { records: [tuningFileRecord(tuning("Alpha", ["5/4", "2/1"]))], selected: null },
      bindings: { records: [BINDINGS_LIBRARY.toFile({ name: "Live", description: "", bindings: [] })], selected: null },
    }), state, { bindings: "replace" });
    const { text: report, problem } = commitWorkspaceImport(plan, state);
    expect(problem).toBe("");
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

  const quota = () => Object.assign(new Error("full"), { name: "QuotaExceededError" });
  const twoLibraries = () => workspace({
    tunings: { records: [tuningFileRecord(tuning("Gamma", ["2/1"]))], selected: null },
    sounds: { records: [{ ...BUILTIN_USER_SOUNDS[0], id: undefined, name: "Pad" }], selected: null },
    bindings: { records: [BINDINGS_LIBRARY.toFile({ name: "Live", description: "", bindings: [] })], selected: null },
  });

  it("tells panels of the changes once, after every library is saved", () => {
    const state = source();
    const heard = [];
    const stop = [
      subscribeUserTunings(() => heard.push(["tunings", loadUserSounds().length, state.bindings.presets.length])),
      subscribeUserSounds(() => heard.push(["sounds", loadUserTunings().length, state.bindings.presets.length])),
    ];
    try {
      commitWorkspaceImport(planWorkspaceImport(twoLibraries(), state), state);
    } finally { stop.forEach((unsubscribe) => unsubscribe()); }
    expect(heard).toEqual([["tunings", 1, 1], ["sounds", 3, 1]]);
  });

  it("removes a library again that was not stored before, and reports nothing changed", () => {
    expect(localStorage.getItem(USER_SOUNDS_KEY)).toBeNull();
    const state = source();
    state.bindings.setPresets = vi.fn(() => { throw quota(); });
    expect(() => commitWorkspaceImport(planWorkspaceImport(twoLibraries(), state), state))
      .toThrow("Nothing was imported: browser storage is full. Your libraries are unchanged.");
    expect(localStorage.getItem(USER_SOUNDS_KEY)).toBeNull();
  });

  it("says which libraries could not be put back", () => {
    const tuningsBefore = localStorage.getItem(USER_TUNINGS_STORAGE_KEY);
    const state = source();
    state.bindings.setPresets = vi.fn(() => { throw quota(); });
    const plan = planWorkspaceImport(twoLibraries(), state);
    const setItem = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
      // Putting the tunings back fails; everything else is written.
      if (key === USER_TUNINGS_STORAGE_KEY && value === tuningsBefore) throw quota();
      return setItem.call(this, key, value);
    });
    let heard = 0;
    const stop = subscribeUserTunings(() => { heard += 1; });
    try {
      expect(() => commitWorkspaceImport(plan, state)).toThrow("Import stopped: browser storage is full. " +
        "These libraries could not be put back and hold the imported items: tunings. The others are unchanged.");
    } finally { stop(); write.mockRestore(); }
    expect(loadUserTunings().map((record) => record.name)).toEqual(["Mine", "Alpha", "Gamma"]);
    expect(localStorage.getItem(USER_SOUNDS_KEY)).toBeNull();
    expect(heard).toBe(1);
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
    expect(await openWorkspaceSelection(plan, state))
      .toEqual({ opened: ["Tuning “Alpha 2”", "Sequence “Draft”"], failed: [] });
    expect(state.release).toHaveBeenCalledTimes(1);
    expect(state.release.mock.invocationCallOrder[0]).toBeLessThan(state.tuning.onLoadUser.mock.invocationCallOrder[0]);
    expect(state.tuning.onLoadUser).toHaveBeenCalledWith(expect.objectContaining({ name: "Alpha 2" }));
    expect(state.sequence.onLoad).toHaveBeenCalledWith(expect.objectContaining({ name: "Draft" }), { source: "user" });
    expect(state.bindings.selectPreset).not.toHaveBeenCalled();
    state.tuning.onLoadUser.mockClear();
    state.release.mockClear();
    expect(await openWorkspaceSelection(plan, state, { tabs: false, bindings: true }))
      .toEqual({ opened: ["Keybinding set “Live”"], failed: [] });
    expect(state.bindings.selectPreset).toHaveBeenCalledWith("Live", false);
    expect(state.tuning.onLoadUser).not.toHaveBeenCalled();
    // A keybinding set alone changes nothing that sounds.
    expect(state.release).not.toHaveBeenCalled();
  });

  it("opens what it can and lists what it could not, with the reason", async () => {
    const state = source();
    state.sequence.onLoad = vi.fn(() => { throw new Error("bad bars"); });
    const sequence = { type: "hexatone-sequence", version: 7, name: "Draft", snapshots: [], bars: [], tempi: [], repeats: [] };
    const plan = planWorkspaceImport(workspace({
      tunings: { records: [tuningFileRecord(tuning("Gamma", ["2/1"]))], selected: { source: "user", name: "Gamma" } },
      sequences: { records: [sequence], selected: { source: "user", name: "Draft" } },
      sounds: { records: [WORKSPACE_AREAS.find((area) => area.id === "sounds").library.toFile(
        { ...BUILTIN_USER_SOUNDS[0], id: undefined, name: "Pad" })], selected: { source: "user", name: "Pad" } },
    }), state);
    commitWorkspaceImport(plan, state);
    saveUserTunings(loadUserTunings().filter((record) => record.name !== "Gamma"));
    expect(await openWorkspaceSelection(plan, state)).toEqual({
      opened: ["Sound “Pad”"],
      failed: ["Tuning “Gamma” (not found)", "Sequence “Draft” (bad bars)"],
    });
    expect(state.sound.recall).toHaveBeenCalledWith(expect.objectContaining({ name: "Pad" }));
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

it("keeps The Tree tuning and independent snapshot references through workspace export and open", async () => {
  const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
  const frame = captureSequencePitchFrame({ tuning, settings: { ...tree, scale: tuning.scale } });
  const old = { ...frame, referenceInterval: String(tuning.scale[55]) };
  const midi = 69 + 12 * Math.log2(441 / 440);
  saveUserTunings([normalizeTuningRecord(tree)]);
  saveUserSequences([normalizeSequenceRecord({
    name: "Tree snapshots",
    snapshots: [old, frame].map((pitchFrame, index) => ({
      id: index + 1, pitchFrame, notes: [{ midicents: midi, ratioText: "27/16" }],
    })),
  })]);
  const state = source();
  state.sequence.savedName = "Tree snapshots";
  const file = await readWorkspaceFile(fileOf(workspaceFile(state)));
  localStorage.clear();
  const plan = planWorkspaceImport(file, state);
  commitWorkspaceImport(plan, state);
  await openWorkspaceSelection(plan, state);
  expect(loadUserTunings()[0]).toMatchObject({ reference_degree: 56, fundamental: 441 });
  expect(loadUserTunings()[0].scale[55]).toBe("27/16");
  const { snapshots } = buildLoadedSequenceWorkspace(state.sequence.onLoad.mock.calls[0][0]);
  expect(snapshots.map(s => s.pitchFrame.referenceInterval)).toEqual([old.referenceInterval, "27/16"]);
  expect(snapshots[1].pitchFrame.referenceFrequency).toBe(441);
  expect(snapshots[1].notes[0].midicents).toBeCloseTo(midi, 9);
});
