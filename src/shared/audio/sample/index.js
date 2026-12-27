// This module owns the built-in browser sample synth.
// It maps Hexatone note events onto decoded sample instruments and retunes them
// in the browser AudioContext, while exposing the same makeHex/note lifecycle
// interface as the other synth backends. It does not resolve controller input.

import { createSampleBufferCache } from "./buffer-cache.js";
import { isMobileDevice } from "../../ui/device.js";
import { sharedAudioContext, ensureSharedAudioContext, discardSharedAudioContext } from "../shared-context.js";
import { outputAudioTime, scheduledOutputTime } from "../../midi/output-transaction.js";
import { installAudioGestureRecovery } from "./gesture-recovery.js";
import { createRecoveryGate } from "../recovery-gate.js";
import { recordTouchAudio, startEngineTiming } from "../runtime-diagnostics.js";
import { smoothOutputToggle } from "../output-toggle.js";
import { createSampleWorklet, sampleEngineUsesWorklet } from "./worklet-output.js";

import { instruments } from "./instruments.js";
import { sampleVolumeGain } from "../sample-volume.js";
import { scalaToCents } from "../../tuning/parse-scale.js";
import { debugLog, errorLog, warnLog } from "../../../debug/logging.js";

// Three concepts:
// Coordinates -> Scale degree -> Pitch/midi

// ─── Single shared AudioContext ───────────────────────────────────────────────
// Created lazily inside prepare() which is only called after a user gesture,
// satisfying Chrome's autoplay policy. Reused across all synth instances to
// avoid hitting the browser's context limit (~6).

// ─── Decoded buffer cache ──────────────────────────────────────────────────────
// Keyed by fileName. Decoded AudioBuffers are context-bound, so the cache is
// invalidated whenever sharedAudioContext is replaced (rare — only if the old
// context is closed and a new one is created).
// Without this cache, every port-connect or preset change that recreates the
// sample synth instance would leave decodedBuffers = null until prepare()
// resolves, causing the first note to be silent (the user would only hear the
// previous note's decaying release tail — a short "peep").
const MiB = 1024 * 1024;
const AFTERTOUCH_TIME_CONSTANT = 0.04;
const mobile = isMobileDevice();
const decodedBufferCache = createSampleBufferCache((mobile ? 48 : 128) * MiB,
  buffers => buffers.reduce((total, buffer) => total + buffer.length * buffer.numberOfChannels * 4, 0));
let decodedBufferCacheContext = null; // the AudioContext the cache was built for
const rawSampleBufferCache = createSampleBufferCache((mobile ? 8 : 24) * MiB,
  buffers => buffers.reduce((total, buffer) => total + buffer.byteLength, 0));
let rawSampleBufferPromises = {};
let keepAliveSource = null;
let keepAliveGain = null;

// ─── iOS Detection ─────────────────────────────────────────────────────────────
const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// ─── iOS Audio Context Resume Handler ──────────────────────────────────────────
// On iOS, AudioContext can become suspended when app goes to background.
// This handler resumes it when the page becomes visible again.
let iosVisibilityHandler = null;
let iosPageShowHandler = null;
let iosPageHideHandler = null;
let iosForceRecreateOnPrepare = false;
let removeAudioGestureRecovery = null;
let iosNeedsGestureRestart = false;

const createSharedAudioContext = () => {
  const context = ensureSharedAudioContext();

  iosForceRecreateOnPrepare = false;
  iosNeedsGestureRestart = false;
  setupIOSAudioHandler();

  return context;
};

export const primeSharedSampleAudio = async () => {
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    createSharedAudioContext();
  } else if (isIOS && !removeAudioGestureRecovery) {
    setupIOSAudioHandler();
  }
  if (
    sharedAudioContext &&
    (sharedAudioContext.state === "suspended" || sharedAudioContext.state === "interrupted")
  ) {
    try {
      await sharedAudioContext.resume();
    } catch (e) {
      warnLog("AudioContext prime failed:", e.message);
    }
  }
  ensureKeepAliveNode();
  return sharedAudioContext;
};

export const peekSharedAudioContext = () => sharedAudioContext;

// Explicit audio recovery is also used by AudioWorklet backends which share
// this context but do not own a sample-synth instance. Honor iOS's stale
// context flag before simply resuming the old graph.
export const recoverSharedAudioContext = async ({ forceRecreate = false } = {}) => {
  if (
    (forceRecreate || (isIOS && iosForceRecreateOnPrepare)) && sharedAudioContext &&
    sharedAudioContext.state !== "closed"
  ) {
    const staleContext = sharedAudioContext;
    discardSharedAudioContext(staleContext);
    clearKeepAliveNode();
    decodedBufferCache.clear();
    decodedBufferCacheContext = null;
    try {
      Promise.resolve(staleContext?.close()).catch((error) => {
        warnLog("iOS: Failed to close stale AudioContext:", error.message);
      });
    } catch (error) {
      warnLog("iOS: Failed to close stale AudioContext:", error.message);
    }
  }
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    createSharedAudioContext();
    decodedBufferCache.clear();
    decodedBufferCacheContext = null;
  }
  if (sharedAudioContext.state === "suspended" || sharedAudioContext.state === "interrupted") {
    await sharedAudioContext.resume();
  }
  ensureKeepAliveNode();
  return sharedAudioContext;
};

const ensureKeepAliveNode = () => {
  if (!sharedAudioContext || sharedAudioContext.state === "closed") return;
  if (keepAliveSource && keepAliveGain) return;
  keepAliveGain = sharedAudioContext.createGain();
  // A truly zero-value keepalive can be optimized away by some engines,
  // letting the context fall asleep after a short idle period. Keep an
  // effectively inaudible floor so the output graph stays active.
  keepAliveGain.gain.value = 0.000001;
  keepAliveGain.connect(sharedAudioContext.destination);
  keepAliveSource = sharedAudioContext.createConstantSource();
  keepAliveSource.offset.value = 1;
  keepAliveSource.connect(keepAliveGain);
  keepAliveSource.start();
};

const clearKeepAliveNode = () => {
  try {
    keepAliveSource?.stop?.();
  } catch {
    // ignore repeated stop on teardown/recreate
  }
  try {
    keepAliveSource?.disconnect?.();
  } catch {
    // ignore disconnect errors during teardown
  }
  try {
    keepAliveGain?.disconnect?.();
  } catch {
    // ignore disconnect errors during teardown
  }
  keepAliveSource = null;
  keepAliveGain = null;
};

