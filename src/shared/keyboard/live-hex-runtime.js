// This module owns live note lifecycle on the keyboard surface.
// It handles note-on/off transitions after coords are already resolved,
// including visual pressed-state redraws, sustain/latch behavior, modulation
// takeover handoff, and wheel/bulk-refresh bookkeeping tied to those note
// lifecycles. It does not resolve raw input addresses or mutate modulation
// history directly; callers provide a Keys-like runtime object.

import { channelBendRangeCents, suppressesMpePitchBend, usesPerChannelPitchBend } from "../input/expression-routing.js";
import { applyInputBend, rawWheelOwnsMts } from "../input/bend-bypass.js";
import {
  addSustainedHex,
} from "./sounding-note-runtime.js";
import {
  createTransferredHex,
  releaseTransferredSourceExpression,
  shouldSuppressTransferredSourceRelease,
} from "./note-transfer-runtime.js";
import { frameForNewNotes } from "../tuning/modulation-runtime.js";
import { shiftByFrame } from "./incoming-snap-settings.js";
import { timeTouchDraw } from "../audio/runtime-diagnostics.js";
import { debugLog } from "../../debug/logging.js";
import * as SustainRuntime from "./sustain-runtime.js";

function cloneMonzo(monzo) {
  return Array.isArray(monzo) ? [...monzo] : null;
}

function displacedFraction(ratio, equaveRatio, equavePower) {
  if (!ratio?.toFraction) return null;
  if (!equavePower || !equaveRatio?.pow) return ratio;
  return equavePower > 0
    ? ratio.mul(equaveRatio.pow(equavePower))
    : ratio.div(equaveRatio.pow(Math.abs(equavePower)));
}

export function scaleIdentityForDegree(keys, degree) {
  const scaleLength = keys.tuning.scale?.length ?? 0;
  if (!scaleLength || !Number.isFinite(degree)) return null;
  const reducedDegree = ((degree % scaleLength) + scaleLength) % scaleLength;
  const equavePower = Math.floor(degree / scaleLength);
  const interval = keys.tuning.degreeIntervals?.[reducedDegree] ?? null;
  const ratio = displacedFraction(interval?.ratio, keys.tuning.equaveInterval?.ratio, equavePower);
  if (!ratio?.toFraction) return null;

  const ratioText = ratio.toFraction();
  const baseMonzo = cloneMonzo(interval?.monzo);
  const equaveMonzo = cloneMonzo(keys.tuning.equaveInterval?.monzo);
  const monzo =
    baseMonzo && equaveMonzo
      ? baseMonzo.map((value, index) => value + equavePower * (equaveMonzo[index] ?? 0))
      : baseMonzo;
  return {
    ratioText: ratioText.includes("/") ? ratioText : `${ratioText}/1`,
    monzo,
  };
}

export function midiLatchToggle(keys, coords, releaseVelocity = 0) {
  return latchToggleAtCoord(keys, coords, releaseVelocity);
}

/**
 * In latch mode a hex is one toggle target, regardless of which input source
 * currently owns its voice. Remove every live/sustained owner at that
 * coordinate before releasing, so the physical key-up from an overlapping
 * controller or finger cannot later turn the note back into a sustained voice.
 */
export function latchToggleAtCoord(keys, coords, releaseVelocity = 0) {
  if (!keys.state.latch) return false;
  const sameCoord = (hex) =>
    !!hex?.coords && hex.coords.x === coords.x && hex.coords.y === coords.y;
  const matchingHexes = new Set([
    ...keys._allActiveHexes(),
    ...keys.state.sustainedNotes.map(([hex]) => hex),
  ].filter(sameCoord));
  if (matchingHexes.size === 0) return false;

  if (keys.state.activeMouse && matchingHexes.has(keys.state.activeMouse)) {
    keys.state.activeMouse = null;
  }
  for (const [pointerId, hex] of keys.state.activeTouch) {
    if (matchingHexes.has(hex)) keys.state.activeTouch.delete(pointerId);
    // Keep touchCoords until physical up. This prevents a held contact from
    // being mistaken for a fresh down, while allowing later movement to work.
  }
  for (const [code, hex] of keys.state.activeKeyboard) {
    if (!matchingHexes.has(hex)) continue;
    keys.state.activeKeyboard.delete(code);
    keys.state.shiftSustainedKeys.delete(code);
    // Keep pressedKeys until key-up so keyboard auto-repeat cannot reattack.
  }
  for (const [notePlayed, hex] of keys.state.activeMidi) {
    if (!matchingHexes.has(hex)) continue;
    keys._forgetMidiInputIdentity?.(notePlayed);
  }
  for (const [channel, entry] of keys.state.activeMidiByChannel) {
    for (const hex of matchingHexes) entry.hexes?.delete(hex);
    if (matchingHexes.has(entry.hex)) {
      entry.hex = [...(entry.hexes ?? [])].at(-1) ?? null;
      if (entry.hex) entry.baseCents = entry.hex._baseCents ?? entry.hex.cents;
    }
    if (!entry.hexes?.size) {
      keys.state.activeMidiByChannel.delete(channel);
      keys._clearMidiInputChannelExpression?.(channel);
    }
  }
  keys.state.sustainedNotes = keys.state.sustainedNotes.filter(([hex]) => !matchingHexes.has(hex));
  if (!keys.state.sustainedNotes.some(([hex]) => sameCoord(hex))) {
    keys.state.sustainedCoords.delete(`${coords.x},${coords.y}`);
  }

  // Use the normal note lifecycle cleanup, but temporarily bypass sustain so
  // this explicit latch toggle really releases rather than re-queues the voice.
  const sustainWasActive = keys.state.sustain;
  keys.state.sustain = false;
  try {
    for (const hex of matchingHexes) {
      keys.noteOff(hex, releaseVelocity);
    }
  } finally {
    keys.state.sustain = sustainWasActive;
  }
  keys._updateWheelTarget(true);
  keys._syncAwaitingModulationSource?.();
  keys._scheduleDeferredBulkRefresh();
  hexOff(keys, coords);
  keys._emitLiveNoteDisplayState();
  return true;
}

