/* eslint-disable no-console */
/**
 * input/controller-anchor.js
 *
 * Single source of truth for loading and saving per-controller hardware
 * preferences from/to localStorage.
 *
 * ## Two classes of persistent controller preference:
 *
 *   Per-controller  — keyed as `${controller.id}_${key}` in localStorage.
 *                     Different controllers can have different values.
 *                     Defined in settings-registry.js with `perController: true`.
 *                     Examples: midiin_mpe_input, linnstrument_channel_allocation.
 *
 *   Cross-controller — keyed as plain `key` in localStorage.
 *                     One value shared across all controllers.
 *                     Defined in settings-registry.js with `perController: false`.
 *                     Example: degree_filter.
 *
 * ## Special anchor keys (not in the registry):
 *
 *   `${controller.id}_anchor`         — physical MIDI note number (int)
 *   `${controller.id}_anchor_channel` — MIDI channel for channel-aware
 *                                       controllers such as Lumatone (int)
 *
 *   These predate the registry and use controller-specific fallback logic
 *   (controller.anchorDefault, controller.anchorChannelDefault), so they
 *   are handled by dedicated functions below rather than the generic helpers.
 *
 * ## Adding a new per-controller preference:
 *
 *   1. Add an entry to SETTINGS_REGISTRY in persistence/settings-registry.js
 *      with tier: 'local' and perController: true (or false for cross-controller).
 *   2. That's it — loadControllerPrefs() / saveControllerPref() pick it up
 *      automatically. No changes needed here.
 */

import { applyControllerPresetAnchor } from "../controllers/preset-anchors.js";
import {
  PER_CONTROLLER_ENTRIES,
  CROSS_CONTROLLER_ENTRIES,
} from "../persistence/settings-registry.js";
import {
  CONTROLLER_REGISTRY,
  controllerRequiresMpeInput,
  getControllerMpeInputPolicy,
} from "../controllers/registry.js";

const BEND_RANGE_DEFAULT = PER_CONTROLLER_ENTRIES.find(entry => entry.key === "midiin_bend_range")?.default;

const MODE_SCOPED_URL_PREFS = [
  {
    key: "midi_passthrough",
    type: "bool",
    default: false,
  },
  {
    key: "midiin_mapping_target",
    type: "string",
    default: "hex_layout",
  },
];

function isModeAwareController(controller) {
  return !!controller?.modes && typeof controller?.resolveMode === "function";
}

function getModeStorageKey(controller) {
  return `${controller.id}__active_mode`;
}

function getModeScopedStorageKey(controller, modeKey, key) {
  return `${controller.id}__${modeKey}__${key}`;
}

function getLegacyStorageKey(controller, key) {
  return `${controller.id}_${key}`;
}

export function clearControllerProfiles(storage) {
  const keys = [...PER_CONTROLLER_ENTRIES, ...MODE_SCOPED_URL_PREFS].map(entry => entry.key);
  keys.push("anchor", "anchor_channel");
  for (const controller of CONTROLLER_REGISTRY) {
    storage.removeItem(getModeStorageKey(controller));
    for (const key of keys) {
      storage.removeItem(getLegacyStorageKey(controller, key));
      for (const mode of Object.keys(controller.modes ?? {}))
        storage.removeItem(getModeScopedStorageKey(controller, mode, key));
    }
  }
}

function hasStoredControllerPref(controller, modeKey, key) {
  if (isModeAwareController(controller) &&
      localStorage.getItem(getModeScopedStorageKey(controller, modeKey, key)) !== null) return true;
  return localStorage.getItem(getLegacyStorageKey(controller, key)) !== null;
}

function getModeDefault(controller, modeKey, key) {
  return controller?.modes?.[modeKey]?.defaultPrefs?.[key];
}

function getForcedControllerPrefValue(controller, key) {
  if (key === "midiin_mpe_input") {
    const policy = getControllerMpeInputPolicy(controller);
    if (policy === "always") return true;
    if (policy === "never") return false;
  }
  if (key === "midi_passthrough" && controller?.id === "hakenaudio") {
    return false;
  }
  return undefined;
}

