import { createBindingRouter, sourceId } from "./keybinding-router.js";
import { DSF_DEFAULTS } from "../dsf_synth/controls.js";
import { isMixerParameter } from "../audio/sound-mixer.js";

const midiTypes = { 9: "Note", 10: "Poly pressure", 11: "CC", 12: "Program", 13: "Pressure", 14: "Pitch bend" };
const storageKey = "hexatone_keybindings_v1";
const engines = new Set(["output_dsf", "output_sample", "output_fluidsynth", "output_osc"]);
export const isEngineBinding = id => engines.has(id);
const supported = id => typeof id === "string" && (isEngineBinding(id) || id.startsWith("recall:") || id === "osc_brightness" || isMixerParameter(id) ||
  (id.startsWith("dsf_") && typeof DSF_DEFAULTS[id.slice(4)] === "number"));

export function midiBindingInput(port, data) {
  if (!data?.length) return;
  const [status, a, b] = data;
  const kind = status >> 4;
  const type = midiTypes[kind];
  if (!type || a == null || (kind === 9 && !b)) return;
  const numbered = [9, 10, 11, 12].includes(kind);
  const value = kind === 14 ? (a + 128 * b) / 16383 : kind === 12 ? 1 : (kind === 13 ? a : b) / 127;
  if (!Number.isFinite(value)) return;
  return { source: { port: port.id, device: port.name || port.id, channel: (status & 15) + 1,
    type, ...(numbered ? { number: a } : {}) }, value };
}

export function describeSource(source) {
  if (!source) return "";
  if (source.type === "Key") return source.code;
  return [source.device, `Ch ${source.channel}`, [source.type, source.number].filter(v => v != null).join(" ")].join(" · ");
}

function validSource(source) {
  if (source?.type === "Key") return typeof source.code === "string" && !!source.code;
  if (!source || typeof source.port !== "string" || !Number.isInteger(source.channel) ||
      source.channel < 1 || source.channel > 16 || !Object.values(midiTypes).includes(source.type)) return false;
  if (["Note", "CC", "Poly pressure", "Program"].includes(source.type))
    return Number.isInteger(source.number) && source.number >= 0 && source.number <= 127;
  return true;
}

const valid = b => supported(b?.target?.id) && typeof b.target.label === "string" && validSource(b.source) &&
  [b.low, b.high, b.target.min, b.target.max].every(Number.isFinite) &&
  (b.target.id.startsWith("recall:") ? b.mode === "recall" : isEngineBinding(b.target.id) ? b.mode === "toggle" : ["linear", "toggle", "reverse"].includes(b.mode)) &&
  [b.low, b.high].every(n => n >= b.target.min && n <= b.target.max);

export const builtinKeybindings = [
  { name: "No bindings", description: "An empty setup.", bindings: [] },
  { name: "Engine switches", description: "F1–F4 toggle DSF, Internal Sounds, FluidSynth and SuperCollider.",
    bindings: [...engines].map((id, index) => ({
      target: { id, label: ["DSF Oscillator", "Internal Sounds", "FluidSynth", "SuperCollider"][index], min: 0, max: 1, step: 1 },
      source: { type: "Key", code: "F" + (index + 1) }, low: 0, high: 1, mode: "toggle",
    })) },
];

function uniqueName(name, records) {
  let result = name;
  for (let n = 2; records.some(p => p.name === result); n++) result = name + " (" + n + ")";
  return result;
}

