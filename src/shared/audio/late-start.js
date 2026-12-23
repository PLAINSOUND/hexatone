// Late-start compensation shared by the audio worklet engines.
//
// A start that reaches the audio thread after its target frame has been
// rendered begins in the next block. The engine then starts the voice where it
// would be had it started on time (oscillator phase, sample playhead), so
// layers of one note stay in phase whichever block each start lands in.
// Envelopes are not advanced: they begin at the actual start, with at least
// LATE_START_FADE_MS, so a voice joined mid-waveform does not click.

// Beyond this a note is late enough that alignment no longer matters, and a
// fresh start keeps sample attack transients whole.
export const LATE_START_MAX_FRAMES = 2048;
export const LATE_START_FADE_MS = 1;

/** Frames to catch up for an event due at eventFrame, applied at frame. */
export function lateStartFrames(eventFrame, frame) {
  const late = frame - eventFrame;
  return late > 0 && late <= LATE_START_MAX_FRAMES ? late : 0;
}
