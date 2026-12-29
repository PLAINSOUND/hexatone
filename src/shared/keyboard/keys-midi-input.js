// This module owns live MIDI note input handling for Keys.
// It translates incoming note/channel events into canvas coords, applies the
// current controller/sequential mapping rules, and drives note-on/note-off
// lifecycle updates. It does not derive tuning or modulation history state.

import {
  applyIncomingSnapMoves,
  showChordInFrame,
  followIncomingRelease,
  recordIncomingSnapEntry,
  snapIncomingNote,
} from "./incoming-snap-drift.js";
import { cancelChordWindow, holdForChordWindow, releaseFromChordWindow } from "./incoming-chord-window.js";
import { forgetSnapContext } from "./incoming-snap-search.js";
import { usesRecentPressure } from "../input/pressure-handoff.js";
import { releaseMidiPedals } from "./sustain-runtime.js";
import { notes } from "../input/played-notes.js";
import { usesPerChannelPitchBend } from "../input/expression-routing.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import { incomingNoteHz, incomingTuningCents, nextIncomingCoords } from "./incoming-tuning-runtime.js";
import { debugLog } from "../../debug/logging.js";
import {
  applyContinuumPitchShape,
  computeContinuumPitchBendCents,
  resolveHakenXGlideMode,
} from "../input/keys-expression-runtime.js";
import { resolveNonScaleNoteOffCoords, resolveNonScaleNoteOn } from "./input-address-runtime.js";
import { continuumRasterFilterSetFromRuntime } from "../controllers/continuum-raster-filters.js";

function usesPerChannelExpression(runtime) {
  return !!(runtime?.mpeInput || runtime?.perChannelExpression);
}

function continuumRasterVelocity(originalVelocity, pressureValue, controlValue) {
  const attack = Math.max(1, Math.min(127, Number(originalVelocity) || 1));
  const pressure = Math.max(1, Math.min(127, Number(pressureValue) || 127));
  const amount = Math.max(0, Math.min(127, Number(controlValue) || 0)) / 127;
  return Math.max(1, Math.min(127, Math.round(attack * (1 - amount) + pressure * amount)));
}

function continuumRasterStabilityMargin(controlValue) {
  const amount = Math.max(0, Math.min(100, Number(controlValue) || 0)) / 100;
  return 0.45 * amount;
}

function continuumRasterTargetSteps(currentSteps, targetFloat, stabilityControl) {
  const current = Number.isFinite(currentSteps) ? currentSteps : Math.round(targetFloat);
  const margin = continuumRasterStabilityMargin(stabilityControl);
  if (targetFloat >= current + 0.5 + margin) {
    return Math.floor(targetFloat + 0.5 - margin);
  }
  if (targetFloat <= current - 0.5 - margin) {
    return Math.ceil(targetFloat - 0.5 + margin);
  }
  return current;
}

function mod(value, modulus) {
  if (!modulus) return value;
  return ((value % modulus) + modulus) % modulus;
}

function continuumRasterStepAllowed(step, filterSet, equivSteps) {
  if (!filterSet) return true;
  if (filterSet.size === 0) return false;
  return filterSet.has(mod(step, equivSteps));
}

function continuumFilteredRasterTargetStep(currentSteps, proposedSteps, filterSet, equivSteps) {
  if (!filterSet) return proposedSteps;
  const direction = Math.sign(proposedSteps - currentSteps);
  if (direction === 0) return currentSteps;
  let candidate = currentSteps;
  for (
    let step = currentSteps + direction;
    direction > 0 ? step <= proposedSteps : step >= proposedSteps;
    step += direction
  ) {
    if (continuumRasterStepAllowed(step, filterSet, equivSteps)) candidate = step;
  }
  return candidate;
}

function continuumFirstAllowedRasterTargetAfterEntry(
  entryTargetFloat,
  targetFloat,
  filterSet,
  equivSteps,
) {
  if (!Number.isFinite(entryTargetFloat) || !Number.isFinite(targetFloat)) return null;
  const direction = Math.sign(targetFloat - entryTargetFloat);
  if (direction === 0) return null;
  const start = direction > 0 ? Math.floor(entryTargetFloat) + 1 : Math.ceil(entryTargetFloat) - 1;
  const end = direction > 0 ? Math.floor(targetFloat) : Math.ceil(targetFloat);
  for (let step = start; direction > 0 ? step <= end : step >= end; step += direction) {
    if (continuumRasterStepAllowed(step, filterSet, equivSteps)) return step;
  }
  return null;
}

function continuumRasterEntryTargetReached(entryTargetFloat, targetFloat, pendingTarget) {
  if (
    !Number.isFinite(entryTargetFloat) ||
    !Number.isFinite(targetFloat) ||
    !Number.isFinite(pendingTarget)
  ) {
    return false;
  }
  return pendingTarget > entryTargetFloat
    ? targetFloat >= pendingTarget
    : targetFloat <= pendingTarget;
}

function nearestContinuumFilteredScaleStep(keys, step, filterSet, equivSteps) {
  if (!filterSet || !Number.isFinite(step)) return step;
  const scaleLength = Math.max(1, keys.tuning.scale?.length ?? equivSteps ?? 1);
  const searchRadius = Math.max(scaleLength, equivSteps, 1);
  const stepCents =
    Math.floor(step / scaleLength) * (keys.tuning.equivInterval ?? 1200) +
    (keys.tuning.scale[mod(step, scaleLength)] ?? 0);
  let bestStep = null;
  let bestDistance = Infinity;
  let bestAbsDelta = Infinity;
  for (let delta = -searchRadius; delta <= searchRadius; delta += 1) {
    const candidate = step + delta;
    if (!continuumRasterStepAllowed(candidate, filterSet, equivSteps)) continue;
    const candidateCents =
      Math.floor(candidate / scaleLength) * (keys.tuning.equivInterval ?? 1200) +
      (keys.tuning.scale[mod(candidate, scaleLength)] ?? 0);
    const distance = Math.abs(candidateCents - stepCents);
    const absDelta = Math.abs(delta);
    if (distance < bestDistance || (distance === bestDistance && absDelta < bestAbsDelta)) {
      bestStep = candidate;
      bestDistance = distance;
      bestAbsDelta = absDelta;
    }
  }
  return Number.isFinite(bestStep) ? bestStep : step;
}

function continuumAttackRasterFilter(keys) {
  if (keys.controller?.id !== "hakenaudio" || !keys.inputRuntime.mpeInput) return null;
  const glideMode = resolveHakenXGlideMode(keys.inputRuntime);
  if (glideMode !== "raster_to_notes" && !keys.inputRuntime.hakenApplyRasterInPitchBending) {
    return null;
  }
  return continuumRasterFilterSetFromRuntime(keys.inputRuntime,
    Number(keys.tuning?.equivSteps ?? keys.settings?.equivSteps) || undefined);
}

function clearContinuumRasterExitHandoff(hex) {
  if (!hex) return;
  hex._continuumRasterPendingExitHandoff = false;
  hex._continuumRasterExitTargetSteps = null;
}

