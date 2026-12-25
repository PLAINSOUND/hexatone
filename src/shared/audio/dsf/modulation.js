// Musical response policy lives here, independently of voices, envelopes and UI.
// A future expert mode can supply a validated profile to compileDsfModulation;
// saved amount controls and the audio rendering path need not change.
export const DSF_RESPONSE_PROFILE = Object.freeze({
  velocityToVolume: Object.freeze({ low: 10 ** (-12 / 20), high: 10 ** (12 / 20) }),
  velocityToTimbre: Object.freeze({ depth: 0.25, linearWeight: 0.5 }),
  velocityToAttack: Object.freeze({ low: 4, high: 0.25 }),
  releaseVelocityToRelease: Object.freeze({ low: 4, high: 0.25 }),
  pressureToVolume: Object.freeze({ maximumDb: 12 }),
  pressureToTimbre: Object.freeze({ depth: 0.5 }),
  expressionYTimbre: Object.freeze({ center: 64 / 127, high: 0.75 }),
});
const VELOCITY_TAN_STEEPNESS = 1.2;

const route = (control, label, source, destinations, operation, curve, timing) => Object.freeze({
  control, label, source, destinations: Object.freeze(destinations), operation, curve, timing,
});

// Each destination has an independent modulation amount.
export const DSF_MODULATION_ROUTES = Object.freeze([
  route("velocityToVolume", "Velocity → Volume", "velocity", ["volume"], "multiply", "tangent", "note-on/live"),
  route("velocityToTimbre", "Velocity → Timbre", "velocity", ["timbre"], "add", "tangent", "note-on/live"),
  route("velocityToAttack", "Velocity → Attack", "velocity", ["volumeAttack", "timbreAttack"], "multiply", "tangent", "note-on"),
  route("releaseVelocityToRelease", "Release Velocity → Release", "releaseVelocity", ["volumeRelease", "timbreRelease", "releaseAmount", "releaseSpeed", "releaseDuration"], "multiply", "tangent", "note-off"),
  route("pressureToVolume", "Pressure → Volume (Peak)", "pressure", ["volume"], "multiply", "cubic", "control"),
  route("pressureToTimbre", "Pressure → Timbre", "pressure", ["timbre"], "add", "smoothstep", "control"),
  route("expressionY", "Expression (Y)", "expressionY", ["timbre"], "add", "high-Y lift", "control"),
]);
const VELOCITY_AMOUNT_CONTROLS = new Set([
  "velocityToVolume", "velocityToTimbre", "velocityToAttack", "releaseVelocityToRelease",
]);
export const DSF_AMOUNT_ROUTES = Object.freeze(
  DSF_MODULATION_ROUTES.filter(({ control }) => VELOCITY_AMOUNT_CONTROLS.has(control)),
);

export const unitValue = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
export function centeredVelocity(velocity) {
  const value = unitValue((velocity ?? 64) / 127) * 127;
  return (value - 64) / (value < 64 ? 64 : 63);
}
export const velocityCurve = velocity => centeredVelocity(velocity) ** 3;
export function tangentVelocityCurve(velocity) {
  const numeric = velocity == null ? 64 : Number(velocity);
  const value = Number.isFinite(numeric) ? Math.max(1, Math.min(127, numeric)) : 64;
  const position = (value - 64) / 63;
  return Math.tan(position * VELOCITY_TAN_STEEPNESS) / Math.tan(VELOCITY_TAN_STEEPNESS);
}
export function gentleVelocityCurve(velocity, linearWeight = DSF_RESPONSE_PROFILE.velocityToTimbre.linearWeight) {
  const offset = centeredVelocity(velocity);
  return offset * (linearWeight + (1 - linearWeight) * Math.abs(offset));
}

