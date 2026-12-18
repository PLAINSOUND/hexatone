// Sequence pitch frames make an editable HEJI name unambiguous. Exported
// sequences deduplicate these records; open workspaces also keep the resolved
// frame on each snapshot so that moves and copies remain self-contained.

import { hejiDeviationSuffix, spelledHejiLabel } from "../shared/notation/key-label.js";
import { parseHejiToStructure, pitchStructureToBaseId } from "../shared/notation/pitch-structure.js";
import { createReferenceFrame } from "../shared/notation/reference-frame.js";
import {
  canonicalHejiAnchorLabelInput,
  normalizeHejiPitchClassInput,
} from "../shared/notation/heji-normalization.js";
import {
  calculatorIntervalFromPitchStructure,
  midiPitchFromFrequency,
  parseCalculatorInterval,
} from "../calc_tab/runtime.js";
import { ratioToMonzoParts } from "../shared/tuning/interval.js";
import { BASE_BY_ID } from "../shared/notation/heji.js";

const DEFAULT_REFERENCE_FREQUENCY = 440;
const DEFAULT_REFERENCE_LABEL = "A4";
const SCALA_PITCH_EPSILON_CENTS = 0.000001;
const LETTER_SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const CHROMATIC_SEMITONES = { doubleflat: -2, flat: -1, natural: 0, sharp: 1, doublesharp: 2 };

function normalizedInterval(value, fallback = "1/1") {
  const parsed = parseCalculatorInterval(value);
  return parsed.valid ? parsed.normalized : fallback;
}

// Frames are immutable values, so normalisation and the notation setup derived
// from them are cached: a respelling pass resolves hundreds of notes against
// the same one or two frames.
const normalizedFrameCache = new WeakMap();
const DERIVED_CACHE_LIMIT = 64;

