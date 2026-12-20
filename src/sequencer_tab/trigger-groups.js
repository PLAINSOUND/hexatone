// This module derives the sequencer's canonical event and cue stream.
// It converts snapshots plus structural markers into ordered note/bar/tempo/
// repeat events, then groups those events into shared-time cue bursts used by
// stepping, playback, and display logic.

import {
  deriveTerminalBarlinePosition,
  normalizeBarMarkers,
  normalizeRepeatMarkers,
  normalizeTempoMode,
} from "./transport/transport.js";
import { deriveSequenceLegatoFlags, normalizeSequenceLegatoMode, sequencePitchesMatch } from "./legato.js";
import { snapshotExpressionFields } from "./snapshot-expression.js";

// Distinguish releases that belong to already-sounding notes from note-offs
// that are paired with a same-time note-on inside the current cue burst.
function noteEventPhase(event) {
  if (event?.kind === "release") {
    const start = Number(event?.spanStart);
    const time = Number(event?.time ?? event?.absoluteTime);
    if (Number.isFinite(start) && Number.isFinite(time) && start < time) return 0; // old note off
    return 7; // new note off
  }
  return 6; // new note on
}

function sequenceRowPriority(event) {
  if (event?.type === "note") return noteEventPhase(event);
  if (event?.type === "repeat-end") return 1;
  if (event?.type === "repeat-start") return 2;
  if (event?.type === "tempo") return 3;
  if (event?.type === "bar") return 4;
  if (event?.type === "barline") return 5;
  return 6;
}

function noteFrequency(midicents) {
  const pitch = Number(midicents);
  if (!Number.isFinite(pitch)) return null;
  return 440 * Math.pow(2, (pitch - 69) / 12);
}

function normalizeNoteSpan(note, fallbackLength = 1) {
  const start = Number.isFinite(Number(note?.start)) ? Number(note.start) : 0;
  const rawEnd = Number.isFinite(Number(note?.end)) ? Number(note.end) : fallbackLength;
  const end = Math.max(start, rawEnd);
  return { start, end };
}

function normalizeTimeValue(value) {
  return Math.round(value * 1000000) / 1000000;
}

function snapshotBaseTime(snapshotIndex) {
  return Number(snapshotIndex) + 1;
}

function noteIdentity(note, fallbackLength = 1) {
  const midicents = Number.isFinite(Number(note?.midicents)) ? Number(note.midicents) : "na";
  const { start, end } = normalizeNoteSpan(note, fallbackLength);
  return note?.id ?? `${midicents}:${start}:${end}`;
}

function canRestoreEditedDisplayLabel(note) {
  return (
    Number.isFinite(Number(note?.originalMidicents)) ||
    (note?.displayLabelEdited === true && note?.originalDisplayLabel != null)
  );
}

export function deriveSnapshotTriggerGroups(snapshot, options = {}) {
  const length = Number.isFinite(Number(snapshot?.length)) ? Number(snapshot.length) : 1;
  const events = [];
  const legatoMode = normalizeSequenceLegatoMode(options?.legatoMode);

  for (const [noteIndex, note] of (snapshot?.notes ?? []).entries()) {
    const midicents = Number(note?.midicents);
    if (!Number.isFinite(midicents)) continue;
    const { start, end } = normalizeNoteSpan(note, length);
    const frequency = noteFrequency(midicents);
    const noteKey = noteIdentity(note, length);
    const legatoFlags = deriveSequenceLegatoFlags({
      note,
      noteIndex,
      previousSnapshot: options?.previousSnapshot,
      attackTime: start,
      mode: legatoMode,
    });

    events.push({
      ...legatoFlags,
      noteKey,
      noteId: note.id ?? `${midicents}:${start}:attack`,
      kind: "attack",
      time: start,
      spanStart: start,
      spanEnd: end,
      fractionDenominator: note.startFractionDenominator ?? null,
      midicents,
      frequency,
      displayLabel: note.displayLabel ?? "",
      hejiName: note.hejiName ?? note.displayLabel ?? "",
      ratioText: note.ratioText ?? null,
      scalaInterval: note.scalaInterval ?? null,
      scalaIntervalDraft: note.scalaIntervalDraft ?? null,
      displayLabelEdited: note.displayLabelEdited === true,
      canRestoreDisplayLabel: canRestoreEditedDisplayLabel(note),
      attackVelocity: note.attackVelocity ?? note.velocity ?? null,
      releaseVelocity: note.releaseVelocity ?? null,
      ...snapshotExpressionFields(note),
    });

    events.push({
      ...legatoFlags,
      noteKey,
      noteId: note.id ?? `${midicents}:${end}:release`,
      kind: "release",
      time: end,
      spanStart: start,
      spanEnd: end,
      fractionDenominator: note.endFractionDenominator ?? null,
      midicents,
      frequency,
      displayLabel: note.displayLabel ?? "",
      hejiName: note.hejiName ?? note.displayLabel ?? "",
      ratioText: note.ratioText ?? null,
      scalaInterval: note.scalaInterval ?? null,
      scalaIntervalDraft: note.scalaIntervalDraft ?? null,
      displayLabelEdited: note.displayLabelEdited === true,
      canRestoreDisplayLabel: canRestoreEditedDisplayLabel(note),
      attackVelocity: note.attackVelocity ?? note.velocity ?? null,
      releaseVelocity: note.releaseVelocity ?? null,
      ...snapshotExpressionFields(note),
    });
  }

  events.sort(
    (a, b) => a.time - b.time || noteEventPhase(a) - noteEventPhase(b) || b.midicents - a.midicents,
  );

  const groups = [];
  for (const event of events) {
    const time = normalizeTimeValue(event.time);
    const previous = groups.at(-1);
    if (!previous || previous.time !== time) {
      groups.push({ time, events: [event] });
      continue;
    }
    previous.events.push(event);
  }

  return groups;
}

