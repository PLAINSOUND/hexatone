import { isAppleTouchDevice, isMobileDevice } from "../../ui/device.js";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
// The FluidSynth WebAssembly heap is built with MAXIMUM_MEMORY = 3 GiB.
const HEAP_CEILING = 3 * GiB;

// Android Chromium reports navigator.deviceMemory in GB (rounded down to a
// power of two, capped at 8). iOS exposes nothing, and WebKit can end the tab
// without a catchable error when memory runs out, so it gets a fixed 1 GiB.
function deviceAllowance(device) {
  if (!isMobileDevice(device)) return HEAP_CEILING;
  if (isAppleTouchDevice(device)) return 1 * GiB;
  const reported = Number(device?.deviceMemory);
  if (!Number.isFinite(reported) || reported <= 0) return 1 * GiB;
  if (reported >= 8) return 2 * GiB;
  if (reported >= 4) return 1 * GiB;
  return 512 * MiB;
}

export function soundfontCacheBudget(device = globalThis.navigator) {
  return Math.min(deviceAllowance(device), HEAP_CEILING);
}

// Mirror the worklet estimate before asking the browser to allocate bank bytes.
export function soundfontAdmission(fileBytes, cache) {
  const estimate = 2 * (fileBytes ?? 0);
  const budget = cache?.budgetBytes ?? soundfontCacheBudget();
  const fitsAlone = estimate <= budget;
  return { estimate, budget, fitsAlone, fitsAlongside: !estimate || (cache?.estimatedBytes ?? 0) + estimate <= budget };
}
