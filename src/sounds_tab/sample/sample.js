/**
 * Built-in instrument and volume controls backed by sample_synth/instruments.js.
 * Reports selections and live volume changes to the parent; it does not instantiate
 * an AudioContext or release sounding voices itself.
 */

import { selectInternalInstrument } from "../../shared/audio/sound-selector.js";
import {
  SAMPLE_ENVELOPE_LIMITS,
  sampleEnvelopeControlsFromSettings,
} from "../../shared/audio/sample/envelope.js";
import { useWorkingSoundSettings } from "../../shared/audio/use-sound-session.js";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import { ladderFor } from "../../shared/input/control-curves.js";
import MixerFader from "../mixer-fader.jsx";
import PropTypes from "prop-types";

const Sample = (props) => {
  const workingSettings = useWorkingSoundSettings(props.soundSession, props.settings, "sample_");
  const envelope = sampleEnvelopeControlsFromSettings(workingSettings);
  const faders = [
    ["sample_attack_ms", "Attack", envelope.attackMs],
    ["sample_release_ms", "Release", envelope.releaseMs],
  ];
  const renderEnvelopeFader = ([key, label, value]) => {
    const { min, max, step, fineStep } = SAMPLE_ENVELOPE_LIMITS[key];
    return <label title="Hold Shift while dragging or using arrow keys for 1 ms fine control.">
      {label}<span class="sidebar-input settings-form__range-row">
        <CustomRangeSlider bindingTarget={key} bindingLabel={`Internal Sound ${label}`}
          ariaLabel={`Internal Sound ${label}`} ariaValueText={`${Math.round(value)} ms`}
          min={min} max={max} step={step} ladder={ladderFor(key, min, max)}
          fineDrag fineStep={fineStep} value={value}
          onInputValue={next => props.soundSession
            ? props.soundSession.setParameter(key, next)
            : props.onChange(key, next)}
          onCommitValue={props.soundSession?.flush} />
        <span class="settings-form__range-value">{Math.round(value)} ms</span>
      </span>
    </label>;
  };
  return (
    <>
      <label>
        Instrument
        <Instruments
          value={props.settings.instrument}
          groups={props.instruments}
          onChange={instrument => selectInternalInstrument(instrument, props.settings, props.soundRecall, props.onChange)}
        />
      </label>
      <MixerFader session={props.soundSession} parameter="synth_volume" label="Volume" />
      {faders.map(renderEnvelopeFader)}
    </>
  );
};

Sample.propTypes = {
  onChange: PropTypes.func.isRequired,
  soundSession: PropTypes.object,
  soundRecall: PropTypes.object,
  instruments: PropTypes.array,
  settings: PropTypes.shape({
    instrument: PropTypes.string,
    sample_attack_ms: PropTypes.number,
    sample_release_ms: PropTypes.number,
  }),
};

const Instruments = (props) => (
  <select
    name="instrument"
    class="sidebar-input"
    value={props.value}
    onChange={e => props.onChange(e.currentTarget.value)}
  >
    <option value="OFF">OFF (no sound)</option>
    {props.groups.map((group) => (
      <optgroup label={group.name}>
        {group.instruments.map((instrument) => (
          <option value={instrument.fileName}>{instrument.name}</option>
        ))}
      </optgroup>
    ))}
  </select>
);

Instruments.propTypes = {
  value: PropTypes.string,
  onChange: PropTypes.func,
  groups: PropTypes.arrayOf(
    PropTypes.shape({
      name: PropTypes.string.isRequired,
      instruments: PropTypes.arrayOf(
        PropTypes.shape({
          name: PropTypes.string.isRequired,
          fileName: PropTypes.string.isRequired,
        }),
      ),
    }),
  ),
};

export default Sample;
