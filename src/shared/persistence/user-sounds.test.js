import { offeredSoundfonts } from "../audio/fluidsynth/soundfont-catalog.js";
import { toUserSoundFile } from "./user-sound-format.js";
import { beforeEach, expect, it } from "vitest";
import { BUILTIN_USER_SOUNDS, defaultSound, availableUserSoundName, cachedUserSounds, orderedUserSounds, captureUserSound, normalizeUserSound, parseUserSounds, loadUserSounds, saveUserSounds, userSoundHasChanges } from "./user-sounds.js";
import { builtinSoundDefinitions } from "../../sounds_tab/library/index.js";
import { saveLibraryOrder } from "./library-order.js";
beforeEach(() => localStorage.clear());

it("keeps copy names unique within the saved format's length limit", () => {
  const base = "x".repeat(200);
  const records = [{ name: base }, ...Array.from({ length: 8 }, (_, i) => ({ name: `${base.slice(0, 198)} ${i + 2}` }))];
  const name = availableUserSoundName(base, records);
  expect(name).toBe(`${base.slice(0, 197)} 10`);
  expect(name).toHaveLength(200);
  const sound = captureUserSound(name, {});
  expect(normalizeUserSound(sound).name).toBe(name);
});

it("normalizes truncated names idempotently when the cutoff lands on whitespace", () => {
  const sound = captureUserSound(`${"x".repeat(199)} more`, {});
  expect(sound.name).toBe("x".repeat(199));
  expect(normalizeUserSound(sound)).toEqual(sound);
});

it.each([
  ["Windows NT", "PlainsoundOrgan.sf2", "PlainsoundOrganPrincipal.sf2"],
  ["iPhone", "PlainsoundOrganPrincipal.sf2", "PlainsoundOrgan16.sf2"],
  ["Android", "PlainsoundOrganPrincipal.sf2", "PlainsoundOrgan16.sf2"],
])("prefers the appropriate Baroque Organ bank on %s", (userAgent, primary, fallback) => {
  const sounds = builtinSoundDefinitions({ userAgent });
  const index = sounds.findIndex(sound => sound.name === "Baroque Organ");
  expect(sounds[index - 1].name).toBe("Hammond");
  expect(sounds[index].soundfont).toMatchObject({ name: primary, preset: "0:3",
    fallback: { name: fallback, preset: "0:3" } });
});

it.each([
  ["AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15", ""],
  ["AppleWebKit/537.36 Chrome/131.0 Safari/537.36", ""],
  ["Gecko/20100101 Firefox/133.0", ""],
])("offers and recalls the desktop browser's edition for both full banks (%s)", (userAgent, suffix) => {
  const device = { userAgent, platform: "MacIntel" };
  const names = offeredSoundfonts(device);
  const sounds = builtinSoundDefinitions(device);
  for (const [sound, bank] of [["Default", "PlainsoundOrgan"], ["Harpsichord", "PlainsoundHarpsichord"]]) {
    const name = bank + suffix + ".sf2";
    expect(names).toContain(name);
    expect(names).not.toContain(bank + (suffix ? "" : "16") + ".sf2");
    expect(sounds.find(item => item.name === sound).soundfont.name).toBe(name);
  }
});

it.each(["Windows NT", "iPhone", "Android"])("uses the corresponding Lute program in the 16-bit Harpsichord bank on %s", userAgent => {
  const { soundfont } = builtinSoundDefinitions({ userAgent }).find(sound => sound.name === "Harpsichord");
  const full = { name: "PlainsoundHarpsichord.sf2", preset: "0:3" };
  const slim = { name: "PlainsoundHarpsichordLute.sf2", preset: "0:0" };
  expect(soundfont).toEqual(userAgent === "Windows NT" ? { ...full, fallback: slim } : { ...slim, fallback: full });
});

