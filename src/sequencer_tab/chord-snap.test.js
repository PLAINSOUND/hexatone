import { describe, expect, it } from "vitest";
import { chooseChordSteps, chordFalseFifthsOctaves, chordHarmonicRadius, chordProtectTolerance, chordSearchRuntime, chordSearchWithinBudget,
  clampChordDrift, protectedRatioNear } from "./chord-snap.js";
import tree47 from "../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../shared/tuning/workspace.js";
import tree from "../hexatone_tab/preset-tunings/marc-sabat-nyky-ensemble/sabat-the-tree-modulations.json";
import { findNearestDegree } from "../shared/input/scale-mapper.js";
import { remapSequenceSnapshotsToRuntime, resolveLiveSequencePitch, withSequenceSnapGroup } from "./runtime-pitch-map.js";

const runtime = { scale: [0, 10, 696, 710], equivInterval: 1200, fundamental: 440, referenceDegree: 0 };
const options = { chordAware: true, chordDrift: 20 };
const note = cents => ({ midicents: 69 + cents / 100 });

describe("chord drift prototype", () => {
  it("prefers the lowest harmonic radius within the drift", () => {
    const tree81 = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
    // 53-Tertial degree 24 (3^23/2^36, 544.965¢) over 1/1: 175/128 is the
    // nearer interval, but 11/8 has the lower radius. 11/8 widens the
    // interval by 6.35¢, so it needs at least that much drift.
    const pitches = [0, 1200 * Math.log2(94143178827 / 68719476736)];
    expect(chooseChordSteps(pitches, tree81, 0)).toEqual([0, 32]);
    expect(chooseChordSteps(pitches, tree81, 3)).toEqual([0, 32]);
    expect(chooseChordSteps(pitches, tree81, 6.4)).toEqual([0, 33]);
    expect(chordHarmonicRadius([0, 33], tree81)).toBeCloseTo(0.5 * Math.log2(88), 9);
    expect(chordHarmonicRadius([0, 32], tree81)).toBeCloseTo(0.5 * Math.log2(175 * 128), 9);
    // Equal temperaments have no ratios: interval matching decides alone.
    expect(chordHarmonicRadius([0, 4], { scale: [0, 100], equivInterval: 1200 })).toBeNull();
  });

  it("reaches chords whose breakpoints lie less than a cent apart", () => {
    // Note A changes key at a +1.3¢ shift, note B at +1.6¢. Only between the
    // two do they make the simple chord (degrees 1 and 4, a 3/2); 1¢ steps
    // never land there.
    const exact = monzo => ({ exact: true, monzo });
    const degreeIntervals = Array.from({ length: 12 }, (_, k) => exact([0, 0, 0, 5 * k]));
    degreeIntervals[4] = exact([-1, 1, 0, 5]);
    const runtime = { scale: [0, 10, 200, 300, 445, 455, 700, 800, 900, 1000, 1100, 1150], equivInterval: 1200,
      degreeIntervals, equaveInterval: exact([1]) };
    expect(chooseChordSteps([3.7, 448.4], runtime, 66)).toEqual([1, 4]);
    expect(chordHarmonicRadius([1, 4], runtime)).toBeCloseTo(0.5 * Math.log2(6), 9);
  });

  it("keeps fixed notes on their steps and fits the others to them", () => {
    const edo = { scale: Array.from({ length: 12 }, (_, i) => i * 100), equivInterval: 1200 };
    // 55¢ alone is degree 1; a note 385¢ above it fits best at degree 5.
    expect(chooseChordSteps([55, 440], edo, 66, [true, false], [1, null])).toEqual([1, 5]);
    // Without fixing, both notes may shift together instead.
    expect(chooseChordSteps([55, 440], edo, 66)).toEqual([0, 4]);
    // Fixed notes are kept even at 0 drift.
    expect(chooseChordSteps([55, 440], edo, 0, [true, false], [1, null])).toEqual([1, 4]);
  });

  it("still searches when two fixed notes already cross", () => {
    const edo = { scale: Array.from({ length: 12 }, (_, i) => i * 100), equivInterval: 1200 };
    // -1100¢ sounds on -900 and -1090¢ on -1000: crossed, but not by the search.
    expect(chooseChordSteps([55, 440, -1100, -1090], edo, 66, [true, false, true, true], [1, null, -9, -10]))
      .toEqual([1, 5, -9, -10]);
  });

  it("treats ratios with primes beyond the monzo basis as inexact", () => {
    const interval = (cents, monzo, residual = null) => ({ exact: true, cents, monzo, residual });
    const runtime = { scale: [0, 1115.533], equivInterval: 1200,
      degreeIntervals: [interval(0, [0]), interval(1115.533, [-5], { n: 61, d: 1 })],
      equaveInterval: interval(1200, [1]) };
    expect(chordHarmonicRadius([0, 1], runtime)).toBeNull();
    expect(chordHarmonicRadius([0, 1], structuredClone(chordSearchRuntime(runtime)))).toBeNull();
  });

  it("defaults to 33 cents and clamps the fader to 0–66", () => {
    expect(clampChordDrift(undefined)).toBe(33);
    expect(clampChordDrift(-1)).toBe(0);
    expect(clampChordDrift(66)).toBe(66);
    expect(clampChordDrift(100)).toBe(66);
  });

  it("keeps ordinary Snap at zero, including ties and equave wrapping", () => {
    const pitches = [-5, 0, 5, 700, 1199, 1205];
    expect(chooseChordSteps(pitches, runtime, 0)).toEqual(pitches.map(pitch =>
      findNearestDegree(pitch, runtime.scale, 1200).steps));
  });

  it("finds a better interval pattern through a shared upward or downward search", () => {
    expect(chooseChordSteps([0, 700], runtime, 0)).toEqual([0, 2]);
    expect(chooseChordSteps([0, 700], runtime, 20)).toEqual([1, 3]);
    expect(chooseChordSteps([10, 706], runtime, 20)).toEqual([0, 2]);
    expect(chooseChordSteps([0, 700], runtime, 5)).toEqual([0, 2]);
  });

  it("leaves single notes and already matching chords alone", () => {
    expect(chooseChordSteps([700], runtime, 50)).toEqual([2]);
    expect(chooseChordSteps([10, 710], runtime, 50)).toEqual([1, 3]);
  });

  it("favours interval stability between two held continuations", () => {
    // Protect Simple Ratios would hold 384¢ near 5/4: off, to compare weights alone.
    const tuning = { ...runtime, scale: [0, 10, 386, 400, 696, 710], chordProtect: "off" };
    const pitches = [0, 384, 702];
    expect(chooseChordSteps(pitches, tuning, 20)).toEqual([1, 2, 5]);
    expect(chooseChordSteps(pitches, tuning, 20, [true, true, false])).toEqual([1, 3, 5]);
  });

  it("bounds cold work for large formations", () => {
    const pitches = Array.from({ length: 33 }, (_, index) => index * 100);
    expect(chooseChordSteps(pitches, runtime, 50)).toEqual(chooseChordSteps(pitches, runtime, 0));
  });

  it("ranks by radius for Keys runtimes and worker data alike", () => {
    const tree81 = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
    const pitches = [0, 1200 * Math.log2(94143178827 / 68719476736)];
    // Keys hands the Sequencer equaveIdentity, not equaveInterval.
    const { equaveInterval, ...rest } = tree81;
    const keysRuntime = { ...rest, equaveIdentity: equaveInterval };
    expect(chooseChordSteps(pitches, keysRuntime, 7)).toEqual([0, 33]);
    const plain = structuredClone(chordSearchRuntime(keysRuntime));
    expect(chooseChordSteps(pitches, plain, 7)).toEqual([0, 33]);
    // A degree retuned away from its ratio (tuning preview) has no radius.
    const scale = [...tree81.scale];
    scale[33] += 2;
    expect(chordHarmonicRadius([0, 33], { ...tree81, scale })).toBeNull();
  });

  it("ranks by prime radius on request", () => {
    const tree81 = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
    // 17:20 (255/256 below 1/1, and 75/64): each partial h counts
    // ½·(log2 h + log2 of its largest prime), as in _harmonic-analysis.
    expect(chordHarmonicRadius([-1, 15], tree81, "prime")).toBeCloseTo((Math.log2(20 * 5) + Math.log2(17 * 17)) / 4, 9);
    expect(chordHarmonicRadius([-1, 15], tree81, "harmonic")).toBeCloseTo(0.5 * Math.log2(340), 9);
    // At 590¢: 17:24 (255/256 and 45/32) has the lower harmonic radius,
    // 32:45 the lower prime radius.
    expect(chooseChordSteps([0, 590], { ...tree81, chordRadius: "harmonic" }, 8)).toEqual([-1, 34]);
    expect(chooseChordSteps([0, 590], { ...tree81, chordRadius: "prime" }, 8)).toEqual([0, 34]);
    expect(chooseChordSteps([0, 590], structuredClone(chordSearchRuntime({ ...tree81, chordRadius: "prime" })), 8))
      .toEqual([0, 34]);
  });

  it("limits the chord's mean movement by the drift", () => {
    // 12edo C4 and F4 into The Tree at 440 (A = 27/16): 1/1 + 171/128 is
    // nearest. 129/128 + 43/32, an exact 4/3, moves the notes 7.6¢ and 5.7¢,
    // 6.6¢ on average. 1/1 + 43/32 is never chosen: Protect Simple Ratios
    // keeps the fourth near 4/3.
    const tree = normalizeWorkspaceForKeys(createScaleWorkspace(tree47));
    const c = tree.scale[tree47.reference_degree] - 900;
    expect(chooseChordSteps([c, c + 500], tree, 6.5)).toEqual([0, 29]);
    expect(chooseChordSteps([c, c + 500], tree, 6.7)).toEqual([1, 30]);
    expect(chooseChordSteps([c, c + 500], tree, 66)).toEqual([1, 30]);
  });

  it("Interval Deviation lets notes move by different amounts", () => {
    // C major (12edo) into The Tree at 440: a shared shift reaches 4:5:6 only
    // by moving the triad onto 33/32 (about 44¢). 1/1 + 5/4 + 3/2 moves the
    // notes -5.9, -19.6, and -3.9¢: 9.8¢ on average, E-G widening 15.7¢.
    const tree = normalizeWorkspaceForKeys(createScaleWorkspace(tree47));
    const c = tree.scale[tree47.reference_degree] - 900;
    const triad = [c, c + 400, c + 700];
    const at = (drift, chordIntervalDeviation) => chooseChordSteps(triad, { ...tree, chordIntervalDeviation }, drift);
    expect(at(10, 0)).toEqual([0, 23, 43]);
    expect(at(10, 15.6)).toEqual([0, 23, 43]);
    expect(at(10, 15.8)).toEqual([0, 21, 43]);
    expect(at(9.7, 15.8)).toEqual([0, 23, 43]);
    const fourFiveSix = chordHarmonicRadius([0, 21, 43], tree);
    expect(at(50, 0)[0]).toBeGreaterThan(0);
    expect(chordHarmonicRadius(at(50, 0), tree)).toBeCloseTo(fourFiveSix, 9);
    // Worker data carries the deviation.
    expect(chordSearchRuntime({ ...tree, chordIntervalDeviation: 15.8 }).chordIntervalDeviation).toBe(15.8);
  });

  it("Stability limits how far sounding notes may move from their keys", () => {
    const tree = { ...normalizeWorkspaceForKeys(createScaleWorkspace(tree47)), chordRadius: "prime" };
    const c = tree.scale[tree47.reference_degree] - 900;
    const place = (chord, sounding, drift, extra) => {
      const stay = chooseChordSteps(chord, tree, drift, sounding.map(Number.isFinite), sounding);
      return chordStability => chooseChordSteps(chord, { ...tree, chordStability, ...extra }, drift, [], [],
        { sounding, stay });
    };
    // C sounding on 1/1, F added: the exact 4/3 (129/128 + 43/32) moves C
    // 13.5¢, allowed while (1 − stability)·66¢ ≥ 13.5¢.
    const fourth = place([c, c + 500], [0, null], 8);
    expect(fourth(0)).toEqual([1, 30]);
    expect(fourth(0.79)).toEqual([1, 30]);
    expect(fourth(0.8)).toEqual([0, 29]);
    expect(fourth(1)).toEqual([0, 29]);
    // C E G sounding on 1/1, 5/4, 3/2, F added: with 171 in the chord Prime
    // Radius prefers 81/64, moving E 21.5¢.
    const triad = place([c, c + 400, c + 700, c + 500], [0, 21, 43, null], 12.8, { chordIntervalDeviation: 15.7 });
    expect(triad(0)).toEqual([0, 23, 43, 29]);
    expect(triad(0.67)).toEqual([0, 23, 43, 29]);
    expect(triad(0.68)).toEqual([0, 21, 43, 29]);
  });

  it("protects simple ratios by the radius of the actual interval", () => {
    const cents = (n, d) => 1200 * Math.log2(n / d);
    const quarter = chordProtectTolerance("quarter");
    expect(quarter).toBeCloseTo(cents(81, 80) / 4, 9);
    expect(chordProtectTolerance("third")).toBeCloseTo(cents(81, 80) / 3, 9);
    expect(chordProtectTolerance("off")).toBe(0);
    expect(protectedRatioNear(500, quarter)).toBeCloseTo(cents(4, 3), 9);
    // Windows shrink with radius: full up to 4/3's, none at 9/8's.
    expect(protectedRatioNear(cents(3, 2) + 5, quarter)).toBeCloseTo(cents(3, 2), 9);
    expect(protectedRatioNear(cents(5, 4) + 3.5, quarter)).toBeCloseTo(cents(5, 4), 9);
    expect(protectedRatioNear(cents(5, 4) + 4, quarter)).toBeNull();
    expect(protectedRatioNear(cents(8, 7) + 1, quarter)).toBeNull();
    expect(protectedRatioNear(cents(12, 5) + 3, quarter)).toBeNull();
    expect(protectedRatioNear(cents(7, 3), quarter)).toBeCloseTo(cents(7, 3), 9);
    // Wide (24/5), with a 9 (9/8, 16/9, 9/4), beyond 7 (11/8), and 12edo minor thirds.
    expect(protectedRatioNear(cents(24, 5), quarter)).toBeNull();
    expect(protectedRatioNear(200, quarter)).toBeNull();
    expect(protectedRatioNear(cents(16, 9), quarter)).toBeNull();
    expect(protectedRatioNear(cents(9, 4), quarter)).toBeNull();
    expect(protectedRatioNear(cents(11, 8), quarter)).toBeNull();
    expect(protectedRatioNear(300, quarter)).toBeNull();
    expect(protectedRatioNear(500, 0)).toBeNull();
    // 384¢ is played 2.3¢ under 5/4: 376¢ strays 10.3¢ from it, 390¢ only 3.7¢.
    const tuning = { ...runtime, scale: [0, 10, 386, 400, 696, 710] };
    expect(chooseChordSteps([0, 384, 702], { ...tuning, chordProtect: "off" }, 20)).toEqual([1, 2, 5]);
    expect(chooseChordSteps([0, 384, 702], tuning, 20)).toEqual([1, 3, 5]);
  });

  it("sizes the search budget by sweep work", () => {
    expect(chordSearchWithinBudget(16, 81, 66)).toBe(true);
    expect(chordSearchWithinBudget(8, 311, 66)).toBe(true);
    expect(chordSearchWithinBudget(16, 311, 66)).toBe(false);
    expect(chordSearchWithinBudget(32, 81, 33)).toBe(false);
    // A wider equave spreads the same degrees: fewer breakpoints per cent.
    expect(chordSearchWithinBudget(14, 311, 66)).toBe(false);
    expect(chordSearchWithinBudget(14, 311, 66, 1902)).toBe(true);
    expect(chordSearchWithinBudget(1, 12, 33)).toBe(false);
    expect(chordSearchWithinBudget(4, 12, 0)).toBe(false);
  });

  it("resolves partial arpeggios with the complete source chord and restores raw pitches", () => {
    const source = [note(0), note(700)];
    const grouped = withSequenceSnapGroup(source);
    const first = resolveLiveSequencePitch(grouped[0], runtime, 0, options);
    const second = resolveLiveSequencePitch(grouped[1], runtime, 0, options);
    expect(first.midicents).toBeCloseTo(69.1);
    expect(second.midicents).toBeCloseTo(76.1);
    expect(resolveLiveSequencePitch(second, runtime, 0, options).midicents).toBeCloseTo(76.1);
    expect(resolveLiveSequencePitch(second, runtime, 0, { ...options, chordDrift: 0 }).midicents).toBeCloseTo(75.96);
    expect(resolveLiveSequencePitch(second, null).midicents).toBe(76);
    expect(resolveLiveSequencePitch(second, runtime, 100, options).midicents).toBeCloseTo(77.1);
    expect(source).toEqual([note(0), note(700)]);
  });

  it("keeps saved data intact and recomputes when tuning or drift changes", () => {
    const snapshots = [{ id: "chord", notes: [note(0), note(700)] }];
    const mapped = remapSequenceSnapshotsToRuntime(snapshots, runtime, options);
    expect(mapped[0].notes.map(n => n.midicents)).toEqual([69.1, 76.1]);
    expect(remapSequenceSnapshotsToRuntime(snapshots, runtime, { ...options, chordDrift: 0 })[0].notes[1].midicents).toBeCloseTo(75.96);
    expect(remapSequenceSnapshotsToRuntime(snapshots, { ...runtime, scale: [0, 700] }, options)[0].notes[1].midicents).toBeCloseTo(76);
    expect(snapshots[0].notes).toEqual([note(0), note(700)]);
  });
});