function snapshotIndexForAbsoluteTime(time, snapshotCount) {
  const t = Number(time);
  if (!Number.isFinite(t) || snapshotCount <= 0) return 0;
  const rounded = Math.round(t);
  const isInteger = Math.abs(t - rounded) < 1e-9;
  const rawIndex = isInteger ? rounded - 2 : Math.floor(t - 1);
  return Math.max(0, Math.min(snapshotCount - 1, rawIndex));
}

export function isWholeSequencePosition(time) {
  const value = Number(time);
  if (!Number.isFinite(value)) return false;
  return Math.abs(value - Math.round(value)) < 1e-9;
}

export function deriveSequenceEvents(snapshots, bars = [], tempi = [], repeats = [], options = {}) {
  const events = [];
  const legatoMode = normalizeSequenceLegatoMode(options?.legatoMode);

  for (const [snapshotIndex, snapshot] of (snapshots ?? []).entries()) {
    const baseTime = snapshotBaseTime(snapshotIndex);
    const snapshotGroups = deriveSnapshotTriggerGroups(snapshot, {
      previousSnapshot: snapshots?.[snapshotIndex - 1] ?? null,
      legatoMode,
    });

    for (const group of snapshotGroups) {
      for (const event of group.events) {
        events.push({
          ...event,
          type: "note",
          eventId: [snapshot?.id ?? snapshotIndex, event.noteId, event.kind, event.time].join(":"),
          snapshotId: snapshot?.id ?? null,
          snapshotIndex,
          relativeTime: event.time,
          absoluteTime: normalizeTimeValue(baseTime + Number(event.time)),
          snapshotLength: Number.isFinite(Number(snapshot?.length)) ? Number(snapshot.length) : 1,
        });
      }
    }
  }

  const snapshotCount = snapshots?.length ?? 0;
  const normalizedBars = normalizeBarMarkers(bars);
  for (const [barOrder, bar] of normalizedBars.entries()) {
    const absoluteTime = normalizeTimeValue(Number(bar?.position));
    if (!Number.isFinite(absoluteTime)) continue;
    const snapshotIndex = snapshotIndexForAbsoluteTime(absoluteTime, snapshotCount);
    const relativeTime = normalizeTimeValue(absoluteTime - snapshotBaseTime(snapshotIndex));
    events.push({
      type: "bar",
      kind: "bar",
      barId: bar?.id ?? `bar:${absoluteTime}:${barOrder}`,
      barOrder,
      numerator: Number.isFinite(Number(bar?.numerator)) ? Number(bar.numerator) : 4,
      denominator: Number.isFinite(Number(bar?.denominator)) ? Number(bar.denominator) : 4,
      eventId: `bar:${bar?.id ?? barOrder}:${absoluteTime}`,
      snapshotId: snapshots?.[snapshotIndex]?.id ?? null,
      snapshotIndex,
      relativeTime,
      absoluteTime,
      cueIndex: null,
      cueLead: false,
      cueDisplayLead: false,
      cueOrder: null,
    });
  }

  const normalizedTempi = Array.isArray(tempi) ? tempi : [];
  for (const [tempoOrder, tempo] of normalizedTempi.entries()) {
    const absoluteTime = normalizeTimeValue(Number(tempo?.position));
    if (!Number.isFinite(absoluteTime)) continue;
    const snapshotIndex = snapshotIndexForAbsoluteTime(absoluteTime, snapshotCount);
    const relativeTime = normalizeTimeValue(absoluteTime - snapshotBaseTime(snapshotIndex));
    events.push({
      type: "tempo",
      kind: "tempo",
      tempoId: tempo?.id ?? `tempo:${absoluteTime}:${tempoOrder}`,
      tempoOrder,
      mode: normalizeTempoMode(tempo?.mode),
      bpm: Number(tempo?.bpm),
      beatNumerator: Number.isFinite(Number(tempo?.beatNumerator))
        ? Number(tempo.beatNumerator)
        : 1,
      beatDenominator: Number.isFinite(Number(tempo?.beatDenominator))
        ? Number(tempo.beatDenominator)
        : 4,
      beatLength: Number(tempo?.beatLength),
      eventId: `tempo:${tempo?.id ?? tempoOrder}:${absoluteTime}`,
      snapshotId: snapshots?.[snapshotIndex]?.id ?? null,
      snapshotIndex,
      relativeTime,
      absoluteTime,
      cueIndex: null,
      cueLead: false,
      cueDisplayLead: false,
      cueOrder: null,
    });
  }

  const normalizedRepeats = normalizeRepeatMarkers(repeats);
  for (const [repeatOrder, repeat] of normalizedRepeats.entries()) {
    const absoluteTime = normalizeTimeValue(Number(repeat?.position));
    if (!Number.isFinite(absoluteTime)) continue;
    const snapshotIndex = snapshotIndexForAbsoluteTime(absoluteTime, snapshotCount);
    const relativeTime = normalizeTimeValue(absoluteTime - snapshotBaseTime(snapshotIndex));
    const repeatType = repeat.kind === "end" ? "repeat-end" : "repeat-start";
    events.push({
      type: repeatType,
      kind: repeatType,
      repeatId: repeat?.id ?? `${repeatType}:${absoluteTime}:${repeatOrder}`,
      repeatOrder,
      eventId: `${repeatType}:${repeat?.id ?? repeatOrder}:${absoluteTime}`,
      snapshotId: snapshots?.[snapshotIndex]?.id ?? null,
      snapshotIndex,
      relativeTime,
      absoluteTime,
      cueIndex: null,
      cueLead: false,
      cueDisplayLead: false,
      cueOrder: null,
    });
  }

  const terminalBarlinePosition = deriveTerminalBarlinePosition(snapshots, normalizedBars);
  if (Number.isFinite(Number(terminalBarlinePosition))) {
    const absoluteTime = normalizeTimeValue(Number(terminalBarlinePosition));
    const snapshotIndex = snapshotIndexForAbsoluteTime(absoluteTime, snapshotCount);
    const relativeTime = normalizeTimeValue(absoluteTime - snapshotBaseTime(snapshotIndex));
    events.push({
      type: "barline",
      kind: "barline",
      barlineId: "barline:eof",
      implicit: true,
      eventId: `barline:eof:${absoluteTime}`,
      snapshotId: snapshots?.[snapshotIndex]?.id ?? null,
      snapshotIndex,
      relativeTime,
      absoluteTime,
      cueIndex: null,
      cueLead: false,
      cueDisplayLead: false,
      cueOrder: null,
    });
  }

  events.sort(
    (a, b) =>
      a.absoluteTime - b.absoluteTime ||
      sequenceRowPriority(a) - sequenceRowPriority(b) ||
      (b.midicents ?? -Infinity) - (a.midicents ?? -Infinity) ||
      (a.barOrder ?? 0) - (b.barOrder ?? 0) ||
      (a.tempoOrder ?? 0) - (b.tempoOrder ?? 0),
  );

  let cueIndex = 0;
  let previousTime = null;
  let cueOrder = 0;
  for (const event of events) {
    if (event.type !== "note") continue;
    if (previousTime !== event.absoluteTime) {
      cueIndex += 1;
      cueOrder = 0;
      previousTime = event.absoluteTime;
    }
    event.cueIndex = cueIndex;
    event.cueLead = cueOrder === 0;
    event.cueDisplayLead = false;
    event.cueOrder = cueOrder;
    cueOrder += 1;
  }

  let currentCueIndex = null;
  let currentDisplayLead = null;
  for (const event of events) {
    if (event.type !== "note") continue;
    if (event.cueIndex !== currentCueIndex) {
      if (currentDisplayLead) currentDisplayLead.cueDisplayLead = true;
      currentCueIndex = event.cueIndex;
      currentDisplayLead = event;
      continue;
    }

    const displayLeadShouldAdvance =
      (event.snapshotIndex ?? Infinity) < (currentDisplayLead?.snapshotIndex ?? Infinity) ||
      (event.snapshotIndex === currentDisplayLead?.snapshotIndex &&
        (event.relativeTime < currentDisplayLead.relativeTime ||
          (event.relativeTime === currentDisplayLead.relativeTime &&
            (noteEventPhase(event) < noteEventPhase(currentDisplayLead) ||
              (noteEventPhase(event) === noteEventPhase(currentDisplayLead) &&
                event.midicents > currentDisplayLead.midicents)))));

    if (displayLeadShouldAdvance) currentDisplayLead = event;
  }
  if (currentDisplayLead) currentDisplayLead.cueDisplayLead = true;

  return events;
}

