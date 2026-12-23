/**
 * src/index.jsx
 *
 * Browser entrypoint for the main Hexatone SPA.
 *
 * It mounts App, installs development-time prop-type checking, and registers
 * the production service worker without interrupting active sessions on update.
 */
import { render } from "preact";
import { options } from "preact";
import PropTypes from "prop-types";
import App from "./app.jsx";
import { debugLog, warnLog } from "./debug/logging.js";
import "./debug/sequencer-crash-diagnostics.js";
import { installMenuCloseWatch } from "./debug/menu-close-watch.js";
import "normalize.css";
import "./hex-style.css";
import "./performance-controls.css";
import "./loader.css";
import "./shared/ui/settings.css";
import "./manual/manual-shared.css";
import "./shared/keyboard/keyboard.css";

// Idle unless the "menus" debug category is on.
installMenuCloseWatch();

if (import.meta.env.DEV) {
  // Installs global prop type checking for app preact components. Chain the
  // existing hook: preact/compat marks elements there, which PropTypes.node
  // needs, and production keeps that hook too.
  const previousVnodeHook = options.vnode;
  options.vnode = (vnode) => {
    previousVnodeHook?.(vnode);
    const Component = vnode.type;
    if (Component && Component.propTypes) {
      PropTypes.checkPropTypes(Component.propTypes, vnode.props, "prop",
        Component.displayName || Component.name || "Component");
    }
  };
}

// ── Register service worker (production only) ──────────────────────────────
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const serviceWorkerUrl = `${import.meta.env.BASE_URL}sw.js`;
    navigator.serviceWorker
      .register(serviceWorkerUrl)
      .then((reg) => {
        debugLog("lifecycle", "Service Worker registered:", reg.scope);

        // Check for updates on page load
        reg.update();

        // Updates wait until this page is naturally closed/reloaded. Never
        // take control of a live session or reload while the user is working.
        reg.addEventListener("updatefound", () => {
          const newWorker = reg.installing;
          newWorker.addEventListener("statechange", () => {
            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
              debugLog("lifecycle", "Service Worker update ready; it will activate on a later visit.");
            }
          });
        });
      })
      .catch((err) => {
        warnLog("Service Worker registration failed:", err);
      });
  });
}

import { preloadAllPresetTunings, preloadStartupPresetTuning } from "./hexatone_tab/preset-tunings/index.js";

const application = document.getElementById("application");
// A built-in tuning restored on reload is a small file; load it before the
// first render so the restore stays synchronous. Load the rest when idle.
void preloadStartupPresetTuning().then(() => {
  application.replaceChildren();
  render(<App />, application);
  const idle = globalThis.requestIdleCallback ?? (callback => setTimeout(callback, 1500));
  idle(() => void preloadAllPresetTunings());
});
