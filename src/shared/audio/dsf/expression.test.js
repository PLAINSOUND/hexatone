import { afterEach, beforeEach, expect, it, vi } from "vitest";
let Processor;
const neutral = { partials: 1024, timbre: 0, attack: 0, decay: 0, sustain: 1, release: 80, volume: 0.2,
  timbrePeakOffset: 0, timbreSustainOffset: 0, velocity: false, releaseVelocity: false, pressureToVolume: false, pressureToTimbre: false, expressionY: false, iso226: false };
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("sampleRate", 48000);
  vi.stubGlobal("currentFrame", 0);
  vi.stubGlobal("AudioWorkletProcessor", class { constructor() { this.port = { postMessage: vi.fn() }; } });
  vi.stubGlobal("registerProcessor", (_name, type) => { Processor = type; });
  await import("./dsf-processor.js");
  const Base = Processor;
  Processor = class extends Base {
    constructor() { super(); this.controls = { ...neutral }; this.prepareControls(); this.volume = neutral.volume; }
  };
});
afterEach(() => vi.unstubAllGlobals());
function send(p, event) { p.message(event.command === "controls"
  ? { ...event, controls: { ...neutral, ...event.controls } } : event); }
function render(p, length = 1000) { p.process([], [[new Float32Array(length)]]); }
it("skips disabled expression work, remembers positions and applies live amounts smoothly", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { pressureToVolume: 0, pressureToTimbre: 0, expressionY: 0, timbre: .25 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  const transition = vi.spyOn(p, "transition"), gain = vi.spyOn(p, "expressiveGain");
  send(p, { command: "expression", id: 1, pressure: 1, timbre: 1 });
  render(p);
  const voice = p.voices.get(1);
  expect(transition).not.toHaveBeenCalled();
  expect(gain).not.toHaveBeenCalled();
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBe(.25);
  send(p, { command: "controls", controls: { pressureToVolume: .5, pressureToTimbre: .5, expressionY: .5, timbre: .25 } });
  render(p);
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBeCloseTo(.53125, 12);
  send(p, { command: "controls", controls: { pressureToVolume: 0, pressureToTimbre: 0, expressionY: 0, timbre: .25 } });
  render(p);
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBe(.25);
});
it("adds a light-pressure contribution that fades quickly and returns on falling pressure", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: 0.25, pressureToVolume: true, pressureToTimbre: true } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: 0.04 });
  render(p);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.01);
  send(p, { command: "expression", id: 1, pressure: 0.22 });
  render(p);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.055);
  send(p, { command: "expression", id: 1, pressure: 0.4 });
  render(p);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.1);
  send(p, { command: "expression", id: 1, pressure: 0.04 });
  render(p);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.01);
  send(p, { command: "expression", id: 1, pressure: 0 });
  render(p);
  expect(p.voices.get(1).osc.timbre).toBe(0);
  send(p, { command: "controls", controls: { timbre: 0.25 } });
  send(p, { command: "expression", id: 1, pressure: 0.04 });
  render(p);
  expect(p.voices.get(1).osc.timbre).toBe(0.25);
});
it("scales the base gain linearly at onset and during a held note", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { pressureToVolume: true, pressureToTimbre: true } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: 0.25 });
  render(p);
  expect(p.voices.get(1).expressionGain).toBeCloseTo(.25);
  send(p, { command: "expression", id: 1, pressure: 0.5 });
  render(p);
  expect(p.voices.get(1).expressionGain).toBe(.5);
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p);
  expect(p.voices.get(1).expressionGain).toBe(1);
  send(p, { command: "expression", id: 1, pressure: 0 });
  render(p);
  expect(p.voices.get(1).expressionGain).toBe(0);
});
it("adds pressure gain and a small timbre boost independently per voice", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: 0.4, pressureToVolume: true, pressureToTimbre: true, expressionY: true } });
  send(p, { command: "start", id: 1, frequency: 220 });
  send(p, { command: "start", id: 2, frequency: 440, pressure: 0 });
  render(p);
  send(p, { command: "expression", id: 1, pressure: 1, timbre: 1 });
  render(p);
  expect(p.voices.get(1).expressionGain).toBe(1);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.85);
  expect(p.voices.get(2).expressionGain).toBe(0);
  expect(p.voices.get(2).osc.timbre).toBeCloseTo(0);
  send(p, { command: "controls", controls: { timbre: 0.4 } });
  render(p);
  expect(p.voices.get(1).expressionGain).toBe(1);
  expect(p.voices.get(1).osc.timbre).toBe(0.4);
});
it("remembers expression while disabled and scales only the remaining brightness", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: 0.95 } });
  send(p, { command: "start", id: 1, frequency: 220, pressure: 1, timbre: 0 });
  render(p);
  expect(p.voices.get(1).expressionGain).toBe(1);
  expect(p.voices.get(1).osc.timbre).toBe(0.95);
  send(p, { command: "controls", controls: { timbre: 0.95, pressureToVolume: true, pressureToTimbre: true, expressionY: true } });
  render(p);
  expect(p.voices.get(1).expressionGain).toBe(1);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.95);
});
it("makes fast attacks and releases four times quicker only when velocity is enabled", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { attack: 100, release: 100, velocity: true, releaseVelocity: true } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 127 });
  render(p, 1);
  expect(p.voices.get(1).remaining).toBe(1199);
  render(p, 1199);
  expect(p.voices.get(1).gain).toBe(4);
  expect(p.voices.get(1).osc.timbre).toBe(0.25);
  send(p, { command: "stop", id: 1, velocity: 127 });
  render(p, 1199);
  expect(p.voices.has(1)).toBe(true);
  render(p, 1);
  expect(p.voices.has(1)).toBe(false);
  send(p, { command: "controls", controls: { attack: 100, release: 100 } });
  send(p, { command: "start", id: 2, frequency: 440, velocity: 127 });
  render(p, 1);
  expect(p.voices.get(2).remaining).toBe(4799);
});
it("curves velocity effects toward the extremes while retaining the central envelope times", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { velocity: true } });
  expect(p.envelopeTime(100, 0)).toBe(400);
  expect(p.envelopeTime(100, 64)).toBe(100);
  expect(p.envelopeTime(100, 127)).toBe(25);
  expect(p.envelopeTime(100, 32)).toBe(137.5);
  expect(p.envelopeTime(100, 96)).toBeGreaterThan(90);
  expect(p.attackLevel({ velocity: 0 })).toBeCloseTo(.25);
  expect(p.attackLevel({ velocity: 64 })).toBe(1);
  expect(p.attackLevel({ velocity: 127 })).toBe(4);
  expect(p.envelopeTime(0, 0)).toBe(0);
  send(p, { command: "controls", controls: { attack: 100, release: 100, velocity: true, releaseVelocity: true } });
  send(p, { command: "start", id: 1, frequency: 440, velocity: 0 });
  render(p, 19200);
  expect(p.voices.get(1).gain).toBeCloseTo(.25);
  send(p, { command: "stop", id: 1, velocity: 0 });
  render(p, 19199);
  expect(p.voices.has(1)).toBe(true);
  render(p, 1);
  expect(p.voices.has(1)).toBe(false);
});
it.each([[0, .25], [32 / 127, .25], [64 / 127, .25], [95.5 / 127, .53125], [1, .8125]])(
  "maps Expression Y %f to timbre %f around a quarter-scale base", (timbre, expected) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { timbre: .25, expressionY: true } });
    send(p, { command: "start", id: 1, frequency: 440, timbre });
    render(p);
    expect(p.voices.get(1).osc.timbre).toBeCloseTo(expected, 12);
  },
);
it("uses Expression's adjusted base for the envelope and releases back to it", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .25, expressionY: 1,
    timbrePeakOffset: -.5, timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: -.5, timbreRelease: 10 } });
  send(p, { command: "start", id: 1, frequency: 440, timbre: 0 });
  render(p);
  const voice = p.voices.get(1);
  expect(voice.osc.timbre).toBeCloseTo(.125, 12);
  send(p, { command: "expression", id: 1, timbre: 1 });
  render(p);
  expect(voice.osc.timbre).toBeCloseTo(.40625, 12);
  send(p, { command: "stop", id: 1 });
  render(p);
  expect(voice.osc.timbre).toBeCloseTo(.8125, 12);
});
it.each([0, 1])("keeps relative Expression and envelope offsets bounded at base %f", base => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: base, expressionY: 1 } });
  const voice = { velocity: 64, pressure: 0, timbre: 0 };
  expect(p.timbreFor(voice)).toBeCloseTo(base, 12);
  voice.timbre = 1;
  expect(p.timbreFor(voice)).toBeCloseTo(base + .75 * (1 - base), 12);
  voice.timbreEnvelope = { gain: -1 };
  expect(p.timbreFor(voice)).toBe(0);
  voice.timbreEnvelope.gain = 1;
  expect(p.timbreFor(voice)).toBe(1);
});
it.each([[0, .01], [.3, .019], [.6, .028], [-.1, .009]])(
  "retains full pressure contribution during a held timbre envelope of amount %f", (amount, expected) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { timbre: .25, pressureToVolume: true, pressureToTimbre: true,
      timbrePeakOffset: amount, timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: amount } });
    send(p, { command: "start", id: 1, frequency: 440, pressure: .04 });
    render(p);
    expect(p.voices.get(1).osc.timbre).toBeCloseTo(expected, 12);
    expect(p.voices.get(1).expressionGain).toBeCloseTo(.04, 12);
  },
);
it("retains the pressure contribution as the held timbre envelope decays to zero", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .25, pressureToVolume: true, pressureToTimbre: true,
    timbrePeakOffset: .6, timbreAttack: 0, timbreDecay: 100, timbreSustainOffset: 0 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .04 });
  render(p, 1);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.028, 12);
  render(p, 6000);
  expect(p.voices.get(1).timbreEnvelope.gain).toBe(0);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.01, 12);
});
it.each([-.2, .2])("scales timbre by pressure at release with timbre envelope amount %f", amount => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .5, pressureToVolume: true, pressureToTimbre: true, release: 300,
    timbrePeakOffset: amount, timbreAttack: 0, timbreDecay: 0, timbreSustainOffset: amount, timbreRelease: 100 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .04 });
  render(p, 1);
  const voice = p.voices.get(1), pressureGain = voice.expressionGain;
  const held = (.5 + amount * .5) * .04;
  expect(voice.osc.timbre).toBeCloseTo(held, 12);
  p.apply({ command: "stop", id: 1, velocity: 64, frame: p.frame });
  expect(voice.osc.timbre).toBeCloseTo(held, 12);
  render(p, 6000);
  expect(voice.timbreEnvelope.gain).toBe(0);
  expect(voice.osc.timbre).toBeCloseTo(.02, 12);
  expect(voice.expressionGain).toBe(pressureGain);
  expect(p.voices.has(1)).toBe(true);
});
it("keeps release pressure contribution available when timbre ADSR is bypassed", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .5, pressureToVolume: true, pressureToTimbre: true,
    timbrePeakOffset: -.2, timbreEnvelope: false, release: 300 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .04 });
  render(p, 1);
  send(p, { command: "stop", id: 1 });
  render(p, 1000);
  expect(p.voices.get(1).osc.timbre).toBeCloseTo(.02, 12);
});

