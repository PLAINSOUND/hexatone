import { useLibrarySave, LibrarySaveButtons } from "../../shared/ui/floating-save.jsx";
import { normalizeDefaultSound } from "./default-sound.js";
import { decodeSequenceFile, encodeSequenceFile } from "./sequence-file.js";
import PresetInfo from "../../shared/ui/preset-info.jsx";
import KeepScreenAwake from "../../shared/ui/keep-screen-awake.jsx";
import { downloadJson, importLibraryFiles, isReservedName, libraryExportFile, parseLibraryRecords, uniqueLibraryName } from "../../shared/persistence/library-io.js";
import { ClearAllButton, ExportAllButton, ExportButton, LibraryMessage, useLibraryMessage } from "../../shared/ui/library-actions.jsx";
// SequenceLibrary owns the built-in and user sequence pickers.
// It mirrors the Hexatone tuning-library workflow inside the Sequencer tab:
// recall, save, save-as-copy, import, delete, and dirty-state confirmation for
// the current sequence workspace.

import { createRef } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import PropTypes from "prop-types";
import { fileTypeTag, SEQUENCE_FILE } from "../../shared/persistence/file-types.js";
import { cloneJsonValue } from "../../shared/persistence/clone-json-value.js";
import { orderLibrary, saveLibraryRecord } from "../../shared/persistence/library-order.js";
import LibraryOrderControls, { useLibraryOrder } from "../../shared/ui/library-order-controls.jsx";
import {
  normalizeBarMarkers,
  normalizeRepeatMarkers,
  normalizeSequenceTransport,
  normalizeTempoMarkers,
} from "../transport/transport.js";
import {
  findPresetSequenceByName,
  loadPresetSequenceByName,
  presetSequenceGroups,
} from "./preset-sequences/index.js";
import {
  normalizeManualArpeggiation,
  normalizeSnapshotManualTrigger,
} from "../manual-snapshot-arpeggiation.js";
import { normalizeSequenceLegatoMode } from "../legato.js";
import { buildSequencePitchFrameRegistry } from "../pitch-frame.js";
import { normalizeSnapshotExpression } from "../snapshot-expression.js";
import { announceLibraryChange } from "../../shared/persistence/library-changes.js";
import { askConfirm } from "../../shared/ui/page-dialog.jsx";

export const USER_SEQUENCES_STORAGE_KEY = "hexatone_user_sequences";
const STORAGE_KEY = USER_SEQUENCES_STORAGE_KEY;
// Hexatone 3.4.0 stores sequences as version 7, which 3.3.x cannot read. The
// first save keeps the library as it was, once, so going back to an older
// build (or a failed conversion) never costs the original.
export const USER_SEQUENCES_BACKUP_KEY = "hexatone_user_sequences_v6_backup";

function cloneSnapshots(snapshots) {
  return cloneJsonValue(Array.isArray(snapshots) ? snapshots : []);
}

function cloneBars(bars) {
  return cloneJsonValue(Array.isArray(bars) ? bars : []);
}

export function normalizeSequenceRecord(record) {
  if (!record || typeof record !== "object") return null;
  try { record = decodeSequenceFile(record); } catch { return null; }
  const name = String(record.name ?? "").trim();
  if (!name) return null;
  const defaultSound = normalizeDefaultSound(record.defaultSound);
  const rawSnapshots = cloneSnapshots(record.snapshots).map(normalizeSnapshotExpression).map(normalizeSnapshotManualTrigger);
  const { pitchFrames, snapshots } = buildSequencePitchFrameRegistry(
    rawSnapshots,
    record.pitchFrames,
  );
  const rawBars =
    Array.isArray(record.bars) && record.bars.length > 0 ? record.bars : record.meters;
  const bars = normalizeBarMarkers(cloneBars(rawBars), { includeDefault: false });
  const repeats = normalizeRepeatMarkers(record.repeats);
  if (!Array.isArray(snapshots)) return null;
  return {
    type: "hexatone-sequence",
    version: 6,
    ...(defaultSound && { defaultSound }),
    name,
    description: String(record.description ?? ""),
    snapshotLabelMode: String(record.snapshotLabelMode ?? "proportion"),
    autoCreateBars: record.autoCreateBars !== false,
    manualArpeggiation: normalizeManualArpeggiation(record.manualArpeggiation),
    legatoMode: normalizeSequenceLegatoMode(record.legatoMode ?? record.sequenceLegato, {
      legacyTrue: true,
    }),
    transport: normalizeSequenceTransport(record.transport),
    tempi: normalizeTempoMarkers(record.tempi, { includeDefault: false }),
    snapshots,
    pitchFrames,
    bars,
    repeats,
  };
}