function finalizeContinuumRasterExitHandoff(keys, hex, entry, channel, bend14, steps) {
  if (!hex) return;
  const bend21 = keys._hakenMpeBend21ByChannel.get(channel) ?? null;
  const [, , currentSteps] = hex.coords ? keys.hexCoordsToCents(hex.coords) : [null, null, steps];
  clearContinuumRasterExitHandoff(hex);
  hex._continuumPitchAnchor14 = bend14;
  hex._continuumPitchAnchor21 = bend21;
  hex._continuumPitchAnchorSteps = Number.isFinite(steps) ? steps : currentSteps;
  hex._continuumPitchAnchorCents = hex.cents;
  if (keys.inputRuntime.target === "scale") {
    hex._scaleModeBendAnchor14 = bend14;
    hex._scaleModeBendAnchor21 = bend21;
  }
  if (entry) entry.baseCents = hex._baseCents ?? hex.cents;
}

function continuumRasterTargetFloat(keys, hex, channel, bend14, scaleMode) {
  const effectiveMode = resolveHakenXGlideMode(keys.inputRuntime);
  const rasterFollowingActive =
    effectiveMode === "raster_to_notes" || !!hex?._continuumRasterPendingExitHandoff;
  const useScaleFollowing = rasterFollowingActive && keys.inputRuntime.layoutMode !== "sequential";
  const bendRangeSemitones = keys.settings.midiin_scale_bend_range ?? 48;
  const semitoneFloatOffset = ((bend14 - 8192) * bendRangeSemitones) / 8192;

  if (scaleMode) {
    const midiNote = (hex._notePlayed ?? 0) % 128;
    const baseHz = 440 * Math.pow(2, (midiNote - 69) / 12);
    const bentHz = baseHz * Math.pow(2, (semitoneFloatOffset * 100) / 1200);
    const bentCents = keys._resolveScaleInputPitchCents(channel, midiNote, bentHz);
    const result = findNearestDegree(
      bentCents,
      keys.tuning.scale,
      keys.tuning.equivInterval,
    );
    return result?.steps ?? null;
  }
  if (useScaleFollowing) {
    if (hex._rasterOnsetSteps == null) return null;
    const scaleStepOffset = continuumScaleTrackingStepOffset(keys, bend14, 8192, false);
    return hex._rasterOnsetSteps + scaleStepOffset;
  }
  if (hex._rasterOnsetSteps == null) return null;
  return hex._rasterOnsetSteps + semitoneFloatOffset;
}

export function primeHakenRasterModeEntry(entry, channel) {
  const hex = entry?.hex;
  if (!hex || hex.release) return;
  const bend14 = this._mpeInputBendByChannel.get(channel);
  const bend21 = this._hakenMpeBend21ByChannel.get(channel) ?? null;
  const currentCenterCents = hex.coords ? this._liveCentsForHex(hex)?.[0] : null;
  const currentBentCents =
    bend14 != null
      ? computeContinuumPitchBendCents(this, entry, channel, bend14, bend21)
      : (hex._lastPitchBendCents ?? hex.cents ?? currentCenterCents);
  const entrySide =
    Number.isFinite(currentBentCents) && Number.isFinite(currentCenterCents)
      ? Math.sign(currentBentCents - currentCenterCents)
      : 0;
  hex._continuumRasterPendingHandoff = true;
  hex._continuumRasterPendingTargetSteps = null;
  hex._continuumRasterEntryTargetFloat =
    bend14 != null
      ? continuumRasterTargetFloat(this, hex, channel, bend14, this.inputRuntime.target === "scale")
      : null;
  hex._continuumRasterEntrySide = entrySide;
  hex._continuumRasterClampedAtCenter = entrySide === 0;
}

function pendingRasterReleases(keys) {
  if (!keys._pendingRasterAutoReleases) keys._pendingRasterAutoReleases = new Map();
  return keys._pendingRasterAutoReleases;
}

function registerPendingRasterRelease(keys, channel, notePlayed, entry) {
  const pending = pendingRasterReleases(keys);
  const channelEntries = pending.get(channel) ?? [];
  channelEntries.push({ notePlayed, ...entry });
  pending.set(channel, channelEntries);
}

function flushPendingRasterReleases(keys, channel, notePlayed = null) {
  const pending = keys._pendingRasterAutoReleases;
  if (!pending?.has(channel)) return;
  const channelEntries = pending.get(channel) ?? [];
  const keep = [];
  for (const entry of channelEntries) {
    if (notePlayed != null && entry.notePlayed !== notePlayed) {
      keep.push(entry);
      continue;
    }
    clearTimeout(entry.timeoutId);
    if (!entry.fired) {
      entry.fired = true;
      entry.flush();
    }
  }
  if (keep.length > 0) pending.set(channel, keep);
  else pending.delete(channel);
}

function flushAllPendingRasterReleases(keys) {
  const pending = keys._pendingRasterAutoReleases;
  if (!pending) return;
  for (const [channel] of pending) {
    flushPendingRasterReleases(keys, channel);
  }
}

function releaseContinuumRasterHex(keys, channel, hex, releaseVelocity, notePlayed) {
  const minDurationMs = Math.max(
    0,
    Math.min(200, Number(keys.inputRuntime.hakenNoteOffDelay ?? 0) || 0),
  );
  const startedAt = Number(hex?._rasterStartedAt);
  const elapsedMs = Number.isFinite(startedAt)
    ? Math.max(0, Date.now() - startedAt)
    : minDurationMs;
  const remainingMs = Math.max(0, minDurationMs - elapsedMs);
  debugLog("osc", "releaseContinuumRasterHex", {
    channel,
    coords: hex?.coords,
    releaseVelocity,
    notePlayed,
    minDurationMs,
    elapsedMs,
    remainingMs,
    synthFamily: keys.synth?.family,
  });
  if (remainingMs <= 0) {
    keys.noteOff(hex, releaseVelocity);
    return;
  }

  const originalNoteOff = hex.noteOff;
  let timeoutEntry = null;
  const flush = () => {
    if (!originalNoteOff) return;
    originalNoteOff.call(hex, releaseVelocity);
    if (hex?.coords) keys.hexOff(hex.coords);
  };
  hex.noteOff = () => {
    timeoutEntry = {
      timeoutId: setTimeout(() => {
        timeoutEntry.fired = true;
        flush();
        const pending = keys._pendingRasterAutoReleases;
        const channelEntries = pending?.get(channel) ?? [];
        const keep = channelEntries.filter((entry) => entry !== timeoutEntry);
        if (keep.length > 0) pending.set(channel, keep);
        else pending?.delete(channel);
      }, remainingMs),
      flush,
      fired: false,
    };
    registerPendingRasterRelease(keys, channel, notePlayed, timeoutEntry);
  };
  keys.noteOff(hex, releaseVelocity);
  hex.noteOff = originalNoteOff;
}

// MIDI In's MPE manager channel, or null when it is Off.
export function mpeInputManagerChannel(settings) {
  const value = settings?.midiin_mpe_input_manager_ch ?? "1";
  if (value === "off") return null;
  return parseInt(value, 10) === 16 ? 16 : 1;
}

