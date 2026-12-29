import { SC_LAYERS } from "../audio/supercollider-layers.js";

import { DEFAULT_HEX_SIZE } from "../keyboard/hex-size.js";
import { TIMING_OFFSET_LIMITS } from "../audio/engine-timing.js";
import { DEFAULT_BRIDGE_URL } from "../audio/osc/bridge-auth.js";
/**
 * persistence/settings-registry.js
 *
 * Canonical registry of all Hexatone settings keys.
 *
 * Every key that appears in useQuery's spec, settings/session-defaults, or anywhere
 * else in the persistence layer should have an entry here.
 *
 * ## Tiers
 *
 *   'url'      — synced to URL search params AND localStorage.
 *                Survives browser restart and can be shared as a link.
 *                These are the keys passed to useQuery's spec object.
 *
 *   'stored'   — kept in localStorage by useQuery, like 'url', but never read
 *                from or written to the URL. The MIDI input setup: a shared link
 *                must not change the player's instrument.
 *
 *   'session'  — stored in sessionStorage only.
 *                Survives tab refresh but not a new tab/window.
 *                These are the keys restored by settings/session-defaults.js.
 *
 *   'local'    — stored in localStorage only (not in URL).
 *                Survives browser restart but not shareable.
 *                Used for per-controller hardware preferences.
 *
 *   'runtime'  — never stored anywhere.
 *                Always derived from defaults at startup.
 *                Must not be written to any browser storage.
 *
 * ## Types
 *
 *   'int'    — integer, parsed with parseInt
 *   'float'  — float, parsed with parseFloat
 *   'bool'   — boolean, parsed as === "true"
 *   'string' — string, no parsing
 *   'joined' — comma-joined array (ExtractJoinedString)
 *   'filters' — a tuning's degree filters, compact JSON (ExtractTuningFilters)
 *
 * ## Preset skip
 *
 *   presetSkip: true  — key is excluded from URL/localStorage persistence
 *                       (matches PRESET_SKIP_KEYS in hooks/use-presets.js).
 *                       Only populated by explicit preset load or session storage.
 *
 * ## Intentional omissions
 *
 *   octave_offset — The OCT button transpose state is intentionally NOT registered.
 *                   It is reset to 0 on every synth rebuild (output routing change),
 *                   structural rebuild (preset/scale/layout change), and PANIC.
 *                   Persisting it would cause pitch mismatches after these events.
 *                   Implementation: resetOctave() in hooks/use-synth-wiring.js, called
 *                   from useEffect([synth]) and the PANIC button in app.jsx.
 *                   The structuralSettings reset lives in app.jsx useEffect([structuralSettings]).
 *
 *   octave_deferred — Stored directly in sessionStorage by hooks/use-synth-wiring.js
 *                     (key: "octave_deferred"). Not in this registry because it is
 *                     UI interaction state, not a settings value — it controls whether
 *                     the next OCT shift defers to the next note-on rather than
 *                     retuning held notes immediately.
 */

import { CONTROLLER_PRESET_ANCHOR_FIELDS } from "../controllers/preset-anchors.js";
import { EXQUIS_LAYOUT_DEFAULTS, EXQUIS_PRESET_LAYOUT_FIELDS } from "../controllers/exquis-layout.js";
import { DSF_DEFAULTS } from "../audio/dsf/controls.js";
import { SAMPLE_ENVELOPE_LIMITS } from "../audio/sample/envelope.js";

const dsfSettingEntries = Object.entries(DSF_DEFAULTS).map(([name, value]) => ({
  key: `dsf_${name}`,
  tier: "local",
  type: name === "partials" ? "int" : typeof value === "boolean" ? "bool" : typeof value === "string" ? "string" : "float",
  default: value,
  perController: false,
  soundEngine: "dsf",
}));

