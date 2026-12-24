import { SC_LAYERS } from "../audio/supercollider-layers.js";

import { pressureTimbreDepth, pressureVolumeBoostDb, pressureVolumeCurveExponent,
  velocityAttackFactor, velocityReleaseFactor, velocityTimbreDepth, DSF_RESPONSE_PROFILE } from "../audio/dsf/modulation.js";
import { instruments } from "../audio/sample/instruments.js";
import { dsfVolumeFromLevel, dsfVolumeGain } from "../audio/dsf/controls.js";

const samples = instruments.flatMap(group => group.instruments);
const sampleNames = new Map(samples.map(sample => [sample.fileName, sample.name]));
const sampleIds = new Map(samples.map(sample => [sample.name, sample.fileName]));

// Sound files and factory definitions use the sidebar's units. Runtime settings
// and MIDI bindings use normalized amounts for percentage controls.
const fields = [
  ["useDsfOscillator", "output_dsf"], ["useInternalSounds", "output_sample"],
  ["useFluidSynth", "output_fluidsynth"], ["useSuperCollider", "output_osc"],
  ["internalInstrument", "instrument"],
  ["internalAttackMs", "sample_attack_ms"], ["internalReleaseMs", "sample_release_ms"],
  ["dsf_expressionProfiles", "dsf_expressionProfiles", "json"],
  ...["volume", "volumeEnvelope", "generateYZ", "expressionMode", "partials", "timbre", "timbreEnvelope", "timbreTiltFrequency", "timbreTiltAmount"]
    .map(key => ["dsf_" + key, "dsf_" + key]),
  ...["attack", "decay", "release", "timbreLag", "releaseSpeed", "releaseDuration", "timbreAttack", "timbreDecay", "timbreRelease",
    "minimumSmoothing", "volumeSmoothing", "timbreSmoothing"]
    .map(key => ["dsf_" + key + "Ms", "dsf_" + key]),
  ...["iso226", "sustain", "timbrePeakOffset", "timbreSustainOffset", "velocityToVolume",
    "velocityToTimbre", "velocityToAttack", "releaseVelocityToRelease", "pressureToVolume", "pressureToVolumeCurve", "pressureToTimbre", "releaseAmount", "expressionY"]
    .map(key => ["dsf_" + key + "Percent", "dsf_" + key, 100]),
  ["sc_brightnessPercent", "osc_brightness", 100], ["sc_releaseEnvelopePercent", "osc_releaseEnvelope", 100],
  ["sc_releaseTimeMs", "osc_releaseTime", 1000],
  ["sc_releaseRasterOnly", "osc_releaseRasterOnly"], ["sc_retriggerBuzzFormant", "osc_retrigger_buzz_formant"],
  ...SC_LAYERS.map(layer => [layer.soundKey, layer.volumeKey]),
  ["dsf_phaseDegrees", "dsf_phase"], ["dsf_phaseRandomDegrees", "dsf_phaseRandom"],
  ["dsf_phaseLevelCompensation", "dsf_phaseCompensation"], ["dsf_pressureToPhaseDegrees", "dsf_pressureToPhase"],
  ["timingOffsetInternalMs", "timing_offset_samples"], ["timingOffsetDsfMs", "timing_offset_dsf"],
  ["timingOffsetFluidSynthMs", "timing_offset_fluidsynth"], ["timingOffsetSuperColliderMs", "timing_offset_supercollider"],
];
const rounded = value => Number(value.toPrecision(15));
// Files store DSF Volume as the output level it had with the old linear
// fader, so files read and written by every version agree.
const dsfVolumeField = { key: "dsf_volume", scale: value => rounded(dsfVolumeGain(value)), inverse: dsfVolumeFromLevel };
const legacyFields = new Map(fields.map(([name, key, scale]) => [name, { key, scale }]));
legacyFields.set("dsf_volume", dsfVolumeField);

