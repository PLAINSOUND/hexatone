// This module owns the compact MPE input zone controls used by MIDI Input for
// unknown controllers and controller-specific MPE-capable paths. It only
// renders/settings MIDI In's own manager channel (separate from MPE output's),
// member channel bounds, and input-side MPE pitch bend range; callers provide
// the allowed channels and manager choices.

import PropTypes from "prop-types";
import { buildAutoSelectInputProps } from "../shared/ui/input-selection.js";
const MANAGER_LABELS = { 1: "Channel 1", 16: "Channel 16", off: "Off" };

const MpeInputSettings = ({ settings, memberChannels, managerChoices = ["1", "16"], defaultLo, defaultHi, onChange }) => {
  const hakenContinuumActive = settings.midiin_controller_override === "hakenaudio";
  const visibleBendRange = settings.midiin_scale_bend_range ?? (hakenContinuumActive ? 96 : 48);
  const save = (key, value) => {
    onChange(key, value);
    sessionStorage.setItem(key, String(value));
  };
  const manager = managerChoices.includes(settings.midiin_mpe_input_manager_ch)
    ? settings.midiin_mpe_input_manager_ch : "1";

  return (
    <>
      <label title="MIDI In's MPE manager channel, for zone-wide messages. Off treats every channel as a member channel, for devices that send notes on any channel. MPE output has its own manager channel.">
        Manager Channel
        <select
          class="sidebar-input"
          value={manager}
          onChange={(e) => {
            const next = e.target.value;
            save("midiin_mpe_input_manager_ch", next);
            // Keep the member range off the new manager channel.
            const lo = settings.midiin_mpe_lo_ch ?? defaultLo;
            const hi = settings.midiin_mpe_hi_ch ?? defaultHi;
            if (next === "1" && lo === 1) save("midiin_mpe_lo_ch", Math.min(2, hi));
            if (next === "16" && hi === 16) save("midiin_mpe_hi_ch", Math.max(15, lo));
          }}
        >
          {managerChoices.map(choice => <option key={choice} value={choice}>{MANAGER_LABELS[choice]}</option>)}
        </select>
      </label>

      <label title="Lowest member channel accepted from this controller's MPE zone.">
        Lowest Member Channel
        <select
          class="sidebar-input"
          value={settings.midiin_mpe_lo_ch ?? defaultLo}
          onChange={(e) => {
            const nextLo = parseInt(e.target.value, 10);
            const nextHi = Math.max(settings.midiin_mpe_hi_ch ?? defaultHi, nextLo);
            onChange("midiin_mpe_lo_ch", nextLo);
            sessionStorage.setItem("midiin_mpe_lo_ch", String(nextLo));
            if (nextHi !== (settings.midiin_mpe_hi_ch ?? defaultHi)) {
              onChange("midiin_mpe_hi_ch", nextHi);
              sessionStorage.setItem("midiin_mpe_hi_ch", String(nextHi));
            }
          }}
        >
          {memberChannels.map((ch) => (
            <option key={ch} value={ch} disabled={ch > (settings.midiin_mpe_hi_ch ?? defaultHi)}>
              {ch}
            </option>
          ))}
        </select>
      </label>

      <label title="Highest member channel accepted from this controller's MPE zone.">
        Highest Member Channel
        <select
          class="sidebar-input"
          value={settings.midiin_mpe_hi_ch ?? defaultHi}
          onChange={(e) => {
            const nextHi = parseInt(e.target.value, 10);
            const nextLo = Math.min(settings.midiin_mpe_lo_ch ?? defaultLo, nextHi);
            onChange("midiin_mpe_hi_ch", nextHi);
            sessionStorage.setItem("midiin_mpe_hi_ch", String(nextHi));
            if (nextLo !== (settings.midiin_mpe_lo_ch ?? defaultLo)) {
              onChange("midiin_mpe_lo_ch", nextLo);
              sessionStorage.setItem("midiin_mpe_lo_ch", String(nextLo));
            }
          }}
        >
          {memberChannels.map((ch) => (
            <option key={ch} value={ch} disabled={ch < (settings.midiin_mpe_lo_ch ?? defaultLo)}>
              {ch}
            </option>
          ))}
        </select>
      </label>

      <label title="Incoming MPE pitch bend range in semitones; 0 suppresses bending. Default 48 for generic controllers and 96 for Haken Continuum.">
        MPE Pitch Bend Range
        <input
          type="text"
          inputMode="numeric"
          class="sidebar-input settings-form__sidebar-input--short"
          key={visibleBendRange}
          defaultValue={visibleBendRange}
          {...buildAutoSelectInputProps()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.target.blur();
          }}
          onBlur={(e) => {
            const parsed = parseInt(e.target.value, 10);
            if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 96) {
              onChange("midiin_scale_bend_range", parsed);
              sessionStorage.setItem("midiin_scale_bend_range", String(parsed));
            } else {
              e.target.value = String(visibleBendRange);
            }
          }}
        />
      </label>
    </>
  );
};

MpeInputSettings.propTypes = {
  managerChoices: PropTypes.arrayOf(PropTypes.string),
  settings: PropTypes.object.isRequired,
  memberChannels: PropTypes.arrayOf(PropTypes.number).isRequired,
  defaultLo: PropTypes.number.isRequired,
  defaultHi: PropTypes.number.isRequired,
  onChange: PropTypes.func.isRequired,
};

export default MpeInputSettings;
