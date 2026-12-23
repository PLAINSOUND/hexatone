import { silenceOverrideHoldOnWait } from "../audio-suspension.js";
import { soundfontAdmission } from "./cache-budget.js";
import { readWorkingSoundfont, soundfontStorageKey } from "./soundfont-storage.js";
import { inspectPresetFile, extractPresetFile } from "./preset-file.js";
import { rememberWorkingBank, isLargeHostedSoundfont, matchSoundfontVariant, BANK_PRESETS_KEY, readManualSoundfont, readRememberedSoundfont, legacyLocalSoundfontKey } from "./soundfont-catalog.js";
import { clearPreparedSoundfonts, loadFluidSynthSoundFont, peekFluidSynthEngine } from "./index.js";
import { forgetSoundfontReferences, readPerformanceBanks } from "./performance-banks.js";
import { isSoundfontAllocationError } from "./load-error.js";
import { restoreSoundOnReload } from "../../persistence/io-reload-policy.js";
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
  if (!bank?.blob) throw new Error(`Could not read ${source.name}`);
  const directory = await inspectPresetFile(bank.blob);
  const requested = directory.presets.some(preset => `${preset.bank}:${preset.program}` === preferredPreset)
    ? preferredPreset : directory.presets[0] && `${directory.presets[0].bank}:${directory.presets[0].program}`;
  if (!requested) throw new Error(`${source.name} has no usable presets`);
  let blob;
  try {
    blob = await extractPresetFile(directory, requested, size => {
      signal?.throwIfAborted();
      if (!soundfontAdmission(size, peekFluidSynthEngine()?.soundfontCache).fitsAlone)
        throw memoryChoiceError("The preset is too large for this device.", {
          source, preset: requested, forceExtract: true,
        });
    });
  } catch (error) {
    if (error.code === "SOUNDFONT_MEMORY_CHOICE") throw error;
    if (isSoundfontAllocationError(error))
      throw memoryChoiceError("Not enough memory for this preset.", {
        source, preset: requested, forceExtract: true,
      });
    throw new Error(`Couldn't extract the preset: ${error.message ?? error}`, { cause: error });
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
    throw memoryChoiceError(`${source.name} is too large for this device.`, {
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
      ? "The preset is too large for this device."
      : `${source.name} is too large for this device.`, {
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
  forgetSoundfontReferences(key, name);
}

// Load Now pressed while the restore waits covers every bank it restores; the
// hold ends with the restore, however it ends.
export async function restorePerformanceSoundfonts(options = {}) {
  const overrideHold = silenceOverrideHoldOnWait();
  try { return await restorePinnedBanks(options, overrideHold.wait); }
  finally { overrideHold.end(); }
}

async function restorePinnedBanks({ signal, canLoadColdBank, onProgress }, holdOverride) {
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
        onWaitingForSilence: () => {
          holdOverride();
          onProgress?.({ ...progress, phase: "waiting" });
        },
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
  const selectedReference = () => {
    const sounds = loadUserSounds();
    return findSound(restoreSelection(sounds).selection, sounds)?.soundfont;
  };
  let reference;
  if (restoreCurrentSound && !working) {
    reference = selectedReference();
  } else {
    const remembered = working ?? readRememberedSoundfont();
    if (!remembered?.name) return null;
    if (initialEngine?.soundfontId != null && initialEngine.soundfontSource?.name === remembered.name) return null;
    const key = soundfontStorageKey(remembered);
    const resident = initialEngine?.soundfontCache?.keys?.includes(key);
    let bank;
    if (!resident) {
      try { bank = await readWorkingSoundfont(key); }
      catch (error) {
        if (forceSelectedSound) throw new Error(`Couldn't read ${remembered.name}: ${error.message}`);
        return null;
      }
    }
    try {
      const saved = JSON.parse(localStorage.getItem(BANK_PRESETS_KEY) || "{}");
      preset = (working && preferredPreset) ?? saved[key] ?? saved[legacyLocalSoundfontKey(key)];
    } catch { preset = preferredPreset; }
    if (resident || bank?.blob) {
      source = createSoundfontSource({ name: remembered.name, url: key, cachedBank: bank, signal });
      fileBytes = bank?.blob.size;
    } else {
      signal?.throwIfAborted();
      forgetMissingBank(key, remembered.name);
      if (!restoreCurrentSound) return null;
      // Only substitute an equivalent register. Never silently change an edited program.
      reference = selectedReference();
      const variant = matchSoundfontVariant(reference, remembered.name);
      if (!variant || (preset != null && preset !== variant.preset)) {
        // An edited full-bank program is portable between bit depths only.
        if (!isLargeHostedSoundfont(remembered.name) || !preset) return null;
        reference = { name: remembered.name, preset };
      }
    }
  }
  if (!source) {
    if (!reference?.name) return null;
    const target = await resolveSoundfontRecall(reference, peekFluidSynthEngine, () => !signal?.aborted);
    if (!target?.source) return null;
    source = target.source;
    preset = target.candidate.preset;
    fileBytes = target.fileBytes ?? source.size;
  }
  signal?.throwIfAborted();
  // A selection made while the browser copy was being read takes precedence.
  const currentEngine = peekFluidSynthEngine();
  if (currentEngine?.soundfontId != null &&
      (currentEngine !== initialEngine || currentEngine.soundfontId !== initialBankId)) return null;
  const result = await loadPlayableSoundfont(source, preset ?? preferredPreset, fileBytes,
    { signal, canLoadColdBank, forceSelectedSound, forceExtract, onProgress });
  signal?.throwIfAborted();
  if (working && reference && !forceExtract) rememberWorkingBank();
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
