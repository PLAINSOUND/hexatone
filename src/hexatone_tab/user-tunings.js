/**
 * src/hexatone/user-tunings.js
 *
 * LocalStorage-backed user tuning library helpers.
 *
 * This module owns persistence for the user-editable tuning library: loading,
 * saving, overwrite/upsert, deletion, clear-all, duplicate-name handling, and
 * parsing imported tuning JSON into normalized tuning records.
 */
import { isPresetTuningName } from "./preset-tunings/index.js";
import { normalizeTuningRecord, tuningFileRecord } from "./tuning-record.js";
import { TUNING_FILE } from "../shared/persistence/file-types.js";
import { parseLibraryRecords, uniqueLibraryName } from "../shared/persistence/library-io.js";
import { fileToPreset } from "../shared/tuning/parse-scale.js";
import { announceLibraryChange } from "../shared/persistence/library-changes.js";

export const USER_TUNINGS_STORAGE_KEY = "hexatone_custom_presets";

export function loadUserTunings() {
  try {
    const raw = localStorage.getItem(USER_TUNINGS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.map((record) => normalizeTuningRecord(record)).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

// Tuning bindings step through the library during performance. Keep the
// normalized records while the stored text is unchanged; comparing the text
// also catches writes that bypass saveUserTunings. Read-only: copy a record
// before it becomes live settings.
let tuningCache = { raw: undefined, records: [] };
export function cachedUserTunings() {
  let raw;
  try { raw = localStorage.getItem(USER_TUNINGS_STORAGE_KEY); } catch { return []; }
  if (raw !== tuningCache.raw) tuningCache = { raw, records: loadUserTunings() };
  return tuningCache.records;
}

// Panels that keep a copy of the library reload it when another panel saves,
// for example when the MIDI tab saves a filter into a user tuning.
const libraryChanges = new EventTarget();
export function subscribeUserTunings(callback) {
  libraryChanges.addEventListener("change", callback);
  return () => libraryChanges.removeEventListener("change", callback);
}

export function saveUserTunings(records) {
  const normalized = Array.isArray(records)
    ? records.map((record) => normalizeTuningRecord(record)).filter(Boolean)
    : [];
  localStorage.setItem(USER_TUNINGS_STORAGE_KEY, JSON.stringify(normalized));
  announceLibraryChange(libraryChanges);
  return normalized;
}

export function upsertUserTuning(record, existing = loadUserTunings()) {
  const normalized = normalizeTuningRecord(record);
  if (!normalized) return existing;
  const next = existing.some((entry) => entry.name === normalized.name)
    ? existing.map((entry) => (entry.name === normalized.name ? normalized : entry))
    : [...existing, normalized];
  return saveUserTunings(next);
}

export function deleteUserTuning(name, existing = loadUserTunings()) {
  const trimmed = String(name ?? "").trim();
  const next = existing.filter((entry) => entry.name !== trimmed);
  return saveUserTunings(next);
}

export function clearUserTunings() {
  localStorage.setItem(USER_TUNINGS_STORAGE_KEY, JSON.stringify([]));
  announceLibraryChange(libraryChanges);
  return [];
}

export function uniqueTuningName(baseName, existing = loadUserTunings()) {
  return uniqueLibraryName(baseName, existing.map((entry) => entry.name), {
    reserved: isPresetTuningName,
    fallback: "User Tuning",
  });
}

const normalizeImportedTuning = (record) => normalizeTuningRecord(record);

/**
 * Reads one imported tuning file: .json (one tuning or an array, typed or
 * untyped) or a Scala .scl/.ascl file. Returns `{ records, skipped }`.
 */
export function parseTuningFile(text, fileName) {
  if (/\.json$/i.test(fileName))
    return parseLibraryRecords(text, fileName, { kind: TUNING_FILE, normalize: normalizeImportedTuning });
  let record = null;
  try { record = normalizeTuningRecord(fileToPreset(fileName, text)); } catch { record = null; }
  return record
    ? { records: [record], skipped: [] }
    : { records: [], skipped: [{ source: fileName, reason: "not a valid Scala file." }] };
}

// The shared import rules for the tuning library (see library-io.js).
export const TUNING_LIBRARY = Object.freeze({
  kind: TUNING_FILE,
  normalize: normalizeImportedTuning,
  parseFile: parseTuningFile,
  reserved: isPresetTuningName,
  fallback: "User Tuning",
  toFile: (record) => tuningFileRecord(record),
});
