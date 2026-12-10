import { createLayerSwitches } from "../audio/layer-switches.js";
import { expect, it, vi } from "vitest";
import { openXlDaw, xlPorts } from "./launch-control-xl.js";
import { createKeybindings, midiBindingInput } from "../input/keybindings.js";

const port = (id, name) => Object.assign(new EventTarget(), { id, name, send: vi.fn() });
it.each([false, true])("routes all eight faders and transport buttons only on the chosen interface (DAW=%s)", daw => {
  localStorage.clear();
  const apply = vi.fn();
  const manager = createKeybindings(localStorage, apply, () => 0);
  const main = port("a", "LCXL3 MIDI Out"), remote = port("b", "Launch Control XL 3 DAW Out");
  const input = daw ? remote : main;
  manager.selectPreset(daw ? "HEXATONE_DAW" : "HEXATONE", true);
  manager.setXlPorts(xlPorts([main, remote]));
  const status = daw ? 0xbf : 0xb0;
  expect(manager.input(midiBindingInput(daw ? main : remote, [status, 5, 127]))).toBe(false);
  for (let cc = 5; cc <= 12; cc++) manager.input(midiBindingInput(input, [status, cc, 127]));
  for (const cc of daw ? [45, 46, 47, 48, 49, 50, 51, 52, 106, 107, 103, 102, 118, 116] : [45, 46, 47, 48, 49, 50, 51, 52])
    for (const value of [127, 0]) manager.input(midiBindingInput(input, [0xb0, cc, value]));
  expect(apply.mock.calls).toEqual([
    ["dsf_volume", 1], ["synth_volume", 1], ["fluidsynth_internal_volume", 127],
    ...["pluck", "buzz", "formant", "saw"].map(name => ["osc_volume_" + name, 1]), ["master:volume", 12],
    ...["step-back", "step-forward", "marker-back", "marker-forward"].map(name => ["recall:transport:" + name, 1]),
    ...["timed-start", "stop-playback", "timed-play", "timed-end"].map(id => ["recall:transport:" + id, 1]),
    ...(daw ? ["recall:canvas:octave-up", "recall:canvas:octave-down", "recall:transport:snap-off", "recall:transport:snap-on",
      "recall:canvas:snapshot", "recall:transport:play-snapshot"].map(id => [id, 1]) : []),
  ]);
});
it("enters DAW Control, follows playback state and releases the DAW port", () => {
  const input = port("in", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false);
  expect(output.send.mock.calls.slice(0, 2)).toEqual([[[0x9f, 12, 127]], [[0xb6, 30, 2]]]);
  driver.setPlaying(true);
  expect(output.send).toHaveBeenLastCalledWith([0xb0, 51, 21]);
  driver.setPlaying(false);
  expect(output.send).toHaveBeenLastCalledWith([0xb0, 51, 27]);
  for (const [value, colour] of [[127, 5], [0, 6]]) {
    input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xb0, 50, value] }));
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, colour]);
  }
  for (let i = 0; i < 8; i++) {
    driver.setSwitchMask(1 << i);
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 37 + i, i === 7 ? 0 : 22]);
    driver.setSwitchMask(0);
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 37 + i, i === 7 ? 22 : 0]);
  }
  for (const [value, colour] of [[127, 45], [0, 47]]) {
    input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xb0, 45, value] }));
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 45, colour]);
  }
  driver.close();
  expect(output.send).toHaveBeenLastCalledWith([0x9f, 12, 0]);
});

it("toggles standalone buttons 1–8 once per press, independently of fader levels", () => {
  localStorage.clear();
  const values = new Map(), apply = vi.fn((id, value) => values.set(id, value));
  const manager = createKeybindings(localStorage, apply, id => values.get(id) ?? 0);
  const input = port("main", "LCXL3 MIDI");
  manager.setXlPorts(xlPorts([input]));
  manager.selectPreset("HEXATONE", true);
  const targets = ["output_dsf", "output_sample", "output_fluidsynth",
    "osc_enabled_pluck", "osc_enabled_buzz", "osc_enabled_formant", "osc_enabled_saw", "master:mute"];
  targets.forEach((id, i) => {
    for (const value of [127, 127, 0, 127, 0]) manager.input(midiBindingInput(input, [0xb0, 37 + i, value]));
    expect(apply.mock.calls.slice(-2)).toEqual([[id, 1], [id, 0]]);
  });
  const gates = createLayerSwitches();
  expect(gates.read(1)).toBe(true);
  gates.set(1, false);
  expect([0.1, 0.6, 0.2, 0.3].map(gates.volume)).toEqual([0.1, 0, 0.2, 0.3]);
  expect(gates.volume(0.9, 1)).toBe(0);
  gates.set(1, true);
  expect(gates.volume(0.9, 1)).toBe(0.9);
});

