// This module owns live expression handling after notes already exist.
// It applies pitch bend, aftertouch, CC74, and retune glides across the active
// note set and output backends. It does not resolve note addresses or maintain
// modulation history; callers provide the current Keys runtime state.

import { WebMidi } from "../midi/webmidi-runtime.js";
import { applyInputBend, rawWheelOwnsMts, tickBendBypassGlides, tickBypassWheel } from "./bend-bypass.js";
import { shapeExquisExpressionY } from "./exquis-expression-y.js";
import { channelBendRangeCents, suppressesMpePitchBend, usesGlobalChannelPressure, usesPerChannelPitchBend } from "./expression-routing.js";
import { allowsForwardedCC } from "../controllers/forwarded-cc-policy.js";
import { mpeOutputManagerChannel } from "../midi/mpe-output-zone.js";
import { scalaToCentsCached as scalaToCents } from "../tuning/parse-scale.js";
import { publishEaganBrightness, publishEaganTiltEq } from "../audio/mpe/eagan-matrix.js";
import { continuumRasterFilterSetFromRuntime } from "../controllers/continuum-raster-filters.js";
import { incomingBentCents } from "../keyboard/incoming-tuning-runtime.js";
import {
  applyTransferredCC74,
  applyTransferredSourceAftertouch,
  synchronizeTransferredPitchBend,
} from "../keyboard/note-transfer-runtime.js";

const RETUNE_GLIDE_TICK_MS = 4;
const RETUNE_GLIDE_TAU_MS = 40;
const RETUNE_GLIDE_MAX_CENTS_PER_SEC = 4800;
const RETUNE_GLIDE_SNAP_CENTS = 0.1;
const WHEEL_HANDOFF_CURVE_EXPONENT = 2.5;

function wheelHandoffPhase(glide, now) {
  const fraction = Math.min(1, Math.max(0, (now - glide.startAt) / glide.duration));
  const start = glide.phaseStart ?? 0;
  return start + (1 - start) * fraction;
}

function wheelHandoffPitch(glide, now) {
  const phase = wheelHandoffPhase(glide, now);
  const start = glide.phaseStart ?? 0;
  // Use the remaining portion of the original power curve when retargeting,
  // rather than restarting its slow attack on every incoming wheel message.
  const startProgress = start ** WHEEL_HANDOFF_CURVE_EXPONENT;
  const progress = (phase ** WHEEL_HANDOFF_CURVE_EXPONENT - startProgress) / (1 - startProgress);
  return glide.from + (glide.to - glide.from) * progress;
}

export function passthroughCC(cc, value) {
  // Filter at the output boundary, after controller-specific decoding/learning.
  // Explicit RPN and device configuration use their own output paths.
  if (!allowsForwardedCC(cc, this.controller?.id, this.settings.hakenaudio_glide_flip_cc)) return;
  if (this.midiout_data && this.settings.midi_device !== "OFF" && this.settings.midi_channel >= 0) {
    this.midiout_data.sendControlChange(cc, value, { channels: this.settings.midi_channel + 1 });
  }
  if (this.settings.output_mpe && this.settings.mpe_device !== "OFF") {
    const mpeOutput = WebMidi.getOutputById(this.settings.mpe_device);
    const managerCh = mpeOutputManagerChannel(this.settings);
    if (mpeOutput && managerCh != null) {
      if (cc === 1 && this.settings.mpe_eagan_modwheel_brightness) {
        mpeOutput.sendControlChange(13, value, { channels: managerCh });
        mpeOutput.sendControlChange(83, value, { channels: managerCh });
      } else {
        mpeOutput.sendControlChange(cc, value, { channels: managerCh });
      }
    }
  }
  if (cc === 1 && this.settings.mpe_eagan_modwheel_brightness) {
    publishEaganBrightness(value);
    publishEaganTiltEq(value);
  }
}

export function passthroughChannelPressure(value) {
  if (this.midiout_data && this.settings.midi_device !== "OFF" && this.settings.midi_channel >= 0) {
    this.midiout_data.sendChannelAftertouch(value, {
      channels: this.settings.midi_channel + 1,
      rawValue: true,
    });
  }
  if (this.settings.output_mpe && this.settings.mpe_device !== "OFF") {
    const mpeOutput = WebMidi.getOutputById(this.settings.mpe_device);
    const managerCh = mpeOutputManagerChannel(this.settings);
    if (mpeOutput && managerCh != null) {
      mpeOutput.sendChannelAftertouch(value, { channels: managerCh, rawValue: true });
    }
  }
}

export function passthroughPitchBend(val14) {
  const normalized = val14 / 8192.0 - 1.0;
  // A Scala-interval wheel retunes MTS notes itself (rawWheelOwnsMts); only
  // centring still reaches the MTS port.
  const mtsOwnsWheel = !rawWheelOwnsMts(this.inputRuntime) && val14 !== 8192;
  if (!mtsOwnsWheel && this.midiout_data && this.settings.midi_device !== "OFF" && this.settings.midi_channel >= 0) {
    this.midiout_data.sendPitchBend(normalized, { channels: this.settings.midi_channel + 1 });
  }
  // MPE Output is not sent the raw wheel: its notes are retuned on their own
  // member channels, at the Pitch Wheel Range, like the built-in sounds.
}

