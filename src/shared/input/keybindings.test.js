import { exquisButtonInput } from "./exquis-control-bindings.js";
import { describe, expect, it, vi } from "vitest";
import { BINDINGS_LIBRARY, builtinKeyConflict, builtinKeybindings, computerKeyboard, createKeybindings, isKeyboardSwitchKey, describeSource, midiBindingInput, normalizeBindingPreset, resetKeybindingSelection, shortDeviceName } from "./keybindings.js";
import { addToLibrary } from "../persistence/library-io.js";
import { launchControlPreset } from "../controllers/launch-control-xl.js";

const timbre = { id: "dsf_timbre", label: "DSF Timbre", min: 0, max: 1, step: 0.001 };
const cc = (value, port = "A", channel = 1) =>
  midiBindingInput({ id: port, name: "Knobs" }, [0xb0 + channel - 1, 74, value]);
const key = { source: { type: "Key", code: "KeyT" }, value: 1 };
function setup() {
  localStorage.clear();
  // Reads return what was last applied, as the live parameters do.
  const values = {};
  const apply = vi.fn((id, value) => { values[id] = value; });
  const make = () => createKeybindings(localStorage, apply, id => values[id] ?? 0.8);
  return { manager: make(), apply, make, values };
}

it("shortens MIDI port names to what tells devices apart", () => {
  expect(shortDeviceName("LCXL3 DAW Out")).toBe("XL3 DAW");
  expect(shortDeviceName("LCXL3 1 MIDI Out")).toBe("XL3 1 MIDI");
  expect(shortDeviceName("Novation Launch Control XL 3 MIDI")).toBe("XL3 MIDI");
  expect(shortDeviceName("IAC Driver Bus 1")).toBe("IAC Driver Bus 1");
  expect(shortDeviceName("Exquis")).toBe("Exquis");
  expect(shortDeviceName("Out")).toBe("Out");
});

it("uses compact XL3 labels for the DAW keybinding preset", () => {
  const preset = launchControlPreset(true);
  const button = preset.bindings.find(binding => binding.source.number === 107);
  const encoder = preset.bindings.find(binding => binding.source.number === 13);
  expect(describeSource(button.source)).toBe("XL3 · Ch 1 · CC 107");
  expect(describeSource(encoder.source)).toBe("XL3 · Ch 16 · CC 13");
  const standaloneFader = launchControlPreset(false).bindings.find(binding => binding.source.number === 5);
  expect(describeSource(standaloneFader.source)).toBe("XL3 MIDI · Ch 1 · CC 5");
});

it("learns without applying, maps only matching MIDI input, and restores edits on reopen", () => {
  const { manager, apply, make } = setup();
  manager.open(timbre, "listen");
  manager.input(cc(55));
  expect(manager.draft.phase).toBe("edit");
  expect(apply).not.toHaveBeenCalled();
  manager.edit({ low: 0.1, high: 0.8, mode: "reverse" });
  manager.confirm();
  const restored = make();
  expect(restored.input(cc(127, "B"))).toBe(false);
  expect(restored.input(cc(127, "A", 3))).toBe(false);
  restored.input(cc(127));
  expect(apply).toHaveBeenLastCalledWith("dsf_timbre", 0.1);
  restored.input(cc(0));
  expect(apply).toHaveBeenLastCalledWith("dsf_timbre", 0.8);
});

it("supports a second input, cancelled reassignment, replacing a device, and deletion", () => {
  const { manager, apply } = setup();
  for (const input of [cc(1), key]) {
    manager.open(timbre, "listen");
    manager.input(input);
    manager.confirm();
  }
  const original = manager.bindings[0];
  manager.open(timbre, "listen", undefined, original);
  manager.input(cc(30, "B"));
  manager.cancel();
  expect(manager.input(cc(30, "B"))).toBe(false);
  manager.open(timbre, "listen", undefined, original);
  manager.input(cc(30, "B"));
  manager.confirm();
  expect(manager.input(cc(1))).toBe(false);
  expect(manager.input(cc(1, "B"))).toBe(true);
  manager.input(key); // CC 1 set the minimum; the key toggles to the other endpoint
  expect(apply).toHaveBeenLastCalledWith("dsf_timbre", 1);
  manager.remove(manager.bindings.find(b => b.source.type === "Key"));
  expect(manager.input(key)).toBe(false);
});

