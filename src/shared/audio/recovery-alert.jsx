// Status and actions are separate for every startup/recovery state.
export default function AudioRecoveryAlert({ message, onActivate, activateLabel = "Retry", onReleaseSustain,
  onIncreaseMemory, increaseMemoryLabel, onExtractBank, choiceBusy = false, onSave, onDismiss }) {
  return (
    <div className="audio-recovery-alert">
      <span role="status">{message}</span>
      {onReleaseSustain && <button type="button" onClick={onReleaseSustain}>Release Sustain</button>}
      {onIncreaseMemory && <button type="button" disabled={choiceBusy} onClick={onIncreaseMemory}>
        {increaseMemoryLabel || "Increase Memory allotment and restart audio engines"}
      </button>}
      {onExtractBank && <button type="button" disabled={choiceBusy} onClick={onExtractBank}>Extract selected preset</button>}
      {onActivate && <button type="button" onClick={onActivate}>{activateLabel}</button>}
      {onSave && <button type="button" onClick={onSave}>Report</button>}
      <button type="button" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
