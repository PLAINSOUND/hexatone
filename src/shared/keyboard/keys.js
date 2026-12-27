import { followIncomingDriftChange, followIncomingRelease, incomingSnapFrameLabel,
  incomingSnapFrameOffset } from "./incoming-snap-drift.js";
import { cancelChordWindow, flushChordWindow } from "./incoming-chord-window.js";
import { shiftByFrame } from "./incoming-snap-settings.js";
import { forgetSnapContext } from "./incoming-snap-search.js";
import { followIncomingSnapChange } from "./incoming-tuning-runtime.js";
import { PATCH_REARTICULATION_KEY } from "../persistence/io-reload-policy.js";
import { controllerDegreeFilter } from "../controllers/active-degree-filter.js";
import { isTextEntryElement } from "../ui/text-entry.js";
// Keys is the long-lived keyboard runtime coordinator.
// It owns persistent live state, wires together the smaller keyboard runtimes,
// and bridges between tuning, rendering, input, synth note lifecycle, and
// modulation state. It does not try to keep every algorithm inline: geometry,
// controller remapping, labels, rendering, note transfer, and modulation
// bookkeeping are delegated to dedicated modules and called from here.

import { calculateRotationMatrix } from "./matrix.js";
import Point from "./point.js";
import { bindCanvasRecovery, canvasDiagnostics, recoverCanvas } from "./canvas-recovery.js";
import Euclid from "./euclidean.js";
import { WebMidi } from "../midi/webmidi-runtime.js";
import { withOutputTransaction } from "../midi/output-transaction.js";
import { RecencyStack } from "../polyphony/recency-stack.js";
import { MidiCoordResolver } from "./midi-coord-resolver.js";
import { degree0ToRef, computeNaturalAnchor } from "../tuning/center-anchor.js";
import { mtsTuningMap } from "../tuning/tuning-map.js";
import { resolveBulkDumpName } from "../tuning/mts-format.js";
import {
  createSoundingNoteState,
  hasSoundingNotes,
  isCoordActive,
  iterActiveHexes,
  iterSoundingHexes,
} from "./sounding-note-runtime.js";
import {
  modulatedControllerCoords,
  refreshRuntimeDisplayOffset,
  syncControllerColorsForModulation,
} from "./modulation-controller-runtime.js";
import { coordsForLiveInputAddress } from "./input-address-runtime.js";
import {
  derivePendingModulationCommit,
  setAwaitingModulationSource as deriveSetAwaitingModulationSource,
  syncAwaitingModulationSource as deriveSyncAwaitingModulationSource,
  modulationSourceHex as deriveModulationSourceHex,
} from "./modulation-gesture-runtime.js";
import {
  beginModulation,
  cancelModulation,
  clearModulationHistory,
  clearModulationRoute,
  commitModulationTarget,
  createModulationState,
  frameForNewNotes,
  normalizeModulationHistory,
  resetModulationRouteCounts,
  setModulationRouteCount,
  setModulationHistoryIndex,
  settleModulationIfPossible,
} from "../tuning/modulation-runtime.js";
import {
  createKeysFrame,
  deriveFrameForHistory,
  deriveFrameForHistoryIndex,
} from "./keys-frame-runtime.js";
import * as KeysLabels from "./keys-labels.js";
import * as KeysRenderer from "./keys-renderer.js";
import * as KeysBrowserInput from "./keys-browser-input.js";
import * as KeysControllerLeds from "./keys-controller-leds.js";
import * as KeysMidiInput from "./keys-midi-input.js";
import * as LiveHexRuntime from "./live-hex-runtime.js";
import * as PanicRuntime from "./panic-runtime.js";
import { transitionBendBypass } from "../input/bend-bypass.js";
import { usesGlobalChannelPressure, usesPerChannelPitchBend } from "../input/expression-routing.js";
import { cancelPressureHandoff, updatePressureTarget } from "../input/pressure-handoff.js";
import * as InputMidiListeners from "../input/keys-midi-listeners.js";
import * as InputExpressionRuntime from "../input/keys-expression-runtime.js";
import * as SequencerSnapshots from "../../sequencer_tab/snapshots.js";
import {
  appendPersistedTimedTransportDiagnostic,
  isTimedTransportDiagnosticsEnabled,
} from "../../debug/timed-transport-diagnostics.js";
import * as MtsOutputRuntime from "../audio/mts/mts-output-runtime.js";
import { deriveLiveHexPitch } from "./keys-geometry-runtime.js";
import { collectVoices } from "./keyboard-note-lifecycle.js";
import {
  clearAllTuningPreviews,
  clearFundamentalPreview,
  createTuningPreviewState,
  getEffectiveScaleRuntime,
  getDegreePreview,
  getFundamentalPreviewDeltaCents,
  setDegreePreview,
  clearDegreePreview,
  setFundamentalPreview,
} from "../tuning/tuning-preview-runtime.js";
import {
  classifyReleaseForSettlement,
  evaluateSettlement,
  hasLegacyFrameNotes,
  normalizeSettlementNotes,
} from "./note-context-runtime.js";
import {
  deriveModulationIdentityForHistory,
  modulationHistoryKey,
} from "../tuning/modulation-frame-runtime.js";

function ratioTextForModulationDelta(tuning, sourceDegree, targetDegree, transpositionDeltaCents) {
  const sourceRatio = tuning?.degreeIntervals?.[sourceDegree]?.ratio ?? null;
  const targetRatio = tuning?.degreeIntervals?.[targetDegree]?.ratio ?? null;
  const equaveRatio = tuning?.equaveInterval?.ratio ?? null;
  const equaveCents = tuning?.equivInterval ?? tuning?.equaveCents ?? 1200;
  if (!sourceRatio || !targetRatio || !equaveRatio || !Number.isFinite(transpositionDeltaCents)) {
    return null;
  }

  const reducedDelta = (tuning?.scale?.[sourceDegree] ?? 0) - (tuning?.scale?.[targetDegree] ?? 0);
  const equavePower =
    Number.isFinite(equaveCents) && Math.abs(equaveCents) > 0
      ? Math.round((transpositionDeltaCents - reducedDelta) / equaveCents)
      : 0;
  const ratio = sourceRatio.div(targetRatio);
  const displacedRatio =
    equavePower >= 0
      ? ratio.mul(equaveRatio.pow(equavePower))
      : ratio.div(equaveRatio.pow(Math.abs(equavePower)));
  return displacedRatio?.toFraction ? displacedRatio.toFraction() : null;
}

