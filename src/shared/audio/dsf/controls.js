import { floorSmoothingTime, minimumSmoothingTime, smoothingTime } from "../smoothing-law.js";

// Saved sound controls, shared by the UI, adapter and worklet.
export const dsfEnvelopeStep = value => value <= 100 ? 1 : value <= 500 ? 5 : value <= 1000 ? 10 : 20;
export const DSF_EXPRESSION_MODES = Object.freeze(["bypass", "envelopes", "pressure", "handoff"]);
export const DSF_DEFAULTS = Object.freeze({ partials: 1024, timbre: 0.25, timbreTiltFrequency: 1000, timbreTiltAmount: 0, timbreLag: 0, releaseAmount: 0, releaseSpeed: 8, releaseDuration: 180, attack: 12, decay: 1500, sustain: 1.5, release: 120,
  volumeEnvelope: true, timbreEnvelope: true,
  timbrePeakOffset: -0.5, timbreAttack: 750, timbreDecay: 5000, timbreSustainOffset: -0.75, timbreRelease: 2,
  volume: 0.5, velocity: true, velocityToVolume: 0.5, velocityToTimbre: 0.5, velocityToAttack: 0.5, releaseVelocity: true, releaseVelocityToRelease: 0.5, pressureToVolume: 0.5, pressureToVolumeCurve: 0.5, pressureToTimbre: 0.5, expressionY: 0.5, iso226: 0, expressionMode: "envelopes", generateYZ: false,
  phase: 0, phaseRandom: 0, phaseCompensation: true, pressureToPhase: 0,
  // Smoothing of continuous changes (see smoothing-law.js); 0 is off.
  volumeSmoothing: 80, timbreSmoothing: 80, minimumSmoothing: 20 });
// The Volume fader uses a squared law, like the SuperCollider layer faders
// and FluidSynth's CC7: halving it lowers the level by 12 dB. Its top is
// 0.35 of the old linear maximum (the Test Tone's level), within 0.3 dB of
// the Saw layer at every fader position. Sound files keep storing the level
// (dsfVolumeGain), so saved sounds sound as before.
export const DSF_FADER_TOP_GAIN = 0.35;
/** The output level (old linear volume) for a Volume fader position (0-1). */
export const dsfVolumeGain = position => DSF_FADER_TOP_GAIN * position * position;
/** The Volume fader position for an old linear volume, at most 1. */
export const dsfVolumeFromLevel = level => Number.isFinite(level)
  ? Math.min(1, Math.sqrt(Math.max(0, level) / DSF_FADER_TOP_GAIN)) : level;
// The editor and the engine accept the same runtime ranges. Percent scaling
// belongs to presentation and the User Sound file format.
const DSF_RANGES = {
  releaseSpeed: [0, 50], releaseDuration: [0, 300],
  timbreLag: [0, 1000],
  timbreTiltFrequency: [20, 20000], timbreTiltAmount: [-0.5, 0.5],
  pressureToVolume: [0, 2], pressureToVolumeCurve: [0, 1], pressureToTimbre: [0, 1],
  attack: [0, 2000], decay: [0, 5000], sustain: [0, 2], release: [0, 4000],
  timbreAttack: [0, 2000], timbreDecay: [0, 5000], timbreRelease: [0, 4000],
  timbrePeakOffset: [-1, 1], timbreSustainOffset: [-1, 1], partials: [1, 1024],
  phase: [0, 180], phaseRandom: [0, 180], pressureToPhase: [-180, 180],
  volumeSmoothing: [0, 500], timbreSmoothing: [0, 500], minimumSmoothing: [0, 100],
};
const unitRange = [0, 1];
export const dsfRange = key => DSF_RANGES[key] ?? unitRange;
const bounded = (value, fallback, low, high) => Number.isFinite(Number(value))
  ? Math.max(low, Math.min(high, Number(value))) : fallback;
