import { LAST_SOUNDFONT_KEY } from "./fluidsynth/soundfont-catalog.js";
import { soundfontAdmission } from "./fluidsynth/cache-budget.js";
import { soundfontErrorDetail } from "./fluidsynth/load-error.js";
import { silenceOverrideHoldOnWait } from "./audio-suspension.js";
import { ensureFluidSynthEngineAwake, isFluidSynthEngineRunning, loadFluidSynthSoundFont, peekFluidSynthEngine, waitForColdBankGap } from "./fluidsynth/index.js";
import { readySoundfontRecall, resolveSoundfontRecall } from "./fluidsynth/soundfont-source.js";
import { fluidSynthDeclined, MANUAL_SOUNDFONT_KEY, PATCH_REARTICULATION_KEY } from "../persistence/io-reload-policy.js";
import { BUILTIN_USER_SOUNDS, normalizeUserSound, storeSoundSelection } from "../persistence/user-sounds.js";
import { REVERB_KEY } from "./fluidsynth/reverb.js";
import { SMOOTHING_KEY } from "./fluidsynth/smoothing.js";

const patchPolicy = () => localStorage.getItem(PATCH_REARTICULATION_KEY) === "true" ? "rearticulate" : "preserve";

function storeSoundPatch(updates, sound) {
  try {
    for (const [key, value] of Object.entries(updates)) {
      if (value == null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, String(value));
      if (key.startsWith("dsf_") || key.startsWith("osc_")) {
        localStorage.setItem(key, String(value));
      }
      if (key.startsWith("sample_")) localStorage.removeItem(key);
    }
    localStorage.setItem("synth_volume", String(sound.sampleVolume));
    localStorage.setItem("fluidsynth_internal_volume", String(sound.soundfont.volume));
    localStorage.setItem(REVERB_KEY, String(sound.soundfont.reverb));
    localStorage.setItem(SMOOTHING_KEY, JSON.stringify(sound.soundfont.smoothing));
  } catch { /* Storage may be unavailable. Apply the patch for this session. */ }
}

// Why a recalled bank did not load, in words: too large for this device even
// alone; no room while notes sounded (a bank unloads only in silence); or the
// other loaded banks could not be unloaded.
// Why a bank found no room: the worklet's blockedBy, or for an error raised
// inside the worklet's load, its message.
export function memoryErrorCause(error) {
  if (error?.blockedBy === "too-large") return "too-large";
  if (error?.blockedBy === "sounding" || /notes still sounding/.test(String(error?.message))) return "sounding";
  return "full";
}

export function overBudgetMessage(name, cause) {
  if (cause === "too-large") return `${name} is too large for this device's memory; choose it in Current SoundFont to load one preset`;
  if (cause === "sounding") return `No room for ${name} while notes sound; choose the sound again when they stop`;
  return `Memory full; ${name} loads when chosen`;
}