export function acceptsMpeInputChannel(channel, { includeManager = false } = {}) {
  if (!this.inputRuntime.mpeInput) return true;
  // A controller with fixed voice channels (Exquis: 2–15) uses its own range,
  // never a zone stored for another controller.
  const fixed = this.controller?.mpeVoiceChannels;
  const lo = fixed?.lo ?? this.settings.midiin_mpe_lo_ch ?? 2;
  const hi = fixed?.hi ?? this.settings.midiin_mpe_hi_ch ?? 15;
  if (channel >= lo && channel <= hi) return true;
  if (!includeManager) return false;
  return channel === mpeInputManagerChannel(this.settings);
}

function ensureActiveMidiChannelEntry(channel) {
  let entry = this.state.activeMidiByChannel.get(channel);
  if (!entry) {
    entry = {
      hex: null,
      baseCents: null,
      hexes: new Set(),
    };
    this.state.activeMidiByChannel.set(channel, entry);
  } else if (!entry.hexes) {
    entry.hexes = new Set(entry.hex ? [entry.hex] : []);
  }
  return entry;
}

export function forgetMidiInputIdentity(notePlayed) {
  this.state.activeMidi.delete(notePlayed);
  notes.played = notes.played.filter((activeNote) => activeNote !== notePlayed);
  this._suppressedMidiNotes?.add(notePlayed);
}

export function clearMidiInputChannelExpression(channel) {
  this._mpeInputBendByChannel.delete(channel);
  this._mpeInputBendSmoothingByChannel.delete(channel);
  this._mpeInputAftertouchByChannel.delete(channel);
  this._mpeInputCC74ByChannel.delete(channel);
  this._hakenMpeBend21ByChannel.delete(channel);
  this._hakenMpePressure14ByChannel.delete(channel);
  this._hakenMpeCC7414ByChannel.delete(channel);
  this._hakenMpePlusLsbByChannel.delete(channel);
  this._scaleModePreBend21.delete(channel);
}

function isHakenPitchBendingCollisionAvoidanceActive(keys) {
  return (
    keys.controller?.id === "hakenaudio" &&
    keys.inputRuntime?.mpeInput &&
    resolveHakenXGlideMode(keys.inputRuntime) === "pitch_bending"
  );
}

function activeHexAtCoords(keys, coords) {
  for (const hex of keys._allActiveHexes()) {
    if (!hex || hex.release || !hex.coords) continue;
    if (hex.coords.equals(coords)) return hex;
  }
  return null;
}

function chooseAlternateCoordsForStep(keys, steps, inputAddress, preferredCoords) {
  const fullyVisible = keys.coordResolver.stepsToFullyVisibleCoords(steps);
  const candidates =
    fullyVisible.length > 0 ? fullyVisible : keys.coordResolver.stepsToVisibleCoords(steps);
  if (candidates.length <= 1) return preferredCoords;

  const available = candidates.filter((coords) => !keys._isCoordActive(coords));
  if (available.length === 0) return preferredCoords;
  if (!keys._isCoordActive(preferredCoords)) return preferredCoords;

  const targetScreen = keys.coordResolver._displayScreen(preferredCoords);
  let best = available[0];
  let bestDist = Infinity;
  for (const coords of available) {
    const screen = keys.coordResolver._displayScreen(coords);
    const dx = screen.x - targetScreen.x;
    const dy = screen.y - targetScreen.y;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = coords;
    }
  }
  return best;
}

function maybeResolveDistinctHakenCoords(keys, coords, steps, inputAddress) {
  if (!isHakenPitchBendingCollisionAvoidanceActive(keys)) return coords;
  if (steps == null || !coords || !inputAddress) return coords;
  const occupyingHex = activeHexAtCoords(keys, coords);
  if (!occupyingHex) return coords;
  if (occupyingHex._inputChannel === inputAddress.channel) return coords;
  return chooseAlternateCoordsForStep(keys, steps, inputAddress, coords);
}

function maybeResolveDistinctScaleInputCoords(keys, coords, steps, inputAddress) {
  // Scale matching can collapse distinct MIDI addresses (including the same
  // key number on different channels) onto one scale degree. Keep each live
  // voice on its own equivalent canvas hex even when the controller is not
  // classified as MPE/per-channel-expression capable.
  if (keys.inputRuntime?.target !== "scale") return coords;
  if (steps == null || !coords || !inputAddress || !activeHexAtCoords(keys, coords)) return coords;
  return chooseAlternateCoordsForStep(keys, steps, inputAddress, coords);
}

/**
 * Onset steps and coords for a scale-mapped note. Rastered Notes always
 * filters its onset; Rastered Attack + Pitch Bend only with its attack-filter
 * preference. Only Rastered Notes consults the filter for later retriggers.
 */
export function placeScaleSteps(keys, steps, inputAddress) {
  if (!keys.coordResolver.stepsTable) keys.coordResolver.buildStepsTable();
  const rasterFilter = continuumAttackRasterFilter(keys);
  const equivSteps = Math.max(
    1,
    Number(keys.tuning.equivSteps ?? keys.settings.equivSteps ?? 1) || 1,
  );
  const onsetSteps = nearestContinuumFilteredScaleStep(keys, steps, rasterFilter, equivSteps);
  const coords = keys.coordResolver.coordForSteps(onsetSteps, inputAddress);
  return {
    steps: onsetSteps,
    coords: maybeResolveDistinctScaleInputCoords(keys, coords, onsetSteps, inputAddress),
  };
}

function findLatestActiveHexForChannel(channel) {
  const activeHexes = new Set(this.state.activeMidi.values());
  for (const hex of this.recencyStack.all) {
    if (hex?._inputChannel === channel && !hex.release && activeHexes.has(hex)) {
      return hex;
    }
  }
  return null;
}

export function applyChannelOffset(baseCoords, channel) {
  const stepsPerChannel = this.inputRuntime.stepsPerChannel ?? this.tuning.equivSteps;
  if (!stepsPerChannel) return baseCoords;
  const channelOffset = this.channelToStepsOffset(channel);
  if (channelOffset === 0) return baseCoords;
  const [, , baseSteps] = this.hexCoordsToCents(baseCoords);
  return this.bestVisibleCoord(baseSteps + channelOffset) ?? baseCoords;
}

export function normalizeInputAddress(channel, note) {
  return this.controller?.normalizeInput?.(channel, note, this.settings) ?? { channel, note };
}

export function resolveScaleInputPitchCents(channel, note, fallbackPitchHz) {
  const controllerPitchCents = this.controller?.resolveScaleInputPitchCents?.(
    channel,
    note,
    this.settings,
  );
  const absolutePitchCents =
    controllerPitchCents != null
      ? controllerPitchCents
      : (() => {
          const degree0toRefCents = this.tuning.degree0toRef_asArray[0];
          const degree0Hz = this.settings.fundamental / Math.pow(2, degree0toRefCents / 1200);
          return 1200 * Math.log2(fallbackPitchHz / degree0Hz);
        })();

  // Moveable Do keeps the layout and shifts its pitch, so plain scale input
  // follows the modulation. Snapped incoming notes keep the pitch they
  // arrive with, in either style: the key is the one sounding it now.
  if (this.settings.modulation_style !== "fixed_do" && !this.inputRuntime?.incomingSnap) return absolutePitchCents;

  const transpositionCents = Number(this._activeFrame?.()?.transpositionCents ?? 0);
  if (!Number.isFinite(transpositionCents) || transpositionCents === 0) {
    return absolutePitchCents;
  }

  return absolutePitchCents - transpositionCents;
}

