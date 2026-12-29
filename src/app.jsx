import { compactWidth, shortLandscape as landscapeQuery, phoneOverlay } from "./shared/ui/layout-queries.js";
import { MIN_HEX_SIZE, scaleHexSizeForScreen } from "./shared/keyboard/hex-size.js";
import { soundState } from "./shared/workspace/sound-state.js";
import { captureDefaultSound, resolveDefaultSound } from "./sequencer_tab/library/default-sound.js";
import RestoreOnReload from "./shared/ui/restore-on-reload.jsx";
import MasterOutputBar from "./shared/ui/master-output-bar.jsx";
import { registerWorkspaceSource } from "./shared/workspace/workspace-source.js";
import { restoresOnReload, subscribeRestorePreferences } from "./shared/persistence/restore-preferences.js";
import { createSoundSelector } from "./shared/audio/sound-selector.js";
import { useLaunchControlXL } from "./shared/controllers/use-launch-control-xl.js";
import { rememberFilterSelection, resolveFilterBinding, resolveSnapshotFilter } from "./shared/controllers/filter-keybindings.js";
import { controllerDegreeFilter, includeZeroFor } from "./shared/controllers/active-degree-filter.js";
import { saveControllerPref as persistMidiControllerPref } from "./shared/input/controller-anchor.js";
import { applyMidiBindingSetting } from "./shared/input/midi-setting-bindings.js";
import { exquisButtonInput } from "./shared/input/exquis-control-bindings.js";
import { useDisplayTooltips } from "./shared/ui/display-tooltips.js";
import { adjacentRecord, canvasControls, snapBinding } from "./shared/input/workspace-bindings.js";
import { orderedLibrary } from "./shared/persistence/library-order.js";
import { builtinTunings } from "./hexatone_tab/preset-tunings/index.js";
import { cachedUserTunings } from "./hexatone_tab/user-tunings.js";
import { activateButtonByKey, navigateTabs } from "./shared/ui/canvas-keyboard-focus.js";
import { handleSidebarMenuClick } from "./shared/ui/sidebar-menu-focus.js";
import { useBoundEngineSwitches } from "./shared/audio/use-bound-engine-switches.js";
import { useKeybindings } from "./shared/input/use-keybindings.js";
import { computerKeyboard } from "./shared/input/keybindings.js";
import { useKeyboardPresent } from "./shared/ui/keyboard-presence.js";
import { BoundControlColors, KeybindingDialog } from "./shared/input/binding-controls.jsx";
import { PageDialogHost, askConfirm } from "./shared/ui/page-dialog.jsx";
import { isTextEntryElement, sidebarEntryProps } from "./shared/ui/text-entry.js";
import { isAppleTouchDevice } from "./shared/ui/device.js";
/**
 * src/app.jsx
 *
 * Main application shell for PLAINSOUND HEXATONE.
 *
 * This file composes the major runtime layers: persisted settings, tuning
 * normalization, keyboard/synth wiring, controller integration, manual/help
 * surfaces, and the two primary workspaces (Hexatone and Sequencer). It is the
 * orchestration boundary where domain modules are combined into the running app.
 */
import { Fragment } from "preact";
import { Suspense, lazy } from "preact/compat";
import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "preact/hooks";
import { canLoadColdSoundfont, readPerformanceBanks } from "./shared/audio/fluidsynth/performance-banks.js";
import { peekFluidSynthEngine, stopFluidSynthEngine } from "./shared/audio/fluidsynth/index.js";
import { fluidSynthDeclined, setFluidSynthDeclined, rememberSoundSession, restoreSoundOnReload } from "./shared/persistence/io-reload-policy.js";

import Keyboard from "./shared/keyboard/index.js";
import { createExquisAppModeLifecycle, releaseExpiredExquisInput } from "./shared/controllers/exquis-app-mode-lifecycle.js";
import { sendLumatoneBlankLayout } from "./shared/keyboard/keys-controller-leds.js";
import { ensureSharedAudioContext, peekSharedAudioContext, resumeSharedAudioFromGesture } from "./shared/audio/shared-context.js";
import { primeSharedSampleAudio } from "./shared/audio/sample/prime-shared-audio.js";
import { bringPaletteToFront } from "./shared/ui/palette-stacking.js";
import { retainPalettePosition, watchPaletteLayout } from "./shared/ui/palette-layout.js";
import { normalizeColors, normalizeStructural } from "./shared/persistence/normalize-settings.js";
import { instruments } from "./shared/audio/sample/instruments.js";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "./shared/tuning/workspace.js";
import {
  deriveActiveHejiFrame,
  deriveBaseHejiFrame,
  deriveCurrentFundamentalSummary,
  deriveHejiLabelsForFrame,
  deriveModulationSummaryText,
  hasActiveModulationHistory,
  modulationHistoryKey,
  modulationEntryDisplayText,
  modulationRouteLabelPair,
  presetModulationSnapshot,
  snapshotModulationState,
} from "./shared/tuning/modulation-frame-runtime.js";
import { commitModulationHistoryToPreset } from "./shared/tuning/commit-modulation.js";
import { refitRoute, remapRoutes, routeKey, unfitRoutes } from "./shared/tuning/route-fit.js";

import useSynthWiring from "./shared/audio/use-synth-wiring.js";
import { createTransportClock } from "./sequencer_tab/transport/transport-clock.js";
import useAudioRecovery, { audioRunsWithoutGesture, canJudgeAudioWithoutGesture } from "./shared/audio/use-audio-recovery.js";
import { needsMobileBackgroundRecovery } from "./shared/audio/background-policy.js";
import useScreenWakeLock from "./shared/ui/use-screen-wake-lock.js";
import MissingSoundfontAlert from "./shared/audio/missing-soundfont-alert.jsx";
import { setLoadNowPreparation, setLoadNowStopsPlayback } from "./shared/audio/audio-suspension.js";
import { audioBannerState } from "./shared/audio/audio-banner-state.js";
import useAudioAttempt from "./shared/audio/use-audio-attempt.js";
import AudioRecoveryAlert from "./shared/audio/recovery-alert.jsx";
import { useMidiGuardian } from "./shared/midi/use-midi-guardian.js";
import useDeferredModulationHistory from "./shared/tuning/use-deferred-modulation-history.js";
import {
  useQuery,
  ExtractInt,
  ExtractString,
  ExtractFloat,
  ExtractBool,
  ExtractJoinedString,
  ExtractModulationLibrary,
  ExtractTuningFilters,
} from "./shared/workspace/use-query.js";
import usePresets, { SCALE_KEYS_TO_CLEAR } from "./shared/workspace/use-presets.js";
import {
  buildQuerySpec,
  buildRegistryDefaults,
  PRESET_SKIP_KEYS,
  STORED_KEYS,
} from "./shared/persistence/settings-registry.js";
import { settingsImpactKey, settingsImpactSnapshot } from "./shared/persistence/settings-impact-registry.js";
import useImport from "./shared/workspace/use-import.js";
import { applyMixerParameter, OSC_LAYER_KEYS } from "./shared/audio/sound-mixer.js";
import { useSoundRecall, useSoundSession } from "./shared/audio/use-sound-session.js";
import useSettingsChange from "./shared/workspace/use-settings-change.js";
import sessionDefaults from "./shared/persistence/session-defaults.js";
import {
  linnstrumentBypassAllocation,
  resolveMpeInputEnabled,
  detectController,
  getControllerById,
} from "./shared/controllers/registry.js";
import { INCOMING_TUNING_TARGET, usesScaleMapping } from "./shared/input/input-mode.js";
import Credits from "./credits.js";
import LoadingIcon from "./loading-icon.jsx";
import {
  addTempoRamp,
  addRepeatSpan,
  addSequenceBarMarker,
  addSequenceRepeatMarker,
  addSequenceTempoMarker,
  moveSequenceBarMarker,
  updateSequenceBarMarker,
  updateSequenceRepeatMarker,
  updateSequenceTempoMarker,
} from "./sequencer_tab/editor/structure-editing.js";
import {
  SEQUENCE_WORKSPACE_STORAGE_KEY,
  loadSequenceWorkspaceFromSession,
  createSequenceWorkspaceSessionWriter,
} from "./sequencer_tab/library/session-persistence.js";
import { CALCULATOR_WORKSPACE_STORAGE_KEY } from "./calc_tab/session-persistence.js";
import {
  buildLoadedSequenceWorkspace,
  buildRestoredSequenceWorkspace,
  defaultSequenceBars,
  defaultSequenceTempi,
} from "./sequencer_tab/workspace-runtime.js";
import { effectiveExquisLayout } from "./shared/controllers/exquis-layout.js";
import { sequenceWorkspaceTransition } from "./sequencer_tab/workspace-transition.js";
import { presentSnapshotPalette, revealSnapshotPalette } from "./sequencer_tab/snapshot-palette-presenter.js";
import {
  effectiveManualSnapshotArticulation,
  normalizeManualArpeggiation,
} from "./sequencer_tab/manual-snapshot-arpeggiation.js";
import {
  planManualSnapshotFormation,
  planManualSnapshotRelease,
} from "./sequencer_tab/manual-snapshot-gesture-planner.js";
import { createManualSnapshotGestureRuntime } from "./sequencer_tab/manual-snapshot-gesture-runtime.js";
import {
  appendSnapshotToWorkspace,
  buildClearedSequenceWorkspaceState,
  deleteSnapshotRangeFromWorkspace,
  deleteSnapshotFromWorkspace,
  duplicateSnapshotInWorkspace,
  insertSnapshotCopyBlock,
  moveSnapshotRangeInWorkspace,
  moveSnapshotInWorkspace,
  resetSnapshotDescriptionInWorkspace,
  updateSnapshotsInWorkspace,
} from "./sequencer_tab/snapshot-workspace-runtime.js";
import { captureSequencePitchFrame } from "./sequencer_tab/pitch-frame.js";
import {
  appendPersistedTimedTransportDiagnostic,
  isTimedTransportDiagnosticsEnabled,
} from "./debug/timed-transport-diagnostics.js";
import {
  appendPersistedSequenceRuntimeDiagnostic,
  isSequenceRuntimeDiagnosticsEnabled,
} from "./debug/sequence-runtime-diagnostics.js";
import {
  appendPersistedSequencerCrashDiagnostic,
  createSequencerDiagnosticTransactionId,
  getActiveSequencerDiagnosticTransaction,
  isSequencerCrashDiagnosticsEnabled,
  loadPersistedSequencerCrashDiagnostics,
  readSequencerDiagnosticMemory,
} from "./debug/sequencer-crash-diagnostics.js";
import { buildSnapshotDisplayDescription } from "./sequencer_tab/labels.js";
import { reverseCueNotes } from "./sequencer_tab/trigger-groups.js";
import { deriveSequenceLegatoFlags, normalizeSequenceLegatoMode } from "./sequencer_tab/legato.js";
import ChordSnapControls from "./sequencer_tab/chord-snap-controls.jsx";
import {
  INCOMING_DEFAULT_ADAPT, INCOMING_DEFAULT_DEVIATION, INCOMING_DEFAULT_DRIFT, INCOMING_DEFAULT_FIRST_PULL, INCOMING_DEFAULT_FRAME_ORDER, INCOMING_DEFAULT_HOMEWARD, INCOMING_DEFAULT_MOD_COST, INCOMING_DEFAULT_MOD_DEPTH,
  INCOMING_DEFAULT_MOD_STEPS, INCOMING_DEFAULT_PROTECT, INCOMING_DEFAULT_RADIUS, INCOMING_DEFAULT_SUBSTITUTE, INCOMING_DEFAULT_WINDOW_MS,
} from "./shared/keyboard/incoming-snap-drift.js";
import { framesAtDepth, snapFrames, stopSubstitutes, warmSubstitutes } from "./shared/tuning/adaptive/frames.js";
import { CHORD_RADIUS_HARMONIC } from "./shared/tuning/adaptive/radius.js";
import { DEFAULT_CHORD_PROTECT } from "./shared/tuning/adaptive/protect.js";
import { CHORD_SEARCH_MAX_NOTES, CHORD_SEARCH_MAX_SCALE, DEFAULT_CHORD_DRIFT } from "./shared/tuning/adaptive/chord-search.js";
import { createChordSnapScheduler, chordPrefetchIndices } from "./sequencer_tab/chord-snap-scheduler.js";
import { noteIdentity as sequenceNoteIdentity } from "./sequencer_tab/value-runtime.js";
import {
  remapSequenceSnapshotsToRuntime,
  resolveLiveSequencePitch,
  resolveSequenceSnapRuntime,
  withSequenceSnapGroup,
  prepareSequenceChord,
} from "./sequencer_tab/runtime-pitch-map.js";
import { keepOutputReference, liveTuningFields, outputSettingsFor, pruneOutputReference }
  from "./shared/tuning/pitch-reference.js";
import { createSequenceRuntimeModelBuilder } from "./sequencer_tab/runtime-model.js";
import { buildCueExpandedSnapshotIdsAt } from "./sequencer_tab/view-runtime.js";
import { clearPendingTransportSelection, isSequenceEnd } from "./sequencer_tab/transport/transport-selection.js";
import {
  buildCommittedSequencePlaybackState,
  buildStoppedSequenceTransportState,
  buildTimedPlaybackUiResetState,
  resolveManualPlaybackStopTransportState,
  resolvePendingCueTransportState,
  resolvePendingSnapshotTransportState,
  resolveWorkspaceMutationTransportState,
} from "./sequencer_tab/transport/transport-intent-runtime.js";
import {
  applyPlaybackPitchOffsetToNotes,
  applySequenceTimbreModWheelToNotes,
  clampSequenceTimbreModWheel,
  clampSequencePlaybackPitchCents,
  clampSequencePlaybackSpeed,
  NEUTRAL_SEQUENCE_TIMBRE_MOD_WHEEL,
} from "./sequencer_tab/transport/playback-modifiers-runtime.js";
import { advanceCueIndexWithRepeats } from "./sequencer_tab/transport/repeat-playback-runtime.js";
import { buildDependencyToken } from "./sequencer_tab/dependency-token.js";
import { reuseEquivalentDisplaySnapshots } from "./sequencer_tab/display-snapshot-stability.js";
import {
  applySequenceTimbreModWheelToActiveSnapshotHexes,
  retuneActiveSnapshotHexes,
  remapActiveSnapshotHexes,
  retuneSnapshotHexes,
} from "./sequencer_tab/snapshots.js";

const APP_QUERY_SPEC = buildQuerySpec({
  int: ExtractInt,
  float: ExtractFloat,
  bool: ExtractBool,
  string: ExtractString,
  joined: ExtractJoinedString,
  modulation: ExtractModulationLibrary,
  filters: ExtractTuningFilters,
});
const APP_SETTINGS_DEFAULTS = {
  ...buildRegistryDefaults(),
  ...sessionDefaults,
  // A musical surface only exists after a tuning is loaded or created.
  name: "",
  description: "",
  scale: null,
  note_names: null,
  note_colors: null,
};

const BindTab = lazy(() => import("./bind_tab/BindTab.jsx"));
const ManualSidebar = lazy(() => import("./manual/manual-sidebar.jsx"));
const Settings = lazy(() => import("./hexatone_tab/HexatoneTab.jsx"));
const IOSettings = lazy(() => import("./shared/ui/io-settings.jsx"));
const CalculatorTab = lazy(() => import("./calc_tab/CalcTab.jsx"));
const Sequencer = lazy(() => import("./sequencer_tab/SequencerTab.jsx"));
// Lazy controller imports keep optional hardware paths out of the initial app
// shell until the relevant controller/runtime actually needs them.
const loadExquisLEDs = (() => {
  let promise = null;
  return () => (promise ??= import("./shared/controllers/exquis-leds.js"));
})();
const loadLumatoneLEDs = (() => {
  let promise = null;
  return () => (promise ??= import("./shared/controllers/lumatone-leds.js"));
})();
const loadLinnstrumentUserFirmware = (() => {
  let promise = null;
  return () => (promise ??= import("./shared/controllers/linnstrument-user-firmware.js"));
})();
const loadHakenController = (() => {
  let promise = null;
  return () => (promise ??= import("./shared/controllers/hakenaudio.js"));
})();

export function applyReloadPersistencePolicy({
  navigationType = performance.getEntriesByType("navigation")[0]?.type,
  // Shorthand for both areas (tests and callers that treat them together).
  shouldPersist,
  restoreTunings = shouldPersist ?? restoresOnReload("tunings"),
  restoreSequences = shouldPersist ?? restoresOnReload("sequences"),
} = {}) {
  // Reading position is session-only, just like other sidebar scroll positions.
  // Remove stale Manual link targets before rendering so neither the browser nor
  // ManualSidebar replays an old anchor on reload. Fresh bookmarked navigation
  // and in-app cross-references still honour their hashes.
  if (navigationType === "reload" && window.location.hash.startsWith("#manual-")) {
    const url = new URL(window.location.toString());
    url.hash = "";
    history.replaceState(history.state, "", url);
  }
  if (navigationType !== "reload") return;

  // Clear musical workspace state only. MIDI access and auto-send intent are
  // governed independently by the I/O reload policy before defaults are read.
  if (!restoreSequences) sessionStorage.removeItem(SEQUENCE_WORKSPACE_STORAGE_KEY);
  if (restoreTunings) return;
  // SCALE_KEYS_TO_CLEAR covers all scale/preset keys. The calculator follows
  // the tuning it was given.
  const extraKeysToClear = [
    "hexatone_preset_source",
    "hexatone_preset_name",
    CALCULATOR_WORKSPACE_STORAGE_KEY,
  ];
  [...SCALE_KEYS_TO_CLEAR, ...extraKeysToClear].forEach((key) => sessionStorage.removeItem(key));

  if (window.location.search.length > 0) {
    const url = new URL(window.location.toString());
    for (const key of Object.keys(APP_QUERY_SPEC)) url.searchParams.delete(key);
    if (url.href !== location.href) history.replaceState({}, "Hexatone WebApp", url);
  }
}

export const RELOAD_WORKSPACE_TAB_KEY = "hexatone_reload_workspace_tab";
const RELOADABLE_WORKSPACE_TABS = new Set(["sequencer", "calculator", "sounds", "midi", "bind", "manual"]);

export function loadReloadWorkspaceTab(storage = globalThis.sessionStorage) {
  try {
    const savedTab = storage?.getItem(RELOAD_WORKSPACE_TAB_KEY);
    const storedTab = savedTab === "io" ? "sounds" : savedTab;
    // Tab navigation is independent of settings restoration. I/O may reset its
    // settings on reload without sending the user to a different workspace.
    return RELOADABLE_WORKSPACE_TABS.has(storedTab) ? storedTab : "hexatone";
  } catch {
    return "hexatone";
  }
}

export function saveReloadWorkspaceTab(workspaceTab, storage = globalThis.sessionStorage) {
  try {
    if (RELOADABLE_WORKSPACE_TABS.has(workspaceTab)) {
      storage?.setItem(RELOAD_WORKSPACE_TAB_KEY, workspaceTab);
    } else {
      storage?.removeItem(RELOAD_WORKSPACE_TAB_KEY);
    }
  } catch {
    // Navigation state is optional when browser storage is unavailable.
  }
}

// On browser refresh (not initial load), clear scale/preset sessionStorage unless
// the user has opted into "Restore last preset on page reload".
applyReloadPersistencePolicy();

export const Loading = () => <LoadingIcon />;

function SidebarLoadingFallback() {
  return (
    <div className="app-shell__sidebar-loading">
      <LoadingIcon />
    </div>
  );
}

function buildLumatoneAutoSyncKey({
  lumatoneInId,
  lumatoneOutId,
  name,
  referenceDegree,
  fundamental,
  noteColors,
  keyLabels,
  scale,
  equivInterval,
  centerDegree,
  rSteps,
  drSteps,
  anchorNote,
  anchorChannel,
}) {
  return [
    lumatoneInId ?? "no-in",
    lumatoneOutId ?? "no-out",
    name ?? "",
    referenceDegree ?? "",
    fundamental ?? "",
    noteColors ?? "",
    keyLabels ?? "",
    scale ?? "",
    equivInterval ?? "",
    centerDegree ?? "",
    rSteps ?? "",
    drSteps ?? "",
    anchorNote ?? "",
    anchorChannel ?? "",
  ].join("|");
}

function modulationSnapshotKey(snapshot) {
  if (!snapshot) return "";
  const currentRoute = snapshot.currentRoute;
  const lastDecision = snapshot.lastDecision;
  return [
    snapshot.mode ?? "",
    snapshot.sourceDegree ?? "",
    snapshot.targetDegree ?? "",
    snapshot.strategy ?? "",
    snapshot.geometryMode ?? "",
    snapshot.historyIndex ?? 0,
    modulationHistoryKey(snapshot.history ?? []),
    currentRoute
      ? [
          currentRoute.sourceDegree ?? "",
          currentRoute.targetDegree ?? "",
          currentRoute.count ?? 0,
          currentRoute.transpositionDeltaCents ?? "",
        ].join(":")
      : "",
    lastDecision
      ? [lastDecision.type ?? "", lastDecision.reason ?? "", lastDecision.articulation ?? ""].join(
          ":",
        )
      : "",
  ].join("|");
}

export function bindControllerLedRefs(keys, bindings = {}, options = {}) {
  if (!keys) return;
  const { eagerSync = true } = options;

  if (Object.prototype.hasOwnProperty.call(bindings, "lumatone")) {
    keys.lumatoneLEDs = bindings.lumatone;
    if (eagerSync && bindings.lumatone && keys.settings?.lumatone_led_sync) {
      keys.autoSyncLumatoneLEDs?.();
    }
  }

  if (Object.prototype.hasOwnProperty.call(bindings, "exquis")) {
    keys.exquisLEDs = bindings.exquis;
    if (eagerSync && bindings.exquis?.ready && keys.settings?.exquis_led_sync) {
      keys.syncExquisLEDs?.();
    }
  }

  if (Object.prototype.hasOwnProperty.call(bindings, "linnstrument")) {
    keys.linnstrumentLEDs = bindings.linnstrument;
  }
}

export function sendLumatoneColorsNow(keys, leds) {
  if (!keys || !leds || typeof keys.syncLumatoneLEDs !== "function") return false;
  // The driver lifecycle and the Keys lifecycle are intentionally independent.
  // Re-assert the current driver at the user-action boundary so a port change or
  // Keys reconstruction cannot turn the manual send into a silent no-op.
  bindControllerLedRefs(keys, { lumatone: leds }, { eagerSync: false });
  return keys.syncLumatoneLEDs() !== false;
}

// Deduplicate requests; the driver retains unfinished setup until ACK completion.
const lumatoneAutomaticLayoutRequests = new WeakSet();

export function resetLumatoneAutomaticLayout(leds) {
  if (leds) lumatoneAutomaticLayoutRequests.delete(leds);
}

export function autoSyncLumatoneSurface({ keys, leds, scale, eligible = true }) {
  if (!leds || !eligible) return false;
  if (!Array.isArray(scale) || scale.length === 0) {
    const sent = sendLumatoneBlankLayout(leds);
    if (sent) lumatoneAutomaticLayoutRequests.add(leds);
    return sent;
  }
  if (!keys) return false;
  bindControllerLedRefs(keys, { lumatone: leds }, { eagerSync: false });
  if (keys._canAutoSendLumatoneColors?.() === false) return false;
  if (!lumatoneAutomaticLayoutRequests.has(leds)) {
    if (!keys.sendLumatoneLayoutAndColours?.()) return false;
    lumatoneAutomaticLayoutRequests.add(leds);
    return true;
  }
  keys.autoSyncLumatoneLEDs?.();
  return true;
}