function cssPx(value) {
  const parsed = parseFloat(String(value ?? "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

// What turns a wheel position into cents for non-MPE input.
const wheelMappingKey = runtime => JSON.stringify([
  !!runtime?.wheelToRecent, runtime?.wheelRange,
  runtime?.wheelSemitones, !!runtime?.wheelUsesInterval,
]);

// What turns a per-channel bend (MPE, LinnStrument Channel Per Row) into cents.
const channelBendMappingKey = runtime => JSON.stringify([
  !!runtime?.mpeInput, runtime?.scaleBendRange, runtime?.bendRange,
]);

// Everything that makes MIDI input a different route: a change ends held notes.
const readPatchRearticulation = () => {
  try { return localStorage.getItem(PATCH_REARTICULATION_KEY) === "true"; } catch { return false; }
};
const midiInputRouteKey = (setting, runtime) => JSON.stringify({
  device: setting("midiin_device"),
  override: setting("midiin_controller_override"),
  passthrough: !!setting("midi_passthrough"),
  tonalplexusMode: setting("tonalplexus_input_mode"),
  target: runtime?.target,
  layoutMode: runtime?.layoutMode,
  mpeInput: !!runtime?.mpeInput,
  // Per-channel bends (LinnStrument Channel Per Row) and one shared wheel
  // own pitch differently: switching between them is a new route.
  perChannelPitch: usesPerChannelPitchBend(runtime),
});

class Keys {
  constructor(
    canvas,
    settings,
    synth,
    _typing, // Unused: the BIND switch, not the sidebar, decides keyboard playing.
    onLatchChange,
    onModulationArmChange,
    onTakeSnapshot = null,
    inputRuntime = null,
    onFirstInteraction = null,
    tuningRuntime = null,
    onModulationStateChange = null,
    initialModulationLibrary = null,
    onModWheelChange = null,
  ) {
    // 1. Normalize committed tuning plus static layout settings into the
    //    long-lived runtime shape that live input and rendering consume.
    const gcd = Euclid(settings.rSteps, settings.drSteps);
    this.tuning = {
      scale: tuningRuntime?.scale ? [...tuningRuntime.scale] : [...(settings.scale || [])],
      equivInterval: tuningRuntime?.equivInterval ?? settings.equivInterval,
      equivSteps: tuningRuntime?.equivSteps ?? settings.equivSteps ?? settings.scale?.length ?? 0,
      degreeIntervals: tuningRuntime?.degreeIntervals ?? null,
      equaveInterval: tuningRuntime?.equaveInterval ?? null,
      equaveCents:
        tuningRuntime?.equaveCents ?? tuningRuntime?.equivInterval ?? settings.equivInterval,
      degree0toRef_asArray:
        tuningRuntime?.degree0toRefAsArray ??
        degree0ToRef(settings.reference_degree, tuningRuntime?.scale ?? settings.scale),
    };
    this.settings = {
      hexHeight: settings.hexSize * 2,
      hexVert: (settings.hexSize * 3) / 2,
      hexWidth: Math.sqrt(3) * settings.hexSize,
      runtime_display_offset_x: 0,
      runtime_display_offset_y: 0,
      gcd, // calculates a array with 3 values: the GCD of the layout tiling (smallest step available); Bézout Coefficients to be applied to rSteps and drSteps to obtain GCD
      centerHexOffset: computeCenterOffset(
        settings.rSteps,
        settings.drSteps,
        settings.center_degree || 0,
        gcd,
      ),
      ...settings,
    };
    // inputRuntime: authoritative source for all input mode decisions.
    // Falls back to settings-derived values when not provided (backwards compat
    // with any direct Keys construction that doesn't pass it yet).
    this.inputRuntime = inputRuntime || {
      target: "hex_layout",
      layoutMode:
        settings.midiin_controller_override === "hakenaudio"
          ? "controller_geometry"
          : settings.midi_passthrough
            ? "sequential"
            : "controller_geometry",
      mpeInput: false,
      seqAnchorNote: settings.midiin_anchor_note ?? 60,
      seqAnchorChannel: settings.midiin_anchor_channel ?? 1,
      stepsPerChannel: settings.midiin_steps_per_channel,
      stepsPerChannelDefault: settings.equivSteps,
      channelGroupSize: settings.midiin_channel_group_size ?? 1,
      legacyChannelMode: settings.midiin_channel_legacy,
      scaleBendRange: settings.midiin_scale_bend_range ?? 48,
      hakenXGlideShaping: settings.hakenaudio_x_glide_shaping ?? 100,
      hakenXGlideMode: settings.hakenaudio_x_glide_mode ?? "pitch_bending",
      hakenPressureVelocity: settings.hakenaudio_pressure_velocity ?? 64,
      hakenNoteOffDelay: settings.hakenaudio_note_off_delay ?? 20,
      hakenRasterThrottleMs: settings.hakenaudio_raster_throttle_ms ?? 10,
      hakenRasterAttackSuppressionMs: settings.hakenaudio_raster_attack_suppression_ms ?? 80,
      hakenRasterStability: settings.hakenaudio_raster_stability ?? 25,
      hakenRasterFilterMode: controllerDegreeFilter(settings, "hakenaudio").mode,
      hakenRasterFilter: controllerDegreeFilter(settings, "hakenaudio").filter,
      hakenApplyRasterInPitchBending: settings.hakenaudio_apply_raster_in_pitch_bending ?? false,
      hakenShapeXGlideToRaster: settings.hakenaudio_shape_x_glide_to_raster ?? false,
      // This fallback has MPE input off, so Most Recent Note pressure applies.
      pressureMode: settings.pressure_to_recent ? "recency" : "all",
      pressureFadeTime: settings.pressure_fade_time ?? 100,
      wheelToRecent: settings.wheel_to_recent,
      wheelPortamento: settings.wheel_portamento ?? true,
      wheelPortamentoTime: settings.wheel_portamento_time ?? 60,
      // wheelRange and bendRange both use midiin_bend_range — set by the Pitch Bending Interval field.
      wheelRange: settings.midiin_bend_range ?? "28/27",
      wheelSemitones: settings.midi_wheel_semitones ?? 2,
      // The musical interval at full bend for per-channel input. App passes
      // null for MPE without Custom Pitch Bending Interval (hardware range).
      bendRange: settings.midiin_bend_range ?? "28/27",
      bypassBend: !!settings.midiin_bend_bypass,
    };

    // 2. Bind environment/runtime dependencies and initialize ephemeral live
    //    state that should survive outside React render cycles.
    this.synth = synth; // use built-in sounds and/or send MIDI out (MTS, MPE, or MTS bulk dump) to an external synth
    // The BIND switch: when false the computer keyboard is left to bindings and the page.
    this.keyboardPlays = true;
    // The app's on-screen actions (canvas commands), so keys and buttons share them.
    this.onCanvasCommand = null;
    // (port, channel, cc) => whether that pedal is bound to the SUSTAIN latch.
    this.latchTakesPedal = null;
    this.onLatchChange = onLatchChange || null;
    this.onModulationArmChange = onModulationArmChange || null;
    this.onModulationStateChange = onModulationStateChange || null;
    this.onModWheelChange = onModWheelChange || null;
    this.onTakeSnapshot = onTakeSnapshot || null;
    this.windowResizeHandler = () => {
      this.resizeHandler();
      this.scheduleViewportResizeSettlement();
    };
    this.visualViewportResizeHandler = () => {
      const viewport = window.visualViewport;
      if (isTextEntryElement(document.activeElement) && viewport) {
        const viewportWidth = Math.max(1, Math.round(viewport.width ?? window.innerWidth));
        const viewportOffsetLeft = Math.round(viewport.offsetLeft ?? 0);
        const currentWidth = Math.max(
          1,
          Math.round(
            this.state.viewportWidth || cssPx(this.state.canvas.style.width) || window.innerWidth,
          ),
        );
        const currentOffsetLeft = Math.round(cssPx(this.state.canvas.style.left));
        if (viewportWidth === currentWidth && viewportOffsetLeft === currentOffsetLeft) return;
      }
      this.resizeHandler();
      this.scheduleViewportResizeSettlement();
    };
    this.orientationChangeHandler = () => {
      this.resizeHandler();
      this.scheduleViewportResizeSettlement();
    };
    // Called once on the first touch — within the iOS gesture window — so the
    // AudioContext can be resumed and samples decoded without hanging.
    this._onFirstInteraction = onFirstInteraction || null;
    this.bend = 0;
    this.state = {
      canvas,
      context: canvas.getContext("2d"),
      pixelRatio: 1,
      viewportWidth: 0,
      viewportHeight: 0,
      ...createSoundingNoteState(),
    };
    this._snapshotHexes = [];
    this._soundingSnapshotHexes = new Set();
    this._snapshotNotes = [];
    this._snapshotGestureVoices = new Map();
    this._snapshotVoiceOwners = new Map();
    // Recency stack — tracks all sounding notes most-recent-first.
    // The front entry receives wheel bend; see _handleWheelBend().
    this.recencyStack = new RecencyStack();

    // MIDI coordinate resolver — maps note/channel → hex-grid coords.
    // Injected with bound geometry methods so it has no direct reference to Keys.
    this.coordResolver = new MidiCoordResolver(
      this.settings,
      this.hexCoordsToCents.bind(this),
      this.hexCoordsToScreen.bind(this),
      () => this.state.centerpoint,
      this.inputRuntime,
      () => this._fullyVisibleGridCoords ?? [],
      (coords) => {
        const screen = this.hexCoordsToScreen(coords);
        const displayed = this._transformCanvasPoint(screen.x, screen.y);
        return new Point(displayed.x, displayed.y);
      },
    );

    // 3. Initialize higher-level modulation, preview, and controller state on
    //    top of the committed tuning/input substrate prepared above.

    // Scale mode microtuning state.
    // _mtsInputTable:    Map<noteNumber (0–127), Hz> — populated by incoming MTS
    //                    Single Note Tuning Change sysex. Used when target='scale'
    //                    and mpeInput=false to get the exact pitch of each note.
    // _scaleModePreBend: Map<channel (1–16), val14 (0–16383)> — the most recent
    //                    pitchbend value received on each channel when target='scale'
    //                    and mpeInput=true. Captured before note-on arrives so the
    //                    exact intended pitch can be resolved at note-on time.
    // _mpeInputBendByChannel: current per-channel bend state for MPE input mode.
    this._mtsInputTable = new Map();
    this._scaleModePreBend = new Map();
    this._scaleModePreBend21 = new Map();
    this._mpeInputBendByChannel = new Map();
    this._mpeInputBendSmoothingByChannel = new Map();
    this._mpeInputAftertouchByChannel = new Map();
    this._mpeInputCC74ByChannel = new Map();
    this._hakenMpeBend21ByChannel = new Map();
    this._hakenMpeCC7414ByChannel = new Map();
    this._hakenMpePressure14ByChannel = new Map();
    this._hakenMpePlusLsbByChannel = new Map();
    this._retuneGlides = new Map();
    // Most Recent Note wheel handoffs, kept apart from tuning glides so neither
    // replaces the other on the same note.
    this._wheelHandoffGlides = new Map();
    this._retuneGlideTimer = null;
    this._retuneGlideLastTime = 0;
    this._gridRedrawRaf = null;
    this._gridRedrawTimer = null;
    this._viewportResizeSettleFrame = null;
    this._viewportResizeSettleTimer = null;
    this._lastSoundActivityTime = 0;
    this._lastResizeSignature = null;
    this._visibleGridCoords = [];
    this._hexGeometryCache = new Map();
    this._staticGridCanvas = null;
    this._staticGridContext = null;
    this._staticGridUsable = false;
    this._staticGridValid = false;
    this._canvasTransform = null;
    this._deferredBulkMapRefresh = false;
    this._deferredBulkMapTimer = null;
    this._staticDeferredBulkActive = false;
    this._recentlyReleasedHexes = new Map();
    // Wheel bend state — controller-agnostic.
    // _wheelValue14:   most recent non-MPE pitch-bend value (0–16383).
    // _wheelInputValue14: latest raw controller wheel sample.
    // _wheelBend:      current offset in cents applied by the active wheel mode.
    // _wheelTarget:    the hex currently being bent.
    // _wheelBaseCents: that hex's pitch before any bend was applied.
    //                  Snapshot feature will read this + _wheelBend.
    this._wheelValue14 = 8192;
    this._wheelInputValue14 = 8192;
    this._wheelBend = 0;
    this._wheelTarget = null;
    this._wheelBaseCents = null;
    this._controllerCCValues = new Map();
    this._lastHexOnSuppressed = false;
    this._suppressedMidiNotes = new Set();
    if (
      this.settings.midiin_device &&
      this.settings.midiin_device !== "OFF" &&
      this.settings.midiin_modwheel_source === this.settings.midiin_device &&
      Number.isFinite(this.settings.midiin_modwheel_value)
    ) {
      this._controllerCCValues.set(1, this.settings.midiin_modwheel_value);
    }
    this._channelPressureValue = 0;
    this._frameGeneration = 0;
    this._liveNotesNotifyQueued = false;
    this._activeDegreeListeners = new Set();
    this._activeDegreesKey = "";
    this._effectiveScaleRuntimeCache = new Map();
    this._modulationIdentityKey = "";
    this._modulationIdentity = {
      cents: 0,
      ratioText: null,
      monzo: null,
    };
    this._lastPlayedDegree = this.settings.reference_degree ?? 0;
    const homeFrame = this._makeFrameForDegree(this.settings.reference_degree ?? 0);
    this._harmonicFrame = homeFrame;
    const initialModulationHistory = normalizeModulationHistory(initialModulationLibrary);
    this._modulationState = createModulationState({
      homeFrame,
      currentFrame: homeFrame,
      history: initialModulationHistory,
      strategy: this._selectedModulationStrategy(),
    });
    this._modulationHomeAnchor = this._extractCurrentAnchorSettings();
    if (initialModulationHistory.length > 0) {
      const currentFrame = this._frameForHistory(initialModulationHistory);
      this._harmonicFrame = currentFrame;
      this._modulationState.currentFrame = currentFrame;
      this._modulationState.historyIndex = this._modulationState.currentRoute?.count ?? 0;
      Object.assign(this.settings, this._anchorSettingsFromHistory(initialModulationHistory));
    }
    this._refreshCachedModulationIdentity();
    if (this.settings.modulation_style === "fixed_do") {
      this.settings.runtime_display_offset_x =
        this._modulationState.currentFrame?.geometryShiftRSteps ?? 0;
      this.settings.runtime_display_offset_y =
        this._modulationState.currentFrame?.geometryShiftDrSteps ?? 0;
    }

    // The tuning map anchor is always derived from the musical content (fundamental,
    // scale, center_degree) — independent of midiin_anchor_note, which is a
    // hardware input setting. The hex grid is the shared reference: the tuning map
    // is built from the grid, and the input anchor maps hardware keys onto the grid.
    const tuning_map_degree0 = computeNaturalAnchor(
      this.settings.fundamental,
      this.tuning.degree0toRef_asArray[0],
      this.tuning.scale,
      this.tuning.equivInterval,
      this.settings.center_degree,
    );
    this.mts_tuning_map = mtsTuningMap(
      127,
      this.settings.device_id,
      this.settings.tuning_map_number,
      tuning_map_degree0,
      this.tuning.scale,
      this.settings.name,
      this.tuning.equivInterval,
      this.settings.fundamental,
      this.tuning.degree0toRef_asArray,
      this.settings.octave_offset || 0,
    );

    // Set up resize handler
    window.addEventListener("resize", this.windowResizeHandler, false);
    window.addEventListener("orientationchange", this.orientationChangeHandler, false);
    // visualViewport fires when browser chrome (toolbars) appear/disappear,
    // which window.resize misses — catches Brave's toolbar toggling.
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this.visualViewportResizeHandler, false);
    }

    //... and give it an initial call, which does the initial draw
    this.resizeHandler();

    // Set up keyboard, touch and mouse event handlers
    this._unbindCanvasRecovery = bindCanvasRecovery(this);
    this._unbindCanvasFocus = KeysBrowserInput.bindCanvasFocus(this);
    window.addEventListener("keydown", this.onKeyDown, false);
    // Release held notes before a focused menu can stop propagation.
    window.addEventListener("keyup", this.onKeyUp, true);
    this.configureTouchInput();
    this.state.canvas.addEventListener("mousedown", this.mouseDown, false);
    window.addEventListener("mouseup", this.mouseUp, false);

    // sysex_auto comes from settings directly; sessionStorage read was redundant and error-prone

    if (
      this.settings.output_mts &&
      this.settings.sysex_auto &&
      this.settings.midi_device !== "OFF" &&
      this.settings.midi_channel >= 0
    ) {
      try {
        this.midiout_data = WebMidi.getOutputById(this.settings.midi_device);
      } catch {
        this.midiout_data = null;
      }
      this.mtsSendMap();
    }

    InputMidiListeners.setupMidiInput.call(this);

    // lumatoneLEDs and exquisLEDs are assigned externally by app.jsx after
    // construction, via onKeysReady — the same pattern so both LED engines
    // have a stable, long-lived lifecycle independent of Keys reconstruction.
    this.lumatoneLEDs = null;
    this.exquisLEDs = null;
    this.linnstrumentLEDs = null;
  } // end of constructor

  /**
   * Previews a scale degree at newCents without committing it, or clears the
   * preview when newCents is the committed value. Sounding and sustained notes
   * on that degree glide to the new pitch, and its keys are redrawn.
   * @param {number} degree   - 0..scale.length-1. The equave (scale.length, as
   *   TuneCell numbers it) is stored as equivInterval and is ignored here.
   * @param {number} newCents - new value in cents
   */
  updateScaleDegree = (degree, newCents) => {
    if (!this.tuning.scale || degree < 0 || degree >= this.tuning.scale.length) return;
    const committedCents = this.tuning.scale[degree];
    const bendOnly = !!this.inputRuntime.mpeInput;
    this._tuningPreviewState =
      Math.abs(newCents - committedCents) > 0.000001
        ? setDegreePreview(this._tuningPreviewState, degree, newCents)
        : clearDegreePreview(this._tuningPreviewState, degree);
    // Each note's degree and pitch come from its own frame, which differs from
    // the current one for a note held across a modulation.
    const retuneIfOnDegree = (hex) => {
      if (!hex.retune) return;
      const [baseCents, liveDegree] = this._liveCentsForHex(hex);
      if (liveDegree === degree) this._queueRetuneGlide(hex, baseCents, bendOnly);
    };
    for (const hex of this._allSoundingHexes()) retuneIfOnDegree(hex);
    this._refreshSoundingHexNeighbors();
    this._kickRetuneGlides();
    // Only this degree's keys show its pitch, so patch them now, even while
    // notes sound. Degree 0 moves the others' cents labels: full redraw.
    if (degree === 0) this.scheduleGridRedraw();
    else this.scheduleColorPreviewRedraw(degree);
    // Snap matches sequence pitches to keys; this key's pitch has moved.
    // (Rebuilt at most once per frame.)
    this._snapshotHighlights?.invalidate();
  };

  setModulationArmed = (armed) => {
    if (armed) {
      this.armModulation();
    } else if (this._modulationState.mode === "awaiting_target") {
      this._modulationState = cancelModulation(this._modulationState, "user_cancelled");
      this._emitModulationState();
    }
  };

  toggleModulationArm = () => {
    if (this._modulationState.mode === "awaiting_target") {
      this._modulationState = cancelModulation(this._modulationState, "user_cancelled");
      this._emitModulationState();
      return;
    }
    if (this._modulationState.mode === "idle") {
      this.armModulation();
    }
  };

  getModulationState = () => this._modulationState;

  _sourceCentsForDegree(degree, frame = this._activeFrame()) {
    if (degree == null) return 0;
    return (this.tuning.scale?.[degree] ?? 0) + (frame?.transpositionCents ?? 0);
  }

  _frameForHistory(history = this._modulationState.history ?? []) {
    return deriveFrameForHistory({
      history,
      scale: this.tuning.scale,
      referenceDegree: this.settings.reference_degree ?? 0,
      fundamental: this.settings.fundamental,
      strategy: this._modulationState.strategy,
      fixedDoEnabled: this.settings.modulation_style === "fixed_do",
      makeFrame: (degree, extra = {}) => this._makeFrameForDegree(degree, this._withTranspositionBase(extra)),
    });
  }

  _frameForHistoryIndex(historyIndex) {
    return deriveFrameForHistoryIndex({
      history: this._modulationState.history,
      historyIndex,
      scale: this.tuning.scale,
      referenceDegree: this.settings.reference_degree ?? 0,
      fundamental: this.settings.fundamental,
      strategy: this._modulationState.strategy,
      fixedDoEnabled: this.settings.modulation_style === "fixed_do",
      makeFrame: (degree, extra = {}) => this._makeFrameForDegree(degree, this._withTranspositionBase(extra)),
    });
  }

  _applyModulationStateTransition(nextState, options = {}) {
    const previousCents = Number(this._activeFrame()?.transpositionCents ?? 0);
    this._modulationState = nextState;
    this._refreshCachedModulationIdentity();
    if (options.updateFrame !== false) {
      this._harmonicFrame = this._modulationState.currentFrame ?? this._harmonicFrame;
    }
    // Live Snap's last chord and frame were placed in the old modulation frame.
    const nextCents = Number(this._activeFrame()?.transpositionCents ?? 0);
    if (this.inputRuntime?.incomingSnap && Math.abs(nextCents - previousCents) > 1e-9) forgetSnapContext(this);
    if (options.refreshRuntimeDisplayOffset) {
      this._refreshRuntimeDisplayOffset();
    }
    if (options.redraw === "immediate") {
      this.scheduleImmediateGridRedraw();
    } else if (options.redraw !== false) {
      this.scheduleGridRedraw();
    }
    if (options.syncControllerColors) {
      this._syncControllerColorsForModulation();
    }
    if (options.emit !== false) {
      this._emitModulationState();
    }
  }

  setModulationHistoryIndex = (historyIndex) => {
    if (this._modulationState.mode !== "idle") return false;
    const nextFrame = this._frameForHistoryIndex(historyIndex);
    this._applyModulationStateTransition(
      setModulationHistoryIndex(this._modulationState, historyIndex, nextFrame),
      {
        refreshRuntimeDisplayOffset: true,
        redraw: "immediate",
        syncControllerColors: true,
      },
    );
    return true;
  };

  stepModulationHistory = (delta) => {
    const currentIndex = this._modulationState.historyIndex ?? 0;
    return this.setModulationHistoryIndex(currentIndex + delta);
  };

  setModulationRouteCount = (routeIndex, count) => {
    if (this._modulationState.mode !== "idle") return false;
    const history = Array.isArray(this._modulationState.history)
      ? this._modulationState.history.map((entry) => ({ ...entry }))
      : [];
    if (routeIndex < 0 || routeIndex >= history.length) return false;
    history[routeIndex].count = Number.isFinite(count) ? Math.trunc(count) : 0;
    const nextFrame = this._frameForHistory(history);
    this._applyModulationStateTransition(
      setModulationRouteCount(this._modulationState, routeIndex, count, nextFrame),
      {
        refreshRuntimeDisplayOffset: true,
        redraw: "immediate",
        syncControllerColors: true,
      },
    );
    return true;
  };

  stepModulationRoute = (routeIndex, delta) => {
    const route = this._modulationState.history?.[routeIndex];
    if (!route) return false;
    const currentCount = Number.isFinite(route.count) ? Math.trunc(route.count) : 0;
    return this.setModulationRouteCount(routeIndex, currentCount + delta);
  };

  clearModulationRoute = (routeIndex) => {
    const route = this._modulationState.history?.[routeIndex];
    if (!route || (Number.isFinite(route.count) ? Math.trunc(route.count) : 0) !== 0) return false;
    const history = Array.isArray(this._modulationState.history)
      ? this._modulationState.history
          .filter((_, index) => index !== routeIndex)
          .map((entry) => ({ ...entry }))
      : [];
    const nextFrame = this._frameForHistory(history);
    this._applyModulationStateTransition(
      clearModulationRoute(this._modulationState, routeIndex, nextFrame),
      {
        refreshRuntimeDisplayOffset: true,
        redraw: "immediate",
        syncControllerColors: true,
      },
    );
    return true;
  };

  clearModulationHistory = () => {
    if ((this._modulationState.historyIndex ?? 0) !== 0) return false;
    const homeFrame = this._modulationState.homeFrame ?? this._frameForHistoryIndex(0);
    this._applyModulationStateTransition(clearModulationHistory(this._modulationState, homeFrame), {
      refreshRuntimeDisplayOffset: true,
      redraw: "immediate",
      syncControllerColors: true,
    });
    return true;
  };

  resetModulationRouteCounts = () => {
    if (this._modulationState.mode !== "idle") return false;
    const homeFrame = this._modulationState.homeFrame ?? this._frameForHistoryIndex(0);
    this._applyModulationStateTransition(
      resetModulationRouteCounts(this._modulationState, homeFrame),
      {
        refreshRuntimeDisplayOffset: true,
        redraw: "immediate",
        syncControllerColors: true,
      },
    );
    return true;
  };

  _selectedModulationStrategy() {
    return this.settings.modulation_style === "fixed_do"
      ? "retune_surface_in_place"
      : "retune_surface_to_source";
  }

  _isFixedDoStrategy(strategy = this._modulationState.strategy) {
    return strategy === "retune_surface_in_place";
  }

  _syncModulationStyleFromSettings(options = {}) {
    const strategy = this._selectedModulationStrategy();
    const nextState = {
      ...this._modulationState,
      strategy,
      geometryMode: "moveable_surface",
    };
    this._modulationState = nextState;
    if (this._modulationState.mode !== "idle") return;
    this._applyModulationStateTransition(
      {
        ...this._modulationState,
        currentFrame: this._frameForHistory(this._modulationState.history),
      },
      {
        refreshRuntimeDisplayOffset: true,
        redraw: options.redraw === false ? false : "immediate",
        syncControllerColors: true,
        emit: options.emit === true,
      },
    );
  }

  armModulation = (strategy = this._selectedModulationStrategy()) => {
    const sourceHex = deriveModulationSourceHex(this);
    const sourceDegree = sourceHex ? this._degreeForHex(sourceHex) : null;
    this._modulationState = beginModulation(this._modulationState, {
      currentFrame: this._harmonicFrame,
      sourceHex,
      sourceDegree,
      strategy,
    });
    this._emitModulationState();
    return this._modulationState.mode === "awaiting_target";
  };

  _syncControllerColorsForModulation() {
    syncControllerColorsForModulation(this);
  }

  _syncControllerAutoColors() {
    InputMidiListeners.syncControllerAutoColors.call(this);
  }

  _emitModulationState() {
    if (this.onModulationArmChange)
      this.onModulationArmChange(this._modulationState.mode === "awaiting_target");
    if (this.onModulationStateChange) this.onModulationStateChange(this._modulationState);
  }

  _setAwaitingModulationSource(sourceHex = null, sourceDegree = null, sourceCoords = null) {
    this._modulationState = deriveSetAwaitingModulationSource(
      this,
      sourceHex,
      sourceDegree,
      sourceCoords,
    );
    this._emitModulationState();
  }

  _syncAwaitingModulationSource() {
    this._modulationState = deriveSyncAwaitingModulationSource(this);
    this._emitModulationState();
  }

  _makeFrameForDegree(degree, extra = {}) {
    this._frameGeneration += 1;
    return createKeysFrame({
      id: `frame:${this._frameGeneration}:${degree}`,
      degree,
      referenceDegree: this.settings.reference_degree ?? 0,
      fundamental: this.settings.fundamental,
      strategy: extra.strategy ?? this._modulationState?.strategy ?? "retune_surface_to_source",
      sourceDegree: extra.sourceDegree ?? null,
      targetDegree: extra.targetDegree ?? null,
      transpositionSteps: extra.transpositionSteps ?? 0,
      transpositionCents: extra.transpositionCents ?? 0,
      geometryShiftRSteps: extra.geometryShiftRSteps ?? 0,
      geometryShiftDrSteps: extra.geometryShiftDrSteps ?? 0,
      effectiveFundamental: extra.effectiveFundamental ?? this.settings.fundamental,
    });
  }

  _rebaseFrameFundamental(frame, fundamental = this.settings.fundamental) {
    if (!frame) return frame;
    const effectiveFundamental = fundamental * Math.pow(2, (frame.transpositionCents ?? 0) / 1200);
    if (frame.effectiveFundamental === effectiveFundamental) return frame;
    return {
      ...frame,
      effectiveFundamental,
    };
  }

  _rebaseModulationFrameFundamentals() {
    this._harmonicFrame = this._rebaseFrameFundamental(this._harmonicFrame);
    this._modulationState = {
      ...this._modulationState,
      homeFrame: this._rebaseFrameFundamental(this._modulationState.homeFrame),
      currentFrame: this._rebaseFrameFundamental(this._modulationState.currentFrame),
      oldFrame: this._rebaseFrameFundamental(this._modulationState.oldFrame),
      pendingFrame: this._rebaseFrameFundamental(this._modulationState.pendingFrame),
    };
  }

  _activeFrame() {
    return frameForNewNotes(this._modulationState) ?? this._harmonicFrame;
  }

  _effectiveScaleRuntimeForFrame(frame = this._activeFrame()) {
    const frameId = frame?.id ?? "__default__";
    const effectiveFundamental = frame?.effectiveFundamental ?? this.settings.fundamental;
    const cached = this._effectiveScaleRuntimeCache.get(frameId);
    if (
      cached &&
      cached.previewState === this._tuningPreviewState &&
      cached.scale === this.tuning.scale &&
      cached.equivInterval === this.tuning.equivInterval &&
      cached.degreeIntervals === this.tuning.degreeIntervals &&
      cached.equaveIdentity === this.tuning.equaveInterval &&
      cached.referenceDegree === (this.settings.reference_degree ?? 0) &&
      cached.effectiveFundamental === effectiveFundamental
    ) {
      return cached.runtime;
    }
    const runtime = getEffectiveScaleRuntime(this._previewSource(frame), this._tuningPreviewState);
    this._effectiveScaleRuntimeCache.set(frameId, {
      previewState: this._tuningPreviewState,
      scale: this.tuning.scale,
      equivInterval: this.tuning.equivInterval,
      degreeIntervals: this.tuning.degreeIntervals,
      equaveIdentity: this.tuning.equaveInterval,
      referenceDegree: this.settings.reference_degree ?? 0,
      effectiveFundamental,
      runtime,
    });
    return runtime;
  }

  _refreshCachedModulationIdentity() {
    const history = this._modulationState?.history ?? [];
    const nextKey = modulationHistoryKey(history);
    if (nextKey === this._modulationIdentityKey) return;
    this._modulationIdentityKey = nextKey;
    this._modulationIdentity = deriveModulationIdentityForHistory(history);
  }

  _createNoteContext(
    frame = this._activeFrame(),
    geometryMode = this._modulationState?.geometryMode,
  ) {
    if (!frame) return null;
    this._refreshCachedModulationIdentity();
    const modulationIdentity = this._modulationIdentity;
    return {
      frameId: frame.id ?? null,
      frame,
      geometryMode: geometryMode ?? "moveable_surface",
      transpositionCents: frame.transpositionCents ?? 0,
      effectiveFundamental: frame.effectiveFundamental ?? this.settings.fundamental,
      ratioText: modulationIdentity.ratioText,
      monzo: Array.isArray(modulationIdentity.monzo) ? [...modulationIdentity.monzo] : null,
      displayLabel: null,
    };
  }

  _frameById(frameId) {
    if (!frameId) return null;
    const frames = [
      this._modulationState?.oldFrame,
      this._modulationState?.pendingFrame,
      this._modulationState?.currentFrame,
      this._modulationState?.homeFrame,
      this._harmonicFrame,
    ];
    for (const frame of frames) {
      if (frame?.id === frameId) return frame;
    }
    return null;
  }

  _frameForNoteContext(noteContext) {
    return noteContext?.frame ?? this._frameById(noteContext?.frameId) ?? null;
  }

  _frameForSoundingHex(hex) {
    return (
      this._frameForNoteContext(hex?._noteContext) ??
      this._frameById(hex?._onsetFrameId) ??
      this._activeFrame()
    );
  }

  _geometryModeForSoundingHex(hex) {
    return hex?._noteContext?.geometryMode ?? this._modulationState?.geometryMode;
  }

  _labelSettingsForNoteContext() {
    return this.settings;
  }

  _labelSettingsForSoundingHex(hex) {
    return this._labelSettingsForNoteContext(hex?._noteContext);
  }

  // Sounding notes or their tuning changed: tell active-degree listeners once,
  // after the current burst of changes.
  _notifyLiveNotesChanged() {
    if (this._activeDegreeListeners.size === 0 || this._liveNotesNotifyQueued) return;
    this._liveNotesNotifyQueued = true;
    const schedule =
      typeof queueMicrotask === "function"
        ? queueMicrotask
        : (callback) => Promise.resolve().then(callback);
    schedule(() => {
      this._liveNotesNotifyQueued = false;
      this._notifyActiveDegrees();
    });
  }

  /**
   * The scale degrees of the sounding and sustained notes, ascending.
   */
  getActiveDegrees = () => {
    const degrees = new Set();
    const add = (hex) => {
      const degree = this._degreeForHex(hex);
      if (Number.isFinite(degree)) degrees.add(degree);
    };
    for (const hex of this._allSoundingHexes()) add(hex);
    return [...degrees].sort((a, b) => a - b);
  };

  _notifyActiveDegrees() {
    if (this._activeDegreeListeners.size === 0) return;
    const degrees = this.getActiveDegrees();
    const key = degrees.join(",");
    if (key === this._activeDegreesKey) return;
    this._activeDegreesKey = key;
    for (const listener of this._activeDegreeListeners) listener(degrees);
  }

  /**
   * Calls listener with the active degrees now, then whenever that set
   * changes. Bends, pressure and retunings that keep the set do not notify.
   */
  subscribeActiveDegrees(listener) {
    if (typeof listener !== "function") return () => {};
    const degrees = this.getActiveDegrees();
    // Existing listeners keep the key they were last told about.
    if (this._activeDegreeListeners.size === 0) this._activeDegreesKey = degrees.join(",");
    this._activeDegreeListeners.add(listener);
    listener(degrees);
    return () => {
      this._activeDegreeListeners.delete(listener);
    };
  }

  _frequencyForHex(hex) {
    if (!hex) return null;
    const fundamental =
      hex.fundamental ?? hex._noteContext?.effectiveFundamental ?? this.settings.fundamental;
    const degree0ToReferenceCents = this.tuning.degree0toRef_asArray?.[0] ?? 0;
    if (!Number.isFinite(fundamental) || !Number.isFinite(hex.cents)) return null;
    return fundamental * Math.pow(2, (hex.cents - degree0ToReferenceCents) / 1200);
  }

  getEffectiveFundamental = () => {
    return this._activeFrame()?.effectiveFundamental ?? this.settings.fundamental;
  };

  _labelDegreeFromFrame(reducedNote, frame = this._activeFrame()) {
    return KeysLabels.labelDegreeFromActiveFrame.call(this, reducedNote, frame);
  }

  _scaleCentsLabelForDegree(reducedNote) {
    return KeysLabels.scaleCentsLabelForActiveDegree.call(this, reducedNote);
  }

  getDisplayLabelAtCoords = (coords, options = {}) => {
    return KeysLabels.getDisplayLabelAtCoords.call(this, coords, options);
  };

  getLiveNoteDisplayState = () => {
    const seen = new Set();
    const notes = [];
    const pushSnapshot = (hex, source) => {
      if (!hex?.coords || seen.has(hex)) return;
      seen.add(hex);
      notes.push({
        source,
        coords: { x: hex.coords.x, y: hex.coords.y },
        degree: this._degreeForHex(hex),
        displayLabel: this.getDisplayLabelAtCoords(hex.coords, {
          frame: this._frameForSoundingHex(hex),
          geometryMode: this._geometryModeForSoundingHex(hex),
          settings: this._labelSettingsForSoundingHex(hex),
        }),
        noteContext: hex._noteContext
          ? {
              frameId: hex._noteContext.frameId ?? null,
              frame: hex._noteContext.frame ?? null,
              transpositionCents: hex._noteContext.transpositionCents ?? 0,
              effectiveFundamental:
                hex._noteContext.effectiveFundamental ?? this.settings.fundamental,
              ratioText: hex._noteContext.ratioText ?? null,
              monzo: Array.isArray(hex._noteContext.monzo) ? [...hex._noteContext.monzo] : null,
              geometryMode: hex._noteContext.geometryMode ?? null,
              displayLabel: hex._noteContext.displayLabel ?? null,
            }
          : null,
      });
    };
    for (const hex of this._allActiveHexes()) pushSnapshot(hex, "active");
    for (const [hex] of this.state.sustainedNotes) pushSnapshot(hex, "sustained");
    return notes;
  };

  _emitLiveNoteDisplayState() {
    this._notifyLiveNotesChanged();
    if (!this.onLiveNoteStateChange) return;
    this.onLiveNoteStateChange(this.getLiveNoteDisplayState());
  }

  _degreeForCoords(coords) {
    const [, pressed_interval] = this.hexCoordsToCents(coords);
    return pressed_interval ?? null;
  }

  _degreeForHex(hex) {
    if (!hex?.coords) return null;
    return this._degreeForCoords(hex.coords);
  }

  _coordsForLiveInputAddress(inputAddress) {
    return coordsForLiveInputAddress(this, inputAddress);
  }

  _modulatedControllerCoords(coords, frame = this._activeFrame()) {
    return modulatedControllerCoords(this, coords, frame);
  }

  _refreshRuntimeDisplayOffset() {
    refreshRuntimeDisplayOffset(this);
  }

  _currentControllerAnchorAddress() {
    if (!this.controller) return null;
    if (this.controller.multiChannel) {
      return {
        channel: this.settings.midiin_anchor_channel ?? this.controller.anchorChannelDefault ?? 1,
        note: this.settings.midiin_anchor_note ?? this.controller.anchorDefault ?? 60,
      };
    }
    return {
      channel: 1,
      note: this.settings.midiin_anchor_note ?? this.controller.anchorDefault ?? 60,
    };
  }

  _extractCurrentAnchorSettings() {
    return {
      midiin_anchor_note: this.settings.midiin_anchor_note ?? 60,
      midiin_anchor_channel: this.settings.midiin_anchor_channel ?? 1,
      controller_virtual_anchor_x: Number.isFinite(this.settings.controller_virtual_anchor_x)
        ? this.settings.controller_virtual_anchor_x
        : null,
      controller_virtual_anchor_y: Number.isFinite(this.settings.controller_virtual_anchor_y)
        ? this.settings.controller_virtual_anchor_y
        : null,
    };
  }

  _captureModulationHomeAnchor() {
    this._modulationHomeAnchor = this._extractCurrentAnchorSettings();
  }

  _rawReducedStepsForCoords(coords) {
    const scaleLength = this.tuning.scale.length || 1;
    let distance = coords.x * this.settings.rSteps + coords.y * this.settings.drSteps;
    let reducedSteps = distance % scaleLength;
    if (reducedSteps < 0) reducedSteps += scaleLength;
    return reducedSteps;
  }

  _rawStepsForCoords(coords) {
    return coords.x * this.settings.rSteps + coords.y * this.settings.drSteps;
  }

  _surfaceDeltaFromCoords(sourceCoords, targetCoords) {
    if (!sourceCoords || !targetCoords) return null;
    return new Point(
      Math.trunc(targetCoords.x - sourceCoords.x),
      Math.trunc(targetCoords.y - sourceCoords.y),
    );
  }

  _reduceFixedDoStepDelta(rawStepDelta) {
    const scaleLength = this.tuning.scale.length || 0;
    if (!scaleLength || !Number.isFinite(rawStepDelta)) return Math.trunc(rawStepDelta || 0);
    let reduced = Math.trunc(rawStepDelta % scaleLength);
    if (reduced < 0) reduced += scaleLength;
    const alternate = reduced - scaleLength;
    return Math.abs(alternate) < Math.abs(reduced) ? alternate : reduced;
  }

  _normalizedFixedDoTargetCoords(sourceCoords, targetCoords) {
    if (this.inputRuntime.layoutMode !== "sequential" || !sourceCoords || !targetCoords) {
      return targetCoords;
    }
    const sourceRaw = this._rawStepsForCoords(sourceCoords);
    const targetRaw = this._rawStepsForCoords(targetCoords);
    const reducedDelta = this._reduceFixedDoStepDelta(targetRaw - sourceRaw);
    if (reducedDelta === targetRaw - sourceRaw) return targetCoords;
    return this.coordResolver.coordForSteps(sourceRaw + reducedDelta) ?? targetCoords;
  }

  _routeEquaveOffset(entry) {
    const transpositionDeltaCents = Number(entry?.transpositionDeltaCents);
    const equaveCents = this.tuning.equivInterval ?? 1200;
    if (
      !Number.isFinite(transpositionDeltaCents) ||
      !Number.isFinite(equaveCents) ||
      Math.abs(equaveCents) < 0.000001
    ) {
      return 0;
    }
    const sourceDegree = entry?.sourceDegree ?? null;
    const targetDegree = entry?.targetDegree ?? null;
    if (sourceDegree == null || targetDegree == null) return 0;
    const reducedDeltaCents =
      (this.tuning.scale?.[sourceDegree] ?? 0) - (this.tuning.scale?.[targetDegree] ?? 0);
    return Math.round((reducedDeltaCents - transpositionDeltaCents) / equaveCents);
  }

  _controllerAnchorAddressForSettings(settingsLike = this.settings) {
    if (!this.controller) return null;
    if (this.controller.multiChannel) {
      return {
        channel: settingsLike.midiin_anchor_channel ?? this.controller.anchorChannelDefault ?? 1,
        note: settingsLike.midiin_anchor_note ?? this.controller.anchorDefault ?? 60,
      };
    }
    return {
      channel: 1,
      note: settingsLike.midiin_anchor_note ?? this.controller.anchorDefault ?? 60,
    };
  }

  _buildControllerMapForSettings(settingsLike = this.settings) {
    if (!this.controller || typeof this.controller.buildMap !== "function") return null;

    const isSequential = !!settingsLike.midi_passthrough;
    const useGeometryMap = !isSequential || !this.controller.multiChannel;
    if (!useGeometryMap) return null;

    let anchorNote;
    let anchorChannel;

    if (this.controller.multiChannel) {
      const constraints = this.controller.learnConstraints;
      anchorNote = settingsLike.midiin_anchor_note;
      anchorChannel = settingsLike.midiin_anchor_channel;

      if (!this.controller.supportsVirtualAnchor && constraints?.noteRange) {
        const { min, max } = constraints.noteRange;
        if (anchorNote == null || anchorNote < min || anchorNote > max) {
          anchorNote = this.controller.anchorDefault ?? 26;
        }
      }
      if (!this.controller.supportsVirtualAnchor && constraints?.channelRange) {
        const { min, max } = constraints.channelRange;
        if (anchorChannel == null || anchorChannel < min || anchorChannel > max) {
          anchorChannel = this.controller.anchorChannelDefault ?? 3;
        }
      }
    } else {
      anchorNote = settingsLike.midiin_anchor_note ?? this.controller.anchorDefault ?? 60;
      anchorChannel = 1;
    }

    const rawOffsets = this.controller.multiChannel
      ? this.controller.buildMap(anchorNote, anchorChannel, this.controller.defaultCols)
      : this.controller.buildMap(
          anchorNote,
          anchorChannel,
          settingsLike.rSteps,
          settingsLike.drSteps,
          settingsLike.midi_passthrough || this.inputRuntime?.target === "scale"
            ? 90
            : settingsLike.exquis_orientation,
        );
    const anchorAddress = this._controllerAnchorAddressForSettings(settingsLike);
    const virtualAnchorCoords =
      Number.isFinite(settingsLike.controller_virtual_anchor_x) &&
      Number.isFinite(settingsLike.controller_virtual_anchor_y)
        ? new Point(
            settingsLike.controller_virtual_anchor_x,
            settingsLike.controller_virtual_anchor_y,
          )
        : null;
    const actualAnchorCoords = anchorAddress
      ? (rawOffsets.get(`${anchorAddress.channel}.${anchorAddress.note}`) ?? null)
      : null;
    const virtualDx =
      virtualAnchorCoords && actualAnchorCoords ? virtualAnchorCoords.x - actualAnchorCoords.x : 0;
    const virtualDy =
      virtualAnchorCoords && actualAnchorCoords ? virtualAnchorCoords.y - actualAnchorCoords.y : 0;
    const ox = settingsLike.centerHexOffset.x;
    const oy = settingsLike.centerHexOffset.y;
    const controllerMap = new Map();
    for (const [key, { x, y }] of rawOffsets) {
      controllerMap.set(key, new Point(x + virtualDx + ox, y + virtualDy + oy));
    }
    return controllerMap;
  }

  _controllerAnchorCoordsForSettings(controllerMap, settingsLike = this.settings) {
    if (!controllerMap || !this.controller) return null;
    if (
      Number.isFinite(settingsLike.controller_virtual_anchor_x) &&
      Number.isFinite(settingsLike.controller_virtual_anchor_y)
    ) {
      return new Point(
        settingsLike.controller_virtual_anchor_x,
        settingsLike.controller_virtual_anchor_y,
      );
    }
    const anchorAddress = this._controllerAnchorAddressForSettings(settingsLike);
    const anchorCoords = controllerMap.get(`${anchorAddress.channel}.${anchorAddress.note}`);
    if (anchorCoords) return anchorCoords;
    if (this.controller.supportsVirtualAnchor) {
      return new Point(settingsLike.centerHexOffset.x, settingsLike.centerHexOffset.y);
    }
    return null;
  }

  _virtualAnchorSettingsForSurfaceDelta(anchorSettings, surfaceDelta) {
    if (!this.controller || typeof this.controller.translateVirtualAnchor !== "function")
      return null;
    const anchorAddress = this._controllerAnchorAddressForSettings({
      ...this.settings,
      ...anchorSettings,
    });
    if (!anchorAddress) return null;
    const nextAddress = this.controller.translateVirtualAnchor(
      anchorAddress.note,
      anchorAddress.channel,
      surfaceDelta,
    );
    if (!nextAddress) return null;
    return this._anchorSettingsForControllerAddress(
      anchorSettings,
      nextAddress.channel,
      nextAddress.note,
    );
  }

  _findNearestControllerCoordsForDegree(controllerMap, degree, anchorCoords) {
    let best = null;
    let bestDist = Infinity;
    for (const coords of controllerMap.values()) {
      if (this._rawReducedStepsForCoords(coords) !== degree) continue;
      const dx = coords.x - anchorCoords.x;
      const dy = coords.y - anchorCoords.y;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = coords;
      }
    }
    return best;
  }

  _findNearestControllerCoordsForRawStep(controllerMap, rawStep, referenceCoords) {
    let best = null;
    let bestDist = Infinity;
    for (const coords of controllerMap.values()) {
      if (this._rawStepsForCoords(coords) !== rawStep) continue;
      const dx = coords.x - referenceCoords.x;
      const dy = coords.y - referenceCoords.y;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = coords;
      }
    }
    return best;
  }

  _coordForRawStepNearReference(rawStep, referenceCoords) {
    const previousLastMidiCoords = this.coordResolver.lastMidiCoords;
    try {
      this.coordResolver.lastMidiCoords = this.hexCoordsToScreen(referenceCoords);
      return this.coordResolver.coordForSteps(rawStep);
    } finally {
      this.coordResolver.lastMidiCoords = previousLastMidiCoords;
    }
  }

  _anchorSettingsForControllerAddress(anchorSettings, channel, note) {
    const next = {
      ...anchorSettings,
      midiin_anchor_note: note,
      midiin_anchor_channel: channel,
      controller_virtual_anchor_x: null,
      controller_virtual_anchor_y: null,
    };
    return next;
  }

  _anchorUpdateForSurfaceDelta(surfaceDelta, anchorSettings) {
    if (!surfaceDelta) return anchorSettings;
    const dx = Number(surfaceDelta.x);
    const dy = Number(surfaceDelta.y);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) {
      return anchorSettings;
    }

    if (this.inputRuntime.layoutMode !== "sequential") {
      const controllerMap = this._buildControllerMapForSettings({
        ...this.settings,
        ...anchorSettings,
      });
      if (controllerMap && this.controller) {
        const virtualUpdate = this._virtualAnchorSettingsForSurfaceDelta(anchorSettings, {
          x: dx,
          y: dy,
        });
        if (this.controller.id === "lumatone" && virtualUpdate) return virtualUpdate;
        const anchorCoords = this._controllerAnchorCoordsForSettings(controllerMap, {
          ...this.settings,
          ...anchorSettings,
        });
        if (anchorCoords) {
          const desiredAnchorCoords = new Point(anchorCoords.x - dx, anchorCoords.y - dy);
          for (const [key, coords] of controllerMap.entries()) {
            if (!coords.equals(desiredAnchorCoords)) continue;
            const [channelText, noteText] = key.split(".");
            return this._anchorSettingsForControllerAddress(
              anchorSettings,
              parseInt(channelText, 10),
              parseInt(noteText, 10),
            );
          }
          if (virtualUpdate) return virtualUpdate;
          return {
            ...anchorSettings,
            controller_virtual_anchor_x: desiredAnchorCoords.x,
            controller_virtual_anchor_y: desiredAnchorCoords.y,
          };
        }
      }
    }

    const rawStepDelta = dx * this.settings.rSteps + dy * this.settings.drSteps;
    return {
      ...anchorSettings,
      midiin_anchor_note: (anchorSettings.midiin_anchor_note ?? 60) - rawStepDelta,
      midiin_anchor_channel: anchorSettings.midiin_anchor_channel ?? 1,
    };
  }

  _legacyAnchorUpdateForReplayRoute(entry, anchorSettings, direction = 1) {
    const equaveOffset = this._routeEquaveOffset(entry);
    const scaleLength = this.tuning.scale.length || 1;
    const sourceDegree = direction >= 0 ? entry?.sourceDegree : entry?.targetDegree;
    const targetDegree =
      direction >= 0
        ? (entry?.targetDegree ?? 0) + equaveOffset * scaleLength
        : (entry?.sourceDegree ?? 0) - equaveOffset * scaleLength;
    if (sourceDegree == null || targetDegree == null) return anchorSettings;
    const stepDelta = sourceDegree - targetDegree;

    if (this.inputRuntime.layoutMode !== "sequential") {
      const controllerMap = this._buildControllerMapForSettings({
        ...this.settings,
        ...anchorSettings,
      });
      if (controllerMap && this.controller) {
        const anchorCoords = this._controllerAnchorCoordsForSettings(controllerMap, {
          ...this.settings,
          ...anchorSettings,
        });
        const sourceCoords = anchorCoords
          ? this._findNearestControllerCoordsForDegree(
              controllerMap,
              ((sourceDegree % scaleLength) + scaleLength) % scaleLength,
              anchorCoords,
            )
          : null;
        if (anchorCoords && sourceCoords) {
          const sourceRaw = this._rawStepsForCoords(sourceCoords);
          const targetRaw = sourceRaw + stepDelta;
          const targetCoords = this._coordForRawStepNearReference(targetRaw, sourceCoords);
          if (!targetCoords) return anchorSettings;
          const desiredAnchorCoords = new Point(
            anchorCoords.x + sourceCoords.x - targetCoords.x,
            anchorCoords.y + sourceCoords.y - targetCoords.y,
          );
          for (const [key, coords] of controllerMap.entries()) {
            if (!coords.equals(desiredAnchorCoords)) continue;
            const [channelText, noteText] = key.split(".");
            return this._anchorSettingsForControllerAddress(
              anchorSettings,
              parseInt(channelText, 10),
              parseInt(noteText, 10),
            );
          }
          const surfaceDelta = new Point(
            targetCoords.x - sourceCoords.x,
            targetCoords.y - sourceCoords.y,
          );
          const virtualUpdate = this._virtualAnchorSettingsForSurfaceDelta(
            anchorSettings,
            surfaceDelta,
          );
          if (virtualUpdate) return virtualUpdate;
        }
      }
    }

    return {
      ...anchorSettings,
      midiin_anchor_note: (anchorSettings.midiin_anchor_note ?? 60) + stepDelta,
      midiin_anchor_channel: anchorSettings.midiin_anchor_channel ?? 1,
    };
  }

  _anchorUpdateForReplayRoute(entry, anchorSettings, direction = 1) {
    const dx = Number(entry?.surfaceDeltaX);
    const dy = Number(entry?.surfaceDeltaY);
    if (Number.isFinite(dx) && Number.isFinite(dy)) {
      const signedDelta = new Point(
        direction >= 0 ? Math.trunc(dx) : -Math.trunc(dx),
        direction >= 0 ? Math.trunc(dy) : -Math.trunc(dy),
      );
      return this._anchorUpdateForSurfaceDelta(signedDelta, anchorSettings);
    }
    return this._legacyAnchorUpdateForReplayRoute(entry, anchorSettings, direction);
  }

  _anchorSettingsFromHistory(history = this._modulationState.history ?? []) {
    const base = { ...(this._modulationHomeAnchor ?? this._extractCurrentAnchorSettings()) };
    if (this.settings.modulation_style !== "fixed_do") return base;

    let next = { ...base };
    for (const entry of Array.isArray(history) ? history : []) {
      const count = Number.isFinite(entry?.count) ? Math.trunc(entry.count) : 0;
      if (count > 0) {
        for (let index = 0; index < count; index += 1) {
          next = this._anchorUpdateForReplayRoute(entry, next, 1);
        }
      } else if (count < 0) {
        for (let index = 0; index < Math.abs(count); index += 1) {
          next = this._anchorUpdateForReplayRoute(entry, next, -1);
        }
      }
    }
    return next;
  }

  _applyAnchorSettingsUpdate(update, options = {}) {
    if (!update) return;
    Object.assign(this.settings, update);
    this.updateInputRuntime(this.inputRuntime, update);
    this._repositionLiveHexesAfterAnchorRewrite();
    if (this._hasSoundingNotes()) this.scheduleImmediateGridRedraw();
    if (options.persist !== false && this.onControllerAnchorRewrite) {
      const emittedUpdate = { ...update };
      if (emittedUpdate.controller_virtual_anchor_x == null) {
        delete emittedUpdate.controller_virtual_anchor_x;
      }
      if (emittedUpdate.controller_virtual_anchor_y == null) {
        delete emittedUpdate.controller_virtual_anchor_y;
      }
      this.onControllerAnchorRewrite(emittedUpdate, {
        controller: this.controller ?? null,
        runtimeOnly: options.runtimeOnly === true,
      });
    }
  }

  _applyAnchorFromModulationHistory(history = this._modulationState.history ?? [], options = {}) {
    this._applyAnchorSettingsUpdate(this._anchorSettingsFromHistory(history), options);
  }

  _deriveFixedDoAnchorRewrite(surfaceDelta) {
    if (!surfaceDelta) return null;
    const update = this._anchorUpdateForSurfaceDelta(
      surfaceDelta,
      this._extractCurrentAnchorSettings(),
    );
    if (!update) return null;
    return { update, controller: this.controller ?? null };
  }

  _repositionLiveHexesAfterAnchorRewrite() {
    const liveHexes = new Set([
      ...this._allActiveHexes(),
      ...this.state.sustainedNotes.map(([hex]) => hex),
    ]);
    for (const hex of liveHexes) {
      const nextCoords = this._coordsForLiveInputAddress(hex?._liveInputAddress);
      if (!nextCoords || !hex?.coords || hex.coords.equals(nextCoords)) continue;
      hex.coords = nextCoords;
      this.coordResolver.rememberCoordsForInputAddress(hex?._liveInputAddress, nextCoords);
    }
  }

  _applyFixedDoAnchorRewrite(anchorRewrite) {
    if (!anchorRewrite?.update) return;
    this._applyAnchorSettingsUpdate(anchorRewrite.update, { persist: true, runtimeOnly: true });
  }

  _commitPendingModulationTarget(coords) {
    const decision = derivePendingModulationCommit(this, coords);
    if (decision.type === "noop") return { suppressNoteOn: false };
    if (decision.type === "rearm_source") {
      this._setAwaitingModulationSource(null, decision.targetDegree, coords);
      return { suppressNoteOn: false };
    }
    if (decision.type === "cancel") {
      this._applyModulationStateTransition(decision.nextState, {
        updateFrame: false,
        refreshRuntimeDisplayOffset: false,
        redraw: "deferred",
        syncControllerColors: false,
      });
      return { suppressNoteOn: false };
    }
    this._applyModulationStateTransition(
      commitModulationTarget(this._modulationState, {
        targetDegree: decision.targetDegree,
        pendingFrame: decision.pendingFrame,
        deltaRSteps: decision.geometryDelta?.deltaRSteps,
        deltaDrSteps: decision.geometryDelta?.deltaDrSteps,
        transpositionDeltaCents: decision.transpositionDeltaCents,
        transpositionRatioText: ratioTextForModulationDelta(
          this.tuning,
          this._modulationState.sourceDegree,
          decision.targetDegree,
          decision.transpositionDeltaCents,
        ),
        sourceStillSounding: decision.sourceStillSounding,
        articulation: decision.isFixedDo ? "reanchor_hold_source" : undefined,
      }),
      {
        refreshRuntimeDisplayOffset: true,
        redraw: "deferred",
        syncControllerColors: true,
      },
    );
    return { suppressNoteOn: decision.suppressNoteOn };
  }

  _isHexStillSounding(targetHex) {
    if (!targetHex?.coords) return false;
    for (const hex of this._allActiveHexes()) {
      if (hex.coords.equals(targetHex.coords)) return true;
    }
    return this.state.sustainedNotes.some(([hex]) => hex.coords.equals(targetHex.coords));
  }

  _isHexActivelyHeld(targetHex) {
    if (!targetHex) return false;
    for (const hex of this._allActiveHexes()) {
      if (hex === targetHex) return true;
    }
    return false;
  }

  _maybeTakeOverModulationTarget(coords, cents, cents_prev, cents_next) {
    return LiveHexRuntime.maybeTakeOverModulationTarget(
      this,
      coords,
      cents,
      cents_prev,
      cents_next,
    );
  }

  // Expression routing and modulation settlement helpers.
  _applyPolyAftertouch(hex, value, value14 = null) {
    return InputExpressionRuntime.applyPolyAftertouch.call(this, hex, value, value14);
  }

  _applyTimbreCC74(hex, value, value14 = null) {
    return InputExpressionRuntime.applyTimbreCC74.call(this, hex, value, value14);
  }

  _normalizePitchBend14(value) {
    return InputExpressionRuntime.normalizePitchBend14.call(this, value);
  }

  _applyMpePitchBend(entry, channel, value14, value21 = null) {
    return InputExpressionRuntime.applyMpePitchBend.call(this, entry, channel, value14, value21);
  }

  _activeHexesForInputChannel(channel) {
    return InputExpressionRuntime.activeHexesForInputChannel.call(this, channel);
  }

  _currentWheelPitchStateForHex(hex) {
    return InputExpressionRuntime.currentWheelPitchStateForHex.call(this, hex);
  }

  _syncTransferredWheelBend(hex) {
    return InputExpressionRuntime.syncTransferredWheelBend.call(this, hex);
  }

  _syncTransferredWheelBends() {
    return InputExpressionRuntime.syncTransferredWheelBends.call(this);
  }

  _hasLegacyFrameNotes() {
    return hasLegacyFrameNotes(this._modulationState, this._settlementNotesSnapshot());
  }

  _settlementNotesSnapshot() {
    return normalizeSettlementNotes([...this._allActiveHexes()], this.state.sustainedNotes);
  }

  _maybeSettleModulation() {
    const settlement = evaluateSettlement(this._modulationState, this._settlementNotesSnapshot());
    if (!settlement.canSettle) return;
    this._applyModulationStateTransition(
      settleModulationIfPossible(this._modulationState, {
        hasLegacyNotes: settlement.hasLegacyNotes,
      }),
      {
        refreshRuntimeDisplayOffset: false,
        redraw: "deferred",
        syncControllerColors: false,
      },
    );
  }

  _settleModulationAfterActiveRelease() {
    const release = classifyReleaseForSettlement(this._modulationState, {
      suppressed: false,
      notes: this._settlementNotesSnapshot(),
    });
    if (!release.shouldRetrySettlement) return;
    this._maybeSettleModulation();
  }

  previewDegree0 = (deltaCents) => {
    this.updateScaleDegree(0, deltaCents);
  };

  /**
   * Drop a degree's unsaved preview, as when its editor goes away, and retune
   * its sounding and sustained notes. Uses this keyboard's own committed
   * value, so it cannot undo a save the keyboard was rebuilt with.
   */
  cancelDegreePreview = (degree) => {
    if (!getDegreePreview(this._tuningPreviewState, degree)) return;
    const committed = this.tuning.scale?.[degree];
    if (committed === undefined) {
      this._tuningPreviewState = clearDegreePreview(this._tuningPreviewState, degree);
      return;
    }
    this.updateScaleDegree(degree, committed);
  };

  // Imperatively update the Reference Frequency without rebuilding Keys.
  // Rebuilds mts_tuning_map, retuning all sounding/sustained notes,
  // and re-sends the tuning map to any active MTS/Direct output.
  // Shift all pitches by ±1 equave without rebuilding Keys.
  // Degree labels and geometry stay fixed. Only Spectrum hue can change.
  shiftOctave = (dir, deferred = false) => {
    this.settings.octave_offset = (this.settings.octave_offset || 0) + dir;
    const isStaticMtsBulk =
      this.settings.output_mts_bulk && this.settings.mts_bulk_mode === "static";
    const isStaticMtsBulkDeferred = deferred && isStaticMtsBulk;

    // In deferred mode, sounding notes keep their current pitch — the shift
    // only applies to the next new note. If there are no sounding notes,
    // deferred and immediate are equivalent.
    const hasSoundingNotes = this._hasSoundingNotes();
    const skipRetune = deferred && hasSoundingNotes;
    if (isStaticMtsBulk) {
      this._deferredBulkMapRefresh = false;
      this._staticDeferredBulkActive = false;
    } else {
      this._staticDeferredBulkActive = isStaticMtsBulkDeferred && hasSoundingNotes;
      this._deferredBulkMapRefresh = skipRetune && this._hasDeferredBulkTargets();
    }

    if (!skipRetune) {
      // Retune all sounding and sustained notes immediately
      for (const hex of this._allActiveHexes()) {
        const newCents = (hex._baseCents ?? hex.cents) + dir * this.tuning.equivInterval;
        if ("fundamental" in hex) hex.fundamental = this.settings.fundamental;
        if (hex.retune) hex.retune(newCents);
        hex._baseCents = newCents;
      }
      for (const [hex] of this.state.sustainedNotes) {
        const newCents = (hex._baseCents ?? hex.cents) + dir * this.tuning.equivInterval;
        if ("fundamental" in hex) hex.fundamental = this.settings.fundamental;
        if (hex.retune) hex.retune(newCents);
        hex._baseCents = newCents;
      }
      if (this._wheelBaseCents !== null) {
        this._wheelBaseCents += dir * this.tuning.equivInterval;
      }
    }

    // Always rebuild the in-memory MTS map so new notes use the new offset.
    // Each MidiHex.noteOn() sends its own single-note real-time sysex, so
    // new notes are individually retuned at trigger time regardless.
    const bulkDumpName = resolveBulkDumpName(
      this.settings.mts_bulk_tuning_map_name,
      this.settings.short_description,
      this.settings.name,
    );
    this.mts_tuning_map = mtsTuningMap(
      127,
      this.settings.device_id,
      this.settings.tuning_map_number,
      computeNaturalAnchor(
        this.settings.fundamental,
        this.tuning.degree0toRef_asArray[0],
        this.tuning.scale,
        this.tuning.equivInterval,
        this.settings.center_degree,
      ),
      this.tuning.scale,
      bulkDumpName,
      this.tuning.equivInterval,
      this.settings.fundamental,
      this.tuning.degree0toRef_asArray,
      this.settings.octave_offset || 0,
    );
    if (this._deferredBulkMapTimer != null) {
      clearTimeout(this._deferredBulkMapTimer);
      this._deferredBulkMapTimer = null;
    }
    if (isStaticMtsBulk) {
      this._sendBulkDumpOctaveRefresh(deferred && hasSoundingNotes, false);
    } else if (!skipRetune) {
      this._deferredBulkMapRefresh = false;
      this._staticDeferredBulkActive = false;
      this._sendBulkDumpOctaveRefresh(hasSoundingNotes || this._hasRecentReleasedBulkTargets());
    } else {
      this._sendBulkDumpOctaveRefresh(
        !this._staticDeferredBulkActive,
        !this._staticDeferredBulkActive,
      );
    }
    this._refreshOctaveDisplay(dir);
  };

  _refreshOctaveDisplay(shift) {
    // Snap matches absolute pitches even when the grid colours repeat.
    if (shift) this._snapshotHighlights?.invalidate();
    // Spectrum hue repeats every 1200 cents, including in non-octave tunings.
    if (this.settings.spectrum_colors && (shift * this.tuning.equivInterval) % 1200 !== 0)
      this.scheduleGridRedraw();
  }

  // Reset octave offset to 0 without any retune arithmetic.
  // Called on synth rebuild, PANIC, and structural changes — contexts where
  // all notes are already dead so retuning held notes is neither needed nor safe.
  resetOctave = () => {
    const previous = this.settings.octave_offset || 0;
    this.settings.octave_offset = 0;
    this._refreshOctaveDisplay(-previous);
  };

  updateFundamental = (newFundamental) => {
    // After a Commit in place, home keeps the outputs' fundamental and the
    // modulation as its transposition. A new Reference Frequency (the
    // outputs now follow the tuning's) folds that transposition back in,
    // except whole equaves the central degree left out (Fixed Do).
    const committed = this._committedFundamental;
    if (committed > 0 && newFundamental !== this.settings.fundamental) {
      this._committedFundamental = null;
      const fold = 1200 * Math.log2(committed / this.settings.fundamental);
      this._shiftHome(-fold);
    }
    this._setFundamental(newFundamental);
  };

  /**
   * A frame's options with the base transposition a Commit in place left
   * (this._transpositionBase, cents): history frames start from it.
   */
  _withTranspositionBase(extra = {}) {
    const base = this._transpositionBase ?? 0;
    if (!base) return extra;
    const cents = (extra.transpositionCents ?? 0) + base;
    return {
      ...extra,
      transpositionCents: cents,
      effectiveFundamental: this.settings.fundamental * Math.pow(2, cents / 1200),
    };
  }

  /** Move home, every history frame, and each sounding note's frame by `cents`. */
  _shiftHome(cents) {
    if (!Number.isFinite(cents) || !cents) return;
    const equave = this.tuning.equaveCents ?? this.tuning.equivInterval ?? 1200;
    let base = (this._transpositionBase ?? 0) + cents;
    const equaves = Math.round(base / equave);
    if (Math.abs(base - equaves * equave) < 1e-6) base = equaves * equave;
    this._transpositionBase = base;
    for (const hex of this._allSoundingHexes()) {
      const frame = this._frameForSoundingHex(hex);
      if (frame) this._setSoundingFrame(hex, Number(frame.transpositionCents ?? 0) + cents, frame);
    }
    const shift = frame => frame ? {
      ...frame,
      transpositionCents: Number(frame.transpositionCents ?? 0) + cents,
      effectiveFundamental: this.settings.fundamental * Math.pow(2, (Number(frame.transpositionCents ?? 0) + cents) / 1200),
    } : frame;
    this._harmonicFrame = shift(this._harmonicFrame);
    this._modulationState = {
      ...this._modulationState,
      homeFrame: shift(this._modulationState.homeFrame),
      currentFrame: shift(this._modulationState.currentFrame),
      oldFrame: shift(this._modulationState.oldFrame),
      pendingFrame: shift(this._modulationState.pendingFrame),
    };
  }

  /** A sounding note's own frame, at `cents` of transposition. */
  _setSoundingFrame(hex, cents, frame = this._frameForSoundingHex(hex)) {
    const rebased = {
      ...frame,
      id: `${frame?.id ?? "frame"}:home`,
      transpositionCents: cents,
      effectiveFundamental: this.settings.fundamental * Math.pow(2, cents / 1200),
    };
    hex._noteContext = {
      ...(hex._noteContext ?? {}),
      frame: rebased,
      frameId: rebased.id,
      transpositionCents: cents,
      effectiveFundamental: rebased.effectiveFundamental,
    };
  }

  /**
   * Commit (MODULATION HISTORY palette) in place: the current modulation
   * becomes home, and nothing heard or seen changes. Every key keeps its
   * place, pitch, and label; the outputs, and each sounding note, are left
   * alone. The fundamental stays the one the outputs have: home takes the
   * current frame's transposition, the screen shift stays as the base
   * offset, and the history keeps its routes at count 0. `fundamental`: the
   * committed tuning's (commitModulationHistoryToPreset), which the next
   * Reference Frequency change starts from (updateFundamental).
   */
  commitModulationInPlace = ({ fundamental, history = [] } = {}) => {
    if (this._modulationState.mode !== "idle" || !(fundamental > 0)) return false;
    const transposition = Number(this._activeFrame()?.transpositionCents ?? 0);
    // Each sounding note keeps the frame it sounds in.
    for (const hex of this._allSoundingHexes()) {
      const frame = this._frameForSoundingHex(hex);
      if (frame) this._setSoundingFrame(hex, Number(frame.transpositionCents ?? 0), frame);
    }
    this._transpositionBase = transposition;
    this._committedFundamental = fundamental;
    // Fixed Do's screen shift stays: it is part of the new home's layout.
    this._displayOffsetBase = {
      x: this.settings.runtime_display_offset_x ?? 0,
      y: this.settings.runtime_display_offset_y ?? 0,
    };
    this._captureModulationHomeAnchor();
    const homeFrame = this._makeFrameForDegree(this.settings.reference_degree ?? 0, this._withTranspositionBase());
    this._lastPlayedDegree = this.settings.reference_degree ?? 0;
    this._applyModulationStateTransition(
      createModulationState({
        homeFrame,
        currentFrame: homeFrame,
        history: normalizeModulationHistory(history, { zeroCounts: true }),
        strategy: this._modulationState.strategy,
        geometryMode: this._modulationState.geometryMode,
      }),
      { refreshRuntimeDisplayOffset: true, redraw: "immediate", syncControllerColors: true },
    );
    return true;
  };

  _setFundamental(newFundamental) {
    this.settings.fundamental = newFundamental;
    // The Scale panel drops every unsaved preview when the fundamental changes;
    // drop them here too, so the retune below is the only one held notes get.
    this._tuningPreviewState = clearAllTuningPreviews(this._tuningPreviewState);
    this._snapshotHighlights?.invalidate();
    this._rebaseModulationFrameFundamentals();
    const bendOnly = !!this.inputRuntime.mpeInput;
    // Rebuild MTS tuning map with new fundamental
    this.mts_tuning_map = mtsTuningMap(
      127,
      this.settings.device_id,
      this.settings.tuning_map_number,
      computeNaturalAnchor(
        this.settings.fundamental,
        this.tuning.degree0toRef_asArray[0],
        this.tuning.scale,
        this.tuning.equivInterval,
        this.settings.center_degree,
      ),
      this.tuning.scale,
      this.settings.name,
      this.tuning.equivInterval,
      newFundamental,
      this.tuning.degree0toRef_asArray,
      this.settings.octave_offset || 0,
    );
    // Update fundamental on all sounding/sustained hex objects, then retune.
    // Both MidiHex and ActiveHex store this.fundamental at construction;
    // we patch it directly so retune() uses the new value.
    const allHexes = [...this._allSoundingHexes()];
    for (const hex of allHexes) {
      if ("fundamental" in hex) hex.fundamental = newFundamental;
      const [trueCents] = this._liveCentsForHex(hex, false);
      this._queueRetuneGlide(hex, trueCents, bendOnly);
    }
    this._refreshSoundingHexNeighbors();
    this._kickRetuneGlides();
    // Re-send tuning map if auto-send is enabled for the relevant output
    if (this.settings.output_mts && this.midiout_data && this.settings.sysex_auto)
      this.mtsSendMap();
    if (
      this.settings.output_mts_bulk &&
      this.settings.mts_bulk_mode === "static" &&
      this.settings.mts_bulk_sysex_auto &&
      this.settings.mts_bulk_device &&
      this.settings.mts_bulk_device !== "OFF"
    ) {
      const directOut = WebMidi.getOutputById(this.settings.mts_bulk_device);
      if (directOut) this.mtsSendMap(directOut);
    }
    this._emitModulationState();
  }

  _fundamentalSnapshot = null;
  _fundamentalPreviewSnapshot = null;
  _tuningPreviewState = createTuningPreviewState();

  snapshotForFundamentalPreview = () => {
    // Fundamental preview now derives from a transient runtime delta rather than
    // capturing per-hex snapshots. The method remains for API compatibility.
  };

  previewFundamental = (deltaCents, clearSnapshot = false) => {
    this._tuningPreviewState = clearSnapshot
      ? clearFundamentalPreview(this._tuningPreviewState)
      : setFundamentalPreview(this._tuningPreviewState, deltaCents);
    const bendOnly = !!this.inputRuntime.mpeInput;
    const applyTo = (hex) => {
      const [baseCents] = this._liveCentsForHex(hex, true);
      this._queueRetuneGlide(hex, baseCents, bendOnly);
    };
    for (const hex of this._allSoundingHexes()) applyTo(hex);
    this._refreshSoundingHexNeighbors();
    this._kickRetuneGlides();
    if (clearSnapshot) {
      this._fundamentalSnapshot = null;
      this._fundamentalPreviewSnapshot = null;
    }
  };

  /**
   * Called by TuneCell on pointer-down/up so Shift-sustain keyup guard
   * knows a sidebar drag is in progress and won't drop the sustain.
   */
  setTuneDragging = (active) => {
    return KeysBrowserInput.setTuneDragging.call(this, active);
  };

  /**
   * Imperatively update colors and redraw without reconstructing the Keys instance.
   * Picker previews use the RAF-batched display-only path; committed updates also
   * flow through the normal controller-colour synchronization path.
   */
  cancelColorPreview = (degree) => KeysControllerLeds.cancelColorPreview.call(this, degree);

  updateColors = (colors, options = {}) => {
    return KeysControllerLeds.updateColors.call(this, colors, options);
  };

  /**
   * Imperatively update label display settings without reconstructing Keys.
   * Replaces the label flags and name arrays in this.settings, then redraws.
   * Called from Keyboard wrapper when key_labels or related fields change.
   */
  updateLabels = (labels) => {
    return KeysLabels.updateLabels.call(this, labels);
  };

  /**
   * Keep Enter snapshot capture connected to the latest App callback.
   * The Keys instance survives sequence loads, while that callback closes over
   * sequence-local preferences such as automatic bar creation.
   */
  updateTakeSnapshotHandler = (handler) => {
    this.onTakeSnapshot = typeof handler === "function" ? handler : null;
  };

  rejoinRecoveredAudio = (backends) => {
    const recovered = (this.synth?.childSynths?.() ?? []).filter(child =>
      !child.isOutputPaused?.() && backends.includes(child.audioBackend ??
        (child.family === "sample" ? "samples" : null)));
    const held = new Set([
      ...(this._allActiveHexes?.() ?? []),
      ...(this.state?.sustainedNotes?.map(([hex]) => hex) ?? []),
    ]);
    const timestamp = performance.now() + 20;
    withOutputTransaction(() => {
      for (const hex of held) if (hex && !hex.release)
        hex.rejoinRecoveredSynths?.(recovered, timestamp);
    });
  };

  updateLiveOutputState = (nextSettings, synth, patchTransition, patch) => {
    if (nextSettings) Object.assign(this.settings, nextSettings);
    // Live output/runtime architecture update only. This is the boundary used
    // for output-family toggles and routing changes that should not reconstruct
    // Keys. Fine-grained runtime transport controls such as sustain, OCT,
    // modulation actions, or imperative volume changes should stay on their own
    // dedicated live paths instead of being funneled through this method.
    if (synth && (synth !== this.synth || patchTransition)) {
      const nextChildSynths = synth.childSynths?.();
      if (Array.isArray(nextChildSynths)) {
        const previousChildren = new Set(this.synth?.childSynths?.() ?? []);
        const controllerState = this._getControllerState();
        const wheel = controllerState.ccValues?.[1];
        // Seed only joining engines, before any held note is constructed or
        // attacked. Replaying a zone update to retained engines would overwrite
        // their per-note/snapshot expression during unrelated graph changes.
        for (const child of nextChildSynths) {
          if (previousChildren.has(child)) continue;
          child.rememberControllerState?.(controllerState);
          child.applyControllerState?.(controllerState, {
            eaganModwheelBrightness: !!this.settings.mpe_eagan_modwheel_brightness,
          });
          if (Number.isFinite(wheel)) child.applyZoneModwheel?.(wheel);
        }
        const activeHexes = new Set([
          ...(this._allActiveHexes?.() ?? []),
          ...(this.state?.sustainedNotes?.map(([hex]) => hex) ?? []),
          ...(this._snapshotHexes ?? []),
          ...((this._soundingSnapshotHexes instanceof Set && this._soundingSnapshotHexes) || []),
        ]);
        const timestamp =
          typeof globalThis.performance?.now === "function"
            ? globalThis.performance.now() + (patchTransition === "rearticulate" ? 0 : 20)
            : undefined;
        // Joining an output is one chord handover, not a run of solo attacks.
        // Mono resolves its recency stack once, after every held voice joins.
        withOutputTransaction(() => {
          for (const hex of activeHexes) {
            if (!hex || hex.release === true) continue;
            if (patchTransition) hex.reconcileSynths?.(nextChildSynths, timestamp, patchTransition, patch);
            else hex.reconcileSynths?.(nextChildSynths, timestamp);
          }
        });
      }
      this.synth = synth;
    }
    if (
      this.settings.output_mts &&
      this.settings.midi_device !== "OFF" &&
      this.settings.midi_channel >= 0
    ) {
      try {
        this.midiout_data = WebMidi.getOutputById(this.settings.midi_device);
      } catch {
        this.midiout_data = null;
      }
    } else {
      this.midiout_data = null;
    }
    this._pushControllerStateToSynth();
  };

  updateInputRuntime = (nextRuntime, nextSettings = null) => {
    const previousBendBypass = !!this.inputRuntime.bypassBend;
    const previousMidiInputDevice = this.settings.midiin_device;
    const previousModulationStyle = this.settings.modulation_style;
    const previousHakenGlideMode = InputExpressionRuntime.resolveHakenXGlideMode(this.inputRuntime);
    const previousRouteKey = midiInputRouteKey(key => this.settings[key], this.inputRuntime);
    const incomingRuntime = nextRuntime ?? this.inputRuntime;
    const nextRouteKey = midiInputRouteKey(key => nextSettings?.[key] ?? this.settings[key], {
      ...incomingRuntime,
      target: incomingRuntime?.target ?? this.inputRuntime?.target,
      layoutMode: incomingRuntime?.layoutMode ?? this.inputRuntime?.layoutMode,
      mpeInput: incomingRuntime?.mpeInput ?? this.inputRuntime?.mpeInput,
    });
    const sameRoute = previousRouteKey === nextRouteKey;
    // Held per-channel notes keep their physical bend; a new range or
    // interval re-maps it (Haken notes are refreshed below in any case).
    const channelBendsChanged = sameRoute && nextRuntime && usesPerChannelPitchBend(nextRuntime) &&
      channelBendMappingKey(this.inputRuntime) !== channelBendMappingKey(nextRuntime);
    // Shared channel pressure changes owner (per note ↔ every note): the
    // remembered value must not be reapplied to the new owner's voices.
    if (!sameRoute || (nextRuntime &&
        usesGlobalChannelPressure(this.inputRuntime) !== usesGlobalChannelPressure(nextRuntime))) {
      this._channelPressureValue = undefined;
      this._recentPressureValue = undefined;
    }
    if (previousRouteKey !== nextRouteKey) {
      // A LinnStrument attack still waiting for its first X belongs to the old route.
      InputMidiListeners.cancelLinnstrumentUfPendingNotes(this);
      this.allnotesOff({ disconnect: true });
    }
    // Same controller, new wheel mapping (Most Recent Note, range, interval):
    // keep the physical wheel position, take the old mapping's bends off the
    // notes and the MIDI output, then apply the position under the new mapping.
    const wheelHeld = sameRoute && nextRuntime &&
      !usesPerChannelPitchBend(nextRuntime) && wheelMappingKey(this.inputRuntime) !== wheelMappingKey(nextRuntime)
      ? this._wheelValue14 ?? 8192 : 8192;
    if (wheelHeld !== 8192) {
      this._applyWheelInputNow(8192);
      if ((this._audibleWheelValue14 ?? 8192) !== 8192) this._passthroughPitchBend(8192);
      this._audibleWheelValue14 = 8192;
    }
    if (nextRuntime) {
      // A held glide-flip pedal stays down across setting changes, not across
      // a new input route (its release may never arrive).
      nextRuntime.hakenPedalGlideFlip = sameRoute && !!this.inputRuntime?.hakenPedalGlideFlip;
      // Notes waiting in the Chord Window play under the settings they arrived
      // in, once; a mode change then follows them like any sounding note.
      if (sameRoute) flushChordWindow(this);
      const previousRuntime = this.inputRuntime;
      this.inputRuntime = nextRuntime;
      if (this.coordResolver) this.coordResolver.inputRuntime = nextRuntime;
      if (sameRoute) {
        followIncomingSnapChange(this, previousRuntime, readPatchRearticulation());
        followIncomingDriftChange(this, previousRuntime);
      } else cancelChordWindow(this);
    }
    if (wheelHeld !== 8192) {
      this._applyWheelInputNow(wheelHeld);
      if (!this.inputRuntime.wheelToRecent && !this.inputRuntime.bypassBend && !this._bendBypassWheelGlide) {
        this._passthroughPitchBend(wheelHeld);
        this._audibleWheelValue14 = wheelHeld;
      }
    }
    if (nextSettings) {
      Object.assign(this.settings, nextSettings);
      if (this.inputRuntime) {
        const anchorRuntimeUpdate = {};
        if (nextSettings.midiin_anchor_note != null) {
          anchorRuntimeUpdate.seqAnchorNote = nextSettings.midiin_anchor_note;
        }
        if (nextSettings.midiin_anchor_channel != null) {
          anchorRuntimeUpdate.seqAnchorChannel = nextSettings.midiin_anchor_channel;
        }
        if (Object.keys(anchorRuntimeUpdate).length > 0) {
          Object.assign(this.inputRuntime, anchorRuntimeUpdate);
          if (this.coordResolver) this.coordResolver.inputRuntime = this.inputRuntime;
        }
      }
      if (previousMidiInputDevice !== this.settings.midiin_device) {
        // MTS tuning belongs to the port that sent it.
        this._mtsInputTable.clear();
        InputMidiListeners.rebindMidiInput.call(this);
        return;
      }
      let currentSelectedInput = null;
      if (this.settings.midiin_device !== "OFF") {
        try {
          currentSelectedInput = WebMidi.getInputById(this.settings.midiin_device);
        } catch {
          currentSelectedInput = null;
        }
      }
      if (currentSelectedInput && this.midiin_data && currentSelectedInput !== this.midiin_data) {
        InputMidiListeners.rebindMidiInput.call(this);
        return;
      }
      if (!this.midiin_data && this.settings.midiin_device !== "OFF") {
        InputMidiListeners.rebindMidiInput.call(this);
        return;
      }
      const controllerMapChanged = InputMidiListeners.rebuildControllerMap.call(this);
      if (controllerMapChanged) {
        this._syncControllerAutoColors();
      }
    }
    if (previousModulationStyle !== this.settings.modulation_style) {
      this._syncModulationStyleFromSettings({ emit: true });
    }
    const nextHakenGlideMode = InputExpressionRuntime.resolveHakenXGlideMode(this.inputRuntime);
    this._handleHakenGlideModeTransition(previousHakenGlideMode, nextHakenGlideMode);
    if (previousBendBypass !== !!this.inputRuntime.bypassBend) transitionBendBypass(this);
    this._refreshHakenGlideModeForActiveNotes();
    if (channelBendsChanged && !(this.controller?.id === "hakenaudio" && this.inputRuntime.mpeInput)) {
      this._reapplyChannelBends();
    }
  };

  ensureMidiInputBinding = (options = {}) => {
    return InputMidiListeners.ensureMidiInputBinding.call(this, options);
  };

  getSnapshot() {
    return SequencerSnapshots.captureSnapshot(this);
  }

  playSnapshot(notes, options = {}) {
    const playbackStartMs = performance.now();
    const snapshotNotes = Array.isArray(notes) ? notes.map((note) => ({ ...note })) : [];
    this._snapshotHexes = SequencerSnapshots.playSnapshot(this, snapshotNotes, options);
    this._snapshotNotes = snapshotNotes;
    const durationMs = performance.now() - playbackStartMs;
    if (isTimedTransportDiagnosticsEnabled() && durationMs > 8) {
      appendPersistedTimedTransportDiagnostic({
        type: "keys-playSnapshot",
        clockSeconds: performance.now() / 1000,
        durationMs,
        noteCount: snapshotNotes.length,
        detail: options?.legato ? "legato" : "plain",
      });
    }
  }

  beginSnapshotGesture(gestureId, options = {}) {
    SequencerSnapshots.beginSnapshotGesture(this, gestureId, options);
  }

  attackSnapshotGestureNote(gestureId, note, options = {}) {
    return SequencerSnapshots.attackSnapshotGestureNote(this, gestureId, note, options);
  }

  releaseSnapshotGestureNote(gestureId, hex) {
    SequencerSnapshots.releaseSnapshotGestureNote(this, gestureId, hex);
  }

  stopSnapshotGesture(gestureId) {
    SequencerSnapshots.stopSnapshotGesture(this, gestureId);
  }

  stopSnapshot() {
    const soundingHexes = [...new Set([...(this._snapshotHexes ?? []),
      ...(this._soundingSnapshotHexes ?? []), ...(this._snapshotVoiceOwners?.keys() ?? []),
      ...[...(this._snapshotGestureVoices?.values() ?? [])].flatMap((voices) => [...voices])])];
    SequencerSnapshots.stopSnapshot(soundingHexes, this);
    this._snapshotHexes = [];
    this._snapshotNotes = [];
    this._soundingSnapshotHexes?.clear();
    this._snapshotGestureVoices?.clear();
    this._snapshotVoiceOwners?.clear();
  }

  /**
   * Manually trigger a full Lumatone LED color sync regardless of the
   * lumatone_led_sync auto-sync setting.  Called by the "Sync now" button.
   */
  syncLumatoneLEDs = () => {
    return KeysControllerLeds.syncLumatoneLEDs.call(this);
  };

  autoSyncLumatoneLEDs = () => {
    return KeysControllerLeds.autoSyncLumatoneLEDs.call(this);
  };

  _canAutoSendLumatoneColors = () => {
    return KeysControllerLeds.canAutoSendLumatoneColors.call(this);
  };

  _canAutoSendExquisColors = () => {
    return KeysControllerLeds.canAutoSendExquisColors.call(this);
  };

  _canAutoSendLinnstrumentColors = () => {
    return KeysControllerLeds.canAutoSendLinnstrumentColors.call(this);
  };

  syncExquisLEDs = () => {
    return KeysControllerLeds.syncExquisLEDs.call(this);
  };

  syncLinnstrumentLEDs = () => {
    return KeysControllerLeds.syncLinnstrumentLEDs.call(this);
  };

  /**
   * Build a 128-element palette-value array for the LinnStrument 128.
   * Indexed by MIDI note number (0–127).
   *
   * Two-pass approach:
   *   1. Collect every scale degree that appears in the controller map, with
   *      its screen hex colour.  buildLinnstrumentDegreeMap() analyses the
   *      full colour set — clustering low-saturation shades into White/Off
   *      tiers, reserving Red for degree 0, hue-matching the rest.
   *   2. Apply the resulting degree→paletteValue map to all 128 note slots.
   *
   * @returns {number[]}  128 LinnStrument CC22 palette values
   */
  _buildLinnstrumentColorArray() {
    return KeysControllerLeds.buildLinnstrumentColorArray.call(this);
  }

  /**
   * Send the complete Lumatone layout — note/channel (CMD 00h) + colour (CMD 01h)
   * for all 280 keys — via the ACK-gated sysex queue.
   *
   * Note assignment: key k on board b → MIDI note k, channel b-1 (0-indexed).
   * This matches the standard Lumatone sequential layout (key = note, block = channel).
   *
   * Prepends a CMD 0Eh to enable polyphonic aftertouch on the hardware.
   *
   * One-time setup only — key assignments don't change; use syncLumatoneLEDs()
   * for subsequent colour updates.
   */
  sendLumatoneLayout = () => {
    return KeysControllerLeds.sendLumatoneLayout.call(this);
  };

  sendLumatoneLayoutAndColours = () => {
    return KeysControllerLeds.sendLumatoneLayoutAndColours.call(this);
  };

  sendLumatoneBypassLayout = () => {
    return KeysControllerLeds.sendLumatoneBypassLayout.call(this);
  };

  /**
   * Activate or cancel MIDI-learn mode for the anchor note.
   * While active, the next note-on from the hardware controller is captured as
   * the new anchor and forwarded to `callback(noteNumber, channel)` instead of being played.
   * The channel (1-based) is included so multi-channel controllers (e.g. Lumatone)
   * can identify which channel/block the anchor key belongs to.
   * @param {boolean} active
   * @param {function(number, number):void} [callback]
   */
  setMidiLearnMode = (active, callback) => {
    this._midiLearnCallback = active ? (callback ?? null) : null;
  };

  setMidiCcLearnMode = (active, callback) => {
    this._midiLearnCcCallback = active ? (callback ?? null) : null;
  };

  // ── Lumatone LED helpers ────────────────────────────────────────────────────

  /**
   * Build the full list of { board, key, hexColor } entries for all keys in
   * controllerMap.  Applies screen→Lumatone colour transfer and handles the
   * tonic (degree 0) special colours.
   *
   * controllerMap is always built (even in sequential/bypass mode) so this
   * path works regardless of routing mode.
   *
   * @returns {Array<{ board: number, key: number, hexColor: string }>}
   */
  _buildLumatoneColorEntries() {
    return KeysControllerLeds.buildLumatoneColorEntries.call(this);
  }

  // ── Exquis LED helpers ──────────────────────────────────────────────────────

  /**
   * Build a 61-element color array for the Exquis, indexed by Rainbow Layout
   * note number (0–60 = pad ID).
   *
   * controllerMap keys are "1.note" (single channel), so the note number is
   * everything after the dot. Unmapped pads default to black.
   *
   * @returns {string[]}  61 CSS hex colors ('#rrggbb')
   */
  _buildExquisColorArray() {
    return KeysControllerLeds.buildExquisColorArray.call(this);
  }

  /**
   * Return the Lumatone-adjusted hex color ('#rrggbb') for a key at the given
   * hex-grid coords.
   *
   * Degree 0 (tonic) uses the special Lumatone tonic constants rather than
   * routing through transferColor(), matching the behaviour of lumatone-export.js.
   *
   * @param {Point} coords  – absolute hex-grid coordinates
   * @returns {string}      – '#rrggbb'
   */
  _getLumatoneHexColor(coords) {
    return KeysControllerLeds.getLumatoneHexColor.call(this, coords);
  }

  /**
   * Return the unpressed screen hex color for the given degree / cents value,
   * applying the same logic as centsToColor() (without the pressed-key darkening).
   *
   * @param {number} cents         – pitch in cents (used for spectrum mode)
   * @param {number} reducedSteps  – scale degree index
   * @returns {string}             – '#rrggbb'
   */
  _getScreenHexColor(cents, reducedSteps) {
    return KeysControllerLeds.getScreenHexColor.call(this, cents, reducedSteps);
  }

  deconstruct = () => {
    if (this._retuneGlideTimer != null) {
      clearTimeout(this._retuneGlideTimer);
      this._retuneGlideTimer = null;
    }
    if (this._gridRedrawRaf != null) {
      cancelAnimationFrame(this._gridRedrawRaf);
      this._gridRedrawRaf = null;
    }
    this._staticGridCanvas = null;
    this._staticGridContext = null;
    this._staticGridUsable = false;
    this._staticGridValid = false;
    this._resetAudibleWheelState();
    cancelPressureHandoff(this);
    cancelChordWindow(this);
    if (this._deferredBulkMapTimer != null) {
      clearTimeout(this._deferredBulkMapTimer);
      this._deferredBulkMapTimer = null;
    }
    for (const timeoutId of this._recentlyReleasedHexes.values()) {
      clearTimeout(timeoutId);
    }
    this._recentlyReleasedHexes.clear();
    if (this._pendingRasterAutoReleases) {
      for (const channelEntries of this._pendingRasterAutoReleases.values()) {
        for (const entry of channelEntries) {
          clearTimeout(entry.timeoutId);
        }
      }
      this._pendingRasterAutoReleases.clear();
    }
    this._retuneGlides.clear();
    this._wheelHandoffGlides.clear();
    this._retuneGlideLastTime = 0;
    this._deferredBulkMapRefresh = false;
    this._staticDeferredBulkActive = false;
    // Graceful noteOff for all active and sustained notes — allows synth
    // release envelopes to run rather than cutting sound abruptly via panic().
    for (const [hex, vel] of collectVoices(this)) hex.noteOff(vel);
    // Do not send CC123 here. Rebuilding Keys is a routine operation during
    // tuning and output changes, so an implicit all-notes-off can truncate
    // unrelated release tails. Explicit PANIC remains the recovery path for
    // genuinely untracked output notes.
    this.state.activeMouse = null;
    this.state.activeTouch.clear();
    this.state.touchCoords.clear();
    this.state.activeKeyboard.clear();
    this.state.activeMidi.clear();
    this.state.activeMidiByChannel.clear();
    this._mpeInputBendByChannel.clear();
    this._mpeInputBendSmoothingByChannel.clear();
    this._hakenMpeBend21ByChannel.clear();
    this._hakenMpeCC7414ByChannel.clear();
    this._hakenMpePressure14ByChannel.clear();
    this._hakenMpePlusLsbByChannel.clear();
    this._scaleModePreBend21.clear();
    this.coordResolver.clearInputAddressMemory();
    this.state.sustainedNotes = [];
    this.state.sustainedCoords.clear();
    this.recencyStack.clear();

    // Notify the app that latch/sustain is gone — the new Keys instance will
    // start with latch: false, so the UI indicator must match. Without this,
    // synth-only rebuilds (e.g. FluidSynth connecting) leave the app showing
    // latch as active while the new Keys has no sustain state, causing the
    // next click to produce a brief non-sustained note instead of latching.
    if (this.onLatchChange) this.onLatchChange(false);
    this._modulationState = cancelModulation(this._modulationState, "deconstruct");
    this._emitModulationState();

    // Stop any snapshot that is still playing.
    this.stopSnapshot();

    // lumatoneLEDs / exquisLEDs / linnstrumentLEDs are owned by app.jsx — not destroyed here.
    this.lumatoneLEDs = null;
    this.linnstrumentLEDs = null;

    window.removeEventListener("resize", this.windowResizeHandler, false);
    this._unbindCanvasRecovery?.();
    this._unbindCanvasFocus?.();
    window.removeEventListener("orientationchange", this.orientationChangeHandler, false);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", this.visualViewportResizeHandler, false);
    }

    window.removeEventListener("keydown", this.onKeyDown, false);
    window.removeEventListener("keyup", this.onKeyUp, true);
    KeysBrowserInput.removeTouchInputListeners(this);
    this.state.canvas.removeEventListener("mousedown", this.mouseDown, false);
    window.removeEventListener("mouseup", this.mouseUp, false);
    this.state.canvas.removeEventListener("mousemove", this.mouseActive, false);
    if (this._gridRedrawRaf != null) {
      cancelAnimationFrame(this._gridRedrawRaf);
      this._gridRedrawRaf = null;
    }
    if (this._gridRedrawTimer != null) {
      clearTimeout(this._gridRedrawTimer);
      this._gridRedrawTimer = null;
    }
    if (this._viewportResizeSettleFrame != null) {
      cancelAnimationFrame(this._viewportResizeSettleFrame);
      this._viewportResizeSettleFrame = null;
    }
    if (this._viewportResizeSettleTimer != null) {
      clearTimeout(this._viewportResizeSettleTimer);
      this._viewportResizeSettleTimer = null;
    }

    InputMidiListeners.teardownMidiInput.call(this);

    if (this.midiout_data) {
      this.midiout_data = null;
    }
  };

  mtsSendMap = (midiOutput, protectHeld = true, protectRecentReleased = true) => {
    return MtsOutputRuntime.mtsSendMap.call(this, midiOutput, protectHeld, protectRecentReleased);
  };

  // Helper: in latch mode each coordinate is one shared toggle target across
  // all input sources, whether its voice is active or already sustained.
  // Returns true when the trigger toggles that coordinate off.
  _midiLatchToggle(coords, releaseVelocity = 0) {
    return LiveHexRuntime.midiLatchToggle(this, coords, releaseVelocity);
  }

  _latchToggleAtCoord(coords, releaseVelocity = 0) {
    return LiveHexRuntime.latchToggleAtCoord(this, coords, releaseVelocity);
  }

  _forgetMidiInputIdentity(notePlayed) {
    return KeysMidiInput.forgetMidiInputIdentity.call(this, notePlayed);
  }

  _clearMidiInputChannelExpression(channel) {
    return KeysMidiInput.clearMidiInputChannelExpression.call(this, channel);
  }

  // Yields every active hex object across all four input sources.
  // Use this anywhere that needs to act on all sounding notes regardless of how they
  // were triggered (retune, snapshot, MTS guard, panic, deconstruct, etc.).
  *_allActiveHexes() {
    yield* iterActiveHexes(this.state);
  }

  // Held and sustained voices, each once.
  *_allSoundingHexes() {
    yield* iterSoundingHexes(this.state);
  }

  // Returns true if any input source currently has a hex active at these coords.
  // Used by hexOff() to decide whether to draw the hex as unlit: if another source
  // still holds the coord, the hex must remain visually lit.
  _isCoordActive(coords) {
    return isCoordActive(this.state, coords);
  }

  _hasSoundingNotes() {
    return hasSoundingNotes(this.state);
  }

  hasSoundingNotes = () => this._hasSoundingNotes();

  _markSoundActivity() {
    this._lastSoundActivityTime = performance.now();
    KeysRenderer.recheckDeferredGridRedraw.call(this);
  }

  _isSoundInteractionIdle(quietMs = 175) {
    if (this._hasSoundingNotes()) return false;
    return performance.now() - this._lastSoundActivityTime >= quietMs;
  }

  isSoundInteractionIdle = () => this._isSoundInteractionIdle();

  _hasRecentReleasedBulkTargets() {
    return MtsOutputRuntime.hasRecentReleasedBulkTargets.call(this);
  }

  _collectProtectedBulkHexes(includeRecentReleased = true) {
    return MtsOutputRuntime.collectProtectedBulkHexes.call(this, includeRecentReleased);
  }

  _hasDeferredBulkTargets() {
    return MtsOutputRuntime.hasDeferredBulkTargets.call(this);
  }

  _sendBulkDumpOctaveRefresh(protectHeld = true, protectRecentReleased = true) {
    return MtsOutputRuntime.sendBulkDumpOctaveRefresh.call(
      this,
      protectHeld,
      protectRecentReleased,
    );
  }

  _scheduleDeferredBulkRefresh() {
    return MtsOutputRuntime.scheduleDeferredBulkRefresh.call(this);
  }

  _trackRecentlyReleasedHex(hex) {
    return MtsOutputRuntime.trackRecentlyReleasedHex.call(this, hex);
  }

  // Apply channel step offset to a base coordinate.
  // Gets the raw steps at baseCoords, adds channelToStepsOffset(channel),
  // then returns the best visible coord for those combined steps.
  // If stepsPerChannel is effectively zero (single-channel device or
  // stepsPerChannel === 0) returns baseCoords unchanged.
  _applyChannelOffset(baseCoords, channel) {
    return KeysMidiInput.applyChannelOffset.call(this, baseCoords, channel);
  }

  _acceptsMpeInputChannel(channel, options) {
    return KeysMidiInput.acceptsMpeInputChannel.call(this, channel, options);
  }

  _normalizeInputAddress(channel, note) {
    return KeysMidiInput.normalizeInputAddress.call(this, channel, note);
  }

  _resolveScaleInputPitchCents(channel, note, fallbackPitchHz) {
    return KeysMidiInput.resolveScaleInputPitchCents.call(this, channel, note, fallbackPitchHz);
  }

  // Coords for a snapped incoming note on `steps` (raster filter, distinct hexes).
  _placeScaleSteps = (steps, inputAddress) => KeysMidiInput.placeScaleSteps(this, steps, inputAddress);

  midinoteOn = (e) => {
    return KeysMidiInput.midinoteOn.call(this, e);
  };

  midinoteOff = (e) => {
    return KeysMidiInput.midinoteOff.call(this, e);
  };

  allnotesOff = (options) => {
    return KeysMidiInput.allnotesOff.call(this, options);
  };

  disconnectMidiInput = () => {
    InputMidiListeners.teardownMidiInput.call(this);
    this.allnotesOff({ disconnect: true });
  };

  _hakenRasterBend(entry, channel, bend14, scaleMode) {
    return KeysMidiInput.hakenRasterBend.call(this, entry, channel, bend14, scaleMode);
  }

  _primeHakenRasterModeEntry(entry, channel) {
    return KeysMidiInput.primeHakenRasterModeEntry.call(this, entry, channel);
  }

  _refreshHakenGlideModeForActiveNotes() {
    if (this.controller?.id !== "hakenaudio" || !this.inputRuntime.mpeInput) return;
    this._reapplyChannelBends();
  }

  // Re-map each held channel's last physical bend under the current runtime.
  _reapplyChannelBends() {
    for (const [channel, entry] of this.state.activeMidiByChannel) {
      const bend14 = this._mpeInputBendByChannel.get(channel);
      const bend21 = this._hakenMpeBend21ByChannel.get(channel) ?? null;
      if (bend14 == null) continue;
      if (!this.inputRuntime.mpeInput) {
        // Channel Per Row: the channel's bend moves every note on it.
        for (const hex of this._activeHexesForInputChannel(channel)) {
          this._applyMpePitchBend({ hex, baseCents: hex._baseCents ?? hex.cents }, channel, bend14);
        }
        continue;
      }
      if (!entry?.hex || entry.hex.release) continue;
      if (bend21 != null) this._applyMpePitchBend(entry, channel, bend14, bend21);
      else this._applyMpePitchBend(entry, channel, bend14);
    }
  }

  _handleHakenGlideModeTransition(previousMode, nextMode) {
    if (this.controller?.id !== "hakenaudio" || !this.inputRuntime.mpeInput) {
      return;
    }
    for (const [channel, entry] of this.state.activeMidiByChannel) {
      const bend14 = this._mpeInputBendByChannel.get(channel);
      if (!entry?.hex || entry.hex.release || bend14 == null || !entry.hex.coords) continue;
      // Both selected modes are effectively pitch-bending during attack
      // suppression. Pedal changes must not initiate a raster exit here.
      if (Date.now() < entry.hex._rasterAttackSuppressionUntil) {
        entry.hex._continuumRasterPendingHandoff = false;
        entry.hex._continuumRasterPendingExitHandoff = false;
        continue;
      }
      if (previousMode !== "raster_to_notes" && nextMode === "raster_to_notes") {
        this._primeHakenRasterModeEntry(entry, channel);
        continue;
      }
      if (previousMode !== "raster_to_notes" || nextMode === "raster_to_notes") continue;
      if (entry.hex._continuumRasterPendingHandoff) {
        entry.hex._continuumRasterPendingHandoff = false;
        entry.hex._continuumRasterPendingTargetSteps = null;
        entry.hex._continuumRasterEntryTargetFloat = null;
        entry.hex._continuumRasterEntrySide = 0;
        entry.hex._continuumRasterClampedAtCenter = false;
        entry.hex._continuumRasterPendingExitHandoff = false;
        entry.hex._continuumRasterExitTargetSteps = null;
        continue;
      }
      entry.hex._continuumRasterPendingHandoff = false;
      entry.hex._continuumRasterPendingTargetSteps = null;
      entry.hex._continuumRasterEntryTargetFloat = null;
      entry.hex._continuumRasterPendingExitHandoff = true;
      entry.hex._continuumRasterExitTargetSteps = null;
    }
  }

  _setHakenPedalGlideFlip(active) {
    if (this.controller?.id !== "hakenaudio" || !this.inputRuntime.mpeInput) {
      this.inputRuntime.hakenPedalGlideFlip = active;
      return;
    }
    const previousMode = InputExpressionRuntime.resolveHakenXGlideMode(this.inputRuntime);
    this.inputRuntime.hakenPedalGlideFlip = active;
    const nextMode = InputExpressionRuntime.resolveHakenXGlideMode(this.inputRuntime);
    this._handleHakenGlideModeTransition(previousMode, nextMode);
    if (!(previousMode !== "raster_to_notes" && nextMode === "raster_to_notes")) {
      this._refreshHakenGlideModeForActiveNotes();
    }
  }

  panic = () => {
    return PanicRuntime.panic(this);
  };

  releaseAllKeyboardNotes = () => {
    return PanicRuntime.releaseAllKeyboardNotes(this);
  };

  resetLatch = () => {
    return PanicRuntime.resetLatch(this);
  };

  // Live note lifecycle entry points.
  hexOn(coords, note_played, velocity_played, bend, options = null) {
    return LiveHexRuntime.hexOn(this, coords, note_played, velocity_played, bend, options);
  }

  hexOff(coords) {
    return LiveHexRuntime.hexOff(this, coords);
  }

  noteOff(hex, release_velocity) {
    return LiveHexRuntime.noteOff(this, hex, release_velocity);
  }

  sustainOff(force = false, options = {}) {
    const result = LiveHexRuntime.sustainOff(this, force, options);
    // All Notes Adapt: notes the pedal let go change the chord.
    followIncomingRelease(this);
    return result;
  }

  sustainOn() {
    return LiveHexRuntime.sustainOn(this);
  }

  latchToggle() {
    const result = LiveHexRuntime.latchToggle(this);
    followIncomingRelease(this);
    return result;
  }

  // Browser input and viewport lifecycle. MIDI input is delegated separately
  // to input/keys-midi-listeners.js and the keyboard runtime adapters.

  motionScan = () => {
    const { x1, x2, y1, y2, z1, z2, lastShakeCount, lastShakeCheck } = this.state.shake;
    const change = Math.abs(x1 - x2 + y1 - y2 + z1 - z2);

    if (change > this.state.sensitivity) {
      if (lastShakeCheck - lastShakeCount >= 3) {
        this.state.shake.lastShakeCount = this.state.shake.lastShakeCheck;
        if (this.state.sustain) {
          this.sustainOff();
        } else {
          this.sustainOn();
        }
      }
    }

    // Update new position
    this.state.shake.x2 = x1;
    this.state.shake.y2 = y1;
    this.state.shake.z2 = z1;
  };

  getCanvasDiagnostics = () => canvasDiagnostics(this);

  recoverCanvas = () => recoverCanvas(this, "manual-audio-recovery");

  resizeHandler = () => {
    // visualViewport gives the actual visible area after browser chrome
    // (Brave/Edge toolbar, iOS tab bar, safe areas) is subtracted.
    // Canvas is position:fixed top:0 left:0 — we set its size to exactly
    // the visible viewport, and offset by visualViewport.offsetLeft/Top
    // to handle any panning the browser may apply.
    const viewport = window.visualViewport;
    const newWidth = Math.max(1, Math.round(viewport?.width ?? window.innerWidth));
    const newHeight = Math.max(1, Math.round(viewport?.height ?? window.innerHeight));
    const offsetLeft = Math.round(viewport?.offsetLeft ?? 0);
    const offsetTop = Math.round(viewport?.offsetTop ?? 0);
    const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
    const backingWidth = Math.max(1, Math.round(newWidth * pixelRatio));
    const backingHeight = Math.max(1, Math.round(newHeight * pixelRatio));
    const nextSignature = [
      newWidth,
      newHeight,
      offsetLeft,
      offsetTop,
      pixelRatio,
      this.settings.rotation,
      this.settings.hexSize,
      this.settings.hexWidth,
      this.settings.hexVert,
      this.settings.centerHexOffset?.x ?? 0,
      this.settings.centerHexOffset?.y ?? 0,
      this.settings.runtime_display_offset_x ?? 0,
      this.settings.runtime_display_offset_y ?? 0,
    ].join(":");
    const backingStoreMatches =
      this.state.canvas.width === backingWidth && this.state.canvas.height === backingHeight;
    if (nextSignature === this._lastResizeSignature && backingStoreMatches) return;
    this._lastResizeSignature = nextSignature;

    this.state.canvas.style.width = newWidth + "px";
    this.state.canvas.style.height = newHeight + "px";
    this.state.canvas.style.left = offsetLeft + "px";
    this.state.canvas.style.top = offsetTop + "px";
    this.state.canvas.style.marginLeft = "";
    this.state.canvas.style.marginTop = "";

    this.state.pixelRatio = pixelRatio;
    this.state.viewportWidth = newWidth;
    this.state.viewportHeight = newHeight;

    this.state.canvas.width = backingWidth;
    this.state.canvas.height = backingHeight;

    // Find new centerpoint

    const centerX = newWidth / 2;
    const centerY = newHeight / 2;
    this.state.centerpoint = new Point(centerX, centerY);

    // Rotate about it

    if (this.state.rotationMatrix) {
      this.state.context.restore();
    }
    this.state.context.save();

    this.state.rotationMatrix = calculateRotationMatrix(
      -this.settings.rotation,
      this.state.centerpoint,
    );

    // Grid-to-canvas drawing uses the forward rotation. The separately cached
    // inverse matrix above maps browser pointer coordinates back into grid
    // space, hence the equal angles with opposite signs.
    const m = calculateRotationMatrix(this.settings.rotation, this.state.centerpoint);
    this._canvasTransform = m;
    this.state.context.setTransform(
      pixelRatio * m[0],
      pixelRatio * m[1],
      pixelRatio * m[2],
      pixelRatio * m[3],
      pixelRatio * m[4],
      pixelRatio * m[5],
    );
    this._rebuildVisibleGridGeometry();
    this._resizeStaticGridCanvas(newWidth, newHeight, m);

    // Redraw Grid
    this.drawGrid();

    // Rebuild the steps→coords lookup table now that centerpoint and grid range
    // are up to date. Must come after drawGrid() so centerpoint is already set.
    this.coordResolver.buildStepsTable();
  };

  scheduleViewportResizeSettlement = () => {
    // window.resize and visualViewport.resize normally arrive together. Paint
    // once on the next frame, using the latest measurements, without delaying
    // the visible canvas while waiting for the entire zoom gesture to settle.
    if (this._viewportResizeSettleFrame != null) return;
    if (this._viewportResizeSettleTimer != null) {
      clearTimeout(this._viewportResizeSettleTimer);
      this._viewportResizeSettleTimer = null;
    }
    this._viewportResizeSettleFrame = requestAnimationFrame(() => {
      this._viewportResizeSettleFrame = null;
      // If zoom updates DPR or viewport geometry in a later layout phase, the
      // signature check performs one corrective repaint. Otherwise this is a
      // no-op and the synchronous resize above remains the only paint.
      this.resizeHandler();
    });
  };

  isTypingKey = (e) => {
    return KeysBrowserInput.isTypingKeyEvent(e);
  };

  onKeyDown = (e) => {
    return KeysBrowserInput.onKeyDown.call(this, e);
  };

  onKeyUp = (e) => {
    return KeysBrowserInput.onKeyUp.call(this, e);
  };

  mouseUp = (_e) => {
    return KeysBrowserInput.mouseUp.call(this, _e);
  };

  mouseDown = (e) => {
    return KeysBrowserInput.mouseDown.call(this, e);
  };

  mouseActive = (e) => {
    return KeysBrowserInput.mouseActive.call(this, e);
  };

  getPointerPosition(e) {
    return KeysBrowserInput.getPointerPosition.call(this, e);
  }

  getPosition(element) {
    return KeysBrowserInput.getPosition.call(this, element);
  }

  handleTouch = (e) => {
    return KeysBrowserInput.handleTouch.call(this, e);
  };

  handlePointerDown = (e) => {
    return KeysBrowserInput.handlePointerDown.call(this, e);
  };

  configureTouchInput = (mode) => {
    return KeysBrowserInput.configureTouchInput.call(this, mode);
  };

  handlePointerMove = (e) => {
    return KeysBrowserInput.handlePointerMove.call(this, e);
  };

  handlePointerEnd = (e) => {
    return KeysBrowserInput.handlePointerEnd.call(this, e);
  };

  releaseActiveBrowserNotes = () => {
    return KeysBrowserInput.releaseActiveBrowserNotes.call(this);
  };

  // Helper: start a touch note at coords for the given touch identifier.
  // Handles latch-toggle (if the coord is already sustained, toggle it off
  // instead of playing a new note). Otherwise plays and stores in activeTouch.
  _touchStartOnCoords(id, coords) {
    return KeysBrowserInput.touchStartOnCoords.call(this, id, coords);
  }

  // Handle touchcancel — when the browser cancels a touch (e.g. gesture, notification).
  // This prevents notes from getting stuck on mobile.
  handleTouchCancel = (_e) => {
    return KeysBrowserInput.handleTouchCancel.call(this, _e);
  };

  // Canvas rendering bridge. Geometry and paint operations live in the
  // dedicated runtime modules; Keys retains cache ownership and scheduling.

  // Rendering bridge: the heavy canvas code lives in keys-renderer.js, while
  // Keys exposes the imperative surface used by the rest of the app runtime.

  scheduleGridRedraw() {
    return KeysRenderer.scheduleGridRedraw.call(this);
  }

  scheduleColorPreviewRedraw(degreeIndex = null) {
    return KeysRenderer.scheduleColorPreviewRedraw.call(this, degreeIndex);
  }

  drawColorPreviewDegrees(degreeIndexes) {
    return KeysRenderer.drawColorPreviewDegrees.call(this, degreeIndexes);
  }

  scheduleImmediateGridRedraw() {
    return KeysRenderer.scheduleImmediateGridRedraw.call(this);
  }

  _coordKey(coords) {
    return KeysRenderer.coordKey.call(this, coords);
  }

  _buildHexGeometry(hex) {
    return KeysRenderer.buildHexGeometry.call(this, hex);
  }

  _rebuildVisibleGridGeometry() {
    return KeysRenderer.rebuildVisibleGridGeometry.call(this);
  }

  _resizeStaticGridCanvas(width, height, transform) {
    return KeysRenderer.resizeStaticGridCanvas.call(this, width, height, transform);
  }

  _drawStaticHex(coords, context = this.state.context) {
    return KeysRenderer.drawStaticHex.call(this, coords, context);
  }

  _ensureStaticGrid() {
    return KeysRenderer.ensureStaticGrid.call(this);
  }

  _withMainIdentityTransform(draw) {
    return KeysRenderer.withMainIdentityTransform.call(this, draw);
  }

  _copyStaticGridToMain() {
    return KeysRenderer.copyStaticGridToMain.call(this);
  }

  _restoreHexStaticBackground(coords) {
    return KeysRenderer.restoreHexStaticBackground.call(this, coords);
  }

  _transformCanvasPoint(x, y) {
    return KeysRenderer.transformCanvasPoint.call(this, x, y);
  }

  _hexPixelBounds(geometry, pad = 0) {
    return KeysRenderer.hexPixelBounds.call(this, geometry, pad);
  }

  _redrawSoundingHexes() {
    return KeysRenderer.redrawSoundingHexes.call(this);
  }

  _redrawSoundingHexesInBounds(bounds) {
    return KeysRenderer.redrawSoundingHexesInBounds.call(this, bounds);
  }

  _drawSoundingHex(hex) {
    return KeysRenderer.drawSoundingHex.call(this, hex);
  }

  _incomingSnapFrameLabel(hex) {
    return incomingSnapFrameLabel(this, hex);
  }

  drawGrid() {
    return KeysRenderer.drawGrid.call(this);
  }

  // Returns the steps offset (in scale degrees) contributed by the MIDI channel.
  // Channel 1 is always home (offset 0). Each subsequent channel shifts by
  // stepsPerChannel degrees: null → one equave (equivSteps), 0 → no shift, N → N degrees.
  // Delegating shims — logic lives in MidiCoordResolver (midi-coord-resolver.js).
  // Kept here so existing call sites inside Keys (midinoteOn/Off, allnotesOff)
  // continue to work without change.
  channelToStepsOffset(channel) {
    return this.coordResolver.channelToStepsOffset(channel);
  }
  buildStepsTable() {
    this.coordResolver.buildStepsTable();
  }
  stepsToVisibleCoords(steps) {
    return this.coordResolver.stepsToVisibleCoords(steps);
  }

  // ── CC and channel-pressure passthrough ──────────────────────────────────
  //
  // Send a CC or channel-pressure message to all currently active MIDI outputs:
  //   - MTS output: send on configured midi_channel
  //   - MPE output: send on the manager channel (zone-wide per MPE spec)
  // These helpers are called from the universal controlchange / channelaftertouch
  // listeners before any internal consumption logic.

  _passthroughCC(cc, value) {
    return InputExpressionRuntime.passthroughCC.call(this, cc, value);
  }

  _passthroughChannelPressure(value) {
    return InputExpressionRuntime.passthroughChannelPressure.call(this, value);
  }

  // Send a pitch-bend message to all active outputs.
  // val14: 0–16383 (centre 8192).  Converted to WebMidi's −1…+1 float.
  // For MPE output we send on the manager channel (zone-wide per MPE spec).
  // Individual MPE voice-channel bends are handled by the hex's retune() call —
  // we do not also send on the manager channel when in MPE input mode, since
  // that would double-apply the bend.
  _passthroughPitchBend(val14) {
    return InputExpressionRuntime.passthroughPitchBend.call(this, val14);
  }

  _getControllerState() {
    return InputExpressionRuntime.getControllerState.call(this);
  }

  _pushControllerStateToSynth() {
    return InputExpressionRuntime.pushControllerStateToSynth.call(this);
  }

  _rememberControllerStateInSynth() {
    return InputExpressionRuntime.rememberControllerStateInSynth.call(this);
  }

  // ── Wheel bend (pitch bend routing) ──────────────────────────────────────
  //
  // _handleWheelBend is the universal entry point: call it with any 14-bit
  // value (0–16383, centre 8192) from any controller — wheel, expression pedal,
  // OSC, or the future mod-matrix.
  //
  // Two top-level modes:
  //
  //   Standard mode (!wheelToRecent):
  //     Raw pitch bend passthrough to all MIDI outputs (caller's responsibility,
  //     see pitchbend listener above).  For sample synth, retune all active hexes
  //     directly using the semitone range (inputRuntime.wheelSemitones).
  //     No recency-stack logic — all voices move together.
  //
  //   Most Recent Note (wheelToRecent = true):
  //     Bends the front of the recency stack by the Pitch Bending Interval.
  //     _updateWheelTarget keeps the target in sync as notes change.
  //
  // _wheelBend stores the current offset in cents (0 at rest).  It is used by
  // _updateWheelTarget to apply an in-flight bend when the recency front changes.
  //
  // Snapshot integration (future): capture `_wheelBaseCents + _wheelBend` as
  // the committed pitch for _wheelTarget, then reset _wheelBend to 0.

  _handleWheelBend(val14) {
    return InputExpressionRuntime.handleWheelBend.call(this, val14);
  }

  _handleIncomingWheelBend(val14) {
    return InputExpressionRuntime.handleIncomingWheelBend.call(this, val14);
  }

  _applyWheelInputNow(val14) {
    return InputExpressionRuntime.applyWheelInputNow.call(this, val14);
  }

  _resetAudibleWheelState() {
    return InputExpressionRuntime.resetAudibleWheelState.call(this);
  }

  _resolveRecencyWheelTarget(target, val14 = this._wheelValue14) {
    return InputExpressionRuntime.resolveRecencyWheelTarget.call(this, target, val14);
  }

  _applyCurrentWheelToHex(hex) {
    return InputExpressionRuntime.applyCurrentWheelToHex.call(this, hex);
  }

  _reapplyCurrentWheelBend() {
    return InputExpressionRuntime.reapplyCurrentWheelBend.call(this);
  }

  _retuneHexFromBase(hex, baseCents, bendOnly = false) {
    return InputExpressionRuntime.retuneHexFromBase.call(this, hex, baseCents, bendOnly);
  }

  _queueRetuneGlide(hex, targetBase, bendOnly = false) {
    return InputExpressionRuntime.queueRetuneGlide.call(this, hex, targetBase, bendOnly);
  }

  _kickRetuneGlides() {
    return InputExpressionRuntime.kickRetuneGlides.call(this);
  }

  _tickRetuneGlides = () => {
    return InputExpressionRuntime.tickRetuneGlides.call(this);
  };

  _reapplyCurrentInputBends() {
    return InputExpressionRuntime.reapplyCurrentInputBends.call(this);
  }

  _refreshSoundingHexNeighbors() {
    return InputExpressionRuntime.refreshSoundingHexNeighbors.call(this);
  }

  // Called whenever the recency stack changes.  If the front note has changed,
  // redirects bend to the new front while leaving the old target frozen at its
  // last sounded pitch.
  _updateWheelTarget(smoothReturn = false) {
    InputExpressionRuntime.updateWheelTarget.call(this, smoothReturn);
    updatePressureTarget(this, smoothReturn);
  }

  // Desaturate a CSS hex colour toward grey by the given amount (0=none, 1=full grey).
  _desaturateColor(hex, amount) {
    if (!hex || hex.length < 6) return hex;
    const h = hex.replace("#", "");
    if (h.length < 6) return hex;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const grey = 0.299 * r + 0.587 * g + 0.114 * b;
    const nr = Math.round(r + (grey - r) * amount);
    const ng = Math.round(g + (grey - g) * amount);
    const nb = Math.round(b + (grey - b) * amount);
    return "#" + [nr, ng, nb].map((v) => v.toString(16).padStart(2, "0")).join("");
  }

  bestVisibleCoord(steps) {
    return this.coordResolver.bestVisibleCoord(steps);
  }

  hexCoordsToScreen(hex) {
    return KeysRenderer.hexCoordsToScreen.call(this, hex);
  }

  drawHex(p, c, current_text_color, context = this.state.context, options = {}) {
    return KeysRenderer.drawHex.call(this, p, c, current_text_color, context, options);
  }

  centsToColor(cents, pressed, pressed_interval) {
    return KeysRenderer.centsToColor.call(this, cents, pressed, pressed_interval);
  }

  roundTowardZero(val) {
    if (val < 0) {
      return Math.ceil(val);
    }
    return Math.floor(val);
  }

  _effectivePreviewScale() {
    return getEffectiveScaleRuntime(this._previewSource(), this._tuningPreviewState).scale;
  }

  _effectivePreviewEquivInterval() {
    return getEffectiveScaleRuntime(this._previewSource(), this._tuningPreviewState).equivInterval;
  }

  _previewSource(frame = this._activeFrame()) {
    return {
      scale: this.tuning.scale,
      equivInterval: this.tuning.equivInterval,
      degreeIntervals: this.tuning.degreeIntervals,
      equaveIdentity: this.tuning.equaveInterval,
      referenceDegree: this.settings.reference_degree ?? 0,
      fundamental: frame?.effectiveFundamental ?? this.settings.fundamental,
    };
  }

  _deriveHexPitch(
    coords,
    includeFundamentalPreview = false,
    frame = this._activeFrame(),
    geometryMode = this._modulationState?.geometryMode,
  ) {
    let distance = coords.x * this.settings.rSteps + coords.y * this.settings.drSteps;
    const previewRuntime = this._effectiveScaleRuntimeForFrame(frame);
    const scale = previewRuntime.scale;
    const scaleLength = scale.length || 1;
    let octs = this.roundTowardZero(distance / scaleLength);
    let octs_prev = this.roundTowardZero((distance - 1) / scaleLength);
    let octs_next = this.roundTowardZero((distance + 1) / scaleLength);
    let reducedSteps = distance % scaleLength;
    let reducedSteps_prev = (distance - 1) % scaleLength;
    let reducedSteps_next = (distance + 1) % scaleLength;
    if (reducedSteps < 0) {
      reducedSteps += scaleLength;
      octs -= 1;
    }
    if (reducedSteps_prev < 0) {
      reducedSteps_prev += scaleLength;
      octs_prev -= 1;
    }
    if (reducedSteps_next < 0) {
      reducedSteps_next += scaleLength;
      octs_next -= 1;
    }
    const live = deriveLiveHexPitch(
      {
        reducedSteps,
        reducedStepsPrev: reducedSteps_prev,
        reducedStepsNext: reducedSteps_next,
        distance,
        octs,
        octsPrev: octs_prev,
        octsNext: octs_next,
      },
      {
        scale,
        scaleLength,
        equivSteps: this.tuning.equivSteps,
        equivInterval: previewRuntime.equivInterval,
        octaveOffset: this.settings.octave_offset || 0,
        frame,
        geometryMode,
      },
    );
    const previewFundamentalDelta = getFundamentalPreviewDeltaCents(this._tuningPreviewState);
    if (includeFundamentalPreview && Math.abs(previewFundamentalDelta) > 0.000001) {
      live.cents += previewFundamentalDelta;
      live.centsPrev += previewFundamentalDelta;
      live.centsNext += previewFundamentalDelta;
    }
    return live;
  }

  hexCoordsToCents(coords) {
    const live = this._deriveHexPitch(coords, false);
    return [
      live.cents,
      live.liveReducedSteps,
      live.distance,
      live.octs,
      live.equivSteps,
      live.centsPrev,
      live.centsNext,
    ];
  }

  hexCoordsToLiveCents(coords) {
    const live = this._deriveHexPitch(coords, true);
    return [
      live.cents,
      live.liveReducedSteps,
      live.distance,
      live.octs,
      live.equivSteps,
      live.centsPrev,
      live.centsNext,
    ];
  }

  _liveCentsForHex(hex, includeFundamentalPreview = true) {
    const live = this._deriveHexPitch(
      hex?.coords,
      includeFundamentalPreview,
      this._frameForSoundingHex(hex),
      this._geometryModeForSoundingHex(hex),
    );
    // Snap modulation: the note sounds its frame's transposition above its key,
    // so retunes (Reference Frequency, degree edits, previews) keep it.
    const offset = this._snapFrameOffset(hex);
    return [
      shiftByFrame(live.cents, offset),
      live.liveReducedSteps,
      live.distance,
      live.octs,
      live.equivSteps,
      shiftByFrame(live.centsPrev, offset),
      shiftByFrame(live.centsNext, offset),
    ];
  }

  /** Cents a snapped incoming note sounds above its key (its modulation frame); 0 otherwise. */
  _snapFrameOffset(hex) {
    return incomingSnapFrameOffset(hex);
  }

  getHexCoordsAt(coords) {
    return KeysRenderer.getHexCoordsAt.call(this, coords);
  }
}

