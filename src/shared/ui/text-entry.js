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

// Capture before focus expands rounded values into their editable form.
// Keep the original value outside the DOM (including for password fields).
const edits = new WeakMap();

function beginSidebarEntry({ target }) {
  if (target instanceof HTMLInputElement && isTextEntryElement(target) && !target.readOnly) {
    edits.set(target, { value: target.value });
  }
}

// Editors with additional state, such as a linked set of values, own rollback.
export function onCancelEdit(input, restore) {
  const edit = edits.get(input);
  if (edit) edit.restore = restore;
}

function restoreInput(input, edit) {
  // A preset recall or controller may have replaced the value during editing.
  if (edit.typed === undefined) {
    if (input.dataset.lastCommittedValue === input.value) input.value = edit.value;
    return;
  }
  if (input.value !== edit.typed || input.value === edit.value) return;
  input.value = edit.value;
  // Reuse the current input handler for controlled drafts and live previews.
  // Never send change, which can commit the field.
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// The unsaved star is only a display suffix. Never restore it into the name.
export function beginNameEdit(input, name, setEditing) {
  const edit = edits.get(input);
  if (edit) {
    edit.value = name;
    edit.restore = () => {
      restoreInput(input, edit);
      setEditing(false);
    };
  }
  setEditing(true);
}

function trackSidebarInput(event) {
  normalizeDecimalInput(event);
  const { target } = event;
  const edit = edits.get(target);
  if (edit) edit.typed = target.value;
}

function endSidebarEntry(event) {
  const edit = edits.get(event.target);
  edits.delete(event.target);
  // Only skip the editor's blur commit for an explicit cancellation. The
  // separate focusout event still reaches keyboard and viewport listeners.
  if (edit?.cancelled) event.stopPropagation();
}

export function isEditEscape(event) {
  return event.key === "Escape" && !event.defaultPrevented && !event.isComposing &&
    event.keyCode !== 229 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

// Let the editor handle Enter first (including grouped Sequencer drafts).
// Blurring then runs the same validation as clicking away. Keep the event
// bubbling so the canvas can track the original typing key until keyup.
function finishSidebarEntry(event) {
  if (event.isComposing || event.keyCode === 229) return;
  const input = event.target;
  if (isEditEscape(event) && isTextEntryElement(input) && !input.closest("dialog")) {
    event.preventDefault();
    const edit = edits.get(input);
    if (edit) {
      edit.cancelled = true;
      if (edit.restore) edit.restore();
      else restoreInput(input, edit);
    }
    input.blur();
    return;
  }
  if (event.key !== "Enter") return;
  if (!(input instanceof HTMLInputElement) || !isTextEntryElement(input) ||
      input.readOnly || input.closest("dialog")) return;
  event.preventDefault();
  if (input === input.ownerDocument.activeElement) input.blur();
}

export const sidebarEntryProps = {
  onFocusCapture: beginSidebarEntry,
  onInputCapture: trackSidebarInput,
  onBlurCapture: endSidebarEntry,
  onKeyDown: finishSidebarEntry,
};

// Localised decimal keyboards may insert a comma. Keep the caret and any
// unfinished fractional part intact for the existing dot-based parsers.
export function normalizeDecimalInput(event) {
  const field = event.target;
  if (field.type !== "text" || field.inputMode !== "decimal" || event.isComposing) return;
  normalizeIntervalInput(event);
}

// Scala fields use a text keyboard for ratios and equal divisions, but
// accept the same decimal separator as a numeric keyboard.
export function normalizeIntervalInput(event) {
  const field = event.target;
  if (event.isComposing || !/^[+-]?\d*,\d*$/.test(field.value)) return;
  const comma = field.value.indexOf(",");
  field.setRangeText(".", comma, comma + 1, "preserve");
  // A field's capture handler runs after the sidebar has recorded the draft.
  const edit = edits.get(field);
  if (edit) edit.typed = field.value;
}
