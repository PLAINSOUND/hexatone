import { transportButtons, snapBinding } from "../../shared/input/workspace-bindings.js";
// SequenceControls renders the transport and playback control strips.
// It owns the PLAY FROM, TIMED PLAYBACK, and SPEED/PITCH row UI, while the
// sequencer and timed-transport controllers own the actual playback state.

import { releaseFaderFocus } from "../../shared/ui/canvas-keyboard-focus.js";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { deriveStickyCenterValue, resetFaderOnDoubleClick } from "../../shared/ui/sticky-center.js";
import { SNAPSHOT_LABEL_MODES } from "../labels.js";
import ChordSnapControls from "../chord-snap-controls.jsx";
import { normalizeSequenceLegatoMode, SEQUENCE_LEGATO_MODES } from "../legato.js";
import {
  manualArpeggiationDecayDisplay,
  manualArpeggiationDecayFromSlider,
  manualArpeggiationDecaySliderValue,
  MANUAL_ARPEGGIATION_MODES,
  DEFAULT_MANUAL_ARPEGGIATION,
  normalizeManualArpeggiation,
  SUSTAIN_MANUAL_ARPEGGIATION_DECAY_SLIDER_VALUE,
} from "../manual-snapshot-arpeggiation.js";
import {
  formatSequencePlaybackPitchCents,
  formatSequencePlaybackPitchCourtesy,
  formatSequencePlaybackSpeed,
  normaliseSequencePlaybackPitchInput,
  parseSequencePlaybackPitchInput,
  parseSequencePlaybackSpeedInput,
} from "../transport/playback-modifiers-runtime.js";

function speedToSliderExponent(value) {
  const speed = Math.min(2, Math.max(0.5, Number(value) || 1));
  return Math.log2(speed);
}

function sliderExponentToSpeed(value) {
  const exponent = Math.min(1, Math.max(-1, Number(value) || 0));
  return Math.pow(2, exponent);
}

// The same magnetic default mapping is used by the built-in audio faders.
// Phones in portrait show whole bpm (the short form) so it clears PITCH.
function formatEffectiveTempoCourtesy(tempo) {
  const bpm = Number(tempo?.effectiveBpm ?? tempo?.bpm);
  if (!Number.isFinite(bpm) || bpm <= 0) return { full: "", short: "" };
  return { full: `${bpm.toFixed(1)} bpm`, short: `${Math.round(bpm)} bpm` };
}

function selectControlValue(event) {
  event.currentTarget.select?.();
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value) || 0));
}

function buildSliderText(value, formatValue) {
  return typeof formatValue === "function" ? formatValue(value) : String(value);
}

function StickyPlaybackSlider({
  ariaLabel,
  bindingTarget,
  min,
  max,
  step,
  value,
  deadZone,
  releaseZone = deadZone,
  onInputValue,
  onCommitValue,
  formatAriaValue,
}) {
  const trackRef = useRef(null);
  const draggingRef = useRef(false);
  const lastDragValueRef = useRef(clamp(value, Number(min), Number(max)));
  const lockRef = useRef(Math.abs(Number(value) || 0) <= deadZone);
  const [isActive, setIsActive] = useState(false);
  const safeMin = Number(min);
  const safeMax = Number(max);
  const safeStep = Math.max(Number(step) || 0, 0);
  const safeDeadZone = Math.max(0, Number(deadZone) || 0);
  const safeReleaseZone = Math.max(safeDeadZone, Number(releaseZone) || 0);
  const clampedValue = clamp(value, safeMin, safeMax);

  useEffect(() => {
    if (!draggingRef.current) {
      lockRef.current = Math.abs(clampedValue) <= safeDeadZone;
    }
  }, [clampedValue, safeDeadZone]);

  const snapToStep = (nextValue) => {
    if (!safeStep) return nextValue;
    return Math.round(nextValue / safeStep) * safeStep;
  };

  const mapPointerValue = (rawValue) => {
    const { outputValue } = deriveStickyCenterValue(clamp(rawValue, safeMin, safeMax), {
      lockRef,
      engageThreshold: safeDeadZone,
      releaseThreshold: safeReleaseZone,
      maxAbs: safeMax,
      outputMaxAbs: safeMax,
    });
    return snapToStep(outputValue);
  };

  const valueFromClientX = (clientX) => {
    const rect = trackRef.current?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0) return clampedValue;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return safeMin + ratio * (safeMax - safeMin);
  };

  const commitPointerValue = (clientX) => {
    const nextValue = mapPointerValue(valueFromClientX(clientX));
    lastDragValueRef.current = nextValue;
    onInputValue?.(nextValue);
    return nextValue;
  };

  const handlePointerDown = (event) => {
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    draggingRef.current = true;
    setIsActive(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    commitPointerValue(event.clientX);
  };

  const handlePointerMove = (event) => {
    if (!draggingRef.current) return;
    commitPointerValue(event.clientX);
  };

  const finishPointerDrag = (event) => {
    if (!draggingRef.current) return;
    const nextValue =
      event.type === "pointercancel" ? lastDragValueRef.current : commitPointerValue(event.clientX);
    draggingRef.current = false;
    lockRef.current = Math.abs(nextValue) <= safeDeadZone;
    setIsActive(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    onCommitValue?.(nextValue);
  };

  const handleLostPointerCapture = () => {
    if (!draggingRef.current) return;
    const nextValue = lastDragValueRef.current;
    draggingRef.current = false;
    lockRef.current = Math.abs(nextValue) <= safeDeadZone;
    setIsActive(false);
    onCommitValue?.(nextValue);
  };

  const handleKeyDown = (event) => {
    if (releaseFaderFocus(event)) return;
    let nextValue = clampedValue;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") nextValue -= safeStep || 1;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") nextValue += safeStep || 1;
    else if (event.key === "Home") nextValue = 0;
    else if (event.key === "End") nextValue = clampedValue >= 0 ? safeMax : safeMin;
    else return;

    event.preventDefault();
    lockRef.current = Math.abs(nextValue) <= safeDeadZone;
    const committedValue = snapToStep(clamp(nextValue, safeMin, safeMax));
    onInputValue?.(committedValue);
    onCommitValue?.(committedValue);
  };

  const percent = ((clampedValue - safeMin) / (safeMax - safeMin)) * 100;
  const centerPercent = ((0 - safeMin) / (safeMax - safeMin)) * 100;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      class={`sequencer-playback-slider${isActive ? " sequencer-playback-slider--active" : ""}`}
      data-binding-target={bindingTarget}
      data-binding-step={step}
      aria-label={ariaLabel}
      aria-valuemin={safeMin}
      aria-valuemax={safeMax}
      aria-valuenow={clampedValue}
      aria-valuetext={buildSliderText(clampedValue, formatAriaValue)}
      onClick={event => event.preventDefault()}
      ondblclick={resetFaderOnDoubleClick(0, onInputValue, onCommitValue)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onPointerCancel={finishPointerDrag}
      onLostPointerCapture={handleLostPointerCapture}
      onKeyDown={handleKeyDown}
    >
      <span class="sequencer-playback-slider__track" aria-hidden="true" />
      <span
        class="sequencer-playback-slider__center"
        aria-hidden="true"
        style={{ left: `${centerPercent}%` }}
      />
      <span
        class="sequencer-playback-slider__thumb"
        aria-hidden="true"
        style={{ left: `${percent}%` }}
      />
    </div>
  );
}

