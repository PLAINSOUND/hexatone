import { getFluidSynthEngine, ensureFluidSynthEngineAwake, peekFluidSynthEngine } from "./index.js";
import { fluidSynthDeclined, setFluidSynthDeclined } from "../../persistence/io-reload-policy.js";
import { findSound, loadUserSounds, restoreSelection } from "../../persistence/user-sounds.js";
import { matchSoundfontVariant, readManualSoundfont, readRememberedSoundfont } from "./soundfont-catalog.js";
import { resolveSoundfontRecall } from "./soundfont-source.js";

export async function enableFluidPlayer(canLoadColdBank, signal, load) {
  signal.throwIfAborted();
  const manualBank = fluidSynthDeclined();
  if (manualBank) setFluidSynthDeclined(false);
  const engine = await getFluidSynthEngine(canLoadColdBank, { signal });
  signal.throwIfAborted();
  if (manualBank) return;
  const sounds = loadUserSounds();
  const selected = findSound(restoreSelection(sounds).selection, sounds);
  const reference = readManualSoundfont() ??
    (selected?.soundfont.name ? selected.soundfont : readRememberedSoundfont());
  if (engine.soundfontId != null) {
    if (!await ensureFluidSynthEngineAwake()) throw new Error("FluidSynth could not resume.");
    if (!reference || matchSoundfontVariant(reference, engine.soundfontSource?.name)) return;
  }
  if (!reference?.name)
    throw new Error("No SoundFont is selected. Choose one in Load SoundFonts.");
  const target = await resolveSoundfontRecall(reference, peekFluidSynthEngine, () => !signal.aborted);
  if (signal.aborted) return;
  if (!target?.source) {
    const names = reference.fallback ? `${reference.name} or ${reference.fallback.name}` : reference.name;
    throw new Error(`No available copy of ${names}. Choose Load SoundFonts to add one.`);
  }
  return load(target.source, signal, target.candidate.preset);
}
