import { getFluidSynthEngine, ensureFluidSynthEngineAwake, peekFluidSynthEngine } from "./index.js";
import { fluidSynthDeclined, setFluidSynthDeclined } from "../../persistence/io-reload-policy.js";
import { findSound, loadUserSounds, restoreSelection } from "../../persistence/user-sounds.js";
import { readManualSoundfont, readRememberedSoundfont } from "./soundfont-catalog.js";
import { readySoundfontRecall, resolveSoundfontRecall } from "./soundfont-source.js";

export async function enableFluidPlayer(canLoadColdBank, signal, load, currentReference) {
  signal.throwIfAborted();
  const wasDeclined = fluidSynthDeclined();
  if (wasDeclined) setFluidSynthDeclined(false);
  const engine = await getFluidSynthEngine(canLoadColdBank, { signal });
  signal.throwIfAborted();
  let presetBank = currentReference;
  if (!presetBank) {
    const sounds = loadUserSounds();
    presetBank = findSound(restoreSelection(sounds).selection, sounds)?.soundfont;
  }
  const manual = !wasDeclined && readManualSoundfont();
  const reference = wasDeclined ? presetBank : manual ??
    (presetBank?.name ? presetBank : readRememberedSoundfont());
  if (engine.soundfontId != null) {
    if (!await ensureFluidSynthEngineAwake()) throw new Error("FluidSynth could not resume.");
    signal.throwIfAborted();
    if (!reference || (manual && engine.soundfontSource?.name === manual.name)) return;
    const ready = readySoundfontRecall(reference, engine);
    if (ready?.active) {
      // Preserve live preset edits on mute/unmute.
      if (!wasDeclined) return;
      return load(engine.soundfontSource, signal, ready.candidate.preset);
    }
  }
  if (!reference?.name) return;
  const target = await resolveSoundfontRecall(reference, peekFluidSynthEngine, () => !signal.aborted);
  if (signal.aborted) return;
  if (!target?.source) return;
  return load(target.source, signal, target.candidate.preset);
}
