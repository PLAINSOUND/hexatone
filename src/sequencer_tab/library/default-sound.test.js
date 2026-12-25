import { builtinSoundDefinitions } from "../../sounds_tab/library/index.js";
import { beforeEach, expect, it } from "vitest";
import { BUILTIN_USER_SOUNDS, SOUND_LIBRARY, loadUserSounds, saveUserSounds, storeSoundSelection } from "../../shared/persistence/user-sounds.js";
import { buildSequenceRecord, parseSequenceJson, SEQUENCE_LIBRARY } from "./sequence-library.jsx";
import { captureDefaultSound, resolveDefaultSound } from "./default-sound.js";
import { normalizeSequenceWorkspaceRecord, serializeSequenceWorkspace } from "./session-persistence.js";

beforeEach(() => localStorage.clear());

function roundTrip(defaultSound) {
  const sequence = buildSequenceRecord("Score", { snapshots: [], defaultSound });
  const json = JSON.stringify(SEQUENCE_LIBRARY.toFile(sequence));
  return parseSequenceJson("score.json", json).records[0];
}

it("keeps older sequences sound independent", () => {
  expect(roundTrip()).not.toHaveProperty("defaultSound");
});

it.each(BUILTIN_USER_SOUNDS.map(sound => [sound.name, sound]))(
  "includes the full %s backup and reuses the installed sound", (_, sound) => {
    const { defaultSound } = roundTrip(SOUND_LIBRARY.toFile(sound));
    expect(defaultSound.settings).toEqual(SOUND_LIBRARY.toFile(sound).settings);
    expect(defaultSound.id).toBe(sound.id);
    expect(resolveDefaultSound(defaultSound)).toBe(sound);
    expect(loadUserSounds()).toHaveLength(0);
    const saved = serializeSequenceWorkspace({ sequenceIncludeSound: true });
    expect(normalizeSequenceWorkspaceRecord(saved).sequenceIncludeSound).toBe(true);
  },
);

it("uses the embedded sound if a factory preset changes without overwriting local edits", () => {
  const sound = BUILTIN_USER_SOUNDS[0];
  const local = { ...sound, id: undefined, name: sound.name + " 2" };
  saveUserSounds([local]);
  const { defaultSound } = roundTrip(SOUND_LIBRARY.toFile({ ...sound, sampleVolume: 0.317 }));
  const restored = resolveDefaultSound(defaultSound);
  expect(restored.sampleVolume).toBe(0.317);
  expect(restored.name).not.toBe(local.name);
  expect(resolveDefaultSound(defaultSound).name).toBe(restored.name);
  expect(loadUserSounds()).toHaveLength(2);
});

it("recalls a missing preset from its backup and round-trips a custom sound", () => {
  const sound = { ...BUILTIN_USER_SOUNDS[0], id: "removed", name: "My patch" };
  const { defaultSound } = roundTrip(SOUND_LIBRARY.toFile(sound));
  const copy = resolveDefaultSound(defaultSound);
  expect(copy.name).toBe("My patch");
  expect(copy.id).toBeUndefined();
  expect(resolveDefaultSound(roundTrip(SOUND_LIBRARY.toFile(copy)).defaultSound)).toEqual(copy);
  expect(loadUserSounds()).toHaveLength(1);
});

it("captures a factory reference only for an unedited patch", () => {
  const sound = BUILTIN_USER_SOUNDS[0];
  storeSoundSelection({ selection: "builtin:0", name: sound.name, description: sound.description });
  const source = { sound: { settings: { ...sound.settings }, mixer: { synth_volume: sound.sampleVolume } } };
  expect(captureDefaultSound(source)).toEqual(SOUND_LIBRARY.toFile(sound));
  source.sound.mixer.synth_volume = 0.317;
  expect(captureDefaultSound(source).id).toBeUndefined();
  expect(captureDefaultSound(source).settings.samples_volume).toBe(0.317);
});