it("maps standalone encoder rows, reserves Width and adjusts one partial per fine step", () => {
  localStorage.clear();
  let current = 1;
  const apply = vi.fn((_id, value) => { current = value; });
  const manager = createKeybindings(localStorage, apply, () => current);
  manager.selectPreset("HEXATONE", true);
  const input = port("main", "LCXL3 MIDI");
  manager.setXlPorts(xlPorts([input]));
  const send = (cc, value) => manager.input(midiBindingInput(input, [0xb0, cc, value]));
  for (let tick = 0; tick < 32; tick++) {
    send(13, tick);
    expect(current).toBe(tick + 1);
  }
  send(13, 127);
  expect(current).toBe(1024);
  manager.setFine(true);
  send(13, 126);
  expect(current).toBe(1023);
  manager.setFine(false);
  send(13, 125);
  expect(current).toBe(Math.round(32 * 2 ** (5 * (125 - 31) / 96)));
  send(21, 64);
  manager.setFine(true);
  send(21, 74);
  const fineTimbre = current;
  manager.setFine(false);
  send(21, 73);
  expect(current).toBe(fineTimbre);
  send(21, 64);
  expect(current).toBe(0.5);
  for (const [cc, id] of [[21, "dsf_timbre"], [14, "select:instrument"], [15, "select:fluid-program"],
    [23, "fluidsynth_internal_reverb"], [24, "osc_brightness"], [17, "osc_releaseEnvelope"], [25, "osc_releaseTime"], [20, "transport:speed"], [28, "transport:pitch"]]) {
    if (id.startsWith("transport:")) {
      current = 0;
      send(cc, 64);
    }
    expect(send(cc, 127)).toBe(true);
    expect(apply.mock.lastCall[0]).toBe(id);
  }
  for (const [cc, maximum] of [[20, 1], [28, 1200]]) {
    current = maximum;
    for (const [tick, expected] of [[0, -maximum], [64, 0], [127, maximum]]) {
      send(cc, tick);
      expect(current).toBe(expected);
    }
  }
  for (let cc = 29; cc <= 36; cc++) expect(send(cc, 64)).toBe(false);
});

it("drives the speed encoder from dim violet to full intensity on the DAW port", () => {
  const input = port("in", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  for (const [value, rgb] of [[0, [2, 0, 4]], [64, [26, 0, 66]], [127, [50, 0, 127]]]) {
    input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xbf, 20, value] }));
    expect(output.send).toHaveBeenLastCalledWith([240, 0, 32, 41, 2, 21, 1, 83, 20, ...rgb, 247]);
  }
  driver.close();
});

