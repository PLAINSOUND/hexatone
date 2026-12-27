// This module owns canvas projection and drawing for the hex grid.
// It converts lattice coords into screen geometry, maintains the visible-grid
// caches, and renders labels/highlights. It does not resolve controller input
// or harmonic modulation state beyond reading the already-derived live settings.

import { applyMatrixToPoint } from "./matrix.js";
import Point from "./point.js";
import {
  rgb,
  HSVtoRGB,
  HSVtoRGB2,
  nameToHex,
  hex2rgb,
  rgb2hsv,
  getContrastYIQ,
  getContrastYIQ_2,
  rgbToHex,
} from "./color_utils.js";
import { displayLabelForDegree } from "./keys-display-runtime.js";

let labelScaleCaches = new WeakMap();
if (typeof document !== "undefined") {
  document.fonts?.addEventListener?.("loadingdone", () => {
    labelScaleCaches = new WeakMap();
  });
}

export function fitHexLabelScale(context, name, hexSize) {
  const baseScale = (Number(hexSize) || 46) / 46;
  if (!name) return baseScale;
  const canCache =
    context &&
    typeof context.measureText === "function" &&
    (typeof document === "undefined" || document.fonts?.status !== "loading");
  let cache = canCache ? labelScaleCaches.get(context) : null;
  if (canCache && (!cache || cache.measureText !== context.measureText)) {
    cache = { measureText: context.measureText, values: new Map() };
    labelScaleCaches.set(context, cache);
  }
  const cacheKey = JSON.stringify([context?.font, context?.letterSpacing, name, hexSize]);
  if (cache?.values.has(cacheKey)) return cache.values.get(cacheKey);
  const metrics = context?.measureText?.(name);
  const measuredWidth = Math.max(
    metrics?.width ?? 0,
    Math.abs(metrics?.actualBoundingBoxLeft ?? 0) + Math.abs(metrics?.actualBoundingBoxRight ?? 0),
  );
  const measuredHeight =
    Math.abs(metrics?.actualBoundingBoxAscent ?? 0) +
    Math.abs(metrics?.actualBoundingBoxDescent ?? 0);
  if (!(measuredWidth > 0) && !(measuredHeight > 0)) return baseScale;
  const maxWidth = Math.max(12, (Number(hexSize) || 46) * 1.12);
  const maxHeight = Math.max(12, (Number(hexSize) || 46) * 1.18);
  const widthScale = measuredWidth > 0 ? maxWidth / measuredWidth : baseScale;
  const heightScale = measuredHeight > 0 ? maxHeight / measuredHeight : baseScale;
  const result = Math.min(baseScale, widthScale, heightScale);
  if (cache) {
    if (cache.values.size >= 512) cache.values.delete(cache.values.keys().next().value);
    cache.values.set(cacheKey, result);
  }
  return result;
}

const GRID_REDRAW_QUIET_MS = 175;
// Catches voices that end without a note-off passing through _markSoundActivity.
const GRID_REDRAW_FALLBACK_MS = 1000;

// A full redraw waits until nothing sounds and sound activity has been quiet
// for GRID_REDRAW_QUIET_MS. While waiting it does not poll: every note on or off
// re-arms the check for the end of the quiet period, so the redraw follows the
// last release; a slow fallback timer covers anything else.
function runDeferredGridRedraw(keys) {
  keys._gridRedrawTimer = null;
  if (keys._isSoundInteractionIdle(GRID_REDRAW_QUIET_MS)) {
    keys._gridRedrawWaiting = false;
    keys.drawGrid();
    return;
  }
  keys._gridRedrawWaiting = true;
  const sinceActivity = performance.now() - (keys._lastSoundActivityTime ?? 0);
  const wait = keys._hasSoundingNotes()
    ? GRID_REDRAW_FALLBACK_MS
    : Math.max(1, GRID_REDRAW_QUIET_MS - sinceActivity + 1);
  keys._gridRedrawTimer = setTimeout(() => runDeferredGridRedraw(keys), wait);
}

