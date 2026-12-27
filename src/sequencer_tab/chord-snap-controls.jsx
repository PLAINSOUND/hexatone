import { CHORD_RADIUS_HARMONIC, CHORD_RADIUS_PRIME } from "../shared/tuning/adaptive/radius.js";
import { CHORD_PROTECT_OFF, CHORD_PROTECT_QUARTER, CHORD_PROTECT_THIRD, DEFAULT_CHORD_PROTECT } from "../shared/tuning/adaptive/protect.js";
import { DEFAULT_CHORD_DRIFT, clampChordDrift, MAX_CHORD_DRIFT } from "../shared/tuning/adaptive/chord-search.js";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";

export const DEVIATION_TOOLTIP = "How far each interval may differ from the one played, so notes can move unequally. 0: the chord shifts as a whole, then each note takes its nearest key.";
export const PROTECT_TOOLTIP = "Intervals played near a simple ratio (odd parts up to 7) stay that near. The window narrows as ratios grow complex.";

// Shared controls: palette and Sequencer must edit the same App-owned values.
export default function ChordSnapControls({ drift, onDriftChange, radius = CHORD_RADIUS_HARMONIC, onRadiusChange,
  protect = DEFAULT_CHORD_PROTECT, onProtectChange, deviation = 0, onDeviationChange, palette = false }) {
  const rowClass = palette ? "snapshot-palette-snap-toggle" : "sequencer-option-row sequencer-option-row--mobile-inline";
  return <div className="chord-snap-controls" onPointerDown={event => event.stopPropagation()}>
    <label className={rowClass}
      title="How far the chord may shift on average from what is played, to find the lowest radius. 0: nearest keys.">
      <span>Chord Drift</span>
      <span className="settings-form__range-row chord-snap-controls__fader">
        <CustomRangeSlider min={0} max={MAX_CHORD_DRIFT} step={0.1} fineDrag defaultValue={DEFAULT_CHORD_DRIFT} value={drift}
          ariaLabel={palette ? "Palette Chord Drift" : "Chord Drift"}
          onInputValue={value => onDriftChange?.(clampChordDrift(value))} />
        <span className="settings-form__range-value settings-form__range-value--short">{Number(drift).toFixed(1)}¢</span>
      </span>
    </label>
    <label className={rowClass} title={DEVIATION_TOOLTIP}>
      <span>Interval Deviation</span>
      <span className="settings-form__range-row chord-snap-controls__fader">
        <CustomRangeSlider min={0} max={MAX_CHORD_DRIFT} step={0.1} fineDrag defaultValue={0} value={deviation}
          disabled={!(drift > 0)} ariaLabel={palette ? "Palette Interval Deviation" : "Interval Deviation"}
          onInputValue={value => onDeviationChange?.(clampChordDrift(value))} />
        <span className="settings-form__range-value settings-form__range-value--short">{Number(deviation).toFixed(1)}¢</span>
      </span>
    </label>
    {/* The palette keeps only the faders; Radius and Protect are set in the Sequencer. */}
    {!palette && <label className="sequencer-option-row"
      title="Harmonic: mean log2 of the chord's partials. Prime: each partial also weighted by its largest prime.">
      <span>Radius</span>
      <select className="sidebar-input" value={radius} disabled={!(drift > 0)} aria-label="Chord Radius"
        onChange={event => onRadiusChange?.(event.target.value)}>
        <option value={CHORD_RADIUS_HARMONIC}>Harmonic Radius</option>
        <option value={CHORD_RADIUS_PRIME}>Prime Radius</option>
      </select>
    </label>}
    {!palette && <label className="sequencer-option-row"
      title={PROTECT_TOOLTIP}>
      <span>Protect Simple Ratios</span>
      <select className="sidebar-input" value={protect} disabled={!(drift > 0)}
        aria-label="Protect Simple Ratios"
        onChange={event => onProtectChange?.(event.target.value)}>
        <option value={CHORD_PROTECT_OFF}>Off</option>
        <option value={CHORD_PROTECT_QUARTER}>1/4-comma</option>
        <option value={CHORD_PROTECT_THIRD}>1/3-comma</option>
      </select>
    </label>}
  </div>;
}
