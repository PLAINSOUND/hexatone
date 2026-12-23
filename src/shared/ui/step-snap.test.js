import { expect, it } from "vitest";
import { snapToStep } from "./step-snap.js";

it("snaps to the step without binary rounding noise", () => {
  expect(snapToStep(0.58, 0, 0.1)).toBe(0.6);
  expect(snapToStep(1.83, 0, 0.1)).toBe(1.8);
  expect(snapToStep(0.2031, 0, 0.001)).toBe(0.203);
  expect(snapToStep(0.33, 0, 0.01)).toBe(0.33);
  expect(snapToStep(-0.07, -0.5, 0.01)).toBe(-0.07);
  expect(snapToStep(12.4, 0, value => value <= 100 ? 1 : 5)).toBe(12);
  expect(snapToStep(7, 0.5, 2)).toBe(6.5);
});

it("leaves derived steps that are no short decimal unrounded", () => {
  const step = 1 / 12;
  expect(snapToStep(0.5, 0, step)).toBe(6 * step);
  expect(snapToStep(0.3, 0, 0)).toBe(0.3);
});
