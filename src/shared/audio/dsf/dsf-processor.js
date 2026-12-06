import { createDsfYzEnvelope } from "./generated-yz.js";
import { DsfOscillator } from "./dsf-oscillator.js";
import { dsfLoudnessGain } from "./equal-loudness.js";
import { normalizeDsfControls } from "./controls.js";
import { compileDsfModulation, velocityCurve, tangentVelocityCurve, velocityVolumeMultiplier, velocityMultiplier,
  relativeTimbreOffset, expressionYTimbre, unitValue } from "./modulation.js";

const MAX_VOICES = 64;
const MAX_QUEUE = 4096;
const TRANSITION_SECONDS = 0.01;
function pressureResponse(depth, pressure) {
  if (!depth || !pressure) return 0;
  if (depth <= 1) return 1 - depth * (1 - pressure);
  return pressure + (depth - 1) * Math.max(0, 2 * pressure - 1) ** 3;
}

function pressureRampFrames(depth) {
  const scale = depth > 0 ? Math.min(1, 10 * depth) + Math.max(0, depth - 1) : 1;
  return Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS * scale));
}

const smoothStep = t => t * t * (3 - 2 * t);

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
    this.stolenTails = [];
    this.queue = [];
    this.frame = typeof currentFrame === "number" ? currentFrame : 0;
    this.epoch = 0;
    this.blocks = 0;
    this.lateEvents = 0;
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
      this.stolenTails.length = 0;
      this.port.postMessage({ type: "cleared", ack: data.ack });
      return;
    }
    if (data.epoch != null && data.epoch !== this.epoch) return;
    if (data.command === "controls") {
      const controls = normalizeDsfControls(data.controls);
      if (controls.bypassEnvelopesAndVelocity) {
        controls.volumeEnvelope = controls.timbreEnvelope = false;
        controls.velocityToVolume = controls.velocityToTimbre = controls.velocityToAttack = controls.releaseVelocityToRelease = 0;
        controls.velocity = controls.releaseVelocity = false;
        controls.pressureToVolume = controls.pressureToTimbre = controls.expressionY = 0;
        controls.generateYZ = false;
        controls.releaseAmount = controls.timbreLag = 0;
      }
      const sustainChanged = this.controls.sustain !== controls.sustain;
      const velocityChanged = this.controls.velocityToVolume !== controls.velocityToVolume;
      const volumeEnvelopeChanged = this.controls.volumeEnvelope !== controls.volumeEnvelope;
      const timbrePeakOffsetChanged = this.controls.timbrePeakOffset !== controls.timbrePeakOffset ||
        this.controls.timbreEnvelope !== controls.timbreEnvelope;
      const timbreSustainOffsetChanged = this.controls.timbreSustainOffset !== controls.timbreSustainOffset;
      const generationChanged = controls.generateYZ !== this.controls.generateYZ;
      const spectrumChanged = controls.bypassEnvelopesAndVelocity !== this.controls.bypassEnvelopesAndVelocity || generationChanged || this.controls.velocityToTimbre !== controls.velocityToTimbre || timbrePeakOffsetChanged || timbreSustainOffsetChanged ||
        this.controls.releaseAmount !== controls.releaseAmount || this.controls.timbreLag !== controls.timbreLag || this.controls.timbre !== controls.timbre || this.controls.partials !== controls.partials ||
        this.controls.pressureToTimbre !== controls.pressureToTimbre || this.controls.expressionY !== controls.expressionY;
      const pressureChanged = controls.bypassEnvelopesAndVelocity !== this.controls.bypassEnvelopesAndVelocity || generationChanged || this.controls.pressureToVolume !== controls.pressureToVolume;
      const compensationChanged = this.controls.iso226 !== controls.iso226;
      const volumeChanged = this.controls.volume !== controls.volume;
      this.controls = controls;
      this.prepareControls();
      if (volumeChanged) {
        this.volumeRemaining = Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS));
        this.volumeStep = (this.controls.volume - this.volume) / this.volumeRemaining;
      }
      if (!spectrumChanged && !pressureChanged && !compensationChanged && !sustainChanged && !volumeEnvelopeChanged && !velocityChanged) return;
      for (const voice of this.voices.values()) {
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
        if (generationChanged && (!controls.generateYZ || !voice.released)) this.initGenerated(voice);
        if (spectrumChanged) this.transition(voice, voice.frequency);
        if (pressureChanged) this.expressiveGain(voice);
        if (compensationChanged) this.compensate(voice);
        if (!voice.released && volumeEnvelopeChanged) {
          voice.stage = controls.volumeEnvelope ? "attack" : "sustain";
          this.envelope(voice, this.attackLevel(voice), controls.volumeEnvelope
            ? this.envelopeTime(controls.attack, voice.velocity, voice.velocityCurve) : TRANSITION_SECONDS * 1000);
          this.advanceEnvelopeStage(voice);
        } else if (!voice.released && (velocityChanged || (controls.volumeEnvelope && sustainChanged && voice.stage !== "attack"))) {
          const target = this.attackLevel(voice) * (!controls.volumeEnvelope || voice.stage === "attack" ? 1 : this.controls.sustain);
          this.envelope(voice, target,
            voice.remaining > 0 ? voice.remaining * 1000 / sampleRate : TRANSITION_SECONDS * 1000);
        }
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

  attackLevel(voice) {
    return velocityVolumeMultiplier(this.modulation.volumeMaximum, tangentVelocityCurve(voice.velocity));
  }

  pressureTimbreTarget(voice) {
    const z = (voice.generatedValues ?? voice).pressure;
    if (this.controls.bypassEnvelopesAndVelocity) return 1;
    if (z == null) return 1;
    const depth = this.controls.pressureToTimbre;
    // Spread the extra light-touch brightness across the stroke. The maximum
    // slope below unity depth is two, even at the first positive Z value.
    if (depth > 0 && depth < 1) return z + (1 - depth) * z * (1 - z);
    if (depth > 1) {
      // Keep the half-pressure anchor and full boost, easing into both ends.
      const upper = Math.max(0, 2 * z - 1);
      return z + (depth - 1) * upper * upper * (3 - 2 * upper);
    }
    return pressureResponse(depth, z);
  }

  timbreFor(voice, mapped = this.pressureTimbreTarget(voice)) {
    const expression = voice.generatedValues ?? voice;
    const yOffset = expressionYTimbre(this.modulation, expression.timbre);
    const base = this.controls.timbre + relativeTimbreOffset(this.controls.timbre, yOffset);
    if (this.controls.bypassEnvelopesAndVelocity) return unitValue(base);
    const envelopeTimbre = this.controls.timbreEnvelope && voice.timbreEnvelope
      ? voice.timbreEnvelope.gain : 0;
    // Expression shifts the base first; the envelope then spans the available
    // room on either side of that base and releases back to it.
    const envelopeOffset = relativeTimbreOffset(base, envelopeTimbre);
    const velocityOffset = this.modulation.timbreDepth * tangentVelocityCurve(voice.velocity);
    const shaped = unitValue(base + envelopeOffset + velocityOffset);
    return unitValue(shaped * (this.controls.pressureToTimbre ? mapped : 1));
  }

  prepareControls() {
    const c = this.controls;
    this.modulation = compileDsfModulation(c);
    // The bright transient dies out first, leaving the pitched oscillator ringing.
    this.pluckFrames = Math.max(1, Math.round(sampleRate * .050));

    this.pluckAttackFrames = Math.max(1, Math.round(sampleRate * c.releaseSpeed / 1000));
    this.pluckVolumeFrames = Math.round(sampleRate * c.releaseDuration / 1000);
    // Off fades sounding voices to silence using the full transition time.
    this.pressureRampFrames = pressureRampFrames(c.pressureToVolume);
    this.timbreRampFrames = pressureRampFrames(c.pressureToTimbre);
    this.timbreEnvelopeControls = { attack: c.timbreAttack, decay: c.timbreDecay,
      sustainTarget: c.timbreSustainOffset, release: c.timbreRelease };
  }

  initTimbreEnvelope(voice) {
    if (!this.controls.timbreEnvelope || (!this.controls.timbrePeakOffset && !this.controls.timbreSustainOffset)) return;
    // Here gain is a signed relative offset, not an amplitude multiplier.
    const state = { gain: 0, stage: "attack" };
    this.envelope(state, this.controls.timbrePeakOffset, this.envelopeTime(this.controls.timbreAttack, voice.velocity, voice.velocityCurve));
    this.advanceEnvelopeStage(state, this.timbreEnvelopeControls, this.controls.timbrePeakOffset);
    voice.timbreEnvelope = state;
    voice.nextTimbreFrame = this.frame + Math.max(1, Math.round(sampleRate * 0.002));
  }

  initGenerated(voice) {
    const time = this.frame * 1000 / sampleRate;
    voice.generated = this.controls.generateYZ ? createDsfYzEnvelope(voice.velocity, time) : null;
    if (voice.generated && voice.pressure > 0) voice.generated.pressure(voice.pressure, time);
    voice.generatedValues = voice.generated?.sample(time) ?? null;
    voice.nextGeneratedFrame = this.frame;
  }

  pressureLevel(voice) {
    if (this.controls.bypassEnvelopesAndVelocity) return 1;
    const pressure = (voice.generatedValues ?? voice).pressure;
    if (!this.controls.bypassEnvelopesAndVelocity && (pressure == null || !this.controls.pressureToVolume)) return 1;
    return pressureResponse(this.controls.pressureToVolume, pressure);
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
    if (!this.controls.releaseAmount || previousPressure == null || pressure == null) return;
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
    voice.pluckVolumeEnd = this.frame + this.pluckVolumeFrames;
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
    voice.pluckPeakFrame = this.frame + this.pluckAttackFrames;
    // Hold each position. The S-shaped decay begins only at finger-off.
    voice.pluckEnd = pressure === 0 ? voice.pluckPeakFrame + this.pluckFrames : Infinity;
  }

  expressiveGain(voice) {
    if (voice.releaseOwnsGain) return;
    const target = this.pressureLevel(voice);
    if (!this.pressureRampFrames) {
      voice.expressionGain = voice.expressionTarget = target;
      voice.expressionRemaining = 0;
      return;
    }
    if (target === voice.expressionTarget) return;
    voice.expressionTarget = target;
    voice.pluckFadeLength = 0;
    voice.expressionRemaining = this.pressureRampFrames;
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
    const plucking = voice.pluckEnd > frame && this.controls.releaseAmount > 0;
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
      const segment = frame < voice.pluckPeakFrame
        ? Math.min(sampleRate * .001, this.pluckAttackFrames / 4) : sampleRate * .001;
      duration = Math.min(duration, Math.max(1, Math.round(segment)), boundary - frame);
    }
    if (delta) {
      // Keep the intended smoothing time, but render it in short crossfades.
      // A newer MIDI value can redirect the next segment from its live position.
      const range = Math.max(1, this.controls.pressureToTimbre);
      if (voice.pressureRampTarget !== target || voice.pressureRampLag !== this.controls.timbreLag ||
          voice.pressureRampTime !== this.timbreRampFrames) {
        let travel = this.timbreRampFrames;
        if (this.controls.timbreLag) {
          const start = this.timbreFor(voice, voice.mappedPressureTimbre);
          const end = this.timbreFor(voice, target);
          const available = this.timbreFor(voice, range) - this.timbreFor(voice, 0);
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
      timbre += (1 - timbre) * this.controls.releaseAmount * this.pluckLevelAt(voice, frame + duration);
      if (frame + duration < voice.pluckPeakFrame || Number.isFinite(voice.pluckEnd)) voice.pendingTransition = true;
    }
    if (!voice.pendingTransition && voice.osc.frequency === frequency && voice.osc.timbre === timbre &&
        voice.osc.partials === this.controls.partials) return;
    if (voice.osc.timbre === timbre && !voice.pendingTransition) duration = Math.max(1, Math.round(sampleRate * TRANSITION_SECONDS));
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
        stage: this.controls.volumeEnvelope === false ? "sustain" : "attack" };
      voice.velocityCurve = velocityCurve(voice.velocity);
      this.initGenerated(voice);
      this.initTimbreEnvelope(voice);
      const hasPressure = voice.generatedValues != null || voice.pressure != null;
      voice.mappedPressureTimbre = this.controls.timbreLag && hasPressure ? 0 : this.pressureTimbreTarget(voice);
      osc.configure(event.frequency, this.timbreFor(voice, voice.mappedPressureTimbre), this.controls.partials);
      if (!this.controls.bypassEnvelopesAndVelocity && this.controls.timbreLag) this.transition(voice, event.frequency);
      voice.expressionGain = this.pressureLevel(voice);
      voice.expressionTarget = voice.expressionGain;
      voice.compensation = this.compensationFor(event.frequency);
      voice.compensationTarget = voice.compensation;
      this.envelope(voice, this.attackLevel(voice), this.controls.volumeEnvelope === false
        ? (this.controls.bypassEnvelopesAndVelocity ? 0 : 1) : this.envelopeTime(this.controls.attack, voice.velocity, voice.velocityCurve));
      this.advanceEnvelopeStage(voice);
      this.voices.set(event.id, voice);
    } else {
      const voice = this.voices.get(event.id);
      if (!voice) return;
      if (event.command === "frequency" && !voice.released) this.transition(voice, event.frequency);
      if (event.command === "expression" && !voice.released) {
        // A legato snapshot can explicitly clear Z. A Y-only event preserves it.
        const pressure = event.pressure === null ? undefined :
          Number.isFinite(event.pressure) ? this.normalized(event.pressure) : voice.pressure;
        const timbre = Number.isFinite(event.timbre) ? this.normalized(event.timbre) : voice.timbre;
        const pressureChanged = pressure !== voice.pressure;
        const timbreChanged = timbre !== voice.timbre;
        if (!pressureChanged && !timbreChanged) return;
        // Retain controller positions for live enabling, but do no modulation
        // or oscillator work for sources whose amount is zero.
        if (!voice.generated) this.addReleasePluck(voice, voice.pressure, pressure);
        voice.pressure = pressure;
        voice.timbre = timbre;
        if (voice.generated) {
          if (pressureChanged && pressure != null) voice.generated.pressure(pressure, this.frame * 1000 / sampleRate);
          return;
        }
        if (pressureChanged && (this.controls.bypassEnvelopesAndVelocity || this.controls.pressureToVolume > 0)) this.expressiveGain(voice);
        if ((pressureChanged && (this.controls.pressureToTimbre > 0 || this.controls.releaseAmount > 0)) ||
            (timbreChanged && this.controls.expressionY > 0)) this.transition(voice, voice.frequency);
      }
      if (event.command === "stop" && !voice.released) {
        if (event.fadeMs == null && this.controls.releaseAmount) {
          this.addReleasePluck(voice, (voice.generatedValues ?? voice).pressure, 0);
          if (voice.pluckEnd > this.frame) this.transition(voice, voice.frequency);
        }
        voice.generated?.release(event.velocity ?? 0, this.frame * 1000 / sampleRate);
        voice.released = true;
        voice.stage = "release";
        const releaseScale = velocityMultiplier(this.modulation.release, velocityCurve(event.velocity));
        const gateReleaseMs = this.controls.bypassEnvelopesAndVelocity ? this.pressureRampFrames * 1000 / sampleRate : 4;
        const releaseMs = this.controls.volumeEnvelope === false ? gateReleaseMs : this.controls.release * releaseScale;
        const pluckTailMs = Math.max(0, (voice.pluckVolumeEnd ?? 0) - this.frame) * 1000 / sampleRate;
        const pluckRelease = !this.controls.volumeEnvelope && event.fadeMs == null && this.controls.releaseAmount > 0 && voice.pluckVolumeEnd != null;
        const continuingLift = pluckRelease && voice.pluckFadeLength > 0 &&
          voice.expressionRemaining === Math.max(0, voice.pluckVolumeEnd - this.frame);
        if (pluckRelease || this.controls.volumeEnvelope) {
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

  envelopeTime(milliseconds, velocity, curve = velocityCurve(velocity)) {
    return milliseconds * velocityMultiplier(this.modulation.attack, curve);
  }

  voiceSample(voice) {
    // The envelope advances per sample; spectral targets are sampled every
    // 2 ms and at stage boundaries, then use the existing smooth crossfade.
    const timbreEnvelope = voice.timbreEnvelope;
    if (timbreEnvelope) {
      const stage = timbreEnvelope.stage;
      const moving = timbreEnvelope.remaining > 0;
      this.advanceEnvelope(timbreEnvelope, this.timbreEnvelopeControls, this.controls.timbrePeakOffset);
      if (moving && (this.frame >= voice.nextTimbreFrame || stage !== timbreEnvelope.stage || timbreEnvelope.remaining === 0)) {
        voice.nextTimbreFrame = this.frame + Math.max(1, Math.round(sampleRate * 0.002));
        this.transition(voice, voice.frequency);
      }
    }
    if (voice.generated && this.frame >= voice.nextGeneratedFrame) {
      voice.nextGeneratedFrame = this.frame + Math.max(1, Math.round(sampleRate * 0.002));
      const values = voice.generated.sample(this.frame * 1000 / sampleRate);
      if (values.pressure !== voice.generatedValues.pressure || values.timbre !== voice.generatedValues.timbre) {
        if (!voice.released) this.addReleasePluck(voice, voice.generatedValues.pressure, values.pressure);
        voice.generatedValues = values;
        this.expressiveGain(voice);
        this.transition(voice, voice.frequency);
      }
    }
    this.advanceEnvelope(voice);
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
      droppedEvents: this.droppedEvents, stolenVoices: this.stolenVoices, peak: this.peak });
  }

  process(_inputs, outputs) {
    const channels = outputs[0];
    if (!channels?.length) return true;
    let peak = 0;
    for (let i = 0; i < channels[0].length; i++, this.frame++) {
      while (this.queue.length && this.queue[0].frame <= this.frame) this.apply(this.queue.shift());
      if (this.volumeRemaining > 0) {
        this.volume += this.volumeStep;
        if (--this.volumeRemaining === 0) this.volume = this.controls.volume;
      }
      let value = 0;
      for (const voice of this.voices.values()) {
        value += this.voiceSample(voice);
        if (voice.remaining === 0 && (voice.released || (voice.stage === "sustain" && voice.gain === 0))) {
          this.voices.delete(voice.id);
          this.port.postMessage({ type: "ended", id: voice.id });
        }
      }
      for (let tail = this.stolenTails.length - 1; tail >= 0; tail--) {
        const voice = this.stolenTails[tail];
        value += this.voiceSample(voice);
        if (voice.remaining === 0) this.stolenTails.splice(tail, 1);
      }
      value *= NOTE_GAIN * this.volume;
      if (!Number.isFinite(value)) value = 0;
      peak = Math.max(peak, Math.abs(value));
      for (const channel of channels) channel[i] = value;
    }
    this.peak = peak;
    if (++this.blocks % 32 === 0) this.report();
    return true;
  }
}
registerProcessor("hexatone-dsf", DsfProcessor);
