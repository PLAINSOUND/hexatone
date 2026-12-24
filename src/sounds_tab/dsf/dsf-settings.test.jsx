import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { useSoundSession } from "../../shared/audio/use-sound-session.js";
import { loadUserSounds, USER_SOUNDS_KEY } from "../../shared/persistence/user-sounds.js";
import UserSounds from "../user-sounds.jsx";
import DsfSettings from "./dsf-settings.jsx";

beforeEach(() => sessionStorage.setItem("hexatone_dsf_collapsed", "false"));
afterEach(() => {
  cleanup();
  for (const key of ["dsf_iso226", "dsf_expressionMode", "dsf_expressionProfiles", "dsf_pressureToVolumeCurve"])
    localStorage.removeItem(key);
  sessionStorage.removeItem("hexatone_dsf_collapsed");
});
it("replaces the ISO checkbox with a persisted percentage fader", () => {
  const onChange = vi.fn();
  const view = render(<DsfSettings settings={{ output_dsf: true, dsf_iso226: .5 }} onChange={onChange} />);
  expect(screen.queryByRole("checkbox", { name: /ISO/ })).toBeNull();
  const slider = screen.getByRole("slider", { name: "DSF ISO-226 Compensation Amount" });
  expect(slider.getAttribute("aria-valuenow")).toBe("0.5");
  expect(screen.getAllByText("50%").length).toBeGreaterThan(0);
  fireEvent.keyDown(slider, { key: "Home" });
  expect(onChange).toHaveBeenLastCalledWith("dsf_iso226", 0);
  expect(localStorage.getItem("dsf_iso226")).toBe("0");
  view.rerender(<DsfSettings settings={{ output_dsf: true, dsf_iso226: 0 }} onChange={onChange} />);
  fireEvent.keyDown(slider, { key: "End" });
  expect(onChange).toHaveBeenLastCalledWith("dsf_iso226", 1);
});
it.each([["Pressure → Volume (Peak)", "pressureToVolume"], ["Pressure → Timbre", "pressureToTimbre"], ["Expression (Y/Mod/Foot)", "expressionY"]])(
  "replaces %s with a persisted amount fader", (label, key) => {
    const onChange = vi.fn();
    render(<DsfSettings settings={{ output_dsf: true, [`dsf_${key}`]: .37 }} onChange={onChange} />);
    expect(screen.queryByRole("checkbox", { name: label })).toBeNull();
    const slider = screen.getByRole("slider", { name: `DSF ${label}` });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBeCloseTo(.37, 12);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(`dsf_${key}`, 0);
    expect(localStorage.getItem(`dsf_${key}`)).toBe("0");
    fireEvent.keyDown(slider, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(`dsf_${key}`, ["pressureToTimbre", "expressionY"].includes(key) ? 1 : 2);
    localStorage.removeItem(`dsf_${key}`);
  },
);
it("persists signed timbre envelope amount and independent zero-time stages", () => {
  const onChange = vi.fn();
  render(<DsfSettings settings={{ output_dsf: true }} onChange={onChange} />);
  const amount = screen.getByRole("slider", { name: "DSF Timbre Peak Offset" });
  expect(Number(amount.getAttribute("aria-valuenow"))).toBeCloseTo(-.5, 12);
  fireEvent.keyDown(amount, { key: "Home" });
  expect(onChange).toHaveBeenLastCalledWith("dsf_timbrePeakOffset", -1);
  expect(localStorage.getItem("dsf_timbrePeakOffset")).toBe("-1");
  for (const [label, key] of [["Timbre Attack", "timbreAttack"], ["Timbre Decay", "timbreDecay"], ["Timbre Release", "timbreRelease"]]) {
    fireEvent.keyDown(screen.getByRole("slider", { name: `DSF ${label}` }), { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(`dsf_${key}`, 0);
    expect(localStorage.getItem(`dsf_${key}`)).toBe("0");
    localStorage.removeItem(`dsf_${key}`);
  }
  const sustain = screen.getByRole("slider", { name: "DSF Timbre Sustain Offset" });
  fireEvent.keyDown(sustain, { key: "End" });
  expect(onChange).toHaveBeenLastCalledWith("dsf_timbreSustainOffset", 1);
  localStorage.removeItem("dsf_timbreSustainOffset");
  localStorage.removeItem("dsf_timbrePeakOffset");
});
it("double-clicks Pressure to 6 dB, centers pressure timbre and resets Timbre Lag to 500 ms", () => {
  const initial = { output_dsf: true, dsf_pressureToVolume: .25,
    dsf_pressureToTimbre: 1, dsf_timbreLag: 800 };
  function Harness() {
    const [settings, setSettings] = useState(initial);
    return <DsfSettings settings={settings} onChange={(key, value) =>
      setSettings(current => ({ ...current, [key]: value }))} />;
  }
  render(<Harness />);
  const pressure = screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" });
  fireEvent(pressure, new MouseEvent("dblclick", { bubbles: true }));
  expect(localStorage.getItem("dsf_pressureToVolume")).toBe("1");
  expect(pressure.getAttribute("aria-valuetext")).toBe("+6.00 dB");
  const timbrePressure = screen.getByRole("slider", { name: "DSF Pressure → Timbre" });
  fireEvent(timbrePressure, new MouseEvent("dblclick", { bubbles: true }));
  expect(localStorage.getItem("dsf_pressureToTimbre")).toBe("0.5");
  expect(timbrePressure.getAttribute("aria-valuetext")).toBe("Off");
  const lag = screen.getByRole("slider", { name: "DSF Timbre Lag" });
  expect(lag.querySelector(".settings-range-slider__thumb").style.left).toBe("80%");
  fireEvent(lag, new MouseEvent("dblclick", { bubbles: true }));
  expect(localStorage.getItem("dsf_timbreLag")).toBe("500");
  expect(lag.getAttribute("aria-valuenow")).toBe("500");
  expect(lag.querySelector(".settings-range-slider__thumb").style.left).toBe("50%");
});
it("places each envelope under its fader and hides bypassed controls without erasing them", () => {
  const onChange = vi.fn();
  const settings = { output_dsf: true, dsf_attack: 75, dsf_timbrePeakOffset: .4 };
  const view = render(<DsfSettings settings={settings} onChange={onChange} />);
  const sliders = screen.getAllByRole("slider").map(node => node.getAttribute("aria-label"));
  expect(sliders.slice(0, 9)).toEqual(["DSF timing offset", "DSF Phase", "DSF Phase Random", "DSF Volume", "DSF ISO-226 Compensation Amount", "DSF Attack", "DSF Decay", "DSF Sustain", "DSF Release"]);
  // Smoothing follows the Timbre ADSR, between dividers.
  const timbreRelease = sliders.indexOf("DSF Timbre Release");
  expect(sliders.slice(timbreRelease + 1, timbreRelease + 4)).toEqual(["DSF Minimum Smoothing",
    "DSF Volume Smoothing", "DSF Timbre Smoothing"]);
  const release = screen.getByRole("slider", { name: "DSF Timbre Release" });
  const smoothing = screen.getByRole("slider", { name: "DSF Minimum Smoothing" });
  const divider = release.closest("label").nextElementSibling;
  expect(divider.matches(".dsf-envelope-divider")).toBe(true);
  expect(divider.nextElementSibling.contains(smoothing)).toBe(true);
  expect(screen.getByRole("slider", { name: "DSF Timbre Smoothing" }).closest("label").nextElementSibling
    .matches(".dsf-envelope-divider")).toBe(true);
  const timbre = screen.getByRole("slider", { name: "DSF Timbre" });
  const tiltFrequency = screen.getByRole("slider", { name: "DSF Timbre Tilt Frequency" });
  const tiltAmount = screen.getByRole("slider", { name: "DSF Timbre Tilt Amount" });
  const timbreAdsr = screen.getByRole("checkbox", { name: "Timbre ADSR" });
  expect(timbre.compareDocumentPosition(tiltFrequency) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(tiltFrequency.compareDocumentPosition(tiltAmount) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(tiltAmount.compareDocumentPosition(timbreAdsr) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Volume Envelope" }));
  expect(onChange).toHaveBeenLastCalledWith("dsf_volumeEnvelope", false);
  expect(localStorage.getItem("dsf_volumeEnvelope")).toBe("false");
  view.rerender(<DsfSettings settings={{ ...settings, dsf_volumeEnvelope: false }} onChange={onChange} />);
  expect(screen.queryByRole("slider", { name: "DSF Attack" })).toBeNull();
  expect(screen.getByRole("slider", { name: "DSF Timbre Attack" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Timbre ADSR" }));
  expect(onChange).toHaveBeenLastCalledWith("dsf_timbreEnvelope", false);
  view.rerender(<DsfSettings settings={{ ...settings, dsf_volumeEnvelope: false, dsf_timbreEnvelope: false }} onChange={onChange} />);
  expect(screen.queryByRole("slider", { name: "DSF Timbre Peak Offset" })).toBeNull();
  expect(screen.getByRole("slider", { name: "DSF Timbre" })).toBeTruthy();
  view.rerender(<DsfSettings settings={settings} onChange={onChange} />);
  expect(screen.getByRole("slider", { name: "DSF Attack" }).getAttribute("aria-valuenow")).toBe("75");
  expect(Number(screen.getByRole("slider", { name: "DSF Timbre Peak Offset" }).getAttribute("aria-valuenow"))).toBeCloseTo(.4, 12);
  localStorage.removeItem("dsf_volumeEnvelope");
  localStorage.removeItem("dsf_timbreEnvelope");
});
it("keeps collapsed Envelopes controls as compact as Bypass and restores its profile", () => {
  sessionStorage.setItem("hexatone_dsf_collapsed", "false");
  const initial = { output_dsf: true, dsf_expressionMode: "envelopes", dsf_attack: 320,
    dsf_timbreAttack: 455, dsf_volumeEnvelope: true, dsf_timbreEnvelope: true };
  function Harness() {
    const [settings, setSettings] = useState(initial);
    return <DsfSettings settings={settings} onChange={(key, value) =>
      setSettings(current => ({ ...current, [key]: value }))} />;
  }
  render(<Harness />);
  const compactSliders = ["DSF timing offset", "DSF Phase", "DSF Phase Random", "DSF Volume", "DSF ISO-226 Compensation Amount",
    "DSF Number of Harmonic Partials", "DSF Timbre", "DSF Timbre Tilt Frequency", "DSF Timbre Tilt Amount"];
  const compact = () => screen.getAllByRole("slider").map(node => node.getAttribute("aria-label"));
  expect(screen.getByRole("combobox", { name: "Expression" }).value).toBe("envelopes");
  fireEvent.click(screen.getByRole("button", { name: "Hide DSF settings" }));
  expect(compact()).toEqual(compactSliders);
  expect(screen.getByRole("combobox", { name: "Expression" }).value).toBe("envelopes");
  expect(document.querySelectorAll(".dsf-envelope-divider")).toHaveLength(0);
  expect(screen.queryByRole("slider", { name: "DSF Pressure → Volume (Peak)" })).toBeNull();
  expect(screen.queryByRole("slider", { name: "DSF Timbre Lag" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Show DSF settings" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Expression" }), { target: { value: "bypass" } });
  expect(screen.getByRole("combobox", { name: "Expression" }).value).toBe("bypass");
  // Expanded Bypass is compact too, but keeps the smoothing faders below a divider.
  const smoothing = ["DSF Minimum Smoothing", "DSF Volume Smoothing", "DSF Timbre Smoothing"];
  expect(compact()).toEqual([...compactSliders, ...smoothing]);
  expect(document.querySelectorAll(".dsf-envelope-divider")).toHaveLength(1);
  const profiles = JSON.parse(localStorage.getItem("dsf_expressionProfiles"));
  expect(profiles.envelopes).toMatchObject({ attack: 320, timbreAttack: 455,
    volumeEnvelope: true, timbreEnvelope: true });

  fireEvent.change(screen.getByRole("combobox", { name: "Expression" }), { target: { value: "envelopes" } });
  expect(screen.getByRole("combobox", { name: "Expression" }).value).toBe("envelopes");
  expect(screen.getByRole("slider", { name: "DSF Attack" }).getAttribute("aria-valuenow")).toBe("320");
  expect(screen.getByRole("slider", { name: "DSF Timbre Attack" }).getAttribute("aria-valuenow")).toBe("455");
});
it("shows the pressure envelope controls without ADSRs or inactive velocity routes", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "pressure",
    dsf_pressureToVolume: 2, dsf_pressureToVolumeCurve: .75, dsf_pressureToTimbre: .5 }} onChange={vi.fn()} />);
  expect(screen.queryByRole("checkbox", { name: "Volume Envelope" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Timbre ADSR" })).toBeNull();
  for (const name of ["DSF Attack", "DSF Decay", "DSF Sustain", "DSF Release",
    "DSF Timbre Peak Offset", "DSF Timbre Attack", "DSF Timbre Decay",
    "DSF Timbre Sustain Offset", "DSF Timbre Release", "DSF Velocity → Attack",
    "DSF Pressure → Volume"])
    expect(screen.queryByRole("slider", { name })).toBeNull();
  expect(screen.getByRole("slider", { name: "DSF Release Velocity → Release" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" })).toBeTruthy();
  const divider = document.querySelector(".dsf-envelope-divider");
  const velocityVolume = screen.getByRole("slider", { name: "DSF Velocity → Volume" });
  expect(divider.compareDocumentPosition(velocityVolume) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const curve = screen.getByRole("slider", { name: "DSF Pressure → Volume (Curve)" });
  expect(curve.getAttribute("aria-valuenow")).toBe("0.75");
  expect(curve.getAttribute("aria-valuetext")).toBe("Exp 0.707");
  expect(screen.getByRole("slider", { name: "DSF Velocity → Volume" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Velocity → Timbre" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Pressure → Timbre" })).toBeTruthy();
});
it("shows ADSR onset and pressure controls in Handoff mode", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "handoff",
    dsf_attack: 180, dsf_decay: 320, dsf_sustain: .4, dsf_release: 600,
    dsf_pressureToVolume: 1, dsf_pressureToVolumeCurve: .7 }} onChange={vi.fn()} />);
  expect(screen.getByRole("slider", { name: "DSF Attack" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Release" })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Volume Envelope" }).checked).toBe(true);
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Curve)" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Velocity → Attack" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Release Velocity → Release" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Pressure → Timbre" })).toBeTruthy();
});
it("hides Pressure expression controls when the DSF section is collapsed", () => {
  sessionStorage.setItem("hexatone_dsf_collapsed", "true");
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "pressure" }} onChange={vi.fn()} />);
  expect(screen.getByRole("combobox", { name: "Expression" }).value).toBe("pressure");
  for (const name of ["DSF Velocity → Volume", "DSF Velocity → Timbre", "DSF Pressure → Volume (Curve)",
    "DSF Pressure → Volume (Peak)", "DSF Pressure → Timbre", "DSF Expression (Y/Mod/Foot)"])
    expect(screen.queryByRole("slider", { name })).toBeNull();
  expect(document.querySelectorAll(".dsf-envelope-divider")).toHaveLength(0);
  expect(screen.getAllByRole("slider").map(node => node.getAttribute("aria-label"))).toEqual([
    "DSF timing offset", "DSF Phase", "DSF Phase Random", "DSF Volume", "DSF ISO-226 Compensation Amount", "DSF Number of Harmonic Partials", "DSF Timbre", "DSF Timbre Tilt Frequency", "DSF Timbre Tilt Amount",
  ]);
});
it.each([[0, "Favours low"], [.5, "Linear"], [1, "Favours high"]])(
  "labels Pressure → Volume (Curve) position %s as %s", (value, label) => {
    render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "pressure",
      dsf_pressureToVolumeCurve: value }} onChange={vi.fn()} />);
    expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Curve)" })
      .getAttribute("aria-valuetext")).toBe(label);
  },
);
it("shows only the exponent for intermediate Pressure → Volume (Curve) positions", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "pressure",
    dsf_pressureToVolumeCurve: .75 }} onChange={vi.fn()} />);
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Curve)" })
    .getAttribute("aria-valuetext")).toBe("Exp 0.707");
});
it("keeps ADSR settings in Envelopes and saves only active controls to the Pressure profile", () => {
  const initial = { output_dsf: true, dsf_expressionMode: "envelopes", dsf_attack: 320,
    dsf_timbreAttack: 455, dsf_pressureToVolume: 1.5, dsf_pressureToVolumeCurve: .75 };
  function Harness() {
    const [settings, setSettings] = useState(initial);
    return <DsfSettings settings={settings} onChange={(key, value) =>
      setSettings(current => ({ ...current, [key]: value }))} />;
  }
  render(<Harness />);
  const mode = screen.getByRole("combobox", { name: "Expression" });
  fireEvent.change(mode, { target: { value: "pressure" } });
  expect(mode.value).toBe("pressure");
  const profiles = JSON.parse(localStorage.getItem("dsf_expressionProfiles"));
  expect(profiles.envelopes).toMatchObject({ attack: 320, timbreAttack: 455 });
  expect(profiles.pressure).toMatchObject({ pressureToVolume: 1.5, pressureToVolumeCurve: .75,
    releaseVelocityToRelease: .5 });
  for (const unused of ["volumeEnvelope", "timbreEnvelope", "attack", "timbreAttack",
    "velocityToAttack"])
    expect(profiles.pressure).not.toHaveProperty(unused);
  expect(screen.queryByRole("slider", { name: "DSF Attack" })).toBeNull();
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Curve)" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" })).toBeTruthy();
});
it("carries shared velocity and pressure settings between expression modes", () => {
  const initial = { output_dsf: true, dsf_expressionMode: "pressure",
    dsf_velocityToVolume: .5, dsf_pressureToVolume: .5 };
  function Harness() {
    const [settings, setSettings] = useState(initial);
    return <DsfSettings settings={settings} onChange={(key, value) =>
      setSettings(current => ({ ...current, [key]: value }))} />;
  }
  render(<Harness />);
  fireEvent.keyDown(screen.getByRole("slider", { name: "DSF Velocity → Volume" }), { key: "End" });
  fireEvent.keyDown(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" }), { key: "End" });
  fireEvent.change(screen.getByRole("combobox", { name: "Expression" }), { target: { value: "envelopes" } });
  expect(screen.getByRole("slider", { name: "DSF Velocity → Volume" }).getAttribute("aria-valuenow")).toBe("1");
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" }).getAttribute("aria-valuenow")).toBe("2");

  fireEvent.keyDown(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" }), { key: "Home" });
  fireEvent.change(screen.getByRole("combobox", { name: "Expression" }), { target: { value: "pressure" } });
  expect(screen.getByRole("slider", { name: "DSF Velocity → Volume" }).getAttribute("aria-valuenow")).toBe("1");
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" }).getAttribute("aria-valuenow")).toBe("0");
});
it("double-clicks Pressure → Volume (Curve) to its linear midpoint", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "pressure",
    dsf_pressureToVolumeCurve: .1 }} onChange={vi.fn()} />);
  const curve = screen.getByRole("slider", { name: "DSF Pressure → Volume (Curve)" });
  fireEvent(curve, new MouseEvent("dblclick", { bubbles: true }));
  expect(localStorage.getItem("dsf_pressureToVolumeCurve")).toBe("0.5");
});
it("resets Timbre Tilt Amount to neutral and Frequency to 1000 Hz", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_timbreTiltFrequency: 432,
    dsf_timbreTiltAmount: -.25 }} onChange={vi.fn()} />);
  const frequency = screen.getByRole("slider", { name: "DSF Timbre Tilt Frequency" });
  const amount = screen.getByRole("slider", { name: "DSF Timbre Tilt Amount" });
  expect(frequency.getAttribute("aria-valuemin")).toBe("20");
  expect(frequency.getAttribute("aria-valuemax")).toBe("20000");
  fireEvent(frequency, new MouseEvent("dblclick", { bubbles: true }));
  fireEvent(amount, new MouseEvent("dblclick", { bubbles: true }));
  expect(localStorage.getItem("dsf_timbreTiltFrequency")).toBe("1000");
  expect(localStorage.getItem("dsf_timbreTiltAmount")).toBe("0");
});
it("double-clicks Pressure → Volume (Peak) to +6 dB", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "pressure",
    dsf_pressureToVolume: 0 }} onChange={vi.fn()} />);
  const peak = screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" });
  fireEvent(peak, new MouseEvent("dblclick", { bubbles: true }));
  expect(localStorage.getItem("dsf_pressureToVolume")).toBe("1");
});
it("saves release velocity independently from velocity", () => {
  const onChange = vi.fn();
  render(<DsfSettings settings={{ output_dsf: true, dsf_velocity: false, dsf_releaseVelocity: true }} onChange={onChange} />);
  expect(screen.getByRole("slider", { name: "DSF Velocity → Volume" }).getAttribute("aria-valuenow")).toBe("0");
  const release = screen.getByRole("slider", { name: "DSF Release Velocity → Release" });
  expect(release.getAttribute("aria-valuenow")).toBe("1");
  fireEvent.keyDown(release, { key: "Home" });
  expect(onChange).toHaveBeenCalledExactlyOnceWith("dsf_releaseVelocityToRelease", 0);
  expect(localStorage.getItem("dsf_releaseVelocityToRelease")).toBe("0");
  localStorage.removeItem("dsf_releaseVelocityToRelease");
});
it("offers generated YZ alongside the expression controls", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_generateYZ: true }} onChange={vi.fn()} />);
  expect(screen.getByRole("checkbox", { name: "Generate YZ" }).checked).toBe(true);
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" })).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Expression (Y/Mod/Foot)" })).toBeTruthy();
});

