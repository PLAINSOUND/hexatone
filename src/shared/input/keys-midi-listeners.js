// This module owns WebMidi listener binding and low-level incoming MIDI event
// handling for Keys. It wires controller detection, note/expression listeners,
// and controller-specific behaviors such as LinnStrument UF X glide. It does
// not own harmonic frame derivation or canvas rendering directly.

import { countAudioTestEvent, measureMidiInput, withMidiAttackTiming } from "../audio/runtime-diagnostics.js";
import Point from "../keyboard/point.js";
import { applyInputBend } from "./bend-bypass.js";
import { exquisBendBypassControl } from "./exquis-control-bindings.js";
import { ignoresIncomingPitchBend, usesPerChannelPitchBend } from "./expression-routing.js";
import { calibrateLumatoneFoot, routeLumatoneTimbre } from "./lumatone-timbre.js";
import { allowsPerformanceCC } from "../midi/performance-cc-policy.js";
import { WebMidi } from "../midi/webmidi-runtime.js";
import { notes } from "./played-notes.js";
import { detectController, getAnchorNote, getControllerById } from "../controllers/registry.js";
import { debugEnabled, debugLog } from "../../debug/logging.js";
import { nativeMidiInput, subscribeMidiInput } from "../midi/midi-input-dispatcher.js";
import { allowsContinuumPerformanceCC } from "../controllers/continuum-cc-policy.js";
import { withMidiJitterInput } from "../../debug/midi-jitter.js";
import { midiPedalHeld, midiPedalId, releaseMidiPedals, setMidiPedal } from "../keyboard/sustain-runtime.js";
import { pressureHandoffOwns } from "./pressure-handoff.js";
import {
  appendPersistedMidiRestoreDiagnostic,
  isMidiRestoreDiagnosticsEnabled,
} from "../../debug/midi-restore-diagnostics.js";

const MIDI_INPUT_EVENT_NAMES = [
  "noteon",
  "noteoff",
  "keyaftertouch",
  "controlchange",
  "channelaftertouch",
  "pitchbend",
  "sysex",
];
const MIDI_INPUT_REQUIRED_EVENT_NAMES = ["noteon", "noteoff", "controlchange", "pitchbend"];
const LINNSTRUMENT_UF_X_OUTLIER_THRESHOLD = 10;
const LINNSTRUMENT_UF_X_CONFIRM_TOLERANCE = 4;
const LINNSTRUMENT_UF_LOW_PRESSURE_THRESHOLD = 40;
const LINNSTRUMENT_UF_MID_PRESSURE_THRESHOLD = 50;
const LINNSTRUMENT_UF_VERY_LOW_PRESSURE_THRESHOLD = 20;
const LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT = 25;
const LINNSTRUMENT_UF_X_INPUT_SMOOTHING_DEFAULT = 80;
const LINNSTRUMENT_UF_RELEASE_HOLD_THRESHOLD = 14;
const LINNSTRUMENT_UF_RELEASE_HOLD_ARM_THRESHOLD = 20;
const LINNSTRUMENT_UF_ONSET_RAMP_BASE_MS = 40;
const LINNSTRUMENT_UF_ONSET_RAMP_MAX_MS = 180;
const HAKEN_IGNORED_TEST_CCS = new Set([111, 114, 117, 118]);
const HAKEN_MPE_PLUS_CENTER_21 = 1048576;
const EXQUIS_MTS_BEND_SMOOTHING_TAU_MS = 15;

function recordMidiRestoreDiagnostic(entry = {}) {
  if (!isMidiRestoreDiagnosticsEnabled()) return;
  appendPersistedMidiRestoreDiagnostic({
    atMs: performance.now(),
    ...entry,
  });
}

function safePortField(port, field) {
  try {
    return port?.[field] ?? null;
  } catch {
    return null;
  }
}

function inputHasListener(input, eventName) {
  if (!input || typeof input.hasListener !== "function") return false;
  try {
    return !!input.hasListener(eventName);
  } catch {
    return false;
  }
}

function hasRequiredMidiInputListeners(input) {
  const subscription = this?._midiInputSubscription;
  if (subscription && input === this.midiin_data) {
    return subscription.isActive() && nativeMidiInput(input) === subscription.native;
  }
  return MIDI_INPUT_REQUIRED_EVENT_NAMES.every((eventName) => inputHasListener(input, eventName));
}

function isHakenMpePlusInputActive() {
  return (
    (this.controller?.id === "hakenaudio" ||
      this.settings?.midiin_controller_override === "hakenaudio") &&
    this.inputRuntime?.mpeInput
  );
}

function consumeHakenMpePlusLsb(channel) {
  const raw = this._hakenMpePlusLsbByChannel.get(channel);
  this._hakenMpePlusLsbByChannel.delete(channel);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(127, raw));
}

function isLinnstrumentUfInputActive() {
  return (
    this.controller?.id === "linnstrument" &&
    this.inputRuntime.target !== "scale" &&
    this.inputRuntime.layoutMode === "controller_geometry"
  );
}

function shouldSmoothExquisMtsBend() {
  const controllerId = this.controller?.id || this.settings?.midiin_controller_override;
  return (
    controllerId === "exquis" &&
    this.inputRuntime?.mpeInput &&
    this.settings?.output_mts &&
    (this.settings?.midi_mapping === "MTS1" || this.settings?.midi_mapping === "MTS2")
  );
}

function smoothExquisMtsBend(channel, raw14) {
  const bend = Math.max(0, Math.min(16383, Number(raw14) || 0));
  if (!shouldSmoothExquisMtsBend.call(this)) return bend;

  const now = performance.now();
  const state = this._mpeInputBendSmoothingByChannel.get(channel);
  if (!state) {
    const seeded = this._mpeInputBendByChannel.get(channel) ?? 8192;
    const alpha = 1 - Math.exp(-1);
    const smoothed = seeded + alpha * (bend - seeded);
    const rounded = Math.max(0, Math.min(16383, Math.round(smoothed)));
    this._mpeInputBendSmoothingByChannel.set(channel, {
      raw: bend,
      smoothed: rounded,
      time: now,
    });
    return rounded;
  }

  const dt = Math.max(0, now - state.time);
  const alpha = 1 - Math.exp(-dt / EXQUIS_MTS_BEND_SMOOTHING_TAU_MS);
  const smoothed = state.smoothed + alpha * (bend - state.smoothed);
  const rounded = Math.max(0, Math.min(16383, Math.round(smoothed)));
  this._mpeInputBendSmoothingByChannel.set(channel, {
    raw: bend,
    smoothed: rounded,
    time: now,
  });
  return rounded;
}

function linnstrumentUfGlideExponent(shapeSetting) {
  const shape = Math.max(0, Math.min(100, Number(shapeSetting) || 0));
  return shape / 100;
}

function linnstrumentUfGlideCurve(deviation, shapeSetting) {
  const t = Math.max(0, Math.min(1, Math.abs(deviation)));
  const shape = linnstrumentUfGlideExponent(shapeSetting);
  if (shape <= 0) return deviation;

  // 0 = fully linear across the pad, 1 = long centre hold with a short
  // boundary transition into the neighboring pad's shared seam pitch.
  const holdWidth = 0.82 * Math.pow(shape, 1.35);
  if (t <= holdWidth) return 0;

  const transition = (t - holdWidth) / Math.max(0.001, 1 - holdWidth);
  const transitionShape = 1 - 0.35 * shape;
  const curved = Math.pow(Math.max(0, Math.min(1, transition)), Math.max(0.25, transitionShape));
  return Math.sign(deviation) * curved;
}

