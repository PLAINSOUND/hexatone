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
  engine.selectPreset(preset);
  rememberWorkingBank();
  recall?.markManualBankSelection();
  const value = `${preset.bank}:${preset.program}`;
  if (engine.soundfontSource) rememberBankPreset(soundfontStorageKey(engine.soundfontSource), value);
  if (settings.output_fluidsynth && recall?.applyActiveProgram) recall.applyActiveProgram(value);
  else onChange("fluidsynth_preset", value);
}

export function selectInternalInstrument(instrument, settings, recall, onChange) {
  const updates = {
    instrument,
    ...(instrument !== "OFF" ? { sample_attack_ms: null, sample_release_ms: null } : {}),
  };
  if (settings.output_sample && recall?.applyInstrumentChange) recall.applyInstrumentChange(updates);
  else for (const [key, value] of Object.entries(updates)) onChange(key, value);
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
