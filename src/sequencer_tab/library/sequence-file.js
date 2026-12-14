// v7 stores written pitches once and keeps each note's timing and expression
// on the event. Playback and editing continue to use expanded note objects.
const pitchFields = new Set(["midicents", "ratioText", "monzo", "displayLabel", "hejiName", "scalaInterval", "rationalContext"]);

function createTable() {
  const values = [];
  const indices = new Map();
  return {
    values,
    index(value) {
      const key = JSON.stringify(value);
      if (!indices.has(key)) {
        indices.set(key, values.length);
        values.push(value);
      }
      return indices.get(key);
    },
  };
}

export function encodeSequenceFile(record) {
  const contexts = createTable();
  const pitches = createTable();
  // Only infer a missing field when its presence is guaranteed in this score.
  // Unequal values (including custom spellings) remain explicit overrides.
  const everyNote = predicate => record.snapshots.every(snapshot => (snapshot.notes ?? []).every(predicate));
  const inferVelocity = everyNote(note => note.attackVelocity === undefined || note.velocity !== undefined);
  const inferScala = everyNote(note => note.ratioText === undefined || note.scalaInterval !== undefined);
  const snapshots = record.snapshots.map(snapshot => {
    if (!Array.isArray(snapshot.notes)) return snapshot;
    const notes = snapshot.notes.map(note => {
      const pitch = {};
      const event = {};
      for (const [field, value] of Object.entries(note)) {
        if (field === "velocity" && inferVelocity && value === note.attackVelocity) continue;
        if (field === "scalaInterval" && inferScala && value === note.ratioText) continue;
        if (field === "rationalContext") pitch[field] = contexts.index(value);
        else if (pitchFields.has(field)) pitch[field] = value;
        else event[field] = value;
      }
      return [pitches.index(pitch), event];
    });
    return { ...snapshot, notes };
  });
  return { ...record, version: 7, snapshots, pitches: pitches.values, rationalContexts: contexts.values, inferVelocity, inferScala };
}

function tableValue(table, index) {
  if (!Array.isArray(table) || !Number.isInteger(index) || index < 0 || index >= table.length)
    throw new Error("Invalid sequence table reference");
  return table[index];
}

export function decodeSequenceFile(record) {
  if (record?.version !== 7) return record;
  const { pitches, rationalContexts, inferVelocity, inferScala, ...expanded } = record;
  const snapshots = record.snapshots.map(snapshot => {
    if (!Array.isArray(snapshot.notes)) return snapshot;
    const notes = snapshot.notes.map(([index, event]) => {
      const pitch = tableValue(pitches, index);
      const note = { ...structuredClone(pitch), ...event };
      if (Object.hasOwn(pitch, "rationalContext"))
        note.rationalContext = structuredClone(tableValue(rationalContexts, pitch.rationalContext));
      if (inferVelocity && !Object.hasOwn(note, "velocity") && Object.hasOwn(note, "attackVelocity"))
        note.velocity = note.attackVelocity;
      if (inferScala && !Object.hasOwn(note, "scalaInterval") && Object.hasOwn(note, "ratioText"))
        note.scalaInterval = note.ratioText;
      return note;
    });
    return { ...snapshot, notes };
  });
  return { ...expanded, version: 6, snapshots };
}
