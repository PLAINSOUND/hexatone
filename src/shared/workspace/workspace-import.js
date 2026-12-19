/**
 * Import Workspace: reads a hexatone-workspace v1 file into the four user
 * libraries. Loaded on demand, when the user imports.
 *
 * Nothing changes until the user confirms the preview. Each section is
 * added (default), replaces its library, or is skipped. Adding never
 * overwrites: a taken name gets a number ("Name 2"), and keybinding sets in
 * the file follow the tunings and sounds they recall when those are renamed.
 * Items already present, also under the name an earlier import gave them,
 * are left out, so importing a file again adds nothing.
 * Built-ins are never touched. All libraries are saved together; if storage
 * fails, the previous libraries are put back.
 *
 * Opening the file's selected items is a separate step (openWorkspaceSelection).
 */
import { checkFileType, WORKSPACE_FILE } from "../persistence/file-types.js";
import {
  addToLibrary, isNumberedCopyName, isReservedName, parseLibraryValue, readFileText,
} from "../persistence/library-io.js";
import { MAX_TEXT_BATCH_BYTES } from "../persistence/import-limits.js";
import { WORKSPACE_AREAS, countsText } from "./workspace-export.js";
import { holdLibraryChanges } from "../persistence/library-changes.js";
import { saveLibraryOrder } from "../persistence/library-order.js";
import { loadUserTunings, saveUserTunings, USER_TUNINGS_STORAGE_KEY } from "../../hexatone_tab/user-tunings.js";
import {
  loadUserSequences, saveUserSequences, USER_SEQUENCES_STORAGE_KEY,
} from "../../sequencer_tab/library/sequence-library.jsx";
import { loadPresetSequenceByName } from "../../sequencer_tab/library/preset-sequences/index.js";
import { BUILTIN_USER_SOUNDS, loadUserSounds, saveUserSounds, USER_SOUNDS_KEY } from "../persistence/user-sounds.js";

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

