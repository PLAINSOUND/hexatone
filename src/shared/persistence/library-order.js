/**
 * Order of the user libraries (tunings, sequences, sounds, keybinding sets).
 *
 * The stored array order is the user's own order. Each library shows it
 * either A–Z (the default) or in that custom order; switching back to A–Z
 * keeps the custom order for later. Menus, Next/Previous bindings and exports
 * all use `orderedLibrary`, so they agree.
 */

import { orderPresetsByName } from "./preset-name-order.js";
import { isReservedName, uniqueLibraryName } from "./library-io.js";

export const LIBRARY_ORDER_KEY = "hexatone_library_order";
export const LIBRARY_ORDER_IDS = Object.freeze(["tunings", "sequences", "sounds", "bindings"]);

const changes = new EventTarget();

function readModes() {
  try {
    const value = JSON.parse(localStorage.getItem(LIBRARY_ORDER_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** "az" or "custom". */
export function loadLibraryOrder(id) {
  return readModes()[id] === "custom" ? "custom" : "az";
}

/** Returns whether the setting was stored. */
export function saveLibraryOrder(id, mode) {
  const value = mode === "custom" ? "custom" : "az";
  let stored = false;
  try {
    localStorage.setItem(LIBRARY_ORDER_KEY, JSON.stringify({ ...readModes(), [id]: value }));
    stored = readModes()[id] === value;
  } catch { /* storage full or blocked */ }
  changes.dispatchEvent(new Event("change"));
  return stored;
}

export function subscribeLibraryOrder(callback) {
  changes.addEventListener("change", callback);
  return () => changes.removeEventListener("change", callback);
}

export function orderLibrary(records = [], mode = "az") {
  return mode === "custom" ? [...records] : orderPresetsByName(records);
}

/** The records as the library's menu shows them. */
export function orderedLibrary(id, records = []) {
  return orderLibrary(records, loadLibraryOrder(id));
}

/**
 * Moves the named record one place up (-1) or down (+1) in the stored order.
 * Returns the same array when it cannot move.
 */
export function moveLibraryRecord(records, name, direction) {
  const index = records.findIndex((record) => record.name === name);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= records.length) return records;
  const next = [...records];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/**
 * Saves `record` in the place of `previousName` (a rename or overwrite keeps
 * the position), removing any other entry with the record's name. Without a
 * previous entry the record goes in place of a same-named entry, or at the end.
 */
export function replaceInLibrary(records, previousName, record) {
  const at = records.findIndex((entry) => entry.name === (previousName || record.name));
  const fallback = records.findIndex((entry) => entry.name === record.name);
  const index = at >= 0 ? at : fallback;
  if (index < 0) return [...records, record];
  return records.flatMap((entry, i) => {
    if (i === index) return [record];
    return entry.name === record.name || (previousName && entry.name === previousName) ? [] : [entry];
  });
}

/**
 * Saves the current item to a library and returns { library, record, renamed }.
 * attachedName is the user entry the item was loaded from ("" for a built-in
 * or a new item); the save replaces it in place, so a rename keeps its spot.
 * Another entry with the new name is replaced ("overwrite", the tabs' Save
 * after their confirmation) or kept, with the item saved as "Name 2"
 * ("rename", used by Export Workspace, which never overwrites).
 * A new name that a built-in uses (nameOptions.reserved) is always numbered,
 * as import does; an entry that already has such a name keeps it.
 */
export function saveLibraryRecord(records, record, { attachedName = "", conflict = "overwrite", nameOptions = {} } = {}) {
  const reserved = record.name !== attachedName && isReservedName(record.name, nameOptions.reserved);
  const taken = records.some((entry) => entry.name === record.name && entry.name !== attachedName);
  if (!reserved && (!taken || conflict === "overwrite"))
    return { library: replaceInLibrary(records, attachedName, record), record, renamed: null };
  const name = uniqueLibraryName(record.name,
    records.map((entry) => entry.name).filter((entry) => entry !== attachedName), nameOptions);
  const saved = { ...record, name };
  return { library: replaceInLibrary(records, attachedName, saved), record: saved, renamed: { from: record.name, to: name } };
}
