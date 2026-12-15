/**
 * The one active scale degree filter.
 *
 * A tuning's filters (`degree_filters`) are chosen from in the Hexatone tab's
 * Scale Degree Filters. The choice is global: `degree_filter_mode` ("all" or
 * "filter") and `degree_filter` (degree text). Each controller decides whether
 * it applies the choice (Lumatone LED colours, Continuum raster).
 *
 * Before this, the Lumatone and the Continuum each kept their own choice.
 * `migrateDegreeFilterSettings` moves those keys once, before settings load.
 */

export const DEGREE_FILTER_SELECTED_KEY = "hexatone_degree_filter_selected";
export const DEGREE_FILTER_ALL = "all";
export const DEGREE_FILTER_CUSTOM = "__custom__";

/** Per-controller switch for applying the active filter. */
export const DEGREE_FILTER_APPLY_KEY = {
  lumatone: "lumatone_apply_degree_filter",
  hakenaudio: "hakenaudio_apply_raster_filter",
};

/** Per-controller "Include Degree 0" for snapshot-generated filters. */
export const DEGREE_FILTER_INCLUDE_ZERO_KEY = {
  lumatone: "lumatone_degree_filter_include_zero",
  hakenaudio: "hakenaudio_raster_filter_include_zero",
};

export function includeZeroFor(settings, controllerId) {
  const key = DEGREE_FILTER_INCLUDE_ZERO_KEY[controllerId];
  return key ? !!settings?.[key] : false;
}

/** The active filter as `controllerId` applies it: `{ mode, filter }`. */
export function controllerDegreeFilter(settings, controllerId) {
  const applyKey = DEGREE_FILTER_APPLY_KEY[controllerId];
  if (applyKey && settings?.[applyKey] === false) return { mode: DEGREE_FILTER_ALL, filter: "" };
  const mode = settings?.degree_filter_mode === "filter" ? "filter" : DEGREE_FILTER_ALL;
  return { mode, filter: mode === "filter" ? settings?.degree_filter ?? "" : "" };
}

// ── Migration of the per-controller choices ──────────────────────────────────

const MIGRATED_KEY = "hexatone_degree_filter_migrated";
const OLD_LUMATONE_SELECTED = "hexatone_lumatone_color_filter_selected";
const OLD_CONTINUUM_SELECTED = "hexatone_continuum_raster_filter_selected";
const OLD_HAKEN_KEYS = ["hakenaudio_raster_filter_mode", "hakenaudio_raster_filter", "hakenaudio_raster_filter_snapshots"];
const OLD_LUMATONE_KEYS = [
  "lumatone_degree_filter_mode", "lumatone_degree_filter",
  "lumatone_degree_filter_snapshots", "lumatone_degree_filter_send_with_snapshot",
];

// Continuum preferences were stored per mode, or once per controller before modes.
const hakenStorageKeys = (key) => [
  `hakenaudio__layout2d__${key}`, `hakenaudio__bypass__${key}`, `hakenaudio_${key}`,
];
const readHaken = (storage, key) =>
  hakenStorageKeys(key).map((name) => storage.getItem(name)).find((value) => value !== null) ?? null;

export function migrateDegreeFilterSettings(storage = globalThis.localStorage) {
  if (!storage || storage.getItem(MIGRATED_KEY)) return;
  const lumatoneMode = storage.getItem("lumatone_degree_filter_mode");
  const lumatoneFilter = storage.getItem("lumatone_degree_filter") ?? "";
  const hakenMode = readHaken(storage, "hakenaudio_raster_filter_mode");
  const hakenFilter = readHaken(storage, "hakenaudio_raster_filter") ?? "";

  let active = null;
  if (lumatoneMode === "filter" && lumatoneFilter)
    active = { filter: lumatoneFilter, selected: storage.getItem(OLD_LUMATONE_SELECTED) };
  else if (hakenMode === "filter" && hakenFilter)
    active = { filter: hakenFilter, selected: storage.getItem(OLD_CONTINUUM_SELECTED) };
  if (active && storage.getItem("degree_filter_mode") === null) {
    storage.setItem("degree_filter_mode", "filter");
    storage.setItem("degree_filter", active.filter);
    if (active.selected) storage.setItem(DEGREE_FILTER_SELECTED_KEY, active.selected);
  }
  if (lumatoneMode === "dark") storage.setItem("lumatone_degree_filter_dark", "true");

  const snapshotsOn = storage.getItem("lumatone_degree_filter_snapshots") === "true" ||
    hakenStorageKeys("hakenaudio_raster_filter_snapshots").some((name) => storage.getItem(name) === "true");
  if (snapshotsOn && storage.getItem("degree_filter_snapshots") === null)
    storage.setItem("degree_filter_snapshots", "true");
  if (storage.getItem("lumatone_degree_filter_send_with_snapshot") === "true" &&
    storage.getItem("degree_filter_send_with_snapshot") === null)
    storage.setItem("degree_filter_send_with_snapshot", "true");

  for (const key of OLD_LUMATONE_KEYS) storage.removeItem(key);
  for (const key of OLD_HAKEN_KEYS) for (const name of hakenStorageKeys(key)) storage.removeItem(name);
  storage.removeItem(OLD_LUMATONE_SELECTED);
  storage.removeItem(OLD_CONTINUUM_SELECTED);
  storage.setItem(MIGRATED_KEY, "1");
}
