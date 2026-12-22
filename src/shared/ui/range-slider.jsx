// CustomRangeSlider provides the shared sidebar fader primitive.
// It replaces browser-native range thumbs so Hexatone and Sequencer sliders
// share the same hover, drag, and keyboard behavior across browsers.

import { useMemo, useRef, useState } from "preact/hooks";
import PropTypes from "prop-types";
import { deriveStickyCenterValue, resetFaderOnDoubleClick } from "./sticky-center.js";
import { ladderInterpolate, ladderPosition } from "../input/control-curves.js";

function clamp(value, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return min;
  return Math.min(max, Math.max(min, numeric));
}

function snapToStep(value, min, step) {
  if (typeof step === "function") step = step(value);
  if (!Number.isFinite(step) || step <= 0) return value;
  const steps = Math.round((value - min) / step);
  return min + steps * step;
}

// Interpolate between touch sensitivities in CSS pixels from the initial grab.
const touchRates = [[20, 1], [40, 0.5], [80, 0.2], [120, 0.1], [180, 0.02]];
function touchRate(distance) {
  if (distance <= 20) return 1;
  for (let i = 1; i < touchRates.length; i++) {
    const [end, rate] = touchRates[i];
    if (distance > end) continue;
    const [start, previous] = touchRates[i - 1];
    return previous + (rate - previous) * (distance - start) / (end - start);
  }
  return 0.02;
}