it.each(["Default", "Harpsichord"])("captures the equivalent %s bank and drops its fallback after a patch edit", name => {
  const saved = BUILTIN_USER_SOUNDS.find(sound => sound.name === name);
  const [bank, program] = saved.soundfont.fallback.preset.split(":").map(Number);
  const engine = { soundfontSource: { name: saved.soundfont.fallback.name },
    selectedPreset: { bank, program } };
  const options = { id: saved.id, engine, referenceSoundfont: saved.soundfont };
  const captured = captureUserSound(saved.name, saved.settings, options);
  expect(captured).toEqual(saved);
  expect(userSoundHasChanges(captured, saved)).toBe(false);
  engine.selectedPreset.program = 7;
  const edited = captureUserSound(saved.name, saved.settings, options);
  expect(edited.soundfont.fallback).toBeUndefined();
  expect(edited.soundfont.preset).toBe("0:7");
  expect(userSoundHasChanges(edited, saved)).toBe(true);
});

it("compares sound settings independently of object property order", () => {
  const saved = captureUserSound("Same sound", {});
  const current = { ...saved, settings: Object.fromEntries(Object.entries(saved.settings).reverse()) };
  expect(userSoundHasChanges(current, saved)).toBe(false);
  current.settings.dsf_timbre = 0.9;
  expect(userSoundHasChanges(current, saved)).toBe(true);
});

it("round-trips all four sounds, live levels and SoundFont controls without unrelated settings", () => {
  localStorage.setItem("synth_volume", "0.31");
  localStorage.setItem("osc_volume_buzz", "0.18");
  localStorage.setItem("osc_brightness", "0.81");
  const sound = captureUserSound("  Organ and sine  ", {
    output_dsf: false, output_sample: true, output_fluidsynth: true, output_osc: true,
    dsf_attack: 73, dsf_timbreSustainOffset: -0.8, dsf_partials: 512,
    dsf_timbreTiltFrequency: 432, dsf_timbreTiltAmount: -0.25,
    dsf_expressionMode: "pressure", dsf_pressureToVolumeCurve: .73, instrument: "hammond",
    osc_retrigger_buzz_formant: true, osc_releaseTime: 2,
    midiin_device: "Private MIDI port", scale: [1, 2], fundamental: 123,
    osc_bridge_url: "ws://private-host", bridge_token: "secret",
  }, {
    description: "Organ layered with sine\nFor rehearsal",
    engine: { soundfontSource: { name: "PlainsoundOrgan.sf2", arrayBuffer() {} },
      selectedPreset: { bank: 2, program: 7 }, volume: 63, reverb: 11,
      smoothing: { pressureMs: 300, expressionMs: 200, minimumMs: 40 } },
  });
  expect(sound.name).toBe("Organ and sine");
  expect(sound.description).toBe("Organ layered with sine\nFor rehearsal");
  expect(sound.settings).toMatchObject({ dsf_attack: 73, dsf_timbreSustainOffset: -0.8,
    dsf_partials: 512, dsf_expressionMode: "pressure", dsf_pressureToVolumeCurve: .73,
    dsf_timbreTiltFrequency: 432, dsf_timbreTiltAmount: -0.25,
    osc_volume_buzz: 0.18, osc_brightness: 0.81, instrument: "hammond",
    output_dsf: false, osc_releaseTime: 2 });
  expect(JSON.parse(sound.settings.dsf_expressionProfiles).pressure).not.toHaveProperty("attack");
  expect(sound.sampleVolume).toBe(0.31);
  expect(sound.soundfont).toEqual({ name: "PlainsoundOrgan.sf2", preset: "2:7", volume: 63,
    reverb: 11, smoothing: { pressureMs: 300, expressionMs: 200, minimumMs: 40 } });
  const json = JSON.stringify(sound);
  for (const excluded of ["private", "secret", "fundamental", "scale", "arrayBuffer"]) expect(json).not.toContain(excluded);
  expect(parseUserSounds(json)).toEqual([sound]);
  expect(toUserSoundFile(sound).settings.dsf_pressureToVolumeCurveExponent).toBeCloseTo(2 ** (1 - 2 * .73));
  expect(toUserSoundFile(sound).settings).toMatchObject({ dsf_timbreTiltFrequencyHz: 432, dsf_timbreTiltAmount: -0.25 });
  saveUserSounds([sound]);
  expect(loadUserSounds()).toEqual([sound]);
});

