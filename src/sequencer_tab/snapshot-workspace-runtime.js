import { remapSequenceSnapshotsToRuntime } from "./runtime-pitch-map.js";
import { transposeSnapshotRange } from "./pitch-frame-edit.js";
import { inspectRangeMarkers, forwardRangeTempi } from "./editor/range-markers.js";
import { sampleRangeTempo } from "./editor/range-tempo.js";
// This module owns structural snapshot mutations within a sequence workspace.
// It appends, duplicates, deletes, moves, and normalizes snapshots while
// keeping bars, tempi, repeats, and related workspace state aligned.

import { reverseSnapshotMarkers } from "./reverse-snapshot-markers.js";
import { buildSnapshotDescription } from "./labels.js";
import { captureSequenceNoteHejiName } from "./pitch-frame.js";
import { cloneJsonValue } from "../shared/persistence/clone-json-value.js";
import {
  normalizeManualArpeggiation,
  normalizeManualSnapshotTrigger,
} from "./manual-snapshot-arpeggiation.js";
import {
  addBarsBeforeSnapshots, removeRangeMarkers,
  markersInSnapshotRange,
  shiftStructuralMarkersAfterSnapshotRangeDeletion,
  shiftStructuralMarkersAfterSnapshotDeletion,
  shiftStructuralMarkersAfterSnapshotInsertion,
} from "./editor/structure-editing.js";
import { normalizeTempoMode } from "./transport/transport.js";

function clone(value) {
  return cloneJsonValue(value);
}

function normalizeSnapshotPosition(value, snapshotCount = 0, fallback = 1) {
  if (snapshotCount <= 0) return null;
  const numeric = Math.round(Number(value) || fallback);
  if (!Number.isFinite(numeric)) return Math.max(1, Math.min(snapshotCount, fallback));
  return Math.max(1, Math.min(snapshotCount, numeric));
}

function normalizeInsertionPosition(value, snapshotCount = 0) {
  const numeric = Math.round(Number(value) || 1);
  if (!Number.isFinite(numeric)) return 1;
  return Math.max(1, Math.min(snapshotCount + 1, numeric));
}

function normalizeMarkerPosition(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(numeric * 1000000) / 1000000;
}

function sortMarkers(markers = []) {
  return [...markers].sort((left, right) => {
    const leftPosition = Number(left?.position) || 0;
    const rightPosition = Number(right?.position) || 0;
    if (Math.abs(leftPosition - rightPosition) > 1e-9) return leftPosition - rightPosition;
    return String(left?.id ?? "").localeCompare(String(right?.id ?? ""));
  });
}

function shiftMarkerForCopyInsertion(
  marker,
  insertionPosition,
  snapshotCount = 1,
  shouldStayAtBoundary = () => false,
) {
  const position = normalizeMarkerPosition(marker?.position);
  if (position == null || position < insertionPosition - 1e-9) return marker;
  if (Math.abs(position - insertionPosition) < 1e-9 && shouldStayAtBoundary(marker)) {
    return marker;
  }
  return {
    ...marker,
    position: normalizeMarkerPosition(position + snapshotCount),
  };
}

function shiftStructuralMarkersForCopyInsertion({
  bars = [],
  tempi = [],
  repeats = [],
  insertionPosition,
  snapshotCount = 1,
} = {}) {
  const normalizedInsertionPosition = Math.max(1, Math.round(Number(insertionPosition) || 1));
  const normalizedSnapshotCount = Math.max(1, Math.round(Number(snapshotCount) || 1));
  return {
    bars: Array.isArray(bars)
      ? bars.map((bar) =>
          shiftMarkerForCopyInsertion(bar, normalizedInsertionPosition, normalizedSnapshotCount),
        )
      : [],
    tempi: Array.isArray(tempi)
      ? tempi.map((tempo) =>
          shiftMarkerForCopyInsertion(
            tempo,
            normalizedInsertionPosition,
            normalizedSnapshotCount,
            (marker) => normalizeTempoMode(marker?.mode) === "gradual",
          ),
        )
      : [],
    repeats: Array.isArray(repeats)
      ? repeats.map((repeat) =>
          shiftMarkerForCopyInsertion(
            repeat,
            normalizedInsertionPosition,
            normalizedSnapshotCount,
            (marker) => marker?.kind === "end",
          ),
        )
      : [],
  };
}

function nextNumericMarkerId(markers = []) {
  return (markers ?? []).reduce((max, marker) => Math.max(max, Number(marker?.id) || 0), 0) + 1;
}

