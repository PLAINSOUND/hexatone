import { DSF_DEFAULTS, DSF_EXPRESSION_MODES, normalizeDsfControls } from "./controls.js";

const envelopesProfileKeys = Object.freeze([
  "volumeEnvelope", "timbreEnvelope",
  "attack", "decay", "sustain", "release",
  "timbrePeakOffset", "timbreAttack", "timbreDecay", "timbreSustainOffset", "timbreRelease",
  "velocity", "velocityToVolume", "velocityToTimbre", "velocityToAttack",
  "releaseVelocity", "releaseVelocityToRelease",
  "pressureToVolume", "pressureToTimbre", "pressureToPhase", "expressionY", "generateYZ",
  "timbreLag", "releaseAmount", "releaseSpeed", "releaseDuration",
]);
const pressureProfileKeys = Object.freeze([
  "velocityToVolume", "velocityToTimbre", "pressureToVolume", "pressureToVolumeCurve",
  "pressureToTimbre", "pressureToPhase", "expressionY", "generateYZ",
  "releaseVelocity", "releaseVelocityToRelease",
  "timbreLag", "releaseAmount", "releaseSpeed", "releaseDuration",
]);
const handoffProfileKeys = Object.freeze([
  ...envelopesProfileKeys, "pressureToVolumeCurve",
]);

// This schema is the source of truth for mode-owned expression settings.
// Bypass intentionally has no stored profile.
export const DSF_EXPRESSION_PROFILE_SCHEMA = Object.freeze({
  envelopes: envelopesProfileKeys,
  pressure: pressureProfileKeys,
  handoff: handoffProfileKeys,
});
export const DSF_PROFILE_MODES = Object.freeze(Object.keys(DSF_EXPRESSION_PROFILE_SCHEMA));
export const DSF_ENVELOPES_PROFILE_KEYS = DSF_EXPRESSION_PROFILE_SCHEMA.envelopes;
export const DSF_PRESSURE_PROFILE_KEYS = DSF_EXPRESSION_PROFILE_SCHEMA.pressure;
export const DSF_HANDOFF_PROFILE_KEYS = DSF_EXPRESSION_PROFILE_SCHEMA.handoff;

export const dsfExpressionProfileKeys = mode => Object.hasOwn(DSF_EXPRESSION_PROFILE_SCHEMA, mode)
  ? DSF_EXPRESSION_PROFILE_SCHEMA[mode] : [];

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
    const targetKeys = new Set(dsfExpressionProfileKeys(mode));
    const sharedKeys = Object.keys(source).filter(key => targetKeys.has(key));
    if (!sharedKeys.length) continue;
    const target = { ...(profiles[mode] ?? profileFromControls(normalizedControls, mode)) };
    for (const key of sharedKeys) target[key] = source[key];
    profiles[mode] = profileFromControls(normalizeDsfControls({ ...DSF_DEFAULTS, ...target }), mode);
  }
  return profiles;
}

// Resolve profile alignment and the controls to activate in one pure step so
// UI transitions and future preset selectors share the same mode semantics.
export function prepareDsfExpressionModeChange(value, controls, nextMode) {
  const normalizedControls = normalizeDsfControls(controls);
  if (!DSF_EXPRESSION_MODES.includes(nextMode))
    throw new RangeError(`Unsupported DSF expression mode: ${nextMode}`);

  const profiles = alignDsfExpressionProfiles(value, normalizedControls, normalizedControls.expressionMode);
  if (nextMode === "bypass") return { expressionMode: nextMode, profiles, activeProfile: {} };

  const fallback = profileFromControls(normalizedControls, nextMode);
  const seed = profiles[nextMode] ?? profiles.envelopes ?? {};
  const activeProfile = profileFromControls(normalizeDsfControls({ ...fallback, ...seed }), nextMode);
  profiles[nextMode] = activeProfile;
  return { expressionMode: nextMode, profiles, activeProfile };
}
