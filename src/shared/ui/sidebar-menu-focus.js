import { handleFaderClick } from "./canvas-keyboard-focus.js";
import { isTextEntryElement } from "./text-entry.js";

// Keep label associations for accessibility. On touch screens only a tap
// directly on an editor should summon the software keyboard.
export function handleSidebarMenuClick(event) {
  handleFaderClick(event);
  const target = event.target;
  if (!(target instanceof Element) ||
      target.closest('select, option, button, input, textarea, a[href], [role="button"], [role="slider"], [contenteditable="true"]')) return;

  const label = target.closest("label");
  const control = label?.control;
  if (isTextEntryElement(control) && (event.pointerType === "touch" ||
      window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches)) {
    event.preventDefault();
    return;
  }
  if (control instanceof HTMLSelectElement) {
    event.preventDefault();
    document.activeElement?.blur?.();
  } else if (!label && document.activeElement instanceof HTMLSelectElement) {
    document.activeElement.blur();
  }
}

// Capture before individual refresh handlers can stop propagation.
// Keyboard activation keeps focus for continued navigation.
export function releaseRefreshButtonFocus(event) {
  if (!event.detail && !event.pointerType) return;
  const button = event.target?.closest?.("button.preset-refresh-btn");
  if (button?.querySelector(".preset-refresh-glyph")) button.blur();
}
