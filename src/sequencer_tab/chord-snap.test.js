import { describe, expect, it } from "vitest";
import { chooseChordSteps, chordHarmonicRadius, chordSearchRuntime, chordSearchWithinBudget, clampChordDrift } from "./chord-snap.js";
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
    // nearer interval, but 11/8 has the lower radius.
    const pitches = [0, 1200 * Math.log2(94143178827 / 68719476736)];
    expect(chooseChordSteps(pitches, tree81, 0)).toEqual([0, 32]);
    expect(chooseChordSteps(pitches, tree81, 5)).toEqual([0, 33]);
    expect(chordHarmonicRadius([0, 33], tree81)).toBeCloseTo(0.5 * Math.log2(88), 9);
    expect(chordHarmonicRadius([0, 32], tree81)).toBeCloseTo(0.5 * Math.log2(175 * 128), 9);
    // Equal temperaments have no ratios: interval matching decides alone.
    expect(chordHarmonicRadius([0, 4], { scale: [0, 100], equivInterval: 1200 })).toBeNull();
  });

  it("reaches chords whose breakpoints lie less than a cent apart", () => {
    // Note A changes key at a +1.3¢ shift, note B at +1.6¢. Only between the
    // two do they make the simple chord (degrees 1 and 5, a 3/2); 1¢ steps
    // never land there.
    const exact = monzo => ({ exact: true, monzo });
    const degreeIntervals = Array.from({ length: 12 }, (_, k) => exact([0, 0, 0, 5 * k]));
    degreeIntervals[5] = exact([-1, 1, 0, 5]);
    const runtime = { scale: Array.from({ length: 12 }, (_, k) => k * 100), equivInterval: 1200,
      degreeIntervals, equaveInterval: exact([1]) };
    expect(chooseChordSteps([48.7, 548.4], runtime, 66)).toEqual([1, 5]);
    expect(chordHarmonicRadius([1, 5], runtime)).toBeCloseTo(0.5 * Math.log2(6), 9);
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
    // -1000¢ sounds on -900 and -990¢ on -1000: crossed, but not by the search.
    expect(chooseChordSteps([55, 440, -1000, -990], edo, 66, [true, false, true, true], [1, null, -9, -10]))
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
    const tuning = { ...runtime, scale: [0, 10, 386, 400, 696, 710] };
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
    expect(chooseChordSteps(pitches, keysRuntime, 5)).toEqual([0, 33]);
    const plain = structuredClone(chordSearchRuntime(keysRuntime));
    expect(chooseChordSteps(pitches, plain, 5)).toEqual([0, 33]);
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
    // At 120¢: 43:46 has the lower harmonic radius, 64:69 the lower prime radius.
    expect(chooseChordSteps([0, 120], { ...tree81, chordRadius: "harmonic" }, 10)).toEqual([1, 7]);
    expect(chooseChordSteps([0, 120], { ...tree81, chordRadius: "prime" }, 10)).toEqual([0, 7]);
    expect(chooseChordSteps([0, 120], structuredClone(chordSearchRuntime({ ...tree81, chordRadius: "prime" })), 10))
      .toEqual([0, 7]);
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