const setupIOSAudioHandler = () => {
  if (!isIOS) return;
  removeAudioGestureRecovery?.();
  removeAudioGestureRecovery = installAudioGestureRecovery(
    document,
    () => sharedAudioContext,
    () => {
      // A resumed graph is usable: don't destroy it on the next prepare.
      iosForceRecreateOnPrepare = false;
    },
    (error) => warnLog("iOS: Audio gesture resume failed:", error.message),
    () => {
      const interrupted = iosNeedsGestureRestart;
      iosNeedsGestureRestart = false;
      return interrupted;
    },
  );

  // Remove existing handler if any
  if (iosVisibilityHandler) {
    document.removeEventListener("visibilitychange", iosVisibilityHandler);
  }

  iosVisibilityHandler = async () => {
    if (document.visibilityState === "hidden") {
      iosForceRecreateOnPrepare = true;
      iosNeedsGestureRestart = true;
      return;
    }
    if (document.visibilityState === "visible" && sharedAudioContext) {
      if (sharedAudioContext.state === "suspended" || sharedAudioContext.state === "interrupted") {
        try {
          await sharedAudioContext.resume();
          debugLog("audio", "iOS: AudioContext resumed on visibility change");
        } catch (e) {
          warnLog("iOS: Failed to resume AudioContext:", e.message);
        }
      }
    }
  };

  document.addEventListener("visibilitychange", iosVisibilityHandler);

  // Also handle page show (for iOS Safari when returning from background)
  if (iosPageShowHandler) {
    window.removeEventListener("pageshow", iosPageShowHandler);
  }

  iosPageShowHandler = async () => {
    if (
      sharedAudioContext &&
      sharedAudioContext.state !== "running" &&
      sharedAudioContext.state !== "closed"
    ) {
      try {
        await sharedAudioContext.resume();
        debugLog("audio", "iOS: AudioContext resumed on pageshow");
      } catch (e) {
        warnLog("iOS: Failed to resume AudioContext on pageshow:", e.message);
      }
    }
  };

  window.addEventListener("pageshow", iosPageShowHandler);

  if (iosPageHideHandler) {
    window.removeEventListener("pagehide", iosPageHideHandler);
  }

  iosPageHideHandler = () => {
    iosForceRecreateOnPrepare = true;
    iosNeedsGestureRestart = true;
  };

  window.addEventListener("pagehide", iosPageHideHandler);
};

// ─── Single findInstrument replaces six identical loops ───────────────────────
const findInstrument = (fileName) => {
  for (const group of instruments) {
    for (const instrument of group.instruments) {
      if (instrument.fileName === fileName) {
        return instrument;
      }
    }
  }
  errorLog("Unable to find configured instrument:", fileName);
  return null;
};

// Each instrument has samples nominally at 110, 220, 440 and 880 Hz. An
// instrument's tuning lists each sample's measured deviation in cents
// (tools/samples/measure_sample_tuning.py), so playback corrects it.
export const SAMPLE_NOMINAL_HZ = Object.freeze([110, 220, 440, 880]);
export function sampleLayoutFor(instrument) {
  return {
    loopPoints: instrument.loopPoints || [0, 0, 0, 0, 0, 0, 0, 0],
    frequencies: SAMPLE_NOMINAL_HZ.map((hz, i) => hz * 2 ** ((instrument.tuning?.[i] ?? 0) / 1200)),
  };
}

const fetchRawSampleBuffers = async (fileName) => {
  const cached = rawSampleBufferCache.get(fileName);
  if (cached) return cached;
  if (!rawSampleBufferPromises[fileName]) {
    rawSampleBufferPromises[fileName] = Promise.all([
      fetch(`sounds/${fileName}110.mp3`).then((r) => r.arrayBuffer()),
      fetch(`sounds/${fileName}220.mp3`).then((r) => r.arrayBuffer()),
      fetch(`sounds/${fileName}440.mp3`).then((r) => r.arrayBuffer()),
      fetch(`sounds/${fileName}880.mp3`).then((r) => r.arrayBuffer()),
    ])
      .then((buffers) => {
        rawSampleBufferCache.set(fileName, buffers);
        return buffers;
      })
      .finally(() => {
        delete rawSampleBufferPromises[fileName];
      });
  }
  return rawSampleBufferPromises[fileName];
};