it("releases the side Play snapshot once on lift and flashes bright yellow with SNAP", () => {
  localStorage.clear();
  const release = vi.fn();
  const apply = vi.fn(() => release);
  const input = port("remote", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const manager = createKeybindings(localStorage, apply, () => 0);
  manager.setXlPorts(xlPorts([input]));
  manager.selectPreset("HEXATONE_DAW", true);
  const driver = openXlDaw(input, output, false, true);
  driver.setPlaying(true);
  driver.setPlaying(false);
  expect(output.send).toHaveBeenLastCalledWith([240, 0, 32, 41, 2, 21, 1, 83, 51, 4, 18, 5, 247]);
  driver.setSnap(true);
  expect(output.send).toHaveBeenCalledWith([240, 0, 32, 41, 2, 21, 1, 83, 51, 33, 41, 0, 247]);
  driver.setPlaying(true);
  expect(output.send).toHaveBeenLastCalledWith([240, 0, 32, 41, 2, 21, 1, 83, 51, 103, 127, 0, 247]);
  for (const value of [127, 127, 0, 0]) {
    const data = [0xb0, 116, value];
    manager.input(midiBindingInput(input, data));
    input.dispatchEvent(Object.assign(new Event("midimessage"), { data }));
    expect(output.send).toHaveBeenLastCalledWith([240, 0, 32, 41, 2, 21, 1, 83, 116, ...(value ? [103, 127, 0] : [33, 41, 0]), 247]);
  }
  expect(apply).toHaveBeenCalledExactlyOnceWith("recall:transport:play-snapshot", 1);
  expect(release).toHaveBeenCalledOnce();
  driver.setSnap(false);
  expect(output.send).toHaveBeenLastCalledWith([240, 0, 32, 41, 2, 21, 1, 83, 116, 4, 18, 5, 247]);
  driver.close();
});

it("updates DAW OLED parameter names on assignment, reassignment and removal", () => {
  const input = port("in", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  const binding = { source: { port: input.id, channel: 16, number: 12, type: "CC" },
    target: { label: "Master Volume" } };
  const expected = name => [240, 0, 32, 41, 2, 21, 6, 12, 0,
    ...Array.from(name, char => char.charCodeAt(0)), 247];
  driver.setBindings([binding]);
  expect(output.send).toHaveBeenCalledWith([240, 0, 32, 41, 2, 21, 4, 12, 100, 247]);
  expect(output.send).toHaveBeenCalledWith(expected("Master Volume"));
  output.send.mockClear();
  driver.setBindings([binding]);
  expect(output.send).not.toHaveBeenCalled();
  driver.setBindings([{ ...binding, target: { label: "Pitch" } }]);
  expect(output.send).toHaveBeenLastCalledWith(expected("Seq Pitch"));
  driver.setBindings([{ ...binding, target: { label: "Internal Sounds Volume" } }]);
  expect(output.send).toHaveBeenLastCalledWith(expected("Int Samples Vol"));
  driver.setBindings([{ ...binding, target: { label: "Internal Sound" } }]);
  expect(output.send).toHaveBeenLastCalledWith(expected("Choose Instrument"));
  driver.setBindings([{ ...binding, target: { label: "Release Envelope" } }]);
  expect(output.send).toHaveBeenLastCalledWith(expected("Release Env Mix"));
  driver.setBindings([{ ...binding, target: { label: "Release Time" } }]);
  expect(output.send).toHaveBeenLastCalledWith(expected("Release Env Time"));
  driver.setBindings([]);
  expect(output.send).toHaveBeenLastCalledWith(expected("Unassigned"));
  driver.close();
});

it("shows the button assignment and restores the latest octave and track lights after a tap", () => {
  vi.useFakeTimers();
  const input = port("xl", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  const event = (cc, value) => input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, cc, value] }));
  try {
    driver.setBindings([{ source: { port: input.id, channel: 1, type: "CC", number: 106 }, target: { label: "Oct Up" } }]);
    event(106, 127);
    event(106, 0);
    expect(output.send).toHaveBeenCalledWith([240, 0, 32, 41, 2, 21, 6, 54, 0, 79, 99, 116, 32, 85, 112, 247]);
    driver.setOctave(3);
    event(103, 127);
    event(103, 0);
    expect(output.send).toHaveBeenLastCalledWith([176, 103, 3]);
    vi.advanceTimersByTime(120);
    expect(output.send).toHaveBeenCalledWith([240, 0, 32, 41, 2, 21, 1, 83, 106, 0, 60, 38, 247]);
    expect(output.send).toHaveBeenLastCalledWith([176, 103, 1]);
  } finally {
    driver.close();
    vi.useRealTimers();
  }
});

it("reports the applied switch state for engines and the inverted master mute", () => {
  vi.useFakeTimers();
  const input = port("xl", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  try {
    const ids = ["output_dsf", "output_sample", "master:mute", "osc_enabled_pluck"];
    driver.setBindings(ids.map((id, i) => ({ target: { id, label: id },
      source: { port: input.id, channel: 1, number: 37 + i, type: "CC" } })));
    for (const [cc, mask, name] of [[37, 1, "DSF Osc Unmuted"], [37, 0, "DSF Osc Muted"],
      [38, 2, "Int Samples Unmuted"], [39, 130, "Master Muted"], [40, 138, "Pluck unmute"], [40, 130, "Pluck mute"]]) {
      input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, cc, 127] }));
      driver.setSwitchMask(mask);
      expect(output.send).toHaveBeenCalledWith([240, 0, 32, 41, 2, 21, 6, 54, 0,
        ...Array.from(name, c => c.charCodeAt(0)), 247]);
    }
  } finally { driver.close(); vi.useRealTimers(); }
});

