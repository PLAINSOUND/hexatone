// A silent side branch of one engine's output, enabled only during measurement.
class OutputOnsetProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.silentFrames = 0;
    this.trace = null;
    this.onset = null;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data.stop) { this.stopped = true; return; }
      if (this.trace) this.finish("superseded");
      this.trace = { id: data.id, earliest: data.frame, expires: data.frame + 2 * sampleRate };
      // The audio graph and the diagnostic port are independently scheduled.
      // Retain a crossing from the requested frame even if its marker arrives late.
      if (this.onset && !this.onset.claimed && this.onset.frame >= data.frame &&
          this.onset.frame <= this.trace.expires) this.claimOnset();
      else if (this.silentFrames < sampleRate * 0.02) this.finish("no-quiet-baseline");
    };
  }
  finish(status) {
    this.port.postMessage({ id: this.trace.id, outputProbeStatus: status });
    this.trace = null;
  }
  claimOnset() {
    this.onset.claimed = true;
    this.port.postMessage({ id: this.trace.id, outputFirstSignalEpochMs: this.onset.epoch,
      outputFirstSignalAudioTime: this.onset.frame / sampleRate, outputProbeStatus: "awaiting-attack-level" });
    if (this.onset.attackFrame !== undefined) this.reportAttack();
  }
  reportAttack() {
    this.port.postMessage({ id: this.trace.id, outputAttackLevelEpochMs: this.onset.attackEpoch,
      outputAttackLevelAudioTime: this.onset.attackFrame / sampleRate, outputProbeStatus: "measured" });
    this.trace = null;
  }
  process([channels], outputs) {
    if (this.stopped) return false;
    const frames = outputs[0][0].length;
    if (this.trace && currentFrame > this.trace.expires)
      this.finish(this.onset?.claimed ? "below-attack-level" : "no-signal");
    for (let i = 0; i < frames; i++) {
      let peak = 0;
      for (let ch = 0; ch < channels.length; ch++) peak = Math.max(peak, Math.abs(channels[ch][i]));
      if (peak < 0.00001) {
        this.silentFrames++;
        if (this.silentFrames === Math.ceil(sampleRate * 0.02)) {
          if (this.trace && this.onset?.claimed) this.finish("below-attack-level");
          this.onset = null;
        }
        continue;
      }
      const frame = currentFrame + i;
      if (this.silentFrames >= sampleRate * 0.02) {
        this.onset = { frame, epoch: Date.now(), claimed: false };
        if (this.trace) {
          if (frame >= this.trace.earliest) this.claimOnset();
          else this.finish("signal-before-scheduled-attack");
        }
      }
      this.silentFrames = 0;
      if (peak >= 0.01 && this.onset && this.onset.attackFrame === undefined) {
        this.onset.attackFrame = frame;
        this.onset.attackEpoch = Date.now();
        if (this.trace && this.onset.claimed) this.reportAttack();
      }
    }
    return true;
  }
}
registerProcessor("hexatone-output-onset", OutputOnsetProcessor);
