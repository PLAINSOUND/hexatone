// Scroll the sidebar so an element sits just below the sticky workspace tabs
// (and their dead zone), so its first rows are visible. The element and the
// panels around it may still be expanding, so it is placed again on each of
// the next few frames. Outside the sidebar it falls back to scrollIntoView.
//
// `topOf(element)` gives the element's visual top in viewport pixels; by
// default its bounding box, but a fieldset's close button can stand above it.
// Returns a function that stops any frames still pending.
export function placeBelowWorkspaceTabs(element, { frames = 15, topOf } = {}) {
  let frame = null;
  let count = 0;
  const place = () => {
    frame = null;
    if (!element?.isConnected) return;
    const sidebar = element.closest("#sidebar");
    if (!sidebar) {
      element.scrollIntoView?.({ block: "start" });
      return;
    }
    const tabs = sidebar.querySelector(".workspace-tabs");
    const deadzone = sidebar.querySelector(".workspace-tabs-deadzone")?.getBoundingClientRect().height ?? 0;
    const top = sidebar.getBoundingClientRect().top;
    const inset = tabs ? Math.max(0, tabs.getBoundingClientRect().bottom - top) + deadzone : 0;
    const elementTop = topOf ? topOf(element) : element.getBoundingClientRect().top;
    const delta = elementTop - top - inset;
    if (Math.abs(delta) > 1) sidebar.scrollTop += delta;
    if (++count < frames) frame = requestAnimationFrame(place);
  };
  frame = requestAnimationFrame(place);
  return () => {
    if (frame != null) cancelAnimationFrame(frame);
    frame = null;
  };
}
