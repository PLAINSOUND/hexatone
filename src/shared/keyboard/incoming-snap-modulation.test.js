import { describe, expect, it, vi } from "vitest";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { findNearestDegree } from "../input/scale-mapper.js";
import { snapFrames, stepMonzo } from "../tuning/adaptive/frames.js";
import { MAX_CHORD_DRIFT } from "../tuning/adaptive/chord-search.js";
import { applyIncomingSnapMoves, followIncomingDriftChange, followIncomingRelease, recordIncomingSnapEntry, place,
  snapIncomingNote } from "./incoming-snap-drift.js";
import { INCOMING_AUTO_MAX_MOVE, INCOMING_PAUSE_MS, collectionOf, frameCentsOf, resolveFrame, stepCents as tuningStepCents } from "./incoming-snap-settings.js";
import set55 from "../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/55-19-limit-256.json";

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
      // The defaults before the testing ones (Depth 100, Steps 2, Pull Home 1, First Note Pull 6, Substitution 6).
      inputRuntime: { incomingSnap: true, incomingSnapAdapt: "all", incomingSnapDrift: 12.8,
        incomingSnapRadius: "harmonic", incomingSnapProtect: "quarter", incomingSnapDeviation: 15.7,
        incomingSnapModDepth: 15, incomingSnapModSteps: 1, incomingSnapHomeward: 7.2, incomingSnapFirstPull: 0,
        incomingSnapSubstitute: 0, ...runtime },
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

  it("a keyboard taken down no longer shows its frame; another keyboard's leaves it", async () => {
    const { forgetAnnouncedFrame, incomingSnapFrameNow } = await import("./incoming-snap-search.js");
    const keys = fakeKeys({ incomingSnapModDepth: 0 });
    play(keys, [200, 600, 900]);
    const homeRuntime = keys.inputRuntime;
    keys.inputRuntime = { ...homeRuntime, incomingSnapModDepth: 100, incomingSnapModCost: 1 };
    followIncomingDriftChange(keys, homeRuntime);
    expect(incomingSnapFrameNow()?.ratioText).toBe("3/2");
    forgetAnnouncedFrame(fakeKeys({}));
    expect(incomingSnapFrameNow()?.ratioText).toBe("3/2");
    forgetAnnouncedFrame(keys);
    expect(incomingSnapFrameNow()).toBeNull();
  });

  it("stays home when Cost outweighs the chord's gain, unless home breaks a protected fifth or Interval Deviation", () => {
    // Home's D–A moves 19.6¢ from what is played (9/8 +3.9¢, 5/3 −15.6¢): within 20¢ of Interval Deviation.
    const keys = fakeKeys({ incomingSnapModDepth: 100, incomingSnapModCost: 4, incomingSnapProtect: "off", incomingSnapDeviation: 20 });
    play(keys, [200, 600, 900]);
    followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
    expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32), cents(5 / 3)]);
    expect(keys._incomingSnapFrame.index).toBe(0);
    // At 15.7¢ home breaks it: the 3/2 frame's 27/16 keeps it, whatever the Cost.
    const wide = keys.inputRuntime;
    keys.inputRuntime = { ...wide, incomingSnapDeviation: 15.7 };
    followIncomingDriftChange(keys, wide);
    expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32), cents(27 / 16)]);
    keys.inputRuntime = wide;
    followIncomingDriftChange(keys, { ...wide, incomingSnapDeviation: 15.7 });
    expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32), cents(5 / 3)]);
    // Home's D–A is 40/27, 21.5¢ from 3/2: Protect Simple Ratios outranks Cost.
    const previous = keys.inputRuntime;
    keys.inputRuntime = { ...previous, incomingSnapProtect: "quarter" };
    followIncomingDriftChange(keys, previous);
    expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32), cents(27 / 16)]);
  });

  it("places a lone note against the last chord's tones", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 100, incomingSnapModCost: 1 });
    play(keys, [200, 600, 900]);
    followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
    expect(keys._incomingSnapFrame.ratioText).toBe("3/2");
    keys.state.activeMidi.clear();
    // 12edo A alone is nearest 5/3 at home; after D–F#–A in the 3/2 frame it is that chord's 27/16.
    const lone = snapIncomingNote(keys, 70, 900);
    expect(Number((stepCents(lone.steps) + frameCentsOf(lone.frame)).toFixed(2))).toBe(cents(27 / 16));
    // A lone note leaves the context as it was.
    lone.settle();
    expect(keys._incomingSnapLastChord.notes).toHaveLength(3);
  });

  it("after a pause, a lone note starts clean: home, with no last chord", () => {
    vi.useFakeTimers();
    try {
      const keys = fakeKeys({ incomingSnapModDepth: 100, incomingSnapModCost: 1 });
      play(keys, [200, 600, 900]);
      followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
      keys.state.activeMidi.clear();
      followIncomingRelease(keys);
      // A short gap: only pitches outside home drift need the previous chord.
      vi.advanceTimersByTime(INCOMING_PAUSE_MS - 100);
      expect(snapIncomingNote(keys, 70, 900).frame.ratioText).toBe("3/2");
      expect(snapIncomingNote(keys, 70, 885).frame.index).toBe(0);
      expect(place(keys, [], [885]).result).toMatchObject({ steps: [9], frame: { index: 0 } });
      // A pause: home's 5/3, the key nearest 885¢.
      vi.advanceTimersByTime(200);
      const lone = snapIncomingNote(keys, 70, 885);
      expect(lone.frame.index).toBe(0);
      expect(Number(stepCents(lone.steps).toFixed(2))).toBe(cents(5 / 3));
      expect(keys._incomingSnapLastChord).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("with no last chord, a lone note takes the key nearest its pitch among the frames", () => {
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(set55));
    const keys = { tuning, state: { activeMidi: new Map(), sustainedNotes: [] },
      inputRuntime: { incomingSnap: true, incomingSnapAdapt: "auto", incomingSnapDrift: 20, incomingSnapDeviation: 20,
        incomingSnapRadius: "prime", incomingSnapProtect: "quarter", incomingSnapModDepth: 15 } };
    // A a Pythagorean comma low (32768/19683, 882.40¢): 55-19 has only 27/16 near it at home,
    // but 5/3 (1.95¢ away) a fourth up.
    const lone = snapIncomingNote(keys, 69, 1200 * Math.log2(32768 / 19683));
    expect(lone.frame.ratioText).toBe("4/3");
    expect(tuningStepCents(tuning, lone.steps) + frameCentsOf(lone.frame)).toBeCloseTo(1200 * Math.log2(5 / 3), 6);
    // A wide Chord Drift lets home's 27/16 pass, but 5/3 stays nearer.
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapDrift: 30 };
    expect(snapIncomingNote(keys, 69, 1200 * Math.log2(32768 / 19683)).frame.ratioText).toBe("4/3");
    // An exact home key keeps home, though other frames hold the same pitch.
    expect(snapIncomingNote(keys, 60, 0).frame.index).toBe(0);
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapDrift: 20 };
    // Modulation Depth 0: home's nearest key.
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapModDepth: 0 };
    const home = snapIncomingNote(keys, 69, 1200 * Math.log2(32768 / 19683));
    expect(tuningStepCents(tuning, home.steps) + frameCentsOf(home.frame)).toBeCloseTo(1200 * Math.log2(27 / 16), 6);
  });

  it("a lone 12edo note stays home in The Tree", async () => {
    const tree = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json")).default;
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
    // Both at A 440: The Tree's C (27/16 below A) lies 5.87¢ under 12edo's.
    const offset = 1200 * Math.log2(261.6256 / (440 / (27 / 16)));
    for (const shift of [0, offset]) {
      for (let i = 0; i < 12; i++) {
        // The defaults before the testing ones: First Note Pull off, Depth 15, Steps 1.
        const keys = { tuning, state: { activeMidi: new Map(), sustainedNotes: [] }, inputRuntime: { incomingSnap: true,
          incomingSnapFirstPull: 0, incomingSnapModDepth: 15, incomingSnapModSteps: 1, incomingSnapSubstitute: 0 } };
        expect(snapIncomingNote(keys, 60 + i, i * 100 + shift).frame.index).toBe(0);
      }
    }
  });

  it("returns a single movable survivor home even with free modulation", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 100, incomingSnapModCost: 1 });
    play(keys, [200, 600, 900]);
    followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
    expect(keys._incomingSnapFrame.index).toBeGreaterThan(0);
    keys.inputRuntime.incomingSnapModCost = 0;
    keys.state.activeMidi.delete(63);
    keys.state.activeMidi.delete(64);
    followIncomingRelease(keys);
    expect(keys._incomingSnapFrame.index).toBe(0);
    expect(keys.state.activeMidi.get(62)._incomingSnapSteps).toBe(2);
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

  it("Auto Adapt: a release that leaves only home pitches takes the chord home", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 0 });
    play(keys, [200, 600, 900]);
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapModDepth: 100, incomingSnapModCost: 1 };
    followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
    expect(keys._incomingSnapFrame.ratioText).toBe("3/2");
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapAdapt: "auto" };
    // A (27/16 in the 3/2 frame) goes; D and F# sound 9/8 and 45/32, home pitches.
    keys.state.activeMidi.delete(64);
    followIncomingRelease(keys);
    expect(keys._incomingSnapFrame.index).toBe(0);
    expect(sounding(keys)).toEqual([cents(9 / 8), cents(45 / 32)]);
    expect([...keys.state.activeMidi.values()].every(hex => hex._incomingSnapFrame.index === 0)).toBe(true);
  });

  // Three voices, each in turn moving a few Tree degrees; one note held over each change.
  // Walk tests take a few seconds each (30 s timeouts for slower runners).
  // `jitter`: cents each played pitch lies off its key, at random (0: on the key).
  const treeWalk = async (runtime = {}, afterChord = null, onSnap = null, { jitter = 0 } = {}) => {
    const tree = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json")).default;
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
    const keys = { ...fakeKeys({ incomingSnapAdapt: "auto", incomingSnapDrift: 14, incomingSnapDeviation: 18,
      incomingSnapRadius: "prime", incomingSnapModDepth: 100, incomingSnapModCost: 1, ...runtime }), tuning,
    hexCoordsToCents: coords => [tuningStepCents(tuning, coords.steps), null, coords.steps, 0, 81,
      tuningStepCents(tuning, coords.steps - 1), tuningStepCents(tuning, coords.steps + 1)] };
    let seed = 1;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const retunes = [];
    const retune = function (value) { retunes.push(Math.abs(value - this.cents)); this.cents = value; };
    const voices = [0, 32, 61];
    const order = [];
    let away = 0, longest = 0, home = 0;
    for (let t = 0; t < 300; t++) {
      if (order.length >= 3) { keys.state.activeMidi.delete(order.shift()); followIncomingRelease(keys); }
      voices[t % 3] += Math.round((random() - 0.5) * 14);
      const pitch = tuningStepCents(tuning, voices[t % 3]) + (jitter ? (random() - 0.5) * jitter : 0);
      const snap = snapIncomingNote(keys, t, pitch);
      const hex = { _incomingSnap: true, release: false, _incomingSnapCents: pitch, _incomingSnapSteps: snap.steps,
        cents: tuningStepCents(tuning, snap.steps) + frameCentsOf(snap.frame), coords: { steps: snap.steps }, retune };
      hex._baseCents = hex.cents;
      keys.state.activeMidi.set(t, hex);
      recordIncomingSnapEntry(keys, hex, snap.frame);
      snap.settle?.();
      onSnap?.(snap, keys);
      applyIncomingSnapMoves(keys, snap.moves);
      order.push(t);
      afterChord?.(keys);
      if ((keys._incomingSnapFrame?.index ?? 0) === 0) { home++; away = 0; } else longest = Math.max(longest, ++away);
    }
    return { home: home / 300, longest, retunes };
  };

  it("All Notes Adapt: Stability is absolute on every chord of a walk", { timeout: 30000 }, async () => {
    for (const stability of [100, 70]) {
      const limit = (1 - stability / 100) * MAX_CHORD_DRIFT + 1e-6;
      let worst = 0, checked = 0;
      await treeWalk({ incomingSnapAdapt: "all", incomingSnapStability: stability }, keys => {
        for (const hex of keys.state.activeMidi.values()) {
          worst = Math.max(worst, Math.abs(hex.cents - hex._incomingSnapEntryCents));
          checked++;
        }
      });
      // Before: 57 of 897 notes moved at 100 %, up to 43.8¢.
      expect(checked).toBeGreaterThan(800);
      expect(worst).toBeLessThanOrEqual(limit);
    }
  });

  it("every note, in each Adapt mode, sounds within Chord Drift and Interval Deviation of what is played", { timeout: 30000 }, async () => {
    // A guard against gross misplacement (a wrong frame or key), not a test of any one limit.
    for (const adapt of ["new", "auto", "all"]) {
      for (const substitute of [0, 2]) {
        let worst = 0, notes = 0;
        await treeWalk({ incomingSnapAdapt: adapt, incomingSnapSubstitute: substitute }, keys => {
          for (const hex of keys.state.activeMidi.values()) worst = Math.max(worst, Math.abs(hex.cents - hex._incomingSnapCents));
          notes++;
        });
        expect(notes).toBe(300);
        // Drift 14 + Deviation 18 (the walk plays scale degrees: home's nearest key is exact).
        expect(worst).toBeLessThanOrEqual(32 + 1e-6);
        expect(worst).toBeGreaterThan(10);
      }
    }
  });

  it("keeps Interval Deviation and distinct pitches apart on a walk played off the keys", { timeout: 30000 }, async () => {
    const breaks = async runtime => {
      let before = new Map(), deviation = 0, order = 0;
      await treeWalk(runtime, keys => {
        const hexes = [...keys.state.activeMidi.values()];
        const placed = hex => !before.has(hex) || hex === hexes.at(-1) || Math.abs(before.get(hex) - hex.cents) > 1e-6;
        for (let i = 0; i < hexes.length; i++) for (let j = 0; j < i; j++) {
          const [a, b] = [hexes[i], hexes[j]];
          if (!placed(a) && !placed(b)) continue;
          const played = a._incomingSnapCents - b._incomingSnapCents, sounding = a.cents - b.cents;
          if (Math.abs(sounding - played) > 18 + 1e-6) deviation++;
          if (Math.abs(played) > 1e-6 && !(Math.sign(sounding) === Math.sign(played) && Math.abs(sounding) > 1e-6)) order++;
        }
      }, (snap, keys) => { before = new Map([...keys.state.activeMidi.values()].map(hex => [hex, hex.cents])); }, { jitter: 20 });
      return { deviation, order };
    };
    // Before: 31–68 intervals past Interval Deviation per walk, and up to 4 unisons.
    for (const adapt of ["new", "all"]) {
      for (const runtime of [{}, { incomingSnapModCost: 0, incomingSnapSubstitute: 2 }]) {
        expect(await breaks({ incomingSnapAdapt: adapt, ...runtime })).toEqual({ deviation: 0, order: 0 });
      }
    }
    // Auto Adapt mostly sits at home, where a key within Chord Drift that keeps both is not always there.
    const auto = await breaks({ incomingSnapAdapt: "auto" });
    expect(auto.deviation).toBeLessThanOrEqual(2);
    expect(auto.order).toBe(0);
  });

  it("Auto Adapt keeps coming home in legato playing, retuning held notes only a little", { timeout: 30000 }, async () => {
    const { home, longest, retunes } = await treeWalk();
    // Before the pull home: 59% at home, 80 chords away at a stretch.
    expect(home).toBeGreaterThan(0.9);
    expect(longest).toBeLessThanOrEqual(10);
    expect(Math.max(...retunes)).toBeLessThanOrEqual(INCOMING_AUTO_MAX_MOVE + 1e-6);
    // About one note in seven moves (Auto's fifth and octave fixes included).
    expect(retunes.length).toBeLessThan(50);
  });

  it("Pull Home sets how far held notes may retune to go home; 0 turns it off", { timeout: 30000 }, async () => {
    const off = await treeWalk({ incomingSnapHomeward: 0 });
    const wide = await treeWalk({ incomingSnapHomeward: 27.3 });
    // Off: the chord stays in frames holding its notes (as before the pull home).
    expect(off.home).toBeLessThan(0.7);
    expect(off.longest).toBeGreaterThan(25);
    // Up to 64/63: home nearly always (never past Chord Drift from what is played).
    expect(wide.home).toBeGreaterThanOrEqual(0.9);
    expect(wide.longest).toBeLessThanOrEqual(10);
    expect(Math.max(...wide.retunes)).toBeLessThanOrEqual(INCOMING_AUTO_MAX_MOVE + 1e-6);
  });

  it("Enharmonic Substitution spells nearly every sounding note with at most 3 accidentals, 1 for primes 17 and up; 0 turns it off", { timeout: 30000 }, async () => {
    const { spellingTier } = await import("../tuning/adaptive/frames.js");
    const { frameOf } = await import("./incoming-snap-settings.js");
    const messy = async runtime => {
      let count = 0, error = 0;
      await treeWalk({ incomingSnapModCost: 0, incomingSnapHomeward: 0, ...runtime }, keys => {
        const collection = collectionOf(keys);
        for (const hex of keys.state.activeMidi.values()) {
          const frame = frameOf(collection, hex);
          if (spellingTier(stepMonzo(collection, frame, hex._incomingSnapSteps)) > 0) count++;
          error = Math.max(error, Math.abs(tuningStepCents(keys.tuning, hex._incomingSnapSteps) + frameCentsOf(frame) - hex._incomingSnapCents));
        }
      });
      return { count, error };
    };
    // Modulating freely, The Tree lands on notes like 1573/896 (frame 11/7).
    const off = await messy({});
    expect(off.count).toBeGreaterThan(40);
    // A few keep their spelling: substituting would take the chord past a limit (mostly Interval Deviation).
    const substituted = await messy({ incomingSnapSubstitute: 2 });
    expect(substituted.count).toBeLessThan(off.count / 10);
    expect(substituted.error).toBeLessThanOrEqual(14 + 18 + 1e-6);
  });

  it("Enharmonic Substitution keeps Stability, Chord Drift, and the chord's radius true to what sounds", { timeout: 30000 }, async () => {
    const { solve, soundingChord } = await import("./incoming-snap-search.js");
    const { frameAt } = await import("./incoming-snap-settings.js");
    const { monzoChordRadius } = await import("../tuning/adaptive/radius.js");
    let results = 0, substitutions = 0;
    const check = (keys, chord, newPitches, result) => {
      const collection = collectionOf(keys);
      results++;
      if (result.frames) substitutions++;
      const cents = result.steps.map((steps, i) => tuningStepCents(keys.tuning, steps) + frameCentsOf(frameAt(result, i)));
      const played = [...chord.map(entry => entry.hex._incomingSnapCents), ...newPitches];
      // Within Chord Drift plus Interval Deviation of what is played.
      cents.forEach((value, i) => expect(Math.abs(value - played[i])).toBeLessThanOrEqual(14 + 18 + 1e-6));
      if (result.radius != null) {
        const monzos = result.steps.map((steps, i) => stepMonzo(collection, frameAt(result, i), steps));
        expect(result.radius).toBeCloseTo(monzoChordRadius(monzos, "prime"), 9);
      }
      return cents;
    };
    await treeWalk({ incomingSnapAdapt: "new", incomingSnapModCost: 0, incomingSnapHomeward: 0, incomingSnapSubstitute: 2 }, keys => {
      const chord = soundingChord(keys, false);
      if (!chord.length) return;
      // A new note a major third above the lowest held one.
      const pitch = chord[0].hex._incomingSnapCents + 386;
      check(keys, chord, [pitch], solve(keys, chord, [pitch]));
      // All Notes Adapt at 100 % Stability: a placement that keeps it leaves every note on its entry pitch.
      const runtime = keys.inputRuntime;
      keys.inputRuntime = { ...runtime, incomingSnapAdapt: "all", incomingSnapStability: 100, incomingSnapSubstitute: 6 };
      const movable = soundingChord(keys, true);
      const result = solve(keys, movable);
      keys.inputRuntime = runtime;
      const cents = check(keys, movable, [], result);
      if (result.holds) movable.forEach((entry, i) => expect(Math.abs(cents[i] - entry.hex._incomingSnapEntryCents)).toBeLessThan(1e-6));
    });
    expect(results).toBeGreaterThan(500);
    expect(substitutions).toBeGreaterThan(10);
  });

  it("past the search budget, notes of a chord in mixed frames keep their pitches, in All Notes Adapt too", { timeout: 30000 }, async () => {
    const { frameAt, frameOf } = await import("./incoming-snap-settings.js");
    const { solve, soundingChord } = await import("./incoming-snap-search.js");
    let checked = 0;
    await treeWalk({ incomingSnapAdapt: "new", incomingSnapModCost: 0, incomingSnapHomeward: 0, incomingSnapSubstitute: 2 }, keys => {
      const collection = collectionOf(keys);
      const chord = soundingChord(keys, false);
      if (new Set(chord.map(entry => frameOf(collection, entry.hex).key)).size < 2) return;
      // The chord again in octaves up and down: 33 notes, over the search budget.
      const size = keys.tuning.scale.length;
      const big = [];
      for (let octave = -5; big.length < 33; octave++) {
        for (const { hex } of chord) {
          if (big.length >= 33) break;
          big.push({ hex: { ...hex, _incomingSnapSteps: hex._incomingSnapSteps + octave * size,
            _incomingSnapCents: hex._incomingSnapCents + octave * 1200, cents: hex.cents + octave * 1200 }, notePlayed: null, movable: true });
        }
      }
      big.sort((x, y) => x.hex._incomingSnapCents - y.hex._incomingSnapCents);
      const runtime = keys.inputRuntime;
      keys.inputRuntime = { ...runtime, incomingSnapAdapt: "all" };
      const result = solve(keys, big);
      keys.inputRuntime = runtime;
      checked++;
      big.forEach(({ hex }, i) => expect(tuningStepCents(keys.tuning, result.steps[i]) + frameCentsOf(frameAt(result, i))).toBeCloseTo(hex.cents, 6));
    });
    expect(checked).toBeGreaterThan(10);
  });

  it("First Note Pull takes Enharmonic Substitution as any lone note does", async () => {
    const { spellingTier } = await import("../tuning/adaptive/frames.js");
    const tree = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json")).default;
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
    // A narrow pull: near some pitches only keys spelled with many accidentals lie within it.
    const messy = substitute => {
      let count = 0;
      for (let pitch = 0; pitch < 1200; pitch += 0.5) {
        const keys = { ...fakeKeys({ incomingSnapAdapt: "auto", incomingSnapDrift: 14, incomingSnapDeviation: 18, incomingSnapRadius: "prime",
          incomingSnapModDepth: 100, incomingSnapFirstPull: 3, incomingSnapSubstitute: substitute }), tuning };
        const snap = snapIncomingNote(keys, 1, pitch);
        expect(Math.abs(tuningStepCents(tuning, snap.steps) + frameCentsOf(snap.frame) - pitch)).toBeLessThanOrEqual(3 + 1e-6);
        if (spellingTier(stepMonzo(collectionOf(keys), snap.frame, snap.steps)) > 0) count++;
      }
      return count;
    };
    const off = messy(0);
    expect(off).toBeGreaterThan(10);
    expect(messy(6)).toBeLessThan(off / 5);
  });

  it("a substituted new note reports the chord's frame apart from its own", { timeout: 30000 }, async () => {
    let substituted = 0, chords = 0;
    await treeWalk({ incomingSnapModCost: 0, incomingSnapHomeward: 0, incomingSnapSubstitute: 2 }, null, (snap, keys) => {
      if (!snap.chordFrame) return;
      chords++;
      // The chord's frame is the one that settles (the Chord Window shows the same).
      expect(snap.chordFrame.key).toBe(keys._incomingSnapFrame.key);
      if (snap.frame.key !== snap.chordFrame.key) substituted++;
    });
    expect(chords).toBeGreaterThan(200);
    expect(substituted).toBeGreaterThan(0);
  });

  it("New Notes Adapt: held notes in frames no one frame holds stay put, and new notes fit what they sound", { timeout: 30000 }, async () => {
    const { frameAt, frameOf } = await import("./incoming-snap-settings.js");
    const { solve, soundingChord } = await import("./incoming-snap-search.js");
    let mixed = 0;
    await treeWalk({ incomingSnapAdapt: "new", incomingSnapModCost: 0, incomingSnapHomeward: 0, incomingSnapSubstitute: 2 }, keys => {
      const collection = collectionOf(keys);
      const chord = soundingChord(keys, false);
      if (new Set(chord.map(entry => frameOf(collection, entry.hex).key)).size < 2) return;
      // A new note a fifth above the lowest held one.
      const pitch = chord[0].hex._incomingSnapCents + 702;
      const result = solve(keys, chord, [pitch]);
      const sounds = result.steps.map((steps, i) => tuningStepCents(keys.tuning, steps) + frameCentsOf(frameAt(result, i)));
      // Held notes keep the pitch they sound.
      chord.forEach((entry, i) => expect(sounds[i]).toBeCloseTo(entry.hex.cents, 6));
      expect(Math.abs(sounds.at(-1) - pitch)).toBeLessThanOrEqual(14 + 18 + 1e-6);
      if (!chord.some((entry, i) => frameAt(result, i).key !== result.frame.key)) return;
      mixed++;
      // Scored as in any frame: the radius plus Modulation Cost times the frame's.
      const runtime = keys.inputRuntime;
      keys.inputRuntime = { ...runtime, incomingSnapModCost: 1 };
      const costed = solve(keys, chord, [pitch]);
      keys.inputRuntime = runtime;
      if (chord.some((entry, i) => frameAt(costed, i).key !== costed.frame.key)) {
        expect(costed.score).toBeCloseTo((costed.radius ?? Infinity) + costed.frame.radius, 9);
      }
    });
    expect(mixed).toBeGreaterThan(0);
  });

  it("the pull home only tries frames simpler than the chord's", { timeout: 30000 }, async () => {
    const { solve, soundingChord } = await import("./incoming-snap-search.js");
    let checked = 0;
    await treeWalk({ incomingSnapHomeward: 27.3 }, keys => {
      const current = keys._incomingSnapFrame;
      if (!current || current.index === 0) return;
      const result = solve(keys, soundingChord(keys, true), [], { hold: 27.3, simplerThan: current });
      if (result) expect(result.frame.radius).toBeLessThan(current.radius);
      checked++;
    });
    expect(checked).toBeGreaterThan(0);
  });

  it("First Note Pull puts a phrase's first note on the simplest pitch near it, in a frame if need be; exact input and lone notes after a chord are left alone", async () => {
    const tree = (await import("../../hexatone_tab/preset-tunings/odd-partial-pitch-class-sets/81-47-limit-256-sabat-the-tree.json")).default;
    const tuning = normalizeWorkspaceForKeys(createScaleWorkspace(tree));
    const names = ["1/1", ...tree.scale];
    const keysWith = runtime => ({ ...fakeKeys({ incomingSnapAdapt: "auto", incomingSnapDrift: 14, incomingSnapDeviation: 18,
      incomingSnapRadius: "prime", incomingSnapModDepth: 100, incomingSnapModCost: 1, ...runtime }), tuning });
    const first = (runtime, pitch) => {
      const snap = snapIncomingNote(keysWith(runtime), 60, pitch);
      return { name: names[((snap.steps % 81) + 81) % 81], home: (snap.frame?.index ?? 0) === 0, frame: snap.frame,
        cents: tuningStepCents(tuning, snap.steps) + frameCentsOf(snap.frame) };
    };
    // 12edo E, B, and A.
    expect(first({}, 400).name).toBe("161/128");
    expect(first({ incomingSnapFirstPull: 14 }, 400)).toMatchObject({ name: "5/4", home: true });
    // 12edo F: The Tree has no 4/3 at home (171/128, +1.4¢); a frame sounds it.
    const f = first({ incomingSnapFirstPull: 14 }, 500);
    expect(f.home).toBe(false);
    expect(f.cents).toBeCloseTo(1200 * Math.log2(4 / 3), 6);
    // Modulation Depth 0: home only.
    expect(first({ incomingSnapFirstPull: 14, incomingSnapModDepth: 0 }, 500)).toMatchObject({ name: "43/32", home: true });
    expect(first({ incomingSnapFirstPull: 14 }, 1100).name).toBe("15/8");
    expect(first({ incomingSnapFirstPull: 14 }, 900).name).toBe("27/16");
    // Never wider than Chord Drift: at 10¢ B cannot reach 15/8 (11.7¢ away); it takes 17/9 (+1¢) in a frame.
    const b = first({ incomingSnapFirstPull: 14, incomingSnapDrift: 10 }, 1100);
    expect(b.cents).toBeCloseTo(1200 * Math.log2(17 / 9), 6);
    // Exact input keeps its key.
    expect(first({ incomingSnapFirstPull: 14 }, tuningStepCents(tuning, names.indexOf("161/128"))).name).toBe("161/128");
    // Repeated single notes, however close together, get the same pitch.
    const keys = keysWith({ incomingSnapFirstPull: 14 });
    const repeated = [];
    for (let i = 0; i < 4; i++) {
      const snap = snapIncomingNote(keys, 60, 500);
      snap.settle?.();
      keys._incomingSnapReleasedAt = Date.now();
      repeated.push(tuningStepCents(tuning, snap.steps) + frameCentsOf(snap.frame));
    }
    repeated.forEach(value => expect(value).toBeCloseTo(1200 * Math.log2(4 / 3), 6));
    // After a chord of the phrase, a lone note follows it: First Note Pull does not apply.
    const home = collectionOf(keys).home;
    const withChord = runtime => {
      const k = keysWith(runtime);
      k._incomingSnapLastChord = { collection: collectionOf(k), notes: [{ steps: 0, frame: home }, { steps: names.indexOf("171/128"), frame: home }] };
      k._incomingSnapPhraseChord = true;
      const snap = snapIncomingNote(k, 60, 400);
      return tuningStepCents(tuning, snap.steps) + frameCentsOf(snap.frame);
    };
    expect(withChord({ incomingSnapFirstPull: 14 })).toBe(withChord({}));
  });

  it("a chord at Modulation Depth 0 replaces the last chord, so an older one does not return with frames", () => {
    const keys = fakeKeys({ incomingSnapModDepth: 100, incomingSnapModCost: 1 });
    play(keys, [200, 600, 900]);
    followIncomingDriftChange(keys, { ...keys.inputRuntime, incomingSnapModDepth: 0 });
    expect(keys._incomingSnapLastChord).not.toBeNull();
    keys.inputRuntime = { ...keys.inputRuntime, incomingSnapModDepth: 0 };
    keys._incomingSnapFrame = null;
    snapIncomingNote(keys, 70, 400).settle?.();
    keys.state.activeMidi.clear();
    play(keys, [0, 400]);
    const snap = snapIncomingNote(keys, 72, 700);
    snap.settle?.();
    expect(keys._incomingSnapLastChord).toBeNull();
  });

  it("First Note Pull takes a key within its window over a simpler one outside it", () => {
    // 15¢ above 1/1: 1/1 lies outside a 14¢ window, 81/80 (in a frame) 6.5¢ away.
    const keys = { ...fakeKeys({ incomingSnapAdapt: "auto", incomingSnapDrift: 14, incomingSnapModDepth: 100,
      incomingSnapFirstPull: 14 }) };
    const snap = snapIncomingNote(keys, 60, 15);
    const sounding = stepCents(snap.steps) + frameCentsOf(snap.frame);
    expect(Math.abs(sounding - 15)).toBeLessThanOrEqual(14);
    expect(sounding).toBeCloseTo(1200 * Math.log2(81 / 80), 6);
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
