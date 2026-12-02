import { getFluidSynthEngine, ensureFluidSynthEngineAwake, peekFluidSynthEngine } from "./index.js";
import { findSound, loadUserSounds, restoreSelection } from "../../persistence/user-sounds.js";
import { matchSoundfontVariant, readManualSoundfont, readRememberedSoundfont } from "./soundfont-catalog.js";
import { resolveSoundfontRecall } from "./soundfont-source.js";

export async function enableFluidPlayer(canLoadColdBank, signal, load) {
  signal.throwIfAborted();
  const engine = await getFluidSynthEngine(canLoadColdBank, { signal });
  signal.throwIfAborted();
  const sounds = loadUserSounds();
  const selected = findSound(restoreSelection(sounds).selection, sounds);
  const reference = readManualSoundfont() ??
    (selected?.soundfont.name ? selected.soundfont : readRememberedSoundfont());
  if (engine.soundfontId != null) {
    if (!await ensureFluidSynthEngineAwake()) throw new Error("FluidSynth could not resume.");
    if (!reference || matchSoundfontVariant(reference, engine.soundfontSource?.name)) return;
  }
  if (!reference?.name) return;
  const target = await resolveSoundfontRecall(reference, peekFluidSynthEngine, () => !signal.aborted);
  if (target?.source && !signal.aborted)
    return load(target.source, signal, target.candidate.preset);
}
