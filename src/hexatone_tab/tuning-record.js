/**
 * src/hexatone/tuning-record.js
 *
 * Shared record normalizer/serializer for Hexatone tuning presets.
 *
 * Built-in JSON presets, imported tuning files, user tunings, and exported
 * tunings all pass through this module so they share one structural contract.
 * It defines which settings fields belong in a tuning record and normalizes
 * them into a stable, serializable format.
 */
import { EXQUIS_PRESET_LAYOUT_FIELDS, exquisLayoutStep, withCurrentExquisPresetLayout } from "../shared/controllers/exquis-layout.js";
import { normalizeModulationHistory } from "../shared/tuning/modulation-runtime.js";
import { resolveKeyColorsMode } from "../shared/tuning/key-colors-mode.js";
import { derivePresetControllerAnchorFields } from "../shared/tuning/parse-scale.js";
import { CONTROLLER_PRESET_ANCHOR_FIELDS, withCurrentControllerPresetAnchor } from "../shared/controllers/preset-anchors.js";
import { cloneJsonValue } from "../shared/persistence/clone-json-value.js";
import { exportFilename } from "../shared/persistence/export-filename.js";
import { fileTypeTag, TUNING_FILE } from "../shared/persistence/file-types.js";
import { normalizeTuningFilters } from "../shared/controllers/tuning-filters.js";

const CONTROLLER_ANCHOR_FIELDS = [
  ...CONTROLLER_PRESET_ANCHOR_FIELDS,
  // Accepted for legacy file compatibility, not derived from MPE voice channels.
  "exquis_anchor_channel",
  "haken_anchor_channel",
];

const PASSTHROUGH_ARRAY_FIELDS = [
  "scale",
  "note_names",
  "heji_names",
  "note_colors",
  "prime_family_colors",
];

const PASSTHROUGH_STRING_FIELDS = [
  "name",
  "description",
  "short_description",
  "built_in_group",
  "modulation_style",
  "key_labels",
  "fundamental_color",
  "heji_anchor_ratio",
  "heji_anchor_label",
  "heji_anchor_root_label",
  "source_type",
  "source_file",
];

const PASSTHROUGH_NUMBER_FIELDS = [
  "equivSteps",
  "equivInterval",
  "fundamental",
  "reference_degree",
  "center_degree",
  "rSteps",
  "drSteps",
  "hexSize",
  "rotation",
  "heji_anchor_offset",
];

// Older files may still carry temper_only, always_include_cents_on_keys,
// cautionary_natural, heji_decimal_places and the modulation display state;
// nothing reads them, so the record drops them.
const PASSTHROUGH_BOOLEAN_FIELDS = [
  "heji_tempered_only",
  "heji_show_cents",
  "show_equaves",
  "heji_palette_visible",
];

const SETTINGS_RECORD_FIELDS = [
  ...EXQUIS_PRESET_LAYOUT_FIELDS,
  "name",
  "description",
  "short_description",
  "scale_import",
  "scale",
  "equivSteps",
  "equivInterval",
  "note_names",
  "heji_names",
  "note_colors",
  "modulation_style",
  "key_labels",
  "fundamental_color",
  "prime_family_colors",
  "fundamental",
  "reference_degree",
  "center_degree",
  "heji_anchor_ratio",
  "heji_anchor_label",
  "heji_anchor_root_label",
  "heji_anchor_offset",
  "rSteps",
  "drSteps",
  "hexSize",
  "rotation",
  "heji_tempered_only",
  "heji_show_cents",
  "show_equaves",
  "heji_palette_visible",
  "degree_filters",
];

function clone(value) {
  return cloneJsonValue(value);
}

function copyIfFinite(target, source, key) {
  if (Number.isFinite(source?.[key])) target[key] = source[key];
}

function copyIfString(target, source, key, { allowEmpty = true } = {}) {
  if (typeof source?.[key] !== "string") return;
  const value = allowEmpty ? source[key] : source[key].trim();
  if (!allowEmpty && !value) return;
  target[key] = value;
}

function copyIfArray(target, source, key) {
  if (!Array.isArray(source?.[key])) return;
  target[key] = clone(source[key]);
}

function copyIfBoolean(target, source, key) {
  if (typeof source?.[key] === "boolean") target[key] = source[key];
}

