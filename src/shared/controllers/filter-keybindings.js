import { adjacentRecord } from "../input/workspace-bindings.js";
import { deriveSnapshotFilterEntries } from "../../sequencer_tab/snapshot-filter-library.js";
import { formatDegreeFilter, parseDegreeFilter } from "./degree-filter.js";
import { CONTINUUM_RASTER_FILTER_SELECTED_KEY, readContinuumRasterFilterLibrary } from "./continuum-raster-filters.js";
import { LUMATONE_COLOR_FILTER_SELECTED_KEY, readLumatoneColorFilterLibrary } from "./lumatone-color-filters.js";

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

export function resolveFilterBinding(controller, action, value, settings, snapshots, tuning) {
  const lumatone = controller === "lumatone";
  if (!lumatone && controller !== "hakenaudio") return;
  const prefix = lumatone ? "lumatone_degree_filter" : "hakenaudio_raster_filter";
  const selectionKey = lumatone ? LUMATONE_COLOR_FILTER_SELECTED_KEY : CONTINUUM_RASTER_FILTER_SELECTED_KEY;
  const options = [{ id: "all", mode: "all", filter: "" }];
  if (lumatone) options.push({ id: "dark", mode: "dark", filter: "" });
  if (settings[prefix + "_snapshots"]) {
    const runtime = { ...(tuning ?? settings), referenceDegree: settings.reference_degree, fundamental: settings.fundamental };
    for (const entry of deriveSnapshotFilterEntries(snapshots, runtime))
      options.push({ ...entry, mode: "filter", filter: formatDegreeFilter(entry.degrees) });
  }
  const library = lumatone ? readLumatoneColorFilterLibrary() : readContinuumRasterFilterLibrary();
  const customFilter = settings[prefix + "_mode"] === "filter" &&
    !options.some(entry => entry.mode === "filter" && entry.filter === settings[prefix]) &&
    !library.some(entry => entry.filter === settings[prefix]);
  if (customFilter) options.push({ id: "__custom__", mode: "filter", filter: settings[prefix] });
  for (const entry of library) options.push({ ...entry, id: entry.name, mode: "filter" });
  let entry;
  if (action === "custom") {
    const degrees = parseDegreeFilter(value);
    if (degrees) entry = { id: "__custom__", mode: "filter", filter: formatDegreeFilter(degrees) };
  } else if (action === "select") entry = options.find(option => option.id === value);
  else if (action === "next" || action === "previous") {
    const name = localStorage.getItem(selectionKey);
    let index = options.findIndex(option => (option.name ?? option.id) === name);
    if (index < 0) index = options.findIndex(option => option.mode === (settings[prefix + "_mode"] ?? "all") &&
      (option.mode !== "filter" || option.filter === settings[prefix]));
    entry = adjacentRecord(options, index, action);
  }
  if (entry) return { selectionKey, name: entry.name ?? entry.id,
    updates: { [prefix + "_mode"]: entry.mode, [prefix]: entry.filter } };
}
