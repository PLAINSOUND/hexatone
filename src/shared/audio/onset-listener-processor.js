// Listens to microphone input for note onsets: a level that clears the
// background noise and stays up long enough to be a played note rather than
// the click of a key, mouse button or finger on glass. Each onset is posted
// with the wall-clock time its first quantum was processed, so the main
// thread can compare it with input event times.
const NOISE_FACTOR = 6;
const MIN_THRESHOLD = 0.01;
const SUSTAIN_MS = 25; // shorter bursts are treated as input noise
const REARM_MS = 120; // quiet time before the next onset can start
const NOISE_SMOOTHING = 0.02;

class OnsetListenerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.stopped = false;
    this.noise = 0;
    this.candidate = null; // { frame, epochMs, quanta, peak }
    this.armed = true;
    this.quietQuanta = 0;
    this.port.onmessage = ({ data }) => { if (data.stop) this.stopped = true; };
  }
  process(inputs, outputs) {
    if (this.stopped) return false;
    outputs[0]?.[0]?.fill(0);
    const input = inputs[0] ?? [];
    const length = input[0]?.length ?? 0;
    if (!length) return true;
    let sum = 0;
    for (const channel of input) for (let i = 0; i < length; i++) sum += channel[i] * channel[i];
    const level = Math.sqrt(sum / (length * input.length));
    const quantumMs = length * 1000 / sampleRate;
    const threshold = Math.max(MIN_THRESHOLD, this.noise * NOISE_FACTOR);
    const loud = level >= threshold;
    const quiet = level < threshold / 2;

    if (!this.armed) {
      this.quietQuanta = quiet ? this.quietQuanta + 1 : 0;
      if (this.quietQuanta * quantumMs >= REARM_MS) this.armed = true;
      return true;
    }
    if (this.candidate) {
      if (level >= threshold / 2) {
        this.candidate.quanta++;
        this.candidate.peak = Math.max(this.candidate.peak, level);
        if (this.candidate.quanta * quantumMs >= SUSTAIN_MS) {
          this.port.postMessage({ type: "onset", frame: this.candidate.frame, epochMs: this.candidate.epochMs,
            level: this.candidate.peak, noise: this.noise, threshold });
          this.candidate = null;
          this.armed = false;
          this.quietQuanta = 0;
        }
      } else {
        this.candidate = null; // a short burst: key, button or tap noise
      }
      return true;
    }
    if (loud) {
      this.candidate = { frame: currentFrame, epochMs: Date.now(), quanta: 1, peak: level };
      return true;
    }
    this.noise += (level - this.noise) * NOISE_SMOOTHING;
    return true;
  }
}
registerProcessor("hexatone-onset-listener", OnsetListenerProcessor);
