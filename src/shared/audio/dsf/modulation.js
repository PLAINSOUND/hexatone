// Musical response policy lives here, independently of voices, envelopes and UI.
// A future expert mode can supply a validated profile to compileDsfModulation;
// saved amount controls and the audio rendering path need not change.
export const DSF_RESPONSE_PROFILE = Object.freeze({
  velocityToVolume: Object.freeze({ low: 0.25, high: 4 }),
  velocityToTimbre: Object.freeze({ depth: 0.25, linearWeight: 0.5 }),
  velocityToAttack: Object.freeze({ low: 4, high: 0.25 }),
  releaseVelocityToRelease: Object.freeze({ low: 4, high: 0.25 }),
  expressionYTimbre: Object.freeze({ center: 64 / 127, low: 0.75 }),
});

const route = (control, label, source, destinations, operation, curve, timing) => Object.freeze({
  control, label, source, destinations: Object.freeze(destinations), operation, curve, timing,
});

// Each destination has an independent modulation amount.
export const DSF_MODULATION_ROUTES = Object.freeze([
  route("velocityToVolume", "Velocity → Volume", "velocity", ["volume"], "multiply", "cubic", "note-on/live"),
  route("velocityToTimbre", "Velocity → Timbre", "velocity", ["timbre"], "add", "gentle", "note-on/live"),
  route("velocityToAttack", "Velocity → Attack", "velocity", ["volumeAttack", "timbreAttack"], "multiply", "cubic", "note-on"),
  route("releaseVelocityToRelease", "Release Velocity → Release", "releaseVelocity", ["volumeRelease", "timbreRelease"], "multiply", "cubic", "note-off"),
  route("pressureToVolume", "Pressure → Volume", "pressure", ["volume"], "multiply", "power", "control"),
  route("pressureToTimbre", "Pressure → Timbre", "pressure", ["timbre"], "multiply", "power", "control"),
  route("expressionY", "Expression (Y)", "expressionY", ["timbre"], "add", "low-Y lift", "control"),
]);
export const DSF_AMOUNT_ROUTES = Object.freeze(DSF_MODULATION_ROUTES.slice(0, 4));

export const unitValue = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
export function centeredVelocity(velocity) {
  const value = unitValue((velocity ?? 64) / 127) * 127;
  return (value - 64) / (value < 64 ? 64 : 63);
}
export const velocityCurve = velocity => centeredVelocity(velocity) ** 3;
export function gentleVelocityCurve(velocity, linearWeight = DSF_RESPONSE_PROFILE.velocityToTimbre.linearWeight) {
  const offset = centeredVelocity(velocity);
  return offset * (linearWeight + (1 - linearWeight) * Math.abs(offset));
}

const amount = (controls, key, legacy) => controls[key] ?? (controls[legacy] === false ? 0 : 1);
const multiplier = (range, depth) => ({ low: depth * (1 - range.low), high: depth * (range.high - 1) });

// Compile once per controls update. No route lookup, temporary arrays or profile
// construction happens in the sample loop. Off routes compile to neutral values.
export function compileDsfModulation(controls, profile = DSF_RESPONSE_PROFILE) {
  return {
    volume: multiplier(profile.velocityToVolume, amount(controls, "velocityToVolume", "velocity")),
    timbreDepth: profile.velocityToTimbre.depth * amount(controls, "velocityToTimbre", "velocity"),
    timbreLinearWeight: profile.velocityToTimbre.linearWeight,
    attack: multiplier(profile.velocityToAttack, amount(controls, "velocityToAttack", "velocity")),
    release: multiplier(profile.releaseVelocityToRelease, amount(controls, "releaseVelocityToRelease", "releaseVelocity")),
    yLowSlope: controls.expressionY * -profile.expressionYTimbre.low / profile.expressionYTimbre.center,
    yCenter: profile.expressionYTimbre.center,
  };
}

export const velocityMultiplier = (coefficients, curve) => 1 + curve * (curve < 0 ? coefficients.low : coefficients.high);
export const relativeTimbreOffset = (base, offset) => offset * (offset < 0 ? base : 1 - base);
export function expressionYTimbre(compiled, value) {
  if (value >= compiled.yCenter || !compiled.yLowSlope) return 0;
  return (value - compiled.yCenter) * compiled.yLowSlope;
}
export function modulationRouteDescription(control, profile = DSF_RESPONSE_PROFILE) {
  if (control === "pressureToVolume") return "Pressure scales the current volume envelope level, or the base volume with its ADSR off. In bypass mode, 0% mutes the oscillator. Smoothing rises from 1 ms at 1% to 10 ms at 10%, stays at 10 ms through 100%, then increases gradually to 20 ms at 200%. In bypass mode, zero pressure is silent. Lower amounts keep light touches closer to full volume. At 100%, amplitude follows pressure linearly. Higher settings boost the upper half of pressure travel, reaching up to twice the Oscillator Volume level at full pressure.";
  if (control === "pressureToTimbre") return "Pressure shapes timbre relative to the Y-adjusted Timbre setting. With bypass off, pressure scales the timbre after envelope and velocity adjustments. At 100% the response is linear; above 100% it gains extra brightness at high pressure.";
  if (control === "expressionY") {
    const range = profile.expressionYTimbre;
    return `Low Y brightens the Timbre setting before pressure and envelopes are applied. At full Expression Y, MIDI 0 moves it ${range.low * 100}% of the way toward 1. MIDI ${Math.round(range.center * 127)} through 127 leave the Timbre setting unchanged.`;
  }
  if (control === "velocityToTimbre") {
    const depth = profile.velocityToTimbre.depth * 100;
    return `At 100%, velocity shifts timbre from −${depth} to +${depth} percentage points, with MIDI 64 neutral and a gentle curve toward the extremes. At 0%, velocity does not change timbre.`;
  }
  const range = profile[control];
  const destination = control === "velocityToVolume" ? "volume" : control === "velocityToAttack" ? "both ADSR attack times" : "both ADSR release times";
  return `At 100%, velocity scales ${destination} from ×${range.low} at minimum to ×${range.high} at maximum, with MIDI 64 unchanged. At 0%, this route has no effect.${control === "velocityToVolume" ? "" : " Zero-time stages stay immediate; changes apply to new stages."}`;
}