function linnstrumentUfRowNeighborCents(channel, col, fallbackCents) {
  const currentCoords = this._modulatedControllerCoords(
    this.controllerMap?.get(`${channel}.${col}`) ?? null,
  );
  const lookupCents = (targetCol, direction) => {
    const coords = this._modulatedControllerCoords(
      this.controllerMap?.get(`${channel}.${targetCol}`) ?? null,
    );
    if (coords) {
      const [cents] = this.hexCoordsToCents(coords);
      return cents;
    }

    // UF edge glide should continue one notional column beyond the hardware
    // surface so the outer pads can bend toward the adjacent off-grid pitch.
    if (currentCoords) {
      const [cents] = this.hexCoordsToCents(
        new Point(currentCoords.x + direction, currentCoords.y),
      );
      return cents;
    }

    return fallbackCents;
  };
  return {
    prev: lookupCents(col - 1, -1),
    next: lookupCents(col + 1, 1),
  };
}

function linnstrumentUfSurfaceWidth(cols) {
  // Hardware testing on LinnStrument 128 shows the active X span across 16 pads
  // is about 2727, while the docs' 4265 figure matches the 25-pad surface.
  return cols <= 16 ? 2727 : 4265;
}

function linnstrumentUfXFilterThresholds(
  pressure = 127,
  reductionSetting = LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT,
) {
  const strength = Math.max(0, Math.min(100, Number(reductionSetting) || 0));
  if (strength === 0) return null;

  let base;
  let strict;
  let permissive;
  if (pressure <= LINNSTRUMENT_UF_VERY_LOW_PRESSURE_THRESHOLD) {
    base = { outlierThreshold: 5, confirmTolerance: 0, confirmCount: 3 };
    strict = { outlierThreshold: 3, confirmTolerance: 0, confirmCount: 4 };
    permissive = { outlierThreshold: 9, confirmTolerance: 2, confirmCount: 2 };
  } else if (pressure <= LINNSTRUMENT_UF_LOW_PRESSURE_THRESHOLD) {
    base = { outlierThreshold: 6, confirmTolerance: 1, confirmCount: 2 };
    strict = { outlierThreshold: 4, confirmTolerance: 0, confirmCount: 3 };
    permissive = { outlierThreshold: 10, confirmTolerance: 3, confirmCount: 1 };
  } else if (pressure <= LINNSTRUMENT_UF_MID_PRESSURE_THRESHOLD) {
    base = { outlierThreshold: 8, confirmTolerance: 3, confirmCount: 2 };
    strict = { outlierThreshold: 5, confirmTolerance: 1, confirmCount: 3 };
    permissive = { outlierThreshold: 13, confirmTolerance: 5, confirmCount: 1 };
  } else {
    base = {
      outlierThreshold: LINNSTRUMENT_UF_X_OUTLIER_THRESHOLD,
      confirmTolerance: LINNSTRUMENT_UF_X_CONFIRM_TOLERANCE,
      confirmCount: 2,
    };
    strict = { outlierThreshold: 7, confirmTolerance: 2, confirmCount: 2 };
    permissive = { outlierThreshold: 15, confirmTolerance: 6, confirmCount: 1 };
  }

  if (strength === LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT) return base;

  const blend =
    strength > LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT
      ? (strength - LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT) /
        LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT
      : (LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT - strength) /
        LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT;
  const target = strength > LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT ? strict : permissive;
  const lerp = (start, end) => start + (end - start) * blend;

  return {
    outlierThreshold: Math.max(1, Math.round(lerp(base.outlierThreshold, target.outlierThreshold))),
    confirmTolerance: Math.max(0, Math.round(lerp(base.confirmTolerance, target.confirmTolerance))),
    confirmCount: Math.max(1, Math.round(lerp(base.confirmCount, target.confirmCount))),
  };
}

function filterLinnstrumentUfX14(key, x14, pressure = 127) {
  const state = this._linnUfXFilterState.get(key);
  const thresholds = linnstrumentUfXFilterThresholds(
    pressure,
    this.settings.linnstrument_x_spike_reduction ?? LINNSTRUMENT_UF_SPIKE_REDUCTION_DEFAULT,
  );
  if (!state || !thresholds) {
    this._linnUfXFilterState.set(key, { filtered: x14, pending: null, pendingCount: 0 });
    return x14;
  }
  return filterLinnstrumentSpike(state, x14, thresholds);
}

// Both input formats confirm outliers at full 14-bit resolution.
function filterLinnstrumentSpike(state, x14, { outlierThreshold, confirmTolerance, confirmCount }) {
  if (Math.abs(x14 - state.filtered) <= outlierThreshold) {
    state.filtered = x14;
    state.pending = null;
    state.pendingCount = 0;
    return x14;
  }

  if (state.pending != null && Math.abs(x14 - state.pending) <= confirmTolerance) {
    state.pending = x14;
    state.pendingCount += 1;
    if (state.pendingCount >= confirmCount) {
      state.filtered = x14;
      state.pending = null;
      state.pendingCount = 0;
      return x14;
    }
    return null;
  }

  state.pending = x14;
  state.pendingCount = 1;
  return null;
}

// Keep the candidate on the active voice so the last release discards it.
// A fresh pre-bend always passes immediately, even on a reused row.
function filterLinnstrumentWheel(keys, channel, value) {
  const strength = Number(keys.settings.linnstrument_x_spike_reduction ?? 0);
  const perChannel = usesPerChannelPitchBend(keys.inputRuntime);
  const voice = perChannel ? keys.state.activeMidiByChannel.get(channel)?.hex
    : keys.state.activeMidi.values().next().value;
  if (!voice) return value;
  if (!strength || value === 8192) {
    voice._wheelSpike = null;
    return value;
  }
  const previous = perChannel ? keys._mpeInputBendByChannel.get(channel) : keys._wheelValue14;
  if (voice._wheelSpike?.filtered !== (previous ?? 8192)) {
    voice._wheelSpike = { filtered: previous ?? 8192, pending: null, pendingCount: 0 };
  }
  const state = voice._wheelSpike;
  // At 25, 512 wheel units span one semitone at ±16. A second sample
  // continuing a fast slide confirms it even if it has moved much farther.
  const threshold = 25600 / (25 + strength);
  const continuing = state.pending != null &&
    (value - state.pending) * (state.pending - state.filtered) > 0;
  return filterLinnstrumentSpike(state, value, {
    outlierThreshold: threshold, confirmTolerance: continuing ? Infinity : threshold, confirmCount: 2,
  });
}

function shouldHoldLinnstrumentUfReleasePitch(key, pressure = 127) {
  let state = this._linnUfXReleaseState.get(key);
  if (!state) {
    state = { lastPressure: pressure, peakPressure: pressure };
    this._linnUfXReleaseState.set(key, state);
    return false;
  }

  state.peakPressure = Math.max(state.peakPressure, pressure);
  const descending = pressure < state.lastPressure;
  state.lastPressure = pressure;

  return (
    state.peakPressure >= LINNSTRUMENT_UF_RELEASE_HOLD_ARM_THRESHOLD &&
    pressure <= LINNSTRUMENT_UF_RELEASE_HOLD_THRESHOLD &&
    descending
  );
}

