import { useState } from "preact/hooks";
import { PATCH_REARTICULATION_KEY } from "../persistence/io-reload-policy.js";
import KeepScreenAwake from "./keep-screen-awake.jsx";

// The restore choices live in Restore on Reload at the top of the tab.
export default function IOPreferences() {
  const [rearticulate, setRearticulate] = useState(() => localStorage.getItem(PATCH_REARTICULATION_KEY) === "true");
  return (
    <>
      <div class="settings-form__reload-row settings-form__checkbox-row--sm settings-form__reload-row--compact">
        <label title="Retriggers held notes with the new sound once it is ready; off, held notes keep the old one." class="settings-form__checkbox-row settings-form__reload-checkbox">
          <input type="checkbox" checked={rearticulate} onChange={event => {
            const enabled = event.currentTarget.checked;
            setRearticulate(enabled);
            localStorage.setItem(PATCH_REARTICULATION_KEY, String(enabled));
          }} />
          <span class="settings-form__checkbox-label">Change patches immediately and rearticulate</span>
        </label>
      </div>
      <KeepScreenAwake />
    </>
  );
}
