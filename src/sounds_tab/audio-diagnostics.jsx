import { useState } from "preact/hooks";
import { getTouchInputMode, setTouchInputMode } from "../shared/keyboard/touch-input-mode.js";
import { getLatencyMeasurementEnabled, setLatencyMeasurementEnabled, markAudioTestStage, induceRenderStall,
  induceRenderStallWhileSuspended } from "../shared/audio/runtime-diagnostics.js";
import { measureAcousticRoundTrip } from "../shared/audio/acoustic-probe.js";

const STALL_OPTIONS_MS = [100, 200, 500];

export default function AudioDiagnostics({ keysRef, onSaveReport, onRecreateContexts, onCycleContexts, onRestartFluidSynthWorklet }) {
  const [mode, setMode] = useState(getTouchInputMode);
  const [measureLatency, setMeasureLatency] = useState(getLatencyMeasurementEnabled);
  const [collapsed, setCollapsed] = useState(true);
  const [stage, setStage] = useState("");
  const [recreating, setRecreating] = useState(false);
  const [resetStatus, setResetStatus] = useState("");
  const [probing, setProbing] = useState(false);
  const [probeStatus, setProbeStatus] = useState("");
  const [stallMs, setStallMs] = useState(200);
  const [stallStatus, setStallStatus] = useState("");
  return <fieldset>
    <legend>Audio Diagnostics{" "}
      <button type="button" class="section-collapse-toggle"
        aria-label={collapsed ? "Show Audio Diagnostics settings" : "Hide Audio Diagnostics settings"}
        aria-expanded={!collapsed}
        title={collapsed ? "Toggle to show Audio Diagnostics settings" : "Toggle to hide Audio Diagnostics settings"}
        onClick={() => setCollapsed(!collapsed)}>
        <span aria-hidden="true" class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`} />
      </button>
    </legend>
    {!collapsed && <>
    <p class="settings-form__helper-text">Compare touchscreen input paths. Switching releases held notes. Automatic keeps Touch Events on iPhone; this override resets on reload.</p>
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
    <label><input type="checkbox" checked={measureLatency} onChange={event => {
      const enabled = event.currentTarget.checked;
      setLatencyMeasurementEnabled(enabled);
      setMeasureLatency(enabled);
      setStage("");
    }} /> Measure audio latency</label>
    <p class="settings-form__helper-text">Off by default; resets on reload. Enable only while testing. Disabling stops timing capture and timer probes and clears measurements. Engine recovery diagnostics remain bounded and active. Reports do not measure speaker onset.</p>
    <p class="settings-form__helper-text">Mouse clicks and drags, computer-keyboard notes, and touch input are recorded. All four engines measure the first signal and the attack reaching 1% of full scale at their individual outputs. Play separate notes and let each fade to silence before the next. This is before browser output buffering; actual speaker delay requires a loopback or microphone measurement.</p>
    <p class="settings-form__helper-text">Each attack also records browser output-latency and playback-clock estimates. Safari may report the playback clock as identical to the render clock; this cannot rule out audible output buffering.</p>
    <p class="settings-form__helper-text">Before each pass, mark its stage. Keep measurements enabled throughout and save one report after the context reset. Each stage retains up to 180 backend measurements, with 900 total for five passes.</p>
    {["Baseline", "FluidSynth loaded", "SoundFont OFF"].map(label =>
      <button key={label} type="button" disabled={!measureLatency} onClick={() => {
        markAudioTestStage(label); setStage(label);
      }}>Mark {label}</button>)}
    <p class="settings-form__helper-text">For a live performance comparison, use the same sound and play for the same duration in each pass. Sustain notes, then repeat with glides, pressure and timbre, then repeat while moving sound faders. The report includes MIDI message counts and the largest observed timer delay per pass.</p>
    {["Steady playing", "Expressive glides", "Playing while editing"].map(label =>
      <button key={label} type="button" disabled={!measureLatency} onClick={() => {
        markAudioTestStage(label); setStage(label);
      }}>Mark {label}</button>)}
    {stage && <p role="status">Recording stage: {stage}</p>}
    <p class="settings-form__helper-text">Speaker-to-microphone delay plays eight clicks and detects them with the microphone, so it includes output buffering, the room and input buffering. Use it to compare before and after an event on the same device, route and volume, without reloading. On iPhone, using the microphone can change the audio route and latency while it runs.</p>
    <button type="button" disabled={!measureLatency || probing} onClick={async () => {
      setProbing(true);
      setProbeStatus("Measuring: keep quiet for about six seconds…");
      try {
        const result = await measureAcousticRoundTrip();
        setProbeStatus(result.roundTripMs
          ? `Round trip: median ${result.roundTripMs.median.toFixed(1)} ms (range ${result.roundTripMs.min.toFixed(1)}–${result.roundTripMs.max.toFixed(1)} ms), ${result.detected} of ${result.clicks} clicks detected.`
          : `No clicks detected (0 of ${result.clicks}). Raise the volume or move the device closer.`);
      } catch (error) {
        setProbeStatus(`Measurement failed: ${error.message ?? error}`);
      } finally { setProbing(false); }
    }}>Measure speaker-to-microphone delay</button>
    {probeStatus && <p role="status">{probeStatus}</p>}
    <p class="settings-form__helper-text">Stall test: blocks the shared audio thread once, as a large SoundFont load does, without loading anything. Measure the delay, stall, then measure again. Audio drops out briefly. Stall while suspended does the same with every audio context suspended first, to test whether loading with audio suspended avoids the delay. The report records render stalls and buffer timing for each audio context while measurement is on.</p>
    <label>Stall length{" "}
      <select value={stallMs} disabled={!measureLatency} onChange={event => setStallMs(Number(event.currentTarget.value))}>
        {STALL_OPTIONS_MS.map(ms => <option key={ms} value={ms}>{ms} ms</option>)}
      </select>
    </label>
    <button type="button" disabled={!measureLatency} onClick={() => {
      const target = induceRenderStall(stallMs);
      setStallStatus(target
        ? `Stalled audio context ${target.contextId} (${target.backends.join(", ")}) for ${stallMs} ms.`
        : "No audio output is being monitored yet. Turn on a sound and play a note, then try again.");
    }}>Stall audio thread</button>
    <button type="button" disabled={!measureLatency} onClick={async () => {
      setStallStatus("Suspending audio, stalling, resuming…");
      try {
        const target = await induceRenderStallWhileSuspended(stallMs);
        setStallStatus(target
          ? `Stalled the audio thread for ${stallMs} ms with contexts ${target.suspendedContexts.join(", ")} suspended.`
          : "No audio output is being monitored yet. Turn on a sound and play a note, then try again.");
      } catch (error) {
        setStallStatus(`Suspended stall failed: ${error.message ?? error}`);
      }
    }}>Stall while suspended</button>
    {stallStatus && <p role="status">{stallStatus}</p>}
    <p class="settings-form__helper-text">Suspend and resume the existing audio contexts to check whether output delay clears. This releases notes but keeps engines and SoundFonts loaded. A failed cycle reports an error without rebuilding them.</p>
    <button type="button" disabled={recreating || !onCycleContexts} onClick={async () => {
      setRecreating(true);
      setResetStatus("Suspending and resuming audio…");
      try {
        await onCycleContexts();
        if (measureLatency) { markAudioTestStage("Contexts resumed"); setStage("Contexts resumed"); }
        setResetStatus("Audio contexts resumed without rebuilding engines. Compare the same sound, then save the report.");
      } catch (error) {
        setResetStatus(`Audio suspend/resume failed: ${error.message ?? error}`);
      } finally { setRecreating(false); }
    }}>Suspend &amp; Resume Audio</button>
    <p class="settings-form__helper-text">Restart only the FluidSynth worklet and reload its current SoundFont and preset on the same running audio context. Compare the same sound before and after; other engines keep their contexts.</p>
    <button type="button" disabled={recreating || !onRestartFluidSynthWorklet} onClick={async () => {
      setRecreating(true);
      setResetStatus("Restarting FluidSynth worklet…");
      try {
        await onRestartFluidSynthWorklet();
        if (measureLatency) { markAudioTestStage("FluidSynth worklet restarted"); setStage("FluidSynth worklet restarted"); }
        setResetStatus("FluidSynth worklet restarted on the same context. Compare the same sound, then save the report.");
      } catch (error) {
        setResetStatus(`FluidSynth worklet restart failed: ${error.message ?? error}`);
      } finally { setRecreating(false); }
    }}>Restart FluidSynth worklet</button>
    <p class="settings-form__helper-text">After SoundFont OFF, recreate audio contexts to test whether immediacy returns. This releases notes and rebuilds initialized built-in engines without clearing saved settings or cached SoundFonts. Wait for recovery to finish before playing.</p>
    <button type="button" disabled={recreating || !onRecreateContexts} onClick={async () => {
      setRecreating(true);
      setResetStatus("Recreating audio contexts…");
      try {
        await onRecreateContexts();
        if (measureLatency) { markAudioTestStage("Contexts recreated"); setStage("Contexts recreated"); }
        setResetStatus("Reset attempt finished; check the audio recovery status, then play and save the report.");
      } catch (error) {
        setResetStatus(`Context reset failed: ${error.message ?? error}`);
      } finally { setRecreating(false); }
    }}>Recreate audio contexts</button>
    {resetStatus && <p role="status">{resetStatus}</p>}
    <button type="button" onClick={onSaveReport}>Save audio report</button>
    </>}
  </fieldset>;
}
