/**
 * Tests for src/settings/scale/parse-scale.js
 *
 * Covers: parseScale, scalaToCents, scalaToLabels, parsedScaleToLabels,
 *         normaliseDegree, settingsToAbletonScala, fileToPreset
 */

import {
  parseScale,
  scalaToCents,
  scalaToLabels,
  parsedScaleToLabels,
  normaliseDegree,
  parseScalaInterval,
  settingsToAbletonScala,
  settingsToKbm,
  hasNegativeScalaExportValues,
  deriveImportedLayoutSteps,
  fileToPreset,
  settingsToPlainScala,
} from "./parse-scale.js";
import { tuningExportFile } from "../../hexatone_tab/tuning-record.js";

// The export used by both User Tunings and the Scala panel.
const exportTuningJson = (settings, extra = {}) =>
  tuningExportFile({ ...settings, ...extra }, extra.modulation_library).json;

// ── scalaToCents ──────────────────────────────────────────────────────────────

describe("scalaToCents", () => {
  it("converts a pure fifth ratio 3/2 to ~701.955 cents", () => {
    expect(scalaToCents("3/2")).toBeCloseTo(701.955, 2);
  });

  it("converts an octave ratio 2/1 to 1200 cents", () => {
    expect(scalaToCents("2/1")).toBeCloseTo(1200, 5);
  });

  it("converts a unison ratio 1/1 to 0 cents", () => {
    expect(scalaToCents("1/1")).toBeCloseTo(0, 5);
  });

  it("converts a decimal cents string directly", () => {
    expect(scalaToCents("701.955")).toBeCloseTo(701.955, 3);
  });

  it("converts 0.0 cents to 0", () => {
    expect(scalaToCents("0.0")).toBe(0);
  });

  it('converts bare "0" to 0 cents', () => {
    expect(scalaToCents("0")).toBe(0);
  });

  it("converts 7\\12 EDO step to ~700 cents", () => {
    expect(scalaToCents("7\\12")).toBeCloseTo(700, 5);
  });

  it("converts 1\\12 EDO step to 100 cents", () => {
    expect(scalaToCents("1\\12")).toBeCloseTo(100, 5);
  });

  it("converts 31 EDO step 18\\31 to ~696.77 cents", () => {
    expect(scalaToCents("18\\31")).toBeCloseTo(696.774, 2);
  });

  it("converts a plain integer 3 as implicit ratio 3/1", () => {
    expect(scalaToCents("3")).toBeCloseTo(scalaToCents("3/1"), 5);
  });

  it("converts numeric value directly when passed as number", () => {
    expect(scalaToCents(1.5)).toBeCloseTo(701.955, 2);
  });

  it("returns NaN for missing or empty input instead of throwing", () => {
    expect(scalaToCents(undefined)).toBeNaN();
    expect(scalaToCents("")).toBeNaN();
  });
});

// ── scalaToLabels ─────────────────────────────────────────────────────────────

describe("scalaToLabels", () => {
  it("returns short ratios as-is", () => {
    expect(scalaToLabels("3/2")).toBe("3/2");
    expect(scalaToLabels("2/1")).toBe("2/1");
  });

  it("converts long ratios to rounded cents string", () => {
    // 128/125 is 6 chars — short enough to keep
    expect(scalaToLabels("128/125")).toBe("128/125");
    // 1024/729 is 8 chars — too long, convert to cents
    expect(scalaToLabels("1024/729")).toMatch(/^\s*\d+\.$/);
  });

  it("converts EDO steps to rounded cents string", () => {
    expect(scalaToLabels("7\\12")).toBe(" 700.");
    expect(scalaToLabels("1\\12")).toBe(" 100.");
  });

  it("converts decimal cents to rounded cents string", () => {
    expect(scalaToLabels("701.955")).toBe(" 702.");
    expect(scalaToLabels("100.0")).toBe(" 100.");
  });

  it("converts plain integers to ratio form", () => {
    expect(scalaToLabels("3")).toBe("3/1");
    expect(scalaToLabels("2")).toBe("2/1");
  });

  it("returns an empty label for missing input instead of throwing", () => {
    expect(scalaToLabels(undefined)).toBe("");
    expect(scalaToLabels("")).toBe("");
  });
});

