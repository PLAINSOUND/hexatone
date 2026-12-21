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
    element.matches('select, input, button, output[tabindex], a[href], [role="slider"], [role="button"], [role="checkbox"]');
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

const ACTION = 'button, input[type="checkbox"], input[type="button"], [role="button"], [role="switch"], [role="checkbox"]';

// Capture before action handlers can stop propagation or open a dialog.
// A native label can forward a zero-detail click to its checkbox.
export function releasePointerAction(event) {
  const target = event.target;
  if (!(target instanceof Element) || target.closest("dialog")) return;
  const pointer = event.detail > 0 || (lastInput === "pointer" && (event.pointerType || event.isTrusted));
  if (!pointer) return;
  const focused = target.ownerDocument.activeElement;
  if (focused?.matches(ACTION) && (focused.contains(target) || target.closest("label")?.control === focused)) {
    focused.blur();
  }
}

export function activateButtonByKey(event) {
  if (event.target !== event.currentTarget || !["Enter", " "].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) event.currentTarget.click();
}

// Move focus only. Space or Enter selects the workspace.
export function navigateTabs(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll('[role="tab"]:not(:disabled)'));
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
    (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  event.stopPropagation();
  tabs[next].focus();
}

const NAVIGATION = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

// Whether each control got focus from the mouse or touch, or from the keyboard (Tab).
const focusOrigins = new WeakMap();
let lastInput = "pointer";
let tracking = false;
export function trackFocusOrigin(doc = globalThis.document) {
  if (tracking || !doc) return;
  tracking = true;
  doc.addEventListener("click", releasePointerAction, true);
  doc.addEventListener("keydown", releaseControlFocus);
  // Only release a completed pointer selection, never an opening menu.
  doc.addEventListener("change", event => {
    const menu = event.target;
    if (!(menu instanceof HTMLSelectElement) || menu.multiple || menu.size > 1 ||
        menu.closest("dialog") || focusedByKeyboard(menu) || lastInput !== "pointer") return;
    if (doc.activeElement === menu) menu.blur();
  });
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
  if (event.code === "Escape" || event.key === "Escape") return true;
  if (event.code === "Tab") return true;
  const navigation = NAVIGATION.includes(event.code);
  if (control.matches(FADER)) return navigation;
  if (!focusedByKeyboard(control)) return false;
  return navigation || ["Space", "Enter", "NumpadEnter"].includes(event.code);
}

// Esc gives up focus from a control that is not a text field.
function releaseControlFocus(event) {
  if (event.key !== "Escape" && event.code !== "Escape") return;
  if (event.defaultPrevented || event.repeat || event.shiftKey || event.altKey ||
      event.ctrlKey || event.metaKey || isTypingKey(event)) return;
  const focused = event.currentTarget.activeElement;
  if (!isFormControl(focused) || isTextEntryElement(focused) || focused.closest("dialog")) return;
  event.preventDefault();
  event.stopPropagation();
  focused.blur();
}
