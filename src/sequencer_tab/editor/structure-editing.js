// This module owns structural marker edits around snapshots.
// It updates bars, tempi, and repeats when snapshots are inserted, deleted, or
// moved so the sequence timeline stays aligned without embedding that logic in
// app.jsx or row components.

import {
  deriveEffectiveTempoMarkers,
  deriveTerminalBarlinePosition,
  deriveImplicitRepeatStartPosition,
  deriveImplicitRepeatStartPositionsForDanglingEnds,
  normalizeBarMarker,
  normalizeRepeatMarker,
  normalizeRepeatMarkers,
  normalizeTempoMarkers,
  normalizeTempoMode,
} from "../transport/transport.js";

function normalizeStructuralPosition(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(numeric * 1000000) / 1000000;
}

function shiftMarkerAfterInsertion(marker, insertionPosition, snapshotCount = 1) {
  const position = normalizeStructuralPosition(marker?.position);
  if (position == null || position < insertionPosition - 1e-9) return marker;
  return {
    ...marker,
    position: normalizeStructuralPosition(position + snapshotCount),
  };
}

function shiftMarkerAfterDeletion(
  marker,
  deletionPosition,
  { collapseWithinSnapshot = false } = {},
) {
  const position = normalizeStructuralPosition(marker?.position);
  if (position == null) return marker;
  const snapshotStart = deletionPosition;
  const snapshotEnd = deletionPosition + 1;

  if (collapseWithinSnapshot && position > snapshotStart + 1e-9 && position < snapshotEnd - 1e-9) {
    return {
      ...marker,
      position: snapshotStart,
    };
  }

  if (position >= snapshotEnd - 1e-9) {
    return {
      ...marker,
      position: normalizeStructuralPosition(position - 1),
    };
  }

  return marker;
}

function shiftMarkerAfterRangeDeletion(
  marker,
  startPosition,
  endPosition,
  { collapseWithinRange = false } = {},
) {
  const position = normalizeStructuralPosition(marker?.position);
  if (position == null) return marker;
  const snapshotStart = startPosition;
  const snapshotEnd = endPosition + 1;
  const deletedCount = Math.max(1, endPosition - startPosition + 1);

  if (collapseWithinRange && position > snapshotStart + 1e-9 && position < snapshotEnd - 1e-9) {
    return {
      ...marker,
      position: snapshotStart,
    };
  }

  if (position >= snapshotEnd - 1e-9) {
    return {
      ...marker,
      position: normalizeStructuralPosition(position - deletedCount),
    };
  }

  return marker;
}

function chooseLaterMarker(left, right) {
  const leftOriginalPosition = normalizeStructuralPosition(left?._originalPosition);
  const rightOriginalPosition = normalizeStructuralPosition(right?._originalPosition);
  if (leftOriginalPosition == null) return right;
  if (rightOriginalPosition == null) return left;
  if (rightOriginalPosition > leftOriginalPosition + 1e-9) return right;
  if (leftOriginalPosition > rightOriginalPosition + 1e-9) return left;
  return right;
}

function dedupeStructuralCollisions(markers = []) {
  const byPosition = new Map();
  markers.forEach((marker) => {
    const position = normalizeStructuralPosition(marker?.position);
    if (position == null) return;
    const key = position.toFixed(6);
    const current = byPosition.get(key);
    const candidate = current == null ? marker : chooseLaterMarker(current, marker);
    byPosition.set(key, candidate);
  });
  return [...byPosition.values()].map(({ _originalPosition, ...marker }) => marker);
}

export function shiftStructuralMarkersAfterSnapshotInsertion({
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
          shiftMarkerAfterInsertion(bar, normalizedInsertionPosition, normalizedSnapshotCount),
        )
      : [],
    tempi: Array.isArray(tempi)
      ? tempi.map((tempo) =>
          shiftMarkerAfterInsertion(tempo, normalizedInsertionPosition, normalizedSnapshotCount),
        )
      : [],
    repeats: Array.isArray(repeats)
      ? repeats.map((repeat) =>
          shiftMarkerAfterInsertion(repeat, normalizedInsertionPosition, normalizedSnapshotCount),
        )
      : [],
  };
}