// ── parsedScaleToLabels ───────────────────────────────────────────────────────

describe("parsedScaleToLabels", () => {
  it("maps each scale degree to a label", () => {
    const result = parsedScaleToLabels(["9/8", "5/4", "3/2", "2/1"]);
    expect(result).toHaveLength(4);
    expect(result[0]).toBe("9/8");
    expect(result[2]).toBe("3/2");
  });

  it("returns an array, not undefined", () => {
    expect(Array.isArray(parsedScaleToLabels(["2/1"]))).toBe(true);
  });
});

// ── normaliseDegree ───────────────────────────────────────────────────────────

describe("normaliseDegree", () => {
  it("returns ratios unchanged", () => {
    expect(normaliseDegree("3/2")).toBe("3/2");
  });

  it("returns decimal cents unchanged", () => {
    expect(normaliseDegree("701.955")).toBe("701.955");
  });

  it("adds one trailing zero to decimal cents ending with a point", () => {
    expect(normaliseDegree("2300.")).toBe("2300.0");
    expect(normaliseDegree("0.")).toBe("0.0");
  });

  it("converts EDO step to cents string", () => {
    expect(normaliseDegree("7\\12")).toMatch(/^700\.0*/);
  });

  it("converts plain integer to ratio", () => {
    expect(normaliseDegree("3")).toBe("3/1");
  });

  it("handles falsy input gracefully", () => {
    expect(normaliseDegree(null)).toBe("0.");
    expect(normaliseDegree("")).toBe("0.");
    expect(normaliseDegree(undefined)).toBe("0.");
  });

  it('canonicalises bare "0" to "0."', () => {
    expect(normaliseDegree("0")).toBe("0.");
  });
});

describe("parseScalaInterval", () => {
  it('accepts bare "0" as a valid zero-degree entry', () => {
    expect(parseScalaInterval("0", "degree")).toEqual({ cents: 0, valid: true, error: null });
  });
});

describe("hasNegativeScalaExportValues", () => {
  it("returns true when the raw scale contains a negative export degree", () => {
    expect(
      hasNegativeScalaExportValues({
        scale: ["0.0", "-100.", "2/1"],
        equivInterval: 2,
      }),
    ).toBe(true);
  });

  it("returns false for non-negative export degrees", () => {
    expect(
      hasNegativeScalaExportValues({
        scale: ["0.0", "3\\7", "2/1"],
        equivInterval: 2,
      }),
    ).toBe(false);
  });
});

describe("deriveImportedLayoutSteps", () => {
  it("guesses a Wicki-Hayden style 12-tone layout", () => {
    expect(deriveImportedLayoutSteps(12)).toEqual({ rSteps: 2, drSteps: 1 });
  });

  it("guesses a compact Bosanquet-like 19-tone layout", () => {
    expect(deriveImportedLayoutSteps(19)).toEqual({ rSteps: 3, drSteps: 2 });
  });

  it("keeps 17-tone imports on a compact six-column octave", () => {
    expect(deriveImportedLayoutSteps(17)).toEqual({ rSteps: 3, drSteps: 1 });
  });

  it("keeps 22-tone imports conservative on the down-right axis", () => {
    expect(deriveImportedLayoutSteps(22)).toEqual({ rSteps: 4, drSteps: 1 });
  });

  it("matches common 31-tone imported layouts", () => {
    expect(deriveImportedLayoutSteps(31)).toEqual({ rSteps: 5, drSteps: 3 });
  });

  it("matches common 36-tone imported layouts", () => {
    expect(deriveImportedLayoutSteps(36)).toEqual({ rSteps: 6, drSteps: 5 });
  });

  it("keeps 41-tone imports on the lower diatonic half split", () => {
    expect(deriveImportedLayoutSteps(41)).toEqual({ rSteps: 7, drSteps: 3 });
  });

  it("keeps 53-tone imports on the lower diatonic half split", () => {
    expect(deriveImportedLayoutSteps(53)).toEqual({ rSteps: 9, drSteps: 4 });
  });

  it("keeps 55-tone imports on the upper diatonic half split", () => {
    expect(deriveImportedLayoutSteps(55)).toEqual({ rSteps: 9, drSteps: 5 });
  });

  it("matches common 53-tone imported layouts", () => {
    expect(deriveImportedLayoutSteps(53)).toEqual({ rSteps: 9, drSteps: 4 });
  });
});

