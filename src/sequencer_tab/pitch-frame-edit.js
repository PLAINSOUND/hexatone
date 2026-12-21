// Editing a sequence pitch frame from the frame summary. The edit applies to
// the run of consecutive snapshots that share the edited frame (the run the
// summary heads).
//
// - Reference Frequency, or the Reference Ratio/Cents from 1/1: 1/1 moves and
//   every pitch moves with it; spellings, ratios and Scala intervals are kept
//   (440 → 392 keeps A as A; 220 Hz = 1/1 → 220 Hz = 3/2 lowers all by 3/2).
// - HEJI Anchor spelling or HEJI Anchor Ratio: pitches are kept; each note is
//   respelled from its interval in the new frame (new spelling and deviation).

import { canonicalHejiAnchorLabelInput } from "../shared/notation/heji-normalization.js";
import { midiPitchFromFrequency, parseCalculatorInterval } from "../calc_tab/runtime.js";
import {
  deriveSequenceScalaInterval,
  normalizeSequencePitchFrame,
  resolveSequenceScalaInterval,
  sequenceAnchorOctave,
  sequencePitchFrameKey,
  splitOctaveHejiName,
} from "./pitch-frame.js";

export const SEQUENCE_PITCH_FRAME_EDIT_FIELDS = Object.freeze([
  "referenceFrequency",
  "referenceInterval",
  "hejiAnchorLabel",
  "hejiAnchorInterval",
]);

function editedFrame(frame, field, rawValue) {
  const text = String(rawValue ?? "").trim();
  if (field === "referenceFrequency") {
    const referenceFrequency = Number(text);
    if (!Number.isFinite(referenceFrequency) || referenceFrequency <= 0) return null;
    return {
      ...frame,
      referenceFrequency,
      referenceLabel: midiPitchFromFrequency(referenceFrequency)?.noteName ?? frame.referenceLabel,
    };
  }
  if (field === "referenceInterval") {
    const parsed = parseCalculatorInterval(text);
    return parsed.valid ? { ...frame, referenceInterval: parsed.normalized } : null;
  }
  if (field === "hejiAnchorLabel") {
    const hejiAnchorLabel = canonicalHejiAnchorLabelInput(text);
    return hejiAnchorLabel ? { ...frame, hejiAnchorLabel } : null;
  }
  if (field === "hejiAnchorInterval") {
    const parsed = parseCalculatorInterval(text);
    return parsed.valid ? { ...frame, hejiAnchorInterval: parsed.normalized } : null;
  }
  return null;
}

function shiftContext(context, deltaCents) {
  const offset = Number(context?.midiCentsOffset);
  return context && Number.isFinite(offset)
    ? { ...context, midiCentsOffset: offset + deltaCents }
    : context;
}

// Same spelling, octave number following the sounding register.
function shiftNameOctave(name, octaveShift) {
  const parsed = octaveShift ? splitOctaveHejiName(name) : null;
  if (!parsed) return name;
  const deviation = parsed.hasDeviation
    ? `${parsed.deviationCents < 0 ? "−" : "+"}${Math.abs(parsed.deviationCents)}`
    : "";
  return `${parsed.spelling}${parsed.octave + octaveShift}${deviation}`;
}

// Only labels which mirrored the pitch spelling should move with it.
function setOriginalSpelling(note, next, name) {
  next.originalHejiName = name;
  if (note.originalDisplayLabel === note.originalHejiName) next.originalDisplayLabel = name;
}

function transposeNote(note, deltaSemitones, octaveShift) {
  const next = { ...note, midicents: Number(note.midicents) + deltaSemitones };
  if (octaveShift && note.hejiName) {
    next.hejiName = shiftNameOctave(note.hejiName, octaveShift);
    if (note.displayLabel === note.hejiName) next.displayLabel = next.hejiName;
  }
  if (octaveShift && note.originalHejiName) {
    setOriginalSpelling(note, next, shiftNameOctave(note.originalHejiName, octaveShift));
  }
  if (Number.isFinite(Number(note.originalMidicents))) {
    next.originalMidicents = Number(note.originalMidicents) + deltaSemitones;
  }
  if (note.rationalContext) {
    next.rationalContext = shiftContext(note.rationalContext, deltaSemitones * 100);
  }
  if (note.originalRationalContext) {
    next.originalRationalContext = shiftContext(note.originalRationalContext, deltaSemitones * 100);
  }
  return next;
}

