/**
 * Type tags and versions for Hexatone's exchange files.
 *
 * Every exported file names what it is and which version of the format wrote
 * it, so an importer can reject a file meant for another area, or one written
 * by a newer Hexatone, with a clear message. Files written before the tag was
 * added have no type; readers treat them as version 0.
 */

export const TUNING_FILE = Object.freeze({ type: "hexatone-tuning", version: 1, label: "tuning" });
export const BINDINGS_FILE = Object.freeze({ type: "hexatone-bindings", version: 1, label: "keybindings" });
export const SEQUENCE_FILE = Object.freeze({ type: "hexatone-sequence", version: 7, label: "sequence" });
// Sound files predate this module and name their type in `format`.
export const SOUND_FILE = Object.freeze({ type: "hexatone-user-sound", version: 4, label: "sound" });

// A workspace holds one section per library, each with that library's typed
// records (see shared/workspace/workspace-file.js).
export const WORKSPACE_FILE = Object.freeze({ type: "hexatone-workspace", version: 1, label: "workspace" });
export const workspaceFileName = (date = new Date()) => `hexatone-workspace-${date.toISOString().slice(0, 10)}.json`;

// The workspace section that holds each library's records.
export const WORKSPACE_SECTION_FOR = Object.freeze({
  [TUNING_FILE.type]: "tunings",
  [SEQUENCE_FILE.type]: "sequences",
  [SOUND_FILE.type]: "sounds",
  [BINDINGS_FILE.type]: "bindings",
});

const KNOWN_FILE_LABELS = Object.fromEntries(
  [TUNING_FILE, BINDINGS_FILE, SEQUENCE_FILE, SOUND_FILE, WORKSPACE_FILE].map(kind => [kind.type, kind.label]),
);

export const fileTypeTag = (kind) => ({ type: kind.type, version: kind.version });

/**
 * Throws if `record` declares a different type, or a newer version than this
 * build reads. Untyped records pass, so files from older releases still open.
 */
export function checkFileType(record, kind) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return;
  const type = record.type ?? record.format;
  if (type === undefined) return;
  if (type !== kind.type) {
    const other = KNOWN_FILE_LABELS[type];
    throw new Error(other
      ? `This is a Hexatone ${other} file, not a ${kind.label} file.`
      : `This is not a Hexatone ${kind.label} file (type "${type}").`);
  }
  const version = record.version ?? 0;
  if (!Number.isInteger(version) || version < 0)
    throw new Error(`This ${kind.label} file has an invalid version.`);
  if (version > kind.version)
    throw new Error(`This ${kind.label} file was saved by a newer Hexatone (version ${version}). Update Hexatone to open it.`);
}
