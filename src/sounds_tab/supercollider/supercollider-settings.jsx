/**
 * Browser-local SuperCollider routing options: OSC bridge or in-browser
 * SuperSonic, including the existing layer, sustain and release controls.
 */

import { useEffect, useState } from "preact/hooks";
import TimingOffsetFader from "../timing-offset-fader.jsx";
import PropTypes from "prop-types";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import { ladderFor } from "../../shared/input/control-curves.js";
import { DEFAULT_BRIDGE_URL, getBridgeToken, setBridgeToken } from "../../shared/audio/osc/bridge-auth.js";

import MixerFader from "../mixer-fader.jsx";
import { SC_DISPLAY_ORDER, SC_LAYERS } from "../../shared/audio/supercollider-layers.js";
import { releaseControls } from "../../shared/audio/supercollider-release-controls.js";
import { useSoundParameter } from "../../shared/audio/use-sound-session.js";
import { SUPERSONIC_VERSION } from "../../shared/audio/supersonic/version.js";

function ReleaseFader({ parameter, session }) {
  const { label, min, max, step, fineStep, defaultValue, format, hint } = releaseControls[parameter];
  const value = useSoundParameter(session, parameter) ?? defaultValue;
  return <label>
    {label}
    <span class="sidebar-input settings-form__range-row">
      <CustomRangeSlider bindingTarget={parameter} bindingLabel={`SuperCollider ${label}`}
        ariaLabel={label} min={min} max={max} step={step} defaultValue={defaultValue} ladder={ladderFor(parameter, min, max)}
        fineDrag={fineStep > 0} fineStep={fineStep}
        value={value} onInputValue={next => session.setParameter(parameter, next)}
        onCommitValue={() => session.flush()} />
      <span class="settings-form__range-value">{format(value)}</span>
    </span>
    {hint && <em class="settings-form__helper-text">{hint}</em>}
  </label>;
}

const save = (key, value, onChange) => {
  onChange(key, value);
  sessionStorage.setItem(key, String(value));
};

function BrightnessControl({ brightness, onInputValue }) {
  const [live, setLive] = useState(() => brightness.value ?? brightness);
  useEffect(() => {
    const update = () => setLive(brightness.value ?? brightness);
    brightness.changes?.addEventListener("change", update);
    update();
    return () => brightness.changes?.removeEventListener("change", update);
  }, [brightness]);
  return <label>
    Brightness
    <span class="sidebar-input settings-form__range-row">
      <CustomRangeSlider
        bindingTarget="osc_brightness" bindingLabel="SuperCollider brightness" ariaLabel="Brightness"
        defaultValue={0.2}
        min={0}
        max={1}
        step={1 / 127}
        value={live}
        onInputValue={value => onInputValue?.(Number(value))}
      />
      <span class="settings-form__range-value">{Math.round(live * 100)}%</span>
    </span>
  </label>;
}