// ── parseScale ────────────────────────────────────────────────────────────────

const SCALE_12EDO = `! 12edo.scl
!
12-tone equal temperament
12
!
 100.
 200.
 300.
 400.
 500.
 600.
 700.
 800.
 900.
 1000.
 1100.
 1200.`.trimEnd();

const SCALE_JUST = `! just.scl
!
5-limit just intonation
5
!
 9/8
 5/4
 4/3
 3/2
 2/1`.trimEnd();

const SCALE_WITH_NAMES_COLORS = `! named.scl
!
Scale with names and colors
3
!
 386.314 C #ffffff
 701.955 G #ff0000
 1200.   A #0000ff
`;

const SCALE_HEXATONE = `! mytuning.ascl
!
! HEXATONE_REFERENCE_PITCH 9 440
! HEXATONE_midiin_anchor_note 60
! HEXATONE_NOTE_NAMES C, D, E
! HEXATONE_NOTE_COLORS #ffffff, #dddddd, #bbbbbb
!
My tuning
3
!
 9/8
 5/4
 2/1
`;

const SCALE_43_DESCRIPTIONLESS = `! 43-MT-1/5-Comma
!
! 43-tone scale in extended 1/5 Syntonic Comma meantone.
43
!
28.1551
55.4211
83.5762
111.731
139.886
167.152
195.307
223.463
250.729
278.884
307.039
335.194
362.46
390.615
418.77
446.925
474.191
502.346
530.501
557.767
585.922
614.078
642.233
669.499
697.654
725.809
753.075
781.23
809.385
837.54
864.806
892.961
921.116
949.271
976.537
1004.69
1032.85
1060.11
1088.27
1116.42
1144.58
1171.84
2/1`;

describe("parseScale — 12edo", () => {
  const result = parseScale(SCALE_12EDO);

  it("parses the filename", () => {
    expect(result.filename).toBe("12edo");
  });

  it("parses the description", () => {
    expect(result.description).toBe("12-tone equal temperament");
  });

  it("parses equivSteps", () => {
    expect(result.equivSteps).toBe(12);
  });

  it("parses 12 scale degrees", () => {
    expect(result.scale).toHaveLength(12);
  });

  it("first degree is 100.", () => {
    expect(result.scale[0]).toBe("100.");
  });

  it("last degree is 1200.", () => {
    expect(result.scale[11]).toBe("1200.");
  });

  it("has no errors", () => {
    expect(result.errors).toHaveLength(0);
  });
});

describe("parseScale — just intonation ratios", () => {
  const result = parseScale(SCALE_JUST);

  it("parses 5 degrees", () => {
    expect(result.scale).toHaveLength(5);
  });

  it("parses ratio strings correctly", () => {
    expect(result.scale[0]).toBe("9/8");
    expect(result.scale[4]).toBe("2/1");
  });

  it("has no errors", () => {
    expect(result.errors).toHaveLength(0);
  });
});

describe("parseScale — inline names and colors", () => {
  const result = parseScale(SCALE_WITH_NAMES_COLORS);

  it("parses labels", () => {
    expect(result.labels[0]).toBe("C");
    expect(result.labels[1]).toBe("G");
  });

  it("parses colors", () => {
    expect(result.colors[0]).toBe("#ffffff");
    expect(result.colors[1]).toBe("#ff0000");
    expect(result.colors[2]).toBe("#0000ff");
  });
});

describe("parseScale — HEXATONE metadata", () => {
  const result = parseScale(SCALE_HEXATONE);

  it("parses HEXATONE_REFERENCE_PITCH", () => {
    expect(result.hexatone_reference_degree).toBe(9);
    expect(result.hexatone_fundamental).toBe(440);
  });

  it("parses HEXATONE_midiin_anchor_note", () => {
    expect(result.hexatone_midiin_anchor_note).toBe(60);
  });

  it("parses HEXATONE_NOTE_NAMES", () => {
    expect(result.hexatone_note_names).toEqual(["C", "D", "E"]);
  });

  it("parses HEXATONE_NOTE_COLORS", () => {
    expect(result.hexatone_note_colors).toEqual(["#ffffff", "#dddddd", "#bbbbbb"]);
  });

  it("still parses the scale itself", () => {
    expect(result.scale).toHaveLength(3);
    expect(result.scale[0]).toBe("9/8");
  });
});

