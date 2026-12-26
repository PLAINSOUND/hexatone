import { isSoundSelector } from "../audio/sound-selector.js";
import { layerSwitches } from "../audio/layer-switches.js";
import { launchControlPreset } from "../controllers/launch-control-xl.js";
import { masterVolume, masterMute, masterFloor, migrateMasterDb } from "../audio/master-output.js";
import { midiSettingBindings } from "./midi-setting-bindings.js";
import { transportButtons } from "./workspace-bindings.js";
import { exquisPanelButtons } from "./exquis-control-bindings.js";
import { ccValueFor, createBindingRouter, isRelease, sourceId } from "./keybinding-router.js";
import { isSoundParameter } from "../audio/sound-session.js";
import { BINDINGS_FILE, fileTypeTag } from "../persistence/file-types.js";
import { isReservedName, uniqueLibraryName } from "../persistence/library-io.js";
import { replaceInLibrary } from "../persistence/library-order.js";
import noteKeys from "../keyboard/keycodes.js";

const midiTypes = { 9: "Note", 10: "Poly pressure", 11: "CC", 12: "Program", 13: "Pressure", 14: "Pitch bend" };
const storageKey = "hexatone_keybindings_v1";
const engines = new Set(["output_dsf", "output_sample", "output_fluidsynth", "output_osc"]);
export const isEngineBinding = id => engines.has(id);
// The switch that lets the computer keyboard play the canvas. Each keybinding
// set stores it; a set without the field plays.
export const computerKeyboard = "computer_keyboard";
// F8 always switches the computer keyboard on or off, ahead of user bindings.
export const isKeyboardSwitchKey = e => e.code === "F8" && !e.metaKey && !e.ctrlKey && !e.altKey;
// Built-in computer-keyboard keys. A user binding runs first and overrides them.
const builtinKeys = {
  Space: "the sustain pedal (Shift+Space toggles sustain)",
  ArrowUp: "Previous Snapshot", ArrowDown: "Next Snapshot",
  ArrowLeft: "Previous Cue", ArrowRight: "Next Cue", Escape: "Stop and rewind",
  Enter: "Snapshot", NumpadEnter: "Snapshot",
  Backspace: "PANIC", Delete: "PANIC", Backquote: "MOD", IntlBackslash: "MOD",
};
// Explains what a user binding on this key replaces, or "" for a free key.
export function builtinKeyConflict(source, keyboardPlays = true) {
  if (source?.type !== "Key") return "";
  const role = builtinKeys[source.code] ?? (Object.hasOwn(noteKeys, source.code) ? "a note on the canvas" : "");
  if (!role) return "";
  // Delete is always PANIC. Shift+Backspace stays PANIC even when Backspace is bound.
  if (source.code === "Backspace")
    return `This key plays PANIC${keyboardPlays ? "" : " while Computer Keyboard Plays Canvas is on"}. Your binding will override it; Shift+Backspace stays PANIC.`;
  if (source.code === "Delete") return "This key plays PANIC. Your binding will override it; Shift+Backspace stays PANIC.";
  if (!keyboardPlays) return `While Computer Keyboard Plays Canvas is on, this key plays ${role}. Your binding will override it.`;
  return `This key plays ${role} while Computer Keyboard Plays Canvas is on. Your binding will override it.`;
}
const keyboardField = plays => (plays === false ? { keyboardPlays: false } : {});
export const isSwitchBinding = id => id === computerKeyboard || isEngineBinding(id) || id === "midiin_bend_bypass" || id === "midiin_incoming_snap" || id === "sequencer:snap" || id === masterMute || layerSwitches.includes(id);
const supported = id => typeof id === "string" && (isSoundSelector(id) || id === masterVolume || Object.hasOwn(midiSettingBindings, id) || isSwitchBinding(id) || id.startsWith("recall:") || id === "transport:speed" || id === "transport:pitch" || isSoundParameter(id));

