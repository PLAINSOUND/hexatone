import { describe, expect, it, vi } from "vitest";
import {
  getOutputTransaction,
  outputAudioTime,
  outputTimestamp,
  withOutputTransaction,
} from "./output-transaction.js";
describe("synchronous output transactions", () => {
  it("shares clocks through nested chord operations and flushes even when output throws", () => {
    let clock = 1;
    let flushed = false;
    const context = {
      get currentTime() {
        return clock++;
      },
    };
    expect(() =>
      withOutputTransaction(() => {
        const timestamp = outputTimestamp();
        expect(outputAudioTime(context)).toBe(1);
        getOutputTransaction().finalizers.set("recovery", () => {
          flushed = true;
        });
        withOutputTransaction(() => {
          expect(outputAudioTime(context)).toBe(1);
          expect(outputTimestamp()).toBe(timestamp);
        });
        expect(flushed).toBe(false);
        throw new Error("output failure");
      }),
    ).toThrow("output failure");
    expect(flushed).toBe(true);
    expect(getOutputTransaction()).toBeNull();
    expect(outputAudioTime(context)).toBe(2);
  });
});

describe("output transaction failure isolation", () => {
  it("flushes every output even when one output's flush throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const flushed = vi.fn();
    withOutputTransaction(() => {
      getOutputTransaction().finalizers.set("broken", () => { throw new Error("port disconnected"); });
      getOutputTransaction().finalizers.set("healthy", flushed);
    });
    expect(flushed).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