describe("parseScale — description-less scala files", () => {
  const result = parseScale(SCALE_43_DESCRIPTIONLESS);

  it("treats the first bare integer line as the scale size", () => {
    expect(result.equivSteps).toBe(43);
    expect(result.description).toBe("");
  });

  it("still parses the full scale body", () => {
    expect(result.scale).toHaveLength(43);
    expect(result.scale[0]).toBe("28.1551");
    expect(result.scale[42]).toBe("2/1");
  });
});

describe("parseScale — error handling", () => {
  it("reports a mismatch between declared and actual degree count", () => {
    const bad = `! bad.scl\nBad scale\n3\n 100.\n 200.\n`; // declares 3, provides 2
    const result = parseScale(bad);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors[0].error).toMatch(/3 pitches specified, but 2 provided/);
    //expect(result.errors[0].error).toMatch(/Unexpected token./);
  });
});

// ── settingsToAbletonScala output ─────────────────────────────────────────────

describe("settingsToAbletonScala → parseScale", () => {
  const settings = {
    name: "Test Scale",
    description: "A simple test scale",
    scale: ["9/8", "5/4", "3/2", "2/1"],
    equivSteps: 4,
    note_names: ["C", "D", "E", "G"],
    note_colors: ["#ffffff", "#eeeeee", "#dddddd", "#cccccc"],
    fundamental: 440,
    reference_degree: 0,
    midiin_anchor_note: 60,
  };

  const ascl = settingsToAbletonScala(settings);
  const parsed = parseScale(ascl);

  it("writes Ableton directives after the pitch list", () => {
    const lines = ascl.trim().split("\n");
    const lastPitch = lines.indexOf(" 2/1");
    expect(lines.slice(lastPitch + 1)).toEqual([
      "!",
      "! @ABL REFERENCE_PITCH 3 0 440",
      "! @ABL NOTE_RANGE_BY_INDEX -12 0",
      "! @ABL SOURCE Hexatone",
    ]);
    expect(ascl).not.toContain("ABLETON_");
    expect(ascl).not.toContain("KBM_");
  });

  it("reads its reference pitch and key mapping back, without note names", () => {
    expect(parsed.hexatone_reference_degree).toBe(0);
    expect(parsed.hexatone_fundamental).toBe(440);
    expect(parsed.ascl_degree0_note).toBe(60);
    expect(parsed.hexatone_note_names).toBeUndefined();
    expect(ascl).not.toContain("NOTE_NAMES");
  });

  it("produces a valid scala file with correct degree count", () => {
    expect(parsed.equivSteps).toBe(4);
    expect(parsed.scale).toHaveLength(4);
    expect(parsed.errors).toHaveLength(0);
  });
});