export function scheduleGridRedraw() {
  this._staticGridValid = false;
  if (this._gridRedrawRaf != null || this._gridRedrawTimer != null) return;
  this._gridRedrawTimer = setTimeout(() => runDeferredGridRedraw(this), 0);
}

export function recheckDeferredGridRedraw() {
  if (!this._gridRedrawWaiting || this._gridRedrawTimer == null) return;
  clearTimeout(this._gridRedrawTimer);
  this._gridRedrawTimer = setTimeout(
    () => runDeferredGridRedraw(this),
    GRID_REDRAW_QUIET_MS + 1,
  );
}

// Colour-picker previews are display-only and need to track the pointer even
// while notes are sounding. Collapse an arbitrary number of picker events to
// the latest settings value and patch the changed degrees at most once per frame.
export function scheduleColorPreviewRedraw(degreeIndex = null) {
  if (!this._pendingColorPreviewDegrees) this._pendingColorPreviewDegrees = new Set();
  if (Number.isInteger(degreeIndex) && !this._colorPreviewNeedsFullRedraw) {
    this._pendingColorPreviewDegrees.add(degreeIndex);
  } else {
    this._colorPreviewNeedsFullRedraw = true;
    this._pendingColorPreviewDegrees.clear();
    this._staticGridValid = false;
  }
  if (this._gridRedrawRaf != null) return;
  this._gridRedrawRaf = requestAnimationFrame(() => {
    this._gridRedrawRaf = null;
    const needsFullRedraw = !!this._colorPreviewNeedsFullRedraw;
    const degrees = [...this._pendingColorPreviewDegrees];
    this._colorPreviewNeedsFullRedraw = false;
    this._pendingColorPreviewDegrees.clear();
    if (needsFullRedraw || !this._staticGridValid || !degrees.length) {
      this.drawGrid();
      return;
    }
    this.drawColorPreviewDegrees(degrees);
  });
}

export function scheduleImmediateGridRedraw() {
  this._staticGridValid = false;
  this._gridRedrawWaiting = false;
  if (this._gridRedrawTimer != null) {
    clearTimeout(this._gridRedrawTimer);
    this._gridRedrawTimer = null;
  }
  if (this._gridRedrawTimer != null) return;
  this._gridRedrawTimer = setTimeout(() => {
    this._gridRedrawTimer = null;
    this.drawGrid();
  }, 0);
}

export function coordKey(coords) {
  return `${coords.x},${coords.y}`;
}

export function buildHexGeometry(hex) {
  const hexCenter = this.hexCoordsToScreen(hex);
  const hexSize = Number(this.settings.hexSize) || 0;
  const shadowSize = hexSize + 3;
  const x = [];
  const y = [];
  const x2 = [];
  const y2 = [];
  for (let i = 0; i < 6; i++) {
    const angle = ((2 * Math.PI) / 6) * (i + 0.5);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    x[i] = hexCenter.x + hexSize * cos;
    y[i] = hexCenter.y + hexSize * sin;
    x2[i] = hexCenter.x + shadowSize * cos;
    y2[i] = hexCenter.y + shadowSize * sin;
  }
  return { center: hexCenter, x, y, x2, y2 };
}

function cssViewportSize(keys) {
  return {
    width: keys.state.viewportWidth || keys.state.canvas.clientWidth || window.innerWidth,
    height: keys.state.viewportHeight || keys.state.canvas.clientHeight || window.innerHeight,
  };
}

