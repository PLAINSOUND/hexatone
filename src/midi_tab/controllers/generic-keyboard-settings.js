// This module owns the explicit Generic Keyboard controller-geometry section
// inside MIDI Input. It renders the generic controller description, the
// central anchor-note row, and the explanatory note that Generic Keyboard
// bypasses 2D controller geometry. It does not render generic unknown-
// controller fallback UI, MPE controls, or global pitch/channel settings.

import AnchorKeyRow from "../../shared/ui/anchor-key-row.js";
import PropTypes from "prop-types";
import { buildAutoSelectInputProps } from "../../shared/ui/input-selection.js";
const GenericKeyboardSettings = ({
  centerDegree,
  centralNote,
  anchorChannel = 1,
  midiLearnActive,
  showAnchorChannel = true,
  showGeometryInfo = true,
  onChange,
}) => (
  <>
    <AnchorKeyRow
      centerDegree={centerDegree}
      centralNote={centralNote}
      name="midiin_anchor_note"
      midiLearnActive={midiLearnActive}
      onLearn={() => onChange("midiLearnAnchor", !midiLearnActive)}
      onNote={note => {
        onChange("midiin_anchor_note", note);
        sessionStorage.setItem("midiin_anchor_note", String(note));
      }}
    >
        {showAnchorChannel && (
          <input
            name="midiin_anchor_channel"
            type="text"
            inputMode="numeric"
            title="MIDI channel of anchor key (1-16)"
            class="settings-form__compact-input settings-form__compact-input--channel"
            key={`generic-anchor-channel-${anchorChannel}`}
            defaultValue={anchorChannel}
            {...buildAutoSelectInputProps()}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.target.blur();
            }}
            onBlur={(e) => {
              const val = parseInt(e.target.value, 10);
              if (!Number.isNaN(val) && val >= 1 && val <= 16) {
                onChange("midiin_anchor_channel", val);
                sessionStorage.setItem("midiin_anchor_channel", String(val));
              } else {
                e.target.value = anchorChannel;
              }
            }}
          />
        )}
    </AnchorKeyRow>

    {showGeometryInfo && <label>
      2D Geometry
      <span class="sidebar-input settings-form__feedback">
        2D geometry is bypassed
      </span>
    </label>}
  </>
);

GenericKeyboardSettings.propTypes = {
  centerDegree: PropTypes.number.isRequired,
  centralNote: PropTypes.number.isRequired,
  anchorChannel: PropTypes.number,
  midiLearnActive: PropTypes.bool.isRequired,
  showAnchorChannel: PropTypes.bool,
  showGeometryInfo: PropTypes.bool,
  onChange: PropTypes.func.isRequired,
};

export default GenericKeyboardSettings;
