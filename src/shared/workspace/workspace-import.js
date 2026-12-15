/**
 * Import Workspace: reads a hexatone-workspace v1 file into the four user
 * libraries. Loaded on demand, when the user imports.
 *
 * Nothing changes until the user confirms the preview. Each section is
 * added (default), replaces its library, or is skipped. Adding never
 * overwrites: a taken name gets a number ("Name 2"), and keybinding sets in
 * the file follow the tunings and sounds they recall when those are renamed.
 * Built-ins are never touched. All libraries are saved together; if storage
 * fails, the previous libraries are put back.
 *
 * Opening the file's selected items is a separate step (openWorkspaceSelection).
 */
import { checkFileType, WORKSPACE_FILE } from "../persistence/file-types.js";
import { addToLibrary, parseLibraryValue } from "../persistence/library-io.js";
import { MAX_TEXT_BATCH_BYTES } from "../persistence/import-limits.js";
import { WORKSPACE_AREAS, countsText } from "./workspace-export.js";
import { loadUserTunings, saveUserTunings } from "../../hexatone_tab/user-tunings.js";
import { loadUserSequences, saveUserSequences } from "../../sequencer_tab/library/sequence-library.jsx";
import { loadPresetSequenceByName } from "../../sequencer_tab/library/preset-sequences/index.js";
import { BUILTIN_USER_SOUNDS, loadUserSounds, saveUserSounds } from "../persistence/user-sounds.js";

export const IMPORT_MODES = ["add", "replace", "skip"];

const fileText = (file) => typeof file.text === "function"
  ? file.text()
  : new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });

/** Reads and checks a workspace file; throws with a readable message. */
export async function readWorkspaceFile(file) {
  if (!file) throw new Error("No file chosen.");
  if ((Number(file.size) || 0) > MAX_TEXT_BATCH_BYTES) throw new Error("A workspace file is limited to 32 MiB.");
  let value;
  try {
    value = JSON.parse(await fileText(file));
  } catch {
    throw new Error(`${file.name} is not valid JSON.`);
  }
  if (!value || typeof value !== "object" || value.type !== WORKSPACE_FILE.type)
    throw new Error(`${file.name} is not a Hexatone workspace file.`);
  checkFileType(value, WORKSPACE_FILE);
  if (!value.sections || typeof value.sections !== "object")
    throw new Error(`${file.name} has no libraries.`);
  return { name: file.name, value };
}

// How each library is stored. Keybinding sets live in the bindings manager.
const STORE = {
  tunings: (source, library) => saveUserTunings(library),
  sequences: (source, library) => saveUserSequences(library),
  sounds: (source, library) => saveUserSounds(library),
  bindings: (source, library) => source.bindings.setPresets(library),
};

const isReserved = (library, name) => typeof library.reserved === "function"
  ? library.reserved(name)
  : (library.reserved ?? []).includes(name);

const nameOptions = (library) => ({
  reserved: library.reserved ?? [], maxLength: library.maxLength, fallback: library.fallback,
});

const renamedTo = (renamed, name) => renamed.find((entry) => entry.from === name)?.to ?? name;

// Recall targets that name a user tuning or user sound follow its rename.
function followRenames(record, tuningRenames, soundRenames) {
  if (!tuningRenames.length && !soundRenames.length) return record;
  const bindings = (record.bindings ?? []).map((binding) => {
    const id = binding?.target?.id;
    if (typeof id !== "string") return binding;
    let prefix = null;
    let renames = null;
    if (id.startsWith("recall:tuning:user:")) [prefix, renames] = ["recall:tuning:user:", tuningRenames];
    else if (id.startsWith("recall:user:")) [prefix, renames] = ["recall:user:", soundRenames];
    if (!prefix) return binding;
    const name = id.slice(prefix.length);
    const next = renamedTo(renames, name);
    if (next === name) return binding;
    const label = typeof binding.target.label === "string" && binding.target.label.endsWith(` · ${name}`)
      ? `${binding.target.label.slice(0, -name.length)}${next}`
      : binding.target.label;
    return { ...binding, target: { ...binding.target, id: prefix + next, label } };
  });
  return { ...record, bindings };
}