export function applyPolyAftertouch(hex, value, value14 = null) {
  if (!hex || hex.release) return;
  const aftertouch = Math.max(0, Math.min(127, Number(value) || 0));
  const aftertouch14 = Number.isFinite(value14)
    ? Math.max(0, Math.min(16256, Number(value14)))
    : null;
  hex._lastAftertouch = aftertouch;
  hex._lastAftertouch14 = aftertouch14;
  hex._pressureSeenSinceOnset = true;
  if (applyTransferredSourceAftertouch(hex, aftertouch)) return;
  if (aftertouch14 != null) hex.aftertouch?.(aftertouch, aftertouch14);
  else hex.aftertouch?.(aftertouch);
}

export function applyTimbreCC74(hex, value, value14 = null) {
  if (!hex || hex.release) return;
  const rawCC74 = Math.max(0, Math.min(127, Number(value) || 0));
  const exquis = this.controller?.id === "exquis";
  const reverseHakenY = this.controller?.id === "hakenaudio" && this.inputRuntime?.hakenReverseY;
  if (exquis) hex._exquisRawCC74 = rawCC74;
  const inputCC74 = reverseHakenY ? 127 - rawCC74 : rawCC74;
  const cc74 = exquis ? shapeExquisExpressionY(inputCC74,
    this.exquisExpressionYCenter ?? this.settings?.osc_brightness ?? 0.2) : rawCC74;
  const cc7414 = Number.isFinite(value14)
    ? exquis ? cc74 * 128 : reverseHakenY
      ? 16256 - Math.max(0, Math.min(16256, Number(value14)))
      : Math.max(0, Math.min(16256, Number(value14))) : null;
  const outputCC74 = reverseHakenY && !exquis ? inputCC74 : cc74;
  const polyphonicTimbre = !!this.inputRuntime?.mpeInput;
  hex._lastCC74 = outputCC74;
  hex._lastCC7414 = cc7414;
  if (applyTransferredCC74(hex, outputCC74, { polyTimbre: polyphonicTimbre })) return;
  if (polyphonicTimbre) {
    if (cc7414 != null) hex.polyTimbre?.(outputCC74, cc7414);
    else hex.polyTimbre?.(outputCC74);
    return;
  }
  if (cc7414 != null) hex.cc74?.(outputCC74, cc7414);
  else hex.cc74?.(outputCC74);
}

export function normalizePitchBend14(value) {
  const bend = Number(value);
  if (!Number.isFinite(bend)) return 8192;
  return Math.max(0, Math.min(16383, bend));
}

function normalizePitchBend21(value) {
  const bend = Number(value);
  if (!Number.isFinite(bend)) return 1048576;
  return Math.max(0, Math.min(2097024, bend));
}

export function resolveHakenXGlideMode(inputRuntime) {
  const base = inputRuntime?.hakenXGlideMode ?? "pitch_bending";
  const flipped = !!inputRuntime?.hakenPedalGlideFlip;
  if (!flipped) return base;
  if (base === "raster_to_notes") return "pitch_bending";
  if (base === "pitch_bending") return "raster_to_notes";
  return base;
}

export function applyContinuumPitchShape(stepOffset, inputRuntime) {
  const shapingControl = Math.max(
    0,
    Math.min(100, Number(inputRuntime.hakenXGlideShaping ?? 0) || 0),
  );
  if (shapingControl <= 0) return stepOffset;
  const amount = shapingControl / 100;
  const exponent = 1 + amount * 11;
  const absOffset = Math.abs(stepOffset);
  const wholeSteps = Math.floor(absOffset);
  const frac = absOffset - wholeSteps;
  const pocketedFrac =
    frac <= 0.5
      ? 0.5 * Math.pow(frac / 0.5, exponent)
      : 1 - 0.5 * Math.pow((1 - frac) / 0.5, exponent);
  return Math.sign(stepOffset) * (wholeSteps + pocketedFrac);
}

function continuumRasterDegreeAllowed(step, filterSet, equivSteps) {
  const reduced = ((step % equivSteps) + equivSteps) % equivSteps;
  return filterSet.has(reduced);
}

