import { scaleHexSizeForScreen } from "../keyboard/hex-size.js";
/**
 * Tests for src/hooks/use-presets.js
 */
import { render, waitFor } from "@testing-library/preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useState } from "preact/hooks";

vi.mock("../../hexatone_tab/preset-tunings/index.js", () => ({
  presetTuningGroups: [
    {
      name: "Tests",
      settings: [
        {
          name: "Preset A",
          scale: ["100.", "1200."],
          note_names: ["A", "B"],
          note_colors: ["#ffffff", "#eeeeee"],
          key_labels: "note_names",
          fundamental: 440,
          reference_degree: 0,
        },
      ],
    },
  ],
  defaultTuningRecord: {},
  findPresetTuningByName: vi.fn((name) =>
    name === "Preset A"
      ? {
          name: "Preset A",
          scale: ["100.", "1200."],
          note_names: ["A", "B"],
          note_colors: ["#ffffff", "#eeeeee"],
          key_labels: "note_names",
          fundamental: 440,
          reference_degree: 0,
        }
      : null,
  ),
  isPresetTuningName: vi.fn((name) => name === "Preset A"),
  loadPresetTuning: vi.fn(async () => null),
}));
const userTuningStore = vi.hoisted(() => ({ records: [] }));
vi.mock("../../hexatone_tab/user-tunings.js", () => ({
  loadUserTunings: vi.fn(() => userTuningStore.records),
  saveUserTunings: vi.fn((records) => { userTuningStore.records = records; }),
  upsertUserTuning: vi.fn((record, existing = userTuningStore.records) => {
    const index = existing.findIndex((entry) => entry.name === record.name);
    userTuningStore.records = index >= 0
      ? existing.map((entry, i) => (i === index ? record : entry))
      : [...existing, record];
    return userTuningStore.records;
  }),
}));

import { loadUserTunings, saveUserTunings } from "../../hexatone_tab/user-tunings.js";
import {
  SCALE_KEYS_TO_CLEAR,
  clearScaleSettings,
  mergePresetIntoSettings,
  mergeRestoredPresetIntoSettings,
  default as usePresets,
} from "./use-presets.js";

describe("scaleHexSizeForScreen", () => {
  afterEach(() => vi.restoreAllMocks());

  const display = (width, height) => {
    vi.spyOn(window.screen, "width", "get").mockReturnValue(width);
    vi.spyOn(window.screen, "height", "get").mockReturnValue(height);
  };
  it("restores tuning without overriding the independently bootstrapped I/O setup", () => {
    const settings = {
      instrument: "current",
      output_sample: true,
      output_mpe: false,
      midiin_device: "OFF",
      midiin_anchor_note: 60,
      midiin_anchor_channel: 1,
    };
    const restored = mergeRestoredPresetIntoSettings(settings, {
      name: "Restored tuning",
      scale: [0, 700],
      fundamental: 441,
      instrument: "old",
      output_sample: false,
      output_mpe: true,
      midiin_device: "old-port",
    });
    expect(restored).toMatchObject({
      ...settings,
      name: "Restored tuning",
      fundamental: 441,
      scale: [0, 700],
    });
  });
  it("scales large preset hex sizes on phone portrait screens", () => {
    display(390, 844);
    window.innerWidth = 390;
    window.innerHeight = 844;

    expect(scaleHexSizeForScreen(42)).toBe(31);
  });

  it("keeps the original radius through repeated phone restores and preserves small sizes", () => {
    display(390, 844);
    const loaded = mergePresetIntoSettings({}, { hexSize: 64 });
    expect(loaded.hexSize).toBe(64);
    expect(scaleHexSizeForScreen(loaded.hexSize)).toBe(48);
    expect(mergeRestoredPresetIntoSettings({}, loaded).hexSize).toBe(64);
    expect(scaleHexSizeForScreen(32)).toBeGreaterThanOrEqual(scaleHexSizeForScreen(31));
    expect(scaleHexSizeForScreen(12)).toBe(12);
  });

  it("scales large preset hex sizes on phone landscape screens", () => {
    display(844, 390);
    window.innerWidth = 844;
    window.innerHeight = 390;

    expect(scaleHexSizeForScreen(42)).toBe(31);
  });

  it("preserves preset hex sizes on larger screens", () => {
    display(1024, 768);
    window.innerWidth = 1024;
    window.innerHeight = 768;

    expect(scaleHexSizeForScreen(42)).toBe(42);
  });

  it("does not shrink hexes in a half-height laptop window", () => {
    display(1440, 900);
    window.innerWidth = 1440;
    window.innerHeight = 450;
    expect(scaleHexSizeForScreen(42)).toBe(42);
  });

  it("does not shrink hexes in a narrow desktop window", () => {
    display(1920, 1080);
    window.innerWidth = 390;
    window.innerHeight = 844;
    expect(scaleHexSizeForScreen(42)).toBe(42);
  });
});

