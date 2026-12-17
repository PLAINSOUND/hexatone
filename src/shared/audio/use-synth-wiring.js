import { createLayerSwitches } from "./layer-switches.js";
/**
 * src/hooks/use-synth-wiring.js
 *
 * Top-level wiring between React settings state and the live synth/keyboard
 * runtime graph.
 *
 * It resolves WebMIDI access, controller/output devices, tuning workspace
 * normalization, and rebuild/update boundaries for the long-lived instrument
 * runtime. It does not render UI; App consumes the configured runtime objects
 * and callbacks it returns.
 */

import { noteMenuWatchEvent } from "../../debug/menu-close-watch.js";
import { useState, useEffect, useCallback, useMemo, useRef } from "preact/hooks";
import { enableMidi } from "../midi/enable-webmidi.js";
import { rememberControllerAnchorForReload } from "../persistence/controller-anchor-reload.js";
import { createFluidSynth } from "./fluidsynth/synth.js";
import { create_composite_synth } from "./composite/index.js";
import { peekFluidSynthEngine, subscribeFluidSynthEngine } from "./fluidsynth/index.js";
import { traceAudioImport } from "./runtime-diagnostics.js";
import { dsfControlsFromSettings } from "./dsf/controls.js";
import { readSampleVolume } from "./sample-volume.js";
import { sampleEnvelopeControlsFromSettings } from "./sample/envelope.js";
import { blocksCanvasKeyboard } from "../ui/canvas-keyboard-focus.js";
import { detectController, getControllerById } from "../controllers/registry.js";
import {
  applyControllerPresetAnchor,
  buildControllerPresetAnchorUpdate,
  hasControllerPresetAnchor,
} from "../controllers/preset-anchors.js";
import {
  saveAnchorFromLearn,
  saveControllerPref,
  loadAnchorSettingsUpdate,
} from "../input/controller-anchor.js";
import { WebMidi } from "../midi/webmidi-runtime.js";
import {
  computeNaturalAnchor,
  computeCenterPitchHz,
  chooseStaticMapCenterMidi,
  computeStaticMapDegree0,
  degree0ToRef,
} from "../tuning/center-anchor.js";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";
import { resolveBulkDumpName } from "../tuning/mts-format.js";
import { REGISTRY_BY_KEY } from "../persistence/settings-registry.js";
import { localBool, localFloat } from "../persistence/storage-utils.js";
import { debugLog, warnLog } from "../../debug/logging.js";
import {
  adoptSampleOutput,
  clearOutputRef as detachOutputRef,
  clearOutputSynthRefs as detachOutputSynthRefs,
  clearSampleOutputs as detachSampleOutputs,
  pruneOutputMap as detachOutputMap,
  runOutputCleanup,
  reclaimFadingOutput,
} from "./output-lifecycle.js";
import { createOutputCandidateRequests } from "./output-candidate.js";
import { completeOutputBuild } from "./output-build.js";
import { setEngineTimingOffsets } from "./engine-timing.js";
import { createOutputPortIdentity } from "./output-port-identity.js";
import {
  monoOutputConfig,
  sampleOutputConfig,
  mtsOutputConfig,
  oscOutputConfig,
  mpeOutputConfig,
  fluidSynthOutputConfig,
} from "./output-config.js";

// Backend teardown must not prevent graph replacement, unmount cleanup or MIDI
// permission reset. Helpers detach ownership and attempt all releases first.
const reportCleanupFailures =
  (action) =>
  (...args) => {
    try {
      return action(...args);
    } catch (error) {
      warnLog("Output cleanup could not complete cleanly:", error);
    }
  };
const clearOutputRef = reportCleanupFailures(detachOutputRef);
const clearOutputSynthRefs = reportCleanupFailures(detachOutputSynthRefs);
const clearSampleOutputs = reportCleanupFailures(detachSampleOutputs);
const pruneOutputMap = reportCleanupFailures(detachOutputMap);
const cleanUpOutputs = reportCleanupFailures(runOutputCleanup);

// Functional updaters for the loading counter. Using a counter (not a boolean)
// lets multiple async operations overlap without prematurely hiding the spinner.
const wait = (l) => l + 1;
const signal = (l) => l - 1;
const MIDI_ACCESS_SESSION_KEY = REGISTRY_BY_KEY.webmidi_access.key;
const midiAccessRank = {
  none: 0,
  basic: 1,
  sysex: 2,
};
let sampleSynthModulePromise = null;
let dsfSynthModulePromise = null;
const loadDsfSynthModule = () => {
  dsfSynthModulePromise ??= traceAudioImport("dsf-backend", "module:src/shared/audio/dsf/index.js",
    () => import("./dsf/index.js")).catch(error => { dsfSynthModulePromise = null; throw error; });
  return dsfSynthModulePromise;
};

// External outputs load when first enabled (at startup when saved settings
// enable them), like DSF and samples, so they stay out of the main chunk.
function lazyOutputModule(label, path, importer) {
  let promise = null;
  let module = null;
  const load = () => (promise ??= traceAudioImport(label, `module:${path}`, importer)
    .then(loaded => (module = loaded))
    .catch(error => { promise = null; throw error; }));
  load.peek = () => module;
  return load;
}
const loadMtsModule = lazyOutputModule("mts-output", "src/shared/audio/mts/index.js", () => import("./mts/index.js"));
const loadMpeModule = lazyOutputModule("mpe-output", "src/shared/audio/mpe/index.js", () => import("./mpe/index.js"));
const loadMonoModule = lazyOutputModule("mono-output", "src/shared/audio/mono/index.js", () => import("./mono/index.js"));
const loadOscModule = lazyOutputModule("osc-output", "src/shared/audio/osc/index.js", () => import("./osc/index.js"));

const loadSampleSynthModule = async () => {
  sampleSynthModulePromise ??= traceAudioImport("samples-backend", "module:src/shared/audio/sample/index.js",
    () => import("./sample/index.js"));
  return sampleSynthModulePromise;
};

const MIDI_PORT_RESET = {
  midiin_device: "OFF",
  midi_device: "OFF",
  mts_bulk_device: "OFF",
  mpe_device: "OFF",
  mono_device: "OFF",
  fluidsynth_device: "",
  fluidsynth_channel: -1,
};

const snapshotWebMidiPorts = () => {
  if (!WebMidi?.enabled) return null;
  return WebMidi.interface ?? null;
};

export const deriveOscVolumes = (settings) => {
  if (Array.isArray(settings.osc_volumes) && settings.osc_volumes.length === 4) {
    return settings.osc_volumes;
  }
  return [
    localFloat(REGISTRY_BY_KEY.osc_volume_pluck.key, settings.osc_volume_pluck ?? 0.5),
    localFloat(REGISTRY_BY_KEY.osc_volume_buzz.key, settings.osc_volume_buzz ?? 0.5),
    localFloat(REGISTRY_BY_KEY.osc_volume_formant.key, settings.osc_volume_formant ?? 0.5),
    localFloat(REGISTRY_BY_KEY.osc_volume_saw.key, settings.osc_volume_saw ?? 0.5),
  ];
};

export const deriveOscReleaseEnvelope = (settings) =>
  Math.max(
    0,
    Math.min(
      1,
      localFloat(REGISTRY_BY_KEY.osc_releaseEnvelope.key, settings.osc_releaseEnvelope ?? 0.5),
    ),
  );

export const deriveOscReleaseTime = (settings) =>
  Math.max(
    0.001,
    Math.min(
      4,
      localFloat(
        REGISTRY_BY_KEY.osc_releaseTime.key,
        settings.osc_releaseTime ?? 0.25,
      ),
    ),
  );

export const deriveOscReleaseRasterOnly = (settings) =>
  localBool(
    REGISTRY_BY_KEY.osc_releaseRasterOnly.key,
    settings.osc_releaseRasterOnly ?? REGISTRY_BY_KEY.osc_releaseRasterOnly.default,
  );

export const deriveOscRetriggerBuzzFormant = (settings) =>
  localBool(
    REGISTRY_BY_KEY.osc_retrigger_buzz_formant.key,
    settings.osc_retrigger_buzz_formant ?? REGISTRY_BY_KEY.osc_retrigger_buzz_formant.default,
  );

function readOscRuntimeControls(settings, switches) {
  return {
    volumes: deriveOscVolumes(settings).map(switches.volume),
    releaseEnvelope: deriveOscReleaseEnvelope(settings),
    releaseTime: deriveOscReleaseTime(settings),
    rasterOnly: deriveOscReleaseRasterOnly(settings),
    retrigger: deriveOscRetriggerBuzzFormant(settings),
  };
}

function applyOscRuntimeControls(synth, controls) {
  controls.volumes.forEach((value, index) => synth?.setLayerVolume?.(index, value));
  synth?.setReleaseEnvelope?.(controls.releaseEnvelope);
  synth?.setReleaseTime?.(controls.releaseTime);
  synth?.setReleaseRasterOnly?.(controls.rasterOnly);
  synth?.setRetriggerBuzzFormant?.(controls.retrigger);
}

export const resolveInputController = (input, controllerOverrideId = "auto") => {
  if (controllerOverrideId && controllerOverrideId !== "auto") {
    return getControllerById(controllerOverrideId) ?? getControllerById("generic");
  }
  if (!input?.name) return getControllerById("generic");
  return detectController(input.name.toLowerCase()) ?? getControllerById("generic");
};

export const resolveControllerPrefsTarget = (input, controllerOverrideId = "auto") => {
  if (controllerOverrideId && controllerOverrideId !== "auto") {
    return getControllerById(controllerOverrideId);
  }
  if (!input?.name) return getControllerById("generic");
  return detectController(input.name.toLowerCase()) ?? getControllerById("generic");
};

export const applyPresetControllerAnchor = (settings, controllerId, anchorUpdate = {}) => {
  return applyControllerPresetAnchor(settings, controllerId, anchorUpdate);
};

export const hasExplicitPresetControllerAnchor = (settings, controllerId) => {
  return hasControllerPresetAnchor(settings, controllerId);
};

export const buildPresetControllerAnchorUpdate = (controllerId, note, channel = 1) => {
  return buildControllerPresetAnchorUpdate(controllerId, note, channel);
};

const normalizeMidiPortName = (name = "") =>
  String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const midiPortNameSimilarity = (a = "", b = "") => {
  const left = normalizeMidiPortName(a);
  const right = normalizeMidiPortName(b);
  if (!left || !right) return 0;
  if (left === right) return 1000;
  if (left.includes(right) || right.includes(left)) return 900;

  const ignored = new Set(["midi", "port", "input", "output", "usb", "device"]);
  const leftTokens = new Set(left.split(/\s+/).filter((token) => token && !ignored.has(token)));
  const rightTokens = right.split(/\s+/).filter((token) => token && !ignored.has(token));
  return rightTokens.reduce((score, token) => score + (leftTokens.has(token) ? 1 : 0), 0);
};

const lumatonePortPriority = (port, selectedInput = null) => {
  const name = port?.name?.toLowerCase() ?? "";
  const inputName = selectedInput?.name?.toLowerCase() ?? "";
  const isMidiFunction = name.includes("midi function");
  const inputIsMidiFunction = inputName.includes("midi function");

  if (inputIsMidiFunction && isMidiFunction) return 0;
  if (isMidiFunction) return 1;
  if (name.includes("lumatone")) return 2;
  return 3;
};