// Recall targets in the imported sets that nothing will answer after import.
function missingRecallTargets(bindingRecords, tuningNames, soundNames) {
  const missing = new Set();
  for (const record of bindingRecords) for (const binding of record.bindings ?? []) {
    const id = binding?.target?.id;
    if (typeof id !== "string") continue;
    if (id.startsWith("recall:tuning:user:")) {
      const name = id.slice("recall:tuning:user:".length);
      if (!tuningNames.has(name)) missing.add(`tuning “${name}”`);
    } else if (id.startsWith("recall:user:")) {
      const name = id.slice("recall:user:".length);
      if (!soundNames.has(name)) missing.add(`sound “${name}”`);
    } else if (id.startsWith("recall:builtin:")) {
      const name = id.slice("recall:builtin:".length);
      if (!BUILTIN_USER_SOUNDS.some((sound) => sound.name === name)) missing.add(`built-in sound “${name}”`);
    }
  }
  return [...missing];
}

/**
 * What importing `file` would do with the given modes (`{ tunings: "add", … }`),
 * without changing anything.
 */
export function planWorkspaceImport(file, source, modes = {}) {
  const sections = {};
  for (const area of WORKSPACE_AREAS) {
    const section = file.value.sections?.[area.id];
    const present = Array.isArray(section?.records);
    const parsed = present
      ? parseLibraryValue(section.records, `${area.plural}`, {
        kind: area.library.kind, normalize: area.library.normalize, accepts: area.library.accepts,
        itemLabel: area.library.itemLabel ?? area.library.kind.label,
      })
      : { records: [], skipped: [] };
    const mode = present && IMPORT_MODES.includes(modes[area.id]) ? modes[area.id] : present ? "add" : "skip";
    sections[area.id] = { area, present, mode, parsed, existing: area.load(source), selected: section?.selected ?? null };
  }

  const plan = { fileName: file.name, writtenBy: String(file.value.writtenBy ?? ""), sections: [] };
  const results = {};
  for (const area of WORKSPACE_AREAS) {
    const { present, mode, parsed, existing, selected } = sections[area.id];
    let records = parsed.records;
    if (area.id === "bindings" && mode !== "skip")
      records = records.map((record) => followRenames(record,
        results.tunings?.renamed ?? [], results.sounds?.renamed ?? []));
    const result = mode === "skip"
      ? { library: existing, added: [], renamed: [] }
      : addToLibrary(mode === "replace" ? [] : existing, records, nameOptions(area.library));
    results[area.id] = result;
    let opens = null;
    if (selected?.name && mode !== "skip") {
      if (selected.source === "builtin") {
        if (isReserved(area.library, selected.name)) opens = { source: "builtin", name: selected.name };
      } else if (records.some((record) => record.name === selected.name)) {
        opens = { source: "user", name: renamedTo(result.renamed, selected.name) };
      }
    }
    plan.sections.push({
      id: area.id, label: area.label, plural: area.plural, present, mode,
      count: parsed.records.length, skipped: parsed.skipped, renamed: result.renamed,
      added: result.added, library: result.library,
      removed: mode === "replace" ? existing.map((record) => record.name) : [],
      opens,
    });
  }
  const bindingsSection = plan.sections.find((section) => section.id === "bindings");
  plan.missingTargets = bindingsSection.mode === "skip" ? [] : missingRecallTargets(
    bindingsSection.added,
    new Set(results.tunings.library.map((record) => record.name)),
    new Set(results.sounds.library.map((record) => record.name)),
  );
  return plan;
}

/** What Replace would remove, for the second confirmation; empty when nothing. */
export function replaceLosses(plan) {
  return plan.sections
    .filter((section) => section.mode === "replace" && section.removed.length)
    .map((section) => countsText([{ count: section.removed.length, plural: section.plural }]));
}