// v3 uses the same units for the visible controls and each mode's profile.
// Nonlinear readouts retain more precision in a file than on the display.
const uiFields = {
  dsf_partials: ["harmonicPartials"],
  dsf_volumeEnvelope: ["volumeAdsr"],
  dsf_timbreEnvelope: ["timbreAdsr"],
  dsf_timbreTiltFrequency: ["timbreTiltFrequencyHz"],
  dsf_velocityToVolume: ["velocityToVolumeDb", 20 * Math.log10(DSF_RESPONSE_PROFILE.velocityToVolume.high)],
  dsf_velocityToTimbre: ["velocityToTimbreDepth", velocityTimbreDepth(1)],
  dsf_velocityToAttack: ["velocityToAttackFactor", velocityAttackFactor, value => Math.log(value) / Math.log(velocityAttackFactor(1))],
  dsf_releaseVelocityToRelease: ["releaseVelocityToReleaseFactor", velocityReleaseFactor, value => Math.log(value) / Math.log(velocityReleaseFactor(1))],
  dsf_pressureToVolume: ["pressureToVolumePeakDb", pressureVolumeBoostDb(1)],
  dsf_pressureToVolumeCurve: ["pressureToVolumeCurveExponent", pressureVolumeCurveExponent, value => (1 - Math.log2(value)) / 2],
  dsf_pressureToTimbre: ["pressureToTimbreOffset", pressureTimbreDepth, value => (value / pressureTimbreDepth(1) + 1) / 2],
};

const currentFields = new Map();
for (const [legacyName, key, legacyScale] of fields) {
  const ui = uiFields[key];
  const name = ui ? "dsf_" + ui[0] : legacyName;
  currentFields.set(name, { key, scale: ui ? ui[1] : legacyScale, inverse: ui?.[2] });
}
currentFields.set("dsf_volume", dsfVolumeField);

function encodeValue(value, field) {
  if (typeof field.scale === "function") return field.scale(value);
  if (field.scale) return rounded(value * field.scale);
  return value;
}

function decodeValue(value, field, name) {
  if (!field.scale) return value;
  if (!Number.isFinite(value)) throw new Error(`Expected a number for ${name}`);
  const result = field.inverse ? field.inverse(value) : value / field.scale;
  if (!Number.isFinite(result)) throw new Error(`Invalid value for ${name}`);
  return field.inverse ? rounded(result) : result;
}

function convertProfiles(profiles, writing) {
  return Object.fromEntries(Object.entries(profiles).map(([mode, profile]) => {
    if (!profile || typeof profile !== "object" || Array.isArray(profile))
      throw new Error(`Expected an object for DSF profile ${mode}`);
    const converted = {};
    for (const [name, field] of currentFields) {
      if (!name.startsWith("dsf_") || field.scale === "json") continue;
      const runtimeKey = field.key.slice(4), fileKey = name.slice(4);
      const key = writing ? runtimeKey : fileKey;
      if (Object.hasOwn(profile, key)) converted[writing ? fileKey : runtimeKey] = writing
        ? encodeValue(profile[key], field) : decodeValue(profile[key], field, name);
    }
    return [mode, converted];
  }));
}

export function readSoundFileSettings(settings, version = 3) {
  const values = {};
  const schema = version === 2 ? legacyFields : currentFields;
  for (const [name, value] of Object.entries(settings)) {
    const field = schema.get(name);
    if (!field) throw new Error(`Unknown User Sound setting: ${name}`);
    if (field.scale === "json") {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected an object for ${name}`);
      values[field.key] = JSON.stringify(version === 2 ? value : convertProfiles(value, false));
    } else if (field.key === "instrument") values.instrument = sampleIds.get(value) ?? value;
    else values[field.key] = decodeValue(value, field, name);
  }
  return values;
}

export function toUserSoundFile(record) {
  const settings = {};
  for (const [name, field] of currentFields) {
    const value = record.settings[field.key];
    if (value == null) continue;
    if (field.scale === "json") settings[name] = convertProfiles(JSON.parse(value), true);
    else if (field.key === "instrument") settings[name] = sampleNames.get(value) ?? value;
    else settings[name] = encodeValue(value, field);
  }
  // dsfVolume marks stored records only: a file always holds the level.
  const { dsfVolume: _marker, ...file } = record;
  return { ...file, version: 3, settings };
}