export function applyContinuumRasterPitchShape(stepFloat, inputRuntime, equivSteps) {
  if (!inputRuntime?.hakenShapeXGlideToRaster) {
    return applyContinuumPitchShape(stepFloat, inputRuntime);
  }
  const period = Math.max(1, Number(equivSteps) || 1);
  const filterSet = continuumRasterFilterSetFromRuntime(inputRuntime, period);
  const usableFilter = new Set(
    [...(filterSet ?? [])].filter(
      (degree) => Number.isInteger(degree) && degree >= 0 && degree < period,
    ),
  );
  if (usableFilter.size === 0 || !Number.isFinite(stepFloat)) {
    return applyContinuumPitchShape(stepFloat, inputRuntime);
  }

  let lowerStep = Math.floor(stepFloat);
  let upperStep = Math.ceil(stepFloat);
  for (let distance = 0; distance <= period; distance += 1) {
    const candidate = Math.floor(stepFloat) - distance;
    if (continuumRasterDegreeAllowed(candidate, usableFilter, period)) {
      lowerStep = candidate;
      break;
    }
  }
  for (let distance = 0; distance <= period; distance += 1) {
    const candidate = Math.ceil(stepFloat) + distance;
    if (continuumRasterDegreeAllowed(candidate, usableFilter, period)) {
      upperStep = candidate;
      break;
    }
  }
  if (lowerStep === upperStep) return stepFloat;

  const intervalFraction = (stepFloat - lowerStep) / (upperStep - lowerStep);
  const shapedFraction = applyContinuumPitchShape(intervalFraction, inputRuntime);
  return lowerStep + (upperStep - lowerStep) * shapedFraction;
}

function continuumLiveFrameInfo(keys, hex) {
  const frame = keys._frameForSoundingHex?.(hex) ?? keys._activeFrame?.() ?? null;
  const geometryMode =
    keys._geometryModeForSoundingHex?.(hex) ??
    (frame?.strategy === "reinterpret_surface_from_target" ? "stable_surface" : "moveable_surface");
  const transpositionCents = Number(frame?.transpositionCents ?? 0) || 0;
  return { frame, geometryMode, transpositionCents };
}

function liveScaleDegreeIndex(keys, reducedStep, frame, geometryMode) {
  if (geometryMode === "moveable_surface") return reducedStep;
  if (typeof keys._labelDegreeFromFrame === "function") {
    return keys._labelDegreeFromFrame(reducedStep, frame);
  }
  return reducedStep;
}

function liveCentsForIntegerScaleStep(keys, scale, equivInterval, step, hex) {
  const scaleLength = Math.max(1, scale.length || 1);
  const octs = Math.floor(step / scaleLength);
  const reduced = ((step % scaleLength) + scaleLength) % scaleLength;
  const { frame, geometryMode, transpositionCents } = continuumLiveFrameInfo(keys, hex);
  const centsIndex = liveScaleDegreeIndex(keys, reduced, frame, geometryMode);
  return octs * equivInterval + (scale[centsIndex] ?? 0) + transpositionCents;
}

function liveCentsForFloatingScaleStep(keys, scale, equivInterval, stepFloat, hex) {
  const lowerStep = Math.floor(stepFloat);
  const frac = stepFloat - lowerStep;
  const lowerCents = liveCentsForIntegerScaleStep(keys, scale, equivInterval, lowerStep, hex);
  if (frac === 0) return lowerCents;
  const upperCents = liveCentsForIntegerScaleStep(keys, scale, equivInterval, lowerStep + 1, hex);
  return lowerCents + (upperCents - lowerCents) * frac;
}

function liveFloatingScaleStepForCents(keys, scale, equivInterval, pitchCents, hex) {
  const { transpositionCents } = continuumLiveFrameInfo(keys, hex);
  return floatingScaleStepForCents(scale, equivInterval, pitchCents - transpositionCents);
}

function floatingScaleStepForCents(scale, equivInterval, pitchCents) {
  const scaleLength = Math.max(1, scale.length || 1);
  const octs = Math.floor(pitchCents / equivInterval);
  let reduced = pitchCents - octs * equivInterval;
  if (reduced >= equivInterval) reduced -= equivInterval;
  if (reduced < 0) reduced += equivInterval;

  for (let i = 0; i < scaleLength - 1; i++) {
    const lower = scale[i];
    const upper = scale[i + 1];
    if (reduced >= lower && reduced <= upper) {
      const span = upper - lower || 1;
      const frac = (reduced - lower) / span;
      return octs * scaleLength + i + frac;
    }
  }

  const lastIndex = scaleLength - 1;
  const lower = scale[lastIndex] ?? 0;
  const upper = equivInterval;
  const span = upper - lower || 1;
  const frac = (reduced - lower) / span;
  return octs * scaleLength + lastIndex + frac;
}

