import { extractedSoundfontOrigin } from "../audio/fluidsynth/performance-banks.js";
import { readUserSoundFile, toUserSoundFile } from "./user-sound-format.js";
import { checkFileType, fileTypeTag, SOUND_FILE } from "./file-types.js";
import { uniqueLibraryName } from "./library-io.js";
import { releaseControls } from "../audio/supercollider-release-controls.js";
/** Versioned sound-only snapshots. No tuning, MIDI ports, bridge credentials or sample bytes. */
import { ACTIVE_SOUND_KEY, rememberSoundSession } from "./io-reload-policy.js";
import { SETTINGS_REGISTRY } from "./settings-registry.js";
import { DSF_DEFAULTS, dsfControlsFromSettings, dsfVolumeFromLevel } from "../audio/dsf/controls.js";
import { alignDsfExpressionProfiles, readDsfExpressionProfiles, writeDsfExpressionProfiles } from "../audio/dsf/expression-profiles.js";
import { readSampleVolume } from "../audio/sample-volume.js";
import { builtinSoundDefinitions, DEFAULT_BUILTIN_SOUND_ID } from "../../sounds_tab/library/index.js";
import { soundfontSmoothing, readFluidSynthSmoothing } from "../audio/fluidsynth/smoothing.js";
import { matchSoundfontVariant, readManualSoundfont, readRememberedSoundfont } from "../audio/fluidsynth/soundfont-catalog.js";
import { readFluidSynthReverb } from "../audio/fluidsynth/reverb.js";
import { announceLibraryChange } from "./library-changes.js";
import { loadLibraryOrder, orderLibrary } from "./library-order.js";

export const USER_SOUNDS_KEY = "hexatone_user_sounds";
const MAX_SOUND_NAME_LENGTH = 200;
const normalizeSoundName = name => name.trim().slice(0, MAX_SOUND_NAME_LENGTH).trimEnd();
const normalizeSoundId = id => typeof id === "string" && id.trim() && id.length <= 160 ? id.trim() : undefined;
const entries = SETTINGS_REGISTRY.filter(entry => entry.soundEngine);
const captureKeys = [...entries.map(entry => entry.key), "fluidsynth_preset", "fluidsynth_runtime_revision"];

export function sameSoundSettings(previous, next) {
  return previous === next || captureKeys.every(key => previous[key] === next[key]);
}

const bounded = (value, fallback, low, high) => Number.isFinite(value)
  ? Math.max(low, Math.min(high, value)) : fallback;
const storedNumber = (key, fallback) => {
  const raw = localStorage.getItem(key);
  return raw === null ? fallback : Number(raw);
};
function matchesSoundfontReference(current, reference) {
  if (!reference) return false;
  const bank = current.name === reference.name ? reference : matchSoundfontVariant(reference, current.name);
  return !!bank && current.preset === bank.preset;
}

// Marks a version 1 record whose dsf_volume is a fader position (squared law).
export const DSF_VOLUME_FADER = "fader";

