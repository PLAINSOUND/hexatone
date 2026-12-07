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
export function modulationRouteDescription(control, profile = DSF_RESPONSE_PROFILE) {
  if (control === "pressureToVolume") return `The readout shows the peak boost in decibels: 0–200% maps to 0–${profile.pressureToVolume.maximumDb} dB. Pressure 0 adds no gain; deeper pressure adds more, reaching the selected boost at MIDI 127 through a cubic curve. In Pressure mode it boosts the top end of the pressure-controlled Volume curve; in Handoff it sets the upper endpoint after pressure picks up the live envelope level, with Sustain above 100% kept within reach; in Envelopes it multiplies the current Volume envelope level. The 100% midpoint is +6 dB.`;
  if (control === "pressureToVolumeCurve") return "In Pressure mode, Z maps Volume from silence to its velocity-adjusted maximum. In Handoff, the Volume ADSR owns first; rising pressure takes over when this curve reaches the live envelope level, then maps down to silence and up to the configured peak without a jump. The center is linear (exponent 1). Toward the left, the exponent rises to 2 and pressure needs to rise further before volume gets loud; toward the right, the exponent falls to 0.5, so intermediate pressure gives more volume and reaches the peak sooner. Intermediate positions show the curve exponent.";
  if (control === "pressureToTimbre") return `The fader is bipolar: its center value (50%, the default) does nothing, the left end lowers Timbre, and the right end raises it. Pressure 0 has no effect; the selected signed offset is reached at MIDI 127 with a smoothstep curve, which reaches half the offset at 50% pressure and rises more quickly toward deeper pressure. The endpoints are −${profile.pressureToTimbre.depth} at the left and +${profile.pressureToTimbre.depth} at the right. This route is inactive in Bypass, controls Timbre in Pressure, and continuously modifies the Timbre envelope in Envelopes and Handoff.`;
  if (control === "expressionY") {
    const range = profile.expressionYTimbre;
    return `High Y brightens the Timbre setting before pressure and envelopes are applied. At full Expression Y, MIDI ${Math.round(range.center * 127)} is neutral and MIDI 127 moves it ${range.high * 100}% of the way toward 1.`;
  }
  if (control === "velocityToTimbre") {
    const depth = profile.velocityToTimbre.depth * 100;
    return `The readout shows the maximum offset in Timbre units. At 100%, velocity shifts Timbre by −${depth}% at MIDI 1 and +${depth}% at MIDI 127; MIDI 64 is unchanged. The tangent-shaped response is gentler around MIDI 64 and steeper toward both ends. Timbre remains clipped to 0–1. At 0%, velocity does not change timbre.`;
  }
  if (control === "velocityToVolume")
    return `The readout shows the symmetric dB offset at MIDI 1 and 127. The fader scales that offset linearly in 0.1 dB steps, so its midpoint is ±6.0 dB and its endpoint is ±12.0 dB. At 100%, velocity maps from ×${profile.velocityToVolume.low.toFixed(2)} at MIDI 1 to ×${profile.velocityToVolume.high.toFixed(2)} at MIDI 127, with MIDI 64 unchanged. The tangent-shaped response is gentler around MIDI 64 and steeper toward both ends. At 0%, velocity does not change volume.`;
  if (control === "velocityToAttack") {
    const factor = profile.velocityToAttack.low;
    return `The readout shows the attack-time factor for both Volume and Timbre ADSRs. At 100%, MIDI 1 multiplies attack time by ×${factor} and MIDI 127 divides it by ÷${factor}; MIDI 64 uses the specified time exactly. The same tangent curve is used, with a shallower middle and steeper ends. At 0%, velocity does not change attack time.`;
  }
  if (control === "releaseVelocityToRelease") {
    const factor = profile.releaseVelocityToRelease.low;
    return `The readout shows the release-time factor for Volume and Timbre ADSRs and the Release Speed and Duration controls. At 100%, minimum release velocity multiplies those times by ×${factor} and divides Release Amount by ${factor}; maximum release velocity divides those times by ${factor} and multiplies Release Amount by ×${factor}. MIDI 64 uses each specified value exactly. The same tangent curve is used, with a shallower middle and steeper ends. Release Amount remains within 0–100%. At 0%, release velocity does not change these controls.`;
  }
  const range = profile[control];
  const destination = control === "velocityToVolume" ? "volume" : control === "velocityToAttack" ? "both ADSR attack times" : "both ADSR release times";
  return `At 100%, velocity scales ${destination} from ×${range.low} at minimum to ×${range.high} at maximum, with MIDI 64 unchanged. At 0%, this route has no effect.${control === "velocityToVolume" ? "" : " Zero-time stages stay immediate; changes apply to new stages."}`;
}
