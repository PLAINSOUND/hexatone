import { expect, it } from "vitest";
import { normalizeDsfControls } from "./controls.js";
import { DSF_RESPONSE_PROFILE, DSF_MODULATION_ROUTES, compileDsfModulation,
  velocityCurve, tangentVelocityCurve, gentleVelocityCurve, velocityMultiplier,
  velocityAttackMultiplier, velocityReleaseMultiplier, relativeTimbreOffset,
  expressionYTimbre, pressureVolumeBoostDb, pressureVolumeCurve, pressureVolumeMultiplier,
  pressureVolumeEnvelope, pressureVolumeCurveExponent, pressureTimbreDepth, pressureTimbreOffset, timbreTiltOffset } from "./modulation.js";

it("distributes the timbre tilt more gradually over log frequency", () => {
  const pivot = Math.sqrt(20 * 20000);
  const oneOctave = timbreTiltOffset(pivot * 2, pivot, .5);
  const twoOctaves = timbreTiltOffset(pivot * 4, pivot, .5);
  expect(oneOctave).toBeCloseTo(.5 * Math.tanh(.5) / Math.tanh(Math.log2(20000 / pivot) * .5), 12);
  expect(twoOctaves).toBeGreaterThan(oneOctave);
  expect(twoOctaves).toBeLessThan(.5);
  expect(timbreTiltOffset(pivot, pivot, .5)).toBe(0);
});

it.each([0, .25, .5, 1])("preserves the musical response curves at amount %f", amount => {
  const c = compileDsfModulation(normalizeDsfControls({ velocityToVolume: amount,
    velocityToTimbre: amount, velocityToAttack: amount, releaseVelocityToRelease: amount }));
  for (let velocity = 0; velocity <= 127; velocity++) {
    const offset = (velocity - 64) / (velocity < 64 ? 64 : 63);
    const curve = offset ** 3;
    expect(velocityMultiplier(c.volume, velocityCurve(velocity)))
      .toBeCloseTo(1 + amount * curve * (curve < 0
        ? 1 - DSF_RESPONSE_PROFILE.velocityToVolume.low
        : DSF_RESPONSE_PROFILE.velocityToVolume.high - 1), 14);
    expect(velocityAttackMultiplier(c.attackFactor, tangentVelocityCurve(velocity)))
      .toBeCloseTo(DSF_RESPONSE_PROFILE.velocityToAttack.low ** (amount * -tangentVelocityCurve(velocity)), 14);
    expect(velocityReleaseMultiplier(c.releaseFactor, tangentVelocityCurve(velocity)))
      .toBeCloseTo(DSF_RESPONSE_PROFILE.releaseVelocityToRelease.low ** (amount * -tangentVelocityCurve(velocity)), 14);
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
    expect(velocityAttackMultiplier(c.attackFactor, tangentVelocityCurve(velocity))).toBe(1);
    expect(velocityReleaseMultiplier(c.releaseFactor, tangentVelocityCurve(velocity))).toBe(1);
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
    expect(expressionYTimbre(c, p)).toBeCloseTo(Math.max(0, p - 64 / 127) * .75 / (1 - 64 / 127), 14);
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
  expect(expressionYTimbre(c, 0)).toBe(0);
  expect(expressionYTimbre(c, 64 / 127)).toBe(0);
  expect(expressionYTimbre(c, 1)).toBeCloseTo(.75 * amount, 14);
});

it("allows a different response profile without changing source or renderer code", () => {
  const profile = { ...DSF_RESPONSE_PROFILE, velocityToVolume: { low: .5, high: 2 },
    velocityToTimbre: { depth: .1, linearWeight: 1 }, velocityToAttack: { low: 2, high: .5 },
    releaseVelocityToRelease: { low: 2, high: .5 } };
  const c = compileDsfModulation(normalizeDsfControls({ velocityToVolume: 1, velocityToTimbre: 1,
    velocityToAttack: 1, releaseVelocityToRelease: 1 }), profile);
  expect(velocityMultiplier(c.volume, velocityCurve(0))).toBe(.5);
  expect(velocityMultiplier(c.volume, velocityCurve(127))).toBe(2);
  expect(velocityAttackMultiplier(c.attackFactor, tangentVelocityCurve(0))).toBe(2);
  expect(velocityAttackMultiplier(c.attackFactor, tangentVelocityCurve(127))).toBe(.5);
  expect(velocityReleaseMultiplier(c.releaseFactor, tangentVelocityCurve(0))).toBe(2);
  expect(velocityReleaseMultiplier(c.releaseFactor, tangentVelocityCurve(127))).toBe(.5);
  expect(c.timbreDepth * gentleVelocityCurve(32, c.timbreLinearWeight)).toBe(-.05);
  expect(DSF_RESPONSE_PROFILE.velocityToVolume.high).toBeCloseTo(10 ** (12 / 20), 14);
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
  expect(DSF_MODULATION_ROUTES.find(route => route.control === "releaseVelocityToRelease")).toMatchObject({ curve: "tangent", timing: "note-off" });
  expect(DSF_MODULATION_ROUTES.find(route => route.control === "pressureToTimbre")).toMatchObject({ curve: "smoothstep", timing: "control" });
});

it("applies cubic pressure volume as a decibel boost with no change at zero", () => {
  expect(pressureVolumeBoostDb(0)).toBe(0);
  expect(pressureVolumeBoostDb(1)).toBe(6);
  expect(pressureVolumeBoostDb(2)).toBe(12);
  expect(pressureVolumeCurve(0)).toBe(0);
  expect(pressureVolumeCurve(.5)).toBe(.125);
  expect(pressureVolumeCurve(1)).toBe(1);
  expect(pressureVolumeMultiplier(2, 0)).toBe(1);
  expect(pressureVolumeMultiplier(2, .5)).toBeCloseTo(10 ** (1.5 / 20), 14);
  expect(pressureVolumeMultiplier(2, 1)).toBeCloseTo(10 ** (12 / 20), 14);
});

it("shapes the Pressure mode volume envelope around its linear midpoint", () => {
  expect(pressureVolumeEnvelope(0, 0)).toBe(0);
  expect(pressureVolumeEnvelope(1, 1)).toBe(1);
  expect(pressureVolumeEnvelope(.25, 0)).toBe(.0625);
  expect(pressureVolumeEnvelope(.25, .5)).toBe(.25);
  expect(pressureVolumeEnvelope(.25, 1)).toBe(.5);
  expect(pressureVolumeEnvelope(.75, 0)).toBe(.5625);
  expect(pressureVolumeEnvelope(.75, .5)).toBe(.75);
  expect(pressureVolumeEnvelope(.75, 1)).toBeCloseTo(Math.sqrt(.75), 14);
  expect(pressureVolumeCurveExponent(0)).toBe(2);
  expect(pressureVolumeCurveExponent(.5)).toBe(1);
  expect(pressureVolumeCurveExponent(1)).toBe(.5);
});

it("centers signed pressure timbre and reaches half a unit at either end", () => {
  expect(pressureTimbreDepth(0)).toBe(-.5);
  expect(pressureTimbreDepth(.5)).toBe(0);
  expect(pressureTimbreDepth(1)).toBe(.5);
  expect(pressureTimbreOffset(0, 1)).toBe(-.5);
  expect(pressureTimbreOffset(.5, 1)).toBe(0);
  expect(pressureTimbreOffset(1, 1)).toBe(.5);
  expect(pressureTimbreOffset(0, .5)).toBe(-.25);
  expect(pressureTimbreOffset(1, .5)).toBe(.25);
  expect(pressureTimbreOffset(1, 0)).toBe(0);
});
