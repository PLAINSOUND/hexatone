import { describe, expect, it, vi } from "vitest";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../workspace.js";
import { FRAME_ORDERS, enharmonicSubstitute, framesAtDepth, hejiAccidentals, highAccidentals, prepareSubstitutes, spellingTier,
  stopSubstitutes, substitutePoolState, warmSubstitutes, snapFrames, stepInFrame, stepMonzo,
  transpositionRadius } from "./frames.js";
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

  it("orders The Tree's frames four ways, ties first to a frame that keeps 1/1", () => {
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree47));
    const top = order => snapFrames(tuning, order).frames.slice(0, 24);
    const ratios = order => top(order).map(frame => frame.ratioText);
    expect(ratios("harmonic").slice(0, 4)).toEqual(["3/2", "4/3", "5/3", "5/4"]);
    expect(ratios("prime").slice(0, 4)).toEqual(["3/2", "4/3", "5/4", "5/3"]);
    // Without 2s, 4/3 ties 3/2 and keeps 1/1 (3/2 is a degree; 4/3 is not); 8/5 ties 5/4 the same way.
    expect(ratios("harmonic-odd").slice(0, 4)).toEqual(["4/3", "3/2", "8/5", "5/4"]);
    expect(ratios("prime-odd").slice(0, 4)).toEqual(["4/3", "3/2", "8/5", "5/4"]);
    expect(top("harmonic-odd").filter(frame => frame.keepsUnison).length).toBe(10);
    expect(top("prime-odd").filter(frame => frame.keepsUnison).length).toBe(11);
    expect(top("harmonic").filter(frame => frame.keepsUnison).length).toBe(3);
    // Every order lists the same frames, and its radii never fall.
    const all = new Set(snapFrames(tuning, "harmonic").frames.map(frame => frame.key));
    for (const order of FRAME_ORDERS) {
      const frames = snapFrames(tuning, order).frames;
      expect(new Set(frames.map(frame => frame.key))).toEqual(all);
      frames.forEach((frame, i) => { if (i) expect(frame.radius).toBeGreaterThanOrEqual(frames[i - 1].radius - 1e-9); });
    }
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

  it("counts HEJI accidentals for primes 7 and up, 7² as one", () => {
    // Monzos on 2, 3, 5, 7, 11, 13, …
    expect(hejiAccidentals([-4, 4, -1])).toBe(0);
    expect(hejiAccidentals([-5, 0, 0, 2])).toBe(1);
    expect(hejiAccidentals([0, 0, 0, 3])).toBe(2);
    // 1573/896 = 11² · 13 / (2⁷ · 7).
    expect(hejiAccidentals([-7, 0, 0, -1, 2, 1])).toBe(4);
    expect(spellingTier([-7, 0, 0, -1, 2, 1])).toBe(2);
    // 19/17: two accidentals, both for primes 17 and up.
    expect(highAccidentals([0, 0, 0, 0, 0, 0, -1, 1])).toBe(2);
    expect(spellingTier([0, 0, 0, 0, 0, 0, -1, 1])).toBe(1);
    expect(spellingTier([-4, 0, 0, 0, 0, 0, 1])).toBe(0);
  });

  it("finds an Enharmonic Substitution: the nearest clean pitch, no more complex, from home or the frames within depth", () => {
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree47));
    const collection = snapFrames(tuning, "prime");
    const cents = monzo => monzo.reduce((sum, e, p) => sum + e * Math.log2([2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47][p] ?? 1), 0) * 1200;
    const pad = monzo => Array.from({ length: collection.length }, (_, p) => monzo[p] ?? 0);
    // 1573/896, in frame 11/7.
    const messy = pad([-7, 0, 0, -1, 2, 1]);
    const found = enharmonicSubstitute(collection, messy, 6, 100, "prime");
    expect(found.steps).not.toBeNull();
    expect(spellingTier(found.monzo)).toBe(0);
    expect(Math.abs(cents(found.monzo) - cents(messy))).toBeLessThan(6);
    expect(transpositionRadius(found.monzo, "prime")).toBeLessThanOrEqual(transpositionRadius(messy, "prime"));
    expect(found.frame.index).toBeLessThanOrEqual(100);
    expect(stepMonzo(collection, found.frame, found.steps)).toEqual(found.monzo);
    // A clean pitch needs none; with none within the window the pitch keeps its spelling.
    expect(enharmonicSubstitute(collection, pad([-2, 0, 1]), 6, 100, "prime")).toBeNull();
    expect(enharmonicSubstitute(collection, messy, 0.1, 100, "prime")).toBeNull();
    // 19/17 takes 28/25 (3.6¢), found only in a deeper frame; with depth 24, none within 6¢.
    const nineteen = pad([0, 0, 0, 0, 0, 0, -1, 1]);
    expect(enharmonicSubstitute(collection, nineteen, 6, 100, "prime").monzo).toEqual(pad([2, 0, -2, 1]));
    expect(enharmonicSubstitute(collection, nineteen, 6, 24, "prime")).toBeNull();
  });

  it("finds the same Enharmonic Substitution whether its pool is built or not", () => {
    // Copies of the tuning: separate collections (each caches its lookups), pools unbuilt, half built, and built.
    const collection = () => snapFrames(normalizeWorkspaceForKeys(createScaleWorkspace(tree47)), "prime");
    for (const depth of [30, 100]) {
      const [fresh, half, full] = [collection(), collection(), collection()];
      expect(new Set([fresh, half, full]).size).toBe(3);
      const count = framesAtDepth(fresh, depth);
      prepareSubstitutes(half, Math.floor(count / 2));
      prepareSubstitutes(full, count);
      const messy = [];
      for (let n = 0; messy.length < 300; n++) {
        const monzo = stepMonzo(fresh, fresh.frames[(n * 7919) % count], (n * 31) % fresh.size);
        if (spellingTier(monzo) > 0) messy.push(monzo);
      }
      const found = (c, monzo) => {
        const result = enharmonicSubstitute(c, monzo, 6, count, "prime");
        return result && [result.frame.index, result.steps];
      };
      const expected = messy.map(monzo => found(fresh, monzo));
      expect(messy.map(monzo => found(half, monzo))).toEqual(expected);
      expect(messy.map(monzo => found(full, monzo))).toEqual(expected);
      expect(expected.filter(Boolean).length).toBeGreaterThan(250);
    }
  });

  const presets = import.meta.glob([
    "../../../hexatone_tab/preset-tunings/**/*.json",
    "!../../../hexatone_tab/preset-tunings/preset-registry.json",
  ], { eager: true, import: "default" });
  const tunings = Object.values(presets).flat();

  it("discovers the built-in tuning library", () => {
    expect(tunings.length).toBeGreaterThan(50);
  });

  it.each(tunings)("builds frames for $name", (preset) => {
    // Frames past the safe integer range (2^53/3^33 in the 53-tone Pythagorean layout) get no ratio text.
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(preset));
    for (const measure of ["prime", "harmonic"]) {
      for (const steps of [1, 2]) {
        expect(() => snapFrames(tuning, measure, steps)).not.toThrow();
      }
    }
  });

  it("grows one substitute pool at a time in the background, toward the latest depth, until stopped", () => {
    vi.useFakeTimers();
    // Each clock reading 1 ms on: a slice adds a few frames.
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => (clock += 1));
    try {
      const collection = () => snapFrames(normalizeWorkspaceForKeys(createScaleWorkspace(tree47)), "prime");
      const [a, b] = [collection(), collection()];
      warmSubstitutes(a, framesAtDepth(a, 100));
      expect(substitutePoolState(a)).toMatchObject({ built: 0, growing: true });
      vi.advanceTimersByTime(0);
      // Depth lowered: the target follows.
      warmSubstitutes(a, 30);
      expect(substitutePoolState(a).target).toBe(30);
      vi.runAllTimers();
      expect(substitutePoolState(a)).toMatchObject({ built: 30, growing: false });
      // Another tuning: the first pool stops growing.
      warmSubstitutes(a, framesAtDepth(a, 100));
      warmSubstitutes(b, 40);
      expect(substitutePoolState(a).growing).toBe(false);
      stopSubstitutes();
      expect(substitutePoolState(b).growing).toBe(false);
      vi.runAllTimers();
      expect(substitutePoolState(b).built).toBe(0);
    } finally {
      now.mockRestore();
      vi.useRealTimers();
    }
  });

  it("needs exact ratios", () => {
    const edo = normalizeWorkspaceForKeys(createScaleWorkspace({ scale: ["100.", "200.", "1200."], equivSteps: 2 }));
    expect(snapFrames(edo, "harmonic")).toBeNull();
  });
});
