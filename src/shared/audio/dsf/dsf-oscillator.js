const TWO_PI = 2 * Math.PI;
// Bring brightness forward without a steep onset near zero. This exponent
// anchors the curve before the gentle midpoint darkening below.
const TIMBRE_EXPONENT = 2 * Math.log(1 - 0.67) / Math.log(0.5);
// Phase: a second copy of the waveform, offset by θ, mixed in equal parts.
// Harmonic n is scaled by |cos(nθ/2)|: 0 leaves the sound unchanged, 180°
// cancels every odd harmonic. A glide moves θ sample by sample, so the copy
// runs at most this far off pitch (Hz) and never needs a crossfade.
const PHASE_GLIDE_MAX_HZ = 2.5;
const PHASE_GLIDE_MIN_SECONDS = 0.02;
const PHASE_LEVEL_SECONDS = 0.01;
const MAX_PHASE_LEVEL = 4; // +12 dB
const PHASE_LEVEL_TERMS = 64;

// Finite cosine DSF: sum(r^(n-1) cos(n*phase)), n=1..partials.
// The recurrence fallback avoids cancellation at the geometric singularity.
export function cosineDsf(phase, balance, partials) {
  const x = Math.cos(phase), y = Math.sin(phase);
  return cosineSum(x, y, Math.cos(partials * phase), Math.sin(partials * phase), balance, partials);
}
function cosineSum(x, y, u, v, r, partials, endWeight = r ** partials) {
  const denominator = 1 + r * r - 2 * r * x;
  if (denominator < 1e-8) {
    let sum = 0, weight = 1, real = x, imaginary = y;
    for (let n = 1; n <= partials; n++) {
      sum += weight * real;
      const next = real * x - imaginary * y;
      imaginary = imaginary * x + real * y;
      real = next;
      weight *= r;
    }
    return sum;
  }
  return (x - r - endWeight * (u * x - v * y - r * u)) / denominator;
}

