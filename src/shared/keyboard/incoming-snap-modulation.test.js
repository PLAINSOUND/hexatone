import { describe, expect, it } from "vitest";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import { snapFrames } from "../tuning/adaptive/frames.js";
import { followIncomingDriftChange, followIncomingRelease, recordIncomingSnapEntry, snapIncomingNote } from "./incoming-snap-drift.js";
import { resolveFrame } from "./incoming-snap-settings.js";

// 12-tone 5-limit JI on 1/1.
const ji12 = normalizeWorkspaceForKeys(createScaleWorkspace({
  scale: ["16/15", "9/8", "6/5", "5/4", "4/3", "45/32", "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"],
  equivSteps: 12,
}));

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