it("recalls once per pedal press and ignores realtime MIDI and note releases during learn", () => {
  const { manager, apply } = setup();
  manager.open({ id: "recall:builtin:Hammond", label: "Recall Hammond", min: 0, max: 0 }, "listen");
  expect(midiBindingInput({}, [0xf8])).toBeUndefined();
  // A velocity-0 note-on is a note release: it reaches its owner and is not learned.
  expect(midiBindingInput({ id: "p" }, [0x90, 60, 0])).toMatchObject({ source: { type: "Note", number: 60 }, value: 0 });
  expect(manager.input(midiBindingInput({ id: "p" }, [0x90, 60, 0]))).toBe(false);
  expect(manager.input(midiBindingInput({ id: "p" }, [0x80, 60, 0]))).toBe(false);
  expect(manager.draft.phase).toBe("listen");
  manager.input(cc(127));
  manager.confirm();
  for (const value of [0, 70, 127, 0, 127]) manager.input(cc(value));
  expect(apply).toHaveBeenCalledTimes(2);
});

it.each([1, 100])("centers CC 64 and clamps both ends for a 0–%i target", max => {
  const { manager, apply } = setup();
  manager.open({ ...timbre, max, step: max / 100 }, "listen");
  manager.input(cc(64));
  manager.confirm();
  for (const [input, percent] of [[0, 0], [14, 0], [15, 1], [64, 50], [113, 99], [114, 100], [127, 100]]) {
    manager.input(cc(input));
    expect(apply.mock.lastCall[1]).toBeCloseTo(percent * max / 100, 10);
  }
});

it.each([undefined, false])("restores the fine-adjustment pickup preference %s", softPickup => {
  const { manager: editor, make, apply } = setup();
  editor.open(timbre, "listen");
  editor.input(cc(64));
  editor.edit({ softPickup });
  editor.confirm();
  const manager = make();
  manager.setFine(true);
  manager.input(cc(64));
  manager.input(cc(65));
  expect(apply.mock.lastCall[1]).toBeCloseTo(0.801);
  manager.setFine(false);
  manager.input(cc(80));
  expect(apply.mock.lastCall[1]).toBeCloseTo(softPickup === false ? 0.66 : 0.801);
  manager.input(cc(95));
  expect(apply.mock.lastCall[1]).toBeCloseTo(0.81);
});

it.each(["output_dsf", "output_sample", "output_fluidsynth", "output_osc"])("toggles %s once per CC press", id => {
  let enabled = 0;
  const apply = vi.fn((target, value) => { enabled = value; });
  localStorage.clear();
  const manager = createKeybindings(localStorage, apply, () => enabled);
  manager.open({ id, label: id, min: 0, max: 1, step: 1 }, "listen");
  manager.input(cc(100));
  manager.confirm();
  for (const value of [0, 100, 127, 0, 100]) manager.input(cc(value));
  expect(apply.mock.calls).toEqual([[id, 1], [id, 0]]);
});

it("preserves existing bindings and recalls named sets independently of working edits", () => {
  const { manager, make } = setup();
  manager.open(timbre, "listen");
  manager.input(key);
  manager.confirm();
  const legacy = manager.bindings;
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify(legacy));
  const migrated = make();
  migrated.savePreset("Keys");
  migrated.remove(migrated.bindings[0]);
  migrated.savePreset("Silent", true);
  migrated.selectPreset("Keys");
  expect(migrated.bindings).toEqual(legacy);
  migrated.remove(migrated.bindings[0]);
  const restored = make();
  expect(restored.selected).toBe("Keys");
  expect(restored.dirty).toBe(true);
  restored.selectPreset("Keys");
  expect(restored.bindings).toEqual(legacy);
  expect(restored.dirty).toBe(false);
  restored.deletePreset();
  expect(restored.presets.map(p => p.name)).toEqual(["Silent"]);
  expect(restored.bindings).toEqual(legacy);
});

