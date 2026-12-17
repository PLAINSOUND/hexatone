/**
 * Change notices for the user libraries (tunings, sequences, sounds). Each
 * library has its own EventTarget; saving announces through here, so an
 * import that saves several libraries can hold the notices until all of
 * them are saved, and panels never see a half-imported workspace.
 */
let held = null;

/** Announces that the library behind `target` changed, or holds it. */
export function announceLibraryChange(target) {
  if (held) held.add(target);
  else target.dispatchEvent(new Event("change"));
}

/**
 * Holds library change notices until `release()`, which sends each held
 * notice once. Holds do not nest.
 */
export function holdLibraryChanges() {
  if (held) throw new Error("Library changes are already held.");
  const targets = held = new Set();
  return {
    release() {
      if (held === targets) held = null;
      for (const target of targets) target.dispatchEvent(new Event("change"));
    },
  };
}
