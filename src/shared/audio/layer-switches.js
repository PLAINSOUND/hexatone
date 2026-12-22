import { SC_LAYERS } from "./supercollider-layers.js";

export const layerSwitches = SC_LAYERS.map(layer => layer.enabledKey);

// Performance switches silence the output while keeping the sound's fader values intact.
export function createLayerSwitches() {
  const enabled = layerSwitches.map(() => true);
  const listeners = layerSwitches.map(() => new Set());
  return {
    read: index => enabled[index],
    subscribe(index, listener) {
      listeners[index].add(listener);
      return () => listeners[index].delete(listener);
    },
    set(index, on) {
      const next = Boolean(on);
      if (enabled[index] === next) return;
      enabled[index] = next;
      for (const listener of listeners[index]) listener();
    },
    volume: (value, index) => enabled[index] ? value : 0,
  };
}