it("raises the base at high Y before scaling it by pressure", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .1, expressionY: 1, pressureToVolume: 1, pressureToTimbre: 1 } });
  const voice = { velocity: 64, timbre: 1, pressure: .4 };
  expect(p.timbreFor(voice)).toBeCloseTo(.775 * voice.pressure);
  voice.pressure = .7;
  expect(p.timbreFor(voice)).toBeCloseTo(.775 * voice.pressure);
  voice.pressure = 1;
  expect(p.timbreFor(voice)).toBeCloseTo(.775 * voice.pressure);
});

it.each([false, true])("applies only the high-Y lift during a pressure sweep with bypass %s", bypass => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: bypass,
    volumeEnvelope: false, timbreEnvelope: false, generateYZ: false, releaseAmount: 0,
    timbreLag: 0, timbre: .25, expressionY: 1, pressureToTimbre: 1 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  for (const [y, base] of [[0, .25], [64 / 127, .25], [.8, .25 + .75 * ((.8 - 64 / 127) / (1 - 64 / 127)) * .75], [1, .8125]]) {
    for (const pressure of [.25, .75, 1]) {
      send(p, { command: "expression", id: 1, pressure, timbre: y });
      render(p);
      expect(p.voices.get(1).osc.timbre).toBeCloseTo(base * pressure, 12);
    }
  }
});