function pitchHzForScaleInput(event) {
  if (this.inputRuntime.mpeInput) {
    const preBend21 = this._scaleModePreBend21.get(event.message.channel);
    const preBend = this._scaleModePreBend.get(event.message.channel) ?? 8192;
    const norm = Number.isFinite(preBend21)
      ? (preBend21 - 1048576) / 1048576
      : (preBend - 8192) / 8192;
    const bendRangeCents = (this.inputRuntime.scaleBendRange ?? 48) * 100;
    const baseHz = 440 * Math.pow(2, (event.note.number - 69) / 12);
    return baseHz * Math.pow(2, (norm * bendRangeCents) / 1200);
  }
  return (
    this._mtsInputTable.get(event.note.number) ?? 440 * Math.pow(2, (event.note.number - 69) / 12)
  );
}

/** The channel bend pitchHzForScaleInput reads an MPE note's pitch with. */
function scaleInputBend(keys, channel) {
  return { bend14: keys._scaleModePreBend.get(channel) ?? 8192, bend21: keys._scaleModePreBend21.get(channel) ?? null };
}

function continuumScaleTrackingStepOffset(keys, bend14, anchor14 = 8192) {
  let norm = (bend14 - anchor14) / 8192;
  const degreeSpan = Math.max(0, Number(keys.inputRuntime.scaleBendRange ?? 48) || 0);
  return applyContinuumPitchShape(norm * degreeSpan, keys.inputRuntime);
}

function recentPerChannelExpressionValue(map, channel, maxAgeMs = 50) {
  const entry = map?.get(channel);
  if (!entry) return null;
  const ageMs = Date.now() - (entry.time ?? 0);
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeMs) return null;
  return entry.value;
}

