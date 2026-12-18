import { usesSoftPickup } from "./keybinding-router.js";
import { masterVolume } from "../audio/master-output.js";
import { bindingLabel } from "./workspace-bindings.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { builtinKeyConflict, isSwitchBinding, describeSource, sustainPedalOverrideWarning } from "./keybindings.js";
import { useBindingChanges } from "./use-binding-changes.js";

// A scoped variable also reaches controls mounted after the binding is recalled.
export function BoundControlColors({ manager }) {
  useBindingChanges(manager);
  const bindings = manager.bindings;
  const css = useMemo(() => {
    const targets = new Set(bindings.map(binding => binding.target.id));
    const selectors = Array.from(targets, id => {
      // Preset names may contain quotes, backslashes, or other CSS punctuation.
      const escaped = id.replace(/[^a-zA-Z0-9_-]/gu, char => "\\" + char.codePointAt(0).toString(16) + " ");
      return '[data-binding-target="' + escaped + '"]';
    });
    return selectors.length ? selectors.join(",") + "{--bound-control-color:#198444;--bound-control-hover:#20bd59}" : "";
  }, [bindings]);
  return css ? <style>{css}</style> : null;
}

export function KeybindingDialog({ manager, midi }) {
  useBindingChanges(manager);
  const draft = manager.draft;
  const ref = useRef(null);
  const [error, setError] = useState("");
  const open = !!draft;
  useEffect(() => {
    if (!open) return;
    const dialog = ref.current;
    dialog.showModal();
    setError("");
    return () => dialog.close();
  }, [open]);
  if (!draft) return null;
  const { phase, target, source, mode, low, high } = draft;
  const listen = () => manager.edit({ phase: "listen" });
  const commitEndpoint = input => {
    const text = input.value.trim().replace(",", ".");
    const value = Number(text);
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
        !Number.isFinite(value) || value < target.min || value > target.max) {
      input.setCustomValidity(`Enter a number from ${target.min} to ${target.max}.`);
      return false;
    }
    input.setCustomValidity("");
    input.value = String(value);
    if (manager.draft[input.name] !== value) manager.edit({ [input.name]: value });
    return true;
  };
  const confirm = e => {
    e.preventDefault();
    for (const input of e.currentTarget.querySelectorAll("input[name]")) {
      if (!commitEndpoint(input)) {
        input.reportValidity();
        return;
      }
    }
    try { manager.confirm(); }
    catch { setError("Could not save the binding in this browser."); }
  };
  const position = phase === "menu" && draft.position ? {
    "--anchor-x": `${draft.position.x}px`, "--anchor-y": `${draft.position.y}px`,
  } : undefined;
  const title = draft.menuLabel && phase === "menu" ? draft.menuLabel : bindingLabel(target);
  const overridesPedal = phase === "edit" && manager.overridesSustainPedal?.(target, source);
  return <dialog style={position} ref={ref} class={`keybinding-dialog${position ? " keybinding-dialog--anchored" : ""}`} onKeyDown={e => e.stopPropagation()} aria-label={`Keybinding for ${title}`}
    onCancel={e => { e.preventDefault(); manager.cancel(); }}>
    <strong>{title}</strong>
    {phase === "menu" && <div class="keybinding-menu-actions">
      {draft.choices ? draft.choices.map(choice =>
        <button key={choice.id} type="button" onClick={() => manager.edit({ target: choice, phase: "listen" })}>{choice.label}</button>
      ) : <button type="button" onClick={listen}>Listen for keybinding...</button>}
      {manager.bindings.filter(b => draft.choices ? draft.choices.some(choice => choice.id === b.target.id) : b.target.id === target.id).map(binding =>
        <button key={JSON.stringify([binding.target.id, binding.source])} type="button" onClick={() => manager.open(binding.target, "edit", undefined, binding)}>
          Edit {describeSource(binding.source)}
        </button>)}
      <button type="button" class="keybinding-menu-cancel" onClick={() => manager.cancel()}>Cancel</button>
    </div>}
    {phase === "listen" && <p role="status">{midi?.inputs?.size ? "Move a MIDI control or press a keyboard key." : "Press a keyboard key. For MIDI, enable Web MIDI and connect an input."}</p>}
    {phase === "edit" && <form onSubmit={confirm}>
      <p>{describeSource(source)}</p>
      {builtinKeyConflict(source, manager.keyboardPlays) && <p class="settings-form__helper-text" role="note">{builtinKeyConflict(source, manager.keyboardPlays)}</p>}
      {overridesPedal && <p class="settings-form__helper-text" role="alert">{sustainPedalOverrideWarning}</p>}
      <button type="button" onClick={listen}>Listen again</button>
      {mode !== "recall" && !isSwitchBinding(target.id) && <>
      <label>Mapping <select value={mode} onChange={e => manager.edit({ mode: e.currentTarget.value })}>
        <option value="linear">Linear</option><option value="reverse">Reverse</option><option value="toggle">Toggle endpoints</option>
      </select></label>
      {source.type === "CC" && mode !== "toggle" && <p class="settings-form__intro-copy">{target.id === masterVolume ? "Hold Ctrl for 0.1 dB steps." : "Hold Ctrl while moving for fine adjustment."}</p>}
      {[["From", "low", low], ["To", "high", high]].map(([label, field, value]) =>
        <label key={field}>{label} <input required type="text" inputMode="decimal" name={field}
          defaultValue={value} onInput={e => e.currentTarget.setCustomValidity("")}
          onBlur={e => commitEndpoint(e.currentTarget)}
          onKeyDown={e => {
            if (e.key !== "Enter" || e.isComposing) return;
            e.preventDefault();
            if (commitEndpoint(e.currentTarget)) e.currentTarget.blur();
            else e.currentTarget.reportValidity();
          }} /></label>)}
      {source.type === "CC" && mode !== "toggle" && <label class="keybinding-pickup"
        title="After fine adjustment, wait until the controller reaches the adjusted value.">
        <input type="checkbox" checked={usesSoftPickup(draft)}
          onChange={e => manager.edit({ softPickup: e.currentTarget.checked })} /> Soft pickup
      </label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div class="preset-actions">
        <button type="submit">{overridesPedal ? "Yes, override the pedal" : "Confirm"}</button>
        <button type="button" onClick={() => manager.cancel()}>Cancel</button>
        {draft.original && <button type="button" class="delete-btn preset-utility-btn"
          onClick={() => manager.remove(draft.original)}>Delete</button>}
      </div>
    </form>}
    {phase === "listen" && <button type="button" onClick={() => manager.cancel()}>Cancel</button>}
  </dialog>;
}
