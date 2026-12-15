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
import { addToLibrary, isReservedName, parseLibraryValue, readFileText } from "../persistence/library-io.js";
import { MAX_TEXT_BATCH_BYTES } from "../persistence/import-limits.js";
import { WORKSPACE_AREAS, countsText } from "./workspace-export.js";
import { loadUserTunings, saveUserTunings } from "../../hexatone_tab/user-tunings.js";
import { loadUserSequences, saveUserSequences } from "../../sequencer_tab/library/sequence-library.jsx";
import { loadPresetSequenceByName } from "../../sequencer_tab/library/preset-sequences/index.js";
import { BUILTIN_USER_SOUNDS, loadUserSounds, saveUserSounds } from "../persistence/user-sounds.js";

export const IMPORT_MODES = ["add", "replace", "skip"];

/** Reads and checks a workspace file; throws with a readable message. */
export async function readWorkspaceFile(file) {
  if (!file) throw new Error("No file chosen.");
  if ((Number(file.size) || 0) > MAX_TEXT_BATCH_BYTES) throw new Error("A workspace file is limited to 32 MiB.");
  let value;
  try {
    value = JSON.parse(await readFileText(file));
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

const nameOptions = (library) => ({
  reserved: library.reserved ?? [], maxLength: library.maxLength, fallback: library.fallback,
});

// Records compared as files: key order and storage-only fields do not count.
const stableJson = (value) => JSON.stringify(value, (key, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((k) => [k, item[k]]))
    : item);
const fileForm = (library, record) => {
  try {
    const file = library.toFile(record);
    // Pass a stored record through the same reader as an imported one.
    const read = library.normalize(file);
    return stableJson(read ? library.toFile(read) : file);
  } catch { return null; }
};

/** Imported records whose name and content match an item already in the library. */
function alreadyPresent(library, existing, records) {
  const byName = new Map(existing.map((record) => [record.name, record]));
  return records.filter((record) => {
    const match = byName.get(record.name);
    if (!match) return false;
    const form = fileForm(library, record);
    return form !== null && form === fileForm(library, match);
  });
}

const renamedTo = (renamed, name) => renamed.find((entry) => entry.from === name)?.to ?? name;

// The library item a keybinding recalls: { kind, prefix, name } or null.
const RECALL_PREFIXES = [
  ["tuning", "recall:tuning:user:"], ["sound", "recall:user:"], ["builtin-sound", "recall:builtin:"],
];
function recallTarget(binding) {
  const id = binding?.target?.id;
  if (typeof id !== "string") return null;
  const match = RECALL_PREFIXES.find(([, prefix]) => id.startsWith(prefix));
  return match ? { kind: match[0], prefix: match[1], name: id.slice(match[1].length) } : null;
}

// Recall targets that name a user tuning or user sound follow its rename.
function followRenames(record, tuningRenames, soundRenames) {
  if (!tuningRenames.length && !soundRenames.length) return record;
  const bindings = (record.bindings ?? []).map((binding) => {
    const target = recallTarget(binding);
    const renames = target?.kind === "tuning" ? tuningRenames : target?.kind === "sound" ? soundRenames : null;
    if (!renames) return binding;
    const { prefix, name } = target;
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
    const target = recallTarget(binding);
    if (!target) continue;
    const { kind, name } = target;
    if (kind === "tuning" && !tuningNames.has(name)) missing.add(`tuning “${name}”`);
    else if (kind === "sound" && !soundNames.has(name)) missing.add(`sound “${name}”`);
    else if (kind === "builtin-sound" && !BUILTIN_USER_SOUNDS.some((sound) => sound.name === name))
      missing.add(`built-in sound “${name}”`);
  }
  return [...missing];
}

// Each file's sections are checked once; changing a mode plans again from here.
const parsedSections = new WeakMap();
function parsedSection(file, area) {
  let parsed = parsedSections.get(file.value);
  if (!parsed) parsedSections.set(file.value, parsed = {});
  if (!parsed[area.id]) {
    const records = file.value.sections?.[area.id]?.records;
    parsed[area.id] = Array.isArray(records)
      ? parseLibraryValue(records, area.plural, {
        kind: area.library.kind, normalize: area.library.normalize, accepts: area.library.accepts,
        itemLabel: area.library.itemLabel ?? area.library.kind.label,
      })
      : { records: [], skipped: [] };
  }
  return parsed[area.id];
}

/**
 * What importing `file` would do with the given modes (`{ tunings: "add", … }`),
 * without changing anything. Sections this version does not know are listed
 * in `ignored`.
 */
export function planWorkspaceImport(file, source, modes = {}) {
  const sections = {};
  for (const area of WORKSPACE_AREAS) {
    const section = file.value.sections?.[area.id];
    const present = Array.isArray(section?.records);
    const parsed = parsedSection(file, area);
    const mode = present && IMPORT_MODES.includes(modes[area.id]) ? modes[area.id] : present ? "add" : "skip";
    sections[area.id] = { area, present, mode, parsed, existing: area.load(source), selected: section?.selected ?? null };
  }

  const known = new Set(WORKSPACE_AREAS.map((area) => area.id));
  const plan = {
    fileName: file.name, writtenBy: String(file.value.writtenBy ?? ""), sections: [],
    ignored: Object.keys(file.value.sections ?? {}).filter((id) => !known.has(id)),
  };
  const results = {};
  for (const area of WORKSPACE_AREAS) {
    const { present, mode, parsed, existing, selected } = sections[area.id];
    let records = parsed.records;
    if (area.id === "bindings" && mode !== "skip")
      records = records.map((record) => followRenames(record,
        results.tunings?.renamed ?? [], results.sounds?.renamed ?? []));
    // Add leaves out what is already there unchanged; importing a file twice changes nothing.
    const alreadyThere = mode === "add" ? alreadyPresent(area.library, existing, records) : [];
    const result = mode === "skip"
      ? { library: existing, added: [], renamed: [] }
      : addToLibrary(mode === "replace" ? [] : existing,
        records.filter((record) => !alreadyThere.includes(record)), nameOptions(area.library));
    results[area.id] = result;
    let opens = null;
    if (selected?.name && mode !== "skip") {
      if (selected.source === "builtin") {
        if (isReservedName(selected.name, area.library.reserved)) opens = { source: "builtin", name: selected.name };
      } else if (records.some((record) => record.name === selected.name)) {
        opens = { source: "user", name: renamedTo(result.renamed, selected.name) };
      }
    }
    plan.sections.push({
      id: area.id, label: area.label, plural: area.plural, present, mode,
      count: parsed.records.length, skipped: parsed.skipped, renamed: result.renamed,
      unchanged: alreadyThere.map((record) => record.name),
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
  const anyAdded = counts.some(({ count }) => count > 0);
  const parts = [!imported.length ? "Nothing imported."
    : anyAdded ? `Imported workspace: ${countsText(counts)}.` : "Imported workspace: nothing new."];
  const unchanged = imported.filter((section) => section.unchanged?.length)
    .map((section) => ({ count: section.unchanged.length, plural: section.plural }));
  if (unchanged.length) parts.push(`Already present: ${countsText(unchanged)}.`);
  const replaced = imported.filter((section) => section.mode === "replace").map((section) => section.plural);
  if (replaced.length) parts.push(`Replaced: ${replaced.join(", ")}.`);
  const renamed = imported.flatMap((section) => section.renamed);
  if (renamed.length) parts.push(`Renamed: ${renamed.map(({ from, to }) => `${from} → ${to}`).join(", ")}.`);
  const skipped = imported.flatMap((section) => section.skipped);
  if (skipped.length) parts.push(`Unreadable: ${skipped.map(({ source, reason }) => `${source}: ${reason}`).join(" ")}`);
  const left = plan.sections.filter((section) => section.present && section.mode === "skip");
  if (left.length) parts.push(`Not imported: ${left.map((section) => section.plural).join(", ")}.`);
  if (plan.missingTargets?.length) parts.push(`Keybindings recall missing ${plan.missingTargets.join(", ")}.`);
  if (plan.ignored?.length) parts.push(`Ignored (not read by this version): ${plan.ignored.join(", ")}.`);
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