export function rebuildVisibleGridGeometry() {
  this._snapshotHighlights?.invalidate();
  let max =
    this.state.centerpoint.x > this.state.centerpoint.y
      ? this.state.centerpoint.x / this.settings.hexSize
      : this.state.centerpoint.y / this.settings.hexSize;
  max = Math.floor(max);
  const ox = this.settings.centerHexOffset.x + (this.settings.runtime_display_offset_x ?? 0);
  const oy = this.settings.centerHexOffset.y + (this.settings.runtime_display_offset_y ?? 0);
  const coords = [];
  const fullyVisibleCoords = [];
  const geometry = new Map();
  const { width: canvasWidth, height: canvasHeight } = cssViewportSize(this);
  const isFullyVisible = (hexGeometry) => {
    for (let i = 0; i < 6; i++) {
      const point = this._transformCanvasPoint(hexGeometry.x[i], hexGeometry.y[i]);
      if (point.x < 0 || point.x > canvasWidth || point.y < 0 || point.y > canvasHeight)
        return false;
    }
    return true;
  };
  for (let r = -max + ox; r < max + ox; r++) {
    for (let dr = -max + oy; dr < max + oy; dr++) {
      const coord = new Point(r, dr);
      const hexGeometry = this._buildHexGeometry(coord);
      // Keep cached geometry available for input/controller lookups, but don't
      // paint hexes whose shadow bounds cannot intersect the visible canvas.
      const points = hexGeometry.x2.map((x, i) => this._transformCanvasPoint(x, hexGeometry.y2[i]));
      const intersectsViewport =
        points.some((point) => Number.isFinite(point.x)) &&
        Math.max(...points.map((point) => point.x)) >= -2 &&
        Math.min(...points.map((point) => point.x)) <= canvasWidth + 2 &&
        Math.max(...points.map((point) => point.y)) >= -2 &&
        Math.min(...points.map((point) => point.y)) <= canvasHeight + 2;
      if (intersectsViewport) coords.push(coord);
      geometry.set(this._coordKey(coord), hexGeometry);
      if (isFullyVisible(hexGeometry)) fullyVisibleCoords.push(coord);
    }
  }
  this._visibleGridCoords = coords;
  this._fullyVisibleGridCoords = fullyVisibleCoords;
  this._hexGeometryCache = geometry;
  this._staticGridValid = false;
}

export function resizeStaticGridCanvas(width, height, transform) {
  if (typeof this.state.context?.drawImage !== "function") {
    this._staticGridCanvas = null;
    this._staticGridContext = null;
    this._staticGridUsable = false;
    this._staticGridValid = false;
    return;
  }
  if (!this._staticGridCanvas) {
    if (typeof OffscreenCanvas !== "undefined") {
      this._staticGridCanvas = new OffscreenCanvas(width, height);
    } else {
      this._staticGridCanvas = document.createElement("canvas");
    }
    this._staticGridContext = this._staticGridCanvas.getContext?.("2d") ?? null;
    this._staticGridUsable = !!this._staticGridContext;
  }
  if (!this._staticGridUsable) return;
  const pixelRatio = Math.max(1, Number(this.state.pixelRatio) || 1);
  this._staticGridCanvas.width = Math.max(1, Math.round(width * pixelRatio));
  this._staticGridCanvas.height = Math.max(1, Math.round(height * pixelRatio));
  if (this._staticGridContext && transform) {
    this._staticGridContext.setTransform(1, 0, 0, 1, 0, 0);
    this._staticGridContext.setTransform(
      pixelRatio * transform[0],
      pixelRatio * transform[1],
      pixelRatio * transform[2],
      pixelRatio * transform[3],
      pixelRatio * transform[4],
      pixelRatio * transform[5],
    );
  }
  this._staticGridValid = false;
}

export function drawStaticHex(coords, context = this.state.context) {
  const [cents, pressed_interval] = this.hexCoordsToCents(coords);
  const [color, text_color] = this.centsToColor(cents, false, pressed_interval);
  this.drawHex(coords, color, text_color, context);
}

