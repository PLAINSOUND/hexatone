/**
 * Separates active I/O restoration from tuning/sequence preset restoration.
 * Selects I/O keys from settings-registry and resets session connection intent when
 * restore is disabled, including saved controller preference profiles.
 */

import { clearControllerProfiles } from "../input/controller-anchor.js";
import { SETTINGS_REGISTRY } from "./settings-registry.js";

// Legacy preference is a fallback until each new preference has been chosen.
export const IO_RESTORE_KEY = "hexatone_restore_io_on_reload";
export const SOUND_RESTORE_KEY = "hexatone_restore_sound_on_reload";
export const MIDI_RESTORE_KEY = "hexatone_restore_midi_on_reload";
export const PATCH_REARTICULATION_KEY = "hexatone_rearticulate_patch_changes";
export const MANUAL_SOUNDFONT_KEY = "hexatone_manual_soundfont";
const FLUID_DECLINED_KEY = "hexatone_fluidsynth_declined";
export const fluidSynthDeclined = () => sessionStorage.getItem(FLUID_DECLINED_KEY) === "true";
export function setFluidSynthDeclined(declined) {
  if (declined) sessionStorage.setItem(FLUID_DECLINED_KEY, "true");
  else sessionStorage.removeItem(FLUID_DECLINED_KEY);
}

export const ACTIVE_SOUND_KEY = "hexatone_active_sound";

export const IO_SETTING_KEYS = new Set(
  SETTINGS_REGISTRY.filter(entry => !entry.tuningGeometry).filter(
    ({ key }) =>
      /^(wheel_|midi|mono_|mpe_|mts_bulk_|output_|dsf_|osc_|webmidi_|fluidsynth_|sysex_|exquis_|linnstrument_|hakenaudio_|lumatone_)/.test(
        key,
      ) ||
      [
        "instrument",
        "device_id",
        "tuning_map_number",
        "controller_anchor_note",
        "wheel_to_recent",
        "pressure_to_recent",
        "tonalplexus_input_mode",
      ].includes(key),
  ).map(({ key }) => key),
);

export const SOUND_SETTING_KEYS = new Set([
  ...SETTINGS_REGISTRY.filter(entry => entry.soundEngine).map(entry => entry.key),
  "fluidsynth_preset",
  "fluidsynth_runtime_revision",
]);
export const MIDI_SETTING_KEYS = new Set([...IO_SETTING_KEYS].filter(key => !SOUND_SETTING_KEYS.has(key)));

const restorePreference = (storage, key) =>
  (storage.getItem(key) ?? storage.getItem(IO_RESTORE_KEY)) !== "false";
export const restoreSoundOnReload = (storage = localStorage) => restorePreference(storage, SOUND_RESTORE_KEY);
export const restoreMidiOnReload = (storage = localStorage) => restorePreference(storage, MIDI_RESTORE_KEY);

const SOUND_SESSION_KEY = "hexatone_sound_session";
const soundSessionKeys = [
  ACTIVE_SOUND_KEY, "fluidsynth_last_soundfont_source",
  ...SETTINGS_REGISTRY.filter(entry => entry.tier === "session" && SOUND_SETTING_KEYS.has(entry.key) &&
    entry.key !== "fluidsynth_runtime_revision").map(entry => entry.key),
];

export function rememberSoundSession(settings) {
  try {
    if (!restoreSoundOnReload()) {
      localStorage.removeItem(SOUND_SESSION_KEY);
      return;
    }
    const snapshot = {};
    for (const key of soundSessionKeys) {
      const value = settings?.[key] ?? sessionStorage.getItem(key);
      if (value != null) snapshot[key] = String(value);
    }
    // Only explicitly selected working banks travel between windows. An engine
    // can still be playing the previous bank while a patch recall is pending.
    if (sessionStorage.getItem(MANUAL_SOUNDFONT_KEY) !== snapshot.fluidsynth_last_soundfont_source) {
      delete snapshot.fluidsynth_last_soundfont_source;
    } else if (snapshot.fluidsynth_last_soundfont_source) {
      snapshot.hexatone_manual_soundfont = snapshot.fluidsynth_last_soundfont_source;
    }
    localStorage.setItem(SOUND_SESSION_KEY, JSON.stringify(snapshot));
  } catch { /* Keep playback usable when browser storage is unavailable. */ }
}

