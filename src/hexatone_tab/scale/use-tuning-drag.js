// One drag gesture for the tuning handles (scale degrees, Reference
// Frequency).
//
// A press does nothing until it shows what it is:
// - It becomes a drag once it has moved past a small threshold (8px for touch
//   and pen, 3px for a mouse). Touch and pen must also move more sideways than
//   up or down; a mostly vertical gesture scrolls the nearest scrollable
//   container instead. The handles use touch-action: none, so the browser
//   never takes the gesture over (iOS does not reliably honour pan-y inside
//   the Scale Table's sideways-scrolling box, and cancelled every drag).
// - Lifted before that, it is a tap: onTap, never onStart.
// Nothing is retuned and the keyboard's drag flag is not set before a drag
// starts.
//
// The pointer that pressed owns the gesture: other pointers are ignored until
// it ends. A drag ends once, however it ends: release or lost capture keep the
// new value (onEnd); the browser cancelling the gesture, e.g. to scroll or for
// a system gesture, reverts it (onCancel, then onEnd); the handle unmounting
// only resets the drag flag. The flag is reset on the Keys instance the drag
// began with, even if the keyboard has been rebuilt since.
//
// Sustain is not touched here. The sustain runtime owns the pedal, the
// Shift+Space latch, MIDI pedals and bindings; a tuning drag only reports that
// it is dragging.

import { useCallback, useEffect, useRef } from "preact/hooks";

export const DRAG_THRESHOLD_PX = { mouse: 3, other: 8 };

// The nearest ancestor that scrolls vertically, else the page.
function scrollParent(node) {
  for (let element = node?.parentElement; element; element = element.parentElement) {
    const { overflowY } = getComputedStyle(element);
    if ((overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > element.clientHeight) return element;
  }
  return document.scrollingElement ?? document.documentElement;
}

export function useTuningDrag({ keysRef, onStart, onMove, onEnd, onCancel, onTap }) {
  const gesture = useRef(null);
  const callbacks = useRef({});
  callbacks.current = { onStart, onMove, onEnd, onCancel, onTap };

  // how: "end" keeps the drag's value, "cancel" reverts it, "unmount" only
  // releases the keyboard's drag flag.
  const finish = useCallback((how) => {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    if (!current.dragging) return;
    current.keys?.setTuneDragging?.(false);
    if (how === "unmount") return;
    if (how === "cancel") callbacks.current.onCancel?.();
    callbacks.current.onEnd?.();
  }, []);

  useEffect(() => () => finish("unmount"), [finish]);

  const onPointerDown = useCallback((event) => {
    if (gesture.current) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    gesture.current = {
      pointerId: event.pointerId,
      mouse: event.pointerType === "mouse",
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      keys: null,
      dragging: false,
    };
  }, []);

  const onPointerMove = useCallback((event) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    if (!current.dragging && !current.scroller) {
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const threshold = current.mouse ? DRAG_THRESHOLD_PX.mouse : DRAG_THRESHOLD_PX.other;
      if (Math.abs(dx) < threshold && Math.abs(dy) < threshold) return;
      if (!current.mouse && Math.abs(dy) >= Math.abs(dx)) {
        // A scroll, not a drag: move the container with the finger.
        current.scroller = scrollParent(event.currentTarget);
        current.lastY = current.startY;
      }
    }
    if (current.scroller) {
      current.scroller.scrollTop -= event.clientY - current.lastY;
      current.lastY = event.clientY;
      return;
    }
    if (!current.dragging) {
      current.dragging = true;
      current.keys = keysRef?.current ?? null;
      current.keys?.setTuneDragging?.(true);
      // The drag starts here: the threshold distance is not applied.
      current.lastX = event.clientX;
      callbacks.current.onStart?.(event, current.keys);
      return;
    }
    const dx = event.clientX - current.lastX;
    if (dx === 0) return;
    current.lastX = event.clientX;
    callbacks.current.onMove?.(dx, event);
  }, [keysRef]);

  const onPointerUp = useCallback((event) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    if (current.scroller) {
      gesture.current = null;
      return;
    }
    if (current.dragging) {
      finish("end");
      return;
    }
    gesture.current = null;
    callbacks.current.onTap?.(event);
  }, [finish]);

  const onPointerCancel = useCallback((event) => {
    if (gesture.current && event.pointerId === gesture.current.pointerId) finish("cancel");
  }, [finish]);

  // Release clears the gesture before capture is lost, so this only ends a
  // drag whose capture was taken away without a release or cancel.
  const onLostPointerCapture = useCallback((event) => {
    if (gesture.current && event.pointerId === gesture.current.pointerId) finish("end");
  }, [finish]);

  // A drag is not a click. The Reference Frequency handle sits inside the
  // frequency input's <label>, so the click that follows a drag or tap would
  // focus the input, and keys played on the computer keyboard would type
  // into it.
  const onClick = useCallback((event) => event.preventDefault(), []);

  return {
    onClick,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture,
  };
}