export function midinoteOn(event) {
  if (!this._acceptsMpeInputChannel(event.message.channel)) return;
  const bend = this.bend || 0;
  const notePlayed = event.note.number + 128 * (event.message.channel - 1);
  const velocityPlayed = event.note.rawAttack;
  this._suppressedMidiNotes?.delete(notePlayed);
  // Snap: Latch toggles by note number, since a note's key depends on the
  // chord. A latched note pressed again toggles off at once, not through the
  // Chord Window, wherever it sounds; a new note never releases another.
  const latchedSnap = this.inputRuntime.incomingSnap && this.state.latch
    ? this.state.activeMidi.get(notePlayed) ?? (this.state.sustainedNotes ?? []).map(([hex]) => hex)
      .find(hex => hex && !hex.release && hex._incomingSnap && hex._notePlayed === notePlayed) ?? null
    : null;
  if (latchedSnap?.coords && this._midiLatchToggle(latchedSnap.coords, velocityPlayed)) {
    this._suppressedMidiNotes?.add(notePlayed);
    return;
  }
  const latchToggle = this.state.latch && this.state.activeMidi.has(notePlayed);
  if (this.inputRuntime.incomingSnap && !latchToggle && holdForChordWindow(this, event, notePlayed, (held) => {
    const hz = pitchHzForScaleInput.call(this, held);
    return { hz, cents: this._resolveScaleInputPitchCents(held.message.channel, held.note.number, hz),
      bend: this.inputRuntime.mpeInput ? scaleInputBend(this, held.message.channel) : null };
  })) return;

  const existingHex = this.state.activeMidi.get(notePlayed);
  if (existingHex && this.state.latch && this._midiLatchToggle(existingHex.coords, velocityPlayed)) {
    // A repeated trigger is still a latch toggle, even when it reuses the same
    // physical MIDI identity before the controller has sent its note-off.
    this._suppressedMidiNotes?.add(notePlayed);
    return;
  }
  if (existingHex) {
    this.state.activeMidi.delete(notePlayed);
    if (
      usesPerChannelExpression(this.inputRuntime) &&
      this.state.activeMidiByChannel.get(event.message.channel)?.hex === existingHex
    ) {
      this.state.activeMidiByChannel.delete(event.message.channel);
    }
    this.recencyStack.remove(existingHex);
    existingHex.noteOff(0);
    this._trackRecentlyReleasedHex(existingHex);
    this._updateWheelTarget(false);
  }

  let coords;
  let liveInputAddress = null;
  let rasterOnsetStepsOverride = null;
  let incomingCents = null;
  let incomingHz = null;
  let incomingSnapCents = null;
  let incomingSnapMoves = null;
  let incomingSnapFrame = null;
  let incomingChordFrame = null;
  let incomingSnapSettle = null;
  // From the Chord Window: the bend the note arrived with.
  let incomingSnapBend = null;
  // The frequency an incoming note arrives with: switching Snap retunes it from here.
  let incomingPlayedHz = null;

  if (this.inputRuntime.incomingTuning) {
    // MIDI with Incoming Tuning: like a Sequencer voice, the note sounds at
    // the pitch it arrives with, on a placeholder key off the canvas, so no
    // key lights up.
    incomingPlayedHz = pitchHzForScaleInput.call(this, event);
    incomingCents = incomingTuningCents(this, incomingPlayedHz);
    if (incomingCents == null) return;
    incomingHz = incomingNoteHz(this, event.note.number);
    coords = nextIncomingCoords(this);
    if (usesPerChannelExpression(this.inputRuntime)) {
      liveInputAddress = { channel: event.message.channel, note: event.note.number };
    }
  } else if (this.inputRuntime.target === "scale") {
    const playedHz = pitchHzForScaleInput.call(this, event);
    const pitchCents = this._resolveScaleInputPitchCents(
      event.message.channel,
      event.note.number,
      playedHz,
    );
    // Snapped incoming notes may drift as a chord (Chord Drift).
    const snap = this.inputRuntime.incomingSnap
      ? snapIncomingNote(this, notePlayed, pitchCents)
      : null;
    const result = snap ?? findNearestDegree(
      pitchCents,
      this.tuning.scale,
      this.tuning.equivInterval,
    );
    if (result === null) return;
    if (snap) {
      // A note from the Chord Window keeps the pitch it arrived with.
      incomingPlayedHz = Number.isFinite(snap.hz) ? snap.hz : playedHz;
      incomingSnapCents = Number.isFinite(snap.pitch) ? snap.pitch : pitchCents;
      // Held notes move only once the new note is sure to sound (below).
      incomingSnapMoves = snap.moves;
      incomingSnapFrame = snap.frame ?? null;
      // The chord's frame: a substituted note sounds in its own (snap.frame).
      incomingChordFrame = snap.chordFrame ?? incomingSnapFrame;
      incomingSnapSettle = snap.settle ?? null;
      incomingSnapBend = snap.bend ?? null;
    }
    const inputAddress = {
      channel: event.message.channel,
      note: event.note.number,
    };
    const placed = placeScaleSteps(this, result.steps, inputAddress);
    rasterOnsetStepsOverride = placed.steps;
    coords = placed.coords;
    if (usesPerChannelExpression(this.inputRuntime)) {
      liveInputAddress = inputAddress;
    }
  } else {
    const resolved = resolveNonScaleNoteOn(this, event);
    if (!resolved) return;
    ({ coords, liveInputAddress } = resolved);
    if (this.controller?.id === "hakenaudio" && this.inputRuntime.mpeInput && coords) {
      const rasterFilter = continuumAttackRasterFilter(this);
      if (rasterFilter) {
        const [, , mappedSteps] = this.hexCoordsToCents(coords);
        const equivSteps = Math.max(
          1,
          Number(this.tuning.equivSteps ?? this.settings.equivSteps ?? 1) || 1,
        );
        const onsetSteps = nearestContinuumFilteredScaleStep(
          this,
          mappedSteps,
          rasterFilter,
          equivSteps,
        );
        rasterOnsetStepsOverride = onsetSteps;
        coords = this.coordResolver.coordForSteps(onsetSteps, liveInputAddress);
      }
    }
    if (
      isHakenPitchBendingCollisionAvoidanceActive(this) &&
      liveInputAddress &&
      !this.controllerMap
    ) {
      const steps =
        rasterOnsetStepsOverride ??
        this.coordResolver.noteToSteps(liveInputAddress.note, liveInputAddress.channel);
      coords = maybeResolveDistinctHakenCoords(this, coords, steps, liveInputAddress);
    }
    if (
      this.inputRuntime.layoutMode === "sequential" &&
      !this.settings.output_mts &&
      this.midiout_data &&
      this.settings.midi_channel >= 0
    ) {
      this.midiout_data.sendNoteOn(event.note.number, {
        channels: this.settings.midi_channel + 1,
        rawAttack: velocityPlayed,
      });
    }
  }

  if (coords === null) return;
  if (!this.inputRuntime.incomingSnap && this._midiLatchToggle(coords, velocityPlayed)) {
    this._suppressedMidiNotes?.add(notePlayed);
    return;
  }
  const rasterAttack = this.controller?.id === "hakenaudio" && this.inputRuntime.mpeInput &&
    !this.inputRuntime.incomingTuning &&
    resolveHakenXGlideMode(this.inputRuntime) === "raster_to_notes";
  const hexOptions = rasterAttack ? { liveInputAddress, rasterAttack } : { liveInputAddress };
  if (Number.isFinite(incomingCents)) hexOptions.incomingCents = incomingCents;
  // Snapped incoming notes light their key but still do not play the canvas.
  if (this.inputRuntime.incomingSnap) hexOptions.incomingSnap = true;
  // A modulated chord: the key sounds its frame's transposition higher.
  if (incomingSnapFrame?.cents) hexOptions.snapFrameCents = incomingSnapFrame.cents;
  if (incomingSnapBend) hexOptions.bendAnchor = incomingSnapBend;
  const hex = this.hexOn(coords, notePlayed, velocityPlayed, bend, hexOptions);
  if (!hex) {
    if (this._lastHexOnSuppressed) this._suppressedMidiNotes?.add(notePlayed);
    return;
  }
  if (usesPerChannelExpression(this.inputRuntime)) hex._inputChannel = event.message.channel;
  hex._notePlayed = notePlayed;
  // The modulation it started in: Snap's chord search only relates notes of one.
  hex._modulationCents = Number(this._activeFrame?.()?.transpositionCents ?? 0);
  if (Number.isFinite(incomingCents)) hex._incomingNoteHz = incomingHz;
  if (Number.isFinite(incomingPlayedHz)) {
    hex._incomingPlayedHz = incomingPlayedHz;
    // The bend that pitch includes: switching Snap on measures later bends from it.
    hex._incomingPlayedBend = incomingSnapBend ?? (this.inputRuntime.mpeInput ? scaleInputBend(this, event.message.channel) : null);
  }
  if (Number.isFinite(incomingSnapCents)) {
    hex._incomingSnapCents = incomingSnapCents;
    hex._incomingSnapSteps = rasterOnsetStepsOverride;
    // Its frame, and its entry pitch: Stability measures from it.
    recordIncomingSnapEntry(this, hex, incomingSnapFrame);
  }
  // Store the original attack velocity so raster retriggers can scale by Z pressure.
  hex._velocityPlayed = velocityPlayed;
  // Real note-ons always start from their raw attack. Raster-generated
  // velocity shaping only begins once this touch has received fresh Z data.
  hex._pressureSeenSinceOnset = false;
  if (this.inputRuntime.mpeInput) {
    const recentAftertouch = recentPerChannelExpressionValue(
      this._mpeInputAftertouchByChannel,
      event.message.channel,
    );
    const recentAftertouchEntry = this._mpeInputAftertouchByChannel.get(event.message.channel);
    if (recentAftertouch != null) {
      if (recentAftertouchEntry?.value14 != null) {
        this._applyPolyAftertouch(hex, recentAftertouch, recentAftertouchEntry.value14);
      } else {
        this._applyPolyAftertouch(hex, recentAftertouch);
      }
    }
    const recentCC74 = recentPerChannelExpressionValue(
      this._mpeInputCC74ByChannel,
      event.message.channel,
    );
    const recentCC74Entry = this._mpeInputCC74ByChannel.get(event.message.channel);
    if (recentCC74 != null) {
      if (recentCC74Entry?.value14 != null) {
        this._applyTimbreCC74(hex, recentCC74, recentCC74Entry.value14);
      } else {
        this._applyTimbreCC74(hex, recentCC74);
      }
    }
  } else if (usesRecentPressure(this.inputRuntime) && this._recentPressureValue != null) {
    // Channel Pressure → Most Recent Note: the new note takes over the
    // pressure being held, rather than starting from none.
    this._applyPolyAftertouch(hex, this._recentPressureValue);
  }
  // Raster mode initialisation: store the onset step so hakenRasterBend can
  // compute offsets from it, and seed _rasterSteps (the last-triggered position)
  // to semitone offset 0 so the first bend event doesn't cause a spurious retrigger.
  if (this.controller?.id === "hakenaudio" && this.inputRuntime.mpeInput &&
      !this.inputRuntime.incomingTuning) {
    hex._rasterStartedAt = Date.now();
    // Physical touches only: generated raster notes never restart suppression.
    hex._rasterAttackSuppressionUntil =
      hex._rasterStartedAt +
      Math.max(
        0,
        Math.min(200, Number(this.inputRuntime.hakenRasterAttackSuppressionMs ?? 80) || 0),
      );
    hex._rasterLastTriggerAt = hex._rasterStartedAt;
    if (this.inputRuntime.target === "scale" && coords !== null) {
      // Scale mode: onset is the distance (full step offset from origin) of the
      // snapped hex — the same space findNearestDegree.steps uses.
      const [, , distance] = this.hexCoordsToCents(coords);
      hex._rasterOnsetSteps = rasterOnsetStepsOverride ?? distance ?? 0;
    } else {
      // Hex-layout mode: onset step via noteToSteps which includes channel offset.
      // Subsequent bends add a semitoneOffset to this value directly, avoiding
      // any double-application of the channel offset.
      hex._rasterOnsetSteps =
        rasterOnsetStepsOverride ??
        this.coordResolver.noteToSteps(notePlayed % 128, event.message.channel);
    }
    // _rasterSteps tracks the last triggered step (semitoneOffset = 0 at onset).
    hex._rasterSteps = hex._rasterOnsetSteps;
  }
  this.state.activeMidi.set(notePlayed, hex);
  if (usesPerChannelExpression(this.inputRuntime)) {
    const entry = ensureActiveMidiChannelEntry.call(this, event.message.channel);
    entry.hex = hex;
    entry.baseCents = hex._baseCents ?? hex.cents;
    entry.hexes.add(hex);
    const bend14 = this._mpeInputBendByChannel.get(event.message.channel);
    const primed = hex._mpePrimedBeforeNoteOn;
    // Moved since the note arrived in the Chord Window (back to centre, too).
    const movedInWindow = !!incomingSnapBend && !!primed && (primed.bend14 !== bend14 ||
      primed.bend21 !== (this._hakenMpeBend21ByChannel.get(event.message.channel) ?? null));
    if (!rasterAttack && usesPerChannelPitchBend(this.inputRuntime) && bend14 != null && (bend14 !== 8192 || movedInWindow)) {
      if (primed?.channel === event.message.channel && primed?.bend14 === bend14 && !movedInWindow) {
        hex._lastPitchBend14 = bend14;
        hex._lastPitchBend21 = primed?.bend21 ?? null;
        hex._lastPitchBendCents = primed.bentCents;
        delete hex._mpePrimedBeforeNoteOn;
      } else {
        this._applyMpePitchBend(
          entry,
          event.message.channel,
          bend14,
          this._hakenMpeBend21ByChannel.get(event.message.channel) ?? null,
        );
      }
    }
  }
  // The note sounds: its chord's frame becomes the current one.
  incomingSnapSettle?.();
  if (incomingSnapMoves?.length) applyIncomingSnapMoves(this, incomingSnapMoves);
  // A chord shows in one frame: held notes kept in another show in this one.
  if (incomingSnapSettle) showChordInFrame(this, incomingChordFrame);
  if (Number.isFinite(incomingCents)) return;
  this.coordResolver.lastMidiCoords = this.hexCoordsToScreen(coords);
  if (liveInputAddress) this.coordResolver.rememberCoordsForInputAddress(liveInputAddress, coords);
}

