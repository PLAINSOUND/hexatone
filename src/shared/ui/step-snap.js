// Snap a fader value to its step, shared by the slider and MIDI bindings.
// min + n·step carries binary rounding (6 × 0.1 = 0.6000000000000001), which
// then shows in saved and exported values. The result is rounded to the
// decimals of the step and minimum; a step that is no short decimal (a
// derived step such as 0.0833…) keeps the plain product.
const MAX_DECIMALS = 10;

function decimals(number) {
  const text = String(number);
  if (/e/i.test(text)) return Infinity;
  const point = text.indexOf(".");
  return point < 0 ? 0 : text.length - point - 1;
}

export function roundToStep(value, min, step) {
  const places = Math.max(decimals(step), decimals(min));
  return places <= MAX_DECIMALS ? Number(value.toFixed(places)) : value;
}

export function snapToStep(value, min, step) {
  if (typeof step === "function") step = step(value);
  if (!Number.isFinite(step) || step <= 0) return value;
  const steps = Math.round((value - min) / step);
  return roundToStep(min + steps * step, min, step);
}