it("shows the resulting signed octave for a bound Page arrow", () => {
  const input = port("xl", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  try {
    driver.setBindings([{ source: { port: input.id, channel: 1, number: 106, type: "CC" },
      target: { id: "recall:canvas:octave-up", label: "Octave up" } }]);
    for (const [offset, label] of [[1, "Octave +1"], [2, "Octave +2"], [-1, "Octave -1"], [0, "Octave 0"]]) {
      input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, 106, 127] }));
      driver.setOctave(offset);
      expect(output.send).toHaveBeenCalledWith([240, 0, 32, 41, 2, 21, 6, 54, 0,
        ...Array.from(label, c => c.charCodeAt(0)), 247]);
    }
  } finally { driver.close(); }
});

it("reactivates DAW Control on reselecting the current preset", () => {
  localStorage.clear();
  const manager = createKeybindings(localStorage, vi.fn(), () => 0);
  manager.selectPreset("HEXATONE_DAW", true);
  const input = port("xl", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  driver.setBindings(manager.bindings);
  manager.changes.addEventListener("change", event => {
    if (event.detail === "preset-selected") driver.activate();
  });
  output.send.mockClear();
  manager.selectPreset(manager.selected, manager.builtin);
  expect(output.send.mock.calls.slice(0, 2)).toEqual([[[159, 12, 127]], [[182, 30, 2]]]);
  expect(output.send.mock.calls.some(([msg]) => msg[6] === 6 && msg[7] === 12)).toBe(true);
  driver.close();
});

it("flashes button 14 while paused and restores steady red on return", () => {
  vi.useFakeTimers();
  const output = port("out", "LCXL3 DAW");
  const input = port("in", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false);
  try {
    driver.setStopState("playing");
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, 7]);
    driver.setStopState("paused");
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, 6]);
    vi.advanceTimersByTime(350);
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, 7]);
    vi.advanceTimersByTime(350);
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, 6]);
    input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xb0, 50, 127] }));
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, 5]);
    driver.setStopState("stopped");
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, 5]);
    input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xb0, 50, 0] }));
    expect(output.send).toHaveBeenLastCalledWith([0xb0, 50, 6]);
    output.send.mockClear();
    vi.advanceTimersByTime(1000);
    expect(output.send).not.toHaveBeenCalled();
  } finally {
    driver.close();
    vi.useRealTimers();
  }
});

it("reports the button 14 transport state on the DAW OLED", () => {
  const input = port("in", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  try {
    driver.setBindings([{ source: { controller: "xl3-daw", type: "CC", channel: 1, number: 50 },
      target: { id: "recall:transport:stop-playback", label: "Stop" } }]);
    output.send.mockClear();
    driver.setStopState("playing");
    expect(output.send.mock.calls.some(([bytes]) => bytes[6] === 6 && bytes[7] === 54)).toBe(false);
    for (const [state, label] of [["paused", "Paused"], ["stopped", "Stopped"]]) {
      driver.setStopState(state);
      expect(output.send).toHaveBeenCalledWith([0xf0, 0, 32, 41, 2, 21, 6, 54, 0,
        ...Array.from(label, char => char.charCodeAt(0)), 0xf7]);
    }
  } finally {
    driver.close();
  }
});
it("re-enters DAW Control on recovery, unless the user chose another mode on the unit", () => {
  const input = port("in", "LCXL3 DAW"), output = port("out", "LCXL3 DAW");
  const driver = openXlDaw(input, output, false, true);
  output.send.mockClear();
  // Another host disabled DAW mode: the unit does not report it, so recover.
  driver.recover();
  expect(output.send.mock.calls.slice(0, 2)).toEqual([[[0x9f, 12, 127]], [[0xb6, 30, 2]]]);
  expect(output.send.mock.calls.length).toBeGreaterThan(2); // LEDs and OLED labels repainted
  // A report while the window is unfocused may follow another host: recover.
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xb6, 30, 6] }));
  output.send.mockClear();
  driver.recover();
  expect(output.send.mock.calls[0]).toEqual([[0x9f, 12, 127]]);
  // The user picks Custom Mode 1 on the unit while working here: leave it there.
  focus.mockReturnValue(true);
  input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xb6, 30, 6] }));
  output.send.mockClear();
  driver.recover();
  expect(output.send).not.toHaveBeenCalled();
  // Back to DAW Control on the unit: recovery resumes.
  input.dispatchEvent(Object.assign(new Event("midimessage"), { data: [0xb6, 30, 2] }));
  output.send.mockClear();
  driver.recover();
  expect(output.send.mock.calls[0]).toEqual([[0x9f, 12, 127]]);
  focus.mockRestore();
  driver.close();
});