export function normalizeUserSound(file) {
  if (file?.format !== "hexatone-user-sound" || ![1, 2, 3, 4].includes(file.version) ||
      typeof file.name !== "string" || !file.name.trim() || !file.settings ||
      typeof file.settings !== "object" || Array.isArray(file.settings)) throw new Error("Not a supported Hexatone User Sound.");
  const record = file.version >= 2 ? readUserSoundFile(file) : file;
  let input = record.settings;
  // Version 1 records (the stored library, and the oldest files) without this
  // marker hold DSF Volume as the old linear level: read it as a fader position.
  if (record.version === 1 && record.dsfVolume !== DSF_VOLUME_FADER && input.dsf_volume != null)
    input = { ...input, dsf_volume: dsfVolumeFromLevel(Number(input.dsf_volume)) };
  const settings = {};
  for (const entry of entries) {
    if (["sample_attack_ms", "sample_release_ms"].includes(entry.key) && input[entry.key] == null) {
      settings[entry.key] = null;
      continue;
    }
    const fallback = entry.default;
    const value = input[entry.key] ?? fallback;
    settings[entry.key] = entry.type === "bool" ? value === true
      : entry.type === "string" ? (typeof value === "string" ? value : entry.default)
      : bounded(value, fallback, entry.min ?? releaseControls[entry.key]?.min ?? 0,
        entry.max ?? releaseControls[entry.key]?.max ?? 1);
  }
  // Explicit switches win even when the file retains a complete envelope.
  // Read profile-only switches before alignment can replace them with defaults.
  let controls = input;
  if (input.dsf_expressionProfiles && (input.dsf_volumeEnvelope == null || input.dsf_timbreEnvelope == null)) {
    const mode = input.dsf_expressionMode ?? DSF_DEFAULTS.expressionMode;
    const profile = readDsfExpressionProfiles(input.dsf_expressionProfiles)[mode];
    if (profile) controls = { ...input,
      dsf_volumeEnvelope: input.dsf_volumeEnvelope ?? profile.volumeEnvelope,
      dsf_timbreEnvelope: input.dsf_timbreEnvelope ?? profile.timbreEnvelope,
    };
  }
  const dsf = dsfControlsFromSettings(controls);
  for (const [key, value] of Object.entries(dsf)) settings[`dsf_${key}`] = value;
  const expressionProfiles = alignDsfExpressionProfiles(input.dsf_expressionProfiles, dsf, dsf.expressionMode);
  settings.dsf_expressionProfiles = writeDsfExpressionProfiles(expressionProfiles, dsf);
  const fluid = record.soundfont ?? {};
  const id = normalizeSoundId(record.id);
  return {
    format: "hexatone-user-sound", version: 1, dsfVolume: DSF_VOLUME_FADER, ...(id ? { id } : {}), name: normalizeSoundName(record.name), settings,
    description: typeof record.description === "string" ? record.description : "",
    sampleVolume: bounded(record.sampleVolume, 0.5, 0, 1),
    soundfont: {
      name: typeof fluid.name === "string" ? fluid.name.slice(0, 255) : "",
      preset: /^\d+:\d+$/.test(fluid.preset) ? fluid.preset : "0:0",
      ...(typeof fluid.fallback?.name === "string" && fluid.fallback.name ? { fallback: {
        name: fluid.fallback.name.slice(0, 255),
        preset: /^\d+:\d+$/.test(fluid.fallback.preset) ? fluid.fallback.preset : "0:0",
      } } : {}),
      volume: bounded(fluid.volume, 100, 0, 127),
      reverb: bounded(fluid.reverb, 20, 0, 127),
      smoothing: soundfontSmoothing(fluid.name, fluid.smoothing),
    },
  };
}

