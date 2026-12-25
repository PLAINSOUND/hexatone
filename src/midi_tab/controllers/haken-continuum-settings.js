// This module owns the Haken Continuum-specific MIDI Input controls that only
// make sense for MPE input modes. It renders the Continuum X Glide mode
// selector unconditionally when the Haken is active, and keeps the shared
// performance controls visible across both live X-glide modes so the player
// can flip between them without losing access to the paired settings.

import PropTypes from "prop-types";
import { useCallback } from "preact/hooks";
import CustomRangeSlider from "../../shared/ui/range-slider.jsx";
import { useTuningFilters } from "../../shared/workspace/use-tuning-filters.js";
import { useActiveDegreeFilter } from "../../shared/workspace/use-active-degree-filter.js";
import { DegreeFilterMenu, SnapshotFilterOptions } from "../../shared/ui/degree-filter-menu.jsx";

const HakenContinuumSettings = ({
  ctrl,
  settings,
  snapshots,
  tuningRuntime,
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
      <label title="Inverts incoming Y (CC74); X and pitch bend are unchanged.">
        Reverse Y Response
        <input type="checkbox" checked={!!settings.hakenaudio_reverse_y}
          onChange={event => updateHakenPref("hakenaudio_reverse_y", event.currentTarget.checked,
            { hakenaudio_reverse_y: event.currentTarget.checked })} />
      </label>

      <label title="Rastered Attack + Pitch Bend snaps the attack, then bends along the scale. Rastered Notes retriggers at each degree.">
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

      <label title="A pedal or CC that switches to the other X mode while held (value 64 or above), like Space.">
        Raster/Bend Pedal
        <span class="sidebar-input settings-form__inline-fields settings-form__inline-fields--spread">
          <span class="settings-form__tabular-value settings-form__tabular-value--muted">
            {`CC ${glideFlipCc}`}
          </span>
          <span class="settings-form__action-group">
            <button
              type="button"
              class="preset-action-btn settings-form__inline-button--nowrap"
              onClick={() => onChange("midiLearnHakenPedal", !hakenPedalLearnActive)}
            >
              {hakenPedalLearnActive ? "● Listening…" : "Learn"}
            </button>
            <button
              type="button"
              class="preset-action-btn settings-form__inline-button--nowrap"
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

      <label title="Limits rastered attacks and retriggers to the selected scale degrees.">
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
        title="Centres X Glide Shaping on the Raster Filter degrees; attacks are unchanged."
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

      <label title="0 bends linearly; higher values hold each note near its centre and move faster between notes.">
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

      <label title="How far pressure varies the velocity of retriggered notes; 0 keeps the original attack velocity.">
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

      <label title="Holds each rastered attack on its degree for this long before the next crossing; 0 is off.">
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

      <label title="Shortest length of a retriggered note; lifting the finger still releases at once.">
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

      <label title="Shortest time between retriggers; higher values skip very fast crossings.">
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

      <label title="Movement needed past a note boundary before retriggering, so small wobbles do not retrigger.">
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
  onChange: PropTypes.func.isRequired,
  saveControllerPref: PropTypes.func.isRequired,
  onDegreeFilterChange: PropTypes.func,
  hakenPedalLearnActive: PropTypes.bool,
};

export default HakenContinuumSettings;