export function shiftStructuralMarkersAfterSnapshotDeletion({
  bars = [],
  tempi = [],
  repeats = [],
  deletionPosition,
} = {}) {
  const normalizedDeletionPosition = Math.max(1, Math.round(Number(deletionPosition) || 1));
  const annotateOriginalPosition = (marker) => ({
    ...marker,
    _originalPosition: normalizeStructuralPosition(marker?.position),
  });

  const nextBars = dedupeStructuralCollisions(
    (Array.isArray(bars) ? bars : [])
      .map(annotateOriginalPosition)
      .map((bar) => shiftMarkerAfterDeletion(bar, normalizedDeletionPosition)),
  );

  const nextTempi = (Array.isArray(tempi) ? tempi : []).map((tempo) =>
    shiftMarkerAfterDeletion(tempo, normalizedDeletionPosition, { collapseWithinSnapshot: true }),
  );

  const nextRepeats = (Array.isArray(repeats) ? repeats : []).map((repeat) =>
    shiftMarkerAfterDeletion(repeat, normalizedDeletionPosition, { collapseWithinSnapshot: true }),
  );

  return {
    bars: nextBars,
    tempi: nextTempi,
    repeats: nextRepeats,
  };
}

// Opening markers belong to the following snapshot. Closing markers
// belong to the preceding one, including the terminal boundary.
export function markersInSnapshotRange(markers, range, type) {
  const start = range.startPosition;
  const end = range.endPosition + 1;
  const selected = (markers ?? []).filter(marker => {
    const position = normalizeStructuralPosition(marker.position);
    const closing = type === "repeats" ? marker.kind === "end" :
      type === "tempi" && normalizeTempoMode(marker.mode) === "gradual";
    return closing ? position > start && position <= end : position >= start && position < end;
  });
  if (type !== "repeats" || !selected.length) return selected;

  // Preserve both signs of a repeat crossing the selection. Standalone
  // signs remain editable. At a shared boundary the end comes first.
  const keep = new Set(selected);
  const stack = [];
  for (const marker of [...markers].sort((a, b) =>
    a.position - b.position || Number(a.kind === "start") - Number(b.kind === "start"))) {
    if (marker.kind !== "end") stack.push(marker);
    else if (stack.length) {
      const opening = stack.pop();
      if (keep.has(opening) !== keep.has(marker)) {
        keep.delete(opening);
        keep.delete(marker);
      }
    }
  }
  return selected.filter(marker => keep.has(marker));
}

export function removeRangeMarkers(sources, range, include) {
  const changes = {};
  if (!range.valid) return changes;
  for (const type of ["bars", "repeats", "tempi"]) {
    if (!include[type]) continue;
    const removed = new Set(markersInSnapshotRange(sources[type], range, type));
    if (removed.size) changes[type] = sources[type].filter(marker => !removed.has(marker));
  }
  return changes;
}

export function shiftStructuralMarkersAfterSnapshotRangeDeletion({
  bars = [],
  tempi = [],
  repeats = [],
  startPosition,
  endPosition,
  deleteBarsInRange = false,
  deleteTempiInRange = false,
  deleteRepeatsInRange = false,
} = {}) {
  const normalizedStartPosition = Math.max(1, Math.round(Number(startPosition) || 1));
  const normalizedEndPosition = Math.max(
    normalizedStartPosition,
    Math.round(Number(endPosition) || normalizedStartPosition),
  );
  const annotateOriginalPosition = (marker) => ({
    ...marker,
    _originalPosition: normalizeStructuralPosition(marker?.position),
  });
  const sources = {
    bars: Array.isArray(bars) ? bars : [],
    tempi: Array.isArray(tempi) ? tempi : [],
    repeats: Array.isArray(repeats) ? repeats : [],
  };
  const remaining = { ...sources, ...removeRangeMarkers(sources, {
    valid: true, startPosition: normalizedStartPosition, endPosition: normalizedEndPosition,
  }, { bars: deleteBarsInRange, tempi: deleteTempiInRange, repeats: deleteRepeatsInRange }) };

  const nextBars = dedupeStructuralCollisions(
    remaining.bars
      .map(annotateOriginalPosition)
      .map((bar) =>
        shiftMarkerAfterRangeDeletion(bar, normalizedStartPosition, normalizedEndPosition),
      ),
  );

  const nextTempi = remaining.tempi
    .map((tempo) =>
      shiftMarkerAfterRangeDeletion(tempo, normalizedStartPosition, normalizedEndPosition, {
        collapseWithinRange: true,
      }),
    );

  const nextRepeats = remaining.repeats
    .map((repeat) =>
      shiftMarkerAfterRangeDeletion(repeat, normalizedStartPosition, normalizedEndPosition, {
        collapseWithinRange: true,
      }),
    );

  return {
    bars: nextBars,
    tempi: nextTempi,
    repeats: nextRepeats,
  };
}