export function computeContinuumPitchBendCents(keys, entry, channel, value14, value21 = null) {
  if (!entry?.hex || entry.hex.release) return null;
  const bend14 = keys._normalizePitchBend14(value14);
  const bend21 = Number.isFinite(value21)
    ? normalizePitchBend21(value21)
    : Number.isFinite(keys._hakenMpeBend21ByChannel?.get(channel))
      ? normalizePitchBend21(keys._hakenMpeBend21ByChannel.get(channel))
      : null;
  const continuumStepFollowingMode =
    keys.inputRuntime.layoutMode !== "sequential" &&
    keys.inputRuntime.target === "hex_layout" &&
    !!entry.hex.coords;
  const anchor14 =
    entry.hex._continuumPitchAnchor14 != null
      ? keys._normalizePitchBend14(entry.hex._continuumPitchAnchor14)
      : keys.inputRuntime.target === "scale" && entry.hex._scaleModeBendAnchor14 != null
        ? keys._normalizePitchBend14(entry.hex._scaleModeBendAnchor14)
        : 8192;
  const anchor21 =
    entry.hex._continuumPitchAnchor21 != null
      ? normalizePitchBend21(entry.hex._continuumPitchAnchor21)
      : keys.inputRuntime.target === "scale" && entry.hex._scaleModeBendAnchor21 != null
        ? normalizePitchBend21(entry.hex._scaleModeBendAnchor21)
        : 1048576;
  let norm = bend21 != null ? (bend21 - anchor21) / 1048576 : (bend14 - anchor14) / 8192;
  const baseCents = entry.hex._baseCents ?? entry.baseCents ?? entry.hex.cents;
  const runtime = keys._effectiveScaleRuntimeForFrame?.(keys._frameForSoundingHex?.(entry.hex)) ?? {
    scale: keys.tuning.scale,
    equivInterval: keys.tuning.equivInterval ?? 1200,
  };
  const runtimeScale = runtime.scale ?? keys.tuning.scale;
  const runtimeEquivInterval = runtime.equivInterval ?? keys.tuning.equivInterval ?? 1200;

  if (continuumStepFollowingMode && entry.hex.coords) {
    const [, , currentSteps] = keys.hexCoordsToCents(entry.hex.coords);
    const baseSteps = Number.isFinite(entry.hex._continuumPitchAnchorSteps)
      ? entry.hex._continuumPitchAnchorSteps
      : Number.isFinite(entry.hex._rasterOnsetSteps)
        ? entry.hex._rasterOnsetSteps
        : currentSteps;
    const degreeSpan = Math.max(0, Number(keys.inputRuntime.scaleBendRange ?? 48) || 0);
    const stepOffset = norm * degreeSpan;
    const shapedSteps = keys.inputRuntime.hakenShapeXGlideToRaster
      ? applyContinuumRasterPitchShape(
          baseSteps + stepOffset,
          keys.inputRuntime,
          runtimeScale.length,
        )
      : baseSteps + applyContinuumPitchShape(stepOffset, keys.inputRuntime);
    return liveCentsForFloatingScaleStep(
      keys,
      runtimeScale,
      runtimeEquivInterval,
      shapedSteps,
      entry.hex,
    );
  }

  if (keys.inputRuntime.target === "scale") {
    const rangeCents = 100 * (keys.inputRuntime.scaleBendRange ?? 48);
    const anchorCents = entry.hex._continuumPitchAnchorCents ?? baseCents;
    const targetCents = anchorCents + norm * rangeCents;
    const floatSteps = liveFloatingScaleStepForCents(
      keys,
      runtimeScale,
      runtimeEquivInterval,
      targetCents,
      entry.hex,
    );
    const shapedSteps = applyContinuumRasterPitchShape(
      floatSteps,
      keys.inputRuntime,
      runtimeScale.length,
    );
    return liveCentsForFloatingScaleStep(
      keys,
      runtimeScale,
      runtimeEquivInterval,
      shapedSteps,
      entry.hex,
    );
  }

  const rangeCents = 100 * (keys.inputRuntime.scaleBendRange ?? 48);
  return baseCents + norm * rangeCents;
}