it("clears every user set and keeps the working bindings, unsaved", () => {
  const { manager, make } = setup();
  manager.open(timbre, "listen");
  manager.input(key);
  manager.confirm();
  manager.savePreset("One");
  manager.savePreset("Two", true);
  const working = manager.bindings;
  manager.clearPresets();
  expect(manager.presets).toEqual([]);
  expect(manager.selected).toBe("");
  expect(manager.bindings).toEqual(working);
  expect(make().presets).toEqual([]);
});

it("numbers a built-in's name when a user set is saved under it, and keeps one a set already has", () => {
  const { manager } = setup();
  manager.savePreset("Mine", true);
  manager.savePreset("Engine Switches");
  expect(manager.presets.map(p => p.name)).toEqual(["Engine Switches 2"]);
  expect(manager.selected).toBe("Engine Switches 2");
  manager.setPresets([{ name: "Exquis", description: "", bindings: [] }]);
  manager.selectPreset("Exquis");
  manager.savePreset("Exquis");
  expect(manager.presets.map(p => p.name)).toEqual(["Exquis"]);
});

it("can copy a built-in, import an exported setup, and restore working metadata", () => {
  const { manager, make } = setup();
  manager.selectPreset("Engine Switches", true);
  expect(manager.bindings).toHaveLength(4);
  manager.editMetadata({ description: "My switches" });
  manager.savePreset("Live", true);
  expect(manager.builtin).toBe(false);
  expect(manager.metadata.description).toBe("My switches");
  const imported = JSON.parse(JSON.stringify(manager.presets)).map(normalizeBindingPreset);
  manager.setPresets(addToLibrary(manager.presets, imported, BINDINGS_LIBRARY).library);
  manager.selectPreset("Live 2");
  manager.editMetadata({ name: "Concert" });
  expect(make().metadata).toEqual({ name: "Concert", description: "My switches" });
  expect(normalizeBindingPreset({ name: "Invalid" })).toBeNull();
  expect(() => normalizeBindingPreset({ name: "Bad", bindings: [{ target: { id: "nope" } }] }))
    .toThrow("binding 1 is not valid");
});

it("keeps a set's place when it is saved or renamed", () => {
  const { manager } = setup();
  for (const name of ["One", "Two", "Three"]) {
    manager.selectPreset("Engine Switches", true);
    manager.savePreset(name, true);
  }
  manager.selectPreset("Two");
  manager.editMetadata({ name: "Second" });
  manager.savePreset("Second");
  expect(manager.presets.map(p => p.name)).toEqual(["One", "Second", "Three"]);
});

it("names copies with the shared rule and keeps built-in names free", () => {
  const { manager } = setup();
  manager.selectPreset("Engine Switches", true);
  manager.savePreset("Engine Switches", true);
  expect(manager.selected).toBe("Engine Switches 2");
  manager.savePreset("Engine Switches 2", true);
  expect(manager.selected).toBe("Engine Switches 3");
});

it("keeps a held CC toggle latched when another binding is added", () => {
  const { manager, apply } = setup();
  manager.open({ id: "output_dsf", label: "DSF", min: 0, max: 1, step: 1 }, "listen");
  manager.input(cc(0));
  manager.confirm();
  manager.input(cc(110));
  manager.open(timbre, "listen");
  manager.input(key);
  manager.confirm();
  manager.input(cc(112));
  expect(apply).toHaveBeenCalledTimes(1);
});

it.each([5, 8, 9])("restores an Exquis button binding for its own port (%i)", number => {
  const { manager, make, apply } = setup();
  const input = exquisButtonInput({ id: "ex", name: "Exquis" }, number);
  manager.open(timbre, "listen");
  manager.input(input);
  expect(manager.draft.mode).toBe("toggle");
  manager.confirm();
  const restored = make();
  expect(restored.input(exquisButtonInput({ id: "other" }, number))).toBe(false);
  expect(restored.input(input)).toBe(true);
  expect(apply).toHaveBeenCalledTimes(1);
});

