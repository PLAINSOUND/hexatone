import { describe, expect, it, vi } from "vitest";
import { audioAttackAllowed, audioAttackBlocks, blockAudioAttacks, allowAudioAttacks } from "./attack-gate.js";

describe("audio attack gate", () => {
  it("blocks attacks while a running clock is frozen", () => {
    const clock = vi.spyOn(performance, "now");
    try {
      const context = { state: "running", currentTime: 10 };
      clock.mockReturnValue(0);
      expect(audioAttackAllowed(context)).toBe(true);
      clock.mockReturnValue(251);
      expect(audioAttackAllowed(context)).toBe(false);
      clock.mockReturnValue(5000);
      expect(audioAttackAllowed(context)).toBe(false);
      allowAudioAttacks(context);
      expect(audioAttackAllowed(context)).toBe(true);
    } finally { clock.mockRestore(); }
  });

  it("reopens a stalled context once its clock runs again", () => {
    const clock = vi.spyOn(performance, "now");
    try {
      const context = { state: "running", currentTime: 10 };
      clock.mockReturnValue(0);
      expect(audioAttackAllowed(context)).toBe(true);
      clock.mockReturnValue(300);
      expect(audioAttackAllowed(context)).toBe(false);
      // The clock moves, but not yet by enough to prove rendering resumed.
      context.currentTime = 10.01;
      expect(audioAttackAllowed(context)).toBe(false);
      context.currentTime = 11;
      expect(audioAttackAllowed(context)).toBe(true);
      expect(audioAttackBlocks(context)).toEqual([]);
    } finally { clock.mockRestore(); }
  });

  it("reopens after a note met a suspension that has since ended", () => {
    const context = { state: "running", currentTime: 4 };
    expect(audioAttackAllowed(context)).toBe(true);
    context.state = "suspended";
    expect(audioAttackAllowed(context)).toBe(false);
    context.state = "running";
    expect(audioAttackAllowed(context)).toBe(false);
    context.currentTime = 4.2;
    expect(audioAttackAllowed(context)).toBe(true);
  });

  it("does not reopen merely because an interrupted context reports running", () => {
    const context = { state: "running" };
    expect(audioAttackAllowed(context)).toBe(true);
    context.state = "interrupted";
    expect(audioAttackAllowed(context)).toBe(false);
    context.state = "running";
    expect(audioAttackAllowed(context)).toBe(false);
    allowAudioAttacks(context);
    expect(audioAttackAllowed(context)).toBe(true);
  });

  it("keeps an owner's block until that owner allows it, whatever the clock does", () => {
    const context = { state: "running", currentTime: 1 };
    blockAudioAttacks(context);
    blockAudioAttacks(context, "watchdog");
    context.currentTime = 9;
    expect(audioAttackAllowed(context)).toBe(false);
    allowAudioAttacks(context, "watchdog");
    expect(audioAttackBlocks(context)).toEqual(["recovery"]);
    expect(audioAttackAllowed(context)).toBe(false);
    allowAudioAttacks(context, "recovery");
    expect(audioAttackAllowed(context)).toBe(true);
  });

  it("does not block an initial autoplay suspension", () => {
    const context = { state: "suspended", currentTime: 0 };
    expect(audioAttackAllowed(context)).toBe(false);
    context.state = "running";
    expect(audioAttackAllowed(context)).toBe(true);
  });

  it("latches blocks independently for each context", () => {
    const context = { state: "running" };
    blockAudioAttacks(context);
    expect(audioAttackAllowed(context)).toBe(false);
    expect(audioAttackAllowed({ state: "running" })).toBe(true);
  });
});
