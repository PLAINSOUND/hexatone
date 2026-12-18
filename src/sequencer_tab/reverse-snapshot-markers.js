// Snapshot numbers identify slots. Structural markers delimit spans, so the
// right boundary of a source span becomes the left boundary in the copy.
import { deriveEffectiveTempoMarkers, deriveTerminalBarlinePosition, normalizeBarMarkers, normalizeRepeatMarkers } from "./transport/transport.js";
import { deriveTempoAtSequencePosition } from "./transport/playback-timeline.js";

export function reverseSnapshotMarkers(range, { bars, tempi, repeats, snapshots }) {
  const start = range.startPosition;
  const end = range.endPosition + 1;
  const round = position => Math.round(position * 1e6) / 1e6;
  const mirror = position => round(end + 1 - position);

  const meters = range.includeBars && bars?.length ? normalizeBarMarkers(bars)
    .filter(bar => bar.position >= start && bar.position < end) : [];
  const reversedBars = meters.map((bar, i) => ({
    ...bar, position: mirror(meters[i + 1]?.position ?? end),
  })).reverse();

  // Match the player's nearest preceding start. Never borrow a repeat
  // outside the block, or leave an unmatched end pointing into the destination.
  const reversedRepeats = [];
  let opening = null;
  for (const marker of normalizeRepeatMarkers(repeats)) {
    if (marker.position < start || marker.position > end) continue;
    if (marker.kind === "start") {
      opening = marker;
    } else if (opening) {
      reversedRepeats.push(
        { ...opening, position: mirror(marker.position) },
        { ...marker, position: mirror(opening.position) },
      );
      opening = null;
    }
  }

  // An immediate marker governs the span to its right. A gradual marker
  // instead ends the ramp from its predecessor. Preserve both endpoints,
  // interpolating only when the selection cuts through a ramp.
  const markers = tempi?.length ? deriveEffectiveTempoMarkers(tempi) : [];
  const reversedTempi = [];
  const sample = position => {
    const { bpm, beatNumerator, beatDenominator } =
      deriveTempoAtSequencePosition(position, tempi, bars, deriveTerminalBarlinePosition(snapshots, bars));
    return { bpm, beatNumerator, beatDenominator, beatLength: 4 * beatNumerator / beatDenominator };
  };
  for (let i = markers.length - 1; i >= 0; i--) {
    const marker = markers[i];
    const next = markers[i + 1];
    const left = Math.max(start, marker.position);
    const right = Math.min(end, next?.position ?? end);
    if (left >= right) continue;
    const ramp = next?.mode === "gradual";
    const source = ramp ? (right === next.position ? next : sample(right)) : marker;
    const position = mirror(right);
    const previous = reversedTempi.at(-1);
    // A ramp followed by a jump needs two distinct values at one boundary.
    // End the ramp one sequencer tick early so the jump owns the exact beat.
    if (previous?.position === position && previous.mode === "gradual" &&
        (previous.bpm !== source.bpm || previous.beatNumerator !== source.beatNumerator ||
          previous.beatDenominator !== source.beatDenominator)) {
      const earlier = round(position - 0.000001);
      if (earlier > reversedTempi.at(-2).position) previous.position = earlier;
      else reversedTempi.pop();
    }
    if (reversedTempi.at(-1)?.position !== position) {
      reversedTempi.push({ ...source, position, mode: "immediate" });
    }
    if (ramp) {
      const target = left === marker.position ? marker : sample(left);
      reversedTempi.push({ ...target, position: mirror(left), mode: "gradual" });
    }
  }
  return {
    bars: reversedBars,
    repeats: normalizeRepeatMarkers(reversedRepeats),
    tempi: reversedTempi,
  };
}
