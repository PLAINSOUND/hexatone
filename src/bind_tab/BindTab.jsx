import { beginNameEdit } from "../shared/ui/text-entry.js";
import { layerSwitches } from "../shared/audio/layer-switches.js";
import { masterVolume, masterMute } from "../shared/audio/master-output.js";
import { midiSettingBindings } from "../shared/input/midi-setting-bindings.js";
import { releaseControls } from "../shared/audio/supercollider-release-controls.js";
import { bindingLabel, canvasControls, transportButtons } from "../shared/input/workspace-bindings.js";
import { Fragment } from "preact";
import { DSF_AMOUNT_ROUTES } from "../shared/audio/dsf/modulation.js";
import { FLUID_VOLUME_KEY, OSC_LAYER_KEYS } from "../shared/audio/sound-mixer.js";
import { REVERB_KEY } from "../shared/audio/fluidsynth/reverb.js";
import { useRef, useState } from "preact/hooks";
import { BINDINGS_LIBRARY, builtinKeybindings, computerKeyboard, isSwitchBinding, describeSource } from "../shared/input/keybindings.js";
import { downloadJson, importLibraryFiles, libraryExportFile } from "../shared/persistence/library-io.js";
import { useBindingChanges } from "../shared/input/use-binding-changes.js";
import { orderLibrary } from "../shared/persistence/library-order.js";
import LibraryOrderControls, { useLibraryOrder } from "../shared/ui/library-order-controls.jsx";
import { ClearAllButton, ExportAllButton, ExportButton, LibraryMessage, useLibraryMessage } from "../shared/ui/library-actions.jsx";

// Destination order follows the fieldsets and their visible controls.
const destinations = {
  CANVAS: [computerKeyboard, ...Object.keys(canvasControls).map(key => "recall:canvas:" + key), "recall:modulation"],
  HEXATONE: ["recall:tuning:builtin", "recall:step:builtin", "recall:tuning:user", "recall:step:user"],
  SEQUENCER: ["sequencer:snap", "recall:position", ...Object.keys(transportButtons).map(key => "recall:transport:" + key), "transport:speed", "transport:pitch"],
  MIDI: ["recall:filter:degree", "recall:filter:lumatone", "recall:filter:hakenaudio", ...Object.keys(midiSettingBindings)],
  SOUNDS: [masterVolume, masterMute, "recall:builtin", "recall:user", "recall:step:sound", "output_dsf", ...["volume", "iso226", "attack", "decay", "sustain", "release",
    "partials", "timbre", "timbrePeakOffset", "timbreAttack", "timbreDecay", "timbreSustainOffset", "timbreRelease",
    ...DSF_AMOUNT_ROUTES.map(route => route.control), "pressureToVolume", "pressureToTimbre", "timbreLag", "releaseAmount", "releaseSpeed", "releaseDuration", "expressionY"].map(key => "dsf_" + key),
    "output_sample", "select:instrument", "synth_volume", "output_fluidsynth", "select:fluid-program", FLUID_VOLUME_KEY, REVERB_KEY,
    "output_osc", ...OSC_LAYER_KEYS, ...layerSwitches, "osc_brightness", ...Object.keys(releaseControls)],
};

