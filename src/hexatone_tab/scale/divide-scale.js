// Divide Equave / Divide Octave: replace the scale with an equal division of
// the same size, anchored so it can be compared with the tuning it replaces.
//
// One choice says what keeps its frequency and spelling:
// - "degree0":   scale degree 0
// - "center":    the Central Scale Degree (Hexatone Layout)
// - "reference": the Assigned (reference) Scale Degree
// - "bestfit":   no single degree; the division is placed so that the mean
//                absolute deviation, in cents, of its degrees from the old
//                degrees is as small as possible
// The whole division then moves by one offset D (cents of new 1/1 over old
// 1/1). The reference degree keeps its number; Reference Frequency changes so
// that the chosen degree sounds at its old frequency.
//
// Spelling: the HEJI anchor keeps its absolute pitch and its spelling. As the
// divided scale is tempered, every degree is spelled with tempered HEJI
// accidentals plus cents, measured from that same anchor. The chosen degree
// keeps its frequency, so it keeps its letter, accidental and cents deviation
// (unless that deviation was beyond ±50 cents: a tempered spelling always
// takes the nearest letter). These derived spellings become the Names column.

import { parseScalaInterval } from "../../shared/tuning/parse-scale.js";
import { spelledHejiLabel } from "../../shared/notation/key-label.js";
import { createReferenceFrame } from "../../shared/notation/reference-frame.js";

export const DIVIDE_ANCHORS = ["degree0", "center", "reference", "bestfit"];
export const DEFAULT_DIVIDE_ANCHOR = "reference";

const centsOf = (text, fallback) => {
  const parsed = parseScalaInterval(String(text ?? ""), "interval");
  return parsed?.valid && Number.isFinite(parsed.cents) ? parsed.cents : fallback;
};

// Cents of degree `degree` above 1/1 in a scale given as cents of degrees
// 1..n (the last is the equave). Degrees outside 0..n repeat by the equave.
function degreeCents(degrees, degree) {
  const n = degrees.length;
  if (!n) return 0;
  const equave = degrees[n - 1];
  const period = Math.floor(degree / n);
  const index = degree - period * n;
  return period * equave + (index === 0 ? 0 : degrees[index - 1]);
}

// Smallest mean absolute deviation: the median of the differences (for an
// even count, the midpoint of the two middle values).
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Cents as Scala text, never an exact ratio: "386.314", "0.0".
function formatCents(cents) {
  const text = cents.toFixed(3).replace(/0+$/, "");
  return text.endsWith(".") ? `${text}0` : text;
}

// Tempered HEJI spelling plus cents of degrees 0..n-1, measured from the
// anchor (label at anchorRatio cents above the new 1/1), as the HEJI key
// labels spell them. Null if the label cannot be read.
function deriveHejiNames(newDegrees, label, anchorRatio) {
  let frame;
  try {
    frame = createReferenceFrame({ anchorLabel: label, anchorRatio });
  } catch {
    return null;
  }
  const anchorCents = Number(anchorRatio);
  return newDegrees.map((_, degree) => {
    const cents = degreeCents(newDegrees, degree) - anchorCents;
    return spelledHejiLabel(frame, null, ((cents % 1200) + 1200) % 1200);
  });
}

/**
 * @param {object} settings - scale, fundamental, reference_degree, center_degree
 * @param {object} options
 * @param {"equave"|"octave"} options.divide - which interval to divide
 * @param {string} options.anchor - one of DIVIDE_ANCHORS
 * @param {string} [options.hejiAnchorLabel] - the effective HEJI anchor spelling
 * @param {string} [options.hejiAnchorRatio] - the effective HEJI anchor ratio
 * @returns {object} the scale_divide value: { scale, fundamental, anchor,
 *   offsetCents, and heji_anchor_* and note_names when there is a HEJI anchor }
 */
export function divideScale(settings, { divide, anchor = DEFAULT_DIVIDE_ANCHOR,
  hejiAnchorLabel = "", hejiAnchorRatio = "" } = {}) {
  const scale = Array.isArray(settings?.scale) ? settings.scale : [];
  const n = scale.length || Math.max(1, Number(settings?.equivSteps) || 1);
  const oldDegrees = Array.from({ length: n }, (_, index) =>
    centsOf(scale[index], (index + 1) * (1200 / n)));
  const equaveCents = divide === "octave" ? 1200 : oldDegrees[n - 1];
  const step = equaveCents / n;
  const newScale = Array.from({ length: n }, (_, index) => ((index + 1) * step).toFixed(1));
  const newDegrees = newScale.map(Number);

  const referenceDegree = Math.max(0, Math.trunc(Number(settings?.reference_degree) || 0));
  const centerDegree = Math.max(0, Math.trunc(Number(settings?.center_degree) || 0));
  const kept = anchor === "degree0" ? 0 : anchor === "center" ? centerDegree
    : anchor === "reference" ? referenceDegree : null;
  // D: cents of the new 1/1 above the old 1/1.
  const offsetCents = kept != null
    ? degreeCents(oldDegrees, kept) - degreeCents(newDegrees, kept)
    : median(Array.from({ length: n }, (_, degree) =>
      degreeCents(oldDegrees, degree) - degreeCents(newDegrees, degree)));

  const oldFundamental = Number(settings?.fundamental);
  let fundamental = oldFundamental;
  if (Number.isFinite(oldFundamental) && oldFundamental > 0 && anchor !== "reference") {
    const oldRoot = oldFundamental / 2 ** (degreeCents(oldDegrees, referenceDegree) / 1200);
    fundamental = oldRoot * 2 ** ((offsetCents + degreeCents(newDegrees, referenceDegree)) / 1200);
  }

  const result = { scale: newScale, fundamental, anchor, offsetCents };
  const label = String(hejiAnchorLabel ?? "").trim();
  if (label) {
    // The anchor stays at the same absolute pitch: relative to the new 1/1 it
    // moves down by D. Cents text makes the spelling tempered.
    const anchorCents = centsOf(String(hejiAnchorRatio ?? "").trim() || "1/1", 0) - offsetCents;
    const pitchClass = ((anchorCents % 1200) + 1200) % 1200;
    const anchorRatio = formatCents(Math.abs(pitchClass - 1200) < 5e-4 ? 0 : pitchClass);
    Object.assign(result, {
      heji_anchor_ratio: anchorRatio,
      heji_anchor_label: label,
      // A new frame: the old 1/1 spelling no longer describes 1/1.
      heji_anchor_root_label: "",
    });
    const names = deriveHejiNames(newDegrees, label, anchorRatio);
    if (names) result.note_names = names;
  }
  return result;
}