export const create_sample_synth = async (fileName, fundamental, reference_degree, scale) => {
  try {
    const instrument = findInstrument(fileName);
    if (!instrument) throw new Error(`Instrument not found: ${fileName}`);

    const {
      gain: sampleGain,
      loop: sampleLoop,
      velocity: velocity_response,
      velocity_floor = 0.15,
      velocity_exp = 0.75,
      aftertouch: aftertouch_amount = 0,
      filter_low,
      filter_mid,
      filter_high,
      filter_top_scale = 1,
      filter_tracking = 0,
      filter_reference_hz = 400,
    } = instrument;
    let sampleAttack = Number.isFinite(instrument.attack) ? instrument.attack : 0;
    let sampleRelease = Number.isFinite(instrument.release) ? instrument.release : 4.0;

    // Fit a quadratic through (0→low, 64→mid, 127→high) in log2-frequency space.
    // If the three-point spec is absent, fall back to fully open filter (no sweep).
    const filterCoeffs =
      filter_low && filter_mid && filter_high
        ? (() => {
          const n = 64 / 127;
          const C = Math.log2(filter_low);
          const lh = Math.log2(filter_high / filter_low);
          const lm = Math.log2(filter_mid / filter_low);
          const A = (lm - n * lh) / (n * n - n);
          const B = lh - A;
          return {
            A,
            B,
            C,
            topLogScale: Math.log2(Math.max(0.01, Math.min(1, Number(filter_top_scale) || 1))),
            tracking: Math.max(0, Math.min(1, Number(filter_tracking) || 0)),
            referenceHz:
              Number.isFinite(Number(filter_reference_hz)) && Number(filter_reference_hz) > 0
                ? Number(filter_reference_hz)
                : 400,
          };
        })()
        : null;
    const sampleLayout = sampleLayoutFor(instrument);
    // Internal Sounds play in an AudioWorklet (sample-processor.js), which
    // starts late notes in phase; the node graph remains as a developer
    // setting while the worklet is checked against it.
    const useWorklet = sampleEngineUsesWorklet();
    let worklet = null;
    let workletStats = null;
    let nextVoiceId = 0;
    const voicesById = new Map();
    const workletEngine = {
      register(hex) {
        const id = ++nextVoiceId;
        voicesById.set(id, hex);
        return id;
      },
    };
    const onWorkletEnded = (ids) => {
      for (const id of ids) {
        const hex = voicesById.get(id);
        voicesById.delete(id);
        if (hex?.voiceId === id) hex._onSourceEnded?.();
      }
    };
    const disposeWorklet = () => {
      worklet?.dispose();
      worklet = null;
      // The old node reports no more ends: its voices are over.
      const hexes = new Set(voicesById.values());
      voicesById.clear();
      for (const hex of hexes) hex._onSourceEnded?.();
    };
    // A worklet node renders until disconnected, so an engine that is shut
    // down or replaced frees its node once its last voice has ended. Used
    // again, it builds a new one in prepare().
    let disposeTimer = null;
    const cancelDisposal = () => {
      clearTimeout(disposeTimer);
      disposeTimer = null;
    };
    const disposeWhenSilent = () => {
      if (!useWorklet || disposeTimer) return;
      const check = () => {
        if (knownHexes.size > 0) { disposeTimer = setTimeout(check, 250); return; }
        disposeTimer = null;
        disposeWorklet();
      };
      // Let a PANIC fade finish first.
      disposeTimer = setTimeout(check, 50);
    };

    let decodedBuffers = null;
    let masterGain = null;
    let recoveryGate = null;
    let recoveryMuted = false;
    let outputFadePending = true;
    let masterVolume = 1.0;
    let preparePromise = null;
    let preparationEpoch = 0;
    // Last known mod wheel position (0–127). New notes initialize their filter
    // to this value so the first CC1 message never causes a discontinuous jump.
    let lastModWheel = 0;
    let controllerState = {
      ccValues: {},
      channelPressure: 0,
      pitchBend14: 8192,
    };

    let centsToReference = 0;
    if (reference_degree > 0) {
      centsToReference = scalaToCents(scale[reference_degree - 1]);
    }

    const activeHexes = new Set();
    // Normal note-off removes a voice from expression updates immediately,
    // but its release tail remains audible. Keep a second registry so PANIC
    // can hard-stop both held voices and tails already in progress.
    const knownHexes = new Set();

    const prepareSynth = async () => {
      if (preparePromise) return preparePromise;
      preparePromise = (async () => {
        const timing = startEngineTiming("samples");
        const epoch = preparationEpoch;
        const checkEpoch = () => {
          if (epoch !== preparationEpoch) throw new Error("Sample preparation superseded by audio recovery");
        };
        if (iosForceRecreateOnPrepare && sharedAudioContext?.state !== "closed") {
          const staleContext = sharedAudioContext;
          // Explicit recovery must not await a wedged iOS close() promise or
          // lose the user gesture before creating/resuming the replacement.
          discardSharedAudioContext(staleContext);
          clearKeepAliveNode();
          masterGain = null;
          decodedBuffers = null;
          try {
            Promise.resolve(staleContext?.close()).catch((e) => {
              warnLog("iOS: Failed to close stale AudioContext:", e.message);
            });
          } catch (e) {
            warnLog("iOS: Failed to close stale AudioContext:", e.message);
          }
        }

        if (!sharedAudioContext || sharedAudioContext.state === "closed") {
          createSharedAudioContext();
          masterGain = null;
        }

        // iOS: Always try to resume on prepare (might be suspended after backgrounding)
        if (
          sharedAudioContext.state === "suspended" ||
          sharedAudioContext.state === "interrupted"
        ) {
          try {
            await sharedAudioContext.resume();
            debugLog("audio", "AudioContext resumed, state:", sharedAudioContext.state);
          } catch (e) {
            warnLog("AudioContext autoplay blocked:", e.message);
            if (isIOS) {
              warnLog("iOS: Please tap somewhere to enable audio");
            }
          }
        }

        checkEpoch();
        if (isIOS && sharedAudioContext.state !== "running") {
          iosForceRecreateOnPrepare = true;
        }

        if (!masterGain) {
          masterGain = sharedAudioContext.createGain();
          masterGain.gain.value = masterVolume;
          recoveryGate?.disconnect();
          recoveryGate = createRecoveryGate(sharedAudioContext, true);
          outputFadePending = true;
          masterGain.connect(recoveryGate.node);
        }
        ensureKeepAliveNode();
        timing.mark("context");
        if (useWorklet) {
          if (!worklet || worklet.failed || worklet.context !== sharedAudioContext || worklet.destination !== masterGain) {
            disposeWorklet();
            const destination = masterGain;
            let next = null;
            next = await createSampleWorklet(sharedAudioContext, destination, {
              onEnded: onWorkletEnded,
              onStats: (stats) => { workletStats = stats; },
              // A failed processor never reports its voices' ends: end them
              // and free the node now. The next use builds a new one.
              onFailed: () => { if (next && worklet === next) { cancelDisposal(); disposeWorklet(); } },
            });
            next.destination = destination;
            try { checkEpoch(); }
            catch (error) { next.dispose(); throw error; }
            worklet = next;
          }
          timing.mark("worklet");
          const output = worklet;
          const checkOutput = () => {
            checkEpoch();
            if (worklet !== output) throw new Error("Sample worklet replaced during preparation");
          };
          // One engine sends an instrument; others in this context wait for it.
          let sentHere = false;
          for (;;) {
            const claim = output.claim(fileName);
            if (claim.ready) {
              const held = await claim.ready;
              checkOutput();
              if (held) break;
              continue;
            }
            try {
              const rawBuffers = await fetchRawSampleBuffers(fileName);
              timing.mark("fetch");
              checkOutput();
              const decoded = await Promise.all(
                rawBuffers.map((buf) => sharedAudioContext.decodeAudioData(buf.slice(0))),
              );
              timing.mark("decode");
              checkOutput();
              const zones = decoded.map((_, index) => ({
                loop: !!sampleLoop,
                loopStart: sampleLayout.loopPoints[index * 2] > 0 ? sampleLayout.loopPoints[index * 2] : 0,
                loopEnd: sampleLayout.loopPoints[index * 2 + 1] > 0 ? sampleLayout.loopPoints[index * 2 + 1] : 0,
              }));
              const sent = await output.send(claim.entry, fileName, decoded, zones, (mobile ? 48 : 128) * MiB);
              checkOutput();
              if (!sent) throw new Error("Sample worklet replaced before it held the instrument");
              sentHere = true;
              break;
            } catch (error) {
              claim.entry.settle(false);
              throw error;
            }
          }
          output.use(fileName);
          // The processor holds the data; here only which zones exist matters.
          decodedBuffers = SAMPLE_NOMINAL_HZ.map(() => true);
          timing.done({ instrument: fileName, engine: "worklet", decodedCacheHit: !sentHere, contextState: sharedAudioContext.state });
          return;
        }
        if (decodedBufferCacheContext !== sharedAudioContext) {
          decodedBufferCache.clear();
          decodedBufferCacheContext = sharedAudioContext;
        }
        const cached = decodedBufferCache.get(fileName);
        if (cached) {
          decodedBuffers = cached;
        } else {
          const rawBuffers = await fetchRawSampleBuffers(fileName);
          timing.mark("fetch");
          checkEpoch();
          const decoded = await Promise.all(
            rawBuffers.map((buf) => sharedAudioContext.decodeAudioData(buf.slice(0))),
          );
          timing.mark("decode");
          checkEpoch();
          decodedBuffers = decoded;
          decodedBufferCache.set(fileName, decodedBuffers);
        }
        timing.done({ instrument: fileName, decodedCacheHit: !!cached, contextState: sharedAudioContext.state });
      })();
      const currentPrepare = preparePromise;
      try {
        await currentPrepare;
      } finally {
        if (preparePromise === currentPrepare) preparePromise = null;
      }
    };

    const synth = {
      family: "sample",
      usesSharedAudioContext: true,
      getAudioContext: () => sharedAudioContext,
      // Notes are silent until prepare() has decoded the instrument and built
      // this engine's graph. Another engine can have the shared context
      // running long before that.
      isPrepared: () => !!decodedBuffers && !!masterGain && (!useWorklet || (!!worklet && !worklet.failed)),
      getDiagnosticOutput: () => recoveryGate?.node,
      muteForRecovery: (durationMs) => { recoveryMuted = true; return recoveryGate?.mute(durationMs); },
      fadeAfterRecovery: () => {
        recoveryMuted = false;
        if (!synth.isOutputPaused?.()) return recoveryGate?.fadeIn();
      },
      getDiagnostics: () => ({
        sampleCache: { raw: rawSampleBufferCache.diagnostics(), decoded: decodedBufferCache.diagnostics() },
        family: "sample", retainedHexes: knownHexes.size,
        engine: useWorklet ? "worklet" : "nodes", worklet: workletStats,
        audioContext: {
          state: sharedAudioContext?.state, sampleRate: sharedAudioContext?.sampleRate,
          currentTime: sharedAudioContext?.currentTime, baseLatency: sharedAudioContext?.baseLatency
        }
      }),
      hasVoices: () => knownHexes.size > 0,
      disposeWhenSilent,
      // ── Call once after a user gesture (e.g. preset selection) ───────────────
      // Creates/resumes the AudioContext and decodes all samples so that noteOn
      // is fully synchronous and has no latency.
      prepare: prepareSynth,

      setVolume: (value) => {
        // masterVolume is the output gain: the fader position through its law.
        masterVolume = sampleVolumeGain(Math.max(0, Math.min(1, value)));
        if (masterGain) {
          masterGain.gain.setTargetAtTime(masterVolume, sharedAudioContext.currentTime, 0.02);
        }
      },

      setEnvelope: ({ attackMs, releaseMs } = {}) => {
        if (Number.isFinite(attackMs)) sampleAttack = Math.max(0, Math.min(1000, attackMs)) / 1000;
        if (Number.isFinite(releaseMs)) sampleRelease = Math.max(0, Math.min(4000, releaseMs)) / 1000;
      },

      ensureAwake: async () => {
        if (!sharedAudioContext || sharedAudioContext.state === "closed" || !decodedBuffers ||
          (useWorklet && (!worklet || worklet.failed))) {
          await prepareSynth();
          return;
        }
        if (
          sharedAudioContext.state === "suspended" ||
          sharedAudioContext.state === "interrupted"
        ) {
          try {
            await sharedAudioContext.resume();
            ensureKeepAliveNode();
          } catch (e) {
            warnLog("AudioContext wake failed:", e.message);
          }
        }
      },

      forceAudioRebuild: async ({ forceRecreate = false, sharedContext = null, } = {}) => {
        if (sharedContext) {
          if (
            sharedContext !== sharedAudioContext || sharedContext.state === "closed"
          ) {
            throw new Error("Sample recovery received a stale context");
          }

          // Rebuild this engine's graph without replacing the shared context.
          for (const hex of [...knownHexes]) hex.allSoundOff();

          preparationEpoch += 1;
          preparePromise = null;
          iosForceRecreateOnPrepare = false;

          disposeWorklet();
          masterGain?.disconnect();
          recoveryGate?.disconnect();
          masterGain = null;
          recoveryGate = null;
          decodedBuffers = null;
        } else {
          // Manual recovery intentionally ends this engine's voices; automatic
          // gesture recovery preserves the graph and continues to use ensureAwake.
          if (isIOS || forceRecreate) for (const hex of [...knownHexes]) hex.allSoundOff();
          if (isIOS || forceRecreate) iosForceRecreateOnPrepare = true;
          // A background resume may never settle. Explicit recovery must not
          // queue behind it; the replacement context is started by this gesture.
          if (isIOS || forceRecreate) {
            preparationEpoch += 1;
            preparePromise = null;
          }
        }
        await prepareSynth();
      },

      currentTime: () => sharedAudioContext?.currentTime ?? null,

      // CC1 is a zone-wide control. Apply it once at synth level so every
      // current voice follows the wheel without routing through every
      // composite note (which duplicates external MPE/OSC traffic).
      applyZoneModwheel: (value) => {
        lastModWheel = value;
        for (const hex of activeHexes) hex.cc74(value);
      },

      rememberControllerState: (state = {}) => {
        controllerState = {
          ...controllerState,
          ...state,
          ccValues: {
            ...controllerState.ccValues,
            ...(state.ccValues || {}),
          },
        };
        lastModWheel = controllerState.ccValues[1] ?? 0;
      },

      applyControllerState: (state = {}) => {
        controllerState = {
          ...controllerState,
          ...state,
          ccValues: {
            ...controllerState.ccValues,
            ...(state.ccValues || {}),
          },
        };
        lastModWheel = controllerState.ccValues[1] ?? 0;
      },

      makeHex: (
        coords,
        cents,
        steps,
        equaves,
        equivSteps,
        cents_prev,
        cents_next,
        note_played,
        velocity_played,
        _bend,
        _degree0toRef_ratio,
        playbackOptions = {},
      ) => {
        cancelDisposal();
        const hex = new (useWorklet ? WorkletHex : ActiveHex)(
          coords,
          cents,
          velocity_played,
          note_played,
          fundamental,
          centsToReference,
          playbackOptions?.playbackSourceCents,
          sampleGain,
          sampleAttack,
          sampleRelease,
          sampleLoop,
          sampleLayout,
          velocity_response,
          velocity_floor,
          velocity_exp,
          aftertouch_amount,
          filterCoeffs,
          decodedBuffers,
          sharedAudioContext,
          masterGain,
          lastModWheel,
          (v) => {
            lastModWheel = v;
          },
        );
        hex.instrumentKey = fileName;
        hex.engine = workletEngine;
        activeHexes.add(hex);
        knownHexes.add(hex);
        let firstPatchAttack = playbackOptions.patchAttack === true;
        const patchSignal = playbackOptions.patchSignal;
        const cancelPendingAttack = () => {
          if (hex.audioContext.currentTime < hex.attackTime) hex.noteOff(0);
        };
        const originalNoteOn = hex.noteOn.bind(hex);
        hex.noteOn = (...values) => {
          // Voices may be allocated before decode completes or survive a
          // context rebuild. Resolve resources at attack, not allocation.
          hex.sampleBuffer = decodedBuffers;
          hex.audioContext = sharedAudioContext;
          hex.masterGain = masterGain;
          hex.worklet = worklet;
          hex._attackAttempted = true;
          if (!decodedBuffers || recoveryMuted || !audioAttackAllowed(sharedAudioContext)) return;
          const patchAttack = firstPatchAttack;
          const signal = patchAttack ? patchSignal : undefined;
          firstPatchAttack = false;
          if (signal?.aborted) return;
          originalNoteOn(values[0], patchAttack);
          if (signal && hex.audioContext.currentTime < hex.attackTime)
            signal.addEventListener("abort", cancelPendingAttack, { once: true });
        };
        hex._sourceEnded = false;
        hex.needsRetainedVoiceRecovery = () => hex._sourceEnded === true || hex.release === true ||
          (hex._attackAttempted === true && (!hex.source ||
            hex.audioContext !== sharedAudioContext || hex.audioContext?.state === "closed"));
        hex._onSourceEnded = () => {
          patchSignal?.removeEventListener("abort", cancelPendingAttack);
          hex._sourceEnded = true;
          activeHexes.delete(hex);
          knownHexes.delete(hex);
        };
        const originalNoteOff = hex.noteOff.bind(hex);
        hex.noteOff = (...args) => {
          originalNoteOff(...args);
          activeHexes.delete(hex);
          if (!hex.source) knownHexes.delete(hex);
        };
        return hex;
      },

      releaseAll: () => {
        for (const hex of [...activeHexes]) hex.noteOff(0);
      },

      allSoundOff: () => {
        for (const hex of [...knownHexes]) hex.allSoundOff();
        activeHexes.clear();
        knownHexes.clear();
      },
    };
    synth.shutdown = ({ panic = false } = {}) => {
      if (panic) synth.allSoundOff();
      else synth.releaseAll();
      disposeWhenSilent();
    };
    return smoothOutputToggle(synth, {
      keepWarm: true,
      needsFadeIn: () => outputFadePending,
      mute: durationMs => recoveryGate?.mute(durationMs),
      fadeIn: ({ durationMs }) => {
        if (!recoveryMuted) {
          outputFadePending = false;
          recoveryGate?.fadeIn({ fromCurrent: true, durationMs });
        }
      },
    });
  } catch (e) {
    errorLog(e);
  }
};

