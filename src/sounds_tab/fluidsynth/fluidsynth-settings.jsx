import { restoresOnReload } from "../../shared/persistence/restore-preferences.js";
import { rememberWorkingBank, selectActiveProgram } from "../../shared/audio/sound-selector.js";
import TimingOffsetFader from "../timing-offset-fader.jsx";
import { useSoundfontCopyKeys } from "../../shared/audio/fluidsynth/use-soundfont-copy-keys.js";
import { isMobileDevice } from "../../shared/ui/device.js";
import { inspectPresetFile, extractPresetFile } from "../../shared/audio/fluidsynth/preset-file.js";
import { soundfontAdmission } from "../../shared/audio/fluidsynth/cache-budget.js";
import { soundfontInventory } from "../../shared/audio/fluidsynth/bank-inventory.js";
import { enableFluidPlayer } from "../../shared/audio/fluidsynth/enable-player.js";
import { isSoundfontAllocationError, soundfontErrorDetail } from "../../shared/audio/fluidsynth/load-error.js";
/** FluidSynth browser backend controls: local SoundFont, enumerated preset and level. */

import { useEffect, useRef, useState } from "preact/hooks";
import PropTypes from "prop-types";
import PrepareSoundfonts from "./prepare-soundfonts.jsx";
import { useSoundRecallState } from "../../shared/audio/use-sound-session.js";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import { findSound, loadUserSounds, restoreSelection } from "../../shared/persistence/user-sounds.js";
import { createSoundfontSource, recallCandidates, readySoundfontRecall } from "../../shared/audio/fluidsynth/soundfont-source.js";
import { importedSoundfonts, rememberImportedSoundfont, removeSoundfontCopy, soundfontStorageKey, readWorkingSoundfont, storeSoundfontCopy, saveSoundfontFile } from "../../shared/audio/fluidsynth/soundfont-storage.js";
import { rememberSoundSession } from "../../shared/persistence/io-reload-policy.js";
import {
  clearPreparedSoundfonts,
  loadFluidSynthSoundFont,
  peekFluidSynthEngine,
  subscribeFluidSynthEngine,
  stopFluidSynthEngine,
  waitForColdBankGap,
} from "../../shared/audio/fluidsynth/index.js";

import { isLargeHostedSoundfont, matchSoundfontVariant, soundfontVariantsFor, BANK_PRESETS_KEY, HOSTED_SOUNDFONTS, LAST_BANK_KEY, LAST_SOUNDFONT_KEY, legacyLocalSoundfontKey, readRememberedSoundfont } from "../../shared/audio/fluidsynth/soundfont-catalog.js";
import { canLoadColdSoundfont, forgetPerformanceBank, performanceBankRemovals, readPerformanceBanks, rememberPerformanceBanks } from "../../shared/audio/fluidsynth/performance-banks.js";
import MixerFader from "../mixer-fader.jsx";
import { FLUID_VOLUME_KEY } from "../../shared/audio/sound-mixer.js";
import { REVERB_KEY } from "../../shared/audio/fluidsynth/reverb.js";
import { SMOOTHING_KEY, normalizeFluidSynthSmoothing, readFluidSynthSmoothing, soundfontSmoothing } from "../../shared/audio/fluidsynth/smoothing.js";