function barStartAtOrBefore(position, bars = []) {
  const normalizedBars = sortMarkers(bars)
    .map((bar) => Math.round(Number(bar?.position) || 0))
    .filter((barPosition) => barPosition >= 1);
  let resolved = 1;
  normalizedBars.forEach((barPosition) => {
    if (barPosition <= position) resolved = barPosition;
  });
  return resolved;
}

function nextBarStartAfter(position, bars = []) {
  return (
    sortMarkers(bars)
      .map((bar) => Math.round(Number(bar?.position) || 0))
      .find((barPosition) => barPosition > position) ?? null
  );
}

function resetCopiedNotes(notes = []) {
  return (notes ?? []).map((note) => ({
    ...note,
    start: 0,
    end: 1,
    startFractionDenominator: 1,
    endFractionDenominator: 1,
  }));
}

export function resolveSnapshotCopyRange({
  snapshots = [],
  bars = [],
  startPosition = 1,
  endPosition = 1,
  includeBars = false,
} = {}) {
  const snapshotCount = Array.isArray(snapshots) ? snapshots.length : 0;
  if (snapshotCount <= 0) {
    return {
      snapshotCount: 0,
      valid: false,
      startPosition: null,
      endPosition: null,
      length: 0,
      includeBars: includeBars === true,
    };
  }

  const requestedStart = normalizeSnapshotPosition(startPosition, snapshotCount, 1);
  const requestedEnd = normalizeSnapshotPosition(endPosition, snapshotCount, requestedStart);
  const lowerRequested = Math.min(requestedStart, requestedEnd);
  const upperRequested = Math.max(requestedStart, requestedEnd);

  if (includeBars !== true || !bars?.length) {
    return {
      snapshotCount,
      valid: true,
      reversed: requestedStart > requestedEnd,
      requestedStartPosition: lowerRequested,
      requestedEndPosition: upperRequested,
      startPosition: lowerRequested,
      endPosition: upperRequested,
      length: upperRequested - lowerRequested + 1,
      includeBars: false,
    };
  }

  const expandedStart = barStartAtOrBefore(lowerRequested, bars);
  const nextBarStart = nextBarStartAfter(upperRequested, bars);
  const expandedEnd =
    nextBarStart == null
      ? snapshotCount
      : Math.max(expandedStart, Math.min(snapshotCount, nextBarStart - 1));

  return {
    snapshotCount,
    valid: true,
    reversed: requestedStart > requestedEnd,
    requestedStartPosition: lowerRequested,
    requestedEndPosition: upperRequested,
    startPosition: expandedStart,
    endPosition: expandedEnd,
    length: expandedEnd - expandedStart + 1,
    includeBars: true,
  };
}

export function buildSnapshotCopyBlock(options = {}) {
  const { snapshots, deleteMarkers, addMeter, transposition } = options;
  const block = copySelection(options);
  if (!block) return null;
  if (options.snapRange) {
    const { runtime, pitchFrame, snapshotLabelMode, options: snapOptions } = options.snapRange();
    if (!runtime?.scale?.length || !pitchFrame) return null;
    block.snapshots = remapSequenceSnapshotsToRuntime(block.snapshots, runtime, snapOptions)
      .map(snapshot => {
        const notes = snapshot.notes.map(note => {
          // A committed pitch is the new source for subsequent playback and edits.
          delete note.sequenceOriginalPitch;
          delete note.sequenceSnapGroup;
          return captureSequenceNoteHejiName(note, pitchFrame);
        });
        return {
          ...snapshot, notes, pitchFrame, pitchFrameId: pitchFrame.id,
          description: snapshot.descriptionManual ? snapshot.description :
            buildSnapshotDescription(notes, snapshotLabelMode),
        };
      });
  }
  if (transposition) {
    try {
      block.snapshots = transposeSnapshotRange(block.snapshots, snapshots, transposition);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return null;
    }
    if (!block.snapshots) return null;
  }
  if (deleteMarkers) {
    block.bars = [];
    block.tempi = [];
    block.repeats = [];
    block.includeBars = block.includeTempi = block.includeRepeats = false;
  }
  if (addMeter) {
    block.addMeter = addMeter;
    const existing = new Set(block.bars);
    const filled = addBarsBeforeSnapshots({
      bars: block.bars, snapshotCount: block.length, ...addMeter,
    });
    // IDs for new bars belong to the destination workspace.
    block.bars = sortMarkers(filled.bars.map(bar => existing.has(bar) ? bar : { ...bar, id: null }));
    block.includeBars = true;
  }
  return block;
}