function ActiveHex(
  coords,
  cents,
  velocity_played,
  note_played,
  fundamental,
  centsToReference,
  playbackSourceCents,
  sampleGain,
  sampleAttack,
  sampleRelease,
  sampleLoop,
  sampleLayout,
  velocity_response,
  velocity_floor,
  velocity_exp,
  aftertouch_amount,
  filterCoeffs,
  sampleBuffer,
  audioContext,
  masterGain,
  initialModWheel,
  setModWheel,
) {
  this.coords = coords;
  this.release = false;
  this.cents = cents;
  this.velocity_played = velocity_played;
  this.note_played = note_played;
  this.fundamental = fundamental;
  this.centsToReference = centsToReference;
  this.playbackSourceCents = Number.isFinite(Number(playbackSourceCents))
    ? Number(playbackSourceCents)
    : cents;
  this.sampleGain = sampleGain;
  this.sampleAttack = sampleAttack;
  this.sampleRelease = sampleRelease;
  this.sampleLoop = sampleLoop;
  this.sampleLoopPoints = sampleLayout.loopPoints;
  this.sampleFrequencies = sampleLayout.frequencies;
  this.velocity_response = velocity_response;
  this.velocity_floor = velocity_floor;
  this.velocity_exp = velocity_exp;
  this.aftertouch_amount = aftertouch_amount;
  this.filterCoeffs = filterCoeffs; // quadratic log2-freq coefficients {A,B,C}, or null
  this.sampleBuffer = sampleBuffer;
  this.audioContext = audioContext;
  this.masterGain = masterGain || null;
  this.initialModWheel = initialModWheel || 0;
  this._setModWheel = setModWheel || null;
  this._noteOffCalled = false; // Guard against double noteOff
}

