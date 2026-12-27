import { describe, expect, it } from "vitest";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../workspace.js";
import { framesAtDepth, snapFrames, stepInFrame, stepMonzo } from "./frames.js";
import tree47 from "../../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json";
import set55 from "../../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/55-19-limit-256.json";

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
