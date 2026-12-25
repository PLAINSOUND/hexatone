import { useEffect, useRef, useState } from "preact/hooks";
import { soundfontAdmission, soundfontCacheBudget } from "../../shared/audio/fluidsynth/cache-budget.js";
import { isSoundfontAllocationError, soundfontErrorDetail } from "../../shared/audio/fluidsynth/load-error.js";
import { isMobileDevice } from "../../shared/ui/device.js";
import { catalogDownloadMB, needsSizeLookup, HOSTED_SOUNDFONTS, hostedSoundfontUrl, isLargeHostedSoundfont } from "../../shared/audio/fluidsynth/soundfont-catalog.js";
import { clearPreparedSoundfonts, loadFluidSynthSoundFont, peekFluidSynthEngine } from "../../shared/audio/fluidsynth/index.js";
import { createSoundfontSource, remoteSoundfontSize } from "../../shared/audio/fluidsynth/soundfont-source.js";
import { markSoundfontDownload, readWorkingSoundfont, saveSoundfontFile, soundfontStorageKey, storeSoundfontCopy } from "../../shared/audio/fluidsynth/soundfont-storage.js";
import { askConfirm } from "../../shared/ui/page-dialog.jsx";

// Binary sizes, labelled MB/GB: used in MB ("1,830 MB"), the limit in GB
// from 1 GB up ("3 GB", "1.5 GB").
export const formatMB = bytes => `${Math.ceil(bytes / (1024 * 1024)).toLocaleString()} MB`;
export function formatMemory(bytes) {
  const mib = bytes / (1024 * 1024);
  return mib < 1024 ? formatMB(bytes) : `${Math.round(mib / 1024 * 10) / 10} GB`;
}

// A preload that does not fit alongside the others loads when it is chosen.
function loadFailures(failures) {
  const messages = new Set();
  for (const { name, reason } of failures) {
    if (/memory budget exceeded/i.test(reason)) {
      messages.add(/notes still sounding/i.test(reason)
        ? `No room for ${name} while notes sound; it loads when chosen`
        : `Memory full; ${name} loads when chosen`);
    }
    else messages.add(reason.tooLarge ? reason.text : `Couldn't load ${name}: ${soundfontErrorDetail(reason)}`);
  }
  return [...messages].join(" · ");
}

