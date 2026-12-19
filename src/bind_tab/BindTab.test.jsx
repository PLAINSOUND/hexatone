import { canvasControls } from "../shared/input/workspace-bindings.js";
import { useState } from "preact/hooks";
import { act, fireEvent, render, screen } from "@testing-library/preact";
import { expect, it, vi } from "vitest";
import { useKeybindings } from "../shared/input/use-keybindings.js";
import { KeybindingDialog } from "../shared/input/binding-controls.jsx";
import BindTab from "./BindTab.jsx";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";

it("assigns from the fader, drives it with the sidebar closed, and edits in MIDI", () => {
  localStorage.clear();
  // jsdom has no native modal-dialog implementation.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const port = Object.assign(new EventTarget(), { id: "knob", name: "Controller" });
  const midi = { inputs: new Map([[port.id, port]]) };
  const apply = vi.fn();
  const send = value => act(() => port.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, 74, value] })));
  function Harness({ panel }) {
    const [value, setValue] = useState(0);
    const session = { setParameter(id, next) { apply(id, next); setValue(next); }, settings: base => base };
    const manager = useKeybindings(session, { dsf_timbre: value }, midi, 0);
    return <>
      {panel === "sounds" && <CustomRangeSlider bindingTarget="dsf_timbre" ariaLabel="DSF Timbre"
        min={0} max={1} step={0.001} value={value} />}
      {panel === "midi" && <BindTab manager={manager} midi={midi} />}
      <KeybindingDialog manager={manager} />
    </>;
  }
  try {
    const view = render(<Harness panel="sounds" />);
    fireEvent.contextMenu(screen.getByRole("slider"));
    fireEvent.click(screen.getByText("Listen for keybinding..."));
    send(100);
    expect(screen.getByText("Controller · Ch 1 · CC 74")).toBeTruthy();
    expect(apply).not.toHaveBeenCalled();
    const from = screen.getByLabelText("From");
    const to = screen.getByLabelText("To");
    from.focus();
    for (const text of ["0", "0,", "0,5"]) {
      fireEvent.input(from, { target: { value: text } });
      expect(from.value).toBe(text);
    }
    fireEvent.keyDown(from, { key: "Enter" });
    expect(from.value).toBe("0.5");
    expect(document.activeElement).not.toBe(from);
    fireEvent.input(to, { target: { value: "0.90" } });
    fireEvent.blur(to);
    expect(to.value).toBe("0.9");
    fireEvent.click(screen.getByText("Confirm"));
    send(127);
    expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("0.9");
    view.rerender(<Harness />);
    send(0);
    expect(apply).toHaveBeenLastCalledWith("dsf_timbre", 0.5);
    view.rerender(<Harness panel="midi" />);
    fireEvent.click(screen.getByText("Controller · Ch 1 · CC 74"));
    fireEvent.click(screen.getByText("Listen again"));
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    fireEvent.keyUp(window, { key: "t", code: "KeyT" });
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.getByText("Controller · Ch 1 · CC 74")).toBeTruthy();
    fireEvent.click(screen.getByText("Controller · Ch 1 · CC 74"));
    fireEvent.click(screen.getByText("Delete"));
    expect(screen.queryByText("Controller · Ch 1 · CC 74")).toBeNull();
  } finally {
    delete HTMLDialogElement.prototype.showModal;
    delete HTMLDialogElement.prototype.close;
  }
});

it("routes saved keyboard and MIDI transport assignments without a rendered transport", () => {
  const port = Object.assign(new EventTarget(), { id: "foot", name: "Foot controller" });
  const midi = { inputs: new Map([[port.id, port]]) };
  const transport = { current: { run: vi.fn(), select: vi.fn() } };
  const binding = (id, source) => ({
    target: { id, label: id, min: 0, max: 1, step: 1 }, source, low: 0, high: 1, mode: "recall",
  });
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify([
    binding("recall:transport:timed-play", { type: "Key", code: "KeyT" }),
    binding("recall:position:cue:3", { type: "CC", number: 74, port: port.id, channel: 1 }),
  ]));
  function Harness() {
    useKeybindings({}, {}, midi, 0, null, null, { transport });
    return null;
  }
  const view = render(<Harness />);
  fireEvent.keyDown(window, { key: "t", code: "KeyT" });
  fireEvent.keyUp(window, { key: "t", code: "KeyT" });
  act(() => port.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, 74, 127] })));
  expect(transport.current.run).toHaveBeenCalledExactlyOnceWith("timed-play");
  expect(transport.current.select).toHaveBeenCalledExactlyOnceWith("cue", "3");
  view.unmount();
  localStorage.removeItem("hexatone_keybindings_v1");
});

