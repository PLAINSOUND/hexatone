// This hook isolates the edit-commit transport queue used by the sequencer UI.
// A transport command that arrives while a sequencer field is being edited
// first resolves that edit, then runs.
//
// A field's blur handler runs synchronously, so right after blur() the outcome
// is known: either it committed (it called notifyEditCommitted) or it did not
// (unchanged, invalid and restored, or a draft kept for explicit application).
// Only a commit waits, for the render that publishes the edit; everything else
// runs at once. Commands arriving during that wait are queued in order, and
// STOP replaces queued movement. A safety timer flushes the queue if the
// render never arrives, so the transport can never hang on an edit.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { createSequencerDiagnosticTransactionId } from "../../debug/sequencer-crash-diagnostics.js";

// Every editable sequencer field the transport resolves before running.
export const SEQUENCER_EDIT_INPUT_SELECTOR = ".sequencer-event__input, .sequencer-pitch-frame__input";
export const EDIT_COMMIT_FLUSH_TIMEOUT_MS = 250;

export function sequencerInputHasPendingEdit(input) {
  if (!(input instanceof HTMLInputElement)) return false;
  if (!input.matches?.(SEQUENCER_EDIT_INPUT_SELECTOR)) return false;
  const baseline = input.dataset.lastCommittedValue;
  // `--draft` is also the persistent presentation for a pitch that differs
  // from its captured value. It does not mean that the focused DOM input has
  // an uncommitted edit. Compare the actual editing value instead, falling
  // back to defaultValue for inputs focused before a baseline was recorded.
  return input.value !== (baseline ?? input.defaultValue);
}

// Keep the command's arguments (direction, handoff index, release handle)
// but resolve its playback callbacks from the most recent committed render.
// A handler that is absent stays absent, so callers can still fall back.
export function useCommittedTransportHandlers(handlers) {
  const latest = useRef(handlers);
  useLayoutEffect(() => { latest.current = handlers; }, [handlers]);
  const wrappers = useRef(new Map());
  const present = Object.keys(handlers)
    .filter(key => typeof handlers[key] === "function").join(",");
  return useMemo(() => Object.fromEntries(present.split(",").filter(Boolean).map((key) => {
    if (!wrappers.current.has(key)) {
      wrappers.current.set(key, (...args) => latest.current[key]?.(...args));
    }
    return [key, wrappers.current.get(key)];
  })), [present]);
}

export default function useEditCommitTransportController({ snapshots } = {}) {
  const [editCommitContext, setEditCommitContext] = useState({
    tick: 0,
    transactionId: null,
    commitKind: null,
    committedAtMs: null,
  });
  const queueRef = useRef([]);
  const waitingRef = useRef(false);
  const commitCountRef = useRef(0);
  const flushTimerRef = useRef(null);

  const flush = useCallback(() => {
    if (flushTimerRef.current != null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    waitingRef.current = false;
    const actions = queueRef.current;
    queueRef.current = [];
    for (const action of actions) action?.();
  }, []);

  useEffect(() => {
    if (waitingRef.current) flush();
  }, [editCommitContext.tick, flush, snapshots]);

  useEffect(
    () => () => {
      if (flushTimerRef.current != null) clearTimeout(flushTimerRef.current);
    },
    [],
  );

  const notifyEditCommitted = useCallback((metadata = {}) => {
    commitCountRef.current += 1;
    const commitKind = metadata?.commitKind ?? "field-edit";
    const transactionId =
      metadata?.transactionId ?? createSequencerDiagnosticTransactionId(commitKind);
    const committedAtMs = globalThis.performance?.now?.() ?? null;
    setEditCommitContext((previous) => ({
      tick: previous.tick + 1,
      transactionId,
      commitKind,
      committedAtMs,
    }));
    return transactionId;
  }, []);

  const runTransportAction = useCallback(
    (action, { priority = null } = {}) => {
      if (waitingRef.current) {
        // STOP takes priority over movement still waiting for the edit.
        queueRef.current = priority === "stop" ? [action] : [...queueRef.current, action];
        return;
      }
      if (typeof document === "undefined") {
        action?.();
        return;
      }
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !active.matches?.(SEQUENCER_EDIT_INPUT_SELECTOR)) {
        action?.();
        return;
      }
      // Firefox commonly leaves a text input as document.activeElement while
      // dispatching a button click. An unchanged field has nothing to commit:
      // blur it and run without a render round trip, which would delay attacks.
      if (!sequencerInputHasPendingEdit(active)) {
        active.blur();
        action?.();
        return;
      }
      const commitsBefore = commitCountRef.current;
      active.blur();
      if (commitCountRef.current === commitsBefore) {
        // Resolved without a commit: restored, invalid, or a retained draft.
        action?.();
        return;
      }
      waitingRef.current = true;
      queueRef.current = [action];
      flushTimerRef.current = setTimeout(flush, EDIT_COMMIT_FLUSH_TIMEOUT_MS);
    },
    [flush],
  );

  return {
    editCommitTick: editCommitContext.tick,
    editCommitContext,
    notifyEditCommitted,
    runTransportAction,
  };
}
