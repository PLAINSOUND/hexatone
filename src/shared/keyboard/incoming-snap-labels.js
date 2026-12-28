// HEJI labels for live Snap notes sounding in a modulation frame: the key
// shows the pitch heard, not the scale degree under it.

import { spelledHejiLabel } from "../notation/key-label.js";
import { spellSlotForFrame } from "../notation/notation-frame-runtime.js";
import { createReferenceFrame } from "../notation/reference-frame.js";
import { parseExactInterval } from "../tuning/interval.js";
import { frameIdentity } from "../tuning/adaptive/frames.js";
import { collectionOf, frameOf, stepCents } from "./incoming-snap-settings.js";

const hejiFrames = new Map();
function hejiReference(label, ratio) {
  const key = `${label}|${ratio}`;
  if (!hejiFrames.has(key)) {
    let value = null;
    try {
      value = { frame: createReferenceFrame({ anchorLabel: label, anchorRatio: ratio }),
        cents: Number(parseExactInterval(String(ratio)).cents) || 0 };
    } catch { value = null; }
    hejiFrames.set(key, value);
  }
  return hejiFrames.get(key);
}

/** The HEJI label of a note's sounding pitch in a frame; null at home or when labels are not HEJI. */
export function incomingSnapFrameLabel(keys, hex) {
  const settings = keys.settings ?? {};
  if (!settings.heji || !hex?._incomingSnap || !Number.isFinite(hex._incomingSnapSteps)) return null;
  const collection = collectionOf(keys);
  const frame = collection ? frameOf(collection, hex) : null;
  if (!frame || frame === collection.home || !settings.heji_anchor_label_eff) return null;
  const { ratioText } = frameIdentity(collection, frame, hex._incomingSnapSteps);
  const cents = stepCents(keys.tuning, hex._incomingSnapSteps) + frame.cents;
  // As the scale's key labels (heji_names_keys).
  const showCents = settings.heji_show_cents !== false;
  const temperedOnly = settings.heji_tempered_only === true;
  const options = {
    temperedOnly, suppressDeviation: !showCents || temperedOnly, forceShowZeroDeviation: temperedOnly && showCents,
  };
  // The keyboard's own spelling frame: its anchor offset and any modulation.
  if (settings.heji_frame) {
    return spellSlotForFrame({ cents, sourceText: ratioText }, settings.heji_frame, options).label;
  }
  const reference = hejiReference(settings.heji_anchor_label_eff, settings.heji_anchor_ratio_eff || "1/1");
  if (!reference) return null;
  const fromAnchor = (((cents - reference.cents) % 1200) + 1200) % 1200;
  return spelledHejiLabel(reference.frame, ratioText, fromAnchor, options);
}