export default Keys;

/**
 * Compute the lattice offset that places `center_degree` at the screen centre.
 *
 * Returns a Point(r, dr) such that  r * rSteps + dr * drSteps === center_degree
 * and (r, dr) is the lattice solution closest to the origin (min r² + dr²).
 *
 * Uses the Bézout coefficients already computed by Euclid() — passed in as `gcd`
 * so the constructor can reuse the value it already computed.
 *
 * @param {number} rSteps
 * @param {number} drSteps
 * @param {number} degree   – target scale degree (0 → no shift)
 * @param {number[]} gcd    – result of Euclid(rSteps, drSteps): [g, bx, by]
 * @returns {Point}
 */

function computeCenterOffset(rSteps, drSteps, degree, gcd) {
  if (!degree) return new Point(0, 0);
  const [g, bx, by] = gcd;
  if (degree % g !== 0) return new Point(0, 0); // degree not reachable in this layout
  const signR = rSteps >= 0 ? 1 : -1;
  const signDR = drSteps >= 0 ? 1 : -1;
  const d = degree / g;
  const r0 = d * bx * signR;
  const dr0 = d * by * signDR;
  // All solutions: (r0 + k * stepR, dr0 + k * stepDR) for integer k
  const stepR = drSteps / g;
  const stepDR = -rSteps / g;
  // Pick k that minimises r² + dr²
  const denom = stepR * stepR + stepDR * stepDR;
  const k = denom ? Math.round(-(r0 * stepR + dr0 * stepDR) / denom) : 0;
  return new Point(r0 + k * stepR, dr0 + k * stepDR);
}
