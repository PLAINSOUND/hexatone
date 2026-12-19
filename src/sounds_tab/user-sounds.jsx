import FloatingSave, { useFloatingSave, usePrimarySaveRow } from "../shared/ui/floating-save.jsx";
import { beginNameEdit } from "../shared/ui/text-entry.js";
import { countAudioTestEvent } from "../shared/audio/runtime-diagnostics.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { BUILTIN_USER_SOUNDS, defaultSound, defaultSelection, findSound, normalizeUserSound, restoreSelection, storeSoundSelection, subscribeUserSounds, availableUserSoundName, captureUserSound, loadUserSounds, saveUserSounds, SOUND_LIBRARY, sameSoundSettings, userSoundHasChanges } from "../shared/persistence/user-sounds.js";
import { orderLibrary } from "../shared/persistence/library-order.js";
import LibraryOrderControls, { useLibraryOrder } from "../shared/ui/library-order-controls.jsx";
import { downloadJson, importLibraryFiles, libraryExportFile } from "../shared/persistence/library-io.js";
import { ClearAllButton, ExportAllButton, ExportButton, LibraryMessage, useLibraryMessage } from "../shared/ui/library-actions.jsx";
import { peekFluidSynthEngine, subscribeFluidSynthEngine } from "../shared/audio/fluidsynth/index.js";
import { fluidSynthDeclined } from "../shared/persistence/io-reload-policy.js";
import { useSoundRecallState } from "../shared/audio/use-sound-session.js";

// One line naming the SoundFont a sound uses when it is not playing it:
// FluidSynth turned off, or the bank not in this browser.
function SoundfontNote({ sound, fluidOn, soundRecall }) {
  const state = useSoundRecallState(soundRecall);
  let record;
  try { record = sound && normalizeUserSound(sound); } catch { record = null; }
  const reference = record?.soundfont;
  if (!record?.settings.output_fluidsynth || !reference?.name) return null;
  const names = reference.fallback?.name ? `${reference.name} or ${reference.fallback.name}` : reference.name;
  const text = !fluidOn || fluidSynthDeclined() ? `Uses SoundFont ${names}; FluidSynth is off.`
    : state?.phase === "missing" ? `Uses SoundFont ${names}, not loaded in this browser.` : "";
  return text ? <p class="settings-form__feedback" role="status">{text}</p> : null;
}

function SoundName({ name, onInput, selectedSound, capture, soundSession, workingSoundChanges, visible, onDirtyChange }) {
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const lastDirty = useRef(false);
  useLayoutEffect(() => {
    if (!visible) return;
    let frame = null;
    const check = () => {
      frame = null;
      countAudioTestEvent("soundDirtyChecks");
      const next = !!selectedSound && (!name.trim() || userSoundHasChanges(capture(), selectedSound));
      if (next === lastDirty.current) return;
      lastDirty.current = next;
      countAudioTestEvent("soundDirtyTransitions");
      setDirty(next);
      onDirtyChange?.(next);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(check);
    };
    check();
    const unsubscribe = subscribeFluidSynthEngine((_engine, reason) => {
      if (reason !== "cache") schedule();
    });
    soundSession?.changes?.addEventListener("change", schedule);
    workingSoundChanges?.addEventListener("change", schedule);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      unsubscribe();
      soundSession?.changes?.removeEventListener("change", schedule);
      workingSoundChanges?.removeEventListener("change", schedule);
    };
  }, [visible, capture, name, selectedSound, workingSoundChanges, soundSession, onDirtyChange]);
  return <><label>
    <input type="text" aria-label="Sound name" placeholder="User Sound"
      aria-describedby={dirty ? "user-sound-unsaved" : undefined}
      autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      value={dirty && name && !editing ? name + " *" : name}
      onFocus={e => beginNameEdit(e.currentTarget, name, setEditing)} onBlur={() => setEditing(false)} onInput={onInput} />
  </label>
  {dirty && <span hidden id="user-sound-unsaved" aria-label="Unsaved sound changes">Unsaved sound changes</span>}
  </>;
}

const EDITED_VALUE = "edited:";