export function normalizeTuningRecord(record, options = {}) {
  if (!record || typeof record !== "object") return null;
  const name = String(record.name ?? "").trim();
  const scale = Array.isArray(record.scale) ? record.scale : null;
  const allowEmptyScale = options.allowEmptyScale === true;
  if (!name) return null;
  if (!allowEmptyScale && (!scale || scale.length === 0)) return null;

  const normalized = {
    name,
    description: String(record.description ?? ""),
    scale: clone(scale ?? []),
    key_colors_mode: resolveKeyColorsMode(record),
  };

  for (const key of PASSTHROUGH_STRING_FIELDS) {
    if (key === "name" || key === "description") continue;
    copyIfString(normalized, record, key);
  }

  for (const key of PASSTHROUGH_ARRAY_FIELDS) copyIfArray(normalized, record, key);
  for (const key of PASSTHROUGH_NUMBER_FIELDS) copyIfFinite(normalized, record, key);
  for (const key of PASSTHROUGH_BOOLEAN_FIELDS) copyIfBoolean(normalized, record, key);
  const frequency = typeof record.heji_anchor_frequency === "string"
    ? Number(record.heji_anchor_frequency) : record.heji_anchor_frequency;
  if (Number.isFinite(frequency) && frequency > 0) normalized.heji_anchor_frequency = frequency;
  for (const key of CONTROLLER_ANCHOR_FIELDS) copyIfFinite(normalized, record, key);
  for (const key of EXQUIS_PRESET_LAYOUT_FIELDS) {
    const value = exquisLayoutStep(record[key], null);
    if (value !== null) normalized[key] = value;
  }

  if (!Number.isFinite(normalized.equivSteps)) {
    normalized.equivSteps = normalized.scale.length;
  }

  if (Array.isArray(record.modulation_library)) {
    const normalizedLibrary = normalizeModulationHistory(record.modulation_library, {
      zeroCounts: true,
    });
    if (normalizedLibrary.length > 0) normalized.modulation_library = normalizedLibrary;
  }

  // Lumatone Colour and Continuum Raster Filters made for this tuning.
  const degreeFilters = normalizeTuningFilters(record.degree_filters);
  if (degreeFilters.length > 0) normalized.degree_filters = degreeFilters;

  if (Array.isArray(record.source_comments) && record.source_comments.length > 0) {
    normalized.source_comments = clone(record.source_comments);
  }

  copyIfString(normalized, record, "imported_at");

  return normalized;
}

export function normalizeTuningGroup(group, options = {}) {
  if (!group || typeof group !== "object") return null;
  const name = String(group.name ?? "").trim();
  if (!name) return null;
  const settings = Array.isArray(group.settings)
    ? group.settings
        .map((setting) => normalizeTuningRecord({ ...setting, built_in_group: name }, options))
        .filter(Boolean)
    : [];
  return settings.length > 0 ? { name, settings } : null;
}

export function settingsToTuningRecord(settings = {}, extra = {}, options = {}) {
  const controllerId = options.controllerId ?? settings.midiin_controller_override;
  settings = withCurrentExquisPresetLayout(
    withCurrentControllerPresetAnchor(settings, controllerId), controllerId,
  );
  const raw = {};
  for (const key of SETTINGS_RECORD_FIELDS) {
    if (key === "key_colors_mode") {
      raw[key] = resolveKeyColorsMode(settings);
    } else if (settings[key] !== undefined) {
      raw[key] = clone(settings[key]);
    }
  }

  raw.key_colors_mode = resolveKeyColorsMode(settings);
  Object.assign(raw, derivePresetControllerAnchorFields(settings));

  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null && (!Array.isArray(value) || value.length > 0)) {
      raw[key] = clone(value);
    }
  }

  if (Array.isArray(raw.modulation_library)) {
    const normalizedLibrary = normalizeModulationHistory(raw.modulation_library, {
      zeroCounts: true,
    });
    if (normalizedLibrary.length > 0) raw.modulation_library = normalizedLibrary;
    else delete raw.modulation_library;
  }

  return normalizeTuningRecord(raw, { allowEmptyScale: false });
}

// A tuning record as it is written to a file: typed and normalized.
export function tuningFileRecord(record, options = {}) {
  const normalized = normalizeTuningRecord(record, options);
  if (!normalized) return null;
  // Older files may specify the derived frequency. New files store the reference.
  delete normalized.heji_anchor_frequency;
  return { ...fileTypeTag(TUNING_FILE), ...normalized };
}

export function serializeTuningRecord(record, options = {}) {
  const file = tuningFileRecord(record, options);
  return file ? JSON.stringify(file, null, 2) : null;
}

// The settings a tuning is saved from: the live settings with the active
// controller's anchor and Exquis layout, and in HEJI mode the labels shown.
export function tuningLibrarySettings(settings, controllerId, hejiNames) {
  const persistence = withCurrentExquisPresetLayout(
    withCurrentControllerPresetAnchor(settings, controllerId), controllerId);
  if (settings.key_labels !== "heji" || !Array.isArray(hejiNames) || !hejiNames.length) return persistence;
  // In HEJI mode the visible labels are derived from the current anchor and
  // scale. Persist those effective labels rather than an unrelated, stale
  // note_names array left over from an earlier spelling frame.
  return { ...persistence, note_names: [...hejiNames] };
}

// One tuning record as a download.
export function tuningRecordFile(record) {
  const json = serializeTuningRecord(record);
  if (!json) return null;
  const name = String(record?.name ?? "").trim() || "preset";
  return { json, filename: `${exportFilename(name, "preset")}.json` };
}

// The one Tuning JSON export of the current settings, used by the Scala panel.
export function tuningExportFile(settings, modulationLibrary) {
  return tuningRecordFile(settingsToTuningRecord(settings, { modulation_library: modulationLibrary }));
}

export { CONTROLLER_ANCHOR_FIELDS };
