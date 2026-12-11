const startAudioPrompt = "Tap or click the keyboard, or press Start Audio, to play the built-in sounds.";
const loadingStartPrompt = "Loading sounds. Tap or click the keyboard, or press Start Audio, to play them.";

// The SoundFont memory choice has its own actions. Keep its message visible
// until the choice is resolved, even when the audio watchdog also reports.
// Before the first tap, click or key press, audio may not start at all, so the
// banner asks for that gesture rather than claiming audio is starting.
export function audioBannerMessage({ choice, status, kind, starting, startPrompt, needsStart, beforeGesture }) {
  if (choice) return choice;
  if (kind === "failed") return status;
  if (startPrompt) return startAudioPrompt;
  if (beforeGesture && needsStart) return starting ? loadingStartPrompt : startAudioPrompt;
  if (kind === "starting") return status;
  if (starting && (needsStart || kind === "stopped")) return "Starting audio…";
  if (kind === "stopped") return status;
  if (needsStart) return "Audio is not ready. Tap Retry to prepare built-in sounds.";
  return null;
}
