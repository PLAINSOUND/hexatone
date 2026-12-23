// The delta and buttons a tuning handle shows while its value differs from
// the saved one: compare (A/B with the original), and one action button that
// saves (✓), or reverts (x) while comparing. Shared by the scale table's
// degrees and the Reference Frequency.

import PropTypes from "prop-types";

const TuneCellActions = ({ isDirty, comparing, deltaText, onCompare, onSave, onRevert, saveTitle }) => {
  if (!isDirty) return null;
  return (
    <>
      <span class={`tune-delta${comparing ? " tune-comparing" : ""}`}>
        {comparing ? "orig" : deltaText}
      </span>
      <button
        type="button"
        class={`tune-btn${comparing ? " tune-btn--active" : ""}`}
        onClick={onCompare}
        title="A/B compare with original"
      >
        <span class="refresh-glyph tune-btn-compare" aria-hidden="true">
          ⟳
        </span>
      </button>
      <button
        type="button"
        class="tune-btn tune-btn--save"
        onClick={comparing ? onRevert : onSave}
        title={comparing ? "Revert to original" : saveTitle}
      >
        {comparing ? "x" : "✓"}
      </button>
    </>
  );
};

TuneCellActions.propTypes = {
  isDirty: PropTypes.bool.isRequired,
  comparing: PropTypes.bool,
  deltaText: PropTypes.string,
  onCompare: PropTypes.func.isRequired,
  onSave: PropTypes.func.isRequired,
  onRevert: PropTypes.func.isRequired,
  saveTitle: PropTypes.string.isRequired,
};

export default TuneCellActions;