export function applyMpePitchBend(entry, channel, value14, value21 = null) {
  if (!entry?.hex || entry.hex.release) return;
  const bend14 = this._normalizePitchBend14(value14);
  const bend21 = Number.isFinite(value21)
    ? normalizePitchBend21(value21)
    : Number.isFinite(this._hakenMpeBend21ByChannel?.get(channel))
      ? normalizePitchBend21(this._hakenMpeBend21ByChannel.get(channel))
      : null;
  this._mpeInputBendByChannel.set(channel, bend14);
  // MIDI with Incoming Tuning: the bend is part of the incoming pitch,
  // measured from the note itself rather than from the key it is shown on.
  if (this.inputRuntime.incomingTuning && Number.isFinite(entry.hex._incomingNoteHz)) {
    const norm = bend21 != null ? (bend21 - 1048576) / 1048576 : (bend14 - 8192) / 8192;
    const rangeCents = suppressesMpePitchBend(this.inputRuntime)
      ? 0
      : this.inputRuntime.mpeInput
        ? 100 * (this.inputRuntime.scaleBendRange ?? 48)
        : channelBendRangeCents(this.inputRuntime);
    const bentCents = incomingBentCents(this, entry.hex, norm, rangeCents);
    if (bentCents != null) {
      entry.baseCents = entry.hex._baseCents ?? entry.hex.cents;
      applyInputBend(this, entry.hex, bentCents, { value14: bend14, value21: bend21, mpe: true });
      return;
    }
  }
  if (suppressesMpePitchBend(this.inputRuntime)) {
    const baseCents = entry.hex._baseCents ?? entry.baseCents ?? entry.hex.cents;
    entry.baseCents = baseCents;
    applyInputBend(this, entry.hex, baseCents, { value14: 8192, mpe: true });
    return;
  }
  const hakenXGlideMode = resolveHakenXGlideMode(this.inputRuntime);
  const isContinuumMpe = this.controller?.id === "hakenaudio" && this.inputRuntime.mpeInput;
  const continuumRasterMode =
    isContinuumMpe &&
    (hakenXGlideMode === "raster_to_notes" || !!entry.hex._continuumRasterPendingExitHandoff);
  if (continuumRasterMode) {
    // Suppress early raster crossings, keeping the attack on its tuned degree.
    // Pedal handoffs for already sounding notes follow their own crossing rule.
    if (!entry.hex._continuumRasterPendingHandoff && !entry.hex._continuumRasterPendingExitHandoff &&
        Date.now() < entry.hex._rasterAttackSuppressionUntil) return;
    if (this.inputRuntime.bypassBend || this._bendBypassGlides?.has(entry.hex)) {
      applyInputBend(this, entry.hex,
        computeContinuumPitchBendCents(this, entry, channel, bend14, bend21),
        { value14: bend14, value21: bend21, mpe: true });
      return;
    }
    this._hakenRasterBend(entry, channel, bend14, this.inputRuntime.target === "scale");
    return;
  }
  const continuumPitchBendingMode = isContinuumMpe && hakenXGlideMode === "pitch_bending";
  const baseCents = entry.hex._baseCents ?? entry.baseCents ?? entry.hex.cents;
  const genericMpeRangeCents = channelBendRangeCents(this.inputRuntime);
  // MIDI to Nearest Scale Degree (and Snap): the attack took the key nearest
  // its bent pitch, so the bend moves the note from the bend it began with.
  const scaleAnchored = this.inputRuntime.target === "scale" && entry.hex._scaleModeBendAnchor14 != null;
  const anchorNorm = !scaleAnchored ? 0 : entry.hex._scaleModeBendAnchor21 != null
    ? (normalizePitchBend21(entry.hex._scaleModeBendAnchor21) - 1048576) / 1048576
    : (this._normalizePitchBend14(entry.hex._scaleModeBendAnchor14) - 8192) / 8192;
  const bentCents = continuumPitchBendingMode
    ? computeContinuumPitchBendCents(this, entry, channel, bend14, bend21)
    : baseCents +
      ((bend21 != null ? (bend21 - 1048576) / 1048576 : (bend14 - 8192) / 8192) - anchorNorm) *
        genericMpeRangeCents;
  entry.baseCents = baseCents;
  applyInputBend(this, entry.hex, bentCents, { value14: bend14, value21: bend21, mpe: true });
}

export function activeHexesForInputChannel(channel) {
  const entry = this.state.activeMidiByChannel.get(channel);
  if (!entry) return [];
  if (entry.hexes?.size) {
    return [...entry.hexes].filter((hex) => hex && !hex.release);
  }
  return entry.hex && !entry.hex.release ? [entry.hex] : [];
}

export function currentWheelPitchStateForHex(hex) {
  if (this.inputRuntime.bypassBend) return { value14: 8192, cents: hex?._baseCents ?? hex?.cents };
  if (!hex || this.inputRuntime.mpeInput || this._wheelValue14 === 8192) return null;
  if (!this.inputRuntime.wheelToRecent) {
    const baseCents = hex._baseCents ?? hex.cents ?? 0;
    return {
      value14: this._wheelValue14,
      cents: baseCents + this._wheelBend,
    };
  }
  const { bentCents } = this._resolveRecencyWheelTarget(hex, this._wheelValue14);
  return {
    value14: this._wheelValue14,
    cents: this._wheelHandoffGlides?.has(hex) ? hex.cents : bentCents,
  };
}

export function syncTransferredWheelBend(hex) {
  const state = this._currentWheelPitchStateForHex(hex);
  if (!state) return false;
  return synchronizeTransferredPitchBend(hex, state);
}

export function syncTransferredWheelBends() {
  if (this.inputRuntime.mpeInput || this._wheelValue14 === 8192) return;
  const syncedSources = new Set();
  for (const hex of this._allActiveHexes()) {
    const sourceHex = hex?._transferredSource ?? hex;
    if (!sourceHex?._transferProxy || syncedSources.has(sourceHex)) continue;
    syncedSources.add(sourceHex);
    this._syncTransferredWheelBend(sourceHex);
  }
}

// Pressure and bend messages send the controller state on every message, but
// CC values change far less often: reuse the filtered object until they do.
// Frozen, because every engine receives the same object.
function forwardedCCValues(keys) {
  const map = keys._controllerCCValues;
  const version = keys._controllerCCVersion ?? 0;
  const controllerId = keys.controller?.id;
  const flipCC = keys.settings.hakenaudio_glide_flip_cc;
  const cached = keys._forwardedCCCache;
  if (cached && cached.map === map && cached.version === version &&
      cached.controllerId === controllerId && cached.flipCC === flipCC) return cached.values;
  const values = Object.freeze(Object.fromEntries(
    [...map].filter(([cc]) => allowsForwardedCC(cc, controllerId, flipCC)),
  ));
  keys._forwardedCCCache = { map, version, controllerId, flipCC, values };
  return values;
}