export const SETTINGS_REGISTRY = [
  // ── Preset metadata ─────────────────────────────────────────────────────────
  { key: "name", tier: "url", type: "string", default: "", presetSkip: true },
  { key: "description", tier: "url", type: "string", default: "", presetSkip: true },
  { key: "short_description", tier: "url", type: "string", default: "", presetSkip: true },
  { key: "modulation_library", tier: "url", type: "modulation", default: null, presetSkip: true },
  // Degree filters belong to the tuning (Lumatone Colour and Continuum Raster
  // Filters). Session only: the list can be long, and tuning files carry it.
  // The tuning's saved filters travel in links, as part of the tuning.
  { key: "degree_filters", tier: "url", type: "filters", default: [], presetSkip: true },
  // The active Scale Degree Filter, shared by all controllers (see active-degree-filter.js).
  { key: "degree_filter_mode", tier: "local", type: "string", default: "all", perController: false },
  { key: "degree_filter", tier: "local", type: "string", default: "", perController: false },
  { key: "degree_filter_snapshots", tier: "local", type: "bool", default: false, perController: false,
    description: "Add a filter for each captured snapshot to the Scale Degree Filters menu" },
  { key: "degree_filter_send_with_snapshot", tier: "local", type: "bool", default: false, perController: false,
    description: "Select each snapshot's filter when that snapshot plays" },
  ...[...EXQUIS_PRESET_LAYOUT_FIELDS, ...CONTROLLER_PRESET_ANCHOR_FIELDS].map(key => ({
    key, tier: "url", type: "int", default: null, presetSkip: true, tuningGeometry: true,
  })),

  // ── Scale / tuning ───────────────────────────────────────────────────────────
  { key: "scale", tier: "url", type: "joined", default: null, presetSkip: true },
  { key: "note_names", tier: "url", type: "joined", default: null, presetSkip: true },
  { key: "note_colors", tier: "url", type: "joined", default: null, presetSkip: true },
  { key: "equivSteps", tier: "url", type: "int", default: 1, presetSkip: true },
  { key: "reference_degree", tier: "url", type: "int", default: 0, presetSkip: true },
  { key: "fundamental", tier: "url", type: "float", default: 440, presetSkip: true },
  { key: "key_colors_mode", tier: "url", type: "string", default: "auto", presetSkip: true },
  { key: "spectrum_colors", tier: "url", type: "bool", default: false, presetSkip: true },
  { key: "auto_colors", tier: "url", type: "bool", default: true, presetSkip: true },
  { key: "fundamental_color", tier: "url", type: "string", default: "#ffdbe8", presetSkip: true },
  { key: "prime_family_colors", tier: "url", type: "joined", default: null, presetSkip: true },
  { key: "key_labels", tier: "url", type: "string", default: "heji", presetSkip: true },
  { key: "show_equaves", tier: "url", type: "bool", default: false, presetSkip: true },
  // HEJI notation anchor: defines the rational offset for the entire spelling.
  // heji_anchor_ratio — the ratio (Scala format, e.g. "3/2" or "702.0") of the
  //   reference pitch whose deviation is 0¢ on a tuning meter.  This is
  //   measured from scale degree 0 (1/1).  It does not need to be a scale
  //   degree; it is a free-form interval that anchors the HEJI frame.
  //   Default "1/1" means the root is the 0¢ reference.
  // heji_anchor_label — the HEJI pitch-class spelling for that pitch (e.g. "nA").
  //   When key_labels === "heji", all degree labels are auto-generated from
  //   this anchor pair + the committed ratio of each degree.
  { key: "heji_anchor_ratio", tier: "url", type: "string", default: "", presetSkip: true },
  { key: "heji_anchor_label", tier: "url", type: "string", default: "", presetSkip: true },
  // heji_anchor_offset — cents the anchor sits above heji_anchor_ratio, so a
  //   committed modulation keeps every deviation (see commit-modulation.js).
  //   Cleared by any edit of the anchor.
  { key: "heji_anchor_offset", tier: "url", type: "float", default: 0, presetSkip: true },
  // Original 1/1 spelling retained while Ratio/Cents moves the automatic anchor.
  // Cleared by an explicit Notation (Spelling) edit.
  { key: "heji_anchor_root_label", tier: "url", type: "string", default: "", presetSkip: true },
  { key: "heji_anchor_frequency", tier: "url", type: "string", default: "", presetSkip: true },
  { key: "heji_tempered_only", tier: "url", type: "bool", default: false, presetSkip: true },
  // When false, cents deviation is omitted from key labels (still shown in scale table).
  { key: "heji_show_cents", tier: "url", type: "bool", default: false, presetSkip: true },
  // Palette visibility and decimal precision survive Settings remounts and a
  // refresh. The constructed spelling and deviation are runtime-only so a
  // fresh-slate reload always begins with an empty palette.
  { key: "heji_palette_visible", tier: "session", type: "bool", default: false },
  { key: "heji_palette_structure", tier: "runtime", type: "string", default: "" },
  { key: "heji_palette_deviation", tier: "runtime", type: "string", default: "" },
  { key: "heji_palette_decimals", tier: "session", type: "int", default: 0 },
  // Internal-only for now: TuneCell supports an alternate reference-degree save
  // mode ('transpose_scale'), but there is no exposed UI toggle yet, so this
  // remains session-scoped and stays out of share URLs.
  { key: "retuning_mode", tier: "session", type: "string", default: "recalculate_reference" },
  { key: "modulation_style", tier: "url", type: "string", default: "fixed_do" },

  // ── Layout / grid ────────────────────────────────────────────────────────────
  { key: "rSteps", tier: "url", type: "int", default: 2, presetSkip: true },
  { key: "drSteps", tier: "url", type: "int", default: 1, presetSkip: true },
  { key: "center_degree", tier: "url", type: "int", default: 0, presetSkip: true },
  { key: "hexSize", tier: "url", type: "int", default: DEFAULT_HEX_SIZE, presetSkip: true },
  { key: "rotation", tier: "url", type: "float", default: -16.102113751, presetSkip: true },

  // ── Per-controller local preferences ─────────────────────────────────────────
  // tier: 'local'  — stored in localStorage, not URL-synced, not session-scoped.
  // perController: true  — storage key is `${controllerId}_${key}`.
  //                        Value is loaded into settings on controller connect
  //                        via loadControllerPrefs() in input/controller-anchor.js.
  // perController: false — storage key is the plain key (cross-controller pref).
  //
  // These keys also appear in the 'session' section below as their runtime
  // representation in the settings object. The 'local' entries here describe
  // the *persistence* layer; the session entries describe the *live* state.
  {
    key: "midiin_mpe_input",
    tier: "local",
    type: "bool",
    default: false,
    perController: true,
    description: "Enable MPE input for this controller",
  },
  {
    key: "midiin_bend_bypass",
    tier: "local",
    type: "bool",
    default: false,
    perController: true,
    description: "Track incoming pitch bend without applying it (remembered per controller)",
  },
  {
    key: "midiin_custom_bend_interval",
    tier: "local",
    type: "bool",
    default: false,
    perController: true,
    description: "Use a custom Scala interval for MPE bends",
  },
  {
    key: "midiin_bend_range",
    tier: "local",
    type: "string",
    default: "28/27",
    perController: true,
    description: "Pitch Bending Interval (remembered per controller and mode)",
  },
  {
    key: "linnstrument_pitch_bend_mode",
    tier: "local",
    type: "string",
    default: "off",
    perController: true,
    description: "LinnStrument User Firmware pitch bend mode: off or scale-aware row glide",
  },
  {
    key: "linnstrument_pitch_bend_shape",
    tier: "local",
    type: "int",
    default: 60,
    perController: true,
    description: "LinnStrument User Firmware row-glide shaping (linear to near-stepped)",
  },
  {
    key: "linnstrument_x_spike_reduction",
    tier: "local",
    type: "int",
    default: 25,
    perController: true,
    description:
      "LinnStrument X-position and pitch-wheel spike reduction strength (0 = off, 100 = strongest)",
  },
  {
    key: "linnstrument_x_input_smoothing",
    tier: "local",
    type: "int",
    default: 80,
    perController: true,
    description: "LinnStrument User Firmware X-input smoothing strength (0 = off, 100 = strongest)",
  },
  {
    key: "linnstrument_channel_allocation",
    tier: "local",
    type: "string",
    default: "channel_per_note",
    perController: true,
    description:
      "LinnStrument bypass channel allocation: single channel, channel per row, or channel per note",
  },
  {
    key: "midiin_scale_bend_range",
    tier: "local",
    type: "int",
    default: 48,
    perController: true,
    description: "Incoming MPE pitch bend range in semitones (0 disables bending)",
  },
  {
    key: "midiin_mapping_target",
    tier: "stored",
    type: "string",
    default: "hex_layout",
    description: "Input mode: MIDI to Hex Layout, MIDI to Nearest Scale Degree, or MIDI with Incoming Tuning",
  },
  {
    key: "midiin_incoming_snap",
    tier: "stored",
    type: "bool",
    default: false,
    description: "MIDI with Incoming Tuning: play each note on the nearest key of the current tuning",
  },
  {
    key: "midiin_incoming_drift",
    tier: "stored",
    type: "float",
    default: 30,
    description: "Snapped incoming MIDI: Chord Drift in cents (0 snaps each note to its nearest key)",
  },
  {
    key: "midiin_incoming_adapt",
    tier: "stored",
    type: "string",
    default: "auto",
    description: "Snapped incoming MIDI: new notes fit the sounding chord (new), held notes move too (all), or move only to fix a false octave or fifth (auto)",
  },
  {
    key: "midiin_incoming_radius",
    tier: "stored",
    type: "string",
    default: "prime",
    description: "Snapped incoming MIDI: chord ranking by harmonic radius (harmonic) or prime-limit radius (prime)",
  },
  {
    key: "midiin_incoming_deviation",
    tier: "stored",
    type: "float",
    default: 36,
    description: "Snapped incoming MIDI: Interval Deviation in cents (how far each interval may move; 0 moves the chord only as a whole)",
  },
  {
    key: "midiin_incoming_stability",
    tier: "stored",
    type: "int",
    default: 0,
    description: "Snapped incoming MIDI, All Notes Adapt: how far sounding notes may move from the pitches they got when played, in percent (each % lowers the limit by 0.66¢; a hard limit, ahead of Chord Drift and Protect Simple Ratios; 0 places every note afresh)",
  },
  {
    key: "midiin_incoming_mod_depth",
    tier: "stored",
    type: "int",
    default: 100,
    description: "Snapped incoming MIDI (testing): Modulation Depth fader position, 0–100 (one frame per step up to 24, then geometric steps up to all frames; 0 stays at home)",
  },
  {
    key: "midiin_incoming_mod_steps",
    tier: "stored",
    type: "int",
    default: 2,
    description: "Snapped incoming MIDI (testing): Modulation Steps, 1 (frames one transposition from home) or 2 (also sums of two)",
  },
  {
    key: "midiin_incoming_frame_order",
    tier: "stored",
    type: "string",
    default: "prime",
    description: "Snapped incoming MIDI (testing): Frame Ordering, the transposition's harmonic or prime radius, with the factors of 2 (harmonic, prime) or without (harmonic-odd, prime-odd)",
  },
  {
    key: "midiin_incoming_mod_cost",
    tier: "stored",
    type: "float",
    default: 0.25,
    description: "Snapped incoming MIDI (testing): Modulation Cost, the weight of a frame's radius from home against the chord's radius",
  },
  {
    key: "midiin_incoming_homeward",
    tier: "stored",
    type: "float",
    default: 1,
    description: "Snapped incoming MIDI (testing), Auto Adapt: Pull Home, the most sounding notes retune in place (cents, 0 to 10) to bring the chord home or into a simpler frame; 0 turns it off",
  },
  {
    key: "midiin_incoming_first_pull",
    tier: "stored",
    type: "float",
    default: 6,
    description: "Snapped incoming MIDI (testing): First Note Pull, the window (cents, at most Chord Drift) in which a note played alone, before any chord of the phrase, takes the pitch simplest against 1/1, at home or in a frame Modulation Depth allows; a note within 1 cent of a home key keeps it; 0 turns it off",
  },
  {
    key: "midiin_incoming_substitute",
    tier: "stored",
    type: "float",
    default: 6,
    description: "Snapped incoming MIDI (testing): Enharmonic Substitution, the window (cents, at most 10 and Chord Drift) in which a note in a frame whose HEJI spelling needs more than 3 accidentals for primes 7 and up (49 counts as one), or more than 1 for primes 17 and up, takes the nearest pitch spelled within both limits, else within 3 accidentals, from home or any frame within Modulation Depth; with none in the window, or if it would take the chord past Stability, Chord Drift, Interval Deviation, or Protect Simple Ratios, it keeps its spelling; where nothing keeps Interval Deviation, or Chord Drift forces a less simple chord, new notes may pivot to a frame whose keys lie within the window of the held notes, placed against those keys; 0 turns it off",
  },
  {
    key: "midiin_incoming_protect",
    tier: "stored",
    type: "string",
    default: "quarter",
    description: "Snapped incoming MIDI: intervals played near a simple ratio stay within 1/4 (quarter) or 1/3 (third) syntonic comma of it, or off",
  },
  {
    key: "midiin_incoming_window",
    tier: "stored",
    type: "int",
    default: 0,
    description: "Snapped incoming MIDI: ms to gather notes played together before placing them as a chord",
  },
  {
    key: "hakenaudio_x_glide_shaping",
    tier: "local",
    type: "int",
    default: 100,
    perController: true,
    description: "Haken Continuum Nearest Scale Degree X-glide shaping (0 linear, 100 near-stable)",
  },
  {
    key: "hakenaudio_x_glide_mode",
    tier: "local",
    type: "string",
    default: "pitch_bending",
    perController: true,
    description:
      "Haken Continuum X glide mode: Rastered Attack + Pitch Bend (pitch_bending) or Rastered Notes (raster_to_notes)",
  },
  {
    key: "hakenaudio_reverse_y",
    tier: "local",
    type: "bool",
    default: false,
    perController: true,
    description: "Reverse incoming Haken Continuum Y/timbre values, including MPE+ 14-bit CC74",
  },
  {
    key: "hakenaudio_glide_flip_cc",
    tier: "local",
    type: "int",
    default: 67,
    perController: true,
    description: "Haken Continuum CC number used for momentary X-glide mode flip",
  },
  {
    key: "hakenaudio_pressure_velocity",
    tier: "local",
    type: "int",
    default: 64,
    perController: true,
    description:
      "Haken Continuum Rastered Notes pressure-to-velocity blend (0 keep attack velocity, 127 follow pressure)",
  },
  {
    key: "hakenaudio_note_off_delay",
    tier: "local",
    type: "int",
    default: 45,
    perController: true,
    description: "Haken Continuum Rastered Notes auto-generated note-off delay in milliseconds",
  },
  {
    key: "hakenaudio_raster_attack_suppression_ms",
    tier: "local",
    type: "int",
    default: 80,
    perController: true,
    description: "Initial Continuum pitch-bending period before Rastered Notes, in milliseconds",
  },
  {
    key: "hakenaudio_raster_throttle_ms",
    tier: "local",
    type: "int",
    default: 35,
    perController: true,
    description: "Haken Continuum Rastered Notes minimum retrigger interval in milliseconds",
  },
  {
    key: "hakenaudio_raster_stability",
    tier: "local",
    type: "int",
    default: 50,
    perController: true,
    description:
      "Haken Continuum Rastered Notes hysteresis amount to reduce note flutter near boundaries",
  },
  {
    key: "hakenaudio_apply_raster_filter",
    tier: "local",
    type: "bool",
    default: true,
    perController: true,
    description: "Restrict Continuum rastered attacks to the active Scale Degree Filter",
  },
  {
    key: "hakenaudio_raster_filter_include_zero",
    tier: "local",
    type: "bool",
    default: false,
    perController: true,
    description: "Add degree 0 as a reference to each auto-generated Continuum snapshot filter",
  },
  {
    key: "hakenaudio_apply_raster_in_pitch_bending",
    tier: "local",
    type: "bool",
    default: false,
    perController: true,
    description:
      "Apply the selected Continuum raster filter to attacks in Rastered Attack + Pitch Bend mode",
  },
  {
    key: "hakenaudio_shape_x_glide_to_raster",
    tier: "local",
    type: "bool",
    default: false,
    perController: true,
    description:
      "Shape Continuum pitch bending around the selected raster filter degrees instead of every scale degree",
  },
  {
    key: "midi_passthrough",
    tier: "stored",
    type: "bool",
    default: false,
    description: "Sequential (passthrough) mode for the active controller",
  },
  {
    key: "tonalplexus_input_mode",
    tier: "local",
    type: "string",
    default: "layout_205",
    perController: true,
    description: "Tonal Plexus input interpretation for this controller",
  },

  // ── MIDI input ───────────────────────────────────────────────────────────────
  { key: "midiin_device", tier: "session", type: "string", default: "OFF" },
  { key: "midiin_controller_override", tier: "stored", type: "string", default: "auto" },
  { key: "midiin_steps_per_channel", tier: "stored", type: "int", default: 0 },
  { key: "midiin_channel_group_size", tier: "stored", type: "int", default: 1 },
  { key: "midiin_anchor_channel", tier: "stored", type: "int", default: 1 },
  { key: "midiin_anchor_note", tier: "stored", type: "int", default: 60 },
  { key: "controller_anchor_note", tier: "session", type: "int", default: null },
  { key: "midiin_channel_legacy", tier: "stored", type: "bool", default: false },
  // midi_passthrough is URL-scoped so walkthrough links can switch between
  // geometry and bypass states directly.
  // Input runtime mode keys
  // midiin_mpe_input and midiin_bend_range are 'local' tier (see above).
  // MPE input voice channel range. Channels 1 and 16 are typically reserved
  // (manager/global channel per MPE spec), so the default voice range is 2–15.
  // The MPE input zone is remembered per controller and mode.
  { key: "midiin_mpe_lo_ch", tier: "local", type: "int", default: 2, perController: true },
  { key: "midiin_mpe_hi_ch", tier: "local", type: "int", default: 15, perController: true },
  // MIDI In's own MPE manager channel: "1", "16" or "off" (every channel is a
  // member). MPE output keeps midiin_mpe_manager_ch, which it has always used.
  { key: "midiin_mpe_input_manager_ch", tier: "local", type: "string", default: "1", perController: true },
  // Channel Pressure → Most Recent Note (non-MPE input only), per controller and mode.
  { key: "pressure_to_recent", tier: "local", type: "bool", default: false, perController: true },
  { key: "pressure_fade_time", tier: "local", type: "float", default: 100, perController: true },
  {
    key: "midiin_modwheel_value",
    tier: "session",
    type: "int",
    default: 0,
    description: "Last known CC1 mod-wheel value for the active MIDI input, restored on refresh",
  },
  {
    key: "midiin_modwheel_source",
    tier: "session",
    type: "string",
    default: "",
    description: "MIDI input device id that the restored mod-wheel value belongs to",
  },

  // ── Controller anchors (hardware-scoped, survive device disconnect) ──────────
  // These are keyed dynamically as "${controllerId}_anchor" in localStorage.
  // Listed here as a documentation anchor for the local tier; not used directly
  // by the registry loop since the key name is runtime-derived.
  // { key: '${controllerId}_anchor',         tier: 'local', type: 'int' },
  // { key: '${controllerId}_anchor_channel', tier: 'local', type: 'int' },

  // ── Polyphonic DSF oscillator ─────────────────────────────────────────────
  { key: "output_dsf", tier: "session", type: "bool", default: true, soundEngine: "dsf" },
  ...dsfSettingEntries,
  { key: "dsf_expressionProfiles", tier: "local", type: "string", default: "{}", perController: false, soundEngine: "dsf" },

  // ── Sample synth ─────────────────────────────────────────────────────────────
  { key: "output_sample", tier: "session", type: "bool", default: false, soundEngine: "sample" },
  { key: "instrument", tier: "session", type: "string", default: "WMRIByzantineST", soundEngine: "sample" },
  ...Object.entries(SAMPLE_ENVELOPE_LIMITS).map(([key, range]) => ({
    key,
    tier: "session",
    type: "float",
    default: null,
    min: range.min,
    max: range.max,
    perController: false,
    soundEngine: "sample",
  })),

  // ── Per-engine timing offsets (ms), saved with User Sounds ──────────────────
  ...[
    ["timing_offset_samples", "sample"],
    ["timing_offset_dsf", "dsf"],
    ["timing_offset_fluidsynth", "fluidsynth"],
    ["timing_offset_supercollider", "supercollider"],
  ].map(([key, soundEngine]) => ({
    key, tier: "session", type: "float", default: 0,
    min: TIMING_OFFSET_LIMITS.min, max: TIMING_OFFSET_LIMITS.max, perController: false, soundEngine,
  })),
  // External MIDI outputs share one offset, kept with the MIDI settings.
  { key: "timing_offset_midi", tier: "local", type: "float", default: 0, perController: false },

  // ── In-browser FluidSynth ───────────────────────────────────────────────────
  { key: "output_fluidsynth", tier: "session", type: "bool", default: true, soundEngine: "fluidsynth" },
  { key: "fluidsynth_preset", tier: "session", type: "string", default: "0:0" },
  { key: "fluidsynth_runtime_revision", tier: "session", type: "int", default: 0 },

  // ── MTS real-time output ──────────────────────────────────────────────────────
  { key: "output_mts", tier: "session", type: "bool", default: false },
  { key: "midi_device", tier: "session", type: "string", default: "OFF" },
  { key: "midi_channel", tier: "session", type: "int", default: 0 },
  { key: "midi_mapping", tier: "session", type: "string", default: "MTS1" },
  { key: "midi_velocity", tier: "session", type: "int", default: 72 },
  { key: "sysex_auto", tier: "session", type: "bool", default: false },
  { key: "sysex_type", tier: "session", type: "int", default: 126 },
  { key: "device_id", tier: "session", type: "int", default: 127 },
  { key: "tuning_map_number", tier: "session", type: "int", default: 0 },

  // ── MTS bulk dump output (dynamic + static) ───────────────────────────────────
  { key: "output_mts_bulk", tier: "session", type: "bool", default: false },
  { key: "mts_bulk_device", tier: "session", type: "string", default: "OFF" },
  { key: "mts_bulk_mode", tier: "session", type: "string", default: "dynamic" },
  { key: "mts_bulk_channel", tier: "session", type: "int", default: -1 },
  { key: "mts_bulk_sysex_auto", tier: "session", type: "bool", default: false },
  { key: "mts_bulk_device_id", tier: "session", type: "int", default: 127 },
  { key: "mts_bulk_tuning_map_number", tier: "session", type: "int", default: 0 },
  { key: "mts_bulk_tuning_map_name", tier: "session", type: "string", default: null },

  // ── MPE output ────────────────────────────────────────────────────────────────
  { key: "output_mpe", tier: "session", type: "bool", default: false },
  { key: "output_mono", tier: "session", type: "bool", default: false },
  { key: "mono_device", tier: "session", type: "string", default: "OFF" },
  { key: "mono_channel", tier: "session", type: "int", default: 0 },
  { key: "mono_bend_range", tier: "session", type: "int", default: 2 },
  { key: "mono_expression_y_cc", tier: "session", type: "int", default: 74 },
  { key: "mono_portamento", tier: "session", type: "bool", default: false },
  { key: "mono_portamento_time", tier: "session", type: "int", default: 80 },
  { key: "mpe_device", tier: "session", type: "string", default: "OFF" },
  { key: "midiin_mpe_manager_ch", tier: "session", type: "string", default: "1" },
  { key: "mpe_lo_ch", tier: "session", type: "int", default: 2 },
  { key: "mpe_hi_ch", tier: "session", type: "int", default: 8 },
  { key: "mpe_mode", tier: "session", type: "string", default: "Ableton_workaround" },
  { key: "mpe_pitchbend_range", tier: "session", type: "int", default: 48 },
  { key: "mpe_pitchbend_range_manager", tier: "session", type: "int", default: 2 },
  { key: "mpe_plus_output", tier: "session", type: "bool", default: false },
  { key: "mpe_auto_generate_yz", tier: "session", type: "bool", default: false },
  { key: "mpe_eagan_modwheel_brightness", tier: "session", type: "bool", default: false },
  { key: "mpe_eagan_brightness", tier: "session", type: "int", default: 64 },
  { key: "mpe_eagan_tilt_eq", tier: "session", type: "int", default: 64 },
  { key: "mpe_eagan_pre_level", tier: "session", type: "int", default: 64 },
  { key: "mpe_eagan_post_level", tier: "session", type: "int", default: 64 },

  // ── FluidSynth / OSC mirror ───────────────────────────────────────────────────
  {
    key: "fluidsynth_out_port",
    tier: "session",
    type: "string",
    default: null,
    perController: false,
    description: "Manual output port override for FluidSynth (null = auto-detect by name)",
  },
  { key: "fluidsynth_device", tier: "session", type: "string", default: "" },
  { key: "fluidsynth_channel", tier: "session", type: "int", default: -1 },
  { key: "output_osc", tier: "session", type: "bool", default: true, soundEngine: "supercollider" },
  { key: "osc_local", tier: "session", type: "bool", default: true },
  { key: "osc_server_off", tier: "session", type: "bool", default: false },
  { key: "osc_bridge_url", tier: "session", type: "string", default: DEFAULT_BRIDGE_URL },
  // OSC layer volumes — written by onOscLayerVolumeChange in hooks/use-synth-wiring.js
  // via both setSettings (so deriveOscVolumes reads the live value on every
  // in-session rebuild) and localStorage (so values survive page reload and
  // are read back via CROSS_CONTROLLER_ENTRIES in settings/session-defaults.js).
  // tier: 'local', perController: false — plain key, cross-controller.
  ...SC_LAYERS.map(layer => ({ key: layer.volumeKey, tier: "local", type: "float", default: layer.defaultVolume, perController: false, soundEngine: "supercollider" })),
  { key: "osc_brightness", tier: "local", type: "float", default: 0.2, perController: false, soundEngine: "supercollider" },
  { key: "osc_releaseEnvelope", tier: "local", type: "float", default: 0.5, perController: false, soundEngine: "supercollider" },
  {
    key: "osc_releaseTime",
    tier: "local",
    type: "float",
    default: 0.25,
    perController: false,
    soundEngine: "supercollider",
  },
  {
    key: "osc_releaseRasterOnly",
    tier: "local",
    type: "bool",
    default: false,
    perController: false,
    soundEngine: "supercollider",
  },
  {
    key: "osc_retrigger_buzz_formant",
    tier: "local",
    type: "bool",
    default: true,
    perController: false,
    soundEngine: "supercollider",
  },
  // WebMIDI permission/access level restored on refresh so the explicit
  // Enable MIDI / Enable Sysex checkboxes stay in sync with device menus.
  // This is session-scoped runtime state, not a shareable preset value.
  { key: "webmidi_enabled", tier: "session", type: "bool", default: false },
  { key: "webmidi_sysex_enabled", tier: "session", type: "bool", default: false },
  { key: "webmidi_access", tier: "session", type: "string", default: "none" },

  // ── Controller geometry (runtime-derived, never stored) ───────────────────────
  // These are computed from the detected controller at startup; persisting them
  // would cause stale values if the user swaps controllers between sessions.
  { key: "axis49_center_note", tier: "runtime", type: "int", default: 53 },
  // Pitch wheel routing is remembered per controller and mode.
  { key: "wheel_to_recent", tier: "local", type: "bool", default: true, perController: true },
  { key: "wheel_portamento", tier: "local", type: "bool", default: true, perController: true },
  { key: "wheel_portamento_time", tier: "local", type: "float", default: 60, perController: true },
  { key: "midi_wheel_semitones", tier: "local", type: "int", default: 2, perController: true },

  // ── LED sync ─────────────────────────────────────────────────────────
  {
    key: "hakenaudio_out_port",
    tier: "session",
    type: "string",
    default: null,
    perController: false,
    description: "Manual output port override for Haken Continuum (null = auto-detect by name)",
  },
  {
    key: "lumatone_out_port",
    tier: "session",
    type: "string",
    default: null,
    perController: false,
    description: "Manual output port override for Lumatone (null = auto-detect by name)",
  },
  {
    key: "exquis_out_port",
    tier: "session",
    type: "string",
    default: null,
    perController: false,
    description: "Manual output port override for Exquis (null = auto-detect by name)",
  },
  {
    key: "linnstrument_out_port",
    tier: "session",
    type: "string",
    default: null,
    perController: false,
    description: "Manual output port override for LinnStrument (null = auto-detect by name)",
  },
  {
    key: "lumatone_led_sync",
    tier: "local",
    type: "bool",
    // On by default: sends only once both Lumatone ports are paired.
    default: true,
    perController: false,
    description: "Auto Send Colours to Lumatone LEDs when scale changes",
  },
  {
    key: "lumatone_led_brightness",
    tier: "local",
    type: "float",
    default: 1,
    perController: false,
    description: "Lumatone output brightness multiplier (0–2; 1 = original)",
  },
  {
    key: "lumatone_led_saturation",
    tier: "local",
    type: "float",
    default: 1,
    perController: false,
    description: "Lumatone output saturation multiplier (0–2; 1 = original)",
  },
  {
    key: "lumatone_apply_degree_filter",
    tier: "local",
    type: "bool",
    default: true,
    perController: false,
    description: "Light only the active Scale Degree Filter's degrees on the Lumatone",
  },
  {
    key: "lumatone_degree_filter_dark",
    tier: "local",
    type: "bool",
    default: false,
    perController: false,
    description: "Turn all Lumatone key LEDs off",
  },
  {
    key: "lumatone_degree_filter_include_zero",
    tier: "local",
    type: "bool",
    default: false,
    perController: false,
    description: "Add degree 0 as a reference to each auto-generated Lumatone snapshot filter",
  },
  { key: "exquis_layout_override", tier: "local", type: "bool", default: false, perController: false },
  { key: "exquis_rSteps", tier: "local", type: "int", default: EXQUIS_LAYOUT_DEFAULTS.exquis_rSteps, perController: false },
  { key: "exquis_drSteps", tier: "local", type: "int", default: EXQUIS_LAYOUT_DEFAULTS.exquis_drSteps, perController: false },
  {
    key: "exquis_led_sync",
    tier: "local",
    type: "bool",
    default: true,
    perController: false,
    description: "Auto Send Colours to Exquis LEDs when scale changes",
  },
  {
    key: "linnstrument_led_sync",
    tier: "local",
    type: "bool",
    // On by default, like Lumatone and Exquis: sends only in User Firmware Mode.
    default: true,
    perController: false,
    description: "Auto Send Colours to LinnStrument LEDs when scale changes",
  },
  {
    key: "exquis_led_luminosity",
    tier: "local",
    type: "int",
    default: 15,
    perController: false,
    description: "Exquis LED global brightness (0–100, firmware clamps above 100)",
  },
  {
    key: "exquis_orientation",
    tier: "local",
    type: "int",
    default: 90,
    perController: false,
    description: "Exquis clockwise physical orientation: 0, 90, 180, or 270 degrees",
  },
  {
    key: "exquis_arpeggiator_pattern",
    tier: "local",
    type: "int",
    default: 1,
    perController: false,
    description: "Exquis native slider pattern: Order=1, Up=2, Down=3, Convergent=4, Divergent=5, Note Repeat=0",
  },
  {
    key: "lumatone_modwheel_timbre",
    tier: "local",
    type: "bool",
    default: true,
    perController: false,
    description: "Lumatone modulation wheel controls timbre",
  },
  {
    key: "lumatone_foot_timbre",
    tier: "local",
    type: "bool",
    default: false,
    perController: false,
    description: "Lumatone foot controller controls timbre",
  },
  {
    key: "exquis_sustain_cc",
    tier: "local",
    type: "int",
    default: 33,
    perController: false,
    description: "Exquis CC assigned to sustain",
  },
  {
    key: "exquis_led_saturation",
    tier: "local",
    type: "float",
    default: 1.3,
    perController: false,
    description: "Exquis LED colour saturation multiplier applied in okLab space (1.0–2.5)",
  },

  // ── App preferences (localStorage, not session) ───────────────────────────────
  // hexatone_persist_on_reload is handled separately in app.jsx / hooks/use-presets.js
  // and is intentionally not part of the settings object.
  // hexatone_keep_screen_awake is likewise an independent localStorage app
  // preference, managed by hooks/use-screen-wake-lock.js even on clean reloads.

  // ── Rationalisation search prefs ──────────────────────────────────────────────
  // These are stored outside the settings object, managed directly by
  // scale-table/index.js and scale-table/search-prefs.js.
  //
  // hexatone_search_prefs       (localStorage)  — JSON blob of searchPrefs state
  //                              (primeLimit, oddLimit, centsTolerance, region,
  //                              primeBounds, primeBoundsUt, existingRatios …).
  //                              Merged with DEFAULT_SEARCH_PREFS on load so new
  //                              keys are always present after updates.
  // hexatone_search_prefs_open  (sessionStorage) — "true"/"false"; keeps the panel
  //                              open across page refreshes within a session.
  // Restore Defaults clears hexatone_search_prefs and resets to DEFAULT_SEARCH_PREFS.
  //
  // There are no rationalise_* keys in the settings object. The search prefs live
  // entirely in localStorage under hexatone_search_prefs and are not URL-synced.
];

