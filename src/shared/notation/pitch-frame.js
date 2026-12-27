// This module owns pitch-frame resolution above committed scale data.
// It turns workspace slots plus notation structure into resolved pitch objects
// with ratio, cents, frequency, and display information for the UI.

import { addMonzos, subtractMonzos } from "./heji.js";
import {
  createPitchStructure,
  parseHejiToStructure,
  pitchStructureToMonzo,
} from "./pitch-structure.js";
import { getCommittedInterval, getWorkspaceSlot } from "../tuning/workspace.js";
import {
  monzoToCentsOnBasis,
  monzoToSafeFractionOnBasis,
  parseExactInterval,
} from "../tuning/interval.js";
import { normaliseHejiAnchorRatio } from "../tuning/parse-scale.js";

function cloneMonzo(monzo) {
  return Array.isArray(monzo) ? [...monzo] : null;
}

function intervalRatioText(interval) {
  if (interval?.ratio?.toFraction) {
    const text = interval.ratio.toFraction();
    return text.includes("/") ? text : `${text}/1`;
  }
  return interval?.sourceText ?? null;
}

function negateMonzo(monzo) {
  return Array.isArray(monzo) ? monzo.map((value) => -(value ?? 0)) : null;
}

function intervalFromExactMonzo(monzo) {
  if (!Array.isArray(monzo)) return null;
  const ratio = monzoToSafeFractionOnBasis(monzo);
  const ratioText = ratio == null ? null : intervalRatioText({ ratio });
  if (ratio == null) {
    return {
      exact: true,
      ratioRepresentable: false,
      cents: monzoToCentsOnBasis(monzo),
      ratio: null,
      ratioText: null,
      monzo: cloneMonzo(monzo),
      sourceText: null,
    };
  }
  return {
    ...parseExactInterval(ratioText),
    ratioRepresentable: true,
    ratioText,
  };
}

function invertExactInterval(interval) {
  if (!interval?.exact || !Array.isArray(interval?.monzo)) {
    return {
      exact: false,
      cents: Number.isFinite(interval?.cents) ? -interval.cents : null,
      ratio: null,
      ratioText: null,
      monzo: null,
      sourceText: null,
    };
  }
  return intervalFromExactMonzo(negateMonzo(interval.monzo));
}

function combineExactIntervals(a, b) {
  if (!Array.isArray(a?.monzo) || !Array.isArray(b?.monzo)) return null;
  return intervalFromExactMonzo(addMonzos(a.monzo, b.monzo));
}

function buildDegreePitch(frame, slot) {
  if (!slot) return null;
  const degreeInterval = slot.committedIdentity ?? null;
  const notationToDegreeInterval = combineExactIntervals(
    frame.notationZeroToDegree0Interval,
    degreeInterval,
  );
  const notationToDegreeCents =
    Number.isFinite(slot.cents) && Number.isFinite(frame.degree0ToNotationZeroInterval?.cents)
      ? slot.cents - frame.degree0ToNotationZeroInterval.cents
      : null;
  const referenceSlot = getWorkspaceSlot(frame.workspace, frame.referenceDegree);
  const frequencyHz =
    Number.isFinite(frame.referenceFrequencyHz) &&
    Number.isFinite(slot.cents) &&
    Number.isFinite(referenceSlot?.cents)
      ? frame.referenceFrequencyHz * Math.pow(2, (slot.cents - referenceSlot.cents) / 1200)
      : null;

  return {
    degree: slot.degree,
    degreeInterval,
    notationToDegreeInterval,
    notationToDegreeMonzo: cloneMonzo(notationToDegreeInterval?.monzo),
    notationToDegreeRatioText:
      notationToDegreeInterval?.ratioText ?? intervalRatioText(notationToDegreeInterval),
    notationToDegreeCents,
    frequencyHz,
  };
}

