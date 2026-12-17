/**
 * Export Workspace and Import Workspace, in Export & Reload Options. Shows what the file would
 * hold: the saved items per library, and the names of any unsaved work, which
 * "Automatically save current tabs" saves to its library first (otherwise it
 * is left out). The preview is
 * computed when the panel opens and when the pointer or keyboard focus enters
 * it, so nothing runs while the user works elsewhere.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { readWorkspaceSource } from "../workspace/workspace-source.js";
import { pickJsonSaveTarget } from "../persistence/library-io.js";
import { workspaceFileName } from "../persistence/file-types.js";
import { LibraryMessage, useLibraryMessage } from "./library-actions.jsx";
import { useWorkspaceImport } from "./workspace-import.jsx";

const loadExport = () => import("../workspace/workspace-export.js");
const writtenBy = `Hexatone ${import.meta.env.VITE_APP_VERSION ?? ""}`.trim();
const REFRESH_INTERVAL_MS = 1500;
const AUTOSAVE_KEY = "hexatone_workspace_autosave";
const readAutosave = () => {
  try { return localStorage.getItem(AUTOSAVE_KEY) !== "false"; } catch { return true; }
};

export default function WorkspaceExportPanel() {
  const [message, setMessage, setError] = useLibraryMessage();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  // Save unsaved work in every area before export; remembered, on by default.
  const [autosave, setAutosave] = useState(readAutosave);
  const workspaceImport = useWorkspaceImport({
    setMessage: (next) => { setMessage(next); void refresh(true); }, setError, busy, setBusy,
  });
  const lastRefresh = useRef(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const refresh = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastRefresh.current < REFRESH_INTERVAL_MS) return;
    lastRefresh.current = now;
    try {
      const { workspacePreview, countsText } = await loadExport();
      const source = readWorkspaceSource();
      if (!source || !mounted.current) return;
      const next = await workspacePreview(source);
      if (mounted.current) setPreview({ ...next, summary: countsText(next.counts) });
    } catch { /* The preview is a convenience; Export still reports errors. */ }
  };
  useEffect(() => { void refresh(true); }, []);

  const exportNow = async () => {
    setBusy(true);
    setError("");
    try {
      // The save dialog opens first, straight from the click: browsers refuse
      // it once other work has run. A cancel there saves and reports nothing.
      const target = await pickJsonSaveTarget(workspaceFileName());
      if (!target) return;
      const { exportWorkspace, findUnsavedWork } = await loadExport();
      const source = readWorkspaceSource();
      if (!source) throw new Error("The workspace is still loading. Try again in a moment.");
      // Check again: the work may have changed since the preview.
      const unsaved = await findUnsavedWork(source);
      const save = autosave ? unsaved.map((item) => item.id) : [];
      const report = await exportWorkspace(source, { unsaved, save, writtenBy, target });
      if (report) setMessage({ text: report.text, problem: report.problem, isError: false });
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
      void refresh(true);
    }
  };

  const changeAutosave = (checked) => {
    setAutosave(checked);
    try { localStorage.setItem(AUTOSAVE_KEY, String(checked)); } catch { /* This page still uses the choice. */ }
  };

  return (
    <div class="workspace-export" onPointerEnter={() => void refresh()} onFocusCapture={() => void refresh()}>
      <div class="preset-actions workspace-export__actions">
        <button type="button" class="preset-action-btn" disabled={busy || !!workspaceImport.panel}
          onClick={() => void exportNow()}>
          Export Workspace
        </button>
        {workspaceImport.button}
      </div>
      {workspaceImport.panel}
      {!workspaceImport.panel && preview && <p class="settings-form__feedback workspace-export__summary">Current Workspace: {preview.summary}</p>}
      {!workspaceImport.panel && <div class="settings-form__reload-row settings-form__checkbox-row--sm settings-form__reload-row--compact">
        <label class="settings-form__checkbox-row settings-form__reload-checkbox"
          title="Saves unsaved work in each tab to its library before export. Off, unsaved work is left out.">
          <input type="checkbox" checked={autosave} onChange={(event) => changeAutosave(event.currentTarget.checked)} />
          <span class="settings-form__checkbox-label">
            Automatically save current tabs
            {preview?.unsaved.length > 0 && ` (${preview.unsaved.map((item) => item.name).join(", ")})`}
          </span>
        </label>
      </div>}
      <LibraryMessage message={message} />
    </div>
  );
}
