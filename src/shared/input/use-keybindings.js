import { isSoundSelector } from "../audio/sound-selector.js";
import { layerSwitches } from "../audio/layer-switches.js";
import { masterVolume, masterMute, readMasterOutput, setMasterOutput } from "../audio/master-output.js";
import { midiSettingBindings, readMidiBindingSetting } from "./midi-setting-bindings.js";
import { adjacentRecord, bindingMenuNames, menuTargets } from "./workspace-bindings.js";
import { orderedLibrary } from "../persistence/library-order.js";
import { isTextEntryElement } from "../ui/text-entry.js";
import { controlKeepsKey, trackFocusOrigin } from "../ui/canvas-keyboard-focus.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { createKeybindings, isEngineBinding, isKeyboardSwitchKey, midiBindingInput, resetKeybindingSelection } from "./keybindings.js";
import { restoresOnReload } from "../persistence/restore-preferences.js";
import { BUILTIN_USER_SOUNDS, findSound, restoreSelection, loadUserSounds } from "../persistence/user-sounds.js";

export function useKeybindings(session, settings, midi, midiTick, recall, setEngine, workspace) {
  const controls = useRef(workspace);
  controls.current = workspace;
  const engineAction = useRef(setEngine);
  engineAction.current = setEngine;
  const latest = useRef(settings);
  latest.current = settings;
  const [manager] = useState(() => {
    if (!restoresOnReload("keybindings")) resetKeybindingSelection(localStorage);
    return createKeybindings(localStorage, (id, value) => {
    if (isSoundSelector(id)) return controls.current.selectSoundOption(id, value);
    if (layerSwitches.includes(id)) return controls.current.setLayerEnabled(layerSwitches.indexOf(id), Boolean(value));
    if (id === masterVolume || id === masterMute) return setMasterOutput(id, value);
    if (id === "recall:transport:snap-off" || id === "recall:transport:snap-on")
      return controls.current.setSnap(id === "recall:transport:snap-on");
    if (id === "sequencer:snap") return controls.current.setSnap(Boolean(value));
    if (id === "transport:speed" || id === "transport:pitch") return controls.current.set(id, value);
    if (Object.hasOwn(midiSettingBindings, id)) return controls.current.setMidiSetting(id, value);
    if (id.startsWith("recall:filter:")) {
      const [, , controller, action, ...value] = id.split(":");
      return controls.current.filter(controller, action, value.join(":"));
    }
    if (isEngineBinding(id)) return engineAction.current(id, Boolean(value));
    if (!id.startsWith("recall:")) return session.setParameter(id, value);
    if (id.startsWith("recall:modulation:")) {
      const [, , slot, direction] = id.split(":");
      if (/^[1-9]\d*$/.test(slot) && ["prev", "next"].includes(direction))
        controls.current.stepModulation(Number(slot) - 1, direction === "prev" ? -1 : 1);
      return;
    }
    if (id.startsWith("recall:canvas:")) return controls.current.canvas[id.slice("recall:canvas:".length)]?.();
    if (id.startsWith("recall:step:sound:")) {
      const sounds = orderedLibrary("sounds", loadUserSounds());
      const records = [...BUILTIN_USER_SOUNDS, ...sounds];
      const current = findSound(restoreSelection(sounds).selection, sounds);
      return recall.recall(adjacentRecord(records, records.indexOf(current), id.split(":").at(-1)));
    }
    if (id.startsWith("recall:step:") || id.startsWith("recall:tuning:")) {
      const [, action, group, ...rest] = id.split(":");
      return controls.current.tuning(action, group, rest.join(":"));
    }
    if (id.startsWith("recall:position:")) {
      const [, , field, position] = id.split(":");
      return controls.current.transport.current?.select(field, position);
    }
    if (id.startsWith("recall:transport:")) {
      const command = id.slice("recall:transport:".length);
      return controls.current.transport.current?.run(command);
    }
    const builtIn = id.startsWith("recall:builtin:");
    const name = id.slice(builtIn ? "recall:builtin:".length : "recall:user:".length);
    const record = (builtIn ? BUILTIN_USER_SOUNDS : loadUserSounds()).find(sound => sound.name === name);
    if (record) recall.recall(record);
  }, id =>
    isSoundSelector(id) ? controls.current.selectSoundOption(id) :
    layerSwitches.includes(id) ? Number(Boolean(latest.current.output_osc) && controls.current.layerEnabled(layerSwitches.indexOf(id))) :
    id === masterVolume || id === masterMute ? readMasterOutput(id) :
    id === "sequencer:snap" ? Number(controls.current.snap) :
    Object.hasOwn(midiSettingBindings, id) ? readMidiBindingSetting(id, latest.current) :
    id.startsWith("transport:") ? controls.current.read(id) : isEngineBinding(id) ? Number(Boolean(latest.current[id])) : session.readParameter(id));
  });
  useEffect(() => { manager.setExquisSustainCC(settings?.exquis_sustain_cc ?? 33); }, [manager, settings?.exquis_sustain_cc]);
  useEffect(() => {
    const open = e => {
      if (e.type !== "contextmenu" && !(e.altKey && e.button === 0)) return;
      const slider = e.target.closest?.("[data-binding-target],[data-binding-menu]") ??
        e.target.closest?.("label")?.querySelector("[data-binding-target]");
      if (!slider) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "click") return;
      if (slider.dataset.bindingMenu) {
        const choices = menuTargets(slider.dataset.bindingMenu, slider.dataset.bindingSlot ?? slider.value, slider.selectedOptions?.[0]?.text, slider.dataset.bindingCustom);
        manager.open(choices[0], "menu", { x: e.clientX, y: e.clientY });
        manager.edit({ choices, menuLabel: [bindingMenuNames[slider.dataset.bindingMenu], slider.dataset.bindingSlot].filter(Boolean).join(" ") });
        return;
      }
      const trigger = slider.dataset.bindingTarget.startsWith("recall:");
      const onOff = slider.type === "checkbox" || slider.getAttribute("role") === "switch";
      manager.open({ id: slider.dataset.bindingTarget, label: slider.dataset.bindingLabel || midiSettingBindings[slider.dataset.bindingTarget]?.label || slider.getAttribute("aria-label"),
        min: Number(slider.getAttribute("aria-valuemin")), max: trigger || onOff ? 1 : Number(slider.getAttribute("aria-valuemax")),
        step: trigger || onOff ? 1 : Number(slider.dataset.bindingStep) }, "menu", { x: e.clientX, y: e.clientY });
    };
    const consumed = new Set();
    const key = e => {
      if (isKeyboardSwitchKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.type === "keydown" && !e.repeat) manager.setKeyboardPlays(!manager.keyboardPlays);
        return;
      }
      // Ctrl, not Shift, puts MIDI faders into fine adjustment: Shift latches
      // notes and plays commands, and must not change a controller's response.
      manager.setFine(e.ctrlKey);
      const release = () => manager.input({ source: { type: "Key", code: e.code }, value: 0 });
      // A fresh press of a key still marked as held means its keyup was lost
      // (for example to a native menu): end that gesture, then take this press.
      if (e.type === "keydown" && !e.repeat && consumed.delete(e.code)) release();
      if (e.type === "keyup") {
        if (!consumed.delete(e.code)) return;
        release();
      } else if (!consumed.has(e.code)) {
        if (!manager.draft && !manager.bindings.length) return;
        if (e.key === "Escape" && manager.draft) manager.cancel();
        else {
          if (e.repeat || e.isComposing || e.metaKey || e.ctrlKey || e.altKey ||
              ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
          // Shift+Backspace stays PANIC whatever Backspace is bound to.
          if (e.code === "Backspace" && e.shiftKey && manager.draft?.phase !== "listen") return;
          if (manager.draft?.phase !== "listen") {
            // Menus follow the canvas rule: a clicked menu leaves keys to bindings.
            if (isTextEntryElement(e.target) || e.target.closest?.("dialog")) return;
            const control = e.target.closest?.('input,button,[role="slider"]');
            if (control?.matches('[role="slider"]') && e.key === "Escape") return;
            // The same rule as the canvas: a clicked control leaves these keys to bindings.
            if (controlKeepsKey(e)) return;
          }
          if (!manager.input({ source: { type: "Key", code: e.code }, value: 1 })) return;
        }
        consumed.add(e.code);
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    trackFocusOrigin();
    const clear = () => { consumed.clear(); manager.releaseKeys(); manager.setFine(false); };
    window.addEventListener("blur", clear);
    for (const type of ["pointerdown", "click", "contextmenu"]) window.addEventListener(type, open, true);
    for (const type of ["keydown", "keyup"]) window.addEventListener(type, key, true);
    return () => {
      window.removeEventListener("blur", clear);
      for (const type of ["pointerdown", "click", "contextmenu"]) window.removeEventListener(type, open, true);
      for (const type of ["keydown", "keyup"]) window.removeEventListener(type, key, true);
    };
  }, [manager]);
  // Ports seen connected, so a port that goes away ends its held gestures.
  const connectedPorts = useRef(new Set());
  useEffect(() => {
    const connected = new Set([...(midi?.inputs?.values() ?? [])]
      .filter(port => port.state !== "disconnected").map(port => port.id));
    for (const id of connectedPorts.current) if (!connected.has(id)) manager.releasePort(id);
    connectedPorts.current = connected;
  }, [manager, midi, midiTick]);
  useEffect(() => {
    const subscriptions = new Map();
    const sync = () => {
      for (const port of midi?.inputs?.values() ?? []) {
        const needed = manager.draft?.phase === "listen" || manager.bindings.some(b => manager.sourcePort(b.source) === port.id);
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
