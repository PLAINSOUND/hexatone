import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pressureVolumeMultiplier, tangentVelocityCurve } from "./modulation.js";
import { dsfVolumeFromLevel, dsfVolumeGain } from "./controls.js";
let Processor;
const neutral = { partials: 1024, timbre: 0, timbreTiltFrequency: 1000, timbreTiltAmount: 0,
  attack: 0, decay: 0, sustain: 1, release: 80, volume: dsfVolumeFromLevel(0.2), // level 0.2
  timbrePeakOffset: 0, timbreSustainOffset: 0, velocity: false, releaseVelocity: false, pressureToVolume: false, pressureToTimbre: false, expressionY: false, iso226: false,
  volumeSmoothing: 0, timbreSmoothing: 0, minimumSmoothing: 0 };
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("sampleRate", 48000);
  vi.stubGlobal("currentFrame", 0);
  vi.stubGlobal("AudioWorkletProcessor", class { constructor() { this.port = { onmessage: null, postMessage: vi.fn() }; } });
  vi.stubGlobal("registerProcessor", (_name, type) => { Processor = type; });
  await import("./dsf-processor.js");
  const Base = Processor;
  Processor = class extends Base {
    constructor() { super(); this.controls = { ...neutral }; this.prepareControls(); this.volume = neutral.volume; }
  };
});
afterEach(() => vi.unstubAllGlobals());
const send = (p, data) => p.port.onmessage({ data: data.command === "controls"
  ? { ...data, controls: { ...neutral, ...data.controls } } : data });
