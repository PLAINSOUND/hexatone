import FloatingSave, { useElementVisibility } from "../../shared/ui/floating-save.jsx";
// This component renders the full Scale settings panel.
// It composes labels, colours, table editing, and Scala import/export around
// the current tuning settings, but delegates pure parsing and preview logic out
// to the tuning and scale runtime modules.

import { loadGenericKeyboardAnchor, saveGenericKeyboardAnchor } from "../../shared/input/controller-anchor.js";
import { useState, useEffect, useMemo, useCallback, useRef } from "preact/hooks";
import PropTypes from "prop-types";
import Colors from "./colors.js";
import KeyLabels from "./key-labels.js";
import ScaleTable from "./scale-table/index.js";
import ScalaImport from "./scala-import.js";
import { settingsToAbletonScala } from "../../shared/tuning/parse-scale.js";
import FundamentalTuneCell from "./fundamental-tune-cell.js";
import FrequencyInput from "../../shared/tuning/frequency-input.js";
import { buildAutoSelectInputProps } from "../../shared/ui/input-selection.js";
import {
  clearAllTuningPreviews,
  getCommittedDegreeCents,
  createTuningPreviewState,
  getEffectiveFundamentalHz,
  getEffectiveFrequencyAtDegree,
  getFundamentalDeviationCents,
  isFundamentalComparing,
  setFundamentalComparing,
  setFundamentalPreview,
} from "../../shared/tuning/tuning-preview-runtime.js";
import { createScaleWorkspace } from "../../shared/tuning/workspace.js";
import { DEFAULT_DIVIDE_ANCHOR, DIVIDE_ANCHORS, divideScale } from "./divide-scale.js";

const DIVIDE_ANCHOR_KEY = "hexatone_divide_anchor";