export function maybeTakeOverModulationTarget(keys, coords, cents, cents_prev, cents_next) {
  if (keys._modulationState.mode !== "pending_settlement") return null;
  if (keys._modulationState.lastDecision?.articulation !== "takeover") return null;
  if (keys._modulationState.takeoverConsumed) return null;
  const sourceHex = keys._modulationState.sourceHex;
  if (!sourceHex || !keys._isHexStillSounding(sourceHex)) return null;

  const noteContext = keys._createNoteContext(frameForNewNotes(keys._modulationState));
  const onsetFrameId = noteContext?.frameId ?? keys._harmonicFrame?.id ?? null;
  const proxy = createTransferredHex(sourceHex, {
    coords,
    cents,
    cents_prev,
    cents_next,
    noteContext,
    onsetFrameId,
  });
  keys._modulationState.takeoverConsumed = true;
  keys.recencyStack.remove(sourceHex);
  keys.recencyStack.push(proxy);
  keys._updateWheelTarget();
  keys._applyCurrentWheelToHex(proxy);
  keys._syncTransferredWheelBend(proxy);
  return proxy;
}

export function hexOn(keys, coords, note_played, velocity_played, bend, options = null) {
  keys._markSoundActivity();
  keys._lastHexOnSuppressed = false;
  // MIDI with Incoming Tuning: like a Sequencer voice, the note sounds at the
  // pitch it arrived with on a placeholder key, which is never drawn. It does
  // not play the canvas, so it neither completes nor starts a modulation.
  const incoming = Number.isFinite(options?.incomingCents);
  const modulationCommit = incoming || options?.incomingSnap
    ? null
    : keys._commitPendingModulationTarget(coords, options ?? {});
  if (modulationCommit?.suppressNoteOn) {
    keys._lastHexOnSuppressed = true;
    return null;
  }
  if (keys._staticDeferredBulkActive && keys._deferredBulkMapRefresh) {
    keys._sendBulkDumpOctaveRefresh(keys._hasSoundingNotes(), false);
    keys._deferredBulkMapRefresh = false;
    if (!keys._hasSoundingNotes()) keys._staticDeferredBulkActive = false;
  }

  if (!bend) bend = 0;
  if (!velocity_played) velocity_played = keys.settings.midi_velocity;
  if (!velocity_played) velocity_played = 72;

  const pitchAtCoords = incoming
    ? [options.incomingCents, null, 0, 0, keys.tuning.equivSteps,
      options.incomingCents, options.incomingCents]
    : typeof keys.hexCoordsToLiveCents === "function"
      ? keys.hexCoordsToLiveCents(coords)
      : keys.hexCoordsToCents(coords);
  const [keyCents, pressed_interval, steps, equaves, equivSteps, keyPrev, keyNext] =
    pitchAtCoords;
  keys._lastPlayedDegree = pressed_interval ?? keys._lastPlayedDegree;
  const [color, text_color] = incoming ? [null, null] : keys.centsToColor(keyCents, true, pressed_interval);
  // Snap modulation: the key keeps its colour but sounds its frame's transposition higher.
  const frameOffset = Number.isFinite(options?.snapFrameCents) ? options.snapFrameCents : 0;
  const cents = shiftByFrame(keyCents, frameOffset);
  const cents_prev = shiftByFrame(keyPrev, frameOffset);
  const cents_next = shiftByFrame(keyNext, frameOffset);

  const transferredHex = incoming
    ? null
    : maybeTakeOverModulationTarget(keys, coords, cents, cents_prev, cents_next);
  if (transferredHex) {
    keys.drawHex(coords, color, text_color);
    return transferredHex;
  }

  const degree0toRef_ratio = keys.tuning.degree0toRef_asArray[1];
  const noteContext = keys._createNoteContext(frameForNewNotes(keys._modulationState));
  if (noteContext && !incoming) {
    noteContext.displayLabel = keys.getDisplayLabelAtCoords(coords, {
      frame: noteContext.frame,
      geometryMode: noteContext.geometryMode,
    });
    const scaleIdentity = scaleIdentityForDegree(keys, steps);
    if (scaleIdentity) {
      noteContext.scaleRatioText = scaleIdentity.ratioText;
      noteContext.scaleMonzo = scaleIdentity.monzo;
    }
  }
  const hex = keys.synth.makeHex(
    coords,
    cents,
    steps,
    equaves,
    equivSteps,
    cents_prev,
    cents_next,
    note_played,
    velocity_played,
    bend,
    degree0toRef_ratio,
  );
  debugLog("osc", "LiveHex.hexOn", {
    synthFamily: keys.synth?.family,
    coords,
    note_played,
    velocity_played,
    bend,
    liveInputAddress: options?.liveInputAddress ?? null,
    rasterGenerated: options?.rasterGenerated === true,
  });
  hex._baseCents = cents;
  hex._noteContext = noteContext;
  if (incoming) hex._incomingTuning = true;
  if (options?.incomingSnap) hex._incomingSnap = true;
  if (options?.liveInputAddress) hex._liveInputAddress = { ...options.liveInputAddress };
  if (options?.rasterGenerated === true) hex._rasterGenerated = true;

  let mpePrimedBeforeNoteOn = false;
  const inputChannel = options?.liveInputAddress?.channel;
  if (
    inputChannel != null &&
    usesPerChannelPitchBend(keys.inputRuntime)
  ) {
    const bend14 = keys._mpeInputBendByChannel.get(inputChannel);
    const bend21 = keys._hakenMpeBend21ByChannel.get(inputChannel);
    if (incoming && bend14 != null) {
      // The incoming pitch already includes the bend held before the note.
      hex._mpePrimedBeforeNoteOn = {
        channel: inputChannel,
        bend14,
        bend21: bend21 ?? null,
        bentCents: cents,
      };
      mpePrimedBeforeNoteOn = true;
    } else if (keys.inputRuntime.mpeInput && keys.inputRuntime.target === "scale" && (options?.bendAnchor ?? bend14) != null) {
      // A note from the Chord Window is anchored to the bend it arrived with;
      // midinoteOn applies any movement since.
      const anchor = options?.bendAnchor ?? { bend14, bend21: bend21 ?? null };
      hex._scaleModeBendAnchor14 = keys._normalizePitchBend14(anchor.bend14);
      hex._scaleModeBendAnchor21 = anchor.bend21;
      hex._mpePrimedBeforeNoteOn = { channel: inputChannel, ...anchor, bentCents: cents };
      mpePrimedBeforeNoteOn = true;
    } else if (!options?.rasterAttack && bend14 != null && bend14 !== 8192 && hex.retune &&
        !suppressesMpePitchBend(keys.inputRuntime)) {
      let norm = (keys._normalizePitchBend14(bend14) - 8192) / 8192;
      const bentCents = cents + norm * channelBendRangeCents(keys.inputRuntime);
      applyInputBend(keys, hex, bentCents, { value14: bend14, value21: bend21 ?? null });
      hex._mpePrimedBeforeNoteOn = {
        channel: inputChannel,
        bend14,
        bend21: bend21 ?? null,
        bentCents: keys.inputRuntime.bypassBend ? cents : bentCents,
      };
      mpePrimedBeforeNoteOn = true;
    }
  }

  let wheelPrimedBeforeNoteOn = false;
  // A fresh attack becomes the most recent note. Apply the already-held
  // wheel before starting audio, rather than retuning its unbent onset.
  if (
    !usesPerChannelPitchBend(keys.inputRuntime) &&
    keys.inputRuntime.wheelToRecent &&
    keys._wheelValue14 !== 8192 && hex.retune
  ) {
    hex.cents_prev = cents_prev;
    hex.cents_next = cents_next;
    const { bentCents } = keys._resolveRecencyWheelTarget(hex, keys._wheelValue14);
    applyInputBend(keys, hex, bentCents, { value14: keys._wheelValue14 });
    wheelPrimedBeforeNoteOn = true;
  }
  if (!keys.inputRuntime.wheelToRecent && keys._wheelValue14 !== 8192) {
    const wheelTargetCents = cents + keys._wheelBend;
    if (hex.standardWheelRetune) {
      applyInputBend(keys, hex, wheelTargetCents, { standard: true, value14: keys._wheelValue14 });
      wheelPrimedBeforeNoteOn = true;
    } else if (hex.retune) {
      applyInputBend(keys, hex, wheelTargetCents, { standard: true, value14: keys._wheelValue14 });
      wheelPrimedBeforeNoteOn = !(hex.receivesRawWheel && rawWheelOwnsMts(keys.inputRuntime));
    }
  }
  if (wheelPrimedBeforeNoteOn) hex._wheelPrimedBeforeNoteOn = true;
  hex.noteOn();
  // Paint after starting audio: the canvas draw is not on the sound's path.
  if (!incoming) timeTouchDraw(() => keys.drawHex(coords, color, text_color));
  hex._onsetFrameId =
    noteContext?.frameId ??
    frameForNewNotes(keys._modulationState)?.id ??
    keys._harmonicFrame?.id ??
    null;
  hex.cents_prev = cents_prev;
  hex.cents_next = cents_next;
  keys.recencyStack.push(hex);
  if (
    keys._modulationState.mode === "awaiting_target" &&
    keys._modulationState.sourceCoordsKey === `${coords.x},${coords.y}`
  ) {
    keys._setAwaitingModulationSource(hex, pressed_interval, coords);
  }
  keys._updateWheelTarget();
  delete hex._wheelPrimedBeforeNoteOn;
  if (!wheelPrimedBeforeNoteOn) keys._applyCurrentWheelToHex(hex);
  if (!mpePrimedBeforeNoteOn) delete hex._mpePrimedBeforeNoteOn;
  keys._emitLiveNoteDisplayState();
  return hex;
}