function readCssPxVar(name) {
  if (typeof window === "undefined") return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getDefaultModulationPalettePos() {
  if (typeof window === "undefined") return { x: 18, y: 58 };
  // Reserve the sidebar button's horizontal space when palettes move left.
  const buttonRight = document.getElementById("sidebar-button")?.getBoundingClientRect().right ?? 0;
  const leftMargin = Math.max(18, Math.ceil(buttonRight + 16));
  const isLandscape =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(orientation: landscape)").matches
      : window.innerWidth > window.innerHeight;
  const isPhoneLandscape = window.innerHeight <= 500 && isLandscape;
  if (isPhoneLandscape) {
    const rightInset = readCssPxVar("--safe-area-right");
    const topInset = readCssPxVar("--safe-area-top");
    return {
      x: Math.max(16, window.innerWidth - rightInset - 258),
      y: Math.max(12, topInset + 14),
    };
  }
  if (window.innerWidth > 480) {
    const sidebar = document.getElementById("sidebar");
    const sidebarRect = sidebar?.getBoundingClientRect();
    const sidebarVisibleRight = sidebarRect && sidebarRect.right > 80 ? sidebarRect.right : 0;
    if (sidebarVisibleRight > 0) {
      const gap = 16;
      const fallbackX = leftMargin;
      const modulationPalette = document.getElementById("modulation-palette");
      const measuredPaletteWidth = modulationPalette?.getBoundingClientRect().width;
      const paletteWidth = measuredPaletteWidth > 0 ? measuredPaletteWidth : 340;
      const maxX = Math.max(fallbackX, window.innerWidth - paletteWidth - gap);
      const preferredX = Math.round(sidebarVisibleRight + gap);
      return {
        x: preferredX <= maxX ? preferredX : fallbackX,
        y: 58,
      };
    }
  }
  return { x: leftMargin, y: 58 };
}

function getDefaultSnapshotPalettePos() {
  if (typeof window === "undefined") return { x: 18, y: 220 };
  const modulationPalette = document.getElementById("modulation-palette");
  const modulationRect = modulationPalette?.getBoundingClientRect();
  if (modulationRect && modulationRect.width > 0 && modulationRect.height > 0) {
    return {
      x: Math.round(modulationRect.left),
      y: Math.round(modulationRect.bottom + 22),
    };
  }
  if (window.innerWidth > 480) {
    const sidebarRect = document.getElementById("sidebar")?.getBoundingClientRect();
    const sidebarVisibleRight = sidebarRect && sidebarRect.right > 80 ? sidebarRect.right : 0;
    if (sidebarVisibleRight > 0) {
      const gap = 16;
      const buttonRight = document.getElementById("sidebar-button")?.getBoundingClientRect().right ?? 0;
      const fallbackX = Math.max(18, Math.ceil(buttonRight + 16));
      const snapshotRect = document.getElementById("snapshot-palette")?.getBoundingClientRect();
      const paletteWidth = snapshotRect?.width > 0 ? snapshotRect.width : 180;
      const maxX = Math.max(fallbackX, window.innerWidth - paletteWidth - gap);
      return {
        x: Math.min(Math.round(sidebarVisibleRight + gap), maxX),
        y: 234,
      };
    }
  }
  const modulationDefault = getDefaultModulationPalettePos();
  return {
    x: modulationDefault.x,
    y: modulationDefault.y + 176,
  };
}

export {
  modulationCurrentSummaryDisplay,
  modulationRouteLabelPair,
} from "./shared/tuning/modulation-frame-runtime.js";
export { getDefaultSnapshotPalettePos };

const ua = navigator.userAgent;
const isFirefoxIOS = /FxiOS/.test(ua);
const isChromiumToken = /Chrome|Chromium|CriOS|EdgiOS|EdgA|Edg\/|OPiOS/.test(ua);
const isSafariOnly = /Safari/.test(ua) && !isChromiumToken && !/Firefox/.test(ua) && !isFirefoxIOS; // Firefox on iOS uses FxiOS token, not "Firefox"
const isIOS = isAppleTouchDevice();
const isMIDIWeb = /MIDIWeb/.test(ua);
// Banner messages rendered in JSX (not alert()) so links are clickable.
// showBanner: null = no banner, "ios" = iOS MIDI warning, "safari" = Safari warning.
const BANNER_KEY_VERSION = "v1";
const ROTATION_DEBUG_STORAGE_KEY = "hexatone_rotation_debug";
const getBannerSessionKey = (bannerKey) =>
  `hexatone_banner_${bannerKey}_${BANNER_KEY_VERSION}_hidden_session`;
const getBannerDismissKey = (bannerKey) =>
  `hexatone_banner_${bannerKey}_${BANNER_KEY_VERSION}_dismissed`;
const getRotationDebugDefault = () =>
  isIOS &&
  typeof localStorage !== "undefined" &&
  localStorage.getItem(ROTATION_DEBUG_STORAGE_KEY) === "true";

function getBannerCandidate() {
  return isIOS && !isMIDIWeb ? "ios" : isSafariOnly ? "safari" : null;
}

function getInitialBanner() {
  const candidate = getBannerCandidate();
  if (!candidate) return null;
  if (localStorage.getItem(getBannerDismissKey(candidate)) === "true") return null;
  if (sessionStorage.getItem(getBannerSessionKey(candidate)) === "true") return null;
  return candidate;
}

const MANUAL_VIEW_DEFAULT_SECTIONS = {
  main: "About",
  hexatone: "HEXATONE Tab",
  sequencer: "SEQUENCER Tab",
  sounds: "SOUNDS and MIDI tabs",
  midi: "SOUNDS and MIDI tabs",
  calculator: "CALC tab",
  bind: "BIND tab",
};

// Sequence snapshots store absolute MIDI pitches, so their playback does not
// require a loaded Hexatone tuning. Keys still needs a small valid tuning shape
// to own voices and fan them out to the configured synth graph. This runtime is
// hidden and is used only until the user loads a real musical surface.
const SEQUENCE_PLAYBACK_FALLBACK_TUNING = Object.freeze({
  scale: [0],
  equivInterval: 1200,
  equivSteps: 1,
  degree0toRefAsArray: [0, 1],
  degreeIntervals: null,
  equaveInterval: null,
  equaveCents: 1200,
});

// App is the orchestration boundary: below this point persisted settings are
// normalized into the live runtime slices consumed by Keyboard, Settings, and
// Sequencer.
const App = () => {
  const [displayTooltips, setDisplayTooltips] = useDisplayTooltips();
  const [ready, setReady] = useState(false);
  const [soundfontOperationActive, setSoundfontOperationActive] = useState(false);
  const [workspaceTab, setWorkspaceTab] = useState(loadReloadWorkspaceTab);
  const transportCommandsRef = useRef(null);
  const ioTransportTargetRef = useRef(null);
  // I/O and Calculator are auxiliary views over the current musical workspace.
  // Keeping the underlying workspace separate lets a running sequence continue
  // while sound/routing controls or pitch calculations are visible.
  const [performanceWorkspaceTab, setPerformanceWorkspaceTab] = useState(() =>
    workspaceTab === "sequencer" || ["sounds", "midi"].includes(workspaceTab) ? "sequencer" : "hexatone",
  );
  const [inlineManualView, setInlineManualView] = useState(null);
  const [manualSectionTitles, setManualSectionTitles] = useState(MANUAL_VIEW_DEFAULT_SECTIONS);
  const sidebarRef = useRef(null);
  const manualScrollPositionsRef = useRef({
    main: 0,
    hexatone: 0,
    sequencer: 0,
    sounds: 0,
    midi: 0,
    calculator: 0,
  });
  const activeManualView = workspaceTab === "manual" ? "main" : inlineManualView;
  const workspaceScrollPositionsRef = useRef({});
  useLayoutEffect(() => {
    // The sidebar is shared DOM, but each workspace owns its viewing position.
    // Manual views retain their separate section-specific scroll handling.
    if (!activeManualView && sidebarRef.current) {
      sidebarRef.current.scrollTop = workspaceScrollPositionsRef.current[workspaceTab] ?? 0;
    }
  }, [workspaceTab, activeManualView]);
  // Performance shortcuts remain available alongside the full sequence list.
  const snapshotPaletteVisible = !inlineManualView;
  const performancePalettesVisible = snapshotPaletteVisible;
  const [userHasInteracted, setUserHasInteracted] = useState(false);
  // A gesture that starts audio (a tap on the banner, Retry, or the first
  // interaction's wake) opens one attempt: the banner shows "Starting audio…"
  // from the gesture until audio runs, or for 15 s after its work returns,
  // and never asks for the tap meanwhile. useAudioRecovery is set up below:
  // its readiness check reaches the attempt through this ref.
  const audioStillStartingRef = useRef(() => false);
  // Its steps, with times, go to the audio report (set below too).
  const audioAttemptRecordRef = useRef(null);
  const audioAttempt = useAudioAttempt(() => audioStillStartingRef.current(),
    { onPhase: (name, detail) => audioAttemptRecordRef.current?.(name, detail) });
  const { begin: beginAudioAttempt, end: endAudioAttempt } = audioAttempt;
  // While the audio banner says "Tap anywhere", any tap or key press outside
  // the banner starts or restarts audio. Set each render from the banner state.
  const audioBannerTapRef = useRef(null);
  useEffect(() => {
    const tap = event => {
      if (!event.isTrusted || event.repeat || event.target?.closest?.(".audio-recovery-alert")) return;
      // Opening a menu or typing in a field is not a request to start audio,
      // and a restart would move focus and close the menu.
      if (event.target?.closest?.("select, option, input, textarea, label, [contenteditable]")) return;
      void audioBannerTapRef.current?.();
    };
    window.addEventListener("pointerup", tap, true);
    window.addEventListener("keydown", tap, true);
    return () => {
      window.removeEventListener("pointerup", tap, true);
      window.removeEventListener("keydown", tap, true);
    };
  }, []);
  const [showRotationDebug, setShowRotationDebug] = useState(getRotationDebugDefault);
  const [rotationDebugEvents, setRotationDebugEvents] = useState([]);
  const [, setRotationSettleRevision] = useState(0);
  const [banner, setBanner] = useState(getInitialBanner);
  const [landscapeSafeSide, setLandscapeSafeSide] = useState("none");
  const [textEntryActive, setTextEntryActive] = useState(false);
  const [viewportKeyboardOpen, setViewportKeyboardOpen] = useState(false);
  const keysRef = useRef(null); // live Keys instance for imperative color updates
  const keybindingsRef = useRef(null); // binding manager; PANIC ends held binding gestures
  const [keysReadyRevision, setKeysReadyRevision] = useState(0);
  const activeInputControllerIdRef = useRef(null);
  const getActiveControllerId = useCallback(() => activeInputControllerIdRef.current ?? undefined, []);
  const synthRef = useRef(null); // live synth instance for imperative volume/mute control
  const viewportBaselineRef = useRef(0);
  const audioNeedsHardRefreshRef = useRef(false);
  const audioWakePromiseRef = useRef(null);

  // Session / lifecycle bootstrap.
  useEffect(() => {
    saveReloadWorkspaceTab(workspaceTab);
  }, [workspaceTab]);

  const rememberManualScrollPosition = useCallback(() => {
    if (!activeManualView) return;
    const sidebar = sidebarRef.current;
    if (sidebar) manualScrollPositionsRef.current[activeManualView] = sidebar.scrollTop;
  }, [activeManualView]);
  const openManualWorkspace = useCallback(() => {
    rememberManualScrollPosition();
    setInlineManualView(null);
    setWorkspaceTab("manual");
  }, [rememberManualScrollPosition]);
  const openInlineManual = useCallback(
    (nextManualView) => {
      rememberManualScrollPosition();
      // Contextual help is an entry point to this tab's documentation, not a
      // continuation of the last place visited through its table of contents.
      manualScrollPositionsRef.current[nextManualView] = 0;
      setManualSectionTitles(current => ({
        ...current, [nextManualView]: MANUAL_VIEW_DEFAULT_SECTIONS[nextManualView],
      }));
      setInlineManualView(nextManualView);
    },
    [rememberManualScrollPosition],
  );
  const closeInlineManual = useCallback(() => {
    rememberManualScrollPosition();
    setInlineManualView(null);
  }, [rememberManualScrollPosition]);
  const rememberManualSection = useCallback(
    (sectionTitle) => {
      if (!activeManualView) return;
      setManualSectionTitles((current) => ({
        ...current,
        [activeManualView]: sectionTitle,
      }));
    },
    [activeManualView],
  );
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return undefined;

    const markAudioStale = () => {
      audioNeedsHardRefreshRef.current = true;
      keysRef.current?.releaseActiveBrowserNotes?.();
    };
    const revealSidebarOnReturn = () => {
      setActive(false);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (needsMobileBackgroundRecovery()) markAudioStale();
        return;
      }
      if (document.visibilityState === "visible") {
        if (isIOS) revealSidebarOnReturn();
      }
    };
    const onPageShow = (event) => {
      // pageshow also fires on an ordinary initial load / reload. Only treat
      // it as a stale-audio resume path when the page is being restored from
      // the back-forward cache. Normal reload startup should not force the
      // destructive rebuild path on the first manual refresh.
      if (event?.persisted) {
        markAudioStale();
      }
      if (isIOS) revealSidebarOnReturn();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", markAudioStale);
    window.addEventListener("pageshow", onPageShow);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", markAudioStale);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  const noteRotationEvent = useCallback(
    (source) => {
      if (!isIOS) return;
      setRotationSettleRevision((revision) => revision + 1);
      if (!showRotationDebug) return;
      const viewport = window.visualViewport;
      const canvas = keysRef.current?.state?.canvas ?? null;
      const event = {
        at:
          new Date().toLocaleTimeString("en-GB", { hour12: false }) +
          `.${String(Date.now() % 1000).padStart(3, "0")}`,
        source,
        inner: `${window.innerWidth}x${window.innerHeight}`,
        viewport: viewport
          ? `${Math.round(viewport.width)}x${Math.round(viewport.height)} @ ${Math.round(viewport.offsetLeft)},${Math.round(viewport.offsetTop)}`
          : "none",
        canvas: canvas ? `${canvas.width}x${canvas.height}` : "none",
        orientation: window.matchMedia("(orientation: landscape)").matches
          ? "landscape"
          : "portrait",
        sidebarMode: window.matchMedia(compactWidth).matches ? "phone" : "desktop",
        shortLandscape: window.matchMedia(landscapeQuery)
          .matches
          ? "short"
          : "normal",
      };
      setRotationDebugEvents((events) => [...events.slice(-11), event]);
    },
    [showRotationDebug],
  );

  const hideBannerForSession = useCallback((bannerKey) => {
    sessionStorage.setItem(getBannerSessionKey(bannerKey), "true");
    setBanner(null);
  }, []);

  const dismissBanner = useCallback((bannerKey) => {
    localStorage.setItem(getBannerDismissKey(bannerKey), "true");
    sessionStorage.removeItem(getBannerSessionKey(bannerKey));
    setBanner(null);
  }, []);

  useEffect(() => {
    if (activeManualView !== "main") return;
    const sidebar = sidebarRef.current;
    if (sidebar) sidebar.scrollTop = manualScrollPositionsRef.current.main ?? 0;
  }, [activeManualView]);

  useEffect(() => {
    const readPxVar = (name) => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const parsed = parseFloat(raw);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    const updateLandscapeSafeSide = () => {
      const isLandscape = window.matchMedia("(orientation: landscape)").matches;
      if (!isLandscape) {
        setLandscapeSafeSide("none");
        return;
      }

      const leftInset = readPxVar("--safe-area-left");
      const rightInset = readPxVar("--safe-area-right");
      if (leftInset > rightInset && leftInset > 0.5) {
        setLandscapeSafeSide("left");
      } else if (rightInset > leftInset && rightInset > 0.5) {
        setLandscapeSafeSide("right");
      } else {
        setLandscapeSafeSide("none");
      }
    };

    updateLandscapeSafeSide();
    window.addEventListener("resize", updateLandscapeSafeSide);
    window.addEventListener("orientationchange", updateLandscapeSafeSide);
    return () => {
      window.removeEventListener("resize", updateLandscapeSafeSide);
      window.removeEventListener("orientationchange", updateLandscapeSafeSide);
    };
  }, []);

  useEffect(() => {
    const syncTextEntryState = () => {
      setTextEntryActive(isTextEntryElement(document.activeElement));
    };

    syncTextEntryState();
    document.addEventListener("focusin", syncTextEntryState);
    document.addEventListener("focusout", syncTextEntryState);
    return () => {
      document.removeEventListener("focusin", syncTextEntryState);
      document.removeEventListener("focusout", syncTextEntryState);
    };
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    const resetBaseline = () => {
      viewportBaselineRef.current = viewport.height;
      setViewportKeyboardOpen(false);
    };

    const syncViewportKeyboardState = () => {
      const currentHeight = viewport.height;
      const baseline = viewportBaselineRef.current || currentHeight;
      const activeTextEntry = isTextEntryElement(document.activeElement);

      if (!activeTextEntry) {
        if (currentHeight > baseline) viewportBaselineRef.current = currentHeight;
        setViewportKeyboardOpen(false);
        return;
      }

      setViewportKeyboardOpen(baseline - currentHeight > 120);
    };

    resetBaseline();
    viewport.addEventListener("resize", syncViewportKeyboardState);
    window.addEventListener("orientationchange", resetBaseline);
    window.addEventListener("resize", syncViewportKeyboardState);
    return () => {
      viewport.removeEventListener("resize", syncViewportKeyboardState);
      window.removeEventListener("orientationchange", resetBaseline);
      window.removeEventListener("resize", syncViewportKeyboardState);
    };
  }, []);

  useEffect(() => {
    if (!textEntryActive && !viewportKeyboardOpen && keysRef.current) {
      keysRef.current.resizeHandler();
    }
  }, [textEntryActive, viewportKeyboardOpen]);

  useEffect(() => {
    if (!isIOS) return undefined;
    const onOrientationChange = () => noteRotationEvent("orientationchange");
    const onWindowResize = () => noteRotationEvent("window.resize");
    const onViewportResize = () => noteRotationEvent("visualViewport.resize");

    noteRotationEvent("mount");
    window.addEventListener("orientationchange", onOrientationChange);
    window.addEventListener("resize", onWindowResize);
    window.visualViewport?.addEventListener("resize", onViewportResize);
    return () => {
      window.removeEventListener("orientationchange", onOrientationChange);
      window.removeEventListener("resize", onWindowResize);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
    };
  }, [noteRotationEvent]);

  const [settings, setSettings] = useQuery(APP_QUERY_SPEC, APP_SETTINGS_DEFAULTS, [], PRESET_SKIP_KEYS, STORED_KEYS);
  const usesSharedAudio = !!(settings.output_dsf || settings.output_sample || settings.output_fluidsynth);
  const usesLocalSuperSonic = !!(settings.output_osc && settings.osc_local && !settings.osc_server_off);
  // The keyboard keeps the callback it was built with, so the callback reads
  // the current state from a ref. A stale "not yet interacted" would otherwise
  // re-run the first wake, and flash "Starting audio…", on every touch.
  const audioGestureStateRef = useRef({ userHasInteracted, usesSharedAudio });
  audioGestureStateRef.current = { userHasInteracted: audioGestureStateRef.current.userHasInteracted || userHasInteracted, usesSharedAudio };
  const primeAudioFromUserInteraction = useCallback(async () => {
    const gesture = audioGestureStateRef.current;
    // A previous wake may still be pending, or the engine may still be importing.
    // Issue resume before either wait, while Safari recognizes this gesture.
    if (gesture.usesSharedAudio) {
      void resumeSharedAudioFromGesture().catch(() => { /* Retry on the next gesture. */ });
    }
    const needsInitialPrepare = !gesture.userHasInteracted;
    const needsHardRefresh = audioNeedsHardRefreshRef.current;
    if (audioWakePromiseRef.current) {
      await audioWakePromiseRef.current;
      return;
    }
    if (!needsInitialPrepare && !needsHardRefresh) return;
    if (needsInitialPrepare) {
      gesture.userHasInteracted = true;
      setUserHasInteracted(true);
    }
    // Engines can still be coming up when the wake returns.
    beginAudioAttempt();
    const wakePromise = (async () => {
      if (isIOS) {
        await primeSharedSampleAudio();
      }
      if (typeof synthRef.current?.ensureAwake === "function") {
        await synthRef.current.ensureAwake();
      } else if (typeof synthRef.current?.prepare === "function") {
        await synthRef.current.prepare();
      }
      audioNeedsHardRefreshRef.current = false;
    })().finally(() => {
      audioWakePromiseRef.current = null;
      endAudioAttempt();
    });
    audioWakePromiseRef.current = wakePromise;
    await wakePromise;
  }, [beginAudioAttempt, endAudioAttempt]);

  const soundSettingsAtClose = useRef(settings);
  soundSettingsAtClose.current = settings;
  useEffect(() => {
    const save = () => rememberSoundSession(soundSettingsAtClose.current);
    const onVisibility = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const initialiseAudioRef = useRef(null);
  const engineLifecycleRef = useRef({ loading: true });
  const [showSoundfontLoader, setShowSoundfontLoader] = useState(false);
  const [soundfontLookupComplete, setSoundfontLookupComplete] = useState(false);
  const [restoringLocalSoundfont, setRestoringLocalSoundfont] = useState(false);
  const [soundfontRestoreProgress, setSoundfontRestoreProgress] = useState(null);
  // Turning Built-in Sounds on or off in Restore on Reload saves or clears
  // the working sound for the next page.
  const restoreSettingsRef = useRef(settings);
  restoreSettingsRef.current = settings;
  useEffect(() => subscribeRestorePreferences(({ id }) => {
    if (id === "sounds") rememberSoundSession(restoreSettingsRef.current);
  }), []);
  const [soundfontRecoveryChoice, setSoundfontRecoveryChoice] = useState(null);
  const [soundfontRecoveryChoiceBusy, setSoundfontRecoveryChoiceBusy] = useState(false);
  const soundfontRecoveryChoiceBusyRef = useRef(false);
  engineLifecycleRef.current.soundfontLookupComplete = soundfontLookupComplete;
  const audioRecovery = useAudioRecovery(synthRef, keysRef, settings, initialiseAudioRef, engineLifecycleRef);
  const stopInterruptedManualPlaybackRef = useRef(null);
  const restoreAudioEngines = audioRecovery.restore;
  // Diagnostics: a new shared audio context and every engine on it.
  const rebuildAllAudio = useCallback(() => restoreAudioEngines({ forceRecreate: true }), [restoreAudioEngines]);
  audioStillStartingRef.current = audioRecovery.needsStart;
  audioAttemptRecordRef.current = audioRecovery.record;
  const restoreBuiltInAudio = useCallback((options) => {
    stopInterruptedManualPlaybackRef.current?.();
    // A recent heartbeat send does not confirm the hardware is still in App
    // Mode. Retry also restores its routing/map/colours, without cycling ports.
    exquisLedsRef.current?.recoverIfHeartbeatStale?.({ force: true });
    return restoreAudioEngines(options);
  }, [restoreAudioEngines]);
  const [initialAudioPromptDismissed, setInitialAudioPromptDismissed] = useState(false);
  const [modulationArmed, setModulationArmed] = useState(false);
  const [modulationMode, setModulationMode] = useState("idle");
  const [modulationState, setModulationState] = useState(() =>
    settings.modulation_library?.length ? presetModulationSnapshot(settings.modulation_library) : null);
  const [presetModulationLibrary, setPresetModulationLibrary] = useState(() => settings.modulation_library ?? []);
  const [presetRuntimeResetRevision, setPresetRuntimeResetRevision] = useState(0);

  const { onImport, importCount, bumpImportCount } = useImport(settings, setSettings, {
    // A newly opened file's degrees are not the routes' degrees: they go.
    onNewTuning: () => {
      setPresetModulationLibrary([]);
      setModulationState(presetModulationSnapshot([]));
      setModulationMode("idle");
      setModulationArmed(false);
    },
    onReady: () => setReady(true),
    onUserInteraction: primeAudioFromUserInteraction,
    getActiveControllerId,
  });

  const {
    activeSource,
    activePresetName,
    restoredOnMount,
    isPresetDirty,
    onLoadBuiltinPreset,
    onLoadCustomPreset,
    onSaveCustomPreset,
    onClearUserPresets,
    onRevertBuiltin,
    onRevertUser,
    onUserScaleEdit,
    onSaveTuningFilters,
  } = usePresets(settings, setSettings, {
    synthRef,
    getActiveControllerId,
    onUserInteraction: primeAudioFromUserInteraction,
    bumpImportCount,
    bumpPresetRuntimeReset: () => setPresetRuntimeResetRevision((revision) => revision + 1),
    currentModulationLibrary: modulationState?.history ?? presetModulationLibrary,
    setPresetModulationLibrary,
    onPresetModulationLibraryLoaded: (library) => {
      setPresetModulationLibrary(library);
      setModulationState(presetModulationSnapshot(library));
      setModulationMode("idle");
      setModulationArmed(false);
    },
  });
  // A Commit in place leaves the outputs alone: they keep the fundamental and
  // central degree they play from (see shared/tuning/pitch-reference.js).
  const [outputReference, setOutputReference] = useState(null);
  const outputSettings = useMemo(() => outputSettingsFor(settings, outputReference), [settings, outputReference]);
  // A field the tuning has changed since is the tuning's for good.
  useEffect(() => {
    setOutputReference(previous => pruneOutputReference(previous, settings));
  }, [settings]);
  const soundSessionRef = useRef(null);
  const patchTransitionRef = useRef(null);
  const [patchRevision, setPatchRevision] = useState(0);
  const deferRestoredSampleActivation = isIOS && restoredOnMount && !userHasInteracted;

  const {
    synth,
    retryAudioOutputs,
    enginesLoading,
    startingPatchAudio,
    engineStartupErrors,
    midi,
    midiAccess,
    midiAccessError,
    ensureMidiAccess,
    disableWebMidi,
    midiTick,
    loading,
    midiLearnActive,
    setMidiLearnActive,
    hakenPedalLearnActive,
    setHakenPedalLearnActive,
    octaveTranspose,
    octaveDeferred,
    shiftOctave,
    resetOctave,
    toggleOctaveDeferred,
    onVolumeChange,
    applyDsfControls,
    applySampleEnvelope,
    oscLayerSwitches, onOscLayerVolumeChange,
    oscBrightness,
    onOscBrightnessChange,
    onOscReleaseEnvelopeChange,
    onOscReleaseTimeChange,
    onOscReleaseRasterOnlyChange,
    onAnchorLearn,
    onHakenPedalLearn,
    lumatoneRawPorts,
    exquisRawPorts,
    linnstrumentRawPorts,
    hakenRawPorts,
  } = useSynthWiring(outputSettings, setSettings, {
    tuningFundamental: settings.fundamental,
    ready,
    userHasInteracted,
    keysRef,
    synthRef,
    soundSessionRef, patchTransitionRef, patchRevision,
    deferSampleActivation: deferRestoredSampleActivation,
  });
  engineLifecycleRef.current.loading = !ready || enginesLoading > 0 || restoringLocalSoundfont;
  engineLifecycleRef.current.errors = engineStartupErrors;
  const localSoundfontAttemptedRef = useRef(false);
  const localSoundfontRestorePromiseRef = useRef(null);
  const localSoundfontRestoreControllerRef = useRef(null);
  const [activeSoundfontRestore] = useState(() => new AbortController());
  useEffect(() => () => {
    localSoundfontRestoreControllerRef.current?.abort();
    activeSoundfontRestore.abort();
  }, [activeSoundfontRestore]);
  const cancelStartupSoundfontRestore = () => {
    localSoundfontAttemptedRef.current = true;
    localSoundfontRestoreControllerRef.current?.abort();
    activeSoundfontRestore.abort();
    setRestoringLocalSoundfont(false);
    setSoundfontRestoreProgress(null);
    setSoundfontLookupComplete(true);
  };
  const restoreRememberedSoundfont = ({ forceSelectedSound = false, forceExtract = false, retrySignal } = {}) => {
    if (fluidSynthDeclined()) return null;
    if (localSoundfontAttemptedRef.current && !forceSelectedSound) return localSoundfontRestorePromiseRef.current;
    if (forceSelectedSound) {
      localSoundfontRestoreControllerRef.current?.abort();
      localSoundfontAttemptedRef.current = false;
    }
    localSoundfontAttemptedRef.current = true;
    const controller = new AbortController();
    const abortForRetry = () => controller.abort();
    if (retrySignal?.aborted) controller.abort();
    else retrySignal?.addEventListener("abort", abortForRetry, { once: true });
    localSoundfontRestoreControllerRef.current = controller;
    setRestoringLocalSoundfont(true);
    if (restoreSoundOnReload() && readPerformanceBanks().some(bank => bank.preload)) {
      setSoundfontRestoreProgress({ phase: "starting" });
    }
    const restoreOptions = { restoreSelectedSound: !!settings.output_fluidsynth, forceSelectedSound, forceExtract,
      readMixer: key => soundSessionRef.current?.readMixer(key),
      signal: controller.signal, activeSignal: forceSelectedSound ? controller.signal : activeSoundfontRestore.signal,
      preferredPreset: settings.fluidsynth_preset,
      canLoadColdBank: () => canLoadColdSoundfont(keysRef.current),
      onActiveReady: result => {
        if (controller.signal.aborted) return;
        setSoundfontLookupComplete(true);
        if (!result) return;
        setSettings((current) => ({ ...current,
          fluidsynth_preset: result.selectedPreset
            ? `${result.selectedPreset.bank}:${result.selectedPreset.program}` : current.fluidsynth_preset,
        }));
      },
      onActiveError: error => {
        setSoundfontLookupComplete(true);
        audioRecovery.startupFailed("FluidSynth", error);
      },
      onProgress: progress => { if (!controller.signal.aborted) setSoundfontRestoreProgress(progress); } };
    // The gesture sets userHasInteracted before context recovery has finished.
    // Prepare against the worklet that survives that wake-up.
    localSoundfontRestorePromiseRef.current = Promise.resolve(audioWakePromiseRef.current)
      .then(() => import("./shared/audio/fluidsynth/restore-local-soundfont.js"))
      .then(({ restoreLocalSoundfont, restoreSoundfontSession }) => forceSelectedSound
        ? restoreLocalSoundfont(restoreOptions).then(result => {
          if (!controller.signal.aborted) {
            setSoundfontRecoveryChoice(null);
            restoreOptions.onActiveReady(result);
          }
          return result;
        })
        : restoreSoundfontSession(restoreOptions))
      .catch((error) => {
        if (!controller.signal.aborted) {
          localSoundfontAttemptedRef.current = false;
          setSoundfontRestoreProgress(null);
          setSoundfontLookupComplete(true);
          audioRecovery.startupFailed("FluidSynth", error);
          if (forceSelectedSound) {
            if (error.code === "SOUNDFONT_MEMORY_CHOICE") {
              setSoundfontRecoveryChoice({
                message: error.message,
                canExtract: error.canExtract,
              });
            } else setSoundfontRecoveryChoice(null);
            return { error };
          }
        }
        return null;
      })
      .finally(() => {
        retrySignal?.removeEventListener("abort", abortForRetry);
        if (controller.signal.aborted) return;
        setRestoringLocalSoundfont(false);
        setSoundfontRestoreProgress(progress => progress?.phase === "complete" ? progress : null);
      });
    return localSoundfontRestorePromiseRef.current;
  };
  useEffect(() => {
    if (ready && userHasInteracted) void restoreRememberedSoundfont();
    // One local-only attempt on first activation; preset changes must not cancel it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, userHasInteracted]);
  useEffect(() => {
    if (!ready) return;
    if (!usesSharedAudio) {
      if (userHasInteracted) return;
      if (!usesLocalSuperSonic && !(restoreSoundOnReload() && readPerformanceBanks().some(bank => bank.preload))) return;
    }
    const wake = event => {
      // The alert owns its gesture. Starting here can replace the banner
      // during event capture, before its button receives the click.
      if (event.target?.closest?.("select, option, .audio-recovery-alert button")) return;
      if (event.isTrusted && (!userHasInteracted || (usesSharedAudio && peekSharedAudioContext()?.state !== "running")))
        void primeAudioFromUserInteraction();
    };
    window.addEventListener("click", wake, true);
    window.addEventListener("keydown", wake, true);
    return () => {
      window.removeEventListener("click", wake, true);
      window.removeEventListener("keydown", wake, true);
    };
  }, [ready, userHasInteracted, usesSharedAudio, usesLocalSuperSonic, primeAudioFromUserInteraction]);
  // After a reload the browser may already let audio run (see
  // audioRunsWithoutGesture). Then start it, and restore the remembered
  // SoundFont, as the first click would, instead of asking for a tap. Engines
  // and the SoundFont lookup come up over the first seconds: look for 10 s.
  const autoStartTriedRef = useRef(false);
  useEffect(() => {
    if (!ready || userHasInteracted || autoStartTriedRef.current) return undefined;
    let timer;
    let checks = 0;
    const check = () => {
      // Samples create the shared context only when prepared, after a
      // gesture. Without DSF or FluidSynth nothing would show whether the
      // browser lets audio run, so create it here (never on mobile or
      // WebKit, which always need a tap). It starts suspended if not allowed.
      if (usesSharedAudio && !peekSharedAudioContext() && canJudgeAudioWithoutGesture()) ensureSharedAudioContext();
      const contexts = [peekSharedAudioContext(),
        ...(synthRef.current?.childSynths?.() ?? [synthRef.current]).map(output => {
          try { return output?.getAudioContext?.(); } catch { return null; }
        })].filter(Boolean);
      if (audioRunsWithoutGesture([...new Set(contexts)]) && audioRecovery.needsStart()) {
        autoStartTriedRef.current = true;
        void primeAudioFromUserInteraction();
        return;
      }
      if (++checks < 40) timer = setTimeout(check, 250);
    };
    check();
    return () => clearTimeout(timer);
    // audioRecovery.needsStart reads current settings through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, userHasInteracted, usesSharedAudio, primeAudioFromUserInteraction]);
  initialiseAudioRef.current = async (signal) => {
    // Begin shared-context activation on the original Restore gesture.
    await primeAudioFromUserInteraction();
    const needsSoundfont = !!settings.output_fluidsynth && peekFluidSynthEngine()?.soundfontId == null;
    const soundfontRestore = await restoreRememberedSoundfont({ forceSelectedSound: needsSoundfont, retrySignal: signal });
    const outputs = await retryAudioOutputs(signal);
    if (!soundfontRestore?.error) return outputs;
    return { ...outputs, errors: [...(outputs?.errors ?? []), {
      phase: "SoundFont restore", error: String(soundfontRestore.error.message ?? soundfontRestore.error),
    }] };
  };
  initialiseAudioRef.current.needed = () => !userHasInteracted ||
    (!soundfontLookupComplete && !!settings.output_fluidsynth && peekFluidSynthEngine()?.soundfontId == null) ||
    (audioRecovery.needsStart() && (enginesLoading || engineStartupErrors.length > 0));

  const extractRecoveryPreset = async () => {
    const choice = soundfontRecoveryChoice;
    if (!choice || soundfontRecoveryChoiceBusyRef.current) return;
    soundfontRecoveryChoiceBusyRef.current = true;
    setSoundfontRecoveryChoiceBusy(true);
    try {
      await primeAudioFromUserInteraction();
      if (peekFluidSynthEngine()) await audioRecovery.restartFluidSynthWorklet();
      const restored = await restoreRememberedSoundfont({ forceSelectedSound: true,
        forceExtract: true });
      if (restored?.error) return;
      const recovered = await restoreBuiltInAudio();
      if (!recovered) return;
      setSoundfontRecoveryChoice(null);
      audioRecovery.dismiss();
    } catch (error) {
      audioRecovery.startupFailed("FluidSynth", error);
    } finally {
      soundfontRecoveryChoiceBusyRef.current = false;
      setSoundfontRecoveryChoiceBusy(false);
    }
  };

  const { panic: guardianPanic } = useMidiGuardian(midi, settings);

  useEffect(() => {
    const panicLiveKeyboardOnUnload = () => {
      // The MIDI guardian sends channel-mode panic messages independently.
      // The live keyboard additionally releases exact MPE channel/note pairs,
      // which is required by receivers that ignore CC120/CC123 for an MPE zone.
      keysRef.current?.panic?.();
    };
    window.addEventListener("pagehide", panicLiveKeyboardOnUnload);
    window.addEventListener("beforeunload", panicLiveKeyboardOnUnload);
    return () => {
      window.removeEventListener("pagehide", panicLiveKeyboardOnUnload);
      window.removeEventListener("beforeunload", panicLiveKeyboardOnUnload);
    };
  }, []);

  const [active, setActive] = useState(false);
  const [latch, setLatch] = useState(false);
  const [modulationPalettePos, setModulationPalettePos] = useState(getDefaultModulationPalettePos);
  // On phones Modulation History and Snapshots start collapsed: they cover
  // too much keyboard.
  const startsCollapsedOnPhone = () => typeof window.matchMedia === "function" &&
    window.matchMedia(phoneOverlay).matches;
  const [modulationPaletteCollapsed, setModulationPaletteCollapsed] = useState(startsCollapsedOnPhone);
  const [snapshotPalettePos, setSnapshotPalettePos] = useState(getDefaultSnapshotPalettePos);
  const [snapshotPaletteCollapsed, setSnapshotPaletteCollapsed] = useState(startsCollapsedOnPhone);

  // Exquis LED App Mode status — set asynchronously after firmware version check.
  // null = pending / not connected; { ok: true } = active; { ok: false, reason } = failed.
  const [exquisLedStatus, setExquisLedStatus] = useState(null);
  const exquisLedsRef = useRef(null);
  const lumatoneLedsRef = useRef(null);
  const [lumatoneDriverReady, setLumatoneDriverReady] = useState(false);
  const [lumatoneFirmwareVersion, setLumatoneFirmwareVersion] = useState(null);
  const lumatoneAutoSyncKeyRef = useRef("");
  const linnstrumentLedsRef = useRef(null);

  // ── Snapshots ─────────────────────────────────────────────────────────────
  const [snapshots, setSnapshots] = useState([]);
  const switchWorkspaceTab = useCallback(
    (nextTab) => {
      rememberManualScrollPosition();
      setInlineManualView(null);
      if (nextTab === "hexatone" || nextTab === "sequencer") {
        setPerformanceWorkspaceTab(nextTab);
      } else if (["sounds", "midi"].includes(nextTab) && snapshots.length > 0) {
        // A loaded sequence is also available from I/O when arriving from
        // Hexatone. Keep its controller mounted for subsequent tab switches.
        setPerformanceWorkspaceTab("sequencer");
      }
      setWorkspaceTab(nextTab);
    },
    [rememberManualScrollPosition, snapshots.length],
  );
  const [playingSnapshotId, setPlayingSnapshotId] = useState(null);
  const [paletteSnapshotScrollRequest, setPaletteSnapshotScrollRequest] = useState(null);
  const [manualPlayingSnapshotIds, setManualPlayingSnapshotIds] = useState([]);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState(null);
  const [selectedSnapshotMarker, setSelectedSnapshotMarker] = useState(null);
  const [snapshotLabelMode, setSnapshotLabelMode] = useState("proportion");
  const [activeSequenceSource, setActiveSequenceSource] = useState("");
  const [activeSequenceBuiltInName, setActiveSequenceBuiltInName] = useState("");
  const [activeSequenceName, setActiveSequenceName] = useState("");
  const [activeSequenceSavedName, setActiveSequenceSavedName] = useState("");
  const [sequenceIncludeSound, setSequenceIncludeSound] = useState(false);
  const [activeSequenceDescription, setActiveSequenceDescription] = useState("");
  const [sequenceLegato, setSequenceLegato] = useState("per-note");
  const [sequencePlaybackSpeed, setSequencePlaybackSpeed] = useState(1);
  const [sequencePlaybackPitchOffset, setSequencePlaybackPitchOffset] = useState(0);
  const [sequenceTimbreModWheelEnabled, setSequenceTimbreModWheelEnabled] = useState(true);
  const sequenceTimbreModWheelEnabledRef = useRef(true);
  const sequenceTimbreModWheelValueRef = useRef(NEUTRAL_SEQUENCE_TIMBRE_MOD_WHEEL);
  const [snapSequenceToCurrentTuning, setSnapSequenceToCurrentTuning] = useState(false);
  const [chordDrift, setChordDrift] = useState(DEFAULT_CHORD_DRIFT);
  const [chordRadius, setChordRadius] = useState(CHORD_RADIUS_HARMONIC);
  const [chordProtect, setChordProtect] = useState(DEFAULT_CHORD_PROTECT);
  const [chordIntervalDeviation, setChordIntervalDeviation] = useState(0);
  const chordSolverRef = useRef(null);
  if (!chordSolverRef.current) chordSolverRef.current = createChordSnapScheduler();
  useEffect(() => () => chordSolverRef.current?.dispose(), []);
  const [sequenceAutoCreateBars, setSequenceAutoCreateBars] = useState(true);
  const [manualArpeggiation, setManualArpeggiation] = useState(() => normalizeManualArpeggiation());
  const [sequenceBars, setSequenceBars] = useState(defaultSequenceBars);
  const [sequenceTempi, setSequenceTempi] = useState(defaultSequenceTempi);
  const [sequenceRepeats, setSequenceRepeats] = useState([]);
  const [sequencePlayRepeats, setSequencePlayRepeats] = useState(true);
  const sequencerScrollPositionRef = useRef(0);
  const timedTransportStopRef = useRef(null);
  const timedTransportPauseRef = useRef(null);
  const pendingManualCueUiCommitRef = useRef({ frameId: null, payload: null });
  const manualCueDiagnosticsRef = useRef({
    frameId: null,
    firstTriggerMs: null,
    lastTriggerMs: null,
    minimumIntervalMs: null,
    triggerCount: 0,
    maximumApplyDurationMs: 0,
    latestCueIndex: null,
  });
  const [sequencePlayhead, setSequencePlayhead] = useState({
    barIndex: 0,
    stepIndex: -1,
    markerIndex: null,
    stopped: true,
  });
  const sequencePlayheadRef = useRef(sequencePlayhead);
  useEffect(() => {
    // An unrelated render may still carry the last committed playhead while a
    // rapid manual-trigger burst is advancing the audio-only playhead. Do not
    // let that stale render move arrow navigation backwards mid-burst.
    if (pendingManualCueUiCommitRef.current.payload != null) return;
    sequencePlayheadRef.current = sequencePlayhead;
  }, [sequencePlayhead]);
  const pendingTransportSelectionRef = useRef(clearPendingTransportSelection());
  const getLiveNavigation = useCallback(() => ({ playhead: sequencePlayheadRef.current,
    pendingTransportSelection: pendingTransportSelectionRef.current, snapshotCount: snapshots.length }), [snapshots.length]);
  const timedPlaybackUiRef = useRef({
    clockSeconds: -Infinity,
    stepIndex: -1,
    markerIndex: null,
    barIndex: 0,
  });
  const sequenceRepeatPlaybackStateRef = useRef({});
  useScreenWakeLock(() => {
    if (Number.isFinite(timedPlaybackUiRef.current.clockSeconds)) return true;
    const keys = keysRef.current;
    const voices = [
      ...(keys?._allActiveHexes?.() ?? []),
      ...(keys?.state?.sustainedNotes?.map(([hex]) => hex) ?? []),
      ...(keys?._snapshotHexes ?? []),
      ...(keys?._soundingSnapshotHexes ?? []),
    ];
    return voices.some(hex => hex && !hex.release);
  });
  const previousSnapSequenceToCurrentTuningRef = useRef(false);
  const previousSequenceSnapRuntimeKeyRef = useRef(null);
  const liveSequenceSnapRuntimeRef = useRef(null);
  const previousSequencePlaybackPitchOffsetRef = useRef(0);
  const liveSequencePlaybackPitchOffsetRef = useRef(0);
  const appliedSequencePlaybackPitchOffsetRef = useRef(0);
  const snapshotIdRef = useRef(0);
  const sequenceBarIdRef = useRef(1);
  const snapshotsRef = useRef([]);
  const manualSnapshotGesturesRef = useRef(new Map());
  const manualGestureSnapshotsRef = useRef(new Map());
  const manualGestureEventVoicesRef = useRef(new Map());
  const manualGestureRuntimeRef = useRef(null);
  if (!manualGestureRuntimeRef.current) {
    manualGestureRuntimeRef.current = createManualSnapshotGestureRuntime();
  }
  const sequenceBarsRef = useRef(defaultSequenceBars);
  const dragIdRef = useRef(null);
  const [dragOverId, setDragOverId] = useState(null);
  const modulationPaletteRef = useRef(null);
  const modulationPaletteDragRef = useRef(null);
  const modulationPaletteUserMovedRef = useRef(false);
  const snapshotPaletteRef = useRef(null);
  const snapshotPaletteBodyRef = useRef(null);
  const timedPaletteSnapshotRef = useRef(null);
  const snapshotPaletteDragRef = useRef(null);
  const snapshotPaletteUserMovedRef = useRef(false);
  const previousSnapshotPaletteCollapsedRef = useRef(snapshotPaletteCollapsed);
  const capturedSnapshotToReveal = useRef(null);
  const previousSnapshotPaletteWorkspaceRef = useRef(workspaceTab);

  useEffect(() => {
    snapshotsRef.current = snapshots;
  }, [snapshots]);

  useEffect(() => {
    sequenceBarsRef.current = sequenceBars;
  }, [sequenceBars]);

  useEffect(() => {
    const wasCollapsed = previousSnapshotPaletteCollapsedRef.current;
    previousSnapshotPaletteCollapsedRef.current = snapshotPaletteCollapsed;
    const workspaceChanged = previousSnapshotPaletteWorkspaceRef.current === "sequencer" &&
      workspaceTab !== "sequencer";
    previousSnapshotPaletteWorkspaceRef.current = workspaceTab;
    if (snapshotPaletteCollapsed) return;

    // The manual audio cursor leads the deferred presentation during fast
    // stepping. Reveal that snapshot even before the tab handoff commits UI.
    const livePosition = sequencePlayheadRef.current;
    const liveSnapshotId =
      workspaceChanged && !livePosition.stopped && livePosition.markerIndex == null
        ? snapshots[livePosition.stepIndex]?.id
        : null;
    const timedSnapshotId = Number.isFinite(timedPlaybackUiRef.current.clockSeconds)
      ? timedPaletteSnapshotRef.current : null;
    const soundingSnapshotId = liveSnapshotId ?? timedSnapshotId ?? manualPlayingSnapshotIds.at(-1) ?? playingSnapshotId;
    const body = snapshotPaletteBodyRef.current;
    if (!body) return;
    const positioned = snapshots[sequencePlayhead.stepIndex];
    const emptyPositionId = positioned && !positioned.notes?.length ? positioned.id : null;
    const revealId = capturedSnapshotToReveal.current ?? timedSnapshotId ?? emptyPositionId ?? soundingSnapshotId;
    capturedSnapshotToReveal.current = null;
    revealSnapshotPalette(body, revealId, { center: wasCollapsed && !workspaceChanged });
  }, [manualPlayingSnapshotIds, playingSnapshotId, selectedSnapshotMarker, sequencePlayhead.stepIndex, snapshotPaletteCollapsed, snapshots, workspaceTab]);

  const appendSequenceSnapshot = useCallback(
    (notes = [], count = 1) => {
      const snapshotCountBefore = snapshotsRef.current.length;
      const nextSnapshotId = snapshotIdRef.current + 1;
      const result = appendSnapshotToWorkspace({
        count,
        snapshots: snapshotsRef.current,
        notes,
        snapshotLabelMode,
        sequenceAutoCreateBars,
        sequenceBars: sequenceBarsRef.current,
        nextSnapshotId,
        nextBarId: sequenceBarIdRef.current,
        pitchFrame: captureSequencePitchFrame(keysRef.current),
      });
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-capture-appended",
        detail: "Appended snapshot to workspace",
        context: {
          source: "snapshot-capture",
          captureStage: "append",
          captureNoteCount: Array.isArray(notes) ? notes.length : 0,
          snapshotCountBefore,
          snapshotCountAfter: result.snapshots.length,
          snapshotId: result.selectedSnapshotId,
          selectedSnapshotId: result.selectedSnapshotId,
          workspaceTab,
        },
      });
      snapshotIdRef.current = result.ids.snapshotId;
      sequenceBarIdRef.current = result.ids.barId;
      capturedSnapshotToReveal.current = result.selectedSnapshotId;
      snapshotsRef.current = result.snapshots;
      sequenceBarsRef.current = result.bars;
      setSnapshots(result.snapshots);
      setSequenceBars(result.bars);
      setSelectedSnapshotId(result.selectedSnapshotId);
      setSelectedSnapshotMarker(result.selectedSnapshotMarker);
    },
    [sequenceAutoCreateBars, snapshotLabelMode, workspaceTab],
  );

  const onTakeSnapshot = useCallback(() => {
    appendPersistedSequencerCrashDiagnostic({
      type: "snapshot-capture-requested",
      detail: "Requested live snapshot capture",
      context: {
        source: "snapshot-capture",
        captureStage: "requested",
        snapshotCountBefore: snapshotsRef.current.length,
        selectedSnapshotId,
        workspaceTab,
      },
    });
    let notes = null;
    try {
      notes = keysRef.current?.getSnapshot() ?? null;
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-capture-collected",
        detail: "Collected live snapshot notes",
        context: {
          source: "snapshot-capture",
          captureStage: "collected",
          captureNoteCount: Array.isArray(notes) ? notes.length : 0,
          snapshotCountBefore: snapshotsRef.current.length,
          selectedSnapshotId,
          workspaceTab,
        },
      });
    } catch (error) {
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-capture-error",
        detail: "Snapshot capture failed while collecting notes",
        context: {
          source: "snapshot-capture",
          captureStage: "collect",
          snapshotCountBefore: snapshotsRef.current.length,
          selectedSnapshotId,
          workspaceTab,
        },
        error,
      });
      throw error;
    }
    if (!notes?.length) return;
    try {
      appendSequenceSnapshot(notes);
    } catch (error) {
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-capture-error",
        detail: "Snapshot capture failed while appending workspace snapshot",
        context: {
          source: "snapshot-capture",
          captureStage: "append",
          captureNoteCount: Array.isArray(notes) ? notes.length : 0,
          snapshotCountBefore: snapshotsRef.current.length,
          selectedSnapshotId,
          workspaceTab,
        },
        error,
      });
      throw error;
    }
  }, [appendSequenceSnapshot, selectedSnapshotId, workspaceTab]);

  const onAddEmptySnapshot = useCallback((count) => {
    appendPersistedSequencerCrashDiagnostic({
      type: "snapshot-capture-requested",
      detail: "Requested empty snapshot append",
      context: {
        source: "snapshot-capture",
        captureStage: "empty-requested",
        captureNoteCount: 0,
        snapshotCountBefore: snapshotsRef.current.length,
        selectedSnapshotId,
        workspaceTab,
      },
    });
    appendSequenceSnapshot([], count);
  }, [appendSequenceSnapshot, selectedSnapshotId, workspaceTab]);

  const [sequenceLoadRevision, setSequenceLoadRevision] = useState(0);
  const onLoadSequence = useCallback(
    (sequence, options = {}) => {
      // Choosing a sequence is itself a user gesture. Begin preparing the
      // browser synth here so playback does not depend on first touching the
      // Hexatone canvas. The explicit activation action covers restored
      // sequences that were not selected during this browser session.
      void primeAudioFromUserInteraction();
      const workspace = buildLoadedSequenceWorkspace(sequence, options);
      setSequenceLoadRevision(value => value + 1);
      manualGestureRuntimeRef.current.cancelAll();
      keysRef.current?.stopSnapshot();
      pendingTransportSelectionRef.current = clearPendingTransportSelection();
      setPlayingSnapshotId(null);
      setManualPlayingSnapshotIds([]);
      snapshotsRef.current = workspace.snapshots;
      sequenceBarsRef.current = workspace.bars;
      setSnapshots(workspace.snapshots);
      setSequenceBars(workspace.bars);
      setSequenceTempi(workspace.tempi);
      setSequenceRepeats(workspace.repeats);
      snapshotIdRef.current = workspace.ids.snapshotId;
      sequenceBarIdRef.current = workspace.ids.barId;
      setSnapshotLabelMode(workspace.snapshotLabelMode);
      setSequenceLegato(workspace.sequenceLegato);
      setSequenceAutoCreateBars(workspace.sequenceAutoCreateBars);
      setManualArpeggiation(workspace.manualArpeggiation);
      setSelectedSnapshotId(null);
      setSelectedSnapshotMarker(null);
      setActiveSequenceSource(workspace.activeSequenceSource);
      setActiveSequenceBuiltInName(workspace.activeSequenceBuiltInName);
      setActiveSequenceName(workspace.activeSequenceName);
      setActiveSequenceSavedName(workspace.activeSequenceSavedName);
      setActiveSequenceDescription(workspace.activeSequenceDescription);
      setSequenceIncludeSound(!!sequence.defaultSound);
      setSequencePlayhead({
        barIndex: 0,
        stepIndex: -1,
        markerIndex: null,
        stopped: true,
      });
      timedPlaybackUiRef.current = {
        clockSeconds: -Infinity,
        stepIndex: -1,
        markerIndex: null,
        barIndex: 0,
      };
      if (sequence.defaultSound && !options.skipDefaultSound) {
        const sound = resolveDefaultSound(sequence.defaultSound);
        return workspaceSourceRef.current().sound.recall(sound);
      }
    },
    [primeAudioFromUserInteraction],
  );

  useEffect(() => {
    if (typeof localStorage === "undefined") return;
    if (!restoresOnReload("sequences")) return;
    const restoredSequence = loadSequenceWorkspaceFromSession();
    if (!restoredSequence) return;
    const workspace = buildRestoredSequenceWorkspace(restoredSequence);

    snapshotsRef.current = workspace.snapshots;
    sequenceBarsRef.current = workspace.bars;
    pendingTransportSelectionRef.current = clearPendingTransportSelection();
    setSnapshots(workspace.snapshots);
    setSequenceBars(workspace.bars);
    setSequenceTempi(workspace.tempi);
    setSequenceRepeats(workspace.repeats);
    setSnapshotLabelMode(workspace.snapshotLabelMode);
    setActiveSequenceSource(workspace.activeSequenceSource);
    setActiveSequenceBuiltInName(workspace.activeSequenceBuiltInName);
    setActiveSequenceName(workspace.activeSequenceName);
    setActiveSequenceSavedName(workspace.activeSequenceSavedName);
    setActiveSequenceDescription(workspace.activeSequenceDescription);
    setSequenceIncludeSound(!!restoredSequence.sequenceIncludeSound);
    setSequenceLegato(workspace.sequenceLegato);
    setSnapSequenceToCurrentTuning(workspace.snapSequenceToCurrentTuning);
    setSequenceAutoCreateBars(workspace.sequenceAutoCreateBars);
    setManualArpeggiation(workspace.manualArpeggiation);
    setSelectedSnapshotId(null);
    setSelectedSnapshotMarker(null);
    setPlayingSnapshotId(null);
    setSequencePlayhead({
      barIndex: 0,
      stepIndex: -1,
      markerIndex: null,
      stopped: true,
    });
    timedPlaybackUiRef.current = {
      clockSeconds: -Infinity,
      stepIndex: -1,
      markerIndex: null,
      barIndex: 0,
    };
    snapshotIdRef.current = workspace.ids.snapshotId;
    sequenceBarIdRef.current = workspace.ids.barId;
  }, []);

  const sequenceSessionWriterRef = useRef(null);
  if (!sequenceSessionWriterRef.current) {
    sequenceSessionWriterRef.current = createSequenceWorkspaceSessionWriter();
  }
  const persistSequenceWorkspace = useCallback(
    (overrides = {}) => {
      sequenceSessionWriterRef.current({
        snapshots,
        bars: sequenceBars,
        tempi: sequenceTempi,
        repeats: sequenceRepeats,
        snapshotLabelMode,
        activeSequenceSource,
        activeSequenceBuiltInName,
        activeSequenceName,
        activeSequenceSavedName,
        activeSequenceDescription,
        sequenceIncludeSound,
        sequenceLegato,
        sequenceAutoCreateBars,
        manualArpeggiation,
        ...overrides,
      });
    },
    [
      activeSequenceDescription,
      sequenceIncludeSound,
      activeSequenceBuiltInName,
      activeSequenceName,
      activeSequenceSource,
      activeSequenceSavedName,
      sequenceAutoCreateBars,
      sequenceBars,
      sequenceLegato,
      manualArpeggiation,
      sequenceRepeats,
      sequenceTempi,
      snapshotLabelMode,
      snapshots,
    ],
  );

  // State changes are persisted here; mutation handlers also call the same
  // helper with their freshly computed results so a reload between the event
  // and the next render cannot lose an edit.
  useEffect(() => {
    persistSequenceWorkspace();
  }, [persistSequenceWorkspace]);

  // Sequencer workspace derivation and playback-ready snapshot views.
  const sequenceSnapRuntimeCandidate = (() => {
    // A blank workspace still mounts a hidden one-note Keys runtime so the
    // sequencer can play. That fallback is not a user-selected canvas tuning.
    if (!Array.isArray(settings.scale) || settings.scale.length === 0) return null;
    const keys = keysRef.current;
    const frame = keys?._activeFrame?.();
    const liveRuntime = keys?._effectiveScaleRuntimeForFrame?.(frame);
    // The live surface's tuning: after a Commit in place its fundamental is
    // the committed one (the modulation is already in its frames).
    return resolveSequenceSnapRuntime(settings, liveRuntime, liveTuningFields(keys));
  })();
  const sequenceSnapRuntimeFingerprint = sequenceSnapRuntimeCandidate ? JSON.stringify([
    sequenceSnapRuntimeCandidate.scale, sequenceSnapRuntimeCandidate.equivInterval,
    sequenceSnapRuntimeCandidate.fundamental, sequenceSnapRuntimeCandidate.referenceDegree,
  ]) : null;
  // Stabilise equal runtimes: a timed UI tick must not rebuild every projected
  // snapshot or cancel and restart the preparation debounce.
  const stableSequenceSnapRuntimeRef = useRef({});
  if (stableSequenceSnapRuntimeRef.current.key !== sequenceSnapRuntimeFingerprint ||
      stableSequenceSnapRuntimeRef.current.revision !== keysReadyRevision) {
    stableSequenceSnapRuntimeRef.current = { key: sequenceSnapRuntimeFingerprint,
      revision: keysReadyRevision, runtime: sequenceSnapRuntimeCandidate };
  }
  const currentSequenceSnapRuntime = stableSequenceSnapRuntimeRef.current.runtime;
  liveSequenceSnapRuntimeRef.current = snapSequenceToCurrentTuning ? currentSequenceSnapRuntime : null;
  const sequenceSnapRuntimeKey = currentSequenceSnapRuntime ? JSON.stringify([
    currentSequenceSnapRuntime.scale, currentSequenceSnapRuntime.equivInterval,
    currentSequenceSnapRuntime.fundamental, currentSequenceSnapRuntime.referenceDegree,
    chordDrift, chordRadius, chordProtect, chordIntervalDeviation,
  ]) : null;
  const chordSnapOptions = useMemo(() => ({ chordAware: chordDrift > 0, chordDrift, chordRadius, chordProtect,
    chordIntervalDeviation, chordSolver: chordSolverRef.current,
    decisionToken: { runtimeKey: sequenceSnapRuntimeKey, snap: snapSequenceToCurrentTuning } }),
    [chordDrift, chordRadius, chordProtect, chordIntervalDeviation, sequenceSnapRuntimeKey,
      snapSequenceToCurrentTuning]);
  const liveChordSnapOptionsRef = useRef(chordSnapOptions);
  liveChordSnapOptionsRef.current = chordSnapOptions;
  const chordPrefetchPosition = Number.isFinite(timedPlaybackUiRef.current.clockSeconds)
    ? timedPlaybackUiRef.current.stepIndex : sequencePlayhead.stepIndex;
  useEffect(() => {
    // Invalidate obsolete tuning/drift work immediately. Debounce only warmup,
    // not active retuning; a slider burst must not spawn many worker requests.
    const solver = chordSolverRef.current;
    solver.setContext(`${sequenceSnapRuntimeKey}|${sequenceLegato}`, snapshots);
    if (!currentSequenceSnapRuntime || !chordSnapOptions.chordAware || currentSequenceSnapRuntime.scale.length > CHORD_SEARCH_MAX_SCALE) return;
    const timer = window.setTimeout(() => {
      for (const index of chordPrefetchIndices(snapshots.length, chordPrefetchPosition)) {
        const snapshot = snapshots[index];
        if (!snapshot.notes || snapshot.notes.length < 2 || snapshot.notes.length > CHORD_SEARCH_MAX_NOTES) continue;
        const notes = (snapshot.notes ?? []).map((note, noteIndex) => ({ ...note,
          held: deriveSequenceLegatoFlags({ note, noteIndex, previousSnapshot: snapshots[index - 1],
            attackTime: Number(note.start) || 0, mode: sequenceLegato }).legatoContinuation === true,
        }));
        prepareSequenceChord(notes, currentSequenceSnapRuntime, chordSnapOptions);
        // Also prepare isolated snapshot triggers (no held-pair preference).
        if (notes.some(note => note.held))
          prepareSequenceChord(notes.map(note => ({ ...note, held: false })), currentSequenceSnapRuntime, chordSnapOptions);
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [sequenceSnapRuntimeKey, currentSequenceSnapRuntime, chordSnapOptions,
    chordPrefetchPosition, snapshots, sequenceLegato]);
  const sequencePlaybackSnapshots = useMemo(() => {
    const keys = keysRef.current;
    if (!snapSequenceToCurrentTuning || !currentSequenceSnapRuntime) {
      return snapshots;
    }
    return remapSequenceSnapshotsToRuntime(snapshots, currentSequenceSnapRuntime, {
      ...chordSnapOptions,
      chordReadOnly: true,
      noteNames: Array.isArray(keys?.settings?.note_names) ? keys.settings.note_names : [],
      hejiNames: Array.isArray(keys?.settings?.heji_names) ? keys.settings.heji_names : [],
    });
  }, [currentSequenceSnapRuntime, snapSequenceToCurrentTuning, snapshots, chordSnapOptions]);
  const previousSequenceDisplaySnapshotsRef = useRef(null);
  const sequenceDisplaySnapshots = useMemo(() => {
    const displayedSnapshots = sequencePlaybackSnapshots;
    const nextDisplaySnapshots = displayedSnapshots.map((snapshot) => ({
      ...snapshot,
      description: buildSnapshotDisplayDescription(snapshot, snapshotLabelMode),
    }));
    const stableDisplaySnapshots = reuseEquivalentDisplaySnapshots(
      previousSequenceDisplaySnapshotsRef.current,
      nextDisplaySnapshots,
    );
    previousSequenceDisplaySnapshotsRef.current = stableDisplaySnapshots;
    return stableDisplaySnapshots;
  }, [sequencePlaybackSnapshots, snapshotLabelMode]);
  const sequencePlaybackRuntimeToken = useMemo(
    () =>
      buildDependencyToken([
        // Tuning snap changes pitch mapping, not timed-transport structure.
        // Keep the transport token tied to the stored sequence so live remapping
        // can update sounding and future notes without stopping the clock.
        snapshots,
        sequenceBars,
        sequenceTempi,
        sequenceRepeats,
      ]),
    [sequenceBars, sequenceRepeats, sequenceTempi, snapshots],
  );
  const sequenceTimedTriggerToken = useMemo(
    () => buildDependencyToken([sequencePlaybackRuntimeToken, sequenceLegato]),
    [sequenceLegato, sequencePlaybackRuntimeToken],
  );
  const sequenceRuntimeBuilderRef = useRef(null);
  if (!sequenceRuntimeBuilderRef.current)
    sequenceRuntimeBuilderRef.current = createSequenceRuntimeModelBuilder();
  const sequenceRuntimeModel = useMemo(
    () =>
      sequenceRuntimeBuilderRef.current({
        snapshots,
        displaySnapshots: sequenceDisplaySnapshots,
        playbackSnapshots: sequencePlaybackSnapshots,
        bars: sequenceBars,
        tempi: sequenceTempi,
        repeats: sequenceRepeats,
        sequenceLegato,
        source: "app",
      }),
    [
      sequenceBars,
      sequenceDisplaySnapshots,
      sequenceLegato,
      sequencePlaybackSnapshots,
      sequenceRepeats,
      sequenceTempi,
      snapshots,
    ],
  );
  const previousSequenceRuntimeDepsRef = useRef(null);
  useEffect(() => {
    if (!isSequenceRuntimeDiagnosticsEnabled()) return;
    const nextDeps = {
      snapshots,
      displaySnapshots: sequenceDisplaySnapshots,
      playbackSnapshots: sequencePlaybackSnapshots,
      bars: sequenceBars,
      tempi: sequenceTempi,
      repeats: sequenceRepeats,
      sequenceLegato,
    };
    const previousDeps = previousSequenceRuntimeDepsRef.current;
    const changedKeys =
      previousDeps == null
        ? ["initial-build"]
        : Object.keys(nextDeps).filter((key) => previousDeps[key] !== nextDeps[key]);
    appendPersistedSequenceRuntimeDiagnostic({
      type: "rebuild-cause",
      step: "build-sequence-runtime-model",
      source: "app",
      runtimeInstanceId: sequenceRuntimeModel.runtimeInstanceId,
      playbackRuntimeToken: sequencePlaybackRuntimeToken,
      timedTriggerToken: sequenceTimedTriggerToken,
      changedKeys,
      detail: changedKeys.join(", "),
      snapshotCount: snapshots.length,
      playbackSnapshotCount: sequencePlaybackSnapshots.length,
      barCount: sequenceBars.length,
      tempoCount: sequenceTempi.length,
      repeatCount: sequenceRepeats.length,
    });
    previousSequenceRuntimeDepsRef.current = nextDeps;
  }, [
    sequenceBars,
    sequenceDisplaySnapshots,
    sequenceLegato,
    sequencePlaybackRuntimeToken,
    sequencePlaybackSnapshots,
    sequenceRepeats,
    sequenceRuntimeModel.runtimeInstanceId,
    sequenceTempi,
    sequenceTimedTriggerToken,
    snapshots,
  ]);
  useEffect(() => {
    if (!isSequencerCrashDiagnosticsEnabled()) return;
    const persisted = loadPersistedSequencerCrashDiagnostics();
    const lastEntry = persisted?.state?.entries?.at?.(-1) ?? null;
    if (!lastEntry) return;
    if (
      lastEntry.type !== "snapshot-update-applied" &&
      lastEntry.type !== "snapshot-move-applied" &&
      lastEntry.type !== "snapshot-range-move-applied" &&
      lastEntry.type !== "event-bar-relative-update-dispatched"
    ) {
      return;
    }
    appendPersistedSequencerCrashDiagnostic({
      type: "sequence-runtime-rebuilt",
      detail: "Rebuilt sequence runtime model after snapshot update",
      context: {
        source: "sequencer",
        transactionId: lastEntry.context?.transactionId,
        commitKind: lastEntry.context?.commitKind,
        ...readSequencerDiagnosticMemory(),
        snapshotCountBefore: lastEntry.context?.snapshotCountBefore ?? null,
        snapshotCountAfter: snapshots.length,
        selectedSnapshotId,
        sequenceEventCount: sequenceRuntimeModel.sequenceEvents?.length ?? null,
        cueGroupCount: sequenceRuntimeModel.sequenceCueGroups?.length ?? null,
        workspaceTab,
      },
    });
  }, [selectedSnapshotId, sequenceRuntimeModel, snapshots.length, workspaceTab]);
  const sequenceCueGroups = sequenceRuntimeModel.sequenceCueGroups;
  const onPresentTimedPaletteCue = useCallback((cueIndex) => {
    // A stopped or replaced transport must not revive a queued visual update.
    if (!Number.isFinite(timedPlaybackUiRef.current.clockSeconds)) return;
    const group = sequenceCueGroups[cueIndex];
    const id = snapshots[group?.snapshotIndex]?.id ?? null;
    timedPaletteSnapshotRef.current = id;
    presentSnapshotPalette(snapshotPaletteBodyRef.current, id);
  }, [sequenceCueGroups, snapshots]);
  const sequenceRepeatSections = sequenceRuntimeModel.sequenceRepeatSections;
  const sortedSequenceBars = sequenceRuntimeModel.sortedBars;

  const legatoTransitionDurationMs = useCallback(
    (markerIndex = null, stepIndex = null) => {
      const resolvedMarkerIndex =
        Number.isFinite(Number(markerIndex)) && Number(markerIndex) >= 0
          ? Number(markerIndex)
          : sequenceCueGroups.findIndex(
              (group) => Number(group?.snapshotIndex) === Number(stepIndex),
            );
      if (sequenceTempi.length > 0 && resolvedMarkerIndex >= 0) {
        const triggerMap = sequenceRuntimeModel.timedCueTriggerBySourceIndex;
        const current = triggerMap.get(resolvedMarkerIndex + 1);
        const next = triggerMap.get(resolvedMarkerIndex + 2);
        const previous = triggerMap.get(resolvedMarkerIndex);
        const spacingSeconds = Number.isFinite(next?.absoluteSeconds)
          ? Number(next.absoluteSeconds) - Number(current?.absoluteSeconds)
          : Number.isFinite(previous?.absoluteSeconds)
            ? Number(current?.absoluteSeconds) - Number(previous.absoluteSeconds)
            : NaN;
        if (Number.isFinite(spacingSeconds) && spacingSeconds > 0) {
          const speed = Math.max(0.01, Number(sequencePlaybackSpeed) || 1);
          return Math.max(100, Math.min(400, (spacingSeconds * 1000 * 0.25) / speed));
        }
      }
      return 200 + Math.random() * 100;
    },
    [
      sequenceCueGroups,
      sequencePlaybackSpeed,
      sequenceRuntimeModel.timedCueTriggerBySourceIndex,
      sequenceTempi.length,
    ],
  );

  const barIndexForTime = useCallback(
    (absoluteTime) => {
      const time = Number(absoluteTime);
      if (!Number.isFinite(time) || sortedSequenceBars.length === 0) return 0;
      let index = 0;
      for (let i = 0; i < sortedSequenceBars.length; i += 1) {
        if (Number(sortedSequenceBars[i].position) <= time) index = i;
        else break;
      }
      return index;
    },
    [sortedSequenceBars],
  );

  const barTimeForIndex = useCallback(
    (barIndex) => {
      if (!sortedSequenceBars.length) return 1;
      const safeIndex = Math.max(0, Math.min(sortedSequenceBars.length - 1, Number(barIndex) || 0));
      return Number(sortedSequenceBars[safeIndex]?.position) || 1;
    },
    [sortedSequenceBars],
  );

  const snapshotIndexNearBar = useCallback(
    (barIndex, direction) => {
      const anchorTime = barTimeForIndex(barIndex);
      const cueGroup =
        direction > 0
          ? sequenceCueGroups.find((group) => group.time >= anchorTime)
          : sequenceCueGroups.findLast((group) => group.time < anchorTime);
      if (cueGroup) return cueGroup.snapshotIndex;
      if (direction > 0) {
        const nextIndex = snapshots.findIndex((_, index) => index + 1 >= anchorTime);
        return nextIndex >= 0 ? nextIndex : snapshots.length;
      }
      return snapshots.findLastIndex((_, index) => index + 1 < anchorTime);
    },
    [barTimeForIndex, sequenceCueGroups, snapshots],
  );

  const cueIndexNearBar = useCallback(
    (barIndex, direction) => {
      const anchorTime = barTimeForIndex(barIndex);
      return direction > 0
        ? sequenceCueGroups.findIndex((group) => group.time >= anchorTime)
        : sequenceCueGroups.findLastIndex((group) => group.time < anchorTime);
    },
    [barTimeForIndex, sequenceCueGroups],
  );

  const applyStoppedSequenceTransportState = useCallback((nextState = {}) => {
    // Transport reducers return { playhead, selection }; direct actions pass
    // flat playhead fields. Preserve the reducer's cursor instead of replacing
    // it with the builder defaults (-1 / first bar).
    const resolvedState = buildStoppedSequenceTransportState({ ...nextState, ...nextState.playhead });
    sequencePlayheadRef.current = resolvedState.playhead;
    setPlayingSnapshotId(resolvedState.playingSnapshotId);
    setSelectedSnapshotId(resolvedState.selectedSnapshotId);
    setSelectedSnapshotMarker(resolvedState.selectedSnapshotMarker);
    setSequencePlayhead(resolvedState.playhead);
  }, []);

  const resetTimedPlaybackUi = useCallback((nextState = {}) => {
    if (timedPaletteSnapshotRef.current != null) {
      presentSnapshotPalette(snapshotPaletteBodyRef.current, null);
      timedPaletteSnapshotRef.current = null;
    }
    timedPlaybackUiRef.current = buildTimedPlaybackUiResetState(nextState);
  }, []);

  const releaseManualSnapshotGesture = useCallback((gestureId) => {
    const snapshotId = manualGestureSnapshotsRef.current.get(gestureId);
    keysRef.current?.stopSnapshotGesture?.(gestureId);
    manualGestureEventVoicesRef.current.delete(gestureId);
    manualGestureSnapshotsRef.current.delete(gestureId);
    if (snapshotId != null) {
      const gestureIds = manualSnapshotGesturesRef.current.get(snapshotId);
      gestureIds?.delete(gestureId);
      if (!gestureIds?.size) manualSnapshotGesturesRef.current.delete(snapshotId);
    }
    const activeSnapshotIds = [...manualSnapshotGesturesRef.current.keys()];
    setManualPlayingSnapshotIds(activeSnapshotIds);
    setPlayingSnapshotId((current) =>
      current === snapshotId ? (activeSnapshotIds.at(-1) ?? null) : current,
    );
    if (activeSnapshotIds.length === 0) {
      setSequencePlayhead((current) => ({ ...current, stopped: true }));
    }
  }, []);

  const cancelManualSnapshotGestures = useCallback((snapshotId = null) => {
    const runtime = manualGestureRuntimeRef.current;
    const gestureIds =
      snapshotId == null
        ? runtime.activeGestureIds()
        : [...(manualSnapshotGesturesRef.current.get(snapshotId) ?? [])];
    for (const gestureId of gestureIds) runtime.cancel(gestureId);
  }, []);

  const decayManualSnapshotGesturesForNextTrigger = useCallback(
    (settings) => {
      const runtime = manualGestureRuntimeRef.current;
      if (settings?.mode === "off") {
        cancelManualSnapshotGestures();
        return;
      }
      if (settings?.decayMode === "sustain") return;
      for (const gestureId of runtime.activeGestureIds()) {
        const releasePlan = planManualSnapshotRelease(runtime.attackEvents(gestureId), settings);
        runtime.release(gestureId, releasePlan);
      }
    },
    [cancelManualSnapshotGestures],
  );

  const commitSequencePlaybackUi = useCallback(
    ({ safeStepIndex, safeMarkerIndex, snapshot, cueGroup, normalizedNotes, barIndex }) => {
      const nextState = buildCommittedSequencePlaybackState({
        safeStepIndex,
        safeMarkerIndex,
        snapshot,
        cueGroup,
        normalizedNotes,
        barIndex,
        snapshots,
      });
      pendingTransportSelectionRef.current = nextState.pendingTransportSelection;
      sequencePlayheadRef.current = nextState.playhead;
      setPlayingSnapshotId(nextState.playingSnapshotId);
      setSelectedSnapshotId(nextState.selectedSnapshotId);
      setSelectedSnapshotMarker(nextState.selectedSnapshotMarker);
      setSequencePlayhead(nextState.playhead);
    },
    [snapshots],
  );

  const cancelPendingManualCueUiCommit = useCallback(() => {
    const pending = pendingManualCueUiCommitRef.current;
    if (pending.frameId != null) window.cancelAnimationFrame(pending.frameId);
    pending.frameId = null;
    pending.payload = null;
  }, []);

  const scheduleManualCueUiCommit = useCallback(
    (payload) => {
      const pending = pendingManualCueUiCommitRef.current;
      const nextState = buildCommittedSequencePlaybackState({
        ...payload,
        snapshots,
      });
      // Arrow navigation must advance from the latest sounding position even
      // while the corresponding Preact presentation is postponed.
      pendingTransportSelectionRef.current = nextState.pendingTransportSelection;
      sequencePlayheadRef.current = nextState.playhead;
      pending.payload = payload;
      // Audio has dispatched; commit the latest manual feedback next frame.
      if (pending.frameId != null) return;
      pending.frameId = window.requestAnimationFrame(() => {
        pending.frameId = null;
        const latest = pending.payload;
        pending.payload = null;
        if (latest) commitSequencePlaybackUi(latest);
      });
    },
    [commitSequencePlaybackUi, snapshots],
  );

  useEffect(() => cancelPendingManualCueUiCommit, [cancelPendingManualCueUiCommit]);

  const sendSnapshotFilterRef = useRef(null);
  const applySequencePlayback = useCallback(
    (stepIndex, markerIndex = null, notes = [], options = {}) => {
      cancelManualSnapshotGestures();
      const playbackStartMs = performance.now();
      const hardRestart = options?.hardRestart === true;
      const updateUi = options?.updateUi !== false;
      const safeStepIndex = Math.max(0, Math.min(snapshots.length - 1, stepIndex));
      const snapshot = snapshots[safeStepIndex];
      if (!snapshot) return;
      const safeMarkerIndex =
        markerIndex == null || sequenceCueGroups.length === 0
          ? null
          : Math.max(0, Math.min(sequenceCueGroups.length - 1, markerIndex));
      const cueGroup = safeMarkerIndex == null ? null : sequenceCueGroups[safeMarkerIndex];
      const normalizedNotes = Array.isArray(notes) ? notes : [];
      const useLegato = safeMarkerIndex != null;
      const playheadTime = cueGroup?.time ?? safeStepIndex + 1;
      const barIndex = barIndexForTime(playheadTime);

      if (hardRestart) keysRef.current?.stopSnapshot();
      if (normalizedNotes.length > 0 || (useLegato && !hardRestart)) {
        keysRef.current?.playSnapshot(normalizedNotes, {
          legato: hardRestart ? false : useLegato,
          pitchOffsetCents: liveSequencePlaybackPitchOffsetRef.current,
          legatoTransitionMs: legatoTransitionDurationMs(safeMarkerIndex, safeStepIndex),
        });
      } else {
        keysRef.current?.stopSnapshot();
      }
      sendSnapshotFilterRef.current?.(safeStepIndex);
      if (updateUi) {
        commitSequencePlaybackUi({
          safeStepIndex,
          safeMarkerIndex,
          snapshot,
          cueGroup,
          normalizedNotes,
          barIndex,
        });
      }
      const durationMs = performance.now() - playbackStartMs;
      if (isTimedTransportDiagnosticsEnabled() && durationMs > 8) {
        appendPersistedTimedTransportDiagnostic({
          type: "apply-playback",
          clockSeconds: performance.now() / 1000,
          cueIndex: safeMarkerIndex == null ? null : safeMarkerIndex + 1,
          playbackIndex: safeMarkerIndex,
          durationMs,
          noteCount: normalizedNotes.length,
          detail: `${hardRestart ? "hard restart" : "playback apply"}${updateUi ? "" : " (audio only)"}`,
        });
      }
    },
    [
      barIndexForTime,
      cancelManualSnapshotGestures,
      commitSequencePlaybackUi,
      legatoTransitionDurationMs,
      sequenceCueGroups,
      snapshots,
    ],
  );

  const sequencePlaybackNotesAtPosition = useCallback(
    (stepIndex, markerIndex = null, options = {}) => {
      if (!Number.isFinite(stepIndex) || stepIndex < 0 || stepIndex >= snapshots.length) return [];
      const keys = keysRef.current;
      const noteNameOptions = {
        noteNames: Array.isArray(keys?.settings?.note_names) ? keys.settings.note_names : [],
        hejiNames: Array.isArray(keys?.settings?.heji_names) ? keys.settings.heji_names : [],
      };
      const pitchOffset = clampSequencePlaybackPitchCents(
        options?.pitchOffset ?? liveSequencePlaybackPitchOffsetRef.current,
      );
      const transformNotes = (notes) => {
        // A formation keeps its complete source chord even when only one attack
        // is due. Snapshot IDs/keys, not projected pitches, find original notes.
        const groups = new Map();
        let nextNotes = Array.isArray(notes) ? notes.map(note => {
          const snapshot = snapshots.find(s => s.id === note.snapshotId) ?? snapshots[stepIndex];
          if (!groups.has(snapshot)) {
            const sourceNotes = (snapshot?.notes ?? []).map(source => ({ ...source,
              legatoContinuation: notes.some(active => active.legatoContinuation &&
                (active.noteKey === sequenceNoteIdentity(source, snapshot.length) ||
                  (source.id != null && active.id === source.id))),
            }));
            groups.set(snapshot, withSequenceSnapGroup(sourceNotes));
          }
          const group = groups.get(snapshot);
          const index = group.findIndex(source => note.noteKey != null
            ? sequenceNoteIdentity(source, snapshot.length) === note.noteKey
            : source.id != null && source.id === note.id);
          // sequenceSlot is a voice/legato identity, not an array index: legacy
          // snapshots may use non-contiguous slots.
          const source = group[index >= 0 ? index : notes.indexOf(note)];
          return { ...note, sequenceSnapGroup: source?.sequenceSnapGroup,
            sequenceOriginalPitch: source?.sequenceSnapGroup.pitches[source.sequenceSnapGroup.index] ??
              note.sequenceOriginalPitch ?? { midicents: Number(note.midicents), frequency: note.frequency } };
        }) : [];
        if (snapSequenceToCurrentTuning && currentSequenceSnapRuntime) {
          nextNotes = nextNotes.map((note) =>
            resolveLiveSequencePitch(note, currentSequenceSnapRuntime, 0, { ...noteNameOptions, ...chordSnapOptions }),
          );
        }
        // PITCH is a global translation. Resolve any tuning snap first, then add
        // the exact same cents value to every resulting note.
        if (Math.abs(pitchOffset) > 1e-9) {
          nextNotes = applyPlaybackPitchOffsetToNotes(nextNotes, pitchOffset);
        }
        if (sequenceTimbreModWheelEnabledRef.current) {
          nextNotes = applySequenceTimbreModWheelToNotes(
            nextNotes,
            sequenceTimbreModWheelValueRef.current,
          );
        }
        return nextNotes;
      };
      if (markerIndex == null || sequenceCueGroups.length === 0) {
        const snapshot = snapshots[stepIndex];
        const previousSnapshot = snapshots[stepIndex - 1] ?? null;
        return transformNotes(
          (snapshot?.notes ?? []).map((note, noteIndex) => ({
            ...note,
            ...deriveSequenceLegatoFlags({
              note,
              noteIndex,
              previousSnapshot,
              attackTime: Number(note?.start) || 0,
              mode: sequenceLegato,
            }),
          })),
        );
      }
      const safeMarkerIndex = Math.max(0, Math.min(sequenceCueGroups.length - 1, markerIndex));
      const notes = sequenceRuntimeModel.playbackNotesByCueIndex[safeMarkerIndex] ?? [];
      const laterCue = options.reverseStep && sequenceRuntimeModel.playbackSequenceCueGroups[safeMarkerIndex + 1];
      return transformNotes(laterCue ? reverseCueNotes(notes, laterCue, sequenceLegato) : notes);
    },
    [
      currentSequenceSnapRuntime,
      chordSnapOptions,
      sequenceCueGroups,
      sequenceLegato,
      sequenceRuntimeModel.playbackNotesByCueIndex,
      sequenceRuntimeModel.playbackSequenceCueGroups,
      snapSequenceToCurrentTuning,
      snapshots,
    ],
  );

  const previewSequencePlaybackPitchOffset = useCallback((value) => {
    const nextPitchOffset = clampSequencePlaybackPitchCents(value);
    liveSequencePlaybackPitchOffsetRef.current = nextPitchOffset;
    const keys = keysRef.current;
    if (!Array.isArray(keys?._snapshotHexes) || keys._snapshotHexes.length === 0) return;
    retuneActiveSnapshotHexes(keys, nextPitchOffset);
    appliedSequencePlaybackPitchOffsetRef.current = nextPitchOffset;
  }, []);

  const commitSequencePlaybackPitchOffset = useCallback((value) => {
    const nextPitchOffset = clampSequencePlaybackPitchCents(value);
    liveSequencePlaybackPitchOffsetRef.current = nextPitchOffset;
    const keys = keysRef.current;
    if (Array.isArray(keys?._snapshotHexes) && keys._snapshotHexes.length > 0) {
      // Mouse-up/text commit is a synchronous final chord transaction. This
      // intentionally resends every active voice even if the last preview had
      // the same displayed value.
      retuneActiveSnapshotHexes(keys, nextPitchOffset);
      appliedSequencePlaybackPitchOffsetRef.current = nextPitchOffset;
    }
    setSequencePlaybackPitchOffset(nextPitchOffset);
  }, []);

  const onSequenceTimbreModWheelEnabledChange = useCallback((enabled) => {
    const nextEnabled = enabled === true;
    sequenceTimbreModWheelEnabledRef.current = nextEnabled;
    setSequenceTimbreModWheelEnabled(nextEnabled);
    applySequenceTimbreModWheelToActiveSnapshotHexes(
      keysRef.current,
      nextEnabled ? sequenceTimbreModWheelValueRef.current : NEUTRAL_SEQUENCE_TIMBRE_MOD_WHEEL,
    );
  }, []);

  const setSequenceBeforeStart = useCallback(
    ({ preStart = false } = {}) => {
      pendingTransportSelectionRef.current = clearPendingTransportSelection();
      cancelManualSnapshotGestures();
      keysRef.current?.stopSnapshot();
      sequenceRepeatPlaybackStateRef.current = {};
      resetTimedPlaybackUi();
      applyStoppedSequenceTransportState({ preStart });
    },
    [applyStoppedSequenceTransportState, cancelManualSnapshotGestures, resetTimedPlaybackUi],
  );

  const playSequencePosition = useCallback(
    (stepIndex, markerIndex = null, options = {}) => {
      const deferUi = options?.deferUi === true;
      if (!deferUi) cancelPendingManualCueUiCommit();
      const hardRestart = options?.hardRestart === true;
      if (stepIndex == null || stepIndex < 0 || snapshots.length === 0) {
        setSequenceBeforeStart();
        return;
      }

      if (stepIndex >= snapshots.length) {
        pendingTransportSelectionRef.current = clearPendingTransportSelection();
        const safeMarkerIndex =
          markerIndex == null || sequenceCueGroups.length === 0
            ? null
            : Math.max(0, Math.min(sequenceCueGroups.length - 1, markerIndex));
        cancelManualSnapshotGestures();
        keysRef.current?.stopSnapshot();
        sequenceRepeatPlaybackStateRef.current = {};
        resetTimedPlaybackUi({
          stepIndex: snapshots.length,
          markerIndex: safeMarkerIndex,
          barIndex: 0,
        });
        applyStoppedSequenceTransportState({
          barIndex: 0,
          stepIndex: snapshots.length,
          markerIndex: safeMarkerIndex,
        });
        return;
      }

      const safeStepIndex = Math.max(0, Math.min(snapshots.length - 1, stepIndex));
      const snapshot = snapshots[safeStepIndex];
      if (!snapshot) return;
      const safeMarkerIndex =
        markerIndex == null || sequenceCueGroups.length === 0
          ? null
          : Math.max(0, Math.min(sequenceCueGroups.length - 1, markerIndex));
      const notes = sequencePlaybackNotesAtPosition(safeStepIndex, safeMarkerIndex, { reverseStep: options.reverseStep });
      if (deferUi) {
        const cueGroup = safeMarkerIndex == null ? null : sequenceCueGroups[safeMarkerIndex];
        applySequencePlayback(safeStepIndex, safeMarkerIndex, notes, {
          hardRestart,
          updateUi: false,
        });
        scheduleManualCueUiCommit({
          safeStepIndex,
          safeMarkerIndex,
          snapshot,
          cueGroup,
          normalizedNotes: notes,
          barIndex: barIndexForTime(cueGroup?.time ?? safeStepIndex + 1),
        });
        return;
      }
      applySequencePlayback(safeStepIndex, safeMarkerIndex, notes, { hardRestart });
    },
    [
      applySequencePlayback,
      applyStoppedSequenceTransportState,
      barIndexForTime,
      cancelPendingManualCueUiCommit,
      cancelManualSnapshotGestures,
      resetTimedPlaybackUi,
      sequenceCueGroups,
      sequencePlaybackNotesAtPosition,
      scheduleManualCueUiCommit,
      snapshots,
      setSequenceBeforeStart,
    ],
  );

  // A drift, radius, or protection change re-solves the sounding chord at once.
  const liveChordChoice = `${chordDrift}|${chordRadius}|${chordProtect}|${chordIntervalDeviation}`;
  const previousLiveChordDriftRef = useRef(liveChordChoice);
  useEffect(() => {
    const driftChanged = previousLiveChordDriftRef.current !== liveChordChoice;
    previousLiveChordDriftRef.current = liveChordChoice;
    const previousSnap = previousSnapSequenceToCurrentTuningRef.current;
    const previousRuntimeKey = previousSequenceSnapRuntimeKeyRef.current;
    previousSequenceSnapRuntimeKeyRef.current = sequenceSnapRuntimeKey;
    const previousPitch = previousSequencePlaybackPitchOffsetRef.current;
    const pitchAlreadyApplied =
      Math.abs(appliedSequencePlaybackPitchOffsetRef.current - sequencePlaybackPitchOffset) < 1e-9;
    previousSnapSequenceToCurrentTuningRef.current = snapSequenceToCurrentTuning;
    previousSequencePlaybackPitchOffsetRef.current = sequencePlaybackPitchOffset;
    liveSequencePlaybackPitchOffsetRef.current = sequencePlaybackPitchOffset;
    if (
      (previousSnap === snapSequenceToCurrentTuning || !currentSequenceSnapRuntime) &&
      (!snapSequenceToCurrentTuning || previousRuntimeKey === sequenceSnapRuntimeKey) &&
      (previousPitch === sequencePlaybackPitchOffset || pitchAlreadyApplied)
    )
      return;
    // Arpeggios can contain only a subset of a cue, or overlapping gestures.
    // Resolve each owned voice from its immutable source instead of pairing it
    // positionally with the current cue's complete note array.
    const remapped = remapActiveSnapshotHexes(keysRef.current,
      (note) => resolveLiveSequencePitch(note, liveSequenceSnapRuntimeRef.current,
        sequencePlaybackPitchOffset, { ...liveChordSnapOptionsRef.current,
          chordLiveEdit: driftChanged }), sequencePlaybackPitchOffset);
    if (remapped.size) {
      appliedSequencePlaybackPitchOffsetRef.current = sequencePlaybackPitchOffset;
      return;
    }
    // Timed transport deliberately leaves the navigation playhead stopped and
    // tracks its sounding position separately. SNAP must still bend the active
    // timed voices immediately, just like the live playback-pitch control.
    const timedPosition = timedPlaybackUiRef.current;
    // Manual arrows update the audio cursor immediately but defer presentation.
    // A SNAP toggle during that interval must use the sounding position, not
    // consume the change against the stale (possibly still stopped) UI cursor.
    const livePosition = sequencePlayheadRef.current;
    const activePosition =
      livePosition?.stopped && Number.isFinite(timedPosition?.clockSeconds)
        ? timedPosition
        : livePosition;
    if (activePosition?.stopped) return;
    if (!Number.isFinite(activePosition?.stepIndex) || activePosition.stepIndex < 0) return;
    const currentNotes = sequencePlaybackNotesAtPosition(
      activePosition.stepIndex,
      activePosition.markerIndex,
    );
    if (currentNotes.length > 0) {
      // SNAP and playback-pitch changes only alter the tuning of the notes at
      // the current playhead position. Keep their existing voice instances so
      // toggling either modifier bends smoothly instead of rearticulating the
      // snapshot. Sequence Legato still governs transitions between cues.
      const retunedHexes = retuneSnapshotHexes(keysRef.current, currentNotes, {
        bendOnly: true,
        sequencePitch: true,
        pitchOffsetCents: sequencePlaybackPitchOffset,
      });
      retuneActiveSnapshotHexes(keysRef.current, sequencePlaybackPitchOffset, {
        skipHexes: retunedHexes,
      });
    } else {
      keysRef.current?.stopSnapshot();
    }
    appliedSequencePlaybackPitchOffsetRef.current = sequencePlaybackPitchOffset;
  }, [
    liveChordChoice,
    currentSequenceSnapRuntime,
    sequenceSnapRuntimeKey,
    keysReadyRevision,
    sequenceLegato,
    sequencePlaybackNotesAtPosition,
    sequencePlayhead,
    sequencePlaybackPitchOffset,
    snapSequenceToCurrentTuning,
  ]);

  const onSelectSequencerSnapshot = useCallback((id) => {
    sequenceRepeatPlaybackStateRef.current = {};
    setSelectedSnapshotId(id);
    setSelectedSnapshotMarker((current) => (current?.snapshotId === id ? current : null));
  }, []);

  const onSelectSequencerMarker = useCallback((snapshotId, time) => {
    sequenceRepeatPlaybackStateRef.current = {};
    setSelectedSnapshotId(snapshotId);
    setSelectedSnapshotMarker({ snapshotId, time });
  }, []);

  const stopHeldSnapshotRef = useRef(null);
  const playManualSnapshotAtIndex = useCallback(
    (stepIndex, markerIndex = null, options = {}) => {
      const deferUi = options?.deferUi === true;
      sequenceRepeatPlaybackStateRef.current = {};
      const snap = snapshots[stepIndex];
      if (!snap) return;
      const id = snap.id;
      const safeMarkerIndex =
        markerIndex == null || sequenceCueGroups.length === 0
          ? null
          : Math.max(0, Math.min(sequenceCueGroups.length - 1, markerIndex));
      const cueGroup = safeMarkerIndex == null ? null : sequenceCueGroups[safeMarkerIndex];
      const notes = sequencePlaybackNotesAtPosition(stepIndex, safeMarkerIndex);
      const articulation = effectiveManualSnapshotArticulation(
        manualArpeggiation.mode,
        snap.manualTrigger,
      );
      const arpeggiate = articulation === "arpeggiate";
      const snapshotArpeggiationEnabled = manualArpeggiation.mode !== "off";
      decayManualSnapshotGesturesForNextTrigger(manualArpeggiation);
      const registerPositionRelease = () => {
        if (!options.onReleaseReady) return;
        const position = sequencePlayheadRef.current;
        options.onReleaseReady(() => {
          if (sequencePlayheadRef.current === position && !Number.isFinite(timedPlaybackUiRef.current.clockSeconds))
            stopHeldSnapshotRef.current?.();
        });
      };
      if (!snapshotArpeggiationEnabled) {
        // A plain manual snapshot is a chord transaction, just like a cue.
        // Keeping it out of the per-note gesture scheduler ensures every
        // pitch gets the same future MIDI/OSC commit timestamp even when an
        // edited pitch takes longer to prepare.
        if (deferUi) {
          applySequencePlayback(stepIndex, safeMarkerIndex, notes, { updateUi: false });
          scheduleManualCueUiCommit({
            safeStepIndex: stepIndex,
            safeMarkerIndex,
            snapshot: snap,
            cueGroup,
            normalizedNotes: notes,
            barIndex: barIndexForTime(cueGroup?.time ?? stepIndex + 1),
          });
        } else {
          applySequencePlayback(stepIndex, safeMarkerIndex, notes);
        }
        registerPositionRelease();
        return stepIndex;
      }
      if (!notes.length) {
        if (!snapshotArpeggiationEnabled) keysRef.current?.stopSnapshot();
        const payload = {
          safeStepIndex: stepIndex,
          safeMarkerIndex,
          snapshot: snap,
          cueGroup,
          normalizedNotes: [],
          barIndex: barIndexForTime(cueGroup?.time ?? stepIndex + 1),
        };
        if (deferUi) scheduleManualCueUiCommit(payload);
        else commitSequencePlaybackUi(payload);
        registerPositionRelease();
        return stepIndex;
      }
      const plan = planManualSnapshotFormation(notes, {
        ...manualArpeggiation,
        initialSpreadMs: arpeggiate ? manualArpeggiation.initialSpreadMs : 0,
        timingVariation: arpeggiate ? manualArpeggiation.timingVariation : 0,
      });
      const legatoTransitionMs = legatoTransitionDurationMs(safeMarkerIndex, stepIndex);
      const runtime = manualGestureRuntimeRef.current;
      const gestureId = runtime.start(plan, {
        onStart: (gestureId) => {
          manualGestureSnapshotsRef.current.set(gestureId, id);
          const gestureIds = manualSnapshotGesturesRef.current.get(id) ?? new Set();
          gestureIds.add(gestureId);
          manualSnapshotGesturesRef.current.set(id, gestureIds);
          manualGestureEventVoicesRef.current.set(gestureId, new Map());
          setManualPlayingSnapshotIds([...manualSnapshotGesturesRef.current.keys()]);
          keysRef.current?.beginSnapshotGesture?.(gestureId, {
            replace: !snapshotArpeggiationEnabled,
          });
        },
        onAttack: (event, gestureId) => {
          const liveNote = resolveLiveSequencePitch(event.note, liveSequenceSnapRuntimeRef.current,
            liveSequencePlaybackPitchOffsetRef.current, liveChordSnapOptionsRef.current);
          const result = keysRef.current?.attackSnapshotGestureNote?.(gestureId, liveNote, {
            legato: event.note?.legatoContinuation === true,
            pitchOffsetCents: liveSequencePlaybackPitchOffsetRef.current,
            legatoTransitionMs,
          });
          if (result?.hex) {
            manualGestureEventVoicesRef.current.get(gestureId)?.set(event.eventId, result.hex);
          }
        },
        onRelease: (event, gestureId) => {
          const eventVoices = manualGestureEventVoicesRef.current.get(gestureId);
          const hex = eventVoices?.get(event.eventId);
          if (!hex) return;
          keysRef.current?.releaseSnapshotGestureNote?.(gestureId, hex);
          eventVoices.delete(event.eventId);
        },
        onCancel: releaseManualSnapshotGesture,
        onComplete: releaseManualSnapshotGesture,
      });
      options.onReleaseReady?.(() => runtime.cancel(gestureId));
      sendSnapshotFilterRef.current?.(stepIndex);
      const normalizedNotes = Array.isArray(notes) ? notes : [];
      const payload = {
        safeStepIndex: stepIndex,
        safeMarkerIndex,
        snapshot: snap,
        cueGroup,
        normalizedNotes,
        barIndex: barIndexForTime(cueGroup?.time ?? stepIndex + 1),
      };
      if (deferUi) scheduleManualCueUiCommit(payload);
      else commitSequencePlaybackUi(payload);
      return stepIndex;
    },
    [
      barIndexForTime,
      applySequencePlayback,
      commitSequencePlaybackUi,
      decayManualSnapshotGesturesForNextTrigger,
      legatoTransitionDurationMs,
      manualArpeggiation,
      releaseManualSnapshotGesture,
      sequenceCueGroups,
      sequencePlaybackNotesAtPosition,
      scheduleManualCueUiCommit,
      snapshots,
    ],
  );

  const onPlaySnapshot = useCallback(
    (id) => {
      const stepIndex = snapshots.findIndex((snapshot) => snapshot.id === id);
      if (stepIndex < 0) return;
      playManualSnapshotAtIndex(stepIndex);
    },
    [playManualSnapshotAtIndex, snapshots],
  );

  const onStopSnapshot = useCallback(
    (id = null, options = {}) => {
      if (id != null && id === timedPaletteSnapshotRef.current &&
        Number.isFinite(timedPlaybackUiRef.current.clockSeconds)) {
        timedTransportStopRef.current?.({ restoreStartTarget: false });
        return;
      }
      cancelPendingManualCueUiCommit();
      const hasManualGesture =
        id == null
          ? manualGestureRuntimeRef.current.activeGestureIds().length > 0
          : manualSnapshotGesturesRef.current.has(id);
      if (hasManualGesture) {
        cancelManualSnapshotGestures(id);
        if (id != null) return;
      }
      if (id != null && playingSnapshotId !== id) return;
      keysRef.current?.stopSnapshot();
      sequenceRepeatPlaybackStateRef.current = {};
      resetTimedPlaybackUi();
      setManualPlayingSnapshotIds([]);
      const stoppedPlaybackState =
        id == null && options?.armCurrentPosition === true
          ? resolveManualPlaybackStopTransportState({
              playhead: sequencePlayheadRef.current,
              snapshots,
              sequenceCueGroups,
            })
          : null;
      if (stoppedPlaybackState) {
        pendingTransportSelectionRef.current = stoppedPlaybackState.pendingTransportSelection;
        applyStoppedSequenceTransportState(stoppedPlaybackState);
        return;
      }
      setPlayingSnapshotId(null);
      const stopped = { ...sequencePlayheadRef.current, stopped: true };
      sequencePlayheadRef.current = stopped;
      setSequencePlayhead(stopped);
    },
    [
      applyStoppedSequenceTransportState,
      cancelPendingManualCueUiCommit,
      cancelManualSnapshotGestures,
      playingSnapshotId,
      resetTimedPlaybackUi,
      sequenceCueGroups,
      snapshots,
    ],
  );

  stopHeldSnapshotRef.current = onStopSnapshot;

  const stopInterruptedManualPlayback = useCallback(() => {
      // Audio recovery releases voices, but does not restart manual snapshots.
      // Cancel pending attacks/UI commits too, so foregrounding cannot restore
      // a stale sounding highlight or replay an interrupted arpeggio.
      if (Number.isFinite(timedPlaybackUiRef.current.clockSeconds)) return;
      if (playingSnapshotId == null &&
        manualGestureRuntimeRef.current.activeGestureIds().length === 0 &&
        !pendingManualCueUiCommitRef.current.payload) return;
      onStopSnapshot();
  }, [onStopSnapshot, playingSnapshotId]);
  stopInterruptedManualPlaybackRef.current = stopInterruptedManualPlayback;
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden && needsMobileBackgroundRecovery()) stopInterruptedManualPlayback();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", stopInterruptedManualPlayback);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", stopInterruptedManualPlayback);
    };
  }, [stopInterruptedManualPlayback]);

  const onPlayPaletteSnapshot = useCallback(
    (id) => {
      if (typeof timedTransportStopRef.current === "function") {
        // The timed transport owns its pending cue callbacks. Stop it through
        // that controller before forming the manually selected snapshot so a
        // scheduled cue cannot replace or join the palette selection later.
        timedTransportStopRef.current({ restoreStartTarget: false });
      } else {
        onStopSnapshot();
      }
      onPlaySnapshot(id);
      if (workspaceTab === "sequencer") setPaletteSnapshotScrollRequest({ snapshotId: id });
    },
    [onPlaySnapshot, onStopSnapshot, workspaceTab],
  );

  const previousPerformanceWorkspaceTabRef = useRef(performanceWorkspaceTab);
  const previousVisibleWorkspaceTabRef = useRef(workspaceTab);

  useEffect(() => {
    const previousTab = previousPerformanceWorkspaceTabRef.current;
    previousPerformanceWorkspaceTabRef.current = performanceWorkspaceTab;
    const previousVisibleTab = previousVisibleWorkspaceTabRef.current;
    previousVisibleWorkspaceTabRef.current = workspaceTab;
    const transition = sequenceWorkspaceTransition({
      previousPerformanceTab: previousTab, performanceTab: performanceWorkspaceTab,
      previousTab: previousVisibleTab, tab: workspaceTab,
      playhead: sequencePlayheadRef.current, timedClockSeconds: timedPlaybackUiRef.current.clockSeconds,
    });
    if (transition === "flush-manual-snapshot") {
      // Snapshot playback belongs to the shared palette, not the sequencer tab.
      // Flush only its pending visual state so a rapid arrow-then-tab switch
      // highlights the sounding snapshot immediately, without another attack.
      const pending = pendingManualCueUiCommitRef.current.payload;
      cancelPendingManualCueUiCommit();
      if (pending) commitSequencePlaybackUi(pending);
      return;
    }
    if (transition !== "stop-sequencer") return;
    // Leaving the Sequencer should stop only voices owned by sequencer
    // playback. Live MIDI/controller notes belong to the always-mounted Keys
    // runtime and must survive workspace navigation just as they do when
    // entering the Sequencer.
    if (timedTransportStopRef.current) {
      timedTransportStopRef.current({ restoreStartTarget: false });
    } else {
      onStopSnapshot();
    }
  }, [
    onStopSnapshot,
    performanceWorkspaceTab,
    workspaceTab,
    cancelPendingManualCueUiCommit,
    commitSequencePlaybackUi,
  ]);

  const onSelectSequenceBar = useCallback(
    (barIndex) => {
      manualGestureRuntimeRef.current.cancelAll();
      keysRef.current?.stopSnapshot();
      sequenceRepeatPlaybackStateRef.current = {};
      pendingTransportSelectionRef.current = clearPendingTransportSelection();
      applyStoppedSequenceTransportState({
        barIndex,
        stepIndex: -1,
      });
    },
    [applyStoppedSequenceTransportState],
  );

  const onCueSequenceSnapshot = useCallback(
    (targetIndex) => {
      const nextState = resolvePendingSnapshotTransportState({
        targetIndex,
        snapshots,
        sequenceCueGroups,
        barIndexForTime,
      });
      if (!nextState) return;
      manualGestureRuntimeRef.current.cancelAll();
      keysRef.current?.stopSnapshot();
      sequenceRepeatPlaybackStateRef.current = {};
      pendingTransportSelectionRef.current = nextState.pendingTransportSelection;
      applyStoppedSequenceTransportState(nextState);
    },
    [applyStoppedSequenceTransportState, barIndexForTime, sequenceCueGroups, snapshots],
  );

  const onCueSequenceCue = useCallback(
    (targetCueIndex) => {
      const previewExpandedIds = buildCueExpandedSnapshotIdsAt(
        targetCueIndex,
        sequenceRuntimeModel.renderedSnapshots,
        sortedSequenceBars,
        sequenceRuntimeModel.sortedTempi,
        sequenceRuntimeModel.sequenceEvents,
      );
      const nextState = resolvePendingCueTransportState({
        targetCueIndex,
        sequenceCueGroups,
        sequenceEvents: sequenceRuntimeModel.sequenceEvents,
        snapshots,
        previewExpandedIds,
        barIndexForTime,
      });
      if (!nextState) return;
      manualGestureRuntimeRef.current.cancelAll();
      keysRef.current?.stopSnapshot();
      sequenceRepeatPlaybackStateRef.current = {};
      pendingTransportSelectionRef.current = nextState.pendingTransportSelection;
      applyStoppedSequenceTransportState(nextState);
    },
    [
      applyStoppedSequenceTransportState,
      barIndexForTime,
      sequenceCueGroups,
      sequenceRuntimeModel.renderedSnapshots,
      sequenceRuntimeModel.sequenceEvents,
      sequenceRuntimeModel.sortedTempi,
      snapshots,
      sortedSequenceBars,
    ],
  );

  // A bar change that would replace a bar asks first. The question cannot be
  // asked inside a state updater, so the change runs once against the current
  // bars to see whether it would replace one, and is then applied with the
  // answer. change(bars, confirmReplace) returns { bars, nextBarId }.
  const changeSequenceBars = useCallback(async (change) => {
    let replaces = false;
    change(sequenceBarsRef.current, () => { replaces = true; return false; });
    const replace = replaces && await askConfirm("There already is a bar at the specified position. Replace?",
      { confirmLabel: "Replace" });
    if (replaces && !replace) return;
    setSequenceBars((prev) => {
      const result = change(prev, () => replace);
      sequenceBarIdRef.current = result.nextBarId;
      return result.bars;
    });
  }, []);

  const onAddSequenceBar = useCallback((position = null, numerator = 4, denominator = 4) => {
    void changeSequenceBars((bars, confirmReplace) => addSequenceBarMarker({
      bars,
      nextBarId: sequenceBarIdRef.current + 1,
      position,
      numerator,
      denominator,
      confirmReplace,
    }));
  }, [changeSequenceBars]);

  const onDeleteSequenceBar = useCallback((id) => {
    setSequenceBars((prev) => prev.filter((bar) => bar.id !== id));
  }, []);

  const onAddMarkerSpan = useCallback((kind, span) => {
    if (kind === "tempo") setSequenceTempi(tempi => addTempoRamp({ tempi, ...span }));
    else setSequenceRepeats(repeats => addRepeatSpan({ repeats, ...span }));
  }, []);

  const onAddSequenceTempo = useCallback(
    (position = null, bpm = 60, mode = "immediate", beatNumerator = 1, beatDenominator = 4) => {
      setSequenceTempi((prev) =>
        addSequenceTempoMarker({
          tempi: prev,
          position,
          bpm,
          mode,
          beatNumerator,
          beatDenominator,
        }),
      );
    },
    [],
  );

  const onDeleteSequenceTempo = useCallback((id) => {
    setSequenceTempi((prev) => prev.filter((tempo) => tempo.id !== id));
  }, []);

  const onAddSequenceRepeat = useCallback((position = null, kind = "start", repeatCount = 2) => {
    setSequenceRepeats((prev) => addSequenceRepeatMarker({ repeats: prev, position, kind, repeatCount }));
  }, []);

  const onDeleteSequenceRepeat = useCallback((id) => {
    setSequenceRepeats((prev) => prev.filter((marker) => marker.id !== id));
  }, []);

  const onUpdateSequenceRepeat = useCallback((id, updates) => {
    setSequenceRepeats((prev) =>
      updateSequenceRepeatMarker({ repeats: prev, repeatId: id, updates }),
    );
  }, []);

  const onUpdateSequenceTempo = useCallback((id, updates) => {
    setSequenceTempi((prev) => updateSequenceTempoMarker({ tempi: prev, tempoId: id, updates }));
  }, []);

  const onUpdateSequenceBar = useCallback(
    (id, updates) => {
      void changeSequenceBars((bars, confirmReplace) => updateSequenceBarMarker({
        bars,
        snapshots,
        barId: id,
        updates,
        nextBarId: sequenceBarIdRef.current,
        confirmReplace,
      }));
    },
    [snapshots, changeSequenceBars],
  );

  const onMoveSequenceBar = useCallback(
    (fromId, position) => {
      void changeSequenceBars((bars, confirmReplace) => moveSequenceBarMarker({
        bars,
        snapshots,
        barId: fromId,
        position,
        nextBarId: sequenceBarIdRef.current,
        confirmReplace,
      }));
    },
    [snapshots, changeSequenceBars],
  );

  const onStepSequence = useCallback(
    (direction) => {
      const livePlayhead = sequencePlayheadRef.current;
      sequenceRepeatPlaybackStateRef.current = {};
      if (!snapshots.length) return;
      if (livePlayhead.preStart === true) {
        if (direction > 0) setSequenceBeforeStart();
        return;
      }
      const pendingSnapshotIndex = pendingTransportSelectionRef.current.snapshotIndex;
      if (direction < 0 && livePlayhead.stopped === true && pendingSnapshotIndex === 0) return;
      if (
        livePlayhead.stopped === true &&
        Number.isFinite(pendingSnapshotIndex) &&
        pendingSnapshotIndex >= 0
      ) {
        if (direction > 0) {
          playManualSnapshotAtIndex(pendingSnapshotIndex, null, { deferUi: true });
          return pendingSnapshotIndex;
        }
        const previousIndex = pendingSnapshotIndex - 1;
        if (previousIndex >= 0) {
          playManualSnapshotAtIndex(previousIndex, null, { deferUi: true });
          return previousIndex;
        }
        playSequencePosition(-1, null);
        return;
      }
      const current = Number.isFinite(livePlayhead.stepIndex) ? livePlayhead.stepIndex : -1;
      if (current < 0) {
        const target = snapshotIndexNearBar(livePlayhead.barIndex, direction);
        if (target < 0) {
          setSequenceBeforeStart({ preStart: direction < 0 });
          return;
        }
        if (target >= snapshots.length) {
          playSequencePosition(snapshots.length, null);
          return;
        }
        playManualSnapshotAtIndex(target, null, { deferUi: true });
        return target;
      }
      const next = Math.max(-1, Math.min(snapshots.length, current + direction));
      if (next >= 0 && next < snapshots.length) {
        playManualSnapshotAtIndex(next, null, { deferUi: true });
        return next;
      }
      playSequencePosition(next, null);
    },
    [
      playManualSnapshotAtIndex,
      playSequencePosition,
      snapshotIndexNearBar,
      snapshots.length,
      setSequenceBeforeStart,
    ],
  );

  const onStepSequenceMarker = useCallback(
    (direction) => {
      const livePlayhead = sequencePlayheadRef.current;
      const currentCueIndex = Number.isFinite(livePlayhead.markerIndex)
        ? livePlayhead.markerIndex
        : null;
      const playheadStepIndex = Number.isFinite(livePlayhead.stepIndex)
        ? livePlayhead.stepIndex
        : null;
      const playheadBarIndex = Number.isFinite(livePlayhead.barIndex)
        ? livePlayhead.barIndex
        : null;
      const recordCueNavigation = (type, detail, extraContext = {}, error = null) => {
        appendPersistedSequencerCrashDiagnostic({
          type,
          detail,
          context: {
            source: "cue-navigation",
            navigationDirection: direction,
            currentCueIndex,
            playheadStepIndex,
            playheadBarIndex,
            snapshotCountBefore: snapshots.length,
            workspaceTab,
            ...extraContext,
          },
          error,
        });
      };

      recordCueNavigation(
        "cue-navigation-requested",
        direction < 0 ? "Requested previous cue" : "Requested next cue",
        { navigationStage: "requested" },
      );

      try {
        if (!snapshots.length) {
          recordCueNavigation(
            "cue-navigation-resolved",
            "Ignored cue navigation because the sequence is empty",
            { navigationStage: "resolved", nextCueIndex: null },
          );
          return;
        }

        if (livePlayhead.preStart === true) {
          recordCueNavigation(
            "cue-navigation-resolved",
            direction > 0
              ? "Prepared the first cue from sequence pre-start"
              : "Kept cue navigation at sequence pre-start",
            { navigationStage: "resolved", nextCueIndex: -1, preStart: direction <= 0 },
          );
          if (direction > 0) setSequenceBeforeStart();
          return;
        }

        const cueCount = sequenceCueGroups.length;
        if (cueCount === 0) {
          const currentStep = playheadStepIndex ?? -1;
          if (currentStep < 0) {
            const target = snapshotIndexNearBar(livePlayhead.barIndex, direction);
            if (target < 0) {
              recordCueNavigation(
                "cue-navigation-resolved",
                "Resolved cue navigation to sequence start",
                { navigationStage: "resolved", nextCueIndex: -1 },
              );
              setSequenceBeforeStart({ preStart: direction < 0 });
              return;
            }
            if (target >= snapshots.length) {
              recordCueNavigation(
                "cue-navigation-resolved",
                "Resolved cue navigation to sequence end",
                { navigationStage: "resolved", nextCueIndex: cueCount },
              );
              playSequencePosition(snapshots.length, null);
              return;
            }
            recordCueNavigation(
              "cue-navigation-resolved",
              "Resolved cue navigation to snapshot playhead",
              {
                navigationStage: "resolved",
                nextCueIndex: null,
                snapshotId: snapshots[target]?.id ?? null,
              },
            );
            playSequencePosition(target, null);
            return;
          }

          const nextStep = Math.max(-1, Math.min(snapshots.length, currentStep + direction));
          recordCueNavigation(
            "cue-navigation-resolved",
            "Resolved cue navigation without cue markers",
            {
              navigationStage: "resolved",
              nextCueIndex: null,
              snapshotId: snapshots[nextStep]?.id ?? null,
            },
          );
          playSequencePosition(nextStep, null);
          return;
        }

        const atOff = playheadStepIndex == null || playheadStepIndex < 0;
        const atEnd = isSequenceEnd(playheadStepIndex, snapshots.length);
        let nextCue = currentCueIndex;
        const queuedCueIndex = pendingTransportSelectionRef.current.cueIndex;
        if (direction < 0 && livePlayhead.stopped === true && queuedCueIndex === 0) return;

        if (livePlayhead.stopped === true && queuedCueIndex != null) {
          if (direction > 0) {
            const queuedCueGroup = sequenceCueGroups[queuedCueIndex];
            if (!queuedCueGroup) {
              recordCueNavigation(
                "cue-navigation-error",
                "Resolved queued cue playback without a cue group",
                { navigationStage: "error", nextCueIndex: queuedCueIndex },
              );
              return;
            }
            recordCueNavigation(
              "cue-navigation-resolved",
              "Resolved next cue navigation to the queued cue",
              {
                navigationStage: "resolved",
                nextCueIndex: queuedCueIndex,
                snapshotId: snapshots[queuedCueGroup.snapshotIndex]?.id ?? null,
              },
            );
            playSequencePosition(queuedCueGroup.snapshotIndex, queuedCueIndex, { deferUi: true });
            return queuedCueIndex;
          }
          nextCue = queuedCueIndex - 1;
          if (nextCue < 0) {
            recordCueNavigation(
              "cue-navigation-resolved",
              "Resolved previous cue navigation to off state",
              { navigationStage: "resolved", nextCueIndex: -1 },
            );
            playSequencePosition(-1, null);
            return;
          }
        } else if (atOff) {
          nextCue = cueIndexNearBar(livePlayhead.barIndex, direction);
          if (nextCue < 0) {
            if (direction < 0) {
              recordCueNavigation(
                "cue-navigation-resolved",
                "Resolved previous cue navigation to off state",
                { navigationStage: "resolved", nextCueIndex: -1 },
              );
              setSequenceBeforeStart({ preStart: true });
              return;
            }
            recordCueNavigation(
              "cue-navigation-resolved",
              "Resolved next cue navigation to sequence end",
              { navigationStage: "resolved", nextCueIndex: cueCount - 1 },
            );
            playSequencePosition(snapshots.length, cueCount - 1);
            return;
          }
        } else if (atEnd) {
          if (direction >= 0) {
            recordCueNavigation(
              "cue-navigation-resolved",
              "Resolved next cue navigation to stay at sequence end",
              { navigationStage: "resolved", nextCueIndex: cueCount - 1 },
            );
            return;
          }
          nextCue = currentCueIndex == null ? cueCount - 1 : Math.max(0, currentCueIndex - 1);
        } else if (currentCueIndex == null) {
          const currentTime = Number(livePlayhead.stepIndex) + 1;
          nextCue =
            direction > 0
              ? sequenceCueGroups.findIndex((group) => group.time > currentTime)
              : sequenceCueGroups.findLastIndex((group) => group.time < currentTime);
          if (nextCue < 0) {
            recordCueNavigation(
              "cue-navigation-resolved",
              direction > 0
                ? "Resolved next cue navigation to sequence end"
                : "Resolved previous cue navigation to off state",
              { navigationStage: "resolved", nextCueIndex: direction > 0 ? cueCount - 1 : -1 },
            );
            playSequencePosition(direction > 0 ? snapshots.length : -1, null);
            return;
          }
        } else if (direction > 0) {
          const repeatAdvance = advanceCueIndexWithRepeats({
            currentCueIndex,
            cueCount,
            cueGroups: sequenceCueGroups,
            repeatSections: sequenceRepeatSections,
            repeatPlaybackState: sequenceRepeatPlaybackStateRef.current,
            playRepeats: sequencePlayRepeats,
          });
          sequenceRepeatPlaybackStateRef.current = repeatAdvance.nextRepeatPlaybackState;
          nextCue = repeatAdvance.nextCueIndex;
          if (nextCue >= cueCount) {
            recordCueNavigation(
              "cue-navigation-resolved",
              "Resolved next cue navigation beyond final cue",
              { navigationStage: "resolved", nextCueIndex: cueCount - 1 },
            );
            playSequencePosition(snapshots.length, cueCount - 1);
            return;
          }
          const nextCueGroup = sequenceCueGroups[nextCue];
          if (!nextCueGroup) {
            recordCueNavigation(
              "cue-navigation-error",
              "Resolved next cue index without a cue group",
              { navigationStage: "error", nextCueIndex: nextCue },
            );
            return;
          }
          recordCueNavigation(
            "cue-navigation-resolved",
            repeatAdvance.didLoop
              ? "Resolved next cue navigation with repeat loop"
              : "Resolved next cue navigation",
            {
              navigationStage: "resolved",
              nextCueIndex: nextCue,
              snapshotId: snapshots[nextCueGroup.snapshotIndex]?.id ?? null,
            },
          );
          playSequencePosition(nextCueGroup.snapshotIndex, nextCue, {
            hardRestart: repeatAdvance.didLoop,
            deferUi: true,
          });
          return nextCue;
        } else {
          sequenceRepeatPlaybackStateRef.current = {};
          nextCue = Math.max(-1, Math.min(cueCount, currentCueIndex + direction));
          if (nextCue < 0) {
            recordCueNavigation(
              "cue-navigation-resolved",
              "Resolved previous cue navigation to off state",
              { navigationStage: "resolved", nextCueIndex: -1 },
            );
            playSequencePosition(-1, null);
            return;
          }
        }

        const cueGroup = sequenceCueGroups[nextCue];
        if (!cueGroup) {
          recordCueNavigation("cue-navigation-error", "Resolved cue index without a cue group", {
            navigationStage: "error",
            nextCueIndex: nextCue,
          });
          return;
        }
        recordCueNavigation(
          "cue-navigation-resolved",
          direction < 0 ? "Resolved previous cue navigation" : "Resolved next cue navigation",
          {
            navigationStage: "resolved",
            nextCueIndex: nextCue,
            snapshotId: snapshots[cueGroup.snapshotIndex]?.id ?? null,
          },
        );
        playSequencePosition(cueGroup.snapshotIndex, nextCue, {
          deferUi: true,
          reverseStep: direction < 0 && currentCueIndex === nextCue + 1,
        });
        return nextCue;
      } catch (error) {
        recordCueNavigation(
          "cue-navigation-error",
          direction < 0
            ? "Previous cue navigation threw an error"
            : "Next cue navigation threw an error",
          { navigationStage: "error" },
          error,
        );
        throw error;
      }
    },
    [
      sequenceRepeatSections,
      cueIndexNearBar,
      playSequencePosition,
      sequenceCueGroups,
      sequencePlayRepeats,
      snapshotIndexNearBar,
      snapshots,
      setSequenceBeforeStart,
      workspaceTab,
    ],
  );

  const onJumpSequenceSnapshot = useCallback(
    (targetIndex, options) => {
      sequenceRepeatPlaybackStateRef.current = {};
      pendingTransportSelectionRef.current = clearPendingTransportSelection();
      const nextIndex = Number(targetIndex);
      if (!Number.isFinite(nextIndex)) return;
      if (nextIndex >= 0 && nextIndex < snapshots.length) {
        playManualSnapshotAtIndex(nextIndex, null, options);
        return;
      }
      playSequencePosition(nextIndex, null);
    },
    [playManualSnapshotAtIndex, playSequencePosition, snapshots.length],
  );

  const onJumpSequenceCue = useCallback(
    (targetCueIndex) => {
      sequenceRepeatPlaybackStateRef.current = {};
      pendingTransportSelectionRef.current = clearPendingTransportSelection();
      const nextCueIndex = Number(targetCueIndex);
      if (!Number.isFinite(nextCueIndex) || sequenceCueGroups.length === 0) return;
      if (nextCueIndex < 0 || nextCueIndex >= sequenceCueGroups.length) {
        playSequencePosition(nextCueIndex < 0 ? -1 : snapshots.length, null);
        return;
      }
      const safeCueIndex = Math.max(0, Math.min(sequenceCueGroups.length - 1, nextCueIndex));
      const cueGroup = sequenceCueGroups[safeCueIndex];
      if (!cueGroup) return;
      playSequencePosition(cueGroup.snapshotIndex, safeCueIndex);
    },
    [playSequencePosition, sequenceCueGroups, snapshots.length],
  );

  const onPlaySequence = useCallback((options) => {
    if (!snapshots.length) return;
    const pendingSnapshotIndex = pendingTransportSelectionRef.current.snapshotIndex;
    pendingTransportSelectionRef.current = clearPendingTransportSelection();
    if (sequencePlayheadRef.current.stopped === true &&
        Number.isInteger(pendingSnapshotIndex) && pendingSnapshotIndex >= 0 &&
        pendingSnapshotIndex < snapshots.length) {
      sequenceRepeatPlaybackStateRef.current = {};
      playManualSnapshotAtIndex(pendingSnapshotIndex, null, options);
      return;
    }
    if ((sequencePlayhead.stepIndex ?? -1) < 0) {
      const target = snapshotIndexNearBar(sequencePlayhead.barIndex, 1);
      sequenceRepeatPlaybackStateRef.current = {};
      if (target < 0) {
        playSequencePosition(-1, null);
        return;
      }
      if (target >= snapshots.length) {
        playSequencePosition(snapshots.length, null);
        return;
      }
      playManualSnapshotAtIndex(target, null, options);
      return;
    }
    if ((sequencePlayhead.stepIndex ?? -1) >= snapshots.length) {
      sequenceRepeatPlaybackStateRef.current = {};
      playSequencePosition(sequencePlayhead.stepIndex ?? -1, null);
      return;
    }
    playManualSnapshotAtIndex(sequencePlayhead.stepIndex ?? 0, sequencePlayhead.markerIndex, options);
  }, [
    playManualSnapshotAtIndex,
    playSequencePosition,
    sequencePlayhead.barIndex,
    sequencePlayhead.markerIndex,
    sequencePlayhead.stepIndex,
    snapshotIndexNearBar,
    snapshots.length,
  ]);

  const onResetSequencePlayhead = useCallback(() => {
    sequenceRepeatPlaybackStateRef.current = {};
    pendingTransportSelectionRef.current = clearPendingTransportSelection();
    resetTimedPlaybackUi();
    playSequencePosition(-1, null);
  }, [playSequencePosition, resetTimedPlaybackUi]);

  const onJumpSequenceEnd = useCallback(() => {
    const lastCueIndex = sequenceCueGroups.length > 0 ? sequenceCueGroups.length - 1 : null;
    const lastBarIndex = sortedSequenceBars.length > 0 ? sortedSequenceBars.length - 1 : 0;
    manualGestureRuntimeRef.current.cancelAll();
    keysRef.current?.stopSnapshot();
    sequenceRepeatPlaybackStateRef.current = {};
    pendingTransportSelectionRef.current = clearPendingTransportSelection();
    applyStoppedSequenceTransportState({
      barIndex: lastBarIndex,
      stepIndex: snapshots.length,
      markerIndex: lastCueIndex,
    });
    resetTimedPlaybackUi({
      stepIndex: snapshots.length,
      markerIndex: lastCueIndex,
      barIndex: lastBarIndex,
    });
  }, [
    applyStoppedSequenceTransportState,
    resetTimedPlaybackUi,
    sequenceCueGroups.length,
    snapshots.length,
    sortedSequenceBars.length,
  ]);

  const timedTransportClockRef = useRef(null);
  if (!timedTransportClockRef.current) timedTransportClockRef.current = createTransportClock();
  const getTimedTransportClockSeconds = useCallback(() =>
    timedTransportClockRef.current(keysRef.current?.synth, performance.now() / 1000), []);

  const recordManualCueBurstDiagnostic = useCallback((cueIndex, startedAtMs, applyDurationMs) => {
    if (!isTimedTransportDiagnosticsEnabled()) return;
    const state = manualCueDiagnosticsRef.current;
    const intervalMs =
      Number.isFinite(state.lastTriggerMs) && Number.isFinite(startedAtMs)
        ? Math.max(0, startedAtMs - state.lastTriggerMs)
        : null;
    state.lastTriggerMs = startedAtMs;
    state.firstTriggerMs ??= startedAtMs;
    state.minimumIntervalMs =
      intervalMs == null
        ? state.minimumIntervalMs
        : state.minimumIntervalMs == null
          ? intervalMs
          : Math.min(state.minimumIntervalMs, intervalMs);
    state.triggerCount += 1;
    state.maximumApplyDurationMs = Math.max(
      state.maximumApplyDurationMs,
      Number(applyDurationMs) || 0,
    );
    state.latestCueIndex = cueIndex;
    if (state.frameId != null) return;

    state.frameId = window.requestAnimationFrame((frameAtMs) => {
      const pending = manualCueDiagnosticsRef.current;
      const firstTriggerMs = pending.firstTriggerMs;
      appendPersistedTimedTransportDiagnostic({
        type: "manual-cue-frame",
        clockSeconds: frameAtMs / 1000,
        cueIndex: Number.isFinite(pending.latestCueIndex) ? pending.latestCueIndex + 1 : null,
        playbackIndex: pending.latestCueIndex,
        frameIntervalMs: Number.isFinite(firstTriggerMs) ? frameAtMs - firstTriggerMs : null,
        triggerIntervalMs: pending.minimumIntervalMs,
        durationMs: pending.maximumApplyDurationMs,
        queueDepth: pending.triggerCount,
        detail: "manual cue triggers received before the next animation frame",
      });
      pending.frameId = null;
      pending.firstTriggerMs = null;
      pending.minimumIntervalMs = null;
      pending.triggerCount = 0;
      pending.maximumApplyDurationMs = 0;
      pending.latestCueIndex = null;
    });
  }, []);

  useEffect(
    () => () => {
      const frameId = manualCueDiagnosticsRef.current.frameId;
      if (frameId != null) window.cancelAnimationFrame(frameId);
    },
    [],
  );

  const onPlaySequenceCue = useCallback(
    (cueIndex, options = {}) => {
      const startedAtMs = performance.now();
      sequenceRepeatPlaybackStateRef.current = {};
      const index = Number(cueIndex);
      if (!Number.isFinite(index) || index < 0 || index >= sequenceCueGroups.length) return;
      const cueGroup = sequenceCueGroups[index];
      if (!cueGroup) return;
      playSequencePosition(cueGroup.snapshotIndex, index, {
        deferUi: options?.deferUi === true,
      });
      recordManualCueBurstDiagnostic(index, startedAtMs, performance.now() - startedAtMs);
    },
    [playSequencePosition, recordManualCueBurstDiagnostic, sequenceCueGroups],
  );

  const onPlayTimedSequenceCue = useCallback(
    (cueIndex, timedCueTrigger, options = {}) => {
      cancelPendingManualCueUiCommit();
      const index = Number(cueIndex);
      if (!Number.isFinite(index) || index < 0 || index >= sequenceCueGroups.length) return;
      const cueGroup = sequenceCueGroups[index];
      if (!cueGroup) return;
      const clockSeconds = getTimedTransportClockSeconds();
      const barIndex = barIndexForTime(cueGroup.time);
      const hardRestart = options?.hardRestart === true || timedCueTrigger?.repeatJump != null;
      const notes = sequencePlaybackNotesAtPosition(cueGroup.snapshotIndex, index);
      applySequencePlayback(cueGroup.snapshotIndex, index, notes, {
        hardRestart,
        updateUi: false,
      });
      timedPlaybackUiRef.current = {
        clockSeconds,
        stepIndex: cueGroup.snapshotIndex,
        markerIndex: index,
        barIndex,
      };
    },
    [
      applySequencePlayback,
      barIndexForTime,
      cancelPendingManualCueUiCommit,
      getTimedTransportClockSeconds,
      sequenceCueGroups,
      sequencePlaybackNotesAtPosition,
    ],
  );

  const applySequenceWorkspaceMutationFocus = useCallback(
    (result) => {
      const nextState = resolveWorkspaceMutationTransportState({
        focus: result?.focus,
        snapshots: result?.snapshots,
        bars: result?.bars,
      });
      if (!nextState) return;
      manualGestureRuntimeRef.current.cancelAll();
      keysRef.current?.stopSnapshot();
      sequenceRepeatPlaybackStateRef.current = {};
      pendingTransportSelectionRef.current = nextState.pendingTransportSelection;
      resetTimedPlaybackUi(nextState.timedPlaybackUi);
      applyStoppedSequenceTransportState(nextState);
      setManualPlayingSnapshotIds([]);
    },
    [applyStoppedSequenceTransportState, resetTimedPlaybackUi],
  );

  const onDeleteSnapshot = useCallback(
    (id) => {
      const manualGestureIds = [...(manualSnapshotGesturesRef.current.get(id) ?? [])];
      for (const gestureId of manualGestureIds) {
        manualGestureRuntimeRef.current.cancel(gestureId);
      }
      if (playingSnapshotId === id && manualGestureIds.length === 0) {
        keysRef.current?.stopSnapshot();
        setPlayingSnapshotId(null);
      }
      const result = deleteSnapshotFromWorkspace({
        snapshots,
        bars: sequenceBars,
        tempi: sequenceTempi,
        repeats: sequenceRepeats,
        snapshotId: id,
        selectedSnapshotId,
        selectedSnapshotMarker,
      });
      snapshotsRef.current = result.snapshots;
      sequenceBarsRef.current = result.bars;
      setSequenceBars(result.bars);
      setSequenceTempi(result.tempi);
      setSequenceRepeats(result.repeats);
      setSnapshots(result.snapshots);
      setSelectedSnapshotId(result.selectedSnapshotId);
      setSelectedSnapshotMarker(result.selectedSnapshotMarker);
      applySequenceWorkspaceMutationFocus(result);
      return result;
    },
    [
      applySequenceWorkspaceMutationFocus,
      playingSnapshotId,
      selectedSnapshotId,
      selectedSnapshotMarker,
      sequenceBars,
      sequenceRepeats,
      sequenceTempi,
      snapshots,
    ],
  );

  const onDeleteAllSnapshots = useCallback(() => {
    manualGestureRuntimeRef.current.cancelAll();
    keysRef.current?.stopSnapshot();
    setPlayingSnapshotId(null);
    setManualPlayingSnapshotIds([]);
    const cleared = buildClearedSequenceWorkspaceState();
    setSnapshots(cleared.snapshots);
    setSelectedSnapshotId(cleared.selectedSnapshotId);
    setSelectedSnapshotMarker(cleared.selectedSnapshotMarker);
    setSequenceBars(cleared.bars);
    setSequenceTempi(cleared.tempi);
    setSequenceRepeats(cleared.repeats);
    snapshotIdRef.current = cleared.ids.snapshotId;
    sequenceBarIdRef.current = cleared.ids.barId;
    setActiveSequenceSource(cleared.activeSequenceSource);
    setActiveSequenceBuiltInName(cleared.activeSequenceBuiltInName);
    setActiveSequenceName(cleared.activeSequenceName);
    setActiveSequenceSavedName(cleared.activeSequenceSavedName);
    setActiveSequenceDescription(cleared.activeSequenceDescription);
    setSequenceIncludeSound(false);
    setManualArpeggiation(cleared.manualArpeggiation);
    playSequencePosition(-1, null);
  }, [playSequencePosition]);

  const onClearSequence = useCallback(() => {
    manualGestureRuntimeRef.current.cancelAll();
    keysRef.current?.stopSnapshot();
    setPlayingSnapshotId(null);
    setManualPlayingSnapshotIds([]);
    const cleared = buildClearedSequenceWorkspaceState();
    setSnapshots(cleared.snapshots);
    setSelectedSnapshotId(cleared.selectedSnapshotId);
    setSelectedSnapshotMarker(cleared.selectedSnapshotMarker);
    setSequenceBars(cleared.bars);
    setSequenceTempi(cleared.tempi);
    setSequenceRepeats(cleared.repeats);
    snapshotIdRef.current = cleared.ids.snapshotId;
    sequenceBarIdRef.current = cleared.ids.barId;
    setActiveSequenceSource(cleared.activeSequenceSource);
    setActiveSequenceBuiltInName(cleared.activeSequenceBuiltInName);
    setActiveSequenceName(cleared.activeSequenceName);
    setActiveSequenceSavedName(cleared.activeSequenceSavedName);
    setActiveSequenceDescription(cleared.activeSequenceDescription);
    setSequenceIncludeSound(false);
    setManualArpeggiation(cleared.manualArpeggiation);
    playSequencePosition(-1, null);
  }, [playSequencePosition]);

  const onSequenceNameChange = useCallback((value) => {
    const nextName = String(value ?? "");
    setActiveSequenceName(nextName);
  }, []);

  const onSequenceSaved = useCallback((name) => {
    const nextName = String(name ?? "").trim();
    setActiveSequenceSource("user");
    setActiveSequenceBuiltInName("");
    setActiveSequenceName(nextName);
    setActiveSequenceSavedName(nextName);
  }, []);

  const onMoveSnapshot = useCallback(
    (fromId, toId, side = "before") => {
      const currentSnapshots = snapshotsRef.current;
      const fromIndex = currentSnapshots.findIndex((snapshot) => snapshot.id === fromId);
      const toIndex = currentSnapshots.findIndex((snapshot) => snapshot.id === toId);
      const transactionId = createSequencerDiagnosticTransactionId("snapshot-move");
      appendPersistedSequencerCrashDiagnostic(
        {
          type: "snapshot-move-requested",
          detail: "Requested snapshot reposition",
          context: {
            source: "sequencer",
            snapshotId: fromId,
            targetSnapshotId: toId,
            transactionId,
            commitKind: "snapshot-move",
            targetKind: side,
            fromPosition: fromIndex < 0 ? null : fromIndex + 1,
            toPosition: toIndex < 0 ? null : toIndex + 1,
            snapshotCountBefore: currentSnapshots.length,
            workspaceTab,
            ...readSequencerDiagnosticMemory(),
          },
        },
        globalThis.sessionStorage,
        { immediate: true },
      );
      const nextSnapshots = moveSnapshotInWorkspace({
        snapshots: currentSnapshots,
        fromId,
        toId,
        side,
      });
      if (nextSnapshots === currentSnapshots) return;
      const nextIndex = nextSnapshots.findIndex((snapshot) => snapshot.id === fromId);
      snapshotsRef.current = nextSnapshots;
      persistSequenceWorkspace({ snapshots: nextSnapshots });
      setSnapshots(nextSnapshots);
      appendPersistedSequencerCrashDiagnostic(
        {
          type: "snapshot-move-applied",
          detail: "Applied snapshot reposition",
          context: {
            source: "sequencer",
            snapshotId: fromId,
            targetSnapshotId: toId,
            transactionId,
            commitKind: "snapshot-move",
            targetKind: side,
            fromPosition: fromIndex + 1,
            toPosition: nextIndex < 0 ? null : nextIndex + 1,
            snapshotCountBefore: currentSnapshots.length,
            snapshotCountAfter: nextSnapshots.length,
            workspaceTab,
            ...readSequencerDiagnosticMemory(),
          },
        },
        globalThis.sessionStorage,
        { immediate: true },
      );
    },
    [persistSequenceWorkspace, workspaceTab],
  );

  const onDuplicateSnapshot = useCallback(
    (fromId, toId, side = "before") => {
      const result = duplicateSnapshotInWorkspace({
        snapshots,
        bars: sequenceBars,
        tempi: sequenceTempi,
        repeats: sequenceRepeats,
        fromId,
        toId,
        side,
        nextSnapshotId: snapshotIdRef.current + 1,
      });
      snapshotIdRef.current = result.ids.snapshotId;
      setSnapshots(result.snapshots);
      setSequenceBars(result.bars);
      setSequenceTempi(result.tempi);
      setSequenceRepeats(result.repeats);
    },
    [sequenceBars, sequenceRepeats, sequenceTempi, snapshots],
  );

  const commitRangeEdit = useCallback((result) => {
    snapshotsRef.current = result.snapshots;
    sequenceBarsRef.current = result.bars;
    persistSequenceWorkspace({
      snapshots: result.snapshots,
      bars: result.bars,
      tempi: result.tempi,
      repeats: result.repeats,
    });
    setSnapshots(result.snapshots);
    setSequenceBars(result.bars);
    setSequenceTempi(result.tempi);
    setSequenceRepeats(result.repeats);
    setSelectedSnapshotId(result.selectedSnapshotId);
    setSelectedSnapshotMarker(result.selectedSnapshotMarker);
    applySequenceWorkspaceMutationFocus(result);
  }, [applySequenceWorkspaceMutationFocus, persistSequenceWorkspace]);

  const onInsertSnapshotCopyBlock = useCallback(
    (block, insertionPosition) => {
      const result = insertSnapshotCopyBlock({
        snapshots: snapshotsRef.current,
        bars: sequenceBarsRef.current,
        tempi: sequenceTempi,
        repeats: sequenceRepeats,
        block,
        insertionPosition,
        nextSnapshotId: snapshotIdRef.current + 1,
        nextBarId: sequenceBarIdRef.current,
      });
      if (result.error) return result.error;
      snapshotIdRef.current = result.ids.snapshotId;
      sequenceBarIdRef.current = result.ids.barId;
      commitRangeEdit(result);
      return result;
    },
    [
      commitRangeEdit,
      sequenceRepeats,
      sequenceTempi,
    ],
  );

  const onMoveSnapshotRange = useCallback(
    (selection, insertionPosition) => {
      const snapshotCountBefore = snapshotsRef.current.length;
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-range-move-requested",
        detail: "Requested move of snapshot range",
        context: {
          source: "sequencer",
          startPosition: selection?.startPosition ?? null,
          endPosition: selection?.endPosition ?? null,
          insertionPosition,
          includeBars: selection?.includeBars === true,
          includeTempi: selection?.includeTempi === true,
          includeRepeats: selection?.includeRepeats === true,
          snapshotCountBefore,
          selectedSnapshotId,
          workspaceTab,
        },
      });
      const result = moveSnapshotRangeInWorkspace({
        addMeter: selection.addMeter, deleteMarkers: selection.deleteMarkers,
        transposition: selection.transposition,
        snapRange: selection.snapRange,
        resetNoteOffsets: selection.resetNoteOffsets,
        articulation: selection.articulation,
        snapshots: snapshotsRef.current,
        bars: sequenceBarsRef.current,
        tempi: sequenceTempi,
        repeats: sequenceRepeats,
        startPosition: selection?.startPosition,
        endPosition: selection?.endPosition,
        insertionPosition,
        includeBars: selection?.includeBars === true,
        includeTempi: selection?.includeTempi === true,
        includeRepeats: selection?.includeRepeats === true,
        selectedSnapshotId,
        selectedSnapshotMarker,
        nextSnapshotId: snapshotIdRef.current + 1,
        nextBarId: sequenceBarIdRef.current,
      });
      if (result.error) return result.error;
      if (!result.changed) return result;
      sequenceBarIdRef.current = result.ids.barId;
      commitRangeEdit(result);
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-range-move-applied",
        detail: "Applied move of snapshot range",
        context: {
          source: "sequencer",
          startPosition: result.range?.startPosition ?? null,
          endPosition: result.range?.endPosition ?? null,
          insertionPosition: result.insertionPosition ?? null,
          includeBars: selection?.includeBars === true,
          includeTempi: selection?.includeTempi === true,
          includeRepeats: selection?.includeRepeats === true,
          snapshotCountBefore,
          snapshotCountAfter: result.snapshots.length,
          selectedSnapshotId: result.selectedSnapshotId,
          workspaceTab,
        },
      });
      return result;
    },
    [
      commitRangeEdit,
      selectedSnapshotId,
      selectedSnapshotMarker,
      sequenceRepeats,
      sequenceTempi,
      workspaceTab,
    ],
  );

  const onDeleteSnapshotRange = useCallback(
    (selection) => {
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-range-delete-requested",
        detail: "Requested deletion of snapshot range",
        context: {
          source: "sequencer",
          startPosition: selection?.startPosition ?? null,
          endPosition: selection?.endPosition ?? null,
          includeBars: selection?.includeBars === true,
          includeTempi: selection?.includeTempi === true,
          includeRepeats: selection?.includeRepeats === true,
          snapshotCountBefore: snapshotsRef.current.length,
          selectedSnapshotId,
          workspaceTab,
        },
      });
      const result = deleteSnapshotRangeFromWorkspace({
        snapshots: snapshotsRef.current,
        bars: sequenceBarsRef.current,
        tempi: sequenceTempi,
        repeats: sequenceRepeats,
        startPosition: selection?.startPosition,
        endPosition: selection?.endPosition,
        includeBars: selection?.includeBars === true,
        includeTempi: selection?.includeTempi === true,
        includeRepeats: selection?.includeRepeats === true,
        selectedSnapshotId,
        selectedSnapshotMarker,
      });
      if (result.error) {
        appendPersistedSequencerCrashDiagnostic({
          type: "snapshot-range-delete-failed",
          detail: "Failed to delete snapshot range",
          context: {
            source: "sequencer",
            startPosition: selection?.startPosition ?? null,
            endPosition: selection?.endPosition ?? null,
            includeBars: selection?.includeBars === true,
            includeTempi: selection?.includeTempi === true,
            includeRepeats: selection?.includeRepeats === true,
            snapshotCountBefore: snapshotsRef.current.length,
            selectedSnapshotId,
            workspaceTab,
          },
        });
        return result.error;
      }
      const snapshotCountBefore = snapshotsRef.current.length;
      commitRangeEdit(result);
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-range-delete-applied",
        detail: "Applied deletion of snapshot range",
        context: {
          source: "sequencer",
          startPosition: result.range?.startPosition ?? null,
          endPosition: result.range?.endPosition ?? null,
          includeBars: selection?.includeBars === true,
          includeTempi: selection?.includeTempi === true,
          includeRepeats: selection?.includeRepeats === true,
          snapshotCountBefore,
          snapshotCountAfter: result.snapshots.length,
          selectedSnapshotId: result.selectedSnapshotId,
          workspaceTab,
        },
      });
      return result;
    },
    [
      commitRangeEdit,
      selectedSnapshotId,
      selectedSnapshotMarker,
      sequenceRepeats,
      sequenceTempi,
      workspaceTab,
    ],
  );

  const pendingEditedSnapshotReplayRef = useRef(null);
  useEffect(() => {
    const pending = pendingEditedSnapshotReplayRef.current;
    pendingEditedSnapshotReplayRef.current = null;
    if (pending == null) return;
    const position = sequencePlayheadRef.current;
    if (position.stopped || position.markerIndex !== pending.markerIndex ||
        position.stepIndex !== pending.stepIndex ||
        Number.isFinite(timedPlaybackUiRef.current.clockSeconds) ||
        (position.markerIndex == null && snapshots[position.stepIndex]?.id !== pending.id)) return;
    if (position.markerIndex != null) {
      const pitches = sequencePlaybackNotesAtPosition(position.stepIndex, position.markerIndex)
        .map(note => note.midicents).sort((a, b) => a - b);
      if (JSON.stringify(pitches) === pending.cuePitches) return;
    }
    // Wait for the edited notes and derived playback callbacks, not the old
    // render's snapshot. This is edit-driven; cursor/scroll updates do no work.
    cancelPendingManualCueUiCommit();
    cancelManualSnapshotGestures();
    if (position.markerIndex != null) {
      playSequencePosition(position.stepIndex, position.markerIndex, { hardRestart: true });
    } else {
      playManualSnapshotAtIndex(position.stepIndex);
    }
  }, [snapshots, cancelPendingManualCueUiCommit, cancelManualSnapshotGestures,
    playManualSnapshotAtIndex, playSequencePosition, sequencePlaybackNotesAtPosition]);

  // Apply several snapshot updates as one transaction: one array rebuild, one
  // replay check, one persist and one state update. `audible: false` marks a
  // notation-only edit (e.g. a respelling), which never rearticulates notes.
  const onUpdateSnapshots = useCallback(
    (entries, { audible = true } = {}) => {
      const list = (entries ?? []).filter((entry) => entry?.id != null);
      if (list.length === 0) return;
      const ids = list.map((entry) => entry.id);
      const updateKeys = [...new Set(list.flatMap((entry) => Object.keys(entry.updates ?? {})))];
      const diagnosticContext = getActiveSequencerDiagnosticTransaction() ?? {};
      const noteCount = (snapshotList, id) =>
        snapshotList.find((snapshot) => snapshot.id === id)?.notes?.length ?? null;
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-update-requested",
        detail: "Requested snapshot workspace update",
        context: {
          source: "sequencer",
          transactionId: diagnosticContext.transactionId,
          commitKind: diagnosticContext.commitKind,
          snapshotId: ids[0],
          snapshotIds: ids.length > 1 ? ids : undefined,
          selectedSnapshotId,
          snapshotCountBefore: snapshotsRef.current.length,
          updateKeys,
          noteCountBefore: noteCount(snapshotsRef.current, ids[0]),
          noteCountAfter: Array.isArray(list[0].updates?.notes) ? list[0].updates.notes.length : null,
          workspaceTab,
        },
      });
      const nextSnapshots = updateSnapshotsInWorkspace({
        snapshots: snapshotsRef.current,
        updates: list,
        snapshotLabelMode,
      });
      const position = sequencePlayheadRef.current;
      if (audible && !position.stopped &&
          !Number.isFinite(timedPlaybackUiRef.current.clockSeconds)) {
        const pitches = snapshot => JSON.stringify(
          (snapshot?.notes ?? []).map(note => note.midicents).sort((a, b) => a - b),
        );
        // A field update preserves snapshot order. Compare only the playing
        // snapshot, or stop at the first changed pitch for a multi-snapshot cue.
        const before = snapshotsRef.current;
        const changedPitchAt = (after, index) => {
          const prior = before[index];
          return prior && after && prior.notes !== after.notes &&
            prior.notes?.length === after.notes?.length && pitches(prior) !== pitches(after);
        };
        const index = position.markerIndex != null
          ? nextSnapshots.findIndex(changedPitchAt)
          : position.stepIndex;
        const replayId = index >= 0 && (position.markerIndex != null ||
          changedPitchAt(nextSnapshots[index], index)) ? nextSnapshots[index]?.id : null;
        if (replayId != null) {
          pendingEditedSnapshotReplayRef.current = {
            id: replayId, stepIndex: position.stepIndex, markerIndex: position.markerIndex,
            cuePitches: JSON.stringify(sequencePlaybackNotesAtPosition(
              position.stepIndex, position.markerIndex,
            ).map(note => note.midicents).sort((a, b) => a - b)),
          };
        }
      }
      appendPersistedSequencerCrashDiagnostic({
        type: "snapshot-update-applied",
        detail: "Applied snapshot workspace update",
        context: {
          source: "sequencer",
          transactionId: diagnosticContext.transactionId,
          commitKind: diagnosticContext.commitKind,
          snapshotId: ids[0],
          snapshotIds: ids.length > 1 ? ids : undefined,
          selectedSnapshotId,
          snapshotCountBefore: snapshotsRef.current.length,
          snapshotCountAfter: nextSnapshots.length,
          updateKeys,
          noteCountBefore: noteCount(snapshotsRef.current, ids[0]),
          noteCountAfter: noteCount(nextSnapshots, ids[0]),
          workspaceTab,
        },
      });
      snapshotsRef.current = nextSnapshots;
      persistSequenceWorkspace({
        snapshots: nextSnapshots,
      });
      setSnapshots(nextSnapshots);
    },
    [persistSequenceWorkspace, selectedSnapshotId, snapshotLabelMode, workspaceTab,
      sequencePlaybackNotesAtPosition],
  );
  const onUpdateSnapshot = useCallback(
    (id, updates) => onUpdateSnapshots([{ id, updates }]),
    [onUpdateSnapshots],
  );

  const onResetSnapshotDescription = useCallback(
    (id) => {
      const nextSnapshots = resetSnapshotDescriptionInWorkspace({
        snapshots: snapshotsRef.current,
        snapshotId: id,
        snapshotLabelMode,
      });
      snapshotsRef.current = nextSnapshots;
      persistSequenceWorkspace({ snapshots: nextSnapshots });
      setSnapshots(nextSnapshots);
    },
    [persistSequenceWorkspace, snapshotLabelMode],
  );

  useEffect(() => {
    setSequencePlayhead((prev) => {
      if (snapshots.length === 0) {
        return prev.stepIndex === -1 && prev.markerIndex == null && prev.stopped
          ? prev
          : { ...prev, stepIndex: -1, markerIndex: null, stopped: true };
      }
      const previousStep = Number.isFinite(prev.stepIndex) ? prev.stepIndex : -1;
      if (previousStep < 0) {
        return prev.markerIndex == null ? prev : { ...prev, markerIndex: null };
      }
      if (previousStep >= snapshots.length) {
        const markerIndex =
          prev.markerIndex == null || sequenceCueGroups.length === 0
            ? null
            : Math.max(0, Math.min(sequenceCueGroups.length - 1, prev.markerIndex));
        return prev.stepIndex === snapshots.length && markerIndex === prev.markerIndex
          ? prev
          : { ...prev, stepIndex: snapshots.length, markerIndex };
      }
      const stepIndex = Math.max(0, Math.min(snapshots.length - 1, previousStep));
      const markerIndex =
        prev.markerIndex == null || sequenceCueGroups.length === 0
          ? null
          : Math.max(0, Math.min(sequenceCueGroups.length - 1, prev.markerIndex));
      return stepIndex === prev.stepIndex && markerIndex === prev.markerIndex
        ? prev
        : { ...prev, stepIndex, markerIndex };
    });
  }, [sequenceCueGroups, snapshots]);

  // Stops timed playback or the sounding snapshot and releases every voice.
  // PANIC also resets the octave; opening a workspace keeps it.
  const stopPlaybackAndVoices = useCallback(() => {
    // Cancel schedulers and deferred UI commits before silencing engines so
    // neither a queued cue nor its presentation can revive after PANIC.
    cancelPendingManualCueUiCommit();
    cancelManualSnapshotGestures();
    if (timedTransportStopRef.current) {
      timedTransportStopRef.current({ restoreStartTarget: false });
    } else {
      onStopSnapshot();
    }
    presentSnapshotPalette(snapshotPaletteBodyRef.current, null);
    guardianPanic();
    keysRef.current?.panic();
    keybindingsRef.current?.releaseAll();
  }, [guardianPanic, onStopSnapshot, cancelManualSnapshotGestures, cancelPendingManualCueUiCommit]);
  const panicPlayback = useCallback(() => {
    stopPlaybackAndVoices();
    resetOctave();
  }, [stopPlaybackAndVoices, resetOctave]);

  const suppressTouchClickUntilRef = useRef(0);
  const runTouchControlAction = useCallback((e, action) => {
    if (e.pointerType !== "touch") return false;
    e.preventDefault();
    e.stopPropagation();
    suppressTouchClickUntilRef.current = Date.now() + 700;
    action();
    return true;
  }, []);
  const skipSuppressedTouchClick = useCallback((e) => {
    if (Date.now() > suppressTouchClickUntilRef.current) return false;
    suppressTouchClickUntilRef.current = 0;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }, []);
  const refreshKeyboardAndAudio = useCallback(async () => {
    stopInterruptedManualPlaybackRef.current?.();
    if (keysRef.current) {
      keysRef.current.resizeHandler();
      keysRef.current.scheduleImmediateGridRedraw();
    }
    if (!userHasInteracted) {
      await primeAudioFromUserInteraction();
      if (keysRef.current) keysRef.current.scheduleImmediateGridRedraw();
      return;
    }
    // Explicit iOS refresh is the escape hatch for a context which reports
    // running but produces no audio. Do not await normal resume first: that
    // promise itself can stall after a lock-screen interruption.
    await restoreBuiltInAudio();
    audioNeedsHardRefreshRef.current = false;
    if (keysRef.current) keysRef.current.scheduleImmediateGridRedraw();
  }, [
    primeAudioFromUserInteraction,
    userHasInteracted,
    restoreBuiltInAudio,
  ]);

  const clampModulationPalettePos = useCallback((position) => {
    if (typeof window === "undefined") return position;
    const paletteEl = modulationPaletteRef.current;
    const rect = paletteEl?.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportWidth = viewport?.width ?? window.innerWidth;
    const viewportHeight = viewport?.height ?? window.innerHeight;
    const width = rect?.width ?? 260;
    const headerHeight =
      paletteEl?.querySelector(".modulation-palette-header")?.getBoundingClientRect().height ?? 34;
    const minVisibleWidth = Math.min(120, Math.max(80, width * 0.45));
    const minX = Math.round(8 - width + minVisibleWidth);
    const maxX = Math.round(viewportWidth - minVisibleWidth - 8);
    const minY = 8;
    const maxY = Math.round(viewportHeight - headerHeight - 8);
    return {
      x: Math.min(Math.max(position.x, minX), Math.max(minX, maxX)),
      y: Math.min(Math.max(position.y, minY), Math.max(minY, maxY)),
    };
  }, []);

  const clampSnapshotPalettePos = useCallback((position) => {
    if (typeof window === "undefined") return position;
    const paletteEl = snapshotPaletteRef.current;
    const rect = paletteEl?.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportWidth = viewport?.width ?? window.innerWidth;
    const viewportHeight = viewport?.height ?? window.innerHeight;
    const width = rect?.width ?? 220;
    const headerHeight =
      paletteEl?.querySelector(".snapshot-palette-header")?.getBoundingClientRect().height ?? 34;
    const minVisibleWidth = Math.min(120, Math.max(84, width * 0.5));
    const minX = Math.round(8 - width + minVisibleWidth);
    const maxX = Math.round(viewportWidth - minVisibleWidth - 8);
    const minY = 8;
    const maxY = Math.round(viewportHeight - headerHeight - 8);
    return {
      x: Math.min(Math.max(position.x, minX), Math.max(minX, maxX)),
      y: Math.min(Math.max(position.y, minY), Math.max(minY, maxY)),
    };
  }, []);

  useEffect(() => {
    const onPointerMove = (e) => {
      if (!modulationPaletteDragRef.current) return;
      const { pointerId, offsetX, offsetY } = modulationPaletteDragRef.current;
      if (e.pointerId !== pointerId) return;
      modulationPaletteUserMovedRef.current = true;
      setModulationPalettePos(
        clampModulationPalettePos({
          x: Math.max(8, e.clientX - offsetX),
          y: Math.max(8, e.clientY - offsetY),
        }),
      );
    };
    const onPointerUp = (e) => {
      if (!modulationPaletteDragRef.current) return;
      if (e.pointerId !== modulationPaletteDragRef.current.pointerId) return;
      modulationPaletteDragRef.current = null;
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [clampModulationPalettePos]);

  useEffect(() => {
    const onPointerMove = (e) => {
      if (!snapshotPaletteDragRef.current) return;
      const { pointerId, offsetX, offsetY } = snapshotPaletteDragRef.current;
      if (e.pointerId !== pointerId) return;
      snapshotPaletteUserMovedRef.current = true;
      setSnapshotPalettePos(
        clampSnapshotPalettePos({
          x: Math.max(8, e.clientX - offsetX),
          y: Math.max(8, e.clientY - offsetY),
        }),
      );
    };
    const onPointerUp = (e) => {
      if (!snapshotPaletteDragRef.current) return;
      if (e.pointerId !== snapshotPaletteDragRef.current.pointerId) return;
      snapshotPaletteDragRef.current = null;
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [clampSnapshotPalettePos]);

  useEffect(() => {
    if (!performancePalettesVisible) return undefined;
    const applyDefaultPosition = () => {
      setModulationPalettePos(current => retainPalettePosition(current,
        clampModulationPalettePos(modulationPaletteUserMovedRef.current
          ? current : getDefaultModulationPalettePos())));
    };
    return watchPaletteLayout([sidebarRef.current, modulationPaletteRef.current], applyDefaultPosition);
  }, [clampModulationPalettePos, performancePalettesVisible, workspaceTab,
    activeManualView, active, modulationState?.history?.length]);

  useEffect(() => {
    if (!snapshotPaletteVisible || snapshots.length === 0) return undefined;
    const applyDefaultPosition = () => {
      setSnapshotPalettePos(current => retainPalettePosition(current,
        clampSnapshotPalettePos(snapshotPaletteUserMovedRef.current
          ? current : getDefaultSnapshotPalettePos())));
    };
    // Stack only after Modulation History's corrected position reaches the DOM.
    // Its late appearance, size changes and font loading must also restack us.
    return watchPaletteLayout([sidebarRef.current, modulationPaletteRef.current,
      snapshotPaletteRef.current], applyDefaultPosition, 2);
  }, [clampSnapshotPalettePos, modulationPaletteCollapsed,
    modulationState?.history?.length, modulationPalettePos.x, modulationPalettePos.y,
    snapshotPaletteVisible, snapshots.length, workspaceTab, activeManualView, active]);

  // Long-press sidebar button to toggle latch (sustain while playing)
  const longPressTimer = useRef(null);
  const longPressFired = useRef(false);

  const onSidebarTouchStart = useCallback(
    (_e) => {
      primeAudioFromUserInteraction();
      longPressFired.current = false;
      longPressTimer.current = setTimeout(() => {
        longPressFired.current = true;
        if (keysRef.current) keysRef.current.latchToggle();
      }, 400);
    },
    [primeAudioFromUserInteraction],
  );

  const onSidebarTouchEnd = useCallback((e) => {
    clearTimeout(longPressTimer.current);
    if (longPressFired.current) {
      e.preventDefault();
    }
  }, []);

  const onSidebarTouchMove = useCallback(() => {
    clearTimeout(longPressTimer.current);
  }, []);

  useEffect(() => {
    if (!keysRef.current || textEntryActive || viewportKeyboardOpen) return undefined;
    const timer = setTimeout(() => {
      keysRef.current?.resizeHandler?.();
      keysRef.current?.scheduleImmediateGridRedraw?.();
    }, 320);
    return () => {
      clearTimeout(timer);
    };
  }, [active, workspaceTab, textEntryActive, viewportKeyboardOpen]);

  useEffect(() => {
    // Enable the app — triggers synth creation and makes the keyboard visible.
    setReady(true);
  }, []);

  const { onChange, onAtomicChange, exquisModePending, exquisPendingSettings, exquisTransitionGate } = useSettingsChange(settings, setSettings, {
    midi,
    setMidiLearnActive,
    setHakenPedalLearnActive,
    keysRef,
    setLatch,
    bumpImportCount,
    onUserScaleEdit,
  });

  const applySequenceModWheelChange = useCallback((value) => {
    const nextValue = clampSequenceTimbreModWheel(value);
    sequenceTimbreModWheelValueRef.current = nextValue;
    // The synth-level CC1 route runs first so live/non-sequence voices still
    // follow the physical wheel. Sequence voices then assert their intended
    // timbre: either the wheel-shaped value or the unmodified stored value.
    applySequenceTimbreModWheelToActiveSnapshotHexes(
      keysRef.current,
      sequenceTimbreModWheelEnabledRef.current ? nextValue : NEUTRAL_SEQUENCE_TIMBRE_MOD_WHEEL,
    );
  }, []);
  const applyBrightness = useCallback(value => {
    onOscBrightnessChange(value);
    applySequenceModWheelChange(Math.round(value * 127));
  }, [onOscBrightnessChange, applySequenceModWheelChange]);
  const soundSession = useSoundSession(settings, onAtomicChange, applyDsfControls, {
    oscBrightness, applyBrightness,
    applySampleEnvelope,
    releaseHandlers: { osc_releaseEnvelope: onOscReleaseEnvelopeChange, osc_releaseTime: onOscReleaseTimeChange },
    applyMixer: (key, value) => applyMixerParameter(key, value, {
      sample: onVolumeChange, layer: onOscLayerVolumeChange, recall: soundRecall,
    }),
  });
  soundSessionRef.current = soundSession;
  const editBrightness = useCallback(value => {
    soundSession.setParameter("osc_brightness", value);
  }, [soundSession]);
  const soundRecall = useSoundRecall({
    fluidOutputEnabled: !!settings.output_fluidsynth,
    localServerOff: settings.osc_local && settings.osc_server_off,
    discardEdits: soundSession.discardEdits,
    changeFluidProgram(value, policy) {
      onAtomicChange({ fluidsynth_preset: value });
      keysRef.current?.updateLiveOutputState?.(null, synthRef.current, policy, { scope: "fluidsynth" });
    },
    beginPatch(updates, policy, bankReady, bankMix, signal, scope) {
      activeSoundfontRestore.abort();
      patchTransitionRef.current = { policy, bankReady, bankMix, signal, scope };
      onAtomicChange(updates);
      setPatchRevision(previous => previous + 1);
    },
    updateBank(preset) { onAtomicChange({ fluidsynth_preset: preset }); },
    canLoadColdBank: () => keysRef.current?.isSoundInteractionIdle?.() !== false &&
      ![...(keysRef.current?._soundingSnapshotHexes ?? [])].some(note => !note.release) &&
      canLoadColdSoundfont(keysRef.current),
  }, settings.output_fluidsynth);
  // Knob sweeps through sound menus. A pending step dies with its engine.
  const [soundSelector] = useState(createSoundSelector);
  useEffect(() => soundSelector.cancel, [soundSelector, settings.output_sample, settings.output_fluidsynth]);
  const setBoundEngine = useBoundEngineSwitches({ settings, keysRef, soundRecall, onChange, setSettings,
    onError: error => audioRecovery.startupFailed("FluidSynth", error) });
  // Routes that no longer fit the scale (set below, with the tuning workspace).
  const unfitRoutesRef = useRef(new Map());
  const onStepModulationRoute = useCallback((routeIndex, delta) => {
    if (modulationMode !== "idle") return;
    const keys = keysRef.current;
    if (unfitRoutesRef.current.has(routeIndex)) {
      // Such a route steps only back to 0, until it is changed or deleted.
      const count = Math.trunc(Number(keys?.getModulationState?.()?.history?.[routeIndex]?.count) || 0);
      if (Math.abs(count + delta) >= Math.abs(count)) return;
    }
    keys?.stepModulationRoute?.(routeIndex, delta);
  }, [modulationMode]);
  const canvas = {
    "octave-down": () => shiftOctave(-1),
    "octave-state": toggleOctaveDeferred,
    "octave-up": () => shiftOctave(1),
    sustain: () => keysRef.current?.latchToggle(),
    mod: () => {
      if (!keysRef.current?.toggleModulationArm) return;
      if (modulationMode === "idle") setModulationArmed(true);
      keysRef.current.toggleModulationArm();
    },
    panic: panicPlayback,
    snapshot: onTakeSnapshot,
  };
  const canvasActionsRef = useRef(canvas);
  canvasActionsRef.current = canvas;
  // Keyboard commands run the same actions as the on-screen buttons.
  const onCanvasCommand = useCallback(id => {
    if (id.startsWith("transport:")) return transportCommandsRef.current?.run(id.slice("transport:".length));
    return canvasActionsRef.current[id]?.();
  }, []);
  function canvasControlProps(id) {
    return {
      "data-binding-target": "recall:canvas:" + id,
      "data-binding-menu": id.startsWith("octave-") ? "octave" : undefined,
      "data-binding-label": canvasControls[id],
      onPointerDown(e) {
        if (e.button !== 0) return;
        if (id === "octave-down" || id === "octave-up") {
          e.preventDefault();
          e.stopPropagation();
        }
        runTouchControlAction(e, canvas[id]);
      },
      onClick(e) {
        if (skipSuppressedTouchClick(e)) return;
        e.stopPropagation();
        canvas[id]();
      },
    };
  }
  // The one active Scale Degree Filter and its global preferences: stored,
  // given to the keyboard at once, and sent to the Lumatone LEDs when they
  // change (always for a direct choice, otherwise when Auto Send is on).
  const onDegreeFilterChange = (updates, { send = false } = {}) => {
    if (!updates) return;
    const keys = keysRef.current;
    const live = keys?.settings ?? settings;
    const changed = Object.entries(updates).some(([key, next]) => live[key] !== next);
    for (const [key, next] of Object.entries(updates))
      persistMidiControllerPref(inputController, key, next, settings, updates);
    onAtomicChange(updates);
    if (!keys?.settings) return;
    Object.assign(keys.settings, updates);
    if (changed && (send || keys.settings.lumatone_led_sync)) keys.syncLumatoneLEDs?.();
  };
  function applyFilterChoice(choice, options) {
    if (!choice) return;
    rememberFilterSelection(choice.selectionKey, choice.name);
    onDegreeFilterChange(choice.updates, options);
  }
  // Called, not read here: the input controller is resolved further down.
  const snapshotIncludeZero = () => includeZeroFor(settings, inputController?.id);
  // Select with Snapshot: playing a snapshot selects its auto-generated filter.
  // Read through a ref so playback callbacks keep stable identities.
  sendSnapshotFilterRef.current = (snapshotIndex) => {
    if (!settings.degree_filter_snapshots || !settings.degree_filter_send_with_snapshot) return;
    applyFilterChoice(resolveSnapshotFilter(snapshotIndex, settings, snapshots, tuningRuntime,
      { includeZero: snapshotIncludeZero() }), { send: true });
  };
  const keybindings = useKeybindings(soundSession, settings, midi, midiTick, soundRecall, setBoundEngine, {
    // Older bindings name the Lumatone or Continuum menu; both now choose the
    // one Scale Degree Filter. "All Keys Dark" stays a Lumatone setting.
    filter(controller, action, value) {
      if (controller === "lumatone" && action === "select" && value === "dark") {
        onDegreeFilterChange({ lumatone_degree_filter_dark: true }, { send: true });
        return;
      }
      const choice = resolveFilterBinding(action, value, settings, snapshots, tuningRuntime,
        { includeZero: snapshotIncludeZero() });
      if (choice && controller === "lumatone" && settings.lumatone_degree_filter_dark)
        choice.updates = { ...choice.updates, lumatone_degree_filter_dark: false };
      applyFilterChoice(choice);
    },
    setMidiSetting(id, value) {
      applyMidiBindingSetting(id, value, onChange, exquisLedsRef.current);
    },
    selectSoundOption: (id, value) => soundSelector.step(id, settings, soundRecall, onChange, value),
    layerEnabled: index => oscLayerSwitches.read(index),
    setLayerEnabled(index, on) {
      if (on && !settings.output_osc) {
        for (let layer = 0; layer < OSC_LAYER_KEYS.length; layer++) {
          oscLayerSwitches.set(layer, layer === index);
          onOscLayerVolumeChange(layer, soundSession.readMixer(OSC_LAYER_KEYS[layer]));
        }
        setBoundEngine("output_osc", true);
        return;
      }
      oscLayerSwitches.set(index, on);
      onOscLayerVolumeChange(index, soundSession.readMixer(OSC_LAYER_KEYS[index]));
    },
    snap: snapSequenceToCurrentTuning, setSnap: setSnapSequenceToCurrentTuning,
    stepModulation: onStepModulationRoute, canvas, transport: transportCommandsRef,
    read: id => id === "transport:speed" ? Math.log2(sequencePlaybackSpeed) : sequencePlaybackPitchOffset,
    set: (id, value) => id === "transport:speed"
      ? setSequencePlaybackSpeed(clampSequencePlaybackSpeed(2 ** value))
      : commitSequencePlaybackPitchOffset(value),
    tuning(action, group, value) {
      const builtin = group === "builtin";
      const records = builtin
        ? builtinTunings
        : orderedLibrary("tunings", cachedUserTunings());
      const index = group === activeSource ? records.findIndex(record => record.name === activePresetName) : -1;
      const target = action === "step" ? adjacentRecord(records, index, value) : records.find(record => record.name === value);
      if (!target) return;
      // The cached library stays read-only; the loaded tuning gets its own copy.
      const load = () => builtin ? onLoadBuiltinPreset(target) : onLoadCustomPreset(structuredClone(target));
      if (isPresetDirty && target !== records[index]) {
        void askConfirm("Discard current unsaved tuning?", { confirmLabel: "Discard" }).then(ok => { if (ok) load(); });
        return;
      }
      load();
    },
  });
  keybindingsRef.current = keybindings;
  const latchTakesPedal = useCallback((port, channel, cc) => keybindings.latchTakesPedal(port, channel, cc), [keybindings]);

  const exquisBindingPort = useMemo(() => {
    if (exquisRawPorts?.input) return exquisRawPorts.input.id;
    for (const input of midi?.inputs?.values() ?? []) {
      if (input.state !== "disconnected" && detectController(input.name?.toLowerCase() ?? "")?.id === "exquis") return input.id;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Web MIDI mutates the input map in place on hot-plug.
  }, [exquisRawPorts?.input, midi, midiTick]);
  useLayoutEffect(() => keybindings.setExquisPort(exquisBindingPort), [keybindings, exquisBindingPort]);
  // BIND's switch: whether the computer keyboard plays the canvas.
  const [keyboardPlays, setKeyboardPlays] = useState(keybindings.keyboardPlays);
  const keyboardPresent = useKeyboardPresent();
  useEffect(() => {
    const sync = () => setKeyboardPlays(keybindings.keyboardPlays);
    keybindings.changes.addEventListener("change", sync);
    return () => keybindings.changes.removeEventListener("change", sync);
  }, [keybindings]);
  const [timedRunning, setTimedRunning] = useState(false);
  const [transportPaused, setTransportPaused] = useState(false);
  const transportPlaying = timedRunning || sequencePlayhead.stopped === false || manualPlayingSnapshotIds.length > 0;
  const stopButtonState = transportPaused ? "paused" : transportPlaying ? "playing" : "stopped";
  // Load Now ("Stop Playback & Load" while playing): pause timed playback
  // where it is, so PLAY resumes from there, stop a sounding cue, and release
  // every note. Only in silence can FluidSynth unload a bank to make room, and
  // a frozen audio clock would otherwise hold the sequence mid-phrase.
  const playbackSoundingRef = useRef(false);
  playbackSoundingRef.current = transportPlaying && !transportPaused;
  useEffect(() => { setLoadNowStopsPlayback(transportPlaying && !transportPaused); },
    [transportPlaying, transportPaused]);
  useEffect(() => () => setLoadNowStopsPlayback(false), []);
  const pauseForSoundfontLoad = useCallback(() => {
    cancelPendingManualCueUiCommit();
    cancelManualSnapshotGestures();
    if (!timedTransportPauseRef.current?.() && playbackSoundingRef.current) onStopSnapshot();
    keysRef.current?.panic();
    keybindingsRef.current?.releaseAll();
  }, [onStopSnapshot, cancelManualSnapshotGestures, cancelPendingManualCueUiCommit]);
  useEffect(() => setLoadNowPreparation(pauseForSoundfontLoad), [pauseForSoundfontLoad]);
  useLaunchControlXL(midi, midiTick, keybindings, timedRunning, settings, oscLayerSwitches, snapSequenceToCurrentTuning, octaveTranspose, stopButtonState);
  // Keep the editor draft when leaving SEQUENCER, even with no keyboard or
  // MIDI transport bindings. Don't load the editor just to retain a draft.
  const editedSequenceRevision = useRef(null);
  useLayoutEffect(() => {
    if (performanceWorkspaceTab === "sequencer") editedSequenceRevision.current = sequenceLoadRevision;
  }, [performanceWorkspaceTab, sequenceLoadRevision]);
  const [boundTransport, setBoundTransport] = useState(false);
  useLayoutEffect(() => {
    const sync = () => setBoundTransport(keybindings.bindings.some(({ target }) =>
      target.id.startsWith("recall:transport:") || target.id.startsWith("recall:position:")));
    sync();
    keybindings.changes.addEventListener("change", sync);
    return () => keybindings.changes.removeEventListener("change", sync);
  }, [keybindings]);

  const transportActive = performanceWorkspaceTab === "sequencer" ||
    ((keyboardPlays || boundTransport) && snapshots.length > 0);
  const retainEditor = snapshots.length > 0 && editedSequenceRevision.current === sequenceLoadRevision;

  // Validate that all required settings are present and consistent.
  // This prevents Keys from being constructed with invalid state that would crash.
  const isValid = useMemo(() => {
    // Layout validation: hexSize must meet the layout minimum, rotation must be a number
    const hasLayout =
      settings.rSteps &&
      settings.drSteps &&
      settings.hexSize &&
      settings.hexSize >= MIN_HEX_SIZE &&
      typeof settings.rotation === "number";

    // Scale validation: must have a scale array with at least one element
    const hasScale =
      settings.scale &&
      Array.isArray(settings.scale) &&
      settings.scale.length > 0 &&
      settings.equivSteps;

    // Label validation: check requirements based on selected key_labels type.
    // Each label type has different data requirements:
    // - 'no_labels', 'enumerate', 'cents': need only scale
    // - 'scala_names': needs scale (to generate scala_names)
    // - 'note_names': needs note_names array with elements
    const labelType = settings.key_labels;
    const labelsValid =
      !labelType ||
      labelType === "no_labels" ||
      labelType === "enumerate" ||
      labelType === "cents" ||
      (labelType === "scala_names" && hasScale) ||
      (labelType === "note_names" &&
        settings.note_names &&
        Array.isArray(settings.note_names) &&
        settings.note_names.length > 0) ||
      (labelType === "heji" && hasScale);

    const normalizedColors = normalizeColors(settings);
    // Color validation: spectrum mode uses the central hue directly; when
    // spectrum is off, missing note_colors are auto-derived from that same hue.
    const colorsValid =
      !!normalizedColors.fundamental_color &&
      Array.isArray(normalizedColors.note_colors) &&
      normalizedColors.note_colors.length > 0;

    return hasLayout && hasScale && labelsValid && colorsValid;
  }, [settings]);

  const connectedInput =
    midi && settings.midiin_device && settings.midiin_device !== "OFF"
      ? (midi.inputs.get(settings.midiin_device) ??
        Array.from(midi.inputs.values()).find((input) => input.id === settings.midiin_device) ??
        null)
      : null;
  const inputController = useMemo(() => {
    const overrideId = settings.midiin_controller_override || "auto";
    if (overrideId !== "auto") return getControllerById(overrideId);
    return connectedInput?.name ? detectController(connectedInput.name.toLowerCase()) : null;
  }, [connectedInput, settings.midiin_controller_override]);
  activeInputControllerIdRef.current = inputController?.id ?? null;
  const layoutSettings = useMemo(() => ({
    ...settings, ...effectiveExquisLayout(settings, inputController?.id),
    hexSize: scaleHexSizeForScreen(settings.hexSize),
  }), [settings, inputController?.id]);

  // Tuning/runtime derivation for the live Hexatone surface.
  const tuningImpactKey = useMemo(() => settingsImpactKey(settings, "tuning"), [settings]);
  const structuralImpactKey = useMemo(() => settingsImpactKey(layoutSettings, "structural"), [layoutSettings]);
  // A Commit in place (MODULATION HISTORY palette) changes the tuning's
  // fields, not the surface: the live Keys adopts them. Its impact keys then
  // stand for the ones before, until anything else changes.
  const adoptedImpactKeysRef = useRef({});
  const adoptImpactKey = (kind, key) => {
    const alias = adoptedImpactKeysRef.current[kind];
    if (!alias) return key;
    if (alias.from === key) return alias.to;
    delete adoptedImpactKeysRef.current[kind];
    return key;
  };
  const keysReconstructionExtras = useMemo(
    () => ({ midiAccess, midiTick, presetRuntimeResetRevision }),
    [midiAccess, midiTick, presetRuntimeResetRevision],
  );
  const keysReconstructionImpactKey = useMemo(
    () => adoptImpactKey("reconstruction",
      settingsImpactKey(layoutSettings, "keysReconstruction", keysReconstructionExtras)),
    [layoutSettings, keysReconstructionExtras],
  );
  const musicalSurfaceResetImpactKey = useMemo(
    () => adoptImpactKey("surface",
      settingsImpactKey(layoutSettings, "musicalSurfaceReset", { presetRuntimeResetRevision })),
    [layoutSettings, presetRuntimeResetRevision],
  );
  const colorImpactKey = useMemo(() => settingsImpactKey(settings, "colors"), [settings]);
  const inputRuntimeImpactKey = useMemo(
    () => settingsImpactKey(settings, "inputRuntime"),
    [settings],
  );
  const outputRuntimeImpactKey = useMemo(
    () => settingsImpactKey(settings, "outputRuntime"),
    [settings],
  );
  const tuningWorkspace = useMemo(
    () =>
      settings.scale && Array.isArray(settings.scale) && settings.scale.length > 0
        ? createScaleWorkspace({
            scale: settings.scale,
            reference_degree: settings.reference_degree,
            fundamental: settings.fundamental,
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tuningImpactKey is the settings-impact registry key; unrelated settings must not rebuild the tuning workspace.
    [tuningImpactKey],
  );
  const tuningRuntime = useMemo(
    () => (tuningWorkspace ? normalizeWorkspaceForKeys(tuningWorkspace) : null),
    [tuningWorkspace],
  );
  const modulationDegreeLabel = useCallback(
    (degree) => {
      if (degree == null) return "";
      const slot = tuningWorkspace?.lookup?.byDegree?.get(degree);
      return slot?.sourceText || slot?.exactRole?.ratioText || String(degree);
    },
    [tuningWorkspace],
  );
  const modulationSummary = useMemo(() => {
    return deriveModulationSummaryText(modulationState, modulationDegreeLabel, tuningWorkspace);
  }, [modulationDegreeLabel, modulationState, tuningWorkspace]);
  const {
    modulationHistory,
    deferredModulationHistory,
    activeDeferredModulationKey,
    hasActiveDeferredModulation,
  } = useDeferredModulationHistory(modulationState, keysRef);
  const activeModulationLibrary = useMemo(
    () => modulationState?.history ?? presetModulationLibrary,
    [modulationState, presetModulationLibrary],
  );
  const sharedLibraryKey = useMemo(() => ExtractModulationLibrary.to(activeModulationLibrary), [activeModulationLibrary]);
  const previousLibraryKey = useRef(sharedLibraryKey);
  useEffect(() => {
    if (previousLibraryKey.current === sharedLibraryKey) return;
    previousLibraryKey.current = sharedLibraryKey;
    setSettings(previous => ({ ...previous, modulation_library: sharedLibraryKey === "[]" ? null : JSON.parse(sharedLibraryKey) }));
  }, [sharedLibraryKey, setSettings]);
  const hasCommittableModulation = useMemo(
    () => hasActiveModulationHistory(activeModulationLibrary),
    [activeModulationLibrary],
  );
  const modulationPaletteVisible = modulationHistory.length > 0;
  const currentFundamentalSummary = useMemo(() => {
    return deriveCurrentFundamentalSummary(tuningWorkspace, deferredModulationHistory, {
      fundamental: settings.fundamental,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deferredModulationHistory is intentionally represented by deferredModulationHistoryKey so palette clicks do not synchronously re-render modulation-dependent table displays.
  }, [tuningWorkspace, activeDeferredModulationKey, settings.fundamental]);
  // Key steps move the layout only in Fixed Do / Moveable Layout: there they must reach the target.
  const routeLayout = useMemo(
    () => (settings.modulation_style === "fixed_do" ? { rSteps: settings.rSteps, drSteps: settings.drSteps } : null),
    [settings.modulation_style, settings.rSteps, settings.drSteps],
  );
  // Routes whose degree a scale edit removed: they wait for a new target or ×.
  const [lostRouteKeys, setLostRouteKeys] = useState(() => new Set());
  const unfitRouteByIndex = useMemo(() => {
    const unfit = new Map(unfitRoutes(modulationHistory, tuningWorkspace, routeLayout).map(item => [item.index, item]));
    for (const [index, item] of unfit) {
      if (lostRouteKeys.has(routeKey(item.entry))) unfit.set(index, { ...item, reason: "missing_degree" });
    }
    return unfit;
  }, [modulationHistory, tuningWorkspace, routeLayout, lostRouteKeys]);
  unfitRoutesRef.current = unfitRouteByIndex;
  // A route of the current modulation that no longer fits must not enter the tuning.
  const hasUnfitActiveRoute = useMemo(
    () => [...unfitRouteByIndex.values()].some(item => Math.trunc(Number(item.entry?.count) || 0) !== 0),
    [unfitRouteByIndex],
  );
  // The repairs offered for each unfit route at 0: degrees with its interval
  // (degree, entry), and its own degrees with their new interval (entry).
  const routeRepairsByIndex = useMemo(() => new Map([...unfitRouteByIndex.values()].map(item => {
    const { entry } = item;
    const retargets = item.targets.filter(degree => degree !== entry.targetDegree)
      .map(degree => ({ degree, entry: refitRoute(entry, degree, tuningWorkspace, routeLayout) }))
      .filter(option => option.entry).slice(0, 3);
    const newInterval = item.reason === "interval_changed"
      ? refitRoute(entry, entry.targetDegree, tuningWorkspace, routeLayout) : null;
    return [item.index, { retargets, newInterval }];
  })), [unfitRouteByIndex, tuningWorkspace, routeLayout]);
  const onReplaceModulationRoute = useCallback((routeIndex, entry) => {
    if (entry) keysRef.current?.replaceModulationRoute?.(routeIndex, entry);
  }, []);
  // Only the layout changed: the key step to the target is found again, by itself.
  useEffect(() => {
    if (modulationMode !== "idle") return;
    for (const item of unfitRouteByIndex.values()) {
      if (item.reason === "geometry_changed" && item.repair && Math.trunc(Number(item.entry?.count) || 0) === 0) {
        onReplaceModulationRoute(item.index, item.repair);
      }
    }
  }, [unfitRouteByIndex, modulationMode, onReplaceModulationRoute]);
  const onClearModulationRoute = useCallback((routeIndex) => {
    if (!keysRef.current?.clearModulationRoute) return;
    keysRef.current.clearModulationRoute(routeIndex);
  }, []);
  const onResetModulationRoutes = useCallback(() => {
    if (!keysRef.current?.resetModulationRouteCounts) return;
    keysRef.current.resetModulationRouteCounts();
  }, []);
  // Input runtime: derived from settings, passed to Keys as the authoritative
  // source of truth for all input mode decisions. Keys reads from inputRuntime
  // rather than from settings directly for any input-related branch.
  const linnstrumentUserFirmwareEligible =
    inputController?.id === "linnstrument" &&
    !usesScaleMapping(settings.midiin_mapping_target) &&
    !settings.midi_passthrough &&
    !!settings.midiin_device &&
    settings.midiin_device !== "OFF";
  const bypassAllocation = linnstrumentBypassAllocation(inputController, settings);
  const effectiveMpeInput = resolveMpeInputEnabled(inputController, settings, {
    userFirmwareEligible: linnstrumentUserFirmwareEligible,
  });
  const linnstrumentBypassNonMpe = !!bypassAllocation && !effectiveMpeInput &&
    !!settings.midiin_device && settings.midiin_device !== "OFF";
  const linnstrumentBypassChannelPerRow =
    linnstrumentBypassNonMpe && bypassAllocation === "channel_per_row";
  const linnstrumentBypassSingleChannel =
    linnstrumentBypassNonMpe && bypassAllocation === "single_channel";
  const forceScaleTarget =
    inputController?.id === "tonalplexus" && settings.tonalplexus_input_mode === "layout_205";
  // MIDI with Incoming Tuning runs as the scale target with exact pitches.
  const incomingTuningInput = !forceScaleTarget &&
    settings.midiin_mapping_target === INCOMING_TUNING_TARGET;
  // Snapped, incoming notes take the nearest scale degree and light its key.
  const incomingSnapInput = incomingTuningInput && !!settings.midiin_incoming_snap;
  const inputTarget = forceScaleTarget || incomingTuningInput
    ? "scale" : settings.midiin_mapping_target || "hex_layout";
  const lumatoneSequentialInput = inputController?.id === "lumatone" && settings.midi_passthrough;
  const inputNormalizationSettings = useMemo(
    () => ({
      tonalplexus_input_mode: settings.tonalplexus_input_mode,
      equivSteps: settings.equivSteps,
      scale: settings.scale,
      equivInterval: settings.equivInterval,
      center_degree: settings.center_degree,
    }),
    [
      settings.tonalplexus_input_mode,
      settings.equivSteps,
      settings.scale,
      settings.equivInterval,
      settings.center_degree,
    ],
  );
  const normalizedSeqAnchor = useMemo(
    () =>
      inputController?.normalizeInput?.(
        settings.midiin_anchor_channel ?? 1,
        settings.midiin_anchor_note ?? 60,
        inputNormalizationSettings,
      ) ?? {
        channel: settings.midiin_anchor_channel ?? 1,
        note: settings.midiin_anchor_note ?? 60,
      },
    [
      inputController,
      settings.midiin_anchor_channel,
      settings.midiin_anchor_note,
      inputNormalizationSettings,
    ],
  );

  const hakenRasterFilter = controllerDegreeFilter(settings, "hakenaudio");
  const inputRuntime = useMemo(
    () => ({
      target: inputTarget,
      incomingTuning: incomingTuningInput && !incomingSnapInput,
      incomingSnap: incomingSnapInput,
      incomingSnapDrift: settings.midiin_incoming_drift ?? INCOMING_DEFAULT_DRIFT,
      incomingSnapAdapt: settings.midiin_incoming_adapt ?? INCOMING_DEFAULT_ADAPT,
      incomingSnapRadius: settings.midiin_incoming_radius ?? INCOMING_DEFAULT_RADIUS,
      incomingSnapFrameOrder: settings.midiin_incoming_frame_order ?? INCOMING_DEFAULT_FRAME_ORDER,
      incomingSnapProtect: settings.midiin_incoming_protect ?? INCOMING_DEFAULT_PROTECT,
      incomingSnapDeviation: settings.midiin_incoming_deviation ?? INCOMING_DEFAULT_DEVIATION,
      incomingSnapStability: settings.midiin_incoming_stability ?? 0,
      incomingSnapModDepth: settings.midiin_incoming_mod_depth ?? INCOMING_DEFAULT_MOD_DEPTH,
      incomingSnapModCost: settings.midiin_incoming_mod_cost ?? INCOMING_DEFAULT_MOD_COST,
      incomingSnapHomeward: settings.midiin_incoming_homeward ?? INCOMING_DEFAULT_HOMEWARD,
      incomingSnapFirstPull: settings.midiin_incoming_first_pull ?? INCOMING_DEFAULT_FIRST_PULL,
      incomingSnapSubstitute: settings.midiin_incoming_substitute ?? INCOMING_DEFAULT_SUBSTITUTE,
      incomingSnapModSteps: settings.midiin_incoming_mod_steps ?? INCOMING_DEFAULT_MOD_STEPS,
      incomingSnapWindowMs: settings.midiin_incoming_window ?? INCOMING_DEFAULT_WINDOW_MS,
      layoutMode:
        inputController?.id === "hakenaudio"
          ? "controller_geometry"
          : settings.midi_passthrough
            ? "sequential"
            : "controller_geometry",
      mpeInput: effectiveMpeInput,
      seqAnchorNote: normalizedSeqAnchor.note,
      seqAnchorChannel: normalizedSeqAnchor.channel,
      stepsPerChannel: settings.midiin_steps_per_channel,
      stepsPerChannelDefault: settings.equivSteps,
      channelGroupSize: settings.midiin_channel_group_size ?? 1,
      legacyChannelMode: settings.midiin_channel_legacy,
      // Channel Pressure → Most Recent Note never applies to MPE input, whose
      // pressure is already per note.
      pressureMode: settings.pressure_to_recent && !effectiveMpeInput ? "recency" : "all",
      pressureFadeTime: settings.pressure_fade_time ?? 100,
      // Wheel settings kept here for Keys to use alongside routing mode.
      wheelToRecent: linnstrumentBypassNonMpe ? false : settings.wheel_to_recent,
      wheelPortamento: settings.wheel_portamento ?? true,
      wheelPortamentoTime: settings.wheel_portamento_time ?? 60,
      wheelRange: settings.midiin_bend_range ?? "28/27",
      // In sequential/bypass mode, each Lumatone channel is an independent
      // polyphonic input stream in either Hex Layout or nearest-scale mode.
      // Keep pressure/timbre attached to notes from that channel. Pitch-wheel
      // routing is independent: Lumatone uses the normal non-MPE wheel path.
      perChannelExpression: linnstrumentBypassChannelPerRow || lumatoneSequentialInput,
      // Lumatone's global wheel is independent of layout-encoded channels.
      perChannelPitchBend: linnstrumentBypassChannelPerRow,
      wheelUsesInterval: linnstrumentBypassSingleChannel,
      wheelSemitones: settings.midi_wheel_semitones ?? 2,
      // A null interval follows the hardware range on both attack and glide.
      bendRange: effectiveMpeInput &&
        (inputController?.id === "hakenaudio" || !settings.midiin_custom_bend_interval)
        ? null : settings.midiin_bend_range ?? "28/27",
      bypassBend: !!settings.midiin_bend_bypass,
      // The MIDI In field owns scaling. Continuum defaults to 96 semitones,
      // but an explicit user setting must reach every output unchanged.
      scaleBendRange:
        settings.midiin_scale_bend_range ?? (inputController?.id === "hakenaudio" ? 96 : 48),
      hakenXGlideShaping: settings.hakenaudio_x_glide_shaping ?? 100,
      hakenXGlideMode: settings.hakenaudio_x_glide_mode ?? "pitch_bending",
      hakenReverseY: !!settings.hakenaudio_reverse_y,
      hakenPressureVelocity: settings.hakenaudio_pressure_velocity ?? 64,
      hakenNoteOffDelay: settings.hakenaudio_note_off_delay ?? 20,
      hakenRasterThrottleMs: settings.hakenaudio_raster_throttle_ms ?? 10,
      hakenRasterAttackSuppressionMs: settings.hakenaudio_raster_attack_suppression_ms ?? 80,
      hakenRasterStability: settings.hakenaudio_raster_stability ?? 25,
      hakenRasterFilterMode: hakenRasterFilter.mode,
      hakenRasterFilter: hakenRasterFilter.filter,
      hakenApplyRasterInPitchBending: settings.hakenaudio_apply_raster_in_pitch_bending ?? false,
      hakenShapeXGlideToRaster: settings.hakenaudio_shape_x_glide_to_raster ?? false,
    }),
    [
      inputController,
      inputTarget,
      incomingTuningInput,
      incomingSnapInput,
      settings.midiin_incoming_drift,
      settings.midiin_incoming_adapt,
      settings.midiin_incoming_radius,
      settings.midiin_incoming_frame_order,
      settings.midiin_incoming_protect,
      settings.midiin_incoming_deviation,
      settings.midiin_incoming_stability,
      settings.midiin_incoming_mod_depth,
      settings.midiin_incoming_mod_cost,
      settings.midiin_incoming_homeward,
      settings.midiin_incoming_first_pull,
      settings.midiin_incoming_substitute,
      settings.midiin_incoming_mod_steps,
      settings.midiin_incoming_window,
      lumatoneSequentialInput,
      normalizedSeqAnchor,
      settings.midi_passthrough,
      effectiveMpeInput,
      settings.midiin_steps_per_channel,
      settings.equivSteps,
      settings.midiin_channel_group_size,
      settings.midiin_channel_legacy,
      settings.pressure_to_recent,
      settings.pressure_fade_time,
      settings.wheel_to_recent,
      settings.wheel_portamento,
      settings.wheel_portamento_time,
      settings.midiin_custom_bend_interval,
      settings.midiin_bend_range,
      linnstrumentBypassChannelPerRow,
      linnstrumentBypassSingleChannel,
      linnstrumentBypassNonMpe,
      settings.midi_wheel_semitones,
      settings.midiin_bend_bypass,
      settings.midiin_scale_bend_range,
      settings.hakenaudio_x_glide_shaping,
      settings.hakenaudio_x_glide_mode,
      settings.hakenaudio_reverse_y,
      settings.hakenaudio_pressure_velocity,
      settings.hakenaudio_note_off_delay,
      settings.hakenaudio_raster_throttle_ms,
      settings.hakenaudio_raster_attack_suppression_ms,
      settings.hakenaudio_raster_stability,
      hakenRasterFilter.mode,
      hakenRasterFilter.filter,
      settings.hakenaudio_apply_raster_in_pitch_bending,
      settings.hakenaudio_shape_x_glide_to_raster,
    ],
  );
  // Snap modulation: build the frame collection while idle, so the first
  // note does not wait for it (up to ~0.1 s on large scales with two steps).
  // With Enharmonic Substitution on, its pool of pitches then grows in the
  // background (in short slices) up to Modulation Depth.
  const incomingSnapFramesNeeded = inputRuntime.incomingSnap && Number(inputRuntime.incomingSnapModDepth) > 0;
  const incomingSnapSubstitutes = incomingSnapFramesNeeded && Number(inputRuntime.incomingSnapSubstitute) > 0;
  useEffect(() => {
    if (!incomingSnapFramesNeeded || !tuningRuntime) return undefined;
    const idle = globalThis.requestIdleCallback ?? (callback => setTimeout(callback, 50));
    const cancel = globalThis.cancelIdleCallback ?? clearTimeout;
    const handle = idle(() => {
      const collection = snapFrames(tuningRuntime, inputRuntime.incomingSnapFrameOrder, inputRuntime.incomingSnapModSteps);
      if (incomingSnapSubstitutes && collection) {
        warmSubstitutes(collection, framesAtDepth(collection, inputRuntime.incomingSnapModDepth));
      }
    });
    return () => {
      cancel(handle);
      stopSubstitutes();
    };
  }, [incomingSnapFramesNeeded, incomingSnapSubstitutes, tuningRuntime, inputRuntime.incomingSnapFrameOrder,
    inputRuntime.incomingSnapModSteps, inputRuntime.incomingSnapModDepth]);
  const lumatoneAutoSyncEligible =
    inputController?.id === "lumatone" &&
    !settings.midi_passthrough &&
    inputRuntime.target !== "scale" &&
    inputRuntime.layoutMode !== "sequential";

  const liveInputSettings = useMemo(
    () => settingsImpactSnapshot(settings, "inputRuntime"),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- inputRuntimeImpactKey is the settings-impact registry key.
    [inputRuntimeImpactKey],
  );

  // Structural settings: everything except colors. Memoized so Keys is only
  // reconstructed when scale/layout/MIDI changes — not on every color-picker drag.
  const structuralSettings = useMemo(
    () => normalizeStructural(layoutSettings, { tuningRuntime }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- structuralImpactKey is the settings-impact registry key; input/output binding fields are intentionally excluded.
    [structuralImpactKey, tuningRuntime],
  );
  const calculatorSeedKey = useMemo(
    () =>
      buildDependencyToken([
        tuningImpactKey,
        settings.heji_anchor_label,
        settings.heji_anchor_ratio,
        settings.heji_anchor_frequency,
        settings.heji_palette_structure,
        settings.heji_palette_deviation,
        settings.heji_palette_decimals,
        structuralSettings.heji_anchor_label_effective,
        structuralSettings.heji_anchor_ratio_effective,
      ]),
    [
      settings.heji_anchor_frequency,
      settings.heji_anchor_label,
      settings.heji_anchor_ratio,
      settings.heji_palette_decimals,
      settings.heji_palette_deviation,
      settings.heji_palette_structure,
      structuralSettings.heji_anchor_label_effective,
      structuralSettings.heji_anchor_ratio_effective,
      tuningImpactKey,
    ],
  );

  // Output-runtime architecture controls should update the live Keys instance
  // imperatively, not trigger a full keyboard reconstruction. These are
  // distinct from both structural tuning/workspace settings and fine-grained
  // runtime transport controls such as volume, sustain, OCT, or modulation.
  const liveOutputSettings = useMemo(
    () => settingsImpactSnapshot(settings, "outputRuntime"),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- outputRuntimeImpactKey is the settings-impact registry key.
    [outputRuntimeImpactKey],
  );
  const onCommitCurrentModulation = useCallback(() => {
    if (!hasCommittableModulation || hasUnfitActiveRoute || !tuningWorkspace) return null;
    const keys = keysRef.current;
    const frame = keys?._activeFrame?.();
    // The history as it sounds now, from the same Keys as the frame (React's
    // copy can lag a step behind rapid stepping).
    const history = keys?.getModulationState?.()?.history ?? activeModulationLibrary;
    if (!hasActiveModulationHistory(history)) return null;
    return commitModulationHistoryToPreset(settings, tuningWorkspace, history, {
      // Fixed Do: the layout as modulated (screen shift and controller anchors).
      geometryShift: frame ? { rSteps: frame.geometryShiftRSteps ?? 0, drSteps: frame.geometryShiftDrSteps ?? 0 } : null,
      anchorSettings: keys?._extractCurrentAnchorSettings?.() ?? null,
      hejiAnchorLabel: structuralSettings.heji_anchor_label_effective,
      hejiAnchorRatio: structuralSettings.heji_anchor_ratio_effective,
      hejiTemperedOnly: settings.heji_tempered_only === true,
    });
  }, [
    hasCommittableModulation,
    hasUnfitActiveRoute,
    tuningWorkspace,
    settings,
    activeModulationLibrary,
    structuralSettings.heji_anchor_label_effective,
    structuralSettings.heji_anchor_ratio_effective,
  ]);

  // Commit in the palette: the tuning's fields take the modulation, counts
  // return to 0, and the result is the live (unsaved) tuning. Nothing heard
  // or seen changes: the live Keys adopts the new home, so held, sustained,
  // and latched notes, OCT, and incoming tuning carry on.
  const onCommitModulationInPlace = useCallback(() => {
    const committed = onCommitCurrentModulation();
    if (!committed) return;
    const library = committed.modulation_library ?? [];
    const next = { ...committed, modulation_library: library.length ? library : null };
    const keys = keysRef.current;
    const adopted = keys?.commitModulationInPlace?.({ fundamental: next.fundamental, history: library }) === true;
    if (adopted) {
      const nextLayout = { ...next, ...effectiveExquisLayout(next, inputController?.id),
        hexSize: scaleHexSizeForScreen(next.hexSize) };
      adoptedImpactKeysRef.current = {
        reconstruction: {
          from: settingsImpactKey(nextLayout, "keysReconstruction", keysReconstructionExtras),
          to: keysReconstructionImpactKey,
        },
        surface: {
          from: settingsImpactKey(nextLayout, "musicalSurfaceReset", { presetRuntimeResetRevision }),
          to: musicalSurfaceResetImpactKey,
        },
      };
      // The outputs keep the reference they play from (see outputSettings).
      setOutputReference(keepOutputReference(outputSettings, next));
    } else keys?.panic?.();
    setSettings(() => next);
    setPresetModulationLibrary(library);
    setModulationState(presetModulationSnapshot(library));
    setModulationMode("idle");
    setModulationArmed(false);
    // Without a live surface to adopt it, Keys rebuilds from the committed fields.
    if (!adopted) requestAnimationFrame(() => setPresetRuntimeResetRevision((revision) => revision + 1));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the setters are stable.
  }, [onCommitCurrentModulation, outputSettings, inputController?.id, keysReconstructionExtras,
    keysReconstructionImpactKey, musicalSurfaceResetImpactKey, presetRuntimeResetRevision]);


  // Reset latch/octave only when the musical surface changes. MIDI/WebMIDI
  // rebinding can reconstruct Keys, but should not reset transport state or
  // invalidate cached labels.
  // Using a ref to skip the initial render (no reset on first mount).
  const prevMusicalSurfaceRef = useRef(null);
  useEffect(() => {
    if (
      prevMusicalSurfaceRef.current !== null &&
      prevMusicalSurfaceRef.current !== musicalSurfaceResetImpactKey
    ) {
      setLatch(false);
      setModulationArmed(false);
      setModulationMode("idle");
      setModulationState(
        activeModulationLibrary.length > 0
          ? presetModulationSnapshot(activeModulationLibrary)
          : null,
      );
      if (typeof resetOctave === "function") resetOctave();
    }
    prevMusicalSurfaceRef.current = musicalSurfaceResetImpactKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the registry key is the complete reset boundary; callback identities and preset-library updates must not reset the musical surface.
  }, [musicalSurfaceResetImpactKey]);

  // A scale edit (degrees added, removed, sorted, or retuned) with the same
  // routes: a route whose pitches are both still there follows them to their
  // degrees by itself. A new library (another tuning) starts afresh. After the
  // musical-surface reset above, which would put the old routes back.
  const routeScaleRef = useRef({ workspace: tuningWorkspace, library: sharedLibraryKey });
  useEffect(() => {
    const before = routeScaleRef.current;
    routeScaleRef.current = { workspace: tuningWorkspace, library: sharedLibraryKey };
    if (before.workspace === tuningWorkspace) return;
    if (before.library !== sharedLibraryKey || !before.workspace || !tuningWorkspace) {
      setLostRouteKeys(previous => (previous.size ? new Set() : previous));
      return;
    }
    const keys = keysRef.current;
    const history = keys?.getModulationState?.()?.history ?? activeModulationLibrary;
    const { replacements, missing } = remapRoutes(history, before.workspace, tuningWorkspace, routeLayout);
    for (const { index, entry } of replacements) keys?.replaceModulationRoute?.(index, entry, { keepCount: true });
    if (missing.length) {
      setLostRouteKeys(previous => new Set([...previous, ...missing.map(item => routeKey(item.entry))]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per scale: the library and layout are read as they are then.
  }, [tuningWorkspace]);
  // Routes changed without a scale edit (stepped, mended, added): the library to compare with next.
  useEffect(() => { routeScaleRef.current.library = sharedLibraryKey; }, [sharedLibraryKey]);

  // Tuning changes replace Keys and release its owned voices. Restore a manually
  // held snapshot only after the replacement has been published and rendered,
  // so SNAP resolves against its new tuning, not the retired runtime. Timed
  // transport and ordinary MIDI/output rebinding keep their own lifecycle.
  const snapshotReplayKeys = keysRef.current;
  const previousSnapshotReplaySurfaceRef = useRef(null);
  useEffect(() => {
    if (!snapshotReplayKeys || snapshotReplayKeys !== keysRef.current) return;
    const previous = previousSnapshotReplaySurfaceRef.current;
    if (previous?.keys === snapshotReplayKeys) return;
    previousSnapshotReplaySurfaceRef.current = {
      keys: snapshotReplayKeys,
      surface: musicalSurfaceResetImpactKey,
    };
    if (!previous || previous.surface === musicalSurfaceResetImpactKey) return;
    // Keyboard now transfers sequencer voices across a tuning reconstruction.
    // Replaying an adopted gesture would release it and schedule fresh attacks
    // while its output graph/reference is still handing over.
    const hasTransferredVoices = [
      ...(snapshotReplayKeys._snapshotHexes ?? []),
      ...(snapshotReplayKeys._soundingSnapshotHexes ?? []),
      ...(snapshotReplayKeys._snapshotVoiceOwners?.keys?.() ?? []),
    ].some(hex => hex && hex.release !== true);
    if (hasTransferredVoices) return;
    const position = sequencePlayheadRef.current;
    if (workspaceTab !== "hexatone" || position.stopped || position.markerIndex != null) return;
    if (!snapshots[position.stepIndex]) return;
    cancelPendingManualCueUiCommit();
    cancelManualSnapshotGestures();
    playManualSnapshotAtIndex(position.stepIndex);
  }, [
    snapshotReplayKeys,
    musicalSurfaceResetImpactKey,
    workspaceTab,
    snapshots,
    cancelPendingManualCueUiCommit,
    cancelManualSnapshotGestures,
    playManualSnapshotAtIndex,
  ]);

  // ── Exquis App Mode lifecycle ─────────────────────────────────────────────
  const exquisMpeInputRef = useRef(effectiveMpeInput);
  exquisMpeInputRef.current = effectiveMpeInput;
  const exquisArpeggiatorRef = useRef(settings.exquis_arpeggiator_pattern ?? 1);
  exquisArpeggiatorRef.current = settings.exquis_arpeggiator_pattern ?? 1;
  const exquisOctaveRef = useRef(shiftOctave);
  exquisOctaveRef.current = shiftOctave;
  const exquisOctaveOffsetRef = useRef(octaveTranspose);
  exquisOctaveOffsetRef.current = octaveTranspose;
  const exquisAnchorRef = useRef(onAnchorLearn);
  exquisAnchorRef.current = onAnchorLearn;
  const playFeedbackRef = useRef(false);
  useLayoutEffect(() => {
    const sync = () => {
      const active = keybindings.bindings.some(({ source, target }) => {
        if (source.type !== "Exquis button" || source.number !== 5 || (source.port !== undefined && source.port !== exquisBindingPort)) return false;
        if (["recall:transport:timed-play", "recall:transport:timed-stop"].includes(target.id)) return timedRunning;
        if (["recall:transport:play", "recall:transport:stop"].includes(target.id)) return transportPlaying && !transportPaused && !timedRunning;
        return false;
      });
      playFeedbackRef.current = active;
      exquisLedsRef.current?.setPlayActive?.(active);
    };
    sync();
    keybindings.changes.addEventListener("change", sync);
    return () => keybindings.changes.removeEventListener("change", sync);
  }, [keybindings, exquisBindingPort, timedRunning, transportPlaying, transportPaused]);
  const exquisLifecycleRef = useRef(null);
  if (!exquisLifecycleRef.current) {
    exquisLifecycleRef.current = createExquisAppModeLifecycle({
      gate: exquisTransitionGate,
      loadDriver: loadExquisLEDs,
      onDriverChange: leds => {
        exquisLedsRef.current = leds;
        bindControllerLedRefs(keysRef.current, { exquis: leds });
      },
      onError: error => setExquisLedStatus({ ok: false, reason: String(error.message ?? error) }),
    });
  }
  useEffect(() => () => exquisLifecycleRef.current.dispose(), []);
  // Lives here (not in Keyboard) so App Mode is active even before a scale is
  // loaded (Keyboard only mounts when isValid — i.e. a scale is present).
  useEffect(() => {
    const wantAppMode =
      !!exquisRawPorts && inputRuntime?.target !== "scale" && !settings.midi_passthrough;

    exquisLifecycleRef.current.request(wantAppMode ? ({ ExquisLEDs }, heldPads) =>
      new ExquisLEDs(
        exquisRawPorts.output,
        exquisRawPorts.input,
        (ok, reason, firmwareVersion) => {
          setExquisLedStatus({ ok, reason, firmwareVersion });
          if (ok) exquisLedsRef.current?.setMPEMode(exquisMpeInputRef.current);
          if (ok && keysRef.current?.settings?.exquis_led_sync) {
            keysRef.current.syncExquisLEDs();
          }
        },
        settings.exquis_led_luminosity ?? 15,
        settings.exquis_led_saturation ?? 1.3,
        exquisMpeInputRef.current,
        settings.exquis_orientation ?? 90,
        exquisArpeggiatorRef.current,
        heldPads,
        {
          onHeartbeatLost: () => releaseExpiredExquisInput(exquisTransitionGate, keysRef.current),
          getPlayActive: () => playFeedbackRef.current,
          onPanelPress: id => keybindings.input(exquisButtonInput(exquisRawPorts.input, id)),
          onOctave: direction => exquisOctaveRef.current(direction),
          getOctaveOffset: () => exquisOctaveOffsetRef.current,
          onAnchor: (note, channel) => exquisAnchorRef.current(note, channel),
          // Remote button ownership replaces native CCs. Feed their equivalents
          // through the selected input's usual learn/forward/sustain/bypass path.
          onMidi: data => exquisRawPorts.input.dispatchEvent(new MessageEvent("midimessage", {
            data: new Uint8Array(data),
          })),
          getControlValue: cc => cc === 32 && keysRef.current
            ? (keysRef.current?.inputRuntime?.bypassBend ? 127 : 0) : undefined,
        },
      ) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- LED appearance settings update the existing driver; only port/routing changes own its lifecycle.
  }, [exquisRawPorts?.input, exquisRawPorts?.output, inputRuntime?.target, settings.midi_passthrough]);

  useEffect(() => {
    exquisLedsRef.current?.setOrientation(settings.exquis_orientation ?? 90);
  }, [settings.exquis_orientation]);

  useEffect(() => {
    exquisLedsRef.current?.setArpeggiatorPattern(settings.exquis_arpeggiator_pattern ?? 1);
  }, [settings.exquis_arpeggiator_pattern]);

  useEffect(() => {
    exquisLedsRef.current?.refreshControlLeds?.();
  }, [settings.midiin_bend_bypass]);

  useEffect(() => {
    exquisLedsRef.current?.setOctaveOffset?.(octaveTranspose);
  }, [octaveTranspose]);

  // Sync MPE mode to Exquis whenever midiin_mpe_input changes.
  // ExquisLEDs.setMPEMode() defers the send until all pads are released.
  useEffect(() => {
    // setMPEMode remembers changes before the firmware handshake completes.
    exquisLedsRef.current?.setMPEMode(effectiveMpeInput);
  }, [effectiveMpeInput]);

  useEffect(() => {
    if (
      !exquisRawPorts ||
      inputRuntime?.target === "scale" ||
      settings.midi_passthrough ||
      typeof document === "undefined"
    )
      return;

    const recoverExquisAppMode = () => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      const leds = exquisLedsRef.current;
      if (!leds?.recoverIfHeartbeatStale?.()) leds?.restoreControls?.();
    };

    document.addEventListener("visibilitychange", recoverExquisAppMode);
    window.addEventListener("pageshow", recoverExquisAppMode);
    window.addEventListener("focus", recoverExquisAppMode);

    return () => {
      document.removeEventListener("visibilitychange", recoverExquisAppMode);
      window.removeEventListener("pageshow", recoverExquisAppMode);
      window.removeEventListener("focus", recoverExquisAppMode);
    };
  }, [exquisRawPorts, inputRuntime?.target, settings.midi_passthrough]);

  // ── Lumatone LED lifecycle ─────────────────────────────────────────────────
  // Mirrors the Exquis pattern: LumatoneLEDs lives here in app.jsx, not inside
  // Keys, so it is constructed as soon as the Lumatone ports are resolved —
  // independently of Keys reconstruction. Keys receives a reference via
  // onKeysReady and lumatoneLedsRef, exactly like exquisLedsRef.
  //
  // Depend on the raw port objects themselves. Sleep/wake and Vite HMR can
  // recreate WebMidi port instances without changing their IDs, so ID-only
  // tracking leaves the ACK/input listeners attached to stale ports.
  const lumatoneInputPort = lumatoneRawPorts?.input ?? null;
  const lumatoneOutputPort = lumatoneRawPorts?.output ?? null;
  const lumatoneInId = lumatoneInputPort?.id ?? null;
  const lumatoneOutId = lumatoneOutputPort?.id ?? null;
  useEffect(() => {
    setLumatoneFirmwareVersion(null);
    setLumatoneDriverReady(false);
    if (!lumatoneRawPorts) {
      if (lumatoneLedsRef.current) {
        lumatoneLedsRef.current.destroy();
        lumatoneLedsRef.current = null;
        if (keysRef.current) keysRef.current.lumatoneLEDs = null;
      }
      return;
    }

    let disposed = false;

    loadLumatoneLEDs().then(({ LumatoneLEDs }) => {
      if (disposed) return;
      const leds = new LumatoneLEDs(lumatoneRawPorts.output, lumatoneRawPorts.input);
      if (
        typeof document !== "undefined" &&
        document.visibilityState &&
        document.visibilityState !== "visible"
      ) {
        leds.suspend();
      }
      if (disposed) {
        leds.destroy();
        return;
      }
      lumatoneLedsRef.current = leds;
      leds.queryFirmware?.().then(result => {
        if (!disposed && lumatoneLedsRef.current === leds) {
          setLumatoneFirmwareVersion(result.ok ? result.firmwareVersion : null);
        }
      });
      // A reconnected driver needs layout initialization even when port IDs
      // and the musical surface are unchanged.
      lumatoneAutoSyncKeyRef.current = "";
      // Binding the lazy driver must not itself start a second 280-command
      // transfer; established Keys/settings synchronization owns auto-send.
      bindControllerLedRefs(keysRef.current, { lumatone: leds }, { eagerSync: false });
      setLumatoneDriverReady(true);
    });

    return () => {
      disposed = true;
      const leds = lumatoneLedsRef.current;
      if (leds) leds.destroy();
      lumatoneLedsRef.current = null;
      setLumatoneDriverReady(false);
      bindControllerLedRefs(keysRef.current, { lumatone: null }, { eagerSync: false });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- raw port identity is the lifecycle boundary; colour settings synchronize through Keys without reconstructing the driver.
  }, [lumatoneInputPort, lumatoneOutputPort]);

  useEffect(() => {
    if (
      !lumatoneInputPort ||
      !lumatoneOutputPort ||
      typeof document === "undefined" ||
      typeof window === "undefined"
    ) {
      return undefined;
    }

    const suspendLumatoneColors = () => lumatoneLedsRef.current?.suspend?.();
    const resumeLumatoneColors = () => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      lumatoneLedsRef.current?.resume?.();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") suspendLumatoneColors();
      else resumeLumatoneColors();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", suspendLumatoneColors);
    window.addEventListener("pageshow", resumeLumatoneColors);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", suspendLumatoneColors);
      window.removeEventListener("pageshow", resumeLumatoneColors);
    };
  }, [lumatoneInputPort, lumatoneOutputPort]);

  useEffect(() => {
    lumatoneLedsRef.current?.setColourAdjustments?.(
      settings.lumatone_led_brightness ?? 1,
      settings.lumatone_led_saturation ?? 1,
    );
  }, [lumatoneDriverReady, settings.lumatone_led_brightness, settings.lumatone_led_saturation]);

  // ── LinnStrument 128 lifecycle ────────────────────────────────────────────
  // Mirrors the Lumatone/Exquis pattern.  LinnStrumentLEDs and the initial
  // NRPN config burst live here so they survive Keys reconstruction.
  //
  // Depend on the raw output object so a recreated WebMidi port with the same
  // ID still rebuilds the LED/config driver after sleep/wake or HMR.
  const linnstrumentOutput = linnstrumentRawPorts?.output ?? null;
  useEffect(() => {
    if (!linnstrumentOutput) return;
    let disposed = false;
    let timer;
    let detach;
    loadLinnstrumentUserFirmware().then((module) => {
      if (disposed) return;
      if (!linnstrumentUserFirmwareEligible) {
        module.deactivateLinnstrumentUserFirmware(linnstrumentOutput, keysRef.current);
        return;
      }

      // CC20–22 also paint the normal layout. Keep the driver gated until
      // NRPN 245 has been sent, even if Keys is rebuilt during the delay.
      const leds = module.attachLinnstrumentLedDriver(linnstrumentOutput, keysRef.current);
      linnstrumentLedsRef.current = leds;
      bindControllerLedRefs(keysRef.current, { linnstrument: leds });
      timer = setTimeout(() => {
        module.activateLinnstrumentUserFirmware(linnstrumentOutput, keysRef.current, leds);
      }, 50);
      detach = () => {
        const active = leds.userFirmwareActive;
        linnstrumentLedsRef.current = null;
        module.detachLinnstrumentLedDriver(leds, keysRef.current);
        if (active && linnstrumentOutput.state !== "disconnected") {
          module.deactivateLinnstrumentUserFirmware(linnstrumentOutput, null);
        }
      };
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      detach?.();
    };
  }, [linnstrumentOutput, linnstrumentUserFirmwareEligible]);

  useEffect(() => {
    const output = linnstrumentOutput;
    if (!output || !linnstrumentUserFirmwareEligible || typeof window === "undefined") return;

    const deactivateOnUnload = () => {
      loadLinnstrumentUserFirmware().then((module) => {
        module.deactivateLinnstrumentUserFirmware(output, keysRef.current ?? null);
      });
    };

    window.addEventListener("pagehide", deactivateOnUnload);
    window.addEventListener("beforeunload", deactivateOnUnload);

    return () => {
      window.removeEventListener("pagehide", deactivateOnUnload);
      window.removeEventListener("beforeunload", deactivateOnUnload);
    };
  }, [linnstrumentOutput, linnstrumentUserFirmwareEligible]);

  useEffect(() => {
    if (!linnstrumentUserFirmwareEligible || !settings.linnstrument_led_sync) return;
    const keys = keysRef.current;
    if (!keys?.syncLinnstrumentLEDs) return;
    keys.syncLinnstrumentLEDs();
  }, [
    linnstrumentUserFirmwareEligible,
    settings.linnstrument_led_sync,
    colorImpactKey,
    keysReadyRevision,
  ]);

  const hakenOutId = hakenRawPorts?.output?.id ?? null;
  const hakenOutput = hakenRawPorts?.output ?? null;
  useEffect(() => {
    if (!hakenOutput) return;
    // The Continuum needs a manager channel; Off falls back to channel 1.
    const managerChannel = Math.max(1, Math.min(16, parseInt(settings.midiin_mpe_input_manager_ch, 10) || 1));
    loadHakenController().then(({ sendHakenMpeConfig }) => {
      sendHakenMpeConfig(hakenOutput, managerChannel, {
        bendRange: 96,
      });
    });
  }, [hakenOutId, hakenOutput, settings.midiin_mpe_input_manager_ch]);

  // Color settings: only the color fields. Changes here update the live Keys
  // instance imperatively (via updateColors) without reconstructing it.
  const colorSettings = useMemo(
    () => normalizeColors(settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- colorImpactKey is the settings-impact registry key.
    [colorImpactKey],
  );

  const hasActiveKeyboardModulation = useMemo(
    () => hasActiveModulationHistory(modulationHistory),
    [modulationHistory],
  );

  const keyboardHejiFrame = useMemo(() => {
    return deriveActiveHejiFrame(tuningWorkspace, modulationHistory, {
      hejiEnabled: structuralSettings.heji,
      hejiSupported: structuralSettings.heji_supported,
      anchorLabel: structuralSettings.heji_anchor_label_effective,
      anchorRatioText: structuralSettings.heji_anchor_ratio_effective,
      referenceDegree: structuralSettings.reference_degree ?? 0,
      anchorCentsOffset: settings.heji_anchor_offset,
      temperedOnly: settings.heji_tempered_only === true,
    });
  }, [modulationHistory, structuralSettings, tuningWorkspace, settings.heji_tempered_only, settings.heji_anchor_offset]);

  // The frame the keys are spelled in, at home too: Snap modulation spells
  // the pitches it sounds in it.
  const keyboardSpellingFrame = useMemo(
    () =>
      keyboardHejiFrame ??
      deriveBaseHejiFrame(tuningWorkspace, {
        hejiEnabled: structuralSettings.heji,
        hejiSupported: structuralSettings.heji_supported,
        anchorLabel: structuralSettings.heji_anchor_label_effective,
        anchorRatioText: structuralSettings.heji_anchor_ratio_effective,
        referenceDegree: structuralSettings.reference_degree ?? 0,
        anchorCentsOffset: settings.heji_anchor_offset,
      }),
    [keyboardHejiFrame, structuralSettings, tuningWorkspace, settings.heji_anchor_offset],
  );

  const activeHejiFrame = useMemo(() => {
    return deriveActiveHejiFrame(tuningWorkspace, deferredModulationHistory, {
      hejiEnabled: structuralSettings.heji,
      hejiSupported: structuralSettings.heji_supported,
      anchorLabel: structuralSettings.heji_anchor_label_effective,
      anchorRatioText: structuralSettings.heji_anchor_ratio_effective,
      referenceDegree: structuralSettings.reference_degree ?? 0,
      anchorCentsOffset: settings.heji_anchor_offset,
      temperedOnly: settings.heji_tempered_only === true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deferredModulationHistory is intentionally represented by activeDeferredModulationKey so zero-count preset libraries do not invalidate HEJI spelling.
  }, [
    hasActiveDeferredModulation,
    structuralSettings,
    tuningWorkspace,
    activeDeferredModulationKey,
    settings.heji_tempered_only,
    settings.heji_anchor_offset,
  ]);

  // HEJI labels at home. A saved tuning keeps its modulation history with
  // every count at 0, so it is spelled as at home, not as modulated now.
  const homeHejiNames = structuralSettings.heji_names_keys ?? structuralSettings.heji_names;

  // Label settings: display-only fields extracted from structuralSettings.
  // Passed to Keyboard so it can call updateLabels imperatively whenever
  // structuralSettings recomputes due to label-related changes, without
  // those changes causing a Keys reconstruction.
  const labelSettings = useMemo(() => {
    const hejiShowCents = settings.heji_show_cents !== false;
    const hejiTemperedOnly = settings.heji_tempered_only === true;
    let liveHejiNames = structuralSettings.heji_names_keys ?? structuralSettings.heji_names;
    if (
      hasActiveKeyboardModulation &&
      structuralSettings.heji &&
      structuralSettings.heji_supported !== false &&
      tuningWorkspace &&
      keyboardHejiFrame
    ) {
      liveHejiNames = deriveHejiLabelsForFrame(tuningWorkspace, keyboardHejiFrame, {
        suppressDeviation: !hejiShowCents && !hejiTemperedOnly,
        temperedOnly: hejiTemperedOnly,
        forceShowZeroDeviation: hejiTemperedOnly && hejiShowCents,
      });
    }

    return {
      key_labels: structuralSettings.key_labels,
      degree: !!structuralSettings.degree,
      note: !!structuralSettings.note,
      scala: !!structuralSettings.scala,
      cents: !!structuralSettings.cents,
      heji: !!structuralSettings.heji,
      equaves: !!structuralSettings.equaves,
      no_labels: !!structuralSettings.no_labels,
      show_equaves: !!structuralSettings.equaves,
      note_names: structuralSettings.note_names,
      scala_names: structuralSettings.scala_names,
      heji_names: liveHejiNames,
      heji_anchor_label_eff: structuralSettings.heji_anchor_label_effective,
      heji_anchor_ratio_eff: structuralSettings.heji_anchor_ratio_effective,
      // Snap modulation spells sounding pitches as the key labels are spelled.
      heji_show_cents: hejiShowCents,
      heji_tempered_only: hejiTemperedOnly,
      heji_frame: keyboardSpellingFrame,
      scale: structuralSettings.scale,
      reference_degree: structuralSettings.reference_degree,
    };
  }, [
    structuralSettings,
    tuningWorkspace,
    keyboardHejiFrame,
    keyboardSpellingFrame,
    hasActiveKeyboardModulation,
    settings.heji_show_cents,
    settings.heji_tempered_only,
  ]);

  const tableHejiNames = useMemo(() => {
    if (
      !structuralSettings.heji ||
      !hasActiveDeferredModulation ||
      structuralSettings.heji_supported === false ||
      !tuningWorkspace ||
      !activeHejiFrame
    ) {
      return structuralSettings.heji_names ?? [];
    }

    return deriveHejiLabelsForFrame(tuningWorkspace, activeHejiFrame, {
      suppressDeviation: false,
      temperedOnly: settings.heji_tempered_only === true,
      forceShowZeroDeviation: settings.heji_tempered_only === true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deferredModulationHistory is intentionally represented by activeDeferredModulationKey so zero-count preset libraries do not invalidate HEJI spelling.
  }, [
    structuralSettings,
    tuningWorkspace,
    activeHejiFrame,
    activeDeferredModulationKey,
    hasActiveDeferredModulation,
    settings.heji_tempered_only,
    labelSettings.heji_names,
  ]);

  // Export Workspace reads the current state of every area from here: only
  // the open tab is mounted. A getter, so nothing is computed until an export.
  const workspaceSourceRef = useRef(null);
  workspaceSourceRef.current = () => ({
    tuning: {
      settings,
      controllerId: inputController?.id ?? keysRef.current?.controller?.id,
      hejiNames: homeHejiNames,
      modulationLibrary: modulationState?.history ?? presetModulationLibrary,
      activeSource,
      activePresetName,
      isPresetDirty,
      onSaved: onSaveCustomPreset,
      onLoadBuiltin: onLoadBuiltinPreset,
      onLoadUser: onLoadCustomPreset,
    },
    sequence: {
      name: activeSequenceName,
      savedName: activeSequenceSavedName,
      source: activeSequenceSource,
      builtInName: activeSequenceBuiltInName,
      description: activeSequenceDescription,
      includeSound: sequenceIncludeSound,
      snapshotLabelMode,
      autoCreateBars: sequenceAutoCreateBars,
      manualArpeggiation,
      legatoMode: sequenceLegato,
      tempi: sequenceTempi,
      snapshots,
      bars: sequenceBars,
      repeats: sequenceRepeats,
      onSaved: onSequenceSaved,
      onLoad: onLoadSequence,
    },
    sound: {
      settings: soundSession.settings?.(settings) ?? settings,
      mixer: soundSession.mixerValues?.(),
      bankMix: soundRecall.bankMix,
      markSaved: soundRecall.markSaved,
      recall: soundRecall.recall,
    },
    bindings: keybindings,
    // Import Workspace calls this once before opening a tuning, sequence or sound.
    release: stopPlaybackAndVoices,
  });
  useEffect(() => registerWorkspaceSource(() => workspaceSourceRef.current()), []);

  const normalizedSettings = useMemo(
    () => ({
      ...structuralSettings,
      ...liveInputSettings,
      ...liveOutputSettings,
      ...labelSettings,
      ...colorSettings,
    }),
    [structuralSettings, liveInputSettings, liveOutputSettings, labelSettings, colorSettings],
  );
  const sequenceOnlyPlaybackSurface = !isValid && snapshots.length > 0;
  // What rebuilds Keys (the Keyboard's reconstructionKey). A new keyboard is
  // built from the tuning's own fields, so the outputs must take them in the
  // same render: while they keep a Commit's reference, the old keyboard
  // stays for one render more, then both change together.
  const wantedKeyboardKey = `${sequenceOnlyPlaybackSurface ? "sequence" : "canvas"}:${keysReconstructionImpactKey}`;
  const builtKeyboardKeyRef = useRef(wantedKeyboardKey);
  const holdsKeyboard = outputReference !== null && builtKeyboardKeyRef.current !== wantedKeyboardKey;
  const keyboardReconstructionKey = holdsKeyboard ? builtKeyboardKeyRef.current : wantedKeyboardKey;
  builtKeyboardKeyRef.current = keyboardReconstructionKey;
  useLayoutEffect(() => {
    if (holdsKeyboard) setOutputReference(null);
  }, [holdsKeyboard]);
  const keyboardSettings = useMemo(
    () =>
      sequenceOnlyPlaybackSurface
        ? {
            ...normalizedSettings,
            sequenceOnlyPlayback: true,
            scale: [0],
            equivSteps: 1,
            equivInterval: 1200,
            reference_degree: 0,
            center_degree: 0,
            fundamental:
              Number.isFinite(Number(normalizedSettings.fundamental)) &&
              Number(normalizedSettings.fundamental) > 0
                ? Number(normalizedSettings.fundamental)
                : 440,
            key_labels: "no_labels",
            no_labels: true,
            note_colors: [normalizedSettings.fundamental_color || "#ffdbe8"],
            fundamental_color: normalizedSettings.fundamental_color || "#ffdbe8",
          }
        : normalizedSettings,
    [normalizedSettings, sequenceOnlyPlaybackSurface],
  );
  const keyboardTuningRuntime = sequenceOnlyPlaybackSurface
    ? SEQUENCE_PLAYBACK_FALLBACK_TUNING
    : tuningRuntime;

  // Imperative volume/mute — does not rebuild Keys

  // Null synth: visual-only, no audio. Used when no output is configured.
  const nullSynth = {
    makeHex: (coords, cents) => ({
      coords,
      cents,
      release: false,
      noteOn: () => {},
      noteOff: () => {},
      retune: () => {},
    }),
  };

  // Stable callbacks for Keyboard props — must be declared unconditionally
  // outside JSX so they don't violate the rules of hooks when the Keyboard
  // is conditionally rendered.
  const onKeysModWheelChange = useCallback((value) => {
    onOscBrightnessChange(clampSequenceTimbreModWheel(value) / 127, false);
    applySequenceModWheelChange(value);
  }, [onOscBrightnessChange, applySequenceModWheelChange]);
  const onKeysBendBypassChange = useCallback((enabled) => {
    onChange("midiin_bend_bypass", enabled);
  }, [onChange]);
  // An automatic send that did not happen must not count as done: a later
  // render, a rebuilt Keys or Keys binding the Lumatone input retries it.
  const releaseLumatoneAutoSyncKey = useCallback((syncKey) => {
    if (lumatoneAutoSyncKeyRef.current === syncKey) lumatoneAutoSyncKeyRef.current = "";
  }, []);
  const lumatoneAutoSyncStateRef = useRef({ enabled: false, eligible: false, scale: null });
  lumatoneAutoSyncStateRef.current = {
    enabled: !!settings.lumatone_led_sync,
    eligible: lumatoneAutoSyncEligible,
    scale: settings.scale,
  };
  // Keys calls this when it can send to the Lumatone (input bound, map
  // rebuilt). A driver that has not had its layout yet gets layout and colours.
  const requestLumatoneAutoSync = useCallback((keys) => {
    const leds = lumatoneLedsRef.current;
    const state = lumatoneAutoSyncStateRef.current;
    if (!leds || keysRef.current !== keys || !state.enabled) {
      keys.autoSyncLumatoneLEDs?.();
      return;
    }
    autoSyncLumatoneSurface({ keys, leds, scale: state.scale, eligible: state.eligible });
  }, []);
  const onKeysReady = useCallback(
    (keys) => {
      keysRef.current = keys;
      keys.onBendBypassChange = onKeysBendBypassChange;
      keys.requestLumatoneAutoSync = requestLumatoneAutoSync;
      setKeysReadyRevision((revision) => revision + 1);
      bindControllerLedRefs(
        keys,
        {
          lumatone: lumatoneLedsRef.current,
          exquis: exquisLedsRef.current,
          linnstrument: linnstrumentLedsRef.current,
        },
        { eagerSync: false },
      );
      if (settings.lumatone_led_sync && lumatoneAutoSyncEligible && lumatoneLedsRef.current) {
        const syncKey = buildLumatoneAutoSyncKey({
          lumatoneInId,
          lumatoneOutId,
          name: settings.name,
          referenceDegree: settings.reference_degree,
          fundamental: settings.fundamental,
          noteColors: settings.note_colors,
          keyLabels: settings.key_labels,
          scale: settings.scale,
          equivInterval: settings.equivInterval,
          centerDegree: settings.center_degree,
          rSteps: settings.rSteps,
          drSteps: settings.drSteps,
          anchorNote: settings.midiin_anchor_note,
          anchorChannel: settings.midiin_anchor_channel,
        });
        lumatoneAutoSyncKeyRef.current = syncKey;
        setTimeout(() => {
          if (keysRef.current !== keys || lumatoneLedsRef.current == null) {
            releaseLumatoneAutoSyncKey(syncKey);
            return;
          }
          const sent = autoSyncLumatoneSurface({ keys, leds: lumatoneLedsRef.current,
            scale: settings.scale, eligible: lumatoneAutoSyncEligible });
          if (!sent) releaseLumatoneAutoSyncKey(syncKey);
        }, 0);
      }
    },
    [
      onKeysBendBypassChange,
      requestLumatoneAutoSync,
      releaseLumatoneAutoSyncKey,
      lumatoneAutoSyncEligible,
      lumatoneInId,
      lumatoneOutId,
      settings.lumatone_led_sync,
      settings.name,
      settings.reference_degree,
      settings.fundamental,
      settings.note_colors,
      settings.key_labels,
      settings.scale,
      settings.equivInterval,
      settings.center_degree,
      settings.rSteps,
      settings.drSteps,
      settings.midiin_anchor_note,
      settings.midiin_anchor_channel,
    ],
  );
  const onLatchChange = useCallback((v) => setLatch(v), []);
  const modulationSnapshotKeyRef = useRef("");
  const onModulationStateChange = useCallback((state) => {
    const snapshot = snapshotModulationState(state);
    if (snapshot?.lastDecision?.reason === "deconstruct") return;
    const nextKey = modulationSnapshotKey(snapshot);
    if (nextKey === modulationSnapshotKeyRef.current) return;
    modulationSnapshotKeyRef.current = nextKey;
    setModulationState(snapshot);
    setModulationMode(snapshot?.mode ?? "idle");
    setModulationArmed(snapshot?.mode === "awaiting_target");
  }, []);
  const onModulationArmChange = useCallback((v) => setModulationArmed(v), []);
  const onFirstInteraction = primeAudioFromUserInteraction;
  const controlsHiddenForKeyboard = textEntryActive && viewportKeyboardOpen;
  const enableLumatoneAutoSyncNow = useCallback(() => {
    const keys = keysRef.current;
    const leds = lumatoneLedsRef.current;
    if (!leds || !lumatoneAutoSyncEligible) return;
    resetLumatoneAutomaticLayout(leds);
    lumatoneAutoSyncKeyRef.current = buildLumatoneAutoSyncKey({
      lumatoneInId,
      lumatoneOutId,
      name: settings.name,
      referenceDegree: settings.reference_degree,
      fundamental: settings.fundamental,
      noteColors: settings.note_colors,
      keyLabels: settings.key_labels,
      scale: settings.scale,
      equivInterval: settings.equivInterval,
      centerDegree: settings.center_degree,
      rSteps: settings.rSteps,
      drSteps: settings.drSteps,
      anchorNote: settings.midiin_anchor_note,
      anchorChannel: settings.midiin_anchor_channel,
    });
    autoSyncLumatoneSurface({
      keys,
      leds,
      scale: settings.scale,
      eligible: lumatoneAutoSyncEligible,
    });
  }, [
    lumatoneAutoSyncEligible,
    lumatoneInId,
    lumatoneOutId,
    settings.fundamental,
    settings.note_colors,
    settings.key_labels,
    settings.name,
    settings.reference_degree,
    settings.scale,
    settings.equivInterval,
    settings.center_degree,
    settings.rSteps,
    settings.drSteps,
    settings.midiin_anchor_note,
    settings.midiin_anchor_channel,
  ]);
  const probeLumatoneConnection = useCallback(() => {
    const leds = lumatoneLedsRef.current;
    if (!leds?.probeConnection) {
      return Promise.resolve({ ok: false, reason: "driver-not-ready", bytes: [] });
    }
    // The driver is owned by App, independently of Keys reconstruction. Probe
    // it directly so a transient Keys/ref attachment race cannot block Edge or
    // other browsers that load the optional controller chunk more slowly.
    return leds.probeConnection().then(result => {
      if (result.ok && lumatoneLedsRef.current === leds) {
        setLumatoneFirmwareVersion(result.firmwareVersion ?? null);
      }
      return result;
    });
  }, []);

  useLayoutEffect(() => {
    if (!settings.lumatone_led_sync || !lumatoneAutoSyncEligible) {
      resetLumatoneAutomaticLayout(lumatoneLedsRef.current);
      lumatoneAutoSyncKeyRef.current = "";
    }
  }, [settings.lumatone_led_sync, lumatoneAutoSyncEligible]);

  useEffect(() => {
    const keys = keysRef.current;
    const leds = lumatoneLedsRef.current;
    if (!settings.lumatone_led_sync) {
      lumatoneAutoSyncKeyRef.current = "";
      return;
    }
    if (!leds || !lumatoneAutoSyncEligible) return;
    const blankLayout = !Array.isArray(settings.scale) || settings.scale.length === 0;
    if (!blankLayout && !keys) return;
    const syncKey = buildLumatoneAutoSyncKey({
      lumatoneInId,
      lumatoneOutId,
      name: settings.name,
      referenceDegree: settings.reference_degree,
      fundamental: settings.fundamental,
      noteColors: settings.note_colors,
      keyLabels: settings.key_labels,
      scale: settings.scale,
      equivInterval: settings.equivInterval,
      centerDegree: settings.center_degree,
      rSteps: settings.rSteps,
      drSteps: settings.drSteps,
      anchorNote: settings.midiin_anchor_note,
      anchorChannel: settings.midiin_anchor_channel,
    });
    if (syncKey === lumatoneAutoSyncKeyRef.current) return;
    lumatoneAutoSyncKeyRef.current = syncKey;
    let ran = false;
    const timer = setTimeout(() => {
      ran = true;
      if (lumatoneLedsRef.current !== leds || (!blankLayout && keysRef.current !== keys)) {
        releaseLumatoneAutoSyncKey(syncKey);
        return;
      }
      const sent = autoSyncLumatoneSurface({
        keys,
        leds,
        scale: settings.scale,
        eligible: lumatoneAutoSyncEligible,
      });
      if (!sent) releaseLumatoneAutoSyncKey(syncKey);
    }, 0);
    return () => {
      clearTimeout(timer);
      if (!ran) releaseLumatoneAutoSyncKey(syncKey);
    };
  }, [
    keysReadyRevision,
    releaseLumatoneAutoSyncKey,
    lumatoneInId,
    lumatoneOutId,
    lumatoneAutoSyncEligible,
    lumatoneDriverReady,
    settings.fundamental,
    settings.note_colors,
    settings.key_labels,
    settings.lumatone_led_sync,
    settings.name,
    settings.reference_degree,
    settings.scale,
    settings.equivInterval,
    settings.center_degree,
    settings.rSteps,
    settings.drSteps,
    settings.midiin_anchor_note,
    settings.midiin_anchor_channel,
  ]);

  const showingIO = workspaceTab === "sounds" || workspaceTab === "midi";
  // A first visit lazy-loads I/O. Keep that suspension local: suspending the
  // shared sidebar also cleans up the hidden Sequencer's scheduled callbacks.
  const ioSettingsSidebar = (
    <>
    {exquisModePending && <span role="status">Release keys to apply mode change.</span>}
    <Suspense fallback={<SidebarLoadingFallback />}>
      <IOSettings
        fallback={<SidebarLoadingFallback />}
        onBusyChange={setSoundfontOperationActive}
        soundNameVisible={!active && !activeManualView}
        panel={showingIO ? workspaceTab : null}
        exquisPendingSettings={exquisPendingSettings}
        onSaveAudioReport={audioRecovery.save}
        onRestartFluidSynth={audioRecovery.restartFluidSynthWorklet}
        onRebuildAudio={rebuildAllAudio}
        cancelStartupRestore={cancelStartupSoundfontRestore}
        showSoundfontLoader={showSoundfontLoader}
        setShowSoundfontLoader={setShowSoundfontLoader}
        soundfontRestoreProgress={soundfontRestoreProgress}
        onChange={onChange}
        oscLayerSwitches={oscLayerSwitches}
        soundSession={soundSession}
        soundRecall={soundRecall}
        midiLearnActive={midiLearnActive}
        hakenPedalLearnActive={hakenPedalLearnActive}
        oscBrightness={oscBrightness}
        onOscBrightnessChange={editBrightness}
        onOscReleaseRasterOnlyChange={onOscReleaseRasterOnlyChange}
        settings={settings}
        midi={midi}
        midiAccess={midiAccess}
        midiAccessError={midiAccessError}
        enableWebMidi={ensureMidiAccess}
        disableWebMidi={disableWebMidi}
        midiTick={midiTick}
        instruments={instruments}
        keysRef={keysRef}
        lumatoneRawPorts={lumatoneRawPorts}
        exquisRawPorts={exquisRawPorts}
        linnstrumentRawPorts={linnstrumentRawPorts}
        hakenRawPorts={hakenRawPorts}
        exquisLedStatus={exquisLedStatus}
        snapshots={snapshots}
        tuningRuntime={tuningRuntime}
        onEnableLumatoneAutoSync={enableLumatoneAutoSyncNow}
        onDegreeFilterChange={onDegreeFilterChange}
        onProbeLumatoneConnection={probeLumatoneConnection}
        lumatoneDriverReady={lumatoneDriverReady}
        lumatoneFirmwareVersion={lumatoneFirmwareVersion}
      />
    </Suspense>
    </>
  );
  const calculatorSidebar = (
    <CalculatorTab
      key={`calculator-${calculatorSeedKey}`}
      hidden={workspaceTab !== "calculator" || Boolean(activeManualView)}
      workspaceKey={calculatorSeedKey}
      settings={settings}
      effectiveAnchorLabel={structuralSettings.heji_anchor_label_effective}
      effectiveAnchorRatio={structuralSettings.heji_anchor_ratio_effective}
    />
  );

  const safariStartPrompt = ready && isSafariOnly && !isIOS && /Macintosh|MacIntel/.test(ua) &&
    !userHasInteracted && !initialAudioPromptDismissed &&
    (usesSharedAudio || usesLocalSuperSonic);
  // Engines still loading or waking: say so instead of asking for Retry.
  const audioStarting = audioAttempt.open || audioRecovery.restoring || enginesLoading > 0 ||
    restoringLocalSoundfont;
  // A quiet automatic wake (desktop) shows nothing unless it takes a while.
  const audioBanner = audioRecovery.waking && !soundfontRecoveryChoice ? null : audioBannerState({
    choice: soundfontRecoveryChoice?.message,
    status: audioRecovery.status, kind: audioRecovery.kind,
    starting: audioStarting, startPrompt: safariStartPrompt, beforeGesture: !userHasInteracted,
    needsStart: ready && !initialAudioPromptDismissed && audioRecovery.needsStartForBanner,
    tapAccepted: audioAttempt.open,
  });
  // A tap or Retry starts one attempt (see useAudioAttempt), marked from the
  // moment of the gesture, before any await, through the SoundFont wait,
  // engine startup and readiness check.
  const activateAudio = async () => {
    beginAudioAttempt({ tap: true });
    try {
      if (safariStartPrompt) {
        await restoreBuiltInAudio({ cycleOnStart: true });
        setUserHasInteracted(true);
      } else await restoreBuiltInAudio();
    } finally {
      endAudioAttempt();
    }
  };
  // One tap is enough when it works. If audio still has not started after a
  // tap or Retry, ask for a deliberate Retry instead of restarting on every tap.
  const tapAudio = activateAudio;
  audioBannerTapRef.current = audioBanner?.tap && audioAttempt.phase === "idle" && !audioRecovery.restoring
    ? tapAudio : null;
  if (audioBanner?.tap && audioAttempt.unstarted) Object.assign(audioBanner, {
    message: "Audio didn't start.", tap: false, retry: true, report: true });
  const showRecoveryFirst = safariStartPrompt || soundfontRecoveryChoice ||
    audioRecovery.kind === "failed" || audioRecovery.kind === "stopped";
  const recoveryAlert = audioBanner && (
    <AudioRecoveryAlert
          message={audioBanner.message}
          onExtractBank={soundfontRecoveryChoice?.canExtract
            ? () => void extractRecoveryPreset() : undefined}
          choiceBusy={soundfontRecoveryChoiceBusy}
          onTap={audioBanner.tap ? () => void tapAudio() : undefined}
          onActivate={audioBanner.retry ? activateAudio : undefined}
          onSave={audioBanner.report ? audioRecovery.save : undefined}
          onDismiss={() => {
            setInitialAudioPromptDismissed(true);
            setSoundfontRecoveryChoice(null);
            audioRecovery.dismiss();
          }}
        />
  );

  return (
    <div
      className={[active ? "hide" : "show", controlsHiddenForKeyboard ? "text-entry-active" : ""]
        .filter(Boolean)
        .join(" ")}
    >
      <BoundControlColors manager={keybindings} />
      <KeybindingDialog manager={keybindings} midi={midi} />
      <PageDialogHost />
      {showRecoveryFirst ? recoveryAlert : <MissingSoundfontAlert
        waitingForRestore={soundfontRestoreProgress?.phase === "waiting" &&
          (startingPatchAudio || audioRecovery.restoring || audioRecovery.needsStartForBanner)}
        startingAudio={startingPatchAudio} enabled={settings.output_fluidsynth}
        // Before audio has started nothing can sound, so the start prompt
        // comes first; a missing SoundFont is reported once audio runs.
        deferMissing={!userHasInteracted && audioRecovery.needsStartForBanner}
        lookupComplete={soundfontLookupComplete} recall={soundRecall}
        onDisableFluidSynth={() => {
          setFluidSynthDeclined(true);
          cancelStartupSoundfontRestore();
          soundRecall.cancel({ quiet: true });
          onChange("output_fluidsynth", false);
          void stopFluidSynthEngine().catch(error => audioRecovery.startupFailed("FluidSynth", error));
        }}
        onLoadSoundfonts={() => {
          setShowSoundfontLoader(true);
          setActive(false);
          switchWorkspaceTab("sounds");
        }}
        onReleaseSustain={latch ? () => {
          const keys = keysRef.current;
          if (keys?.state.latch) keys.latchToggle();
        } : undefined}>
        {recoveryAlert}
      </MissingSoundfontAlert>}
      {ready && (isValid || sequenceOnlyPlaybackSurface) && (
        <Keyboard
          synth={synth || nullSynth}
          settings={keyboardSettings}
          tuningRuntime={keyboardTuningRuntime}
          reconstructionKey={keyboardReconstructionKey}
          hidden={sequenceOnlyPlaybackSurface}
          snapshotHighlightsEnabled={snapSequenceToCurrentTuning && !sequenceOnlyPlaybackSurface}
          liveInputSettings={liveInputSettings}
          liveOutputSettings={liveOutputSettings}
          liveMidiInputPort={connectedInput}
          colorSettings={colorSettings}
          inputRuntime={inputRuntime}
          labelSettings={labelSettings}
          initialModulationLibrary={activeModulationLibrary}
          onKeysReady={onKeysReady}
          onLatchChange={onLatchChange}
          onModulationArmChange={onModulationArmChange}
          onModulationStateChange={onModulationStateChange}
          onModWheelChange={onKeysModWheelChange}
          expressionYCenter={oscBrightness}
          onTakeSnapshot={onTakeSnapshot}
          keyboardPlays={keyboardPlays}
          onCanvasCommand={onCanvasCommand}
          latchTakesPedal={latchTakesPedal}
          active={active}
          midiLearnActive={midiLearnActive}
          onAnchorLearn={onAnchorLearn}
          hakenPedalLearnActive={hakenPedalLearnActive}
          onHakenPedalLearn={onHakenPedalLearn}
          lumatoneLedsRef={lumatoneLedsRef}
          exquisLedsRef={exquisLedsRef}
          linnstrumentLedsRef={linnstrumentLedsRef}
          onFirstInteraction={onFirstInteraction}
        />
      )}

      {loading > 0 && <Loading />}
      {banner === "ios" && (
        <div id="ios-banner">
          <div className="ios-banner__message">
            WebMIDI on iOS is an experimental feature. Install the{" "}
            <a
              href="https://testflight.apple.com/join/f7YNhJ3j"
              target="_blank"
              rel="noopener noreferrer"
            >
              MIDIWeb browser
            </a>{" "}
            to use MIDI features in PLAINSOUND HEXATONE. After returning from the lock screen or
            another app, use the onscreen refresh button to resume audio if playback is silent.
          </div>
          <div className="ios-banner__actions">
            <button type="button" onClick={() => hideBannerForSession("ios")}>Remind Me Later</button>
            <button type="button" onClick={() => dismissBanner("ios")}>Dismiss</button>
          </div>
        </div>
      )}
      {banner === "safari" && (
        <div id="ios-banner">
          <div className="ios-banner__message">
            Safari is not fully supported. For the best experience use a Chromium-based browser such
            as Chrome or Edge.
          </div>
          <div className="ios-banner__actions">
            <button type="button" onClick={() => hideBannerForSession("safari")}>Remind Me Later</button>
            <button type="button" onClick={() => dismissBanner("safari")}>Dismiss</button>
          </div>
        </div>
      )}
      {showRotationDebug && (
        <div className="app-shell__rotation-debug">
          <div className="app-shell__rotation-debug-header">
            <strong>Rotation Debug</strong>
            <div className="app-shell__rotation-debug-actions">
              <button type="button" onClick={() => setRotationDebugEvents([])}>
                Clear
              </button>
              <button type="button" onClick={() => setShowRotationDebug(false)}>
                Hide
              </button>
            </div>
          </div>
          {rotationDebugEvents.map((event, index) => (
            <div
              key={`${event.at}-${event.source}-${index}`}
              className={`app-shell__rotation-debug-entry${index === 0 ? " app-shell__rotation-debug-entry--first" : ""}`}
            >
              <div>
                {event.at} {event.source}
              </div>
              <div>inner {event.inner}</div>
              <div>viewport {event.viewport}</div>
              <div>canvas {event.canvas}</div>
              <div>
                {event.orientation} / {event.sidebarMode} / {event.shortLandscape}
              </div>
            </div>
          ))}
        </div>
      )}
      <button
        id="sidebar-button"
        onMouseDown={e => {
          // Keep canvas focus, but allow a sidebar editor to blur and commit.
          if (!sidebarRef.current?.contains(document.activeElement)) e.preventDefault();
        }}
        className={[
          latch ? "latch-active" : "",
          landscapeSafeSide !== "none" ? `landscape-safe-${landscapeSafeSide}` : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={() => {
          primeAudioFromUserInteraction();
          setActive((s) => !s);
        }}
        onTouchStart={onSidebarTouchStart}
        onTouchEnd={onSidebarTouchEnd}
        onTouchMove={onSidebarTouchMove}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="sidebar-button__hit-area">
          <div>&gt;</div>
        </span>
      </button>
      <div id="bottom-bar">
        <div id="main-bottom-controls">
          <MasterOutputBar />
          <div id="octave-island" data-binding-menu="octave">
            <button
              className="octave-btn"
              title="Octave down"
              {...canvasControlProps("octave-down")}
            >
              ▼
            </button>
            <span
              className={`octave-display app-shell__octave-toggle${!octaveDeferred ? " octave-defer-active" : ""}`}
              title={
                octaveDeferred ? "Transpose on next event" : "Transpose sounding notes immediately"
              }
              role="button"
              tabIndex={0}
              onKeyDown={activateButtonByKey}
              {...canvasControlProps("octave-state")}
            >
              {octaveTranspose === 0
                ? "OCT"
                : octaveTranspose > 0
                  ? `+${octaveTranspose}`
                  : `${octaveTranspose}`}
            </span>
            <button
              className="octave-btn"
              title="Octave up"
              {...canvasControlProps("octave-up")}
            >
              ▲
            </button>
          </div>
          <button
            id="sustain-island"
            className={latch ? "latch-active" : ""}
            {...canvasControlProps("sustain")}
          >
            <b>SUSTAIN</b>
          </button>
          <button
            id="modulation-island"
            className={[
              modulationArmed ? "modulation-active" : "",
              modulationMode === "pending_settlement" ? "modulation-pending" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            title={
              modulationMode === "pending_settlement"
                ? `Modulating; finishes when held notes are released${modulationSummary ? `: ${modulationSummary}` : ""}`
                : modulationSummary
                  ? `Start a modulation (Backquote): ${modulationSummary}`
                  : "Start a modulation (Backquote)"
            }
            {...canvasControlProps("mod")}
          >
            <b>MOD</b>
            {modulationSummary ? (
              <span className="modulation-route">{modulationSummary}</span>
            ) : null}
          </button>
          <button
            id="panic-button"
            title="Stop all notes (Backspace)"
            {...canvasControlProps("panic")}
          >
            <b>PANIC</b>
          </button>
        </div>
        <button
          id="snapshot-button"
          title="Capture sounding notes as a snapshot (Enter)"
          {...canvasControlProps("snapshot")}
        >
          ◉
        </button>
        <button
          id="redraw-button"
          title="Redraw the canvas and resume audio"
          onPointerDown={(e) => {
            runTouchControlAction(e, () => {
              void refreshKeyboardAndAudio();
            });
          }}
          onClick={async (e) => {
            if (skipSuppressedTouchClick(e)) return;
            e.stopPropagation();
            await refreshKeyboardAndAudio();
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <span class="refresh-glyph" aria-hidden="true">
            ⟳
          </span>
        </button>
        {keyboardPresent && (
          <button
            id="keyboard-switch-button"
            type="button"
            role="switch"
            aria-checked={keyboardPlays}
            aria-label="Computer Keyboard Plays Canvas"
            className={keyboardPlays ? "" : "keyboard-off"}
            title={keyboardPlays
              ? "Computer keyboard plays the canvas (F8 to switch off)"
              : "Computer keyboard is off for the canvas (F8 to switch on)"}
            data-binding-target={computerKeyboard}
            data-binding-label="Computer Keyboard Plays Canvas"
            onClick={(e) => {
              e.stopPropagation();
              keybindings.setKeyboardPlays(!keybindings.keyboardPlays);
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 24 16" width="1.1em" height="0.75em" fill="none" stroke="currentColor" stroke-width="1.6">
              <rect x="1" y="1" width="22" height="14" rx="2.5" />
              <path d="M5 5h1M9 5h1M13 5h1M17 5h2M5 8.5h1M9 8.5h1M13 8.5h1M17 8.5h2M7 12h10" stroke-linecap="round" />
            </svg>
          </button>
        )}
      </div>

      {/* ── Snapshot palette — floating overlay, visible without opening the sidebar ── */}
      {snapshotPaletteVisible && snapshots.length > 0 && (
        <div
          id="snapshot-palette"
          onPointerDownCapture={bringPaletteToFront}
          onClickCapture={bringPaletteToFront}
          onFocusCapture={bringPaletteToFront}
          ref={snapshotPaletteRef}
          style={{
            left: `${snapshotPalettePos.x}px`,
            top: `${snapshotPalettePos.y}px`,
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div
            className="modulation-palette-header snapshot-palette-header"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const rect = e.currentTarget.parentElement?.getBoundingClientRect();
              snapshotPaletteDragRef.current = {
                pointerId: e.pointerId,
                offsetX: rect ? e.clientX - rect.left : 0,
                offsetY: rect ? e.clientY - rect.top : 0,
              };
            }}
          >
            <span className="modulation-palette-handle" title="Drag to move">
              ⠿
            </span>
            <strong>SNAPSHOTS</strong>
            <button
              className="modulation-palette-toggle"
              title={snapshotPaletteCollapsed ? "Show snapshots" : "Hide snapshots"}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                setSnapshotPaletteCollapsed((value) => !value);
              }}
            >
              <span
                className={`disclosure-toggle-glyph disclosure-toggle-glyph--${snapshotPaletteCollapsed ? "collapsed" : "expanded"}`}
                aria-hidden="true"
              />
            </button>
            {!snapshotPaletteCollapsed && (
              <label
                className="snapshot-palette-snap-toggle"
                title="Retune saved snapshots to the nearest pitches in the current tuning"
                onPointerDown={(e) => {
                  // The rest of the header is the palette drag handle. Keep the
                  // checkbox interactive without beginning a palette drag.
                  e.stopPropagation();
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <input
                  type="checkbox"
                  {...snapBinding}
                  checked={snapSequenceToCurrentTuning}
                  aria-label="Snap palette snapshots to current tuning"
                  onChange={(e) => setSnapSequenceToCurrentTuning(e.currentTarget.checked)}
                />
                <span>Snap to current tuning</span>
              </label>
            )}
          </div>
          {!snapshotPaletteCollapsed && (
            <>
            {snapSequenceToCurrentTuning && <ChordSnapControls palette
              drift={chordDrift} onDriftChange={setChordDrift}
              radius={chordRadius} onRadiusChange={setChordRadius}
              protect={chordProtect} onProtectChange={setChordProtect}
              deviation={chordIntervalDeviation} onDeviationChange={setChordIntervalDeviation} />}
            <div className="snapshot-palette-body" ref={snapshotPaletteBodyRef}>
              {snapshots.map((snap, index) => {
                const isPlaying =
                  Number.isFinite(timedPlaybackUiRef.current.clockSeconds) && timedPaletteSnapshotRef.current != null
                    ? snap.id === timedPaletteSnapshotRef.current
                    : snap.id === playingSnapshotId || manualPlayingSnapshotIds.includes(snap.id);
                const isEmpty = !Array.isArray(snap.notes) || snap.notes.length === 0;
                const currentEmpty = isEmpty && !Number.isFinite(timedPlaybackUiRef.current.clockSeconds) &&
                  index === sequencePlayhead.stepIndex;
                const isDragOver = dragOverId === snap.id;
                return (
                  <div
                    key={snap.id}
                    data-snapshot-id={String(snap.id)}
                    data-empty={isEmpty ? "true" : undefined}
                    class={`snapshot-row${isPlaying || currentEmpty ? " snapshot-playing" : ""}${isDragOver ? " snapshot-drag-over" : ""}`}
                    draggable={true}
                    onDragStart={(e) => {
                      dragIdRef.current = snap.id;
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setDragOverId(snap.id);
                    }}
                    onDragLeave={() => setDragOverId(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverId(null);
                      if (dragIdRef.current !== null && dragIdRef.current !== snap.id) {
                        onMoveSnapshot(dragIdRef.current, snap.id);
                      }
                      dragIdRef.current = null;
                    }}
                    onDragEnd={() => {
                      setDragOverId(null);
                      dragIdRef.current = null;
                    }}
                  >
                    <span class="snapshot-drag-handle" title="Drag to reorder">
                      ⠿
                    </span>
                    <span class="snapshot-list-index" title={`Snapshot ${index + 1}`}>
                      {index + 1}
                    </span>
                    <button
                      class="snapshot-play-btn"
                      title={isEmpty ? "Empty snapshot" : "Play snapshot"}
                      aria-label={
                        isEmpty ? `Snapshot ${index + 1} is empty` : `Play snapshot ${index + 1}`
                      }
                      disabled={isEmpty}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayPaletteSnapshot(snap.id);
                      }}
                    >
                      <span
                        className="snapshot-play-glyph snapshot-play-glyph--play"
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      class="snapshot-play-btn snapshot-stop-btn"
                      title="Stop snapshot"
                      aria-label={`Stop snapshot ${index + 1}`}
                      disabled={isEmpty || !isPlaying}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStopSnapshot(snap.id);
                      }}
                    >
                      <span class="snapshot-stop-glyph" aria-hidden="true" />
                    </button>
                    <button
                      class="snapshot-del-btn"
                      title="Delete snapshot"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSnapshot(snap.id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
            </>
          )}
        </div>
      )}

      {modulationPaletteVisible && performancePalettesVisible && (
        <div
          id="modulation-palette"
          onPointerDownCapture={bringPaletteToFront}
          onClickCapture={bringPaletteToFront}
          onFocusCapture={bringPaletteToFront}
          ref={modulationPaletteRef}
          style={{
            left: `${modulationPalettePos.x}px`,
            top: `${modulationPalettePos.y}px`,
            // Down to the bottom of the screen: the routes scroll below the header and summary.
            maxHeight: `calc(100dvh - ${modulationPalettePos.y}px - 2rem)`,
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div
            className="modulation-palette-header"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const rect = e.currentTarget.parentElement?.getBoundingClientRect();
              modulationPaletteDragRef.current = {
                pointerId: e.pointerId,
                offsetX: rect ? e.clientX - rect.left : 0,
                offsetY: rect ? e.clientY - rect.top : 0,
              };
            }}
          >
            <span className="modulation-palette-handle" title="Drag to move">
              ⠿
            </span>
            <strong>MODULATION HISTORY</strong>
            <button
              className="modulation-palette-toggle"
              title={
                modulationPaletteCollapsed
                  ? "Show modulation history"
                  : "Hide modulation history"
              }
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                setModulationPaletteCollapsed((value) => !value);
              }}
            >
              <span
                className={`disclosure-toggle-glyph disclosure-toggle-glyph--${modulationPaletteCollapsed ? "collapsed" : "expanded"}`}
                aria-hidden="true"
              />
            </button>
          </div>
          {currentFundamentalSummary && (
            <div
              className="modulation-palette-summary"
              title={`Current degree-0 fundamental after all active modulation steps${isPresetDirty
                ? "\nThe tuning has unsaved changes (a Commit is one): Save to keep them." : ""}`}
            >
              <span className="modulation-palette-summary-label">1/1 Shift:</span>
              <span className="modulation-palette-summary-value">
                {currentFundamentalSummary.display}
              </span>
              {hasCommittableModulation && modulationMode === "idle" ? (
                <button
                  type="button"
                  className="preset-action-btn modulation-palette-summary-commit"
                  disabled={hasUnfitActiveRoute}
                  title={hasUnfitActiveRoute
                    ? "A route of this modulation no longer fits the scale: step it back to 0, then change or delete it."
                    : "Write this modulation into the tuning: counts return to 0, pitch and layout stay. Save to keep it."}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onCommitModulationInPlace();
                  }}
                >
                  Commit
                </button>
              ) : (
                <>
                  <span className="modulation-palette-summary-placeholder" aria-hidden="true" />
                  <span className="modulation-palette-summary-placeholder" aria-hidden="true" />
                  <span className="modulation-palette-summary-placeholder" aria-hidden="true" />
                </>
              )}
              {hasCommittableModulation ? (
                <button
                  className="modulation-palette-close modulation-palette-summary-reset"
                  title="Reset all modulation counts to zero"
                  onPointerDown={(e) => {
                    // The primary button only, as the step buttons.
                    if (e.button !== 0) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onResetModulationRoutes();
                  }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    // Enter or Space: the pointer already acted on pointerdown.
                    if (e.detail === 0) onResetModulationRoutes();
                  }}
                >
                  <span class="refresh-glyph" aria-hidden="true">
                    ⟳
                  </span>
                </button>
              ) : null}
            </div>
          )}
          {!modulationPaletteCollapsed && (
          <div className="modulation-palette-routes">
          {modulationHistory.map((entry, index) => {
              const count = Number.isFinite(entry?.count) ? Math.trunc(entry.count) : 0;
              const { sourceLabel, targetLabel } = modulationRouteLabelPair(
                entry,
                modulationDegreeLabel,
                tuningWorkspace,
              );
              const routeLabel = `${sourceLabel} ↔ ${targetLabel}`;
              const canClearRoute = modulationMode === "idle" && count === 0;
              const unfit = unfitRouteByIndex.get(index);
              const repairs = routeRepairsByIndex.get(index);
              const unfitText = unfit && ({
                missing_degree: "A degree of this route is not in the scale.",
                interval_changed: `The scale's interval between these degrees is now ${unfit.currentCents?.toFixed(3)} cents.`,
                geometry_changed: "With this layout the route's key step no longer reaches its target.",
              })[unfit.reason];
              return (
                <Fragment key={`${entry.sourceDegree}:${entry.targetDegree}:${index}`}>
                <div
                  className={`modulation-palette-row${count !== 0 ? " modulation-palette-row-active" : ""}${unfit ? " modulation-palette-row-unfit" : ""}`}
                  title={unfit ? `${unfitText}\nChange or delete the route to step it again.` : undefined}
                >
                  <span className="modulation-palette-route" data-binding-menu="modulation" data-binding-slot={index + 1}>
                    <span className="modulation-palette-row-number">{index + 1}.</span>{" "}{sourceLabel}
                    <span className="modulation-palette-route-arrow" aria-hidden="true" />
                    {targetLabel}
                  </span>
                  <span className="modulation-palette-modulation" title={`${routeLabel} (cents)`}>
                    {modulationEntryDisplayText(entry, tuningWorkspace)}
                  </span>
                  <button
                    className="modulation-palette-step modulation-palette-step--left"
                    aria-label="Step modulation backward"
                    disabled={modulationMode !== "idle" || (unfit && count <= 0)}
                    data-binding-menu="modulation" data-binding-slot={index + 1}
                    data-binding-target={`recall:modulation:${index + 1}:prev`}
                    title="Step modulation backward"
                    onpointerdown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onStepModulationRoute(index, -1);
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.detail === 0) onStepModulationRoute(index, -1);
                    }}
                  />
                  <span className="modulation-palette-count" title={`${routeLabel} (number of steps)`}>
                    {count > 0 ? `+${count}` : `${count}`}
                  </span>
                  <button
                    className="modulation-palette-step modulation-palette-step--right"
                    aria-label="Step modulation forward"
                    disabled={modulationMode !== "idle" || (unfit && count >= 0)}
                    data-binding-menu="modulation" data-binding-slot={index + 1}
                    data-binding-target={`recall:modulation:${index + 1}:next`}
                    title="Step modulation forward"
                    onpointerdown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onStepModulationRoute(index, 1);
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.detail === 0) onStepModulationRoute(index, 1);
                    }}
                  />
                  <span className="modulation-palette-close-slot">
                    {canClearRoute ? (
                      <button
                        className="modulation-palette-close"
                        title="Delete modulation history row"
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onClearModulationRoute(index);
                        }}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (e.detail === 0) onClearModulationRoute(index);
                        }}
                      >
                        ×
                      </button>
                    ) : null}
                  </span>
                </div>
                {unfit ? (
                  <div className="modulation-palette-fix" role="group" aria-label={`Route ${index + 1} no longer fits the scale`}>
                    <span className="modulation-palette-fix-text" title={unfitText}>
                      {{ missing_degree: "Degree missing", interval_changed: "Interval changed",
                        geometry_changed: "Layout changed" }[unfit.reason]}
                    </span>
                    {canClearRoute ? (
                      <>
                        {repairs?.retargets.map(({ degree, entry: next }) => (
                          <button key={degree} type="button" className="preset-action-btn modulation-palette-fix-btn"
                            title={`Point the route at degree ${degree} (${modulationDegreeLabel(degree)}), which has its interval`}
                            onClick={(e) => { e.stopPropagation(); onReplaceModulationRoute(index, next); }}>
                            → {modulationDegreeLabel(degree)}
                          </button>
                        ))}
                        {repairs?.newInterval ? (
                          <button type="button" className="preset-action-btn modulation-palette-fix-btn"
                            title={`Keep degrees ${entry.sourceDegree} and ${entry.targetDegree}, with the interval they have now`}
                            onClick={(e) => { e.stopPropagation(); onReplaceModulationRoute(index, repairs.newInterval); }}>
                            Keep
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <span className="modulation-palette-fix-text">step back to 0</span>
                    )}
                  </div>
                ) : null}
                </Fragment>
              );
            })}
          </div>
          )}
        </div>
      )}

      <nav id="sidebar" ref={sidebarRef}
        {...sidebarEntryProps} onClick={handleSidebarMenuClick} onScroll={event => {
        if (event.target === sidebarRef.current && !activeManualView) {
          workspaceScrollPositionsRef.current[workspaceTab] = event.currentTarget.scrollTop;
        }
      }}>
        <div class="workspace-tabs" role="tablist" aria-label="Workspace" onKeyDown={navigateTabs}>
          {["hexatone", "sequencer", "sounds", "midi", "bind", "calculator", "manual"].map(tab => (
            <button key={tab} type="button" role="tab"
              aria-selected={workspaceTab === tab}
              tabIndex={workspaceTab === tab ? 0 : -1}
              class={`workspace-tab${workspaceTab === tab ? " workspace-tab--active" : ""}`}
              onClick={tab === "manual" ? openManualWorkspace : () => switchWorkspaceTab(tab)}
            >
              {tab === "calculator" ? "CALC" : tab.toUpperCase()}
            </button>
          ))}
        </div>
        <div class="workspace-tabs-deadzone" aria-hidden="true" />
        <h1>
          {workspaceTab === "manual"
            ? "USER MANUAL"
            : workspaceTab === "calculator"
              ? "HEJI CALCULATOR"
              : ["sounds", "midi", "bind"].includes(workspaceTab)
                ? workspaceTab.toUpperCase()
                : workspaceTab === "sequencer"
                  ? "PLAINSOUND SEQUENCER"
                  : "PLAINSOUND HEXATONE"}
        </h1>
        {workspaceTab === "sequencer" ? (
          <p class="sidebar-intro settings-form__helper-text">
            <em>
              To play, choose a built-in sequence; step through CUES or start TIMED PLAYBACK. Capture SNAPSHOTS of chords and momentary expression data (velocity, pressure, timbre)
              while playing or sustaining. Trigger snapshots with arpeggiation. Use the event list to edit start and stop times and generate cues that sound a melody. Create bars, repeats, and tempo markers to make a score with automated timed playback.{" "}
              <button
                type="button"
                className="app-shell__intro-more"
                hidden={Boolean(activeManualView)}
                onClick={() => openInlineManual("sequencer")}
              >
                … more
              </button>
            </em>
          </p>
        ) : ["sounds", "midi"].includes(workspaceTab) ? (
          <p class="sidebar-intro settings-form__helper-text">
            <em>
              {workspaceTab === "midi"
                ? "Connect MIDI controllers, send controller colours, and route MTS and MPE output."
                : "Choose built-in sounds, mix layers, and save your own sound settings."}
              {" "}These controls remain available while live input or a sequence is sounding.{" "}
              <button
                type="button"
                className="app-shell__intro-more"
                hidden={Boolean(activeManualView)}
                onClick={() => openInlineManual(workspaceTab)}
              >
                … more
              </button>
            </em>
          </p>
        ) : workspaceTab === "calculator" ? (
          <p class="sidebar-intro settings-form__helper-text">
            <em>Choose a tuning reference (for example, <span style={{ fontStyle: "normal" }}>*nA = 440 Hz</span>), then input a HEJI spelling, ratio or cents value to determine its staff notation,
              cents deviation, frequency, and nearby rational intonation options. Choosing a tuning
              in HEXATONE tab changes the Reference Frequency and Spelling Anchor in CALC but
              changing the settings here does not retune the Keyboard canvas.{" "}
              <button
                type="button"
                className="app-shell__intro-more"
                hidden={Boolean(activeManualView)}
                onClick={() => openInlineManual("calculator")}
              >
                … more
              </button>
            </em>
          </p>
        ) : workspaceTab === "hexatone" ? (
          <p class="sidebar-intro settings-form__helper-text">
            <em>
              To play, choose a built-in tuning, click or touch notes. Build your own scale by opening the "Scale Settings" toggle and editing the table; try changing "Scale Size" or clicking on "Add Scale Degree"; drag to retune notes; rationalise; modulate. Shift+Space toggles sustain. F8 switches computer-keyboard playing on and off. Enter captures notes into snapshots you can edit in SEQUENCER. Visit SOUNDS to choose built-in sounds, or MIDI to connect a keyboard or an isomorphic controller like Lumatone or Exquis, or retune external synths.{" "}
              <button
                type="button"
                className="app-shell__intro-more"
                hidden={Boolean(activeManualView)}
                onClick={() => openInlineManual("hexatone")}
              >
                … more
              </button>
            </em>
          </p>
        ) : workspaceTab === "bind" ? (
          <p class="sidebar-intro settings-form__helper-text">
            <em>
              Bind MIDI controls and computer keys to faders, switches, menus and performance commands: right-click or Option-click a control to assign it.
              Computer Keyboard Plays Canvas, below, switches note keys and the built-in key commands on and off; so do F8 and the keyboard icon beside the canvas.
              F8, Shift+Space (sustain latch), and Delete or Shift+Backspace (PANIC) work at all times.
              A binding on a built-in key overrides it, except F8 and Shift+Backspace; with the switch off, the keyboard is free for your bindings.{" "}
              <button
                type="button"
                className="app-shell__intro-more"
                hidden={Boolean(activeManualView)}
                onClick={() => openInlineManual("bind")}
              >
                … more
              </button>
            </em>
          </p>
        ) : null}

        {/* SOUNDS places it below Diagnostics. */}
        {["hexatone", "sequencer", "midi", "bind"].includes(workspaceTab) && !activeManualView &&
          <RestoreOnReload />}

        {/* Hidden auxiliary workspaces must not suspend the visible Manual. */}
        <Suspense fallback={workspaceTab === "calculator" && !activeManualView
          ? <SidebarLoadingFallback /> : null}>
          {calculatorSidebar}
        </Suspense>
        {activeManualView && (
          <Suspense fallback={<SidebarLoadingFallback />}>
            <ManualSidebar
              key={activeManualView}
              displayTooltips={displayTooltips}
              onDisplayTooltipsChange={setDisplayTooltips}
              initialSectionTitle={manualSectionTitles[activeManualView]}
              onSectionChange={rememberManualSection}
              onClose={workspaceTab === "manual" ? undefined : closeInlineManual}
              scrollContainerRef={sidebarRef}
            />
          </Suspense>
        )}
        {/* Contextual help hides the workspace without disposing its transport. */}
        <Suspense fallback={activeManualView ? null : <SidebarLoadingFallback />}>
          <div hidden={Boolean(activeManualView)}>
            {(transportActive || retainEditor) && (
              <>
                <div
                  hidden={workspaceTab !== "sequencer"}
                  aria-hidden={workspaceTab !== "sequencer"}
                >
                  <Sequencer
                    transportCommandsRef={transportActive ? transportCommandsRef : null}
                    getLiveNavigation={getLiveNavigation}
                    controllerOnly={performanceWorkspaceTab !== "sequencer"}
                    workspaceVisible={workspaceTab === "sequencer" && !activeManualView}
                    transportTarget={["sounds", "midi"].includes(workspaceTab) && snapshots.length > 0 ? ioTransportTargetRef.current : null}
                    snapshots={snapshots}
                    runtimeModel={sequenceRuntimeModel}
                    displaySnapshots={sequenceDisplaySnapshots}
                    playbackSnapshots={sequencePlaybackSnapshots}
                    snapRange={currentSequenceSnapRuntime ? () => ({
                      runtime: currentSequenceSnapRuntime,
                      pitchFrame: captureSequencePitchFrame(keysRef.current),
                      snapshotLabelMode,
                      options: {
                        chordAware: chordDrift > 0, chordDrift, chordRadius, chordProtect, chordIntervalDeviation,
                        chordLiveEdit: true,
                        noteNames: keysRef.current?.settings?.note_names ?? [],
                        hejiNames: keysRef.current?.settings?.heji_names ?? [],
                      },
                    }) : null}
                    bars={sequenceBars}
                    repeats={sequenceRepeats}
                    tempi={sequenceTempi}
                    snapshotLabelMode={snapshotLabelMode}
                    autoCreateBars={sequenceAutoCreateBars}
                    activeSequenceSource={activeSequenceSource}
                    activeSequenceBuiltInName={activeSequenceBuiltInName}
                    activeSequenceName={activeSequenceName}
                    activeSequenceSavedName={activeSequenceSavedName}
                    activeSequenceDescription={activeSequenceDescription}
                    sequenceIncludeSound={sequenceIncludeSound}
                    onSequenceIncludeSoundChange={setSequenceIncludeSound}
                    captureSequenceSound={() => captureDefaultSound(workspaceSourceRef.current())}
                    hasSoundEdits={() => soundState(workspaceSourceRef.current()).isDirty()}
                    sequenceLegato={sequenceLegato}
                    sequencePlaybackSpeed={sequencePlaybackSpeed}
                    sequencePlaybackPitchOffset={sequencePlaybackPitchOffset}
                    sequenceTimbreModWheelEnabled={sequenceTimbreModWheelEnabled}
                    sequencePlayRepeats={sequencePlayRepeats}
                    snapSequenceToCurrentTuning={snapSequenceToCurrentTuning}
                    chordDrift={chordDrift}
                    onChordDriftChange={setChordDrift}
                    chordRadius={chordRadius}
                    onChordRadiusChange={setChordRadius}
                    chordProtect={chordProtect}
                    onChordProtectChange={setChordProtect}
                    chordIntervalDeviation={chordIntervalDeviation}
                    onChordIntervalDeviationChange={setChordIntervalDeviation}
                    sequenceAutoCreateBars={sequenceAutoCreateBars}
                    manualArpeggiation={manualArpeggiation}
                    selectedSnapshotId={selectedSnapshotId}
                    selectedMarker={selectedSnapshotMarker}
                    pendingTransportSelection={pendingTransportSelectionRef.current}
                    playingSnapshotId={playingSnapshotId}
                    playingSnapshotIds={manualPlayingSnapshotIds}
                    paletteSnapshotScrollRequest={paletteSnapshotScrollRequest}
                    scrollPositionRef={sequencerScrollPositionRef}
                    playhead={sequencePlayhead}
                    onTakeSnapshot={onTakeSnapshot}
                    onAddEmptySnapshot={onAddEmptySnapshot}
                    sequenceLoadRevision={sequenceLoadRevision}
                    onLoadSequence={onLoadSequence}
                    onSequenceNameChange={onSequenceNameChange}
                    onSequenceDescriptionChange={setActiveSequenceDescription}
                    onSequenceSaved={onSequenceSaved}
                    onSequenceLegatoChange={(mode) =>
                      setSequenceLegato(normalizeSequenceLegatoMode(mode))
                    }
                    onSequencePlaybackSpeedChange={(value) =>
                      setSequencePlaybackSpeed(clampSequencePlaybackSpeed(value))
                    }
                    onSequencePlaybackPitchOffsetChange={commitSequencePlaybackPitchOffset}
                    onSequencePlaybackPitchOffsetPreview={previewSequencePlaybackPitchOffset}
                    onSequenceTimbreModWheelEnabledChange={onSequenceTimbreModWheelEnabledChange}
                    onSequencePlayRepeatsChange={setSequencePlayRepeats}
                    onSnapSequenceToCurrentTuningChange={setSnapSequenceToCurrentTuning}
                    onSequenceAutoCreateBarsChange={setSequenceAutoCreateBars}
                    onManualArpeggiationChange={(updates) => {
                      setManualArpeggiation((current) =>
                        normalizeManualArpeggiation({
                          ...current,
                          ...updates,
                        }),
                      );
                    }}
                    onSetSnapshotLabelMode={setSnapshotLabelMode}
                    onSelectSnapshot={onSelectSequencerSnapshot}
                    onSelectMarker={onSelectSequencerMarker}
                    onPlaySnapshot={onPlaySnapshot}
                    onStopSnapshot={onStopSnapshot}
                    onTimedRunningChange={setTimedRunning}
                    onTransportPausedChange={setTransportPaused}
                    timedTransportStopRef={timedTransportStopRef}
                    timedTransportPauseRef={timedTransportPauseRef}
                    onSelectSequenceBar={onSelectSequenceBar}
                    onCueSequenceSnapshot={onCueSequenceSnapshot}
                    onCueSequenceCue={onCueSequenceCue}
                    onStepSequence={onStepSequence}
                    onStepSequenceMarker={onStepSequenceMarker}
                    onJumpSequenceSnapshot={onJumpSequenceSnapshot}
                    onJumpSequenceCue={onJumpSequenceCue}
                    onPlaySequence={onPlaySequence}
                    onPlayCue={onPlaySequenceCue}
                    onPlayTimedCue={onPlayTimedSequenceCue}
                    onPresentTimedCue={onPresentTimedPaletteCue}
                    onEnsureAudioReady={primeAudioFromUserInteraction}
                    onResetSequencePlayhead={onResetSequencePlayhead}
                    onJumpSequenceEnd={onJumpSequenceEnd}
                    getTimedTransportClockSeconds={getTimedTransportClockSeconds}
                    onAddBar={onAddSequenceBar}
                    onAddMarkerSpan={onAddMarkerSpan}
                    onAddTempo={onAddSequenceTempo}
                    onAddRepeat={onAddSequenceRepeat}
                    onDeleteBar={onDeleteSequenceBar}
                    onDeleteTempo={onDeleteSequenceTempo}
                    onDeleteRepeat={onDeleteSequenceRepeat}
                    onUpdateBar={onUpdateSequenceBar}
                    onUpdateTempo={onUpdateSequenceTempo}
                    onUpdateRepeat={onUpdateSequenceRepeat}
                    onMoveBar={onMoveSequenceBar}
                    onDeleteSnapshot={onDeleteSnapshot}
                    onDeleteAllSnapshots={onDeleteAllSnapshots}
                    onClearSequence={onClearSequence}
                    onMoveSnapshot={onMoveSnapshot}
                    onDuplicateSnapshot={onDuplicateSnapshot}
                    onInsertSnapshotCopyBlock={onInsertSnapshotCopyBlock}
                    onMoveSnapshotRange={onMoveSnapshotRange}
                    onRestoreSnapshotRangeChanges={commitRangeEdit}
                    onDeleteSnapshotRange={onDeleteSnapshotRange}
                    onUpdateSnapshot={onUpdateSnapshot}
                    onUpdateSnapshots={onUpdateSnapshots}
                    onResetSnapshotDescription={onResetSnapshotDescription}
                  />
                </div>
              </>
            )}
            <div hidden={!showingIO}>{(showingIO || soundfontOperationActive) && ioSettingsSidebar}</div>
            {showingIO || performanceWorkspaceTab === "sequencer" ? null : ["calculator", "bind"].includes(workspaceTab) ? null : (
              <>
                <Settings
                  layoutControllerId={inputController?.id}
                  onChange={onChange}
                  onAtomicChange={onAtomicChange}
                  onImport={onImport}
                  importCount={importCount}
                  onLoadBuiltinPreset={onLoadBuiltinPreset}
                  onLoadCustomPreset={onLoadCustomPreset}
                  onSaveCustomPreset={onSaveCustomPreset}
                  onClearUserPresets={onClearUserPresets}
                  activeSource={activeSource}
                  activePresetName={activePresetName}
                  isPresetDirty={isPresetDirty}
                  currentModulationLibrary={modulationState?.history ?? presetModulationLibrary}
                  onRevertBuiltin={onRevertBuiltin}
                  onRevertUser={onRevertUser}
                  settings={settings}
                  heji_names={labelSettings.heji_names}
                  heji_names_home={homeHejiNames}
                  heji_names_table={tableHejiNames}
                  modulation_transposition_cents={currentFundamentalSummary?.cents ?? 0}
                  modulation_display_active={
                    Math.abs(currentFundamentalSummary?.cents ?? 0) > 0.000001
                  }
                  heji_anchor_label_eff={structuralSettings.heji_anchor_label_effective}
                  heji_anchor_ratio_eff={structuralSettings.heji_anchor_ratio_effective}
                  heji_supported={structuralSettings.heji_supported}
                  heji_warning={structuralSettings.heji_warning}
                  keysRef={keysRef}
                  keysReadyRevision={keysReadyRevision}
                  playingSnapshotId={playingSnapshotId}
                  onPlaySnapshot={onPlaySnapshot}
                  onDeleteSnapshot={onDeleteSnapshot}
                  snapshots={snapshots}
                  tuningRuntime={tuningRuntime}
                  snapshotIncludeZero={snapshotIncludeZero()}
                  onSaveTuningFilters={onSaveTuningFilters}
                  onDegreeFilterChange={onDegreeFilterChange}
                />
                <Credits />
              </>
            )}
          </div>
        </Suspense>
        {/* Keep the portal host outside Suspense and mounted across tab changes.
            Ref detach/attach updates inside a suspending subtree can otherwise
            repeatedly set App state and rebuild that same subtree. */}
        <fieldset className="io-sequencer-transport" hidden={!["sounds", "midi"].includes(workspaceTab) || snapshots.length === 0 || Boolean(activeManualView)}>
          <legend><b>Sequencer Transport</b></legend>
          <div id="io-sequencer-transport-host" ref={ioTransportTargetRef} />
        </fieldset>
        {workspaceTab === "bind" && !activeManualView && <div class="keybinding-library">
          <Suspense fallback={<SidebarLoadingFallback />}><BindTab manager={keybindings} midi={midi} /></Suspense>
        </div>}
        <div id="sidebar-spacer"></div>
      </nav>
    </div>
  );
};

export default App;
