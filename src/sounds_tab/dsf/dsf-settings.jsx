import { Fragment } from "preact";
import TimingOffsetFader from "../timing-offset-fader.jsx";
import { useState } from "preact/hooks";
import PropTypes from "prop-types";
import { useWorkingSoundSettings } from "../../shared/audio/use-sound-session.js";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import { DSF_AMOUNT_ROUTES, modulationRouteDescription, pressureTimbreDepth, pressureVolumeBoostDb, pressureVolumeCurveExponent, velocityAttackFactor, velocityReleaseFactor, velocityTimbreDepth, velocityVolumeFaderStep, velocityVolumeRange } from "../../shared/audio/dsf/modulation.js";
import { DSF_DEFAULTS, dsfControlsFromSettings, dsfEnvelopeStep, dsfRange } from "../../shared/audio/dsf/controls.js";
import { prepareDsfExpressionModeChange, writeDsfExpressionProfiles } from "../../shared/audio/dsf/expression-profiles.js";

const FADER_HELP = Object.freeze({
  ...Object.fromEntries(DSF_AMOUNT_ROUTES.map(route => [route.control, modulationRouteDescription(route.control)])),
  releaseAmount: "Brightness added as falling pressure reaches MIDI 24 or below. Zero turns the release accent off. Release Velocity → Release increases this amount at high release velocity.",
  releaseSpeed: "Time for the release brightness to rise. Release Velocity → Release shortens this time at high release velocity.",
  releaseDuration: "Duration of the pressure lift. Release Velocity → Release shortens this duration at high release velocity. On note-off, an enabled volume ADSR uses its own Release time.",
  timbreLag: "Time for pressure-driven timbre to travel its full range. Smaller changes take proportionally less time.",
  timbreTiltFrequency: "Frequency where the smooth logarithmic timbre tilt is neutral.",
  timbreTiltAmount: "Maximum frequency-dependent Timbre offset, up to 0.5. Positive values brighten higher notes and darken lower notes; negative values do the reverse.",
  pressureToVolume: modulationRouteDescription("pressureToVolume"),
  pressureToVolumeCurve: modulationRouteDescription("pressureToVolumeCurve"),
  pressureToTimbre: modulationRouteDescription("pressureToTimbre"),
  expressionY: modulationRouteDescription("expressionY"),
  timbrePeakOffset: "Attack peak offset relative to the Timbre setting. −100% reaches 0, +100% reaches 1, and 0% stays at the base setting. Sustain is independent; release returns to base.",
  timbreSustainOffset: "Independent sustain offset relative to the Timbre setting: −100% reaches 0, +100% reaches 1, and 0% stays at base. Can lie above or below the peak.",
  iso226: "Relative level compensation by note fundamental, based on the ISO 226:2023 60-phon contour with a gentle 80–200 Hz reduction. 0% is off; 100% applies the full contour and level trim. Intermediate amounts scale the adjustment in decibels. Not calibrated SPL or a per-harmonic EQ.",
});
const COMPACT_CONTROLS = new Set(["volume", "iso226", "partials", "timbre", "timbreTiltFrequency", "timbreTiltAmount"]);
const VOLUME_ENVELOPE_CONTROLS = new Set(["attack", "decay", "sustain", "release"]);
const TIMBRE_ENVELOPE_CONTROLS = new Set(["timbrePeakOffset", "timbreAttack", "timbreDecay", "timbreSustainOffset", "timbreRelease"]);
const ENVELOPE_TIME_CONTROLS = new Set(["attack", "decay", "release", "timbreAttack", "timbreDecay", "timbreRelease"]);
const FINE_DRAG_CONTROLS = new Set([...ENVELOPE_TIME_CONTROLS, "timbreLag"]);
const PRESSURE_MODE_AMOUNT_ROUTES = new Set(["velocityToVolume", "velocityToTimbre", "releaseVelocityToRelease"]);
const VALUE_TEXT_CONTROLS = new Set(["velocityToVolume", "velocityToTimbre", "velocityToAttack",
  "releaseVelocityToRelease", "pressureToVolume", "pressureToVolumeCurve", "pressureToTimbre"]);
