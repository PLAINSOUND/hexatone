import { useState } from "preact/hooks";
import { act, fireEvent, render, screen } from "@testing-library/preact";
import { expect, it, vi } from "vitest";
import { useKeybindings } from "../hooks/use-keybindings.js";
import { KeybindingDialog, KeybindingList } from "./keybindings.jsx";
import CustomRangeSlider from "./shared/range-slider.jsx";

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
      {panel === "midi" && <KeybindingList manager={manager} midi={midi} />}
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
    fireEvent.click(screen.getByText("Confirm"));
    send(127);
    expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("1");
    view.rerender(<Harness />);
    send(0);
    expect(apply).toHaveBeenLastCalledWith("dsf_timbre", 0);
    view.rerender(<Harness panel="midi" />);
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.click(screen.getByText("Listen again"));
    fireEvent.keyDown(window, { key: "t", code: "KeyT" });
    fireEvent.keyUp(window, { key: "t", code: "KeyT" });
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.getByText("Controller · Ch 1 · CC 74")).toBeTruthy();
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.click(screen.getByText("Delete"));
    expect(screen.queryByText("Controller · Ch 1 · CC 74")).toBeNull();
  } finally {
    delete HTMLDialogElement.prototype.showModal;
    delete HTMLDialogElement.prototype.close;
  }
});