export function getControllerState() {
  const runtime = this.inputRuntime ?? {};
  // Replay the raw wheel only where the live wheel sends it (passthroughPitchBend):
  // a shared standard wheel. Most Recent Note and per-channel bends retune notes.
  const rawWheel = !usesPerChannelPitchBend(runtime) && !runtime.wheelToRecent;
  const pitchBend14 = !rawWheel ? undefined
    : runtime.bypassBend ? 8192 : this._audibleWheelValue14 ?? this._wheelValue14;
  return {
    ccValues: forwardedCCValues(this),
    // Per-note pressure (MPE, per-channel expression, Channel Pressure →
    // Most Recent Note) belongs to each voice; a shared value would overwrite
    // every sounding voice when the state is reapplied.
    channelPressure: usesGlobalChannelPressure(this.inputRuntime) ? this._channelPressureValue : undefined,
    pitchBend14,
    // A Scala-interval wheel retunes MTS notes, so MTS takes no raw bend.
    mtsRawWheel: rawWheelOwnsMts(runtime),
  };
}

export function pushControllerStateToSynth() {
  if (this.synth?.rememberControllerState) {
    this.synth.rememberControllerState(this._getControllerState());
  }
  if (this.synth?.applyControllerState) {
    if (this.settings.mpe_eagan_modwheel_brightness) {
      this.synth.applyControllerState(this._getControllerState(), {
        eaganModwheelBrightness: true,
      });
    } else this.synth.applyControllerState(this._getControllerState());
  }
}

export function rememberControllerStateInSynth() {
  if (this.synth?.rememberControllerState) {
    this.synth.rememberControllerState(this._getControllerState());
  }
}

export function handleWheelBend(val14) {
  for (const [hex] of this._wheelHandoffGlides) {
    if (
      hex !== this.recencyStack.front ||
      hex.release ||
      !this.inputRuntime.wheelPortamento ||
      !this.inputRuntime.wheelToRecent ||
      usesPerChannelPitchBend(this.inputRuntime)
    )
      this._wheelHandoffGlides.delete(hex);
  }
  this._wheelValue14 = val14;
  if (!this.inputRuntime.wheelToRecent) {
    const norm = (val14 - 8192) / 8192;
    const rangeCents = this.inputRuntime.wheelUsesInterval
      ? scalaToCents(this.inputRuntime.wheelRange ?? "28/27")
      : (this.inputRuntime.wheelSemitones ?? 2) * 100;
    const offsetCents = norm * rangeCents;
    this._wheelBend = offsetCents;
    for (const hex of this._allActiveHexes()) {
      applyInputBend(this, hex, (hex._baseCents ?? hex.cents) + offsetCents,
        { standard: true, value14: val14 });
    }
    this._syncTransferredWheelBends();
    return;
  }

  const target = this.recencyStack.front;
  if (!target) return;

  if (this._wheelTarget !== target) {
    this._wheelTarget = target;
  }
  const { baseCents, bentCents } = this._resolveRecencyWheelTarget(target, val14);
  this._wheelBaseCents = baseCents;
  this._wheelBend = bentCents - baseCents;
  const glide = this._wheelHandoffGlides.get(target);
  if (this.inputRuntime.bypassBend || this._bendBypassGlides?.has(target)) {
    applyInputBend(this, target, bentCents, { value14: val14 });
    return;
  }
  if (glide) {
    const now = performance.now();
    const remaining = glide.startAt + glide.duration - now;
    if (remaining > 0) {
      // Advance the old trajectory before retargeting, preserving continuity.
      // Keep the original deadline: wheel traffic must not prolong the handoff.
      const phaseStart = wheelHandoffPhase(glide, now);
      const current = wheelHandoffPitch(glide, now);
      target.retune(current, true);
      Object.assign(glide, {
        from: current,
        to: bentCents,
        startAt: now,
        duration: remaining,
        phaseStart,
      });
      this._syncTransferredWheelBend(target);
      this._kickRetuneGlides();
      return;
    }
    this._wheelHandoffGlides.delete(target);
  }
  applyInputBend(this, target, bentCents, { value14: val14 });
  this._syncTransferredWheelBend(target);
}

export function handleIncomingWheelBend(val14) {
  this._wheelInputValue14 = val14;
  this._handleWheelBend(val14);
}

export function applyWheelInputNow(val14) {
  this._handleWheelBend(val14);
}

// Ends bypass glides; the audible wheel snaps to the physical one.
export function resetAudibleWheelState() {
  this._bendBypassWheelGlide = null;
  this._bendBypassGlides?.clear();
  this._audibleWheelValue14 = this.inputRuntime.bypassBend ? 8192 : this._wheelValue14;
}

