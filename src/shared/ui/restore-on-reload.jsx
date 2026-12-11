import { useEffect, useState } from "preact/hooks";
import {
  RESTORE_AREAS, rememberRestoreFieldsetCollapsed, restoreFieldsetInitiallyCollapsed,
  restoresOnReload, setRestoreOnReload, subscribeRestorePreferences,
} from "../persistence/restore-preferences.js";

// Shared collapse state, so every tab shows the fieldset the same way.
let sessionCollapsed = null;
const collapseChanges = new EventTarget();

export default function RestoreOnReload() {
  const [enabled, setEnabled] = useState(() =>
    Object.fromEntries(RESTORE_AREAS.map(area => [area.id, restoresOnReload(area.id)])));
  const [collapsed, setCollapsed] = useState(() => sessionCollapsed ??= restoreFieldsetInitiallyCollapsed());
  useEffect(() => subscribeRestorePreferences(({ id, enabled: value }) =>
    setEnabled(previous => ({ ...previous, [id]: value }))), []);
  useEffect(() => {
    const sync = () => setCollapsed(sessionCollapsed);
    collapseChanges.addEventListener("change", sync);
    return () => collapseChanges.removeEventListener("change", sync);
  }, []);
  const allEnabled = RESTORE_AREAS.every(area => enabled[area.id]);
  const toggle = () => {
    sessionCollapsed = !collapsed;
    rememberRestoreFieldsetCollapsed(sessionCollapsed);
    collapseChanges.dispatchEvent(new Event("change"));
  };
  return (
    <fieldset class="restore-on-reload">
      <legend>
        <b>Restore on Reload</b>
        <button type="button" class="section-collapse-toggle"
          aria-label={collapsed ? "Show Restore on Reload" : "Hide Restore on Reload"}
          aria-expanded={!collapsed}
          title={collapsed ? "Toggle to show Restore on Reload" : "Toggle to hide Restore on Reload"}
          onClick={toggle}>
          <span aria-hidden="true" class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`} />
        </button>
      </legend>
      {!collapsed && RESTORE_AREAS.map(area => (
        <div key={area.id} class="settings-form__reload-row settings-form__checkbox-row--sm settings-form__reload-row--compact">
          <label class="settings-form__checkbox-row settings-form__reload-checkbox">
            <input type="checkbox" checked={enabled[area.id]}
              onChange={event => setRestoreOnReload(area.id, event.currentTarget.checked)} />
            <em class="settings-form__global-preference">{area.label}</em>
          </label>
        </div>
      ))}
      {!collapsed && <div class="preset-actions restore-on-reload__actions">
        <button type="button" class="preset-action-btn" onClick={() => {
          for (const area of RESTORE_AREAS) setRestoreOnReload(area.id, !allEnabled);
        }}>{allEnabled ? "Select None" : "Select All"}</button>
      </div>}
    </fieldset>
  );
}

// Tests start each case with a fresh session.
export function resetRestoreOnReloadSession() {
  sessionCollapsed = null;
}