function copySelection({
  snapshots = [],
  bars = [],
  tempi = [],
  repeats = [],
  startPosition = 1,
  endPosition = 1,
  includeBars = false,
  includeTempi = false,
  includeRepeats = false,
  resetNoteOffsets = false,
  articulation = null,
} = {}) {
  const range = resolveSnapshotCopyRange({
    snapshots,
    bars,
    startPosition,
    endPosition,
    includeBars,
  });
  if (!range.valid) return null;

  const startIndex = range.startPosition - 1;
  const endIndex = range.endPosition - 1;
  const copiedSnapshots = (snapshots ?? []).slice(startIndex, endIndex + 1).map((snapshot) => {
    const copiedSnapshot = clone(snapshot);
    if (resetNoteOffsets === true) {
      copiedSnapshot.notes = resetCopiedNotes(copiedSnapshot.notes);
    }
    if (articulation === "chord" || articulation === "arpeggiate") {
      copiedSnapshot.manualTrigger = {
        ...normalizeManualSnapshotTrigger(snapshot.manualTrigger), articulation,
      };
    }
    return copiedSnapshot;
  });

  const block = {
    range,
    length: range.length,
    includeBars: range.includeBars,
    includeTempi: includeTempi === true,
    includeRepeats: includeRepeats === true,
    resetNoteOffsets: resetNoteOffsets === true,
    articulation,
    snapshots: copiedSnapshots,
  };
  if (range.reversed) copiedSnapshots.reverse();
  return { ...block, ...copyRangeMarkers(range, { snapshots, bars, tempi, repeats }, { includeTempi, includeRepeats }) };
}

// The bars, tempi, and repeats Copy takes for a resolved range, in the copy's
// own positions; markers only, so no note is cloned.
export function copyRangeMarkers(range, { snapshots = [], bars = [], tempi = [], repeats = [] } = {},
  { includeTempi = false, includeRepeats = false } = {}) {
  const source = { bars, tempi, snapshots };
  const analysis = inspectRangeMarkers(range, includeRepeats ? repeats : [], includeTempi ? tempi : []);
  if (range.reversed) return reverseSnapshotMarkers(range, source, analysis);

  const mapMarkerIntoBlock = (marker) => {
    const position = normalizeMarkerPosition(marker?.position);
    if (position == null) return null;
    return {
      ...clone(marker),
      position: normalizeMarkerPosition(position - range.startPosition + 1),
    };
  };

  const copyMarkers = (type, markers) =>
    sortMarkers(markersInSnapshotRange(markers, range, type).map(mapMarkerIntoBlock));
  return {
    bars: range.includeBars ? copyMarkers("bars", bars) : [],
    tempi: includeTempi ? forwardRangeTempi(range, analysis, source).map(mapMarkerIntoBlock) : [],
    repeats: analysis.pairs.flat().map(mapMarkerIntoBlock),
  };
}

// What every Copy of the selection lower–upper could take from the markers
// (either direction, with or without full bars, all marker types), as one
// string: two scores give the same copy markers exactly when theirs match.
export function copyMarkerSignature({ snapshots = [], bars = [], tempi = [], repeats = [] } = {}, lower, upper) {
  const score = { snapshots, bars, tempi, repeats };
  const parts = [];
  for (const reversed of [false, true]) {
    for (const includeBars of [false, true]) {
      const range = resolveSnapshotCopyRange({ snapshots, bars, includeBars,
        startPosition: reversed ? upper : lower, endPosition: reversed ? lower : upper });
      parts.push(range.valid ? [range.startPosition, range.endPosition,
        copyRangeMarkers(range, score, { includeTempi: true, includeRepeats: true })] : null);
    }
  }
  return JSON.stringify(parts);
}

// A gradual endpoint and a jump cannot share a position. Use one tick
// before the boundary for the endpoint, just as in reverseSnapshotMarkers.
function joinTempoPassage(passage, outside, start, length, resumeAt, source, nextId) {
  const end = start + length;
  const before = normalizeMarkerPosition(start - 0.000001);
  const incoming = outside.find(t => t.position === start && t.mode === "gradual");
  if (incoming) {
    outside[outside.indexOf(incoming)] = { ...incoming, position: before };
  } else if (start > 1 && source.tempi.some(t => t.mode === "gradual")) {
    const next = sortMarkers(source.tempi).find(t => t.position >= start);
    if (next?.mode === "gradual" && !outside.some(t => t.position === before)) {
      passage.unshift({ ...sampleRangeTempo(start, source), position: before, mode: "gradual", id: nextId() });
    }
  }
  const last = passage.at(-1);
  const resume = outside.some(t => t.position === end);
  const original = sampleRangeTempo(resumeAt, source);
  const same = last.bpm === original.bpm && last.beatNumerator === original.beatNumerator &&
    last.beatDenominator === original.beatDenominator;
  const next = sortMarkers(outside).find(t => t.position > end);
  if (!resume && (!same || next?.mode === "gradual")) {
    passage.push({ ...original, position: end, mode: "immediate", id: nextId() });
  }
  if (last.position === end && (resume || passage.at(-1) !== last)) {
    last.position = normalizeMarkerPosition(end - 0.000001);
  }
}