const ENVELOPE_DIVIDER_CONTROLS = new Set(["release", "timbreRelease"]);
const velocityVolumeBoostLabel = amount => {
  const { high } = velocityVolumeRange(amount);
  return `±${(20 * Math.log10(high)).toFixed(1)} dB`;
};
const velocityTimbreDepthLabel = amount => `±${velocityTimbreDepth(amount).toFixed(2)}`;
const velocityAttackFactorLabel = amount => `×/÷${velocityAttackFactor(amount).toFixed(2)}`;
const velocityReleaseFactorLabel = amount => `×/÷${velocityReleaseFactor(amount).toFixed(2)}`;
const pressureVolumeBoostLabel = amount => {
  const db = pressureVolumeBoostDb(amount);
  return db === 0 ? "0.0 dB" : `+${db.toFixed(1)} dB`;
};
const pressureTimbreDepthLabel = amount => {
  const offset = pressureTimbreDepth(amount);
  return offset < 0 ? `−${Math.abs(offset).toFixed(2)}` : offset > 0 ? `+${offset.toFixed(2)}` : "0.00";
};
const timbreTiltAmountLabel = amount => amount < 0 ? `−${Math.abs(amount).toFixed(2)}` : amount > 0 ? `+${amount.toFixed(2)}` : "0.00";
const pressureVolumeCurveLabel = amount => amount <= 0 ? "Favours low" : amount >= 1 ? "Favours high"
  : amount === .5 ? "Linear" : `Exp ${pressureVolumeCurveExponent(amount).toFixed(2)}`;
const velocityRouteValue = (control, controls) => {
  if (control === "velocityToVolume") return velocityVolumeBoostLabel(controls.velocityToVolume);
  if (control === "velocityToTimbre") return velocityTimbreDepthLabel(controls.velocityToTimbre);
  if (control === "velocityToAttack") return velocityAttackFactorLabel(controls.velocityToAttack);
  if (control === "releaseVelocityToRelease") return velocityReleaseFactorLabel(controls.releaseVelocityToRelease);
  return `${Math.round(controls[control] * 100)}%`;
};

