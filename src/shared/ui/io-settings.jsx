import { lazy, Suspense } from "preact/compat";
import { useRef } from "preact/hooks";

const SoundsTab = lazy(() => import("../../sounds_tab/SoundsTab.jsx"));
const MidiTab = lazy(() => import("../../midi_tab/MidiTab.jsx"));

export default function IOSettings({ panel = "sounds", snapshots, fallback, ...props }) {
  // Retain visited panels across I/O tab switches so edits and loads survive.
  const visited = useRef(new Set());
  if (panel) visited.current.add(panel);
  return <div class={`io-settings${snapshots?.length ? " io-settings--with-transport" : ""}`} data-canvas-keyboard-controls
    autoComplete="off" role="group" aria-label={panel === "midi" ? "MIDI settings" : "Sound settings"}>
    {visited.current.has("sounds") && <Suspense fallback={panel === "sounds" ? fallback : null}>
      <SoundsTab {...props} visible={panel === "sounds"} />
    </Suspense>}
    {visited.current.has("midi") && <Suspense fallback={panel === "midi" ? fallback : null}>
      <MidiTab {...props} snapshots={snapshots} visible={panel === "midi"} />
    </Suspense>}
  </div>;
}