function boundedCacheGet(cache, key, compute) {
  if (cache.has(key)) return cache.get(key);
  const value = compute();
  if (cache.size >= DERIVED_CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

export function normalizeSequencePitchFrame(frame, fallbackId = "frame-1") {
  if (!frame || typeof frame !== "object") return null;
  let byFallback = normalizedFrameCache.get(frame);
  if (!byFallback) {
    byFallback = new Map();
    normalizedFrameCache.set(frame, byFallback);
  }
  if (byFallback.has(fallbackId)) return byFallback.get(fallbackId);
  const normalized = computeNormalizedSequencePitchFrame(frame, fallbackId);
  byFallback.set(fallbackId, normalized);
  // A normalised frame normalises to itself.
  if (normalized && normalized !== frame) {
    normalizedFrameCache.set(normalized, new Map([[fallbackId, normalized], [normalized.id, normalized]]));
  }
  return normalized;
}

function computeNormalizedSequencePitchFrame(frame, fallbackId) {
  const referenceFrequency = Number(frame.referenceFrequency);
  const hejiAnchorLabel = canonicalHejiAnchorLabelInput(
    frame.hejiAnchorLabel ?? frame.anchorLabel ?? "*nA",
  );
  if (!Number.isFinite(referenceFrequency) || referenceFrequency <= 0 || !hejiAnchorLabel) {
    return null;
  }
  return {
    id: String(frame.id ?? fallbackId).trim() || fallbackId,
    referenceLabel:
      String(frame.referenceLabel ?? DEFAULT_REFERENCE_LABEL).trim() || DEFAULT_REFERENCE_LABEL,
    referenceFrequency,
    referenceInterval: normalizedInterval(
      frame.referenceInterval ?? frame.referenceRatioCents ?? "1/1",
    ),
    hejiAnchorLabel,
    hejiAnchorInterval: normalizedInterval(
      frame.hejiAnchorInterval ?? frame.anchorInterval ?? frame.anchorRatioText ?? "1/1",
    ),
  };
}

export function sequencePitchFrameKey(frame) {
  const normalized = normalizeSequencePitchFrame(frame);
  if (!normalized) return "";
  return JSON.stringify([
    normalized.referenceLabel,
    normalized.referenceFrequency,
    normalized.referenceInterval,
    normalized.hejiAnchorLabel,
    normalized.hejiAnchorInterval,
  ]);
}

// A HEJI name with the cents suffix the Key Labels show for it (same code):
// whole cents from the HEJI anchor's 12-EDO grid, nothing at 0. The pitch is
// given as its interval from 1/1 in cents. Display only.
function sequenceHejiLabelWithCents(name, intervalCents, normalized) {
  const parsed = splitOctaveHejiName(name);
  const anchor = parseCalculatorInterval(normalized?.hejiAnchorInterval);
  if (!parsed || !anchor.valid || !Number.isFinite(Number(intervalCents))) return null;
  try {
    const structure = parseHejiToStructure(parsed.spelling);
    const suffix = hejiDeviationSuffix(
      sequenceNotationFrame(normalized),
      structure?.letter,
      pitchStructureToBaseId(structure),
      Number(intervalCents) - anchor.cents,
    );
    return `${parsed.spelling}${parsed.octave}${suffix}`;
  } catch {
    return null;
  }
}

// A frame pitch (given by its interval from 1/1): its label and frequency.
function sequencePitchFramePitch(normalized, intervalText) {
  const interval = parseCalculatorInterval(intervalText);
  const reference = parseCalculatorInterval(normalized?.referenceInterval);
  if (!normalized || !interval.valid || !reference.valid) return null;
  const frequency =
    normalized.referenceFrequency * Math.pow(2, (interval.cents - reference.cents) / 1200);
  const name = resolveSequenceScalaInterval(intervalText, normalized)?.hejiName;
  return {
    frequency,
    label: sequenceHejiLabelWithCents(name, interval.cents, normalized) ?? "",
  };
}

function formatSequenceFramePitch(pitch, { withFrequency = true } = {}) {
  if (!pitch) return "";
  const hz = `${pitch.frequency.toLocaleString(undefined, { maximumFractionDigits: 3 })} Hz`;
  if (!withFrequency) return pitch.label;
  return pitch.label ? `${pitch.label} = ${hz}` : hz;
}

// The reference pitch spelled in the frame's own HEJI notation, with cents.
// Falls back to the stored 12-EDO label only if the frame cannot be spelled.
export function sequencePitchFrameReferenceName(frame) {
  const normalized = normalizeSequencePitchFrame(frame);
  if (!normalized) return "";
  return (
    formatSequenceFramePitch(sequencePitchFramePitch(normalized, normalized.referenceInterval), {
      withFrequency: false,
    }) || normalized.referenceLabel
  );
}

// Where 1/1 sounds in the frame and how it is spelled (display only).
export function sequencePitchFrameUnison(frame) {
  return sequencePitchFramePitch(normalizeSequencePitchFrame(frame), "1/1");
}

export function formatSequencePitchFrameUnison(frame) {
  return formatSequenceFramePitch(sequencePitchFrameUnison(frame));
}

// A note's HEJI name with its cents, as on the Key Labels: "♮A4−2". Display only.
export function formatSequenceHejiNameWithCents(name, midicents, frame) {
  const normalized = normalizeSequencePitchFrame(frame);
  const label = normalized
    ? sequenceHejiLabelWithCents(
        name,
        sequenceIntervalCentsFromMidicents(midicents, normalized),
        normalized,
      )
    : null;
  return label ?? formatSequenceHejiNameForDisplay(name) ?? String(name ?? "");
}

// Fill a captured note's HEJI name (with octave) from the frame. A canvas label
// that is already a HEJI spelling is kept when it matches the pitch; scale
// labels such as "32°" are replaced by the spelling of the note's interval.
export function captureSequenceNoteHejiName(note, frame) {
  if (!note) return note;
  const normalized = normalizeSequencePitchFrame(frame);
  if (!normalized) return note;
  // An existing name is kept only if it sounds at the note's pitch in this
  // frame (it may come from another notation context).
  if (splitOctaveHejiName(note.hejiName)) {
    const named = resolveSequenceHejiName(note.hejiName, normalized);
    const pitch = Number(note.midicents);
    if (named && Number.isFinite(pitch) && Math.abs(named.midicents - pitch) * 100 <= 0.01) {
      return note;
    }
  }
  const fromLabel = inferSequenceHejiName(note, normalized);
  if (fromLabel) return { ...note, hejiName: fromLabel };
  const scalaInterval = deriveSequenceScalaInterval(note, normalized);
  const hejiName = resolveSequenceScalaInterval(scalaInterval, normalized)?.hejiName;
  return hejiName ? { ...note, hejiName } : note;
}

// The frame summary as labelled parts, so the title bar can set labels apart.
// Keep the full interval for tuning and export. A decimal point distinguishes
// Scala cents from integer ratios, including whole-cent values.
export function displayFrameInterval(value) {
  const text = String(value ?? "");
  return text.includes(".") && Number.isFinite(Number(text)) ? Number(text).toFixed(1) : text;
}

export function sequencePitchFrameSummaryParts(frame) {
  const normalized = normalizeSequencePitchFrame(frame);
  if (!normalized) return [];
  const unison = formatSequencePitchFrameUnison(normalized);
  return [
    {
      label: "Reference",
      value: `${sequencePitchFrameReferenceName(normalized)} = ${Number(normalized.referenceFrequency).toLocaleString(undefined, { maximumFractionDigits: 6 })} Hz = ${displayFrameInterval(normalized.referenceInterval)}`,
    },
    ...(unison ? [{ label: "1/1", value: unison }] : []),
    { label: "HEJI Anchor", value: `${normalized.hejiAnchorLabel} (0¢)` },
  ];
}

export function formatSequencePitchFrameCompact(frame) {
  return sequencePitchFrameSummaryParts(frame)
    .map(({ label, value }) => `${label} ${value}`)
    .join(" | ");
}

export function buildSequencePitchFrameRegistry(snapshots = [], existingFrames = []) {
  const knownById = new Map();
  for (const [index, frame] of (existingFrames ?? []).entries()) {
    const normalized = normalizeSequencePitchFrame(frame, `frame-${index + 1}`);
    if (normalized) knownById.set(normalized.id, normalized);
  }
  const frames = [];
  const idByKey = new Map();
  const resolvedFrames = (snapshots ?? []).map((snapshot) => {
    const embedded = normalizeSequencePitchFrame(snapshot?.pitchFrame, snapshot?.pitchFrameId);
    return embedded ?? knownById.get(String(snapshot?.pitchFrameId ?? "")) ?? null;
  });
  // A frame keeps its requested id unless a different frame already took it.
  // A replacement id is never one that a later frame requests, so ids stay
  // unique and recurring frames (A–B–A) keep their own values.
  const requestedIds = new Set(
    resolvedFrames.map((frame) => String(frame?.id ?? "").trim()).filter(Boolean),
  );
  const usedIds = new Set();
  const freshId = () => {
    let counter = 1;
    while (usedIds.has(`frame-${counter}`) || requestedIds.has(`frame-${counter}`)) counter += 1;
    return `frame-${counter}`;
  };
  const canonicalSnapshots = (snapshots ?? []).map((snapshot, index) => {
    const resolved = resolvedFrames[index];
    if (!resolved) {
      const { pitchFrame: _pitchFrame, ...rest } = snapshot;
      return rest;
    }
    const key = sequencePitchFrameKey(resolved);
    let id = idByKey.get(key);
    if (!id) {
      const requestedId = String(resolved.id ?? "").trim();
      id = requestedId && !usedIds.has(requestedId) ? requestedId : freshId();
      usedIds.add(id);
      frames.push({ ...resolved, id });
      idByKey.set(key, id);
    }
    const { pitchFrame: _pitchFrame, ...rest } = snapshot;
    return { ...rest, pitchFrameId: id };
  });
  const frameById = new Map(frames.map((frame) => [frame.id, frame]));
  const snapshotsWithScala = canonicalSnapshots.map((snapshot) => {
    const frame = frameById.get(snapshot.pitchFrameId);
    if (!frame) return snapshot;
    return {
      ...snapshot,
      notes: (snapshot.notes ?? []).map((note) =>
        note?.scalaInterval
          ? note
          : { ...note, scalaInterval: deriveSequenceScalaInterval(note, frame) },
      ),
    };
  });
  return { pitchFrames: frames, snapshots: snapshotsWithScala };
}

// Names saved before the anchor octave followed the frame were written as if
// the anchor sounded in octave 4. Shift such a name by the anchor's octave
// offset when that, and only that, makes it match the note's pitch.
function shiftedLegacyHejiName(name, midicents, frame, shift) {
  const parsed = splitOctaveHejiName(name);
  const pitch = Number(midicents);
  if (!shift || !parsed || !Number.isFinite(pitch)) return null;
  const matches = (candidate) => {
    const resolved = resolveSequenceHejiName(candidate, frame);
    return resolved && Math.abs(resolved.midicents - pitch) * 100 <= 0.01;
  };
  if (matches(name)) return null;
  const deviation = parsed.hasDeviation
    ? `${parsed.deviationCents < 0 ? "−" : "+"}${Math.abs(parsed.deviationCents)}`
    : "";
  const candidate = `${parsed.spelling}${parsed.octave + shift}${deviation}`;
  return matches(candidate) ? candidate : null;
}

function correctLegacyHejiOctave(note, frame, shift) {
  const hejiName = shiftedLegacyHejiName(note?.hejiName, note?.midicents, frame, shift);
  const originalHejiName = shiftedLegacyHejiName(
    note?.originalHejiName,
    note?.originalMidicents ?? note?.midicents,
    frame,
    shift,
  );
  if (!hejiName && !originalHejiName) return note;
  const next = { ...note };
  if (hejiName) {
    if (note.displayLabel === note.hejiName) next.displayLabel = hejiName;
    next.hejiName = hejiName;
  }
  if (originalHejiName) {
    if (note.originalDisplayLabel === note.originalHejiName) next.originalDisplayLabel = originalHejiName;
    next.originalHejiName = originalHejiName;
  }
  return next;
}

export function hydrateSequencePitchFrames(snapshots = [], pitchFrames = []) {
  const byId = new Map(
    (pitchFrames ?? [])
      .map((frame, index) => normalizeSequencePitchFrame(frame, `frame-${index + 1}`))
      .filter(Boolean)
      .map((frame) => [frame.id, frame]),
  );
  return (snapshots ?? []).map((snapshot) => {
    const frame =
      normalizeSequencePitchFrame(snapshot?.pitchFrame, snapshot?.pitchFrameId) ??
      byId.get(String(snapshot?.pitchFrameId ?? ""));
    if (!frame) return snapshot;
    const octaveShift = sequenceAnchorOctave(frame) - 4;
    return {
      ...snapshot,
      pitchFrameId: frame.id,
      pitchFrame: frame,
      notes: (snapshot.notes ?? []).map((rawNote) => {
        const note = correctLegacyHejiOctave(rawNote, frame, octaveShift);
        return note?.scalaInterval
          ? note
          : { ...note, scalaInterval: deriveSequenceScalaInterval(note, frame) };
      }),
    };
  });
}

export function captureSequencePitchFrame(runtime) {
  if (!runtime) return null;
  const settings = runtime?.settings ?? {};
  const referenceFrequency = Number(settings.fundamental) || DEFAULT_REFERENCE_FREQUENCY;
  const referenceDegree = Math.max(0, Number.parseInt(settings.reference_degree, 10) || 0);
  // Keys already includes degree zero. Its numeric scale loses exact ratios,
  // and a bare integer would be parsed as a Scala ratio instead of cents.
  const interval = runtime.tuning?.degreeIntervals?.[referenceDegree];
  const cents = runtime.tuning?.scale?.[referenceDegree] ?? settings.scale?.[referenceDegree];
  const referenceInterval = referenceDegree === 0 ? "1/1"
    : interval?.ratio?.toFraction() ?? (Number.isFinite(cents) ? formatSequenceCents(cents) : "1/1");
  const referenceLabel =
    midiPitchFromFrequency(referenceFrequency)?.noteName ?? DEFAULT_REFERENCE_LABEL;
  return normalizeSequencePitchFrame({
    id: "frame-1",
    referenceLabel,
    referenceFrequency,
    referenceInterval,
    hejiAnchorLabel: settings.heji_anchor_label_effective ?? settings.heji_anchor_label ?? "*nA",
    hejiAnchorInterval: settings.heji_anchor_ratio_effective ?? settings.heji_anchor_ratio ?? "1/1",
  });
}

export function splitOctaveHejiName(value, { fallbackOctave = null, fallbackName = null } = {}) {
  const source = String(value ?? "")
    .trim()
    .replace(/\s+/g, "")
    .replace(/\*-/g, "−");
  if (/^-?\d+$/u.test(source) && fallbackName != null) {
    const fallback = splitOctaveHejiName(fallbackName);
    const octave = Number(source);
    return fallback && Number.isInteger(octave) ? { ...fallback, octave } : null;
  }
  // "E-1" is octave −1, not E with a −1¢ deviation: a deviation needs an
  // octave before it (or a tempered spelling with a fallback octave).
  return (
    splitOctaveHejiSource(source, fallbackOctave, true) ??
    (/\D-\d+$/u.test(source) ? splitOctaveHejiSource(source, fallbackOctave, false) : null)
  );
}

function splitOctaveHejiSource(source, fallbackOctave, allowDeviation) {
  const deviationMatch = allowDeviation ? source.match(/([+\-−]\d+(?:\.\d+)?)¢?$/u) : null;
  const deviationText = deviationMatch?.[1] ?? "";
  const withoutDeviation = deviationMatch ? source.slice(0, deviationMatch.index) : source;
  const octaveMatch = withoutDeviation.match(/(-?\d+)$/);
  const octave = octaveMatch
    ? Number(octaveMatch[1])
    : fallbackOctave == null
      ? Number.NaN
      : Number(fallbackOctave);
  const pitchClassSource = octaveMatch
    ? withoutDeviation.slice(0, octaveMatch.index)
    : withoutDeviation;
  const spelling = normalizeHejiPitchClassInput(pitchClassSource);
  const deviationCents = deviationText ? Number(deviationText.replace("−", "-")) : 0;
  if (!spelling || !Number.isInteger(octave) || !Number.isFinite(deviationCents)) return null;
  const structure = parseHejiToStructure(spelling);
  const hasHigherPrimeInflection = Object.values(structure?.primeExponents ?? {}).some(Boolean);
  const normalizedSpelling =
    structure?.accidentalCount === 0 &&
    structure?.syntonic === 0 &&
    hasHigherPrimeInflection
      ? spelling.replace("\uE261", "")
      : spelling;
  const tempered = /[\uE2F1-\uE2F3]/u.test(normalizedSpelling);
  if (!tempered && Math.abs(deviationCents) > 1e-9) return null;
  return {
    spelling: normalizedSpelling,
    octave,
    deviationCents,
    hasDeviation: tempered || Boolean(deviationMatch),
    tempered,
  };
}

export function normalizeSequenceHejiName(value, options = {}) {
  const parsed = splitOctaveHejiName(value, options);
  if (!parsed) return null;
  const suffix = parsed.hasDeviation
    ? `${parsed.deviationCents < 0 ? "−" : "+"}${Math.abs(parsed.deviationCents)}`
    : "";
  return `${parsed.spelling}${parsed.octave}${suffix}`;
}

export function formatSequenceHejiNameForDisplay(value, options = {}) {
  const parsed = splitOctaveHejiName(value, options);
  if (!parsed) return null;
  if (!parsed.hasDeviation) return `${parsed.spelling}${parsed.octave}`;
  const roundedDeviation =
    Math.sign(parsed.deviationCents) * Math.round(Math.abs(parsed.deviationCents));
  const normalizedDeviation = Object.is(roundedDeviation, -0) ? 0 : roundedDeviation;
  return `${parsed.spelling}${parsed.octave}${normalizedDeviation < 0 ? "−" : "+"}${Math.abs(normalizedDeviation)}`;
}

export function resolveSequenceHejiName(value, frame, options = {}) {
  const parsedName = splitOctaveHejiName(value, options);
  const normalizedFrame = normalizeSequencePitchFrame(frame);
  if (!parsedName || !normalizedFrame) return null;
  const structure = parseHejiToStructure(parsedName.spelling);
  const resolved = calculatorIntervalFromPitchStructure({
    structure,
    anchorLabel: normalizedFrame.hejiAnchorLabel,
    anchorInterval: normalizedFrame.hejiAnchorInterval,
    deviationCents: parsedName.deviationCents,
    // The calculator places the anchor in octave 4.
    octave: parsedName.octave - (sequenceAnchorOctave(normalizedFrame) - 4),
  });
  const noteInterval = parseCalculatorInterval(resolved?.interval);
  const referenceInterval = parseCalculatorInterval(normalizedFrame.referenceInterval);
  if (!resolved?.valid || !noteInterval.valid || !referenceInterval.valid) return null;
  const frequency =
    normalizedFrame.referenceFrequency *
    Math.pow(2, (noteInterval.cents - referenceInterval.cents) / 1200);
  const midicents = 69 + 12 * Math.log2(frequency / 440);
  const canonicalName = normalizeSequenceHejiName(value, options);
  if (!resolved.exact)
    return { midicents, displayLabel: parsedName.spelling, hejiName: canonicalName };
  const ratio = parseCalculatorInterval(resolved.interval).ratio;
  const { monzo, residual } = ratioToMonzoParts(ratio);
  const rawRatioText = ratio.toFraction();
  const ratioText = rawRatioText.includes("/") ? rawRatioText : `${rawRatioText}/1`;
  return residual
    ? { midicents, displayLabel: parsedName.spelling, hejiName: canonicalName, ratioText }
    : { midicents, displayLabel: parsedName.spelling, hejiName: canonicalName, ratioText, monzo };
}

function formatSequenceCents(value) {
  const cents = Math.abs(Number(value)) < SCALA_PITCH_EPSILON_CENTS ? 0 : Number(value);
  return cents.toFixed(6);
}

function sequenceMidicentsFromIntervalCents(intervalCents, frame) {
  const normalizedFrame = normalizeSequencePitchFrame(frame);
  const referenceInterval = parseCalculatorInterval(normalizedFrame?.referenceInterval);
  if (!normalizedFrame || !referenceInterval.valid || !Number.isFinite(Number(intervalCents))) {
    return null;
  }
  const frequency =
    normalizedFrame.referenceFrequency *
    Math.pow(2, (Number(intervalCents) - referenceInterval.cents) / 1200);
  return 69 + 12 * Math.log2(frequency / 440);
}

function sequenceStructureSemitone(structure) {
  const chromatic = BASE_BY_ID[pitchStructureToBaseId(structure)]?.chromatic ?? "natural";
  return LETTER_SEMITONES[structure?.letter] + (CHROMATIC_SEMITONES[chromatic] ?? 0);
}

function sequenceOctaveForSpelling(spelling, centsFromAnchor, anchorLabel, anchorOctave = 4) {
  const structure = parseHejiToStructure(spelling);
  const anchorStructure = parseHejiToStructure(anchorLabel);
  const semitone = sequenceStructureSemitone(structure);
  const anchorSemitone = sequenceStructureSemitone(anchorStructure);
  if (
    !Number.isFinite(semitone) ||
    !Number.isFinite(anchorSemitone) ||
    !Number.isFinite(centsFromAnchor)
  ) {
    return null;
  }
  const anchorAbsoluteSemitone = (anchorOctave + 1) * 12 + anchorSemitone;
  const octave = Math.round(
    (anchorAbsoluteSemitone + centsFromAnchor / 100 - (12 + semitone)) / 12,
  );
  const relativeTemperedCents = ((octave + 1) * 12 + semitone - anchorAbsoluteSemitone) * 100;
  return {
    octave,
    structure,
    relativeTemperedCents,
  };
}

function formatSequenceDeviation(value) {
  const normalized = Math.abs(Number(value)) < SCALA_PITCH_EPSILON_CENTS ? 0 : Number(value);
  const magnitude = Number(Math.abs(normalized).toFixed(6)).toString();
  return `${normalized < 0 ? "−" : "+"}${magnitude}`;
}

// Octave of the HEJI anchor where it actually sounds in this frame (the
// anchor ratio placed against the reference frequency), e.g. A3 at 220 Hz.
const anchorOctaveCache = new Map();

export function sequenceAnchorOctave(frame) {
  const normalizedFrame = normalizeSequencePitchFrame(frame);
  if (!normalizedFrame) return 4;
  return boundedCacheGet(anchorOctaveCache, sequencePitchFrameKey(normalizedFrame), () =>
    computeSequenceAnchorOctave(normalizedFrame),
  );
}

function computeSequenceAnchorOctave(normalizedFrame) {
  const anchor = parseCalculatorInterval(normalizedFrame?.hejiAnchorInterval);
  if (!normalizedFrame || !anchor.valid) return 4;
  const anchorMidicents = sequenceMidicentsFromIntervalCents(anchor.cents, normalizedFrame);
  if (!Number.isFinite(anchorMidicents)) return 4;
  const data = sequenceOctaveForSpelling(
    normalizedFrame.hejiAnchorLabel,
    (anchorMidicents - 60) * 100,
    "*nC",
  );
  return Number.isInteger(data?.octave) ? data.octave : 4;
}

// Canvas labels are pitch classes; sequencer notation also needs the sounded
// register. Derive it from the destination spelling (including B#/Cb), not from
// the source note or the scale's equave index.
export function sequenceHejiNameAtMidicents(label, midicents) {
  const source = String(label ?? "");
  if (!source || !Number.isFinite(Number(midicents))) return source;
  const deviation = source.match(/[+\-−]\d+(?:\.\d+)?¢?$/u)?.[0] ?? "";
  const spelling = deviation ? source.slice(0, -deviation.length) : source;
  try {
    const data = sequenceOctaveForSpelling(
      canonicalHejiAnchorLabelInput(spelling), (Number(midicents) - 60) * 100, "*nC",
    );
    return data ? `${spelling}${data.octave}${deviation}` : source;
  } catch {
    return source;
  }
}

// JI spelling when the interval is a supported ratio; otherwise (or if the JI
// spelling fails) a tempered accidental with its cent deviation measured from
// the HEJI anchor.
const notationFrameCache = new Map();

function sequenceNotationFrame(normalizedFrame) {
  return boundedCacheGet(
    notationFrameCache,
    `${normalizedFrame.hejiAnchorLabel}|${normalizedFrame.hejiAnchorInterval}`,
    () =>
      createReferenceFrame({
        anchorLabel: normalizedFrame.hejiAnchorLabel,
        anchorRatio: normalizedFrame.hejiAnchorInterval,
        anchorOctave: 4,
      }),
  );
}

function sequenceHejiNameFromScalaInterval(resolved, frame) {
  const normalizedFrame = normalizeSequencePitchFrame(frame);
  const anchor = parseCalculatorInterval(normalizedFrame?.hejiAnchorInterval);
  if (!normalizedFrame || !anchor.valid) return null;
  const centsFromAnchor = resolved.cents - anchor.cents;
  const spell = (ratioText) => {
    try {
      const notationFrame = sequenceNotationFrame(normalizedFrame);
      const rawLabel = spelledHejiLabel(notationFrame, ratioText, centsFromAnchor, {
        suppressDeviation: Boolean(ratioText),
        forceShowZeroDeviation: true,
        temperedOnly: !ratioText,
      });
      const spelling = rawLabel.replace(/[+\-−]\d+(?:\.\d+)?¢?$/u, "");
      const octaveData = sequenceOctaveForSpelling(
        spelling,
        centsFromAnchor,
        normalizedFrame.hejiAnchorLabel,
        sequenceAnchorOctave(normalizedFrame),
      );
      if (!octaveData) return null;
      if (octaveData.structure.useTemperedAccidentals !== true) {
        return `${spelling}${octaveData.octave}`;
      }
      const deviation = centsFromAnchor - octaveData.relativeTemperedCents;
      return `${spelling}${octaveData.octave}${formatSequenceDeviation(deviation)}`;
    } catch {
      return null;
    }
  };
  return (resolved.ratioText ? spell(resolved.ratioText) : null) ?? spell(null);
}

// Name shown in a HEJI cell: the stored HEJI name, or, for a scale label such
// as "32°", the spelling derived from the note's pitch in its snapshot frame.
export function sequenceDisplayHejiName(note, frame) {
  const stored = note?.hejiName || note?.displayLabel || "";
  const formatted = formatSequenceHejiNameForDisplay(stored);
  if (formatted || !frame || note?.displayLabelEdited === true) return formatted ?? stored;
  const derived = captureSequenceNoteHejiName({ ...note, hejiName: undefined }, frame)?.hejiName;
  return (derived && formatSequenceHejiNameForDisplay(derived)) || stored;
}

export function sequenceIntervalCentsFromMidicents(midicents, frame) {
  const normalizedFrame = normalizeSequencePitchFrame(frame);
  const referenceInterval = parseCalculatorInterval(normalizedFrame?.referenceInterval);
  const pitch = Number(midicents);
  if (!normalizedFrame || !referenceInterval.valid || !Number.isFinite(pitch)) return null;
  const referenceMidicents =
    69 + 12 * Math.log2(normalizedFrame.referenceFrequency / DEFAULT_REFERENCE_FREQUENCY);
  return referenceInterval.cents + (pitch - referenceMidicents) * 100;
}

export function resolveSequenceScalaInterval(value, frame) {
  const parsed = parseCalculatorInterval(value);
  if (!parsed.valid) return null;
  const midicents = sequenceMidicentsFromIntervalCents(parsed.cents, frame);
  if (!Number.isFinite(midicents)) return null;
  if (!parsed.exact) {
    const resolved = {
      midicents,
      cents: parsed.cents,
      intervalText: formatSequenceCents(parsed.cents),
    };
    return { ...resolved, hejiName: sequenceHejiNameFromScalaInterval(resolved, frame) };
  }
  const { monzo, residual } = ratioToMonzoParts(parsed.ratio);
  const resolved = {
    midicents,
    cents: parsed.cents,
    intervalText: parsed.normalized,
    ratioText: parsed.normalized,
    ...(residual ? {} : { monzo }),
  };
  return { ...resolved, hejiName: sequenceHejiNameFromScalaInterval(resolved, frame) };
}

function matchingExactSequenceInterval(note, frame) {
  const noteMidicents = Number(note?.midicents);
  if (!Number.isFinite(noteMidicents)) return null;
  const namedPitch = resolveSequenceHejiName(note?.hejiName, frame);
  if (
    namedPitch?.ratioText &&
    Math.abs(Number(namedPitch.midicents) - noteMidicents) * 100 <= 0.001
  ) {
    return namedPitch.ratioText;
  }
  const ratio = parseCalculatorInterval(note?.ratioText);
  if (!ratio.valid || !ratio.exact) return null;
  const resolvedRatio = resolveSequenceScalaInterval(ratio.normalized, frame);
  return resolvedRatio && Math.abs(resolvedRatio.midicents - noteMidicents) * 100 <= 0.001
    ? ratio.normalized
    : null;
}

export function formatSequenceScalaInterval(note, frame) {
  if (note?.scalaIntervalDraft) {
    const draft = parseCalculatorInterval(note.scalaIntervalDraft);
    if (!draft.valid) return "";
    return draft.exact ? draft.normalized : Number(draft.cents).toFixed(1);
  }
  if (note?.displayLabelEdited !== true && note?.scalaInterval) {
    const stored = parseCalculatorInterval(note.scalaInterval);
    if (stored.valid) return stored.exact ? stored.normalized : Number(stored.cents).toFixed(1);
  }
  if (note?.displayLabelEdited !== true) {
    const namedPitch = resolveSequenceHejiName(note?.hejiName, frame);
    if (namedPitch?.ratioText) return namedPitch.ratioText;
  }
  const ratio = parseCalculatorInterval(note?.ratioText);
  if (ratio.valid && ratio.exact) return ratio.normalized;
  const targetCents = sequenceIntervalCentsFromMidicents(note?.midicents, frame);
  if (!Number.isFinite(targetCents)) return "";
  return Number(targetCents).toFixed(1);
}

export function formatEditableSequenceScalaInterval(note, frame) {
  if (note?.scalaIntervalDraft) return note.scalaIntervalDraft;
  if (note?.displayLabelEdited !== true && note?.scalaInterval) return note.scalaInterval;
  if (note?.displayLabelEdited !== true) {
    const namedPitch = resolveSequenceHejiName(note?.hejiName, frame);
    if (namedPitch?.ratioText) return namedPitch.ratioText;
  }
  const ratio = parseCalculatorInterval(note?.ratioText);
  if (ratio.valid && ratio.exact) return ratio.normalized;
  const targetCents = sequenceIntervalCentsFromMidicents(note?.midicents, frame);
  if (!Number.isFinite(targetCents)) return "";
  return formatSequenceCents(targetCents);
}

export function deriveSequenceScalaInterval(note, frame) {
  if (note?.scalaIntervalDraft) {
    const draft = parseCalculatorInterval(note.scalaIntervalDraft);
    if (draft.valid) return draft.exact ? draft.normalized : formatSequenceCents(draft.cents);
  }
  const exactInterval = matchingExactSequenceInterval(note, frame);
  if (exactInterval) return exactInterval;
  const targetCents = sequenceIntervalCentsFromMidicents(note?.midicents, frame);
  return Number.isFinite(targetCents) ? formatSequenceCents(targetCents) : "";
}

export function inferSequenceHejiName(note, frame) {
  const label = canonicalHejiAnchorLabelInput(note?.displayLabel ?? "");
  if (!label || !Number.isFinite(Number(note?.midicents))) return null;
  let best = null;
  for (let octave = -1; octave <= 10; octave += 1) {
    const resolved = resolveSequenceHejiName(`${label}${octave}+0`, frame);
    const error = resolved ? Math.abs(resolved.midicents - Number(note.midicents)) : Infinity;
    if (!best || error < best.error) best = { name: `${label}${octave}`, error };
  }
  return best?.error <= 0.001 ? best.name : null;
}