describe("mixed exact and cents-only degrees", () => {
  it("prefers a chord with a radius to one touching a cents-only degree", () => {
    const mixed = normalizeWorkspaceForKeys(createScaleWorkspace({ scale: ["9/8", "5/4", "390.", "3/2", "2/1"], equivSteps: 5 }));
    // 392¢ is nearest the cents-only 390; 5/4 is 5.7¢ away but has a radius.
    expect(chooseChordSteps([0, 392], { ...mixed, chordProtect: "off" }, 10)).toEqual([0, 2]);
  });
});

describe("chordFalseFifthsOctaves", () => {
  const c = ratio => 1200 * Math.log2(ratio);
  it("finds false octaves and fifths and their compounds, not fourths", () => {
    expect(chordFalseFifthsOctaves([0, 700], [0, c(40 / 27)], "quarter")).toEqual([[0, 1]]);
    expect(chordFalseFifthsOctaves([0, 1900], [0, c(3) - 21.5], "quarter")).toEqual([[0, 1]]);
    expect(chordFalseFifthsOctaves([0, 1200], [0, 1221.5], "quarter")).toEqual([[0, 1]]);
    // 5/4 to 27/16 is a false fourth (27/20): left alone.
    expect(chordFalseFifthsOctaves([0, 400, 900], [0, c(5 / 4), c(27 / 16)], "quarter")).toEqual([]);
    expect(chordFalseFifthsOctaves([0, 500], [0, c(27 / 20)], "quarter")).toEqual([]);
    expect(chordFalseFifthsOctaves([0, 700], [0, c(3 / 2)], "quarter")).toEqual([]);
    expect(chordFalseFifthsOctaves([0, 700], [0, c(40 / 27)], "off")).toEqual([]);
  });

  it("counts a 1/4-comma meantone fifth as near 3/2 whichever way MTS rounds it", () => {
    const meantone = c(3 / 2) - chordProtectTolerance("quarter");
    for (const rounding of [-0.012, 0, 0.012]) {
      expect(protectedRatioNear(meantone + rounding, chordProtectTolerance("quarter"))).toBeCloseTo(c(3 / 2), 6);
    }
  });
});
