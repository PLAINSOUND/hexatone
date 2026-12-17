import { describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/preact";
import { useKeyboardPresent } from "./keyboard-presence.js";

const media = matches => vi.stubGlobal("matchMedia", () => ({ matches }));

describe("useKeyboardPresent", () => {
  it("assumes a keyboard with a fine pointer", () => {
    media(true);
    expect(renderHook(() => useKeyboardPresent()).result.current).toBe(true);
    vi.unstubAllGlobals();
  });

  it("on touch devices, waits for a key pressed outside a text field", () => {
    media(false);
    const { result } = renderHook(() => useKeyboardPresent());
    expect(result.current).toBe(false);
    const field = document.createElement("input");
    document.body.append(field);
    act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })); });
    expect(result.current).toBe(false);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })); });
    expect(result.current).toBe(true);
    field.remove();
    vi.unstubAllGlobals();
  });
});
