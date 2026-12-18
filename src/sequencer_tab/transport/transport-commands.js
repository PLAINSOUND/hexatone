import { deriveTransportSelectionState, isSequenceEnd } from "./transport-selection.js";
import { createManualTransportActions, stopTimedTransportBefore } from "./transport-actions.js";

// The sequencer owns these commands even when no transport strip is rendered.
export function createTransportCommands(state, playFromTarget, onTargetChange) {
  const { timedTransportUiState: timed, sequenceCueGroups: cues, snapshots, playheadIsOff,
    playheadIsEnd, onTimedTransportStop, terminalSequenceTarget } = state;
  const session = state.transportSession ?? { stopTarget: null, manualPaused: false };
  const { runTransportAction, triggerManualTarget, captureHandoff, timedPosition } = createManualTransportActions({
    ...state, runEditAwareTransportAction: state.runTransportAction,
    onManualHandoff: origin => { session.stopTarget = origin; },
  });
  // Several MIDI bindings can fire before the next UI render.
  let cueValue = state.cueSelectValue;
  const setPlayFromTarget = kind => {
    playFromTarget = kind;
    onTargetChange(kind);
  };
  const hasNotes = snapshots.length > 0;
  function stepAvailability(selection) {
    if (timed?.running || timed?.paused || canStopTimed()) return {
      "step-back": hasNotes, "marker-back": hasNotes, "step-forward": hasNotes, "marker-forward": hasNotes,
    };
    const canStepBack = hasNotes && !selection.playhead?.preStart;
    return {
      "step-back": canStepBack && selection.impliedPendingSnapshotIndex !== "0",
      "marker-back": canStepBack && selection.impliedPendingCueIndex !== "0",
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
  // The active transport supplies the musical cursor. Read the live selection
  // before the rendered menu so rapid controller presses see the same position.
  function playPosition(kind) {
    const timedIndex = timedPosition(kind);
    if (timedIndex != null) return timedIndex;
    const nav = state.getLiveNavigation?.();
    const pending = nav?.pendingTransportSelection ?? state.pendingTransportSelection;
    const position = nav?.playhead ?? state.playhead;
    const selected = kind === "cue" ? pending?.cueIndex ?? position?.markerIndex :
      pending?.snapshotIndex ?? position?.stepIndex;
    if (Number.isInteger(selected) && selected >= 0) return selected;
    const displayed = kind === "cue" ? cueValue : state.snapshotSelectValue;
    return displayed == null || displayed === "" ? null : Number(displayed);
  }
  function rememberStart(kind) {
    const switchingManualMode = kind !== playFromTarget && (manualPlaying() || session.manualPaused);
    if (session.stopTarget && !switchingManualMode) return;
    const index = playPosition(kind);
    session.stopTarget = Number.isInteger(index) && index >= 0 &&
      index < (kind === "cue" ? cues.length : snapshots.length)
      ? { kind, index } : { kind: "start" };
  }
  function pauseManual() {
    rememberStart(playFromTarget);
    runTransportAction(() => {
      state.onStopSnapshot?.(null, { armCurrentPosition: true });
      session.manualPaused = true;
    }, false, STOP);
  }
  function emptyPlayFromTarget() {
    const cue = playFromTarget === "cue";
    const value = playPosition(playFromTarget);
    if (value == null || value === "") return false;
    const notes = cue ? state.playbackNotesByCueIndex?.[value] : snapshots[value]?.notes;
    return notes?.length === 0;
  }
  const enabled = {
    ...stepAvailability(state),
    start: hasNotes || !playheadIsOff, end: hasNotes || !playheadIsEnd,
    get play() { return hasNotes && !emptyPlayFromTarget(); },
    "play-snapshot": hasNotes,
    get stop() { return emptyPlayFromTarget() || !!session.stopTarget || canStopTimed() || atEnd() || state.getLiveNavigation?.()?.playhead?.stopped === false || !!state.playingSnapshotId; },
    "stop-playback": true,
    "timed-play": !!timed?.canPlay,
    get "timed-stop"() { return !!session.stopTarget || atEnd() || canStopTimed(); },
  };
  function step(kind, direction, selection) {
    rememberStart(kind);
    session.manualPaused = false;
    setPlayFromTarget(kind);
    const snapshot = kind === "snapshot";
    if (selection.playheadIsEnd && direction > 0 && !canStopTimed() && !timed?.running && !timed?.paused)
      return runTransportAction(() => (snapshot ? state.onJumpSequenceSnapshot : state.onJumpSequenceCue)?.(0));
    triggerManualTarget(kind, () => (snapshot ? state.onStepSequence : state.onStepSequenceMarker)?.(direction), direction);
  }
  const steps = {
    "step-back": selection => step("snapshot", -1, selection),
    "step-forward": selection => step("snapshot", 1, selection),
    "marker-back": selection => step("cue", -1, selection),
    "marker-forward": selection => step("cue", 1, selection),
  };
  const STOP = { priority: "stop" };
  const resetToStart = () => runTransportAction(() => state.onResetSequencePlayhead?.(), false, STOP);
  function stop() {
    session.manualPaused = false;
    if (canStopTimed() || state.getTimedTransportStatus?.() === "finished") {
      return onTimedTransportStop?.();
    }
    const origin = session.stopTarget;
    session.stopTarget = null;
    if (origin && origin.kind !== "start") return runTransportAction(() => {
      setPlayFromTarget(origin.kind === "snapshot" ? "snapshot" : "cue");
      if (origin.kind === "cue") cueValue = String(origin.index);
      if (origin.kind === "bar") state.onSelectSequenceBar?.(origin.index);
      else (origin.kind === "cue" ? state.armPendingCue : state.armPendingSnapshot)?.(String(origin.index));
    }, false, STOP);
    if (origin || atEnd() || emptyPlayFromTarget()) return resetToStart();
    if (manualPlaying() || state.playingSnapshotId != null || state.playingSnapshotIds?.length)
      return runTransportAction(() => state.onStopSnapshot?.(null, { armCurrentPosition: true }), false, STOP);
  }
  const actions = {
    start: () => { session.manualPaused = false; session.stopTarget = null; return resetToStart(); },
    end: () => { session.manualPaused = false; return runTransportAction(() => state.onJumpSequenceEnd?.()); },
    stop,
    "play-snapshot": () => {
      session.manualPaused = false;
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
      session.manualPaused = false;
      rememberStart(playFromTarget);
      return triggerManualTarget(playFromTarget, () => {
        const index = playPosition(playFromTarget);
        if (playFromTarget === "cue" && Number.isInteger(index) &&
            index >= 0 && index < cues.length && state.onPlayCue) return state.onPlayCue(index);
        state.onPlaySequence?.();
      });
    },
    "timed-play": () => {
      session.manualPaused = false;
      if (state.getTimedTransportStatus?.() === "running" || timed?.running)
        return state.onTimedTransportPlayPause?.();
      return state.runTransportAction(() => state.onTimedTransportPlayPause?.());
    },
    "timed-stop": stop,
    "stop-playback": () => {
      const status = state.getTimedTransportStatus?.();
      if (status === "running" || (status == null && timed?.running))
        return state.onTimedTransportPlayPause?.();
      if (!canStopTimed() && !session.manualPaused && (manualPlaying() || state.playingSnapshotIds?.length ||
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
      session.manualPaused = false;
      session.stopTarget = { kind: field, index };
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
