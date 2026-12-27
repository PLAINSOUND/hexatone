// The pitch references of the live tuning, and who reads which.
//
// - Tuning reference: the tuning's Reference Frequency (settings.fundamental
//   in App, as edited, shown, and saved). Keys reports it as
//   keys.tuningFundamental().
// - Output reference: the fundamental and central degree the outputs play
//   from. Normally the tuning's own. After a Commit in place the outputs keep
//   theirs (an output rebuilt with a new fundamental would stop or glide its
//   notes), and so does the live Keys, which holds the modulation as home's
//   transposition (keys._transpositionBase) and its screen shift
//   (keys._displayOffsetBase). Keys' own settings.fundamental is always the
//   output reference.
//
// A field stays kept while the tuning still has the value the Commit gave it.
// A new Reference Frequency is the tuning's: the outputs follow it and Keys
// folds its transposition back (Keys.updateFundamental). A new keyboard is
// built from the tuning's fields, so the outputs then take them too (App
// holds the old keyboard until both change together).

/** The reference fields a Commit in place keeps for the outputs. */
export const OUTPUT_REFERENCE_FIELDS = ["fundamental", "center_degree"];

/**
 * The output reference after a Commit in place: `outputSettings` are the
 * settings the outputs play from now, `committed` the tuning's new fields.
 */
export function keepOutputReference(outputSettings, committed) {
  const pick = source => Object.fromEntries(OUTPUT_REFERENCE_FIELDS.map(field => [field, source[field]]));
  return { committed: pick(committed), kept: pick(outputSettings) };
}

const stillKept = (settings, reference) =>
  Object.keys(reference?.kept ?? {}).filter(field => settings[field] === reference.committed[field]);

/** The settings the outputs play from: the tuning's, with any kept field. */
export function outputSettingsFor(settings, reference) {
  const kept = stillKept(settings, reference).filter(field => reference.kept[field] !== settings[field]);
  if (!kept.length) return settings;
  return { ...settings, ...Object.fromEntries(kept.map(field => [field, reference.kept[field]])) };
}

/**
 * The reference without the fields the tuning has since changed (null when
 * none is left): a field once handed back stays the tuning's, even if it
 * later returns to the committed value.
 */
export function pruneOutputReference(reference, settings) {
  if (!reference) return null;
  const kept = stillKept(settings, reference);
  if (kept.length === Object.keys(reference.kept).length) return reference;
  if (!kept.length) return null;
  const pick = source => Object.fromEntries(kept.map(field => [field, source[field]]));
  return { committed: pick(reference.committed), kept: pick(reference.kept) };
}

/** The tuning's Reference Frequency as the live Keys plays it. */
export function tuningReferenceOf(keys) {
  return keys?.tuningFundamental?.() ?? keys?.settings?.fundamental;
}

/**
 * The live Keys' tuning fields, as a tuning (for Sequencer Snap): scale,
 * reference degree, and the tuning's Reference Frequency.
 */
export function liveTuningFields(keys) {
  if (!keys?.settings) return undefined;
  return { scale: keys.settings.scale, reference_degree: keys.settings.reference_degree,
    fundamental: tuningReferenceOf(keys) };
}