describe("mergePresetIntoSettings", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("uses the detected Exquis anchor rather than the first controller anchor in a preset", () => {
    const current = { midiin_controller_override: "auto", midiin_anchor_note: 13,
      midiin_anchor_channel: 1, exquis_anchor_note: 12 };
    const preset = { name: "36ed2", lumatone_anchor_note: 13, lumatone_anchor_channel: 3,
      exquis_anchor_note: 12 };
    for (const merge of [mergePresetIntoSettings, mergeRestoredPresetIntoSettings]) {
      const merged = merge(current, preset, "exquis");
      expect(merged.midiin_anchor_note).toBe(12);
      expect(merged.midiin_anchor_channel).toBe(1);
      expect(merged.exquis_anchor_note).toBe(12);
      expect(merged.midiin_controller_override).toBe("auto");
      // Loading the companion preset with the same anchor must not depend on
      // an anchor-metadata change to trigger correction in another hook.
      expect(merge({ ...merged, midiin_anchor_note: 13 }, { ...preset, name: "36ed2 rationalised" }, "exquis")
        .midiin_anchor_note).toBe(12);
    }
    expect(mergePresetIntoSettings(current, preset, "lumatone")).toMatchObject({
      midiin_anchor_note: 13, midiin_anchor_channel: 3,
    });
  });

  it("replaces preset Exquis steps and clears them when the next tuning omits them", () => {
    const current = { rSteps: 9, drSteps: 4, exquis_rsteps: 1, exquis_drsteps: 2,
      exquis_layout_override: true, exquis_rSteps: 5, exquis_drSteps: 6 };
    const loaded = mergePresetIntoSettings(current, {
      name: "Specific", rSteps: 7, drSteps: 3, exquis_rsteps: 4, exquis_drsteps: 5, exquis_anchor_note: 27,
    });
    expect(loaded).toMatchObject({
      rSteps: 7, drSteps: 3, exquis_rsteps: 4, exquis_drsteps: 5, exquis_anchor_note: 27,
      exquis_layout_override: true, exquis_rSteps: 5, exquis_drSteps: 6,
    });
    const next = mergePresetIntoSettings(loaded, { name: "Generic", rSteps: 2, drSteps: 1 });
    expect(next.exquis_rsteps).toBeUndefined();
    expect(next.exquis_drsteps).toBeUndefined();
    expect(next.exquis_anchor_note).toBeUndefined();
    expect(next.exquis_layout_override).toBe(true);
  });

  it("preserves Exquis layout preferences while loading a new tuning's own steps", () => {
    const merged = mergePresetIntoSettings({
      rSteps: 9, drSteps: 4, exquis_layout_override: true, exquis_rSteps: 3, exquis_drSteps: 1,
    }, { name: "New tuning", rSteps: 7, drSteps: 5, exquis_layout_override: false });
    expect(merged).toMatchObject({
      rSteps: 7, drSteps: 5, exquis_layout_override: true, exquis_rSteps: 3, exquis_drSteps: 1,
    });
  });

  it.each([
    ["exquis", true, {}, false],
    ["exquis", true, { lumatone_anchor_note: 41 }, false],
    ["exquis", false, { exquis_anchor_note: 19 }, true],
    ["auto", true, {}, false],
    ["auto", false, { haken_anchor_note: 60 }, true],
    ["generic_mpe", false, {}, false],
    ["lumatone", true, { exquis_anchor_note: 19 }, true],
  ])("keeps MPE owned by active controller %s (preference %s, anchors %j, saved flag %s)",
    (controller, enabled, anchors, savedMpe) => {
      const result = mergePresetIntoSettings({ midiin_controller_override: controller,
        midiin_mpe_input: enabled }, { name: "Tuning", ...anchors, midiin_mpe_input: savedMpe });
      const expected = controller === "generic_mpe" ? true : controller === "lumatone" ? false : enabled;
      expect(result.midiin_mpe_input).toBe(expected);
    });

  it("clears stale HEJI anchor values when loading a preset without an explicit anchor", () => {
    const merged = mergePresetIntoSettings(
      {
        heji_anchor_ratio: "1088.268712",
        heji_anchor_label: "A",
        heji_anchor_root_label: "D",
        key_labels: "heji",
        fundamental: 294,
      },
      {
        name: "Pauline Oliveros: Heart of Tones",
        fundamental: 294,
      },
    );

    expect(merged.heji_anchor_ratio).toBe("");
    expect(merged.heji_anchor_label).toBe("");
    expect(merged.heji_anchor_root_label).toBe("");
  });

  it("preserves an explicit HEJI anchor when the incoming preset defines one", () => {
    const merged = mergePresetIntoSettings(
      {
        heji_anchor_ratio: "1088.268712",
        heji_anchor_label: "A",
      },
      {
        name: "Explicit anchor preset",
        heji_anchor_ratio: "15/8",
        heji_anchor_label: "A",
      },
    );

    expect(merged.heji_anchor_ratio).toBe("15/8");
    expect(merged.heji_anchor_label).toBe("A");
  });

  it("preserves hardware/runtime settings when a preset is merged on reload", () => {
    const merged = mergePresetIntoSettings(
      {
        midiin_device: "input-1",
        midiin_controller_override: "auto",
        linnstrument_led_sync: true,
        midiin_mapping_target: "hex_layout",
        midi_passthrough: false,
        linnstrument_pitch_bend_mode: "follow_scale_geometry",
        linnstrument_channel_allocation: "single_channel",
        output_mts: true,
        mts_bulk_device: "out-1",
        name: "Old preset",
      },
      {
        name: "New preset",
        scale: ["100.", "200.", "1200."],
        rSteps: 2,
        drSteps: 1,
      },
    );

    expect(merged.name).toBe("New preset");
    expect(merged.midiin_device).toBe("input-1");
    expect(merged.midiin_controller_override).toBe("auto");
    expect(merged.linnstrument_led_sync).toBe(true);
    expect(merged.midiin_mapping_target).toBe("hex_layout");
    expect(merged.midi_passthrough).toBe(false);
    expect(merged.linnstrument_pitch_bend_mode).toBe("follow_scale_geometry");
    expect(merged.linnstrument_channel_allocation).toBe("single_channel");
    expect(merged.output_mts).toBe(true);
    expect(merged.mts_bulk_device).toBe("out-1");
  });

  it("drops stale runtime anchor rewrites and restores the persisted base anchor", () => {
    sessionStorage.setItem("midiin_anchor_note", "26");
    sessionStorage.setItem("midiin_anchor_channel", "3");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: -999,
        midiin_anchor_channel: -2,
        controller_virtual_anchor_x: -18,
        controller_virtual_anchor_y: 6,
      },
      {
        name: "Harry Partch",
        scale: ["100.", "200.", "1200."],
      },
    );

    expect(merged.midiin_anchor_note).toBe(26);
    expect(merged.midiin_anchor_channel).toBe(3);
    expect(merged.controller_virtual_anchor_x).toBeNull();
    expect(merged.controller_virtual_anchor_y).toBeNull();
  });

  it("uses preset-specific Lumatone anchor fields when present", () => {
    sessionStorage.setItem("midiin_anchor_note", "31");
    sessionStorage.setItem("midiin_anchor_channel", "2");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 31,
        midiin_anchor_channel: 2,
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
      },
      {
        name: "Sabat The Tree",
        lumatone_anchor_note: 26,
        lumatone_anchor_channel: 3,
      },
    );

    expect(merged.midiin_anchor_note).toBe(26);
    expect(merged.midiin_anchor_channel).toBe(3);
    expect(merged.lumatone_anchor_note).toBe(26);
    expect(merged.lumatone_anchor_channel).toBe(3);
  });

  it("uses preset-specific Exquis anchor fields when Exquis 2D is active", () => {
    sessionStorage.setItem("midiin_anchor_note", "23");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 23,
        midiin_controller_override: "exquis",
        midi_passthrough: false,
      },
      {
        name: "Exquis preset anchor",
        exquis_anchor_note: 19,
      },
    );

    expect(merged.midiin_anchor_note).toBe(19);
    expect(merged.exquis_anchor_note).toBe(19);
  });

  it("uses preset-specific LinnStrument anchor fields when LinnStrument 2D is active", () => {
    sessionStorage.setItem("midiin_anchor_note", "12");
    sessionStorage.setItem("midiin_anchor_channel", "4");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 12,
        midiin_anchor_channel: 4,
        midiin_controller_override: "linnstrument",
        midi_passthrough: false,
      },
      {
        name: "LinnStrument preset anchor",
        linnstrument_anchor_note: 9,
      },
    );

    expect(merged.midiin_anchor_note).toBe(9);
    expect(merged.midiin_anchor_channel).toBe(4);
    expect(merged.linnstrument_anchor_note).toBe(9);
  });

  it("restores LinnStrument channel and Haken note preset anchors", () => {
    const linnstrument = mergePresetIntoSettings(
      {
        midiin_anchor_note: 9,
        midiin_anchor_channel: 4,
        midiin_controller_override: "linnstrument",
        midi_passthrough: false,
      },
      {
        name: "LinnStrument row anchor",
        linnstrument_anchor_note: 12,
        linnstrument_anchor_channel: 6,
      },
    );
    expect(linnstrument.midiin_anchor_note).toBe(12);
    expect(linnstrument.midiin_anchor_channel).toBe(6);

    const haken = mergePresetIntoSettings(
      {
        midiin_anchor_note: 60,
        midiin_anchor_channel: 1,
        midiin_controller_override: "hakenaudio",
        midi_passthrough: false,
      },
      {
        name: "Haken anchor",
        haken_anchor_note: 67,
      },
    );
    expect(haken.midiin_anchor_note).toBe(67);
    expect(haken.haken_anchor_note).toBe(67);
  });

  it("applies the selected controller's anchor when a preset carries several", () => {
    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 19,
        midiin_anchor_channel: 1,
        midiin_controller_override: "exquis",
        midi_passthrough: false,
      },
      {
        name: "Multi-controller anchors",
        lumatone_anchor_note: 41,
        lumatone_anchor_channel: 2,
        exquis_anchor_note: 27,
        linnstrument_anchor_note: 12,
        linnstrument_anchor_channel: 6,
      },
    );

    expect(merged.midiin_anchor_note).toBe(27);
    expect(merged.midiin_anchor_channel).toBe(1);
    expect(merged.exquis_anchor_note).toBe(27);
    expect(merged.lumatone_anchor_note).toBe(41);
    expect(merged.linnstrument_anchor_note).toBe(12);
  });

  it("keeps another controller’s preset anchor as metadata without applying it to the active controller", () => {
    sessionStorage.setItem("midiin_anchor_note", "31");
    sessionStorage.setItem("midiin_anchor_channel", "2");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 31,
        midiin_anchor_channel: 2,
        midiin_controller_override: "exquis",
        midi_passthrough: false,
      },
      {
        name: "Sabat The Tree",
        lumatone_anchor_note: 26,
        lumatone_anchor_channel: 3,
      },
    );

    expect(merged.midiin_anchor_note).toBe(31);
    expect(merged.midiin_anchor_channel).toBe(2);
    expect(merged.lumatone_anchor_note).toBe(26);
    expect(merged.lumatone_anchor_channel).toBe(3);
  });

  it("restores the user's saved anchor after leaving a preset-specific Lumatone anchor", () => {
    localStorage.setItem("lumatone__layout2d__anchor", "31");
    localStorage.setItem("lumatone__layout2d__anchor_channel", "2");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 26,
        midiin_anchor_channel: 3,
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
        lumatone_anchor_note: 26,
        lumatone_anchor_channel: 3,
      },
      {
        name: "No Lumatone preset anchor",
      },
    );

    expect(merged.midiin_anchor_note).toBe(31);
    expect(merged.midiin_anchor_channel).toBe(2);
    expect(merged.lumatone_anchor_note).toBeUndefined();
    expect(merged.lumatone_anchor_channel).toBeUndefined();
  });

  it("resets Modulation Style to the default unless the tuning names one", () => {
    const previous = { modulation_style: "moveable_do", midiin_controller_override: "generic" };
    expect(mergePresetIntoSettings(previous, { name: "Plain", scale: ["2/1"] }).modulation_style).toBe("fixed_do");
    expect(mergePresetIntoSettings({ modulation_style: "fixed_do" },
      { name: "Moveable", scale: ["2/1"], modulation_style: "moveable_do" }).modulation_style).toBe("moveable_do");
  });

  it("gives a tuning without its own anchor the controller's saved anchor, not a stale session anchor", () => {
    localStorage.setItem("lumatone__layout2d__anchor", "26");
    localStorage.setItem("lumatone__layout2d__anchor_channel", "3");
    sessionStorage.setItem("midiin_anchor_note", "17");
    sessionStorage.setItem("midiin_anchor_channel", "11");
    const base = { midiin_controller_override: "lumatone", midi_passthrough: false };
    // After a tuning with its own Lumatone anchor, and after one without.
    for (const previous of [
      { ...base, midiin_anchor_note: 17, midiin_anchor_channel: 11, lumatone_anchor_note: 17, lumatone_anchor_channel: 11 },
      { ...base, midiin_anchor_note: 26, midiin_anchor_channel: 3 },
    ]) {
      const merged = mergePresetIntoSettings(previous, { name: "Imported Scala", scale: ["2/1"] }, "lumatone");
      expect([merged.midiin_anchor_note, merged.midiin_anchor_channel]).toEqual([26, 3]);
    }
    sessionStorage.clear();
  });

  it("overwrites one preset-specific Lumatone anchor with the next preset-specific Lumatone anchor", () => {
    const firstPreset = mergePresetIntoSettings(
      {
        midiin_anchor_note: 60,
        midiin_anchor_channel: 1,
        midiin_controller_override: "lumatone",
        midi_passthrough: false,
      },
      {
        name: "Pedal Harp Scordatura 145-note layout",
        lumatone_anchor_note: 27,
        lumatone_anchor_channel: 3,
      },
    );

    const secondPreset = mergePresetIntoSettings(firstPreset, {
      name: "Pedal Harp 81-Odd 145-note layout",
      lumatone_anchor_note: 8,
      lumatone_anchor_channel: 2,
    });

    expect(secondPreset.midiin_anchor_note).toBe(8);
    expect(secondPreset.midiin_anchor_channel).toBe(2);
    expect(secondPreset.lumatone_anchor_note).toBe(8);
    expect(secondPreset.lumatone_anchor_channel).toBe(2);
  });

  it("restores the user's saved Exquis anchor after leaving a preset-specific Exquis anchor", () => {
    localStorage.setItem("exquis__layout2d__anchor", "23");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 19,
        midiin_controller_override: "exquis",
        midi_passthrough: false,
        exquis_anchor_note: 19,
      },
      {
        name: "No Exquis preset anchor",
      },
    );

    expect(merged.midiin_anchor_note).toBe(23);
    expect(merged.exquis_anchor_note).toBeUndefined();
  });

  it("restores the user's saved LinnStrument anchor after leaving a preset-specific LinnStrument anchor", () => {
    localStorage.setItem("linnstrument__userfw__anchor", "12");
    localStorage.setItem("linnstrument__userfw__anchor_channel", "4");

    const merged = mergePresetIntoSettings(
      {
        midiin_anchor_note: 9,
        midiin_anchor_channel: 4,
        midiin_controller_override: "linnstrument",
        midi_passthrough: false,
        linnstrument_anchor_note: 9,
      },
      {
        name: "No LinnStrument preset anchor",
      },
    );

    expect(merged.midiin_anchor_note).toBe(12);
    expect(merged.midiin_anchor_channel).toBe(4);
    expect(merged.linnstrument_anchor_note).toBeUndefined();
  });
});

