import { cleanup, render } from "@testing-library/preact";
import { afterEach, expect, it, vi } from "vitest";
import { watchTableEditVisibility } from "./table-editor-visibility.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["sequencer-scroll-panel", "scale-table-workspace"])(
  "expands the same input left at the right edge of %s and restores it on blur",
  className => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("requestAnimationFrame", fn => fn());
    vi.stubGlobal("innerWidth", 390);
    const { getByRole } = render(
      <div class={className}>
        <div class={className === "scale-table-workspace" ? "scale-table-scroll" : undefined}>
          <table><tbody><tr><td><input type="text" /></td></tr></tbody></table>
        </div>
      </div>,
    );
    const input = getByRole("textbox");
    input.closest(".sequencer-scroll-panel, .scale-table-scroll").getBoundingClientRect = () => ({ left: 10, right: 380 });
    input.getBoundingClientRect = () => ({ left: 320, width: 50 });
    Object.defineProperty(input, "clientWidth", { value: 48 });
    Object.defineProperty(input, "scrollWidth", { value: 64, configurable: true });
    watchTableEditVisibility(input.closest("." + className));
    input.focus();
    expect(input.style.getPropertyValue("--edit-width")).toBe("70px");
    expect(input.style.getPropertyValue("--edit-left")).toBe("-14px");
    expect(input.style.getPropertyValue("--edit-extra")).toBe("-20px");
    Object.defineProperty(input, "scrollWidth", { value: 48 });
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.hasAttribute("data-wide-editor")).toBe(false);
    Object.defineProperty(input, "scrollWidth", { value: 64 });
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.hasAttribute("data-wide-editor")).toBe(true);
    input.blur();
    expect(input.hasAttribute("data-wide-editor")).toBe(false);
  },
);
