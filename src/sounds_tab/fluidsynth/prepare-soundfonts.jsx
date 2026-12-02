import { useEffect, useRef, useState } from "preact/hooks";
import { soundfontAdmission, soundfontCacheBudget } from "../../shared/audio/fluidsynth/cache-budget.js";
import { isSoundfontAllocationError, soundfontErrorDetail } from "../../shared/audio/fluidsynth/load-error.js";
import { isMobileDevice } from "../../shared/ui/device.js";
import { catalogDownloadMB, HOSTED_SOUNDFONTS, hostedSoundfontUrl, isLargeHostedSoundfont } from "../../shared/audio/fluidsynth/soundfont-catalog.js";
import { clearPreparedSoundfonts, loadFluidSynthSoundFont, peekFluidSynthEngine } from "../../shared/audio/fluidsynth/index.js";
import { createSoundfontSource, remoteSoundfontSize } from "../../shared/audio/fluidsynth/soundfont-source.js";
import { markSoundfontDownload, readWorkingSoundfont, saveSoundfontFile, soundfontStorageKey, storeSoundfontCopy } from "../../shared/audio/fluidsynth/soundfont-storage.js";

const formatMiB = bytes => `${Math.ceil(bytes / (1024 * 1024)).toLocaleString()} MiB`;

function loadFailures(failures) {
  const messages = new Set();
  for (const { name, reason } of failures) {
    if (/memory budget exceeded/i.test(reason)) {
      messages.add('Preload memory full. Please select the desired soundfont manually in "Current SoundFont".');
    }
    else if (isSoundfontAllocationError(reason)) messages.add(soundfontErrorDetail(reason));
    else {
      const detail = soundfontErrorDetail(reason);
      messages.add(`Could not load ${name}: ${detail}`);
    }
  }
  return [...messages].join(" · ");
}

