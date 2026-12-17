/**
 * One import and export path for the user libraries: tunings, sequences,
 * sounds and keybindings. Each area supplies its file kind and normalizer; the
 * rules here are shared.
 *
 * Import adds to a library and never overwrites. A bad file or record is
 * skipped and named; the rest still import. Duplicate names get a number,
 * checked against both user and built-in names. Every import ends with a
 * report saying what was added, renamed and skipped.
 */

import { exportFilename } from "./export-filename.js";
import { checkFileType, WORKSPACE_FILE, WORKSPACE_SECTION_FOR } from "./file-types.js";
import { MAX_TEXT_BATCH_BYTES, MAX_TEXT_IMPORT_BYTES } from "./import-limits.js";

export const MAX_IMPORT_FILES = 10000;

// Blob.text() where available; FileReader otherwise.
export const readFileText = (file) => typeof file.text === "function"
  ? file.text()
  : new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });

/**
 * Reads the selected files as text. Too many files, or too many bytes in all,
 * rejects the whole selection; an oversized or unreadable file is skipped.
 * Returns `[{ name, text }]` and `[{ source, reason }]`.
 */
export async function readImportFiles(files) {
  const list = Array.from(files ?? []);
  if (list.length > MAX_IMPORT_FILES)
    throw new Error(`Import at most ${MAX_IMPORT_FILES} files at once.`);
  const total = list.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  if (total > MAX_TEXT_BATCH_BYTES) throw new Error("Imports are limited to 32 MiB per selection.");
  const texts = [];
  const skipped = [];
  for (const file of list) {
    if ((Number(file.size) || 0) > MAX_TEXT_IMPORT_BYTES) {
      skipped.push({ source: file.name, reason: "larger than 4 MiB." });
      continue;
    }
    try {
      texts.push({ name: file.name, text: await readFileText(file) });
    } catch {
      skipped.push({ source: file.name, reason: "could not be read." });
    }
  }
  return { texts, skipped };
}

const errorText = (error, fallback) => {
  const text = String(error?.message ?? "").trim();
  return text ? (/[.!?]$/.test(text) ? text : `${text}.`) : fallback;
};

/**
 * Parses one file's text into library records. The file may hold one record
 * or an array. Each record is checked for type and version, then normalized;
 * a record that fails is skipped with the reason. `accepts` can reject an
 * untyped record that belongs to another area. A single record without a
 * name takes the file name.
 */
export function parseLibraryRecords(text, fileName, { kind, normalize, accepts = () => true, itemLabel = kind.label }) {
  const records = [];
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { records, skipped: [{ source: fileName, reason: "not valid JSON." }] };
  }
  // A workspace file: take this library's section and ignore the rest.
  if (value && typeof value === "object" && value.type === WORKSPACE_FILE.type) {
    try { checkFileType(value, WORKSPACE_FILE); }
    catch (error) { return { records, skipped: [{ source: fileName, reason: errorText(error, "not a valid workspace.") }] }; }
    const section = value.sections?.[WORKSPACE_SECTION_FOR[kind.type]];
    if (!Array.isArray(section?.records))
      return { records, skipped: [{ source: fileName, reason: `no ${itemLabel}s in this workspace.` }] };
    value = section.records;
  }
  return parseLibraryValue(value, fileName, { kind, normalize, accepts, itemLabel });
}

/**
 * Checks and normalizes records already read from JSON: one record or an
 * array. Used by parseLibraryRecords and by Import Workspace for each section.
 */
export function parseLibraryValue(value, fileName, { kind, normalize, accepts = () => true, itemLabel = kind.label }) {
  const records = [];
  const skipped = [];
  const isArray = Array.isArray(value);
  const items = isArray ? value : [value];
  if (!items.length) return { records, skipped: [{ source: fileName, reason: `no ${itemLabel}s found.` }] };
  const fallbackName = String(fileName ?? "").replace(/\.[^.]+$/, "");
  items.forEach((item, index) => {
    const source = isArray ? `${fileName} #${index + 1}` : fileName;
    try {
      checkFileType(item, kind);
      if (!item || typeof item !== "object" || Array.isArray(item) || !accepts(item))
        throw new Error(`not a Hexatone ${kind.label} file.`);
      const named = !isArray && !String(item.name ?? "").trim() ? { ...item, name: fallbackName } : item;
      const record = normalize(named);
      if (!record) throw new Error(`not a valid ${itemLabel}.`);
      records.push(record);
    } catch (error) {
      skipped.push({ source, reason: errorText(error, `not a valid ${itemLabel}.`) });
    }
  });
  return { records, skipped };
}

