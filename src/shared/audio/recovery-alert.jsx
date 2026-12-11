import { useEffect, useState } from "preact/hooks";

// Status and actions are separate for every startup/recovery state.
export default function AudioRecoveryAlert({ message, onActivate, activateLabel = "Retry", onReleaseSustain,
  children, onExtractBank, choiceBusy = false, onTap, onSave, onDismiss }) {
  // Answer a Retry/Start tap at once, whichever path then starts the audio.
  const [activating, setActivating] = useState(false);
  useEffect(() => setActivating(false), [message]);
  const activate = async () => {
    setActivating(true);
    try {
      await onActivate();
    } finally {
      setActivating(false);
    }
  };
  return (
    <div className="audio-recovery-alert">
      {/* With onTap the message itself starts audio, like a tap anywhere else. */}
      <span role="status" onClick={onTap}>{activating ? "Starting audio…" : message}</span>
      {children}
      {onReleaseSustain && <button type="button" onClick={onReleaseSustain}>Release Sustain</button>}
      {onExtractBank && <button type="button" disabled={choiceBusy} onClick={onExtractBank}>Extract selected preset</button>}
      {onActivate && <button type="button" onClick={activate}>{activateLabel}</button>}
      {onSave && <button type="button" onClick={onSave}>Report</button>}
      <button type="button" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
