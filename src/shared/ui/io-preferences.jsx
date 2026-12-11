import KeepScreenAwake from "./keep-screen-awake.jsx";
import { useState } from "preact/hooks";
import { rememberSoundSession, PATCH_REARTICULATION_KEY, SOUND_RESTORE_KEY, MIDI_RESTORE_KEY, restoreSoundOnReload, restoreMidiOnReload } from "../persistence/io-reload-policy.js";

export default function IOPreferences({ midiPanel, settings }) {
  const [rearticulate, setRearticulate] = useState(() => localStorage.getItem(PATCH_REARTICULATION_KEY) === "true");
  const [restoreSounds, setRestoreSounds] = useState(() => restoreSoundOnReload());
  const [restoreMidi, setRestoreMidi] = useState(() => restoreMidiOnReload());
  return (
    <>
      <div class="settings-form__reload-row settings-form__checkbox-row--sm settings-form__reload-row--compact">
        <label class="settings-form__checkbox-row settings-form__reload-checkbox">
          <input
            type="checkbox"
            checked={midiPanel ? restoreMidi : restoreSounds}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              localStorage.setItem(midiPanel ? MIDI_RESTORE_KEY : SOUND_RESTORE_KEY, String(enabled));
              if (midiPanel) setRestoreMidi(enabled);
              else {
                setRestoreSounds(enabled);
                rememberSoundSession(settings);
              }
            }}
          />
          <em class="settings-form__global-preference">{midiPanel ? "Restore MIDI settings on reload" : "Restore SOUND settings on reload"}</em>
        </label>
      </div>
      <div class="settings-form__reload-row settings-form__checkbox-row--sm settings-form__reload-row--compact">
        <label class="settings-form__checkbox-row settings-form__reload-checkbox">
          <input type="checkbox" checked={rearticulate} onChange={event => {
            const enabled = event.currentTarget.checked;
            setRearticulate(enabled);
            localStorage.setItem(PATCH_REARTICULATION_KEY, String(enabled));
          }} />
          <em class="settings-form__global-preference">Change patches immediately and rearticulate</em>
        </label>
      </div>
      <KeepScreenAwake />
    </>
  );
}