export function getControllerMode(
  controller,
  settings = null,
  overrides = null,
  { preferStored = true } = {},
) {
  if (!isModeAwareController(controller)) return "default";

  const merged = { ...(settings || {}), ...(overrides || {}) };
  if (!preferStored) {
    const resolved = controller.resolveMode(merged);
    if (resolved && controller.modes[resolved]) return resolved;
  }

  const stored = localStorage.getItem(getModeStorageKey(controller));
  if (preferStored && stored && controller.modes[stored]) return stored;

  // No stored mode — try resolving from live settings before falling back
  // to defaultMode. This handles first-connect where the stored mode is absent
  // but the current settings already indicate a non-default mode (e.g.
  // midi_passthrough: true → bypass).
  const resolved = controller.resolveMode(merged);
  if (resolved && controller.modes[resolved]) return resolved;

  if (controller.defaultMode && controller.modes[controller.defaultMode]) {
    return controller.defaultMode;
  }

  return Object.keys(controller.modes)[0] ?? "default";
}

export function saveControllerMode(controller, modeKey) {
  if (!isModeAwareController(controller)) return;
  if (!modeKey || !controller.modes?.[modeKey]) return;
  localStorage.setItem(getModeStorageKey(controller), modeKey);
}

// ── Generic registry-driven load/save ─────────────────────────────────────────

// A controller's own MPE input zone before the player has set one: its
// preferred zone (LinnStrument: manager Off, 1–16) or its member bounds.
function controllerZoneDefault(controller, key) {
  const zone = controller?.mpeInputZoneDefault;
  const bounds = controller?.mpeMemberChannelBounds;
  if (key === "midiin_mpe_input_manager_ch") return zone?.manager;
  if (key === "midiin_mpe_lo_ch") return zone?.lo ?? bounds?.defaultLo ?? bounds?.min;
  if (key === "midiin_mpe_hi_ch") return zone?.hi ?? bounds?.defaultHi ?? bounds?.max;
  return undefined;
}

/**
 * Parse a raw localStorage string value according to a registry entry type.
 *
 * @param {string} raw     Raw string from localStorage
 * @param {string} type    Registry type: 'bool', 'int', 'float', 'string'
 * @returns {*}
 */
function parseLocalValue(raw, type) {
  if (raw === null || raw === undefined) return undefined;
  switch (type) {
    case "bool":
      return raw === "true";
    case "int":
      return parseInt(raw, 10);
    case "float":
      return parseFloat(raw);
    default:
      return raw; // string
  }
}

/**
 * Load all local-tier preferences for a controller and return a settings
 * update object ready to be merged into app settings.
 *
 * Per-controller prefs: read from `${controller.id}_${key}`.
 *   Falls back to the registry default if never saved.
 *   Special case for midiin_mpe_input: falls back to controller MPE input policy
 *   rather than the registry default, so "always" controllers default on and
 *   "never" controllers default off.
 *
 * Cross-controller prefs: read from plain `key`.
 *   Falls back to a controller mode default when supplied, then the registry
 *   default. A saved shared value still wins across all controllers.
 *
 * @param {object} controller  Registry entry (must have .id)
 * @param {object|null} settings
 * @param {object} [opts]
 * @param {boolean} [opts.preferStored=true]  When false, resolve mode from live
 *   settings rather than stored active mode (use when settings is authoritative).
 * @returns {object}  Partial settings update
 */
