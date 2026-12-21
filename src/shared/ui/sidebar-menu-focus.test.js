import { expect, it, vi } from "vitest";
import { releasePointerAction } from "./canvas-keyboard-focus.js";
import { handleSidebarMenuClick } from "./sidebar-menu-focus.js";

it("limits label activation to the menu and releases focus on a blank row click", () => {
  const row = document.createElement("div");
  row.innerHTML = '<label><span>Bank</span><select><option>Organ</option></select></label><button>Edit</button>';
  document.body.append(row);
  row.addEventListener("click", handleSidebarMenuClick);
  try {
    const menu = row.querySelector("select");
    const clicked = vi.fn();
    menu.addEventListener("click", clicked);
    menu.focus();
    row.querySelector("span").click();
    expect(clicked).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(menu);
    menu.click();
    expect(clicked).toHaveBeenCalledOnce();
    menu.focus();
    row.click();
    expect(document.activeElement).not.toBe(menu);
    expect(menu.value).toBe("Organ");
  } finally {
    row.remove();
  }
});

it("suppresses touch label activation while keeping fields and faders interactive", () => {
  const row = document.createElement("div");
  row.innerHTML = '<label><span>Speed</span><input type="text"><span role="slider"></span></label>';
  document.body.append(row);
  row.addEventListener("click", handleSidebarMenuClick);
  const input = row.querySelector("input");
  const clicked = vi.fn();
  input.addEventListener("click", clicked);
  const tap = target => target.dispatchEvent(Object.assign(
    new MouseEvent("click", { bubbles: true, cancelable: true }), { pointerType: "touch" },
  ));
  try {
    expect(tap(row.querySelector("span"))).toBe(false);
    expect(clicked).not.toHaveBeenCalled();
    expect(tap(input)).toBe(true);
    expect(clicked).toHaveBeenCalledOnce();
    expect(tap(row.querySelector('[role="slider"]'))).toBe(true);
  } finally {
    row.remove();
  }
});

it.each(["mouse", "touch"])("limits %s fader activation to the control itself", pointerType => {
  const row = document.createElement("div");
  row.innerHTML = `
    <label><span>Initial Spread</span><input type="range"><output>25 ms</output></label>
    <label><span>Volume</span><div role="slider" tabindex="0"><span>Thumb</span></div></label>
    <label><input type="checkbox">Enabled</label>`;
  document.body.append(row);
  row.addEventListener("click", handleSidebarMenuClick);
  const click = target => target.dispatchEvent(Object.assign(
    new MouseEvent("click", { bubbles: true, cancelable: true }), { pointerType },
  ));
  try {
    const native = row.querySelector("input");
    const slider = row.querySelector('[role="slider"]');
    const forwarded = vi.fn();
    native.addEventListener("click", forwarded);
    for (const target of [native.parentElement, row.querySelector("span"), row.querySelector("output")]) {
      native.focus();
      expect(click(target)).toBe(false);
      expect(document.activeElement).not.toBe(native);
    }
    expect(forwarded).not.toHaveBeenCalled();
    native.focus();
    expect(click(native)).toBe(true);
    expect(document.activeElement).toBe(native);
    expect(forwarded).toHaveBeenCalledOnce();
    slider.focus();
    expect(click(slider.firstElementChild)).toBe(true);
    expect(document.activeElement).toBe(slider);
    click(slider.parentElement);
    expect(document.activeElement).not.toBe(slider);
    slider.focus();
    click(row);
    expect(document.activeElement).not.toBe(slider);
    click(row.lastElementChild);
    expect(row.querySelector('[type="checkbox"]').checked).toBe(true);
  } finally {
    row.remove();
  }
});

it("releases refresh focus for clicks and taps while preserving keyboard focus", () => {
  const row = document.createElement("div");
  row.innerHTML = '<button class="preset-refresh-btn"><span class="preset-refresh-glyph">⟳</span></button>';
  document.body.append(row);
  row.addEventListener("click", releasePointerAction, true);
  const button = row.querySelector("button");
  const refresh = vi.fn(event => event.stopPropagation());
  button.addEventListener("click", refresh);
  try {
    button.focus();
    button.firstChild.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(document.activeElement).not.toBe(button);
    button.focus();
    button.dispatchEvent(Object.assign(new MouseEvent("click", { bubbles: true }), { pointerType: "touch" }));
    expect(document.activeElement).not.toBe(button);
    button.focus();
    button.click();
    expect(document.activeElement).toBe(button);
    expect(refresh).toHaveBeenCalledTimes(3);
  } finally {
    row.remove();
  }
});
