/**
 * The filter library shared by the Lumatone Colour Filters and Continuum Raster
 * Filters panels: the current tuning's filters, then the controller's older
 * global filters. Each panel applies a chosen filter in its own way.
 */
import { useMemo, useState } from "preact/hooks";
import { degreesBeyondScale, formatDegreeFilter, parseDegreeFilter } from "../controllers/degree-filter.js";
import { legacyFilterEntries, tuningFilterEntries, writeLegacyFilters } from "../controllers/tuning-filters.js";

/** "User Filter N" with the lowest number no filter of this tuning uses yet. */
export function nextUserFilterName(filters) {
  const names = new Set(filters.map((entry) => entry.name));
  let number = 1;
  while (names.has(`User Filter ${number}`)) number += 1;
  return `User Filter ${number}`;
}

export function useTuningFilters({ controller, tuningFilters, onSaveTuningFilters }) {
  const filters = useMemo(() => tuningFilterEntries(tuningFilters), [tuningFilters]);
  const [legacy, setLegacy] = useState(() => legacyFilterEntries(controller));

  const commit = (next) => onSaveTuningFilters?.(
    next.map(({ name, filter }) => ({ name, degrees: parseDegreeFilter(filter) ?? [] })),
  );
  const writeLegacy = (next) => {
    writeLegacyFilters(controller, next);
    setLegacy(legacyFilterEntries(controller));
  };
  // Saving an older filter's name into the tuning moves that filter here.
  const retireLegacy = (name) => {
    if (legacy.some((entry) => entry.name === name)) writeLegacy(legacy.filter((entry) => entry.name !== name));
  };

  const find = (id) => filters.find((entry) => entry.id === id) ?? legacy.find((entry) => entry.id === id) ?? null;

  /** True when a tuning filter other than `exceptId` already has this name. */
  const nameTaken = (name, exceptId = null) => filters.some((entry) => entry.name === name && entry.id !== exceptId);

  /** Appends a filter and returns its id. */
  const add = (name, filter) => {
    commit([...filters, { id: name, name, filter }]);
    retireLegacy(name);
    return name;
  };

  /** Renames and rewrites a tuning filter in place; returns its new id. */
  const update = (id, name, filter) => {
    commit(filters.map((entry) => (entry.id === id ? { id: name, name, filter } : entry)));
    retireLegacy(name);
    return name;
  };

  const move = (id, direction) => {
    const index = filters.findIndex((entry) => entry.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= filters.length) return;
    const next = [...filters];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    commit(next);
  };

  const remove = (id) => {
    if (legacy.some((entry) => entry.id === id)) writeLegacy(legacy.filter((entry) => entry.id !== id));
    else commit(filters.filter((entry) => entry.id !== id));
  };

  const clearAll = () => commit([]);

  /** The tuning's filters that name degrees a scale of `size` degrees lacks. */
  const beyondScale = (size) => filters.filter((entry) =>
    degreesBeyondScale(parseDegreeFilter(entry.filter) ?? [], size).length > 0);

  /**
   * Drops degrees from `size` up; a filter left empty is deleted. Returns the
   * trimmed entries by id (null for a deleted one).
   */
  const trim = (size) => {
    const result = new Map();
    const next = [];
    for (const entry of filters) {
      const kept = (parseDegreeFilter(entry.filter) ?? []).filter((degree) => degree < size);
      const trimmed = kept.length ? { ...entry, filter: formatDegreeFilter(kept) } : null;
      result.set(entry.id, trimmed);
      if (trimmed) next.push(trimmed);
    }
    commit(next);
    return result;
  };

  return { filters, legacy, find, nameTaken, add, update, move, remove, clearAll, beyondScale, trim };
}