describe("clearScaleSettings", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("removes only fresh-start scale/preset session keys", () => {
    for (const key of SCALE_KEYS_TO_CLEAR) sessionStorage.setItem(key, "preset-value");
    sessionStorage.setItem("midiin_device", "input-1");
    sessionStorage.setItem("midiin_controller_override", "auto");
    sessionStorage.setItem("linnstrument_led_sync", "true");
    sessionStorage.setItem("mts_bulk_device", "out-1");

    clearScaleSettings();

    for (const key of SCALE_KEYS_TO_CLEAR) {
      expect(sessionStorage.getItem(key)).toBeNull();
    }
    expect(sessionStorage.getItem("midiin_device")).toBe("input-1");
    expect(sessionStorage.getItem("midiin_controller_override")).toBe("auto");
    expect(sessionStorage.getItem("linnstrument_led_sync")).toBe("true");
    expect(sessionStorage.getItem("mts_bulk_device")).toBe("out-1");
  });
});

describe("usePresets refresh ordering", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("loads repeated Exquis anchors using the detected controller while Auto Detect stays selected", async () => {
    let hook;
    const Harness = () => {
      const [settings, setSettings] = useState({ name: "Start", scale: ["2/1"],
        midiin_controller_override: "auto", midiin_anchor_note: 13,
        midiin_anchor_channel: 1, exquis_anchor_note: 12 });
      hook = usePresets(settings, setSettings, { synthRef: { current: null },
        getActiveControllerId: () => "exquis", onUserInteraction: vi.fn(),
        setPresetModulationLibrary: vi.fn() });
      return <span>{settings.midiin_anchor_note}:{settings.midiin_controller_override}</span>;
    };
    const view = render(<Harness />);
    for (const name of ["36ed2", "36ed2-rationalised-to-7lim"]) {
      await act(async () => hook.onLoadBuiltinPreset({ name, scale: ["2/1"],
        lumatone_anchor_note: 13, lumatone_anchor_channel: 3, exquis_anchor_note: 12 }));
      expect(view.container.textContent).toBe("12:auto");
    }
  });

  it("adopts saved active Exquis geometry as preset metadata without saving the override", async () => {
    let hook, current, setCurrent;
    const reset = vi.fn();
    const Harness = () => {
      const [settings, setSettings] = useState({ name: "Active", scale: ["2/1"], rSteps: 9, drSteps: 4,
        midiin_controller_override: "auto", midiin_anchor_note: 17,
        exquis_layout_override: true, exquis_rSteps: 5, exquis_drSteps: 6,
        exquis_rsteps: 7, exquis_drsteps: 3 });
      current = settings; setCurrent = setSettings;
      hook = usePresets(settings, setSettings, { synthRef: { current: null },
        getActiveControllerId: () => "exquis", onUserInteraction: vi.fn(),
        bumpPresetRuntimeReset: reset, currentModulationLibrary: [], setPresetModulationLibrary: vi.fn() });
      return null;
    };
    render(<Harness />);
    await act(async () => hook.onSaveCustomPreset({ name: "Active", scale: ["2/1"],
      exquis_rsteps: 5, exquis_drsteps: 6, exquis_anchor_note: 17 }));
    expect(current).toMatchObject({ rSteps: 9, drSteps: 4, exquis_rsteps: 5, exquis_drsteps: 6,
      exquis_layout_override: true, exquis_rSteps: 5, exquis_drSteps: 6 });
    expect(hook.isPresetDirty).toBe(false);
    const saved = JSON.parse(sessionStorage.getItem("hexatone_restored_preset_payload")).preset;
    expect(saved).toMatchObject({ exquis_rsteps: 5, exquis_drsteps: 6, exquis_anchor_note: 17 });
    expect(saved).not.toHaveProperty("exquis_layout_override");
    expect(saved).not.toHaveProperty("exquis_rSteps");
    expect(reset).not.toHaveBeenCalled();
    await act(async () => setCurrent(s => ({ ...s, exquis_drSteps: 8 })));
    expect(hook.isPresetDirty).toBe(true);
    await act(async () => setCurrent(s => ({ ...s, exquis_layout_override: false })));
    expect(hook.isPresetDirty).toBe(false);
  });

  it("marks an edited anchored workspace saved without loading or resetting its runtime", async () => {
    let hook;
    const initial = { name: "Anchored", scale: ["2/1"], midi_passthrough: false,
      midiin_controller_override: "auto", midiin_anchor_note: 17,
      midiin_anchor_channel: 12, exquis_anchor_note: 19 };
    const reset = vi.fn(), importCount = vi.fn(), libraryLoaded = vi.fn();
    const Harness = () => {
      const [settings, setSettings] = useState(initial);
      hook = usePresets(settings, setSettings, { synthRef: { current: null },
        onUserInteraction: vi.fn(), bumpImportCount: importCount,
        bumpPresetRuntimeReset: reset, currentModulationLibrary: [],
        setPresetModulationLibrary: vi.fn(), onPresetModulationLibraryLoaded: libraryLoaded });
      return <span>{settings.midiin_anchor_note}:{settings.exquis_anchor_note}</span>;
    };
    const view = render(<Harness />);
    await act(async () => {
      hook.onSaveCustomPreset({ name: "Anchored", scale: ["2/1"], exquis_anchor_note: 17 });
    });
    expect(view.container.textContent).toBe("17:17");
    expect(hook.activeSource).toBe("user");
    expect(hook.isPresetDirty).toBe(false);
    expect(reset).not.toHaveBeenCalled();
    expect(importCount).not.toHaveBeenCalled();
    expect(libraryLoaded).not.toHaveBeenCalled();
    const saved = JSON.parse(sessionStorage.getItem("hexatone_restored_preset_payload")).preset;
    expect(saved.exquis_anchor_note).toBe(17);
    expect(saved.exquis_anchor_channel).toBeUndefined();
  });

  it("applies merged preset settings before scheduling the runtime reset on builtin refresh", async () => {
    localStorage.setItem("hexatone_persist_on_reload", "true");
    sessionStorage.setItem("hexatone_preset_source", "builtin");
    sessionStorage.setItem("hexatone_preset_name", "Preset A");

    const order = [];
    let lastHook = null;
    let scheduledReset = null;
    const originalRaf = window.requestAnimationFrame;
    const raf = vi.fn((callback) => {
      order.push("raf");
      scheduledReset = callback;
      return 1;
    });
    window.requestAnimationFrame = raf;
    globalThis.requestAnimationFrame = raf;

    const setSettings = vi.fn(() => {
      order.push("setSettings");
    });
    const bumpPresetRuntimeReset = vi.fn(() => {
      order.push("bump");
    });

    const Harness = () => {
      const hook = usePresets(
        {
          key_labels: "no_labels",
          heji_anchor_ratio: "",
          heji_anchor_label: "",
          fundamental: 440,
          reference_degree: 0,
        },
        setSettings,
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset,
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(lastHook?.activePresetName).toBe("Preset A");
    });

    order.length = 0;
    setSettings.mockClear();

    await act(async () => {
      lastHook.onRevertBuiltin();
    });

    expect(setSettings).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["setSettings", "raf"]);
    expect(bumpPresetRuntimeReset).not.toHaveBeenCalled();

    await act(async () => {
      scheduledReset?.();
    });

    expect(bumpPresetRuntimeReset).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["setSettings", "raf", "bump"]);

    window.requestAnimationFrame = originalRaf;
    globalThis.requestAnimationFrame = originalRaf;
  });

  it("applies merged preset settings before scheduling the runtime reset on builtin restore", async () => {
    localStorage.setItem("hexatone_persist_on_reload", "true");
    sessionStorage.setItem("hexatone_preset_source", "builtin");
    sessionStorage.setItem("hexatone_preset_name", "Preset A");

    const order = [];
    const originalRaf = window.requestAnimationFrame;
    const raf = vi.fn((callback) => {
      order.push("raf");
      callback();
      return 1;
    });
    window.requestAnimationFrame = raf;
    globalThis.requestAnimationFrame = raf;

    const setSettings = vi.fn(() => {
      order.push("setSettings");
    });
    const bumpPresetRuntimeReset = vi.fn(() => {
      order.push("bump");
    });
    const bumpImportCount = vi.fn(() => {
      order.push("import");
    });

    const Harness = () => {
      usePresets(
        {
          key_labels: "no_labels",
          heji_anchor_ratio: "",
          heji_anchor_label: "",
          fundamental: 440,
          reference_degree: 0,
        },
        setSettings,
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount,
          bumpPresetRuntimeReset,
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      return null;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledTimes(1);
    });

    expect(order).toEqual(["import", "setSettings", "raf", "bump"]);

    window.requestAnimationFrame = originalRaf;
    globalThis.requestAnimationFrame = originalRaf;
  });

  it("stores a canonical builtin tuning snapshot for restore-on-reload without runtime MIDI state", async () => {
    let lastHook = null;
    const preset = {
      name: "Sabat mock",
      scale: ["100.", "1200."],
      note_names: ["A", "B"],
      note_colors: ["#ffffff", "#eeeeee"],
      key_labels: "note_names",
      fundamental: 440,
      reference_degree: 0,
      lumatone_anchor_note: 41,
      lumatone_anchor_channel: 2,
    };

    const Harness = () => {
      const [liveSettings, setLiveSettings] = useState({
        key_labels: "no_labels",
        heji_anchor_ratio: "",
        heji_anchor_label: "",
        fundamental: 440,
        reference_degree: 0,
        midiin_device: "input-1",
        midiin_controller_override: "lumatone",
        midiin_mapping_target: "hex_layout",
        midiin_mpe_input: true,
        midiin_bend_range: "28/27",
        midiin_scale_bend_range: 48,
        wheel_to_recent: true,
        output_mts: true,
        midi_device: "out-1",
        midi_passthrough: false,
        lumatone_anchor_note: 41,
        lumatone_anchor_channel: 2,
      });

      const hook = usePresets(
        liveSettings,
        (updater) => {
          setLiveSettings((previous) =>
            typeof updater === "function" ? updater(previous) : updater,
          );
        },
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset: vi.fn(),
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await act(async () => {
      lastHook.onLoadBuiltinPreset(preset);
    });

    const payload = JSON.parse(sessionStorage.getItem("hexatone_restored_preset_payload"));
    expect(payload.source).toBe("builtin");
    expect(payload.name).toBe("Sabat mock");
    expect(payload.preset.midiin_device).toBeUndefined();
    expect(payload.preset.midiin_controller_override).toBe("lumatone");
    expect(payload.preset.midiin_mapping_target).toBe("hex_layout");
    expect(payload.preset.midiin_mpe_input).toBe(false);
    expect(payload.preset.midiin_bend_range).toBe("28/27");
    expect(payload.preset.midiin_scale_bend_range).toBe(48);
    expect(payload.preset.wheel_to_recent).toBe(true);
    expect(payload.preset.output_mts).toBeUndefined();
    expect(payload.preset.midi_device).toBeUndefined();
    expect(payload.preset.lumatone_anchor_note).toBe(41);
    expect(payload.preset.lumatone_anchor_channel).toBe(2);
  });

  it("returns to blank settings instead of reloading when the last user preset is deleted", async () => {
    const { loadUserTunings } = await import("../../hexatone_tab/user-tunings.js");
    loadUserTunings.mockReturnValue([]);

    const setSettings = vi.fn();
    const bumpPresetRuntimeReset = vi.fn();
    const onPresetModulationLibraryLoaded = vi.fn();
    const setPresetModulationLibrary = vi.fn();
    const prepare = vi.fn();
    let lastHook = null;

    const Harness = () => {
      const hook = usePresets(
        {
          name: "Loaded User Tuning",
          scale: ["100.", "1200."],
          note_names: ["A", "B"],
          note_colors: ["#ffffff", "#eeeeee"],
          fundamental: 440,
          reference_degree: 0,
          key_labels: "note_names",
          midiin_device: "input-1",
        },
        setSettings,
        {
          synthRef: { current: { prepare } },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset,
          currentModulationLibrary: [],
          setPresetModulationLibrary,
          onPresetModulationLibraryLoaded,
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await act(async () => {
      lastHook.onClearUserPresets();
    });

    expect(setPresetModulationLibrary).toHaveBeenCalledWith([]);
    expect(onPresetModulationLibraryLoaded).toHaveBeenCalledWith([]);
    expect(setSettings).toHaveBeenCalledTimes(1);
    const nextSettings = setSettings.mock.calls[0][0]();
    expect(nextSettings.name).toBe("");
    expect(nextSettings.scale).toBeNull();
    expect(nextSettings.note_names).toBeNull();
    expect(nextSettings.note_colors).toBeNull();
    expect(nextSettings.midiin_device).toBe("input-1");
    expect(bumpPresetRuntimeReset).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("restores an unsaved generated user workspace as an active user source on reload", async () => {
    localStorage.setItem("hexatone_persist_on_reload", "true");
    sessionStorage.setItem("hexatone_preset_source", "user");

    let lastHook = null;

    const Harness = () => {
      const hook = usePresets(
        {
          name: "Generated 36edo",
          scale: ["33.333", "66.667", "1200."],
          fundamental: 440,
          reference_degree: 0,
        },
        vi.fn(),
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset: vi.fn(),
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(lastHook?.activeSource).toBe("user");
    });

    expect(lastHook?.activePresetName).toBeNull();
  });

  it("treats a restored non-built-in scale as an active user workspace when the preset source key is missing", async () => {
    localStorage.setItem("hexatone_persist_on_reload", "true");

    let lastHook = null;

    const Harness = () => {
      const hook = usePresets(
        {
          name: "36ed2",
          scale: ["33.333333", "66.666667", "1200."],
          fundamental: 440,
          reference_degree: 0,
        },
        vi.fn(),
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset: vi.fn(),
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(lastHook?.activeSource).toBe("user");
    });

    expect(lastHook?.activePresetName).toBeNull();
  });

  it("restores an unsaved generated workspace as a user source even when its name collides with a built-in preset", async () => {
    localStorage.setItem("hexatone_persist_on_reload", "true");
    sessionStorage.setItem("hexatone_preset_source", "user");
    sessionStorage.setItem("hexatone_preset_name", "36ed2");

    let lastHook = null;

    const Harness = () => {
      const hook = usePresets(
        {
          name: "36ed2",
          scale: ["33.333333", "66.666667", "1200."],
          fundamental: 440,
          reference_degree: 0,
        },
        vi.fn(),
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset: vi.fn(),
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(lastHook?.activeSource).toBe("user");
    });

    expect(lastHook?.activePresetName).toBeNull();
  });

  it("keeps a freshly loaded user tuning clean until the user actually edits it", async () => {
    const { loadUserTunings } = await import("../../hexatone_tab/user-tunings.js");
    const preset = {
      name: "User A",
      scale: ["100.", "1200."],
      note_names: ["A", "B"],
      note_colors: ["#ffffff", "#eeeeee"],
      key_labels: "note_names",
      key_colors_mode: "manual",
      auto_colors: false,
      spectrum_colors: false,
      fundamental: 440,
      reference_degree: 0,
    };
    loadUserTunings.mockReturnValue([preset]);

    let lastHook = null;

    const Harness = () => {
      const [liveSettings, setLiveSettings] = useState({
        name: "",
        scale: null,
        note_names: null,
        note_colors: null,
        key_labels: "heji",
        key_colors_mode: "auto",
        auto_colors: true,
        spectrum_colors: false,
        fundamental: 440,
        reference_degree: 0,
      });

      const hook = usePresets(
        liveSettings,
        (updater) => {
          setLiveSettings((previous) =>
            typeof updater === "function" ? updater(previous) : updater,
          );
        },
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset: vi.fn(),
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await act(async () => {
      lastHook.onLoadCustomPreset(preset);
    });

    await waitFor(() => {
      expect(lastHook?.activeSource).toBe("user");
      expect(lastHook?.activePresetName).toBe("User A");
      expect(lastHook?.isPresetDirty).toBe(false);
    });
  });

  it("keeps a freshly loaded built-in tuning clean until the user actually edits it", async () => {
    const preset = {
      name: "Preset A",
      scale: ["100.", "1200."],
      note_names: ["A", "B"],
      note_colors: ["#ffffff", "#eeeeee"],
      key_labels: "note_names",
      key_colors_mode: "manual",
      auto_colors: false,
      spectrum_colors: false,
      fundamental: 440,
      reference_degree: 0,
    };

    let lastHook = null;

    const Harness = () => {
      const [liveSettings, setLiveSettings] = useState({
        name: "",
        scale: null,
        note_names: null,
        note_colors: null,
        key_labels: "heji",
        key_colors_mode: "auto",
        auto_colors: true,
        spectrum_colors: false,
        fundamental: 440,
        reference_degree: 0,
      });

      const hook = usePresets(
        liveSettings,
        (updater) => {
          setLiveSettings((previous) =>
            typeof updater === "function" ? updater(previous) : updater,
          );
        },
        {
          synthRef: { current: null },
          onUserInteraction: vi.fn(),
          bumpImportCount: vi.fn(),
          bumpPresetRuntimeReset: vi.fn(),
          currentModulationLibrary: [],
          setPresetModulationLibrary: vi.fn(),
          onPresetModulationLibraryLoaded: vi.fn(),
        },
      );

      useEffect(() => {
        lastHook = hook;
      }, [hook]);

      return null;
    };

    render(<Harness />);

    await act(async () => {
      lastHook.onLoadBuiltinPreset(preset);
    });

    await waitFor(() => {
      expect(lastHook?.activeSource).toBe("builtin");
      expect(lastHook?.activePresetName).toBe("Preset A");
      expect(lastHook?.isPresetDirty).toBe(false);
    });
  });
});


describe("controller MPE across tuning preset loads", () => {
  it.each(["builtin", "user"])("preserves Exquis MPE and bypass through %s loads", async (source) => {
    let hook, current;
    const Harness = () => {
      const [settings, setSettings] = useState({ name: "Before", scale: ["1200."],
        fundamental: 440, reference_degree: 0, midiin_controller_override: "exquis",
        midiin_mpe_input: true, midiin_bend_bypass: false });
      current = settings;
      hook = usePresets(settings, setSettings, { synthRef: { current: null },
        onUserInteraction: vi.fn(), currentModulationLibrary: [], setPresetModulationLibrary: vi.fn() });
      return null;
    };
    render(<Harness />);
    for (const anchors of [{}, { lumatone_anchor_note: 41 }, { exquis_anchor_note: 19 }]) {
      const preset = { name: "After", scale: ["700.", "1200."], fundamental: 440,
        reference_degree: 0, midiin_mpe_input: false, ...anchors };
      await act(async () => {
        if (source === "builtin") hook.onLoadBuiltinPreset(preset);
        else hook.onLoadCustomPreset(preset);
      });
      expect(current.midiin_mpe_input).toBe(true);
      expect(current.midiin_bend_bypass).toBe(false);
      const payload = JSON.parse(sessionStorage.getItem("hexatone_restored_preset_payload"));
      expect(payload.preset.midiin_mpe_input).toBe(true);
    }
  });
});

describe("tuning dirty state and controller identity", () => {
  it("does not mark a restored tuning as edited when its controller is detected later", async () => {
    const { isDirty, snapshotOf } = await import("./use-presets.js");
    // A tuning without its own Lumatone anchor, restored before MIDI connected.
    const restored = { name: "T", scale: ["1200."], equivSteps: 1, midiin_controller_override: "auto",
      midiin_anchor_note: 60, midiin_anchor_channel: 1 };
    const snapshot = snapshotOf(restored, [], "auto");
    // The Lumatone connects and its stored anchor is applied.
    const connected = { ...restored, midiin_anchor_note: 41, midiin_anchor_channel: 3 };
    expect(isDirty(snapshot, connected, [], "lumatone")).toBe(false);
    expect(isDirty(snapshot, { ...connected, scale: ["1100.", "1200."] }, [], "lumatone")).toBe(true);
  });

  it("still tracks Lumatone anchor edits for a tuning loaded with the Lumatone connected", async () => {
    const { isDirty, snapshotOf } = await import("./use-presets.js");
    const loaded = { name: "T", scale: ["1200."], equivSteps: 1, midiin_anchor_note: 41, midiin_anchor_channel: 3 };
    const snapshot = snapshotOf(loaded, [], "lumatone");
    expect(isDirty(snapshot, loaded, [], "lumatone")).toBe(false);
    expect(isDirty(snapshot, { ...loaded, midiin_anchor_note: 45 }, [], "lumatone")).toBe(true);
  });
});

describe("tuning filters", () => {
  beforeEach(() => {
    saveUserTunings([]);
    vi.mocked(loadUserTunings).mockImplementation(() => userTuningStore.records);
    sessionStorage.clear();
    localStorage.clear();
  });
  const triad = [{ name: "Triad", degrees: [0, 4, 7] }];

  const renderHook = (initial) => {
    const state = {};
    const Harness = () => {
      const [settings, setSettings] = useState(initial);
      state.settings = settings;
      state.setSettings = setSettings;
      state.hook = usePresets(settings, setSettings, { synthRef: { current: null },
        onUserInteraction: vi.fn(), currentModulationLibrary: [], setPresetModulationLibrary: vi.fn() });
      return null;
    };
    render(<Harness />);
    return state;
  };

  it("saves a filter straight into the active user tuning, keeping other edits unsaved", async () => {
    saveUserTunings([{ name: "Mine", scale: ["2/1"], fundamental: 440 }]);
    const state = renderHook({ name: "Mine", scale: ["2/1"], fundamental: 440 });
    await act(async () => state.hook.onSaveCustomPreset({ name: "Mine", scale: ["2/1"] }));
    await act(async () => state.hook.onSaveTuningFilters(triad));
    expect(state.settings.degree_filters).toEqual(triad);
    expect(loadUserTunings()[0].degree_filters).toEqual(triad);
    expect(state.hook.isPresetDirty).toBe(false);
    expect(JSON.parse(sessionStorage.getItem("hexatone_restored_preset_payload")).preset.degree_filters)
      .toEqual(triad);

    await act(async () => state.setSettings(s => ({ ...s, fundamental: 432 })));
    await act(async () => state.hook.onSaveTuningFilters([]));
    expect(loadUserTunings()[0]).toMatchObject({ fundamental: 440 });
    expect(loadUserTunings()[0].degree_filters ?? []).toEqual([]);
    expect(state.hook.isPresetDirty).toBe(true);
  });

  it("marks a built-in tuning as changed until it is saved", async () => {
    const state = renderHook({ name: "", scale: null });
    await act(async () => state.hook.onLoadBuiltinPreset({ name: "Preset A" }));
    expect(state.hook.isPresetDirty).toBe(false);
    await act(async () => state.hook.onSaveTuningFilters(triad));
    expect(state.hook.isPresetDirty).toBe(true);
    expect(loadUserTunings()).toEqual([]);
  });

  it("keeps a built-in tuning's filters through a reload, still marked as changed", async () => {
    const first = renderHook({ name: "", scale: null });
    await act(async () => first.hook.onLoadBuiltinPreset({ name: "Preset A" }));
    await act(async () => first.hook.onSaveTuningFilters(triad));
    // A reload starts from session settings, then restores the stored tuning.
    const reloaded = renderHook({ name: "Preset A", scale: ["100.", "1200."] });
    await waitFor(() => expect(reloaded.settings.degree_filters).toEqual(triad));
    expect(reloaded.hook.activeSource).toBe("builtin");
    expect(reloaded.hook.isPresetDirty).toBe(true);
  });

  it("does not carry filters into the next tuning", async () => {
    const state = renderHook({ name: "Old", scale: ["2/1"], degree_filters: triad });
    await act(async () => state.hook.onLoadBuiltinPreset({ name: "Preset A" }));
    expect(state.settings.degree_filters).toEqual([]);
  });
});
