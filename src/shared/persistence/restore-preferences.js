/**
 * What a page reload restores. One preference per area, all on by default,
 * shown together in the Restore on Reload fieldset.
 */

import { MIDI_RESTORE_KEY, SOUND_RESTORE_KEY, IO_RESTORE_KEY } from "./io-reload-policy.js";

// Earlier versions had one opt-in for tunings and sequences together.
const LEGACY_WORKSPACE_KEY = "hexatone_persist_on_reload";

export const RESTORE_AREAS = [
  { id: "tunings", label: "Tunings", key: "hexatone_restore_tunings_on_reload", legacy: LEGACY_WORKSPACE_KEY },
  { id: "sequences", label: "Sequences", key: "hexatone_restore_sequences_on_reload", legacy: LEGACY_WORKSPACE_KEY },
  { id: "sounds", label: "Built-in Sounds", key: SOUND_RESTORE_KEY, legacy: IO_RESTORE_KEY },
  // Browser copies of SoundFonts, independent of which sound comes back.
  { id: "soundfonts", label: "Keep downloaded SoundFonts", key: "hexatone_keep_soundfonts_on_reload" },
  { id: "midi", label: "MIDI settings", key: MIDI_RESTORE_KEY, legacy: IO_RESTORE_KEY },
  { id: "keybindings", label: "Keybindings", key: "hexatone_restore_keybindings_on_reload" },
];

export const RESTORE_COLLAPSED_KEY = "hexatone_restore_fieldset_collapsed";

const changes = new EventTarget();

export function restoresOnReload(id, storage = globalThis.localStorage) {
  const area = RESTORE_AREAS.find(item => item.id === id);
  if (!area) return true;
  try {
    const value = storage?.getItem(area.key) ?? (area.legacy ? storage?.getItem(area.legacy) : null);
    return value !== "false";
  } catch { return true; }
}

export function setRestoreOnReload(id, enabled, storage = globalThis.localStorage) {
  const area = RESTORE_AREAS.find(item => item.id === id);
  if (!area) return;
  try { storage.setItem(area.key, String(!!enabled)); } catch { /* Storage unavailable: session only. */ }
  changes.dispatchEvent(new CustomEvent("change", { detail: { id, enabled: !!enabled } }));
}

export function subscribeRestorePreferences(listener) {
  const handler = event => listener(event.detail);
  changes.addEventListener("change", handler);
  return () => changes.removeEventListener("change", handler);
}

// Open on a fresh start. A collapse persists, except that a page with
// nothing restored opens the fieldset again.
export function restoreFieldsetInitiallyCollapsed(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(RESTORE_COLLAPSED_KEY) === "true" &&
      RESTORE_AREAS.some(area => restoresOnReload(area.id, storage));
  } catch { return false; }
}

export function rememberRestoreFieldsetCollapsed(collapsed, storage = globalThis.localStorage) {
  try { storage.setItem(RESTORE_COLLAPSED_KEY, String(!!collapsed)); } catch { /* Session only. */ }
}