const readSavedPreset = (key) => {
  try {
    const saved = JSON.parse(localStorage.getItem(BANK_PRESETS_KEY) || "{}");
    return saved[key] ?? saved[legacyLocalSoundfontKey(key)];
  }
  catch { return undefined; }
};
const FluidSynthSettings = ({ onBusyChange, settings, onChange, soundSession, soundRecall, onWorkingChange, keysRef,
  showLoader, setShowLoader, restoreProgress, cancelStartupRestore }) => {
  const [collapsed, setCollapsed] = useState(() => sessionStorage.getItem("hexatone_fluidsynth_collapsed") !== "false");
  const fieldsetRef = useRef(null);
  const placeFrame = useRef(null);
  useEffect(() => () => cancelAnimationFrame(placeFrame.current), []);
  useEffect(() => {
    if (!showLoader) return;
    setCollapsed(false);
    sessionStorage.setItem("hexatone_fluidsynth_collapsed", "false");
    setShowLoader(false);
    // Put the fieldset just below the sticky workspace tabs, so its first
    // rows (Import Local SoundFont(s), Load SoundFonts) are visible. The tab
    // and fieldset are still expanding, so place it again for a few frames.
    let frames = 0;
    const place = () => {
      const fieldset = fieldsetRef.current;
      const sidebar = fieldset?.closest("#sidebar");
      if (!fieldset) return;
      if (!sidebar) { fieldset.scrollIntoView?.({ block: "start" }); return; }
      const tabs = sidebar.querySelector(".workspace-tabs");
      const deadzone = sidebar.querySelector(".workspace-tabs-deadzone")?.getBoundingClientRect().height ?? 0;
      const top = sidebar.getBoundingClientRect().top;
      const inset = tabs ? Math.max(0, tabs.getBoundingClientRect().bottom - top) + deadzone : 0;
      const delta = fieldset.getBoundingClientRect().top - top - inset;
      if (Math.abs(delta) > 1) sidebar.scrollTop += delta;
      if (++frames < 15) placeFrame.current = requestAnimationFrame(place);
    };
    cancelAnimationFrame(placeFrame.current);
    placeFrame.current = requestAnimationFrame(place);
  }, [showLoader, setShowLoader]);
  const [presets, setPresets] = useState(() => peekFluidSynthEngine()?.presets ?? []);
  const [cache, setCache] = useState(() => peekFluidSynthEngine()?.soundfontCache);
  const [banks, setBanks] = useState(readPerformanceBanks);
  useEffect(() => {
    const sync = event => setBanks(event.detail);
    performanceBankRemovals.addEventListener("change", sync);
    return () => performanceBankRemovals.removeEventListener("change", sync);
  }, []);
  const preparationRequest = useRef(null);
  const rememberBanks = (sources, preload) => {
    const entries = sources.map(source => {
      if (!(source instanceof File)) return source;
      rememberImportedSoundfont(source);
      return { name: source.name, deviceCopy: true };
    });
    setBanks(previous => rememberPerformanceBanks(previous, entries, preload));
  };
  const [libraryBankName, setLibraryBankName] = useState("");
  const [selectedBankName, setSelectedBankName] = useState(() =>
    peekFluidSynthEngine()?.soundfontSource?.name ?? "");
  const [smoothing, setSmoothing] = useState(readFluidSynthSmoothing);
  const smoothingRef = useRef(smoothing);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  useEffect(() => { onBusyChange?.(busy || preparing); }, [busy, preparing, onBusyChange]);
  const [feedbackOwner, setFeedbackOwner] = useState("restore");
  const [status, setStatus] = useState("");
  const [memoryChoice, setMemoryChoice] = useState(null);
  const [loadingProgress, setLoadingProgress] = useState(null);
  const [presetValue, setPresetValue] = useState(settings.fluidsynth_preset || "0:0");
  const [storageStatus, setStorageStatus] = useState("");
  const [storageBusy, setStorageBusy] = useState(false);
  const downloadControllerRef = useRef(null);
  const loadGenerationRef = useRef(0);
  useEffect(() => () => {
    ++loadGenerationRef.current;
    downloadControllerRef.current?.abort();
  }, []);
  useEffect(() => {
    if (settings.output_fluidsynth || !downloadControllerRef.current) return;
    ++loadGenerationRef.current;
    downloadControllerRef.current.abort();
    downloadControllerRef.current = null;
    setBusy(false);
    setLoadingProgress(null);
    setSelectedBankName(peekFluidSynthEngine()?.soundfontSource?.name ?? "");
  }, [settings.output_fluidsynth]);
  const recalled = useSoundRecallState(soundRecall);
  const noticeRevision = recalled?.revision ?? 0;
  const dismissBankNotice = () => soundRecall?.dismissBankNotice(noticeRevision);
  const recallReference = recalled?.reference;
  const recallPending = ["checking", "waiting", "loading"].includes(recalled?.phase);
  const activeEngine = peekFluidSynthEngine();
  const source = activeEngine?.soundfontSource;
  const storedKeys = useSoundfontCopyKeys();
  const sounds = loadUserSounds();
  const requiredBank = recallReference ?? findSound(restoreSelection(sounds).selection, sounds)?.soundfont;
  const suggestedBank = recallCandidates(requiredBank)[0]?.name ?? "";
  useEffect(() => {
    setLibraryBankName(suggestedBank);
  }, [noticeRevision, suggestedBank]);
  const { playbackBanks, bankState, bankLabel, presetOrigins } = soundfontInventory({
    cache, activeSource: activeEngine?.soundfontId != null ? source : null,
    storedKeys, localFiles: importedSoundfonts, banks, sounds,
    remembered: [readRememberedSoundfont(sessionStorage), readRememberedSoundfont(),
      recalled?.phase === "over-budget" && recalled],
  });
  const requiredNames = soundfontVariantsFor(requiredBank).map(bank => bank.name);
  const lastPlayingBank = useRef("");
  const previousBank = lastPlayingBank.current || readRememberedSoundfont(sessionStorage)?.name;
  const availableRequired = [previousBank, ...requiredNames].find(name =>
    name && requiredNames.includes(name) && bankState(playbackBanks.get(name)) === "available");
  const residentTarget = readySoundfontRecall(requiredBank, activeEngine);
  const residentName = residentTarget?.candidate.name;
  const residentProgram = residentTarget?.candidate.preset;
  const selection = selectedBankName || residentName || availableRequired || "";
  // What the player shows:
  // - Current SoundFont: when a bank can be chosen (loaded or with a copy
  //   here), or while one loads.
  // - Preset and sound controls: when a bank plays, a choosable bank is chosen,
  //   or while one loads. A remembered name that can no longer be chosen
  //   counts for neither.
  const choosableBanks = [...playbackBanks.values()].filter(bank => bank && bankState(bank));
  const loadingBank = busy || recallPending;
  const chosenBank = choosableBanks.some(bank => bank.name === selection) ? selection : "";
  const showCurrentMenu = choosableBanks.length > 0 || loadingBank;
  const showBankControls = activeEngine?.soundfontId != null || !!chosenBank || loadingBank;
  // Remove All acts only on banks with a copy in this browser.
  const copyKeys = new Set([...storedKeys, ...Array.from(importedSoundfonts.values(), soundfontStorageKey)]);
  const hasBrowserCopy = name => {
    const bank = playbackBanks.get(name);
    return !!bank && copyKeys.has(soundfontStorageKey(bank));
  };
  const currentName = presetOrigins.get(selection)?.name ?? selection;
  const playingOrigin = presetOrigins.get(source?.name);

  const removeBank = async bank => {
    const key = soundfontStorageKey(bank);
    await removeSoundfontCopy(key);
    clearPreparedSoundfonts(key);
    importedSoundfonts.delete(bank.name);
    for (const storage of [sessionStorage, localStorage]) {
      const remembered = readRememberedSoundfont(storage);
      if (remembered && soundfontStorageKey(remembered) === key) storage.removeItem(LAST_SOUNDFONT_KEY);
      if (storage.getItem(LAST_BANK_KEY) === bank.name) storage.removeItem(LAST_BANK_KEY);
    }
    rememberSoundSession(settings);
    forgetPerformanceBank(readPerformanceBanks(), key);
    if (settings.output_fluidsynth && noticeRevision === (soundRecall?.state?.revision ?? 0) &&
        matchSoundfontVariant(requiredBank, bank.name)) {
      soundRecall?.bankRemoved(requiredBank);
    }
    setLibraryBankName("");
  };
  useEffect(() => {
    if (source) setBanks(previous => rememberPerformanceBanks(previous, [{
      name: source.name, url: source.url, presets: activeEngine.presets,
    }]));
  }, [source, activeEngine, activeEngine?.presets]);
  useEffect(() => {
    let previousSource;
    const syncEngineState = (nextEngine = peekFluidSynthEngine()) => {
      setPresets(nextEngine?.presets ?? []);
      setCache(nextEngine?.soundfontCache);
      if (nextEngine?.selectedPreset) {
        setPresetValue(`${nextEngine.selectedPreset.bank}:${nextEngine.selectedPreset.program}`);
      }
      if (nextEngine?.soundfontSource?.name) lastPlayingBank.current = nextEngine.soundfontSource.name;
      const nextSource = nextEngine?.soundfontSource?.name ?? "";
      if (!downloadControllerRef.current && nextSource !== previousSource) setSelectedBankName(nextSource);
      previousSource = nextSource;
    };
    syncEngineState();
    return subscribeFluidSynthEngine(syncEngineState);
  // The warm output toggle does not reload the bank. Reopening its controls
  // must reflect the playing engine, not a previously browsed menu candidate.
  }, [settings.output_fluidsynth]);
  const loaded = activeEngine?.soundfontId != null && presets.length > 0;
  const currentBank = playbackBanks.get(currentName);
  const currentBankActive = loaded && (!source || source.name === currentName);
  const availableBank = currentBank && bankState(currentBank) === "available";
  const knownBank = availableBank && banks.find(bank => soundfontStorageKey(bank) === soundfontStorageKey(currentBank));
  const availableKey = availableBank ? soundfontStorageKey(currentBank) : "";
  const availableFile = availableBank ? importedSoundfonts.get(currentName) : null;
  const [fileIndex, setFileIndex] = useState(null);
  const allocationFailures = useRef(new Set());
  useEffect(() => {
    let cancelled = false;
    setFileIndex(null);
    if (availableKey) {
      (async () => {
        const blob = availableFile ?? (await readWorkingSoundfont(availableKey))?.blob;
        if (!blob || cancelled) return;
        const directory = await inspectPresetFile(blob);
        if (!cancelled) setFileIndex({ key: availableKey, file: availableFile, size: blob.size, directory });
      })().catch(error => {
        if (!cancelled) setFileIndex({ key: availableKey, file: availableFile, error: soundfontErrorDetail(error) });
      });
    }
    return () => { cancelled = true; };
  }, [availableKey, availableFile]);
  const index = availableKey && fileIndex?.key === availableKey && fileIndex.file === availableFile ? fileIndex : null;
  const menuPresets = currentBankActive ? presets : index?.directory?.presets ?? knownBank?.presets ?? [];
  const bankKey = currentBank && soundfontStorageKey(currentBank);
  const browseIndividualPresets = !!index?.directory &&
    (!soundfontAdmission(index.size, cache).fitsAlone || allocationFailures.current.has(bankKey));
  const presetControlsReady = menuPresets.length > 0 && (browseIndividualPresets ||
    (!busy && !recallPending && !activeEngine?.pendingSoundfont));
  const program = activeEngine?.selectedPreset;
  const playingIndividualPreset = loaded && playingOrigin?.name === currentName;
  const selectedPreset = presetControlsReady && (currentBankActive || playingIndividualPreset) ? (program ? `${program.bank}:${program.program}` : (playingOrigin?.preset ?? presetValue)) : "";
  const availableProgram = availableBank && (readSavedPreset(soundfontStorageKey(currentBank)) ??
    matchSoundfontVariant(requiredBank, currentName)?.preset);
  const availablePreset = availableBank && menuPresets.find(preset => `${preset.bank}:${preset.program}` === availableProgram);
  const canShutdown = activeEngine || busy || status || selectedBankName || preparationRequest.current || settings.output_fluidsynth;
  const displayedSource = playingOrigin ? playbackBanks.get(playingOrigin.name) : source;
  const storageActionsReady = loaded && !!displayedSource && !activeEngine?.pendingSoundfont &&
    !banks.some(bank => bank.deviceCopy && soundfontStorageKey(bank) === soundfontStorageKey(displayedSource));
  const waitingForSilence = loadingProgress?.phase === "Waiting for silence to load";
  const canCancelLoad = recalled?.phase === "waiting" ||
    (busy && (loadingProgress?.phase === "Downloading" || waitingForSilence) && !!downloadControllerRef.current);
  const cancelLoad = () => {
    if (!canCancelLoad) return;
    if (recalled?.phase === "waiting") {
      soundRecall.cancel();
      return;
    }
    ++loadGenerationRef.current;
    downloadControllerRef.current.abort();
    downloadControllerRef.current = null;
    setBusy(false);
    setLoadingProgress(null);
    setSelectedBankName(source?.name ?? "");
    setStatus(waitingForSilence ? "SoundFont load cancelled." : "Download cancelled.");
  };

  const changeSmoothing = (key, value, commit = false) => {
    const previous = smoothingRef.current;
    const next = normalizeFluidSynthSmoothing({ ...previous, [key]: value });
    // Keep disk-backed browser storage out of the pointer-move path.
    if (commit) {
      try { localStorage.setItem(SMOOTHING_KEY, JSON.stringify(next)); } catch { /* Private storage unavailable. */ }
    }
    if (previous.pressureMs === next.pressureMs && previous.expressionMs === next.expressionMs && previous.minimumMs === next.minimumMs) return;
    smoothingRef.current = next;
    setSmoothing(next);
    soundRecall?.editBankMix({ smoothing: next });
    peekFluidSynthEngine()?.setSmoothing?.(next);
    onWorkingChange?.();
  };

  const canLoadColdBank = () => canLoadColdSoundfont(keysRef?.current);

  const loadSoundFont = async (source, signal, requestedPreset, manual = false, forceFullBank = false) => {
    if (!source) return;
    setFeedbackOwner("current");
    const generation = ++loadGenerationRef.current;
    const current = () => generation === loadGenerationRef.current;
    const soundPreset = matchSoundfontVariant(requiredBank, source.name)?.preset;
    const preferredPreset = requestedPreset ?? soundPreset ?? readSavedPreset(soundfontStorageKey(source)) ??
      (source.name === localStorage.getItem(LAST_BANK_KEY) ? settings.fluidsynth_preset : undefined);
    setBusy(true);
    setStatus(source.url ? "" : `${loaded ? "Replacing" : "Loading"} ${source.name}…`);
    setStorageStatus("");
    setLoadingProgress({
      name: source.name,
      url: source.url ?? "",
      percent: 0,
      phase: source.url ? "Checking stored copy" : "Reading local file",
    });
    const libraryName = source.name;
    const previousSource = peekFluidSynthEngine()?.soundfontSource?.name;
    const previousLibrary = presetOrigins.get(previousSource)?.name ?? previousSource;
    const individualPreset = manual && !forceFullBank && requestedPreset && index?.directory &&
      index.key === soundfontStorageKey(source) &&
      (!soundfontAdmission(index.size, peekFluidSynthEngine()?.soundfontCache ?? cache).fitsAlone ||
        allocationFailures.current.has(soundfontStorageKey(source)));
    try {
      if (individualPreset) {
        const blob = await extractPresetFile(index.directory, requestedPreset, size => {
          signal.throwIfAborted();
          if (!soundfontAdmission(size, peekFluidSynthEngine()?.soundfontCache ?? cache).fitsAlone)
            throw Object.assign(new Error("The selected preset alone exceeds the player memory limit."), {
              code: "SOUNDFONT_MEMORY_CHOICE", forceExtract: true,
            });
        });
        signal.throwIfAborted();
        const programName = menuPresets.find(p => p.bank + ":" + p.program === requestedPreset)?.name;
        const name = source.name.replace(/\.sf2$/i, "") + " – " + programName + " (" + requestedPreset.replace(":", "-") + ").sf2";
        const extractedFrom = { name: source.name, preset: requestedPreset };
        source = new File([blob], name);
        rememberBanks([{ name, extractedFrom }]);
      }
      const result = await loadFluidSynthSoundFont(source, {
        signal,
        preferredPreset,
        canLoadColdBank,
        onWaitingForSilence: () => {
          if (current()) setLoadingProgress(progress => ({ ...progress, url: "",
            phase: "Waiting for silence to load" }));
        },
        onDownloadProgress: ({ loaded: bytesLoaded, total }) => {
          if (!current()) return;
          setLoadingProgress((current) => ({
            ...current,
            percent: total ? Math.min(100, Math.floor((bytesLoaded / total) * 100)) : null,
          }));
        },
        onDownloadComplete: () => {
          if (current()) setLoadingProgress((progress) => ({ ...progress, percent: 100, phase: "Loading instrument" }));
        },
        onBytesReady: async (bankSource, bytes) => {
          if (individualPreset) return;
          try {
            const key = soundfontStorageKey(bankSource);
            // A retained Blob already supplied these bytes; don't rewrite a
            // potentially large bank just to switch back to it.
            if (bankSource.cachedBankKey !== key) await storeSoundfontCopy(bankSource, bankSource instanceof Blob ? bankSource : bytes);
            if (current()) setStorageStatus("");
            if (restoresOnReload("soundfonts")) void navigator.storage?.persist?.().catch(() => {});
          } catch (error) {
            if (current()) setStorageStatus(`Couldn’t save a browser copy of ${bankSource.name}. ${error.message}`);
          }
        },
      });
      if (!current()) return;
      if (individualPreset) {
        rememberImportedSoundfont(source);
        if (restoresOnReload("soundfonts")) void storeSoundfontCopy(source, source).catch(() => {});
      }
      if (previousLibrary !== libraryName) {
        const next = soundfontSmoothing(libraryName, soundPreset ? requiredBank.smoothing :
          { expressionMs: smoothingRef.current.expressionMs });
        smoothingRef.current = next;
        setSmoothing(next);
        peekFluidSynthEngine()?.setSmoothing?.(next);
        soundRecall?.editBankMix({ smoothing: next });
        try { localStorage.setItem(SMOOTHING_KEY, JSON.stringify(next)); } catch { /* Storage is optional. */ }
      }
      dismissBankNotice();
      const nextPresets = result.presets || [];
      setPresets(nextPresets);
      setSelectedBankName(libraryName);
      setLibraryBankName(libraryName);
      if (nextPresets.length) {
        const chosen = result.selectedPreset ??
          nextPresets.find(preset => `${preset.bank}:${preset.program}` === preferredPreset) ?? nextPresets[0];
        const value = `${chosen.bank}:${chosen.program}`;
        setPresetValue(value);
        onChange("fluidsynth_preset", value);

        if (manual) rememberWorkingBank();
        soundRecall?.markManualBankSelection();
        setStatus("");
        setMemoryChoice(null);
      }
      peekFluidSynthEngine()?.setVolume?.(soundSession.readMixer(FLUID_VOLUME_KEY));
      return true;
    } catch (error) {
      if (!current() || error.name === "AbortError") return;
      setStatus(`SoundFont load failed: ${soundfontErrorDetail(error)}`);
      if (error.code === "SOUNDFONT_MEMORY_CHOICE") {
        setMemoryChoice({ name: libraryName, preset: requestedPreset, canExtract: false,
          forceExtract: true, message: error.message });
        setStatus(error.message);
        return false;
      }
      if (individualPreset && isSoundfontAllocationError(error)) {
        setMemoryChoice({ name: libraryName, preset: requestedPreset, canExtract: false,
          forceExtract: true, message: "The browser could not allocate memory for this extracted preset." });
        setStatus("The browser could not allocate memory for this extracted preset.");
        return false;
      }
      if (!individualPreset && manual && isSoundfontAllocationError(error)) {
        allocationFailures.current.add(soundfontStorageKey(source));
        setSelectedBankName(libraryName);
        setMemoryChoice({ name: libraryName, preset: preferredPreset, canExtract: true, forceExtract: false,
          message: "The player could not allocate memory for the whole SoundFont." });
        setStatus("The player could not allocate memory for the whole SoundFont. Choose an individual preset to extract.");
        return false;
      }
      if (individualPreset) return false; // Keep the full bank browsable for another selection.
      const previousEngine = peekFluidSynthEngine();
      if (previousEngine?.soundfontId != null) {
        setPresets(previousEngine.presets || []);
        setSelectedBankName(previousEngine.soundfontSource?.name || "");
        return; // A failed download has not replaced the playing instrument.
      }
      setPresets([]);
      setSelectedBankName("");
      // Keep the controls and failure message visible so the user can retry.
      // A failed instrument load must not change their output preference.

    } finally {
      if (current()) {
        setBusy(false);
        setLoadingProgress(null);
        downloadControllerRef.current = null;
      }
    }
  };

  const replaceForMemory = async (bank, signal) => {
    const report = phase => soundRecall?.setManualLoadProgress(phase, bank.name);
    try {
      const released = () => keysRef?.current?.isSoundInteractionIdle?.() !== false && canLoadColdBank();
      await waitForColdBankGap(released, signal, () => report("waiting"));
      signal.throwIfAborted();
      report("loading");
      const sounds = loadUserSounds();
      const reference = findSound(restoreSelection(sounds).selection, sounds)?.soundfont;
      const preset = matchSoundfontVariant(reference, bank.name)?.preset;
      return await loadSoundFont(bank, signal, preset);
    } finally {
      report(null);
    }
  };

  const selectPreparedSoundBank = async (names, signal) => {
    if (signal.aborted || (soundRecall?.state?.revision ?? 0) !== noticeRevision) return;
    const sounds = loadUserSounds();
    const sound = findSound(restoreSelection(sounds).selection, sounds);
    const reference = sound?.soundfont ?? soundRecall?.state?.reference;
    const variant = soundfontVariantsFor(reference).find(bank => names.includes(bank.name));
    // Preloading another bank leaves the selected sound's playing bank alone.
    const engine = peekFluidSynthEngine();
    if (!variant && engine?.soundfontId != null && !engine.pendingSoundfont &&
      matchSoundfontVariant(reference, engine.soundfontSource?.name)) return;
    const candidate = variant ?? { name: names.at(-1) };
    const source = createSoundfontSource({ name: candidate.name, url: soundfontStorageKey(candidate) });
    const controller = new AbortController();
    downloadControllerRef.current = controller;
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await loadSoundFont(source, controller.signal, candidate.preset, true);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };

  const shutdownPlayer = async () => {
    cancelStartupRestore?.();
    onChange("output_fluidsynth", false);
    preparationRequest.current?.abort();
    soundRecall?.cancel({ quiet: true });
    setFeedbackOwner("current");
    const generation = ++loadGenerationRef.current;
    downloadControllerRef.current?.abort();
    downloadControllerRef.current = null;
    setBusy(true);
    setLoadingProgress(null);
    try {
      await stopFluidSynthEngine({ rememberBank: true });
      if (generation !== loadGenerationRef.current) return;
      setSelectedBankName("");
      setPresets([]);
      setCache(null);
      setStatus("");
      setMemoryChoice(null);
      soundRecall?.markManualBankSelection();

    } catch (error) {
      if (generation === loadGenerationRef.current) setStatus(soundfontErrorDetail(error));
    } finally {
      if (generation === loadGenerationRef.current) setBusy(false);
    }
  };

  const enablePlayer = async () => {
    onChange("output_fluidsynth", true);
    const controller = new AbortController();
    downloadControllerRef.current = controller;
    const { signal } = controller;
    soundRecall?.setManualLoadProgress?.("starting");
    const startupNotice = soundRecall?.manualProgress;
    try {
      await enableFluidPlayer(canLoadColdBank, signal, loadSoundFont, requiredBank);
    } catch (error) {
      if (!signal.aborted) {
        setFeedbackOwner("current");
        setStatus(soundfontErrorDetail(error));
      }
    } finally {
      if (startupNotice && soundRecall.manualProgress === startupNotice) soundRecall.setManualLoadProgress(null);
      if (downloadControllerRef.current === controller) downloadControllerRef.current = null;
    }
  };

  const selectSoundfont = (name, requestedPreset, forceFullBank = false) => {
    const bank = playbackBanks.get(name);
    if (!bank) return;
    setMemoryChoice(null);
    cancelStartupRestore?.();
    setFeedbackOwner("current");
    setStatus("");
    soundRecall?.cancel({ quiet: true });
    if (busy || downloadControllerRef.current) {
      downloadControllerRef.current?.abort();
      downloadControllerRef.current = null;
      ++loadGenerationRef.current;
      setBusy(false);
      setLoadingProgress(null);
    }
    setSelectedBankName(bank.name);
    if (loaded && source && soundfontStorageKey(source) === soundfontStorageKey(bank)) return;
    const bankPreset = requestedPreset ?? readSavedPreset(soundfontStorageKey(bank)) ??
      matchSoundfontVariant(requiredBank, bank.name)?.preset;
    const bankBytes = importedSoundfonts.get(name)?.size ?? (index?.key === soundfontStorageKey(bank) ? index.size : bank.size);
    const bankExceedsBudget = bankBytes != null && !soundfontAdmission(bankBytes,
      peekFluidSynthEngine()?.soundfontCache ?? cache).fitsAlone;
    if (!requestedPreset && bankState(bank) === "available" && bankExceedsBudget) {
      allocationFailures.current.add(soundfontStorageKey(bank));
      setMemoryChoice({ name: bank.name, preset: bankPreset, canExtract: true, forceExtract: false,
        message: `${bank.name} exceeds the current memory allotment.` });
      setStatus(`${bank.name} exceeds the current memory allotment. Choose an individual preset to extract.`);
      return;
    }
    const deviceDownloadOnly = isMobileDevice() && isLargeHostedSoundfont(name);
    if (deviceDownloadOnly && !bankState(bank)) {
      setLibraryBankName(name);
      setStatus("Choose Download to Device in Load SoundFonts to save the full bank.");
      return;
    }
    const controller = new AbortController();
    downloadControllerRef.current = controller;
    const cachedFile = importedSoundfonts.get(bank.name);
    const bankSource = createSoundfontSource({
      cachedBank: cachedFile && soundfontStorageKey(cachedFile) === soundfontStorageKey(bank) ? { blob: cachedFile } : undefined,
      name: bank.name,
      url: soundfontStorageKey(bank),
      allowDownload: !deviceDownloadOnly && HOSTED_SOUNDFONTS.includes(bank.name),
      signal: controller.signal,
      onFileReady: async (file, blob, downloaded) => {
        if (downloaded) {
          try { await storeSoundfontCopy(file, blob); }
          catch (error) {
            if (!controller.signal.aborted) setStorageStatus(`Couldn’t save a browser copy of ${file.name}. ${error.message}`);
          }
          file.cachedBankKey = soundfontStorageKey(file);
        }
        if (!soundfontAdmission(blob.size, peekFluidSynthEngine()?.soundfontCache).fitsAlone) {
          allocationFailures.current.add(soundfontStorageKey(file));
          setMemoryChoice({ name: file.name, preset: bankPreset, canExtract: true, forceExtract: false,
            message: `${file.name} exceeds the current memory allotment.` });
          setStatus(`${file.name} exceeds the current memory allotment. Choose an individual preset to extract.`);
          controller.abort();
          controller.signal.throwIfAborted();
        }
      },
      onPhase: phase => {
        if (downloadControllerRef.current !== controller) return;
        if (phase === "Downloading") dismissBankNotice();
        setLoadingProgress(progress => ({ ...progress, phase }));
      },
    });
    void loadSoundFont(bankSource, controller.signal, requestedPreset, true, forceFullBank);
  };

  const extractSelectedPreset = () => {
    if (!memoryChoice?.canExtract || !memoryChoice.preset) return;
    if (!index?.directory) {
      setStatus("Reading the available bank so its preset can be extracted…");
      return;
    }
    selectSoundfont(memoryChoice.name, memoryChoice.preset);
  };

  // Abort a superseded manual selection before its result can overwrite a
  // recall. Progress events for the same recall leave live mix edits alone.
  useEffect(() => {
    if (!soundRecall) return;
    let revision;
    const synchronizeRecall = () => {
      const state = soundRecall.state;
      if (!state || revision === state.revision) return;
      revision = state.revision;
      preparationRequest.current?.abort();
      setFeedbackOwner("recall");
      ++loadGenerationRef.current;
      downloadControllerRef.current?.abort();
      downloadControllerRef.current = null;
      setBusy(false);
      setLoadingProgress(null);
      setStatus("");
      smoothingRef.current = readFluidSynthSmoothing();
      setSmoothing(smoothingRef.current);
    };
    synchronizeRecall();
    soundRecall.changes.addEventListener("change", synchronizeRecall);
    return () => soundRecall.changes.removeEventListener("change", synchronizeRecall);
  }, [soundRecall]);

  useEffect(() => {
    if (recalled?.phase !== "complete" || !recalled.name) return;
    if (recalled.presets) setPresets(recalled.presets);
    setSelectedBankName(recalled.name);
    setLibraryBankName(recalled.name);
    setPresetValue(recalled.preset);
  }, [recalled]);

  // A prepared bank can remain resident after the current bank is unloaded.
  // Activate that bank through the same cached-bank path as explicit recall.
  useEffect(() => {
    if (!residentName || activeEngine?.soundfontId != null || !settings.output_fluidsynth ||
        recallPending || downloadControllerRef.current || preparationRequest.current ||
        (restoreProgress && restoreProgress.phase !== "complete")) return;
    const target = readySoundfontRecall(requiredBank, peekFluidSynthEngine());
    if (target?.source && target.candidate.name === residentName) {
      const controller = new AbortController();
      downloadControllerRef.current = controller;
      void loadSoundFont(target.source, controller.signal, residentProgram);
    }
    // Only a change in the requested or resident bank starts an activation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [residentName, residentProgram, activeEngine?.soundfontId, settings.output_fluidsynth,
    recallPending, noticeRevision, restoreProgress?.phase]);

  const selectPreset = (event) => {
    if (!currentBankActive) {
      selectSoundfont(currentName, event.currentTarget.value);
      return;
    }
    const [bank, program] = event.currentTarget.value.split(":").map(Number);
    const preset = presets.find((item) => item.bank === bank && item.program === program);
    if (!preset) return;
    selectActiveProgram(peekFluidSynthEngine(), preset, soundRecall, onChange, settings);
    setPresetValue(event.currentTarget.value);
  };

  const currentMessage = feedbackOwner === "recall" ? (recalled?.phase === "over-budget" ? "" : recalled?.message) : feedbackOwner === "current" ? status : "";
  return (
    <fieldset ref={fieldsetRef} class="output-routing-fieldset">
      <legend>
        <b>Built-in SoundFont Player</b>
        <button type="button" class="section-collapse-toggle"
          aria-label={collapsed ? "Show SoundFont Player settings" : "Hide SoundFont Player settings"}
          aria-expanded={!collapsed}
          title={collapsed ? "Toggle to show SoundFont Player settings" : "Toggle to hide SoundFont Player settings"}
          onClick={() => {
            sessionStorage.setItem("hexatone_fluidsynth_collapsed", String(!collapsed));
            setCollapsed(!collapsed);
          }}>
          <span aria-hidden="true" class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`} />
        </button>
      </legend>

      <div class="settings-form__engine-row">
        <span>Use FluidSynth Sounds</span>
        <span class="settings-form__engine-switch">
          <button type="button" class="preset-utility-btn" disabled={!canShutdown}
            onClick={shutdownPlayer}>Shut Down FluidSynth</button>
          <input
            type="checkbox"
            aria-label="Use FluidSynth output" data-binding-target="output_fluidsynth" data-binding-label="FluidSynth"
            checked={!!settings.output_fluidsynth}
            onChange={(event) => event.currentTarget.checked ? void enablePlayer() : onChange("output_fluidsynth", false)}
          />
        </span>
      </div>
      {/* Shut down, the player shows only its on/off row. */}
      {canShutdown && <>

      {!settings.output_fluidsynth && currentMessage && <p role="status" class="settings-form__feedback">{currentMessage}</p>}

      <PrepareSoundfonts onBusyChange={setPreparing} onLoadStart={cancelStartupRestore} onRemove={removeBank} name={presetOrigins.get(libraryBankName)?.name ?? (libraryBankName || playingOrigin?.name || "")} onSelectName={setLibraryBankName} hasBrowserCopy={hasBrowserCopy} activeBankName={() => peekFluidSynthEngine()?.soundfontSource?.name} feedbackOwner={feedbackOwner} onManualSelection={() => { setFeedbackOwner("preload"); setStatus(""); setStorageStatus(""); }} request={preparationRequest} onBanksLoaded={selectPreparedSoundBank} onBankAvailableOrDownloading={name => { if (matchSoundfontVariant(requiredBank, name)) dismissBankNotice(); }} cache={cache} disabled={busy || recallPending} canLoadColdBank={canLoadColdBank}
        onBrowsePresets={name => {
          allocationFailures.current.add(soundfontStorageKey({ name }));
          setSelectedBankName(name);
        }} onReplaceForMemory={replaceForMemory} localFiles={importedSoundfonts} bankState={bankState} playbackBanks={playbackBanks} bankLabel={bankLabel} banks={banks} onRemember={rememberBanks} restoreProgress={restoreProgress}>
      {storageActionsReady ? (
        <div class="fluidsynth-settings__load-row">
          <div class="preset-actions preset-actions--end fluidsynth-settings__prepare-actions">
            <button type="button" class="preset-action-btn" disabled={busy || storageBusy}
              onClick={async () => {
                setStorageBusy(true);
                try {
                  const bank = await readWorkingSoundfont(soundfontStorageKey(displayedSource)).catch(() => null);
                  if (!bank && !(displayedSource instanceof Blob)) throw new Error("The temporary copy is unavailable. Load the SoundFont again.");
                  const blob = bank?.blob ?? displayedSource;
                  saveSoundfontFile(displayedSource.name, blob);
                  rememberBanks([{ name: displayedSource.name, url: displayedSource.url, deviceCopy: true }]);
                } catch (error) { setStorageStatus(`File save failed: ${error.message}`); }
                finally { setStorageBusy(false); }
              }}>Save Current SoundFont</button>
          </div>
        </div>
      ) : null}
      {storageStatus && <p class="settings-form__feedback" role="status">{storageStatus}</p>}
      </PrepareSoundfonts>

      {settings.output_fluidsynth && (
        <>
      {showCurrentMenu && <label>
        Current SoundFont
        <select class="sidebar-input" aria-label="Current SoundFont"
          value={choosableBanks.some(bank => bank.name === currentName) ? currentName : ""}
          disabled={busy && !canCancelLoad} onChange={event => selectSoundfont(event.currentTarget.value)}>
          <option value="" disabled>{choosableBanks.length ? "Choose a SoundFont…" : "Add a bank in Load SoundFonts…"}</option>
          {choosableBanks.map(bank =>
            <option key={bank.name} value={bank.name}>{bankLabel(bank)}</option>)}
        </select>
      </label>}
      {canCancelLoad && <div class="fluidsynth-settings__load-row">
        <div class="preset-actions preset-actions--end fluidsynth-settings__prepare-actions">
          <button type="button" class="preset-action-btn" onClick={cancelLoad}>
            {waitingForSilence || recalled?.phase === "waiting" ? "Cancel Load" : "Cancel Download"}
          </button>
        </div>
      </div>}

          {showBankControls && <>
          <label>
            Preset
            <select
              class="sidebar-input"
              aria-label="FluidSynth preset"
              value={selectedPreset}
              disabled={!presetControlsReady}
              onChange={selectPreset}
            >
              {!presetControlsReady ? <option value="">{busy ? "Loading instrument…" : index?.error ? `Cannot read presets: ${index.error}` : "Load the selected SoundFont first"}</option> : null}
              {presetControlsReady && !currentBankActive && !playingIndividualPreset && <option value="" disabled>
                {availablePreset ? `${availablePreset.name} (available)` : "Choose a preset to load…"}
              </option>}
              {(presetControlsReady ? menuPresets : []).map((preset) => (
                <option
                  key={`${preset.bank}:${preset.program}`}
                  value={`${preset.bank}:${preset.program}`}
                >
                  {preset.name} (bank {preset.bank}, program {preset.program})
                </option>
              ))}
            </select>
          </label>
          <TimingOffsetFader session={soundSession}
            parameter="timing_offset_fluidsynth" engineLabel="FluidSynth" />
          <MixerFader session={soundSession} parameter={FLUID_VOLUME_KEY} label="Volume"
            ariaLabel="FluidSynth volume" max={127} defaultValue={100} disabled={!loaded} />
          <MixerFader session={soundSession} parameter={REVERB_KEY} label="Reverb"
            ariaLabel="FluidSynth reverb" max={127} defaultValue={20} disabled={!loaded} />

          {!collapsed && <>
          {[["pressureMs", "Pressure Smoothing (ms)"], ["expressionMs", "Expression Y Smoothing (ms)"]].map(([key, label]) => (
            <label key={key}>
              <span class={smoothing[key] === 0 ? "fluidsynth-settings__smoothing-off" : undefined}>{label}</span>
              <span class="sidebar-input settings-form__range-row">
                <CustomRangeSlider ariaLabel={label} min={0} max={500} step={1}
                  defaultValue={0} value={smoothing[key]} disabled={!loaded}
                  onInputValue={(value) => changeSmoothing(key, value)}
                  onCommitValue={(value) => changeSmoothing(key, value, true)} />
                <span class="settings-form__range-value">{smoothing[key] === 0 ? "off" : smoothing[key]}</span>
              </span>
            </label>
          ))}

          <label>
            <span class={smoothing.minimumMs === 0 ? "fluidsynth-settings__smoothing-off" : undefined}>Minimum Smoothing (ms)</span>
            <span class="sidebar-input settings-form__range-row">
              <CustomRangeSlider ariaLabel="Minimum Smoothing (ms)" min={0}
                max={Math.min(...[smoothing.pressureMs, smoothing.expressionMs].filter(ms => ms > 0), 500)}
                step={1} defaultValue={0} value={smoothing.minimumMs}
                disabled={!loaded || (!smoothing.pressureMs && !smoothing.expressionMs)}
                onInputValue={value => changeSmoothing("minimumMs", value)}
                onCommitValue={value => changeSmoothing("minimumMs", value, true)} />
              <span class="settings-form__range-value">{smoothing.minimumMs}</span>
            </span>
          </label>

          </>}
          </>}

      {recalled?.phase === "waiting" && <p class="settings-form__feedback" role="status">
        Waiting for silence to load {recalled.name}…
      </p>}
      {busy && loadingProgress ? (
        <div
          class="settings-form__feedback fluidsynth-settings__download-status"
          role="status"
          aria-live="polite"
        >
          <p>
            {loadingProgress.phase} {loadingProgress.name}
            {loadingProgress.url ? (
              <>
                {" — "}
                <a href={loadingProgress.url} target="_blank" rel="noreferrer">
                  {loadingProgress.url}
                </a>
              </>
            ) : null}
          </p>
          {loadingProgress.phase !== "Downloading" ? null : loadingProgress.percent == null ? (
            <p>Download progress unavailable</p>
          ) : (
            <p>
              <progress
                aria-label={`Loading ${loadingProgress.name}`}
                max="100"
                value={loadingProgress.percent}
              />{" "}
              {loadingProgress.percent}%
            </p>
          )}
        </div>
      ) : currentMessage ? (
        <div class="settings-form__feedback">
          <p role="status">{currentMessage}</p>
          {memoryChoice && <div class="preset-actions">
            {memoryChoice.canExtract && memoryChoice.preset && <button type="button" class="preset-action-btn"
              disabled={busy || !index?.directory} onClick={extractSelectedPreset}>
              Extract selected preset
            </button>}
          </div>}
          {memoryChoice?.canExtract && memoryChoice.preset && !index?.directory &&
            <p>Reading the available bank so its preset can be extracted…</p>}
          {memoryChoice?.canExtract && !memoryChoice.preset && <p>Select a preset in the Preset menu to extract it.</p>}
        </div>
      ) : null}
        </>
      )}
      </>}
    </fieldset>
  );
};

FluidSynthSettings.propTypes = {
  settings: PropTypes.object.isRequired,
  onChange: PropTypes.func.isRequired,
  soundRecall: PropTypes.object,
  soundSession: PropTypes.object,
  keysRef: PropTypes.object,
  onWorkingChange: PropTypes.func,
  restoreProgress: PropTypes.object,
};

export default FluidSynthSettings;
