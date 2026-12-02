import { isMobileDevice } from "../../ui/device.js";

// Use the same mobile/tablet detection as audio recovery, independent of zoom
// and viewport size. Touchscreen laptops retain the desktop allowance.
export function soundfontCacheBudget(device = globalThis.navigator) {
  return (isMobileDevice(device) ? 384 : 2048) * 1024 * 1024;
}

// Mirror the worklet estimate before asking the browser to allocate bank bytes.
export function soundfontAdmission(fileBytes, cache) {
  const estimate = 2 * (fileBytes ?? 0);
  const budget = cache?.budgetBytes ?? soundfontCacheBudget();
  const fitsAlone = estimate <= budget;
  return { estimate, budget, fitsAlone, fitsAlongside: !estimate || (cache?.estimatedBytes ?? 0) + estimate <= budget };
}