function smoothLinnstrumentUfX14(key, x14, pressure = 127) {
  const strength = Math.max(
    0,
    Math.min(
      100,
      Number(this.settings.linnstrument_x_input_smoothing) ||
        LINNSTRUMENT_UF_X_INPUT_SMOOTHING_DEFAULT,
    ),
  );
  if (strength === 0) {
    this._linnUfXSmoothingState.set(key, { smoothed: x14 });
    return x14;
  }

  const state = this._linnUfXSmoothingState.get(key);
  if (!state) {
    this._linnUfXSmoothingState.set(key, { smoothed: x14 });
    return x14;
  }

  const pressureNorm = Math.max(0, Math.min(1, pressure / 127));
  const strengthNorm = strength / 100;
  const shapedStrength = Math.pow(strengthNorm, 1.8);
  const baseAlpha = 1 - 0.96 * shapedStrength;
  const pressureBoost = 0.18 * pressureNorm;
  const alpha = Math.max(0.04, Math.min(1, baseAlpha + pressureBoost));
  state.smoothed += (x14 - state.smoothed) * alpha;
  return Math.round(state.smoothed);
}

// Onset damping. The first accepted X position sets the attack pitch in full,
// so a note starts where the finger lands. During the ramp after note-on, later
// movement away from that start is scaled down to hide early X jitter.
function linnstrumentUfOnsetBlend(key) {
  const smoothingStrength = Math.max(
    0,
    Math.min(
      100,
      Number(this.settings.linnstrument_x_input_smoothing) ||
        LINNSTRUMENT_UF_X_INPUT_SMOOTHING_DEFAULT,
    ),
  );
  if (smoothingStrength <= 0) return 1;

  const state = this._linnUfXOnsetState.get(key);
  const startedAt = state?.startedAtMs ?? performance.now();
  if (!state) {
    this._linnUfXOnsetState.set(key, { startedAtMs: startedAt });
  }

  const smoothingNorm = smoothingStrength / 100;
  const rampMs =
    LINNSTRUMENT_UF_ONSET_RAMP_BASE_MS +
    smoothingNorm * (LINNSTRUMENT_UF_ONSET_RAMP_MAX_MS - LINNSTRUMENT_UF_ONSET_RAMP_BASE_MS);
  const elapsedMs = Math.max(0, performance.now() - startedAt);
  return Math.max(0, Math.min(1, elapsedMs / rampMs));
}

function applyLinnstrumentUfXBend(channel, col, msb, lsb) {
  const key = `${channel}.${col}`;
  const x14 = (msb << 7) | lsb;
  this._linnUfXCurrent.set(key, x14);
  const note_played = col + 128 * (channel - 1);
  const hex = this.state.activeMidi.get(note_played);
  const pressure = Math.max(0, Math.min(127, Number(hex?._lastAftertouch) || 0));
  if (shouldHoldLinnstrumentUfReleasePitch.call(this, key, pressure)) return;
  const filteredX14 = filterLinnstrumentUfX14.call(this, key, x14, pressure);
  if (filteredX14 == null) return;
  const smoothedX14 = smoothLinnstrumentUfX14.call(this, key, filteredX14, pressure);
  if ((this.settings.linnstrument_pitch_bend_mode || "off") !== "follow_scale_geometry") {
    return;
  }
  if (hex && !hex.release && hex.retune) {
    const appliedState = this._linnUfXAppliedState.get(key);
    if (appliedState?.smoothed === smoothedX14) {
      applyInputBend(this, hex, appliedState.targetCents);
      return;
    }

    const cols = this.controller?.defaultCols ?? 16;
    const surfaceWidth = linnstrumentUfSurfaceWidth(cols);
    const colWidth = surfaceWidth / cols;
    const cellCentre = (col - 0.5) * colWidth;
    const deviation = Math.max(-1, Math.min(1, (smoothedX14 - cellCentre) / (colWidth / 2)));
    const shape = this.settings.linnstrument_pitch_bend_shape ?? 50;
    const curved = linnstrumentUfGlideCurve(deviation, shape);
    const baseCents = hex._baseCents ?? hex.cents;
    const neighbors = linnstrumentUfRowNeighborCents.call(this, channel, col, baseCents);
    let fingerCents = baseCents;
    if (curved < 0) {
      fingerCents = baseCents + curved * (baseCents - neighbors.prev) * 0.5;
    } else if (curved > 0) {
      fingerCents = baseCents + curved * (neighbors.next - baseCents) * 0.5;
    }
    const onset = this._linnUfXOnsetState.get(key);
    let targetCents = fingerCents;
    if (onset && !Number.isFinite(onset.attackCents)) {
      onset.attackCents = fingerCents;
    } else if (Number.isFinite(onset?.attackCents)) {
      const blend = linnstrumentUfOnsetBlend.call(this, key);
      targetCents = onset.attackCents + (fingerCents - onset.attackCents) * blend;
    }
    this._linnUfXAppliedState.set(key, {
      smoothed: smoothedX14,
      targetCents,
    });
    applyInputBend(this, hex, targetCents);
  }
}

// With row glide on, a 2D note waits for its first X position so it starts at
// the finger's pitch. The LinnStrument sends X about 4 ms after note-on; a
// note whose X has not come within this window starts at the pad centre.
const LINNSTRUMENT_UF_ATTACK_WAIT_MS = 15;

function waitsForLinnstrumentUfAttackX() {
  return (
    isLinnstrumentUfInputActive.call(this) &&
    (this.settings.linnstrument_pitch_bend_mode || "off") === "follow_scale_geometry"
  );
}

function startLinnstrumentUfPendingNote(key) {
  const pending = this._linnUfPendingOn?.get(key);
  if (!pending) return;
  this._linnUfPendingOn.delete(key);
  clearTimeout(pending.timer);
  withMidiAttackTiming(pending.event.timestamp, () => this.midinoteOn(pending.event));
  if (pending.pressure != null) {
    const hex = this.state.activeMidi.get(pending.notePlayed);
    if (hex) this._applyPolyAftertouch(hex, pending.pressure);
  }
}

// Drops notes still waiting for their first X (input teardown, PANIC).
export function cancelLinnstrumentUfPendingNotes(keys) {
  for (const pending of keys._linnUfPendingOn?.values() ?? []) clearTimeout(pending.timer);
  keys._linnUfPendingOn?.clear();
}

function maybeApplyLinnstrumentUfX(channel, col) {
  const key = `${channel}.${col}`;
  const msb = this._linnUfXMsb.get(key);
  const lsb = this._linnUfXLsb.get(key);

  if (this._linnUfXInitPending.has(key)) {
    if (msb === undefined || lsb === undefined) return;
    this._linnUfXInitPending.delete(key);
    startLinnstrumentUfPendingNote.call(this, key);
    applyLinnstrumentUfXBend.call(this, channel, col, msb, lsb);
    return;
  }

  const current = this._linnUfXCurrent.get(key) ?? 0;
  const effectiveMsb = msb ?? (current >> 7) & 0x7f;
  const effectiveLsb = lsb ?? current & 0x7f;
  applyLinnstrumentUfXBend.call(this, channel, col, effectiveMsb, effectiveLsb);
}