export function midinoteOff(event) {
  const notePlayed = event.note.number + 128 * (event.message.channel - 1);
  // A note let go inside the Chord Window (incoming-chord-window.js).
  if (releaseFromChordWindow(this, event, notePlayed)) return;
  // A release ends a note that was accepted, even after its channel left the
  // MPE zone (Lowest/Highest Member Channel changed while it was held).
  const started = this.state.activeMidi.has(notePlayed) || this._suppressedMidiNotes?.has(notePlayed) ||
    this._pendingRasterAutoReleases?.has(event.message.channel);
  if (!started && !this._acceptsMpeInputChannel(event.message.channel)) return;
  flushPendingRasterReleases(this, event.message.channel, notePlayed);
  if (this._suppressedMidiNotes?.has(notePlayed)) {
    this._suppressedMidiNotes.delete(notePlayed);
    return;
  }
  const hex = this.state.activeMidi.get(notePlayed);
  let coordsList;

  if (hex?.coords) {
    coordsList = [hex.coords];
  } else if (this.inputRuntime.target === "scale") {
    const pitchCents = this._resolveScaleInputPitchCents(
      event.message.channel,
      event.note.number,
      pitchHzForScaleInput.call(this, event),
    );
    const result = findNearestDegree(
      pitchCents,
      this.tuning.scale,
      this.tuning.equivInterval,
    );
    coordsList = result === null ? [] : this.coordResolver.stepsToVisibleCoords(result.steps);
  } else {
    if (
      this.inputRuntime.layoutMode === "sequential" &&
      !this.settings.output_mts &&
      this.midiout_data &&
      this.settings.midi_channel >= 0
    ) {
      this.midiout_data.sendNoteOff(event.note.number, {
        channels: this.settings.midi_channel + 1,
        rawRelease: event.note.rawRelease,
      });
    }
    coordsList = resolveNonScaleNoteOffCoords(
      this,
      event.message.channel,
      event.note.number,
      event.message.channel,
    );
  }

  if (hex) {
    this.noteOff(hex, event.note.rawRelease);
    this.state.activeMidi.delete(notePlayed);
    if (usesPerChannelExpression(this.inputRuntime)) {
      const entry = this.state.activeMidiByChannel.get(event.message.channel);
      if (entry?.hexes) entry.hexes.delete(hex);
      if (entry?.hex === hex) {
        const replacementHex = findLatestActiveHexForChannel.call(this, event.message.channel);
        if (replacementHex) {
          entry.hex = replacementHex;
          entry.baseCents = replacementHex._baseCents ?? replacementHex.cents;
        } else {
          this.state.activeMidiByChannel.delete(event.message.channel);
          this._mpeInputBendByChannel.delete(event.message.channel);
          this._mpeInputBendSmoothingByChannel.delete(event.message.channel);
          this._mpeInputAftertouchByChannel.delete(event.message.channel);
          this._mpeInputCC74ByChannel.delete(event.message.channel);
          this._hakenMpeBend21ByChannel.delete(event.message.channel);
          this._hakenMpePressure14ByChannel.delete(event.message.channel);
          this._hakenMpeCC7414ByChannel.delete(event.message.channel);
          this._hakenMpePlusLsbByChannel.delete(event.message.channel);
          this._scaleModePreBend21.delete(event.message.channel);
        }
      } else if (entry && entry.hexes?.size === 0) {
        this.state.activeMidiByChannel.delete(event.message.channel);
        this._mpeInputBendByChannel.delete(event.message.channel);
        this._mpeInputBendSmoothingByChannel.delete(event.message.channel);
        this._mpeInputAftertouchByChannel.delete(event.message.channel);
        this._mpeInputCC74ByChannel.delete(event.message.channel);
        this._hakenMpeBend21ByChannel.delete(event.message.channel);
        this._hakenMpePressure14ByChannel.delete(event.message.channel);
        this._hakenMpeCC7414ByChannel.delete(event.message.channel);
        this._hakenMpePlusLsbByChannel.delete(event.message.channel);
        this._scaleModePreBend21.delete(event.message.channel);
      }
    }
    this._settleModulationAfterActiveRelease();
  }
  for (const coords of coordsList) {
    if (!this.state.sustain) this.hexOff(coords);
  }
  if (hex?._incomingSnap) followIncomingRelease(this);
}

// A new input route starts with its wheel and channel bends at centre. The
// previous controller's last bend (a LinnStrument slide, a wheel left off
// centre) must not bend the next controller's first note, or make its first
// wheel move glide from that stale value.
function centerMidiInputBends(keys) {
  const outputBent = (keys._audibleWheelValue14 ?? keys._wheelValue14 ?? 8192) !== 8192;
  keys._wheelValue14 = 8192;
  keys._wheelInputValue14 = 8192;
  keys._wheelBend = 0;
  keys._wheelTarget = null;
  keys._wheelBaseCents = null;
  keys._mpeInputBendByChannel?.clear();
  keys._hakenMpeBend21ByChannel?.clear();
  keys._scaleModePreBend?.clear();
  keys._scaleModePreBend21?.clear();
  // Standard wheel mode passed the raw bend to MIDI outputs: centre them too.
  if (outputBent) keys._passthroughPitchBend?.(8192);
}