export function captureUserSound(name, settings, { id, engine, description = "", referenceSoundfont, bankMix, mixer = {} } = {}) {
  const values = { ...settings };
  for (const entry of entries) {
    if (Object.hasOwn(mixer, entry.key)) {
      values[entry.key] = mixer[entry.key];
      continue;
    }
    if ((entry.key === "osc_brightness" || Object.hasOwn(releaseControls, entry.key)) && values[entry.key] != null) continue;
    if (entry.key.startsWith("osc_") && entry.type !== "bool")
      values[entry.key] = storedNumber(entry.key, values[entry.key] ?? entry.default);
  }
  // Before a bank has loaded, the bank that will load stands for it, in the
  // order FluidSynth uses when it starts (enable-player.js): a deliberate
  // Current SoundFont choice, else the selected sound's own bank, else the
  // bank remembered from an earlier session.
  const loaded = engine?.pendingSoundfont?.source ?? engine?.soundfontSource;
  const source = loaded ?? readManualSoundfont() ?? (referenceSoundfont?.name ? null : readRememberedSoundfont());
  const useReference = referenceSoundfont && (settings.output_fluidsynth === false || !source);
  const identity = useReference ? referenceSoundfont : extractedSoundfontOrigin(source);
  const mix = useReference ? referenceSoundfont : engine;
  const bankName = identity?.name ?? source?.name ?? "";
  const bankPreset = identity?.preset ?? engine?.pendingSoundfont?.preferredPreset ?? (loaded && engine?.selectedPreset
    ? `${engine.selectedPreset.bank}:${engine.selectedPreset.program}` : settings.fluidsynth_preset);
  // The recalled sound's mix, with every edit made since (editBankMix), is
  // the sound's mix while its own bank plays. The engine receives it only
  // once the sound is installed; reading the engine before then would count
  // the previous sound's mix as an edit.
  const editedMix = matchesSoundfontReference(bankMix ?? {}, referenceSoundfont) &&
    (useReference || matchesSoundfontReference({ name: bankName, preset: bankPreset }, referenceSoundfont)) ? bankMix : null;
  const soundfont = {
    name: bankName,
    preset: bankPreset,
    volume: mixer.fluidsynth_internal_volume ?? editedMix?.volume ?? mix?.volume ?? storedNumber("fluidsynth_internal_volume", 100),
    reverb: mixer.fluidsynth_internal_reverb ?? editedMix?.reverb ?? mix?.reverb ?? readFluidSynthReverb(),
    smoothing: editedMix?.smoothing ?? mix?.smoothing ?? readFluidSynthSmoothing(),
  };
  if (matchesSoundfontReference(soundfont, referenceSoundfont)) {
    soundfont.name = referenceSoundfont.name;
    soundfont.preset = referenceSoundfont.preset;
    soundfont.fallback = referenceSoundfont.fallback;
  }
  return normalizeUserSound({
    format: "hexatone-user-sound", version: 1, dsfVolume: DSF_VOLUME_FADER, id, name, description, settings: values,
    sampleVolume: mixer.synth_volume ?? readSampleVolume(), soundfont,
  });
}

const sameFields = (left, right) => Object.keys(right).every(key => Object.is(left[key], right[key]));

// Compare musical state, accepting the selected sound's equivalent backup
// bank. No serialization or property-order dependency on the fader path.
export function userSoundHasChanges(current, saved) {
  if (!sameFields(current.settings, saved.settings) || current.name !== saved.name ||
      current.description !== saved.description || current.sampleVolume !== saved.sampleVolume) return true;
  const referenceMatches = matchesSoundfontReference(current.soundfont, saved.soundfont);
  return !referenceMatches || !sameFields(current.soundfont.smoothing, saved.soundfont.smoothing) ||
    ["volume", "reverb"].some(key => current.soundfont[key] !== saved.soundfont[key]);
}

export function parseUserSounds(text) {
  const value = JSON.parse(text);
  const records = Array.isArray(value) ? value : [value];
  if (!records.length) throw new Error("No User Sounds found.");
  for (const record of records) checkFileType(record, SOUND_FILE);
  return records.map(normalizeUserSound);
}

const isBuiltinSoundName = name => BUILTIN_USER_SOUNDS.some(sound => sound.name === name);

// The shared import rules for the sound library (see library-io.js).
export const SOUND_LIBRARY = Object.freeze({
  kind: SOUND_FILE,
  normalize: normalizeUserSound,
  reserved: isBuiltinSoundName,
  maxLength: MAX_SOUND_NAME_LENGTH,
  fallback: "User Sound",
  toFile: (record) => ({ ...fileTypeTag(SOUND_FILE), ...toUserSoundFile(record) }),
});

export function availableUserSoundName(base, records) {
  return uniqueLibraryName(normalizeSoundName(String(base ?? "")), records.map(record => record.name), SOUND_LIBRARY);
}

export function loadUserSounds() {
  try { return parseUserSounds(localStorage.getItem(USER_SOUNDS_KEY) ?? "[]"); }
  catch { return []; }
}

// Sound bindings (Next/Previous Sound, Recall User Sound) read the library on
// every press, often during performance. Parsing and normalizing it costs about
// 10 ms for 200 sounds, so keep the result while the stored text and the menu
// order are unchanged. Comparing the text also catches writes that bypass
// saveUserSounds, such as a workspace-import rollback.
let soundCache = { raw: undefined, records: [], ordered: new Map() };

