import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/preact";
import { useLaunchControlXL } from "./use-launch-control-xl.js";
import { createKeybindings } from "../input/keybindings.js";

afterEach(cleanup);
const port = (id, name) => Object.assign(new EventTarget(), { id, name, state: "connected", send: vi.fn() });

function Harness({ midi, manager }) {
  useLaunchControlXL(midi, 0, manager, false, {}, null, false, 0, "stopped");
  return null;
}

it("re-enters DAW Control once when the window regains focus and visibility", () => {
  localStorage.clear();
  const manager = createKeybindings(localStorage, vi.fn(), () => 0);
  manager.selectPreset("HEXATONE_DAW", true);
  const input = port("in", "LCXL3 DAW In"), output = port("out", "LCXL3 DAW Out");
  const midi = { inputs: new Map([["in", input]]), outputs: new Map([["out", output]]), sysexEnabled: true };
  render(<Harness midi={midi} manager={manager} />);
  expect(output.send).toHaveBeenCalledWith([0x9f, 12, 127]);
  output.send.mockClear();
  const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
  window.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
  const enables = output.send.mock.calls.filter(([bytes]) => bytes[0] === 0x9f && bytes[1] === 12 && bytes[2] === 127);
  expect(enables).toHaveLength(1);
  now.mockReturnValue(11_000);
  window.dispatchEvent(new Event("focus"));
  expect(output.send.mock.calls.filter(([bytes]) => bytes[0] === 0x9f && bytes[2] === 127)).toHaveLength(2);
  now.mockRestore();
});