it.each([[false, false], [true, false], [false, true]])("recalls volume ADSR %s and timbre ADSR %s with their hidden parameters", async (volume, timbre) => {
  const { createSoundRecall } = await import("../../shared/audio/sound-recall.js");
  const { dsfControlsFromSettings } = await import("../../shared/audio/dsf/controls.js");
  const sound = BUILTIN_USER_SOUNDS[0];
  storeSoundSelection({ selection: "builtin:0", name: sound.name, description: sound.description });
  const settings = { ...sound.settings, output_fluidsynth: false, dsf_expressionMode: "envelopes",
    dsf_volumeEnvelope: volume, dsf_timbreEnvelope: timbre, dsf_attack: 78, dsf_timbreAttack: 345 };
  const { defaultSound } = roundTrip(captureDefaultSound({ sound: { settings } }));
  expect(defaultSound.settings).toMatchObject({ dsf_volumeAdsr: volume, dsf_timbreAdsr: timbre });
  let applied;
  const recall = createSoundRecall(() => ({ discardEdits() {}, beginPatch(outputs) { applied = outputs; } }));
  await recall.recall(resolveDefaultSound(defaultSound));
  expect(dsfControlsFromSettings(applied)).toMatchObject({
    volumeEnvelope: volume, timbreEnvelope: timbre, attack: 78, timbreAttack: 345,
  });
});

it("uses the active ADSR profile for omitted flags and respects explicit off values", () => {
  const file = SOUND_LIBRARY.toFile(BUILTIN_USER_SOUNDS[0]);
  delete file.settings.dsf_volumeAdsr;
  file.settings.dsf_expressionProfiles.envelopes.volumeAdsr = false;
  file.settings.dsf_timbreAdsr = "false";
  file.settings.dsf_expressionProfiles.envelopes.timbreAdsr = true;
  expect(roundTrip(file).defaultSound.settings).toMatchObject({
    dsf_volumeAdsr: false, dsf_timbreAdsr: false,
  });
});

it.each(["Default", "Baroque Organ", "Harpsichord"])(
  "reuses %s across phone and desktop editions but keeps a changed fallback program", name => {
    const installed = BUILTIN_USER_SOUNDS.find(sound => sound.name === name);
    const phone = builtinSoundDefinitions({ userAgent: "iPhone" }).find(sound => sound.name === name);
    const backup = { ...SOUND_LIBRARY.toFile(installed),
      soundfont: { ...installed.soundfont, ...phone.soundfont } };
    expect(resolveDefaultSound(roundTrip(backup).defaultSound)).toBe(installed);
    expect(loadUserSounds()).toHaveLength(0);
    backup.soundfont.fallback.preset = "0:9";
    const custom = resolveDefaultSound(roundTrip(backup).defaultSound);
    expect(custom.soundfont.fallback.preset).toBe("0:9");
    expect(loadUserSounds()).toHaveLength(1);
  },
);

it("opens the first JI Sound Example with the built-in Soft Sine after Test Tone", async () => {
  const { presetSequenceGroups, loadPresetSequenceByName } = await import("./preset-sequences/index.js");
  const group = presetSequenceGroups.find(item => item.name === "JI Sound Examples");
  const sequence = await loadPresetSequenceByName(group.sequences[0].name);
  expect(sequence.name).toMatch(/^Harmonic Series/);
  expect(sequence.name).toBe(group.sequences[0].name);
  expect(sequence.snapshots).toHaveLength(32);
  expect(sequence.legatoMode).toBe("all-common-tones");
  const index = BUILTIN_USER_SOUNDS.findIndex(sound => sound.name === "Test Tone");
  const sound = BUILTIN_USER_SOUNDS[index + 1];
  expect(sound.name).toBe("Soft Sine ISO226");
  expect(sequence).not.toHaveProperty("builtinSoundId");
  expect(sequence.defaultSound).toEqual(SOUND_LIBRARY.toFile(sound));
  const exported = SEQUENCE_LIBRARY.toFile(sequence);
  expect(exported.defaultSound).toEqual(SOUND_LIBRARY.toFile(sound));
  expect(resolveDefaultSound(sequence.defaultSound)).toBe(sound);
  expect(loadUserSounds()).toHaveLength(0);
});
