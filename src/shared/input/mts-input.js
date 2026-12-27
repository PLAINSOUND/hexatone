// Incoming MIDI Tuning Standard (MTS) messages, as frequencies per MIDI note.
// Reference: MIDI Tuning Standard, MMA CA-020 and its 1998/1999 additions.
//
//   Single note tuning change, real-time:   F0 7F dev 08 02 tt ll [kk xx yy zz]×ll F7
//   Single note tuning change with bank:    F0 7E|7F dev 08 07 bb tt ll [kk xx yy zz]×ll F7
//   Bulk tuning dump:                       F0 7E dev 08 01 tt name×16 [xx yy zz]×128 cs F7
//   Scale/octave tuning, 1-byte form:       F0 7E|7F dev 08 08 ff gg hh ss×12 F7
//   Scale/octave tuning, 2-byte form:       F0 7E|7F dev 08 09 ff gg hh [ss tt]×12 F7
//
// xx yy zz: semitone xx plus (yy·128 + zz)/16384 of a semitone above it;
// 7F 7F 7F means "no change". Scale/octave offsets are cents per pitch class:
// 1-byte 0x40 = 0 (−64…+63 cents), 2-byte 0x2000 = 0 (±100 cents).
// Device ID, tuning program and bank are not checked: Hexatone keeps a single
// table and applies every tuning it receives. Scale/octave channel masks are
// not checked either: the table is shared by every incoming channel.
// A message is used whole or not at all: it must end in F7, carry only data
// bytes, have exactly its format's length, and a bulk dump its checksum: the
// XOR of the bytes from 7E to the last tuning byte (the standard), or from the
// device ID (as Hexatone and some other senders compute it).

const twelveEdoHz = (note) => 440 * Math.pow(2, (note - 69) / 12);

function tripletHz(xx, yy, zz) {
  if (xx === 0x7f && yy === 0x7f && zz === 0x7f) return null;
  return 440 * Math.pow(2, (xx + (yy * 128 + zz) / 16384 - 69) / 12);
}

function noteChanges(data, countAt) {
  const count = data[countAt];
  if (data.length !== countAt + 2 + count * 4) return null;
  const updates = new Map();
  for (let i = 0; i < count; i++) {
    const at = countAt + 1 + i * 4;
    const hz = tripletHz(data[at + 1], data[at + 2], data[at + 3]);
    if (hz != null) updates.set(data[at] & 0x7f, hz);
  }
  return updates;
}

const BULK_FIRST = 6 + 16; // after the tuning program and the 16-byte name
const BULK_LENGTH = BULK_FIRST + 128 * 3 + 2; // checksum and F7

function bulkDump(data) {
  if (data.length !== BULK_LENGTH) return null;
  let fromDevice = 0;
  for (let i = 2; i < BULK_LENGTH - 2; i++) fromDevice ^= data[i];
  const fromUniversal = fromDevice ^ data[1];
  const checksum = data[BULK_LENGTH - 2];
  if ((fromDevice & 0x7f) !== checksum && (fromUniversal & 0x7f) !== checksum) return null;
  const updates = new Map();
  for (let note = 0; note < 128; note++) {
    const at = BULK_FIRST + note * 3;
    const hz = tripletHz(data[at], data[at + 1], data[at + 2]);
    if (hz != null) updates.set(note, hz);
  }
  return updates;
}

function scaleOctave(data, twoByte) {
  const first = 8; // after the three channel-mask bytes
  if (data.length !== first + 12 * (twoByte ? 2 : 1) + 1) return null;
  const offsets = [];
  for (let pc = 0; pc < 12; pc++) {
    const at = first + pc * (twoByte ? 2 : 1);
    offsets.push(twoByte
      ? ((data[at] * 128 + data[at + 1]) - 8192) / 8192 * 100
      : data[at] - 64);
  }
  const updates = new Map();
  for (let note = 0; note < 128; note++) {
    updates.set(note, twelveEdoHz(note) * Math.pow(2, offsets[note % 12] / 1200));
  }
  return updates;
}

/**
 * The note frequencies an MTS message sets, or null if it is not one or is malformed.
 * @param {ArrayLike<number>} data  The whole SysEx message, F0 to F7.
 * @returns {Map<number, number>|null}  MIDI note → Hz
 */
export function parseMtsInput(data) {
  if (!data || data.length < 8 || data[0] !== 0xf0 || data[data.length - 1] !== 0xf7) return null;
  for (let i = 1; i < data.length - 1; i++) if (data[i] > 0x7f) return null;
  const universal = data[1];
  if ((universal !== 0x7f && universal !== 0x7e) || data[3] !== 0x08) return null;
  switch (data[4]) {
    case 0x02:
      return universal === 0x7f ? noteChanges(data, 6) : null;
    case 0x07:
      return noteChanges(data, 7);
    case 0x01:
      return universal === 0x7e ? bulkDump(data) : null;
    case 0x08:
      return scaleOctave(data, false);
    case 0x09:
      return scaleOctave(data, true);
    default:
      return null;
  }
}