it("validates versions and sanitizes imported sound parameters", () => {
  for (const data of [{}, { format: "hexatone-user-sound", version: 5, name: "x", settings: {} }])
    expect(() => normalizeUserSound(data)).toThrow();
  const record = captureUserSound("test", {});
  delete record.description;
  record.settings.dsf_attack = 999999;
  record.settings.dsf_timbreSustainOffset = -999;
  record.settings.output_mpe = true;
  record.soundfont.smoothing = { pressureMs: 100, expressionMs: 200, minimumMs: 500 };
  const result = normalizeUserSound(record);
  expect(result.description).toBe("");
  expect(result.settings.dsf_attack).toBe(2000);
  expect(result.settings.dsf_timbreSustainOffset).toBe(-1);
  expect(result.settings.output_mpe).toBeUndefined();
  expect(result.soundfont.smoothing).toEqual({ pressureMs: 100, expressionMs: 200, minimumMs: 100 });
});

it("recovers from corrupt local storage and records a staged bank's intended preset", () => {
  localStorage.setItem("hexatone_user_sounds", "broken");
  expect(loadUserSounds()).toEqual([]);
  expect(captureUserSound("next", {}, { engine: {
    pendingSoundfont: { source: { name: "next.sf2" }, preferredPreset: "0:5" },
    soundfontSource: { name: "old.sf2" }, selectedPreset: { bank: 0, program: 1 },
  } }).soundfont).toMatchObject({ name: "next.sf2", preset: "0:5" });
});

it("round-trips every factory sound through the editable file format", () => {
  for (const sound of BUILTIN_USER_SOUNDS) {
    const file = toUserSoundFile(sound);
    expect(file.version).toBe(4);
    expect(parseUserSounds(JSON.stringify(file))).toEqual([sound]);
  }
  const hammond = toUserSoundFile(BUILTIN_USER_SOUNDS.find(sound => sound.name === "Hammond"));
  expect(hammond.settings).toMatchObject({ dsf_timbrePeakOffsetPercent: 60, dsf_timbre: 0.203,
    dsf_timbreSustainOffsetPercent: 12, dsf_expressionYPercent: 0 });
  expect(hammond.settings).not.toHaveProperty("dsf_expressionY");
  expect(normalizeUserSound({ ...hammond, settings: { ...hammond.settings, dsf_timbrePeakOffsetPercent: -25,
    dsf_expressionYPercent: 75, sc_releaseTimeMs: 2000 } }).settings).toMatchObject({
    dsf_timbrePeakOffset: -0.25, dsf_expressionY: 0.75, osc_releaseTime: 2 });
});

it("uses the Srutibox profile unless a User Sound supplies smoothing, including off", () => {
  const reed = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Reed Organ");
  const sound = smoothing => normalizeUserSound({ ...reed, soundfont: { ...reed.soundfont, smoothing } });
  expect(sound(undefined).soundfont.smoothing).toEqual({ pressureMs: 80, minimumMs: 20, expressionMs: 0 });
  expect(sound({ pressureMs: 0, minimumMs: 0 }).soundfont.smoothing)
    .toEqual({ pressureMs: 0, minimumMs: 0, expressionMs: 0 });
});

it("exports an extracted preset by its original bank and program, even when staged", () => {
  const name = "Organ – Principal (0-3).sf2";
  localStorage.setItem("hexatone_performance_soundfonts", JSON.stringify([
    { name, url: "", extractedFrom: { name: "Organ.sf2", preset: "0:3" } },
  ]));
  const engine = { pendingSoundfont: { source: { name }, preferredPreset: "0:0" } };
  const sound = captureUserSound("Principal", { output_fluidsynth: true }, { engine });
  expect(parseUserSounds(JSON.stringify(toUserSoundFile(sound)))[0].soundfont)
    .toMatchObject({ name: "Organ.sf2", preset: "0:3" });
});

