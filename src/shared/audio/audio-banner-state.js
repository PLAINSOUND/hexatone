const startAudioPrompt = "Tap the canvas or press Start Audio to play the built-in sounds.";

// The SoundFont memory choice has its own actions. Keep its message visible
// until the choice is resolved, even when the audio watchdog also reports.
export function audioBannerMessage({ choice, status, kind, starting, startPrompt, needsStart, gesturePrompt }) {
  if (choice) return choice;
  if (kind === "failed") return status;
  if (kind === "starting") return status;
  if (startPrompt) return startAudioPrompt;
  if (starting && (needsStart || kind === "stopped")) return "Starting audio…";
  if (kind === "stopped") return status;
  if (needsStart) return gesturePrompt ? startAudioPrompt : "Audio is not ready. Tap Retry to prepare built-in sounds.";
  return null;
}