// The note's interval from 1/1: its stored Scala interval when that still
// sounds at the note's pitch, otherwise the one derived from name, ratio or
// cents.
function noteInterval(pitch, frame) {
  const stored = pitch?.scalaIntervalDraft ? null : pitch?.scalaInterval;
  if (stored) {
    const resolved = resolveSequenceScalaInterval(stored, frame);
    if (resolved && Math.abs(resolved.midicents - Number(pitch.midicents)) * 100 <= 0.001) {
      return stored;
    }
  }
  return deriveSequenceScalaInterval(pitch, frame);
}

// One respelling pass: each distinct note interval (from the fields it is
// derived from) and each distinct new spelling is worked out once.
function createRespeller(oldFrame, newFrame) {
  const intervals = new Map();
  const names = new Map();
  const intervalOf = (pitch) => {
    const key = JSON.stringify([
      pitch?.scalaIntervalDraft ?? null,
      pitch?.scalaInterval ?? null,
      pitch?.hejiName ?? null,
      pitch?.ratioText ?? null,
      Number(pitch?.midicents),
    ]);
    if (!intervals.has(key)) intervals.set(key, noteInterval(pitch, oldFrame));
    return intervals.get(key);
  };
  const nameOf = (interval) => {
    if (!interval) return null;
    if (!names.has(interval)) {
      names.set(interval, resolveSequenceScalaInterval(interval, newFrame)?.hejiName ?? null);
    }
    return names.get(interval);
  };
  return (note) => {
    if (!Number.isFinite(Number(note?.midicents))) return note;
    const next = { ...note };
    const scalaInterval = intervalOf(note);
    if (!note.scalaInterval && scalaInterval) next.scalaInterval = scalaInterval;
    const hejiName = nameOf(scalaInterval);
    if (hejiName) {
      next.hejiName = hejiName;
      if (note.displayLabel === note.hejiName) next.displayLabel = hejiName;
    }
    if (note.originalHejiName != null && Number.isFinite(Number(note.originalMidicents))) {
      const originalName = nameOf(
        intervalOf({
          midicents: note.originalMidicents,
          hejiName: note.originalHejiName,
          ratioText: Object.prototype.hasOwnProperty.call(note, "originalRatioText")
            ? note.originalRatioText
            : note.ratioText,
        }),
      );
      if (originalName) setOriginalSpelling(note, next, originalName);
    }
    return next;
  };
}

