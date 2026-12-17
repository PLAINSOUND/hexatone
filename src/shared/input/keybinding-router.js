import { masterVolume, masterFloor } from "../audio/master-output.js";
import { dsfEnvelopeStep } from "../audio/dsf/controls.js";

export const sourceId = s => s.type === "Key" ? `key:${s.code}` : `midi:${s.port}:${s.channel ?? ""}:${s.type}:${s.number ?? ""}`;

export const usesSoftPickup = binding => binding.softPickup ?? (binding.target?.id !== "dsf_partials");

const continuousTypes = new Set(["CC", "Pressure", "Poly pressure", "Pitch bend"]);
// Sources with a separate release (note-off, keyup). The release ends what the
// press started and never runs a command itself.
const pressReleaseTypes = new Set(["Note", "Key"]);

// A note or key is pressed at any nonzero velocity and released only by
// note-off (velocity 0) or keyup. A continuous control (pedal, CC switch)
// counts as pressed from its midpoint.
export const isRelease = (source, value) => pressReleaseTypes.has(source.type) ? !(value > 0) : value < 0.5;

const centeredRatio = value => Math.max(0, Math.min(100, Math.round(value * 127) - 14)) / 100;

// A bipolar MIDI control has 64 increments below neutral and 63 above it.
const bipolarRatio = value => {
  const cc = Math.round(value * 127);
  return cc <= 64 ? cc / 128 : 0.5 + (cc - 64) / 126;
};
// A small linear component gives one-cent steps near neutral across ±1200 cents.
const pitchRatio = value => {
  const x = 2 * bipolarRatio(value) - 1;
  return (1 + (x + 18 * x ** 3) / 19) / 2;
};
const linearRatio = value => value;

function mappedValue(ratio, low, high, partials) {
  if (partials) {
    const tick = Math.round(ratio * 127);
    const count = tick < 32 ? tick + 1 : 32 * 2 ** (5 * (tick - 31) / 96);
    ratio = (count - 1) / 1023;
  }
  return low + (high - low) * ratio;
}

