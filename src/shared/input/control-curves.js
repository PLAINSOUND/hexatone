// Response curves for continuous controls, defined per target so MIDI knobs,
// user bindings and sidebar faders share one response.
//
// A ladder spreads 127 steps (a MIDI knob's travel) over a range in round
// increments that grow along the travel: 1, 2, 5, 10, 25 ... Each spec lists
// [start, step] pairs and ends with [top]. A target can have several ladders
// for different ranges; a range without one maps linearly.

const LADDER_SPECS = {
  // Internal Sounds attack (0-1000 ms) and release (0-4000 ms).
  sample_attack_ms: [[[0, 1], [48, 2], [80, 5], [150, 10], [400, 25], [1000]]],
  sample_release_ms: [[[0, 1], [30, 2], [60, 5], [140, 10], [300, 25], [700, 50], [1400, 100], [3000, 250], [4000]]],
  // SuperCollider Release Time (0.01-4 s).
  osc_releaseTime: [[[0.01, 0.005], [0.21, 0.01], [0.45, 0.025], [1.1, 0.05], [2.2, 0.1], [3.5, 0.25], [4]]],
};

// DSF Partials: one partial per step up to 32, then exponential to 1024.
const PARTIAL_TARGETS = new Set(["dsf_partials"]);

function buildLadder(spec) {
  const values = [];
  for (let i = 0; i < spec.length - 1; i++) {
    const [start, step] = spec[i];
    const count = Math.round((spec[i + 1][0] - start) / step);
    for (let n = 0; n < count; n++) values.push(Math.round((start + n * step) * 1e6) / 1e6);
  }
  values.push(spec[spec.length - 1][0]);
  return Object.freeze(values);
}

const LADDERS = new Map(Object.entries(LADDER_SPECS).map(([id, specs]) => [id, specs.map(buildLadder)]));

/** The ladder (ascending values, one per knob step) for a target over a range, or null. */
export function ladderFor(targetId, low, high) {
  const bottom = Math.min(low, high), top = Math.max(low, high);
  return LADDERS.get(targetId)?.find(values => values[0] === bottom && values.at(-1) === top) ?? null;
}

export const usesPartialCurve = targetId => PARTIAL_TARGETS.has(targetId);

/** The ladder value nearest to a 0-1 position. */
export const ladderValue = (values, ratio) =>
  values[Math.round(Math.max(0, Math.min(1, ratio)) * (values.length - 1))];

/** A value between ladder steps, interpolated linearly: for continuous dragging. */
export function ladderInterpolate(values, ratio) {
  const x = Math.max(0, Math.min(1, ratio)) * (values.length - 1);
  const i = Math.min(values.length - 2, Math.floor(x));
  return values[i] + (x - i) * (values[i + 1] - values[i]);
}

/** The 0-1 position of a value along a ladder. */
export function ladderPosition(values, value) {
  if (value <= values[0]) return 0;
  if (value >= values.at(-1)) return 1;
  let i = 0;
  while (values[i + 1] < value) i++;
  return (i + (value - values[i]) / (values[i + 1] - values[i])) / (values.length - 1);
}

/** The ladder's step size at a value: the spacing of the segment it falls in. */
export function ladderStep(values, value) {
  let i = 0;
  while (i < values.length - 2 && values[i + 1] <= value) i++;
  return values[i + 1] - values[i];
}
