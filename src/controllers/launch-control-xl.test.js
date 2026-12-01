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
  for (const [value, colour] of [[127, 6], [0, 7]]) {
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
    [23, "fluidsynth_internal_reverb"], [24, "osc_brightness"], [17, "osc_quick_release"], [25, "osc_quick_release_time"], [20, "transport:speed"], [28, "transport:pitch"]]) {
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
