// This module owns the always-visible, controller-agnostic top section of the
// MIDI Input settings panel: selected input port, mapping target, and controller
// geometry override. It does not render controller-
// specific controls or scale-mode behavior beyond the input-mode selector.

import PropTypes from "prop-types";
import { useEffect, useMemo, useState } from "preact/hooks";
import { INCOMING_TUNING_TARGET } from "../shared/input/input-mode.js";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";
import { CHORD_RADIUS_HARMONIC, CHORD_RADIUS_PRIME } from "../shared/tuning/adaptive/radius.js";
import { CHORD_PROTECT_OFF, CHORD_PROTECT_QUARTER, CHORD_PROTECT_THIRD } from "../shared/tuning/adaptive/protect.js";
import { MAX_CHORD_DRIFT, MAX_CHORD_STABILITY } from "../shared/tuning/adaptive/chord-search.js";
import { DEVIATION_TOOLTIP, PROTECT_TOOLTIP } from "../sequencer_tab/chord-snap-controls.jsx";

const STABILITY_TOOLTIP = "All Notes Adapt: how far a sounding note may move from the pitch it got when played: (100% − Stability) of 66¢. A hard limit, ahead of Chord Drift and Protect Simple Ratios. 100% keeps every note; 0 places every note afresh.";
import {
  INCOMING_ADAPT_ALL, INCOMING_DEFAULT_ADAPT, INCOMING_DEFAULT_DEVIATION, INCOMING_DEFAULT_DRIFT, INCOMING_DEFAULT_MOD_COST, INCOMING_DEFAULT_MOD_DEPTH, INCOMING_DEFAULT_MOD_STEPS, INCOMING_DEFAULT_PROTECT, INCOMING_DEFAULT_RADIUS,
  INCOMING_DEFAULT_WINDOW_MS, INCOMING_FRAME_EVENT, MAX_INCOMING_CHORD_WINDOW_MS, MAX_INCOMING_MOD_COST,
  INCOMING_ADAPT_AUTO, INCOMING_DEFAULT_FIRST_PULL, INCOMING_DEFAULT_FRAME_ORDER, INCOMING_DEFAULT_HOMEWARD, INCOMING_DEFAULT_SUBSTITUTE, MAX_INCOMING_HOMEWARD,
  MAX_INCOMING_SUBSTITUTE, incomingSnapFrameNow,
} from "../shared/keyboard/incoming-snap-drift.js";
import { homewardOf } from "../shared/keyboard/incoming-snap-settings.js";
import {
  FRAME_ORDERS, FRAME_ORDER_HARMONIC, FRAME_ORDER_HARMONIC_ODD, FRAME_ORDER_PRIME, FRAME_ORDER_PRIME_ODD, MAX_MODULATION_DEPTH,
  framesAtDepth, snapFrames,
} from "../shared/tuning/adaptive/frames.js";

const FRAME_ORDER_TOOLTIP = "Testing. How frames are ranked, simplest first, for Modulation Depth and Cost: by the Harmonic or Prime Radius of the transposition, with or without the factors of 2. Equal radii go first to a frame that keeps 1/1.";
const MOD_DEPTH_TOOLTIP = "Testing. How many transposition frames the chord may use, simplest first; 0 stays at home.";
const MOD_STEPS_TOOLTIP = "Testing. 1: frames one transposition from home. 2: also two transpositions combined.";
const MOD_COST_TOOLTIP = "Testing. How much a frame's distance from home weighs against chord radius. 0 modulates freely.";
const FIRST_PULL_TOOLTIP = "Testing. A note played alone, nothing else sounding, takes the pitch simplest against 1/1 within this many cents of it (up to Chord Drift), at home or in a frame Modulation Depth allows. A note within 0.25¢ of a home key keeps it. 0 turns it off.";
const SUBSTITUTE_TOOLTIP = "Testing. Replace complex HEJI spellings with the nearest simpler pitch within this many cents (up to 10¢ and Chord Drift), respecting Modulation Depth and all tuning constraints. Aim for at most 3 accidentals, including at most 1 for primes 17 and up. Where a pumping progression gets stuck, new notes may also pivot to a frame whose keys lie this near the held notes, so a pumping progression goes on (8.5¢ covers 225/224 and the kleisma). 0 turns it off.";
const HOMEWARD_TOOLTIP = "Testing. Auto Adapt: how far sounding notes may retune in place to bring the chord home or into a simpler frame. Needs Modulation Cost above 0: at 0, frames are free and nothing pulls home. 0 turns it off.";

