/**
 * Name and degree fields, with Save / Save as new / Delete / Clear All, for
 * the tuning's filters, in the Hexatone tab's Scale Degree Filters.
 *
 * The selected user filter is the slot being edited: Save rewrites it,
 * including a rename. Save as new adds a filter, named "User Filter N" when
 * the name field is empty or still holds the selected filter's name.
 */
import { useEffect, useState } from "preact/hooks";
import { nextUserFilterName } from "../workspace/use-tuning-filters.js";
import { ConfirmButton } from "./library-actions.jsx";

/**
 * @param {object} options
 * @param {object} options.library              useTuningFilters result
 * @param {string} options.selectedId           stored menu selection
 * @param {string} options.draftFilter          the degree field's text
 * @param {(raw: string) => string|null} options.normalize  canonical degree text, or null when invalid
 * @param {(filter: string, id: string) => void} options.apply  makes a filter active and selected
 * @param {() => void} options.selectAll        back to All Degrees
 * @param {string} options.activeFilter         the degrees now playing
 * @param {number} [options.scaleSize]          degrees in the current scale
 */
export function useFilterEditor({
  library, selectedId, draftFilter, normalize, apply, selectAll, activeFilter, scaleSize,
}) {
  const slot = library.filters.find((entry) => entry.id === selectedId) ?? null;
  const legacyEntry = library.legacy.find((entry) => entry.id === selectedId) ?? null;
  const selectedName = slot?.name ?? legacyEntry?.name ?? "";
  const [draftName, setDraftName] = useState(selectedName);
  useEffect(() => setDraftName(selectedName), [selectedId, selectedName]);

  const name = draftName.trim();
  const normalizedDraft = normalize(draftFilter);
  const nameError = name && library.nameTaken(name, slot?.id) ? "Name already used" : "";
  const dirty = !!slot && (name !== slot.name || normalizedDraft !== slot.filter);
  const canSave = dirty && !!name && !nameError && normalizedDraft != null;
  const canSaveNew = !nameError && normalizedDraft != null;

  const save = () => {
    if (!canSave) return;
    apply(normalizedDraft, library.update(slot.id, name, normalizedDraft));
  };

  const saveNew = () => {
    if (!canSaveNew) return;
    const newName = !name || (slot && name === slot.name) ? nextUserFilterName(library.filters) : name;
    apply(normalizedDraft, library.add(newName, normalizedDraft));
  };

  const remove = () => {
    const entry = slot ?? legacyEntry;
    if (!entry) return;
    library.remove(entry.id);
    selectAll();
  };

  const clearAll = () => {
    library.clearAll();
    if (slot) selectAll();
  };

  // After the scale shrinks, filters keep their higher degrees (unplayed) until trimmed.
  const size = Number.isInteger(scaleSize) && scaleSize > 0 ? scaleSize : null;
  const beyondCount = size ? library.beyondScale(size).length : 0;
  const trim = () => {
    if (!beyondCount) return;
    const trimmed = library.trim(size);
    if (!slot) return;
    const kept = trimmed.get(slot.id);
    if (!kept) selectAll();
    else if (slot.filter === activeFilter) apply(kept.filter, kept.id);
  };

  return {
    slot, legacyEntry, draftName, setDraftName, nameError, canSave, canSaveNew,
    beyondCount, highestDegree: size ? size - 1 : null, trim,
    // Typed degrees stay in the selected filter's slot until saved or reverted.
    editingSaved: !!(slot || legacyEntry),
    placeholder: nextUserFilterName(library.filters),
    resetName: () => setDraftName(selectedName),
    save, saveNew, remove, clearAll,
  };
}

export function FilterEditor({
  editor, library, draftFilter, onDraftInput, onDraftEnter, filterError, labelClass, ariaPrefix,
}) {
  // As in User Tunings, Trim and Clear All ask first, over their row.
  const hasFilters = library.filters.length > 0;
  return (
    <>
      {editor.beyondCount > 0 && (
        <div class="preset-actions preset-actions--library" role="status">
          <em class="preset-actions__confirm-text">
            {editor.beyondCount === 1 ? "1 filter uses" : `${editor.beyondCount} filters use`} degrees above {editor.highestDegree}
          </em>
          <ConfirmButton label="Trim" question={`Remove degrees above ${editor.highestDegree}?`}
            confirmLabel="Yes, trim" onConfirm={editor.trim}
            triggerClass="delete-btn preset-utility-btn lumatone-filter-save-btn" />
        </div>
      )}
      <label class="settings-form__inline-label-row">
        <span class={labelClass}>Filter Name</span>
        <input
          type="text"
          class="sidebar-input settings-form__text-input--wide"
          value={editor.draftName}
          placeholder={editor.placeholder}
          onInput={(e) => editor.setDraftName(e.target.value)}
          aria-label={`${ariaPrefix} filter name`}
        />
      </label>
      <label class="settings-form__inline-label-row">
        <span class={labelClass}>Filtered Scale Degrees</span>
        <input
          type="text"
          class="sidebar-input settings-form__text-input--wide"
          value={draftFilter}
          placeholder="e.g. 0, 4, 7, 11"
          onInput={(e) => onDraftInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") onDraftEnter(e.currentTarget.value); }}
          aria-label={`${ariaPrefix} filter scale degrees`}
        />
      </label>
      <div class="preset-actions preset-actions--library settings-form__section-top--compact">
        {(editor.slot || editor.legacyEntry) && (
          <button type="button" class="delete-btn preset-utility-btn preset-actions__clear-trigger"
            onClick={editor.remove}>
            Delete
          </button>
        )}
        {hasFilters && (
          <ConfirmButton label="Clear All" question="Clear all user filters?" confirmLabel="Yes, clear"
            onConfirm={editor.clearAll} />
        )}
        <button type="button" class="preset-action-btn lumatone-filter-save-btn"
          disabled={!editor.canSaveNew} onClick={editor.saveNew}>
          Save as new
        </button>
        <button type="button" class="preset-action-btn" disabled={!editor.canSave} onClick={editor.save}>
          Save
        </button>
      </div>
      {(editor.nameError || filterError) && <p class="preset-error">{editor.nameError || filterError}</p>}
    </>
  );
}
