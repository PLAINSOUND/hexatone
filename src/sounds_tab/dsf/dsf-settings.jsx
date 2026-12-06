import { Fragment } from "preact";
import { useState } from "preact/hooks";
import PropTypes from "prop-types";
import { useWorkingSoundSettings } from "../../shared/audio/use-sound-session.js";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import { DSF_AMOUNT_ROUTES, modulationRouteDescription } from "../../shared/audio/dsf/modulation.js";
import { DSF_DEFAULTS, dsfControlsFromSettings, dsfEnvelopeStep, dsfRange } from "../../shared/audio/dsf/controls.js";

const FADER_HELP = Object.freeze({
  ...Object.fromEntries(DSF_AMOUNT_ROUTES.map(route => [route.control, modulationRouteDescription(route.control)])),
  releaseAmount: "Brightness added as falling pressure reaches MIDI 24 or below. Zero turns the release accent off.",
  releaseSpeed: "Time for the release brightness to rise.",
  releaseDuration: "Duration of the pressure lift. On note-off, an enabled volume ADSR uses its own Release time.",
  timbreLag: "Time for pressure-driven timbre to travel its full range. In bypass mode the Timbre fader and pressure boost set that range. Smaller changes take proportionally less time.",
  pressureToVolume: modulationRouteDescription("pressureToVolume"),
  pressureToTimbre: modulationRouteDescription("pressureToTimbre"),
  expressionY: modulationRouteDescription("expressionY"),
  timbrePeakOffset: "Attack peak offset relative to the Timbre setting. −100% reaches 0, +100% reaches 1, and 0% stays at the base setting. Sustain is independent; release returns to base.",
  timbreSustainOffset: "Independent sustain offset relative to the Timbre setting: −100% reaches 0, +100% reaches 1, and 0% stays at base. Can lie above or below the peak.",
  iso226: "Relative level compensation by note fundamental, based on the ISO 226:2023 60-phon contour with a gentle 80–200 Hz reduction. 0% is off; 100% applies the full contour and level trim. Intermediate amounts scale the adjustment in decibels. Not calibrated SPL or a per-harmonic EQ.",
});

export default function DsfSettings({ settings, onChange, soundSession }) {
  const controls = dsfControlsFromSettings(useWorkingSoundSettings(soundSession, settings, "dsf_"));
  const [collapsed, setCollapsed] = useState(() => sessionStorage.getItem("hexatone_dsf_collapsed") !== "false");
  const save = (key, value) => {
    (key === "output_dsf" ? sessionStorage : localStorage).setItem(key, String(value));
    onChange(key, value);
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
    ["timbrePeakOffset", "Timbre peak offset", 0.01, `${Math.round(controls.timbrePeakOffset * 100)}%`],
    ["timbreAttack", "Timbre attack", dsfEnvelopeStep, `${controls.timbreAttack} ms`],
    ["timbreDecay", "Timbre decay", dsfEnvelopeStep, `${controls.timbreDecay} ms`],
    ["timbreSustainOffset", "Timbre sustain offset", 0.01, `${Math.round(controls.timbreSustainOffset * 100)}%`],
    ["timbreRelease", "Timbre release", dsfEnvelopeStep, `${controls.timbreRelease} ms`],
  ];
  const showEnvelopes = !collapsed && !controls.bypassEnvelopesAndVelocity;
  const volumeKeys = ["attack", "decay", "sustain", "release"];
  const timbreKeys = ["timbrePeakOffset", "timbreAttack", "timbreDecay", "timbreSustainOffset", "timbreRelease"];
  const timeKeys = ["timbreLag", "attack", "decay", "release", "timbreAttack", "timbreDecay", "timbreRelease"];
  const renderFader = ([key, label, step, display]) => <label
    class={display === "Off" ? "dsf-pressure-off" : undefined}
    title={FADER_HELP[key] ?? (timeKeys.includes(key) ? "Hold Shift while dragging for fine adjustment." : undefined)}>
    {label}<span class="sidebar-input settings-form__range-row">
      <CustomRangeSlider bindingTarget={`dsf_${key}`} ariaLabel={`DSF ${label}`} ariaValueText={display === "Off" ? display : undefined} min={dsfRange(key)[0]} max={dsfRange(key)[1]} step={step}
        exponent={key === "partials" ? 2 : 1}
        fineDrag={timeKeys.includes(key)}
        knee={timeKeys.includes(key) ? { value: 100, position: 0.4, exponent: 2 } : undefined}
        defaultValue={(timeKeys.includes(key) || key === "partials") ? undefined : DSF_DEFAULTS[key]} value={controls[key]}
        onInputValue={value => soundSession ? soundSession.setParameter(`dsf_${key}`, value) : save(`dsf_${key}`, value)}
        onCommitValue={soundSession?.flush} />
      <span class="settings-form__range-value">{display}</span>
    </span>
  </label>;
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
      {faders.filter(([key]) => (!volumeKeys.includes(key) || (showEnvelopes && controls.volumeEnvelope)) &&
        (!timbreKeys.includes(key) || (showEnvelopes && controls.timbreEnvelope))).map(fader => <Fragment key={fader[0]}>
        {renderFader(fader)}
        {["release", "timbreRelease"].includes(fader[0]) && <hr class="dsf-envelope-divider" />}
        {showEnvelopes && fader[0] === "iso226" && envelopeToggle("volumeEnvelope", "ADSR (Volume)")}
        {showEnvelopes && fader[0] === "timbre" && envelopeToggle("timbreEnvelope", "ADSR (Timbre)")}
        {((fader[0] === "iso226" && (!showEnvelopes || !controls.volumeEnvelope)) ||
          (fader[0] === "timbre" && (!showEnvelopes || !controls.timbreEnvelope))) && <hr class="dsf-envelope-divider" />}
      </Fragment>)}
      <label class="settings-form__checkbox-row">
        <input type="checkbox" name="dsf_bypassEnvelopesAndVelocity" checked={controls.bypassEnvelopesAndVelocity}
          onChange={event => save("dsf_bypassEnvelopesAndVelocity", event.currentTarget.checked)} />
        Bypass Envelopes and Velocity
      </label>
      {showEnvelopes && DSF_AMOUNT_ROUTES.map(({ control, label }) => <Fragment key={control}>
        {renderFader([control, label, 0.01, `${Math.round(controls[control] * 100)}%`])}
      </Fragment>)}
      {[["pressureToVolume", "Pressure → Volume"], ["pressureToTimbre", "Pressure → Timbre"]].map(([key, label]) =>
        <Fragment key={key}>{renderFader([key, label, 0.01, controls.bypassEnvelopesAndVelocity && controls[key] === 0
          ? "Off" : `${Math.round(controls[key] * 100)}%`])}</Fragment>)}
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
  </fieldset>;
}
DsfSettings.propTypes = { settings: PropTypes.object.isRequired, onChange: PropTypes.func.isRequired, soundSession: PropTypes.object };
