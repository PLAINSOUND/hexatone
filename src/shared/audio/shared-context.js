/**
 * Owns the AudioContext shared by samples, FluidSynth, and DSF.
 * Backend voices and output gains remain owned by their engines.
 */

export let sharedAudioContext = null;

export function peekSharedAudioContext() {
  return sharedAudioContext;
}

export function ensureSharedAudioContext() {
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    sharedAudioContext = new AudioContextClass({
      latencyHint: "interactive",
    });
  }

  return sharedAudioContext;
}

// Start resume synchronously inside the input handler. An earlier resume()
// can still be waiting for user activation when the next gesture arrives.
export async function resumeSharedAudioFromGesture() {
  if (!window.AudioContext && !window.webkitAudioContext) return;
  const context = ensureSharedAudioContext();
  if (context.state === "suspended" || context.state === "interrupted") return context.resume();
}

export function discardSharedAudioContext(expectedContext) {
  if (sharedAudioContext !== expectedContext) {
    return false;
  }

  sharedAudioContext = null;
  return true;
}