const render = (p, frames = 128) => {
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  expect(p.process([], [channels])).toBe(true);
  expect(channels[1]).toEqual(channels[0]);
  return channels[0];
};
it("starts silent and advances its diagnostic render clock", () => {
  const p = new Processor();
  for (let n = 0; n < 32; n++) expect(render(p).every(x => x === 0)).toBe(true);
  expect(p.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "stats", blocks: 32, frame: 4096 }));
});
it("keeps Bypass fixed while suppressing envelope, velocity and expression routes", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "bypass", attack: 100,
    volumeEnvelope: true, timbreEnvelope: true, velocityToVolume: 1, velocityToTimbre: 1,
    velocityToAttack: 1, releaseVelocityToRelease: 1, pressureToVolume: 2,
    pressureToTimbre: 1, expressionY: 1, generateYZ: true, releaseAmount: 1, timbreLag: 500 } });
  expect(p.controls).toMatchObject({ expressionMode: "bypass",
    volumeEnvelope: false, timbreEnvelope: false, velocityToVolume: 0, velocityToTimbre: 0,
    velocityToAttack: 0, releaseVelocityToRelease: 0, pressureToVolume: 0,
    pressureToTimbre: 0, expressionY: 0, generateYZ: false, releaseAmount: 0, timbreLag: 0 });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 127, pressure: 0, timbre: 0 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.gain).toBe(1);
  expect(voice.expressionGain).toBe(1);
  expect(voice.timbreEnvelope).toBeFalsy();
  expect(voice.generated).toBeNull();
  send(p, { command: "expression", id: 1, pressure: 1, timbre: 1 });
  render(p, 480);
  expect(voice.gain).toBe(1);
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBeCloseTo(p.controls.timbre, 12);
});
it("uses pressure as the volume envelope in Pressure mode while retaining velocity volume and timbre", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "pressure", attack: 500,
    volumeEnvelope: true, timbreEnvelope: true, velocityToVolume: 1, velocityToTimbre: 1,
    velocityToAttack: 1, releaseVelocityToRelease: 1, pressureToVolume: 1,
    pressureToVolumeCurve: .5, pressureToTimbre: .5, timbre: .5,
    timbrePeakOffset: .8, timbreSustainOffset: .8 } });
  expect(p.controls).toMatchObject({ expressionMode: "pressure", volumeEnvelope: false,
    timbreEnvelope: false, velocityToVolume: 1, velocityToTimbre: 1,
    velocityToAttack: 0, releaseVelocityToRelease: 1, pressureToVolume: 1,
    pressureToVolumeCurve: .5, pressureToTimbre: .5 });
  expect(p.modulation.attackFactor).toBe(1);
  expect(p.modulation.releaseFactor).toBe(4);
  expect(p.attackLevel({ velocity: 127 })).toBeCloseTo(10 ** (12 / 20), 12);

  send(p, { command: "start", id: 1, frequency: 440, velocity: 127, pressure: 0 });
  render(p, 480);
  const voice = p.voices.get(1);
  expect(voice.gain).toBeCloseTo(10 ** (12 / 20), 12);
  expect(voice.expressionGain).toBe(0);
  expect(voice.timbreEnvelope).toBeFalsy();
  expect(voice.osc.timbre).toBeCloseTo(.75, 12);
  send(p, { command: "expression", id: 1, pressure: .5 });
  render(p, 480);
  expect(voice.expressionGain).toBeCloseTo(.5 * 10 ** (.75 / 20), 12);
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p, 480);
  expect(voice.expressionGain).toBeCloseTo(10 ** (6 / 20), 12);
});
it("keeps generated Y from brightening Timbre with pressure in Pressure mode", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "pressure", generateYZ: true,
    velocityToVolume: 0, velocityToTimbre: 0, expressionY: 1, pressureToTimbre: .5, timbre: .5 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 127, pressure: 0 });
  render(p, 480);
  const voice = p.voices.get(1);
  const initialTimbre = voice.osc.timbre;
  const generatedPressure = voice.generatedValues.pressure;
  send(p, { command: "expression", id: 1, pressure: .25 });
  render(p, 480);
  expect(voice.expressionGain).toBeCloseTo(.25, 12);
  expect(voice.generatedValues.pressure).toBeCloseTo(generatedPressure, 12);
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p, 4800);
  expect(voice.expressionGain).toBeCloseTo(1, 12);
  expect(voice.osc.timbre).toBeCloseTo(initialTimbre, 12);
});
it("updates generated Y behavior when a held note switches into Pressure mode", () => {
  const p = new Processor();
  const generated = { generateYZ: true, velocityToVolume: 0, velocityToTimbre: 0,
    expressionY: 1, pressureToTimbre: .5, timbre: .5 };
  send(p, { command: "controls", controls: { ...generated, expressionMode: "envelopes" } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 0, pressure: 0 });
  render(p, 480);
  const voice = p.voices.get(1);
  const initialTimbre = voice.osc.timbre;
  send(p, { command: "controls", controls: { ...generated, expressionMode: "pressure" } });
  render(p, 480);
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p, 4800);
  expect(voice.osc.timbre).toBeCloseTo(initialTimbre, 12);
});
it("darkens Timbre at the left Pressure → Timbre endpoint in Pressure mode", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "pressure", generateYZ: false,
    velocityToVolume: 0, velocityToTimbre: 0, expressionY: 0, pressureToTimbre: 0, timbre: .5 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 64, pressure: 0 });
  render(p, 480);
  const voice = p.voices.get(1);
  expect(voice.osc.timbre).toBeCloseTo(.5, 12);
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p, 480);
  expect(voice.osc.timbre).toBeCloseTo(0, 12);
});
it("picks Volume up when rising pressure meets the live ADSR level, then releases from the held level", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "handoff", volumeEnvelope: true,
    timbreEnvelope: false, attack: 20, decay: 20, sustain: .5, release: 20,
    velocityToVolume: 0, velocityToTimbre: 0, velocityToAttack: 0,
    pressureToVolume: 0, pressureToVolumeCurve: .5, pressureToTimbre: .5 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 64, pressure: 0 });
  render(p, 960);
  const voice = p.voices.get(1);
  expect(voice.stage).toBe("decay");
  expect(voice.expressionGain).toBe(1);
  send(p, { command: "expression", id: 1, pressure: .5 });
  render(p, 480);
  expect(voice.stage).toBe("decay");
  expect(voice.handoffVolumeOwned).toBe(false);
  render(p, 480);
  expect(voice.stage).toBe("sustain");
  expect(voice.handoffVolumeOwned).toBe(false);
  send(p, { command: "expression", id: 1, pressure: .6 });
  render(p, 1);
  expect(voice.stage).toBe("handoff");
  expect(voice.handoffVolumeOwned).toBe(true);
  expect(voice.gain).toBe(1);
  expect(voice.expressionGain).toBeCloseTo(.5, 2);
  expect(voice.expressionTarget).toBeCloseTo(.6, 12);
  send(p, { command: "expression", id: 1, pressure: .25 });
  render(p, 480);
  expect(voice.expressionGain).toBeCloseTo(.25, 12);

  send(p, { command: "stop", id: 1 });
  render(p, 1);
  expect(voice.stage).toBe("release");
  expect(voice.expressionGain).toBeCloseTo(.25, 12);
  render(p, 960);
  expect(voice.gain).toBe(0);
});
it("keeps Pressure → Timbre active over the Timbre ADSR before Volume pickup", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "handoff", volumeEnvelope: true,
    timbreEnvelope: true, attack: 500, pressureToVolume: 0,
    velocityToVolume: 0, velocityToTimbre: 0, pressureToTimbre: 1,
    expressionY: 0, timbre: .5, timbrePeakOffset: .1, timbreSustainOffset: .1,
    timbreAttack: 10, timbreDecay: 0, timbreRelease: 20 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 64, pressure: .5 });
  render(p, 1200);
  const voice = p.voices.get(1);
  expect(voice.handoffVolumeOwned).toBe(false);
  expect(voice.osc.timbre).toBeCloseTo(.8, 12);
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p, 480);
  expect(voice.handoffVolumeOwned).toBe(false);
  expect(voice.osc.timbre).toBeCloseTo(1, 12);
});
it("renders independently releasable voices, with sample-counted attack/release", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 12, release: 80 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  send(p, { command: "start", id: 2, frequency: 660 });
  render(p, 288);
  expect(p.voices.get(1).gain).toBeCloseTo(.75, 10);
  render(p, 288);
  expect(p.voices.get(1).gain).toBe(1);
  send(p, { command: "stop", id: 1 });
  render(p, 1920);
  expect(p.voices.get(1).gain).toBeGreaterThan(.1);
  expect(p.voices.get(1).gain).toBeLessThan(.15);
  render(p, 1920);
  expect(p.voices.has(1)).toBe(false);
  expect(p.voices.get(2).gain).toBe(1);
});
it("finishes a patch fade before the replacement voice attacks", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  send(p, { command: "stop", id: 1, fadeMs: 5 });
  send(p, { command: "start", id: 2, frequency: 660, frame: p.frame + 240 });
  render(p, 240);
  expect(p.voices.size).toBe(0);
  render(p, 1);
  expect(p.voices.get(2).gain).toBe(1);
});
it("allows an immediate zero-millisecond attack at phase zero", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  const samples = render(p, 2);
  expect(p.voices.get(1).gain).toBe(1);
  expect(p.voices.get(1).remaining).toBe(0);
  expect(samples[0]).toBe(0);
  expect(samples[1]).toBeCloseTo(.25 * .2 * Math.sin(2 * Math.PI * 440 / 48000), 9);
});
it("allows an immediate zero-millisecond release", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 0, decay: 0, sustain: 1, release: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 2);
  send(p, { command: "stop", id: 1 });
  expect(render(p, 2).every(x => x === 0)).toBe(true);
  expect(p.voices.has(1)).toBe(false);
});
it("allows fixed level independent of velocity or chord size", () => {
  const quiet = new Processor(), loud = new Processor();
  send(quiet, { command: "start", id: 1, frequency: 440, velocity: 1 });
  send(loud, { command: "start", id: 1, frequency: 440, velocity: 127 });
  expect(render(quiet, 1000)).toEqual(render(loud, 1000));
  send(loud, { command: "start", id: 2, frequency: 660, velocity: 127 });
  render(loud);
  expect(loud.voices.get(1).gain).toBe(1);
});
it("can opt into velocity response and limits ISO bass gain", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { velocity: true, releaseVelocity: true, iso226: true } });
  send(p, { command: "start", id: 1, frequency: 50, velocity: 64 });
  render(p, 576);
  expect(p.voices.get(1).gain).toBeCloseTo(1, 10);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(0, 10);
  expect(p.voices.get(1).compensation).toBeCloseTo(.85 * 10 ** (12 / 20), 10);
});
it("softens ISO output at its reference frequency and restores ordinary gain when disabled", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { iso226: true } });
  send(p, { command: "start", id: 1, frequency: 1000 });
  render(p);
  expect(p.voices.get(1).compensation).toBeCloseTo(.85, 12);
  send(p, { command: "controls", controls: { iso226: false } });
  render(p, 480);
  expect(p.voices.get(1).compensation).toBe(1);
});
it("starts/releases at scheduled sample frames and cancels old epochs", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 440, frame: 128 });
  expect(render(p).every(x => x === 0)).toBe(true);
  expect(p.voices.size).toBe(0);
  expect(render(p).some(x => x !== 0)).toBe(true);
  send(p, { command: "start", id: 2, frequency: 660, frame: 10000 });
  send(p, { command: "clear", epoch: 1, ack: 7 });
  send(p, { command: "start", id: 3, frequency: 880, epoch: 0 });
  expect(render(p, 11000).every(x => x === 0)).toBe(true);
  expect(p.queue).toEqual([]);
  expect(p.port.postMessage).toHaveBeenCalledWith({ type: "cleared", ack: 7 });
});
it("cancels a future voice without losing another note's release", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 440 });
  send(p, { command: "start", id: 2, frequency: 660, frame: 10000 });
  send(p, { command: "cancel", id: 2 });
  send(p, { command: "stop", id: 1, frame: 1024 });
  render(p, 12000);
  expect(p.voices.size).toBe(0);
});
it("smooths integer partial/timbre changes and retains oscillator phase", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1000);
  const voice = p.voices.get(1), phase = voice.osc.phase;
  send(p, { command: "controls", controls: { partials: 17, timbre: .7 } });
  expect(voice.osc.phase).toBe(phase);
  expect(voice.osc.harmonics).toBe(17);
  expect(voice.transitionRemaining).toBe(480);
  expect([...render(p, 1000)].every(Number.isFinite)).toBe(true);
  expect(voice.previous).toBeNull();
});
it("bounds polyphony, smooths stolen tails, and cannot release a replacement by an old id", () => {
  const p = new Processor();
  for (let id = 1; id <= 80; id++) send(p, { command: "start", id, frequency: 220 });
  render(p);
  expect(p.voices.size).toBe(64);
  expect(p.stolenTails.length).toBeLessThanOrEqual(8);
  send(p, { command: "stop", id: 1 });
  render(p, 500);
  expect(p.voices.get(80).released).toBe(false);
});
it("bounds the queue and never drops a release when it is full", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  for (let id = 2; id <= 4100; id++) send(p, { command: "start", id, frequency: 660, frame: 100000 });
  expect(p.queue).toHaveLength(4096);
  send(p, { command: "stop", id: 1 });
  expect(p.voices.get(1).released).toBe(true);
  expect(p.droppedEvents).toBeGreaterThan(0);
});
it("advances through attack, decay and sustain at exact sample boundaries", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 10, decay: 20, sustain: .25 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 480);
  const voice = p.voices.get(1);
  expect(voice.stage).toBe("decay");
  expect(voice.gain).toBe(1);
  render(p, 480);
  expect(voice.gain).toBeGreaterThan(.25);
  expect(voice.gain).toBeLessThan(.4);
  render(p, 480);
  expect(voice.stage).toBe("sustain");
  expect(voice.gain).toBe(.25);
  render(p, 960);
  expect(voice.gain).toBe(.25);
});
it.each([240, 960])("releases from the current attack/decay level at frame %i", frames => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 10, decay: 20, sustain: .25, release: 10 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, frames);
  const voice = p.voices.get(1), level = voice.gain;
  send(p, { command: "stop", id: 1 });
  render(p, 240);
  expect(voice.stage).toBe("release");
  expect(voice.gain / level).toBeGreaterThan(.1);
  expect(voice.gain / level).toBeLessThan(.15);
  render(p, 240);
  expect(p.voices.has(1)).toBe(false);
});
it("finishes a zero-sustain sound without waiting for note-off", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 0, decay: 10, sustain: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 240);
  expect(p.voices.get(1).gain).toBeGreaterThan(.06);
  expect(p.voices.get(1).gain).toBeLessThan(.07);
  render(p, 240);
  expect(p.voices.has(1)).toBe(false);
  expect(p.port.postMessage).toHaveBeenCalledWith({ type: "ended", ids: [1] });
  send(p, { command: "stop", id: 1 });
  expect(render(p).every(value => value === 0)).toBe(true);
});
it("skips zero attack and decay and smoothly changes a held sustain level", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 0, decay: 0, sustain: .5 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.stage).toBe("sustain");
  expect(voice.gain).toBe(.5);
  send(p, { command: "controls", controls: { sustain: .25 } });
  expect(voice.gain).toBe(.5);
  render(p, 480);
  expect(voice.gain).toBe(.25);
});
it("allows decay to rise above the attack peak to 200% sustain", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 10, decay: 20, sustain: 2 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 480);
  const voice = p.voices.get(1);
  expect(voice.gain).toBe(1);
  render(p, 480);
  expect(voice.gain).toBeCloseTo(1.5, 10);
  render(p, 480);
  expect(voice.stage).toBe("sustain");
  expect(voice.gain).toBe(2);
});
it.each([44100, 48000, 96000])("keeps curved envelope timing and output independent of block size at %i Hz", rate => {
  vi.stubGlobal("sampleRate", rate);
  const whole = new Processor(), split = new Processor();
  for (const p of [whole, split]) {
    send(p, { command: "controls", controls: { attack: 10, decay: 20, sustain: .3, release: 10 } });
    send(p, { command: "start", id: 1, frequency: 440, frame: 13 });
    send(p, { command: "stop", id: 1, frame: 13 + Math.round(rate * .015) });
  }
  const count = Math.round(rate * .03), expected = render(whole, count);
  const actual = new Float32Array(count);
  for (let offset = 0; offset < count; offset += 37)
    actual.set(render(split, Math.min(37, count - offset)), offset);
  expect(actual).toEqual(expected);
  expect(whole.voices.size).toBe(0);
  expect(split.voices.size).toBe(0);
});
it.each(["attack", "release", "decay", "swell"])("keeps the %s curve monotonic and rounds its endpoint", stage => {
  const p = new Processor();
  const rising = stage === "attack" || stage === "swell";
  const start = rising ? 0 : 1, target = rising ? 1 : 0;
  const voice = { gain: start, stage: stage === "swell" ? "sustain" : stage };
  p.envelope(voice, target, 10);
  const gains = [start];
  for (let n = 0; n < 479; n++) { p.advanceEnvelope(voice); gains.push(voice.gain); }
  // Check the curve's final approach before automatic ADSR stage advancement.
  const firstStep = Math.abs(gains[1] - gains[0]);
  const lastStep = Math.abs(target - gains.at(-1));
  expect(firstStep).toBeGreaterThan(0);
  expect(lastStep).toBeLessThan(Math.abs(gains[240] - gains[239]) * .02);
  for (let n = 1; n < gains.length; n++) {
    expect(gains[n]).toBeGreaterThanOrEqual(0);
    expect(gains[n]).toBeLessThanOrEqual(1);
    expect(rising ? gains[n] >= gains[n - 1] : gains[n] <= gains[n - 1]).toBe(true);
  }
  if (stage === "attack") expect(gains[240]).toBeCloseTo(.75, 10);
  if (stage === "swell") {
    expect(gains[240]).toBeCloseTo(.5, 10);
    expect(firstStep).toBeLessThan(1 / 480);
  }
});
it("starts release at the current gain and retains its endpoint when settings change", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 100, release: 20 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 480);
  const voice = p.voices.get(1), level = voice.gain;
  p.apply({ command: "stop", id: 1, frame: p.frame });
  expect(voice.gain).toBe(level);
  render(p, 480);
  const remaining = voice.remaining, current = voice.gain;
  send(p, { command: "controls", controls: { sustain: 2, release: 4000, velocity: true } });
  expect(voice.remaining).toBe(remaining);
  expect(voice.gain).toBe(current);
  render(p, remaining);
  expect(p.voices.has(1)).toBe(false);
});
it("gives falling decay a sharper initial drop than release without changing their durations", () => {
  const p = new Processor();
  const decay = { gain: 1, stage: "decay" };
  const release = { gain: 1, stage: "release" };
  p.envelope(decay, 0, 100);
  p.envelope(release, 0, 100);
  for (let n = 0; n < 1200; n++) {
    p.advanceEnvelope(decay);
    p.advanceEnvelope(release);
  }
  expect(decay.gain).toBeGreaterThan(.30);
  expect(decay.gain).toBeLessThan(.33);
  expect(release.gain).toBeGreaterThan(.38);
  expect(release.gain).toBeLessThan(.39);
  expect(decay.remaining).toBe(3600);
  expect(release.remaining).toBe(3600);
  for (let n = 0; n < 3600; n++) {
    p.advanceEnvelope(decay);
    p.advanceEnvelope(release);
  }
  expect(decay.gain).toBe(0);
  expect(release.gain).toBe(0);
});
it("rounds the falling decay at the peak without adding a hold stage", () => {
  const p = new Processor();
  const voice = { gain: 1, stage: "decay" };
  p.envelope(voice, 0, 100);
  p.advanceEnvelope(voice);
  expect(voice.gain).toBeLessThan(1);
  expect(1 - voice.gain).toBeLessThan(1 / 4800);
  for (let n = 1; n < 240; n++) p.advanceEnvelope(voice);
  expect(voice.gain).toBeGreaterThan(.85);
  expect(voice.gain).toBeLessThan(.95);
  expect(voice.remaining).toBe(4560);
});
it("scales ISO compensation in decibels and smoothly updates held voices", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { iso226: 1 } });
  for (const frequency of [50, 1000, 4000]) {
    const full = p.compensationFor(frequency);
    send(p, { command: "controls", controls: { iso226: .5 } });
    expect(p.compensationFor(frequency)).toBeCloseTo(Math.sqrt(full), 12);
    send(p, { command: "controls", controls: { iso226: 0 } });
    expect(p.compensationFor(frequency)).toBe(1);
    send(p, { command: "controls", controls: { iso226: 1 } });
  }
  send(p, { command: "start", id: 1, frequency: 1000 });
  render(p);
  const voice = p.voices.get(1);
  send(p, { command: "controls", controls: { iso226: .5 } });
  expect(voice.compensation).toBe(.85);
  render(p, 480);
  expect(voice.compensation).toBeCloseTo(Math.sqrt(.85), 12);
});
it("keeps volume and envelope controls out of spectral and compensation updates", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: {} });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 100);
  const voice = p.voices.get(1);
  const configure = vi.spyOn(voice.osc, "configure");
  const transition = vi.spyOn(p, "transition");
  const compensation = vi.spyOn(p, "compensationFor");
  const expressiveGain = vi.spyOn(p, "expressiveGain");
  send(p, { command: "controls", controls: { volume: .4, attack: 40, decay: 80, release: 200 } });
  render(p, 480);
  expect(p.volume).toBe(.4);
  expect(transition).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
  expect(compensation).not.toHaveBeenCalled();
  expect(expressiveGain).not.toHaveBeenCalled();
  send(p, { command: "controls", controls: { volume: .4, sustain: .5 } });
  render(p, 480);
  expect(voice.gain).toBe(.5);
  expect(transition).not.toHaveBeenCalled();
});
it("does not restart pressure ramps on timbre updates or repeated expression values", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { pressureToVolume: true, pressureToTimbre: true, expressionY: true } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1);
  send(p, { command: "expression", id: 1, pressure: .8 });
  render(p, 120);
  const voice = p.voices.get(1);
  expect(voice.expressionRemaining).toBe(360);
  send(p, { command: "expression", id: 1, timbre: 1 });
  render(p, 120);
  expect(voice.expressionRemaining).toBe(240);
  send(p, { command: "expression", id: 1, timbre: 64 / 127, pressure: .8 });
  render(p, 240);
  expect(voice.expressionRemaining).toBe(0);
  expect(voice.expressionGain).toBeCloseTo(pressureVolumeMultiplier(1, .8), 12);
});
it("reuses the crossfade oscillator and evaluates ISO only for pitch or ISO changes", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { iso226: 1, expressionY: true, timbre: .25 } });
  send(p, { command: "start", id: 1, frequency: 440, timbre: 0 });
  render(p, 1);
  const voice = p.voices.get(1), compensation = vi.spyOn(p, "compensationFor");
  send(p, { command: "expression", id: 1, timbre: 1 });
  render(p, 480);
  const spare = voice.spareOscillator;
  expect(spare).toBeDefined();
  send(p, { command: "expression", id: 1, timbre: 0 });
  render(p, 480);
  expect(voice.spareOscillator).toBe(spare);
  expect(voice.osc.timbre).toBeCloseTo(.25);
  expect(compensation).not.toHaveBeenCalled();
  send(p, { command: "frequency", id: 1, frequency: 660 });
  render(p, 480);
  expect(compensation).toHaveBeenCalledTimes(1);
  expect(compensation).toHaveBeenLastCalledWith(660);
  send(p, { command: "controls", controls: { ...p.controls, iso226: .5 } });
  expect(compensation).toHaveBeenCalledTimes(2);
});
it("cancels a superseded pending spectral change when expression returns to the current target", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionY: true, timbre: .25 } });
  send(p, { command: "start", id: 1, frequency: 440, timbre: 0 });
  render(p, 1);
  send(p, { command: "expression", id: 1, timbre: 1 });
  render(p, 1);
  const voice = p.voices.get(1);
  send(p, { command: "expression", id: 1, timbre: 0 });
  render(p, 1);
  expect(voice.pendingTransition).toBe(true);
  send(p, { command: "expression", id: 1, timbre: 1 });
  render(p, 478);
  expect(voice.pendingTransition).toBe(false);
  expect(voice.previous).toBeNull();
  expect(voice.osc.timbre).toBeCloseTo(.8125);
});
it("runs timbre ADSR independently of volume and releases from its current value", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbrePeakOffset: .5, timbreAttack: 10,
    timbreDecay: 20, timbreSustainOffset: .25, timbreRelease: 10, release: 80 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 480);
  const voice = p.voices.get(1), env = voice.timbreEnvelope;
  expect(env.stage).toBe("decay");
  expect(env.gain).toBe(.5);
  expect(voice.gain).toBe(1);
  render(p, 480);
  expect(env.gain).toBeGreaterThan(.25);
  expect(env.gain).toBeLessThan(.3);
  const level = env.gain;
  p.apply({ command: "stop", id: 1, frame: p.frame });
  expect(env.gain).toBe(level);
  expect(env.stage).toBe("release");
  render(p, 480);
  expect(env.gain).toBe(0);
  expect(voice.gain).toBeGreaterThan(0);
  expect(p.voices.has(1)).toBe(true);
  render(p, 3360);
  expect(p.voices.has(1)).toBe(false);
});
it.each([[.25, .5, .625], [.25, -.5, .125], [.75, .5, .875], [.75, -.5, .375], [.25, -1, 0], [.25, 1, 1]])(
  "maps base timbre %f and signed offset %f to %f", (base, amount, expected) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { timbre: base, timbrePeakOffset: amount,
      timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: amount } });
    send(p, { command: "start", id: 1, frequency: 440 });
    expect([...render(p, 1)].every(Number.isFinite)).toBe(true);
    const voice = p.voices.get(1);
    expect(voice.timbreEnvelope.stage).toBe("sustain");
    expect(voice.osc.timbre).toBe(expected);
    expect(voice.gain).toBe(1);
  },
);
it("leaves disabled timbre envelopes inert and smooths enabling/disabling on held notes", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbrePeakOffset: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 480);
  const voice = p.voices.get(1), transition = vi.spyOn(p, "transition");
  expect(voice.timbreEnvelope).toBeUndefined();
  render(p, 1000);
  expect(transition).not.toHaveBeenCalled();
  send(p, { command: "controls", controls: { timbrePeakOffset: .5, timbreAttack: 0,
    timbreDecay: 0, timbreSustainOffset: .5 } });
  expect(voice.timbreEnvelope.gain).toBe(.5);
  expect(voice.transitionRemaining).toBe(480);
  render(p, 480);
  expect(voice.osc.timbre).toBe(.5);
  send(p, { command: "controls", controls: { timbrePeakOffset: 0 } });
  expect(voice.timbreEnvelope).toBeNull();
  render(p, 480);
  expect(voice.osc.timbre).toBe(0);
  expect(voice.previous).toBeNull();
});
it("samples timbre targets at a bounded rate without touching ISO or pressure ramps", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbrePeakOffset: .5, timbreAttack: 100,
    timbreDecay: 100, timbreSustainOffset: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1);
  const voice = p.voices.get(1), compensation = vi.spyOn(p, "compensationFor");
  const expressiveGain = vi.spyOn(p, "expressiveGain"), configure = vi.spyOn(voice.osc, "configure");
  render(p, 4799);
  expect(voice.timbreEnvelope.gain).toBe(.5);
  expect(voice.timbreEnvelope.stage).toBe("decay");
  expect(configure.mock.calls.length).toBeGreaterThan(0);
  // About 16 crossfade segments per moving stage.
  expect(configure.mock.calls.length).toBeLessThanOrEqual(17);
  expect(compensation).not.toHaveBeenCalled();
  expect(expressiveGain).not.toHaveBeenCalled();
});
it("updates timbre sustain without restarting volume or affecting other notes' envelope clocks", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbrePeakOffset: .5, timbreAttack: 10,
    timbreDecay: 20, timbreSustainOffset: 1 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1440);
  const first = p.voices.get(1);
  send(p, { command: "start", id: 2, frequency: 660 });
  render(p, 240);
  const second = p.voices.get(2);
  expect(second.timbreEnvelope.gain).toBeCloseTo(.375, 10);
  send(p, { command: "controls", controls: { ...p.controls, timbreSustainOffset: .5 } });
  expect(second.timbreEnvelope.remaining).toBe(240);
  expect(first.gain).toBe(1);
  render(p, 480);
  expect(first.timbreEnvelope.gain).toBe(.5);
  expect(first.gain).toBe(1);
});
it("cleans up a voice at the volume endpoint even with a longer timbre release", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbrePeakOffset: .5, timbreAttack: 0,
    timbreDecay: 0, timbreSustainOffset: 1, timbreRelease: 4000, release: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1);
  send(p, { command: "stop", id: 1 });
  expect(render(p, 1)[0]).toBe(0);
  expect(p.voices.size).toBe(0);
  expect(p.port.postMessage).toHaveBeenCalledWith({ type: "ended", ids: [1] });
});
it("bypasses volume ADSR without losing its saved settings or disabling timbre ADSR", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { volumeEnvelope: false, attack: 2000,
    decay: 4000, sustain: 0, release: 4000, timbrePeakOffset: .5, timbreAttack: 10 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 24);
  const voice = p.voices.get(1);
  expect(voice.remaining).toBe(24);
  expect(voice.gain).toBeCloseTo(.5, 10);
  render(p, 216);
  expect(voice.gain).toBe(1);
  expect(voice.stage).toBe("sustain");
  expect(voice.timbreEnvelope.gain).toBeCloseTo(.375, 10);
  expect(p.controls.attack).toBe(2000);
  expect(p.controls.release).toBe(4000);
  send(p, { command: "stop", id: 1 });
  render(p, 1);
  expect(voice.remaining).toBe(191);
  expect(voice.gain).toBeGreaterThan(0);
  render(p, 191);
  expect(p.voices.size).toBe(0);
});
it("smoothly bypasses volume ADSR on a held note and restores it from the current level", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { sustain: .25, attack: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.gain).toBe(.25);
  send(p, { command: "controls", controls: { ...p.controls, volumeEnvelope: false } });
  expect(voice.gain).toBe(.25);
  render(p, 480);
  expect(voice.gain).toBe(1);
  send(p, { command: "controls", controls: { ...p.controls, volumeEnvelope: true } });
  render(p, 1);
  expect(voice.gain).toBe(.25);
});
it("bypasses timbre ADSR while preserving its amount and the volume envelope", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbreEnvelope: false, timbrePeakOffset: .75,
    timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: .75, attack: 10 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 240);
  const voice = p.voices.get(1);
  expect(voice.timbreEnvelope).toBeUndefined();
  expect(voice.osc.timbre).toBe(0);
  expect(voice.gain).toBeCloseTo(.75, 10);
  send(p, { command: "controls", controls: { ...p.controls, timbreEnvelope: true } });
  render(p, 480);
  expect(voice.osc.timbre).toBe(.75);
  send(p, { command: "controls", controls: { ...p.controls, timbreEnvelope: false } });
  render(p, 480);
  expect(voice.osc.timbre).toBe(0);
  expect(p.controls.timbrePeakOffset).toBe(.75);
});
it.each([[0, 19200], [64, 4800], [127, 1200]])(
  "scales timbre release with release velocity %i to %i samples", (velocity, samples) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { velocity: true, releaseVelocity: true, release: 4000,
      timbrePeakOffset: .5, timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: 1, timbreRelease: 100 } });
    send(p, { command: "start", id: 1, frequency: 440, velocity: 64 });
    render(p, 1);
    const voice = p.voices.get(1), env = voice.timbreEnvelope;
    p.apply({ command: "stop", id: 1, velocity, frame: p.frame });
    expect(env.remaining).toBe(samples);
    render(p, samples - 1);
    expect(env.remaining).toBe(1);
    expect(env.gain).toBeGreaterThan(0);
    render(p, 1);
    expect(env.remaining).toBe(0);
    expect(env.gain).toBe(0);
    expect(p.voices.has(1)).toBe(true);
  },
);
it("keeps timbre release independent of release velocity when velocity response is off", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { velocity: false,
    timbrePeakOffset: .5, timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: 1, timbreRelease: 100 } });
  for (const [id, velocity] of [[1, 0], [2, 127]]) {
    send(p, { command: "start", id, frequency: 440 });
    render(p, 1);
    p.apply({ command: "stop", id, velocity, frame: p.frame });
    expect(p.voices.get(id).timbreEnvelope.remaining).toBe(4800);
  }
});
it("allows release velocity with note-on velocity disabled", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbrePeakOffset: 0, timbreSustainOffset: 0, velocity: false, releaseVelocity: true,
    attack: 10, release: 100, timbreRelease: 100, timbrePeakOffset: .5,
    timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: 1 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 0 });
  render(p, 480);
  const voice = p.voices.get(1);
  expect(voice.gain).toBe(1);
  p.apply({ command: "stop", id: 1, velocity: 127, frame: p.frame });
  expect(voice.remaining).toBe(1200);
  expect(voice.timbreEnvelope.remaining).toBe(1200);
});
it("allows note-on velocity with release velocity disabled", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { velocity: true, releaseVelocity: false,
    attack: 0, release: 100, timbreRelease: 100, timbrePeakOffset: .5,
    timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: 1 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 127 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.gain).toBeCloseTo(10 ** (12 / 20), 12);
  p.apply({ command: "stop", id: 1, velocity: 127, frame: p.frame });
  expect(voice.remaining).toBe(4800);
  expect(voice.timbreEnvelope.remaining).toBe(4800);
});

