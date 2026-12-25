import { useLayoutEffect, useState } from "preact/hooks";
import { useSoundParameter } from "../shared/audio/use-sound-session.js";
import { readMixerValue } from "../shared/audio/sound-mixer.js";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";

export default function MixerFader({ session, parameter, label, ariaLabel = label, max = 1,
  defaultValue = 0.5, disabled, layerIndex, switches, title }) {
  const layer = layerIndex !== undefined;
  const [muted, setMuted] = useState(() => switches?.read(layerIndex) === false);
  useLayoutEffect(() => {
    const update = () => setMuted(switches?.read(layerIndex) === false);
    update();
    return switches?.subscribe(layerIndex, update);
  }, [switches, layerIndex]);
  const value = useSoundParameter(session, parameter) ?? readMixerValue(parameter);
  const layerOff = layer && (muted || value === 0);
  const layerClass = layerOff ? "scsynth-layer-label scsynth-layer-label--muted" : "scsynth-layer-label";
  return <label title={title}>
    <span class={layer ? layerClass : undefined}>{label}{muted && " (muted)"}</span>
    <span class="sidebar-input settings-form__range-row">
      <CustomRangeSlider bindingTarget={parameter} bindingLabel={layer ? `SuperCollider ${ariaLabel}` : parameter === "synth_volume" ? "Built-in Samples volume" : ariaLabel}
        ariaLabel={ariaLabel} ariaValueText={muted ? value.toFixed(2) + ", muted" : layerOff ? "Off" : undefined} min={0} max={max} step={max === 1 ? 0.01 : 1}
        value={value} defaultValue={defaultValue} disabled={disabled}
        onInputValue={next => session.setParameter(parameter, next)} />
      <span class="settings-form__range-value">
        {layerOff ? "Off" : layer || !Number.isInteger(value) ? value.toFixed(2) : value}
      </span>
    </span>
  </label>;
}
