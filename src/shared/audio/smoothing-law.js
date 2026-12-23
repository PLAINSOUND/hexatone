// The smoothing law of FluidSynth's native ramps (vendor/fluidsynth/README.md),
// shared by FluidSynth's settings and the DSF player. A move of normalized
// distance d (0-1 of the full range) takes max(minimum, full-range time × d)
// and ramps from the value sounding at that moment. A zero full-range time
// bypasses smoothing, whatever the minimum.
export const SMOOTHING_MAX_MS = 500;
export const MINIMUM_SMOOTHING_MAX_MS = 100;

export function slewMs(distance, fullRangeMs, minimumMs = 0) {
  if (!(fullRangeMs > 0) || !(distance > 0)) return 0;
  return Math.max(minimumMs, fullRangeMs * Math.min(1, distance));
}

// A smoothing time as the settings store it: whole milliseconds, 0-500.
export function smoothingTime(value) {
  return Number.isFinite(Number(value))
    ? Math.max(0, Math.min(SMOOTHING_MAX_MS, Math.round(Number(value)))) : 0;
}

// The shared minimum as stored: whole milliseconds, 0-100.
export function minimumSmoothingTime(value) {
  return Math.min(MINIMUM_SMOOTHING_MAX_MS, smoothingTime(value));
}

// The shared minimum is the floor of every enabled full-range time: a time is
// 0 (off) or at least the minimum. Off times leave the minimum unchanged; with
// every time off it has no effect.
export function floorSmoothingTime(fullRangeMs, minimumMs) {
  return fullRangeMs > 0 ? Math.max(fullRangeMs, minimumMs) : 0;
}
