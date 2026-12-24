import { dsfVolumeFromLevel } from "../audio/dsf/controls.js";

const MIGRATED_KEY = "hexatone_dsf_volume_fader";

// The stored DSF Volume was the linear level until the fader took the squared
// law. Convert it once to the fader position that keeps its level.
export function migrateDsfVolumeSetting(storage = globalThis.localStorage) {
  try {
    if (!storage || storage.getItem(MIGRATED_KEY)) return;
    const raw = storage.getItem("dsf_volume");
    const level = Number(raw);
    if (raw !== null && raw !== "" && Number.isFinite(level))
      storage.setItem("dsf_volume", String(dsfVolumeFromLevel(level)));
    storage.setItem(MIGRATED_KEY, "true");
  } catch { /* Unavailable storage keeps the defaults. */ }
}
