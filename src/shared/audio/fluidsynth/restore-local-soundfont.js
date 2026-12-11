import { soundfontAdmission } from "./cache-budget.js";
import { readWorkingSoundfont, soundfontStorageKey } from "./soundfont-storage.js";
import { inspectPresetFile, extractPresetFile } from "./preset-file.js";
import { LAST_BANK_KEY, LAST_SOUNDFONT_KEY, BANK_PRESETS_KEY, matchSoundfontVariant, readManualSoundfont, readRememberedSoundfont, legacyLocalSoundfontKey } from "./soundfont-catalog.js";
import { clearPreparedSoundfonts, loadFluidSynthSoundFont, peekFluidSynthEngine } from "./index.js";
import { forgetPerformanceBank, readPerformanceBanks } from "./performance-banks.js";
import { isSoundfontAllocationError } from "./load-error.js";
import { forgetSoundSessionBank, MANUAL_SOUNDFONT_KEY, restoreSoundOnReload } from "../../persistence/io-reload-policy.js";
import { findSound, loadUserSounds, restoreSelection } from "../../persistence/user-sounds.js";
import { createSoundfontSource, resolveSoundfontRecall } from "./soundfont-source.js";

export { LAST_SOUNDFONT_KEY } from "./soundfont-catalog.js";

function memoryChoiceError(message, { source, preset, forceExtract = false, canExtract = false, loadAttempted = false } = {}) {
  return Object.assign(new Error(message), {
    code: "SOUNDFONT_MEMORY_CHOICE", soundfont: source?.name, preset,
    forceExtract, canExtract, loadAttempted,
  });
}

async function extractPlayablePreset(source, preferredPreset, signal) {
  const key = soundfontStorageKey(source);
  const bank = await readWorkingSoundfont(key);
  if (!bank?.blob) throw new Error(`Could not read ${source.name} to extract its selected preset.`);
  const directory = await inspectPresetFile(bank.blob);
  const requested = directory.presets.some(preset => `${preset.bank}:${preset.program}` === preferredPreset)
    ? preferredPreset : directory.presets[0] && `${directory.presets[0].bank}:${directory.presets[0].program}`;
  if (!requested) throw new Error(`${source.name} contains no usable presets.`);
  let blob;
  try {
    blob = await extractPresetFile(directory, requested, size => {
      signal?.throwIfAborted();
      if (!soundfontAdmission(size, peekFluidSynthEngine()?.soundfontCache).fitsAlone)
        throw memoryChoiceError("The extracted preset exceeds the current memory allotment.", {
          source, preset: requested, forceExtract: true,
        });
    });
  } catch (error) {
    if (error.code === "SOUNDFONT_MEMORY_CHOICE") throw error;
    if (isSoundfontAllocationError(error))
      throw memoryChoiceError("The browser could not allocate memory to extract this preset.", {
        source, preset: requested, forceExtract: true,
      });
    throw new Error(`Could not extract the selected preset: ${error.message ?? error}`, { cause: error });
  }
  const preset = directory.presets.find(item => `${item.bank}:${item.program}` === requested);
  const name = `${source.name.replace(/\.sf2$/i, "")} – ${preset?.name || "Preset"} (${requested.replace(":", "-")}).sf2`;
  return { source: new File([blob], name), preset: requested };
}

