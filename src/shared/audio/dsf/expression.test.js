import { afterEach, beforeEach, expect, it, vi } from "vitest";

let Processor;
const neutral = { expressionMode: "envelopes", partials: 1024, timbre: .25,
  timbreTiltFrequency: 1000, timbreTiltAmount: 0,
  timbreLag: 0, releaseAmount: 0, releaseSpeed: 8, releaseDuration: 180,
  attack: 0, decay: 0, sustain: 1, release: 80, volume: .2,
  volumeEnvelope: true, timbreEnvelope: true, timbrePeakOffset: 0,
  timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: 0, timbreRelease: 0,
  velocity: false, velocityToVolume: 0, velocityToTimbre: 0, velocityToAttack: 0,
  releaseVelocity: false, releaseVelocityToRelease: 0,
  pressureToVolume: 0, pressureToTimbre: .5, expressionY: 0, iso226: 0, generateYZ: false };

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("sampleRate", 48000);
  vi.stubGlobal("currentFrame", 0);
  vi.stubGlobal("AudioWorkletProcessor", class {
    constructor() { this.port = { postMessage: () => {} }; }
  });
  vi.stubGlobal("registerProcessor", (_name, type) => { Processor = type; });
  await import("./dsf-processor.js");
});
afterEach(() => vi.unstubAllGlobals());

function send(processor, event) {
  processor.message(event.command === "controls"
    ? { ...event, controls: { ...neutral, ...event.controls } } : event);
}
function render(processor, frames = 1000) {
  processor.process([], [[new Float32Array(frames)]]);
}

it("keeps Bypass fixed and suppresses envelope, velocity, pressure and Y modulation", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { expressionMode: "bypass", attack: 100,
    velocityToVolume: 1, velocityToTimbre: 1, velocityToAttack: 1, releaseVelocityToRelease: 1,
    pressureToVolume: 2, pressureToTimbre: 1, expressionY: 1, generateYZ: true,
    releaseAmount: .8, timbreLag: 500 } });
  expect(processor.controls).toMatchObject({ expressionMode: "bypass", bypassEnvelopesAndVelocity: true,
    volumeEnvelope: false, timbreEnvelope: false, velocityToVolume: 0, velocityToTimbre: 0,
    velocityToAttack: 0, releaseVelocityToRelease: 0, pressureToVolume: 0,
    pressureToTimbre: 0, expressionY: 0, generateYZ: false, releaseAmount: 0, timbreLag: 0 });

  send(processor, { command: "start", id: 1, frequency: 440, velocity: 127, pressure: 0, timbre: 0 });
  render(processor, 1);
  const voice = processor.voices.get(1);
  expect(voice.gain).toBe(1);
  expect(voice.expressionGain).toBe(1);
  expect(voice.timbreEnvelope).toBeFalsy();
  expect(voice.generated).toBeNull();
  send(processor, { command: "expression", id: 1, pressure: 1, timbre: 1 });
  render(processor);
  expect(voice.gain).toBe(1);
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBeCloseTo(processor.controls.timbre, 12);
});

it("tilts Timbre around the selected frequency in every expression mode", () => {
  const processor = new Processor();
  const pivot = Math.sqrt(20 * 20000);
  send(processor, { command: "controls", controls: { expressionMode: "bypass", timbre: .5,
    timbreTiltFrequency: pivot, timbreTiltAmount: .5 } });
  expect(processor.timbreFor({ frequency: 20, velocity: 64 })).toBeCloseTo(0, 12);
  expect(processor.timbreFor({ frequency: pivot, velocity: 64 })).toBeCloseTo(.5, 12);
  expect(processor.timbreFor({ frequency: 20000, velocity: 64 })).toBeCloseTo(1, 12);

  send(processor, { command: "controls", controls: { expressionMode: "pressure", timbre: .5,
    timbreTiltFrequency: pivot, timbreTiltAmount: -.5 } });
  expect(processor.timbreFor({ frequency: 20, velocity: 64, pressure: 0 })).toBeCloseTo(1, 12);
  expect(processor.timbreFor({ frequency: pivot, velocity: 64, pressure: 0 })).toBeCloseTo(.5, 12);
  expect(processor.timbreFor({ frequency: 20000, velocity: 64, pressure: 0 })).toBeCloseTo(0, 12);
});