function normalizeRequestedBarPosition(position, bars = []) {
  const explicitPosition = Number(position);
  if (Number.isFinite(explicitPosition)) {
    return Math.max(1, Math.round(explicitPosition));
  }
  return bars.length > 0 ? Math.max(...bars.map((bar) => Number(bar.position) || 1)) + 1 : 1;
}

function findExistingBarAtPosition(bars, excludedBarId, nextPosition, snapshots) {
  const remainingBars = (bars ?? []).filter((bar) => bar.id !== excludedBarId);
  const terminalPosition = deriveTerminalBarlinePosition(snapshots, remainingBars);
  if (Number(nextPosition) >= Number(terminalPosition) - 1e-9) return null;
  return (
    (bars ?? []).find(
      (bar) =>
        bar.id !== excludedBarId && Math.abs(Number(bar.position) - Number(nextPosition)) < 1e-9,
    ) ?? null
  );
}

export function addSequenceBarMarker({
  bars = [],
  nextBarId,
  position = null,
  numerator = 4,
  denominator = 4,
  confirmReplace = () => true,
} = {}) {
  const id = Number(nextBarId);
  const nextPosition = normalizeRequestedBarPosition(position, bars);
  const nextNumerator = Math.max(0, Math.round(Number(numerator) || 0));
  const nextDenominator = Math.max(1, Math.round(Number(denominator) || 1));
  const existingBar =
    (bars ?? []).find((bar) => Math.abs(Number(bar.position) - nextPosition) < 1e-9) ?? null;
  if (existingBar) {
    if (!confirmReplace()) {
      return { bars, nextBarId: id - 1 };
    }
    return {
      bars: [
        ...(bars ?? []).filter((bar) => bar.id !== existingBar.id),
        normalizeBarMarker({
          id,
          position: nextPosition,
          numerator: nextNumerator,
          denominator: nextDenominator,
        }),
      ],
      nextBarId: id,
    };
  }
  return {
    bars: [
      ...(bars ?? []),
      normalizeBarMarker({
        id,
        position: nextPosition,
        numerator: nextNumerator,
        denominator: nextDenominator,
      }),
    ],
    nextBarId: id,
  };
}

export function addBarsBeforeSnapshots({
  bars = [], snapshotCount = 0, nextBarId = 0, startPosition = 1, endPosition = snapshotCount,
  numerator = 4, denominator = 4,
} = {}) {
  const existingPositions = new Set(
    (bars ?? [])
      .map((bar) => Number(bar.position))
      .filter((position) => Number.isFinite(position))
      .map((position) => position.toFixed(3)),
  );

  const additions = [];
  let resolvedNextId = Number(nextBarId) || 0;
  for (let position = Math.max(1, startPosition); position <= Math.min(endPosition, snapshotCount); position++) {
    const key = position.toFixed(3);
    if (existingPositions.has(key)) continue;
    resolvedNextId += 1;
    additions.push(normalizeBarMarker({ id: resolvedNextId, position, numerator, denominator }));
    existingPositions.add(key);
  }

  if (additions.length === 0) {
    return { bars, nextBarId: Number(nextBarId) || 0 };
  }
  return {
    bars: [...(bars ?? []), ...additions],
    nextBarId: resolvedNextId,
  };
}