export default function CustomRangeSlider({
  ariaLabel,
  ariaValueText,
  bipolar = false,
  formatAriaValue,
  deadZone,
  releaseZone,
  bindingTarget,
  bindingLabel,
  min,
  max,
  step,
  value,
  disabled = false,
  defaultValue,
  fineStep,
  exponent = 1,
  logarithmic = false,
  knee,
  ladder,
  fineDrag = false,
  coarseStep,
  onInputValue,
  onCommitValue,
}) {
  const trackRef = useRef(null);
  const lastValue = useRef(null);
  const draggingRef = useRef(false);
  const pointerIdRef = useRef(null);
  const dragPositionRef = useRef(null);
  const touchRef = useRef(null);
  const [precision, setPrecision] = useState("");
  const lockRef = useRef(false);
  const [isActive, setIsActive] = useState(false);

  const safeMin = Number(min);
  const safeMax = Number(max);
  const safeStep = typeof step === "function" ? step : Number(step);
  const safeFineStep = Number(fineStep);
  const safeExponent = Number.isFinite(exponent) && exponent > 0 ? exponent : 1;
  const hasKnee = knee && knee.value > safeMin && knee.value < safeMax &&
    knee.position > 0 && knee.position < 1;
  const kneeExponent = Number.isFinite(knee?.exponent) && knee.exponent > 0 ? knee.exponent : 1;
  // A ladder (the target's MIDI knob steps) sets both the travel and the
  // values a drag or arrow key lands on; Shift still gives fineStep.
  const hasLadder = Array.isArray(ladder) && ladder.length > 1 && ladder[0] === safeMin && ladder.at(-1) === safeMax;
  const snapValue = (v, useFineStep) => hasLadder && !(useFineStep && safeFineStep > 0)
    ? ladder.reduce((best, step) => Math.abs(step - v) < Math.abs(best - v) ? step : best)
    : snapToStep(v, safeMin, useFineStep && safeFineStep > 0 ? safeFineStep : safeStep);
  const clampedValue = useMemo(
    () => clamp(Number.isFinite(defaultValue) && Number(value) === defaultValue
      ? defaultValue : hasLadder ? Number(value) : snapToStep(Number(value), safeMin, safeFineStep > 0 ? safeFineStep : safeStep), safeMin, safeMax),
    [value, safeMin, safeMax, safeStep, safeFineStep, defaultValue, hasLadder],
  );

  const commitNumericValue = (nextValue, commit = false, useFineStep = false) => {
    const snappedValue = Number.isFinite(defaultValue) && nextValue === defaultValue
      ? clamp(defaultValue, safeMin, safeMax)
      : clamp(snapValue(Number(nextValue), useFineStep), safeMin, safeMax);
    lastValue.current = snappedValue;
    onInputValue?.(snappedValue);
    if (commit) onCommitValue?.(snappedValue);
    return snappedValue;
  };

  const positionFor = v => logarithmic
    ? Math.log(v / safeMin) / Math.log(safeMax / safeMin)
    : hasLadder ? ladderPosition(ladder, v)
    : hasKnee
    ? v <= knee.value
      ? (v - safeMin) / (knee.value - safeMin) * knee.position
      : knee.position + ((v - knee.value) / (safeMax - knee.value)) ** (1 / kneeExponent) * (1 - knee.position)
    : ((v - safeMin) / (safeMax - safeMin)) ** (1 / safeExponent);

  const valueFromClientX = (clientX, shiftKey = false) => {
    const rect = trackRef.current?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0) return clampedValue;
    let ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    if (fineDrag && draggingRef.current) {
      const previous = dragPositionRef.current;
      ratio = previous
        ? clamp(previous.ratio + (clientX - previous.clientX) / rect.width * (shiftKey ? 0.1 : 1), 0, 1)
        : shiftKey ? position : ratio;
      dragPositionRef.current = { clientX, ratio };
    }
    return valueAtPosition(ratio, shiftKey);
  };

  const center = logarithmic && Number.isFinite(defaultValue) ? positionFor(defaultValue) : defaultValue;
  const span = logarithmic ? 1 : safeMax - safeMin;
  const engageThreshold = deadZone ?? span * 0.01;
  const releaseThreshold = releaseZone ?? span * (52 / 2400);
  const extentFor = offset => offset < 0
    ? center - (logarithmic ? 0 : safeMin)
    : (logarithmic ? 1 : safeMax) - center;

  // A grabbed thumb is already snapped. Invert the sticky mapping once
  // so the first small movement continues from its displayed value.
  const grabPosition = () => {
    if (!Number.isFinite(defaultValue) || clampedValue === defaultValue) return position;
    const offset = (logarithmic ? position : clampedValue) - center;
    const extent = extentFor(offset);
    if (extent <= releaseThreshold) return position;
    const raw = center + offset + Math.sign(offset) * releaseThreshold * (1 - Math.abs(offset) / extent);
    return logarithmic ? raw : positionFor(raw);
  };

  const valueAtPosition = (ratio, shiftKey, precise = false) => {
    const raw = logarithmic
      ? safeMin * (safeMax / safeMin) ** ratio
      : hasLadder ? ladderInterpolate(ladder, ratio)
      : hasKnee
      ? ratio <= knee.position
        ? safeMin + ratio / knee.position * (knee.value - safeMin)
        : knee.value + ((ratio - knee.position) / (1 - knee.position)) ** kneeExponent * (safeMax - knee.value)
      : safeMin + ratio ** safeExponent * (safeMax - safeMin);
    if (precise || (coarseStep && shiftKey)) return raw;
    if (!Number.isFinite(defaultValue)) return raw;
    const offset = (logarithmic ? ratio : raw) - center;
    const extent = extentFor(offset);
    const stickyOffset = deriveStickyCenterValue(offset, {
      lockRef, engageThreshold, releaseThreshold,
      maxAbs: extent, outputMaxAbs: extent,
    }).outputValue;
    const stickyValue = logarithmic
      ? safeMin * (safeMax / safeMin) ** (center + stickyOffset)
      : defaultValue + stickyOffset;
    return coarseStep && ratio > 0 ? Math.round(stickyValue / coarseStep) * coarseStep : stickyValue;
  };

  const beginDrag = (event) => {
    if (disabled || draggingRef.current || event.button > 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    lastValue.current = clampedValue;
    draggingRef.current = true;
    pointerIdRef.current = event.pointerId;
    dragPositionRef.current = null;
    setIsActive(true);
    lockRef.current = Number.isFinite(defaultValue) &&
      Math.abs((logarithmic ? position : clampedValue) - center) <= engageThreshold;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (event.pointerType === "touch") {
      const { left, width } = event.currentTarget.getBoundingClientRect();
      if (width > 0) {
        const x = event.clientX;
        const ratio = clamp((x - left) / width, 0, 1);
        // Allow grabbing the thumb without changing an already precise value.
        const grab = Math.abs(x - left - position * width) <= 10;
        const current = grab ? clampedValue : commitNumericValue(valueAtPosition(ratio, false));
        touchRef.current = { x, y: event.clientY, width, ratio: grab ? grabPosition() : ratio,
          current, precise: false };
        return;
      }
    }
    commitNumericValue(valueFromClientX(event.clientX, event.shiftKey), false,
      event.shiftKey && fineDrag && safeFineStep > 0);
  };

  const moveDrag = (event) => {
    if (!draggingRef.current || disabled) return;
    if (pointerIdRef.current != null && event.pointerId !== pointerIdRef.current) return;
    const touch = touchRef.current;
    if (touch) {
      const rate = touchRate(Math.abs(event.clientY - touch.y));
      setPrecision(rate < 1 ? "×" + Number(rate.toFixed(2)) : "");
      if (rate < 1 && !touch.precise) {
        // Start from the audible value, including any snap to the default.
        // Keep fine steps until lift so returning to full speed cannot re-snap.
        touch.ratio = positionFor(touch.current);
        touch.precise = true;
      }
      const dx = event.clientX - touch.x;
      if (!dx) return;
      touch.x = event.clientX;
      touch.ratio = clamp(touch.ratio + dx * rate / touch.width, 0, 1);
      touch.current = commitNumericValue(valueAtPosition(touch.ratio, false, touch.precise), false, touch.precise);
      return;
    }
    commitNumericValue(valueFromClientX(event.clientX, event.shiftKey), false,
      event.shiftKey && fineDrag && safeFineStep > 0);
  };

  const endDrag = (event) => {
    if (!draggingRef.current) return;
    if (pointerIdRef.current != null && event.pointerId !== pointerIdRef.current) return;
    // A lift or cancellation can report a different pointer position.
    const touch = touchRef.current;
    touchRef.current = null;
    if (touch) setPrecision("");
    if (!disabled) {
      if (touch || event.type.toLowerCase() !== "pointerup") {
        onCommitValue?.(touch ? touch.current : lastValue.current);
      } else {
        commitNumericValue(valueFromClientX(event.clientX, event.shiftKey), true,
          event.shiftKey && fineDrag && safeFineStep > 0);
      }
    }
    draggingRef.current = false;
    pointerIdRef.current = null;
    dragPositionRef.current = null;
    setIsActive(false);
    if (event.type.toLowerCase() === "pointerup") event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const handleKeyDown = (event) => {
    if (disabled) return;
    let nextValue = clampedValue;
    const direction = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 1;
    const useFineStep = event.shiftKey && safeFineStep > 0;
    const keyStep = useFineStep
      ? safeFineStep
      : typeof safeStep === "function" ? safeStep(clampedValue + direction * 1e-6) : safeStep;
    if (hasLadder && !useFineStep && event.key.startsWith("Arrow")) {
      const index = Math.round(ladderPosition(ladder, clampedValue) * (ladder.length - 1));
      nextValue = ladder[clamp(index + direction, 0, ladder.length - 1)];
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") nextValue -= keyStep || 1;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") nextValue += keyStep || 1;
    else if (event.key === "Home") nextValue = bipolar ? 0 : safeMin;
    else if (event.key === "End") nextValue = bipolar && clampedValue < 0 ? safeMin : safeMax;
    else return;

    if (coarseStep && !event.shiftKey && event.key.startsWith("Arrow")) {
      const current = Number(clampedValue.toFixed(10)) / coarseStep;
      nextValue = (direction > 0 ? Math.floor(current) + 1 : Math.ceil(current) - 1) * coarseStep;
    }
    event.preventDefault();
    commitNumericValue(nextValue, true, useFineStep);
  };

  const position = positionFor(clampedValue);
  const percent = position * 100;
  const base = bipolar ? "sequencer-playback-slider" : "settings-range-slider";

  return (
    <div
      ref={trackRef}
      data-binding-target={bindingTarget}
      data-binding-label={bindingLabel}
      data-binding-step={bindingTarget && (typeof step === "number" ? step : safeFineStep > 0 ? safeFineStep : undefined)}
      data-precision={precision || undefined}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-disabled={disabled ? "true" : "false"}
      aria-valuemin={safeMin}
      aria-valuemax={safeMax}
      aria-valuenow={clampedValue}
      aria-valuetext={formatAriaValue ? formatAriaValue(clampedValue) : ariaValueText}
      class={`${base}${isActive ? ` ${base}--active` : ""}${disabled ? " settings-range-slider--disabled" : ""}`}
      onClick={event => event.preventDefault()}
      ondblclick={disabled ? undefined : resetFaderOnDoubleClick(defaultValue, next => commitNumericValue(next, true))}
      onPointerDown={beginDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={handleKeyDown}
    >
      <span class={`${base}__track`} aria-hidden="true" />
      {bipolar && <span class={`${base}__center`} aria-hidden="true" style={{ left: "50%" }} />}
      <span
        class={`${base}__thumb`}
        aria-hidden="true"
        style={{ left: `${percent}%` }}
      />
    </div>
  );
}

CustomRangeSlider.propTypes = {
  bipolar: PropTypes.bool,
  formatAriaValue: PropTypes.func,
  deadZone: PropTypes.number,
  releaseZone: PropTypes.number,
  ariaLabel: PropTypes.string,
  min: PropTypes.oneOfType([PropTypes.number, PropTypes.string]).isRequired,
  max: PropTypes.oneOfType([PropTypes.number, PropTypes.string]).isRequired,
  step: PropTypes.oneOfType([PropTypes.number, PropTypes.string, PropTypes.func]),
  value: PropTypes.oneOfType([PropTypes.number, PropTypes.string]).isRequired,
  disabled: PropTypes.bool,
  defaultValue: PropTypes.number,
  fineStep: PropTypes.number,
  exponent: PropTypes.number,
  logarithmic: PropTypes.bool,
  fineDrag: PropTypes.bool,
  coarseStep: PropTypes.number,
  ladder: PropTypes.arrayOf(PropTypes.number),
  knee: PropTypes.shape({ value: PropTypes.number.isRequired, position: PropTypes.number.isRequired, exponent: PropTypes.number }),
  onInputValue: PropTypes.func,
  onCommitValue: PropTypes.func,
};
