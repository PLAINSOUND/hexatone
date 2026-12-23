import { useSoundfontCopyKeys } from "./fluidsynth/use-soundfont-copy-keys.js";
import { readPerformanceBanks } from "./fluidsynth/performance-banks.js";
import { soundfontVariantsFor } from "./fluidsynth/soundfont-catalog.js";
import { soundfontStorageKey } from "./fluidsynth/soundfont-storage.js";
import { useEffect, useMemo, useState } from "preact/hooks";
import { peekFluidSynthEngine, subscribeFluidSynthEngine } from "./fluidsynth/index.js";
import { useSoundRecallState } from "./use-sound-session.js";
import { findSound, loadUserSounds, restoreSelection } from "../persistence/user-sounds.js";
import { readySoundfontRecall } from "./fluidsynth/soundfont-source.js";
import AudioRecoveryAlert from "./recovery-alert.jsx";
import { overrideSilenceWait } from "./audio-suspension.js";
import { useLoadNowLabel } from "./use-load-now-label.js";

export default function MissingSoundfontAlert({ enabled = true, deferMissing = false, startingAudio, waitingForRestore, lookupComplete, recall, onReleaseSustain, onLoadSoundfonts, onDisableFluidSynth, children }) {
  const state = useSoundRecallState(recall);
  const reference = useMemo(() => {
    if (state?.reference) return state.reference;
    const sounds = loadUserSounds();
    return findSound(restoreSelection(sounds).selection, sounds)?.soundfont;
  }, [state]);
  const [, refresh] = useState(0);
  const loadNow = useLoadNowLabel();
  const dismissed = useSoundRecallState(recall, () => recall.dismissedBankNotice);
  useEffect(() => subscribeFluidSynthEngine(() => refresh(value => value + 1)), []);
  const engine = peekFluidSynthEngine();
  const available = reference?.name
    ? !!readySoundfontRecall(reference, engine)
    : engine?.soundfontId != null;
  const storedKeys = useSoundfontCopyKeys();
  const variants = soundfontVariantsFor(reference);
  const hasCopy = variants.some(bank => storedKeys.includes(soundfontStorageKey(bank)));
  const hasPreset = !available && !hasCopy && variants.length > 0 && readPerformanceBanks().some(bank => {
    const origin = bank.extractedFrom;
    if (!origin || !variants.some(variant => variant.name === origin.name && variant.preset === origin.preset)) return false;
    return storedKeys.includes(soundfontStorageKey(bank)) ||
      (engine?.soundfontId != null && engine.soundfontSource?.name === bank.name &&
        origin.preset === engine.selectedPreset?.bank + ":" + engine.selectedPreset?.program);
  });
  const missing = !!reference?.name && !hasCopy && !hasPreset && !available && !engine?.pendingSoundfont && (state?.phase === "missing" ||
    ((lookupComplete || state?.phase === "complete") && (!state || state.phase === "complete")));
  const revision = state?.revision ?? 0;
  const overBudget = state?.phase === "over-budget" && !available && !hasPreset;
  // A recall that failed (not enough memory, unreadable file) says so here,
  // not only in the FluidSynth settings.
  const failed = state?.phase === "failed" && !!state.message;
  const manual = useSoundRecallState(recall, () => recall.manualProgress);
  const pending = manual ?? state;
  const waiting = pending?.phase === "waiting" || waitingForRestore;
  const progress = waiting ? "Waiting for notes to end…" :
    manual?.phase === "starting" ? "Starting audio…" :
    startingAudio && !(enabled && (missing || overBudget)) ? "Starting audio…" :
    pending?.phase === "loading" ? `Loading ${pending.name}…` : null;
  if ((!enabled && !progress) || (!progress && !missing && !overBudget && !failed) || (!manual && dismissed === revision)) return children ?? null;
  // Not yet: the start prompt (children) asks for the first tap; this notice follows once audio runs.
  if (deferMissing && !progress && missing) return children ?? null;
  const missingMessage = `FluidSynth has no SoundFont${reference?.name ? ` (${reference.name})` : ""} in this browser.`;
  return <AudioRecoveryAlert
    onReleaseSustain={waiting ? onReleaseSustain : undefined}
    message={progress ?? (overBudget || failed ? state.message : missingMessage)}
    onDismiss={() => manual ? recall.setManualLoadProgress(null) : recall.dismissBankNotice(revision)}>
    {/* Pause playback, release every note and load the waiting SoundFont. */}
    {waiting && <button type="button" onClick={overrideSilenceWait}>{loadNow}</button>}
    {missing && !progress && onLoadSoundfonts && <button type="button" onClick={() => {
      recall.dismissBankNotice(revision);
      onLoadSoundfonts();
    }}>Load SoundFonts</button>}
    {missing && !progress && onDisableFluidSynth &&
      <button type="button" onClick={onDisableFluidSynth}>Don't use FluidSynth</button>}
  </AudioRecoveryAlert>;
}