export function rebuildControllerMap() {
  if (!this.midiin_data && this.settings.midiin_device === "OFF") {
    this.controller = null;
    this.controllerMap = null;
    this._controllerMapImpactKey = null;
    return true;
  }

  const mapKey = JSON.stringify({
    deviceName: this.midiin_data?.name ?? null,
    override: this.settings.midiin_controller_override || "auto",
    passthrough: !!this.settings.midi_passthrough,
    anchorNote: this.settings.midiin_anchor_note,
    anchorChannel: this.settings.midiin_anchor_channel,
    virtualAnchorX: this.settings.controller_virtual_anchor_x ?? null,
    virtualAnchorY: this.settings.controller_virtual_anchor_y ?? null,
    tonalplexusMode: this.settings.tonalplexus_input_mode,
    exquisOrientation: this.settings.exquis_orientation,
    mappingTarget: this.inputRuntime?.target,
    rSteps: this.settings.rSteps,
    drSteps: this.settings.drSteps,
    centerHexOffsetX: this.settings.centerHexOffset?.x,
    centerHexOffsetY: this.settings.centerHexOffset?.y,
  });
  if (this._controllerMapImpactKey === mapKey) return false;
  this._controllerMapImpactKey = mapKey;

  const overrideId = this.settings.midiin_controller_override || "auto";
  const deviceName = this.midiin_data?.name?.toLowerCase() ?? "";
  const entry =
    overrideId !== "auto" ? getControllerById(overrideId) : detectController(deviceName);

  if (!entry) {
    this.controller = null;
    this.controllerMap = null;
    return true;
  }

  this.controller = entry;
  if (typeof entry.buildMap !== "function") {
    this.controllerMap = null;
    return true;
  }

  const isSequential = this.settings.midi_passthrough;
  const useGeometryMap = !isSequential || !entry.multiChannel;

  if (!useGeometryMap) {
    this.controllerMap = null;
    return true;
  }

  let anchorNote;
  let anchorChannel;

  if (entry.multiChannel) {
    const constraints = entry.learnConstraints;
    anchorNote = this.settings.midiin_anchor_note ?? entry.anchorDefault;
    anchorChannel = this.settings.midiin_anchor_channel ?? entry.anchorChannelDefault;

    if (constraints?.noteRange) {
      const { min, max } = constraints.noteRange;
      if (anchorNote == null || anchorNote < min || anchorNote > max) {
        anchorNote = entry.anchorDefault ?? 26;
      }
    }
    if (!entry.supportsVirtualAnchor && constraints?.channelRange) {
      const { min, max } = constraints.channelRange;
      if (anchorChannel == null || anchorChannel < min || anchorChannel > max) {
        anchorChannel = entry.anchorChannelDefault ?? 3;
      }
    }
  } else {
    anchorNote = getAnchorNote(entry, this.settings);
    anchorChannel = 1;
  }

  const rawOffsets = entry.multiChannel
    ? entry.buildMap(anchorNote, anchorChannel, entry.defaultCols)
    : entry.buildMap(
        anchorNote,
        anchorChannel,
        this.settings.rSteps,
        this.settings.drSteps,
        this.settings.midi_passthrough || this.inputRuntime?.target === "scale"
          ? 90
          : this.settings.exquis_orientation,
      );
  const anchorAddress = entry.multiChannel
    ? {
        channel: anchorChannel ?? entry.anchorChannelDefault ?? 1,
        note: anchorNote ?? entry.anchorDefault ?? 26,
      }
    : {
        channel: 1,
        note: anchorNote ?? entry.anchorDefault ?? 60,
      };
  const virtualAnchorCoords =
    Number.isFinite(this.settings.controller_virtual_anchor_x) &&
    Number.isFinite(this.settings.controller_virtual_anchor_y)
      ? new Point(
          this.settings.controller_virtual_anchor_x,
          this.settings.controller_virtual_anchor_y,
        )
      : null;
  const actualAnchorCoords =
    rawOffsets.get(`${anchorAddress.channel}.${anchorAddress.note}`) ?? null;
  const virtualDx =
    virtualAnchorCoords && actualAnchorCoords ? virtualAnchorCoords.x - actualAnchorCoords.x : 0;
  const virtualDy =
    virtualAnchorCoords && actualAnchorCoords ? virtualAnchorCoords.y - actualAnchorCoords.y : 0;
  const ox = this.settings.centerHexOffset.x;
  const oy = this.settings.centerHexOffset.y;
  this.controllerMap = new Map();
  for (const [key, { x, y }] of rawOffsets) {
    this.controllerMap.set(key, new Point(x + virtualDx + ox, y + virtualDy + oy));
  }
  return true;
}

// Persist only the last CC1 in a burst. Teardown and pagehide retain the
// originating device even if the selected input changes before the timer fires.
function rememberModwheel(input, source, value) {
  if (!input._pendingModwheel) {
    const flush = () => {
      const pending = input._pendingModwheel;
      if (!pending) return;
      clearTimeout(pending.timer);
      window.removeEventListener("pagehide", flush);
      input._pendingModwheel = null;
      try {
        sessionStorage.setItem("midiin_modwheel_value", String(pending.value));
        sessionStorage.setItem("midiin_modwheel_source", pending.source);
      } catch { /* Live MIDI also works without storage. */ }
    };
    input._pendingModwheel = { flush, timer: setTimeout(flush, 200) };
    window.addEventListener("pagehide", flush);
  }
  input._pendingModwheel.source = source;
  input._pendingModwheel.value = value;
}

export function teardownMidiInput() {
  this._pendingModwheel?.flush();
  this._midiInputGeneration = (this._midiInputGeneration ?? 0) + 1;
  const subscription = this._midiInputSubscription;
  this._midiInputSubscription = null;
  if (subscription) {
    subscription();
  } else if (this.midiin_data) {
    for (const eventName of MIDI_INPUT_EVENT_NAMES) {
      try {
        this.midiin_data.removeListener(eventName);
      } catch {
        // WebMidi.disable() may already have torn down this input's internal
        // listener tables. Cleanup should remain best-effort.
      }
    }
  }
  this.midiin_data = null;
  this.controller = null;
  this.controllerMap = null;
  this._controllerMapImpactKey = null;
  this._linnUfXLsb = new Map();
  this._linnUfXMsb = new Map();
  this._linnUfXCurrent = new Map();
  this._linnUfXFilterState = new Map();
  this._linnUfXAppliedState = new Map();
  this._linnUfXInitPending = new Set();
  cancelLinnstrumentUfPendingNotes(this);
  // The glide-flip pedal of a gone input cannot send its release.
  if (this.inputRuntime) this.inputRuntime.hakenPedalGlideFlip = false;
}

export function syncControllerAutoColors() {
  if (
    this.controller?.id === "lumatone" &&
    this.settings.lumatone_led_sync &&
    this._canAutoSendLumatoneColors?.()
  ) {
    // App decides whether the driver still needs its layout before colours.
    if (typeof this.requestLumatoneAutoSync === "function") this.requestLumatoneAutoSync(this);
    else this.autoSyncLumatoneLEDs?.();
  }
  if (
    this.controller?.id === "exquis" &&
    this.settings.exquis_led_sync &&
    this._canAutoSendExquisColors?.()
  ) {
    this.syncExquisLEDs();
  }
  if (
    this.controller?.id === "linnstrument" &&
    this.settings.linnstrument_led_sync &&
    this._canAutoSendLinnstrumentColors?.()
  ) {
    this.syncLinnstrumentLEDs();
  }
}

