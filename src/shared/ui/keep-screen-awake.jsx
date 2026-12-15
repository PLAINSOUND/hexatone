import { useKeepScreenAwake } from "./use-screen-wake-lock.js";

// The same preference in HEXATONE, SEQUENCER, SOUNDS and MIDI.
export default function KeepScreenAwake() {
  const [enabled, setEnabled] = useKeepScreenAwake();
  return (
    <div class="settings-form__reload-row settings-form__checkbox-row--sm settings-form__reload-row--compact">
      <label class="settings-form__checkbox-row settings-form__reload-checkbox">
        <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.currentTarget.checked)} />
        <span class="settings-form__checkbox-label">Keep screen awake while playing</span>
      </label>
    </div>
  );
}