const amount = (controls, key, legacy) => controls[key] ?? (controls[legacy] === false ? 0 : 1);
const multiplier = (range, depth) => ({ low: depth * (1 - range.low), high: depth * (range.high - 1) });
export function velocityVolumeRange(depth, profile = DSF_RESPONSE_PROFILE) {
  const amount = Number.isFinite(Number(depth)) ? Math.max(0, Math.min(1, Number(depth))) : 0;
  const high = profile.velocityToVolume.high ** amount;
  return {
    low: 1 / high,
    center: 1,
    high,
  };
}
export function velocityVolumeFaderStep(dbStep = 0.1, profile = DSF_RESPONSE_PROFILE) {
  return dbStep / (20 * Math.log10(profile.velocityToVolume.high));
}
export const velocityVolumeMultiplier = (maximum, curve) => maximum ** curve;
export function velocityTimbreDepth(depth, profile = DSF_RESPONSE_PROFILE) {
  const amount = Number.isFinite(Number(depth)) ? Math.max(0, Math.min(1, Number(depth))) : 0;
  return amount * profile.velocityToTimbre.depth;
}
export function pressureVolumeBoostDb(depth, profile = DSF_RESPONSE_PROFILE) {
  const amount = Number.isFinite(Number(depth)) ? Math.max(0, Math.min(2, Number(depth))) : 0;
  return profile.pressureToVolume.maximumDb * amount / 2;
}
export function pressureVolumeCurve(pressure) {
  const amount = unitValue(pressure);
  return amount * amount * amount;
}
export function pressureTimbreCurve(pressure) {
  const amount = unitValue(pressure);
  return amount * amount * (3 - 2 * amount);
}
export function pressureVolumeMultiplier(depth, pressure, profile = DSF_RESPONSE_PROFILE) {
  const db = pressureVolumeBoostDb(depth, profile) * pressureVolumeCurve(pressure);
  return 10 ** (db / 20);
}
export function pressureVolumeEnvelope(pressure, curve = 0.5) {
  const level = unitValue(pressure);
  return level ** pressureVolumeCurveExponent(curve);
}
export function pressureVolumeCurveExponent(curve = 0.5) {
  const shape = Number.isFinite(Number(curve)) ? Math.max(0, Math.min(1, Number(curve))) : 0.5;
  return 2 ** (1 - 2 * shape);
}
export function pressureTimbreDepth(depth, profile = DSF_RESPONSE_PROFILE) {
  const amount = Number.isFinite(Number(depth)) ? Math.max(0, Math.min(1, Number(depth))) : 0.5;
  return profile.pressureToTimbre.depth * (2 * amount - 1);
}
export function pressureTimbreOffset(depth, pressure, profile = DSF_RESPONSE_PROFILE) {
  return pressureTimbreDepth(depth, profile) * pressureTimbreCurve(pressure);
}
export function velocityTimeFactor(depth, range) {
  const amount = Number.isFinite(Number(depth)) ? Math.max(0, Math.min(1, Number(depth))) : 0;
  return range.low ** amount;
}
export const velocityTimeMultiplier = (factor, curve) => factor ** -curve;
export const velocityAttackFactor = (depth, profile = DSF_RESPONSE_PROFILE) => velocityTimeFactor(depth, profile.velocityToAttack);
export const velocityAttackMultiplier = velocityTimeMultiplier;
export const velocityReleaseFactor = (depth, profile = DSF_RESPONSE_PROFILE) => velocityTimeFactor(depth, profile.releaseVelocityToRelease);
export const velocityReleaseMultiplier = velocityTimeMultiplier;

// Compile once per controls update. No route lookup, temporary arrays or profile
// construction happens in the sample loop. Off routes compile to neutral values.
export function compileDsfModulation(controls, profile = DSF_RESPONSE_PROFILE) {
  const volumeAmount = amount(controls, "velocityToVolume", "velocity");
  const timbreAmount = amount(controls, "velocityToTimbre", "velocity");
  const attackAmount = amount(controls, "velocityToAttack", "velocity");
  const releaseAmount = amount(controls, "releaseVelocityToRelease", "releaseVelocity");
  return {
    // Keep the legacy coefficient pair for diagnostics while the renderer uses
    // a reciprocal, dB-symmetric multiplier derived from the upper endpoint.
    volume: multiplier(profile.velocityToVolume, volumeAmount),
    volumeMaximum: profile.velocityToVolume.high ** volumeAmount,
    timbreDepth: velocityTimbreDepth(timbreAmount, profile),
    timbreLinearWeight: profile.velocityToTimbre.linearWeight,
    attackFactor: velocityAttackFactor(attackAmount, profile),
    releaseFactor: velocityReleaseFactor(releaseAmount, profile),
    yHighSlope: controls.expressionY * profile.expressionYTimbre.high / (1 - profile.expressionYTimbre.center),
    yCenter: profile.expressionYTimbre.center,
  };
}

export const velocityMultiplier = (coefficients, curve) => 1 + curve * (curve < 0 ? coefficients.low : coefficients.high);
export const relativeTimbreOffset = (base, offset) => offset * (offset < 0 ? base : 1 - base);
const TIMBRE_TILT_CURVE_STEEPNESS = 0.5;
export function timbreTiltOffset(frequency, pivotFrequency, amount) {
  const lowFrequency = 20;
  const highFrequency = 20000;
  const numericFrequency = Number(frequency);
  const numericPivot = Number(pivotFrequency);
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericFrequency) || numericFrequency <= 0 ||
      !Number.isFinite(numericPivot) || numericPivot <= 0 || !Number.isFinite(numericAmount)) return 0;
  const pivot = Math.max(lowFrequency, Math.min(highFrequency, numericPivot));
  const boundedFrequency = Math.max(lowFrequency, Math.min(highFrequency, numericFrequency));
  if (boundedFrequency === pivot || numericAmount === 0) return 0;
  const signedDistance = Math.log2(boundedFrequency / pivot);
  const lowExtent = Math.tanh(Math.log2(pivot / lowFrequency) * TIMBRE_TILT_CURVE_STEEPNESS);
  const highExtent = Math.tanh(Math.log2(highFrequency / pivot) * TIMBRE_TILT_CURVE_STEEPNESS);
  const maximumExtent = Math.max(lowExtent, highExtent);
  if (maximumExtent <= 0) return 0;
  const curve = Math.tanh(signedDistance * TIMBRE_TILT_CURVE_STEEPNESS) / maximumExtent;
  return Math.max(-0.5, Math.min(0.5, numericAmount)) * curve;
}
export function expressionYTimbre(compiled, value) {
  if (value <= compiled.yCenter || !compiled.yHighSlope) return 0;
  return (value - compiled.yCenter) * compiled.yHighSlope;
}
