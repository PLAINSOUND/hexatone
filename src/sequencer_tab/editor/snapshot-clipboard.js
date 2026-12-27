// The Copy & Insert clipboard.
//
// Copy keeps the score as it was (the workspace arrays are replaced, never
// changed in place, so keeping them costs nothing) together with the copied
// range. While the selection still covers that range, the copy follows the
// Copy & Insert controls: each change prepares it again from the kept score,
// so transformations never accumulate. A completed range change, an edit to
// the copied part of the score (its snapshots, or a marker that changes what
// Copy takes), a Copy & Insert operation or loading another sequence unlinks
// it; it then keeps its last prepared block.
import { buildSnapshotCopyBlock, copyMarkerSignature } from "../snapshot-workspace-runtime.js";
import { describeClipboard } from "./copy-summary.js";

// `lower` and `upper` are the selected snapshot positions (1-based) before any
// full-bar expansion. `snap` is the Snap to Current Tuning context at Copy.
// The marker arrays are kept as given, even when missing, so the link check
// can compare them with the current ones.
export function captureClipboardLink({ snapshots = [], bars, tempi, repeats, lower, upper, snap = null }) {
  return {
    score: { snapshots, bars, tempi, repeats },
    lower,
    upper,
    startId: snapshots[lower - 1]?.id ?? null,
    endId: snapshots[upper - 1]?.id ?? null,
    snap,
  };
}

// The block the controls describe, prepared from the kept score.
// Returns null when the settings cannot be applied (e.g. an out-of-range
// transposition, or Snap to Current Tuning without a tuning).
export function prepareClipboardBlock(link, settings) {
  if (!link) return null;
  const { reversed = false, snap = false, addMeter = null, transposition = null, ...options } = settings;
  if (snap && !link.snap) return null;
  const reverse = reversed && link.lower !== link.upper;
  return buildSnapshotCopyBlock({
    ...link.score,
    ...options,
    startPosition: reverse ? link.upper : link.lower,
    endPosition: reverse ? link.lower : link.upper,
    ...(addMeter && { addMeter }),
    ...(transposition && { transposition }),
    ...(snap && { snapRange: () => link.snap }),
  });
}

// The clipboard state for a prepared copy: the block, the link it follows,
// the settings it was prepared with, and its description, fixed now so it
// stays true once unlinked.
export function prepareClipboard(link, settings) {
  const block = prepareClipboardBlock(link, settings);
  if (!block) return null;
  return { block, link, settings, summary: describeClipboard(block, settings) };
}

// Whether two sets of Copy & Insert settings prepare the same copy.
export function sameCopySettings(a, b) {
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (key === "addMeter") {
      if ((a.addMeter?.numerator ?? null) !== (b.addMeter?.numerator ?? null) ||
        (a.addMeter?.denominator ?? null) !== (b.addMeter?.denominator ?? null)) return false;
    } else if (a[key] !== b[key]) return false;
  }
  return true;
}

// Whether the copy is still linked to the selection: the selection covers
// the copied snapshots, compared by ID (unchanged Start and End numbers that
// now cover other snapshots, after an insert or delete before them, are a new
// selection), and the score it was copied from is unedited there. The
// workspace replaces what it edits, so an edit shows as a different object:
// a snapshot within `span` (the prepared copy's range, which full-bar
// expansion can widen), or a marker array. A marker edit unlinks only if it
// changes the markers a Copy of the selection takes (copyMarkerSignature):
// a tempo or bar edited later in the score leaves the copy linked.
export function clipboardLinkHolds(link, current, lower, upper, span = null) {
  if (!link || link.startId == null || link.endId == null) return false;
  const { snapshots = [], bars, tempi, repeats } = current ?? {};
  if (snapshots[lower - 1]?.id !== link.startId || snapshots[upper - 1]?.id !== link.endId) return false;
  const kept = link.score;
  if (bars !== kept.bars || tempi !== kept.tempi || repeats !== kept.repeats) {
    link.markerSignature ??= copyMarkerSignature(kept, link.lower, link.upper);
    if (copyMarkerSignature({ snapshots, bars, tempi, repeats }, link.lower, link.upper) !== link.markerSignature) return false;
  }
  const from = Math.min(lower, span?.startPosition ?? lower);
  const to = Math.max(upper, span?.endPosition ?? upper);
  for (let index = from - 1; index < to; index++) {
    if (snapshots[index] !== kept.snapshots[index]) return false;
  }
  return true;
}
