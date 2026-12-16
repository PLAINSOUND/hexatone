/*
  Parsing scale information encoded in the Scala .scl format.
  http://www.huygens-fokker.org/scala/scl_format.html

  This parser also allows encoding of key labels and key colors (hex format, i.e. #ffffff)
  Extended ABLETON_* comment lines are read, and legacy HEXATONE_* comments remain supported
  for backward compatibility when importing older files.
*/

import { deriveControllerPresetAnchorFields } from "../controllers/preset-anchors.js";

const gcd = (a, b) => {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
};

// True when no degree below the equave is a ratio: an equal division or a
// cents-only scale. Scala ratios are "n/d" or a bare integer; cents have a
// decimal point and EDO steps a backslash.
export const isTemperedOnlyScale = (scale = []) =>
  scale.slice(0, -1).every((degree) => !/^\d+(\/\d+)?$/.test(String(degree ?? "").trim()));

// Key colours for an imported scale. Colours from the file are kept
// (manual); otherwise Auto colours, except that an equal-division or
// cents-only scale gets spectrum colours, as Auto would leave it mostly white.
export const importedKeyColorMode = (scale, hasFileColors) =>
  hasFileColors ? "manual" : isTemperedOnlyScale(scale) ? "spectrum" : "auto";

export const deriveImportedLayoutSteps = (equivSteps) => {
  const count = Math.max(1, Math.round(Number(equivSteps) || 0));
  const rSteps = Math.max(2, Math.round(count / 6));

  if (rSteps <= 2) {
    return { rSteps: 2, drSteps: 1 };
  }

  // Favor a six-column octave with a diatonic-style split:
  // 5 whole-step spans land at roughly half the octave width.
  // Scales just below 6*rSteps prefer the lower half split, scales above
  // prefer the upper half split, and exact fits choose the balanced center.
  const halfOctave = rSteps / 2;
  const targetDrSteps =
    count <= 17 && rSteps <= 4
      ? 1
      : count < rSteps * 6
        ? Math.floor(halfOctave)
        : count > rSteps * 6
          ? Math.ceil(halfOctave)
          : halfOctave;

  let best = 1;
  let bestDistance = Infinity;
  for (let candidate = 1; candidate < rSteps; candidate += 1) {
    if (gcd(rSteps, candidate) !== 1) continue;
    const distance = Math.abs(candidate - targetDrSteps);
    if (
      distance < bestDistance ||
      (distance === bestDistance &&
        ((count >= rSteps * 6 && candidate > best) || (count < rSteps * 6 && candidate < best)))
    ) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return { rSteps, drSteps: best };
};

export const parseScale = (scala) => {
  const out = {
    scale: [],
    colors: [],
    labels: [],
    errors: [],
  };
  const isIntegerLine = (value) => /^\s*[0-9]+\s*$/.test(value);
  const isIntervalLine = (value) =>
    /^\s*-?[0-9]+(?:\.[0-9]*)?\s*$/.test(value) ||
    /^\s*-?[0-9]+\s*\/\s*-?[0-9]+\s*$/.test(value) ||
    /^\s*-?[0-9]+\s*\\\s*[0-9]+\s*$/.test(value);
  var lines = scala.split("\n");
  let sawComment = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    let match;
    if (line.match(/^\s*$/)) {
      continue;
    } else if ((match = line.match(/^\s*!\s*HEXATONE_NOTE_NAMES\s+(.+)$/))) {
      out.hexatone_note_names = match[1].split(",").map((s) => s.trim());
    } else if ((match = line.match(/^\s*!\s*HEXATONE_NOTE_COLORS\s+(.+)$/))) {
      out.hexatone_note_colors = match[1].split(",").map((s) => s.trim());
    } else if ((match = line.match(/^\s*!\s*HEXATONE_REFERENCE_PITCH\s+(\d+)\s+([\d.]+)$/))) {
      out.hexatone_reference_degree = parseInt(match[1]);
      out.hexatone_fundamental = parseFloat(match[2]);
    } else if ((match = line.match(/^\s*!\s*HEXATONE_midiin_anchor_note\s+(\d+)$/))) {
      out.hexatone_midiin_anchor_note = parseInt(match[1]);
    } else if ((match = line.match(/^\s*!\s*@ABL\s+([A-Z_]+)\s*(.*)$/))) {
      // Ableton directives; arguments are space-separated, quoted when they hold a space.
      (out.abl ??= {})[match[1]] = [...match[2].matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    } else if ((match = line.match(/^\s*!\s*ABLETON_REFERENCE_PITCH\s+(\d+)\s+([\d.]+)$/))) {
      out.ableton_reference_note = parseInt(match[1]);
      out.ableton_reference_freq = parseFloat(match[2]);
    } else if ((match = line.match(/^\s*!\s*ABLETON_ROOT_NOTE\s+(\d+)$/))) {
      out.ableton_root_note = parseInt(match[1]);
    } else if (line.match(/^\s*!/)) {
      // By Scala convention the first comment line may hold the file name
      // ("! pyth_12.scl"). Only that line, and only a single token ending in
      // .scl or .ascl, names the scale; other comments never do.
      if (!sawComment) {
        const header = line.split("!", 2)[1].trim();
        const match = header.match(/^(\S+)\.a?scl$/i);
        if (match) out.filename = match[1];
      }
      sawComment = true;
      continue;
    } else if (out.description === undefined) {
      const trimmed = line.trim();
      if (isIntegerLine(trimmed)) {
        let nextContent = "";
        for (let j = i + 1; j < lines.length; j += 1) {
          const candidate = lines[j].trim();
          if (!candidate) continue;
          if (candidate.startsWith("!")) continue;
          nextContent = candidate;
          break;
        }
        if (isIntervalLine(nextContent)) {
          out.equivSteps = parseInt(trimmed);
          out.description = "";
          continue;
        }
      }
      out.description = trimmed;
    } else if (!out.equivSteps && line.match(/^\s*[0-9]+\s*$/)) {
      out.equivSteps = parseInt(line.trim());
    } else if (
      (match = line.match(/^\s*(-?[0-9]+\.[0-9]*|[0-9]+\/[0-9]*|[0-9]+\\[0-9]*|[0-9]+)\s*$/))
    ) {
      out.scale.push(match[1]);
      out.labels.push(null);
      out.colors.push(null);
    } else if (
      (match = line.match(
        /^\s*(-?[0-9]+\.[0-9]*|[0-9]+\/[0-9]*|[0-9]+\\[0-9]*|[0-9]+)\s+(#[a-fA-F0-9]{6})$/,
      ))
    ) {
      out.scale.push(match[1]);
      out.labels.push(null);
      out.colors.push(match[2].toLowerCase());
    } else if (
      (match = line.match(
        /^\s*(-?[0-9]+\.[0-9]*|[0-9]+\/[0-9]*|[0-9]+\\[0-9]*|[0-9]+)\s+(.*)\s+(#[a-fA-F0-9]{6})$/,
      ))
    ) {
      out.scale.push(match[1]);
      out.labels.push(match[2].trim());
      out.colors.push(match[3].toLowerCase());
    } else if (
      (match = line.match(
        /^\s*(-?[0-9]+\.[0-9]*|[0-9]+\/[0-9]*|[0-9]+\\[0-9]*|[0-9]+\\[0-9]*|[0-9]+)\s+(.*)\s*$/,
      ))
    ) {
      out.scale.push(match[1]);
      out.labels.push(match[2].trim());
      out.colors.push(null);
    } else {
      out.errors.push({ line: i, value: line, error: "Unexpected token." });
    }
  }
  if (out.equivSteps !== out.scale.length) {
    out.errors.push({
      line: lines.length,
      error: `${out.equivSteps} pitches specified, but ${out.scale.length} provided`,
    });
  }
  if (!out.equivSteps && out.scale.length > 0) {
    out.equivSteps = out.scale.length;
  }
  if (out.abl) applyAblDirectives(out);
  return out;
};

/**
 * Read an .ascl's reference pitch, key range and note names into the
 * Hexatone fields. Explicit `! HEXATONE_*` comments take precedence.
 * `ascl_degree0_note` is the MIDI key of degree 0 in the reference's octave.
 */
const applyAblDirectives = (out) => {
  const size = out.scale.length;
  if (!size) return;
  const reference = out.abl.REFERENCE_PITCH?.map(Number);
  if (reference?.length === 3 && reference.every(Number.isFinite) && reference[1] >= 0 && reference[1] < size && reference[2] > 0) {
    const [octave, index, frequency] = reference;
    let fundamental = frequency;
    const range = out.abl.NOTE_RANGE_BY_INDEX?.map(Number);
    if (range?.length >= 2 && Number.isFinite(range[0]) && Number.isFinite(range[1])) {
      // Live puts the range's first note on MIDI 0.
      let degree0Note = (octave - range[0]) * size - range[1];
      const equave = parseScalaInterval(String(out.scale[size - 1]), "degree").cents;
      while (degree0Note < 0) { degree0Note += size; fundamental *= 2 ** (equave / 1200); }
      while (degree0Note > 127) { degree0Note -= size; fundamental /= 2 ** (equave / 1200); }
      out.ascl_degree0_note = degree0Note;
    }
    out.hexatone_reference_degree ??= index;
    out.hexatone_fundamental ??= fundamental;
  }
  const names = out.abl.NOTE_NAMES;
  if (!out.hexatone_note_names && names?.length === size) out.hexatone_note_names = names;
};

// Convert a scale degree string to cents.
// Handles: ratio (3/2), decimal cents (701.955), EDO step (7\12), plain integer (3 → 3/1).
// Bend ranges are converted on every pitch-bend message but change only with
// settings; remember the few distinct strings instead of re-parsing them.
const cachedScalaCents = new Map();
export const scalaToCentsCached = (line) => {
  if (typeof line !== "string") return scalaToCents(line);
  let cents = cachedScalaCents.get(line);
  if (cents === undefined) {
    if (cachedScalaCents.size >= 32) cachedScalaCents.clear();
    cents = scalaToCents(line);
    cachedScalaCents.set(line, cents);
  }
  return cents;
};

export const scalaToCents = (line) => {
  if (typeof line === "number") {
    return line > 0 ? (1200 * Math.log(line)) / Math.log(2) : 0;
  }
  const text = typeof line === "string" ? line.trim() : "";
  if (text === "") {
    return NaN;
  }
  if (text === "0") {
    return 0;
  }
  if (text.match(/\//)) {
    const nd = text.split("/");
    return (1200 * Math.log(parseInt(nd[0]) / parseInt(nd[1]))) / Math.log(2);
  } else if (text.match(/\./)) {
    return parseFloat(text);
  } else if (text.match(/\\/)) {
    const edo = text.split("\\");
    return (parseFloat(edo[0]) * 1200) / parseFloat(edo[1]);
  } else {
    return (1200 * Math.log(parseInt(text))) / Math.log(2);
  }
};

/**
 * Parse and validate a Scala-style interval string.
 *
 * @param {string} str   Raw user input (ratio, cents, EDO step, plain integer).
 * @param {'degree'|'interval'} context
 *   'degree'   — 0¢ is valid (unison in a scale).
 *   'interval' — 0¢ is invalid (meaningless bend / equave range).
 * @returns {{ cents: number|null, valid: boolean, error: string|null }}
 */
export function parseScalaInterval(str, context = "degree") {
  if (typeof str !== "string" || str.trim() === "") {
    return { cents: null, valid: false, error: "empty" };
  }
  let cents;
  try {
    cents = scalaToCents(str);
  } catch {
    return { cents: null, valid: false, error: "parse error" };
  }
  if (!isFinite(cents) || isNaN(cents)) {
    return { cents: null, valid: false, error: "invalid" };
  }
  if (cents < 0) {
    return { cents, valid: false, error: "negative" };
  }
  if (cents === 0 && context === "interval") {
    return { cents: 0, valid: true, error: null };
  }
  return { cents, valid: true, error: null };
}

// Normalise a scale degree to either ratio or cents string.
// EDO steps (n\m) and plain integers are converted to cents.
// Ratios and cents strings are returned unchanged.
export const normaliseDegree = (line) => {
  if (!line) return "0.";
  const text = String(line).trim();
  if (text === "0") return "0.";
  if (text.match(/\//)) return text; // ratio — keep as-is
  if (text.match(/\./)) {
    return text.endsWith(".") ? `${text}0` : text; // cents — keep as-is, but normalise trailing dot
  }
  if (text.match(/\\/)) {
    // EDO step — convert to cents
    const cents = scalaToCents(text);
    return cents.toFixed(6);
  }
  // plain integer — treat as ratio n/1
  return `${parseInt(text)}/1`;
};

// Normalise a HEJI anchor ratio/cents field to a canonical Scala string,
// preferring a ratio form for unison.
export const normaliseHejiAnchorRatio = (line) => {
  if (typeof line !== "string" || line.trim() === "") return null;
  const parsed = parseScalaInterval(line, "degree");
  if (!parsed.valid) return null;
  if (parsed.cents === 0) return "1/1";
  return normaliseDegree(line.trim());
};

// Convert scale data from string to label
export const scalaToLabels = (line) => {
  const text = typeof line === "string" ? line.trim() : "";
  if (text === "") return "";
  if (text.match(/\//)) {
    if (text.length > 7) {
      const nd = text.split("/");
      const cents = (1200 * Math.log(parseInt(nd[0]) / parseInt(nd[1]))) / Math.log(2);
      return " " + Math.round(cents).toString() + ".";
    } else {
      return text;
    }
  } else if (text.match(/\\/)) {
    const edo = text.split("\\");
    const cents = (parseFloat(edo[0]) * 1200) / parseFloat(edo[1]);
    return " " + Math.round(cents).toString() + ".";
  } else if (text.match(/\./)) {
    const cents = parseFloat(text);
    return " " + Math.round(cents).toString() + ".";
  } else {
    return text + "/1";
  }
};

// Convert parsed scale data to labels
export const parsedScaleToLabels = (scale) => {
  return scale.map((i) => scalaToLabels(i));
};

// ─── Serialisers ──────────────────────────────────────────────────────────────

// Build a plain standard Scala file string from current settings.
// EDO steps are converted to cents; integers become ratios.
// No extended metadata — maximum compatibility.
export const settingsToPlainScala = (settings) => {
  const name = settings.name || "custom";
  const description = settings.description || name;
  // settings.scale has degree 0 (0.0) prepended and equivInterval appended by normalize();
  // persisted tuning records store the raw scala array without degree 0.
  // We work from settings.scale_import parse if available, else reconstruct.
  const rawScale = getRawScale(settings);
  const lines = [
    `! ${name}.scl`,
    `!`,
    description,
    rawScale.length.toString(),
    `!`,
    ...rawScale.map((d) => ` ${normaliseDegree(d)}`),
  ];
  return lines.join("\n") + "\n";
};

// One line of Scala text: whitespace, including line breaks, collapses to single spaces.
const scalaTextLine = value => String(value ?? "").replace(/\s+/gu, " ").trim();

/**
 * Build an Ableton .ascl file (Live 12.1 ASCL specification): a Scala file with
 * `! @ABL` directives after the pitch list. REFERENCE_PITCH sets the reference
 * degree's frequency and NOTE_RANGE_BY_INDEX puts degree 0 of the .kbm mapping
 * on the same MIDI key, so Live maps a keyboard as the .kbm export does. Both
 * use the same octave numbers, so only their difference matters; degree 0 at
 * MIDI 60 falls in octave 3, Live's middle-C octave.
 */
export const settingsToAbletonScala = (settings, anchorNote = 60) => {
  const name = scalaTextLine(settings.name) || "custom";
  const text = scalaTextLine(settings.description) || name;
  const description = text.startsWith("!") ? `Tuning: ${text}` : text;
  const rawScale = getRawScale(settings);
  const { mapSize, middleNote, referenceNote, referenceFrequency } = scalaKeyboardMapping(settings, anchorNote);
  const octaveOf = (note) => Math.floor((note - middleNote) / mapSize);
  const indexOf = (note) => ((((note - middleNote) % mapSize) + mapSize) % mapSize);
  // Octave numbers: Live's convention for the octave holding degree 0, kept
  // inside REFERENCE_PITCH's allowed range of -2 to 8.
  let base = Math.floor(middleNote / 12) - 2;
  base = Math.min(8, Math.max(-2, base + octaveOf(referenceNote))) - octaveOf(referenceNote);
  const lines = [
    `! ${name}.ascl`,
    `!`,
    description,
    rawScale.length.toString(),
    `!`,
    ...rawScale.map((d) => ` ${normaliseDegree(d)}`),
    `!`,
    `! @ABL REFERENCE_PITCH ${base + octaveOf(referenceNote)} ${indexOf(referenceNote)} ${formatFrequency(referenceFrequency)}`,
    ...(Math.abs(base + octaveOf(0)) <= 99
      ? [`! @ABL NOTE_RANGE_BY_INDEX ${base + octaveOf(0)} ${indexOf(0)}`] : []),
    `! @ABL SOURCE Hexatone`,
  ];
  return lines.join("\n") + "\n";
};

/**
 * Keyboard mapping for a generic (non-MPE, single-channel) MIDI keyboard,
 * matching Hexatone's sequential input: the anchor note plays the centre
 * degree and each key is the next scale step. So degree 0 sits at
 * `anchor - center_degree`, and the reference degree, which sounds at the
 * fundamental, sits `reference_degree` keys above that. Notes outside 0–127
 * move by whole equaves; the reference frequency moves with its note.
 */
export const scalaKeyboardMapping = (settings, anchorNote = 60) => {
  const rawScale = getRawScale(settings);
  const mapSize = rawScale.length || settings.equivSteps || 12;
  const equaveCents = rawScale.length
    ? parseScalaInterval(String(rawScale[rawScale.length - 1]), "degree").cents
    : (settings.equivInterval || 1200);
  const centerDegree = Number.isFinite(settings.center_degree) ? settings.center_degree : 0;
  const referenceDegree = Number.isFinite(settings.reference_degree) ? settings.reference_degree : 0;
  const fundamental = Number.isFinite(settings.fundamental) && settings.fundamental > 0 ? settings.fundamental : 440;
  // Whole equaves needed to bring a note into 0–127.
  const equavesInto = (note) => (note < 0 ? Math.ceil(-note / mapSize) : note > 127 ? -Math.ceil((note - 127) / mapSize) : 0);

  let middleNote = anchorNote - centerDegree;
  middleNote += equavesInto(middleNote) * mapSize;
  let referenceNote = middleNote + referenceDegree;
  const shift = equavesInto(referenceNote);
  referenceNote += shift * mapSize;
  const referenceFrequency = fundamental * 2 ** ((shift * equaveCents) / 1200);
  return { mapSize, middleNote, referenceNote, referenceFrequency, octaveDegree: mapSize };
};

const formatFrequency = (hz) => String(Number(hz.toPrecision(12)));

// Build a .kbm keyboard mapping file string from current settings.
export const settingsToKbm = (settings, anchorNote = 60) => {
  const { mapSize, middleNote, referenceNote, referenceFrequency, octaveDegree } = scalaKeyboardMapping(settings, anchorNote);
  const lines = [
    `! ${settings.name || "custom"}.kbm`,
    `!`,
    `! Hexatone sequential mapping for a generic MIDI keyboard: one key per scale step.`,
    `!`,
    `! Size of map:`,
    String(mapSize),
    `! First MIDI note number to retune:`,
    `0`,
    `! Last MIDI note number to retune:`,
    `127`,
    `! Middle note where the first entry of the mapping is mapped to:`,
    String(middleNote),
    `! Reference note for which frequency is given:`,
    String(referenceNote),
    `! Frequency to tune the above note to:`,
    formatFrequency(referenceFrequency),
    `! Scale degree to consider as formal octave:`,
    String(octaveDegree),
    `! Mapping.`,
    ...Array.from({ length: mapSize }, (_, i) => String(i)),
  ];
  return lines.join("\n") + "\n";
};

// ─── Internal helper ──────────────────────────────────────────────────────────

// Extract the raw scale array (without degree 0, with equivInterval at end)
// as stored in tuning JSON / settings.scale before normalize() processes it.
// settings.scale after normalize() has 0 prepended and equivInterval popped off.
// We detect which form we have by checking if settings.scale[0] === 0.
const getRawScale = (settings) => {
  if (!settings.scale || !settings.scale.length) return [];
  const s = settings.scale;
  // After normalize(), scale[0] is 0 (the implicit fundamental) and equivInterval
  // has been popped. We need to reconstruct: drop the first element and append equivInterval.
  if ((parseFloat(s[0]) === 0 || s[0] === "0" || s[0] === 0) && settings.equivInterval) {
    return [...s.slice(1), settings.equivInterval.toFixed(6)];
  }
  // Pre-normalize form — use as-is
  return s;
};

export const hasNegativeScalaExportValues = (settings) => {
  const rawScale = getRawScale(settings);
  return rawScale.some((degree) => parseScalaInterval(String(degree ?? ""), "degree").cents < 0);
};

export const derivePresetControllerAnchorFields = (settings = {}) => {
  return deriveControllerPresetAnchorFields(settings);
};

// ─── Folder import helper ─────────────────────────────────────────────────────

// Parse a single file (by name and text content) into a preset object.
// Handles .json (Hexatone preset JSON), .ascl and .scl (Scala formats).
// Returns a preset object or null if the file could not be parsed.
export const fileToPreset = (filename, text) => {
  const ext = filename.split(".").pop().toLowerCase();

  if (ext === "json") {
    try {
      const preset = JSON.parse(text);
      // Must have at minimum a name and a scale
      if (!preset.name || !preset.scale) return null;
      return preset;
    } catch {
      return null;
    }
  }

  if (ext === "scl" || ext === "ascl") {
    const parsed = parseScale(text);
    if (!parsed.scale || !parsed.scale.length) return null;
    const importedEquivSteps = Number.isFinite(Number(parsed.equivSteps))
      ? Number(parsed.equivSteps)
      : parsed.scale.length;
    const { rSteps, drSteps } = deriveImportedLayoutSteps(importedEquivSteps);

    // Scala names a scale by its file name; shown without extension, "_" as space.
    const name = (parsed.filename || filename.replace(/\.(a?scl)$/i, "")).replace(/_/g, " ");

    const note_names = parsed.hexatone_note_names || [];
    const note_colors = parsed.hexatone_note_colors || [];
    const hasMetadata = note_names.some((n) => n) || note_colors.some((c) => c);
    const key_colors_mode = importedKeyColorMode(parsed.scale, note_colors.some((c) => c));

    return {
      name,
      description: parsed.description || "",
      scale_import: text,
      scale: parsed.scale,
      equivSteps: importedEquivSteps,
      note_names,
      note_colors,
      rSteps,
      drSteps,
      key_labels: hasMetadata ? "note_names" : "heji",
      key_colors_mode,
      auto_colors: key_colors_mode === "auto",
      spectrum_colors: key_colors_mode === "spectrum",
      fundamental_color: "#ffdbe8",
      fundamental: parsed.hexatone_fundamental || 440,
      reference_degree: parsed.hexatone_reference_degree || 0,
      // An .ascl's key mapping is for a piano-style keyboard and is not a
      // tuning setting, so a library import does not turn it into an anchor.
      midiin_anchor_note: parsed.hexatone_midiin_anchor_note ?? 60,
    };
  }

  return null;
};
