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
  const canStepBack = hasNotes && !state.playhead?.preStart;
  const enabled = {
    "step-back": canStepBack && (timed?.running || state.impliedPendingSnapshotIndex !== "0"),
    "marker-back": canStepBack && (timed?.running || state.impliedPendingCueIndex !== "0"),
    "step-forward": hasNotes && !(playheadIsOff && (state.nextSnapshotIndexFromBar < 0 || state.nextSnapshotIndexFromBar >= snapshots.length)),
    "marker-forward": hasNotes && !(playheadIsOff && state.nextCueIndexFromBar < 0),
    start: hasNotes || !playheadIsOff, end: hasNotes || !playheadIsEnd,
    play: hasNotes, stop: !!state.playingSnapshotId,
    "timed-play": !!timed?.canPlay, "timed-stop": !!timed?.canStop,
  };
  function step(kind, direction) {
    setPlayFromTarget(kind);
    const snapshot = kind === "snapshot";
    if (playheadIsEnd && direction > 0)
      return runTransportAction(() => (snapshot ? state.onJumpSequenceSnapshot : state.onJumpSequenceCue)?.(0));
    triggerManualTarget(kind, () => (snapshot ? state.onStepSequence : state.onStepSequenceMarker)?.(direction), direction);
  }
  const actions = {
    "step-back": () => step("snapshot", -1), "step-forward": () => step("snapshot", 1),
    "marker-back": () => step("cue", -1), "marker-forward": () => step("cue", 1),
    start: () => runTransportAction(() => state.onResetSequencePlayhead?.()),
    end: () => runTransportAction(() => state.onJumpSequenceEnd?.()),
    stop: () => runTransportAction(() => state.onStopSnapshot?.(null, { armCurrentPosition: true })),
    play: () => triggerManualTarget(playFromTarget, () => {
      const index = Number(cueValue);
      if (playFromTarget === "cue" && cueValue !== "" && Number.isInteger(index) &&
          index >= 0 && index < cues.length && state.onPlayCue) return state.onPlayCue(index);
      state.onPlaySequence?.();
    }),
    "timed-play": () => state.onTimedTransportPlayPause?.(),
    "timed-stop": () => onTimedTransportStop?.(),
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
      if (Object.hasOwn(actions, id) && enabled[id]) actions[id]();
    },
  };
}
