// Channel-specific pressure/timbre does not imply channel-specific pitch.
// Lumatone bypass encodes layout position in channels but has a global wheel.
export function ignoresIncomingPitchBend(controller, runtime) {
  // Single-channel Exquis bends have no source-note identity: concurrent
  // touches cannot safely be routed to either individual or recent notes.
  return controller?.id === "exquis" && !runtime?.mpeInput;
}

export function usesPerChannelPitchBend(runtime) {
  return !!(runtime?.mpeInput ||
    (runtime?.perChannelExpression && runtime?.perChannelPitchBend !== false));
}

// MPE Pitch Bend Range 0 means the controller's pitch bend is ignored: notes
// stay on their degree whatever the mapping or controller.
export function suppressesMpePitchBend(runtime) {
  return !!runtime?.mpeInput && Number(runtime?.scaleBendRange) === 0;
}

// Channel pressure shared by every sounding note, rather than owned per note.
export function usesGlobalChannelPressure(runtime) {
  return !runtime?.mpeInput && !runtime?.perChannelExpression && runtime?.pressureMode !== "recency";
}
