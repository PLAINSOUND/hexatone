/**
 * Persisted "Always Include Cents" preference: HEJI names in the event list
 * also show their deviation in cents from the HEJI anchor's tempered grid.
 * Display only; stored names are unchanged.
 */

const HEJI_CENTS_STORAGE_KEY = "hexatone_sequencer_always_include_cents";

export function loadSequencerHejiCentsPreference(storage = globalThis.localStorage) {
  try {
    return storage?.getItem?.(HEJI_CENTS_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveSequencerHejiCentsPreference(enabled, storage = globalThis.localStorage) {
  try {
    storage?.setItem?.(HEJI_CENTS_STORAGE_KEY, enabled === true ? "true" : "false");
  } catch {
    // Storage can be unavailable in private or embedded browsing contexts.
  }
}

export { HEJI_CENTS_STORAGE_KEY };
