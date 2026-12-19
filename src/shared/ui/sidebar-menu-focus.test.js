import { expect, it, vi } from "vitest";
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