it("keeps Built-in Commands on Exquis connection and preserves an explicitly selected setup", () => {
  const { manager, make, apply } = setup();
  expect(manager.selected).toBe("Built-in Commands");
  expect(manager.dirty).toBe(false);
  manager.setExquisPort("first");
  expect(manager.selected).toBe("Built-in Commands");
  manager.selectPreset("Exquis", true);
  expect(manager.selected).toBe("Exquis");
  expect(manager.dirty).toBe(false);
  for (const number of [5, 8, 9]) manager.input(exquisButtonInput({ id: "first" }, number));
  expect(apply.mock.calls.map(([id]) => id)).toEqual([
    "recall:transport:timed-play", "recall:transport:marker-back", "recall:transport:marker-forward",
  ]);
  const brightness = (port, status) => midiBindingInput({ id: port }, [status, 44, 64]);
  expect(manager.input(brightness("first", 0xb0))).toBe(true);
  expect(apply).toHaveBeenLastCalledWith("osc_brightness", 0.5);
  expect(manager.input(brightness("other", 0xb0))).toBe(false);
  expect(manager.input(brightness("first", 0xb1))).toBe(false);
  manager.remove(manager.bindings[0]);
  const restored = make();
  restored.setExquisPort("second");
  expect(restored.input(brightness("second", 0xb0))).toBe(true);
  expect(restored.dirty).toBe(true);
  expect(restored.input(exquisButtonInput({ id: "second" }, 5))).toBe(false);
  expect(restored.input(exquisButtonInput({ id: "second" }, 8))).toBe(true);
  expect(restored.input(exquisButtonInput({ id: "first" }, 8))).toBe(false);
  restored.selectPreset("Built-in Commands", true);
  const empty = make();
  empty.setExquisPort("first");
  expect(empty.selected).toBe("Built-in Commands");
  expect(empty.bindings).toHaveLength(0);
});

it("maps Exquis CC41 to master volume and toggles mute once per CC21 press", () => {
  localStorage.clear();
  const values = new Map();
  const apply = vi.fn((id, value) => values.set(id, value));
  const manager = createKeybindings(localStorage, apply, id => values.get(id) ?? 0);
  manager.setExquisPort("ex");
  manager.selectPreset("Exquis", true);
  const send = (cc, value) => manager.input(midiBindingInput({ id: "ex" }, [0xb0, cc, value]));
  send(41, 0);
  expect(apply).toHaveBeenLastCalledWith("master:volume", -48.1);
  for (let cc = 1; cc < 127; cc++) {
    send(41, cc);
    expect(Number.isInteger(values.get("master:volume"))).toBe(true);
  }
  send(41, 127);
  expect(apply).toHaveBeenLastCalledWith("master:volume", 12);
  manager.setFine(true);
  send(41, 126);
  expect(apply).toHaveBeenLastCalledWith("master:volume", 11.9);
  apply.mockClear();
  for (const value of [127, 127, 0, 127, 0]) send(21, value);
  expect(apply.mock.calls).toEqual([["master:mute", 1], ["master:mute", 0]]);
});

it("keeps the built-in default over an empty workspace but retains a chosen user setup", () => {
  const { make } = setup();
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify({ bindings: [], presets: [] }));
  const manager = make();
  manager.setExquisPort("connected");
  expect(manager.selected).toBe("Built-in Commands");
  manager.selectPreset("Exquis", true);
  manager.savePreset("My keys", true);
  manager.remove(manager.bindings[0]);
  const restored = make();
  restored.setExquisPort("reconnected");
  expect(restored.selected).toBe("My keys");
  expect(restored.dirty).toBe(true);
});

it("routes F1 through F4 to the four engine switches in the Exquis setup", () => {
  const { manager, apply } = setup();
  manager.setExquisPort("ex");
  manager.selectPreset("Exquis", true);
  for (const code of ["F1", "F2", "F3", "F4"])
    manager.input({ source: { type: "Key", code }, value: 1 });
  expect(apply.mock.calls.map(([id]) => id)).toEqual(["output_dsf", "output_sample", "output_fluidsynth", "output_osc"]);
});