function filterCutoffForVoice(filterCoeffs, position, playedFrequency, audioContext) {
  if (!filterCoeffs) return 20000;
  const { A, B, C, topLogScale = 0, tracking = 0, referenceHz = 400 } = filterCoeffs;
  // Keep the low/mid curve intact; gently reduce only the upper expression
  // range, reaching the instrument's top scale at MIDI 127.
  const upper = Math.max(0, (position * 127 - 64) / 63);
  const baseCutoff = Math.pow(2, A * position * position + B * position + C + topLogScale * upper * upper);
  const trackingRatio =
    tracking > 0 && Number.isFinite(playedFrequency) && playedFrequency > 0
      ? Math.pow(playedFrequency / referenceHz, tracking)
      : 1;
  const sampleRate = Number(audioContext?.sampleRate) || 48000;
  const maximum = Math.min(20000, sampleRate * 0.45);
  return Math.max(20, Math.min(maximum, baseCutoff * trackingRatio));
}

function expressionGainAt(state, time) {
  const elapsed = Math.max(0, time - state.startTime);
  return state.target + (state.from - state.target) * Math.exp(-elapsed / state.timeConstant);
}

function holdExpressionGain(voice, time) {
  if (!voice.gainNode || !voice.expressionGainState) return;
  const state = voice.expressionGainState;
  const value = expressionGainAt(state, time);
  const gain = voice.gainNode.gain;
  gain.cancelScheduledValues(time);
  gain.setValueAtTime(value, time);
  voice.expressionGainState = {
    from: value,
    target: value,
    startTime: time,
    timeConstant: state.timeConstant,
  };
}