export function rebindMidiInput(options = {}) {
  const syncColors = options.syncColors !== false;
  recordMidiRestoreDiagnostic({
    type: "input-rebind",
    detail: safePortField(this.midiin_data, "id") ?? safePortField(this.settings, "midiin_device"),
  });
  teardownMidiInput.call(this);
  setupMidiInput.call(this);
  if (syncColors) syncControllerAutoColors.call(this);
}

export function ensureMidiInputBinding(options = {}) {
  const force = options?.force === true;
  const selectedId = this.settings?.midiin_device;
  if (!selectedId || selectedId === "OFF") return false;
  recordMidiRestoreDiagnostic({
    type: "input-ensure",
    detail: force ? "force" : "normal",
  });
  let selectedInput = null;
  try {
    selectedInput = WebMidi.getInputById(selectedId);
  } catch {
    selectedInput = null;
  }
  if (!selectedInput) return false;
  const selectedChanged = selectedInput !== this.midiin_data;
  const missingListeners = !hasRequiredMidiInputListeners.call(this, selectedInput);
  if (!force && !selectedChanged && !missingListeners) return true;
  recordMidiRestoreDiagnostic({
    type: "input-ensure-rebind",
    detail: force ? "force" : selectedChanged ? "selected-changed" : "missing-listeners",
  });
  rebindMidiInput.call(this, { syncColors: false });
  return hasRequiredMidiInputListeners.call(this, this.midiin_data);
}

