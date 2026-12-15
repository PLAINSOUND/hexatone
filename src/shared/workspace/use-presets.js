/**
 * src/hooks/use-presets.js
 *
 * Top-level preset and user-tuning state manager.
 *
 * This hook mediates between built-in tunings, user tunings, session restore,
 * dirty-state tracking, and preset switching. App uses it as the owner of
 * "which tuning is active" and "what should happen when that source changes".
 */
import { EXQUIS_LAYOUT_FIELDS, EXQUIS_PRESET_LAYOUT_FIELDS } from "../controllers/exquis-layout.js";
import { useState, useEffect, useMemo, useRef } from "preact/hooks";
import { restoresOnReload, setRestoreOnReload, subscribeRestorePreferences } from "../persistence/restore-preferences.js";
import { IO_SETTING_KEYS } from "../persistence/io-reload-policy.js";
import {
  defaultTuningRecord,
  findPresetTuningByName,
  isPresetTuningName,
  loadPresetTuning,
} from "../../hexatone_tab/preset-tunings/index.js";
import { normalizeTuningRecord, settingsToTuningRecord } from "../../hexatone_tab/tuning-record.js";
import { settingsToAbletonScala } from "../tuning/parse-scale.js";
import { loadUserTunings, upsertUserTuning } from "../../hexatone_tab/user-tunings.js";
import { normalizeTuningFilters } from "../controllers/tuning-filters.js";
import { PRESET_SKIP_KEYS, buildRegistryDefaults } from "../persistence/settings-registry.js";
import { normalizeModulationHistory } from "../tuning/modulation-runtime.js";
import { getControllerById, getControllerMpeInputPolicy } from "../controllers/registry.js";
import { CONTROLLER_PRESET_ANCHOR_CONFIGS, CONTROLLER_PRESET_ANCHOR_FIELDS,
  applyControllerPresetAnchor } from "../controllers/preset-anchors.js";
import { loadSavedAnchor, loadSavedAnchorChannel } from "../input/controller-anchor.js";
import { deriveKeyColorFlags } from "../tuning/key-colors-mode.js";
export { PRESET_SKIP_KEYS };

// Scale-related keys to clear on reset (keeps output settings)
export const SCALE_KEYS_TO_CLEAR = [
  "scale",
  "scale_import",
  "note_names",
  "note_colors",
  "key_labels",
  "fundamental",
  "reference_degree",
  "equivSteps",
  "equivInterval",
  "rSteps",
  "drSteps",
  "hexSize",
  "rotation",
  "center_degree",
  // "midiin_anchor_note" excluded — hardware setting, persists across presets
  "key_colors_mode",
  "auto_colors",
  "spectrum_colors",
  "fundamental_color",
  "name",
  "description",
  "short_description",
  "degree_filters",
];

export const clearScaleSettings = () => {
  SCALE_KEYS_TO_CLEAR.forEach((key) => sessionStorage.removeItem(key));
};

function buildBlankPresetSettings() {
  return {
    ...buildRegistryDefaults(),
    name: "",
    description: "",
    short_description: "",
    scale_import: null,
    scale: null,
    note_names: null,
    note_colors: null,
  };
}

export const findPreset = (preset) => {
  const matchedPreset = findPresetTuningByName(preset) ?? defaultTuningRecord;
  return {
    ...matchedPreset,
    scale_import: settingsToAbletonScala(matchedPreset),
  };
};

const isBuiltinPresetName = name => isPresetTuningName(name);

// Built-in records load on demand; usually they are already loaded (see
// preset-tunings/index.js), so the apply stays in the same turn as the gesture.
function withBuiltinPreset(name, apply) {
  const loaded = findPresetTuningByName(name);
  if (loaded) {
    apply(findPreset(name));
    return;
  }
  void loadPresetTuning(name).then(record => { if (record) apply(findPreset(name)); });
}

function hasRestorableWorkspace(settings = {}) {
  return Array.isArray(settings?.scale) && settings.scale.length > 0;
}

// Scale preset hexSize down on phone-sized screens, but not below 20.
// Use the display's short edge so phone landscape matches portrait behaviour.
// Window dimensions also describe split desktop windows, not just phones.
export const scaleHexSizeForScreen = (hexSize) => {
  const size = hexSize || 42;
  const shortEdge =
    typeof window === "undefined"
      ? Infinity
      : Math.min(window.screen?.width || Infinity, window.screen?.height || Infinity);
  if (shortEdge <= 600 && size > 31) {
    return Math.max(20, Math.floor(size * 0.75));
  }
  return size;
};

