import RestoreOnReload from "../shared/ui/restore-on-reload.jsx";
import UserSounds from "./user-sounds.jsx";
import { useSoundRecallState } from "../shared/audio/use-sound-session.js";
import DsfSettings from "./dsf/dsf-settings.jsx";
import SampleSynth from "./sample/index.js";
import { useState } from "preact/hooks";
import SuperColliderSettings from "./supercollider/supercollider-settings.jsx";
import FluidSynthSettings from "./fluidsynth/fluidsynth-settings.jsx";
import AudioDiagnostics from "./audio-diagnostics.jsx";
import IOPreferences from "../shared/ui/io-preferences.jsx";

const recallRevision = state => state?.revision ?? 0;

export default function SoundsTab({
  visible,
  onBusyChange,
  soundNameVisible = true,
  showActivateAudioContext,
  activateAudioContext,
  settings,
  onChange,
  soundSession,
  oscLayerSwitches,
  soundRecall,
  soundfontRestoreProgress,
  showSoundfontLoader,
  setShowSoundfontLoader,
  cancelStartupRestore,
  instruments,
  keysRef,
  oscBrightness,
  onOscBrightnessChange,
  onOscReleaseRasterOnlyChange,
  onSaveAudioReport,
  onRecreateAudioContexts,
  onCycleAudioContexts,
  onRestartFluidSynthWorklet
}) {
  const revision = useSoundRecallState(soundRecall, recallRevision);
  const [workingSoundChanges] = useState(() => new EventTarget());
  const refreshWorkingSound = () => workingSoundChanges.dispatchEvent(new Event("change"));
  return <div hidden={!visible}>
      {/* Pages is a production-optimised preview build, so DEV alone is false.
          Opt in at build time only; normal production builds keep this hidden. */}
      {visible && (import.meta.env.DEV || import.meta.env.VITE_AUDIO_DIAGNOSTICS === "true") && <AudioDiagnostics keysRef={keysRef} onSaveReport={onSaveAudioReport} onRecreateContexts={onRecreateAudioContexts} onCycleContexts={onCycleAudioContexts} onRestartFluidSynthWorklet={onRestartFluidSynthWorklet} />}
      {visible && <RestoreOnReload />}
      <UserSounds nameVisible={soundNameVisible} settings={settings} soundSession={soundSession} workingSoundChanges={workingSoundChanges} soundRecall={soundRecall}>
        {visible && <IOPreferences />}
      </UserSounds>
      <DsfSettings settings={settings} onChange={onChange} soundSession={soundSession} />
      <SampleSynth soundRecall={soundRecall} key={`sample-${revision}`}
        showActivateAudioContext={showActivateAudioContext}
        activateAudioContext={activateAudioContext}
        onChange={onChange}
        settings={settings}
        instruments={instruments}
        soundSession={soundSession}
      />
      <FluidSynthSettings showLoader={visible && showSoundfontLoader} setShowLoader={setShowSoundfontLoader}
        onBusyChange={onBusyChange} soundSession={soundSession} settings={settings} onChange={onChange} soundRecall={soundRecall}
        onWorkingChange={refreshWorkingSound} keysRef={keysRef} cancelStartupRestore={cancelStartupRestore}
        onRestartFluidSynthWorklet={onRestartFluidSynthWorklet} restoreProgress={soundfontRestoreProgress} />
      <SuperColliderSettings key={`scsynth-${revision}`}
        settings={settings}
        onChange={onChange}
        soundSession={soundSession}
        oscLayerSwitches={oscLayerSwitches}
        oscBrightness={oscBrightness}
        onOscBrightnessChange={onOscBrightnessChange}
        onOscReleaseRasterOnlyChange={onOscReleaseRasterOnlyChange}
      />
  </div>;
}
