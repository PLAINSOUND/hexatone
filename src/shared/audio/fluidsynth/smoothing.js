import { floorSmoothingTime, minimumSmoothingTime, smoothingTime } from "../smoothing-law.js";

export const SMOOTHING_KEY = "fluidsynth_internal_smoothing";

export function normalizeFluidSynthSmoothing(value = {}) {
  const minimumMs = minimumSmoothingTime(value?.minimumMs);
  return { pressureMs: floorSmoothingTime(smoothingTime(value?.pressureMs), minimumMs),
    expressionMs: floorSmoothingTime(smoothingTime(value?.expressionMs), minimumMs), minimumMs };
}

// Bank defaults apply when a User Sound supplies no explicit smoothing.
const bankDefaults = new Map([
  ["plainsoundsrutibox.sf2", { pressureMs: 80, minimumMs: 20 }],
]);

export function soundfontSmoothing(name, overrides) {
  return normalizeFluidSynthSmoothing({ ...bankDefaults.get(name?.toLowerCase?.()), ...overrides });
}

export function readFluidSynthSmoothing() {
  try { return normalizeFluidSynthSmoothing(JSON.parse(localStorage.getItem(SMOOTHING_KEY) || "{}")); }
  catch { return normalizeFluidSynthSmoothing(); }
}