it("keeps the selected disabled bank's mix and explicit edits over another warm engine", () => {
  const referenceSoundfont = { name: "Reed.sf2", preset: "0:1", volume: 95, reverb: 12,
    smoothing: { pressureMs: 80, minimumMs: 20, expressionMs: 0 } };
  const engine = { soundfontSource: { name: "Organ.sf2" }, volume: 20, reverb: 80,
    smoothing: { pressureMs: 0, minimumMs: 0, expressionMs: 0 } };
  const capture = extra => captureUserSound("Reed", { output_fluidsynth: false }, { engine, referenceSoundfont, ...extra }).soundfont;
  expect(capture({})).toEqual(referenceSoundfont);
  const smoothing = { pressureMs: 30, minimumMs: 5, expressionMs: 0 };
  expect(capture({ bankMix: { ...referenceSoundfont, smoothing }, mixer: { fluidsynth_internal_reverb: 0 } }))
    .toEqual({ ...referenceSoundfont, smoothing, reverb: 0 });
});

it("reads the recalled mix while the sound's own bank plays, not the engine's previous mix", () => {
  const referenceSoundfont = { name: "PlainsoundSrutibox.sf2", preset: "0:1", volume: 100, reverb: 20,
    smoothing: { pressureMs: 80, minimumMs: 20, expressionMs: 0 } };
  // The bank is loaded, but the engine still has the previous sound's smoothing.
  const engine = { soundfontSource: { name: "PlainsoundSrutibox.sf2" }, selectedPreset: { bank: 0, program: 1 },
    volume: 100, reverb: 20, smoothing: { pressureMs: 0, minimumMs: 0, expressionMs: 0 } };
  const capture = extra => captureUserSound("Reed", { output_fluidsynth: true }, { engine, referenceSoundfont, ...extra }).soundfont;
  expect(capture({ bankMix: { ...referenceSoundfont } }).smoothing).toEqual(referenceSoundfont.smoothing);
  // An edit made since the recall counts.
  const edited = { pressureMs: 40, minimumMs: 20, expressionMs: 0 };
  expect(capture({ bankMix: { ...referenceSoundfont, smoothing: edited } }).smoothing).toEqual(edited);
  // Another bank playing is the engine's mix.
  const other = { ...engine, soundfontSource: { name: "Organ.sf2" } };
  expect(captureUserSound("Reed", { output_fluidsynth: true }, { engine: other, referenceSoundfont,
    bankMix: { ...referenceSoundfont } }).soundfont.smoothing).toEqual(engine.smoothing);
});

it("converts v2 expression profiles and uses the same v3 units at both levels", () => {
  const [sound] = parseUserSounds(JSON.stringify({ format: "hexatone-user-sound", version: 2, name: "Legacy",
    settings: { dsf_expressionMode: "pressure", dsf_pressureToVolumePercent: 150,
      dsf_pressureToVolumeCurvePercent: 50, dsf_pressureToTimbrePercent: 25,
      dsf_velocityToVolumePercent: 50, dsf_velocityToTimbrePercent: 40,
      dsf_expressionProfiles: { pressure: { pressureToVolume: 1.5 } } } }));
  const file = toUserSoundFile(sound);
  const profile = file.settings.dsf_expressionProfiles.pressure;
  for (const [key, value] of Object.entries({ pressureToVolumePeakDb: 9, pressureToVolumeCurveExponent: 1,
    pressureToTimbreOffset: -.25, velocityToVolumeDb: 6, velocityToTimbreDepth: .1 })) {
    expect(profile[key]).toBeCloseTo(value);
    expect(file.settings["dsf_" + key]).toBe(profile[key]);
  }
  expect(parseUserSounds(JSON.stringify(file))).toEqual([sound]);
});

it("parses the sound library once per stored version and follows the menu order", () => {
  const named = name => ({ ...defaultSound, name });
  saveUserSounds([named("Bravo"), named("Alpha")]);
  const first = cachedUserSounds();
  expect(cachedUserSounds()).toBe(first); // unchanged text: no re-parse
  expect(orderedUserSounds().map(s => s.name)).toEqual(["Alpha", "Bravo"]);
  expect(orderedUserSounds()).toBe(orderedUserSounds());

  saveLibraryOrder("sounds", "custom");
  expect(orderedUserSounds().map(s => s.name)).toEqual(["Bravo", "Alpha"]);

  // A write that bypasses saveUserSounds (an import rollback) is still seen.
  localStorage.setItem("hexatone_user_sounds", JSON.stringify([named("Charlie")]));
  expect(orderedUserSounds().map(s => s.name)).toEqual(["Charlie"]);
  localStorage.setItem("hexatone_user_sounds", "not json");
  expect(cachedUserSounds()).toEqual([]);
  saveLibraryOrder("sounds", "az");
});

