import { act, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { beforeEach, expect, it, vi } from "vitest";
import { sidebarEntryProps } from "../shared/ui/text-entry.js";
import UserSounds from "./user-sounds.jsx";
import { toUserSoundFile } from "../shared/persistence/user-sound-format.js";
import { ACTIVE_SOUND_KEY, applyIOReloadPolicy, SOUND_RESTORE_KEY } from "../shared/persistence/io-reload-policy.js";
import { BUILTIN_USER_SOUNDS, defaultSound, loadUserSounds } from "../shared/persistence/user-sounds.js";
import { useState } from "preact/hooks";
const fluidMock = vi.hoisted(() => ({ engine: null }));
vi.mock("../shared/audio/fluidsynth/index.js", () => ({ peekFluidSynthEngine: () => fluidMock.engine,
  subscribeFluidSynthEngine: () => () => {} }));
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); fluidMock.engine = null; });
// The menu shows a hidden "Name *" entry while the chosen sound has edits.
const shownSound = picker => picker.selectedOptions[0]?.textContent.replace(/ \*$/, "");
const builtinValue = name => `builtin:${BUILTIN_USER_SOUNDS.findIndex(sound => sound.name === name)}`;

it("does not count a bank remembered from an earlier session as an edit of the selected sound", () => {
  const defaults = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Default");
  localStorage.setItem("fluidsynth_last_soundfont_source", JSON.stringify({ name: "Other.sf2", url: "" }));
  render(<UserSounds settings={{ ...defaults.settings }} onApply={vi.fn()} />);
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
});

it("keeps maximum-length copies and imported sounds distinct and selectable", async () => {
  const { container } = render(<UserSounds settings={{}} onApply={vi.fn()} />);
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "x".repeat(200) } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  const copied = loadUserSounds()[1];
  expect(copied.name).toBe(`${"x".repeat(198)} 2`);
  expect(screen.getByLabelText("User sounds").value).toBe(`user:${copied.name}`);
  fireEvent.change(container.querySelector('input[type="file"]'), {
    target: { files: [{ text: async () => JSON.stringify(loadUserSounds()[0]) }] },
  });
  await waitFor(() => expect(loadUserSounds()).toHaveLength(3));
  expect(loadUserSounds()[2].name).toBe(`${"x".repeat(198)} 3`);
  expect(new Set(loadUserSounds().map(sound => sound.name)).size).toBe(3);
});

it("keeps live Mod wheel movement clean while saved brightness edits remain dirty", () => {
  localStorage.setItem("osc_brightness", "0.2");
  const props = { settings: {}, onApply: vi.fn() };
  const view = render(<UserSounds {...props} oscBrightness={0.2} />);
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Harpsichord" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  view.rerender(<UserSounds {...props} oscBrightness={1} />);
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(loadUserSounds()[1].settings.osc_brightness).toBe(0.2);
  localStorage.setItem("osc_brightness", "0.7");
  view.rerender(<UserSounds {...props} settings={{ osc_brightness: 0.7 }} oscBrightness={0.7} />);
  expect(screen.getByLabelText("Unsaved sound changes")).toBeTruthy();
  localStorage.setItem("osc_brightness", "0.2");
  view.rerender(<UserSounds {...props} oscBrightness={1} />);
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
});

