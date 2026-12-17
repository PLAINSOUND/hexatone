// Channel Pressure → Most Recent Note: when releasing the newest note exposes
// an older one, that note fades from its own pressure to the pressure being
// held, over Pressure Fade. Pressure moving during the fade changes where it
// ends, not how long it takes. Fresh attacks start at the held pressure at once.

const TICK_MS = 10;

export const pressureFadeMs = runtime =>
  Math.max(0, Math.min(1000, Number(runtime?.pressureFadeTime ?? 100) || 0));

export function usesRecentPressure(runtime) {
  return !runtime?.mpeInput && !runtime?.perChannelExpression && runtime?.pressureMode === "recency";
}

export function cancelPressureHandoff(keys) {
  if (keys._pressureHandoff?.timer != null) clearTimeout(keys._pressureHandoff.timer);
  keys._pressureHandoff = null;
}

// The fade owns this note's pressure until it ends.
export function pressureHandoffOwns(keys, hex) {
  return !!hex && keys._pressureHandoff?.hex === hex;
}

function tick(keys) {
  const glide = keys._pressureHandoff;
  if (!glide) return;
  glide.timer = null;
  const { hex } = glide;
  if (!hex || hex.release || hex !== keys.recencyStack?.front || !usesRecentPressure(keys.inputRuntime)) {
    cancelPressureHandoff(keys);
    return;
  }
  const target = keys._recentPressureValue ?? glide.from;
  const fraction = Math.min(1, Math.max(0, (performance.now() - glide.startAt) / glide.duration));
  const value = Math.round(glide.from + (target - glide.from) * fraction);
  if (value !== hex._lastAftertouch) keys._applyPolyAftertouch(hex, value);
  if (fraction === 1) cancelPressureHandoff(keys);
  else glide.timer = setTimeout(() => tick(keys), TICK_MS);
}

// Called whenever the most recent note may have changed. smoothReturn marks a
// release (an older note exposed), as opposed to a fresh attack.
export function updatePressureTarget(keys, smoothReturn = false) {
  if (!usesRecentPressure(keys.inputRuntime)) {
    cancelPressureHandoff(keys);
    keys._pressureTarget = null;
    return;
  }
  const front = keys.recencyStack?.front ?? null;
  if (front === keys._pressureTarget) return;
  keys._pressureTarget = front;
  cancelPressureHandoff(keys);
  const target = keys._recentPressureValue;
  if (!smoothReturn || !front || front.release || target == null) return;
  const from = front._lastAftertouch ?? 0;
  if (from === target) return;
  const duration = pressureFadeMs(keys.inputRuntime);
  if (duration === 0) {
    keys._applyPolyAftertouch(front, target);
    return;
  }
  keys._pressureHandoff = { hex: front, from, startAt: performance.now(), duration, timer: null };
  keys._pressureHandoff.timer = setTimeout(() => tick(keys), 0);
}
