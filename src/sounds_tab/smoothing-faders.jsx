import PropTypes from "prop-types";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";
import { MINIMUM_SMOOTHING_MAX_MS, SMOOTHING_MAX_MS } from "../shared/audio/smoothing-law.js";

// The smoothing faders of FluidSynth and DSF (see smoothing-law.js): the shared
// minimum (0-100 ms) first, then the full-range times (0-500 ms). Values
// read "N ms", as the ADSR faders do. A time is 0 (off, label greyed) or
// at least the minimum. With every time off, the minimum is greyed, reads
// "off" and is disabled.
// defaults holds each fader's double-click value (0 when absent).
// ariaPrefix tells two engines' faders apart when both panels are open.
export default function SmoothingFaders({ times, minimumKey, values, defaults = {}, disabled = false, ariaPrefix = "", onInput, onCommit }) {
  const active = times.some(([key]) => values[key] > 0);
  const fader = (key, label, max, value, off, offText, inactive) => (
    <label key={key} title={key === minimumKey
      ? "Shortest glide for any change; the other times cannot go below it."
      : "Glide time for a full-range change; 0 is off."}>
      <span class={off ? "smoothing-off" : undefined}>{label}</span>
      <span class="sidebar-input settings-form__range-row">
        <CustomRangeSlider ariaLabel={ariaPrefix + label} min={0} max={max} step={1}
          defaultValue={defaults[key] ?? 0} value={value} disabled={disabled || inactive}
          onInputValue={next => onInput(key, next)}
          onCommitValue={next => onCommit(key, next)} />
        <span class="settings-form__range-value">{offText ? "off" : `${value} ms`}</span>
      </span>
    </label>
  );
  return <>
    {fader(minimumKey, "Minimum Smoothing", MINIMUM_SMOOTHING_MAX_MS, values[minimumKey],
      !active || values[minimumKey] === 0, !active, !active)}
    {times.map(([key, label]) => fader(key, label, SMOOTHING_MAX_MS, values[key], values[key] === 0, values[key] === 0, false))}
  </>;
}
SmoothingFaders.propTypes = {
  times: PropTypes.arrayOf(PropTypes.arrayOf(PropTypes.string)).isRequired,
  minimumKey: PropTypes.string.isRequired,
  values: PropTypes.object.isRequired,
  defaults: PropTypes.object,
  disabled: PropTypes.bool,
  ariaPrefix: PropTypes.string,
  onInput: PropTypes.func.isRequired,
  onCommit: PropTypes.func.isRequired,
};
