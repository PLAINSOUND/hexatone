import { decodeSequenceFile, encodeSequenceFile } from "./sequence-file.js";
import PresetInfo from "../../shared/ui/preset-info.jsx";
import KeepScreenAwake from "../../shared/ui/keep-screen-awake.jsx";
import { importLibraryFiles, parseLibraryRecords, uniqueLibraryName } from "../../shared/persistence/library-io.js";
// SequenceLibrary owns the built-in and user sequence pickers.
// It mirrors the Hexatone tuning-library workflow inside the Sequencer tab:
// recall, save, save-as-copy, import, delete, and dirty-state confirmation for
// the current sequence workspace.

import { createRef } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import PropTypes from "prop-types";
import { exportFilename } from "../../shared/persistence/export-filename.js";
import { SEQUENCE_FILE } from "../../shared/persistence/file-types.js";
import { cloneJsonValue } from "../../shared/persistence/clone-json-value.js";
import { orderLibrary, replaceInLibrary } from "../../shared/persistence/library-order.js";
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

const STORAGE_KEY = "hexatone_user_sequences";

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

function saveUserSequences(sequences) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sequences.map(encodeSequenceFile)));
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
});

function downloadFile(content, filename, mimeType = "application/json") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function safeName(name) {
  return exportFilename(name, "sequence");
}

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

