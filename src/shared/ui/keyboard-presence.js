import { useEffect, useState } from "preact/hooks";
import { isTypingKey } from "./canvas-keyboard-focus.js";

// Browsers do not report whether a physical keyboard is attached. A computer
// with a mouse or trackpad is taken to have one. On a phone or tablet, the
// first key pressed outside a text field shows one: the on-screen keyboard
// only types into fields.
const finePointer = () => !!globalThis.matchMedia?.("(hover: hover) and (pointer: fine)").matches;

export function useKeyboardPresent() {
  const [present, setPresent] = useState(finePointer);
  useEffect(() => {
    if (present) return undefined;
    const key = event => {
      if (!isTypingKey(event) && event.key !== "Unidentified") setPresent(true);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [present]);
  return present;
}
