import { describe, expect, it, vi } from "vitest";
import {
  nativeMidiInput,
  parseMidiMessage,
  subscribeMidiInput,
  webMidiInputHasMessageListeners,
} from "./midi-input-dispatcher.js";

class FakePort extends EventTarget {
  onmidimessage = null;
}

function send(port, bytes, timeStamp = 0) {
  const event = new Event("midimessage");
  Object.defineProperty(event, "data", { value: new Uint8Array(bytes) });
  Object.defineProperty(event, "timeStamp", { value: timeStamp });
  port.dispatchEvent(event);
  port.onmidimessage?.(event);
  return event;
}

describe("parseMidiMessage", () => {
  it("matches WebMidi.js note semantics", () => {
    expect(parseMidiMessage(new Uint8Array([0x93, 60, 100]), 5)).toMatchObject({
      type: "noteon", timestamp: 5,
      message: { type: "noteon", channel: 4, dataBytes: [60, 100] },
      note: { number: 60, rawAttack: 100, rawRelease: 0 },
    });
    expect(parseMidiMessage(new Uint8Array([0x90, 60, 0]), 0)).toMatchObject({
      type: "noteoff", note: { number: 60, rawAttack: 0, rawRelease: 0 },
    });
    expect(parseMidiMessage(new Uint8Array([0x8f, 61, 40]), 0)).toMatchObject({
      type: "noteoff", message: { channel: 16 }, note: { number: 61, rawRelease: 40 },
    });
  });

  it("parses expression, channel pressure and sysex", () => {
    expect(parseMidiMessage(new Uint8Array([0xe1, 0, 64]), 0)).toMatchObject({
      type: "pitchbend", message: { channel: 2, dataBytes: [0, 64] },
    });
    expect(parseMidiMessage(new Uint8Array([0xd0, 90]), 0)).toMatchObject({
      type: "channelaftertouch", message: { dataBytes: [90] },
    });
    expect(parseMidiMessage(new Uint8Array([0xb0, 74, 3]), 0).type).toBe("controlchange");
    expect(parseMidiMessage(new Uint8Array([0xa0, 60, 3]), 0).type).toBe("keyaftertouch");
    const sysex = new Uint8Array([0xf0, 0x7f, 0, 8, 2, 0xf7]);
    expect(parseMidiMessage(sysex, 0)).toMatchObject({ type: "sysex", message: { data: sysex } });
    expect(parseMidiMessage(new Uint8Array([0xf8]), 0)).toBeNull();
    expect(parseMidiMessage(new Uint8Array([]), 0)).toBeNull();
  });
});

describe("subscribeMidiInput", () => {
  it("uses one native listener for all subscribers and restores WebMidi.js on the last unsubscribe", () => {
    const native = new FakePort();
    const add = vi.spyOn(native, "addEventListener");
    const original = vi.fn();
    native.onmidimessage = original;
    const input = { _midiInput: native, eventMap: {}, channels: [] };
    expect(nativeMidiInput(input)).toBe(native);

    const noteon = vi.fn();
    const raw = vi.fn();
    const offNotes = subscribeMidiInput(input, { handlers: { noteon } });
    const offRaw = subscribeMidiInput(input, { message: raw });
    expect(add).toHaveBeenCalledTimes(1);

    const event = send(native, [0x90, 60, 1], 12);
    expect(noteon).toHaveBeenCalledWith(expect.objectContaining({ timestamp: 12, note: expect.objectContaining({ number: 60 }) }));
    expect(raw).toHaveBeenCalledWith(event);
    expect(original).not.toHaveBeenCalled();

    input.eventMap.midimessage = [{}];
    send(native, [0x90, 61, 1]);
    expect(original).toHaveBeenCalledTimes(1);
    input.eventMap.midimessage = [];

    offNotes();
    expect(offRaw.isActive()).toBe(true);
    expect(offNotes.isActive()).toBe(false);
    offRaw();
    expect(native.onmidimessage).toBe(original);
    send(native, [0x90, 62, 1]);
    expect(noteon).toHaveBeenCalledTimes(2);
    expect(raw).toHaveBeenCalledTimes(2);
  });

  it("ignores port-state listeners when deciding whether WebMidi.js must parse", () => {
    const input = { eventMap: { opened: [{}], closed: [{}] }, channels: [undefined, { eventMap: {} }] };
    expect(webMidiInputHasMessageListeners(input)).toBe(false);
    input.channels[1].eventMap.noteon = [{}];
    expect(webMidiInputHasMessageListeners(input)).toBe(true);
  });

  it("lets a capture listener (MIDI learn) stop notes before they reach handlers", () => {
    const native = new FakePort();
    const noteon = vi.fn();
    const off = subscribeMidiInput(native, { handlers: { noteon } });
    native.addEventListener("midimessage", (event) => event.stopImmediatePropagation(), true);
    const event = new Event("midimessage");
    Object.defineProperty(event, "data", { value: new Uint8Array([0x90, 60, 1]) });
    native.dispatchEvent(event);
    expect(noteon).not.toHaveBeenCalled();
    off();
  });

  it("returns null without a native port", () => {
    expect(subscribeMidiInput({ addListener() {} }, { handlers: {} })).toBeNull();
  });
});
