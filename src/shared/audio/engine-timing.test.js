import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clampTimingOffset,
  engineTimingDelays,
  engineTimingId,
  formatTimingOffset,
  resetEngineTimingOffsetsForTests,
  setEngineTimingOffsets,
  timingSpreadMs,
} from "./engine-timing.js";
import { create_composite_synth } from "./composite/index.js";
import { normalizeUserSound } from "../persistence/user-sounds.js";
import { readSoundFileSettings, toUserSoundFile } from "../persistence/user-sound-format.js";

afterEach(() => {
  resetEngineTimingOffsetsForTests();
  vi.restoreAllMocks();
});

const sample = { family: "sample" };
const dsf = { family: "dsf", audioBackend: "dsf" };
const fluid = { family: "mpe", audioBackend: "fluidsynth" };
const supersonic = { family: "osc", audioBackend: "supersonic" };
const mts = { family: "mts" };

describe("engine timing", () => {
  it("identifies each engine's offset", () => {
    expect([sample, dsf, fluid, supersonic, mts, { family: "osc" }, { family: "mono" }, {}].map(engineTimingId))
      .toEqual(["samples", "dsf", "fluidsynth", "supercollider", "midi", "supercollider", "midi", null]);
  });

  it("clamps to tenth-millisecond steps and formats with a sign", () => {
    expect(clampTimingOffset(12.26)).toBe(12.3);
    expect(clampTimingOffset(0.1 + 0.2)).toBe(0.3);
    expect(clampTimingOffset(-80)).toBe(-50);
    expect(clampTimingOffset("x")).toBe(0);
    expect(formatTimingOffset(5)).toBe("+5.0 ms");
    expect(formatTimingOffset(-2.5)).toBe("-2.5 ms");
    expect(formatTimingOffset(0)).toBe("0.0 ms");
    expect(formatTimingOffset(0, true)).toBe("Off");
  });

  it("delays relative to the earliest engine playing the note", () => {
    expect(engineTimingDelays([sample, dsf])).toBeNull();
    setEngineTimingOffsets({ timing_offset_samples: -5, timing_offset_dsf: 10, timing_offset_midi: 0 });
    expect(engineTimingDelays([sample, dsf, mts])).toEqual([0, 15, 5]);
    expect(engineTimingDelays([dsf])).toBeNull();
    expect(engineTimingDelays([dsf, fluid])).toEqual([10, 0]);
    expect(timingSpreadMs({ timing_offset_samples: -5, timing_offset_dsf: 10 }, ["samples", "dsf"])).toBe(15);
  });
});

describe("composite timing", () => {
  const child = synth => ({
    ...synth,
    hex: null,
    makeHex() {
      this.hex = { coords: [0, 0], cents: 0, noteOn: vi.fn(), noteOff: vi.fn() };
      return this.hex;
    },
  });

  it("shifts attacks and releases from now for live input, and leaves unshifted notes alone", () => {
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const a = child(sample);
    const b = child(dsf);
    const composite = create_composite_synth([a, b]);
    let hex = composite.makeHex([0, 0], 0);
    hex.noteOn(990);
    expect(a.hex.noteOn).toHaveBeenCalledWith(990);
    expect(b.hex.noteOn).toHaveBeenCalledWith(990);

    setEngineTimingOffsets({ timing_offset_samples: 0, timing_offset_dsf: 8 });
    hex = composite.makeHex([0, 0], 0);
    hex.noteOn(990);
    expect(a.hex.noteOn).toHaveBeenCalledWith(990);
    expect(b.hex.noteOn).toHaveBeenCalledWith(1008);
    hex.noteOff(0);
    expect(a.hex.noteOff).toHaveBeenCalledWith(0);
    expect(b.hex.noteOff).toHaveBeenCalledWith(0, 1008);
  });

  it("adds the delay to future sequencer timestamps", () => {
    vi.spyOn(performance, "now").mockReturnValue(1000);
    setEngineTimingOffsets({ timing_offset_samples: 4, timing_offset_dsf: 0 });
    const a = child(sample);
    const b = child(dsf);
    const hex = create_composite_synth([a, b]).makeHex([0, 0], 0);
    hex.noteOn(1050);
    expect(a.hex.noteOn).toHaveBeenCalledWith(1054);
    expect(b.hex.noteOn).toHaveBeenCalledWith(1050);
    hex.noteOff(0, 1200);
    expect(a.hex.noteOff).toHaveBeenCalledWith(0, 1204);
    expect(b.hex.noteOff).toHaveBeenCalledWith(0, 1200);
  });
});

describe("User Sound timing", () => {
  it("round-trips the built-in engines' offsets through sound files", () => {
    const sound = normalizeUserSound({
      format: "hexatone-user-sound", version: 1, name: "Aligned",
      settings: { timing_offset_samples: 3.5, timing_offset_fluidsynth: -120 },
    });
    expect(sound.settings.timing_offset_samples).toBe(3.5);
    expect(sound.settings.timing_offset_fluidsynth).toBe(-50);
    expect(sound.settings.timing_offset_dsf).toBe(0);
    expect(sound.settings).not.toHaveProperty("timing_offset_midi");
    const file = toUserSoundFile(sound);
    expect(file.settings.timingOffsetInternalMs).toBe(3.5);
    expect(readSoundFileSettings(file.settings).timing_offset_fluidsynth).toBe(-50);
  });
});