function sessionIntOrFallback(key, fallback) {
  if (typeof sessionStorage === "undefined") return fallback;
  const raw = sessionStorage.getItem(key);
  if (raw === null) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function sessionIntFromAliases(keys, fallback) {
  for (const key of keys) {
    const value = sessionIntOrFallback(key, null);
    if (Number.isFinite(value)) return value;
  }
  return fallback;
}

function restorePersistentAnchorFields(fallback = {}) {
  return {
    midiin_anchor_note: sessionIntFromAliases(
      ["midiin_anchor_note", "midiin_central_degree", "lumatone_center_note"],
      fallback.midiin_anchor_note ?? fallback.midiin_central_degree ?? 60,
    ),
    midiin_anchor_channel: sessionIntFromAliases(
      ["midiin_anchor_channel", "lumatone_center_channel"],
      fallback.midiin_anchor_channel ?? 1,
    ),
  };
}

const PRESET_ANCHOR_CONFIGS = CONTROLLER_PRESET_ANCHOR_CONFIGS.map((config) => ({
  ...config,
  controller: getControllerById(config.controllerId),
}));

const hasPresetAnchorFields = (settings, { noteKey, channelKey }) =>
  Number.isFinite(settings[noteKey]) || !!(channelKey && Number.isFinite(settings[channelKey]));

function hasPresetAnchor(settings = {}) {
  return PRESET_ANCHOR_CONFIGS.some(config => hasPresetAnchorFields(settings, config));
}

function getPresetAnchorConfig(settings = {}, preferredControllerId = null) {
  const hasAnchor = config => hasPresetAnchorFields(settings, config);
  const preferred = PRESET_ANCHOR_CONFIGS.find(
    config => config.controllerId === preferredControllerId && hasAnchor(config),
  );
  // A known active controller must never borrow another controller's anchor.
  if (preferredControllerId && preferredControllerId !== "auto") return preferred;
  return PRESET_ANCHOR_CONFIGS.find(hasAnchor);
}

function getAnchorFallback(settings = {}, controllerId = settings.midiin_controller_override) {
  if (!hasPresetAnchor(settings)) {
    return {
      midiin_anchor_note: settings.midiin_anchor_note ?? 60,
      midiin_anchor_channel: settings.midiin_anchor_channel ?? 1,
    };
  }

  const presetAnchorConfig = getPresetAnchorConfig(settings, controllerId);
  if (!presetAnchorConfig?.controller) {
    return {
      midiin_anchor_note: settings.midiin_anchor_note ?? 60,
      midiin_anchor_channel: settings.midiin_anchor_channel ?? 1,
    };
  }

  return {
    midiin_anchor_note: loadSavedAnchor(presetAnchorConfig.controller, settings, {
      preferStored: false,
    }),
    midiin_anchor_channel:
      loadSavedAnchorChannel(presetAnchorConfig.controller, settings, {
        preferStored: false,
      }) ?? 1,
  };
}

// HEJI anchors may be auto-derived from the current preset's tuning/labels.
// Reset them on preset load so an inferred anchor from the previous preset
// cannot survive the merge unless the incoming preset explicitly defines one.
export const mergePresetIntoSettings = (settings, preset, controllerId = settings.midiin_controller_override) => {
  const persistentAnchorFallback = getAnchorFallback(settings, controllerId);
  const restoredAnchor = restorePersistentAnchorFields(persistentAnchorFallback);
  const activePresetAnchorConfig = getPresetAnchorConfig(
    preset,
    controllerId,
  );
  // A tuning without its own anchor for the active controller uses that
  // controller's saved anchor, as the controller-prefs effect in
  // use-synth-wiring.js does right after. Taking a session value here instead
  // (often the previous tuning's anchor) marked the untouched tuning as edited.
  const activeController = controllerId && controllerId !== "auto" ? getControllerById(controllerId) : null;
  const controllerAnchor = !activePresetAnchorConfig && activeController ? persistentAnchorFallback : null;
  const presetAnchorNote =
    activePresetAnchorConfig && Number.isFinite(preset[activePresetAnchorConfig.noteKey])
      ? preset[activePresetAnchorConfig.noteKey]
      : controllerAnchor?.midiin_anchor_note ?? restoredAnchor.midiin_anchor_note;
  const presetAnchorChannel =
    activePresetAnchorConfig?.channelKey &&
    Number.isFinite(preset[activePresetAnchorConfig.channelKey])
      ? preset[activePresetAnchorConfig.channelKey]
      : controllerAnchor?.midiin_anchor_channel ?? restoredAnchor.midiin_anchor_channel;

  const clearedPresetAnchorFields = Object.fromEntries(
    PRESET_ANCHOR_CONFIGS.flatMap(({ noteKey, channelKey }) => [
      [noteKey, undefined],
      ...(channelKey ? [[channelKey, undefined]] : []),
    ]),
  );
  const presetWithoutControllerAnchors = { ...preset };
  for (const { noteKey, channelKey } of PRESET_ANCHOR_CONFIGS) {
    delete presetWithoutControllerAnchors[noteKey];
    if (channelKey) delete presetWithoutControllerAnchors[channelKey];
  }
  const incomingPresetAnchorFields = Object.fromEntries(
    PRESET_ANCHOR_CONFIGS.flatMap(({ noteKey, channelKey }) => [
      [noteKey, Number.isFinite(preset[noteKey]) ? preset[noteKey] : undefined],
      ...(channelKey
        ? [[channelKey, Number.isFinite(preset[channelKey]) ? preset[channelKey] : undefined]]
        : []),
    ]),
  );

  const keyColorFlags = deriveKeyColorFlags(preset);
  // MPE belongs to the active input controller, never to a tuning's anchor
  // metadata or legacy saved MPE flag. Auto detection is resolved by App;
  // preserve its current preference rather than treating an unknown device
  // here as a controller that forbids MPE.
  const controller = getControllerById(controllerId);
  const mpePolicy = controller ? getControllerMpeInputPolicy(controller) : null;
  const mpeInput = mpePolicy === "always" ? true
    : mpePolicy === "never" ? false : !!settings.midiin_mpe_input;

  return {
    ...settings,
    heji_anchor_ratio: "",
    heji_anchor_label: "",
    heji_anchor_root_label: "",
    heji_anchor_frequency: "",
    key_colors_mode: undefined,
    auto_colors: undefined,
    spectrum_colors: undefined,
    short_description: "",
    // A tuning that does not name its Modulation Style gets the default, not
    // the previous tuning's.
    modulation_style: "fixed_do",
    modulation_library: null,
    // A tuning's filters never carry over into the next tuning.
    degree_filters: [],
    ...clearedPresetAnchorFields,
    ...Object.fromEntries(EXQUIS_PRESET_LAYOUT_FIELDS.map(key => [key, undefined])),
    ...presetWithoutControllerAnchors,
    ...keyColorFlags,
    ...Object.fromEntries(EXQUIS_LAYOUT_FIELDS.map(key => [key, settings[key]])),
    midiin_mpe_input: mpeInput,
    midiin_anchor_note: presetAnchorNote,
    midiin_anchor_channel: presetAnchorChannel,
    ...incomingPresetAnchorFields,
    controller_virtual_anchor_x: null,
    controller_virtual_anchor_y: null,
  };
};

export function mergeRestoredPresetIntoSettings(settings, preset, controllerId = settings.midiin_controller_override) {
  const merged = mergePresetIntoSettings(settings, preset, controllerId);
  for (const key of IO_SETTING_KEYS) {
    if (key in settings) merged[key] = settings[key];
    else delete merged[key];
  }
  // Restore I/O must not undo explicit tuning anchors with stale session values.
  const config = getPresetAnchorConfig(preset, controllerId);
  return config ? { ...merged, ...applyControllerPresetAnchor(merged, config.controllerId) } : merged;
}

// A snapshot is compared with the controller it was taken with. Otherwise a
// controller detected after a reload restore (MIDI connects later) adds its
// anchor fields to the comparison and marks the untouched tuning as edited.
// Key order differs between records built from settings and records patched
// in place, so snapshots compare records with sorted keys.
const stableJson = (value) => JSON.stringify(value, (_key, item) => (
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
    : item
));

export const snapshotOf = (s, modulationLibrary = [], controllerId) => {
  return {
    controllerId,
    tuningRecord: stableJson(
      settingsToTuningRecord(s, {
        modulation_library: modulationLibrary,
      }, { controllerId }),
    ),
    modulationLibrary: JSON.stringify(
      normalizeModulationHistory(modulationLibrary, { zeroCounts: true }),
    ),
  };
};

export const isDirty = (snap, s, modulationLibrary = [], currentControllerId) => {
  if (!snap) return false;
  const controllerId = Object.hasOwn(snap, "controllerId") ? snap.controllerId : currentControllerId;
  if (
    stableJson(
      settingsToTuningRecord(s, {
        modulation_library: modulationLibrary,
      }, { controllerId }),
    ) !== snap.tuningRecord
  )
    return true;
  return (
    JSON.stringify(normalizeModulationHistory(modulationLibrary, { zeroCounts: true })) !==
    snap.modulationLibrary
  );
};

const RESTORED_PRESET_PAYLOAD_KEY = "hexatone_restored_preset_payload";

function schedulePresetRuntimeReset(callback) {
  if (typeof callback !== "function") return;
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => callback());
    return;
  }
  setTimeout(() => callback(), 0);
}

