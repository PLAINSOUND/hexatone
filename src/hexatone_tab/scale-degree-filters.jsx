/**
 * Scale Degree Filters, above the scale table: the tuning's filters, the one
 * active filter, and the editor. Controllers apply the active filter in their
 * own way (MIDI tab: Lumatone colours, Continuum raster).
 */
import { useEffect, useState } from "preact/hooks";
import { useTuningFilters } from "../shared/workspace/use-tuning-filters.js";
import { useActiveDegreeFilter } from "../shared/workspace/use-active-degree-filter.js";
import { DEGREE_FILTER_CUSTOM } from "../shared/controllers/active-degree-filter.js";
import { FilterEditor, useFilterEditor } from "../shared/ui/filter-editor.jsx";
import { DegreeFilterMenu, SnapshotFilterOptions } from "../shared/ui/degree-filter-menu.jsx";

const INVALID = "Scale-degree filter must use non-negative integers separated by commas.";

export default function ScaleDegreeFilters({
  settings, snapshots, tuningRuntime, includeZero, onSaveTuningFilters, onDegreeFilterChange,
}) {
  const library = useTuningFilters({ tuningFilters: settings.degree_filters, onSaveTuningFilters });
  const active = useActiveDegreeFilter({
    settings, snapshots, tuningRuntime, includeZero, library, onDegreeFilterChange,
  });
  const [draftFilter, setDraftFilter] = useState(active.activeFilter);
  const [filterError, setFilterError] = useState("");
  useEffect(() => setDraftFilter(active.activeFilter), [active.activeFilter]);

  const apply = (raw, selection) => {
    const filter = active.applyFilter(raw, selection);
    if (filter == null) {
      setFilterError(INVALID);
      return false;
    }
    setFilterError("");
    setDraftFilter(filter);
    return true;
  };
  const selectAll = () => {
    setFilterError("");
    setDraftFilter("");
    active.selectAll();
  };
  const editor = useFilterEditor({
    library,
    selectedId: active.selection,
    draftFilter,
    normalize: active.normalize,
    apply,
    selectAll,
    activeFilter: active.activeFilter,
    scaleSize: active.degreesPerEquave,
  });

  const handleSelect = (value) => {
    const filter = active.select(value);
    if (filter == null) return;
    setFilterError("");
    setDraftFilter(filter);
  };
  const saved = active.selectedSavedFilter;
  const index = active.selectedSavedIndex;

  return (
    <div class="scale-degree-filters">
      <hr class="dsf-envelope-divider" />
      <p class="settings-form__helper-text scale-degree-filters__heading"><em>Scale Degree Filters</em></p>
      <label>
        Active Filter
        <span class="sidebar-input lumatone-filter-selector">
          {saved && (
            <button type="button" class="preset-refresh-btn" title="Reload saved filter" aria-label="Reload saved filter"
              onClick={() => { editor.resetName(); apply(saved.filter, saved.id); }}>
              <span class="preset-refresh-glyph">⟳</span>
            </button>
          )}
          <DegreeFilterMenu active={active} library={library} onSelect={handleSelect}
            ariaLabel="Scale Degree Filters" bindingMenu="degree" />
          {index >= 0 && (
            <span class="lumatone-filter-move-group">
              <button type="button" class="preset-refresh-btn lumatone-filter-move-btn" title="Move filter up"
                aria-label="Move filter up" disabled={index <= 0} onClick={() => library.move(active.selection, -1)}>
                ↑
              </button>
              <button type="button" class="preset-refresh-btn lumatone-filter-move-btn" title="Move filter down"
                aria-label="Move filter down" disabled={index >= library.filters.length - 1}
                onClick={() => library.move(active.selection, 1)}>
                ↓
              </button>
            </span>
          )}
        </span>
      </label>
      <SnapshotFilterOptions settings={settings} active={active} />
      <FilterEditor
        editor={editor}
        library={library}
        draftFilter={draftFilter}
        onDraftInput={(value) => {
          setDraftFilter(value);
          setFilterError("");
        }}
        onDraftEnter={(value) => apply(value, editor.editingSaved ? active.selection : DEGREE_FILTER_CUSTOM)}
        filterError={filterError}
        labelClass="settings-form__inline-label settings-form__label-nowrap"
        ariaPrefix="Scale degree"
      />
      <hr class="dsf-envelope-divider" />
    </div>
  );
}
