// Questions asked in the page instead of with window.confirm or
// window.prompt. A browser can be told to block a page's dialogs, and then
// confirm() answers Cancel at once without showing anything, so a question
// such as "Discard current unsaved tuning?" silently cancels the action.
// These cannot be blocked.
//
// askConfirm and askText return promises. One question shows at a time;
// others wait their turn. PageDialogHost, mounted once by the app, shows them.

import { useEffect, useState } from "preact/hooks";

let current = null;
const waiting = [];
const listeners = new Set();
let nextId = 1;

function show(request) {
  current = request;
  for (const listener of listeners) listener(current);
}

function ask(request) {
  return new Promise((resolve) => {
    waiting.push({ ...request, id: nextId++, resolve });
    if (!current) show(waiting.shift());
  });
}

function answer(value) {
  const request = current;
  if (!request) return;
  show(waiting.shift() ?? null);
  request.resolve(value);
}

/** Resolves true for confirmLabel, false for cancelLabel or Escape. */
export function askConfirm(question, { confirmLabel = "OK", cancelLabel = "Cancel" } = {}) {
  return ask({ kind: "confirm", question, confirmLabel, cancelLabel });
}

/** Resolves the entered text, or null for cancelLabel or Escape. */
export function askText(question, defaultValue = "", { confirmLabel = "OK", cancelLabel = "Cancel" } = {}) {
  return ask({ kind: "text", question, defaultValue, confirmLabel, cancelLabel });
}

export function PageDialogHost() {
  const [request, setRequest] = useState(current);
  const [text, setText] = useState("");
  useEffect(() => {
    listeners.add(setRequest);
    setRequest(current);
    return () => listeners.delete(setRequest);
  }, []);
  useEffect(() => {
    if (request?.kind === "text") setText(request.defaultValue ?? "");
  }, [request]);
  if (!request) return null;
  const isText = request.kind === "text";
  const cancel = () => answer(isText ? null : false);
  return (
    <dialog
      key={request.id}
      class="page-dialog"
      aria-label={request.question}
      ref={(node) => {
        if (!node || node.open) return;
        if (typeof node.showModal === "function") node.showModal();
        else node.setAttribute("open", "");
      }}
      // Escape: the browser closes the dialog; answer as Cancel.
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
      // Keys typed here are not for the keyboard or key bindings.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          answer(isText ? text : true);
        }}
      >
        <p class="page-dialog__question">{request.question}</p>
        {isText && (
          <input
            type="text"
            class="page-dialog__input"
            aria-label={request.question}
            value={text}
            autoFocus
            onInput={(event) => setText(event.currentTarget.value)}
          />
        )}
        <div class="page-dialog__buttons">
          <button type="submit" class="page-dialog__button page-dialog__button--confirm">
            {request.confirmLabel}
          </button>
          {/* Cancel is the safe default for a yes/no question. */}
          <button type="button" class="page-dialog__button" autoFocus={!isText} onClick={cancel}>
            {request.cancelLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