it("persists separate 0–100% velocity amounts", () => {
  const onChange = vi.fn();
  render(<DsfSettings settings={{ output_dsf: true }} onChange={onChange} />);
  expect(screen.queryByRole("checkbox", { name: "Velocity" })).toBeNull();
  for (const [label, key] of [["Volume", "velocityToVolume"], ["Timbre", "velocityToTimbre"], ["Attack", "velocityToAttack"]]) {
    const slider = screen.getByRole("slider", { name: `DSF Velocity → ${label}` });
    fireEvent.keyDown(slider, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(`dsf_${key}`, 0);
    expect(localStorage.getItem(`dsf_${key}`)).toBe("0");
    fireEvent.keyDown(slider, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(`dsf_${key}`, 1);
    localStorage.removeItem(`dsf_${key}`);
  }
});

it("shows decimal base timbre and independent signed peak and sustain offsets", () => {
  const onChange = vi.fn();
  render(<DsfSettings settings={{ output_dsf: true, dsf_timbre: .25 }} onChange={onChange} />);
  // Volume reads 0.50 (the fader position); Timbre shows its 0.001 step.
  expect(screen.getAllByText("0.50")).toHaveLength(1);
  expect(screen.getByText("0.250")).toBeTruthy();
  for (const [label, key] of [["Timbre Peak Offset", "timbrePeakOffset"], ["Timbre Sustain Offset", "timbreSustainOffset"]]) {
    const slider = screen.getByRole("slider", { name: `DSF ${label}` });
    expect(slider.getAttribute("aria-valuemin")).toBe("-1");
    expect(slider.getAttribute("aria-valuemax")).toBe("1");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(`dsf_${key}`, -1);
    fireEvent.keyDown(slider, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(`dsf_${key}`, 1);
    localStorage.removeItem(`dsf_${key}`);
  }
});

it("shows the requested default sound and decimal volume range", () => {
  render(<DsfSettings settings={{ output_dsf: true }} onChange={vi.fn()} />);
  const volume = screen.getByRole("slider", { name: "DSF Volume" });
  expect(volume.getAttribute("aria-valuemin")).toBe("0");
  expect(volume.getAttribute("aria-valuemax")).toBe("1");
  const expected = { Volume: .5, "ISO-226 Compensation Amount": 0,
    Attack: 12, Decay: 1500, Sustain: 1.5, Release: 120,
    "Number of Harmonic Partials": 1024, Timbre: .25,
    "Timbre Tilt Frequency": 1000, "Timbre Tilt Amount": 0,
    "Timbre Peak Offset": -.5, "Timbre Attack": 750, "Timbre Decay": 5000,
    "Timbre Sustain Offset": -.75, "Timbre Release": 2,
    "Velocity → Volume": .5, "Velocity → Timbre": .5, "Velocity → Attack": .5,
    "Release Velocity → Release": .5, "Pressure → Volume (Peak)": .5, "Pressure → Timbre": .5, "Expression (Y/Mod/Foot)": .5 };
  for (const [label, value] of Object.entries(expected))
    expect(Number(screen.getByRole("slider", { name: `DSF ${label}` }).getAttribute("aria-valuenow"))).toBeCloseTo(value, 12);
  expect(screen.getByRole("checkbox", { name: "Volume Envelope" }).checked).toBe(true);
  expect(screen.getByRole("checkbox", { name: "Timbre ADSR" }).checked).toBe(true);
});

it("defaults to the compact controls, uses the shared animated toggle and remembers expansion", () => {
  sessionStorage.removeItem("hexatone_dsf_collapsed");
  const onChange = vi.fn();
  const settings = { output_dsf: true, dsf_attack: 75, dsf_timbrePeakOffset: -.4 };
  const view = render(<DsfSettings settings={settings} onChange={onChange} />);
  const toggle = screen.getByRole("button", { name: "Show DSF settings" });
  expect(toggle.classList.contains("section-collapse-toggle")).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.querySelector(".disclosure-toggle-glyph--collapsed")).toBeTruthy();
  expect(screen.getAllByRole("slider").map(node => node.getAttribute("aria-label"))).toEqual([
    "DSF timing offset", "DSF Phase", "DSF Phase Random", "DSF Volume", "DSF ISO-226 Compensation Amount", "DSF Number of Harmonic Partials", "DSF Timbre", "DSF Timbre Tilt Frequency", "DSF Timbre Tilt Amount",
  ]);
  expect(screen.getByRole("combobox", { name: "Expression" }).value).toBe("envelopes");
  expect(document.querySelectorAll(".dsf-envelope-divider")).toHaveLength(0);
  expect(screen.queryByRole("slider", { name: "DSF Pressure → Volume (Peak)" })).toBeNull();
  expect(screen.queryByRole("slider", { name: "DSF Expression (Y/Mod/Foot)" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Volume Envelope" })).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Hide DSF settings" }).getAttribute("aria-expanded")).toBe("true");
  expect(toggle.querySelector(".disclosure-toggle-glyph--expanded")).toBeTruthy();
  expect(screen.getByRole("slider", { name: "DSF Attack" }).getAttribute("aria-valuenow")).toBe("75");
  expect(Number(screen.getByRole("slider", { name: "DSF Timbre Peak Offset" }).getAttribute("aria-valuenow"))).toBeCloseTo(-.4, 12);
  expect(sessionStorage.getItem("hexatone_dsf_collapsed")).toBe("false");
  view.unmount();
  render(<DsfSettings settings={settings} onChange={onChange} />);
  expect(screen.getByRole("slider", { name: "DSF Attack" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide DSF settings" }));
  expect(screen.queryByRole("slider", { name: "DSF Attack" })).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it("plays fader edits immediately and saves the working value before the drag commits", () => {
  sessionStorage.setItem("hexatone_dsf_collapsed", "false");
  localStorage.removeItem("dsf_iso226");
  const applyDsf = vi.fn();
  const commit = vi.fn();
  const settings = { output_dsf: true, dsf_iso226: 0 };
  function Harness() {
    const session = useSoundSession(settings, commit, applyDsf);
    return <>
      <DsfSettings settings={settings} onChange={vi.fn()} soundSession={session} />
      <UserSounds settings={settings} soundSession={session} onApply={vi.fn()} />
    </>;
  }
  render(<Harness />);
  const slider = screen.getByRole("slider", { name: "DSF ISO-226 Compensation Amount" });
  slider.getBoundingClientRect = () => ({ left: 0, width: 100 });
  // Use MouseEvent to supply pointer coordinates in jsdom.
  fireEvent(slider, new MouseEvent("PointerDown", { bubbles: true, clientX: 51 }));
  expect(applyDsf).toHaveBeenCalledWith(expect.objectContaining({ iso226: 0.5 }));
  expect(commit).not.toHaveBeenCalled();
  expect(localStorage.getItem("dsf_iso226")).toBeNull();

  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Live fader test" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(loadUserSounds().find(sound => sound.name === "Live fader test")?.settings.dsf_iso226).toBe(0.5);
  fireEvent(slider, new MouseEvent("PointerUp", { bubbles: true, clientX: 51 }));
  expect(applyDsf).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledExactlyOnceWith({ dsf_iso226: 0.5 });
  expect(localStorage.getItem("dsf_iso226")).toBe("0.5");
  localStorage.removeItem(USER_SOUNDS_KEY);
});
it("shows Pressure → Phase with the pressure routes, centred on Off, and hides it in Bypass", () => {
  const onChange = vi.fn();
  const view = render(<DsfSettings settings={{ output_dsf: true, dsf_pressureToPhase: -45 }} onChange={onChange} />);
  const slider = screen.getByRole("slider", { name: "DSF Pressure → Phase" });
  expect(slider.getAttribute("aria-valuetext")).toBe("−45.0°");
  expect(slider.getAttribute("aria-valuemin")).toBe("-180");
  expect(slider.getAttribute("aria-valuemax")).toBe("180");
  expect(screen.getByRole("checkbox", { name: "Phase Level Compensation" })).toBeTruthy();
  fireEvent.keyDown(slider, { key: "End" });
  expect(onChange).toHaveBeenLastCalledWith("dsf_pressureToPhase", 180);
  view.rerender(<DsfSettings settings={{ output_dsf: true, dsf_pressureToPhase: 0 }} onChange={onChange} />);
  expect(screen.getByRole("slider", { name: "DSF Pressure → Phase" }).getAttribute("aria-valuetext")).toBe("Off");
  view.rerender(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "bypass", dsf_pressureToPhase: 90 }} onChange={onChange} />);
  expect(screen.queryByRole("slider", { name: "DSF Pressure → Phase" })).toBeNull();
  localStorage.removeItem("dsf_pressureToPhase");
});
it("reads Off and greys out Expression controls that have no effect", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "envelopes",
    dsf_velocityToVolume: 0, dsf_velocityToTimbre: 0, dsf_velocityToAttack: 0, dsf_releaseVelocityToRelease: 0,
    dsf_pressureToVolume: 0, dsf_pressureToTimbre: 0.5, dsf_timbreLag: 300, dsf_releaseAmount: 0,
    dsf_releaseSpeed: 8, dsf_releaseDuration: 180, dsf_expressionY: 0 }} onChange={vi.fn()} />);
  const label = name => screen.getByRole("slider", { name: `DSF ${name}` }).closest("label");
  for (const name of ["Velocity → Volume", "Velocity → Timbre", "Velocity → Attack", "Release Velocity → Release",
    "Pressure → Volume (Peak)", "Pressure → Timbre", "Expression (Y/Mod/Foot)", "Release Amount"]) {
    expect(screen.getByRole("slider", { name: `DSF ${name}` }).getAttribute("aria-valuetext")).toBe("Off");
    expect(label(name).classList.contains("dsf-pressure-off")).toBe(true);
  }
  // Disabled by another control: greyed, value kept.
  for (const name of ["Timbre Lag", "Release Speed", "Release Duration"])
    expect(label(name).classList.contains("dsf-pressure-off")).toBe(true);
  expect(label("Timbre Lag").textContent).toContain("300 ms");
  expect(label("Release Speed").textContent).toContain("8 ms");
});
it("keeps Pressure → Volume (Peak) live at 0 in Pressure mode, where pressure always drives volume", () => {
  render(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "pressure", dsf_pressureToVolume: 0 }} onChange={vi.fn()} />);
  const slider = screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" });
  expect(slider.getAttribute("aria-valuetext")).toBe("0.00 dB");
  expect(slider.closest("label").classList.contains("dsf-pressure-off")).toBe(false);
});
it("shows Phase as 0.0° rather than Off while Random or Pressure → Phase moves around it", () => {
  const phase = () => screen.getByRole("slider", { name: "DSF Phase" });
  const view = render(<DsfSettings settings={{ output_dsf: true, dsf_phase: 0, dsf_phaseRandom: 0 }} onChange={vi.fn()} />);
  expect(phase().getAttribute("aria-valuetext")).toBe("Off");
  expect(phase().closest("label").classList.contains("dsf-pressure-off")).toBe(true);
  view.rerender(<DsfSettings settings={{ output_dsf: true, dsf_phase: 0, dsf_phaseRandom: 20 }} onChange={vi.fn()} />);
  expect(phase().getAttribute("aria-valuetext")).toBe("0.0°");
  expect(phase().closest("label").classList.contains("dsf-pressure-off")).toBe(false);
  view.rerender(<DsfSettings settings={{ output_dsf: true, dsf_phase: 0, dsf_pressureToPhase: 30 }} onChange={vi.fn()} />);
  expect(phase().getAttribute("aria-valuetext")).toBe("0.0°");
  view.rerender(<DsfSettings settings={{ output_dsf: true, dsf_expressionMode: "bypass", dsf_phase: 0, dsf_pressureToPhase: 30 }} onChange={vi.fn()} />);
  expect(phase().getAttribute("aria-valuetext")).toBe("Off");
});

