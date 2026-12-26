import { describe, expect, it } from "vitest";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import { framesAtDepth, snapFrames, stepInFrame, stepMonzo } from "./incoming-snap-frames.js";
import { followIncomingDriftChange, followIncomingRelease, recordIncomingSnapEntry, snapIncomingNote } from "./incoming-snap-drift.js";
import { resolveFrame } from "./incoming-snap-settings.js";
import tree47 from "../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json";
import set55 from "../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/55-19-limit-256.json";

// 12-tone 5-limit JI on 1/1.
const ji12 = normalizeWorkspaceForKeys(createScaleWorkspace({
  scale: ["16/15", "9/8", "6/5", "5/4", "4/3", "45/32", "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"],
  equivSteps: 12,
}));

describe("snap modulation frames", () => {
  it("lists each distinct transposition between degrees once, simplest first", () => {
    const frames = snapFrames(ji12, "harmonic");
    expect(frames.frames[0].ratioText).toBe("3/2");
    expect(frames.frames[1].ratioText).toBe("4/3");
    const radii = frames.frames.map(frame => frame.radius);
    expect(radii).toEqual([...radii].sort((a, b) => a - b));
    expect(new Set(frames.frames.map(frame => frame.key)).size).toBe(frames.frames.length);
    // At most n(n − 1) transpositions, none of them home.
    expect(frames.frames.length).toBeLessThanOrEqual(12 * 11);
    expect(frames.frames.some(frame => frame.ratioText === "1/1")).toBe(false);
  });

  it("maps Modulation Depth to a count of frames", () => {
    const frames = snapFrames(ji12, "harmonic");
    expect(framesAtDepth(frames, 0)).toBe(0);
    expect(framesAtDepth(frames, 100)).toBe(frames.frames.length);
    expect(framesAtDepth(frames, 1)).toBe(1);
  });

  it("adds one frame per step up to 24, then larger steps up to all", () => {
    const tree = snapFrames(normalizeWorkspaceForKeys(createScaleWorkspace(tree47)), "harmonic");
    const counts = Array.from({ length: 101 }, (_, position) => framesAtDepth(tree, position));
    expect(counts.slice(0, 25)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    expect(counts[100]).toBe(4086);
    for (let i = 1; i <= 100; i++) expect(counts[i]).toBeGreaterThan(counts[i - 1]);
    // A small scale stops at its own count.
    expect(framesAtDepth(frames, 100)).toBe(frames.frames.length);
  });

  it("orders by Prime Radius when asked", () => {
    const harmonic = snapFrames(ji12, "harmonic").frames.map(frame => frame.ratioText);
    const prime = snapFrames(ji12, "prime").frames.map(frame => frame.ratioText);
    expect(new Set(prime)).toEqual(new Set(harmonic));
    expect(prime[0]).toBe("3/2");
  });

  it("finds a pitch's key in a frame, or none", () => {
    const frames = snapFrames(ji12, "harmonic");
    const fifth = frames.byKey.get(frames.frames[0].key);
    // 27/16 is no degree, but it is 9/8 in the frame a 3/2 higher.
    const a = stepMonzo(frames, fifth, 2);
    expect(stepInFrame(frames, frames.home, a)).toBeNull();
    expect(stepMonzo(frames, fifth, stepInFrame(frames, fifth, a))).toEqual(a);
  });

  it("builds the Tree's 4086 frames and the 55-tone set's quickly", () => {
    const started = performance.now();
    const tree = snapFrames(normalizeWorkspaceForKeys(createScaleWorkspace(tree47)), "harmonic");
    const odd55 = snapFrames(normalizeWorkspaceForKeys(createScaleWorkspace(set55)), "prime");
    expect(tree.frames.length).toBe(4086);
    expect(odd55.frames.length).toBeGreaterThan(54);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("adds two-step frames, each measured from home, ranked with the rest", () => {
    const one = snapFrames(ji12, "harmonic", 1);
    const two = snapFrames(ji12, "harmonic", 2);
    expect(two.frames.length).toBeGreaterThan(one.frames.length);
    const oneKeys = new Set(one.frames.map(frame => frame.key));
    // Every one-step frame is still there; the new ones are two steps away.
    expect(two.frames.filter(frame => oneKeys.has(frame.key)).length).toBe(one.frames.length);
    expect(two.frames.filter(frame => !oneKeys.has(frame.key)).every(frame => frame.steps === 2)).toBe(true);
    const radii = two.frames.map(frame => frame.radius);
    expect(radii).toEqual([...radii].sort((x, y) => x - y));
  });

  it("needs exact ratios", () => {
    const edo = normalizeWorkspaceForKeys(createScaleWorkspace({ scale: ["100.", "200.", "1200."], equivSteps: 2 }));
    expect(snapFrames(edo, "harmonic")).toBeNull();
  });
});

describe("live Snap modulation", () => {
  const stepCents = step => Math.floor(step / 12) * 1200 + ji12.scale[((step % 12) + 12) % 12];
  const fakeKeys = (runtime) => {
    const keys = {
      tuning: ji12,
      inputRuntime: { incomingSnap: true, incomingSnapAdapt: "all", incomingSnapDrift: 12.8,
        incomingSnapRadius: "harmonic", incomingSnapProtect: "quarter", incomingSnapDeviation: 15.7, ...runtime },
      state: { activeMidi: new Map(), sustainedNotes: [] },
      _placeScaleSteps: steps => ({ steps, coords: { steps } }),
      hexCoordsToCents: coords => [stepCents(coords.steps), null, coords.steps, 0, 12,
        stepCents(coords.steps - 1), stepCents(coords.steps + 1)],
      hexOff: () => {},
    };
    return keys;
  };
  // 12edo D, F#, A: at home only 9/8, 45/32, 5/3; a frame can make 4:5:6.
  const play = (keys, pitches) => pitches.forEach((pitch, i) => {
    const steps = findNearestDegree(pitch, ji12.scale, 1200).steps;
    keys.state.activeMidi.set(62 + i, { _incomingSnap: true, release: false, _incomingSnapCents: pitch,
      _incomingSnapSteps: steps, _incomingSnapEntryCents: stepCents(steps), cents: stepCents(steps),
      _baseCents: stepCents(steps), coords: { steps }, retune(value) { this.cents = value; } });
  });
  const sounding = keys => [...keys.state.activeMidi.values()].map(hex => Number(hex.cents.toFixed(2)));
  const cents = ratio => Number((1200 * Math.log2(ratio)).toFixed(2));

  it("places the chord in a frame when Depth allows, and back home at 0", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 0 });
    play(keys, [200, 600, 900]);
    const homeRuntime = keys.inputRuntime;
    followIncomingDriftChange(keys, { ...homeRuntime, incomingSnapModDepth: 50 });
    const home = sounding(keys);
    expect(home).toEqual([cents(9 / 8), cents(45 / 32), cents(5 / 3)]);
    for (let pass = 0; pass < 2; pass++) {
      keys.inputRuntime = { ...homeRuntime, incomingSnapModDepth: 100, incomingSnapModCost: 1 };
      followIncomingDriftChange(keys, homeRuntime);
      expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32), cents(27 / 16)]);
      expect(keys._incomingSnapFrame.ratioText).toBe("3/2");
      keys.inputRuntime = homeRuntime;
      followIncomingDriftChange(keys, { ...homeRuntime, incomingSnapModDepth: 100 });
      expect(sounding(keys)).toEqual(home);
    }
  });

  it("stays home when Cost outweighs the chord's gain, unless home breaks a protected fifth", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 100, incomingSnapModCost: 4, incomingSnapProtect: "off" });
    play(keys, [200, 600, 900]);
    followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
    expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32), cents(5 / 3)]);
    expect(keys._incomingSnapFrame.index).toBe(0);
    // Home's D–A is 40/27, 21.5¢ from 3/2: Protect Simple Ratios outranks Cost.
    const previous = keys.inputRuntime;
    keys.inputRuntime = { ...previous, incomingSnapProtect: "quarter" };
    followIncomingDriftChange(keys, previous);
    expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32), cents(27 / 16)]);
  });

  it("Stability 100 keeps a lone note's entry key after a release", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 0, incomingSnapStability: 100 });
    // Played at 350¢ (nearest 6/5) but entered on 5/4 beside its chord.
    play(keys, [0, 350]);
    const hex = keys.state.activeMidi.get(63);
    hex._incomingSnapSteps = 4;
    hex.cents = hex._baseCents = stepCents(4);
    recordIncomingSnapEntry(keys, hex, snapFrames(ji12, "harmonic").home);
    keys.state.activeMidi.delete(62);
    followIncomingRelease(keys);
    expect(hex._incomingSnapSteps).toBe(4);
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapStability: 0 };
    followIncomingRelease(keys);
    expect(hex._incomingSnapSteps).toBe(3);
  });

  it("past the search budget, sounding notes keep their keys", () => {
    // 33 notes is over the chord search's note limit.
    const keys = fakeKeys({ incomingSnapModDepth: 0, incomingSnapDrift: 66 });
    play(keys, Array.from({ length: 33 }, (_, i) => i * 100));
    const hex = keys.state.activeMidi.get(62 + 4);
    hex._incomingSnapSteps += 1;
    hex.cents = hex._baseCents = stepCents(hex._incomingSnapSteps);
    const before = [...keys.state.activeMidi.values()].map(note => note._incomingSnapSteps);
    const previous = keys.inputRuntime;
    keys.inputRuntime = { ...previous, incomingSnapDeviation: 30 };
    followIncomingDriftChange(keys, previous);
    expect([...keys.state.activeMidi.values()].map(note => note._incomingSnapSteps)).toEqual(before);
  });

  it("a note's frame outside the current collection still places it", () => {
    const two = snapFrames(ji12, "harmonic", 2);
    const one = snapFrames(ji12, "harmonic", 1);
    const twoStep = two.frames.find(frame => frame.steps === 2 && !one.byKey.has(frame.key));
    expect(twoStep).toBeTruthy();
    expect(resolveFrame(one, twoStep)).toBe(twoStep);
    expect(resolveFrame(one, one.frames[0])).toBe(one.frames[0]);
    expect(resolveFrame(one, { ...twoStep, monzo: [0] })).toBe(one.home);
    expect(resolveFrame(one, null)).toBe(one.home);
  });

  it("without exact ratios, notes held in a frame keep its transposition", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 0 });
    play(keys, [200, 600, 900]);
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapModDepth: 100 };
    followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
    const frame = keys._incomingSnapFrame;
    expect(frame.ratioText).toBe("3/2");
    const before = sounding(keys);
    // A degree previewed off its ratio: no frames. New Notes keeps the chord where it sounds.
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapAdapt: "new" };
    keys.tuning = { ...ji12, degreeIntervals: null };
    const snap = snapIncomingNote(keys, 80, 1400);
    expect(snap.frame?.cents).toBeCloseTo(frame.cents, 9);
    expect(sounding(keys)).toEqual(before);
  });
});
