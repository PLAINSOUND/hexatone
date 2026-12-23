import { expect, it } from "vitest";
import { SampleVoice, sampleZone } from "./sample-voice.js";

const SR = 48000;
const ramp = n => Float32Array.from({ length: n }, (_, i) => i / n);
const run = (voice, frames) => {
  const left = [], right = [];
  for (let i = 0; i < frames; i++) { voice.next(); left.push(voice.left); right.push(voice.right); }
  return { left, right };
};

it("plays the buffer at rate 1 with its gain, then ends", () => {
  const data = ramp(64);
  const voice = new SampleVoice(SR);
  voice.start({ zone: sampleZone([data], SR), rate: 1, gain: .5 });
  const { left, right } = run(voice, 64);
  left.forEach((x, i) => expect(x).toBeCloseTo(data[i] * .5, 7));
  expect(right).toEqual(left);
  expect(voice.next()).toBe(false);
});

it("interpolates linearly between frames and holds the last frame", () => {
  const voice = new SampleVoice(SR);
  voice.start({ zone: sampleZone([Float32Array.of(0, 1, 0, 1)], SR), rate: .5, gain: 1 });
  expect(run(voice, 8).left).toEqual([0, .5, 1, .5, 0, .5, 1, 1]);
});

it("loops the whole buffer when its loop points are not a valid loop", () => {
  const voice = new SampleVoice(SR);
  voice.start({ zone: sampleZone([Float32Array.of(1, 2, 3)], SR, { loop: true, loopStart: 1, loopEnd: 0 }), rate: 1, gain: 1 });
  expect(run(voice, 7).left).toEqual([1, 2, 3, 1, 2, 3, 1]);
});

it("loops between valid loop points, wrapping the interpolation", () => {
  const voice = new SampleVoice(4);
  const zone = sampleZone([Float32Array.of(0, 10, 20, 30, 40, 50)], 4, { loop: true, loopStart: .5, loopEnd: 1 });
  expect(zone).toMatchObject({ loopStart: 2, loopEnd: 4 });
  voice.start({ zone, rate: .5, gain: 1 });
  expect(run(voice, 10).left).toEqual([0, 5, 10, 15, 20, 25, 30, 25, 20, 25]);
});

it("rises linearly over the attack and fades linearly to the end on release", () => {
  const voice = new SampleVoice(SR);
  voice.start({ zone: sampleZone([new Float32Array(100).fill(1)], SR), rate: 1, gain: 1, attackFrames: 4 });
  expect(run(voice, 6).left).toEqual([0, .25, .5, .75, 1, 1]);
  voice.release(4);
  expect(run(voice, 4).left).toEqual([1, .75, .5, .25]);
  expect(voice.next()).toBe(false);
});

it("freezes the expression gain at release", () => {
  const voice = new SampleVoice(SR);
  voice.start({ zone: sampleZone([new Float32Array(SR).fill(1)], SR), rate: 1, gain: 1 });
  voice.setExpression(2, .04);
  run(voice, 100);
  const held = voice.expression;
  voice.release(1000);
  run(voice, 500);
  expect(voice.expression).toBe(held);
});

it("glides the rate like setTargetAtTime and steps without a time constant", () => {
  const voice = new SampleVoice(SR);
  voice.start({ zone: sampleZone([new Float32Array(SR)], SR), rate: 1, gain: 1 });
  voice.setRate(2, .005);
  run(voice, 240);
  expect(voice.rate).toBeCloseTo(2 - Math.exp(-1), 3);
  voice.setRate(.5, 0);
  expect(voice.rate).toBe(.5);
});

it("starts a late voice where an on-time one would be", () => {
  const data = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i * .05));
  const zone = sampleZone([data], SR, { loop: true });
  const onTime = new SampleVoice(SR);
  onTime.start({ zone, rate: 1.3, gain: 1 });
  const reference = run(onTime, 600).left;
  const late = new SampleVoice(SR);
  late.start({ zone, rate: 1.3, gain: 1, skip: 100 });
  run(late, 500).left.forEach((x, i) => expect(x).toBeCloseTo(reference[100 + i], 6));
});

it("filters like Web Audio's lowpass, whose Q is in dB", () => {
  const cutoff = 1000;
  const data = Float32Array.from({ length: SR }, (_, i) => Math.sin(2 * Math.PI * cutoff * i / SR));
  const voice = new SampleVoice(SR);
  voice.start({ zone: sampleZone([data], SR), rate: 1, gain: 1, cutoff });
  const out = run(voice, SR / 2).left.slice(SR / 4);
  // At the cutoff the RBJ lowpass gain equals Q as a ratio: 1 dB.
  expect(20 * Math.log10(Math.max(...out))).toBeCloseTo(1, 2);
});
