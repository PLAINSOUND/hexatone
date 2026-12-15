import { adjacentRecord } from "../input/workspace-bindings.js";
import { deriveSnapshotFilterDegrees, deriveSnapshotFilterEntries } from "../../sequencer_tab/snapshot-filter-library.js";
import { formatDegreeFilter, parseDegreeFilter } from "./degree-filter.js";
import { DEGREE_FILTER_SELECTED_KEY } from "./active-degree-filter.js";
import { tuningFilterEntries, legacyFilterEntries } from "./tuning-filters.js";

const selectionChanges = new EventTarget();
export function rememberFilterSelection(key, name) {
  if (localStorage.getItem(key) === name) return;
  localStorage.setItem(key, name);
  selectionChanges.dispatchEvent(new Event(key));
}
export function observeFilterSelection(key, callback) {
  selectionChanges.addEventListener(key, callback);
  return () => selectionChanges.removeEventListener(key, callback);
}

function snapshotFilterRuntime(settings, tuning) {
  return { ...(tuning ?? settings), referenceDegree: settings.reference_degree, fundamental: settings.fundamental };
}

/**
 * The auto-generated filter of one snapshot, in the same shape as
 * resolveFilterBinding returns. Undefined when the snapshot has no notes that
 * map to scale degrees, so the current filter stays.
 */
export function resolveSnapshotFilter(snapshotIndex, settings, snapshots, tuning, { includeZero = false } = {}) {
  const snapshot = Array.isArray(snapshots) ? snapshots[snapshotIndex] : null;
  if (!snapshot) return;
  const degrees = deriveSnapshotFilterDegrees(snapshot.notes ?? [], snapshotFilterRuntime(settings, tuning),
    { includeZero });
  if (!degrees.length) return;
  return {
    selectionKey: DEGREE_FILTER_SELECTED_KEY,
    name: `Snapshot ${snapshotIndex + 1}`,
    updates: { degree_filter_mode: "filter", degree_filter: formatDegreeFilter(degrees) },
  };
}

/**
 * A filter keybinding: select a filter by id, step to the next or previous
 * one, or set typed degrees ("custom"). Options follow the Scale Degree
 * Filters menu: All Degrees, the tuning's filters, snapshots, older filters.
 */
export function resolveFilterBinding(action, value, settings, snapshots, tuning, { includeZero = false } = {}) {
  const options = [{ id: "all", mode: "all", filter: "" }];
  const snapshotOptions = [];
  if (settings.degree_filter_snapshots) {
    const runtime = snapshotFilterRuntime(settings, tuning);
    for (const entry of deriveSnapshotFilterEntries(snapshots, runtime, "Snapshot", { includeZero }))
      snapshotOptions.push({ ...entry, mode: "filter", filter: formatDegreeFilter(entry.degrees) });
  }
  const tuningFilters = tuningFilterEntries(settings?.degree_filters);
  const legacyFilters = legacyFilterEntries();
  const active = settings.degree_filter ?? "";
  const customFilter = settings.degree_filter_mode === "filter" &&
    ![...tuningFilters, ...snapshotOptions, ...legacyFilters].some(entry => entry.filter === active);
  if (customFilter) options.push({ id: "__custom__", mode: "filter", filter: active });
  for (const entry of tuningFilters) options.push({ ...entry, name: entry.id, mode: "filter" });
  options.push(...snapshotOptions);
  for (const entry of legacyFilters) options.push({ ...entry, name: entry.id, mode: "filter" });
  let entry;
  if (action === "custom") {
    const degrees = parseDegreeFilter(value);
    if (degrees) entry = { id: "__custom__", mode: "filter", filter: formatDegreeFilter(degrees) };
  } else if (action === "select") entry = options.find(option => option.id === value);
  else if (action === "next" || action === "previous") {
    const name = localStorage.getItem(DEGREE_FILTER_SELECTED_KEY);
    let index = options.findIndex(option => (option.name ?? option.id) === name);
    if (index < 0) index = options.findIndex(option => option.mode === (settings.degree_filter_mode ?? "all") &&
      (option.mode !== "filter" || option.filter === active));
    entry = adjacentRecord(options, index, action);
  }
  if (entry) return { selectionKey: DEGREE_FILTER_SELECTED_KEY, name: entry.name ?? entry.id,
    updates: { degree_filter_mode: entry.mode, degree_filter: entry.filter } };
}
