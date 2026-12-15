/**
 * Degree filters that belong to a tuning.
 *
 * A filter is a list of scale degrees, so it only means something in the
 * tuning it was made for. Each tuning carries one list in its `degree_filters`
 * field. The Hexatone tab's Scale Degree Filters edit it and choose the one
 * active filter (active-degree-filter.js); controllers apply that choice.
 *
 * Before filters moved into tunings, each controller had one global library in
 * localStorage. Those entries stay visible as "older filters" until the user
 * saves each into a tuning or deletes it.
 */
import { formatDegreeFilter, normalizeDegrees, parseDegreeFilter } from "./degree-filter.js";
import { readLumatoneColorFilterLibrary, writeLumatoneColorFilterLibrary } from "./lumatone-color-filters.js";
import { readContinuumRasterFilterLibrary, writeContinuumRasterFilterLibrary } from "./continuum-raster-filters.js";

export const LEGACY_FILTER_PREFIX = "legacy:";

/** Stored form, as in a tuning record: `[{ name, degrees }]`, unique names, order kept. */
export function normalizeTuningFilters(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const normalized = [];
  for (const entry of list) {
    const name = String(entry?.name ?? "").trim();
    if (!name || seen.has(name)) continue;
    const degrees = Array.isArray(entry?.degrees)
      ? normalizeDegrees(entry.degrees)
      : normalizeDegrees(parseDegreeFilter(entry?.filter ?? "") ?? []);
    seen.add(name);
    normalized.push({ name, degrees });
  }
  return normalized;
}

/** Menu form: the option id is the filter name; `filter` is the degree list as text. */
export function tuningFilterEntries(list) {
  return normalizeTuningFilters(list).map(({ name, degrees }) => ({
    id: name, name, filter: formatDegreeFilter(degrees),
  }));
}

const LEGACY_STORES = [
  { read: readLumatoneColorFilterLibrary, write: writeLumatoneColorFilterLibrary },
  { read: readContinuumRasterFilterLibrary, write: writeContinuumRasterFilterLibrary },
];

/**
 * The older global filters of both controllers, once per name (Lumatone's
 * first), with ids that cannot clash with a tuning's filter names.
 */
export function legacyFilterEntries() {
  const seen = new Set();
  const entries = [];
  for (const store of LEGACY_STORES) for (const entry of store.read()) {
    if (seen.has(entry.name)) continue;
    seen.add(entry.name);
    entries.push({ id: LEGACY_FILTER_PREFIX + entry.name, name: entry.name, filter: entry.filter, legacy: true });
  }
  return entries;
}

/** Removes an older filter by name from both controllers' stores. */
export function removeLegacyFilter(name) {
  for (const store of LEGACY_STORES) {
    const entries = store.read();
    if (entries.some((entry) => entry.name === name)) store.write(entries.filter((entry) => entry.name !== name));
  }
}