export function resolveRecencyWheelTarget(target, val14 = this._wheelValue14) {
  const baseCents = target?._baseCents ?? target?.cents ?? 0;
  const norm = (val14 - 8192) / 8192;

  const rangeCents = scalaToCents(this.inputRuntime.wheelRange ?? "28/27");
  return { baseCents, bentCents: baseCents + norm * rangeCents };
}

export function applyCurrentWheelToHex(hex) {
  if (!hex || this._wheelValue14 === 8192) return;
  // Most Recent Note bends only the front note, through its own path.
  if (this.inputRuntime.wheelToRecent) return;
  const baseCents = hex._baseCents ?? hex.cents;
  applyInputBend(this, hex, baseCents + this._wheelBend, { standard: true, value14: this._wheelValue14 });
}

export function reapplyCurrentWheelBend() {
  if (this.inputRuntime.mpeInput) return;
  if (this._wheelValue14 === 8192) return;
  if (this.inputRuntime.wheelToRecent) {
    this._wheelTarget = null;
    this._wheelBaseCents = null;
  }
  this._handleWheelBend(this._wheelValue14);
}

export function retuneHexFromBase(hex, baseCents, bendOnly = false) {
  if (!hex?.retune || hex.release) return;
  hex._baseCents = baseCents;
  if (
    usesPerChannelPitchBend(this.inputRuntime) &&
    hex._inputChannel != null
  ) {
    const channel = hex._inputChannel;
    // Channel Per Row can hold several notes. Only the channel's current
    // voice owns the shared entry; retune other notes on their own base.
    const current = this.state.activeMidiByChannel.get(channel);
    const entry = current?.hex === hex ? current : { hex, baseCents };
    entry.baseCents = baseCents;
    this._applyMpePitchBend(entry, channel, this._mpeInputBendByChannel.get(channel) ?? 8192);
    return;
  }
  if (!this._bendBypassGlides?.has(hex)) hex.retune(baseCents, bendOnly);
}

export function queueRetuneGlide(hex, targetBase, bendOnly = false) {
  if (!hex?.retune || hex.release) return;
  // An incoming-tuning note keeps its incoming pitch when the tuning of its
  // key changes.
  if (Number.isFinite(hex._incomingNoteHz)) return;
  const currentBase = this._retuneGlides.get(hex)?.currentBase ?? hex._baseCents ?? hex.cents;
  this._retuneGlides.set(hex, { currentBase, targetBase, bendOnly });
}

function hasPendingGlides(keys) {
  return (
    keys._retuneGlides.size > 0 ||
    keys._wheelHandoffGlides.size > 0 ||
    !!keys._bendBypassWheelGlide ||
    !!keys._bendBypassGlides?.size
  );
}

export function kickRetuneGlides() {
  if (!hasPendingGlides(this)) return;
  if (this._retuneGlideTimer == null) {
    this._retuneGlideLastTime = performance.now() - RETUNE_GLIDE_TICK_MS;
    this._retuneGlideTimer = setTimeout(this._tickRetuneGlides, 0);
  }
}

// Wheel handoffs end on the note's current base plus the wheel bend, so a
// tuning glide during a handoff moves where it lands instead of cutting it short.
function tickWheelHandoffs(keys, now) {
  let pending = false;
  for (const [hex, glide] of keys._wheelHandoffGlides) {
    if (
      !hex?.retune ||
      hex.release ||
      hex !== keys._wheelTarget ||
      !keys.inputRuntime.wheelPortamento ||
      usesPerChannelPitchBend(keys.inputRuntime) ||
      !keys.inputRuntime.wheelToRecent
    ) {
      keys._wheelHandoffGlides.delete(hex);
      continue;
    }
    glide.to = keys._resolveRecencyWheelTarget(hex, keys._wheelValue14).bentCents;
    const fraction = Math.min(1, Math.max(0, (now - glide.startAt) / glide.duration));
    hex.retune(wheelHandoffPitch(glide, now), true);
    keys._syncTransferredWheelBend(hex);
    if (fraction === 1) keys._wheelHandoffGlides.delete(hex);
    else pending = true;
  }
  return pending;
}

