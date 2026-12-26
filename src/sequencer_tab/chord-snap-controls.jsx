import { CHORD_RADIUS_HARMONIC, CHORD_RADIUS_PRIME, DEFAULT_CHORD_DRIFT, clampChordDrift, MAX_CHORD_DRIFT } from "./chord-snap.js";
import CustomRangeSlider from "../shared/ui/range-slider.jsx";

// Shared controls: palette and Sequencer must edit the same App-owned values.
export default function ChordSnapControls({ drift, onDriftChange, radius = CHORD_RADIUS_HARMONIC, onRadiusChange, palette = false }) {
  const rowClass = palette ? "snapshot-palette-snap-toggle" : "sequencer-option-row sequencer-option-row--mobile-inline";
  return <div className="chord-snap-controls" onPointerDown={event => event.stopPropagation()}>
    <label className={rowClass}
      title="Allow a shared chord shift around nearest-note Snap, choosing the chord with the lowest radius; 0 snaps each note to its nearest key.">
      <span>Chord Drift</span>
      <span className="settings-form__range-row chord-snap-controls__fader">
        <CustomRangeSlider min={0} max={MAX_CHORD_DRIFT} step={0.1} fineDrag defaultValue={DEFAULT_CHORD_DRIFT} value={drift}
          ariaLabel={palette ? "Palette Chord Drift" : "Chord Drift"}
          onInputValue={value => onDriftChange?.(clampChordDrift(value))} />
        <span className="settings-form__range-value settings-form__range-value--short">{Number(drift).toFixed(1)}¢</span>
      </span>
    </label>
    <label className={palette ? rowClass : "sequencer-option-row"}
      title="Harmonic Radius: mean log2 of the chord's partials. Prime Radius: each partial also weighed by its largest prime. Off at 0¢ drift.">
      <span>Radius</span>
      <select className="sidebar-input" value={radius} disabled={!(drift > 0)} aria-label={palette ? "Palette Chord Radius" : "Chord Radius"}
        onChange={event => onRadiusChange?.(event.target.value)}>
        <option value={CHORD_RADIUS_HARMONIC}>Harmonic Radius</option>
        <option value={CHORD_RADIUS_PRIME}>Prime Radius</option>
      </select>
    </label>
  </div>;
}
