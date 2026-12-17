/**
 * Import Workspace, beside Export Workspace. Choosing a file shows a preview
 * and changes nothing: each library can be added to (default), replaced or
 * skipped, and the file's selected items can be opened. Replace asks once
 * more, naming what it exchanges, and is not offered for a library whose
 * records in the file are all unreadable. Starting or cancelling an import clears the last report, so an old
 * report is never read as the result.
 */
import { useRef, useState } from "preact/hooks";
import { readWorkspaceSource } from "../workspace/workspace-source.js";

const loadImport = () => import("../workspace/workspace-import.js");
const loadExport = () => import("../workspace/workspace-export.js");
const capitalized = (text) => text.charAt(0).toUpperCase() + text.slice(1);

export function useWorkspaceImport({ setMessage, setError, busy, setBusy }) {
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const [modes, setModes] = useState({});
  const [plan, setPlan] = useState(null);
  const [unsaved, setUnsaved] = useState([]);
  const [open, setOpen] = useState(false);
  const [openBindings, setOpenBindings] = useState(false);
  // Use the file's library order (see planWorkspaceImport); on by default.
  const [useOrder, setUseOrder] = useState(true);
  // false, or the lines naming what Replace would exchange.
  const [confirmReplace, setConfirmReplace] = useState(false);

  const close = () => {
    setFile(null);
    setPlan(null);
    setModes({});
    setConfirmReplace(false);
  };

  const replan = async (nextFile, nextModes, nextUseOrder = useOrder) => {
    const { planWorkspaceImport } = await loadImport();
    const source = readWorkspaceSource();
    if (!source) throw new Error("The workspace is still loading. Try again in a moment.");
    return planWorkspaceImport(nextFile, source, nextModes, { useOrder: nextUseOrder });
  };

  const choose = async (event) => {
    const chosen = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!chosen) return;
    setError("");
    try {
      const { readWorkspaceFile } = await loadImport();
      const read = await readWorkspaceFile(chosen);
      const nextPlan = await replan(read, {}, true);
      const source = readWorkspaceSource();
      setUnsaved(source ? await (await loadExport()).findUnsavedWork(source) : []);
      setFile(read);
      setModes({});
      setUseOrder(true);
      setPlan(nextPlan);
      setConfirmReplace(false);
    } catch (error) {
      close();
      setError(error.message);
    }
  };

  const changeMode = async (id, mode) => {
    const nextModes = { ...modes, [id]: mode };
    setModes(nextModes);
    setConfirmReplace(false);
    try { setPlan(await replan(file, nextModes)); } catch (error) { setError(error.message); }
  };

  const changeUseOrder = async (checked) => {
    setUseOrder(checked);
    setConfirmReplace(false);
    try { setPlan(await replan(file, modes, checked)); } catch (error) { setError(error.message); }
  };

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const { commitWorkspaceImport, openWorkspaceSelection, replaceLosses } = await loadImport();
      // Plan again against the libraries as they are now.
      const current = await replan(file, modes);
      const losses = replaceLosses(current);
      if (losses.length && !confirmReplace) {
        setPlan(current);
        setConfirmReplace(losses);
        return;
      }
      const source = readWorkspaceSource();
      const report = commitWorkspaceImport(current, source);
      let { text } = report;
      // The libraries are imported now. Opening is reported on its own, so a
      // failure there is not read as a failed import.
      const problems = report.problem ? [report.problem] : [];
      if (open || openBindings) {
        try {
          const { opened, failed } = await openWorkspaceSelection(current, source, { tabs: open, bindings: openBindings });
          if (opened.length) text += `\nOpened: ${opened.join(", ")}.`;
          if (failed.length) problems.push(`Imported, but could not open: ${failed.join(", ")}.`);
        } catch (error) {
          problems.push(`Imported, but could not open the selected items: ${error.message}`);
        }
      }
      close();
      setMessage({ text, problem: problems.join(" "), isError: false });
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  };

  const button = (
    <>
      <button type="button" class="preset-action-btn" disabled={busy}
        onClick={() => { setError(""); input.current?.click(); }}>
        Import Workspace
      </button>
      <input ref={input} type="file" accept=".json,application/json" hidden aria-label="Workspace file"
        onChange={(event) => void choose(event)} />
    </>
  );

  const bindingsSection = plan?.sections.find((section) => section.id === "bindings");
  const opens = plan?.sections.filter((section) => section.opens && section.id !== "bindings") ?? [];
  // Sections whose order the option would use (planned with it on or off).
  const ordered = plan?.sections.filter((section) => section.order &&
    (section.mode === "replace" || (section.mode === "add" && section.count > 0))) ?? [];
  // Only the areas that will be opened lose their unsaved work.
  const replacing = unsaved.some((item) => (open && opens.some((section) => section.id === item.id)) ||
    (openBindings && bindingsSection?.opens && item.id === "bindings"));
  const panel = plan && (
    <div class="workspace-import" role="group" aria-label="Import Workspace preview">
      <p class="settings-form__feedback workspace-import__file">
        {plan.fileName}{plan.writtenBy ? ` · ${plan.writtenBy}` : ""}
      </p>
      {plan.sections.map((section) => (
        <label key={section.id} class="workspace-import__row">
          <span>{capitalized(section.plural)}: <em>{sectionSummary(section)}</em></span>
          <select class="sidebar-input" aria-label={`Import ${section.plural}`} disabled={!section.present || busy}
            value={section.mode} onChange={(event) => void changeMode(section.id, event.currentTarget.value)}>
            <option value="add">Add</option>
            <option value="replace" disabled={!section.canReplace}
              title={section.canReplace ? undefined : `No ${section.plural} in this file can be read.`}>
              Replace
            </option>
            <option value="skip">Skip</option>
          </select>
        </label>
      ))}
      {plan.missingTargets.length > 0 && (
        <p class="settings-form__feedback">Keybinding sets in this file recall missing items: {plan.missingTargets.join(", ")}.</p>
      )}
      {plan.brokenText && <p class="settings-form__feedback">{plan.brokenText}</p>}
      {plan.ignored.length > 0 && (
        <p class="settings-form__feedback">Not read by this version: {plan.ignored.join(", ")}.</p>
      )}
      {ordered.length > 0 && (
        <label class="settings-form__checkbox-row workspace-import__option"
          title={`The file's items come first, in the file's order, and each library uses the file's A–Z or custom setting: ${
            ordered.map((section) => `${section.plural} (${section.order === "custom" ? "custom" : "A–Z"})`).join(", ")}.`}>
          <input type="checkbox" checked={useOrder} disabled={busy}
            onChange={(event) => void changeUseOrder(event.currentTarget.checked)} />
          <span>Use the file's library order</span>
        </label>
      )}
      {opens.length > 0 && (
        <label class="settings-form__checkbox-row workspace-import__option"
          title={`Opens ${opens.map((section) => `${section.label} “${section.opens.name}”`).join(", ")} after import.`}>
          <input type="checkbox" checked={open} onChange={(event) => setOpen(event.currentTarget.checked)} />
          <span>Load Tabs</span>
        </label>
      )}
      {bindingsSection?.opens && (
        <label class="settings-form__checkbox-row workspace-import__option"
          title={`Switches to keybinding set “${bindingsSection.opens.name}” after import.`}>
          <input type="checkbox" checked={openBindings} onChange={(event) => setOpenBindings(event.currentTarget.checked)} />
          <span>Load Keybinding</span>
        </label>
      )}
      {replacing && (
        <p class="settings-form__feedback">
          Unsaved work will be replaced.
        </p>
      )}
      <div class="preset-actions preset-actions--library workspace-import__actions">
        {confirmReplace ? (
          <span class="preset-actions__confirm">
            <em class="preset-actions__confirm-text">Replace {confirmReplace.join("; ")}?</em>
            <button type="button" class="delete-btn preset-utility-btn settings-form__inline-button--nowrap"
              disabled={busy} onClick={() => void run()}>
              Yes, replace
            </button>
            <button type="button" class="preset-utility-btn settings-form__inline-button--nowrap"
              onClick={() => setConfirmReplace(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <>
            <button type="button" class="preset-action-btn" disabled={busy || plan.sections.every((s) => s.mode === "skip")}
              onClick={() => void run()}>
              Import
            </button>
            <button type="button" class="preset-utility-btn" onClick={() => { close(); setError(""); }}>Cancel</button>
          </>
        )}
      </div>
    </div>
  );

  return { button, panel };
}

// One row's summary: count, then renames, replacements and unreadable entries.
function sectionSummary(section) {
  if (!section.present) return `none in this file`;
  const noun = section.count === 1 ? section.plural.replace(/s$/, "") : section.plural;
  const notes = [];
  if (section.mode === "skip") notes.push("not imported");
  else {
    if (section.unchanged?.length) notes.push(`${section.unchanged.length} already present`);
    if (section.renamed.length) notes.push(`${section.renamed.length} renamed`);
  }
  if (section.mode === "replace" && section.removed.length) notes.push(`replaces ${section.removed.length}`);
  if (section.skipped.length) notes.push(`${section.skipped.length} unreadable`);
  return `${section.count} ${noun}${notes.length ? ` (${notes.join(", ")})` : ""}`;
}
