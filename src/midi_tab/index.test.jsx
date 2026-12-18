import { fireEvent, render, screen } from "@testing-library/preact";
import { onTestFinished } from "vitest";
import MIDIio from "./index.js";
import { deactivateLinnstrumentUserFirmware } from "../shared/controllers/linnstrument-user-firmware.js";
import { saveAnchor } from "../shared/input/controller-anchor.js";

vi.mock("../shared/input/controller-anchor.js", async importOriginal => ({
  ...await importOriginal(),
  saveControllerPref: vi.fn(),
  saveAnchor: vi.fn(),
}));

vi.mock("../shared/controllers/linnstrument-user-firmware.js", () => ({
  deactivateLinnstrumentUserFirmware: vi.fn(),
  isLinnstrumentUserFirmwareEligible: ({
    controllerId,
    scaleMode,
    midiPassthrough,
    midiinDevice,
  }) =>
    controllerId === "linnstrument" &&
    !scaleMode &&
    !midiPassthrough &&
    !!midiinDevice &&
    midiinDevice !== "OFF",
}));

const makeProps = (settings = {}) => ({
  settings: {
    midiin_device: "input-1",
    midiin_controller_override: "linnstrument",
    midiin_mapping_target: "hex_layout",
    midi_passthrough: false,
    midiin_mpe_input: false,
    midiin_steps_per_channel: 0,
    midiin_bend_range: "28/27",
    midi_wheel_semitones: 2,
    wheel_to_recent: false,
    linnstrument_led_sync: true,
    linnstrument_channel_allocation: "single_channel",
    ...settings,
  },
  onChange: vi.fn(),
  midi: {
    inputs: new Map([["input-1", { id: "input-1", name: "Roger Linn Design LinnStrument 128" }]]),
    outputs: new Map(),
  },
  midiAccess: "basic",
  keysRef: { current: {} },
  linnstrumentRawPorts: { output: { id: "out-1" } },
  enableWebMidi: vi.fn(),
  disableWebMidi: vi.fn(),
  onVolumeChange: vi.fn(),
  midiLearnActive: false,
  onAnchorLearn: vi.fn(),
  hakenPedalLearnActive: false,
  onTakeSnapshot: vi.fn(),
  lumatoneRawPorts: null,
  exquisRawPorts: null,
});

// Detailed-control tests explicitly opt into the expanded fieldset.
beforeEach(() => sessionStorage.setItem("hexatone_midi_input_collapsed", "false"));
afterEach(() => sessionStorage.removeItem("hexatone_midi_input_collapsed"));

it("persists typed Exquis anchor edits in the controller store and active preset field", () => {
  const props = makeProps({ midiin_controller_override: "exquis", midiin_anchor_note: 30 });
  props.midi.inputs = new Map([["input-1", { id: "input-1", name: "Exquis" }]]);
  const view = render(<MIDIio {...props} />);
  const anchor = view.container.querySelector('input[name="midiin_anchor_note"]');
  fireEvent.input(anchor, { target: { value: "17" } });
  fireEvent.blur(anchor);
  expect(saveAnchor).toHaveBeenCalledWith(expect.objectContaining({ id: "exquis" }), 17, props.settings);
  expect(props.onChange).toHaveBeenCalledWith("midiin_anchor_note", 17);
  expect(props.onChange).toHaveBeenCalledWith("exquis_anchor_note", 17);
  expect(sessionStorage.getItem("midiin_anchor_note")).toBe("17");
});

it.each(["exquis", "lumatone"])("Enter resends an unchanged %s anchor", (controller) => {
  const props = makeProps({ midiin_controller_override: controller, midiin_anchor_note: 35 });
  const keys = {
    inputRuntime: {},
    updateInputRuntime: vi.fn(),
    syncExquisLEDs: vi.fn(),
    syncLumatoneLEDs: vi.fn(),
  };
  props.keysRef.current = keys;
  const view = render(<MIDIio {...props} />);
  const anchor = view.container.querySelector('input[name="midiin_anchor_note"]');
  anchor.focus();
  fireEvent.keyDown(anchor, { key: "Enter" });
  expect(keys.updateInputRuntime).toHaveBeenCalledWith(keys.inputRuntime, { midiin_anchor_note: 35 });
  expect(controller === "exquis" ? keys.syncExquisLEDs : keys.syncLumatoneLEDs).toHaveBeenCalledOnce();
});

