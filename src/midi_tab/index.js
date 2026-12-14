/**
 * Active MIDI Input settings coordinator, mounted by io-settings.jsx.
 * Resolves controller overrides/detection and delegates device-specific panels;
 * controller-anchor.js persists preferences and input runtimes apply them.
 */

import PropTypes from "prop-types";
import { useState } from "preact/hooks";
import {
  controllerRequiresMpeInput,
  detectController,
  getControllerMpeInputPolicy,
  getControllerById,
  getTonalPlexusInputMode,
} from "../shared/controllers/registry.js";
import { saveControllerPref, saveAnchor } from "../shared/input/controller-anchor.js";
import { buildControllerPresetAnchorUpdate } from "../shared/controllers/preset-anchors.js";
import { rememberControllerAnchorForReload } from "../shared/persistence/controller-anchor-reload.js";
import {
  deactivateLinnstrumentUserFirmware,
  isLinnstrumentUserFirmwareEligible,
} from "../shared/controllers/linnstrument-user-firmware.js";
import ScalaInput from "../hexatone_tab/scale/scala-input.js";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";
import GeneralInputSettings from "./general-input-settings.js";
import MpeInputSettings from "./mpe-input-settings.js";
import GenericKeyboardSettings from "./controllers/generic-keyboard-settings.js";
import TonalPlexusSettings from "./controllers/tonal-plexus-settings.js";
import LinnstrumentSettings from "./controllers/linnstrument-settings.js";
import LumatoneSettings from "./controllers/lumatone-settings.js";
import ExquisSettings from "./controllers/exquis-settings.js";
import ExquisArpeggiator from "./controllers/exquis-arpeggiator.jsx";
import HakenContinuumSettings from "./controllers/haken-continuum-settings.js";
import { buildAutoSelectInputProps } from "../shared/ui/input-selection.js";

const MANUAL_CONTROLLER_OPTIONS = [
  { id: "axis49", label: "AXIS-49" },
  { id: "exquis", label: "Exquis" },
  { id: "generic", label: "Generic Keyboard" },
  { id: "generic_mpe", label: "Generic MPE" },
  { id: "hakenaudio", label: "Haken Continuum" },
  { id: "linnstrument", label: "LinnStrument" },
  { id: "lumatone", label: "Lumatone" },
  { id: "tonalplexus", label: "Tonal Plexus" },
  { id: "ts41", label: "TS41" },
];

function resolveControllerSelection(overrideId, detectedController) {
  if (overrideId && overrideId !== "auto") {
    return getControllerById(overrideId);
  }
  return detectedController;
}

function resolveControllerDisplay(overrideId, detectedController, connectedDevice) {
  const selected = resolveControllerSelection(overrideId, detectedController);
  if (selected) return selected;
  return overrideId === "auto" && connectedDevice ? getControllerById("generic") : null;
}