it("scales velocity volume and timbre independently and updates held voices", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { velocityToVolume: 1, velocityToTimbre: 0 } });
  expect(p.attackLevel({ velocity: 0 })).toBeCloseTo(10 ** (-12 / 20), 12);
  expect(p.attackLevel({ velocity: 64 })).toBe(1);
  expect(p.attackLevel({ velocity: 127 })).toBeCloseTo(10 ** (12 / 20), 12);
  send(p, { command: "start", id: 1, frequency: 440, velocity: 127 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.gain).toBeCloseTo(10 ** (12 / 20), 12);
  expect(voice.osc.timbre).toBe(0);
  const configure = vi.spyOn(voice.osc, "configure");
  send(p, { command: "controls", controls: { velocityToVolume: .5, velocityToTimbre: 0 } });
  render(p, 480);
  expect(voice.gain).toBeCloseTo(10 ** (6 / 20), 12);
  expect(configure).not.toHaveBeenCalled();
  send(p, { command: "controls", controls: { velocityToVolume: 0, velocityToTimbre: .5 } });
  render(p, 480);
  expect(voice.gain).toBe(1);
  expect(voice.osc.timbre).toBe(.125);
  send(p, { command: "controls", controls: { velocityToVolume: 0, velocityToTimbre: 1 } });
  render(p, 480);
  expect(voice.osc.timbre).toBe(.25);
});

