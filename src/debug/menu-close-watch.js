/**
 * "menus" debug category: finds out why an open <select> popup closes by
 * itself. While a menu is open (from its pointerdown until a change, blur or
 * 15 s), it logs anything known to close native popups: focus moving away
 * (with the stack that moved it), the select or an ancestor being removed or
 * restyled, option changes, scrolling, layout shifts, window blur/resize and
 * MIDI port changes. Enable with localStorage.setItem("hexatone_debug", "menus").
 */
import { debugEnabled } from "./logging.js";

const WATCH_MS = 15000;

const describe = node => {
  if (!(node instanceof Element)) return node === document ? "document" : node === window ? "window" : String(node);
  const label = node.getAttribute("aria-label") || node.getAttribute("name") || node.id || "";
  const classes = typeof node.className === "string" && node.className ? `.${node.className.trim().split(/\s+/).join(".")}` : "";
  return `${node.tagName.toLowerCase()}${classes}${label ? `[${label}]` : ""}`;
};

export function watchMenuClosing(root = document) {
  let session = null;
  const log = (...args) => {
    if (!session) return;
    // eslint-disable-next-line no-console
    console.log(`[menus] +${Math.round(performance.now() - session.started)} ms`, ...args);
  };

  const stop = reason => {
    if (!session) return;
    log("stop:", reason);
    const { observer, frame, timer, restore, select } = session;
    observer.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    restore();
    select.removeEventListener("change", session.onChange);
    select.removeEventListener("blur", session.onBlur);
    session = null;
  };

  const start = (select, trigger) => {
    stop("another menu opened");
    const started = performance.now();
    const rect = () => { const r = select.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`; };
    let lastRect = rect();
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "childList") {
          for (const node of record.removedNodes) {
            if (node === select || (node instanceof Element && node.contains(select)))
              log("REMOVED from DOM:", describe(node), "parent", describe(record.target));
          }
          if (select.contains(record.target) || record.target === select)
            log("options changed in", describe(record.target), `+${record.addedNodes.length}/-${record.removedNodes.length}`);
        } else if (record.type === "attributes" && (record.target === select || record.target.contains?.(select))) {
          log("attribute", record.attributeName, "changed on", describe(record.target),
            "→", record.target.getAttribute(record.attributeName));
        } else if (record.type === "characterData" && select.contains(record.target)) {
          log("option text changed:", record.target.data);
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true,
      attributeFilter: ["class", "style", "hidden", "disabled", "value"] });
    const supportsOpen = globalThis.CSS?.supports?.("selector(select:open)");
    let lastOpen;
    const check = () => {
      if (!session) return;
      if (supportsOpen) {
        const open = select.matches(":open");
        if (open !== lastOpen) log("native :open =", open);
        lastOpen = open;
      }
      const next = rect();
      if (next !== lastRect) { log("menu moved/resized", lastRect, "→", next); lastRect = next; }
      if (!select.isConnected) log("menu no longer connected");
      session.frame = requestAnimationFrame(check);
    };
    // Who moves focus: wrap focus/blur for the session.
    const originalFocus = HTMLElement.prototype.focus;
    const originalBlur = HTMLElement.prototype.blur;
    HTMLElement.prototype.focus = function (...args) {
      log("focus() called on", describe(this), new Error("stack").stack);
      return originalFocus.apply(this, args);
    };
    HTMLElement.prototype.blur = function (...args) {
      log("blur() called on", describe(this), new Error("stack").stack);
      return originalBlur.apply(this, args);
    };
    // Observe writes even when a framework reassigns the same value.
    const restores = [];
    for (const key of ["value", "selectedIndex"]) {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, key);
      if (!descriptor?.set || !descriptor.configurable) continue;
      Object.defineProperty(HTMLSelectElement.prototype, key, { ...descriptor, set(value) {
        if (this === select) log("script set", key, descriptor.get.call(this), "→", value, new Error("stack").stack);
        descriptor.set.call(this, value);
      } });
      restores.push(() => Object.defineProperty(HTMLSelectElement.prototype, key, descriptor));
    }
    session = {
      select, started, observer, frame: 0,
      timer: setTimeout(() => stop("timeout"), WATCH_MS),
      restore: () => {
        for (const restore of restores) restore();
        HTMLElement.prototype.focus = originalFocus;
        HTMLElement.prototype.blur = originalBlur;
      },
      onChange: () => stop(`changed to ${select.value}`),
      onBlur: event => log("menu blur; relatedTarget", describe(event.relatedTarget), "activeElement", describe(document.activeElement)),
    };
    select.addEventListener("change", session.onChange);
    select.addEventListener("blur", session.onBlur);
    session.frame = requestAnimationFrame(check);
    log("open attempt", trigger, describe(select), "value", select.value, "at", lastRect);
  };

  const onPointerDown = event => {
    if (!debugEnabled("menus")) return;
    const select = event.target?.closest?.("select");
    if (select) start(select, "pointerdown");
    else if (session && !session.select.contains(event.target)) log("pointerdown elsewhere:", describe(event.target));
  };
  const onKeyDown = event => {
    if (!(event.target instanceof HTMLSelectElement) || !debugEnabled("menus")) return;
    if (session?.select !== event.target) start(event.target, "keydown");
    log("keydown", event.key);
  };
  const onScroll = event => log("scroll on", describe(event.target));
  const onWindow = event => log("window", event.type);
  const onVisibility = () => log("visibility", document.visibilityState);
  const onFocusIn = event => { if (session && event.target !== session.select) log("focusin on", describe(event.target)); };

  root.addEventListener("keydown", onKeyDown, true);
  root.addEventListener("pointerdown", onPointerDown, true);
  root.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("scroll", onScroll, true);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("blur", onWindow);
  window.addEventListener("focus", onWindow);
  window.addEventListener("resize", onWindow);
  return {
    log,
    dispose() {
      stop("disposed");
      root.removeEventListener("keydown", onKeyDown, true);
      root.removeEventListener("pointerdown", onPointerDown, true);
      root.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onWindow);
      window.removeEventListener("focus", onWindow);
      window.removeEventListener("resize", onWindow);
    },
  };
}

let watcher = null;
// Also report MIDI port changes, a likely cause for the Input Port menu.
export function noteMenuWatchEvent(...args) { watcher?.log(...args); }
export function installMenuCloseWatch() {
  if (typeof window === "undefined" || watcher) return;
  watcher = watchMenuClosing();
}
