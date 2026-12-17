import { render, fireEvent, screen, waitFor } from "@testing-library/preact";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { useRef, useState } from "preact/hooks";
import Keyboard from "./index.js";
import Keys from "./keys.js";
import Colors from "../../hexatone_tab/scale/colors.js";
import useSettingsChange from "../workspace/use-settings-change.js";
import { normalizeColors } from "../persistence/normalize-settings.js";

vi.mock("./keyboard.css", () => ({}));

const keysState = vi.hoisted(() => ({
  instances: [],
}));

vi.mock("./keys.js", () => {
  class MockKeys {
    constructor(
      canvas,
      settings,
      _synth,
      _typing,
      _onLatchChange,
      _onModulationArmChange,
      onTakeSnapshot,
      _inputRuntime,
      _onFirstInteraction,
      _tuningRuntime,
      _onModulationStateChange,
      _initialModulationLibrary,
      onModWheelChange,
    ) {
      this.state = { canvas };
      this.initialSettings = settings;
      this.settings = settings;
      this.onTakeSnapshot = onTakeSnapshot;
      this.onModWheelChange = onModWheelChange;
      this.updateInputRuntime = vi.fn();
      this.updateLiveOutputState = vi.fn();
      this.updateTakeSnapshotHandler = vi.fn((handler) => {
        this.onTakeSnapshot = handler;
      });
      this.updateColors = vi.fn();
      this.syncExquisLEDs = vi.fn();
      this.scheduleImmediateGridRedraw = vi.fn();
      this.updateLabels = vi.fn();
      this.resizeHandler = vi.fn();
      this.releaseAllKeyboardNotes = vi.fn();
      this.setMidiLearnMode = vi.fn();
      this.getModulationState = vi.fn(() => null);
      this.deconstruct = vi.fn();
      keysState.instances.push(this);
    }
  }
  return { default: MockKeys };
});

const baseSettings = {
  rSteps: 1,
  drSteps: 5,
  hexSize: 60,
  rotation: 0,
  center_degree: 0,
  scale: [0, 100, 1200],
  equivSteps: 3,
  reference_degree: 0,
  fundamental: 440,
  key_labels: "no_labels",
  no_labels: true,
  note_colors: ["#ffffff"],
  spectrum_colors: false,
  fundamental_color: "#ffffff",
};

const baseProps = {
  settings: baseSettings,
  tuningRuntime: null,
  reconstructionKey: "rebuild-a",
  liveInputSettings: { midiin_device: "OFF", midiin_bend_range: "28/27" },
  liveOutputSettings: { output_sample: false, midi_device: "OFF" },
  colorSettings: {
    note_colors: ["#ffffff"],
    spectrum_colors: false,
    fundamental_color: "#ffffff",
  },
  inputRuntime: { bendRange: "28/27", wheelSemitones: 2 },
  labelSettings: { key_labels: "no_labels", no_labels: true },
  synth: {},
  active: true,
  midiLearnActive: false,
};

