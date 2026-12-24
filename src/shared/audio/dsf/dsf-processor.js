import { createDsfYzEnvelope } from "./generated-yz.js";
import { DsfOscillator } from "./dsf-oscillator.js";
import { dsfLoudnessGain } from "./equal-loudness.js";
import { dsfVolumeGain, normalizeDsfControls } from "./controls.js";
import { slewMs } from "../smoothing-law.js";
import { LATE_START_FADE_MS, lateStartFrames } from "../late-start.js";
import {
  compileDsfModulation, tangentVelocityCurve, velocityVolumeMultiplier,
  velocityAttackMultiplier, velocityReleaseMultiplier, relativeTimbreOffset,
  pressureVolumeMultiplier, pressureVolumeEnvelope,
  pressureTimbreDepth, pressureTimbreOffset,
  expressionYTimbre, timbreTiltOffset, unitValue,
} from "./modulation.js";

const MAX_VOICES = 64;
const MAX_QUEUE = 4096;
const TRANSITION_SECONDS = 0.01;
const isBypassMode = mode => mode === "bypass";
const usesPressureControls = mode => mode === "pressure" || mode === "handoff";

function pressureRampFrames(depth) {
  const scale = depth > 0 ? Math.min(1, 10 * depth) + Math.max(0, depth - 1) : 1;
  return Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS * scale));
}

// Timbre and Volume Smoothing (smoothing-law.js): continuous changes glide;
// attacks, envelopes, generated Y/Z and release accents stay immediate. The
// faders glide in the units the user moves them in: Tilt Frequency by octave.
// Each glide is rendered in crossfades one render block long, so they join
// without a pause between blocks.
// A moving Timbre ADSR stage is rendered in about this many crossfade
// segments, each between the two bounds: short attacks keep their colour
// shape, long stages cost no more than the usual 10 ms crossfades.
const ENVELOPE_SEGMENTS = 16;
const ENVELOPE_SEGMENT_MIN_SECONDS = 0.0005;
const SPECTRAL_INDEX = Object.freeze({ timbre: 0, timbreTiltFrequency: 1, timbreTiltAmount: 2 });
const SPECTRAL_GLIDES = Object.freeze([
  { key: "timbre", toUnits: value => value, fromUnits: value => value, span: 1 },
  { key: "timbreTiltFrequency", toUnits: Math.log2, fromUnits: value => 2 ** value, span: Math.log2(20000 / 20) },
  { key: "timbreTiltAmount", toUnits: value => value, fromUnits: value => value, span: 1 },
]);

const smoothStep = t => t * t * (3 - 2 * t);
const PICKUP_EPSILON = 1e-7;

function anchoredCurveValue(position, pickupPosition, pickupValue, lowValue, highValue, curve) {
  const amount = unitValue(position);
  const pickup = unitValue(pickupPosition);
  const value = curve(amount);
  const atPickup = curve(pickup);
  const endpoint = curve(1);
  if (amount <= pickup) {
    const span = atPickup;
    const progress = span > PICKUP_EPSILON ? value / span : pickup > PICKUP_EPSILON ? amount / pickup : 0;
    return lowValue + (pickupValue - lowValue) * unitValue(progress);
  }
  const span = endpoint - atPickup;
  const progress = Math.abs(span) > PICKUP_EPSILON ? (value - atPickup) / span
    : pickup < 1 - PICKUP_EPSILON ? (amount - pickup) / (1 - pickup) : 1;
  return pickupValue + (highValue - pickupValue) * unitValue(progress);
}

const RELEASE_PRESSURE_BAND = 25 / 127; // Exclusive upper edge: MIDI 24 contributes.
const RELEASE_REARM_PRESSURE = 32 / 127;
const NOTE_GAIN = 0.25;
// Keep the ISO contour intact, with a gentler overall listening level.
const ISO_OUTPUT_GAIN = 0.85;
// Subtract the exponential's endpoint tangent so falling segments arrive with
// zero slope, rather than cutting off a residual tail at their time limit.
const fallingCurve = curvature => {
  const end = Math.exp(-curvature);
  return Object.freeze({ curvature, end, normalization: 1 - end * (1 + curvature) });
};
const RELEASE_CURVE = fallingCurve(3);
// More immediate peak-to-sustain contrast without shortening the segment.
const DECAY_CURVE = fallingCurve(5);