export function loadUserSequences() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(normalizeSequenceRecord).filter(Boolean) : [];
  } catch {
    return [];
  }
}

const libraryChanges = new EventTarget();

// Called when the library is saved, here or from Export Workspace.
export function subscribeUserSequences(callback) {
  libraryChanges.addEventListener("change", callback);
  return () => libraryChanges.removeEventListener("change", callback);
}

// Keeps a library that is not all version 7, or that does not parse, before
// it is first overwritten. Throws if it cannot, so the save does not happen.
function backUpOlderLibrary() {
  if (localStorage.getItem(USER_SEQUENCES_BACKUP_KEY) !== null) return;
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  let records = null;
  try {
    records = JSON.parse(raw);
  } catch {
    records = null;
  }
  const allVersion7 =
    Array.isArray(records) && records.every((record) => record?.version === 7);
  if (allVersion7) return;
  localStorage.setItem(USER_SEQUENCES_BACKUP_KEY, raw);
}

export function saveUserSequences(sequences) {
  const text = JSON.stringify(sequences.map(encodeSequenceFile));
  backUpOlderLibrary();
  localStorage.setItem(STORAGE_KEY, text);
  announceLibraryChange(libraryChanges);
}

// The current sequence as a library record, from the sequencer's state.
export function buildSequenceRecord(name, { defaultSound, description, snapshotLabelMode, autoCreateBars, manualArpeggiation,
  legatoMode, tempi, snapshots, bars, repeats, builtInName }) {
  return normalizeSequenceRecord({
    name, defaultSound, description, snapshotLabelMode, autoCreateBars, manualArpeggiation, legatoMode, tempi, snapshots,
    pitchFrames: snapshots.some((snapshot) => snapshot?.pitchFrame)
      ? undefined
      : findPresetSequenceByName(builtInName)?.pitchFrames,
    bars, repeats,
  });
}

// Unreadable JSON yields no sequences. A file of another type, or from a newer
// Hexatone, throws so the importer can say why it was skipped. Every sequence
// file has a snapshot list; without one, an untyped tuning file would load as
// an empty sequence.
export function parseSequenceJson(name, text) {
  return parseLibraryRecords(text, name, SEQUENCE_LIBRARY);
}

const presetSequenceNames = new Set(
  presetSequenceGroups.flatMap((group) => group.sequences.map((sequence) => sequence.name)),
);

// The shared import rules for the sequence library (see library-io.js).
export const SEQUENCE_LIBRARY = Object.freeze({
  kind: SEQUENCE_FILE,
  normalize: normalizeSequenceRecord,
  accepts: (record) => Array.isArray(record.snapshots),
  reserved: [...presetSequenceNames],
  fallback: "User Sequence",
  // Compact v7 scores; a whole library can be large.
  toFile: (record) => ({ ...fileTypeTag(SEQUENCE_FILE), ...encodeSequenceFile(record) }),
  exportIndent: 0,
});

function uniqueSequenceName(baseName, takenNames) {
  return uniqueLibraryName(baseName, takenNames, SEQUENCE_LIBRARY);
}

// v7 expands pitches and events into one object. Field order can change across
// that boundary, while array order (snapshots, notes and cues) remains musical.
function sameJsonValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && sameJsonValue(a[key], b[key]));
}

