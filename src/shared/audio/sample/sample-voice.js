// One Internal Sounds voice, rendered sample by sample in the worklet.
//
// It reproduces the Web Audio graph the engine used before, node for node:
//   AudioBufferSourceNode (linear interpolation, loop, playbackRate)
//   → envelope gain (attack) → expression gain (velocity, aftertouch)
//   → lowpass BiquadFilterNode (optional) → gate (patch rise, release, fade)
// No worklet globals and no allocation while rendering, so tests can run it
// directly.

const TWO_PI = 2 * Math.PI;
// BiquadFilterNode lowpass with Q = 1, which Web Audio reads in dB.
const FILTER_Q_DB = 1;
// While the cutoff moves, coefficients are recomputed this often (samples).
const FILTER_UPDATE_FRAMES = 8;

// AudioParam.setTargetAtTime, one sample at a time.
const oneMinusExp = (timeConstantSeconds, sampleRate) =>
  timeConstantSeconds > 0 ? 1 - Math.exp(-1 / (timeConstantSeconds * sampleRate)) : 1;

/**
 * A decoded zone: one Float32Array per channel (1 or 2) at the context rate,
 * with loop points in seconds as the instrument lists them (0 = whole buffer).
 */
export function sampleZone(channels, sampleRate, { loop = false, loopStart = 0, loopEnd = 0 } = {}) {
  const length = channels[0]?.length ?? 0;
  // AudioBufferSourceNode's rule: loop points that do not make a valid loop
  // (end 0, end past the buffer, start not before end) loop the whole buffer.
  const valid = loopEnd > 0 && loopStart >= 0 && loopStart < loopEnd && loopEnd * sampleRate <= length;
  const start = valid ? loopStart * sampleRate : 0;
  const end = valid ? loopEnd * sampleRate : length;
  return { left: channels[0], right: channels[1] ?? channels[0], length, loop, loopStart: start, loopEnd: end };
}