describe("Tuning JSON export", () => {
  it("omits controller- and runtime-specific fields from exported preset JSON", () => {
    const json = exportTuningJson({
      name: "Export Test",
      scale: ["100.", "1200."],
      equivSteps: 2,
      scale_import: "! inline scala",
      midiin_anchor_note: 64,
      mpe_pitchbend_range: 48,
      fundamental: 440,
    });
    const parsed = JSON.parse(json);

    expect(parsed.name).toBe("Export Test");
    expect(parsed.scale).toEqual(["100.", "1200."]);
    expect(parsed.fundamental).toBe(440);
    expect(parsed.key_colors_mode).toBe("manual");
    expect(parsed.scale_import).toBeUndefined();
    expect(parsed.mpe_pitchbend_range).toBeUndefined();
  });

  it("derives key_colors_mode from legacy color booleans when exporting", () => {
    const json = exportTuningJson({
      name: "Spectrum Export",
      scale: ["100.", "1200."],
      equivSteps: 2,
      spectrum_colors: true,
      auto_colors: false,
    });
    const parsed = JSON.parse(json);

    expect(parsed.key_colors_mode).toBe("spectrum");
    expect(parsed.spectrum_colors).toBeUndefined();
  });

  it("allows generated HEJI names to replace stale persisted names on export", () => {
    const json = exportTuningJson(
      {
        name: "HEJI Export",
        scale: ["9/8", "2/1"],
        equivSteps: 2,
        key_labels: "heji",
        note_names: ["stale C", "stale D"],
      },
      { note_names: ["C", "D"] },
    );

    expect(JSON.parse(json).note_names).toEqual(["C", "D"]);
  });

  it("can include saved modulation-library metadata alongside settings", () => {
    const json = exportTuningJson(
      {
        name: "Export Test",
        scale: ["100.", "1200."],
        equivSteps: 2,
      },
      {
        modulation_library: [
          {
            sourceDegree: 7,
            targetDegree: 11,
            strategy: "retune_surface_to_source",
            count: 0,
          },
        ],
      },
    );
    const parsed = JSON.parse(json);

    expect(parsed.modulation_library).toEqual([
      {
        sourceDegree: 7,
        targetDegree: 11,
        strategy: "retune_surface_to_source",
        count: 0,
      },
    ]);
  });

  it("exports the current Lumatone 2D anchor as preset metadata", () => {
    const json = exportTuningJson({
      name: "Lumatone Export",
      scale: ["100.", "1200."],
      equivSteps: 2,
      midiin_controller_override: "lumatone",
      midi_passthrough: false,
      midiin_anchor_note: 41,
      midiin_anchor_channel: 2,
    });
    const parsed = JSON.parse(json);

    expect(parsed.lumatone_anchor_note).toBe(41);
    expect(parsed.lumatone_anchor_channel).toBe(2);
    expect(parsed.midiin_anchor_note).toBeUndefined();
    expect(parsed.midiin_anchor_channel).toBeUndefined();
  });

  it("does not export Lumatone anchor metadata in bypass mode", () => {
    const json = exportTuningJson({
      name: "Lumatone Bypass Export",
      scale: ["100.", "1200."],
      equivSteps: 2,
      midiin_controller_override: "lumatone",
      midi_passthrough: true,
      midiin_anchor_note: 60,
      midiin_anchor_channel: 4,
    });
    const parsed = JSON.parse(json);

    expect(parsed.lumatone_anchor_note).toBeUndefined();
    expect(parsed.lumatone_anchor_channel).toBeUndefined();
  });

  it("exports the current Exquis 2D anchor as preset metadata", () => {
    const json = exportTuningJson({
      name: "Exquis Export",
      scale: ["100.", "1200."],
      equivSteps: 2,
      midiin_controller_override: "exquis",
      midi_passthrough: false,
      midiin_anchor_note: 18,
    });
    const parsed = JSON.parse(json);

    expect(parsed.exquis_anchor_note).toBe(18);
    expect(parsed.midiin_anchor_note).toBeUndefined();
  });

  it("exports changed LinnStrument and Haken anchors using controller-specific fields", () => {
    const linnstrument = JSON.parse(
      exportTuningJson({
        name: "LinnStrument Export",
        scale: ["100.", "1200."],
        equivSteps: 2,
        midiin_controller_override: "linnstrument",
        midi_passthrough: false,
        midiin_anchor_note: 12,
        midiin_anchor_channel: 6,
      }),
    );
    expect(linnstrument.linnstrument_anchor_note).toBe(12);
    expect(linnstrument.linnstrument_anchor_channel).toBe(6);

    const haken = JSON.parse(
      exportTuningJson({
        name: "Haken Export",
        scale: ["100.", "1200."],
        equivSteps: 2,
        midiin_controller_override: "hakenaudio",
        midi_passthrough: false,
        midiin_anchor_note: 67,
        midiin_anchor_channel: 4,
      }),
    );
    expect(haken.haken_anchor_note).toBe(67);
    expect(haken.haken_anchor_channel).toBeUndefined();
  });

  it("keeps existing device anchors when a different active controller changes", () => {
    const parsed = JSON.parse(
      exportTuningJson({
        name: "Multi-controller Export",
        scale: ["100.", "1200."],
        equivSteps: 2,
        midiin_controller_override: "exquis",
        midi_passthrough: false,
        midiin_anchor_note: 27,
        lumatone_anchor_note: 41,
        lumatone_anchor_channel: 2,
      }),
    );

    expect(parsed).toEqual(
      expect.objectContaining({
        lumatone_anchor_note: 41,
        lumatone_anchor_channel: 2,
        exquis_anchor_note: 27,
      }),
    );
  });
});