export function ensureStaticGrid() {
  if (!this._visibleGridCoords.length) this._rebuildVisibleGridGeometry();
  if (!this._staticGridUsable) return false;
  if (this._staticGridValid && this._staticGridCanvas) return true;
  if (!this._staticGridCanvas || !this._staticGridContext) {
    const { width, height } = cssViewportSize(this);
    this._resizeStaticGridCanvas(width, height, this._canvasTransform);
  }
  if (!this._staticGridContext) return false;
  this._staticGridContext.save();
  this._staticGridContext.setTransform(1, 0, 0, 1, 0, 0);
  this._staticGridContext.clearRect(
    0,
    0,
    this._staticGridCanvas.width,
    this._staticGridCanvas.height,
  );
  this._staticGridContext.restore();
  for (const coords of this._visibleGridCoords) {
    this._drawStaticHex(coords, this._staticGridContext);
  }
  this._staticGridValid = true;
  return true;
}

export function withMainIdentityTransform(draw) {
  const context = this.state.context;
  const pixelRatio = Math.max(1, Number(this.state.pixelRatio) || 1);
  context.save();
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  draw(context);
  context.restore();
}

export function copyStaticGridToMain() {
  if (!this._staticGridCanvas || typeof this.state.context?.drawImage !== "function") return false;
  const { width, height } = cssViewportSize(this);
  this._withMainIdentityTransform((context) => {
    context.clearRect(0, 0, width, height);
    context.drawImage(
      this._staticGridCanvas,
      0,
      0,
      this._staticGridCanvas.width,
      this._staticGridCanvas.height,
      0,
      0,
      width,
      height,
    );
  });
  return true;
}

export function restoreHexStaticBackground(coords) {
  if (!this._ensureStaticGrid()) return false;
  const pixelRatio = Math.max(1, Number(this.state.pixelRatio) || 1);
  const { width, height } = cssViewportSize(this);
  const geometry =
    this._hexGeometryCache.get(this._coordKey(coords)) ?? this._buildHexGeometry(coords);
  const bounds = this._hexPixelBounds(geometry, 28);
  const sx = Math.max(0, Math.floor(bounds.left));
  const sy = Math.max(0, Math.floor(bounds.top));
  const ex = Math.min(width, Math.ceil(bounds.right));
  const ey = Math.min(height, Math.ceil(bounds.bottom));
  const sw = Math.max(0, ex - sx);
  const sh = Math.max(0, ey - sy);
  if (
    !this._staticGridCanvas ||
    sw === 0 ||
    sh === 0 ||
    typeof this.state.context?.drawImage !== "function"
  )
    return false;
  this._withMainIdentityTransform((context) => {
    context.clearRect(sx, sy, sw, sh);
    context.drawImage(
      this._staticGridCanvas,
      Math.floor(sx * pixelRatio),
      Math.floor(sy * pixelRatio),
      Math.max(1, Math.ceil(sw * pixelRatio)),
      Math.max(1, Math.ceil(sh * pixelRatio)),
      sx,
      sy,
      sw,
      sh,
    );
  });
  return {
    left: sx,
    top: sy,
    right: sx + sw,
    bottom: sy + sh,
  };
}

export function transformCanvasPoint(x, y) {
  const m = this._canvasTransform;
  if (!m) return { x, y };
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

export function hexPixelBounds(geometry, pad = 0) {
  const points = [];
  for (let i = 0; i < 6; i++) {
    points.push(this._transformCanvasPoint(geometry.x2[i], geometry.y2[i]));
  }
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    left: Math.min(...xs) - pad,
    right: Math.max(...xs) + pad,
    top: Math.min(...ys) - pad,
    bottom: Math.max(...ys) + pad,
  };
}

export function redrawSoundingHexes() {
  const drawn = new Set();
  const drawPressed = (hex) => {
    if (!hex?.coords) return;
    const key = this._coordKey(hex.coords);
    if (drawn.has(key)) return;
    drawn.add(key);
    this._drawSoundingHex(hex);
  };
  for (const hex of this._allActiveHexes()) drawPressed(hex);
  for (const [hex] of this.state.sustainedNotes) drawPressed(hex);
}

