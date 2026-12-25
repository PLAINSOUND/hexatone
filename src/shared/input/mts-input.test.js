import { describe, expect, it } from "vitest";
import { parseMtsInput } from "./mts-input.js";
import {
  buildBulkDumpMessage,
  buildRealtimeSingleNoteMessage,
  centsToMTS,
} from "../tuning/mts-format.js";

const sysex = payload => [0xf0, ...payload, 0xf7];
const hzOf = midicents => 440 * Math.pow(2, (midicents - 69) / 12);

describe("parseMtsInput", () => {
  it("reads Hexatone's own real-time single-note change, program byte included", () => {
    const message = sysex(buildRealtimeSingleNoteMessage(127, 0, 60, centsToMTS(60, 31)));
    const updates = parseMtsInput(message);
    expect([...updates.keys()]).toEqual([60]);
    expect(updates.get(60)).toBeCloseTo(hzOf(60.31), 3);
  });

  it("reads several notes and skips 7F 7F 7F (no change)", () => {
    const updates = parseMtsInput(sysex([0x7f, 0x7f, 0x08, 0x02, 0, 2,
      61, 61, 0x40, 0, 62, 0x7f, 0x7f, 0x7f]));
    expect([...updates.keys()]).toEqual([61]);
    expect(updates.get(61)).toBeCloseTo(hzOf(61.5), 6);
  });

  it("reads the bank form in real-time and non-real-time", () => {
    for (const universal of [0x7e, 0x7f]) {
      const updates = parseMtsInput(sysex([universal, 0, 0x08, 0x07, 3, 5, 1, 64, 63, 0, 0]));
      expect(updates.get(64)).toBeCloseTo(hzOf(63), 6);
    }
  });

  it("reads a bulk dump of all 128 notes", () => {
    const entries = Array.from({ length: 128 }, (_, note) => [note, 0x20, 0]);
    const updates = parseMtsInput(sysex(buildBulkDumpMessage(127, 4, "Test", entries)));
    expect(updates.size).toBe(128);
    expect(updates.get(0)).toBeCloseTo(hzOf(0.25), 6);
    expect(updates.get(127)).toBeCloseTo(hzOf(127.25), 3);
  });

  it("reads scale/octave tuning in its 1-byte and 2-byte forms", () => {
    const oneByte = Array.from({ length: 12 }, (_, pc) => 64 + (pc === 4 ? -14 : 0));
    const one = parseMtsInput(sysex([0x7e, 0x7f, 0x08, 0x08, 3, 0x7f, 0x7f, ...oneByte]));
    expect(one.size).toBe(128);
    expect(one.get(64)).toBeCloseTo(hzOf(63.86), 6);
    expect(one.get(60)).toBeCloseTo(hzOf(60), 6);

    const twoByte = Array.from({ length: 12 }, (_, pc) => pc === 7 ? [0x50, 0] : [0x40, 0]).flat();
    const two = parseMtsInput(sysex([0x7f, 0x7f, 0x08, 0x09, 3, 0x7f, 0x7f, ...twoByte]));
    expect(two.get(67)).toBeCloseTo(hzOf(67.25), 6);
  });

  it("ignores other SysEx", () => {
    expect(parseMtsInput(sysex([0x00, 0x21, 0x50, 0, 0x01, 0x01]))).toBeNull();
    expect(parseMtsInput(sysex([0x7e, 0x7f, 0x06, 0x01]))).toBeNull();
    expect(parseMtsInput([0x90, 60, 100])).toBeNull();
  });
});
