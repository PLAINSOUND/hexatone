export const isSoundfontAllocationError = reason =>
  /out of memory|allocation failed|array buffer allocation|cannot enlarge memory/i.test(String(reason?.message ?? reason));

// Emscripten can wrap the same RangeError repeatedly when its runtime aborts.
export function soundfontErrorDetail(reason) {
  const text = String(reason?.message ?? reason);
  if (/FluidSynth SoundFont load failed: -1\b/i.test(text))
    return "file can't be read";
  if (isSoundfontAllocationError(text))
    return "not enough memory";
  if (/aborted\s*\(\s*(?:runtimeerror:\s*aborted\s*\(\s*)?range\s*error/i.test(text)) {
    return "player stopped. Turn FluidSynth off and on";
  }
  return text;
}