export default function PrepareSoundfonts({ onBusyChange, onLoadStart, onRemove, name, onSelectName, request, cache, disabled, canLoadColdBank, onBrowsePresets, banks, onRemember, onBankAvailableOrDownloading, onBanksLoaded, onManualSelection, playbackBanks, bankState, localFiles, onReplaceForMemory, bankLabel, feedbackOwner, restoreProgress, children }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  const [status, setStatus] = useState("");
  const [unloadingBank, setUnloadingBank] = useState(null);
  const [download, setDownload] = useState(null);
  const beginManual = () => {
    setUnloadingBank(null);
    setStatus("");
    onManualSelection?.();
  };
  const [unsavedCopies, setUnsavedCopies] = useState([]);
  const localInput = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.abort(); request.current = null; };
  }, [request]);
  const names = [...playbackBanks.keys()];
  const references = new Map(banks.map(bank => [bank.name, bank]));
  const reference = name => playbackBanks.get(name);
  const keyFor = name => soundfontStorageKey(reference(name));
  const state = name && bankState(reference(name));
  const downloadable = !state && HOSTED_SOUNDFONTS.includes(name);
  const catalogMB = catalogDownloadMB(name);
  const [sizeResult, setSizeResult] = useState(null);
  useEffect(() => {
    if (!downloadable || catalogMB) return;
    const controller = new AbortController();
    remoteSoundfontSize(hostedSoundfontUrl(name), controller.signal).then(bytes => {
      if (!controller.signal.aborted) setSizeResult({ name, bytes });
    }).catch(() => {});
    return () => controller.abort();
  }, [name, downloadable, catalogMB]);
  const sizeText = catalogMB ? `about ${catalogMB} MB` :
    sizeResult?.name !== name ? "checking…" : sizeResult.bytes ? `${(sizeResult.bytes / 1e6).toFixed(1)} MB` : "unavailable";
  const mobile = isMobileDevice();
  const directDownload = !state && !busy && HOSTED_SOUNDFONTS.includes(name) && (mobile || isLargeHostedSoundfont(name));
  const deviceDownloadOnly = mobile && directDownload && isLargeHostedSoundfont(name);
  const residentNames = names.filter(candidate => bankState(reference(candidate)) === "loaded");
  const waitingForUnload = unloadingBank && residentNames.includes(unloadingBank);
  useEffect(() => {
    if (unloadingBank && !waitingForUnload) setUnloadingBank(null);
  }, [unloadingBank, waitingForUnload]);
  const deferredBanks = restoreProgress?.unavailable?.filter(({ name }) =>
    references.get(name)?.preload && !residentNames.includes(name)) ?? [];
  const saveCopy = (source, bytes) => {
    return storeSoundfontCopy(source, bytes).then(() => {
      if (mounted.current) setUnsavedCopies(names => names.filter(name => name !== source.name));
      return true;
    }, () => {
      if (mounted.current) setUnsavedCopies(names => [...new Set([...names, source.name])]);
      return false;
    });
  };
  const prepare = async (banks) => {
    if (request.current) return;
    onLoadStart?.();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const errors = [];
    const loadedNames = [];
    const show = message => {
      if (request.current === controller) setStatus(message);
    };
    beginManual();
    setBusy(true);
    try {
      for (const [index, bank] of banks.entries()) {
        signal.throwIfAborted();
        const bankName = typeof bank === "string" ? bank : bank.name;
        setDownload(null);
        let downloading = false;
        onRemember([typeof bank === "string" ? reference(bank) : bank], true);
        const prefix = banks.length > 1 ? `${index + 1} of ${banks.length} · ` : "";
        const hosted = typeof bank === "string" && HOSTED_SOUNDFONTS.includes(bankName);
        show(`${prefix}Loading ${bankName}…`);

        let source;
        let retainedBlob;
        let admission;
        let memory;
        const checkAdmission = size => {
          memory = peekFluidSynthEngine()?.soundfontCache ?? cache;
          admission = soundfontAdmission(size, memory);
          if (!admission.fitsAlongside) throw new Error("SoundFont memory budget exceeded");
        };
        try {
          source = typeof bank === "string" ? createSoundfontSource({
            name: bankName, url: keyFor(bankName), allowDownload: hosted && !(isMobileDevice() && isLargeHostedSoundfont(bankName)), signal, cachedBank: localFiles.has(bankName) ? { blob: localFiles.get(bankName) } : undefined,
            onFileReady: async (file, blob, downloaded) => {
              if (downloaded) {
                downloading = false;
                setDownload(null);
              }
              retainedBlob = blob;
              if (downloaded) markSoundfontDownload(soundfontStorageKey(file));
              if (downloaded && !await saveCopy(file, blob))
                throw new Error("Save the downloaded SoundFont to your device before loading it.");
              signal.throwIfAborted();
              checkAdmission(blob.size);
            },
            onPhase: phase => {
              if (signal.aborted) return;
              downloading = phase === "Downloading";
              if (downloading) {
                setDownload({ name: bankName });
                onBankAvailableOrDownloading?.(bankName);
              }
              show(`${prefix}${phase} ${bankName}…`);
            },
          }) : bank;
          if (typeof bank !== "string") {
            if (soundfontAdmission(bank.size, cache).fitsAlone) void saveCopy(bank, bank);
            // The engine reserves room for a local File before reading its bytes.
            if (!peekFluidSynthEngine()?.soundfontCache?.supportsBankReservation ||
                !soundfontAdmission(bank.size, cache).fitsAlone) checkAdmission(bank.size);
          }
          const result = await loadFluidSynthSoundFont(source, {
            prepareOnly: true, reserveForPreload: true, signal, canLoadColdBank,
            onDownloadProgress: ({ loaded, total }) => {
              if (downloading && !signal.aborted)
                setDownload({ name: bankName, percent: total ? Math.min(100, Math.floor(100 * loaded / total)) : undefined });
            },
            onDownloadComplete: () => {
              if (signal.aborted) return;
              setDownload(null);
              show(`${prefix}Loading ${bankName}…`);
            },
            onWaitingForSilence: () => show(`${prefix}Waiting for silence to load ${bankName}…`),
          });
          signal.throwIfAborted();
          if (result?.presets?.length) onRemember([{ name: bankName, url: source.url, presets: result.presets }]);
          loadedNames.push(bankName);
          if (!signal.aborted) onBankAvailableOrDownloading?.(bankName);
        } catch (error) {
          signal.throwIfAborted();
          if (/memory budget exceeded/i.test(error.message) &&
              memory?.estimatedBytes > 0 && admission?.fitsAlone) {
            signal.throwIfAborted();
            const replacement = retainedBlob ? createSoundfontSource({
              name: bankName, url: keyFor(bankName), cachedBank: { blob: retainedBlob }, signal,
            }) : source;
            await onReplaceForMemory(replacement, signal);
            continue;
          }
          if (admission?.fitsAlone === false || isSoundfontAllocationError(error)) onBrowsePresets(bankName);
          errors.push({ name: bankName, reason: admission?.fitsAlone === false
            ? `This bank needs ${formatMiB(admission.estimate)} estimated. The player limit is ${formatMiB(admission.budget)}. Choose an individual preset in Current SoundFont.`
            : error.message });
        }
      }
      if (loadedNames.length && !signal.aborted) await onBanksLoaded?.(loadedNames, signal);
      const lastBank = banks.at(-1);
      if (!signal.aborted && lastBank?.name) onSelectName(lastBank.name);
      show(loadFailures(errors));
    } catch (error) {
      show(error.name === "AbortError" ? "Loading cancelled." : error.message);
    } finally {
      if (request.current === controller) {
        markSoundfontDownload(null);
        request.current = null;
        setBusy(false);
        setDownload(null);
      }
    }
  };
  return <>
    <label>
      Load SoundFonts
      <select class="sidebar-input" value={name} disabled={disabled || busy}
        onChange={event => { onSelectName(event.currentTarget.value); beginManual(); }}>
        <option value="">Choose a bank…</option>
        {names.map(candidate => <option key={candidate} value={candidate}>
          {bankLabel(reference(candidate))}
        </option>)}
      </select>
    </label>
    {downloadable && <p class="settings-form__feedback">Download size: {sizeText}</p>}
    <div class="fluidsynth-settings__load-row">
      <div class="preset-actions preset-actions--end fluidsynth-settings__prepare-actions">
        {name && (state || (!HOSTED_SOUNDFONTS.includes(name) && references.has(name))) &&
          <button type="button" class="preset-action-btn" disabled={disabled || busy}
            onClick={async () => {
              beginManual();
              setBusy(true);
              try {
                await onRemove(reference(name));
                setUnsavedCopies(previous => previous.filter(candidate => candidate !== name));
              } catch (error) { setStatus(`Could not remove ${name}: ${soundfontErrorDetail(error)}`); }
              finally { setBusy(false); }
            }}>Remove</button>}
        {directDownload && <button type="button" class="preset-action-btn" onClick={() => {
          const link = document.createElement("a");
          link.href = hostedSoundfontUrl(name);
          link.download = name;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.click();
          onRemember([{ ...reference(name), deviceCopy: true }]);
        }}>Download to Device</button>}
        {!deviceDownloadOnly && (busy || state !== "loaded") && <button type="button" class="preset-action-btn"
          disabled={!busy && (disabled || !name || (!state && !HOSTED_SOUNDFONTS.includes(name)))}
          onClick={() => busy ? request.current?.abort() : void prepare([name])}>
          {busy ? (download ? "Cancel Download" : "Cancel Load") : state === "available" ? "Load" : "Download to Hexatone"}
        </button>}
        {state === "loaded" &&
          <button type="button" class="preset-action-btn" disabled={disabled || busy} onClick={() => {
            beginManual();
            clearPreparedSoundfonts(keyFor(name));
            onRemember([reference(name)], false);
            setUnloadingBank(name);
          }}>Unload</button>}
        <button type="button" class="preset-action-btn" disabled={disabled || busy}
          onClick={() => localInput.current?.click()}>Import a Local SoundFont</button>
        <input ref={localInput} type="file" multiple aria-label="Local SoundFonts to load"
          class="settings-form__hidden-file-input" disabled={disabled || busy} onChange={event => {
            const input = event.currentTarget;
            const files = Array.from(input.files ?? []);
            input.value = "";
            if (!files.length) return;
            beginManual();
            if (files.some(file => !/\.(sf2|sf3)$/i.test(file.name))) {
              setStatus("Choose SoundFont files in .sf2 or .sf3 format.");
            } else void prepare(files);
          }} />
      </div>
    </div>
    {feedbackOwner === "restore" && restoreProgress && restoreProgress.phase !== "complete" &&
      <p role="status" class="settings-form__feedback">
        {restoreProgress.phase === "starting" ? "Restoring saved SoundFonts…" :
          `${restoreProgress.phase === "waiting" ? "Waiting for silence to load" : "Loading"} ${restoreProgress.name} (${restoreProgress.index} of ${restoreProgress.total})…`}
      </p>}
    {feedbackOwner === "restore" && !!deferredBanks.length && <p class="settings-form__feedback">
      Could not reload: {[...new Set(deferredBanks.map(bank => bank.name))].join(", ")}
    </p>}
    <div class="fluidsynth-settings__bank-summary">
      <p class="settings-form__feedback">Loaded: {residentNames.join(", ") || "None"}</p>
      <p class="settings-form__feedback">
        {residentNames.length && !Number.isFinite(cache?.estimatedBytes)
          ? "Checking SoundFont memory…"
          : `SoundFonts in memory: ${formatMiB(cache?.estimatedBytes ?? 0)} estimated of ${formatMiB(cache?.budgetBytes ?? soundfontCacheBudget())}.`}
      </p>
    </div>
    {feedbackOwner === "preload" && waitingForUnload && <p role="status" class="settings-form__feedback">
      {unloadingBank} will unload when the player is silent.
    </p>}
    {feedbackOwner === "preload" && status && <p role="status" class="settings-form__feedback">{status}
      {download && <> <progress aria-label={`Downloading ${download.name}`} max="100" value={download.percent} />
        {download.percent != null && ` ${download.percent}%`}</>}
    </p>}
    {!!unsavedCopies.length && <p class="settings-form__feedback">
      Could not save browser copies of {unsavedCopies.join(", ")}. These files may need to be added again after reload.
    </p>}
    {state === "available" && !references.get(name)?.deviceCopy && <div class="preset-actions preset-actions--end">
      <button type="button" class="preset-action-btn" onClick={async () => {
        try {
          const blob = localFiles.get(name) ?? (await readWorkingSoundfont(keyFor(name)))?.blob;
          if (!blob) throw new Error("The browser copy is unavailable.");
          saveSoundfontFile(name, blob);
          onRemember([{ ...reference(name), deviceCopy: true }]);
        } catch (error) { beginManual(); setStatus(`File save failed: ${error.message}`); }
      }}>Save Selected SoundFont</button>
    </div>}
    {children}
  </>;
}
