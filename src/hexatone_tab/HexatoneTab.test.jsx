import { render, screen, fireEvent } from "@testing-library/preact";
import Settings from "./HexatoneTab.jsx";
import SoundsTab from "../sounds_tab/SoundsTab.jsx";
import MidiTab from "../midi_tab/MidiTab.jsx";

vi.mock("../shared/ui/settings.css", () => ({}));
vi.mock("./preset-tunings/index.js", () => ({
  presetTuningGroups: [],
}));
vi.mock("./tuning-library.jsx", () => ({
  default: (props) => (
    <div>
      {props.showActivateAudioContext && props.activateAudioContext ? (
        <button onClick={props.activateAudioContext}
          type="button"
        >
          Activate Audio Context
        </button>
      ) : (
        <label>
          <input
            type="checkbox"
            aria-label="Restore Tuning and Sequence on reload"
            checked={props.persistOnReload}
            onChange={(e) => props.setPersistOnReload(e.target.checked)}
          />
          Restore Tuning and Sequence on reload
        </label>
      )}
      <label>
        <input type="checkbox" aria-label="Keep screen awake"
          checked={props.keepScreenAwake}
          onChange={(e) => props.setKeepScreenAwake(e.target.checked)} />
        Keep screen awake
      </label>
      Tuning Library Stub
    </div>
  ),
}));
const scaleMockState = vi.hoisted(() => ({ props: [] }));
vi.mock("./scale/index.js", () => ({
  default: (props) => {
    scaleMockState.props.push(props);
    return <div>Scale Stub</div>;
  },
}));
const layoutMockState = vi.hoisted(() => ({ props: [] }));
vi.mock("./layout.js", () => ({ default: props => {
  layoutMockState.props.push(props);
  return <div>Layout Stub</div>;
} }));
vi.mock("../sounds_tab/sample/index.js", () => ({
  default: () => (
    <fieldset>
      <legend>Built-in Samples</legend>
      <div>Sample Stub</div>
    </fieldset>
  ),
}));
vi.mock("../midi_tab/index.js", () => ({ default: () => <div>MIDI In Stub</div> }));
vi.mock("../midi_tab/midioutputs.js", () => ({ default: () => <div>MIDI Out Stub</div> }));

const baseProps = {
  onLoadBuiltinPreset: () => {},
  settings: {},
  onChange: () => {},
  onAtomicChange: () => {},
  onImport: () => {},
  importCount: 0,
  onLoadCustomPreset: () => {},
  onClearUserPresets: () => {},
  activeSource: "",
  activePresetName: "",
  isPresetDirty: false,
  persistOnReload: false,
  setPersistOnReload: () => {},
  showActivateAudioContext: false,
  activateAudioContext: null,
  onRevertBuiltin: () => {},
  onRevertUser: () => {},
  midi: null,
  midiAccess: "none",
  midiAccessError: null,
  enableWebMidi: () => {},
  disableWebMidi: () => {},
  midiTick: 0,
  instruments: [],
  keysRef: { current: null },
  onVolumeChange: () => {},
  midiLearnActive: false,
  lumatoneRawPorts: null,
  exquisRawPorts: null,
  exquisLedStatus: null,
  snapshots: [],
  playingSnapshotId: null,
  onPlaySnapshot: () => {},
  onDeleteSnapshot: () => {},
};