/** The user sounds, parsed once per stored version. Treat the result as read-only. */
export function cachedUserSounds() {
  let raw;
  try { raw = localStorage.getItem(USER_SOUNDS_KEY) ?? "[]"; } catch { return []; }
  if (raw !== soundCache.raw) {
    let records;
    try { records = parseUserSounds(raw); } catch { records = []; }
    soundCache = { raw, records, ordered: new Map() };
  }
  return soundCache.records;
}

/** The user sounds in the order the Sounds menu shows them. Read-only. */
export function orderedUserSounds() {
  const records = cachedUserSounds();
  const mode = loadLibraryOrder("sounds");
  if (!soundCache.ordered.has(mode)) soundCache.ordered.set(mode, orderLibrary(records, mode));
  return soundCache.ordered.get(mode);
}

const libraryChanges = new EventTarget();

// Called when the library is saved, here or from Export Workspace.
export function subscribeUserSounds(callback) {
  libraryChanges.addEventListener("change", callback);
  return () => libraryChanges.removeEventListener("change", callback);
}

export function saveUserSounds(records) {
  const normalized = records.map(normalizeUserSound);
  localStorage.setItem(USER_SOUNDS_KEY, JSON.stringify(normalized));
  announceLibraryChange(libraryChanges);
  return normalized;
}

const builtinIds = new Set();
export const BUILTIN_USER_SOUNDS = builtinSoundDefinitions().map(record => {
  const id = normalizeSoundId(record.id);
  if (!id || id !== record.id || builtinIds.has(id))
    throw new Error(`Built-in sound requires a unique stable id: ${record.name}`);
  builtinIds.add(id);
  return normalizeUserSound(record);
});

export const defaultSound = BUILTIN_USER_SOUNDS.find(sound => sound.id === DEFAULT_BUILTIN_SOUND_ID);
if (!defaultSound) throw new Error(`Missing default built-in sound: ${DEFAULT_BUILTIN_SOUND_ID}`);
export const defaultSelection = `builtin:${BUILTIN_USER_SOUNDS.indexOf(defaultSound)}`;
export const findSound = (selection, sounds) => selection?.startsWith("builtin:")
  ? BUILTIN_USER_SOUNDS[Number(selection.slice(8))]
  : sounds.find(sound => `user:${sound.name}` === selection);

export function restoreSelection(sounds) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(ACTIVE_SOUND_KEY));
    const builtinIndexById = typeof stored?.builtinId === "string"
      ? BUILTIN_USER_SOUNDS.findIndex(sound => sound.id === stored.builtinId) : -1;
    const builtinIndexByName = typeof stored?.builtinName === "string"
      ? BUILTIN_USER_SOUNDS.findIndex(sound => sound.name === stored.builtinName) : -1;
    const builtinIndex = builtinIndexById >= 0 ? builtinIndexById : builtinIndexByName;
    const selection = builtinIndex >= 0 ? `builtin:${builtinIndex}` : stored?.selection;
    const record = typeof selection === "string" && findSound(selection, sounds);
    if (record) return {
      selection,
      name: typeof stored.name === "string" ? stored.name : record.name,
      description: typeof stored.description === "string" ? stored.description : record.description,
    };
  } catch { /* Missing or invalid selection falls back to Default. */ }
  return { selection: defaultSelection, name: defaultSound.name, description: defaultSound.description };
}

export function storeSoundSelection({ selection, name, description }) {
  const builtin = selection.startsWith("builtin:") ? findSound(selection, []) : null;
  const record = builtin
    ? { builtinId: builtin.id, builtinName: builtin.name, name, description }
    : { selection, name, description };
  try { sessionStorage.setItem(ACTIVE_SOUND_KEY, JSON.stringify(record)); rememberSoundSession(); }
  catch { /* The working sound is still available in this tab. */ }
}