// A paired edit must be representable by the playback model. An
// intervening marker would change the start of the ramp or repeat.
export function markerSpanError(kind, markers, start, end) {
  const left = normalizeStructuralPosition(start);
  const right = normalizeStructuralPosition(end);
  if (kind === "tempo" && left >= 1 && right === left) return "";
  if (!(left >= 1 && right > left)) return "Choose an end position after the start.";
  if (kind === "tempo") {
    return markers.some(m => m.position > left && m.position < right)
      ? "An existing tempo divides this range." : "";
  }
  let open = false;
  for (const marker of normalizeRepeatMarkers(markers)) {
    if (marker.position < left || (marker.position === left && marker.kind === "end")) {
      open = marker.kind === "start";
    } else if (marker.position < right || (marker.position === right && marker.kind === "end")) {
      return "A repeat marker already lies in this range.";
    }
  }
  return open ? "This range starts inside a repeat." : "";
}

// A gradual edge is stored on its destination. Walk the four roles in an
// order that changes just one edge per click, skipping unavailable edges.
function tempoRole(incoming, outgoing) {
  if (incoming) return outgoing ? "Ramp Join" : "Ramp End";
  return outgoing ? "Ramp Start" : "Immediate";
}

export function tempoRoleMap(tempi) {
  const effective = deriveEffectiveTempoMarkers(tempi);
  const roles = new Map();
  effective.forEach((marker, index) => {
    const next = effective[index + 1];
    const incoming = index > 0 && marker.mode === "gradual";
    const outgoing = next?.mode === "gradual";
    const label = tempoRole(incoming, outgoing);
    if (!index && !next) {
      roles.set(marker.id, { label });
      return;
    }
    const changeOutgoing = next && (index === 0 || incoming === outgoing);
    const enabled = changeOutgoing ? outgoing : incoming;
    roles.set(marker.id, {
      label,
      nextLabel: changeOutgoing ? tempoRole(incoming, !outgoing) : tempoRole(!incoming, outgoing),
      editId: changeOutgoing ? next.id : marker.id,
      mode: enabled ? "immediate" : "gradual",
    });
  });
  return roles;
}

export function addTempoRamp({ tempi, start, end, bpm, target, beatNumerator, beatDenominator,
  targetBeatNumerator = beatNumerator, targetBeatDenominator = beatDenominator }) {
  if (markerSpanError("tempo", tempi, start, end) || !(bpm > 0 && target > 0)) return tempi;
  const first = normalizeStructuralPosition(start);
  const last = normalizeStructuralPosition(end);
  const markers = [];
  if (first !== last) {
    markers.push({ position: first, bpm, mode: "immediate", beatNumerator, beatDenominator });
  }
  markers.push({
    position: last, bpm: target, mode: first === last ? "immediate" : "gradual",
    beatNumerator: targetBeatNumerator, beatDenominator: targetBeatDenominator,
  });
  let next = tempi;
  for (const fields of markers) {
    const existing = next.findLast(marker => marker.position === fields.position);
    next = existing ? updateSequenceTempoMarker({ tempi: next, tempoId: existing.id, updates: fields })
      : addSequenceTempoMarker({ tempi: next, ...fields });
  }
  return next;
}

export function addRepeatSpan({ repeats, start, end, count }) {
  if (markerSpanError("repeat", repeats, start, end) || !Number.isInteger(count) || count < 2) return repeats;
  const id = repeats.reduce((max, marker) => Math.max(max, Number(marker.id) || 0), 0) + 1;
  return [...repeats,
    normalizeRepeatMarker({ id, position: start, kind: "start" }),
    normalizeRepeatMarker({ id: id + 1, position: end, kind: "end", repeatCount: count }),
  ];
}

