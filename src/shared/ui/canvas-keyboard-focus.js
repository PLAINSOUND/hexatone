import { isTextEntryElement } from "./text-entry.js";

// A key pressed in a text or number field, or in an open dialog, belongs to
// typing. Decide by where the key was pressed: a field that commits on Enter
// may give up focus in its own handler before the canvas sees the key.
export function isTypingKey(event) {
  if (event?.isComposing || event?.keyCode === 229) return true;
  const target = event?.target instanceof Element ? event.target : null;
  return isTextEntryElement(target) || !!target?.closest("dialog[open]");
}

// Menus, faders, checkboxes and buttons.
export function isFormControl(element) {
  return element instanceof Element &&
    element.matches('select, input, button, [role="slider"], [role="button"], [role="checkbox"]');
}

const FADER = 'input[type=range], [role="slider"]';

// Native labels forward clicks to their range input. Keep the accessible
// association, but leave activation to the track and thumb. Touch browsers
// may also keep the previous fader focused after tapping empty space.
export function handleFaderClick(event) {
  const target = event.target;
  if (!(target instanceof Element) || target.closest(FADER)) return;
  const focused = target.ownerDocument.activeElement;
  if (focused?.matches(FADER)) focused.blur();
  if (target.closest("label")?.control?.matches(FADER) &&
      !target.closest('a, button, input, select, textarea, [role="button"]')) {
    event.preventDefault();
  }
}

const NAVIGATION = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

// Whether each control got focus from the mouse or touch, or from the keyboard (Tab).
const focusOrigins = new WeakMap();
let lastInput = "pointer";
let tracking = false;
export function trackFocusOrigin(doc = globalThis.document) {
  if (tracking || !doc) return;
  tracking = true;
  // Clicking a control that already has focus fires no focusin; record the click.
  const pointer = event => {
    lastInput = "pointer";
    const focused = doc.activeElement;
    if (focusOrigins.has(focused) && event.target instanceof Node && focused.contains(event.target))
      focusOrigins.set(focused, "pointer");
  };
  for (const type of ["pointerdown", "mousedown", "touchstart"]) doc.addEventListener(type, pointer, true);
  doc.addEventListener("keydown", () => { lastInput = "keyboard"; }, true);
  doc.addEventListener("focusin", event => { focusOrigins.set(event.target, lastInput); }, true);
}

export function focusedByKeyboard(element) {
  return focusOrigins.get(element) === "keyboard";
}

// The focused control the key goes to, if it keeps that key. Faders always
// keep their arrows, Home and End. A control reached with Tab also keeps its
// arrows, Space and Enter. A control clicked or touched keeps none of them:
// those keys play, and the control is not changed by them.
export function controlKeepsKey(event) {
  const control = isFormControl(event?.target) ? event.target : globalThis.document?.activeElement;
  if (!isFormControl(control) || isTextEntryElement(control)) return false;
  if (event.code === "Tab") return true;
  const navigation = NAVIGATION.includes(event.code);
  if (control.matches(FADER)) return navigation;
  if (!focusedByKeyboard(control)) return false;
  return navigation || ["Space", "Enter", "NumpadEnter"].includes(event.code);
}

// Esc gives up focus from a control that is not a text field.
export function releaseControlFocus(event) {
  if (event.code !== "Escape" || event.repeat || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
  const focused = globalThis.document?.activeElement;
  if (!isFormControl(focused) || isTextEntryElement(focused)) return false;
  event.preventDefault?.();
  focused.blur();
  return true;
}

export function releaseFaderFocus(event) {
  if (event.key !== "Escape" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.blur();
  return true;
}