// ── Derived lookup maps ────────────────────────────────────────────────────────

/** All entries keyed by settings key for O(1) lookup. */
export const REGISTRY_BY_KEY = Object.fromEntries(
  SETTINGS_REGISTRY.map((entry) => [entry.key, entry]),
);

/** Keys that are synced via useQuery (URL + localStorage). */
export const URL_KEYS = SETTINGS_REGISTRY.filter((e) => e.tier === "url").map((e) => e.key);

/**
 * Keys the settings store keeps in localStorage but never puts in the URL:
 * the MIDI input setup belongs to the player's own instrument, so a shared
 * link must not change it.
 */
export const STORED_KEYS = SETTINGS_REGISTRY.filter((e) => e.tier === "stored").map((e) => e.key);

/** Keys that are session-scoped (sessionStorage). */
export const SESSION_KEYS = SETTINGS_REGISTRY.filter((e) => e.tier === "session").map((e) => e.key);

/** Keys that are runtime-only (never stored). */
export const RUNTIME_KEYS = SETTINGS_REGISTRY.filter((e) => e.tier === "runtime").map((e) => e.key);

/** All local-tier entries (localStorage, not session, not URL). */
export const LOCAL_ENTRIES = SETTINGS_REGISTRY.filter((e) => e.tier === "local");

