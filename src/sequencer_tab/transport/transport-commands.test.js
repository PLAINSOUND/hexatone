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

it.each(["stop", "timed-stop"])("%s restores the sounding timed cue after manual stepping", stop => {
  let status = "running";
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
