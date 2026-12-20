import { forgetSoundSessionBank, MANUAL_SOUNDFONT_KEY } from "../../persistence/io-reload-policy.js";
import { LAST_BANK_KEY, LAST_SOUNDFONT_KEY, readManualSoundfont, readRememberedSoundfont } from "./soundfont-catalog.js";
import { soundfontStorageKey } from "./soundfont-storage.js";

export const performanceBankRemovals = new EventTarget();

const LIBRARY_KEY = "hexatone_performance_soundfonts";

export function readPerformanceBanks() {
  try {
    const banks = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? "[]");
    return Array.isArray(banks) ? banks.filter(bank => typeof bank?.name === "string" &&
      bank.name && typeof bank.url === "string") : [];
  } catch { return []; }
}

// A loaded file retains its origin for its lifetime, even after eviction from
// the library. Repeated dirty checks should not parse the inventory per fader move.
const sourceOrigins = new WeakMap();
export function rememberExtractedSoundfontOrigin(source, origin) {
  sourceOrigins.set(source, origin);
}

export function extractedSoundfontOrigin(source) {
  if (!source?.name) return null;
  if (!sourceOrigins.has(source)) {
    const key = soundfontStorageKey(source);
    sourceOrigins.set(source, readPerformanceBanks().find(bank =>
      bank.extractedFrom && soundfontStorageKey(bank) === key)?.extractedFrom ?? null);
  }
  return sourceOrigins.get(source);
}

export function rememberPerformanceBanks(previous, sources, preload) {
  const banks = new Map(previous.map(bank => [soundfontStorageKey(bank), bank]));
  let changed = false;
  for (const { name, url = "", presets, extractedFrom, deviceCopy } of sources) {
    const key = soundfontStorageKey({ name, url });
    const existing = banks.get(key);
    const nextPreload = preload ?? existing?.preload ?? false;
    const programs = presets?.length ? presets : existing?.presets;
    if (existing && (!deviceCopy || existing.deviceCopy) && existing.preload === nextPreload && existing.presets === programs && (!extractedFrom || existing.extractedFrom === extractedFrom) &&
        (preload === undefined || existing.url === url)) continue;
    const origin = extractedFrom ?? existing?.extractedFrom;
    banks.set(key, { name, url, ...((deviceCopy || existing?.deviceCopy) && { deviceCopy: true }), ...(origin && { extractedFrom: origin }), preload: nextPreload, ...(programs && { presets: programs }) });
    changed = true;
  }
  if (!changed) return previous;
  const next = [...banks.values()];
  try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(next)); }
  catch { /* The library still works in this tab. */ }
  return next;
}

// Removal and confirmed storage eviction must clear the same physical bank,
// without dropping the other edition or the selected sound's logical reference.
export function forgetSoundfontReferences(key, name) {
  for (const storage of [sessionStorage, localStorage]) {
    const remembered = readRememberedSoundfont(storage);
    if (remembered && soundfontStorageKey(remembered) === key) {
      if (storage === sessionStorage && readManualSoundfont()) storage.removeItem(MANUAL_SOUNDFONT_KEY);
      storage.removeItem(LAST_SOUNDFONT_KEY);
    }
    if (storage.getItem(LAST_BANK_KEY) === name) storage.removeItem(LAST_BANK_KEY);
  }
  forgetSoundSessionBank(source => soundfontStorageKey(source) === key);
  const previous = readPerformanceBanks();
  const next = previous.filter(bank => soundfontStorageKey(bank) !== key);
  if (next.length !== previous.length) {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(next));
    performanceBankRemovals.dispatchEvent(new CustomEvent("change", { detail: next }));
  }
}

export function canLoadColdSoundfont(keys) {
  if (!keys) return true;
  const synth = keys.synth;
  const outputs = synth?.getRecoveryOutputs?.() ?? synth?.childSynths?.() ?? [];
  const otherAudio = outputs.filter(output =>
    output.audioBackend !== "fluidsynth" && (output.usesSharedAudioContext || output.audioBackend === "supersonic"));
  return !otherAudio.length || (keys.isSoundInteractionIdle?.() !== false &&
    ![...(keys._soundingSnapshotHexes ?? [])].some(note => !note.release) &&
    !otherAudio.some(output => output.hasVoices?.()));
}
