// Internal Sounds worklet: plays decoded instrument samples, one SampleVoice
// per note, from events scheduled at sample frames. Late starts are caught up
// (late-start.js), so a layered DSF voice of the same note stays in phase.
import { SampleVoice, sampleZone } from "./sample-voice.js";
import { LATE_START_FADE_MS, lateStartFrames } from "../late-start.js";

const MAX_VOICES = 128;
const MAX_QUEUE = 4096;
const STEAL_FADE_MS = 5;
const SILENCE_FADE_MS = 5;

// Instruments by key, shared by every node in this AudioWorkletGlobalScope
// (one per AudioContext), so a node rebuilt in the same context keeps them.
const store = new Map();

const frames = (ms) => Math.max(0, Math.round(ms * sampleRate / 1000));

class SampleProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = new Map();
    this.voiceList = [];
    this.voiceListDirty = false;
    this.tails = [];
    this.pool = [];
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
    if (data.command === "buffers") {
      store.set(data.key, data.zones.map(zone => sampleZone(zone.channels, sampleRate, zone)));
      this.port.postMessage({ type: "buffers-ready", key: data.key });
      return;
    }
    if (data.command === "drop") {
      store.delete(data.key);
      return;
    }
    if (data.command === "clear") {
      this.epoch = Math.max(this.epoch, data.epoch ?? this.epoch);
      this.queue.length = 0;
      for (const voice of this.voices.values()) this.recycle(voice);
      for (const voice of this.tails) this.recycle(voice);
      this.voices.clear();
      this.tails.length = 0;
      this.voiceListDirty = true;
      this.port.postMessage({ type: "cleared", ack: data.ack });
      return;
    }
    if (data.epoch != null && data.epoch !== this.epoch) return;
    if (data.command === "silence") {
      this.queue = this.queue.filter(event => event.command !== "start");
      for (const voice of this.voices.values()) voice.fadeOut(frames(SILENCE_FADE_MS));
      return;
    }
    if (data.command === "cancel") {
      this.queue = this.queue.filter(event => event.id !== data.id);
      if (!this.voices.has(data.id)) this.port.postMessage({ type: "ended", ids: [data.id] });
      return;
    }
    if (!["start", "stop", "fade", "rate", "expression", "cutoff"].includes(data.command)) return;
    const event = { ...data, frame: Number.isFinite(data.frame) ? Math.max(0, Math.round(data.frame)) : this.frame };
    if (this.queue.length >= MAX_QUEUE) {
      this.droppedEvents++;
      // A full queue may reject attacks and automation, never a release.
      if (event.command === "stop" || event.command === "fade") {
        const queued = this.queue.length;
        this.queue = this.queue.filter(queuedEvent => queuedEvent.id !== event.id);
        // Its attack had not started yet: the note never sounds, and the host is told.
        if (this.queue.length < queued && !this.voices.has(event.id)) {
          this.port.postMessage({ type: "ended", ids: [event.id] });
          return;
        }
        this.apply(event);
      } else if (event.command === "start") {
        // A rejected attack ends at once, so the host forgets its voice.
        this.port.postMessage({ type: "ended", ids: [event.id] });
      }
      return;
    }
    let index = this.queue.length;
    while (index > 0 && this.queue[index - 1].frame > event.frame) index--;
    this.queue.splice(index, 0, event);
  }

  recycle(voice) {
    voice.reset();
    if (this.pool.length < MAX_VOICES) this.pool.push(voice);
  }

  steal() {
    let old = null;
    for (const voice of this.voices.values()) if (voice.released) { old = voice; break; }
    old ??= this.voices.values().next().value;
    this.voices.delete(old.id);
    this.voiceListDirty = true;
    old.fadeOut(frames(STEAL_FADE_MS));
    this.tails.push(old);
    this.port.postMessage({ type: "ended", ids: [old.id], stolen: true });
    this.stolenVoices++;
  }

  apply(event) {
    if (event.frame < this.frame) this.lateEvents++;
    if (event.command === "start") {
      if (this.voices.has(event.id)) return;
      const zone = store.get(event.key)?.[event.zone];
      if (!zone) { this.port.postMessage({ type: "ended", ids: [event.id] }); return; }
      if (this.voices.size >= MAX_VOICES) this.steal();
      const skip = lateStartFrames(event.frame, this.frame);
      if (skip) this.compensatedStarts++;
      else if (event.frame < this.frame) this.lateBeyondCompensation++;
      const voice = this.pool.pop() ?? new SampleVoice(sampleRate);
      let attackFrames = frames(event.attackMs ?? 0);
      // A voice joined mid-waveform fades in (late-start.js).
      if (skip) attackFrames = Math.max(attackFrames, frames(LATE_START_FADE_MS));
      voice.start({ zone, rate: event.rate, gain: event.gain, attackFrames,
        cutoff: Number.isFinite(event.cutoff) ? event.cutoff : null,
        riseFrames: frames(event.riseMs ?? 0), skip });
      voice.id = event.id;
      voice.released = false;
      this.voices.set(event.id, voice);
      this.voiceListDirty = true;
      return;
    }
    const voice = this.voices.get(event.id);
    if (!voice) return;
    if (event.command === "stop") {
      if (voice.released) return;
      voice.released = true;
      voice.release(frames(event.releaseMs ?? 0));
    } else if (event.command === "fade") {
      voice.released = true;
      voice.fadeOut(frames(event.fadeMs ?? 0));
    } else if (voice.released) return;
    else if (event.command === "rate") voice.setRate(event.rate, event.timeConstant ?? 0);
    else if (event.command === "expression") voice.setExpression(event.gain, event.timeConstant ?? 0);
    else if (event.command === "cutoff") voice.setCutoff(event.hz, event.timeConstant ?? 0);
  }

  report() {
    this.port.postMessage({ type: "stats", blocks: this.blocks, frame: this.frame,
      voices: this.voices.size, releaseTails: this.tails.length, queued: this.queue.length,
      lateEvents: this.lateEvents, compensatedStarts: this.compensatedStarts,
      lateBeyondCompensation: this.lateBeyondCompensation, droppedEvents: this.droppedEvents,
      stolenVoices: this.stolenVoices, peak: this.peak, instruments: store.size });
  }

  process(_inputs, outputs) {
    const channels = outputs[0];
    if (!channels?.length) return true;
    // Keep the event clock tied to the AudioWorklet clock (see dsf-processor.js).
    if (typeof currentFrame === "number" && currentFrame !== this.observedFrame) {
      this.frame = currentFrame;
      this.observedFrame = currentFrame;
    }
    const left = channels[0];
    const right = channels[1] ?? null;
    // Idle: nothing sounds and nothing is due in this block.
    if (!this.voices.size && !this.tails.length && !this.voiceListDirty &&
        (!this.queue.length || this.queue[0].frame >= this.frame + left.length)) {
      left.fill(0);
      right?.fill(0);
      this.frame += left.length;
      this.peak = 0;
      if (++this.blocks % 32 === 0) this.report();
      return true;
    }
    let peak = 0;
    let ended = null;
    for (let i = 0; i < left.length; i++, this.frame++) {
      while (this.queue.length && this.queue[0].frame <= this.frame) this.apply(this.queue.shift());
      if (this.voiceListDirty) {
        this.voiceList = [...this.voices.values()];
        this.voiceListDirty = false;
      }
      let l = 0, r = 0;
      const voices = this.voiceList;
      for (let v = 0; v < voices.length; v++) {
        const voice = voices[v];
        if (voice.next()) { l += voice.left; r += voice.right; continue; }
        this.voices.delete(voice.id);
        this.voiceListDirty = true;
        (ended ??= []).push(voice.id);
        this.recycle(voice);
      }
      for (let t = this.tails.length - 1; t >= 0; t--) {
        const voice = this.tails[t];
        if (voice.next()) { l += voice.left; r += voice.right; continue; }
        this.tails.splice(t, 1);
        this.recycle(voice);
      }
      if (!Number.isFinite(l)) l = 0;
      if (!Number.isFinite(r)) r = 0;
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      left[i] = l;
      if (right) right[i] = r;
    }
    this.peak = peak;
    if (ended) this.port.postMessage({ type: "ended", ids: ended });
    if (++this.blocks % 32 === 0) this.report();
    return true;
  }
}
registerProcessor("hexatone-sample", SampleProcessor);
