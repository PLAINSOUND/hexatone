// The tempo in force at a sequence position, as Copy writes it into a range's
// edges. Shared by forward and reversed marker copying.
import { deriveTerminalBarlinePosition } from "../transport/transport.js";
import { deriveTempoAtSequencePosition } from "../transport/playback-timeline.js";

export function sampleRangeTempo(position, { tempi, bars, snapshots }) {
  const { bpm, beatNumerator, beatDenominator } =
    deriveTempoAtSequencePosition(position, tempi, bars, deriveTerminalBarlinePosition(snapshots, bars));
  return { bpm, beatNumerator, beatDenominator, beatLength: 4 * beatNumerator / beatDenominator };
}
