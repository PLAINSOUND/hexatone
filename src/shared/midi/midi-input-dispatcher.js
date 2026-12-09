/**
 * One raw MIDI listener per native input port.
 *
 * WebMidi.js builds a Message, several event copies and a Note object for
 * every incoming message and runs it through sixteen channel emitters. On a
 * dense MPE stream that is thousands of short-lived objects per second. This
 * dispatcher reads the bytes of the native `midimessage` event once and calls
 * the registered handlers with small events that keep the fields Hexatone
 * reads from WebMidi.js events:
 *
 *   { type, timestamp, data, message: { type, channel, command, data, dataBytes },
 *     note?: { number, rawAttack, rawRelease } }
 *
 * Semantics follow WebMidi.js 3.1: channels are 1-16, and a note-on with
 * velocity 0 is delivered as a note-off with rawRelease 0.
 *
 * While a port has subscribers, WebMidi.js's own native callback is gated: it
 * only runs when something still listens through the WebMidi.js Input (or one
 * of its channels), so nothing is parsed twice. WebMidi.js stays in charge of
 * port listing and output.
 */

const CHANNEL_TYPES = [
  "noteoff", // 0x8n
  "noteon", // 0x9n
  "keyaftertouch", // 0xAn
  "controlchange", // 0xBn
  "programchange", // 0xCn
  "channelaftertouch", // 0xDn
  "pitchbend", // 0xEn
];

// Input-level WebMidi.js events that are about the port, not its messages.
const PORT_STATE_EVENTS = new Set(["opened", "closed", "connected", "disconnected"]);

const ports = new WeakMap();

/** The native MIDIInput behind a WebMidi.js Input, or the port itself if native. */
export function nativeMidiInput(input) {
  if (!input) return null;
  const native = input._midiInput ?? input;
  return typeof native.addEventListener === "function" ? native : null;
}

function emitterHasListeners(emitter, ignored) {
  const map = emitter?.eventMap;
  if (!map) return false;
  for (const name in map) {
    if (ignored?.has(name)) continue;
    if (map[name]?.length > 0) return true;
  }
  return false;
}

/** True when anything listens to messages through a WebMidi.js Input. */
export function webMidiInputHasMessageListeners(input) {
  if (!input) return false;
  if (emitterHasListeners(input, PORT_STATE_EVENTS)) return true;
  const channels = input.channels;
  if (channels) {
    for (let i = 0; i < channels.length; i++) {
      if (emitterHasListeners(channels[i])) return true;
    }
  }
  return (input._forwarders?.length ?? 0) > 0;
}

/** Parse one native MIDI message into a WebMidi.js-compatible event. */
export function parseMidiMessage(data, timestamp) {
  const status = data?.[0];
  if (status === undefined) return null;
  if (status === 0xf0) {
    return {
      type: "sysex",
      timestamp,
      data,
      message: { type: "sysex", channel: undefined, command: 0xf0, data, dataBytes: undefined },
    };
  }
  if (status < 0x80 || status >= 0xf0) return null;
  const command = status >> 4;
  const channel = (status & 0x0f) + 1;
  const data1 = data[1];
  const data2 = data[2];
  let type = CHANNEL_TYPES[command - 8];
  let note;
  if (type === "noteon" && data2 === 0) type = "noteoff";
  if (type === "noteon") note = { number: data1, rawAttack: data2, rawRelease: 0 };
  else if (type === "noteoff") note = { number: data1, rawAttack: 0, rawRelease: data2 };
  const event = {
    type,
    timestamp,
    data,
    message: {
      type: CHANNEL_TYPES[command - 8],
      channel,
      command,
      data,
      dataBytes: data2 === undefined ? [data1] : [data1, data2],
    },
  };
  if (note) event.note = note;
  return event;
}

function portState(native, input) {
  let state = ports.get(native);
  if (state) return state;
  const subscribers = new Set();
  state = {
    subscribers,
    listener: null,
    gate: null,
    original: null,
    input,
  };
  state.listener = (nativeEvent) => {
    const data = nativeEvent.data;
    let parsed;
    for (const subscriber of subscribers) {
      if (subscriber.message) subscriber.message(nativeEvent);
      const handlers = subscriber.handlers;
      if (!handlers) continue;
      if (parsed === undefined) parsed = parseMidiMessage(data, nativeEvent.timeStamp);
      if (!parsed) continue;
      const handler = handlers[parsed.type];
      if (handler) handler(parsed);
    }
  };
  ports.set(native, state);
  return state;
}

function installGate(native, state) {
  const input = state.input;
  const original = native.onmidimessage;
  if (!input || input === native || typeof original !== "function") return;
  state.original = original;
  state.gate = function gatedWebMidiMessage(event) {
    if (webMidiInputHasMessageListeners(input)) original.call(this, event);
  };
  native.onmidimessage = state.gate;
}

function removeGate(native, state) {
  if (state.gate && native.onmidimessage === state.gate) native.onmidimessage = state.original;
  state.gate = null;
  state.original = null;
}

/**
 * Register handlers for one input port.
 *
 * @param input WebMidi.js Input or native MIDIInput
 * @param subscriber `{ handlers: { noteon, noteoff, ... }, message(nativeEvent) }`;
 *   `handlers` get parsed events, `message` gets the native event unchanged.
 * @returns unsubscribe function, or null when the input has no native port
 */
export function subscribeMidiInput(input, subscriber) {
  const native = nativeMidiInput(input);
  if (!native) return null;
  const state = portState(native, input);
  if (state.input === native && input !== native) state.input = input;
  const entry = { handlers: subscriber.handlers ?? null, message: subscriber.message ?? null };
  if (state.subscribers.size === 0) {
    native.addEventListener("midimessage", state.listener);
    installGate(native, state);
  }
  state.subscribers.add(entry);
  let active = true;
  const unsubscribe = () => {
    if (!active) return;
    active = false;
    state.subscribers.delete(entry);
    if (state.subscribers.size > 0) return;
    try {
      native.removeEventListener("midimessage", state.listener);
    } catch {
      // The port may already be gone.
    }
    removeGate(native, state);
    ports.delete(native);
  };
  unsubscribe.native = native;
  unsubscribe.isActive = () => active && ports.get(native) === state && state.subscribers.has(entry);
  return unsubscribe;
}
