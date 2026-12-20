import { comparableSoundfont } from "../../shared/audio/fluidsynth/soundfont-catalog.js";
import {
  availableUserSoundName, BUILTIN_USER_SOUNDS, loadUserSounds, normalizeUserSound,
  saveUserSounds, SOUND_LIBRARY, userSoundHasChanges,
} from "../../shared/persistence/user-sounds.js";
import { soundState } from "../../shared/workspace/sound-state.js";

// Keep the complete portable sound even when the id matches a factory preset.
export function captureDefaultSound(source) {
  const { capture, selectedSound, selection } = soundState(source);
  const current = capture();
  const unchanged = selection.selection.startsWith("builtin:") && selectedSound &&
    !userSoundHasChanges(current, selectedSound);
  return SOUND_LIBRARY.toFile(unchanged ? selectedSound : { ...current, id: undefined });
}

export function normalizeDefaultSound(record) {
  if (!record) return null;
  try {
    return SOUND_LIBRARY.toFile(normalizeUserSound(record));
  } catch {
    // An unsupported optional sound must not prevent opening the score.
    return null;
  }
}

// Compare canonical portable data including fallback banks and expression
// profiles. A renamed local copy can be reused without duplicating it.
function samePatch(a, b) {
  const patch = sound => JSON.stringify({
    ...SOUND_LIBRARY.toFile(sound), soundfont: comparableSoundfont(sound.soundfont),
    id: undefined, name: undefined, description: undefined,
  });
  return patch(a) === patch(b);
}

export function resolveDefaultSound(record) {
  const sound = normalizeUserSound(record);
  const builtin = BUILTIN_USER_SOUNDS.find(entry => entry.id === sound.id);
  if (builtin && samePatch(builtin, sound)) return builtin;

  const library = loadUserSounds();
  const match = library.find(entry => entry.name === sound.name && samePatch(entry, sound));
  if (match) return match;
  const name = availableUserSoundName(sound.name, library);
  if (name !== sound.name) {
    const copy = library.find(entry => entry.description === sound.description && samePatch(entry, sound));
    if (copy) return copy;
  }
  const copy = { ...sound, id: undefined, name };
  saveUserSounds([...library, copy]);
  return copy;
}