// Only the checkbox belongs to the edit buffer. Playing a different sound
// does not edit the sequence or require capturing audio settings on render.
export function sameSequenceBuffer(record, saved, includeSound, name = record?.name) {
  if (!saved || !record || name !== saved.name || !!saved.defaultSound !== !!includeSound) return false;
  const { defaultSound: _sound, ...score } = saved;
  return sameJsonValue(record, score);
}

const DRAFT_SEQUENCE_VALUE = "__draft__";

const SequenceLibrary = ({
  snapshots,
  bars,
  repeats,
  tempi,
  snapshotLabelMode,
  autoCreateBars,
  manualArpeggiation,
  sequenceLegato,
  activeSequenceSource,
  activeSequenceBuiltInName,
  activeSequenceName,
  activeSequenceSavedName,
  activeSequenceDescription,
  hasSoundEdits, pendingEdit = false,
  sequenceIncludeSound = false, onSequenceIncludeSoundChange, captureSequenceSound,
  onNameChange,
  onDescriptionChange,
  onLoadSequence,
  onClearSequence,
  onSequenceSaved,
  onSaveActionStateChange,
  onPrimarySaveVisibilityChange,
  showActivateAudioContext = false,
  activateAudioContext = null,
}) => {
  const [savedSequences, setSavedSequences] = useState(loadUserSequences);
  useEffect(() => subscribeUserSequences(() => setSavedSequences(loadUserSequences())), []);
  const [orderMode] = useLibraryOrder("sequences");
  const orderedSavedSequences = useMemo(() => orderLibrary(savedSequences, orderMode), [savedSequences, orderMode]);
  // One message line: errors, and the report after an import.
  const [message, setMessage, setError] = useLibraryMessage();
  const [loadedBuiltInSequence, setLoadedBuiltInSequence] = useState(null);
  const [loadingBuiltInName, setLoadingBuiltInName] = useState("");
  const fileInputRef = createRef();

  const sequenceName = String(activeSequenceName ?? "").trim();
  const activeSource = String(activeSequenceSource ?? "").trim();
  const activeBuiltInName = String(activeSequenceBuiltInName ?? "").trim();
  const savedSequenceName = String(activeSequenceSavedName ?? "").trim();
  const snapshotsPresent = (snapshots?.length ?? 0) > 0;
  const metadataPresent =
    sequenceName.length > 0 || String(activeSequenceDescription ?? "").trim().length > 0;
  const sequenceState = useMemo(() => ({
    description: activeSequenceDescription,
    snapshotLabelMode,
    autoCreateBars,
    manualArpeggiation,
    legatoMode: sequenceLegato,
    tempi,
    snapshots,
    bars,
    repeats,
    builtInName: activeBuiltInName,
  }), [
    activeSequenceDescription,
    activeBuiltInName,
    autoCreateBars,
    bars,
    manualArpeggiation,
    sequenceLegato,
    repeats,
    snapshotLabelMode,
    snapshots,
    tempi,
  ]);
  const workspaceRecord = useMemo(
    () => buildSequenceRecord(sequenceName || "User Sequence", sequenceState),
    [sequenceName, sequenceState],
  );
  const workspaceHasContent = useMemo(() => {
    return snapshotsPresent || metadataPresent;
  }, [metadataPresent, snapshotsPresent]);
  const activeSavedSequence = useMemo(
    () => savedSequences.find((sequence) => sequence.name === savedSequenceName) ?? null,
    [savedSequences, savedSequenceName],
  );
  const activeBuiltInSequence = useMemo(
    () =>
      activeSource === "builtin" && activeBuiltInName
        ? loadedBuiltInSequence?.name === activeBuiltInName
          ? loadedBuiltInSequence
          : findPresetSequenceByName(activeBuiltInName)
        : null,
    [activeBuiltInName, activeSource, loadedBuiltInSequence],
  );

  useEffect(() => {
    if (activeSource !== "builtin" || !activeBuiltInName || activeBuiltInSequence) return undefined;
    let cancelled = false;
    loadPresetSequenceByName(activeBuiltInName).then((sequence) => {
      if (!cancelled && sequence) setLoadedBuiltInSequence(sequence);
    });
    return () => {
      cancelled = true;
    };
  }, [activeBuiltInName, activeBuiltInSequence, activeSource]);
  const dirty = useMemo(() => {
    if (!workspaceHasContent) return false;
    const saved = activeSource === "builtin" ? normalizeSequenceRecord(activeBuiltInSequence) : activeSavedSequence;
    return !sameSequenceBuffer(workspaceRecord, saved, sequenceIncludeSound, sequenceName);
  }, [workspaceHasContent, activeSource, activeBuiltInSequence, activeSavedSequence,
    workspaceRecord, sequenceIncludeSound, sequenceName]);
  const hasUnsavedChanges = dirty || pendingEdit;
  // A file read may finish after a subsequent edit.
  const dirtyRef = useRef(hasUnsavedChanges);
  dirtyRef.current = hasUnsavedChanges;
  const nameCollision = useMemo(
    () =>
      !!sequenceName &&
      savedSequences.some((sequence) => sequence.name === sequenceName) &&
      sequenceName !== savedSequenceName,
    [savedSequences, savedSequenceName, sequenceName],
  );
  const exportReady = workspaceHasContent && !hasUnsavedChanges;
  const showDraftOption = activeSource !== "builtin" && workspaceHasContent && !activeSavedSequence;
  const menuValue =
    activeSource === "builtin"
      ? ""
      : activeSavedSequence
        ? savedSequenceName
        : workspaceHasContent
          ? DRAFT_SEQUENCE_VALUE
          : "";
  const builtInMenuValue = activeSource === "builtin" ? activeBuiltInName : "";
  const saveLabel =
    activeSource === "builtin"
      ? "Save"
      : nameCollision
        ? "Save and overwrite"
        : "Save";

  const commitSequences = useCallback((next) => {
    saveUserSequences(next);
    setSavedSequences(next);
  }, []);

  const loadBuiltInSequence = useCallback(async (name) => {
    setLoadingBuiltInName(name);
    try {
      const sequence = await loadPresetSequenceByName(name);
      if (sequence) setLoadedBuiltInSequence(sequence);
      return sequence;
    } catch {
      setError("Unable to load the selected built-in sequence.");
      return null;
    } finally {
      setLoadingBuiltInName("");
    }
  }, [setError]);

  const buildWorkspaceRecord = useCallback(
    (name) => buildSequenceRecord(name, {
      ...sequenceState,
      defaultSound: sequenceIncludeSound ? captureSequenceSound() : null,
    }),
    [sequenceState, sequenceIncludeSound, captureSequenceSound],
  );

  const openSequence = async (sequence, options) => {
    try {
      if (sequence.defaultSound && hasSoundEdits?.() &&
          !(await askConfirm("Discard current sound edits and load the sequence's included sound?",
            { confirmLabel: "Load included sound", cancelLabel: "Keep current sound" }))) {
        options = { ...options, skipDefaultSound: true };
      }
      await onLoadSequence(sequence, options);
    } catch (error) {
      setError(`Could not open ${sequence.name}: ${error.message}`);
    }
  };

  // Loading over unsaved changes asks first. A menu keeps showing the choice
  // until it is answered; Cancel puts back the sequence actually loaded.
  const loadAfterDiscard = (select, previousValue, needsAsking, load) => {
    if (!needsAsking) {
      setError("");
      void load();
      return;
    }
    void askConfirm("Discard current unsaved sequence?", { confirmLabel: "Discard" }).then((ok) => {
      if (!ok) {
        if (select) select.value = previousValue;
        return;
      }
      setError("");
      void load();
    });
  };

  const beginLoadSequence = (name, select = null) => {
    if (!name || name === DRAFT_SEQUENCE_VALUE) return;
    const targetSequence = savedSequences.find((entry) => entry.name === name) ?? null;
    if (!targetSequence) return;
    loadAfterDiscard(select, menuValue, hasUnsavedChanges && name !== savedSequenceName,
      () => openSequence(targetSequence, { source: "user" }));
  };

  const handleSelect = (e) => {
    beginLoadSequence(e.currentTarget.value, e.currentTarget);
  };

  const handleSave = useCallback(() => {
    if (pendingEdit) return setError("Apply or cancel the pending sequence edit before saving.");
    if (!sequenceName) {
      setError("Please enter a Sequence Name first.");
      return;
    }
    const record = buildWorkspaceRecord(sequenceName);
    if (!record) {
      setError("There is no valid sequence to save.");
      return;
    }
    const attachedName = activeSavedSequence?.name ?? "";
    // A built-in's name is saved with a number ("Fall 2"), so nothing is overwritten.
    const builtinName = sequenceName !== attachedName && isReservedName(sequenceName, SEQUENCE_LIBRARY.reserved);
    const conflictingSequence = builtinName ? null
      : savedSequences.find((entry) => entry.name === sequenceName && entry.name !== attachedName) ?? null;

    const commit = () => {
      // A rename keeps the sequence's place in a custom order.
      const saved = saveLibraryRecord(savedSequences, record, { attachedName, nameOptions: SEQUENCE_LIBRARY });
      commitSequences(saved.library);
      setError("");
      onSequenceSaved?.(saved.record.name);
      return saved.record;
    };
    // The record, or a promise of it (undefined if not saved) when asking.
    if (!conflictingSequence) return commit();
    return askConfirm("A user sequence with this name exists. Overwrite it?", { confirmLabel: "Overwrite" })
      .then((ok) => (ok ? commit() : undefined));
  }, [
    pendingEdit,
    activeSavedSequence,
    buildWorkspaceRecord,
    commitSequences,
    onSequenceSaved,
    savedSequences,
    sequenceName,
    setError,
  ]);

  const handleSaveCopy = useCallback(() => {
    if (pendingEdit) return setError("Apply or cancel the pending sequence edit before saving.");
    const baseName = sequenceName || "User Sequence";
    const uniqueName = uniqueSequenceName(
      baseName,
      new Set(savedSequences.map((entry) => entry.name)),
    );
    const record = buildWorkspaceRecord(uniqueName);
    if (!record) {
      setError("There is no valid sequence to save.");
      return;
    }
    commitSequences([...savedSequences, record]);
    setError("");
    onSequenceSaved?.(record.name);
  }, [pendingEdit, buildWorkspaceRecord, commitSequences, onSequenceSaved, savedSequences, sequenceName, setError]);

  // Export captures the current sound even when the score itself is unchanged.
  const exportSequence = (record) => {
    if (!record) {
      setError("There is no valid sequence to export.");
      return;
    }
    setError("");
    downloadJson(libraryExportFile(SEQUENCE_LIBRARY.kind, SEQUENCE_LIBRARY.toFile(record), record.name,
      { indent: SEQUENCE_LIBRARY.exportIndent }));
  };
  const handleExport = () => {
    if (!exportReady) return;
    exportSequence(buildWorkspaceRecord(sequenceName));
  };
  const handleSaveAndExport = () => {
    void Promise.resolve(handleSave()).then((record) => {
      if (record) exportSequence(record);
    });
  };

  const actions = useLibrarySave({
    onError: setError,
    visible: workspaceHasContent, dirty: hasUnsavedChanges, pending: pendingEdit,
    label: saveLabel, save: handleSave, copy: handleSaveCopy,
    onAction: onSaveActionStateChange, onVisibility: onPrimarySaveVisibilityChange,
  });

  const handleDelete = () => {
    if (!savedSequenceName) return;
    const next = savedSequences.filter((entry) => entry.name !== savedSequenceName);
    commitSequences(next);
    setError("");
    onClearSequence?.();
  };

  const handleClearConfirmed = () => {
    commitSequences([]);
    setError("");
  };

  const handleOpenFiles = async (e) => {
    const input = e.currentTarget;
    const files = Array.from(input?.files ?? []).filter((file) => /\.json$/i.test(file.name));
    if (!files.length) {
      setError("No .json sequence files were selected.");
      if (input) input.value = "";
      return;
    }

    if (input) input.value = "";
    // A single score with a sound can open immediately in a clean workspace.
    try {
      const result = await importLibraryFiles(files, savedSequences, SEQUENCE_LIBRARY);
      if (result.added.length) commitSequences(result.library);
      setMessage(result.report);
      const [added] = result.added;
      if (files.length === 1 && result.added.length === 1 && added.defaultSound &&
          !dirtyRef.current && !hasSoundEdits?.()) {
        void openSequence(added, { source: "user" });
      }
    } catch (error) {
      setError(error.message);
    }
  };

  const handleBuiltInSelect = (e) => {
    const nextName = e.currentTarget.value;
    if (!nextName) return;
    loadAfterDiscard(e.currentTarget, builtInMenuValue,
      hasUnsavedChanges && !(activeSource === "builtin" && nextName === activeBuiltInName),
      async () => {
        const targetSequence = await loadBuiltInSequence(nextName);
        if (!targetSequence) return;
        void openSequence(targetSequence, { source: "builtin" });
      });
  };

  const handleReloadBuiltIn = async () => {
    if (!activeBuiltInName) return;
    setError("");
    const targetSequence = await loadBuiltInSequence(activeBuiltInName);
    if (!targetSequence) return;
    void openSequence(targetSequence, { source: "builtin" });
  };

  return (
    <>
      <fieldset>
        <legend>
          <b>Built-in Sequences</b>
        </legend>
        <label class="preset-selector-row">
          <select
            aria-label="Built-in sequences"
            value={builtInMenuValue}
            onChange={handleBuiltInSelect}
            disabled={!!loadingBuiltInName}
          >
            <option value="">Choose a built-in sequence:</option>
            {presetSequenceGroups.map((group) => (
              <optgroup key={group.name} label={group.name}>
                {group.sequences.map((sequence) => (
                  <option key={sequence.name} value={sequence.name}>
                    {sequence.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          {activeSource === "builtin" && activeBuiltInName && (
            <button type="button" class="preset-refresh-btn" onClick={handleReloadBuiltIn}>
              <span class="preset-refresh-glyph">⟳</span>
            </button>
          )}
        </label>
        {showActivateAudioContext && activateAudioContext && (
          <div class="settings-form__reload-row settings-form__checkbox-row--sm">
            <button
              type="button"
              class="preset-action-btn settings-form__activate-audio-btn"
              onClick={() => void activateAudioContext()}
            >
              Activate Audio Context
            </button>
          </div>
        )}
        <KeepScreenAwake />
      </fieldset>

      <fieldset>
        <legend>
          <b>User Sequences</b>
        </legend>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".json"
          class="settings-form__hidden-file-input"
          onChange={handleOpenFiles}
        />

        <div class="preset-actions preset-actions--library">
          <button
            type="button"
            class="preset-action-btn"
            onClick={() => fileInputRef.current?.click()}
          >
            Open File(s)…
          </button>
          <ClearAllButton count={savedSequences.length} question="Clear all user sequences?" onClear={handleClearConfirmed} />
        </div>

        {(savedSequences.length > 0 || showDraftOption) && (
          <label class="preset-selector-row">
            <select aria-label="User sequences" value={menuValue} onChange={handleSelect}>
              <option value="">Choose a user sequence:</option>
              {showDraftOption && <option value={DRAFT_SEQUENCE_VALUE}>Unsaved sequence</option>}
              {orderedSavedSequences.map(sequence => <option key={sequence.name} value={sequence.name}>{sequence.name}</option>)}
            </select>
            {savedSequenceName && (
              <button
                type="button"
                class="preset-refresh-btn"
                onClick={() => {
                  if (!activeSavedSequence) return;
                  // Refresh respects the current checkbox without modifying the saved record.
                  const target = sequenceIncludeSound ? activeSavedSequence
                    : { ...activeSavedSequence, defaultSound: undefined };
                  void openSequence(target, { source: "user" });
                }}
              >
                <span class="preset-refresh-glyph">⟳</span>
              </button>
            )}
            <LibraryOrderControls id="sequences" label="User sequences" records={savedSequences}
              selectedName={savedSequenceName} onReorder={commitSequences} />
            {savedSequenceName && (
              <button
                type="button"
                class="delete-btn preset-utility-btn preset-actions__clear-trigger"
                onClick={handleDelete}
              >
                Delete
              </button>
            )}
          </label>
        )}

        {onSequenceIncludeSoundChange && (
          <label class="settings-form__checkbox-row">
            <input type="checkbox" checked={!!sequenceIncludeSound}
              onChange={event => onSequenceIncludeSoundChange(event.currentTarget.checked)} />
            <span>Include Sound</span>
          </label>
        )}
        {(workspaceHasContent || savedSequences.length > 0) && (
          <div
            class="settings-form__action-row settings-form__action-row--top"
          >
            <span class="settings-form__action-group settings-form__action-group--wrap">
              {workspaceHasContent && <LibrarySaveButtons actions={actions} />}
            </span>
            <span class="settings-form__action-group settings-form__action-group--sequence-export">
              <ExportAllButton library={SEQUENCE_LIBRARY} records={orderedSavedSequences}
                name="user-sequences" onReport={setMessage} />
              {workspaceHasContent && (
                <ExportButton dirty={!exportReady} onExport={handleExport} onSaveAndExport={handleSaveAndExport} />
              )}
            </span>
          </div>
        )}

        <LibraryMessage message={message} />
      </fieldset>
      <PresetInfo label="Sequence name" placeholder="User Sequence" name={activeSequenceName}
        description={activeSequenceDescription} onNameChange={onNameChange} onDescriptionChange={onDescriptionChange}
        dirty={hasUnsavedChanges} />
    </>
  );
};

SequenceLibrary.propTypes = {
  onNameChange: PropTypes.func,
  onDescriptionChange: PropTypes.func,
  snapshots: PropTypes.arrayOf(PropTypes.object).isRequired,
  bars: PropTypes.arrayOf(PropTypes.object),
  repeats: PropTypes.arrayOf(PropTypes.object),
  tempi: PropTypes.arrayOf(PropTypes.object),
  snapshotLabelMode: PropTypes.string.isRequired,
  autoCreateBars: PropTypes.bool.isRequired,
  manualArpeggiation: PropTypes.object,
  sequenceLegato: PropTypes.oneOfType([PropTypes.string, PropTypes.bool]),
  activeSequenceSource: PropTypes.string,
  activeSequenceBuiltInName: PropTypes.string,
  activeSequenceName: PropTypes.string.isRequired,
  activeSequenceSavedName: PropTypes.string.isRequired,
  activeSequenceDescription: PropTypes.string.isRequired,
  sequenceIncludeSound: PropTypes.bool,
  captureSequenceSound: PropTypes.func,
  hasSoundEdits: PropTypes.func,
  pendingEdit: PropTypes.bool,
  onSequenceIncludeSoundChange: PropTypes.func,
  onLoadSequence: PropTypes.func.isRequired,
  onClearSequence: PropTypes.func,
  onSequenceSaved: PropTypes.func,
  onSaveActionStateChange: PropTypes.func,
  onPrimarySaveVisibilityChange: PropTypes.func,
  showActivateAudioContext: PropTypes.bool,
  activateAudioContext: PropTypes.func,
};

export default SequenceLibrary;
