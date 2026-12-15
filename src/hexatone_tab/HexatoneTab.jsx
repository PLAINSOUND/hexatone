/**
 * HEXATONE settings panel composed from tuning-library, scale and layout controls.
 * Receives settings and actions from App; it does not own the committed tuning
 * workspace, device lifecycle or the separate IO tab.
 */

import { useMemo, useState } from "preact/hooks";
import Scale from "./scale/index.js";
import Layout from "./layout.js";
import { normalizeColors } from "../shared/persistence/normalize-settings.js";
import { presetTuningGroups } from "./preset-tunings/index.js";
import TuningLibrary from "./tuning-library.jsx";
import ScaleDegreeFilters from "./scale-degree-filters.jsx";
import { tuningExportFile, tuningLibrarySettings } from "./tuning-record.js";
import { withCurrentExquisPresetLayout } from "../shared/controllers/exquis-layout.js";
import { withCurrentControllerPresetAnchor } from "../shared/controllers/preset-anchors.js";

const Settings = ({
  onLoadBuiltinPreset,
  settings,
  layoutControllerId,
  onChange,
  onAtomicChange,
  onImport,
  importCount,
  onLoadCustomPreset,
  onSaveCustomPreset,
  onClearUserPresets,
  activeSource,
  activePresetName,
  isPresetDirty,
  currentModulationLibrary,
  canCommitModulation,
  onCommitCurrentModulation,
  showActivateAudioContext,
  activateAudioContext,
  onRevertBuiltin,
  onRevertUser,
  keysRef,
  keysReadyRevision,
  heji_names,
  heji_names_table,
  modulation_transposition_cents,
  modulation_display_active,
  heji_anchor_label_eff,
  heji_anchor_ratio_eff,
  heji_supported,
  heji_warning,
  snapshots,
  tuningRuntime,
  snapshotIncludeZero,
  onSaveTuningFilters,
  onDegreeFilterChange,
}) => {
  const [tuningSaveActionState, setTuningSaveActionState] = useState({
    visible: false,
    label: "",
    action: null,
  });
  const [primaryTuningSaveVisible, setPrimaryTuningSaveVisible] = useState(false);
  const hasMusicalSurface = Array.isArray(settings.scale) && settings.scale.length > 0;
  const activeControllerId = layoutControllerId ?? keysRef?.current?.controller?.id;
  const persistenceSettings = useMemo(
    () => withCurrentExquisPresetLayout(
      withCurrentControllerPresetAnchor(settings, activeControllerId), activeControllerId,
    ),
    [settings, activeControllerId],
  );
  const effectiveScaleSettings = useMemo(
    () => ({
      ...persistenceSettings,
      ...normalizeColors(settings),
    }),
    [settings, persistenceSettings],
  );
  const effectiveTuningLibrarySettings = useMemo(
    () => tuningLibrarySettings(settings, activeControllerId, heji_names),
    [activeControllerId, heji_names, settings],
  );

  return (
    <div autoComplete="off" role="group" aria-label="Hexatone settings">
      <TuningLibrary
        presetGroups={presetTuningGroups}
        settings={effectiveTuningLibrarySettings}
        onChange={onChange}
        currentModulationLibrary={currentModulationLibrary}
        activeSource={activeSource}
        activePresetName={activePresetName}
        isPresetDirty={isPresetDirty}
        onLoadBuiltinTuning={onLoadBuiltinPreset}
        onLoadUserTuning={onLoadCustomPreset}
        onSaveUserTuning={onSaveCustomPreset}
        onClearWorkspace={onClearUserPresets}
        showActivateAudioContext={showActivateAudioContext}
        activateAudioContext={activateAudioContext}
        onRevertBuiltin={onRevertBuiltin}
        onRevertUser={onRevertUser}
        canCommitModulation={canCommitModulation}
        onCommitCurrentModulation={onCommitCurrentModulation}
        onSaveActionStateChange={setTuningSaveActionState}
        onPrimarySaveVisibilityChange={setPrimaryTuningSaveVisible}
      />
      <Scale
        onChange={onChange}
        onAtomicChange={onAtomicChange}
        settings={effectiveScaleSettings}
        rawSettings={settings}
        heji_names={heji_names}
        heji_names_table={heji_names_table}
        modulation_transposition_cents={modulation_transposition_cents}
        modulation_display_active={modulation_display_active}
        heji_anchor_label_eff={heji_anchor_label_eff}
        heji_anchor_ratio_eff={heji_anchor_ratio_eff}
        heji_supported={heji_supported}
        heji_warning={heji_warning}
        onImport={onImport}
        importCount={importCount}
        keysRef={keysRef}
        keysReadyRevision={keysReadyRevision}
        tuningSaveActionState={tuningSaveActionState}
        primaryTuningSaveVisible={primaryTuningSaveVisible}
        hasMusicalSurface={hasMusicalSurface}
        exportTuning={() => tuningExportFile(effectiveTuningLibrarySettings, currentModulationLibrary)}
        degreeFilters={hasMusicalSurface && (
          <ScaleDegreeFilters
            settings={settings}
            snapshots={snapshots}
            tuningRuntime={tuningRuntime}
            includeZero={snapshotIncludeZero}
            onSaveTuningFilters={onSaveTuningFilters}
            onDegreeFilterChange={onDegreeFilterChange}
          />
        )}
      />
      <Layout
        controllerId={layoutControllerId}
        onChange={onChange}
        settings={settings}
        hasMusicalSurface={hasMusicalSurface}
      />
    </div>
  );
};
export default Settings;
