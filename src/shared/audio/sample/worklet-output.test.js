// The worklet node's instrument bookkeeping: claims, acknowledgements, failure.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let nodes;
beforeEach(() => {
  vi.resetModules();
  nodes = [];
  vi.stubGlobal("AudioWorkletNode", class {
    constructor() {
      this.messages = [];
      this.connect = vi.fn();
      this.disconnect = vi.fn();
      const node = this;
      // The processor acknowledges only when a test says so.
      this.port = { onmessage: null, postMessage(data) { node.messages.push(data); } };
      nodes.push(this);
    }
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const context = () => ({ sampleRate: 48000, audioWorklet: { addModule: vi.fn(async () => {}) } });
const buffer = length => ({ length, numberOfChannels: 1, copyFromChannel: data => data.fill(1) });
const ack = (node, key) => node.port.onmessage({ data: { type: "buffers-ready", key } });
const open = async (ctx = context()) => {
  const { createSampleWorklet } = await import("./worklet-output.js");
  return createSampleWorklet(ctx, {});
};

it("settles an instrument being sent as never held when the processor fails", async () => {
  const output = await open();
  const { entry } = output.claim("a");
  const ready = output.send(entry, "a", [buffer(4)], [{}], 1024);
  nodes[0].onprocessorerror();
  expect(await ready).toBe(false);
  expect(output.failed).toBe(true);
  // The next claim sends it afresh.
  expect(output.claim("a").entry).toBeDefined();
});

it("takes the processor as failed when it never acknowledges an instrument", async () => {
  vi.useFakeTimers();
  const { SAMPLE_WORKLET_ACK_MS } = await import("./worklet-output.js");
  const output = await open();
  const { entry } = output.claim("a");
  const ready = output.send(entry, "a", [buffer(4)], [{}], 1024);
  vi.advanceTimersByTime(SAMPLE_WORKLET_ACK_MS);
  expect(await ready).toBe(false);
  expect(output.failed).toBe(true);
});

it("settles at once an instrument sent to a failed processor", async () => {
  const output = await open();
  nodes[0].onprocessorerror();
  const { entry } = output.claim("a");
  expect(await output.send(entry, "a", [buffer(4)], [{}], 1024)).toBe(false);
  expect(nodes[0].messages.filter(m => m.command === "buffers")).toHaveLength(0);
});

it("never drops an instrument that is still being prepared to make room for another", async () => {
  const ctx = context();
  const first = await open(ctx);
  const second = await open(ctx);
  const a = first.claim("a");
  const readyA = first.send(a.entry, "a", [buffer(256)], [{}], 1024);
  // B arrives before A is acknowledged; together they exceed the budget.
  const b = second.claim("b");
  const readyB = second.send(b.entry, "b", [buffer(256)], [{}], 1024);
  expect(nodes.flatMap(node => node.messages).filter(m => m.command === "drop")).toEqual([]);
  ack(nodes[0], "a");
  ack(nodes[1], "b");
  expect(await readyA).toBe(true);
  expect(await readyB).toBe(true);
  // Once its engine is gone, A may go.
  first.dispose();
  const c = second.claim("c");
  second.send(c.entry, "c", [buffer(256)], [{}], 1024);
  expect(nodes[1].messages.filter(m => m.command === "drop").map(m => m.key)).toEqual(["a"]);
});

it("keeps an instrument another engine is waiting for", async () => {
  const ctx = context();
  const sender = await open(ctx);
  const waiter = await open(ctx);
  const a = sender.claim("a");
  sender.send(a.entry, "a", [buffer(256)], [{}], 1024);
  ack(nodes[0], "a");
  expect(await waiter.claim("a").ready).toBe(true);
  // The sender is gone before the waiter plays: the waiter's claim still holds it.
  sender.dispose();
  const b = sender.claim("b");
  sender.send(b.entry, "b", [buffer(256)], [{}], 1024);
  expect(nodes[0].messages.filter(m => m.command === "drop")).toEqual([]);
});
