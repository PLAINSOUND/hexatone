/**
 * Export Workspace: one file with the four user libraries and the item open in
 * each area (hexatone-workspace v1). Loaded on demand, when the user exports.
 *
 * The file holds saved states only. Unsaved work in an area is either saved to
 * its library first (the user's choice, per area) or left out; the report says
 * which. Saving from here never overwrites: a name already in use gets a
 * number ("Name 2"). Each section holds the same typed records as that
 * library's Export All, so each tab's Open File(s) can read its own section.
 */
import { fileTypeTag, WORKSPACE_FILE, workspaceFileName } from "../persistence/file-types.js";
import { uniqueLibraryName } from "../persistence/library-io.js";
import { loadLibraryOrder, saveLibraryRecord } from "../persistence/library-order.js";
import { loadUserTunings, saveUserTunings, TUNING_LIBRARY } from "../../hexatone_tab/user-tunings.js";
import { normalizeTuningRecord, settingsToTuningRecord, tuningLibrarySettings } from "../../hexatone_tab/tuning-record.js";
import {
  buildSequenceRecord, loadUserSequences, normalizeSequenceRecord, sameSequenceContent, saveUserSequences, SEQUENCE_LIBRARY,
} from "../../sequencer_tab/library/sequence-library.jsx";
import { loadPresetSequenceByName } from "../../sequencer_tab/library/preset-sequences/index.js";
import {
  availableUserSoundName, captureUserSound, findSound, loadUserSounds, restoreSelection, saveUserSounds, SOUND_LIBRARY,
  userSoundHasChanges,
} from "../persistence/user-sounds.js";
import { peekFluidSynthEngine } from "../audio/fluidsynth/index.js";
import { BINDINGS_LIBRARY } from "../input/keybindings.js";

const named = (value, fallback) => String(value ?? "").trim() || fallback;

// ---- Tunings -------------------------------------------------------------

function tuningState(source) {
  const tuning = source.tuning;
  const settings = tuningLibrarySettings(tuning.settings, tuning.controllerId, tuning.hejiNames);
  const name = String(settings.name ?? "").trim();
  return { ...tuning, settings, name };
}

const tunings = {
  id: "tunings",
  label: "Tuning",
  plural: "tunings",
  library: TUNING_LIBRARY,
  orderId: "tunings",
  load: loadUserTunings,
  selected(source) {
    const { activeSource, activePresetName } = source.tuning;
    return activeSource && activePresetName ? { source: activeSource, name: activePresetName } : null;
  },
  async unsaved(source) {
    const state = tuningState(source);
    const hasScale = Array.isArray(state.settings.scale) && state.settings.scale.length > 0;
    if (!hasScale) return null;
    const dirty = state.activeSource
      ? !!state.isPresetDirty || state.name !== state.activePresetName
      : true;
    return dirty ? { name: state.name || "User Tuning" } : null;
  },
  save(source) {
    const state = tuningState(source);
    const record = normalizeTuningRecord({
      ...settingsToTuningRecord(state.settings, { modulation_library: state.modulationLibrary }),
      name: state.name || "User Tuning",
    });
    if (!record) throw new Error("There is no valid tuning to save.");
    const result = saveLibraryRecord(loadUserTunings(), record, {
      attachedName: state.activeSource === "user" ? state.activePresetName : "",
      conflict: "rename", nameOptions: TUNING_LIBRARY,
    });
    saveUserTunings(result.library);
    state.onSaved?.(result.record);
    return result;
  },
};

// ---- Sequences -----------------------------------------------------------

const sequenceRecord = (sequence) => buildSequenceRecord(named(sequence.name, "User Sequence"), sequence);

const sequences = {
  id: "sequences",
  label: "Sequence",
  plural: "sequences",
  library: SEQUENCE_LIBRARY,
  orderId: "sequences",
  load: loadUserSequences,
  selected(source) {
    const { source: from, builtInName, savedName } = source.sequence;
    if (from === "builtin" && builtInName) return { source: "builtin", name: builtInName };
    return savedName ? { source: "user", name: savedName } : null;
  },
  async unsaved(source) {
    const sequence = source.sequence;
    const name = String(sequence.name ?? "").trim();
    const hasContent = (sequence.snapshots?.length ?? 0) > 0 || !!name ||
      !!String(sequence.description ?? "").trim();
    if (!hasContent) return null;
    const record = sequenceRecord(sequence);
    if (!record) return null;
    if (sequence.source === "builtin") {
      const builtIn = await loadPresetSequenceByName(sequence.builtInName);
      if (!builtIn) return null;
      const dirty = !sameSequenceContent(record, normalizeSequenceRecord(builtIn)) || name !== sequence.builtInName;
      return dirty ? { name: name || "User Sequence" } : null;
    }
    const saved = loadUserSequences().find((entry) => entry.name === sequence.savedName);
    const dirty = !saved || !sameSequenceContent(record, saved) || name !== sequence.savedName;
    return dirty ? { name: name || "User Sequence" } : null;
  },
  save(source) {
    const sequence = source.sequence;
    const record = sequenceRecord(sequence);
    if (!record) throw new Error("There is no valid sequence to save.");
    const result = saveLibraryRecord(loadUserSequences(), record, {
      attachedName: sequence.source === "user" ? sequence.savedName : "",
      conflict: "rename", nameOptions: SEQUENCE_LIBRARY,
    });
    saveUserSequences(result.library);
    sequence.onSaved?.(result.record.name);
    return result;
  },
};

