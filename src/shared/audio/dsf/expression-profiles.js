import { DSF_DEFAULTS, DSF_EXPRESSION_MODES, normalizeDsfControls } from "./controls.js";

export const DSF_PROFILE_MODES = Object.freeze(DSF_EXPRESSION_MODES.filter(mode => mode !== "bypass"));
export const DSF_EXPRESSION_PROFILE_KEYS = Object.freeze([
  "volumeEnvelope", "timbreEnvelope",
  "attack", "decay", "sustain", "release",
  "timbrePeakOffset", "timbreAttack", "timbreDecay", "timbreSustainOffset", "timbreRelease",
  "velocity", "velocityToVolume", "velocityToTimbre", "velocityToAttack",
  "releaseVelocity", "releaseVelocityToRelease",
  "pressureToVolume", "pressureToTimbre", "expressionY", "generateYZ",
  "timbreLag", "releaseAmount", "releaseSpeed", "releaseDuration",
]);
export const DSF_PRESSURE_PROFILE_KEYS = Object.freeze([
  "velocityToVolume", "velocityToTimbre", "pressureToVolume", "pressureToVolumeCurve",
  "pressureToTimbre", "expressionY", "generateYZ",
  "timbreLag", "releaseAmount", "releaseSpeed", "releaseDuration",
]);
export const DSF_HANDOFF_PROFILE_KEYS = Object.freeze([
  ...DSF_EXPRESSION_PROFILE_KEYS, "pressureToVolumeCurve",
]);

export function dsfExpressionProfileKeys(mode) {
  return mode === "pressure" ? DSF_PRESSURE_PROFILE_KEYS
    : mode === "handoff" ? DSF_HANDOFF_PROFILE_KEYS : DSF_EXPRESSION_PROFILE_KEYS;
}

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const profileFromControls = (controls, mode) => Object.fromEntries(
  dsfExpressionProfileKeys(mode).map(key => [key, controls[key]]),
);

export function readDsfExpressionProfiles(value) {
  let source = value;
  if (typeof source === "string") {
    try { source = JSON.parse(source); } catch { return {}; }
  }
  if (!isRecord(source)) return {};
  const profiles = {};
  for (const mode of DSF_PROFILE_MODES) {
    if (!isRecord(source[mode])) continue;
    const controls = normalizeDsfControls({ ...DSF_DEFAULTS, ...source[mode] });
    profiles[mode] = profileFromControls(controls, mode);
  }
  return profiles;
}

export function writeDsfExpressionProfiles(value, fallbackControls = DSF_DEFAULTS) {
  const profiles = readDsfExpressionProfiles(value);
  const seed = normalizeDsfControls({ ...DSF_DEFAULTS, ...(profiles.envelopes ?? fallbackControls) });
  for (const mode of DSF_PROFILE_MODES) profiles[mode] ??= profileFromControls(seed, mode);
  return JSON.stringify(Object.fromEntries(DSF_PROFILE_MODES.map(mode => [mode, profiles[mode]])));
}

export function dsfExpressionProfileFromControls(controls, mode = controls.expressionMode) {
  return profileFromControls(normalizeDsfControls(controls), mode);
}

export function alignDsfExpressionProfiles(value, controls, sourceMode = controls.expressionMode) {
  const profiles = readDsfExpressionProfiles(value);
  const normalizedControls = normalizeDsfControls(controls);
  if (sourceMode === "bypass") {
    for (const mode of DSF_PROFILE_MODES) profiles[mode] = profileFromControls(normalizedControls, mode);
    return profiles;
  }
  if (!DSF_PROFILE_MODES.includes(sourceMode)) return profiles;
  const source = profileFromControls(normalizedControls, sourceMode);
  profiles[sourceMode] = source;
  for (const mode of DSF_PROFILE_MODES) {
    if (mode === sourceMode) continue;
    const sharedKeys = Object.keys(source).filter(key => dsfExpressionProfileKeys(mode).includes(key));
    if (!sharedKeys.length) continue;
    const target = { ...(profiles[mode] ?? profileFromControls(normalizedControls, mode)) };
    for (const key of sharedKeys) target[key] = source[key];
    profiles[mode] = profileFromControls(normalizeDsfControls({ ...DSF_DEFAULTS, ...target }), mode);
  }
  return profiles;
}
