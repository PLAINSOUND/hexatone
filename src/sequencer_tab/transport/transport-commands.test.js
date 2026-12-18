import { expect, it, vi } from "vitest";
import { createTransportCommands } from "./transport-commands.js";

it.each(["stop", "timed-stop", "stop-playback"])("handles End then %s before the next render", command => {
  let stepIndex = -1;
  const reset = vi.fn(() => { stepIndex = -1; });
  const commands = createTransportCommands({
    snapshots: [{ id: 1 }],
    sequenceCueGroups: [],
    playheadIsOff: true,
    playheadIsEnd: false,
    getLiveNavigation: () => ({ snapshotCount: 1, playhead: { stepIndex, stopped: true } }),
    runTransportAction: action => action(),
    onJumpSequenceEnd: () => { stepIndex = 1; },
    onResetSequencePlayhead: reset,
  });
  commands.run("end");
  commands.run(command);
  expect(reset).toHaveBeenCalledOnce();
  expect(stepIndex).toBe(-1);
  expect(commands.enabled.stop).toBe(false);
  expect(commands.enabled["timed-stop"]).toBe(false);
});

it.each([["cue", "play"], ["snapshot", "play"], ["cue", "stop-playback"], ["snapshot", "stop-playback"]])("pauses a stepped %s in place and stops at the selected origin (%s)", (kind, pauseCommand) => {
  let index = 0;
  let stopped = true;
  const arm = value => { index = Number(value); stopped = true; };
  const play = value => { index = value; stopped = false; };
  const rows = [{}, {}, {}];
  const commands = createTransportCommands({
    snapshots: rows, sequenceCueGroups: rows, sortedBars: [],
    getLiveNavigation: () => ({ snapshotCount: rows.length,
      playhead: { stepIndex: index, markerIndex: index, stopped },
      pendingTransportSelection: stopped && kind === "cue" ? { cueIndex: index } : {} }),
    armPendingCue: arm, armPendingSnapshot: arm,
    onPlayCue: play, onPlaySequence: () => play(index),
    onStopSnapshot: () => { stopped = true; },
    onStepSequence: () => play(index + 1), onStepSequenceMarker: () => play(index + 1),
    runTransportAction: action => action(),
  }, kind, () => {});
  commands.select(kind, "1");
  commands.run(kind === "cue" ? "marker-forward" : "step-forward");
  expect(commands.manualPlaying).toBe(true);
  commands.run(pauseCommand);
  expect([index, stopped]).toEqual([2, true]);
  if (pauseCommand === "stop-playback") {
    commands.run(pauseCommand);
    expect([index, stopped]).toEqual([1, true]);
    return;
  }
  commands.run("play");
  expect([index, stopped]).toEqual([2, false]);
  commands.run("stop");
  expect([index, stopped]).toEqual([1, true]);
});

it.each([["stop", "running"], ["timed-stop", "running"], ["stop", "paused"], ["timed-stop", "paused"]])("%s restores the %s timed cue after manual stepping", (stop, initialStatus) => {
  let status = initialStatus;
  const arm = vi.fn();
  const jump = vi.fn();
  const commands = createTransportCommands({
    snapshots: [{ id: 1 }],
    sequenceCueGroups: Array.from({ length: 8 }, () => ({ snapshotIndex: 0 })),
    playhead: { stepIndex: 0, markerIndex: 2 },
    pendingTransportSelection: { cueIndex: 2 },
    timedTransportUiState: { running: true },
    getTimedTransportStatus: () => status,
    getTimedTransportDisplay: () => ({ activeCueIndex: 4 }),
    onTimedTransportStop: () => { status = "stopped"; },
    onJumpSequenceCue: jump,
    onStepSequenceMarker: vi.fn(),
    armPendingCue: arm,
    runTransportAction: action => action(),
  }, "cue", () => {});
  commands.run("marker-forward");
  expect(jump).toHaveBeenCalledWith(5);
  commands.run("marker-forward");
  commands.run(stop);
  expect(arm).toHaveBeenCalledExactlyOnceWith("4");
});

it.each(["cue", "snapshot"])("disables only manual Play/Pause for an empty %s", kind => {
  const commands = createTransportCommands({
    snapshots: [{ notes: [] }], sequenceCueGroups: [{}], playbackNotesByCueIndex: [[]],
    snapshotSelectValue: "0", cueSelectValue: "0", timedTransportUiState: { canPlay: true },
  }, kind, () => {});
  expect(commands.enabled.play).toBe(false);
  expect(commands.enabled.stop).toBe(true);
  expect(commands.enabled["timed-play"]).toBe(true);
});

it("updates the shared Stop target on switching from cue to snapshot and keeps it through pause", () => {
  const session = { stopTarget: { kind: "cue", index: 0 } };
  const playhead = { stepIndex: 2, markerIndex: 3, stopped: false };
  const arm = vi.fn();
  const commands = createTransportCommands({
    snapshots: Array.from({ length: 5 }, () => ({ notes: [{}] })),
    sequenceCueGroups: Array.from({ length: 5 }, (_, n) => ({ snapshotIndex: n })),
    transportSession: session, playhead,
    onStepSequence: () => { playhead.stepIndex++; },
    onStopSnapshot: () => { playhead.stopped = true; },
    armPendingSnapshot: arm, runTransportAction: action => action(),
  }, "cue", () => {});
  commands.run("step-forward");
  expect(session.stopTarget).toEqual({ kind: "snapshot", index: 2 });
  commands.run("play");
  expect(playhead.stepIndex).toBe(3);
  commands.run("timed-stop");
  expect(arm).toHaveBeenCalledExactlyOnceWith("2");
});

it("marks Stop and pause as priority over movement queued behind an edit", () => {
  const session = { stopTarget: null };
  const playhead = { stepIndex: 2, markerIndex: null, stopped: false };
  const calls = [];
  const commands = createTransportCommands({
    snapshots: Array.from({ length: 5 }, () => ({ notes: [{}] })),
    sequenceCueGroups: Array.from({ length: 5 }, (_, n) => ({ snapshotIndex: n })),
    transportSession: session, playhead, playingSnapshotId: 3,
    onStepSequence: () => { playhead.stepIndex++; },
    onStopSnapshot: () => { playhead.stopped = true; },
    runTransportAction: (action, options) => { calls.push(options?.priority ?? null); action(); },
  }, "snapshot", () => {});
  commands.run("step-forward");
  commands.run("stop");
  expect(calls).toEqual([null, "stop"]);
});

it("waits for edits before timed start but pauses immediately", () => {
  let pending;
  let status = "stopped";
  const toggle = vi.fn();
  const commands = createTransportCommands({
    snapshots: [{ notes: [] }], sequenceCueGroups: [],
    timedTransportUiState: { canPlay: true },
    getTimedTransportStatus: () => status,
    runTransportAction: action => { pending = action; },
    onTimedTransportPlayPause: toggle,
  }, "snapshot", () => {});
  commands.run("timed-play");
  expect(toggle).not.toHaveBeenCalled();
  pending();
  status = "running";
  commands.run("timed-play");
  expect(toggle).toHaveBeenCalledTimes(2);
});
