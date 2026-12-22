import { SC_SYNTH_DEFS } from "./supercollider-layers.js";

import { DEFAULT_BRIDGE_URL } from "./osc/bridge-auth.js";
/**
 * Pure output construction plans. Keys describe engine identity, not live
 * expression controls. Port identity is supplied by the wiring lifetime's WeakMap;
 * it must never be persisted. Async adoption and current-control replay stay in
 * use-synth-wiring, so these plans neither open ports nor send messages.
 */
import { scalaToCents } from "../tuning/parse-scale.js";
import { sampleEnvelopeControlsFromSettings } from "./sample/envelope.js";
import { resolveMpeOutputZone } from "../midi/mpe-output-zone.js";

export function sampleOutputConfig(settings, tuning) {
  const args = [settings.instrument, settings.fundamental, tuning.referenceDegree, tuning.scale];
  return { key: JSON.stringify(args), args, controls: sampleEnvelopeControlsFromSettings(settings) };
}

export function monoOutputConfig(settings, tuning, output, portIdentity) {
  const args = {
    output,
    channel: settings.mono_channel ?? 0,
    bendRange: settings.mono_bend_range ?? 2,
    fundamental: settings.fundamental || 440,
    referenceCents:
      tuning.referenceDegree > 0 ? scalaToCents(tuning.scale[tuning.referenceDegree - 1]) : 0,
    velocity: settings.midi_velocity ?? 72,
    // These three controls have live setters and do not invalidate the engine.
    portamento: !!settings.mono_portamento,
    time: settings.mono_portamento_time ?? 80,
    expressionYCc: settings.mono_expression_y_cc ?? 74,
  };
  return {
    key: JSON.stringify([
      portIdentity(output),
      args.channel,
      args.bendRange,
      args.fundamental,
      args.referenceCents,
      args.velocity,
    ]),
    args,
  };
}

export function oscOutputConfig(settings, tuning) {
  const connection = [
    settings.osc_bridge_url || DEFAULT_BRIDGE_URL,
    SC_SYNTH_DEFS,
  ];
  const pitch = [settings.fundamental, tuning.referenceDegree, tuning.scale];
  return {
    key: JSON.stringify([...connection, !!settings.osc_local]),
    // Live controls are supplied at construction time, not captured in the key.
    args: (controls) => [
      ...connection,
      controls.volumes,
      controls.releaseEnvelope,
      controls.releaseTime,
      controls.rasterOnly,
      ...pitch,
      1,
      { retriggerBuzzFormant: controls.retrigger,
        ...(controls.signal ? { signal: controls.signal } : {}) },
    ],
  };
}

// The MIDI tab's values are what is sent: the zone resolves exactly as shown,
// and the Message Style and ranges are never replaced behind it (an input
// controller, Haken included, does not configure another output's synth).
export function mpeOutputConfig(settings, tuning, output, portIdentity) {
  const zone = resolveMpeOutputZone(settings);
  const routingAndPitch = [
    zone.managerKey,
    zone.lo,
    zone.hi,
    settings.fundamental,
    tuning.referenceDegree,
    tuning.centerDegree,
  ];
  const voiceSettings = [
    tuning.scale,
    settings.mpe_mode ?? "Ableton_workaround",
    settings.mpe_pitchbend_range ?? 48,
    settings.mpe_pitchbend_range_manager ?? 2,
    tuning.equivSteps,
    tuning.equivInterval,
  ];
  return {
    // Input anchoring moves the hardware-to-grid map, not the output pitch.
    // Keep its legacy constructor argument, but do not replace sounding voices.
    key: JSON.stringify([portIdentity(output), ...routingAndPitch, ...voiceSettings]),
    args: [
      output,
      ...routingAndPitch,
      settings.midiin_anchor_note,
      ...voiceSettings,
      undefined,
      undefined,
      !!settings.mpe_plus_output,
      !!settings.mpe_auto_generate_yz,
    ],
  };
}

export function mtsOutputConfig(
  settings,
  tuningRuntime,
  outputMode,
  portIdentity,
  getDynamicBulkConfig,
) {
  const bulk = ["bulk_dynamic_map", "bulk_static_map"].includes(outputMode.transportMode);
  const anchorNote = bulk ? outputMode.anchorNote : settings.midiin_anchor_note;
  const midiMapping = bulk ? "MTS_BULK" : outputMode.allocationMode === "mts2" ? "MTS2" : "MTS1";
  const args = {
    outputMode: { ...outputMode, anchorNote, midiMapping },
    tuningContext: {
      fundamental: tuningRuntime?.fundamental,
      degree0toRefAsArray: tuningRuntime?.degree0toRefAsArray,
      scale: tuningRuntime?.scale,
      equivInterval: tuningRuntime?.equivInterval,
      name: tuningRuntime?.name,
    },
    legacyInput: { midiin_device: settings.midiin_device, midiin_anchor_note: anchorNote },
    getDynamicBulkConfig:
      outputMode.transportMode === "bulk_dynamic_map" ? getDynamicBulkConfig : null,
  };
  // Only effective output configuration belongs in identity, not input metadata.
  const { output, ...mode } = args.outputMode;
  // Real-time voices calculate pitch from frequency; their legacy input anchor
  // is only metadata. Bulk maps do use their own anchor to build tuning tables.
  // Input remapping must not replace a real-time output and reattack held notes.
  if (!bulk) delete mode.anchorNote;
  return {
    key: JSON.stringify([portIdentity(output), mode, args.tuningContext]),
    args,
  };
}

// Input routing already converts the gesture to cents. The internal channel
// needs enough headroom for both the musical interval and Continuum slides,
// even when the incoming MPE hardware range is smaller than the interval.
export function fluidSynthPitchBendRange(settings) {
  const interval = Math.abs(scalaToCents(settings.midiin_bend_range ?? "1/1"));
  return Math.min(127, Math.ceil(Math.max(
    48, Number(settings.midiin_scale_bend_range) || 0, Number.isFinite(interval) ? interval / 100 : 0,
  )));
}

export function fluidSynthOutputConfig(settings, tuningRuntime, output, portIdentity) {
  const pitchBendRange = fluidSynthPitchBendRange(settings);
  const args = {
    outputMode: {
      output,
      velocity: settings.midi_velocity ?? 72,
      pitchBendRange,
    },
    tuningContext: {
      fundamental: tuningRuntime?.fundamental,
      degree0toRefAsArray: tuningRuntime?.degree0toRefAsArray,
      scale: tuningRuntime?.scale,
      equivInterval: tuningRuntime?.equivInterval,
      name: tuningRuntime?.name,
    },
  };
  // Bank and preset selections preserve voices on this transport. Runtime
  // revisions refresh UI/readiness but must not replace or reattack its child.
  const { output: _output, ...mode } = args.outputMode;
  return {
    key: JSON.stringify([portIdentity(output), mode, args.tuningContext]),
    args,
  };
}
