import { afterEach, expect, it, vi } from "vitest";
import { watchTableEditVisibility } from "./table-editor-visibility.js";

let stop;
afterEach(() => {
  stop?.();
  document.querySelector("#sidebar")?.remove();
  vi.unstubAllGlobals();
});

function setup(phone = true) {
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
  let frame;
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("matchMedia", () => ({ matches: phone }));
  vi.stubGlobal("requestAnimationFrame", fn => { frame = fn; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = null; });
  const flush = () => { const fn = frame; frame = null; fn?.(); };
  const sidebar = document.createElement("nav");
  sidebar.id = "sidebar";
  sidebar.innerHTML = '<div class="workspace-tabs"></div><div><input type="text"></div>';
  document.body.append(sidebar);
  const [tabs, panel] = sidebar.children;
  const field = panel.firstElementChild;
  sidebar.getBoundingClientRect = () => ({ top: 0, bottom: 800 });
  tabs.getBoundingClientRect = () => ({ top: 0, bottom: 90 });
  panel.getBoundingClientRect = () => ({ top: 290 - sidebar.scrollTop, bottom: 790 - sidebar.scrollTop });
  field.getBoundingClientRect = () => {
    const top = 560 - sidebar.scrollTop - panel.scrollTop;
    return { top, bottom: top + 24 };
  };
  panel.scrollLeft = 104;
  stop = watchTableEditVisibility(panel);
  field.focus();
  flush();
  return { sidebar, panel, field, viewport, flush };
}

it("reveals a lower field after the keyboard opens without changing horizontal position", () => {
  const { sidebar, panel, field, viewport, flush } = setup();
  expect([sidebar.scrollTop, panel.scrollTop]).toEqual([0, 0]);
  viewport.height = 350;
  viewport.dispatchEvent(new Event("resize"));
  flush();
  expect([sidebar.scrollTop, panel.scrollTop]).toEqual([200, 44]);
  expect(field.getBoundingClientRect().bottom).toBe(340);
  expect(panel.scrollLeft).toBe(104);
  expect(document.activeElement).toBe(field);
  viewport.offsetTop = 350;
  viewport.dispatchEvent(new Event("scroll"));
  flush();
  expect(field.getBoundingClientRect().top).toBe(360);
  expect(panel.scrollLeft).toBe(104);
});

it("uses only the sidebar when it can reveal the field and drops pending work on blur", () => {
  const { sidebar, panel, field, viewport, flush } = setup();
  viewport.height = 510;
  viewport.dispatchEvent(new Event("resize"));
  flush();
  expect([sidebar.scrollTop, panel.scrollTop]).toEqual([84, 0]);
  viewport.height = 330;
  viewport.dispatchEvent(new Event("resize"));
  field.blur();
  flush();
  expect([sidebar.scrollTop, panel.scrollTop]).toEqual([84, 0]);
});

it("leaves desktop editing alone", () => {
  const { sidebar, panel, viewport, flush } = setup(false);
  viewport.height = 300;
  viewport.dispatchEvent(new Event("resize"));
  flush();
  expect([sidebar.scrollTop, panel.scrollTop]).toEqual([0, 0]);
});

it("keeps the editor above the pinned Save row", () => {
  const { sidebar, field, viewport, flush } = setup();
  const footer = document.createElement("div");
  footer.className = "sequencer-fieldset__save-row";
  footer.getBoundingClientRect = () => ({ top: 480 });
  sidebar.append(footer);
  viewport.dispatchEvent(new Event("resize"));
  flush();
  expect(field.getBoundingClientRect().bottom).toBe(470);
});

it("moves only the sidebar to reveal scale fields on rotation", () => {
  const { sidebar, panel, viewport, flush } = setup();
  panel.className = "scale-table-workspace";
  viewport.height = 350;
  viewport.dispatchEvent(new Event("resize"));
  flush();
  expect([sidebar.scrollTop, panel.scrollTop, panel.scrollLeft]).toEqual([244, 0, 104]);
});
