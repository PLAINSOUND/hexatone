import { afterEach, expect, it, vi } from "vitest";
import { scrollToSequenceStart } from "./viewport-geometry.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  [true, 120, 104],
  [true, 230, 200],
  [false, 120, 200],
])("rewinds with phone=%s and panel top=%i", (phone, top, expected) => {
  vi.stubGlobal("matchMedia", () => ({ matches: phone }));
  const sidebar = document.createElement("div");
  sidebar.id = "sidebar";
  const panel = document.createElement("div");
  sidebar.append(panel);
  sidebar.scrollTop = 200;
  panel.scrollTop = 500;
  panel.scrollLeft = 80;
  panel.getBoundingClientRect = () => ({ top });
  const transport = { getBoundingClientRect: () => ({ bottom: 200 }) };
  scrollToSequenceStart(panel, transport);
  expect(panel.scrollTop).toBe(0);
  expect(panel.scrollLeft).toBe(80);
  expect(sidebar.scrollTop).toBe(expected);
});