function sameSequenceContent(a, b) {
  return !!a && !!b && sameJsonValue({ ...a, name: b.name }, b);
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
  const [orderMode] = useLibraryOrder("sequences");
  const orderedSavedSequences = useMemo(() => orderLibrary(savedSequences, orderMode), [savedSequences, orderMode]);
  // One message line: errors, and the report after an import.
  const [message, setMessage] = useState(null);
  const setError = useCallback((text) => setMessage(text ? { text, isError: true } : null), []);
  const [confirmClear, setConfirmClear] = useState(false);
  const [loadedBuiltInSequence, setLoadedBuiltInSequence] = useState(null);
  const [loadingBuiltInName, setLoadingBuiltInName] = useState("");
  const fileInputRef = createRef();
  const primarySaveRowRef = useRef(null);

  const sequenceName = String(activeSequenceName ?? "").trim();
  const activeSource = String(activeSequenceSource ?? "").trim();
  const activeBuiltInName = String(activeSequenceBuiltInName ?? "").trim();
  const savedSequenceName = String(activeSequenceSavedName ?? "").trim();
  const snapshotsPresent = (snapshots?.length ?? 0) > 0;
  const metadataPresent =
    sequenceName.length > 0 || String(activeSequenceDescription ?? "").trim().length > 0;
  const workspaceRecord = useMemo(
    () =>
      normalizeSequenceRecord({
        name: sequenceName || "User Sequence",
        description: activeSequenceDescription,
        snapshotLabelMode,
        autoCreateBars,
        manualArpeggiation,
        legatoMode: sequenceLegato,
        tempi,
        snapshots,
        pitchFrames: snapshots.some((snapshot) => snapshot?.pitchFrame)
          ? undefined
          : findPresetSequenceByName(activeBuiltInName)?.pitchFrames,
        bars,
        repeats,
      }),
    [
      activeSequenceDescription,
      activeBuiltInName,
      autoCreateBars,
      bars,
      manualArpeggiation,
      sequenceLegato,
      repeats,
      sequenceName,
      snapshotLabelMode,
      snapshots,
      tempi,
    ],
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
  const hasUnsavedChanges = useMemo(() => {
    if (!workspaceRecord || !workspaceHasContent) return false;
    if (activeSource === "builtin") {
      return activeBuiltInSequence
        ? !sameSequenceContent(workspaceRecord, normalizeSequenceRecord(activeBuiltInSequence))
        : false;
    }
    if (!activeSavedSequence) return true;
    return !sameSequenceContent(workspaceRecord, activeSavedSequence);
  }, [
    activeBuiltInSequence,
    activeSavedSequence,
    activeSource,
    workspaceHasContent,
    workspaceRecord,
  ]);
  const nameCollision = useMemo(
    () =>
      !!sequenceName &&
      savedSequences.some((sequence) => sequence.name === sequenceName) &&
      sequenceName !== savedSequenceName,
    [savedSequences, savedSequenceName, sequenceName],
  );
  const workspaceStatus = !workspaceHasContent
    ? "empty"
    : activeSource === "builtin" && activeBuiltInSequence && !hasUnsavedChanges
      ? "builtin-clean"
      : !activeSavedSequence
        ? "draft"
        : hasUnsavedChanges
          ? "saved-dirty"
          : "saved-clean";
  // Export writes only a saved, unchanged sequence: the file is the library
  // record, never unsaved working state.
  const exportReady =
    (workspaceStatus === "saved-clean" && sequenceName === savedSequenceName) ||
    (workspaceStatus === "builtin-clean" && sequenceName === activeBuiltInName);
  const showDraftOption = activeSource !== "builtin" && workspaceStatus === "draft";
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
      ? "Save current sequence in user library"
      : nameCollision
        ? "Save current sequence and overwrite"
        : "Save current sequence";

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
    (name) =>
      normalizeSequenceRecord({
        name,
        description: activeSequenceDescription,
        snapshotLabelMode,
        autoCreateBars,
        manualArpeggiation,
        legatoMode: sequenceLegato,
        tempi,
        snapshots,
        pitchFrames: snapshots.some((snapshot) => snapshot?.pitchFrame)
          ? undefined
          : findPresetSequenceByName(activeBuiltInName)?.pitchFrames,
        bars,
        repeats,
      }),
    [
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
    ],
  );

  const loadSequenceByName = (name) => {
    if (!name) return;
    const sequence = savedSequences.find((entry) => entry.name === name);
    if (!sequence) return;
    setError("");
    onLoadSequence(sequence, { source: "user" });
  };

  const beginLoadSequence = (name) => {
    if (!name || name === DRAFT_SEQUENCE_VALUE) return;
    const targetSequence = savedSequences.find((entry) => entry.name === name) ?? null;
    if (!targetSequence) return;
    if (
      workspaceStatus !== "empty" &&
      (workspaceStatus === "draft" || hasUnsavedChanges) &&
      name !== savedSequenceName &&
      typeof window !== "undefined" &&
      !window.confirm("Discard current unsaved sequence?")
    ) {
      return;
    }
    if (
      workspaceRecord &&
      sameSequenceContent(workspaceRecord, targetSequence)
    ) {
      setError("");
      onLoadSequence(targetSequence, { source: "user" });
      return;
    }
    if (name === savedSequenceName || workspaceStatus === "empty") {
      loadSequenceByName(name);
      return;
    }
    loadSequenceByName(name);
  };

  const handleSelect = (e) => {
    beginLoadSequence(e.currentTarget.value);
  };

  const handleSave = useCallback(() => {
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
    const conflictingSequence =
      savedSequences.find((entry) => entry.name === sequenceName && entry.name !== attachedName) ??
      null;

    if (
      conflictingSequence &&
      typeof window !== "undefined" &&
      !window.confirm("A user sequence with this name exists. Overwrite it?")
    ) {
      return;
    }

    let next = savedSequences;
    if (attachedName) {
      // A rename keeps the sequence's place in a custom order.
      next = replaceInLibrary(savedSequences, attachedName, record);
    } else if (conflictingSequence) {
      next = savedSequences.map((entry) => (entry.name === record.name ? record : entry));
    } else {
      next = [...savedSequences, record];
    }
    commitSequences(next);
    setError("");
    onSequenceSaved?.(record.name);
  }, [
    activeSavedSequence,
    buildWorkspaceRecord,
    commitSequences,
    onSequenceSaved,
    savedSequences,
    sequenceName,
    setError,
  ]);

  const handleSaveCopy = useCallback(() => {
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
  }, [buildWorkspaceRecord, commitSequences, onSequenceSaved, savedSequences, sequenceName, setError]);

  const handleExport = () => {
    if (!exportReady) {
      setError("Save the sequence before exporting.");
      return;
    }
    if (!sequenceName) {
      setError("Please enter a Sequence Name first.");
      return;
    }
    const record = buildWorkspaceRecord(sequenceName);
    if (!record) {
      setError("There is no valid sequence to export.");
      return;
    }
    downloadFile(JSON.stringify(encodeSequenceFile(record)), `${safeName(sequenceName)}.json`);
  };

  useEffect(() => {
    onSaveActionStateChange?.(
      workspaceHasContent
        ? {
            visible: true,
            label: saveLabel,
            action: handleSave,
            status:
              workspaceStatus === "saved-clean"
                ? "Saved"
                : workspaceStatus === "builtin-clean"
                  ? ""
                  : "Edited",
          }
        : {
            visible: false,
            label: "",
            action: null,
            status: "",
          },
    );
  }, [handleSave, onSaveActionStateChange, saveLabel, workspaceHasContent, workspaceStatus]);

  useEffect(
    () => () => {
      onSaveActionStateChange?.({
        visible: false,
        label: "",
        action: null,
        status: "",
      });
    },
    [onSaveActionStateChange],
  );

  useEffect(() => {
    if (typeof onPrimarySaveVisibilityChange !== "function") return undefined;
    if (!workspaceHasContent) {
      onPrimarySaveVisibilityChange(false);
      return undefined;
    }
    const node = primarySaveRowRef.current;
    if (!node) {
      onPrimarySaveVisibilityChange(false);
      return undefined;
    }
    if (typeof IntersectionObserver !== "function") {
      onPrimarySaveVisibilityChange(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        onPrimarySaveVisibilityChange(Boolean(entry?.isIntersecting));
      },
      { threshold: 0.01 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      onPrimarySaveVisibilityChange(false);
    };
  }, [onPrimarySaveVisibilityChange, workspaceHasContent]);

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
    setConfirmClear(false);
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
    // Import adds to the library and opens nothing, so unsaved work is safe.
    try {
      const result = await importLibraryFiles(files, savedSequences, SEQUENCE_LIBRARY);
      if (result.added.length) commitSequences(result.library);
      setMessage(result.report);
    } catch (error) {
      setError(error.message);
    }
  };

  const handleBuiltInSelect = async (e) => {
    const nextName = e.currentTarget.value;
    if (!nextName) return;
    const switchingBetweenSameNamedSavedSources =
      activeSource === "user" &&
      !!savedSequenceName &&
      !!sequenceName &&
      savedSequenceName === sequenceName &&
      nextName === savedSequenceName;
    if (
      workspaceStatus !== "empty" &&
      (workspaceStatus === "draft" || hasUnsavedChanges) &&
      !switchingBetweenSameNamedSavedSources &&
      !(activeSource === "builtin" && nextName === activeBuiltInName) &&
      typeof window !== "undefined" &&
      !window.confirm("Discard current unsaved sequence?")
    ) {
      return;
    }
    setError("");
    const targetSequence = await loadBuiltInSequence(nextName);
    if (!targetSequence) return;
    onLoadSequence(targetSequence, { source: "builtin" });
  };

  const handleReloadBuiltIn = async () => {
    if (!activeBuiltInName) return;
    setError("");
    const targetSequence = await loadBuiltInSequence(activeBuiltInName);
    if (!targetSequence) return;
    onLoadSequence(targetSequence, { source: "builtin" });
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
                  beginLoadSequence(savedSequenceName);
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

        <div class="preset-actions preset-actions--library">
          {savedSequences.length > 0 && (
            <span class="preset-actions__clear-slot">
              {confirmClear ? (
                <span class="preset-actions__confirm">
                  <em class="preset-actions__confirm-text">Clear all user sequences?</em>
                  <button
                    type="button"
                    class="delete-btn preset-utility-btn settings-form__inline-button--nowrap"
                    onClick={handleClearConfirmed}
                  >
                    Yes, clear
                  </button>
                  <button
                    type="button"
                    class="preset-utility-btn settings-form__inline-button--nowrap"
                    onClick={() => setConfirmClear(false)}
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  class="delete-btn preset-utility-btn preset-actions__clear-trigger"
                  onClick={() => setConfirmClear(true)}
                >
                  Clear All
                </button>
              )}
            </span>
          )}
        </div>

        {workspaceHasContent && (
          <div
            ref={primarySaveRowRef}
            class="settings-form__action-row settings-form__action-row--top"
          >
            <span class="settings-form__action-group settings-form__action-group--wrap">
              <button type="button" class="preset-action-btn" onClick={handleSave}>
                {saveLabel}
              </button>
              <button type="button" class="preset-action-btn" onClick={handleSaveCopy}>
                Save as copy
              </button>
            </span>
            <span class="settings-form__action-group settings-form__action-group--sequence-export">
              <button
                type="button"
                class="preset-utility-btn settings-form__utility-btn--export"
                onClick={handleExport}
                disabled={!exportReady}
                title={exportReady ? undefined : "Save the sequence before exporting"}
              >
                Export .json
              </button>
            </span>
          </div>
        )}

        {message && <p class={message.isError ? "preset-error" : "preset-notice settings-form__feedback"}>{message.text}</p>}
      </fieldset>
      <PresetInfo label="Sequence name" placeholder="User Sequence" name={activeSequenceName}
        description={activeSequenceDescription} onNameChange={onNameChange} onDescriptionChange={onDescriptionChange}
        dirty={hasUnsavedChanges || (activeSource === "builtin" ? sequenceName !== activeBuiltInName :
          !!activeSavedSequence && sequenceName !== savedSequenceName)} />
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
  onLoadSequence: PropTypes.func.isRequired,
  onClearSequence: PropTypes.func,
  onSequenceSaved: PropTypes.func,
  onSaveActionStateChange: PropTypes.func,
  onPrimarySaveVisibilityChange: PropTypes.func,
  showActivateAudioContext: PropTypes.bool,
  activateAudioContext: PropTypes.func,
};

export default SequenceLibrary;
