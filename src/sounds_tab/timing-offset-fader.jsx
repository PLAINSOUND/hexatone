import { useEffect } from "preact/hooks";
import { useFrameRedraw } from "../shared/audio/use-sound-session.js";
import { formatTimingOffset, isTimingOffsetKey, SOUND_TIMING_KEYS, TIMING_OFFSET_LIMITS } from "../shared/audio/engine-timing.js";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";

// Redraw when any engine's offset changes: "Off" depends on all four.
function useTimingOffsets(session) {
  const redraw = useFrameRedraw();
  useEffect(() => {
    if (!session) return;
    const update = event => { if (isTimingOffsetKey(event.detail)) redraw(); };
    session.changes.addEventListener("change", update);
    return () => session.changes.removeEventListener("change", update);
  }, [session, redraw]);
  return SOUND_TIMING_KEYS.map(key => session?.readParameter(key) ?? 0);
}

// Shifts this engine's attacks (and their releases) relative to the other
// engines, to line up attack transients. Saved with the User Sound.
export default function TimingOffsetFader({ session, parameter, engineLabel, disabled }) {
  const offsets = useTimingOffsets(session);
  const value = session?.readParameter(parameter) ?? 0;
  const off = offsets.every(offset => offset === 0);
  const { min, max, step } = TIMING_OFFSET_LIMITS;
  return <label title="Moves this engine's attacks later (+) or earlier (−) relative to the other engines. Live playing waits for the latest engine.">
    Timing
    <span class="sidebar-input settings-form__range-row">
      <CustomRangeSlider bindingTarget={parameter} bindingLabel={`${engineLabel} Timing`}
        ariaLabel={`${engineLabel} timing offset`} ariaValueText={formatTimingOffset(value, off)}
        min={min} max={max} step={step} defaultValue={0} value={value} disabled={disabled}
        onInputValue={next => session?.setParameter(parameter, next)}
        onCommitValue={session?.flush} />
      <span class="settings-form__range-value">{formatTimingOffset(value, off)}</span>
    </span>
  </label>;
}