export function redrawSoundingHexesInBounds(bounds) {
  const drawn = new Set();
  const overlaps = (hex) => {
    if (!hex?.coords) return false;
    const geometry =
      this._hexGeometryCache.get(this._coordKey(hex.coords)) ?? this._buildHexGeometry(hex.coords);
    const hexBounds = this._hexPixelBounds(geometry, 28);
    return !(
      hexBounds.right < bounds.left ||
      hexBounds.left > bounds.right ||
      hexBounds.bottom < bounds.top ||
      hexBounds.top > bounds.bottom
    );
  };
  const drawPressed = (hex) => {
    if (!overlaps(hex)) return;
    const key = this._coordKey(hex.coords);
    if (drawn.has(key)) return;
    drawn.add(key);
    this._drawSoundingHex(hex);
  };
  for (const hex of this._allActiveHexes()) drawPressed(hex);
  for (const [hex] of this.state.sustainedNotes) drawPressed(hex);
}

export function drawSoundingHex(hex) {
  if (!hex?.coords) return;
  const [cents, pressed_interval] = this._liveCentsForHex(hex, false);
  // The key keeps its own colour when its note sounds in a modulation frame.
  const keyCents = cents - (this._snapFrameOffset?.(hex) ?? 0);
  const [color, text_color] = this.centsToColor(keyCents, true, pressed_interval);
  this.drawHex(hex.coords, color, text_color, this.state.context, {
    frame: this._frameForSoundingHex(hex),
    geometryMode: this._geometryModeForSoundingHex(hex),
    labelSettings: this._labelSettingsForSoundingHex(hex),
    displayLabel: hex?._noteContext?.displayLabel ?? undefined,
  });
}

export function drawGrid() {
  this._snapshotHighlights?.invalidate();
  if (this._ensureStaticGrid() && this._copyStaticGridToMain()) {
    this._redrawSoundingHexes();
    return;
  }
  if (!this._visibleGridCoords.length) this._rebuildVisibleGridGeometry();
  for (const coords of this._visibleGridCoords) {
    this.hexOff(coords);
  }
}

// A manual scale-table edit changes one palette entry. Patch only the visible
// hexes that resolve to that degree into the cached static canvas, then use the
// existing single drawImage copy for presentation. Geometry, unaffected hexes,
// and their labels remain cached.
// The visible keys of each degree, so a partial redraw visits only those keys
// instead of every visible hex. A key's degree depends on the visible grid,
// the scale size and the active modulation frame and geometry.
function visibleCoordsByDegree(keys) {
  const coordsList = keys._visibleGridCoords;
  const frame = keys._activeFrame?.() ?? null;
  const signature = [
    frame?.id ?? null,
    frame?.transpositionSteps ?? 0,
    frame?.strategy ?? null,
    keys._modulationState?.geometryMode ?? null,
    keys.tuning?.scale?.length ?? 0,
  ];
  const cached = keys._coordsByDegreeCache;
  if (
    cached?.coordsList === coordsList &&
    cached.signature.every((value, index) => value === signature[index])
  ) {
    return cached.byDegree;
  }
  const byDegree = new Map();
  for (const coords of coordsList) {
    const [, degreeIndex] = keys.hexCoordsToCents(coords);
    const list = byDegree.get(degreeIndex);
    if (list) list.push(coords);
    else byDegree.set(degreeIndex, [coords]);
  }
  keys._coordsByDegreeCache = { coordsList, signature, byDegree };
  return byDegree;
}

export function drawColorPreviewDegrees(degreeIndexes) {
  if (!this._staticGridValid || !this._staticGridContext || !this._staticGridCanvas) {
    this.drawGrid();
    return;
  }
  const byDegree = visibleCoordsByDegree(this);
  for (const degreeIndex of new Set(degreeIndexes)) {
    for (const coords of byDegree.get(degreeIndex) ?? []) {
      this._drawStaticHex(coords, this._staticGridContext);
    }
  }
  if (this._copyStaticGridToMain()) {
    this._redrawSoundingHexes();
    return;
  }
  this.drawGrid();
}