ActiveHex.prototype.noteOn = function (timestamp, patchAttack) {
  // Guard: prepare() may not have completed yet if the user is very fast
  if (!this.sampleBuffer || !this.audioContext) return;

  const freq = this.fundamental * Math.pow(2, (this.cents - this.centsToReference) / 1200);
  const sourceSelectionFreq =
    this.fundamental * Math.pow(2, (this.playbackSourceCents - this.centsToReference) / 1200);
  const vol = this.velocity_response
    ? this.velocity_floor +
    (1 - this.velocity_floor) * (this.velocity_played / 127) ** this.velocity_exp
    : 1.0 - this.velocity_floor;
  //console.log("vol:",vol);
  this.base_vol = vol;

  const source = this.audioContext.createBufferSource();

  // Choose the sample closest to the target frequency (boundaries at the
  // geometric means of the nominal pitches).
  const sampleNumber = sourceSelectionFreq > 622 ? 3 : sourceSelectionFreq > 311 ? 2 : sourceSelectionFreq > 155 ? 1 : 0;

  if (!this.sampleBuffer[sampleNumber]) return;

  source.buffer = this.sampleBuffer[sampleNumber];
  source.loop = this.sampleLoop;
  source.loopStart =
    this.sampleLoopPoints[sampleNumber * 2] > 0 ? this.sampleLoopPoints[sampleNumber * 2] : 0;
  source.loopEnd =
    this.sampleLoopPoints[sampleNumber * 2 + 1] > 0
      ? this.sampleLoopPoints[sampleNumber * 2 + 1]
      : 0;

  // The sample's measured pitch, not its nominal one, sets the playback rate.
  this.sampleFreq = this.sampleFrequencies[sampleNumber]; // stored so retune() can ramp playbackRate
  source.playbackRate.value = freq / this.sampleFreq;

  // Keep the note envelope separate from expression gain. MIDI aftertouch can
  // arrive throughout the attack; sharing one AudioParam would replace the
  // scheduled attack ramp whenever pressure changes.
  const envelopeNode = this.audioContext.createGain();
  const gainNode = this.audioContext.createGain();

  // Lowpass filter — cc74 (slide/timbre) and mod wheel sweep the cutoff.
  // Initialize to the current mod wheel position so the first CC1 event is seamless.
  // Without filter coefficients (filter_amount 0) cc74 has no effect, so the
  // voice has no filter node at all.
  let filterNode = null;
  if (this.filterCoeffs) {
    filterNode = this.audioContext.createBiquadFilter();
    filterNode.type = "lowpass";
    filterNode.Q.value = 1.0;
    const n = this.initialModWheel / 127;
    this._filterPosition = n;
    filterNode.frequency.value = filterCutoffForVoice(
      this.filterCoeffs,
      n,
      freq,
      this.audioContext,
    );
  }

  source.connect(envelopeNode);
  envelopeNode.connect(gainNode);
  // Keep the patch fade downstream of both expression automation and filter ringing.
  const gate = this.audioContext.createGain();
  if (filterNode) {
    gainNode.connect(filterNode);
    filterNode.connect(gate);
  } else gainNode.connect(gate);
  gate.connect(this.masterGain || this.audioContext.destination);
  this.patchGate = gate;

  envelopeNode.gain.value = 0;
  const start = scheduledOutputTime(this.audioContext, timestamp);
  this.patchRiseTime = patchAttack ? 0.001 : 0;
  gate.gain.value = patchAttack ? 0 : 1;
  if (patchAttack) {
    gate.gain.setValueAtTime(0, start);
    gate.gain.linearRampToValueAtTime(1, start + this.patchRiseTime);
  }
  source.start(start);
  this.attackTime = start;
  recordTouchAudio("samples", this.audioContext, (start - this.audioContext.currentTime) * 1000);
  this._sourceEnded = false;
  // A late completion from an older source must not invalidate a new attack.
  source.onended = () => {
    gate.disconnect();
    if (this.source === source) this._onSourceEnded?.();
  };
  const attackGain = this.sampleGain * vol;
  gainNode.gain.value = attackGain;
  this.expressionGainState = {
    from: attackGain,
    target: attackGain,
    startTime: this.audioContext.currentTime,
    timeConstant: AFTERTOUCH_TIME_CONSTANT,
  };
  if (Number.isFinite(this.sampleAttack) && this.sampleAttack > 0) {
    envelopeNode.gain.setValueAtTime(0, start);
    envelopeNode.gain.linearRampToValueAtTime(1, start + this.sampleAttack);
  } else {
    // A zero attack is an intentional step. Use an explicit value event rather
    // than relying on a zero time constant being handled consistently.
    envelopeNode.gain.setValueAtTime(1, start);
  }
  this.source = source;
  this.gainNode = gainNode;
  this.envelopeNode = envelopeNode;
  this.filterNode = filterNode;
};

/**
 * Retune a held note to a new cents value.
 *
 * Small jumps (TuneCell / FundamentalTuneCell drags): a brief anti-zipper time
 * constant (~5 ms) smooths the ~60 fps pointer-event stream without adding
 * perceptible glide — the pointer stream itself is the glide.
 *
 * Large jumps (octave shift, ≥ 400 ¢): instant setValueAtTime, matching the
 * MTS and MPE synths which also removed interpolation for octave-shift retunes.
 */
ActiveHex.prototype.retune = function (newCents) {
  if (this.release || !Number.isFinite(newCents)) return;
  const delta = Math.abs(newCents - this.cents);
  this.cents = newCents;
  // Before onset, retain the target so noteOn creates the source at its
  // intended pitch; smoothing is only for an already sounding source.
  if (!this.source) return;

  const freq = this.fundamental * Math.pow(2, (newCents - this.centsToReference) / 1200);
  const targetPlaybackRate = freq / this.sampleFreq;
  const now = outputAudioTime(this.audioContext);

  if (delta >= 400) {
    // Large jump (octave shift): instant — no audible glide artefact.
    this.source.playbackRate.setValueAtTime(targetPlaybackRate, now);
  } else {
    // Small change: ~5 ms anti-zipper smoothing.
    this.source.playbackRate.setTargetAtTime(targetPlaybackRate, now, 0.005);
  }

  if (this.filterNode && this.filterCoeffs?.tracking > 0) {
    const targetCutoff = filterCutoffForVoice(
      this.filterCoeffs,
      this._filterPosition ?? this.initialModWheel / 127,
      freq,
      this.audioContext,
    );
    this.filterNode.frequency.setTargetAtTime(targetCutoff, now, 0.005);
  }
};

// Standard wheel mode in Hexatone bends the internal sample engine directly in
// cents space. External MIDI/MPE outputs use raw pitch-bend passthrough instead.
ActiveHex.prototype.standardWheelRetune = function (newCents) {
  this.retune(newCents, true);
};

ActiveHex.prototype.sequenceRetune = function (newCents) {
  this.retune(newCents);
};

