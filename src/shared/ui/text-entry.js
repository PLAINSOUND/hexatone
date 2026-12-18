/** Recognise fields that own ordinary typing rather than musical shortcuts. */
export function isTextEntryElement(el) {
  if (!(el instanceof HTMLElement)) return false;
  if (el.tagName === "TEXTAREA") return true;
  // Native pickers are not text entry. Opening one can resize the visual
  // viewport, but must not activate the software-keyboard layout.
  if (el.tagName === "SELECT") return false;
  if (el.isContentEditable) return true;
  if (el.tagName !== "INPUT") return false;

  const type = (el.getAttribute("type") || "text").toLowerCase();
  return ![
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ].includes(type);
}

// Let the editor handle Enter first (including grouped Sequencer drafts).
// Blurring then runs the same validation as clicking away. Keep the event
// bubbling so the canvas can track the original typing key until keyup.
export function finishSidebarEntry(event) {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !isTextEntryElement(input) ||
      input.readOnly || input.closest("dialog")) return;
  event.preventDefault();
  if (input === input.ownerDocument.activeElement) input.blur();
}
