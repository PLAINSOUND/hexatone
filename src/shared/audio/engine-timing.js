/**
 * Per-engine timing offsets.
 *
 * Each engine's attack can be shifted by a few milliseconds so that sharp
 * attacks from different sample edits, SoundFonts and synthesis envelopes line
 * up. Offsets are relative: a live note cannot sound early, so the engine with
 * the smallest offset among those playing the note sounds at once and the
 * others are delayed by the difference. Releases keep the delay of their own
 * attack, so note lengths are unchanged. Expression is not shifted.
 *
 * The built-in engines' offsets are saved with User Sounds; the external MIDI
 * offset is a MIDI setting.
 */

export const TIMING_OFFSET_LIMITS = Object.freeze({ min: -50, max: 50, step: 0.1 });

export const ENGINE_TIMING_KEYS = Object.freeze({
  samples: "timing_offset_samples",
  dsf: "timing_offset_dsf",
  fluidsynth: "timing_offset_fluidsynth",
  supercollider: "timing_offset_supercollider",
  midi: "timing_offset_midi",
});

export const SOUND_TIMING_KEYS = Object.freeze([
  ENGINE_TIMING_KEYS.samples,
  ENGINE_TIMING_KEYS.dsf,
  ENGINE_TIMING_KEYS.fluidsynth,
  ENGINE_TIMING_KEYS.supercollider,
]);

const TIMING_KEY_SET = new Set(Object.values(ENGINE_TIMING_KEYS));
export const isTimingOffsetKey = key => TIMING_KEY_SET.has(key);

const MIDI_FAMILIES = new Set(["mts", "mts_bulk", "mts_static", "mpe", "mono"]);

/** Which offset an output follows, or null for none. */
export function engineTimingId(synth) {
  if (!synth) return null;
  const backend = synth.audioBackend;
  if (backend === "fluidsynth") return "fluidsynth";
  if (backend === "supersonic") return "supercollider";
  if (backend === "dsf" || synth.family === "dsf") return "dsf";
  if (synth.family === "sample") return "samples";
  if (synth.family === "osc") return "supercollider";
  if (MIDI_FAMILIES.has(synth.family)) return "midi";
  return null;
}

export function clampTimingOffset(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const { min, max } = TIMING_OFFSET_LIMITS;
  // 0.1 ms resolution, without binary noise such as 0.30000000000000004.
  return Math.max(min, Math.min(max, Math.round(number * 10) / 10));
}

export const formatTimingOffset = (value, off = false) =>
  off ? "Off" : `${value > 0 ? "+" : ""}${value.toFixed(1)} ms`;

const offsets = new Map();
let anyOffset = false;

/** Install offsets from settings (or a working-sound preview). */
export function setEngineTimingOffsets(settings = {}) {
  for (const [id, key] of Object.entries(ENGINE_TIMING_KEYS)) {
    if (Object.hasOwn(settings, key)) offsets.set(id, clampTimingOffset(settings[key]));
  }
  anyOffset = [...offsets.values()].some(value => value !== 0);
}

export function engineTimingOffsetMs(synth) {
  const id = engineTimingId(synth);
  return id ? offsets.get(id) ?? 0 : 0;
}

/**
 * Delay in ms for each output, relative to the earliest of them, or null when
 * no output is shifted (the common case, kept allocation-free).
 */
export function engineTimingDelays(synths) {
  if (!anyOffset || synths.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const synth of synths) {
    const offset = engineTimingOffsetMs(synth);
    if (offset < min) min = offset;
    if (offset > max) max = offset;
  }
  if (max === min) return null;
  return synths.map(synth => engineTimingOffsetMs(synth) - min);
}

/** Added live latency for the given enabled engine ids (ms). */
export function timingSpreadMs(settings, ids) {
  const values = ids.map(id => clampTimingOffset(settings?.[ENGINE_TIMING_KEYS[id]] ?? 0));
  return values.length ? Math.max(...values) - Math.min(...values) : 0;
}

export function resetEngineTimingOffsetsForTests() {
  offsets.clear();
  anyOffset = false;
}
