// The MPE output zone as it is played and announced: one resolution of the
// MIDI Out manager and member channels, shared by the MIDI tab, the MPE synth,
// its RPN configuration, controller forwarding and the panic backstop.
//
// Manager Channel 1 makes a lower zone (members 2–16), 16 an upper zone
// (members 1–15), None (-1) no manager (members 1–16). Stored member bounds
// outside the zone fall back as the MIDI tab shows them.

const MANAGERS = new Map([["1", 1], ["16", 16], ["-1", null], ["none", null]]);

export function resolveMpeOutputZone(settings = {}) {
  const key = String(settings.midiin_mpe_manager_ch ?? "1").toLowerCase();
  const manager = MANAGERS.has(key) ? MANAGERS.get(key) : 1;
  const first = manager === 1 ? 2 : 1;
  const last = manager === 16 ? 15 : 16;
  const inZone = value => {
    const number = Number(value);
    return Number.isInteger(number) && number >= first && number <= last ? number : null;
  };
  const lo = inZone(settings.mpe_lo_ch) ?? first;
  const hi = Math.max(lo, inZone(settings.mpe_hi_ch) ?? Math.min(last, lo + 6));
  const available = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  return { manager, managerKey: manager == null ? "-1" : String(manager), lo, hi, available };
}

// Zone-wide messages (wheel, controllers, channel pressure) go to the manager
// channel. Without a manager there is no zone-wide channel: member channels
// carry per-note expression, so these messages are not sent at all.
export function mpeOutputManagerChannel(settings) {
  return resolveMpeOutputZone(settings).manager;
}