const SuperColliderSettings = ({
  settings,
  onChange,
  soundSession,
  oscLayerSwitches,
  oscBrightness: brightness = 0.2,
  onOscBrightnessChange,
  onOscReleaseRasterOnlyChange,
}) => {
  const [collapsed, setCollapsed] = useState(
    () => sessionStorage.getItem("hexatone_scsynth_collapsed") !== "false"
  );
  const bridgeUrl = settings.osc_bridge_url || DEFAULT_BRIDGE_URL;
  const [bridgeToken, changeBridgeToken] = useState(() => getBridgeToken(bridgeUrl));
  const [bridgeError, setBridgeError] = useState("");
  useEffect(() => {
    changeBridgeToken(getBridgeToken(bridgeUrl));
    setBridgeError("");
  }, [bridgeUrl]);
  return (
    <fieldset class="output-routing-fieldset">
      <legend>
        <b>Built-in scsynth</b>
        <button type="button" class="section-collapse-toggle"
          aria-label={collapsed ? "Show scsynth settings" : "Hide scsynth settings"}
          aria-expanded={!collapsed}
          title={collapsed ? "Show scsynth settings" : "Hide scsynth settings"}
          onClick={() => {
            sessionStorage.setItem("hexatone_scsynth_collapsed", String(!collapsed));
            setCollapsed(!collapsed);
          }}>
          <span aria-hidden="true" class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`} />
        </button>
      </legend>
      <div class="settings-form__engine-row">
        <span>Use SuperCollider Sounds</span>
        <span class="settings-form__engine-switch">
          {settings.osc_local && <button type="button" class="preset-utility-btn" disabled={settings.osc_server_off}
            onClick={() => {
              save("output_osc", false, onChange);
              save("osc_server_off", true, onChange);
            }}>Shut Down SuperSonic</button>}
          <input
            name="output_osc" data-binding-target="output_osc" data-binding-label="SuperCollider"
            type="checkbox" aria-label="Use SuperCollider Sounds"
            checked={!!settings.output_osc}
            onChange={(event) => {
              if (event.target.checked && settings.osc_server_off) save("osc_server_off", false, onChange);
              save(event.target.name, event.target.checked, onChange);
            }}
          />
        </span>
      </div>
      <label title="Where the layers run: in the browser (SuperSonic) or in a local scsynth through the OSC bridge.">
        Server
        <select class="sidebar-input" aria-label="scsynth Server"
          value={settings.osc_server_off ? "OFF" : settings.osc_local ? "supersonic" : "bridge"}
          onChange={event => {
            const value = event.currentTarget.value;
            if (value !== "OFF") save("osc_local", value === "supersonic", onChange);
            save("osc_server_off", value === "OFF", onChange);
          }}>
          <option value="OFF">OFF</option>
          <option value="supersonic">SuperSonic {SUPERSONIC_VERSION}</option>
          <option value="bridge">Local via OSC Bridge</option>
        </select>
      </label>
      {/* Shown whenever a server is chosen, so the choice explains itself. */}
      {!settings.osc_server_off && <p class="settings-form__intro-copy">
        <em>
          {settings.osc_local
            ? "SynthDefs run directly in the browser; no OSC bridge to a local server required."
            : 'OSC is sent to SuperCollider via a local WebSocket→OSC bridge. Run "yarn osc-bridge" in a locally cloned repo and use the Synths/SuperCollider-OSC folder to initialise the synths and servers.'}
        </em>
      </p>}
      {settings.output_osc && !settings.osc_server_off && (
        <>
          {!settings.osc_local && (
            <>
            <label>
              Bridge URL
              <input
                name="osc_bridge_url"
                type="text"
                class="sidebar-input"
                key={settings.osc_bridge_url}
                defaultValue={bridgeUrl}
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (value) save("osc_bridge_url", value, onChange);
                  else event.target.value = bridgeUrl;
                }}
              />
            </label>
            <label>
              Bridge pairing token
              <input type="password" class="sidebar-input" autoComplete="off" spellCheck={false}
                value={bridgeToken} placeholder="Paste the token printed by osc-bridge"
                onInput={event => changeBridgeToken(event.currentTarget.value)}
                onBlur={() => {
                  try { setBridgeToken(bridgeUrl, bridgeToken); setBridgeError(""); }
                  catch (error) { setBridgeError(error.message); }
                }} />
            </label>
            <p class="settings-form__helper-text">Stored for this tab session; excluded from presets and shared links.</p>
            {bridgeError && <p role="alert">{bridgeError}</p>}
            </>
          )}

          <TimingOffsetFader session={soundSession}
            parameter="timing_offset_supercollider" engineLabel="SuperCollider" />
          {SC_DISPLAY_ORDER.map(index => SC_LAYERS[index]).map(({ index, label, volumeKey }) =>
            <MixerFader key={label} session={soundSession} parameter={volumeKey}
              label={label} ariaLabel={label + " volume"} layerIndex={index} switches={oscLayerSwitches} />)}

          <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
            <input
              name="osc_retrigger_buzz_formant"
              type="checkbox"
              checked={!!settings.osc_retrigger_buzz_formant}
              onChange={(event) => {
                localStorage.setItem("osc_retrigger_buzz_formant", String(event.target.checked));
                save("osc_retrigger_buzz_formant", event.target.checked, onChange);
              }}
            />
            <span class="settings-form__checkbox-label">Retrigger Buzz + Formant while held</span>
          </label>

          <BrightnessControl brightness={brightness} onInputValue={onOscBrightnessChange} />

          {!collapsed && <>
          <ReleaseFader parameter="osc_releaseEnvelope" session={soundSession} />

          <label title="Off, Release Envelope and Release Time also shape ordinary notes." class="settings-form__checkbox-row settings-form__checkbox-row--tight">
            <input
              type="checkbox"
              checked={!!settings.osc_releaseRasterOnly}
              onChange={(event) => {
                localStorage.setItem("osc_releaseRasterOnly", String(event.target.checked));
                sessionStorage.setItem(
                  "osc_releaseRasterOnly",
                  String(event.target.checked),
                );
                onOscReleaseRasterOnlyChange?.(event.target.checked);
                onChange("osc_releaseRasterOnly", event.target.checked);
              }}
            />
            <span class="settings-form__checkbox-label">
              Apply release envelope to Rastered Glissando only
            </span>
          </label>

          <ReleaseFader parameter="osc_releaseTime" session={soundSession} />
          </>}
        </>
      )}
    </fieldset>
  );
};

SuperColliderSettings.propTypes = {
  settings: PropTypes.object.isRequired,
  onChange: PropTypes.func.isRequired,
  soundSession: PropTypes.object,
  oscLayerSwitches: PropTypes.object,
  oscBrightness: PropTypes.oneOfType([PropTypes.number, PropTypes.object]),
  onOscBrightnessChange: PropTypes.func,
  onOscReleaseRasterOnlyChange: PropTypes.func,
};

export default SuperColliderSettings;