export function createSoundRecall(getBindings) {
  const changes = new EventTarget();
  const selectionChanges = new EventTarget();
  let selection;
  let state = null;
  let pending = null;
  // The graph build of the latest patch. A recall's bank load has its own
  // signal, so a newer graph build (an instrument change) can supersede the
  // build without cancelling the bank the recall is still loading.
  let lastTransition;
  // A recalled patch still waiting for its bank: a later build carries the wait.
  let pendingPatch = null;
  let bankMix;
  let manualProgress = null;
  let revision = 0;
  let dismissedBankNotice = null;
  // Counts sound choices (menu picks, recalls) and cancellations, so a
  // knob sweep's pending step can tell that a newer choice owns the sound.
  let selectionRevision = 0;

  const publish = next => {
    state = { ...next, revision };
    changes.dispatchEvent(new Event("change"));
  };
  const cancel = ({ quiet = false } = {}) => {
    selectionRevision++;
    if (!pending) return;
    const request = pending;
    pending = null;
    pendingPatch = null;
    request.controller.abort();
    request.transition?.abort();
    request.finish(false);
    publish({ reference: state?.reference, phase: "cancelled",
      message: quiet ? "" : "SoundFont load cancelled." });
  };

  return {
    changes,
    selectionChanges,
    get dismissedBankNotice() { return dismissedBankNotice; },
    dismissBankNotice(requestRevision) {
      if (revision !== requestRevision || dismissedBankNotice === revision) return;
      dismissedBankNotice = revision;
      changes.dispatchEvent(new Event("change"));
    },
    get manualProgress() { return manualProgress; },
    setManualLoadProgress(phase, name) {
      manualProgress = phase ? { phase, name } : null;
      changes.dispatchEvent(new Event("change"));
    },
    get bankMix() { return bankMix; },
    get selection() { return selection; },
    // Export Workspace saved the working sound: it becomes the selected sound
    // without being loaded again. "saved", not "change": nothing is recalled.
    markSaved(next) {
      selection = next;
      storeSoundSelection(next);
      selectionChanges.dispatchEvent(new Event("saved"));
    },
    get state() { return state; },
    get selectionRevision() { return selectionRevision; },
    noteSelection() { selectionRevision++; },
    cancel,
    recall(record) {
      selectionRevision++;
      const sound = normalizeUserSound(record);
      const bindings = getBindings();
      const outputs = { ...sound.settings, fluidsynth_preset: sound.soundfont.preset };
      if (fluidSynthDeclined()) outputs.output_fluidsynth = false;
      if (outputs.output_osc && bindings.localServerOff) outputs.osc_server_off = false;
      const reference = sound.soundfont;
      // Keep the initial mix separate from editable controls. The graph installs
      // the current mix at handoff even when the user edits during a cold load.
      bankMix = { ...reference };
      const needsBank = outputs.output_fluidsynth && !!reference.name;
      const policy = patchPolicy();
      const enteringFluid = needsBank && bindings.fluidOutputEnabled === false;
      const readyTarget = engine => readySoundfontRecall(reference, engine, {
        // Avoid waiting for silence on a live handoff with a compatible bank.
        keepActive: enteringFluid && policy !== "rearticulate" && bindings.canLoadColdBank?.() === false,
      });
      const engine = peekFluidSynthEngine();
      const residentTarget = needsBank && readyTarget(engine);
      const readyToSwitch = residentTarget && (!enteringFluid ||
        (isFluidSynthEngineRunning(engine) && (policy === "rearticulate" || residentTarget.active)));
      const deferPatch = needsBank && !readyToSwitch &&
        bindings.canLoadColdBank?.() === false;
      cancel({ quiet: true });

      // Bank readiness can precede installation of the other sound layers.
      // Supersede that graph build even if the earlier bank request finished.
      lastTransition?.abort();
      lastTransition = null;
      pendingPatch = null;
      const controller = new AbortController();
      const { signal } = controller;
      let resolveReady;
      const bankReady = needsBank ? new Promise(resolve => { resolveReady = resolve; }) : null;
      // Load Now pressed while this recall waits covers all its waits; the
      // hold ends with the recall, however it ends.
      const overrideHold = silenceOverrideHoldOnWait();
      const finish = value => {
        overrideHold.end();
        resolveReady?.(value);
      };
      const request = { controller, finish, transition: null };
      if (bankReady) pending = request;
      const begin = (patchPolicy = policy) => {
        bindings.discardEdits();
        storeSoundPatch(outputs, sound);
        lastTransition?.abort();
        lastTransition = new AbortController();
        request.transition = lastTransition;
        if (bankReady && pending === request) pendingPatch = { policy: patchPolicy, bankReady, bankMix: bankMix };
        bindings.beginPatch(outputs, patchPolicy, bankReady, bankMix, lastTransition.signal);
      };
      try {
        if (!deferPatch) begin();
      } catch (error) {
        if (pending === request) {
          pending = null;
          pendingPatch = null;
          controller.abort();
          request.transition?.abort();
          finish(false);
        }
        throw error;
      }

      const builtin = BUILTIN_USER_SOUNDS.indexOf(record);
      selection = {
        selection: builtin >= 0 ? `builtin:${builtin}` : `user:${sound.name}`,
        name: sound.name,
        description: sound.description,
      };
      try {
        sessionStorage.removeItem(MANUAL_SOUNDFONT_KEY);
        sessionStorage.removeItem(LAST_SOUNDFONT_KEY);
      } catch { /* Storage is optional. */ }
      storeSoundSelection(selection);
      selectionChanges.dispatchEvent(new Event("change"));
      revision++;
      publish({ reference, phase: bankReady ? "checking" : "complete" });
      if (!bankReady) return Promise.resolve(true);

      const current = () => pending === request && !signal.aborted;
      const complete = (phase, result = {}) => {
        if (!current()) return;
        pending = null;
        pendingPatch = null;
        request.finish(phase === "complete");
        publish({ reference, phase, ...result });
      };

      void (async () => {
        let target = readyTarget(peekFluidSynthEngine()) ??
          await resolveSoundfontRecall(reference, peekFluidSynthEngine, current);
        if (!current()) return;
        if (deferPatch) {
          if (target) {
            await waitForColdBankGap(bindings.canLoadColdBank, signal, () => {
              overrideHold.wait();
              publish({ reference, phase: "waiting", name: reference.name });
            });
            if (!current()) return;
            target = readyTarget(peekFluidSynthEngine()) ?? target;
          }
          begin(target ? "preserve" : policy);
        }
        if (!target) {
          const names = reference.fallback ? `${reference.name} or ${reference.fallback.name}` : reference.name;
          return complete("missing", { name: names });
        }

        const player = peekFluidSynthEngine();
        if (enteringFluid && player && !isFluidSynthEngineRunning(player)) {
          if (!await ensureFluidSynthEngineAwake()) throw new Error("FluidSynth could not resume.");
          if (!current()) return;
        }
        const { active, candidate, source } = target;
        const manualLoad = (cause = "full") => complete("over-budget", { name: candidate.name, preset: candidate.preset,
          cause, message: overBudgetMessage(candidate.name, cause) });
        const cache = peekFluidSynthEngine()?.soundfontCache;
        const admission = soundfontAdmission(target.fileBytes, cache);
        if (!admission.fitsAlone) return manualLoad("too-large");
        const progress = phase => {
          if (phase === "waiting" && current()) overrideHold.wait();
          if (current() && state?.phase !== phase) publish({ reference, phase, name: candidate.name });
        };
        if (!admission.fitsAlongside) {
          await waitForColdBankGap(bindings.canLoadColdBank, signal, () => progress("waiting"));
          if (!current()) return;
          progress("loading");
        }
        let presets;
        let chosen;
        if (active) {
          const [bank, program] = candidate.preset.split(":").map(Number);
          chosen = { bank, program };
          active.selectPreset?.(chosen, { deferAttackProgram: true });
        } else {
          let result;
          try {
            result = await loadFluidSynthSoundFont(source, {
              signal,
              preferredPreset: candidate.preset,
              retainSoundingVoices: true,
              canLoadColdBank: bindings.canLoadColdBank,
              onWaitingForSilence: () => progress("waiting"),
              onLoadingBank: target.fileBytes != null ? () => progress("loading") : undefined,
            });
          } catch (error) {
            if (String(error.message).includes("SoundFont memory budget exceeded")) {
              return manualLoad(memoryErrorCause(error));
            }
            throw error;
          }
          if (!current()) return;
          presets = result.presets ?? [];
          chosen = result.selectedPreset ??
            presets.find(preset => `${preset.bank}:${preset.program}` === candidate.preset) ?? presets[0];
        }

        const preset = chosen ? `${chosen.bank}:${chosen.program}` : candidate.preset;
        getBindings().updateBank(preset, !!source);
        return complete("complete", { name: candidate.name, preset, presets });
      })().catch(error => complete("failed", { message: `Couldn't load ${reference.name}: ${soundfontErrorDetail(error)}` }));
      return bankReady;
    },
    bankRemoved(reference) {
      if (pending) return;
      revision++;
      publish({ reference, phase: "missing" });
    },
    applyActiveProgram(value) {
      getBindings().changeFluidProgram(value, patchPolicy());
    },
    // A new Internal Samples instrument. A bank still loading for a recalled
    // sound keeps loading: the new graph build takes over the recall's wait for
    // it, so the recalled sound arrives with the instrument just chosen.
    applyInstrumentChange(updates) {
      lastTransition?.abort();
      lastTransition = new AbortController();
      if (pending && pendingPatch) {
        pending.transition = lastTransition;
        const { policy, bankReady, bankMix: mix } = pendingPatch;
        getBindings().beginPatch(updates, policy, bankReady, mix, lastTransition.signal);
        return;
      }
      getBindings().beginPatch(updates, patchPolicy(), null, null, lastTransition.signal, "sample");
    },
    markManualBankSelection() {
      if (state && !pending) publish({ reference: state.reference, phase: "manual" });
    },
    editBankMix(updates) {
      if (bankMix) Object.assign(bankMix, updates);
    },
  };
}