ActiveHex.prototype.aftertouch = function (value, value14 = null) {
  if (this.release || !this.gainNode) return;
  const pressure = Number.isFinite(value14)
    ? Math.max(0, Math.min(16256, value14)) / 16256
    : Math.max(0, Math.min(127, value)) / 127;
  const targetGain = this.sampleGain * this.base_vol * (1 + this.aftertouch_amount * pressure);
  const now = outputAudioTime(this.audioContext);
  const state = this.expressionGainState;
  const currentGain = state ? expressionGainAt(state, now) : this.gainNode.gain.value;
  this.gainNode.gain.cancelScheduledValues(now);
  this.gainNode.gain.setValueAtTime(currentGain, now);
  this.gainNode.gain.setTargetAtTime(targetGain, now, AFTERTOUCH_TIME_CONSTANT);
  this.expressionGainState = {
    from: currentGain,
    target: targetGain,
    startTime: now,
    timeConstant: AFTERTOUCH_TIME_CONSTANT,
  };
};

// pressure: same as aftertouch for the sample engine (gain modulation).
ActiveHex.prototype.pressure = function (value, value14 = null) {
  this.aftertouch(value, value14);
};

ActiveHex.prototype.applyNormalizedSnapshotPressure = function (value) {
  this.aftertouch(value * 127, value * 16256);
};
ActiveHex.prototype.applyNormalizedSnapshotTimbre = function (value) {
  this.cc74(value * 127, value * 16256);
};

// cc74 (slide / timbre): sweeps the lowpass filter cutoff.
// norm 0–1 maps logarithmically from filter_freq to filter_freq * 2^filter_amount.
// When filter_amount is 0 the filter is fully open and this is a no-op.
ActiveHex.prototype.cc74 = function (value, value14 = null) {
  if (this.release || !this.filterNode || !this.filterCoeffs) return;
  const n = Number.isFinite(value14)
    ? Math.max(0, Math.min(16256, value14)) / 16256
    : Math.max(0, Math.min(127, value)) / 127;
  this._filterPosition = n;
  const playedFrequency =
    this.fundamental * Math.pow(2, (this.cents - this.centsToReference) / 1200);
  const targetFreq = filterCutoffForVoice(this.filterCoeffs, n, playedFrequency, this.audioContext);
  this.filterNode.frequency.setTargetAtTime(targetFreq, this.audioContext.currentTime, 0.04);
};

// modwheel (CC1): broadcast to all active voices — drives the same filter as cc74.
// Also updates the synth-level lastModWheel so notes played after a wheel move
// initialize their filter at the correct position (no discontinuity on first event).
ActiveHex.prototype.modwheel = function (value) {
  if (this._setModWheel) this._setModWheel(value);
  this.cc74(value);
};
ActiveHex.prototype.expression = function () { };

ActiveHex.prototype.noteOff = function (_release_velocity, timestamp, fadeMs) {
  // Guard against double noteOff - prevents clicks from duplicate release calls
  if (this._noteOffCalled) return;
  this._noteOffCalled = true;
  this.release = true;

  if (this.gainNode && this.audioContext) {
    const now = scheduledOutputTime(this.audioContext, timestamp);
    if (now < this.attackTime) {
      this.source.stop(now);
      return;
    }
    // Freeze the smoothed aftertouch gain at its value at note-off. The
    // downstream release gate can then fade from that exact level without a
    // later pressure ramp continuing to change the release tail.
    holdExpressionGain(this, now);
    if (fadeMs != null) {
      const gain = this.patchGate.gain;
      const level = this.patchRiseTime ? Math.min(1, (now - this.attackTime) / this.patchRiseTime) : 1;
      gain.cancelScheduledValues(now);
      if (level < 1) gain.linearRampToValueAtTime(level, now);
      else gain.setValueAtTime(1, now);
      const end = now + fadeMs / 1000;
      gain.linearRampToValueAtTime(0, end);
      this.source.stop(end);
      return;
    }
    const releaseTime = Number.isFinite(this.sampleRelease)
      ? Math.max(0, this.sampleRelease)
      : 4.0;

    // Release on the per-voice gate downstream of the filter. Its starting
    // level is known from the optional patch rise, so note release does not
    // depend on cancelAndHoldAtTime or on reading a computed AudioParam value.
    // This also fades any filter output already ringing at note-off.
    const gain = this.patchGate.gain;
    const gateLevel = this.patchRiseTime
      ? Math.max(0, Math.min(1, (now - this.attackTime) / this.patchRiseTime))
      : 1;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gateLevel, now);

    // The configured release is the full fade duration. A linear ramp reaches
    // silence exactly at its endpoint instead of stopping at a nonzero gain.
    const end = now + releaseTime;
    if (releaseTime === 0) gain.setValueAtTime(0, now);
    else gain.linearRampToValueAtTime(0, end);
    if (this.source) this.source.stop(end);
  }
};

ActiveHex.prototype.allSoundOff = function () {
  this._noteOffCalled = true;
  this.release = true;
  if (!this.audioContext) return;
  const now = this.audioContext.currentTime;
  if (this.gainNode) {
    this.gainNode.gain.cancelScheduledValues?.(now);
    this.gainNode.gain.setValueAtTime?.(0, now);
    this.gainNode.gain.value = 0;
  }
  if (this.envelopeNode) {
    this.envelopeNode.gain.cancelScheduledValues?.(now);
    this.envelopeNode.gain.setValueAtTime?.(0, now);
    this.envelopeNode.gain.value = 0;
  }
  if (this.patchGate) {
    this.patchGate.gain.cancelScheduledValues?.(now);
    this.patchGate.gain.setValueAtTime?.(0, now);
    this.patchGate.gain.value = 0;
  }
  if (this.source) {
    try {
      this.source.stop(now);
    } catch {
      // The source may already have reached the end of a scheduled release.
    }
  }
  this._onSourceEnded?.();
};

// ─── Worklet voice ─────────────────────────────────────────────────────────────
// The same note lifecycle as ActiveHex, with the sound made by
// sample-processor.js. Each method posts the change at the frame the node
// graph would have scheduled it; the processor applies it there, and starts a
// late note where an on-time one would be.

function WorkletHex(...args) {
  ActiveHex.apply(this, args);
}
WorkletHex.prototype = Object.create(ActiveHex.prototype);
WorkletHex.prototype.constructor = WorkletHex;

// A change before a scheduled onset applies from the onset: the processor has
// no voice before then, as a source node applied it before starting.
WorkletHex.prototype.frameFor = function (time) {
  return Math.max(this.worklet.frameAt(time), this.startFrame ?? 0);
};

WorkletHex.prototype.frequencyFor = function (cents) {
  return this.fundamental * Math.pow(2, (cents - this.centsToReference) / 1200);
};

