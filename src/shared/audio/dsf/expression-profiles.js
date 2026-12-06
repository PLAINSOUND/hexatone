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

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const profileFromControls = controls => Object.fromEntries(
  DSF_EXPRESSION_PROFILE_KEYS.map(key => [key, controls[key]]),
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
    profiles[mode] = profileFromControls(controls);
  }
  return profiles;
}

export function writeDsfExpressionProfiles(value, fallbackControls = DSF_DEFAULTS) {
  const profiles = readDsfExpressionProfiles(value);
  const seed = profiles.envelopes ?? dsfExpressionProfileFromControls(fallbackControls);
  for (const mode of DSF_PROFILE_MODES) profiles[mode] ??= { ...seed };
  return JSON.stringify(profiles);
}

export function dsfExpressionProfileFromControls(controls) {
  return profileFromControls(normalizeDsfControls(controls));
}