export class DsfProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.controls = normalizeDsfControls();
    this.prepareControls();
    this.volume = this.controls.volume;
    this.volumeStep = 0;
    this.volumeRemaining = 0;
    this.voices = new Map();
    // Array copy of voices for the per-sample loop, rebuilt after changes.
    this.voiceList = [];
    this.voiceListDirty = false;
    this.stolenTails = [];
    this.queue = [];
    this.frame = typeof currentFrame === "number" ? currentFrame : 0;
    this.observedFrame = this.frame;
    this.epoch = 0;
    this.blocks = 0;
    this.lateEvents = 0;
    this.compensatedStarts = 0;
    this.lateBeyondCompensation = 0;
    this.droppedEvents = 0;
    this.stolenVoices = 0;
    this.peak = 0;
    this.port.onmessage = ({ data }) => this.message(data);
  }

  message(data) {
    if (!data || typeof data.command !== "string") return;
    if (data.command === "clear") {
      this.epoch = Math.max(this.epoch, data.epoch ?? this.epoch);
      this.queue.length = 0;
      this.voices.clear();
      this.voiceListDirty = true;
      this.stolenTails.length = 0;
      this.port.postMessage({ type: "cleared", ack: data.ack });
      return;
    }
    if (data.epoch != null && data.epoch !== this.epoch) return;
    if (data.command === "controls") {
      const controls = normalizeDsfControls(data.controls);
      if (isBypassMode(controls.expressionMode)) {
        controls.volumeEnvelope = controls.timbreEnvelope = false;
        controls.velocityToVolume = controls.velocityToTimbre = controls.velocityToAttack = controls.releaseVelocityToRelease = 0;
        controls.velocity = controls.releaseVelocity = false;
        controls.pressureToVolume = controls.pressureToTimbre = controls.pressureToPhase = controls.expressionY = 0;
        controls.generateYZ = false;
        controls.releaseAmount = controls.timbreLag = 0;
      } else if (controls.expressionMode === "pressure") {
        controls.volumeEnvelope = controls.timbreEnvelope = false;
        controls.velocityToAttack = 0;
        controls.velocity = controls.velocityToVolume > 0 || controls.velocityToTimbre > 0;
      }
      const sustainChanged = this.controls.sustain !== controls.sustain;
      const velocityChanged = this.controls.velocityToVolume !== controls.velocityToVolume;
      const volumeEnvelopeChanged = this.controls.volumeEnvelope !== controls.volumeEnvelope;
      const timbrePeakOffsetChanged = this.controls.timbrePeakOffset !== controls.timbrePeakOffset ||
        this.controls.timbreEnvelope !== controls.timbreEnvelope;
      const timbreSustainOffsetChanged = this.controls.timbreSustainOffset !== controls.timbreSustainOffset;
      const expressionModeChanged = controls.expressionMode !== this.controls.expressionMode;
      const leavingHandoff = expressionModeChanged && this.controls.expressionMode === "handoff" && controls.expressionMode !== "handoff";
      const enteringHandoff = expressionModeChanged && controls.expressionMode === "handoff";
      const generationChanged = controls.generateYZ !== this.controls.generateYZ;
      const spectrumChanged = expressionModeChanged || generationChanged || this.controls.velocityToTimbre !== controls.velocityToTimbre || timbrePeakOffsetChanged || timbreSustainOffsetChanged ||
        this.controls.releaseAmount !== controls.releaseAmount || this.controls.timbreLag !== controls.timbreLag || this.controls.timbre !== controls.timbre || this.controls.partials !== controls.partials ||
        this.controls.timbreTiltFrequency !== controls.timbreTiltFrequency || this.controls.timbreTiltAmount !== controls.timbreTiltAmount ||
        this.controls.pressureToTimbre !== controls.pressureToTimbre || this.controls.expressionY !== controls.expressionY;
      const pressureChanged = expressionModeChanged || generationChanged || this.controls.pressureToVolume !== controls.pressureToVolume || this.controls.pressureToVolumeCurve !== controls.pressureToVolumeCurve;
      const compensationChanged = this.controls.iso226 !== controls.iso226;
      const phaseChanged = this.controls.phase !== controls.phase || this.controls.phaseRandom !== controls.phaseRandom ||
        this.controls.pressureToPhase !== controls.pressureToPhase || (expressionModeChanged && controls.pressureToPhase !== 0) ||
        (generationChanged && controls.pressureToPhase !== 0);
      const phaseLevelChanged = this.controls.phaseCompensation !== controls.phaseCompensation;
      const volumeChanged = this.controls.volume !== controls.volume;
      const previous = this.controls;
      this.controls = controls;
      this.prepareControls();
      this.retargetSpectralGlides(previous);
      if (!controls.timbreSmoothing || !controls.expressionY || controls.generateYZ) this.endExpressionYGlides();
      if (volumeChanged) {
        // Volume Smoothing ramps from the level sounding now; the 10 ms ramp
        // stays as the shortest, so a jump never clicks.
        this.volumeRemaining = Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS),
          this.slewFrames(Math.abs(this.controls.volume - this.volume), this.controls.volumeSmoothing));
        this.volumeStep = (this.controls.volume - this.volume) / this.volumeRemaining;
      }
      if (!spectrumChanged && !pressureChanged && !compensationChanged && !sustainChanged && !volumeEnvelopeChanged && !velocityChanged &&
        !phaseChanged && !phaseLevelChanged) return;
      for (const voice of this.voices.values()) {
        if (phaseLevelChanged) voice.osc.setPhaseCompensation(controls.phaseCompensation);
        if (phaseChanged) voice.osc.setPhaseOffset(this.phaseOffsetFor(voice));
        if (leavingHandoff) this.clearHandoffState(voice);
        if (timbrePeakOffsetChanged || timbreSustainOffsetChanged) {
          if (!controls.timbreEnvelope || (controls.timbrePeakOffset === 0 && controls.timbreSustainOffset === 0)) voice.timbreEnvelope = null;
          else if (!voice.timbreEnvelope && !voice.released) this.initTimbreEnvelope(voice);
        }
        const timbreEnvelope = voice.timbreEnvelope;
        if (timbrePeakOffsetChanged && timbreEnvelope && !voice.released && timbreEnvelope.stage === "attack")
          this.envelope(timbreEnvelope, controls.timbrePeakOffset,
            timbreEnvelope.remaining * 1000 / sampleRate);
        if (timbreSustainOffsetChanged && timbreEnvelope && !voice.released && timbreEnvelope.stage !== "attack")
          this.envelope(timbreEnvelope, controls.timbreSustainOffset,
            timbreEnvelope.remaining > 0 ? timbreEnvelope.remaining * 1000 / sampleRate : TRANSITION_SECONDS * 1000);
        if ((generationChanged || expressionModeChanged) && (!controls.generateYZ || !voice.released)) this.initGenerated(voice);
        if (enteringHandoff) this.initializeHandoffState(voice);
        if (compensationChanged) this.compensate(voice);
        if (!voice.released && volumeEnvelopeChanged) {
          voice.stage = controls.volumeEnvelope ? "attack" : "sustain";
          this.envelope(voice, this.attackLevel(voice), controls.volumeEnvelope
            ? this.envelopeTime(controls.attack, voice.velocity) : TRANSITION_SECONDS * 1000);
          this.advanceEnvelopeStage(voice);
        } else if (!voice.released && (velocityChanged || (controls.volumeEnvelope && sustainChanged && voice.stage !== "attack"))) {
          const target = this.attackLevel(voice) * (!controls.volumeEnvelope || voice.stage === "attack" ? 1 : this.controls.sustain);
          this.envelope(voice, target,
            voice.remaining > 0 ? voice.remaining * 1000 / sampleRate : TRANSITION_SECONDS * 1000);
        }
        if (controls.expressionMode === "handoff") this.refreshHandoffDifferences(voice);
        if (spectrumChanged) this.transition(voice, voice.frequency);
        if (pressureChanged) this.expressiveGain(voice);
        if (controls.expressionMode === "handoff") this.checkHandoffPickups(voice);
      }
      return;
    }
    if (data.command === "cancel") {
      this.queue = this.queue.filter(event => event.id !== data.id);
      if (!this.voices.has(data.id)) this.port.postMessage({ type: "ended", id: data.id });
      return;
    }
    if (!["start", "stop", "frequency", "expression"].includes(data.command)) return;
    if (["start", "frequency"].includes(data.command) && (!Number.isFinite(data.frequency) ||
        data.frequency <= 0 || data.frequency >= sampleRate / 2)) return;
    const event = { ...data, id: data.id ?? 0,
      frame: Number.isFinite(data.frame) ? Math.max(0, Math.round(data.frame)) : this.frame };
    if (this.queue.length >= MAX_QUEUE) {
      this.droppedEvents++;
      if (event.command !== "stop") return;
      // A full queue may reject attacks, but must not strand an existing voice.
      this.apply(event);
      return;
    }
    let index = this.queue.length;
    while (index > 0 && this.queue[index - 1].frame > event.frame) index--;
    this.queue.splice(index, 0, event);
  }

  // Frames for a smoothed move of normalized distance (see smoothing-law.js).
  slewFrames(distance, fullRangeMs) {
    return Math.round(sampleRate * slewMs(distance, fullRangeMs, this.controls.minimumSmoothing) / 1000);
  }

  // The value of a spectral fader sounding now: gliding, or the setting.
  spectralValue(key) {
    const glide = this.spectralGlides?.[SPECTRAL_INDEX[key]];
    return glide?.remaining ? glide.fromUnits(glide.current) : this.controls[key];
  }

  // A new Timbre, Tilt Frequency or Tilt Amount glides from the value
  // sounding now. A glide already heading for the same value continues; with
  // Timbre Smoothing off the change applies at once, crossfaded as before.
  // The three glide records are made once and reused.
  retargetSpectralGlides(previous) {
    this.spectralGlides ??= SPECTRAL_GLIDES.map(glide => ({ ...glide, current: 0, target: 0, step: 0, remaining: 0 }));
    for (const glide of this.spectralGlides) {
      const to = glide.toUnits(this.controls[glide.key]);
      if (glide.remaining && glide.target === to && this.controls.timbreSmoothing) continue;
      const from = glide.remaining ? glide.current : glide.toUnits(previous[glide.key]);
      const frames = from === to ? 0 : this.slewFrames(Math.abs(to - from) / glide.span, this.controls.timbreSmoothing);
      if (frames <= 0) {
        // A glide cut short (smoothing turned off) jumps to its value.
        if (glide.remaining) this.spectralJump = true;
        glide.remaining = 0;
        continue;
      }
      glide.current = from;
      glide.target = to;
      glide.step = (to - from) / frames;
      glide.remaining = frames;
    }
  }

  // Expression Y glides per voice; a generated Y follows its own curve.
  // voice.timbre is the Y sounding; voice.yTarget the Y last received.
  glideExpressionY(voice, target) {
    const frames = voice.generated || !this.controls.expressionY ? 0
      : this.slewFrames(Math.abs(target - voice.timbre), this.controls.timbreSmoothing);
    voice.yTarget = target;
    if (frames <= 0) {
      voice.timbre = target;
      voice.yRemaining = 0;
      return;
    }
    voice.yStep = (target - voice.timbre) / frames;
    voice.yRemaining = frames;
  }

  // Ends every Expression Y glide at its target, when smoothing or Y is
  // turned off, or Y becomes generated.
  endExpressionYGlides() {
    for (const voice of this.voices.values()) {
      if (!voice.yRemaining) continue;
      voice.timbre = voice.yTarget;
      voice.yRemaining = 0;
      this.spectralJump = true;
    }
  }

  // Advances the glides by one render block, then moves each voice's
  // spectrum toward the new values in short crossfades. Allocates nothing.
  advanceGlides(frames) {
    let spectral = this.spectralJump === true;
    this.spectralJump = false;
    const glides = this.spectralGlides;
    if (glides) for (let g = 0; g < glides.length; g++) {
      const glide = glides[g];
      if (!glide.remaining) continue;
      spectral = true;
      const step = Math.min(frames, glide.remaining);
      glide.current += glide.step * step;
      glide.remaining -= step;
    }
    if (this.voiceListDirty) {
      this.voiceList = [...this.voices.values()];
      this.voiceListDirty = false;
    }
    const voices = this.voiceList;
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v];
      if (voice.finished) continue;
      const gliding = voice.yRemaining > 0;
      if (gliding) {
        const step = Math.min(frames, voice.yRemaining);
        voice.timbre += voice.yStep * step;
        voice.yRemaining -= step;
        if (!voice.yRemaining) voice.timbre = voice.yTarget;
      }
      if (spectral || gliding) {
        // Only the crossfades a glide starts are shortened to segments.
        voice.glideSegment = true;
        this.transition(voice, voice.frequency);
      }
    }
  }

  // The pressure-driven level at pressure z, for Volume Smoothing's range.
  pressureLevelAt(voice, z) {
    const mode = this.controls.expressionMode;
    if (isBypassMode(mode)) return 1;
    if (mode === "handoff") return voice.handoffVolumeOwned ? this.handoffVolumeLevel(voice, z) : 1;
    if (mode === "pressure")
      return pressureVolumeEnvelope(z, this.controls.pressureToVolumeCurve) * pressureVolumeMultiplier(this.controls.pressureToVolume, z);
    return this.controls.pressureToVolume ? pressureVolumeMultiplier(this.controls.pressureToVolume, z) : 1;
  }

  attackLevel(voice) {
    return velocityVolumeMultiplier(this.modulation.volumeMaximum, tangentVelocityCurve(voice.velocity));
  }

  handoffPressure(voice) {
    return unitValue(voice.pressure ?? 0);
  }

  handoffVolumeEndpoint(voice) {
    const peak = this.attackLevel(voice);
    const envelopeSustain = this.controls.volumeEnvelope ? peak * Math.max(1, this.controls.sustain) : peak;
    const pressurePeak = peak * pressureVolumeMultiplier(this.controls.pressureToVolume, 1);
    return Math.max(envelopeSustain, pressurePeak);
  }

  handoffVolumeCurve(pressure) {
    return pressureVolumeEnvelope(pressure, this.controls.pressureToVolumeCurve) *
      pressureVolumeMultiplier(this.controls.pressureToVolume, pressure) /
      pressureVolumeMultiplier(this.controls.pressureToVolume, 1);
  }

  rawHandoffVolumeLevel(voice, pressure = this.handoffPressure(voice)) {
    return this.handoffVolumeEndpoint(voice) * this.handoffVolumeCurve(pressure);
  }

  handoffPickupPressure(voice, fromPressure, toPressure, level) {
    let low = unitValue(fromPressure);
    let high = unitValue(toPressure);
    if (this.rawHandoffVolumeLevel(voice, low) >= level - PICKUP_EPSILON) return low;
    for (let i = 0; i < 16; i++) {
      const middle = (low + high) / 2;
      if (this.rawHandoffVolumeLevel(voice, middle) >= level) high = middle;
      else low = middle;
    }
    return high;
  }

  handoffVolumeLevel(voice, pressure = this.handoffPressure(voice)) {
    return anchoredCurveValue(pressure, voice.handoffVolumePickupPressure, voice.handoffVolumePickupValue,
      0, this.handoffVolumeEndpoint(voice), value => this.handoffVolumeCurve(value));
  }

  refreshHandoffDifferences(voice) {
    if (this.controls.expressionMode !== "handoff") return;
    const pressure = this.handoffPressure(voice);
    voice.handoffPreviousPressure = pressure;
    if (!voice.handoffVolumeOwned) voice.handoffVolumeDifference = this.rawHandoffVolumeLevel(voice, pressure) - voice.gain;
  }

  clearHandoffState(voice) {
    voice.handoffVolumeOwned = false;
    voice.handoffVolumeDifference = undefined;
    voice.handoffVolumePickupPressure = undefined;
    voice.handoffVolumePickupValue = undefined;
    voice.handoffPreviousPressure = this.handoffPressure(voice);
  }

  initializeHandoffState(voice) {
    this.clearHandoffState(voice);
    this.refreshHandoffDifferences(voice);
  }

  checkHandoffPickups(voice) {
    if (this.controls.expressionMode !== "handoff" || voice.released) return;
    const pressure = this.handoffPressure(voice);
    const pressureRising = pressure > (voice.handoffPreviousPressure ?? pressure) + PICKUP_EPSILON;
    if (!voice.handoffVolumeOwned) {
      const difference = this.rawHandoffVolumeLevel(voice, pressure) - voice.gain;
      const previousDifference = voice.handoffVolumeDifference;
      if (pressure > 0 && pressureRising && previousDifference <= PICKUP_EPSILON && difference >= -PICKUP_EPSILON) {
        voice.handoffVolumeOwned = true;
        voice.handoffVolumePickupPressure = this.handoffPickupPressure(voice,
          voice.handoffPreviousPressure, pressure, voice.gain);
        voice.handoffVolumePickupValue = voice.gain;
        voice.expressionGain = voice.expressionTarget = voice.gain;
        voice.expressionRemaining = 0;
        voice.gain = voice.targetGain = 1;
        voice.remaining = 0;
        voice.stage = "handoff";
        voice.handoffVolumeDifference = undefined;
        this.expressiveGain(voice);
      } else voice.handoffVolumeDifference = difference;
    }
    voice.handoffPreviousPressure = pressure;
  }

  pressureTimbreTarget(voice) {
    const z = usesPressureControls(this.controls.expressionMode)
      ? voice.pressure : (voice.generatedValues ?? voice).pressure;
    if (isBypassMode(this.controls.expressionMode) || z == null) return 0;
    return pressureTimbreOffset(this.controls.pressureToTimbre, z);
  }

  timbreFor(voice, mapped = this.pressureTimbreTarget(voice)) {
    const expression = voice.generatedValues ?? voice;
    const yOffset = expressionYTimbre(this.modulation, expression.timbre);
    const timbre = this.spectralValue("timbre");
    const base = timbre + relativeTimbreOffset(timbre, yOffset);
    const tilt = timbreTiltOffset(voice.frequency, this.spectralValue("timbreTiltFrequency"),
      this.spectralValue("timbreTiltAmount"));
    if (isBypassMode(this.controls.expressionMode)) return unitValue(base + tilt);
    const envelopeTimbre = this.controls.timbreEnvelope && voice.timbreEnvelope
      ? voice.timbreEnvelope.gain : 0;
    // Expression shifts the base first; the envelope then spans the available
    // room on either side of that base and releases back to it.
    const envelopeOffset = relativeTimbreOffset(base, envelopeTimbre);
    const velocityOffset = this.modulation.timbreDepth * tangentVelocityCurve(voice.velocity);
    const shaped = unitValue(base + envelopeOffset + velocityOffset);
    return unitValue(shaped + mapped + tilt);
  }

  releaseAmountFor(voice) {
    return unitValue(this.controls.releaseAmount * (voice.releaseAmountScale ?? 1));
  }

  prepareControls() {
    const c = this.controls;
    this.modulation = compileDsfModulation(c);
    // The bright transient dies out first, leaving the pitched oscillator ringing.
    this.pluckFrames = Math.max(1, Math.round(sampleRate * .050));

    this.pluckAttackFrames = Math.max(1, Math.round(sampleRate * c.releaseSpeed / 1000));
    this.pluckVolumeFrames = Math.round(sampleRate * c.releaseDuration / 1000);
    // Off fades sounding voices to silence using the full transition time.
    this.pressureRampFrames = usesPressureControls(c.expressionMode) ? Math.round(sampleRate * TRANSITION_SECONDS)
      : pressureRampFrames(c.pressureToVolume);
    this.timbreRampFrames = pressureRampFrames(c.pressureToTimbre);
    this.timbreEnvelopeControls = { attack: c.timbreAttack, decay: c.timbreDecay,
      sustainTarget: c.timbreSustainOffset, release: c.timbreRelease };
  }

  initTimbreEnvelope(voice) {
    if (!this.controls.timbreEnvelope || (!this.controls.timbrePeakOffset && !this.controls.timbreSustainOffset)) return;
    // Here gain is a signed relative offset, not an amplitude multiplier.
    const state = { gain: 0, stage: "attack" };
    this.envelope(state, this.controls.timbrePeakOffset, this.envelopeTime(this.controls.timbreAttack, voice.velocity));
    this.advanceEnvelopeStage(state, this.timbreEnvelopeControls, this.controls.timbrePeakOffset);
    voice.timbreEnvelope = state;
    voice.nextTimbreFrame = this.frame + this.envelopeSegmentFrames(state);
  }

  // Crossfade segment for a Timbre ADSR stage: its length / ENVELOPE_SEGMENTS,
  // from 0.5 ms up to the usual 10 ms crossfade.
  envelopeSegmentFrames(envelope) {
    const longest = Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS));
    // The stage just ended keeps its segment for the last step to its value.
    if (!(envelope.envelopeLength > 0)) return longest;
    const shortest = Math.max(1, Math.round(sampleRate * ENVELOPE_SEGMENT_MIN_SECONDS));
    return Math.max(shortest, Math.min(longest, Math.round(envelope.envelopeLength / ENVELOPE_SEGMENTS)));
  }

  initGenerated(voice) {
    const time = this.frame * 1000 / sampleRate;
    voice.generated = this.controls.generateYZ ? createDsfYzEnvelope(voice.velocity, time, {
      aftertouchY: !usesPressureControls(this.controls.expressionMode),
    }) : null;
    if (voice.generated && voice.pressure > 0 && !usesPressureControls(this.controls.expressionMode))
      voice.generated.pressure(voice.pressure, time);
    voice.generatedValues = voice.generated?.sample(time) ?? null;
    voice.nextGeneratedFrame = this.frame;
  }

  pressureLevel(voice) {
    if (isBypassMode(this.controls.expressionMode)) return 1;
    const pressure = (voice.generatedValues ?? voice).pressure;
    if (this.controls.expressionMode === "handoff")
      return voice.handoffVolumeOwned ? this.handoffVolumeLevel(voice) : 1;
    if (this.controls.expressionMode === "pressure")
      return pressureVolumeEnvelope(voice.pressure ?? 0, this.controls.pressureToVolumeCurve) *
        pressureVolumeMultiplier(this.controls.pressureToVolume, voice.pressure);
    if (pressure == null || !this.controls.pressureToVolume) return 1;
    return pressureVolumeMultiplier(this.controls.pressureToVolume, pressure);
  }

  pluckLevelAt(voice, frame) {
    if (!(voice.pluckEnd > frame)) return 0;
    if (frame < voice.pluckPeakFrame) {
      const travel = (frame - voice.pluckStart) / (voice.pluckPeakFrame - voice.pluckStart);
      const position = Math.sqrt(voice.pluckFrom) + travel * (Math.sqrt(voice.pluckPeak) - Math.sqrt(voice.pluckFrom));
      return position * position;
    }
    if (voice.pluckEnd === Infinity) return voice.pluckPeak;
    return voice.pluckPeak * smoothStep((voice.pluckEnd - frame) / this.pluckFrames);
  }

  addReleasePluck(voice, previousPressure, pressure) {
    if (!this.releaseAmountFor(voice) || previousPressure == null || pressure == null) return;
    if (pressure >= RELEASE_REARM_PRESSURE && voice.pluckLowWater != null) {
      // Abandoning a lift fades its held accent once as the gesture rearms.
      if (voice.pluckEnd === Infinity) {
        voice.pluckPeak = this.pluckLevelAt(voice, this.frame);
        voice.pluckPeakFrame = this.frame;
        voice.pluckEnd = this.frame + this.pluckFrames;
      }
      voice.pluckLowWater = undefined;
    }
    if (pressure >= previousPressure) return;
    voice.pluckVolumeEnd = this.frame + (voice.releasePluckDurationFrames ?? this.pluckVolumeFrames);
    if (pressure >= RELEASE_PRESSURE_BAND) return;
    // A wobble back over pressure already traversed adds no new accent.
    const from = Math.min(previousPressure, voice.pluckLowWater ?? RELEASE_PRESSURE_BAND);
    if (pressure >= from) return;
    if (voice.pluckLowWater == null) voice.pluckEntryPressure = from;
    voice.pluckLowWater = pressure;
    voice.pluckFrom = this.pluckLevelAt(voice, this.frame);
    voice.pluckStart = this.frame;
    const position = (voice.pluckEntryPressure - pressure) / RELEASE_PRESSURE_BAND;
    voice.pluckPeak = Math.max(voice.pluckFrom, position * position);
    voice.pluckPeakFrame = this.frame + (voice.releasePluckSpeedFrames ?? this.pluckAttackFrames);
    // Hold each position. The S-shaped decay begins only at finger-off.
    voice.pluckEnd = pressure === 0 ? voice.pluckPeakFrame + this.pluckFrames : Infinity;
  }

  // live: a received pressure change, which Volume Smoothing slews from the
  // level sounding now across the full pressure range.
  expressiveGain(voice, live = false) {
    if (voice.releaseOwnsGain) return;
    if (this.controls.expressionMode === "handoff" && !voice.handoffVolumeOwned) return;
    const target = this.pressureLevel(voice);
    if (!this.pressureRampFrames) {
      voice.expressionGain = voice.expressionTarget = target;
      voice.expressionRemaining = 0;
      return;
    }
    if (target === voice.expressionTarget) return;
    voice.expressionTarget = target;
    voice.pluckFadeLength = 0;
    let smoothed = 0;
    if (live && this.controls.volumeSmoothing) {
      const span = Math.abs(this.pressureLevelAt(voice, 1) - this.pressureLevelAt(voice, 0));
      if (span > 0) smoothed = this.slewFrames(Math.abs(target - voice.expressionGain) / span, this.controls.volumeSmoothing);
    }
    voice.expressionRemaining = Math.max(this.pressureRampFrames, smoothed);
    if (this.controls.releaseAmount && voice.pluckVolumeEnd >= this.frame && target < voice.expressionGain) {
      voice.expressionRemaining = voice.pluckVolumeEnd - this.frame;
      if (target === 0) {
        voice.pluckFadeLength = voice.expressionRemaining;
        voice.pluckFadeStart = voice.expressionGain;
      }
      if (!voice.expressionRemaining) {
        voice.expressionGain = target;
        return;
      }
    }
    voice.expressionStep = (voice.expressionTarget - voice.expressionGain) / voice.expressionRemaining;
  }

  envelope(voice, target, durationMs) {
    voice.targetGain = target;
    voice.remaining = Math.max(0, Math.round(durationMs * sampleRate / 1000));
    if (voice.remaining === 0) { voice.gain = target; return; }
    voice.envelopeLength = voice.remaining;
    voice.envelopeStart = voice.gain;
    voice.envelopeCurve = voice.stage === "attack" ? "attack" : target < voice.gain ? "fall" : "swell";
    voice.envelopeFall = voice.stage === "decay" ? DECAY_CURVE : RELEASE_CURVE;
    voice.envelopeExponential = 1;
    // One exponential per segment; the per-sample path uses multiplication.
    voice.envelopeMultiplier = Math.exp(-voice.envelopeFall.curvature / voice.remaining);
  }

  advanceEnvelope(voice, controls, peak) {
    if (voice.remaining === 0) return;
    if (--voice.remaining === 0) {
      voice.gain = voice.targetGain;
      this.advanceEnvelopeStage(voice, controls, peak);
      return;
    }
    const t = 1 - voice.remaining / voice.envelopeLength;
    let progress;
    if (voice.envelopeCurve === "pluck") {
      progress = smoothStep(t);
    } else if (voice.envelopeCurve === "attack") {
      // Prompt onset, gently flattening into the peak: no added onset delay.
      progress = t * (2 - t);
    } else if (voice.envelopeCurve === "swell") {
      progress = t * t * (3 - 2 * t);
    } else {
      voice.envelopeExponential *= voice.envelopeMultiplier;
      const { curvature, end, normalization } = voice.envelopeFall;
      const remaining = (voice.envelopeExponential - end *
        (1 + curvature * (1 - t))) / normalization;
      progress = 1 - Math.max(0, Math.min(1, remaining));
      // Ease out of the peak with zero initial slope, retaining a little more
      // tone before the brisk decay. Keep release's existing shape intact.
      if (voice.envelopeFall === DECAY_CURVE) progress = progress * progress * (2 - progress);
    }
    voice.gain = voice.envelopeStart + (voice.targetGain - voice.envelopeStart) * progress;
  }

  // Resolve zero-length stages immediately; timed stages advance on the audio clock.
  advanceEnvelopeStage(voice, controls = this.controls, peak = this.attackLevel(voice)) {
    while (voice.remaining === 0) {
      if (voice.stage === "attack") {
        voice.stage = "decay";
        this.envelope(voice, controls.sustainTarget ?? peak * controls.sustain, controls.decay);
      } else if (voice.stage === "decay") {
        voice.stage = "sustain";
      } else break;
    }
  }

  compensate(voice) {
    const target = this.compensationFor(voice.frequency);
    if (target === voice.compensationTarget) return;
    voice.compensationTarget = target;
    voice.compensationRemaining = Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS));
    voice.compensationStep = (voice.compensationTarget - voice.compensation) / voice.compensationRemaining;
  }

  compensationFor(frequency) {
    // Interpolate in decibels: 0 is neutral, 1 retains the existing contour
    // and its overall level trim. Half amount applies half the dB adjustment.
    return this.controls.iso226 > 0
      ? (ISO_OUTPUT_GAIN * dsfLoudnessGain(frequency)) ** this.controls.iso226 : 1;
  }

  transition(voice, frequency, frame = this.frame) {
    if (voice.frequency !== frequency) {
      voice.frequency = frequency;
      this.compensate(voice);
    }
    if (voice.transitionRemaining) { voice.pendingTransition = true; return; }
    const releaseAmount = this.releaseAmountFor(voice);
    const plucking = voice.pluckEnd > frame && releaseAmount > 0;
    // During a release gesture the accent owns the pressure-driven part of
    // the spectrum. Anchor it to the current slew position; on completion
    // start a fresh slew to the latest pressure, never an old queued target.
    const holdPressureSlew = plucking && this.controls.timbreLag > 0;
    const target = holdPressureSlew ? voice.mappedPressureTimbre : this.pressureTimbreTarget(voice);
    const delta = target - voice.mappedPressureTimbre;
    let mapped = target;
    let duration = this.timbreRampFrames;
    if (plucking) {
      const boundary = frame < voice.pluckPeakFrame ? voice.pluckPeakFrame : voice.pluckEnd;
      const attackFrames = voice.releasePluckSpeedFrames ?? this.pluckAttackFrames;
      const segment = frame < voice.pluckPeakFrame
        ? Math.min(sampleRate * .001, attackFrames / 4) : sampleRate * .001;
      duration = Math.min(duration, Math.max(1, Math.round(segment)), boundary - frame);
    }
    if (delta) {
      // Keep the intended smoothing time, but render it in short crossfades.
      // A newer MIDI value can redirect the next segment from its live position.
      if (voice.pressureRampTarget !== target || voice.pressureRampLag !== this.controls.timbreLag ||
          voice.pressureRampTime !== this.timbreRampFrames) {
        let travel = this.timbreRampFrames;
        // Timbre Smoothing follows live pressure, measured as a share of the
        // full Pressure → Timbre travel; a generated Z keeps its own curve.
        const depth = Math.abs(pressureTimbreDepth(this.controls.pressureToTimbre));
        if (this.controls.timbreSmoothing && depth > 0 &&
            (usesPressureControls(this.controls.expressionMode) || !voice.generatedValues))
          travel = Math.max(travel, this.slewFrames(Math.abs(delta) / depth, this.controls.timbreSmoothing));
        if (this.controls.timbreLag) {
          const start = this.timbreFor(voice, voice.mappedPressureTimbre);
          const end = this.timbreFor(voice, target);
          const endpoint = pressureTimbreDepth(this.controls.pressureToTimbre);
          const available = Math.abs(this.timbreFor(voice, endpoint) - this.timbreFor(voice, 0));
          const distance = available > 0 ? Math.min(1, Math.abs(end - start) / available) : 0;
          // Extra lag must never shorten normal expression smoothing to a
          // fraction of a MIDI interval on small successive changes.
          travel = Math.max(travel, distance * sampleRate * this.controls.timbreLag / 1000);
        }
        voice.pressureRampLeft = Math.max(1, Math.round(travel));
        voice.pressureRampTarget = target;
        voice.pressureRampLag = this.controls.timbreLag;
        voice.pressureRampTime = this.timbreRampFrames;
      }
      const remaining = Math.max(1, voice.pressureRampLeft);
      duration = Math.min(plucking ? duration : Infinity, remaining, Math.max(1, Math.round(sampleRate * .002)));
      voice.pressureRampLeft = remaining - duration;
      if (voice.pressureRampLeft) {
        mapped = voice.mappedPressureTimbre + delta * duration / remaining;
        voice.pendingTransition = true;
      }
    } else {
      voice.pressureRampTarget = target;
      voice.pressureRampLeft = 0;
    }
    voice.mappedPressureTimbre = mapped;
    let timbre = this.timbreFor(voice, mapped);
    if (plucking) {
      timbre += (1 - timbre) * releaseAmount * this.pluckLevelAt(voice, frame + duration);
      if (frame + duration < voice.pluckPeakFrame || Number.isFinite(voice.pluckEnd)) voice.pendingTransition = true;
    }
    if (!voice.pendingTransition && voice.osc.frequency === frequency && voice.osc.timbre === timbre &&
        voice.osc.partials === this.controls.partials) {
      voice.glideSegment = false;
      voice.envelopeSegment = 0;
      return;
    }
    if (voice.osc.timbre === timbre && !voice.pendingTransition) duration = Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS));
    // A fader or Expression Y glide moves on in one-block segments, which
    // end as the next block's glide step begins.
    if (voice.glideSegment) duration = Math.min(duration, Math.max(1, this.blockFrames ?? 128));
    voice.glideSegment = false;
    if (voice.envelopeSegment) duration = Math.min(duration, voice.envelopeSegment);
    voice.envelopeSegment = 0;
    voice.spareOscillator ??= new DsfOscillator(sampleRate);
    voice.previous = voice.spareOscillator.copyFrom(voice.osc);
    voice.osc.configure(frequency, timbre, this.controls.partials);
    voice.transitionLength = duration;
    voice.transitionRemaining = voice.transitionLength;
  }

  apply(event) {
    if (event.frame < this.frame) this.lateEvents++;
    if (event.command === "start") {
      if (this.voices.has(event.id)) return;
      if (this.voices.size >= MAX_VOICES) {
        const old = [...this.voices.values()].find(voice => voice.released) ?? this.voices.values().next().value;
        this.voices.delete(old.id);
        this.voiceListDirty = true;
        old.released = true;
        old.stage = "release";
        this.envelope(old, 0, 5);
        if (this.stolenTails.length >= 8) this.stolenTails.shift();
        this.stolenTails.push(old);
        this.port.postMessage({ type: "ended", id: old.id, stolen: true });
        this.stolenVoices++;
      }
      const osc = new DsfOscillator(sampleRate);
      const voice = { id: event.id, osc, frequency: event.frequency,
        pressure: Number.isFinite(event.pressure) ? this.normalized(event.pressure) : undefined, timbre: this.normalized(event.timbre),
        velocity: Math.max(0, Math.min(127, event.velocity ?? 72)), gain: 0, released: false,
        stage: this.controls.volumeEnvelope === false ? "sustain" : "attack",
        handoffVolumeOwned: false };
      this.initGenerated(voice);
      this.initTimbreEnvelope(voice);
      const hasPressure = voice.generatedValues != null || voice.pressure != null;
      voice.mappedPressureTimbre = this.controls.timbreLag && hasPressure ? 0 : this.pressureTimbreTarget(voice);
      // Each note keeps its random share, so moving the faders moves every note.
      voice.phaseSpread = Math.random() * 2 - 1;
      osc.compensatePhaseLevel = this.controls.phaseCompensation;
      osc.setInitialPhaseOffset(this.phaseOffsetFor(voice));
      // A late start sounds in phase with an on-time one (late-start.js).
      const skip = lateStartFrames(event.frame, this.frame);
      if (skip) { osc.advanceCycles(skip * event.frequency / sampleRate); this.compensatedStarts++; }
      else if (event.frame < this.frame) this.lateBeyondCompensation++;
      osc.configure(event.frequency, this.timbreFor(voice, voice.mappedPressureTimbre), this.controls.partials);
      if (!isBypassMode(this.controls.expressionMode) && this.controls.timbreLag) this.transition(voice, event.frequency);
      voice.expressionGain = this.pressureLevel(voice);
      voice.expressionTarget = voice.expressionGain;
      voice.compensation = this.compensationFor(event.frequency);
      voice.compensationTarget = voice.compensation;
      const attackMs = this.controls.volumeEnvelope === false
        ? (isBypassMode(this.controls.expressionMode) ? 0 : 1) : this.envelopeTime(this.controls.attack, voice.velocity);
      this.envelope(voice, this.attackLevel(voice), skip ? Math.max(attackMs, LATE_START_FADE_MS) : attackMs);
      this.advanceEnvelopeStage(voice);
      if (this.controls.expressionMode === "handoff") this.initializeHandoffState(voice);
      this.voices.set(event.id, voice);
      this.voiceListDirty = true;
    } else {
      const voice = this.voices.get(event.id);
      if (!voice) return;
      if (event.command === "frequency" && !voice.released) this.transition(voice, event.frequency);
      if (event.command === "expression" && !voice.released) {
        // A legato snapshot can explicitly clear Z. A Y-only event preserves it.
        const pressure = event.pressure === null ? undefined :
          Number.isFinite(event.pressure) ? this.normalized(event.pressure) : voice.pressure;
        // Y as received; voice.timbre is the value sounding, which may glide.
        const heldTimbre = voice.yRemaining ? voice.yTarget : voice.timbre;
        const timbre = Number.isFinite(event.timbre) ? this.normalized(event.timbre) : heldTimbre;
        const pressureChanged = pressure !== voice.pressure;
        const timbreChanged = timbre !== heldTimbre;
        if (!pressureChanged && !timbreChanged) return;
        // Retain controller positions for live enabling, but do no modulation
        // or oscillator work for sources whose amount is zero.
        if (!voice.generated || usesPressureControls(this.controls.expressionMode))
          this.addReleasePluck(voice, voice.pressure, pressure);
        voice.pressure = pressure;
        if (timbreChanged) this.glideExpressionY(voice, timbre);
        if (pressureChanged) this.followPressurePhase(voice);
        if (voice.generated) {
          if (this.controls.expressionMode === "pressure") {
            if (pressureChanged) this.expressiveGain(voice, true);
            if (pressureChanged && (pressureTimbreDepth(this.controls.pressureToTimbre) !== 0 || this.controls.releaseAmount > 0))
              this.transition(voice, voice.frequency);
          } else if (this.controls.expressionMode === "handoff") {
            if (pressureChanged && voice.handoffVolumeOwned) this.expressiveGain(voice, true);
            if (pressureChanged && (pressureTimbreDepth(this.controls.pressureToTimbre) !== 0 || this.controls.releaseAmount > 0))
              this.transition(voice, voice.frequency);
          } else if (pressureChanged && pressure != null) {
            voice.generated.pressure(pressure, this.frame * 1000 / sampleRate);
          }
          return;
        }
        if (pressureChanged && (isBypassMode(this.controls.expressionMode) || usesPressureControls(this.controls.expressionMode) || this.controls.pressureToVolume > 0)) this.expressiveGain(voice, true);
        if ((pressureChanged && ((!isBypassMode(this.controls.expressionMode) && pressureTimbreDepth(this.controls.pressureToTimbre) !== 0) || this.controls.releaseAmount > 0)) ||
            (timbreChanged && this.controls.expressionY > 0)) this.transition(voice, voice.frequency);
      }
      if (event.command === "stop" && !voice.released) {
        const releaseScale = velocityReleaseMultiplier(this.modulation.releaseFactor, tangentVelocityCurve(event.velocity));
        voice.releaseAmountScale = 1 / releaseScale;
        voice.releasePluckSpeedFrames = Math.max(1,
          Math.round(sampleRate * this.controls.releaseSpeed * releaseScale / 1000));
        voice.releasePluckDurationFrames = Math.round(
          sampleRate * this.controls.releaseDuration * releaseScale / 1000);
        if (event.fadeMs == null && this.releaseAmountFor(voice)) {
          this.addReleasePluck(voice, (voice.generatedValues ?? voice).pressure, 0);
          if (voice.pluckEnd > this.frame) this.transition(voice, voice.frequency);
        }
        voice.generated?.release(event.velocity ?? 0, this.frame * 1000 / sampleRate);
        voice.released = true;
        voice.stage = "release";
        const gateReleaseMs = isBypassMode(this.controls.expressionMode) ? this.pressureRampFrames * 1000 / sampleRate : 4;
        const releaseMs = this.controls.volumeEnvelope === false ? gateReleaseMs : this.controls.release * releaseScale;
        const pluckTailMs = Math.max(0, (voice.pluckVolumeEnd ?? 0) - this.frame) * 1000 / sampleRate;
        const pluckRelease = !this.controls.volumeEnvelope && event.fadeMs == null && this.controls.releaseAmount > 0 && voice.pluckVolumeEnd != null;
        const continuingLift = pluckRelease && voice.pluckFadeLength > 0 &&
          voice.expressionRemaining === Math.max(0, voice.pluckVolumeEnd - this.frame);
        if (pluckRelease || this.controls.volumeEnvelope || this.controls.expressionMode === "handoff") {
          // Freeze the current pressure gain when the ADSR takes over the release.
          if (!continuingLift) voice.expressionRemaining = 0;
          voice.releaseOwnsGain = true;
        }
        this.envelope(voice, continuingLift ? voice.gain : 0, event.fadeMs ?? (pluckRelease ? pluckTailMs : releaseMs));
        if (pluckRelease) voice.envelopeCurve = "pluck";
        if (voice.timbreEnvelope) {
          voice.timbreEnvelope.stage = "release";
          this.envelope(voice.timbreEnvelope, 0, this.controls.timbreRelease * releaseScale);
          this.transition(voice, voice.frequency);
        }
      }
    }
  }

  normalized(value) { return unitValue(value); }

  // Degrees from the Phase fader, plus the note's share of Phase Random and
  // Pressure → Phase. Offsets past 0° or 180° fold back: the sound depends on
  // |θ| only. Pressure uses the same source as Pressure → Timbre.
  phaseOffsetFor(voice) {
    let degrees = this.controls.phase + (voice.phaseSpread ?? 0) * this.controls.phaseRandom;
    if (this.controls.pressureToPhase && !isBypassMode(this.controls.expressionMode)) {
      const z = usesPressureControls(this.controls.expressionMode)
        ? voice.pressure : (voice.generatedValues ?? voice).pressure;
      if (z != null) degrees += z * this.controls.pressureToPhase;
    }
    return degrees * Math.PI / 180;
  }

  followPressurePhase(voice) {
    if (this.controls.pressureToPhase && !voice.released) voice.osc.setPhaseOffset(this.phaseOffsetFor(voice));
  }

  envelopeTime(milliseconds, velocity) {
    return milliseconds * velocityAttackMultiplier(this.modulation.attackFactor, tangentVelocityCurve(velocity));
  }

  voiceSample(voice) {
    // The envelope advances per sample; spectral targets are sampled once per
    // segment (envelopeSegmentFrames) and at stage boundaries, each followed
    // by a crossfade one segment long.
    const timbreEnvelope = voice.timbreEnvelope;
    if (timbreEnvelope) {
      const stage = timbreEnvelope.stage;
      const moving = timbreEnvelope.remaining > 0;
      this.advanceEnvelope(timbreEnvelope, this.timbreEnvelopeControls, this.controls.timbrePeakOffset);
      if (moving && (this.frame >= voice.nextTimbreFrame || stage !== timbreEnvelope.stage || timbreEnvelope.remaining === 0)) {
        const segment = this.envelopeSegmentFrames(timbreEnvelope);
        voice.nextTimbreFrame = this.frame + segment;
        voice.envelopeSegment = segment;
        this.transition(voice, voice.frequency);
      }
    }
    if (voice.generated && this.frame >= voice.nextGeneratedFrame) {
      voice.nextGeneratedFrame = this.frame + Math.max(1, Math.round(sampleRate * 0.002));
      const values = voice.generated.sample(this.frame * 1000 / sampleRate);
      if (values.pressure !== voice.generatedValues.pressure || values.timbre !== voice.generatedValues.timbre) {
        if (!voice.released) this.addReleasePluck(voice, voice.generatedValues.pressure, values.pressure);
        voice.generatedValues = values;
        this.followPressurePhase(voice);
        this.expressiveGain(voice);
        this.transition(voice, voice.frequency);
      }
    }
    this.advanceEnvelope(voice);
    this.checkHandoffPickups(voice);
    let value = voice.osc.nextSample();
    if (voice.transitionRemaining > 0) {
      const blend = 1 - voice.transitionRemaining / voice.transitionLength;
      value = voice.previous.nextSample() * (1 - blend) + value * blend;
      if (--voice.transitionRemaining === 0) {
        voice.previous = null;
        if (voice.pendingTransition) {
          voice.pendingTransition = false;
          this.transition(voice, voice.frequency, this.frame + 1);
        }
      }
    }
    if (voice.compensationRemaining > 0) {
      voice.compensation += voice.compensationStep;
      if (--voice.compensationRemaining === 0) voice.compensation = voice.compensationTarget;
    }
    if (voice.expressionRemaining > 0) {
      if (voice.pluckFadeLength) {
        const remaining = (voice.expressionRemaining - 1) / voice.pluckFadeLength;
        voice.expressionGain = voice.pluckFadeStart * smoothStep(remaining);
      } else voice.expressionGain += voice.expressionStep;
      if (--voice.expressionRemaining === 0) voice.expressionGain = voice.expressionTarget;
    }
    return value * voice.gain * voice.compensation * voice.expressionGain;
  }

  report() {
    this.port.postMessage({ type: "stats", blocks: this.blocks, frame: this.frame,
      voices: this.voices.size, releaseTails: this.stolenTails.length,
      queued: this.queue.length, lateEvents: this.lateEvents,
      compensatedStarts: this.compensatedStarts, lateBeyondCompensation: this.lateBeyondCompensation,
      droppedEvents: this.droppedEvents, stolenVoices: this.stolenVoices, peak: this.peak });
  }

  process(_inputs, outputs) {
    const channels = outputs[0];
    if (!channels?.length) return true;
    // Keep the event clock tied to the AudioWorklet clock. If a render quantum
    // was skipped while this processor was not scheduled, a private counter
    // would otherwise remain behind and future note frames would wait for it.
    if (typeof currentFrame === "number" && currentFrame !== this.observedFrame) {
      this.frame = currentFrame;
      this.observedFrame = currentFrame;
    }
    let peak = 0;
    let ended = null;
    this.blockFrames = channels[0].length;
    this.advanceGlides(this.blockFrames);
    for (let i = 0; i < channels[0].length; i++, this.frame++) {
      while (this.queue.length && this.queue[0].frame <= this.frame) this.apply(this.queue.shift());
      if (this.volumeRemaining > 0) {
        this.volume += this.volumeStep;
        if (--this.volumeRemaining === 0) this.volume = this.controls.volume;
      }
      let value = 0;
      if (this.voiceListDirty) {
        this.voiceList = [...this.voices.values()];
        this.voiceListDirty = false;
      }
      const voices = this.voiceList;
      for (let v = 0; v < voices.length; v++) {
        const voice = voices[v];
        if (voice.finished) continue;
        value += this.voiceSample(voice);
        if (voice.remaining === 0 && (voice.released || (voice.stage === "sustain" && voice.gain === 0))) {
          voice.finished = true;
          this.voices.delete(voice.id);
          this.voiceListDirty = true;
          (ended ??= []).push(voice.id);
        }
      }
      for (let tail = this.stolenTails.length - 1; tail >= 0; tail--) {
        const voice = this.stolenTails[tail];
        value += this.voiceSample(voice);
        if (voice.remaining === 0) this.stolenTails.splice(tail, 1);
      }
      // Volume Smoothing glides the fader position; the level follows its law.
      value *= NOTE_GAIN * dsfVolumeGain(this.volume);
      if (!Number.isFinite(value)) value = 0;
      peak = Math.max(peak, Math.abs(value));
      for (const channel of channels) channel[i] = value;
    }
    this.peak = peak;
    // One message per block for voices that finished naturally.
    if (ended) this.port.postMessage({ type: "ended", ids: ended });
    if (++this.blocks % 32 === 0) this.report();
    return true;
  }
}
registerProcessor("hexatone-dsf", DsfProcessor);
