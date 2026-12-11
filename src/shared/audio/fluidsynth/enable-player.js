import { getFluidSynthEngine, ensureFluidSynthEngineAwake, peekFluidSynthEngine } from "./index.js";
import { fluidSynthDeclined, setFluidSynthDeclined } from "../../persistence/io-reload-policy.js";
import { findSound, loadUserSounds, restoreSelection } from "../../persistence/user-sounds.js";
import { matchSoundfontVariant, readManualSoundfont, readRememberedSoundfont } from "./soundfont-catalog.js";
import { resolveSoundfontRecall } from "./soundfont-source.js";

export async function enableFluidPlayer(canLoadColdBank, signal, load, currentReference) {
  signal.throwIfAborted();
  const wasDeclined = fluidSynthDeclined();
  if (wasDeclined) setFluidSynthDeclined(false);
  const engine = await getFluidSynthEngine(canLoadColdBank, { signal });
  signal.throwIfAborted();
  const sounds = loadUserSounds();
  const selected = findSound(restoreSelection(sounds).selection, sounds);
  const presetBank = currentReference ?? selected?.soundfont;
  const reference = wasDeclined ? presetBank : readManualSoundfont() ??
    (presetBank?.name ? presetBank : readRememberedSoundfont());
  if (engine.soundfontId != null) {
    if (!await ensureFluidSynthEngineAwake()) throw new Error("FluidSynth could not resume.");
    const active = matchSoundfontVariant(reference, engine.soundfontSource?.name);
    if (!reference || (active && !wasDeclined)) return;
    if (active) return load(engine.soundfontSource, signal, active.preset);
  }
  if (!reference?.name) return;
  const target = await resolveSoundfontRecall(reference, peekFluidSynthEngine, () => !signal.aborted);
  if (signal.aborted) return;
  if (!target?.source) return;
  return load(target.source, signal, target.candidate.preset);
}