// ---- Sounds --------------------------------------------------------------

function soundState(source) {
  const sound = source.sound;
  const library = loadUserSounds();
  const selection = restoreSelection(library);
  const selectedSound = findSound(selection.selection, library);
  const capture = () => captureUserSound(named(selection.name, "User Sound"), sound.settings, {
    id: selectedSound?.id, engine: peekFluidSynthEngine(), description: selection.description ?? "",
    mixer: sound.mixer ?? {}, referenceSoundfont: selectedSound?.soundfont, bankMix: sound.bankMix,
  });
  return { ...sound, library, selection, selectedSound, capture };
}

const sounds = {
  id: "sounds",
  label: "Sound",
  plural: "sounds",
  library: SOUND_LIBRARY,
  orderId: "sounds",
  load: loadUserSounds,
  selected(source) {
    const { selection, selectedSound } = soundState(source);
    if (!selectedSound) return null;
    return { source: selection.selection.startsWith("builtin:") ? "builtin" : "user", name: selectedSound.name };
  },
  async unsaved(source) {
    const { selection, selectedSound, capture } = soundState(source);
    // As the Sounds tab's name field: without a selected sound nothing is edited.
    if (!selectedSound) return null;
    const dirty = !String(selection.name ?? "").trim() || userSoundHasChanges(capture(), selectedSound);
    return dirty ? { name: named(selection.name, "User Sound") } : null;
  },
  save(source) {
    const state = soundState(source);
    const builtin = state.selection.selection.startsWith("builtin:");
    let record = state.capture();
    let result;
    if (builtin) {
      // A built-in sound is never overwritten: its edit becomes a user sound.
      const wanted = record.name;
      const name = availableUserSoundName(wanted, state.library);
      record = { ...record, id: undefined, name };
      result = { library: [...state.library, record], record, renamed: name === wanted ? null : { from: wanted, to: name } };
    } else {
      result = saveLibraryRecord(state.library, record, {
        attachedName: state.selectedSound?.name ?? "", conflict: "rename",
        nameOptions: { reserved: SOUND_LIBRARY.reserved, maxLength: SOUND_LIBRARY.maxLength, fallback: SOUND_LIBRARY.fallback },
      });
    }
    const library = saveUserSounds(result.library);
    const saved = library.find((entry) => entry.name === result.record.name) ?? result.record;
    state.markSaved?.({ selection: `user:${saved.name}`, name: saved.name, description: saved.description ?? "" });
    return { ...result, record: saved };
  },
};

// ---- Keybinding sets -----------------------------------------------------

const bindings = {
  id: "bindings",
  label: "Keybinding set",
  plural: "keybinding sets",
  library: BINDINGS_LIBRARY,
  orderId: "bindings",
  load: (source) => source.bindings.presets,
  selected(source) {
    const manager = source.bindings;
    return manager.selected ? { source: manager.builtin ? "builtin" : "user", name: manager.selected } : null;
  },
  async unsaved(source) {
    const manager = source.bindings;
    return manager.dirty ? { name: named(manager.metadata.name, "User Keybindings") } : null;
  },
  save(source) {
    const manager = source.bindings;
    const wanted = named(manager.metadata.name, "User Keybindings");
    let record;
    if (manager.builtin) {
      // A built-in set is saved as a copy, as in the Keybindings tab.
      record = manager.savePreset(wanted, true);
    } else {
      const others = manager.presets.map((preset) => preset.name).filter((name) => name !== manager.selected);
      const name = others.includes(wanted) ? uniqueLibraryName(wanted, others, BINDINGS_LIBRARY) : wanted;
      record = manager.savePreset(name, false);
    }
    if (!record) throw new Error("The keybinding set could not be saved.");
    return { library: manager.presets, record, renamed: record.name === wanted ? null : { from: wanted, to: record.name } };
  },
};

