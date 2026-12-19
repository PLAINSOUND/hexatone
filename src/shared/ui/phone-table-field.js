// Expand the actual editor over neighbouring cells. Compensate for the added
// width with a negative margin so the table keeps its original column widths.
function clearWidth(field) {
  field.style.removeProperty("--edit-width");
  field.style.removeProperty("--edit-extra");
  field.style.removeProperty("--edit-left");
  field.removeAttribute("data-wide-editor");
}

export function fitFieldWidth(field, enabled) {
  if (field.hasAttribute("data-wide-editor")) clearWidth(field);
  if (!enabled || !field.matches('input[type="text"]')) return;
  const container = field.closest(".sequencer-scroll-panel, .scale-table-workspace table");
  if (!container) return;
  // scrollWidth includes the unused space in a short field. Only grow
  // when the editable text actually overflows, plus room for the caret.
  const overflow = field.scrollWidth - field.clientWidth;
  if (overflow <= 0) return;
  const box = field.getBoundingClientRect();
  const bounds = container.getBoundingClientRect();
  const viewport = window.visualViewport;
  const start = viewport?.offsetLeft || 0;
  const left = Math.max(bounds.left, start) + 4;
  const right = Math.min(bounds.right, start + (viewport?.width || window.innerWidth)) - 4;
  const width = Math.min(right - left, box.width + overflow + 4);
  if (!box.width || width <= box.width) return;
  const x = Math.max(left, Math.min(box.left, right - width));
  field.style.setProperty("--edit-width", width + "px");
  field.style.setProperty("--edit-extra", box.width - width + "px");
  field.style.setProperty("--edit-left", x - box.left + "px");
  field.setAttribute("data-wide-editor", "");
}