it("centres velocity timbre at MIDI 64 and scales both signed endpoints", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .5, velocityToVolume: 0, velocityToTimbre: 1 } });
  for (const velocity of [0, 32, 64, 95.5, 127])
    expect(p.timbreFor({ velocity, pressure: 0, timbre: .5 }))
      .toBeCloseTo(.5 + .25 * tangentVelocityCurve(velocity), 12);
  send(p, { command: "controls", controls: { timbre: .5, velocityToVolume: 0, velocityToTimbre: .5 } });
  expect(p.timbreFor({ velocity: 0, pressure: 0, timbre: .5 })).toBeCloseTo(.375, 12);
  expect(p.timbreFor({ velocity: 127, pressure: 0, timbre: .5 })).toBeCloseTo(.625, 12);
});

it.each([[0, 1, 4], [64, 1, 1], [127, 1, .25], [0, .5, 2], [127, .5, .5], [0, 0, 1], [127, 0, 1]])(
  "scales both enabled ADSR attacks at velocity %i and amount %f by %f", (velocity, amount, factor) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { velocityToVolume: 0, velocityToTimbre: 0,
      velocityToAttack: amount, attack: 10, timbreAttack: 20, timbrePeakOffset: .5 } });
    send(p, { command: "start", id: 1, frequency: 440, velocity });
    render(p, 1);
    const voice = p.voices.get(1);
    expect(voice.remaining).toBe(480 * factor - 1);
    expect(voice.timbreEnvelope.remaining).toBe(960 * factor - 1);
    expect(p.attackLevel(voice)).toBe(1);
  },
);
it("keeps zero attacks immediate and envelope bypass attacks fixed with velocity attack enabled", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { velocityToAttack: 1, attack: 0,
    timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: 1, timbrePeakOffset: .5 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 0 });
  render(p, 1);
  expect(p.voices.get(1).stage).toBe("sustain");
  expect(p.voices.get(1).timbreEnvelope.stage).toBe("sustain");
  send(p, { command: "controls", controls: { velocityToAttack: 1, volumeEnvelope: false,
    timbreEnvelope: false } });
  send(p, { command: "start", id: 2, frequency: 440, velocity: 0 });
  render(p, 1);
  expect(p.voices.get(2).remaining).toBe(47);
  expect(p.voices.get(2).timbreEnvelope).toBeFalsy();
});