function UserKeybindings({ manager }) {
  const files = useRef(null);
  // One message line: errors, and the report after an import.
  const [message, setMessage, setError] = useLibraryMessage();
  const [editing, setEditing] = useState(false);
  const [orderMode] = useLibraryOrder("bindings");
  const { name, description } = manager.metadata;
  const attempt = action => {
    try { action(); setError(""); }
    catch (err) { setError(err.message); }
  };
  const open = async event => {
    const input = event.currentTarget;
    const selection = Array.from(input.files);
    input.value = "";
    // Import adds to the library and leaves the active set as it is.
    try {
      const result = await importLibraryFiles(selection, manager.presets, BINDINGS_LIBRARY);
      if (result.added.length) manager.setPresets(result.library);
      setMessage(result.report);
    } catch (err) { setError(err.message); }
  };
  const save = copy => attempt(() => manager.savePreset(name, copy));
  // Export writes a saved set. Unsaved changes are saved first; a built-in
  // set is saved as a copy, since built-ins cannot be overwritten.
  const exportPreset = preset => downloadJson(libraryExportFile(BINDINGS_LIBRARY.kind,
    BINDINGS_LIBRARY.toFile(preset), preset.name));
  const exportSaved = () => attempt(() => exportPreset({ name, description, keyboardPlays: manager.keyboardPlays, bindings: manager.bindings }));
  const saveAndExport = () => attempt(() => {
    const saved = manager.savePreset(name, manager.builtin);
    if (saved) exportPreset(saved);
  });
  return <><fieldset><legend><b>Built-in & User Keybindings</b></legend>
    <input type="file" hidden multiple accept=".json,application/json" ref={files} onChange={open} />
    <div class="preset-actions preset-actions--library preset-actions--library-import">
      <button type="button" class="preset-action-btn" onClick={() => files.current.click()}>Open File(s)...</button>
      {manager.builtin && manager.selected === "HEXATONE" && <a class="preset-action-btn"
        href={import.meta.env.BASE_URL + "controllers/launch-control-xl-3/HEXATONE.syx"}
        download="HEXATONE.syx">Download XL3 layout (.syx)</a>}
      <ClearAllButton count={manager.presets.length} question="Clear all user keybindings?"
        onClear={() => attempt(() => manager.clearPresets())} />
    </div>
    <div class="preset-selector-row user-sounds-selector-row">
      <select aria-label="User keybindings" value={manager.selected ? (manager.builtin ? "builtin:" : "user:") + manager.selected : ""}
        onChange={e => { const id = e.currentTarget.value; attempt(() => manager.selectPreset(id.slice(id.indexOf(":") + 1), id.startsWith("builtin:"))); }}>
        <option value="" disabled hidden>Choose keybindings…</option>
        <optgroup label="Built-in">{builtinKeybindings.map(p => <option key={p.name} value={"builtin:" + p.name}>{p.menuLabel ?? p.name}</option>)}</optgroup>
        {!!manager.presets.length && <optgroup label="User">{orderLibrary(manager.presets, orderMode).map(p => p.name)
          .map(n => <option key={n} value={"user:" + n}>{n}</option>)}</optgroup>}
      </select>
      <button type="button" class="preset-refresh-btn" disabled={!manager.selected} aria-label="Reload saved keybindings"
        onClick={() => attempt(() => manager.selectPreset(manager.selected, manager.builtin))}><span class="preset-refresh-glyph">⟳</span></button>
      {!!manager.presets.length && <LibraryOrderControls id="bindings" label="User keybindings" records={manager.presets}
        selectedName={manager.builtin ? "" : manager.selected} onReorder={next => attempt(() => manager.setPresets(next))} />}
      {manager.selected && !manager.builtin && <button type="button" class="delete-btn preset-utility-btn"
        onClick={() => attempt(() => manager.deletePreset())}>Delete</button>}
    </div>
    <div class="settings-form__action-row settings-form__action-row--top">
      <span class="settings-form__action-group settings-form__action-group--wrap">
        <button type="button" class="preset-action-btn" disabled={!name.trim() || manager.builtin} onClick={() => save(false)}>Save</button>
        <button type="button" class="preset-action-btn" disabled={!name.trim()} onClick={() => save(true)}>Save as copy</button>
      </span>
      <span class="settings-form__action-group">
        <ExportAllButton library={BINDINGS_LIBRARY} records={orderLibrary(manager.presets, orderMode)}
          name="user-keybindings" onReport={setMessage} />
        <ExportButton dirty={manager.dirty} disabled={!name.trim()} onExport={exportSaved} onSaveAndExport={saveAndExport} />
      </span>
    </div>
    <LibraryMessage message={message} />
    <label class="settings-form__checkbox-row settings-form__checkbox-row--md"
      title="On: note keys, Space and the built-in commands play the canvas. Off: the computer keyboard is left to your own keybindings and the page. F8 switches it at any time.">
      <input type="checkbox" data-binding-target={computerKeyboard} data-binding-label="Computer Keyboard Plays Canvas"
        checked={manager.keyboardPlays} onChange={e => attempt(() => manager.setKeyboardPlays(e.currentTarget.checked))} />
      Computer Keyboard Plays Canvas
    </label>
  </fieldset>
  <fieldset><legend><b>Name and Description</b></legend>
    <label><input type="text" aria-label="Keybinding preset name" placeholder="Built-in & User Keybindings"
      value={manager.dirty && !editing ? name + " *" : name} onFocus={e => beginNameEdit(e.currentTarget, name, setEditing)} onBlur={() => setEditing(false)}
      onInput={e => attempt(() => manager.editMetadata({ name: e.currentTarget.value }))} /></label>
    <label><textarea rows={Math.min(10, Math.max(2, description.split("\n").length))} aria-label="Keybinding preset description" value={description}
      onInput={e => attempt(() => manager.editMetadata({ description: e.currentTarget.value }))} /></label>
  </fieldset></>;
}

export default function BindTab({ manager, midi }) {
  useBindingChanges(manager);
  return <><UserKeybindings manager={manager} /><fieldset><legend><b>Keybindings</b></legend>
    {!manager.bindings.length && <p class="settings-form__intro-copy">Right-click or Option-click a canvas control, tuning menu, User Sounds menu, transport control, engine checkbox, or sound fader to assign a MIDI control or keyboard key.</p>}
    {Object.entries(destinations).map(([tab, order]) => {
      const rank = ({ target }) => order.findIndex(id => target.id === id || target.id.startsWith(id + ":"));
      const rows = manager.bindings.filter(b => rank(b) >= 0).sort((a, b) => rank(a) - rank(b) ||
        a.target.label.localeCompare(b.target.label, undefined, { numeric: true }) || describeSource(a.source).localeCompare(describeSource(b.source)));
      return rows.length > 0 && <Fragment key={tab}><h4 class="keybinding-tab-heading">{tab}</h4>
      {rows.map(binding => {
      const { target, source, mode, low, high } = binding;
      const label = bindingLabel(target);
      const edit = () => manager.open(target, "edit", undefined, binding);
      // The whole row opens Edit; × removes. Keeps width for the names.
      return <div class="keybinding-list-row" key={JSON.stringify([target.id, source])} role="button" tabIndex={0}
        aria-label={`Edit ${label}`} title="Edit this keybinding" onClick={edit}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); edit(); } }}>
      <span>{label}</span>
      <div>{describeSource(source)}{source.port && !midi?.inputs?.has(source.port) ? " (disconnected)" : ""}</div>
      <div>{mode === "recall" ? "Trigger" : isSwitchBinding(target.id) ? "Off ↔ On" : `${mode} · ${low} → ${high}`}</div>
      <button type="button" class="keybinding-list-remove" aria-label={`Remove ${label}`} title="Remove this keybinding"
        onClick={e => { e.stopPropagation(); manager.remove(binding); }}>×</button>
    </div>; })}</Fragment>; })}
  </fieldset></>;
}