export const WORKSPACE_AREAS = [tunings, sequences, sounds, bindings];

/** Each area with unsaved work: [{ id, label, name }]. */
export async function findUnsavedWork(source = null) {
  if (!source) return [];
  const found = [];
  for (const area of WORKSPACE_AREAS) {
    const item = await area.unsaved(source);
    if (item) found.push({ id: area.id, label: area.label, name: item.name });
  }
  return found;
}

/**
 * What Export Workspace would write now: the saved items per library, and the
 * unsaved work that can be saved first.
 */
export async function workspacePreview(source) {
  return {
    counts: WORKSPACE_AREAS.map((area) => ({ id: area.id, count: area.load(source).length, plural: area.plural })),
    unsaved: await findUnsavedWork(source),
  };
}

export function countsText(counts) {
  return counts.map(({ count, plural }) => `${count} ${count === 1 ? plural.replace(/s$/, "") : plural}`).join(", ");
}

/**
 * The workspace file for the current libraries and selections. Records are
 * in the library's stored order, which is its custom order even while the
 * menu shows A–Z; `order` says which the menu shows ("az" or "custom"), so
 * Import Workspace can reproduce the menu, and Next/Previous, elsewhere.
 */
export function workspaceFile(source, { writtenBy = "Hexatone", savedSelections = {} } = {}) {
  const sections = {};
  for (const area of WORKSPACE_AREAS) {
    sections[area.id] = {
      order: loadLibraryOrder(area.orderId),
      records: area.load(source).map(area.library.toFile),
      selected: savedSelections[area.id] ?? area.selected(source),
    };
  }
  return { ...fileTypeTag(WORKSPACE_FILE), writtenBy, sections };
}

/**
 * Saves the chosen areas, writes the file to `target` and returns the report
 * text. The caller asks where to save first (pickJsonSaveTarget), straight
 * from the click, so a cancel there changes nothing.
 * save: the area ids to save first; other unsaved areas are left out.
 * download: a test hook used in place of `target`.
 */
export async function exportWorkspace(source, { save = [], unsaved = [], writtenBy, download, target: chosen } = {}) {
  const target = chosen ?? (download && { write: (json) => download({ json, filename: workspaceFileName() }) });
  if (!target) throw new Error("No file was chosen for the workspace.");
  const saved = [];
  const renamed = [];
  const failed = [];
  const savedSelections = {};
  for (const area of WORKSPACE_AREAS) {
    const item = unsaved.find((entry) => entry.id === area.id);
    if (!save.includes(area.id) || !item) continue;
    try {
      const result = area.save(source);
      saved.push(`${area.label} “${result.record.name}”`);
      if (result.renamed) renamed.push(`${result.renamed.from} → ${result.renamed.to}`);
      savedSelections[area.id] = { source: "user", name: result.record.name };
    } catch (error) {
      failed.push(`${area.label} “${item.name}” (${String(error?.message ?? "could not be saved").replace(/\.$/, "")})`);
    }
  }
  const file = workspaceFile(source, { writtenBy, savedSelections });
  await target.write(JSON.stringify(file));
  // Work not chosen for saving; work that failed to save is in `failed`.
  const leftOut = unsaved.filter((item) => !save.includes(item.id)).map((item) => `${item.label} “${item.name}”`);
  return workspaceReport(file, { saved, renamed, leftOut, failed, download: !!target.download });
}

/**
 * The export report: `{ text, problem }`. `problem` names the work that was
 * to be saved but could not be, so the file lacks it; the first line then
 * says the export is incomplete. download: the file went to the browser's
 * downloads, which cannot report a cancel.
 */
export function workspaceReport(file, { saved = [], renamed = [], leftOut = [], failed = [], download = false } = {}) {
  const counts = WORKSPACE_AREAS.map((area) => ({ count: file.sections[area.id].records.length, plural: area.plural }));
  const done = download ? "Workspace download started" : "Exported workspace";
  const parts = [`${failed.length ? `${done}, with omissions` : done}: ${countsText(counts)}.`];
  if (saved.length) parts.push(`Saved: ${saved.join(", ")}.`);
  if (renamed.length) parts.push(`Renamed: ${renamed.join(", ")}.`);
  if (leftOut.length) parts.push(`Not included (unsaved): ${leftOut.join(", ")}.`);
  const problem = failed.length ? `Could not be saved, so the file lacks these edits: ${failed.join(", ")}.` : "";
  return { text: parts.join("\n"), problem };
}
