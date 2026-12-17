import { instruments } from "./sample/instruments.js";
import { peekFluidSynthEngine } from "./fluidsynth/index.js";
import { soundfontStorageKey } from "./fluidsynth/soundfont-storage.js";
import { LAST_SOUNDFONT_KEY, rememberBankPreset } from "./fluidsynth/soundfont-catalog.js";
import { MANUAL_SOUNDFONT_KEY } from "../persistence/io-reload-policy.js";

const samples = instruments.flatMap(group => group.instruments.map(instrument => instrument.fileName));
export const isSoundSelector = id => id === "select:instrument" || id === "select:fluid-program";

export function rememberWorkingBank() {
  try {
    const working = sessionStorage.getItem(LAST_SOUNDFONT_KEY);
    if (working) sessionStorage.setItem(MANUAL_SOUNDFONT_KEY, working);
  } catch { /* Storage is optional. */ }
}

export function selectActiveProgram(engine, preset, recall, onChange, settings) {
  recall?.noteSelection?.();
  engine.selectPreset(preset);
  commitActiveProgram(engine, preset, recall, onChange, settings);
}

// The remembered bank and preset, the session setting, and held-note
// rearticulation for a program already selected on the engine.
function commitActiveProgram(engine, preset, recall, onChange, settings) {
  rememberWorkingBank();
  recall?.markManualBankSelection();
  const value = `${preset.bank}:${preset.program}`;
  if (engine.soundfontSource) rememberBankPreset(soundfontStorageKey(engine.soundfontSource), value);
  if (settings.output_fluidsynth && recall?.applyActiveProgram) recall.applyActiveProgram(value);
  else onChange("fluidsynth_preset", value);
}

export function selectInternalInstrument(instrument, settings, recall, onChange) {
  recall?.noteSelection?.();
  const updates = {
    instrument,
    ...(instrument !== "OFF" ? { sample_attack_ms: null, sample_release_ms: null } : {}),
  };
  if (settings.output_sample && recall?.applyInstrumentChange) recall.applyInstrumentChange(updates);
  else for (const [key, value] of Object.entries(updates)) onChange(key, value);
  sessionStorage.setItem("instrument", instrument);
}

// A knob bound to a sound selector sends a stream of steps. Each Internal
// Samples step would build a new patch, and each FluidSynth step would save
// settings and rearticulate held notes. A sweep is therefore settled:
// - Internal Samples: the first step applies at once (a single encoder click
//   sounds immediately); later steps within the window collapse into the last.
// - FluidSynth: the program changes audibly at every step; saving and
//   rearticulation follow once the knob has rested.
const INSTRUMENT_SETTLE_MS = 100;
const PROGRAM_SETTLE_MS = 150;

// One per app. A pending step belongs to the sweep that scheduled it: any
// other sound choice since then (a menu pick, a sound recall: both counted by
// recall.selectionRevision), an engine switched off, or closing the app drops it.
export function createSoundSelector() {
  let instrumentSweep = null;
  let programSweep = null;
  const revisionOf = recall => recall?.selectionRevision ?? 0;

  function cancel() {
    clearTimeout(instrumentSweep?.timer);
    clearTimeout(programSweep?.timer);
    instrumentSweep = null;
    programSweep = null;
  }

  function sweepInstrument(instrument, settings, recall, onChange) {
    if (instrumentSweep && revisionOf(recall) !== instrumentSweep.revision) cancel();
    if (!instrumentSweep) {
      selectInternalInstrument(instrument, settings, recall, onChange);
      instrumentSweep = { applied: instrument };
    } else clearTimeout(instrumentSweep.timer);
    Object.assign(instrumentSweep, { latest: instrument, settings, recall, onChange, revision: revisionOf(recall) });
    instrumentSweep.timer = setTimeout(() => {
      const sweep = instrumentSweep;
      instrumentSweep = null;
      if (revisionOf(sweep.recall) !== sweep.revision) return;
      if (sweep.latest !== sweep.applied) selectInternalInstrument(sweep.latest, sweep.settings, sweep.recall, sweep.onChange);
    }, INSTRUMENT_SETTLE_MS);
  }

  function sweepProgram(engine, preset, recall, onChange, settings) {
    engine.selectPreset(preset);
    clearTimeout(programSweep?.timer);
    const soundfontId = engine.soundfontId;
    const revision = revisionOf(recall);
    programSweep = { timer: setTimeout(() => {
      programSweep = null;
      // A bank change or another selection since then owns the setting now.
      const current = engine.selectedPreset;
      if (revisionOf(recall) !== revision || engine.soundfontId !== soundfontId ||
        current?.bank !== preset.bank || current?.program !== preset.program) return;
      commitActiveProgram(engine, preset, recall, onChange, settings);
    }, PROGRAM_SETTLE_MS) };
  }

  return {
    cancel,
    step(id, settings, recall, onChange, value) {
      const internal = id === "select:instrument";
      const engine = internal ? null : peekFluidSynthEngine();
      const options = internal ? samples : engine?.presets ?? [];
      const sweeping = instrumentSweep && revisionOf(recall) === instrumentSweep.revision;
      const index = internal ? samples.indexOf(sweeping ? instrumentSweep.latest : settings.instrument) : options.findIndex(p =>
        p.bank === engine?.selectedPreset?.bank && p.program === engine?.selectedPreset?.program);
      const last = options.length - 1;
      if (value === undefined) return last > 0 ? Math.max(0, index) * 127 / last : 0;
      if (last < 0) return;
      const next = Math.round(value * last / 127);
      if (index === next) return;
      if (internal) {
        sweepInstrument(options[next], settings, recall, onChange);
      } else if (engine.soundfontId != null && !engine.pendingSoundfont &&
          !["checking", "waiting", "loading"].includes(recall?.state?.phase)) {
        sweepProgram(engine, options[next], recall, onChange, settings);
      }
    },
  };
}