it.each(["Hammond", "Test Tone"])("recalls and reloads %s cleanly with a different SoundFont kept warm", soundName => {
  fluidMock.engine = { soundfontSource: { name: "PlainsoundSrutibox.sf2" },
    selectedPreset: { bank: 0, program: 3 }, volume: 100, reverb: 20,
    smoothing: { pressureMs: 0, expressionMs: 0, minimumMs: 0 } };
  const soundIndex = BUILTIN_USER_SOUNDS.findIndex(sound => sound.name === soundName);
  function WorkingSound() {
    const [settings, setSettings] = useState({});
    return <>
      <UserSounds settings={settings} onApply={sound => setSettings(sound.settings)} />
      <button onClick={() => setSettings(current => ({ ...current, dsf_attack: 73 }))}>Edit attack</button>
    </>;
  }
  render(<WorkingSound />);
  fireEvent.change(screen.getByLabelText("User sounds"), { target: { value: `builtin:${soundIndex}` } });
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  expect(screen.getByRole("option", { name: soundName })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit attack" }));
  expect(screen.getByLabelText("Unsaved sound changes")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reload selected sound" }));
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  expect(screen.getByRole("option", { name: soundName })).toBeTruthy();
  expect(fluidMock.engine.selectedPreset).toEqual({ bank: 0, program: 3 });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(loadUserSounds()[0].soundfont).toEqual(BUILTIN_USER_SOUNDS[soundIndex].soundfont);
});

it("marks edited sounds, clears the marker on revert, and saves the working state", () => {
  const onApply = vi.fn();
  const view = render(<UserSounds settings={{ dsf_attack: 37 }} onApply={onApply} />);
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Warm" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  view.rerender(<UserSounds settings={{ dsf_attack: 80 }} onApply={onApply} />);
  expect(screen.getByLabelText("Unsaved sound changes")).toBeTruthy();
  view.rerender(<UserSounds settings={{ dsf_attack: 37 }} onApply={onApply} />);
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  view.rerender(<UserSounds settings={{ dsf_attack: 80 }} onApply={onApply} />);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  expect(loadUserSounds()[0].settings.dsf_attack).toBe(80);
});

it("reloads the saved sound and its text drafts without saving current changes", () => {
  const onApply = vi.fn();
  const view = render(<UserSounds settings={{ dsf_attack: 37 }} onApply={onApply} />);
  const reload = screen.getByRole("button", { name: "Reload selected sound" });
  expect(reload.disabled).toBe(false);
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Warm" } });
  fireEvent.input(screen.getByLabelText("Sound description"), { target: { value: "A quiet organ\nWith a sine tone" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  const saved = loadUserSounds()[0];
  expect(saved.description).toBe("A quiet organ\nWith a sine tone");
  view.rerender(<UserSounds settings={{ dsf_attack: 200 }} onApply={onApply} />);
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Unsaved" } });
  fireEvent.input(screen.getByLabelText("Sound description"), { target: { value: "Changed" } });
  fireEvent.click(reload);
  expect(onApply).toHaveBeenLastCalledWith(saved);
  view.rerender(<UserSounds settings={saved.settings} onApply={onApply} />);
  expect(screen.getByLabelText("Sound name").value).toBe("Warm");
  expect(screen.getByLabelText("Sound description").value).toBe(saved.description);
  expect(loadUserSounds()).toEqual([saved]);
  fireEvent.change(screen.getByLabelText("User sounds"), { target: { value: builtinValue("Test Tone") } });
  fireEvent.click(reload);
  expect(onApply).toHaveBeenCalledTimes(3);
  expect(onApply.mock.calls[2][0].name).toBe("Test Tone");
  expect(screen.getByLabelText("Sound description").value).toBe("");
});

it("saves, names, copies, recalls and deletes sound snapshots", () => {
  const onApply = vi.fn();
  render(<UserSounds settings={{ dsf_attack: 37 }} oscBrightness={0.4} onApply={onApply} />);
  expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(false);
  for (const name of ["Save", "Save as copy", "Export .json"])
    expect(screen.getByRole("button", { name }).closest("fieldset").querySelector("legend").textContent).toBe("Built-in & User Sounds");
  expect(screen.getByLabelText("Sound description").closest("fieldset").querySelector("legend").textContent).toBe("Name and Description");
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Warm" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(loadUserSounds()[0].settings.dsf_attack).toBe(37);
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Warm", "Warm 2"]);
  fireEvent.change(screen.getByLabelText("User sounds"), { target: { value: "user:Warm" } });
  expect(onApply).toHaveBeenCalledWith(loadUserSounds()[0]);
  expect(screen.getByLabelText("Sound name").value).toBe("Warm");
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Warm 2"]);
  expect(shownSound(screen.getByLabelText("User sounds"))).toBe("Default");
  expect(onApply).toHaveBeenLastCalledWith(defaultSound);
  expect(onApply.mock.lastCall[0].settings).toMatchObject({
    output_sample: false,
    dsf_attack: defaultSound.settings.dsf_attack,
  });
});

it("exports the current named sound and imports without replacing equal names or applying it", async () => {
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sound");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const onApply = vi.fn();
  const { container } = render(<UserSounds settings={{ dsf_attack: 91 }} onApply={onApply} />);
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Bright" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  fireEvent.click(screen.getByRole("button", { name: "Export .json" }));
  expect(create.mock.calls[0][0].type).toBe("application/json");
  expect(click.mock.instances[0].download).toBe("bright.json");
  fireEvent.change(container.querySelector('input[type="file"]'), {
    target: { files: [{ text: async () => JSON.stringify(loadUserSounds()[0]) }] },
  });
  await waitFor(() => expect(loadUserSounds()).toHaveLength(2));
  expect(loadUserSounds()[1].name).toBe("Bright 2");
  expect(onApply).not.toHaveBeenCalled();
  create.mockRestore(); click.mockRestore();
});


it("imports the good files, renames a built-in name and reports the skipped ones", async () => {
  const { container } = render(<UserSounds settings={{}} onApply={vi.fn()} />);
  const hammond = toUserSoundFile(BUILTIN_USER_SOUNDS.find(sound => sound.name === "Hammond"));
  const files = [
    { name: "hammond.json", text: async () => JSON.stringify({ ...hammond, id: undefined }) },
    { name: "tuning.json", text: async () => JSON.stringify({ type: "hexatone-tuning", version: 1, name: "T", scale: ["2/1"] }) },
  ];
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files } });
  const report = await screen.findByText(
    "Imported 1 sound. Renamed 1: Hammond → Hammond 2. Skipped 1: tuning.json: This is a Hexatone tuning file, not a sound file.",
  );
  expect(report.className).toBe("preset-notice settings-form__feedback");
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Hammond 2"]);
});
it("always offers factory defaults and a fixed sine test tone above the user sounds", () => {
  const onApply = vi.fn();
  render(<UserSounds settings={{ dsf_timbre: 0.9 }} onApply={onApply} />);
  const menu = screen.getByLabelText("User sounds");
  expect([...menu.querySelectorAll("optgroup")].map(group => group.label)).toEqual(["Built-in"]);
  expect([...menu.options].filter(option => !option.hidden).map(option => option.textContent)).toEqual([
    "Off", "Built-in Samples", "Default", "Reed Organ", "Hammond", "Baroque Organ", "Harpsichord",
    "Test Tone", "Soft Sine ISO226",
  ]);
  fireEvent.change(menu, { target: { value: builtinValue("Test Tone") } });
  expect(onApply.mock.calls[0][0].settings).toMatchObject({
    output_dsf: true, output_sample: false, output_fluidsynth: false, output_osc: false,
    dsf_expressionMode: "bypass",
    // The Test Tone's level (0.35) is the top of the DSF Volume fader.
    dsf_volume: 1, dsf_timbre: 0, dsf_volumeEnvelope: false, dsf_timbreEnvelope: false,
    dsf_velocityToVolume: 0, dsf_velocityToTimbre: 0, dsf_pressureToVolume: 0, dsf_pressureToTimbre: .5, dsf_expressionY: 0,
  });
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  fireEvent.change(menu, { target: { value: builtinValue("Default") } });
  expect(onApply.mock.calls[1][0].settings).toMatchObject({
    dsf_timbre: 0.25, dsf_attack: 30, dsf_volumeEnvelope: true, output_sample: false,
  });
  expect(onApply.mock.calls[1][0].soundfont).toMatchObject({
    name: "PlainsoundOrgan.sf2", preset: "0:1",
    fallback: { name: "PlainsoundOrganGedackt.sf2", preset: "0:1" },
  });
  fireEvent.change(menu, { target: { value: builtinValue("Reed Organ") } });
  expect(onApply.mock.calls[2][0]).toMatchObject({
    sampleVolume: 0.35,
    settings: {
      output_dsf: true,
      output_sample: true,
      output_fluidsynth: true,
      output_osc: true,
      instrument: "WMRIByzantineST",
      sample_attack_ms: 490,
      sample_release_ms: 100,
      dsf_expressionMode: "envelopes",
      // Level 0.05 as a fader position.
      dsf_volume: expect.closeTo(Math.sqrt(0.05 / 0.35), 12),
      dsf_iso226: 0.25,
      dsf_volumeEnvelope: true,
      dsf_attack: 180,
      dsf_decay: 400,
      dsf_sustain: 1.5,
      dsf_release: 4,
      dsf_partials: 1024,
      dsf_timbre: 0.3,
      dsf_timbreTiltFrequency: 895,
      dsf_timbreTiltAmount: 0,
      dsf_timbreEnvelope: true,
      dsf_timbrePeakOffset: -0.1,
      dsf_timbreAttack: 75,
      dsf_timbreDecay: 5000,
      dsf_timbreSustainOffset: 0.05,
      dsf_timbreRelease: 15,
      dsf_velocityToVolume: 0.5,
      dsf_velocityToTimbre: 0.52,
      dsf_velocityToAttack: 0.5,
      dsf_releaseVelocityToRelease: 0.5,
      dsf_pressureToVolume: 1.33,
      dsf_pressureToVolumeCurve: 0.5,
      dsf_pressureToTimbre: 0.41,
      dsf_timbreLag: 200,
      dsf_releaseAmount: 0.16,
      dsf_releaseSpeed: 8,
      dsf_releaseDuration: 180,
      dsf_expressionY: 0.35,
      dsf_generateYZ: true,
      osc_volume_pluck: 0,
      osc_volume_buzz: 0.15,
      osc_volume_formant: 0.35,
      osc_volume_saw: 0.1,
      osc_volume_reed: 0.5,
      osc_releaseEnvelope: 0.79,
      osc_releaseTime: 0.12,
    },
  });
  fireEvent.change(menu, { target: { value: builtinValue("Hammond") } });
  expect(onApply.mock.calls[3][0]).toMatchObject({
    sampleVolume: 0.5,
    settings: {
      output_dsf: true,
      output_sample: true,
      output_fluidsynth: false,
      output_osc: false,
      instrument: "hammond",
      sample_attack_ms: 0,
      sample_release_ms: 3,
      dsf_expressionMode: "envelopes",
      dsf_volume: expect.closeTo(Math.sqrt(0.15 / 0.35), 12),
      dsf_iso226: 0.4,
      dsf_volumeEnvelope: true,
      dsf_attack: 4,
      dsf_decay: 6,
      dsf_sustain: 0.75,
      dsf_release: 4,
      dsf_partials: 9,
      dsf_timbre: 0.203,
      dsf_timbreTiltFrequency: 321,
      dsf_timbreTiltAmount: -0.25,
      dsf_timbreEnvelope: true,
      dsf_timbrePeakOffset: 0.6,
      dsf_timbreAttack: 5,
      dsf_timbreDecay: 4,
      dsf_timbreSustainOffset: 0.12,
      dsf_timbreRelease: 2,
      dsf_velocityToVolume: 0.25,
      dsf_velocityToTimbre: 0.64,
      dsf_velocityToAttack: 0.5,
      dsf_releaseVelocityToRelease: 0.5,
      dsf_pressureToVolume: 0.33,
      dsf_pressureToVolumeCurve: 0.5,
      dsf_pressureToTimbre: 0.6,
      dsf_timbreLag: 0,
      dsf_releaseAmount: 0.1,
      dsf_releaseSpeed: 0.6,
      dsf_releaseDuration: 1.8,
      dsf_expressionY: 0,
      dsf_generateYZ: false,
    },
  });
  fireEvent.change(menu, { target: { value: builtinValue("Baroque Organ") } });
  expect(onApply.mock.calls[4][0].settings).toMatchObject({
    output_dsf: true,
    output_sample: false,
    output_fluidsynth: true,
    output_osc: true,
    dsf_expressionMode: "envelopes",
    dsf_volume: expect.closeTo(Math.sqrt(0.15 / 0.35), 12),
    dsf_iso226: 0.5,
    dsf_volumeEnvelope: true,
    dsf_attack: 60,
    dsf_decay: 1500,
    dsf_sustain: 1.5,
    dsf_release: 120,
    dsf_partials: 1024,
    dsf_timbre: 0.25,
    dsf_timbreTiltFrequency: 1000,
    dsf_timbreTiltAmount: 0,
    dsf_timbreEnvelope: true,
    dsf_timbrePeakOffset: 0.15,
    dsf_timbreAttack: 60,
    dsf_timbreDecay: 200,
    dsf_timbreSustainOffset: -0.5,
    dsf_timbreRelease: 30,
    dsf_velocityToVolume: 0,
    dsf_velocityToTimbre: 0,
    dsf_velocityToAttack: 0.5,
    dsf_releaseVelocityToRelease: 0.5,
    dsf_pressureToVolume: 0.33,
    dsf_pressureToVolumeCurve: 0.5,
    dsf_pressureToTimbre: 0.4,
    dsf_timbreLag: 150,
    dsf_releaseAmount: 0,
    dsf_releaseSpeed: 0,
    dsf_releaseDuration: 0,
    dsf_expressionY: 0,
    dsf_generateYZ: true,
  });
  fireEvent.change(menu, { target: { value: builtinValue("Harpsichord") } });
  expect(onApply.mock.calls[5][0].settings).toMatchObject({
    output_dsf: true,
    output_sample: false,
    output_fluidsynth: true,
    output_osc: true,
    dsf_expressionMode: "envelopes",
    dsf_volume: expect.closeTo(Math.sqrt(0.14 / 0.35), 12),
    dsf_iso226: 0,
    dsf_volumeEnvelope: true,
    dsf_attack: 10,
    dsf_decay: 910,
    dsf_sustain: 0.02,
    dsf_release: 485,
    dsf_partials: 1024,
    dsf_timbre: 0.5,
    dsf_timbreTiltFrequency: 248,
    dsf_timbreTiltAmount: -0.41,
    dsf_timbreEnvelope: true,
    dsf_timbrePeakOffset: -0.25,
    dsf_timbreAttack: 260,
    dsf_timbreDecay: 105,
    dsf_timbreSustainOffset: -0.66,
    dsf_timbreRelease: 4,
    dsf_velocityToVolume: expect.closeTo(11 / 120, 12), // 1.1 dB of 12 dB
    dsf_velocityToTimbre: 0.6,
    dsf_velocityToAttack: 0,
    dsf_releaseVelocityToRelease: 0.5,
    dsf_pressureToVolume: 0.5,
    dsf_pressureToVolumeCurve: 0.5,
    dsf_pressureToTimbre: 0.5,
    dsf_timbreLag: 0,
    dsf_releaseAmount: 0,
    dsf_releaseSpeed: 8,
    dsf_releaseDuration: 180,
    dsf_expressionY: 1,
    dsf_generateYZ: false,
    osc_volume_pluck: 0.5,
    osc_volume_buzz: 0.2,
    osc_volume_formant: 0.12,
    osc_volume_saw: 0,
    osc_brightness: 1,
    osc_releaseEnvelope: 0.5,
    osc_releaseRasterOnly: false,
    osc_retrigger_buzz_formant: false,
    osc_releaseTime: 2,
  });
  expect(loadUserSounds()).toEqual([]);
});

it("saves built-in sounds as user copies with either Save action", () => {
  render(<UserSounds settings={{}} onApply={vi.fn()} />);
  const menu = screen.getByLabelText("User sounds");
  for (const value of ["Default", "Reed Organ"].map(builtinValue)) {
    fireEvent.change(menu, { target: { value } });
    expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Save as copy" }).disabled).toBe(false);
  }
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "My test tone" } });
  expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["My test tone"]);
  expect(menu.value).toBe("user:My test tone");
  expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(false);
});

