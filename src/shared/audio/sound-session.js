import { releaseControls } from "./supercollider-release-controls.js";
import { DSF_DEFAULTS, dsfControlsFromSettings } from "./dsf/controls.js";
import { SAMPLE_ENVELOPE_LIMITS, sampleEnvelopeControlsFromSettings } from "./sample/envelope.js";
import { isMixerParameter, mixerValue, readMixerValue } from "./sound-mixer.js";
import { countAudioTestEvent } from "./runtime-diagnostics.js";
import { clampTimingOffset, isTimingOffsetKey, setEngineTimingOffsets } from "./engine-timing.js";

export const isSoundParameter = key => key === "osc_brightness" || isTimingOffsetKey(key) || Object.hasOwn(releaseControls, key) ||
  Object.hasOwn(SAMPLE_ENVELOPE_LIMITS, key) || isMixerParameter(key) ||
  (key.startsWith("dsf_") && typeof DSF_DEFAULTS[key.slice(4)] === "number");

// Live controls are independent of the sidebar and the persisted settings.
// Keep committed previews until App acknowledges them on its next render.
export function createSoundSession(getBindings, { settleMs = 200 } = {}) {
  const changes = new EventTarget();
  let pending = {};
  let committed = {};
  let timer;
  let dsfSettings;
  let dsfControls;
  const mixer = new Map();
  const readMixer = key => {
    if (!mixer.has(key)) mixer.set(key, readMixerValue(key, getBindings().settings));
    return mixer.get(key);
  };

  const readParameter = key => {
    if (isMixerParameter(key)) return readMixer(key);
    const settings = getBindings().settings;
    const sampleEnvelope = Object.hasOwn(SAMPLE_ENVELOPE_LIMITS, key)
      ? sampleEnvelopeControlsFromSettings(settings)[key === "sample_attack_ms" ? "attackMs" : "releaseMs"]
      : undefined;
    if (isTimingOffsetKey(key)) return clampTimingOffset(pending[key] ?? committed[key] ?? settings[key] ?? 0);
    return pending[key] ?? committed[key] ?? settings[key] ?? releaseControls[key]?.defaultValue ??
      sampleEnvelope ?? (key === "osc_brightness" ? 0.2 : DSF_DEFAULTS[key.slice(4)]);
  };

  const workingSettings = base =>
    Object.keys(committed).length || Object.keys(pending).length
      ? { ...base, ...committed, ...pending }
      : base;

  const flush = () => {
    clearTimeout(timer);
    const updates = pending;
    pending = {};
    if (!Object.keys(updates).length) return;
    for (const [key, value] of Object.entries(updates)) {
      if (!isMixerParameter(key)) committed[key] = value;
    }
    getBindings().commit(updates);
    countAudioTestEvent("soundSettingsCommits");
  };

  return {
    changes,
    readMixer,
    readParameter,
    mixerValues: () => Object.fromEntries(mixer),
    settings: workingSettings,
    acknowledge(settings) {
      for (const key of Object.keys(committed)) {
        if (settings[key] === committed[key]) delete committed[key];
      }
    },
    setParameter(key, value) {
      const brightness = key === "osc_brightness";
      const mix = isMixerParameter(key);
      if (!isSoundParameter(key)) {
        throw new Error(`Unknown sound parameter: ${key}`);
      }
      const bindings = getBindings();
      if (mix) {
        const next = mixerValue(key, value);
        if (readMixer(key) === next) return;
        mixer.set(key, next);
        pending[key] = next;
        bindings.applyMixer?.(key, next);
        countAudioTestEvent("mixerControlEdits");
      } else if (Object.hasOwn(releaseControls, key)) {
        const { min, max } = releaseControls[key];
        if (!Number.isFinite(value)) return;
        const next = Math.max(min, Math.min(max, value));
        if (readParameter(key) === next) return;
        pending[key] = next;
        bindings.releaseHandlers[key](next);
      } else if (isTimingOffsetKey(key)) {
        if (!Number.isFinite(value)) return;
        const next = clampTimingOffset(value);
        if (readParameter(key) === next) return;
        pending[key] = next;
        // Live: the next attack already uses it.
        setEngineTimingOffsets({ [key]: next });
      } else if (brightness) {
        const base = workingSettings(bindings.settings);
        const next = Math.max(0, Math.min(1, Number(value) || 0));
        if (bindings.oscBrightness?.value !== next) bindings.applyBrightness?.(next);
        if ((base[key] ?? 0.2) === next) return;
        pending[key] = next;
        countAudioTestEvent("oscBrightnessEdits");
      } else if (Object.hasOwn(SAMPLE_ENVELOPE_LIMITS, key)) {
        const { min, max } = SAMPLE_ENVELOPE_LIMITS[key];
        if (!Number.isFinite(value)) return;
        const next = Math.max(min, Math.min(max, value));
        if (readParameter(key) === next) return;
        const base = workingSettings(bindings.settings);
        pending[key] = next;
        bindings.applySampleEnvelope?.(
          sampleEnvelopeControlsFromSettings({ ...base, [key]: next }),
        );
      } else {
        const base = workingSettings(bindings.settings);
        if (dsfSettings !== bindings.settings || !dsfControls) {
          dsfSettings = bindings.settings;
          dsfControls = dsfControlsFromSettings(base);
        }
        const controls = dsfControlsFromSettings({ ...base, [key]: value });
        const next = controls[key.slice(4)];
        if (dsfControls[key.slice(4)] === next) return;
        dsfControls = controls;
        pending[key] = next;
        bindings.applyDsf?.(controls);
        countAudioTestEvent("dsfControlEdits");
      }
      changes.dispatchEvent(new CustomEvent("change", { detail: key }));
      clearTimeout(timer);
      timer = setTimeout(flush, settleMs);
    },
    flush,
    discardEdits() {
      clearTimeout(timer);
      pending = {};
      committed = {};
      mixer.clear();
      dsfControls = undefined;
      setEngineTimingOffsets(getBindings().settings ?? {});
    },
  };
}
