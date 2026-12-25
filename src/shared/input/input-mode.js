// Input Mode values (midiin_mapping_target).
//
// MIDI with Incoming Tuning plays each note at the pitch it arrives with (MTS,
// MPE note and pitch bend, or 12edo), like a Sequencer voice: no key lights
// up. Keys runs it as the "scale" target with inputRuntime.incomingTuning set,
// so incoming MTS is read and controller layouts and colours stay as in MIDI
// to Nearest Scale Degree, which snaps notes to keys instead.

export const INCOMING_TUNING_TARGET = "incoming_tuning";

/** Whether an Input Mode maps notes to their nearest scale degree. */
export function usesScaleMapping(target) {
  return target === "scale" || target === INCOMING_TUNING_TARGET;
}