export const resolveBidirectionalControllerOutputPort = (
  outputs,
  selectedInput,
  controller,
  overridePortId = null,
) => {
  if (!outputs) return null;
  if (overridePortId) {
    const overridePort = outputs.get(overridePortId) ?? null;
    if (overridePort) return overridePort;
  }
  if (!controller) return null;

  const rankedOutputs = Array.from(outputs.values()).map((output, index) => ({ output, index }));
  const detectedMatch =
    rankedOutputs
      .filter(({ output }) => controller.detect(output.name?.toLowerCase() ?? ""))
      .sort(
        (a, b) =>
          lumatonePortPriority(a.output, selectedInput) -
            lumatonePortPriority(b.output, selectedInput) ||
          midiPortNameSimilarity(b.output.name, selectedInput?.name) -
            midiPortNameSimilarity(a.output.name, selectedInput?.name) ||
          a.index - b.index,
      )[0]?.output ?? null;
  if (detectedMatch) return detectedMatch;

  const bestNameMatch =
    rankedOutputs
      .map(({ output, index }) => ({
        output,
        index,
        similarity: midiPortNameSimilarity(output.name, selectedInput?.name),
      }))
      .sort((a, b) => b.similarity - a.similarity || a.index - b.index)[0] ?? null;

  // If a manually selected controller geometry is routed through a generic USB
  // MIDI interface like UM-ONE, the output name may not identify the controller
  // at all. A strong same-name match to the selected input is a safe fallback.
  if (bestNameMatch && bestNameMatch.similarity >= 900) return bestNameMatch.output;
  return null;
};

export const resolveLumatoneOutputPort = (outputs, selectedInput, overridePortId = null) =>
  resolveBidirectionalControllerOutputPort(
    outputs,
    selectedInput,
    getControllerById("lumatone"),
    overridePortId,
  );

export const resolveReservedHakenOutputId = (midi, settings, activeInputControllerId = null) => {
  if (!midi || activeInputControllerId !== "hakenaudio") return null;
  if (!settings.midiin_device || settings.midiin_device === "OFF") return null;
  const rawIn = midi.inputs.get(settings.midiin_device);
  if (!rawIn) return null;
  const ctrl = resolveInputController(rawIn, settings.midiin_controller_override);
  if (!ctrl || ctrl.id !== "hakenaudio") return null;
  const rawOut = resolveBidirectionalControllerOutputPort(
    midi.outputs,
    rawIn,
    ctrl,
    settings.hakenaudio_out_port ?? null,
  );
  return rawOut?.id ?? null;
};

export const deriveTuningRuntime = (settings) => {
  if (!settings.scale || !Array.isArray(settings.scale) || settings.scale.length === 0) {
    return null;
  }

  const workspaceRuntime = normalizeWorkspaceForKeys(
    createScaleWorkspace({
      scale: settings.scale,
      reference_degree: settings.reference_degree,
      fundamental: settings.fundamental,
    }),
  );
  const { scale, equivInterval } = workspaceRuntime;
  const degree0toRefAsArray = degree0ToRef(settings.reference_degree, scale);

  return {
    scale,
    equivInterval,
    degree0toRefAsArray,
    name: settings.name,
    fundamental: settings.fundamental,
  };
};

export const deriveOutputRuntime = (settings, midi, tuningRuntime) => {
  const outputs = [];
  const midiVelocity = settings.midi_velocity;

  if (
    settings.output_mts &&
    midi &&
    settings.midi_device !== "OFF" &&
    settings.midi_channel >= 0 &&
    settings.midi_mapping &&
    settings.midi_mapping !== "MTS_BULK" &&
    typeof midiVelocity === "number"
  ) {
    outputs.push({
      family: "mts",
      allocationMode: settings.midi_mapping === "MTS2" ? "mts2" : "mts1",
      transportMode: "single_note_realtime",
      output: midi.outputs.get(settings.midi_device),
      channel: settings.midi_channel,
      velocity: midiVelocity,
      deviceId: settings.device_id ?? 127,
      mapNumber: settings.tuning_map_number ?? 0,
      isFluidsynthMirror: false,
      anchorNote: settings.midiin_anchor_note,
      sysexType: settings.sysex_type,
      pitchBendRange: settings.midi_wheel_semitones ?? 2,
    });
  }

  const fluidsynthOutputObj =
    midi && settings.fluidsynth_device ? midi.outputs.get(settings.fluidsynth_device) : null;
  const mtsPortIsFluidsynth =
    fluidsynthOutputObj && settings.midi_device === settings.fluidsynth_device;
  if (
    settings.output_mts &&
    fluidsynthOutputObj &&
    !mtsPortIsFluidsynth &&
    settings.fluidsynth_channel >= 0 &&
    typeof midiVelocity === "number"
  ) {
    outputs.push({
      family: "mts",
      allocationMode: "mts1",
      transportMode: "single_note_realtime",
      output: fluidsynthOutputObj,
      channel: settings.fluidsynth_channel,
      velocity: midiVelocity,
      deviceId: settings.device_id ?? 127,
      mapNumber: (settings.fluidsynth_channel + 1) & 0x7f,
      isFluidsynthMirror: true,
      anchorNote: settings.midiin_anchor_note,
      sysexType: settings.sysex_type,
      pitchBendRange: settings.midi_wheel_semitones ?? 2,
    });
  }

  if (
    settings.output_mts_bulk &&
    midi &&
    settings.mts_bulk_device &&
    settings.mts_bulk_device !== "OFF" &&
    settings.mts_bulk_channel >= 0 &&
    typeof midiVelocity === "number" &&
    tuningRuntime
  ) {
    const isStaticMode = settings.mts_bulk_mode === "static";
    const bulkAnchor = isStaticMode
      ? computeStaticMapDegree0(
          chooseStaticMapCenterMidi(
            computeCenterPitchHz(
              tuningRuntime.fundamental,
              tuningRuntime.degree0toRefAsArray[0],
              tuningRuntime.scale,
              tuningRuntime.equivInterval,
              settings.center_degree,
            ),
          ),
          settings.center_degree,
        )
      : computeNaturalAnchor(
          tuningRuntime.fundamental,
          tuningRuntime.degree0toRefAsArray[0],
          tuningRuntime.scale,
          tuningRuntime.equivInterval,
          settings.center_degree,
        );
    outputs.push({
      family: "mts",
      allocationMode: isStaticMode ? "static_map" : "mts1",
      transportMode: isStaticMode ? "bulk_static_map" : "bulk_dynamic_map",
      output: midi.outputs.get(settings.mts_bulk_device),
      channel: settings.mts_bulk_channel,
      velocity: midiVelocity,
      deviceId: settings.mts_bulk_device_id ?? 127,
      mapNumber: settings.mts_bulk_tuning_map_number ?? 0,
      mapName: resolveBulkDumpName(
        settings.mts_bulk_tuning_map_name,
        settings.short_description,
        settings.name,
      ),
      anchorNote: bulkAnchor,
      sysexType: 126,
      pitchBendRange: settings.midi_wheel_semitones ?? 2,
    });
  }

  return {
    outputs,
    fluidsynthOutputObj,
    mtsPortIsFluidsynth,
  };
};

export const resolveOctaveShortcutAction = (event, inputFocused = false) => {
  if (inputFocused) return null;
  if (!event.shiftKey) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.repeat) return null;

  switch (event.code) {
    case "ArrowUp":
      return { type: "shift", dir: 1 };
    case "ArrowDown":
      return { type: "shift", dir: -1 };
    case "ArrowLeft":
      return { type: "mode", deferred: true };
    case "ArrowRight":
      return { type: "mode", deferred: false };
    default:
      return null;
  }
};

/**
 * Manages all synth and MIDI lifecycle for the app:
 *   - Web MIDI initialisation and device-change tracking
 *   - Synth creation/teardown whenever settings or MIDI state changes
 *   - Octave-shift helpers
 *   - Volume control and anchor-note learning
 *   - Imperative propagation of fundamental changes to the live Keys canvas
 *
 * @param {object}   settings          - Current app settings
 * @param {function} setSettings       - Settings updater (used by onAnchorLearn)
 * @param {object}   options
 * @param {boolean}  options.ready             - True once the app is initialised
 * @param {boolean}  options.userHasInteracted - True after the first user gesture
 * @param {object}   options.keysRef           - Ref to the live Keys canvas instance
 * @param {object}   options.synthRef          - Ref kept in sync with the live synth
 * @param {boolean}  options.deferSampleActivation - Delay browser sample synth construction
 *                                                   until after first gesture
 *
 * @returns {{ synth, midi, midiTick, loading, midiLearnActive, setMidiLearnActive,
 *             octaveTranspose, octaveDeferred,
 *             shiftOctave, toggleOctaveDeferred,
 *             onVolumeChange, onAnchorLearn }}
 */
