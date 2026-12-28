/** Assembles the built-in FluidSynth voice adapter and its audio lifecycle. */
import { createInternalVoiceSynth } from "./voices.js";
import { smoothOutputToggle } from "../output-toggle.js";
import {
  ensureFluidSynthEngineAwake,
  forceFluidSynthEngineRebuild,
  getFluidSynthAudioDiagnostics,
  getFluidSynthAudioContext,
  getFluidSynthDiagnosticOutput,
  resumeFluidSynthAfterAudioRestart,
  muteFluidSynthForRecovery,
  fadeFluidSynthAfterRecovery,
  reopenFluidSynthOutputIfWanted,
  prepareFluidSynthOutput,
  clearFluidSynthRecoveryEvents,
  peekFluidSynthEngine,
} from "./index.js";

// Serialize replacement against the previous adapter's fade and channel cleanup.
let internalOutputShutdown = Promise.resolve();

export async function createFluidSynth({ outputMode, tuningContext }) {
  await internalOutputShutdown;
  await prepareFluidSynthOutput();
  const synth = createInternalVoiceSynth({ outputMode, tuningContext,
    ensureAwake: ensureFluidSynthEngineAwake, forceAudioRebuild: forceFluidSynthEngineRebuild });
  synth.audioBackend = "fluidsynth";
  synth.usesSharedAudioContext = true;
  synth.getAudioContext = getFluidSynthAudioContext;
  synth.getDiagnosticOutput = getFluidSynthDiagnosticOutput;
  synth.resumeAfterAudioRestart = resumeFluidSynthAfterAudioRestart;
  synth.muteForRecovery = muteFluidSynthForRecovery;
  synth.fadeAfterRecovery = (...args) => {
    if (!synth.isOutputPaused?.()) return fadeFluidSynthAfterRecovery(...args);
  };
  synth.clearRecoveryEvents = clearFluidSynthRecoveryEvents;
  synth.reopenOutputIfWanted = () => !synth.isOutputPaused?.() && ownsEngine() && reopenFluidSynthOutputIfWanted();
  synth.getDiagnostics = getFluidSynthAudioDiagnostics;
  // A retired wrapper must never mute a newly loaded FluidSynth instance.
  const ownsEngine = () => peekFluidSynthEngine()?.output === outputMode.output;
  smoothOutputToggle(synth, { mute: (...args) => {
    if (ownsEngine()) return muteFluidSynthForRecovery(...args);
  },
  fadeIn: ({ durationMs }) => {
    if (ownsEngine()) return fadeFluidSynthAfterRecovery({ fromCurrent: true, durationMs });
  }, keepWarm: true });
  // Patch changes can retain this adapter without pausing it so old notes
  // finish. A running worklet can still be routed to the silent recovery sink.
  synth.rejoinOutput = async isCurrent => {
    if (!ownsEngine() || !await ensureFluidSynthEngineAwake() || !ownsEngine())
      throw new Error("FluidSynth output could not resume.");
    if (!isCurrent()) return;
    if (synth.isOutputPaused()) await synth.resumeOutput();
    else await prepareFluidSynthOutput();
  };
  const shutdown = synth.shutdown;
  synth.shutdown = (options) => {
    const pending = shutdown(options);
    internalOutputShutdown = Promise.resolve(pending);
    return pending;
  };
  return synth;
}
