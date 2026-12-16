import { afterEach, describe, expect, it, vi } from "vitest";
import { placeBelowWorkspaceTabs } from "./place-below-tabs.js";

const rect = (top, height = 0) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0 });

// A sidebar at viewport top 0 whose sticky tabs end at 40 px, with an 8 px
// dead zone below them; the target starts 500 px down.
function setup() {
  document.body.innerHTML = `<div id="sidebar"><div class="workspace-tabs"></div>
    <div class="workspace-tabs-deadzone"></div><fieldset><button class="close"></button></fieldset></div>`;
  const sidebar = document.querySelector("#sidebar");
  const fieldset = document.querySelector("fieldset");
  sidebar.scrollTop = 0;
  sidebar.getBoundingClientRect = () => rect(0, 800);
  document.querySelector(".workspace-tabs").getBoundingClientRect = () => rect(0, 40);
  document.querySelector(".workspace-tabs-deadzone").getBoundingClientRect = () => rect(40, 8);
  fieldset.getBoundingClientRect = () => rect(500 - sidebar.scrollTop, 300);
  document.querySelector(".close").getBoundingClientRect = () => rect(490 - sidebar.scrollTop, 20);
  return { sidebar, fieldset };
}

describe("placeBelowWorkspaceTabs", () => {
  afterEach(() => vi.useRealTimers());

  it("scrolls the element to just below the tabs and their dead zone", () => {
    vi.useFakeTimers();
    const { sidebar, fieldset } = setup();
    placeBelowWorkspaceTabs(fieldset);
    vi.advanceTimersToNextFrame();
    expect(sidebar.scrollTop).toBe(452);
  });

  it("uses the given top, such as a close button standing above the fieldset", () => {
    vi.useFakeTimers();
    const { sidebar, fieldset } = setup();
    placeBelowWorkspaceTabs(fieldset, { topOf: (el) =>
      Math.min(el.getBoundingClientRect().top, el.querySelector(".close").getBoundingClientRect().top) });
    vi.advanceTimersToNextFrame();
    expect(sidebar.scrollTop).toBe(442);
  });

  it("stops placing once cancelled", () => {
    vi.useFakeTimers();
    const { sidebar, fieldset } = setup();
    placeBelowWorkspaceTabs(fieldset)();
    vi.advanceTimersToNextFrame();
    expect(sidebar.scrollTop).toBe(0);
  });
});
