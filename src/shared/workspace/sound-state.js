import { captureUserSound, userSoundHasChanges, findSound, loadUserSounds, restoreSelection } from "../persistence/user-sounds.js";
import { peekFluidSynthEngine } from "../audio/fluidsynth/index.js";

export function soundState(source) {
  const sound = source.sound;
  const library = loadUserSounds();
  const selection = restoreSelection(library);
  const selectedSound = findSound(selection.selection, library);
  const capture = () => captureUserSound(String(selection.name ?? "").trim() || "User Sound", sound.settings, {
    id: selectedSound?.id, engine: peekFluidSynthEngine(), description: selection.description ?? "",
    mixer: sound.mixer ?? {}, referenceSoundfont: selectedSound?.soundfont, bankMix: sound.bankMix,
  });
  const isDirty = () => !!selectedSound && (!String(selection.name ?? "").trim() ||
    userSoundHasChanges(capture(), selectedSound));
  return { ...sound, library, selection, selectedSound, capture, isDirty };
}