export class SampleVoice {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.filterLeft = new Float64Array(4);
    this.filterRight = new Float64Array(4);
    this.reset();
  }

  reset() {
    this.zone = null;
    this.active = false;
    this.position = 0;
    this.rate = 1;
    this.rateTarget = 1;
    this.rateCoefficient = 1;
    this.envelope = 0;
    this.envelopeStep = 0;
    this.envelopeRemaining = 0;
    this.expression = 0;
    this.expressionTarget = 0;
    this.expressionCoefficient = 1;
    this.gate = 1;
    this.gateStep = 0;
    this.gateRemaining = 0;
    this.stopIn = -1;
    this.filtered = false;
    this.cutoff = 0;
    this.cutoffTarget = 0;
    this.cutoffCoefficient = 1;
    this.filterCountdown = 0;
    this.filterLeft.fill(0);
    this.filterRight.fill(0);
    this.left = 0;
    this.right = 0;
  }

  /**
   * zone: from sampleZone(); rate: playback rate; gain: expression gain at the
   * attack (instrument gain × velocity); attackFrames: linear rise of the
   * envelope (0 = step); cutoff: Hz, or null without a filter; riseFrames:
   * patch rise of the gate (0 = none); skip: frames to catch up (late-start.js).
   */
  start({ zone, rate, gain, attackFrames = 0, cutoff = null, riseFrames = 0, skip = 0 }) {
    this.reset();
    this.zone = zone;
    this.active = true;
    this.rate = this.rateTarget = rate;
    this.expression = this.expressionTarget = gain;
    if (attackFrames > 0) {
      this.envelope = 0;
      this.envelopeStep = 1 / attackFrames;
      this.envelopeRemaining = attackFrames;
    } else this.envelope = 1;
    if (riseFrames > 0) {
      this.gate = 0;
      this.gateStep = 1 / riseFrames;
      this.gateRemaining = riseFrames;
    }
    if (cutoff != null) {
      this.filtered = true;
      this.cutoff = this.cutoffTarget = cutoff;
      this.updateFilter();
    }
    if (skip > 0) {
      this.position = skip * rate;
      this.wrap();
      if (!zone.loop && this.position >= zone.length) this.active = false;
    }
  }

  // Large jumps step; others glide with the given time constant.
  setRate(rate, timeConstantSeconds) {
    this.rateTarget = rate;
    if (!(timeConstantSeconds > 0)) this.rate = rate;
    this.rateCoefficient = oneMinusExp(timeConstantSeconds, this.sampleRate);
  }

  setExpression(gain, timeConstantSeconds) {
    this.expressionTarget = gain;
    this.expressionCoefficient = oneMinusExp(timeConstantSeconds, this.sampleRate);
  }

  setCutoff(hz, timeConstantSeconds) {
    if (!this.filtered) return;
    this.cutoffTarget = hz;
    this.cutoffCoefficient = oneMinusExp(timeConstantSeconds, this.sampleRate);
  }

  // Note-off: freeze the expression gain, then a linear gate ramp from its
  // level now to 0 over `frames`, ending the voice there (frames 0 = at once).
  release(frames) {
    this.expressionTarget = this.expression;
    this.expressionCoefficient = 0;
    this.fadeOut(frames);
  }

  // Patch fades and steals: the gate falls linearly; expression keeps moving.
  fadeOut(frames) {
    if (frames <= 0) { this.gate = 0; this.gateRemaining = 0; this.stopIn = 0; return; }
    this.gateStep = -this.gate / frames;
    this.gateRemaining = frames;
    this.stopIn = frames;
  }

  updateFilter() {
    const sampleRate = this.sampleRate;
    const frequency = Math.max(10, Math.min(this.cutoff, sampleRate / 2 - 1));
    const w0 = TWO_PI * frequency / sampleRate;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * 10 ** (FILTER_Q_DB / 20));
    const a0 = 1 + alpha;
    this.b0 = (1 - cos) / 2 / a0;
    this.b1 = (1 - cos) / a0;
    this.a1 = -2 * cos / a0;
    this.a2 = (1 - alpha) / a0;
  }

  wrap() {
    const zone = this.zone;
    if (!zone.loop) return;
    const span = zone.loopEnd - zone.loopStart;
    if (span <= 0) return;
    if (this.position >= zone.loopEnd) this.position = zone.loopStart + (this.position - zone.loopStart) % span;
  }

  /** Renders one frame into this.left / this.right. Returns false once ended. */
  next() {
    if (!this.active) { this.left = this.right = 0; return false; }
    const zone = this.zone;
    if (this.stopIn === 0 || (!zone.loop && this.position >= zone.length)) {
      this.active = false;
      this.left = this.right = 0;
      return false;
    }
    // Source: linear interpolation, as Chrome's AudioBufferSourceNode. The
    // second frame wraps to the loop start, or holds at the buffer's end.
    const index = Math.floor(this.position);
    const fraction = this.position - index;
    let nextIndex = index + 1;
    if (zone.loop ? nextIndex >= zone.loopEnd : nextIndex >= zone.length)
      nextIndex = zone.loop ? Math.floor(zone.loopStart) : index;
    const l0 = zone.left[index], r0 = zone.right[index];
    let left = l0 + (zone.left[nextIndex] - l0) * fraction;
    let right = r0 + (zone.right[nextIndex] - r0) * fraction;

    const gain = this.envelope * this.expression;
    left *= gain;
    right *= gain;

    if (this.filtered) {
      if (this.cutoff !== this.cutoffTarget) {
        this.cutoff += (this.cutoffTarget - this.cutoff) * this.cutoffCoefficient;
        if (Math.abs(this.cutoffTarget - this.cutoff) < 1e-3) this.cutoff = this.cutoffTarget;
        if (--this.filterCountdown <= 0 || this.cutoff === this.cutoffTarget) {
          this.updateFilter();
          this.filterCountdown = FILTER_UPDATE_FRAMES;
        }
      }
      left = this.biquad(this.filterLeft, left);
      right = this.biquad(this.filterRight, right);
    }

    this.left = left * this.gate;
    this.right = right * this.gate;

    // Advance parameters and the playhead for the next frame.
    if (this.envelopeRemaining > 0) {
      if (--this.envelopeRemaining === 0) this.envelope = 1;
      else this.envelope += this.envelopeStep;
    }
    if (this.gateRemaining > 0) {
      if (--this.gateRemaining === 0) this.gate = this.gateStep < 0 ? 0 : 1;
      else this.gate += this.gateStep;
    }
    if (this.stopIn > 0) this.stopIn--;
    if (this.expression !== this.expressionTarget)
      this.expression += (this.expressionTarget - this.expression) * this.expressionCoefficient;
    if (this.rate !== this.rateTarget) {
      this.rate += (this.rateTarget - this.rate) * this.rateCoefficient;
      if (Math.abs(this.rateTarget - this.rate) < 1e-12) this.rate = this.rateTarget;
    }
    this.position += this.rate;
    this.wrap();
    return true;
  }

  // Direct form I: state [x1, x2, y1, y2].
  biquad(state, x) {
    const y = this.b0 * x + this.b1 * state[0] + this.b0 * state[1] - this.a1 * state[2] - this.a2 * state[3];
    state[1] = state[0];
    state[0] = x;
    state[3] = state[2];
    state[2] = y;
    return y;
  }
}