async function loadPlayableSoundfont(source, preferredPreset, fileBytes, {
  signal, canLoadColdBank, forceSelectedSound, forceExtract, onProgress,
} = {}) {
  const cache = peekFluidSynthEngine()?.soundfontCache;
  const oversized = fileBytes != null && !soundfontAdmission(fileBytes, cache).fitsAlone;
  if (forceSelectedSound && oversized && !forceExtract) {
    throw memoryChoiceError(`${source.name} exceeds the current memory allotment.`, {
      source, preset: preferredPreset, canExtract: true,
    });
  }
  const extracted = forceSelectedSound && forceExtract
    ? await extractPlayablePreset(source, preferredPreset, signal) : null;
  const playableSource = extracted?.source ?? source;
  const preset = extracted?.preset ?? preferredPreset;
  try {
    const progress = phase => onProgress?.({ phase, name: source.name, index: 1, total: 1 });
    return await loadFluidSynthSoundFont(playableSource, { signal, canLoadColdBank, preferredPreset: preset,
      onWaitingForSilence: () => progress("waiting"), onLoadingBank: () => progress("loading") });
  } catch (error) {
    if (!forceSelectedSound ||
        !(isSoundfontAllocationError(error) || /SoundFont memory budget exceeded/i.test(error.message ?? ""))) throw error;
    throw memoryChoiceError(extracted
      ? "The extracted preset exceeds the current memory allotment."
      : `${source.name} could not fit in the current memory allotment.`, {
      source, preset, forceExtract: !!extracted, canExtract: !extracted, loadAttempted: true,
    });
  }
}

// A completed storage read is the authority for eviction. Failed reads,
// aborted requests and allocation failures leave the restore list intact.
function forgetMissingBank(key, name) {
  const engine = peekFluidSynthEngine();
  if (engine?.soundfontCache?.keys?.includes(key) ||
      (engine?.soundfontId != null && engine.soundfontSource && soundfontStorageKey(engine.soundfontSource) === key)) return;
  for (const storage of [sessionStorage, localStorage]) {
    const remembered = readRememberedSoundfont(storage);
    if (remembered && soundfontStorageKey(remembered) === key) {
      if (storage === sessionStorage && readManualSoundfont()) storage.removeItem(MANUAL_SOUNDFONT_KEY);
      storage.removeItem(LAST_SOUNDFONT_KEY);
    }
    if (storage.getItem(LAST_BANK_KEY) === name) storage.removeItem(LAST_BANK_KEY);
  }
  forgetSoundSessionBank(source => soundfontStorageKey(source) === key);
  forgetPerformanceBank(readPerformanceBanks(), key);
}

export async function restorePerformanceSoundfonts({ signal, canLoadColdBank, onProgress } = {}) {
  if (!restoreSoundOnReload()) return;
  const banks = readPerformanceBanks().filter(bank => bank.preload);
  if (!banks.length) return;
  const unavailable = [];
  let prepared = 0;
  for (const [index, bank] of banks.entries()) {
    if (signal?.aborted) return;
    const key = soundfontStorageKey(bank);
    const stillPinned = () => readPerformanceBanks().some(item => item.preload && soundfontStorageKey(item) === key);
    if (!stillPinned()) continue;
    const cache = peekFluidSynthEngine()?.soundfontCache;
    if (cache?.preparedKeys?.includes(key)) {
      prepared++;
      continue;
    }
    const progress = { name: bank.name, index: index + 1, total: banks.length };
    onProgress?.({ ...progress, phase: "preparing" });
    try {
      const resident = cache?.keys?.includes(key);
      const cached = resident ? undefined : await readWorkingSoundfont(key);
      if (signal?.aborted) return;
      if (!stillPinned()) continue;
      if (!resident && !cached?.blob) {
        forgetMissingBank(key, bank.name);
        continue;
      }
      if (!resident && !soundfontAdmission(cached.blob.size, cache).fitsAlongside) {
        unavailable.push({ name: bank.name, reason: "SoundFont memory budget exceeded" });
        continue;
      }
      await loadFluidSynthSoundFont(createSoundfontSource({ name: bank.name, url: key, cachedBank: cached, signal }), {
        signal, canLoadColdBank, prepareOnly: true,
        onWaitingForSilence: () => onProgress?.({ ...progress, phase: "waiting" }),
      });
      if (!stillPinned()) clearPreparedSoundfonts(key);
      else prepared++;
    } catch (error) {
      if (signal?.aborted) return;
      unavailable.push({ name: bank.name, reason: error.message });
      if (/out of memory|allocation failed/i.test(error.message)) break;
    }
  }
  const report = { phase: "complete", prepared, unavailable };
  if (!signal?.aborted) onProgress?.(report);
  return report;
}

