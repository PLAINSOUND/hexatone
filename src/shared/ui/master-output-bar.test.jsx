import { act, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import MasterOutputBar from "./master-output-bar.jsx";
import { masterMute, masterVolume, readMasterOutput, setMasterOutput } from "../audio/master-output.js";

afterEach(() => {
  setMasterOutput(masterMute, false);
  setMasterOutput(masterVolume, 0);
});

describe("MasterOutputBar", () => {
  it("shows the master level and follows changes made elsewhere", () => {
    render(<MasterOutputBar />);
    expect(screen.getByRole("slider", { name: "Master Volume" })).toBeTruthy();
    expect(screen.getByText("0.0 dB")).toBeTruthy();
    act(() => setMasterOutput(masterVolume, -6));
    expect(screen.getByText("-6.0 dB")).toBeTruthy();
  });

  it("toggles mute and keeps the bindable checkbox", () => {
    const { container } = render(<MasterOutputBar />);
    const mute = container.querySelector(`input[data-binding-target="${masterMute}"]`);
    fireEvent.click(mute);
    expect(readMasterOutput(masterMute)).toBe(1);
    expect(container.querySelector("#master-output-bar").className).toContain("master-output-bar--muted");
    fireEvent.click(mute);
    expect(readMasterOutput(masterMute)).toBe(0);
  });
});
