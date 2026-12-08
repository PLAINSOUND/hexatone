import { isMobileDevice } from "../../ui/device.js";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
export const SOUNDFONT_MEMORY_LIMIT_KEY = "fluidsynth_soundfont_memory_limit";

const budgetSteps = device => isMobileDevice(device)
  ? [384, 768, 1024].map(value => value * MiB)
  : [2048, 3072].map(value => value * MiB);

export function soundfontCacheBudgetMaximum(device = globalThis.navigator) {
  return budgetSteps(device).at(-1);
}

// Use the same mobile/tablet detection as audio recovery, independent of zoom
// and viewport size. Touchscreen laptops retain the desktop allowance. The
// larger limits are opt-in and only take effect after the worklet is restarted.
export function soundfontCacheBudget(device = globalThis.navigator) {
  const steps = budgetSteps(device);
  try {
    const saved = Number(localStorage.getItem(SOUNDFONT_MEMORY_LIMIT_KEY));
    if (steps.includes(saved)) return saved;
  } catch { /* Storage restrictions retain the device default. */ }
  return steps[0];
}

export function nextSoundfontCacheBudget(device = globalThis.navigator) {
  const current = soundfontCacheBudget(device);
  return budgetSteps(device).find(step => step > current) ?? null;
}

export function increaseSoundfontCacheBudget(device = globalThis.navigator) {
  const next = nextSoundfontCacheBudget(device);
  if (!next) return null;
  try { localStorage.setItem(SOUNDFONT_MEMORY_LIMIT_KEY, String(next)); }
  catch { throw new Error("Could not save the increased SoundFont memory allotment in this browser."); }
  return next;
}

export function formatSoundfontMemoryLimit(bytes) {
  return bytes % GiB === 0 ? `${bytes / GiB} GiB` : `${Math.round(bytes / MiB)} MiB`;
}

// Mirror the worklet estimate before asking the browser to allocate bank bytes.
export function soundfontAdmission(fileBytes, cache) {
  const estimate = 2 * (fileBytes ?? 0);
  const budget = cache?.budgetBytes ?? soundfontCacheBudget();
  const fitsAlone = estimate <= budget;
  return { estimate, budget, fitsAlone, fitsAlongside: !estimate || (cache?.estimatedBytes ?? 0) + estimate <= budget };
}