export function setupMidiInput() {
  const generation = this._midiInputGeneration ?? 0;
  //console.log('[Keys] MIDI init — device:', JSON.stringify(this.settings.midiin_device), 'passthrough:', this.settings.midi_passthrough);
  if (this.settings.midiin_device !== "OFF") {
    // get the MIDI noteons and noteoffs to play the internal sounds

    try {
      this.midiin_data = WebMidi.getInputById(this.settings.midiin_device);
    } catch {
      this.midiin_data = null;
    }
    if (this.midiin_data && typeof this.midiin_data.addListener !== "function") {
      this.midiin_data = null;
    }
    if (!this.midiin_data) {
    } else {
      // this.midiin_data exists

      // Each listener is timed when audio latency measurement is on. Handlers
      // are collected first, then attached through the raw dispatcher (one
      // native listener, no WebMidi.js parsing) or, without a native port, as
      // WebMidi.js listeners.
      const handlers = {};
      const listenMidi = (type, kind, handler) => {
        handlers[type] = (e) => measureMidiInput(kind, e.timestamp, () => {
          return handler(e);
        });
      };

      this._midiLearnCallback = null; // set by setMidiLearnMode()
      this._midiLearnCcCallback = null; // set by setMidiCcLearnMode()

      listenMidi("noteon", "noteOn", (e) => {
        withMidiJitterInput(
          "noteOnIn",
          { channel: e.message.channel, note: e.note.number, value: e.note.rawAttack },
          () => {
            // MIDI learn: capture the next note-on as the new anchor, don't play it.
            if (this._midiLearnCallback) {
              // Pass both note number and channel so multi-channel controllers
              // (e.g. Lumatone) can identify which block/channel the anchor is on.
              this._midiLearnCallback(e.note.number, e.message.channel);
              this._midiLearnCallback = null;
              return;
            }
            if (this.settings?.sequenceOnlyPlayback) return;
            if (debugEnabled("MIDImonitoring")) debugLog("MIDImonitoring", "noteon", {
              channel: e.message.channel,
              note: e.note.number,
              velocity: e.note.rawAttack,
            });
            // The canvas and browser gesture handlers own audio activation.
            // Keep MIDI note-on ordered with note-off even while they prepare audio.
            if (generation !== (this._midiInputGeneration ?? 0)) return;
            if (isLinnstrumentUfInputActive.call(this)) {
              const key = `${e.message.channel}.${e.note.number}`;
              this._linnUfXLsb.delete(key);
              this._linnUfXMsb.delete(key);
              this._linnUfXCurrent.delete(key);
              this._linnUfXFilterState.delete(key);
              this._linnUfXAppliedState.delete(key);
              this._linnUfXSmoothingState.delete(key);
              this._linnUfXOnsetState.delete(key);
              this._linnUfXReleaseState.delete(key);
              this._linnUfXOnsetState.set(key, { startedAtMs: performance.now() });
              this._linnUfXInitPending.add(key);
              startLinnstrumentUfPendingNote.call(this, key);
              if (e.note.rawAttack > 0 && waitsForLinnstrumentUfAttackX.call(this)) {
                this._linnUfPendingOn ??= new Map();
                this._linnUfPendingOn.set(key, {
                  event: e,
                  notePlayed: e.note.number + 128 * (e.message.channel - 1),
                  pressure: null,
                  timer: setTimeout(() => {
                    if (generation !== (this._midiInputGeneration ?? 0)) return;
                    startLinnstrumentUfPendingNote.call(this, key);
                  }, LINNSTRUMENT_UF_ATTACK_WAIT_MS),
                });
                notes.played.unshift(e.note.number + 128 * (e.message.channel - 1));
                return;
              }
            }
            if (e.note.rawAttack > 0) withMidiAttackTiming(e.timestamp, () => this.midinoteOn(e));
            else this.midinoteOn(e);
            notes.played.unshift(e.note.number + 128 * (e.message.channel - 1));
          },
        );
      });

      listenMidi("noteoff", "noteOff", (e) => {
        withMidiJitterInput(
          "noteOffIn",
          { channel: e.message.channel, note: e.note.number, value: e.note.rawRelease },
          () => {
            if (this.settings?.sequenceOnlyPlayback) return;
            if (debugEnabled("MIDImonitoring")) debugLog("MIDImonitoring", "noteoff", {
              channel: e.message.channel,
              note: e.note.number,
              velocity: e.note.rawRelease,
            });
            // A tap released before its first X still sounds, then ends.
            startLinnstrumentUfPendingNote.call(this, `${e.message.channel}.${e.note.number}`);
            this.midinoteOff(e);
            if (isLinnstrumentUfInputActive.call(this)) {
              const key = `${e.message.channel}.${e.note.number}`;
              this._linnUfXLsb.delete(key);
              this._linnUfXMsb.delete(key);
              this._linnUfXCurrent.delete(key);
              this._linnUfXFilterState.delete(key);
              this._linnUfXAppliedState.delete(key);
              this._linnUfXSmoothingState.delete(key);
              this._linnUfXOnsetState.delete(key);
              this._linnUfXReleaseState.delete(key);
              this._linnUfXInitPending.delete(key);
            }
            // Remove this note's latest entry from the played-notes list.
            const index = notes.played.lastIndexOf(e.note.number + 128 * (e.message.channel - 1));
            if (index >= 0) notes.played.splice(index, 1);
          },
        );
      });

      listenMidi("keyaftertouch", "polyPressure", (e) => {
        countAudioTestEvent("midiPressureMessages");
        withMidiJitterInput(
          "keyAftertouchIn",
          {
            channel: e.message.channel,
            note: e.message.dataBytes[0],
            value: e.message.dataBytes[1],
          },
          () => {
            if (debugEnabled("MIDImonitoring")) debugLog("MIDImonitoring", "keyaftertouch", {
              channel: e.message.channel,
              note: e.message.dataBytes[0],
              value: e.message.dataBytes[1],
            });
            // Polyphonic aftertouch for built-in synth — find the matching active hex
            // by matching note + channel encoding, then ramp its gain smoothly
            const pending = this._linnUfPendingOn?.get(
              `${e.message.channel}.${e.message.dataBytes[0]}`,
            );
            if (pending) {
              pending.pressure = e.message.dataBytes[1];
              return;
            }
            const note_played = e.message.dataBytes[0] + 128 * (e.message.channel - 1);
            const hex = this.state.activeMidi.get(note_played);
            this._applyPolyAftertouch(hex, e.message.dataBytes[1]);
          },
        );
      });

      // Universal CC listener — runs for all output modes.
      // 1. Passes all CCs through to the configured output channel(s).
      // 2. Consumes CC64/66/67 (sustain/sostenuto/soft) internally AND forwards.
      // 3. Consumes CC120/121/123 (all-sound-off/reset/all-notes-off) internally.
      // 4. Routes CC1/CC11 (modwheel/expression) to all active hexes (global broadcast).
      // 5. Routes CC74 (brightness) to the front-of-recency-stack hex (non-MPE mode).
      //    In MPE input mode (Step 3.5) CC74 will be routed per-channel instead.
      // LinnStrument User Firmware Mode: 14-bit X data buffer.
      // Key: `ch.col`, value: pending MSB/LSB halves awaiting pairing.
      // The docs describe CC 0-25 + 32-57, but some observed hardware streams
      // have arrived as 1-25 + 33-57 and/or LSB-first, so accept both.
      this._linnUfXLsb = new Map();
      this._linnUfXMsb = new Map();
      this._linnUfXCurrent = new Map(); // latest x14 per "ch.col" — snapshot at note-on for zero-point
      this._linnUfXFilterState = new Map(); // outlier-confirmation state per "ch.col"
      this._linnUfXAppliedState = new Map(); // last accepted smoothed X and retune target per "ch.col"
      this._linnUfXSmoothingState = new Map(); // accepted X smoothing state per "ch.col"
      this._linnUfXOnsetState = new Map(); // note-on timing for smoothing-aware attack quantization
      this._linnUfXReleaseState = new Map(); // low-pressure release tracking to avoid snap-back before note-off
      this._linnUfXInitPending = new Set();
      listenMidi("controlchange", "cc", (e) => {
        if (e.message.dataBytes[0] === 74) countAudioTestEvent("midiTimbreMessages");
        withMidiJitterInput(
          "ccIn",
          { channel: e.message.channel, cc: e.message.dataBytes[0], value: e.message.dataBytes[1] },
          () => {
            let cc = e.message.dataBytes[0];
            let value = e.message.dataBytes[1];
            const linnstrumentUfInputActive = isLinnstrumentUfInputActive.call(this);
            const hakenMpePlusInputActive = isHakenMpePlusInputActive.call(this);
            if (this.controller?.id === "hakenaudio" && HAKEN_IGNORED_TEST_CCS.has(cc)) return;
            if (this._midiLearnCcCallback) {
              // A pedal held before learning started still ends with its release.
              const heldPedal = midiPedalId(this.settings.midiin_device, e.message.channel, cc);
              if (value < 64 && midiPedalHeld(this, heldPedal)) {
                this._passthroughCC(64, value);
                setMidiPedal(this, false, heldPedal);
              }
              this._midiLearnCcCallback(cc, e.message.channel, value);
              this._midiLearnCcCallback = null;
              return;
            }
            if (this.controller?.id === "exquis") {
              const bypass = exquisBendBypassControl(cc, value);
              if (bypass != null) {
                if (!!this.inputRuntime.bypassBend !== bypass) {
                  // Apply immediately; App then persists the same checkbox state.
                  this.updateInputRuntime({ ...this.inputRuntime, bypassBend: bypass },
                    { midiin_bend_bypass: bypass });
                  this.onBendBypassChange?.(bypass);
                }
                return; // A host binding, not Bank Select LSB for output synths.
              }
            }
            if (
              this.controller?.id === "hakenaudio" &&
              this.inputRuntime?.mpeInput &&
              Number.isFinite(this.settings.hakenaudio_glide_flip_cc) &&
              this.settings.hakenaudio_glide_flip_cc >= 0 &&
              cc === this.settings.hakenaudio_glide_flip_cc
            ) {
              this._setHakenPedalGlideFlip?.(value >= 64);
              return;
            }
            // A pedal pressed before its channel left the MPE zone still releases.
            if (
              this.inputRuntime.mpeInput &&
              !this._acceptsMpeInputChannel(e.message.channel, { includeManager: true }) &&
              !(value < 64 && midiPedalHeld(this, midiPedalId(this.settings.midiin_device, e.message.channel, cc)))
            )
              return;
            if (debugEnabled("MIDImonitoring")) debugLog("MIDImonitoring", "controlchange", { channel: e.message.channel, cc, value });

            // Translate Exquis sustain before both output forwarding and
            // local consumption. Finger Y (CC74) stays per-note unless assigned.
            const sentCC = cc;
            if (this.controller?.id === "exquis") {
              if (cc === (this.settings.exquis_sustain_cc ?? 33)) cc = 64;
            }
            // A pedal bound to the SUSTAIN latch toggles the latch through its
            // binding instead: it neither sustains nor reaches the outputs. A
            // pedal already held when it was bound still ends natively.
            const pedalId = midiPedalId(this.settings.midiin_device, e.message.channel, sentCC);
            if (cc === 64 && !midiPedalHeld(this, pedalId) &&
                this.latchTakesPedal?.(this.settings.midiin_device, e.message.channel, sentCC)) return;

            if (hakenMpePlusInputActive && cc === 87) {
              this._hakenMpePlusLsbByChannel.set(e.message.channel, value);
              return;
            }
            // Learning and the locally consumed Raster/Bend pedal run above
            // this gate. All other Continuum engine reports stop here.
            if (
              this.controller?.id === "hakenaudio" &&
              !allowsContinuumPerformanceCC(cc, this.settings.hakenaudio_glide_flip_cc)
            )
              return;

            // ── LinnStrument User Firmware Mode X data ────────────────────────
            // CC 0-25 / 1-25 = X MSB, CC 32-57 / 33-57 = X LSB.
            // Combine to 14-bit value (0-4265 across the full pad width).
            if (linnstrumentUfInputActive) {
              const isDocumentedMsb = cc >= 0 && cc <= 25;
              const isDocumentedLsb = cc >= 32 && cc <= 57;

              if (isDocumentedLsb) {
                const col = cc - 32;
                const key = `${e.message.channel}.${col}`;
                this._linnUfXLsb.set(key, value);
                maybeApplyLinnstrumentUfX.call(this, e.message.channel, col);
                return;
              } else if (isDocumentedMsb) {
                const col = cc;
                const key = `${e.message.channel}.${col}`;
                this._linnUfXMsb.set(key, value);
                maybeApplyLinnstrumentUfX.call(this, e.message.channel, col);
                return;
              }
            }

            if (this.controller?.id === "lumatone") {
              if (cc === 4) value = calibrateLumatoneFoot(value);
              cc = routeLumatoneTimbre(this, cc, value);
              if (cc == null) return;
            }

            if (cc === 121) {
              this._controllerCCValues.clear();
              for (const resetCC of [1, 11, 64, 66, 67, 74]) {
                this._controllerCCValues.set(resetCC, 0);
              }
              this._controllerCCVersion = (this._controllerCCVersion ?? 0) + 1;
            } else if (allowsPerformanceCC(cc)) {
              this._controllerCCValues.set(cc, value);
              this._controllerCCVersion = (this._controllerCCVersion ?? 0) + 1;
            }

            // ── Passthrough to all active outputs ─────────────────────────────
            // CC74 is not forwarded in MTS mode — no meaningful mapping exists.
            const isMTSOutput =
              this.settings.midi_mapping === "MTS1" || this.settings.midi_mapping === "MTS2";
            if (!(cc === 74 && isMTSOutput)) this._passthroughCC(cc, value);

            // ── Internal consumption ──────────────────────────────────────────
            if (cc >= 65 && cc <= 89 && linnstrumentUfInputActive) {
              // LinnStrument User Firmware Mode Y data:
              // CC 65-89 = per-cell Y position, ch=row(1-8), cc-64=col(1-25).
              // This range overlaps sostenuto/soft pedal CCs — must be checked
              // first so those generic handlers don't swallow LinnStrument Y messages.
              const col = cc - 64; // 1-indexed column
              const note_played = col + 128 * (e.message.channel - 1);
              const hex = this.state.activeMidi.get(note_played);
              this._applyTimbreCC74(hex, value); // Y → timbre/slide
            } else if (cc === 64) {
              // Sustain pedal: down from 64, as on a switch pedal. A
              // continuous pedal's small release values count as up.
              setMidiPedal(this, value >= 64, pedalId);
            } else if (cc === 66) {
              // Sostenuto — stub; full implementation in a later step
            } else if (cc === 67) {
              // Soft pedal — stub; full implementation in a later step
            } else if (cc === 120 || cc === 123) {
              // All Sound Off / All Notes Off
              this.allnotesOff();
            } else if (cc === 121) {
              // Reset All Controllers: this channel's pedals are up.
              releaseMidiPedals(this, midiPedalId(this.settings.midiin_device, e.message.channel, ""));
            } else if (cc === 1) {
              // Mod Wheel is zone-wide for every controller. Optional Eagan
              // Brightness mirroring is handled independently by passthroughCC.
              if (this.settings.midiin_device && this.settings.midiin_device !== "OFF") {
                rememberModwheel(this, this.settings.midiin_device, value);
              }
              // External MIDI/MPE outputs received CC1 once through
              // _passthroughCC above. Local synthesis receives one synth-level
              // update, never one update per sounding note.
              countAudioTestEvent("zoneModwheelUpdates");
              this.synth?.applyZoneModwheel?.(value);
              this.onModWheelChange?.(value);
            } else if (cc === 11) {
              // Expression — broadcast to all active hexes (zone-wide)
              for (const hex of this._allActiveHexes()) {
                if (hex.expression) hex.expression(value);
              }
            } else if (cc === 74) {
              // CC74 (timbre/slide): always routed to active hexes (sample synth filter,
              // MPE voice expression, etc.) regardless of output mode.
              // Passthrough to MTS output is suppressed above — no meaningful MTS mapping.
              if (this.inputRuntime.mpeInput) {
                const hasHakenMpePlusLsb =
                  hakenMpePlusInputActive && this._hakenMpePlusLsbByChannel.has(e.message.channel);
                const value14 = hasHakenMpePlusLsb
                  ? ((value & 0x7f) << 7) | consumeHakenMpePlusLsb.call(this, e.message.channel)
                  : null;
                if (value14 != null) this._hakenMpeCC7414ByChannel.set(e.message.channel, value14);
                this._mpeInputCC74ByChannel.set(e.message.channel, {
                  value,
                  value14,
                  time: Date.now(),
                });
                // Per-channel expression mode: CC74 targets the latest sounding note
                // on the input channel (MPE voice, or LinnStrument row in channel-per-row mode).
                const entry = this.state.activeMidiByChannel.get(e.message.channel);
                if (entry && !entry.hex.release) this._applyTimbreCC74(entry.hex, value, value14);
              } else if (this.inputRuntime.perChannelExpression) {
                for (const hex of this._activeHexesForInputChannel(e.message.channel)) {
                  this._applyTimbreCC74(hex, value);
                }
              } else {
                // Non-MPE: brightness to front of recency stack (global target).
                const front = this.recencyStack.front;
                if (front) this._applyTimbreCC74(front, value);
              }
            }

            this._rememberControllerStateInSynth();
          },
        );
      });

      // Universal channel-pressure (aftertouch) listener.
      listenMidi("channelaftertouch", "channelPressure", (e) => {
        countAudioTestEvent("midiPressureMessages");
        withMidiJitterInput(
          "channelAftertouchIn",
          { channel: e.message.channel, value: e.message.dataBytes[0] },
          () => {
            const value = e.message.dataBytes[0];
            if (this.inputRuntime.mpeInput && !this._acceptsMpeInputChannel(e.message.channel))
              return;
            if (debugEnabled("MIDImonitoring")) debugLog("MIDImonitoring", "channelaftertouch", { channel: e.message.channel, value });
            const hakenMpePlusInputActive = isHakenMpePlusInputActive.call(this);
            const hasHakenMpePlusLsb =
              hakenMpePlusInputActive && this._hakenMpePlusLsbByChannel.has(e.message.channel);
            const value14 = hasHakenMpePlusLsb
              ? ((value & 0x7f) << 7) | consumeHakenMpePlusLsb.call(this, e.message.channel)
              : null;

            if (this.inputRuntime.mpeInput) {
              if (value14 != null)
                this._hakenMpePressure14ByChannel.set(e.message.channel, value14);
              this._mpeInputAftertouchByChannel.set(e.message.channel, {
                value,
                value14,
                time: Date.now(),
              });
              // Per-channel expression mode: channel pressure targets the latest sounding
              // note on the input channel.
              // We've resolved which note it belongs to, so route as polyphonic aftertouch
              // (hex.aftertouch) rather than channel pressure (hex.pressure) — this lets
              // MTS output send 0xAn poly-AT with the correct carrier note number.
              const entry = this.state.activeMidiByChannel.get(e.message.channel);
              if (entry && !entry.hex.release) {
                this._applyPolyAftertouch(entry.hex, value, value14);
              }
              return;
            }

            if (this.inputRuntime.perChannelExpression) {
              for (const hex of this._activeHexesForInputChannel(e.message.channel)) {
                this._applyPolyAftertouch(hex, value);
              }
              return;
            }

            if (this.inputRuntime.pressureMode === "recency") {
              // Channel Pressure → Most Recent Note: only the newest note takes
              // the pressure, as that note's own aftertouch (built-in sounds'
              // Pressure, poly or per-channel pressure on MIDI outputs). Older
              // notes keep the value they had, so rearticulating a note revoices
              // the chord. No raw channel pressure reaches MIDI outputs.
              // The next attack starts from the pressure held now.
              this._recentPressureValue = value;
              // A note exposed by a release fades there on its own.
              const front = this.recencyStack.front;
              if (front && !front.release && !pressureHandoffOwns(this, front)) this._applyPolyAftertouch(front, value);
            } else {
              // Every note: raw channel pressure to MIDI outputs, and to each note.
              // Only this route owns the shared pressure the synth reapplies.
              this._channelPressureValue = value;
              this._passthroughChannelPressure(value);
              for (const hex of this._allActiveHexes()) {
                if (hex.pressure) hex.pressure(value);
              }
            }

            this._rememberControllerStateInSynth();
          },
        );
      });

      if (
        this.settings.output_mts &&
        this.settings.midi_device !== "OFF" &&
        this.settings.midi_channel >= 0
      ) {
        // forward other MIDI data through to output (only when MTS is enabled)
        this.midiout_data = WebMidi.getOutputById(this.settings.midi_device);

        // CC, channel pressure, pitch bend, and poly pressure are all handled
        // by the universal listeners above. Poly pressure resolves the active
        // hex and reaches MidiHex.aftertouch(), which owns remapping it onto the
        // allocated MTS carrier note. A second raw keyaftertouch listener here
        // used to send the same remapped packet twice.
      } // end if (output_mts)
      // Detect controller geometry and build a direct coordinate lookup map.
      if (!this.coordResolver.stepsTable) this.coordResolver.buildStepsTable();
      rebuildControllerMap.call(this);

      // Universal pitch-wheel listener — runs for ALL midi_mapping modes.
      listenMidi("pitchbend", "pitchBend", (e) => {
        countAudioTestEvent("midiPitchBendMessages");
        if (ignoresIncomingPitchBend(this.controller, this.inputRuntime)) return;
        withMidiJitterInput(
          "pitchbendIn",
          {
            channel: e.message.channel,
            value: e.message.dataBytes[0] + e.message.dataBytes[1] * 128,
          },
          () => {
            let val14 = e.message.dataBytes[0] + e.message.dataBytes[1] * 128;
            if (this.inputRuntime.mpeInput && !this._acceptsMpeInputChannel(e.message.channel))
              return;
            if (this.controller?.id === "linnstrument" && !isLinnstrumentUfInputActive.call(this)) {
              val14 = filterLinnstrumentWheel(this, e.message.channel, val14);
              if (val14 == null) return;
            }
            const hakenMpePlusInputActive = isHakenMpePlusInputActive.call(this);
            const hasHakenMpePlusLsb =
              hakenMpePlusInputActive && this._hakenMpePlusLsbByChannel.has(e.message.channel);
            const value21 = hasHakenMpePlusLsb
              ? ((val14 & 0x3fff) << 7) | consumeHakenMpePlusLsb.call(this, e.message.channel)
              : null;
            if (debugEnabled("MIDImonitoring")) debugLog("MIDImonitoring", "pitchbend", {
              channel: e.message.channel,
              value14: val14,
              value21: value21 ?? HAKEN_MPE_PLUS_CENTER_21,
            });

            if (this.inputRuntime.mpeInput) {
              // Per-channel expression mode: pitch bend is carried on the input channel.
              // Route to the latest sounding note registered on this channel.
              const bend14 = smoothExquisMtsBend.call(this, e.message.channel, val14);
              this._mpeInputBendByChannel.set(e.message.channel, bend14);
              if (value21 != null) this._hakenMpeBend21ByChannel.set(e.message.channel, value21);
              const entry = this.state.activeMidiByChannel.get(e.message.channel);
              if (entry && !entry.hex.release) {
                this._applyMpePitchBend(entry, e.message.channel, bend14, value21);
              }
              // In per-channel expression modes we do NOT pass through to the output here —
              // each hex's retune() call handles expression for its own output engine.
              // Scale mode pre-bend capture: record bend per channel so note-on can
              // use it to resolve the exact intended pitch.
              if (this.inputRuntime.mpeInput && this.inputRuntime.target === "scale") {
                this._scaleModePreBend.set(e.message.channel, bend14);
                if (value21 != null) this._scaleModePreBend21.set(e.message.channel, value21);
              }
              return;
            }

            if (usesPerChannelPitchBend(this.inputRuntime)) {
              this._mpeInputBendByChannel.set(e.message.channel, val14);
              for (const hex of this._activeHexesForInputChannel(e.message.channel)) {
                this._applyMpePitchBend(
                  { hex, baseCents: hex._baseCents ?? hex.cents },
                  e.message.channel,
                  val14,
                );
              }
              return;
            }

            // Non-MPE: dispatch to wheel bend handler, then optionally passthrough.
            //
            // wheelToRecent (recency/all mode): pitch is realized by hex.retune()
            // against the active target notes, so raw PB passthrough must stay OFF
            // for all outputs or the bend is applied twice.
            //
            // Standard mode (!wheelToRecent): raw PB passes through to MIDI Out;
            // its MTS notes are not also retuned (rawWheelOwnsMts). Built-in
            // sounds, MPE Output (per member channel), the FluidSynth mirror and
            // bulk MTS are retuned directly. A Scala-interval wheel retunes MTS too.
            this._handleIncomingWheelBend(val14);
            if (!this.inputRuntime.wheelToRecent && !this.inputRuntime.bypassBend && !this._bendBypassWheelGlide) {
              // Standard mode: raw PB to all outputs (MTS included).
              this._passthroughPitchBend(val14);
              this._audibleWheelValue14 = val14;
            }
            this._rememberControllerStateInSynth();
          },
        );
      });

      // MTS Single Note Tuning Change sysex listener — non-MPE scale mode only.
      // Sysex format (Universal Real-Time, 0xF0 0x7F):
      //   F0 7F <device_id> 08 02 <count> [<note> <xx> <yy> <zz>] ... F7
      // Hz per note: 440 * 2^((note + semiFrac - 69) / 12)
      //   where semiFrac = xx + (yy*128 + zz) / 16384 (xx = semitone, yy:zz = fraction)
      // Reference: MIDI Tuning Standard (MTS), CA-020.
      listenMidi("sysex", "sysex", (e) => {
        if (this.inputRuntime.target !== "scale" || this.inputRuntime.mpeInput) return;
        const d = e.message.data;
        // Minimum: F0 7F dev 08 02 count note xx yy zz F7 = 11 bytes, count >= 1
        if (d.length < 11) return;
        // d[0]=0xF0, d[1]=0x7F (Universal Real-Time), d[2]=device id, d[3]=0x08, d[4]=0x02
        if (d[1] !== 0x7f || d[3] !== 0x08 || d[4] !== 0x02) return;
        const count = d[5];
        for (let i = 0; i < count; i++) {
          const offset = 6 + i * 4;
          if (offset + 3 >= d.length) break; // guard against truncated message
          const noteNum = d[offset];
          const semis = d[offset + 1]; // semitone (0–127)
          const fracHi = d[offset + 2]; // MSB of 14-bit fraction
          const fracLo = d[offset + 3]; // LSB of 14-bit fraction
          const semiFrac = semis + (fracHi * 128 + fracLo) / 16384;
          const hz = 440 * Math.pow(2, (semiFrac - 69) / 12);
          this._mtsInputTable.set(noteNum, hz);
        }
      });

      this._midiInputSubscription = subscribeMidiInput(this.midiin_data, { handlers });
      if (!this._midiInputSubscription) {
        for (const type of MIDI_INPUT_EVENT_NAMES) {
          if (handlers[type]) this.midiin_data.addListener(type, handlers[type]);
        }
      }
    } // end else (midiin_data exists)
  } // end if midiin_data guard

  if (this.midiin_data == null && this.settings.midiin_device !== "OFF") {
    rebuildControllerMap.call(this);
  }
}
