export const MIN_HEX_SIZE = 12;
export const MAX_HEX_SIZE = 1000;
export const DEFAULT_HEX_SIZE = 42;

// Only the canvas uses this size. Files, URLs and edit buffers retain the
// universal radius. The physical short edge is stable across rotation.
export function scaleHexSizeForScreen(size = DEFAULT_HEX_SIZE, display = globalThis.screen) {
  const edge = Math.min(display?.width || Infinity, display?.height || Infinity);
  if (edge > 600 || size <= 31) return size;
  return Math.max(31, Math.floor(size * 0.75));
}
