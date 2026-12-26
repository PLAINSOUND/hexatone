// This module owns the shared bookkeeping for sounding-note collections.
// It creates the note-state containers used by Keys and provides helpers for
// iterating active notes, tracking sustained notes, and answering simple
// questions such as "is anything sounding?" or "is this coord still active?".
// It does not trigger synth note-ons/-offs or redraw the canvas.

function coordKey(coords) {
  return `${coords.x},${coords.y}`;
}

function coordsMatch(a, b) {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

export function createSoundingNoteState() {
  return {
    sustain: false,
    latch: false,
    sustainedNotes: [],
    sustainedCoords: new Set(),
    sustainKeyHeld: false,
    typingKeys: new Set(),
    spaceSustainHeld: false,
    spaceSustainReleasePending: false,
    isTuneDragging: false,
    pressedKeys: new Set(),
    shiftSustainedKeys: new Set(),
    activeMouse: null,
    activeTouch: new Map(),
    touchCoords: new Map(),
    activeKeyboard: new Map(),
    activeMidi: new Map(),
    activeMidiByChannel: new Map(),
    isTouchDown: false,
    isMouseDown: false,
  };
}

export function* iterActiveHexes(state) {
  if (state.activeMouse) yield state.activeMouse;
  yield* state.activeTouch.values();
  yield* state.activeKeyboard.values();
  yield* state.activeMidi.values();
}

// Every sounding voice once: held, then sustained. A Shift-latched voice is
// in both lists.
export function* iterSoundingHexes(state) {
  const seen = new Set();
  for (const hex of iterActiveHexes(state)) {
    if (seen.has(hex)) continue;
    seen.add(hex);
    yield hex;
  }
  for (const [hex] of state.sustainedNotes) {
    if (seen.has(hex)) continue;
    seen.add(hex);
    yield hex;
  }
}

export function isCoordActive(state, coords) {
  for (const hex of iterActiveHexes(state)) {
    if (hex?.release) continue;
    if (hex.coords.equals(coords)) return true;
  }
  return false;
}

export function hasSoundingNotes(state) {
  return (
    state.activeMouse !== null ||
    state.activeTouch.size > 0 ||
    state.activeKeyboard.size > 0 ||
    state.activeMidi.size > 0 ||
    state.sustainedNotes.length > 0
  );
}

export function collectSoundingHexes(state, options = {}) {
  const out = [...iterActiveHexes(state), ...state.sustainedNotes.map(([hex]) => hex)];
  if (options.includeRecentReleased && options.recentReleasedHexes) {
    out.push(...options.recentReleasedHexes.keys());
  }
  return out;
}

export function findSustainedHexIndex(state, coords) {
  return state.sustainedNotes.findIndex(([hex]) => coordsMatch(hex.coords, coords));
}

export function addSustainedHex(state, hex, releaseVelocity = 0) {
  const key = coordKey(hex.coords);
  // Retriggers can create distinct voices at the same coordinate. Retain every
  // voice for pedal-up, but never enqueue the same voice twice.
  const existingIndex = state.sustainedNotes.findIndex(([held]) => held === hex);
  if (existingIndex !== -1) {
    return {
      added: false,
      key,
      index: existingIndex,
      entry: state.sustainedNotes[existingIndex],
    };
  }
  const entry = [hex, releaseVelocity];
  state.sustainedNotes.push(entry);
  state.sustainedCoords.add(key);
  return {
    added: true,
    key,
    index: state.sustainedNotes.length - 1,
    entry,
  };
}

/**
 * A sustained voice moved from `previous` to its current coords (live Snap
 * retuning in place): keep sustainedCoords in step, so the old key goes dark.
 */
export function moveSustainedHexCoords(state, hex, previous) {
  if (!previous || !state.sustainedNotes.some(([held]) => held === hex)) return;
  if (!state.sustainedNotes.some(([held]) => held !== hex && coordsMatch(held.coords, previous))) {
    state.sustainedCoords.delete(coordKey(previous));
  }
  if (hex.coords) state.sustainedCoords.add(coordKey(hex.coords));
}

export function removeSustainedHex(state, coords) {
  const index = findSustainedHexIndex(state, coords);
  if (index === -1) return null;
  const [entry] = state.sustainedNotes.splice(index, 1);
  if (findSustainedHexIndex(state, coords) === -1) {
    state.sustainedCoords.delete(coordKey(coords));
  }
  return {
    index,
    entry,
    key: coordKey(coords),
  };
}

export function clearSustainedHexes(state) {
  const notes = state.sustainedNotes;
  state.sustainedNotes = [];
  state.sustainedCoords.clear();
  return notes;
}
