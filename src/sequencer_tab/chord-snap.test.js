import { describe, expect, it } from "vitest";
import { remapSequenceSnapshotsToRuntime, resolveLiveSequencePitch, withSequenceSnapGroup } from "./runtime-pitch-map.js";

// The chord search itself is tested in shared/tuning/adaptive/chord-search.test.js.
const runtime = { scale: [0, 10, 696, 710], equivInterval: 1200, fundamental: 440, referenceDegree: 0 };
const options = { chordAware: true, chordDrift: 20 };
const note = cents => ({ midicents: 69 + cents / 100 });

describe("Sequencer chord Snap", () => {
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
