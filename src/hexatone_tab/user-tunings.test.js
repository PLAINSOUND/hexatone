import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./preset-tunings/index.js", () => ({
  findPresetTuningByName: vi.fn((name) =>
    name === "Pauline Oliveros: Heart of Tones"
      ? { name: "Pauline Oliveros: Heart of Tones", scale: ["1.", "2."] }
      : null,
  ),
  isPresetTuningName: vi.fn((name) => name === "Pauline Oliveros: Heart of Tones"),
}));
import {
  USER_TUNINGS_STORAGE_KEY,
  clearUserTunings,
  deleteUserTuning,
  loadUserTunings,
  parseTuningFile,
  saveUserTunings,
  uniqueTuningName,
  upsertUserTuning,
} from "./user-tunings.js";
import { tuningExportFile } from "./tuning-record.js";

describe("user tunings store", () => {
  beforeEach(() => {
    localStorage.removeItem(USER_TUNINGS_STORAGE_KEY);
  });

  it("loads and normalizes stored user tunings", () => {
    localStorage.setItem(
      USER_TUNINGS_STORAGE_KEY,
      JSON.stringify([
        {
          name: "Alpha",
          scale: ["100.", "1200."],
          auto_colors: true,
        },
        {
          name: "",
          scale: ["200."],
        },
      ]),
    );

    expect(loadUserTunings()).toEqual([
      expect.objectContaining({
        name: "Alpha",
        scale: ["100.", "1200."],
        key_colors_mode: "auto",
      }),
    ]);
  });

  it("upserts and deletes canonical tuning records", () => {
    let next = upsertUserTuning(
      {
        name: "Alpha",
        scale: ["100.", "1200."],
        modulation_library: [{ sourceDegree: 5, targetDegree: 7 }],
      },
      [],
    );

    expect(next).toEqual([
      expect.objectContaining({
        name: "Alpha",
        modulation_library: [
          {
            sourceDegree: 5,
            targetDegree: 7,
            count: 0,
            strategy: "retune_surface_to_source",
          },
        ],
      }),
    ]);

    next = upsertUserTuning(
      {
        name: "Alpha",
        scale: ["200.", "1200."],
      },
      next,
    );

    expect(next).toEqual([
      expect.objectContaining({
        name: "Alpha",
        scale: ["200.", "1200."],
      }),
    ]);

    expect(deleteUserTuning("Alpha", next)).toEqual([]);
  });

  it("generates a unique name against user and built-in tunings", () => {
    saveUserTunings([
      { name: "User Tuning", scale: ["100."] },
      { name: "User Tuning 2", scale: ["100."] },
      { name: "Pauline Oliveros: Heart of Tones 2", scale: ["100."] },
    ]);

    expect(uniqueTuningName("User Tuning")).toBe("User Tuning 3");
    expect(uniqueTuningName("User Tuning 2")).toBe("User Tuning 3");
    expect(uniqueTuningName("Pauline Oliveros: Heart of Tones")).toBe(
      "Pauline Oliveros: Heart of Tones 3",
    );
  });

  it("parses canonical tuning json payloads", () => {
    expect(
      parseTuningFile(
        JSON.stringify({
          name: "JSON tuning",
          scale: ["100.", "1200."],
          lumatone_anchor_note: 12,
          lumatone_anchor_channel: 2,
        }),
        "json-tuning.json",
      ).records,
    ).toEqual([
      expect.objectContaining({
        name: "JSON tuning",
        lumatone_anchor_note: 12,
        lumatone_anchor_channel: 2,
      }),
    ]);
  });

  it("clears the user tuning library", () => {
    saveUserTunings([{ name: "Alpha", scale: ["100."] }]);
    expect(clearUserTunings()).toEqual([]);
    expect(loadUserTunings()).toEqual([]);
  });
});

describe("tuning filters in tuning files", () => {
  it("exports a tuning's filters and reads them back on import", () => {
    const degree_filters = [{ name: "Triad", degrees: [0, 4, 7] }, { name: "Fifth", degrees: [0, 7] }];
    const { json } = tuningExportFile({ name: "Twelve", scale: ["100.", "200.", "2/1"], degree_filters }, []);
    expect(JSON.parse(json).degree_filters).toEqual(degree_filters);
    const [imported] = parseTuningFile(json, "twelve.json").records;
    expect(imported.degree_filters).toEqual(degree_filters);
  });
});

it("keeps the parsed tuning library until its stored text changes", async () => {
  const { cachedUserTunings, saveUserTunings, USER_TUNINGS_STORAGE_KEY } = await import("./user-tunings.js");
  localStorage.clear();
  expect(cachedUserTunings()).toEqual([]);
  const record = { name: "Cache Test", scale: ["9/8", "5/4", "2/1"], equivSteps: 3 };
  saveUserTunings([record]);
  const first = cachedUserTunings();
  expect(first.map(t => t.name)).toEqual(["Cache Test"]);
  expect(cachedUserTunings()).toBe(first);
  localStorage.setItem(USER_TUNINGS_STORAGE_KEY, "[]"); // a direct write is seen
  expect(cachedUserTunings()).toEqual([]);
});
