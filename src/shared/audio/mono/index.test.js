import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { chooseMonoCarrier, createMonoSynth } from "./index.js";
import { withOutputTransaction } from "../../midi/output-transaction.js";
import { create_composite_synth } from "../composite/index.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
function setup(options = {}) {
  const output = { send: vi.fn() };
  const synth = createMonoSynth({ output, schedulerOptions: { worker: false }, ...options });
  output.send.mockClear();
  const note = (pitch) => synth.makeHex(null, (pitch - 69) * 100, 0, 0, 0, 0, 0, pitch, 90);
  const ons = () => output.send.mock.calls.filter(([b]) => b[0] === 0x90);
  const offs = () => output.send.mock.calls.filter(([b]) => b[0] === 0x80);
  return { output, synth, note, ons, offs };
}
describe("monophonic MIDI output", () => {
  it("sends no pitch bend or automatic RPN at range zero and rounds microtonal pitches", () => {
    const output = { send: vi.fn() };
    const synth = createMonoSynth({ output, bendRange: 0, portamento: true,
      schedulerOptions: { worker: false } });
    const note = pitch => synth.makeHex(null, (pitch - 69) * 100,
      0, 0, 0, 0, 0, pitch, 90);
    expect(output.send).not.toHaveBeenCalled();
    const first = note(60.2), second = note(62.7);
    first.noteOn();
    second.noteOn();
    second.retune((64.2 - 69) * 100);
    second.aftertouch(80);
    second.cc74(90);
    second.noteOff();
    first.noteOff();
    synth.shutdown();
    expect(output.send.mock.calls.filter(([bytes]) => (bytes[0] & 0xf0) === 0xe0)).toEqual([]);
    expect(output.send.mock.calls.filter(([bytes]) => bytes[0] === 0x90).map(([bytes]) => bytes[1]))
      .toEqual([60, 63, 64, 60]);
  });
  it("selects the highest simultaneous pitch, then newer attacks, with grouped release fallback", () => {
    const { synth, note, ons } = setup();
    const high = note(76), low = note(60), middle = note(67), later = note(55);
    withOutputTransaction(() => {
      high.noteOn(); low.noteOn(); middle.noteOn();
    });
    expect(ons().at(-1)[0][1]).toBe(76);
    expect(ons()).toHaveLength(1);
    later.noteOn();
    expect(ons().at(-1)[0][1]).toBe(55);
    later.noteOff();
    expect(ons().at(-1)[0][1]).toBe(76);
    high.noteOff();
    expect(ons().at(-1)[0][1]).toBe(67);
    synth.shutdown();
  });

  it("preserves attack recency when mono joins existing composite voices", () => {
    const { synth, ons } = setup();
    const composite = create_composite_synth([]);
    const note = pitch => composite.makeHex(null, (pitch - 69) * 100,
      0, 0, 0, 0, 0, pitch, 90);
    const high = note(76), low = note(60), later = note(55);
    withOutputTransaction(() => { high.noteOn(); low.noteOn(); });
    later.noteOn();
    withOutputTransaction(() => {
      later.reconcileSynths([synth]);
      low.reconcileSynths([synth]);
      high.reconcileSynths([synth]);
    });
    expect(ons()).toHaveLength(1);
    expect(ons()[0][0][1]).toBe(55);
    later.noteOff();
    expect(ons().at(-1)[0][1]).toBe(76);
    synth.shutdown();
  });

  it("cancels a deferred chord commit when released inside its transaction", () => {
    const { synth, output, note } = setup();
    withOutputTransaction(() => {
      note(60).noteOn(100);
      synth.releaseAll();
    });
    expect(output.send).not.toHaveBeenCalled();
    synth.shutdown();
  });
  it.each(["releaseAll", "shutdown"])(
    "%s releases only its carrier after queued ramps",
    (method) => {
      const { synth, output, note } = setup({ portamento: true });
      output.clear = vi.fn();
      const a = note(60),
        b = note(61);
      a.noteOn();
      b.noteOn();
      b.cc74(100);
      vi.advanceTimersByTime(8);
      const lastQueuedAt = Math.max(...output.send.mock.calls.map(([, at]) => at));
      output.send.mockClear();
      synth[method]();
      expect(output.send.mock.calls).toEqual([[[0x80, 60, 0], expect.any(Number)]]);
      expect(output.send.mock.calls[0][1]).toBeGreaterThanOrEqual(lastQueuedAt);
      expect(output.clear).not.toHaveBeenCalled();
      expect(a.release && b.release).toBe(true);
      expect(synth.hasVoices()).toBe(false);
      vi.advanceTimersByTime(200);
      a.aftertouch(100);
      b.noteOff();
      expect(output.send).toHaveBeenCalledTimes(1);
      // A new owner on the same port/channel is not silenced by old cleanup.
      const next = createMonoSynth({ output, schedulerOptions: { worker: false } });
      next.makeHex(null, -900).noteOn();
      output.send.mockClear();
      synth.shutdown();
      vi.advanceTimersByTime(100);
      expect(output.send).not.toHaveBeenCalled();
      next.shutdown();
    },
  );

  it("reserves channel-wide reset for explicit panic", () => {
    const { synth, output, note } = setup();
    note(60).noteOn();
    output.send.mockClear();
    synth.allSoundOff();
    expect(output.send.mock.calls.map(([bytes]) => bytes)).toEqual([
      [0x80, 60, 0],
      [0xb0, 64, 0],
      [0xb0, 120, 0],
      [0xd0, 0],
    ]);
    synth.shutdown();
  });
  it("sends only changing dimensions, but initializes each new attack", () => {
    const { synth, output, note } = setup();
    const a = note(60);
    a.noteOn();
    output.send.mockClear();
    a.cc74(80);
    a.cc74(80);
    a.aftertouch(90);
    a.aftertouch(90);
    a.retune(a.cents);
    expect(output.send.mock.calls.map(([bytes]) => bytes)).toEqual([
      [0xb0, 74, 80],
      [0xd0, 90],
    ]);
    a.noteOff();
    output.send.mockClear();
    a.noteOn();
    expect(output.send.mock.calls.map(([bytes]) => bytes)).toEqual([
      [0xe0, 0, 64],
      [0xb0, 74, 80],
      [0xd0, 90],
      [0x90, 60, 90],
    ]);
    synth.shutdown();
  });

  it("does not repeat a stationary bend during an expression-only glide", () => {
    const { synth, output, note } = setup({ portamento: true, time: 80 });
    note(60).noteOn();
    const next = note(60);
    output.send.mockClear();
    next.noteOn();
    next.cc74(100);
    next.aftertouch(90);
    vi.advanceTimersByTime(100);
    expect(output.send.mock.calls.some(([bytes]) => bytes[0] === 0xe0)).toBe(false);
    expect(output.send.mock.calls).toContainEqual([[0xb0, 74, 100], expect.any(Number)]);
    expect(output.send.mock.calls).toContainEqual([[0xd0, 90], expect.any(Number)]);
    synth.shutdown();
  });
  it.each([0, 6, 32, 38, 84, 88, 96, 97, 98, 99, 100, 101, 120, 127])(
    "safely restores excluded ExpressionY CC %s as CC74",
    (expressionYCc) => {
      const { synth, output, note } = setup({ expressionYCc });
      note(60).noteOn();
      expect(output.send.mock.calls).toContainEqual([[0xb0, 74, 64], expect.any(Number)]);
      output.send.mockClear();
      synth.setExpressionYCc(expressionYCc);
      expect(output.send.mock.calls).toContainEqual([[0xb0, 74, 64], expect.any(Number)]);
      synth.shutdown();
    },
  );
  it.each([1, 71, 119])("maps ExpressionY to CC %s, including smoothed transitions", (expressionYCc) => {
    const { synth, output, note, ons } = setup({ expressionYCc, portamento: true, time: 80 });
    note(60).noteOn();
    const next = note(61);
    next.noteOn();
    next.cc74(100);
    vi.advanceTimersByTime(100);
    expect(output.send.mock.calls).toContainEqual([[0xb0, expressionYCc, 100], expect.any(Number)]);
    expect(output.send.mock.calls.some(([bytes]) => bytes[0] === 0xb0 && bytes[1] === 74)).toBe(
      false,
    );
    synth.setExpressionYCc(71);
    expect(output.send.mock.calls).toContainEqual([[0xb0, 71, 100], expect.any(Number)]);
    expect(ons()).toHaveLength(1);
    synth.shutdown();
  });
  it("chooses a balanced carrier covering all held notes and favours recent notes if impossible", () => {
    expect(chooseMonoCarrier([60, 64], 2)).toBe(62);
    expect(chooseMonoCarrier([60, 80, 82], 2)).toBe(81);
    expect(chooseMonoCarrier([60, 80], 2)).toBe(80);
  });
  it("uses last-note priority and returns to older held identities", () => {
    const { synth, note, ons, offs } = setup();
    const a = note(60),
      b = note(64),
      c = note(67);
    a.noteOn();
    b.noteOn();
    c.noteOn();
    b.noteOff();
    expect(ons()).toHaveLength(3);
    c.noteOff();
    expect(ons().at(-1)[0][1]).toBe(60);
    a.noteOff();
    expect(offs()).toHaveLength(4);
    expect(synth.hasVoices()).toBe(false);
    synth.shutdown();
  });
  it("retains the carrier for bendable overlap and smoothly returns", () => {
    const { synth, output, note, ons } = setup({ portamento: true, time: 80 });
    const a = note(60),
      b = note(61);
    a.noteOn();
    b.noteOn();
    b.cc74(100);
    b.aftertouch(90);
    vi.advanceTimersByTime(100);
    expect(ons()).toHaveLength(1);
    expect(output.send.mock.calls).toContainEqual([[0xb0, 74, 100], expect.any(Number)]);
    expect(output.send.mock.calls).toContainEqual([[0xd0, 90], expect.any(Number)]);
    b.noteOff();
    vi.advanceTimersByTime(100);
    expect(ons()).toHaveLength(1);
    expect(output.send.mock.calls.filter(([bytes]) => bytes[0] === 0xe0).at(-1)[0]).toEqual([
      0xe0, 0, 64,
    ]);
    synth.shutdown();
  });
  it("rearticulates out-of-range pitches using the whole held set", () => {
    const { synth, note, ons } = setup({ portamento: true });
    const a = note(60),
      b = note(64);
    a.noteOn();
    b.noteOn();
    expect(ons().map(([b]) => b[1])).toEqual([60, 62]);
    b.noteOff();
    vi.advanceTimersByTime(100);
    expect(ons()).toHaveLength(2);
    synth.shutdown();
  });
  it("groups chord transactions and preserves their scheduled onset", () => {
    const { synth, note, ons } = setup({ portamento: true });
    const a = note(60),
      b = note(64);
    withOutputTransaction(() => {
      a.noteOn(100);
      b.noteOn(100);
      b.cc74(70);
    });
    expect(ons()).toEqual([[[0x90, 62, 90], 100]]);
    synth.shutdown();
  });
  it("does not glide across a nonoverlapping transaction or emit after panic", () => {
    const { synth, output, note, ons } = setup({ portamento: true });
    const a = note(60),
      b = note(61);
    a.noteOn();
    withOutputTransaction(() => {
      a.noteOff();
      b.noteOn();
    });
    expect(ons()).toHaveLength(2);
    const c = note(62);
    c.noteOn();
    vi.advanceTimersByTime(16);
    synth.allSoundOff();
    const calls = output.send.mock.calls.length;
    vi.advanceTimersByTime(200);
    expect(output.send).toHaveBeenCalledTimes(calls);
    synth.shutdown();
  });
});