it.each([[0, 1, 4, 4], [64, 1, 1, 1], [127, 1, .25, .25],
  [0, .5, 2, 2], [127, .5, .5, .5], [0, 0, 1, 1], [127, 0, 1, 1]])(
  "scales both releases at velocity %i and amount %f", (velocity, amount, volumeFactor, timbreFactor) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { releaseVelocityToRelease: amount,
      release: 100, timbreRelease: 100, timbreAttack: 0, timbreDecay: 0,
      timbreSustainOffset: 1, timbrePeakOffset: .5 } });
    send(p, { command: "start", id: 1, frequency: 440 });
    render(p, 1);
    p.apply({ command: "stop", id: 1, velocity, frame: p.frame });
    const voice = p.voices.get(1);
    expect(voice.remaining).toBe(Math.round(4800 * volumeFactor));
    expect(voice.timbreEnvelope.remaining).toBe(Math.round(4800 * timbreFactor));
  },
);

it.each([[-1, 1, 0, 1], [1, -1, 1, 0], [-.5, .5, .125, .625]])(
  "runs signed timbre peak %f and independent sustain %f back to base", (peak, sustain, peakTimbre, sustainTimbre) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { timbre: .25, timbrePeakOffset: peak,
      timbreSustainOffset: sustain, timbreAttack: 10, timbreDecay: 20, timbreRelease: 10, release: 100 } });
    send(p, { command: "start", id: 1, frequency: 440 });
    render(p, 1);
    const voice = p.voices.get(1);
    expect(voice.osc.timbre).toBe(.25);
    render(p, 479);
    expect(voice.timbreEnvelope.gain).toBe(peak);
    expect(p.timbreFor(voice)).toBeCloseTo(peakTimbre, 12);
    render(p, 960);
    expect(voice.timbreEnvelope.stage).toBe("sustain");
    expect(p.timbreFor(voice)).toBeCloseTo(sustainTimbre, 12);
    p.apply({ command: "stop", id: 1, frame: p.frame });
    expect(voice.timbreEnvelope.gain).toBe(sustain);
    render(p, 480);
    expect(voice.timbreEnvelope.gain).toBe(0);
    expect(p.timbreFor(voice)).toBe(.25);
    expect(p.voices.has(1)).toBe(true);
  },
);
it("allows sustain movement with a zero peak and enabling it on a held note", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .25, timbrePeakOffset: 0, timbreSustainOffset: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.timbreEnvelope).toBeUndefined();
  send(p, { command: "controls", controls: { timbre: .25, timbrePeakOffset: 0,
    timbreSustainOffset: -1, timbreAttack: 0, timbreDecay: 10 } });
  expect(voice.timbreEnvelope).toBeTruthy();
  render(p, 480);
  expect(voice.timbreEnvelope.gain).toBe(-1);
  expect(p.timbreFor(voice)).toBe(0);
  expect(voice.gain).toBe(1);
});