// Returns { frame, snapshots: [{ id, pitchFrame, pitchFrameId, notes }] } for
// the snapshots to update, or null when the value is invalid or unchanged.
export function applySequencePitchFrameEdit(snapshots, startIndex, field, rawValue) {
  const list = snapshots ?? [];
  const start = list[startIndex];
  const oldFrame = normalizeSequencePitchFrame(start?.pitchFrame, start?.pitchFrameId);
  if (!oldFrame || !SEQUENCE_PITCH_FRAME_EDIT_FIELDS.includes(field)) return null;
  const candidate = editedFrame(oldFrame, field, rawValue);
  let newFrame = candidate ? normalizeSequencePitchFrame(candidate, oldFrame.id) : null;
  if (!newFrame || sequencePitchFrameKey(newFrame) === sequencePitchFrameKey(oldFrame)) {
    return null;
  }
  const runKey = sequencePitchFrameKey(oldFrame);
  let runEnd = startIndex;
  while (runEnd < list.length && sequencePitchFrameKey(list[runEnd]?.pitchFrame) === runKey) {
    runEnd += 1;
  }
  // The edited region becomes its own frame: reuse the id of an identical frame
  // elsewhere, keep the old id if no other region uses it, else take a new id.
  const outside = list.filter((_, index) => index < startIndex || index >= runEnd);
  const frameIdOf = (snapshot) => String(snapshot?.pitchFrame?.id ?? snapshot?.pitchFrameId ?? "");
  const newKey = sequencePitchFrameKey(newFrame);
  const sameFrame = outside.find((snapshot) => sequencePitchFrameKey(snapshot?.pitchFrame) === newKey);
  if (sameFrame) {
    newFrame = { ...newFrame, id: frameIdOf(sameFrame) || newFrame.id };
  } else {
    const taken = new Set(outside.map(frameIdOf).filter(Boolean));
    if (taken.has(newFrame.id)) {
      let counter = 1;
      while (taken.has(`frame-${counter}`)) counter += 1;
      newFrame = { ...newFrame, id: `frame-${counter}` };
    }
  }
  const transposes = field === "referenceFrequency" || field === "referenceInterval";
  const deltaSemitones = transposes
    ? 12 * Math.log2(newFrame.referenceFrequency / oldFrame.referenceFrequency) -
      (parseCalculatorInterval(newFrame.referenceInterval).cents -
        parseCalculatorInterval(oldFrame.referenceInterval).cents) /
        100
    : 0;
  const octaveShift = sequenceAnchorOctave(newFrame) - sequenceAnchorOctave(oldFrame);
  const respell = transposes ? null : createRespeller(oldFrame, newFrame);
  const updates = [];
  for (let index = startIndex; index < runEnd; index += 1) {
    const snapshot = list[index];
    const notes = (snapshot.notes ?? []).map((note) =>
      transposes
        ? Number.isFinite(Number(note?.midicents))
          ? transposeNote(note, deltaSemitones, octaveShift)
          : note
        : respell(note),
    );
    updates.push({ id: snapshot.id, pitchFrame: newFrame, pitchFrameId: newFrame.id, notes });
  }
  return { frame: newFrame, snapshots: updates };
}

// A frame describes intervals *from* 1/1. Moving 1/1 up divides both
// intervals by the transposition, keeping the sounding HEJI anchor fixed.
export function transposeSnapshotRange(selected, source, text) {
  const interval = parseCalculatorInterval(text);
  if (!interval.valid) return null;
  const frames = new Map();
  const ids = new Set();
  for (const snapshot of source) {
    ids.add(snapshot.pitchFrameId);
    ids.add(snapshot.pitchFrame?.id);
  }
  let serial = 0;
  const delta = interval.cents / 100;
  return selected.map(snapshot => {
    const old = normalizeSequencePitchFrame(snapshot.pitchFrame);
    const shift = note => Number.isFinite(Number(note.midicents)) ? transposeNote(note, delta, 0) : note;
    if (!old) return { ...snapshot, notes: (snapshot.notes ?? []).map(shift) };
    const key = sequencePitchFrameKey(old);
    if (!frames.has(key)) {
      const ref = parseCalculatorInterval(old.referenceInterval);
      const anchor = parseCalculatorInterval(old.hejiAnchorInterval);
      let candidate;
      if (interval.exact && ref.exact && anchor.exact) {
        const divide = value => {
          const ratio = value.ratio.div(interval.ratio).toFraction();
          return ratio.includes("/") ? ratio : ratio + "/1";
        };
        candidate = { ...old, referenceInterval: divide(ref), hejiAnchorInterval: divide(anchor) };
      } else {
        // Preserve the interval data when a cents shift cannot be expressed as a ratio.
        candidate = editedFrame(old, "referenceFrequency", old.referenceFrequency * 2 ** (delta / 12));
      }
      do { serial += 1; } while (ids.has(`frame-${serial}`));
      const frame = normalizeSequencePitchFrame({ ...candidate, id: `frame-${serial}` });
      if (!frame) throw new RangeError("Invalid transposed reference");
      frames.set(key, { frame, respell: createRespeller(old, frame) });
    }
    const { frame, respell } = frames.get(key);
    return { ...snapshot, pitchFrame: frame, pitchFrameId: frame.id,
      notes: (snapshot.notes ?? []).map(note => shift(respell(note))) };
  });
}
