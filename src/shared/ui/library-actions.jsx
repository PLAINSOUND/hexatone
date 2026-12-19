/**
 * Shared pieces of the four library panels (tunings, sequences, sounds,
 * keybindings): the message line, Export with "Save first?", Export All and
 * Clear All.
 */
import { useCallback, useEffect, useState } from "preact/hooks";
import PropTypes from "prop-types";
import { downloadJson, libraryExportFile } from "../persistence/library-io.js";

// One message line per library: errors, and the report after an import or
// export. message is { text, isError } or null.
export function useLibraryMessage() {
  const [message, setMessage] = useState(null);
  const setError = useCallback((text) => setMessage(text ? { text, isError: true } : null), []);
  return [message, setMessage, setError];
}

// A report may carry a `problem`: what went wrong in a step that otherwise
// succeeded. It shows as an alert under the report, which stays readable.
export function LibraryMessage({ message }) {
  if (!message) return null;
  const report = (
    <p class={message.isError ? "preset-error" : "preset-notice settings-form__feedback"}
      role={message.isError ? "alert" : "status"}>
      {message.text}
    </p>
  );
  if (!message.problem) return report;
  return (
    <>
      {report}
      <p class="preset-error" role="alert">{message.problem}</p>
    </>
  );
}

LibraryMessage.propTypes = {
  message: PropTypes.shape({ text: PropTypes.string, problem: PropTypes.string, isError: PropTypes.bool }),
};

/**
 * Export writes the saved record only. With unsaved changes it first asks
 * "Save first?": Save and export saves to the library, then exports what was
 * saved; Cancel leaves everything as it is.
 */
export function ExportButton({ dirty, disabled = false, onExport, onSaveAndExport, label = "Export .json" }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!dirty || disabled) setAsking(false);
  }, [dirty, disabled]);
  // The question opens under the button, over the content below, so the
  // button row keeps its width and height.
  return (
    <span class="library-export">
      <button type="button" class="preset-utility-btn settings-form__utility-btn--export" disabled={disabled}
        aria-expanded={dirty ? asking : undefined}
        title={dirty && !disabled ? "Unsaved changes are saved to the library before export" : undefined}
        onClick={() => (dirty ? setAsking(!asking) : onExport())}>
        {label}
      </button>
      {asking && (
        <span class="preset-actions__confirm library-export-confirm" role="group" aria-label="Save first?"
          onKeyDown={(event) => { if (event.key === "Escape") setAsking(false); }}>
          <em class="preset-actions__confirm-text">Save first?</em>
          <button type="button" class="preset-utility-btn settings-form__inline-button--nowrap"
            onClick={() => { setAsking(false); onSaveAndExport(); }}>
            Save and export
          </button>
          <button type="button" class="preset-utility-btn settings-form__inline-button--nowrap"
            onClick={() => setAsking(false)}>
            Cancel
          </button>
        </span>
      )}
    </span>
  );
}

ExportButton.propTypes = {
  dirty: PropTypes.bool,
  disabled: PropTypes.bool,
  onExport: PropTypes.func.isRequired,
  onSaveAndExport: PropTypes.func.isRequired,
  label: PropTypes.string,
};

/**
 * The whole user library, in menu order, as one array file that Open File(s)
 * reads back. Returns the number of records written.
 */
export function exportLibrary(library, records, name) {
  const file = libraryExportFile(library.kind, records.map(library.toFile), name,
    { indent: library.exportIndent ?? 2 });
  if (!file) return 0;
  downloadJson(file);
  return records.length;
}

export function ExportAllButton({ library, records, name, onReport }) {
  if (!records.length) return null;
  const label = library.itemLabel ?? library.kind.label;
  const plural = library.kind.label === "keybindings" ? "Keybindings" :
    library.kind.label[0].toUpperCase() + library.kind.label.slice(1) + "s";
  return (
    <button type="button" class="preset-utility-btn library-export-all"
      onClick={() => {
        try {
          const count = exportLibrary(library, records, name);
          onReport?.({ text: `Exported ${count} ${label}${count === 1 ? "" : "s"}.`, isError: false });
        } catch (error) {
          onReport?.({ text: error.message, isError: true });
        }
      }}>
      Export All {plural}
    </button>
  );
}

ExportAllButton.propTypes = {
  library: PropTypes.object.isRequired,
  records: PropTypes.array.isRequired,
  name: PropTypes.string.isRequired,
  onReport: PropTypes.func,
};

/**
 * Clear All at the end of a library's file row. Asks first; the question
 * takes a line of its own, right-aligned. Renders nothing for an empty library.
 */
export function ClearAllButton({ count, question, onClear }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (!count) setAsking(false); }, [count]);
  if (!count) return null;
  return (
    <span class="preset-actions__clear-slot">
      {asking ? (
        <span class="preset-actions__confirm">
          <em class="preset-actions__confirm-text">{question}</em>
          <button type="button" class="delete-btn preset-utility-btn settings-form__inline-button--nowrap"
            onClick={() => { setAsking(false); onClear(); }}>
            Yes, clear
          </button>
          <button type="button" class="preset-utility-btn settings-form__inline-button--nowrap"
            onClick={() => setAsking(false)}>
            Cancel
          </button>
        </span>
      ) : (
        <button type="button" class="delete-btn preset-utility-btn preset-actions__clear-trigger"
          onClick={() => setAsking(true)}>
          Clear All
        </button>
      )}
    </span>
  );
}

ClearAllButton.propTypes = {
  count: PropTypes.number.isRequired,
  question: PropTypes.string.isRequired,
  onClear: PropTypes.func.isRequired,
};