// A new tab restores its working bank from this snapshot independently of
// the tab's last-bank keys. Prune only the source that lost its browser copy.
export function forgetSoundSessionBank(matches) {
  try {
    const snapshot = JSON.parse(localStorage.getItem(SOUND_SESSION_KEY));
    if (!snapshot) return;
    let changed = false;
    for (const key of ["fluidsynth_last_soundfont_source", MANUAL_SOUNDFONT_KEY]) {
      const source = snapshot[key] && JSON.parse(snapshot[key]);
      if (source?.name && matches(source)) {
        delete snapshot[key];
        changed = true;
      }
    }
    if (changed) localStorage.setItem(SOUND_SESSION_KEY, JSON.stringify(snapshot));
  } catch { /* Missing or unreadable snapshots have nothing to restore. */ }
}

export function restoreSoundSession() {
  if (!restoreSoundOnReload() || sessionStorage.getItem(ACTIVE_SOUND_KEY) !== null) return;
  try {
    const snapshot = JSON.parse(localStorage.getItem(SOUND_SESSION_KEY));
    for (const key of [...soundSessionKeys, MANUAL_SOUNDFONT_KEY]) {
      if (key === "fluidsynth_last_soundfont_source" &&
          snapshot?.hexatone_manual_soundfont !== snapshot?.[key]) continue;
      if (typeof snapshot?.[key] === "string" && sessionStorage.getItem(key) === null)
        sessionStorage.setItem(key, snapshot[key]);
    }
  } catch { /* A missing or unreadable working sound uses the startup defaults. */ }
}

// Compatibility for callers asking whether the entire old I/O setup is restored.
export function restoreIOOnReload(storage = localStorage) {
  return restoreSoundOnReload(storage) && restoreMidiOnReload(storage);
}

export function applyIOReloadPolicy({
  navigationType = performance.getEntriesByType("navigation")[0]?.type,
  local = localStorage,
  session = sessionStorage,
  location = window.location,
  history = window.history,
} = {}) {
  if (navigationType !== "reload") return;
  const resetSounds = !restoreSoundOnReload(local);
  const resetMidi = !restoreMidiOnReload(local);
  if (!resetSounds && !resetMidi) return;
  const keys = new Set([
    ...(resetSounds ? SOUND_SETTING_KEYS : []),
    ...(resetMidi ? MIDI_SETTING_KEYS : []),
  ]);
  for (const key of keys) {
    session.removeItem(key);
    local.removeItem(key);
  }
  if (resetMidi) {
    clearControllerProfiles(local);
    for (const key of [
      "output_direct", "mono_slide_cc", "direct_device", "direct_mode", "direct_channel",
      "direct__auto", "direct_sysex_auto", "direct_device_id",
      "direct_tuning_map_number", "direct_tuning_map_name",
    ]) session.removeItem(key);
  }
  if (resetSounds) {
    local.removeItem(SOUND_SESSION_KEY);
    session.removeItem(FLUID_DECLINED_KEY);
    session.removeItem(ACTIVE_SOUND_KEY);
    session.removeItem(MANUAL_SOUNDFONT_KEY);
    // Clear active sound preferences while retaining sound library references.
    for (const key of [
      "synth_volume", "synth_muted", "fluidsynth_internal_volume",
      "fluidsynth_internal_reverb", "fluidsynth_internal_smoothing",
      "fluidsynth_last_hosted_soundfont", "fluidsynth_last_soundfont_source", "fluidsynth_bank_presets",
    ]) {
      local.removeItem(key);
      session.removeItem(key);
    }
  }
  const url = new URL(location.href);
  for (const key of keys) url.searchParams.delete(key);
  if (url.href !== location.href) history.replaceState({}, "Hexatone WebApp", url);
}
// Sound settings that older links and localStorage carried. The working sound
// now comes only from User Sounds and the sound session, so a link cannot turn
// the sample engine on or off against the selected sound.
export const RETIRED_URL_SOUND_KEYS = ["output_sample", "instrument"];
export function dropRetiredUrlSoundSettings({
  local = localStorage,
  location = window.location,
  history = window.history,
} = {}) {
  try {
    for (const key of RETIRED_URL_SOUND_KEYS) local.removeItem(key);
  } catch { /* Storage can be unavailable in private browsing. */ }
  const url = new URL(location.href);
  if (!RETIRED_URL_SOUND_KEYS.some(key => url.searchParams.has(key))) return;
  for (const key of RETIRED_URL_SOUND_KEYS) url.searchParams.delete(key);
  history.replaceState(history.state, "", url);
}