export function loadControllerPrefs(controller, settings = null, { preferStored = true } = {}) {
  const update = {};
  const stored = new Set();
  const modeKey = getControllerMode(controller, settings, null, { preferStored });

  for (const entry of [...PER_CONTROLLER_ENTRIES, ...MODE_SCOPED_URL_PREFS]) {
    const raw = isModeAwareController(controller)
      ? (localStorage.getItem(getModeScopedStorageKey(controller, modeKey, entry.key)) ??
        localStorage.getItem(getLegacyStorageKey(controller, entry.key)))
      : localStorage.getItem(getLegacyStorageKey(controller, entry.key));
    const forcedValue = getForcedControllerPrefValue(controller, entry.key);

    if (forcedValue !== undefined) {
      update[entry.key] = forcedValue;
    } else if (raw !== null) {
      update[entry.key] = parseLocalValue(raw, entry.type);
      stored.add(entry.key);
    } else {
      const modeDefault = getModeDefault(controller, modeKey, entry.key);
      // First-connect fallbacks: use device capability rather than registry default
      // when nothing has been explicitly saved for this controller yet.
      const zoneDefault = controllerZoneDefault(controller, entry.key);
      if (modeDefault !== undefined) {
        update[entry.key] = modeDefault;
      } else if (zoneDefault !== undefined) {
        update[entry.key] = zoneDefault;
      } else if (entry.key === "midiin_mpe_input") {
        update[entry.key] = controllerRequiresMpeInput(controller);
      } else if (entry.key === "midi_passthrough" && controller.id === "hakenaudio") {
        update[entry.key] = false;
      } else if (entry.key === "midi_passthrough") {
        update[entry.key] = !!controller.passthroughDefault;
      } else {
        update[entry.key] = entry.default;
      }
    }
    if (forcedValue !== undefined) {
      update[entry.key] = forcedValue;
    }
  }
  // Before Custom Pitch Bending Interval existed, MPE bends always used the
  // saved interval. A player who set one keeps it until they untick Custom.
  if (!stored.has("midiin_custom_bend_interval") && stored.has("midiin_bend_range") &&
      getControllerMpeInputPolicy(controller) !== "never" &&
      update.midiin_bend_range !== BEND_RANGE_DEFAULT) {
    update.midiin_custom_bend_interval = true;
  }

  for (const entry of CROSS_CONTROLLER_ENTRIES) {
    const raw = localStorage.getItem(entry.key);
    if (raw !== null) {
      update[entry.key] = parseLocalValue(raw, entry.type);
    } else {
      const modeDefault = getModeDefault(controller, modeKey, entry.key);
      update[entry.key] = modeDefault !== undefined ? modeDefault : entry.default;
    }
  }

  return update;
}

/**
 * Save a single local-tier preference to localStorage.
 *
 * For per-controller keys: stores as `${controller.id}_${key}`.
 * For cross-controller keys: stores as plain `key`.
 *
 * If `key` is not found in the local-tier registry, logs a warning and no-ops.
 *
 * @param {object|null} controller  Registry entry (required for per-controller keys)
 * @param {string}      key         Settings key (must be a local-tier registry entry)
 * @param {*}           value       Value to save
 */
export function saveControllerPref(controller, key, value, settings = null, overrides = null) {
  const perEntry = [...PER_CONTROLLER_ENTRIES, ...MODE_SCOPED_URL_PREFS].find((e) => e.key === key);
  if (perEntry) {
    if (!controller) {
      console.warn(`saveControllerPref: no controller for per-controller key "${key}"`);
      return;
    }
    const modeKey = getControllerMode(controller, settings, overrides, { preferStored: false });
    if (isModeAwareController(controller)) {
      localStorage.setItem(getModeScopedStorageKey(controller, modeKey, key), String(value));
      saveControllerMode(controller, modeKey);
    } else {
      localStorage.setItem(getLegacyStorageKey(controller, key), String(value));
    }
    return;
  }
  const crossEntry = CROSS_CONTROLLER_ENTRIES.find((e) => e.key === key);
  if (crossEntry) {
    localStorage.setItem(key, String(value));
    return;
  }
  console.warn(`saveControllerPref: key "${key}" is not a local-tier registry entry`);
}

// ── Anchor note / channel (special — not in the registry) ─────────────────────

/**
 * Load the saved anchor note for a controller from localStorage.
 * Falls back to `controller.anchorDefault` if no value has been saved.
 *
 * @param {object} controller  Registry entry (must have .id and .anchorDefault)
 * @param {object|null} settings
 * @param {object} [opts]
 * @param {boolean} [opts.preferStored=true]  When false, resolve mode from live
 *   settings rather than stored active mode.
 * @returns {number}
 */
export function loadSavedAnchor(controller, settings = null, { preferStored = true } = {}) {
  const modeKey = getControllerMode(controller, settings, null, { preferStored });
  if (controller?.id === "lumatone" && modeKey === "bypass") return 60;
  const raw = isModeAwareController(controller)
    ? (localStorage.getItem(getModeScopedStorageKey(controller, modeKey, "anchor")) ??
      localStorage.getItem(getLegacyStorageKey(controller, "anchor")))
    : localStorage.getItem(getLegacyStorageKey(controller, "anchor"));
  if (raw !== null) return parseInt(raw, 10);
  return getModeDefault(controller, modeKey, "anchorNote") ?? controller.anchorDefault;
}

// Looked up on use, not at import, so modules that mock the registry still load.
const genericKeyboard = () => CONTROLLER_REGISTRY.find(controller => controller.id === "generic");

export function saveGenericKeyboardAnchor(note) {
  saveAnchor(genericKeyboard(), note);
}

