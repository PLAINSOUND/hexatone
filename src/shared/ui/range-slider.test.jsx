import { trackFocusOrigin } from "./canvas-keyboard-focus.js";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import CustomRangeSlider from "./range-slider.jsx";
import { dsfEnvelopeStep } from "../audio/dsf/controls.js";
import { ladderFor } from "../input/control-curves.js";

trackFocusOrigin();
afterEach(cleanup);
it("snaps envelope times to progressively coarser steps and crosses keyboard boundaries", () => {
  const input = vi.fn();
  const { rerender } = render(<CustomRangeSlider min={0} max={4000} step={dsfEnvelopeStep}
    value={100} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 4000 });
  pointer(slider, "pointerdown", 99);
  expect(input).toHaveBeenLastCalledWith(99);
  for (const [raw, expected] of [[103, 105], [497, 495], [537, 540], [1233, 1240], [4000, 4000]]) {
    pointer(slider, "pointermove", raw);
    expect(input).toHaveBeenLastCalledWith(expected);
  }
  pointer(slider, "pointerup", 100);
  expect(document.activeElement).toBe(slider);
  for (const [key, expected] of [["Home", 0], ["End", 4000]]) {
    expect(fireEvent.keyDown(document.activeElement, { key })).toBe(false);
    expect(input).toHaveBeenLastCalledWith(expected);
  }
  fireEvent.keyDown(document.activeElement, { key: "ArrowRight" });
  expect(input).toHaveBeenLastCalledWith(105);
  fireEvent.keyDown(slider, { key: "ArrowLeft" });
  expect(input).toHaveBeenLastCalledWith(99);
  rerender(<CustomRangeSlider min={0} max={4000} step={dsfEnvelopeStep}
    value={500} onInputValue={input} />);
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(input).toHaveBeenLastCalledWith(510);
  fireEvent.keyDown(slider, { key: "ArrowLeft" });
  expect(input).toHaveBeenLastCalledWith(495);
    fireEvent.keyDown(slider, { key: "Escape", shiftKey: true });
    expect(document.activeElement).toBe(slider);
    fireEvent.keyDown(slider, { key: "Escape" });
    expect(document.activeElement).not.toBe(slider);
});
it.each([2000, 4000])("uses matching linear short-time travel with a %i ms maximum", max => {
  const input = vi.fn();
  render(<CustomRangeSlider ariaLabel="envelope" min={0} max={max} step={1}
    knee={{ value: 100, position: 0.4 }} value={100} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  expect(slider.querySelector(".settings-range-slider__thumb").style.left).toBe("40%");
  pointer(slider, "pointerdown", 0);
  expect(input).toHaveBeenLastCalledWith(0);
  pointer(slider, "pointermove", 4);
  expect(input).toHaveBeenLastCalledWith(1);
  pointer(slider, "pointermove", 200);
  expect(input).toHaveBeenLastCalledWith(50);
  pointer(slider, "pointermove", 400);
  expect(input).toHaveBeenLastCalledWith(100);
  pointer(slider, "pointermove", 700);
  expect(input).toHaveBeenLastCalledWith((100 + max) / 2);
  pointer(slider, "pointerup", 1000);
  expect(input).toHaveBeenLastCalledWith(max);
});
it("gives short envelope times more mouse travel while retaining endpoints and unit keyboard steps", () => {
  const input = vi.fn();
  render(<CustomRangeSlider ariaLabel="attack" min={0} max={2000} step={1}
    exponent={3} value={250} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  expect(slider.querySelector(".settings-range-slider__thumb").style.left).toBe("50%");
  pointer(slider, "pointerdown", 100);
  expect(input).toHaveBeenLastCalledWith(2);
  pointer(slider, "pointermove", 500);
  expect(input).toHaveBeenLastCalledWith(250);
  pointer(slider, "pointermove", 0);
  expect(input).toHaveBeenLastCalledWith(0);
  pointer(slider, "pointerup", 1000);
  expect(input).toHaveBeenLastCalledWith(2000);
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(input).toHaveBeenLastCalledWith(251);
});

it("maps partial counts smoothly without losing integer resolution", () => {
  const input = vi.fn();
  render(<CustomRangeSlider ariaLabel="partials" min={1} max={1024} step={1}
    exponent={2} value={1} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  pointer(slider, "pointerdown", 250);
  expect(input).toHaveBeenLastCalledWith(65);
  pointer(slider, "pointerup", 1000);
  expect(input).toHaveBeenLastCalledWith(1024);
});
it("maps logarithmic travel by frequency while keeping the default snap local", () => {
  const input = vi.fn();
  render(<CustomRangeSlider ariaLabel="frequency" min={20} max={20000} step={1}
    value={1000} defaultValue={1000} logarithmic onInputValue={input} />);
  const slider = screen.getByRole("slider", { name: "frequency" });
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  const expectedPosition = 100 * Math.log(1000 / 20) / Math.log(20000 / 20);
  expect(parseFloat(slider.querySelector(".settings-range-slider__thumb").style.left)).toBeCloseTo(expectedPosition, 10);
  pointer(slider, "pointerdown", 500);
  expect(input.mock.lastCall[0]).toBeLessThan(1000);
  pointer(slider, "pointerup", 1000);
  expect(input).toHaveBeenLastCalledWith(20000);
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(input).toHaveBeenLastCalledWith(1001);
});
function pointer(slider, type, clientX, options = {}) {
  const event = new MouseEvent(type.replace("pointer", "Pointer").replace(/(down|move|up)$/, part => part[0].toUpperCase() + part.slice(1)), { bubbles: true, clientX, ...options });
  Object.defineProperty(event, "pointerId", { value: 1 });
  Object.defineProperty(event, "pointerType", { value: options.pointerType ?? "mouse" });
  fireEvent(slider, event);
}
it("sticks to an off-center default until pulled outside its release zone", () => {
  const input = vi.fn();
  render(<CustomRangeSlider ariaLabel="test" min={0} max={1} step={1 / 127}
    value={0.2} defaultValue={0.2} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  expect(slider.getAttribute("aria-valuenow")).toBe("0.2");
  pointer(slider, "pointerdown", 205);
  expect(input).toHaveBeenLastCalledWith(0.2);
  pointer(slider, "pointermove", 220);
  expect(input).toHaveBeenLastCalledWith(0.2);
  pointer(slider, "pointermove", 240);
  expect(input.mock.calls.at(-1)[0]).toBeGreaterThan(0.2);
  pointer(slider, "pointermove", 200);
  expect(input).toHaveBeenLastCalledWith(0.2);
  pointer(slider, "pointerup", 200);
  expect(input).toHaveBeenLastCalledWith(0.2);
});

it("retains full travel and precise keyboard steps", () => {
  const input = vi.fn();
  render(<CustomRangeSlider ariaLabel="test" min={0} max={127} step={1}
    value={64} defaultValue={64} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 127 });
  pointer(slider, "pointerdown", 0);
  expect(input).toHaveBeenLastCalledWith(0);
  pointer(slider, "pointerup", 127);
  expect(input).toHaveBeenLastCalledWith(127);
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(input).toHaveBeenLastCalledWith(65);
});
it.each([2000, 4000])("gives medium envelope times more travel with a %i ms maximum", max => {
  const input = vi.fn();
  const middle = 100 + (max - 100) / 4;
  render(<CustomRangeSlider min={0} max={max} step={1} value={middle}
    knee={{ value: 100, position: .4, exponent: 2 }} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  expect(parseFloat(slider.querySelector(".settings-range-slider__thumb").style.left)).toBeCloseTo(70, 10);
  pointer(slider, "pointerdown", 200);
  expect(input).toHaveBeenLastCalledWith(50);
  pointer(slider, "pointermove", 400);
  expect(input).toHaveBeenLastCalledWith(100);
  pointer(slider, "pointermove", 700);
  expect(input).toHaveBeenLastCalledWith(middle);
  pointer(slider, "pointerup", 1000);
  expect(input).toHaveBeenLastCalledWith(max);
});
it("supports tenfold fine dragging without jumps when Shift changes or the pointer is released", () => {
  const input = vi.fn(), commit = vi.fn();
  render(<CustomRangeSlider min={0} max={1000} step={1} value={200} fineDrag
    onInputValue={input} onCommitValue={commit} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  pointer(slider, "pointerdown", 800, { shiftKey: true });
  expect(input).toHaveBeenLastCalledWith(200);
  pointer(slider, "pointermove", 900, { shiftKey: true });
  expect(input).toHaveBeenLastCalledWith(210);
  pointer(slider, "pointermove", 900);
  expect(input).toHaveBeenLastCalledWith(210);
  pointer(slider, "pointermove", 910);
  expect(input).toHaveBeenLastCalledWith(220);
  pointer(slider, "pointerup", 910, { shiftKey: true });
  expect(commit).toHaveBeenLastCalledWith(220);
  pointer(slider, "pointerdown", 500);
  expect(input).toHaveBeenLastCalledWith(500);
  pointer(slider, "pointermove", 510, { shiftKey: true });
  expect(input).toHaveBeenLastCalledWith(501);
  pointer(slider, "pointerup", 510);
  expect(commit).toHaveBeenLastCalledWith(501);
});

it("snaps master volume near unity and commits exactly zero on double-click", () => {
  const input = vi.fn(), commit = vi.fn();
  render(<CustomRangeSlider min={-48.1} max={12} step={0.1} coarseStep={1} fineDrag
    value={-12} defaultValue={0} onInputValue={input} onCommitValue={commit} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 601 });
  pointer(slider, "pointerdown", 484);
  expect(input).toHaveBeenLastCalledWith(0);
  pointer(slider, "pointerup", 601);
  expect(commit).toHaveBeenLastCalledWith(12);
  pointer(slider, "pointerdown", 330);
  expect(Number.isInteger(Number(input.mock.lastCall[0].toFixed(8)))).toBe(true);
  pointer(slider, "pointerup", 330);
  pointer(slider, "pointerdown", 330, { shiftKey: true });
  pointer(slider, "pointermove", 340, { shiftKey: true });
  expect(input.mock.lastCall[0]).toBeCloseTo(-11.9);
  pointer(slider, "pointerup", 340, { shiftKey: true });
  fireEvent.dblClick(slider);
  expect(input).toHaveBeenLastCalledWith(0);
  expect(commit).toHaveBeenLastCalledWith(0);
});

it.each([1, -1])("adjusts touch sensitivity in either direction (%i) without jumping", direction => {
  const input = vi.fn(), commit = vi.fn();
  render(<CustomRangeSlider min={0} max={1000} step={1} value={500} defaultValue={500}
    onInputValue={input} onCommitValue={commit} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  const touch = (type, x, distance) => pointer(slider, type, x,
    { pointerType: "touch", clientY: 200 + direction * distance });
  touch("pointerdown", 506, 0);
  touch("pointermove", 506, 120);
  expect(input).not.toHaveBeenCalled();
  expect(slider.dataset.precision).toBe("×0.1");
  touch("pointermove", 536, 120);
  expect(input).toHaveBeenLastCalledWith(503);
  touch("pointermove", 586, 180);
  expect(input).toHaveBeenLastCalledWith(504);
  touch("pointermove", 586, 0);
  expect(input).toHaveBeenCalledTimes(2);
  touch("pointermove", 596, 0);
  expect(input).toHaveBeenLastCalledWith(514);
  touch("pointerup", 600, 0);
  expect(commit).toHaveBeenCalledWith(514);
  expect(slider.dataset.precision).toBeUndefined();
});

it("keeps track taps and allows fractional touch edits on a coarse fader", () => {
  const input = vi.fn(), commit = vi.fn();
  render(<CustomRangeSlider min={0} max={100} step={1} fineStep={0.1} value={50}
    onInputValue={input} onCommitValue={commit} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 100 });
  pointer(slider, "pointerdown", 80, { pointerType: "touch", clientY: 200 });
  expect(input).toHaveBeenLastCalledWith(80);
  pointer(slider, "pointermove", 77, { pointerType: "touch", clientY: 80 });
  pointer(slider, "pointerup", 77, { pointerType: "touch", clientY: 200 });
  expect(commit.mock.lastCall[0]).toBeCloseTo(79.7);
});

it("continues from a grabbed sticky thumb and keeps the last value on capture loss", () => {
  const input = vi.fn(), commit = vi.fn();
  render(<CustomRangeSlider min={0} max={100} step={0.1} value={25} defaultValue={0}
    onInputValue={input} onCommitValue={commit} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 100 });
  pointer(slider, "pointerdown", 25, { pointerType: "touch" });
  pointer(slider, "pointermove", 26, { pointerType: "touch" });
  expect(input.mock.lastCall[0]).toBeCloseTo(26);
  const event = new MouseEvent("LostPointerCapture", { bubbles: true });
  Object.defineProperty(event, "pointerId", { value: 1 });
  fireEvent(slider, event);
  expect(commit).toHaveBeenCalledTimes(1);
  pointer(slider, "pointerup", 0);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(commit.mock.lastCall[0]).toBeCloseTo(26);
});

it("follows a target's knob ladder: the same travel, round values and arrow steps", () => {
  const input = vi.fn();
  const ladder = ladderFor("sample_release_ms", 0, 4000);
  render(<CustomRangeSlider min={0} max={4000} step={1} fineStep={1} ladder={ladder}
    value={140} onInputValue={input} />);
  const slider = screen.getByRole("slider");
  slider.getBoundingClientRect = () => ({ left: 0, width: 127 });
  // Pixel n is knob step n: 61 → 140 ms, 77 → 300 ms; between steps a drag lands on the nearest one.
  pointer(slider, "pointerdown", 61);
  expect(input).toHaveBeenLastCalledWith(140);
  for (const [x, expected] of [[77, 300], [77.3, 300], [93, 700], [123, 3000]]) {
    pointer(slider, "pointermove", x);
    expect(input).toHaveBeenLastCalledWith(expected);
  }
  pointer(slider, "pointerup", 123);
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(input).toHaveBeenLastCalledWith(150);
  fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true });
  expect(input).toHaveBeenLastCalledWith(141);
});
