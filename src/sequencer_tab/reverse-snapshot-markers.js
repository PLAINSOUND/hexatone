// Snapshot numbers identify slots. Structural markers delimit spans, so the
// right boundary of a source span becomes the left boundary in the copy.
import { normalizeBarMarkers, normalizeRepeatMarkers } from "./transport/transport.js";
import { sampleRangeTempo } from "./editor/range-markers.js";

export function reverseSnapshotMarkers(range, source, { pairs, tempos: markers }) {
  const { bars } = source;
  const start = range.startPosition;
  const end = range.endPosition + 1;
  const round = position => Math.round(position * 1e6) / 1e6;
  const mirror = position => round(end + 1 - position);

  const meters = range.includeBars && bars?.length ? normalizeBarMarkers(bars)
    .filter(bar => bar.position >= start && bar.position < end) : [];
  const reversedBars = meters.map((bar, i) => ({
    ...bar, position: mirror(meters[i + 1]?.position ?? end),
  })).reverse();

  const reversedRepeats = pairs.flatMap(([opening, closing]) => [
    { ...opening, position: mirror(closing.position) },
    { ...closing, position: mirror(opening.position) },
  ]);

  // An immediate marker governs the span to its right. A gradual marker
  // instead ends the ramp from its predecessor. Preserve both endpoints,
  // interpolating only when the selection cuts through a ramp.
  const reversedTempi = [];
  const sample = position => sampleRangeTempo(position, source);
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