export function midiBindingInput(port, data) {
  if (!data?.length) return;
  const [status, a, b] = data;
  const kind = status >> 4;
  const type = midiTypes[kind];
  if (a == null) return;
  const channel = (status & 15) + 1;
  // Note-off (or note-on at velocity 0) is the release of a Note source.
  if (kind === 8 || (kind === 9 && !b))
    return { source: { port: port.id, device: port.name || port.id, channel, type: "Note", number: a }, value: 0 };
  if (!type) return;
  const numbered = [9, 10, 11, 12].includes(kind);
  const value = kind === 14 ? (a + 128 * b) / 16383 : kind === 12 ? 1 : (kind === 13 ? a : b) / 127;
  if (!Number.isFinite(value)) return;
  return { source: { port: port.id, device: port.name || port.id, channel,
    type, ...(numbered ? { number: a } : {}) }, value };
}

// Port names are long and repetitive ("LCXL3 DAW Out", "Launch Control XL 3
// MIDI"). Keep the part that tells devices and modes apart.
export function shortDeviceName(name) {
  return String(name ?? "")
    .replace(/^Novation\s+/i, "")
    .replace(/\b(?:LCXL\s?3|Launch\s?Control\s?XL\s?3)\b/i, "XL3")
    .replace(/\s+(?:Out|In|Output|Input|Port)(?:\s+\d+)?$/i, "")
    .trim() || String(name ?? "");
}

export function describeSource(source) {
  if (!source) return "";
  if (source.type === "Key") return source.code;
  if (source.type === "Exquis button") return [shortDeviceName(source.device), exquisPanelButtons.get(source.number)].join(" · ");
  const device = source.controller === "xl3-daw" ? "XL3" : shortDeviceName(source.device);
  return [device, `Ch ${source.channel}`, [source.type, source.number].filter(v => v != null).join(" ")].join(" · ");
}

function validSource(source) {
  if (source?.type === "Key") return typeof source.code === "string" && !!source.code;
  if (source?.type === "Exquis button") return (source.port === undefined || typeof source.port === "string") && exquisPanelButtons.has(source.number);
  const followsController = ["exquis", "xl3-midi", "xl3-daw"].includes(source?.controller) && source.type === "CC" && source.port === undefined;
  if (!source || (!followsController && typeof source.port !== "string") || !Number.isInteger(source.channel) ||
      source.channel < 1 || source.channel > 16 || !Object.values(midiTypes).includes(source.type)) return false;
  if (["Note", "CC", "Poly pressure", "Program"].includes(source.type))
    return Number.isInteger(source.number) && source.number >= 0 && source.number <= 127;
  return true;
}

export const sustainLatchTarget = "recall:canvas:sustain";
export const sustainPedalOverrideWarning = "This keybinding overrides normal sustain pedal behaviour with a latched sustain. " +
  "Notes may be toggled on and off individually. Are you sure?";

const valid = b => supported(b?.target?.id) && typeof b.target.label === "string" && validSource(b.source) &&
  [b.low, b.high, b.target.min, b.target.max].every(Number.isFinite) &&
  (b.target.id.startsWith("recall:") ? b.mode === "recall" : isSwitchBinding(b.target.id) ? b.mode === "toggle" : ["linear", "toggle", "reverse"].includes(b.mode)) &&
  [b.low, b.high].every(n => n >= b.target.min && n <= b.target.max);

function migrateBinding(binding) {
  if (binding.target.id !== masterVolume || binding.target.min !== -61) return binding;
  return { ...binding, target: { ...binding.target, min: masterFloor, step: 0.1 },
    low: migrateMasterDb(binding.low), high: migrateMasterDb(binding.high) };
}

function exquisCC(number, id, label, min, max, step, mode = "linear") {
  return { target: { id, label, min, max, step },
    source: { controller: "exquis", device: "Exquis", type: "CC", channel: 1, number },
    low: min, high: max, mode };
}

const engineSwitches = [...engines].map((id, index) => ({
  target: { id, label: ["DSF Oscillator", "Built-in Samples", "FluidSynth", "SuperCollider"][index], min: 0, max: 1, step: 1 },
  source: { type: "Key", code: "F" + (index + 1) }, low: 0, high: 1, mode: "toggle",
}));

