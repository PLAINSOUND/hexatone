import { deriveTransportSelectionState } from "./transport-selection.js";
import { createManualTransportActions, stopTimedTransportBefore } from "./transport-actions.js";

// The sequencer owns these commands even when no transport strip is rendered.
export function createTransportCommands(state, playFromTarget, onTargetChange) {
  const { timedTransportUiState: timed, sequenceCueGroups: cues, snapshots, playheadIsOff,
    playheadIsEnd, onTimedTransportStop, terminalSequenceTarget } = state;
  const { runTransportAction, triggerManualTarget } = createManualTransportActions({
    ...state, runEditAwareTransportAction: state.runTransportAction,
  });
  // Several MIDI bindings can fire before the next UI render.
  let cueValue = state.cueSelectValue;
  const setPlayFromTarget = kind => {
    playFromTarget = kind;
    onTargetChange(kind);
  };
  const hasNotes = snapshots.length > 0;
  function stepAvailability(selection) {
    const canStepBack = hasNotes && !selection.playhead?.preStart;
    return {
      "step-back": canStepBack && (timed?.running || selection.impliedPendingSnapshotIndex !== "0"),
      "marker-back": canStepBack && (timed?.running || selection.impliedPendingCueIndex !== "0"),
      "step-forward": hasNotes && !(selection.playheadIsOff &&
        (selection.nextSnapshotIndexFromBar < 0 || selection.nextSnapshotIndexFromBar >= snapshots.length)),
      "marker-forward": hasNotes && !(selection.playheadIsOff && selection.nextCueIndexFromBar < 0),
    };
  }
  const enabled = {
    ...stepAvailability(state),
    start: hasNotes || !playheadIsOff, end: hasNotes || !playheadIsEnd,
    play: hasNotes, "play-snapshot": hasNotes, stop: !!state.playingSnapshotId,
    "stop-playback": true,
    "timed-play": !!timed?.canPlay, "timed-stop": !!timed?.canStop,
  };
  function step(kind, direction, selection) {
    setPlayFromTarget(kind);
    const snapshot = kind === "snapshot";
    if (selection.playheadIsEnd && direction > 0)
      return runTransportAction(() => (snapshot ? state.onJumpSequenceSnapshot : state.onJumpSequenceCue)?.(0));
    triggerManualTarget(kind, () => (snapshot ? state.onStepSequence : state.onStepSequenceMarker)?.(direction), direction);
  }
  const steps = {
    "step-back": selection => step("snapshot", -1, selection),
    "step-forward": selection => step("snapshot", 1, selection),
    "marker-back": selection => step("cue", -1, selection),
    "marker-forward": selection => step("cue", 1, selection),
  };
  const actions = {
    start: () => runTransportAction(() => state.onResetSequencePlayhead?.()),
    end: () => runTransportAction(() => state.onJumpSequenceEnd?.()),
    stop: () => runTransportAction(() => state.onStopSnapshot?.(null, { armCurrentPosition: true })),
    "play-snapshot": () => {
      let held = true;
      let release;
      const cue = timed?.running ? cues[state.getTimedTransportDisplay?.()?.activeCueIndex] : null;
      runTransportAction(() => {
        if (!held) return;
        const options = { onReleaseReady: callback => { release = callback; } };
        if (cue) state.onJumpSequenceSnapshot?.(cue.snapshotIndex, options);
        else state.onPlaySequence?.(options);
      });
      return () => { held = false; release?.(); };
    },
    play: () => triggerManualTarget(playFromTarget, () => {
      const index = Number(cueValue);
      if (playFromTarget === "cue" && cueValue !== "" && Number.isInteger(index) &&
          index >= 0 && index < cues.length && state.onPlayCue) return state.onPlayCue(index);
      state.onPlaySequence?.();
    }),
    "timed-play": () => state.onTimedTransportPlayPause?.(),
    "timed-stop": () => onTimedTransportStop?.(),
    "stop-playback": () => {
      const status = state.getTimedTransportStatus?.();
      if (status === "running" || status === "paused" || (status == null && timed?.canStop))
        return onTimedTransportStop?.();
      const position = state.getLiveNavigation?.()?.playhead ?? state.playhead;
      if (position?.stopped === false || state.playingSnapshotId != null || state.playingSnapshotIds?.length)
        state.runTransportAction(() => state.onStopSnapshot?.(null, { armCurrentPosition: true }));
    },
  };
  function select(field, value) {
    const length = { bar: state.sortedBars.length, snapshot: snapshots.length, cue: cues.length }[field];
    const index = Number(value);
    const terminal = field !== "bar" && playheadIsEnd && value === terminalSequenceTarget;
    if (!Number.isInteger(length) || value === "" || (!terminal && (!Number.isInteger(index) || index < 0 || index >= length))) return;
    setPlayFromTarget(field === "snapshot" ? "snapshot" : "cue");
    stopTimedTransportBefore(() => {
      if (field === "cue") cueValue = value;
      if (terminal) return;
      if (field === "bar") state.onSelectSequenceBar?.(index);
      else (field === "snapshot" ? state.armPendingSnapshot : state.armPendingCue)?.(String(index));
    }, timed, onTimedTransportStop);
  }
  return {
    enabled, select, playFromTarget,
    run(command) {
      const id = command === "timed-start" ? "start" : command === "timed-end" ? "end" : command;
      if (Object.hasOwn(steps, id)) {
        // MIDI presses can outrun the frame that publishes the sidebar cursor.
        const live = state.getLiveNavigation?.();
        if (live && live.playhead !== state.playhead) {
          const selection = deriveTransportSelectionState({
            ...live, snapshots, sortedBars: state.sortedBars, sequenceCueGroups: cues,
          });
          if (stepAvailability({ ...selection, playhead: live.playhead })[id]) steps[id](selection);
        } else if (enabled[id]) steps[id](state);
      } else if (Object.hasOwn(actions, id) && enabled[id]) return actions[id]();
    },
  };
}