export function insertSnapshotCopyBlock({
  snapshots = [],
  bars = [],
  tempi = [],
  repeats = [],
  block = null,
  insertionPosition = 1,
  nextSnapshotId = 1,
  nextBarId = 0,
  preserveSnapshotIds = false,
  preserveMarkerIds = false,
} = {}) {
  const snapshotCount = Array.isArray(snapshots) ? snapshots.length : 0;
  if (!block || !Array.isArray(block.snapshots) || block.snapshots.length === 0) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      ids: {
        snapshotId: nextSnapshotId - 1,
        barId: nextBarId,
      },
      selectedSnapshotId: null,
      selectedSnapshotMarker: null,
      error: "empty-block",
    };
  }

  const normalizedInsertionPosition = normalizeInsertionPosition(insertionPosition, snapshotCount);
  const insertionAtBarBoundary =
    normalizedInsertionPosition === 1 ||
    normalizedInsertionPosition === snapshotCount + 1 ||
    (bars ?? []).some(
      (bar) => Math.abs((Number(bar?.position) || 0) - normalizedInsertionPosition) < 1e-9,
    );

  if (block.includeBars === true && !insertionAtBarBoundary) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      ids: {
        snapshotId: nextSnapshotId - 1,
        barId: nextBarId,
      },
      selectedSnapshotId: null,
      selectedSnapshotMarker: null,
      error: "bar-boundary-required",
    };
  }

  let resolvedNextSnapshotId = Math.max(1, Number(nextSnapshotId) || 1);
  const insertedSnapshots = block.snapshots.map((snapshot) => {
    const insertedSnapshot = clone(snapshot);
    if (!preserveSnapshotIds) insertedSnapshot.id = resolvedNextSnapshotId++;
    return insertedSnapshot;
  });
  const insertIndex = normalizedInsertionPosition - 1;
  const nextSnapshots = [...(snapshots ?? [])];
  nextSnapshots.splice(insertIndex, 0, ...insertedSnapshots);

  const shifted = shiftStructuralMarkersForCopyInsertion({
    bars,
    tempi,
    repeats,
    insertionPosition: normalizedInsertionPosition,
    snapshotCount: block.length,
  });

  let resolvedNextBarId = Math.max(0, Number(nextBarId) || 0);
  const insertedBars = (block.includeBars === true ? block.bars : []).map((bar) => {
    const insertedBar = {
      ...clone(bar),
      position: normalizeMarkerPosition(
        (Number(bar?.position) || 1) + normalizedInsertionPosition - 1,
      ),
    };
    if (!preserveMarkerIds || bar.id == null) insertedBar.id = ++resolvedNextBarId;
    return insertedBar;
  });

  let nextTempoId = nextNumericMarkerId([...shifted.tempi, ...(block.tempi ?? [])]);
  const retainedTempoIds = new Set(shifted.tempi.map(row => row.id));
  const insertedTempi = (block.includeTempi === true ? block.tempi : []).map((tempo) => {
    const insertedTempo = {
      ...clone(tempo),
      position: normalizeMarkerPosition(
        (Number(tempo?.position) || 1) + normalizedInsertionPosition - 1,
      ),
    };
    // A mirrored ramp can introduce new endpoints or share a source marker.
    if (!preserveMarkerIds || block.range?.reversed || tempo.id == null || retainedTempoIds.has(tempo.id)) {
      insertedTempo.id = nextTempoId++;
    }
    return insertedTempo;
  });

  if (insertedTempi.length && normalizedInsertionPosition <= snapshotCount) {
    joinTempoPassage(insertedTempi, shifted.tempi, normalizedInsertionPosition, insertedSnapshots.length,
      normalizedInsertionPosition, { tempi, bars, snapshots }, () => nextTempoId++);
  }

  let nextRepeatId = nextNumericMarkerId(shifted.repeats);
  const insertedRepeats = (block.includeRepeats === true ? block.repeats : []).map((repeat) => {
    const insertedRepeat = {
      ...clone(repeat),
      position: normalizeMarkerPosition(
        (Number(repeat?.position) || 1) + normalizedInsertionPosition - 1,
      ),
    };
    if (!preserveMarkerIds) insertedRepeat.id = nextRepeatId++;
    return insertedRepeat;
  });

  return {
    snapshots: nextSnapshots,
    bars: sortMarkers([...(shifted.bars ?? []), ...insertedBars]),
    tempi: sortMarkers([...(shifted.tempi ?? []), ...insertedTempi]),
    repeats: sortMarkers([...(shifted.repeats ?? []), ...insertedRepeats]),
    ids: {
      snapshotId: preserveSnapshotIds ? nextSnapshotId - 1 : resolvedNextSnapshotId - 1,
      barId: resolvedNextBarId,
    },
    selectedSnapshotId: insertedSnapshots[0]?.id ?? null,
    selectedSnapshotMarker: null,
    focus: {
      kind: "snapshot",
      snapshotIndex: insertIndex,
      snapshotId: insertedSnapshots[0]?.id ?? null,
      snapshotCount: nextSnapshots.length,
    },
    error: null,
  };
}