export default function UserSounds({ settings, onApply, workingSoundChanges, soundSession, soundRecall, nameVisible = true, preferences, children }) {
  const [sounds, setSounds] = useState(loadUserSounds);
  useEffect(() => subscribeUserSounds(() => setSounds(loadUserSounds())), []);
  const [{ selection: selected, name, description }, setSelection] = useState(() => restoreSelection(sounds));
  const updateSelection = (selection, name, description) => {
    const next = { selection, name, description };
    setSelection(next);
    storeSoundSelection(next);
  };
  useEffect(() => {
    if (!soundRecall) return;
    const update = () => {
      const selection = soundRecall.selection;
      // A headless recall can see user sounds imported since this view mounted.
      setSounds(previous => findSound(selection.selection, previous) ? previous : loadUserSounds());
      setSelection(selection);
    };
    soundRecall.selectionChanges.addEventListener("change", update);
    soundRecall.selectionChanges.addEventListener("saved", update);
    return () => {
      soundRecall.selectionChanges.removeEventListener("change", update);
      soundRecall.selectionChanges.removeEventListener("saved", update);
    };
  }, [soundRecall]);
  // One message line: errors, and the report after an import.
  const [message, setMessage, setError] = useLibraryMessage();
  const fileInput = useRef(null);
  const pickerRef = useRef(null);
  const attempt = action => {
    try {
      action();
      setError("");
      return true;
    } catch (error) {
      setError(error.message);
      return false;
    }
  };
  const selectedSound = findSound(selected, sounds);
  const [orderMode] = useLibraryOrder("sounds");
  // Ignore App updates outside the saved sound (for example MIDI routing).
  const soundSettingsRef = useRef(settings);
  if (!sameSoundSettings(soundSettingsRef.current, settings)) soundSettingsRef.current = settings;
  const soundSettings = soundSettingsRef.current;
  const capture = useCallback(() => captureUserSound(name, soundSession?.settings(soundSettings) ?? soundSettings, {
    id: selectedSound?.id, engine: peekFluidSynthEngine(), description, mixer: soundSession?.mixerValues?.(),
    referenceSoundfont: selectedSound?.soundfont, bankMix: soundRecall?.bankMix,
  }), [name, description, soundSettings, selectedSound, soundSession, soundRecall]);
  const recall = value => {
    const record = findSound(value, sounds);
    return record && attempt(() => {
      if (soundRecall) soundRecall.recall(record);
      else {
        onApply(record);
        updateSelection(value, record.name, record.description);
      }
    });
  };
  // Returns the saved record; throws when the name is taken.
  const saveRecord = copy => {
    if (!copy && selected.startsWith("builtin:")) return null;
    let record = capture();
    if (copy) {
      record = { ...record, id: undefined, name: availableUserSoundName(record.name, sounds) };
    }
    const original = copy ? null : sounds.find(sound => `user:${sound.name}` === selected);
    // A built-in's name is saved with a number, as import does; a sound that has one keeps it.
    if (!copy && record.name !== original?.name && SOUND_LIBRARY.reserved(record.name)) {
      record = { ...record, name: availableUserSoundName(record.name, sounds.filter(sound => sound !== original)) };
    }
    if (!copy && sounds.some(sound => sound !== original && sound.name === record.name)) {
      throw new Error("A sound with this name already exists. Choose another name or use Save as copy.");
    }
    const next = original
      ? sounds.map(sound => sound === original ? record : sound)
      : [...sounds, record];
    setSounds(saveUserSounds(next));
    updateSelection(`user:${record.name}`, record.name, record.description);
    return record;
  };
  const save = copy => attempt(() => saveRecord(copy));
  const [primaryVisible, setPrimaryVisible] = useState(true);
  const primarySaveRowRef = usePrimarySaveRow(true, setPrimaryVisible);
  const builtin = selected.startsWith("builtin:");
  const saveLatest = useFloatingSave(() => save(builtin));
  // Export writes a saved sound. Unsaved changes are saved first; a built-in
  // sound is saved as a copy, since built-ins cannot be overwritten.
  const exportSound = record => downloadJson(libraryExportFile(SOUND_LIBRARY.kind,
    SOUND_LIBRARY.toFile(record), record.name));
  const exportSaved = () => attempt(() => exportSound(selectedSound ?? capture()));
  const saveAndExport = () => attempt(() => {
    const record = saveRecord(selected.startsWith("builtin:"));
    if (record) exportSound(record);
  });
  // While the sound has unsaved edits, the menu shows a hidden "Name *" entry,
  // so choosing the sound itself is a change and reloads it.
  const [edited, setEdited] = useState(false);
  const editedLabel = selectedSound ? `${selectedSound.name} *` : "";
  const pickerValue = edited && editedLabel ? EDITED_VALUE : selected;
  const pickerValueRef = useRef(pickerValue);
  pickerValueRef.current = pickerValue;
  const changePickerRef = useRef(null);
  changePickerRef.current = ({ currentTarget }) => {
    if (!recall(currentTarget.value)) currentTarget.value = pickerValueRef.current;
  };

  // Keep live sound edits in the name field's dirty indicator. Changing a
  // native option's text can recreate an open popup, even with focus intact.
  // The selected entry changes only while the list is closed: when the menu
  // has focus its list may be open, so wait until the user opens it again.
  const syncPicker = () => {
    const picker = pickerRef.current;
    if (picker && picker.value !== pickerValueRef.current) picker.value = pickerValueRef.current;
  };
  const syncRef = useRef(syncPicker);
  syncRef.current = syncPicker;
  useLayoutEffect(() => {
    if (document.activeElement !== pickerRef.current) syncPicker();
  }, [pickerValue, sounds]);

  const soundPicker = useMemo(() => {
    const option = (sound, value) => <option key={value} value={value}>{sound.name}</option>;
    return <select data-binding-menu="sound" ref={pickerRef} aria-label="User sounds"
      onPointerDown={() => syncRef.current()} onMouseDown={() => syncRef.current()} onKeyDown={() => syncRef.current()}
      onChange={event => changePickerRef.current(event)}>
      {editedLabel && <option value={EDITED_VALUE} hidden disabled>{editedLabel}</option>}
      <optgroup label="Built-in">
        {BUILTIN_USER_SOUNDS.map((sound, index) => option(sound, `builtin:${index}`))}
      </optgroup>
      {sounds.length > 0 && <optgroup label="User">
        {orderLibrary(sounds, orderMode).map(sound => option(sound, `user:${sound.name}`))}
      </optgroup>}
    </select>;
  }, [sounds, editedLabel, orderMode]);

  return <><fieldset>
    <legend><b>Built-in &amp; User Sounds</b></legend>
    <input ref={fileInput} type="file" accept=".json" multiple class="settings-form__hidden-file-input"
      onChange={async event => {
        const input = event.currentTarget;
        const files = [...input.files];
        input.value = "";
        try {
          const result = await importLibraryFiles(files, loadUserSounds(), SOUND_LIBRARY);
          if (result.added.length) setSounds(saveUserSounds(result.library));
          setMessage(result.report);
        } catch (error) { setError(error.message); }
      }} />
    <div class="preset-actions preset-actions--library preset-actions--library-import">
      <button type="button" class="preset-action-btn" onClick={() => fileInput.current.click()}>Open File(s)...</button>
      <ClearAllButton count={sounds.length} question="Clear all user sounds?" onClear={() => attempt(() => {
        const wasUser = selected.startsWith("user:");
        setSounds(saveUserSounds([]));
        if (wasUser && !recall(defaultSelection))
          updateSelection(defaultSelection, defaultSound.name, defaultSound.description);
      })} />
    </div>
    <div class="preset-selector-row user-sounds-selector-row">
      {soundPicker}
      <button type="button" class="preset-refresh-btn" disabled={!selected}
        aria-label="Reload selected sound" title="Reload selected sound" onClick={() => recall(selected)}>
        <span class="preset-refresh-glyph" aria-hidden="true">⟳</span>
      </button>
      <LibraryOrderControls id="sounds" label="User sounds" records={sounds}
        selectedName={selected.startsWith("user:") ? selected.slice(5) : ""} onReorder={next => setSounds(saveUserSounds(next))} />
      {sounds.some(sound => `user:${sound.name}` === selected) && <button type="button" class="delete-btn preset-utility-btn" onClick={() => attempt(() => {
        setSounds(saveUserSounds(sounds.filter(sound => `user:${sound.name}` !== selected)));
        if (!recall(defaultSelection))
          updateSelection(defaultSelection, defaultSound.name, defaultSound.description);
      })}>Delete</button>}
    </div>
    <div ref={primarySaveRowRef} class="settings-form__action-row settings-form__action-row--top">
      <span class="settings-form__action-group settings-form__action-group--wrap">
        <button type="button" class="preset-action-btn" disabled={!name.trim() || selected.startsWith("builtin:")} onClick={() => save(false)}>Save</button>
        <button type="button" class="preset-action-btn" disabled={!name.trim()} onClick={() => save(true)}>Save as copy</button>
      </span>
      <span class="settings-form__action-group">
        <ExportAllButton library={SOUND_LIBRARY} records={orderLibrary(sounds, orderMode)}
          name="user-sounds" onReport={setMessage} />
        <ExportButton dirty={edited || !selectedSound} disabled={!name.trim()} onExport={exportSaved} onSaveAndExport={saveAndExport} />
      </span>
    </div>
    <SoundfontNote sound={selectedSound} fluidOn={!!settings?.output_fluidsynth} soundRecall={soundRecall} />
    <LibraryMessage message={message} />
    {preferences}
  </fieldset>
  <fieldset>
    <legend><b>Name and Description</b></legend>
    <SoundName name={name} visible={nameVisible} capture={capture} selectedSound={selectedSound}
      soundSession={soundSession} workingSoundChanges={workingSoundChanges}
      onDirtyChange={setEdited}
      onInput={event => updateSelection(selected, event.currentTarget.value, description)} />
    <label><textarea aria-label="Sound description" autoComplete="off" autoCorrect="off"
      autoCapitalize="off" spellCheck={false} value={description}
      onInput={event => updateSelection(selected, name, event.currentTarget.value)} /></label>
  </fieldset>
  {children}
  {!primaryVisible && <div class="settings-form__action-row sound-fieldset__save-row">
    <FloatingSave label="Save User Sound" disabled={!name.trim()} onSave={saveLatest}
      status={edited || !selectedSound ? "Edited" : builtin ? "" : "Saved"} />
  </div>}</>;
}