const RESTORABLE_INPUT_RUNTIME_KEYS = [
  "midiin_controller_override",
  "midiin_mapping_target",
  "midi_passthrough",
  "midiin_mpe_input",
  "midiin_bend_flip",
  "midiin_bend_range",
  "midiin_scale_bend_range",
  "midiin_steps_per_channel",
  "midiin_channel_legacy",
  "midiin_pitchbend_mode",
  "midiin_pressure_mode",
  "wheel_to_recent",
  "wheel_scale_aware",
  "midi_wheel_semitones",
  "linnstrument_pitch_bend_mode",
  "linnstrument_pitch_bend_shape",
  "linnstrument_x_spike_reduction",
  "linnstrument_x_input_smoothing",
  "linnstrument_channel_allocation",
  "hakenaudio_x_glide_shaping",
  "hakenaudio_x_glide_mode",
  "hakenaudio_glide_flip_cc",
  "hakenaudio_pressure_velocity",
  "hakenaudio_note_off_delay",
  "hakenaudio_raster_throttle_ms",
  "hakenaudio_raster_stability",
  "hakenaudio_raster_filter_mode",
  "hakenaudio_raster_filter",
  "hakenaudio_apply_raster_in_pitch_bending",
  "hakenaudio_shape_x_glide_to_raster",
];