// Replace only the selected slots. A delete followed by insertion would
// shift unchecked markers and could remove the surrounding bar boundaries.
function applyBlockInPlace(block, snapshots, bars, tempi, repeats, nextBarId) {
  const { startPosition, endPosition, reversed } = block.range;
  const next = snapshots.slice();
  next.splice(startPosition - 1, block.length, ...block.snapshots);
  function mirror(type, original, included) {
    if (!reversed || !included || !block[type].length) return original;
    const moved = block[type]
      .filter(marker => type !== "bars" || marker.id != null)
      .map(marker => ({ ...marker, position: marker.position + startPosition - 1 }));
    if (type === "tempi") {
      // Reconstructed tempo spans can have synthetic endpoints and no source ID.
      const keep = original.filter(marker => marker.position < startPosition ||
        marker.position > endPosition + 1 ||
        (marker.position === endPosition + 1 && marker.mode !== "gradual"));
      let id = nextNumericMarkerId(original);
      const passage = moved.map(marker => ({ ...marker, id: id++ }));
      if (endPosition < snapshots.length) {
        joinTempoPassage(passage, keep, startPosition, block.length, endPosition + 1,
          { tempi, bars, snapshots }, () => id++);
      }
      return sortMarkers([...keep, ...passage]);
    }
    const replaced = new Set(block[type].map(marker => marker.id));
    return sortMarkers([...original.filter(marker => !replaced.has(marker.id)), ...moved]);
  }
  let nextBars = mirror("bars", bars, block.range.includeBars);
  if (block.addMeter) {
    ({ bars: nextBars, nextBarId } = addBarsBeforeSnapshots({
      bars: nextBars, snapshotCount: snapshots.length, nextBarId,
      startPosition, endPosition, ...block.addMeter,
    }));
    nextBars = sortMarkers(nextBars);
  }
  return {
    snapshots: next, bars: nextBars, ids: { barId: nextBarId },
    repeats: mirror("repeats", repeats, block.includeRepeats),
    tempi: mirror("tempi", tempi, block.includeTempi),
    range: block.range, insertionPosition: startPosition, changed: true, error: null,
    selectedSnapshotId: block.snapshots[0].id, selectedSnapshotMarker: null,
    focus: { kind: "snapshot", snapshotIndex: startPosition - 1,
      snapshotId: block.snapshots[0].id, snapshotCount: snapshots.length },
  };
}

