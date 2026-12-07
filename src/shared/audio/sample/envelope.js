import { instruments } from "./instruments.js";

const samples = instruments.flatMap(group => group.instruments);
const DEFAULT_SAMPLE = "WMRIByzantineST";
export const sampleEnvelopeStep = value => value <= 100 ? 1 : value <= 500 ? 5 : value <= 1000 ? 10 : 20;

export const SAMPLE_ENVELOPE_LIMITS = Object.freeze({
  sample_attack_ms: Object.freeze({ min: 0, max: 1000, step: sampleEnvelopeStep, fineStep: 1 }),
  sample_release_ms: Object.freeze({ min: 0, max: 4000, step: sampleEnvelopeStep, fineStep: 1 }),
});

export function sampleEnvelopeDefaults(instrumentId) {
  const instrument = samples.find(sample =>
    sample.fileName === instrumentId || sample.name === instrumentId,
  ) ?? samples.find(sample => sample.fileName === DEFAULT_SAMPLE);
  return {
    sample_attack_ms: (instrument?.attack ?? 0) * 1000,
    sample_release_ms: (instrument?.release ?? 0) * 1000,
  };
}

export function sampleEnvelopeControlsFromSettings(settings = {}) {
  const defaults = sampleEnvelopeDefaults(settings.instrument);
  const value = (key) => {
    const { min, max } = SAMPLE_ENVELOPE_LIMITS[key];
    const raw = Number.isFinite(settings[key]) ? settings[key] : defaults[key];
    return Math.max(min, Math.min(max, raw));
  };
  return {
    attackMs: value("sample_attack_ms"),
    releaseMs: value("sample_release_ms"),
  };
}
