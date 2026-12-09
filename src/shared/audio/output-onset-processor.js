// A silent side branch of one engine's output, enabled only during measurement.
// One tap per AudioContext also watches render timing (see observeRender).

// Wall-clock time minus audio time normally moves within one device buffer
// period. A rise beyond this many milliseconds above its recent minimum means
// the render thread fell behind real time (a stall or underrun).
const RENDER_STALL_MS = 75;
// Lets the baseline follow slow device/system clock drift (1 ms per second).
const BASELINE_CREEP = 0.001;
const MAX_INDUCED_STALL_MS = 1000;

class OutputOnsetProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.silentFrames = 0;
    this.trace = null;
    this.onset = null;
    this.stopped = false;
    this.render = null;
    this.inducedStallMs = 0;
    this.port.onmessage = ({ data }) => {
      if (data.stop) { this.stopped = true; return; }
      if (data.watchRender !== undefined) {
        this.render = data.watchRender ? { lastWall: null } : null;
        return;
      }
      // Block from the message handler, as an immediate SoundFont load does.
      // Used while every context is suspended, so no render call is pending.
      if (data.blockPortMs !== undefined) {
        const requestedMs = Math.min(MAX_INDUCED_STALL_MS, Math.max(0, Number(data.blockPortMs) || 0));
        const start = Date.now();
        while (Date.now() - start < requestedMs) { /* busy wait on the worklet thread */ }
        this.port.postMessage({ type: "render-stall-induced", requestedMs, blockedMs: Date.now() - start,
          whileSuspended: true, audioTime: currentFrame / sampleRate, epochMs: start });
        return;
      }
      if (data.induceStallMs !== undefined) {
        this.inducedStallMs = Math.min(MAX_INDUCED_STALL_MS, Math.max(0, Number(data.induceStallMs) || 0));
        return;
      }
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
      outputFirstSignalAudioTime: this.onset.frame / sampleRate,
      outputPrecedingSilenceMs: this.onset.silenceMs, outputProbeStatus: "awaiting-attack-level" });
    if (this.onset.attackFrame !== undefined) this.reportAttack();
  }
  reportAttack() {
    this.port.postMessage({ id: this.trace.id, outputAttackLevelEpochMs: this.onset.attackEpoch,
      outputAttackLevelAudioTime: this.onset.attackFrame / sampleRate, outputProbeStatus: "measured" });
    this.trace = null;
  }
  // Compare wall-clock and audio time once per render quantum. Reports one
  // summary per second and an event for each stall; Date.now() has 1 ms
  // resolution, which is ample for stalls of tens of milliseconds.
  observeRender(frames) {
    const now = Date.now();
    const lag = now - currentFrame * 1000 / sampleRate;
    const render = this.render;
    if (render.lastWall === null) {
      Object.assign(render, { baseline: lag, windowStart: now, quanta: 0, maxGapMs: 0,
        maxExcessMs: 0, burst: 1, maxBurstQuanta: 1, skippedFrames: 0, stalls: 0 });
    } else {
      const gap = now - render.lastWall;
      render.maxGapMs = Math.max(render.maxGapMs, gap);
      // Quanta rendered back to back form one device buffer.
      render.burst = gap <= 1 ? render.burst + 1 : 1;
      render.maxBurstQuanta = Math.max(render.maxBurstQuanta, render.burst);
      const skipped = currentFrame - render.lastFrame - frames;
      if (skipped > 0) render.skippedFrames += skipped;
      render.baseline = Math.min(lag, render.baseline + gap * BASELINE_CREEP);
      const excess = lag - render.baseline;
      render.maxExcessMs = Math.max(render.maxExcessMs, excess);
      if (excess >= RENDER_STALL_MS) {
        render.stalls++;
        this.port.postMessage({ type: "render-stall", excessMs: excess, callbackGapMs: gap,
          audioTime: currentFrame / sampleRate, epochMs: now });
        render.baseline = lag;
      }
    }
    render.lastWall = now;
    render.lastFrame = currentFrame;
    render.quanta++;
    if (now - render.windowStart >= 1000) {
      this.port.postMessage({ type: "render-timing", epochMs: now, windowMs: now - render.windowStart,
        quanta: render.quanta, quantumFrames: frames, sampleRate, maxCallbackGapMs: render.maxGapMs,
        maxBurstQuanta: render.maxBurstQuanta, maxLagAboveBaselineMs: render.maxExcessMs,
        skippedFrames: render.skippedFrames, stalls: render.stalls });
      Object.assign(render, { windowStart: now, quanta: 0, maxGapMs: 0, maxExcessMs: 0,
        maxBurstQuanta: render.burst, skippedFrames: 0, stalls: 0 });
    }
  }
  // Diagnostic experiment only: block this context's render thread once, to
  // test whether a stall alone changes output latency without any engine load.
  induceStall() {
    const requestedMs = this.inducedStallMs;
    this.inducedStallMs = 0;
    const start = Date.now();
    while (Date.now() - start < requestedMs) { /* busy wait on the render thread */ }
    this.port.postMessage({ type: "render-stall-induced", requestedMs, blockedMs: Date.now() - start,
      audioTime: currentFrame / sampleRate, epochMs: start });
  }
  process([channels], outputs) {
    if (this.stopped) return false;
    const frames = outputs[0][0].length;
    if (this.render) this.observeRender(frames);
    if (this.inducedStallMs > 0) this.induceStall();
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
        this.onset = { frame, epoch: Date.now(), claimed: false,
          silenceMs: this.silentFrames * 1000 / sampleRate };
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
