import { useEffect, useState } from "preact/hooks";
import { soundfontCopiesChanged, workingSoundfontKeys } from "../fluidsynth_synth/soundfont-storage.js";

export function useSoundfontCopyKeys() {
  const [storedKeys, setStoredKeys] = useState([]);
  useEffect(() => {
    let revision = 0;
    const update = () => {
      const current = ++revision;
      workingSoundfontKeys().then(keys => { if (current === revision) setStoredKeys(keys); });
    };
    soundfontCopiesChanged.addEventListener("change", update);
    update();
    return () => { revision++; soundfontCopiesChanged.removeEventListener("change", update); };
  }, []);
  return storedKeys;
}
