// The Internal Sounds fader uses a squared law, like the SuperCollider layer
// and DSF faders and FluidSynth's CC7: halving it lowers the level by 12 dB.
// 0.5 keeps the level the linear fader gave (0.5); full is 6 dB above the old
// maximum.
export const SAMPLE_FADER_TOP_GAIN = 2;
/** The Internal Sounds output gain for a fader position (0-1). */
export const sampleVolumeGain = position => SAMPLE_FADER_TOP_GAIN * position * position;

// Shared by the sample controls and graph installation; zero is a saved mute.
export function readSampleVolume() {
  const value = Number(localStorage.getItem("synth_volume") ?? 0.5);
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.5;
}