it("steps through 200 user sounds without re-parsing the library", () => {
  saveUserSounds(Array.from({ length: 200 }, (_, i) => ({ ...BUILTIN_USER_SOUNDS[i % BUILTIN_USER_SOUNDS.length], name: `Sound ${i}` })));
  orderedUserSounds();
  const start = performance.now();
  for (let i = 0; i < 100; i++) orderedUserSounds();
  const perStep = (performance.now() - start) / 100;
  expect(perStep).toBeLessThan(1);
});

it("retains a saved full bank's identity when only the other edition is resident", () => {
  const saved = captureUserSound("Solo", { output_fluidsynth: true }, {
    engine: { soundfontSource: { name: "PlainsoundOrgan.sf2" }, selectedPreset: { bank: 0, program: 3 } },
  });
  const current = captureUserSound(saved.name, saved.settings, {
    referenceSoundfont: saved.soundfont,
    engine: { soundfontSource: { name: "PlainsoundOrgan16.sf2" }, selectedPreset: { bank: 0, program: 3 } },
  });
  expect(current).toEqual(saved);
});

it("preserves the manual program while a player without a bank still reports its old program", () => {
  const saved = defaultSound;
  const manual = JSON.stringify({ name: "PlainsoundOrgan.sf2" });
  sessionStorage.setItem("fluidsynth_last_soundfont_source", manual);
  sessionStorage.setItem("hexatone_manual_soundfont", manual);
  try {
    const current = captureUserSound(saved.name, { ...saved.settings, fluidsynth_preset: "0:7" }, {
      referenceSoundfont: saved.soundfont, engine: { selectedPreset: { bank: 0, program: 1 } },
    });
    expect(current.soundfont.preset).toBe("0:7");
    expect(userSoundHasChanges(current, saved)).toBe(true);
  } finally {
    sessionStorage.removeItem("fluidsynth_last_soundfont_source");
    sessionStorage.removeItem("hexatone_manual_soundfont");
  }
});

it("stores DSF smoothing in every built-in sound and in exported and imported files", () => {
  const smoothing = settings => [settings.dsf_minimumSmoothing, settings.dsf_volumeSmoothing, settings.dsf_timbreSmoothing];
  for (const definition of builtinSoundDefinitions())
    expect(definition.settings, definition.name).toMatchObject({
      dsf_minimumSmoothingMs: 20, dsf_volumeSmoothingMs: 80, dsf_timbreSmoothingMs: 80 });
  for (const sound of BUILTIN_USER_SOUNDS) expect(smoothing(sound.settings), sound.name).toEqual([20, 80, 80]);
  const file = toUserSoundFile(captureUserSound("Smooth", { output_dsf: true,
    dsf_minimumSmoothing: 10, dsf_volumeSmoothing: 120, dsf_timbreSmoothing: 0 }));
  expect(file.settings).toMatchObject({ dsf_minimumSmoothingMs: 10, dsf_volumeSmoothingMs: 120, dsf_timbreSmoothingMs: 0 });
  expect(smoothing(normalizeUserSound(JSON.parse(JSON.stringify(file))).settings)).toEqual([10, 120, 0]);
  // A file written before smoothing existed gets the defaults.
  const older = JSON.parse(JSON.stringify(file));
  for (const key of ["dsf_minimumSmoothingMs", "dsf_volumeSmoothingMs", "dsf_timbreSmoothingMs"]) delete older.settings[key];
  expect(smoothing(normalizeUserSound(older).settings)).toEqual([20, 80, 80]);
});

