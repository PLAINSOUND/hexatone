import PresetInfo from "../shared/ui/preset-info.jsx";
import { downloadJson, importLibraryFiles } from "../shared/persistence/library-io.js";
import { ExportAllButton, ExportButton, LibraryMessage, useLibraryMessage } from "../shared/ui/library-actions.jsx";
/**
 * src/hexatone/tuning-library.jsx
 *
 * Sidebar UI for built-in and user tuning management.
 *
 * This is the Hexatone-side analogue of the sequence library UI: it presents
 * the built-in tuning menu, user tuning library, import/export, overwrite, and
 * clear actions, while coordinating the active workspace state with those
 * library operations.
 */
import { createRef } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import PropTypes from "prop-types";
import { orderLibrary, replaceInLibrary } from "../shared/persistence/library-order.js";
import LibraryOrderControls, { useLibraryOrder } from "../shared/ui/library-order-controls.jsx";
import { settingsToTuningRecord, tuningRecordFile } from "./tuning-record.js";
import KeepScreenAwake from "../shared/ui/keep-screen-awake.jsx";
import {
  clearUserTunings,
  deleteUserTuning,
  loadUserTunings,
  saveUserTunings,
  subscribeUserTunings,
  TUNING_LIBRARY,
  uniqueTuningName,
  upsertUserTuning,
} from "./user-tunings.js";