export function moveSnapshotRangeInWorkspace({
  snapshots = [],
  bars = [],
  tempi = [],
  repeats = [],
  startPosition = 1,
  endPosition = 1,
  insertionPosition = 1,
  resetNoteOffsets = false, articulation = null, addMeter, deleteMarkers, transposition, snapRange,
  includeBars = false,
  includeTempi = false,
  includeRepeats = false,
  selectedSnapshotId = null,
  selectedSnapshotMarker = null,
  nextSnapshotId = 1,
  nextBarId = 0,
} = {}) {
  const block = buildSnapshotCopyBlock({
    snapshots,
    bars,
    tempi,
    repeats,
    startPosition,
    endPosition,
    resetNoteOffsets, articulation, addMeter, deleteMarkers, transposition, snapRange,
    includeBars,
    includeTempi,
    includeRepeats,
  });
  if (!block) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      selectedSnapshotId,
      selectedSnapshotMarker,
      changed: false,
      error: "empty-range",
    };
  }

  const sourceStart = block.range.startPosition;
  const sourceEndBoundary = block.range.endPosition + 1;
  const destination = normalizeInsertionPosition(insertionPosition, snapshots.length);
  const destinationAtBarBoundary =
    destination === 1 ||
    destination === snapshots.length + 1 ||
    (bars ?? []).some((bar) => Math.abs((Number(bar?.position) || 0) - destination) < 1e-9);
  nextBarId = Math.max(nextBarId, nextNumericMarkerId(bars) - 1);
  if (destination === sourceStart && (block.range.reversed || resetNoteOffsets || articulation ||
      addMeter || deleteMarkers || transposition || snapRange)) {
    const original = { bars, tempi, repeats };
    const filtered = deleteMarkers ? removeRangeMarkers(original, block.range, {
      bars: includeBars, tempi: includeTempi, repeats: includeRepeats,
    }) : {};
    return applyBlockInPlace(block, snapshots, filtered.bars ?? bars, filtered.tempi ?? tempi,
      filtered.repeats ?? repeats, nextBarId);
  }
  if (block.includeBars && !destinationAtBarBoundary) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      selectedSnapshotId,
      selectedSnapshotMarker,
      range: block.range,
      changed: false,
      error: "bar-boundary-required",
    };
  }

  if (destination >= sourceStart && destination <= sourceEndBoundary) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      selectedSnapshotId: block.snapshots[0]?.id ?? selectedSnapshotId,
      selectedSnapshotMarker: null,
      range: block.range,
      insertionPosition: sourceStart,
      changed: false,
      error: null,
    };
  }

  // Move only paired signs. Incomplete signs stay with the source.
  const movedRepeats = includeRepeats && !deleteMarkers
    ? new Set(block.repeats.map(marker => marker.id)) : null;
  const deleted = deleteSnapshotRangeFromWorkspace({
    snapshots,
    bars,
    tempi,
    repeats: movedRepeats ? repeats.filter(marker => !movedRepeats.has(marker.id)) : repeats,
    startPosition: block.range.startPosition,
    endPosition: block.range.endPosition,
    includeBars,
    includeTempi,
    includeRepeats: includeRepeats && !!deleteMarkers,
    selectedSnapshotId,
    selectedSnapshotMarker,
  });
  if (deleted.error) return deleted;

  const adjustedInsertionPosition =
    destination > sourceEndBoundary ? destination - block.length : destination;
  const inserted = insertSnapshotCopyBlock({
    snapshots: deleted.snapshots,
    bars: deleted.bars,
    tempi: deleted.tempi,
    repeats: deleted.repeats,
    block,
    insertionPosition: adjustedInsertionPosition,
    nextSnapshotId,
    nextBarId,
    preserveSnapshotIds: true,
    preserveMarkerIds: true,
  });
  return {
    ...inserted,
    range: block.range,
    insertionPosition: adjustedInsertionPosition,
    changed: inserted.error == null,
  };
}

export function deleteSnapshotRangeFromWorkspace({
  snapshots = [],
  bars = [],
  tempi = [],
  repeats = [],
  startPosition = 1,
  endPosition = 1,
  includeBars = false,
  includeTempi = false,
  includeRepeats = false,
  selectedSnapshotId = null,
  selectedSnapshotMarker = null,
} = {}) {
  const range = resolveSnapshotCopyRange({
    snapshots,
    bars,
    startPosition,
    endPosition,
    // Including structural markers must never expand a destructive snapshot selection.
    includeBars: false,
  });
  if (!range.valid) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      selectedSnapshotId,
      selectedSnapshotMarker,
      range,
      changed: false,
      error: "empty-range",
    };
  }

  const startIndex = range.startPosition - 1;
  const endIndex = range.endPosition - 1;
  const nextSnapshots = (snapshots ?? []).filter(
    (_, index) => index < startIndex || index > endIndex,
  );
  const shifted = shiftStructuralMarkersAfterSnapshotRangeDeletion({
    bars,
    tempi,
    repeats,
    startPosition: range.startPosition,
    endPosition: range.endPosition,
    deleteBarsInRange: includeBars === true,
    deleteTempiInRange: includeTempi === true,
    deleteRepeatsInRange: includeRepeats === true,
  });

  const snapshotAtDeletionPoint = nextSnapshots[startIndex] ?? null;
  const focus =
    snapshotAtDeletionPoint == null
      ? {
          kind: "end",
          snapshotIndex: nextSnapshots.length,
          snapshotId: null,
          snapshotCount: nextSnapshots.length,
        }
      : {
          kind: "snapshot",
          snapshotIndex: startIndex,
          snapshotId: snapshotAtDeletionPoint.id,
          snapshotCount: nextSnapshots.length,
        };

  return {
    snapshots: nextSnapshots,
    bars: shifted.bars,
    tempi: shifted.tempi,
    repeats: shifted.repeats,
    selectedSnapshotId: focus.snapshotId,
    selectedSnapshotMarker: null,
    focus,
    range,
    changed: true,
    error: null,
  };
}