const Scale = (props) => {
  const { onChange } = props;
  const [savedExportAnchor, setSavedExportAnchor] = useState(loadGenericKeyboardAnchor);
  const genericActive = props.settings.midiin_controller_override === "generic";
  const exportAnchor = genericActive ? (props.settings.midiin_anchor_note ?? 60) : savedExportAnchor;
  const setExportAnchor = useCallback(note => {
    if (genericActive) onChange("midiin_anchor_note", note);
    else saveGenericKeyboardAnchor(note);
    setSavedExportAnchor(note);
  }, [genericActive, onChange]);
  const [importing, setImporting] = useState(false);
  const [collapsed, setCollapsed] = useState(
    () => sessionStorage.getItem("hexatone_scale_collapsed") !== "false",
  );
  const {
    scale: settingsScale,
    equivSteps: settingsEquivSteps,
    reference_degree: referenceDegree,
    fundamental,
  } = props.settings;
  const hasMusicalSurface =
    props.hasMusicalSurface ?? (Array.isArray(settingsScale) && settingsScale.length > 0);

  const [previewState, setPreviewState] = useState(() => createTuningPreviewState());
  const [liveActiveDegrees, setLiveActiveDegrees] = useState(null);
  const workspace = useMemo(
    () =>
      createScaleWorkspace({
        scale: settingsScale,
        reference_degree: referenceDegree,
        fundamental,
      }),
    [settingsScale, referenceDegree, fundamental],
  );

  useEffect(() => {
    setPreviewState((prev) => clearAllTuningPreviews(prev));
  }, [fundamental, props.importCount]);

  // A rebuilt keyboard starts without previews. Hand it the table's unsaved
  // ones, so what sounds matches what the table shows. Not after a tuning
  // load or a Reference Frequency change: those clear the previews (above).
  const previewStateRef = useRef(previewState);
  previewStateRef.current = previewState;
  const reconciledFor = useRef({ importCount: props.importCount, fundamental });
  useEffect(() => {
    const cleared = reconciledFor.current.importCount !== props.importCount ||
      reconciledFor.current.fundamental !== fundamental;
    reconciledFor.current = { importCount: props.importCount, fundamental };
    const keys = props.keysRef?.current;
    if (cleared || !keys) return;
    const state = previewStateRef.current;
    for (const [degree, preview] of Object.entries(state.degreePreviews ?? {})) {
      if (preview?.cents === null || preview?.cents === undefined || preview.comparing) continue;
      keys.updateScaleDegree?.(Number(degree), preview.cents);
    }
    const delta = getFundamentalDeviationCents(state);
    if (delta !== null && !isFundamentalComparing(state)) keys.previewFundamental?.(delta);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per keyboard instance
  }, [props.keysReadyRevision]);

  useEffect(() => {
    if (collapsed) {
      setLiveActiveDegrees(null);
      return undefined;
    }
    const keys = props.keysRef?.current;
    if (!keys?.subscribeActiveDegrees) {
      setLiveActiveDegrees(null);
      return undefined;
    }
    // The table only lights the degrees that sound, so it needs no live pitches.
    return keys.subscribeActiveDegrees((degrees) => setLiveActiveDegrees(degrees.map(String)));
  }, [collapsed, props.keysRef, props.keysReadyRevision]);

  const doImport = (scaleImportText = null, options) => {
    if (typeof scaleImportText === "string" && scaleImportText !== props.settings.scale_import) {
      props.onChange("scale_import", scaleImportText);
    }
    props.onImport(scaleImportText, options);
    setImporting(false);
  };
  const cancelImport = () => setImporting(false);
  const startImporting = () => {
    // Generate Scala content from current scale table settings
    const anchor = genericActive ? exportAnchor : loadGenericKeyboardAnchor();
    setSavedExportAnchor(anchor);
    const scalaContent = settingsToAbletonScala(props.settings, anchor);
    props.onChange("scale_import", scalaContent);
    setImporting(true);
  };

  const handleToggle = (c) => {
    sessionStorage.setItem("hexatone_scale_collapsed", c);
    setCollapsed(c);
  };

  const scale = settingsScale || [];
  const effectiveEquivSteps = hasMusicalSurface
    ? scale.length || settingsEquivSteps || 1
    : 0;
  const previewFundamental = useMemo(
    () => getEffectiveFundamentalHz({ fundamental }, previewState),
    [fundamental, previewState],
  );
  const previewDegree0Frequency = useMemo(
    () => getEffectiveFrequencyAtDegree(workspace, previewState, 0),
    [workspace, previewState],
  );
  const handleFundamentalPreviewChange = useCallback((deltaCents, comparing = false) => {
    setPreviewState((prev) =>
      setFundamentalComparing(setFundamentalPreview(prev, deltaCents), comparing),
    );
  }, []);
  const handleDegree0FrequencyCommit = useCallback(
    (degree0Frequency) => {
      // Previews are cleared with this commit, so the typed 1/1 must hold for
      // the committed reference interval, not a previewed one.
      const referenceCents = getCommittedDegreeCents(workspace, referenceDegree);
      const nextFundamental = degree0Frequency * Math.pow(2, referenceCents / 1200);
      setPreviewState((prev) => clearAllTuningPreviews(prev));
      onChange("fundamental", nextFundamental);
    },
    [workspace, referenceDegree, onChange],
  );

  // Divide Equave / Octave keeps one degree's frequency and spelling (or the
  // best fit); remembered on this device.
  const [divideAnchor, setDivideAnchor] = useState(() => {
    try {
      const saved = localStorage.getItem(DIVIDE_ANCHOR_KEY);
      return DIVIDE_ANCHORS.includes(saved) ? saved : DEFAULT_DIVIDE_ANCHOR;
    } catch {
      return DEFAULT_DIVIDE_ANCHOR;
    }
  });
  const chooseDivideAnchor = (value) => {
    setDivideAnchor(value);
    try { localStorage.setItem(DIVIDE_ANCHOR_KEY, value); } catch { /* Storage may be unavailable. */ }
  };
  const divide = (which) => {
    props.onChange("scale_divide", divideScale(
      { ...props.settings, scale: scale.length ? scale : props.settings.scale,
        equivSteps: effectiveEquivSteps, reference_degree: referenceDegree, fundamental },
      { divide: which, anchor: divideAnchor,
        hejiAnchorLabel: props.heji_anchor_label_eff ?? props.settings.heji_anchor_label,
        hejiAnchorRatio: props.heji_anchor_ratio_eff ?? props.settings.heji_anchor_ratio },
    ));
  };

  const showTuningSave = !props.primaryTuningSaveVisible &&
    props.tuningSaveActionState?.visible &&
    typeof props.tuningSaveActionState.action === "function";
  const showEditScala = !collapsed && !importing;
  const [editVisible, setEditVisible] = useState(true);
  const editButton = useElementVisibility(showEditScala, setEditVisible);

  return (
    <fieldset class={hasMusicalSurface ? undefined : "settings-fieldset--blank-surface"}>
      <legend>
        <b>Scale Settings</b>
        <button
          type="button"
          class="section-collapse-toggle"
          aria-label={collapsed ? "Show Scale Settings" : "Hide Scale Settings"}
          aria-expanded={!collapsed}
          title={collapsed ? "Show Scale Settings" : "Hide Scale Settings"}
          onClick={() => handleToggle(!collapsed)}
        >
          <span
            class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`}
            aria-hidden="true"
          />
        </button>
      </legend>
      <label class={hasMusicalSurface ? undefined : "settings-form__inactive-until-surface"}>
        Reference Frequency (Hz)
        <span class="fundamental-right">
          <FrequencyInput
            ariaLabel="reference frequency"
            value={previewFundamental}
            disabled={!hasMusicalSurface}
            deviationCents={getFundamentalDeviationCents(previewState)}
            comparing={isFundamentalComparing(previewState)}
            onCommit={(frequency) => {
              setPreviewState((prev) => clearAllTuningPreviews(prev));
              props.onChange("fundamental", frequency);
            }}
          />
          {hasMusicalSurface ? (
            <FundamentalTuneCell
              key={`fundamental-tune-${props.importCount ?? 0}-${props.settings.fundamental}`}
              fundamental={props.settings.fundamental}
              previewState={previewState}
              keysRef={props.keysRef}
              onChange={props.onChange}
              onPreviewChange={handleFundamentalPreviewChange}
              resetToken={props.importCount ?? 0}
            />
          ) : null}
        </span>
      </label>
      <label title="The scale degree that sounds at the Reference Frequency."
        class={`reference-degree-row reference-degree-label${
          hasMusicalSurface ? "" : " settings-form__inactive-until-surface"
        }`}
      >
        Assigned Scale Degree
        <input
          name="reference_degree"
          type="text"
          inputMode="numeric"
          class="sidebar-input"
          key={props.settings.reference_degree}
          defaultValue={props.settings.reference_degree}
          step="1"
          min="0"
          max={effectiveEquivSteps - 1}
          disabled={!hasMusicalSurface}
          {...buildAutoSelectInputProps()}
          onBlur={(e) => {
            const val = parseInt(e.target.value);
            const max = effectiveEquivSteps - 1;
            if (!isNaN(val) && val >= 0 && val <= max) {
              props.onChange("reference_degree", val);
            } else {
              e.target.value = props.settings.reference_degree;
            }
          }}
        />
      </label>
      <label class={hasMusicalSurface ? undefined : "settings-form__inactive-until-surface"}>
        Frequency of 1/1 (scale degree 0)
        <span class="fundamental-right">
          <FrequencyInput
            ariaLabel="degree 0 frequency"
            value={previewDegree0Frequency}
            disabled={!hasMusicalSurface}
            onCommit={handleDegree0FrequencyCommit}
          />
        </span>
      </label>
      <label class={hasMusicalSurface ? undefined : "settings-form__surface-activator-hint"}>
        Scale Size
        <input
          name="equivSteps"
          type="text"
          inputMode="numeric"
          class="sidebar-input"
          key={`${hasMusicalSurface ? "active" : "blank"}-${effectiveEquivSteps}`}
          defaultValue={effectiveEquivSteps}
          step="1"
          min="0"
          max="2048"
          {...buildAutoSelectInputProps()}
          onBlur={(e) => {
            const val = parseInt(e.target.value);
            if (!isNaN(val) && val >= 0 && val <= 2048) {
              props.onChange("equivSteps", val);
            } else {
              e.target.value = effectiveEquivSteps;
            }
          }}
        />
      </label>
      <Colors {...props} rawSettings={props.rawSettings ?? props.settings} />
      <KeyLabels {...props} hideHejiSpelling={collapsed} />
      {!collapsed && (
        <>
          {props.degreeFilters || <br />}
          <p class="settings-form__subheading scale-table__heading"><b>Scale Table</b></p>
          <ScaleTable
            key={props.settings.scale?.length}
            {...props}
            hasMusicalSurface={hasMusicalSurface}
            workspace={workspace}
            previewState={previewState}
            onPreviewChange={setPreviewState}
            importCount={props.importCount}
            liveActiveDegrees={liveActiveDegrees ?? undefined}
          />
          <br />
        </>
      )}
      {!collapsed && effectiveEquivSteps > 1 && (
        <div class="scale-divide">
          <label>
            Preserve Frequency and Spelling
            <select
              class="sidebar-input"
              aria-label="Preserve Frequency and Spelling"
              value={divideAnchor}
              onChange={(e) => chooseDivideAnchor(e.target.value)}
            >
              <option value="degree0">Degree 0</option>
              <option value="center">Central Degree ({props.settings.center_degree ?? 0})</option>
              <option value="reference">Reference Degree ({referenceDegree ?? 0})</option>
              <option value="bestfit">Best Fit</option>
            </select>
          </label>
          <div class="settings-form__action-group settings-form__action-group--wrap scale-divide__actions">
            <button type="button" class="preset-action-btn" onClick={() => divide("equave")}>
              Divide Equave into {effectiveEquivSteps} Equal Divisions
            </button>
            <button type="button" class="preset-action-btn" onClick={() => divide("octave")}>
              Divide Octave into {effectiveEquivSteps} Equal Divisions
            </button>
          </div>
        </div>
      )}
      {!collapsed && (importing ? (
        <div>
          <ScalaImport {...props} exportAnchor={exportAnchor} onExportAnchor={setExportAnchor} onImport={doImport} onCancel={cancelImport} />
        </div>
      ) : (
        <div class="settings-form__action-group scale-fieldset__add-row">
          <button
            type="button"
            class="preset-action-btn"
            onClick={() => props.onChange("equivSteps", effectiveEquivSteps + 1)}
          >
            Add Scale Degree
          </button>
        </div>
      ))}
      {showEditScala && (
        // Edit Scala File stays in place at the right of the bottom line.
        <div class={`settings-form__action-group scale-fieldset__edit-row${showTuningSave ? " scale-fieldset__edit-row--beside-save" : ""}`}>
          <button ref={editButton} type="button" class="preset-action-btn" onClick={startImporting}>
            Edit Scala File
          </button>
        </div>
      )}
      {showTuningSave && (
        // Save User Tuning floats (sticky) while the primary save is out of
        // view; at rest it shares the bottom line with Edit Scala File.
        <div class={`settings-form__action-row library-save-row scale-fieldset__save-row${showEditScala ? " scale-fieldset__save-row--beside-edit" : ""} ${showEditScala && editVisible ? "scale-fieldset__save-row--edit-visible" : ""}`}>
          <FloatingSave
            label={props.tuningSaveActionState.label === "Save" ? "Save User Tuning" : props.tuningSaveActionState.label}
            status={props.tuningSaveActionState.status}
            onSave={props.tuningSaveActionState.action}
          />
        </div>
      )}
    </fieldset>
  );
};

Scale.propTypes = {
  onImport: PropTypes.func.isRequired,
  onChange: PropTypes.func.isRequired,
  onAtomicChange: PropTypes.func,
  rawSettings: PropTypes.object,
  importCount: PropTypes.number,
  keysRef: PropTypes.object,
  keysReadyRevision: PropTypes.number,
  modulation_transposition_cents: PropTypes.number,
  modulation_display_active: PropTypes.bool,
  tuningSaveActionState: PropTypes.shape({
    visible: PropTypes.bool,
    label: PropTypes.string,
    status: PropTypes.string,
    action: PropTypes.func,
  }),
  primaryTuningSaveVisible: PropTypes.bool,
  hasMusicalSurface: PropTypes.bool,
};

export default Scale;