WorkletHex.prototype.noteOn = function (timestamp, patchAttack) {
  const worklet = this.worklet;
  if (!this.sampleBuffer || !this.audioContext || !worklet || worklet.failed) return;
  const freq = this.frequencyFor(this.cents);
  const sourceSelectionFreq = this.frequencyFor(this.playbackSourceCents);
  const vol = this.velocity_response
    ? this.velocity_floor + (1 - this.velocity_floor) * (this.velocity_played / 127) ** this.velocity_exp
    : 1.0 - this.velocity_floor;
  this.base_vol = vol;
  const sampleNumber = sourceSelectionFreq > 622 ? 3 : sourceSelectionFreq > 311 ? 2 : sourceSelectionFreq > 155 ? 1 : 0;
  if (!this.sampleBuffer[sampleNumber]) return;
  this.sampleFreq = this.sampleFrequencies[sampleNumber];
  const position = this.initialModWheel / 127;
  this._filterPosition = position;
  const start = scheduledOutputTime(this.audioContext, timestamp);
  const id = this.engine.register(this);
  this.voiceId = id;
  this.startFrame = worklet.frameAt(start);
  worklet.post({
    command: "start", id, key: this.instrumentKey, zone: sampleNumber,
    rate: freq / this.sampleFreq,
    gain: this.sampleGain * vol,
    attackMs: Number.isFinite(this.sampleAttack) && this.sampleAttack > 0 ? this.sampleAttack * 1000 : 0,
    cutoff: this.filterCoeffs ? filterCutoffForVoice(this.filterCoeffs, position, freq, this.audioContext) : null,
    riseMs: patchAttack ? 1 : 0,
    frame: this.startFrame,
  });
  this.patchRiseTime = patchAttack ? 0.001 : 0;
  this.attackTime = start;
  // Marks a started voice for the lifecycle checks in makeHex.
  this.source = { id };
  this._sourceEnded = false;
  recordTouchAudio("samples", this.audioContext, (start - this.audioContext.currentTime) * 1000);
};

WorkletHex.prototype.retune = function (newCents) {
  if (this.release || !Number.isFinite(newCents)) return;
  const delta = Math.abs(newCents - this.cents);
  this.cents = newCents;
  if (!this.source || !this.worklet) return;
  const freq = this.frequencyFor(newCents);
  const frame = this.frameFor(outputAudioTime(this.audioContext));
  // Octave shifts step; smaller moves glide (~5 ms anti-zipper), as ActiveHex.
  this.worklet.post({ command: "rate", id: this.voiceId, rate: freq / this.sampleFreq,
    timeConstant: delta >= 400 ? 0 : 0.005, frame });
  if (this.filterCoeffs?.tracking > 0) {
    const hz = filterCutoffForVoice(this.filterCoeffs, this._filterPosition ?? this.initialModWheel / 127, freq, this.audioContext);
    this.worklet.post({ command: "cutoff", id: this.voiceId, hz, timeConstant: 0.005, frame });
  }
};

WorkletHex.prototype.aftertouch = function (value, value14 = null) {
  if (this.release || !this.source || !this.worklet) return;
  const pressure = Number.isFinite(value14)
    ? Math.max(0, Math.min(16256, value14)) / 16256
    : Math.max(0, Math.min(127, value)) / 127;
  const gain = this.sampleGain * this.base_vol * (1 + this.aftertouch_amount * pressure);
  this.worklet.post({ command: "expression", id: this.voiceId, gain, timeConstant: AFTERTOUCH_TIME_CONSTANT,
    frame: this.frameFor(outputAudioTime(this.audioContext)) });
};

WorkletHex.prototype.cc74 = function (value, value14 = null) {
  if (this.release || !this.source || !this.worklet || !this.filterCoeffs) return;
  const n = Number.isFinite(value14)
    ? Math.max(0, Math.min(16256, value14)) / 16256
    : Math.max(0, Math.min(127, value)) / 127;
  this._filterPosition = n;
  const hz = filterCutoffForVoice(this.filterCoeffs, n, this.frequencyFor(this.cents), this.audioContext);
  this.worklet.post({ command: "cutoff", id: this.voiceId, hz, timeConstant: 0.04,
    frame: this.frameFor(this.audioContext.currentTime) });
};

WorkletHex.prototype.noteOff = function (_release_velocity, timestamp, fadeMs) {
  if (this._noteOffCalled) return;
  this._noteOffCalled = true;
  this.release = true;
  if (!this.source || !this.audioContext || !this.worklet) return;
  const now = scheduledOutputTime(this.audioContext, timestamp);
  // Released before its onset: it never sounds.
  if (now < this.attackTime) {
    this.worklet.post({ command: "cancel", id: this.voiceId });
    return;
  }
  const frame = this.worklet.frameAt(now);
  if (fadeMs != null) {
    this.worklet.post({ command: "fade", id: this.voiceId, fadeMs, frame });
    return;
  }
  const releaseSeconds = Number.isFinite(this.sampleRelease) ? Math.max(0, this.sampleRelease) : 4.0;
  this.worklet.post({ command: "stop", id: this.voiceId, releaseMs: releaseSeconds * 1000, frame });
};

// PANIC: a 5 ms fade from now, instead of the node graph's hard stop. A start
// still queued is cancelled, as stopping a source node cancels its start.
WorkletHex.prototype.allSoundOff = function () {
  this._noteOffCalled = true;
  this.release = true;
  if (this.source && this.worklet) {
    this.worklet.post({ command: "cancel", id: this.voiceId });
    this.worklet.post({ command: "fade", id: this.voiceId, fadeMs: 5 });
  }
  this._onSourceEnded?.();
};

// ─── iOS Audio Helper Exports ──────────────────────────────────────────────────

/**
 * Check if AudioContext is running (for UI indicators)
 */
export const isAudioContextRunning = () => {
  return sharedAudioContext?.state === "running";
};

/**
 * Get current AudioContext state (for debugging)
 */
export const getAudioContextState = () => {
  return sharedAudioContext?.state || "not created";
};

/**
 * Force resume AudioContext (call on user interaction if audio is muted)
 */
export const forceResumeAudioContext = async () => {
  if (sharedAudioContext && sharedAudioContext.state !== "running") {
    try {
      await sharedAudioContext.resume();
      debugLog("audio", "AudioContext force-resumed, state:", sharedAudioContext.state);
      return true;
    } catch (e) {
      warnLog("Failed to force-resume AudioContext:", e.message);
      return false;
    }
  }
  return sharedAudioContext?.state === "running";
};

/**
 * Check if running on iOS (for UI conditional rendering)
 */
export const isRunningOnIOS = () => isIOS;

export default create_sample_synth;
import { audioAttackAllowed } from "../attack-gate.js";