it.each(["Built-in only", "No bindings"])("restores %s as Built-in Commands", selected => {
  localStorage.clear();
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify({ builtin: true, selected,
    bindings: [], metadata: { name: selected }, builtinEdited: false }));
  const manager = createKeybindings(localStorage, vi.fn(), () => 0);
  expect(manager.selected).toBe("Built-in Commands");
  expect(manager.dirty).toBe(false);
});

it("starts from the built-in commands when keybindings are not restored, keeping saved presets", () => {
  const { manager, make } = setup();
  manager.savePreset("Mine", true);
  expect(manager.presets.map(preset => preset.name)).toEqual(["Mine"]);
  resetKeybindingSelection(localStorage);
  const next = make();
  expect(next.selected).toBe("Built-in Commands");
  expect(next.builtin).toBe(true);
  expect(next.bindings).toEqual(builtinKeybindings[0].bindings);
  expect(next.presets.map(preset => preset.name)).toEqual(["Mine"]);
});

describe("computer keyboard switch", () => {
  it("is on by default and survives a reload when switched off", () => {
    const { manager, make } = setup();
    expect(manager.keyboardPlays).toBe(true);
    manager.setKeyboardPlays(false);
    expect(manager.keyboardPlays).toBe(false);
    expect(manager.dirty).toBe(true);
    expect(make().keyboardPlays).toBe(false);
  });

  it("is stored with a saved set and applied when a set is selected", () => {
    const { manager, make } = setup();
    manager.setKeyboardPlays(false);
    manager.savePreset("Letters", true);
    expect(manager.presets[0]).toMatchObject({ name: "Letters", keyboardPlays: false });
    expect(manager.dirty).toBe(false);
    manager.selectPreset("Built-in Commands", true);
    expect(manager.keyboardPlays).toBe(true);
    manager.selectPreset("Letters");
    expect(manager.keyboardPlays).toBe(false);
    expect(make().presets[0].keyboardPlays).toBe(false);
  });

  it("keeps an open binding dialog open", () => {
    const { manager } = setup();
    manager.open(timbre, "listen");
    manager.setKeyboardPlays(false);
    expect(manager.draft?.phase).toBe("listen");
  });

  it("starts on after Restore on Reload clears the selection", () => {
    const { manager, make } = setup();
    manager.setKeyboardPlays(false);
    resetKeybindingSelection(localStorage);
    expect(make().keyboardPlays).toBe(true);
  });

  it("writes the field to files only when the set is off, and reads it back", () => {
    const on = BINDINGS_LIBRARY.toFile({ name: "On", description: "", bindings: [] });
    const off = BINDINGS_LIBRARY.toFile({ name: "Off", description: "", keyboardPlays: false, bindings: [] });
    expect(on).not.toHaveProperty("keyboardPlays");
    expect(off.keyboardPlays).toBe(false);
    expect(normalizeBindingPreset(on)).not.toHaveProperty("keyboardPlays");
    expect(normalizeBindingPreset(off).keyboardPlays).toBe(false);
  });

  it("is switched by F8, with or without Shift, but not with Cmd, Ctrl or Alt", () => {
    expect(isKeyboardSwitchKey({ code: "F8" })).toBe(true);
    expect(isKeyboardSwitchKey({ code: "F8", shiftKey: true })).toBe(true);
    for (const modifier of ["metaKey", "ctrlKey", "altKey"])
      expect(isKeyboardSwitchKey({ code: "F8", [modifier]: true })).toBe(false);
    expect(isKeyboardSwitchKey({ code: "F9" })).toBe(false);
  });

  it("can be bound, and a bound key switches it both ways", () => {
    const { manager, apply } = setup();
    manager.open({ id: computerKeyboard, label: "Computer Keyboard Plays Canvas", min: 0, max: 1, step: 1 }, "listen");
    manager.input({ source: { type: "Key", code: "F9" }, value: 1 });
    expect(manager.draft.mode).toBe("toggle");
    manager.confirm();
    const tap = () => {
      manager.input({ source: { type: "Key", code: "F9" }, value: 1 });
      manager.input({ source: { type: "Key", code: "F9" }, value: 0 });
    };
    tap();
    expect(manager.keyboardPlays).toBe(false);
    tap();
    expect(manager.keyboardPlays).toBe(true);
    expect(apply).not.toHaveBeenCalled();
  });
});