export function deriveSequenceCueGroupsFromEvents(sequenceEvents = []) {
  const groups = [];

  for (const event of sequenceEvents) {
    if (event?.type !== "note") continue;
    const previous = groups.at(-1);
    if (!previous || previous.time !== event.absoluteTime) {
      groups.push({
        time: event.absoluteTime,
        events: [{ ...event, time: event.absoluteTime }],
        snapshotIndex: event.snapshotIndex,
      });
      continue;
    }
    previous.events.push({ ...event, time: event.absoluteTime });
    previous.snapshotIndex = Math.max(previous.snapshotIndex, event.snapshotIndex ?? -1);
  }

  return groups;
}

export function deriveSequenceCueGroups(
  snapshots,
  bars = [],
  tempi = [],
  repeats = [],
  options = {},
) {
  return deriveSequenceCueGroupsFromEvents(
    deriveSequenceEvents(snapshots, bars, tempi, repeats, options),
  );
}

export function deriveSequenceNotesByCueGroups(groups = []) {
  const cueGroups = Array.isArray(groups) ? groups : [];

  const activeByInstance = new Map();
  const notesByCueIndex = [];

  for (const group of cueGroups) {
    for (const note of activeByInstance.values()) {
      delete note.reattack;
    }

    for (const event of group.events) {
      const instanceKey = `${event.snapshotId ?? ""}:${event.noteKey}`;
      if (event.kind === "attack") {
        activeByInstance.set(instanceKey, {
          instanceKey,
          noteKey: event.noteKey,
          noteId: event.noteId ?? null,
          snapshotId: event.snapshotId ?? null,
          midicents: event.midicents,
          frequency: event.frequency,
          attackVelocity: event.attackVelocity,
          releaseVelocity: event.releaseVelocity,
          ...snapshotExpressionFields(event),
          sequenceSlot: event.sequenceSlot,
          forceReattack: event.forceReattack,
          perNoteLegatoCandidate: event.perNoteLegatoCandidate,
          commonToneLegatoCandidate: event.commonToneLegatoCandidate,
          legatoContinuation: event.legatoContinuation,
          reattack: !event.legatoContinuation,
        });
      } else {
        activeByInstance.delete(instanceKey);
      }
    }

    notesByCueIndex.push(
      [...activeByInstance.values()]
        .sort((a, b) => Number(b.midicents) - Number(a.midicents))
        .map((note) => ({ ...note })),
    );
  }

  return notesByCueIndex;
}

// Stepping back undoes the later cue. Its releases become attacks, and its
// incoming notes carry the legato decision for the boundary being crossed.
export function reverseCueNotes(notes, laterCue, mode) {
  const releases = new Map();
  const continuations = [];
  for (const event of laterCue.events) {
    if (event.kind === "release") releases.set(`${event.snapshotId ?? ""}:${event.noteKey}`, event);
    else if (event.legatoContinuation) continuations.push(event);
  }
  return notes.map(note => {
    const release = releases.get(note.instanceKey);
    const match = release ? continuations.findIndex(attack =>
      attack.snapshotIndex === release.snapshotIndex + 1 &&
      sequencePitchesMatch(attack, release) &&
      (mode === "all-common-tones" || attack.sequenceSlot === release.sequenceSlot)
    ) : -1;
    if (match >= 0) continuations.splice(match, 1);
    return { ...note, reattack: !!release && match < 0 };
  });
}
