/**
 * Tests for input/controller-anchor.js
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  getControllerMode,
  loadSavedAnchor,
  loadSavedAnchorChannel,
  loadControllerPrefs,
  saveAnchor,
  saveAnchorChannel,
  saveControllerPref,
  loadAnchorSettingsUpdate,
  saveAnchorFromLearn,
} from "./controller-anchor.js";
import { getControllerById } from "../controllers/registry.js";

// ── Mock controllers ──────────────────────────────────────────────────────────

// Single-channel controller (no anchorChannelDefault)
const AXIS49 = {
  id: "axis49",
  anchorDefault: 53,
  anchorChannelDefault: undefined,
  mpeInputPolicy: "never",
};

const GENERIC = {
  id: "generic",
  anchorDefault: 60,
  anchorChannelDefault: undefined,
  mpeInputPolicy: "never",
};

// Channel-aware controller (Lumatone)
const LUMATONE = {
  id: "lumatone",
  anchorDefault: 26,
  anchorChannelDefault: 3,
  mpeInputPolicy: "never",
};

// Mode-aware AXIS-49 (matches the real registry entry)
const AXIS49_MODES = {
  id: "axis49",
  anchorDefault: 53,
  anchorChannelDefault: undefined,
  mpeInputPolicy: "never",
  defaultMode: "layout2d",
  modes: {
    layout2d: {
      defaultPrefs: {
        anchorNote: 53,
        midi_passthrough: false,
      },
    },
    bypass: {
      defaultPrefs: {
        anchorNote: 50,
        midi_passthrough: true,
      },
    },
  },
  resolveMode: (settings = {}) => (settings.midi_passthrough ? "bypass" : "layout2d"),
};

// Shared helper: builds a minimal mode-aware single-channel mock
function makeSingleChannelModes(id, layout2dNote, bypassNote = 60) {
  return {
    id,
    anchorDefault: layout2dNote,
    anchorChannelDefault: undefined,
    mpeInputPolicy: "never",
    defaultMode: "layout2d",
    modes: {
      layout2d: { defaultPrefs: { anchorNote: layout2dNote, midi_passthrough: false } },
      bypass: { defaultPrefs: { anchorNote: bypassNote, midi_passthrough: true } },
    },
    resolveMode: (settings = {}) => (settings.midi_passthrough ? "bypass" : "layout2d"),
  };
}

const TS41_MODES = makeSingleChannelModes("ts41", 36);
const PUSH2_MODES = makeSingleChannelModes("push2", 36);
const LAUNCHPAD_MODES = makeSingleChannelModes("launchpad", 36);
const GENERIC_MODES = makeSingleChannelModes("generic", 60);
GENERIC_MODES.anchorChannelDefault = 1;
GENERIC_MODES.supportsSequentialChannelOffset = true;
GENERIC_MODES.modes.layout2d.defaultPrefs.anchorChannel = 1;
GENERIC_MODES.modes.bypass.defaultPrefs.anchorChannel = 1;

// Mode-aware Lumatone (matches the real registry entry)
const LUMATONE_MODES = {
  id: "lumatone",
  anchorDefault: 26,
  anchorChannelDefault: 3,
  mpeInputPolicy: "never",
  sequentialTransposeDefault: null, // null = equave per channel
  sequentialLegacyDefault: true, // wrap channels 9–16 → 1–8
  defaultMode: "layout2d",
  modes: {
    layout2d: {
      defaultPrefs: {
        anchorNote: 26,
        anchorChannel: 3,
        midi_passthrough: false,
      },
    },
    bypass: {
      defaultPrefs: {
        anchorNote: 60,
        anchorChannel: 4,
        midiin_steps_per_channel: null,
        midiin_channel_legacy: false,
        midi_passthrough: true,
      },
    },
  },
  resolveMode: (settings = {}) => (settings.midi_passthrough ? "bypass" : "layout2d"),
};

const TONALPLEXUS_MODES = {
  id: "tonalplexus",
  anchorDefault: 7,
  anchorChannelDefault: 9,
  mpeInputPolicy: "never",
  sequentialTransposeDefault: null,
  sequentialChannelGroupSize: 1,
  sequentialLegacyDefault: false,
  defaultMode: "blocks41",
  modes: {
    blocks41: {
      defaultPrefs: {
        anchorNote: 7,
        anchorChannel: 9,
        midi_passthrough: true,
        tonalplexus_input_mode: "blocks_41",
      },
    },
    layout205: {
      defaultPrefs: {
        anchorNote: 7,
        anchorChannel: 9,
        midi_passthrough: false,
        tonalplexus_input_mode: "layout_205",
      },
    },
  },
  resolveMode: (settings = {}) =>
    settings.tonalplexus_input_mode === "layout_205" ? "layout205" : "blocks41",
};

// MPE controller (LinnStrument) — user-configurable voice channel range
const LINNSTRUMENT = {
  id: "linnstrument",
  anchorDefault: 30,
  anchorChannelDefault: undefined,
  mpeInputPolicy: "always",
  mpeVoiceChannels: null,
};

const HAKEN = {
  id: "hakenaudio",
  anchorDefault: 60,
  anchorChannelDefault: undefined,
  mpeInputPolicy: "always",
  mpeVoiceChannels: null,
  mpeMemberChannelBounds: {
    min: 2,
    max: 14,
    defaultLo: 2,
    defaultHi: 14,
  },
  defaultMode: "layout2d",
  modes: {
    layout2d: {
      defaultPrefs: {
        anchorNote: 60,
        midi_passthrough: false,
        midiin_mpe_input: true,
        midiin_mapping_target: "scale",
        midiin_scale_bend_range: 96,
        mpe_mode: "standard",
        mpe_pitchbend_range: 96,
        mpe_pitchbend_range_manager: 2,
      },
    },
    bypass: {
      defaultPrefs: {
        anchorNote: 60,
        midi_passthrough: true,
        midiin_mpe_input: true,
        midiin_mapping_target: "scale",
        midiin_scale_bend_range: 96,
        mpe_mode: "standard",
        mpe_pitchbend_range: 96,
        mpe_pitchbend_range_manager: 2,
      },
    },
  },
  resolveMode: (settings = {}) => (settings.midi_passthrough ? "bypass" : "layout2d"),
};

// MPE controller with fixed hardware voice channel range + passthrough default (Exquis)
const EXQUIS = {
  id: "exquis",
  anchorDefault: 19,
  anchorChannelDefault: undefined,
  mpeInputPolicy: "optional",
  mpeVoiceChannels: { lo: 2, hi: 15 },
  defaultMode: "mpe",
  modes: {
    layout2d: {
      defaultPrefs: {
        anchorNote: 19,
        midi_passthrough: false,
        midiin_mpe_input: true,
      },
    },
    bypass: {
      defaultPrefs: {
        anchorNote: 19,
        midi_passthrough: true,
        midiin_mpe_input: false,
      },
    },
  },
  resolveMode: (settings = {}) => (settings.midi_passthrough ? "bypass" : "layout2d"),
};

beforeEach(() => {
  localStorage.clear();
});

describe("getControllerMode", () => {
  it("defaults Exquis to layout2d mode on first connect", () => {
    expect(getControllerMode(EXQUIS)).toBe("layout2d");
  });

  it("uses the stored active mode when present", () => {
    localStorage.setItem("exquis__active_mode", "bypass");
    expect(getControllerMode(EXQUIS)).toBe("bypass");
  });
});

// ── loadSavedAnchor ───────────────────────────────────────────────────────────

describe("loadSavedAnchor", () => {
  it("returns anchorDefault when nothing is stored", () => {
    expect(loadSavedAnchor(AXIS49)).toBe(53);
  });

  it("returns the stored value when present", () => {
    localStorage.setItem("axis49_anchor", "60");
    expect(loadSavedAnchor(AXIS49)).toBe(60);
  });

  it("returns 0 correctly (does not collapse to anchorDefault)", () => {
    localStorage.setItem("axis49_anchor", "0");
    expect(loadSavedAnchor(AXIS49)).toBe(0);
  });

  it("works for Lumatone", () => {
    localStorage.setItem("lumatone_anchor", "30");
    expect(loadSavedAnchor(LUMATONE)).toBe(30);
  });

  it("falls back to Lumatone anchorDefault when nothing stored", () => {
    expect(loadSavedAnchor(LUMATONE)).toBe(26);
  });

  it("loads Exquis anchors per mode", () => {
    localStorage.setItem("exquis__layout2d__anchor", "21");
    localStorage.setItem("exquis__bypass__anchor", "9");
    localStorage.setItem("exquis__active_mode", "layout2d");
    expect(loadSavedAnchor(EXQUIS)).toBe(21);
    localStorage.setItem("exquis__active_mode", "bypass");
    expect(loadSavedAnchor(EXQUIS)).toBe(9);
  });

  it("falls back to legacy Exquis anchor if no mode-specific anchor exists", () => {
    localStorage.setItem("exquis_anchor", "17");
    expect(loadSavedAnchor(EXQUIS)).toBe(17);
  });
});

// ── loadSavedAnchorChannel ────────────────────────────────────────────────────

describe("loadSavedAnchorChannel", () => {
  it("returns null for single-channel controllers", () => {
    expect(loadSavedAnchorChannel(AXIS49)).toBeNull();
  });

  it("returns anchorChannelDefault when nothing stored (Lumatone)", () => {
    expect(loadSavedAnchorChannel(LUMATONE)).toBe(3);
  });

  it("returns stored channel when present", () => {
    localStorage.setItem("lumatone_anchor_channel", "2");
    expect(loadSavedAnchorChannel(LUMATONE)).toBe(2);
  });

  it("returns channel 1 correctly (does not collapse to anchorChannelDefault)", () => {
    localStorage.setItem("lumatone_anchor_channel", "1");
    expect(loadSavedAnchorChannel(LUMATONE)).toBe(1);
  });
});

// ── saveAnchor ────────────────────────────────────────────────────────────────

describe("saveAnchor", () => {
  it("writes to localStorage under the correct key", () => {
    saveAnchor(AXIS49, 72);
    expect(localStorage.getItem("axis49_anchor")).toBe("72");
  });

  it("saves 0 correctly", () => {
    saveAnchor(AXIS49, 0);
    expect(localStorage.getItem("axis49_anchor")).toBe("0");
  });

  it("stores Exquis anchor in the active mode bucket", () => {
    saveAnchor(EXQUIS, 22, { midi_passthrough: false });
    saveAnchor(EXQUIS, 11, { midi_passthrough: true });
    expect(localStorage.getItem("exquis__layout2d__anchor")).toBe("22");
    expect(localStorage.getItem("exquis__bypass__anchor")).toBe("11");
  });
});

// ── saveAnchorChannel ─────────────────────────────────────────────────────────

describe("saveAnchorChannel", () => {
  it("writes to localStorage under the correct key for Lumatone", () => {
    saveAnchorChannel(LUMATONE, 5);
    expect(localStorage.getItem("lumatone_anchor_channel")).toBe("5");
  });

  it("is a no-op for single-channel controllers", () => {
    saveAnchorChannel(AXIS49, 2);
    expect(localStorage.getItem("axis49_anchor_channel")).toBeNull();
  });
});

describe("saveControllerPref", () => {
  it("stores Exquis geometry-switch prefs in the target mode bucket and remembers the mode", () => {
    saveControllerPref(
      EXQUIS,
      "midi_passthrough",
      true,
      { midi_passthrough: false },
      { midi_passthrough: true },
    );
    expect(localStorage.getItem("exquis__bypass__midi_passthrough")).toBe("true");
    expect(localStorage.getItem("exquis__active_mode")).toBe("bypass");
  });

  it("stores input mode per controller in the target mode bucket", () => {
    saveControllerPref(
      LUMATONE_MODES,
      "midiin_mapping_target",
      "scale",
      { midi_passthrough: false },
      { midiin_mapping_target: "scale" },
    );
    expect(localStorage.getItem("lumatone__layout2d__midiin_mapping_target")).toBe("scale");
    expect(localStorage.getItem("lumatone__active_mode")).toBe("layout2d");
  });
});

// ── loadAnchorSettingsUpdate ──────────────────────────────────────────────────

describe("loadAnchorSettingsUpdate", () => {
  it("returns midiin_anchor_note and mpe=false from anchorDefault when nothing stored", () => {
    const update = loadAnchorSettingsUpdate(AXIS49);
    expect(update).toMatchObject({ midiin_anchor_note: 53, midiin_mpe_input: false });
  });

  it("returns midiin_anchor_note from stored value", () => {
    localStorage.setItem("axis49_anchor", "48");
    const update = loadAnchorSettingsUpdate(AXIS49);
    expect(update.midiin_anchor_note).toBe(48);
    expect(update.midiin_mpe_input).toBe(false);
  });

  it("sets midiin_mpe_input=true for MPE controllers", () => {
    const update = loadAnchorSettingsUpdate(LINNSTRUMENT);
    expect(update.midiin_anchor_note).toBe(30);
    expect(update.midiin_mpe_input).toBe(true);
  });

  it("returns anchor note and channel for channel-aware controllers", () => {
    const update = loadAnchorSettingsUpdate(LUMATONE);
    expect(update.midiin_anchor_note).toBe(26);
    expect(update.midiin_anchor_channel).toBe(3);
    expect(update.midiin_mpe_input).toBe(false);
  });

  it("ignores stale stored MPE input prefs for Lumatone", () => {
    localStorage.setItem("lumatone_midiin_mpe_input", "true");
    const update = loadAnchorSettingsUpdate(LUMATONE);
    expect(update.midiin_mpe_input).toBe(false);
  });

  it("restores saved channel for Lumatone", () => {
    localStorage.setItem("lumatone_anchor", "10");
    localStorage.setItem("lumatone_anchor_channel", "4");
    const update = loadAnchorSettingsUpdate(LUMATONE);
    expect(update.midiin_anchor_note).toBe(10);
    expect(update.midiin_anchor_channel).toBe(4);
  });

  it("does not include lumatone_center_channel for single-channel controllers", () => {
    const update = loadAnchorSettingsUpdate(AXIS49);
    expect(update).not.toHaveProperty("lumatone_center_channel");
    expect(update).not.toHaveProperty("lumatone_center_note");
  });

  it("resets the sequential anchor channel to 1 for single-channel controllers", () => {
    const update = loadAnchorSettingsUpdate(GENERIC);
    expect(update.midiin_anchor_channel).toBe(1);
    expect(update).not.toHaveProperty("lumatone_center_channel");
  });

  it("keeps an interval saved before Custom Pitch Bending Interval existed", () => {
    const exquis = getControllerById("exquis");
    expect(loadControllerPrefs(exquis).midiin_custom_bend_interval).toBe(false);
    localStorage.setItem("exquis_midiin_bend_range", "9/8");
    expect(loadControllerPrefs(exquis)).toMatchObject({ midiin_bend_range: "9/8", midiin_custom_bend_interval: true });
    // An explicit choice wins, and the default interval is not a choice.
    localStorage.setItem("exquis_midiin_custom_bend_interval", "false");
    expect(loadControllerPrefs(exquis).midiin_custom_bend_interval).toBe(false);
    localStorage.clear();
    localStorage.setItem("exquis_midiin_bend_range", "28/27");
    expect(loadControllerPrefs(exquis).midiin_custom_bend_interval).toBe(false);
    // Controllers without MPE input never need it.
    localStorage.setItem("generic_midiin_bend_range", "9/8");
    expect(loadControllerPrefs(GENERIC).midiin_custom_bend_interval).toBe(false);
  });

  it("loads LinnStrument's own MPE zone rather than keeping another controller's", () => {
    const update = loadAnchorSettingsUpdate(getControllerById("linnstrument"), { midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 8 });
    expect(update).toMatchObject({ midiin_mpe_input_manager_ch: "off", midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 16 });
  });

  it("applies controller-specific configurable MPE member-channel defaults for Haken Continuum", () => {
    const update = loadAnchorSettingsUpdate(HAKEN);
    const prefs = loadControllerPrefs(HAKEN);
    expect(update.midiin_mpe_input).toBe(true);
    expect(update.midiin_mpe_lo_ch).toBe(2);
    expect(update.midiin_mpe_hi_ch).toBe(14);
    expect(update.midiin_mapping_target).toBe("scale");
    expect(update.midiin_scale_bend_range).toBe(96);
    // MPE Output settings belong to the output synth, not the input controller.
    expect(update).not.toHaveProperty("mpe_mode");
    expect(update).not.toHaveProperty("mpe_pitchbend_range");
    expect(update).not.toHaveProperty("mpe_pitchbend_range_manager");
    expect(prefs.hakenaudio_x_glide_mode).toBe("pitch_bending");
    expect(prefs.hakenaudio_x_glide_shaping).toBe(100);
    expect(prefs.hakenaudio_pressure_velocity).toBe(64);
    expect(prefs.hakenaudio_note_off_delay).toBe(45);
    expect(prefs.hakenaudio_raster_throttle_ms).toBe(35);
    expect(prefs.hakenaudio_raster_stability).toBe(50);
  });

  it("restores Haken's saved member channels, not another controller's", () => {
    saveControllerPref(HAKEN, "midiin_mpe_lo_ch", 3);
    saveControllerPref(HAKEN, "midiin_mpe_hi_ch", 12);
    const update = loadAnchorSettingsUpdate(HAKEN, { midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 16 });
    expect(update.midiin_mpe_lo_ch).toBe(3);
    expect(update.midiin_mpe_hi_ch).toBe(12);
  });

  it("forces Haken Continuum MPE on even if a saved false value exists", () => {
    localStorage.setItem("hakenaudio_midiin_mpe_input", "false");
    const update = loadAnchorSettingsUpdate(HAKEN, {
      midiin_mpe_input: false,
    });
    expect(update.midiin_mpe_input).toBe(true);
  });

  it("auto-applies fixed mpe channel range for controllers with mpeVoiceChannels", () => {
    const update = loadAnchorSettingsUpdate(EXQUIS);
    expect(update.midiin_mpe_input).toBe(true);
    expect(update.midi_passthrough).toBe(false);
    expect(update.midiin_mpe_lo_ch).toBe(2);
    expect(update.midiin_mpe_hi_ch).toBe(15);
  });

  it("defaults Exquis to 2D geometry on first connect when nothing is stored", () => {
    const update = loadAnchorSettingsUpdate(EXQUIS, {
      midiin_mpe_input: false,
      midi_passthrough: false,
    });
    expect(update.midiin_mpe_input).toBe(true);
  });

  it("loads Exquis bypass mode when it is the stored active mode", () => {
    localStorage.setItem("exquis__active_mode", "bypass");
    localStorage.setItem("exquis__bypass__anchor", "12");
    const update = loadAnchorSettingsUpdate(EXQUIS);
    expect(update.midi_passthrough).toBe(true);
    expect(update.midiin_mpe_input).toBe(false);
    expect(update.midiin_anchor_note).toBe(12);
  });

  it("keeps the same Exquis 2D anchor when toggling MPE inside 2D geometry", () => {
    saveAnchor(EXQUIS, 23, { midi_passthrough: false, midiin_mpe_input: true });
    const update = loadAnchorSettingsUpdate(EXQUIS, {
      midi_passthrough: false,
      midiin_mpe_input: false,
    });
    expect(update.midiin_anchor_note).toBe(23);
  });

  it("defaults midi_passthrough to false for controllers without passthroughDefault", () => {
    const update = loadAnchorSettingsUpdate(AXIS49);
    expect(update.midi_passthrough).toBe(false);
  });

  it("defaults LinnStrument bypass to 48 semitones with a custom 1600-cent span until edited", () => {
    const linn = getControllerById("linnstrument");
    const bypass = { midi_passthrough: true };
    expect(loadAnchorSettingsUpdate(linn, bypass)).toMatchObject({
      midiin_mpe_input: true,
      midiin_scale_bend_range: 48,
      midiin_custom_bend_interval: true,
      midiin_bend_range: "1600.",
    });
    saveControllerPref(linn, "midiin_custom_bend_interval", false, bypass);
    expect(loadAnchorSettingsUpdate(linn, bypass).midiin_custom_bend_interval).toBe(false);
  });

  it("defaults LinnStrument User Firmware pitch bend to off", () => {
    const update = loadAnchorSettingsUpdate(getControllerById("linnstrument"));
    expect(update.midiin_bend_range).toBe("1/1");
    expect(update.linnstrument_channel_allocation).toBe("channel_per_note");
    expect(update.midiin_steps_per_channel).toBe(0);
    expect(update.midiin_channel_legacy).toBe(false);
    expect(update.linnstrument_pitch_bend_mode).toBe("off");
    expect(update.linnstrument_pitch_bend_shape).toBe(60);
  });

  it("keeps each controller's own Pitch Bending Interval and wheel settings, per mode", () => {
    const linn = getControllerById("linnstrument");
    const lumatone = getControllerById("lumatone");
    const bypass = { midi_passthrough: true };
    saveControllerPref(linn, "midiin_bend_range", "64/63", bypass);
    saveControllerPref(linn, "wheel_to_recent", false, bypass);
    saveControllerPref(lumatone, "midi_wheel_semitones", 12, { midi_passthrough: false });
    expect(loadAnchorSettingsUpdate(linn, bypass)).toMatchObject({ midiin_bend_range: "64/63", wheel_to_recent: false });
    // LinnStrument 2D keeps its own default; the old shared value is not used.
    localStorage.setItem("midiin_bend_range", "9/8");
    expect(loadAnchorSettingsUpdate(linn, { midi_passthrough: false }).midiin_bend_range).toBe("1/1");
    expect(loadAnchorSettingsUpdate(lumatone, { midi_passthrough: false }))
      .toMatchObject({ midiin_bend_range: "28/27", wheel_to_recent: true, midi_wheel_semitones: 12 });
  });

  it("preserves a saved LinnStrument UF pitch bend mode", () => {
    localStorage.setItem("linnstrument_linnstrument_pitch_bend_mode", "follow_scale_geometry");
    const update = loadAnchorSettingsUpdate(getControllerById("linnstrument"));
    expect(update.linnstrument_pitch_bend_mode).toBe("follow_scale_geometry");
  });

  it("preserves a saved LinnStrument UF pitch bend shape", () => {
    localStorage.setItem("linnstrument_linnstrument_pitch_bend_shape", "73");
    const update = loadAnchorSettingsUpdate(getControllerById("linnstrument"));
    expect(update.linnstrument_pitch_bend_shape).toBe(73);
  });
});

// ── saveAnchorFromLearn ───────────────────────────────────────────────────────

describe("saveAnchorFromLearn", () => {
  it("saves to localStorage and returns the settings update", () => {
    const update = saveAnchorFromLearn(AXIS49, 65, 1);
    expect(localStorage.getItem("axis49_anchor")).toBe("65");
    expect(update.midiin_anchor_note).toBe(65);
    expect(update.midiin_anchor_channel).toBe(1);
    expect(update).not.toHaveProperty("lumatone_center_channel");
  });

  it("returns anchor note and channel for channel-aware controllers", () => {
    const update = saveAnchorFromLearn(LUMATONE, 20, 2);
    expect(localStorage.getItem("lumatone_anchor")).toBe("20");
    expect(localStorage.getItem("lumatone_anchor_channel")).toBe("2");
    expect(update.midiin_anchor_note).toBe(20);
    expect(update.midiin_anchor_channel).toBe(2);
    expect(update).not.toHaveProperty("lumatone_center_channel");
    expect(update).not.toHaveProperty("lumatone_center_note");
  });

  it("saves note 0 correctly", () => {
    saveAnchorFromLearn(AXIS49, 0, 1);
    expect(localStorage.getItem("axis49_anchor")).toBe("0");
  });

  it("saves Exquis learned anchors into the current mode bucket", () => {
    saveAnchorFromLearn(EXQUIS, 18, 1, { midi_passthrough: false });
    saveAnchorFromLearn(EXQUIS, 8, 1, { midi_passthrough: true });
    expect(localStorage.getItem("exquis__layout2d__anchor")).toBe("18");
    expect(localStorage.getItem("exquis__bypass__anchor")).toBe("8");
  });

  it("saves Lumatone learned anchors into the correct mode bucket", () => {
    saveAnchorFromLearn(LUMATONE_MODES, 30, 2, { midi_passthrough: false });
    saveAnchorFromLearn(LUMATONE_MODES, 55, 5, { midi_passthrough: true });
    expect(localStorage.getItem("lumatone__layout2d__anchor")).toBe("30");
    expect(localStorage.getItem("lumatone__layout2d__anchor_channel")).toBe("2");
    expect(localStorage.getItem("lumatone__bypass__anchor")).toBe("60");
    expect(localStorage.getItem("lumatone__bypass__anchor_channel")).toBe("5");
  });
});

// ── Lumatone mode-aware prefs ─────────────────────────────────────────────────

describe("Lumatone mode-aware controller prefs", () => {
  it("defaults to layout2d mode on first connect", () => {
    expect(getControllerMode(LUMATONE_MODES)).toBe("layout2d");
  });

  it("resolves bypass mode from settings when no stored mode exists", () => {
    expect(getControllerMode(LUMATONE_MODES, { midi_passthrough: true })).toBe("bypass");
  });

  it("restores stored active mode on reconnect", () => {
    localStorage.setItem("lumatone__active_mode", "bypass");
    expect(getControllerMode(LUMATONE_MODES)).toBe("bypass");
  });

  it("loads default layout2d anchor note and channel when nothing stored", () => {
    const update = loadAnchorSettingsUpdate(LUMATONE_MODES);
    expect(update.midiin_anchor_note).toBe(26);
    expect(update.midiin_anchor_channel).toBe(3);
    expect(update.midi_passthrough).toBe(false);
  });

  it("ignores stale mode-scoped MPE prefs for Lumatone", () => {
    localStorage.setItem("lumatone__layout2d__midiin_mpe_input", "true");
    localStorage.setItem("lumatone__bypass__midiin_mpe_input", "true");
    const updateLayout = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: false });
    const updateBypass = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: true });
    expect(updateLayout.midiin_mpe_input).toBe(false);
    expect(updateBypass.midiin_mpe_input).toBe(false);
  });

  it("loads default bypass anchor note and channel when nothing stored", () => {
    localStorage.setItem("lumatone__active_mode", "bypass");
    const update = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: true });
    expect(update.midiin_anchor_note).toBe(60);
    expect(update.midiin_anchor_channel).toBe(4);
    expect(update.midi_passthrough).toBe(true);
  });

  it("loads saved layout2d anchor after user changes it", () => {
    saveAnchor(LUMATONE_MODES, 10, { midi_passthrough: false });
    saveAnchorChannel(LUMATONE_MODES, 2, { midi_passthrough: false });
    const update = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: false });
    expect(update.midiin_anchor_note).toBe(10);
    expect(update.midiin_anchor_channel).toBe(2);
  });

  it("switches anchor when toggling between layout2d and bypass", () => {
    saveAnchor(LUMATONE_MODES, 15, { midi_passthrough: false });
    saveAnchorChannel(LUMATONE_MODES, 2, { midi_passthrough: false });
    saveAnchor(LUMATONE_MODES, 48, { midi_passthrough: true });
    saveAnchorChannel(LUMATONE_MODES, 5, { midi_passthrough: true });

    const update2d = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: false });
    expect(update2d.midiin_anchor_note).toBe(15);
    expect(update2d.midiin_anchor_channel).toBe(2);

    const updateBypass = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: true });
    expect(updateBypass.midiin_anchor_note).toBe(60);
    expect(updateBypass.midiin_anchor_channel).toBe(5);
  });

  it("saves mode-scoped prefs and remembers the active mode", () => {
    saveControllerPref(
      LUMATONE_MODES,
      "midi_passthrough",
      true,
      { midi_passthrough: false },
      { midi_passthrough: true },
    );
    expect(localStorage.getItem("lumatone__bypass__midi_passthrough")).toBe("true");
    expect(localStorage.getItem("lumatone__active_mode")).toBe("bypass");
  });

  it("falls back to legacy flat anchor if no mode-specific anchor exists", () => {
    localStorage.setItem("lumatone_anchor", "33");
    localStorage.setItem("lumatone_anchor_channel", "2");
    const update = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: false });
    expect(update.midiin_anchor_note).toBe(33);
    expect(update.midiin_anchor_channel).toBe(2);
  });

  it("applies sequential transposition defaults in layout2d mode", () => {
    const update = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: false });
    expect(update.midiin_steps_per_channel).toBe(null); // equave per channel
    expect(update.midiin_channel_legacy).toBe(true);
  });

  it("defaults Lumatone bypass to equave transposition without legacy channel wrapping", () => {
    const update = loadAnchorSettingsUpdate(LUMATONE_MODES, { midi_passthrough: true });
    expect(update.midiin_steps_per_channel).toBe(null);
    expect(update.midiin_channel_group_size).toBeUndefined();
    expect(update.midiin_channel_legacy).toBe(false);
  });
});

describe("AXIS-49 mode-aware controller prefs", () => {
  it("defaults to layout2d on first connect", () => {
    expect(getControllerMode(AXIS49_MODES)).toBe("layout2d");
  });

  it("resolves bypass from settings when nothing stored", () => {
    expect(getControllerMode(AXIS49_MODES, { midi_passthrough: true })).toBe("bypass");
  });

  it("restores stored mode on reconnect", () => {
    localStorage.setItem("axis49__active_mode", "bypass");
    expect(getControllerMode(AXIS49_MODES)).toBe("bypass");
  });

  it("loads default layout2d anchor (note 53) on first connect", () => {
    const update = loadAnchorSettingsUpdate(AXIS49_MODES);
    expect(update.midiin_anchor_note).toBe(53);
    expect(update.midi_passthrough).toBe(false);
  });

  it("loads default bypass anchor (note 50) when settings say passthrough", () => {
    const update = loadAnchorSettingsUpdate(AXIS49_MODES, { midi_passthrough: true });
    expect(update.midiin_anchor_note).toBe(50);
    expect(update.midi_passthrough).toBe(true);
  });

  it("switches anchor when toggling between modes", () => {
    saveAnchor(AXIS49_MODES, 40, { midi_passthrough: false });
    saveAnchor(AXIS49_MODES, 60, { midi_passthrough: true });

    const update2d = loadAnchorSettingsUpdate(AXIS49_MODES, { midi_passthrough: false });
    expect(update2d.midiin_anchor_note).toBe(40);

    const updateBypass = loadAnchorSettingsUpdate(AXIS49_MODES, { midi_passthrough: true });
    expect(updateBypass.midiin_anchor_note).toBe(60);
  });

  it("saves into mode-scoped storage key", () => {
    saveAnchor(AXIS49_MODES, 45, { midi_passthrough: false });
    expect(localStorage.getItem("axis49__layout2d__anchor")).toBe("45");
    saveAnchor(AXIS49_MODES, 55, { midi_passthrough: true });
    expect(localStorage.getItem("axis49__bypass__anchor")).toBe("55");
  });

  it("falls back to legacy flat anchor if no mode-specific anchor exists", () => {
    localStorage.setItem("axis49_anchor", "30");
    const update = loadAnchorSettingsUpdate(AXIS49_MODES, { midi_passthrough: false });
    expect(update.midiin_anchor_note).toBe(30);
  });
});

describe("Tonal Plexus mode-aware controller prefs", () => {
  it("loads the default 41-slot TPX anchor and block grouping", () => {
    const update = loadAnchorSettingsUpdate(TONALPLEXUS_MODES, {
      tonalplexus_input_mode: "blocks_41",
    });
    expect(update.midiin_anchor_note).toBe(7);
    expect(update.midiin_anchor_channel).toBe(9);
    expect(update.midiin_mapping_target).toBe("hex_layout");
    expect(update.midiin_steps_per_channel).toBe(null);
    expect(update.midiin_channel_group_size).toBe(1);
    expect(update.midiin_channel_legacy).toBe(false);
  });

  it("restores the 205edo TPX anchor when that mode is selected", () => {
    const update = loadAnchorSettingsUpdate(TONALPLEXUS_MODES, {
      tonalplexus_input_mode: "layout_205",
    });
    expect(update.midiin_anchor_note).toBe(7);
    expect(update.midiin_anchor_channel).toBe(9);
  });
});

describe("Generic keyboard mode-aware controller prefs", () => {
  it("loads the default anchor channel and keeps channel offsets visible", () => {
    const update = loadAnchorSettingsUpdate(GENERIC_MODES, { midi_passthrough: false });
    expect(update.midiin_anchor_note).toBe(60);
    expect(update.midiin_anchor_channel).toBe(1);
  });
});

// ── Shared behaviour suite for simple single-channel mode-aware controllers ───
// TS41, Push2, and Launchpad all use the same layout2d/bypass pattern
// with no anchorChannelDefault. This helper drives identical assertions for each.

function describeSingleChannelModes(label, ctrl, layout2dNote, bypassNote = 60) {
  describe(`${label} mode-aware controller prefs`, () => {
    it("defaults to layout2d on first connect", () => {
      expect(getControllerMode(ctrl)).toBe("layout2d");
    });

    it("resolves bypass from settings when nothing stored", () => {
      expect(getControllerMode(ctrl, { midi_passthrough: true })).toBe("bypass");
    });

    it("restores stored mode on reconnect", () => {
      localStorage.setItem(`${ctrl.id}__active_mode`, "bypass");
      expect(getControllerMode(ctrl)).toBe("bypass");
    });

    it(`loads default layout2d anchor (note ${layout2dNote}) on first connect`, () => {
      const update = loadAnchorSettingsUpdate(ctrl);
      expect(update.midiin_anchor_note).toBe(layout2dNote);
      expect(update.midiin_mapping_target).toBe("hex_layout");
      expect(update.midi_passthrough).toBe(false);
    });

    it(`loads default bypass anchor (note ${bypassNote}) when settings say passthrough`, () => {
      const update = loadAnchorSettingsUpdate(ctrl, { midi_passthrough: true });
      expect(update.midiin_anchor_note).toBe(bypassNote);
      expect(update.midi_passthrough).toBe(true);
    });

    it("switches anchor when toggling between modes", () => {
      saveAnchor(ctrl, layout2dNote - 5, { midi_passthrough: false });
      saveAnchor(ctrl, bypassNote + 5, { midi_passthrough: true });

      expect(loadAnchorSettingsUpdate(ctrl, { midi_passthrough: false }).midiin_anchor_note).toBe(
        layout2dNote - 5,
      );
      expect(loadAnchorSettingsUpdate(ctrl, { midi_passthrough: true }).midiin_anchor_note).toBe(
        bypassNote + 5,
      );
    });

    it("saves into mode-scoped storage keys", () => {
      saveAnchor(ctrl, 10, { midi_passthrough: false });
      expect(localStorage.getItem(`${ctrl.id}__layout2d__anchor`)).toBe("10");
      saveAnchor(ctrl, 20, { midi_passthrough: true });
      expect(localStorage.getItem(`${ctrl.id}__bypass__anchor`)).toBe("20");
    });

    it("falls back to legacy flat anchor if no mode-specific anchor exists", () => {
      localStorage.setItem(`${ctrl.id}_anchor`, "77");
      const update = loadAnchorSettingsUpdate(ctrl, { midi_passthrough: false });
      expect(update.midiin_anchor_note).toBe(77);
    });
  });
}

describeSingleChannelModes("TS41", TS41_MODES, 36);
describeSingleChannelModes("Push2", PUSH2_MODES, 36);
describeSingleChannelModes("Launchpad", LAUNCHPAD_MODES, 36);

describe("Generic Keyboard controller prefs", () => {
  it("uses the single stored anchor note", () => {
    saveAnchor(GENERIC_MODES, 72);
    expect(loadAnchorSettingsUpdate(GENERIC_MODES).midiin_anchor_note).toBe(72);
  });

  it("uses the single stored anchor channel", () => {
    saveAnchorChannel(GENERIC_MODES, 4);
    const update = loadAnchorSettingsUpdate(GENERIC_MODES);
    expect(update.midiin_anchor_channel).toBe(4);
    expect(update.midiin_anchor_note).toBe(60);
  });

  it("falls back to legacy flat anchor if no anchor has been stored", () => {
    localStorage.setItem("generic_anchor", "77");
    const update = loadAnchorSettingsUpdate(GENERIC_MODES);
    expect(update.midiin_anchor_note).toBe(77);
  });
});

describe("Generic MPE controller prefs", () => {
  it("defaults to nearest-scale MPE input", () => {
    const update = loadAnchorSettingsUpdate(getControllerById("generic_mpe"));
    expect(update.midiin_mapping_target).toBe("scale");
    expect(update.midiin_mpe_input).toBe(true);
    expect(update.midiin_anchor_note).toBe(60);
    expect(update.midiin_anchor_channel).toBe(1);
  });
});

describe("LinnStrument first-connect defaults", () => {
  beforeEach(() => localStorage.clear());
  it("starts bypass mode as an MPE controller, Channel Per Note", () => {
    const prefs = loadControllerPrefs(getControllerById("linnstrument"), { midi_passthrough: true }, { preferStored: false });
    expect(prefs.linnstrument_channel_allocation).toBe("channel_per_note");
    expect(prefs.midiin_mpe_input).toBe(true);
  });
  it("leaves MPE off in User Firmware Mode, which reads the pads directly", () => {
    const prefs = loadControllerPrefs(getControllerById("linnstrument"), { midi_passthrough: false }, { preferStored: false });
    expect(prefs.midiin_mpe_input).toBe(false);
  });
});

describe("LinnStrument MPE input zone", () => {
  const linn = getControllerById("linnstrument");
  it("accepts every channel with no manager until the player sets a zone", () => {
    for (const zone of [{}, { midiin_mpe_input_manager_ch: "1", midiin_mpe_lo_ch: 2, midiin_mpe_hi_ch: 15 }]) {
      expect(loadAnchorSettingsUpdate(linn, { midi_passthrough: true, ...zone }))
        .toMatchObject({ midiin_mpe_input_manager_ch: "off", midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 16 });
    }
  });
  it("restores a zone the player has set for LinnStrument", () => {
    const bypass = { midi_passthrough: true };
    saveControllerPref(linn, "midiin_mpe_input_manager_ch", "16", bypass);
    saveControllerPref(linn, "midiin_mpe_hi_ch", 10, bypass);
    expect(loadAnchorSettingsUpdate(linn, bypass))
      .toMatchObject({ midiin_mpe_input_manager_ch: "16", midiin_mpe_lo_ch: 1, midiin_mpe_hi_ch: 10 });
  });
  it("never touches the MPE output manager channel", () => {
    expect(loadAnchorSettingsUpdate(linn, { midi_passthrough: true })).not.toHaveProperty("midiin_mpe_manager_ch");
  });
});

describe("Input Mode across reconnects and reloads", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the Input Mode chosen for a controller and uses its default until one is chosen", async () => {
    const { clearControllerProfiles } = await import("./controller-anchor.js");
    const haken = getControllerById("hakenaudio");
    const lumatone = getControllerById("lumatone");
    expect(loadAnchorSettingsUpdate(haken).midiin_mapping_target).toBe("scale");
    expect(loadAnchorSettingsUpdate(lumatone).midiin_mapping_target).toBe("hex_layout");

    saveControllerPref(haken, "midiin_mapping_target", "hex_layout", {}, { midiin_mapping_target: "hex_layout" });
    saveControllerPref(lumatone, "midiin_mapping_target", "incoming_tuning", { midi_passthrough: false },
      { midiin_mapping_target: "incoming_tuning" });
    // A page reload connects each controller again, without live settings.
    expect(loadAnchorSettingsUpdate(haken).midiin_mapping_target).toBe("hex_layout");
    expect(loadAnchorSettingsUpdate(lumatone).midiin_mapping_target).toBe("incoming_tuning");
    // Switching to a controller with no choice of its own gives its default.
    expect(loadAnchorSettingsUpdate(getControllerById("generic_mpe")).midiin_mapping_target).toBe("scale");

    // Restore MIDI Settings on Reload off clears the profiles: defaults again.
    clearControllerProfiles(localStorage);
    expect(loadAnchorSettingsUpdate(haken).midiin_mapping_target).toBe("scale");
    expect(loadAnchorSettingsUpdate(lumatone).midiin_mapping_target).toBe("hex_layout");
  });
});
