import { layerSwitches } from "../audio/layer-switches.js";
import { masterVolume, masterFloor, masterMute } from "../audio/master-output.js";
import { canvasControls, transportButtons } from "../input/workspace-bindings.js";

const mixer = [
  ["dsf_volume", "DSF Volume"], ["synth_volume", "Internal Sounds Volume"],
  ["fluidsynth_internal_volume", "FluidSynth Volume", 0, 127, 1],
  ...["Pluck", "Buzz", "Formant", "Saw"].map(name => ["osc_volume_" + name.toLowerCase(), "SuperSonic " + name]),
  [masterVolume, "Master Volume", masterFloor, 12, 0.1],
];
const encoders = [
  [13, "dsf_partials", "DSF Partials", 1, 1024, 1],
  [21, "dsf_timbre", "DSF Timbre", 0, 1, 0.001],
  [14, "select:instrument", "Internal Sound", 0, 127, 1],
  [15, "select:fluid-program", "FluidSynth Preset", 0, 127, 1],
  [23, "fluidsynth_internal_reverb", "FluidSynth Reverb", 0, 127, 1],
  [24, "osc_brightness", "SuperSonic Brightness", 0, 1, 0.01],
  [17, "osc_quick_release", "Release Envelope", 0, 1, 0.01],
  [20, "transport:speed", "Speed", -1, 1, 0.001],
  [28, "transport:pitch", "Pitch", -1200, 1200, 1],
  [25, "osc_quick_release_time", "Release Time", 0.01, 4, 0.005],
];
const navigation = ["step-back", "step-forward", "marker-back", "marker-forward"];
const sideButtons = [[106, "octave-up"], [107, "octave-down"], [103, "snap-off"], [102, "snap-on"],
  [118, "snapshot"], [116, "play-snapshot"]];
const standaloneButtons = [...navigation, "timed-start", "stop-playback", "timed-play", "timed-end"]
  .map((action, index) => [45 + index, action]);

export function launchControlPreset(daw) {
  const name = daw ? "HEXATONE_DAW" : "HEXATONE";
  const source = (number, channel) => ({ controller: daw ? "xl3-daw" : "xl3-midi",
    device: "Launch Control XL 3 " + (daw ? "DAW" : "MIDI"), type: "CC", channel, number });
  const layers = ["Pluck", "Buzz", "Formant", "Saw"];
  const switches = [["output_dsf", "DSF Oscillator"], ["output_sample", "Internal Sounds"], ["output_fluidsynth", "FluidSynth"],
    ...layerSwitches.map((id, i) => [id, "SuperSonic " + layers[i] + " enabled"]), [masterMute, "Master Mute"]];
  return { name, menuLabel: daw ? "Novation XL3 HEXATONE DAW" : "Novation XL3 HEXATONE Standalone", description: [
      ...(daw ? ["Page up/down — octave up/down; Track left/right — Snap to Current Tuning off/on",
        "Play — hold current snapshot, release on lift; Record — take snapshot",
        "Encoder brightness follows knob position"] : []),
      "Faders 1–3 — DSF, Internal Sounds, FluidSynth volume",
      "Faders 4–7 — Pluck, Buzz, Formant, Saw volume",
      "Fader 8 — Master Volume",
      "Top knobs 1, 2, 3, 5 — DSF partials, Internal Sound, FluidSynth preset, Release Envelope",
      "Middle knobs 1, 3, 4, 5 — DSF timbre, FluidSynth reverb, SuperSonic brightness, Release Time",
      "Top and middle knobs 8 — Sequencer Speed and Pitch",
      "Bottom knobs — reserved for Width",
      "Buttons 1–3 — DSF, Internal Sounds, FluidSynth on/off",
      "Buttons 4–7 — Pluck, Buzz, Formant, Saw off/fader level",
      "Button 8 — Master Mute",
      "Buttons 9–10 (blue) — Previous / next snapshot",
      "Buttons 11–12 (amber) — Previous / next cue",
      "Buttons 13 and 16 (white) — Go to start / end",
      "Button 14 — Stop timed playback, cue or snapshot (red)",
      "Button 15 — Timed Play/Pause",
    ].join("\n"),
    bindings: [
      ...mixer.map(([id, label, min = 0, max = 1, step = 0.01], i) => ({
        target: { id, label, min, max, step }, source: source(5 + i, daw ? 16 : 1), low: min, high: max, mode: "linear",
      })),
      ...encoders.map(([cc, id, label, min, max, step]) => ({
        target: { id, label, min, max, step }, source: source(cc, daw ? 16 : 1), low: min, high: max, mode: "linear",
        ...(id === "dsf_partials" ? { curve: "partials" } : {}),
      })),
      ...switches.map(([id, label], index) => ({
        target: { id, label, min: 0, max: 1, step: 1 }, source: source(37 + index, 1), low: 0, high: 1, mode: "toggle",
      })),
      ...(daw ? [...standaloneButtons, ...sideButtons] : standaloneButtons).map(([cc, action]) => ({
        target: { id: Object.hasOwn(canvasControls, action) ? "recall:canvas:" + action : "recall:transport:" + action,
          label: transportButtons[action] ?? canvasControls[action], min: 0, max: 1, step: 1 },
        source: source(cc, 1), low: 0, high: 1, mode: "recall",
      })),
    ] };
}