function buildRestorablePresetPayload(source, appliedSettings, savedLibrary = []) {
  if (!source || !appliedSettings) return null;
  const canonicalPreset =
    settingsToTuningRecord(appliedSettings, {
      modulation_library: savedLibrary,
    }) ??
    normalizeTuningRecord(
      {
        ...appliedSettings,
        modulation_library: normalizeModulationHistory(savedLibrary, { zeroCounts: true }),
      },
      { allowEmptyScale: true },
    );
  if (!canonicalPreset) return null;
  for (const key of RESTORABLE_INPUT_RUNTIME_KEYS) {
    if (appliedSettings[key] !== undefined) {
      canonicalPreset[key] = appliedSettings[key];
    }
  }
  return {
    source,
    name: canonicalPreset.name ?? null,
    preset: canonicalPreset,
  };
}

function writeRestorablePresetPayload(source, appliedSettings, savedLibrary = []) {
  const payload = buildRestorablePresetPayload(source, appliedSettings, savedLibrary);
  if (!payload) {
    clearRestorablePresetPayload();
    return;
  }
  const raw = JSON.stringify(payload);
  sessionStorage.setItem(RESTORED_PRESET_PAYLOAD_KEY, raw);
  if (restoresOnReload("tunings")) localStorage.setItem(RESTORED_PRESET_PAYLOAD_KEY, raw);
}

function readRestorablePresetPayload(storage) {
  const raw = storage.getItem(RESTORED_PRESET_PAYLOAD_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    storage.removeItem(RESTORED_PRESET_PAYLOAD_KEY);
    return null;
  }
}

function clearRestorablePresetPayload() {
  localStorage.removeItem(RESTORED_PRESET_PAYLOAD_KEY);
  sessionStorage.removeItem(RESTORED_PRESET_PAYLOAD_KEY);
}