export function tickRetuneGlides() {
  this._retuneGlideTimer = null;
  if (!hasPendingGlides(this)) {
    this._retuneGlideLastTime = 0;
    return;
  }

  const now = performance.now();
  const dt = this._retuneGlideLastTime
    ? Math.min(Math.max(now - this._retuneGlideLastTime, 1), 50)
    : RETUNE_GLIDE_TICK_MS;
  this._retuneGlideLastTime = now;

  let hasPending = tickBypassWheel(this, now);
  let hasBaseGlide = false;
  for (const [hex, glide] of this._retuneGlides) {
    if (!hex?.retune || hex.release) {
      this._retuneGlides.delete(hex);
      continue;
    }
    hasBaseGlide = true;
    const factor = 1 - Math.exp(-dt / RETUNE_GLIDE_TAU_MS);
    const desiredStep = (glide.targetBase - glide.currentBase) * factor;
    const maxStep = (RETUNE_GLIDE_MAX_CENTS_PER_SEC * dt) / 1000;
    const step = Math.sign(desiredStep) * Math.min(Math.abs(desiredStep), maxStep);
    let nextBase = glide.currentBase + step;
    if (Math.abs(glide.targetBase - nextBase) < RETUNE_GLIDE_SNAP_CENTS) {
      nextBase = glide.targetBase;
    } else {
      hasPending = true;
    }
    glide.currentBase = nextBase;
    // A wheel handoff owns this note's sounding pitch; it follows the new base below.
    if (this._wheelHandoffGlides.has(hex)) hex._baseCents = nextBase;
    else this._retuneHexFromBase(hex, nextBase, glide.bendOnly);
    if (nextBase === glide.targetBase) this._retuneGlides.delete(hex);
  }

  if (hasBaseGlide) this._refreshSoundingHexNeighbors();
  if (hasBaseGlide && !this.inputRuntime.mpeInput && this._wheelValue14 !== 8192) {
    this._reapplyCurrentWheelBend();
  }
  hasPending = tickWheelHandoffs(this, now) || hasPending;
  // Compose expression offsets only after this tick's base tuning is current.
  hasPending = tickBendBypassGlides(this, now) || hasPending;

  if (hasPending || this._retuneGlides.size > 0 || this._wheelHandoffGlides.size > 0) {
    this._retuneGlideTimer = setTimeout(this._tickRetuneGlides, RETUNE_GLIDE_TICK_MS);
  } else {
    this._retuneGlideLastTime = 0;
  }
}

export function reapplyCurrentInputBends() {
  if (this.inputRuntime.mpeInput) {
    for (const [channel, entry] of this.state.activeMidiByChannel) {
      if (!entry || entry.hex.release) continue;
      this._applyMpePitchBend(entry, channel, this._mpeInputBendByChannel.get(channel) ?? 8192);
    }
    return;
  }
  if (usesPerChannelPitchBend(this.inputRuntime)) {
    for (const [channel] of this.state.activeMidiByChannel) {
      const bend14 = this._mpeInputBendByChannel.get(channel) ?? 8192;
      for (const hex of this._activeHexesForInputChannel(channel)) {
        this._applyMpePitchBend({ hex, baseCents: hex._baseCents ?? hex.cents }, channel, bend14);
      }
    }
    return;
  }
  this._reapplyCurrentWheelBend();
}

export function refreshSoundingHexNeighbors() {
  const refresh = (hex) => {
    // The note's own frame, as for its pitch.
    const pitchAtCoords =
      typeof this._liveCentsForHex === "function"
        ? this._liveCentsForHex(hex)
        : this.hexCoordsToCents(hex.coords);
    const [, , , , , centsPrev, centsNext] = pitchAtCoords;
    hex.cents_prev = centsPrev;
    hex.cents_next = centsNext;
  };
  for (const hex of this._allSoundingHexes()) refresh(hex);
}

export function updateWheelTarget(smoothReturn = false) {
  if (usesPerChannelPitchBend(this.inputRuntime)) {
    this._wheelTarget = null;
    this._wheelBaseCents = null;
    return;
  }

  const newFront = this.recencyStack.front;
  if (newFront === this._wheelTarget) return;

  this._wheelHandoffGlides.clear();

  this._wheelTarget = newFront;

  if (newFront) {
    this._wheelBaseCents = newFront._baseCents ?? newFront.cents;
    if (this.inputRuntime.wheelToRecent) {
      const { baseCents, bentCents } = this._resolveRecencyWheelTarget(
        newFront,
        this._wheelValue14,
      );
      this._wheelBaseCents = baseCents;
      this._wheelBend = bentCents - baseCents;
      const duration = Math.max(
        0,
        Math.min(500, Number(this.inputRuntime.wheelPortamentoTime ?? 60)),
      );
      if (
        smoothReturn &&
        !this.inputRuntime.bypassBend &&
        this.inputRuntime.wheelPortamento &&
        duration > 0 &&
        newFront?.retune &&
        newFront.cents !== bentCents
      ) {
        this._wheelHandoffGlides.set(newFront, {
          from: newFront.cents,
          to: bentCents,
          startAt: performance.now(),
          duration,
        });
        this._kickRetuneGlides();
      } else if (!newFront._wheelPrimedBeforeNoteOn || newFront.cents !== bentCents) {
        applyInputBend(this, newFront, bentCents, { value14: this._wheelValue14 });
      }
    } else if (
      this._wheelBend !== 0 &&
      !newFront._wheelPrimedBeforeNoteOn
    ) {
      applyInputBend(this, newFront, this._wheelBaseCents + this._wheelBend, { value14: this._wheelValue14 });
    }
  } else {
    this._wheelBaseCents = null;
  }
}