export function allnotesOff({ disconnect = false } = {}) {
  cancelChordWindow(this);
  // Permission/input-route loss cannot rely on receiving the pedal/key release.
  // Do not turn this into a global panic: mouse, keyboard and snapshot voices
  // retain their own lifetime, including their explicitly latched notes.
  if (disconnect) {
    const midiHexes = new Set(this.state.activeMidi.values());
    for (const [hex] of this.state.sustainedNotes) {
      if (hex._notePlayed != null) midiHexes.add(hex);
    }
    for (const hex of midiHexes) {
      hex.noteOff(0);
      this.recencyStack.remove(hex);
    }
    this.state.sustainedNotes = this.state.sustainedNotes.filter(([hex]) => !midiHexes.has(hex));
    this.state.sustainedCoords = new Set(
      this.state.sustainedNotes.map(([hex]) => `${hex.coords.x},${hex.coords.y}`),
    );
    this.state.activeMidi.clear();
    notes.played = [];
    for (const hex of midiHexes) this.hexOff(hex.coords);
    // The lost pedal ends like a pedal-up: other voices it held are released
    // unless Space or the latch still holds them.
    releaseMidiPedals(this);
    centerMidiInputBends(this);
    forgetSnapContext(this);
  }
  flushAllPendingRasterReleases(this);
  this._retuneGlides.clear();
  this._wheelHandoffGlides?.clear();
  this._suppressedMidiNotes?.clear();
  if (this._retuneGlideTimer != null) {
    clearTimeout(this._retuneGlideTimer);
    this._retuneGlideTimer = null;
  }
  this._resetAudibleWheelState();
  this._retuneGlideLastTime = 0;
  for (const notePlayed of notes.played) {
    const note = notePlayed % 128;
    const channel = Math.floor(notePlayed / 128) + 1;
    const hex = this.state.activeMidi.get(notePlayed);

    let coordsList;
    if (hex?.coords) {
      coordsList = [hex.coords];
    } else {
      coordsList = resolveNonScaleNoteOffCoords(this, channel, note, channel);
    }

    if (hex) {
      this.noteOff(hex, 64);
      this.state.activeMidi.delete(notePlayed);
      this._settleModulationAfterActiveRelease();
    }
    for (const coords of coordsList) {
      if (!this.state.sustain) this.hexOff(coords);
    }
  }
  notes.played = [];
  this.state.activeMidiByChannel.clear();
  this._mpeInputBendByChannel.clear();
  this._mpeInputBendSmoothingByChannel.clear();
  this._mpeInputAftertouchByChannel.clear();
  this._mpeInputCC74ByChannel.clear();
  this._hakenMpeBend21ByChannel.clear();
  this._hakenMpePressure14ByChannel.clear();
  this._hakenMpeCC7414ByChannel.clear();
  this._hakenMpePlusLsbByChannel.clear();
  this._scaleModePreBend21.clear();
}

/**
 * Haken Continuum "Rastered Notes" bend handler.
 *
 * Called from applyMpePitchBend (keys-expression-runtime.js) when the
 * controller is a Haken Continuum and hakenXGlideMode === "raster_to_notes".
 *
 * Translates continuous X-axis pitch bend into discrete note retriggering:
 * each time the bend crosses into a new MIDI step (hex-layout mode) or new
 * scale degree (scale mode), a note-off is fired on the outgoing hex and a
 * note-on on the incoming one. Velocity for the new note equals the original
 * attack velocity scaled by the current Z (aftertouch/channel pressure), so
 * lighter touches produce quieter retriggers.
 *
 * Lives in keys-midi-input.js so it can use ensureActiveMidiChannelEntry and
 * share the same state-management logic as midinoteOn / midinoteOff.
 */
