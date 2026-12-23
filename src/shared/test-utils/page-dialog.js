/**
 * Test-only helpers for in-page questions (shared/ui/page-dialog.jsx).
 * mountPageDialogHost() renders the host the app mounts; answerPageDialog()
 * waits for the question, optionally types an answer, and clicks a button.
 */

import { h } from "preact";
import { act, fireEvent, render } from "@testing-library/preact";
import { vi } from "vitest";
import { PageDialogHost } from "../ui/page-dialog.jsx";

export function mountPageDialogHost() {
  return render(h(PageDialogHost, null));
}

/** Resolves to the question's text once it has been answered. */
export async function answerPageDialog(buttonLabel, { text } = {}) {
  const dialog = await vi.waitFor(() => {
    const node = document.querySelector("dialog.page-dialog");
    if (!node) throw new Error("No in-page question is showing");
    return node;
  });
  const question = dialog.querySelector(".page-dialog__question").textContent;
  if (text !== undefined) fireEvent.input(dialog.querySelector("input"), { target: { value: text } });
  const button = [...dialog.querySelectorAll("button")].find((node) => node.textContent === buttonLabel);
  if (!button) throw new Error(`No "${buttonLabel}" button in: ${question}`);
  await act(async () => {
    fireEvent.click(button);
  });
  return question;
}

export const pageDialogShowing = () => !!document.querySelector("dialog.page-dialog");
