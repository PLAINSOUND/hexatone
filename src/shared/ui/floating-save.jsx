import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { isTextEntryElement } from "./text-entry.js";

export function useElementVisibility(enabled, onVisible, threshold = 0) {
  const ref = useRef(null);
  useEffect(() => {
    if (!onVisible) return;
    if (!enabled || !ref.current) return void onVisible(false);
    if (typeof IntersectionObserver !== "function") return void onVisible(true);
    const observer = new IntersectionObserver(([entry]) => {
      onVisible(Boolean(entry?.isIntersecting && (entry.intersectionRatio ?? 1) >= threshold));
    }, { threshold });
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      onVisible(false);
    };
  }, [enabled, onVisible, threshold]);
  return ref;
}

// Save from the render after blur so a field's final commit is included.
export function useLibrarySave({ visible, dirty, label = "Save", save, copy, onAction, onVisibility, pending, onError }) {
  const [request, setRequest] = useState(null);
  const primaryRef = useElementVisibility(visible, onVisibility, 0.95);
  const action = useCallback(() => setRequest("save"), []);
  const saveCopy = useCallback(() => setRequest("copy"), []);
  const status = pending ? "Pending edit" : dirty ? "Edited" : "Saved";
  useLayoutEffect(() => {
    if (!request) return;
    setRequest(null);
    try {
      // A save that asks first (an overwrite) returns a promise.
      const result = request === "copy" ? copy() : save();
      if (typeof result?.then === "function") result.then(null, (error) => onError(error.message));
    } catch (error) {
      onError(error.message);
    }
  }, [request, save, copy, onError]);
  useEffect(() => {
    onAction?.(visible ? { visible, label, action, status } : hidden);
  }, [action, label, onAction, status, visible]);
  useEffect(() => () => onAction?.(hidden), [onAction]);
  return { primaryRef, action, saveCopy, status, label };
}

const hidden = { visible: false, label: "", action: null, status: "" };

function SaveButton({ label, onSave, disabled, buttonRef }) {
  const touch = useRef(null);
  const activate = () => {
    const field = document.activeElement;
    if (isTextEntryElement(field)) field.blur();
    onSave();
  };
  return <button ref={buttonRef} type="button" class="preset-action-btn" disabled={disabled}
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
    >{label}</button>;
}

export function LibrarySaveButtons({ actions, disabled }) {
  return <>
    <SaveButton buttonRef={actions.primaryRef} label={actions.label} disabled={disabled} onSave={actions.action} />
    <SaveButton label="Save as copy" disabled={disabled} onSave={actions.saveCopy} />
  </>;
}

export default function FloatingSave({ label, status, onSave, disabled }) {
  return <span class="settings-form__action-group settings-form__action-group--wrap floating-save">
    <SaveButton label={label} onSave={onSave} disabled={disabled} />
    {status && <em class="floating-save__status">{status}</em>}
  </span>;
}