it("renames the selected sound with Save and preserves it with Save as copy", () => {
  const props = { settings: { dsf_attack: 37 }, onApply: vi.fn() };
  const view = render(<UserSounds {...props} />);
  const name = screen.getByLabelText("Sound name");
  fireEvent.input(name, { target: { value: "Warm" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  view.rerender(<UserSounds {...props} settings={{ dsf_attack: 85 }} />);
  fireEvent.input(name, { target: { value: "Renamed" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Renamed"]);
  expect(loadUserSounds()[0].settings.dsf_attack).toBe(85);
  expect(screen.getByLabelText("User sounds").value).toBe("user:Renamed");
  fireEvent.input(name, { target: { value: "Separate copy" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Renamed", "Separate copy"]);
  fireEvent.input(name, { target: { value: "Renamed" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByRole("alert").textContent).toContain("already exists");
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Renamed", "Separate copy"]);
});

it("numbers a built-in sound's name when a user sound is saved under it", () => {
  render(<UserSounds settings={{}} onApply={vi.fn()} />);
  const name = screen.getByLabelText("Sound name");
  fireEvent.input(name, { target: { value: "Mine" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  fireEvent.input(name, { target: { value: "Reed Organ" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Reed Organ 2"]);
  expect(screen.getByLabelText("User sounds").value).toBe("user:Reed Organ 2");
});

it("shows Default until another sound is selected and restores edited state without recalling the saved patch", () => {
  const onApply = vi.fn();
  const defaults = defaultSound;
  const initial = render(<UserSounds settings={{ ...defaults.settings, fluidsynth_preset: "0:0" }} onApply={onApply} />);
  expect(screen.getByLabelText("User sounds").value).toBe(builtinValue("Default"));
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  fireEvent.change(screen.getByLabelText("User sounds"), { target: { value: builtinValue("Hammond") } });
  fireEvent.input(screen.getByLabelText("Sound description"), { target: { value: "Working draft" } });
  initial.unmount();

  const hammond = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Hammond");
  const restored = render(<UserSounds settings={{ ...hammond.settings, dsf_attack: 99 }} onApply={onApply} />);
  expect(shownSound(screen.getByLabelText("User sounds"))).toBe("Hammond");
  expect(screen.getByLabelText("Unsaved sound changes")).toBeTruthy();
  expect(screen.getByLabelText("Sound description").value).toBe("Working draft");
  expect(onApply).toHaveBeenCalledOnce();
  restored.unmount();

  localStorage.setItem(SOUND_RESTORE_KEY, "false");
  applyIOReloadPolicy({ navigationType: "reload" });
  expect(sessionStorage.getItem(ACTIVE_SOUND_KEY)).toBeNull();
  render(<UserSounds settings={defaults.settings} onApply={onApply} />);
  expect(screen.getByLabelText("User sounds").value).toBe(builtinValue("Default"));
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
});

it("restores a saved user sound and its local bank before the engine starts", () => {
  const onApply = vi.fn();
  const settings = { output_fluidsynth: true, fluidsynth_preset: "0:2" };
  // A local bank chosen deliberately in Current SoundFont, not yet loaded.
  const local = JSON.stringify({ name: "Local.sf2", url: "" });
  localStorage.setItem("fluidsynth_last_soundfont_source", local);
  sessionStorage.setItem("fluidsynth_last_soundfont_source", local);
  sessionStorage.setItem("hexatone_manual_soundfont", local);
  const view = render(<UserSounds settings={settings} onApply={onApply} />);
  fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Local organ" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  view.unmount();

  render(<UserSounds settings={settings} onApply={onApply} />);
  expect(screen.getByLabelText("User sounds").value).toBe("user:Local organ");
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  expect(loadUserSounds()[0].soundfont).toMatchObject({ name: "Local.sf2", preset: "0:2" });
  expect(onApply).not.toHaveBeenCalled();
});

it.each(["mouse", "keyboard"])("keeps the native picker stable during %s selection", input => {
  const onApply = vi.fn();
  const defaults = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Default");
  const readTimbre = vi.fn(() => defaults.settings.dsf_timbre);
  const settings = { ...defaults.settings, get dsf_timbre() { return readTimbre(); } };
  const view = render(<UserSounds settings={settings} onApply={onApply} />);
  const picker = screen.getByRole("combobox", { name: "User sounds" });
  expect(picker.closest("label")).toBeNull();
  const observer = new MutationObserver(() => {});
  observer.observe(picker, { subtree: true, attributes: true, childList: true, characterData: true });
  readTimbre.mockClear();
  if (input === "mouse") {
    fireEvent.pointerDown(picker);
    fireEvent.mouseDown(picker);
  }
  act(() => picker.focus());
  if (input === "keyboard") fireEvent.keyDown(picker, { key: "ArrowDown", code: "ArrowDown" });
  expect(readTimbre).not.toHaveBeenCalled();

  // Browsing the native list is not the same as committing a patch change.
  picker.value = builtinValue("Hammond");
  view.rerender(<UserSounds settings={{ ...settings, dsf_timbre: 0.9 }} onApply={onApply} />);
  expect(screen.getByLabelText("Unsaved sound changes")).toBeTruthy();
  if (input === "mouse") fireEvent.mouseUp(picker);
  expect(screen.getByRole("combobox", { name: "User sounds" })).toBe(picker);
  expect(document.activeElement).toBe(picker);
  expect(picker.value).toBe(builtinValue("Hammond"));
  expect(onApply).not.toHaveBeenCalled();
  // A native popup may briefly take focus. This must not rename its options.
  act(() => picker.blur());
  expect(observer.takeRecords()).toEqual([]);
  observer.disconnect();

  fireEvent.change(picker, { target: { value: builtinValue("Harpsichord") } });
  expect(onApply).toHaveBeenCalledExactlyOnceWith(BUILTIN_USER_SOUNDS.find(sound => sound.name === "Harpsichord"));
  expect(picker.value).toBe(builtinValue("Harpsichord"));
});

it("restores the active sound in the native picker when recall fails", () => {
  const onApply = vi.fn(() => { throw new Error("Sound unavailable"); });
  render(<UserSounds settings={{}} onApply={onApply} />);
  const picker = screen.getByRole("combobox", { name: "User sounds" });
  fireEvent.change(picker, { target: { value: builtinValue("Harpsichord") } });
  expect(shownSound(picker)).toBe("Default");
  expect(screen.getByRole("alert").textContent).toBe("Sound unavailable");
});

it("shows the dirty star between edits and excludes it from saved names", () => {
  const props = { settings: { dsf_attack: 37 }, onApply: vi.fn() };
  const view = render(<UserSounds {...props} />);
  const name = screen.getByLabelText("Sound name");
  fireEvent.input(name, { target: { value: "Warm" } });
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  view.rerender(<UserSounds {...props} settings={{ dsf_attack: 80 }} />);
  expect(name.value).toBe("Warm *");
  fireEvent.focus(name);
  expect(name.value).toBe("Warm");
  fireEvent.blur(name);
  expect(name.value).toBe("Warm *");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(name.value).toBe("Warm");
  view.rerender(<UserSounds {...props} settings={{ dsf_attack: 81 }} />);
  fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
  expect(loadUserSounds().map(sound => sound.name)).toEqual(["Warm", "Warm 2"]);
});

it("coalesces a controller burst, clears the star on return, and skips checks while hidden", async () => {
  const { markAudioTestStage, setLatencyMeasurementEnabled, audioRuntimeReport } = await import("../shared/audio/runtime-diagnostics.js");
  const saved = defaultSound;
  let timbre = saved.settings.dsf_timbre;
  const session = { changes: new EventTarget(), settings: base => ({ ...base, dsf_timbre: timbre }) };
  const props = { settings: saved.settings, onApply: vi.fn(), soundSession: session };
  const view = render(<UserSounds {...props} />);
  setLatencyMeasurementEnabled(true);
  markAudioTestStage("Sound edit sweep");
  const counts = () => audioRuntimeReport().testStages.at(-1).counts;
  const sweep = value => act(() => {
    timbre = value;
    for (let index = 0; index < 64; index++) session.changes.dispatchEvent(new Event("change"));
  });
  try {
    sweep(0.82);
    await screen.findByLabelText("Unsaved sound changes");
    sweep(saved.settings.dsf_timbre);
    await waitFor(() => expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull());
    expect(counts()).toMatchObject({ soundDirtyChecks: 2, soundDirtyTransitions: 2 });
    view.rerender(<UserSounds {...props} nameVisible={false} />);
    sweep(0.9);
    await new Promise(requestAnimationFrame);
    expect(counts().soundDirtyChecks).toBe(2);
    view.rerender(<UserSounds {...props} />);
    expect(screen.getByLabelText("Unsaved sound changes")).toBeTruthy();
    sweep(0.66);
    fireEvent.click(screen.getByRole("button", { name: "Save as copy" }));
    expect(loadUserSounds()[0].settings.dsf_timbre).toBe(0.66);
  } finally { setLatencyMeasurementEnabled(false); }
});

it("lets an edited sound be chosen again from the menu to reload it", () => {
  const index = BUILTIN_USER_SOUNDS.findIndex(sound => sound.name === "Hammond");
  function WorkingSound() {
    const [settings, setSettings] = useState({});
    return <>
      <UserSounds settings={settings} onApply={sound => setSettings(sound.settings)} />
      <button onClick={() => setSettings(current => ({ ...current, output_osc: !current.output_osc }))}>Toggle engine</button>
    </>;
  }
  render(<WorkingSound />);
  const picker = screen.getByLabelText("User sounds");
  fireEvent.change(picker, { target: { value: `builtin:${index}` } });
  expect(picker.value).toBe(`builtin:${index}`);
  fireEvent.click(screen.getByRole("button", { name: "Toggle engine" }));
  expect(screen.getByLabelText("Unsaved sound changes")).toBeTruthy();
  expect(picker.selectedOptions[0].textContent).toBe("Hammond *");
  fireEvent.change(picker, { target: { value: `builtin:${index}` } });
  expect(screen.queryByLabelText("Unsaved sound changes")).toBeNull();
  expect(picker.value).toBe(`builtin:${index}`);
});

it("names the SoundFont of a sound that uses FluidSynth while FluidSynth is off", () => {
  const defaults = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Default");
  const view = render(<UserSounds settings={{ ...defaults.settings, output_fluidsynth: false }} onApply={vi.fn()} />);
  expect(screen.getByRole("status").textContent).toMatch(/^Uses SoundFont .+; FluidSynth is off\.$/);
  view.rerender(<UserSounds settings={{ ...defaults.settings, output_fluidsynth: true }} onApply={vi.fn()} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("cancels a name edit without undoing a later controller recall", () => {
  const soundRecall = { selectionChanges: new EventTarget(), changes: new EventTarget(), state: {} };
  render(<nav {...sidebarEntryProps}>
    <UserSounds settings={{ dsf_attack: 37 }} soundRecall={soundRecall} onApply={vi.fn()} />
  </nav>);
  const name = screen.getByLabelText("Sound name");
  const original = name.value;
  act(() => name.focus());
  fireEvent.input(name, { target: { value: "Replacement" } });
  fireEvent.keyDown(name, { key: "Escape" });
  expect(name.value).toBe(original);
  act(() => name.focus());
  fireEvent.input(name, { target: { value: "Another edit" } });
  soundRecall.selection = { selection: builtinValue("Hammond"), name: "Hammond", description: "" };
  act(() => soundRecall.selectionChanges.dispatchEvent(new Event("change")));
  fireEvent.keyDown(name, { key: "Escape" });
  expect(name.value.replace(/ \*$/, "")).toBe("Hammond");
});

it("floats Save User Sound below the engines, copies a built-in and then updates the copy", () => {
  let observe;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback) { observe = callback; }
    observe() {}
    disconnect() {}
  });
  try {
    const defaults = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Default");
    render(<UserSounds settings={defaults.settings}><div>Last engine</div></UserSounds>);
    act(() => observe([{ isIntersecting: true }]));
    expect(screen.queryByText("Save User Sound")).toBeNull();
    act(() => observe([{ isIntersecting: false }]));
    const button = screen.getByRole("button", { name: "Save User Sound" });
    expect(screen.getByText("Last engine").compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.input(screen.getByLabelText("Sound name"), { target: { value: "Live" } });
    expect(button.parentElement.textContent).toContain("Edited");
    fireEvent.click(button);
    expect(loadUserSounds().map(sound => sound.name)).toEqual(["Live"]);
    expect(button.parentElement.textContent).toContain("Saved");
    fireEvent.input(screen.getByLabelText("Sound description"), { target: { value: "Second take" } });
    expect(button.parentElement.textContent).toContain("Edited");
    fireEvent.click(button);
    expect(loadUserSounds().map(sound => sound.description)).toEqual(["Second take"]);
    expect(button.parentElement.textContent).toContain("Saved");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("starts clean before and after the first Default bank loads and only prompts for genuine edits", async () => {
  const { default: settings } = await import("../shared/persistence/session-defaults.js");
  const { soundState } = await import("../shared/workspace/sound-state.js");
  const source = { sound: { settings } };
  const working = soundState(source);
  expect(working.capture()).toEqual(working.selectedSound);
  expect(working.isDirty()).toBe(false);
  const changes = new EventTarget();
  render(<UserSounds settings={settings} workingSoundChanges={changes} onApply={vi.fn()} />);
  expect(screen.getByLabelText("Sound name").value).toBe("Default");
  fluidMock.engine = { soundfontId: 1, soundfontSource: { name: "PlainsoundOrganGedackt.sf2" },
    selectedPreset: { bank: 0, program: 1 }, volume: 100, reverb: 20 };
  changes.dispatchEvent(new Event("change"));
  expect(working.isDirty()).toBe(false);
  expect(screen.getByLabelText("Sound name").value).toBe("Default");
  fluidMock.engine.selectedPreset.program = 3;
  changes.dispatchEvent(new Event("change"));
  expect(working.isDirty()).toBe(true);
  await waitFor(() => expect(screen.getByLabelText("Sound name").value).toBe("Default *"));
});