export function loadGenericKeyboardAnchor() {
  const controller = genericKeyboard();
  const note = loadSavedAnchor(controller);
  return Number.isInteger(note) && note >= 0 && note <= 127 ? note : controller.anchorDefault;
}

/**
 * Load the saved anchor channel for a channel-aware controller (e.g. Lumatone).
 * Returns null for single-channel controllers (no anchorChannelDefault).
 *
 * @param {object} controller
 * @param {object|null} settings
 * @param {object} [opts]
 * @param {boolean} [opts.preferStored=true]  When false, resolve mode from live
 *   settings rather than stored active mode.
 * @returns {number|null}
 */
export function loadSavedAnchorChannel(controller, settings = null, { preferStored = true } = {}) {
  if (controller.anchorChannelDefault == null) return null;
  const modeKey = getControllerMode(controller, settings, null, { preferStored });
  const raw = isModeAwareController(controller)
    ? (localStorage.getItem(getModeScopedStorageKey(controller, modeKey, "anchor_channel")) ??
      localStorage.getItem(getLegacyStorageKey(controller, "anchor_channel")))
    : localStorage.getItem(getLegacyStorageKey(controller, "anchor_channel"));
  if (raw !== null) return parseInt(raw, 10);
  return getModeDefault(controller, modeKey, "anchorChannel") ?? controller.anchorChannelDefault;
}

/**
 * Save an anchor note for a controller to localStorage.
 *
 * @param {object} controller
 * @param {number} note
 */
export function saveAnchor(controller, note, settings = null, overrides = null) {
  const modeKey = getControllerMode(controller, settings, overrides, { preferStored: false });
  const storedNote = controller?.id === "lumatone" && modeKey === "bypass" ? 60 : note;
  if (isModeAwareController(controller)) {
    localStorage.setItem(
      getModeScopedStorageKey(controller, modeKey, "anchor"),
      String(storedNote),
    );
    saveControllerMode(controller, modeKey);
    return;
  }
  localStorage.setItem(getLegacyStorageKey(controller, "anchor"), String(storedNote));
}

/**
 * Save an anchor channel for a channel-aware controller.
 * No-op for single-channel controllers.
 *
 * @param {object} controller
 * @param {number} channel
 */
export function saveAnchorChannel(controller, channel, settings = null, overrides = null) {
  if (controller.anchorChannelDefault == null) return;
  const modeKey = getControllerMode(controller, settings, overrides, { preferStored: false });
  if (isModeAwareController(controller)) {
    localStorage.setItem(
      getModeScopedStorageKey(controller, modeKey, "anchor_channel"),
      String(channel),
    );
    saveControllerMode(controller, modeKey);
    return;
  }
  localStorage.setItem(getLegacyStorageKey(controller, "anchor_channel"), String(channel));
}

// ── Combined helpers used by call sites ───────────────────────────────────────

/**
 * Build the full settings update to apply when a controller is connected.
 * Called from use-synth-wiring.js whenever (midi, midiin_device) resolves to
 * a known controller — on page refresh, device selection, or reconnect.
 *
 * Merges:
 *   - Anchor note / channel (special, controller-specific fallbacks)
 *   - All local-tier prefs (registry-driven via loadControllerPrefs)
 *     midi_passthrough and midiin_mpe_input use first-connect fallbacks
 *     (controller.passthroughDefault, controller MPE input policy) when
 *     nothing is saved.
 *   - Fixed MPE voice channel range (if controller defines mpeVoiceChannels)
 *   - Controller-specific configurable MPE defaults/bounds
 *     (if controller defines mpeMemberChannelBounds)
 *
 * @param {object} controller  Registry entry
 * @returns {object}  Partial settings update
 */
