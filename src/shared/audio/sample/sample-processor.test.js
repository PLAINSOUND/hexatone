import { afterEach, beforeEach, expect, it, vi } from "vitest";

let Processor;
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("sampleRate", 48000);
  vi.stubGlobal("currentFrame", 0);
  vi.stubGlobal("AudioWorkletProcessor", class { constructor() { this.port = { onmessage: null, postMessage: vi.fn() }; } });
  vi.stubGlobal("registerProcessor", (_name, type) => { Processor = type; });
  await import("./sample-processor.js");
});
afterEach(() => vi.unstubAllGlobals());

const send = (p, data) => p.port.onmessage({ data });
const render = (p, frames = 128) => {
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  expect(p.process([], [channels])).toBe(true);
  return channels;
};
const sine = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(2 * Math.PI * 261.63 * i / 48000));
const withInstrument = () => {
  const p = new Processor();
  send(p, { command: "buffers", key: "test", zones: [{ channels: [sine, sine], loop: true }] });
  return p;
};
const posted = (p, type) => p.port.postMessage.mock.calls.map(([m]) => m).filter(m => m.type === type);

it("acknowledges an instrument and shares it with nodes in the same scope", () => {
  const p = withInstrument();
  expect(posted(p, "buffers-ready")).toEqual([{ type: "buffers-ready", key: "test" }]);
  const other = new Processor();
  send(other, { command: "start", id: 1, key: "test", zone: 0, rate: 1, gain: 1, frame: 0 });
  expect(render(other)[0].some(x => x !== 0)).toBe(true);
});

it("starts on its frame, releases, and reports the end", () => {
  const p = withInstrument();
  send(p, { command: "start", id: 1, key: "test", zone: 0, rate: 1, gain: .5, frame: 64 });
  const [left, right] = render(p);
  expect(left.slice(0, 64).every(x => x === 0)).toBe(true);
  expect(left[65]).toBeCloseTo(.5 * sine[1], 6);
  expect(right).toEqual(left);
  send(p, { command: "stop", id: 1, releaseMs: 1, frame: 128 });
  render(p);
  expect(posted(p, "ended")).toEqual([{ type: "ended", ids: [1] }]);
  expect(p.voices.size).toBe(0);
});

it("starts a late note in phase with an on-time one, after a short fade", () => {
  const onTime = withInstrument();
  send(onTime, { command: "start", id: 1, key: "test", zone: 0, rate: 1.1, gain: 1, frame: 0 });
  const reference = [...render(onTime, 1024)[0]];
  const late = withInstrument();
  render(late, 256);
  send(late, { command: "start", id: 1, key: "test", zone: 0, rate: 1.1, gain: 1, frame: 156 });
  const [output] = render(late, 512);
  expect(output[0]).toBe(0);
  for (let i = 48; i < 512; i++) expect(output[i]).toBeCloseTo(reference[100 + i], 6);
  expect(late.compensatedStarts).toBe(1);
});

it("never sounds a note cancelled before its onset", () => {
  const p = withInstrument();
  send(p, { command: "start", id: 1, key: "test", zone: 0, rate: 1, gain: 1, frame: 200 });
  send(p, { command: "cancel", id: 1 });
  expect(render(p, 512)[0].every(x => x === 0)).toBe(true);
  expect(posted(p, "ended")).toEqual([{ type: "ended", ids: [1] }]);
});

it("ends a start for an instrument it does not hold", () => {
  const p = new Processor();
  send(p, { command: "start", id: 7, key: "missing", zone: 0, rate: 1, gain: 1, frame: 0 });
  render(p);
  expect(posted(p, "ended")).toEqual([{ type: "ended", ids: [7] }]);
});

it("ignores events from an earlier epoch after a clear", () => {
  const p = withInstrument();
  send(p, { command: "start", id: 1, key: "test", zone: 0, rate: 1, gain: 1, frame: 0, epoch: 0 });
  render(p);
  send(p, { command: "clear", epoch: 1, ack: 3 });
  expect(posted(p, "cleared")).toEqual([{ type: "cleared", ack: 3 }]);
  send(p, { command: "start", id: 2, key: "test", zone: 0, rate: 1, gain: 1, frame: 128, epoch: 0 });
  expect(render(p)[0].every(x => x === 0)).toBe(true);
});

it("steals a released voice first beyond 128 voices, with a short fade", () => {
  const p = withInstrument();
  for (let id = 1; id <= 128; id++) send(p, { command: "start", id, key: "test", zone: 0, rate: 1, gain: .001, frame: 0 });
  send(p, { command: "stop", id: 5, releaseMs: 4000, frame: 0 });
  render(p);
  send(p, { command: "start", id: 129, key: "test", zone: 0, rate: 1, gain: .001, frame: 128 });
  render(p);
  expect(p.voices.has(5)).toBe(false);
  expect(p.voices.size).toBe(128);
  expect(p.tails.length).toBe(1);
  expect(posted(p, "ended")).toEqual([{ type: "ended", ids: [5], stolen: true }]);
  render(p, 480);
  expect(p.tails.length).toBe(0);
});

it("fades every voice quickly on silence", () => {
  const p = withInstrument();
  send(p, { command: "start", id: 1, key: "test", zone: 0, rate: 1, gain: 1, frame: 0 });
  render(p);
  send(p, { command: "silence" });
  const [left] = render(p, 256);
  expect(Math.abs(left[120])).toBeLessThan(.6);
  expect(p.voices.size).toBe(0);
});

it("renders silence cheaply while idle and still starts a note due inside a block", () => {
  const p = withInstrument();
  const [idle] = render(p);
  expect(idle.every(x => x === 0)).toBe(true);
  expect(p.frame).toBe(128);
  send(p, { command: "start", id: 1, key: "test", zone: 0, rate: 1, gain: 1, frame: 200 });
  const [left] = render(p);
  expect(left.slice(0, 72).every(x => x === 0)).toBe(true);
  expect(left[73]).toBeCloseTo(sine[1], 6);
});

it("a release on a full queue cancels its attack still waiting there", () => {
  const p = withInstrument();
  send(p, { command: "start", id: 1, key: "test", zone: 0, rate: 1, gain: 1, frame: 48000 });
  for (let i = 0; i < 4095; i++) send(p, { command: "rate", id: 2, rate: 1, frame: 1000 + i });
  expect(p.queue).toHaveLength(4096);
  send(p, { command: "stop", id: 1, releaseMs: 1, frame: 48001 });
  expect(p.queue.some(event => event.id === 1)).toBe(false);
  expect(posted(p, "ended")).toEqual([{ type: "ended", ids: [1] }]);
});

it("a full queue rejects an attack and reports it ended", () => {
  const p = withInstrument();
  for (let i = 0; i < 4096; i++) send(p, { command: "rate", id: 2, rate: 1, frame: 1000 + i });
  send(p, { command: "start", id: 3, key: "test", zone: 0, rate: 1, gain: 1, frame: 2000 });
  expect(p.queue.some(event => event.id === 3)).toBe(false);
  expect(posted(p, "ended")).toEqual([{ type: "ended", ids: [3] }]);
});
