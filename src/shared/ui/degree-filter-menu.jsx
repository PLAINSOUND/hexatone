/**
 * The Scale Degree Filters menu: All Degrees, any extra choices (Lumatone's
 * All Keys Dark), the current custom filter, the tuning's filters, snapshot
 * filters, then older filters.
 */
import { DEGREE_FILTER_ALL, DEGREE_FILTER_CUSTOM } from "../controllers/active-degree-filter.js";

export function DegreeFilterMenu({
  active, library, value = active.selectedValue, onSelect, ariaLabel, bindingMenu, extraOptions = [],
}) {
  return (
    <select
      data-binding-menu={bindingMenu}
      data-binding-custom={value === DEGREE_FILTER_CUSTOM ? active.activeFilter : undefined}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onSelect(e.target.value)}
    >
      <option value={DEGREE_FILTER_ALL}>All Degrees</option>
      {extraOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      {library.filters.length > 0 && (
        <option value="__separator__" disabled>──────── User Filters ────────</option>
      )}
      {active.filterActive && value === DEGREE_FILTER_CUSTOM && (
        <option value={DEGREE_FILTER_CUSTOM}>Current Custom Filter</option>
      )}
      {library.filters.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      {active.snapshotFilters.length > 0 && (
        <option value="__snapshot_separator__" disabled>──────── Snapshots ────────</option>
      )}
      {active.snapshotFilters.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      {library.legacy.length > 0 && (
        <option value="__legacy_separator__" disabled>──── Older filters (all tunings) ────</option>
      )}
      {library.legacy.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
    </select>
  );
}

/** Auto-Generate from Snapshots and Select with Snapshot: global, shown wherever filters are chosen. */
export function SnapshotFilterOptions({ settings, active, children, sendLabel = "Select with Snapshot" }) {
  return (
    <>
      <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
        <input
          type="checkbox"
          checked={!!settings.degree_filter_snapshots}
          onChange={(e) => active.setPreference("degree_filter_snapshots", e.target.checked)}
        />
        <span>Auto-Generate from Snapshots</span>
      </label>
      {settings.degree_filter_snapshots && children}
      {settings.degree_filter_snapshots && (
        <label class="settings-form__checkbox-row settings-form__checkbox-row--tight"
          title="Select each snapshot's filter when that snapshot plays">
          <input
            type="checkbox"
            checked={!!settings.degree_filter_send_with_snapshot}
            onChange={(e) => active.setPreference("degree_filter_send_with_snapshot", e.target.checked)}
          />
          <span>{sendLabel}</span>
        </label>
      )}
    </>
  );
}
