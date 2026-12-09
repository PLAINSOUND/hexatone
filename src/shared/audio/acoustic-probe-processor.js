// Plays short clicks and detects them in the microphone input, all on one
// AudioContext timeline: delay = detection frame - emission frame. This spans
// output buffering, the speaker-to-microphone path and input buffering.
const CLICK_HZ = 2000;
const CLICK_MS = 3;
const NOISE_WINDOW_MS = 100;
// A detection must clear the pre-click noise by this factor and an absolute floor.
const NOISE_FACTOR = 6;
const MIN_THRESHOLD = 0.01;

class AcousticProbeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.clicks = [];
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data.stop) { this.stopped = true; return; }
      if (!data.start) return;
      const { count, intervalMs, leadMs, timeoutMs, amplitude } = data.start;
      const interval = Math.round(intervalMs * sampleRate / 1000);
      const first = currentFrame + Math.round(leadMs * sampleRate / 1000);
      this.amplitude = amplitude;
      this.clickFrames = Math.round(CLICK_MS * sampleRate / 1000);
      this.noiseFrames = Math.round(NOISE_WINDOW_MS * sampleRate / 1000);
      this.timeoutFrames = Math.round(timeoutMs * sampleRate / 1000);
      this.clicks = Array.from({ length: count }, (_, index) => ({ index, emit: first + index * interval,
        noise: 0, done: false }));
    };
  }
  clickSample(offset) {
    // Hann-windowed tone burst: broadband enough to detect, without a DC step.
    const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * offset / this.clickFrames);
    return this.amplitude * window * Math.sin(2 * Math.PI * CLICK_HZ * offset / sampleRate);
  }
  process(inputs, outputs) {
    if (this.stopped) return false;
    const output = outputs[0][0];
    const input = inputs[0] ?? [];
    for (let i = 0; i < output.length; i++) {
      const frame = currentFrame + i;
      let level = 0;
      for (let ch = 0; ch < input.length; ch++) level = Math.max(level, Math.abs(input[ch][i]));
      output[i] = 0;
      for (const click of this.clicks) {
        if (click.done) continue;
        const offset = frame - click.emit;
        if (offset >= 0 && offset < this.clickFrames) output[i] = this.clickSample(offset);
        if (offset < 0) {
          if (offset >= -this.noiseFrames) click.noise = Math.max(click.noise, level);
          continue;
        }
        const threshold = Math.max(MIN_THRESHOLD, click.noise * NOISE_FACTOR);
        if (level >= threshold) {
          click.done = true;
          this.port.postMessage({ type: "click", index: click.index, emitFrame: click.emit,
            detectFrame: frame, delayMs: offset * 1000 / sampleRate, level, noise: click.noise, threshold });
        } else if (offset > this.timeoutFrames) {
          click.done = true;
          this.port.postMessage({ type: "click", index: click.index, emitFrame: click.emit,
            missed: true, noise: click.noise, threshold });
        }
      }
    }
    if (this.clicks.length && this.clicks.every(click => click.done)) {
      this.clicks = [];
      this.port.postMessage({ type: "done" });
    }
    return true;
  }
}
registerProcessor("hexatone-acoustic-probe", AcousticProbeProcessor);
