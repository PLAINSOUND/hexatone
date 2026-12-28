// Keyboard is the Preact wrapper around the long-lived Keys runtime.
// It mounts the canvas-backed keyboard, keeps a single Keys instance alive
// across prop changes, and forwards changed settings into that runtime.

import { Fragment } from "preact";
import { useRef, useEffect } from "preact/hooks";
import Keys from "./keys.js";
import PropTypes from "prop-types";
import { stopSnapshot } from "../../sequencer_tab/snapshots.js";
import { createSnapshotHighlights } from "./snapshot-highlights.js";

const snapshotPlaybackFields = ["_snapshotHexes", "_snapshotNotes", "_soundingSnapshotHexes",
  "_snapshotGestureVoices", "_snapshotVoiceOwners", "_snapshotCoordSeed", "_snapshotHighlightState"];

const sameArray = (a = [], b = []) => {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
};

const labelsMatchSettings = (labels, settings) => {
  if (!labels || !settings) return true;
  for (const flag of ["degree", "note", "scala", "cents", "heji", "equaves", "no_labels"]) {
    if (!!labels[flag] !== !!settings[flag]) return false;
  }
  return (
    labels.key_labels === settings.key_labels &&
    sameArray(labels.note_names, settings.note_names) &&
    sameArray(labels.scala_names, settings.scala_names) &&
    sameArray(labels.heji_names, settings.heji_names) &&
    labels.heji_anchor_label_eff === settings.heji_anchor_label_eff &&
    labels.heji_anchor_ratio_eff === settings.heji_anchor_ratio_eff &&
    labels.reference_degree === settings.reference_degree &&
    labels.heji_show_cents === settings.heji_show_cents &&
    labels.heji_tempered_only === settings.heji_tempered_only &&
    (labels.heji_frame?.id ?? null) === (settings.heji_frame?.id ?? null)
  );
};