// No network fallback: a missing/denied browser copy remains a manual choice.
export async function restoreLocalSoundfont({ signal, preferredPreset, canLoadColdBank, readMixer, restoreSelectedSound, onProgress,
  forceSelectedSound = false, forceExtract = false } = {}) {
  if ((!restoreSoundOnReload() && !forceSelectedSound) || (restoreSelectedSound === false && !forceSelectedSound)) return null;
  const initialEngine = peekFluidSynthEngine();
  const initialBankId = initialEngine?.soundfontId;
  const restoreCurrentSound = forceSelectedSound || restoreSelectedSound;
  const working = restoreCurrentSound ? readManualSoundfont() : readRememberedSoundfont(sessionStorage);
  if (!restoreCurrentSound && initialEngine?.soundfontId != null) return null;
  let source;
  let preset;
  let fileBytes;
  if (restoreCurrentSound && !working) {
    const sounds = loadUserSounds();
    const reference = findSound(restoreSelection(sounds).selection, sounds)?.soundfont;
    if (!reference?.name) return null;
    if (initialEngine?.soundfontId != null && matchSoundfontVariant(reference, initialEngine.soundfontSource?.name)) return null;
    const target = await resolveSoundfontRecall(reference, peekFluidSynthEngine, () => !signal?.aborted);
    if (!target?.source) return null;
    source = target.source;
    preset = target.candidate.preset;
    fileBytes = target.fileBytes ?? source.size;
  } else {
    const remembered = working ?? readRememberedSoundfont();
    if (!remembered?.name) return null;
    if (initialEngine?.soundfontId != null && initialEngine.soundfontSource?.name === remembered.name) return null;
    const key = soundfontStorageKey(remembered);
    let bank;
    try { bank = await readWorkingSoundfont(key); }
    catch (error) {
      if (forceSelectedSound) throw new Error(`Could not read the available copy of ${remembered.name}: ${error.message}`);
      return null;
    }
    if (!bank?.blob) {
      signal?.throwIfAborted();
      forgetMissingBank(key, remembered.name);
      return null;
    }
    source = createSoundfontSource({ name: remembered.name, url: key, cachedBank: bank, signal });
    fileBytes = bank.blob.size;
    try {
      const saved = JSON.parse(localStorage.getItem(BANK_PRESETS_KEY) || "{}");
      preset = (working && preferredPreset) ?? saved[key] ?? saved[legacyLocalSoundfontKey(key)];
    } catch { /* Use the current preset preference. */ }
  }
  signal?.throwIfAborted();
  // A selection made while the browser copy was being read takes precedence.
  const currentEngine = peekFluidSynthEngine();
  if (currentEngine?.soundfontId != null &&
      (currentEngine !== initialEngine || currentEngine.soundfontId !== initialBankId)) return null;
  const result = await loadPlayableSoundfont(source, preset ?? preferredPreset, fileBytes,
    { signal, canLoadColdBank, forceSelectedSound, forceExtract, onProgress });
  signal?.throwIfAborted();
  const engine = peekFluidSynthEngine();
  engine?.setVolume(readMixer?.("fluidsynth_internal_volume") ?? Number(localStorage.getItem("fluidsynth_internal_volume") ?? 100));
  const reverb = readMixer?.("fluidsynth_internal_reverb");
  if (reverb != null) engine?.setReverb?.(reverb);
  return { ...result, selectedPreset: engine?.selectedPreset };
}

export async function restoreSoundfontSession(options = {}) {
  const activeSignal = options.activeSignal ?? options.signal;
  let active;
  if (!activeSignal?.aborted) {
    try {
      active = await restoreLocalSoundfont({ ...options, signal: activeSignal });
      if (!activeSignal?.aborted) options.onActiveReady?.(active);
    } catch (error) {
      if (!activeSignal?.aborted) options.onActiveError?.(error);
    }
  }
  if (options.signal?.aborted) return;
  await restorePerformanceSoundfonts(options);
  if (activeSignal?.aborted) return;
  return active && { ...active, selectedPreset: peekFluidSynthEngine()?.selectedPreset ?? active.selectedPreset };
}