export default function DsfSettings({ settings, onChange, soundSession }) {
  const workingSettings = useWorkingSoundSettings(soundSession, settings, "dsf_");
  const controls = dsfControlsFromSettings(workingSettings);
  const [collapsed, setCollapsed] = useState(() => sessionStorage.getItem("hexatone_dsf_collapsed") !== "false");
  const save = (key, value) => {
    (key === "output_dsf" ? sessionStorage : localStorage).setItem(key, String(value));
    onChange(key, value);
  };
  const changeExpressionMode = event => {
    soundSession?.flush();
    const nextMode = event.currentTarget.value;
    const currentMode = controls.expressionMode;
    if (nextMode === currentMode) return;
    const change = prepareDsfExpressionModeChange(
      workingSettings.dsf_expressionProfiles, controls, nextMode,
    );
    save("dsf_expressionProfiles", writeDsfExpressionProfiles(change.profiles, controls));
    for (const [key, value] of Object.entries(change.activeProfile))
      if (controls[key] !== value) save(`dsf_${key}`, value);
    save("dsf_expressionMode", change.expressionMode);
  };
  const faders = [
    ["volume", "Volume", 0.01, controls.volume.toFixed(2)],
    ["iso226", "ISO-226 compensation amount", 0.01, `${Math.round(controls.iso226 * 100)}%`],
    ["attack", "Attack", dsfEnvelopeStep, `${controls.attack} ms`],
    ["decay", "Decay", dsfEnvelopeStep, `${controls.decay} ms`],
    ["sustain", "Sustain", 0.01, `${Math.round(controls.sustain * 100)}%`],
    ["release", "Release", dsfEnvelopeStep, `${controls.release} ms`],
    ["partials", "Number of harmonic partials", 1, controls.partials],
    ["timbre", "Timbre", 0.001, controls.timbre.toFixed(2)],
    ["timbreTiltFrequency", "Timbre Tilt Frequency", 1, `${Math.round(controls.timbreTiltFrequency)} Hz`],
    ["timbreTiltAmount", "Timbre Tilt Amount", 0.01, timbreTiltAmountLabel(controls.timbreTiltAmount)],
    ["timbrePeakOffset", "Timbre peak offset", 0.01, `${Math.round(controls.timbrePeakOffset * 100)}%`],
    ["timbreAttack", "Timbre attack", dsfEnvelopeStep, `${controls.timbreAttack} ms`],
    ["timbreDecay", "Timbre decay", dsfEnvelopeStep, `${controls.timbreDecay} ms`],
    ["timbreSustainOffset", "Timbre sustain offset", 0.01, `${Math.round(controls.timbreSustainOffset * 100)}%`],
    ["timbreRelease", "Timbre release", dsfEnvelopeStep, `${controls.timbreRelease} ms`],
  ];
  const isBypass = controls.expressionMode === "bypass";
  const isPressure = controls.expressionMode === "pressure";
  const isHandoff = controls.expressionMode === "handoff";
  const isPressureControlMode = isPressure || isHandoff;
  const compactControls = isBypass || collapsed;
  const showEnvelopes = !collapsed && !isBypass && !isPressure;
  const faderDefaultValue = key => key === "timbreLag" ? 500
    : key === "pressureToVolume" ? 1
      : key === "pressureToVolumeCurve" ? .5
      : (FINE_DRAG_CONTROLS.has(key) || key === "partials") ? undefined : DSF_DEFAULTS[key];
  const renderFader = ([key, label, step, display]) => {
    const timeControl = ENVELOPE_TIME_CONTROLS.has(key);
    const ariaValueText = VALUE_TEXT_CONTROLS.has(key) || display === "Off" ? display : undefined;
    return <label
      class={display === "Off" ? "dsf-pressure-off" : undefined}
      title={FADER_HELP[key] ?? (timeControl ? "Hold Shift while dragging for fine adjustment." : undefined)}>
      {label}<span class="sidebar-input settings-form__range-row">
        <CustomRangeSlider bindingTarget={`dsf_${key}`} ariaLabel={`DSF ${label}`} ariaValueText={ariaValueText}
          min={dsfRange(key)[0]} max={dsfRange(key)[1]} step={step}
          exponent={key === "partials" ? 2 : 1}
          logarithmic={key === "timbreTiltFrequency"}
          fineDrag={FINE_DRAG_CONTROLS.has(key)}
          knee={timeControl ? { value: 100, position: 0.4, exponent: 2 } : undefined}
          defaultValue={faderDefaultValue(key)} value={controls[key]}
          onInputValue={value => soundSession ? soundSession.setParameter(`dsf_${key}`, value) : save(`dsf_${key}`, value)}
          onCommitValue={soundSession?.flush} />
        <span class="settings-form__range-value">{display}</span>
      </span>
    </label>;
  };
  const envelopeToggle = (key, label) => <label class="settings-form__checkbox-row">
    <input type="checkbox" name={`dsf_${key}`} checked={controls[key]}
      aria-label={key === "volumeEnvelope" ? "Volume Envelope" : "Timbre ADSR"}
      onChange={event => save(`dsf_${key}`, event.currentTarget.checked)} />
    {label}
  </label>;
  return <fieldset class="output-routing-fieldset">
    <legend><b>Built-in DSF Synthesis</b>
      <button type="button" class="section-collapse-toggle"
        aria-label={collapsed ? "Show DSF settings" : "Hide DSF settings"}
        aria-expanded={!collapsed}
        title={collapsed ? "Toggle to show DSF settings" : "Toggle to hide DSF settings"}
        onClick={() => {
          sessionStorage.setItem("hexatone_dsf_collapsed", String(!collapsed));
          setCollapsed(!collapsed);
        }}>
        <span aria-hidden="true" class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`} />
      </button>
    </legend>
    <label>Use Oscillator
      <input name="output_dsf" data-binding-target="output_dsf" data-binding-label="DSF Oscillator" type="checkbox" checked={!!settings.output_dsf}
        onChange={event => save("output_dsf", event.currentTarget.checked)} />
    </label>
    {settings.output_dsf && <>
      <TimingOffsetFader session={soundSession} parameter="timing_offset_dsf" engineLabel="DSF" />
      <label>Expression
        <select class="sidebar-input" name="dsf_expressionMode" aria-label="Expression"
          value={controls.expressionMode}
          onChange={changeExpressionMode}>
          <option value="bypass">Bypass</option>
          <option value="envelopes">Envelopes</option>
          <option value="pressure">Pressure</option>
          <option value="handoff">Handoff</option>
        </select>
      </label>
      {faders.filter(([key]) => {
        if (compactControls) return COMPACT_CONTROLS.has(key);
        if (isPressure) return !VOLUME_ENVELOPE_CONTROLS.has(key) && !TIMBRE_ENVELOPE_CONTROLS.has(key);
        return (!VOLUME_ENVELOPE_CONTROLS.has(key) || (showEnvelopes && controls.volumeEnvelope)) &&
          (!TIMBRE_ENVELOPE_CONTROLS.has(key) || (showEnvelopes && controls.timbreEnvelope));
      }).map(fader => <Fragment key={fader[0]}>
        {renderFader(fader)}
        {ENVELOPE_DIVIDER_CONTROLS.has(fader[0]) && <hr class="dsf-envelope-divider" />}
        {showEnvelopes && fader[0] === "iso226" && envelopeToggle("volumeEnvelope", "ADSR (Volume)")}
        {showEnvelopes && fader[0] === "timbreTiltAmount" && envelopeToggle("timbreEnvelope", "ADSR (Timbre)")}
        {showEnvelopes && ((fader[0] === "iso226" && !controls.volumeEnvelope) ||
          (fader[0] === "timbreTiltAmount" && !controls.timbreEnvelope)) && <hr class="dsf-envelope-divider" />}
      </Fragment>)}
      {!isBypass && !collapsed && isPressureControlMode && <hr class="dsf-envelope-divider" />}
      {!isBypass && !collapsed && (isPressure
        ? DSF_AMOUNT_ROUTES.filter(({ control }) => PRESSURE_MODE_AMOUNT_ROUTES.has(control))
        : showEnvelopes ? DSF_AMOUNT_ROUTES : []).map(({ control, label }) => <Fragment key={control}>
        {renderFader([control, label, control === "velocityToVolume" ? velocityVolumeFaderStep() : 0.01,
          velocityRouteValue(control, controls)])}
      </Fragment>)}
      {!compactControls && isPressureControlMode && <>
        {renderFader(["pressureToVolumeCurve", "Pressure → Volume (Curve)", .01,
          pressureVolumeCurveLabel(controls.pressureToVolumeCurve)])}
        {renderFader(["pressureToVolume", "Pressure → Volume (Peak)", .01,
          pressureVolumeBoostLabel(controls.pressureToVolume)])}
      </>}
      {!compactControls && [...(isPressureControlMode ? [] : [["pressureToVolume", "Pressure → Volume (Peak)"]]), ["pressureToTimbre", "Pressure → Timbre"]].map(([key, label]) =>
        <Fragment key={key}>{renderFader([key, label, 0.01, key === "pressureToVolume"
          ? pressureVolumeBoostLabel(controls.pressureToVolume)
          : pressureTimbreDepthLabel(controls.pressureToTimbre)])}</Fragment>)}
      {!compactControls && <>
        {renderFader(["timbreLag", "Timbre Lag", dsfEnvelopeStep, `${controls.timbreLag} ms`])}
        {renderFader(["releaseAmount", "Release Amount", .01, controls.releaseAmount ? `${Math.round(controls.releaseAmount * 100)}%` : "Off"])}
        {renderFader(["releaseSpeed", "Release Speed", .1, `${Math.round(controls.releaseSpeed)} ms`])}
        {renderFader(["releaseDuration", "Release Duration", .1, `${Math.round(controls.releaseDuration)} ms`])}
        {renderFader(["expressionY", "Expression (Y/Mod/Foot)", 0.01, `${Math.round(controls.expressionY * 100)}%`])}
        <label class="settings-form__checkbox-row" title="Generate per-note Y and Z from attack velocity and aftertouch using the EaganMatrix output mapping.">
          <input type="checkbox" name="dsf_generateYZ" checked={controls.generateYZ}
            onChange={event => save("dsf_generateYZ", event.currentTarget.checked)} />
          Generate YZ
        </label>
      </>}
    </>}
  </fieldset>;
}
DsfSettings.propTypes = { settings: PropTypes.object.isRequired, onChange: PropTypes.func.isRequired, soundSession: PropTypes.object };