// How each library is stored, and its storage key for putting it back.
// Keybinding sets live in the bindings manager, which writes storage before
// changing its own state, so a failed write leaves it as it was. They are
// saved last (WORKSPACE_AREAS order): once they are saved, the import is done
// and they never need putting back.
const STORE = {
  tunings: { key: USER_TUNINGS_STORAGE_KEY, save: (source, library) => saveUserTunings(library) },
  sequences: { key: USER_SEQUENCES_STORAGE_KEY, save: (source, library) => saveUserSequences(library) },
  sounds: { key: USER_SOUNDS_KEY, save: (source, library) => saveUserSounds(library) },
  bindings: { key: null, save: (source, library) => source.bindings.setPresets(library) },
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

// A record's content as a file, under one fixed name so that a renamed copy
// compares equal. Each record is read once per library: a large library is
// compared without serializing its items again for every incoming record.
const COMPARISON_NAME = "Hexatone comparison";
const contentForms = new WeakMap();
function contentForm(library, record) {
  let forms = contentForms.get(record);
  if (!forms) contentForms.set(record, forms = new Map());
  if (!forms.has(library)) forms.set(library, fileForm(library, { ...record, name: COMPARISON_NAME }));
  return forms.get(library);
}

/**
 * Imported records already in the library: `[{ record, as }]`, where `as` is
 * the library item's name. A record matches the item with its name and the
 * same content. When that name is taken by other content, an earlier import
 * may have numbered the record ("Alpha 2" for "Alpha"): an item with the same
 * content under a name the import could have given matches instead, so
 * importing a file again adds nothing. A free name is never matched to a
 * numbered item: "Pelog 13" is not "Pelog 12". Each item answers one record.
 */
function alreadyPresent(library, existing, records) {
  const byName = new Map(existing.map((record) => [record.name, record]));
  const options = { maxLength: library.maxLength, fallback: library.fallback, reserved: library.reserved ?? [],
    taken: new Set(byName.keys()) };
  const used = new Set();
  const matches = [];
  for (const record of records) {
    const exact = byName.get(record.name);
    if (!exact) continue;
    const form = contentForm(library, record);
    if (form === null) continue;
    const same = (item) => !used.has(item) && contentForm(library, item) === form;
    const match = same(exact) ? exact
      : existing.find((item) => item !== exact && isNumberedCopyName(item.name, record.name, options) && same(item));
    if (!match) continue;
    used.add(match);
    matches.push({ record, as: match.name });
  }
  return matches;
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
    // An empty list is an empty library, not an unreadable one.
    parsed[area.id] = Array.isArray(records) && records.length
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
 *
 * useOrder: for each imported section that says its order ("az" or
 * "custom") and brings items or replaces the library, the file's items come first in the file's order, then the
 * library's other items as they were, and the library takes that setting,
 * so its menu and Next/Previous step as in the file.
 */
export function planWorkspaceImport(file, source, modes = {}, { useOrder = true } = {}) {
  const sections = {};
  for (const area of WORKSPACE_AREAS) {
    const section = file.value.sections?.[area.id];
    const present = Array.isArray(section?.records);
    const parsed = parsedSection(file, area);
    // Replace is refused when the file has records for this library but none can
    // be read: it would empty the library. A section with no records may replace.
    const canReplace = present && !(parsed.records.length === 0 && parsed.skipped.length > 0);
    const asked = present && IMPORT_MODES.includes(modes[area.id]) ? modes[area.id] : present ? "add" : "skip";
    const mode = asked === "replace" && !canReplace ? "add" : asked;
    const order = present && ["az", "custom"].includes(section.order) ? section.order : null;
    sections[area.id] = {
      area, present, mode, canReplace, order, parsed, existing: area.load(source), selected: section?.selected ?? null,
    };
  }

  const known = new Set(WORKSPACE_AREAS.map((area) => area.id));
  const plan = {
    fileName: file.name, writtenBy: String(file.value.writtenBy ?? ""), sections: [],
    ignored: Object.keys(file.value.sections ?? {}).filter((id) => !known.has(id)),
  };
  const results = {};
  for (const area of WORKSPACE_AREAS) {
    const { present, mode, canReplace, parsed, existing, selected } = sections[area.id];
    let records = parsed.records;
    if (area.id === "bindings" && mode !== "skip")
      records = records.map((record) => followRenames(record,
        results.tunings?.names ?? [], results.sounds?.names ?? []));
    // Add leaves out what is already there unchanged; importing a file twice changes nothing.
    const alreadyThere = mode === "add" ? alreadyPresent(area.library, existing, records) : [];
    const found = new Set(alreadyThere.map((match) => match.record));
    const result = mode === "skip"
      ? { library: existing, added: [], renamed: [] }
      : addToLibrary(mode === "replace" ? [] : existing,
        records.filter((record) => !found.has(record)), nameOptions(area.library));
    // Where each record of the file ends up under another name: renamed on
    // adding, or already present under the name an earlier import gave it.
    const reused = alreadyThere.filter(({ record, as }) => as !== record.name)
      .map(({ record, as }) => ({ from: record.name, to: as }));
    results[area.id] = { ...result, names: [...reused, ...result.renamed], records: mode === "skip" ? [] : records,
      matched: new Set(alreadyThere.map(({ as }) => as)) };
    const { order } = sections[area.id];
    // A section that brings nothing leaves the library's order alone, unless it replaces it.
    const ordered = useOrder && !!order && (mode === "replace" || (mode === "add" && records.length > 0));
    let library = result.library;
    if (ordered) {
      // Each file record's name in the library: as found, or as added (in file order).
      const foundAs = new Map(alreadyThere.map(({ record, as }) => [record, as]));
      let next = 0;
      const fileNames = records.map((record) => foundAs.get(record) ?? result.added[next++]?.name);
      library = fileOrderFirst(library, fileNames);
    }
    let opens = null;
    if (selected?.name && mode !== "skip") {
      if (selected.source === "builtin") {
        if (isReservedName(selected.name, area.library.reserved)) opens = { source: "builtin", name: selected.name };
      } else if (records.some((record) => record.name === selected.name)) {
        opens = { source: "user", name: renamedTo(results[area.id].names, selected.name) };
      }
    }
    plan.sections.push({
      id: area.id, label: area.label, plural: area.plural, present, mode, canReplace,
      count: parsed.records.length, skipped: parsed.skipped, renamed: result.renamed,
      unchanged: alreadyThere.map(({ as }) => as), reused,
      added: result.added, library,
      removed: mode === "replace" ? existing.map((record) => record.name) : [],
      order, useOrder: ordered,
      opens,
    });
  }
  const names = (records) => new Set(records.map((record) => record.name));
  const before = { tunings: names(sections.tunings.existing), sounds: names(sections.sounds.existing) };
  const after = { tunings: names(results.tunings.library), sounds: names(results.sounds.library) };
  // The file's keybinding sets, as imported: what they recall that nothing will answer.
  plan.missingTargets = missingRecallTargets(results.bindings.records, after.tunings, after.sounds);
  plan.brokenTargets = brokenRecallTargets(source.bindings, sections.bindings.existing, results.bindings, before, after);
  plan.brokenText = brokenTargetsText(plan.brokenTargets);
  return plan;
}

// The library with the named items first, in that order, then the rest as they were.
function fileOrderFirst(library, names) {
  const byName = new Map(library.map((record) => [record.name, record]));
  const first = [...new Set(names)].map((name) => byName.get(name)).filter(Boolean);
  const placed = new Set(first);
  return [...first, ...library.filter((record) => !placed.has(record))];
}

/**
 * Keybinding sets the import keeps, and the set in use, that recall a tuning
 * or sound the import removes: `[{ set, targets, inUse?, unsaved? }]`, `set`
 * empty for an unnamed set in use. Targets missing before the import are not
 * counted; the file's own sets are in missingTargets.
 */
function brokenRecallTargets(manager, existing, result, before, after) {
  const broken = [];
  const check = (set, records, extra = {}) => {
    const was = new Set(missingRecallTargets(records, before.tunings, before.sounds));
    const targets = missingRecallTargets(records, after.tunings, after.sounds).filter((target) => !was.has(target));
    if (targets.length) broken.push({ set, targets, ...extra });
  };
  const kept = existing.filter((record) => result.library.includes(record) && !result.matched.has(record.name));
  for (const record of kept) check(record.name, [record]);
  // The set in use keeps working until another is chosen. A saved user set
  // that is unchanged was checked above, or is in the file.
  const checked = !manager?.dirty && !manager?.builtin &&
    (kept.some((record) => record.name === manager?.selected) || result.matched.has(manager?.selected));
  if (manager?.bindings?.length && !checked)
    check(manager.selected || "", [{ bindings: manager.bindings }], { inUse: true, unsaved: !!manager.dirty });
  return broken;
}

// The broken-keybindings note for the preview and the report; empty when none.
function brokenTargetsText(brokenTargets) {
  if (!brokenTargets.length) return "";
  const where = ({ set, inUse, unsaved }) => {
    const state = [inUse && "in use", unsaved && "unsaved"].filter(Boolean).join(", ");
    if (!set) return `the keybindings in use${unsaved ? " (unsaved)" : ""}`;
    return `“${set}”${state ? ` (${state})` : ""}`;
  };
  return `After import, your keybindings recall missing items: ${
    brokenTargets.map((entry) => `${entry.targets.join(", ")} in ${where(entry)}`).join("; ")}.`;
}

/**
 * What Replace would exchange, one line per library, for the second
 * confirmation: "2 tunings with 1 (1 unreadable in the file)". Empty when
 * Replace removes nothing.
 */
export function replaceLosses(plan) {
  return plan.sections
    .filter((section) => section.mode === "replace" && section.removed.length)
    .map((section) => {
      const removed = countsText([{ count: section.removed.length, plural: section.plural }]);
      const incoming = section.library.length ? String(section.library.length) : "none";
      const unreadable = section.skipped.length ? ` (${section.skipped.length} unreadable in the file)` : "";
      return `${removed} with ${incoming}${unreadable}`;
    });
}

/**
 * Saves every library the plan changes, together, and returns the report:
 * `{ text, problem }`, problem naming order settings that could not be
 * stored (the libraries are imported regardless). Panels hear of the
 * changes once, after the last save. On a storage error, each library
 * already saved gets its previous stored text back, checked by reading it
 * again, and the error is thrown: it says whether the libraries are as they
 * were, or which ones could not be put back.
 */
export function commitWorkspaceImport(plan, source) {
  const changing = plan.sections.filter((section) => section.mode !== "skip");
  const ids = changing.map((section) => section.id);
  if (ids.includes("bindings") && ids.at(-1) !== "bindings") throw new Error("Keybinding sets must be saved last.");
  const previous = Object.fromEntries(changing.filter((section) => STORE[section.id].key)
    .map((section) => [section.id, localStorage.getItem(STORE[section.id].key)]));
  const done = [];
  const orderFailed = [];
  const hold = holdLibraryChanges();
  try {
    for (const section of changing) {
      STORE[section.id].save(source, section.library);
      done.push(section.id);
    }
    // A preference beside the libraries: written once every library is saved.
    for (const section of changing)
      if (section.useOrder && !saveLibraryOrder(section.id, section.order)) orderFailed.push(section.id);
  } catch (error) {
    const notRestored = done.reverse().filter((id) => !restore(STORE[id].key, previous[id]));
    const reason = /quota/i.test(String(error?.name) + String(error?.message))
      ? "browser storage is full"
      : String(error?.message ?? "storage failed");
    if (!notRestored.length) throw new Error(`Nothing was imported: ${reason}. Your libraries are unchanged.`);
    const plurals = notRestored.map((id) => changing.find((section) => section.id === id).plural);
    throw new Error(`Import stopped: ${reason}. These libraries could not be put back and hold the imported ` +
      `items: ${plurals.join(", ")}. The others are unchanged.`);
  } finally {
    hold.release();
  }
  const failed = changing.filter((section) => orderFailed.includes(section.id));
  return {
    text: importWorkspaceReport(plan, { orderFailed }),
    problem: failed.length ? `Imported, but the order setting could not be saved: ${
      failed.map((section) => `${section.plural} (${orderLabel(section.order)})`).join(", ")}. ` +
      "The items are in the file's order; choose the setting in the library's order control." : "",
  };
}

const orderLabel = (order) => (order === "custom" ? "custom" : "A–Z");

// Writes back a library's previous stored text and reads it again: true when
// storage holds exactly what it held before the import.
function restore(key, text) {
  try {
    if (text === null) localStorage.removeItem(key);
    else localStorage.setItem(key, text);
    return localStorage.getItem(key) === text;
  } catch {
    return false;
  }
}

/** orderFailed: ids of libraries whose order setting could not be stored. */
export function importWorkspaceReport(plan, { orderFailed = [] } = {}) {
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
  const ordered = imported.filter((section) => section.useOrder && !orderFailed.includes(section.id))
    .map((section) => `${section.plural} (${orderLabel(section.order)})`);
  if (ordered.length) parts.push(`Order as in the file: ${ordered.join(", ")}.`);
  const renamed = imported.flatMap((section) => section.renamed);
  if (renamed.length) parts.push(`Renamed: ${renamed.map(({ from, to }) => `${from} → ${to}`).join(", ")}.`);
  const skipped = imported.flatMap((section) => section.skipped);
  if (skipped.length) parts.push(`Unreadable: ${skipped.map(({ source, reason }) => `${source}: ${reason}`).join(" ")}`);
  const left = plan.sections.filter((section) => section.present && section.mode === "skip");
  if (left.length) parts.push(`Not imported: ${left.map((section) => section.plural).join(", ")}.`);
  if (plan.missingTargets?.length) parts.push(`Keybinding sets in the file recall missing items: ${plan.missingTargets.join(", ")}.`);
  if (plan.brokenText) parts.push(plan.brokenText);
  if (plan.ignored?.length) parts.push(`Ignored (not read by this version): ${plan.ignored.join(", ")}.`);
  return parts.join("\n");
}

/**
 * Opens the file's selected items: tuning, sequence and sound when `tabs` is
 * true, and the keybinding set when `bindings` is true. Before opening a
 * tuning, sequence or sound, timed playback stops and sounding voices are
 * released once (source.release); a keybinding set alone changes nothing
 * that sounds. Returns `{ opened, failed }`: each a list like
 * `Sequence “Fall”`, failures with their reason. A failure here leaves the
 * import in place.
 */
export async function openWorkspaceSelection(plan, source, { tabs = true, bindings = false } = {}) {
  const opened = [];
  const failed = [];
  const pick = (id) => plan.sections.find((section) => section.id === id)?.opens;
  const tuning = tabs && pick("tunings");
  const sequence = tabs && pick("sequences");
  const sound = tabs && pick("sounds");
  const set = bindings && pick("bindings");
  if (tuning || sequence || sound) source.release?.();

  // `open` returns false when the item is not there.
  const attempt = async (label, open) => {
    try {
      if (await open() === false) failed.push(`${label} (not found)`);
      else opened.push(label);
    } catch (error) {
      failed.push(`${label} (${error?.message || "could not be opened"})`);
    }
  };
  if (tuning) await attempt(`Tuning “${tuning.name}”`, () => {
    if (tuning.source === "builtin") return void source.tuning.onLoadBuiltin?.({ name: tuning.name });
    const record = loadUserTunings().find((entry) => entry.name === tuning.name);
    if (!record) return false;
    source.tuning.onLoadUser?.(record);
  });
  if (sequence) await attempt(`Sequence “${sequence.name}”`, async () => {
    const record = sequence.source === "builtin"
      ? await loadPresetSequenceByName(sequence.name)
      : loadUserSequences().find((entry) => entry.name === sequence.name);
    if (!record) return false;
    // An explicit workspace sound takes precedence over a sequence default.
    const recall = source.sequence.onLoad?.(record, {
      source: sequence.source, ...(sound && { skipDefaultSound: true }),
    });
    // The Sounds tab reports asynchronous bank loading as for a direct recall.
    void Promise.resolve(recall).catch(() => {});
  });
  if (sound) await attempt(`Sound “${sound.name}”`, () => {
    const record = (sound.source === "builtin" ? BUILTIN_USER_SOUNDS : loadUserSounds())
      .find((entry) => entry.name === sound.name);
    if (!record) return false;
    // A bank may take a while to load; the Sounds tab reports its own trouble.
    void Promise.resolve(source.sound.recall?.(record)).catch(() => {});
  });
  if (set) await attempt(`Keybinding set “${set.name}”`, () => {
    if (set.source !== "builtin" && !source.bindings.presets.some((preset) => preset.name === set.name)) return false;
    source.bindings.selectPreset(set.name, set.source === "builtin");
  });
  return { opened, failed };
}
