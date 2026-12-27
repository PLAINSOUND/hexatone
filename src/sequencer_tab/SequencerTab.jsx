import { useRangeHistory } from "./editor/use-range-history.js";
import { inspectRangeMarkers, inspectSnapshotSelection } from "./editor/range-markers.js";
import { describeSnapshotSelection, describeTransformations, formatSnapshotSpan } from "./editor/copy-summary.js";
import {
  captureClipboardLink, clipboardLinkHolds, prepareClipboard, sameCopySettings,
} from "./editor/snapshot-clipboard.js";
import FloatingSave from "../shared/ui/floating-save.jsx";
import { ConfirmButton } from "../shared/ui/library-actions.jsx";
import { normalizeDecimalInput } from "../shared/ui/text-entry.js";
/**
 * Sequencer workspace coordinator.
 *
 * Stored sequence data remains owned by App. This component derives the event
 * view, coordinates transport/edit/viewport controllers, and composes row
 * components. Domain mutations and timing calculations belong in the imported
 * runtime modules so virtualization never becomes a second source of truth.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { tempoRoleMap } from "./editor/structure-editing.js";
import { parseIntervalToken, tokenCents } from "../shared/tuning/interval-syntax.js";
import { ScalaField } from "../hexatone_tab/scale/scala-input.js";
import { normalizeIntervalInput } from "../shared/ui/text-entry.js";
import SequenceLibrary from "./library/sequence-library.jsx";
import { createTransportCommands } from "./transport/transport-commands.js";
import SequenceControls, { BarMeterInputs, SequenceMarkerControls } from "./editor/sequence-controls.jsx";
import SnapshotSequenceItem from "./snapshot-sequence-item.jsx";
import BarRow from "./editor/bar-row.jsx";
import TempoRow from "./editor/tempo-row.jsx";
import RepeatRow from "./editor/repeat-row.jsx";
import { MAX_EMPTY_SNAPSHOTS_PER_APPEND, resolveSnapshotCopyRange } from "./snapshot-workspace-runtime.js";
import { absolutePositionToBarBeat } from "./transport/transport.js";
import {
  barDisplayBucket,
  buildBarNumberById,
  buildStructuralMarkersByDisplayBucket,
  normalizeTempoBeatFraction,
} from "./transport/transport-runtime.js";
import {
  buildFirstSnapshotCueEventIds,
  buildSnapshotEventsById,
} from "./transport/timeline-runtime.js";
import { derivePlayheadNavigationState } from "./transport/playhead-runtime.js";
import { deriveTempoAtSequencePosition } from "./transport/playback-timeline.js";
import { buildDependencyToken, sameSnapshotTimeline } from "./dependency-token.js";
import { buildSequenceRuntimeModel } from "./runtime-model.js";
import useTimedTransportController from "./transport/timed-transport-controller.js";
import { createVisualUpdateController } from "./visual-update-controller.js";
import { createPlaybackPresentation } from "./transport/playback-presentation.js";
import {
  resolveSequencerViewportOwner,
  SEQUENCER_VIEWPORT_OWNER_TIMED_PLAYBACK,
} from "./transport/timed-playback-visual-presenter.js";
import useSequencerAutoscroll from "./editor/autoscroll-controller.js";
import { watchTableEditVisibility } from "../shared/ui/table-editor-visibility.js";
import { bottomOcclusionHeight, visibleElementBounds, sequencerScrollClearance } from "./editor/viewport-geometry.js";
import { deriveDragAutoscrollVelocity } from "./editor/drag-autoscroll.js";
import {
  loadSequencerAutoScrollPreference,
  saveSequencerAutoScrollPreference,
} from "./editor/autoscroll-preference.js";
import {
  loadSequencerHejiCentsPreference,
  saveSequencerHejiCentsPreference,
} from "./editor/heji-cents-preference.js";
import useDraftEditingController from "./editor/draft-editing-controller.js";
import useEditCommitTransportController, {
  SEQUENCER_EDIT_INPUT_SELECTOR,
  useCommittedTransportHandlers,
} from "./transport/edit-commit-transport-controller.js";
import useSequencerPostCommitDiagnostics from "./post-commit-diagnostics.js";
import useTimedUiDiagnostics from "./timed-ui-diagnostics.js";
import {
  estimateSequenceGroupHeight,
  SEQUENCE_VIRTUALIZATION_OVERSCAN_PX,
  sequenceVirtualizationMode,
  useSequenceVirtualization,
} from "./editor/sequence-virtualization.js";
import {
  buildCueExpandedSnapshotIdsAt,
  deriveCueExpandedSnapshotIds,
  deriveSoundingAttackEventIds,
  deriveCueViewportPlan,
  resolveCueAnchorSnapshotId,
} from "./view-runtime.js";
import {
  commitTextInput,
  noteMatchesReference,
  structuralEventInstanceKey,
  structuralEventRenderKey,
} from "./value-runtime.js";
import {
  eventBarRelativeDraftKey,
  eventSequenceDraftKey,
  repeatBarRelativeDraftKey,
  tempoBarRelativeDraftKey,
} from "./editor/sequence-drafts.js";
import useEventEditingController from "./editor/event-editing-controller.js";
import { applySequencePitchFrameEdit } from "./pitch-frame-edit.js";
import { sequencePitchFrameKey } from "./pitch-frame.js";
import { normalizeManualArpeggiation } from "./manual-snapshot-arpeggiation.js";
import { normalizeSequenceLegatoMode } from "./legato.js";
import {
  appendPersistedSequencerCrashDiagnostic,
  createSequencerDiagnosticTransactionId,
  readSequencerDiagnosticMemory,
} from "../debug/sequencer-crash-diagnostics.js";
import { buildAutoSelectInputProps } from "../shared/ui/input-selection.js";

// Expanding a cue mounts its complete editable note grid. During a trigger
// burst, keep audio/navigation current but only mount the final grid once the
// burst settles; otherwise Firefox can spend longer rebuilding rows than the
// interval between cues.

const Sequencer = ({
  transportTarget = null,
  transportCommandsRef,
  getLiveNavigation,
  onTimedRunningChange,
  onTransportPausedChange,
  controllerOnly = false,
  snapshots,
  runtimeModel = null,
  displaySnapshots,
  playbackSnapshots,
  bars,
  repeats,
  tempi,
  snapshotLabelMode,
  activeSequenceSource,
  activeSequenceBuiltInName,
  activeSequenceName,
  activeSequenceSavedName,
  activeSequenceDescription,
  sequenceIncludeSound, onSequenceIncludeSoundChange, captureSequenceSound, hasSoundEdits,
  sequenceLegato,
  sequencePlaybackSpeed = 1,
  sequencePlaybackPitchOffset = 0,
  sequenceTimbreModWheelEnabled = true,
  sequencePlayRepeats = true,
  snapRange,
  snapSequenceToCurrentTuning,
  chordDrift = 33,
  onChordDriftChange,
  chordRadius = "harmonic",
  onChordRadiusChange,
  chordProtect = "quarter",
  onChordProtectChange,
  chordIntervalDeviation = 0,
  onChordIntervalDeviationChange,
  sequenceAutoCreateBars,
  manualArpeggiation,
  selectedSnapshotId,
  selectedMarker,
  pendingTransportSelection = null,
  playingSnapshotId,
  playingSnapshotIds = [],
  paletteSnapshotScrollRequest = null,
  scrollPositionRef = null,
  workspaceVisible = true,
  playhead,
  onTakeSnapshot,
  onAddEmptySnapshot,
  sequenceLoadRevision = 0,
  onLoadSequence,
  onSequenceNameChange,
  onSequenceDescriptionChange,
  onSequenceSaved,
  onSequenceLegatoChange,
  onSequencePlaybackSpeedChange,
  onSequencePlaybackPitchOffsetChange,
  onSequencePlaybackPitchOffsetPreview,
  onSequenceTimbreModWheelEnabledChange,
  onSequencePlayRepeatsChange,
  onSnapSequenceToCurrentTuningChange,
  onSequenceAutoCreateBarsChange,
  onManualArpeggiationChange,
  onSetSnapshotLabelMode,
  onSelectSnapshot,
  onSelectMarker,
  onPlaySnapshot,
  onStopSnapshot,
  timedTransportStopRef = null,
  timedTransportPauseRef = null,
  onSelectSequenceBar,
  onCueSequenceSnapshot,
  onCueSequenceCue,
  onStepSequence,
  onStepSequenceMarker,
  onJumpSequenceSnapshot,
  onJumpSequenceCue,
  onPlaySequence,
  onPlayCue,
  onPlayTimedCue,
  onPresentTimedCue,
  onEnsureAudioReady,
  showActivateAudioContext = false,
  onResetSequencePlayhead,
  onJumpSequenceEnd,
  getTimedTransportClockSeconds,
  onAddBar,
  onAddTempo,
  onAddMarkerSpan,
  onAddRepeat,
  onDeleteBar,
  onDeleteTempo,
  onDeleteRepeat,
  onUpdateBar,
  onUpdateTempo,
  onUpdateRepeat,
  onMoveBar,
  onDeleteSnapshot,
  onDeleteAllSnapshots,
  onClearSequence,
  onMoveSnapshot,
  onDuplicateSnapshot,
  onInsertSnapshotCopyBlock,
  onMoveSnapshotRange,
  onRestoreSnapshotRangeChanges,
  onDeleteSnapshotRange,
  onUpdateSnapshot,
  onUpdateSnapshots,
  onResetSnapshotDescription,
}) => {
  const normalizedManualArpeggiation = useMemo(
    () => normalizeManualArpeggiation(manualArpeggiation),
    [manualArpeggiation],
  );
  const renderStartedAtMs = performance.now();
  const formatTransportClock = useCallback((seconds) => {
    const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = String(Math.floor(totalSeconds / 3600)).padStart(2, "0");
    const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0");
    const secs = String(totalSeconds % 60).padStart(2, "0");
    return `${hours}:${minutes}:${secs}`;
  }, []);

  // Local state is presentation or draft state only. Committed snapshots and
  // structural markers flow back through the App-owned mutation callbacks.
  const [copyInsertCollapsed, setCopyInsertCollapsed] = useState(
    () => sessionStorage.getItem("hexatone_sequencer_copy_insert_collapsed") !== "false",
  );
  const [sequenceSaveActionState, setSequenceSaveActionState] = useState({
    visible: false,
    label: "",
    action: null,
    status: "",
  });
  const [topSequenceSaveVisible, setTopSequenceSaveVisible] = useState(false);
  const [sequenceSaveFooterClearance, setSequenceSaveFooterClearance] = useState(0);
  const sequenceSaveRowRef = useRef(null);
  const [newBarPosition, setNewBarPosition] = useState("1");
  const [newTempoPosition, setNewTempoPosition] = useState("1.000000");
  const [newTempoBpm, setNewTempoBpm] = useState("60");
  const [newTempoBeatNumerator, setNewTempoBeatNumerator] = useState("1");
  const [newTempoBeatDenominator, setNewTempoBeatDenominator] = useState("4");
  const [newTempoBpmIsSuggested, setNewTempoBpmIsSuggested] = useState(true);
  const [newTempoBeatFractionIsSuggested, setNewTempoBeatFractionIsSuggested] = useState(true);
  const [newBarNumerator, setNewBarNumerator] = useState("4");
  const [newBarDenominator, setNewBarDenominator] = useState("4");
  const [newBarPositionIsSuggested, setNewBarPositionIsSuggested] = useState(true);
  const [newBarMeterIsSuggested, setNewBarMeterIsSuggested] = useState(true);
  const [emptyCountDraft, setEmptyCountDraft] = useState("1");
  const emptyCount = Number(emptyCountDraft);
  const validEmptyCount = Number.isInteger(emptyCount) && emptyCount >= 1 &&
    emptyCount <= MAX_EMPTY_SNAPSHOTS_PER_APPEND;
  const [confirmDisableSnap, setConfirmDisableSnap] = useState(false);
  const requestDisableSnap = useCallback(() => setConfirmDisableSnap(true), []);
  const [dragOverId, setDragOverId] = useState(null);
  const [dragOverSide, setDragOverSide] = useState("before");
  const [draggedId, setDraggedId] = useState(null);
  const [draggedBarId, setDraggedBarId] = useState(null);
  const [draggedEventId, setDraggedEventId] = useState(null);
  const [dragRenderSettling, setDragRenderSettling] = useState(false);
  const [eventPane, setEventPane] = useState("timing");
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(loadSequencerAutoScrollPreference);
  const [alwaysIncludeCents, setAlwaysIncludeCents] = useState(loadSequencerHejiCentsPreference);
  const [cueViewportTransaction, setCueViewportTransaction] = useState(null);
  const [copyRangeStart, setCopyRangeStart] = useState("1");
  const [copyRangeEnd, setCopyRangeEnd] = useState("1");
  const [copyInsertPosition, setCopyInsertPosition] = useState("1");
  const [copyInsertBarNumber, setCopyInsertBarNumber] = useState("1");
  const [preferBars, setCopyIncludeBars] = useState(false);
  const [preferTempi, setCopyIncludeTempi] = useState(false);
  const [preferRepeats, setCopyIncludeRepeats] = useState(false);
  // Keep the choices across edits, but only include markers stored in the score.
  // Playback can supply implicit defaults even when the editor has no markers.
  const copyIncludeBars = preferBars && !!bars?.length;
  const copyIncludeRepeats = preferRepeats && !!repeats?.length;
  const copyIncludeTempi = preferTempi && !!tempi?.length;
  // Delete Bars/Repeats/Tempi acts on the marker types checked under Include.
  const includesMarkers = copyIncludeBars || copyIncludeRepeats || copyIncludeTempi;
  // { block, link, summary }: the prepared copy, while linked its kept score
  // and range, and its description for the Insert at section.
  const [clipboard, setClipboard] = useState(null);
  const copiedSnapshotBlock = clipboard?.block ?? null;
  const clipboardRef = useRef(clipboard);
  clipboardRef.current = clipboard;
  const unlinkClipboard = useCallback(
    () => setClipboard(current => (current?.link ? { ...current, link: null } : current)), []);
  // Leaving a range field completes a range change, even when its value is unchanged.
  const [rangeCommitTick, setRangeCommitTick] = useState(0);
  // Leaving a Transposition or meter field applies its value to a linked copy.
  const [draftCommitTick, setDraftCommitTick] = useState(0);
  const commitCopyDraft = useCallback(() => setDraftCommitTick(tick => tick + 1), []);
  const [reverseRange, setReverseRange] = useState(false);
  const [snapSelected, setSnapSelected] = useState(false);
  const [resetNoteOffsets, setResetNoteOffsets] = useState(false);
  const [articulation, setArticulation] = useState("");
  const [addBars, setAddBars] = useState(false);
  const [rangeMeterDraft, setRangeMeterDraft] = useState(null); // null: follow the range
  // Deleting markers needs included ones: unchecking the last include clears
  // it, so checking one again does not bring the destructive option back.
  const [preferDeleteMarkers, setDeleteMarkers] = useState(false);
  const deleteMarkers = preferDeleteMarkers && includesMarkers;
  useEffect(() => { if (!includesMarkers) setDeleteMarkers(false); }, [includesMarkers]);
  const [transposeText, setTransposeText] = useState("");
  const transposition = transposeText.trim();
  const cents = tokenCents(parseIntervalToken(transposition));
  const invalidInterval = transposition !== "" && (!Number.isFinite(cents) || Math.abs(cents) >= 1200000);
  const resetTransforms = useCallback(() => {
    setReverseRange(false);
    setSnapSelected(false);
    setResetNoteOffsets(false);
    setArticulation("");
    setAddBars(false);
    setRangeMeterDraft(null);
    setDeleteMarkers(false);
    setTransposeText("");
  }, []);
  const [copyStatus, setCopyStatus] = useState(null);
  const setCopyInsertStatus = useCallback((message, location = "selection") => {
    setCopyStatus(message ? { message, location } : null);
  }, []);
  // Interaction refs intentionally avoid render-time updates during pointer
  // movement, scroll presentation, and timed playback animation frames.
  const dragIdRef = useRef(null);
  const dragAutoscrollFrameRef = useRef(null);
  const dragAutoscrollPointerYRef = useRef(null);
  const dragAutoscrollPreviousTimeRef = useRef(null);
  const dragAutoscrollDiagnosticActiveRef = useRef(false);
  const dragAutoscrollDiagnosticStartedAtRef = useRef(null);
  const dragAutoscrollDiagnosticStartTopRef = useRef(null);
  const dragRenderSettlementFrameRef = useRef(null);
  const barDragIdRef = useRef(null);
  const eventDragRef = useRef(null);
  const timedVisualCueHandlerRef = useRef(null);
  const timedHighlightPresenterRef = useRef(null);
  const timedAutoscrollPresenterRef = useRef(null);
  const timedReadoutPresenterRef = useRef(null);
  const immediateTimedPresentationRef = useRef(onPresentTimedCue);
  immediateTimedPresentationRef.current = onPresentTimedCue;
  const timedVisualUpdates = useMemo(() => createVisualUpdateController({
    presentImmediate: (cueIndex) => immediateTimedPresentationRef.current?.(cueIndex),
    presentEditor: (...args) => timedVisualCueHandlerRef.current?.(...args),
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (id) => window.cancelAnimationFrame(id),
  }), []);
  const navigationAutoscrollIntentRef = useRef(null);
  const manualStepRevealRef = useRef(null);
  const workspaceMutationViewportRef = useRef(null);
  const previousSnapshotIdsRef = useRef(new Set(snapshots.map((snapshot) => snapshot.id)));
  const copyRangeSelectionKeyRef = useRef(null);
  const cueStepViewportRequestedRef = useRef(false);
  const cueViewportGenerationRef = useRef(0);
  const preparedCueViewportRef = useRef(null);
  const autoScrollEnabledRef = useRef(autoScrollEnabled);
  autoScrollEnabledRef.current = autoScrollEnabled;
  const timedTransportFieldValuesRef = useRef({
    bar: null,
    snapshot: null,
    cue: null,
  });
  const navigationReadoutDefaultsRef = useRef({
    bar: 0,
    snapshot: "",
    cue: "",
  });
  const manualReadoutRef = useRef(null);
  const duplicateNoteIdRef = useRef(0);


  useEffect(() => {
    saveSequencerAutoScrollPreference(autoScrollEnabled);
  }, [autoScrollEnabled]);
  useEffect(() => {
    saveSequencerHejiCentsPreference(alwaysIncludeCents);
  }, [alwaysIncludeCents]);

  // Canonical derived sequence/timeline state. A supplied App runtime model is
  // reused; the fallback keeps isolated tests and embedders self-contained.
  const sequenceRuntime = useMemo(
    () =>
      runtimeModel ??
      buildSequenceRuntimeModel({
        snapshots,
        displaySnapshots,
        playbackSnapshots,
        bars,
        tempi,
        repeats,
        sequenceLegato,
        source: "sequencer",
      }),
    [
      bars,
      displaySnapshots,
      playbackSnapshots,
      repeats,
      runtimeModel,
      sequenceLegato,
      snapshots,
      tempi,
    ],
  );
  const renderedSnapshots = sequenceRuntime.renderedSnapshots;
  // The stored snapshots define timed-transport structure. `playbackSnapshots`
  // may be a live pitch-remapped view of the same events, so changing that
  // view must not invalidate a running transport.
  const committedTimeline = useRef(null);
  const timeline = useMemo(() => {
    const previous = committedTimeline.current;
    const token = previous && sameSnapshotTimeline(previous.snapshots, snapshots)
      ? previous.token : buildDependencyToken([snapshots]);
    return { snapshots, token };
  }, [snapshots]);
  useLayoutEffect(() => { committedTimeline.current = timeline; }, [timeline]);
  const playbackRuntimeToken = useMemo(
    () => buildDependencyToken([timeline.token, bars, tempi, repeats]),
    [bars, repeats, timeline.token, tempi],
  );
  const timedTriggerToken = useMemo(
    () => buildDependencyToken([playbackRuntimeToken, snapshots, sequenceLegato]),
    [playbackRuntimeToken, snapshots, sequenceLegato],
  );
  const sortedBars = sequenceRuntime.sortedBars;
  const suggestedBarPosition = useMemo(() => {
    const snapshotEndPosition = Math.max(1, snapshots.length + 1);
    const lastBarPosition =
      sortedBars.length > 0
        ? Math.max(...sortedBars.map((bar) => Math.round(Number(bar?.position) || 1)))
        : 0;
    return String(Math.max(snapshotEndPosition, lastBarPosition + 1));
  }, [snapshots.length, sortedBars]);
  const suggestedBarMeter = useMemo(() => {
    const targetPosition = Math.max(1, Number(suggestedBarPosition) || 1);
    const previousBar = [...sortedBars]
      .filter((bar) => Number(bar.position) < targetPosition)
      .at(-1);
    return {
      numerator: String(previousBar?.numerator ?? 4),
      denominator: String(previousBar?.denominator ?? 4),
    };
  }, [sortedBars, suggestedBarPosition]);
  const suggestedNewBarMeter = useMemo(() => {
    const targetPosition = Math.max(1, Number(newBarPosition) || Number(suggestedBarPosition) || 1);
    const previousBar = [...sortedBars]
      .filter((bar) => Number(bar.position) < targetPosition)
      .at(-1);
    return {
      numerator: String(previousBar?.numerator ?? 4),
      denominator: String(previousBar?.denominator ?? 4),
    };
  }, [newBarPosition, sortedBars, suggestedBarPosition]);
  const sortedTempi = sequenceRuntime.sortedTempi;
  const sequenceEvents = sequenceRuntime.sequenceEvents;
  const sequenceCueGroups = sequenceRuntime.sequenceCueGroups;
  const terminalBarlinePosition = sequenceRuntime.terminalBarlinePosition;
  const tempoTransitionCueMap = sequenceRuntime.tempoTransitionCueMap;
  const explicitBarPositions = useMemo(
    () =>
      sortedBars.map((bar) => ({
        position: Math.round(Number(bar?.position) || 1),
        barNumber:
          absolutePositionToBarBeat(
            Number(bar?.position) || 1,
            sortedBars,
            1,
            9,
            terminalBarlinePosition,
          )?.barNumber ?? 1,
      })),
    [sortedBars, terminalBarlinePosition],
  );
  const formatTransportBarBeat = useCallback(
    (position) => {
      const resolved = absolutePositionToBarBeat(
        position,
        sortedBars,
        1,
        9,
        terminalBarlinePosition,
      );
      if (!resolved) return "1:1";
      const fraction =
        resolved.numerator > 0 ? ` ${resolved.numerator}/${resolved.denominator}` : "";
      return `${resolved.barNumber}:${resolved.beat}${fraction}`;
    },
    [sortedBars, terminalBarlinePosition],
  );
  const describeTransportTempo = useCallback(
    (position, speedMultiplier = 1) => {
      const tempo = deriveTempoAtSequencePosition(
        position,
        sortedTempi,
        sortedBars,
        terminalBarlinePosition,
      );
      if (!tempo) return null;
      return {
        ...tempo,
        effectiveBpm: Math.round(tempo.bpm * Math.max(0, Number(speedMultiplier) || 1) * 10) / 10,
      };
    },
    [sortedBars, sortedTempi, terminalBarlinePosition],
  );
  const sequenceRepeatSections = sequenceRuntime.sequenceRepeatSections;
  const timedPlaybackBursts = sequenceRuntime.timedPlaybackBursts;
  const timedCueTriggers = sequenceRuntime.timedCueTriggers;
  const timedCueTriggerBySourceIndex = sequenceRuntime.timedCueTriggerBySourceIndex;

  const {
    playheadIsOff,
    playheadIsEnd,
    playheadStepIndex,
    playheadMarkerIndex,
    selectedBarIndex,
    nextCueIndexFromBar,
    nextSnapshotIndexFromBar,
    selectedSnapshotPosition,
    activeNavigationMode,
    activeCueIndex,
    activeSnapshotId,
    snapshotSelectValue,
    cueSelectValue,
    impliedPendingSnapshotIndex,
    impliedPendingCueIndex,
    terminalSequenceTarget,
  } = useMemo(
    () =>
      derivePlayheadNavigationState({
        playhead,
        sortedBars,
        sequenceCueGroups,
        snapshots,
        selectedSnapshotId,
        selectedMarker,
        pendingTransportSelection,
      }),
    [
      pendingTransportSelection,
      playhead,
      selectedMarker,
      selectedSnapshotId,
      sequenceCueGroups,
      snapshots,
      sortedBars,
    ],
  );

  const snapshotIndexById = useMemo(() => {
    const entries = renderedSnapshots.map((snapshot, index) => [snapshot.id, index + 1]);
    return new Map(entries);
  }, [renderedSnapshots]);

  const findSnapshotById = useCallback(
    (snapshotId) => snapshots.find((snapshot) => snapshot.id === snapshotId) ?? null,
    [snapshots],
  );

  const findNoteInSnapshot = useCallback((snapshot, noteRef) => {
    if (!snapshot) return null;
    const length = Number.isFinite(Number(snapshot?.length)) ? Number(snapshot.length) : 1;
    const note =
      (snapshot.notes ?? []).find((entry) => noteMatchesReference(entry, noteRef, length)) ?? null;
    return note ? { note, length } : null;
  }, []);

  const nextDuplicateNoteId = useCallback((baseId = "note") => {
    duplicateNoteIdRef.current += 1;
    return `${String(baseId)}:copy:${duplicateNoteIdRef.current}`;
  }, []);

  const snapshotEventsById = useMemo(
    () => buildSnapshotEventsById(sequenceEvents),
    [sequenceEvents],
  );

  const firstSnapshotCueEventIds = useMemo(
    () => buildFirstSnapshotCueEventIds(snapshotEventsById),
    [snapshotEventsById],
  );

  const barNumberById = useMemo(() => buildBarNumberById(sortedBars), [sortedBars]);

  const structuralMarkersByDisplayBucket = useMemo(
    () => buildStructuralMarkersByDisplayBucket(sortedBars, sortedTempi, repeats),
    [repeats, sortedBars, sortedTempi],
  );
  const firstStructuralScrollKey = useMemo(() => {
    const orderedBuckets = [...structuralMarkersByDisplayBucket.keys()].sort(
      (left, right) => left - right,
    );
    for (const bucket of orderedBuckets) {
      const firstMarker = structuralMarkersByDisplayBucket.get(bucket)?.[0] ?? null;
      const markerKey = structuralEventRenderKey(firstMarker);
      if (markerKey) return markerKey;
    }
    return null;
  }, [structuralMarkersByDisplayBucket]);
  const repeatStartKeyAtPosition = useCallback(
    (position) => {
      const time = Number(position);
      if (!Number.isFinite(time)) return null;
      const repeat = (Array.isArray(repeats) ? repeats : []).find(
        (entry) => entry?.kind === "start" && Math.abs(Number(entry?.position) - time) < 1e-9,
      );
      return repeat == null
        ? null
        : structuralEventRenderKey({
            type: "repeat-start",
            repeatId: repeat.id,
          });
    },
    [repeats],
  );
  const structuralScrollKeysAtPosition = useCallback(
    (position) => {
      const time = Number(position);
      if (!Number.isFinite(time)) return [];
      const keys = [];
      for (const markers of structuralMarkersByDisplayBucket.values()) {
        markers.forEach((marker) => {
          if (Math.abs(Number(marker?.position) - time) >= 1e-9) return;
          const markerKey = structuralEventRenderKey(marker);
          if (markerKey) keys.push(markerKey);
        });
      }
      return keys;
    },
    [structuralMarkersByDisplayBucket],
  );

  useEffect(() => {
    if (snapshots.length === 0) {
      setCopyRangeStart("1");
      setCopyRangeEnd("1");
      setCopyInsertPosition("1");
      setCopyInsertBarNumber("1");
      unlinkClipboard();
      resetTransforms();
      setCopyInsertStatus("");
      return;
    }
    setCopyRangeStart((prev) => {
      const parsed = Math.round(Number(prev) || 0);
      if (parsed >= 1 && parsed <= snapshots.length) return prev;
      return String(Math.max(1, Math.min(snapshots.length, parsed || 1)));
    });
    setCopyRangeEnd((prev) => {
      const parsed = Math.round(Number(prev) || 0);
      if (parsed >= 1 && parsed <= snapshots.length) return prev;
      return String(Math.max(1, Math.min(snapshots.length, parsed || snapshots.length)));
    });
    setCopyInsertPosition((prev) => {
      const parsed = Math.round(Number(prev) || 0);
      if (parsed >= 1 && parsed <= snapshots.length + 1) return prev;
      return String(snapshots.length + 1);
    });
  }, [resetTransforms, setCopyInsertStatus, selectedSnapshotPosition, snapshots.length, unlinkClipboard]);

  useEffect(() => {
    const selectedIndex = snapshots.findIndex((snapshot) => snapshot.id === selectedSnapshotId);
    const selectionKey =
      selectedIndex < 0 ? null : JSON.stringify([selectedSnapshotId, selectedIndex]);
    if (selectionKey === copyRangeSelectionKeyRef.current) return;
    copyRangeSelectionKeyRef.current = selectionKey;
    if (selectedIndex < 0) return;
    const position = String(selectedIndex + 1);
    setCopyRangeStart(position);
    setCopyRangeEnd(position);
  }, [selectedSnapshotId, snapshots]);

  // Another sequence keeps the copy for pasting there, but no longer follows the controls.
  useLayoutEffect(() => {
    unlinkClipboard();
    resetTransforms();
    setCopyInsertStatus("");
  }, [sequenceLoadRevision, resetTransforms, setCopyInsertStatus, unlinkClipboard]);

  const start = Number(copyRangeStart);
  const end = Number(copyRangeEnd);
  const rangeActive = [start, end].every(n => Number.isInteger(n) && n >= 1 && n <= snapshots.length);
  const canReverse = rangeActive && start !== end;
  const reversed = canReverse && (reverseRange || start > end);
  // Only the structural editor uses descending endpoints to express direction.
  const rangeStart = reversed ? Math.max(start, end) : start;
  const rangeEnd = reversed ? Math.min(start, end) : end;

  // Add Bars Before Snapshots suggests the meter at the range's first
  // snapshot: the bar in effect there, else the first bar inside the range.
  const rangeSuggestedMeter = useMemo(() => {
    const first = Math.min(start, end);
    const bar = sortedBars.findLast(row => Number(row.position) <= first) ??
      sortedBars.find(row => Number(row.position) <= Math.max(start, end));
    return { numerator: String(bar?.numerator ?? 4), denominator: String(bar?.denominator ?? 4) };
  }, [sortedBars, start, end]);
  const rangeMeter = rangeMeterDraft ?? rangeSuggestedMeter;
  const updateRangeMeterField = (field, rawValue) => {
    const digits = String(rawValue ?? "").replace(/[^\d]/g, "");
    if (digits === "") {
      setRangeMeterDraft(null);
      return rangeSuggestedMeter[field];
    }
    setRangeMeterDraft({ ...rangeMeter, [field]: String(Math.max(1, Math.round(Number(digits) || 0))) });
  };

  function blurOnEnter(event) {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    event.target.blur();
  }

  function commitCopyRange(event) {
    // Let users type both endpoints before interpreting a descending selection.
    if (event.currentTarget.closest(".sequencer-copy-block__range-controls").contains(event.relatedTarget)) return;
    const clamp = n => Math.max(1, Math.min(snapshots.length || 1, Math.round(n)));
    const from = clamp(start);
    const to = clamp(end);
    if (start && end && from > to) {
      setReverseRange(true);
      setCopyRangeStart(String(to));
      setCopyRangeEnd(String(from));
    } else {
      if (copyRangeStart) setCopyRangeStart(String(from));
      if (copyRangeEnd) setCopyRangeEnd(String(to));
    }
    setRangeCommitTick(tick => tick + 1);
  }

  const derivedInsertBarBeat = useMemo(() => {
    const position = Math.round(Number(copyInsertPosition) || 1);
    return absolutePositionToBarBeat(position, sortedBars, 1, 9, terminalBarlinePosition);
  }, [copyInsertPosition, sortedBars, terminalBarlinePosition]);

  const derivedInsertBarNumber = derivedInsertBarBeat?.barNumber ?? 1;
  const insertIsInsideBar = useMemo(() => {
    const position = Math.round(Number(copyInsertPosition) || 1);
    return (
      !sortedBars.some((bar) => Math.abs((Number(bar?.position) || 0) - position) < 1e-9) &&
      position > 1 &&
      position <= snapshots.length
    );
  }, [copyInsertPosition, snapshots.length, sortedBars]);

  useEffect(() => {
    setCopyInsertBarNumber(
      insertIsInsideBar ? `[${derivedInsertBarNumber}]` : String(derivedInsertBarNumber),
    );
  }, [derivedInsertBarNumber, insertIsInsideBar]);

  const resolvedCopyRange = useMemo(
    () =>
      resolveSnapshotCopyRange({
        snapshots,
        bars,
        startPosition: rangeStart,
        endPosition: rangeEnd,
        includeBars: copyIncludeBars,
      }),
    [bars, copyIncludeBars, rangeEnd, rangeStart, snapshots],
  );

  const resolvedDeleteRange = resolveSnapshotCopyRange({
    snapshots,
    startPosition: copyRangeStart,
    endPosition: copyRangeEnd,
  });

  const selection = {
    startPosition: rangeStart, endPosition: rangeEnd,
    includeBars: copyIncludeBars, includeTempi: copyIncludeTempi, includeRepeats: copyIncludeRepeats,
    ...(snapSelected && snapRange && { snapRange }),
    resetNoteOffsets, articulation: articulation || null,
    ...(addBars && { addMeter: { numerator: Number(rangeMeter.numerator), denominator: Number(rangeMeter.denominator) } }),
    ...(deleteMarkers && { deleteMarkers: true }),
    ...(!invalidInterval && cents !== 0 && transposition && { transposition }),
  };
  const hasChanges = !!selection.snapRange || resolvedCopyRange.reversed || resetNoteOffsets || !!articulation ||
    addBars || deleteMarkers || !!selection.transposition;
  const movingBars = addBars || (copyIncludeBars && !deleteMarkers);
  const validSelection = (!snapSelected || !!snapRange) && !invalidInterval && rangeActive;

  // The controls that shape a copy. While the copy is linked, a change here
  // prepares it again from the score kept at Copy.
  const copyReversed = resolvedCopyRange.reversed === true;
  const copyMeterNumerator = addBars ? Number(rangeMeter.numerator) : null;
  const copyMeterDenominator = addBars ? Number(rangeMeter.denominator) : null;
  const copyTransposition = selection.transposition ?? null;
  const copySettings = useMemo(() => ({
    reversed: copyReversed,
    includeBars: copyIncludeBars, includeTempi: copyIncludeTempi, includeRepeats: copyIncludeRepeats,
    resetNoteOffsets, articulation: articulation || null,
    addMeter: copyMeterNumerator == null ? null
      : { numerator: copyMeterNumerator, denominator: copyMeterDenominator },
    deleteMarkers, transposition: copyTransposition, snap: snapSelected,
  }), [copyReversed, copyIncludeBars, copyIncludeTempi, copyIncludeRepeats, resetNoteOffsets, articulation,
    copyMeterNumerator, copyMeterDenominator, deleteMarkers, copyTransposition, snapSelected]);
  const snapRangeRef = useRef(snapRange);
  snapRangeRef.current = snapRange;

  // Whether the copy still covers the selected snapshots of an unedited score.
  // Typing in Start or End is not yet a range change.
  const selectedLower = resolvedCopyRange.valid ? resolvedCopyRange.requestedStartPosition : null;
  const selectedUpper = resolvedCopyRange.valid ? resolvedCopyRange.requestedEndPosition : null;
  const clipboardLink = clipboard?.link ?? null;
  const clipboardSpan = clipboard?.block?.range ?? null;
  const clipboardLinked = useMemo(
    () => clipboardLinkHolds(clipboardLink, { snapshots, bars, tempi, repeats },
      selectedLower, selectedUpper, clipboardSpan),
    [clipboardLink, snapshots, bars, tempi, repeats, selectedLower, selectedUpper, clipboardSpan]);
  // Copy has nothing to do while the linked copy was prepared with the current settings.
  const copyUpToDate = clipboardLinked && sameCopySettings(clipboard.settings, copySettings);

  // Range and settings changes are resolved together: a completed change of
  // range unlinks the copy, and only a copy that still covers the selection
  // follows the controls. Transposition and meter fields apply on Enter or
  // when left, not on each keystroke.
  useEffect(() => {
    const current = clipboardRef.current;
    if (!current?.link) return;
    const focused = document.activeElement;
    if (!clipboardLinked) {
      if (!focused?.closest?.(".sequencer-copy-block__range-controls")) unlinkClipboard();
      return;
    }
    if (focused?.closest?.("[data-copy-draft]")) return;
    if (!validSelection || sameCopySettings(current.settings, copySettings)) return;
    // Snap turned on uses the tuning current now; turned off, it forgets the tuning.
    const snap = copySettings.snap ? current.link.snap ?? snapRangeRef.current?.() ?? null : null;
    const prepared = prepareClipboard({ ...current.link, snap }, copySettings);
    if (!prepared) {
      setCopyInsertStatus("The copy keeps its previous settings: these changes cannot be applied to it.");
      return;
    }
    setClipboard(prepared);
  }, [clipboardLinked, copySettings, validSelection, rangeCommitTick, draftCommitTick,
    unlinkClipboard, setCopyInsertStatus]);

  const history = useRangeHistory({
    snapshots, bars, repeats, tempi, mode: normalizedManualArpeggiation.mode,
    start: resolvedCopyRange.startPosition, end: resolvedCopyRange.endPosition,
  });

  const copyInsertAtBarBoundary = useMemo(() => {
    const position = Math.round(Number(copyInsertPosition) || 0);
    if (position === 1 || position === snapshots.length + 1) return true;
    return bars.some((bar) => Math.abs((Number(bar?.position) || 0) - position) < 1e-9);
  }, [bars, copyInsertPosition, snapshots.length]);

  const markerNotice = useMemo(() => {
    if (!rangeActive || !(copyIncludeRepeats || copyIncludeTempi)) return "";
    const { skipped, cuts } = inspectRangeMarkers(resolvedCopyRange,
      copyIncludeRepeats ? repeats : [], copyIncludeTempi ? tempi : []);
    const messages = [];
    if (skipped.length) messages.push(`Skipping incomplete repeat signs at ${skipped.map(m => m.position).join(", ")}.`);
    if (cuts.length) messages.push(`Tempo ramp trimmed at ${cuts.join(" and ")}.`);
    return messages.join(" ");
  }, [rangeActive, resolvedCopyRange, copyIncludeRepeats, copyIncludeTempi, repeats, tempi]);

  const copySummaryText = useMemo(() => {
    if (!rangeActive) return "";
    return describeSnapshotSelection(resolvedCopyRange, inspectSnapshotSelection(resolvedCopyRange, {
      bars, tempi, repeats, snapshots,
      includeBars: copyIncludeBars, includeTempi: copyIncludeTempi, includeRepeats: copyIncludeRepeats,
    }));
  }, [rangeActive, resolvedCopyRange, bars, tempi, repeats, snapshots,
    copyIncludeBars, copyIncludeTempi, copyIncludeRepeats]);
  // Deleting never expands to full bars: name its range when it differs.
  // Delete removes the exact range even when Bars widens the others: name it then.
  const deleteScope = rangeActive && resolvedDeleteRange.valid &&
    (resolvedDeleteRange.startPosition !== resolvedCopyRange.startPosition ||
      resolvedDeleteRange.endPosition !== resolvedCopyRange.endPosition)
    ? ` (${formatSnapshotSpan(resolvedDeleteRange.startPosition, resolvedDeleteRange.endPosition)})`
    : "";

  // The question names what Yes deletes; a change to the range or the marker
  // choices withdraws an open question rather than changing what it deletes.
  const deleteRangeName = resolvedDeleteRange.valid
    ? `${resolvedDeleteRange.length === 1 ? "snapshot" : "snapshots"} ` +
      formatSnapshotSpan(resolvedDeleteRange.startPosition, resolvedDeleteRange.endPosition)
    : "range";
  const deleteMarkerNames = [copyIncludeBars && "bars", copyIncludeRepeats && "repeats", copyIncludeTempi && "tempi"]
    .filter(Boolean);
  const deleteQuestion = `Delete ${deleteRangeName}` +
    (deleteMarkerNames.length ? ` with their ${deleteMarkerNames.join(", ")}` : "") + "?";
  const deletePromptKey = `${sequenceLoadRevision}:${snapshots.length}:${deleteQuestion}`;

  const resolveBarPositionFromBarNumber = useCallback(
    (rawValue) => {
      const numeric = Math.round(Number(String(rawValue ?? "").replace(/[^\d-]/g, "")) || 0);
      if (!Number.isFinite(numeric) || numeric <= 0) return null;
      const exact = explicitBarPositions.find((entry) => entry.barNumber === numeric);
      return exact?.position ?? null;
    },
    [explicitBarPositions],
  );

  function handleCopySnapshotBlock() {
    if (!validSelection) return;
    const link = captureClipboardLink({
      snapshots, bars, tempi, repeats, lower: selectedLower, upper: selectedUpper,
      snap: snapSelected ? snapRange?.() ?? null : null,
    });
    const prepared = prepareClipboard(link, copySettings);
    if (!prepared) {
      setCopyInsertStatus("Unable to copy the selected range. Check the transposition.");
      return;
    }
    setClipboard(prepared);
    setCopyInsertStatus("");
  }

  function handleInsertSnapshotBlock() {
    if (!copiedSnapshotBlock) {
      setCopyInsertStatus("Copy a snapshot range first.");
      return;
    }
    const position = Number(copyInsertPosition);
    if (!Number.isInteger(position) || position < 1 || position > snapshots.length + 1) {
      setCopyInsertStatus("Choose a valid insert slot.");
      return;
    }
    const result = onInsertSnapshotCopyBlock?.(copiedSnapshotBlock, position);
    if (result === "bar-boundary-required") {
      setCopyInsertStatus(
        "Bar-inclusive insertion must start at a bar marker, the beginning, or the end.",
      );
      return;
    }
    if (typeof result === "string" && result) {
      setCopyInsertStatus("Unable to insert the copied snapshot range.");
      return;
    }
    workspaceMutationViewportRef.current = result?.focus ?? null;
    if (result?.focus?.kind === "snapshot") {
      copyRangeSelectionKeyRef.current = JSON.stringify([
        result.focus.snapshotId,
        result.focus.snapshotIndex,
      ]);
    }
    if (copiedSnapshotBlock.articulation) onManualArpeggiationChange?.({ mode: "per-snapshot" });
    unlinkClipboard();
    resetTransforms();
    setCopyRangeStart(String(position));
    setCopyRangeEnd(String(position + copiedSnapshotBlock.length - 1));
    history.record(result, position, position + copiedSnapshotBlock.length - 1, copiedSnapshotBlock.articulation);
    setCopyInsertStatus(
      `Inserted ${copiedSnapshotBlock.length} snapshot${copiedSnapshotBlock.length === 1 ? "" : "s"} at slot ${position}.`,
      "insertion",
    );
  }

  const { editCommitTick, editCommitContext, notifyEditCommitted, runTransportAction } =
    useEditCommitTransportController({
      snapshots,
    });

  const sequencePlaybackActive = playhead?.stopped === false || (playhead?.stopped == null && playingSnapshotId != null);
  const soundingAttackEventIds = useMemo(() => {
    return deriveSoundingAttackEventIds({
      sequencePlaybackActive,
      playheadMarkerIndex,
      renderedSnapshots,
      sortedBars,
      sortedTempi,
      activeSnapshotId,
      playingSnapshotId,
      sequenceEvents,
    });
  }, [
    activeSnapshotId,
    playingSnapshotId,
    playheadMarkerIndex,
    renderedSnapshots,
    sequenceEvents,
    sequencePlaybackActive,
    sortedBars,
    sortedTempi,
  ]);
  const cueExpandedSnapshotIdsAt = useCallback(
    (cueIndexZeroBased) => {
      return buildCueExpandedSnapshotIdsAt(
        cueIndexZeroBased,
        renderedSnapshots,
        sortedBars,
        sortedTempi,
        sequenceEvents,
      );
    },
    [renderedSnapshots, sequenceEvents, sortedBars, sortedTempi],
  );
  const cueExpandedSnapshotIds = useMemo(() => {
    return deriveCueExpandedSnapshotIds({
      activeCueIndex,
      cueExpandedSnapshotIdsAt,
      sequenceEvents,
      soundingAttackEventIds,
    });
  }, [activeCueIndex, cueExpandedSnapshotIdsAt, sequenceEvents, soundingAttackEventIds]);

  const presentTimedCue = timedVisualUpdates.present;

  // Keep the manual handoff target scoped to the playback model that created it.
  const transportSession = useMemo(() => ({ playbackRuntimeToken, stopTarget: null, manualPaused: false }), [playbackRuntimeToken]);
  const readRenderedNavigation = useCallback(() => ({
    pendingTransportSelection, snapshotCount: snapshots.length,
    playhead: { stepIndex: playhead?.stepIndex ?? -1, markerIndex: playheadMarkerIndex,
      barIndex: selectedBarIndex, stopped: !sequencePlaybackActive },
  }), [pendingTransportSelection, snapshots.length, playhead?.stepIndex, playheadMarkerIndex,
    selectedBarIndex, sequencePlaybackActive]);
  const {
    timedTransportUiState,
    getTimedTransportDisplay, getTimedTransportStatus,
    handleTimedTransportPlayPause,
    handleTimedTransportPause,
    handleTimedTransportStop,
    previewTimedTransportSpeed,
    recordTimedTransportDiagnostic,
  } = useTimedTransportController({
    transportSession,
    getLiveNavigation: getLiveNavigation ?? readRenderedNavigation,
    timedPlaybackBursts,
    timedCueTriggers,
    timedCueTriggerBySourceIndex,
    playbackRuntimeToken,
    timedTriggerToken,
    sequencePlaybackSpeed,
    sequencePlayRepeats,
    selectedBarIndex,
    sortedBars,
    formatTransportClock,
    formatTransportBarBeat,
    describeTransportTempo,
    onCueSequenceCue,
    onCueSequenceSnapshot,
    onSelectSequenceBar,
    onPlayCue,
    onPlayTimedCue,
    onPresentTimedCue: presentTimedCue,
    onStopSnapshot,
    getTimedTransportClockSeconds,
  });
  useEffect(() => {
    if (!timedTransportStopRef) return undefined;
    timedTransportStopRef.current = handleTimedTransportStop;
    return () => {
      if (timedTransportStopRef.current === handleTimedTransportStop) {
        timedTransportStopRef.current = null;
      }
    };
  }, [handleTimedTransportStop, timedTransportStopRef]);
  useEffect(() => {
    if (!timedTransportPauseRef) return undefined;
    timedTransportPauseRef.current = handleTimedTransportPause;
    return () => {
      if (timedTransportPauseRef.current === handleTimedTransportPause) {
        timedTransportPauseRef.current = null;
      }
    };
  }, [handleTimedTransportPause, timedTransportPauseRef]);
  const viewportOwner = resolveSequencerViewportOwner({
    timedPlaybackRunning: timedTransportUiState.running,
  });
  const timedPlaybackOwnsViewport = viewportOwner === SEQUENCER_VIEWPORT_OWNER_TIMED_PLAYBACK;
  // UI controllers: scroll tracking, timed transport, and row draft editing
  // are split out so this component can remain a composition layer.
  const {
    playbackRowRef,
    scrollPanelRef,
    snapshotRowRefs,
    barRowRefs,
    eventRowRefs,
    transportScrollTargetRef,
    armPendingSnapshot,
    armPendingCue,
    resetSequencePlayheadAndScrollTop,
    scrollNodeIntoPanel,
    scrollNodesIntoPanel,
    cancelNavigationAutoscroll,
    refreshPendingSnapshotAlignment,
  } = useSequencerAutoscroll({
    panelActive: workspaceVisible && !controllerOnly,
    autoScrollEnabled,
    activeCueIndex,
    manageActiveCueViewport: true,
    activeSnapshotId,
    manageActiveSnapshotViewport: true,
    playheadIsOff,
    snapshots,
    sequenceEvents,
    sequenceCueGroups,
    sequenceRepeatSections,
    cueExpandedSnapshotIds,
    cueExpandedSnapshotIdsAt,
    firstStructuralScrollKey,
    repeatStartKeyAtPosition,
    onCueSequenceSnapshot,
    onCueSequenceCue,
    onSelectSequenceBar,
    onResetSequencePlayhead,
    bottomOverlayRef: sequenceSaveRowRef,
    recordTimedTransportDiagnostic,
  });

  const bindScrollPanel = useCallback(
    (node) => {
      const previousPanel = scrollPanelRef.current;
      if (!(node instanceof HTMLElement) && previousPanel instanceof HTMLElement) {
        if (scrollPositionRef && !previousPanel.closest("[hidden]"))
          scrollPositionRef.current = previousPanel.scrollTop;
      }
      scrollPanelRef.current = node;
      if (node instanceof HTMLElement && scrollPositionRef) {
        const restoredTop = Number(scrollPositionRef.current);
        node.scrollTop = Number.isFinite(restoredTop) ? Math.max(0, restoredTop) : 0;
      }
    },
    [scrollPanelRef, scrollPositionRef],
  );
  useLayoutEffect(() => {
    const panel = scrollPanelRef.current;
    if (!controllerOnly && workspaceVisible && panel) return watchTableEditVisibility(panel);
  }, [controllerOnly, workspaceVisible, scrollPanelRef]);

  const rememberScrollPosition = useCallback(
    (event) => {
      if (!scrollPositionRef || !workspaceVisible || event.currentTarget?.closest("[hidden]")) return;
      scrollPositionRef.current = Math.max(0, Number(event.currentTarget?.scrollTop) || 0);
    },
    [scrollPositionRef, workspaceVisible],
  );
  useLayoutEffect(() => {
    const panel = scrollPanelRef.current;
    if (!(panel instanceof HTMLElement) || !scrollPositionRef || !workspaceVisible) return undefined;
    const restoredTop = Number(scrollPositionRef.current);
    panel.scrollTop = Number.isFinite(restoredTop) ? Math.max(0, restoredTop) : 0;
    return () => {
      if (!panel.closest("[hidden]")) scrollPositionRef.current = panel.scrollTop;
    };
  }, [scrollPanelRef, scrollPositionRef, workspaceVisible]);

  const measureSequenceBottomOcclusion = useCallback(() => {
    const visiblePanel = visibleElementBounds(scrollPanelRef.current);
    return bottomOcclusionHeight(
      visiblePanel,
      sequenceSaveRowRef.current,
      sequenceSaveFooterClearance,
    );
  }, [scrollPanelRef, sequenceSaveFooterClearance]);
  useLayoutEffect(() => {
    const saveRow = sequenceSaveRowRef.current;
    if (!(saveRow instanceof HTMLElement)) {
      setSequenceSaveFooterClearance(0);
      return undefined;
    }
    const updateClearance = () => {
      const rect = saveRow.getBoundingClientRect();
      const style = window.getComputedStyle(saveRow);
      const rowHeight = Math.max(
        0,
        Number(rect.height) || Number(saveRow.offsetHeight) || Number(saveRow.clientHeight) || 0,
      );
      const bottomInset = Math.max(0, Number.parseFloat(style.bottom) || 0);
      const nextClearance = Math.ceil(rowHeight + bottomInset + 6);
      setSequenceSaveFooterClearance((current) =>
        current === nextClearance ? current : nextClearance,
      );
    };
    updateClearance();
    const resizeObserver =
      typeof ResizeObserver === "function" ? new ResizeObserver(updateClearance) : null;
    resizeObserver?.observe(saveRow);
    window.addEventListener("resize", updateClearance);
    window.visualViewport?.addEventListener?.("resize", updateClearance);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateClearance);
      window.visualViewport?.removeEventListener?.("resize", updateClearance);
    };
  }, [sequenceSaveActionState.label, sequenceSaveActionState.visible, topSequenceSaveVisible]);
  const stopSnapshotDragAutoscroll = useCallback(() => {
    if (dragAutoscrollFrameRef.current != null) {
      window.cancelAnimationFrame(dragAutoscrollFrameRef.current);
    }
    dragAutoscrollFrameRef.current = null;
    dragAutoscrollPointerYRef.current = null;
    dragAutoscrollPreviousTimeRef.current = null;
    if (dragAutoscrollDiagnosticActiveRef.current) {
      const panel = scrollPanelRef.current;
      const currentTop = panel instanceof HTMLElement ? panel.scrollTop : null;
      appendPersistedSequencerCrashDiagnostic(
        {
          type: "snapshot-drag-edge-scroll-stopped",
          detail: "Stopped snapshot drag edge scrolling",
          context: {
            source: "sequencer",
            snapshotId: dragIdRef.current,
            dragStage: "edge-scroll-stopped",
            scrollTop: currentTop,
            scrollDelta:
              currentTop == null || dragAutoscrollDiagnosticStartTopRef.current == null
                ? null
                : currentTop - dragAutoscrollDiagnosticStartTopRef.current,
            dragDurationMs:
              dragAutoscrollDiagnosticStartedAtRef.current == null
                ? null
                : performance.now() - dragAutoscrollDiagnosticStartedAtRef.current,
            snapshotCountBefore: snapshots.length,
            ...readSequencerDiagnosticMemory(),
          },
        },
        globalThis.sessionStorage,
        { immediate: true },
      );
    }
    dragAutoscrollDiagnosticActiveRef.current = false;
    dragAutoscrollDiagnosticStartedAtRef.current = null;
    dragAutoscrollDiagnosticStartTopRef.current = null;
  }, [scrollPanelRef, snapshots.length]);
  const updateSnapshotDragAutoscroll = useCallback(
    (pointerY) => {
      if (dragIdRef.current == null || !Number.isFinite(Number(pointerY))) return;
      dragAutoscrollPointerYRef.current = Number(pointerY);
      if (dragAutoscrollFrameRef.current != null) return;
      const step = (timestamp) => {
        dragAutoscrollFrameRef.current = null;
        if (dragIdRef.current == null) {
          stopSnapshotDragAutoscroll();
          return;
        }
        const panel = scrollPanelRef.current;
        const visiblePanel = visibleElementBounds(panel);
        if (!(panel instanceof HTMLElement) || visiblePanel == null || visiblePanel.height <= 0) {
          stopSnapshotDragAutoscroll();
          return;
        }
        const bottomOcclusion = measureSequenceBottomOcclusion();
        const velocity = deriveDragAutoscrollVelocity({
          pointerY: dragAutoscrollPointerYRef.current,
          visibleTop: visiblePanel.top,
          visibleBottom: Math.max(visiblePanel.top, visiblePanel.bottom - bottomOcclusion),
        });
        if (velocity === 0) {
          dragAutoscrollPreviousTimeRef.current = null;
          return;
        }
        const previousTime = dragAutoscrollPreviousTimeRef.current;
        const elapsedMs =
          previousTime == null ? 16 : Math.min(40, Math.max(8, timestamp - previousTime));
        dragAutoscrollPreviousTimeRef.current = timestamp;
        const previousTop = panel.scrollTop;
        if (!dragAutoscrollDiagnosticActiveRef.current) {
          dragAutoscrollDiagnosticActiveRef.current = true;
          dragAutoscrollDiagnosticStartedAtRef.current = performance.now();
          dragAutoscrollDiagnosticStartTopRef.current = previousTop;
          appendPersistedSequencerCrashDiagnostic(
            {
              type: "snapshot-drag-edge-scroll-started",
              detail: "Started snapshot drag edge scrolling",
              context: {
                source: "sequencer",
                snapshotId: dragIdRef.current,
                dragStage: "edge-scroll-started",
                pointerY: dragAutoscrollPointerYRef.current,
                scrollTop: previousTop,
                scrollVelocity: velocity,
                snapshotCountBefore: snapshots.length,
                ...readSequencerDiagnosticMemory(),
              },
            },
            globalThis.sessionStorage,
            { immediate: true },
          );
        }
        const maximumTop = Math.max(0, panel.scrollHeight - panel.clientHeight);
        const nextTop = Math.max(
          0,
          Math.min(maximumTop, previousTop + (velocity * elapsedMs) / 1000),
        );
        if (Math.abs(nextTop - previousTop) < 0.25) return;
        panel.scrollTop = nextTop;
        dragAutoscrollFrameRef.current = window.requestAnimationFrame(step);
      };
      dragAutoscrollFrameRef.current = window.requestAnimationFrame(step);
    },
    [measureSequenceBottomOcclusion, scrollPanelRef, snapshots.length, stopSnapshotDragAutoscroll],
  );

  useEffect(() => stopSnapshotDragAutoscroll, [stopSnapshotDragAutoscroll]);

  const settleDragRendering = useCallback(() => {
    setDragRenderSettling(true);
    if (dragRenderSettlementFrameRef.current != null) {
      window.cancelAnimationFrame(dragRenderSettlementFrameRef.current);
    }
    dragRenderSettlementFrameRef.current = window.requestAnimationFrame(() => {
      dragRenderSettlementFrameRef.current = window.requestAnimationFrame(() => {
        dragRenderSettlementFrameRef.current = null;
        setDragRenderSettling(false);
      });
    });
  }, []);

  useEffect(
    () => () => {
      if (dragRenderSettlementFrameRef.current != null) {
        window.cancelAnimationFrame(dragRenderSettlementFrameRef.current);
      }
    },
    [],
  );

  const presentManualCue = useCallback(
    (cueIndex, { autoScroll = true } = {}) => {
      const numericCueIndex = Number(cueIndex);
      if (!Number.isInteger(numericCueIndex)) return;
      const cueGroup = sequenceCueGroups[numericCueIndex];
      if (!cueGroup) return;

      const soundingAfter = sequenceRuntime.playbackNotesByCueIndex[numericCueIndex] ?? [];
      manualReadoutRef.current = {
        source: navigationReadoutDefaultsRef.current,
        snapshot: String(cueGroup.snapshotIndex),
        cue: String(numericCueIndex),
      };
      timedVisualCueHandlerRef.current?.(
        numericCueIndex,
        { sequenceTime: cueGroup.time },
        { sequenceTime: cueGroup.time, soundingAfter },
        { autoScroll, mode: "manual" },
      );
    },
    [sequenceCueGroups, sequenceRuntime.playbackNotesByCueIndex],
  );

  const playManualCueResponsively = useCallback(
    (cueIndex) => {
      const numericCueIndex = Number(cueIndex);
      if (!Number.isInteger(numericCueIndex)) return;

      // Sound first. App deliberately postpones its large editor-state commit,
      // while this component updates the small playback presentation directly.
      onPlayCue?.(numericCueIndex, { deferUi: true });
      presentManualCue(numericCueIndex);
    },
    [onPlayCue, presentManualCue],
  );

  const presentManualSnapshot = useCallback(
    (snapshotIndex) => {
      const numericSnapshotIndex = Number(snapshotIndex);
      if (!Number.isInteger(numericSnapshotIndex)) return;
      const snapshotId = snapshots[numericSnapshotIndex]?.id ?? null;
      if (snapshotId == null) return;
      manualReadoutRef.current = {
        source: navigationReadoutDefaultsRef.current,
        snapshot: String(numericSnapshotIndex),
      };

      timedHighlightPresenterRef.current?.present({
        snapshotId,
        // Snapshot triggers attack its notes together. Update mounted ON rows
        // through the small presenter, ahead of the next-frame App commit.
        soundingEventIds: (snapshotEventsById.get(snapshotId) ?? [])
          .filter(event => event.kind === "attack")
          .map(event => event.eventId),
        mode: "manual",
      });
      timedReadoutPresenterRef.current?.present({ snapshotIndex: numericSnapshotIndex });
    },
    [snapshots, snapshotEventsById],
  );

  // Snapshots whose pitch frame header is open (details expanded). Kept here so
  // the open state survives virtual remounts and enters the row geometry.
  const [expandedPitchFrameIds, setExpandedPitchFrameIds] = useState(() => new Set());
  const onTogglePitchFrame = useCallback((snapshotId, open) => {
    setExpandedPitchFrameIds((current) => {
      if (current.has(snapshotId) === open) return current;
      const next = new Set(current);
      if (open) next.add(snapshotId);
      else next.delete(snapshotId);
      return next;
    });
  }, []);
  const virtualSequenceItems = useMemo(
    () =>
      renderedSnapshots.map((snapshot, index) => {
        const pitchFrameHeader =
          snapshot.pitchFrame != null &&
          (index === 0 ||
            sequencePitchFrameKey(snapshot.pitchFrame) !==
              sequencePitchFrameKey(renderedSnapshots[index - 1]?.pitchFrame));
        const frameHeader = !pitchFrameHeader
          ? "none"
          : expandedPitchFrameIds.has(snapshot.id)
            ? "expanded"
            : "collapsed";
        const snapshotEvents = snapshotEventsById.get(snapshot.id) ?? [];
        const embeddedStructuralKeys = new Set(
          snapshotEvents
            .filter(
              (event) =>
                event.type === "bar" ||
                event.type === "tempo" ||
                event.type === "repeat-start" ||
                event.type === "repeat-end",
            )
            .map((event) => structuralEventRenderKey(event)),
        );
        const outsideStructuralMarkers = (structuralMarkersByDisplayBucket.get(index) ?? []).filter(
          (marker) => !embeddedStructuralKeys.has(structuralEventRenderKey(marker)),
        );
        const structuralCount = outsideStructuralMarkers.length;
        const visibleTempoMarkers = [
          ...snapshotEvents.filter((event) => event.type === "tempo"),
          ...outsideStructuralMarkers.filter((marker) => marker.structuralType === "tempo"),
        ];
        const transitionCueCount = visibleTempoMarkers.filter((tempo) =>
          tempoTransitionCueMap.has(tempo.tempoId ?? tempo.id),
        ).length;
        const measurementToken = [
          snapshotEvents.length,
          structuralCount,
          transitionCueCount,
          frameHeader,
        ].join(":");
        return {
          key: snapshot.id,
          snapshot,
          pitchFrameHeader,
          pitchFrameExpanded: frameHeader === "expanded",
          measurementToken,
          estimatedSize: estimateSequenceGroupHeight({
            eventCount: snapshotEvents.length,
            structuralCount,
            transitionCueCount,
            frameHeader,
          }),
        };
      }),
    [
      expandedPitchFrameIds,
      renderedSnapshots,
      snapshotEventsById,
      structuralMarkersByDisplayBucket,
      tempoTransitionCueMap,
    ],
  );
  const virtualSequenceListRef = useRef(null);
  const renderedSnapshotIndexById = useMemo(
    () => new Map(renderedSnapshots.map((snapshot, index) => [snapshot.id, index])),
    [renderedSnapshots],
  );
  // The snapshot holding the focused edit field stays rendered until the edit
  // resolves: an unfinished value lives in the DOM input and would be lost if
  // scrolling or playback following unmounted its row.
  const [focusedEditSnapshotId, setFocusedEditSnapshotId] = useState(null);
  const trackEditFocus = useCallback((event) => {
    const field = event.target;
    if (!(field instanceof HTMLElement) || !field.matches?.(SEQUENCER_EDIT_INPUT_SELECTOR)) return;
    const item = field.closest?.("[data-snapshot-id]");
    if (!item) return;
    const id = item.dataset.snapshotId;
    if (event.type === "focusin") {
      setFocusedEditSnapshotId(id);
      return;
    }
    const next = event.relatedTarget;
    if (next instanceof HTMLElement && item.contains(next) && next.matches(SEQUENCER_EDIT_INPUT_SELECTOR)) return;
    setFocusedEditSnapshotId((current) => (current === id ? null : current));
  }, []);
  // Native focusin/focusout in the capture phase: the row fields stop the
  // propagation of their own focus events, so a bubbling listener would miss them.
  const bindVirtualSequenceList = useCallback(
    (node) => {
      const previous = virtualSequenceListRef.current;
      if (previous === node) return;
      if (previous instanceof HTMLElement) {
        previous.removeEventListener("focusin", trackEditFocus, true);
        previous.removeEventListener("focusout", trackEditFocus, true);
      }
      if (!node) setFocusedEditSnapshotId(null);
      virtualSequenceListRef.current = node;
      if (node instanceof HTMLElement) {
        node.addEventListener("focusin", trackEditFocus, true);
        node.addEventListener("focusout", trackEditFocus, true);
      }
    },
    [trackEditFocus],
  );
  const virtualPinnedIndexes = useMemo(() => {
    const pinnedIds = [selectedSnapshotId, activeSnapshotId, playingSnapshotId, draggedId];
    const indexes = [];
    for (const id of pinnedIds) {
      const index = id == null ? undefined : renderedSnapshotIndexById.get(id);
      if (index != null) indexes.push(index);
    }
    if (focusedEditSnapshotId != null) {
      // The id comes from a data attribute, so as text.
      const index =
        renderedSnapshotIndexById.get(focusedEditSnapshotId) ??
        renderedSnapshotIndexById.get(Number(focusedEditSnapshotId));
      if (index != null) indexes.push(index);
    }
    const selectedBarBucket = barDisplayBucket(sortedBars[selectedBarIndex]?.position);
    if (selectedBarBucket >= 0 && selectedBarBucket < renderedSnapshots.length) {
      indexes.push(selectedBarBucket);
    }
    return indexes;
  }, [
    activeSnapshotId,
    draggedId,
    focusedEditSnapshotId,
    playingSnapshotId,
    renderedSnapshotIndexById,
    renderedSnapshots.length,
    selectedBarIndex,
    selectedSnapshotId,
    sortedBars,
  ]);
  const virtualSequenceMode = sequenceVirtualizationMode(
    timedPlaybackOwnsViewport,
    draggedId != null || draggedEventId != null || draggedBarId != null || dragRenderSettling,
  );
  const sequenceVirtualization = useSequenceVirtualization({
    panelActive: workspaceVisible && !controllerOnly,
    scrollPanelRef,
    contentRef: virtualSequenceListRef,
    items: virtualSequenceItems,
    pinnedIndexes: virtualPinnedIndexes,
    revision: sequenceRuntime.runtimeInstanceId,
    // Manual editing gets a wider, measured window so structural changes such
    // as snapshot deletion promptly rebuild accurate spacer geometry. Timed
    // playback keeps the smaller estimate-only path to avoid measurement and
    // mount churn on the main thread while cues advance.
    measureRows: virtualSequenceMode.measureRows,
    overscan: virtualSequenceMode.overscan,
  });
  const {
    layout: virtualSequenceLayout,
    measureItem: measureVirtualSequenceItem,
    scrollIndexIntoView: scrollVirtualSequenceIndexIntoView,
    cancelPendingStartAnchor: cancelVirtualSequenceAnchor,
    releaseStartAnchorLayout: releaseVirtualSequenceAnchor,
  } = sequenceVirtualization;
  const handleTransportWheel = useCallback(
    (event) => {
      const deltaY = Number(event.deltaY) || 0;
      if (!deltaY || event.ctrlKey || event.defaultPrevented ||
          Math.abs(deltaY) < Math.abs(Number(event.deltaX) || 0)) return;
      if (event.target instanceof HTMLSelectElement) event.target.blur();
      // PLAY FROM always scrolls the sidebar so settings remain reachable
      // without changing the event list position.
      if (event.target.closest(".sequencer-playback-row--manual")) return;
      const panel = scrollPanelRef.current;
      if (!workspaceVisible || controllerOnly || !(panel instanceof HTMLElement)) return;

      // The sticky transport is a sibling of the list. At either edge leave
      // the wheel to the sidebar so the settings and first row stay reachable.
      const top = panel.scrollTop;
      const limit = panel.scrollHeight - panel.clientHeight;
      if (limit <= 0 || (deltaY < 0 ? top <= 0 : top >= limit)) return;
      if (event.cancelable) event.preventDefault();
      cancelNavigationAutoscroll();
      cancelVirtualSequenceAnchor();
      const multiplier =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? panel.clientHeight : 1;
      panel.scrollTop = Math.max(0, Math.min(limit, top + deltaY * multiplier));
    },
    [cancelNavigationAutoscroll, cancelVirtualSequenceAnchor, controllerOnly, scrollPanelRef, workspaceVisible],
  );
  const materializeVirtualViewport = useCallback(
    (firstIndex, lastIndex = firstIndex) => {
      if (virtualSequenceItems.length === 0) return [];
      let first = Math.max(0, Math.min(virtualSequenceItems.length - 1, Number(firstIndex)));
      let last = Math.max(first, Math.min(virtualSequenceItems.length - 1, Number(lastIndex)));
      const panelHeight =
        scrollPanelRef.current instanceof HTMLElement
          ? scrollPanelRef.current.clientHeight || 640
          : 640;
      const paddingBudget = panelHeight + SEQUENCE_VIRTUALIZATION_OVERSCAN_PX;
      let beforeHeight = 0;
      while (first > 0 && beforeHeight < paddingBudget) {
        first -= 1;
        beforeHeight += Math.max(1, Number(virtualSequenceItems[first]?.estimatedSize) || 1);
      }
      let afterHeight = 0;
      while (last < virtualSequenceItems.length - 1 && afterHeight < paddingBudget) {
        last += 1;
        afterHeight += Math.max(1, Number(virtualSequenceItems[last]?.estimatedSize) || 1);
      }
      return Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
    },
    [scrollPanelRef, virtualSequenceItems],
  );
  const scrollVirtualSnapshotRowIntoView = useCallback(
    (snapshotId) => {
      const index = renderedSnapshotIndexById.get(snapshotId);
      return index == null ? false : scrollVirtualSequenceIndexIntoView(index);
    },
    [renderedSnapshotIndexById, scrollVirtualSequenceIndexIntoView],
  );

  useLayoutEffect(() => {
    cancelNavigationAutoscroll();
    timedAutoscrollPresenterRef.current?.cancel();
  }, [cancelNavigationAutoscroll, sequenceRuntime.runtimeInstanceId]);
  const prepareSnapshotViewport = useCallback(
    (snapshotIndex) => {
      const numericIndex = Number(snapshotIndex);
      if (
        timedPlaybackOwnsViewport ||
        !autoScrollEnabledRef.current ||
        !Number.isInteger(numericIndex)
      )
        return false;
      const scrollPanel = scrollPanelRef.current;
      const playbackRect =
        playbackRowRef.current instanceof HTMLElement
          ? playbackRowRef.current.getBoundingClientRect()
          : null;
      const panelRect =
        scrollPanel instanceof HTMLElement ? scrollPanel.getBoundingClientRect() : null;
      const stickyTransportOverlap =
        playbackRect == null || panelRect == null
          ? 0
          : Math.max(0, Math.min(playbackRect.bottom, panelRect.bottom) - panelRect.top);
      const materializedIndexes = materializeVirtualViewport(numericIndex);
      releaseVirtualSequenceAnchor();
      return scrollVirtualSequenceIndexIntoView(numericIndex, {
        align: "start",
        topOffset: stickyTransportOverlap + sequencerScrollClearance(),
        bottomOffset: measureSequenceBottomOcclusion(),
        targetIndexes: [numericIndex],
        materializedIndexes,
        retainedIndexes: materializedIndexes,
        requireMeasuredLayout: true,
        applyOnce: true,
      });
    },
    [
      playbackRowRef,
      materializeVirtualViewport,
      releaseVirtualSequenceAnchor,
      scrollPanelRef,
      scrollVirtualSequenceIndexIntoView,
      measureSequenceBottomOcclusion,
      timedPlaybackOwnsViewport,
    ],
  );
  const prepareSequenceEndViewport = useCallback(() => {
    const lastIndex = renderedSnapshots.length - 1;
    if (lastIndex < 0) return false;
    const materializedIndexes = materializeVirtualViewport(lastIndex);
    releaseVirtualSequenceAnchor();
    return scrollVirtualSequenceIndexIntoView(lastIndex, {
      align: "end",
      bottomOffset: measureSequenceBottomOcclusion(),
      targetIndexes: [lastIndex],
      materializedIndexes,
      retainedIndexes: materializedIndexes,
      requireMeasuredLayout: true,
      applyOnce: true,
    });
  }, [
    materializeVirtualViewport,
    measureSequenceBottomOcclusion,
    releaseVirtualSequenceAnchor,
    renderedSnapshots.length,
    scrollVirtualSequenceIndexIntoView,
  ]);
  const jumpSequencePlayheadToEndAndScrollBottom = useCallback(() => {
    transportScrollTargetRef.current = "bar";
    cancelNavigationAutoscroll();
    // Move into the estimated final window immediately, then let the measured
    // end-anchor above correct the viewport to the actual last rendered row.
    const scrollPanel = scrollPanelRef.current;
    if (scrollPanel instanceof HTMLElement) {
      scrollPanel.scrollTop = Math.max(0, scrollPanel.scrollHeight - scrollPanel.clientHeight);
    }
    prepareSequenceEndViewport();
    onJumpSequenceEnd?.();
  }, [
    cancelNavigationAutoscroll,
    onJumpSequenceEnd,
    prepareSequenceEndViewport,
    scrollPanelRef,
    transportScrollTargetRef,
  ]);
  const prepareBarViewport = useCallback(
    (barIndex) => {
      const numericBarIndex = Number(barIndex);
      if (
        timedPlaybackOwnsViewport ||
        !autoScrollEnabledRef.current ||
        !Number.isInteger(numericBarIndex)
      )
        return false;
      const bar = sortedBars[numericBarIndex] ?? null;
      const virtualIndex = barDisplayBucket(bar?.position);
      if (virtualIndex < 0 || virtualIndex >= renderedSnapshots.length) return false;
      const alignAtSequenceEnd =
        virtualIndex === renderedSnapshots.length - 1 &&
        Number(bar?.position) >= snapshots.length + 1;
      const structuralKeys = structuralScrollKeysAtPosition(bar.position);
      const materializedIndexes = materializeVirtualViewport(virtualIndex);
      releaseVirtualSequenceAnchor();
      return scrollVirtualSequenceIndexIntoView(virtualIndex, {
        align: alignAtSequenceEnd ? "end" : "start",
        topOffset: 6,
        bottomOffset: measureSequenceBottomOcclusion(),
        targetIndexes: [virtualIndex],
        materializedIndexes,
        retainedIndexes: materializedIndexes,
        preferredStructuralKey: structuralKeys[0] ?? null,
        targetStructuralKeys: structuralKeys,
        requireMeasuredLayout: true,
        applyOnce: true,
      });
    },
    [
      releaseVirtualSequenceAnchor,
      materializeVirtualViewport,
      measureSequenceBottomOcclusion,
      renderedSnapshots.length,
      scrollVirtualSequenceIndexIntoView,
      snapshots.length,
      sortedBars,
      structuralScrollKeysAtPosition,
      timedPlaybackOwnsViewport,
    ],
  );
  const pendingStructuralViewportRef = useRef(null);
  const queueStructuralViewport = useCallback(
    (position) => {
      const numericPosition = Number(position);
      if (!Number.isFinite(numericPosition)) return;
      pendingStructuralViewportRef.current = {
        position: numericPosition,
        markerCount: structuralScrollKeysAtPosition(numericPosition).length,
      };
    },
    [structuralScrollKeysAtPosition],
  );
  const prepareStructuralPositionViewport = useCallback(
    (position) => {
      const time = Number(position);
      if (timedPlaybackOwnsViewport || !autoScrollEnabledRef.current || !Number.isFinite(time)) {
        return false;
      }
      const snapshotIndex = Math.max(
        0,
        Math.min(renderedSnapshots.length - 1, Math.floor(time) - 1),
      );
      if (renderedSnapshots.length === 0) return false;
      const alignAtSequenceEnd =
        snapshotIndex === renderedSnapshots.length - 1 && time >= snapshots.length + 1;
      const structuralKeys = structuralScrollKeysAtPosition(time);
      if (structuralKeys.length === 0) return false;
      const materializedIndexes = materializeVirtualViewport(snapshotIndex);
      releaseVirtualSequenceAnchor();
      return scrollVirtualSequenceIndexIntoView(snapshotIndex, {
        align: alignAtSequenceEnd ? "end" : "start",
        topOffset: 6,
        bottomOffset: measureSequenceBottomOcclusion(),
        targetIndexes: [snapshotIndex],
        materializedIndexes,
        retainedIndexes: materializedIndexes,
        preferredStructuralKey: structuralKeys[0],
        targetStructuralKeys: structuralKeys,
        requireMeasuredLayout: true,
        applyOnce: true,
      });
    },
    [
      materializeVirtualViewport,
      measureSequenceBottomOcclusion,
      releaseVirtualSequenceAnchor,
      renderedSnapshots.length,
      scrollVirtualSequenceIndexIntoView,
      snapshots.length,
      structuralScrollKeysAtPosition,
      timedPlaybackOwnsViewport,
    ],
  );
  useLayoutEffect(() => {
    const pendingStructuralViewport = pendingStructuralViewportRef.current;
    if (pendingStructuralViewport == null) return;
    const structuralKeys = structuralScrollKeysAtPosition(pendingStructuralViewport.position);
    if (structuralKeys.length <= pendingStructuralViewport.markerCount) return;
    pendingStructuralViewportRef.current = null;
    prepareStructuralPositionViewport(pendingStructuralViewport.position);
  }, [prepareStructuralPositionViewport, structuralScrollKeysAtPosition]);
  const selectSequenceBarWithViewport = useCallback(
    (barIndex) => {
      transportScrollTargetRef.current = "bar";
      prepareBarViewport(barIndex);
      onSelectSequenceBar?.(barIndex);
    },
    [onSelectSequenceBar, prepareBarViewport, transportScrollTargetRef],
  );
  const pendingAddedBarPositionRef = useRef(null);
  useLayoutEffect(() => {
    const pendingPosition = pendingAddedBarPositionRef.current;
    if (!Number.isFinite(pendingPosition)) return;
    const addedBarIndex = sortedBars.findIndex(
      (bar) => Math.abs(Number(bar?.position) - pendingPosition) < 1e-9,
    );
    if (addedBarIndex < 0) return;
    pendingAddedBarPositionRef.current = null;
    transportScrollTargetRef.current = "bar";
    selectSequenceBarWithViewport(addedBarIndex);
  }, [selectSequenceBarWithViewport, sortedBars, transportScrollTargetRef]);
  const armVirtualizedPendingSnapshot = useCallback(
    (snapshotIndex) => {
      prepareSnapshotViewport(snapshotIndex);
      armPendingSnapshot(snapshotIndex, { viewportPrepared: true });
    },
    [armPendingSnapshot, prepareSnapshotViewport],
  );
  useLayoutEffect(() => {
    const previousSnapshotIds = previousSnapshotIdsRef.current;
    const nextSnapshotIds = new Set(snapshots.map((snapshot) => snapshot.id));
    previousSnapshotIdsRef.current = nextSnapshotIds;
    if (nextSnapshotIds.size <= previousSnapshotIds.size) return;
    if (workspaceMutationViewportRef.current != null) return;
    const selectedIndex = snapshots.findIndex(
      (snapshot) => snapshot.id === selectedSnapshotId && !previousSnapshotIds.has(snapshot.id),
    );
    if (selectedIndex < 0) return;
    armVirtualizedPendingSnapshot(selectedIndex);
  }, [armVirtualizedPendingSnapshot, selectedSnapshotId, snapshots]);
  const prepareCueViewport = useCallback(
    (cueIndex, { onApplied = null } = {}) => {
      const numericCueIndex = Number(cueIndex);
      if (
        timedPlaybackOwnsViewport ||
        !autoScrollEnabledRef.current ||
        !Number.isInteger(numericCueIndex)
      )
        return false;
      const cueViewport = deriveCueViewportPlan({
        cueIndexZeroBased: numericCueIndex,
        sequenceEvents,
      });
      const cueSnapshotIds = cueViewport.snapshotIds;
      const overflowEvent =
        cueViewport.overflowEventId == null
          ? null
          : (sequenceEvents.find((event) => event.eventId === cueViewport.overflowEventId) ?? null);
      const cueEventIds = new Set(cueViewport.eventIds);
      // sequenceEvents.snapshotIndex addresses renderedSnapshots. Source
      // snapshot indexes diverge after the runtime inserts display snapshots, so
      // converting these IDs through `snapshots` can anchor a later visible row.
      const cueSnapshotIndexes = [
        ...new Set(
          sequenceEvents
            .filter((event) => cueEventIds.has(event.eventId))
            .map((event) => renderedSnapshotIndexById.get(event.snapshotId))
            .filter(
              (index) => Number.isInteger(index) && index >= 0 && index < renderedSnapshots.length,
            ),
        ),
      ];
      const recentSnapshotId =
        overflowEvent?.snapshotId ??
        resolveCueAnchorSnapshotId({
          activeCueIndex: numericCueIndex + 1,
          sequenceCueGroups,
          sequenceEvents,
          snapshots,
          cueExpandedSnapshotIds: cueSnapshotIds,
        });
      const overflowSnapshotIndex = renderedSnapshotIndexById.get(overflowEvent?.snapshotId);
      const recentSnapshotIndex = Number.isInteger(overflowSnapshotIndex)
        ? overflowSnapshotIndex
        : recentSnapshotId == null
          ? (sequenceCueGroups[numericCueIndex]?.snapshotIndex ?? null)
          : (renderedSnapshotIndexById.get(recentSnapshotId) ?? null);
      if (!Number.isInteger(recentSnapshotIndex) || recentSnapshotIndex < 0) return false;
      const firstRelevantIndex =
        cueSnapshotIndexes.length > 0 ? Math.min(...cueSnapshotIndexes) : recentSnapshotIndex;
      const lastRelevantIndex =
        cueSnapshotIndexes.length > 0 ? Math.max(...cueSnapshotIndexes) : recentSnapshotIndex;
      const relevantIndexes = Array.from(
        { length: lastRelevantIndex - firstRelevantIndex + 1 },
        (_, offset) => firstRelevantIndex + offset,
      );
      const materializedIndexes = materializeVirtualViewport(
        relevantIndexes[0],
        relevantIndexes.at(-1),
      );
      const scrollPanel = scrollPanelRef.current;
      const playbackRect =
        playbackRowRef.current instanceof HTMLElement
          ? playbackRowRef.current.getBoundingClientRect()
          : null;
      const panelRect =
        scrollPanel instanceof HTMLElement ? scrollPanel.getBoundingClientRect() : null;
      const stickyTransportOverlap =
        playbackRect == null || panelRect == null
          ? 0
          : Math.max(0, Math.min(playbackRect.bottom, panelRect.bottom) - panelRect.top);
      return scrollVirtualSequenceIndexIntoView(recentSnapshotIndex, {
        align: "start",
        topOffset: stickyTransportOverlap + sequencerScrollClearance(),
        bottomOffset: measureSequenceBottomOcclusion(),
        // Mount the complete physical interval. No estimated spacer is then
        // allowed between the first and last relevant event row.
        targetIndexes: relevantIndexes,
        materializedIndexes,
        // Keep the exact interval used to calculate this one scroll. Dropping
        // the intervening snapshots immediately after applying the anchor
        // changes the virtual offsets and invalidates the chosen row position.
        // The next cue transaction replaces this interval.
        retainedIndexes: materializedIndexes,
        overflowAlignment: "end",
        preferredEventId: cueViewport.overflowEventId,
        targetEventIds: cueViewport.eventIds,
        requireMountedEventTargets: true,
        requireMeasuredLayout: true,
        applyOnce: true,
        onApplied,
      });
    },
    [
      playbackRowRef,
      materializeVirtualViewport,
      measureSequenceBottomOcclusion,
      renderedSnapshotIndexById,
      renderedSnapshots.length,
      scrollPanelRef,
      scrollVirtualSequenceIndexIntoView,
      sequenceCueGroups,
      sequenceEvents,
      snapshots,
      timedPlaybackOwnsViewport,
    ],
  );
  const startCueViewportTransaction = useCallback(
    (cueIndex) => {
      const numericCueIndex = Number(cueIndex);
      if (!Number.isInteger(numericCueIndex)) return;
      cueViewportGenerationRef.current += 1;
      releaseVirtualSequenceAnchor();
      setCueViewportTransaction({
        generation: cueViewportGenerationRef.current,
        cueIndex: numericCueIndex,
        phase: "materialize",
      });
    },
    [releaseVirtualSequenceAnchor],
  );
  const armVirtualizedPendingCue = useCallback(
    (cueIndex) => {
      armPendingCue(cueIndex, { viewportPrepared: true });
      startCueViewportTransaction(cueIndex);
    },
    [armPendingCue, startCueViewportTransaction],
  );

  const armNavigationAutoscrollIntent = useCallback((mode, fromTarget) => {
    navigationAutoscrollIntentRef.current = {
      mode,
      fromTarget,
    };
  }, []);
  const consumeNavigationAutoscrollIntent = useCallback((mode, currentTarget) => {
    const intent = navigationAutoscrollIntentRef.current;
    if (intent == null) return false;
    if (intent.mode !== mode) return false;
    navigationAutoscrollIntentRef.current = null;
    if (Object.is(intent.fromTarget, currentTarget)) return false;
    return true;
  }, []);
  const revealManualSnapshotIfNeeded = useCallback(
    (snapshotIndex) => {
      if (!autoScrollEnabledRef.current) return;
      const snapshotId = snapshots[Number(snapshotIndex)]?.id ?? null;
      if (snapshotId == null) return;
      const snapshotRow = snapshotRowRefs.current.get(snapshotId) ?? null;
      if (snapshotRow instanceof HTMLElement) {
        // This presenter measures the usable panel and is a no-op while the
        // complete target is already visible. The row is looked up again when
        // the frame runs, in case a commit re-rendered it in between.
        scrollNodeIntoPanel(() => snapshotRowRefs.current.get(snapshotId) ?? null);
        return;
      }
      const renderedIndex = renderedSnapshotIndexById.get(snapshotId);
      if (Number.isInteger(renderedIndex)) prepareSnapshotViewport(renderedIndex);
    },
    [
      prepareSnapshotViewport,
      renderedSnapshotIndexById,
      scrollNodeIntoPanel,
      snapshotRowRefs,
      snapshots,
    ],
  );
  const handledPaletteScrollRequestRef = useRef(null);
  useLayoutEffect(() => {
    if (!workspaceVisible || timedPlaybackOwnsViewport || !paletteSnapshotScrollRequest ||
        handledPaletteScrollRequestRef.current === paletteSnapshotScrollRequest) return;
    handledPaletteScrollRequestRef.current = paletteSnapshotScrollRequest;
    const index = snapshots.findIndex(snapshot => snapshot.id === paletteSnapshotScrollRequest.snapshotId);
    if (index < 0) return;
    // A palette trigger is an explicit navigation intent, even when replaying
    // the same snapshot after scrolling away. Reuse viewport presentation only;
    // App has already dispatched audio and owns the timed-to-manual handoff.
    revealManualSnapshotIfNeeded(index);
  }, [paletteSnapshotScrollRequest, workspaceVisible, timedPlaybackOwnsViewport,
    snapshots, revealManualSnapshotIfNeeded]);

  const revealManualCueIfNeeded = useCallback(
    (cueIndex) => {
      if (!autoScrollEnabledRef.current) return;
      const numericCueIndex = Number(cueIndex);
      if (!Number.isInteger(numericCueIndex)) return;
      const cueViewport = deriveCueViewportPlan({
        cueIndexZeroBased: numericCueIndex,
        sequenceEvents,
      });
      const mountedEventRows = cueViewport.eventIds
        .map((eventId) => eventRowRefs.current.get(eventId) ?? null)
        .filter((node) => node instanceof HTMLElement);
      if (mountedEventRows.length > 0 && mountedEventRows.length === cueViewport.eventIds.length) {
        scrollNodesIntoPanel(mountedEventRows);
        return;
      }
      const anchorSnapshotId = resolveCueAnchorSnapshotId({
        activeCueIndex: numericCueIndex + 1,
        sequenceCueGroups,
        sequenceEvents,
        snapshots,
        cueExpandedSnapshotIds: cueViewport.snapshotIds,
      });
      const snapshotRow = snapshotRowRefs.current.get(anchorSnapshotId) ?? null;
      timedAutoscrollPresenterRef.current?.enqueue({
        scrollSnapshotId: anchorSnapshotId,
        scrollEventIds: cueViewport.eventIds,
      });
      if (snapshotRow instanceof HTMLElement) {
        scrollNodeIntoPanel(snapshotRow);
        return;
      }
      const renderedIndex = renderedSnapshotIndexById.get(anchorSnapshotId);
      if (Number.isInteger(renderedIndex)) prepareSnapshotViewport(renderedIndex);
    },
    [
      eventRowRefs,
      prepareSnapshotViewport,
      renderedSnapshotIndexById,
      scrollNodeIntoPanel,
      scrollNodesIntoPanel,
      sequenceCueGroups,
      sequenceEvents,
      snapshotRowRefs,
      snapshots,
    ],
  );
  const stepSequenceWithAutoscroll = useCallback(
    (direction) => {
      transportScrollTargetRef.current = "snapshot";
      // A step is the newest navigation target: an alignment or virtual anchor
      // left by an earlier stop, selection or jump must not pull the viewport
      // back once its layout settles.
      cancelNavigationAutoscroll();
      cancelVirtualSequenceAnchor();
      timedAutoscrollPresenterRef.current?.cancel();
      manualStepRevealRef.current = null;
      armNavigationAutoscrollIntent("snapshot", activeSnapshotId);
      const nextSnapshotIndex = onStepSequence?.(direction);
      if (Number.isInteger(nextSnapshotIndex)) {
        // Audio has already been dispatched by App. Present and reveal the
        // target now (one scroll owner), and reveal it again after App's
        // deferred editor-state commit has rendered, when the layout is final.
        presentManualSnapshot(nextSnapshotIndex);
        revealManualSnapshotIfNeeded(nextSnapshotIndex);
        navigationAutoscrollIntentRef.current = null;
        manualStepRevealRef.current = snapshots[nextSnapshotIndex]?.id ?? null;
      }
    },
    [
      activeSnapshotId,
      armNavigationAutoscrollIntent,
      cancelNavigationAutoscroll,
      cancelVirtualSequenceAnchor,
      onStepSequence,
      presentManualSnapshot,
      revealManualSnapshotIfNeeded,
      snapshots,
      transportScrollTargetRef,
    ],
  );
  // Second, post-commit reveal for a manual step (a no-op if already visible).
  useLayoutEffect(() => {
    const targetId = manualStepRevealRef.current;
    if (targetId == null || timedPlaybackOwnsViewport) return;
    if (activeSnapshotId !== targetId) return;
    manualStepRevealRef.current = null;
    const index = snapshots.findIndex((snapshot) => snapshot.id === targetId);
    if (index >= 0) revealManualSnapshotIfNeeded(index);
  }, [activeSnapshotId, revealManualSnapshotIfNeeded, snapshots, timedPlaybackOwnsViewport]);
  const jumpSequenceSnapshotWithAutoscroll = useCallback(
    (snapshotIndex, ...options) => {
      transportScrollTargetRef.current = "snapshot";
      armNavigationAutoscrollIntent("snapshot", activeSnapshotId);
      onJumpSequenceSnapshot?.(snapshotIndex, ...options);
    },
    [
      activeSnapshotId,
      armNavigationAutoscrollIntent,
      onJumpSequenceSnapshot,
      transportScrollTargetRef,
    ],
  );
  // Selection may have prepared a cue, but the user can scroll away before
  // triggering it. Revalidate visibility even if the cue index is unchanged.
  const stepSequenceMarkerWithAutoscroll = useCallback(
    (direction) => {
      transportScrollTargetRef.current = "cue";
      const triggersPreparedCue =
        direction > 0 &&
        playhead?.stopped === true &&
        Number.isFinite(pendingTransportSelection?.cueIndex);
      if (triggersPreparedCue) {
        const prepared = preparedCueViewportRef.current;
        const stillAtPreparedViewport = prepared?.cueIndex === pendingTransportSelection.cueIndex &&
          Math.abs((scrollPanelRef.current?.scrollTop ?? 0) - prepared.scrollTop) < 1;
        cueStepViewportRequestedRef.current = false;
        cueViewportGenerationRef.current += 1;
        setCueViewportTransaction(null);
        cancelNavigationAutoscroll();
        cancelVirtualSequenceAnchor();
        const nextCueIndex = onStepSequenceMarker?.(direction);
        if (Number.isInteger(nextCueIndex)) {
          presentManualCue(nextCueIndex, { autoScroll: false });
          if (!stillAtPreparedViewport) revealManualCueIfNeeded(nextCueIndex);
        }
        return;
      }
      const nextCueIndex = onStepSequenceMarker?.(direction);
      if (Number.isInteger(nextCueIndex)) {
        // Keep cue expansion on its burst-coalesced path, but follow the
        // already-rendered cue/snapshot row immediately and only if needed.
        // The delayed editor commit must not force a second top alignment.
        cueStepViewportRequestedRef.current = false;
        presentManualCue(nextCueIndex, { autoScroll: false });
        revealManualCueIfNeeded(nextCueIndex);
      } else {
        cueStepViewportRequestedRef.current = true;
      }
    },
    [
      cancelNavigationAutoscroll,
      cancelVirtualSequenceAnchor,
      onStepSequenceMarker,
      pendingTransportSelection?.cueIndex,
      scrollPanelRef,
      playhead?.stopped,
      presentManualCue,
      revealManualCueIfNeeded,
      transportScrollTargetRef,
    ],
  );
  const jumpSequenceCueWithAutoscroll = useCallback(
    (cueIndex) => {
      transportScrollTargetRef.current = "cue";
      cueStepViewportRequestedRef.current = true;
      onJumpSequenceCue?.(cueIndex);
    },
    [onJumpSequenceCue, transportScrollTargetRef],
  );

  useLayoutEffect(() => {
    if (timedPlaybackOwnsViewport) return;
    if (!Number.isFinite(activeCueIndex)) return;
    if (!cueStepViewportRequestedRef.current) return;
    cueStepViewportRequestedRef.current = false;
    startCueViewportTransaction(activeCueIndex - 1);
  }, [activeCueIndex, startCueViewportTransaction, timedPlaybackOwnsViewport]);

  useLayoutEffect(() => {
    if (cueViewportTransaction == null) return;
    const { cueIndex, generation, phase } = cueViewportTransaction;
    if (phase !== "materialize") return;
    if (timedPlaybackOwnsViewport || !autoScrollEnabledRef.current) {
      setCueViewportTransaction((current) => (current?.generation === generation ? null : current));
      return;
    }
    const onApplied = () => {
      preparedCueViewportRef.current = { cueIndex, scrollTop: scrollPanelRef.current?.scrollTop ?? 0 };
      setCueViewportTransaction((current) =>
        current?.generation === generation ? { ...current, phase: "prepared" } : current,
      );
    };
    setCueViewportTransaction((current) =>
      current?.generation === generation ? { ...current, phase: "measuring" } : current,
    );
    prepareCueViewport(cueIndex, { onApplied });
  }, [
    cueExpandedSnapshotIdsAt,
    cueViewportTransaction,
    prepareCueViewport,
    scrollPanelRef,
    timedPlaybackOwnsViewport,
  ]);

  useLayoutEffect(() => {
    if (timedPlaybackOwnsViewport) return;
    if (Number.isFinite(activeCueIndex) || activeSnapshotId == null) return;
    if (!consumeNavigationAutoscrollIntent("snapshot", activeSnapshotId)) return;
    const activeSnapshotIndex = snapshots.findIndex((snapshot) => snapshot.id === activeSnapshotId);
    if (activeSnapshotIndex < 0) return;
    prepareSnapshotViewport(activeSnapshotIndex);
  }, [
    activeCueIndex,
    activeSnapshotId,
    consumeNavigationAutoscrollIntent,
    prepareSnapshotViewport,
    snapshots,
    timedPlaybackOwnsViewport,
  ]);

  useLayoutEffect(() => {
    const focus = workspaceMutationViewportRef.current;
    if (focus == null || focus.snapshotCount !== snapshots.length) return;
    if (timedPlaybackOwnsViewport || !autoScrollEnabledRef.current) {
      workspaceMutationViewportRef.current = null;
      return;
    }
    if (focus.kind === "end") {
      workspaceMutationViewportRef.current = null;
      const scrollPanel = scrollPanelRef.current;
      if (scrollPanel instanceof HTMLElement) {
        scrollPanel.scrollTop = Math.max(0, scrollPanel.scrollHeight - scrollPanel.clientHeight);
      }
      return;
    }
    const renderedIndex = renderedSnapshotIndexById.get(focus.snapshotId);
    if (renderedIndex == null) return;
    workspaceMutationViewportRef.current = null;
    prepareSnapshotViewport(renderedIndex);
  }, [
    prepareSnapshotViewport,
    renderedSnapshotIndexById,
    scrollPanelRef,
    snapshots.length,
    timedPlaybackOwnsViewport,
    virtualSequenceLayout,
  ]);

  useLayoutEffect(() => {
    if (!timedPlaybackOwnsViewport) return;
    cueViewportGenerationRef.current += 1;
    setCueViewportTransaction(null);
    releaseVirtualSequenceAnchor();
    cancelNavigationAutoscroll();
  }, [cancelNavigationAutoscroll, releaseVirtualSequenceAnchor, timedPlaybackOwnsViewport]);

  useEffect(() => {
    refreshPendingSnapshotAlignment();
  }, [refreshPendingSnapshotAlignment, virtualSequenceLayout]);

  navigationReadoutDefaultsRef.current = {
    bar: playhead?.barIndex ?? 0,
    snapshot: snapshotSelectValue,
    cue: cueSelectValue,
  };
  const manualReadout = manualReadoutRef.current;
  if (
    manualReadout &&
    (timedTransportUiState.running ||
      manualReadout.source.snapshot !== snapshotSelectValue ||
      manualReadout.source.cue !== cueSelectValue ||
      manualReadout.source.bar !== (playhead?.barIndex ?? 0))
  ) {
    // The deferred commit (or an explicit location change) has caught up.
    // Unrelated editor/expansion renders must not restore the stale position.
    manualReadoutRef.current = null;
  }

  useEffect(() => {
    if (controllerOnly) return;
    const setTransportField = (field, value) => {
      if (value != null) timedTransportFieldValuesRef.current[field] = String(value);
      const select =
        playbackRowRef.current?.querySelector?.(`[data-timed-transport-field="${field}"]`) ?? null;
      if (select && value != null) select.value = String(value);
    };
    const presentation = createPlaybackPresentation({
      sequenceCueGroups, snapshots, sequenceEvents, sortedBars, terminalBarlinePosition,
      isAutoScrollEnabled: () => autoScrollEnabledRef.current,
      resolveSnapshotRow: (snapshotId) => snapshotRowRefs.current.get(snapshotId) ?? null,
      resolveEventRow: (eventId) => eventRowRefs.current.get(eventId) ?? null,
      prepareSnapshotRow: scrollVirtualSnapshotRowIntoView,
      scrollSnapshotRow: scrollNodeIntoPanel,
      scrollSnapshotRows: scrollNodesIntoPanel,
      setTransportField,
      getReadoutDefaults: () => navigationReadoutDefaultsRef.current,
    });
    timedHighlightPresenterRef.current = presentation.highlight;
    timedAutoscrollPresenterRef.current = presentation.autoscroll;
    timedReadoutPresenterRef.current = presentation.readout;
    timedVisualCueHandlerRef.current = presentation.present;

    return () => {
      timedVisualCueHandlerRef.current = null;
      timedHighlightPresenterRef.current = null;
      timedAutoscrollPresenterRef.current = null;
      timedReadoutPresenterRef.current = null;
      presentation.dispose();
    };
  }, [
    controllerOnly,
    eventRowRefs,
    playbackRowRef,
    scrollVirtualSnapshotRowIntoView,
    scrollNodeIntoPanel,
    scrollNodesIntoPanel,
    sequenceCueGroups,
    snapshotRowRefs,
    snapshots,
    sortedBars,
    terminalBarlinePosition,
    sequenceEvents,
  ]);

  const clearPlaybackHighlights = useCallback(() => {
    timedVisualUpdates.cancel();
    timedHighlightPresenterRef.current?.clear();
    timedAutoscrollPresenterRef.current?.cancel();
  }, [timedVisualUpdates]);

  useEffect(() => {
    if (timedTransportUiState.running) return;
    clearPlaybackHighlights();
    if (!timedTransportUiState.paused) timedReadoutPresenterRef.current?.clear();
  }, [timedTransportUiState.running, timedTransportUiState.paused, clearPlaybackHighlights]);

  useLayoutEffect(() => {
    // Rows just mounted: highlight before paint, without a second frame wait.
    timedHighlightPresenterRef.current?.refresh();
  }, [virtualSequenceLayout]);

  useEffect(() => {
    if (playhead?.stopped !== true || timedTransportUiState.running) return;
    // Manual highlights bypass Preact for responsiveness. Clear that layer
    // too when App stops playback (including PANIC), not just the row props.
    clearPlaybackHighlights();
    manualReadoutRef.current = null;
  }, [playhead, timedTransportUiState.running, clearPlaybackHighlights]);

  useEffect(() => () => timedVisualUpdates.cancel(), [timedVisualUpdates]);

  const timedTransportOwnsReadout = timedTransportUiState.running || timedTransportUiState.paused;
  if (!timedTransportOwnsReadout) {
    timedTransportFieldValuesRef.current = {
      bar: String(playhead?.barIndex ?? 0),
      snapshot: String(snapshotSelectValue),
      cue: String(cueSelectValue),
    };
  }
  const timedTransportFieldValues = timedTransportFieldValuesRef.current;
  const pausedCueIndex = timedTransportUiState.paused ? getTimedTransportDisplay().activeCueIndex : null;
  const pausedCue = sequenceCueGroups[pausedCueIndex];
  const displayedSnapshotSelectValue = pausedCue ? String(pausedCue.snapshotIndex) : timedTransportOwnsReadout
    ? timedTransportFieldValues.snapshot
    : (manualReadoutRef.current?.snapshot ?? snapshotSelectValue);
  const displayedCueSelectValue = pausedCue ? String(pausedCueIndex) : timedTransportOwnsReadout
    ? timedTransportFieldValues.cue
    : (manualReadoutRef.current?.cue ?? cueSelectValue);
  const refreshManualReadout = useCallback(() => {
    const readout = manualReadoutRef.current;
    if (!readout) return;
    for (const field of ["snapshot", "cue"]) {
      const select = playbackRowRef.current?.querySelector?.(
        `[data-timed-transport-field="${field}"]`,
      );
      if (select && readout[field] != null) select.value = readout[field];
    }
  }, [playbackRowRef]);


  useSequencerPostCommitDiagnostics({
    editCommitTick,
    editCommitContext,
    sequenceEvents,
    sortedBars,
    terminalBarlinePosition,
    firstSnapshotCueEventIds,
    snapshotIndexById,
    selectedSnapshotId,
    activeCueIndex,
    playheadStepIndex,
    selectedBarIndex,
    sequenceCueGroups,
  });

  useTimedUiDiagnostics({
    running: timedTransportUiState.running,
    renderStartedAtMs,
    runtimeInstanceId: sequenceRuntime.runtimeInstanceId,
    scrollPanelRef,
    snapshotRowRefs,
    eventRowRefs,
    barRowRefs,
    snapshotCount: snapshots.length,
    eventCount: sequenceEvents.length,
    cueCount: sequenceCueGroups.length,
    recordDiagnostic: recordTimedTransportDiagnostic,
  });


  const selectSnapshotForEditing = useCallback(
    (snapshotId) => {
      const snapshotIndex = snapshots.findIndex((snapshot) => snapshot.id === snapshotId);
      if (snapshotIndex >= 0) {
        const snapshotPosition = String(snapshotIndex + 1);
        setCopyRangeStart(snapshotPosition);
        setCopyRangeEnd(snapshotPosition);
      }
      onSelectSnapshot?.(snapshotId);
    },
    [onSelectSnapshot, snapshots],
  );

  const handleSnapshotRowClick = selectSnapshotForEditing;

  const resolveDropSide = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
  };
  const {
    barRelativeDrafts,
    eventSequenceDrafts,
    tempoBarRelativeDrafts,
    repeatBarRelativeDrafts,
    resetDraftEditingState,
    deleteEventNote,
    moveEventNoteToSnapshot,
    duplicateEventNoteToSnapshot,
    updateEventSequenceDraftField,
    applyEventSequenceDraft,
    cancelEventSequenceDraft,
    updateEventBarRelativeDraftField,
    cancelEventBarRelativeDraft,
    updateTempoBarRelativeDraftField,
    cancelTempoBarRelativeDraft,
    updateRepeatBarRelativeDraftField,
    cancelRepeatBarRelativeDraft,
    commitTempoBarRelativeDraft,
    commitRepeatBarRelativeDraft,
    commitEventBarRelativeDraft,
  } = useDraftEditingController({
    snapshots,
    sortedBars,
    terminalBarlinePosition,
    snapshotIndexById,
    findSnapshotById,
    findNoteInSnapshot,
    nextDuplicateNoteId,
    onUpdateSnapshot,
    onSelectMarker,
    onSelectSnapshot,
    onUpdateTempo,
    onUpdateRepeat,
    notifyEditCommitted,
  });

  useEffect(() => {
    if (snapshots.length > 0 || sortedBars.length > 0 || sortedTempi.length > 0) return;
    resetDraftEditingState();
  }, [resetDraftEditingState, snapshots.length, sortedBars.length, sortedTempi.length]);

  const requireValidCopyRange = useCallback(() => {
    if (resolvedCopyRange?.valid) return true;
    setCopyInsertStatus("Choose a valid snapshot range first.");
    return false;
  }, [setCopyInsertStatus, resolvedCopyRange?.valid]);

  function applySelection(position) {
    if (!validSelection) return;
    if (!Number.isInteger(position) || position < 1 || position > snapshots.length + 1) {
      setCopyInsertStatus("Choose a valid insert slot.");
      return;
    }
    const { startPosition, endPosition, length } = resolvedCopyRange;
    const inPlace = position === startPosition;
    if (!inPlace && position <= endPosition + 1 && position > startPosition) {
      setCopyInsertStatus("Choose a position outside the selection or apply changes in place.");
      return;
    }
    resetDraftEditingState();
    const result = onMoveSnapshotRange?.(selection, position);
    if (!result || typeof result === "string" || result.error) {
      setCopyInsertStatus("Unable to apply the selected range.");
      return;
    }
    if (!result.changed) {
      setCopyInsertStatus("The selection is already at that position.");
      return;
    }
    const target = result.insertionPosition;
    workspaceMutationViewportRef.current = result.focus ?? null;
    if (result.focus) copyRangeSelectionKeyRef.current = JSON.stringify([
      result.focus.snapshotId, result.focus.snapshotIndex,
    ]);
    history.record(result, target, target + length - 1, articulation);
    if (!inPlace) setCopyInsertPosition(String(target));
    if (articulation) onManualArpeggiationChange?.({ mode: "per-snapshot" });
    unlinkClipboard();
    resetTransforms();
    setCopyRangeStart(String(target));
    setCopyRangeEnd(String(target + length - 1));
    const count = `${length} snapshot${length === 1 ? "" : "s"}`;
    if (inPlace) setCopyInsertStatus(`Applied changes to ${count}.`);
    else setCopyInsertStatus(`Moved ${count} to slot ${target}.`, "insertion");
  }

  function handleDeleteSnapshotRange() {
    if (!requireValidCopyRange()) return;
    resetDraftEditingState();
    const result = onDeleteSnapshotRange?.({
      startPosition: copyRangeStart,
      endPosition: copyRangeEnd,
      includeBars: copyIncludeBars,
      includeTempi: copyIncludeTempi,
      includeRepeats: copyIncludeRepeats,
    });
    if (typeof result === "string" && result) {
      setCopyInsertStatus("Unable to delete the selected range.");
      return;
    }
    workspaceMutationViewportRef.current = result?.focus ?? null;
    const next = Math.min(resolvedDeleteRange.startPosition, result?.snapshots?.length ?? 0) || 1;
    history.record(result, next, next);
    unlinkClipboard();
    resetTransforms();
    setCopyInsertStatus(
      `Deleted ${resolvedDeleteRange.length} snapshot${resolvedDeleteRange.length === 1 ? "" : "s"}` +
        `${copyIncludeBars ? " with bars" : ""}` +
        `${copyIncludeTempi ? ", tempi" : ""}` +
        `${copyIncludeRepeats ? ", repeats" : ""}.`,
    );
  }

  const handleDeleteSnapshot = useCallback(
    (snapshotId) => {
      const result = onDeleteSnapshot?.(snapshotId);
      workspaceMutationViewportRef.current = result?.focus ?? null;
    },
    [onDeleteSnapshot],
  );

  function stepRangeHistory() {
    const target = history.step();
    if (!target) return;
    resetDraftEditingState();
    const { start, end, mode, ...score } = target;
    const index = Math.min(start - 1, score.snapshots.length);
    const id = score.snapshots[index]?.id ?? null;
    const focus = { kind: id == null ? "end" : "snapshot", snapshotId: id,
      snapshotIndex: index, snapshotCount: score.snapshots.length };
    copyRangeSelectionKeyRef.current = id == null ? null : JSON.stringify([id, index]);
    workspaceMutationViewportRef.current = focus;
    onRestoreSnapshotRangeChanges({ ...score, selectedSnapshotId: id, selectedSnapshotMarker: null, focus });
    if (mode !== normalizedManualArpeggiation.mode) onManualArpeggiationChange?.({ mode });
    setCopyRangeStart(String(start));
    setCopyRangeEnd(String(end));
    unlinkClipboard();
    resetTransforms();
    setCopyInsertStatus(history.canUndo ? "Range edit undone." : "Range edit redone.");
  }

  const { updateEventField, toggleEventReattack, restoreEventPitchLabel, commitEventPitchLabel } =
    useEventEditingController(onUpdateSnapshot);

  const updateBarPosition = useCallback(
    (barId, rawValue) => {
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric)) return;
      onUpdateBar?.(barId, { position: Math.max(1, Math.round(numeric)) });
    },
    [onUpdateBar],
  );

  const updateTempoPosition = useCallback(
    (tempoId, rawValue) => {
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric)) return;
      const position = Math.round(numeric * 1000000) / 1000000;
      const commitKind = "tempo-position";
      const transactionId = createSequencerDiagnosticTransactionId(commitKind);
      appendPersistedSequencerCrashDiagnostic(
        {
          type: "tempo-position-commit",
          detail: "Committed sequencer tempo position",
          context: {
            source: "sequencer",
            transactionId,
            commitKind,
            tempoId,
            absoluteTime: position,
            ...readSequencerDiagnosticMemory(),
          },
        },
        globalThis.sessionStorage,
        { immediate: true },
      );
      onUpdateTempo?.(tempoId, { position });
      return { transactionId, commitKind };
    },
    [onUpdateTempo],
  );

  const updateRepeatPosition = useCallback(
    (repeatId, rawValue) => {
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric)) return;
      onUpdateRepeat?.(repeatId, { position: Math.round(numeric * 1000000) / 1000000 });
    },
    [onUpdateRepeat],
  );

  const updateRepeatCount = useCallback(
    (repeatId, rawValue) => {
      const numeric = Math.max(2, Math.round(Number(rawValue) || 2));
      if (!Number.isFinite(numeric)) return;
      onUpdateRepeat?.(repeatId, { repeatCount: numeric });
    },
    [onUpdateRepeat],
  );

  const updateTempoBpm = useCallback(
    (tempoId, rawValue) => {
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric) || numeric <= 0) return;
      onUpdateTempo?.(tempoId, { bpm: numeric });
    },
    [onUpdateTempo],
  );

  const updateTempoBeatFraction = useCallback(
    (tempoId, numerator, denominator) => {
      onUpdateTempo?.(tempoId, normalizeTempoBeatFraction(numerator, denominator));
    },
    [onUpdateTempo],
  );

  const updateTempoMode = useCallback(
    (tempoId, mode) => {
      onUpdateTempo?.(tempoId, {
        mode: mode === "gradual" ? "gradual" : "immediate",
      });
    },
    [onUpdateTempo],
  );

  const updateBarTimeSignatureField = useCallback(
    (barId, field, rawValue) => {
      if (field !== "numerator" && field !== "denominator") return;
      const parsed = Math.round(Number(rawValue) || 0);
      const numeric = Math.max(1, parsed);
      onUpdateBar?.(barId, { [field]: numeric });
    },
    [onUpdateBar],
  );

  const addBarAtRequestedPosition = () => {
    const numeric = Number(newBarPosition);
    const numerator = Math.max(1, Math.round(Number(newBarNumerator) || 1));
    const denominator = Math.max(1, Math.round(Number(newBarDenominator) || 1));
    if (!Number.isFinite(numeric)) return;
    const position = Math.max(1, Math.round(numeric));
    pendingAddedBarPositionRef.current = position;
    queueStructuralViewport(position);
    onAddBar?.(position, numerator, denominator);
    setNewBarPosition(suggestedBarPosition);
    setNewBarNumerator(suggestedBarMeter.numerator);
    setNewBarDenominator(suggestedBarMeter.denominator);
    setNewBarPositionIsSuggested(true);
    setNewBarMeterIsSuggested(true);
  };

  const loadSnapshotAtStructuralPosition = useCallback(
    (position) => {
      if (snapshots.length === 0) return;
      const numericPosition = Number(position);
      if (!Number.isFinite(numericPosition)) return;
      queueStructuralViewport(numericPosition);
      const snapshotNumber = Math.max(1, Math.floor(numericPosition));
      const snapshotIndex = Math.min(snapshots.length - 1, snapshotNumber - 1);
      armVirtualizedPendingSnapshot(snapshotIndex);
    },
    [armVirtualizedPendingSnapshot, queueStructuralViewport, snapshots.length],
  );

  function addTempoAtRequestedPosition(mode) {
    const position = Math.round(Number(newTempoPosition) * 1e6) / 1e6;
    const bpm = Math.round(Number(newTempoBpm));
    const beatNumerator = Math.max(1, Math.round(Number(newTempoBeatNumerator) || 1));
    const beatDenominator = Math.max(1, Math.round(Number(newTempoBeatDenominator) || 1));
    if (!Number.isFinite(position) || position < 1 || !Number.isFinite(bpm) || bpm <= 0) return;
    onAddTempo?.(position, bpm, mode, beatNumerator, beatDenominator);
    loadSnapshotAtStructuralPosition(position);
  }

  const updateNewTempoBeatFractionField = (field, rawValue) => {
    if (String(rawValue).trim() === "") {
      const tempo = deriveTempoAtSequencePosition(
        Number(newTempoPosition),
        sortedTempi,
        sortedBars,
        terminalBarlinePosition,
      );
      setNewTempoBeatNumerator(String(tempo?.beatNumerator ?? 1));
      setNewTempoBeatDenominator(String(tempo?.beatDenominator ?? 4));
      setNewTempoBeatFractionIsSuggested(true);
      return String(
        field === "numerator" ? (tempo?.beatNumerator ?? 1) : (tempo?.beatDenominator ?? 4),
      );
    }
    setNewTempoBeatFractionIsSuggested(false);
    if (field === "numerator") {
      setNewTempoBeatNumerator(rawValue);
      return;
    }
    setNewTempoBeatDenominator(rawValue);
  };

  const updateNewTempoPosition = useCallback(
    (rawValue) => {
      const nextValue = String(rawValue).trim() === "" ? "1.000000" : rawValue;
      setNewTempoPosition(nextValue);
      const position = Number(nextValue);
      if (!Number.isFinite(position)) return;
      const tempo = deriveTempoAtSequencePosition(
        position,
        sortedTempi,
        sortedBars,
        terminalBarlinePosition,
      );
      if (!tempo) return;
      if (newTempoBpmIsSuggested) {
        const inheritedBpm = Number(tempo.bpm);
        if (Number.isFinite(inheritedBpm) && inheritedBpm > 0) {
          setNewTempoBpm(String(Math.round(inheritedBpm)));
        }
      }
      if (newTempoBeatFractionIsSuggested) {
        setNewTempoBeatNumerator(String(tempo.beatNumerator));
        setNewTempoBeatDenominator(String(tempo.beatDenominator));
      }
      return String(rawValue).trim() === "" ? "1.000000" : undefined;
    },
    [
      newTempoBeatFractionIsSuggested,
      newTempoBpmIsSuggested,
      sortedBars,
      sortedTempi,
      terminalBarlinePosition,
    ],
  );

  const updateNewTempoBpm = useCallback(
    (rawValue) => {
      if (String(rawValue).trim() === "") {
        const tempo = deriveTempoAtSequencePosition(
          Number(newTempoPosition),
          sortedTempi,
          sortedBars,
          terminalBarlinePosition,
        );
        setNewTempoBpm(String(Math.round(Number(tempo?.bpm) || 60)));
        setNewTempoBpmIsSuggested(true);
        return String(Math.round(Number(tempo?.bpm) || 60));
      }
      setNewTempoBpm(rawValue);
      setNewTempoBpmIsSuggested(false);
    },
    [newTempoPosition, sortedBars, sortedTempi, terminalBarlinePosition],
  );

  const addRepeatAtRequestedPosition = (kind, position, count) => {
    if (!Number.isFinite(position) || position < 1) return;
    const normalizedPosition = Math.round(position * 1000000) / 1000000;
    if (kind === "end" && normalizedPosition <= 1) return;
    if (kind === "end") onAddRepeat?.(normalizedPosition, kind, count);
    else onAddRepeat?.(normalizedPosition, kind);
    loadSnapshotAtStructuralPosition(normalizedPosition);
  };

  const updateNewBarPosition = (rawValue, isSuggested = false) => {
    if (String(rawValue).trim() === "") {
      setNewBarPosition(suggestedBarPosition);
      setNewBarPositionIsSuggested(true);
      return suggestedBarPosition;
    }
    setNewBarPosition(rawValue);
    setNewBarPositionIsSuggested(Boolean(isSuggested));
    if (!newBarMeterIsSuggested) return;
    const position = Number(rawValue);
    if (!Number.isFinite(position)) return;
    const previousBar = [...sortedBars].filter((bar) => Number(bar.position) < position).at(-1);
    setNewBarNumerator(String(previousBar?.numerator ?? 4));
    setNewBarDenominator(String(previousBar?.denominator ?? 4));
  };

  const updateNewBarMeterField = (field, rawValue) => {
    const digitsOnly = String(rawValue ?? "").replace(/[^\d]/g, "");
    if (digitsOnly === "") {
      setNewBarNumerator(suggestedNewBarMeter.numerator);
      setNewBarDenominator(suggestedNewBarMeter.denominator);
      setNewBarMeterIsSuggested(true);
      return field === "numerator"
        ? suggestedNewBarMeter.numerator
        : suggestedNewBarMeter.denominator;
    }
    setNewBarMeterIsSuggested(false);
    const parsed = Math.round(Number(digitsOnly) || 0);
    if (field === "numerator") {
      setNewBarNumerator(String(Math.max(1, parsed)));
      return;
    }
    setNewBarDenominator(String(Math.max(1, parsed)));
  };

  useEffect(() => {
    if (!newBarPositionIsSuggested) return;
    setNewBarPosition(suggestedBarPosition);
  }, [newBarPositionIsSuggested, suggestedBarPosition]);

  useEffect(() => {
    if (!newBarMeterIsSuggested) return;
    setNewBarNumerator(suggestedNewBarMeter.numerator);
    setNewBarDenominator(suggestedNewBarMeter.denominator);
  }, [newBarMeterIsSuggested, suggestedNewBarMeter]);

  const handleEnterCommit = useCallback(
    (e, commit) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const result = commitTextInput(e.currentTarget, commit);
      if (result.committed) notifyEditCommitted(result.metadata ?? {});
      e.currentTarget.blur();
    },
    [notifyEditCommitted],
  );

  const handleBlurCommit = useCallback(
    (e, commit, afterCommit = null) => {
      const result = commitTextInput(e.currentTarget, commit, afterCommit);
      if (result.committed) notifyEditCommitted(result.metadata ?? {});
    },
    [notifyEditCommitted],
  );

  const currentEventPane = eventPane === "expression" ? "expression" : "timing";

  // Row-facing derived maps and prop bundles used during render.
  const barBeatByEventId = useMemo(() => {
    const next = new Map();
    for (const event of sequenceEvents) {
      if (!event?.eventId) continue;
      if (
        event.type !== "note" &&
        event.type !== "tempo" &&
        event.type !== "repeat-start" &&
        event.type !== "repeat-end"
      ) {
        continue;
      }
      const barBeat = absolutePositionToBarBeat(
        event.absoluteTime,
        sortedBars,
        event.type === "note" ? event.fractionDenominator : null,
        9,
        terminalBarlinePosition,
        event.type === "note" && event.kind === "release",
        event.type === "note",
      );
      if (barBeat) next.set(event.eventId, barBeat);
    }
    return next;
  }, [sequenceEvents, sortedBars, terminalBarlinePosition]);

  const barRowDnd = useMemo(
    () => ({
      draggedBarId,
      barDragIdRef,
      setDraggedBarId,
      onMoveBar,
    }),
    [draggedBarId, onMoveBar],
  );

  const barRowEditing = useMemo(
    () => ({
      onDeleteBar,
      handleEnterCommit,
      handleBlurCommit,
      updateBarPosition,
      updateBarTimeSignatureField,
    }),
    [
      handleBlurCommit,
      handleEnterCommit,
      onDeleteBar,
      updateBarPosition,
      updateBarTimeSignatureField,
    ],
  );

  const tempoRoles = useMemo(() => tempoRoleMap(sortedTempi), [sortedTempi]);
  const tempoRowTiming = useMemo(
    () => ({
      sortedBars,
      sortedTempi,
      terminalBarlinePosition,
      barBeatByEventId,
      tempoBarRelativeDraftKey,
      tempoBarRelativeDrafts,
      tempoRoles,
      tempoTransitionCueMap,
    }),
    [
      barBeatByEventId,
      sortedBars,
      sortedTempi,
      tempoBarRelativeDrafts,
      tempoRoles,
      tempoTransitionCueMap,
      terminalBarlinePosition,
    ],
  );

  const repeatRowTiming = useMemo(
    () => ({
      sortedBars,
      terminalBarlinePosition,
      barBeatByEventId,
      repeatBarRelativeDraftKey,
      repeatBarRelativeDrafts,
    }),
    [barBeatByEventId, repeatBarRelativeDrafts, sortedBars, terminalBarlinePosition],
  );

  const tempoRowEditing = useMemo(
    () => ({
      handleEnterCommit,
      handleBlurCommit,
      updateTempoBeatFraction,
      updateTempoBpm,
      updateTempoMode,
      updateTempoPosition,
      updateTempoBarRelativeDraftField,
      commitTempoBarRelativeDraft,
      cancelTempoBarRelativeDraft,
      onDeleteTempo,
    }),
    [
      cancelTempoBarRelativeDraft,
      commitTempoBarRelativeDraft,
      handleBlurCommit,
      handleEnterCommit,
      onDeleteTempo,
      updateTempoBarRelativeDraftField,
      updateTempoBeatFraction,
      updateTempoBpm,
      updateTempoMode,
      updateTempoPosition,
    ],
  );

  const repeatRowEditing = useMemo(
    () => ({
      handleEnterCommit,
      handleBlurCommit,
      updateRepeatPosition,
      updateRepeatCount,
      updateRepeatBarRelativeDraftField,
      commitRepeatBarRelativeDraft,
      cancelRepeatBarRelativeDraft,
      onDeleteRepeat,
    }),
    [
      cancelRepeatBarRelativeDraft,
      commitRepeatBarRelativeDraft,
      handleBlurCommit,
      handleEnterCommit,
      onDeleteRepeat,
      updateRepeatBarRelativeDraftField,
      updateRepeatCount,
      updateRepeatPosition,
    ],
  );

  const eventRowView = useMemo(
    () => ({
      findSnapshotById,
      selectedMarker,
      activeNavigationMode,
      activeCueIndex,
      activeSnapshotId,
      sequencePlaybackActive,
      soundingAttackEventIds,
      snapshotIndexById,
      firstSnapshotCueEventIds,
      currentEventPane,
      sequenceLegatoMode: normalizeSequenceLegatoMode(sequenceLegato),
      alwaysIncludeCents,
    }),
    [
      alwaysIncludeCents,
      activeCueIndex,
      activeNavigationMode,
      activeSnapshotId,
      currentEventPane,
      findSnapshotById,
      firstSnapshotCueEventIds,
      selectedMarker,
      sequencePlaybackActive,
      sequenceLegato,
      snapshotIndexById,
      soundingAttackEventIds,
    ],
  );

  const eventRowDrafts = useMemo(
    () => ({
      sortedBars,
      terminalBarlinePosition,
      barBeatByEventId,
      eventBarRelativeDraftKey,
      barRelativeDrafts,
      eventSequenceDraftKey,
      eventSequenceDrafts,
    }),
    [barBeatByEventId, barRelativeDrafts, eventSequenceDrafts, sortedBars, terminalBarlinePosition],
  );

  const eventRowDrag = useMemo(
    () => ({
      eventRowRefs,
      barDragIdRef,
      onMoveBar,
      setDraggedBarId,
      eventDragRef,
      setDraggedEventId,
      setDragOverId,
      draggedEventId,
    }),
    [draggedEventId, eventRowRefs, onMoveBar],
  );

  const eventRowEditing = useMemo(
    () => ({
      onSelectMarker,
      deleteEventNote,
      updateEventSequenceDraftField,
      applyEventSequenceDraft,
      cancelEventSequenceDraft,
      updateEventField,
      toggleEventReattack,
      handleEnterCommit,
      handleBlurCommit,
      snapSequenceToCurrentTuning,
      requestDisableSnap,
      restoreEventPitchLabel,
      commitEventPitchLabel,
      updateEventBarRelativeDraftField,
      commitEventBarRelativeDraft,
      cancelEventBarRelativeDraft,
    }),
    [
      cancelEventBarRelativeDraft,
      cancelEventSequenceDraft,
      commitEventBarRelativeDraft,
      commitEventPitchLabel,
      deleteEventNote,
      handleBlurCommit,
      handleEnterCommit,
      onSelectMarker,
      restoreEventPitchLabel,
      snapSequenceToCurrentTuning,
      requestDisableSnap,
      updateEventBarRelativeDraftField,
      updateEventField,
      toggleEventReattack,
      updateEventSequenceDraftField,
      applyEventSequenceDraft,
    ],
  );

  const playbackHandlers = useCommittedTransportHandlers({
    onPlaySequence,
    onStopSnapshot,
    onJumpSequenceSnapshot: controllerOnly ? onJumpSequenceSnapshot : jumpSequenceSnapshotWithAutoscroll,
    onJumpSequenceCue: controllerOnly ? onJumpSequenceCue : jumpSequenceCueWithAutoscroll,
    onStepSequence: controllerOnly ? onStepSequence : stepSequenceWithAutoscroll,
    onStepSequenceMarker: controllerOnly ? onStepSequenceMarker : stepSequenceMarkerWithAutoscroll,
    onResetSequencePlayhead: controllerOnly ? onResetSequencePlayhead : resetSequencePlayheadAndScrollTop,
    onJumpSequenceEnd: controllerOnly ? onJumpSequenceEnd : jumpSequencePlayheadToEndAndScrollBottom,
    onPlayCue: controllerOnly || !onPlayCue ? onPlayCue : playManualCueResponsively,
    onTimedTransportPlayPause: handleTimedTransportPlayPause,
    armPendingSnapshot: controllerOnly ? index => onCueSequenceSnapshot?.(Number(index)) : armVirtualizedPendingSnapshot,
    armPendingCue: controllerOnly ? index => onCueSequenceCue?.(Number(index)) : armVirtualizedPendingCue,
    onSelectSequenceBar: controllerOnly ? onSelectSequenceBar : selectSequenceBarWithViewport,
  });

  const eventRowTransport = useMemo(
    () => ({
      playingSnapshotId,
      runTransportAction,
      onPlayCue: playbackHandlers.onPlayCue,
      onStopSnapshot: playbackHandlers.onStopSnapshot,
    }),
    [playbackHandlers, playingSnapshotId, runTransportAction],
  );

  const sharedDragState = useMemo(
    () => ({
      dragOverId,
      dragOverSide,
      draggedId,
      dragIdRef,
      snapshotRowRefs,
      eventDragRef,
      barDragIdRef,
      setDragOverId,
      setDragOverSide,
      setDraggedId,
      setDraggedEventId,
      setDraggedBarId,
      onMoveBar,
      settleDragRendering,
      stopSnapshotDragAutoscroll,
    }),
    [
      dragOverId,
      dragOverSide,
      draggedId,
      onMoveBar,
      settleDragRendering,
      snapshotRowRefs,
      stopSnapshotDragAutoscroll,
    ],
  );

  const sharedStructure = useMemo(
    () => ({
      snapshotEventsById,
      structuralMarkersByDisplayBucket,
      barRowRefs,
      barNumberById,
    }),
    [barNumberById, barRowRefs, snapshotEventsById, structuralMarkersByDisplayBucket],
  );

  const sharedRows = useMemo(
    () => ({
      eventPane,
      setEventPane,
      barRowDnd,
      barRowEditing,
      tempoRowTiming,
      tempoRowEditing,
      repeatRowTiming,
      repeatRowEditing,
      eventRowView,
      eventRowDrafts,
      eventRowDrag,
      eventRowEditing,
      eventRowTransport,
    }),
    [
      barRowDnd,
      barRowEditing,
      eventPane,
      eventRowDrafts,
      eventRowDrag,
      eventRowEditing,
      eventRowTransport,
      eventRowView,
      repeatRowEditing,
      repeatRowTiming,
      tempoRowEditing,
      tempoRowTiming,
    ],
  );

  // Frame edits rewrite every snapshot of the edited frame's run: a Reference
  // Frequency change transposes, a HEJI Anchor or Anchor Ratio change respells.
  const onEditPitchFrame = useCallback(
    (snapshotIndex, field, value) => {
      if (snapSequenceToCurrentTuning) return false;
      const result = applySequencePitchFrameEdit(snapshots, snapshotIndex, field, value);
      if (!result) return false;
      const entries = result.snapshots.map(({ id, ...updates }) => ({ id, updates }));
      // A respelling keeps every pitch: mark it inaudible so nothing is replayed.
      const audible = field === "referenceFrequency" || field === "referenceInterval";
      if (typeof onUpdateSnapshots === "function") onUpdateSnapshots(entries, { audible });
      else for (const { id, updates } of entries) onUpdateSnapshot?.(id, updates);
      notifyEditCommitted({ commitKind: "pitch-frame-edit" });
      return true;
    },
    [notifyEditCommitted, onUpdateSnapshot, onUpdateSnapshots, snapSequenceToCurrentTuning, snapshots],
  );

  const sharedActions = useMemo(
    () => ({
      resolveDropSide,
      duplicateEventNoteToSnapshot,
      moveEventNoteToSnapshot,
      onDuplicateSnapshot,
      onMoveSnapshot,
      onSnapshotRowClick: handleSnapshotRowClick,
      onSelectSnapshot: selectSnapshotForEditing,
      onDeleteSnapshot: handleDeleteSnapshot,
      onUpdateSnapshot,
      onEditPitchFrame,
      onTogglePitchFrame,
      onResetSnapshotDescription,
      onPlaySnapshot,
      onStopSnapshot,
    }),
    [
      duplicateEventNoteToSnapshot,
      handleSnapshotRowClick,
      moveEventNoteToSnapshot,
      handleDeleteSnapshot,
      onDuplicateSnapshot,
      onMoveSnapshot,
      onEditPitchFrame,
      onTogglePitchFrame,
      onPlaySnapshot,
      onResetSnapshotDescription,
      selectSnapshotForEditing,
      onStopSnapshot,
      onUpdateSnapshot,
    ],
  );

  const [playFromTarget, setPlayFromTarget] = useState(() => Number.isFinite(playhead?.markerIndex) ? "cue" : "snapshot");
  const transportPaused = timedTransportUiState.paused ||
    (transportSession.manualPaused === true && playhead?.stopped === true && !timedTransportUiState.running);
  useLayoutEffect(() => { onTransportPausedChange?.(transportPaused); }, [onTransportPausedChange, transportPaused]);
  useLayoutEffect(() => () => onTransportPausedChange?.(false), [onTransportPausedChange]);

  const commands = createTransportCommands({
    transportSession, pendingTransportSelection,
    getLiveNavigation, snapshots, sortedBars, sequenceCueGroups, playhead, playheadIsOff, playheadIsEnd, playingSnapshotId,
    impliedPendingSnapshotIndex, impliedPendingCueIndex, nextSnapshotIndexFromBar, nextCueIndexFromBar,
    snapshotSelectValue: displayedSnapshotSelectValue, playbackNotesByCueIndex: sequenceRuntime.playbackNotesByCueIndex,
    cueSelectValue: displayedCueSelectValue, terminalSequenceTarget, timedTransportUiState,
    getTimedTransportDisplay, getTimedTransportStatus, playingSnapshotIds, runTransportAction,
    ...playbackHandlers,
    onTimedTransportStop: handleTimedTransportStop,
  }, playFromTarget, setPlayFromTarget);
  useLayoutEffect(() => {
    onTimedRunningChange?.(timedTransportUiState.running);
  }, [onTimedRunningChange, timedTransportUiState.running]);
  useLayoutEffect(() => () => onTimedRunningChange?.(false), [onTimedRunningChange]);

  useLayoutEffect(() => {
    if (!transportCommandsRef) return;
    transportCommandsRef.current = commands;
    return () => { transportCommandsRef.current = null; };
  }, [commands, transportCommandsRef]);
  if (controllerOnly) return null;
  const copyStatusMessage = copyStatus && (
    <span class="sequencer-copy-block__report-line sequencer-copy-block__status" role="status">
      {copyStatus.message}
    </span>
  );

  // Render the Sequencer as a thin view/composition layer over the derived
  // runtime state and controller hooks assembled above.
  return (
    <div role="group" aria-label="Sequencer workspace" onInputCapture={normalizeDecimalInput}>
      {confirmDisableSnap && (
        <dialog
          class="sequencer-snap-confirm"
          aria-label="Disable Snap Sequence to Current Hexatone Tuning?"
          ref={node => { if (node && !node.open) node.showModal(); }}
          onCancel={() => setConfirmDisableSnap(false)}
        >
          <p>Disable “Snap Sequence to Current Hexatone Tuning”?</p>
          <button type="button" onClick={() => {
            setConfirmDisableSnap(false);
            onSnapSequenceToCurrentTuningChange?.(false);
          }}>Yes</button>
          <button type="button" autoFocus onClick={() => setConfirmDisableSnap(false)}>No</button>
        </dialog>
      )}
      <SequenceLibrary
        snapshots={snapshots}
        bars={bars}
        repeats={repeats}
        tempi={tempi}
        snapshotLabelMode={snapshotLabelMode}
        autoCreateBars={sequenceAutoCreateBars}
        manualArpeggiation={normalizedManualArpeggiation}
        sequenceLegato={sequenceLegato}
        activeSequenceSource={activeSequenceSource ?? ""}
        activeSequenceBuiltInName={activeSequenceBuiltInName ?? ""}
        activeSequenceName={activeSequenceName ?? ""}
        activeSequenceSavedName={activeSequenceSavedName ?? ""}
        activeSequenceDescription={activeSequenceDescription ?? ""}
        sequenceIncludeSound={sequenceIncludeSound}
        captureSequenceSound={captureSequenceSound}
        hasSoundEdits={hasSoundEdits}
        pendingEdit={[eventSequenceDrafts, barRelativeDrafts, tempoBarRelativeDrafts, repeatBarRelativeDrafts]
          .some(drafts => Object.keys(drafts).length > 0)}
        onSequenceIncludeSoundChange={onSequenceIncludeSoundChange}
        onNameChange={onSequenceNameChange}
        onDescriptionChange={onSequenceDescriptionChange}
        onLoadSequence={onLoadSequence}
        onClearSequence={onClearSequence}
        onSequenceSaved={onSequenceSaved}
        onSaveActionStateChange={setSequenceSaveActionState}
        onPrimarySaveVisibilityChange={setTopSequenceSaveVisible}
        showActivateAudioContext={showActivateAudioContext}
        activateAudioContext={onEnsureAudioReady}
      />

      <fieldset class="sequencer-capture-fieldset">
        <legend>
          <b>Snapshots</b>
        </legend>
        <p class="settings-form__helper-text">
          <em>
            Enter captures currently sounding notes. Add an Empty Snapshot to create a rest.
            The panels below allow snapshots to be played, re-ordered, copied, and edited into a
            musical score.
          </em>
        </p>
        <label class="settings-form__checkbox-row">
          <input type="checkbox" checked={sequenceAutoCreateBars}
            onChange={e => onSequenceAutoCreateBarsChange?.(e.currentTarget.checked)} />
          <span>Automatically Create a Bar After Each Snapshot</span>
        </label>
        <div class="preset-actions preset-actions--library">
          <button type="button" class="preset-action-btn" onClick={onTakeSnapshot}>
            Capture
          </button>
          <span class="sequencer-number-control">
            <button type="button" class="preset-action-btn settings-form__inline-button--nowrap" disabled={!validEmptyCount}
              onClick={() => onAddEmptySnapshot?.(emptyCount)}>
              Append Empty Snapshot(s)
            </button>
            <input
              type="number"
              inputMode="numeric"
              min="1"
              max={MAX_EMPTY_SNAPSHOTS_PER_APPEND}
              aria-label="Number of empty snapshots"
              class={emptyCount === 1 ? "sequencer-bars-add__position--hint" : ""}
              value={emptyCountDraft}
              {...buildAutoSelectInputProps()}
              onInput={e => setEmptyCountDraft(e.currentTarget.value)}
              onBlur={() => setEmptyCountDraft(validEmptyCount ? String(emptyCount) : "1")}
            />
          </span>
          {snapshots.length > 0 && (
            <ConfirmButton label="Clear All" question="Clear all snapshots?" confirmLabel="Yes, clear"
              onConfirm={() => onDeleteAllSnapshots?.()} />
          )}
        </div>
      </fieldset>

      <fieldset class="sequencer-copy-block">
        <legend>
          <b>Copy & Insert</b>
          <button
            type="button"
            class="section-collapse-toggle"
            aria-label={copyInsertCollapsed ? "Show Copy & Insert settings" : "Hide Copy & Insert settings"}
            aria-expanded={!copyInsertCollapsed}
            title={copyInsertCollapsed ? "Show Copy & Insert settings" : "Hide Copy & Insert settings"}
            onClick={() => {
              sessionStorage.setItem("hexatone_sequencer_copy_insert_collapsed", !copyInsertCollapsed);
              setCopyInsertCollapsed(!copyInsertCollapsed);
            }}
          >
            <span
              class={`disclosure-toggle-glyph disclosure-toggle-glyph--${copyInsertCollapsed ? "collapsed" : "expanded"}`}
              aria-hidden="true"
            />
          </button>
        </legend>
        <div class="sequencer-copy-block__range-grid">
          <div class="settings-form__action-row settings-form__action-row--top sequencer-copy-block__range-row">
            <span class="sequencer-copy-block__range-label">Select Snapshot Range</span>
            <span class="sequencer-copy-block__range-controls">
              <label class="sequencer-number-control sequencer-copy-block__range-item--start">
                <span class="sequencer-copy-block__range-item-label">Start</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min="1"
                  step="1"
                  aria-label="copy snapshot range start"
                  value={copyRangeStart}
                  {...buildAutoSelectInputProps()}
                  onInput={(e) => setCopyRangeStart(e.currentTarget.value)}
                  onBlur={commitCopyRange}
                />
              </label>
              <label class="sequencer-number-control sequencer-copy-block__range-item--end">
                <span class="sequencer-copy-block__range-item-label">End</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min="1"
                  step="1"
                  aria-label="copy snapshot range end"
                  value={copyRangeEnd}
                  {...buildAutoSelectInputProps()}
                  onInput={(e) => setCopyRangeEnd(e.currentTarget.value)}
                  onBlur={commitCopyRange}
                />
              </label>
            </span>
          </div>
          <div class="sequencer-copy-block__include-row">
            <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
              <input type="checkbox" checked={reverseRange || reversed} disabled={!canReverse}
                onInput={e => {
                  const checked = e.currentTarget.checked;
                  // A descending range is reversed by itself: unreversing it puts it in order.
                  if (!checked && start > end) {
                    setCopyRangeStart(String(end));
                    setCopyRangeEnd(String(start));
                  }
                  setReverseRange(checked);
                }} />
              <span>Reverse Range</span>
            </label>
            <div class="sequencer-copy-block__options-right" role="group" aria-label="Include">
              <label class="settings-form__checkbox-row settings-form__reload-checkbox sequencer-copy-block__include-option">
                <input
                  type="checkbox"
                  disabled={!rangeActive || !bars?.length}
                  checked={copyIncludeBars}
                  onInput={(e) => setCopyIncludeBars(e.currentTarget.checked)}
                />
                <span>Bars</span>
              </label>
              <label class="settings-form__checkbox-row settings-form__reload-checkbox sequencer-copy-block__include-option">
                <input
                  type="checkbox"
                  disabled={!rangeActive || !repeats?.length}
                  checked={copyIncludeRepeats}
                  onInput={(e) => setCopyIncludeRepeats(e.currentTarget.checked)}
                />
                <span>Repeats</span>
              </label>
              <label class="settings-form__checkbox-row settings-form__reload-checkbox sequencer-copy-block__include-option">
                <input
                  type="checkbox"
                  disabled={!rangeActive || !tempi?.length}
                  checked={copyIncludeTempi}
                  onInput={(e) => setCopyIncludeTempi(e.currentTarget.checked)}
                />
                <span>Tempi</span>
              </label>
            </div>
          </div>
        </div>
        {/* Delete reads only the range and the marker checkboxes, not the changes below. */}
        {!copyInsertCollapsed && <div class="sequencer-copy-block__delete-actions">
          <ConfirmButton key={deletePromptKey} label={`Delete All Selected Events in Range${deleteScope}`}
            question={deleteQuestion} confirmLabel="Yes, delete"
            onConfirm={handleDeleteSnapshotRange} disabled={!rangeActive}
            triggerClass="preset-utility-btn sequencer-copy-block__delete-range-btn" />
        </div>}
        <div class="sequencer-copy-block__transforms">
          {!copyInsertCollapsed && <>
            <label title="Sets note starts to 0 and ends to 1." class="settings-form__checkbox-row settings-form__checkbox-row--tight">
              <input type="checkbox" checked={resetNoteOffsets} disabled={!rangeActive}
                onInput={e => setResetNoteOffsets(e.currentTarget.checked)} />
              <span>Reset Note Offsets</span>
            </label>
            <label title="Writes the snapped pitches into the copy or edited range." class="settings-form__checkbox-row settings-form__checkbox-row--tight">
              <input type="checkbox" checked={snapSelected} disabled={!rangeActive || (!snapRange && !snapSelected)}
                onInput={e => setSnapSelected(e.currentTarget.checked)} />
              <span>Snap to Current Tuning</span>
            </label>
            <label class="settings-form__checkbox-row settings-form__checkbox-row--tight sequencer-copy-block__transform-label--with-control">
              <input type="checkbox" checked={addBars} disabled={!rangeActive}
                onInput={e => setAddBars(e.currentTarget.checked)} />
              <span>Add Bars Before Snapshots</span>
            </label>
            <span class="sequencer-bars-add sequencer-bars-add--bar sequencer-copy-block__transform-control" data-copy-draft
              onBlurCapture={commitCopyDraft} onKeyDown={blurOnEnter}>
              <BarMeterInputs label="range bar" disabled={!rangeActive} newBarNumerator={rangeMeter.numerator}
                newBarDenominator={rangeMeter.denominator} newBarMeterIsSuggested={!rangeMeterDraft}
                updateNewBarMeterField={updateRangeMeterField} />
            </span>
            <label class="settings-form__checkbox-row settings-form__checkbox-row--tight">
              <input type="checkbox" checked={deleteMarkers} disabled={!rangeActive || !includesMarkers}
                onInput={e => setDeleteMarkers(e.currentTarget.checked)} />
              <span>Delete Bars/Repeats/Tempi</span>
            </label>
          </>}
        </div>
        <div hidden={copyInsertCollapsed}>
          <label class="sequencer-option-row">
            <span>Arpeggiation</span>
            <select class="sidebar-input" aria-label="Range arpeggiation" disabled={!rangeActive} value={articulation}
              onChange={e => setArticulation(e.currentTarget.value)}>
              <option value="">Unchanged</option>
              <option value="chord">Set to chord</option>
              <option value="arpeggiate">Set to arp</option>
            </select>
          </label>
          <label class="sequencer-option-row">
            <span>Transposition</span>
            <ScalaField wrapperClass="sidebar-input" valid={!invalidInterval}
              cents={transposition ? cents : 0}>
              <input class="settings-form__scala-input settings-form__scala-input--right"
                type="text" placeholder="1/1" aria-label="Transposition"
                disabled={!rangeActive} value={transposeText} aria-invalid={!!invalidInterval}
                onInputCapture={normalizeIntervalInput} data-copy-draft
                onBlur={commitCopyDraft} onKeyDown={blurOnEnter}
                onInput={event => setTransposeText(event.currentTarget.value)} />
            </ScalaField>
          </label>
          {invalidInterval && <div role="alert" class="settings-form__feedback">Enter a ratio or cents, e.g. 3/2 or -100.0.</div>}
          {selection.transposition && snapSequenceToCurrentTuning &&
            <div class="settings-form__feedback">Turn off Snap to Current Tuning to hear the saved pitches.</div>}
        </div>
        <div class="sequencer-copy-block__copy-actions">
          <button type="button" class="preset-action-btn"
            disabled={!validSelection || copyUpToDate} onClick={handleCopySnapshotBlock}>Copy</button>
          {!copyInsertCollapsed &&
            <button title="Applies the chosen changes to the selected range." type="button" class="preset-action-btn"
              disabled={!validSelection || !hasChanges}
              onClick={() => applySelection(resolvedCopyRange.startPosition)}>Apply Changes in Place</button>}
          {!copyInsertCollapsed && (
            <span class="preset-actions preset-actions--library">
              <button type="button" class="preset-utility-btn" disabled={!history.canUndo}
                onClick={stepRangeHistory}>Undo</button>
              <button type="button" class="preset-utility-btn" disabled={!history.canRedo}
                onClick={stepRangeHistory}>Redo</button>
            </span>
          )}
        </div>
        <div class="sequencer-copy-block__range-final-actions">
          <span class="sequencer-copy-block__report" role="status">
            <span class="sequencer-copy-block__report-line">{copySummaryText}</span>
            {rangeActive && hasChanges && <span class="sequencer-copy-block__report-line">
              Changes: {describeTransformations(copySettings).join(" · ")}
            </span>}
            {copyStatus?.location === "selection" && copyStatusMessage}
          </span>
        </div>
        {markerNotice && <div role="status" class="settings-form__feedback">{markerNotice}</div>}
        <hr class="dsf-envelope-divider" />
        <div class="settings-form__action-row settings-form__action-row--top sequencer-copy-block__insert-row">
          <span class="sequencer-copy-block__insert-label">Insert at</span>
          <span class="sequencer-copy-block__insert-controls">
            <label class="sequencer-number-control">
              <span class="sequencer-copy-block__range-item-label">Position</span>
              <input
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                aria-label="copy snapshot insert global position"
                value={copyInsertPosition}
                {...buildAutoSelectInputProps()}
                onInput={(e) => setCopyInsertPosition(e.currentTarget.value)}
              />
            </label>
            <label class="sequencer-number-control">
              <span class="sequencer-copy-block__range-item-label">Bar</span>
              <input
                type={insertIsInsideBar ? "text" : "number"}
                inputMode="numeric"
                min={insertIsInsideBar ? undefined : "1"}
                step={insertIsInsideBar ? undefined : "1"}
                aria-label="copy snapshot insert bar number"
                value={copyInsertBarNumber}
                {...buildAutoSelectInputProps()}
                onInput={(e) => {
                  const nextValue = e.currentTarget.value;
                  setCopyInsertBarNumber(nextValue);
                  const nextPosition = resolveBarPositionFromBarNumber(nextValue);
                  if (nextPosition != null) setCopyInsertPosition(String(nextPosition));
                }}
                onBlur={() => {
                  setCopyInsertBarNumber(
                    insertIsInsideBar
                      ? `[${derivedInsertBarNumber}]`
                      : String(derivedInsertBarNumber),
                  );
                }}
              />
            </label>
          </span>
        </div>
        {!copyInsertAtBarBoundary && (movingBars || copiedSnapshotBlock?.includeBars) &&
          <div class="settings-form__feedback">Ranges with bars require a bar boundary.</div>}
        <div class="sequencer-copy-block__insert-actions">
          <span class="sequencer-copy-block__report">
            {clipboard && <span class="sequencer-copy-block__report-line" role="status">
              {copyUpToDate ? "Copy: same as selection" : `Copy: ${clipboard.summary}`}
            </span>}
            {copyStatus?.location === "insertion" && copyStatusMessage}
          </span>
          <div class="preset-actions preset-actions--library">
            <button title="Inserts the stored copy; it stays available for reuse."
              type="button"
              class="preset-action-btn"
              onClick={handleInsertSnapshotBlock}
              disabled={
                !copiedSnapshotBlock || (copiedSnapshotBlock.includeBars && !copyInsertAtBarBoundary)
              }
            >
              Insert Copy
            </button>
            <button title="Moves the selected range to the insert position."
              type="button"
              class="preset-action-btn"
              onClick={() => applySelection(Number(copyInsertPosition))}
              disabled={!validSelection || (movingBars && !copyInsertAtBarBoundary)}
            >
              Move Selection
            </button>
          </div>
        </div>
        {!copyInsertCollapsed && (
          <section aria-labelledby="sequence-create-events">
            <hr class="dsf-envelope-divider" />
            <p class="settings-form__subheading settings-form__section-heading" id="sequence-create-events"><b>Create Events</b></p>
            <SequenceMarkerControls
              newTempoPosition={newTempoPosition}
              setNewTempoPosition={updateNewTempoPosition}
              newTempoBpm={newTempoBpm}
              newTempoBpmIsSuggested={newTempoBpmIsSuggested}
              setNewTempoBpm={updateNewTempoBpm}
              newTempoBeatNumerator={newTempoBeatNumerator}
              newTempoBeatDenominator={newTempoBeatDenominator}
              newTempoBeatFractionIsSuggested={newTempoBeatFractionIsSuggested}
              updateNewTempoBeatFractionField={updateNewTempoBeatFractionField}
              addTempoAtRequestedPosition={addTempoAtRequestedPosition}
              onAddMarkerSpan={onAddMarkerSpan}
              tempi={tempi}
              repeats={repeats}
              newBarPosition={newBarPosition}
              newBarPositionIsSuggested={newBarPositionIsSuggested}
              setNewBarPosition={updateNewBarPosition}
              addBarAtRequestedPosition={addBarAtRequestedPosition}
              newBarNumerator={newBarNumerator}
              newBarDenominator={newBarDenominator}
              newBarMeterIsSuggested={newBarMeterIsSuggested}
              updateNewBarMeterField={updateNewBarMeterField}
              onAddRepeatMarker={addRepeatAtRequestedPosition}
            />
          </section>
        )}
      </fieldset>

      <fieldset>
        <legend><b>Edit & Play</b></legend>

        <SequenceControls commands={commands}
          onRefreshTransportReadout={refreshManualReadout}
          transportTarget={transportTarget}
          snapshotLabelMode={snapshotLabelMode}
          onSetSnapshotLabelMode={onSetSnapshotLabelMode}
          manualArpeggiation={normalizedManualArpeggiation}
          onManualArpeggiationChange={onManualArpeggiationChange}
          sequenceLegato={sequenceLegato}
          onSequenceLegatoChange={onSequenceLegatoChange}
          sequencePlaybackSpeed={sequencePlaybackSpeed}
          sequencePlaybackPitchOffset={sequencePlaybackPitchOffset}
          sequenceTimbreModWheelEnabled={sequenceTimbreModWheelEnabled}
          onSequencePlaybackSpeedChange={onSequencePlaybackSpeedChange}
          onSequencePlaybackSpeedPreview={previewTimedTransportSpeed}
          onSequencePlaybackPitchOffsetChange={onSequencePlaybackPitchOffsetChange}
          onSequencePlaybackPitchOffsetPreview={onSequencePlaybackPitchOffsetPreview}
          onSequenceTimbreModWheelEnabledChange={onSequenceTimbreModWheelEnabledChange}
          sequencePlayRepeats={sequencePlayRepeats}
          onSequencePlayRepeatsChange={onSequencePlayRepeatsChange}
          autoScrollEnabled={autoScrollEnabled}
          onAutoScrollEnabledChange={setAutoScrollEnabled}
          alwaysIncludeCents={alwaysIncludeCents}
          onAlwaysIncludeCentsChange={setAlwaysIncludeCents}
          snapSequenceToCurrentTuning={snapSequenceToCurrentTuning}
          chordDrift={chordDrift}
          onChordDriftChange={onChordDriftChange}
          chordRadius={chordRadius}
          onChordRadiusChange={onChordRadiusChange}
          chordProtect={chordProtect}
          onChordProtectChange={onChordProtectChange}
          chordIntervalDeviation={chordIntervalDeviation}
          onChordIntervalDeviationChange={onChordIntervalDeviationChange}
          onSnapSequenceToCurrentTuningChange={onSnapSequenceToCurrentTuningChange}
          playbackRowRef={playbackRowRef}
          playhead={playhead}
          selectedBarIndex={selectedBarIndex}
          timedBarSelectValue={timedTransportOwnsReadout ? timedTransportFieldValues.bar : null}
          sortedBars={sortedBars}
          snapshotSelectValue={displayedSnapshotSelectValue}
          renderedSnapshots={renderedSnapshots}
          impliedPendingSnapshotIndex={impliedPendingSnapshotIndex}
          snapshots={snapshots}
          playheadIsEnd={playheadIsEnd}
          cueSelectValue={displayedCueSelectValue}
          sequenceCueGroups={sequenceCueGroups}
          impliedPendingCueIndex={impliedPendingCueIndex}
          timedTransportUiState={timedTransportUiState}
          getTimedTransportDisplay={getTimedTransportDisplay}
          onTransportWheel={handleTransportWheel}
          terminalSequenceTarget={terminalSequenceTarget}
        />

        <div
          ref={bindScrollPanel}
          class="sequencer-scroll-panel"
          onScroll={rememberScrollPosition}
          onDragOver={(event) => {
            if (dragIdRef.current != null) updateSnapshotDragAutoscroll(event.clientY);
          }}
        >
          {snapshots.length === 0 ? (
            <p class="settings-form__feedback">No snapshots captured yet.</p>
          ) : (
            <div class="sequencer-list">
              {(structuralMarkersByDisplayBucket.get(-1) ?? []).map((marker) => (
                <div
                  key={structuralEventInstanceKey(marker)}
                  ref={(node) => {
                    const structuralKey = structuralEventRenderKey(marker);
                    if (marker.structuralType === "bar") {
                      if (node) barRowRefs.current.set(marker.id, node);
                      else barRowRefs.current.delete(marker.id);
                    }
                    if (structuralKey != null) {
                      if (node) barRowRefs.current.set(structuralKey, node);
                      else barRowRefs.current.delete(structuralKey);
                    }
                  }}
                  class="sequencer-item sequencer-item--bar"
                  data-sequence-structural-key={structuralEventRenderKey(marker)}
                >
                  {marker.structuralType === "bar" ? (
                    <BarRow
                      bar={marker}
                      barNumberById={barNumberById}
                      dnd={barRowDnd}
                      editing={barRowEditing}
                    />
                  ) : marker.structuralType === "repeat-start" ||
                    marker.structuralType === "repeat-end" ? (
                    <RepeatRow
                      repeat={marker}
                      timing={repeatRowTiming}
                      editing={repeatRowEditing}
                    />
                  ) : (
                    <TempoRow tempo={marker} timing={tempoRowTiming} editing={tempoRowEditing} />
                  )}
                </div>
              ))}
              <div ref={bindVirtualSequenceList} class="sequencer-virtual-list">
                {virtualSequenceLayout.rows.map((row) =>
                  row.type === "spacer" ? (
                    <div
                      key={row.key}
                      class="sequencer-virtual-spacer"
                      style={{ height: `${row.size}px` }}
                      aria-hidden="true"
                    />
                  ) : (
                    <SnapshotSequenceItem
                      key={row.item.snapshot.id}
                      snapshot={row.item.snapshot}
                      index={row.index}
                      selectedSnapshotId={selectedSnapshotId}
                      playingSnapshotId={playingSnapshotId}
                      playingSnapshotIds={playingSnapshotIds}
                      manualArpeggiationMode={normalizedManualArpeggiation.mode}
                      dragState={sharedDragState}
                      structure={sharedStructure}
                      rows={sharedRows}
                      actions={sharedActions}
                      virtualMeasure={measureVirtualSequenceItem}
                      pitchFrameHeader={row.item.pitchFrameHeader}
                      pitchFrameExpanded={row.item.pitchFrameExpanded}
                      pitchFrameLocked={snapSequenceToCurrentTuning}
                    />
                  ),
                )}
              </div>
              {sequenceSaveFooterClearance > 0 && (
                <div
                  class="sequencer-scroll-end-clearance"
                  style={{ height: `calc(${sequenceSaveFooterClearance}px + var(--library-save-fade))` }}
                  aria-hidden="true"
                />
              )}
            </div>
          )}
        </div>

        {!topSequenceSaveVisible &&
          sequenceSaveActionState.visible &&
          typeof sequenceSaveActionState.action === "function" && (
            <div
              ref={sequenceSaveRowRef}
              class="settings-form__action-row library-save-row sequencer-fieldset__save-row"
            >
              <FloatingSave
                label={sequenceSaveActionState.label === "Save" ? "Save User Sequence" : sequenceSaveActionState.label}
                status={sequenceSaveActionState.status}
                onSave={sequenceSaveActionState.action}
              />
            </div>
          )}
      </fieldset>
    </div>
  );
};

export default Sequencer;