it("keeps time-route amount changes independent of active envelope and spectrum clocks", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { velocityToVolume: 0, velocityToTimbre: 0,
    velocityToAttack: 0, releaseVelocityToRelease: 0, attack: 100, timbreAttack: 100, timbrePeakOffset: .5 } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 127 });
  render(p, 128);
  const voice = p.voices.get(1), volumeRemaining = voice.remaining;
  const timbreRemaining = voice.timbreEnvelope.remaining;
  const envelope = vi.spyOn(p, "envelope"), configure = vi.spyOn(voice.osc, "configure");
  send(p, { command: "controls", controls: { ...p.controls, velocityToAttack: 1, releaseVelocityToRelease: 1 } });
  expect(voice.remaining).toBe(volumeRemaining);
  expect(voice.timbreEnvelope.remaining).toBe(timbreRemaining);
  expect(envelope).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
});

it("sums DSF voices linearly across the boosted fader range", () => {
  const p = new Processor();
  // Identical full-amplitude samples model the worst-case alignment of voices.
  let sample = 1;
  p.voiceSample = () => sample;
  const output = new Float32Array(1);
  function peak(voices, volume) {
    p.voices = new Map(Array.from({ length: voices }, (_, id) => [id, {}]));
    p.voiceListDirty = true;
    p.volume = volume;
    p.process([], [[output]]);
    return output[0];
  }
  // The fader position follows the squared law: half the fader is a quarter of the level.
  const top = .25 * dsfVolumeGain(1);
  expect(peak(1, .5)).toBeCloseTo(top / 4, 7);
  expect(peak(1, 1)).toBeCloseTo(top, 7);
  expect(peak(2, 1)).toBeCloseTo(2 * top, 7);
  expect(peak(3, 1)).toBeCloseTo(3 * top, 7);
  expect(peak(8, 1)).toBeCloseTo(8 * top, 7);
  sample = -1;
  expect(peak(8, 1)).toBeCloseTo(-8 * top, 7);
});
it("reports voices that finish in the same block in one message", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 0, release: 0 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  send(p, { command: "start", id: 2, frequency: 550 });
  render(p, 1);
  send(p, { command: "stop", id: 1 });
  send(p, { command: "stop", id: 2 });
  render(p, 1);
  const ended = p.port.postMessage.mock.calls.map(([m]) => m).filter(m => m.type === "ended");
  expect(ended).toEqual([{ type: "ended", ids: [1, 2] }]);
  expect(p.voices.size).toBe(0);
});
it("gives each note the Phase setting plus its own Random share, and glides sounding notes", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { phase: 90, phaseRandom: 0 } });
  const centred = vi.spyOn(Math, "random").mockReturnValue(0.5); // share 0
  send(p, { command: "start", id: 1, frequency: 220, velocity: 100 });
  render(p, 1);
  centred.mockRestore();
  const first = p.voices.get(1).osc;
  expect(first.tap).toBe(true);
  expect(first.phaseOffset).toBeCloseTo(Math.PI / 2, 12);

  const random = vi.spyOn(Math, "random").mockReturnValue(0.75); // share +0.5
  send(p, { command: "controls", controls: { phase: 90, phaseRandom: 40 } });
  send(p, { command: "start", id: 2, frequency: 330, velocity: 100 });
  render(p, 1);
  random.mockRestore();
  const second = p.voices.get(2).osc;
  expect(second.phaseOffset).toBeCloseTo((90 + 20) * Math.PI / 180, 12);
  // Note 1's share is 0, so raising Random leaves it in place.
  expect(first.phaseTarget).toBeCloseTo(Math.PI / 2, 12);

  send(p, { command: "controls", controls: { phase: 0, phaseRandom: 40 } });
  expect(first.phaseTarget).toBe(0);
  expect(second.phaseTarget).toBeCloseTo(20 * Math.PI / 180, 12);
  expect(second.phaseRemaining).toBeGreaterThan(0);
  for (let block = 0; block < 100; block++) render(p);
  expect(first.tap).toBe(false);
  expect(second.phaseOffset).toBeCloseTo(20 * Math.PI / 180, 12);

  send(p, { command: "controls", controls: { phase: 0, phaseRandom: 40, phaseCompensation: false } });
  expect(second.compensatePhaseLevel).toBe(false);
});
it("moves each note's phase with pressure, centred on the Phase setting, except in Bypass", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "pressure", phase: 30, pressureToPhase: -60 } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 100, pressure: 0.5 });
  render(p, 1);
  const osc = p.voices.get(1).osc;
  expect(osc.phaseOffset).toBeCloseTo(0, 12); // 30° − 0.5 × 60°
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p, 1);
  expect(osc.phaseTarget).toBeCloseTo(-30 * Math.PI / 180, 12);
  for (let block = 0; block < 100; block++) render(p);
  expect(osc.phaseOffset).toBeCloseTo(-30 * Math.PI / 180, 12);
  send(p, { command: "controls", controls: { expressionMode: "bypass", phase: 30, pressureToPhase: -60 } });
  expect(p.controls.pressureToPhase).toBe(0);
  expect(osc.phaseTarget).toBeCloseTo(30 * Math.PI / 180, 12);
});

