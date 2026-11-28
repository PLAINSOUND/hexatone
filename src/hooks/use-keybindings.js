import { isTextEntryElement } from "../ui/text-entry.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { createKeybindings, isEngineBinding, midiBindingInput } from "../input/keybindings.js";
import { isMixerParameter } from "../audio/sound-mixer.js";
import { BUILTIN_USER_SOUNDS, loadUserSounds } from "../persistence/user-sounds.js";
import { DSF_DEFAULTS } from "../dsf_synth/controls.js";

export function useKeybindings(session, settings, midi, midiTick, recall, setEngine) {
  const engineAction = useRef(setEngine);
  engineAction.current = setEngine;
  const latest = useRef(settings);
  latest.current = settings;
  const [manager] = useState(() => createKeybindings(localStorage, (id, value) => {
    if (isEngineBinding(id)) return engineAction.current(id, Boolean(value));
    if (!id.startsWith("recall:")) return session.setParameter(id, value);
    const builtIn = id.startsWith("recall:builtin:");
    const name = id.slice(builtIn ? "recall:builtin:".length : "recall:user:".length);
    const record = (builtIn ? BUILTIN_USER_SOUNDS : loadUserSounds()).find(sound => sound.name === name);
    if (record) recall.recall(record);
  }, id =>
    isEngineBinding(id) ? Number(Boolean(latest.current[id])) : isMixerParameter(id) ? session.readMixer(id) :
      session.settings(latest.current)[id] ?? (id === "osc_brightness" ? 0.2 : DSF_DEFAULTS[id.slice(4)])));
  useEffect(() => {
    const open = e => {
      if (e.type !== "contextmenu" && !(e.altKey && e.button === 0)) return;
      const slider = e.target.closest?.("[data-binding-target]") ??
        e.target.closest?.("label")?.querySelector("[data-binding-target]");
      if (!slider) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "click") return;
      manager.open({ id: slider.dataset.bindingTarget, label: slider.dataset.bindingLabel || slider.getAttribute("aria-label"),
        min: Number(slider.getAttribute("aria-valuemin")), max: slider.type === "checkbox" ? 1 : Number(slider.getAttribute("aria-valuemax")),
        step: slider.type === "checkbox" ? 1 : Number(slider.dataset.bindingStep) }, "menu", { x: e.clientX, y: e.clientY });
    };
    const consumed = new Set();
    const key = e => {
      manager.setFine(e.shiftKey);
      if (e.type === "keyup") {
        if (!consumed.delete(e.code)) return;
      } else if (!consumed.has(e.code)) {
        if (e.key === "Escape" && manager.draft) manager.cancel();
        else {
          if (e.repeat || e.isComposing || e.metaKey || e.ctrlKey || e.altKey ||
              ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
          if (manager.draft?.phase !== "listen") {
            if (isTextEntryElement(e.target) || e.target.closest?.("select,dialog")) return;
            const control = e.target.closest?.('input,button,[role="slider"]');
            if (control?.matches('[role="slider"]') && e.key === "Escape") return;
            if (control && [" ", "Enter", "Home", "End", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
          }
          if (!manager.input({ source: { type: "Key", code: e.code }, value: 1 })) return;
        }
        consumed.add(e.code);
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const clear = () => { consumed.clear(); manager.setFine(false); };
    window.addEventListener("blur", clear);
    for (const type of ["pointerdown", "click", "contextmenu"]) window.addEventListener(type, open, true);
    for (const type of ["keydown", "keyup"]) window.addEventListener(type, key, true);
    return () => {
      window.removeEventListener("blur", clear);
      for (const type of ["pointerdown", "click", "contextmenu"]) window.removeEventListener(type, open, true);
      for (const type of ["keydown", "keyup"]) window.removeEventListener(type, key, true);
    };
  }, [manager]);
  useEffect(() => {
    const subscriptions = new Map();
    const sync = () => {
      for (const port of midi?.inputs?.values() ?? []) {
        const needed = manager.draft?.phase === "listen" || manager.bindings.some(b => b.source.port === port.id);
        if (needed && !subscriptions.has(port)) {
          const receive = event => {
            const input = midiBindingInput(port, event.data);
            if (!input) return;
            const learning = manager.draft?.phase === "listen";
            if (manager.input(input) && learning) event.stopImmediatePropagation?.();
          };
          port.addEventListener("midimessage", receive, true);
          subscriptions.set(port, receive);
        } else if (!needed && subscriptions.has(port)) {
          port.removeEventListener("midimessage", subscriptions.get(port), true);
          subscriptions.delete(port);
        }
      }
    };
    sync();
    manager.changes.addEventListener("change", sync);
    return () => {
      manager.changes.removeEventListener("change", sync);
      for (const [port, receive] of subscriptions) port.removeEventListener("midimessage", receive, true);
    };
  }, [manager, midi, midiTick]);
  return manager;
}
