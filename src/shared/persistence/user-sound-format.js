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
// Versions 2 and 3 store DSF Volume as the output level it had with the old
// linear fader.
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

const v3Fields = new Map();
for (const [legacyName, key, legacyScale] of fields) {
  const ui = uiFields[key];
  const name = ui ? "dsf_" + ui[0] : legacyName;
  v3Fields.set(name, { key, scale: ui ? ui[1] : legacyScale, inverse: ui?.[2] });
}
v3Fields.set("dsf_volume", dsfVolumeField);

// v4 names each setting after its engine (dsf_, samples_, fluidsynth_, sc_),
// keeps every engine's settings in `settings`, and stores each volume and
// reverb as its fader reads in the sidebar.
export const SOUND_FILE_VERSION = 4;
const ENGINE_PREFIXES = ["dsf_", "samples_", "fluidsynth_", "sc_"];
const v4Names = new Map([
  ["useDsfOscillator", "dsf_enabled"], ["useInternalSounds", "samples_enabled"],
  ["useFluidSynth", "fluidsynth_enabled"], ["useSuperCollider", "sc_enabled"],
  ["internalInstrument", "samples_instrument"],
  ["internalAttackMs", "samples_attackMs"], ["internalReleaseMs", "samples_releaseMs"],
  ["timingOffsetDsfMs", "dsf_timingOffsetMs"], ["timingOffsetInternalMs", "samples_timingOffsetMs"],
  ["timingOffsetFluidSynthMs", "fluidsynth_timingOffsetMs"], ["timingOffsetSuperColliderMs", "sc_timingOffsetMs"],
  ...SC_LAYERS.map(layer => [layer.soundKey, layer.soundKey + "Volume"]),
]);
const v4Fields = new Map();
for (const [name, field] of v3Fields) v4Fields.set(v4Names.get(name) ?? name, field);
v4Fields.set("dsf_volume", { key: "dsf_volume" });
// Settings the sound record keeps beside `settings`: [file name, path].
const v4RecordFields = [
  ["samples_volume", ["sampleVolume"]],
  ["fluidsynth_volume", ["soundfont", "volume"]], ["fluidsynth_reverb", ["soundfont", "reverb"]],
  ["fluidsynth_minimumSmoothingMs", ["soundfont", "smoothing", "minimumMs"]],
  ["fluidsynth_pressureSmoothingMs", ["soundfont", "smoothing", "pressureMs"]],
  ["fluidsynth_expressionSmoothingMs", ["soundfont", "smoothing", "expressionMs"]],
];
const v4RecordNames = new Map(v4RecordFields);
const fileSchemas = { 2: legacyFields, 3: v3Fields, 4: v4Fields };

/** The file name of each runtime sound setting in the current format. */
export const SOUND_FILE_NAMES = Object.freeze(Object.fromEntries([...v4Fields].map(([name, field]) => [field.key, name])));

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

// Mode profiles hold DSF controls under their file names without `dsf_`.
function convertProfiles(profiles, writing, schema) {
  return Object.fromEntries(Object.entries(profiles).map(([mode, profile]) => {
    if (!profile || typeof profile !== "object" || Array.isArray(profile))
      throw new Error(`Expected an object for DSF profile ${mode}`);
    const converted = {};
    for (const [name, field] of schema) {
      if (!name.startsWith("dsf_") || !field.key.startsWith("dsf_") || field.scale === "json") continue;
      const runtimeKey = field.key.slice(4), fileKey = name.slice(4);
      const key = writing ? runtimeKey : fileKey;
      if (Object.hasOwn(profile, key)) converted[writing ? fileKey : runtimeKey] = writing
        ? encodeValue(profile[key], field) : decodeValue(profile[key], field, name);
    }
    return [mode, converted];
  }));
}

export function readSoundFileSettings(settings, version = SOUND_FILE_VERSION) {
  const values = {};
  const schema = fileSchemas[version] ?? v4Fields;
  for (const [name, value] of Object.entries(settings)) {
    const field = schema.get(name);
    if (!field) throw new Error(`Unknown User Sound setting: ${name}`);
    if (field.scale === "json") {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected an object for ${name}`);
      values[field.key] = JSON.stringify(version === 2 ? value : convertProfiles(value, false, schema));
    } else if (field.key === "instrument") values.instrument = sampleIds.get(value) ?? value;
    else values[field.key] = decodeValue(value, field, name);
  }
  return values;
}

/**
 * A sound file (version 2 or later) in the record shape of version 1: runtime
 * settings, with the samples volume and FluidSynth mix beside them.
 */
export function readUserSoundFile(record) {
  if (record.version < 4) return { ...record, settings: readSoundFileSettings(record.settings, record.version) };
  const settings = {}, outside = {};
  for (const [name, value] of Object.entries(record.settings)) {
    if (v4RecordNames.has(name)) outside[name] = value;
    else settings[name] = value;
  }
  const result = { ...record, settings: readSoundFileSettings(settings, record.version) };
  const soundfont = { ...record.soundfont };
  for (const [name, value] of Object.entries(outside)) {
    if (!Number.isFinite(value)) throw new Error(`Expected a number for ${name}`);
    const path = v4RecordNames.get(name);
    if (path.length === 1) result.sampleVolume = value;
    else if (path.length === 2) soundfont[path[1]] = value;
    else soundfont.smoothing = { ...soundfont.smoothing, [path[2]]: value };
  }
  result.soundfont = soundfont;
  return result;
}

const enginePrefix = name => ENGINE_PREFIXES.findIndex(prefix => name.startsWith(prefix));

export function toUserSoundFile(record) {
  const settings = {};
  for (const [name, field] of v4Fields) {
    const value = record.settings[field.key];
    if (value == null) continue;
    if (field.scale === "json") settings[name] = convertProfiles(JSON.parse(value), true, v4Fields);
    else if (field.key === "instrument") settings[name] = sampleNames.get(value) ?? value;
    else settings[name] = encodeValue(value, field);
  }
  for (const [name, path] of v4RecordFields) {
    const value = path.reduce((object, key) => object?.[key], record);
    if (value != null) settings[name] = value;
  }
  // Group by engine, each group opening with its switch.
  const ordered = Object.entries(settings).map((entry, index) => [entry, index]).sort(([[a], i], [[b], j]) =>
    enginePrefix(a) - enginePrefix(b) || b.endsWith("_enabled") - a.endsWith("_enabled") || i - j).map(([entry]) => entry);
  // dsfVolume marks stored records only.
  const { dsfVolume: _marker, sampleVolume: _sampleVolume, soundfont, ...file } = record;
  const { volume: _volume, reverb: _reverb, smoothing: _smoothing, ...reference } = soundfont ?? {};
  return { ...file, version: SOUND_FILE_VERSION, settings: Object.fromEntries(ordered),
    ...(soundfont ? { soundfont: reference } : {}) };
}