it("switches a held voice between generated YZ and the latest direct expression", () => {
  const p = new Processor();
  const controls = { pressureToVolume: 1, pressureToTimbre: 1, expressionY: 1, timbre: .25 };
  send(p, { command: "controls", controls: { ...controls, generateYZ: true } });
  send(p, { command: "start", id: 1, frequency: 220, velocity: 100 });
  render(p, 2000);
  const voice = p.voices.get(1);
  expect(voice.generatedValues.timbre).toBeCloseTo(69 / 127);
  send(p, { command: "expression", id: 1, pressure: 1, timbre: 0 });
  render(p, 4000);
  expect(voice.generatedValues.timbre).toBe(1);
  send(p, { command: "controls", controls });
  render(p, 1000);
  expect(voice.generatedValues).toBeNull();
  expect(voice.timbre).toBe(0);
  expect(voice.pressure).toBe(1);
});

it("keeps a pressure-only attack silent until Z arrives, independently of velocity", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 1, velocityToVolume: 1, velocityToTimbre: 1, timbrePeakOffset: .8 } });
  for (const [id, velocity] of [[1, 1], [2, 127]])
    send(p, { command: "start", id, frequency: 440, velocity, pressure: 0 });
  render(p);
  for (const voice of p.voices.values()) {
    expect(voice.expressionGain).toBe(0);
    expect(voice.gain).toBe(1);
    expect(voice.timbreEnvelope).toBeFalsy();
    send(p, { command: "expression", id: voice.id, pressure: 1 });
  }
  render(p);
  expect(p.voices.size).toBe(2);
  for (const voice of p.voices.values()) expect(voice.expressionGain).toBe(1);
});