export const MAX_EMPTY_SNAPSHOTS_PER_APPEND = 999;

export function appendSnapshotToWorkspace({
  count = 1,
  snapshots = [],
  notes = [],
  snapshotLabelMode = "proportion",
  sequenceAutoCreateBars = true,
  sequenceBars = [],
  nextSnapshotId = 1,
  nextBarId = 0,
  pitchFrame = null,
} = {}) {
  const snapshotNotes = (Array.isArray(notes) ? notes : []).map((note) =>
    pitchFrame ? captureSequenceNoteHejiName(note, pitchFrame) : note,
  );
  const amount = !snapshotNotes.length && Number.isInteger(count) &&
    count > 0 && count <= MAX_EMPTY_SNAPSHOTS_PER_APPEND ? count : 1;
  const nextSnapshots = [...(snapshots ?? [])];
  const existingBars = sequenceBars ?? [];
  const addedBars = [];
  let barId = nextBarId;
  const description = buildSnapshotDescription(snapshotNotes, snapshotLabelMode);
  for (let i = 0; i < amount; i++) {
    nextSnapshots.push({
      id: nextSnapshotId + i,
      length: 1,
      description,
      descriptionManual: false,
      manualTrigger: normalizeManualSnapshotTrigger(),
      notes: i === 0 ? snapshotNotes : [],
      ...(pitchFrame ? { pitchFrameId: pitchFrame.id, pitchFrame } : {}),
    });
    const position = nextSnapshots.length;
    if (sequenceAutoCreateBars && !existingBars.some(bar => Math.abs(Number(bar.position) - position) < 1e-9)) {
      addedBars.push({ id: ++barId, position, numerator: 4, denominator: 4 });
    }
  }

  const snapshotId = nextSnapshotId + amount - 1;
  return {
    snapshots: nextSnapshots,
    bars: addedBars.length ? [...existingBars, ...addedBars] : existingBars,
    ids: { snapshotId, barId },
    selectedSnapshotId: snapshotId,
    selectedSnapshotMarker: null,
  };
}

export function deleteSnapshotFromWorkspace({
  snapshots = [],
  bars = [],
  tempi = [],
  repeats = [],
  snapshotId,
  selectedSnapshotId = null,
  selectedSnapshotMarker = null,
} = {}) {
  const deletedSnapshotIndex = (snapshots ?? []).findIndex(
    (snapshot) => snapshot.id === snapshotId,
  );
  const nextSnapshots = (snapshots ?? []).filter((snapshot) => snapshot.id !== snapshotId);
  let nextBars = bars ?? [];
  let nextTempi = tempi ?? [];
  let nextRepeats = repeats ?? [];

  if (deletedSnapshotIndex >= 0) {
    const deletionPosition = deletedSnapshotIndex + 1;
    const shifted = shiftStructuralMarkersAfterSnapshotDeletion({
      bars,
      tempi,
      repeats,
      deletionPosition,
    });
    nextBars = shifted.bars;
    nextTempi = shifted.tempi;
    nextRepeats = shifted.repeats;
  }

  const snapshotAtDeletionPoint =
    deletedSnapshotIndex < 0 ? null : (nextSnapshots[deletedSnapshotIndex] ?? null);
  const focus =
    deletedSnapshotIndex < 0
      ? null
      : snapshotAtDeletionPoint == null
        ? {
            kind: "end",
            snapshotIndex: nextSnapshots.length,
            snapshotId: null,
            snapshotCount: nextSnapshots.length,
          }
        : {
            kind: "snapshot",
            snapshotIndex: deletedSnapshotIndex,
            snapshotId: snapshotAtDeletionPoint.id,
            snapshotCount: nextSnapshots.length,
          };

  return {
    snapshots: nextSnapshots,
    bars: nextBars,
    tempi: nextTempi,
    repeats: nextRepeats,
    selectedSnapshotId: focus == null ? selectedSnapshotId : focus.snapshotId,
    selectedSnapshotMarker: focus == null ? selectedSnapshotMarker : null,
    focus,
  };
}

