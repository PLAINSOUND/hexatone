// The audio banner in one place. At most one message; an action only when a
// tap anywhere on the page cannot do the job.
//
// kind comes from useAudioRecovery: "starting", "stopped", "failed", or ""
// for an informational status.
export const TAP_TO_START = "Tap anywhere to start audio.";
export const TAP_TO_RESTART = "Audio stopped. Tap anywhere to restart.";

export function audioBannerState({ choice, status = "", kind = "", starting = false, startPrompt = false,
  needsStart = false, beforeGesture = false, tapAccepted = false } = {}) {
  // The SoundFont memory choice has its own actions; keep it until resolved.
  if (choice) return { message: choice, retry: true, report: true };
  // A failure may repeat on every attempt, so it needs a deliberate Retry and
  // a way to save diagnostics.
  if (status && kind === "failed") return { message: status, retry: true, report: true };
  // A tap or Retry has been accepted and its attempt is still running (SoundFont
  // wait, engine startup, readiness check): never ask for the tap again.
  if (tapAccepted) return { message: status && kind === "starting" ? status : "Starting audio…" };
  if (startPrompt) return { message: TAP_TO_START, tap: true };
  // Before the first tap, click or key press audio may not start at all, so
  // ask for that gesture even while sounds load, rather than claim it starts.
  if (beforeGesture && needsStart) return { message: TAP_TO_START, tap: true };
  if (status && kind === "starting") return { message: status };
  if (starting && (needsStart || kind === "stopped")) return { message: "Starting audio…" };
  if (kind === "stopped" || needsStart) return { message: TAP_TO_RESTART, tap: true };
  if (status && !kind) return { message: status };
  return null;
}