const useSynthWiring = (
  settings,
  setSettings,
  { ready, userHasInteracted, keysRef, synthRef, soundSessionRef, patchTransitionRef, patchRevision, deferSampleActivation = false },
) => {
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  const [fluidBank, setFluidBank] = useState(null);
  useEffect(() => {
    if (!settings.output_fluidsynth) { setFluidBank(null); return; }
    const sync = (engine, reason) => {
      if (reason === "cache") return;
      if (engine?.soundfontId == null) { setFluidBank(null); return; }
      setFluidBank(previous => previous && previous.output === engine.output && previous.id === engine.soundfontId &&
        reason !== "bank-selected" ? previous : { output: engine.output, id: engine.soundfontId });
    };
    sync(peekFluidSynthEngine());
    return subscribeFluidSynthEngine(sync);
  }, [settings.output_fluidsynth]);
  const [synth, setSynth] = useState(null);
  const [readySampleInstrument, setReadySampleInstrument] = useState(null);
  const [midi, setMidi] = useState(null);
  const [midiAccess, setMidiAccess] = useState("none");
  const [midiAccessError, setMidiAccessError] = useState(null);
  const [midiLearnActive, setMidiLearnActive] = useState(false);
  const [hakenPedalLearnActive, setHakenPedalLearnActive] = useState(false);
  // Incremented on every MIDI onstatechange so dependent effects re-run when
  // devices connect or disconnect (e.g. FluidSynth starting after page load).
  const [midiTick, setMidiTick] = useState(0);
  // Counter so multiple overlapping async operations don't prematurely hide
  // the loading spinner (see wait / signal helpers above).
  const [loading, setLoading] = useState(0);
  const [startingPatchAudio, setStartingPatchAudio] = useState(false);
  const [enginesLoading, setEnginesLoading] = useState(0);
  const [engineStartupErrors, setEngineStartupErrors] = useState([]);
  const [audioRetryRevision, setAudioRetryRevision] = useState(0);
  const audioRetryRef = useRef(null);
  const audioRetryGenerationRef = useRef(0);
  const retryAudioOutputs = (signal) => {
    if (signal?.aborted) return Promise.reject(new Error("Audio initialisation cancelled"));
    if (audioRetryRef.current) return audioRetryRef.current.promise;
    let resolve;
    const promise = new Promise((finish) => { resolve = finish; });
    audioRetryRef.current = { promise, resolve, errors: [] };
    const request = audioRetryRef.current;
    const cancel = () => {
      if (audioRetryRef.current !== request) return;
      audioRetryRef.current = null;
      audioRetryGenerationRef.current += 1;
      // Abandon pending candidate requests; stale builds cannot publish them.
      oscRequestsRef.current.cancelAll();
      dsfRequestsRef.current.cancelAll();
      dsfRequestsRef.current = createOutputCandidateRequests();
      sampleRequestsRef.current = createOutputCandidateRequests();
      midiRequestsRef.current = createOutputCandidateRequests();
      fluidRequestsRef.current = createOutputCandidateRequests();
      oscRequestsRef.current = createOutputCandidateRequests();
      resolve({ errors: [{ phase: "initialisation", error: "Audio initialisation cancelled" }] });
    };
    signal?.addEventListener("abort", cancel, { once: true });
    void promise.then(() => signal?.removeEventListener("abort", cancel));
    setAudioRetryRevision((revision) => revision + 1);
    return promise;
  };
  const [octaveTranspose, setOctaveTranspose] = useState(0);
  const [octaveDeferred, setOctaveDeferred] = useState(
    () => sessionStorage.getItem("octave_deferred") !== "false",
  );
  const patchUpdate = patchTransitionRef?.current;
  const dsfSynthRef = useRef({ key: null, synth: null });
  const dsfControlsRef = useRef(null);
  dsfControlsRef.current ??= dsfControlsFromSettings(settings);
  const applyDsfControls = useCallback((controls) => {
    dsfControlsRef.current = controls;
    dsfSynthRef.current.synth?.setControls(controls);
  }, []);
  const dsfRequestsRef = useRef(null);
  if (!dsfRequestsRef.current) dsfRequestsRef.current = createOutputCandidateRequests();
  useEffect(() => {
    if (!patchUpdate) applyDsfControls(dsfControlsFromSettings(soundSessionRef?.current?.settings(settings) ?? settings));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only committed DSF controls affect the engine.
  }, [
    settings.dsf_partials, settings.dsf_timbre, settings.dsf_timbreTiltFrequency, settings.dsf_timbreTiltAmount, settings.dsf_attack, settings.dsf_decay, settings.dsf_sustain, settings.dsf_release,
    settings.dsf_volumeEnvelope, settings.dsf_timbreEnvelope,
    settings.dsf_timbrePeakOffset, settings.dsf_timbreLag, settings.dsf_releaseAmount, settings.dsf_releaseSpeed, settings.dsf_releaseDuration, settings.dsf_timbreAttack, settings.dsf_timbreDecay, settings.dsf_timbreSustainOffset, settings.dsf_timbreRelease,
    settings.dsf_volume, settings.dsf_velocity, settings.dsf_velocityToVolume, settings.dsf_velocityToTimbre, settings.dsf_velocityToAttack, settings.dsf_releaseVelocity, settings.dsf_releaseVelocityToRelease, settings.dsf_iso226, settings.dsf_expressionMode, settings.dsf_generateYZ, settings.dsf_pressureToVolume, settings.dsf_pressureToVolumeCurve, settings.dsf_pressureToTimbre, settings.dsf_expressionY,
    settings.dsf_phase, settings.dsf_phaseRandom, settings.dsf_phaseCompensation, settings.dsf_pressureToPhase,
  ]);
  const sampleSynthRef = useRef({ key: null, synth: null });
  const retiringSampleSynthsRef = useRef(new Set());
  const retiringPatchSynthsRef = useRef(new Set());
  const retirementTimerRef = useRef(null);
  const retirePatchOutput = (ref) => {
    const synth = ref.current.synth;
    if (!synth) return;
    ref.current = { key: null, synth: null };
    retiringPatchSynthsRef.current.add(synth);
    if (retirementTimerRef.current != null) return;
    retirementTimerRef.current = setInterval(() => {
      for (const retired of retiringPatchSynthsRef.current) {
        if (synthRef.current?.childSynths?.().includes(retired) || retired.hasVoices?.()) continue;
        retiringPatchSynthsRef.current.delete(retired);
        retired.shutdown?.();
      }
      if (!retiringPatchSynthsRef.current.size) {
        clearInterval(retirementTimerRef.current);
        retirementTimerRef.current = null;
      }
    }, 500);
  };
  const mpeSynthRef = useRef({ key: null, synth: null });
  const monoSynthRef = useRef({ key: null, synth: null });
  const mtsSynthsRef = useRef(new Map());
  const fluidSynthsRef = useRef(new Map());
  const oscSynthRef = useRef({ key: null, synth: null });
  const warmOscSynthRef = useRef({ key: null, synth: null });
  const warmSampleSynthRef = useRef({ key: null, synth: null });
  const applySampleEnvelope = useCallback((controls) => {
    sampleSynthRef.current.synth?.setEnvelope?.(controls);
    warmSampleSynthRef.current.synth?.setEnvelope?.(controls);
  }, []);
  const unavailablePatchBankRef = useRef(null);
  const warmFluidSynthRef = useRef({ key: null, synth: null });
  const midiRequestRef = useRef(null);
  const midiDisableRef = useRef(null);
  const midiPermissionGenerationRef = useRef(0);
  const midiPortsChangedListenerRef = useRef(null);
  const mountedRef = useRef(true);
  const sampleRequestsRef = useRef(null);
  if (!sampleRequestsRef.current) sampleRequestsRef.current = createOutputCandidateRequests();
  const midiRequestsRef = useRef(null);
  if (!midiRequestsRef.current) midiRequestsRef.current = createOutputCandidateRequests();
  const fluidRequestsRef = useRef(null);
  if (!fluidRequestsRef.current) fluidRequestsRef.current = createOutputCandidateRequests();
  const oscRequestsRef = useRef(null);
  if (!oscRequestsRef.current) oscRequestsRef.current = createOutputCandidateRequests();
  const oscSwitches = useRef(null);
  if (!oscSwitches.current) oscSwitches.current = createLayerSwitches();
  const oscRuntimeControlsRef = useRef(null);
  const [oscBrightness] = useState(() => ({
    value: Math.max(0, Math.min(1, localFloat("osc_brightness", 0.2))),
    changes: new EventTarget(),
  }));
  const updateOscBrightnessDisplay = useCallback(value => {
    if (oscBrightness.value === value) return;
    oscBrightness.value = value;
    oscBrightness.changes.dispatchEvent(new Event("change"));
  }, [oscBrightness]);
  if (!oscRuntimeControlsRef.current)
    oscRuntimeControlsRef.current = readOscRuntimeControls(settings, oscSwitches.current);
  const outputPortIdentityRef = useRef(null);
  if (!outputPortIdentityRef.current) outputPortIdentityRef.current = createOutputPortIdentity();

  const clearAllOutputSynthRefs = useCallback((preserveWarm = false) => {
    oscRequestsRef.current.cancelAll();
    dsfRequestsRef.current.cancelAll();
    if (!preserveWarm) {
      clearInterval(retirementTimerRef.current);
      retirementTimerRef.current = null;
      for (const retired of retiringPatchSynthsRef.current) retired.shutdown?.({ panic: true });
      retiringPatchSynthsRef.current.clear();
      clearOutputRef(warmSampleSynthRef, { panic: true });
      clearOutputRef(warmFluidSynthRef, { panic: true });
      clearOutputRef(warmOscSynthRef, { panic: true });
      if (oscSynthRef.current.synth?.pauseOutput) clearOutputRef(oscSynthRef, { panic: true });
    }
    clearOutputSynthRefs({
      activeRefs: [dsfSynthRef, sampleSynthRef, oscSynthRef, mpeSynthRef, monoSynthRef],
      mapRefs: [mtsSynthsRef, fluidSynthsRef],
      retiringSamplesRef: retiringSampleSynthsRef,
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAllOutputSynthRefs();
    };
  }, [clearAllOutputSynthRefs]);

  const clearMidiSelections = useCallback(() => {
    Object.entries(MIDI_PORT_RESET).forEach(([key, value]) => {
      sessionStorage.setItem(key, String(value));
    });
    setSettings((prev) => ({ ...prev, ...MIDI_PORT_RESET }));
  }, [setSettings]);

  // ── MIDI access ─────────────────────────────────────────────────────────────

  const ensureMidiAccess = useCallback(
    async ({ sysex = false } = {}) => {
      const generation = midiPermissionGenerationRef.current;
      const disabling = midiDisableRef.current;
      if (disabling) await disabling;
      if (generation !== midiPermissionGenerationRef.current) return false;
      const targetAccess = sysex ? "sysex" : "basic";
      if (
        !disabling &&
        WebMidi.enabled &&
        midiAccessRank[midiAccess] >= midiAccessRank[targetAccess]
      )
        return true;
      if (!navigator.requestMIDIAccess) {
        setMidiAccessError("Web MIDI is not available in this browser.");
        return false;
      }
      if (midiRequestRef.current && midiRequestRef.current.target === targetAccess) {
        return midiRequestRef.current.promise;
      }

      const request = (async () => {
        setMidiAccessError(null);
        try {
          const enabledWebMidi = await enableMidi({ sysex });
          if (generation !== midiPermissionGenerationRef.current) return false;
          const midiAccessObj = enabledWebMidi?.interface ?? WebMidi.interface;
          if (!midiAccessObj) throw new Error("WebMidi did not expose its MIDI access interface.");
          debugLog("midi", sysex ? "Web MIDI API with sysex is ready!" : "Web MIDI API is ready!");
          midiPortsChangedListenerRef.current?.();
          const refreshMidiPorts = (event) => {
            noteMenuWatchEvent("MIDI ports changed", event?.port?.name ?? event?.type ?? "");
            setMidiTick((t) => t + 1);
          };
          const webMidiPortsListener = WebMidi.addListener("portschanged", refreshMidiPorts);
          // Firefox may add a native port in the closed state. WebMidi.js only
          // synthesizes `portschanged` for a narrower set of state/connection
          // combinations, so also observe the underlying MIDIAccess directly.
          // addEventListener coexists with WebMidi.js's own onstatechange hook.
          midiAccessObj.addEventListener?.("statechange", refreshMidiPorts);
          midiPortsChangedListenerRef.current = () => {
            webMidiPortsListener?.remove?.();
            midiAccessObj.removeEventListener?.("statechange", refreshMidiPorts);
          };
          setMidi(midiAccessObj);
          setMidiAccess(targetAccess);
          sessionStorage.setItem(MIDI_ACCESS_SESSION_KEY, targetAccess);
          return true;
        } catch (err) {
          if (generation !== midiPermissionGenerationRef.current) return false;
          warnLog("Web MIDI could not initialise:", err);
          if (midiAccessRank[midiAccess] > midiAccessRank.none) {
            sessionStorage.setItem(MIDI_ACCESS_SESSION_KEY, midiAccess);
          } else {
            sessionStorage.removeItem(MIDI_ACCESS_SESSION_KEY);
          }
          setMidiAccessError(
            sysex ? "MIDI SysEx access was not granted." : "MIDI access was not granted.",
          );
          return false;
        } finally {
          if (generation === midiPermissionGenerationRef.current) midiRequestRef.current = null;
        }
      })();

      midiRequestRef.current = { target: targetAccess, promise: request };
      return request;
    },
    [midiAccess],
  );

  const disableMidiAccess = useCallback(
    async ({ reenableBasic = false, clearSelections = true } = {}) => {
      midiPermissionGenerationRef.current += 1;
      if (midiDisableRef.current) return midiDisableRef.current;
      const pendingAccess = midiRequestRef.current?.promise;
      // Stop output engines while their ports are still usable. All MIDI routes
      // are closing here, so queued attacks may safely be cancelled per port.
      cleanUpOutputs([...(midi?.outputs.values() ?? [])].map((output) => () => output.clear?.()));
      clearOutputRef(mpeSynthRef, { disconnected: true });
      clearOutputRef(monoSynthRef, { disconnected: true });
      pruneOutputMap(mtsSynthsRef);
      cleanUpOutputs([() => keysRef.current?.disconnectMidiInput?.()]);
      if (clearSelections) clearMidiSelections();
      setMidi(null);
      setMidiAccess("none");
      setMidiAccessError(null);
      midiRequestRef.current = null;
      midiPortsChangedListenerRef.current?.();
      midiPortsChangedListenerRef.current = null;
      sessionStorage.setItem(MIDI_ACCESS_SESSION_KEY, "none");
      const closing = (async () => {
        try {
          // An earlier permission prompt may still be resolving. It must finish
          // before disable, and cannot publish its obsolete access state.
          if (pendingAccess) await pendingAccess;
          await WebMidi.disable?.();
        } catch (err) {
          warnLog("Web MIDI disable could not complete cleanly:", err);
        }
      })();
      midiDisableRef.current = closing;
      await closing;
      if (midiDisableRef.current === closing) midiDisableRef.current = null;
      if (reenableBasic) {
        return ensureMidiAccess({ sysex: false });
      }
      return true;
    },
    [clearMidiSelections, ensureMidiAccess, keysRef, midi],
  );

  useEffect(
    () => () => {
      midiPortsChangedListenerRef.current?.();
      midiPortsChangedListenerRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (midi || midiDisableRef.current) return;
    const recoveredMidi = snapshotWebMidiPorts();
    if (!recoveredMidi) return;
    setMidi(recoveredMidi);
    setMidiTick((current) => current + 1);
    setMidiAccess((current) => {
      if (current !== "none") return current;
      return settings.webmidi_sysex_enabled ? "sysex" : "basic";
    });
  }, [midi, settings.webmidi_sysex_enabled]);

  useEffect(() => {
    if (midiAccess !== "none" || midi) return;
    if (!settings.webmidi_enabled) return;

    let cancelled = false;
    const wantsSysex = !!settings.webmidi_sysex_enabled;

    ensureMidiAccess({ sysex: wantsSysex }).then((ok) => {
      if (cancelled || ok) return;
      setSettings(
        (prev) => {
          if (!prev.webmidi_enabled && !prev.webmidi_sysex_enabled) return prev;
          return {
            ...prev,
            webmidi_enabled: false,
            webmidi_sysex_enabled: false,
          };
        },
        { updateUrl: false },
      );
    });

    return () => {
      cancelled = true;
    };
  }, [
    ensureMidiAccess,
    midi,
    midiAccess,
    setSettings,
    settings.webmidi_enabled,
    settings.webmidi_sysex_enabled,
  ]);

  // ── Reconstruction boundary contract ────────────────────────────────────────
  //
  // This block documents which settings changes trigger which kind of update.
  // It is the single source of truth for reactivity decisions in this file.
  // Before adding a new setting to ANY dependency array below, classify it here.
  //
  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ OUTPUT GRAPH REBUILD                                                    │
  // │ Reuses unchanged engines and creates/removes changed engines in parallel.│
  // │ Existing logical notes reconcile their child voices into the new graph. │
  // │ Controlled by the main useEffect dependency array (lines below).        │
  // │                                                                         │
  // │  Tuning/pitch (all outputs depend on these):                            │
  // │    instrument          — sample buffers must be reloaded                │
  // │    fundamental         — root pitch changes all MTS calculations        │
  // │    reference_degree    — changes offset between scale degree 0 and ref  │
  // │    center_degree       — changes static bulk map anchor calculation     │
  // │    scale               — changes all per-note pitch values              │
  // │                                                                         │
  // │  MTS real-time output:                                                  │
  // │    output_mts          — enable/disable the real-time MTS engine        │
  // │    midi_device         — output port changes require new synth object   │
  // │    midi_channel        — channel is baked into the synth at creation    │
  // │    midi_mapping        — MTS1 vs MTS2 allocation mode                   │
  // │    midi_velocity       — velocity is baked into the output config       │
  // │    device_id           — MTS sysex device ID (broadcast vs addressed)   │
  // │    tuning_map_number   — MTS map slot to write                          │
  // │    sysex_type          — sysex type byte (126 vs 127)                   │
  // │    fluidsynth_device   — FluidSynth mirror port                         │
  // │    fluidsynth_channel  — FluidSynth mirror channel                      │
  // │                                                                         │
  // │  MTS bulk dump output:                                                  │
  // │    output_mts_bulk     — enable/disable the bulk dump engine            │
  // │    mts_bulk_device     — output port (new port = new synth object)      │
  // │    mts_bulk_mode       — dynamic vs static changes allocation strategy  │
  // │    mts_bulk_channel    — MIDI channel for note-on after bulk dump       │
  // │    mts_bulk_device_id  — device ID in bulk dump sysex header            │
  // │    mts_bulk_tuning_map_number — map slot in bulk dump header            │
  // │    mts_bulk_tuning_map_name   — map name string in bulk dump payload    │
  // │                                                                         │
  // │  MPE output:                                                            │
  // │    output_mpe          — enable/disable MPE engine                      │
  // │    mpe_device          — output port                                    │
  // │    midiin_mpe_manager_ch — MPE zone manager channel                     │
  // │    mpe_lo_ch           — first member channel                           │
  // │    mpe_hi_ch           — last member channel                            │
  // │    mpe_pitchbend_range — pitch bend range baked at MPE init             │
  // │    mpe_mode            — Ableton workaround vs standard MPE             │
  // │    midiin_anchor_note  — constructor anchor for MPE and legacy MTS       │
  // │                                                                         │
  // │  OSC output:                                                            │
  // │    output_osc          — enable/disable OSC WebSocket bridge            │
  // │    osc_bridge_url / osc_synth_names — connection and layer identity      │
  // │                                                                         │
  // │  MIDI state:                                                            │
  // │    midi                — MIDI access object (initial grant or revoke)   │
  // │    midiTick            — incremented on every device connect/disconnect │
  // └─────────────────────────────────────────────────────────────────────────┘
  //
  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ LIVE RUNTIME TRANSPORT / PERFORMANCE CONTROLS                           │
  // │ Imperative actions on the currently running live system.                │
  // │ These should preserve note continuity and avoid broad app reactivity    │
  // │ during continuous interaction.                                          │
  // │                                                                         │
  // │    sample volume/mute   → synthRef.current.setVolume()                  │
  // │    OSC layer faders     → oscSynth.setLayerVolume()                     │
  // │    auto-send map        → keysRef.current.mtsSendMap()                  │
  // │    OCT / sustain / mod  → handled in Keys live runtime                  │
  // └─────────────────────────────────────────────────────────────────────────┘
  //
  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ OUTPUT-RUNTIME ARCHITECTURE CONTROLS                                    │
  // │ These choose how tuning/output is realized, rather than acting like     │
  // │ simple transport knobs. Examples: MTS Dynamic vs Static, output family  │
  // │ toggles, output port selection, and direct-map transport parameters.    │
  // └─────────────────────────────────────────────────────────────────────────┘
  //
  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ CANVAS UPDATE PATH (may accompany an output rebuild)                    │
  // │ Imperative call to keysRef.current — bypasses React render.             │
  // │                                                                         │
  // │    fundamental         → keysRef.current.updateFundamental()            │
  // │                          Redraws note labels on the hex grid.           │
  // │    note_colors         → handled in hooks/use-settings-change.js        │
  // │    spectrum_colors     → handled in hooks/use-settings-change.js        │
  // │    fundamental_color   → handled in hooks/use-settings-change.js        │
  // └─────────────────────────────────────────────────────────────────────────┘
  //
  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ AUTO-SEND TRIGGER (no synth rebuild, no canvas redraw)                  │
  // │ RAF-debounced call to keysRef.current.mtsSendMap().                     │
  // │ Only fires when output_mts_bulk + mts_bulk_mode=static +                │
  // │ mts_bulk_sysex_auto.                                                    │
  // │                                                                         │
  // │    mts_bulk_sysex_auto       — turning auto-send on should send now     │
  // │    mts_bulk_device           — port change should resend                │
  // │    mts_bulk_device_id        — header param change should resend        │
  // │    mts_bulk_tuning_map_number — map slot change should resend           │
  // │    mts_bulk_tuning_map_name  — header param change should resend        │
  // │    center_degree           — map anchor changed, resend                 │
  // │    reference_degree        — pitch context changed, resend              │
  // │    scale                   — pitch content changed, resend              │
  // └─────────────────────────────────────────────────────────────────────────┘
  //
  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ NO REBUILD NEEDED                                                       │
  // │ Used per-note at play time; not baked into synth construction.          │
  // │                                                                         │
  // │    key_labels          — canvas label mode (handled in keys.js)         │
  // │    retuning_mode       — transpose vs recalculate (keys.js per-note)    │
  // │    wheel_to_recent     — modwheel routing (keys.js per-event)           │
  // │    wheel_scale_aware   — wheel snap mode (keys.js per-event)            │
  // │    midi_passthrough    — MIDI pass-through flag (keys.js)               │
  // │    lumatone_led_sync   — LED feedback toggle (keys.js)                  │
  // └─────────────────────────────────────────────────────────────────────────┘
  //
  // ── Synth creation ───────────────────────────────────────────────────────────
  // Reconsiders the composite when relevant settings or MIDI state change.
  // output-config.js defines per-engine identity; unchanged children are reused.
  // Candidate requests own pending work, lifecycle helpers own cache teardown,
  // and completeOutputBuild guards publication. Runs only after app readiness.

  useEffect(() => {
    if (!ready) return;
    setEngineStartupErrors([]);

    // Guard against stale async resolutions: if this effect re-runs (settings
    // changed again before the previous Promise.all resolved), the old chain
    // should not call setSynth. Without this, rapid toggles can leave the synth
    // in a stale configuration — e.g. toggling MPE on then sample off could end
    // up with a composite(sample+mpe) synth if the first Promise.all resolved last.
    let cancelled = false;
    const permissionGeneration = midiPermissionGenerationRef.current;
    const retryGeneration = audioRetryGenerationRef.current;
    const patch = patchTransitionRef?.current;
    const isCurrentBuild = () =>
      !patch?.signal?.aborted && patchTransitionRef?.current === patch && !cancelled && permissionGeneration === midiPermissionGenerationRef.current &&
      retryGeneration === audioRetryGenerationRef.current;

    // Match the sequence-only keyboard's neutral pitch reference. Absolute
    // sequence notes do not require a canvas preset or its fundamental.
    const playbackFundamental = Number(settings.fundamental);
    const playbackSettings = {
      ...settings,
      fundamental: Number.isFinite(playbackFundamental) && playbackFundamental > 0
        ? playbackFundamental : 440,
    };
    const preservePatch = patch?.policy === "preserve";
    const wantDsf = !!settings.output_dsf;
    if (patch && !patch.prepared) {
      patch.prepared = true;
      if (!patch.scope && (!wantDsf || preservePatch) && dsfSynthRef.current.synth?.hasVoices?.()) retirePatchOutput(dsfSynthRef);
      if (!patch.scope) {
        dsfControlsRef.current = dsfControlsFromSettings(settings);
        oscRuntimeControlsRef.current = readOscRuntimeControls(settings, oscSwitches.current);
      }
      if ((preservePatch || !settings.output_sample) && sampleSynthRef.current.synth?.hasVoices?.()) retirePatchOutput(sampleSynthRef);
      if (!settings.output_osc && !settings.osc_server_off && oscSynthRef.current.synth) {
        if (oscSynthRef.current.synth.local) {
          clearOutputRef(warmOscSynthRef, { panic: true });
          warmOscSynthRef.current = oscSynthRef.current;
          oscSynthRef.current = { key: null, synth: null };
        } else retirePatchOutput(oscSynthRef);
      }
    }
    if (!wantDsf) {
      dsfRequestsRef.current.cancelAll();
      clearOutputRef(dsfSynthRef);
    }
    const wantSample =
      !deferSampleActivation &&
      settings.output_sample &&
      settings.instrument &&
      settings.instrument !== "OFF";

    // Stored sequence notes are absolute pitches and remain playable before a
    // Hexatone scale is loaded. Synth constructors nevertheless expect a
    // tuning-shaped argument set, so use a neutral 1/1 surface for that case.
    // This does not enable MTS bulk output: deriveTuningRuntime still receives
    // the real settings below and remains null until a real scale is present.
    const hasPlaybackScale = Array.isArray(settings.scale) && settings.scale.length > 0;
    const playbackScale = hasPlaybackScale ? settings.scale : [0];
    const playbackReferenceDegree = hasPlaybackScale ? settings.reference_degree : 0;
    const playbackCenterDegree = hasPlaybackScale ? settings.center_degree : 0;
    const playbackEquivSteps = hasPlaybackScale
      ? (settings.equivSteps ?? settings.scale.length)
      : 1;
    const playbackEquivInterval = hasPlaybackScale ? (settings.equivInterval ?? 1200) : 1200;

    const tuningRuntime = deriveTuningRuntime(settings);
    const internalPlaybackTuning = tuningRuntime ?? {
      scale: [0],
      equivInterval: 1200,
      degree0toRefAsArray: [0, 1],
      fundamental: playbackSettings.fundamental,
    };
    const outputRuntime = deriveOutputRuntime(settings, midi, tuningRuntime);
    const mtsOutputs = outputRuntime.outputs.filter((o) => o.family === "mts");
    const wantMts = mtsOutputs.some((o) => o.transportMode === "single_note_realtime");
    const wantDirect = mtsOutputs.some(
      (o) => o.transportMode === "bulk_dynamic_map" || o.transportMode === "bulk_static_map",
    );

    const wantMpe =
      settings.output_mpe &&
      midi &&
      settings.mpe_device !== "OFF" &&
      settings.mpe_lo_ch > 0 &&
      settings.mpe_hi_ch >= settings.mpe_lo_ch;

    // OSC → SuperCollider via local WebSocket bridge (node osc-bridge/index.js)
    const wantOsc = settings.output_osc && !settings.osc_server_off;

    // FluidSynth mirror — must be computed before the early-return guard below,
    // otherwise the TDZ reference to wantFluidsynth in that condition would throw
    // a ReferenceError whenever wantSample is false and no MIDI is configured.
    const { fluidsynthOutputObj } = outputRuntime;
    const wantFluidsynth = mtsOutputs.some((o) => o.output === fluidsynthOutputObj);
    const fluidSynthEngine = peekFluidSynthEngine();
    const wantInternalFluidSynth =
      !!settings.output_fluidsynth && fluidSynthEngine?.soundfontId != null;

    const monoOutput = settings.output_mono && midi?.outputs.get(settings.mono_device);
    const includeWarmRecoveryOutputs = s => {
      s.getRecoveryOutputs = () => [...new Set([
        ...(s.childSynths?.() ?? []), ...retiringPatchSynthsRef.current, warmOscSynthRef.current.synth,
        warmSampleSynthRef.current.synth, warmFluidSynthRef.current.synth,
      ].filter(Boolean))];
      return s;
    };
    const park = (activeRef, warmRef) => {
      clearOutputRef(warmRef, { panic: true });
      warmRef.current = activeRef.current;
      activeRef.current = { key: null, synth: null };
      void warmRef.current.synth.pauseOutput().catch(error =>
        warnLog("Warm output pause failed:", error));
      // Detach now, before asynchronous graph work can be superseded by a
      // quick on-toggle. Held wrappers must recreate children when rejoining.
      const currentChildren = synthRef.current?.childSynths?.();
      if (currentChildren?.includes(warmRef.current.synth)) {
        const detached = includeWarmRecoveryOutputs(create_composite_synth(
          currentChildren.filter(child => child !== warmRef.current.synth), retiringSampleSynthsRef.current));
        keysRef.current?.updateLiveOutputState?.(null, detached);
        synthRef.current = detached;
      }
    };
    if (!wantSample && sampleSynthRef.current.synth?.pauseOutput)
      park(sampleSynthRef, warmSampleSynthRef);
    if (!wantInternalFluidSynth) {
      if (!fluidSynthEngine) clearOutputRef(warmFluidSynthRef, { panic: true });
      for (const [key, synth] of fluidSynthsRef.current) {
        if (!synth.pauseOutput) continue;
        fluidSynthsRef.current.delete(key);
        if (fluidSynthEngine && patch) {
          clearOutputRef(warmFluidSynthRef, { panic: true });
          warmFluidSynthRef.current = { key, synth };
        } else if (fluidSynthEngine) park({ current: { key, synth } }, warmFluidSynthRef);
        else synth.shutdown?.({ panic: true });
      }
    }
    if (settings.osc_server_off) {
      clearOutputRef(warmOscSynthRef, { naturalRelease: true });
      clearOutputRef(oscSynthRef, { naturalRelease: true });
    } else if (!wantOsc && oscSynthRef.current.synth?.pauseOutput) {
      park(oscSynthRef, warmOscSynthRef);
    }
    if (
      !patch &&
      !wantDsf &&
      !wantSample &&
      !wantMts &&
      !wantFluidsynth &&
      !wantInternalFluidSynth &&
      !wantDirect &&
      !wantMpe &&
      !wantOsc &&
      !monoOutput
    ) {
      clearAllOutputSynthRefs(true);
      const silentSynth = includeWarmRecoveryOutputs(create_composite_synth([]));
      if (patch) {
        keysRef.current?.updateLiveOutputState?.(null, silentSynth, patch.policy);
        if (patchTransitionRef.current === patch) patchTransitionRef.current = null;
      } else keysRef.current?.updateLiveOutputState?.(null, silentSynth);
      setSynth(silentSynth);
      synthRef.current = silentSynth;
      return () => {
        cancelled = true;
      };
    }

    // Replacing a live sample engine is a background handoff: the old sound
    // remains playable while buffers load. Keep this decision local so stale
    // completions only decrement counters that their own build incremented.
    // Autoplay-blocked local audio may wait indefinitely for the first gesture.
    // That is not a page load: leave the fresh workspace visible/usable while
    // retaining enginesLoading for recovery and readiness checks. After a user
    // action, foreground builds still get normal loading feedback.
    const playbackTuning = {
      referenceDegree: playbackReferenceDegree,
      scale: playbackScale,
      centerDegree: playbackCenterDegree,
      equivSteps: playbackEquivSteps,
      equivInterval: playbackEquivInterval,
    };
    const oscConfig = wantOsc ? oscOutputConfig(playbackSettings, playbackTuning) : null;
    if (oscConfig && warmOscSynthRef.current.synth) {
      if (warmOscSynthRef.current.key === oscConfig.key) {
        oscSynthRef.current = warmOscSynthRef.current;
        warmOscSynthRef.current = { key: null, synth: null };
        applyOscRuntimeControls(oscSynthRef.current.synth, oscRuntimeControlsRef.current);
        oscSynthRef.current.synth.applyZoneModwheel?.(Math.round(oscBrightness.value * 127));
      } else if (!settings.osc_local && warmOscSynthRef.current.synth.local) {
        // Move the parked local engine into the same reversible retirement
        // cache used by an active local-to-bridge handoff.
        oscSynthRef.current = warmOscSynthRef.current;
        warmOscSynthRef.current = { key: null, synth: null };
        clearOutputRef(oscSynthRef, { engineSwitch: true });
      } else clearOutputRef(warmOscSynthRef, { panic: true });
    }
    // Reclaim before deciding foreground loading: a warm toggle is only a
    // graph/gain handoff, not an engine download or initialization.
    if (oscConfig && settings.osc_local && oscSynthRef.current.synth &&
        !oscSynthRef.current.synth.local) {
      clearOutputRef(oscSynthRef);
    }
    if (oscConfig && !oscSynthRef.current.synth) {
      const fading = reclaimFadingOutput(oscSynthRef, oscConfig.key);
      if (fading) oscSynthRef.current = { key: oscConfig.key, synth: fading };
    }
    const showLoading = userHasInteracted && !(wantSample && sampleSynthRef.current.synth) &&
      !oscSynthRef.current.synth;
    const startingAudio = !!patch && (
      (patch.bankReady && (!fluidSynthEngine?.node || fluidSynthEngine.context?.state !== "running")) ||
      (wantOsc && settings.osc_local && !oscSynthRef.current.synth) ||
      (wantDsf && !dsfSynthRef.current.synth) ||
      (wantSample && !sampleSynthRef.current.synth && !warmSampleSynthRef.current.synth)
    );
    if (startingAudio) setStartingPatchAudio(true);
    setEnginesLoading(wait);
    if (showLoading) setLoading(wait);
    let loadingFinished = false;
    const finishLoading = () => {
      if (loadingFinished) return;
      loadingFinished = true;
      if (showLoading && mountedRef.current) setLoading(signal);
      if (mountedRef.current) {
        setEnginesLoading(signal);
        if (startingAudio) setStartingPatchAudio(false);
      }
    };
    const promises = [];
    if (wantDsf) {
      if (dsfSynthRef.current.synth) promises.push(Promise.resolve(dsfSynthRef.current.synth));
      else promises.push(dsfRequestsRef.current("dsf", signal =>
        loadDsfSynthModule().then(({ createDsfSynth }) => createDsfSynth({
          controls: dsfControlsRef.current, signal,
        })), {
          isCurrent: isCurrentBuild,
          adopt: synth => {
            synth.setControls(dsfControlsRef.current);
            dsfSynthRef.current = { key: "dsf", synth };
          },
        }));
    }

    if (monoOutput) {
      const { key, args } = monoOutputConfig(
        playbackSettings,
        playbackTuning,
        monoOutput,
        outputPortIdentityRef.current,
      );
      if (monoSynthRef.current.key !== key || monoSynthRef.current.output !== monoOutput) {
        clearOutputRef(monoSynthRef);
        const monoModule = loadMonoModule.peek();
        monoSynthRef.current = {
          key,
          output: monoOutput,
          synth: monoModule ? monoModule.createMonoSynth(args) : null,
        };
      }
      if (monoSynthRef.current.synth) {
        promises.push(Promise.resolve(monoSynthRef.current.synth));
      } else {
        const pending = monoSynthRef.current;
        promises.push(loadMonoModule().then(({ createMonoSynth }) => {
          // Install only if this request is still the selected mono output.
          if (monoSynthRef.current !== pending || pending.synth) return pending.synth ?? null;
          pending.synth = createMonoSynth(args);
          return pending.synth;
        }, () => null));
      }
    } else if (monoSynthRef.current.synth) {
      clearOutputRef(monoSynthRef);
    }

    const sampleConfig = sampleOutputConfig(playbackSettings, playbackTuning);
    const sampleKey = sampleConfig.key;
    if (wantSample && warmSampleSynthRef.current.synth) {
      if (warmSampleSynthRef.current.key === sampleKey) {
        warmSampleSynthRef.current.synth.setEnvelope?.(sampleConfig.controls);
        sampleSynthRef.current = warmSampleSynthRef.current;
        warmSampleSynthRef.current = { key: null, synth: null };
      } else clearOutputRef(warmSampleSynthRef);
    }
    if (!wantSample) {
      clearSampleOutputs(sampleSynthRef, retiringSampleSynthsRef);
    }

    if (wantSample) {
      if (sampleSynthRef.current.key === sampleKey && sampleSynthRef.current.synth) {
        const retained = sampleSynthRef.current.synth;
        retained.setEnvelope?.(sampleConfig.controls);
        promises.push(Promise.resolve(retained.resumeOutput?.()).then(() => retained));
      } else {
        promises.push(
          sampleRequestsRef.current(
            JSON.stringify([sampleKey, userHasInteracted]),
            () =>
              loadSampleSynthModule().then(({ create_sample_synth }) =>
                create_sample_synth(...sampleConfig.args),
              ),
            {
              isCurrent: isCurrentBuild,
              // While playback is running, keep the previous sample engine in
              // service until the replacement has fetched and decoded all of
              // its buffers. The output graph is swapped only after prepare()
              // resolves, so instrument selection never creates a silent gap.
              prepare: userHasInteracted ? (candidate) => candidate.prepare?.() : undefined,
              adopt: (s) => {
                s?.setEnvelope?.(sampleConfig.controls);
                adoptSampleOutput(sampleSynthRef, retiringSampleSynthsRef, sampleKey, s);
              },
            },
          ),
        );
      }
    }
    if (wantMts || wantFluidsynth || wantDirect) {
      const desiredMtsKeys = new Set();
      for (const outputMode of mtsOutputs) {
        if (!outputMode.output) continue;
        const { key: mtsKey, args } = mtsOutputConfig(
          settings,
          tuningRuntime,
          outputMode,
          outputPortIdentityRef.current,
          () => ({
            deviceId: settingsRef.current.mts_bulk_device_id ?? 127,
            mapNumber: settingsRef.current.mts_bulk_tuning_map_number ?? 0,
            name: resolveBulkDumpName(
              settingsRef.current.mts_bulk_tuning_map_name,
              settingsRef.current.short_description,
              settingsRef.current.name,
            ),
          }),
        );
        desiredMtsKeys.add(mtsKey);
        const existing = mtsSynthsRef.current.get(mtsKey);
        if (existing) {
          promises.push(Promise.resolve(existing));
          continue;
        }
        promises.push(
          midiRequestsRef.current(
            JSON.stringify(["mts", mtsKey, permissionGeneration]),
            () => loadMtsModule().then(({ create_mts_synth }) => create_mts_synth(args)),
            {
              isCurrent: () =>
                isCurrentBuild() && midi?.outputs.get(outputMode.output.id) === outputMode.output,
              adopt: (s) => mtsSynthsRef.current.set(mtsKey, s),
            },
          ),
        );
      }
      pruneOutputMap(mtsSynthsRef, desiredMtsKeys);
    } else if (mtsSynthsRef.current.size > 0) {
      pruneOutputMap(mtsSynthsRef);
    }

    const prepareFluidOutput = (engine) => {
      if (!isCurrentBuild()) return null;
      if (!settings.output_fluidsynth || engine?.soundfontId == null || !engine.output) {
        pruneOutputMap(fluidSynthsRef);
        return null;
      }
      const { key: fluidKey, args } = fluidSynthOutputConfig(
        playbackSettings,
        internalPlaybackTuning,
        engine.output,
        outputPortIdentityRef.current,
      );
      pruneOutputMap(fluidSynthsRef, new Set([fluidKey]));
      if (warmFluidSynthRef.current.synth) {
        if (warmFluidSynthRef.current.key === fluidKey) {
          const retained = warmFluidSynthRef.current.synth;
          return retained.rejoinOutput(isCurrentBuild).then(() => {
            if (!isCurrentBuild()) return null;
            fluidSynthsRef.current.set(fluidKey, retained);
            warmFluidSynthRef.current = { key: null, synth: null };
            return retained;
          });
        }
        clearOutputRef(warmFluidSynthRef);
      }
      if (!fluidSynthsRef.current.has(fluidKey)) {
        const fading = reclaimFadingOutput(fluidSynthsRef, fluidKey);
        if (fading) fluidSynthsRef.current.set(fluidKey, fading);
      }
      const existing = fluidSynthsRef.current.get(fluidKey);
      if (existing) return Promise.resolve(existing.resumeOutput?.()).then(() => existing);
      return fluidRequestsRef.current(
        JSON.stringify(["internal-fluidsynth", fluidKey]),
        () => createFluidSynth(args),
        {
          isCurrent: isCurrentBuild,
          adopt: (synth) => fluidSynthsRef.current.set(fluidKey, synth),
        },
      );
    };
    if (patch?.bankReady) {
      promises.push(patch.bankReady.then(loaded => {
        if (!isCurrentBuild()) return null;
        patch.bankUnavailable = !loaded;
        // The first bank can create an engine after this build started.
        return loaded ? prepareFluidOutput(peekFluidSynthEngine()) : null;
      }));
    } else {
      promises.push(prepareFluidOutput(fluidSynthEngine));
    }

    if (wantOsc) {
      const oscKey = oscConfig.key;
      if (oscSynthRef.current.key === oscKey && oscSynthRef.current.synth) {
        const retained = oscSynthRef.current.synth;
        promises.push(Promise.resolve(retained.resumeOutput?.()).then(() => retained));
      } else {
        const previous = oscSynthRef.current.synth;
        const switchingEngine = previous && !!previous.local !== !!settings.osc_local;
        // Local audio fades now, but its engine retires after five seconds.
        // Leaving the bridge releases owned notes through their envelopes.
        clearOutputRef(oscSynthRef, switchingEngine && previous.local
          ? { engineSwitch: true }
          : previous?.local ? { panic: true } : undefined);
        promises.push(
          oscRequestsRef.current(
            oscKey,
            (signal) =>
              settings.osc_local
                ? traceAudioImport("supersonic-backend", "module:src/shared/audio/supersonic/index.js",
                    () => import("./supersonic/index.js")).then(({ create_supersonic_synth }) =>
                    create_supersonic_synth(
                      ...oscConfig.args({ ...readOscRuntimeControls(settingsRef.current, oscSwitches.current), signal }),
                    ),
                  )
                : loadOscModule().then(({ create_osc_synth }) =>
                  create_osc_synth(...oscConfig.args(readOscRuntimeControls(settingsRef.current, oscSwitches.current)))),
            {
              isCurrent: isCurrentBuild,
              adopt: (s) => {
                applyOscRuntimeControls(s, oscRuntimeControlsRef.current);
                s.applyZoneModwheel?.(Math.round(oscBrightness.value * 127));
                oscSynthRef.current = { key: oscKey, synth: s };
              },
            },
          ),
        );
      }
    } else {
      clearOutputRef(oscSynthRef);
    }
    const activeInputControllerId = (() => {
      if (settings.midiin_controller_override && settings.midiin_controller_override !== "auto") {
        return settings.midiin_controller_override;
      }
      if (!midi || !settings.midiin_device || settings.midiin_device === "OFF") return null;
      const input = midi.inputs.get(settings.midiin_device);
      return resolveInputController(input, settings.midiin_controller_override)?.id ?? null;
    })();
    const reservedHakenOutputId = resolveReservedHakenOutputId(
      midi,
      settings,
      activeInputControllerId,
    );
    const hakenMpeActive = activeInputControllerId === "hakenaudio";
    const allowMpePlaybackOnSelectedPort = !(
      reservedHakenOutputId && settings.mpe_device === reservedHakenOutputId
    );
    const mpeOutput = midi?.outputs.get(settings.mpe_device);
    // An engine bound to an obsolete connection must not be reused just because
    // the replacement has the same device ID. Ordinary owned-voice release only.
    if (mpeSynthRef.current.synth && mpeSynthRef.current.output !== mpeOutput) {
      clearOutputRef(mpeSynthRef);
    }
    if (wantMpe && allowMpePlaybackOnSelectedPort && mpeOutput) {
      const { key: mpeKey, args } = mpeOutputConfig(
        settings,
        playbackTuning,
        mpeOutput,
        outputPortIdentityRef.current,
        hakenMpeActive,
      );
      if (mpeSynthRef.current.key === mpeKey && mpeSynthRef.current.synth) {
        mpeSynthRef.current.synth.setMpePlusPitchBendEnabled?.(!!settings.mpe_plus_output);
        mpeSynthRef.current.synth.setAutoGenerateMpeYzEnabled?.(!!settings.mpe_auto_generate_yz);
        promises.push(Promise.resolve(mpeSynthRef.current.synth));
      } else {
        clearOutputRef(mpeSynthRef);
        promises.push(
          midiRequestsRef.current(
            JSON.stringify(["mpe", mpeKey, permissionGeneration]),
            () => loadMpeModule().then(({ default: create_mpe_synth }) => create_mpe_synth(...args)),
            {
              isCurrent: () =>
                isCurrentBuild() && midi.outputs.get(settings.mpe_device) === mpeOutput,
              adopt: (s) => {
                s?.setMpePlusPitchBendEnabled?.(!!settingsRef.current.mpe_plus_output);
                s?.setAutoGenerateMpeYzEnabled?.(!!settingsRef.current.mpe_auto_generate_yz);
                mpeSynthRef.current = { key: mpeKey, synth: s, output: mpeOutput };
              },
            },
          ),
        );
      }
    } else if (mpeSynthRef.current.synth) {
      clearOutputRef(mpeSynthRef);
    }

    void completeOutputBuild({
      pending: promises,
      isCurrent: isCurrentBuild,
      finish: finishLoading,
      onError: (error, phase) => {
        warnLog(`Synth ${phase} failed:`, error);
        setEngineStartupErrors((errors) => [...errors, String(error.message ?? error)]);
        audioRetryRef.current?.errors.push({ phase, error: String(error.message ?? error) });
        if (phase === "installation" && audioRetryRef.current) {
          audioRetryRef.current.resolve({ errors: audioRetryRef.current.errors });
          audioRetryRef.current = null;
        }
      },
      install: (validSynths) => {
        const engine = peekFluidSynthEngine();
        if (patch?.bankReady) unavailablePatchBankRef.current = patch.bankUnavailable && engine
          ? { engine, bank: engine.soundfontId } : null;
        const unavailable = unavailablePatchBankRef.current;
        if (unavailable && engine === unavailable.engine && engine.soundfontId === unavailable.bank) {
          // New attacks stay off the old bank while the user locates the
          // requested one. Existing notes still own their original voices.
          const adapters = new Set(fluidSynthsRef.current.values());
          validSynths = validSynths.filter(synth => !adapters.has(synth));
        } else unavailablePatchBankRef.current = null;
        if (validSynths.includes(dsfSynthRef.current.synth)) {
          dsfSynthRef.current.synth.setTuningReference?.(
            playbackSettings.fundamental, internalPlaybackTuning.degree0toRefAsArray[0]);
        }
        if (validSynths.includes(oscSynthRef.current.synth))
          oscSynthRef.current.synth.setTuningReference?.(playbackSettings.fundamental);
        // Even an entirely failed build publishes an empty composite: logical
        // held notes detach obsolete children instead of retaining a dead graph.
        if (patch && !patch.scope) {
          const fluid = peekFluidSynthEngine();
          if (patch.bankMix && fluid) {
            fluid.setPatchMix?.(patch.bankMix);
            fluid.setSmoothing?.(patch.bankMix.smoothing);
          }
          updateOscBrightnessDisplay(
            (soundSessionRef?.current?.settings(settings) ?? settings).osc_brightness ?? 0.2,
          );
          dsfSynthRef.current.synth?.setControls(dsfControlsRef.current);
          oscSynthRef.current.synth?.setPatchControls?.({ ...oscRuntimeControlsRef.current, brightness: Math.round(oscBrightness.value * 127) });
        }
        const s = create_composite_synth(validSynths, retiringSampleSynthsRef.current, {
          fundamental: playbackSettings.fundamental,
          cents: internalPlaybackTuning.degree0toRefAsArray[0],
          ratio: internalPlaybackTuning.degree0toRefAsArray[1],
        });
        includeWarmRecoveryOutputs(s);
        if (s.setVolume) {
          const volume = soundSessionRef?.current?.readMixer?.("synth_volume") ?? readSampleVolume();
          s.setVolume(volume);
        }
        // Reconcile before publishing React state. No await may separate these
        // steps: another build must not interleave with this handoff.
        if (patch) {
          keysRef.current?.updateLiveOutputState?.(null, s, patch.policy, patch);
          if (patchTransitionRef.current === patch) patchTransitionRef.current = null;
        } else {
          keysRef.current?.updateLiveOutputState?.(null, s);
        }
        setSynth(s);
        synthRef.current = s;
        if (audioRetryRef.current) {
          audioRetryRef.current.resolve({ errors: audioRetryRef.current.errors });
          audioRetryRef.current = null;
        }
        if (wantSample && validSynths.includes(sampleSynthRef.current.synth)) {
          setReadySampleInstrument(settings.instrument);
        }
        // Do not await graph preparation here: browser audio activation may
        // require a fresh user gesture. Sample handoff preparation is owned by
        // its candidate; this preserves the existing restored-iOS activation.
        if (userHasInteracted && deferSampleActivation && s.prepare) {
          void Promise.resolve(s.prepare()).catch((error) =>
            warnLog("Synth preparation failed:", error),
          );
        }
      },
    });

    return () => {
      cancelled = true;
      finishLoading();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keysRef is stable; settings covered field-by-field below
  }, [
    clearAllOutputSynthRefs,
    settings.instrument,
    // MIDI output runtimes derive anchors and tuning context from the current
    // fundamental and center degree, so those changes must rebuild the synth.
    settings.fundamental,
    settings.reference_degree,
    settings.center_degree,
    settings.scale,
    settings.equivSteps,
    settings.equivInterval,
    settings.name,
    settings.short_description,
    settings.midiin_anchor_note,
    settings.midiin_device,
    settings.midiin_controller_override,
    settings.midi_device,
    settings.midi_channel,
    settings.midi_mapping,
    settings.midi_velocity,
    settings.midi_wheel_semitones,
    settings.midiin_scale_bend_range,
    settings.device_id,
    settings.tuning_map_number,
    settings.output_dsf,
    settings.output_sample,
    settings.output_fluidsynth,
    fluidBank,
    settings.output_mts,
    settings.output_mpe,
    settings.output_mono,
    settings.mono_device,
    settings.mono_channel,
    settings.mono_bend_range,
    settings.output_mts_bulk,
    settings.output_osc,
    settings.osc_bridge_url,
    settings.osc_local,
    settings.osc_server_off,
    settings.osc_synth_names,
    settings.mts_bulk_device,
    settings.mts_bulk_mode,
    settings.mts_bulk_channel,
    settings.mts_bulk_device_id,
    settings.mts_bulk_tuning_map_number,
    settings.mts_bulk_tuning_map_name,
    settings.fluidsynth_device,
    settings.fluidsynth_channel,
    settings.sysex_type,
    settings.mpe_device,
    settings.midiin_mpe_manager_ch,
    settings.mpe_lo_ch,
    settings.mpe_hi_ch,
    settings.mpe_pitchbend_range,
    settings.mpe_pitchbend_range_manager,
    settings.mpe_mode,
    midi,
    midiTick,
    ready,
    audioRetryRevision,
    patchRevision,
    deferSampleActivation,
    userHasInteracted,
    // keysRef and settings (whole object) intentionally omitted — keysRef is a stable ref,
    // and settings is covered field-by-field above.
  ]);

  // ── Imperative propagation ──────────────────────────────────────────────────
  useEffect(() => {
    applySampleEnvelope(
      sampleEnvelopeControlsFromSettings(soundSessionRef?.current?.settings(settings) ?? settings),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- soundSessionRef is stable; sample envelope fields only.
  }, [settings.instrument, settings.sample_attack_ms, settings.sample_release_ms, applySampleEnvelope]);

  useEffect(() => {
    monoSynthRef.current.synth?.setPortamento(
      !!settings.mono_portamento,
      settings.mono_portamento_time ?? 80,
    );
  }, [settings.mono_portamento, settings.mono_portamento_time]);

  useEffect(() => {
    monoSynthRef.current.synth?.setExpressionYCc(settings.mono_expression_y_cc ?? 74);
  }, [settings.mono_expression_y_cc]);

  useEffect(() => {
    mpeSynthRef.current.synth?.setMpePlusPitchBendEnabled?.(!!settings.mpe_plus_output);
  }, [settings.mpe_plus_output]);

  useEffect(() => {
    mpeSynthRef.current.synth?.setAutoGenerateMpeYzEnabled?.(!!settings.mpe_auto_generate_yz);
  }, [settings.mpe_auto_generate_yz]);

  useEffect(() => {
    if (patchUpdate) return;
    const volumes = deriveOscVolumes(settings).map(oscSwitches.current.volume);
    oscRuntimeControlsRef.current.volumes = volumes;
    volumes.forEach((value, index) => oscSynthRef.current.synth?.setLayerVolume?.(index, value));
    // Articulation changes must not reload defaults over imperative fader values.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- volume inputs only
  }, [
    settings.osc_volumes,
    settings.osc_volume_pluck,
    settings.osc_volume_buzz,
    settings.osc_volume_formant,
    settings.osc_volume_saw,
  ]);

  useEffect(() => {
    if (patchUpdate) return;
    const value = deriveOscReleaseEnvelope(settings);
    if (oscRuntimeControlsRef.current.releaseEnvelope === value) return;
    oscRuntimeControlsRef.current.releaseEnvelope = value;
    oscSynthRef.current.synth?.setReleaseEnvelope?.(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- this control only
  }, [settings.osc_releaseEnvelope]);
  useEffect(() => {
    if (patchUpdate) return;
    const value = deriveOscReleaseTime(settings);
    if (oscRuntimeControlsRef.current.releaseTime === value) return;
    oscRuntimeControlsRef.current.releaseTime = value;
    oscSynthRef.current.synth?.setReleaseTime?.(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- this control only
  }, [settings.osc_releaseTime]);
  useEffect(() => {
    if (patchUpdate) return;
    const value = deriveOscReleaseRasterOnly(settings);
    oscRuntimeControlsRef.current.rasterOnly = value;
    oscSynthRef.current.synth?.setReleaseRasterOnly?.(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- this control only
  }, [settings.osc_releaseRasterOnly]);
  useEffect(() => {
    if (patchUpdate) return;
    const value = deriveOscRetriggerBuzzFormant(settings);
    oscRuntimeControlsRef.current.retrigger = value;
    oscSynthRef.current.synth?.setRetriggerBuzzFormant?.(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- this control only
  }, [settings.osc_retrigger_buzz_formant]);
  // Timing offsets are read by the composite at each attack.
  useEffect(() => {
    setEngineTimingOffsets(settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- these keys only
  }, [
    settings.timing_offset_samples,
    settings.timing_offset_dsf,
    settings.timing_offset_fluidsynth,
    settings.timing_offset_supercollider,
    settings.timing_offset_midi,
  ]);

  // Keep synthRef in sync so volume control and preset loading can reach the
  // live synth without depending on the React render cycle.
  // Also apply the persisted volume immediately so the synth starts at the
  // user's saved level rather than the default.
  useEffect(() => {
    synthRef.current = synth;
    if (synth?.setVolume) {
      const volume = soundSessionRef?.current?.readMixer?.("synth_volume") ?? readSampleVolume();
      synth.setVolume(volume);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [synth]); // synthRef is a stable ref, intentionally omitted

  // On first user interaction, prepare audio context (iOS/Safari requirement).
  useEffect(() => {
    if (userHasInteracted && synth && synth.prepare) {
      synth.prepare();
    }
  }, [userHasInteracted, synth]);

  // When fundamental changes (sidebar or preset), propagate to live Keys so
  // the canvas redraws note labels without a full reconstruction.
  useEffect(() => {
    if (keysRef.current?.updateFundamental) keysRef.current.updateFundamental(settings.fundamental);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.fundamental]); // keysRef is a stable ref, intentionally omitted

  // In MTS bulk static mode, turning on auto-send or changing map parameters
  // should immediately send the current static snapshot without waiting for
  // another retune action. Defer to the next frame so any Keys reconstruction
  // from structural setting changes has already completed.
  useEffect(() => {
    if (
      !ready ||
      !settings.output_mts_bulk ||
      settings.mts_bulk_mode !== "static" ||
      !settings.mts_bulk_sysex_auto ||
      !settings.mts_bulk_device ||
      settings.mts_bulk_device === "OFF" ||
      !keysRef.current
    )
      return;

    const output = WebMidi.getOutputById(settings.mts_bulk_device);
    if (!output) return;

    let timer = setTimeout(() => {
      if (keysRef.current) keysRef.current.mtsSendMap(output);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keysRef is a stable ref, intentionally omitted
  }, [
    ready,
    midi,
    settings.output_mts_bulk,
    settings.mts_bulk_mode,
    settings.mts_bulk_sysex_auto,
    settings.mts_bulk_device,
    settings.mts_bulk_device_id,
    settings.mts_bulk_tuning_map_number,
    settings.mts_bulk_tuning_map_name,
    settings.center_degree,
    settings.reference_degree,
    settings.scale,
  ]);

  // ── Octave shift ────────────────────────────────────────────────────────────

  const shiftOctave = useCallback(
    (dir) => {
      setOctaveTranspose((t) => {
        const next = t + dir;
        sessionStorage.setItem("octave_offset", String(next));
        return next;
      });
      if (keysRef.current?.shiftOctave) keysRef.current.shiftOctave(dir, octaveDeferred);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keysRef is a stable ref; setOctaveTranspose is a stable state setter
    [octaveDeferred],
  );

  // Reset OCT display and keys.settings.octave_offset back to 0.
  // Calls keys.resetOctave() which zeroes the offset directly — no inverse-shift
  // arithmetic, no race with pending state batches. Safe to call even if keys is
  // in the middle of a rebuild because resetOctave on a stale instance is a no-op
  // (that instance is being torn down and the new one starts at 0).
  const resetOctave = useCallback(() => {
    keysRef.current?.resetOctave?.();
    setOctaveTranspose(0);
    sessionStorage.setItem("octave_offset", "0");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keysRef is a stable ref; setOctaveTranspose is a stable state setter
  }, []);

  const setOctaveDeferredMode = useCallback(
    (next, e = null) => {
      e?.stopPropagation?.();
      if (next === octaveDeferred) return;
      setOctaveDeferred(next);
      sessionStorage.setItem("octave_deferred", next);
      if (
        !next &&
        ready &&
        settings.output_mts_bulk &&
        settings.mts_bulk_mode === "static" &&
        settings.mts_bulk_device &&
        settings.mts_bulk_device !== "OFF" &&
        keysRef.current?.mtsSendMap
      ) {
        const output = WebMidi.getOutputById(settings.mts_bulk_device);
        if (output) {
          setTimeout(() => {
            if (keysRef.current?.mtsSendMap) {
              keysRef.current.mtsSendMap(output, false, false);
            }
          }, 0);
        }
      }
    },
    [
      octaveDeferred,
      ready,
      settings.output_mts_bulk,
      settings.mts_bulk_mode,
      settings.mts_bulk_device,
      keysRef,
    ],
  );

  const toggleOctaveDeferred = (e) => {
    setOctaveDeferredMode(!octaveDeferred, e);
  };

  useEffect(() => {
    const inputIsFocused = () => {
      // Arrow keys continue to edit focused faders and choice menus.
      return blocksCanvasKeyboard() || !!document.activeElement?.matches?.("select, input[type=range], [role=slider]");
    };

    const handleOctaveKeys = (e) => {
      if (keysRef.current?.keyboardPlays === false) return;
      const action = resolveOctaveShortcutAction(e, inputIsFocused());
      if (!action) return;
      e.preventDefault();
      if (action.type === "shift") {
        shiftOctave(action.dir);
      } else if (action.type === "mode") {
        setOctaveDeferredMode(action.deferred);
      }
    };

    window.addEventListener("keydown", handleOctaveKeys, false);
    return () => window.removeEventListener("keydown", handleOctaveKeys, false);
  }, [keysRef, shiftOctave, setOctaveDeferredMode]);

  // ── Per-controller prefs: single derived-state owner ────────────────────────
  // Fires whenever the resolved controller identity or controller mode changes.
  // For Exquis, controller mode is geometry-scoped (layout2d vs bypass), so
  // switching midi_passthrough must reapply the correct saved bucket.
  // loadControllerPrefs is idempotent: it reads saved values (or first-connect
  // fallbacks) so re-firing on the same device is safe.
  // midiTick is included because Web MIDI inputs can finish enumerating after
  // the first render/effect pass on reload; without a retry here, controller-
  // scoped settings can stay stale until the user manually toggles something.
  useEffect(() => {
    if (!midi || !settings.midiin_device || settings.midiin_device === "OFF") return;
    const input = Array.from(midi.inputs.values()).find((i) => i.id === settings.midiin_device);
    if (!input) return;
    const ctrl = resolveControllerPrefsTarget(input, settings.midiin_controller_override);
    if (!ctrl) return;
    setSettings(
      (s) => {
        const loadedControllerSettings = loadAnchorSettingsUpdate(ctrl, s);
        const nextAnchorSettings = hasExplicitPresetControllerAnchor(s, ctrl.id)
          ? applyPresetControllerAnchor(s, ctrl.id, loadedControllerSettings)
          : loadedControllerSettings;
        const changed = Object.entries(nextAnchorSettings).some(([key, value]) => s[key] !== value);
        return changed ? { ...s, ...nextAnchorSettings } : s;
      },
      { updateUrl: false },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setSettings is a stable state setter; settingsRef is a stable ref
  }, [
    midi,
    midiTick,
    settings.midiin_device,
    settings.midiin_controller_override,
    settings.midi_passthrough,
    settings.lumatone_anchor_note,
    settings.lumatone_anchor_channel,
    settings.exquis_anchor_note,
    settings.linnstrument_anchor_note,
    settings.linnstrument_anchor_channel,
    settings.haken_anchor_note,
  ]);

  // ── Volume / anchor learn ───────────────────────────────────────────────────

  const onVolumeChange = useCallback((volume) => {
    if (synthRef.current && synthRef.current.setVolume) {
      synthRef.current.setVolume(volume);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- synthRef is a stable ref
  }, []);

  const onOscLayerVolumeChange = useCallback((index, value) => {
    value = oscSwitches.current.volume(value, index);
    if (oscRuntimeControlsRef.current.volumes[index] === value) return;
    oscRuntimeControlsRef.current.volumes[index] = value;
    const oscSynth = oscSynthRef.current.synth;
    // Runtime transport control only: do not write app settings here.
    // The UI persists the chosen value on commit, but live drag must stay on
    // the imperative OSC path so held notes are not interrupted by reactivity.
    if (oscSynth?.setLayerVolume) oscSynth.setLayerVolume(index, value);
  }, []);

  const onOscBrightnessChange = useCallback((value, send = true) => {
    const brightness = Math.max(0, Math.min(1, Number(value) || 0));
    // Controller input has already broadcast CC1.
    if (send) oscSynthRef.current.synth?.applyZoneModwheel?.(Math.round(brightness * 127));
    updateOscBrightnessDisplay(brightness);
  }, [updateOscBrightnessDisplay]);

  const onOscReleaseEnvelopeChange = useCallback((value) => {
    oscRuntimeControlsRef.current.releaseEnvelope = value;
    const oscSynth = oscSynthRef.current.synth;
    if (oscSynth?.setReleaseEnvelope) oscSynth.setReleaseEnvelope(value);
  }, []);

  const onOscReleaseTimeChange = useCallback((value) => {
    oscRuntimeControlsRef.current.releaseTime = value;
    const oscSynth = oscSynthRef.current.synth;
    if (oscSynth?.setReleaseTime) oscSynth.setReleaseTime(value);
  }, []);

  const onOscReleaseRasterOnlyChange = useCallback((value) => {
    oscRuntimeControlsRef.current.rasterOnly = value;
    const oscSynth = oscSynthRef.current.synth;
    if (oscSynth?.setReleaseRasterOnly) oscSynth.setReleaseRasterOnly(value);
  }, []);

  // Called by keys.js when the user presses a key during MIDI-learn mode.
  // Saves the anchor note + channel so the controller map (2D path) and the
  // step-arithmetic path (sequential/unknown) both resolve correctly.
  const onAnchorLearn = useCallback(
    (noteNum, channel) => {
      setMidiLearnActive(false);
      const ch = channel ?? 1;
      let ctrl = null;
      const s = settingsRef.current;
      if (s.midiin_device && s.midiin_device !== "OFF" && midi) {
        const input = Array.from(midi.inputs.values()).find((m) => m.id === s.midiin_device);
        if (input) ctrl = resolveInputController(input, s.midiin_controller_override);
      }

      // Persist anchor note per controller and build the settings update.
      // saveAnchorFromLearn handles both single-channel and channel-aware (Lumatone)
      // controllers in one place; returns the update object to merge into settings.
      const update = ctrl
        ? {
            ...saveAnchorFromLearn(ctrl, noteNum, ch, s),
            ...buildPresetControllerAnchorUpdate(ctrl.id, noteNum, ch),
          }
        : { midiin_anchor_note: noteNum, midiin_anchor_channel: ch };

      // midiin_anchor_channel drives the relative channel-offset formula in
      // noteToSteps() for all paths (sequential, unknown, passthrough).
      sessionStorage.setItem("midiin_anchor_note", String(update.midiin_anchor_note));
      sessionStorage.setItem("midiin_anchor_channel", String(update.midiin_anchor_channel));
      if (ctrl) rememberControllerAnchorForReload(ctrl.id, noteNum, ch);
      setSettings((s) => ({ ...s, ...update }), { updateUrl: false });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- settingsRef is stable; setSettings is a stable state setter
    [midi],
  );

  const onHakenPedalLearn = useCallback(
    (ccNum) => {
      setHakenPedalLearnActive(false);
      const cc = Number.isFinite(ccNum) ? Math.max(0, Math.min(127, Math.trunc(ccNum))) : -1;
      const s = settingsRef.current;
      let ctrl = null;
      if (s.midiin_device && s.midiin_device !== "OFF" && midi) {
        const input = Array.from(midi.inputs.values()).find((m) => m.id === s.midiin_device);
        if (input) ctrl = resolveInputController(input, s.midiin_controller_override);
      }
      if (ctrl) {
        saveControllerPref(ctrl, "hakenaudio_glide_flip_cc", cc, s, {
          hakenaudio_glide_flip_cc: cc,
        });
      }
      setSettings((current) => ({ ...current, hakenaudio_glide_flip_cc: cc }));
    },
    [midi, setSettings],
  );

  // ── Lumatone raw MIDI ports ──────────────────────────────────────────────────
  // When the active MIDI input is a Lumatone, resolve its matching native
  // ports, then expose WebMidi.js wrappers for ACK listening and LED SysEx.
  const lumatoneRawPorts = useMemo(() => {
    if (midiAccess !== "sysex") return null;
    if (!midi || !settings.midiin_device || settings.midiin_device === "OFF") return null;
    const rawIn = midi.inputs.get(settings.midiin_device);
    if (!rawIn) return null;
    const ctrl = resolveInputController(rawIn, settings.midiin_controller_override);
    if (!ctrl || ctrl.id !== "lumatone") return null;
    // Manual override takes precedence; fall back to name-match auto-detect.
    const rawOut = resolveBidirectionalControllerOutputPort(
      midi.outputs,
      rawIn,
      ctrl,
      settings.lumatone_out_port ?? null,
    );
    if (!rawOut) return null;
    // Receive and transmit through the WebMidi.js wrappers. In particular,
    // sendSysex(manufacturer, payload) owns the normal F0/F7 framing just as it
    // does for Hexatone's MTS output, keeping application-level packets out of
    // the browser-dependent native/wrapper selection path. Browser Web MIDI
    // regressions may still affect the wrapper's underlying native transport.
    const webMidiIn = rawIn ? WebMidi.getInputById(rawIn.id) : null;
    const webMidiOut = WebMidi.getOutputById(rawOut.id);
    return { input: webMidiIn ?? rawIn, output: webMidiOut ?? rawOut };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    midi,
    midiTick,
    midiAccess,
    settings.midiin_device,
    settings.midiin_controller_override,
    settings.lumatone_out_port,
  ]); // midiTick forces re-run on device connect/disconnect

  // When the active MIDI input is an Exquis, resolve both raw Web MIDI ports.
  // Output is needed for SysEx sends (LED colors, dev mode).
  // Input is needed to listen for Refresh (03h) from the device.
  const exquisRawPorts = useMemo(() => {
    if (midiAccess !== "sysex") return null;
    if (!midi || !settings.midiin_device || settings.midiin_device === "OFF") return null;
    const rawIn = midi.inputs.get(settings.midiin_device);
    if (!rawIn) return null;
    const ctrl = resolveInputController(rawIn, settings.midiin_controller_override);
    if (!ctrl || ctrl.id !== "exquis") return null;
    const rawOut = resolveBidirectionalControllerOutputPort(
      midi.outputs,
      rawIn,
      ctrl,
      settings.exquis_out_port ?? null,
    );
    if (!rawOut) return null;
    return { input: rawIn, output: rawOut };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    midi,
    midiTick,
    midiAccess,
    settings.midiin_device,
    settings.midiin_controller_override,
    settings.exquis_out_port,
  ]); // midiTick forces re-run on device connect/disconnect

  // When the active MIDI input is a LinnStrument 128, resolve the matching raw
  // Web MIDI output port for NRPN configuration sends and CC LED updates.
  // No sysex required — regular Web MIDI access is sufficient.
  const linnstrumentRawPorts = useMemo(() => {
    if (!midi || !settings.midiin_device || settings.midiin_device === "OFF") return null;
    const rawIn = midi.inputs.get(settings.midiin_device);
    if (!rawIn) return null;
    const ctrl = resolveInputController(rawIn, settings.midiin_controller_override);
    if (!ctrl || ctrl.id !== "linnstrument") return null;
    const rawOut = resolveBidirectionalControllerOutputPort(
      midi.outputs,
      rawIn,
      ctrl,
      settings.linnstrument_out_port ?? null,
    );
    if (!rawOut) return null;
    return { input: rawIn, output: rawOut };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    midi,
    midiTick,
    settings.midiin_device,
    settings.midiin_controller_override,
    settings.linnstrument_out_port,
  ]); // midiTick forces re-run on device connect/disconnect

  const hakenRawPorts = useMemo(() => {
    if (!midi || !settings.midiin_device || settings.midiin_device === "OFF") return null;
    const rawIn = midi.inputs.get(settings.midiin_device);
    if (!rawIn) return null;
    const ctrl = resolveInputController(rawIn, settings.midiin_controller_override);
    if (!ctrl || ctrl.id !== "hakenaudio") return null;
    const rawOut = resolveBidirectionalControllerOutputPort(
      midi.outputs,
      rawIn,
      ctrl,
      settings.hakenaudio_out_port ?? null,
    );
    if (!rawOut) return null;
    return { input: rawIn, output: rawOut };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    midi,
    midiTick,
    settings.midiin_device,
    settings.midiin_controller_override,
    settings.hakenaudio_out_port,
  ]);

  return {
    synth,
    retryAudioOutputs,
    enginesLoading,
    startingPatchAudio,
    engineStartupErrors,
    readySampleInstrument,
    midi,
    midiAccess,
    midiAccessError,
    ensureMidiAccess,
    enableWebMidi: ensureMidiAccess,
    disableWebMidi: disableMidiAccess,
    midiTick,
    loading,
    midiLearnActive,
    setMidiLearnActive,
    hakenPedalLearnActive,
    setHakenPedalLearnActive,
    octaveTranspose,
    setOctaveTranspose,
    octaveDeferred,
    shiftOctave,
    resetOctave,
    toggleOctaveDeferred,
    onVolumeChange,
    applyDsfControls,
    applySampleEnvelope,
    oscLayerSwitches: oscSwitches.current,
    onOscLayerVolumeChange,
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
  };
};

export default useSynthWiring;