it("routes every saved canvas binding once per MIDI pedal press", () => {
  const port = Object.assign(new EventTarget(), { id: "pedals" });
  const midi = { inputs: new Map([[port.id, port]]) };
  const canvas = Object.fromEntries(Object.keys(canvasControls).map(id => [id, vi.fn()]));
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify(Object.keys(canvas).map((id, number) => ({
    target: { id: "recall:canvas:" + id, label: canvasControls[id], min: 0, max: 1, step: 1 },
    source: { type: "CC", number, port: port.id, channel: 1 }, low: 0, high: 1, mode: "recall",
  }))));
  function Harness() {
    useKeybindings({}, {}, midi, 0, null, null, { canvas });
    return null;
  }
  const view = render(<Harness />);
  try {
    Object.values(canvas).forEach((action, number) => {
      for (const value of [127, 127, 0, 127, 0])
        act(() => port.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, number, value] })));
      expect(action).toHaveBeenCalledTimes(2);
    });
  } finally {
    view.unmount();
    localStorage.removeItem("hexatone_keybindings_v1");
  }
});

it("imports keybinding sets from an array file, renames a built-in name and reports the rest", async () => {
  localStorage.clear();
  const midi = { inputs: new Map() };
  function Harness() {
    const manager = useKeybindings({}, {}, midi, 0);
    return <BindTab manager={manager} midi={midi} />;
  }
  const view = render(<Harness />);
  try {
    const selected = screen.getByLabelText("User keybindings").value;
    const sets = [
      { type: "hexatone-bindings", version: 1, name: "Exquis", bindings: [] },
      { name: "Mine", bindings: [] },
      { name: "Broken", bindings: [{ target: { id: "nope" } }] },
    ];
    const files = [{ name: "sets.json", size: 10, text: async () => JSON.stringify(sets) }];
    fireEvent.change(view.container.querySelector('input[type="file"]'), { target: { files } });
    const report = await screen.findByText(
      "Imported 2 keybinding sets. Renamed 1: Exquis → Exquis 2. Skipped 1: sets.json #3: binding 1 is not valid.",
    );
    expect(report.className).toBe("preset-notice settings-form__feedback");
    expect([...screen.getByLabelText("User keybindings").querySelectorAll('optgroup[label="User"] option')]
      .map(option => option.textContent)).toEqual(["Exquis 2", "Mine"]);
    expect(screen.getByLabelText("User keybindings").value).toBe(selected);
  } finally {
    view.unmount();
    localStorage.removeItem("hexatone_keybindings_v1");
  }
});

it("saves an edited built-in set as a copy before export, and exports the user library", () => {
  localStorage.clear();
  const downloads = [];
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () {
    downloads.push(this.download);
  });
  const midi = { inputs: new Map() };
  function Harness() {
    const manager = useKeybindings({}, {}, midi, 0);
    return <BindTab manager={manager} midi={midi} />;
  }
  const view = render(<Harness />);
  try {
    fireEvent.change(screen.getByLabelText("User keybindings"), { target: { value: "builtin:HEXATONE" } });
    fireEvent.input(screen.getByLabelText("Keybinding preset name"), { target: { value: "My Set" } });
    fireEvent.click(screen.getByText("Export .json"));
    expect(downloads).toEqual([]);
    fireEvent.click(screen.getByText("Save and export"));
    expect(downloads).toEqual(["my-set.json"]);
    expect(screen.getByLabelText("User keybindings").value).toBe("user:My Set");
    fireEvent.click(screen.getByText("Export All Keybindings"));
    expect(downloads).toEqual(["my-set.json", "user-keybindings.json"]);
    expect(screen.getByRole("status").textContent).toBe("Exported 1 keybinding set.");
  } finally {
    click.mockRestore();
    view.unmount();
    localStorage.removeItem("hexatone_keybindings_v1");
  }
});

it("keeps Shift+Backspace for PANIC and lets a clicked menu leave keys to bindings", () => {
  localStorage.clear();
  const midi = { inputs: new Map() };
  const [id] = Object.keys(canvasControls);
  const canvas = { [id]: vi.fn() };
  const keyBinding = code => ({ target: { id: "recall:canvas:" + id, label: canvasControls[id], min: 0, max: 1, step: 1 },
    source: { type: "Key", code }, low: 0, high: 1, mode: "recall" });
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify([keyBinding("Backspace"), keyBinding("KeyJ")]));
  function Harness() {
    useKeybindings({}, {}, midi, 0, null, null, { canvas });
    return null;
  }
  const view = render(<Harness />);
  const menu = document.createElement("select");
  document.body.append(menu);
  const press = (target, init) => {
    const down = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    act(() => { target.dispatchEvent(down); target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init })); });
    return down;
  };
  try {
    expect(press(document.body, { code: "Backspace", shiftKey: true }).defaultPrevented).toBe(false);
    expect(canvas[id]).not.toHaveBeenCalled();
    press(document.body, { code: "Backspace" });
    expect(canvas[id]).toHaveBeenCalledOnce();

    menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    menu.focus();
    expect(press(menu, { code: "KeyJ" }).defaultPrevented).toBe(true);
    expect(canvas[id]).toHaveBeenCalledTimes(2);
  } finally {
    menu.remove();
    view.unmount();
    localStorage.removeItem("hexatone_keybindings_v1");
  }
});