// ── fileToPreset ──────────────────────────────────────────────────────────────

describe("fileToPreset — JSON", () => {
  it("parses a valid JSON preset", () => {
    const json = JSON.stringify({
      name: "My Preset",
      scale: ["9/8", "2/1"],
      equivSteps: 2,
    });
    const preset = fileToPreset("my_preset.json", json);
    expect(preset).not.toBeNull();
    expect(preset.name).toBe("My Preset");
    expect(preset.scale).toHaveLength(2);
  });

  it("returns null for JSON missing name", () => {
    const json = JSON.stringify({ scale: ["2/1"] });
    expect(fileToPreset("bad.json", json)).toBeNull();
  });

  it("returns null for JSON missing scale", () => {
    const json = JSON.stringify({ name: "No Scale" });
    expect(fileToPreset("bad.json", json)).toBeNull();
  });

  it("returns null for invalid JSON", () => {
    expect(fileToPreset("bad.json", "{ not valid json")).toBeNull();
  });
});

describe("fileToPreset — .scl", () => {
  it("parses a plain .scl file", () => {
    const preset = fileToPreset("just.scl", SCALE_JUST);
    expect(preset).not.toBeNull();
    expect(preset.scale).toHaveLength(5);
    expect(preset.rSteps).toBe(2);
    expect(preset.drSteps).toBe(1);
    expect(preset.key_colors_mode).toBe("auto");
    expect(preset.key_labels).toBe("heji");
  });

  it("gives an equal-division or cents-only file spectrum colours", () => {
    for (const text of ["! e.scl\nE\n3\n400.\n800.\n2/1\n", "! e.scl\nE\n2\n1\\3\n3/1\n",
      "! c.scl\nC\n2\n386.3\n1200.0\n"]) {
      expect(fileToPreset("e.scl", text)).toMatchObject({ key_colors_mode: "spectrum",
        spectrum_colors: true, auto_colors: false });
    }
    // One ratio below the equave is enough for Auto colours.
    expect(fileToPreset("m.scl", "! m.scl\nM\n3\n5/4\n700.0\n2/1\n").key_colors_mode).toBe("auto");
  });

  it("names the scale from its header file name, without extension", () => {
    expect(fileToPreset("other.scl", SCALE_JUST).name).toBe("just");
    expect(fileToPreset("x.ascl", "! young-lm_piano.ASCL\n!\nYoung\n1\n2/1\n").name).toBe("young-lm piano");
  });

  it("uses the file name when the first comment is not a file name", () => {
    const text = (header) => `${header}\nDescription\n1\n2/1\n`;
    expect(fileToPreset("my_scale.scl", text("! Generated by a tool")).name).toBe("my scale");
    expect(fileToPreset("my_scale.scl", text("Plain")).name).toBe("my scale");
    expect(fileToPreset("43-MT.ascl", SCALE_43_DESCRIPTIONLESS).name).toBe("43-MT");
  });

  it("ignores a later comment that looks like a file name", () => {
    expect(fileToPreset("a.scl", "! Made by hand\n! b.scl\nD\n1\n2/1\n").name).toBe("a");
  });

  it("keeps a name with spaces through an Ableton export and re-import", () => {
    const exported = settingsToAbletonScala({ name: "Slendro Bali", scale: ["240.", "2/1"], description: "S" });
    expect(exported.split("\n")[0]).toBe("! Slendro Bali.ascl");
    expect(fileToPreset("other.ascl", exported).name).toBe("Slendro Bali");
  });

  it("keeps the name through a Scala export and re-import", () => {
    const exported = settingsToPlainScala({ name: "Pelog", scale: ["120.", "2/1"], description: "Pelog" });
    expect(fileToPreset("pelog.scl", exported).name).toBe("Pelog");
  });
});

describe("fileToPreset — .ascl with HEXATONE metadata", () => {
  it("extracts note names and colors", () => {
    const preset = fileToPreset("mytuning.ascl", SCALE_HEXATONE);
    expect(preset).not.toBeNull();
    expect(preset.note_names).toEqual(["C", "D", "E"]);
    expect(preset.note_colors).toEqual(["#ffffff", "#dddddd", "#bbbbbb"]);
    expect(preset.key_labels).toBe("note_names");
    expect(preset.key_colors_mode).toBe("manual");
  });
});

