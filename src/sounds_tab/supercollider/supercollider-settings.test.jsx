import { createLayerSwitches } from "../../shared/audio/layer-switches.js";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyMixerParameter } from "../../shared/audio/sound-mixer.js";
import { useSoundSession } from "../../shared/audio/use-sound-session.js";
import SuperColliderSettingsView from "./supercollider-settings.jsx";

function SuperColliderSettings(props) {
  const session = useSoundSession(props.settings, props.onChange, null, {
    releaseHandlers: { osc_releaseEnvelope: props.onOscReleaseEnvelopeChange, osc_releaseTime: props.onOscReleaseTimeChange },
    applyMixer: (key, value) => applyMixerParameter(key, value, { layer: props.onOscLayerVolumeChange }),
  });
  return <SuperColliderSettingsView {...props} soundSession={session} />;
}

describe("SuperCollider scsynth settings", () => {
  it("pairs the bridge without putting its secret in exported settings", () => {
    const onChange = vi.fn();
    render(<SuperColliderSettings settings={{ output_osc: true, osc_local: false }} onChange={onChange} />);
    const input = screen.getByLabelText("Bridge pairing token");
    const token = "a".repeat(64);
    fireEvent.input(input, { target: { value: token } });
    fireEvent.blur(input);
    expect(input.type).toBe("password");
    expect(sessionStorage.getItem("hexatone_bridge_token:wss://127.0.0.1:8090")).toBe(token);
    expect(onChange).not.toHaveBeenCalled();
  });
  it("shows a layer mute while preserving its editable level", async () => {
    const switches = createLayerSwitches();
    switches.set(0, false);
    render(<SuperColliderSettings settings={{ output_osc: true, osc_local: true }}
      onChange={vi.fn()} oscLayerSwitches={switches} />);
    const slider = screen.getByRole("slider", { name: "Pluck volume" });
    expect(screen.getByText("Pluck (muted)")).toBeTruthy();
    fireEvent.keyDown(slider, { key: "End" });
    await waitFor(() => expect(slider.getAttribute("aria-valuetext")).toBe("1.00, muted"));
    act(() => switches.set(0, true));
    expect(screen.getByText("Pluck")).toBeTruthy();
    expect(slider.getAttribute("aria-valuenow")).toBe("1");
  });
  it("greys layer labels at zero and restores them on the next frame above zero", async () => {
    render(<SuperColliderSettings
      settings={{ output_osc: true, osc_local: true }} onChange={vi.fn()}
      onOscLayerVolumeChange={vi.fn()}
    />);
    for (const name of ["Pluck", "Buzz", "Formant", "Saw"]) {
      const label = screen.getByText(name);
      const slider = screen.getByRole("slider", { name: `${name} volume` });
      expect(label.classList.contains("scsynth-layer-label--muted")).toBe(false);
      fireEvent.keyDown(slider, { key: "Home" });
      await waitFor(() => expect(label.classList.contains("scsynth-layer-label--muted")).toBe(true));
      expect(label.closest("label").querySelector(".settings-form__range-value").textContent.trim()).toBe("Off");
      fireEvent.keyDown(slider, { key: "ArrowRight" });
      await waitFor(() => expect(label.classList.contains("scsynth-layer-label--muted")).toBe(false));
    }
  });
  it("places live controller brightness above release and sends fader input without changing settings", () => {
    const onChange = vi.fn();
    const onOscBrightnessChange = vi.fn();
    const props = { settings: { output_osc: true, osc_local: true }, onChange, onOscBrightnessChange };
    const view = render(<SuperColliderSettings {...props} oscBrightness={64 / 127} />);
    const sliders = screen.getAllByRole("slider");
    const brightness = screen.getByRole("slider", { name: "Brightness" });
    expect(sliders.indexOf(brightness)).toBeLessThan(sliders.indexOf(screen.getByLabelText("Release Envelope")));
    expect(Number(brightness.getAttribute("aria-valuenow"))).toBeCloseTo(64 / 127);
    fireEvent.keyDown(brightness, { key: "End" });
    expect(onOscBrightnessChange).toHaveBeenCalledWith(1);
    expect(onChange).not.toHaveBeenCalled();
    view.rerender(<SuperColliderSettings {...props} oscBrightness={0} />);
    expect(brightness.getAttribute("aria-valuenow")).toBe("0");
  });
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    sessionStorage.setItem("hexatone_scsynth_collapsed", "false");
  });

  it("renders OSC and SuperSonic controls in its own fieldset", () => {
    render(
      <SuperColliderSettings settings={{ output_osc: true, osc_local: true }} onChange={vi.fn()} />,
    );

    expect(screen.getByText("Built-in scsynth")).toBeTruthy();
    expect(screen.getByText("Built-in scsynth").closest("fieldset").classList.contains("output-routing-fieldset")).toBe(true);
    expect(screen.getByLabelText("Use SuperCollider Sounds")).toBeTruthy();
    expect(screen.getByLabelText("scsynth Server").value).toBe("supersonic");
    const description = screen.getByText(/SynthDefs run directly in the browser/);
    expect(description.closest("p")?.previousElementSibling?.querySelector("select")).toBe(screen.getByLabelText("scsynth Server"));
    expect(description.closest("em")).toBeTruthy();
  });

  it("shows the italic OSC bridge description in the same place when SuperSonic is off", () => {
    render(
      <SuperColliderSettings settings={{ output_osc: true, osc_local: false }} onChange={vi.fn()} />,
    );

    const description = screen.getByText(/local WebSocket→OSC bridge/);
    expect(screen.getByLabelText("scsynth Server").value).toBe("bridge");
    expect(description.closest("em")).toBeTruthy();
  });

  it("describes the chosen server below its menu while SuperCollider is off", () => {
    const view = render(<SuperColliderSettings settings={{ output_osc: false, osc_local: true }} onChange={vi.fn()} />);
    expect(screen.getByText(/SynthDefs run directly in the browser/)).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "Pluck volume" })).toBeNull();
    view.rerender(<SuperColliderSettings settings={{ output_osc: false, osc_server_off: true }} onChange={vi.fn()} />);
    expect(screen.queryByText(/SynthDefs run directly|WebSocket→OSC bridge/)).toBeNull();
  });

  it("shuts down the local server while collapsed and restarts it from the output checkbox", () => {
    const onChange = vi.fn();
    const settings = { osc_local: true, output_osc: false };
    const view = render(<SuperColliderSettings settings={settings} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Shut Down SuperSonic" }));
    expect(onChange).toHaveBeenCalledWith("osc_server_off", true);
    view.rerender(<SuperColliderSettings settings={{ ...settings, osc_server_off: true }} onChange={onChange} />);
    fireEvent.click(screen.getByLabelText("Use SuperCollider Sounds"));
    expect(onChange).toHaveBeenCalledWith("osc_server_off", false);
    expect(onChange).toHaveBeenCalledWith("output_osc", true);
  });

  it("offers server OFF independently of the warm output toggle", () => {
    const onChange = vi.fn();
    const view = render(<SuperColliderSettings settings={{ output_osc: true, osc_local: true }} onChange={onChange} />);
    const menu = screen.getByLabelText("scsynth Server");
    expect([...menu.options].map(option => option.textContent)).toEqual(["OFF", "SuperSonic 0.106", "Local via OSC Bridge"]);
    fireEvent.change(menu, { target: { value: "OFF" } });
    expect(onChange).toHaveBeenCalledWith("osc_server_off", true);
    expect(onChange).not.toHaveBeenCalledWith("output_osc", false);
    view.rerender(<SuperColliderSettings settings={{ output_osc: true, osc_local: true, osc_server_off: true }} onChange={onChange} />);
    expect(menu.value).toBe("OFF");
    expect(screen.queryByRole("slider", { name: "Pluck volume" })).toBeNull();
    fireEvent.change(menu, { target: { value: "bridge" } });
    expect(onChange).toHaveBeenCalledWith("osc_local", false);
    expect(onChange).toHaveBeenCalledWith("osc_server_off", false);
  });

  it("updates and persists layer volume", async () => {
    const onOscLayerVolumeChange = vi.fn();
    render(
      <SuperColliderSettings
        settings={{ output_osc: true, osc_local: true, osc_volume_pluck: 0.72 }}
        onChange={vi.fn()}
        onOscLayerVolumeChange={onOscLayerVolumeChange}
      />,
    );

    fireEvent.keyDown(screen.getByRole("slider", { name: "Pluck volume" }), { key: "ArrowRight" });
    expect(onOscLayerVolumeChange).toHaveBeenCalledWith(0, 0.73);
    await vi.waitFor(() => expect(localStorage.getItem("osc_volume_pluck")).toBe("0.73"));
  });

  it("preserves the Buzz and Formant retrigger option", () => {
    const onChange = vi.fn();
    render(
      <SuperColliderSettings
        settings={{ output_osc: true, osc_local: true, osc_retrigger_buzz_formant: false }}
        onChange={onChange}
      />,
    );

    expect(
      screen.queryByRole("checkbox", { name: "Sustain Buzz + Formant until note-off" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Retrigger Buzz + Formant while held" }));
    expect(onChange).toHaveBeenCalledWith("osc_retrigger_buzz_formant", true);
  });

  it("collapses release settings without changing audio and remembers the choice", () => {
    sessionStorage.removeItem("hexatone_scsynth_collapsed");
    const onChange = vi.fn();
    const onOscReleaseEnvelopeChange = vi.fn();
    const props = {
      settings: { output_osc: true, osc_local: true, osc_releaseEnvelope: 0.7, osc_releaseTime: 0.6 },
      onChange, onOscReleaseEnvelopeChange,
    };
    const view = render(<SuperColliderSettings {...props} />);
    const toggle = screen.getByRole("button", { name: "Show scsynth settings" });
    expect(toggle.classList.contains("section-collapse-toggle")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Release Envelope")).toBeNull();
    expect(screen.queryByLabelText("Release Time")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Apply release envelope to Rastered Glissando only" })).toBeNull();
    for (const name of ["Pluck volume", "Buzz volume", "Formant volume", "Saw volume", "Brightness"]) {
      expect(screen.getByRole("slider", { name })).toBeTruthy();
    }
    expect(screen.getByLabelText("scsynth Server")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Retrigger Buzz + Formant while held" })).toBeTruthy();
    fireEvent.click(toggle);
    expect(Number(screen.getByLabelText("Release Envelope").getAttribute("aria-valuenow"))).toBeCloseTo(0.7);
    expect(Number(screen.getByLabelText("Release Time").getAttribute("aria-valuenow"))).toBeCloseTo(0.6);
    expect(sessionStorage.getItem("hexatone_scsynth_collapsed")).toBe("false");
    view.unmount();
    render(<SuperColliderSettings {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide scsynth settings" }));
    expect(screen.queryByLabelText("Release Time")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(onOscReleaseEnvelopeChange).not.toHaveBeenCalled();
  });

  it("preserves the release controls", () => {
    render(
      <SuperColliderSettings
        settings={{
          output_osc: true,
          osc_local: true,
          osc_releaseEnvelope: 0.5,
          osc_releaseTime: 0.25,
        }}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Release Time").dataset.bindingTarget).toBe("osc_releaseTime");
    expect(screen.getByLabelText("Release Envelope").dataset.bindingTarget).toBe("osc_releaseEnvelope");
    expect(screen.getByLabelText("Release Time").getAttribute("aria-valuemax")).toBe("4");
    expect(screen.getByLabelText("Release Envelope")).toBeTruthy();
    expect(screen.getByText("50%")).toBeTruthy();
    expect(screen.getByText("Blend between velocity-based release and Release Time")).toBeTruthy();
  });

  it("steps Release Time along the knob ladder, with 5 ms Shift steps anywhere", () => {
    const onOscReleaseTimeChange = vi.fn();
    render(<SuperColliderSettings settings={{ output_osc: true, osc_local: true, osc_releaseTime: 3.5 }}
      onChange={vi.fn()} onOscReleaseTimeChange={onOscReleaseTimeChange} />);
    const slider = screen.getByLabelText("Release Time");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onOscReleaseTimeChange.mock.lastCall[0]).toBeCloseTo(3.75, 9);
    fireEvent.keyDown(slider, { key: "ArrowLeft", shiftKey: true });
    expect(onOscReleaseTimeChange.mock.lastCall[0]).toBeCloseTo(3.495, 9);
  });
});