describe("Keyboard settings-impact boundary", () => {
  it("resends the anchored Exquis colours after preset reconstruction even with unchanged live props", () => {
    const leds = { ready: true };
    const props = { ...baseProps, exquisLedsRef: { current: leds },
      settings: { ...baseSettings, exquis_led_sync: true, midiin_anchor_note: 35,
        exquis_anchor_note: 35, center_degree: 9, rSteps: 9, drSteps: 4 } };
    const { rerender } = render(<Keyboard {...props} />);
    const first = keysState.instances.at(-1);
    expect(first.syncExquisLEDs).toHaveBeenCalledOnce();
    rerender(<Keyboard {...props} reconstructionKey="preset-reloaded" />);
    const replacement = keysState.instances.at(-1);
    expect(replacement).not.toBe(first);
    expect(replacement.initialSettings.midiin_anchor_note).toBe(35);
    expect(replacement.exquisLEDs).toBe(leds);
    expect(replacement.syncExquisLEDs).toHaveBeenCalledOnce();
  });

  beforeEach(() => {
    keysState.instances.length = 0;
    Keys.mockClear?.();
  });

  it("does not let component rerenders reset the runtime-owned canvas backing store", () => {
    const { container, rerender } = render(<Keyboard {...baseProps} />);
    const canvas = container.querySelector("canvas.keyboard");
    canvas.width = 999;
    canvas.height = 777;

    rerender(<Keyboard {...baseProps} active={false} />);

    expect(canvas.width).toBe(999);
    expect(canvas.height).toBe(777);
  });

  it("returns keyboard playing to the canvas when the sidebar closes after editing", () => {
    const { rerender } = render(<Keyboard {...baseProps} active={false} />);
    const keys = keysState.instances[0];
    keys.state.canvasInputFocused = false;
    rerender(<Keyboard {...baseProps} active />);
    expect(keys.state.canvasInputFocused).toBe(true);
    expect(keys.typing).toBe(true);
  });

  it("gives the switch to Keys and releases held keys when it turns off", () => {
    const { rerender } = render(<Keyboard {...baseProps} />);
    const keys = keysState.instances[0];
    expect(keys.keyboardPlays).toBe(true);
    keys.releaseAllKeyboardNotes.mockClear();
    rerender(<Keyboard {...baseProps} keyboardPlays={false} />);
    expect(keys.keyboardPlays).toBe(false);
    expect(keys.releaseAllKeyboardNotes).toHaveBeenCalledTimes(1);
    rerender(<Keyboard {...baseProps} keyboardPlays />);
    expect(keys.keyboardPlays).toBe(true);
    expect(keys.releaseAllKeyboardNotes).toHaveBeenCalledTimes(1);
  });

  it("updates live input runtime without reconstructing Keys", () => {
    const { rerender } = render(<Keyboard {...baseProps} />);
    const keys = keysState.instances[0];

    rerender(
      <Keyboard
        {...baseProps}
        inputRuntime={{ bendRange: "9/8", wheelSemitones: 12 }}
        liveInputSettings={{ midiin_device: "OFF", midiin_bend_range: "9/8" }}
      />,
    );

    expect(keysState.instances).toHaveLength(1);
    expect(keys.updateInputRuntime).toHaveBeenLastCalledWith(
      { bendRange: "9/8", wheelSemitones: 12 },
      { midiin_device: "OFF", midiin_bend_range: "9/8" },
    );
  });

  it("updates snapshot capture without reconstructing Keys", () => {
    const initialCapture = vi.fn();
    const loadedSequenceCapture = vi.fn();
    const { rerender } = render(<Keyboard {...baseProps} onTakeSnapshot={initialCapture} />);
    const keys = keysState.instances[0];

    rerender(<Keyboard {...baseProps} onTakeSnapshot={loadedSequenceCapture} />);

    expect(keysState.instances).toHaveLength(1);
    expect(keys.updateTakeSnapshotHandler).toHaveBeenLastCalledWith(loadedSequenceCapture);

    keys.onTakeSnapshot();
    expect(initialCapture).not.toHaveBeenCalled();
    expect(loadedSequenceCapture).toHaveBeenCalledTimes(1);
  });

  it("reconstructs Keys only when reconstructionKey changes", () => {
    const { rerender } = render(<Keyboard {...baseProps} />);
    const first = keysState.instances[0];

    rerender(
      <Keyboard
        {...baseProps}
        colorSettings={{ ...baseProps.colorSettings, fundamental_color: "#000000" }}
      />,
    );
    expect(keysState.instances).toHaveLength(1);
    expect(first.updateColors).toHaveBeenLastCalledWith({
      note_colors: ["#ffffff"],
      spectrum_colors: false,
      fundamental_color: "#000000",
    });

    rerender(<Keyboard {...baseProps} reconstructionKey="rebuild-b" />);
    expect(first.deconstruct).toHaveBeenCalledTimes(1);
    expect(keysState.instances).toHaveLength(2);
  });

  it("hands sounding arpeggio voices to a new tuning surface and releases them on unmount", () => {
    const { rerender, unmount } = render(<Keyboard {...baseProps} />);
    const first = keysState.instances[0];
    const voice = { noteOff: vi.fn(), _snapshotReleaseVelocity: 64 };
    const owners = new Map([[voice, "gesture"]]);
    first._snapshotHexes = [voice];
    first._soundingSnapshotHexes = new Set([voice]);
    first._snapshotGestureVoices = new Map([["gesture", new Set([voice])]]);
    first._snapshotVoiceOwners = owners;
    first._snapshotCoordSeed = 7;
    first.deconstruct.mockImplementation(() => {
      expect(first._snapshotHexes).toEqual([]);
      expect(first._soundingSnapshotHexes.size).toBe(0);
    });
    rerender(<Keyboard {...baseProps} reconstructionKey="new-tuning" />);
    const next = keysState.instances[1];
    expect(next._snapshotHexes).toEqual([voice]);
    expect(next._snapshotVoiceOwners).toBe(owners);
    expect(next._snapshotGestureVoices.get("gesture").has(voice)).toBe(true);
    expect(next._snapshotCoordSeed).toBe(7);
    expect(voice.noteOff).not.toHaveBeenCalled();
    unmount();
    expect(voice.noteOff).toHaveBeenCalledOnce();
  });

  it("constructs Keys with normalized color settings on first mount", () => {
    render(
      <Keyboard
        {...baseProps}
        settings={{ ...baseProps.settings, spectrum_colors: true }}
        colorSettings={{
          note_colors: ["#95c69b"],
          spectrum_colors: false,
          fundamental_color: "#000000",
        }}
      />,
    );

    expect(keysState.instances[0].initialSettings.spectrum_colors).toBe(false);
    expect(keysState.instances[0].initialSettings.note_colors).toEqual(["#95c69b"]);
    expect(keysState.instances[0].initialSettings.fundamental_color).toBe("#000000");
  });

  it("forwards the live Mod Wheel callback to Keys", () => {
    const onModWheelChange = vi.fn();
    render(<Keyboard {...baseProps} onModWheelChange={onModWheelChange} />);

    expect(keysState.instances[0].onModWheelChange).toBe(onModWheelChange);
  });

  it("repaints the keyboard when Spectrum is selected from the color mode selector", async () => {
    const Harness = () => {
      const [settings, setSettings] = useState({
        ...baseSettings,
        spectrum_colors: false,
        auto_colors: false,
        fundamental_color: "#ffdbe8",
        note_colors: ["#ffffff", "#eeeeee", "#dddddd"],
        scale: ["100.", "200.", "1200."],
        note_names: ["A", "B", "C"],
        key_labels: "no_labels",
      });
      const keysRef = useRef(null);
      const { onChange, onAtomicChange } = useSettingsChange(settings, setSettings, {
        midi: null,
        setMidiLearnActive: vi.fn(),
        setHakenPedalLearnActive: vi.fn(),
        keysRef,
        setLatch: vi.fn(),
        bumpImportCount: vi.fn(),
        onUserScaleEdit: vi.fn(),
      });
      const colorSettings = normalizeColors(settings);
      return (
        <>
          <Keyboard
            {...baseProps}
            settings={baseSettings}
            colorSettings={colorSettings}
            onKeysReady={(keys) => {
              keysRef.current = keys;
            }}
          />
          <Colors
            settings={{ ...settings, ...colorSettings }}
            rawSettings={settings}
            onChange={onChange}
            onAtomicChange={onAtomicChange}
          />
        </>
      );
    };

    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Key Colours"), { target: { value: "spectrum" } });

    await waitFor(() => {
      expect(keysState.instances[0].updateColors).toHaveBeenCalled();
    });

    expect(keysState.instances[0].updateColors.mock.calls.at(-1)[0]).toMatchObject({
      spectrum_colors: true,
      fundamental_color: "ffdbe8",
    });
    expect(keysState.instances[0].scheduleImmediateGridRedraw).toHaveBeenCalled();
  });
});
