// Key steps on the hex grid: a key x right steps and y down-right steps away
// is x·rSteps + y·drSteps scale steps away.

/** a·x + b·y = gcd ≥ 0. */
export function extendedGcd(a, b) {
  let oldR = Math.trunc(a);
  let r = Math.trunc(b);
  let oldS = 1;
  let s = 0;
  let oldT = 0;
  let t = 1;

  while (r !== 0) {
    const q = Math.trunc(oldR / r);
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
    [oldT, t] = [t, oldT - q * t];
  }

  if (oldR < 0) {
    oldR = -oldR;
    oldS = -oldS;
    oldT = -oldT;
  }

  return { gcd: oldR, x: oldS, y: oldT };
}

/**
 * The key step { x, y } with x·rSteps + y·drSteps = steps nearest `near`
 * ({ x, y }), the shorter one on a tie; null if the layout has none.
 */
export function keyStepNear(steps, rSteps, drSteps, near = { x: 0, y: 0 }) {
  const r = Math.trunc(rSteps);
  const dr = Math.trunc(drSteps);
  const { gcd, x, y } = extendedGcd(r, dr);
  if (!Number.isInteger(steps) || gcd === 0 || steps % gcd !== 0) return null;
  // Every solution: (x0, y0) + k·(dr, −r)/gcd.
  const x0 = x * (steps / gcd);
  const y0 = y * (steps / gcd);
  const dx = dr / gcd;
  const dy = -r / gcd;
  const k = ((near.x - x0) * dx + (near.y - y0) * dy) / (dx * dx + dy * dy);
  let best = null;
  for (const kk of [Math.floor(k) - 1, Math.floor(k), Math.ceil(k), Math.ceil(k) + 1]) {
    const point = { x: x0 + kk * dx, y: y0 + kk * dy };
    const distance = Math.hypot(point.x - near.x, point.y - near.y);
    const length = Math.hypot(point.x, point.y);
    if (!best || distance < best.distance - 1e-9 || (Math.abs(distance - best.distance) <= 1e-9 && length < best.length)) {
      best = { ...point, distance, length };
    }
  }
  return { x: best.x + 0, y: best.y + 0 };
}
