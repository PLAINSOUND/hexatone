import { afterEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { activateButtonByKey, controlKeepsKey, navigateTabs, trackFocusOrigin } from "./canvas-keyboard-focus.js";

trackFocusOrigin();
afterEach(() => document.body.replaceChildren());

it("returns pointer actions to playing while Tab and Space retain native activation", async () => {
  const user = userEvent.setup();
  document.body.innerHTML = '<button><span>Play</span></button><label><input type="checkbox"><span>Snap</span></label>';
  const [button, box] = document.querySelectorAll("button,input");
  await user.click(button.firstChild);
  expect(document.activeElement).not.toBe(button);
  await user.click(box.nextSibling);
  expect(box.checked).toBe(true);
  expect(document.activeElement).not.toBe(box);
  await user.click(box);
  expect(box.checked).toBe(false);
  expect(document.activeElement).not.toBe(box);
  document.body.replaceChildren(box);
  await user.tab();
  expect(controlKeepsKey({ target: box, code: "Space" })).toBe(true);
  await user.keyboard(" ");
  expect(box.checked).toBe(true);
  expect(document.activeElement).toBe(box);
});

it.each(['<button>Stop</button>', '<input type="range">', '<div role="slider" tabindex="0"></div>',
  '<output tabindex="0">441 Hz</output>', '<input type="checkbox">'])(
  "consumes Escape once even without a canvas for %s", async html => {
    const user = userEvent.setup();
    document.body.innerHTML = html;
    const field = document.body.firstChild;
    await user.tab();
    expect(document.activeElement).toBe(field);
    const transport = vi.fn();
    window.addEventListener("keydown", transport);
    try {
      await user.keyboard("{Escape}");
      expect(document.activeElement).not.toBe(field);
      expect(transport).not.toHaveBeenCalled();
      await user.keyboard("{Escape}");
      expect(transport).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("keydown", transport);
    }
  });

it("leaves a menu alone until a pointer selection commits and keeps keyboard selections focused", async () => {
  const user = userEvent.setup();
  document.body.innerHTML = "<select><option>One</option><option>Two</option></select>";
  const menu = document.body.firstChild;
  await user.click(menu);
  expect(document.activeElement).toBe(menu);
  const commit = () => menu.dispatchEvent(new Event("change", { bubbles: true }));
  commit();
  expect(document.activeElement).not.toBe(menu);
  await user.tab();
  commit();
  expect(document.activeElement).toBe(menu);
});

it("keeps dialog buttons focused and never moves focus off a text editor", async () => {
  const user = userEvent.setup();
  document.body.innerHTML = "<dialog open><button>Edit</button></dialog><input>";
  for (const field of document.querySelectorAll("button,input")) {
    await user.click(field);
    expect(document.activeElement).toBe(field);
  }
});

it("keeps keyboard activation of a binding row separate from its remove button and canvas commands", async () => {
  const user = userEvent.setup();
  document.body.innerHTML = '<div role="button" tabindex="0">Edit<button>Remove</button></div>';
  const row = document.body.firstChild;
  row.addEventListener("keydown", activateButtonByKey);
  const edit = vi.fn();
  const transport = vi.fn();
  row.addEventListener("click", edit);
  row.firstElementChild.addEventListener("click", e => e.stopPropagation());
  await user.tab();
  window.addEventListener("keydown", transport);
  try {
    await user.keyboard(" {Enter}");
    expect(edit).toHaveBeenCalledTimes(2);
    expect(transport).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard(" ");
    expect(edit).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener("keydown", transport);
  }
});

it("moves keyboard focus between tabs without switching workspaces until activation", async () => {
  const user = userEvent.setup();
  document.body.innerHTML = '<div role="tablist"><button role="tab">A</button><button role="tab" tabindex="-1">B</button></div>';
  const list = document.body.firstChild;
  list.addEventListener("keydown", navigateTabs);
  const switchTab = vi.fn();
  list.addEventListener("click", switchTab);
  await user.tab();
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(list.lastChild);
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(list.firstChild);
  expect(switchTab).not.toHaveBeenCalled();
  await user.keyboard("{End}{Enter}");
  expect(switchTab).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(list.lastChild);
});
