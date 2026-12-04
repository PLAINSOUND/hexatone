import { deriveTransportSelectionState, isSequenceEnd } from "./transport-selection.js";
import { createManualTransportActions, stopTimedTransportBefore } from "./transport-actions.js";

// The sequencer owns these commands even when no transport strip is rendered.
export function createTransportCommands(state, playFromTarget, onTargetChange) {
  const { timedTransportUiState: timed, sequenceCueGroups: cues, snapshots, playheadIsOff,
    playheadIsEnd, onTimedTransportStop, terminalSequenceTarget } = state;
  const manual = state.manualTransport ?? { origin: null };
  const { runTransportAction, triggerManualTarget, captureHandoff } = createManualTransportActions({
    ...state, runEditAwareTransportAction: state.runTransportAction,
    onManualHandoff: origin => { manual.origin = origin; },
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
  function atEnd() {
    const live = state.getLiveNavigation?.();
    return live ? isSequenceEnd(live.playhead?.stepIndex, live.snapshotCount ?? snapshots.length) : playheadIsEnd;
  }
  function canStopTimed() {
    const status = state.getTimedTransportStatus?.();
    return status == null ? !!timed?.canStop : status === "running" || status === "paused";
  }
  function manualPlaying() {
    const position = state.getLiveNavigation?.()?.playhead ?? state.playhead;
    return !canStopTimed() && !timed?.running && position?.stopped === false;
  }
  function rememberStart(kind) {
    if (manual.origin) return;
    const nav = state.getLiveNavigation?.();
    const pending = nav?.pendingTransportSelection ?? state.pendingTransportSelection;
    const position = nav?.playhead ?? state.playhead;
    const index = kind === "cue" ? pending?.cueIndex ?? position?.markerIndex :
      pending?.snapshotIndex ?? position?.stepIndex;
    manual.origin = Number.isInteger(index) && index >= 0 &&
      index < (kind === "cue" ? cues.length : snapshots.length)
      ? { kind, index } : { kind: "start" };
  }
  function pauseManual() {
    rememberStart(playFromTarget);
    runTransportAction(() => {
      state.onStopSnapshot?.(null, { armCurrentPosition: true });
      manual.paused = true;
    });
  }
  const enabled = {
    ...stepAvailability(state),
    start: hasNotes || !playheadIsOff, end: hasNotes || !playheadIsEnd,
    play: hasNotes, "play-snapshot": hasNotes,
    get stop() { return !!manual.origin || canStopTimed() || atEnd() || state.getLiveNavigation?.()?.playhead?.stopped === false || !!state.playingSnapshotId; },
    "stop-playback": true,
    "timed-play": !!timed?.canPlay,
    get "timed-stop"() { return !!manual.origin || atEnd() || canStopTimed(); },
  };
  function step(kind, direction, selection) {
    manual.paused = false;
    rememberStart(kind);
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
  const resetToStart = () => runTransportAction(() => state.onResetSequencePlayhead?.());
  function stop() {
    manual.paused = false;
    if (canStopTimed() || state.getTimedTransportStatus?.() === "finished") {
      manual.origin = null;
      return onTimedTransportStop?.();
    }
    const origin = manual.origin;
    manual.origin = null;
    if (origin && origin.kind !== "start") return runTransportAction(() => {
      setPlayFromTarget(origin.kind === "snapshot" ? "snapshot" : "cue");
      if (origin.kind === "cue") cueValue = String(origin.index);
      if (origin.kind === "bar") state.onSelectSequenceBar?.(origin.index);
      else (origin.kind === "cue" ? state.armPendingCue : state.armPendingSnapshot)?.(String(origin.index));
    });
    if (origin || atEnd()) return resetToStart();
    if (manualPlaying() || state.playingSnapshotId != null || state.playingSnapshotIds?.length)
      return runTransportAction(() => state.onStopSnapshot?.(null, { armCurrentPosition: true }));
  }
  const actions = {
    start: () => { manual.paused = false; manual.origin = null; return resetToStart(); },
    end: () => { manual.paused = false; return runTransportAction(() => state.onJumpSequenceEnd?.()); },
    stop,
    "play-snapshot": () => {
      manual.paused = false;
      let held = true;
      let release;
      const handoffIndex = captureHandoff("snapshot");
      runTransportAction(() => {
        if (!held) return;
        const options = { onReleaseReady: callback => { release = callback; } };
        if (handoffIndex != null) state.onJumpSequenceSnapshot?.(handoffIndex, options);
        else state.onPlaySequence?.(options);
      });
      return () => { held = false; release?.(); };
    },
    play: () => {
      if (manualPlaying()) return pauseManual();
      manual.paused = false;
      rememberStart(playFromTarget);
      return triggerManualTarget(playFromTarget, () => {
        const pendingCue = state.getLiveNavigation?.()?.pendingTransportSelection?.cueIndex;
        const index = pendingCue ?? Number(cueValue);
        if (playFromTarget === "cue" && (pendingCue != null || cueValue !== "") && Number.isInteger(index) &&
            index >= 0 && index < cues.length && state.onPlayCue) return state.onPlayCue(index);
        state.onPlaySequence?.();
      });
    },
    "timed-play": () => {
      manual.paused = false;
      manual.origin = null;
      return state.onTimedTransportPlayPause?.();
    },
    "timed-stop": stop,
    "stop-playback": () => {
      const status = state.getTimedTransportStatus?.();
      if (status === "running" || (status == null && timed?.running))
        return state.onTimedTransportPlayPause?.();
      if (!canStopTimed() && !manual.paused && (manualPlaying() || state.playingSnapshotIds?.length ||
        state.playingSnapshotId != null)) return pauseManual();
      return stop();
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
      manual.paused = false;
      manual.origin = { kind: field, index };
      if (field === "bar") state.onSelectSequenceBar?.(index);
      else (field === "snapshot" ? state.armPendingSnapshot : state.armPendingCue)?.(String(index));
    }, timed, onTimedTransportStop);
  }
  return {
    enabled, select, playFromTarget,
    get manualPlaying() { return manualPlaying(); },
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
