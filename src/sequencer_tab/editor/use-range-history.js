import { useLayoutEffect, useState } from "preact/hooks";

// Keep one immutable edit. Navigation and copying leave it valid, while
// any later change to the musical data invalidates both directions.
export function useRangeHistory({ snapshots, bars, repeats, tempi, mode, start, end }) {
  const [entry, setEntry] = useState(null);
  const current = entry && (entry.undone ? entry.before : entry.after);
  const valid = current && current.snapshots === snapshots && current.bars === bars &&
    current.tempi === tempi && current.repeats === repeats && current.mode === mode;
  useLayoutEffect(() => {
    if (entry && !valid) setEntry(null);
  }, [entry, valid]);

  function record(result, nextStart, nextEnd, useArticulation = false) {
    if (!result) return;
    const before = { snapshots, bars, repeats, tempi, mode, start, end };
    const after = {
      snapshots: result.snapshots ?? snapshots, bars: result.bars ?? bars,
      repeats: result.repeats ?? repeats, tempi: result.tempi ?? tempi,
      mode: useArticulation ? "per-snapshot" : mode,
      start: nextStart, end: nextEnd,
    };
    setEntry({ before, after, undone: false });
  }

  return {
    record,
    canUndo: !!valid && !entry.undone,
    canRedo: !!valid && entry.undone,
    step() {
      if (!valid) return null;
      setEntry({ ...entry, undone: !entry.undone });
      return entry.undone ? entry.after : entry.before;
    },
  };
}
