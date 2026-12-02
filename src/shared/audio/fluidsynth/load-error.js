export const isSoundfontAllocationError = reason =>
  /out of memory|allocation failed|array buffer allocation|cannot enlarge memory/i.test(String(reason?.message ?? reason));

// Emscripten can wrap the same RangeError repeatedly when its runtime aborts.
export function soundfontErrorDetail(reason) {
  const text = String(reason?.message ?? reason);
  if (/FluidSynth SoundFont load failed: -1\b/i.test(text))
    return "FluidSynth could not open this SoundFont. Try a smaller bank or a fresh copy. To reset the player, choose Shut Down FluidSynth, then enable it again.";
  if (isSoundfontAllocationError(text))
    return "The browser could not allocate memory for this SoundFont. Choose Shut Down FluidSynth, then enable it again and try a smaller bank.";
  if (/aborted\s*\(\s*(?:runtimeerror:\s*aborted\s*\(\s*)?range\s*error/i.test(text)) {
    return "FluidSynth stopped while loading the bank. Choose Shut Down FluidSynth, then enable it again.";
  }
  return text;
}