export function hexCoordsToScreen(hex) {
  const ox = this.settings.centerHexOffset.x + (this.settings.runtime_display_offset_x ?? 0);
  const oy = this.settings.centerHexOffset.y + (this.settings.runtime_display_offset_y ?? 0);
  const screenX =
    this.state.centerpoint.x +
    (hex.x - ox) * this.settings.hexWidth +
    ((hex.y - oy) * this.settings.hexWidth) / 2;
  const screenY = this.state.centerpoint.y + (hex.y - oy) * this.settings.hexVert;
  return new Point(screenX, screenY);
}

export function drawHex(p, c, current_text_color, context = this.state.context, options = {}) {
  const geometry = this._hexGeometryCache.get(this._coordKey(p)) ?? this._buildHexGeometry(p);
  const hexCenter = geometry.center;
  const { x, y, x2, y2 } = geometry;

  context.beginPath();
  context.moveTo(x[0], y[0]);
  for (let i = 1; i < 6; i++) context.lineTo(x[i], y[i]);
  context.closePath();
  context.fillStyle = c;
  context.fill();

  context.save();
  context.beginPath();
  context.moveTo(x[0], y[0]);
  for (let i = 1; i < 6; i++) context.lineTo(x[i], y[i]);
  context.closePath();
  context.clip();

  context.beginPath();
  context.moveTo(x2[0], y2[0]);
  for (let i = 1; i < 6; i++) context.lineTo(x2[i], y2[i]);
  context.closePath();
  const pixelRatio = Math.max(1, Number(this.state.pixelRatio) || 1);
  const hexSize = Number(this.settings.hexSize) || 46;
  context.strokeStyle = "darkgray";
  context.lineWidth = hexSize * 0.15;
  context.shadowBlur = hexSize * 0.46 * pixelRatio;
  context.shadowColor = "black";
  context.shadowOffsetX = 0;
  context.shadowOffsetY = 0;
  context.stroke();
  context.restore();

  context.beginPath();
  context.moveTo(x[0], y[0]);
  for (let i = 1; i < 6; i++) context.lineTo(x[i], y[i]);
  context.closePath();
  context.lineWidth = hexSize * 0.015;
  context.lineJoin = "round";
  context.strokeStyle = "slategray";
  context.stroke();

  context.save();
  context.translate(hexCenter.x, hexCenter.y);
  context.rotate(-this.settings.rotation);
  context.fillStyle = getContrastYIQ(current_text_color);
  context.font = "28pt Plainsound Sans";
  context.textAlign = "center";
  context.textBaseline = "middle";
  const labelClipWidth = Math.max(12, hexSize * 1.12);
  const labelClipHeight = Math.max(12, hexSize * 1.18);

  const note = p.x * this.settings.rSteps + p.y * this.settings.drSteps;
  const equivSteps = this.tuning.scale.length;
  const equivMultiple = Math.floor(note / equivSteps);
  let reducedNote = note % equivSteps;
  if (reducedNote < 0) reducedNote = equivSteps + reducedNote;
  const labelSettings = options.labelSettings ?? this.settings;
  if (!labelSettings.no_labels || labelSettings.equaves) {
    const name = labelSettings.no_labels
      ? ""
      : (options.displayLabel ??
        displayLabelForDegree(reducedNote, {
          settings: labelSettings,
          frame: options.frame ?? this._activeFrame(),
          geometryMode: options.geometryMode ?? this._modulationState?.geometryMode,
          scaleLength: equivSteps,
          scale: this.tuning.scale,
        }));

    if (name) {
      context.save();
      context.beginPath();
      if (typeof context.rect === "function") {
        context.rect(-labelClipWidth / 2, -labelClipHeight / 2, labelClipWidth, labelClipHeight);
      } else if (typeof context.moveTo === "function" && typeof context.lineTo === "function") {
        const left = -labelClipWidth / 2;
        const top = -labelClipHeight / 2;
        const right = left + labelClipWidth;
        const bottom = top + labelClipHeight;
        context.moveTo(left, top);
        context.lineTo(right, top);
        context.lineTo(right, bottom);
        context.lineTo(left, bottom);
        context.closePath();
      }
      if (typeof context.clip === "function") context.clip();
      const scaleFactor = fitHexLabelScale(context, name, this.settings.hexSize);
      context.scale(scaleFactor, scaleFactor);
      context.fillText(name, 0, 0);
      context.restore();
    }

    const scaleFactor = this.settings.hexSize / 50;
    context.scale(scaleFactor, scaleFactor);
    if (this.settings.equaves) {
      context.translate(12, -30);
      context.fillStyle = getContrastYIQ_2(current_text_color);
      context.font = "14pt Plainsound Sans";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(equivMultiple, 0, 0);
    }
  }

  context.restore();
}