it("switches the keyboard even when the browser cannot save", () => {
  const storage = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
  const manager = createKeybindings(storage, vi.fn(), () => 0);
  manager.setKeyboardPlays(false);
  expect(manager.keyboardPlays).toBe(false);
});

it("takes a controller release while the binding editor is open, so the next press acts", () => {
  localStorage.clear();
  const apply = vi.fn();
  const manager = createKeybindings(localStorage, apply, () => 0);
  const source = { type: "CC", port: "pads", channel: 1, number: 20 };
  manager.open({ id: "recall:canvas:sustain", label: "SUSTAIN", min: 0, max: 1, step: 1 }, "listen");
  manager.input({ source, value: 1 });
  manager.confirm();
  manager.input({ source, value: 1 });
  expect(apply).toHaveBeenCalledTimes(1);
  manager.open({ id: "master_mute", label: "Mute", min: 0, max: 1, step: 1 }, "menu");
  manager.input({ source, value: 0 });
  manager.cancel();
  manager.input({ source, value: 1 });
  expect(apply).toHaveBeenCalledTimes(2);
  localStorage.clear();
});

it("recognises a sustain pedal bound to the SUSTAIN latch, including the Exquis sustain CC", () => {
  localStorage.clear();
  const sustain = { id: "recall:canvas:sustain", label: "Toggle Sustain", min: 0, max: 1, step: 1 };
  const pedal = { type: "CC", port: "keys", channel: 1, number: 64 };
  const manager = createKeybindings(localStorage, vi.fn(), () => 0);
  manager.setExquisPort("ex");
  manager.setExquisSustainCC(22);
  expect(manager.overridesSustainPedal(sustain, pedal)).toBe(true);
  expect(manager.overridesSustainPedal(sustain, { ...pedal, port: "ex", number: 22 })).toBe(true);
  expect(manager.overridesSustainPedal(sustain, { ...pedal, number: 22 })).toBe(false);
  expect(manager.overridesSustainPedal(sustain, { ...pedal, number: 65 })).toBe(false);
  expect(manager.overridesSustainPedal({ ...sustain, id: "master_mute" }, pedal)).toBe(false);

  manager.open(sustain, "listen");
  manager.input({ source: pedal, value: 1 });
  manager.confirm();
  expect(manager.bindings).toHaveLength(1);
  expect(manager.latchTakesPedal("keys", 1, 64)).toBe(true);
  expect(manager.latchTakesPedal("keys", 2, 64)).toBe(false);
  expect(manager.latchTakesPedal("other", 1, 64)).toBe(false);
  expect(createKeybindings(localStorage, vi.fn(), () => 0).bindings).toHaveLength(1);
  localStorage.clear();
});

describe("built-in key conflicts", () => {
  const key = code => ({ type: "Key", code });
  it("names the built-in command or note a binding overrides", () => {
    expect(builtinKeyConflict(key("Enter"))).toBe("This key plays Snapshot while Computer Keyboard Plays Canvas is on. Your binding will override it.");
    expect(builtinKeyConflict(key("KeyH"))).toContain("a note on the canvas");
    expect(builtinKeyConflict(key("Delete"))).toBe("This key plays PANIC. Your binding will override it; Shift+Backspace stays PANIC.");
    expect(builtinKeyConflict(key("Delete"), false)).toBe("This key plays PANIC. Your binding will override it; Shift+Backspace stays PANIC.");
    expect(builtinKeyConflict(key("Enter"), false)).toMatch(/^While Computer Keyboard Plays Canvas is on/);
    expect(builtinKeyConflict(key("Backspace"))).toBe("This key plays PANIC. Your binding will override it; Shift+Backspace stays PANIC.");
    expect(builtinKeyConflict(key("Backspace"), false))
      .toBe("This key plays PANIC while Computer Keyboard Plays Canvas is on. Your binding will override it; Shift+Backspace stays PANIC.");
  });
  it("says nothing for free keys and MIDI", () => {
    expect(builtinKeyConflict(key("F9"))).toBe("");
    expect(builtinKeyConflict({ type: "CC", number: 1 })).toBe("");
  });
});

