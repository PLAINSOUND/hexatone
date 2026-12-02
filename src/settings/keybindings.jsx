import { usesSoftPickup } from "../input/keybinding-router.js";
import { layerSwitches } from "../audio/layer-switches.js";
import { masterVolume, masterMute } from "../audio/master-output.js";
import { midiSettingBindings } from "../input/midi-setting-bindings.js";
import { releaseControls } from "../audio/supercollider-release-controls.js";
import { bindingLabel, canvasControls, transportButtons } from "../input/workspace-bindings.js";
import { Fragment } from "preact";
import { DSF_AMOUNT_ROUTES } from "../dsf_synth/modulation.js";
import { FLUID_VOLUME_KEY, OSC_LAYER_KEYS } from "../audio/sound-mixer.js";
import { REVERB_KEY } from "../fluidsynth_synth/reverb.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { exportFilename } from "../persistence/export-filename.js";
import { builtinKeybindings, isSwitchBinding, describeSource } from "../input/keybindings.js";

function useChanges(manager) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh(n => n + 1);
    manager.changes.addEventListener("change", update);
    update();
    return () => manager.changes.removeEventListener("change", update);
  }, [manager]);
}

// A scoped variable also reaches controls mounted after the binding is recalled.
export function BoundControlColors({ manager }) {
  useChanges(manager);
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

// Destination order follows the fieldsets and their visible controls.
const destinations = {
  CANVAS: [...Object.keys(canvasControls).map(key => "recall:canvas:" + key), "recall:modulation"],
  HEXATONE: ["recall:tuning:builtin", "recall:step:builtin", "recall:tuning:user", "recall:step:user"],
  SEQUENCER: ["sequencer:snap", "recall:position", ...Object.keys(transportButtons).map(key => "recall:transport:" + key), "transport:speed", "transport:pitch"],
  MIDI: ["recall:filter:lumatone", "recall:filter:hakenaudio", ...Object.keys(midiSettingBindings)],
  SOUNDS: [masterVolume, masterMute, "recall:builtin", "recall:user", "recall:step:sound", "output_dsf", ...["volume", "iso226", "attack", "decay", "sustain", "release",
    "partials", "timbre", "timbrePeakOffset", "timbreAttack", "timbreDecay", "timbreSustainOffset", "timbreRelease",
    ...DSF_AMOUNT_ROUTES.map(route => route.control), "pressureZ", "expressionY"].map(key => "dsf_" + key),
    "output_sample", "select:instrument", "synth_volume", "output_fluidsynth", "select:fluid-program", FLUID_VOLUME_KEY, REVERB_KEY,
    "output_osc", ...OSC_LAYER_KEYS, ...layerSwitches, "osc_brightness", ...Object.keys(releaseControls)],
};

function UserKeybindings({ manager }) {
  const files = useRef(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const { name, description } = manager.metadata;
  const attempt = action => {
    try { action(); setError(""); }
    catch (err) { setError(err.message); }
  };
  const open = async event => {
    const input = event.currentTarget;
    const selection = Array.from(input.files);
    input.value = "";
    try {
      const records = await Promise.all(selection.map(async file => JSON.parse(await file.text())));
      manager.importPresets(records);
      setError("");
    } catch (err) { setError(err.message); }
  };
  const save = copy => attempt(() => manager.savePreset(name, copy));
  return <><fieldset><legend><b>User Keybindings</b></legend>
    <input type="file" hidden multiple accept=".json,application/json" ref={files} onChange={open} />
    <div class="preset-actions preset-actions--library preset-actions--library-import">
      <button type="button" class="preset-action-btn" onClick={() => files.current.click()}>Open File(s)...</button>
    </div>
    <div class="preset-selector-row user-sounds-selector-row">
      <select aria-label="User keybindings" value={manager.selected ? (manager.builtin ? "builtin:" : "user:") + manager.selected : ""}
        onChange={e => { const id = e.currentTarget.value; attempt(() => manager.selectPreset(id.slice(id.indexOf(":") + 1), id.startsWith("builtin:"))); }}>
        <option value="" disabled hidden>Choose keybindings…</option>
        <optgroup label="Built-in">{builtinKeybindings.map(p => <option key={p.name} value={"builtin:" + p.name}>{p.menuLabel ?? p.name}</option>)}</optgroup>
        {!!manager.presets.length && <optgroup label="User">{manager.presets.map(p => p.name).sort((a, b) => a.localeCompare(b))
          .map(n => <option key={n} value={"user:" + n}>{n}</option>)}</optgroup>}
      </select>
      <button type="button" class="preset-refresh-btn" disabled={!manager.selected} aria-label="Reload saved keybindings"
        onClick={() => attempt(() => manager.selectPreset(manager.selected, manager.builtin))}><span class="preset-refresh-glyph">⟳</span></button>
      {manager.selected && !manager.builtin && <button type="button" class="delete-btn preset-utility-btn"
        onClick={() => attempt(() => manager.deletePreset())}>Delete</button>}
    </div>
    <div class="settings-form__action-row settings-form__action-row--top">
      <span class="settings-form__action-group settings-form__action-group--wrap">
        <button type="button" class="preset-action-btn" disabled={!name.trim() || manager.builtin} onClick={() => save(false)}>Save</button>
        <button type="button" class="preset-action-btn" disabled={!name.trim()} onClick={() => save(true)}>Save as copy</button>
      </span>
      <button type="button" class="preset-utility-btn settings-form__utility-btn--export" disabled={!name.trim()}
        onClick={() => attempt(() => {
          const record = { name, description, bindings: manager.bindings };
          const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: "application/json" }));
          const link = document.createElement("a"); link.href = url;
          link.download = exportFilename(name, "keybindings") + ".json"; link.click();
          setTimeout(() => URL.revokeObjectURL(url), 0);
        })}>Export .json</button>
    </div>
    {error && <p class="preset-error" role="alert">{error}</p>}
  </fieldset>
  <fieldset><legend><b>Name and Description</b></legend>
    <label><input type="text" aria-label="Keybinding preset name" placeholder="User Keybindings"
      value={manager.dirty && !editing ? name + " *" : name} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
      onInput={e => attempt(() => manager.editMetadata({ name: e.currentTarget.value }))} /></label>
    <label><textarea rows={Math.min(10, Math.max(2, description.split("\n").length))} aria-label="Keybinding preset description" value={description}
      onInput={e => attempt(() => manager.editMetadata({ description: e.currentTarget.value }))} /></label>
  </fieldset></>;
}

