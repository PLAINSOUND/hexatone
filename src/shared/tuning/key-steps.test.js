import { describe, expect, it } from "vitest";
import { extendedGcd, keyStepNear } from "./key-steps.js";

describe("key steps", () => {
  it("extendedGcd gives the gcd and its coefficients", () => {
    for (const [a, b] of [[9, 5], [10, 5], [-4, 6], [0, 7], [7, 0], [12, -18]]) {
      const { gcd, x, y } = extendedGcd(a, b);
      expect(gcd).toBeGreaterThanOrEqual(0);
      expect(a * x + b * y).toBe(gcd);
    }
  });

  it("keyStepNear finds the key step of a size nearest a given one", () => {
    expect(keyStepNear(-38, 9, 5, { x: -2, y: -4 })).toEqual({ x: -2, y: -4 });
    expect(keyStepNear(-38, 10, 5, { x: -2, y: -4 })).toBeNull();
    const step = keyStepNear(-38, 11, 5, { x: -2, y: -4 });
    expect(step.x * 11 + step.y * 5).toBe(-38);
    // The nearest of the steps of that size: the next ones differ by (5, −11).
    for (const k of [-1, 1]) {
      expect(Math.hypot(step.x + 2, step.y + 4)).toBeLessThanOrEqual(Math.hypot(step.x + 5 * k + 2, step.y - 11 * k + 4));
    }
    expect(keyStepNear(3, 2, 4)).toBeNull();
    expect(keyStepNear(3, 0, 0)).toBeNull();
    // Far from the stored step, still exact and nearest.
    const far = keyStepNear(7, 9, 5, { x: 400, y: -700 });
    expect(far.x * 9 + far.y * 5).toBe(7);
    expect(Math.hypot(far.x - 400, far.y + 700)).toBeLessThan(Math.hypot(9, 5));
  });
});