export function addSequenceTempoMarker({
  tempi = [],
  position = null,
  bpm = 60,
  beatNumerator = 1,
  beatDenominator = 4,
  mode = "immediate",
} = {}) {
  const id =
    (Array.isArray(tempi) ? tempi : []).reduce(
      (max, tempo) => Math.max(max, Number(tempo?.id) || 0),
      0,
    ) + 1;
  const nextTempo = normalizeTempoMarkers(
    [
      {
        id,
        position,
        bpm,
        beatNumerator,
        beatDenominator,
        mode,
      },
    ],
    { includeDefault: false },
  )[0];
  return [...(tempi ?? []), nextTempo];
}

export function updateSequenceTempoMarker({ tempi = [], tempoId, updates = {} } = {}) {
  const source = Array.isArray(tempi) ? tempi : [];
  const hasMatchingTempo = source.some((tempo) => tempo.id === tempoId);
  if (!hasMatchingTempo && tempoId === "tempo:default") {
    const id = source.reduce((max, tempo) => Math.max(max, Number(tempo?.id) || 0), 0) + 1;
    const materializedDefault = normalizeTempoMarkers(
      [
        {
          id,
          position: 1,
          bpm: 60,
          beatNumerator: 1,
          beatDenominator: 4,
          beatLength: 1,
          mode: "immediate",
          ...updates,
        },
      ],
      { includeDefault: false },
    )[0];
    return [materializedDefault, ...source];
  }

  return source.map((tempo) =>
    tempo.id === tempoId
      ? normalizeTempoMarkers([{ ...tempo, ...updates }], { includeDefault: false })[0]
      : tempo,
  );
}

export function addSequenceRepeatMarker({ repeats = [], position = null, kind = "start", repeatCount = 2 } = {}) {
  let nextId =
    (Array.isArray(repeats) ? repeats : []).reduce(
      (max, marker) => Math.max(max, Number(marker?.id) || 0),
      0,
    ) + 1;
  const normalizedKind = kind === "end" ? "end" : "start";
  const normalizedPosition = Number.isFinite(Number(position))
    ? Math.round(Number(position) * 1000000) / 1000000
    : 1;

  if (normalizedKind === "end" && normalizedPosition <= 1) {
    return repeats;
  }

  const additions = [];
  if (normalizedKind === "end") {
    const implicitStartPosition = deriveImplicitRepeatStartPosition(repeats, normalizedPosition);
    if (implicitStartPosition != null) {
      additions.push(
        normalizeRepeatMarker({
          id: nextId,
          position: implicitStartPosition,
          kind: "start",
          repeatCount: null,
        }),
      );
      nextId += 1;
    }
  }

  additions.push(
    normalizeRepeatMarker({
      id: nextId,
      position: normalizedPosition,
      kind: normalizedKind,
      repeatCount: normalizedKind === "end" ? repeatCount : null,
    }),
  );
  nextId += 1;

  if (normalizedKind === "end") {
    const completed = [...(repeats ?? []), ...additions];
    const supplementalStartPositions = deriveImplicitRepeatStartPositionsForDanglingEnds(completed);
    supplementalStartPositions.forEach((startPosition) => {
      if (
        additions.some(
          (marker) =>
            marker.kind === "start" &&
            Math.abs(Number(marker.position) - Number(startPosition)) < 1e-9,
        )
      ) {
        return;
      }
      additions.push(
        normalizeRepeatMarker({
          id: nextId,
          position: startPosition,
          kind: "start",
          repeatCount: null,
        }),
      );
      nextId += 1;
    });
  }

  return [...(repeats ?? []), ...additions];
}

export function updateSequenceRepeatMarker({ repeats = [], repeatId, updates = {} } = {}) {
  return (repeats ?? []).map((marker) => {
    if (marker.id !== repeatId) return marker;
    const nextMarker = normalizeRepeatMarker({ ...marker, ...updates });
    if (
      nextMarker.kind === "end" &&
      updates != null &&
      Object.hasOwn(updates, "position") &&
      Number(nextMarker.position) <= 1
    ) {
      return marker;
    }
    return nextMarker;
  });
}

