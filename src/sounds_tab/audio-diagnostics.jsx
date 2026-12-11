import { useEffect, useRef, useState } from "preact/hooks";
import { getTouchInputMode, setTouchInputMode } from "../shared/keyboard/touch-input-mode.js";
import { getLatencyMeasurementEnabled, setLatencyMeasurementEnabled } from "../shared/audio/runtime-diagnostics.js";
import { measureAcousticRoundTrip } from "../shared/audio/acoustic-probe.js";
import { measureEventToSound } from "../shared/audio/event-to-sound.js";

const SOURCE_LABELS = { touch: "Touch", pen: "Pen", mouse: "Mouse", keyboard: "Keys", midi: "MIDI" };
export function eventToSoundSummary(result) {
  const rows = Object.entries(result.bySource);
  if (!rows.length) return "No notes heard. Play louder or closer to the microphone.";
  return rows.map(([source, stats]) => `${SOURCE_LABELS[source] ?? source}: median ${stats.median.toFixed(1)} ms ` +
    `(${stats.min.toFixed(1)}–${stats.max.toFixed(1)} ms), ${stats.count} ${stats.count === 1 ? "note" : "notes"}`).join("; ") + ".";
}

// Development builds only (see SoundsTab).
export default function AudioDiagnostics({ keysRef, onSaveReport, onCycleContexts, onRestartFluidSynthWorklet, onRecreateContexts }) {
  const [mode, setMode] = useState(getTouchInputMode);
  const [measureLatency, setMeasureLatency] = useState(getLatencyMeasurementEnabled);
  const [collapsed, setCollapsed] = useState(true);
  const [probing, setProbing] = useState(false);
  const [probeStatus, setProbeStatus] = useState("");
  const [listening, setListening] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const listenRef = useRef(null);
  useEffect(() => () => listenRef.current?.abort(), []);
  const listen = async () => {
    if (listenRef.current) { listenRef.current.abort(); return; }
    const controller = new AbortController();
    listenRef.current = controller;
    setListening(true);
    setProbeStatus("Listening: play single notes about a second apart by touch, mouse, keys or MIDI, then press Stop.");
    try {
      const result = await measureEventToSound({ signal: controller.signal,
        onProgress: count => setProbeStatus(`Listening: ${count} ${count === 1 ? "note" : "notes"} heard. Press Stop when done.`) });
      setProbeStatus(`Event to sound: ${eventToSoundSummary(result)}`);
    } catch (error) {
      setProbeStatus(`Measurement failed: ${error.message ?? error}`);
    } finally {
      listenRef.current = null;
      setListening(false);
    }
  };
  return <fieldset>
    <legend><b>Diagnostics</b>
      <button type="button" class="section-collapse-toggle"
        aria-label={collapsed ? "Show Diagnostics settings" : "Hide Diagnostics settings"}
        aria-expanded={!collapsed}
        title={collapsed ? "Toggle to show Diagnostics settings" : "Toggle to hide Diagnostics settings"}
        onClick={() => setCollapsed(!collapsed)}>
        <span aria-hidden="true" class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`} />
      </button>
    </legend>
    {!collapsed && <>
    <label>Touchscreen events{" "}
      <select value={mode} onChange={event => {
        const value = event.currentTarget.value;
        setTouchInputMode(value);
        keysRef.current?.configureTouchInput(value);
        setMode(value);
      }}>
        <option value="auto">Automatic</option>
        <option value="touch">Touch Events</option>
        <option value="pointer">Pointer Events (experimental)</option>
      </select>
    </label>
    <label>Measure audio latency
      <input type="checkbox" checked={measureLatency} onChange={event => {
        const enabled = event.currentTarget.checked;
        if (!enabled) listenRef.current?.abort();
        setLatencyMeasurementEnabled(enabled);
        setMeasureLatency(enabled);
      }} />
    </label>
    <p class="settings-form__helper-text">Both reset on reload. Measurements go into the audio report.</p>
    <div class="preset-actions audio-diagnostics__actions">
    <button type="button" class="preset-action-btn" disabled={recovering || !measureLatency || probing || listening} onClick={async () => {
      setProbing(true);
      setProbeStatus("Measuring: keep quiet for about six seconds…");
      try {
        const result = await measureAcousticRoundTrip();
        setProbeStatus(result.roundTripMs
          ? `Round trip: median ${result.roundTripMs.median.toFixed(1)} ms (${result.roundTripMs.min.toFixed(1)}–${result.roundTripMs.max.toFixed(1)} ms), ${result.detected}/${result.clicks} clicks.`
          : `No clicks detected (0/${result.clicks}). Raise the volume.`);
      } catch (error) {
        setProbeStatus(`Measurement failed: ${error.message ?? error}`);
      } finally { setProbing(false); }
    }}>Measure speaker-to-microphone delay</button>
    </div>
    <div class="preset-actions audio-diagnostics__actions">
      <button type="button" class="preset-action-btn" disabled={recovering || !measureLatency || probing}
        onClick={listen}>{listening ? "Stop" : "Measure event-to-sound delay"}</button>
    </div>
    <div class="preset-actions audio-diagnostics__actions">
      {[
        ["Suspend & Resume Audio", onCycleContexts],
        ["Restart FluidSynth worklet", onRestartFluidSynthWorklet],
        ["Recreate audio contexts", onRecreateContexts],
      ].map(([label, recover]) => <button key={label} type="button" class="preset-action-btn"
        disabled={!recover || recovering || probing || listening} onClick={async () => {
          setRecovering(true);
          setProbeStatus(label + "…");
          try {
            await recover();
            setProbeStatus(label + " completed.");
          } catch (error) {
            setProbeStatus(label + " failed: " + (error.message ?? error));
          } finally { setRecovering(false); }
        }}>{label}</button>)}
    </div>
    {probeStatus && <p role="status" class="settings-form__feedback">{probeStatus}</p>}
    <div class="preset-actions audio-diagnostics__actions">
      <button type="button" class="preset-action-btn" onClick={onSaveReport}>Save audio report</button>
    </div>
    </>}
  </fieldset>;
}