export function hexOff(keys, coords) {
  const [cents, pressed_interval] = keys.hexCoordsToCents(coords);
  const key = coords.x + "," + coords.y;
  const isSustained = keys.state.sustainedCoords.has(key);
  const isActiveElsewhere = keys._isCoordActive(coords);
  const [color, text_color] = keys.centsToColor(
    cents,
    isSustained || isActiveElsewhere,
    pressed_interval,
  );
  // Release redraw should be immediate and local: repaint the released hex in
  // its current unpressed/held state rather than restoring a cached rectangle
  // and then repairing overlapping sounding-note overlays.
  keys.drawHex(coords, color, text_color);
}

export function noteOff(keys, hex, release_velocity) {
  keys._markSoundActivity();
  debugLog("osc", "LiveHex.noteOff", {
    synthFamily: keys.synth?.family,
    coords: hex?.coords,
    releaseVelocity: release_velocity,
    released: hex?.release,
  });
  if (shouldSuppressTransferredSourceRelease(hex)) {
    releaseTransferredSourceExpression(hex);
    keys.recencyStack.remove(hex);
    keys._updateWheelTarget(true);
    keys._syncAwaitingModulationSource();
    keys._emitLiveNoteDisplayState();
    return;
  }
  if (keys.state.sustain) {
    const result = addSustainedHex(keys.state, hex, release_velocity);
    if (result.added) {
      keys._drawSoundingHex(hex);
    }
    keys._emitLiveNoteDisplayState();
    return;
  }

  if (keys._deferredBulkMapRefresh && !keys._staticDeferredBulkActive) {
    keys._sendBulkDumpOctaveRefresh(true);
  }
  hex.noteOff(release_velocity);
  keys._trackRecentlyReleasedHex(hex);
  keys.recencyStack.remove(hex);
  keys._updateWheelTarget(true);
  keys._syncAwaitingModulationSource();
  if (keys._staticDeferredBulkActive) {
    keys._deferredBulkMapRefresh = keys._hasSoundingNotes();
    if (!keys._deferredBulkMapRefresh) keys._staticDeferredBulkActive = false;
  } else {
    keys._scheduleDeferredBulkRefresh();
  }
  keys._settleModulationAfterActiveRelease();
  keys._emitLiveNoteDisplayState();
}

// Sustain is owned by sustain-runtime.js; these keep the Keys API.
// sustainOff(true) ends the latch; any call releases the sustained voices
// only when no source still holds them.
export function sustainOff(keys, force = false, options = {}) {
  if (force) keys.state.latch = false;
  SustainRuntime.settleSustain(keys, options);
}

export function sustainOn(keys) {
  SustainRuntime.holdSustain(keys);
}

export function latchToggle(keys) {
  SustainRuntime.toggleLatch(keys);
}
