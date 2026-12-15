import { applyMidiBindingSetting } from "../../shared/input/midi-setting-bindings.js";
/**
 * Lumatone-specific MIDI Input panel: LED routing/filters and wheel/pedal controls.
 * Persists controller preferences and requests live LED updates through Keys;
 * controller drivers and input runtimes own device messages and soft pickup.
 */

import PropTypes from "prop-types";
import { useState } from "preact/hooks";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import OutputPortPicker from "../output-port-picker.js";
import { LUMATONE_COLOR_FILTER_DARK } from "../../shared/controllers/lumatone-color-filters.js";
import { useTuningFilters } from "../../shared/workspace/use-tuning-filters.js";
import { useActiveDegreeFilter } from "../../shared/workspace/use-active-degree-filter.js";
import { DegreeFilterMenu, SnapshotFilterOptions } from "../../shared/ui/degree-filter-menu.jsx";

const LumatoneSettings = ({
  settings,
  snapshots,
  tuningRuntime,
  rawPorts,
  midiOutputs,
  keysRef,
  hasSysexMidi,
  onChange,
  onEnableLumatoneAutoSync,
  onProbeLumatoneConnection,
  driverReady = true,
  onDegreeFilterChange,
}) => {
  // The filters are edited in the Hexatone tab; this panel chooses the shared
  // active filter and how the Lumatone shows it.
  const library = useTuningFilters({ tuningFilters: settings.degree_filters });
  const active = useActiveDegreeFilter({
    settings, snapshots, tuningRuntime, library, onDegreeFilterChange,
    includeZero: !!settings.lumatone_degree_filter_include_zero,
  });
  const dark = !!settings.lumatone_degree_filter_dark;
  const handleSelectFilter = (value) => {
    if (value === LUMATONE_COLOR_FILTER_DARK) {
      onDegreeFilterChange?.({ lumatone_degree_filter_dark: true });
      return;
    }
    if (dark) onDegreeFilterChange?.({ lumatone_degree_filter_dark: false });
    active.select(value);
  };
  const [probeStatus, setProbeStatus] = useState({ state: "idle", message: "" });


  const handleProbeConnection = async () => {
    const driver = keysRef?.current?.lumatoneLEDs;
    if (!onProbeLumatoneConnection && !driver?.probeConnection) {
      setProbeStatus({ state: "error", message: "SysEx driver is not ready." });
      return;
    }
    setProbeStatus({ state: "running", message: "Waiting for Lumatone…" });
    let result;
    try {
      result = onProbeLumatoneConnection
        ? await onProbeLumatoneConnection()
        : await driver.probeConnection();
    } catch (error) {
      setProbeStatus({
        state: "error",
        message: `Lumatone SysEx test failed: ${error?.message ?? "unknown transport error"}`,
      });
      return;
    }
    if (result.ok) {
      const bytes = result.bytes
        .map((byte) => byte.toString(16).toUpperCase().padStart(2, "0"))
        .join(" ");
      setProbeStatus({ state: "success", message: `Reply in ${result.elapsedMs} ms: ${bytes}` });
      return;
    }
    const timeoutStage =
      result.command === 0x23
        ? "serial-identity"
        : result.command === 0x31
          ? "firmware-revision"
          : "SysEx";
    const message =
      result.reason === "timeout"
        ? `No Lumatone ${timeoutStage} reply within 2000 ms. No further messages were sent.`
        : result.reason === "busy"
          ? "A Lumatone transfer is already active; cancel or wait before testing."
          : result.reason === "device-status"
            ? `Lumatone returned status ${result.status}.`
            : "Lumatone SysEx connection is unavailable.";
    setProbeStatus({ state: "error", message });
  };

  const handleSendBypassLayout = () => {
    keysRef?.current?.sendLumatoneBypassLayout?.();
  };

  return (
    <>
      <OutputPortPicker
        label="LED Output (SysEx)"
        rawPorts={rawPorts}
        outputs={midiOutputs}
        overridePortId={settings.lumatone_out_port ?? null}
        onChange={(id) => {
          onChange("lumatone_out_port", id);
          sessionStorage.setItem("lumatone_out_port", id ?? "");
        }}
      />
      {rawPorts && [
        ["lumatone_led_brightness", "LED Brightness"],
        ["lumatone_led_saturation", "LED Saturation"],
      ].map(([key, label]) => (
        <label key={key}>
          {label}
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget={key} bindingLabel={`Lumatone ${label}`} ariaLabel={label}
              min={0}
              max={200}
              step={1}
              defaultValue={100}
              value={Math.round((settings[key] ?? 1) * 100)}
              disabled={!hasSysexMidi || !driverReady}
              onInputValue={percent => applyMidiBindingSetting(key, percent, onChange)}
            />
            <span class="settings-form__range-value settings-form__range-value--short">
              {Math.round((settings[key] ?? 1) * 100)}%
            </span>
          </span>
        </label>
      ))}
      {rawPorts && (
        <label>
          SysEx Connection Test
          <span class="settings-form__control-row settings-form__control-row--inline lumatone-settings__probe-row">
            <span class="settings-form__feedback settings-form__description-value lumatone-settings__probe-status" role="status" aria-live="polite">
              {probeStatus.message}
            </span>
            <button
              type="button"
              class="preset-action-btn"
              aria-label="Test Lumatone SysEx connection"
              disabled={!hasSysexMidi || !driverReady || probeStatus.state === "running"}
              onClick={handleProbeConnection}
            >
              {probeStatus.state === "running" ? "Testing…" : "Test Connection"}
            </button>
          </span>
        </label>
      )}
      {rawPorts && settings.midi_passthrough && (
        <label>
          2D Bypass Key Layout
          <span class="settings-form__control-row settings-form__control-row--inline">
            <button
              type="button"
              class="preset-action-btn"
              disabled={!hasSysexMidi}
              title="Send a best-effort sequential Lumatone layout matching the current 2D geometry"
              onClick={handleSendBypassLayout}
            >
              Send Layout and Colours
            </button>
          </span>
        </label>
      )}
      {!settings.midi_passthrough && (
        <>
          {rawPorts && (
            <label>
              2D Key Layout (Notes 0-55 on Ch 1-5)
              <span class="settings-form__control-row settings-form__control-row--inline">
                <button
                  type="button"
                  class="preset-action-btn"
                  disabled={!hasSysexMidi}
                  title="Send notes + blank layout to Lumatone via sysex (~10-15 s, one-time setup)"
                  onClick={() => keysRef?.current?.sendLumatoneLayout?.()}
                >
                  Send Blank Layout
                </button>
              </span>
            </label>
          )}
          {rawPorts && (
            <label>
              Automatically Send Layout and Colours
              <span class="settings-form__control-row settings-form__control-row--inline">
                <input
                  name="lumatone_led_sync"
                  type="checkbox"
                  checked={!!settings.lumatone_led_sync}
                  title="Send the full 2D layout and colours when enabled or returning to 2D mode; subsequent updates send colours only. Bypass layouts remain manual."
                  disabled={!hasSysexMidi}
                  onChange={(e) => {
                    onChange("lumatone_led_sync", e.target.checked);
                    localStorage.setItem("lumatone_led_sync", e.target.checked);
                    const keys = keysRef?.current;
                    if (keys) keys.settings.lumatone_led_sync = e.target.checked;
                    if (e.target.checked) onEnableLumatoneAutoSync?.();
                  }}
                />
                <button
                  type="button"
                  class="preset-action-btn"
                  disabled={!hasSysexMidi || !driverReady}
                  title="Send the current 2D MIDI note/channel layout and colours to the Lumatone"
                  onClick={() => keysRef?.current?.sendLumatoneLayoutAndColours?.()}
                >
                  Send Layout and Colours
                </button>
              </span>
            </label>
          )}
          {rawPorts && (
            <>
              <label>
                Scale Degree Filters
                <span class="sidebar-input lumatone-filter-selector">
                  <DegreeFilterMenu
                    active={active}
                    library={library}
                    value={dark ? LUMATONE_COLOR_FILTER_DARK : active.selectedValue}
                    onSelect={handleSelectFilter}
                    ariaLabel="Scale Degree Filters"
                    bindingMenu="lumatone"
                    extraOptions={[{ value: LUMATONE_COLOR_FILTER_DARK, label: "All Keys Dark" }]}
                  />
                </span>
              </label>
              <p class="settings-form__helper-text degree-filter-hint">
                <em>Edit Filters in the Hexatone tab Scale Settings.</em>
              </p>
              <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
                <input
                  type="checkbox"
                  checked={settings.lumatone_apply_degree_filter !== false}
                  onChange={(e) => onDegreeFilterChange?.({ lumatone_apply_degree_filter: e.target.checked })}
                />
                <span>Apply Filter to Lumatone Key Colours</span>
              </label>
              <SnapshotFilterOptions settings={settings} active={active} sendLabel="Send with Snapshot">
                <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
                  <input
                    type="checkbox"
                    checked={!!settings.lumatone_degree_filter_include_zero}
                    onChange={(e) => onDegreeFilterChange?.({ lumatone_degree_filter_include_zero: e.target.checked })}
                  />
                  <span>Include Degree 0</span>
                </label>
              </SnapshotFilterOptions>
            </>
          )}
        </>
      )}
    </>
  );
};

LumatoneSettings.propTypes = {
  settings: PropTypes.object.isRequired,
  snapshots: PropTypes.arrayOf(PropTypes.object),
  tuningRuntime: PropTypes.shape({
    scale: PropTypes.arrayOf(PropTypes.number),
    equivInterval: PropTypes.number,
    referenceDegree: PropTypes.number,
    fundamental: PropTypes.number,
  }),
  rawPorts: PropTypes.object,
  midiOutputs: PropTypes.object,
  keysRef: PropTypes.object,
  hasSysexMidi: PropTypes.bool.isRequired,
  onChange: PropTypes.func.isRequired,
  onEnableLumatoneAutoSync: PropTypes.func,
  onProbeLumatoneConnection: PropTypes.func,
  driverReady: PropTypes.bool,
  onDegreeFilterChange: PropTypes.func,
};

export default LumatoneSettings;
