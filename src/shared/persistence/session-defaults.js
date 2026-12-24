/**
 * src/settings/session-defaults.js
 *
 * Session-scoped output/input settings bootstrap.
 *
 * Restored from sessionStorage on every page load so device choices survive
 * tab refresh without polluting the URL or localStorage.
 *
 * Generated from SETTINGS_REGISTRY entries where tier === 'session'.
 * Runtime-only keys (axis49_center_note, controller-translation helpers, etc.)
 * are NOT included here — they live as plain defaults in preset values or are
 * set imperatively when a controller is detected.
 *
 * Keys also in PRESET_SKIP_KEYS act as fallback defaults when no preset is
 * loaded.
 */

import { defaultSound, findSound, restoreSelection, cachedUserSounds } from "./user-sounds.js";
import { SETTINGS_REGISTRY, CROSS_CONTROLLER_ENTRIES } from "./settings-registry.js";
import { applyIOReloadPolicy, dropRetiredUrlSoundSettings, restoreSoundSession } from "./io-reload-policy.js";
import { initializeSoundfontStorage } from "../audio/fluidsynth/soundfont-storage.js";
import { migrateDegreeFilterSettings } from "../controllers/active-degree-filter.js";
import { migrateDsfVolumeSetting } from "./dsf-volume-migration.js";

// Run before reading any persisted defaults, not after App imports this module.
dropRetiredUrlSoundSettings();
applyIOReloadPolicy();
restoreSoundSession();
migrateDegreeFilterSettings();
migrateDsfVolumeSetting();
// Copy disposal is best effort. A later storage operation retries the cleanup.
void initializeSoundfontStorage().catch(() => {});
import {
  sessionInt,
  sessionFloat,
  sessionBool,
  sessionString,
  sessionJson,
  localInt,
  localFloat,
  localBool,
  localString,
} from "./storage-utils.js";

const LEGACY_SESSION_KEY_ALIASES = {
  mono_expression_y_cc: "mono_slide_cc",
  output_mts_bulk: "output_direct",
  mts_bulk_device: "direct_device",
  mts_bulk_mode: "direct_mode",
  mts_bulk_channel: "direct_channel",
  mts_bulk_sysex_auto: "direct__auto",
  mts_bulk_device_id: "direct_device_id",
  mts_bulk_tuning_map_number: "direct_tuning_map_number",
  mts_bulk_tuning_map_name: "direct_tuning_map_name",
};

// Read one session key using the correct parser for its type.
function restoreSession(entry) {
  const legacyKey = LEGACY_SESSION_KEY_ALIASES[entry.key];
  switch (entry.type) {
    case "int":
      return sessionInt(
        entry.key,
        legacyKey ? sessionInt(legacyKey, entry.default) : entry.default,
      );
    case "float":
      return sessionFloat(
        entry.key,
        legacyKey ? sessionFloat(legacyKey, entry.default) : entry.default,
      );
    case "bool":
      return sessionBool(
        entry.key,
        legacyKey ? sessionBool(legacyKey, entry.default) : entry.default,
      );
    case "string":
      return sessionString(
        entry.key,
        legacyKey ? sessionString(legacyKey, entry.default) : entry.default,
      );
    case "json":
      return sessionJson(entry.key, entry.default);
    // 'joined' arrays are not session-stored (they live in URL/localStorage via useQuery)
    default:
      return entry.default;
  }
}

// Read one cross-controller local key from localStorage.
function restoreLocal(entry) {
  if (entry.key === "dsf_releaseVelocityToRelease" && localStorage.getItem(entry.key) === null) {
    const legacyKey = localStorage.getItem("dsf_releaseVelocity") !== null ? "dsf_releaseVelocity" : "dsf_velocity";
    return localStorage.getItem(legacyKey) === null ? entry.default : localBool(legacyKey, true) ? 1 : 0;
  }
  if (["dsf_velocityToVolume", "dsf_velocityToTimbre", "dsf_velocityToAttack"].includes(entry.key) && localStorage.getItem(entry.key) === null)
    return localStorage.getItem("dsf_velocity") === null ? entry.default : localBool("dsf_velocity", true) ? 1 : 0;
  // Preserve the old combined switch until release velocity is set separately.
  if (entry.key === "dsf_releaseVelocity" && localStorage.getItem(entry.key) === null)
    return localBool("dsf_velocity", entry.default);
  // These amount controls previously used on/off switches.
  if (["dsf_iso226", "dsf_pressureToVolume", "dsf_pressureToTimbre", "dsf_expressionY"].includes(entry.key)) {
    const raw = localStorage.getItem(entry.key);
    if (raw === "true" || raw === "false") return raw === "true" ? 1 : 0;
  }
  switch (entry.type) {
    case "int":
      return localInt(entry.key, entry.default);
    case "float":
      return localFloat(entry.key, entry.default);
    case "bool":
      return localBool(entry.key, entry.default);
    case "string":
      return localString(entry.key, entry.default);
    default:
      return entry.default;
  }
}

// The menu and working buffer must start from the same patch. Stored edits
// still win per field, including legacy switches handled by restoreLocal.
const library = cachedUserSounds();
const patch = findSound(restoreSelection(library).selection, library) ?? defaultSound;
function startupEntry(entry) {
  const value = entry.key === "fluidsynth_preset" ? patch.soundfont.preset
    : entry.soundEngine ? patch.settings[entry.key] : undefined;
  return value == null ? entry : { ...entry, default: value };
}

const sessionDefaults = {
  // Session-scoped keys (sessionStorage) — device/output choices.
  ...Object.fromEntries(
    SETTINGS_REGISTRY.filter((e) => e.tier === "session").map((e) => [e.key, restoreSession(startupEntry(e))]),
  ),
  // Cross-controller local keys (localStorage, not per-controller) — restored
  // here so they are available immediately on page load without waiting for the
  // user to select a MIDI device (which is when loadControllerPrefs normally fires).
  ...Object.fromEntries(CROSS_CONTROLLER_ENTRIES.map((e) => [e.key, restoreLocal(startupEntry(e))])),
};

export default sessionDefaults;