/** The frame live Snap is in, as the keyboard announces it. */
function useIncomingFrame() {
  // Opened after a frame change: start from the frame live Snap is in now.
  const [frame, setFrame] = useState(incomingSnapFrameNow);
  useEffect(() => {
    const listener = event => setFrame(event.detail ?? null);
    globalThis.addEventListener?.(INCOMING_FRAME_EVENT, listener);
    return () => globalThis.removeEventListener?.(INCOMING_FRAME_EVENT, listener);
  }, []);
  return frame;
}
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
  tuningRuntime = null,
}) => {
  const mappingTarget =
    exquisPendingSettings?.midiin_mapping_target ?? settings.midiin_mapping_target ?? "hex_layout";
  // Chord Window and Adapts act only while Chord Drift is above 0.
  const drift = Number(settings.midiin_incoming_drift ?? INCOMING_DEFAULT_DRIFT);
  const driftOn = drift > 0;
  // Stability moves sounding notes, so only All Notes Adapt shows it (unset: Auto Adapt, the default).
  const adaptsAll = (settings.midiin_incoming_adapt ?? INCOMING_DEFAULT_ADAPT) === INCOMING_ADAPT_ALL;
  const modSteps = Number(settings.midiin_incoming_mod_steps ?? INCOMING_DEFAULT_MOD_STEPS) === 2 ? 2 : 1;
  const frameOrder = FRAME_ORDERS.includes(settings.midiin_incoming_frame_order)
    ? settings.midiin_incoming_frame_order : INCOMING_DEFAULT_FRAME_ORDER;
  // Frames are built only while Snap is on (large scales take a moment).
  const snapOn = !!settings.midiin_incoming_snap;
  const frames = useMemo(() => snapOn ? snapFrames(tuningRuntime, frameOrder, modSteps) : null,
    [snapOn, tuningRuntime, frameOrder, modSteps]);
  const modDepth = settings.midiin_incoming_mod_depth ?? INCOMING_DEFAULT_MOD_DEPTH;
  const modCost = settings.midiin_incoming_mod_cost ?? INCOMING_DEFAULT_MOD_COST;
  const modOn = driftOn && !!frames;
  const adaptsAuto = (settings.midiin_incoming_adapt ?? INCOMING_DEFAULT_ADAPT) === INCOMING_ADAPT_AUTO;
  // As the search reads it: a value stored under the older, wider limit shows as what it does.
  const homeward = homewardOf({ incomingSnapHomeward: settings.midiin_incoming_homeward });
  // Its window never exceeds Chord Drift: the fader ends there.
  const firstPull = Math.min(Number(settings.midiin_incoming_first_pull ?? INCOMING_DEFAULT_FIRST_PULL), drift);
  const substituteMax = Math.min(MAX_INCOMING_SUBSTITUTE, drift);
  const substitute = Math.min(Number(settings.midiin_incoming_substitute ?? INCOMING_DEFAULT_SUBSTITUTE), substituteMax);
  const liveFrame = useIncomingFrame();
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
            : "MTS; notes without SysEx tuning play in 12edo. For MPE and its bend range, set Controller Geometry to Generic MPE."}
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
        {/* The method first (which notes may move, how chords are measured,
            which ratios are protected), then the amounts: grouping, the
            limits on where notes go, Stability, then the frames. A control
            only one Adapt mode uses shows only in that mode. */}
        <label title="New Notes: only new notes adapt. Auto: also retunes sounding notes, up to a comma, to fix a false fifth or octave. All Notes: every note is placed again.">
          Adaptive Tuning
          <select class="sidebar-input" disabled={!driftOn} value={settings.midiin_incoming_adapt ?? INCOMING_DEFAULT_ADAPT}
            onChange={(e) => onChange("midiin_incoming_adapt", e.target.value)}>
            <option value="new">New Notes Adapt</option>
            <option value="auto">Auto Adapt</option>
            <option value="all">All Notes Adapt</option>
          </select>
        </label>
        <label title="Harmonic: mean log2 of the chord's partials. Prime: each partial also weighted by its largest prime.">
          Radius
          <select class="sidebar-input" disabled={!driftOn} value={settings.midiin_incoming_radius ?? INCOMING_DEFAULT_RADIUS}
            onChange={(e) => onChange("midiin_incoming_radius", e.target.value)}>
            <option value={CHORD_RADIUS_HARMONIC}>Harmonic Radius</option>
            <option value={CHORD_RADIUS_PRIME}>Prime Radius</option>
          </select>
        </label>
        <label title={PROTECT_TOOLTIP}>
          Protect Simple Ratios
          <select class="sidebar-input" disabled={!driftOn} value={settings.midiin_incoming_protect ?? INCOMING_DEFAULT_PROTECT}
            onChange={(e) => onChange("midiin_incoming_protect", e.target.value)}>
            <option value={CHORD_PROTECT_OFF}>Off</option>
            <option value={CHORD_PROTECT_QUARTER}>1/4-comma</option>
            <option value={CHORD_PROTECT_THIRD}>1/3-comma</option>
          </select>
        </label>
        <label title="Notes played within this time form one chord, adding that much latency. 0 plays each note at once.">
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
        <label title="How far the chord may shift on average from what is played, to find the lowest radius. 0: nearest keys.">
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
        <label title={DEVIATION_TOOLTIP}>
          Interval Deviation
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget="midiin_incoming_deviation" ariaLabel="Incoming MIDI Interval Deviation"
              defaultValue={INCOMING_DEFAULT_DEVIATION} min={0} max={MAX_CHORD_DRIFT} step={0.1} fineDrag disabled={!driftOn}
              value={settings.midiin_incoming_deviation ?? INCOMING_DEFAULT_DEVIATION}
              onInputValue={(value) => onChange("midiin_incoming_deviation", Number(value))}
              onCommitValue={(value) => onChange("midiin_incoming_deviation", Number(value))} />
            <span class="settings-form__range-value settings-form__range-value--short">
              {Number(settings.midiin_incoming_deviation ?? INCOMING_DEFAULT_DEVIATION).toFixed(1)}¢
            </span>
          </span>
        </label>
        <label title={FIRST_PULL_TOOLTIP}>
          First Note Pull
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget="midiin_incoming_first_pull" ariaLabel="Incoming MIDI First Note Pull"
              defaultValue={INCOMING_DEFAULT_FIRST_PULL} min={0} max={drift} step={0.1} fineDrag disabled={!driftOn}
              value={firstPull}
              onInputValue={(value) => onChange("midiin_incoming_first_pull", Number(value))}
              onCommitValue={(value) => onChange("midiin_incoming_first_pull", Number(value))} />
            <span class="settings-form__range-value settings-form__range-value--short">
              {firstPull.toFixed(1)}¢
            </span>
          </span>
        </label>
        {adaptsAll && (
          <label title={STABILITY_TOOLTIP}>
            Stability
            <span class="sidebar-input settings-form__range-row">
              <CustomRangeSlider
                bindingTarget="midiin_incoming_stability" ariaLabel="Incoming MIDI Stability"
                defaultValue={0} min={0} max={MAX_CHORD_STABILITY * 100} step={1} disabled={!driftOn}
                value={settings.midiin_incoming_stability ?? 0}
                onInputValue={(value) => onChange("midiin_incoming_stability", Number(value))}
                onCommitValue={(value) => onChange("midiin_incoming_stability", Number(value))} />
              <span class="settings-form__range-value settings-form__range-value--short">
                {settings.midiin_incoming_stability ?? 0}%
              </span>
            </span>
          </label>
        )}
        <label title={FRAME_ORDER_TOOLTIP}>
          Frame Ordering
          <select class="sidebar-input" disabled={!modOn} value={frameOrder}
            onChange={(e) => onChange("midiin_incoming_frame_order", e.target.value)}>
            <option value={FRAME_ORDER_HARMONIC}>Harmonic Radius</option>
            <option value={FRAME_ORDER_PRIME}>Prime Radius</option>
            <option value={FRAME_ORDER_HARMONIC_ODD}>Harmonic Radius, no 2s</option>
            <option value={FRAME_ORDER_PRIME_ODD}>Prime Radius, no 2s</option>
          </select>
        </label>
        <label title={MOD_DEPTH_TOOLTIP}>
          Modulation Depth
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget="midiin_incoming_mod_depth" ariaLabel="Incoming MIDI Modulation Depth"
              defaultValue={INCOMING_DEFAULT_MOD_DEPTH} min={0} max={MAX_MODULATION_DEPTH} step={1} disabled={!modOn}
              value={modDepth}
              onInputValue={(value) => onChange("midiin_incoming_mod_depth", Number(value))}
              onCommitValue={(value) => onChange("midiin_incoming_mod_depth", Number(value))} />
            <span class="settings-form__range-value settings-form__range-value--short">
              {frames ? framesAtDepth(frames, modDepth) : 0}
            </span>
          </span>
        </label>
        <label title={MOD_STEPS_TOOLTIP}>
          Modulation Steps
          <select class="sidebar-input" disabled={!modOn} value={modSteps}
            onChange={(e) => onChange("midiin_incoming_mod_steps", Number(e.target.value))}>
            <option value={1}>1</option>
            <option value={2}>2</option>
          </select>
        </label>
        <label title={MOD_COST_TOOLTIP}>
          Modulation Cost
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget="midiin_incoming_mod_cost" ariaLabel="Incoming MIDI Modulation Cost"
              defaultValue={INCOMING_DEFAULT_MOD_COST} min={0} max={MAX_INCOMING_MOD_COST} step={0.05} fineDrag
              disabled={!modOn || !(modDepth > 0)}
              value={modCost}
              onInputValue={(value) => onChange("midiin_incoming_mod_cost", Number(value))}
              onCommitValue={(value) => onChange("midiin_incoming_mod_cost", Number(value))} />
            <span class="settings-form__range-value settings-form__range-value--short">
              {Number(modCost).toFixed(2)}
            </span>
          </span>
        </label>
        {adaptsAuto && (
          <label title={HOMEWARD_TOOLTIP}>
            Pull Home
            <span class="sidebar-input settings-form__range-row">
              <CustomRangeSlider
                bindingTarget="midiin_incoming_homeward" ariaLabel="Incoming MIDI Pull Home"
                defaultValue={INCOMING_DEFAULT_HOMEWARD} min={0} max={Number(MAX_INCOMING_HOMEWARD.toFixed(1))} step={0.1} fineDrag
                disabled={!modOn || !(modDepth > 0) || !(modCost > 0)}
                value={homeward}
                onInputValue={(value) => onChange("midiin_incoming_homeward", Number(value))}
                onCommitValue={(value) => onChange("midiin_incoming_homeward", Number(value))} />
              <span class="settings-form__range-value settings-form__range-value--short">
                {Number(homeward).toFixed(1)}¢
              </span>
            </span>
          </label>
        )}
        <label title={SUBSTITUTE_TOOLTIP}>
          Enharmonic Substitution
          <span class="sidebar-input settings-form__range-row">
            <CustomRangeSlider
              bindingTarget="midiin_incoming_substitute" ariaLabel="Incoming MIDI Enharmonic Substitution"
              defaultValue={INCOMING_DEFAULT_SUBSTITUTE} min={0} max={substituteMax} step={0.1} fineDrag
              disabled={!modOn || !(modDepth > 0)}
              value={substitute}
              onInputValue={(value) => onChange("midiin_incoming_substitute", Number(value))}
              onCommitValue={(value) => onChange("midiin_incoming_substitute", Number(value))} />
            <span class="settings-form__range-value settings-form__range-value--short">
              {substitute.toFixed(1)}¢
            </span>
          </span>
        </label>
        <label class="settings-form__feedback">
          Frames
          <span class="sidebar-input settings-form__description-value" data-testid="incoming-mod-frames">
            {frames
              ? `${framesAtDepth(frames, modDepth)} of ${frames.frames.length}` +
                (liveFrame && modDepth > 0
                  ? liveFrame.index ? ` · now ${liveFrame.ratioText} (${liveFrame.cents >= 0 ? "+" : ""}${liveFrame.cents.toFixed(1)}¢)` : " · now home"
                  : "")
              : "Needs exact ratios on every degree and a 2/1 equave"}
          </span>
        </label>
      </>
    )}
  </>
  );
};

GeneralInputSettings.propTypes = {
  controlPort: PropTypes.node,
  tuningRuntime: PropTypes.object,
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
