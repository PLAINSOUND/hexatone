import { expect, it } from "vitest";
import { createBindingRouter } from "./keybinding-router.js";

it.each(["pitch", "speed"])("picks up transport %s at the current software position", parameter => {
  const pitch = parameter === "pitch";
  const max = pitch ? 1200 : 1;
  const source = { type: "CC", channel: 1, number: 28 };
  const target = { id: "transport:" + parameter, min: -max, max, step: pitch ? 1 : 0.001 };
  let current = 0;
  const router = createBindingRouter((_, value) => { current = value; }, () => current);
  router.index([{ source, target, low: -max, high: max, mode: "linear" }]);
  const turn = tick => router.input(source, tick / 127);
  turn(15); turn(63);
  expect(current).toBe(0);
  turn(64); turn(65);
  expect(current).toBeCloseTo(pitch ? 1 : 0.016, 3);
  turn(127);
  expect(current).toBe(max);
  router.setFine(true);
  turn(126);
  expect(current).toBeCloseTo(pitch ? 1199 : 0.999, 9);
  router.setFine(false);
  turn(125);
  const resumed = current;
  expect(resumed).toBeLessThan(pitch ? 1199 : 0.999);
  turn(124);
  expect(current).toBeLessThan(resumed);
  current = 0;
  turn(123);
  expect(current).toBe(0);
});

it.each(["linear", "reverse"])("blends back to the %s speed curve and reaches both endpoints", mode => {
  const sign = mode === "linear" ? 1 : -1;
  const source = { type: "CC", number: 20 };
  const target = { id: "transport:speed", min: -1, max: 1, step: 0.001 };
  let current = 0;
  const router = createBindingRouter((_, v) => { current = v; }, () => current);
  router.index([{ source, target, low: -1, high: 1, mode }]);
  const turn = tick => router.input(source, tick / 127);
  turn(64);
  router.setFine(true);
  turn(96);
  const anchor = current;
  router.setFine(false);
  turn(96);
  expect(current).toBe(anchor);
  turn(95);
  expect((anchor - current) * sign).toBeGreaterThan(0);
  expect(Math.abs(current - anchor)).toBeLessThan(0.03);
  turn(97);
  turn(127);
  expect(current).toBe(sign);
  turn(64);
  expect(current).toBe(0);
  turn(0);
  expect(current).toBe(-sign);
});

it.each(["pitch", "speed"])("recaptures neutral during a %s handoff from either side", parameter => {
  const max = parameter === "pitch" ? 1200 : 1;
  const source = { type: "CC", number: 20 };
  const target = { id: "transport:" + parameter, min: -max, max, step: max === 1 ? 0.001 : 1 };
  for (const crossing of [0, 1]) for (const direction of [-1, 1]) {
    let current = 0;
    const router = createBindingRouter((_, v) => { current = v; }, () => current);
    router.index([{ source, target, low: -max, high: max, mode: "linear" }]);
    const turn = tick => router.input(source, tick / 127);
    turn(64);
    turn(64 + direction * 45);
    router.setFine(true);
    turn(64 + direction * 4);
    router.setFine(false);
    turn(64 + direction * 3);
    turn(64 - direction * crossing);
    expect(current).toBe(0);
    turn(64 - direction * 5);
    expect(current * direction).toBeLessThan(0);
  }
});