it("tracks the linear pressure-only amplitude curve through a held note", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 1, volume: .5, timbre: .25, partials: 1024 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  for (const [pressure, amplitude] of [[.25, .25], [.5, .5], [.75, .75], [1, 1], [0, 0]]) {
    send(p, { command: "expression", id: 1, pressure });
    render(p);
    expect(p.voices.get(1).expressionGain).toBeCloseTo(amplitude);
  }
});

it("adjusts pressure volume and timbre independently on a held note", () => {
  const p = new Processor();
  const controls = { bypassEnvelopesAndVelocity: true, timbre: .25,
    pressureToVolume: 1, pressureToTimbre: 0 };
  send(p, { command: "controls", controls });
  send(p, { command: "start", id: 1, frequency: 440, pressure: 1 });
  render(p);
  const voice = p.voices.get(1);
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBe(0);
  send(p, { command: "controls", controls: { ...controls, pressureToTimbre: 1 } });
  render(p);
  const bright = p.timbreFor(voice);
  expect(bright).toBe(.25);
  expect(voice.expressionGain).toBe(1);
  send(p, { command: "controls", controls: { ...controls, pressureToVolume: .5, pressureToTimbre: 1 } });
  render(p);
  expect(voice.expressionGain).toBe(1);
  expect(p.timbreFor(voice)).toBe(bright);
});

it.each([[0, 0], [.1, .925], [.5, .625], [1, .25], [1.5, .25], [2, .25]])("sets the pressure dynamic range to %s while gating silence", (depth, quarterLevel) => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true, pressureToVolume: depth } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: 0 });
  render(p);
  const voice = p.voices.get(1);
  expect(voice.expressionGain).toBe(0);
  for (const [pressure, target] of [[.25, quarterLevel], [.5, 1 - .5 * Math.min(depth, 1)],
    [.75, 1 - .25 * Math.min(depth, 1) + .125 * Math.max(0, depth - 1)], [1, Math.max(1, depth)], [0, 0]]) {
    send(p, { command: "expression", id: 1, pressure });
    render(p);
    expect(voice.expressionGain).toBeCloseTo(depth === 0 ? 0 : target, 10);
  }
});