describe("fileToPreset — description-less .ascl", () => {
  it("derives the imported layout from the declared scale size", () => {
    const preset = fileToPreset("43-MT-1-5-Comma.ascl", SCALE_43_DESCRIPTIONLESS);
    expect(preset.equivSteps).toBe(43);
    expect(preset.rSteps).toBe(7);
    expect(preset.drSteps).toBe(4);
  });
});

describe("scalaToCentsCached", () => {
  it("matches scalaToCents for strings and numbers", async () => {
    const { scalaToCents, scalaToCentsCached } = await import("./parse-scale.js");
    for (const value of ["28/27", "9/8", "100.0", "3/2", 1.5]) {
      expect(scalaToCentsCached(value)).toBe(scalaToCents(value));
      expect(scalaToCentsCached(value)).toBe(scalaToCents(value));
    }
  });
});

describe("settingsToKbm", () => {
  const cents = (text) => (text.includes("/")
    ? 1200 * Math.log2(text.split("/").map(Number).reduce((a, b) => a / b))
    : parseFloat(text));

  // What Hexatone plays for a MIDI note from a generic keyboard in sequential mode.
  const hexatoneHz = (settings, note) => {
    const scale = [0, ...settings.scale.map(cents)];
    const n = settings.scale.length;
    const equave = scale.pop();
    const degree0Hz = settings.fundamental / 2 ** (scale[settings.reference_degree] / 1200);
    const steps = note - settings.midiin_anchor_note + settings.center_degree;
    const degree = ((steps % n) + n) % n;
    return degree0Hz * 2 ** ((scale[degree] + Math.floor(steps / n) * equave) / 1200);
  };

  // What a Scala-compatible synth plays for a note under the .kbm and the scale.
  const kbmHz = (kbm, scaleLines, note) => {
    const values = kbm.split("\n").filter((line) => line && !line.startsWith("!"));
    const [size, , , middle, reference, frequency, octaveDegree, ...mapping] = values.map(Number);
    const scale = [0, ...scaleLines.map(cents)];
    const octave = scale[octaveDegree];
    const pitch = (key) => {
      const offset = key - middle;
      const index = ((offset % size) + size) % size;
      return scale[mapping[index]] + Math.floor(offset / size) * octave;
    };
    return frequency * 2 ** ((pitch(note) - pitch(reference)) / 1200);
  };

  const twelve = Array.from({ length: 12 }, (_, i) => `${(i + 1) * 100}.0`);
  it.each([
    ["A4 = 440 as degree 9, C on note 60", { scale: twelve, reference_degree: 9, fundamental: 440, midiin_anchor_note: 60, center_degree: 0 }],
    ["an anchor of 0 stays 0", { scale: twelve, reference_degree: 0, fundamental: 261.6255653, midiin_anchor_note: 0, center_degree: 0 }],
    ["a centre degree moves degree 0 below the anchor", { scale: twelve, reference_degree: 4, fundamental: 330, midiin_anchor_note: 62, center_degree: 5 }],
    ["a high anchor moves the reference by whole equaves", { scale: twelve, reference_degree: 11, fundamental: 500, midiin_anchor_note: 125, center_degree: 0 }],
    ["a tritave scale", { scale: ["9/7", "7/5", "5/3", "9/5", "15/7", "7/3", "25/9", "3/1"], reference_degree: 3, fundamental: 300, midiin_anchor_note: 48, center_degree: 2 }],
  ])("reproduces Hexatone's pitch on every MIDI note: %s", (_label, tuning) => {
    const settings = { name: "Test", ...tuning };
    const kbm = settingsToKbm(settings, tuning.midiin_anchor_note);
    for (let note = 0; note <= 127; note += 1) {
      expect(kbmHz(kbm, settings.scale, note)).toBeCloseTo(hexatoneHz(settings, note), 6);
    }
    const values = kbm.split("\n").filter((line) => line && !line.startsWith("!")).map(Number);
    expect(values[3]).toBeGreaterThanOrEqual(0);
    expect(values[4]).toBeLessThanOrEqual(127);
    expect(values[6]).toBe(settings.scale.length);
  });

  it("ignores the active controller anchor when exporting for the default generic keyboard", () => {
    const settings = { scale: twelve, midiin_anchor_note: 26, center_degree: 6, reference_degree: 11, fundamental: 441 };
    const values = settingsToKbm(settings).split("\n").filter(line => line && !line.startsWith("!"));
    expect(values.slice(3, 6)).toEqual(["54", "65", "441"]);
    expect(settingsToAbletonScala(settings)).toBe(settingsToAbletonScala(settings, 60));
  });

  it("writes an anchor of 0 as note 0", () => {
    const kbm = settingsToKbm({ name: "Low", scale: twelve, reference_degree: 0, fundamental: 8.18 }, 0);
    expect(kbm.split("\n").filter((line) => line && !line.startsWith("!"))[3]).toBe("0");
  });
});

