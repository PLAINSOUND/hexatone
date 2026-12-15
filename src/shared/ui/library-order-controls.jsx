/**
 * The A–Z / User order choice and the ↑ ↓ buttons beside a user library menu.
 * In User order, the arrows move the selected user item in the stored order.
 */
import { useEffect, useState } from "preact/hooks";
import PropTypes from "prop-types";
import {
  loadLibraryOrder,
  moveLibraryRecord,
  saveLibraryOrder,
  subscribeLibraryOrder,
} from "../persistence/library-order.js";

export function useLibraryOrder(id) {
  const [mode, setMode] = useState(() => loadLibraryOrder(id));
  useEffect(() => subscribeLibraryOrder(() => setMode(loadLibraryOrder(id))), [id]);
  return [mode, (next) => saveLibraryOrder(id, next)];
}

export default function LibraryOrderControls({ id, label, records, selectedName, onReorder }) {
  const [mode, setMode] = useLibraryOrder(id);
  const index = records.findIndex((record) => record.name === selectedName);
  const move = (direction) => {
    const next = moveLibraryRecord(records, selectedName, direction);
    if (next !== records) onReorder(next);
  };
  return (
    <span class="library-order-controls">
      <select
        class="library-order-select"
        aria-label={`${label} order`}
        title={`${label} order`}
        value={mode}
        onChange={(event) => setMode(event.currentTarget.value)}
      >
        <option value="az">A–Z</option>
        <option value="custom">User</option>
      </select>
      {mode === "custom" && index >= 0 && (
        <span class="lumatone-filter-move-group">
          <button type="button" class="preset-refresh-btn lumatone-filter-move-btn"
            title={`Move ${selectedName} up`} aria-label={`Move ${selectedName} up`}
            disabled={index <= 0} onClick={() => move(-1)}>↑</button>
          <button type="button" class="preset-refresh-btn lumatone-filter-move-btn"
            title={`Move ${selectedName} down`} aria-label={`Move ${selectedName} down`}
            disabled={index >= records.length - 1} onClick={() => move(1)}>↓</button>
        </span>
      )}
    </span>
  );
}

LibraryOrderControls.propTypes = {
  id: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  records: PropTypes.array.isRequired,
  selectedName: PropTypes.string,
  onReorder: PropTypes.func.isRequired,
};