it("runs both ADSRs and expression routes in Envelopes mode", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { expressionMode: "envelopes",
    attack: 10, decay: 0, sustain: .5, pressureToVolume: 2, pressureToTimbre: 1,
    timbrePeakOffset: .4, timbreSustainOffset: .2, timbreAttack: 0, timbreDecay: 0 } });
  send(processor, { command: "start", id: 1, frequency: 440, velocity: 64, pressure: 1 });
  render(processor, 1);
  const voice = processor.voices.get(1);
  expect(processor.controls).toMatchObject({ expressionMode: "envelopes", bypassEnvelopesAndVelocity: false,
    volumeEnvelope: true, timbreEnvelope: true, pressureToVolume: 2, pressureToTimbre: 1 });
  expect(voice.stage).toBe("attack");
  expect(voice.remaining).toBe(479);
  expect(voice.gain).toBeGreaterThan(0);
  expect(voice.gain).toBeLessThan(1);
  expect(voice.expressionGain).toBeCloseTo(10 ** (12 / 20), 12);
  expect(voice.timbreEnvelope.stage).toBe("sustain");
  expect(voice.timbreEnvelope.gain).toBe(.2);
  expect(processor.timbreFor(voice)).toBeCloseTo(.9, 12);

  send(processor, { command: "stop", id: 1 });
  render(processor, 1);
  expect(voice.stage).toBe("release");
  expect(voice.timbreEnvelope.stage).toBe("release");
});

it.each([[0, .25, 0], [.5, .5, .5], [1, .75, 1]])(
  "uses centered signed Pressure → Timbre at fader %s", (depth, halfPressure, fullPressure) => {
    const processor = new Processor();
    send(processor, { command: "controls", controls: { timbre: .5, pressureToTimbre: depth } });
    for (const [pressure, expected] of [[0, .5], [.5, halfPressure], [1, fullPressure]]) {
      const voice = { velocity: 64, pressure, timbre: 0 };
      expect(processor.timbreFor(voice)).toBeCloseTo(expected, 12);
    }
  },
);

it.each([[0, 1], [.5, 10 ** (1.5 / 20)], [1, 10 ** (12 / 20)]])(
  "adds cubic decibel pressure gain up to the selected 12 dB at pressure %s", (pressure, expected) => {
    const processor = new Processor();
    send(processor, { command: "controls", controls: { pressureToVolume: 2 } });
    send(processor, { command: "start", id: pressure + 1, frequency: 440, pressure });
    render(processor, 1);
    expect(processor.voices.get(pressure + 1).expressionGain).toBeCloseTo(expected, 12);
  },
);

it("applies high Y before the signed pressure timbre offset", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { timbre: .25, expressionY: 1, pressureToTimbre: .5 } });
  expect(processor.timbreFor({ velocity: 64, pressure: 0, timbre: 1 })).toBeCloseTo(.8125, 12);
  send(processor, { command: "controls", controls: { timbre: .25, expressionY: 1, pressureToTimbre: 1 } });
  expect(processor.timbreFor({ velocity: 64, pressure: 1, timbre: 1 })).toBe(1);
});

it.each([[0, .25], [64 / 127, .25], [1, .8125]])(
  "maps high Expression Y %s into the available Timbre range", (timbre, expected) => {
    const processor = new Processor();
    send(processor, { command: "controls", controls: { timbre: .25, expressionY: 1 } });
    expect(processor.timbreFor({ velocity: 64, pressure: 0, timbre })).toBeCloseTo(expected, 12);
  },
);

it("smooths pressure volume toward its cubic dB target", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { pressureToVolume: 2 } });
  send(processor, { command: "start", id: 1, frequency: 440, pressure: 0 });
  render(processor, 1);
  const voice = processor.voices.get(1);
  const target = 10 ** (12 / 20);
  send(processor, { command: "expression", id: 1, pressure: 1 });
  render(processor, 1);
  expect(voice.expressionRemaining).toBe(959);
  render(processor, 479);
  expect(voice.expressionGain).toBeCloseTo((1 + target) / 2, 12);
  expect(voice.expressionRemaining).toBe(480);
  render(processor, 480);
  expect(voice.expressionGain).toBeCloseTo(target, 12);
});

it("uses the Timbre Lag time across the full signed pressure range", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { timbre: .25, pressureToTimbre: 1, timbreLag: 500 } });
  send(processor, { command: "start", id: 1, frequency: 440, pressure: 0 });
  render(processor, 1);
  const voice = processor.voices.get(1);
  send(processor, { command: "expression", id: 1, pressure: 1 });
  render(processor, 12000);
  expect(voice.osc.timbre).toBeCloseTo(.5, 2);
  render(processor, 12000);
  expect(voice.osc.timbre).toBeCloseTo(.75, 12);
});