const ms = frames => frames * 1000 / 48000;
it("glides the Timbre fader by Timbre Smoothing, with the shared minimum for small moves", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: 0 } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, timbre: 0 });
  render(p);
  const voice = p.voices.get(1);
  expect(voice.osc.timbre).toBe(0);
  send(p, { command: "controls", controls: { timbre: 1, timbreSmoothing: 200, minimumSmoothing: 40 } });
  expect(ms(p.spectralGlides[0].remaining)).toBeCloseTo(200, 0);
  render(p, 128 * 20); // about 53 ms: under a third of the way
  expect(p.spectralValue("timbre")).toBeGreaterThan(0.2);
  expect(p.spectralValue("timbre")).toBeLessThan(0.33);
  expect(voice.osc.timbre).toBeGreaterThan(0.1);
  render(p, 48000 * 0.2);
  expect(p.spectralGlides.every(glide => !glide.remaining)).toBe(true);
  expect(voice.osc.timbre).toBe(1);
  // A small step takes the minimum, not 200 ms × 0.01.
  send(p, { command: "controls", controls: { timbre: 0.99, timbreSmoothing: 200, minimumSmoothing: 40 } });
  expect(ms(p.spectralGlides[0].remaining)).toBeCloseTo(40, 0);
});

it("glides Tilt Frequency by octave and Tilt Amount, and jumps when smoothing is turned off", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 440, velocity: 64, timbre: 0 });
  send(p, { command: "controls", controls: { timbreSmoothing: 500, timbreTiltFrequency: 2000, timbreTiltAmount: 0.5 } });
  const tilt = p.spectralGlides[1];
  expect(ms(tilt.remaining)).toBeCloseTo(500 / Math.log2(1000), 0);
  render(p, 128);
  expect(p.spectralValue("timbreTiltFrequency")).toBeGreaterThan(1000);
  expect(p.spectralValue("timbreTiltFrequency")).toBeLessThan(2000);
  expect(p.spectralValue("timbreTiltAmount")).toBeGreaterThan(0);
  expect(p.spectralValue("timbreTiltAmount")).toBeLessThan(0.5);
  send(p, { command: "controls", controls: { timbreSmoothing: 0, timbreTiltFrequency: 2000, timbreTiltAmount: 0.5 } });
  expect(p.spectralGlides.every(glide => !glide.remaining)).toBe(true);
  render(p, 48000 * 0.05);
  const voice = p.voices.get(1);
  expect(voice.osc.timbre).toBeCloseTo(p.timbreFor(voice, voice.mappedPressureTimbre), 12);
});

it("keeps the 10 ms Volume ramp without smoothing and stretches it by Volume Smoothing", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { volume: 0.6 } });
  expect(ms(p.volumeRemaining)).toBeCloseTo(10, 0);
  render(p, 48000 * 0.02);
  send(p, { command: "controls", controls: { volume: 0.1, volumeSmoothing: 200 } });
  expect(ms(p.volumeRemaining)).toBeCloseTo(100, 0);
});

