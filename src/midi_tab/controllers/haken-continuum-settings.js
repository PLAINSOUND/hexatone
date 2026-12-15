// This module owns the Haken Continuum-specific MIDI Input controls that only
// make sense for MPE input modes. It renders the Continuum X Glide mode
// selector unconditionally when the Haken is active, and keeps the shared
// performance controls visible across both live X-glide modes so the player
// can flip between them without losing access to the paired settings.

import PropTypes from "prop-types";
import { useCallback } from "preact/hooks";
import OutputPortPicker from "../output-port-picker.js";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import { useTuningFilters } from "../../shared/workspace/use-tuning-filters.js";
import { useActiveDegreeFilter } from "../../shared/workspace/use-active-degree-filter.js";
import { DegreeFilterMenu, SnapshotFilterOptions } from "../../shared/ui/degree-filter-menu.jsx";

const HakenContinuumSettings = ({
  ctrl,
  settings,
  snapshots,
  tuningRuntime,
  rawPorts,
  midiOutputs,
  onChange,
  saveControllerPref,
  hakenPedalLearnActive,
  onDegreeFilterChange,
}) => {
  // The filters are edited in the Hexatone tab; this panel chooses the shared
  // active filter and how the raster uses it.
  const library = useTuningFilters({ tuningFilters: settings.degree_filters });
  const active = useActiveDegreeFilter({
    settings, snapshots, tuningRuntime, library, onDegreeFilterChange,
    includeZero: !!settings.hakenaudio_raster_filter_include_zero,
  });
  const xGlideMode = settings.hakenaudio_x_glide_mode ?? "pitch_bending";
  const xGlideShaping = Math.max(
    0,
    Math.min(100, Number(settings.hakenaudio_x_glide_shaping ?? 100) || 0),
  );
  const pressureVelocity = Math.max(
    0,
    Math.min(127, Number(settings.hakenaudio_pressure_velocity ?? 64) || 0),
  );
  const noteOffDelay = Math.max(
    0,
    Math.min(200, Number(settings.hakenaudio_note_off_delay ?? 45) || 0),
  );
  const rasterThrottleMs = Math.max(
    0,
    Math.min(100, Number(settings.hakenaudio_raster_throttle_ms ?? 35) || 0),
  );
  const rasterStability = Math.max(
    0,
    Math.min(100, Number(settings.hakenaudio_raster_stability ?? 50) || 0),
  );
  const attackSuppression = Math.max(
    0,
    Math.min(200, Number(settings.hakenaudio_raster_attack_suppression_ms ?? 80) || 0),
  );
  const glideFlipCc = Number.isFinite(settings.hakenaudio_glide_flip_cc)
    ? Math.trunc(settings.hakenaudio_glide_flip_cc)
    : 67;
  const updateHakenPref = useCallback(
    (key, value, extra = null) => {
      onChange(key, value);
      saveControllerPref(ctrl, key, value, settings, extra ?? { [key]: value });
    },
    [ctrl, onChange, saveControllerPref, settings],
  );
  return (
    <>
      <OutputPortPicker
        label="Continuum Control Port"
        rawPorts={rawPorts}
        outputs={midiOutputs}
        overridePortId={settings.hakenaudio_out_port ?? null}
        onChange={(id) => {
          onChange("hakenaudio_out_port", id);
          sessionStorage.setItem("hakenaudio_out_port", id ?? "");
        }}
      />

      <label title="Reverse incoming MPE+ Y/timbre values only. This applies to 7-bit and 14-bit CC74 and does not change X glide or pitch bend.">
        Reverse Y Response
        <input type="checkbox" checked={!!settings.hakenaudio_reverse_y}
          onChange={event => updateHakenPref("hakenaudio_reverse_y", event.currentTarget.checked,
            { hakenaudio_reverse_y: event.currentTarget.checked })} />
      </label>

      <label title="Controls how Continuum X-axis finger movement is translated. Rastered Attack + Pitch Bend snaps the attack and then applies continuous bend that follows the Hexatone scale. Rastered Notes turns the glide into a cascade of discrete note retriggering: each time the bend crosses a new note boundary a note-off and a fresh note-on are emitted.">
        Continuum X Glide
        <select
          class="sidebar-input"
          value={xGlideMode}
          onChange={(e) => {
            const v = e.target.value;
            updateHakenPref("hakenaudio_x_glide_mode", v, {
              hakenaudio_x_glide_mode: v,
            });
          }}
        >
          <option value="pitch_bending">Rastered Attack + Pitch Bend</option>
          <option value="raster_to_notes">Rastered Notes</option>
        </select>
      </label>

      <label title="Learns a foot pedal or other CC to momentarily flip between Rastered Attack + Pitch Bend and Rastered Notes, matching the current space-bar behavior. CC value 64 or above engages the flip; lower values release it.">
        Raster/Bend Pedal
        <span class="sidebar-input settings-form__inline-fields settings-form__inline-fields--spread">
          <span class="settings-form__tabular-value settings-form__tabular-value--muted">
            {`CC ${glideFlipCc}`}
          </span>
          <span class="settings-form__action-group">
            <button
              type="button"
              class="learn-btn"
              onClick={() => onChange("midiLearnHakenPedal", !hakenPedalLearnActive)}
            >
              {hakenPedalLearnActive ? "● Listening…" : "Learn"}
            </button>
            <button
              type="button"
              class="learn-btn"
              onClick={() => {
                updateHakenPref("hakenaudio_glide_flip_cc", 67, {
                  hakenaudio_glide_flip_cc: 67,
                });
              }}
            >
              Reset
            </button>
          </span>
        </span>
      </label>

      <label title="Restricts Rastered Notes attacks and subsequent X-driven retriggers to the selected scale degrees. It can optionally restrict attacks in Rastered Attack + Pitch Bend mode as well.">
        Continuum Raster Filters
        <span class="sidebar-input lumatone-filter-selector">
          <DegreeFilterMenu
            active={active}
            library={library}
            onSelect={active.select}
            ariaLabel="Continuum Raster Filters"
            bindingMenu="hakenaudio"
          />
        </span>
      </label>
      <p class="settings-form__helper-text degree-filter-hint">
        <em>Edit Filters in the Hexatone tab Scale Settings.</em>
      </p>
      <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
        <input
          type="checkbox"
          checked={settings.hakenaudio_apply_raster_filter !== false}
          onChange={(e) => {
            updateHakenPref("hakenaudio_apply_raster_filter", e.target.checked, {
              hakenaudio_apply_raster_filter: e.target.checked,
            });
          }}
        />
        <span class="settings-form__checkbox-label">Apply Filter to Raster</span>
      </label>
      <SnapshotFilterOptions settings={settings} active={active}>
        <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
          <input
            type="checkbox"
            checked={!!settings.hakenaudio_raster_filter_include_zero}
            onChange={(e) => {
              updateHakenPref("hakenaudio_raster_filter_include_zero", e.target.checked, {
                hakenaudio_raster_filter_include_zero: e.target.checked,
              });
            }}
          />
          <span>Include Degree 0</span>
        </label>
      </SnapshotFilterOptions>
      <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
        <input
          type="checkbox"
          checked={!!settings.hakenaudio_apply_raster_in_pitch_bending}
          onChange={(e) => {
            updateHakenPref("hakenaudio_apply_raster_in_pitch_bending", e.target.checked, {
              hakenaudio_apply_raster_in_pitch_bending: e.target.checked,
            });
          }}
        />
        <span class="settings-form__checkbox-label">Apply Raster in Pitch Bending Mode</span>
      </label>
      <label
        class="settings-form__checkbox-row settings-form__checkbox-row--tight"
        title="Uses the selected Raster Filter degrees as the stability centres for X Glide Shaping. This does not change attack rounding."
      >
        <input
          type="checkbox"
          checked={!!settings.hakenaudio_shape_x_glide_to_raster}
          onChange={(e) => {
            updateHakenPref("hakenaudio_shape_x_glide_to_raster", e.target.checked, {
              hakenaudio_shape_x_glide_to_raster: e.target.checked,
            });
          }}
        />
        <span class="settings-form__checkbox-label">Shape X Glide to Raster</span>
      </label>

      <label title="Shapes Continuum X bending around the current note. 0 is linear. Higher values create stronger pockets of stability around note centres and faster movement between them.">
        X Glide Shaping
        <span class="sidebar-input settings-form__range-row">
          <CustomRangeSlider
            ariaLabel="X Glide Shaping" defaultValue={100}
            min={0}
            max={100}
            step={1}
            value={xGlideShaping}
            onInputValue={(nextValue) => {
              const parsed = parseInt(nextValue, 10);
              const v = Math.max(0, Math.min(100, Number.isNaN(parsed) ? 0 : parsed));
              updateHakenPref("hakenaudio_x_glide_shaping", v, {
                hakenaudio_x_glide_shaping: v,
              });
            }}
          />
          <span class="settings-form__range-value">{xGlideShaping}</span>
        </span>
      </label>

      <label title="Varies Continuum Rastered Notes retrigger velocity around the original attack using current Z pressure. 0 keeps the original attack for each retrigger. 127 applies the full pressure-based deviation range to both note-on and auto-generated note-off velocities.">
        Pressure → Velocity
        <span class="sidebar-input settings-form__range-row">
          <CustomRangeSlider
            ariaLabel="Pressure to Velocity" defaultValue={64}
            min={0}
            max={127}
            step={1}
            value={pressureVelocity}
            onInputValue={(nextValue) => {
              const parsed = parseInt(nextValue, 10);
              const v = Math.max(0, Math.min(127, Number.isNaN(parsed) ? 0 : parsed));
              updateHakenPref("hakenaudio_pressure_velocity", v, {
                hakenaudio_pressure_velocity: v,
              });
            }}
          />
          <span class="settings-form__range-value">{pressureVelocity}</span>
        </span>
      </label>

      <label title="Hold each new rastered attack on its tuned degree before allowing the next raster crossing. Pressure and timbre remain continuous. Set to 0 ms to disable.">
        Raster Attack Suppression
        <span class="sidebar-input settings-form__range-row">
          <CustomRangeSlider
            ariaLabel="Raster Attack Suppression" defaultValue={80}
            min={0}
            max={200}
            step={1}
            value={attackSuppression}
            onInputValue={(value) => {
              const v = Math.max(0, Math.min(200, Number(value) || 0));
              updateHakenPref("hakenaudio_raster_attack_suppression_ms", v);
            }}
          />
          <span class="settings-form__range-value">
            {attackSuppression ? `${attackSuppression} ms` : "off"}
          </span>
        </span>
      </label>

      <label title="Enforces a minimum lifetime for auto-generated Rastered Notes. Real Continuum note-off messages still release all sounding notes immediately. Uses a timer rather than requestAnimationFrame so it also works while the app is in the background.">
        Minimum Note Duration
        <span class="sidebar-input settings-form__range-row">
          <CustomRangeSlider
            ariaLabel="Minimum Note Duration" defaultValue={45}
            min={0}
            max={200}
            step={1}
            value={noteOffDelay}
            onInputValue={(nextValue) => {
              const parsed = parseInt(nextValue, 10);
              const v = Math.max(0, Math.min(200, Number.isNaN(parsed) ? 0 : parsed));
              updateHakenPref("hakenaudio_note_off_delay", v, {
                hakenaudio_note_off_delay: v,
              });
            }}
          />
          <span class="settings-form__range-value">{noteOffDelay} ms</span>
        </span>
      </label>

      <label title="Sets a minimum interval between Continuum Rastered Notes retriggers. Higher values reduce event density and output overload at the cost of skipping some very fast crossings.">
        Minimum Retrigger Interval
        <span class="sidebar-input settings-form__range-row">
          <CustomRangeSlider
            ariaLabel="Minimum Retrigger Interval" defaultValue={35}
            min={0}
            max={100}
            step={1}
            value={rasterThrottleMs}
            onInputValue={(nextValue) => {
              const parsed = parseInt(nextValue, 10);
              const v = Math.max(0, Math.min(100, Number.isNaN(parsed) ? 0 : parsed));
              updateHakenPref("hakenaudio_raster_throttle_ms", v, {
                hakenaudio_raster_throttle_ms: v,
              });
            }}
          />
          <span class="settings-form__range-value">{rasterThrottleMs} ms</span>
        </span>
      </label>

      <label title="Adds hysteresis around the current Rastered Notes pitch so small back-and-forth movements near note boundaries do not immediately retrigger neighbouring notes.">
        Raster Stability
        <span class="sidebar-input settings-form__range-row">
          <CustomRangeSlider
            ariaLabel="Raster Stability" defaultValue={50}
            min={0}
            max={100}
            step={1}
            value={rasterStability}
            onInputValue={(nextValue) => {
              const parsed = parseInt(nextValue, 10);
              const v = Math.max(0, Math.min(100, Number.isNaN(parsed) ? 0 : parsed));
              updateHakenPref("hakenaudio_raster_stability", v, {
                hakenaudio_raster_stability: v,
              });
            }}
          />
          <span class="settings-form__range-value">{rasterStability}</span>
        </span>
      </label>
    </>
  );
};

HakenContinuumSettings.propTypes = {
  ctrl: PropTypes.object.isRequired,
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
  onChange: PropTypes.func.isRequired,
  saveControllerPref: PropTypes.func.isRequired,
  onDegreeFilterChange: PropTypes.func,
  hakenPedalLearnActive: PropTypes.bool,
};

export default HakenContinuumSettings;
