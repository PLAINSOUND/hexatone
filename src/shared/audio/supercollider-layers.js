// The SuperCollider layers, in engine order. Settings keys, OSC ports, node
// IDs, SuperSonic groups, SynthDefs and controller layouts all derive from
// this list. Engine order is stable (it fixes ports and stored settings);
// displayOrder sets the sidebar and controller order.
//
// id: settings and sound-file name; synthDef: the hexlab_<synthDef> SynthDef
// (and the server's SynthDef name); port: the layer's scsynth server;
// releaseControls: follows Release Envelope and Release Time (Saw keeps its
// natural release).
// Kept free of imports so the Node asset tools can load it.
export const SC_LAYERS = Object.freeze([
  { id: "pluck", label: "Pluck", synthDef: "pluck", port: 57101, nodeBase: 100000, defaultVolume: 0.5, displayOrder: 0, releaseControls: true },
  { id: "buzz", label: "Buzz", synthDef: "string", port: 57102, nodeBase: 300000, defaultVolume: 0.5, displayOrder: 3, releaseControls: true },
  { id: "formant", label: "Formant", synthDef: "formant", port: 57103, nodeBase: 500000, defaultVolume: 0.5, displayOrder: 4, releaseControls: true },
  { id: "saw", label: "Saw", synthDef: "tone", port: 57104, nodeBase: 700000, defaultVolume: 0.5, displayOrder: 1, releaseControls: false },
  // Reed is silent unless a sound or its fader turns it up.
  { id: "reed", label: "Reed", synthDef: "reed", port: 57105, nodeBase: 900000, defaultVolume: 0, displayOrder: 2, releaseControls: true },
].map((layer, index) => Object.freeze({
  ...layer,
  index,
  group: 9100 + index,
  volumeKey: "osc_volume_" + layer.id,
  enabledKey: "osc_enabled_" + layer.id,
  soundKey: "sc_" + layer.id,
})));

// Layer faders use a squared law, like FluidSynth's CC7 (40·log10): halving
// the fader lowers the level by 12 dB. 0.5 keeps the level the linear fader
// gave (0.5); full is 6 dB above the old maximum.
export const SC_FADER_TOP_GAIN = 2;
/** The SynthDef `vol` for a layer fader position (0-1). */
export const scLayerGain = position => SC_FADER_TOP_GAIN * position * position;

/** Engine indices in display order (sidebar faders, controller faders and buttons). */
export const SC_DISPLAY_ORDER = Object.freeze(
  [...SC_LAYERS].sort((a, b) => a.displayOrder - b.displayOrder).map(layer => layer.index));

export const SC_SYNTH_DEFS = Object.freeze(SC_LAYERS.map(layer => layer.synthDef));
export const SC_LAYER_PORTS = Object.freeze(SC_LAYERS.map(layer => layer.port));
export const SC_DEFAULT_VOLUMES = Object.freeze(SC_LAYERS.map(layer => layer.defaultVolume));

const releaseSynthDefs = new Set(SC_LAYERS.filter(layer => layer.releaseControls).map(layer => layer.synthDef));
/** Whether a layer's SynthDef follows Release Envelope and Release Time. */
export const followsReleaseControls = synthDef => releaseSynthDefs.has(synthDef);
