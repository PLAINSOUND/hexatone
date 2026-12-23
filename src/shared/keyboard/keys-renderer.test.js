import { describe, expect, it, vi } from "vitest";
import {
  drawColorPreviewDegrees,
  fitHexLabelScale,
  scheduleColorPreviewRedraw,
  scheduleGridRedraw,
  recheckDeferredGridRedraw,
} from "./keys-renderer.js";

describe("fitHexLabelScale", () => {
  it("shrinks long labels to fit the hex width", () => {
    const context = {
      measureText(text) {
        return { width: text.length * 20 };
      },
    };

    const shortScale = fitHexLabelScale(context, "A", 46);
    const longScale = fitHexLabelScale(context, "A+37", 46);

    expect(shortScale).toBe(1);
    expect(longScale).toBeLessThan(1);
    expect(longScale).toBeGreaterThan(0);
  });

  it("uses actual bounding boxes when glyph clusters underreport width", () => {
    const context = {
      measureText() {
        return {
          width: 24,
          actualBoundingBoxLeft: 28,
          actualBoundingBoxRight: 32,
        };
      },
    };

    const scale = fitHexLabelScale(context, "A+37", 46);

    expect(scale).toBeLessThan(1);
    expect(scale).toBeCloseTo((46 * 1.12) / 60, 5);
  });
});