const MIDIio = (props) => {
  const [collapsed, setCollapsed] = useState(
    () => sessionStorage.getItem("hexatone_midi_input_collapsed") !== "false",
  );
  // props.midiTick is unused directly — its presence as a changing prop forces
  // re-render when MIDI devices connect/disconnect, refreshing the inputs list.
  const connectedDevice =
    props.midi && props.settings.midiin_device && props.settings.midiin_device !== "OFF"
      ? Array.from(props.midi.inputs.values()).find((m) => m.id === props.settings.midiin_device)
      : null;
  const deviceName = connectedDevice?.name?.toLowerCase() ?? "";
  const controllerOverrideId = props.settings.midiin_controller_override || "auto";
  // Detect 2D controller (null when device is disconnected or unrecognised).
  const detectedController = detectController(deviceName);
  const autoUnknownController =
    controllerOverrideId === "auto" && !!connectedDevice && !detectedController;
  const ctrl = resolveControllerDisplay(controllerOverrideId, detectedController, connectedDevice);
  const resendAnchor = (update) => {
    const keys = props.keysRef?.current;
    if (!keys) return;
    // A same-value commit does not trigger the settings effects. Reapply the
    // displayed anchor to the live map before explicitly resending its colours.
    keys.updateInputRuntime?.(keys.inputRuntime, update);
    if (ctrl?.id === "exquis") keys.syncExquisLEDs?.();
    if (ctrl?.id === "lumatone") keys.syncLumatoneLEDs?.();
    if (ctrl?.id === "linnstrument") keys.syncLinnstrumentLEDs?.();
  };
  const saveTypedAnchor = (value) => {
    props.onChange("midiin_anchor_note", value);
    sessionStorage.setItem("midiin_anchor_note", String(value));
    if (!ctrl) return;
    saveAnchor(ctrl, value, props.settings);
    rememberControllerAnchorForReload(ctrl.id, value);
    for (const [key, anchor] of Object.entries(buildControllerPresetAnchorUpdate(ctrl.id, value)))
      props.onChange(key, anchor);
    if (value === props.settings.midiin_anchor_note) {
      resendAnchor({ midiin_anchor_note: value });
    }
  };
  const mpeInputPolicy = autoUnknownController ? "optional" : getControllerMpeInputPolicy(ctrl);
  const tonalPlexus41Mode =
    ctrl?.id === "tonalplexus" && getTonalPlexusInputMode(props.settings) === "blocks_41";
  const tonalPlexus205Mode =
    ctrl?.id === "tonalplexus" && getTonalPlexusInputMode(props.settings) === "layout_205";

  // midiin_anchor_note is the raw physical MIDI note number at the input anchor.
  const center_degree = props.settings.center_degree || 0;
  const centralNote = props.settings.midiin_anchor_note ?? 60;
  const anchorNoteRange = ctrl?.learnConstraints?.noteRange ?? { min: 0, max: 127 };
  const anchorChannelRange = ctrl?.learnConstraints?.channelRange ?? { min: 1, max: 16 };
  const anchorChannel = props.settings.midiin_anchor_channel ?? ctrl?.anchorChannelDefault ?? null;
  const controllerAnchorNote =
    props.settings.midiin_anchor_note ?? ctrl?.anchorDefault ?? anchorNoteRange.min;
  const seqAnchorChannel = props.settings.midiin_anchor_channel ?? 1;
  const lumatoneBypassAnchorUi = ctrl?.id === "lumatone" && !!props.settings.midi_passthrough;
  const lumatoneBypassAnchorChannelRange = { min: 1, max: 16 };

  // Channel transposition mode derived from midiin_steps_per_channel:
  //   null  → 'equave'  (one equave per channel, default)
  //   0     → 'none'    (all channels untransposed)
  //   N > 0 → 'custom'  (N scale degrees per channel)
  const spc = props.settings.midiin_steps_per_channel;
  const stepsMode = spc === null || spc === undefined ? "equave" : spc === 0 ? "none" : "custom";

  const setStepsMode = (mode) => {
    if (mode === "none") {
      props.onChange("midiin_steps_per_channel", 0);
      sessionStorage.setItem("midiin_steps_per_channel", "0");
    } else if (mode === "equave") {
      props.onChange("midiin_steps_per_channel", null);
      sessionStorage.removeItem("midiin_steps_per_channel");
    } else if (mode === "custom") {
      // Seed with the current equave size so the user has a sensible starting value.
      const initial = props.settings.equivSteps ?? 12;
      props.onChange("midiin_steps_per_channel", initial);
      sessionStorage.setItem("midiin_steps_per_channel", String(initial));
    }
  };

  // Channel Transposition is shown when sequential arithmetic is meaningful:
  //   - not in active 2D geometry mode
  //   - AND not a multichannel controller (Lumatone, LinnStrument, TonalPlexus —
  //     their channels encode layout geometry, not keyboard splits)
  const scaleMode = (props.settings.midiin_mapping_target || "hex_layout") === "scale";
  const using2DMap =
    ctrl &&
    !tonalPlexus41Mode &&
    !ctrl.supportsSequentialChannelOffset &&
    !props.settings.midi_passthrough;
  // Channel Transposition is shown when sequential channel-offset arithmetic is meaningful:
  //   - not in active 2D geometry mode
  //   - not when MPE is on (channels carry per-voice expression, not splits)
  //   - not for single-channel known controllers (AXIS-49, TS41, Push, Launchpad, Exquis)
  //     — they only ever send on one channel so transposition has no effect
  //   - shown for unknown controllers (may be a multichannel keyboard split)
  //   - shown for multichannel non-MPE controllers in sequential/bypass mode (Lumatone)
  //   - hidden in scale mode (pitch is mapped directly; geometry/channel layout irrelevant)
  const isMultiChannelSequential =
    !ctrl || ctrl.multiChannel || ctrl.supportsSequentialChannelOffset;
  const isLinnstrument = ctrl?.id === "linnstrument";
  const isHakenContinuum = ctrl?.id === "hakenaudio";
  const isGenericMpeController = ctrl?.id === "generic_mpe";
  const showMpeInputSection = mpeInputPolicy !== "never";
  const showMpeInputControls = mpeInputPolicy === "optional";
  const mpeInputEnabled =
    controllerRequiresMpeInput(ctrl) ||
    (mpeInputPolicy !== "never" && !!props.settings.midiin_mpe_input);
  const linnstrumentUserFirmwareEligible = isLinnstrumentUserFirmwareEligible({
    controllerId: ctrl?.id ?? null,
    scaleMode,
    midiPassthrough: !!props.settings.midi_passthrough,
    midiinDevice: props.settings.midiin_device,
  });
  const linnstrumentChannelAllocation = isLinnstrument
    ? props.settings.linnstrument_channel_allocation ||
      (mpeInputEnabled ? "channel_per_note" : "single_channel")
    : null;
  const showChannelTransposeLinnstrumentOverride =
    isLinnstrument && linnstrumentChannelAllocation === "channel_per_row";
  const showChannelTranspose =
    !scaleMode &&
    !using2DMap &&
    !mpeInputEnabled &&
    isMultiChannelSequential &&
    (!isLinnstrument || showChannelTransposeLinnstrumentOverride || stepsMode !== "none");
  const linnstrumentUserFirmwareActiveUi = linnstrumentUserFirmwareEligible;
  const mpeInputPrefsController = ctrl;
  const linnstrumentBypassNonMpeUi =
    isLinnstrument &&
    !scaleMode &&
    !linnstrumentUserFirmwareActiveUi &&
    linnstrumentChannelAllocation !== "channel_per_note";
  const linnstrumentBypassMpeUi =
    isLinnstrument &&
    !scaleMode &&
    !linnstrumentUserFirmwareActiveUi &&
    linnstrumentChannelAllocation === "channel_per_note";
  const showLegacyChannelWrap = !tonalPlexus41Mode && ctrl?.id !== "linnstrument";
  const linnstrumentPitchBendMode = props.settings.linnstrument_pitch_bend_mode || "off";
  const linnstrumentPitchBendShape = props.settings.linnstrument_pitch_bend_shape ?? 60;
  const linnstrumentXSpikeReduction = props.settings.linnstrument_x_spike_reduction ?? 25;
  const linnstrumentXInputSmoothing = props.settings.linnstrument_x_input_smoothing ?? 80;
  const showWheelToRecent = !(ctrl?.id === "exquis" && !mpeInputEnabled) && !isLinnstrument;
  const showPitchBendControls = !(ctrl?.id === "exquis" && !mpeInputEnabled);
  const showHakenContinuumUi = isHakenContinuum;
  const genericBypassesGeometry = ctrl?.id === "generic" || ctrl?.id === "generic_mpe";
  const mpeMemberChannelBounds = ctrl?.mpeMemberChannelBounds ?? null;
  const configurableMpeMemberChannelBounds = ctrl?.mpeVoiceChannels
    ? null
    : (mpeMemberChannelBounds ?? {
        min: 2,
        max: 16,
        defaultLo: 2,
        defaultHi: 8,
      });
  const configurableMpeMemberChannels = configurableMpeMemberChannelBounds
    ? Array.from(
        {
          length:
            configurableMpeMemberChannelBounds.max - configurableMpeMemberChannelBounds.min + 1,
        },
        (_, i) => i + configurableMpeMemberChannelBounds.min,
      )
    : [];
  const configurableMpeDefaultLo = configurableMpeMemberChannelBounds?.defaultLo ?? 2;
  const configurableMpeDefaultHi = configurableMpeMemberChannelBounds?.defaultHi ?? 8;
  const LINN_BEND_RANGE_SINGLE_DEFAULT = "1/1";
  const LINN_BEND_RANGE_MULTI_DEFAULT = "28/27";
  const seedLinnstrumentBendRange = (target) => {
    const current = props.settings.midiin_bend_range;
    if (target === LINN_BEND_RANGE_SINGLE_DEFAULT) {
      if (!current || current === LINN_BEND_RANGE_MULTI_DEFAULT) {
        props.onChange("midiin_bend_range", LINN_BEND_RANGE_SINGLE_DEFAULT);
        saveControllerPref(null, "midiin_bend_range", LINN_BEND_RANGE_SINGLE_DEFAULT);
      }
      return;
    }
    if (!current || current === LINN_BEND_RANGE_SINGLE_DEFAULT) {
      props.onChange("midiin_bend_range", LINN_BEND_RANGE_MULTI_DEFAULT);
      saveControllerPref(null, "midiin_bend_range", LINN_BEND_RANGE_MULTI_DEFAULT);
    }
  };
  const applyLinnstrumentMpeDefaults = () => {
    const currentLo = props.settings.midiin_mpe_lo_ch;
    const currentHi = props.settings.midiin_mpe_hi_ch;
    const currentManager = props.settings.midiin_mpe_manager_ch;
    if (!Number.isFinite(currentLo)) {
      props.onChange("midiin_mpe_lo_ch", 2);
      sessionStorage.setItem("midiin_mpe_lo_ch", "2");
    }
    if (!Number.isFinite(currentHi) || currentHi === 15) {
      props.onChange("midiin_mpe_hi_ch", 8);
      sessionStorage.setItem("midiin_mpe_hi_ch", "8");
    }
    if (!currentManager) {
      props.onChange("midiin_mpe_manager_ch", "1");
      sessionStorage.setItem("midiin_mpe_manager_ch", "1");
    }
    seedLinnstrumentBendRange(LINN_BEND_RANGE_MULTI_DEFAULT);
  };
  const applyLinnstrumentBypassNonMpeDefaults = () => {
    props.onChange("midiin_steps_per_channel", 0);
    sessionStorage.setItem("midiin_steps_per_channel", "0");
    props.onChange("midiin_channel_legacy", false);
    sessionStorage.setItem("midiin_channel_legacy", "false");
    props.onChange("wheel_to_recent", false);
    sessionStorage.setItem("wheel_to_recent", "false");
    seedLinnstrumentBendRange(LINN_BEND_RANGE_SINGLE_DEFAULT);
  };
  const applyLinnstrumentBypassRowDefaults = () => {
    props.onChange("midiin_steps_per_channel", 0);
    sessionStorage.setItem("midiin_steps_per_channel", "0");
    props.onChange("midiin_channel_legacy", false);
    sessionStorage.setItem("midiin_channel_legacy", "false");
    props.onChange("wheel_to_recent", false);
    sessionStorage.setItem("wheel_to_recent", "false");
    if (!Number.isFinite(props.settings.midiin_anchor_channel)) {
      props.onChange("midiin_anchor_channel", 1);
      sessionStorage.setItem("midiin_anchor_channel", "1");
    }
    seedLinnstrumentBendRange(LINN_BEND_RANGE_MULTI_DEFAULT);
  };
  const applyConfigurableMpeDefaults = () => {
    const currentLo = props.settings.midiin_mpe_lo_ch;
    const currentHi = props.settings.midiin_mpe_hi_ch;
    const currentManager = props.settings.midiin_mpe_manager_ch;
    const shouldSeedGenericHi =
      !mpeMemberChannelBounds &&
      (currentHi === undefined || currentHi === null || currentHi === 15);
    if (!Number.isFinite(currentLo)) {
      props.onChange("midiin_mpe_lo_ch", configurableMpeDefaultLo);
      sessionStorage.setItem("midiin_mpe_lo_ch", String(configurableMpeDefaultLo));
    }
    if (!Number.isFinite(currentHi) || shouldSeedGenericHi) {
      props.onChange("midiin_mpe_hi_ch", configurableMpeDefaultHi);
      sessionStorage.setItem("midiin_mpe_hi_ch", String(configurableMpeDefaultHi));
    }
    if (!currentManager) {
      props.onChange("midiin_mpe_manager_ch", "1");
      sessionStorage.setItem("midiin_mpe_manager_ch", "1");
    }
  };
  const onLinnstrumentChannelAllocationChange = (nextMode) => {
    const mpeEnabled = nextMode === "channel_per_note";
    props.onChange("linnstrument_channel_allocation", nextMode);
    saveControllerPref(ctrl, "linnstrument_channel_allocation", nextMode, props.settings, {
      linnstrument_channel_allocation: nextMode,
    });
    props.onChange("midiin_mpe_input", mpeEnabled);
    saveControllerPref(mpeInputPrefsController, "midiin_mpe_input", mpeEnabled, props.settings, {
      midiin_mpe_input: mpeEnabled,
    });
    if (nextMode === "single_channel") {
      applyLinnstrumentBypassNonMpeDefaults();
      return;
    }
    if (nextMode === "channel_per_row") {
      applyLinnstrumentBypassRowDefaults();
      return;
    }
    applyLinnstrumentMpeDefaults();
  };

  // mpeSetupOpen removed — MPE options are shown flat when MPE is enabled.

  const hasBasicMidi = !!props.midi;
  const hasSysexMidi = props.midiAccess === "sysex";
  const useAlternateControllerDescription =
    ctrl?.id === "exquis" && (scaleMode || !!props.settings.midi_passthrough);
  const controllerInfo =
    ctrl && (ctrl.description || ctrl.descriptionScale)
      ? {
          name: ctrl.id === "lumatone" && props.lumatoneFirmwareVersion
            ? `${ctrl.name} (${props.lumatoneFirmwareVersion})`
            : ctrl.id === "exquis"
              ? `Exquis${props.exquisLedStatus?.firmwareVersion ? ` (${props.exquisLedStatus.firmwareVersion})` : ""}`
              : ctrl.name,
          description:
            (useAlternateControllerDescription ? ctrl.descriptionScale : ctrl.description) ||
            ctrl.description ||
            ctrl.descriptionScale,
        }
      : null;

  const deactivateLinnstrumentUserFirmwareNow = () => {
    deactivateLinnstrumentUserFirmware(
      props.linnstrumentRawPorts?.output ?? null,
      props.keysRef?.current ?? null,
    );
  };

  return (
    <fieldset>
      <legend>
        <b>MIDI Input</b>
        <button
          type="button"
          class="section-collapse-toggle"
          aria-label={collapsed ? "Show MIDI Input settings" : "Hide MIDI Input settings"}
          aria-expanded={!collapsed}
          title={collapsed ? "Toggle to show MIDI Input settings" : "Toggle to hide MIDI Input settings"}
          onClick={() => {
            sessionStorage.setItem("hexatone_midi_input_collapsed", !collapsed);
            setCollapsed(!collapsed);
          }}
        >
          <span
            class={`disclosure-toggle-glyph disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`}
            aria-hidden="true"
          />
        </button>
      </legend>
      <GeneralInputSettings
        exquisPendingSettings={props.exquisPendingSettings}
        hasBasicMidi={hasBasicMidi}
        midi={props.midi}
        settings={props.settings}
        controller={ctrl}
        controllerOverrideId={controllerOverrideId}
        detectedController={detectedController}
        controllerInfo={controllerInfo}
        manualControllerOptions={MANUAL_CONTROLLER_OPTIONS}
        linnstrumentUserFirmwareEligible={linnstrumentUserFirmwareEligible}
        deactivateLinnstrumentUserFirmwareNow={deactivateLinnstrumentUserFirmwareNow}
        resolveControllerSelection={resolveControllerSelection}
        isLinnstrumentUserFirmwareEligible={isLinnstrumentUserFirmwareEligible}
        scaleMode={scaleMode}
        saveControllerPref={saveControllerPref}
        onChange={props.onChange}
      />

      {!collapsed && ctrl?.id === "tonalplexus" && (
        <TonalPlexusSettings
          value={getTonalPlexusInputMode(props.settings)}
          controller={ctrl}
          settings={props.settings}
          onChange={props.onChange}
          saveControllerPref={saveControllerPref}
        />
      )}

      {props.settings.midiin_device && props.settings.midiin_device !== "OFF" && (
        <>
          {/* ── MPE / Poly-AT Input ─────────────────────────────────────────────
              Shown first — MPE mode changes the meaning of all controls below it.
              Shown for MPE-capable controllers and unknown controllers.
              See claude-context/midi-input-ux.md for the full visibility spec. */}
          {!collapsed && showMpeInputSection && (
            <>
              {showMpeInputControls && !isHakenContinuum && !isGenericMpeController && (
                <label>
                  Enable MPE Input
                  <input
                    name="midiin_mpe_input"
                    type="checkbox"
                    checked={mpeInputEnabled}
                    onChange={(e) => {
                      props.onChange("midiin_mpe_input", e.target.checked);
                      if (e.target.checked && !linnstrumentBypassMpeUi && !ctrl?.mpeVoiceChannels) {
                        applyConfigurableMpeDefaults();
                      }
                      if (
                        ctrl?.id === "linnstrument" &&
                        props.settings.midi_passthrough &&
                        e.target.checked
                      ) {
                        applyLinnstrumentMpeDefaults();
                      }
                      if (
                        ctrl?.id === "linnstrument" &&
                        props.settings.midi_passthrough &&
                        !e.target.checked
                      ) {
                        applyLinnstrumentBypassNonMpeDefaults();
                      }
                      saveControllerPref(
                        mpeInputPrefsController,
                        "midiin_mpe_input",
                        e.target.checked,
                        props.settings,
                        { midiin_mpe_input: e.target.checked },
                      );
                    }}
                  />
                </label>
              )}

              {linnstrumentBypassMpeUi && (
                <MpeInputSettings
                  settings={props.settings}
                  memberChannels={Array.from({ length: 15 }, (_, i) => i + 2)}
                  defaultLo={2}
                  defaultHi={8}
                  onChange={props.onChange}
                />
              )}

              {mpeInputEnabled &&
                !linnstrumentBypassMpeUi &&
                !!configurableMpeMemberChannelBounds && (
                  <MpeInputSettings
                    settings={props.settings}
                    memberChannels={configurableMpeMemberChannels}
                    defaultLo={configurableMpeDefaultLo}
                    defaultHi={configurableMpeDefaultHi}
                    onChange={props.onChange}
                  />
                )}
              {/* MPE currently listens on all channels; range display is informational. */}
              {mpeInputEnabled &&
                !linnstrumentBypassMpeUi &&
                !ctrl?.mpeVoiceChannels &&
                !configurableMpeMemberChannelBounds && (
                  <label title="Hexatone currently accepts MPE voice data on all channels.">
                    Voice channels
                    <span class="sidebar-input settings-form__feedback">
                      all channels
                    </span>
                  </label>
                )}
              {mpeInputEnabled && !linnstrumentBypassMpeUi && ctrl?.mpeVoiceChannels && (
                <label title="Controller range is informational; Hexatone currently accepts MPE voice data on all channels.">
                  Voice channels
                  <span class="sidebar-input settings-form__feedback">
                    {ctrl.mpeVoiceChannels.lo}–{ctrl.mpeVoiceChannels.hi} typical; listening on all
                  </span>
                </label>
              )}
            </>
          )}

          {/* ── Known 2D controller / sequential anchor ── hidden in scale mode unless generic input still needs its anchor note. */}
          {(!scaleMode || genericBypassesGeometry) &&
            (ctrl ? (
              genericBypassesGeometry ? (
                <GenericKeyboardSettings
                  centerDegree={center_degree}
                  centralNote={centralNote}
                  anchorChannel={props.settings.midiin_anchor_channel ?? 1}
                  midiLearnActive={props.midiLearnActive}
                  showAnchorChannel={!mpeInputEnabled}
                  showGeometryInfo={!collapsed}
                  onChange={props.onChange}
                />
              ) : (
                <>
                  {/* Anchor: the physical key whose MIDI note (and channel, for multi-channel
                  controllers like Lumatone) maps to the central screen degree.
                  Used in both 2D-map mode and bypass mode. */}
                  <label class="center-degree-row center-degree-label">
                    {lumatoneBypassAnchorUi
                      ? `Anchor Channel`
                      : `Anchor Key → Central Degree (${center_degree})`}
                    <span class="sidebar-input settings-form__inline-fields settings-form__inline-fields--anchor">
                      {!lumatoneBypassAnchorUi && (
                        <button
                          type="button"
                          class="preset-action-btn settings-form__inline-button--nowrap"
                          onClick={() => props.onChange("midiLearnAnchor", !props.midiLearnActive)}
                          disabled={tonalPlexus205Mode}
                        >
                          {tonalPlexus205Mode
                            ? "Fixed"
                            : props.midiLearnActive
                              ? "● Listening…"
                              : "Learn"}
                        </button>
                      )}
                      {/* Channel field — shown for all known controllers except MPE ones in MPE
                      mode (channels are per-voice, not layout-encoding in that case).
                      Editable for multi-channel controllers (e.g. Lumatone);
                      greyed-out fixed "1" for single-channel controllers (e.g. AXIS-49). */}
                      {ctrl &&
                        !linnstrumentBypassMpeUi &&
                        !mpeInputEnabled &&
                        (ctrl.anchorChannelDefault != null ? (
                          <input
                            name="midiin_anchor_channel"
                            type="text"
                            inputMode="numeric"
                            title={
                              lumatoneBypassAnchorUi
                                ? `Untransposed anchor MIDI channel (${lumatoneBypassAnchorChannelRange.min}–${lumatoneBypassAnchorChannelRange.max})`
                                : `${tonalPlexus41Mode ? "Block" : "MIDI channel"} of anchor key (${anchorChannelRange.min}–${anchorChannelRange.max})`
                            }
                            class={`settings-form__compact-input settings-form__compact-input--channel${
                              tonalPlexus205Mode ? " settings-form__compact-input--disabled" : ""
                            }`}
                            key={`anchor-channel-${anchorChannel}`}
                            defaultValue={anchorChannel}
                            disabled={tonalPlexus205Mode}
                            {...buildAutoSelectInputProps()}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.target.blur();
                            }}
                            onBlur={(e) => {
                              const val = parseInt(e.target.value);
                              if (
                                !isNaN(val) &&
                                val >=
                                  (lumatoneBypassAnchorUi
                                    ? lumatoneBypassAnchorChannelRange.min
                                    : anchorChannelRange.min) &&
                                val <=
                                  (lumatoneBypassAnchorUi
                                    ? lumatoneBypassAnchorChannelRange.max
                                    : anchorChannelRange.max)
                              ) {
                                props.onChange("midiin_anchor_channel", val);
                                sessionStorage.setItem("midiin_anchor_channel", String(val));
                                if (val === props.settings.midiin_anchor_channel) {
                                  resendAnchor({ midiin_anchor_channel: val });
                                }
                                if (lumatoneBypassAnchorUi) {
                                  props.onChange("midiin_anchor_note", 60);
                                  sessionStorage.setItem("midiin_anchor_note", "60");
                                }
                              } else {
                                e.target.value = anchorChannel;
                              }
                            }}
                          />
                        ) : (
                          <input
                            type="text"
                            value="1"
                            disabled
                            title="Single-channel controller (ch 1)"
                            class="settings-form__compact-input settings-form__compact-input--channel settings-form__compact-input--disabled"
                          />
                        ))}
                      {/* Multi-channel 2D controllers interpret the shared anchor
                      note within their local note range. Single-channel /
                      sequential path uses the same midiin_anchor_note field
                      across the full 0–127 range. */}
                      {lumatoneBypassAnchorUi ? (
                        <span class="settings-form__inline-note-hint settings-form__feedback">
                          MIDI Note 60 plays Central Degree ({center_degree})
                        </span>
                      ) : ctrl?.multiChannel ? (
                        <input
                          name="midiin_anchor_note"
                          type="text"
                          inputMode="numeric"
                          title={`${tonalPlexus41Mode ? "Slot" : "Note number"} within anchor ${tonalPlexus41Mode ? "block" : "block"} (${anchorNoteRange.min}–${anchorNoteRange.max})`}
                          class={`settings-form__compact-input settings-form__compact-input--grow${
                            tonalPlexus205Mode ? " settings-form__compact-input--disabled" : ""
                          }`}
                          key={`anchor-note-${controllerAnchorNote}`}
                          defaultValue={controllerAnchorNote}
                          disabled={tonalPlexus205Mode}
                          {...buildAutoSelectInputProps()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.target.blur();
                          }}
                          onBlur={(e) => {
                            const val = parseInt(e.target.value);
                            if (
                              !isNaN(val) &&
                              val >= anchorNoteRange.min &&
                              val <= anchorNoteRange.max
                            ) {
                              saveTypedAnchor(val);
                            } else {
                              e.target.value = controllerAnchorNote;
                            }
                          }}
                        />
                      ) : (
                        <input
                          name="midiin_anchor_note"
                          type="text"
                          inputMode="numeric"
                          class="settings-form__compact-input settings-form__compact-input--grow"
                          key={`central-degree-${props.settings.midiin_anchor_note}`}
                          defaultValue={centralNote}
                          {...buildAutoSelectInputProps()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.target.blur();
                          }}
                          onBlur={(e) => {
                            const val = parseInt(e.target.value);
                            if (!isNaN(val) && val >= 0 && val <= 127) {
                              saveTypedAnchor(val);
                            } else {
                              e.target.value = centralNote;
                            }
                          }}
                        />
                      )}
                    </span>
                  </label>
                  {!isHakenContinuum &&
                    (genericBypassesGeometry ? (
                      <label>
                        2D Geometry
                        <span class="sidebar-input settings-form__feedback">
                          2D geometry is bypassed
                        </span>
                      </label>
                    ) : tonalPlexus41Mode ? (
                      <label>
                        2D Geometry
                        <span class="sidebar-input settings-form__feedback">
                          41 notes per block mode uses grouped block-slot translation
                        </span>
                      </label>
                    ) : (
                      <label>
                        Sequential mode (bypass 2D geometry)
                        <input
                          name="midi_passthrough"
                          type="checkbox"
                          checked={props.exquisPendingSettings?.midi_passthrough ?? !!props.settings.midi_passthrough}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            if (linnstrumentUserFirmwareEligible && e.target.checked) {
                              deactivateLinnstrumentUserFirmwareNow();
                            }
                            if (
                              ctrl?.id === "linnstrument" &&
                              e.target.checked &&
                              !mpeInputEnabled
                            ) {
                              applyLinnstrumentBypassNonMpeDefaults();
                            }
                            if (
                              ctrl?.id === "linnstrument" &&
                              e.target.checked &&
                              mpeInputEnabled
                            ) {
                              applyLinnstrumentMpeDefaults();
                            }
                            if (ctrl?.id === "lumatone" && e.target.checked) {
                              // The generated bypass layout encodes equave
                              // shifts in channels 1–16, so receive that map
                              // without legacy channel wrapping.
                              props.onChange("midiin_steps_per_channel", null);
                              sessionStorage.removeItem("midiin_steps_per_channel");
                              props.onChange("midiin_channel_legacy", false);
                              sessionStorage.setItem("midiin_channel_legacy", "false");
                            }
                            props.onChange("midi_passthrough", checked);
                            sessionStorage.setItem("midi_passthrough", checked);
                            saveControllerPref(
                              ctrl,
                              "midi_passthrough",
                              checked,
                              props.settings,
                              { midi_passthrough: checked },
                            );
                          }}
                        />
                      </label>
                    ))}

                  {!collapsed && isLinnstrument && (
                    <LinnstrumentSettings
                      ctrl={ctrl}
                      settings={props.settings}
                      scaleMode={scaleMode}
                      userFirmwareEligible={linnstrumentUserFirmwareEligible}
                      userFirmwareActiveUi={linnstrumentUserFirmwareActiveUi}
                      channelAllocation={linnstrumentChannelAllocation}
                      rawPorts={props.linnstrumentRawPorts}
                      midiOutputs={props.midi?.outputs}
                      keysRef={props.keysRef}
                      onChange={props.onChange}
                      onChannelAllocationChange={onLinnstrumentChannelAllocationChange}
                      saveControllerPref={saveControllerPref}
                      pitchBendMode={linnstrumentPitchBendMode}
                      pitchBendShape={linnstrumentPitchBendShape}
                      xSpikeReduction={linnstrumentXSpikeReduction}
                      xInputSmoothing={linnstrumentXInputSmoothing}
                      showStatusBlock={true}
                    />
                  )}

                  {!collapsed && ctrl?.id === "lumatone" && (
                    <LumatoneSettings
                      settings={props.settings}
                      snapshots={props.snapshots}
                      tuningRuntime={props.tuningRuntime}
                      rawPorts={props.lumatoneRawPorts}
                      midiOutputs={props.midi?.outputs}
                      keysRef={props.keysRef}
                      hasSysexMidi={hasSysexMidi}
                      onChange={props.onChange}
                      onEnableLumatoneAutoSync={props.onEnableLumatoneAutoSync}
                      onSaveTuningFilters={props.onSaveTuningFilters}
                      onProbeLumatoneConnection={props.onProbeLumatoneConnection}
                      driverReady={props.lumatoneDriverReady}
                      saveControllerPref={saveControllerPref}
                    />
                  )}

                  {!collapsed && ctrl?.id === "exquis" && (
                    <ExquisSettings
                      settings={props.settings}
                      rawPorts={props.exquisRawPorts}
                      ledStatus={props.exquisLedStatus}
                      keysRef={props.keysRef}
                      hasSysexMidi={hasSysexMidi}
                      appModeEnabled={!scaleMode && !props.settings.midi_passthrough}
                      onChange={props.onChange}
                    />
                  )}
                </>
              )
            ) : (
              /* ── Unknown / sequential controller ── */
              <>
                <label class="center-degree-row center-degree-label">
                  Anchor Note → Central Degree ({center_degree})
                  <span class="sidebar-input settings-form__inline-fields settings-form__inline-fields--anchor">
                    <button
                      type="button"
                      class="preset-action-btn settings-form__inline-button--nowrap"
                      onClick={() => props.onChange("midiLearnAnchor", !props.midiLearnActive)}
                    >
                      {props.midiLearnActive ? "● Listening…" : "Learn"}
                    </button>
                    {!mpeInputEnabled && !linnstrumentBypassMpeUi && (
                      <input
                        name="midiin_anchor_channel"
                        type="text"
                        inputMode="numeric"
                        title="MIDI channel of anchor note (other channels shift by stepsPerChannel)"
                        class="settings-form__compact-input settings-form__compact-input--channel"
                        key={`seq-anchor-channel-${seqAnchorChannel}`}
                        defaultValue={seqAnchorChannel}
                        {...buildAutoSelectInputProps()}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.target.blur();
                        }}
                        onBlur={(e) => {
                          const val = parseInt(e.target.value);
                          if (!isNaN(val) && val >= 1 && val <= 16) {
                            props.onChange("midiin_anchor_channel", val);
                            sessionStorage.setItem("midiin_anchor_channel", val);
                          } else {
                            e.target.value = seqAnchorChannel;
                          }
                        }}
                      />
                    )}
                    <input
                      name="midiin_anchor_note"
                      type="text"
                      inputMode="numeric"
                      class="settings-form__compact-input settings-form__compact-input--grow"
                      key={`seq-central-degree-${props.settings.midiin_anchor_note}`}
                      defaultValue={centralNote}
                      {...buildAutoSelectInputProps()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.target.blur();
                      }}
                      onBlur={(e) => {
                        const val = parseInt(e.target.value);
                        if (!isNaN(val) && val >= 0 && val <= 127) {
                          saveTypedAnchor(val);
                        } else {
                          e.target.value = centralNote;
                        }
                      }}
                    />
                  </span>
                </label>
                {!collapsed && !mpeInputEnabled && showWheelToRecent && (
                  <label>
                    Pitch Wheel → Most Recent Note
                    <input
                      name="wheel_to_recent"
                      type="checkbox"
                      checked={!!props.settings.wheel_to_recent}
                      onChange={(e) => {
                        props.onChange("wheel_to_recent", e.target.checked);
                        sessionStorage.setItem("wheel_to_recent", e.target.checked);
                      }}
                    />
                  </label>
                )}
              </>
            ))}

          {/* Anchor and geometry bypass remain accessible when collapsed;
              detailed controller/expression settings are expansion-only. */}
          {!collapsed && <>
          {isLinnstrument && (
            <LinnstrumentSettings
              ctrl={ctrl}
              settings={props.settings}
              scaleMode={scaleMode}
              userFirmwareEligible={linnstrumentUserFirmwareEligible}
              userFirmwareActiveUi={linnstrumentUserFirmwareActiveUi}
              channelAllocation={linnstrumentChannelAllocation}
              rawPorts={props.linnstrumentRawPorts}
              midiOutputs={props.midi?.outputs}
              keysRef={props.keysRef}
              onChange={props.onChange}
              onChannelAllocationChange={onLinnstrumentChannelAllocationChange}
              saveControllerPref={saveControllerPref}
              pitchBendMode={linnstrumentPitchBendMode}
              pitchBendShape={linnstrumentPitchBendShape}
              xSpikeReduction={linnstrumentXSpikeReduction}
              xInputSmoothing={linnstrumentXInputSmoothing}
              showModeBlock={true}
            />
          )}

          {/* ── Channel Transposition — sequential single-channel path only.
              Hidden for active 2D geometry mode AND for multichannel controllers
              (Lumatone, LinnStrument, TonalPlexus — channels encode layout, not splits). */}
          {showChannelTranspose && (
            <>
              <label>
                {tonalPlexus41Mode ? "Block Transposition" : "Channel Transposition"}
                <select
                  class="sidebar-input"
                  value={stepsMode}
                  onChange={(e) => setStepsMode(e.target.value)}
                >
                  <option value="equave">
                    {tonalPlexus41Mode
                      ? `Blocks → equaves (${props.settings.equivSteps ?? "…"} steps each)`
                      : `Channels → equaves (${props.settings.equivSteps ?? "…"} steps each)`}
                  </option>
                  <option value="none">No transposition</option>
                  <option value="custom">Custom…</option>
                </select>
              </label>
              {stepsMode === "custom" && (
                <label>
                  {tonalPlexus41Mode ? "Degrees per block" : "Degrees per channel"}
                  <input
                    type="text"
                    inputMode="numeric"
                    class="sidebar-input"
                    key={`steps-per-channel-${props.settings.midiin_steps_per_channel ?? ""}`}
                    defaultValue={props.settings.midiin_steps_per_channel ?? ""}
                    {...buildAutoSelectInputProps()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.target.blur();
                    }}
                    onBlur={(e) => {
                      const val = parseInt(e.target.value.trim());
                      if (!isNaN(val) && val >= 1) {
                        props.onChange("midiin_steps_per_channel", val);
                        sessionStorage.setItem("midiin_steps_per_channel", String(val));
                      } else {
                        e.target.value = props.settings.midiin_steps_per_channel ?? "";
                      }
                    }}
                  />
                </label>
              )}
              {showLegacyChannelWrap && (
                <label title="Wrap channels 9–16 to 1–8 before computing transposition offset. Enable for Lumatone mappings that use channels 9–13.">
                  Channels mod 8 (legacy)
                  <input
                    name="midiin_channel_legacy"
                    type="checkbox"
                    checked={!!props.settings.midiin_channel_legacy}
                    onChange={(e) => {
                      props.onChange("midiin_channel_legacy", e.target.checked);
                      sessionStorage.setItem("midiin_channel_legacy", e.target.checked);
                    }}
                  />
                </label>
              )}
            </>
          )}

          {/* Pitch Wheel → Most Recent Note — shown only when MPE is off */}
          {ctrl && !mpeInputEnabled && showWheelToRecent && (
            <label>
              Pitch Wheel → Most Recent Note
              <input
                name="wheel_to_recent"
                type="checkbox"
                checked={!!props.settings.wheel_to_recent}
                onChange={(e) => {
                  props.onChange("wheel_to_recent", e.target.checked);
                  sessionStorage.setItem("wheel_to_recent", e.target.checked);
                }}
              />
            </label>
          )}

          {ctrl?.id === "exquis" && !scaleMode && !props.settings.midi_passthrough && mpeInputEnabled && (
            <ExquisArpeggiator
              settings={props.settings}
              keysRef={props.keysRef}
              onChange={props.onChange}
              disabled={
                scaleMode ||
                !!props.settings.midi_passthrough ||
                !hasSysexMidi ||
                !props.exquisRawPorts ||
                !props.exquisLedStatus?.ok
              }
            />
          )}

          {/* ── Pitch Bending Interval ───────────────────────────────────────────
              Form A (Scala): LinnStrument, MPE on, or wheel-to-recent on.
                midiin_bend_range — ±full deflection maps to this interval.
                Set hardware to max range (e.g. Exquis encoder2=48) for resolution.
              Form B (12edo semitones): MPE off AND wheel-to-recent off AND not LinnStrument.
                midi_wheel_semitones — raw PB passthrough; sample synth retuned directly.
              See claude-context/midi-input-ux.md for full spec. */}
          {isLinnstrument && (
            <LinnstrumentSettings
              ctrl={ctrl}
              settings={props.settings}
              scaleMode={scaleMode}
              userFirmwareEligible={linnstrumentUserFirmwareEligible}
              userFirmwareActiveUi={linnstrumentUserFirmwareActiveUi}
              channelAllocation={linnstrumentChannelAllocation}
              rawPorts={props.linnstrumentRawPorts}
              midiOutputs={props.midi?.outputs}
              keysRef={props.keysRef}
              onChange={props.onChange}
              onChannelAllocationChange={onLinnstrumentChannelAllocationChange}
              saveControllerPref={saveControllerPref}
              pitchBendMode={linnstrumentPitchBendMode}
              pitchBendShape={linnstrumentPitchBendShape}
              xSpikeReduction={linnstrumentXSpikeReduction}
              xInputSmoothing={linnstrumentXInputSmoothing}
              showUserFirmwareBlock={true}
            />
          )}

          {showPitchBendControls && !showHakenContinuumUi &&
            (isLinnstrument ? (
              <LinnstrumentSettings
                ctrl={ctrl}
                settings={props.settings}
                scaleMode={scaleMode}
                userFirmwareEligible={linnstrumentUserFirmwareEligible}
                userFirmwareActiveUi={linnstrumentUserFirmwareActiveUi}
                channelAllocation={linnstrumentChannelAllocation}
                rawPorts={props.linnstrumentRawPorts}
                midiOutputs={props.midi?.outputs}
                keysRef={props.keysRef}
                onChange={props.onChange}
                onChannelAllocationChange={onLinnstrumentChannelAllocationChange}
                saveControllerPref={saveControllerPref}
                pitchBendMode={linnstrumentPitchBendMode}
                pitchBendShape={linnstrumentPitchBendShape}
                xSpikeReduction={linnstrumentXSpikeReduction}
                xInputSmoothing={linnstrumentXInputSmoothing}
                showPitchBlock={true}
              />
            ) : mpeInputEnabled || props.settings.wheel_to_recent ? (
              <label title="Pitch Bending Interval: the musical interval that ±full deflection maps to. Set hardware to max range for best resolution.">
                Pitch Bending Interval (ratio/cents)
                <ScalaInput
                  context="interval"
                  value={props.settings.midiin_bend_range ?? "28/27"}
                  allowNegative
                  onChange={(str) => {
                    props.onChange("midiin_bend_range", str);
                    saveControllerPref(null, "midiin_bend_range", str);
                  }}
                  showCanonicalOnCommit
                  wrapperClass="sidebar-input"
                  inputClass="settings-form__scala-input settings-form__scala-input--right"
                />
              </label>
            ) : (
              <label title="Standard wheel range in 12-edo semitones. Raw pitch bend passes through to all MIDI outputs; user adjusts range to match in their synth.">
                Pitch Bending Interval (12edo semitones)
                <input
                  type="number"
                  min="0"
                  max="24"
                  class="settings-form__sidebar-input--short"
                  value={props.settings.midi_wheel_semitones ?? 2}
                  {...buildAutoSelectInputProps()}
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value);
                    const v = Math.max(0, Math.min(24, isNaN(parsed) ? 2 : parsed));
                    props.onChange("midi_wheel_semitones", v);
                    sessionStorage.setItem("midi_wheel_semitones", v);
                  }}
                />
              </label>
            ))}

          {ctrl &&
            !mpeInputEnabled &&
            showWheelToRecent &&
            props.settings.wheel_to_recent &&
            (props.settings.midiin_pitchbend_mode || "recency") === "recency" && (
              <>
                <label title="Glide when releasing a note returns the pitch wheel to an older held note. Wheel movement updates the glide destination without extending its time. Fresh attacks remain immediate.">
                  Pitch Wheel Handoff Portamento
                  <input
                    type="checkbox"
                    checked={props.settings.wheel_portamento ?? true}
                    onChange={(event) => {
                      props.onChange("wheel_portamento", event.target.checked);
                      sessionStorage.setItem("wheel_portamento", event.target.checked);
                    }}
                  />
                </label>
                {(props.settings.wheel_portamento ?? true) && (
                  <label>
                    Portamento Time
                    <span class="sidebar-input settings-form__range-row">
                      <CustomRangeSlider
                        bindingTarget="wheel_portamento_time" ariaLabel="Pitch Wheel Portamento Time" defaultValue={60}
                        min={0}
                        max={500}
                        step={1}
                        value={props.settings.wheel_portamento_time ?? 60}
                        onInputValue={(value) =>
                          props.onChange("wheel_portamento_time", Number(value))
                        }
                        onCommitValue={(value) => {
                          props.onChange("wheel_portamento_time", Number(value));
                          sessionStorage.setItem("wheel_portamento_time", String(value));
                        }}
                      />
                      <span class="settings-form__range-value">
                        {props.settings.wheel_portamento_time ?? 60} ms
                      </span>
                    </span>
                  </label>
                )}
              </>
            )}

          {/* Reverse Bend Direction — hidden for LinnStrument User Firmware row-glide mode */}
          {showPitchBendControls && (
            <label title="Keep tracking incoming bend while bypassing its application. Switching glides between neutral and the latest bend using the portamento time.">
              Bypass Bend
              <input type="checkbox" data-binding-target="midiin_bend_bypass" data-binding-label="Bypass Bend" checked={!!props.settings.midiin_bend_bypass}
                onChange={e => props.onChange("midiin_bend_bypass", e.target.checked)} />
            </label>
          )}
          {showPitchBendControls && !showHakenContinuumUi &&
            !linnstrumentUserFirmwareActiveUi &&
            !linnstrumentBypassNonMpeUi && (
              <label title="Reverse pitch bend direction — useful when the controller surface is oriented so that sliding towards higher pitch sends negative bend values.">
                Reverse Bend Direction
                <input
                  type="checkbox"
                  checked={!!props.settings.midiin_bend_flip}
                  onChange={(e) => {
                    props.onChange("midiin_bend_flip", e.target.checked);
                    saveControllerPref(ctrl, "midiin_bend_flip", e.target.checked, props.settings);
                  }}
                />
              </label>
            )}

          {ctrl?.id === "lumatone" &&
            [
              ["Mod Wheel → Timbre", "lumatone_modwheel_timbre", true],
              ["Foot Controller → Timbre", "lumatone_foot_timbre", false],
            ].map(([label, key, fallback]) => (
              <label
                key={key}
                title="When both are enabled, move the incoming control to the current timbre value to take over without a jump."
              >
                {label}
                <input
                  type="checkbox"
                  checked={props.settings[key] ?? fallback}
                  onChange={(e) => {
                    props.onChange(key, e.target.checked);
                    localStorage.setItem(key, String(e.target.checked));
                  }}
                />
              </label>
            ))}

          {showHakenContinuumUi && (
            <HakenContinuumSettings
              ctrl={ctrl}
              settings={props.settings}
              snapshots={props.snapshots}
              tuningRuntime={props.tuningRuntime}
              rawPorts={props.hakenRawPorts}
              midiOutputs={props.midi?.outputs}
              onChange={props.onChange}
              saveControllerPref={saveControllerPref}
              onSaveTuningFilters={props.onSaveTuningFilters}
              hakenPedalLearnActive={props.hakenPedalLearnActive}
            />
          )}
          </>}
        </>
      )}
    </fieldset>
  );
};

