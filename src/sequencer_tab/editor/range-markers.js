import { deriveEffectiveTempoMarkers, deriveTerminalBarlinePosition, normalizeRepeatMarkers } from "../transport/transport.js";
import { deriveTempoAtSequencePosition } from "../transport/playback-timeline.js";
import { markersInSnapshotRange } from "./structure-editing.js";

// Slots own their left edge. Closing signs belong to the preceding slot.
// Work only with markers here so the live preview never clones a note.
export function inspectRangeMarkers(range, repeats = [], tempi = []) {
  const start = range.startPosition;
  const end = range.endPosition + 1;
  const pairs = [];
  const skipped = [];
  let opening;
  for (const marker of normalizeRepeatMarkers(repeats)) {
    if (marker.kind === "start") {
      if (marker.position >= end) break;
      if (opening) skipped.push(opening);
      opening = marker.position >= start ? marker : null;
    } else if (marker.position > start && marker.position <= end) {
      if (opening) pairs.push([opening, marker]);
      else skipped.push(marker);
      opening = null;
    }
  }
  if (opening) skipped.push(opening);

  const tempos = tempi.length ? deriveEffectiveTempoMarkers(tempi) : [];
  const cuts = [];
  for (let i = 1; i < tempos.length; i++) {
    if (tempos[i].mode !== "gradual") continue;
    const left = tempos[i - 1].position;
    const right = tempos[i].position;
    if (left < start && start < right) cuts.push(start);
    if (left < end && end < right) cuts.push(end);
  }
  return { pairs, skipped, tempos, cuts };
}

// What a selection would copy, counted from markers alone: the stored bars
// and tempo markers in the range, and the complete repeats (pairs) in it.
export function inspectSnapshotSelection(range, {
  bars = [], tempi = [], repeats = [],
  includeBars = false, includeTempi = false, includeRepeats = false,
} = {}) {
  if (!range?.valid) return null;
  const { pairs } = inspectRangeMarkers(range, includeRepeats ? repeats : [], []);
  return {
    snapshots: range.length,
    bars: includeBars ? markersInSnapshotRange(bars, range, "bars").length : null,
    repeats: includeRepeats ? pairs.length : null,
    tempi: includeTempi ? markersInSnapshotRange(tempi, range, "tempi").length : null,
  };
}

export function sampleRangeTempo(position, { tempi, bars, snapshots }) {
  const { bpm, beatNumerator, beatDenominator } =
    deriveTempoAtSequencePosition(position, tempi, bars, deriveTerminalBarlinePosition(snapshots, bars));
  return { bpm, beatNumerator, beatDenominator, beatLength: 4 * beatNumerator / beatDenominator };
}

export function forwardRangeTempi(range, analysis, source) {
  const start = range.startPosition;
  const end = range.endPosition + 1;
  const selected = analysis.tempos.filter(marker =>
    marker.position >= start && (marker.position < end ||
      (marker.position === end && marker.mode === "gradual")));
  // At the left edge a ramp target becomes the starting tempo. A ramp
  // crossing either edge needs an explicit value at that boundary.
  if (selected[0]?.position === start) {
    selected[0] = { ...selected[0], mode: "immediate" };
  } else if (analysis.tempos.length) {
    selected.unshift({ ...sampleRangeTempo(start, source), position: start, mode: "immediate" });
  }
  if (analysis.cuts.includes(end)) {
    selected.push({ ...sampleRangeTempo(end, source), position: end, mode: "gradual" });
  }
  return selected;
}