it("reads out the stored value at each fader's step", () => {
  sessionStorage.setItem("hexatone_dsf_collapsed", "false");
  render(<DsfSettings settings={{ output_dsf: true, dsf_timbre: 0.203, dsf_releaseAmount: 0.1,
    dsf_releaseSpeed: 0.6000000000000001, dsf_releaseDuration: 1.8 }} onChange={vi.fn()} />);
  const readout = name => screen.getByRole("slider", { name: `DSF ${name}` }).closest("label").textContent;
  expect(readout("Timbre")).toContain("0.203");
  expect(readout("Release Speed")).toContain("0.6 ms");
  expect(readout("Release Duration")).toContain("1.8 ms");
  // Converted readouts keep neighbouring steps apart.
  cleanup();
  render(<DsfSettings settings={{ output_dsf: true, dsf_velocityToTimbre: 0.01, dsf_pressureToVolume: 0.33 }} onChange={vi.fn()} />);
  expect(screen.getByRole("slider", { name: "DSF Velocity → Timbre" }).getAttribute("aria-valuetext")).toBe("±0.003");
  expect(screen.getByRole("slider", { name: "DSF Pressure → Volume (Peak)" }).getAttribute("aria-valuetext")).toBe("+1.98 dB");
});

it("shows smoothing like FluidSynth: minimum first, times off at 0 or floored at the minimum", () => {
  sessionStorage.setItem("hexatone_dsf_collapsed", "false");
  const changes = vi.fn();
  function Harness() {
    const [settings, setSettings] = useState({ output_dsf: true, dsf_volumeSmoothing: 300, dsf_timbreSmoothing: 0, dsf_minimumSmoothing: 80 });
    return <DsfSettings settings={settings} onChange={(key, value) => {
      changes(key, value);
      setSettings(current => ({ ...current, [key]: value }));
    }} />;
  }
  render(<Harness />);
  const slider = name => screen.getByRole("slider", { name: `DSF ${name} Smoothing` });
  expect(screen.getByText("Timbre Smoothing").className).toBe("smoothing-off");
  expect(screen.getByText("Volume Smoothing").className).toBe("");
  expect(slider("Minimum").getAttribute("aria-valuenow")).toBe("80");
  // The unit follows the value, as for the ADSR faders.
  expect(screen.getByText("Minimum Smoothing").textContent).toBe("Minimum Smoothing");
  expect(slider("Minimum").closest("label").textContent).toContain("80 ms");
  expect(slider("Minimum").getAttribute("aria-valuemax")).toBe("100");
  const volume = slider("Volume");
  volume.focus();
  for (let i = 0; i < 250; i++) fireEvent.keyDown(volume, { key: "ArrowLeft" });
  expect(slider("Volume").getAttribute("aria-valuenow")).toBe("80");
  expect(changes).not.toHaveBeenCalledWith("dsf_minimumSmoothing", expect.anything());
  fireEvent.keyDown(volume, { key: "Home" });
  expect(changes).toHaveBeenLastCalledWith("dsf_volumeSmoothing", 0);
  expect(slider("Minimum").getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("Minimum Smoothing").className).toBe("smoothing-off");
  expect(slider("Minimum").closest("label").textContent).toContain("off");
  expect(screen.getByText("Volume Smoothing").className).toBe("smoothing-off");
  // A time switched on starts at the minimum.
  fireEvent.keyDown(slider("Timbre"), { key: "ArrowRight" });
  expect(changes).toHaveBeenLastCalledWith("dsf_timbreSmoothing", 80);
  expect(slider("Minimum").getAttribute("aria-disabled")).not.toBe("true");
  // Raising the minimum lifts and stores the enabled time; off stays off.
  fireEvent.keyDown(slider("Minimum"), { key: "End" });
  expect(changes).toHaveBeenCalledWith("dsf_timbreSmoothing", 100);
  expect(changes).toHaveBeenLastCalledWith("dsf_minimumSmoothing", 100);
  fireEvent.keyDown(slider("Minimum"), { key: "Home" });
  expect(slider("Timbre").getAttribute("aria-valuenow")).toBe("100");
  expect(slider("Volume").getAttribute("aria-valuenow")).toBe("0");
});

