import { expect, it } from "vitest";
import { normalizeDsfControls } from "./controls.js";
import { DSF_RESPONSE_PROFILE, DSF_MODULATION_ROUTES, compileDsfModulation,
  velocityCurve, gentleVelocityCurve, velocityMultiplier, relativeTimbreOffset,
  expressionYTimbre } from "./modulation.js";

it.each([0, .25, .5, 1])("preserves the musical response curves at amount %f", amount => {
  const c = compileDsfModulation(normalizeDsfControls({ velocityToVolume: amount,
    velocityToTimbre: amount, velocityToAttack: amount, releaseVelocityToRelease: amount }));
  for (let velocity = 0; velocity <= 127; velocity++) {
    const offset = (velocity - 64) / (velocity < 64 ? 64 : 63);
    const curve = offset ** 3;
    expect(velocityMultiplier(c.volume, velocityCurve(velocity)))
      .toBeCloseTo(1 + amount * curve * (curve < 0 ? .75 : 3), 14);
    const time = 1 - amount * curve * (curve < 0 ? 3 : .75);
    expect(velocityMultiplier(c.attack, velocityCurve(velocity))).toBeCloseTo(time, 14);
    expect(velocityMultiplier(c.release, velocityCurve(velocity))).toBeCloseTo(time, 14);
    expect(c.timbreDepth * gentleVelocityCurve(velocity, c.timbreLinearWeight))
      .toBeCloseTo(.25 * amount * offset * (.5 + .5 * Math.abs(offset)), 14);
  }
});

it("keeps disabled routes neutral while other sources remain active", () => {
  const c = compileDsfModulation(normalizeDsfControls({ velocityToVolume: 0,
    velocityToTimbre: 0, velocityToAttack: 0, releaseVelocityToRelease: 0,
    pressureToVolume: false, pressureToTimbre: false, expressionY: false }));
  for (const velocity of [0, 64, 127]) {
    expect(velocityMultiplier(c.volume, velocityCurve(velocity))).toBe(1);
    expect(velocityMultiplier(c.attack, velocityCurve(velocity))).toBe(1);
    expect(velocityMultiplier(c.release, velocityCurve(velocity))).toBe(1);
    expect(c.timbreDepth * gentleVelocityCurve(velocity)).toBeCloseTo(0, 14);
  }
  for (const value of [0, .04, .3, .5, 1]) {
    expect(expressionYTimbre(c, value)).toBeCloseTo(0, 14);
  }
});

it("maps Expression Y across its full range", () => {
  const c = compileDsfModulation(normalizeDsfControls({ pressureToVolume: 1, pressureToTimbre: 1, expressionY: 1 }));
  for (let i = 0; i <= 100; i++) {
    const p = i / 100;
    expect(expressionYTimbre(c, p)).toBeCloseTo((p - 64 / 127) * (p < 64 / 127 ? -.75 / (64 / 127) : 0), 14);
  }
});

it("keeps relative envelope offsets within the base timbre's available range", () => {
  for (const base of [0, .25, .5, 1]) {
    expect(base + relativeTimbreOffset(base, -1)).toBe(0);
    expect(base + relativeTimbreOffset(base, 0)).toBe(base);
    expect(base + relativeTimbreOffset(base, 1)).toBe(1);
  }
});
it.each([0, .25, .5, 1])("scales Expression Y at amount %f", amount => {
  const c = compileDsfModulation(normalizeDsfControls({ pressureToVolume: amount, pressureToTimbre: amount, expressionY: amount }));
  expect(expressionYTimbre(c, 0)).toBeCloseTo(.75 * amount, 14);
  expect(expressionYTimbre(c, 64 / 127)).toBe(0);
  expect(expressionYTimbre(c, 1)).toBe(0);
});

it("allows a different response profile without changing source or renderer code", () => {
  const profile = { ...DSF_RESPONSE_PROFILE, velocityToVolume: { low: .5, high: 2 },
    velocityToTimbre: { depth: .1, linearWeight: 1 }, velocityToAttack: { low: 2, high: .5 } };
  const c = compileDsfModulation(normalizeDsfControls({ velocityToVolume: 1, velocityToTimbre: 1, velocityToAttack: 1 }), profile);
  expect(velocityMultiplier(c.volume, velocityCurve(0))).toBe(.5);
  expect(velocityMultiplier(c.volume, velocityCurve(127))).toBe(2);
  expect(velocityMultiplier(c.attack, velocityCurve(0))).toBe(2);
  expect(velocityMultiplier(c.attack, velocityCurve(127))).toBe(.5);
  expect(c.timbreDepth * gentleVelocityCurve(32, c.timbreLinearWeight)).toBe(-.05);
  expect(DSF_RESPONSE_PROFILE.velocityToVolume.high).toBe(4);
});

it("identifies each route's source, destinations, operation and update timing", () => {
  for (const route of DSF_MODULATION_ROUTES) {
    expect(route.source).toBeTruthy();
    expect(route.destinations.length).toBeGreaterThan(0);
    expect(["add", "multiply"]).toContain(route.operation);
    expect(route.curve).toBeTruthy();
    expect(route.timing).toBeTruthy();
  }
  expect(DSF_MODULATION_ROUTES.find(route => route.control === "velocityToAttack").destinations)
    .toEqual(["volumeAttack", "timbreAttack"]);
});
