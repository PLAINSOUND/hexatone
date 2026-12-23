import { act, fireEvent } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { askConfirm, askText } from "./page-dialog.jsx";
import { answerPageDialog, mountPageDialogHost, pageDialogShowing } from "../test-utils/page-dialog.js";

describe("in-page questions", () => {
  it("answers true for the confirm button and false for Cancel", async () => {
    mountPageDialogHost();
    const yes = askConfirm("Discard?", { confirmLabel: "Discard" });
    await answerPageDialog("Discard");
    await expect(yes).resolves.toBe(true);
    const no = askConfirm("Discard?", { confirmLabel: "Discard" });
    await answerPageDialog("Cancel");
    await expect(no).resolves.toBe(false);
    expect(pageDialogShowing()).toBe(false);
  });

  it("shows one question at a time, in order", async () => {
    mountPageDialogHost();
    const first = askConfirm("First?");
    const second = askConfirm("Second?");
    expect(await answerPageDialog("OK")).toBe("First?");
    expect(await answerPageDialog("Cancel")).toBe("Second?");
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
  });

  it("treats Escape as Cancel", async () => {
    mountPageDialogHost();
    const answer = askConfirm("Remove?");
    await act(async () => {});
    await act(async () => {
      fireEvent(document.querySelector("dialog.page-dialog"), new Event("cancel", { cancelable: true }));
    });
    await expect(answer).resolves.toBe(false);
    expect(pageDialogShowing()).toBe(false);
  });

  it("returns typed text, or null when cancelled", async () => {
    mountPageDialogHost();
    const named = askText("Name?", "My Palette", { confirmLabel: "Save" });
    await act(async () => {});
    expect(document.querySelector("dialog.page-dialog input").value).toBe("My Palette");
    await answerPageDialog("Save", { text: "Warm" });
    await expect(named).resolves.toBe("Warm");
    const cancelled = askText("Name?");
    await answerPageDialog("Cancel");
    await expect(cancelled).resolves.toBe(null);
  });
});