/** Local-tier entries that are scoped per-controller (key = `${ctrlId}_${key}`). */
export const PER_CONTROLLER_ENTRIES = SETTINGS_REGISTRY.filter(
  (e) => e.tier === "local" && e.perController,
);

/** Local-tier entries shared across all controllers (key = plain key). */
export const CROSS_CONTROLLER_ENTRIES = SETTINGS_REGISTRY.filter(
  (e) => e.tier === "local" && !e.perController,
);

/** Keys excluded from URL/localStorage persistence (preset-specific). */
export const PRESET_SKIP_KEYS = SETTINGS_REGISTRY.filter((e) => e.presetSkip).map((e) => e.key);

/**
 * Build the spec object for useQuery from the registry.
 *
 * Maps each 'url'-tier key to its corresponding Extract* instance.
 * The extractors are passed in by the caller so this module stays free of
 * Preact/use-query imports (pure data layer).
 *
 * @param {object} extractors  { int, float, bool, string, joined } — Extract* instances
 * @returns {object}  spec object for useQuery
 *
 * Usage in app.jsx:
 *   import { buildQuerySpec } from './persistence/settings-registry.js';
 *   import { ExtractInt, ExtractFloat, ... } from './hooks/use-query.js';
 *   const spec = buildQuerySpec({ int: ExtractInt, float: ExtractFloat,
 *                                  bool: ExtractBool, string: ExtractString,
 *                                  joined: ExtractJoinedString });
 */