export function buildPitchFrame(settings, workspace) {
  const notationZeroStructure =
    parseHejiToStructure(settings?.heji_anchor_label || "") ??
    createPitchStructure({
      letter: "A",
    });
  const notationZeroAbsoluteMonzo = pitchStructureToMonzo(notationZeroStructure);
  const anchorInterval = parseExactInterval(
    normaliseHejiAnchorRatio(settings?.heji_anchor_ratio || "") || "1/1",
  );
  // heji_anchor_offset: the anchor sits this many cents above its ratio. The
  // ratio (monzo) still spells; only the cents, and so each deviation, move.
  const anchorOffset = Number(settings?.heji_anchor_offset) || 0;
  const degree0ToNotationZeroInterval = anchorOffset && Number.isFinite(anchorInterval?.cents)
    ? { ...anchorInterval, cents: anchorInterval.cents + anchorOffset }
    : anchorInterval;
  const notationZeroToDegree0Interval = invertExactInterval(degree0ToNotationZeroInterval);
  const degree0ToReferenceInterval = getCommittedInterval(
    workspace,
    settings?.reference_degree ?? 0,
  );
  const notationZeroToReferenceInterval = combineExactIntervals(
    notationZeroToDegree0Interval,
    degree0ToReferenceInterval,
  );

  return {
    notationZero: {
      structure: notationZeroStructure,
      absoluteMonzo: cloneMonzo(notationZeroAbsoluteMonzo),
      label: settings?.heji_anchor_label || "",
    },
    degree0ToNotationZeroInterval: {
      ...degree0ToNotationZeroInterval,
      ratioText: intervalRatioText(degree0ToNotationZeroInterval),
    },
    notationZeroToDegree0Interval: {
      ...notationZeroToDegree0Interval,
      ratioText: intervalRatioText(notationZeroToDegree0Interval),
    },
    degree0ToReferenceInterval,
    notationZeroToReferenceInterval,
    referenceDegree: settings?.reference_degree ?? 0,
    referenceFrequencyHz: settings?.fundamental ?? 440,
    workspace,
    equaveInterval: workspace?.baseScale?.equaveInterval ?? null,
  };
}

export function resolveDegreePitch(frame, degree) {
  return buildDegreePitch(frame, getWorkspaceSlot(frame.workspace, degree));
}

export function resolveStructurePitch(frame, structure) {
  const targetStructure = createPitchStructure(structure);
  const absoluteMonzo = pitchStructureToMonzo(targetStructure);
  const notationRelativeMonzo = subtractMonzos(absoluteMonzo, frame.notationZero.absoluteMonzo);
  const interval = intervalFromExactMonzo(notationRelativeMonzo);
  const degreeRelative = combineExactIntervals(frame.degree0ToNotationZeroInterval, interval);
  const referenceSlot = getWorkspaceSlot(frame.workspace, frame.referenceDegree);
  const degreeRelativeCents = degreeRelative?.cents ?? null;
  const frequencyHz =
    Number.isFinite(frame.referenceFrequencyHz) &&
    Number.isFinite(degreeRelativeCents) &&
    Number.isFinite(referenceSlot?.cents)
      ? frame.referenceFrequencyHz * Math.pow(2, (degreeRelativeCents - referenceSlot.cents) / 1200)
      : null;

  return {
    structure: targetStructure,
    notationRelativeMonzo,
    notationRelativeInterval: {
      ...interval,
      ratioText: interval?.ratioText ?? null,
    },
    degreeRelativeInterval: degreeRelative,
    cents: degreeRelativeCents,
    frequencyHz,
  };
}

export function pitchToDisplayRatio(pitch) {
  return pitch?.notationToDegreeRatioText ?? pitch?.notationRelativeInterval?.ratioText ?? null;
}

export function pitchToDisplayCents(pitch) {
  return pitch?.notationToDegreeCents ?? pitch?.cents ?? null;
}

export function pitchToFrequency(pitch) {
  return pitch?.frequencyHz ?? null;
}
