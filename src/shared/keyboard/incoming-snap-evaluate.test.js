import { describe, expect, it } from "vitest";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { better, evaluator } from "./incoming-snap-evaluate.js";

// 12-tone 5-limit JI on 1/1.
const ji12 = normalizeWorkspaceForKeys(createScaleWorkspace({
  scale: ["16/15", "9/8", "6/5", "5/4", "4/3", "45/32", "3/2", "8/5", "5/3", "9/5", "15/8", "2/1"],
  equivSteps: 12,
}));
const cents = step => Math.floor(step / 12) * 1200 + ji12.scale[((step % 12) + 12) % 12];
const keysWith = runtime => ({ tuning: ji12, inputRuntime: { incomingSnapAdapt: "all", incomingSnapRadius: "harmonic",
  incomingSnapProtect: "quarter", incomingSnapDeviation: 15, ...runtime } });
const note = (steps, played = cents(steps), movable = true) => ({ movable,
  hex: { _incomingSnapSteps: steps, _incomingSnapCents: played, _incomingSnapEntryCents: cents(steps) } });

describe("incoming Snap evaluator", () => {
  it("ranks excess first, then the hold, then the score (none counts as worst)", () => {
    expect(better({ excess: 0, holds: false, score: 9 }, { excess: 1, holds: true, score: 1 })).toBe(true);
    expect(better({ excess: 0, holds: true, score: 9 }, { excess: 0, holds: false, score: 1 })).toBe(true);
    expect(better({ excess: 0, holds: true, score: 1 }, { excess: 0, holds: true, score: 2 })).toBe(true);
    expect(better({ excess: 0, holds: true, score: 1 }, { excess: 0, holds: true })).toBe(true);
    expect(better({ excess: 0, holds: true }, { excess: 0, holds: true, score: 1 })).toBe(false);
  });

  it("measures a chord as it sounds: radius, excess, Stability's hold, and the score", () => {
    const keys = keysWith({ incomingSnapStability: 100 });
    // C E G played; E moved to 6/5 breaks 100 % Stability and the 5/4.
    const chord = [note(0), note(4), note(7)];
    const ev = evaluator(keys, null, chord, [], { cost: 1 });
    const triad = ev.evaluate({ steps: [0, 4, 7], frame: null });
    expect(triad.holds).toBe(true);
    expect(triad.excess).toBe(0);
    expect(triad.radius).toBeCloseTo((Math.log2(4) + Math.log2(5) + Math.log2(6)) / 3, 9);
    expect(triad.score).toBeCloseTo(triad.radius, 9);
    const minor = ev.evaluate({ steps: [0, 3, 7], frame: null });
    expect(minor.holds).toBe(false);
    expect(minor.excess).toBeGreaterThan(0);
    expect(better(triad, minor)).toBe(true);
  });

  it("keepsLimits: a move may not break the anchor, Interval Deviation, or the order, or worsen them", () => {
    const keys = keysWith({ incomingSnapStability: 50 });
    const ev = evaluator(keys, null, [note(0), note(4)], [cents(7)]);
    const original = [cents(0), cents(4), cents(7)];
    const move = (i, value) => { const next = [...original]; next[i] = value; return ev.keepsLimits(i, next, original); };
    // Within 33¢ of its entry pitch and 15¢ of the others' moves.
    expect(move(1, cents(4) + 10)).toBe(true);
    expect(move(1, cents(4) + 20)).toBe(false);
    // The new note has no anchor; a 20¢ move breaks Interval Deviation all the same.
    expect(move(2, cents(7) + 14)).toBe(true);
    expect(move(2, cents(7) + 20)).toBe(false);
    // Crossing a neighbour is never allowed.
    const tight = evaluator(keysWith({ incomingSnapDeviation: 66 }), null, [note(0, 0), note(0, 10)], []);
    expect(tight.keepsLimits(1, [0, -5], [0, 10])).toBe(false);
  });
});
