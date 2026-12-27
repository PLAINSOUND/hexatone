/**
 * src/hooks/use-import.js
 *
 * App-level import hook for Scala/Ableton scale text.
 *
 * It owns the "scale_import" workflow: parse imported text, derive reasonable
 * initial labels/colours/layout hints, and merge the result back into the live
 * settings object while keeping the app ready/render state in sync.
 */
import { useState } from "preact/hooks";
import { saveGenericKeyboardAnchor } from "../input/controller-anchor.js";
import {
  deriveImportedLayoutSteps,
  importedKeyColorMode,
  parseScale,
  parsedScaleToLabels,
} from "../tuning/parse-scale.js";

/**
 * `importCount` is incremented on every import (and also when equivSteps /
 * scale_divide change in onChange) so the Scale UI knows to re-render even
 * when the settings object reference doesn't change.
 *
 * @param {object}   settings     - Current app settings
 * @param {function} setSettings  - Settings updater from useQuery
 * @param {object}   options
 * @param {function} options.onReady           - Called to mark the app as ready
 *                                               (needed for the fresh-load edge case)
 * @param {function} options.onUserInteraction - Called to mark the first user gesture
 *
 * @returns {{ onImport, importCount, bumpImportCount }}
 */
// The Generic Keyboard anchor a Scala file's mapping asks for, or null when
// it has none or the anchor falls outside 0–127. Takes the text or its parse.
function importedKeyboardAnchor(scala, centerDegree) {
  if (!scala) return null;
  const parsed = typeof scala === "string" ? parseScale(scala) : scala;
  const anchor = parsed.hexatone_midiin_anchor_note
    ?? (Number.isFinite(parsed.ascl_degree0_note) ? parsed.ascl_degree0_note + (centerDegree || 0) : null);
  return Number.isInteger(anchor) && anchor >= 0 && anchor <= 127 ? anchor : null;
}

const useImport = (settings, setSettings, { onReady, onUserInteraction, getActiveControllerId, onNewTuning }) => {
  const [importCount, setImportCount] = useState(0);

  // Increment importCount from outside the hook (e.g. onChange equivSteps / scale_divide).
  const bumpImportCount = () => setImportCount((c) => c + 1);

  // `newTuning`: the text came from a newly opened file, not an edit of this
  // tuning, so the tuning's filters do not apply to it.
  const onImport = (overrideScaleImport = null, { newTuning = false } = {}) => {
    setImportCount((c) => c + 1);
    if (newTuning) onNewTuning?.();
    // On fresh load, scale exists but scale_import may not — ensure the app
    // is marked ready so the keyboard renders with the loaded scale.
    if (!(overrideScaleImport ?? settings.scale_import) && settings.scale) {
      onReady();
      onUserInteraction();
    }
    // Saved here, not in the updater, which must stay free of side effects.
    const keyboardAnchor = importedKeyboardAnchor(
      typeof overrideScaleImport === "string" ? overrideScaleImport : settings.scale_import, settings.center_degree);
    if (keyboardAnchor !== null) saveGenericKeyboardAnchor(keyboardAnchor);
    setSettings((s) => {
      const scaleImport =
        typeof overrideScaleImport === "string" ? overrideScaleImport : s.scale_import;
      if (!scaleImport) return s;

      const parsed = parseScale(scaleImport);
      const { filename, description, equivSteps, scale, labels, colors } = parsed;
      const scala_names = parsedScaleToLabels(scale);
      const importedEquivSteps = Number.isFinite(Number(equivSteps))
        ? Number(equivSteps)
        : scale?.length;
      const { rSteps, drSteps } = deriveImportedLayoutSteps(importedEquivSteps);

      const hasNames = parsed.hexatone_note_names && parsed.hexatone_note_names.some((n) => n);
      const hasColors = parsed.hexatone_note_colors && parsed.hexatone_note_colors.some((c) => c);
      const hasMetadata = hasNames || hasColors;

      let note_names, note_colors;

      if (hasNames) {
        note_names = parsed.hexatone_note_names;
      } else if (labels.some((l) => l)) {
        const f_name = labels.pop();
        labels.unshift(f_name === "null" || !f_name ? "" : f_name);
        note_names = labels;
      } else {
        note_names = [];
      }

      if (hasColors) {
        note_colors = parsed.hexatone_note_colors;
      } else if (colors.some((c) => c)) {
        const f_color = colors.pop();
        colors.unshift(f_color === "null" || !f_color ? "#ffffff" : f_color);
        note_colors = colors;
      } else {
        note_colors = [];
      }

      const key_colors_mode = importedKeyColorMode(scale, hasColors);
      const fundamental = parsed.hexatone_fundamental || s.fundamental;
      const reference_degree =
        parsed.hexatone_reference_degree !== undefined
          ? parsed.hexatone_reference_degree
          : s.reference_degree;
      // A Scala file's MIDI mapping describes a piano-style keyboard: it
      // becomes the Generic Keyboard anchor. The anchor key plays the centre
      // degree, so it sits that many keys above the 1/1. Other controllers
      // keep their own anchor: theirs already plays the centre degree at the
      // same pitch. An anchor outside 0–127 is not applied.
      const keyboardAnchor = importedKeyboardAnchor(parsed, s.center_degree);
      const anchorApplies = keyboardAnchor !== null;
      const controllerId = getActiveControllerId?.();
      const onGenericKeyboard = !controllerId || controllerId === "generic";
      const midiin_anchor_note = anchorApplies && onGenericKeyboard ? keyboardAnchor : s.midiin_anchor_note;

      return {
        ...s,
        scale_import: scaleImport,
        name: filename || s.name,
        description: description || s.description,
        equivSteps: importedEquivSteps,
        scale,
        scala_names,
        note_names,
        note_colors,
        rSteps,
        drSteps,
        fundamental,
        reference_degree,
        midiin_anchor_note,
        key_labels: hasMetadata ? "note_names" : "heji",
        // Set the mode itself: it is read before the auto/spectrum flags.
        key_colors_mode,
        auto_colors: key_colors_mode === "auto",
        spectrum_colors: key_colors_mode === "spectrum",
        fundamental_color: hasColors ? s.fundamental_color : "#ffdbe8",
        // Without names from the file, the previous tuning's HEJI anchor does
        // not describe this scale: derive it afresh, as loading a preset does.
        ...(hasNames ? {} : {
          heji_anchor_ratio: "",
          heji_anchor_offset: 0,
          heji_anchor_label: "",
          heji_anchor_root_label: "",
          heji_anchor_frequency: "",
        }),
        // A newly opened file starts without the previous tuning's HISTORY routes.
        ...(newTuning ? { degree_filters: [], modulation_library: null } : {}),
      };
    });
  };

  return { onImport, importCount, bumpImportCount };
};

export default useImport;