const Keyboard = (props) => {
  const canvas = useRef(null);
  const playbackCanvas = useRef(null);
  const keysRef = useRef(null);
  const appliedLabelSettingsRef = useRef(null);
  const pendingSnapshotPlayback = useRef(null);

  // ── Keys reconstruction ────────────────────────────────────────────────────
  // Runs only when App's settings-impact registry says the keyboard must be
  // reconstructed. Live input/output/color/label updates use imperative paths.
  useEffect(() => {
    const initialSettings = props.colorSettings
      ? { ...props.settings, ...props.colorSettings }
      : props.settings;
    const keys = new Keys(
      canvas.current,
      initialSettings,
      props.synth,
      props.active,
      props.onLatchChange,
      props.onModulationArmChange,
      props.onTakeSnapshot,
      props.inputRuntime,
      props.onFirstInteraction,
      props.tuningRuntime,
      props.onModulationStateChange,
      props.initialModulationLibrary,
      props.onModWheelChange,
    );
    if (pendingSnapshotPlayback.current) {
      Object.assign(keys, pendingSnapshotPlayback.current);
      pendingSnapshotPlayback.current = null;
    }
    keys.keyboardPlays = props.keyboardPlays !== false;
    keys.onCanvasCommand = props.onCanvasCommand ?? null;
    keys.latchTakesPedal = props.latchTakesPedal ?? null;
    keys.lumatoneLEDs = props.lumatoneLedsRef?.current ?? null;
    keys.exquisLEDs = props.exquisLedsRef?.current ?? null;
    keys.exquisExpressionYCenter = props.expressionYCenter?.value ?? props.expressionYCenter;
    keys.linnstrumentLEDs = props.linnstrumentLedsRef?.current ?? null;
    keysRef.current = keys;
    const highlights = createSnapshotHighlights(keys, playbackCanvas.current);
    keys._snapshotHighlights = highlights;
    highlights.setEnabled(props.snapshotHighlightsEnabled);
    // Keys already draws once during construction from props.settings. Avoid an
    // immediate duplicate redraw when labelSettings is the same payload.
    if (props.labelSettings && !labelsMatchSettings(props.labelSettings, props.settings)) {
      keys.updateLabels(props.labelSettings);
    }
    appliedLabelSettingsRef.current = props.labelSettings ?? null;
    if (props.onModulationStateChange && typeof keys.getModulationState === "function") {
      props.onModulationStateChange(keys.getModulationState());
    }
    if (props.onKeysReady) props.onKeysReady(keys);
    // A preset load can replace Keys without changing the memoized colour or
    // input props, so their update effects will not run again. The long-lived
    // Exquis driver still holds the retired map's colours until explicitly
    // refreshed from the replacement map (including its learned anchor).
    if (keys.exquisLEDs?.ready && initialSettings.exquis_led_sync) {
      keys.syncExquisLEDs?.();
    }
    return () => {
      // Sequencer voices belong to playback, not the canvas tuning. Detach them
      // before deconstructing the old surface, then adopt them on the new one.
      pendingSnapshotPlayback.current = Object.fromEntries(snapshotPlaybackFields
        .filter((field) => keys[field] != null).map((field) => [field, keys[field]]));
      highlights.dispose();
      keys._snapshotHexes = [];
      keys._snapshotNotes = [];
      keys._soundingSnapshotHexes = new Set();
      keys._snapshotGestureVoices = new Map();
      keys._snapshotVoiceOwners = new Map();
      keys.lumatoneLEDs = null;
      keys.exquisLEDs = null;
      keys.linnstrumentLEDs = null;
      keys.deconstruct();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- other props are stable callbacks or covered by reconstructionKey
  }, [canvas, props.reconstructionKey]);

  useEffect(() => () => {
    // A real component unmount has no replacement surface to adopt playback.
    const playback = pendingSnapshotPlayback.current;
    if (playback) {
      stopSnapshot([...new Set([...(playback._snapshotHexes ?? []),
        ...(playback._soundingSnapshotHexes ?? [])])]);
      pendingSnapshotPlayback.current = null;
    } else keysRef.current?.stopSnapshot?.();
  }, []);

  useEffect(() => {
    keysRef.current?._snapshotHighlights?.setEnabled(props.snapshotHighlightsEnabled);
  }, [props.snapshotHighlightsEnabled]);

  useEffect(() => {
    if (keysRef.current?.updateInputRuntime) {
      keysRef.current.updateInputRuntime(props.inputRuntime, props.liveInputSettings);
    }
  }, [props.inputRuntime, props.liveInputSettings]);

  useEffect(() => {
    const center = props.expressionYCenter;
    const update = () => {
      const keys = keysRef.current;
      if (!keys) return;
      keys.exquisExpressionYCenter = center?.value ?? center;
      if (keys.controller?.id !== "exquis") return;
      for (const hex of keys._allActiveHexes?.() ?? []) {
        if (!hex.release && hex._exquisRawCC74 != null)
          keys._applyTimbreCC74(hex, hex._exquisRawCC74);
      }
    };
    update();
    center?.changes?.addEventListener("change", update);
    return () => center?.changes?.removeEventListener("change", update);
  }, [props.expressionYCenter]);

  useEffect(() => {
    if (keysRef.current?.ensureMidiInputBinding) {
      keysRef.current.ensureMidiInputBinding();
    }
  }, [props.liveMidiInputPort]);

  useEffect(() => {
    if (keysRef.current?.updateTakeSnapshotHandler) {
      keysRef.current.updateTakeSnapshotHandler(props.onTakeSnapshot);
    }
  }, [props.onTakeSnapshot]);

  useEffect(() => {
    if (!keysRef.current?.ensureMidiInputBinding || typeof window === "undefined") return undefined;
    const refresh = () => keysRef.current?.ensureMidiInputBinding({ force: true });
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const onPageShow = () => refresh();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  // Output/synth changes should not tear down the live keyboard. Existing notes
  // keep their logical hex objects while their output children are reconciled;
  // new notes use the latest synth/output configuration.
  useEffect(() => {
    if (keysRef.current?.updateLiveOutputState) {
      keysRef.current.updateLiveOutputState(props.liveOutputSettings, props.synth);
    }
  }, [props.liveOutputSettings, props.synth]);

  useEffect(() => {
    if (keysRef.current) keysRef.current.onCanvasCommand = props.onCanvasCommand ?? null;
  }, [props.onCanvasCommand]);

  useEffect(() => {
    if (keysRef.current) keysRef.current.latchTakesPedal = props.latchTakesPedal ?? null;
  }, [props.latchTakesPedal]);

  useEffect(() => {
    const keys = keysRef.current;
    if (!keys) return;
    keys.keyboardPlays = props.keyboardPlays !== false;
    if (!keys.keyboardPlays) keys.releaseAllKeyboardNotes?.();
  }, [props.keyboardPlays]);

  useEffect(() => {
    if (keysRef.current) {
      keysRef.current.setMidiLearnMode(!!props.midiLearnActive, props.onAnchorLearn);
    }
  }, [props.midiLearnActive, props.onAnchorLearn]);

  useEffect(() => {
    if (keysRef.current?.setMidiCcLearnMode) {
      keysRef.current.setMidiCcLearnMode(!!props.hakenPedalLearnActive, props.onHakenPedalLearn);
    }
  }, [props.hakenPedalLearnActive, props.onHakenPedalLearn]);

  useEffect(() => {
    if (keysRef.current && props.colorSettings) {
      keysRef.current.updateColors(props.colorSettings);
      if (typeof keysRef.current.scheduleImmediateGridRedraw === "function") {
        keysRef.current.scheduleImmediateGridRedraw();
      }
    }
  }, [props.colorSettings]);

  // Label changes are display-only — update imperatively without reconstructing Keys.
  useEffect(() => {
    if (
      keysRef.current &&
      props.labelSettings &&
      appliedLabelSettingsRef.current !== props.labelSettings
    ) {
      keysRef.current.updateLabels(props.labelSettings);
      appliedLabelSettingsRef.current = props.labelSettings;
    }
  }, [props.labelSettings]);

  return (
    <Fragment>
      <canvas
        ref={canvas}
        tabindex="1"
        className="keyboard"
        hidden={props.hidden}
        aria-hidden={props.hidden ? "true" : undefined}
        onContextMenu={(e) => e.preventDefault()}
      ></canvas>
      <canvas
        ref={playbackCanvas}
        className="keyboard keyboard-playback-overlay"
        hidden={props.hidden || !props.snapshotHighlightsEnabled}
        aria-hidden="true"
      />
    </Fragment>
  );
};

Keyboard.propTypes = {
  snapshotHighlightsEnabled: PropTypes.bool,
  keyboardPlays: PropTypes.bool,
  onCanvasCommand: PropTypes.func,
  latchTakesPedal: PropTypes.func,
  reconstructionKey: PropTypes.string,
  liveInputSettings: PropTypes.object,
  liveOutputSettings: PropTypes.object,
  liveMidiInputPort: PropTypes.object,
  colorSettings: PropTypes.object,
  lumatoneLedsRef: PropTypes.object,
  exquisLedsRef: PropTypes.object,
  linnstrumentLedsRef: PropTypes.object,
  settings: PropTypes.shape({
    keyCodeToCoords: PropTypes.object,
    degree: PropTypes.bool,
    note: PropTypes.bool,
    scala: PropTypes.bool,
    no_labels: PropTypes.bool,
    midiin_device: PropTypes.string,
    midiin_anchor_note: PropTypes.number,
    output: PropTypes.string,
    instrument: PropTypes.string,
    fundamental: PropTypes.number,
    reference_degree: PropTypes.number,
    mts_bulk_mode: PropTypes.string,
    midi: PropTypes.string,
    midi_device: PropTypes.string,
    midi_channel: PropTypes.number,
    midi_mapping: PropTypes.string,
    sysex_auto: PropTypes.bool,
    sysex_type: PropTypes.number,
    device_id: PropTypes.number,
    tuning_map_number: PropTypes.number,
    rSteps: PropTypes.number,
    drSteps: PropTypes.number,
    hexSize: PropTypes.number,
    rotation: PropTypes.number,
    scale: PropTypes.arrayOf(PropTypes.number),
    equivInterval: PropTypes.number,
    equivSteps: PropTypes.number,
    scala_names: PropTypes.arrayOf(PropTypes.string),
    cents: PropTypes.bool,
    note_names: PropTypes.arrayOf(PropTypes.string),
    note_colors: PropTypes.arrayOf(PropTypes.string),
    spectrum_colors: PropTypes.bool,
    fundamental_color: PropTypes.string,
  }).isRequired,
  tuningRuntime: PropTypes.shape({
    scale: PropTypes.arrayOf(PropTypes.number),
    equivInterval: PropTypes.number,
    equivSteps: PropTypes.number,
  }),
  onModulationArmChange: PropTypes.func,
  onModulationStateChange: PropTypes.func,
  onModWheelChange: PropTypes.func,
  expressionYCenter: PropTypes.oneOfType([PropTypes.number, PropTypes.object]),
  onTakeSnapshot: PropTypes.func,
  midiLearnActive: PropTypes.bool,
  onAnchorLearn: PropTypes.func,
  hakenPedalLearnActive: PropTypes.bool,
  onHakenPedalLearn: PropTypes.func,
  synth: PropTypes.object.isRequired,
  hidden: PropTypes.bool,
};

export default Keyboard;
