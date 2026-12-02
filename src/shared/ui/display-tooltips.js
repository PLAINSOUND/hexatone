import { useLayoutEffect, useState } from "preact/hooks";

const preferenceKey = "hexatone_display_tooltips";

// An empty title suppresses the browser tooltip, including an inherited one.
// Keeping the attribute present also lets us detect a component removing its
// title while tooltips are disabled.
export function suppressTooltips(root) {
  const titles = new WeakMap();
  function suppress(element) {
    const title = element.getAttribute("title");
    if (title === null) titles.delete(element);
    else if (title) {
      titles.set(element, title);
      element.setAttribute("title", "");
    }
  }
  function scan(node) {
    if (node.nodeType !== 1) return;
    if (node.hasAttribute("title")) suppress(node);
    node.querySelectorAll("[title]").forEach(suppress);
  }
  function update(records) {
    for (const record of records) {
      if (record.type === "attributes") suppress(record.target);
      else record.addedNodes.forEach(scan);
    }
  }
  scan(root);
  const observer = new MutationObserver(update);
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
  return () => {
    update(observer.takeRecords());
    observer.disconnect();
    for (const element of root.querySelectorAll('[title=""]')) {
      if (titles.has(element)) element.setAttribute("title", titles.get(element));
    }
  };
}

export function useDisplayTooltips() {
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(preferenceKey) !== "false"; }
    catch { return true; }
  });
  useLayoutEffect(() => {
    if (!enabled) return suppressTooltips(document.body);
  }, [enabled]);
  return [enabled, value => {
    setEnabled(value);
    try { localStorage.setItem(preferenceKey, String(value)); }
    catch { /* The preference still applies in this window. */ }
  }];
}