/**
 * Returns `base`, or `base 2`, `base 3` … when the name is taken or reserved
 * for a built-in. A trailing number continues: `Pelog 2` becomes `Pelog 3`.
 * With `maxLength`, the stem is shortened to fit the number. `reserved` is a
 * list of built-in names or a test function.
 */
/** Whether `name` is reserved: `reserved` is a list of built-in names or a test function. */
export const isReservedName = (name, reserved = []) =>
  typeof reserved === "function" ? !!reserved(name) : reserved.includes(name);

export function uniqueLibraryName(base, taken, { reserved = [], maxLength = Infinity, fallback = "Untitled" } = {}) {
  const takenSet = new Set(taken);
  const reservedSet = typeof reserved === "function" ? null : new Set(reserved);
  const isReserved = reservedSet ? (name) => reservedSet.has(name) : reserved;
  const used = { has: (name) => takenSet.has(name) || isReserved(name) };
  const fit = (stem, ending = "") =>
    `${stem.slice(0, Math.max(0, maxLength - ending.length)).trimEnd()}${ending}`;
  const raw = fit(String(base ?? "").trim() || fallback);
  if (!used.has(raw)) return raw;
  // "Pelog (2)" continues its bracketed copy number.
  const bracketed = raw.match(/^(.*?)\s+\((\d+)\)$/);
  if (bracketed) return numbered(bracketed[1], Number(bracketed[2]) + 1, (n) => ` (${n})`);
  // "Default 5" continues its number only when "Default" exists too, so the
  // number is a copy number; "Pelog 12" keeps its own number: "Pelog 12 (2)".
  const plain = raw.match(/^(.*?)\s+(\d+)$/);
  if (plain && used.has(plain[1])) return numbered(plain[1], Number(plain[2]) + 1, (n) => ` ${n}`);
  if (plain) return numbered(raw, 2, (n) => ` (${n})`);
  return numbered(raw, 2, (n) => ` ${n}`);

  function numbered(stem, first, ending) {
    let suffix = first;
    while (used.has(fit(stem, ending(suffix)))) suffix += 1;
    return fit(stem, ending(suffix));
  }
}

/**
 * Whether uniqueLibraryName could have given `name` for `base`, with the same
 * options: "Alpha 2" for "Alpha", "Pelog 12 (2)" for "Pelog 12", "Pelog (3)"
 * for "Pelog (2)", "Default 6" for "Default 5" (never "Default 4"), each
 * shortened to maxLength as it does. Lets an import recognise its own copies.
 * `taken`, the library's names (a Set or an array): a number continues ("Default 6") only when
 * the bare stem ("Default") is taken or reserved, as in uniqueLibraryName.
 */
export function isNumberedCopyName(name, base, { maxLength = Infinity, fallback = "Untitled", reserved = [], taken } = {}) {
  const fit = (stem, ending = "") =>
    `${stem.slice(0, Math.max(0, maxLength - ending.length)).trimEnd()}${ending}`;
  const ending = String(name ?? "").match(/(?: \((\d+)\)| (\d+))$/);
  if (!ending) return false;
  const inBrackets = ending[1] !== undefined;
  const number = Number(ending[1] ?? ending[2]);
  const raw = fit(String(base ?? "").trim() || fallback);
  const bracketed = raw.match(/^(.*?)\s+\((\d+)\)$/);
  const plain = raw.match(/^(.*?)\s+(\d+)$/);
  // The stems uniqueLibraryName numbers from, for this kind of ending.
  const stems = [];
  if (bracketed) {
    if (inBrackets && number > Number(bracketed[2])) stems.push(bracketed[1]);
  } else if (plain) {
    if (inBrackets && number >= 2) stems.push(raw);
    const stemUsed = !taken || (taken instanceof Set ? taken.has(plain[1]) : taken.includes(plain[1])) ||
      isReservedName(plain[1], reserved);
    if (!inBrackets && number > Number(plain[2]) && stemUsed) stems.push(plain[1]);
  } else if (!inBrackets && number >= 2) {
    stems.push(raw);
  }
  return stems.some((stem) => fit(stem, ending[0]) === name);
}