it.each([[.01, 48], [.05, 240], [.1, 480], [.5, 480], [1, 480], [1.25, 600], [1.5, 720], [2, 960]])("scales bypass pressure smoothing at depth %s", (depth, frames) => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true, pressureToVolume: depth } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p, 1);
  const voice = p.voices.get(1);
  for (const pressure of [1, 0]) {
    send(p, { command: "expression", id: 1, pressure });
    render(p, 1);
    expect(voice.expressionRemaining).toBe(Math.max(0, frames - 1));
    const peak = Math.max(1, depth);
    expect(voice.expressionGain).toBeCloseTo(peak * (pressure ? 1 / frames : 1 - 1 / frames));
    if (frames) render(p, frames - 1);
  }
});

it("fades a held note to Off and can reverse the fade from its current level", () => {
  const p = new Processor();
  const setDepth = depth => send(p, { command: "controls",
    controls: { bypassEnvelopesAndVelocity: true, pressureToVolume: depth } });
  setDepth(1);
  send(p, { command: "start", id: 1, frequency: 440, pressure: 1 });
  render(p);
  const voice = p.voices.get(1);
  setDepth(0);
  render(p, 240);
  expect(voice.expressionGain).toBeCloseTo(.5);
  setDepth(.01);
  expect(voice.expressionGain).toBeCloseTo(.5);
  render(p, 48);
  expect(voice.expressionGain).toBe(1);
  setDepth(0);
  render(p, 480);
  expect(voice.expressionGain).toBe(0);
});

it.each([[0, 0, 0, 480], [.01, .7475, 1, 48], [.1, .725, 1, 480],
  [1, .5, 1, 480], [1.5, .5, 1.5, 720], [2, .5, 2, 960]])(
  "shapes and smooths pressure timbre at depth %s", (depth, mid, peak, frames) => {
    const p = new Processor();
    send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
      timbre: .25, pressureToTimbre: depth } });
    send(p, { command: "start", id: 1, frequency: 440 });
    render(p);
    for (const [pressure, factor] of [[.5, mid], [1, peak], [0, 0]]) {
      send(p, { command: "expression", id: 1, pressure });
      render(p, 1);
      const voice = p.voices.get(1);
      if (depth) expect(voice.transitionRemaining + voice.pressureRampLeft).toBe(frames - 1);
      render(p, frames - 1);
      expect(voice.osc.timbre).toBeCloseTo(.25 * factor);
    }
  });

it.each([[0, .375], [64 / 127, .375], [1, .84375]])("anchors full-pressure timbre to the Y-adjusted position at %s", (y, expected) => {
  const p = new Processor();
  send(p, { command: "start", id: 1, frequency: 440, pressure: 1, timbre: y });
  render(p);
  for (const depth of [.01, .25, .5, .75, 1]) {
    send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
      timbre: .375, expressionY: 1, pressureToTimbre: depth } });
    render(p);
    expect(p.voices.get(1).osc.timbre).toBeCloseTo(expected);
  }
});

it("keeps direct Timbre edits independent of pressure lag", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .1, timbreLag: 1000 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  send(p, { command: "controls", controls: { timbre: .9, timbreLag: 1000 } });
  render(p, 480);
  expect(p.voices.get(1).osc.timbre).toBe(.9);
});

it.each([1, 2])("times pressure slew relative to the reachable Timbre fader peak at depth %s", depth => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    timbre: .25, pressureToTimbre: depth, timbreLag: 100 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  send(p, { command: "expression", id: 1, pressure: 1 });
  render(p, 2400);
  const voice = p.voices.get(1);
  const peak = .25 * depth;
  expect(voice.osc.timbre / peak).toBeGreaterThanOrEqual(.49);
  expect(voice.osc.timbre / peak).toBeLessThan(.55);
  render(p, 2401);
  expect(voice.osc.timbre).toBe(peak);
  expect(voice.transitionRemaining).toBe(0);
});

it.each(["lift", "note-off"])("keeps a short audible timbre accent on %s", gesture => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 0, releaseAmount: .35 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .8 });
  render(p);
  const voice = p.voices.get(1);
  expect(voice.osc.timbre).toBe(0);
  send(p, gesture === "lift" ? { command: "expression", id: 1, pressure: 0 } : { command: "stop", id: 1 });
  render(p, 383);
  expect(voice.osc.timbre).toBeCloseTo(.35);
  render(p, 3600);
  expect(voice.osc.timbre).toBe(0);
  const body = new Float32Array(480);
  p.process([], [[body]]);
  expect(Math.max(...body)).toBeGreaterThan(.001);
  render(p, 5000);
  if (gesture === "lift") expect(voice.osc.timbre).toBe(0);
  else expect(p.voices.size).toBe(0);
});