MIDIio.propTypes = {
  exquisPendingSettings: PropTypes.object,
  settings: PropTypes.shape({
    midiin_device: PropTypes.string,
    midiin_controller_override: PropTypes.string,
    midiin_anchor_note: PropTypes.number,
    midiin_steps_per_channel: PropTypes.number,
    midi_passthrough: PropTypes.bool,
    midiin_channel_legacy: PropTypes.bool,
    lumatone_led_sync: PropTypes.bool,
    lumatone_degree_filter_mode: PropTypes.string,
    lumatone_degree_filter: PropTypes.string,
    lumatone_degree_filter_snapshots: PropTypes.bool,
    lumatone_degree_filter_include_zero: PropTypes.bool,
    lumatone_degree_filter_send_with_snapshot: PropTypes.bool,
    linnstrument_led_sync: PropTypes.bool,
    linnstrument_channel_allocation: PropTypes.string,
    linnstrument_pitch_bend_mode: PropTypes.string,
    linnstrument_pitch_bend_shape: PropTypes.number,
    linnstrument_x_spike_reduction: PropTypes.number,
    linnstrument_x_input_smoothing: PropTypes.number,
    wheel_to_recent: PropTypes.bool,
    wheel_portamento: PropTypes.bool,
    wheel_portamento_time: PropTypes.number,
    midi_wheel_semitones: PropTypes.number,
    wheel_scale_aware: PropTypes.bool,
    midiin_mpe_input: PropTypes.bool,
    midiin_mpe_lo_ch: PropTypes.number,
    midiin_mpe_hi_ch: PropTypes.number,
    midiin_mpe_manager_ch: PropTypes.string,
    midiin_bend_range: PropTypes.string,
    midiin_bend_flip: PropTypes.bool,
    hakenaudio_x_glide_shaping: PropTypes.number,
    hakenaudio_x_glide_mode: PropTypes.string,
    hakenaudio_reverse_y: PropTypes.bool,
    hakenaudio_pressure_velocity: PropTypes.number,
    hakenaudio_note_off_delay: PropTypes.number,
    hakenaudio_raster_throttle_ms: PropTypes.number,
    hakenaudio_raster_stability: PropTypes.number,
    hakenaudio_raster_filter_mode: PropTypes.string,
    hakenaudio_raster_filter: PropTypes.string,
    hakenaudio_raster_filter_snapshots: PropTypes.bool,
    hakenaudio_raster_filter_include_zero: PropTypes.bool,
    hakenaudio_apply_raster_in_pitch_bending: PropTypes.bool,
    hakenaudio_shape_x_glide_to_raster: PropTypes.bool,
    hakenaudio_out_port: PropTypes.string,
    center_degree: PropTypes.number,
    equivSteps: PropTypes.number,
    name: PropTypes.string,
  }).isRequired,
  midi: PropTypes.object,
  midiAccess: PropTypes.string,
  midiAccessError: PropTypes.string,
  midiLearnActive: PropTypes.bool,
  hakenPedalLearnActive: PropTypes.bool,
  snapshots: PropTypes.arrayOf(PropTypes.object),
  tuningRuntime: PropTypes.shape({
    scale: PropTypes.arrayOf(PropTypes.number),
    equivInterval: PropTypes.number,
  }),
  lumatoneRawPorts: PropTypes.object,
  exquisRawPorts: PropTypes.object,
  linnstrumentRawPorts: PropTypes.object,
  hakenRawPorts: PropTypes.object,
  keysRef: PropTypes.object,
  ensureMidiAccess: PropTypes.func,
  onChange: PropTypes.func.isRequired,
  onEnableLumatoneAutoSync: PropTypes.func,
  onSaveTuningFilters: PropTypes.func,
  onProbeLumatoneConnection: PropTypes.func,
  lumatoneDriverReady: PropTypes.bool,
  lumatoneFirmwareVersion: PropTypes.string,
};

export default MIDIio;