function adjustPresetForRestore(preset = {}) {
  return {
    ...preset,
    hexSize: scaleHexSizeForScreen(preset.hexSize),
  };
}

/**
 * Manages preset state: active preset identity, dirty detection, and all
 * load/revert operations. Persists the active preset selection to sessionStorage
 * so it survives page refresh (when persistOnReload is enabled).
 *
 * @param {object}   settings         - Current app settings (initial value read on mount)
 * @param {function} setSettings      - Settings updater from useQuery
 * @param {object}   options
 * @param {object}   options.synthRef - Ref to the live synth (for prepare() on preset load)
 * @param {function} options.getActiveControllerId - Current resolved input identity, including Auto Detect
 * @param {function} options.onUserInteraction - Called to mark the user as having interacted
 * @param {function} options.bumpImportCount - Bumps the scale reset token so TuneCell preview UI clears
 * @param {function} options.bumpPresetRuntimeReset - Forces a full musical-surface rebuild/reset
 *                                                    for sidebar preset refresh actions
 *                                               (required to start AudioContext)
 * @returns {{ activeSource, activePresetName, isPresetDirty,
 *             persistOnReload, setPersistOnReload,
 *             presetChanged, onLoadCustomPreset, onClearUserPresets,
 *             onRevertBuiltin, onRevertUser }}
 */