export function xlPorts(ports) {
  const result = {};
  for (const port of ports?.values() ?? []) {
    if (port.state === "disconnected" || !/(?:launch\s*control\s*xl|lcxl)\s*(?:mk\s*)?3/i.test(port.name)) continue;
    const daw = /daw|midi(?:in|out)2|port\s*2/i.test(port.name);
    result[daw ? "xl3-daw" : "xl3-midi"] ??= port;
  }
  return result;
}

// Novation's USB DAW protocol uses ordinary channel messages for mode and palette LEDs.
const knobColours = new Map([
  [13, [0, 100, 127]], [21, [0, 100, 127]], [24, [0, 100, 127]],
  [14, [127, 0, 80]], [15, [127, 0, 80]],
  [17, [127, 55, 0]], [23, [127, 55, 0]], [25, [127, 55, 0]],
  [20, [50, 0, 127]], [28, [127, 0, 35]],
]);

// Idle and pressed colours for momentary controls in DAW Control.
const flashes = new Map([
  [45, [47, 45]], [46, [47, 45]], [47, [11, 9]], [48, [11, 9]],
  [49, [1, 3]], [50, [7, 6]], [52, [1, 3]],
  ...sideButtons.filter(([cc]) => cc !== 116).map(([cc]) => [cc, cc === 118 ? [7, 5] : [1, 3]]),
]);

export function openXlDaw(input, output, running, sysexEnabled, switchMask = 0, snap = false) {
  const send = bytes => { if (output.state !== "disconnected") output.send(bytes); };
  let playing = running;
  const light = (cc, colour) => send([0xb0, cc, colour]);
  const rgbLight = (cc, rgb) => send([0xf0, 0, 32, 41, 2, 21, 1, 83, cc, ...rgb, 0xf7]);
  const values = new Map();
  let sidePlayPressed = false;
  const paintPlay = (cc, active) => {
    if (snap) {
      if (sysexEnabled) rgbLight(cc, active ? [103, 127, 0] : [33, 41, 0]);
      else light(cc, active ? 13 : 14);
    } else if (!active && sysexEnabled) rgbLight(cc, [4, 18, 5]);
    else light(cc, active ? 21 : 27);
  };
  const paintKnob = (cc, value) => {
    const level = 0.035 + 0.965 * value / 127;
    const rgb = knobColours.get(cc).map(component => Math.round(component * level));
    rgbLight(cc, rgb);
  };
  const paintMomentary = (cc, pressed) => {
    if (cc === 50 && sysexEnabled) rgbLight(cc, pressed ? [88, 0, 0] : [24, 0, 0]);
    else light(cc, flashes.get(cc)[Number(pressed)]);
  };
  const paintSwitch = i => {
    const active = Boolean(switchMask & (1 << i));
    const enabled = i === 7 ? !active : active; // Button 8 stores mute, while 1–7 store enable.
    light(37 + i, enabled ? 22 : 0);
  };
  const paint = () => {
    if (sysexEnabled) for (const cc of knobColours.keys()) paintKnob(cc, values.get(cc) ?? 0);
    for (const cc of flashes.keys()) paintMomentary(cc, false);
    paintPlay(116, sidePlayPressed);
    for (let i = 0; i < 8; i++) paintSwitch(i);
    paintPlay(51, playing);
  };
  const receive = ({ data: [status, cc, value] }) => {
    if (sysexEnabled && status === 0xbf && knobColours.has(cc) && values.get(cc) !== value) {
      values.set(cc, value);
      paintKnob(cc, value);
    }
    if (status === 0xb6 && cc === 30 && value === 2) paint();
    if (status === 0xb0 && cc === 116) {
      sidePlayPressed = value > 0;
      paintPlay(116, sidePlayPressed);
    } else if (status === 0xb0 && flashes.has(cc)) paintMomentary(cc, value > 0);
  };
  input.addEventListener("midimessage", receive);
  send([0x9f, 12, 127]);
  send([0xb6, 30, 2]);
  paint();
  return { setPlaying(value) {
    if (playing !== value) { playing = value; paintPlay(51, playing); }
  }, setSnap(next) {
    if (snap === next) return;
    snap = next;
    paintPlay(51, playing);
    paintPlay(116, sidePlayPressed);
  }, setSwitchMask(next) {
    const changed = switchMask ^ next;
    switchMask = next;
    for (let i = 0; i < 8; i++) if (changed & (1 << i)) paintSwitch(i);
  }, close() {
    input.removeEventListener("midimessage", receive);
    send([0x9f, 12, 0]);
  } };
}