it("auditions independent pluck brightness, attack time and volume tail overrides", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 0,
    releaseAmount: .3, releaseSpeed: 12, releaseDuration: 100 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: 1 });
  render(p);
  send(p, { command: "expression", id: 1, pressure: 0 });
  render(p, 1);
  const voice = p.voices.get(1);
  expect(voice.transitionLength).toBe(48);
  expect(voice.expressionRemaining).toBe(4799);
  render(p, 574);
  expect(voice.osc.timbre).toBeCloseTo(.3);
});

it.each([5, 100, 300])("renders the pluck volume decay over the selected %i ms", duration => {
  for (const gesture of ["lift", "note-off", "lift then note-off"]) {
    const p = new Processor();
    send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
      pressureToVolume: 1, releaseAmount: .1, partials: 1, releaseDuration: duration } });
    send(p, { command: "start", id: 1, frequency: 1000, pressure: 1 });
    render(p, 960);
    const frames = duration * 48;
    const audio = new Float32Array(frames);
    send(p, gesture === "note-off" ? { command: "stop", id: 1 } : { command: "expression", id: 1, pressure: 0 });
    const split = Math.floor(frames / 4);
    p.process([], [[audio.subarray(0, split)]]);
    if (gesture === "lift then note-off") send(p, { command: "stop", id: 1 });
    p.process([], [[audio.subarray(split)]]);
    // A pure 1 kHz voice at 48 kHz peaks every 24 samples after the first quarter-cycle.
    const gainAt = frame => {
      const remaining = 1 - (frame + 1) / frames;
      return Math.abs(audio[frame]) / (remaining ** 2 * (3 - 2 * remaining));
    };
    const reference = gainAt(12);
    expect(reference).toBeGreaterThan(.001);
    for (const fraction of [.5, .9]) {
      const peak = 12 + 24 * Math.floor((frames * fraction - 12) / 24);
      expect(gainAt(peak)).toBeCloseTo(reference, 5);
    }
    expect(audio[frames - 1]).toBe(0);
  }
});

it.each([127, 16256])("eases the timbre floor through the first pressure steps at resolution %i", resolution => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToTimbre: .5, pressureToVolume: .5, timbre: 1 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  const voice = p.voices.get(1);
  let previous = 0;
  for (const pressure of [1 / resolution, 2 / resolution, .04, .06, .25, 1]) {
    send(p, { command: "expression", id: 1, pressure });
    render(p);
    expect(voice.osc.timbre).toBeGreaterThan(previous);
    if (pressure === 1 / resolution) expect(voice.osc.timbre).toBeLessThan(.03);
    expect(voice.osc.timbre).toBeCloseTo(pressure + .5 * pressure * (1 - pressure));
    expect(voice.expressionGain).toBeCloseTo(.5 + .5 * pressure);
    previous = voice.osc.timbre;
  }
});

it.each([.01, .25, .5, .99, 1])("bounds every brightness step during a smooth pressure sweep at depth %s", depth => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    timbre: 1, pressureToTimbre: depth } });
  let previous = 0;
  for (let z = 1; z <= 127; ++z) {
    const next = p.pressureTimbreTarget({ pressure: z / 127 });
    expect(next).toBeGreaterThan(previous);
    expect(next - previous).toBeLessThanOrEqual(2 / 127);
    previous = next;
  }
  expect(previous).toBe(1);
});

it.each([220, 440, 880])("follows medium-to-full pressure targets arriving every 3 ms at %i Hz", frequency => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 1, timbre: .75 } });
  send(p, { command: "start", id: 1, frequency, pressure: .6 });
  render(p);
  const voice = p.voices.get(1);
  let previous = voice.osc.timbre;
  for (let value = 77; value <= 127; value++) {
    send(p, { command: "expression", id: 1, pressure: value / 127 });
    render(p, 144);
    expect(voice.pressureRampTarget).toBe(value / 127);
    expect(voice.osc.timbre).toBeGreaterThan(previous);
    previous = voice.osc.timbre;
  }
  render(p, 480);
  expect(voice.osc.timbre).toBe(.75);
});