export function loadAnchorSettingsUpdate(controller, settings = null) {
  // When live settings are available, resolve the mode from them (e.g. from
  // midi_passthrough) rather than from the stored active mode, which may
  // reflect a previous session in a different mode.
  const preferStored = settings === null;
  const modeKey = getControllerMode(controller, settings, null, { preferStored });
  const update = {
    midiin_anchor_note: loadSavedAnchor(controller, settings, { preferStored }),
    // All local-tier prefs — includes midi_passthrough and midiin_mpe_input
    // with their first-connect fallbacks handled inside loadControllerPrefs.
    ...loadControllerPrefs(controller, settings, { preferStored }),
  };

  // An Input Mode chosen for this controller (and mode) is kept; its default
  // applies only until one is chosen. Turning off Restore MIDI Settings on
  // Reload clears the choice.
  if (!hasStoredControllerPref(controller, modeKey, "midiin_mapping_target")) {
    const mappingTargetDefault = getModeDefault(controller, modeKey, "midiin_mapping_target");
    if (mappingTargetDefault !== undefined) {
      update.midiin_mapping_target = mappingTargetDefault;
    } else if (controller.id === "hakenaudio") {
      update.midiin_mapping_target = "scale";
    }
  }

  // MPE Output settings (mpe_mode, mpe_pitchbend_range, …) belong to the
  // output synth, not to the input controller: connecting one never changes them.

  // Lumatone bypass layouts distribute pitches over MIDI channels 1–16. The
  // sequential input mapping must therefore interpret each channel directly
  // and transpose by one equave, matching the generated key assignments.
  if (controller.id === "lumatone" && modeKey === "bypass") {
    for (const key of ["midiin_steps_per_channel", "midiin_channel_legacy"]) {
      const modeDefault = getModeDefault(controller, modeKey, key);
      if (modeDefault !== undefined) update[key] = modeDefault;
    }
  }

  const ch = loadSavedAnchorChannel(controller, settings, { preferStored });
  if (ch !== null) {
    // midiin_anchor_channel drives the channel-offset formula in channelToStepsOffset()
    // for all layouts (sequential, passthrough). Must match the loaded anchor channel
    // so that (incomingChannel - anchorChannel) evaluates to 0 at the anchor position.
    update.midiin_anchor_channel = ch;
  } else {
    // Single-channel controllers must actively clear any stale anchor-channel
    // state left by a previously connected multichannel controller.
    update.midiin_anchor_channel = 1;
  }

  // Auto-apply fixed MPE voice channel range for controllers that define one.
  if (controller.mpeVoiceChannels) {
    update.midiin_mpe_lo_ch = controller.mpeVoiceChannels.lo;
    update.midiin_mpe_hi_ch = controller.mpeVoiceChannels.hi;
  } else if (controller.mpeMemberChannelBounds) {
    const {
      min = 2,
      max = 16,
      defaultLo = min,
      defaultHi = max,
    } = controller.mpeMemberChannelBounds;
    // The zone just loaded for this controller, kept inside its bounds.
    const currentLo = update.midiin_mpe_lo_ch;
    const currentHi = update.midiin_mpe_hi_ch;

    if (!Number.isFinite(currentLo) || currentLo < min || currentLo > max) {
      update.midiin_mpe_lo_ch = defaultLo;
    }
    if (!Number.isFinite(currentHi) || currentHi < min || currentHi > max) {
      update.midiin_mpe_hi_ch = defaultHi;
    }
  }

  // Apply controller-specific sequential transposition defaults for the normal
  // channel/block interpretation. Mode-aware bypass layouts can provide their
  // own defaults below when their generated channel assignments require them.
  const activeMode = getControllerMode(controller, settings, null, { preferStored });
  const isLayout = !isModeAwareController(controller) || activeMode !== "bypass";
  if (isLayout) {
    if ("sequentialTransposeDefault" in controller) {
      update.midiin_steps_per_channel = controller.sequentialTransposeDefault;
    }
    if ("sequentialChannelGroupSize" in controller) {
      update.midiin_channel_group_size = controller.sequentialChannelGroupSize;
    }
    if ("sequentialLegacyDefault" in controller) {
      update.midiin_channel_legacy = controller.sequentialLegacyDefault;
    }
  }

  return applyControllerPresetAnchor(settings ?? {}, controller.id, update);
}

/**
 * Save all anchor state after a MIDI-learn event and return the settings
 * update to merge. Mirrors loadAnchorSettingsUpdate but writes rather than reads.
 *
 * Used by use-synth-wiring.js in onAnchorLearn.
 *
 * @param {object} controller
 * @param {number} note     Learned anchor note
 * @param {number} channel  Learned anchor channel
 * @returns {object}  Partial settings update
 */
export function saveAnchorFromLearn(controller, note, channel, settings = null, overrides = null) {
  saveAnchor(controller, note, settings, overrides);
  saveAnchorChannel(controller, channel, settings, overrides);
  const modeKey = getControllerMode(controller, settings, overrides, { preferStored: false });
  const anchorNote = controller?.id === "lumatone" && modeKey === "bypass" ? 60 : note;

  return {
    midiin_anchor_note: anchorNote,
    midiin_anchor_channel: channel,
  };
}