it("warns before a sustain pedal replaces its pedal action with the SUSTAIN latch", () => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const midi = { inputs: new Map() };
  let manager;
  function Harness() {
    manager = useKeybindings({}, {}, midi, 0);
    return <KeybindingDialog manager={manager} midi={midi} />;
  }
  const view = render(<Harness />);
  try {
    act(() => manager.open({ id: "recall:canvas:sustain", label: "Toggle Sustain", min: 0, max: 1, step: 1 }, "listen"));
    act(() => { manager.input({ source: { type: "CC", port: "keys", channel: 1, number: 64 }, value: 1 }); });
    expect(screen.getByRole("alert").textContent).toBe(
      "This keybinding overrides normal sustain pedal behaviour with a latched sustain. Notes may be toggled on and off individually. Are you sure?");
    fireEvent.click(screen.getByRole("button", { name: "Yes, override the pedal" }));
    expect(manager.bindings).toHaveLength(1);
  } finally {
    view.unmount();
    localStorage.removeItem("hexatone_keybindings_v1");
  }
});

it("ends held binding gestures on keyup, a lost keyup, and a disconnected port", () => {
  const port = Object.assign(new EventTarget(), { id: "pads", name: "Pads", state: "connected" });
  const release = vi.fn();
  const run = vi.fn(() => release);
  const transport = { current: { run } };
  const snapshot = { id: "recall:transport:play-snapshot", label: "Play Current Snapshot", min: 0, max: 1, step: 1 };
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify([
    { target: snapshot, source: { type: "Key", code: "KeyP" }, low: 0, high: 1, mode: "recall" },
    { target: snapshot, source: { type: "CC", number: 20, port: port.id, channel: 1 }, low: 0, high: 1, mode: "recall" },
  ]));
  function Harness({ midi, tick }) {
    useKeybindings({}, {}, midi, tick, null, null, { transport });
    return null;
  }
  const view = render(<Harness midi={{ inputs: new Map([[port.id, port]]) }} tick={0} />);
  try {
    fireEvent.keyDown(window, { key: "p", code: "KeyP" });
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(window, { key: "p", code: "KeyP" });
    expect(release).toHaveBeenCalledTimes(1);

    // A native menu took the keyup: the next real press still plays.
    fireEvent.keyDown(window, { key: "p", code: "KeyP" });
    fireEvent.keyDown(window, { key: "p", code: "KeyP" });
    expect(release).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(3);
    fireEvent.keyUp(window, { key: "p", code: "KeyP" });

    act(() => port.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, 20, 127] })));
    expect(run).toHaveBeenCalledTimes(4);
    view.rerender(<Harness midi={{ inputs: new Map() }} tick={1} />);
    expect(release).toHaveBeenCalledTimes(4);
  } finally {
    view.unmount();
    localStorage.removeItem("hexatone_keybindings_v1");
  }
});

it("fine-adjusts MIDI faders while Ctrl is held, and Shift leaves them alone", () => {
  const port = Object.assign(new EventTarget(), { id: "knobs", name: "Knobs" });
  const midi = { inputs: new Map([[port.id, port]]) };
  let current = 0;
  const session = { setParameter: vi.fn((id, value) => { current = value; }), readParameter: () => current };
  localStorage.setItem("hexatone_keybindings_v1", JSON.stringify([{
    target: { id: "dsf_timbre", label: "DSF Timbre", min: 0, max: 1, step: 0.001 },
    source: { type: "CC", number: 74, port: port.id, channel: 1 }, low: 0, high: 1, mode: "linear", softPickup: false,
  }]));
  function Harness() {
    useKeybindings(session, {}, midi, 0);
    return null;
  }
  const send = value => act(() => port.dispatchEvent(Object.assign(new Event("midimessage"), { data: [176, 74, value] })));
  const view = render(<Harness />);
  try {
    send(64);
    const start = current;
    fireEvent.keyDown(window, { key: "Shift", code: "ShiftLeft", shiftKey: true });
    send(84); // Shift held: an ordinary, full-size move
    expect(current - start).toBeGreaterThan(0.1);
    fireEvent.keyUp(window, { key: "Shift", code: "ShiftLeft" });

    const before = current;
    fireEvent.keyDown(window, { key: "Control", code: "ControlLeft", ctrlKey: true });
    send(104); // Ctrl held: a tenth of the move
    expect(current - before).toBeGreaterThan(0);
    expect(current - before).toBeLessThan(0.03);
    fireEvent.keyUp(window, { key: "Control", code: "ControlLeft" });
  } finally {
    view.unmount();
    localStorage.removeItem("hexatone_keybindings_v1");
  }
});
