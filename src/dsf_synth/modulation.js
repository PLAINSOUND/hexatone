// Musical response policy lives here, independently of voices, envelopes and UI.
// A future expert mode can supply a validated profile to compileDsfModulation;
// saved amount controls and the audio rendering path need not change.
export const DSF_RESPONSE_PROFILE = Object.freeze({
  velocityToVolume: Object.freeze({ low: 0.25, high: 4 }),
  velocityToTimbre: Object.freeze({ depth: 0.25, linearWeight: 0.5 }),
  velocityToAttack: Object.freeze({ low: 4, high: 0.25 }),
  releaseVelocityToRelease: Object.freeze({ low: 4, high: 0.25 }),
  pressureVolume: Object.freeze({ boost: 3, exponent: 3 }),
  pressureTimbre: Object.freeze({ depth: 0.06, peak: 0.04, end: 0.3 }),
  expressionYTimbre: Object.freeze({ center: 64 / 127, low: -0.5, high: 0.75 }),
});

const route = (control, label, source, destinations, operation, curve, timing) => Object.freeze({
  control, label, source, destinations: Object.freeze(destinations), operation, curve, timing,
});

// Source/destination vocabulary for future matrix editing. Pressure's volume
// and bite routes share one amount; every other control has its own amount.
export const DSF_MODULATION_ROUTES = Object.freeze([
  route("velocityToVolume", "Velocity → Volume", "velocity", ["volume"], "multiply", "cubic", "note-on/live"),
  route("velocityToTimbre", "Velocity → Timbre", "velocity", ["timbre"], "add", "gentle", "note-on/live"),
  route("velocityToAttack", "Velocity → Attack", "velocity", ["volumeAttack", "timbreAttack"], "multiply", "cubic", "note-on"),
  route("releaseVelocityToRelease", "Release Velocity → Release", "releaseVelocity", ["volumeRelease", "timbreRelease"], "multiply", "cubic", "note-off"),
  route("pressureZ", "Pressure (Z)", "pressure", ["volume"], "multiply", "power", "control"),
  route("pressureZ", "Pressure bite", "pressure", ["timbre"], "add", "bite", "control"),
  route("expressionY", "Expression (Y)", "expressionY", ["timbre"], "add", "split-linear", "control"),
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
    pressureBoost: controls.pressureZ * profile.pressureVolume.boost,
    pressureExponent: profile.pressureVolume.exponent,
    biteDepth: controls.pressureZ * profile.pressureTimbre.depth,
    bitePeak: profile.pressureTimbre.peak,
    biteEnd: profile.pressureTimbre.end,
    yLowSlope: controls.expressionY * -profile.expressionYTimbre.low / profile.expressionYTimbre.center,
    yHighSlope: controls.expressionY * profile.expressionYTimbre.high / (1 - profile.expressionYTimbre.center),
    yCenter: profile.expressionYTimbre.center,
  };
}

export const velocityMultiplier = (coefficients, curve) => 1 + curve * (curve < 0 ? coefficients.low : coefficients.high);
export const relativeTimbreOffset = (base, offset) => offset * (offset < 0 ? base : 1 - base);
export function expressionYTimbre(compiled, value) {
  if (!compiled.yLowSlope && !compiled.yHighSlope) return 0;
  return (value - compiled.yCenter) * (value < compiled.yCenter ? compiled.yLowSlope : compiled.yHighSlope);
}
export const pressureGain = (compiled, pressure) => compiled.pressureBoost
  ? 1 + compiled.pressureBoost * pressure ** compiled.pressureExponent : 1;
const smooth = value => value * value * (3 - 2 * value);
export function pressureBite(compiled, pressure) {
  if (!compiled.biteDepth || pressure <= 0 || pressure >= compiled.biteEnd) return 0;
  if (pressure < compiled.bitePeak) return compiled.biteDepth * smooth(pressure / compiled.bitePeak);
  return compiled.biteDepth * (1 - smooth((pressure - compiled.bitePeak) / (compiled.biteEnd - compiled.bitePeak)));
}

export function modulationRouteDescription(control, profile = DSF_RESPONSE_PROFILE) {
  if (control === "pressureZ") {
    const boostDb = (20 * Math.log10(1 + profile.pressureVolume.boost)).toFixed(0);
    const bite = profile.pressureTimbre;
    return `At 100%, pressure adds up to ${boostDb} dB, mostly toward full pressure. Light pressure adds up to ${bite.depth * 100} percentage points of timbre bite, fading along an S-curve by ${bite.end * 100}% pressure. At 0%, both routes are off.`;
  }
  if (control === "expressionY") {
    const range = profile.expressionYTimbre;
    return `At 100%, Expression Y moves base timbre ${-range.low * 100}% of the available range toward 0 at MIDI 0, leaves it unchanged at MIDI ${Math.round(range.center * 127)}, and moves it ${range.high * 100}% toward 1 at MIDI 127. The timbre envelope uses this adjusted base. At 0%, this route is off.`;
  }
  if (control === "velocityToTimbre") {
    const depth = profile.velocityToTimbre.depth * 100;
    return `At 100%, velocity shifts timbre from −${depth} to +${depth} percentage points, with MIDI 64 neutral and a gentle curve toward the extremes. At 0%, velocity does not change timbre.`;
  }
  const range = profile[control];
  const destination = control === "velocityToVolume" ? "volume" : control === "velocityToAttack" ? "both ADSR attack times" : "both ADSR release times";
  return `At 100%, velocity scales ${destination} from ×${range.low} at minimum to ×${range.high} at maximum, with MIDI 64 unchanged. At 0%, this route has no effect.${control === "velocityToVolume" ? "" : " Zero-time stages stay immediate; changes apply to new stages."}`;
}