export function createBindingRouter(apply, read) {
  let routes = new Map();
  const pressed = new Set();
  const heldSnapshots = new Map();
  let fine = false;
  const positions = new Map();
  // binding → { raw, applied }: the unsnapped fine-adjusted value and the value
  // it applied, so a change from elsewhere can be recognised.
  const fineValues = new Map();
  // A fine adjustment continues only while its value still stands. The mouse,
  // another control or a preset changing the parameter ends it, so the next
  // move starts from the current value instead of jumping back.
  const currentFine = (binding, target) => {
    const entry = fineValues.get(binding);
    if (!entry || entry.applied == null) return entry ?? null;
    const tolerance = Math.max((target.step || 0) / 2, Math.abs(entry.applied) * 1e-9, 1e-9);
    if (Math.abs(read(target.id) - entry.applied) <= tolerance) return entry;
    fineValues.delete(binding);
    handoffs.delete(binding);
    return null;
  };
  const handoffs = new WeakMap();
  const index = bindings => {
    routes = new Map();
    for (const binding of bindings) {
      const id = sourceId(binding.source);
      if (!routes.has(id)) routes.set(id, []);
      routes.get(id).push(binding);
    }
    for (const [id, release] of heldSnapshots) {
      if (routes.get(id)?.some(b => b.target.id === "recall:transport:play-snapshot")) continue;
      release();
      heldSnapshots.delete(id);
    }
    for (const id of positions.keys()) if (!routes.has(id)) positions.delete(id);
    for (const id of pressed) if (!routes.has(id)) pressed.delete(id);
    const retained = new Set(bindings);
    for (const binding of fineValues.keys()) if (!retained.has(binding)) fineValues.delete(binding);
  };
  const releaseId = id => {
    pressed.delete(id);
    if (heldSnapshots.has(id)) {
      const release = heldSnapshots.get(id);
      heldSnapshots.delete(id);
      release();
    }
  };
  // Ends every gesture whose source id matches: held snapshots stop, presses
  // and fader positions are forgotten, so a reconnected control starts fresh.
  const releaseWhere = matches => {
    for (const id of [...pressed, ...heldSnapshots.keys()]) if (matches(id)) releaseId(id);
    for (const id of [...positions.keys()]) if (matches(id)) positions.delete(id);
    for (const [id, bindings] of routes) {
      if (!matches(id)) continue;
      for (const binding of bindings) {
        fineValues.delete(binding);
        handoffs.delete(binding);
      }
    }
  };
  return {
    index,
    setFine(active) { fine = active; },
    // A release while the binding editor is open: end what an accepted press
    // started, so the next press is not taken for a repeat. Starts nothing.
    release(source) { releaseId(sourceId(source)); },
    releasePort(port) { releaseWhere(id => id.startsWith(`midi:${port}:`)); },
    releaseKeys() { releaseWhere(id => id.startsWith("key:")); },
    releaseAll() { releaseWhere(() => true); },
    input(source, value) {
      const id = sourceId(source);
      const matches = routes.get(id);
      if (!matches) return false;
      const wasPressed = pressed.has(id);
      const continuous = continuousTypes.has(source.type);
      const momentary = continuous || pressReleaseTypes.has(source.type);
      const released = isRelease(source, value);
      if (momentary && released) {
        releaseId(id);
        if (!continuous) return true;
      } else if (momentary) pressed.add(id);
      const previous = positions.get(id);
      if (source.type === "CC") positions.set(id, value);
      for (const binding of matches) {
        const { target, low, high, mode } = binding;
        const centered = source.type === "CC" && target.min === 0 && (target.max === 1 || target.max === 100);
        const bipolar = source.type === "CC" && (target.id === "transport:pitch" || target.id === "transport:speed");
        const pitch = bipolar && target.id === "transport:pitch";
        const scale = pitch ? pitchRatio : bipolar ? bipolarRatio : centered ? centeredRatio : linearRatio;
        let ratio = scale(value);
        if (mode === "reverse") ratio = 1 - ratio;
        if (mode === "toggle" || mode === "recall") {
          if (momentary && (wasPressed || released)) continue;
          if (mode === "recall") {
            const release = apply(target.id, 1);
            if (momentary && target.id === "recall:transport:play-snapshot" && typeof release === "function") heldSnapshots.set(id, release);
            continue;
          }
          const current = read(target.id);
          ratio = Math.abs(current - high) < Math.abs(current - low) ? 0 : 1;
        }
        const partials = binding.curve === "partials" && target.id === "dsf_partials" && source.type === "CC" && mode !== "toggle";
        let raw = mappedValue(ratio, low, high, partials);
        const linearCC = source.type === "CC" && (mode === "linear" || mode === "reverse");
        const fineEntry = linearCC ? currentFine(binding, target) : null;
        if (linearCC) {
          const span = (high - low) * (mode === "reverse" ? -1 : 1);
          if (fine) {
            const start = fineEntry?.raw ?? read(target.id);
            const delta = (value - (previous ?? value)) * (centered ? 1.27 : 1);
            const ticks = Math.round(delta * 127) * Math.sign(span);
            let adjustment = delta * span / 10;
            if (bipolar) adjustment = ticks * target.step;
            else if (partials) adjustment = ticks;
            else if (target.id === masterVolume) adjustment = ticks / 10;
            raw = Math.max(Math.min(low, high), Math.min(Math.max(low, high), start + adjustment));
            fineValues.set(binding, { raw });
            handoffs.delete(binding);
          } else {
            const before = scale(previous ?? value);
            const previousRaw = mappedValue(mode === "reverse" ? 1 - before : before, low, high, partials);
            const tolerance = (target.step || 0) / 2 + 1e-10;
            const pickup = usesSoftPickup(binding);
            const held = bipolar ? read(target.id) : fineEntry?.raw;
            let handoff = handoffs.get(binding);
            if (bipolar && pickup && fineEntry) {
              handoff = { last: held, direction: 0 };
              handoffs.set(binding, handoff);
            }
            if (handoff && Math.abs(held - handoff.last) > tolerance) {
              handoffs.delete(binding);
              handoff = null;
            }
            const crossedCentre = previous != null && previous !== 64 / 127 &&
              (previous - 64 / 127) * (value - 64 / 127) <= 0;
            if (handoff && (crossedCentre || value === 64 / 127)) {
              raw = (low + high) / 2;
              if (value === 64 / 127) handoffs.delete(binding);
              else handoffs.set(binding, { last: raw, direction: 0 });
            } else if (handoff) {
              const direction = Math.sign(raw - previousRaw);
              if (!direction) continue;
              if (direction !== handoff.direction) {
                // Join the ordinary curve ahead of both positions. Re-anchor
                // on reversal so either end remains reachable in one sweep.
                const centre = (low + high) / 2;
                const towardCentre = (centre - previousRaw) * direction > 0;
                const end = towardCentre ? centre : direction > 0 ? Math.max(low, high) : Math.min(low, high);
                const distance = Math.max(Math.abs(span) / 8, 2 * Math.abs(held - previousRaw));
                handoff.start = previousRaw;
                handoff.offset = held - previousRaw;
                handoff.travel = Math.min(distance, Math.abs(end - previousRaw));
                handoff.direction = direction;
              }
              const remaining = Math.max(0, 1 - Math.abs(raw - handoff.start) / handoff.travel);
              if (remaining > 0) {
                raw += handoff.offset * remaining;
                handoff.last = raw;
              } else handoffs.delete(binding);
            } else if (pickup && (bipolar || fineEntry) &&
              (held < Math.min(previousRaw, raw) - tolerance || held > Math.max(previousRaw, raw) + tolerance)) continue;
          }
          if (!fine) fineValues.delete(binding);
        }
        if (!fine && source.type === "CC" && target.id === masterVolume && raw > masterFloor)
          raw = Math.max(Math.min(low, high), Math.min(Math.max(low, high), Math.round(raw)));
        const step = target.step || dsfEnvelopeStep(raw);
        const snapped = target.min + Math.round((raw - target.min) / step) * step;
        const applied = Math.max(target.min, Math.min(target.max, target.id === masterVolume ? Number(snapped.toFixed(1)) : snapped));
        apply(target.id, applied);
        const entry = fineValues.get(binding);
        if (entry) entry.applied = applied;
      }
      return true;
    },
  };
}