const TuningLibrary = ({
  presetGroups,
  settings,
  onChange,
  currentModulationLibrary,
  activeSource,
  activePresetName,
  isPresetDirty,
  showActivateAudioContext,
  activateAudioContext,
  onLoadBuiltinTuning,
  onLoadUserTuning,
  onSaveUserTuning,
  onClearWorkspace,
  onRevertBuiltin,
  onRevertUser,
  canCommitModulation,
  onCommitCurrentModulation,
  onSaveActionStateChange,
  onPrimarySaveVisibilityChange,
}) => {
  const [userTunings, setUserTunings] = useState(loadUserTunings);
  useEffect(() => subscribeUserTunings(() => setUserTunings(loadUserTunings())), []);
  // One message line: errors, and the report after an import.
  const [message, setMessage, setError] = useLibraryMessage();
  const [confirmClear, setConfirmClear] = useState(false);
  const [includeSubfolders, setIncludeSubfolders] = useState(false);
  const fileInputRef = createRef();
  const folderInputRef = createRef();
  const primarySaveRowRef = useRef(null);

  const tuningName = String(settings?.name ?? "").trim();
  const hasWorkspace = Array.isArray(settings?.scale) && settings.scale.length > 0;
  const activeBuiltInName = activeSource === "builtin" ? activePresetName : "";
  const activeUserName = activeSource === "user" ? activePresetName : "";

  const builtInValue = activeBuiltInName || "";
  const userValue = activeUserName || "";
  const [orderMode] = useLibraryOrder("tunings");
  const orderedUserTunings = useMemo(() => orderLibrary(userTunings, orderMode), [userTunings, orderMode]);
  const workspaceRecord = useMemo(
    () =>
      settingsToTuningRecord(settings, {
        modulation_library: currentModulationLibrary,
      }),
    [currentModulationLibrary, settings],
  );
  const existingUserTuning = useMemo(
    () => userTunings.find((entry) => entry.name === tuningName) ?? null,
    [tuningName, userTunings],
  );
  const attachedUserTuning = useMemo(
    () =>
      activeSource === "user" && activePresetName
        ? (userTunings.find((entry) => entry.name === activePresetName) ?? null)
        : null,
    [activePresetName, activeSource, userTunings],
  );
  const showWorkspaceActions = !!activeSource || (hasWorkspace && !!tuningName);
  const saveLabel =
    activeSource === "builtin"
      ? "Save current settings in user library"
      : existingUserTuning &&
          (!attachedUserTuning || existingUserTuning.name !== attachedUserTuning.name)
        ? "Save current settings and overwrite user preset"
        : "Save current settings";
  const dirtyBuffer = activeSource
    ? !!isPresetDirty || tuningName !== activePresetName
    : !!(hasWorkspace || tuningName || settings.description);
  const hasUnsavedWorkspace = !!workspaceRecord && dirtyBuffer;

  const handleBuiltInSelect = (e) => {
    const nextName = e.currentTarget.value;
    if (!nextName) return;
    const target =
      presetGroups.flatMap((group) => group.settings).find((entry) => entry.name === nextName) ??
      null;
    if (!target) return;
    if (
      hasUnsavedWorkspace &&
      !(activeSource === "builtin" && activePresetName === nextName) &&
      typeof window !== "undefined" &&
      !window.confirm("Discard current unsaved tuning?")
    ) {
      return;
    }
    setError("");
    onLoadBuiltinTuning?.(target);
  };

  const handleUserSelect = (e) => {
    const nextName = e.currentTarget.value;
    if (!nextName) return;
    const target = userTunings.find((entry) => entry.name === nextName) ?? null;
    if (!target) return;
    if (
      hasUnsavedWorkspace &&
      !(activeSource === "user" && activePresetName === nextName) &&
      typeof window !== "undefined" &&
      !window.confirm("Discard current unsaved tuning?")
    ) {
      return;
    }
    setError("");
    onLoadUserTuning?.(target);
  };

  const handleSave = useCallback(() => {
    if (!tuningName) {
      setError("Please enter a name in the Name and Description section first.");
      return;
    }
    const record = settingsToTuningRecord(settings, {
      modulation_library: currentModulationLibrary,
    });
    if (!record) {
      setError("There is no valid tuning to save.");
      return;
    }
    const attachedName = attachedUserTuning?.name ?? "";
    const conflictingTuning =
      userTunings.find((entry) => entry.name === tuningName && entry.name !== attachedName) ?? null;

    if (
      conflictingTuning &&
      typeof window !== "undefined" &&
      !window.confirm("A user tuning with this name exists. Overwrite it?")
    ) {
      return;
    }

    let nextLibrary = userTunings;
    if (attachedName) {
      // A rename keeps the tuning's place in a custom order.
      nextLibrary = saveUserTunings(replaceInLibrary(userTunings, attachedName, record));
    } else if (conflictingTuning) {
      nextLibrary = saveUserTunings(
        userTunings.map((entry) => (entry.name === record.name ? record : entry)),
      );
    } else {
      nextLibrary = upsertUserTuning(record, userTunings);
    }
    setUserTunings(nextLibrary);
    setError("");
    (onSaveUserTuning ?? onLoadUserTuning)?.(record);
    return record;
  }, [
    attachedUserTuning,
    currentModulationLibrary,
    onLoadUserTuning,
    onSaveUserTuning,
    setError,
    settings,
    tuningName,
    userTunings,
  ]);

  useEffect(() => {
    onSaveActionStateChange?.(
      showWorkspaceActions
        ? {
            visible: true,
            label: saveLabel,
            action: handleSave,
          }
        : {
            visible: false,
            label: "",
            action: null,
          },
    );
  }, [handleSave, onSaveActionStateChange, saveLabel, showWorkspaceActions]);

  useEffect(
    () => () => {
      onSaveActionStateChange?.({
        visible: false,
        label: "",
        action: null,
      });
    },
    [onSaveActionStateChange],
  );

  useEffect(() => {
    if (typeof onPrimarySaveVisibilityChange !== "function") return undefined;
    if (!showWorkspaceActions) {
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
  }, [onPrimarySaveVisibilityChange, showWorkspaceActions]);

  const handleSaveCopy = () => {
    const record = settingsToTuningRecord(settings, {
      modulation_library: currentModulationLibrary,
    });
    if (!record) {
      setError("There is no valid tuning to save.");
      return;
    }
    const uniqueName = uniqueTuningName(record.name, userTunings);
    const copy = { ...record, name: uniqueName };
    const nextLibrary = upsertUserTuning(copy, userTunings);
    setUserTunings(nextLibrary);
    setError("");
    (onSaveUserTuning ?? onLoadUserTuning)?.(copy);
  };

  const handleDelete = () => {
    if (!activeUserName) return;
    const nextLibrary = deleteUserTuning(activeUserName, userTunings);
    setUserTunings(nextLibrary);
    setError("");
    onClearWorkspace?.();
  };

  // Export writes a saved tuning: the user library entry, or an unchanged
  // built-in. Unsaved changes are saved first (handleSaveAndExport).
  const exportTuning = (record) => {
    const file = tuningRecordFile(record);
    if (!file) {
      setError("There is no valid tuning to export.");
      return;
    }
    setError("");
    downloadJson(file);
  };
  const handleExport = () => exportTuning(attachedUserTuning ?? workspaceRecord);
  const handleSaveAndExport = () => {
    const record = handleSave();
    if (record) exportTuning(record);
  };

  const handleClearConfirmed = () => {
    setUserTunings(clearUserTunings());
    setConfirmClear(false);
    setError("");
    if (activeSource === "user") onClearWorkspace?.();
  };

  const handleOpenFiles = () => {
    fileInputRef.current?.click();
  };

  const handleOpenFolders = () => {
    folderInputRef.current?.click();
  };

  // Import adds to the library and opens nothing, so unsaved work is safe.
  const importTuningFiles = async (files) => {
    try {
      const result = await importLibraryFiles(files, userTunings, TUNING_LIBRARY);
      if (result.added.length) setUserTunings(saveUserTunings(result.library));
      setMessage(result.report);
    } catch (error) {
      setError(error.message);
    }
  };

  const handleImportFiles = async (e) => {
    const files = Array.from(e.currentTarget?.files ?? e.target?.files ?? []).filter((file) =>
      /\.(scl|ascl|json)$/i.test(file.name),
    );
    if (e.currentTarget) e.currentTarget.value = "";
    if (!files.length) return;
    await importTuningFiles(files);
  };

  const handleImportFolders = async (e) => {
    const files = Array.from(e.currentTarget?.files ?? e.target?.files ?? [])
      .filter((file) => /\.(scl|ascl|json)$/i.test(file.name))
      .filter((file) => {
        if (includeSubfolders) return true;
        const rel = file.webkitRelativePath || "";
        if (!rel) return true;
        const parts = rel.split("/").filter(Boolean);
        return parts.length <= 2;
      });
    if (!files.length) {
      setError(
        includeSubfolders
          ? "No .scl, .ascl or .json files found in the chosen folder."
          : "No .scl, .ascl or .json files found in the chosen folder root.",
      );
      if (e.currentTarget) e.currentTarget.value = "";
      return;
    }

    if (e.currentTarget) e.currentTarget.value = "";
    await importTuningFiles(files);
  };

  const handleCommitModulation = () => {
    if (!tuningName) {
      setError("Please enter a name in the Name and Description section first.");
      return;
    }
    const committedSettings = onCommitCurrentModulation?.();
    if (!committedSettings) {
      setError("No active modulation to commit.");
      return;
    }
    const record = settingsToTuningRecord(committedSettings);
    if (!record) {
      setError("There is no valid tuning to save.");
      return;
    }
    const nextLibrary = upsertUserTuning(record, userTunings);
    setUserTunings(nextLibrary);
    setError("");
    onLoadUserTuning?.(record);
  };

  return (
    <>
      <fieldset>
        <legend>
          <b>Built-in Tunings</b>
        </legend>
        <label class="preset-selector-row">
          <select autoComplete="off" data-binding-menu="builtin" aria-label="Built-in tunings" value={builtInValue} onChange={handleBuiltInSelect}>
            <option value="">Choose a built-in tuning:</option>
            {presetGroups.map((group) => (
              <optgroup key={group.name} label={group.name}>
                {group.settings.map((setting) => (
                  <option key={setting.name} value={setting.name}>
                    {setting.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          {activeSource === "builtin" && onRevertBuiltin && (
            <button type="button" class="preset-refresh-btn" onClick={onRevertBuiltin}>
              <span class="preset-refresh-glyph">⟳</span>
            </button>
          )}
        </label>
        {showActivateAudioContext && activateAudioContext && (
          <div class="settings-form__reload-row settings-form__checkbox-row--sm settings-form__reload-row--compact">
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
          <b>User Tunings</b>
        </legend>

        <input
          ref={fileInputRef}
          type="file"
          accept=".scl,.ascl,.json"
          multiple
          class="settings-form__hidden-file-input"
          onChange={(e) => void handleImportFiles(e)}
        />
        <input
          ref={folderInputRef}
          type="file"
          webkitdirectory="true"
          multiple
          accept=".scl,.ascl,.json"
          class="settings-form__hidden-file-input"
          onChange={(e) => void handleImportFolders(e)}
        />

        <div class="preset-actions preset-actions--library preset-actions--library-import">
          <span class="settings-form__action-group preset-actions__import-group">
            <button type="button" class="preset-action-btn" onClick={handleOpenFiles}>
              Open File(s)...
            </button>
            <button type="button" class="preset-action-btn" onClick={handleOpenFolders}>
              Import Folder(s)...
            </button>
          </span>
          <label class="settings-form__checkbox-row preset-actions__inline-checkbox">
            <input
              type="checkbox"
              checked={includeSubfolders}
              onChange={(e) => setIncludeSubfolders(e.target.checked)}
            />
            <em class="settings-form__helper-text">Include subfolders</em>
          </label>
        </div>

        {userTunings.length > 0 && (
          <label class="preset-selector-row">
            <select autoComplete="off" data-binding-menu="user" aria-label="User tunings" value={userValue} onChange={handleUserSelect}>
              <option value="">Choose a user tuning:</option>
              {orderedUserTunings.map(entry => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
            </select>
            {activeSource === "user" && onRevertUser && (
              <button type="button" class="preset-refresh-btn" onClick={onRevertUser}>
                <span class="preset-refresh-glyph">⟳</span>
              </button>
            )}
            <LibraryOrderControls id="tunings" label="User tunings" records={userTunings}
              selectedName={activeUserName} onReorder={(next) => setUserTunings(saveUserTunings(next))} />
            {activeUserName && (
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
          <ExportAllButton library={TUNING_LIBRARY} records={orderedUserTunings}
            name="user-tunings" onReport={setMessage} />
          {userTunings.length > 0 && (
            <span class="preset-actions__clear-slot">
              {confirmClear ? (
                <span class="preset-actions__confirm">
                  <em class="preset-actions__confirm-text">Clear all user tunings?</em>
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

        {showWorkspaceActions && (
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
              {canCommitModulation && (
                <button type="button" class="preset-action-btn" onClick={handleCommitModulation}>
                  Commit Modulation
                </button>
              )}
            </span>
            <span class="settings-form__action-group settings-form__action-group--tuning-export">
              <ExportButton dirty={dirtyBuffer} onExport={handleExport} onSaveAndExport={handleSaveAndExport} />
            </span>
          </div>
        )}

        <LibraryMessage message={message} />
      </fieldset>
      <PresetInfo label="Tuning name" name={settings.name} description={settings.description}
        dirty={dirtyBuffer}
        onNameChange={value => onChange?.("name", value)}
        onDescriptionChange={value => onChange?.("description", value)} />
    </>
  );
};

TuningLibrary.propTypes = {
  onChange: PropTypes.func,
  presetGroups: PropTypes.arrayOf(
    PropTypes.shape({
      name: PropTypes.string.isRequired,
      settings: PropTypes.arrayOf(
        PropTypes.shape({
          name: PropTypes.string.isRequired,
        }),
      ).isRequired,
    }),
  ).isRequired,
  settings: PropTypes.object.isRequired,
  currentModulationLibrary: PropTypes.arrayOf(PropTypes.object),
  activeSource: PropTypes.string,
  activePresetName: PropTypes.string,
  isPresetDirty: PropTypes.bool,
  showActivateAudioContext: PropTypes.bool,
  activateAudioContext: PropTypes.func,
  onLoadBuiltinTuning: PropTypes.func.isRequired,
  onLoadUserTuning: PropTypes.func.isRequired,
  onClearWorkspace: PropTypes.func,
  onRevertBuiltin: PropTypes.func,
  onRevertUser: PropTypes.func,
  canCommitModulation: PropTypes.bool,
  onCommitCurrentModulation: PropTypes.func,
  onSaveActionStateChange: PropTypes.func,
  onSaveUserTuning: PropTypes.func,
  onPrimarySaveVisibilityChange: PropTypes.func,
};

export default TuningLibrary;
