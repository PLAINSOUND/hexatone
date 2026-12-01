import { instruments } from "../sample_synth/instruments.js";
import { peekFluidSynthEngine } from "../fluidsynth_synth/index.js";
import { soundfontStorageKey } from "../fluidsynth_synth/soundfont-storage.js";
import { LAST_SOUNDFONT_KEY, rememberBankPreset } from "../fluidsynth_synth/soundfont-catalog.js";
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
  engine.selectPreset(preset);
  rememberWorkingBank();
  recall?.markManualBankSelection();
  const value = `${preset.bank}:${preset.program}`;
  if (engine.soundfontSource) rememberBankPreset(soundfontStorageKey(engine.soundfontSource), value);
  if (settings.output_fluidsynth && recall?.applyActiveProgram) recall.applyActiveProgram(value);
  else onChange("fluidsynth_preset", value);
}

export function selectInternalInstrument(instrument, settings, recall, onChange) {
  if (settings.output_sample && recall?.applyInstrumentChange) recall.applyInstrumentChange({ instrument });
  else onChange("instrument", instrument);
  sessionStorage.setItem("instrument", instrument);
}

export function soundSelector(id, settings, recall, onChange, value) {
  const internal = id === "select:instrument";
  const engine = internal ? null : peekFluidSynthEngine();
  const options = internal ? samples : engine?.presets ?? [];
  const index = internal ? samples.indexOf(settings.instrument) : options.findIndex(p =>
    p.bank === engine?.selectedPreset?.bank && p.program === engine?.selectedPreset?.program);
  const last = options.length - 1;
  if (value === undefined) return last > 0 ? Math.max(0, index) * 127 / last : 0;
  if (last < 0) return;
  const next = Math.round(value * last / 127);
  if (index === next) return;
  if (internal) {
    selectInternalInstrument(options[next], settings, recall, onChange);
  } else if (engine.soundfontId != null && !engine.pendingSoundfont &&
      !["checking", "waiting", "loading"].includes(recall?.state?.phase)) {
    selectActiveProgram(engine, options[next], recall, onChange, settings);
  }
}
