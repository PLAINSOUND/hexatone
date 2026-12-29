import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { INCOMING_TUNING_TARGET } from "../shared/input/input-mode.js";
import GeneralInputSettings from "./general-input-settings.js";
import { settleFrame } from "../shared/keyboard/incoming-snap-search.js";
import { snapFrames } from "../shared/tuning/adaptive/frames.js";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../shared/tuning/workspace.js";

const props = {
  hasBasicMidi: false,
  settings: { midiin_device: "OFF", midiin_mapping_target: "hex_layout", midi_passthrough: false },
  controllerOverrideId: "auto",
  manualControllerOptions: [],
  linnstrumentUserFirmwareEligible: false,
  deactivateLinnstrumentUserFirmwareNow: () => {},
  resolveControllerSelection: () => null,
  isLinnstrumentUserFirmwareEligible: () => false,
  scaleMode: false,
  saveControllerPref: () => {},
  onChange: () => {},
};

describe("General MIDI input settings", () => {
  it("disables controller geometry and input mode when MIDI is unavailable", () => {
    render(<GeneralInputSettings {...props} />);
    expect(screen.getByLabelText("Controller Geometry").disabled).toBe(true);
    expect(screen.getByLabelText("Input Mode").disabled).toBe(true);
  });

  afterEach(cleanup);
  it("orders Snap's controls method first, then amounts, each Adapt mode showing its own", () => {
    const labels = adapt => {
      render(<GeneralInputSettings {...props} hasBasicMidi tuningRuntime={null} settings={{ ...props.settings,
        midiin_mapping_target: INCOMING_TUNING_TARGET, midiin_incoming_snap: true, midiin_incoming_adapt: adapt }} />);
      const found = [...document.querySelectorAll("label")].map(label => label.firstChild?.textContent?.trim());
      cleanup();
      return found.slice(found.indexOf("Snap to Current Hexatone Tuning"));
    };
    const shared = ["Snap to Current Hexatone Tuning", "Adaptive Tuning", "Radius", "Protect Simple Ratios",
      "Chord Window", "Chord Drift", "Interval Deviation", "First Note Pull"];
    const frames = ["Frame Ordering", "Modulation Depth", "Modulation Steps", "Modulation Cost"];
    expect(labels("new")).toEqual([...shared, ...frames, "Enharmonic Substitution", "Frames"]);
    expect(labels("all")).toEqual([...shared, "Stability", ...frames, "Enharmonic Substitution", "Frames"]);
    expect(labels("auto")).toEqual([...shared, ...frames, "Pull Home", "Enharmonic Substitution", "Frames"]);
  });

  it("shows the frame live Snap is in when the panel opens after it was announced", () => {
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace({
      scale: ["16/15", "9/8", "6/5", "5/4", "4/3", "45/32", "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"], equivSteps: 12 }));
    const runtime = { incomingSnap: true, incomingSnapDrift: 12.8, incomingSnapRadius: "harmonic", incomingSnapModDepth: 100 };
    const frame = snapFrames(tuning, "harmonic", 1).frames.find(candidate => candidate.ratioText === "3/2");
    const keys = { tuning, inputRuntime: runtime };
    settleFrame(keys, [], { frame, steps: [] });
    render(<GeneralInputSettings {...props} hasBasicMidi tuningRuntime={tuning} settings={{ ...props.settings,
      midiin_mapping_target: INCOMING_TUNING_TARGET, midiin_incoming_snap: true, midiin_incoming_mod_depth: 100 }} />);
    expect(screen.getByTestId("incoming-mod-frames").textContent).toContain("now 3/2");
    settleFrame(keys, [], { frame: snapFrames(tuning, "harmonic", 1).home, steps: [] });
  });

  it("Pull Home shows the limit it uses for a value stored under the older, wider one", () => {
    render(<GeneralInputSettings {...props} hasBasicMidi tuningRuntime={null} settings={{ ...props.settings,
      midiin_mapping_target: INCOMING_TUNING_TARGET, midiin_incoming_snap: true, midiin_incoming_adapt: "auto",
      midiin_incoming_homeward: 27.3 }} />);
    const label = [...document.querySelectorAll("label")].find(node => node.firstChild?.textContent?.trim() === "Pull Home");
    expect(label.textContent).toContain("10.0¢");
  });

  it("First Note Pull's fader ends at Chord Drift", () => {
    const fader = (pull, drift) => {
      render(<GeneralInputSettings {...props} hasBasicMidi tuningRuntime={null} settings={{ ...props.settings,
        midiin_mapping_target: INCOMING_TUNING_TARGET, midiin_incoming_snap: true, midiin_incoming_first_pull: pull,
        midiin_incoming_drift: drift }} />);
      const input = screen.getByLabelText("Incoming MIDI First Note Pull");
      const found = { max: Number(input.max ?? input.getAttribute("aria-valuemax")),
        text: input.closest("label").textContent };
      cleanup();
      return found;
    };
    expect(fader(40, 14)).toMatchObject({ max: 14 });
    expect(fader(40, 14).text).toContain("14.0¢");
    expect(fader(40, 14).text).not.toContain("40.0");
    expect(fader(10, 14).text).toContain("10.0¢");
  });

  it("Enharmonic Substitution's fader ends at 10¢, or at Chord Drift below that", () => {
    const fader = (cents, drift) => {
      render(<GeneralInputSettings {...props} hasBasicMidi tuningRuntime={null} settings={{ ...props.settings,
        midiin_mapping_target: INCOMING_TUNING_TARGET, midiin_incoming_snap: true, midiin_incoming_substitute: cents,
        midiin_incoming_drift: drift }} />);
      const input = screen.getByLabelText("Incoming MIDI Enharmonic Substitution");
      const found = { max: Number(input.max ?? input.getAttribute("aria-valuemax")), text: input.closest("label").textContent };
      cleanup();
      return found;
    };
    expect(fader(2, 14)).toMatchObject({ max: 10 });
    expect(fader(2, 14).text).toContain("2.0¢");
    expect(fader(6, 4)).toMatchObject({ max: 4 });
    expect(fader(6, 4).text).toContain("4.0¢");
  });
});
