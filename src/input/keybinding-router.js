import { masterVolume, masterFloor } from "../audio/master-output.js";
import { dsfEnvelopeStep } from "../dsf_synth/controls.js";

export const sourceId = s => s.type === "Key" ? `key:${s.code}` : `midi:${s.port}:${s.channel ?? ""}:${s.type}:${s.number ?? ""}`;

const continuousTypes = new Set(["CC", "Pressure", "Poly pressure", "Pitch bend"]);

const centeredRatio = value => Math.max(0, Math.min(100, Math.round(value * 127) - 14)) / 100;

export function createBindingRouter(apply, read) {
  let routes = new Map();
  const pressed = new Set();
  let fine = false;
  const positions = new Map();
  const fineValues = new Map();
  const index = bindings => {
    routes = new Map();
    for (const binding of bindings) {
      const id = sourceId(binding.source);
      if (!routes.has(id)) routes.set(id, []);
      routes.get(id).push(binding);
    }
    for (const id of positions.keys()) if (!routes.has(id)) positions.delete(id);
    for (const id of pressed) if (!routes.has(id)) pressed.delete(id);
    const retained = new Set(bindings);
    for (const binding of fineValues.keys()) if (!retained.has(binding)) fineValues.delete(binding);
  };
  return {
    index,
    setFine(active) { fine = active; },
    input(source, value) {
      const id = sourceId(source);
      const matches = routes.get(id);
      if (!matches) return false;
      const wasPressed = pressed.has(id);
      const continuous = continuousTypes.has(source.type);
      if (continuous) {
        if (value >= 0.5) pressed.add(id);
        else pressed.delete(id);
      }
      const previous = positions.get(id);
      if (source.type === "CC") positions.set(id, value);
      for (const binding of matches) {
        const { target, low, high, mode } = binding;
        const centered = source.type === "CC" && target.min === 0 && (target.max === 1 || target.max === 100);
        let ratio = centered ? centeredRatio(value) : value;
        if (mode === "reverse") ratio = 1 - ratio;
        if (mode === "toggle" || mode === "recall") {
          if (continuous && (wasPressed || value < 0.5)) continue;
          if (mode === "recall") {
            apply(target.id, 1);
            continue;
          }
          const current = read(target.id);
          ratio = Math.abs(current - high) < Math.abs(current - low) ? 0 : 1;
        }
        let raw = low + (high - low) * ratio;
        if (source.type === "CC" && (mode === "linear" || mode === "reverse")) {
          const span = (high - low) * (mode === "reverse" ? -1 : 1);
          if (fine && target.id === masterVolume) {
            raw = raw <= masterFloor ? masterFloor : Math.max(Math.min(low, high), Math.min(Math.max(low, high), Math.round(raw)));
          } else if (fine) {
            const start = fineValues.get(binding) ?? read(target.id);
            const delta = (value - (previous ?? value)) * (centered ? 1.27 : 1);
            raw = Math.max(Math.min(low, high), Math.min(Math.max(low, high), start + delta * span / 10));
            fineValues.set(binding, raw);
          } else if (fineValues.has(binding)) {
            // Resume absolute control when the knob reaches the fine-adjusted value.
            const held = fineValues.get(binding);
            const before = centered ? centeredRatio(previous ?? value) : previous ?? value;
            const previousRaw = (mode === "reverse" ? high : low) + before * span;
            if (binding.softPickup !== false && (previousRaw - held) * (raw - held) > 0) continue;
            fineValues.delete(binding);
          }
        }
        const step = target.step || dsfEnvelopeStep(raw);
        apply(target.id, Math.max(target.min, Math.min(target.max, target.min + Math.round((raw - target.min) / step) * step)));
      }
      return true;
    },
  };
}