// Port of Rysum's compensated trapezoidal integrator. Partial frequencies are
// capped below OUTPUT Nyquist; 4x internal sampling reduces integration error.
// Fixed-rate decimation is safe here: the source has no above-output-Nyquist
// partials. Spectral/pitch changes are crossfaded by the voice processor.
export class DsfOscillator {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.phase = 0;
    this.phaseStep = 0;
    this.frequency = 0;
    this.balance = 0;
    this.harmonics = 1;
    this.output = 0;
    this.previousInput = 0;
    this.counter = 0;
    // The phase-offset copy ("tap") has its own phasors and integrator. It is
    // off while θ is 0 and no glide runs, so the default sound is unchanged.
    this.tap = false;
    this.phaseOffset = 0;
    this.phaseTarget = 0;
    this.phaseRate = 0;
    this.phaseRemaining = 0;
    this.output2 = 0;
    this.previousInput2 = 0;
    this.compensatePhaseLevel = true;
    this.level = 1;
    this.levelTarget = 1;
    this.levelStep = 0;
    this.levelRemaining = 0;
  }

  // Before the first configure(): the two copies straddle phase 0 (−θ/2 and
  // +θ/2), so their sine-phase sum starts at exactly zero, like one copy.
  setInitialPhaseOffset(theta) {
    if (!Number.isFinite(theta)) return;
    this.phaseOffset = this.phaseTarget = theta;
    this.phaseRate = 0;
    this.phaseRemaining = 0;
    this.tap = theta !== 0;
    this.phase = ((-theta / 2) % TWO_PI + TWO_PI) % TWO_PI;
  }

  // Before the first configure(): move the start on by whole and part
  // cycles, as if the voice had begun that long ago (late-start.js).
  advanceCycles(cycles) {
    if (!Number.isFinite(cycles) || cycles <= 0) return;
    this.phase = (this.phase + TWO_PI * (cycles % 1)) % TWO_PI;
  }

  setPhaseOffset(theta, glide = true) {
    if (!Number.isFinite(theta)) return;
    if (!this.phaseRemaining && theta === this.phaseOffset) return;
    if (!glide || !this.frequency) {
      this.phaseOffset = this.phaseTarget = theta;
      this.phaseRate = 0;
      this.phaseRemaining = 0;
      this.tap = theta !== 0;
      if (this.tap && this.frequency) this.syncTap();
      this.level = this.levelTarget = this.levelFor(theta);
      this.levelRemaining = 0;
      return;
    }
    if (!this.tap) {
      // At θ = 0 the copy is identical to the main oscillator.
      this.tap = true;
      this.x2 = this.x; this.y2 = this.y; this.u2 = this.u; this.v2 = this.v;
      this.output2 = this.output;
      this.previousInput2 = this.previousInput;
    }
    const distance = Math.abs(theta - this.phaseOffset);
    const seconds = Math.max(PHASE_GLIDE_MIN_SECONDS, distance / (TWO_PI * PHASE_GLIDE_MAX_HZ));
    this.phaseTarget = theta;
    this.phaseRemaining = Math.max(1, Math.round(this.sampleRate * seconds));
    this.phaseRate = (theta - this.phaseOffset) / this.phaseRemaining;
    this.prepareTapSteps();
    this.rampLevel(this.levelFor(theta), this.phaseRemaining);
  }

  setPhaseCompensation(enabled) {
    if (this.compensatePhaseLevel === !!enabled) return;
    this.compensatePhaseLevel = !!enabled;
    this.rampLevel(this.levelFor(this.phaseTarget),
      this.phaseRemaining || Math.max(1, Math.round(this.sampleRate * PHASE_LEVEL_SECONDS)));
  }

  rampLevel(target, frames) {
    this.levelTarget = target;
    this.levelRemaining = frames;
    this.levelStep = (target - this.level) / frames;
  }

  // Gain that restores the RMS level lost to cancellation, from the harmonic
  // weights r^(n-1)/n. The first terms are exact; the tail averages cos² = ½.
  levelFor(theta) {
    if (!theta || !this.compensatePhaseLevel || !this.frequency) return 1;
    let kept;
    let total;
    if (this.factor === 1) {
      const c = Math.cos(theta / 2);
      kept = c * c;
      total = 1;
    } else {
      const terms = Math.min(this.harmonics, PHASE_LEVEL_TERMS);
      const r2 = this.balance * this.balance;
      const c = Math.cos(theta / 2), sn = Math.sin(theta / 2);
      let real = c, imaginary = sn, weight = 1;
      kept = 0;
      total = 0;
      for (let n = 1; n <= terms; n++) {
        const power = weight / (n * n);
        total += power;
        kept += power * real * real;
        const next = real * c - imaginary * sn;
        imaginary = imaginary * c + real * sn;
        real = next;
        weight *= r2;
      }
      if (this.harmonics > terms && weight > 0) {
        const tail = weight * (1 / terms - 1 / this.harmonics);
        total += tail;
        kept += tail / 2;
      }
    }
    const ratio = Math.max(kept / total, 1 / (MAX_PHASE_LEVEL * MAX_PHASE_LEVEL));
    return Math.min(MAX_PHASE_LEVEL, 1 / Math.sqrt(ratio));
  }

  // Value of the integrated (sine-phase) series at a phase: the integrator
  // constant that lets a reconfigured or shifted copy continue exactly.
  integratedAt(phase) {
    const kernel = this.pitchKernel;
    let sum = 0;
    let weight = 1;
    const x = Math.cos(phase), y = Math.sin(phase);
    let real = x, imaginary = y;
    for (let n = 1; n <= this.harmonics && weight > 1e-14; n++) {
      const harmonicGain = kernel.harmonicGains[n - 1] ||
        (kernel.harmonicGains[n - 1] = this.gain / Math.tan(n * this.phaseStep / 2));
      sum += weight * harmonicGain * imaginary;
      const next = real * x - imaginary * y;
      imaginary = imaginary * x + real * y;
      real = next;
      weight *= this.balance;
    }
    return sum;
  }

  syncTap() {
    const phase = this.phase + this.phaseOffset;
    this.resetTapPhasors();
    if (this.factor > 1) {
      this.output2 = this.integratedAt(phase - this.phaseStep);
      this.previousInput2 = cosineDsf(phase - this.phaseStep, this.balance, this.harmonics);
    }
    this.prepareTapSteps();
  }

  resetTapPhasors() {
    const phase = this.phase + this.phaseOffset;
    this.x2 = Math.cos(phase);
    this.y2 = Math.sin(phase);
    this.u2 = Math.cos(this.harmonics * phase);
    this.v2 = Math.sin(this.harmonics * phase);
  }

  // While gliding, the copy advances by the main step plus the glide.
  prepareTapSteps() {
    if (!this.frequency) return;
    const step = this.phaseStep + (this.phaseRemaining ? this.phaseRate / this.factor : 0);
    this.gain2 = Math.tan(step / 2);
    this.cosStep2 = Math.cos(step);
    this.sinStep2 = Math.sin(step);
    this.cosEndStep2 = Math.cos(this.harmonics * step);
    this.sinEndStep2 = Math.sin(this.harmonics * step);
  }

  finishPhaseGlide() {
    this.phaseOffset = this.phaseTarget;
    this.phaseRate = 0;
    if (this.phaseOffset === 0) this.tap = false;
    else this.syncTap();
  }

  setFrequency(frequency) {
    return this.configure(frequency, this.timbre ?? 0, this.partials ?? 1024);
  }

  configure(frequency, timbre = 0, partials = 1024) {
    if (!Number.isFinite(frequency) || frequency <= 0 || frequency >= this.sampleRate / 2 ||
        !Number.isFinite(timbre) || timbre < 0 || timbre > 1 || !Number.isInteger(partials) || partials < 1 || partials > 1024)
      return false;
    if (this.frequency === frequency && this.timbre === timbre && this.partials === partials) return true;
    this.frequency = frequency;
    this.timbre = timbre;
    this.partials = partials;
    // Retain the gentle S correction, with a small dip concentrated around
    // the midpoint (−3 points). The dip and its slope vanish at both ends.
    const middle = timbre * (1 - timbre);
    const shapedTimbre = timbre + 0.06 * Math.sin(TWO_PI * timbre) - 0.48 * middle * middle;
    this.harmonics = Math.max(1, Math.min(partials, Math.floor(this.sampleRate * 0.45 / frequency)));
    const baseBalance = 1 - (1 - shapedTimbre) ** TIMBRE_EXPONENT;
    // Few-partial spectra otherwise approach their brightest shape too early.
    // Spread their harmonic weights over more travel, tapering the correction
    // to zero at 16 sounding partials. The 0/1 endpoints remain exact.
    const partialCurve = this.harmonics > 1 ? Math.max(1, 16 / this.harmonics) : 1;
    this.balance = baseBalance ** partialCurve;
    this.factor = this.balance === 0 || this.harmonics === 1 ? 1 : 4;
    this.endWeight = this.balance ** this.harmonics;
    if (!this.pitchKernel || this.pitchKernel.frequency !== frequency ||
        this.pitchKernel.factor !== this.factor || this.pitchKernel.harmonics !== this.harmonics) {
      const step = TWO_PI * frequency / (this.sampleRate * this.factor);
      const gain = Math.tan(step / 2);
      const harmonicGains = new Float64Array(this.factor > 1 ? this.harmonics : 0);
      // Shared by crossfade copies. Pitch values stay fixed; harmonic gains
      // are filled lazily so a dark note need not prepare inaudible partials.
      this.pitchKernel = { frequency, factor: this.factor, harmonics: this.harmonics,
        step, gain, harmonicGains, cosStep: Math.cos(step), sinStep: Math.sin(step),
        cosEndStep: Math.cos(this.harmonics * step), sinEndStep: Math.sin(this.harmonics * step) };
    }
    const kernel = this.pitchKernel;
    this.phaseStep = kernel.step;
    this.gain = kernel.gain;
    this.cosStep = kernel.cosStep;
    this.sinStep = kernel.sinStep;
    this.cosEndStep = kernel.cosEndStep;
    this.sinEndStep = kernel.sinEndStep;
    // Reconstruct the integration constant at the existing phase, rather than
    // resetting the waveform or carrying a DC error into the new spectrum.
    this.output = this.factor > 1 ? this.integratedAt(this.phase - this.phaseStep) : 0;
    this.previousInput = cosineDsf(this.phase - this.phaseStep, this.balance, this.harmonics);
    this.resetPhasors();
    if (this.tap) {
      this.syncTap();
      const level = this.levelFor(this.phaseTarget);
      if (this.phaseRemaining) this.rampLevel(level, this.phaseRemaining);
      else { this.level = this.levelTarget = level; this.levelRemaining = 0; }
    }
    return true;
  }

  resetPhasors() {
    this.x = Math.cos(this.phase);
    this.y = Math.sin(this.phase);
    this.u = Math.cos(this.harmonics * this.phase);
    this.v = Math.sin(this.harmonics * this.phase);
    if (this.tap) this.resetTapPhasors();
  }

  copyFrom(oscillator) { return Object.assign(this, oscillator); }

  clone() { return new DsfOscillator(this.sampleRate).copyFrom(this); }

  nextSample() {
    if (!this.frequency) return 0;
    const tap = this.tap;
    let sample = 0;
    if (this.factor === 1) {
      sample = Math.sin(this.phase);
      if (tap) {
        sample = 0.5 * (sample + Math.sin(this.phase + this.phaseOffset));
        if (this.phaseRemaining) this.phaseOffset += this.phaseRate;
      }
      this.phase = (this.phase + this.phaseStep) % TWO_PI;
      return this.finishSample(sample);
    }
    const glide = this.phaseRemaining ? this.phaseRate / this.factor : 0;
    for (let step = 0; step < this.factor; step++) {
      const input = cosineSum(this.x, this.y, this.u, this.v, this.balance, this.harmonics, this.endWeight);
      this.output += this.gain * (this.previousInput + input);
      this.previousInput = input;
      if (tap) {
        const input2 = cosineSum(this.x2, this.y2, this.u2, this.v2, this.balance, this.harmonics, this.endWeight);
        this.output2 += this.gain2 * (this.previousInput2 + input2);
        this.previousInput2 = input2;
        if (step === 0) sample = 0.5 * (this.output + this.output2);
        const x2 = this.x2 * this.cosStep2 - this.y2 * this.sinStep2;
        this.y2 = this.y2 * this.cosStep2 + this.x2 * this.sinStep2;
        this.x2 = x2;
        const u2 = this.u2 * this.cosEndStep2 - this.v2 * this.sinEndStep2;
        this.v2 = this.v2 * this.cosEndStep2 + this.u2 * this.sinEndStep2;
        this.u2 = u2;
        this.phaseOffset += glide;
      } else if (step === 0) sample = this.output;
      const x = this.x * this.cosStep - this.y * this.sinStep;
      this.y = this.y * this.cosStep + this.x * this.sinStep;
      this.x = x;
      const u = this.u * this.cosEndStep - this.v * this.sinEndStep;
      this.v = this.v * this.cosEndStep + this.u * this.sinEndStep;
      this.u = u;
      this.phase = (this.phase + this.phaseStep) % TWO_PI;
      if (++this.counter % 512 === 0) this.resetPhasors();
    }
    return this.finishSample(sample);
  }

  finishSample(sample) {
    if (this.phaseRemaining && --this.phaseRemaining === 0) this.finishPhaseGlide();
    if (this.levelRemaining) {
      this.level += this.levelStep;
      if (--this.levelRemaining === 0) this.level = this.levelTarget;
    }
    return this.level === 1 ? sample : sample * this.level;
  }
}