describe("monophonic MIDI output on MIDI disable", () => {
  it("resends a release that was scheduled for later when the port queue is cleared", () => {
    const { output, synth, note, offs } = setup();
    const hex = note(60);
    hex.noteOn();
    hex.noteOff(0, performance.now() + 1000);
    expect(offs().at(-1)[1]).toBeGreaterThan(performance.now());
    output.send.mockClear();
    synth.shutdown({ disconnected: true });
    expect(offs()).toEqual([[[0x80, 60, 0]]]);
  });
});

describe("monophonic MIDI output bend range changes", () => {
  it("centres a bend left by the previous output when the range becomes 0", () => {
    const output = { send: vi.fn() };
    const bent = createMonoSynth({ output, bendRange: 2, schedulerOptions: { worker: false } });
    const hex = bent.makeHex(null, 50, 0, 0, 0, 0, 0, 69, 90); // a quarter tone up
    hex.noteOn();
    vi.advanceTimersByTime(20);
    hex.noteOff();
    bent.shutdown();
    output.send.mockClear();
    const flat = createMonoSynth({ output, bendRange: 0, schedulerOptions: { worker: false } });
    expect(output.send.mock.calls).toEqual([[[0xe0, 0, 64]]]);
    output.send.mockClear();
    createMonoSynth({ output, bendRange: 0, schedulerOptions: { worker: false } }).shutdown();
    expect(output.send).not.toHaveBeenCalled(); // already centred
    flat.shutdown();
  });
});

describe("monophonic MIDI output cleanup with a failing port", () => {
  it("stops and forgets its voice even when the release cannot be sent", () => {
    const { synth, output, note } = setup();
    const hex = note(60);
    hex.noteOn();
    vi.advanceTimersByTime(20);
    output.send.mockImplementation(() => { throw new Error("port disconnected"); });
    expect(() => synth.shutdown()).toThrow();
    expect(synth.hasVoices()).toBe(false);
    output.send.mockImplementation(() => {});
    output.send.mockClear();
    note(62).noteOn(); // stopped: nothing more is sent
    vi.advanceTimersByTime(50);
    expect(output.send).not.toHaveBeenCalled();
  });
});
