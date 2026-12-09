/**
 * Category-gated browser diagnostics shared by controller and playback modules.
 * Reads hexatone_debug flags from storage; debug logging is opt-in while warning
 * and error helpers provide the common reporting path.
 */

const DEBUG_STORAGE_KEY = "hexatone_debug";
// Enable categories by setting localStorage/sessionStorage, e.g.
//   localStorage.setItem("hexatone_debug", "MIDImonitoring,midi")
// or
//   localStorage.setItem("hexatone_debug", "all")

function parseDebugFlags(raw) {
  if (!raw) return new Set();
  return new Set(
    String(raw)
      .split(/[,\s]+/)
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

function readStoredDebugFlags() {
  if (typeof window === "undefined") return new Set();
  try {
    const raw =
      window.localStorage?.getItem(DEBUG_STORAGE_KEY) ??
      window.sessionStorage?.getItem(DEBUG_STORAGE_KEY) ??
      "";
    return parseDebugFlags(raw);
  } catch {
    return new Set();
  }
}

// Live MIDI calls debugEnabled several times per message. Reading and parsing
// storage each time is a synchronous cost on the note path, so cache the
// flags. A flag set from the console takes effect within a second; another
// tab's change, or replaced storage (tests), takes effect at once.
const FLAG_REFRESH_MS = 1000;
let cachedFlags = null;
let cachedStorage = null;
let cachedAt = 0;

function currentStorage() {
  try {
    return typeof window === "undefined" ? null : window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function refreshDebugFlags() {
  cachedFlags = null;
}

if (typeof window !== "undefined") {
  window.addEventListener?.("storage", (event) => {
    if (event.key == null || event.key === DEBUG_STORAGE_KEY) refreshDebugFlags();
  });
}

export function debugEnabled(category) {
  const now = Date.now();
  const storage = currentStorage();
  if (!cachedFlags || storage !== cachedStorage || !(now - cachedAt < FLAG_REFRESH_MS)) {
    cachedFlags = readStoredDebugFlags();
    cachedStorage = storage;
    cachedAt = now;
  }
  return cachedFlags.has("all") || cachedFlags.has(category);
}

export function debugLog(category, ...args) {
  if (!debugEnabled(category)) return;
  // eslint-disable-next-line no-console
  console.log(`[${category}]`, ...args);
}

export function warnLog(...args) {
  // eslint-disable-next-line no-console
  console.warn(...args);
}

export function errorLog(...args) {
  // eslint-disable-next-line no-console
  console.error(...args);
}