/**
 * Saves every library the plan changes, together. On a storage error the
 * previous libraries are put back and the error is thrown.
 */
export function commitWorkspaceImport(plan, source) {
  const changing = plan.sections.filter((section) => section.mode !== "skip");
  const previous = Object.fromEntries(changing.map((section) =>
    [section.id, WORKSPACE_AREAS.find((area) => area.id === section.id).load(source)]));
  const done = [];
  try {
    for (const section of changing) {
      STORE[section.id](source, section.library);
      done.push(section.id);
    }
  } catch (error) {
    for (const id of done.reverse()) {
      try { STORE[id](source, previous[id]); } catch { /* Report the first error below. */ }
    }
    const reason = /quota/i.test(String(error?.name) + String(error?.message))
      ? "browser storage is full"
      : String(error?.message ?? "storage failed");
    throw new Error(`Nothing was imported: ${reason}. Your libraries are unchanged.`);
  }
  return importWorkspaceReport(plan);
}

export function importWorkspaceReport(plan) {
  const imported = plan.sections.filter((section) => section.mode !== "skip");
  const counts = imported.map((section) => ({ count: section.added.length, plural: section.plural }));
  const parts = [imported.length ? `Imported workspace: ${countsText(counts)}.` : "Nothing imported."];
  const replaced = imported.filter((section) => section.mode === "replace").map((section) => section.plural);
  if (replaced.length) parts.push(`Replaced: ${replaced.join(", ")}.`);
  const renamed = imported.flatMap((section) => section.renamed);
  if (renamed.length) parts.push(`Renamed: ${renamed.map(({ from, to }) => `${from} → ${to}`).join(", ")}.`);
  const skipped = imported.flatMap((section) => section.skipped);
  if (skipped.length) parts.push(`Unreadable: ${skipped.map(({ source, reason }) => `${source}: ${reason}`).join(" ")}`);
  const left = plan.sections.filter((section) => section.present && section.mode === "skip");
  if (left.length) parts.push(`Not imported: ${left.map((section) => section.plural).join(", ")}.`);
  if (plan.missingTargets?.length) parts.push(`Keybindings recall missing ${plan.missingTargets.join(", ")}.`);
  return parts.join("\n");
}

/**
 * Opens the file's selected items: tuning, sequence and sound when `tabs` is
 * true, and the keybinding set when `bindings` is true. Returns what was opened.
 */
export async function openWorkspaceSelection(plan, source, { tabs = true, bindings = false } = {}) {
  const opened = [];
  const pick = (id) => plan.sections.find((section) => section.id === id)?.opens;
  const tuning = tabs && pick("tunings");
  if (tuning) {
    if (tuning.source === "builtin") source.tuning.onLoadBuiltin?.({ name: tuning.name });
    else {
      const record = loadUserTunings().find((entry) => entry.name === tuning.name);
      if (record) source.tuning.onLoadUser?.(record);
    }
    opened.push(`Tuning “${tuning.name}”`);
  }
  const sequence = tabs && pick("sequences");
  if (sequence) {
    const record = sequence.source === "builtin"
      ? await loadPresetSequenceByName(sequence.name)
      : loadUserSequences().find((entry) => entry.name === sequence.name);
    if (record) {
      source.sequence.onLoad?.(record, { source: sequence.source });
      opened.push(`Sequence “${sequence.name}”`);
    }
  }
  const sound = tabs && pick("sounds");
  if (sound) {
    const record = (sound.source === "builtin" ? BUILTIN_USER_SOUNDS : loadUserSounds())
      .find((entry) => entry.name === sound.name);
    if (record) {
      source.sound.recall?.(record);
      opened.push(`Sound “${sound.name}”`);
    }
  }
  const set = bindings && pick("bindings");
  if (set) {
    source.bindings.selectPreset(set.name, set.source === "builtin");
    opened.push(`Keybinding set “${set.name}”`);
  }
  return opened;
}