/**
 * Build a flat object of default values for all url-tier and runtime-tier keys.
 * Used as the base layer in the useQuery defaults object, before the active
 * built-in tuning defaults and sessionDefaults are spread on top.
 *
 * This restores the blank-slate defaults that previously lived at the bottom of
 * settings/session-defaults.js (scale, rSteps, drSteps, hexSize, rotation, equivSteps,
 * reference_degree, center_degree, fundamental, etc.).
 */
export function buildRegistryDefaults() {
  const defaults = {};
  for (const entry of SETTINGS_REGISTRY) {
    if (["url", "stored", "runtime", "local"].includes(entry.tier)) {
      if (entry.default !== undefined) defaults[entry.key] = entry.default;
    }
  }
  return defaults;
}

export function buildQuerySpec(extractors) {
  const spec = {};
  for (const entry of SETTINGS_REGISTRY) {
    if (entry.tier !== "url" && entry.tier !== "stored") continue;
    switch (entry.type) {
      case "int":
        spec[entry.key] = extractors.int;
        break;
      case "float":
        spec[entry.key] = extractors.float;
        break;
      case "bool":
        spec[entry.key] = extractors.bool;
        break;
      case "string":
        spec[entry.key] = extractors.string;
        break;
      case "modulation":
        spec[entry.key] = extractors.modulation;
        break;
      case "joined":
        spec[entry.key] = extractors.joined;
        break;
      case "filters":
        spec[entry.key] = extractors.filters;
        break;
    }
  }
  return spec;
}