export function hakenRasterBend(entry, channel, bend14, scaleMode) {
  const hex = entry.hex;
  if (!hex || hex.release) return;
  const targetStepFloat = continuumRasterTargetFloat(this, hex, channel, bend14, scaleMode);
  if (!Number.isFinite(targetStepFloat)) return;
  const pendingExitHandoff = !!hex._continuumRasterPendingExitHandoff;

  const currentCoordsSteps =
    pendingExitHandoff && hex.coords ? this.hexCoordsToCents(hex.coords)?.[2] : null;
  const currentSteps = Number.isFinite(hex._rasterSteps)
    ? hex._rasterSteps
    : Number.isFinite(currentCoordsSteps)
      ? currentCoordsSteps
      : Math.round(targetStepFloat);
  let newSteps = continuumRasterTargetSteps(
    currentSteps,
    targetStepFloat,
    this.inputRuntime.hakenRasterStability ?? 25,
  );
  const equivSteps = Math.max(
    1,
    Number(this.tuning.equivSteps ?? this.settings.equivSteps ?? 1) || 1,
  );
  const rasterFilter = continuumRasterFilterSetFromRuntime(this.inputRuntime, equivSteps);
  newSteps = continuumFilteredRasterTargetStep(currentSteps, newSteps, rasterFilter, equivSteps);

  if (hex._continuumRasterPendingHandoff) {
    if (!Number.isFinite(hex._continuumRasterEntryTargetFloat)) {
      hex._continuumRasterEntryTargetFloat = targetStepFloat;
    }
    let pendingTarget = continuumFirstAllowedRasterTargetAfterEntry(
      hex._continuumRasterEntryTargetFloat,
      targetStepFloat,
      rasterFilter,
      equivSteps,
    );
    hex._continuumRasterPendingTargetSteps = pendingTarget;
    const bend21 = this._hakenMpeBend21ByChannel.get(channel) ?? null;
    const bentCents = computeContinuumPitchBendCents(this, entry, channel, bend14, bend21);
    const retuneDuringHandoff = () => {
      if (!Number.isFinite(bentCents)) return;
      hex._lastPitchBend14 = bend14;
      hex._lastPitchBend21 = bend21;
      hex._lastPitchBendCents = bentCents;
      if (bend21 != null) hex.retune?.(bentCents, true, bend21);
      else hex.retune?.(bentCents, true);
    };
    if (!Number.isFinite(pendingTarget)) {
      retuneDuringHandoff();
      return;
    }
    if (pendingTarget === currentSteps) {
      if (
        !continuumRasterEntryTargetReached(
          hex._continuumRasterEntryTargetFloat,
          targetStepFloat,
          pendingTarget,
        )
      ) {
        retuneDuringHandoff();
        return;
      }
      const centerCents = hex.coords ? this._liveCentsForHex(hex)?.[0] : hex.cents;
      if (Number.isFinite(centerCents)) {
        hex._lastPitchBend14 = bend14;
        hex._lastPitchBend21 = bend21;
        hex._lastPitchBendCents = centerCents;
        if (bend21 != null) hex.retune?.(centerCents, true, bend21);
        else hex.retune?.(centerCents, true);
      }
      hex._continuumRasterPendingHandoff = false;
      hex._continuumRasterPendingTargetSteps = null;
      hex._continuumRasterEntryTargetFloat = null;
      hex._continuumRasterEntrySide = 0;
      hex._continuumRasterClampedAtCenter = false;
      return;
    }
    if (
      !continuumRasterEntryTargetReached(
        hex._continuumRasterEntryTargetFloat,
        targetStepFloat,
        pendingTarget,
      )
    ) {
      retuneDuringHandoff();
      return;
    }
    if (Number.isFinite(pendingTarget)) {
      newSteps = continuumFilteredRasterTargetStep(
        currentSteps,
        pendingTarget,
        rasterFilter,
        equivSteps,
      );
      if (newSteps === currentSteps) {
        retuneDuringHandoff();
        return;
      }
      hex._continuumRasterPendingHandoff = false;
      hex._continuumRasterPendingTargetSteps = null;
      hex._continuumRasterEntryTargetFloat = null;
      hex._continuumRasterEntrySide = 0;
      hex._continuumRasterClampedAtCenter = false;
    }
  }

  // No crossing yet — nothing to retrigger.
  if (currentSteps === newSteps) {
    if (pendingExitHandoff && Math.abs(targetStepFloat - currentSteps) < 0.000001) {
      finalizeContinuumRasterExitHandoff(this, hex, entry, channel, bend14, currentSteps);
    }
    return;
  }

  const throttleMs = Math.max(
    0,
    Math.min(100, Number(this.inputRuntime.hakenRasterThrottleMs ?? 10) || 0),
  );
  const lastTriggerAt = Number(hex._rasterLastTriggerAt ?? hex._rasterStartedAt ?? 0);
  const now = Date.now();
  if (throttleMs > 0 && now - lastTriggerAt < throttleMs) return;

  const notePlayed = hex._notePlayed ?? null;

  // --- Resolve target coordinates ---
  const liveInputAddress = { channel, note: notePlayed ?? 0 };
  const newCoords = this.coordResolver.coordForSteps(newSteps, liveInputAddress);
  if (!newCoords) return;

  // --- Velocity: blend original attack with current Z pressure according to
  // the Continuum-specific pressure→velocity control.
  const originalVelocity =
    hex._velocityPlayed ?? hex.velocity_played ?? hex.velocity ?? this.settings.midi_velocity ?? 72;
  const zPressure = hex._pressureSeenSinceOnset
    ? (hex._lastAftertouch ?? originalVelocity)
    : originalVelocity;
  const pressureVelocity = this.inputRuntime.hakenPressureVelocity ?? 0;
  const newVelocity = continuumRasterVelocity(originalVelocity, zPressure, pressureVelocity);

  debugLog("osc", "hakenRasterBend crossing", {
    channel,
    scaleMode,
    oldCoords: hex.coords,
    oldSteps: currentSteps,
    newSteps,
    targetStepFloat,
    newCoords,
    bend14,
    notePlayed,
    newVelocity,
    throttleMs,
    pressureSeenSinceOnset: hex._pressureSeenSinceOnset,
    lastAftertouch: hex._lastAftertouch,
    synthFamily: this.synth?.family,
  });

  // --- Note-off on the outgoing hex ---
  // noteOff() handles sustain pedal logic, recencyStack, and synth MIDI output.
  releaseContinuumRasterHex(this, channel, hex, newVelocity, notePlayed);
  // Clean state maps so the channel slot is free for the new hex.
  if (notePlayed != null) this.state.activeMidi.delete(notePlayed);
  // Remove old hex from the channel entry but keep the entry object alive —
  // we will update it in-place below so the outer activeMidiByChannel reference
  // held by the pitchbend listener remains valid.
  const channelEntry = this.state.activeMidiByChannel.get(channel);
  if (channelEntry) {
    channelEntry.hexes?.delete(hex);
  }

  // Redraw released hex in its unpressed colour.
  if (hex.coords) this.hexOff(hex.coords);

  // --- Note-on at new coords ---
  const newHex = this.hexOn(newCoords, notePlayed, newVelocity, 0, {
    liveInputAddress,
    rasterGenerated: true,
    rasterAttack: true,
  });
  if (!newHex) return;

  // --- Propagate metadata to the new hex ---
  newHex._inputChannel = channel;
  newHex._notePlayed = notePlayed;
  newHex._velocityPlayed = originalVelocity;
  newHex._rasterStartedAt = now;
  newHex._rasterOnsetSteps = hex._rasterOnsetSteps; // fixed onset — never changes during a hold
  newHex._rasterSteps = newSteps; // current triggered position
  newHex._rasterLastTriggerAt = now;
  newHex._continuumRasterPendingHandoff = false;
  newHex._continuumRasterPendingTargetSteps = null;
  newHex._continuumRasterEntryTargetFloat = null;
  newHex._continuumRasterEntrySide = 0;
  newHex._continuumRasterClampedAtCenter = false;
  newHex._continuumRasterPendingExitHandoff = false;
  newHex._continuumRasterExitTargetSteps = null;
  newHex._scaleModeBendAnchor14 = hex._scaleModeBendAnchor14;
  newHex._scaleModeBendAnchor21 = hex._scaleModeBendAnchor21;
  newHex._lastPitchBend14 = hex._lastPitchBend14;
  newHex._lastPitchBend21 = hex._lastPitchBend21;
  newHex._lastPitchBendCents = hex._lastPitchBendCents;
  newHex._lastAftertouch = hex._lastAftertouch;
  newHex._lastAftertouch14 = hex._lastAftertouch14;
  newHex._lastCC74 = hex._lastCC74;
  newHex._lastCC7414 = hex._lastCC7414;
  newHex._pressureSeenSinceOnset = !!hex._pressureSeenSinceOnset;

  // --- Update state maps (mirrors midinoteOn post-hexOn block) ---
  if (notePlayed != null) this.state.activeMidi.set(notePlayed, newHex);
  this.coordResolver.rememberCoordsForInputAddress(liveInputAddress, newCoords);

  const updatedEntry = ensureActiveMidiChannelEntry.call(this, channel);
  updatedEntry.hex = newHex;
  updatedEntry.baseCents = newHex._baseCents ?? newHex.cents;
  updatedEntry.hexes.add(newHex);
  if (pendingExitHandoff) {
    finalizeContinuumRasterExitHandoff(this, newHex, updatedEntry, channel, bend14, newSteps);
  }

  // Continuum raster retriggers should inherit the current expressive state
  // immediately at onset so the rebuilt note does not jump in timbre or
  // pressure response while waiting for the next incoming Y/Z update.
  if (hex._lastAftertouch != null) {
    if (hex._lastAftertouch14 != null)
      this._applyPolyAftertouch(newHex, hex._lastAftertouch, hex._lastAftertouch14);
    else this._applyPolyAftertouch(newHex, hex._lastAftertouch);
  }
  if (hex._lastCC74 != null) {
    if (hex._exquisRawCC74 != null) this._applyTimbreCC74(newHex, hex._exquisRawCC74);
    else if (hex._lastCC7414 != null) this._applyTimbreCC74(newHex, hex._lastCC74, hex._lastCC7414);
    else this._applyTimbreCC74(newHex, hex._lastCC74);
  }
}