export const builtinKeybindings = [
  { name: "Built-in Commands", description: [
    "Note keys play the canvas (H is the centre). Shift+note latches a note. Shift+Space toggles sustain. Hold Space to sustain and release to unlatch. ←/→ step through cues, ↑/↓ through snapshots. Esc stops and rewinds. Enter takes a snapshot, Backspace is PANIC, Backquote is MOD.",
    "MIDI follows the selected input’s settings.",
  ].join("\n"), bindings: [] },
  { name: "Engine Switches", description: "Built-in Commands, plus F1–F4 to switch the DSF Oscillator, Built-in Samples, FluidSynth, and SuperCollider on and off.",
    bindings: engineSwitches },
  { name: "Exquis", description: [
    "In App Mode, Exquis follows Hexatone Layout. Single dot: Pitch Bend Bypass (green on, red bypassed). Round arrows: momentary sustain. Four circles: the last played key becomes the anchor; held notes keep sounding. Play: pause or resume timed playback. Back/Forward: previous or next cue.",
    "Top encoder: Master Volume; press to mute. Bottom encoder: SuperCollider brightness. F1–F4: engines on and off.",
  ].join("\n"),
    bindings: [[5, "timed-play", transportButtons["timed-play"]], [8, "marker-back", "Previous Cue"], [9, "marker-forward", "Next Cue"]]
      .map(([number, action, label]) => ({
        target: { id: "recall:transport:" + action, label, min: 0, max: 1, step: 1 },
        source: { type: "Exquis button", device: "Exquis", number }, low: 0, high: 1, mode: "recall",
      })).concat(
        exquisCC(41, masterVolume, "Master Volume", masterFloor, 12, 0.1),
        exquisCC(21, masterMute, "Master Mute", 0, 1, 1, "toggle"),
        exquisCC(44, "osc_brightness", "SuperCollider Brightness", 0, 1, 0.01),
        engineSwitches,
      ) },
  launchControlPreset(false), launchControlPreset(true),

];

/**
 * Reads one imported keybinding set. Returns null for a record without a name
 * or binding list; throws, naming the binding, when one binding is not valid.
 */
export function normalizeBindingPreset(record) {
  if (typeof record?.name !== "string" || !record.name.trim() || !Array.isArray(record.bindings)) return null;
  const invalid = record.bindings.findIndex(binding => !valid(binding));
  if (invalid >= 0) throw new Error(`binding ${invalid + 1} is not valid`);
  return { name: record.name.trim(), description: typeof record.description === "string" ? record.description : "",
    ...keyboardField(record.keyboardPlays), bindings: record.bindings.map(migrateBinding) };
}

// The shared import rules for the keybinding library (see library-io.js).
export const BINDINGS_LIBRARY = Object.freeze({
  kind: BINDINGS_FILE,
  itemLabel: "keybinding set",
  normalize: normalizeBindingPreset,
  reserved: builtinKeybindings.map(preset => preset.name),
  fallback: "User Keybindings",
  toFile: preset => ({ ...fileTypeTag(BINDINGS_FILE), name: preset.name, description: preset.description ?? "",
    ...keyboardField(preset.keyboardPlays), bindings: preset.bindings }),
});

const uniqueName = (name, records) => uniqueLibraryName(name, records.map(p => p.name), BINDINGS_LIBRARY);

// With Keybindings off in Restore on Reload, a new page starts from the
// built-in commands. Saved keybinding presets are kept.
export function resetKeybindingSelection(storage) {
  try {
    const saved = JSON.parse(storage.getItem(storageKey) || "null");
    const presets = Array.isArray(saved?.presets) ? saved.presets : [];
    storage.setItem(storageKey, JSON.stringify({ bindings: [], presets, selected: "Built-in Commands",
      builtin: true, builtinEdited: false, metadata: { name: "Built-in Commands", description: builtinKeybindings[0].description } }));
  } catch { /* Storage unavailable: nothing was restored either. */ }
}

