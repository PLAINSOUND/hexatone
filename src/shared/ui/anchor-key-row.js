import { buildAutoSelectInputProps } from "./input-selection.js";

export default function AnchorKeyRow({ centerDegree, centralNote, name, midiLearnActive, onLearn, onNote, children }) {
  return (
    <label class="center-degree-row center-degree-label">
      Anchor Key → Central Degree ({centerDegree})
      <span class="sidebar-input settings-form__inline-fields settings-form__inline-fields--anchor">
        <button
          type="button"
          class="preset-action-btn settings-form__inline-button--nowrap"
          onClick={onLearn}
        >
          {midiLearnActive ? "● Listening…" : "Learn"}
        </button>
        {children}
        <input
          name={name}
          aria-label="MIDI note number"
          type="text"
          inputMode="numeric"
          class="settings-form__compact-input settings-form__compact-input--grow"
          key={`generic-central-degree-${centralNote}`}
          defaultValue={centralNote}
          {...buildAutoSelectInputProps()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.target.blur();
          }}
          onBlur={(e) => {
            const val = /^\d+$/.test(e.target.value.trim()) ? Number(e.target.value) : NaN;
            if (!Number.isNaN(val) && val >= 0 && val <= 127) {
              onNote(val);
            } else {
              e.target.value = centralNote;
            }
          }}
        />
      </span>
    </label>
  );
}
