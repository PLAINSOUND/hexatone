// Status text for the Copy & Insert selection.

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// "5–12", or "12–5" for a reversed range, or "5" for one snapshot.
export function formatSnapshotSpan(start, end, reversed = false) {
  if (start === end) return String(start);
  return reversed ? `${end}–${start}` : `${start}–${end}`;
}

// e.g. "Snapshots 5–12 expanded to 4–15 · 12 snapshots · 3 bars · 1 repeat · 2 tempi"
// Marker counts appear only for the marker types that are included. A reversed
// range reads end to start; "reversed" itself is listed with the transformations.
export function describeSnapshotSelection(range, counts) {
  if (!range?.valid || !counts) return "";
  const { startPosition, endPosition, requestedStartPosition, requestedEndPosition, reversed } = range;
  const requested = formatSnapshotSpan(requestedStartPosition, requestedEndPosition, reversed);
  const resolved = formatSnapshotSpan(startPosition, endPosition, reversed);
  const single = requestedStartPosition === requestedEndPosition;
  const parts = [
    `${single ? "Snapshot" : "Snapshots"} ${requested}` +
      (resolved === requested ? "" : ` expanded to ${resolved}`),
  ];
  if (counts.snapshots > 1) parts.push(count(counts.snapshots, "snapshot", "snapshots"));
  if (counts.bars != null) parts.push(count(counts.bars, "bar", "bars"));
  if (counts.repeats != null) parts.push(count(counts.repeats, "repeat", "repeats"));
  if (counts.tempi != null) parts.push(count(counts.tempi, "tempo", "tempi"));
  return parts.join(" · ");
}

// The Copy & Insert transformations, compactly: e.g. ["reversed",
// "transposed 3/2", "chords"]. `settings` are the Copy & Insert controls.
export function describeTransformations(settings = {}) {
  const parts = [];
  if (settings.reversed) parts.push("reversed");
  if (settings.transposition) parts.push(`transposed ${settings.transposition}`);
  if (settings.snap) parts.push("snapped to tuning");
  if (settings.articulation === "chord") parts.push("chords");
  if (settings.articulation === "arpeggiate") parts.push("arpeggiated");
  if (settings.resetNoteOffsets) parts.push("offsets reset");
  if (settings.deleteMarkers) parts.push("markers removed");
  if (settings.addMeter) parts.push(`${settings.addMeter.numerator}/${settings.addMeter.denominator} bars added`);
  return parts;
}

// e.g. "5–12 · 8 snapshots · reversed · transposed 3/2 · 2 bars · 1 repeat"
// The copied source positions, then what the prepared block holds, including
// bars it adds and tempo markers generated where it trims a tempo ramp.
// `settings` are the controls the copy was prepared with.
export function describeClipboard(block, settings = {}) {
  if (!block) return "";
  const range = block.range;
  const reversed = range?.reversed === true;
  const parts = [
    ...(range?.valid ? [formatSnapshotSpan(range.startPosition, range.endPosition, reversed)] : []),
    count(block.length, "snapshot", "snapshots"),
    ...describeTransformations({ ...settings, reversed }),
  ];
  if (block.includeBars) parts.push(count(block.bars.length, "bar", "bars"));
  if (block.includeRepeats) parts.push(count(block.repeats.length / 2, "repeat", "repeats"));
  if (block.includeTempi) parts.push(count(block.tempi.length, "tempo", "tempi"));
  return parts.join(" · ");
}