export function updateSequenceBarMarker({
  bars = [],
  snapshots = [],
  barId,
  updates = {},
  nextBarId = 0,
  confirmReplace = () => true,
} = {}) {
  const currentBar = (bars ?? []).find((bar) => bar.id === barId);
  const isRootBar = currentBar != null && Math.abs(Number(currentBar.position) - 1) < 1e-9;
  const rawNextPosition = Number(updates?.position);
  const nextPosition = Number.isFinite(rawNextPosition)
    ? Math.max(1, Math.round(rawNextPosition))
    : NaN;
  const normalizedUpdates = Number.isFinite(nextPosition)
    ? { ...updates, position: nextPosition }
    : updates;

  if (Number.isFinite(nextPosition) && isRootBar) {
    const existingBar = findExistingBarAtPosition(bars, barId, nextPosition, snapshots);
    if (existingBar) {
      if (!confirmReplace()) return { bars, nextBarId };
      const replacementId = Number(nextBarId) + 1;
      return {
        bars: [
          ...(bars ?? []).filter((bar) => bar.id !== existingBar.id),
          normalizeBarMarker({
            ...currentBar,
            ...normalizedUpdates,
            id: replacementId,
            position: nextPosition,
          }),
        ],
        nextBarId: replacementId,
      };
    }
    const replacementId = Number(nextBarId) + 1;
    return {
      bars: [
        ...(bars ?? []),
        normalizeBarMarker({
          ...currentBar,
          ...normalizedUpdates,
          id: replacementId,
          position: nextPosition,
        }),
      ],
      nextBarId: replacementId,
    };
  }

  if (Number.isFinite(nextPosition)) {
    const existingBar = findExistingBarAtPosition(bars, barId, nextPosition, snapshots);
    if (existingBar) {
      if (!confirmReplace()) return { bars, nextBarId };
      return {
        bars: (bars ?? [])
          .filter((bar) => bar.id !== existingBar.id)
          .map((bar) => (bar.id === barId ? { ...bar, ...normalizedUpdates } : bar)),
        nextBarId,
      };
    }
  }

  return {
    bars: (bars ?? []).map((bar) => (bar.id === barId ? { ...bar, ...normalizedUpdates } : bar)),
    nextBarId,
  };
}

export function moveSequenceBarMarker({
  bars = [],
  snapshots = [],
  barId,
  position,
  nextBarId = 0,
  confirmReplace = () => true,
} = {}) {
  const rawPosition = Number(position);
  const nextPosition = Number.isFinite(rawPosition) ? Math.max(1, Math.round(rawPosition)) : NaN;
  if (!Number.isFinite(nextPosition)) {
    return { bars, nextBarId };
  }

  const currentBar = (bars ?? []).find((bar) => bar.id === barId);
  const isRootBar = currentBar != null && Math.abs(Number(currentBar.position) - 1) < 1e-9;
  if (isRootBar) {
    const existingBar = findExistingBarAtPosition(bars, barId, nextPosition, snapshots);
    if (existingBar) {
      if (!confirmReplace()) return { bars, nextBarId };
      const replacementId = Number(nextBarId) + 1;
      return {
        bars: [
          ...(bars ?? []).filter((bar) => bar.id !== existingBar.id),
          normalizeBarMarker({ ...currentBar, id: replacementId, position: nextPosition }),
        ],
        nextBarId: replacementId,
      };
    }
    const replacementId = Number(nextBarId) + 1;
    return {
      bars: [
        ...(bars ?? []),
        normalizeBarMarker({ ...currentBar, id: replacementId, position: nextPosition }),
      ],
      nextBarId: replacementId,
    };
  }

  const existingBar = findExistingBarAtPosition(bars, barId, nextPosition, snapshots);
  if (existingBar) {
    if (!confirmReplace()) return { bars, nextBarId };
    return {
      bars: (bars ?? [])
        .filter((bar) => bar.id !== existingBar.id)
        .map((bar) => (bar.id === barId ? { ...bar, position: nextPosition } : bar)),
      nextBarId,
    };
  }

  return {
    bars: (bars ?? []).map((bar) => (bar.id === barId ? { ...bar, position: nextPosition } : bar)),
    nextBarId,
  };
}