it("defaults MIDI Input to collapsed on a fresh load", () => {
  sessionStorage.removeItem("hexatone_midi_input_collapsed");
  render(<MIDIio {...makeProps()} />);
  expect(screen.getByRole("button", { name: "Show MIDI Input settings" }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByLabelText("Input Port")).toBeTruthy();
  expect(screen.queryByLabelText("Reverse Bend Direction")).toBeNull();
});

it("collapses MIDI Input to its port, geometry feedback and input mode, retaining the choice on remount", () => {
  const storageKey = "hexatone_midi_input_collapsed";
  const previous = sessionStorage.getItem(storageKey);
  sessionStorage.setItem(storageKey, "false");
  onTestFinished(() => {
    if (previous == null) sessionStorage.removeItem(storageKey);
    else sessionStorage.setItem(storageKey, previous);
  });
  const props = makeProps({ midiin_controller_override: "lumatone", wheel_to_recent: true });
  const view = render(<MIDIio {...props} />);
  expect(screen.getByLabelText("Pitch Wheel Handoff Portamento")).toBeTruthy();
  const feedback = view.container.querySelector("label.settings-form__feedback");
  expect(feedback).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hide MIDI Input settings" }));
  expect(screen.getByRole("button", { name: "Show MIDI Input settings" }).getAttribute("aria-expanded")).toBe("false");
  for (const label of ["Input Port", "Controller Geometry", "Input Mode"]) {
    expect(screen.getByRole("combobox", { name: label })).toBeTruthy();
  }
  expect(view.container.contains(feedback)).toBe(true);
  expect(view.container.querySelector('input[name="midiin_anchor_note"]')).not.toBeNull();
  expect(screen.getByLabelText("Sequential mode (bypass 2D geometry)")).toBeTruthy();
  fireEvent.click(screen.getByText("Learn").closest("button"));
  expect(props.onChange).toHaveBeenCalledWith("midiLearnAnchor", true);
  expect(screen.queryByLabelText("Pitch Wheel Handoff Portamento")).toBeNull();
  fireEvent.change(screen.getByLabelText("Input Mode"), { target: { value: "scale" } });
  expect(props.onChange).toHaveBeenCalledWith("midiin_mapping_target", "scale");
  view.unmount();
  render(<MIDIio {...props} />);
  expect(screen.queryByLabelText("Pitch Wheel Handoff Portamento")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show MIDI Input settings" }));
  expect(screen.getByLabelText("Pitch Wheel Handoff Portamento")).toBeTruthy();
  expect(sessionStorage.getItem(storageKey)).toBe("false");
});

it.each([
  ["lumatone", "hex_layout", true, true],
  ["generic", "hex_layout", true, false],
  ["generic", "scale", true, false],
  ["hakenaudio", "scale", false, false],
  ["lumatone", "scale", false, false],
])("preserves collapsed controller visibility for %s in %s", (controller, mode, anchor, sequential) => {
  const storageKey = "hexatone_midi_input_collapsed";
  const previous = sessionStorage.getItem(storageKey);
  sessionStorage.setItem(storageKey, "true");
  onTestFinished(() => {
    if (previous == null) sessionStorage.removeItem(storageKey);
    else sessionStorage.setItem(storageKey, previous);
  });
  const props = makeProps({ midiin_controller_override: controller, midiin_mapping_target: mode });
  const view = render(<MIDIio {...props} />);
  expect(!!view.container.querySelector('input[name="midiin_anchor_note"]')).toBe(anchor);
  expect(!!screen.queryByLabelText("Sequential mode (bypass 2D geometry)")).toBe(sequential);
  expect(screen.queryByText("2D geometry is bypassed")).toBeNull();
  expect(screen.queryByLabelText("Reverse Bend Direction")).toBeNull();
});

it("defaults wheel handoff portamento to on at 60 ms", () => {
  const props = makeProps({
    midiin_controller_override: "lumatone",
    wheel_to_recent: true,
  });
  render(<MIDIio {...props} />);
  expect(screen.getByLabelText("Pitch Wheel Handoff Portamento").checked).toBe(true);
  const slider = screen.getByRole("slider", { name: "Pitch Wheel Portamento Time" });
  expect(slider.getAttribute("aria-valuenow")).toBe("60");
  expect(slider.getAttribute("aria-valuemax")).toBe("500");
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(props.onChange).toHaveBeenCalledWith("wheel_portamento_time", 61);
  fireEvent.click(screen.getByLabelText("Pitch Wheel Handoff Portamento"));
  expect(props.onChange).toHaveBeenCalledWith("wheel_portamento", false);
});

it.each([
  { midiin_controller_override: "generic_mpe", midiin_mpe_input: true },
  { wheel_to_recent: false },
])("hides wheel portamento outside non-MPE most-recent wheel mode (%j)", (settings) => {
  render(
    <MIDIio
      {...makeProps({ midiin_controller_override: "lumatone", wheel_to_recent: true, ...settings })}
    />,
  );
  expect(screen.queryByLabelText("Pitch Wheel Handoff Portamento")).toBeNull();
});

it("shows Lumatone timbre source defaults and saves foot selection", () => {
  const props = makeProps({ midiin_controller_override: "lumatone" });
  render(<MIDIio {...props} />);
  expect(screen.getByLabelText("Mod Wheel → Timbre").checked).toBe(true);
  const foot = screen.getByLabelText("Foot Controller → Timbre");
  expect(foot.checked).toBe(false);
  fireEvent.click(foot);
  expect(props.onChange).toHaveBeenCalledWith("lumatone_foot_timbre", true);
  expect(localStorage.getItem("lumatone_foot_timbre")).toBe("true");
});

describe("MIDIio LinnStrument controller selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps UF active when switching from manual LinnStrument to Auto Detect on a detected LinnStrument", () => {
    const props = makeProps();
    render(<MIDIio {...props} />);

    fireEvent.change(screen.getByLabelText("Controller Geometry"), {
      target: { value: "auto" },
    });

    expect(deactivateLinnstrumentUserFirmware).not.toHaveBeenCalled();
    expect(props.onChange).toHaveBeenCalledWith("midiin_controller_override", "auto");
  });

  it("deactivates UF when switching from LinnStrument to a non-LinnStrument geometry", () => {
    const props = makeProps();
    render(<MIDIio {...props} />);

    fireEvent.change(screen.getByLabelText("Controller Geometry"), {
      target: { value: "generic" },
    });

    expect(deactivateLinnstrumentUserFirmware).toHaveBeenCalledTimes(1);
    expect(props.onChange).toHaveBeenCalledWith("midiin_controller_override", "generic");
  });

  it("offers Haken Continuum as a manual controller geometry option", () => {
    const props = makeProps();
    render(<MIDIio {...props} />);

    expect(screen.getByRole("option", { name: "Haken Continuum" })).toBeTruthy();
  });

  it("offers Generic MPE as a manual controller geometry option", () => {
    const props = makeProps();
    render(<MIDIio {...props} />);

    expect(screen.getByRole("option", { name: "Generic MPE" })).toBeTruthy();
  });

  it("offers the LinnStrument MPE toggle only in Nearest Scale Degree", () => {
    const props = makeProps({
      midiin_controller_override: "linnstrument",
      midiin_mpe_input: false,
    });

    const view = render(<MIDIio {...props} />);
    expect(screen.queryByRole("checkbox", { name: "Enable MPE Input" })).toBeNull();

    view.rerender(<MIDIio {...props} settings={{ ...props.settings, midi_passthrough: true }} />);
    expect(screen.queryByLabelText("Enable MPE Input")).toBeNull();

    view.rerender(<MIDIio {...props} settings={{ ...props.settings, midiin_mapping_target: "scale" }} />);
    expect(screen.getByRole("checkbox", { name: "Enable MPE Input" })).toBeTruthy();
  });

  it("shows controller registry text when a known controller geometry is auto-detected", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
    });
    render(<MIDIio {...props} />);

    expect(screen.getByText("Roger Linn Design LinnStrument")).toBeTruthy();
    expect(
      screen.getByText(/Hexatone activates User Firmware Mode to colour pads and assign geometry/),
    ).toBeTruthy();
    expect(screen.queryByText("Detected: Roger Linn Design LinnStrument")).toBeNull();
  });

  it("does not show auto-detect status text when no known controller geometry is recognised", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.queryByText("No known geometry detected")).toBeNull();
    expect(screen.queryByText("Waiting for MIDI input")).toBeNull();
  });

  it("keeps the same controller registry text visible in nearest-scale input mode", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
      midiin_mapping_target: "scale",
    });

    render(<MIDIio {...props} />);

    expect(screen.getByText("Roger Linn Design LinnStrument")).toBeTruthy();
    expect(
      screen.getByText(/Hexatone activates User Firmware Mode to colour pads and assign geometry/),
    ).toBeTruthy();
  });

  it("constrains Haken Continuum MPE member-channel selectors to 2-14", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mpe_input: false,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    const selects = screen.getAllByLabelText(/Member Channel/);
    const option14 = screen.getAllByRole("option", { name: "14" });
    expect(selects).toHaveLength(2);
    expect(option14.length).toBeGreaterThan(0);
    expect(screen.queryByRole("option", { name: "15" })).toBeNull();
    expect(screen.queryByRole("option", { name: "16" })).toBeNull();
  });

  it("hides the MPE toggle for Haken Continuum while keeping member-channel controls visible", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mpe_input: false,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.queryByRole("checkbox", { name: "Enable MPE Input" })).toBeNull();
    expect(screen.getAllByLabelText(/Member Channel/)).toHaveLength(2);
  });

  it("shows Continuum nearest-scale follow-scale controls and hides generic bend controls", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mapping_target: "scale",
      midiin_mpe_input: true,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByText("X Glide Shaping")).toBeTruthy();
    expect(screen.queryByText("Pitch Bending Scale Factor")).toBeNull();
    expect(screen.queryByLabelText("Pitch Bending Interval (ratio/cents)")).toBeNull();
    expect(screen.queryByLabelText("Reverse Bend Direction")).toBeNull();
  });

  it("shows a default 96-semitone incoming MPE bend range for Haken Continuum", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mapping_target: "scale",
      midiin_mpe_input: true,
      midiin_scale_bend_range: undefined,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByLabelText("MPE Pitch Bend Range").value).toBe("96");
  });

  it("accepts zero for the Haken master MPE pitch-bend range", () => {
    const props = makeProps({ midiin_controller_override: "hakenaudio",
      midiin_mapping_target: "scale", midiin_mpe_input: true, midiin_scale_bend_range: 96 });
    props.midi = { inputs: new Map([["input-1", { id: "input-1", name: "UM-ONE" }]]), outputs: new Map() };
    render(<MIDIio {...props} />);
    const input = screen.getByLabelText("MPE Pitch Bend Range");
    fireEvent.input(input, { target: { value: "0" } });
    fireEvent.blur(input);
    expect(props.onChange).toHaveBeenCalledWith("midiin_scale_bend_range", 0);
    expect(sessionStorage.getItem("midiin_scale_bend_range")).toBe("0");
  });

  it("keeps the shared Continuum performance controls visible in Rastered Notes mode", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mapping_target: "scale",
      midiin_mpe_input: true,
      hakenaudio_x_glide_mode: "raster_to_notes",
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByText("Pressure → Velocity")).toBeTruthy();
    expect(screen.getByText("Minimum Note Duration")).toBeTruthy();
    expect(screen.getByText("Minimum Retrigger Interval")).toBeTruthy();
    expect(screen.getByText("Raster Stability")).toBeTruthy();
    expect(screen.queryByText("Pitch Bending Scale Factor")).toBeNull();
    expect(screen.getByText("X Glide Shaping")).toBeTruthy();
  });

  it("shows Continuum Rastered Notes controls in geometry-aware hex layout as well as scale mode", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mapping_target: "hex_layout",
      midiin_mpe_input: true,
      midi_passthrough: false,
      hakenaudio_x_glide_mode: "raster_to_notes",
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByText("Pressure → Velocity")).toBeTruthy();
    expect(screen.getByText("Minimum Note Duration")).toBeTruthy();
    expect(screen.getByText("Minimum Retrigger Interval")).toBeTruthy();
    expect(screen.getByText("Raster Stability")).toBeTruthy();
  });

  it("hides the generic 2D geometry status line for Haken Continuum", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mapping_target: "hex_layout",
      midiin_mpe_input: true,
      hakenaudio_x_glide_mode: "pitch_bending",
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.queryByText("always active")).toBeNull();
    expect(screen.queryByText("2D Geometry")).toBeNull();
    expect(screen.queryByLabelText("Sequential mode (bypass 2D geometry)")).toBeNull();
    expect(screen.queryByText("Pitch Bending Scale Factor")).toBeNull();
    expect(screen.getByText("X Glide Shaping")).toBeTruthy();
    expect(screen.getByText("Pressure → Velocity")).toBeTruthy();
    expect(screen.getByText("Minimum Note Duration")).toBeTruthy();
  });

  it("shows CC67 as the default Continuum glide flip pedal and resets to it", () => {
    const props = makeProps({
      midiin_controller_override: "hakenaudio",
      midiin_mapping_target: "hex_layout",
      midiin_mpe_input: true,
      hakenaudio_glide_flip_cc: 74,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Haken Audio Continuum" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByText("CC 74")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    expect(props.onChange).toHaveBeenCalledWith("hakenaudio_glide_flip_cc", 67);
  });

  it("offers manager and member channel controls for undetected controllers when MPE input is enabled", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
      midiin_mpe_input: true,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByLabelText("Manager Channel")).toBeTruthy();
    const memberSelects = screen.getAllByLabelText(/Member Channel/);
    expect(memberSelects).toHaveLength(2);
    expect(screen.getByDisplayValue("Channel 1")).toBeTruthy();
    expect(screen.getByDisplayValue("2")).toBeTruthy();
    expect(screen.getByDisplayValue("8")).toBeTruthy();
    expect(screen.getByLabelText("MPE Pitch Bend Range")).toBeTruthy();
    expect(screen.getByDisplayValue("48")).toBeTruthy();
    expect(screen.getByText(/Anchor Key → Central Degree/)).toBeTruthy();
    expect(screen.queryByTitle("Single-channel controller (ch 1)")).toBeNull();
  });

  it("shows Pitch Wheel → Most Recent Note with the unknown-controller options when MPE input is off", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
      midiin_mpe_input: false,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByRole("checkbox", { name: "Pitch Wheel → Most Recent Note" })).toBeTruthy();
  });

  it("keeps the unknown-controller anchor row highlighted as the center degree row in MIDI to Hex Layout", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
      midiin_mapping_target: "hex_layout",
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    const { container } = render(<MIDIio {...props} />);
    const label = Array.from(container.querySelectorAll("label")).find((node) =>
      node.textContent?.includes("Anchor Key → Central Degree"),
    );

    expect(label?.classList.contains("center-degree-row")).toBe(true);
    expect(label?.classList.contains("center-degree-label")).toBe(true);
  });

  it("hides the unknown-controller anchor channel field when MPE input is enabled in MIDI to Hex Layout", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
      midiin_mapping_target: "hex_layout",
      midiin_mpe_input: true,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(
      screen.queryByTitle("MIDI channel of anchor note (other channels shift by stepsPerChannel)"),
    ).toBeNull();
  });

  it("reseeds unknown-controller MPE defaults to member channels 2-8 when enabling from the generic 2-15 session default", () => {
    const props = makeProps({
      midiin_controller_override: "auto",
      midiin_mpe_input: false,
      midiin_mpe_lo_ch: 2,
      midiin_mpe_hi_ch: 15,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    fireEvent.click(screen.getByRole("checkbox", { name: "Enable MPE Input" }));

    expect(props.onChange).toHaveBeenCalledWith("midiin_mpe_input", true);
    expect(props.onChange).toHaveBeenCalledWith("midiin_mpe_hi_ch", 8);
  });

  it("keeps Controller Geometry visible in nearest-scale input mode", () => {
    const props = makeProps({
      midiin_mapping_target: "scale",
    });

    render(<MIDIio {...props} />);

    expect(screen.getByLabelText("Controller Geometry")).toBeTruthy();
  });

  it("renders Generic Keyboard from its dedicated controller module", () => {
    const props = makeProps({
      midiin_controller_override: "generic",
      midiin_anchor_channel: 7,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByText("2D geometry is bypassed")).toBeTruthy();
    const channelInput = screen.getByTitle("MIDI channel of anchor key (1-16)");
    expect(channelInput.value).toBe("7");

    fireEvent.input(channelInput, { target: { value: "9" } });
    fireEvent.blur(channelInput);
    expect(props.onChange).toHaveBeenCalledWith("midiin_anchor_channel", 9);
  });

  it("renders Generic MPE from the generic controller module with MPE controls", () => {
    const props = makeProps({
      midiin_controller_override: "generic_mpe",
      midiin_mapping_target: "scale",
      midiin_mpe_input: true,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "USB MIDI Interface" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByText(/Anchor Key → Central Degree/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Enable MPE Input" })).toBeNull();
    expect(screen.queryByTitle(/MIDI channel of anchor key/i)).toBeNull();
    expect(screen.queryByTitle("Single-channel controller (ch 1)")).toBeNull();
    expect(screen.queryByLabelText("Tolerance (cents)")).toBeNull();
    expect(screen.queryByLabelText("Out of tolerance")).toBeNull();
    expect(screen.getByLabelText("MPE Pitch Bend Range")).toBeTruthy();
  });

  it("renders Tonal Plexus from its dedicated controller module", () => {
    const props = makeProps({
      midiin_controller_override: "tonalplexus",
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Tonal Plexus" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(screen.getByLabelText("Tonal Plexus Mode")).toBeTruthy();
    expect(screen.getByRole("option", { name: "41 notes per block" })).toBeTruthy();
  });

  it("shows a channel-only central-degree anchor control for Lumatone bypass mode", () => {
    const props = makeProps({
      midiin_controller_override: "lumatone",
      midi_passthrough: true,
      midiin_anchor_note: 60,
      midiin_anchor_channel: 4,
      midiin_steps_per_channel: null,
      midiin_channel_legacy: false,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Lumatone" }]]),
      outputs: new Map(),
    };

    const { container } = render(<MIDIio {...props} />);
    const label = Array.from(container.querySelectorAll("label")).find((node) =>
      node.textContent?.includes("Anchor Channel"),
    );

    expect(label).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Learn" })).toBeNull();
    expect(screen.getByText("MIDI Note 60 plays Central Degree (0)")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Channel Transposition" }).value).toBe("equave");
  });

  it("sets equave transposition and direct channels when enabling Lumatone bypass", () => {
    const props = makeProps({ midiin_controller_override: "lumatone" });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Lumatone" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);
    fireEvent.click(screen.getByLabelText("Sequential mode (bypass 2D geometry)"));

    expect(props.onChange).toHaveBeenCalledWith("midiin_steps_per_channel", null);
    expect(props.onChange).toHaveBeenCalledWith("midiin_channel_legacy", false);
  });

  it("renders Lumatone LED controls from its dedicated controller module", () => {
    const props = makeProps({
      midiin_controller_override: "lumatone",
      midi_passthrough: false,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Lumatone" }]]),
      outputs: new Map(),
    };
    props.lumatoneRawPorts = { output: { id: "lumatone-out", name: "Lumatone MIDI" } };
    props.midiAccess = "sysex";
    props.lumatoneFirmwareVersion = "1.5.0";

    const { rerender } = render(<MIDIio {...props} />);
    expect(screen.getByText("Lumatone (1.5.0)")).toBeTruthy();
    expect(screen.getByText("Lumatone MIDI")).toBeTruthy();
    expect(screen.queryByText("Lumatone MIDI (1.5.0)")).toBeNull();
    rerender(<MIDIio {...props} lumatoneFirmwareVersion={null} />);
    expect(screen.queryByText("Lumatone (1.5.0)")).toBeNull();

    expect(screen.getByText("Send Blank Layout")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send Layout and Colours" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Automatically Send Layout and Colours/ })).toBeTruthy();
  });

  it.each(["2.9.9", "3.0.0"])("displays detected Exquis firmware %s instead of the manufacturer", (firmwareVersion) => {
    const props = makeProps({ midiin_controller_override: "exquis", midi_passthrough: false });
    props.midi = { inputs: new Map([["input-1", { id: "input-1", name: "Exquis" }]]), outputs: new Map() };
    props.exquisLedStatus = { ok: firmwareVersion.startsWith("3"), firmwareVersion };
    const { rerender } = render(<MIDIio {...props} />);
    expect(screen.getByText(`Exquis (${firmwareVersion})`)).toBeTruthy();
    expect(screen.queryByText("Exquis (Intuitive Instruments)")).toBeNull();
    rerender(<MIDIio {...props} exquisLedStatus={null} />);
    expect(screen.queryByText(`Exquis (${firmwareVersion})`)).toBeNull();
  });

  it("renders Exquis LED controls from its dedicated controller module", () => {
    const props = makeProps({
      midiin_controller_override: "exquis",
      midi_passthrough: false,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Exquis" }]]),
      outputs: new Map(),
    };
    props.exquisRawPorts = { output: { id: "exquis-out", name: "Exquis MIDI" } };
    props.midiAccess = "sysex";

    render(<MIDIio {...props} />);

    expect(screen.getByText("LED Brightness")).toBeTruthy();
    expect(screen.getByText("LED Saturation")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Auto Send Colours/ })).toBeTruthy();
  });

  it("shows the alternate Exquis description in nearest-scale mode", () => {
    const props = makeProps({
      midiin_controller_override: "exquis",
      midiin_mapping_target: "scale",
      midiin_mpe_input: true,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Exquis" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(
      screen.getByText(/User may choose Exquis Layout and MPE\/Polytouch mode manually/),
    ).toBeTruthy();
    expect(screen.queryByText(/Hexatone maps layout, colours, and toggles MPE mode/)).toBeNull();
  });

  it.each([true, false])("hides the Exquis arpeggiator in nearest-scale mode with MPE=%s", mpe => {
    const props = makeProps({ midiin_controller_override: "exquis", midiin_mapping_target: "scale",
      midiin_mpe_input: mpe, wheel_to_recent: false });
    render(<MIDIio {...props} />);
    expect(screen.queryByLabelText("Arpeggiator")).toBeNull();
    expect(!!screen.queryByLabelText("MPE Pitch Bend Range")).toBe(mpe);
    expect(!!screen.queryByLabelText("Custom Pitch Bending Interval")).toBe(mpe);
    expect(screen.queryByText("Pitch Bending Interval (ratio/cents)")).toBeNull();
    expect(!!screen.queryByRole("checkbox", { name: "Bypass Bend" })).toBe(mpe);
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable MPE Input" }));
    expect(props.onChange).toHaveBeenCalledWith("midiin_mpe_input", !mpe);
    expect(props.onChange).not.toHaveBeenCalledWith("midiin_mapping_target", expect.anything());
  });

  it.each([true, false])("shows the Exquis arpeggiator in 2D only with MPE=%s", mpe => {
    render(<MIDIio {...makeProps({ midiin_controller_override: "exquis", midiin_mpe_input: mpe })} />);
    expect(!!screen.queryByLabelText("Arpeggiator")).toBe(mpe);
    expect(!!screen.queryByLabelText("MPE Pitch Bend Range")).toBe(mpe);
    expect(!!screen.queryByLabelText("Custom Pitch Bending Interval")).toBe(mpe);
    expect(screen.queryByText("Pitch Bending Interval (ratio/cents)")).toBeNull();
  });

  it("offers a custom interval beside the MPE range in LinnStrument bypass", () => {
    const props = makeProps({ midiin_controller_override: "linnstrument", midi_passthrough: true,
      midiin_mpe_input: true, linnstrument_channel_allocation: "channel_per_note" });
    const { rerender } = render(<MIDIio {...props} />);
    expect(screen.queryByText("Pitch Bending Interval (ratio/cents)")).toBeNull();
    fireEvent.click(screen.getByLabelText("Custom Pitch Bending Interval"));
    expect(props.onChange).toHaveBeenCalledWith("midiin_custom_bend_interval", true);
    rerender(<MIDIio {...props} settings={{ ...props.settings, midiin_custom_bend_interval: true }} />);
    expect(screen.getByText("Pitch Bending Interval (ratio/cents)")).toBeTruthy();
  });

  it("shows the requested bypass state while the physical key-release gate is pending", () => {
    const props = makeProps({ midiin_controller_override: "exquis", midiin_mpe_input: true,
      midi_passthrough: false });
    render(<MIDIio {...props} exquisPendingSettings={{ midi_passthrough: true }} />);
    const checkbox = screen.getByRole("checkbox", { name: /Sequential mode/ });
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(props.onChange).toHaveBeenCalledWith("midi_passthrough", false);
  });

  it("changes bend bypass without changing input mode or MPE processing", () => {
    const props = makeProps({ midiin_controller_override: "generic_mpe", midiin_mpe_input: true });
    render(<MIDIio {...props} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Bypass Bend" }));
    expect(props.onChange).toHaveBeenCalledWith("midiin_bend_bypass", true);
    expect(props.onChange).not.toHaveBeenCalledWith("midiin_mpe_input", expect.anything());
    expect(props.onChange).not.toHaveBeenCalledWith("midiin_mapping_target", expect.anything());
  });

  it("shows the alternate Exquis description in sequential mode", () => {
    const props = makeProps({
      midiin_controller_override: "exquis",
      midiin_mapping_target: "hex_layout",
      midi_passthrough: true,
      midiin_mpe_input: true,
    });
    props.midi = {
      inputs: new Map([["input-1", { id: "input-1", name: "Exquis" }]]),
      outputs: new Map(),
    };

    render(<MIDIio {...props} />);

    expect(
      screen.getByText(/User may choose Exquis Layout and MPE\/Polytouch mode manually/),
    ).toBeTruthy();
    expect(screen.queryByText(/Hexatone maps layout, colours, and toggles MPE mode/)).toBeNull();
    expect(screen.queryByLabelText("Arpeggiator")).toBeNull();
  });
});

it.each([
  ["lumatone", "Lumatone", "Lumatone Control Port", "lumatoneRawPorts", "lumatone_out_port"],
  ["exquis", "Exquis", "Exquis Control Port", "exquisRawPorts", "exquis_out_port"],
  ["linnstrument", "Roger Linn Design LinnStrument 128", "LinnStrument Control Port", "linnstrumentRawPorts", "linnstrument_out_port"],
  ["hakenaudio", "Continuum", "Continuum Control Port", "hakenRawPorts", "hakenaudio_out_port"],
])("shows the %s control port right below the controller description, and lets it be changed", (id, name, label, portsProp, key) => {
  const props = makeProps({ midiin_controller_override: id });
  props.midi.inputs = new Map([["input-1", { id: "input-1", name }]]);
  props.midi.outputs = new Map([["detected", { id: "detected", name: "Detected Out" }], ["other-out", { id: "other-out", name: "Other Out" }]]);
  props[portsProp] = { output: { id: "detected", name: "Detected Out" } };
  sessionStorage.removeItem(key);
  const view = render(<MIDIio {...props} />);
  const port = screen.getByText(label);
  const description = view.container.querySelector(".settings-form__description-value").closest("label");
  expect(description.nextElementSibling).toBe(port.closest("label"));
  expect(port.closest("label").textContent).toContain("Detected Out");
  fireEvent.click(port);
  fireEvent.change(screen.getByDisplayValue("Auto detect"), { target: { value: "other-out" } });
  expect(props.onChange).toHaveBeenCalledWith(key, "other-out");
  expect(sessionStorage.getItem(key)).toBe("other-out");
  sessionStorage.removeItem(key);
});

it.each([
  [false, "active"],
  [true, "disabled"],
])("keeps the LinnStrument control port and User Firmware Mode status below the description (bypass %s)", (passthrough, status) => {
  const props = makeProps({ midiin_controller_override: "linnstrument", midi_passthrough: passthrough });
  props.midi.inputs = new Map([["input-1", { id: "input-1", name: "Roger Linn Design LinnStrument 128" }]]);
  props.midi.outputs = new Map([["detected", { id: "detected", name: "Detected Out" }]]);
  props.linnstrumentRawPorts = { output: { id: "detected", name: "Detected Out" } };
  render(<MIDIio {...props} />);
  const port = screen.getByText("LinnStrument Control Port").closest("label");
  const statusRow = screen.getByText("User Firmware Mode").closest("label");
  expect(port.nextElementSibling).toBe(statusRow);
  expect(statusRow.textContent).toContain(status);
  expect(screen.getAllByText("User Firmware Mode")).toHaveLength(1);
});

it("defaults LinnStrument bypass to Channel Per Note even with an old disabled MPE flag", () => {
  const props = makeProps({ midiin_controller_override: "linnstrument", midi_passthrough: true,
    linnstrument_channel_allocation: undefined, midiin_mpe_input: false });
  render(<MIDIio {...props} />);
  expect(screen.getByLabelText("Channel Allocation").value).toBe("channel_per_note");
  expect(screen.getByLabelText("MPE Pitch Bend Range")).toBeTruthy();
});

it("shows the LinnStrument MPE zone fields once, below Channel Allocation, only for Channel Per Note in bypass", () => {
  const props = makeProps({
    midiin_controller_override: "linnstrument",
    midi_passthrough: true,
    midiin_mpe_input: false,
    linnstrument_channel_allocation: "single_channel",
  });
  props.midi.inputs = new Map([["input-1", { id: "input-1", name: "Roger Linn Design LinnStrument 128" }]]);
  const view = render(<MIDIio {...props} />);
  expect(screen.getByText("X Spike Reduction")).toBeTruthy();
  expect(screen.queryByText("Manager Channel")).toBeNull();
  expect(screen.queryByText("Lowest Member Channel")).toBeNull();
  expect(screen.queryByText("Highest Member Channel")).toBeNull();
  expect(screen.queryByText("MPE Pitch Bend Range")).toBeNull();
  expect(screen.getByDisplayValue("Single Channel")).toBeTruthy();

  expect(screen.queryByLabelText("Enable MPE Input")).toBeNull();
  fireEvent.change(screen.getByLabelText("Channel Allocation"), { target: { value: "channel_per_note" } });
  expect(props.onChange).toHaveBeenCalledWith("midiin_mpe_input", true);
  expect(props.onChange).toHaveBeenCalledWith("linnstrument_channel_allocation", "channel_per_note");

  view.rerender(<MIDIio {...props} settings={{ ...props.settings, linnstrument_channel_allocation: "channel_per_note" }} />);
  expect(screen.queryByLabelText("Enable MPE Input")).toBeNull();
  const allocation = screen.getByLabelText("Channel Allocation").closest("label");
  expect(allocation.nextElementSibling.textContent).toContain("Manager Channel");
  expect(screen.getAllByText("Manager Channel")).toHaveLength(1);
  expect(screen.getAllByText("MPE Pitch Bend Range")).toHaveLength(1);
  expect(screen.getByDisplayValue("Channel Per Note (MPE)")).toBeTruthy();

  view.rerender(<MIDIio {...props} settings={{ ...props.settings,
    linnstrument_channel_allocation: "channel_per_row", midiin_mpe_input: true }} />);
  expect(screen.queryByLabelText("Enable MPE Input")).toBeNull();
  expect(screen.queryByText("Manager Channel")).toBeNull();

  // 2D mode: channels are pad rows, so MPE input and its fields are not offered.
  view.rerender(<MIDIio {...props} settings={{ ...props.settings, midiin_mpe_input: true, midi_passthrough: false }} />);
  expect(view.container.querySelector('input[name="midiin_mpe_input"]')).toBeNull();
  expect(screen.queryByText("Manager Channel")).toBeNull();
  expect(screen.queryByText("MPE Pitch Bend Range")).toBeNull();
});

it("places Sequential mode right below Input Mode, before Channel Allocation", () => {
  const props = makeProps({ midiin_controller_override: "linnstrument", midi_passthrough: true });
  props.midi.inputs = new Map([["input-1", { id: "input-1", name: "Roger Linn Design LinnStrument 128" }]]);
  const view = render(<MIDIio {...props} />);
  const inputMode = screen.getByText("Input Mode").closest("label");
  const sequential = view.container.querySelector('input[name="midi_passthrough"]').closest("label");
  expect(inputMode.nextElementSibling).toBe(sequential);
  const allocation = screen.getByLabelText("Channel Allocation").closest("label");
  expect(sequential.nextElementSibling).toBe(allocation);
});

it("offers Manager Off for LinnStrument MPE input, lists channels 1–16, and leaves MPE output's manager alone", () => {
  const props = makeProps({
    midiin_controller_override: "linnstrument", midi_passthrough: true, midiin_mpe_input: true,
    linnstrument_channel_allocation: "channel_per_note",
    midiin_mpe_input_manager_ch: "off", midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 16,
  });
  props.midi.inputs = new Map([["input-1", { id: "input-1", name: "Roger Linn Design LinnStrument 128" }]]);
  render(<MIDIio {...props} />);
  const manager = screen.getByText("Manager Channel").closest("label").querySelector("select");
  expect([...manager.options].map(o => o.value)).toEqual(["1", "16", "off"]);
  expect(manager.value).toBe("off");
  const lowest = screen.getByText("Lowest Member Channel").closest("label").querySelector("select");
  expect([...lowest.options].map(o => Number(o.value))).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));

  fireEvent.change(manager, { target: { value: "1" } });
  expect(props.onChange).toHaveBeenCalledWith("midiin_mpe_input_manager_ch", "1");
  expect(props.onChange).toHaveBeenCalledWith("midiin_mpe_lo_ch", 2); // members move off the manager
  expect(props.onChange).not.toHaveBeenCalledWith("midiin_mpe_manager_ch", expect.anything());
});

it("keeps the Continuum's manager choices to channel 1 or 16", () => {
  const props = makeProps({ midiin_controller_override: "hakenaudio" });
  props.midi.inputs = new Map([["input-1", { id: "input-1", name: "Continuum" }]]);
  render(<MIDIio {...props} />);
  const manager = screen.getByText("Manager Channel").closest("label").querySelector("select");
  expect([...manager.options].map(o => o.value)).toEqual(["1", "16"]);
});

it("leaves Pitch Wheel → Most Recent Note alone when LinnStrument enters bypass without MPE", () => {
  const props = makeProps({ midiin_controller_override: "linnstrument", midi_passthrough: false,
    midiin_mpe_input: false, wheel_to_recent: true });
  render(<MIDIio {...props} />);
  fireEvent.click(screen.getByLabelText("Sequential mode (bypass 2D geometry)"));
  expect(props.onChange).toHaveBeenCalledWith("midi_passthrough", true);
  expect(props.onChange).toHaveBeenCalledWith("midiin_channel_legacy", false);
  expect(props.onChange).not.toHaveBeenCalledWith("wheel_to_recent", expect.anything());
  expect(sessionStorage.getItem("wheel_to_recent")).not.toBe("false");
});

it("leaves the bend interval to bypass's own saved value when LinnStrument enters bypass", () => {
  for (const mpe of [true, false]) {
    const props = makeProps({ midiin_controller_override: "linnstrument", midi_passthrough: false,
      midiin_mpe_input: mpe, midiin_bend_range: "1/1" });
    const view = render(<MIDIio {...props} />);
    fireEvent.click(screen.getByLabelText("Sequential mode (bypass 2D geometry)"));
    expect(props.onChange).toHaveBeenCalledWith("midi_passthrough", true);
    expect(props.onChange).not.toHaveBeenCalledWith("midiin_bend_range", expect.anything());
    view.unmount();
  }
});

it("shows Pressure Fade only while Channel Pressure → Most Recent Note is on", () => {
  const off = render(<MIDIio {...makeProps({ midiin_controller_override: "generic", midiin_mpe_input: false })} />);
  expect(screen.queryByLabelText("Pressure Fade")).toBeNull();
  off.unmount();
  render(<MIDIio {...makeProps({ midiin_controller_override: "generic", midiin_mpe_input: false,
    pressure_to_recent: true, pressure_fade_time: 250 })} />);
  expect(screen.getAllByLabelText("Pressure Fade")).toHaveLength(1);
  expect(screen.getByText("250 ms")).toBeTruthy();
});

it("offers Channel Pressure → Most Recent Note once, right above Pitch Wheel, for Generic Keyboard without MPE", () => {
  const props = makeProps({ midiin_controller_override: "generic", midiin_mpe_input: false, wheel_to_recent: true });
  const view = render(<MIDIio {...props} />);
  const pressure = screen.getAllByRole("checkbox", { name: "Channel Pressure → Most Recent Note" });
  expect(pressure).toHaveLength(1);
  const wheel = screen.getByRole("checkbox", { name: "Pitch Wheel → Most Recent Note" });
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes.indexOf(wheel) - boxes.indexOf(pressure[0])).toBe(1);
  fireEvent.click(pressure[0]);
  expect(props.onChange).toHaveBeenCalledWith("pressure_to_recent", true);
  view.unmount();
  for (const settings of [{ midiin_controller_override: "generic_mpe", midiin_mpe_input: true },
    { midiin_controller_override: "lumatone" }]) {
    const other = render(<MIDIio {...makeProps(settings)} />);
    expect(screen.queryByRole("checkbox", { name: "Channel Pressure → Most Recent Note" })).toBeNull();
    other.unmount();
  }
});