it.each([.5, 2, 8])("retargets each 3 ms pressure drop during a %s ms release attack", speed => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 0, releaseAmount: .5, releaseSpeed: speed, releaseDuration: 5 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .9 });
  render(p);
  const voice = p.voices.get(1);
  for (const pressure of [.8, .45, .2, 25 / 127]) {
    send(p, { command: "expression", id: 1, pressure });
    render(p, 144);
    expect(voice.osc.timbre).toBe(0);
    expect(voice.expressionTarget).toBeCloseTo(pressure);
  }
  for (const pressure of [24, 23, 21, 19, 17, 15].map(value => value / 127)) {
    const start = p.frame;
    const before = p.pluckLevelAt(voice, start);
    send(p, { command: "expression", id: 1, pressure });
    render(p, 144);
    expect(voice.pluckFrom).toBeCloseTo(before);
    expect(voice.pluckPeak).toBeCloseTo((1 - pressure / (25 / 127)) ** 2);
    expect(voice.expressionTarget).toBeCloseTo(pressure);
    expect(voice.expressionRemaining).toBe(96);
    const segmentEnd = p.frame + voice.transitionRemaining;
    expect(voice.osc.timbre).toBeCloseTo(.5 * p.pluckLevelAt(voice, segmentEnd), 8);
  }
});

it.each([1, 2])("smooths upper-register pressure steps 114–126 at timbre depth %s", depth => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    timbre: .4, pressureToTimbre: depth, timbreLag: 40 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: 114 / 127 });
  render(p, 2400);
  const voice = p.voices.get(1);
  let previousTarget = p.timbreFor(voice);
  for (let z = 115; z <= 126; z++) {
    send(p, { command: "expression", id: 1, pressure: z / 127 });
    render(p, 144);
    const target = p.timbreFor(voice);
    expect(target).toBeGreaterThan(previousTarget);
    expect(target - previousTarget).toBeLessThan(.4 * 3 / 127);
    expect(voice.osc.timbre).toBeLessThan(target);
    expect(voice.pressureRampTarget).toBe(p.pressureTimbreTarget(voice));
    previousTarget = target;
  }
  render(p, 2400);
  expect(voice.osc.timbre).toBeCloseTo(previousTarget);
});

it("accelerates release brightness to a 2 ms peak and falls along an S-curve", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 0, releaseAmount: 1, releaseSpeed: 2, releaseDuration: 100 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: 1 });
  render(p);
  send(p, { command: "expression", id: 1, pressure: 0 });
  render(p, 1);
  const voice = p.voices.get(1);
  for (const [index, target] of [.0625, .25, .5625, 1].entries()) {
    if (index) render(p, 24);
    expect(voice.osc.timbre).toBeCloseTo(target);
  }
  expect(voice.pluckPeakFrame - voice.pluckStart).toBe(96);
  for (const [fraction, expected] of [[.25, .84375], [.5, .5], [.75, .15625], [1, 0]]) {
    expect(p.pluckLevelAt(voice, voice.pluckPeakFrame + fraction * p.pluckFrames)).toBeCloseTo(expected);
  }
});

it("does not rearticulate the release accent while hovering in the lift band", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { releaseAmount: 1 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .3 });
  render(p);
  const voice = p.voices.get(1);
  function pressure(value) {
    send(p, { command: "expression", id: 1, pressure: value });
    render(p, 144);
  }
  pressure(24 / 127);
  const first = voice.pluckStart;
  for (const z of [25, 24, 31, 26, 24].map(value => value / 127)) pressure(z);
  expect(voice.pluckStart).toBe(first);
  pressure(32 / 127);
  pressure(24 / 127);
  expect(voice.pluckStart).toBeGreaterThan(first);
});

