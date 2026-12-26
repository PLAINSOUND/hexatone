// This module owns the always-visible, controller-agnostic top section of the
// MIDI Input settings panel: selected input port, mapping target, and controller
// geometry override. It does not render controller-
// specific controls or scale-mode behavior beyond the input-mode selector.

import PropTypes from "prop-types";
import { INCOMING_TUNING_TARGET } from "../shared/input/input-mode.js";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";
import { CHORD_RADIUS_HARMONIC, CHORD_RADIUS_PRIME, MAX_CHORD_DRIFT } from "../sequencer_tab/chord-snap.js";
import {
  INCOMING_DEFAULT_ADAPT, INCOMING_DEFAULT_DRIFT, INCOMING_DEFAULT_RADIUS, INCOMING_DEFAULT_WINDOW_MS,
  MAX_INCOMING_CHORD_WINDOW_MS,
} from "../shared/keyboard/incoming-snap-drift.js";
const GeneralInputSettings = ({
  hasBasicMidi,
  midi,
  settings,
  exquisPendingSettings,
  controller,
  controllerOverrideId,
  detectedController,
  controllerInfo,
  manualControllerOptions,
  linnstrumentUserFirmwareEligible,
  deactivateLinnstrumentUserFirmwareNow,
  resolveControllerSelection,
  isLinnstrumentUserFirmwareEligible,
  scaleMode,
  mpeInputEnabled = false,
  saveControllerPref,
  onChange,
  controlPort = null,
}) => {
  const mappingTarget =
    exquisPendingSettings?.midiin_mapping_target ?? settings.midiin_mapping_target ?? "hex_layout";
  // Chord Window and Adapts act only while Chord Drift is above 0.
  const driftOn = (settings.midiin_incoming_drift ?? INCOMING_DEFAULT_DRIFT) > 0;
  return (
  <>
    <label>
      Input Port
      <select
        value={settings.midiin_device}
        name="midiin_device"
        class="sidebar-input"
        disabled={!hasBasicMidi}
        onChange={(e) => {
          if (linnstrumentUserFirmwareEligible && e.target.value !== settings.midiin_device) {
            deactivateLinnstrumentUserFirmwareNow();
          }
          onChange(e.target.name, e.target.value);
          sessionStorage.setItem(e.target.name, e.target.value);
        }}
      >
        <option value="OFF">OFF</option>
        {midi &&
          Array.from(midi.inputs.values()).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
    </label>

    <label title="The controller's key layout; Auto Detect recognises supported controllers.">
      Controller Geometry
      <select
        class="sidebar-input"
        value={controllerOverrideId}
        disabled={!hasBasicMidi}
        onChange={(e) => {
          const nextCtrl = resolveControllerSelection(e.target.value, detectedController);
          const nextLinnstrumentUserFirmwareEligible = isLinnstrumentUserFirmwareEligible({
            controllerId: nextCtrl?.id ?? null,
            scaleMode,
            midiPassthrough: !!settings.midi_passthrough,
            midiinDevice: settings.midiin_device,
          });
          if (linnstrumentUserFirmwareEligible && !nextLinnstrumentUserFirmwareEligible) {
            deactivateLinnstrumentUserFirmwareNow();
          }
          onChange("midiin_controller_override", e.target.value);
          sessionStorage.setItem("midiin_controller_override", e.target.value);
        }}
      >
        <option value="auto">Auto Detect</option>
        {manualControllerOptions.map((option) => (
          <option key={option.id} value={option.id}>{option.label}</option>
        ))}
      </select>
    </label>

    {controllerInfo && (
      <label class="settings-form__feedback">
        {controllerInfo.name}
        <span class="sidebar-input settings-form__description-value">
          {controllerInfo.description}
        </span>
      </label>
    )}
    {controlPort}

    <label title="Hex Layout: keys follow their positions. Nearest Scale Degree: pitches snap to the scale. Incoming Tuning: notes keep their own pitch.">
      Input Mode
      <select
        class="sidebar-input"
        value={mappingTarget}
        disabled={!hasBasicMidi}
        onChange={(e) => {
          const value = e.target.value;
          if (linnstrumentUserFirmwareEligible && e.target.value !== "hex_layout") {
            deactivateLinnstrumentUserFirmwareNow();
          }
          onChange("midiin_mapping_target", value);
          if (controller) {
            saveControllerPref(controller, "midiin_mapping_target", value, settings, {
              midiin_mapping_target: value,
            });
          }
        }}
      >
        <option value="hex_layout">MIDI to Hex Layout</option>
        <option value="scale">MIDI to Nearest Scale Degree</option>
        <option value={INCOMING_TUNING_TARGET}>MIDI with Incoming Tuning</option>
      </select>
    </label>
    {mappingTarget === INCOMING_TUNING_TARGET && (
      <label class="settings-form__feedback">
        Incoming Tuning
        <span class="sidebar-input settings-form__description-value">
          {mpeInputEnabled
            ? `MPE note and pitch bend (±${settings.midiin_scale_bend_range ?? (controller?.id === "hakenaudio" ? 96 : 48)} semitones)`
            : "MTS; notes without SysEx tuning play in 12edo"}
        </span>
      </label>
    )}
    {mappingTarget === INCOMING_TUNING_TARGET && (
      <label title="Plays each note on the nearest key of the current tuning, which lights up.">
        Snap to Current Hexatone Tuning
        <input type="checkbox" data-binding-target="midiin_incoming_snap"
          data-binding-label="Snap Incoming MIDI to Current Hexatone Tuning"
          checked={!!settings.midiin_incoming_snap} disabled={!hasBasicMidi}
          onChange={(e) => onChange("midiin_incoming_snap", e.target.checked)} />
      </label>
    )}
    {mappingTarget === INCOMING_TUNING_TARGET && !!settings.midiin_incoming_snap && (
      <>
        <label title="Allow a shared chord shift around nearest-note Snap, choosing the chord with the lowest radius; 0 snaps each note to its nearest key.">
          Chord Drift
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget="midiin_incoming_drift" ariaLabel="Incoming MIDI Chord Drift"
              defaultValue={INCOMING_DEFAULT_DRIFT} min={0} max={MAX_CHORD_DRIFT} step={0.1} fineDrag
              value={settings.midiin_incoming_drift ?? INCOMING_DEFAULT_DRIFT}
              onInputValue={(value) => onChange("midiin_incoming_drift", Number(value))}
              onCommitValue={(value) => onChange("midiin_incoming_drift", Number(value))} />
            <span class="settings-form__range-value settings-form__range-value--short">
              {Number(settings.midiin_incoming_drift ?? INCOMING_DEFAULT_DRIFT).toFixed(1)}¢
            </span>
          </span>
        </label>
        <label title="Notes played within this time are placed together as a chord; adds that much latency. 0 plays at once; off at 0¢ drift.">
          Chord Window
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget="midiin_incoming_window" ariaLabel="Incoming MIDI Chord Window"
              defaultValue={INCOMING_DEFAULT_WINDOW_MS} min={0} max={MAX_INCOMING_CHORD_WINDOW_MS} step={1} disabled={!driftOn}
              value={settings.midiin_incoming_window ?? INCOMING_DEFAULT_WINDOW_MS}
              onInputValue={(value) => onChange("midiin_incoming_window", Number(value))}
              onCommitValue={(value) => onChange("midiin_incoming_window", Number(value))} />
            <span class="settings-form__range-value settings-form__range-value--short">
              {settings.midiin_incoming_window ?? INCOMING_DEFAULT_WINDOW_MS} ms
            </span>
          </span>
        </label>
        <label title="Harmonic Radius: mean log2 of the chord's partials. Prime Radius: each partial also weighed by its largest prime. Off at 0¢ drift.">
          Radius
          <select class="sidebar-input" disabled={!driftOn} value={settings.midiin_incoming_radius ?? INCOMING_DEFAULT_RADIUS}
            onChange={(e) => onChange("midiin_incoming_radius", e.target.value)}>
            <option value={CHORD_RADIUS_HARMONIC}>Harmonic Radius</option>
            <option value={CHORD_RADIUS_PRIME}>Prime Radius</option>
          </select>
        </label>
        <label title="New notes fit the sounding chord, or held notes move with each new note. Off at 0¢ drift.">
          Adaptive Tuning
          <select class="sidebar-input" disabled={!driftOn} value={settings.midiin_incoming_adapt ?? INCOMING_DEFAULT_ADAPT}
            onChange={(e) => onChange("midiin_incoming_adapt", e.target.value)}>
            <option value="new">New Notes Adapt</option>
            <option value="all">All Notes Adapt</option>
          </select>
        </label>
      </>
    )}
  </>
  );
};

GeneralInputSettings.propTypes = {
  controlPort: PropTypes.node,
  exquisPendingSettings: PropTypes.object,
  hasBasicMidi: PropTypes.bool.isRequired,
  midi: PropTypes.object,
  settings: PropTypes.object.isRequired,
  controller: PropTypes.object,
  controllerOverrideId: PropTypes.string.isRequired,
  detectedController: PropTypes.object,
  controllerInfo: PropTypes.shape({
    name: PropTypes.string,
    description: PropTypes.string,
  }),
  manualControllerOptions: PropTypes.array.isRequired,
  mpeInputEnabled: PropTypes.bool,
  linnstrumentUserFirmwareEligible: PropTypes.bool.isRequired,
  deactivateLinnstrumentUserFirmwareNow: PropTypes.func.isRequired,
  resolveControllerSelection: PropTypes.func.isRequired,
  isLinnstrumentUserFirmwareEligible: PropTypes.func.isRequired,
  scaleMode: PropTypes.bool.isRequired,
  saveControllerPref: PropTypes.func.isRequired,
  onChange: PropTypes.func.isRequired,
};

export default GeneralInputSettings;