const usePresets = (
  settings,
  setSettings,
  {
    synthRef,
    getActiveControllerId,
    onUserInteraction,
    bumpImportCount,
    bumpPresetRuntimeReset,
    currentModulationLibrary,
    setPresetModulationLibrary,
    onPresetModulationLibraryLoaded,
  },
) => {
  const persistenceControllerId = getActiveControllerId?.() ?? settings.midiin_controller_override;
  const [activeSource, setActiveSource] = useState(null);
  const [activePresetName, setActivePresetName] = useState(null);
  const [restoredOnMount, setRestoredOnMount] = useState(false);
  // Snapshot stored in state so updating it triggers a re-render and
  // isPresetDirty recalculates correctly.
  const [savedPresetSnapshot, setSavedPresetSnapshot] = useState(null);
  // The Tunings choice in Restore on Reload (on by default).
  const [persistOnReload, setPersistOnReloadState] = useState(() => restoresOnReload("tunings"));
  const selectionRef = useRef({});
  selectionRef.current = { activeSource, activePresetName };
  useEffect(() => subscribeRestorePreferences(({ id, enabled }) => {
    if (id !== "tunings") return;
    const { activeSource: source, activePresetName: name } = selectionRef.current;
    const selected = enabled && readRestorablePresetPayload(sessionStorage);
    if (selected && selected.source === source && selected.name === name)
      localStorage.setItem(RESTORED_PRESET_PAYLOAD_KEY, JSON.stringify(selected));
    else localStorage.removeItem(RESTORED_PRESET_PAYLOAD_KEY);
    setPersistOnReloadState(enabled);
  }), []);
  const setPersistOnReload = (value) => setRestoreOnReload("tunings", value);

  // Prefer this tab on reload. A newly launched tab can recover the same
  // selection and workspace from the opt-in persistent copy.
  useEffect(() => {
    if (!persistOnReload) return;
    // An explicitly opened tuning link takes precedence over an older local selection.
    if (new URLSearchParams(location.search).has("scale") &&
      performance.getEntriesByType?.("navigation")[0]?.type !== "reload") return;

    const sessionSource = sessionStorage.getItem("hexatone_preset_source");
    const savedPayload = readRestorablePresetPayload(sessionSource ? sessionStorage : localStorage);
    const savedSource = sessionSource ?? savedPayload?.source;
    const savedName = sessionSource ? sessionStorage.getItem("hexatone_preset_name") : savedPayload?.name;
    if (!sessionSource && savedSource && savedName) {
      sessionStorage.setItem("hexatone_preset_source", savedSource);
      sessionStorage.setItem("hexatone_preset_name", savedName);
      sessionStorage.setItem(RESTORED_PRESET_PAYLOAD_KEY, JSON.stringify(savedPayload));
    }

    if (!savedSource) {
      const currentScale = settings?.scale;
      const currentName = String(settings?.name ?? "").trim();
      if (Array.isArray(currentScale) && currentScale.length && !isBuiltinPresetName(currentName)) {
        setActiveSource("user");
        setActivePresetName(null);
        setSavedPresetSnapshot(null);
      }
      return;
    }
    if (savedSource === "user" && !savedName) {
      setActiveSource("user");
      setActivePresetName(null);
      setSavedPresetSnapshot(null);
      return;
    }
    if (!savedName) return;

    const libraryPreset = savedSource === "builtin" ? findPresetTuningByName(savedName)
      : savedSource === "user" ? loadUserTunings().find(preset => preset.name === savedName) : null;
    const payload = savedPayload?.source === savedSource && savedPayload.name === savedName
      ? savedPayload.preset : null;
    const preset = payload ?? (savedSource === "builtin" && libraryPreset ? findPreset(savedName) : libraryPreset);
    if (!preset) {
      if (hasRestorableWorkspace(settings)) setActiveSource("user");
      return;
    }

    // Restore the workspace and its library identity together. Audio activation
    // has its own gesture gate and must never replay an older tuning selection.
    setRestoredOnMount(true);
    setActiveSource(libraryPreset ? savedSource : "user");
    setActivePresetName(libraryPreset ? savedName : null);
    const merged = mergeRestoredPresetIntoSettings(settings, adjustPresetForRestore(preset), getActiveControllerId?.());
    const savedLibrary = normalizeModulationHistory(preset.modulation_library, { zeroCounts: true });
    if (sessionSource && libraryPreset && !localStorage.getItem(RESTORED_PRESET_PAYLOAD_KEY))
      writeRestorablePresetPayload(savedSource, merged, savedLibrary);
    setPresetModulationLibrary(savedLibrary);
    onPresetModulationLibraryLoaded?.(savedLibrary);
    // The restored copy may hold filters the library tuning lacks (a built-in
    // tuning's unsaved filters); compare with the library's own list.
    const librarySnapshot = libraryPreset && snapshotOf(
      { ...merged, degree_filters: normalizeTuningFilters(libraryPreset.degree_filters) },
      savedLibrary, persistenceControllerId);
    setSavedPresetSnapshot(librarySnapshot || null);
    bumpImportCount?.();
    setSettings(() => merged, { updateUrl: false });
    schedulePresetRuntimeReset(bumpPresetRuntimeReset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Mount-only: restores session preset on initial load; re-running on settings change would override user edits

  const applyBuiltinPreset = (presetData) => {
    if (!presetData) return;
    const presetName = presetData.name;
    setRestoredOnMount(false);
    setActiveSource("builtin");
    setActivePresetName(presetName);
    sessionStorage.setItem("hexatone_preset_source", "builtin");
    sessionStorage.setItem("hexatone_preset_name", presetName);
    const adjustedPreset = adjustPresetForRestore(presetData);
    const merged = mergePresetIntoSettings(settings, adjustedPreset, getActiveControllerId?.());
    bumpImportCount?.();
    const savedLibrary = normalizeModulationHistory(presetData.modulation_library, {
      zeroCounts: true,
    });
    setPresetModulationLibrary(savedLibrary);
    onPresetModulationLibraryLoaded?.(savedLibrary);
    setSavedPresetSnapshot(snapshotOf(merged, savedLibrary, persistenceControllerId));
    writeRestorablePresetPayload("builtin", merged, savedLibrary);
    setSettings(() => merged);
    schedulePresetRuntimeReset(bumpPresetRuntimeReset);
    synthRef.current?.prepare?.();
  };

  const presetChanged = async (e) => {
    const presetName = e.target.value;
    if (!presetName) return;
    // Mark user interaction immediately so sample/audio warmup can begin in the
    // current gesture turn, but do not await prepare() here — iOS select
    // controls can lose the first committed value if the handler blocks before
    // the controlled value/state update lands.
    onUserInteraction();
    withBuiltinPreset(presetName, applyBuiltinPreset);
  };

  const onLoadBuiltinPreset = (preset) => {
    onUserInteraction();
    // Menu and binding entries carry only the name; full records apply as given.
    if (Array.isArray(preset?.scale)) applyBuiltinPreset(preset);
    else if (preset?.name) withBuiltinPreset(preset.name, applyBuiltinPreset);
  };

  // Saving the current workspace is not a preset load. In particular, do not
  // reset controller maps, held notes, modulation, or the learned anchor.
  const onSaveCustomPreset = (preset) => {
    const savedAnchors = Object.fromEntries([...CONTROLLER_PRESET_ANCHOR_FIELDS, ...EXQUIS_PRESET_LAYOUT_FIELDS]
      .filter(key => Number.isFinite(preset[key])).map(key => [key, preset[key]]));
    const savedSettings = { ...settings, ...savedAnchors, name: preset.name };
    setActiveSource("user");
    setActivePresetName(preset.name);
    setRestoredOnMount(false);
    sessionStorage.setItem("hexatone_preset_source", "user");
    sessionStorage.setItem("hexatone_preset_name", preset.name);
    setSavedPresetSnapshot(snapshotOf(savedSettings, currentModulationLibrary, persistenceControllerId));
    writeRestorablePresetPayload("user", savedSettings, currentModulationLibrary);
    // Adopt the saved metadata without reloading the tuning or overriding live preferences.
    if (settings.name !== preset.name || Object.entries(savedAnchors)
      .some(([key, value]) => settings[key] !== value)) {
      setSettings((current) => ({ ...current, ...savedAnchors, name: preset.name }));
    }
  };

  const onLoadCustomPreset = (preset) => {
    onUserInteraction();
    setRestoredOnMount(false);
    setActiveSource("user");
    setActivePresetName(preset.name || null);
    sessionStorage.setItem("hexatone_preset_source", "user");
    if (preset.name) {
      sessionStorage.setItem("hexatone_preset_name", preset.name);
    } else {
      sessionStorage.removeItem("hexatone_preset_name");
    }
    const adjustedPreset = adjustPresetForRestore(preset);
    const merged = mergePresetIntoSettings(settings, adjustedPreset, getActiveControllerId?.());
    bumpImportCount?.();
    const savedLibrary = normalizeModulationHistory(preset.modulation_library, {
      zeroCounts: true,
    });
    setPresetModulationLibrary(savedLibrary);
    onPresetModulationLibraryLoaded?.(savedLibrary);
    setSavedPresetSnapshot(snapshotOf(merged, savedLibrary, persistenceControllerId));
    writeRestorablePresetPayload("user", merged, savedLibrary);
    setSettings(() => merged);
    schedulePresetRuntimeReset(bumpPresetRuntimeReset);
  };

  const onClearUserPresets = () => {
    const remaining = loadUserTunings();
    setActiveSource(null);
    setActivePresetName(null);
    setPresetModulationLibrary([]);
    onPresetModulationLibraryLoaded?.([]);
    sessionStorage.removeItem("hexatone_preset_source");
    sessionStorage.removeItem("hexatone_preset_name");
    clearRestorablePresetPayload();

    if (remaining.length > 0) {
      // Load the first remaining preset after the deleted one(s)
      const preset = remaining[0];
      setActiveSource("user");
      setActivePresetName(preset.name);
      sessionStorage.setItem("hexatone_preset_source", "user");
      sessionStorage.setItem("hexatone_preset_name", preset.name);
      const merged = mergePresetIntoSettings(settings, preset, getActiveControllerId?.());
      const savedLibrary = normalizeModulationHistory(preset.modulation_library, {
        zeroCounts: true,
      });
      setPresetModulationLibrary(savedLibrary);
      onPresetModulationLibraryLoaded?.(savedLibrary);
      setSavedPresetSnapshot(snapshotOf(merged, savedLibrary, persistenceControllerId));
      writeRestorablePresetPayload("user", merged, savedLibrary);
      setSettings(() => merged);
    } else {
      // No user presets remain — return to the blank Hexatone state while
      // preserving runtime/device settings from the current session.
      clearScaleSettings();
      clearRestorablePresetPayload();
      const merged = mergePresetIntoSettings(settings, buildBlankPresetSettings(), getActiveControllerId?.());
      setSavedPresetSnapshot(null);
      bumpImportCount?.();
      setSettings(() => merged);
      schedulePresetRuntimeReset(bumpPresetRuntimeReset);
      synthRef.current?.prepare?.();
    }
  };

  const onRevertBuiltin = () => {
    onUserInteraction();
    setRestoredOnMount(false);
    if (activePresetName) withBuiltinPreset(activePresetName, (presetData) => {
      const adjustedPreset = {
        ...adjustPresetForRestore(presetData),
      };
      const merged = mergePresetIntoSettings(settings, adjustedPreset, getActiveControllerId?.());
      bumpImportCount?.();
      const savedLibrary = normalizeModulationHistory(presetData.modulation_library, {
        zeroCounts: true,
      });
      setPresetModulationLibrary(savedLibrary);
      onPresetModulationLibraryLoaded?.(savedLibrary);
      setSavedPresetSnapshot(snapshotOf(merged, savedLibrary, persistenceControllerId));
      writeRestorablePresetPayload("builtin", merged, savedLibrary);
      setSettings(() => merged);
      schedulePresetRuntimeReset(bumpPresetRuntimeReset);
    });
  };

  const onRevertUser = () => {
    onUserInteraction();
    setRestoredOnMount(false);
    if (activePresetName) {
      const saved = loadUserTunings().find((p) => p.name === activePresetName);
      if (saved) {
        const adjustedPreset = adjustPresetForRestore(saved);
        const merged = mergePresetIntoSettings(settings, adjustedPreset, getActiveControllerId?.());
        bumpImportCount?.();
        const savedLibrary = normalizeModulationHistory(saved.modulation_library, {
          zeroCounts: true,
        });
        setPresetModulationLibrary(savedLibrary);
        onPresetModulationLibraryLoaded?.(savedLibrary);
        setSavedPresetSnapshot(snapshotOf(merged, savedLibrary, persistenceControllerId));
        writeRestorablePresetPayload("user", merged, savedLibrary);
        setSettings(() => merged);
        schedulePresetRuntimeReset(bumpPresetRuntimeReset);
      }
    }
  };

  // Called by useSettingsChange when scale_divide fires — the user has
  // generated a new scale that is no longer tied to any loaded preset.
  const onUserScaleEdit = (name) => {
    clearRestorablePresetPayload();
    setActiveSource("user");
    setRestoredOnMount(false);
    setActivePresetName(name || null);
    sessionStorage.setItem("hexatone_preset_source", "user");
    if (name) {
      sessionStorage.setItem("hexatone_preset_name", name);
    } else {
      sessionStorage.removeItem("hexatone_preset_name");
    }
    setSavedPresetSnapshot(null);
  };

  // Saving a filter writes it into the working tuning. In a saved user tuning
  // it also goes straight into that tuning's library entry, as a committed
  // modulation route does, so the filter is kept without saving other edits.
  // In a built-in tuning the tuning shows as changed until it is saved.
  const onSaveTuningFilters = (filters) => {
    const degree_filters = normalizeTuningFilters(filters);
    setSettings((current) => ({ ...current, degree_filters }), { updateUrl: false });
    if (!activeSource || !activePresetName) return;
    // A reload restores the tuning as last loaded, so it must carry the filters too.
    for (const storage of [sessionStorage, localStorage]) {
      const payload = readRestorablePresetPayload(storage);
      if (payload?.source !== activeSource || payload.name !== activePresetName || !payload.preset) continue;
      payload.preset = { ...payload.preset, degree_filters };
      storage.setItem(RESTORED_PRESET_PAYLOAD_KEY, JSON.stringify(payload));
    }
    if (activeSource !== "user") return;
    const library = loadUserTunings();
    const saved = library.find((entry) => entry.name === activePresetName);
    if (!saved) return;
    upsertUserTuning({ ...saved, degree_filters }, library);
    setSavedPresetSnapshot((snapshot) => {
      if (!snapshot) return snapshot;
      const record = normalizeTuningRecord({ ...JSON.parse(snapshot.tuningRecord), degree_filters });
      return record ? { ...snapshot, tuningRecord: stableJson(record) } : snapshot;
    });
  };

  const isPresetDirty = useMemo(
    () => isDirty(savedPresetSnapshot, settings, currentModulationLibrary, persistenceControllerId),
    [savedPresetSnapshot, settings, currentModulationLibrary, persistenceControllerId],
  );

  return {
    activeSource,
    activePresetName,
    restoredOnMount,
    isPresetDirty,
    persistOnReload,
    setPersistOnReload,
    presetChanged,
    onLoadBuiltinPreset,
    onLoadCustomPreset,
    onSaveCustomPreset,
    onClearUserPresets,
    onRevertBuiltin,
    onRevertUser,
    onUserScaleEdit,
    onSaveTuningFilters,
  };
};

export default usePresets;