export function createKeybindings(storage, apply, read) {
  let exquisPort;
  let exquisSustainCC = 33;
  let xlInputs = {};
  let bindings = [];
  let presets = [];
  let selected = "Built-in Commands";
  let builtin = true;
  let metadata = { name: selected, description: builtinKeybindings[0].description };
  let keyboardPlays = true;
  const current = () => (builtin ? builtinKeybindings : presets).find(p => p.name === selected);
  try {
    const saved = JSON.parse(storage.getItem(storageKey));
    const working = Array.isArray(saved) ? saved : saved?.bindings;
    if (Array.isArray(working)) bindings = working.filter(valid).map(migrateBinding);
    if (Array.isArray(saved?.presets)) presets = saved.presets
      .filter(p => typeof p?.name === "string" && Array.isArray(p.bindings))
      .map(p => ({ name: p.name, description: typeof p.description === "string" ? p.description : "",
        ...keyboardField(p.keyboardPlays), bindings: p.bindings.filter(valid).map(migrateBinding) }));
    keyboardPlays = saved?.keyboardPlays !== false;
    builtin = saved?.builtin === true;
    selected = saved?.selected ?? (Array.isArray(saved) || bindings.length ? "" : "Built-in Commands");
    if (builtin && ["No bindings", "Built-in only"].includes(selected)) selected = "Built-in Commands";
    if (builtin && selected === "Engine switches") selected = "Engine Switches";
    if (!current()) {
      selected = bindings.length || selected === "" ? "" : "Built-in Commands";
      builtin = selected === "Built-in Commands";
    }
    metadata = { name: saved?.metadata?.name ?? selected, description: saved?.metadata?.description ?? current()?.description ?? "" };
    if (builtin && selected === "Built-in Commands" && saved?.selected == null)
      metadata = { name: selected, description: current().description };
    if (builtin && selected !== saved?.selected && metadata.name === saved?.selected) metadata.name = selected;
    if (builtin && selected === "Built-in Commands" && metadata.description === "An empty setup.") metadata.description = current().description;
    if (builtin && current()) {
      // Older versions stored a full copy even when the factory preset was untouched.
      const legacyDescription = "Play pauses or resumes timed playback. Back and Forward step through cues.";
      const previousDescriptions = [legacyDescription, legacyDescription + " CC44 controls SuperSonic brightness.",
        legacyDescription + " These sequencer bindings are active only when Exquis is linked to a Hexatone layout in App Mode. CC44 controls SuperSonic brightness."];
      const legacyDefault = saved?.builtinEdited == null && selected === "Exquis" && metadata.name === selected &&
        previousDescriptions.includes(metadata.description) && JSON.stringify(bindings) === JSON.stringify(
          current().bindings.filter(b => b.source.type === "Exquis button" || (b.source.number === 44 && metadata.description.includes("CC44")))
            .map(b => b.source.number === 5 && bindings[0]?.target?.label === "Play or pause timed playback"
              ? { ...b, target: { ...b.target, label: "Play or pause timed playback" } } : b));
      if (saved?.builtinEdited === false || legacyDefault) {
        bindings = current().bindings;
        metadata = { name: selected, description: current().description };
        keyboardPlays = true;
      }
    }
  } catch { /* Start with an empty list when local storage is unavailable. */ }
  let draft = null;
  const changes = new EventTarget();
  const publish = detail => changes.dispatchEvent(new CustomEvent("change", { detail }));
  // The keyboard switch belongs to the set, so the manager applies it itself.
  const router = createBindingRouter(
    (id, value) => (id === computerKeyboard ? setKeyboardPlays(Boolean(value)) : apply(id, value)),
    id => (id === computerKeyboard ? Number(keyboardPlays) : read(id)));
  const sourcePort = source => source.port ?? ((source.type === "Exquis button" || source.controller === "exquis") ? exquisPort : xlInputs[source.controller]?.id);
  // A source as routed: a controller role (XL3, Exquis) resolves to its port.
  const resolvedSourceId = source => sourceId({ ...source, port: sourcePort(source) });
  // One route per physical source and target: a learned binding that resolves to
  // the same port as a built-in one replaces it, so a press runs once. The
  // later binding wins.
  const indexBindings = () => {
    const routed = new Map();
    for (const binding of bindings) {
      const { source } = binding;
      const port = sourcePort(source);
      const resolved = port === source.port ? binding : { ...binding, source: { ...source, port } };
      const key = `${resolvedSourceId(source)}>${binding.target.id}`;
      routed.delete(key);
      routed.set(key, resolved);
    }
    router.index([...routed.values()]);
  };
  indexBindings();
  const store = (next, library, name, isBuiltin, fields, plays) => {
    const factory = isBuiltin && builtinKeybindings.find(record => record.name === name);
    const builtinEdited = !!factory && (fields.name !== name || fields.description !== factory.description || !plays ||
      (next !== factory.bindings && JSON.stringify(next) !== JSON.stringify(factory.bindings)));
    storage.setItem(storageKey, JSON.stringify({ bindings: next, presets: library, selected: name, builtin: isBuiltin, builtinEdited,
      metadata: fields, keyboardPlays: plays }));
  };
  // Changes only the working state; an open binding dialog stays open.
  function setKeyboardPlays(plays) {
    if (plays === keyboardPlays) return;
    // The switch works even when the browser cannot save it.
    try { store(bindings, presets, selected, builtin, metadata, plays); } catch { /* not saved */ }
    keyboardPlays = plays;
    publish("keyboard");
  }
  const commit = (next, library = presets, name = selected, isBuiltin = builtin, fields = metadata, reason, plays = keyboardPlays) => {
    store(next, library, name, isBuiltin, fields, plays);
    keyboardPlays = plays;
    metadata = fields;
    builtin = isBuiltin;
    presets = library;
    selected = name;
    if (bindings !== next) {
      bindings = next;
      indexBindings();
    }
    draft = null;
    publish(reason);
  };
  return {
    changes, sourcePort, get bindings() { return bindings; }, get draft() { return draft; },
    get presets() { return presets; }, get selected() { return selected; },
    get builtin() { return builtin; }, get metadata() { return metadata; },
    get keyboardPlays() { return keyboardPlays; }, setKeyboardPlays,
    // The parameter value a binding controls.
    targetValue: binding => read(binding.target.id),
    // The CC position (0-127) a knob bound to this linear or reverse binding
    // should show for a parameter value (by default the current one), or
    // null. The knob's current position is kept while it still maps to it.
    knobPosition(binding, current = null, value = read(binding.target.id)) {
      if (binding.source.type !== "CC" || !["linear", "reverse"].includes(binding.mode)) return null;
      return Number.isFinite(value) ? ccValueFor(binding, value, current) : null;
    },
    syncPosition(source, cc) { router.syncPosition({ ...source, port: sourcePort(source) }, cc / 127); },
    setXlPorts(inputs) {
      if (["xl3-midi", "xl3-daw"].every(id => inputs[id]?.id === xlInputs[id]?.id)) return;
      xlInputs = inputs;
      indexBindings();
      publish();
    },
    // A sustain pedal (CC64, or the Exquis sustain CC that stands for it)
    // bound to the SUSTAIN latch replaces the pedal: it toggles the latch.
    isSustainPedal(source) {
      if (source?.type !== "CC") return false;
      return source.number === 64 || (!!exquisPort && sourcePort(source) === exquisPort && source.number === exquisSustainCC);
    },
    overridesSustainPedal(target, source) {
      return target?.id === sustainLatchTarget && this.isSustainPedal(source);
    },
    // Whether this input's pedal is bound to the SUSTAIN latch, so its own
    // pedal action stops. number is the CC as sent, before any translation.
    latchTakesPedal(port, channel, number) {
      return bindings.some(({ target, source }) => target.id === sustainLatchTarget && source.type === "CC" &&
        source.number === number && source.channel === channel && sourcePort(source) === port);
    },
    setExquisSustainCC(number) { if (Number.isInteger(number)) exquisSustainCC = number; },
    setExquisPort(port) {
      if (port === exquisPort) return;
      exquisPort = port;
      indexBindings();
      publish();
    },
    editMetadata(update) { commit(bindings, presets, selected, builtin, { ...metadata, ...update }); },
    get dirty() {
      const saved = current();
      if (metadata.name !== selected || metadata.description !== (saved?.description ?? "")) return true;
      if (keyboardPlays !== (saved?.keyboardPlays !== false)) return true;
      return saved ? JSON.stringify(saved.bindings) !== JSON.stringify(bindings) : bindings.length > 0;
    },
    savePreset(name, copy = false) {
      name = name.trim();
      if (!name || (builtin && !copy)) return;
      if (copy) name = uniqueName(name, presets);
      // A built-in's name is saved with a number, as import does; a set that has one keeps it.
      else if (name !== selected && isReservedName(name, BINDINGS_LIBRARY.reserved)) name = uniqueName(name, presets.filter(p => p.name !== selected));
      else if (name !== selected && presets.some(p => p.name === name)) throw new Error("Name already in use. Choose another name or save as copy.");
      const record = { name, description: metadata.description, ...keyboardField(keyboardPlays), bindings };
      // Saving or renaming keeps the set's place in a custom order; a copy goes at the end.
      const library = copy || builtin ? [...presets, record] : replaceInLibrary(presets, selected, record);
      commit(bindings, library, name, false, { name, description: record.description });
      return record;
    },
    selectPreset(name, isBuiltin = false) {
      const saved = (isBuiltin ? builtinKeybindings : presets).find(p => p.name === name);
      if (saved || !name) commit(saved?.bindings ?? [], presets, name, isBuiltin, { name, description: saved?.description ?? "" }, "preset-selected",
        saved?.keyboardPlays !== false);
    },
    // Replaces the user library; import builds it with library-io's addToLibrary.
    setPresets(library) {
      commit(bindings, library);
    },
    deletePreset() {
      if (selected && !builtin) commit(bindings, presets.filter(p => p.name !== selected), "", false);
    },
    // Removes every user set. The working bindings stay, unsaved, as Delete leaves them.
    clearPresets() {
      commit(bindings, [], builtin ? selected : "", builtin);
    },
    setFine: router.setFine,
    // End held gestures: a disconnected port, keys lost to focus, or PANIC.
    releasePort: router.releasePort,
    releaseKeys: router.releaseKeys,
    releaseAll: router.releaseAll,
    open(target, phase = "menu", position, existing) {
      if (!supported(target.id)) return;
      draft = { ...(existing ?? { target, low: target.min, high: target.max, mode: "linear" }), position, phase, original: existing };
      publish();
    },
    edit(updates) { if (draft) { draft = { ...draft, ...updates }; publish(); } },
    cancel() { draft = null; publish(); },
    confirm() {
      if (!valid(draft)) return;
      const { target, source, low, high, mode, softPickup, curve } = draft;
      commit([...bindings.filter(b => b !== draft.original &&
        !(b.target.id === target.id && resolvedSourceId(b.source) === resolvedSourceId(source))), { target, source, low, high, mode, softPickup, ...(curve ? { curve } : {}) }]);
    },
    remove(binding) { commit(bindings.filter(b => b !== binding)); },
    input({ source, value }) {
      if (draft) {
        const released = isRelease(source, value);
        if (released) router.release(source);
        if (draft.phase !== "listen") return false;
        // Learn takes a new gesture, never the end of one already held: a
        // note-off, keyup or pedal release goes on to its owner.
        if (released && (source.type === "Note" || source.type === "Key" || this.isSustainPedal(source))) return false;
        draft = { ...draft, source, phase: "edit",
          mode: draft.target.id.startsWith("recall:") ? "recall" :
            isSwitchBinding(draft.target.id) ? "toggle" : draft.source?.type === source.type ? draft.mode : ["Key", "Program", "Exquis button"].includes(source.type) ? "toggle" : "linear" };
        publish();
        return true;
      }
      return router.input(source, value);
    },
  };
}
