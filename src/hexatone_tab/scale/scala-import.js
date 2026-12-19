// ScalaImport renders the Scala/Ableton import-export workspace.
// It exposes raw text editing, validation warnings, and file export/import
// actions without owning the canonical parsed scale representation itself.

import AnchorKeyRow from "../../shared/ui/anchor-key-row.js";
import { subscribeMidiInput } from "../../shared/midi/midi-input-dispatcher.js";
import { createRef } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import PropTypes from "prop-types";
import { exportFilename } from "../../shared/persistence/export-filename.js";
import {
  settingsToPlainScala,
  settingsToAbletonScala,
  settingsToKbm,
  hasNegativeScalaExportValues,
} from "../../shared/tuning/parse-scale.js";
import { placeBelowWorkspaceTabs } from "../../shared/ui/place-below-tabs.js";

// Trigger a file download in the browser
const downloadFile = (content, filename, mimeType = "text/plain") => {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};

const safeName = (settings) => exportFilename(settings.name, "custom");

const ScalaImport = (props) => {
  const { onExportAnchor } = props;
  const [listening, setListening] = useState(false);
  const input = props.keysRef?.current?.midiin_data;
  useEffect(() => {
    if (!listening) return;
    const unsubscribe = subscribeMidiInput(input, { handlers: {
      noteon: ({ note }) => {
        unsubscribe();
        onExportAnchor(note.number);
        setListening(false);
      },
    } });
    if (!unsubscribe) setListening(false);
    return unsubscribe ?? undefined;
  }, [input, listening, onExportAnchor]);

  const fileInputRef = createRef();
  const hasNegativeExportValues = hasNegativeScalaExportValues(props.settings);
  const [scaleImportDraft, setScaleImportDraft] = useState(props.settings.scale_import || "");
  // Building from an opened file makes a new tuning, even if the text was edited after opening.
  const openedFileRef = useRef(false);

  useEffect(() => {
    setScaleImportDraft(props.settings.scale_import || "");
  }, [props.settings.scale_import]);

  const commitScaleImportDraft = (value) => {
    if (value === (props.settings.scale_import || "")) return;
    props.onChange("scale_import", value);
  };

  const handleFileOpen = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const nextValue = String(ev.target.result ?? "");
      setScaleImportDraft(nextValue);
      openedFileRef.current = true;
      props.onChange("scale_import", nextValue);
    };
    reader.readAsText(file);
    // Reset so the same file can be re-opened if needed
    e.target.value = "";
  };

  const name = safeName(props.settings);

  // Opening the panel (Edit Scala File) brings the Scala File fieldset to the
  // top of the sidebar, just below the tabs, with its ✕ in view.
  const importFieldsetRef = useRef(null);
  useEffect(() => placeBelowWorkspaceTabs(importFieldsetRef.current, {
    topOf: (fieldset) => Math.min(fieldset.getBoundingClientRect().top,
      fieldset.querySelector(".settings-panel__close")?.getBoundingClientRect().top ?? Infinity),
  }), []);

  return (
    <div class="settings-form__stack settings-form__stack--import">
      {/* ── Import section ─────────────────────────────────────────────── */}
      <fieldset class="settings-panel" ref={importFieldsetRef}>
        <legend>
          <b>Scala File</b>
        </legend>
        <button type="button" class="settings-panel__close" onClick={props.onCancel} title="Close">
          ✕
        </button>
        <p class="settings-form__helper-text">
          copy/paste or type below using the Scala file format:&nbsp;
          <a href="http://www.huygens-fokker.org/scala/scl_format.html">[Scala format]</a>&nbsp;
          <a href="https://scaleworkshop.plainsound.org">[Scale Workshop]</a>
        </p>
        <p class="settings-form__helper-text">
          <b>Name</b> <em>(optional):</em> "!" followed by scala file name, e.g. "! myScale.scl"
          <br />
          <b>!</b> precedes a comment or empty line
          <br />
          <b>Description</b>: some text about the scale
          <br />
          <b>Size</b>: the number of scale degrees
          <br />
          <b>Scale</b>: a list of ratios (b/a) or cents (numbers with a decimal point)
        </p>
        <label>
          <textarea
            name="scale_import"
            onInput={(e) => setScaleImportDraft(e.currentTarget.value)}
            onBlur={(e) => commitScaleImportDraft(e.currentTarget.value)}
            value={scaleImportDraft}
          />
        </label>
        <br />
        {/* Hidden file input — triggered by the Open button */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".scl,.ascl"
          class="settings-form__hidden-file-input"
          onChange={handleFileOpen}
        />
        <div class="settings-form__action-group settings-form__action-group--wrap">
          <button class="preset-action-btn" type="button" onClick={() => fileInputRef.current && fileInputRef.current.click()}>
            Open .scl / .ascl file
          </button>
          <button
            class="preset-action-btn"
            type="button"
            onClick={() => {
              commitScaleImportDraft(scaleImportDraft);
              props.onImport(scaleImportDraft, { newTuning: openedFileRef.current });
              openedFileRef.current = false;
            }}
          >
            Build Layout
          </button>
        </div>
      </fieldset>

      {/* ── Export section ─────────────────────────────────────────────── */}
      <fieldset class="settings-panel">
        <legend>
          <b>Export</b>
        </legend>
        <AnchorKeyRow
          name="scala_export_anchor_note"
          centerDegree={props.settings.center_degree ?? 0}
          centralNote={props.exportAnchor}
          midiLearnActive={listening}
          onLearn={() => setListening(!listening)}
          onNote={note => {
            setListening(false);
            onExportAnchor(note);
          }}
        />
        {hasNegativeExportValues ? (
          <p class="settings-form__warning-copy">
            Negative scale values are not supported in Scala export. Plain Scala and Ableton Scala
            export are disabled until those values are removed.
          </p>
        ) : null}
        <p class="settings-form__helper-text">
          <b>Plain Scala</b> — standard .scl format, compatible with all Scala-aware software
        </p>
        <div class="settings-form__action-group settings-form__action-group--wrap">
          <button
            class="preset-action-btn"
            type="button"
            disabled={hasNegativeExportValues}
            onClick={() => downloadFile(settingsToPlainScala(props.settings), `${name}.scl`)}
          >
            Save .scl
          </button>
          <button
            class="preset-action-btn"
            type="button"
            onClick={() => downloadFile(settingsToKbm(props.settings, props.exportAnchor), `${name}.kbm`)}
          >
            Save .kbm
          </button>
        </div>
        <p class="settings-form__helper-text">
          <b>Ableton Scala</b> — .ascl format, embeds the .kbm data in comments
        </p>
        <button
          class="preset-action-btn"
          type="button"
          disabled={hasNegativeExportValues}
          onClick={() => downloadFile(settingsToAbletonScala(props.settings, props.exportAnchor), `${name}.ascl`)}
        >
          Save .ascl
        </button>
        <p class="settings-form__helper-text">
          <b>User Preset JSON</b> — export current Tuning as a JSON file
        </p>
        <button
          class="preset-action-btn"
          type="button"
          disabled={!props.exportTuning}
          onClick={() => {
            // Same export as User Tunings, so both buttons write the same file.
            const file = props.exportTuning?.();
            if (file) downloadFile(file.json, file.filename, "application/json");
          }}
        >
          Save .json
        </button>
      </fieldset>
    </div>
  );
};

ScalaImport.propTypes = {
  onChange: PropTypes.func.isRequired,
  onImport: PropTypes.func.isRequired,
  exportAnchor: PropTypes.number.isRequired,
  onExportAnchor: PropTypes.func.isRequired,
  keysRef: PropTypes.object,
  onCancel: PropTypes.func.isRequired,
  settings: PropTypes.object.isRequired,
  exportTuning: PropTypes.func,
  heji_names: PropTypes.arrayOf(PropTypes.string),
};

export default ScalaImport;
