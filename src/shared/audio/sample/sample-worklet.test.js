// The worklet engine: what create_sample_synth sends to sample-processor.js.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let nodes;
let contexts;
class Context {
  constructor() {
    contexts.push(this);
    this.state = "running";
    this.currentTime = 1;
    this.sampleRate = 48000;
    this.destination = {};
    this.resume = vi.fn(async () => { this.state = "running"; });
    this.audioWorklet = { addModule: vi.fn(async () => {}) };
  }
  close() { this.state = "closed"; return Promise.resolve(); }
  createGain() {
    return { gain: { value: 0, setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn(),
      setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
  }
  createConstantSource() {
    return { offset: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() };
  }
  async decodeAudioData(buffer) {
    const length = buffer.byteLength;
    return { length, numberOfChannels: 2, copyFromChannel: (data, channel) => data.fill(channel + 1) };
  }
}

beforeEach(() => {
  vi.resetModules();
  nodes = [];
  contexts = [];
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("fetch", vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(16) })));
  vi.stubGlobal("window", { AudioContext: Context, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("navigator", { userAgent: "test", platform: "test", maxTouchPoints: 0 });
  vi.stubGlobal("AudioWorkletNode", class {
    constructor(context, name, options) {
      this.context = context;
      this.name = name;
      this.options = options;
      this.messages = [];
      this.connect = vi.fn();
      this.disconnect = vi.fn();
      const node = this;
      this.port = {
        onmessage: null,
        postMessage(data) {
          node.messages.push(data);
          // The processor acknowledges an instrument once it holds it.
          if (data.command === "buffers") queueMicrotask(() => node.port.onmessage?.({ data: { type: "buffers-ready", key: data.key } }));
        },
      };
      nodes.push(this);
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

const load = async (instrument = "WMRIByzantineST") => {
  const { create_sample_synth } = await import("./index.js");
  const synth = await create_sample_synth(instrument, 440, 0, [0, 100, 200]);
  await synth.prepare();
  return synth;
};
const sent = (node, command) => node.messages.filter(m => m.command === command);
const hexAt = (synth, cents = 0, velocity = 96) => synth.makeHex(null, cents, 0, 0, 12, null, null, 60, velocity, 0, 1);

it("sends an instrument to the processor once per context, without a copy here", async () => {
  const synth = await load();
  expect(synth.isPrepared()).toBe(true);
  expect(nodes).toHaveLength(1);
  expect(nodes[0].name).toBe("hexatone-sample");
  const [buffers] = sent(nodes[0], "buffers");
  expect(buffers.key).toBe("WMRIByzantineST");
  expect(buffers.zones).toHaveLength(4);
  expect(buffers.zones[0]).toMatchObject({ loop: true, loopStart: 0, loopEnd: 0 });
  expect(Array.from(buffers.zones[0].channels[1].slice(0, 2))).toEqual([2, 2]);
  const again = await load();
  expect(again.isPrepared()).toBe(true);
  expect(sent(nodes[1], "buffers")).toHaveLength(0);
});

it("starts a voice at the frame the node graph would, with its pitch, level and filter", async () => {
  const synth = await load();
  const hex = hexAt(synth, 700);
  hex.noteOn();
  const [start] = sent(nodes[0], "start");
  expect(start).toMatchObject({ key: "WMRIByzantineST", zone: 3, riseMs: 0, attackMs: 60, epoch: 0 });
  expect(start.frame).toBe(Math.round(hex.attackTime * 48000));
  const freq = 440 * 2 ** (700 / 1200);
  expect(start.rate).toBeCloseTo(freq / 880, 9);
  expect(start.gain).toBeCloseTo(0.5 * (0.3 + 0.7 * 96 / 127), 9);
  expect(start.cutoff).toBeGreaterThan(20);
});

it("posts retune, aftertouch and CC74 changes to its voice", async () => {
  const synth = await load();
  const hex = hexAt(synth);
  hex.noteOn();
  const id = sent(nodes[0], "start")[0].id;
  hex.retune(100);
  hex.retune(1300);
  hex.aftertouch(127);
  hex.cc74(64);
  const rates = sent(nodes[0], "rate");
  expect(rates.map(m => [m.id, m.timeConstant])).toEqual([[id, .005], [id, 0]]);
  expect(sent(nodes[0], "expression")[0]).toMatchObject({ id, timeConstant: .04 });
  expect(sent(nodes[0], "expression")[0].gain).toBeCloseTo(0.5 * (0.3 + 0.7 * 96 / 127) * 4, 9);
  expect(sent(nodes[0], "cutoff").at(-1)).toMatchObject({ id, timeConstant: .04 });
});

it("releases with the instrument's release, and cancels a note released before its onset", async () => {
  const synth = await load();
  const hex = hexAt(synth);
  hex.noteOn();
  contexts[0].currentTime = 2;
  hex.noteOff(0);
  expect(sent(nodes[0], "stop")[0]).toMatchObject({ releaseMs: 10, frame: 96000 });
  const early = hexAt(synth);
  early.noteOn(performance.now() + 500);
  early.noteOff(0);
  expect(sent(nodes[0], "cancel")).toEqual([expect.objectContaining({ id: sent(nodes[0], "start")[1].id })]);
});

it("forgets a voice when the processor reports its end", async () => {
  const synth = await load();
  const hex = hexAt(synth);
  hex.noteOn();
  contexts[0].currentTime = 2;
  hex.noteOff(0);
  expect(synth.hasVoices()).toBe(true);
  nodes[0].port.onmessage({ data: { type: "ended", ids: [sent(nodes[0], "start")[0].id] } });
  expect(synth.hasVoices()).toBe(false);
  expect(hex.needsRetainedVoiceRecovery()).toBe(true);
});

it("rebuilds its node in the same context without sending the instrument again", async () => {
  const synth = await load();
  await synth.forceAudioRebuild({ sharedContext: contexts[0] });
  expect(nodes).toHaveLength(2);
  expect(nodes[0].disconnect).toHaveBeenCalled();
  expect(sent(nodes[1], "buffers")).toHaveLength(0);
  expect(synth.isPrepared()).toBe(true);
});

it("drops the oldest instrument over its budget, but never one a live engine plays", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(6 * 1024 * 1024) })));
    // Each instrument: 4 zones × 2 channels × 6 Mi samples × 4 bytes = 192 MiB.
    const reed = await load("WMRIByzantineST");
    const hammond = await load("hammond");
    const drops = () => nodes.flatMap(node => sent(node, "drop")).map(m => m.key);
    expect(drops()).toEqual([]);
    // Once an engine has freed its node, its instrument may go.
    reed.disposeWhenSilent();
    await vi.advanceTimersByTimeAsync(100);
    await load("rhodes");
    expect(drops()).toEqual(["WMRIByzantineST"]);
    expect(hammond.isPrepared()).toBe(true);
  } finally { vi.useRealTimers(); }
});