/**
 * Adds imported records to a library, renaming duplicates (also among the
 * imported records themselves). Never overwrites.
 */
export function addToLibrary(existing, imported, nameOptions = {}) {
  const taken = new Set(existing.map((record) => record.name));
  const added = [];
  const renamed = [];
  for (const record of imported) {
    const name = uniqueLibraryName(record.name, taken, nameOptions);
    if (name !== record.name) renamed.push({ from: record.name, to: name });
    taken.add(name);
    added.push(name === record.name ? record : { ...record, name });
  }
  return { library: [...existing, ...added], added, renamed };
}

const count = (n, label) => `${n} ${label}${n === 1 ? "" : "s"}`;

/**
 * The message shown after an import. `isError` is true only when nothing
 * was imported.
 */
export function importReport({ label, added = 0, renamed = [], skipped = [] }) {
  const parts = [added ? `Imported ${count(added, label)}.` : `No ${label}s imported.`];
  if (renamed.length)
    parts.push(`Renamed ${renamed.length}: ${renamed.map(({ from, to }) => `${from} → ${to}`).join(", ")}.`);
  if (skipped.length)
    parts.push(`Skipped ${skipped.length}: ${skipped.map(({ source, reason }) => `${source}: ${reason}`).join(" ")}`);
  return { text: parts.join(" "), isError: added === 0 };
}

/**
 * An export file for one record or several. Records arrive already
 * serialized by their area. `indent` is off for large compact formats.
 */
export function libraryExportFile(kind, records, name, { indent = 2 } = {}) {
  const list = Array.isArray(records) ? records : [records];
  if (!list.length) return null;
  const value = Array.isArray(records) ? list : list[0];
  return {
    json: JSON.stringify(value, null, indent || undefined),
    filename: `${exportFilename(name, kind.label)}.json`,
  };
}

/**
 * Asks where to save a JSON file. Returns { write(json), download }, or null
 * when the user cancels. Where the browser has no save picker (Firefox,
 * Safari, Brave) the file is downloaded (download: true), and a cancel in the
 * browser's own download dialog cannot be seen.
 */
export async function pickJsonSaveTarget(filename) {
  const picker = typeof window !== "undefined" ? window.showSaveFilePicker : undefined;
  const download = { write: (json) => downloadJson({ json, filename }), download: true };
  if (typeof picker !== "function") return download;
  let handle;
  try {
    handle = await picker.call(window, {
      suggestedName: filename,
      types: [{ description: "JSON file", accept: { "application/json": [".json"] } }],
    });
  } catch (error) {
    if (error?.name === "AbortError") return null;
    // Blocked (no user gesture, cross-origin frame): fall back to a download.
    return download;
  }
  return {
    write: async (json) => {
      const writable = await handle.createWritable();
      await writable.write(json);
      await writable.close();
    },
  };
}

export function downloadJson({ json, filename }) {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * The whole import for one area: read the files, parse them, add the records
 * to the library and build the report. `parseFile` defaults to JSON records;
 * tunings pass their own to read Scala files too.
 */
export async function importLibraryFiles(files, existing, {
  kind, normalize, accepts, parseFile, reserved, maxLength, fallback, itemLabel = kind.label,
}) {
  const { texts, skipped } = await readImportFiles(files);
  const imported = [];
  for (const { name, text } of texts) {
    const result = parseFile
      ? await parseFile(text, name)
      : parseLibraryRecords(text, name, { kind, normalize, accepts, itemLabel });
    imported.push(...result.records);
    skipped.push(...result.skipped);
  }
  const { library, added, renamed } = addToLibrary(existing, imported, { reserved, maxLength, fallback });
  return { library, added, renamed, skipped, report: importReport({ label: itemLabel, added: added.length, renamed, skipped }) };
}