it("glides live Expression Y and pressure, but starts each note at its attack values", () => {
  const p = new Processor();
  const controls = { expressionMode: "envelopes", expressionY: 1, pressureToVolume: 1, pressureToTimbre: 1,
    volumeSmoothing: 200, timbreSmoothing: 300 };
  send(p, { command: "controls", controls });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, pressure: 0.25, timbre: 0.25 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.timbre).toBe(0.25);
  expect(voice.yRemaining).toBeFalsy();
  send(p, { command: "expression", id: 1, timbre: 0.75 });
  render(p, 1);
  expect(ms(voice.yRemaining)).toBeCloseTo(150, 0);
  render(p, 128 * 10);
  expect(voice.timbre).toBeGreaterThan(0.25);
  expect(voice.timbre).toBeLessThan(0.75);
  send(p, { command: "expression", id: 1, pressure: 0.75 });
  render(p, 1);
  // Measured from the level sounding, across the full pressure range.
  const span = Math.abs(p.pressureLevelAt(voice, 1) - p.pressureLevelAt(voice, 0));
  expect(ms(voice.expressionRemaining)).toBeCloseTo(200 * Math.abs(voice.expressionTarget - voice.expressionGain) / span, 0);
  expect(ms(voice.expressionRemaining)).toBeGreaterThan(10);
  expect(ms(voice.pressureRampLeft + Math.round(48000 * 0.002))).toBeGreaterThan(100);
  render(p, 48000 * 0.4);
  expect(voice.yRemaining).toBe(0);
  expect(voice.timbre).toBe(0.75);
});

it("leaves a generated Y on its own curve", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionY: 1, generateYZ: true, timbreSmoothing: 300 } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, pressure: 0, timbre: 0 });
  render(p, 1);
  send(p, { command: "expression", id: 1, timbre: 1 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.yRemaining).toBe(0);
  expect(voice.timbre).toBe(1);
});

it("slews a fast pressure sweep by Volume Smoothing from the level sounding now", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "pressure", pressureToVolume: 1, volumeSmoothing: 500 } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, pressure: 0, timbre: 0 });
  render(p, 1);
  const voice = p.voices.get(1);
  const full = p.pressureLevelAt(voice, 1);
  // 0 to 127 in 30 ms, one step per message.
  for (let step = 1; step <= 127; step++) {
    send(p, { command: "expression", id: 1, pressure: step / 127 });
    render(p, Math.round(48000 * 0.03 / 127));
  }
  expect(voice.expressionGain).toBeLessThan(full * 0.25);
  render(p, 48000 * 0.5);
  expect(voice.expressionGain).toBeCloseTo(full, 6);
});

it("keeps the usual crossfade for a pitch change once a glide has ended", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, timbre: 0 });
  render(p, 1);
  const voice = p.voices.get(1);
  send(p, { command: "controls", controls: { timbre: 1, timbreSmoothing: 40 } });
  render(p, 128);
  expect(voice.transitionLength).toBe(128);
  render(p, 48000 * 0.1);
  expect(voice.transitionRemaining).toBe(0);
  send(p, { command: "frequency", id: 1, frequency: 230 });
  render(p, 1);
  expect(ms(voice.transitionLength)).toBeGreaterThan(5);
});

it("crossfades a glide in every frame, with no pause between blocks", () => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, timbre: 0 });
  render(p, 48000 * 0.05);
  const voice = p.voices.get(1);
  send(p, { command: "controls", controls: { timbre: 1, timbreSmoothing: 100 } });
  render(p, 1);
  const sample = p.voiceSample;
  let frames = 0, fading = 0;
  p.voiceSample = function(v) {
    if (v === voice) { frames++; if (v.transitionRemaining > 0) fading++; }
    return sample.call(this, v);
  };
  for (let block = 0; block < 20; block++) render(p, 128);
  expect(frames).toBe(20 * 128);
  expect(fading).toBe(frames);
});

it("renders a short Timbre ADSR attack in short crossfades", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "envelopes", timbreEnvelope: true,
    timbrePeakOffset: 0.8, timbreSustainOffset: 0.8, timbreAttack: 5, timbreDecay: 0, pressureToTimbre: 0.75 } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, pressure: 0, timbre: 0 });
  render(p, 1);
  const voice = p.voices.get(1);
  const lengths = [];
  const transition = p.transition;
  p.transition = function(...args) {
    transition.apply(this, args);
    if (voice.previous && voice.transitionRemaining === voice.transitionLength) lengths.push(voice.transitionLength);
  };
  // A 5 ms attack is split into 0.5 ms segments and reaches its colour by 6 ms.
  render(p, Math.round(48000 * 0.006));
  expect(lengths.length).toBeGreaterThan(5);
  expect(Math.max(...lengths)).toBe(24);
  const attacked = voice.osc.timbre;
  render(p, 48000 * 0.05);
  expect(voice.osc.timbre).toBeCloseTo(attacked, 6);
  expect(attacked).toBeGreaterThan(0);
});

it("keeps the usual 10 ms crossfades for a long Timbre ADSR stage", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionMode: "envelopes", timbreEnvelope: true,
    timbrePeakOffset: 0.8, timbreSustainOffset: 0.8, timbreAttack: 400, timbreDecay: 0, pressureToTimbre: 0.75 } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, pressure: 0, timbre: 0 });
  render(p, 48000 * 0.1);
  expect(p.voices.get(1).transitionLength).toBe(480);
});

it("ends Expression Y glides when Timbre Smoothing is turned off", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { expressionY: 1, timbreSmoothing: 500 } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 64, pressure: 0, timbre: 0 });
  render(p, 1);
  send(p, { command: "expression", id: 1, timbre: 1 });
  render(p, 128);
  const voice = p.voices.get(1);
  expect(voice.yRemaining).toBeGreaterThan(0);
  send(p, { command: "controls", controls: { expressionY: 1, timbreSmoothing: 0 } });
  expect(voice.yRemaining).toBe(0);
  expect(voice.timbre).toBe(1);
});
it("starts a late note in phase with an on-time one, after a short fade", () => {
  const controls = { expressionMode: "bypass", partials: 9, timbre: .4 };
  const onTime = new Processor();
  send(onTime, { command: "controls", controls });
  send(onTime, { command: "start", id: 1, frequency: 261.63, velocity: 100, timbre: 0, frame: 0 });
  const reference = render(onTime, 1024);
  const late = new Processor();
  send(late, { command: "controls", controls });
  render(late, 256);
  // Due at frame 156, applied at 256: 100 frames late.
  send(late, { command: "start", id: 1, frequency: 261.63, velocity: 100, timbre: 0, frame: 156 });
  const output = render(late, 512);
  expect(Math.abs(output[0])).toBeLessThan(Math.abs(reference[100]) / 10);
  for (let i = 48; i < 512; i++) expect(output[i]).toBeCloseTo(reference[100 + i], 6);
  expect(late.compensatedStarts).toBe(1);
});
it("starts a note fresh when it is later than the catch-up limit", () => {
  const controls = { expressionMode: "bypass", partials: 9, timbre: .4 };
  const onTime = new Processor();
  send(onTime, { command: "controls", controls });
  send(onTime, { command: "start", id: 1, frequency: 261.63, velocity: 100, timbre: 0, frame: 0 });
  const reference = render(onTime, 256);
  const late = new Processor();
  send(late, { command: "controls", controls });
  for (let n = 0; n < 24; n++) render(late);
  send(late, { command: "start", id: 1, frequency: 261.63, velocity: 100, timbre: 0, frame: 0 });
  expect(Array.from(render(late, 256))).toEqual(Array.from(reference));
  expect(late.compensatedStarts).toBe(0);
  expect(late.lateBeyondCompensation).toBe(1);
});
