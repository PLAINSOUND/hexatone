import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { isTextEntryElement } from "./text-entry.js";

export function usePrimarySaveRow(enabled, onVisible) {
  const ref = useRef(null);
  useEffect(() => {
    if (!onVisible) return;
    if (!enabled || !ref.current) return void onVisible(false);
    if (typeof IntersectionObserver !== "function") return void onVisible(true);
    const observer = new IntersectionObserver(([entry]) => {
      onVisible(Boolean(entry?.isIntersecting));
    }, { threshold: 0.01 });
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      onVisible(false);
    };
  }, [enabled, onVisible]);
  return ref;
}

// Resolve the save in the library's render after the focused field commits.
export function useFloatingSave(save) {
  const [requested, setRequested] = useState(false);
  useLayoutEffect(() => {
    if (!requested) return;
    setRequested(false);
    save();
  }, [requested, save]);
  return useCallback(() => setRequested(true), []);
}

export default function FloatingSave({ label, status, onSave, disabled }) {
  const touch = useRef(null);
  const activate = () => {
    const field = document.activeElement;
    if (isTextEntryElement(field)) field.blur();
    onSave();
  };
  return <span class="settings-form__action-group settings-form__action-group--wrap floating-save">
    <button type="button" class="preset-action-btn" disabled={disabled}
      onMouseDown={event => {
        if (isTextEntryElement(document.activeElement)) event.preventDefault();
      }}
      onTouchStart={event => {
        touch.current = event.touches.length === 1 ? event.touches[0] : null;
      }}
      onTouchCancel={() => { touch.current = null; }}
      onTouchEnd={event => {
        const start = touch.current;
        touch.current = null;
        const end = event.changedTouches[0];
        // Keyboard dismissal can move the target before a synthetic click.
        if (disabled || !event.cancelable || !start || !end || start.identifier !== end.identifier ||
            Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) > 10) return;
        event.preventDefault();
        activate();
      }}
      onClick={activate}
    >{label}</button>
    {status && <em class="floating-save__status">{status}</em>}
  </span>;
}
