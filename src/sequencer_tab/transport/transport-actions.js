/** Coordinates manual takeover of timed playback without owning playback state.
 * SequenceControls supplies current scheduler/readout callbacks; the edit-commit
 * controller may defer the requested action, but never cancellation of timing.
 * No timers, rendering, scrolling or musical scheduling belong here.
 */
export function stopTimedTransportBefore(action, state, stop) {
  if (state?.running || state?.paused) stop?.({ restoreStartTarget: false });
  action?.();
}

export function createManualTransportActions({
  timedTransportUiState,
  onTimedTransportStop,
  runEditAwareTransportAction,
  getTimedTransportDisplay,
  getTimedTransportStatus,
  onManualHandoff,
  sequenceCueGroups = [],
  onJumpSequenceSnapshot,
  onJumpSequenceCue,
}) {
  function timedActive() {
    const status = getTimedTransportStatus?.();
    return status == null ? timedTransportUiState?.running || timedTransportUiState?.paused :
      status === "running" || status === "paused";
  }
  function timedPosition(target) {
    if (!timedActive()) return null;
    const cueIndex = getTimedTransportDisplay?.()?.activeCueIndex;
    const cue = Number.isInteger(cueIndex) ? sequenceCueGroups[cueIndex] : null;
    if (!cue) return null;
    return target === "snapshot" ? cue.snapshotIndex : cueIndex;
  }
  function captureHandoff(target) {
    const index = timedPosition(target);
    if (index != null) onManualHandoff?.({ kind: target, index });
    return index;
  }
  // `options.priority === "stop"` lets a stop replace movement still queued
  // behind an edit commit.
  const runTransportAction = (action, preserveSoundingNotes = false, options = {}) => {
    if (timedActive()) onTimedTransportStop?.(preserveSoundingNotes
      ? { restoreStartTarget: false, preserveSoundingNotes: true }
      : { restoreStartTarget: false });
    runEditAwareTransportAction(action, options);
  };
  const triggerManualTarget = (target, fallback, direction = 0) => {
    const index = captureHandoff(target);
    if (index == null) return runTransportAction(fallback);
    runTransportAction(() => {
      if (target === "snapshot") onJumpSequenceSnapshot?.(index + direction);
      else onJumpSequenceCue?.(index + direction);
    }, target === "cue" && direction !== 0);
  };
  return { runTransportAction, triggerManualTarget, captureHandoff, timedPosition };
}