it("keeps a sound's DSF level through the squared Volume fader law", () => {
  const level = 0.15, position = Math.sqrt(level / 0.35);
  // A stored record saved before the change holds the level.
  const legacy = normalizeUserSound({ format: "hexatone-user-sound", version: 1, name: "Old", settings: { dsf_volume: level } });
  expect(legacy.settings.dsf_volume).toBeCloseTo(position, 12);
  expect(legacy.dsfVolume).toBe("fader");
  // Normalizing again (every load and save) must not convert twice.
  expect(normalizeUserSound(JSON.parse(JSON.stringify(legacy))).settings.dsf_volume).toBe(legacy.settings.dsf_volume);
  // Version 4 files hold the fader position, without the stored-record marker.
  const file = toUserSoundFile(legacy);
  expect(file.settings.dsf_volume).toBe(legacy.settings.dsf_volume);
  expect(file).not.toHaveProperty("dsfVolume");
  expect(normalizeUserSound(file).settings.dsf_volume).toBe(legacy.settings.dsf_volume);
  // Versions 2 and 3 hold the level.
  for (const version of [2, 3])
    expect(normalizeUserSound({ format: "hexatone-user-sound", version, name: "V", settings: { dsf_volume: level } }).settings.dsf_volume)
      .toBeCloseTo(position, 12);
  // A captured sound already holds the position.
  expect(captureUserSound("New", { ...legacy.settings, dsf_volume: 0.5 }).settings.dsf_volume).toBe(0.5);
});

it("names each version 4 setting after its engine and keeps every engine's mix in settings", () => {
  const sound = normalizeUserSound({ format: "hexatone-user-sound", version: 1, name: "Mix", sampleVolume: 0.4,
    settings: { output_dsf: true, output_sample: true, output_fluidsynth: false, output_osc: true,
      instrument: "hammond", sample_attack_ms: 5, timing_offset_samples: 2, timing_offset_supercollider: -3,
      osc_volume_pluck: 0.7 },
    soundfont: { name: "Organ.sf2", preset: "0:1", volume: 90, reverb: 30,
      smoothing: { pressureMs: 40, expressionMs: 10, minimumMs: 5 } } });
  const file = toUserSoundFile(sound);
  expect(file).not.toHaveProperty("sampleVolume");
  expect(file.soundfont).toEqual({ name: "Organ.sf2", preset: "0:1" });
  expect(file.settings).toMatchObject({ dsf_enabled: true, samples_enabled: true, fluidsynth_enabled: false, sc_enabled: true,
    samples_attackMs: 5, samples_timingOffsetMs: 2, samples_volume: 0.4, sc_timingOffsetMs: -3, sc_pluckVolume: 0.7,
    fluidsynth_volume: 90, fluidsynth_reverb: 30, fluidsynth_pressureSmoothingMs: 40,
    fluidsynth_expressionSmoothingMs: 10, fluidsynth_minimumSmoothingMs: 5 });
  const names = Object.keys(file.settings);
  const prefixes = ["dsf_", "samples_", "fluidsynth_", "sc_"];
  const group = name => prefixes.findIndex(prefix => name.startsWith(prefix));
  expect(names.every(name => group(name) >= 0)).toBe(true);
  expect(names.map(group)).toEqual([...names.map(group)].sort());
  for (const prefix of prefixes) expect(names.find(name => name.startsWith(prefix))).toBe(prefix + "enabled");
  expect(parseUserSounds(JSON.stringify(file))).toEqual([sound]);
  // A version 3 file keeps its own names and places.
  const v3 = normalizeUserSound({ format: "hexatone-user-sound", version: 3, name: "Mix", sampleVolume: 0.4,
    settings: { useInternalSounds: true, internalInstrument: "Hammond (9 Harmonics)", sc_pluck: 0.7, timingOffsetInternalMs: 2 },
    soundfont: { name: "Organ.sf2", preset: "0:1", volume: 90 } });
  expect(v3.settings).toMatchObject({ output_sample: true, instrument: "hammond", osc_volume_pluck: 0.7, timing_offset_samples: 2 });
  expect(v3).toMatchObject({ sampleVolume: 0.4, soundfont: { volume: 90 } });
  expect(() => normalizeUserSound({ format: "hexatone-user-sound", version: 4, name: "x", settings: { useInternalSounds: true } }))
    .toThrow("Unknown User Sound setting: useInternalSounds");
  expect(() => normalizeUserSound({ format: "hexatone-user-sound", version: 4, name: "x", settings: { fluidsynth_volume: "loud" } }))
    .toThrow("Expected a number for fluidsynth_volume");
});