export function centsToColor(cents, pressed, pressed_interval) {
  let returnColor;

  if (!this.settings.spectrum_colors) {
    const colors = this.settings.note_colors;
    if (!colors || typeof colors[pressed_interval] === "undefined") {
      returnColor = "#EDEDE4";
    } else {
      returnColor = colors[pressed_interval];
    }

    returnColor = nameToHex(returnColor);
    const current_text_color = returnColor;
    returnColor = hex2rgb(returnColor);

    if (pressed) {
      returnColor[0] = 255;
      returnColor[1] = 0;
      returnColor[2] = 0;
    }

    return [rgb(returnColor[0], returnColor[1], returnColor[2]), current_text_color];
  }

  let fcolor = hex2rgb("#" + this.settings.fundamental_color);
  fcolor = rgb2hsv(fcolor[0], fcolor[1], fcolor[2]);

  let h = fcolor.h / 360;
  const s = fcolor.s / 100;
  let v = fcolor.v / 100;

  // After a Commit in place, from the committed 1/1 (its colour has turned).
  let reduced = ((cents - (this._spectrumCentsShift?.() ?? 0)) / 1200) % 1;
  if (reduced < 0) reduced += 1;
  h = (reduced + h) % 1;

  v = pressed ? v - v / 2 : v;

  returnColor = HSVtoRGB(h, s, v);
  const tcolor = HSVtoRGB2(h, s, v);
  const current_text_color = rgbToHex(tcolor.red, tcolor.green, tcolor.blue);
  return [returnColor, current_text_color];
}

export function getHexCoordsAt(coords) {
  coords = applyMatrixToPoint(this.state.rotationMatrix, coords);
  const ox = this.settings.centerHexOffset.x + (this.settings.runtime_display_offset_x ?? 0);
  const oy = this.settings.centerHexOffset.y + (this.settings.runtime_display_offset_y ?? 0);
  const x = coords.x - this.state.centerpoint.x;
  const y = coords.y - this.state.centerpoint.y;

  let q = ((x * Math.sqrt(3)) / 3 - y / 3) / this.settings.hexSize;
  let r = (y * 2) / 3 / this.settings.hexSize;

  q = Math.round(q) + ox;
  r = Math.round(r) + oy;

  let minimum = 100000;
  let closestHex = new Point(q, r);
  for (let qOffset = -1; qOffset < 2; qOffset++) {
    for (let rOffset = -1; rOffset < 2; rOffset++) {
      const neighbour = new Point(q + qOffset, r + rOffset);
      const diff = this.hexCoordsToScreen(neighbour).minus(coords);
      const distance = diff.x * diff.x + diff.y * diff.y;
      if (distance < minimum) {
        minimum = distance;
        closestHex = neighbour;
      }
    }
  }

  return closestHex;
}