it("holds each release brightness through slow pressure steps until finger-off", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    pressureToVolume: 1, pressureToTimbre: 0, releaseAmount: 1, releaseSpeed: 3 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .6 });
  render(p);
  const voice = p.voices.get(1);
  let previous = 0;
  for (const z of [24, 16, 8, 2]) {
    send(p, { command: "expression", id: 1, pressure: z / 127 });
    render(p, 480);
    const level = voice.osc.timbre;
    expect(level).toBeGreaterThan(previous);
    render(p, 4800);
    expect(voice.osc.timbre).toBe(level);
    expect(voice.transitionRemaining).toBe(0);
    previous = level;
  }
  send(p, { command: "expression", id: 1, pressure: 0 });
  render(p, 3000);
  expect(voice.osc.timbre).toBe(0);
});

it("lets release brightness rise on its own clock during a long timbre slew", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { bypassEnvelopesAndVelocity: true,
    timbre: .8, pressureToVolume: 1, pressureToTimbre: 1, timbreLag: 500,
    releaseAmount: .8, releaseSpeed: 8, releaseDuration: 180 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .9 });
  render(p, 12000);
  const voice = p.voices.get(1);
  send(p, { command: "expression", id: 1, pressure: 12 / 127 });
  render(p, 144);
  const base = voice.mappedPressureTimbre;
  expect(base).toBeGreaterThan(.3);
  const initialAccent = voice.osc.timbre;
  render(p, 960);
  expect(voice.mappedPressureTimbre).toBe(base);
  expect(voice.osc.timbre).toBeGreaterThan(initialAccent);
  send(p, { command: "expression", id: 1, pressure: 0 });
  render(p, 480);
  expect(voice.mappedPressureTimbre).toBe(base);
  expect(voice.osc.timbre).toBeGreaterThan(.7);
  render(p, 30000);
  expect(voice.mappedPressureTimbre).toBe(0);
  expect(voice.osc.timbre).toBe(0);
});

it("plays velocity-only notes and recognizes the first explicit zero pressure on a held note", () => {
  const p = new Processor();
  send(p, { command: "controls", controls: { timbre: .3, pressureToVolume: 1.86,
    pressureToTimbre: .33, timbreLag: 350 } });
  send(p, { command: "start", id: 1, frequency: 440 });
  render(p);
  const voice = p.voices.get(1);
  expect(voice.expressionGain).toBe(1);
  expect(voice.osc.timbre).toBeCloseTo(.3);
  send(p, { command: "expression", id: 1, pressure: 0 });
  render(p, 20000);
  expect(voice.expressionGain).toBe(0);
  expect(voice.osc.timbre).toBe(0);
});

it.each([false, true])("hands note-off to the volume ADSR from the live level, preceding lift %s", lift => {
  const p = new Processor();
  send(p, { command: "controls", controls: { pressureToVolume: 1, releaseAmount: .3,
    releaseDuration: 125, release: 120, releaseVelocityToRelease: 1 } });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .8 });
  render(p);
  if (lift) {
    send(p, { command: "expression", id: 1, pressure: 0 });
    render(p, 120);
  }
  const voice = p.voices.get(1);
  const level = voice.gain * voice.expressionGain;
  expect(level).toBeGreaterThan(0);
  p.apply({ command: "stop", id: 1, velocity: 127 });
  expect(voice.gain * voice.expressionGain).toBe(level);
  expect(voice.expressionRemaining).toBe(0);
  expect(voice.remaining).toBe(1440);
  render(p, 1439);
  expect(p.voices.has(1)).toBe(true);
  render(p, 1);
  expect(p.voices.has(1)).toBe(false);
});

it("keeps the settled volume and timbre of a held note across bypass changes", () => {
  const p = new Processor();
  const controls = { volumeEnvelope: false, timbreEnvelope: false, pressureToVolume: 1.86,
    pressureToTimbre: .33, timbre: .3, expressionY: .65 };
  send(p, { command: "controls", controls });
  send(p, { command: "start", id: 1, frequency: 440, pressure: .8, timbre: .2 });
  render(p);
  const voice = p.voices.get(1);
  const level = voice.gain * voice.expressionGain, timbre = voice.osc.timbre;
  for (const bypassEnvelopesAndVelocity of [true, false]) {
    send(p, { command: "controls", controls: { ...controls, bypassEnvelopesAndVelocity } });
    render(p);
    expect(voice.gain * voice.expressionGain).toBeCloseTo(level, 12);
    expect(voice.osc.timbre).toBeCloseTo(timbre, 12);
  }
});
