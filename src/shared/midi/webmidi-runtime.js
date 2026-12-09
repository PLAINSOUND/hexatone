/**
 * WebMidi.js on demand.
 *
 * MIDI is optional, so the WebMidi.js library (about 66 kB) loads only when
 * MIDI is enabled. `WebMidi` here has the library's API: before the library
 * has loaded it reports no ports and is not enabled, and `enable()` loads it
 * first. Every port lookup in Hexatone happens after `enable()` resolves.
 */

let library = null;
let loading = null;

export function loadWebMidi() {
  loading ??= import("webmidi")
    .then(module => (library = module.WebMidi))
    .catch(error => { loading = null; throw error; });
  return loading;
}

export const isWebMidiLoaded = () => library !== null;

const noListener = { remove() {} };
const inert = {
  enabled: false,
  supported: typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function",
  inputs: [],
  outputs: [],
  interface: null,
  sysexEnabled: false,
  getInputById: () => false,
  getOutputById: () => false,
  getInputByName: () => false,
  getOutputByName: () => false,
  addListener: () => noListener,
  removeListener: () => {},
  hasListener: () => false,
  disable: async () => {},
};

export const WebMidi = new Proxy({}, {
  get(_, property) {
    if (library) {
      const value = library[property];
      return typeof value === "function" ? value.bind(library) : value;
    }
    if (property === "enable") return options => loadWebMidi().then(loaded => loaded.enable(options));
    return inert[property];
  },
  set(_, property, value) {
    // Tests and diagnostics may assign properties; keep them on the library.
    if (library) library[property] = value;
    else inert[property] = value;
    return true;
  },
});
