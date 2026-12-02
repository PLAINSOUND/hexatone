import { isTextEntryElement } from "./text-entry.js";

// Sound, MIDI and Scale Settings controls can retain an activated playing keyboard.
// Select menus are choices here; text and numeric fields still own typing.
export function isCanvasKeyboardControl(element) {
  if (!(element instanceof HTMLElement) || !element.closest("[data-canvas-keyboard-controls]")) return false;
  return !isTextEntryElement(element);
}

export function blocksCanvasKeyboard(element = document.activeElement) {
  if (isCanvasKeyboardControl(element)) return false;
  return isTextEntryElement(element) || element?.tagName === "INPUT" || element?.tagName === "SELECT";
}

export function releaseFaderFocus(event) {
  if (event.key !== "Escape" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.blur();
  return true;
}
