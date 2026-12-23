// FundamentalTuneCell renders the compare/preview cell for the fundamental.
// It bridges the scale settings UI to the transient tuning-preview runtime so
// users can audition fundamental changes before committing them.

import { useEffect, useRef, useCallback } from "preact/hooks";
import PropTypes from "prop-types";
import { useTuningDrag } from "./use-tuning-drag.js";
import TuneCellActions from "./tune-cell-actions.js";
import {
  getFundamentalDeviationCents,
  isFundamentalComparing,
} from "../../shared/tuning/tuning-preview-runtime.js";

/**
 * Inline drag-to-tune handle for the Reference Frequency.
 * Drag shifts all sounding notes by the delta in cents.
 * On save: newFundamental = fundamental * 2^(delta/1200). Scale unchanged.
 */
const FundamentalTuneCell = ({
  fundamental,
  previewState,
  keysRef,
  onChange,
  onPreviewChange,
  resetToken = 0,
}) => {
  // The delta a drag has reached; each move adds to it.
  const dragDelta = useRef(0);
  const dragOrigin = useRef(null);
  const previousFundamental = useRef(fundamental);
  const previousResetToken = useRef(resetToken);
  const previousDirty = useRef(false);

  useEffect(() => {
    const currentKeys = keysRef?.current ?? null;
    // useTuningDrag ends a drag in progress, on the Keys instance it began with.
    return () => {
      if (currentKeys?.previewFundamental) currentKeys.previewFundamental(0, true);
    };
  }, [keysRef]);

  const deltaCents = getFundamentalDeviationCents(previewState);
  const comparing = isFundamentalComparing(previewState);
  const isDirty = deltaCents !== null && Math.abs(deltaCents) > 0.001;
  const delta = isDirty ? deltaCents : 0;
  const deltaStr = delta >= 0 ? `+${delta.toFixed(1)}¢` : `${delta.toFixed(1)}¢`;

  useEffect(() => {
    const fundamentalChanged = previousFundamental.current !== fundamental;
    const resetTokenChanged = previousResetToken.current !== resetToken;
    previousFundamental.current = fundamental;
    previousResetToken.current = resetToken;
    const previewClearedExternally = previousDirty.current && !isDirty;
    previousDirty.current = isDirty;
    if (!fundamentalChanged && !resetTokenChanged && !previewClearedExternally) {
      return;
    }
    if (keysRef?.current?.previewFundamental) keysRef.current.previewFundamental(0, true);
  }, [fundamental, resetToken, isDirty, keysRef]);

  const onCompare = useCallback(() => {
    const next = !comparing;
    onPreviewChange?.(deltaCents, next);
    if (keysRef?.current?.previewFundamental)
      keysRef.current.previewFundamental(next ? 0 : deltaCents);
  }, [comparing, deltaCents, keysRef, onPreviewChange]);

  const tuningDrag = useTuningDrag({
    keysRef,
    onStart: (_event, keys) => {
      // Snapshot base pitch of all sounding notes before drag begins
      keys?.snapshotForFundamentalPreview?.();
      // Continue from the unsaved delta, which the keyboard already applies,
      // so a second drag does not jump back to the saved frequency.
      dragDelta.current = delta;
      // What a cancelled drag goes back to.
      dragOrigin.current = { delta: deltaCents, comparing };
    },
    onCancel: () => {
      const origin = dragOrigin.current;
      if (!origin) return;
      if (origin.delta === null) {
        onPreviewChange?.(null, false);
        keysRef?.current?.previewFundamental?.(0, true);
      } else {
        onPreviewChange?.(origin.delta, origin.comparing);
        keysRef?.current?.previewFundamental?.(origin.comparing ? 0 : origin.delta);
      }
    },
    onEnd: () => {
      dragOrigin.current = null;
    },
    onMove: (dx) => {
      const speed = Math.abs(dx);
      const sensitivity = 0.05 * Math.pow(speed, 1.5);
      const newDelta = dragDelta.current + Math.sign(dx) * sensitivity;
      dragDelta.current = newDelta;
      onPreviewChange?.(newDelta, false);
      if (keysRef?.current?.previewFundamental) keysRef.current.previewFundamental(newDelta);
    },
  });

  const onSave = useCallback(() => {
    const newFundamental = fundamental * Math.pow(2, deltaCents / 1200);
    onChange("fundamental", newFundamental);
    // Restore notes to their scale-derived pitch — Keys rebuild will use new fundamental.
    // clearSnapshot=true ends the drag session; updateFundamental in keys.js also clears it.
    onPreviewChange?.(null, false);
  }, [deltaCents, fundamental, onChange, onPreviewChange]);

  const onRevert = useCallback(() => {
    // clearSnapshot=true ends the drag session so the snapshot is not reused.
    if (keysRef?.current?.previewFundamental) keysRef.current.previewFundamental(0, true);
    onPreviewChange?.(null, false);
  }, [keysRef, onPreviewChange]);

  return (
    <div class="tune-cell--inline">
      <TuneCellActions isDirty={isDirty} comparing={comparing} deltaText={deltaStr}
        onCompare={onCompare} onSave={onSave} onRevert={onRevert} saveTitle="Save new Reference Frequency" />
      <span
        class="tune-handle tune-handle--padded"
        title="Drag to adjust Reference Frequency — slow for fine, fast for coarse"
        {...tuningDrag}
      >
        ⟺
      </span>
    </div>
  );
};

FundamentalTuneCell.propTypes = {
  fundamental: PropTypes.number.isRequired,
  previewState: PropTypes.shape({
    fundamentalDeltaCents: PropTypes.number,
    fundamentalComparing: PropTypes.bool,
    degreePreviews: PropTypes.object,
  }),
  keysRef: PropTypes.object,
  onChange: PropTypes.func.isRequired,
  onPreviewChange: PropTypes.func,
  resetToken: PropTypes.number,
};

export default FundamentalTuneCell;
