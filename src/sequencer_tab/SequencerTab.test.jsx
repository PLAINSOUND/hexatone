import { useState } from "preact/hooks";
import { act, render, screen, waitFor, within } from "@testing-library/preact";
// Preact Testing Library remaps change to input whenever compat is imported,
// but native select controls still dispatch change (including portal controls).
import { fireEvent } from "../shared/test-utils/dom-events.js";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  loadPersistedSequencerCrashDiagnostics,
  SEQUENCER_CRASH_DIAGNOSTICS_STORAGE_KEY,
} from "../debug/sequencer-crash-diagnostics.js";
import { trackFocusOrigin } from "../shared/ui/canvas-keyboard-focus.js";
import Sequencer from "./SequencerTab.jsx";
import { buildSnapshotDescription } from "./labels.js";
import flightSequenceFile from "./library/preset-sequences/marc-sabat/flight.json";
import { decodeSequenceFile } from "./library/sequence-file.js";
import { loadUserSequences } from "./library/sequence-library.jsx";
import { normalizeBarMarkers, normalizeTempoMarkers } from "./transport/transport.js";
import { deriveSequenceCueGroups, deriveSequenceEvents } from "./trigger-groups.js";
import { deriveCueViewportPlan } from "./view-runtime.js";
import {
  deleteSnapshotRangeFromWorkspace,
  moveSnapshotRangeInWorkspace,
} from "./snapshot-workspace-runtime.js";

trackFocusOrigin();
const flightSequence = decodeSequenceFile(flightSequenceFile);

