// Dependency tokens give stable, human-readable identities to input references
// so diagnostics can report which playback-affecting inputs changed between
// runtime rebuilds without deep-serializing large sequencer structures.

const objectIds = new WeakMap();
let nextObjectId = 1;

function objectToken(value) {
  if (value == null) return String(value);
  const valueType = typeof value;
  if (valueType !== "object" && valueType !== "function") {
    return `${valueType}:${String(value)}`;
  }
  if (!objectIds.has(value)) {
    objectIds.set(value, nextObjectId);
    nextObjectId += 1;
  }
  const prefix = Array.isArray(value) ? "array" : valueType;
  return `${prefix}:${objectIds.get(value)}`;
}

export function buildDependencyToken(parts = []) {
  return parts.map((part) => objectToken(part)).join("|");
}

// Cue order and times survive notation, pitch and expression changes. A
// replacement, move or timing change must invalidate the old scheduler cursor.
export function sameSnapshotTimeline(previous, next) {
  if (previous === next) return true;
  if (!previous || !next || previous.length !== next.length) return false;
  return next.every((row, i) => {
    const prior = previous[i];
    if (row === prior) return true;
    if (row.id !== prior.id || row.length !== prior.length) return false;
    if (row.notes === prior.notes) return true;
    const notes = row.notes ?? [];
    const oldNotes = prior.notes ?? [];
    return notes.length === oldNotes.length && notes.every((note, j) => {
      const old = oldNotes[j];
      return note === old || (note.id === old.id && note.start === old.start &&
        note.end === old.end &&
        Number.isFinite(Number(note.midicents)) === Number.isFinite(Number(old.midicents)));
    });
  });
}