export function createKeybindings(storage, apply, read) {
  let bindings = [];
  let presets = [];
  let selected = "";
  let builtin = false;
  let metadata = { name: "", description: "" };
  const current = () => (builtin ? builtinKeybindings : presets).find(p => p.name === selected);
  try {
    const saved = JSON.parse(storage.getItem(storageKey));
    const working = Array.isArray(saved) ? saved : saved?.bindings;
    if (Array.isArray(working)) bindings = working.filter(valid);
    if (Array.isArray(saved?.presets)) presets = saved.presets
      .filter(p => typeof p?.name === "string" && Array.isArray(p.bindings))
      .map(p => ({ name: p.name, description: typeof p.description === "string" ? p.description : "", bindings: p.bindings.filter(valid) }));
    builtin = saved?.builtin === true;
    selected = saved?.selected ?? "";
    if (!current()) { selected = ""; builtin = false; }
    metadata = { name: saved?.metadata?.name ?? selected, description: saved?.metadata?.description ?? current()?.description ?? "" };
  } catch { /* Start with an empty list when local storage is unavailable. */ }
  let draft = null;
  const changes = new EventTarget();
  const publish = () => changes.dispatchEvent(new Event("change"));
  const router = createBindingRouter(apply, read);
  router.index(bindings);
  const commit = (next, library = presets, name = selected, isBuiltin = builtin, fields = metadata) => {
    storage.setItem(storageKey, JSON.stringify({ bindings: next, presets: library, selected: name, builtin: isBuiltin, metadata: fields }));
    metadata = fields;
    builtin = isBuiltin;
    presets = library;
    selected = name;
    if (bindings !== next) {
      bindings = next;
      router.index(bindings);
    }
    draft = null;
    publish();
  };
  return {
    changes, get bindings() { return bindings; }, get draft() { return draft; },
    get presets() { return presets; }, get selected() { return selected; },
    get builtin() { return builtin; }, get metadata() { return metadata; },
    editMetadata(update) { commit(bindings, presets, selected, builtin, { ...metadata, ...update }); },
    get dirty() {
      const saved = current();
      if (metadata.name !== selected || metadata.description !== (saved?.description ?? "")) return true;
      return saved ? JSON.stringify(saved.bindings) !== JSON.stringify(bindings) : bindings.length > 0;
    },
    savePreset(name, copy = false) {
      name = name.trim();
      if (!name || (builtin && !copy)) return;
      if (copy) name = uniqueName(name, [...presets, ...builtinKeybindings]);
      else if (name !== selected && presets.some(p => p.name === name)) throw new Error("Name already in use. Choose another name or save as copy.");
      const record = { name, description: metadata.description, bindings };
      const others = copy ? presets : presets.filter(p => p.name !== selected);
      commit(bindings, [...others, record], name, false, { name, description: record.description });
    },
    selectPreset(name, isBuiltin = false) {
      const saved = (isBuiltin ? builtinKeybindings : presets).find(p => p.name === name);
      if (saved || !name) commit(saved?.bindings ?? [], presets, name, isBuiltin, { name, description: saved?.description ?? "" });
    },
    importPresets(records) {
      const next = [...presets];
      for (const record of records) {
        if (typeof record?.name !== "string" || !record.name.trim() || !Array.isArray(record.bindings) ||
            !record.bindings.every(valid))
          throw new Error("Invalid keybinding preset.");
        next.push({ name: uniqueName(record.name.trim(), next), description: typeof record.description === "string" ? record.description : "", bindings: record.bindings });
      }
      commit(bindings, next);
    },
    deletePreset() {
      if (selected && !builtin) commit(bindings, presets.filter(p => p.name !== selected), "", false);
    },
    setFine: router.setFine,
    open(target, phase = "menu", position, existing) {
      if (!supported(target.id)) return;
      draft = { ...(existing ?? { target, low: target.min, high: target.max, mode: "linear" }), position, phase, original: existing };
      publish();
    },
    edit(updates) { if (draft) { draft = { ...draft, ...updates }; publish(); } },
    cancel() { draft = null; publish(); },
    confirm() {
      if (!valid(draft)) return;
      const { target, source, low, high, mode, softPickup } = draft;
      commit([...bindings.filter(b => b !== draft.original &&
        !(b.target.id === target.id && sourceId(b.source) === sourceId(source))), { target, source, low, high, mode, softPickup }]);
    },
    remove(binding) { commit(bindings.filter(b => b !== binding)); },
    input({ source, value }) {
      if (draft) {
        if (draft.phase !== "listen") return false;
        draft = { ...draft, source, phase: "edit",
          mode: draft.target.id.startsWith("recall:") ? "recall" :
            isEngineBinding(draft.target.id) ? "toggle" : draft.source?.type === source.type ? draft.mode : ["Key", "Program"].includes(source.type) ? "toggle" : "linear" };
        publish();
        return true;
      }
      return router.input(source, value);
    },
  };
}
