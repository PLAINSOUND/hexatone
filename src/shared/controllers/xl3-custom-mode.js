// Encodes a Launch Control XL 3 custom mode (the standalone layout file).
// The format, read from files the unit's editor writes: two SysEx messages,
// one for the encoders (controls 0x10-0x27) and one for the faders (0x28-0x2f)
// and buttons (0x30-0x3f). Each holds the mode name, then for each group of
// controls one record per control (49 <control> 02 <colour> <behaviour> 01
// <kind> 00 <cc> 7f 00) followed by their labels (0x60 + length, control,
// ASCII text).

const header = page => [0xf0, 0x00, 0x20, 0x29, 0x02, 0x15, 0x05, 0x00, 0x45, page, 0x7f];
const ascii = text => Array.from(text.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^ -~]/g, " "),
  char => char.charCodeAt(0));
const PAGES = [[0x00, [[0x10, 0x27]]], [0x03, [[0x28, 0x2f], [0x30, 0x3f]]]];

/**
 * controls: { control, cc, colour, button, label } for every control 0x10-0x3f.
 * colour is a palette index; button marks a momentary button (behaviour 03, kind 50).
 */
export function encodeCustomMode(name, controls) {
  const byControl = new Map(controls.map(control => [control.control, control]));
  const bytes = [];
  for (const [page, groups] of PAGES) {
    const message = [...header(page), 0x20, name.length, ...ascii(name)];
    for (const [first, last] of groups) {
      const labels = [];
      for (let control = first; control <= last; control++) {
        const entry = byControl.get(control);
        if (!entry) throw new Error(`Custom mode control 0x${control.toString(16)} is missing`);
        message.push(0x49, control, 0x02, entry.colour, entry.button ? 0x03 : 0x00, 0x01, entry.button ? 0x50 : 0x40, 0x00, entry.cc, 0x7f, 0x00);
        const text = ascii(entry.label ?? "");
        if (text.length > 0x1f) throw new Error(`Label "${entry.label}" is longer than 31 characters`);
        labels.push(0x60 + text.length, control, ...text);
      }
      message.push(...labels);
    }
    bytes.push(...message, 0xf7);
  }
  return Uint8Array.from(bytes);
}

/** The controls of an encoded custom mode, for checks. */
export function decodeCustomMode(bytes) {
  const controls = new Map();
  let i = 0;
  while (i < bytes.length) {
    const end = bytes.indexOf(0xf7, i);
    let k = i + 11;
    k += 2 + bytes[k + 1];
    while (k < end) {
      if (bytes[k] === 0x49) {
        const [control, , colour, behaviour, , kind, , cc] = bytes.slice(k + 1, k + 9);
        controls.set(control, { control, cc, colour, button: behaviour === 0x03 && kind === 0x50, label: "" });
        k += 11;
      } else {
        const length = bytes[k] - 0x60;
        controls.get(bytes[k + 1]).label = String.fromCharCode(...bytes.slice(k + 2, k + 2 + length));
        k += 2 + length;
      }
    }
    i = end + 1;
  }
  return [...controls.values()];
}
