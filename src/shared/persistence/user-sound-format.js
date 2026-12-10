import { instruments } from "../audio/sample/instruments.js";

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
  ...["attack", "decay", "release", "timbreLag", "releaseSpeed", "releaseDuration", "timbreAttack", "timbreDecay", "timbreRelease"]
    .map(key => ["dsf_" + key + "Ms", "dsf_" + key]),
  ...["iso226", "sustain", "timbrePeakOffset", "timbreSustainOffset", "velocityToVolume",
    "velocityToTimbre", "velocityToAttack", "releaseVelocityToRelease", "pressureToVolume", "pressureToVolumeCurve", "pressureToTimbre", "releaseAmount", "expressionY"]
    .map(key => ["dsf_" + key + "Percent", "dsf_" + key, 100]),
  ["sc_brightnessPercent", "osc_brightness", 100], ["sc_releaseEnvelopePercent", "osc_releaseEnvelope", 100],
  ["sc_releaseTimeMs", "osc_releaseTime", 1000],
  ["sc_releaseRasterOnly", "osc_releaseRasterOnly"], ["sc_retriggerBuzzFormant", "osc_retrigger_buzz_formant"],
  ...["pluck", "buzz", "formant", "saw"].map(layer => ["sc_" + layer, "osc_volume_" + layer]),
  ["dsf_phaseDegrees", "dsf_phase"], ["dsf_phaseRandomDegrees", "dsf_phaseRandom"],
  ["dsf_phaseLevelCompensation", "dsf_phaseCompensation"], ["dsf_pressureToPhaseDegrees", "dsf_pressureToPhase"],
  ["timingOffsetInternalMs", "timing_offset_samples"], ["timingOffsetDsfMs", "timing_offset_dsf"],
  ["timingOffsetFluidSynthMs", "timing_offset_fluidsynth"], ["timingOffsetSuperColliderMs", "timing_offset_supercollider"],
];
const fileFields = new Map(fields.map(([name, key, scale]) => [name, { key, scale }]));

export function readSoundFileSettings(settings) {
  const values = {};
  for (const [name, value] of Object.entries(settings)) {
    const field = fileFields.get(name);
    if (!field) throw new Error(`Unknown User Sound setting: ${name}`);
    if (field.scale === "json") {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected an object for ${name}`);
      values[field.key] = JSON.stringify(value);
      continue;
    }
    if (field.scale && !Number.isFinite(value)) throw new Error(`Expected a number for ${name}`);
    if (field.key === "instrument") values.instrument = sampleIds.get(value) ?? value;
    else values[field.key] = field.scale ? value / field.scale : value;
  }
  return values;
}

export function toUserSoundFile(record) {
  const settings = {};
  for (const [name, key, scale] of fields) {
    const value = record.settings[key];
    if (["sample_attack_ms", "sample_release_ms"].includes(key) && value == null) continue;
    // Remove binary arithmetic noise from displayed percentages and times.
    if (scale === "json") {
      try { settings[name] = JSON.parse(value || "{}"); } catch { settings[name] = {}; }
    }
    else if (key === "instrument") settings[name] = sampleNames.get(value) ?? value;
    else settings[name] = scale ? Number((value * scale).toPrecision(15)) : value;
  }
  return { ...record, version: 2, settings };
}
