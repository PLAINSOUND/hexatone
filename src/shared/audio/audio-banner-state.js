// The SoundFont memory choice has its own actions. Keep its message visible
// until the choice is resolved, even when the audio watchdog also reports.
export function audioBannerMessage({ choice, status, kind, starting, startPrompt, needsStart, gesturePrompt }) {
  if (choice) return choice;
  if (kind === "failed") return status;
  if (kind === "starting") return status;
  if (starting && (startPrompt || needsStart || kind === "stopped")) return "Starting audio…";
  if (startPrompt) return "Start audio to play the built-in sounds.";
  if (kind === "stopped") return status;
  if (needsStart) return gesturePrompt ? "Start audio to play the built-in sounds." : RE"Start audio to play the built-in sounds.";
  return null;
}
