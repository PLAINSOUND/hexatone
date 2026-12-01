/**
 * Browser-local SuperCollider routing options: OSC bridge or in-browser
 * SuperSonic, including the existing layer, sustain and release controls.
 */

import { useEffect, useState } from "preact/hooks";
import PropTypes from "prop-types";
import CustomRangeSlider from "./shared/range-slider.jsx";
import { getBridgeToken, setBridgeToken } from "../osc_synth/bridge-auth.js";

import MixerFader from "./mixer-fader.jsx";
import { OSC_LAYER_KEYS } from "../audio/sound-mixer.js";
import { releaseControls } from "../osc_synth/release-controls.js";
import { useSoundParameter } from "../hooks/use-sound-session.js";

function ReleaseFader({ parameter, session }) {
  const { label, ariaLabel, min, max, step, defaultValue, format, hint } = releaseControls[parameter];
  const value = useSoundParameter(session, parameter) ?? defaultValue;
  return <label>
    {label}
    <span class="sidebar-input settings-form__range-row">
      <CustomRangeSlider bindingTarget={parameter} bindingLabel={`SuperCollider ${label}`}
        ariaLabel={ariaLabel} min={min} max={max} step={step} defaultValue={defaultValue}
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
        bindingTarget="osc_brightness" bindingLabel="SuperSonic brightness" ariaLabel="Brightness"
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
  onOscQuickReleaseRasterOnlyChange,
}) => {
  const [collapsed, setCollapsed] = useState(
    () => sessionStorage.getItem("hexatone_scsynth_collapsed") !== "false"
  );
  const bridgeUrl = settings.osc_bridge_url || "ws://localhost:8089";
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
          title={collapsed ? "Toggle to show scsynth settings" : "Toggle to hide scsynth settings"}
          onClick={() => {
            sessionStorage.setItem("hexatone_scsynth_collapsed", String(!collapsed));
            setCollapsed(!collapsed);
          }}>
          <span aria-hidden="true" class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`} />
        </button>
      </legend>
      <label>
        Use SuperCollider Sounds
        <input
          name="output_osc" data-binding-target="output_osc" data-binding-label="SuperCollider"
          type="checkbox"
          checked={!!settings.output_osc}
          onChange={(event) => {
            if (event.target.checked && settings.osc_server_off) save("osc_server_off", false, onChange);
            save(event.target.name, event.target.checked, onChange);
          }}
        />
      </label>

      {settings.osc_local && <div class="preset-actions preset-actions--end">
        <button type="button" class="preset-utility-btn" disabled={settings.osc_server_off}
          onClick={() => {
            save("output_osc", false, onChange);
            save("osc_server_off", true, onChange);
          }}>Shut Down SuperSonic</button>
      </div>}

      <label>
        Server
        <select class="sidebar-input" aria-label="scsynth Server"
          value={settings.osc_server_off ? "OFF" : settings.osc_local ? "supersonic" : "bridge"}
          onChange={event => {
            const value = event.currentTarget.value;
            if (value !== "OFF") save("osc_local", value === "supersonic", onChange);
            save("osc_server_off", value === "OFF", onChange);
          }}>
          <option value="OFF">OFF</option>
          <option value="supersonic">SuperSonic 0.99</option>
          <option value="bridge">Local via OSC Bridge</option>
        </select>
      </label>
      {settings.output_osc && !settings.osc_server_off && (
        <>
          <p class="settings-form__intro-copy">
            <em>
              {settings.osc_local
                ? "SynthDefs run directly in the browser; no OSC bridge to a local server required."
                : 'OSC is sent to SuperCollider via a local WebSocket→OSC bridge. Run "yarn osc-bridge" in a locally cloned repo and use the Synths/SuperCollider-OSC folder to initialise the synths and servers.'}
            </em>
          </p>
          {!settings.osc_local && (
            <>
            <label>
              Bridge URL
              <input
                name="osc_bridge_url"
                type="text"
                class="sidebar-input"
                key={settings.osc_bridge_url}
                defaultValue={settings.osc_bridge_url || "ws://localhost:8089"}
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (value) save("osc_bridge_url", value, onChange);
                  else event.target.value = settings.osc_bridge_url || "ws://localhost:8089";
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

          {["Pluck", "Buzz", "Formant", "Saw"].map((label, index) =>
            <MixerFader key={label} session={soundSession} parameter={OSC_LAYER_KEYS[index]}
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
          <ReleaseFader parameter="osc_quick_release" session={soundSession} />

          <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
            <input
              type="checkbox"
              checked={!!settings.osc_quick_release_raster_only}
              onChange={(event) => {
                localStorage.setItem("osc_quick_release_raster_only", String(event.target.checked));
                sessionStorage.setItem(
                  "osc_quick_release_raster_only",
                  String(event.target.checked),
                );
                onOscQuickReleaseRasterOnlyChange?.(event.target.checked);
                onChange("osc_quick_release_raster_only", event.target.checked);
              }}
            />
            <span class="settings-form__checkbox-label">
              Apply release envelope to Rastered Glissando only
            </span>
          </label>

          <ReleaseFader parameter="osc_quick_release_time" session={soundSession} />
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
  onOscQuickReleaseRasterOnlyChange: PropTypes.func,
};

export default SuperColliderSettings;
