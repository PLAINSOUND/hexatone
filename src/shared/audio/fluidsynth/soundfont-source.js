/** Cache-first SoundFont file access, independent of UI and native loading. */
import { isSoundfontAllocationError } from "./load-error.js";
import { catalogDownloadMB, fullBankEdition, hostedSoundfontUrl, isSlimSoundfont, soundfontVariantsFor } from "./soundfont-catalog.js";
import { readWorkingSoundfont, soundfontStorageKey } from "./soundfont-storage.js";
import { isMobileDevice } from "../../ui/device.js";

function responseFileSize(response) {
  const size = Number(response.headers.get("content-length"));
  return !response.headers.get("content-encoding") && Number.isSafeInteger(size) && size > 0 ? size : null;
}

export async function remoteSoundfontSize(url, signal) {
  try {
    const headers = await fetch(url, { method: "HEAD", mode: "cors", signal });
    return headers.ok ? responseFileSize(headers) : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

async function readResponseWithProgress(response, onProgress) {
  if (!response.body) return response.blob();
  const total = responseFileSize(response);
  let loaded = 0;
  // Let the browser back the Blob with temporary storage. Avoid building a
  // second bank-sized JS buffer just to make a downloadable copy.
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      onProgress?.({ loaded, total });
      controller.enqueue(chunk);
    },
  }));
  const blob = await new Response(stream).blob();
  if (total && loaded !== total)
    throw new Error("download incomplete");
  return blob;
}

export function createSoundfontSource({
  name,
  url,
  cachedBank,
  allowDownload = false,
  signal,
  onPhase,
  onCacheError,
  onFileReady,
}) {
  const source = {
    name,
    url,
    size: cachedBank?.blob?.size,
    async arrayBuffer(onProgress, beforeRead) {
      signal?.throwIfAborted();
      source.cachedBankKey = null;
      let cached;
      try {
        cached = cachedBank ?? (await readWorkingSoundfont(url));
        signal?.throwIfAborted();
      } catch (error) {
        if (error.name === "AbortError" || isSoundfontAllocationError(error)) throw error;
        if (!allowDownload)
          throw new Error(
            "copy unavailable",
            { cause: error },
          );
        onCacheError?.();
      }
      if (cached?.blob) {
        await beforeRead?.(cached.blob.size);
        onPhase?.("Loading offline copy");
        onProgress?.({ loaded: cached.blob.size, total: cached.blob.size });
        await onFileReady?.(source, cached.blob, false);
        const bytes = await cached.blob.arrayBuffer();
        signal?.throwIfAborted();
        source.cachedBankKey = url;
        source.offline = cached.offline !== false;
        return bytes;
      }
      if (!allowDownload)
        throw new Error("no copy in this browser");
      let checkedSize;
      if (beforeRead) {
        checkedSize = await remoteSoundfontSize(url, signal);
        const estimateMB = url === hostedSoundfontUrl(name) && catalogDownloadMB(name);
        // Use the upper edge of Finder's rounded size for admission.
        if (!checkedSize && estimateMB) checkedSize = Math.ceil((estimateMB + 0.05) * 1e6);
        if (checkedSize) await beforeRead(checkedSize);
      }
      signal?.throwIfAborted();
      onPhase?.("Downloading");
      const response = await fetch(url, { mode: "cors", signal });
      if (!response.ok) throw new Error(`download failed (${response.status})`);
      const actualSize = responseFileSize(response);
      if (beforeRead && actualSize && actualSize !== checkedSize) {
        try { await beforeRead(actualSize); }
        catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
      }
      const blob = await readResponseWithProgress(response, onProgress);
      signal?.throwIfAborted();
      await onFileReady?.(source, blob, true);
      signal?.throwIfAborted();
      return blob.arrayBuffer();
    },
  };
  return source;
}

// Laptops try the full bank first, for its larger preset set; phones try the
// slim bank first. The other variant is the fallback.
export function recallCandidates(reference, device = globalThis.navigator) {
  const slimFirst = isMobileDevice(device);
  const priority = ({ name }) => {
    if (isSlimSoundfont(name)) return slimFirst ? 0 : 2;
    return Number(fullBankEdition(name, device) !== name) + Number(slimFirst);
  };
  return soundfontVariantsFor(reference).sort((a, b) => priority(a) - priority(b));
}

// Check every equivalent resident bank before looking at files on disk.
export function readySoundfontRecall(reference, engine, { keepActive = false } = {}) {
  if (!engine) return null;
  const candidates = recallCandidates(reference);
  const active = !engine.pendingSoundfont && candidates.find(bank => bank.name === engine.soundfontSource?.name);
  if (active && keepActive) return { candidate: active, active: engine };
  for (const candidate of candidates) {
    const key = soundfontStorageKey(candidate);
    if (active && isSlimSoundfont(candidate.name) === isSlimSoundfont(active.name)) {
      return { candidate: active, active: engine };
    }
    if (engine.soundfontCache?.keys?.includes(key)) {
      return { candidate, source: createSoundfontSource({ name: candidate.name, url: key }) };
    }
  }
  return null;
}

export async function resolveSoundfontRecall(reference, getEngine, isCurrent) {
  for (const candidate of recallCandidates(reference)) {
    if (!isCurrent()) return null;
    const key = soundfontStorageKey(candidate);
    const ready = readySoundfontRecall(reference, getEngine());
    if (ready) return ready;
    const cachedBank = await readWorkingSoundfont(key).catch(() => null);
    if (!isCurrent()) return null;
    if (cachedBank?.blob) {
      return readySoundfontRecall(reference, getEngine()) ?? { candidate, fileBytes: cachedBank.blob.size, source: createSoundfontSource({
        name: candidate.name, url: key, cachedBank,
      }) };
    }
  }
  return isCurrent() ? readySoundfontRecall(reference, getEngine()) : null;
}