it("applies a change made before a scheduled onset from the onset", async () => {
  const synth = await load();
  const hex = hexAt(synth);
  hex.noteOn(performance.now() + 500);
  const [start] = sent(nodes[0], "start");
  expect(start.frame).toBeGreaterThan(48000);
  hex.retune(100);
  hex.aftertouch(64);
  hex.cc74(64);
  for (const command of ["rate", "expression", "cutoff"]) expect(sent(nodes[0], command)[0].frame).toBe(start.frame);
});

it("cancels a queued start on PANIC, then fades", async () => {
  const synth = await load();
  const hex = hexAt(synth);
  hex.noteOn(performance.now() + 500);
  synth.allSoundOff();
  const id = sent(nodes[0], "start")[0].id;
  const after = nodes[0].messages.slice(nodes[0].messages.findIndex(m => m.command === "start") + 1);
  expect(after.map(m => [m.command, m.id])).toEqual([["cancel", id], ["fade", id]]);
  expect(synth.hasVoices()).toBe(false);
});

it("ends the voices of a failed node when it is rebuilt", async () => {
  const synth = await load();
  const hex = hexAt(synth);
  hex.noteOn();
  expect(synth.hasVoices()).toBe(true);
  nodes[0].onprocessorerror();
  expect(synth.isPrepared()).toBe(false);
  await synth.ensureAwake();
  expect(nodes).toHaveLength(2);
  expect(synth.hasVoices()).toBe(false);
  expect(hex.needsRetainedVoiceRecovery()).toBe(true);
});

it("ends its voices and frees a node whose processor fails while it plays", async () => {
  vi.useFakeTimers();
  try {
    const synth = await load();
    hexAt(synth).noteOn();
    nodes[0].onprocessorerror();
    // At once: the failed node reports no more ends.
    expect(synth.hasVoices()).toBe(false);
    expect(nodes[0].disconnect).toHaveBeenCalled();
    synth.shutdown();
    await vi.advanceTimersByTimeAsync(30000);
    expect(synth.hasVoices()).toBe(false);
    expect(nodes).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

it("waits for an instrument another engine is still sending, without sending it again", async () => {
  const { create_sample_synth } = await import("./index.js");
  const first = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
  const second = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
  await Promise.all([first.prepare(), second.prepare()]);
  expect(nodes.flatMap(node => sent(node, "buffers"))).toHaveLength(1);
  expect(first.isPrepared() && second.isPrepared()).toBe(true);
});

it("frees its node once a shut-down engine is silent, and builds a new one when used again", async () => {
  vi.useFakeTimers();
  try {
    const synth = await load();
    const hex = hexAt(synth);
    hex.noteOn();
    synth.shutdown();
    await vi.advanceTimersByTimeAsync(300);
    expect(nodes[0].disconnect).not.toHaveBeenCalled();
    nodes[0].port.onmessage({ data: { type: "ended", ids: [sent(nodes[0], "start")[0].id] } });
    await vi.advanceTimersByTimeAsync(300);
    expect(nodes[0].disconnect).toHaveBeenCalled();
    expect(synth.isPrepared()).toBe(false);
    await synth.ensureAwake();
    expect(nodes).toHaveLength(2);
    expect(sent(nodes[1], "buffers")).toHaveLength(0);
    expect(synth.isPrepared()).toBe(true);
  } finally { vi.useRealTimers(); }
});

it("keeps its node when a voice is made before the disposal", async () => {
  vi.useFakeTimers();
  try {
    const synth = await load();
    synth.disposeWhenSilent();
    hexAt(synth).noteOn();
    await vi.advanceTimersByTimeAsync(1000);
    expect(nodes[0].disconnect).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