describe("Sequencer", () => {
  it("keeps range endpoints independent through typing and clamps the end on blur", () => {
    const onDeleteSnapshotRange = vi.fn();
    render(<Sequencer
      snapshots={Array.from({ length: 277 }, (_, index) => ({ id: index + 1, length: 1, notes: [] }))}
      bars={[]} tempi={[]} repeats={[]} onDeleteSnapshotRange={onDeleteSnapshotRange}
    />);
    const start = screen.getByLabelText("copy snapshot range start");
    const end = screen.getByLabelText("copy snapshot range end");
    for (const value of ["", "1", "14", "148"]) {
      fireEvent.input(start, { target: { value } });
    }
    for (const value of ["", "9", "99", "999"]) {
      fireEvent.input(end, { target: { value } });
    }
    expect(start.value).toBe("148");
    fireEvent.blur(end);
    expect(end.value).toBe("277");
    for (const value of ["", "2", "27", "277"]) {
      fireEvent.input(end, { target: { value } });
    }
    expect(start.value).toBe("148");
    expect(screen.queryByText(/Delete: snapshots/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete All Selected Events in Range", hidden: true }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete", hidden: true }));
    expect(onDeleteSnapshotRange).toHaveBeenCalledWith(expect.objectContaining({
      startPosition: "148", endPosition: "277",
    }));
  });
  it("reveals palette-triggered snapshots, including replay after scrolling away, without dispatching audio again", async () => {
    localStorage.setItem("hexatone_sequencer_auto_scroll_enabled", "true");
    const props = {
      snapshots: [{ id: 10, length: 1, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }],
      bars: [], tempi: [], repeats: [], onPlaySnapshot: vi.fn(),
    };
    const view = render(<Sequencer {...props} />);
    const panel = view.container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(panel, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(panel, "scrollHeight", { configurable: true, value: 2000 });
    panel.getBoundingClientRect = () => ({ top: 0, bottom: 200, height: 200 });
    const row = screen.getByLabelText("snapshot 1 description").closest(".sequencer-item");
    row.getBoundingClientRect = () => ({ top: 500 - panel.scrollTop, bottom: 600 - panel.scrollTop });
    view.rerender(<Sequencer {...props} paletteSnapshotScrollRequest={{ snapshotId: 10 }} />);
    await waitFor(() => expect(panel.scrollTop).toBeGreaterThan(0));
    panel.scrollTop = 0;
    view.rerender(<Sequencer {...props} paletteSnapshotScrollRequest={{ snapshotId: 10 }} />);
    await waitFor(() => expect(panel.scrollTop).toBeGreaterThan(0));
    expect(props.onPlaySnapshot).not.toHaveBeenCalled();
    view.unmount();
  });

  it("reveals a stepped snapshot again once App's deferred commit has rendered", async () => {
    localStorage.setItem("hexatone_sequencer_auto_scroll_enabled", "true");
    const props = {
      snapshots: [
        { id: 10, length: 1, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] },
        { id: 11, length: 1, notes: [{ id: "b", midicents: 71, start: 0, end: 1 }] },
      ],
      bars: [],
      tempi: [],
      repeats: [],
      onStepSequence: vi.fn(() => 1),
      playhead: { barIndex: 0, stepIndex: 0, markerIndex: null, stopped: false },
      playingSnapshotId: 10,
    };
    const view = render(<Sequencer {...props} />);
    const panel = view.container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(panel, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(panel, "scrollHeight", { configurable: true, value: 2000 });
    panel.getBoundingClientRect = () => ({ top: 0, bottom: 200, height: 200 });
    const rowFor = (index) =>
      screen.getByLabelText(`snapshot ${index} description`).closest(".sequencer-item");
    rowFor(2).getBoundingClientRect = () => ({
      top: 500 - panel.scrollTop,
      bottom: 600 - panel.scrollTop,
    });
    fireEvent.click(screen.getByLabelText("next sequence step"));
    expect(props.onStepSequence).toHaveBeenCalledWith(1);
    await waitFor(() => expect(panel.scrollTop).toBeGreaterThan(0));
    // The layout moves before App's deferred commit lands.
    panel.scrollTop = 0;
    view.rerender(
      <Sequencer
        {...props}
        playhead={{ barIndex: 0, stepIndex: 1, markerIndex: null, stopped: false }}
        playingSnapshotId={11}
      />,
    );
    rowFor(2).getBoundingClientRect = () => ({
      top: 500 - panel.scrollTop,
      bottom: 600 - panel.scrollTop,
    });
    view.rerender(
      <Sequencer
        {...props}
        playhead={{ barIndex: 0, stepIndex: 1, markerIndex: null, stopped: false }}
        playingSnapshotId={11}
        selectedSnapshotId={11}
      />,
    );
    await waitFor(() => expect(panel.scrollTop).toBeGreaterThan(0));
    view.unmount();
  });

  it("shows HEJI names with cents when Always Include Cents is on", () => {
    localStorage.removeItem("hexatone_sequencer_always_include_cents");
    const onUpdateSnapshot = vi.fn();
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            pitchFrame: {
              id: "frame-1",
              referenceLabel: "A4",
              referenceFrequency: 441,
              referenceInterval: "27/16",
              hejiAnchorLabel: "*nE",
              hejiAnchorInterval: "81/64",
            },
            notes: [
              {
                id: "a",
                midicents: 69 + 12 * Math.log2(441 / 440),
                ratioText: "27/16",
                hejiName: "\uE261A4",
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        tempi={[]}
        repeats={[]}
        onUpdateSnapshot={onUpdateSnapshot}
      />,
    );
    const nameInput = () => screen.getByLabelText("snapshot 1 attack name");
    expect(nameInput().value).toBe("\uE261A4");
    fireEvent.click(screen.getByLabelText("Always Include Cents"));
    expect(localStorage.getItem("hexatone_sequencer_always_include_cents")).toBe("true");
    // A is a 4/3 above the E anchor: 2.0¢ below the tempered A.
    expect(nameInput().value).toBe("\uE261A4−2");
    fireEvent.focus(nameInput());
    expect(nameInput().value).toBe("\uE261A4");
    fireEvent.blur(nameInput());
    expect(nameInput().value).toBe("\uE261A4−2");
    expect(onUpdateSnapshot).not.toHaveBeenCalled();
    localStorage.removeItem("hexatone_sequencer_always_include_cents");
  });

  it("keeps notes open and highlights timed playback with editing controls closed", async () => {
    sessionStorage.removeItem("hexatone_sequencer_copy_insert_collapsed");
    render(<Sequencer
      snapshots={[{ id: 10, length: 2, notes: [{ id: "a", midicents: 69, start: 0, end: 2 }] }]}
      bars={[]} tempi={[]} repeats={[]}
      onPlayTimedCue={vi.fn()} onStopSnapshot={vi.fn()}
      getTimedTransportClockSeconds={() => 0}
    />);
    expect(screen.getByLabelText("snapshot 1 events")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("play timed transport"));
    await waitFor(() => {
      expect(screen.getByLabelText("snapshot 1 events")).not.toBeNull();
      expect(document.querySelector(".sequencer-event-row--timed-sounding")).not.toBeNull();
    });
    fireEvent.click(screen.getByLabelText("pause timed transport"));
  });
  it("keeps Edit & Play open and groups marker controls with Copy & Insert", () => {
    sessionStorage.removeItem("hexatone_sequencer_copy_insert_collapsed");
    render(<Sequencer snapshots={[]} bars={[]} tempi={[]} repeats={[]} />);
    const playback = screen.getByText("Edit & Play").closest("fieldset");
    const copy = screen.getByText("Copy & Insert").closest("fieldset");
    expect(playback.querySelector("legend button")).toBeNull();
    expect(playback.contains(screen.getByText("Names"))).toBe(true);
    expect(screen.queryByLabelText("new tempo position")).toBeNull();
    const selectedRange = () => screen.queryByLabelText("Reset Note Offsets");
    expect(selectedRange()).toBeNull();
    expect(screen.getByLabelText("copy snapshot range start")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show Copy & Insert settings" }));
    expect(selectedRange()).not.toBeNull();
    for (const kind of ["tempo", "bar", "repeat"]) {
      expect(copy.contains(screen.getByLabelText(`new ${kind} position`))).toBe(true);
    }
    fireEvent.click(screen.getByRole("button", { name: "Hide Copy & Insert settings" }));
    expect(selectedRange()).toBeNull();
  });
  it("asks before disabling Snap when a locked pitch field is clicked", () => {
    const original = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    onTestFinished(() => {
      if (original) HTMLDialogElement.prototype.showModal = original;
      else delete HTMLDialogElement.prototype.showModal;
    });
    const change = vi.fn();
    render(<Sequencer
      snapshots={[{ id: 1, length: 1, notes: [{ id: "a", midicents: 69, start: 0, end: 1 }] }]}
      bars={[]} tempi={[]} repeats={[]}
      snapSequenceToCurrentTuning={true}
      onSnapSequenceToCurrentTuningChange={change}
    />);
    const locked = screen.getAllByRole("button", { name: "Disable Snap to edit pitch" });
    expect(screen.getByLabelText("snapshot 1 attack midicents").disabled).toBe(true);
    fireEvent.click(locked[0]);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "No" }));
    expect(change).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(locked[0], { key: "Enter" });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Yes" }));
    expect(change).toHaveBeenCalledWith(false);
  });

  beforeEach(() => {
    sessionStorage.clear();
    sessionStorage.setItem("hexatone_sequencer_copy_insert_collapsed", "false");
    localStorage.clear();
  });

  it("does not reset bar playback state before dispatching a timed cue", () => {
    vi.useFakeTimers();
    localStorage.setItem("hexatone_debug_timed_transport", "true");
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const raf = vi.fn(() => 1);
    const cancelRaf = vi.fn();
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = cancelRaf;
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancelRaf;

    let nowSeconds = 0;
    const onPlayCue = vi.fn();
    const onSelectSequenceBar = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={onSelectSequenceBar}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={onPlayCue}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => nowSeconds}
      />,
    );

    fireEvent.click(screen.getByLabelText("play timed transport"));
    vi.runOnlyPendingTimers();

    expect(onPlayCue).toHaveBeenCalledWith(0);
    expect(onSelectSequenceBar).not.toHaveBeenCalled();

    nowSeconds = 2;
    vi.runOnlyPendingTimers();
    nowSeconds = 5;
    vi.runOnlyPendingTimers();
    expect(globalThis.__hexatoneTimedTransportDiagnostics.get().recent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "finished",
          status: "finished",
          detail: "Timed transport reached the terminal playback burst",
        }),
      ]),
    );

    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    vi.useRealTimers();
  });

  it("offers an Empty snapshot button alongside Capture", () => {
    const onAddEmptySnapshot = vi.fn();
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 1,
            length: 1,
            notes: [],
            description: "",
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        manualArpeggiation={{ mode: "per-snapshot" }}
        selectedSnapshotId={null}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onAddEmptySnapshot={onAddEmptySnapshot}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Append Empty Snapshot(s)" }));
    expect(onAddEmptySnapshot).toHaveBeenCalledWith(1);
    const count = screen.getByLabelText("Number of empty snapshots");
    expect(count.value).toBe("1");
    fireEvent.input(count, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Append Empty Snapshot(s)" }));
    expect(onAddEmptySnapshot).toHaveBeenLastCalledWith(3);

    fireEvent.click(screen.getByRole("button", { name: "chord snapshot 1" }));
    expect(onUpdateSnapshot).toHaveBeenCalledWith(1, {
      manualTrigger: {
        articulation: "arpeggiate",
        styleId: null,
        styleParameters: null,
      },
    });
  });

  it("shows inferred legato continuations and toggles a per-note forced reattack", () => {
    const onUpdateSnapshot = vi.fn();
    const onSequenceLegatoChange = vi.fn();
    const snapshots = [
      {
        id: 1,
        length: 1,
        description: "first",
        notes: [{ id: "first-a", sequenceSlot: 0, midicents: 60, start: 0, end: 1 }],
      },
      {
        id: 2,
        length: 1,
        description: "second",
        notes: [{ id: "second-a", sequenceSlot: 0, midicents: 60, start: 0, end: 1 }],
      },
    ];

    render(
      <Sequencer
        snapshots={snapshots}
        bars={[]}
        tempi={[]}
        repeats={[]}
        snapshotLabelMode="labels"
        sequenceLegato="per-note"
        selectedSnapshotId={2}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={onSequenceLegatoChange}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
      />,
    );

    fireEvent.change(screen.getByLabelText("Legato"), {
      target: { value: "all-common-tones" },
    });
    expect(onSequenceLegatoChange).toHaveBeenCalledWith("all-common-tones");

    fireEvent.click(screen.getByLabelText("snapshot 2 legato continuation"));
    expect(onUpdateSnapshot).toHaveBeenCalledWith(2, {
      notes: [{ ...snapshots[1].notes[0], forceReattack: true }],
    });
  });

  it("restores and remembers the event-table scroll position across remounts", () => {
    const scrollPositionRef = { current: 275 };
    const props = {
      snapshots: [{ id: 1, length: 1, notes: [], description: "" }],
      bars: [{ id: 1, position: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: null,
      selectedMarker: null,
      playingSnapshotId: null,
      playhead: { barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true },
      scrollPositionRef,
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
    };

    const first = render(<Sequencer {...props} />);
    const firstPanel = first.container.querySelector(".sequencer-scroll-panel");
    expect(firstPanel.scrollTop).toBe(275);

    firstPanel.scrollTop = 640;
    fireEvent.scroll(firstPanel);
    expect(scrollPositionRef.current).toBe(640);
    first.rerender(<div hidden><Sequencer {...props} workspaceVisible={false} /></div>);
    const hiddenPanel = first.container.querySelector(".sequencer-scroll-panel");
    hiddenPanel.scrollTop = 0;
    fireEvent.scroll(hiddenPanel);
    expect(scrollPositionRef.current).toBe(640);
    first.rerender(<div><Sequencer {...props} workspaceVisible={true} /></div>);
    expect(first.container.querySelector(".sequencer-scroll-panel").scrollTop).toBe(640);
    first.unmount();

    const second = render(<Sequencer {...props} />);
    expect(second.container.querySelector(".sequencer-scroll-panel").scrollTop).toBe(640);
  });

  it("resets note offsets in place from the Copy & Insert controls", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [
            {
              id: "a",
              midicents: 69,
              start: 0.25,
              end: 0.75,
              startFractionDenominator: 4,
              endFractionDenominator: 4,
            },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onMoveSnapshotRange={(selection, insertionPosition) => {
            const result = moveSnapshotRangeInWorkspace({
              ...selection, insertionPosition,
              snapshots,
              bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
              startPosition: selection?.startPosition,
              endPosition: selection?.endPosition,
              includeBars: selection?.includeBars === true,
            });
            setSnapshots(result.snapshots);
            return result;
          }}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    expect(screen.getAllByLabelText("snapshot 1 attack offset")[0].value).toBe("0.250");
    expect(screen.getAllByLabelText("snapshot 1 release offset")[0].value).toBe("0.750");

    fireEvent.click(screen.getByLabelText("Reset Note Offsets"));
    expect(screen.getAllByLabelText("snapshot 1 attack offset")[0].value).toBe("0.250");
    fireEvent.click(screen.getByRole("button", { name: "Apply Changes in Place" }));

    expect(screen.getAllByLabelText("snapshot 1 attack offset")[0].value).toBe("0.000");
    expect(screen.getAllByLabelText("snapshot 1 release offset")[0].value).toBe("1.000");
  });

  it("validates range transposition and keeps a linked copy's transposition current", () => {
    const insert = vi.fn();
    const move = vi.fn();
    const snapshots = [{ id: 1, notes: [{ midicents: 69 }], pitchFrame: {
      id: "frame-1", referenceFrequency: 440, referenceInterval: "1/1",
      hejiAnchorLabel: "*nA", hejiAnchorInterval: "1/1",
    } }];
    render(<Sequencer snapshots={snapshots} bars={[]} repeats={[]} tempi={[]}
      onInsertSnapshotCopyBlock={insert} onMoveSnapshotRange={move} />);
    const field = screen.getByLabelText("Transposition");
    const hint = field.parentElement.querySelector(".scala-input__cents");
    expect(hint.textContent).toBe("0¢");
    fireEvent.input(field, { target: { value: "28/27" } });
    expect(hint.textContent).toBe("63¢");
    const copy = screen.getByRole("button", { name: "Copy" });
    fireEvent.input(field, { target: { value: "-3/2" } });
    expect(copy.disabled).toBe(true);
    fireEvent.input(field, { target: { value: "3/2" } });
    fireEvent.click(copy);
    fireEvent.input(field, { target: { value: "-50,0" } });
    expect(field.value).toBe("-50.0");
    expect(hint.textContent).toBe("-50¢");
    fireEvent.click(screen.getByRole("button", { name: "Insert Copy" }));
    // Prepared again from the kept score: -50¢ from the original, not from 3/2.
    expect(insert.mock.calls[0][0].snapshots[0].notes[0].midicents).toBeCloseTo(68.5, 9);
    expect(snapshots[0].notes[0].midicents).toBe(69);
    expect(move).not.toHaveBeenCalled();
  });

  it("deletes only checked marker types and reverts without deleting snapshots", () => {
    const initial = { bars: [{ id: 1, position: 1, numerator: 3, denominator: 4 }],
      snapshots: [{ id: 1, length: 1, notes: [] }], repeats: [], tempi: [] };
    function Harness() {
      const [score, setScore] = useState(initial);
      return <>
        <output data-testid="counts">{score.snapshots.length}/{score.bars.length}</output>
        <Sequencer {...score} onRestoreSnapshotRangeChanges={setScore}
          onMoveSnapshotRange={(selection, insertionPosition) => {
            const result = moveSnapshotRangeInWorkspace({ ...score, ...selection, insertionPosition });
            setScore(result);
            return result;
          }} />
      </>;
    }
    render(<Harness />);
    const remove = screen.getByLabelText("Delete Bars/Repeats/Tempi");
    expect(remove.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Bars"));
    expect(remove.disabled).toBe(false);
    fireEvent.click(remove);
    // Unchecking the last include clears it; checking one again leaves it off.
    fireEvent.click(screen.getByLabelText("Bars"));
    fireEvent.click(screen.getByLabelText("Bars"));
    expect(remove.checked).toBe(false);
    fireEvent.click(remove);
    const apply = screen.getByRole("button", { name: "Apply Changes in Place" });
    expect(screen.getByTestId("counts").textContent).toBe("1/1");
    fireEvent.click(apply);
    expect(screen.getByTestId("counts").textContent).toBe("1/0");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("counts").textContent).toBe("1/1");
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(screen.getByTestId("counts").textContent).toBe("1/0");
  });

  it("undoes and redoes a complete range edit, then invalidates history on an unrelated edit", () => {
    const initial = { snapshots: [1, 2, 3].map(id => ({ id, notes: [] })), bars: [], tempi: [], repeats: [] };
    function Harness() {
      const [score, setScore] = useState(initial);
      const [mode, setMode] = useState("off");
      return <>
        <output data-testid="order">{score.snapshots.map(row => row.id).join(",")} {mode}</output>
        <button onClick={() => setScore({ ...score, tempi: [{ position: 1, bpm: 55 }] })}>Other edit</button>
        <Sequencer snapshots={score.snapshots} bars={score.bars} repeats={score.repeats} tempi={score.tempi}
          manualArpeggiation={{ mode }} onManualArpeggiationChange={value => setMode(value.mode)}
          onMoveSnapshotRange={(selection, insertionPosition) => {
            const result = moveSnapshotRangeInWorkspace({ ...score, ...selection, insertionPosition });
            setScore(result);
            return result;
          }}
          onDeleteSnapshotRange={selection => {
            const result = deleteSnapshotRangeFromWorkspace({ ...score, ...selection });
            setScore(result);
            return result;
          }}
          onRestoreSnapshotRangeChanges={setScore} />
      </>;
    }
    render(<Harness />);
    const button = name => screen.getByRole("button", { name, hidden: true });
    const order = () => screen.getByTestId("order").textContent;
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "3" } });
    fireEvent.click(screen.getByLabelText("Reverse Range"));
    fireEvent.change(screen.getByLabelText("Range arpeggiation"), { target: { value: "arpeggiate" } });
    fireEvent.click(button("Apply Changes in Place"));
    expect(order()).toBe("3,2,1 per-snapshot");
    fireEvent.click(button("Undo"));
    expect(order()).toBe("1,2,3 off");
    fireEvent.click(button("Redo"));
    expect(order()).toBe("3,2,1 per-snapshot");
    fireEvent.click(button("Delete All Selected Events in Range"));
    fireEvent.click(button("Yes, delete"));
    expect(order()).toBe(" per-snapshot");
    fireEvent.click(button("Undo"));
    expect(order()).toBe("3,2,1 per-snapshot");
    fireEvent.click(button("Other edit"));
    expect(button("Redo").disabled).toBe(true);
  });

  it("asks before deleting the range, and Cancel keeps it", () => {
    const remove = vi.fn(() => null);
    render(<Sequencer snapshots={[1, 2, 3].map(id => ({ id, notes: [] }))} bars={[]} tempi={[]} repeats={[]}
      onDeleteSnapshotRange={remove} />);
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "2" } });
    const trigger = () => screen.getByRole("button", { name: "Delete All Selected Events in Range" });
    fireEvent.click(trigger());
    expect(screen.getByText("Delete snapshots 1–2?")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.queryByText("Delete snapshots 1–2?")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    fireEvent.click(trigger());
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    expect(screen.queryByText("Delete snapshots 1–2?")).toBeNull();
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("withdraws the delete question when its range or markers change", () => {
    const remove = vi.fn(() => null);
    render(<Sequencer snapshots={[1, 2, 3].map(id => ({ id, notes: [] }))} bars={[]} tempi={[{ id: 1, position: 1, bpm: 60, beatLength: 1 }]} repeats={[]}
      onDeleteSnapshotRange={remove} />);
    const trigger = () => screen.getByRole("button", { name: /^Delete All Selected Events in Range/ });
    fireEvent.click(trigger());
    expect(screen.getByText("Delete snapshot 1?")).toBeTruthy();
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "3" } });
    expect(screen.queryByRole("button", { name: "Yes, delete" })).toBeNull();
    fireEvent.click(trigger());
    expect(screen.getByText("Delete snapshots 1–3?")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Tempi"));
    expect(screen.queryByRole("button", { name: "Yes, delete" })).toBeNull();
    fireEvent.click(trigger());
    expect(screen.getByText("Delete snapshots 1–3 with their tempi?")).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
  });

  it("deletes the selected range from the Copy & Insert controls", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
        },
        {
          id: 11,
          length: 1,
          description: "B",
          notes: [{ id: "b", midicents: 71, start: 0.5, end: 1 }],
        },
      ]);
      const [selectedSnapshotId, setSelectedSnapshotId] = useState(10);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={selectedSnapshotId}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={setSelectedSnapshotId}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onDeleteSnapshotRange={(selection) => {
            const result = deleteSnapshotRangeFromWorkspace({
              snapshots,
              bars: [{ id: 1, position: 1, numerator: 4, denominator: 4 }],
              tempi: [],
              repeats: [],
              startPosition: selection?.startPosition,
              endPosition: selection?.endPosition,
              includeBars: selection?.includeBars === true,
              includeTempi: selection?.includeTempi === true,
              includeRepeats: selection?.includeRepeats === true,
              selectedSnapshotId,
              selectedSnapshotMarker: null,
            });
            setSnapshots(result.snapshots);
            setSelectedSnapshotId(result.selectedSnapshotId);
            return result;
          }}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    expect(screen.getByDisplayValue("A")).not.toBeNull();
    expect(screen.getByDisplayValue("B")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Delete All Selected Events in Range" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));

    expect(screen.queryByDisplayValue("A")).toBeNull();
    expect(screen.getByDisplayValue("B")).not.toBeNull();
  });

  it("offers sequence structure and playback modifier controls", () => {
    const onManualArpeggiationChange = vi.fn();
    const onSequenceTimbreModWheelEnabledChange = vi.fn();
    render(
      <Sequencer
        snapshots={[]}
        bars={[{ id: 1, position: 1 }]}
        tempi={[
          {
            id: 1,
            position: 1,
            bpm: 60,
            beatNumerator: 1,
            beatDenominator: 4,
            beatLength: 1,
            mode: "immediate",
          },
        ]}
        snapshotLabelMode="labels"
        manualArpeggiation={{
          mode: "per-snapshot",
          initialSpreadMs: 825,
          spreadVariation: 0.33,
          timingVariation: 0.18,
          decayMode: "timed",
          decayMs: 4200,
          decayVariation: 0.22,
        }}
        selectedSnapshotId={null}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onAddEmptySnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSequenceTimbreModWheelEnabledChange={onSequenceTimbreModWheelEnabledChange}
        onManualArpeggiationChange={onManualArpeggiationChange}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => 0}
      />,
    );

    expect(screen.getByRole("button", { name: "Add Tempo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Initiate Tempo Change" })).toBeTruthy();
    expect(screen.getByLabelText("sequence playback speed")).toBeTruthy();
    expect(screen.getByLabelText("sequence playback pitch")).toBeTruthy();
    expect(screen.getByRole("slider", { name: "sequence playback speed slider" })).toBeTruthy();
    const pitchSlider = screen.getByRole("slider", { name: "sequence playback pitch slider" });
    fireEvent.pointerDown(pitchSlider);
    fireEvent.pointerUp(pitchSlider);
    expect(document.activeElement).toBe(pitchSlider);
    for (const key of ["ArrowRight", "Home", "End"])
      expect(fireEvent.keyDown(document.activeElement, { key })).toBe(false);
    fireEvent.keyDown(pitchSlider, { key: "Escape", shiftKey: true });
    expect(document.activeElement).toBe(pitchSlider);
    fireEvent.keyDown(pitchSlider, { key: "Escape" });
    expect(document.activeElement).not.toBe(pitchSlider);
    const timbreWheel = screen.getByRole("checkbox", { name: "Sequencer Timbre Control" });
    const timbreOption = timbreWheel.closest("label");
    const snapOption = screen
      .getByText("Snap Sequence to Current Hexatone Tuning")
      .closest("label");
    const playbackBlock = document.querySelector(".sequencer-playback-block");
    expect(timbreOption.className).toBe(snapOption.className);
    expect(playbackBlock.classList.contains("sequencer-playback-block")).toBe(true);
    expect(playbackBlock.querySelector('[aria-label="Sequence playback"]')).toBeTruthy();
    expect(playbackBlock.contains(timbreWheel)).toBe(false);
    fireEvent.click(timbreWheel);
    expect(onSequenceTimbreModWheelEnabledChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole("combobox", { name: "manual snapshot arpeggiation mode" }).value).toBe(
      "per-snapshot",
    );
    expect(screen.getByRole("slider", { name: "manual arpeggiation initial spread" }).value).toBe(
      "825",
    );
    expect(screen.getByRole("slider", { name: "manual arpeggiation spread variation" }).value).toBe(
      "33",
    );
    expect(screen.getByRole("slider", { name: "manual arpeggiation timing variation" }).value).toBe(
      "18",
    );
    expect(screen.getByRole("slider", { name: "manual arpeggiation decay" }).value).toBe("4200");
    expect(screen.getByRole("slider", { name: "manual arpeggiation decay variation" }).value).toBe(
      "22",
    );

    fireEvent.input(screen.getByRole("slider", { name: "manual arpeggiation initial spread" }), {
      currentTarget: { value: "1200" },
      target: { value: "1200" },
    });
    fireEvent.input(screen.getByRole("slider", { name: "manual arpeggiation timing variation" }), {
      currentTarget: { value: "25" },
      target: { value: "25" },
    });
    fireEvent.input(screen.getByRole("slider", { name: "manual arpeggiation spread variation" }), {
      currentTarget: { value: "40" },
      target: { value: "40" },
    });
    fireEvent.input(screen.getByRole("slider", { name: "manual arpeggiation decay" }), {
      currentTarget: { value: "7500" },
      target: { value: "7500" },
    });
    fireEvent.input(screen.getByRole("slider", { name: "manual arpeggiation decay" }), {
      currentTarget: { value: "0" },
      target: { value: "0" },
    });
    fireEvent.input(screen.getByRole("slider", { name: "manual arpeggiation decay" }), {
      currentTarget: { value: "10100" },
      target: { value: "10100" },
    });
    fireEvent.input(screen.getByRole("slider", { name: "manual arpeggiation decay variation" }), {
      currentTarget: { value: "35" },
      target: { value: "35" },
    });
    expect(onManualArpeggiationChange).toHaveBeenNthCalledWith(1, { initialSpreadMs: 1200 });
    expect(onManualArpeggiationChange).toHaveBeenNthCalledWith(2, { timingVariation: 0.25 });
    expect(onManualArpeggiationChange).toHaveBeenNthCalledWith(3, { spreadVariation: 0.4 });
    expect(onManualArpeggiationChange).toHaveBeenNthCalledWith(4, {
      decayMode: "timed",
      decayMs: 7500,
    });
    expect(onManualArpeggiationChange).toHaveBeenNthCalledWith(5, {
      decayMode: "immediate",
    });
    expect(onManualArpeggiationChange).toHaveBeenNthCalledWith(6, {
      decayMode: "sustain",
    });
    expect(onManualArpeggiationChange).toHaveBeenNthCalledWith(7, { decayVariation: 0.35 });
  });

  it("suggests the tempo at a chosen position and retains user-entered tempo values after adding", () => {
    const onAddTempo = vi.fn();
    render(
      <Sequencer
        snapshots={[]}
        bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
          {
            id: 2,
            position: 3,
            bpm: 120.5,
            beatNumerator: 3,
            beatDenominator: 16,
            beatLength: 0.75,
          },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={null}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onAddEmptySnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={onAddTempo}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => 0}
      />,
    );

    const positionInput = screen.getByLabelText("new tempo position");
    const bpmInput = screen.getByLabelText("new tempo bpm");
    const beatNumeratorInput = screen.getByLabelText("new tempo beat numerator");
    const beatDenominatorInput = screen.getByLabelText("new tempo beat denominator");

    fireEvent.input(positionInput, { target: { value: "3" } });
    expect(bpmInput.type).toBe("number");
    expect(bpmInput.step).toBe("1");
    expect(bpmInput.value).toBe("121");
    expect(beatNumeratorInput.value).toBe("3");
    expect(beatDenominatorInput.value).toBe("16");
    expect(bpmInput.classList.contains("sequencer-bars-add__position--hint")).toBe(true);
    expect(beatNumeratorInput.classList.contains("sequencer-bars-add__position--hint")).toBe(true);
    expect(beatDenominatorInput.classList.contains("sequencer-bars-add__position--hint")).toBe(
      true,
    );

    fireEvent.input(bpmInput, { target: { value: "" } });
    fireEvent.input(beatNumeratorInput, { target: { value: "" } });
    expect(bpmInput.value).toBe("121");
    expect(beatNumeratorInput.value).toBe("3");
    expect(beatDenominatorInput.value).toBe("16");

    fireEvent.input(positionInput, { target: { value: "" } });
    expect(positionInput.value).toBe("1.000000");
    expect(bpmInput.value).toBe("60");
    expect(beatNumeratorInput.value).toBe("1");
    expect(beatDenominatorInput.value).toBe("4");

    fireEvent.input(bpmInput, { target: { value: "88" } });
    fireEvent.input(beatNumeratorInput, { target: { value: "3" } });
    fireEvent.input(beatDenominatorInput, { target: { value: "8" } });
    fireEvent.input(positionInput, { target: { value: "2" } });
    expect(bpmInput.value).toBe("88");
    expect(beatNumeratorInput.value).toBe("3");
    expect(beatDenominatorInput.value).toBe("8");
    expect(bpmInput.classList.contains("sequencer-bars-add__position--hint")).toBe(false);
    expect(beatNumeratorInput.classList.contains("sequencer-bars-add__position--hint")).toBe(false);
    expect(beatDenominatorInput.classList.contains("sequencer-bars-add__position--hint")).toBe(
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Tempo" }));

    expect(onAddTempo).toHaveBeenCalledWith(2, 88, "immediate", 3, 8);
    expect(positionInput.value).toBe("2");
    expect(bpmInput.value).toBe("88");

    fireEvent.click(screen.getByRole("button", { name: "Initiate Tempo Change" }));
    expect(onAddTempo).toHaveBeenLastCalledWith(2, 88, "gradual", 3, 8);
    expect(positionInput.value).toBe("2");
    expect(bpmInput.value).toBe("88");
  });

  it("loads new bars and cues floor(position) for new tempo and repeat markers", async () => {
    const onSelectSequenceBar = vi.fn();
    const onCueSequenceSnapshot = vi.fn();
    const onAddTempo = vi.fn();
    const onAddRepeat = vi.fn();

    function StructuralInsertionHarness() {
      const [bars, setBars] = useState([{ id: 1, position: 1, numerator: 4, denominator: 4 }]);
      const [snapshots, setSnapshots] = useState([
        { id: 1, length: 1, description: "A", notes: [] },
        { id: 2, length: 1, description: "B", notes: [] },
        { id: 3, length: 1, description: "C", notes: [] },
      ]);
      const [selectedSnapshotId, setSelectedSnapshotId] = useState(1);
      return (
        <Sequencer
          snapshots={snapshots}
          bars={bars}
          tempi={[{ id: 1, position: 1, bpm: 60, beatLength: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={selectedSnapshotId}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onAddEmptySnapshot={() => {
            const snapshot = { id: 4, length: 1, description: "D", notes: [] };
            setSnapshots((current) => [...current, snapshot]);
            setSelectedSnapshotId(snapshot.id);
          }}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={onSelectSequenceBar}
          onCueSequenceSnapshot={onCueSequenceSnapshot}
          onCueSequenceCue={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onJumpSequenceSnapshot={vi.fn()}
          onJumpSequenceCue={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={(position, numerator, denominator) =>
            setBars((current) => [...current, { id: 2, position, numerator, denominator }])
          }
          onAddTempo={onAddTempo}
          onAddRepeat={onAddRepeat}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onDeleteRepeat={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onUpdateRepeat={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
          getTimedTransportClockSeconds={() => 0}
        />
      );
    }

    render(<StructuralInsertionHarness />);

    fireEvent.click(screen.getByRole("button", { name: "Add Bar" }));
    await waitFor(() => expect(onSelectSequenceBar).toHaveBeenCalledWith(1));

    fireEvent.input(screen.getByLabelText("new tempo position"), {
      target: { value: "2.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Tempo" }));
    expect(onAddTempo).toHaveBeenCalledWith(2.5, 60, "immediate", 1, 4);
    expect(onCueSequenceSnapshot).toHaveBeenLastCalledWith(1);

    onCueSequenceSnapshot.mockClear();
    fireEvent.input(screen.getByLabelText("new tempo position"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Tempo" }));
    expect(onCueSequenceSnapshot).toHaveBeenCalledWith(1);

    fireEvent.input(screen.getByLabelText("new repeat position"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Start Marker" }));
    expect(onAddRepeat).toHaveBeenCalledWith(3, "start");
    const until = screen.getByLabelText("Repeat end");
    expect(until.value).toBe("3.000000");
    expect(screen.getByLabelText("new repeat count").value).toBe("2");
    fireEvent.input(until, { target: { value: "2.5" } });
    fireEvent.blur(until);
    expect(until.value).toBe("3.000000");
    fireEvent.input(until, { target: { value: "3,5" } });
    fireEvent.input(screen.getByLabelText("new repeat count"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "End Marker" }));
    expect(onAddRepeat).toHaveBeenLastCalledWith(3.5, "end", 4);
    expect(onCueSequenceSnapshot).toHaveBeenLastCalledWith(2);

    onCueSequenceSnapshot.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Append Empty Snapshot(s)" }));
    await waitFor(() => expect(onCueSequenceSnapshot).toHaveBeenCalledWith(3));
  });

  it("disables absent marker types without losing preferences or expanding a barless copy", () => {
    const snapshots = [1, 2, 3].map(id => ({ id, notes: [] }));
    const insert = vi.fn();
    const props = { snapshots, onInsertSnapshotCopyBlock: insert };
    const markers = {
      bars: [{ id: 1, position: 1 }],
      repeats: [{ id: 1, position: 1, kind: "start" }],
      tempi: [{ id: 1, position: 1, bpm: 60 }],
    };
    const view = render(<Sequencer {...props} {...markers} />);
    const labels = ["Bars", "Repeats", "Tempi"];
    for (const label of labels) fireEvent.click(screen.getByLabelText(label));
    view.rerender(<Sequencer {...props} bars={[]} repeats={[]} tempi={[]} />);
    for (const label of labels) {
      expect(screen.getByLabelText(label).disabled).toBe(true);
      expect(screen.getByLabelText(label).checked).toBe(false);
    }
    expect(screen.getByLabelText("Add Bars Before Snapshots").disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.click(screen.getByRole("button", { name: "Insert Copy" }));
    expect(insert.mock.calls[0][0]).toMatchObject({
      length: 1, includeBars: false, includeRepeats: false, includeTempi: false,
    });
    view.rerender(<Sequencer {...props} {...markers} />);
    for (const label of labels) expect(screen.getByLabelText(label).checked).toBe(true);
  });

  it("updates a linked copy from the controls, and keeps it once the selection changes", () => {
    const props = {
      snapshots: [1, 2, 3].map(id => ({ id, length: 1, notes: [] })),
      bars: [{ id: 1, position: 1, numerator: 3, denominator: 8 }, { id: 2, position: 3 }],
      tempi: [{ id: 1, position: 1, bpm: 80 }], repeats: [],
    };
    render(<Sequencer {...props} />);
    const copy = () => fireEvent.click(screen.getByRole("button", { name: "Copy", hidden: true }));
    const copied = text => expect(screen.getByText(`Copy: ${text}`)).toBeTruthy();
    const copyDisabled = () => screen.getByRole("button", { name: "Copy", hidden: true }).disabled;
    expect(copyDisabled()).toBe(false);
    copy();
    copied("same as selection");
    expect(copyDisabled()).toBe(true);
    // Linked: each change prepares the copy again from the score kept at Copy.
    fireEvent.click(screen.getByLabelText("Bars"));
    fireEvent.click(screen.getByLabelText("Tempi"));
    copied("same as selection");
    expect(copyDisabled()).toBe(true); // the copy followed: nothing to copy

    // Typing in a range field and returning to the same snapshots keeps the link.
    const end = screen.getByLabelText("copy snapshot range end");
    act(() => end.focus());
    fireEvent.input(end, { target: { value: "3" } });
    expect(copyDisabled()).toBe(false); // a different range is being typed
    copied("1–2 · 2 snapshots · 1 bar · 1 tempo"); // what Insert Copy would insert
    fireEvent.input(end, { target: { value: "1" } });
    expect(copyDisabled()).toBe(true);
    act(() => end.blur());
    fireEvent.click(screen.getByLabelText("Tempi"));
    copied("same as selection");

    // A completed change to other snapshots unlinks: the copy keeps its settings.
    act(() => end.focus());
    fireEvent.input(end, { target: { value: "3" } });
    act(() => end.blur());
    copied("1–2 · 2 snapshots · 1 bar");
    fireEvent.click(screen.getByLabelText("Bars"));
    fireEvent.click(screen.getByLabelText("Tempi"));
    copied("1–2 · 2 snapshots · 1 bar");
    expect(copyDisabled()).toBe(false);
    copy();
    copied("same as selection");
  });

  it("reports the selection and names the narrower Delete range when bars expand it", () => {
    render(<Sequencer snapshots={[1, 2, 3, 4].map(id => ({ id, length: 1, notes: [] }))}
      bars={[{ id: 1, position: 1 }, { id: 2, position: 3 }]} tempi={[]} repeats={[]} />);
    const field = label => screen.getByLabelText(label);
    fireEvent.input(field("copy snapshot range start"), { target: { value: "2" } });
    fireEvent.input(field("copy snapshot range end"), { target: { value: "3" } });
    expect(screen.getByText("Snapshots 2–3 · 2 snapshots")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete All Selected Events in Range", hidden: true })).toBeTruthy();
    fireEvent.click(field("Bars"));
    expect(screen.getByText("Snapshots 2–3 expanded to 1–4 · 4 snapshots · 2 bars")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete All Selected Events in Range (2–3)", hidden: true }))
      .toBeTruthy();
  });

  it("unlinks the copy when it is inserted, so later control changes leave it alone", () => {
    const insert = vi.fn(() => null);
    render(<Sequencer snapshots={[1, 2, 3].map(id => ({ id, length: 1, notes: [] }))}
      bars={[]} tempi={[]} repeats={[]} onInsertSnapshotCopyBlock={insert} />);
    const button = name => screen.getByRole("button", { name, hidden: true });
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "3" } });
    fireEvent.click(button("Copy"));
    fireEvent.click(screen.getByLabelText("Reverse Range"));
    expect(screen.getByText("Copy: same as selection")).toBeTruthy();
    fireEvent.click(button("Insert Copy"));
    expect(button("Copy").disabled).toBe(false); // unlinked: the selection can be copied again
    // Insert resets the controls (Reverse Range is unticked); the copy keeps its settings.
    expect(screen.getByLabelText("Reverse Range").checked).toBe(false);
    expect(screen.getByText("Copy: 3–1 · 3 snapshots · reversed")).toBeTruthy();
    fireEvent.click(button("Insert Copy"));
    expect(insert.mock.calls[1][0].snapshots.map(row => row.id)).toEqual([3, 2, 1]);
  });

  it("keeps the tuning from Copy for Snap to Current Tuning while the copy follows other controls", () => {
    const context = scale => () => ({
      runtime: { scale, equivInterval: 1200, referenceDegree: 0, fundamental: 440 },
      pitchFrame: { id: "current", referenceFrequency: 440, referenceDegree: 0 },
      snapshotLabelMode: "proportion",
    });
    const wholeTones = vi.fn(context([0, 200]));
    const minorThirds = vi.fn(context([0, 300]));
    const insert = vi.fn(() => null);
    const props = { snapshots: [{ id: 1, length: 1, notes: [{ id: 1, midicents: 70.4 }] }],
      bars: [], tempi: [], repeats: [], onInsertSnapshotCopyBlock: insert };
    const view = render(<Sequencer {...props} snapRange={wholeTones} />);
    fireEvent.click(screen.getByLabelText("Snap to Current Tuning"));
    fireEvent.click(screen.getByRole("button", { name: "Copy", hidden: true }));
    expect(wholeTones).toHaveBeenCalledTimes(1);
    view.rerender(<Sequencer {...props} snapRange={minorThirds} />); // the tuning changes
    fireEvent.click(screen.getByLabelText("Reset Note Offsets")); // the copy follows this
    expect(minorThirds).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Insert Copy", hidden: true }));
    expect(insert.mock.calls[0][0].snapshots[0].notes[0].midicents).toBe(71);
  });

  it("keeps the copy in order when a completed range change reverses the selection", () => {
    const insert = vi.fn(() => null);
    render(<Sequencer snapshots={[1, 2, 3, 4].map(id => ({ id, length: 1, notes: [] }))}
      bars={[]} tempi={[]} repeats={[]} onInsertSnapshotCopyBlock={insert} />);
    const start = screen.getByLabelText("copy snapshot range start");
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy", hidden: true }));
    act(() => start.focus());
    fireEvent.input(start, { target: { value: "4" } }); // 4–2 reads as reversed
    act(() => start.blur());
    expect(screen.getByLabelText("Reverse Range").checked).toBe(true);
    expect(screen.getByText("Copy: 1–2 · 2 snapshots")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Insert Copy", hidden: true }));
    expect(insert.mock.calls[0][0].snapshots.map(row => row.id)).toEqual([1, 2]);
  });

  it("does not call a copy up to date when the latest settings could not be applied", () => {
    // A Snap to Current Tuning without a usable tuning cannot prepare the copy.
    render(<Sequencer snapshots={[{ id: 1, length: 1, notes: [{ id: 1, midicents: 60 }] }]}
      bars={[]} tempi={[]} repeats={[]} snapRange={() => ({ runtime: { scale: [] }, pitchFrame: null })} />);
    const copyButton = () => screen.getByRole("button", { name: "Copy", hidden: true });
    fireEvent.click(copyButton());
    fireEvent.click(screen.getByLabelText("Snap to Current Tuning"));
    expect(screen.getByText(/The copy keeps its previous settings/)).toBeTruthy();
    expect(screen.queryByText("Copy: same as selection")).toBeNull();
    expect(screen.getByText("Copy: 1 · 1 snapshot")).toBeTruthy();
    expect(copyButton().disabled).toBe(false);
  });

  it("applies a typed transposition to the linked copy on Enter or when the field is left", () => {
    render(<Sequencer snapshots={[{ id: 1, length: 1, notes: [{ id: 1, midicents: 60 }] }]}
      bars={[]} tempi={[]} repeats={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy", hidden: true }));
    const field = screen.getByLabelText("Transposition");
    act(() => field.focus());
    fireEvent.input(field, { target: { value: "3/2" } });
    expect(screen.getByText("Copy: 1 · 1 snapshot")).toBeTruthy(); // not prepared while typing
    act(() => { fireEvent.keyDown(field, { key: "Enter" }); });
    expect(document.activeElement).not.toBe(field);
    expect(screen.getByText("Copy: same as selection")).toBeTruthy();
    act(() => field.focus());
    fireEvent.input(field, { target: { value: "5/4" } });
    expect(screen.queryByText("Copy: same as selection")).toBeNull();
    act(() => field.blur());
    expect(screen.getByText("Copy: same as selection")).toBeTruthy();
  });

  it("captures the current tuning when Snap to Current Tuning is turned on again", () => {
    const context = scale => () => ({
      runtime: { scale, equivInterval: 1200, referenceDegree: 0, fundamental: 440 },
      pitchFrame: { id: "current", referenceFrequency: 440, referenceDegree: 0 },
      snapshotLabelMode: "proportion",
    });
    const insert = vi.fn(() => null);
    const props = { snapshots: [{ id: 1, length: 1, notes: [{ id: 1, midicents: 70.4 }] }],
      bars: [], tempi: [], repeats: [], onInsertSnapshotCopyBlock: insert };
    const view = render(<Sequencer {...props} snapRange={context([0, 200])} />);
    const snap = () => fireEvent.click(screen.getByLabelText("Snap to Current Tuning"));
    snap();
    fireEvent.click(screen.getByRole("button", { name: "Copy", hidden: true }));
    snap(); // off
    view.rerender(<Sequencer {...props} snapRange={context([0, 300])} />); // the tuning changes
    snap(); // on again: the tuning now
    fireEvent.click(screen.getByRole("button", { name: "Insert Copy", hidden: true }));
    expect(insert.mock.calls[0][0].snapshots[0].notes[0].midicents).toBe(69);
  });

  it("unreverses a descending range typed but not yet committed", () => {
    render(<Sequencer snapshots={[1, 2, 3].map(id => ({ id, length: 1, notes: [] }))}
      bars={[]} tempi={[]} repeats={[]} />);
    const start = screen.getByLabelText("copy snapshot range start");
    const end = screen.getByLabelText("copy snapshot range end");
    const reverse = screen.getByLabelText("Reverse Range");
    fireEvent.input(start, { target: { value: "3" } });
    fireEvent.input(end, { target: { value: "1" } });
    expect(reverse.checked).toBe(true);
    expect(screen.getByText("Changes: reversed")).toBeTruthy();
    fireEvent.click(reverse);
    expect([start.value, end.value, reverse.checked]).toEqual(["1", "3", false]);
    expect(screen.getByText("Snapshots 1–3 · 3 snapshots")).toBeTruthy();
    expect(screen.queryByText(/^Changes:/)).toBeNull();
  });

  it("keeps the copy linked when Start is typed above End, and reverses it", () => {
    const insert = vi.fn(() => null);
    render(<Sequencer snapshots={[1, 2, 3].map(id => ({ id, length: 1, notes: [] }))}
      bars={[]} tempi={[]} repeats={[]} onInsertSnapshotCopyBlock={insert} />);
    const start = screen.getByLabelText("copy snapshot range start");
    const end = screen.getByLabelText("copy snapshot range end");
    fireEvent.input(end, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy", hidden: true }));
    act(() => start.focus());
    fireEvent.input(start, { target: { value: "3" } });
    act(() => end.focus());
    fireEvent.input(end, { target: { value: "1" } });
    act(() => end.blur());
    expect(screen.getByLabelText("Reverse Range").checked).toBe(true);
    expect(screen.getByText("Copy: same as selection")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy", hidden: true }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Insert Copy", hidden: true }));
    expect(insert.mock.calls[0][0].snapshots.map(row => row.id)).toEqual([3, 2, 1]);
  });

  describe("copy unlinking", () => {
    const initial = () => ({ snapshots: [1, 2, 3, 4].map(id => ({ id, length: 1,
      notes: [{ id: `n${id}`, midicents: 60 }] })),
      bars: [], tempi: [], repeats: [] });
    function Harness({ insert }) {
      const [score, setScore] = useState(initial);
      const [revision, setRevision] = useState(0);
      const apply = result => { if (result && !result.error) setScore(result); return result; };
      return <>
        <button type="button" onClick={() => setScore(current => ({ ...current,
          snapshots: current.snapshots.map((row, i) => (i === 0 ? { ...row, length: 2 } : row)),
        }))}>Edit first</button>
        <button type="button" onClick={() => { setScore(initial()); setRevision(n => n + 1); }}>Load</button>
        <Sequencer {...score} sequenceLoadRevision={revision}
          onInsertSnapshotCopyBlock={insert}
          onRestoreSnapshotRangeChanges={setScore}
          onMoveSnapshotRange={(selection, insertionPosition) =>
            apply(moveSnapshotRangeInWorkspace({ ...score, ...selection, insertionPosition }))}
          onDeleteSnapshotRange={selection =>
            apply(deleteSnapshotRangeFromWorkspace({ ...score, ...selection }))} />
      </>;
    }
    const button = name => screen.getByRole("button", { name, hidden: true });
    const operations = {
      "Move Selection": () => {
        fireEvent.input(screen.getByLabelText("copy snapshot insert global position"), { target: { value: "4" } });
        fireEvent.click(button("Move Selection"));
      },
      "Apply Changes in Place": () => {
        fireEvent.click(screen.getByLabelText("Reset Note Offsets"));
        fireEvent.click(button("Apply Changes in Place"));
      },
      "Delete": () => {
        fireEvent.click(button("Delete All Selected Events in Range"));
        fireEvent.click(button("Yes, delete"));
      },
      "Undo": () => {
        operations["Move Selection"]();
        fireEvent.click(button("Undo"));
      },
      "an edit to a copied snapshot": () => fireEvent.click(button("Edit first")),
      "loading another sequence": () => fireEvent.click(button("Load")),
    };

    it("without any of them, a linked copy takes the same transposition", () => {
      const insert = vi.fn(() => null);
      render(<Harness insert={insert} />);
      fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "2" } });
      fireEvent.click(button("Copy"));
      fireEvent.input(screen.getByLabelText("Transposition"), { target: { value: "100.0" } });
      expect(button("Copy").disabled).toBe(true);
      fireEvent.click(button("Insert Copy"));
      expect(insert.mock.calls[0][0].snapshots.map(row => row.notes[0].midicents)).toEqual([61, 61]);
    });

    it.each(Object.keys(operations))("after %s, control changes leave the copy alone", (operation) => {
      const insert = vi.fn(() => null);
      render(<Harness insert={insert} />);
      fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "2" } });
      fireEvent.click(button("Copy"));
      expect(button("Copy").disabled).toBe(true);
      operations[operation]();
      expect(button("Copy").disabled).toBe(false);
      // A linked copy would take this transposition.
      const transposition = screen.getByLabelText("Transposition");
      expect(transposition.disabled).toBe(false);
      fireEvent.input(transposition, { target: { value: "100.0" } });
      fireEvent.click(button("Insert Copy"));
      const copied = insert.mock.calls.at(-1)[0].snapshots;
      expect(copied.map(row => row.id)).toEqual([1, 2]);
      expect(copied.map(row => row.notes[0].midicents)).toEqual([60, 60]);
    });
  });

  it("moves the live selection without copying and preserves a separate clipboard", () => {
    const snapshots = [1, 2, 3, 4].map(id => ({ id, notes: [] }));
    const move = vi.fn((selection, insertionPosition) =>
      moveSnapshotRangeInWorkspace({ snapshots, ...selection, insertionPosition }));
    const insert = vi.fn();
    render(<Sequencer snapshots={snapshots} bars={[]} tempi={[]} repeats={[]}
      onMoveSnapshotRange={move} onInsertSnapshotCopyBlock={insert} />);
    const button = name => screen.getByRole("button", { name, hidden: true });
    const destination = screen.getByLabelText("copy snapshot insert global position");
    expect(button("Insert Copy").disabled).toBe(true);
    fireEvent.input(destination, { target: { value: "5" } });
    fireEvent.click(button("Move Selection"));
    expect(move.mock.results[0].value.snapshots.map(row => row.id)).toEqual([2, 3, 4, 1]);
    fireEvent.click(button("Copy"));
    fireEvent.input(screen.getByLabelText("copy snapshot range start"), { target: { value: "3" } });
    fireEvent.input(destination, { target: { value: "1" } });
    fireEvent.click(button("Move Selection"));
    expect(move.mock.calls[1][0]).toMatchObject({ startPosition: 3, endPosition: 4 });
    fireEvent.click(button("Insert Copy"));
    expect(insert.mock.calls[0][0].snapshots.map(row => row.id)).toEqual([4]);
  });

  it("suggests the range's first meter for added bars, separately from Choose Bar", () => {
    const props = { snapshots: [1, 2, 3, 4, 5, 6].map(id => ({ id, notes: [] })), tempi: [], repeats: [],
      bars: [{ id: 1, position: 1, numerator: 3, denominator: 4 }, { id: 2, position: 3, numerator: 5, denominator: 8 },
        { id: 3, position: 5, numerator: 7, denominator: 8 }] };
    const { rerender } = render(<Sequencer {...props} />);
    const meter = () => ["numerator", "denominator"].map(part => screen.getByLabelText(`range bar ${part}`).value);
    fireEvent.input(screen.getByLabelText("copy snapshot range start"), { target: { value: "4" } });
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "6" } });
    expect(meter()).toEqual(["5", "8"]);
    fireEvent.input(screen.getByLabelText("copy snapshot range start"), { target: { value: "2" } });
    expect(meter()).toEqual(["3", "4"]);
    fireEvent.input(screen.getByLabelText("range bar numerator"), { target: { value: "6" } });
    expect(meter()).toEqual(["6", "4"]);
    const chooseBar = screen.queryByLabelText("new bar numerator");
    if (chooseBar) expect(chooseBar.value).toBe("7");
    // An entered meter belongs to its sequence: another one starts from its own suggestion.
    rerender(<Sequencer {...props} bars={[{ id: 4, position: 1, numerator: 5, denominator: 8 }]}
      sequenceLoadRevision={1} />);
    expect(meter()).toEqual(["5", "8"]);
  });

  it("keeps pending transforms through invalid and single ranges, clearing only transforms on load", () => {
    const props = { snapshots: [1, 2, 3].map(id => ({ id, notes: [] })), bars: [], tempi: [],
      repeats: [{ id: 1, position: 1, kind: "start" }, { id: 2, position: 3, kind: "end", repeatCount: 2 }] };
    const { rerender } = render(<Sequencer {...props} />);
    const end = screen.getByLabelText("copy snapshot range end");
    const edit = value => fireEvent.input(end, { target: { value } });
    edit("3");
    const boxes = ["Reverse Range", "Reset Note Offsets", "Add Bars Before Snapshots",
      "Repeats", "Delete Bars/Repeats/Tempi"].map(name => screen.getByLabelText(name));
    for (const box of boxes) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    edit("");
    for (const box of boxes) {
      expect(box.disabled).toBe(true);
      expect(box.checked).toBe(true);
    }
    for (const name of ["Copy", "Apply Changes in Place", "Move Selection", "Delete All Selected Events in Range"]) {
      expect(screen.getByRole("button", { name }).disabled).toBe(true);
    }
    expect(screen.getByLabelText("Transposition").disabled).toBe(true);
    expect(screen.getByLabelText("range bar numerator").disabled).toBe(true);
    edit("1");
    expect(boxes.map(box => box.disabled)).toEqual([true, false, false, false, false]);
    edit("2");
    expect(boxes.every(box => box.checked && !box.disabled)).toBe(true);
    rerender(<Sequencer {...props} sequenceLoadRevision={1} />);
    expect(boxes.map(box => box.checked)).toEqual([false, false, false, true, false]);
  });

  it("shows descending copy order and distinguishes the opposite selection", () => {
    const insert = vi.fn();
    render(<Sequencer snapshots={[1, 2, 3].map(id => ({ id, length: 1, notes: [] }))}
      bars={[]} tempi={[]} repeats={[
        { id: 1, position: 1, kind: "start" }, { id: 2, position: 3, kind: "end", repeatCount: 3 },
      ]} onInsertSnapshotCopyBlock={insert} />);
    const start = screen.getByLabelText("copy snapshot range start");
    const end = screen.getByLabelText("copy snapshot range end");
    const reverse = screen.getByLabelText("Reverse Range");
    expect(reverse.disabled).toBe(true);
    fireEvent.input(end, { target: { value: "3" } });
    fireEvent.click(reverse);
    expect([start.value, end.value, reverse.checked]).toEqual(["1", "3", true]);
    fireEvent.click(reverse);
    expect([start.value, end.value, reverse.checked]).toEqual(["1", "3", false]);
    fireEvent.input(start, { target: { value: "3" } });
    fireEvent.input(end, { target: { value: "1" } });
    fireEvent.blur(end);
    expect([start.value, end.value, reverse.checked]).toEqual(["1", "3", true]);
    const button = name => screen.getByRole("button", { name, hidden: true });
    fireEvent.click(screen.getByLabelText("Repeats"));
    fireEvent.click(button("Copy"));
    expect(screen.getByText("Copy: same as selection")).toBeTruthy();
    // Selecting other snapshots unlinks the copy, so it keeps its repeats.
    fireEvent.input(start, { target: { value: "2" } });
    fireEvent.blur(start);
    expect(screen.getByText("Copy: 3–1 · 3 snapshots · reversed · 1 repeat")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Repeats"));
    expect(button("Move Selection").disabled).toBe(false);
    fireEvent.click(button("Insert Copy"));
    expect(insert.mock.calls[0][0].repeats).toMatchObject([
      { position: 2, kind: "start" }, { position: 4, kind: "end" },
    ]);
    expect(insert.mock.calls[0][0].snapshots.map(row => row.id)).toEqual([3, 2, 1]);
  });

  it("applies articulation to a snapshot range and inserts or moves its copied range", () => {
    const onInsertSnapshotCopyBlock = vi.fn(() => null);
    const onMoveSnapshotRange = vi.fn(() => ({
      changed: true,
      insertionPosition: 2,
      focus: { kind: "snapshot", snapshotId: 1, snapshotIndex: 1, snapshotCount: 3 },
    }));

    const onManualArpeggiationChange = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 1,
            length: 1,
            notes: [{ id: "n1", midicents: 69, start: 0.25, end: 0.75 }],
            description: "A",
          },
          {
            id: 2,
            length: 1,
            notes: [{ id: "n2", midicents: 71, start: 0.5, end: 0.9 }],
            description: "B",
          },
          { id: 3, length: 1, notes: [], description: "C" },
        ]}
        bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={2}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onAddEmptySnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceSaved={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSequencePlaybackSpeedChange={vi.fn()}
        onSequencePlaybackPitchOffsetChange={vi.fn()}
        onSnapSequenceToCurrentTuningChange={vi.fn()}
        onSequenceAutoCreateBarsChange={vi.fn()}
        onManualArpeggiationChange={onManualArpeggiationChange}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onCueSequenceSnapshot={vi.fn()}
        onCueSequenceCue={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onJumpSequenceSnapshot={vi.fn()}
        onJumpSequenceCue={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onPlayTimedCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onJumpSequenceEnd={vi.fn()}
        getTimedTransportClockSeconds={() => 0}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onAddRepeat={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onDeleteRepeat={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onUpdateRepeat={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onDeleteAllSnapshots={vi.fn()}
        onClearSequence={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onDuplicateSnapshot={vi.fn()}
        onInsertSnapshotCopyBlock={onInsertSnapshotCopyBlock}
        onMoveSnapshotRange={onMoveSnapshotRange}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    fireEvent.input(screen.getByLabelText("copy snapshot range start"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getByLabelText("copy snapshot insert global position"), {
      currentTarget: { value: "4" },
      target: { value: "4" },
    });

    const articulation = screen.getByLabelText("Range arpeggiation");
    fireEvent.change(articulation, { target: { value: "arpeggiate" } });
    expect(onMoveSnapshotRange).not.toHaveBeenCalled();
    onMoveSnapshotRange.mockReturnValueOnce({ changed: true, insertionPosition: 1, snapshots: [{ id: 1 }, { id: 2 }] });
    fireEvent.click(screen.getByRole("button", { name: "Apply Changes in Place" }));
    expect(onMoveSnapshotRange).toHaveBeenCalledWith(
      expect.objectContaining({ startPosition: 1, endPosition: 2, articulation: "arpeggiate" }), 1);
    expect(onManualArpeggiationChange).toHaveBeenCalledWith({ mode: "per-snapshot" });
    fireEvent.change(articulation, { target: { value: "chord" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(screen.getByText("Copy: same as selection")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Insert Copy" }));

    expect(onInsertSnapshotCopyBlock).toHaveBeenCalledWith(
      expect.objectContaining({
        length: 2,
        includeBars: false,
        articulation: "chord",
        snapshots: [expect.objectContaining({ id: 1 }), expect.objectContaining({ id: 2 })],
      }),
      4,
    );
    expect(screen.getByLabelText("copy snapshot range start").value).toBe("4");
    expect(screen.getByLabelText("copy snapshot range end").value).toBe("5");
    expect(screen.getByText("Inserted 2 snapshots at slot 4.").closest(".sequencer-copy-block__report").nextElementSibling)
      .toBe(screen.getByRole("button", { name: "Insert Copy" }).parentElement);

    fireEvent.input(screen.getByLabelText("copy snapshot range start"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    const moveButton = screen.getByRole("button", { name: "Move Selection" });
    const insertButton = screen.getByRole("button", { name: "Insert Copy" });
    expect(moveButton.parentElement.children[0]).toBe(insertButton);
    expect(moveButton.parentElement.children[1]).toBe(moveButton);
    fireEvent.click(moveButton);

    expect(onMoveSnapshotRange).toHaveBeenLastCalledWith(
      {
        resetNoteOffsets: false, articulation: null,
        startPosition: 1,
        endPosition: 2,
        includeBars: false,
        includeTempi: false,
        includeRepeats: false,
      },
      4,
    );
    expect(screen.getByLabelText("copy snapshot range start").value).toBe("2");
    expect(screen.getByLabelText("copy snapshot range end").value).toBe("3");
    expect(screen.getByText("Moved 2 snapshots to slot 2.").closest(".sequencer-copy-block__report").nextElementSibling)
      .toBe(screen.getByRole("button", { name: "Insert Copy" }).parentElement);
  });

  it("renders a derived gradual cue and toggles tempo mode by clicking its label", () => {
    const onUpdateTempo = vi.fn();
    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 1,
            length: 1,
            notes: [],
            description: "",
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 3, denominator: 2 },
        ]}
        tempi={[
          {
            id: "t1",
            position: 1.5,
            bpm: 60,
            beatNumerator: 1,
            beatDenominator: 4,
            beatLength: 1,
            mode: "immediate",
          },
          {
            id: "t2",
            position: 2,
            bpm: 72,
            beatNumerator: 3,
            beatDenominator: 16,
            beatLength: 0.75,
            mode: "gradual",
          },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={null}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onAddEmptySnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={onUpdateTempo}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => 0}
      />,
    );

    expect(container.querySelector(".sequencer-tempo-row__transition-cue")?.textContent).toContain(
      "ritardando until 3/16 = 72 bpm at Bar 2 Beat 1",
    );
    fireEvent.click(screen.getByRole("button", { name: "tempo mode Ramp End. Change to Immediate" }));
    expect(onUpdateTempo).toHaveBeenCalledWith("t2", { mode: "immediate" });
    fireEvent.click(screen.getByRole("button", { name: "tempo mode Immediate. Change to Ramp Start" }));
    expect(onUpdateTempo).toHaveBeenCalledWith("t1", { mode: "gradual" });
    fireEvent.click(screen.getByRole("button", { name: "tempo mode Ramp Start. Change to Ramp Join" }));
    expect(onUpdateTempo).toHaveBeenLastCalledWith("t1", { mode: "gradual" });
  });

  it("duplicates the save current sequence action at the bottom of Edit & Play", async () => {
    const originalIntersectionObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      observe() {}

      disconnect() {}
    };

    const saved = vi.fn();
    function EditHarness() {
      const [description, setDescription] = useState("Before edit");
      return <>
      <input aria-label="pending description" onBlur={e => setDescription(e.currentTarget.value)} />
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        onSequenceSaved={saved}
        activeSequenceName="Test Sequence"
        activeSequenceDescription={description}
        sequenceLegato
        sequenceAutoCreateBars
      />
      </>;
    }
    render(<EditHarness />);
    globalThis.IntersectionObserver = originalIntersectionObserver;

    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    const stickySaveRow = document.querySelector(".sequencer-fieldset__save-row");
    expect(stickySaveRow?.querySelector("button")?.textContent).toBe("Save User Sequence");
    expect(stickySaveRow?.querySelector(".floating-save__status")?.textContent).toBe(
      "Edited",
    );

    const input = screen.getByLabelText("pending description");
    input.focus();
    fireEvent.input(input, { target: { value: "Committed on blur" } });
    const button = stickySaveRow.querySelector("button");
    const touch = { identifier: 1, clientX: 40, clientY: 400 };
    fireEvent.touchStart(button, { touches: [touch] });
    fireEvent.touchEnd(button, { changedTouches: [{ ...touch, clientY: 340 }] });
    expect(saved).not.toHaveBeenCalled();
    fireEvent.touchStart(button, { touches: [touch] });
    expect(fireEvent.touchEnd(button, { cancelable: true, changedTouches: [touch] })).toBe(false);
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(JSON.parse(localStorage.getItem("hexatone_user_sequences"))[0].description)
      .toBe("Committed on blur");
  });

  it("prefers the dedicated timed cue callback when timed transport dispatches a cue", () => {
    vi.useFakeTimers();
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const frameCallbacks = [];
    window.requestAnimationFrame = vi.fn((callback) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    window.cancelAnimationFrame = vi.fn();
    const flushQueuedFrames = () => {
      frameCallbacks.splice(0).forEach((callback) => callback());
    };

    let nowSeconds = 0;
    const onPlayCue = vi.fn();
    const onPlayTimedCue = vi.fn();
    const onPresentTimedCue = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
          },
          {
            id: 20,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 72, start: 0, end: 0.5 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={onPlayCue}
        onPlayTimedCue={onPlayTimedCue}
        onPresentTimedCue={onPresentTimedCue}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => nowSeconds}
      />,
    );

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(onPlayTimedCue).toHaveBeenCalledTimes(1);
    expect(onPlayTimedCue.mock.calls[0][0]).toBe(0);
    // Palette presentation follows audio immediately, before any queued frame.
    expect(onPresentTimedCue).toHaveBeenCalledWith(0);
    expect(onPresentTimedCue.mock.invocationCallOrder[0]).toBeGreaterThan(
      onPlayTimedCue.mock.invocationCallOrder[0],
    );
    vi.runOnlyPendingTimers();

    expect(onPlayTimedCue).toHaveBeenCalledTimes(1);
    expect(onPlayTimedCue.mock.calls[0][0]).toBe(0);
    expect(onPlayTimedCue.mock.calls[0][1]).toMatchObject({
      cueIndex: 1,
      notes: expect.any(Array),
    });
    expect(onPlayCue).not.toHaveBeenCalled();

    flushQueuedFrames();
    const firstSnapshotRow = screen
      .getByLabelText("snapshot 1 description")
      .closest(".sequencer-item");
    const secondSnapshotRow = screen
      .getByLabelText("snapshot 2 description")
      .closest(".sequencer-item");
    const attackRows = document.querySelectorAll(".sequencer-event-row--attack");
    const barSelect = document.querySelector('[data-timed-transport-field="bar"]');
    const snapshotSelect = screen.getByLabelText("next snapshot target");
    const cueSelect = screen.getByLabelText("next cue target");
    expect(firstSnapshotRow?.classList.contains("sequencer-item--timed-playing")).toBe(true);
    expect(attackRows[0]?.classList.contains("sequencer-event-row--timed-sounding")).toBe(true);
    expect(barSelect?.value).toBe("0");
    expect(snapshotSelect.value).toBe("0");
    expect(cueSelect.value).toBe("0");

    fireEvent.click(screen.getByLabelText("Auto-Scroll"));
    expect(screen.getByLabelText("Auto-Scroll").checked).toBe(false);
    expect(localStorage.getItem("hexatone_sequencer_auto_scroll_enabled")).toBe("false");
    expect(firstSnapshotRow?.classList.contains("sequencer-item--timed-playing")).toBe(true);
    expect(attackRows[0]?.classList.contains("sequencer-event-row--timed-sounding")).toBe(true);

    nowSeconds = 4.1;
    vi.advanceTimersByTime(50);
    expect(onPlayTimedCue).toHaveBeenCalledTimes(3);
    expect(onPresentTimedCue.mock.calls.map(([index]) => index)).toEqual(
      onPlayTimedCue.mock.calls.map(([index]) => index),
    );
    flushQueuedFrames();

    expect(secondSnapshotRow?.classList.contains("sequencer-item--timed-playing")).toBe(true);
    expect(attackRows[0]?.classList.contains("sequencer-event-row--timed-sounding")).toBe(false);
    expect(attackRows[1]?.classList.contains("sequencer-event-row--timed-sounding")).toBe(true);
    expect(barSelect?.value).toBe("1");
    expect(snapshotSelect.value).toBe("1");
    expect(cueSelect.value).toBe("2");

    fireEvent.click(screen.getByLabelText("pause timed transport"));
    expect(firstSnapshotRow?.classList.contains("sequencer-item--timed-playing")).toBe(false);
    expect(secondSnapshotRow?.classList.contains("sequencer-item--timed-playing")).toBe(false);
    expect(attackRows[1]?.classList.contains("sequencer-event-row--timed-sounding")).toBe(false);
    expect(barSelect?.value).toBe("1");
    expect(snapshotSelect.value).toBe("1");
    expect(cueSelect.value).toBe("2");

    fireEvent.click(screen.getByLabelText("stop timed transport"));
    expect(barSelect?.value).toBe("0");
    expect(snapshotSelect.value).toBe("0");
    expect(cueSelect.value).toBe("0");

    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    vi.useRealTimers();
  });

  it("starts timed transport from the armed snapshot selection when the playhead is off", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const onPlayCue = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 71, start: 0, end: 0.5 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={null}
        pendingTransportSelection={{ snapshotIndex: 1, cueIndex: 1 }}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={onPlayCue}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => nowSeconds}
      />,
    );

    fireEvent.click(screen.getByLabelText("play timed transport"));
    vi.runOnlyPendingTimers();

    expect(onPlayCue).toHaveBeenCalledWith(1);

    vi.useRealTimers();
  });

  it("starts timed transport from the armed cue selection when the playhead is off", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const onPlayCue = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 71, start: 0, end: 0.5 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={{ snapshotId: 11, time: 0 }}
        pendingTransportSelection={{ snapshotIndex: 1, cueIndex: 1 }}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={onPlayCue}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => nowSeconds}
      />,
    );

    fireEvent.click(screen.getByLabelText("play timed transport"));
    vi.runOnlyPendingTimers();

    expect(onPlayCue).toHaveBeenCalledWith(1);

    vi.useRealTimers();
  });

  it("keeps timed transport running when display snapshots are rebuilt", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const baseProps = {
      snapshots: [
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
        },
      ],
      displaySnapshots: [
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
        },
      ],
      bars: [{ id: 1, position: 1 }],
      tempi: [{ id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 10,
      selectedMarker: null,
      playingSnapshotId: null,
      playhead: { barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true },
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onPlayTimedCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
      getTimedTransportClockSeconds: () => nowSeconds,
    };

    const { rerender } = render(<Sequencer {...baseProps} />);

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();

    rerender(
      <Sequencer
        {...baseProps}
        displaySnapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 70, start: 0, end: 0.5 }],
          },
        ]}
      />,
    );

    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();
    vi.useRealTimers();
  });

  it("keeps an immediate snapshot-step highlight through the deferred playhead redraw", async () => {
    const snapshots = [
      {
        id: 10,
        length: 1,
        description: "A",
        notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
      },
      {
        id: 20,
        length: 1,
        description: "B",
        notes: [{ id: "b", midicents: 72, start: 0, end: 0.5 }],
      },
    ];
    const baseProps = {
      snapshots,
      bars: [{ id: 1, position: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 10,
      selectedMarker: null,
      playingSnapshotId: 10,
      playhead: { barIndex: 0, stepIndex: 0, markerIndex: null, stopped: false },
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(() => 1),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
    };
    const { rerender } = render(<Sequencer {...baseProps} />);

    fireEvent.click(screen.getByLabelText("next sequence step"));
    expect(screen.getByLabelText("next snapshot target").value).toBe("1");
    const soundingRows = () => document.querySelectorAll(".sequencer-event-row--manual-sounding");
    // No timer advance or App playhead update: ON rows must follow the sound.
    expect(soundingRows()).toHaveLength(1);
    expect(soundingRows()[0].closest(".sequencer-item").querySelector('[aria-label="snapshot 2 description"]')).toBeTruthy();
    // An unrelated render arrives before App's 300ms editor commit.
    rerender(<Sequencer {...baseProps} sequencePlaybackSpeed={1.1} />);
    expect(screen.getByLabelText("next snapshot target").value).toBe("1");
    expect(soundingRows()).toHaveLength(1);
    baseProps.onStepSequence.mockReturnValueOnce(0);
    fireEvent.click(screen.getByLabelText("previous sequence step"));
    expect(screen.getByLabelText("next snapshot target").value).toBe("0");
    fireEvent.click(screen.getByLabelText("next sequence step"));
    expect(screen.getByLabelText("next snapshot target").value).toBe("1");

    baseProps.onStepSequenceMarker.mockReturnValue(2);
    fireEvent.click(screen.getByLabelText("next sequence marker"));
    expect(screen.getByLabelText("next cue target").value).toBe("2");
    rerender(<Sequencer {...baseProps} sequencePlaybackSpeed={1.2} />);
    expect(screen.getByLabelText("next cue target").value).toBe("2");
    baseProps.onStepSequenceMarker.mockReturnValueOnce(0);
    fireEvent.click(screen.getByLabelText("previous sequence marker"));
    expect(screen.getByLabelText("next cue target").value).toBe("0");
    fireEvent.click(screen.getByLabelText("next sequence marker"));
    expect(screen.getByLabelText("next cue target").value).toBe("2");
    const secondSnapshotRow = screen
      .getByLabelText("snapshot 2 description")
      .closest(".sequencer-item");
    expect(secondSnapshotRow?.classList.contains("sequencer-item--manual-playing")).toBe(true);
    expect(secondSnapshotRow?.classList.contains("sequencer-item--timed-playing")).toBe(false);

    rerender(
      <Sequencer
        {...baseProps}
        selectedSnapshotId={20}
        playingSnapshotId={20}
        playhead={{ barIndex: 0, stepIndex: 1, markerIndex: null, stopped: false }}
      />,
    );

    await waitFor(() =>
      expect(secondSnapshotRow?.classList.contains("sequencer-item--manual-playing")).toBe(true),
    );
  });

  it("keeps timed transport running when legato changes", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const baseProps = {
      snapshots: [
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
        },
      ],
      bars: [{ id: 1, position: 1 }],
      tempi: [{ id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 10,
      selectedMarker: null,
      playingSnapshotId: null,
      playhead: { barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true },
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onPlayTimedCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
      getTimedTransportClockSeconds: () => nowSeconds,
    };

    const { rerender } = render(<Sequencer {...baseProps} sequenceLegato />);

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();

    rerender(<Sequencer {...baseProps} sequenceLegato={false} />);

    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();
    vi.useRealTimers();
  });

  it("keeps the timed cursor through frame edits but stops on changed event timing", () => {
    vi.useFakeTimers();
    onTestFinished(() => vi.useRealTimers());
    const stop = vi.fn();
    const props = {
      bars: [{ id: 1, position: 1 }], tempi: [], repeats: [],
      playhead: { stepIndex: -1, markerIndex: null, stopped: true, barIndex: 0 },
      onStopSnapshot: stop, onPlayTimedCue: vi.fn(), getTimedTransportClockSeconds: () => 0,
    };
    const view = (frequency, end) => <Sequencer {...props} snapshots={[{
      id: 1, length: 1, pitchFrame: { referenceFrequency: frequency, hejiAnchorLabel: "*nA" },
      notes: [{ id: "n", start: 0, end, midicents: frequency === 440 ? 69 : 57 }],
    }]} />;
    const { rerender } = render(view(440, 1));
    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();
    stop.mockClear();
    rerender(view(220, 1));
    expect(stop).not.toHaveBeenCalled();
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();
    rerender(view(220, 0.5));
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("play timed transport")).toBeTruthy();
  });

  it("stops timed transport when the playback snapshot source changes mid-run", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const onStopSnapshot = vi.fn();
    const baseProps = {
      snapshots: [
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
        },
      ],
      bars: [{ id: 1, position: 1 }],
      tempi: [{ id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 10,
      selectedMarker: null,
      playingSnapshotId: null,
      playhead: { barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true },
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot,
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onPlayTimedCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
      getTimedTransportClockSeconds: () => nowSeconds,
    };

    const { rerender } = render(<Sequencer {...baseProps} />);

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();

    rerender(
      <Sequencer
        {...baseProps}
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              { id: "a", midicents: 69, start: 0, end: 0.5 },
              { id: "b", midicents: 72, start: 0.5, end: 1 },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByLabelText("play timed transport")).toBeTruthy();
    expect(onStopSnapshot).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("keeps timed transport running when only the live tuning-mapped snapshot view changes", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const onStopSnapshot = vi.fn();
    const snapshots = [
      {
        id: 10,
        length: 1,
        description: "A",
        notes: [{ id: "a", midicents: 69, start: 0, end: 0.5 }],
      },
    ];
    const baseProps = {
      snapshots,
      playbackSnapshots: snapshots,
      bars: [{ id: 1, position: 1 }],
      tempi: [{ id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 10,
      selectedMarker: null,
      playingSnapshotId: null,
      playhead: { barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true },
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot,
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onPlayTimedCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
      getTimedTransportClockSeconds: () => nowSeconds,
    };

    const { rerender } = render(<Sequencer {...baseProps} />);

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();

    rerender(
      <Sequencer
        {...baseProps}
        playbackSnapshots={[
          {
            ...snapshots[0],
            notes: [{ ...snapshots[0].notes[0], midicents: 70 }],
          },
        ]}
      />,
    );

    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();
    expect(onStopSnapshot).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("pauses timed playback by stopping sound and resumes from the current cue", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const onPlayTimedCue = vi.fn();
    const onStopSnapshot = vi.fn();
    const onCueSequenceCue = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              { id: "a", midicents: 69, start: 0, end: 0.5 },
              { id: "b", midicents: 72, start: 0.5, end: 1 },
            ],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={onStopSnapshot}
        onCueSequenceCue={onCueSequenceCue}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onPlayTimedCue={onPlayTimedCue}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => nowSeconds}
      />,
    );

    fireEvent.click(screen.getByLabelText("play timed transport"));
    vi.runOnlyPendingTimers();
    expect(onPlayTimedCue).toHaveBeenCalledTimes(1);
    expect(onPlayTimedCue.mock.calls[0][0]).toBe(0);

    nowSeconds = 2.1;
    vi.advanceTimersByTime(50);
    expect(onPlayTimedCue).toHaveBeenCalledTimes(2);
    expect(onPlayTimedCue.mock.calls[1][0]).toBe(1);

    const pausedCue = screen.getByLabelText("next cue target").value;
    const pausedSnapshot = screen.getByLabelText("next snapshot target").value;
    expect(pausedCue).toBe("1");
    fireEvent.click(screen.getByLabelText("pause timed transport"));
    expect(onStopSnapshot).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("play timed transport")).toBeTruthy();
    expect(screen.getByLabelText("next cue target").value).toBe(pausedCue);
    expect(screen.getByLabelText("next snapshot target").value).toBe(pausedSnapshot);
    expect(onCueSequenceCue).not.toHaveBeenCalled();
    nowSeconds = 12;
    vi.advanceTimersByTime(400);
    expect(onPlayTimedCue).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("next cue target").value).toBe(pausedCue);

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();
    expect(onPlayTimedCue).toHaveBeenCalledTimes(3);
    expect(onPlayTimedCue.mock.calls[2][0]).toBe(1);

    fireEvent.click(screen.getByLabelText("stop timed transport"));
    expect(onCueSequenceCue).toHaveBeenCalledExactlyOnceWith(0);
    expect(onStopSnapshot).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(400);
    expect(onPlayTimedCue).toHaveBeenCalledTimes(3);

    vi.useRealTimers();
  });

  it("starts timed playback from the queued cue instead of the previous cue", () => {
    vi.useFakeTimers();

    let nowSeconds = 0;
    const onPlayTimedCue = vi.fn();

    const Harness = () => {
      const [playhead, setPlayhead] = useState({
        barIndex: 0,
        stepIndex: -1,
        markerIndex: null,
        stopped: true,
      });
      return (
        <Sequencer
          snapshots={[
            {
              id: 10,
              length: 1,
              description: "A",
              notes: [
                { id: "a", midicents: 69, start: 0, end: 0.25 },
                { id: "b", midicents: 71, start: 0.25, end: 0.5 },
                { id: "c", midicents: 72, start: 0.5, end: 0.75 },
              ],
            },
          ]}
          bars={[{ id: 1, position: 1 }]}
          tempi={[
            { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
          ]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={playhead}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onCueSequenceCue={(cueIndex) =>
            setPlayhead({ barIndex: 0, stepIndex: 0, markerIndex: cueIndex, stopped: true })
          }
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onPlayTimedCue={onPlayTimedCue}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
          getTimedTransportClockSeconds={() => nowSeconds}
        />
      );
    };

    render(<Harness />);

    fireEvent.change(screen.getByLabelText("next cue target"), { target: { value: "2" } });
    expect(screen.getByLabelText("next cue target").value).toBe("2");

    fireEvent.click(screen.getByLabelText("play timed transport"));
    vi.runOnlyPendingTimers();

    expect(onPlayTimedCue).toHaveBeenCalledTimes(1);
    expect(onPlayTimedCue.mock.calls[0][0]).toBe(2);

    vi.useRealTimers();
  });

  it("stops timed playback before jumping the timed transport to the start or end", () => {
    vi.useFakeTimers();
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const raf = vi.fn(() => 1);
    const cancelRaf = vi.fn();
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = cancelRaf;
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancelRaf;

    const { rerender } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 72, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 0, stopped: false }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onJumpSequenceEnd={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => 0}
      />,
    );

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("move timed transport to end"));
    expect(screen.getByLabelText("play timed transport")).toBeTruthy();

    rerender(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 72, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 0, stopped: false }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onJumpSequenceEnd={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        getTimedTransportClockSeconds={() => 0}
      />,
    );

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("move timed transport to start"));
    expect(screen.getByLabelText("play timed transport")).toBeTruthy();

    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    vi.useRealTimers();
  });

  it("stops timed playback when PLAY FROM selectors are changed", () => {
    vi.useFakeTimers();
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const raf = vi.fn(() => 1);
    const cancelRaf = vi.fn();
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = cancelRaf;
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancelRaf;

    const Harness = () => {
      const [playhead, setPlayhead] = useState({
        barIndex: 0,
        stepIndex: 0,
        markerIndex: 0,
        stopped: false,
      });
      return (
        <Sequencer
          snapshots={[
            {
              id: 10,
              length: 1,
              description: "A",
              notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
            },
            {
              id: 11,
              length: 1,
              description: "B",
              notes: [{ id: "b", midicents: 72, start: 0, end: 1 }],
            },
          ]}
          bars={[
            { id: 1, position: 1 },
            { id: 2, position: 2 },
          ]}
          tempi={[
            { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
          ]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={playhead}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onCueSequenceCue={(cueIndex) =>
            setPlayhead({ barIndex: 1, stepIndex: 1, markerIndex: cueIndex, stopped: true })
          }
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onJumpSequenceEnd={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
          getTimedTransportClockSeconds={() => 0}
        />
      );
    };

    render(<Harness />);

    fireEvent.click(screen.getByLabelText("play timed transport"));
    expect(screen.getByLabelText("pause timed transport")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("next cue target"), { target: { value: "1" } });
    expect(screen.getByLabelText("play timed transport")).toBeTruthy();
    expect(screen.getByLabelText("next cue target").value).toBe("1");

    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    vi.useRealTimers();
  });

  it("finds distant virtualized PLAY FROM snapshots in both directions", async () => {
    const snapshots = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      length: 1,
      description: `Snapshot ${index + 1}`,
      notes: [{ id: `note-${index + 1}`, midicents: 60 + index, start: 0, end: 1 }],
    }));

    const Harness = () => {
      const [selectedSnapshotId, setSelectedSnapshotId] = useState(1);
      const [pendingTransportSelection, setPendingTransportSelection] = useState({
        snapshotIndex: null,
        cueIndex: null,
      });
      const [playhead, setPlayhead] = useState({
        barIndex: 0,
        stepIndex: -1,
        markerIndex: null,
        stopped: true,
      });
      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={selectedSnapshotId}
          selectedMarker={null}
          pendingTransportSelection={pendingTransportSelection}
          playingSnapshotId={null}
          playhead={playhead}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onCueSequenceSnapshot={(targetIndex) => {
            const snapshotIndex = Number(targetIndex);
            setPendingTransportSelection({ snapshotIndex, cueIndex: null });
            setSelectedSnapshotId(snapshots[snapshotIndex].id);
            setPlayhead({
              barIndex: 0,
              stepIndex: snapshotIndex,
              markerIndex: null,
              stopped: true,
            });
          }}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    const { container } = render(<Harness />);
    const playback = within(container.querySelector('[aria-label="Sequence playback"]'));
    const snapshotSelect = playback.getByLabelText("next snapshot target");
    const scrollPanel = container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(scrollPanel, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scrollPanel, "scrollHeight", { configurable: true, value: 10000 });
    let scrollTopValue = 0;
    Object.defineProperty(scrollPanel, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value) => {
        scrollTopValue = value;
      },
    });
    scrollPanel.getBoundingClientRect = () => ({
      top: 0,
      bottom: 200,
      left: 0,
      right: 0,
      width: 0,
      height: 200,
    });
    const virtualList = container.querySelector(".sequencer-virtual-list");
    virtualList.getBoundingClientRect = () => ({
      top: -scrollTopValue,
      bottom: 10000 - scrollTopValue,
      left: 0,
      right: 0,
      width: 0,
      height: 10000,
    });

    // Query the labelled inputs directly without scanning every event-table element.
    const visibleDescriptions = container.querySelectorAll(
      'input[aria-label^="snapshot "][aria-label$=" description"]',
    );
    expect(visibleDescriptions.length).toBeGreaterThan(0);
    expect(visibleDescriptions.length).toBeLessThan(snapshots.length);
    expect(document.querySelector(".sequencer-virtual-spacer")).not.toBeNull();
    expect(container.querySelector('[aria-label="snapshot 41 description"]')).toBeNull();

    fireEvent.change(snapshotSelect, { target: { value: "40" } });

    expect(snapshotSelect.value).toBe("40");
    expect(snapshotSelect.selectedOptions[0]?.textContent).toBe("(41)");
    await waitFor(() => {
      expect(container.querySelector('[aria-label="snapshot 41 description"]')).toBeTruthy();
    });

    fireEvent.change(snapshotSelect, { target: { value: "15" } });

    expect(snapshotSelect.value).toBe("15");
    expect(snapshotSelect.selectedOptions[0]?.textContent).toBe("(16)");
    await waitFor(() => {
      expect(container.querySelector('[aria-label="snapshot 16 description"]')).toBeTruthy();
    });
  });

  it.each([false, true])("revalidates the prepared cue viewport on trigger (scrolled away: %s)", (scrolledAway) => {
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const raf = vi.fn((callback) => {
      callback();
      return 1;
    });
    const cancelRaf = vi.fn();
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = cancelRaf;
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancelRaf;

    const baseProps = {
      bars: [{ id: 1, position: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 11,
      selectedMarker: null,
      playingSnapshotId: 11,
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
      activeSequenceName: "",
      activeSequenceDescription: "",
      sequenceLegato: true,
      snapshots: [
        {
          id: 10,
          length: 2,
          description: "carry",
          notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 2.5 }],
        },
        {
          id: 11,
          length: 1,
          description: "arrival",
          notes: [{ id: "b", midicents: 72, displayLabel: "C", start: 0.25, end: 1 }],
        },
      ],
    };

    let steppedCueIndex = 0;
    function Harness() {
      const [pendingTransportSelection, setPendingTransportSelection] = useState({
        snapshotIndex: null,
        cueIndex: null,
      });
      const [snapshots, setSnapshots] = useState(baseProps.snapshots);
      const [playingSnapshotId, setPlayingSnapshotId] = useState(null);
      const [playhead, setPlayhead] = useState({
        barIndex: 0,
        stepIndex: 0,
        markerIndex: null,
        stopped: true,
      });
      return (
        <Sequencer
          {...baseProps}
          snapshots={snapshots}
          pendingTransportSelection={pendingTransportSelection}
          playingSnapshotId={playingSnapshotId}
          playhead={playhead}
          onCueSequenceCue={(cueIndex) => {
            setPendingTransportSelection({ snapshotIndex: 0, cueIndex: Number(cueIndex) });
            setPlayhead({
              barIndex: 0,
              stepIndex: 0,
              markerIndex: Number(cueIndex),
              stopped: true,
            });
          }}
          onUpdateSnapshot={(snapshotId, updates) => {
            setSnapshots((current) =>
              current.map((snapshot) =>
                snapshot.id === snapshotId ? { ...snapshot, ...updates } : snapshot,
              ),
            );
          }}
          onStepSequenceMarker={() => {
            steppedCueIndex += 1;
            setPendingTransportSelection({ snapshotIndex: null, cueIndex: null });
            setPlayingSnapshotId(11);
            setPlayhead(() => ({
              barIndex: 0,
              stepIndex: 1,
              markerIndex: steppedCueIndex,
              stopped: false,
            }));
            return steppedCueIndex;
          }}
        />
      );
    }

    const { container } = render(<Harness />);

    const scrollPanel = container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(scrollPanel, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scrollPanel, "scrollHeight", { configurable: true, value: 1000 });
    let scrollTopValue = 0;
    let scrollWriteCount = 0;
    Object.defineProperty(scrollPanel, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value) => {
        scrollWriteCount += 1;
        scrollTopValue = value;
      },
    });
    scrollPanel.getBoundingClientRect = () => ({
      top: 0,
      bottom: 200,
      left: 0,
      right: 0,
      width: 0,
      height: 200,
    });

    const eventRows = container.querySelectorAll(".sequencer-event-row");
    eventRows[0].getBoundingClientRect = () => ({
      top: 120 - scrollTopValue,
      bottom: 150 - scrollTopValue,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    eventRows[1].getBoundingClientRect = () => ({
      top: 320 - scrollTopValue,
      bottom: 350 - scrollTopValue,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    eventRows[2].getBoundingClientRect = () => ({
      top: 680 - scrollTopValue,
      bottom: 710 - scrollTopValue,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    eventRows[3].getBoundingClientRect = () => ({
      top: 760 - scrollTopValue,
      bottom: 790 - scrollTopValue,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    const originalElementRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function getCueStepRect() {
      if (this.dataset?.sequenceEventId === "11:b:attack:0.25") {
        return {
          top: 680 - scrollTopValue,
          bottom: 710 - scrollTopValue,
          left: 0,
          right: 0,
          width: 0,
          height: 30,
        };
      }
      return originalElementRect.call(this);
    };

    fireEvent.change(screen.getByLabelText("next cue target"), {
      target: { value: "1" },
    });

    expect(scrollTopValue).toBe(516);
    expect(scrollWriteCount).toBe(1);
    const linedUpScrollTop = scrollTopValue;
    const linedUpScrollWriteCount = scrollWriteCount;

    if (scrolledAway) scrollTopValue = 0;
    fireEvent.click(screen.getByLabelText("next sequence marker"));

    if (scrolledAway) {
      expect(scrollTopValue).toBeGreaterThan(0);
      expect(scrollWriteCount).toBe(linedUpScrollWriteCount + 1);
    } else {
      expect(scrollTopValue).toBe(linedUpScrollTop);
      expect(scrollWriteCount).toBe(linedUpScrollWriteCount);
    }
    expect(container.querySelectorAll(".sequencer-event__kind--active")).toHaveLength(2);

    fireEvent.click(screen.getByLabelText("next sequence marker"));

    expect(scrollTopValue).not.toBe(linedUpScrollTop);
    // A revealed cue can already leave the following cue visible.
    expect(scrollWriteCount).toBe(linedUpScrollWriteCount + 1);
    expect(container.querySelectorAll(".sequencer-event__kind--active")).toHaveLength(1);

    scrollTopValue = 275;
    fireEvent.input(screen.getByLabelText("snapshot 2 attack offset"), {
      currentTarget: { value: "0.5" },
      target: { value: "0.5" },
    });
    fireEvent.click(screen.getByLabelText("commit snapshot 2 attack sequence placement"));

    expect(scrollTopValue).toBe(275);

    HTMLElement.prototype.getBoundingClientRect = originalElementRect;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  it("tracks Flight sounding notes forward through cue 17 and backward after manual scrolling", async () => {
    const sequenceEvents = deriveSequenceEvents(
      flightSequence.snapshots,
      flightSequence.bars,
      flightSequence.tempi,
      flightSequence.repeats,
    );
    const cueGroups = deriveSequenceCueGroups(
      flightSequence.snapshots,
      flightSequence.bars,
      flightSequence.tempi,
      flightSequence.repeats,
    );
    const eventOrderById = new Map();
    const eventCountBySnapshot = new Map();
    sequenceEvents.forEach((event) => {
      if (event.type !== "note") return;
      const order = eventCountBySnapshot.get(event.snapshotIndex) ?? 0;
      eventOrderById.set(event.eventId, { snapshotIndex: event.snapshotIndex, order });
      eventCountBySnapshot.set(event.snapshotIndex, order + 1);
    });
    const originalElementRect = HTMLElement.prototype.getBoundingClientRect;
    let scrollTop = 0;
    onTestFinished(() => {
      HTMLElement.prototype.getBoundingClientRect = originalElementRect;
    });
    HTMLElement.prototype.getBoundingClientRect = function getFlightCueRect() {
      if (this.classList?.contains("sequencer-scroll-panel")) {
        return { top: 0, bottom: 300, left: 0, right: 600, width: 600, height: 300 };
      }
      if (this.dataset?.sequenceVirtualIndex != null) {
        const index = Number(this.dataset.sequenceVirtualIndex);
        const top = index * 220 - scrollTop;
        return { top, bottom: top + 200, left: 0, right: 600, width: 600, height: 200 };
      }
      if (this.dataset?.sequenceEventId != null) {
        const eventPosition = eventOrderById.get(this.dataset.sequenceEventId);
        if (eventPosition) {
          const top = eventPosition.snapshotIndex * 220 + 42 + eventPosition.order * 24 - scrollTop;
          return { top, bottom: top + 22, left: 0, right: 600, width: 600, height: 22 };
        }
      }
      if (
        this.classList?.contains("sequencer-list") ||
        this.classList?.contains("sequencer-virtual-list")
      ) {
        return {
          top: -scrollTop,
          bottom: flightSequence.snapshots.length * 220 - scrollTop,
          left: 0,
          right: 600,
          width: 600,
          height: flightSequence.snapshots.length * 220,
        };
      }
      return originalElementRect.call(this);
    };

    const baseProps = {
      bars: flightSequence.bars,
      tempi: flightSequence.tempi,
      repeats: flightSequence.repeats,
      snapshotLabelMode: "labels",
      selectedMarker: null,
      onTakeSnapshot: vi.fn(),
      onLoadSequence: vi.fn(),
      onSequenceNameChange: vi.fn(),
      onSequenceDescriptionChange: vi.fn(),
      onSequenceLegatoChange: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onAddTempo: vi.fn(),
      onDeleteBar: vi.fn(),
      onDeleteTempo: vi.fn(),
      onUpdateBar: vi.fn(),
      onUpdateTempo: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
      activeSequenceName: "Flight",
      activeSequenceDescription: "",
      sequenceLegato: true,
      snapshots: flightSequence.snapshots,
      pendingTransportSelection: { snapshotIndex: null, cueIndex: null },
    };

    function Harness() {
      const [markerIndex, setMarkerIndex] = useState(10);
      const cueGroup = cueGroups[markerIndex];
      const snapshot = flightSequence.snapshots[cueGroup.snapshotIndex];
      return (
        <Sequencer
          {...baseProps}
          selectedSnapshotId={snapshot.id}
          playingSnapshotId={snapshot.id}
          playhead={{
            barIndex: 0,
            stepIndex: cueGroup.snapshotIndex,
            markerIndex,
            stopped: false,
          }}
          onStepSequenceMarker={(direction) => {
            setMarkerIndex((current) =>
              Math.max(0, Math.min(cueGroups.length - 1, current + direction)),
            );
          }}
          onJumpSequenceCue={setMarkerIndex}
        />
      );
    }

    const { container } = render(<Harness />);
    // Scope label queries to the controls, avoiding repeated scans of the large event table.
    const playback = within(container.querySelector('[aria-label="Sequence playback"]'));
    const panel = container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(panel, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(panel, "scrollHeight", {
      configurable: true,
      value: flightSequence.snapshots.length * 220,
    });
    Object.defineProperty(panel, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });
    const eventNodeFor = (eventId) =>
      [...container.querySelectorAll("[data-sequence-event-id]")].find(
        (node) => node.dataset.sequenceEventId === eventId,
      ) ?? null;
    const expectCueAnchorVisible = async (cueIndexZeroBased) => {
      const plan = deriveCueViewportPlan({ cueIndexZeroBased, sequenceEvents });
      await waitFor(() => {
        const node = eventNodeFor(plan.overflowEventId);
        expect(node).toBeTruthy();
        const rect = node.getBoundingClientRect();
        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.bottom).toBeLessThanOrEqual(300);
      });
    };

    for (let cueIndex = 11; cueIndex <= 16; cueIndex += 1) {
      fireEvent.click(playback.getByLabelText("next sequence marker"));
      await expectCueAnchorVisible(cueIndex);
    }

    scrollTop = 18000;
    fireEvent.wheel(panel);
    fireEvent.scroll(panel);

    for (let cueIndex = 15; cueIndex >= 9; cueIndex -= 1) {
      fireEvent.click(playback.getByLabelText("previous sequence marker"));
      await expectCueAnchorVisible(cueIndex);
    }

    fireEvent.change(playback.getByLabelText("next cue target"), {
      target: { value: "58" },
    });
    await expectCueAnchorVisible(58);
  }, 30000);

  it("top-aligns snapshot selection and stepping without reanchoring on control disclosure", () => {
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const raf = vi.fn((callback) => {
      callback();
      return 1;
    });
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = vi.fn();
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = window.cancelAnimationFrame;

    function Harness() {
      const [playhead, setPlayhead] = useState({
        barIndex: 0,
        stepIndex: 0,
        markerIndex: null,
        stopped: true,
      });
      return (
        <Sequencer
          snapshots={[
            {
              id: 10,
              length: 1,
              description: "A",
              notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
            },
            {
              id: 11,
              length: 1,
              description: "B",
              notes: [{ id: "b", midicents: 72, start: 0, end: 1 }],
            },
          ]}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={playhead}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={(direction) => {
            setPlayhead((current) => ({
              ...current,
              stepIndex: current.stepIndex + direction,
            }));
          }}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName=""
          activeSequenceDescription=""
          sequenceLegato
        />
      );
    }

    const { container } = render(<Harness />);

    const scrollPanel = container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(scrollPanel, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scrollPanel, "scrollHeight", { configurable: true, value: 1000 });
    let scrollTopValue = 300;
    Object.defineProperty(scrollPanel, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value) => {
        scrollTopValue = value;
      },
    });
    scrollPanel.getBoundingClientRect = () => ({
      top: 0,
      bottom: 200,
      left: 0,
      right: 0,
      width: 0,
      height: 200,
    });

    const snapshotRows = container.querySelectorAll(".sequencer-item:not(.sequencer-item--bar)");
    snapshotRows[0].getBoundingClientRect = () => ({
      top: 60,
      bottom: 90,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    snapshotRows[1].getBoundingClientRect = () => ({
      top: 120,
      bottom: 150,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    const snapshotGroups = container.querySelectorAll(".sequencer-virtual-item");
    snapshotGroups[0].getBoundingClientRect = () => ({
      top: 360 - scrollTopValue,
      bottom: 390 - scrollTopValue,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    snapshotGroups[1].getBoundingClientRect = () => ({
      top: 420 - scrollTopValue,
      bottom: 450 - scrollTopValue,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });

    const snapshotTarget = screen.getByLabelText("next snapshot target");
    snapshotTarget.focus();
    expect(document.activeElement).toBe(snapshotTarget);
    fireEvent.change(snapshotTarget, { target: { value: "1" } });

    expect(scrollTopValue).toBe(414);
    expect(document.activeElement).not.toBe(snapshotTarget);

    const transport = container.querySelector(".sequencer-playback-block");
    const wheel = (target, deltaY, options = {}) =>
      fireEvent.wheel(target, { deltaY, cancelable: true, ...options });
    snapshotTarget.focus();
    expect(wheel(snapshotTarget, -80)).toBe(true);
    expect(document.activeElement).not.toBe(snapshotTarget);
    expect(wheel(screen.getByText("PLAY FROM"), -80)).toBe(true);
    expect(wheel(screen.getByLabelText("next sequence step"), 80)).toBe(true);
    expect(scrollTopValue).toBe(414);

    expect(wheel(transport.querySelector(".sequencer-playback-row--timed"), 80)).toBe(false);
    expect(wheel(transport.querySelector(".sequencer-playback-row--modifiers"), 80)).toBe(false);
    expect(scrollTopValue).toBe(574);
    expect(wheel(transport, 2, { deltaMode: 2 })).toBe(false);
    expect(scrollTopValue).toBe(800);
    expect(wheel(transport, 10)).toBe(true);
    expect(wheel(transport, -5, { deltaMode: 1 })).toBe(false);
    expect(scrollTopValue).toBe(720);
    expect(wheel(transport, -20, { ctrlKey: true })).toBe(true);
    expect(wheel(transport, -5, { deltaX: 40 })).toBe(true);
    expect(scrollTopValue).toBe(720);
    expect(wheel(transport, -800)).toBe(false);
    expect(scrollTopValue).toBe(0);
    expect(wheel(transport, -10)).toBe(true);

    scrollTopValue = 300;
    fireEvent.click(screen.getByLabelText("next sequence step"));

    expect(scrollTopValue).toBe(414);

    scrollTopValue = 300;
    fireEvent.click(screen.getByRole("button", { name: "Hide Copy & Insert settings" }));

    expect(scrollTopValue).toBe(300);

    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  it("scrolls back to the top when the transport is reset to the beginning", () => {
    const onResetSequencePlayhead = vi.fn();

    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 72, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={null}
        pendingTransportSelection={{ snapshotIndex: 1, cueIndex: 1 }}
        playingSnapshotId={null}
        playhead={{ barIndex: 1, stepIndex: 1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onJumpSequenceSnapshot={vi.fn()}
        onJumpSequenceCue={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={onResetSequencePlayhead}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onAddRepeat={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onDeleteRepeat={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onUpdateRepeat={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onDeleteAllSnapshots={vi.fn()}
        onClearSequence={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onDuplicateSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceSavedName=""
        activeSequenceDescription=""
        sequenceLegato
        snapSequenceToCurrentTuning={false}
        sequenceAutoCreateBars
      />,
    );

    const scrollPanel = container.querySelector(".sequencer-scroll-panel");
    let scrollTopValue = 240;
    Object.defineProperty(scrollPanel, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value) => {
        scrollTopValue = value;
      },
    });

    fireEvent.click(screen.getByLabelText("move sequence playhead to start"));

    expect(scrollTopValue).toBe(0);
    expect(onResetSequencePlayhead).toHaveBeenCalledTimes(1);
  });

  it("scrolls to the bottom when the transport jumps to the end", () => {
    const onJumpSequenceEnd = vi.fn();

    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 72, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onJumpSequenceSnapshot={vi.fn()}
        onJumpSequenceCue={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onJumpSequenceEnd={onJumpSequenceEnd}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onAddRepeat={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onDeleteRepeat={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onUpdateRepeat={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onDeleteAllSnapshots={vi.fn()}
        onClearSequence={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onDuplicateSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceSavedName=""
        activeSequenceDescription=""
        sequenceLegato
        snapSequenceToCurrentTuning={false}
        sequenceAutoCreateBars
      />,
    );

    const scrollPanel = container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(scrollPanel, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scrollPanel, "clientHeight", { configurable: true, value: 320 });
    let scrollTopValue = 24;
    Object.defineProperty(scrollPanel, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value) => {
        scrollTopValue = value;
      },
    });

    fireEvent.click(screen.getByLabelText("move sequence playhead to end"));

    expect(scrollTopValue).toBe(680);
    expect(onJumpSequenceEnd).toHaveBeenCalledTimes(1);
  });

  it("bottom-aligns the most recent sounding note when a pending cue span does not fit", () => {
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;
    const raf = vi.fn((callback) => {
      callback();
      return 1;
    });
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = vi.fn();
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = window.cancelAnimationFrame;

    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 2,
            description: "carry",
            notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1.5 }],
          },
          {
            id: 11,
            length: 1,
            description: "arrival",
            notes: [{ id: "b", midicents: 72, displayLabel: "C", start: 0.25, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    const scrollPanel = container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(scrollPanel, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scrollPanel, "scrollHeight", { configurable: true, value: 1000 });
    let scrollTopValue = 0;
    Object.defineProperty(scrollPanel, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value) => {
        scrollTopValue = value;
      },
    });
    scrollPanel.getBoundingClientRect = () => ({
      top: 0,
      bottom: 200,
      left: 0,
      right: 0,
      width: 0,
      height: 200,
    });

    const snapshotGroups = container.querySelectorAll(".sequencer-virtual-item");
    snapshotGroups[0].getBoundingClientRect = () => ({
      top: 100,
      bottom: 350,
      left: 0,
      right: 0,
      width: 0,
      height: 250,
    });
    snapshotGroups[1].getBoundingClientRect = () => ({
      top: 350,
      bottom: 710,
      left: 0,
      right: 0,
      width: 0,
      height: 360,
    });
    const eventRows = container.querySelectorAll(".sequencer-event-row");
    eventRows[0].getBoundingClientRect = () => ({
      top: 120,
      bottom: 150,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    eventRows[1].getBoundingClientRect = () => ({
      top: 320,
      bottom: 350,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });
    eventRows[2].getBoundingClientRect = () => ({
      top: 680,
      bottom: 710,
      left: 0,
      right: 0,
      width: 0,
      height: 30,
    });

    fireEvent.change(screen.getByLabelText("next cue target"), { target: { value: "1" } });

    expect(scrollTopValue).toBe(516);

    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  it("keeps all relevant snapshots expanded in closed view while cue playback spans multiple snapshots", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 2,
            description: "carry",
            notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1.25 }],
          },
          {
            id: 11,
            length: 1,
            description: "arrival",
            notes: [{ id: "b", midicents: 72, displayLabel: "C", start: 0.25, end: 1 }],
          },
          {
            id: 12,
            length: 1,
            description: "later",
            notes: [{ id: "c", midicents: 76, displayLabel: "E", start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={null}
        playingSnapshotId={11}
        playhead={{ barIndex: 0, stepIndex: 1, markerIndex: 1, stopped: false }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Hide Copy & Insert settings" }));

    expect(screen.getByLabelText("snapshot 1 events")).toBeTruthy();
    expect(screen.getByLabelText("snapshot 2 events")).toBeTruthy();
    expect(screen.getByLabelText("snapshot 3 events")).toBeTruthy();
  });

  it("previews all relevant snapshots in closed view when a cue is lined up", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 2,
            description: "carry",
            notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1.25 }],
          },
          {
            id: 11,
            length: 1,
            description: "arrival",
            notes: [{ id: "b", midicents: 72, displayLabel: "C", start: 0.25, end: 1 }],
          },
          {
            id: 12,
            length: 1,
            description: "later",
            notes: [{ id: "c", midicents: 76, displayLabel: "E", start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Hide Copy & Insert settings" }));
    fireEvent.change(screen.getByLabelText("next cue target"), { target: { value: "1" } });

    expect(screen.getByLabelText("snapshot 1 events")).toBeTruthy();
    expect(screen.getByLabelText("snapshot 2 events")).toBeTruthy();
    expect(screen.getByLabelText("snapshot 3 events")).toBeTruthy();
  });

  it("hides sequence setup and edit controls in collapsed playback view", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Hide Copy & Insert settings" }));

    expect(screen.queryByText("Names")).not.toBeNull();
    expect(screen.queryByText("Choose Tempo Position")).toBeNull();
    expect(screen.queryByText("Choose Bar Position")).toBeNull();
    expect(screen.getByLabelText("Automatically Create a Bar After Each Snapshot")).toBeTruthy();
    expect(screen.queryByText("Legato")).not.toBeNull();
    expect(screen.queryByText("Auto-Scroll")).not.toBeNull();
    expect(screen.queryByText("Snap Sequence to Current Hexatone Tuning")).not.toBeNull();
  });

  it("keeps snapshot notes open when controls are hidden and rows are selected repeatedly", () => {
    const Harness = () => {
      const [selectedSnapshotId, setSelectedSnapshotId] = useState(null);

      return (
        <Sequencer
          snapshots={[
            {
              id: 10,
              length: 1,
              description: "A",
              notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1 }],
            },
          ]}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={selectedSnapshotId}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={setSelectedSnapshotId}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName=""
          activeSequenceDescription=""
          sequenceLegato
        />
      );
    };

    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Hide Copy & Insert settings" }));
    expect(screen.getByLabelText("snapshot 1 events")).toBeTruthy();

    fireEvent.click(screen.getByText("1 note"));
    expect(screen.getByLabelText("snapshot 1 events")).toBeTruthy();

    fireEvent.click(screen.getByText("1 note"));
    expect(screen.getByLabelText("snapshot 1 events")).toBeTruthy();
  });

  it("sets the Copy & Insert range from snapshot selection in open and collapsed views", () => {
    const snapshots = [
      {
        id: 10,
        length: 1,
        description: "First",
        notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1 }],
      },
      {
        id: 11,
        length: 1,
        description: "Second",
        notes: [{ id: "b", midicents: 72, displayLabel: "C", start: 0, end: 1 }],
      },
    ];

    const Harness = () => {
      const [selectedSnapshotId, setSelectedSnapshotId] = useState(null);
      return (
        <>
          <button type="button" onClick={() => setSelectedSnapshotId(10)}>
            Select snapshot after action
          </button>
          <Sequencer
            snapshots={snapshots}
            bars={[{ id: 1, position: 1 }]}
            snapshotLabelMode="labels"
            selectedSnapshotId={selectedSnapshotId}
            selectedMarker={null}
            playingSnapshotId={null}
            playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
            onTakeSnapshot={vi.fn()}
            onLoadSequence={vi.fn()}
            onSequenceNameChange={vi.fn()}
            onSequenceDescriptionChange={vi.fn()}
            onSequenceLegatoChange={vi.fn()}
            onSetSnapshotLabelMode={vi.fn()}
            onSelectSnapshot={setSelectedSnapshotId}
            onSelectMarker={vi.fn()}
            onPlaySnapshot={vi.fn()}
            onStopSnapshot={vi.fn()}
            onSelectSequenceBar={vi.fn()}
            onStepSequence={vi.fn()}
            onStepSequenceMarker={vi.fn()}
            onPlaySequence={vi.fn()}
            onPlayCue={vi.fn()}
            onResetSequencePlayhead={vi.fn()}
            onAddBar={vi.fn()}
            onAddTempo={vi.fn()}
            onDeleteBar={vi.fn()}
            onDeleteTempo={vi.fn()}
            onUpdateBar={vi.fn()}
            onUpdateTempo={vi.fn()}
            onMoveBar={vi.fn()}
            onDeleteSnapshot={vi.fn()}
            onMoveSnapshot={vi.fn()}
            onUpdateSnapshot={vi.fn()}
            onResetSnapshotDescription={vi.fn()}
            activeSequenceName=""
            activeSequenceDescription=""
            sequenceLegato
          />
        </>
      );
    };

    render(<Harness />);

    const rangeStart = screen.getByLabelText("copy snapshot range start");
    const rangeEnd = screen.getByLabelText("copy snapshot range end");
    fireEvent.click(screen.getByLabelText("snapshot 2 description"));
    expect(rangeStart.value).toBe("2");
    expect(rangeEnd.value).toBe("2");

    fireEvent.input(rangeStart, { target: { value: "1" } });
    fireEvent.input(rangeEnd, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Hide Copy & Insert settings" }));
    fireEvent.click(screen.getByLabelText("snapshot 2 description"));

    expect(rangeStart.value).toBe("2");
    expect(rangeEnd.value).toBe("2");

    fireEvent.input(rangeStart, { target: { value: "1" } });
    fireEvent.input(rangeEnd, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Select snapshot after action" }));
    expect(rangeStart.value).toBe("1");
    expect(rangeEnd.value).toBe("1");
  });

  it("keeps the standard two event panes in phone portrait mode", () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: query === "(max-width: 480px) and (orientation: portrait)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }));

    try {
      render(
        <Sequencer
          snapshots={[
            {
              id: 10,
              length: 1,
              description: "A",
              pitchFrame: {
                id: "frame-1",
                referenceLabel: "A4",
                referenceFrequency: 441,
                referenceInterval: "27/16",
                hejiAnchorLabel: "*nE",
                hejiAnchorInterval: "81/64",
              },
              notes: [
                {
                  id: "a",
                  midicents: 69,
                  displayLabel: "A",
                  ratioText: "27/16",
                  start: 0,
                  end: 1,
                },
              ],
            },
          ]}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName=""
          activeSequenceDescription=""
          sequenceLegato
        />,
      );

      expect(screen.getAllByText("Bar").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Num").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Name").length).toBeGreaterThan(0);
      expect(screen.getByLabelText("show expression controls")).toBeTruthy();

      fireEvent.click(screen.getByLabelText("show expression controls"));
      expect(screen.getAllByText("v-on").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Scala").length).toBeGreaterThan(0);
      expect(screen.getByLabelText("snapshot 1 attack scala").value).toBe("27/16");
      expect(screen.getByLabelText("show bar-relative timing")).toBeTruthy();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("transposes the frame's snapshots when the Reference Frequency is edited", () => {
    const onUpdateSnapshot = vi.fn();
    const pitchFrame = {
      id: "frame-1",
      referenceLabel: "A4",
      referenceFrequency: 440,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "1/1",
    };
    const note = (id) => ({ id, midicents: 69, ratioText: "1/1", hejiName: "\uE261A4" });
    render(
      <Sequencer
        snapshots={[
          { id: 10, length: 1, description: "A", pitchFrame, notes: [note("a")] },
          { id: 11, length: 1, description: "A", pitchFrame, notes: [note("b")] },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );
    const input = screen.getByLabelText("Reference Frequency (Hz)");
    fireEvent.input(input, { target: { value: "392" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onUpdateSnapshot.mock.calls.map(([id]) => id)).toEqual([10, 11]);
    const [, updates] = onUpdateSnapshot.mock.calls[0];
    expect(updates.pitchFrame.referenceFrequency).toBe(392);
    expect(updates.notes[0].midicents).toBeCloseTo(69 + 12 * Math.log2(392 / 440), 9);
    expect(updates.notes[0].hejiName).toBe("\uE261A4");
  });

  it("keeps an opened pitch frame open when its row is unmounted and rendered again", () => {
    const pitchFrame = {
      id: "frame-1",
      referenceLabel: "A4",
      referenceFrequency: 440,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "1/1",
    };
    const note = (id) => ({ id, midicents: 69, ratioText: "1/1", hejiName: "A4" });
    const sequencer = (shown) => (
      <Sequencer
        snapshots={shown ? [{ id: 10, length: 1, description: "A", pitchFrame, notes: [note("a")] }] : []}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />
    );
    const { container, rerender } = render(sequencer(true));
    const details = container.querySelector("details.sequencer-pitch-frame");
    expect(details.open).toBe(false);
    details.open = true;
    fireEvent(details, new Event("toggle"));
    rerender(sequencer(false));
    expect(container.querySelector("details.sequencer-pitch-frame")).toBeNull();
    rerender(sequencer(true));
    expect(container.querySelector("details.sequencer-pitch-frame").open).toBe(true);
  });

  it("steps with the newly committed pitches when a binding interrupts a frame edit", async () => {
    const played = vi.fn();
    const commands = { current: null };
    function Harness() {
      const [rows, setRows] = useState(() => [1, 2].map(id => ({
        id, length: 1, notes: [{ id: "n", midicents: 69, start: 0, end: 1 }],
        pitchFrame: { id: "frame-1", referenceFrequency: 440, referenceInterval: "1/1",
          hejiAnchorLabel: "*nA", hejiAnchorInterval: "1/1" },
      })));
      return <Sequencer snapshots={rows} bars={[{ id: 1, position: 1 }]} tempi={[]} repeats={[]}
        transportCommandsRef={commands}
        onUpdateSnapshots={entries => setRows(rows.map((row, i) => ({ ...row, ...entries[i].updates })))}
        onStepSequence={() => played(rows[1].notes[0].midicents)} />;
    }
    render(<Harness />);
    const field = screen.getByLabelText("Reference Frequency (Hz)");
    field.focus();
    fireEvent.input(field, { target: { value: "220" } });
    commands.current.run("step-forward");
    await waitFor(() => expect(played).toHaveBeenCalledOnce());
    expect(played).toHaveBeenCalledWith(57);
  });

  it("applies a frame respelling as one inaudible transaction, committing Enter + blur once", () => {
    const onUpdateSnapshot = vi.fn();
    const onUpdateSnapshots = vi.fn();
    const pitchFrame = {
      id: "frame-1",
      referenceLabel: "A4",
      referenceFrequency: 440,
      referenceInterval: "1/1",
      hejiAnchorLabel: "*nA",
      hejiAnchorInterval: "1/1",
    };
    const note = (id) => ({ id, midicents: 69, ratioText: "1/1", hejiName: "\uE261A4" });
    render(
      <Sequencer
        snapshots={[
          { id: 10, length: 1, description: "A", pitchFrame, notes: [note("a")] },
          { id: 11, length: 1, description: "A", pitchFrame, notes: [note("b")] },
        ]}
        bars={[{ id: 1, position: 1 }]}
        tempi={[]}
        repeats={[]}
        onUpdateSnapshot={onUpdateSnapshot}
        onUpdateSnapshots={onUpdateSnapshots}
      />,
    );
    const input = screen.getByLabelText("HEJI Anchor Ratio/Cents from 1/1");
    fireEvent.focus(input);
    fireEvent.input(input, { target: { value: "3/2" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(onUpdateSnapshot).not.toHaveBeenCalled();
    expect(onUpdateSnapshots).toHaveBeenCalledTimes(1);
    const [entries, options] = onUpdateSnapshots.mock.calls[0];
    expect(entries.map((entry) => entry.id)).toEqual([10, 11]);
    expect(options).toEqual({ audible: false });
    expect(entries[0].updates.notes[0].midicents).toBe(69);
    expect(entries[0].updates.pitchFrame.hejiAnchorInterval).toBe("3/2");
  });

  it("tracks the restored and scrolled viewport after controller-only capture and palette reorder", async () => {
    const snapshots = Array.from({ length: 120 }, (_, index) => ({
      id: index + 1, length: 1, notes: [{ id: "n", midicents: 60, start: 0, end: 1 }],
    }));
    const props = { bars: [], tempi: [], repeats: [], scrollPositionRef: { current: 15000 } };
    const view = (items, visible) => (
      <Sequencer {...props} snapshots={items} controllerOnly={!visible} workspaceVisible={visible} />
    );
    const { container, rerender } = render(view(snapshots.slice(0, 119), false));
    const reordered = [snapshots[119], ...snapshots.slice(0, 119)];
    rerender(view(reordered, false));
    rerender(view(reordered, true));
    const panel = container.querySelector(".sequencer-scroll-panel");
    const first = () => container.querySelector('[data-snapshot-id="120"]');
    expect(panel.scrollTop).toBe(15000);
    expect(first()).toBeNull();
    expect(container.querySelectorAll(".sequencer-virtual-item").length).toBeGreaterThan(1);
    panel.scrollTop = 0;
    fireEvent.scroll(panel);
    await waitFor(() => expect(first()).toBeTruthy());
    rerender(view(reordered, false));
    rerender(view(reordered, true));
    const replacement = container.querySelector(".sequencer-scroll-panel");
    replacement.scrollTop = 15000;
    fireEvent.scroll(replacement);
    await waitFor(() => expect(first()).toBeNull());
  });

  it("keeps the snapshot holding a focused edit field rendered while scrolled away", async () => {
    const snapshots = Array.from({ length: 120 }, (_, index) => ({
      id: index + 1,
      length: 1,
      description: `Snapshot ${index + 1}`,
      notes: [{ id: `note-${index + 1}`, midicents: 60, start: 0, end: 1 }],
    }));
    const { container } = render(
      <Sequencer
        snapshots={snapshots}
        bars={[{ id: 1, position: 1 }]}
        tempi={[]}
        repeats={[]}
        selectedSnapshotId={1}
        onUpdateSnapshot={vi.fn()}
      />,
    );
    const scrollPanel = container.querySelector(".sequencer-scroll-panel");
    Object.defineProperty(scrollPanel, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scrollPanel, "scrollHeight", { configurable: true, value: 20000 });
    const description = (n) => container.querySelector(`[aria-label="snapshot ${n} description"]`);
    expect(description(2)).toBeTruthy();
    const field = container.querySelector(
      '[data-snapshot-id="2"] input.sequencer-event__input',
    );
    expect(field).toBeTruthy();
    fireEvent.focus(field);

    scrollPanel.scrollTop = 15000;
    fireEvent.scroll(scrollPanel);

    await waitFor(() => expect(description(3)).toBeNull());
    expect(description(2)).toBeTruthy();

    fireEvent.blur(field);
    await waitFor(() => expect(description(2)).toBeNull());
  });

  it("renders snapshots as auto-numbered rows and expands derived event groups", () => {
    const onSelectSnapshot = vi.fn();
    const onSelectMarker = vi.fn();
    const onUpdateSnapshot = vi.fn();
    const onResetSnapshotDescription = vi.fn();
    const onPlaySnapshot = vi.fn();
    const onStopSnapshot = vi.fn();
    const onSelectSequenceBar = vi.fn();
    const onStepSequence = vi.fn();
    const onStepSequenceMarker = vi.fn();
    const onPlaySequence = vi.fn();
    const onPlayCue = vi.fn();
    const onResetSequencePlayhead = vi.fn();

    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A, F",
            notes: [
              {
                id: "a",
                midicents: 81,
                displayLabel: "A",
                start: 0,
                end: 1,
                attackVelocity: 90,
                releaseVelocity: 40,
                pressure: 61,
                timbre: 80,
              },
              {
                id: "b",
                midicents: 76,
                displayLabel: "F",
                start: 0.5,
                end: 1,
                attackVelocity: 80,
                releaseVelocity: 30,
              },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 99, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={10}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={onSelectSnapshot}
        onSelectMarker={onSelectMarker}
        onPlaySnapshot={onPlaySnapshot}
        onStopSnapshot={onStopSnapshot}
        onSelectSequenceBar={onSelectSequenceBar}
        onStepSequence={onStepSequence}
        onStepSequenceMarker={onStepSequenceMarker}
        onPlaySequence={onPlaySequence}
        onPlayCue={onPlayCue}
        onResetSequencePlayhead={onResetSequencePlayhead}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={onResetSnapshotDescription}
      />,
    );

    expect(screen.getByLabelText("snapshot 1 description").value).toBe("A, F");
    expect(screen.getByText("PLAY FROM")).not.toBeNull();
    const snapshotTarget = screen.getByLabelText("next snapshot target");
    const cueTarget = screen.getByLabelText("next cue target");
    const playButton = screen.getByLabelText("play current sequence position");
    expect(snapshotTarget.dataset.playFromActive).toBe("true");
    expect(cueTarget.dataset.playFromActive).toBe("false");

    fireEvent.mouseDown(screen.getByLabelText("next sequence marker"));
    fireEvent.click(screen.getByLabelText("next sequence marker"));
    expect(onStepSequenceMarker).toHaveBeenCalledWith(1);
    expect(snapshotTarget.dataset.playFromActive).toBe("false");
    expect(cueTarget.dataset.playFromActive).toBe("true");
    fireEvent.click(playButton);
    expect(onPlayCue).toHaveBeenCalledWith(0, { deferUi: true });
    expect(onPlaySequence).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("next sequence step"));
    expect(snapshotTarget.dataset.playFromActive).toBe("true");
    expect(cueTarget.dataset.playFromActive).toBe("false");
    fireEvent.click(playButton);
    expect(onPlaySequence).toHaveBeenCalledTimes(1);

    fireEvent.change(container.querySelector('[data-timed-transport-field="bar"]'), {
      target: { value: "1" },
    });
    expect(snapshotTarget.dataset.playFromActive).toBe("false");
    expect(cueTarget.dataset.playFromActive).toBe("true");
    fireEvent.click(playButton);
    expect(onPlayCue).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByLabelText("move sequence playhead to start"));
    expect(onResetSequencePlayhead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText("stop sequence playback"));
    expect(onStopSnapshot).toHaveBeenCalledWith(null, { armCurrentPosition: true });
    expect(screen.getByLabelText("Names").value).toBe("labels");
    fireEvent.click(screen.getByLabelText("snapshot 1 description"));
    expect(onSelectSnapshot).toHaveBeenCalledWith(10);
    fireEvent.click(screen.getByLabelText("play snapshot 1"));
    expect(onPlaySnapshot).toHaveBeenCalledWith(10);
    fireEvent.click(screen.getByLabelText("stop snapshot 1"));
    expect(onStopSnapshot).toHaveBeenCalledWith(10);

    expect(screen.getAllByLabelText("snapshot 1 attack snapshot")[0].value).toBe("1");
    expect(screen.getAllByLabelText("snapshot 1 attack offset")[0].value).toBe("0.000");
    expect(screen.getAllByLabelText("snapshot 1 release offset")[0].value).toBe("1.000");
    const cueNumbers = [...container.querySelectorAll(".sequencer-event__cue-number")].map(
      (node) => node.textContent,
    );
    expect(cueNumbers).toEqual(["1", "2", "3"]);
    expect(screen.getByText("Offset")).not.toBeNull();
    expect(screen.getByLabelText("bar 1 position").value).toBe("1");
    expect(screen.getByLabelText("bar 2 position").value).toBe("2");
    expect(screen.getAllByText("MIDI¢").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("show expression controls")).not.toBeNull();
    expect(screen.getAllByLabelText("snapshot 1 attack midicents")[0].value).toBe("81.000");
    expect(screen.getAllByLabelText("snapshot 1 release midicents")[0].value).toBe("81.000");
    expect(screen.getAllByLabelText("snapshot 1 attack frequency")[0].value).toBe("880.0");
    for (const [field, mode] of [["snapshot", "numeric"], ["offset", "decimal"], ["frequency", "decimal"], ["name", "text"]]) {
      expect(screen.getAllByLabelText("snapshot 1 attack " + field)[0].inputMode).toBe(mode);
    }
    expect(screen.getAllByLabelText("snapshot 1 release frequency")[0].value).toBe("880.0");
    expect(screen.getAllByLabelText("snapshot 1 attack name").map((node) => node.value)).toContain(
      "A",
    );
    expect(screen.getAllByLabelText("snapshot 1 release name").map((node) => node.value)).toContain(
      "F",
    );
    expect(screen.getAllByLabelText("snapshot 1 attack bar")[0].value).toBe("1");
    expect(screen.getAllByLabelText("snapshot 1 attack beat")[0].value).toBe("1");
    expect(screen.getAllByLabelText("snapshot 1 attack beat fraction numerator")[0].value).toBe(
      "0",
    );
    expect(screen.getAllByLabelText("snapshot 1 attack beat fraction denominator")[0].value).toBe(
      "1",
    );
    expect(screen.getByLabelText("bar 1 beats per bar").value).toBe("4");
    expect(screen.getByLabelText("bar 1 beat unit").value).toBe("4");
    expect(screen.getAllByText("on")).toHaveLength(2);
    expect(screen.getAllByText("off")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("play cue 1"));
    expect(onPlayCue).toHaveBeenCalledWith(0, { deferUi: true });

    fireEvent.click(screen.getByLabelText("show expression controls"));
    expect(screen.getByLabelText("show bar-relative timing")).not.toBeNull();

    /*fireEvent.click(screen.getByText("2 notes"));
    expect(container.querySelector(".sequencer-events-grid")).toBeNull();*/

    fireEvent.click(screen.getByText("2 notes"));

    fireEvent.click(container.querySelectorAll(".sequencer-event-row")[1]);
    expect(onSelectMarker).toHaveBeenCalledWith(10, 0.5);

    const offset = screen.getAllByLabelText("snapshot 1 attack offset")[0];
    offset.focus();
    fireEvent.input(offset, { target: { value: "0,250000" } });
    const sign = offset.parentElement.querySelector(".sequence-sign");
    fireEvent.click(sign);
    expect(offset.value).toBe("-0.250000");
    expect(document.activeElement).toBe(offset);
    fireEvent.click(sign);
    expect(offset.value).toBe("0.250000");
    fireEvent.click(screen.getAllByLabelText("commit snapshot 1 attack sequence placement")[0]);
    expect(onUpdateSnapshot).toHaveBeenCalledWith(10, {
      notes: [
        expect.objectContaining({ id: "a", start: 0.25, end: 1 }),
        expect.objectContaining({ id: "b", start: 0.5, end: 1 }),
      ],
    });

    fireEvent.input(screen.getAllByLabelText("snapshot 1 release offset")[0], {
      currentTarget: { value: "1.250000" },
      target: { value: "1.250000" },
    });
    fireEvent.click(screen.getAllByLabelText("commit snapshot 1 release sequence placement")[0]);
    expect(onUpdateSnapshot).toHaveBeenCalledWith(10, {
      notes: [
        expect.objectContaining({ id: "a", start: 0, end: 1.25 }),
        expect.objectContaining({ id: "b", start: 0.5, end: 1 }),
      ],
    });

    fireEvent.input(screen.getByLabelText("snapshot 1 description"), {
      currentTarget: { value: "Edited" },
      target: { value: "Edited" },
    });
    expect(onUpdateSnapshot).toHaveBeenCalledWith(10, { description: "Edited" });

    fireEvent.click(screen.getByLabelText("reset snapshot 1 description"));
    expect(onResetSnapshotDescription).toHaveBeenCalledWith(10);
  });

  it("lights only currently sounding attack rows during cue playback", () => {
    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A, F",
            notes: [
              {
                id: "a",
                midicents: 81,
                displayLabel: "A",
                start: 0,
                end: 1.25,
              },
              {
                id: "b",
                midicents: 76,
                displayLabel: "F",
                start: 0.5,
                end: 1,
              },
            ],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        tempi={[]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={10}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 1, stopped: false }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const kindCells = [...container.querySelectorAll(".sequencer-event__kind")].map((node) =>
      node.classList.contains("sequencer-event__kind--active"),
    );
    expect(kindCells).toEqual([true, true, false, false]);
  });

  it("moves an event to another snapshot when its snapshot number is committed", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 82,
          length: 1,
          description: "Earlier",
          notes: [],
        },
        {
          id: 83,
          length: 1,
          description: "Later",
          notes: [
            {
              id: "a",
              midicents: 81,
              start: 0.5,
              end: 1,
            },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={83}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 1, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    expect(screen.getByLabelText("snapshot 2 attack snapshot").value).toBe("2");
    expect(screen.getByLabelText("snapshot 2 attack offset").value).toBe("0.500");

    fireEvent.input(screen.getByLabelText("snapshot 2 attack snapshot"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    fireEvent.focus(screen.getByLabelText("snapshot 2 attack offset"));
    expect(screen.getByLabelText("snapshot 2 attack offset").value).toBe("1.500000");
    fireEvent.input(screen.getByLabelText("snapshot 2 attack offset"), {
      currentTarget: { value: "1.250000" },
      target: { value: "1.250000" },
    });
    expect(screen.getByLabelText("snapshot 2 attack snapshot").value).toBe("1");
    fireEvent.click(screen.getByLabelText("commit snapshot 2 attack sequence placement"));

    expect(screen.queryByLabelText("snapshot 2 attack snapshot")).toBeNull();
    expect(screen.getByLabelText("snapshot 1 attack snapshot").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 attack offset").value).toBe("1.250");
  });

  it("moves an anonymous captured event to another snapshot without duplicating it", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 82,
          length: 1,
          description: "Earlier",
          notes: [],
        },
        {
          id: 83,
          length: 1,
          description: "Later",
          notes: [
            {
              midicents: 81,
              start: 0.5,
              end: 1,
            },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={83}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 1, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    fireEvent.input(screen.getByLabelText("snapshot 2 attack snapshot"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    fireEvent.click(screen.getByLabelText("commit snapshot 2 attack sequence placement"));

    expect(screen.queryByLabelText("snapshot 2 attack snapshot")).toBeNull();
    expect(screen.getByLabelText("snapshot 1 attack snapshot").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 attack offset").value).toBe("1.500");
    expect(screen.getAllByText("on")).toHaveLength(1);
  });

  it("does not mark the name as edited when MIDI¢ is focused and blurred unchanged", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [
            {
              id: "a",
              midicents: 69.1234567,
              displayLabel: "A",
              start: 0,
              end: 1,
            },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onDuplicateSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    const midicentsInput = screen.getAllByLabelText("snapshot 1 attack midicents")[0];
    fireEvent.focus(midicentsInput);
    fireEvent.blur(midicentsInput, {
      currentTarget: { value: "69.123457" },
      target: { value: "69.123457" },
    });

    expect(screen.queryByText("edited")).toBeNull();
    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("A");
  });

  it("commits a focused position edit before cue stepping", async () => {
    const onUpdateSnapshot = vi.fn();
    const onStepSequenceMarker = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 81,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={onStepSequenceMarker}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const attackPosition = screen.getByLabelText("snapshot 1 attack offset");
    attackPosition.focus();
    expect(document.activeElement).toBe(attackPosition);
    fireEvent.input(attackPosition, {
      currentTarget: { value: "0.250000" },
      target: { value: "0.250000" },
    });

    fireEvent.click(await screen.findByLabelText("commit snapshot 1 attack sequence placement"));
    fireEvent.click(screen.getByLabelText("next sequence marker"));

    expect(onUpdateSnapshot).toHaveBeenCalledWith(10, {
      notes: [expect.objectContaining({ id: "a", start: 0.25, end: 1 })],
    });
  });

  it("clears all snapshots from the snapshot section after confirmation", () => {
    const onDeleteAllSnapshots = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onDeleteAllSnapshots={onDeleteAllSnapshots}
        onMoveSnapshot={vi.fn()}
        onDuplicateSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText("Clear All"));
    expect(screen.getByText("Clear all snapshots?")).not.toBeNull();

    fireEvent.click(screen.getByText("Yes, clear"));
    expect(onDeleteAllSnapshots).toHaveBeenCalledTimes(1);
  });

  it("does not clear snapshot or cue selection by re-dispatching bar selection", () => {
    const onSelectSequenceBar = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 71, start: 0.5, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 4, denominator: 4 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={null}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={onSelectSequenceBar}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onJumpSequenceSnapshot={vi.fn()}
        onJumpSequenceCue={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("next snapshot target"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    expect(onSelectSequenceBar).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("next cue target"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    expect(onSelectSequenceBar).not.toHaveBeenCalled();
  });

  it("commits bar-relative timing edits back into absolute event positions", () => {
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 81,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 4, denominator: 4 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const beatInput = screen.getByLabelText("snapshot 1 attack beat");
    const numInput = screen.getByLabelText("snapshot 1 attack beat fraction numerator");
    const denInput = screen.getByLabelText("snapshot 1 attack beat fraction denominator");
    fireEvent.input(beatInput, { currentTarget: { value: "2" }, target: { value: "2" } });
    fireEvent.input(numInput, { currentTarget: { value: "1" }, target: { value: "1" } });
    fireEvent.input(denInput, { currentTarget: { value: "4" }, target: { value: "4" } });
    fireEvent.click(screen.getByLabelText("commit snapshot 1 attack bar-relative timing"));

    expect(onUpdateSnapshot).toHaveBeenLastCalledWith(10, {
      notes: [expect.objectContaining({ id: "a", start: 0.3125, end: 1 })],
    });
  });

  it("commits the latest release draft when a note-off is pushed into the next bar", () => {
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 81,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 3, denominator: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    fireEvent.input(screen.getByLabelText("snapshot 1 release bar"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getByLabelText("snapshot 1 release beat"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getByLabelText("snapshot 1 release beat fraction numerator"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    fireEvent.input(screen.getByLabelText("snapshot 1 release beat fraction denominator"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.click(screen.getByLabelText("commit snapshot 1 release bar-relative timing"));

    expect(onUpdateSnapshot).toHaveBeenLastCalledWith(10, {
      notes: [expect.objectContaining({ id: "a", end: 1.5, endFractionDenominator: 2 })],
    });
  });

  it("preserves a user-edited equivalent denominator like 2/6 after commit and rerender", async () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [
            {
              id: "a",
              midicents: 81,
              start: 0.083333,
              end: 1,
              startFractionDenominator: 3,
            },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    expect(screen.getByLabelText("snapshot 1 attack beat fraction numerator").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 attack beat fraction denominator").value).toBe("3");

    fireEvent.input(screen.getByLabelText("snapshot 1 attack beat fraction numerator"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getByLabelText("snapshot 1 attack beat fraction denominator"), {
      currentTarget: { value: "6" },
      target: { value: "6" },
    });
    fireEvent.click(screen.getByLabelText("commit snapshot 1 attack bar-relative timing"));

    await waitFor(() => {
      expect(screen.getByLabelText("snapshot 1 attack beat fraction numerator").value).toBe("2");
      expect(screen.getByLabelText("snapshot 1 attack beat fraction denominator").value).toBe("6");
    });
  });

  it("records a derived post-commit diagnostic for numeric snapshot ids", async () => {
    localStorage.setItem("hexatone_debug_sequencer_crash", "true");
    sessionStorage.removeItem(SEQUENCER_CRASH_DIAGNOSTICS_STORAGE_KEY);

    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [
            {
              id: "a",
              midicents: 81,
              start: 0,
              end: 1,
            },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[
            { id: 1, position: 1, numerator: 4, denominator: 4 },
            { id: 2, position: 2, numerator: 4, denominator: 4 },
          ]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    fireEvent.input(screen.getByLabelText("snapshot 1 attack beat"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getByLabelText("snapshot 1 attack beat fraction numerator"), {
      currentTarget: { value: "1" },
      target: { value: "1" },
    });
    fireEvent.input(screen.getByLabelText("snapshot 1 attack beat fraction denominator"), {
      currentTarget: { value: "4" },
      target: { value: "4" },
    });
    fireEvent.click(screen.getByLabelText("commit snapshot 1 attack bar-relative timing"));

    await waitFor(() => {
      const persisted = loadPersistedSequencerCrashDiagnostics();
      const derivedEntry =
        [...(persisted?.state?.entries ?? [])]
          .reverse()
          .find((entry) => entry?.type === "event-derived-post-commit") ?? null;
      expect(derivedEntry).not.toBeNull();
      expect(derivedEntry?.context).toMatchObject({
        snapshotId: "10",
        commitKind: "event-bar-relative",
        noteId: "a",
        resolvedNoteId: "a",
        eventAbsoluteTime: 1.3125,
        derivedBarNumber: 1,
        derivedBeat: 2,
        derivedNumerator: 1,
        derivedDenominator: 4,
      });
      expect(derivedEntry?.context?.transactionId).toMatch(/^event-bar-relative:/);
      expect(
        (persisted?.state?.entries ?? []).filter(
          (entry) =>
            entry?.type === "event-derived-post-commit" &&
            entry?.context?.transactionId === derivedEntry?.context?.transactionId,
        ),
      ).toHaveLength(1);
    });

    localStorage.removeItem("hexatone_debug_sequencer_crash");
    sessionStorage.removeItem(SEQUENCER_CRASH_DIAGNOSTICS_STORAGE_KEY);
  });

  it("shows exact note-off barlines as the end of the current bar", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 81,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 4, denominator: 4 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("snapshot 1 release bar").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 release beat").value).toBe("4");
    expect(screen.getByLabelText("snapshot 1 release beat fraction numerator").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 release beat fraction denominator").value).toBe("1");
  });

  it("commits edited bar time signatures through onUpdateBar", () => {
    const onUpdateBar = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 81, start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={onUpdateBar}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const numeratorInput = screen.getByLabelText("bar 1 beats per bar");
    const denominatorInput = screen.getByLabelText("bar 1 beat unit");

    numeratorInput.value = "3";
    fireEvent.blur(numeratorInput);
    denominatorInput.value = "8";
    fireEvent.blur(denominatorInput);

    expect(onUpdateBar).toHaveBeenCalledWith(1, { numerator: 3 });
    expect(onUpdateBar).toHaveBeenCalledWith(1, { denominator: 8 });
  });

  it("clamps bar numerators below 1 to 1 when editing a time signature", () => {
    const onUpdateBar = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 81, start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={onUpdateBar}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const numeratorInput = screen.getByLabelText("bar 1 beats per bar");
    const denominatorInput = screen.getByLabelText("bar 1 beat unit");

    numeratorInput.value = "0";
    fireEvent.blur(numeratorInput);
    denominatorInput.value = "4";
    fireEvent.blur(denominatorInput);

    expect(onUpdateBar).toHaveBeenCalledWith(1, { numerator: 1 });
    expect(onUpdateBar).toHaveBeenCalledWith(1, { denominator: 4 });
  });

  it("rerenders bar time signatures when a loaded sequence reuses the same bar ids", () => {
    const props = {
      snapshots: [
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 81, start: 0, end: 1 }],
        },
      ],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 10,
      selectedMarker: null,
      playingSnapshotId: null,
      playhead: { barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true },
      onTakeSnapshot: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence: vi.fn(),
      onStepSequenceMarker: vi.fn(),
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onDeleteBar: vi.fn(),
      onUpdateBar: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
    };

    const { rerender } = render(
      <Sequencer {...props} bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]} />,
    );

    expect(screen.getByLabelText("bar 1 beats per bar").value).toBe("4");
    expect(screen.getByLabelText("bar 1 beat unit").value).toBe("4");

    rerender(
      <Sequencer {...props} bars={[{ id: 1, position: 1, numerator: 3, denominator: 8 }]} />,
    );

    expect(screen.getByLabelText("bar 1 beats per bar").value).toBe("3");
    expect(screen.getByLabelText("bar 1 beat unit").value).toBe("8");
  });

  it("saves edited bar time signatures from the interface without requiring a separate blur step", () => {
    localStorage.clear();

    const Harness = () => {
      const [bars, setBars] = useState([
        { id: 1, position: 1, numerator: 4, denominator: 4 },
        { id: 2, position: 2, numerator: 4, denominator: 4 },
      ]);
      return (
        <Sequencer
          snapshots={[
            {
              id: 10,
              length: 1,
              description: "A",
              notes: [{ id: "a", midicents: 81, start: 0, end: 1 }],
            },
          ]}
          bars={bars}
          tempi={[]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSequenceAutoCreateBarsChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={(id, updates) => {
            setBars((prev) => prev.map((bar) => (bar.id === id ? { ...bar, ...updates } : bar)));
          }}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onDuplicateSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName="Meter Test"
          activeSequenceDescription=""
          sequenceLegato
          sequenceAutoCreateBars
        />
      );
    };

    render(<Harness />);

    const bar2Numerator = screen.getByLabelText("bar 2 beats per bar");
    const bar2Denominator = screen.getByLabelText("bar 2 beat unit");
    fireEvent.input(bar2Numerator, { currentTarget: { value: "3" }, target: { value: "3" } });
    fireEvent.input(bar2Denominator, { currentTarget: { value: "2" }, target: { value: "2" } });

    fireEvent.click(screen.getAllByText("Save")[0]);

    expect(loadUserSequences()[0].bars).toEqual([
      { id: 1, position: 1, numerator: 4, denominator: 4 },
      { id: 2, position: 2, numerator: 3, denominator: 2 },
    ]);
  });

  it("renders imported bar signatures correctly after selecting a stored sequence from a fresh state", async () => {
    window.confirm = vi.fn(() => true);
    localStorage.clear();
    localStorage.setItem(
      "hexatone_user_sequences",
      JSON.stringify([
        {
          type: "hexatone-sequence",
          version: 3,
          name: "FALL",
          description: "",
          snapshotLabelMode: "proportion",
          autoCreateBars: true,
          transport: { unit: "sequence", anchorSeconds: 0 },
          tempi: [
            { id: 1, position: 1, bpm: 58, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
          ],
          snapshots: [
            { id: 1, length: 1, description: "a", notes: [] },
            { id: 2, length: 1, description: "b", notes: [] },
            { id: 3, length: 1, description: "c", notes: [] },
            { id: 4, length: 1, description: "d", notes: [] },
            { id: 5, length: 1, description: "e", notes: [] },
          ],
          bars: [
            { id: 1, position: 1, numerator: 1, denominator: 1 },
            { id: 2, position: 2, numerator: 3, denominator: 2 },
            { id: 4, position: 4, numerator: 9, denominator: 8 },
            { id: 5, position: 5, numerator: 9, denominator: 8 },
            { id: 6, position: 6, numerator: 3, denominator: 2 },
          ],
        },
      ]),
    );

    const Harness = () => {
      const [snapshots, setSnapshots] = useState([]);
      const [bars, setBars] = useState(normalizeBarMarkers([{ id: 1, position: 1 }]));
      const [tempi, setTempi] = useState(
        normalizeTempoMarkers([{ id: 1, position: 1, bpm: 60, beatLength: 1 }]),
      );
      const [snapshotLabelMode, setSnapshotLabelMode] = useState("labels");
      const [activeSequenceName, setActiveSequenceName] = useState("");
      const [activeSequenceSavedName, setActiveSequenceSavedName] = useState("");
      const [activeSequenceDescription, setActiveSequenceDescription] = useState("");

      return (
        <Sequencer
          snapshots={snapshots}
          bars={bars}
          tempi={tempi}
          snapshotLabelMode={snapshotLabelMode}
          activeSequenceName={activeSequenceName}
          activeSequenceSavedName={activeSequenceSavedName}
          activeSequenceDescription={activeSequenceDescription}
          sequenceLegato
          sequenceAutoCreateBars
          selectedSnapshotId={null}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={(sequence) => {
            setSnapshots(sequence.snapshots ?? []);
            setBars(normalizeBarMarkers(sequence.bars ?? []));
            setTempi(normalizeTempoMarkers(sequence.tempi ?? []));
            setSnapshotLabelMode(String(sequence?.snapshotLabelMode ?? "proportion"));
            setActiveSequenceName(String(sequence?.name ?? ""));
            setActiveSequenceSavedName(String(sequence?.name ?? ""));
            setActiveSequenceDescription(String(sequence?.description ?? ""));
          }}
          onSequenceNameChange={(value) => {
            const nextName = String(value ?? "");
            const trimmed = nextName.trim();
            setActiveSequenceName(nextName);
            setActiveSequenceSavedName((current) =>
              current && current === trimmed ? current : "",
            );
          }}
          onSequenceDescriptionChange={setActiveSequenceDescription}
          onSequenceSaved={(name) => {
            const nextName = String(name ?? "").trim();
            setActiveSequenceName(nextName);
            setActiveSequenceSavedName(nextName);
          }}
          onSequenceLegatoChange={vi.fn()}
          onSequenceAutoCreateBarsChange={vi.fn()}
          onSetSnapshotLabelMode={setSnapshotLabelMode}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onDuplicateSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    fireEvent.change(screen.getByLabelText("User sequences"), {
      currentTarget: { value: "FALL" },
      target: { value: "FALL" },
    });

    await waitFor(() => {
      expect(screen.getByLabelText("bar 1 beats per bar").value).toBe("1");
      expect(screen.getByLabelText("bar 1 beat unit").value).toBe("1");
      expect(screen.getByLabelText("bar 2 beats per bar").value).toBe("3");
      expect(screen.getByLabelText("bar 2 beat unit").value).toBe("2");
    });
  });

  it("updates the visible snapshot description when the snapshot label mode changes", async () => {
    const Harness = () => {
      const [snapshotLabelMode, setSnapshotLabelMode] = useState("proportion");
      const snapshots = [
        {
          id: 1,
          length: 1,
          description: "stale",
          descriptionManual: false,
          notes: [
            { id: "a", midicents: 69, ratioText: "5/4", displayLabel: "E" },
            { id: "b", midicents: 72, ratioText: "3/2", displayLabel: "G" },
          ],
        },
      ];

      const displaySnapshots = snapshots.map((snapshot) => ({
        ...snapshot,
        description: buildSnapshotDescription(snapshot.notes, snapshotLabelMode),
      }));

      return (
        <Sequencer
          snapshots={snapshots}
          displaySnapshots={displaySnapshots}
          bars={normalizeBarMarkers([{ id: 1, position: 1 }])}
          repeats={[]}
          tempi={normalizeTempoMarkers([{ id: 1, position: 1, bpm: 60, beatLength: 1 }])}
          snapshotLabelMode={snapshotLabelMode}
          activeSequenceName="Test"
          activeSequenceSavedName=""
          activeSequenceDescription=""
          sequenceLegato
          sequenceAutoCreateBars
          selectedSnapshotId={null}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onAddEmptySnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceSaved={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSnapSequenceToCurrentTuningChange={vi.fn()}
          onSequenceAutoCreateBarsChange={vi.fn()}
          onSetSnapshotLabelMode={setSnapshotLabelMode}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onCueSequenceSnapshot={vi.fn()}
          onCueSequenceCue={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onJumpSequenceSnapshot={vi.fn()}
          onJumpSequenceCue={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onPlayTimedCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onJumpSequenceEnd={vi.fn()}
          getTimedTransportClockSeconds={() => 0}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onAddRepeat={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onDeleteRepeat={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onUpdateRepeat={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onDeleteAllSnapshots={vi.fn()}
          onClearSequence={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onDuplicateSnapshot={vi.fn()}
          onUpdateSnapshot={vi.fn()}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    const descriptionInput = screen.getByLabelText("snapshot 1 description");
    expect(descriptionInput.value).toBe("5:6");

    fireEvent.change(screen.getByLabelText("Names"), {
      currentTarget: { value: "note_names" },
      target: { value: "note_names" },
    });

    await waitFor(() => {
      expect(screen.getByLabelText("snapshot 1 description").value).toBe("E, G");
    });
  });

  it("preserves the fractional offset when the user changes beat", () => {
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 81,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 4, denominator: 4 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const beatInput = screen.getByLabelText("snapshot 1 attack beat");
    const numInput = screen.getByLabelText("snapshot 1 attack beat fraction numerator");
    const denInput = screen.getByLabelText("snapshot 1 attack beat fraction denominator");

    fireEvent.input(numInput, { currentTarget: { value: "1" }, target: { value: "1" } });
    fireEvent.input(denInput, { currentTarget: { value: "1" }, target: { value: "1" } });
    fireEvent.input(beatInput, { currentTarget: { value: "2" }, target: { value: "2" } });
    fireEvent.click(screen.getByLabelText("commit snapshot 1 attack bar-relative timing"));

    expect(onUpdateSnapshot).toHaveBeenLastCalledWith(10, {
      notes: [expect.objectContaining({ id: "a", start: 0.5, end: 1 })],
    });
  });

  it("resets beat and fraction to the start of the selected bar", () => {
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 81,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 4, denominator: 4 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const barInput = screen.getByLabelText("snapshot 1 attack bar");
    const beatInput = screen.getByLabelText("snapshot 1 attack beat");
    const numInput = screen.getByLabelText("snapshot 1 attack beat fraction numerator");
    const denInput = screen.getByLabelText("snapshot 1 attack beat fraction denominator");

    fireEvent.input(beatInput, { currentTarget: { value: "3" }, target: { value: "3" } });
    fireEvent.input(numInput, { currentTarget: { value: "1" }, target: { value: "1" } });
    fireEvent.input(denInput, { currentTarget: { value: "4" }, target: { value: "4" } });
    fireEvent.input(barInput, { currentTarget: { value: "2" }, target: { value: "2" } });
    fireEvent.click(screen.getByLabelText("commit snapshot 1 attack bar-relative timing"));

    expect(onUpdateSnapshot).toHaveBeenLastCalledWith(10, {
      notes: [expect.objectContaining({ id: "a", start: 1, end: 1 })],
    });
  });

  it("holds bar-relative edits in a draft until the user explicitly commits them", () => {
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 81,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 3, denominator: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const attackBar = screen.getByLabelText("snapshot 1 attack bar");
    const attackBeat = screen.getByLabelText("snapshot 1 attack beat");
    const attackNum = screen.getByLabelText("snapshot 1 attack beat fraction numerator");
    const attackDen = screen.getByLabelText("snapshot 1 attack beat fraction denominator");

    fireEvent.focus(attackBar);
    fireEvent.input(attackBar, { currentTarget: { value: "2" }, target: { value: "2" } });
    fireEvent.input(attackBeat, { currentTarget: { value: "3" }, target: { value: "3" } });
    fireEvent.input(attackNum, { currentTarget: { value: "0" }, target: { value: "0" } });
    fireEvent.input(attackDen, { currentTarget: { value: "1" }, target: { value: "1" } });

    expect(onUpdateSnapshot).not.toHaveBeenCalled();
    expect(attackBar.value).toBe("2");
    expect(attackBeat.value).toBe("3");

    attackBeat.focus();
    fireEvent.keyDown(attackBeat, { key: "Escape", code: "Escape" });
    expect(document.activeElement).not.toBe(attackBeat);
    expect(attackBar.value).toBe("1");
    expect(attackBeat.value).toBe("1");
    fireEvent.input(attackBar, { target: { value: "2" } });
    fireEvent.click(screen.getByLabelText("cancel snapshot 1 attack bar-relative timing"));
    expect(onUpdateSnapshot).not.toHaveBeenCalled();
    expect(screen.getByLabelText("snapshot 1 attack bar").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 attack beat").value).toBe("1");

    fireEvent.focus(screen.getByLabelText("snapshot 1 attack bar"));
    fireEvent.input(screen.getByLabelText("snapshot 1 attack bar"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getByLabelText("snapshot 1 attack beat"), {
      currentTarget: { value: "3" },
      target: { value: "3" },
    });

    fireEvent.click(screen.getByLabelText("commit snapshot 1 attack bar-relative timing"));
    expect(onUpdateSnapshot).toHaveBeenLastCalledWith(10, {
      notes: [
        expect.objectContaining({
          id: "a",
          start: 1.666667,
          end: 1.666667,
          startFractionDenominator: 1,
        }),
      ],
    });
  });

  it("keeps a bar-relative draft open within the same row and auto-commits when the user clicks another row", () => {
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              { id: "a", midicents: 81, start: 0, end: 1 },
              { id: "b", midicents: 76, start: 0.5, end: 1 },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 3, denominator: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    fireEvent.input(screen.getAllByLabelText("snapshot 1 attack bar")[0], {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getAllByLabelText("snapshot 1 attack beat")[0], {
      currentTarget: { value: "3" },
      target: { value: "3" },
    });

    fireEvent.mouseDown(screen.getAllByLabelText("snapshot 1 attack frequency")[0]);
    expect(onUpdateSnapshot).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getAllByLabelText("snapshot 1 release frequency")[0]);
    expect(onUpdateSnapshot).toHaveBeenLastCalledWith(10, {
      notes: [
        expect.objectContaining({
          id: "a",
          start: 1.666667,
          end: 1.666667,
          startFractionDenominator: 1,
        }),
        expect.objectContaining({ id: "b" }),
      ],
    });
  });

  it("rerenders cue markers when a position edit creates a new cue", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A, F",
          notes: [
            { id: "a", midicents: 81, start: 0, end: 1 },
            { id: "b", midicents: 76, start: 0, end: 1 },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    const { container } = render(<Harness />);

    expect(
      [...container.querySelectorAll(".sequencer-event__cue-number")].map(
        (node) => node.textContent,
      ),
    ).toEqual(["1", "2"]);

    const positionInputs = screen.getAllByLabelText("snapshot 1 attack offset");
    positionInputs[1].focus();
    fireEvent.input(positionInputs[1], {
      currentTarget: { value: "0.100000" },
      target: { value: "0.100000" },
    });
    fireEvent.keyDown(positionInputs[1], { key: "Escape" });
    expect(document.activeElement).not.toBe(positionInputs[1]);
    expect(screen.queryByLabelText("commit snapshot 1 attack sequence placement")).toBeNull();
    expect(screen.getAllByLabelText("snapshot 1 attack offset")[1].value).toBe("0.000");
    positionInputs[1].focus();
    fireEvent.input(positionInputs[1], { target: { value: "0.100000" } });
    fireEvent.keyDown(positionInputs[1], { key: "Enter" });

    expect(
      [...container.querySelectorAll(".sequencer-events-grid .sequencer-event__position")].map(
        (node) => node.value,
      ),
    ).toEqual(["0.000", "0.100", "1.000", "1.000"]);
    expect(
      [...container.querySelectorAll(".sequencer-event__cue-number")].map(
        (node) => node.textContent,
      ),
    ).toEqual(["1", "2", "3"]);
  });

  it("commits a position edit on Enter and regenerates cue numbering", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A, F",
          notes: [
            { id: "a", midicents: 81, start: 0, end: 1 },
            { id: "b", midicents: 76, start: 0, end: 1 },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    const { container } = render(<Harness />);

    const positionInputs = screen.getAllByLabelText("snapshot 1 attack offset");
    positionInputs[1].focus();
    expect(document.activeElement).toBe(positionInputs[1]);
    fireEvent.input(positionInputs[1], {
      currentTarget: { value: "0.100000" },
      target: { value: "0.100000" },
    });
    expect(document.activeElement).toBe(positionInputs[1]);
    expect(screen.getByLabelText("commit snapshot 1 attack sequence placement")).toBeTruthy();
    expect(screen.getByLabelText("cancel snapshot 1 attack sequence placement")).toBeTruthy();
    fireEvent.keyDown(positionInputs[1], { key: "Enter" });

    expect(
      [...container.querySelectorAll(".sequencer-events-grid .sequencer-event__position")].map(
        (node) => node.value,
      ),
    ).toEqual(["0.000", "0.100", "1.000", "1.000"]);
    expect(
      [...container.querySelectorAll(".sequencer-event__cue-number")].map(
        (node) => node.textContent,
      ),
    ).toEqual(["1", "2", "3"]);
  });

  it("commits position edits for captured snapshot notes that do not have ids", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "Captured",
          notes: [
            { midicents: 81, start: 0, end: 1, attackVelocity: 90, releaseVelocity: 30 },
            { midicents: 76, start: 0, end: 1, attackVelocity: 80, releaseVelocity: 20 },
            { midicents: 72, start: 0, end: 1, attackVelocity: 70, releaseVelocity: 10 },
          ],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    const { container } = render(<Harness />);

    const positionInputs = screen.getAllByLabelText("snapshot 1 attack offset");
    positionInputs[1].focus();
    fireEvent.input(positionInputs[1], {
      currentTarget: { value: "0.200000" },
      target: { value: "0.200000" },
    });
    fireEvent.keyDown(positionInputs[1], { key: "Enter" });

    expect(
      [...container.querySelectorAll(".sequencer-events-grid .sequencer-event__position")].map(
        (node) => node.value,
      ),
    ).toEqual(["0.000", "0.000", "0.200", "1.000", "1.000", "1.000"]);
    expect(
      [...container.querySelectorAll(".sequencer-event__cue-number")].map(
        (node) => node.textContent,
      ),
    ).toEqual(["1", "2", "3"]);
  });

  it("deletes an event by removing its owning note", () => {
    const onUpdateSnapshot = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A, F",
            notes: [
              { id: "a", midicents: 81, start: 0, end: 1 },
              { id: "b", midicents: 76, start: 0, end: 1 },
            ],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={onUpdateSnapshot}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    fireEvent.click(screen.getAllByLabelText("delete snapshot 1 attack event")[0]);

    expect(onUpdateSnapshot).toHaveBeenCalledWith(10, {
      notes: [expect.objectContaining({ id: "b" })],
    });
  });

  it("moves an event note into another snapshot by dragging", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 81, start: 0.25, end: 1 }],
        },
        {
          id: 20,
          length: 1,
          description: "B",
          notes: [{ id: "b", midicents: 76, start: 0, end: 1 }],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[
            { id: 1, position: 1 },
            { id: 2, position: 2 },
          ]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    const dataTransfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: vi.fn(),
      getData: vi.fn(),
    };
    const dragHandle = screen.getAllByLabelText("drag snapshot 1 attack event")[0];
    const dropTarget = screen.getByLabelText("snapshot 2 description").closest(".sequencer-item");

    fireEvent.dragStart(dragHandle, { dataTransfer });
    fireEvent.dragEnter(dropTarget, { dataTransfer });
    fireEvent.dragOver(dropTarget, { dataTransfer });
    fireEvent.drop(dropTarget, { dataTransfer });

    expect(
      screen.getAllByLabelText("snapshot 2 attack snapshot").map((node) => node.value),
    ).toContain("2");
    expect(
      screen.getAllByLabelText("snapshot 2 attack offset").map((node) => node.value),
    ).toContain("-0.750");
  });

  it("duplicates an event note into another snapshot on option-drag", () => {
    const Harness = () => {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 81, start: 0.25, end: 1 }],
        },
        {
          id: 20,
          length: 1,
          description: "B",
          notes: [{ id: "b", midicents: 76, start: 0, end: 1 }],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[
            { id: 1, position: 1 },
            { id: 2, position: 2 },
          ]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onDeleteBar={vi.fn()}
          onUpdateBar={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, updates) => {
            setSnapshots((prev) =>
              prev.map((snapshot) => (snapshot.id === id ? { ...snapshot, ...updates } : snapshot)),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
        />
      );
    };

    render(<Harness />);

    const dataTransfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: vi.fn(),
      getData: vi.fn(),
    };
    const dragHandle = screen.getAllByLabelText("drag snapshot 1 attack event")[0];
    const dropTarget = screen.getByLabelText("snapshot 2 description").closest(".sequencer-item");

    fireEvent.dragStart(dragHandle, { dataTransfer, altKey: true });
    fireEvent.dragEnter(dropTarget, { dataTransfer, altKey: true });
    fireEvent.dragOver(dropTarget, { dataTransfer, altKey: true });
    fireEvent.drop(dropTarget, { dataTransfer, altKey: true });

    expect(screen.getAllByLabelText("snapshot 2 attack snapshot")).toHaveLength(2);
    expect(
      screen.getAllByLabelText("snapshot 2 attack offset").map((node) => node.value),
    ).toContain("-0.750");
  });

  it("queues the first snapshot and cue again at the terminal sequence end slot", () => {
    const onJumpSequenceSnapshot = vi.fn();
    const onResetSequencePlayhead = vi.fn();
    const onJumpSequenceCue = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              {
                id: "a",
                midicents: 69,
                start: 0,
                end: 1,
              },
            ],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 1, markerIndex: 1, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onJumpSequenceSnapshot={onJumpSequenceSnapshot}
        onJumpSequenceCue={onJumpSequenceCue}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={onResetSequencePlayhead}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const snapshotTargetSelect = screen.getByLabelText("next snapshot target");
    const cueTargetSelect = screen.getByLabelText("next cue target");
    expect(
      Array.from(snapshotTargetSelect.querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["1", "(end)"]);
    expect(
      Array.from(cueTargetSelect.querySelectorAll("option")).map((option) => option.textContent),
    ).toEqual(["1", "2", "(end)"]);
    expect(snapshotTargetSelect.value).toBe("__end__");
    expect(cueTargetSelect.value).toBe("__end__");
    expect(screen.getByLabelText("next sequence step").disabled).toBe(false);
    expect(screen.getByLabelText("next sequence marker").disabled).toBe(false);

    fireEvent.click(screen.getByLabelText("stop timed transport"));
    expect(onResetSequencePlayhead).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText("stop sequence playback"));
    expect(onResetSequencePlayhead).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByLabelText("next sequence step"));
    expect(onJumpSequenceSnapshot).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByLabelText("next sequence marker"));
    expect(onJumpSequenceCue).toHaveBeenCalledWith(0);
  });

  it("keeps both Previous buttons enabled on item 1 until explicit pre-start", () => {
    const onStepSequence = vi.fn();
    const onStepSequenceMarker = vi.fn();
    const commonProps = {
      snapshots: [
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
        },
      ],
      bars: [{ id: 1, position: 1 }],
      snapshotLabelMode: "labels",
      selectedSnapshotId: 10,
      selectedMarker: null,
      playingSnapshotId: 10,
      onTakeSnapshot: vi.fn(),
      onSetSnapshotLabelMode: vi.fn(),
      onSelectSnapshot: vi.fn(),
      onSelectMarker: vi.fn(),
      onPlaySnapshot: vi.fn(),
      onStopSnapshot: vi.fn(),
      onSelectSequenceBar: vi.fn(),
      onStepSequence,
      onStepSequenceMarker,
      onPlaySequence: vi.fn(),
      onPlayCue: vi.fn(),
      onResetSequencePlayhead: vi.fn(),
      onAddBar: vi.fn(),
      onDeleteBar: vi.fn(),
      onUpdateBar: vi.fn(),
      onMoveBar: vi.fn(),
      onDeleteSnapshot: vi.fn(),
      onMoveSnapshot: vi.fn(),
      onUpdateSnapshot: vi.fn(),
      onResetSnapshotDescription: vi.fn(),
    };

    const { rerender } = render(
      <Sequencer
        {...commonProps}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 0, stopped: false }}
      />,
    );

    const previousSnapshot = screen.getByLabelText("previous sequence step");
    const previousCue = screen.getByLabelText("previous sequence marker");
    expect(previousSnapshot.disabled).toBe(false);
    expect(previousCue.disabled).toBe(false);
    fireEvent.click(previousSnapshot);
    fireEvent.click(previousCue);
    expect(onStepSequence).toHaveBeenCalledWith(-1);
    expect(onStepSequenceMarker).toHaveBeenCalledWith(-1);

    rerender(
      <Sequencer
        {...commonProps}
        selectedSnapshotId={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, preStart: true, stopped: true }}
      />,
    );
    expect(screen.getByLabelText("previous sequence step").disabled).toBe(true);
    expect(screen.getByLabelText("previous sequence marker").disabled).toBe(true);
  });

  it("shows the next snapshot and cue in brackets when a bar is selected", () => {
    const onStepSequence = vi.fn();
    const onStepSequenceMarker = vi.fn();
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 71, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={null}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 1, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={onStepSequence}
        onStepSequenceMarker={onStepSequenceMarker}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const snapshotTargetSelect = screen.getByLabelText("next snapshot target");
    const cueTargetSelect = screen.getByLabelText("next cue target");
    expect(
      Array.from(snapshotTargetSelect.querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["1", "(2)"]);
    expect(
      Array.from(cueTargetSelect.querySelectorAll("option")).map((option) => option.textContent),
    ).toEqual(["1", "(2)", "3"]);
    expect(snapshotTargetSelect.value).toBe("1");
    expect(cueTargetSelect.value).toBe("1");
    expect(screen.getByLabelText("previous sequence step").disabled).toBe(false);
    expect(screen.getByLabelText("previous sequence marker").disabled).toBe(false);

    fireEvent.click(screen.getByLabelText("previous sequence step"));
    fireEvent.click(screen.getByLabelText("next sequence step"));
    expect(onStepSequence.mock.calls.map(([direction]) => direction)).toEqual([-1, 1]);

    fireEvent.click(screen.getByLabelText("previous sequence marker"));
    fireEvent.click(screen.getByLabelText("next sequence marker"));
    expect(onStepSequenceMarker.mock.calls.map(([direction]) => direction)).toEqual([-1, 1]);
  });

  it("shows the selected snapshot and its first cue in brackets when a snapshot is selected", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 71, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={null}
        pendingTransportSelection={{ snapshotIndex: 1, cueIndex: 1 }}
        playingSnapshotId={null}
        playhead={{ barIndex: 1, stepIndex: 1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const snapshotTargetSelect = screen.getByLabelText("next snapshot target");
    const cueTargetSelect = screen.getByLabelText("next cue target");
    expect(
      Array.from(snapshotTargetSelect.querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["1", "(2)"]);
    expect(
      Array.from(cueTargetSelect.querySelectorAll("option")).map((option) => option.textContent),
    ).toEqual(["1", "(2)", "3"]);
    expect(snapshotTargetSelect.value).toBe("1");
    expect(cueTargetSelect.value).toBe("1");
  });

  it("shows the selected snapshot in brackets even when the playhead remains off", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 71, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={null}
        pendingTransportSelection={{ snapshotIndex: 1, cueIndex: 1 }}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const snapshotTargetSelect = screen.getByLabelText("next snapshot target");
    expect(
      Array.from(snapshotTargetSelect.querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["1", "(2)"]);
    expect(snapshotTargetSelect.value).toBe("1");
  });

  it("keeps the containing snapshot and selected cue bracketed when a cue is armed", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 71, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={11}
        selectedMarker={2}
        pendingTransportSelection={{ snapshotIndex: 1, cueIndex: 1 }}
        playingSnapshotId={null}
        playhead={{ barIndex: 1, stepIndex: 1, markerIndex: 1, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const snapshotTargetSelect = screen.getByLabelText("next snapshot target");
    const cueTargetSelect = screen.getByLabelText("next cue target");
    expect(
      Array.from(snapshotTargetSelect.querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["1", "(2)"]);
    expect(
      Array.from(cueTargetSelect.querySelectorAll("option")).map((option) => option.textContent),
    ).toEqual(["1", "(2)", "3"]);
    expect(snapshotTargetSelect.value).toBe("1");
    expect(cueTargetSelect.value).toBe("1");
  });

  it("uses the selected range for paired markers and warns about incomplete repeat signs", () => {
    const onAddMarkerSpan = vi.fn();
    render(<Sequencer snapshots={[1, 2, 3].map(id => ({ id, notes: [] }))} bars={[]} tempi={[]}
      repeats={[{ id: 1, kind: "start", position: 3 }]} onAddMarkerSpan={onAddMarkerSpan} />);
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "2" } });
    fireEvent.input(screen.getByLabelText("Repeat end"), { target: { value: "3" } });
    fireEvent.click(screen.getByText("Add Repeat"));
    expect(onAddMarkerSpan).toHaveBeenCalledWith("repeat", { start: 1, end: 3, count: 2 });
    fireEvent.click(screen.getByLabelText("Gradual Transition to"));
    const until = screen.getByLabelText("target tempo position");
    expect(until.value).toBe("1.000000");
    expect(until.classList.contains("sequencer-bars-add__position--hint")).toBe(true);
    expect(screen.getByText("Add Tempo").disabled).toBe(false);
    fireEvent.input(screen.getByLabelText("new tempo position"), { target: { value: "1,25" } });
    expect(until.value).toBe("1.25");
    fireEvent.input(until, { target: { value: "2.5" } });
    fireEvent.input(until, { target: { value: "" } });
    expect(until.value).toBe("1.25");
    fireEvent.input(until, { target: { value: "2.75" } });
    fireEvent.input(screen.getByLabelText("target tempo beat denominator"), { target: { value: "8" } });
    fireEvent.input(screen.getByLabelText("target tempo bpm"), { target: { value: "135" } });
    fireEvent.click(screen.getByText("Add Ramp"));
    expect(onAddMarkerSpan).toHaveBeenCalledWith("tempo", expect.objectContaining({ start: 1.25, end: 2.75, target: 135, beatDenominator: 4, targetBeatDenominator: 8 }));
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "3" } });
    fireEvent.click(screen.getByLabelText("Repeats"));
    expect(screen.getByText("Skipping incomplete repeat signs at 3.")).toBeTruthy();
  });

  it("adds a bar at the requested position", () => {
    const onAddBar = vi.fn();
    const move = vi.fn();

    render(
      <Sequencer
        snapshots={[{ id: 1, notes: [] }, { id: 2, notes: [] }]}
        bars={[{ id: 1, position: 1 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={null}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: -1, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={onAddBar}
        onMoveSnapshotRange={move}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    fireEvent.input(screen.getByLabelText("new bar position"), {
      currentTarget: { value: "2.5" },
      target: { value: "2.5" },
    });
    fireEvent.input(screen.getByLabelText("new bar numerator"), {
      currentTarget: { value: "3" },
      target: { value: "3" },
    });
    fireEvent.input(screen.getByLabelText("new bar denominator"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.click(screen.getByText("Add Bar"));
    expect(onAddBar).toHaveBeenCalledWith(2, 3, 2);

    const rangeEditor = screen.getByLabelText("Reset Note Offsets").closest("div");
    const addBars = screen.getByLabelText("Add Bars Before Snapshots");
    expect(rangeEditor.contains(addBars)).toBe(true);
    expect(rangeEditor.contains(screen.getByLabelText("range bar numerator"))).toBe(true);
    fireEvent.input(screen.getByLabelText("range bar numerator"), { target: { value: "5" } });
    fireEvent.input(screen.getByLabelText("range bar denominator"), { target: { value: "8" } });
    fireEvent.input(screen.getByLabelText("copy snapshot range end"), { target: { value: "2" } });
    fireEvent.click(addBars);
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply Changes in Place" }));
    expect(move).toHaveBeenCalledWith(expect.objectContaining({
      startPosition: 1, endPosition: 2, addMeter: { numerator: 5, denominator: 8 },
    }), 1);
  });

  it("renders non-integer bars inside the expanded snapshot event flow", () => {
    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              { id: "a", midicents: 69, start: 0, end: 1 },
              { id: "b", midicents: 72, start: 0.75, end: 1 },
            ],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 1.5 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    expect(screen.getByLabelText("bar 1 position").value).toBe("1");
    expect(screen.getByLabelText("bar 2 position").value).toBe("2");

    const expandedTimes = [
      ...container.querySelectorAll(".sequencer-events-grid .sequencer-event__position"),
    ].map((node) => node.value);
    expect(expandedTimes).toEqual(["0.000", "0.750", "1.000", "1.000", "2"]);
  });

  it("defaults the next bar controls to the end of the sequence and inherits the previous meter", () => {
    render(
      <Sequencer
        snapshots={[
          { id: 1, length: 1, description: "A", notes: [] },
          { id: 2, length: 1, description: "B", notes: [] },
          { id: 3, length: 1, description: "C", notes: [] },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 3, denominator: 2 },
          { id: 2, position: 3, numerator: 7, denominator: 8 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={1}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("new bar position").value).toBe("4");
    const positionInput = screen.getByLabelText("new bar position");
    const numeratorInput = screen.getByLabelText("new bar numerator");
    const denominatorInput = screen.getByLabelText("new bar denominator");
    expect(numeratorInput.value).toBe("7");
    expect(denominatorInput.value).toBe("8");
    expect(numeratorInput.className).toContain("sequencer-bars-add__position--hint");
    expect(denominatorInput.className).toContain("sequencer-bars-add__position--hint");

    fireEvent.input(positionInput, { target: { value: "2" } });
    expect(numeratorInput.value).toBe("3");
    expect(denominatorInput.value).toBe("2");

    fireEvent.input(numeratorInput, { target: { value: "5" } });
    fireEvent.input(denominatorInput, { target: { value: "16" } });
    fireEvent.input(positionInput, { target: { value: "4" } });
    expect(numeratorInput.value).toBe("5");
    expect(denominatorInput.value).toBe("16");
    expect(numeratorInput.className).not.toContain("sequencer-bars-add__position--hint");
    expect(denominatorInput.className).not.toContain("sequencer-bars-add__position--hint");
  });

  it("advances the next bar defaults after an explicit last bar beyond the snapshot end", () => {
    render(
      <Sequencer
        snapshots={[
          { id: 1, length: 1, description: "A", notes: [] },
          { id: 2, length: 1, description: "B", notes: [] },
          { id: 3, length: 1, description: "C", notes: [] },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 5, numerator: 7, denominator: 8 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={1}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("new bar position").value).toBe("6");
    expect(screen.getByLabelText("new bar numerator").value).toBe("7");
    expect(screen.getByLabelText("new bar denominator").value).toBe("8");
  });

  it("keeps a manually typed end-position bar value active until the bar is created, then restores the next suggested hint", () => {
    const onAddBar = vi.fn();

    render(
      <Sequencer
        snapshots={[
          { id: 1, length: 1, description: "A", notes: [] },
          { id: 2, length: 1, description: "B", notes: [] },
          { id: 3, length: 1, description: "C", notes: [] },
        ]}
        bars={[{ id: 1, position: 1, numerator: 4, denominator: 4 }]}
        snapshotLabelMode="labels"
        selectedSnapshotId={1}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={onAddBar}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
      />,
    );

    const positionInput = screen.getByLabelText("new bar position");
    expect(positionInput.value).toBe("4");
    expect(positionInput.className).toContain("sequencer-bars-add__position--hint");

    fireEvent.input(positionInput, { target: { value: "4" } });
    expect(positionInput.value).toBe("4");
    expect(positionInput.className).not.toContain("sequencer-bars-add__position--hint");

    fireEvent.click(screen.getByText("Add Bar"));
    expect(onAddBar).toHaveBeenCalledWith(4, 4, 4);
    expect(positionInput.value).toBe("4");
    expect(positionInput.className).toContain("sequencer-bars-add__position--hint");
  });

  it("wraps mid-snapshot tempo rows in the structural bar wrapper inside the expanded event flow", () => {
    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [
              { id: "a", midicents: 69, start: 0, end: 1 },
              { id: "b", midicents: 72, start: 0.75, end: 1 },
            ],
          },
        ]}
        bars={[{ id: 1, position: 1 }]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatLength: 1 },
          { id: 2, position: 1.5, bpm: 72, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    expect(
      container.querySelector(
        ".sequencer-events-grid__body .sequencer-item--bar .sequencer-tempo-row",
      ),
    ).not.toBeNull();
  });

  it("holds tempo bar-relative edits in a draft until the user explicitly commits them", () => {
    const onUpdateTempo = vi.fn();

    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1, numerator: 4, denominator: 4 },
          { id: 2, position: 2, numerator: 3, denominator: 2 },
        ]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={onUpdateTempo}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    const tempoBar = screen.getByLabelText("tempo bar");
    const tempoBeat = screen.getByLabelText("tempo beat");

    fireEvent.input(tempoBar, { currentTarget: { value: "2" }, target: { value: "2" } });
    fireEvent.input(tempoBeat, { currentTarget: { value: "3" }, target: { value: "3" } });

    expect(onUpdateTempo).not.toHaveBeenCalled();
    expect(screen.getByLabelText("tempo bar").value).toBe("2");
    expect(screen.getByLabelText("tempo beat").value).toBe("3");

    fireEvent.click(screen.getByLabelText("cancel tempo bar-relative timing"));
    expect(onUpdateTempo).not.toHaveBeenCalled();
    expect(screen.getByLabelText("tempo bar").value).toBe("1");
    expect(screen.getByLabelText("tempo beat").value).toBe("1");

    fireEvent.input(screen.getByLabelText("tempo bar"), {
      currentTarget: { value: "2" },
      target: { value: "2" },
    });
    fireEvent.input(screen.getByLabelText("tempo beat"), {
      currentTarget: { value: "3" },
      target: { value: "3" },
    });

    fireEvent.click(screen.getByLabelText("commit tempo bar-relative timing"));
    expect(onUpdateTempo).toHaveBeenLastCalledWith(1, { position: 2.666667 });
  });

  it("normalizes legacy 0/1 bars to ordinary editable beat-1 timing fields", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
        ]}
        bars={[{ id: 1, position: 1, numerator: 0, denominator: 1 }]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatNumerator: 1, beatDenominator: 4, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    expect(screen.getByLabelText("snapshot 1 attack beat").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 attack beat fraction numerator").value).toBe("0");
    expect(screen.getByLabelText("snapshot 1 attack beat fraction denominator").value).toBe("1");
    expect(screen.getByLabelText("snapshot 1 attack beat").disabled).toBe(false);
    expect(screen.getByLabelText("snapshot 1 attack beat fraction numerator").disabled).toBe(false);
    expect(screen.getByLabelText("snapshot 1 attack beat fraction denominator").disabled).toBe(
      false,
    );
    expect(screen.getByLabelText("tempo beat").value).toBe("1");
    expect(screen.getByLabelText("tempo beat fraction numerator").value).toBe("0");
    expect(screen.getByLabelText("tempo beat fraction denominator").value).toBe("1");
    expect(screen.getByLabelText("tempo beat").disabled).toBe(false);
    expect(screen.getByLabelText("tempo beat fraction numerator").disabled).toBe(false);
    expect(screen.getByLabelText("tempo beat fraction denominator").disabled).toBe(false);
  });

  it("renders a whole-position bar inside the expanded snapshot flow ahead of the coincident note event", () => {
    const { container } = render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 1, end: 1 }],
          },
          {
            id: 11,
            length: 1,
            description: "B",
            notes: [{ id: "b", midicents: 72, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onDeleteBar={vi.fn()}
        onUpdateBar={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    const body = container.querySelector(".sequencer-events-grid__body");
    expect(body.children[0].querySelector(".sequencer-bar-row")).not.toBeNull();
    expect(body.children[1].classList.contains("sequencer-event-row")).toBe(true);
  });

  it("hides delete buttons for the always-on anchor bar and tempo marker", () => {
    render(
      <Sequencer
        snapshots={[
          {
            id: 10,
            length: 1,
            description: "A",
            notes: [{ id: "a", midicents: 69, start: 0, end: 1 }],
          },
        ]}
        bars={[
          { id: 1, position: 1 },
          { id: 2, position: 2 },
        ]}
        tempi={[
          { id: 1, position: 1, bpm: 60, beatLength: 1 },
          { id: 2, position: 2, bpm: 72, beatLength: 1 },
        ]}
        snapshotLabelMode="labels"
        selectedSnapshotId={10}
        selectedMarker={null}
        playingSnapshotId={null}
        playhead={{ barIndex: 0, stepIndex: 0, markerIndex: null, stopped: true }}
        onTakeSnapshot={vi.fn()}
        onLoadSequence={vi.fn()}
        onSequenceNameChange={vi.fn()}
        onSequenceDescriptionChange={vi.fn()}
        onSequenceLegatoChange={vi.fn()}
        onSetSnapshotLabelMode={vi.fn()}
        onSelectSnapshot={vi.fn()}
        onSelectMarker={vi.fn()}
        onPlaySnapshot={vi.fn()}
        onStopSnapshot={vi.fn()}
        onSelectSequenceBar={vi.fn()}
        onStepSequence={vi.fn()}
        onStepSequenceMarker={vi.fn()}
        onPlaySequence={vi.fn()}
        onPlayCue={vi.fn()}
        onResetSequencePlayhead={vi.fn()}
        onAddBar={vi.fn()}
        onAddTempo={vi.fn()}
        onDeleteBar={vi.fn()}
        onDeleteTempo={vi.fn()}
        onUpdateBar={vi.fn()}
        onUpdateTempo={vi.fn()}
        onMoveBar={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onMoveSnapshot={vi.fn()}
        onUpdateSnapshot={vi.fn()}
        onResetSnapshotDescription={vi.fn()}
        activeSequenceName=""
        activeSequenceDescription=""
        sequenceLegato
      />,
    );

    expect(screen.queryByLabelText("delete bar 1")).toBeNull();
    expect(screen.getByLabelText("delete bar 2")).not.toBeNull();
    expect(screen.queryAllByLabelText("delete tempo marker")).toHaveLength(1);
  });

  it("shows edited in the Name field after pitch edits and can restore the captured pitch and name", () => {
    function Harness() {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1 }],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 0, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, patch) => {
            setSnapshots((current) =>
              current.map((snapshot) =>
                snapshot.id === id ? { ...snapshot, ...patch } : snapshot,
              ),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName=""
          activeSequenceDescription=""
          sequenceLegato
        />
      );
    }

    render(<Harness />);

    fireEvent.blur(screen.getAllByLabelText("snapshot 1 attack midicents")[0], {
      currentTarget: { value: "70.500000" },
      target: { value: "70.500000" },
    });

    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("edited");
    expect(
      screen.getByLabelText("restore snapshot 1 attack captured pitch and name"),
    ).not.toBeNull();
    expect(screen.getAllByLabelText("snapshot 1 attack midicents")[0].value).toBe("70.500");
    expect(screen.getAllByLabelText("snapshot 1 attack frequency")[0].value).not.toBe("440.0");
    expect(
      [
        screen.getAllByLabelText("snapshot 1 attack midicents")[0],
        screen.getAllByLabelText("snapshot 1 attack frequency")[0],
        screen.getByLabelText("snapshot 1 attack name"),
      ].every((field) => field.classList.contains("sequencer-event__pitch-draft")),
    ).toBe(true);

    fireEvent.click(screen.getByLabelText("restore snapshot 1 attack captured pitch and name"));

    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("A");
    expect(screen.getAllByLabelText("snapshot 1 attack midicents")[0].value).toBe("69.000");
    expect(screen.getAllByLabelText("snapshot 1 attack frequency")[0].value).toBe("440.0");
    expect(screen.getByLabelText("snapshot 1 attack name").classList).not.toContain(
      "sequencer-event__pitch-draft",
    );
  });

  it("allows typing or pasting a custom event Name after pitch edits", () => {
    function Harness() {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1 }],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 0, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, patch) => {
            setSnapshots((current) =>
              current.map((snapshot) =>
                snapshot.id === id ? { ...snapshot, ...patch } : snapshot,
              ),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName=""
          activeSequenceDescription=""
          sequenceLegato
        />
      );
    }

    render(<Harness />);

    fireEvent.blur(screen.getAllByLabelText("snapshot 1 attack midicents")[0], {
      currentTarget: { value: "70.500000" },
      target: { value: "70.500000" },
    });

    const nameInput = screen.getByLabelText("snapshot 1 attack name");
    fireEvent.focus(nameInput);
    fireEvent.input(nameInput, { currentTarget: { value: "La 441" }, target: { value: "La 441" } });
    fireEvent.blur(nameInput, { currentTarget: { value: "La 441" }, target: { value: "La 441" } });

    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("La 441");
    expect(
      screen.getByLabelText("restore snapshot 1 attack captured pitch and name"),
    ).not.toBeNull();

    fireEvent.click(screen.getByLabelText("restore snapshot 1 attack captured pitch and name"));

    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("A");
    expect(screen.getAllByLabelText("snapshot 1 attack midicents")[0].value).toBe("69.000");
  });

  it("can commit the edited pitch and name as the new snapshot baseline", () => {
    function Harness() {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1 }],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 0, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, patch) => {
            setSnapshots((current) =>
              current.map((snapshot) =>
                snapshot.id === id ? { ...snapshot, ...patch } : snapshot,
              ),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName=""
          activeSequenceDescription=""
          sequenceLegato
        />
      );
    }

    render(<Harness />);

    fireEvent.blur(screen.getAllByLabelText("snapshot 1 attack midicents")[0], {
      currentTarget: { value: "70.500000" },
      target: { value: "70.500000" },
    });

    const nameInput = screen.getByLabelText("snapshot 1 attack name");
    fireEvent.focus(nameInput);
    fireEvent.input(nameInput, { currentTarget: { value: "La 441" }, target: { value: "La 441" } });
    fireEvent.blur(nameInput, { currentTarget: { value: "La 441" }, target: { value: "La 441" } });

    fireEvent.click(screen.getByLabelText("commit snapshot 1 attack current pitch and name"));

    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("La 441");
    expect(screen.getAllByLabelText("snapshot 1 attack midicents")[0].value).toBe("70.500");
    expect(screen.queryByLabelText("restore snapshot 1 attack captured pitch and name")).toBeNull();
    expect(screen.queryByLabelText("commit snapshot 1 attack current pitch and name")).toBeNull();
  });

  it("does not mark the Name field as edited when MIDI¢ or Hz blur without a real pitch change", () => {
    function Harness() {
      const [snapshots, setSnapshots] = useState([
        {
          id: 10,
          length: 1,
          description: "A",
          notes: [{ id: "a", midicents: 69, displayLabel: "A", start: 0, end: 1 }],
        },
      ]);

      return (
        <Sequencer
          snapshots={snapshots}
          bars={[{ id: 1, position: 1 }]}
          snapshotLabelMode="labels"
          selectedSnapshotId={10}
          selectedMarker={null}
          playingSnapshotId={null}
          playhead={{ barIndex: 0, stepIndex: 0, markerIndex: 0, stopped: true }}
          onTakeSnapshot={vi.fn()}
          onLoadSequence={vi.fn()}
          onSequenceNameChange={vi.fn()}
          onSequenceDescriptionChange={vi.fn()}
          onSequenceLegatoChange={vi.fn()}
          onSetSnapshotLabelMode={vi.fn()}
          onSelectSnapshot={vi.fn()}
          onSelectMarker={vi.fn()}
          onPlaySnapshot={vi.fn()}
          onStopSnapshot={vi.fn()}
          onSelectSequenceBar={vi.fn()}
          onStepSequence={vi.fn()}
          onStepSequenceMarker={vi.fn()}
          onPlaySequence={vi.fn()}
          onPlayCue={vi.fn()}
          onResetSequencePlayhead={vi.fn()}
          onAddBar={vi.fn()}
          onAddTempo={vi.fn()}
          onDeleteBar={vi.fn()}
          onDeleteTempo={vi.fn()}
          onUpdateBar={vi.fn()}
          onUpdateTempo={vi.fn()}
          onMoveBar={vi.fn()}
          onDeleteSnapshot={vi.fn()}
          onMoveSnapshot={vi.fn()}
          onUpdateSnapshot={(id, patch) => {
            setSnapshots((current) =>
              current.map((snapshot) =>
                snapshot.id === id ? { ...snapshot, ...patch } : snapshot,
              ),
            );
          }}
          onResetSnapshotDescription={vi.fn()}
          activeSequenceName=""
          activeSequenceDescription=""
          sequenceLegato
        />
      );
    }

    render(<Harness />);

    fireEvent.blur(screen.getAllByLabelText("snapshot 1 attack midicents")[0], {
      currentTarget: { value: "69.000000" },
      target: { value: "69.000000" },
    });

    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("A");

    fireEvent.blur(screen.getAllByLabelText("snapshot 1 attack frequency")[0], {
      currentTarget: { value: "440.000000" },
      target: { value: "440.000000" },
    });

    expect(screen.getByLabelText("snapshot 1 attack name").value).toBe("A");
  });
});

it("runs position and transport bindings with no controls mounted, and validates against the current sequence", () => {
  const transportCommandsRef = { current: null };
  const arm = vi.fn();
  const step = vi.fn();
  const props = {
    controllerOnly: true, workspaceVisible: false, transportCommandsRef,
    snapshots: [{ id: 1, length: 1, notes: [] }, { id: 2, length: 1, notes: [] }],
    bars: [], tempi: [], repeats: [], onCueSequenceSnapshot: arm, onStepSequence: step,
  };
  const view = render(<Sequencer {...props} />);
  expect(screen.queryByLabelText("next sequence step")).toBeNull();
  transportCommandsRef.current.select("snapshot", "1");
  expect(arm).toHaveBeenCalledExactlyOnceWith(1);
  transportCommandsRef.current.run("step-forward");
  expect(step).toHaveBeenCalledExactlyOnceWith(1);
  view.rerender(<Sequencer {...props} snapshots={props.snapshots.slice(0, 1)} />);
  transportCommandsRef.current.select("snapshot", "1");
  expect(arm).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(transportCommandsRef.current).toBeNull();
});
