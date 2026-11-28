import { useEffect, useRef } from "preact/hooks";
import { enableFluidPlayer } from "../fluidsynth_synth/enable-player.js";
import { loadFluidSynthSoundFont } from "../fluidsynth_synth/index.js";
import { canLoadColdSoundfont } from "../fluidsynth_synth/performance-banks.js";

// Bound engine switches work with the Sounds sidebar unmounted. A later
// patch selection owns playback even if that patch is still waiting for release.
export function useBoundEngineSwitches({ settings, keysRef, soundRecall, onChange, setSettings, onError }) {
  const boundFluidStart = useRef(null);
  useEffect(() => {
    const cancel = () => boundFluidStart.current?.abort();
    soundRecall.selectionChanges.addEventListener("change", cancel);
    return () => { soundRecall.selectionChanges.removeEventListener("change", cancel); cancel(); };
  }, [soundRecall]);
  useEffect(() => { if (!settings.output_fluidsynth) boundFluidStart.current?.abort(); }, [settings.output_fluidsynth]);
  return (id, enabled) => {
    if (id === "output_osc" && enabled && settings.osc_server_off) {
      sessionStorage.setItem("osc_server_off", "false");
      onChange("osc_server_off", false);
    }
    sessionStorage.setItem(id, String(enabled));
    onChange(id, enabled);
    if (id !== "output_fluidsynth") return;
    boundFluidStart.current?.abort();
    if (!enabled) return;
    const controller = new AbortController();
    boundFluidStart.current = controller;
    const canLoad = () => canLoadColdSoundfont(keysRef.current);
    void enableFluidPlayer(canLoad, controller.signal, async (source, signal, preferredPreset) => {
      const result = await loadFluidSynthSoundFont(source, { signal, preferredPreset, canLoadColdBank: canLoad });
      if (signal.aborted) return;
      const preset = result.selectedPreset;
      setSettings(current => ({ ...current,
        ...(preset && { fluidsynth_preset: preset.bank + ":" + preset.program }),
        fluidsynth_runtime_revision: (Number(current.fluidsynth_runtime_revision) || 0) + 1,
      }));
    })
      .catch(error => { if (!controller.signal.aborted) onError(error); })
      .finally(() => { if (boundFluidStart.current === controller) boundFluidStart.current = null; });
  };
}