export function KeybindingList({ manager, midi }) {
  useChanges(manager);
  return <><UserKeybindings manager={manager} /><fieldset><legend><b>Keybindings</b></legend>
    {!manager.bindings.length && <p class="settings-form__intro-copy">Right-click or Option-click a canvas control, tuning menu, User Sounds menu, transport control, engine checkbox, or sound fader to assign a MIDI control or keyboard key.</p>}
    {Object.entries(destinations).map(([tab, order]) => {
      const rank = ({ target }) => order.findIndex(id => target.id === id || target.id.startsWith(id + ":"));
      const rows = manager.bindings.filter(b => rank(b) >= 0).sort((a, b) => rank(a) - rank(b) ||
        a.target.label.localeCompare(b.target.label, undefined, { numeric: true }) || describeSource(a.source).localeCompare(describeSource(b.source)));
      return rows.length > 0 && <Fragment key={tab}><h4 class="keybinding-tab-heading">{tab}</h4>
      {rows.map(binding => {
      const { target, source, mode, low, high } = binding;
      return <div class="keybinding-list-row" key={JSON.stringify([target.id, source])}>
      <span>{bindingLabel(target)}</span>
      <div>{describeSource(source)}{source.port && !midi?.inputs?.has(source.port) ? " (disconnected)" : ""}</div>
      <div>{mode === "recall" ? "Trigger" : isSwitchBinding(target.id) ? "Off ↔ On" : `${mode} · ${low} → ${high}`}</div>
      <div class="keybinding-list-actions">
        <button type="button" onClick={() => manager.open(target, "edit", undefined, binding)}>Edit</button>
        <button type="button" onClick={() => manager.remove(binding)}>Remove</button>
      </div>
    </div>; })}</Fragment>; })}
  </fieldset></>;
}

export function KeybindingDialog({ manager, midi }) {
  useChanges(manager);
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
      <button type="button" onClick={listen}>Listen again</button>
      {mode !== "recall" && !isSwitchBinding(target.id) && <>
      <label>Mapping <select value={mode} onChange={e => manager.edit({ mode: e.currentTarget.value })}>
        <option value="linear">Linear</option><option value="reverse">Reverse</option><option value="toggle">Toggle endpoints</option>
      </select></label>
      {source.type === "CC" && mode !== "toggle" && <p class="settings-form__intro-copy">{target.id === masterVolume ? "Hold SHIFT for 0.1 dB steps." : "Hold SHIFT while moving for fine adjustment."}</p>}
      {[["From", "low", low], ["To", "high", high]].map(([label, field, value]) =>
        <label key={field}>{label} <input required type="text" inputMode="decimal" name={field}
          defaultValue={value} onInput={e => e.currentTarget.setCustomValidity("")}
          onBlur={e => commitEndpoint(e.currentTarget)}
          onKeyDown={e => {
            if (e.key !== "Enter" || e.isComposing) return;
            e.preventDefault();
            if (!commitEndpoint(e.currentTarget)) e.currentTarget.reportValidity();
          }} /></label>)}
      {source.type === "CC" && mode !== "toggle" && <label class="keybinding-pickup"
        title="After fine adjustment, wait until the controller reaches the adjusted value.">
        <input type="checkbox" checked={usesSoftPickup(draft)}
          onChange={e => manager.edit({ softPickup: e.currentTarget.checked })} /> Soft pickup
      </label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div class="preset-actions">
        <button type="submit">Confirm</button>
        <button type="button" onClick={() => manager.cancel()}>Cancel</button>
        {draft.original && <button type="button" class="delete-btn preset-utility-btn"
          onClick={() => manager.remove(draft.original)}>Delete</button>}
      </div>
    </form>}
    {phase === "listen" && <button type="button" onClick={() => manager.cancel()}>Cancel</button>}
  </dialog>;
}
