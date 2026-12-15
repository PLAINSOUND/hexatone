import MidiOutputs from "./midioutputs.js";
import MIDIio from "./index.js";
import WebMIDISettings from "./webmidi-settings.jsx";
import IOPreferences from "../shared/ui/io-preferences.jsx";

export default function MidiTab({
  visible,
  settings,
  onChange,
  midi,
  midiAccess,
  midiAccessError,
  enableWebMidi,
  disableWebMidi,
  midiTick,
  keysRef,
  midiLearnActive,
  hakenPedalLearnActive,
  lumatoneRawPorts,
  exquisRawPorts,
  linnstrumentRawPorts,
  hakenRawPorts,
  exquisLedStatus,
  exquisPendingSettings,
  snapshots,
  tuningRuntime,
  onEnableLumatoneAutoSync,
  onDegreeFilterChange,
  onProbeLumatoneConnection,
  lumatoneDriverReady,
  lumatoneFirmwareVersion
}) {
  return <div hidden={!visible}>
      <WebMIDISettings
        settings={settings}
        midi={midi}
        onChange={onChange}
        midiAccessError={midiAccessError}
        enableWebMidi={enableWebMidi}
        disableWebMidi={disableWebMidi}
      >
        {visible && <IOPreferences />}
      </WebMIDISettings>
      <MIDIio
        exquisPendingSettings={exquisPendingSettings}
        onChange={onChange}
        settings={settings}
        snapshots={snapshots}
        tuningRuntime={tuningRuntime}
        midi={midi}
        midiAccess={midiAccess}
        midiAccessError={midiAccessError}
        ensureMidiAccess={enableWebMidi}
        midiTick={midiTick}
        midiLearnActive={midiLearnActive}
        hakenPedalLearnActive={hakenPedalLearnActive}
        lumatoneRawPorts={lumatoneRawPorts}
        exquisRawPorts={exquisRawPorts}
        linnstrumentRawPorts={linnstrumentRawPorts}
        hakenRawPorts={hakenRawPorts}
        exquisLedStatus={exquisLedStatus}
        keysRef={keysRef}
        onEnableLumatoneAutoSync={onEnableLumatoneAutoSync}
        onDegreeFilterChange={onDegreeFilterChange}
        onProbeLumatoneConnection={onProbeLumatoneConnection}
        lumatoneDriverReady={lumatoneDriverReady}
        lumatoneFirmwareVersion={lumatoneFirmwareVersion}
      />
      <MidiOutputs
        onChange={onChange}
        settings={settings}
        midi={midi}
        midiAccess={midiAccess}
        midiAccessError={midiAccessError}
        ensureMidiAccess={enableWebMidi}
        midiTick={midiTick}
        keysRef={keysRef}
      />
  </div>;
}