const legacyAmount = (value, fallback) => value === false ? 0 : value === true ? 1 : fallback;
const envelopeEnabled = value => value !== false && value !== "false" && value !== 0;
export function normalizeDsfControls(values = {}) {
  const expressionMode = DSF_EXPRESSION_MODES.includes(values.expressionMode)
    ? values.expressionMode : DSF_DEFAULTS.expressionMode;
  const legacyRelease = legacyAmount(values.releaseVelocity, DSF_DEFAULTS.releaseVelocityToRelease);
  const releaseVelocityToRelease = bounded(values.releaseVelocityToRelease ?? legacyRelease, legacyRelease, 0, 1);
  const legacyVelocity = values.velocity;
  values = { ...DSF_DEFAULTS, ...values,
    velocityToVolume: values.velocityToVolume ?? legacyAmount(legacyVelocity, DSF_DEFAULTS.velocityToVolume),
    velocityToTimbre: values.velocityToTimbre ?? legacyAmount(legacyVelocity, DSF_DEFAULTS.velocityToTimbre),
    velocityToAttack: values.velocityToAttack ?? legacyAmount(legacyVelocity, DSF_DEFAULTS.velocityToAttack) };
  const velocityToVolume = bounded(values.velocityToVolume, legacyAmount(legacyVelocity, DSF_DEFAULTS.velocityToVolume), 0, 1);
  const velocityToTimbre = bounded(values.velocityToTimbre, legacyAmount(legacyVelocity, DSF_DEFAULTS.velocityToTimbre), 0, 1);
  const velocityToAttack = bounded(values.velocityToAttack, legacyAmount(legacyVelocity, DSF_DEFAULTS.velocityToAttack), 0, 1);
  const velocity = velocityToVolume > 0 || velocityToTimbre > 0 || velocityToAttack > 0;
  const control = key => bounded(values[key], DSF_DEFAULTS[key], ...dsfRange(key));
  const minimumSmoothing = minimumSmoothingTime(values.minimumSmoothing);
  const volumeSmoothing = floorSmoothingTime(smoothingTime(values.volumeSmoothing), minimumSmoothing);
  const timbreSmoothing = floorSmoothingTime(smoothingTime(values.timbreSmoothing), minimumSmoothing);
  return {
    expressionMode,
    generateYZ: values.generateYZ === true,
    partials: Math.round(control("partials")),
    timbre: control("timbre"),
    timbreTiltFrequency: control("timbreTiltFrequency"),
    timbreTiltAmount: control("timbreTiltAmount"),
    timbreLag: control("timbreLag"),
    releaseAmount: control("releaseAmount"),
    releaseSpeed: control("releaseSpeed"),
    releaseDuration: control("releaseDuration"),
    attack: control("attack"),
    decay: control("decay"),
    sustain: control("sustain"),
    release: control("release"),
    volumeEnvelope: envelopeEnabled(values.volumeEnvelope),
    timbreEnvelope: envelopeEnabled(values.timbreEnvelope),
    timbrePeakOffset: control("timbrePeakOffset"),
    timbreAttack: control("timbreAttack"),
    timbreDecay: control("timbreDecay"),
    timbreSustainOffset: control("timbreSustainOffset"),
    timbreRelease: control("timbreRelease"),
    volume: control("volume"),
    // Aggregate flags serve legacy settings only;
    // each sound destination uses its independent compiled route amount.
    velocity, velocityToVolume, velocityToTimbre, velocityToAttack,
    releaseVelocity: releaseVelocityToRelease > 0, releaseVelocityToRelease,
    pressureToVolume: bounded(values.pressureToVolume === "true" ? 1 : values.pressureToVolume === "false" ? 0 : values.pressureToVolume, DSF_DEFAULTS.pressureToVolume, ...dsfRange("pressureToVolume")),
    pressureToVolumeCurve: control("pressureToVolumeCurve"),
    pressureToTimbre: bounded(values.pressureToTimbre === true || values.pressureToTimbre === "true" ? 1
      : values.pressureToTimbre === false || values.pressureToTimbre === "false" ? DSF_DEFAULTS.pressureToTimbre
        : values.pressureToTimbre, DSF_DEFAULTS.pressureToTimbre, ...dsfRange("pressureToTimbre")),
    expressionY: bounded(values.expressionY === "true" ? 1 : values.expressionY === "false" ? 0 : values.expressionY, DSF_DEFAULTS.expressionY, 0, 1),
    iso226: bounded(values.iso226 === "true" ? 1 : values.iso226 === "false" ? 0 : values.iso226, DSF_DEFAULTS.iso226, 0, 1),
    phase: control("phase"),
    phaseRandom: control("phaseRandom"),
    pressureToPhase: control("pressureToPhase"),
    phaseCompensation: values.phaseCompensation !== false && values.phaseCompensation !== "false",
    volumeSmoothing, timbreSmoothing,
    minimumSmoothing,
  };
}
// Keep migration at the settings boundary; rendering only sees normalized amounts.
function savedControl(settings, key) {
  const saved = settings[`dsf_${key}`];
  if (saved != null) return saved;
  if (["velocityToVolume", "velocityToTimbre", "velocityToAttack"].includes(key))
    return legacyAmount(settings.dsf_velocity, DSF_DEFAULTS[key]);
  if (key === "releaseVelocityToRelease")
    return legacyAmount(settings.dsf_releaseVelocity ?? settings.dsf_velocity, DSF_DEFAULTS[key]);
  if (key === "releaseVelocity") return settings.dsf_velocity ?? DSF_DEFAULTS[key];
  return DSF_DEFAULTS[key];
}
export function dsfControlsFromSettings(settings = {}) {
  return normalizeDsfControls(Object.fromEntries(Object.keys(DSF_DEFAULTS)
    .map(key => [key, savedControl(settings, key)])));
}
