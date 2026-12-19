import { isTextEntryElement } from "../../shared/ui/text-entry.js";
import { browserVisualViewportBounds } from "./viewport-geometry.js";

// The sidebar and event list are separate scroll containers. Move the
// sidebar just enough to expose the list, then scroll within the list.
// Writing only scrollTop preserves the selected horizontal columns.
export function revealSequenceField(panel, field) {
  const sidebar = panel.closest("#sidebar");
  if (!sidebar) return;
  const viewport = browserVisualViewportBounds();
  const tabs = sidebar.querySelector(".workspace-tabs")?.getBoundingClientRect();
  const bounds = sidebar.getBoundingClientRect();
  const top = Math.max(bounds.top, viewport.top, tabs?.bottom ?? 0);
  const footer = panel.parentElement?.querySelector(".sequencer-fieldset__save-row");
  const footerTop = footer?.getBoundingClientRect().top;
  const bottom = Math.min(bounds.bottom, viewport.bottom, footerTop > top ? footerTop : Infinity);
  const row = field.getBoundingClientRect();
  const list = panel.getBoundingClientRect();
  const gap = 10;
  if (bottom <= top || list.bottom <= list.top || row.bottom <= row.top) return;

  // If the list itself lies partly below the keyboard, scrolling it alone
  // would hide the first rows behind its own top edge.
  const before = sidebar.scrollTop;
  if (row.bottom > bottom - gap && list.top > top) {
    sidebar.scrollTop += Math.min(list.top - top, row.bottom - bottom + gap);
  } else if (row.top < top + gap && list.bottom < bottom) {
    sidebar.scrollTop -= Math.min(bottom - list.bottom, top + gap - row.top);
  }
  const moved = sidebar.scrollTop - before;
  const start = Math.max(top + moved, list.top);
  const end = Math.min(bottom + moved, list.bottom);
  const padding = Math.max(0, Math.min(gap, (end - start - (row.bottom - row.top)) / 2));
  if (row.bottom > end - padding) panel.scrollTop += row.bottom - end + padding;
  else if (row.top < start + padding) panel.scrollTop -= start + padding - row.top;
}

export function watchSequenceEditVisibility(panel) {
  const viewport = window.visualViewport;
  let frame = null;
  const schedule = () => {
    if (frame != null) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      const field = document.activeElement;
      if (panel.contains(field) && isTextEntryElement(field) &&
          window.matchMedia?.("(max-width: 480px)").matches) revealSequenceField(panel, field);
    });
  };
  const stop = () => {
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    if (frame != null) window.cancelAnimationFrame(frame);
    frame = null;
  };
  const start = event => {
    if (!isTextEntryElement(event.target) || !window.matchMedia?.("(max-width: 480px)").matches) return;
    // The keyboard may resize and then pan the visual viewport after focus.
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    schedule();
  };
  panel.addEventListener("focusin", start, true);
  panel.addEventListener("focusout", stop, true);
  return () => {
    stop();
    panel.removeEventListener("focusin", start, true);
    panel.removeEventListener("focusout", stop, true);
  };
}