it("keeps pressure gain and signed timbre independent for each voice", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { timbre: .4, pressureToVolume: 2, pressureToTimbre: 1 } });
  send(processor, { command: "start", id: 1, frequency: 220, pressure: 1 });
  send(processor, { command: "start", id: 2, frequency: 440, pressure: 0 });
  render(processor, 1000);
  expect(processor.voices.get(1).expressionGain).toBeCloseTo(10 ** (12 / 20), 12);
  expect(processor.voices.get(1).osc.timbre).toBeCloseTo(.9, 12);
  expect(processor.voices.get(2).expressionGain).toBe(1);
  expect(processor.voices.get(2).osc.timbre).toBeCloseTo(.4, 12);
});

it("restores pressure responses when a held note returns from Bypass to Envelopes", () => {
  const processor = new Processor();
  const controls = { volumeEnvelope: false, timbreEnvelope: false,
    pressureToVolume: 2, pressureToTimbre: 1, expressionY: 0 };
  send(processor, { command: "controls", controls: { ...controls, expressionMode: "envelopes" } });
  send(processor, { command: "start", id: 1, frequency: 440, pressure: 1 });
  render(processor);
  const voice = processor.voices.get(1);
  const boosted = 10 ** (12 / 20);
  expect(voice.expressionGain).toBeCloseTo(boosted, 12);
  expect(voice.osc.timbre).toBeCloseTo(.75, 12);

  send(processor, { command: "controls", controls: { ...controls, expressionMode: "bypass" } });
  render(processor);
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBeCloseTo(.25, 12);

  send(processor, { command: "controls", controls: { ...controls, expressionMode: "envelopes" } });
  render(processor);
  expect(voice.expressionGain).toBeCloseTo(boosted, 12);
  expect(voice.osc.timbre).toBeCloseTo(.75, 12);
});

it("does not rearticulate the release accent while hovering in the lift band", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { releaseAmount: 1 } });
  send(processor, { command: "start", id: 1, frequency: 440, pressure: .3 });
  render(processor);
  const voice = processor.voices.get(1);
  function pressure(value) {
    send(processor, { command: "expression", id: 1, pressure: value });
    render(processor, 144);
  }
  pressure(24 / 127);
  const first = voice.pluckStart;
  for (const value of [25, 24, 31, 26, 24]) pressure(value / 127);
  expect(voice.pluckStart).toBe(first);
  pressure(32 / 127);
  pressure(24 / 127);
  expect(voice.pluckStart).toBeGreaterThan(first);
});

it("adds the release accent on pressure lift while Envelopes mode is active", () => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { expressionMode: "envelopes",
    releaseAmount: .35, releaseSpeed: 8, timbre: .25 } });
  send(processor, { command: "start", id: 1, frequency: 440, pressure: .8 });
  render(processor, 1);
  const voice = processor.voices.get(1);
  send(processor, { command: "expression", id: 1, pressure: 0 });
  render(processor, 384);
  expect(voice.pluckPeak).toBeGreaterThan(0);
  expect(voice.osc.timbre).toBeGreaterThan(.25);
  expect(voice.osc.timbre).toBeLessThanOrEqual(1);
});

it.each([false, true])("hands note-off to the volume ADSR from its live level after lift %s", lift => {
  const processor = new Processor();
  send(processor, { command: "controls", controls: { pressureToVolume: 1, releaseAmount: .3,
    releaseDuration: 125, release: 120, releaseVelocityToRelease: 1 } });
  send(processor, { command: "start", id: 1, frequency: 440, pressure: .8 });
  render(processor);
  if (lift) {
    send(processor, { command: "expression", id: 1, pressure: 0 });
    render(processor, 120);
  }
  const voice = processor.voices.get(1);
  const level = voice.gain * voice.expressionGain;
  expect(level).toBeGreaterThan(0);
  processor.apply({ command: "stop", id: 1, velocity: 127 });
  expect(voice.gain * voice.expressionGain).toBe(level);
  expect(voice.expressionRemaining).toBe(0);
  expect(voice.remaining).toBe(1440);
  render(processor, 1439);
  expect(processor.voices.has(1)).toBe(true);
  render(processor, 1);
  expect(processor.voices.has(1)).toBe(false);
});
