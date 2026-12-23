import { act, renderHook } from "@testing-library/preact";
import { expect, it, vi } from "vitest";
import useTimedTransportController from "./timed-transport-controller.js";

// Load Now pauses timed playback where it is, so PLAY resumes from there.
it("pauses only running timed playback and reports whether it did", () => {
  let clock = 10;
  const onStopSnapshot = vi.fn();
  const { result } = renderTransport({ onStopSnapshot, clock: () => clock });
  expect(result.current.handleTimedTransportPause()).toBe(false);
  expect(onStopSnapshot).not.toHaveBeenCalled();
  act(() => result.current.handleTimedTransportPlayPause());
  expect(result.current.getTimedTransportStatus()).toBe("running");
  clock = 13;
  let paused;
  act(() => { paused = result.current.handleTimedTransportPause(); });
  expect(paused).toBe(true);
  expect(result.current.getTimedTransportStatus()).toBe("paused");
  expect(onStopSnapshot).toHaveBeenCalledOnce();
  // Already paused: a second Load Now leaves the position alone.
  expect(result.current.handleTimedTransportPause()).toBe(false);
  expect(result.current.getTimedTransportStatus()).toBe("paused");
});

function renderTransport({ onStopSnapshot, clock }) {
  const bursts = [0, 1, 2].map(i => ({ playbackIndex: i, elapsedSeconds: i * 2, sourceCueIndex: i + 1,
    sourceSnapshotIndexes: [i], sequenceTime: 1 + i }));
  return renderHook(({ bursts: playback }) => useTimedTransportController({
    transportSession: { stopTarget: null, manualPaused: false },
    getLiveNavigation: () => ({ playhead: { stepIndex: 0, markerIndex: null, barIndex: 0, stopped: true },
      pendingTransportSelection: null, snapshotCount: 3 }),
    timedPlaybackBursts: playback,
    timedCueTriggers: [],
    timedCueTriggerBySourceIndex: new Map(),
    sequencePlaybackSpeed: 1,
    sequencePlayRepeats: false,
    sortedBars: [],
    formatTransportClock: () => "",
    formatTransportBarBeat: () => "",
    describeTransportTempo: () => "",
    onStopSnapshot,
    getTimedTransportClockSeconds: clock,
  }), { initialProps: { bursts } });
}