describe("Settings MIDI Setup fieldset", () => {
  it("stores I/O restore independently without changing live settings", () => {
    localStorage.removeItem("hexatone_restore_io_on_reload");
    localStorage.removeItem("hexatone_restore_sound_on_reload");
    const onChange = vi.fn();
    render(<SoundsTab visible {...baseProps} onChange={onChange} />);
    const checkbox = screen.getByLabelText("Restore SOUND settings on reload");
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(localStorage.getItem("hexatone_restore_sound_on_reload")).toBe("false");
    expect(onChange).not.toHaveBeenCalled();
    localStorage.removeItem("hexatone_restore_io_on_reload");
    localStorage.removeItem("hexatone_restore_sound_on_reload");
  });
  beforeEach(() => {
    scaleMockState.props.length = 0;
  });

  it("renders always-visible Enable MIDI and Enable Sysex checkboxes", () => {
    render(<MidiTab visible {...baseProps} />);
    expect(screen.getByText("MIDI Setup")).not.toBeNull();
    expect(screen.getByLabelText("Enable MIDI")).not.toBeNull();
    expect(screen.getByLabelText("Enable Sysex")).not.toBeNull();
  });

  it("passes the selected controller to the active layout editor", () => {
    sessionStorage.setItem("hexatone_layout_collapsed", "false");
    render(<Settings {...baseProps} layoutControllerId="exquis" settings={{
      ...baseProps.settings, rSteps: 5, drSteps: 3, exquis_rsteps: 5, exquis_drsteps: 6,
    }} />);
    expect(layoutMockState.props.at(-1)).toMatchObject({ controllerId: "exquis",
      settings: { rSteps: 5, drSteps: 3, exquis_rsteps: 5, exquis_drsteps: 6 } });
  });

  it("places the FluidSynth fieldset between Samples and SuperCollider", () => {
    const { container } = render(<SoundsTab visible {...baseProps} />);
    const legends = Array.from(container.querySelectorAll("fieldset > legend")).map(
      (legend) => legend.textContent.trim(),
    );
    expect(legends.indexOf("Built-in Samples")).toBeLessThan(
      legends.indexOf("Built-in SoundFont Player"),
    );
    expect(legends.indexOf("Built-in SoundFont Player")).toBeLessThan(
      legends.indexOf("Built-in scsynth"),
    );
    expect(legends).toContain("Built-in Samples");
  });

  it("requests basic MIDI when Enable MIDI is clicked from none state", () => {
    const enableWebMidi = vi.fn();
    render(
      <MidiTab visible
        {...baseProps}
        settings={{ webmidi_enabled: false, webmidi_sysex_enabled: false }}
        enableWebMidi={enableWebMidi}
      />,
    );
    fireEvent.click(screen.getByLabelText("Enable MIDI"));
    expect(enableWebMidi).toHaveBeenCalledWith({ sysex: false });
  });

  it("hides the activate-audio-context button by default", () => {
    render(<Settings {...baseProps} />);
    expect(screen.queryByRole("button", { name: "Activate Audio Context" })).toBeNull();
  });

  it("forwards the restored screen-wake preference and its change handler to the tuning library", () => {
    const setKeepScreenAwake = vi.fn();
    render(<Settings {...baseProps} keepScreenAwake={true} setKeepScreenAwake={setKeepScreenAwake} />);
    const checkbox = screen.getByLabelText("Keep screen awake");
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(setKeepScreenAwake).toHaveBeenCalledWith(false);
  });

  it("shows an activate-audio-context button when restored audio needs activation", () => {
    const activateAudioContext = vi.fn();
    const setPersistOnReload = vi.fn();
    render(
      <Settings
        {...baseProps}
        showActivateAudioContext={true}
        activateAudioContext={activateAudioContext}
        setPersistOnReload={setPersistOnReload}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Activate Audio Context" }));
    expect(activateAudioContext).toHaveBeenCalledTimes(1);
    expect(setPersistOnReload).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Restore Tuning and Sequence on reload")).toBeNull();
  });

  it("requests sysex MIDI when Enable Sysex is clicked from basic state", () => {
    const enableWebMidi = vi.fn();
    render(
      <MidiTab visible
        {...baseProps}
        settings={{ webmidi_enabled: true, webmidi_sysex_enabled: false }}
        midiAccess="basic"
        enableWebMidi={enableWebMidi}
      />,
    );
    fireEvent.click(screen.getByLabelText("Enable Sysex"));
    expect(enableWebMidi).toHaveBeenCalledWith({ sysex: true });
  });

  it("disables WebMIDI and clears intent when Enable MIDI is unchecked", () => {
    const onChange = vi.fn();
    const disableWebMidi = vi.fn();
    render(
      <MidiTab visible
        {...baseProps}
        settings={{ webmidi_enabled: true, webmidi_sysex_enabled: true }}
        onChange={onChange}
        disableWebMidi={disableWebMidi}
      />,
    );
    fireEvent.click(screen.getByLabelText("Enable MIDI"));
    expect(onChange).toHaveBeenCalledWith("webmidi_enabled", false);
    expect(onChange).toHaveBeenCalledWith("webmidi_sysex_enabled", false);
    expect(disableWebMidi).toHaveBeenCalled();
  });

  it("fully disables WebMIDI when Enable Sysex is unchecked", () => {
    const onChange = vi.fn();
    const disableWebMidi = vi.fn();
    render(
      <MidiTab visible
        {...baseProps}
        settings={{ webmidi_enabled: true, webmidi_sysex_enabled: true }}
        onChange={onChange}
        disableWebMidi={disableWebMidi}
      />,
    );
    fireEvent.click(screen.getByLabelText("Enable Sysex"));
    expect(onChange).toHaveBeenCalledWith("webmidi_enabled", false);
    expect(onChange).toHaveBeenCalledWith("webmidi_sysex_enabled", false);
    expect(disableWebMidi).toHaveBeenCalled();
  });

  it("shows midi access errors inline", () => {
    render(<MidiTab visible {...baseProps} midiAccessError="MIDI SysEx access was not granted." />);
    expect(screen.getByText("MIDI SysEx access was not granted.")).not.toBeNull();
  });

  it("passes normalized color precedence into the Scale panel", () => {
    render(
      <Settings
        {...baseProps}
        settings={{
          scale: ["23/16", "2/1"],
          equivSteps: 2,
          spectrum_colors: true,
          auto_colors: true,
          fundamental_color: "#abcdef",
          note_colors: ["#ffffff", "#ffffff"],
          note_names: ["1/1", "23"],
          key_labels: "note_names",
        }}
      />,
    );

    const lastProps = scaleMockState.props.at(-1);
    expect(lastProps.settings.spectrum_colors).toBe(false);
    expect(lastProps.settings.auto_colors).toBe(true);
    expect(lastProps.settings.note_colors[1]).toBe("95c69b");
  });
});