function TransportLocation({ target, children }) {
  return target ? createPortal(children, target) : children;
}

const SequenceControls = ({
  commands,
  onRefreshTransportReadout,
  transportTarget = null,
  editControlsExpanded,
  newTempoPosition,
  setNewTempoPosition,
  newTempoBpm,
  newTempoBpmIsSuggested,
  setNewTempoBpm,
  newTempoBeatNumerator,
  newTempoBeatDenominator,
  newTempoBeatFractionIsSuggested,
  updateNewTempoBeatFractionField,
  addTempoAtRequestedPosition,
  addTempoTransitionAtRequestedPosition,
  newBarPosition,
  newBarPositionIsSuggested,
  setNewBarPosition,
  addBarAtRequestedPosition,
  newBarNumerator,
  newBarDenominator,
  newBarMeterIsSuggested,
  updateNewBarMeterField,
  sequenceAutoCreateBars,
  onSequenceAutoCreateBarsChange,
  onAddBarsBeforeSnapshots,
  newRepeatPosition,
  setNewRepeatPosition,
  onAddRepeatMarker,
  snapshotLabelMode,
  onSetSnapshotLabelMode,
  manualArpeggiation,
  onManualArpeggiationChange,
  sequenceLegato,
  onSequenceLegatoChange,
  sequencePlaybackSpeed,
  sequencePlaybackPitchOffset,
  sequenceTimbreModWheelEnabled,
  onSequencePlaybackSpeedChange,
  onSequencePlaybackSpeedPreview,
  onSequencePlaybackPitchOffsetChange,
  onSequencePlaybackPitchOffsetPreview,
  onSequenceTimbreModWheelEnabledChange,
  sequencePlayRepeats,
  onSequencePlayRepeatsChange,
  autoScrollEnabled,
  onAutoScrollEnabledChange,
  alwaysIncludeCents = false,
  onAlwaysIncludeCentsChange,
  snapSequenceToCurrentTuning,
  chordDrift = 33,
  onChordDriftChange,
  onSnapSequenceToCurrentTuningChange,
  playbackRowRef,
  playhead,
  selectedBarIndex,
  timedBarSelectValue,
  sortedBars,
  snapshotSelectValue,
  renderedSnapshots,
  impliedPendingSnapshotIndex,
  snapshots,
  playheadIsEnd,
  cueSelectValue,
  sequenceCueGroups,
  impliedPendingCueIndex,
  timedTransportUiState,
  getTimedTransportDisplay,
  onPlaybackSelectWheel,
  terminalSequenceTarget,
}) => {
  // Local target-button state can render before the parent editor catches up.
  // Restore the authoritative small readout before the browser paints.
  useLayoutEffect(() => {
    onRefreshTransportReadout?.();
  });
  const { playFromTarget } = commands;
  const normalizedManualArpeggiation = normalizeManualArpeggiation(manualArpeggiation);
  const spreadVariationPercent = Math.round(normalizedManualArpeggiation.spreadVariation * 100);
  const timingVariationPercent = Math.round(normalizedManualArpeggiation.timingVariation * 100);
  const decayVariationPercent = Math.round(normalizedManualArpeggiation.decayVariation * 100);
  const decaySliderValue = manualArpeggiationDecaySliderValue(normalizedManualArpeggiation);
  const decayDisplayValue = manualArpeggiationDecayDisplay(normalizedManualArpeggiation);
  return (
    <>
      {editControlsExpanded ? (
        <>
          <div class="sequencer-option-row sequencer-option-row--tempo-position-inline">
            <span>Choose Tempo Position</span>
            <span class="sequencer-bars-add sequencer-bars-add--tempo-position">
              <input
                type="text"
                inputMode="decimal"
                class={`sidebar-input sequencer-bars-add__position${newTempoPosition === "1.000000" ? " sequencer-bars-add__position--hint" : ""}`}
                aria-label="new tempo position"
                value={newTempoPosition}
                onFocus={selectControlValue}
                onInput={(e) => {
                  const restoredValue = setNewTempoPosition(e.currentTarget.value);
                  if (restoredValue != null) e.currentTarget.value = restoredValue;
                }}
              />
              <span class="sequencer-bars-add__meter">
                <input
                  type="number"
                  inputMode="numeric"
                  step="1"
                  min="1"
                  class={`sidebar-input sequencer-bars-add__aux sequencer-bars-add__meter-input sequencer-bars-add__meter-input--numerator${newTempoBeatFractionIsSuggested ? " sequencer-bars-add__position--hint" : ""}`}
                  aria-label="new tempo beat numerator"
                  value={newTempoBeatNumerator}
                  onFocus={selectControlValue}
                  onInput={(e) => {
                    const restoredValue = updateNewTempoBeatFractionField(
                      "numerator",
                      e.currentTarget.value,
                    );
                    if (restoredValue != null) e.currentTarget.value = restoredValue;
                  }}
                />
                <span class="sequencer-bars-add__meter-separator">/</span>
                <input
                  type="number"
                  inputMode="numeric"
                  step="1"
                  min="1"
                  class={`sidebar-input sequencer-bars-add__aux sequencer-bars-add__meter-input${newTempoBeatFractionIsSuggested ? " sequencer-bars-add__position--hint" : ""}`}
                  aria-label="new tempo beat denominator"
                  value={newTempoBeatDenominator}
                  onFocus={selectControlValue}
                  onInput={(e) => {
                    const restoredValue = updateNewTempoBeatFractionField(
                      "denominator",
                      e.currentTarget.value,
                    );
                    if (restoredValue != null) e.currentTarget.value = restoredValue;
                  }}
                />
              </span>
              <span class="sequencer-bars-add__tempo-equation">
                <span class="sequencer-bars-add__equals" aria-hidden="true">
                  =
                </span>
                <span class="sequencer-bars-add__tempo">
                  <input
                    type="number"
                    inputMode="numeric"
                    min="1"
                    step="1"
                    class={`sidebar-input sequencer-bars-add__aux sequencer-bars-add__bpm${newTempoBpmIsSuggested ? " sequencer-bars-add__position--hint" : ""}`}
                    aria-label="new tempo bpm"
                    value={newTempoBpm}
                    onFocus={selectControlValue}
                    onInput={(e) => {
                      const restoredValue = setNewTempoBpm(e.currentTarget.value);
                      if (restoredValue != null) e.currentTarget.value = restoredValue;
                    }}
                  />
                  <span class="sequencer-bars-add__suffix">bpm</span>
                </span>
              </span>
            </span>
          </div>
          <div class="sequencer-option-row sequencer-option-row--tempo-transition-action sequencer-option-row--mobile-inline">
            <span>Gradual/Immediate Transition</span>
            <span class="sequencer-bars-add__tempo-actions">
              <button
                type="button"
                class="preset-action-btn sequencer-bars-add__button sequencer-bars-add__button--stacked"
                onClick={addTempoTransitionAtRequestedPosition}
              >
                Add Target
              </button>
              <button
                type="button"
                class="preset-action-btn sequencer-bars-add__button sequencer-bars-add__button--stacked"
                onClick={addTempoAtRequestedPosition}
              >
                Add Tempo
              </button>
            </span>
          </div>

          <div class="sequencer-option-row sequencer-option-row--bar-position">
            <span>Choose Bar Position</span>
            <span class="sequencer-bars-add sequencer-bars-add--bar">
              <input
                type="text"
                inputMode="decimal"
                class={`sidebar-input sequencer-bars-add__position${newBarPositionIsSuggested ? " sequencer-bars-add__position--hint" : ""}`}
                aria-label="new bar position"
                value={newBarPosition}
                onFocus={selectControlValue}
                onInput={(e) => {
                  const rawValue = String(e.currentTarget.value ?? "").trim();
                  const integerPortion = rawValue.split(/[.,]/, 1)[0]?.replace(/[^\d]/g, "") ?? "";
                  const restoredValue = setNewBarPosition(integerPortion, false);
                  if (restoredValue != null) e.currentTarget.value = restoredValue;
                }}
              />
              <span class="sequencer-bars-add__meter">
                <input
                  type="number"
                  inputMode="numeric"
                  step="1"
                  min="1"
                  class={`sidebar-input sequencer-bars-add__aux sequencer-bars-add__meter-input sequencer-bars-add__meter-input--numerator${newBarMeterIsSuggested ? " sequencer-bars-add__position--hint" : ""}`}
                  aria-label="new bar numerator"
                  value={newBarNumerator}
                  onFocus={selectControlValue}
                  onInput={(e) => {
                    const restoredValue = updateNewBarMeterField(
                      "numerator",
                      e.currentTarget.value,
                    );
                    if (restoredValue != null) e.currentTarget.value = restoredValue;
                  }}
                />
                <span class="sequencer-bars-add__meter-separator">/</span>
                <input
                  type="number"
                  inputMode="numeric"
                  step="1"
                  min="1"
                  class={`sidebar-input sequencer-bars-add__aux sequencer-bars-add__meter-input${newBarMeterIsSuggested ? " sequencer-bars-add__position--hint" : ""}`}
                  aria-label="new bar denominator"
                  value={newBarDenominator}
                  onFocus={selectControlValue}
                  onInput={(e) => {
                    const restoredValue = updateNewBarMeterField(
                      "denominator",
                      e.currentTarget.value,
                    );
                    if (restoredValue != null) e.currentTarget.value = restoredValue;
                  }}
                />
              </span>
              <button
                type="button"
                class="preset-action-btn sequencer-bars-add__button"
                onClick={addBarAtRequestedPosition}
              >
                Add Bar
              </button>
            </span>
          </div>

          <label class="sequencer-option-row sequencer-option-row--mobile-inline">
            <span>Auto-Create Bars</span>
            <span class="sequencer-option-row__controls">
              <input
                type="checkbox"
                checked={sequenceAutoCreateBars}
                onChange={(e) => onSequenceAutoCreateBarsChange?.(e.currentTarget.checked)}
              />
              <button
                type="button"
                class="preset-action-btn"
                onClick={() => onAddBarsBeforeSnapshots?.()}
              >
                Add Bars Before Snapshots
              </button>
            </span>
          </label>

          <div class="sequencer-option-row sequencer-option-row--repeat-position">
            <span>Choose Repeat Position</span>
            <span class="sequencer-bars-add sequencer-bars-add--tempo">
              <input
                type="text"
                inputMode="decimal"
                class={`sidebar-input sequencer-bars-add__position${newRepeatPosition === "1.000000" ? " sequencer-bars-add__position--hint" : ""}`}
                aria-label="new repeat position"
                value={newRepeatPosition}
                onFocus={selectControlValue}
                onInput={(e) => setNewRepeatPosition?.(e.currentTarget.value)}
              />
              <button
                type="button"
                class="preset-action-btn sequencer-bars-add__button"
                onClick={() => onAddRepeatMarker?.("start")}
              >
                Start Marker
              </button>
              <button
                type="button"
                class="preset-action-btn sequencer-bars-add__button"
                onClick={() => onAddRepeatMarker?.("end")}
              >
                End Marker
              </button>
            </span>
          </div>
        </>
      ) : null}

      <label class="sequencer-option-row sequencer-option-row--label-left sequencer-option-row--snapshot-labels">
        <span>Names</span>
        <select
          class="sidebar-input"
          value={snapshotLabelMode}
          onChange={(e) => onSetSnapshotLabelMode(e.currentTarget.value)}
        >
          {SNAPSHOT_LABEL_MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </select>
      </label>

      <label class="sequencer-option-row sequencer-option-row--label-left sequencer-option-row--snapshot-arpeggiation">
        <span>Snapshot Arpeggiation</span>
        <select
          class="sidebar-input"
          aria-label="manual snapshot arpeggiation mode"
          value={normalizedManualArpeggiation.mode}
          onChange={(e) =>
            onManualArpeggiationChange?.({
              mode: e.currentTarget.value,
            })
          }
        >
          {MANUAL_ARPEGGIATION_MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </select>
      </label>

      {normalizedManualArpeggiation.mode !== "off" ? (
        <div class="sequencer-manual-arpeggiation-controls">
          <label class="sequencer-option-row sequencer-option-row--label-left">
            <span>Initial Spread</span>
            <span class="sequencer-manual-arpeggiation-control">
              <input
                type="range"
                min="0"
                max="5000"
                step="25"
                aria-label="manual arpeggiation initial spread"
                ondblclick={resetFaderOnDoubleClick(DEFAULT_MANUAL_ARPEGGIATION.initialSpreadMs, value =>
                  onManualArpeggiationChange?.({ initialSpreadMs: value }))}
                value={normalizedManualArpeggiation.initialSpreadMs}
                onInput={(e) =>
                  onManualArpeggiationChange?.({
                    initialSpreadMs: Number(e.currentTarget.value),
                  })
                }
              />
              <output>{normalizedManualArpeggiation.initialSpreadMs} ms</output>
            </span>
          </label>

          <label class="sequencer-option-row sequencer-option-row--label-left">
            <span>Spread Variation</span>
            <span class="sequencer-manual-arpeggiation-control">
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label="manual arpeggiation spread variation"
                ondblclick={resetFaderOnDoubleClick(DEFAULT_MANUAL_ARPEGGIATION.spreadVariation, value =>
                  onManualArpeggiationChange?.({ spreadVariation: value }))}
                value={spreadVariationPercent}
                onInput={(e) =>
                  onManualArpeggiationChange?.({
                    spreadVariation: Number(e.currentTarget.value) / 100,
                  })
                }
              />
              <output>{spreadVariationPercent}%</output>
            </span>
          </label>

          <label class="sequencer-option-row sequencer-option-row--label-left">
            <span>Timing Variation</span>
            <span class="sequencer-manual-arpeggiation-control">
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label="manual arpeggiation timing variation"
                ondblclick={resetFaderOnDoubleClick(DEFAULT_MANUAL_ARPEGGIATION.timingVariation, value =>
                  onManualArpeggiationChange?.({ timingVariation: value }))}
                value={timingVariationPercent}
                onInput={(e) =>
                  onManualArpeggiationChange?.({
                    timingVariation: Number(e.currentTarget.value) / 100,
                  })
                }
              />
              <output>{timingVariationPercent}%</output>
            </span>
          </label>

          <label class="sequencer-option-row sequencer-option-row--label-left">
            <span>Decay</span>
            <span class="sequencer-manual-arpeggiation-control sequencer-manual-arpeggiation-control--decay">
              <input
                type="range"
                min="0"
                max={SUSTAIN_MANUAL_ARPEGGIATION_DECAY_SLIDER_VALUE}
                step="100"
                aria-label="manual arpeggiation decay"
                ondblclick={resetFaderOnDoubleClick(DEFAULT_MANUAL_ARPEGGIATION.decayMs, value =>
                  onManualArpeggiationChange?.({ decayMs: value, decayMode: DEFAULT_MANUAL_ARPEGGIATION.decayMode }))}
                aria-valuetext={decayDisplayValue}
                value={decaySliderValue}
                onInput={(e) => {
                  onManualArpeggiationChange?.(
                    manualArpeggiationDecayFromSlider(e.currentTarget.value),
                  );
                }}
              />
              <output>{decayDisplayValue}</output>
            </span>
          </label>

          <label class="sequencer-option-row sequencer-option-row--label-left">
            <span>Decay Variation</span>
            <span class="sequencer-manual-arpeggiation-control">
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label="manual arpeggiation decay variation"
                ondblclick={resetFaderOnDoubleClick(DEFAULT_MANUAL_ARPEGGIATION.decayVariation, value =>
                  onManualArpeggiationChange?.({ decayVariation: value }))}
                value={decayVariationPercent}
                onInput={(e) =>
                  onManualArpeggiationChange?.({
                    decayVariation: Number(e.currentTarget.value) / 100,
                  })
                }
              />
              <output>{decayVariationPercent}%</output>
            </span>
          </label>
        </div>
      ) : null}

      <label class="sequencer-option-row sequencer-option-row--mobile-inline">
        <span>Legato</span>
        <select
          class="sidebar-input"
          aria-label="Legato"
          value={normalizeSequenceLegatoMode(sequenceLegato)}
          onChange={(e) => onSequenceLegatoChange?.(e.currentTarget.value)}
        >
          {SEQUENCE_LEGATO_MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </select>
      </label>

      <label class="sequencer-option-row sequencer-option-row--mobile-inline">
        <span>Play Repeats</span>
        <input
          type="checkbox"
          checked={sequencePlayRepeats}
          onChange={(e) => onSequencePlayRepeatsChange?.(e.currentTarget.checked)}
        />
      </label>

      <label
        class="sequencer-option-row sequencer-option-row--mobile-inline"
        title="Use the selected timbre controller to shape saved sequence timbre: 0 minimum, 64 saved values, 127 maximum"
      >
        <span>Sequencer Timbre Control</span>
        <input
          type="checkbox"
          aria-label="Sequencer Timbre Control"
          checked={sequenceTimbreModWheelEnabled === true}
          onChange={(event) => onSequenceTimbreModWheelEnabledChange?.(event.currentTarget.checked)}
        />
      </label>

      <label class="sequencer-option-row sequencer-option-row--mobile-inline">
        <span>Snap Sequence to Current Hexatone Tuning</span>
        <input
          type="checkbox"
          {...snapBinding}
          checked={snapSequenceToCurrentTuning}
          onChange={(e) => onSnapSequenceToCurrentTuningChange?.(e.currentTarget.checked)}
        />
      </label>
      {snapSequenceToCurrentTuning && <ChordSnapControls
        drift={chordDrift} onDriftChange={onChordDriftChange} />}

      <label class="sequencer-option-row sequencer-option-row--mobile-inline">
        <span>Auto-Scroll</span>
        <input
          type="checkbox"
          checked={autoScrollEnabled}
          onChange={(e) => onAutoScrollEnabledChange?.(e.currentTarget.checked)}
        />
      </label>

      <label
        class="sequencer-option-row sequencer-option-row--mobile-inline"
        title="Show each HEJI name with its deviation in cents from the HEJI Anchor's tempered grid"
      >
        <span>Always Include Cents</span>
        <input
          type="checkbox"
          checked={alwaysIncludeCents === true}
          onChange={(e) => onAlwaysIncludeCentsChange?.(e.currentTarget.checked)}
        />
      </label>

      <TransportLocation target={transportTarget}>
        <div ref={playbackRowRef} class="sequencer-playback-block">
          <div class="sequencer-playback-row" aria-label="Sequence playback">
            <span class="sequencer-playback-label">PLAY FROM</span>

            <span class="sequencer-playback-control sequencer-playback-control--bar">
              <span class="sequencer-playback-key">BAR</span>
              <select
                class="sidebar-input sequencer-playback-select"
                data-binding-target={Number.isInteger(Number(timedBarSelectValue ?? selectedBarIndex ?? playhead?.barIndex ?? 0)) && `recall:position:bar:${timedBarSelectValue ?? selectedBarIndex ?? playhead?.barIndex ?? 0}` || undefined}
                data-binding-label={`Play from bar ${Number(timedBarSelectValue ?? selectedBarIndex ?? playhead?.barIndex ?? 0) + 1}`}
                data-timed-transport-field="bar"
                onWheel={onPlaybackSelectWheel}
                value={timedBarSelectValue ?? selectedBarIndex ?? playhead?.barIndex ?? 0}
                onChange={e => {
                  const value = e.currentTarget.value;
                  e.currentTarget.blur();
                  commands.select("bar", value);
                }}
              >
                {sortedBars.map((bar, index) => (
                  <option key={bar.id ?? index} value={index}>
                    {index + 1}
                  </option>
                ))}
              </select>
            </span>

            <span class="sequencer-playback-control">
              <span class="sequencer-playback-key">SNAPSHOT</span>
              <button
                type="button"
                class="sequencer-arrow-btn sequencer-arrow-btn--snapshot"
                data-binding-target="recall:transport:step-back"
                aria-label="previous sequence step"
                title="Previous step"
                disabled={!commands.enabled["step-back"]}
                onClick={() => commands.run("step-back")}
              >
                <span
                  class="sequencer-arrow-glyph sequencer-arrow-glyph--left"
                  aria-hidden="true"
                />
              </button>
              <select
                class={`sidebar-input sequencer-playback-select sequencer-playback-select--pending${playFromTarget === "snapshot" ? " sequencer-playback-select--active-target" : ""}`}
                aria-label="next snapshot target"
                data-play-from-active={playFromTarget === "snapshot" ? "true" : "false"}
                data-binding-target={Number.isInteger(Number(snapshotSelectValue)) && `recall:position:snapshot:${snapshotSelectValue}` || undefined}
                data-binding-label={`Play from snapshot ${Number(snapshotSelectValue) + 1}`}
                data-timed-transport-field="snapshot"
                onWheel={onPlaybackSelectWheel}
                value={snapshotSelectValue}
                onChange={e => {
                  const value = e.currentTarget.value;
                  e.currentTarget.blur();
                  commands.select("snapshot", value);
                }}
              >
                {renderedSnapshots.map((snapshot, index) => (
                  <option key={snapshot.id ?? index} value={String(index)}>
                    {impliedPendingSnapshotIndex === String(index)
                      ? `(${index + 1})`
                      : String(index + 1)}
                  </option>
                ))}
                {playheadIsEnd && snapshots.length > 0 && (
                  <option value={terminalSequenceTarget}>
                    {impliedPendingSnapshotIndex === terminalSequenceTarget ? "(end)" : "end"}
                  </option>
                )}
              </select>
              <button
                type="button"
                class="sequencer-arrow-btn sequencer-arrow-btn--snapshot"
                data-binding-target="recall:transport:step-forward"
                aria-label="next sequence step"
                title="Next step"
                disabled={!commands.enabled["step-forward"]}
                onClick={() => commands.run("step-forward")}
              >
                <span
                  class="sequencer-arrow-glyph sequencer-arrow-glyph--right"
                  aria-hidden="true"
                />
              </button>
            </span>

            <span class="sequencer-playback-control sequencer-playback-control--cue">
              <span class="sequencer-playback-key">CUE</span>
              <button
                type="button"
                class="sequencer-arrow-btn sequencer-arrow-btn--snapshot"
                data-binding-target="recall:transport:marker-back"
                aria-label="previous sequence marker"
                title="Previous marker"
                disabled={!commands.enabled["marker-back"]}
                onClick={() => commands.run("marker-back")}
              >
                <span
                  class="sequencer-arrow-glyph sequencer-arrow-glyph--left"
                  aria-hidden="true"
                />
              </button>
              <select
                class={`sidebar-input sequencer-playback-select sequencer-playback-select--pending${playFromTarget === "cue" ? " sequencer-playback-select--active-target" : ""}`}
                aria-label="next cue target"
                data-play-from-active={playFromTarget === "cue" ? "true" : "false"}
                data-binding-target={Number.isInteger(Number(cueSelectValue)) && `recall:position:cue:${cueSelectValue}` || undefined}
                data-binding-label={`Play from cue ${Number(cueSelectValue) + 1}`}
                data-timed-transport-field="cue"
                onWheel={onPlaybackSelectWheel}
                value={cueSelectValue}
                onChange={e => {
                  const value = e.currentTarget.value;
                  e.currentTarget.blur();
                  commands.select("cue", value);
                }}
              >
                {sequenceCueGroups.map((group, index) => (
                  <option
                    key={`${group.snapshotIndex}:${group.time}:${index}`}
                    value={String(index)}
                  >
                    {impliedPendingCueIndex === String(index)
                      ? `(${index + 1})`
                      : String(index + 1)}
                  </option>
                ))}
                {playheadIsEnd && sequenceCueGroups.length > 0 && (
                  <option value={terminalSequenceTarget}>
                    {impliedPendingCueIndex === terminalSequenceTarget ? "(end)" : "end"}
                  </option>
                )}
              </select>
              <button
                type="button"
                class="sequencer-arrow-btn sequencer-arrow-btn--snapshot"
                data-binding-target="recall:transport:marker-forward"
                aria-label="next sequence marker"
                title="Next marker"
                disabled={!commands.enabled["marker-forward"]}
                onClick={() => commands.run("marker-forward")}
              >
                <span
                  class="sequencer-arrow-glyph sequencer-arrow-glyph--right"
                  aria-hidden="true"
                />
              </button>
            </span>

            <span class="sequencer-playback-actions">
              <button
                type="button"
                class="snapshot-play-btn snapshot-play-btn--plain sequencer-transport-trigger-btn"
                title="Move playhead to start"
                data-binding-target="recall:transport:start"
                aria-label="move sequence playhead to start"
                disabled={!commands.enabled["start"]}
                onClick={() => commands.run("start")}
              >
                <svg
                  class="snapshot-start-icon"
                  viewBox="0 0 10 10"
                  aria-hidden="true"
                  focusable="false"
                >
                  <rect x="1" y="1" width="1.4" height="8" rx="0.2" />
                  <path d="M8.6 1.5 3.1 5l5.5 3.5Z" />
                </svg>
              </button>
              <button
                type="button"
                class="snapshot-play-btn"
                title={commands.manualPlaying ? `Pause current ${playFromTarget}` : `Play highlighted ${playFromTarget} target`}
                data-binding-target="recall:transport:play"
                aria-label={commands.manualPlaying ? "pause current sequence position" : "play current sequence position"}
                disabled={!commands.enabled["play"]}
                onClick={() => commands.run("play")}
              >
                <span
                  className={commands.manualPlaying ? "sequencer-pause-glyph" : "snapshot-play-glyph snapshot-play-glyph--play"}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                class="snapshot-play-btn snapshot-stop-btn"
                title="Stop sequence playback"
                data-binding-target="recall:transport:stop"
                aria-label="stop sequence playback"
                disabled={!commands.enabled["stop"]}
                onClick={() => commands.run("stop")}
              >
                <span class="snapshot-stop-glyph" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="snapshot-play-btn snapshot-play-btn--plain sequencer-transport-trigger-btn"
                title="Move playhead to end"
                data-binding-target="recall:transport:end"
                aria-label="move sequence playhead to end"
                disabled={!commands.enabled["end"]}
                onClick={() => commands.run("end")}
              >
                <svg
                  class="snapshot-start-icon snapshot-start-icon--end"
                  viewBox="0 0 10 10"
                  aria-hidden="true"
                  focusable="false"
                >
                  <rect x="1" y="1" width="1.4" height="8" rx="0.2" />
                  <path d="M8.6 1.5 3.1 5l5.5 3.5Z" />
                </svg>
              </button>
            </span>

            <span class="sequencer-playback-row__break" aria-hidden="true" />
          </div>

          <TimedPlaybackRow commands={commands}
            timedTransportUiState={timedTransportUiState}
            getTimedTransportDisplay={getTimedTransportDisplay}
          />

          <PlaybackModifiersRow
            sequencePlaybackSpeed={sequencePlaybackSpeed}
            sequencePlaybackPitchOffset={sequencePlaybackPitchOffset}
            onSequencePlaybackSpeedChange={onSequencePlaybackSpeedChange}
            onSequencePlaybackSpeedPreview={onSequencePlaybackSpeedPreview}
            onSequencePlaybackPitchOffsetChange={onSequencePlaybackPitchOffsetChange}
            onSequencePlaybackPitchOffsetPreview={onSequencePlaybackPitchOffsetPreview}
            timedTransportUiState={timedTransportUiState}
            getTimedTransportDisplay={getTimedTransportDisplay}
          />
        </div>
      </TransportLocation>
    </>
  );
};

export function PlaybackModifiersRow({
  sequencePlaybackSpeed,
  sequencePlaybackPitchOffset,
  onSequencePlaybackSpeedChange,
  onSequencePlaybackSpeedPreview,
  onSequencePlaybackPitchOffsetChange,
  onSequencePlaybackPitchOffsetPreview,
  timedTransportUiState,
  getTimedTransportDisplay,
}) {
  const [speedDraft, setSpeedDraft] = useState(() =>
    formatSequencePlaybackSpeed(sequencePlaybackSpeed ?? 1),
  );
  const [pitchDraft, setPitchDraft] = useState(() =>
    formatSequencePlaybackPitchCents(sequencePlaybackPitchOffset ?? 0),
  );
  const [speedSliderValue, setSpeedSliderValue] = useState(() =>
    speedToSliderExponent(sequencePlaybackSpeed ?? 1),
  );
  const [pitchSliderValue, setPitchSliderValue] = useState(() =>
    Number(sequencePlaybackPitchOffset ?? 0),
  );
  const speedFrameRef = useRef(null);
  const pitchFrameRef = useRef(null);
  const pendingSpeedValueRef = useRef(Number(sequencePlaybackSpeed ?? 1));
  const lastPreviewedSpeedValueRef = useRef(Number(sequencePlaybackSpeed ?? 1));
  const pendingPitchValueRef = useRef(Number(sequencePlaybackPitchOffset ?? 0));
  const lastPreviewedPitchValueRef = useRef(Number(sequencePlaybackPitchOffset ?? 0));
  const committedPitchTextRef = useRef("");
  const speedTextCommittedRef = useRef(false);
  const pitchTextCommittedRef = useRef(false);
  const [timedTransportDisplay, setTimedTransportDisplay] = useState(
    () =>
      getTimedTransportDisplay?.() ?? {
        clock: "00:00:00",
        barBeat: "1:1",
        tempo: null,
      },
  );

  useEffect(() => {
    setSpeedDraft(formatSequencePlaybackSpeed(sequencePlaybackSpeed ?? 1));
    setSpeedSliderValue(speedToSliderExponent(sequencePlaybackSpeed ?? 1));
    pendingSpeedValueRef.current = Number(sequencePlaybackSpeed ?? 1);
    lastPreviewedSpeedValueRef.current = Number(sequencePlaybackSpeed ?? 1);
  }, [sequencePlaybackSpeed]);

  useEffect(() => {
    const nextPitch = Number(sequencePlaybackPitchOffset ?? 0);
    const preservedText = committedPitchTextRef.current;
    const preservedValue = parseSequencePlaybackPitchInput(preservedText);
    const shouldPreserveText =
      preservedText && preservedValue != null && Math.abs(preservedValue - nextPitch) < 1e-9;
    setPitchDraft(shouldPreserveText ? preservedText : formatSequencePlaybackPitchCents(nextPitch));
    setPitchSliderValue(Number(sequencePlaybackPitchOffset ?? 0));
  }, [sequencePlaybackPitchOffset]);

  useEffect(() => {
    lastPreviewedPitchValueRef.current = Number(sequencePlaybackPitchOffset ?? 0);
  }, [sequencePlaybackPitchOffset]);

  useEffect(
    () => () => {
      if (speedFrameRef.current != null) window.cancelAnimationFrame(speedFrameRef.current);
      if (pitchFrameRef.current != null) window.cancelAnimationFrame(pitchFrameRef.current);
    },
    [],
  );

  useEffect(() => {
    const refreshDisplay = () => {
      setTimedTransportDisplay(
        getTimedTransportDisplay?.() ?? {
          clock: "00:00:00",
          barBeat: "1:1",
          tempo: null,
        },
      );
    };
    refreshDisplay();
    if (!timedTransportUiState?.running) return undefined;
    const intervalId = window.setInterval(refreshDisplay, 250);
    return () => window.clearInterval(intervalId);
  }, [getTimedTransportDisplay, timedTransportUiState?.running]);

  const schedulePitchChange = (value) => {
    pendingPitchValueRef.current = value;
    if (pitchFrameRef.current != null) return;
    pitchFrameRef.current = window.requestAnimationFrame(() => {
      pitchFrameRef.current = null;
      const nextValue = pendingPitchValueRef.current;
      setPitchSliderValue(nextValue);
      setPitchDraft(formatSequencePlaybackPitchCents(nextValue));
      if (Math.abs(nextValue - lastPreviewedPitchValueRef.current) < 1e-9) return;
      lastPreviewedPitchValueRef.current = nextValue;
      onSequencePlaybackPitchOffsetPreview?.(nextValue);
    });
  };

  const scheduleSpeedChange = (value) => {
    pendingSpeedValueRef.current = value;
    if (speedFrameRef.current != null) return;
    speedFrameRef.current = window.requestAnimationFrame(() => {
      speedFrameRef.current = null;
      const nextValue = pendingSpeedValueRef.current;
      setSpeedSliderValue(speedToSliderExponent(nextValue));
      setSpeedDraft(formatSequencePlaybackSpeed(nextValue));
      if (Math.abs(nextValue - lastPreviewedSpeedValueRef.current) < 1e-9) return;
      lastPreviewedSpeedValueRef.current = nextValue;
      onSequencePlaybackSpeedPreview?.(nextValue);
    });
  };

  const commitSpeedDraft = (value = speedDraft) => {
    const parsed = parseSequencePlaybackSpeedInput(value);
    if (parsed == null) {
      setSpeedDraft(formatSequencePlaybackSpeed(sequencePlaybackSpeed ?? 1));
      return;
    }
    if (speedTextCommittedRef.current) return;
    speedTextCommittedRef.current = true;
    if (speedFrameRef.current != null) window.cancelAnimationFrame(speedFrameRef.current);
    speedFrameRef.current = null;
    setSpeedSliderValue(speedToSliderExponent(parsed));
    onSequencePlaybackSpeedChange?.(parsed);
    setSpeedDraft(formatSequencePlaybackSpeed(parsed));
  };

  const commitPitchDraft = (value = pitchDraft) => {
    const parsed = parseSequencePlaybackPitchInput(value);
    if (parsed == null) {
      committedPitchTextRef.current = "";
      setPitchDraft(formatSequencePlaybackPitchCents(sequencePlaybackPitchOffset ?? 0));
      return;
    }
    if (pitchTextCommittedRef.current) return;
    pitchTextCommittedRef.current = true;
    if (pitchFrameRef.current != null) window.cancelAnimationFrame(pitchFrameRef.current);
    pitchFrameRef.current = null;
    setPitchSliderValue(parsed);
    onSequencePlaybackPitchOffsetChange?.(parsed);
    const normalized = normaliseSequencePlaybackPitchInput(value);
    const nextText = normalized || formatSequencePlaybackPitchCents(parsed);
    committedPitchTextRef.current = nextText;
    setPitchDraft(nextText);
  };

  const parsedPitchDraft = parseSequencePlaybackPitchInput(pitchDraft);
  const parsedSpeedDraft = parseSequencePlaybackSpeedInput(speedDraft);
  const currentTimedTransportDisplay = timedTransportUiState?.running
    ? timedTransportDisplay
    : (getTimedTransportDisplay?.() ?? {
        clock: "00:00:00",
        barBeat: "1:1",
        tempo: null,
      });
  const speedCourtesy = formatEffectiveTempoCourtesy(
    currentTimedTransportDisplay?.tempo
      ? {
          ...currentTimedTransportDisplay.tempo,
          effectiveBpm:
            Number(currentTimedTransportDisplay.tempo.bpm ?? 0) *
            (parsedSpeedDraft ?? sequencePlaybackSpeed ?? 1),
        }
      : null,
  );
  const pitchCourtesy = formatSequencePlaybackPitchCourtesy(
    parsedPitchDraft ?? sequencePlaybackPitchOffset ?? 0,
  );
  const handleSpeedSliderInput = (nextExponent) => {
    const clampedExponent = clamp(nextExponent, -1, 1);
    const nextSpeed = sliderExponentToSpeed(clampedExponent);
    scheduleSpeedChange(nextSpeed);
  };
  const handlePitchSliderInput = (nextPitch) => {
    const clampedPitch = clamp(nextPitch, -1200, 1200);
    committedPitchTextRef.current = "";
    schedulePitchChange(clampedPitch);
  };
  const resetSpeed = () => {
    if (speedFrameRef.current != null) window.cancelAnimationFrame(speedFrameRef.current);
    speedFrameRef.current = null;
    pendingSpeedValueRef.current = 1;
    lastPreviewedSpeedValueRef.current = 1;
    setSpeedSliderValue(0);
    setSpeedDraft(formatSequencePlaybackSpeed(1));
    onSequencePlaybackSpeedChange?.(1);
  };
  const resetPitch = () => {
    if (pitchFrameRef.current != null) window.cancelAnimationFrame(pitchFrameRef.current);
    pitchFrameRef.current = null;
    committedPitchTextRef.current = "";
    pendingPitchValueRef.current = 0;
    lastPreviewedPitchValueRef.current = 0;
    setPitchSliderValue(0);
    setPitchDraft(formatSequencePlaybackPitchCents(0));
    onSequencePlaybackPitchOffsetChange?.(0);
  };

  return (
    <div
      class="sequencer-playback-row sequencer-playback-row--modifiers"
      aria-label="Sequence playback modifiers"
    >
      <div class="sequencer-playback-modifier">
        <span class="sequencer-playback-modifier__head">
          <span class="sequencer-playback-modifier__label">SPEED</span>
          <span class="sequencer-playback-modifier__value-wrap">
            <input
              type="text"
              inputMode="decimal"
              class="sidebar-input sequencer-playback-input"
              aria-label="sequence playback speed"
              value={speedDraft}
              onFocus={(e) => {
                speedTextCommittedRef.current = false;
                selectControlValue(e);
              }}
              onInput={(e) => {
                speedTextCommittedRef.current = false;
                setSpeedDraft(e.currentTarget.value);
              }}
              onBlur={(e) => commitSpeedDraft(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                commitSpeedDraft(e.currentTarget.value);
              }}
            />
            <span class="sequencer-playback-modifier__courtesy">
              <span class="sequencer-tempo-courtesy--full">{speedCourtesy.full}</span>
              <span class="sequencer-tempo-courtesy--short">{speedCourtesy.short}</span>
            </span>
          </span>
        </span>
        <span class="sequencer-playback-modifier__slider-row">
          <StickyPlaybackSlider
            bindingTarget="transport:speed"
              ariaLabel="sequence playback speed slider"
            min={-1}
            max={1}
            step={0.001}
            value={speedSliderValue}
            deadZone={0.03}
            releaseZone={0.085}
            onInputValue={handleSpeedSliderInput}
            onCommitValue={(nextExponent) => {
              const nextValue = sliderExponentToSpeed(clamp(nextExponent, -1, 1));
              if (speedFrameRef.current != null) {
                window.cancelAnimationFrame(speedFrameRef.current);
                speedFrameRef.current = null;
              }
              setSpeedSliderValue(speedToSliderExponent(nextValue));
              setSpeedDraft(formatSequencePlaybackSpeed(nextValue));
              pendingSpeedValueRef.current = nextValue;
              if (Math.abs(nextValue - lastPreviewedSpeedValueRef.current) >= 1e-9) {
                lastPreviewedSpeedValueRef.current = nextValue;
                onSequencePlaybackSpeedPreview?.(nextValue);
              }
              onSequencePlaybackSpeedChange?.(nextValue);
            }}
            formatAriaValue={(exponentValue) =>
              formatSequencePlaybackSpeed(sliderExponentToSpeed(exponentValue))
            }
          />
          <button
            type="button"
            class="preset-action-btn sequencer-playback-reset-btn"
            aria-label="reset playback speed"
            title="Reset playback speed"
            onClick={resetSpeed}
          >
            ↺
          </button>
        </span>
      </div>

      <>
        <div class="sequencer-playback-modifier">
          <span class="sequencer-playback-modifier__head">
            <span class="sequencer-playback-modifier__label">PITCH</span>
            <span class="sequencer-playback-modifier__value-wrap">
              <input
                type="text"
                inputMode="text"
                class="sidebar-input sequencer-playback-input"
                aria-label="sequence playback pitch"
                value={pitchDraft}
                onFocus={(e) => {
                  pitchTextCommittedRef.current = false;
                  selectControlValue(e);
                }}
                onInput={(e) => {
                  pitchTextCommittedRef.current = false;
                  setPitchDraft(e.currentTarget.value);
                }}
                onBlur={(e) => commitPitchDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  commitPitchDraft(e.currentTarget.value);
                }}
              />
              <span class="sequencer-playback-modifier__courtesy">{pitchCourtesy}</span>
            </span>
          </span>
          <span class="sequencer-playback-modifier__slider-row">
            <StickyPlaybackSlider
              bindingTarget="transport:pitch"
              ariaLabel="sequence playback pitch slider"
              min={-1200}
              max={1200}
              step={1}
              value={pitchSliderValue}
              deadZone={24}
              releaseZone={52}
              onInputValue={handlePitchSliderInput}
              onCommitValue={(nextPitch) => {
                const nextValue = clamp(nextPitch, -1200, 1200);
                if (pitchFrameRef.current != null) {
                  window.cancelAnimationFrame(pitchFrameRef.current);
                  pitchFrameRef.current = null;
                }
                setPitchSliderValue(nextValue);
                setPitchDraft(formatSequencePlaybackPitchCents(nextValue));
                pendingPitchValueRef.current = nextValue;
                // Commit dispatches one synchronous full-chord retune. Mark the
                // pending preview consumed so it cannot run afterward.
                lastPreviewedPitchValueRef.current = nextValue;
                onSequencePlaybackPitchOffsetChange?.(nextValue);
              }}
              formatAriaValue={(pitchValue) => formatSequencePlaybackPitchCourtesy(pitchValue)}
            />
            <button
              type="button"
              class="preset-action-btn sequencer-playback-reset-btn"
              aria-label="reset playback pitch"
              title="Reset playback pitch"
              onClick={resetPitch}
            >
              ↺
            </button>
          </span>
        </div>
      </>
    </div>
  );
}

function TimedPlaybackRow({ commands, timedTransportUiState, getTimedTransportDisplay }) {
  const [timedTransportDisplay, setTimedTransportDisplay] = useState(
    () =>
      getTimedTransportDisplay?.() ?? {
        clock: "00:00:00",
        barBeat: "1:1",
      },
  );

  useEffect(() => {
    const refreshDisplay = () => {
      setTimedTransportDisplay(
        getTimedTransportDisplay?.() ?? {
          clock: "00:00:00",
          barBeat: "1:1",
        },
      );
    };
    refreshDisplay();
    if (!timedTransportUiState?.running) return undefined;
    const intervalId = window.setInterval(refreshDisplay, 250);
    return () => window.clearInterval(intervalId);
  }, [getTimedTransportDisplay, timedTransportUiState?.running]);

  return (
    <div
      class="sequencer-playback-row sequencer-playback-row--timed"
      aria-label="Timed sequence playback"
    >
      <span class="sequencer-playback-label">TIMED PLAYBACK</span>

      <span class="sequencer-playback-control sequencer-playback-control--timed">
        <span class="sequencer-playback-key">CLOCK</span>
        <span class="sequencer-playback-status sequencer-playback-status--timed">
          {timedTransportDisplay.clock}
        </span>
      </span>

      <span class="sequencer-playback-control sequencer-playback-control--timed">
        <span class="sequencer-playback-key">BAR:BEAT</span>
        <span class="sequencer-playback-status sequencer-playback-status--timed">
          {timedTransportDisplay.barBeat}
        </span>
      </span>

      <span class="sequencer-playback-actions">
        <button
          type="button"
          class="snapshot-play-btn snapshot-play-btn--plain sequencer-transport-trigger-btn"
          title="Move playhead to start"
          data-binding-target="recall:transport:timed-start"
          aria-label="move timed transport to start"
          disabled={!commands.enabled["start"]}
          onClick={() => commands.run("start")}
        >
          <svg class="snapshot-start-icon" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
            <rect x="1" y="1" width="1.4" height="8" rx="0.2" />
            <path d="M8.6 1.5 3.1 5l5.5 3.5Z" />
          </svg>
        </button>
        <button
          type="button"
          class="snapshot-play-btn"
          title={timedTransportUiState?.running ? "Pause timed transport" : "Play timed transport"}
          data-binding-target="recall:transport:timed-play"
          data-binding-label={transportButtons["timed-play"]}
          aria-label={
            timedTransportUiState?.running ? "pause timed transport" : "play timed transport"
          }
          disabled={!commands.enabled["timed-play"]}
          onClick={() => commands.run("timed-play")}
        >
          {timedTransportUiState?.running ? (
            <span class="sequencer-pause-glyph" aria-hidden="true" />
          ) : (
            <span className="snapshot-play-glyph snapshot-play-glyph--play" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          class="snapshot-play-btn snapshot-stop-btn"
          title="Stop timed transport"
          data-binding-target="recall:transport:timed-stop"
          aria-label="stop timed transport"
          disabled={!commands.enabled["timed-stop"]}
          onClick={() => commands.run("timed-stop")}
        >
          <span class="snapshot-stop-glyph" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="snapshot-play-btn snapshot-play-btn--plain sequencer-transport-trigger-btn"
          title="Move playhead to end"
          data-binding-target="recall:transport:timed-end"
          aria-label="move timed transport to end"
          disabled={!commands.enabled["end"]}
          onClick={() => commands.run("end")}
        >
          <svg
            class="snapshot-start-icon snapshot-start-icon--end"
            viewBox="0 0 10 10"
            aria-hidden="true"
            focusable="false"
          >
            <rect x="1" y="1" width="1.4" height="8" rx="0.2" />
            <path d="M8.6 1.5 3.1 5l5.5 3.5Z" />
          </svg>
        </button>
      </span>

      <span class="sequencer-playback-row__break" aria-hidden="true" />
    </div>
  );
}

export default SequenceControls;
