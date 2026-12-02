// The bottom detent is silence. All other fader values are decibels.
export const masterFloor = -48.1;
export const masterVolume = "master:volume";
export const masterMute = "master:mute";
const outputs = new Map();
const changes = new EventTarget();
const normalizeDb = value => Math.max(masterFloor, Math.min(12, Math.round(value * 10) / 10));
export const migrateMasterDb = value => value === -61 ? masterFloor : Math.max(-48, value);

let db = 0;
let muted = false;
try {
  const saved = Number(sessionStorage.getItem(masterVolume));
  if (Number.isFinite(saved)) db = normalizeDb(saved < masterFloor ? migrateMasterDb(saved) : saved);
  muted = sessionStorage.getItem(masterMute) === "true";
} catch { /* Audio can run without browser storage. */ }

const amplitude = () => muted || db === masterFloor ? 0 : 10 ** (db / 20);
export const readMasterOutput = id => id === masterMute ? Number(muted) : db;
export function setMasterOutput(id, value) {
  if (!Number.isFinite(Number(value))) return;
  if (id === masterMute) {
    if (muted === Boolean(value)) return;
    muted = Boolean(value);
  } else {
    const next = normalizeDb(value);
    if (next === db) return;
    db = next;
  }
  for (const [context, { node }] of outputs)
    node.gain.setTargetAtTime(amplitude(), context.currentTime, 0.01);
  try { sessionStorage.setItem(id, String(id === masterMute ? muted : db)); } catch { /* optional */ }
  changes.dispatchEvent(new Event("change"));
}
export function subscribeMasterOutput(callback) {
  changes.addEventListener("change", callback);
  return () => changes.removeEventListener("change", callback);
}
export function acquireMasterOutput(context) {
  let output = outputs.get(context);
  if (!output) {
    const node = context.createGain();
    node.gain.value = amplitude();
    node.connect(context.destination);
    output = { node, users: 0 };
    outputs.set(context, output);
  }
  output.users++;
  return output.node;
}
export function releaseMasterOutput(context) {
  const output = outputs.get(context);
  if (--output.users === 0) {
    output.node.disconnect();
    outputs.delete(context);
  }
}