describe("settingsToAbletonScala in Live", () => {
  const cents = (text) => (text.includes("/")
    ? 1200 * Math.log2(text.split("/").map(Number).reduce((a, b) => a / b))
    : parseFloat(text));
  const hexatoneHz = (settings, note) => {
    const scale = [0, ...settings.scale.map(cents)];
    const n = settings.scale.length;
    const equave = scale.pop();
    const degree0Hz = settings.fundamental / 2 ** (scale[settings.reference_degree] / 1200);
    const steps = note - settings.midiin_anchor_note + settings.center_degree;
    const degree = ((steps % n) + n) % n;
    return degree0Hz * 2 ** ((scale[degree] + Math.floor(steps / n) * equave) / 1200);
  };
  // The ASCL specification: the range's first note is MIDI 0, each further key
  // the next pitch; frequencies follow from REFERENCE_PITCH.
  const liveHz = (ascl, note) => {
    const parsed = parseScale(ascl);
    const n = parsed.scale.length;
    const scale = [0, ...parsed.scale.map(cents)];
    const equave = scale.pop();
    const [refOctave, refIndex, frequency] = parsed.abl.REFERENCE_PITCH.map(Number);
    const [minOctave, minIndex] = parsed.abl.NOTE_RANGE_BY_INDEX.map(Number);
    const step = minOctave * n + minIndex + note;
    const octave = Math.floor(step / n);
    const index = step - octave * n;
    return frequency * 2 ** ((scale[index] - scale[refIndex] + (octave - refOctave) * equave) / 1200);
  };
  const twelve = Array.from({ length: 12 }, (_, i) => `${(i + 1) * 100}.0`);

  it.each([
    ["A4 = 440 as degree 9, C on note 60", { scale: twelve, reference_degree: 9, fundamental: 440, midiin_anchor_note: 60, center_degree: 0 }],
    ["an anchor of 0", { scale: twelve, reference_degree: 0, fundamental: 261.6255653, midiin_anchor_note: 0, center_degree: 0 }],
    ["a centre degree", { scale: twelve, reference_degree: 4, fundamental: 330, midiin_anchor_note: 62, center_degree: 5 }],
    ["a high anchor", { scale: twelve, reference_degree: 11, fundamental: 500, midiin_anchor_note: 125, center_degree: 0 }],
    ["a tritave scale", { scale: ["9/7", "7/5", "5/3", "9/5", "15/7", "7/3", "25/9", "3/1"], reference_degree: 3, fundamental: 300, midiin_anchor_note: 48, center_degree: 2 }],
  ])("plays Hexatone's pitch on every MIDI note: %s", (_label, tuning) => {
    const ascl = settingsToAbletonScala({ name: "Test", ...tuning }, tuning.midiin_anchor_note);
    const [octave] = parseScale(ascl).abl.REFERENCE_PITCH.map(Number);
    expect(octave).toBeGreaterThanOrEqual(-2);
    expect(octave).toBeLessThanOrEqual(8);
    for (let note = 0; note <= 127; note += 1) {
      expect(liveHz(ascl, note)).toBeCloseTo(hexatoneHz(tuning, note), 6);
    }
  });

  it("keeps multiline metadata inside its ASCL fields", () => {
    const file = settingsToAbletonScala({ name: "One\nTwo", description: "First\r\nSecond",
      scale: ["600.0", "1200.0"], note_names: ["C", "F\nsharp"] });
    expect(file.split("\n").slice(0, 5)).toEqual(["! One Two.ascl", "!", "First Second", "2", "!"]);
  });

});