export default function PrepareSoundfonts({ onBusyChange, onLoadStart, onRemove, name, onSelectName, activeBankName, hasBrowserCopy, request, cache, disabled, canLoadColdBank, onBrowsePresets, banks, onRemember, onBankAvailableOrDownloading, onBanksLoaded, onManualSelection, playbackBanks, bankState, localFiles, onReplaceForMemory, bankLabel, feedbackOwner, restoreProgress, hidden = false, children }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  const [status, setStatus] = useState("");
  const [unloadingBanks, setUnloadingBanks] = useState([]);
  const [download, setDownload] = useState(null);
  const beginManual = () => {
    setUnloadingBanks([]);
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
    if (!downloadable || !needsSizeLookup(name)) return;
    const controller = new AbortController();
    remoteSoundfontSize(hostedSoundfontUrl(name), controller.signal).then(bytes => {
      if (!controller.signal.aborted) setSizeResult({ name, bytes });
    }).catch(() => {});
    return () => controller.abort();
  }, [name, downloadable]);
  const measuredBytes = sizeResult?.name === name && sizeResult.bytes;
  const sizeMB = measuredBytes ? measuredBytes / 1e6 : catalogMB;
  const mobile = isMobileDevice();
  // Saving a hosted bank as a file is always an option before it is in the browser.
  const directDownload = !state && !busy && HOSTED_SOUNDFONTS.includes(name);
  const deviceDownloadOnly = mobile && directDownload && isLargeHostedSoundfont(name);
  const residentNames = names.filter(candidate => bankState(reference(candidate)) === "loaded");
  const waitingForUnload = unloadingBanks.filter(bank => residentNames.includes(bank));
  useEffect(() => {
    if (unloadingBanks.length && !waitingForUnload.length) setUnloadingBanks([]);
  }, [unloadingBanks, waitingForUnload]);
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
        const count = banks.length > 1 ? ` (${index + 1}/${banks.length})` : "";
        const hosted = typeof bank === "string" && HOSTED_SOUNDFONTS.includes(bankName);
        show(`Loading ${bankName}${count}`);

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
                throw new Error("Download to Device first");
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
              show(`${downloading ? "Downloading" : "Loading"} ${bankName}${count}`);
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
              show(`Loading ${bankName}${count}`);
            },
            onWaitingForSilence: () => show(`${bankName} loads when notes stop`),
          });
          signal.throwIfAborted();
          if (result?.presets?.length) onRemember([{ name: bankName, url: source.url, presets: result.presets }]);
          loadedNames.push(bankName);
          if (!signal.aborted) onBankAvailableOrDownloading?.(bankName);
        } catch (error) {
          signal.throwIfAborted();
          const tooLarge = admission?.fitsAlone === false || error.blockedBy === "too-large" ||
            isSoundfontAllocationError(error);
          if (/memory budget exceeded/i.test(error.message) && !tooLarge &&
              memory?.estimatedBytes > 0 && admission?.fitsAlone) {
            signal.throwIfAborted();
            const replacement = retainedBlob ? createSoundfontSource({
              name: bankName, url: keyFor(bankName), cachedBank: { blob: retainedBlob }, signal,
            }) : source;
            await onReplaceForMemory(replacement, signal);
            continue;
          }
          if (tooLarge) onBrowsePresets(bankName);
          errors.push({ name: bankName, reason: tooLarge
            ? { tooLarge: true, text: `${bankName} is too large to preload; choose it in Current SoundFont to load one preset.` }
            : error.message });
        }
      }
      if (loadedNames.length && !signal.aborted) await onBanksLoaded?.(loadedNames, signal);
      // Show the playing bank afterwards; without one, the last bank loaded.
      const shown = activeBankName?.() || banks.at(-1)?.name;
      if (!signal.aborted && shown) onSelectName(shown);
      show(loadFailures(errors));
    } catch (error) {
      show(error.name === "AbortError" ? "" : error.message);
    } finally {
      if (request.current === controller) {
        markSoundfontDownload(null);
        request.current = null;
        setBusy(false);
        setDownload(null);
      }
    }
  };
  // Remove All deletes browser copies; loaded banks without one need Unload All.
  const removableNames = names.filter(candidate => hasBrowserCopy?.(candidate));
  function unloadBanks(bankNames) {
    for (const bankName of bankNames) clearPreparedSoundfonts(keyFor(bankName));
    onRemember(bankNames.map(reference), false);
    setUnloadingBanks(bankNames);
  }
  async function removeAll() {
    if (!(await askConfirm(`Remove ${removableNames.length === 1 ? removableNames[0] : `all ${removableNames.length} SoundFonts`} from this browser?`,
      { confirmLabel: "Remove" }))) return;
    beginManual();
    setBusy(true);
    const failed = [];
    try {
      for (const bankName of removableNames) {
        try {
          await onRemove(reference(bankName));
        } catch { failed.push(bankName); }
      }
      setUnsavedCopies(previous => previous.filter(candidate => !removableNames.includes(candidate) || failed.includes(candidate)));
      if (failed.length) setStatus(`Couldn't remove ${failed.join(", ")}`);
    } finally { setBusy(false); }
  }
  // Hidden stays mounted, so collapsing never aborts a load in progress.
  if (hidden) return null;
  return <>
    {/* Any .sf2/.sf3 imported here joins the Load SoundFonts menu. */}
    <div class="preset-actions preset-actions--end fluidsynth-settings__import-row">
      <button type="button" class="preset-action-btn" disabled={disabled || busy}
        onClick={() => localInput.current?.click()}>Import Local SoundFont(s)</button>
      <input ref={localInput} type="file" multiple aria-label="Local SoundFonts to load"
        class="settings-form__hidden-file-input" disabled={disabled || busy} onChange={event => {
          const input = event.currentTarget;
          const files = Array.from(input.files ?? []);
          input.value = "";
          if (!files.length) return;
          beginManual();
          if (files.some(file => !/\.(sf2|sf3)$/i.test(file.name))) {
            setStatus("Only .sf2 and .sf3 files");
          } else void prepare(files);
        }} />
    </div>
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
    <div class="fluidsynth-settings__load-row">
      {/* Text left, the menu's buttons right; when both don't fit, the buttons
          go above the text (wrap-reverse), next to the menu they act on. */}
      <div class="fluidsynth-settings__status-row">
        {downloadable && !!sizeMB &&
          <span class="settings-form__feedback fluidsynth-settings__download-size">Download ca. {Math.round(sizeMB)} MB</span>}
      <div class="preset-actions preset-actions--end fluidsynth-settings__prepare-actions fluidsynth-settings__menu-buttons">
        {name && (state || (!HOSTED_SOUNDFONTS.includes(name) && references.has(name))) &&
          <button type="button" class="preset-action-btn" disabled={disabled || busy}
            onClick={async () => {
              beginManual();
              setBusy(true);
              try {
                await onRemove(reference(name));
                setUnsavedCopies(previous => previous.filter(candidate => candidate !== name));
              } catch (error) { setStatus(`Couldn't remove ${name}: ${soundfontErrorDetail(error)}`); }
              finally { setBusy(false); }
            }}>Remove</button>}
        {directDownload && <button title="Saves the bank file to this device." type="button" class="preset-action-btn" onClick={() => {
          const link = document.createElement("a");
          link.href = hostedSoundfontUrl(name);
          link.download = name;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.click();
          onRemember([{ ...reference(name), deviceCopy: true }]);
        }}>Download to Device</button>}
        {/* Shown only when it can act: cancel a load, or load/download the chosen bank. */}
        {!deviceDownloadOnly && (busy || (name && state !== "loaded" && (state || HOSTED_SOUNDFONTS.includes(name)))) &&
          <button type="button" class="preset-action-btn" disabled={!busy && disabled}
          title={busy || state === "available" ? undefined : "Adds the bank to this browser."}
          onClick={() => busy ? request.current?.abort() : void prepare([name])}>
          {busy ? (download ? "Cancel Download" : "Cancel Load") : state === "available" ? "Load" : "Download to Hexatone"}
        </button>}
        {state === "loaded" &&
          <button type="button" class="preset-action-btn" disabled={disabled || busy} onClick={() => {
            beginManual();
            unloadBanks([name]);
          }}>Unload</button>}
      </div>
      </div>
    </div>
    {feedbackOwner === "restore" && restoreProgress && restoreProgress.phase !== "complete" &&
      <p role="status" class="settings-form__feedback">
        {restoreProgress.phase === "starting" ? "Loading saved SoundFonts" :
          restoreProgress.phase === "waiting" ? `${restoreProgress.name} loads when notes stop`
            : `Loading ${restoreProgress.name} (${restoreProgress.index}/${restoreProgress.total})`}
      </p>}
    {feedbackOwner === "restore" && !!deferredBanks.length && <p class="settings-form__feedback">
      Couldn't reload {[...new Set(deferredBanks.map(bank => bank.name))].join(", ")}
    </p>}
    <div class="fluidsynth-settings__bank-summary">
      <p class="settings-form__feedback">Loaded: {residentNames.join(", ") || "None"}</p>
      {/* Memory, with Unload All and Remove All beside it when they would do something. */}
      {(Number.isFinite(cache?.estimatedBytes) || residentNames.length > 0 || removableNames.length > 0) &&
        <div class="fluidsynth-settings__summary-line">
          {Number.isFinite(cache?.estimatedBytes) ? <p class="settings-form__feedback">
            Memory: {formatMB(cache.estimatedBytes)} of {formatMemory(cache?.budgetBytes ?? soundfontCacheBudget())}
          </p> : <span />}
          {(residentNames.length > 0 || removableNames.length > 0) && <div class="preset-actions preset-actions--end">
            {residentNames.length > 0 && <button type="button" class="preset-action-btn" disabled={disabled || busy}
              onClick={() => { beginManual(); unloadBanks(residentNames); }}>Unload All</button>}
            {removableNames.length > 0 && <button type="button" class="preset-action-btn" disabled={disabled || busy}
              onClick={removeAll}>Remove All</button>}
          </div>}
        </div>}
    </div>
    {feedbackOwner === "preload" && !!waitingForUnload.length && <p role="status" class="settings-form__feedback">
      {waitingForUnload.join(", ")} {waitingForUnload.length === 1 ? "unloads" : "unload"} when notes stop
    </p>}
    {feedbackOwner === "preload" && status && <p role="status" class="settings-form__feedback">{status}
      {download && <> <progress aria-label={`Downloading ${download.name}`} max="100" value={download.percent} />
        {download.percent != null && ` ${download.percent}%`}</>}
    </p>}
    {!!unsavedCopies.length && <p class="settings-form__feedback">
      {unsavedCopies.join(", ")} not saved in browser; add again after reload
    </p>}
    {state === "available" && !references.get(name)?.deviceCopy && <div class="preset-actions preset-actions--end">
      <button type="button" class="preset-action-btn" onClick={async () => {
        try {
          const blob = localFiles.get(name) ?? (await readWorkingSoundfont(keyFor(name)))?.blob;
          if (!blob) throw new Error("copy unavailable");
          saveSoundfontFile(name, blob);
          onRemember([{ ...reference(name), deviceCopy: true }]);
        } catch (error) { beginManual(); setStatus(`Couldn't save: ${error.message}`); }
      }}>Save Selected SoundFont</button>
    </div>}
    {children}
  </>;
}