export function buildClearedSequenceWorkspaceState() {
  return {
    snapshots: [],
    selectedSnapshotId: null,
    selectedSnapshotMarker: null,
    bars: [],
    tempi: [],
    repeats: [],
    ids: {
      snapshotId: 0,
      barId: 0,
    },
    activeSequenceSource: "",
    activeSequenceBuiltInName: "",
    activeSequenceName: "",
    activeSequenceSavedName: "",
    activeSequenceDescription: "",
    manualArpeggiation: normalizeManualArpeggiation(),
  };
}

export function moveSnapshotInWorkspace({ snapshots = [], fromId, toId, side = "before" } = {}) {
  const fromIdx = (snapshots ?? []).findIndex((snapshot) => snapshot.id === fromId);
  const toIdx = (snapshots ?? []).findIndex((snapshot) => snapshot.id === toId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return snapshots ?? [];
  const next = [...(snapshots ?? [])];
  const [moved] = next.splice(fromIdx, 1);
  const adjustedToIdx = fromIdx < toIdx ? toIdx - 1 : toIdx;
  const insertIdx = side === "after" ? adjustedToIdx + 1 : adjustedToIdx;
  next.splice(insertIdx, 0, moved);
  return next;
}

export function duplicateSnapshotInWorkspace({
  snapshots = [],
  bars = [],
  tempi = [],
  repeats = [],
  fromId,
  toId,
  side = "before",
  nextSnapshotId = 1,
} = {}) {
  const fromIdx = (snapshots ?? []).findIndex((snapshot) => snapshot.id === fromId);
  const toIdx = (snapshots ?? []).findIndex((snapshot) => snapshot.id === toId);
  if (fromIdx === -1 || toIdx === -1) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      ids: { snapshotId: nextSnapshotId - 1 },
    };
  }
  const source = snapshots[fromIdx];
  if (!source) {
    return {
      snapshots,
      bars,
      tempi,
      repeats,
      ids: { snapshotId: nextSnapshotId - 1 },
    };
  }
  const duplicate = {
    ...clone(source),
    id: nextSnapshotId,
  };
  const nextSnapshots = [...snapshots];
  const insertIdx = side === "after" ? toIdx + 1 : toIdx;
  nextSnapshots.splice(insertIdx, 0, duplicate);
  const insertionPosition = insertIdx + 1;
  const shifted = shiftStructuralMarkersAfterSnapshotInsertion({
    bars,
    tempi,
    repeats,
    insertionPosition,
    snapshotCount: 1,
  });

  return {
    snapshots: nextSnapshots,
    bars: shifted.bars,
    tempi: shifted.tempi,
    repeats: shifted.repeats,
    ids: { snapshotId: nextSnapshotId },
  };
}

export function updateSnapshotInWorkspace({
  snapshots = [],
  snapshotId,
  updates = {},
  snapshotLabelMode = "proportion",
} = {}) {
  return updateSnapshotsInWorkspace({
    snapshots,
    updates: [{ id: snapshotId, updates }],
    snapshotLabelMode,
  });
}

// Several snapshot updates in one pass: the array is rebuilt once and each
// affected automatic description is recalculated once.
export function updateSnapshotsInWorkspace({
  snapshots = [],
  updates = [],
  snapshotLabelMode = "proportion",
} = {}) {
  const updatesById = new Map(
    (updates ?? []).filter((entry) => entry?.id != null).map((entry) => [entry.id, entry.updates ?? {}]),
  );
  if (updatesById.size === 0) return snapshots ?? [];
  return (snapshots ?? []).map((snapshot) => {
    if (!updatesById.has(snapshot.id)) return snapshot;
    const snapshotUpdates = updatesById.get(snapshot.id);
    const nextSnapshot = {
      ...snapshot,
      ...snapshotUpdates,
      ...(Object.prototype.hasOwnProperty.call(snapshotUpdates, "description")
        ? { descriptionManual: true }
        : {}),
    };
    if (
      !nextSnapshot.descriptionManual &&
      Object.prototype.hasOwnProperty.call(snapshotUpdates, "notes") &&
      !Object.prototype.hasOwnProperty.call(snapshotUpdates, "description")
    ) {
      nextSnapshot.description = buildSnapshotDescription(nextSnapshot.notes, snapshotLabelMode);
    }
    return nextSnapshot;
  });
}

export function resetSnapshotDescriptionInWorkspace({
  snapshots = [],
  snapshotId,
  snapshotLabelMode = "proportion",
} = {}) {
  return (snapshots ?? []).map((snapshot) => {
    if (snapshot.id !== snapshotId) return snapshot;
    return {
      ...snapshot,
      description: buildSnapshotDescription(snapshot.notes, snapshotLabelMode),
      descriptionManual: false,
    };
  });
}
