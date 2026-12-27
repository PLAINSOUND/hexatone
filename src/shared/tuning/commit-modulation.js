// Commit (MODULATION HISTORY palette): the current modulation written into the
// tuning's own fields, so it sounds, is laid out, and is spelled as now with
// every count at 0. The scale and its degrees stay, so the history stays valid.
// Both styles move the scale's pitch (the fundamental); Fixed Do also shifts
// the grid on screen and the controller keys, so the sounding note stays
// near the centre: that shift becomes the central degree. Spectrum colours
// turn with the fundamental, so each key keeps its colour.

import {
  createHarmonicFrame,
  deriveCurrentFundamentalForHistory,
  replayModulationHistoryForFrame,
  spellWorkspaceForFrame,
} from "./modulation-frame-runtime.js";
import { parseExactInterval } from "./interval.js";
import { normalizeModulationHistory } from "./modulation-runtime.js";
import { deriveKeyColorFlags } from "./key-colors-mode.js";
import { rotateHexHue } from "../keyboard/color_utils.js";

const modulo = (value, modulus) => (modulus ? ((value % modulus) + modulus) % modulus : value);

/**
 * Fixed Do's screen shift as a central degree in 0..n−1, and the whole
 * equaves that leaves out (they go into the fundamental). Without a shift,
 * the central degree as set and 0.
 */
export function committedCenter(settings, geometryShift, degreeCount) {
  const shift = settings.modulation_style === "fixed_do" ? geometryShift ?? null : null;
  const shiftedCenter = (Number(settings.center_degree) || 0) +
    Math.trunc(shift?.rSteps ?? 0) * (Number(settings.rSteps) || 0) +
    Math.trunc(shift?.drSteps ?? 0) * (Number(settings.drSteps) || 0);
  const centerDegree = modulo(shiftedCenter, degreeCount);
  return { shifted: !!shift, centerDegree, equaves: degreeCount ? (shiftedCenter - centerDegree) / degreeCount : 0 };
}

/**
 * Settings for the tuning as modulated by `history` (counts as now), or null
 * when nothing is modulated. Options: hejiAnchorLabel, hejiAnchorRatio and
 * hejiTemperedOnly (the effective HEJI anchor); geometryShift { rSteps,
 * drSteps } and anchorSettings (Fixed Do: the live screen shift and
 * controller anchors).
 */
export function commitModulationHistoryToPreset(settings, tuningWorkspace, history = [], options = {}) {
  const activeHistory = Array.isArray(history)
    ? history.filter((entry) => (Number.isFinite(entry?.count) ? Math.trunc(entry.count) : 0) !== 0)
    : [];
  if (!tuningWorkspace || activeHistory.length === 0) return null;

  const baseFrame = createHarmonicFrame(tuningWorkspace, {
    anchorDegree: settings.reference_degree ?? 0,
    anchorLabel: options.hejiAnchorLabel ?? "A",
    anchorRatioText: options.hejiAnchorRatio ?? "1/1",
    anchorInterval: parseExactInterval(String(options.hejiAnchorRatio || "1/1")),
    referenceDegree: settings.reference_degree ?? 0,
    anchorCentsOffset: Number(settings.heji_anchor_offset) || 0,
    strategy: "anchor_substitution",
    generation: 0,
  });
  const spelling = {
    suppressDeviation: true,
    temperedOnly: options.hejiTemperedOnly === true,
    forceShowZeroDeviation: false,
  };
  const frame = replayModulationHistoryForFrame(tuningWorkspace, baseFrame, activeHistory, spelling);
  const spelled = spellWorkspaceForFrame(tuningWorkspace, frame, spelling);
  // The reference degree's frequency now.
  const currentFundamental = deriveCurrentFundamentalForHistory(tuningWorkspace, activeHistory, {
    fundamental: settings.fundamental,
  });
  const equaveCents = tuningWorkspace.baseScale.equaveCents ?? 1200;
  const slots = tuningWorkspace.slots ?? [];
  const labelsByDegree = settings.key_labels === "heji"
    ? spelled.labelsByDegree
    : Array.isArray(settings.note_names) ? settings.note_names : [];

  // Fixed Do's screen shift as the central degree; whole equaves beyond the
  // scale go into the fundamental, so every key keeps its pitch.
  const { shifted, centerDegree, equaves } = committedCenter(settings, options.geometryShift, slots.length);
  const anchors = settings.modulation_style === "fixed_do"
    ? Object.fromEntries(Object.entries(options.anchorSettings ?? {}).filter(([, value]) => value != null))
    : {};

  const library = normalizeModulationHistory(history, { zeroCounts: true });
  const anchorRatio = frame?.anchorRatioText;
  const fundamental = (currentFundamental.fundamentalHz ?? settings.fundamental) * Math.pow(2, (equaves * equaveCents) / 1200);
  // Spectrum colours follow the pitch from the 1/1: the new 1/1 takes the
  // colour its pitch had, so every key keeps its colour.
  const spectrum = deriveKeyColorFlags(settings).spectrum_colors && settings.fundamental > 0 && settings.fundamental_color
    ? { fundamental_color: rotateHexHue(settings.fundamental_color, Math.log2(fundamental / settings.fundamental)) }
    : {};
  return {
    ...settings,
    ...anchors,
    ...spectrum,
    ...(shifted ? { center_degree: centerDegree } : {}),
    fundamental,
    // Each degree keeps its ratio to the 1/1, so its colour stays with it.
    note_names: slots.map((slot) => labelsByDegree?.[slot.degree] ?? settings.note_names?.[slot.degree] ?? ""),
    ...(frame?.heji?.anchorLabel && anchorRatio
      ? {
          heji_anchor_label: frame.heji.anchorLabel,
          heji_anchor_ratio: anchorRatio,
          // The moved anchor's deviation: every key keeps its cents.
          heji_anchor_offset: Number(frame.anchorCentsOffset) || 0,
        }
      : {}),
    // The degrees stay, so the history stays valid: its counts start again at 0.
    modulation_library: library.length ? library : null,
  };
}
