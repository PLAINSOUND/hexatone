/**
 * The menu state of the one active Scale Degree Filter, shared by the Hexatone
 * tab's Scale Degree Filters and the controller panels that mirror it.
 *
 * Changes go through `onDegreeFilterChange(updates, options)`, which stores the
 * global keys and tells the keyboard (see app.jsx).
 */
import { useEffect, useMemo } from "preact/hooks";
import { useFilterSelection } from "./use-filter-selection.js";
import { formatDegreeFilter, parseDegreeFilter } from "../controllers/degree-filter.js";
import {
  DEGREE_FILTER_ALL, DEGREE_FILTER_CUSTOM, DEGREE_FILTER_SELECTED_KEY,
} from "../controllers/active-degree-filter.js";
import { deriveSnapshotFilterEntries } from "../../sequencer_tab/snapshot-filter-library.js";

export function useActiveDegreeFilter({
  settings, snapshots, tuningRuntime, includeZero = false, library, onDegreeFilterChange,
}) {
  const [selection, setSelection] = useFilterSelection(DEGREE_FILTER_SELECTED_KEY, DEGREE_FILTER_ALL);
  const libraryFilters = useMemo(() => [...library.filters, ...library.legacy], [library.filters, library.legacy]);
  const filterActive = settings.degree_filter_mode === "filter";
  const activeFilter = filterActive ? settings.degree_filter ?? "" : "";
  const showSnapshotFilters = !!settings.degree_filter_snapshots;

  const filterRuntime = useMemo(
    () => ({
      ...(tuningRuntime ?? { scale: settings.scale, equivInterval: settings.equivInterval }),
      referenceDegree: settings.reference_degree,
      fundamental: settings.fundamental,
    }),
    [settings.equivInterval, settings.fundamental, settings.reference_degree, settings.scale, tuningRuntime],
  );
  // Typed degrees fold into one equave: the equave itself becomes 0.
  const degreesPerEquave = filterRuntime.scale?.length || undefined;
  const snapshotFilters = useMemo(
    () => !showSnapshotFilters ? [] : deriveSnapshotFilterEntries(snapshots, filterRuntime, "Snapshot", { includeZero })
      .map((entry) => ({ ...entry, filter: formatDegreeFilter(entry.degrees) })),
    [filterRuntime, includeZero, showSnapshotFilters, snapshots],
  );

  const selectedSavedFilter = libraryFilters.find((entry) => entry.id === selection) ?? null;
  const selectedSavedIndex = library.filters.findIndex((entry) => entry.id === selection);
  const selectedGeneratedFilter = snapshotFilters.find((entry) => entry.name === selection) ?? null;
  const matchingGeneratedFilter = snapshotFilters.find((entry) => entry.filter === activeFilter) ?? null;
  const matchingSavedFilter = libraryFilters.find((entry) => entry.filter === activeFilter) ?? null;
  // The chosen filter names the menu entry while its degrees are active, even
  // when a snapshot or another filter has the same degrees.
  const selectedMatch = [selectedGeneratedFilter, selectedSavedFilter]
    .find((entry) => entry?.filter === activeFilter) ?? null;
  const selectedValue = filterActive
    // A selected saved filter stays shown while its degrees are edited.
    ? (selectedSavedFilter?.id ?? selectedMatch?.id ?? matchingGeneratedFilter?.id ??
      matchingSavedFilter?.id ?? DEGREE_FILTER_CUSTOM)
    : DEGREE_FILTER_ALL;

  const normalize = (raw) => {
    const parsed = parseDegreeFilter(raw);
    return parsed ? formatDegreeFilter(parsed, degreesPerEquave) : null;
  };

  /** Makes typed or saved degrees active; returns the stored text, or null when invalid. */
  const applyFilter = (raw, nextSelection = selection, options) => {
    const filter = normalize(raw);
    if (filter == null) return null;
    onDegreeFilterChange?.({ degree_filter_mode: "filter", degree_filter: filter }, options);
    setSelection(nextSelection);
    return filter;
  };

  const selectAll = () => {
    onDegreeFilterChange?.({ degree_filter_mode: DEGREE_FILTER_ALL, degree_filter: "" });
    setSelection(DEGREE_FILTER_ALL);
  };

  /** A menu choice by option value; returns the chosen degrees, or null. */
  const select = (value) => {
    if (value === DEGREE_FILTER_ALL) {
      selectAll();
      return "";
    }
    if (value === DEGREE_FILTER_CUSTOM) return null;
    const generated = snapshotFilters.find((entry) => entry.id === value);
    const entry = generated ?? library.find(value);
    if (!entry) return null;
    return applyFilter(entry.filter, generated ? entry.name : entry.id);
  };

  const setPreference = (key, value) => onDegreeFilterChange?.({ [key]: value });

  // A selected snapshot filter follows its snapshot as the snapshot or the
  // degree-0 choice changes.
  useEffect(() => {
    if (!filterActive || !selectedGeneratedFilter) return;
    if (selectedGeneratedFilter.filter === activeFilter) return;
    onDegreeFilterChange?.({ degree_filter_mode: "filter", degree_filter: selectedGeneratedFilter.filter });
  }, [activeFilter, filterActive, selectedGeneratedFilter?.filter]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    selection, setSelection, selectedValue, selectedSavedFilter, selectedSavedIndex,
    snapshotFilters, showSnapshotFilters, activeFilter, filterActive, degreesPerEquave,
    normalize, applyFilter, selectAll, select, setPreference,
  };
}
