import { afterEach, expect, it, vi } from "vitest";
import { watchMenuClosing } from "./menu-close-watch.js";
import { refreshDebugFlags } from "./logging.js";

afterEach(() => { localStorage.removeItem("hexatone_debug"); refreshDebugFlags(); document.body.innerHTML = ""; vi.restoreAllMocks(); });

it("logs focus moves and removal of an open menu, only with the menus category on", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  document.body.innerHTML = '<div id="row"><select aria-label="Input Port"><option>A</option></select></div><button>x</button>';
  const watcher = watchMenuClosing();
  const select = document.querySelector("select");
  select.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(log).not.toHaveBeenCalled();

  localStorage.setItem("hexatone_debug", "menus");
  refreshDebugFlags();
  select.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  select.focus();
  document.querySelector("button").focus();
  document.getElementById("row").remove();
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  const lines = log.mock.calls.map(call => call.slice(1).join(" "));
  expect(lines.some(line => line.startsWith("open attempt pointerdown select[Input Port]"))).toBe(true);
  expect(lines.some(line => line.startsWith("focus() called on button"))).toBe(true);
  expect(lines.some(line => line.startsWith("REMOVED from DOM: div[row]"))).toBe(true);
  watcher.dispose();
});

it("traces keyboard attempts and script writes and restores the native setters", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  localStorage.setItem("hexatone_debug", "menus");
  refreshDebugFlags();
  document.body.innerHTML = "<select><option>A</option><option>B</option></select>";
  const select = document.querySelector("select");
  const watcher = watchMenuClosing();
  select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  select.value = "B";
  select.selectedIndex = 0;
  expect(select.value).toBe("A");
  expect(log.mock.calls.some(call => call[1] === "script set" && call[2] === "value")).toBe(true);
  expect(log.mock.calls.some(call => call[1] === "script set" && call[2] === "selectedIndex")).toBe(true);
  watcher.dispose();
  expect(Object.hasOwn(select, "value")).toBe(false);
  expect(Object.hasOwn(select, "selectedIndex")).toBe(false);
});