describe("held gestures and routing ownership", () => {
  const ccOn = (port, number, value, channel = 1) =>
    midiBindingInput({ id: port, name: "Port " + port }, [0xb0 + channel - 1, number, value]);
  const noteOn = (port, number) => midiBindingInput({ id: port, name: "Port " + port }, [0x90, number, 100]);
  const noteOff = (port, number) => midiBindingInput({ id: port, name: "Port " + port }, [0x80, number, 0]);
  const snapshot = { id: "recall:transport:play-snapshot", label: "Play Current Snapshot", min: 0, max: 1, step: 1 };
  function snapshotSetup() {
    localStorage.clear();
    const release = vi.fn();
    const apply = vi.fn(id => (id === snapshot.id ? release : undefined));
    const manager = createKeybindings(localStorage, apply, () => 0);
    return { manager, apply, release };
  }
  function learn(manager, target, input) {
    manager.open(target, "listen");
    manager.input(input);
    manager.confirm();
  }

  it("lets a pedal release reach the MIDI input while BIND listens, without learning it", () => {
    const { manager } = setup();
    manager.open(timbre, "listen");
    expect(manager.input(ccOn("A", 64, 0))).toBe(false);
    expect(manager.draft.phase).toBe("listen");
    expect(manager.input(ccOn("A", 64, 127))).toBe(true);
    expect(manager.draft.source).toMatchObject({ type: "CC", number: 64 });
  });

  it("runs a command once when a learned source and a built-in role resolve to the same port", () => {
    localStorage.clear();
    const apply = vi.fn();
    const manager = createKeybindings(localStorage, apply, () => 0);
    const daw = launchControlPreset(true);
    const octaveDown = daw.bindings.find(b => b.target.id === "recall:canvas:octave-down");
    manager.setPresets([{ ...daw, name: "XL3" }]);
    manager.selectPreset("XL3");
    manager.setXlPorts({ "xl3-daw": { id: "D" } });
    const press = () => {
      manager.input(ccOn("D", octaveDown.source.number, 127, octaveDown.source.channel));
      manager.input(ccOn("D", octaveDown.source.number, 0, octaveDown.source.channel));
    };
    learn(manager, octaveDown.target, ccOn("D", octaveDown.source.number, 127, octaveDown.source.channel));
    apply.mockClear();
    press();
    expect(apply.mock.calls.filter(([id]) => id === "recall:canvas:octave-down")).toHaveLength(1);
    expect(manager.bindings.filter(b => b.target.id === "recall:canvas:octave-down")).toHaveLength(1);
  });

  it("routes a learned duplicate once even when its port is resolved later", () => {
    localStorage.clear();
    const apply = vi.fn();
    const manager = createKeybindings(localStorage, apply, () => 0);
    const daw = launchControlPreset(true);
    const octaveDown = daw.bindings.find(b => b.target.id === "recall:canvas:octave-down");
    manager.setPresets([{ ...daw, name: "XL3" }]);
    manager.selectPreset("XL3");
    learn(manager, octaveDown.target, ccOn("D", octaveDown.source.number, 127, octaveDown.source.channel));
    manager.setXlPorts({ "xl3-daw": { id: "D" } });
    apply.mockClear();
    manager.input(ccOn("D", octaveDown.source.number, 127, octaveDown.source.channel));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("runs a note command at every nonzero velocity, once per press", () => {
    localStorage.clear();
    const apply = vi.fn();
    const manager = createKeybindings(localStorage, apply, () => 0);
    const octaveDown = { id: "recall:canvas:octave-down", label: "Octave Down", min: 0, max: 1, step: 1 };
    const softNote = (velocity) => midiBindingInput({ id: "A", name: "Port A" }, [0x90, 40, velocity]);
    learn(manager, octaveDown, softNote(1));
    expect(manager.bindings).toHaveLength(1);
    for (const velocity of [1, 63, 64, 127]) {
      apply.mockClear();
      expect(manager.input(softNote(velocity))).toBe(true);
      expect(manager.input(softNote(velocity))).toBe(true);
      expect(apply.mock.calls.filter(([id]) => id === octaveDown.id)).toHaveLength(1);
      manager.input(noteOff("A", 40));
    }
  });

  it("holds Play Current Snapshot for a soft MIDI note until its note-off", () => {
    const { manager, apply, release } = snapshotSetup();
    learn(manager, snapshot, noteOn("A", 36));
    const soft = midiBindingInput({ id: "A", name: "Port A" }, [0x90, 36, 10]);
    expect(manager.input(soft)).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    manager.input(noteOff("A", 36));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps the midpoint switch rule for continuous controls", () => {
    const { manager } = setup();
    manager.open(timbre, "listen");
    expect(manager.input(ccOn("A", 64, 40))).toBe(false);
    expect(manager.draft.phase).toBe("listen");
  });

  it("holds Play Current Snapshot for a MIDI note until its note-off", () => {
    const { manager, apply, release } = snapshotSetup();
    learn(manager, snapshot, noteOn("A", 36));
    expect(manager.input(noteOn("A", 36))).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(manager.input(noteOff("A", 36))).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("holds Play Current Snapshot for a key until keyup", () => {
    const { manager, release } = snapshotSetup();
    learn(manager, snapshot, { source: { type: "Key", code: "KeyP" }, value: 1 });
    manager.input({ source: { type: "Key", code: "KeyP" }, value: 1 });
    expect(release).not.toHaveBeenCalled();
    manager.input({ source: { type: "Key", code: "KeyP" }, value: 0 });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("ends a disconnected port's held gestures, so its first press after reconnecting works", () => {
    const { manager, apply, release } = snapshotSetup();
    learn(manager, snapshot, ccOn("A", 20, 127));
    manager.input(ccOn("A", 20, 127));
    expect(apply).toHaveBeenCalledTimes(1);
    manager.releasePort("A"); // unplugged while held
    expect(release).toHaveBeenCalledTimes(1);
    manager.input(ccOn("A", 20, 127));
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("PANIC ends held binding gestures, and keys lost to focus are released", () => {
    const { manager, release } = snapshotSetup();
    learn(manager, snapshot, { source: { type: "Key", code: "KeyP" }, value: 1 });
    manager.input({ source: { type: "Key", code: "KeyP" }, value: 1 });
    manager.releaseKeys();
    expect(release).toHaveBeenCalledTimes(1);
    manager.input({ source: { type: "Key", code: "KeyP" }, value: 1 });
    manager.releaseAll();
    expect(release).toHaveBeenCalledTimes(2);
  });
});

it("continues a fine adjustment from the current value after something else changed it", () => {
  const { manager, apply, values } = setup();
  manager.open(timbre, "listen");
  manager.input(cc(64));
  manager.confirm();
  manager.setFine(true);
  manager.input(cc(64));
  manager.input(cc(74)); // fine: a tenth of the move
  const fineValue = apply.mock.lastCall[1];
  expect(fineValue).toBeGreaterThan(0.8);
  expect(fineValue).toBeLessThan(0.82);

  values.dsf_timbre = 0.3; // the mouse, another control or a preset moves it
  manager.input(cc(75));
  expect(apply.mock.lastCall[1]).toBeCloseTo(0.3 + 0.1 / 127, 3);
});

it("drops soft pickup toward a fine value that something else has replaced", () => {
  const { manager, apply, values } = setup();
  manager.open(timbre, "listen");
  manager.input(cc(64));
  manager.confirm();
  manager.setFine(true);
  manager.input(cc(64));
  manager.input(cc(65));
  manager.setFine(false);
  values.dsf_timbre = 0.2; // changed elsewhere after the fine adjustment
  manager.input(cc(80));
  // No pickup wait for the stale 0.801: the control follows its position.
  expect(apply.mock.lastCall[1]).toBeCloseTo(0.66, 2);
});