describe("scheduleGridRedraw", () => {
  it("waits for silence without polling, then redraws after the last release", () => {
    vi.useFakeTimers();
    try {
      let sounding = true;
      const ctx = {
        _gridRedrawRaf: null,
        _gridRedrawTimer: null,
        _lastSoundActivityTime: performance.now(),
        drawGrid: vi.fn(),
        _hasSoundingNotes: () => sounding,
        _isSoundInteractionIdle(quietMs) {
          return !sounding && performance.now() - this._lastSoundActivityTime >= quietMs;
        },
      };
      const timers = vi.spyOn(globalThis, "setTimeout");
      scheduleGridRedraw.call(ctx);
      vi.advanceTimersByTime(900);
      expect(ctx.drawGrid).not.toHaveBeenCalled();
      // The start and one slow fallback timer, not a 25 ms poll.
      expect(timers.mock.calls.length).toBeLessThanOrEqual(2);
      timers.mockRestore();

      // The last note is released: redraw once the quiet period has passed.
      sounding = false;
      ctx._lastSoundActivityTime = performance.now();
      recheckDeferredGridRedraw.call(ctx);
      vi.advanceTimersByTime(170);
      expect(ctx.drawGrid).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10);
      expect(ctx.drawGrid).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("redraws on the fallback timer when voices end without a note-off", () => {
    vi.useFakeTimers();
    try {
      let sounding = true;
      const ctx = {
        _gridRedrawRaf: null,
        _gridRedrawTimer: null,
        _lastSoundActivityTime: performance.now(),
        drawGrid: vi.fn(),
        _hasSoundingNotes: () => sounding,
        _isSoundInteractionIdle(quietMs) {
          return !sounding && performance.now() - this._lastSoundActivityTime >= quietMs;
        },
      };
      scheduleGridRedraw.call(ctx);
      vi.advanceTimersByTime(10);
      sounding = false;
      vi.advanceTimersByTime(1000);
      expect(ctx.drawGrid).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("scheduleColorPreviewRedraw", () => {
  it("collapses rapid preview requests to one draw on the next frame", () => {
    let drawFrame;
    const requestAnimationFrame = vi.fn((callback) => {
      drawFrame = callback;
      return 17;
    });
    vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
    const ctx = {
      _gridRedrawRaf: null,
      _staticGridValid: true,
      drawGrid: vi.fn(),
    };

    scheduleColorPreviewRedraw.call(ctx);
    scheduleColorPreviewRedraw.call(ctx);

    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(ctx._staticGridValid).toBe(false);
    expect(ctx.drawGrid).not.toHaveBeenCalled();

    drawFrame();

    expect(ctx._gridRedrawRaf).toBeNull();
    expect(ctx.drawGrid).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("passes accumulated manual degree changes to the partial redraw path", () => {
    let drawFrame;
    vi.stubGlobal("requestAnimationFrame", (callback) => {
      drawFrame = callback;
      return 18;
    });
    const ctx = {
      _gridRedrawRaf: null,
      _staticGridValid: true,
      drawGrid: vi.fn(),
      drawColorPreviewDegrees: vi.fn(),
    };

    scheduleColorPreviewRedraw.call(ctx, 2);
    scheduleColorPreviewRedraw.call(ctx, 5);
    drawFrame();

    expect(ctx.drawColorPreviewDegrees).toHaveBeenCalledWith([2, 5]);
    expect(ctx.drawGrid).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("drawColorPreviewDegrees", () => {
  it("repaints only visible hexes belonging to changed degrees", () => {
    const degreeByX = new Map([
      [0, 1],
      [1, 2],
      [2, 1],
    ]);
    const ctx = {
      _staticGridValid: true,
      _staticGridContext: {},
      _staticGridCanvas: {},
      _visibleGridCoords: [{ x: 0 }, { x: 1 }, { x: 2 }],
      hexCoordsToCents: ({ x }) => [0, degreeByX.get(x)],
      _drawStaticHex: vi.fn(),
      _copyStaticGridToMain: vi.fn(() => true),
      _redrawSoundingHexes: vi.fn(),
      drawGrid: vi.fn(),
    };

    drawColorPreviewDegrees.call(ctx, [1]);

    expect(ctx._drawStaticHex).toHaveBeenCalledTimes(2);
    expect(ctx._drawStaticHex.mock.calls.map(([coords]) => coords.x)).toEqual([0, 2]);
    expect(ctx._copyStaticGridToMain).toHaveBeenCalledTimes(1);
    expect(ctx._redrawSoundingHexes).toHaveBeenCalledTimes(1);
    expect(ctx.drawGrid).not.toHaveBeenCalled();
  });

  it("finds a degree's keys without rescanning the grid, until the frame changes", () => {
    let frame = { id: "a", transpositionSteps: 0 };
    const hexCoordsToCents = vi.fn(({ x }) => [0, (x + (frame.transpositionSteps ?? 0)) % 3]);
    const ctx = {
      _staticGridValid: true,
      _staticGridContext: {},
      _staticGridCanvas: {},
      _visibleGridCoords: [{ x: 0 }, { x: 1 }, { x: 2 }, { x: 3 }],
      tuning: { scale: [0, 100, 200] },
      _activeFrame: () => frame,
      hexCoordsToCents,
      _drawStaticHex: vi.fn(),
      _copyStaticGridToMain: () => true,
      _redrawSoundingHexes: () => {},
      drawGrid: vi.fn(),
    };
    drawColorPreviewDegrees.call(ctx, [0]);
    drawColorPreviewDegrees.call(ctx, [1]);
    expect(hexCoordsToCents).toHaveBeenCalledTimes(4);
    expect(ctx._drawStaticHex.mock.calls.map(([c]) => c.x)).toEqual([0, 3, 1]);

    frame = { id: "b", transpositionSteps: 1 };
    ctx._drawStaticHex.mockClear();
    drawColorPreviewDegrees.call(ctx, [1]);
    expect(hexCoordsToCents).toHaveBeenCalledTimes(8);
    expect(ctx._drawStaticHex.mock.calls.map(([c]) => c.x)).toEqual([0, 3]);
  });
});

it("reuses label measurements but invalidates them for font or hex-size changes", () => {
  const context = { font: "20px serif", measureText: vi.fn(() => ({ width: 80 })) };
  fitHexLabelScale(context, "A+37", 46);
  fitHexLabelScale(context, "A+37", 46);
  expect(context.measureText).toHaveBeenCalledTimes(1);
  context.font = "24px serif";
  fitHexLabelScale(context, "A+37", 46);
  fitHexLabelScale(context, "A+37", 50);
  expect(context.measureText).toHaveBeenCalledTimes(3);
});
