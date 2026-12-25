import { exquisOctaveButtonRgb } from "../input/exquis-control-bindings.js";
import { SC_DISPLAY_ORDER, SC_LAYERS } from "../audio/supercollider-layers.js";
import { masterVolume, masterFloor } from "../audio/master-output.js";
import { bindingLabel, canvasControls, transportButtons } from "../input/workspace-bindings.js";
import { debugLog } from "../../debug/logging.js";
import { encodeCustomMode } from "./xl3-custom-mode.js";

// Faders 4-8 and buttons 4-8 follow the sidebar's SuperCollider order.
export const xlLayerOrder = SC_DISPLAY_ORDER;
const xlLayers = xlLayerOrder.map(index => SC_LAYERS[index]);
const xlLayerNames = xlLayers.map(layer => layer.label);

// Knob colours: RGB for DAW Control, palette index for the standalone layout.
const COLOURS = {
  off: { palette: 0x00 },
  cyan: { rgb: [0, 100, 127], palette: 0x25 },
  magenta: { rgb: [127, 0, 80], palette: 0x35 },
  orange: { rgb: [127, 55, 0], palette: 0x09 },
  yellow: { rgb: [127, 110, 0], palette: 0x0d },
  violet: { rgb: [50, 0, 127], palette: 0x2d },
  rose: { rgb: [127, 0, 35], palette: 0x39 },
  white: { rgb: [127, 127, 127], palette: 0x03 },
};

// Every control of the layout. short: the standalone label after its CC.
// Faders 1-8 send CC 5-12.
const mixer = [
  { id: "dsf_volume", label: "DSF Volume", short: "DSF Volume" },
  { id: "synth_volume", label: "Built-in Samples Volume", short: "Samples Volume" },
  { id: "fluidsynth_internal_volume", label: "FluidSynth Volume", short: "FluidS Volume", max: 127, step: 1 },
  ...xlLayers.map(layer => ({ id: layer.volumeKey, label: "SuperCollider " + layer.label, short: layer.label })),
];
const oledLabels = new Map([
  [transportButtons["play-snapshot"], "trigger snapshot"],
  [transportButtons["snap-on"], "Snap tuning on"],
  [transportButtons["snap-off"], "Snap tuning off"],
  [transportButtons["step-back"], "prev Snapshot"],
  [transportButtons["step-forward"], "next Snapshot"],
  [transportButtons["marker-back"], "prev Cue"],
  [transportButtons["marker-forward"], "next Cue"],
  [transportButtons["timed-start"], "transport start"],
  [transportButtons["stop-playback"], "Stop"],
  [transportButtons["timed-play"], "Play/Pause"],
  [transportButtons["timed-end"], "transport end"],
  ["Built-in Samples Volume", "Samples Volume"],
  ["Internal Sounds Volume", "Samples Volume"],
  ["Speed", "Seq Speed"],
  ["Pitch", "Seq Pitch"],
  ["Built-in Samples Instrument", "Choose Instrument"],
  ["Internal Sound", "Choose Instrument"],
  ["Release Envelope", "Release Env Mix"],
  ["Release Time", "Release Env Time"],
]);
// Encoders: top row CC 13-20, middle 21-28, bottom 29-36. Yellow marks the
// envelope controls.
const encoders = [
  { cc: 13, id: "dsf_partials", label: "DSF Partials", min: 1, max: 1024, step: 1, colour: "cyan", short: "DSF Partials" },
  { cc: 21, id: "dsf_timbre", label: "DSF Timbre", step: 0.001, colour: "cyan", short: "DSF Timbre" },
  { cc: 14, id: "select:instrument", label: "Built-in Samples Instrument", max: 127, step: 1, colour: "magenta", short: "Choose Instr" },
  { cc: 22, id: "sample_attack_ms", label: "Built-in Samples Attack", max: 1000, step: 1, colour: "yellow", short: "Samples Attack" },
  { cc: 30, id: "sample_release_ms", label: "Built-in Samples Release", max: 4000, step: 1, colour: "yellow", short: "Samples Rel" },
  { cc: 15, id: "select:fluid-program", label: "FluidSynth Preset", max: 127, step: 1, colour: "magenta", short: "FluidS Preset" },
  { cc: 23, id: "fluidsynth_internal_reverb", label: "FluidSynth Reverb", max: 127, step: 1, colour: "orange", short: "FluidS Reverb" },
  { cc: 24, id: "osc_brightness", label: "SuperCollider Brightness", colour: "cyan", short: "Brightness" },
  { cc: 17, id: "osc_releaseEnvelope", label: "Release Envelope", colour: "yellow", short: "Rel Env Mix" },
  { cc: 20, id: "transport:speed", label: "Speed", min: -1, max: 1, step: 0.001, colour: "violet", short: "Seq Speed" },
  { cc: 28, id: "transport:pitch", label: "Pitch", min: -1200, max: 1200, step: 1, colour: "rose", short: "Seq Pitch" },
  { cc: 25, id: "osc_releaseTime", label: "Release Time", min: 0.01, max: 4, step: 0.005, colour: "yellow", short: "Rel Env Time" },
  { cc: 36, id: masterVolume, label: "Master Volume", min: masterFloor, max: 12, step: 0.1, colour: "white", short: "Master Volume" },
];
// Buttons 1-8 (CC 37-44) switch engines and layers. name: the DAW display
// name; short: the standalone label before "mute".
const switches = [
  { id: "output_dsf", label: "DSF Oscillator", name: "DSF Osc", short: "DSF Osc" },
  { id: "output_sample", label: "Built-in Samples", name: "Samples", short: "Samples" },
  { id: "output_fluidsynth", label: "FluidSynth", name: "FluidSynth", short: "FluidS" },
  ...xlLayers.map(layer => ({ id: layer.enabledKey, label: "SuperCollider " + layer.label + " Enabled",
    name: layer.label, short: layer.label, layer: true })),
];
const switchTargets = switches.map(({ id }) => id);
const navigation = ["step-back", "step-forward", "marker-back", "marker-forward"];
const sideButtons = [[106, "octave-up"], [107, "octave-down"], [103, "snap-off"], [102, "snap-on"],
  [118, "snapshot"], [116, "play-snapshot"]];
const standaloneButtons = [...navigation, "timed-start", "stop-playback", "timed-play", "timed-end"]
  .map((action, index) => [45 + index, action]);
// Standalone palette colours for buttons 9-16 (CC 45-52); switches are green.
const SWITCH_PALETTE = 0x16;
const buttonPalette = new Map([[45, 0x2d], [46, 0x2d], [47, 0x09], [48, 0x09], [49, 0x02], [50, 0x05], [51, 0x15], [52, 0x02]]);

export function launchControlPreset(daw) {
  const name = daw ? "HEXATONE_DAW" : "HEXATONE";
  const source = (number, channel) => ({ controller: daw ? "xl3-daw" : "xl3-midi",
    device: "Launch Control XL 3 " + (daw ? "DAW" : "MIDI"), type: "CC", channel, number });
  return { name, menuLabel: daw ? "Novation XL3 HEXATONE DAW" : "Novation XL3 HEXATONE Standalone", description: [
      ...(daw ? ["Page up/down — octave up/down; Track left/right — Snap to Current Tuning off/on",
        "Play — hold current snapshot, release on lift; Record — take snapshot",
        "Encoder brightness follows knob position"] : []),
      "Faders 1–3 — DSF, Built-in Samples, FluidSynth volume",
      `Faders 4–8 — ${xlLayerNames.join(", ")} volume`,
      "Top knobs 1, 2, 3, 5 — DSF partials, Built-in Samples instrument, FluidSynth preset, Release Envelope (yellow)",
      "Middle knobs 1, 3, 4, 5 — DSF timbre, FluidSynth reverb, SuperCollider brightness, Release Time (yellow)",
      "Middle and bottom knobs 2 (yellow) — Built-in Samples attack and release",
      "Top and middle knobs 8 — Sequencer Speed and Pitch",
      "Bottom knob 8 — Master Volume",
      "Bottom knobs 1, 3–7 — reserved for Width",
      "Buttons 1–3 — DSF, Built-in Samples, FluidSynth on/off",
      `Buttons 4–8 — ${xlLayerNames.join(", ")} off/fader level`,
      "Buttons 9–10 (blue) — Previous / next snapshot",
      "Buttons 11–12 (amber) — Previous / next cue",
      "Buttons 13 and 16 (white) — Go to start / end",
      "Button 14 — Pause playback, then press again to return to the start or handoff point",
      ...(daw ? ["Button 14 LED — bright red when stopped, dim while playing, flashing while paused"] : []),
      "Button 15 — Timed Play/Pause",
    ].join("\n"),
    bindings: [
      ...mixer.map(({ id, label, min = 0, max = 1, step = 0.01 }, i) => ({
        target: { id, label, min, max, step }, source: source(5 + i, daw ? 16 : 1), low: min, high: max, mode: "linear",
      })),
      ...encoders.map(({ cc, id, label, min = 0, max = 1, step = 0.01 }) => ({
        target: { id, label, min, max, step }, source: source(cc, daw ? 16 : 1), low: min, high: max, mode: "linear",
      })),
      ...switches.map(({ id, label }, index) => ({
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
const knobColours = new Map(encoders.map(({ cc, colour }) => [cc, COLOURS[colour].rgb]));

// Idle and pressed colours for momentary controls in DAW Control.
const flashes = new Map([
  [45, [47, 45]], [46, [47, 45]], [47, [11, 9]], [48, [11, 9]],
  [49, [1, 3]], [50, [7, 6]], [52, [1, 3]],
  ...sideButtons.filter(([cc]) => cc !== 116).map(([cc]) => [cc, cc === 118 ? [7, 5] : [1, 3]]),
]);

// Encoders (CC 13-36) are endless in DAW Control and accept position feedback.
const isEncoder = cc => cc >= 13 && cc <= 36;
export const KNOB_QUIET_MS = 400;

export function isXlDawSource(source, input) {
  return source?.controller === "xl3-daw" || (input != null && source?.port === input.id);
}

export function openXlDaw(input, output, running, sysexEnabled, switchMask = 0, snap = false, octave = 0) {
  const send = bytes => { if (output.state !== "disconnected") output.send(bytes); };
  let playing = running;
  const light = (cc, colour) => send([0xb0, cc, colour]);
  const rgbLight = (cc, rgb) => send([0xf0, 0, 32, 41, 2, 21, 1, 83, cc, ...rgb, 0xf7]);
  const values = new Map();
  // Encoder position feedback: one binding per encoder (the first; others on
  // the same encoder still receive its input), when each encoder last moved,
  // and the binding, parameter value and position each was last placed at.
  let encoders = [];
  const turned = new Map();
  const placed = new Map();
  const header = [0xf0, 0, 32, 41, 2, 21];
  let labels = new Map();
  let buttonLabels = new Map();
  const writeLabel = (cc, name) => {
    // Arrangement 4 keeps the native numeric value. Touch and movement reveal it.
    send([...header, 4, cc, 0x64, 0xf7]);
    send([...header, 6, cc, 0, ...Array.from(name, char => char.charCodeAt(0)), 0xf7]);
  };
  const setBindings = bindings => {
    const owners = new Map();
    for (const binding of bindings) {
      const { source, mode } = binding;
      if (isXlDawSource(source, input) && source.type === "CC" && source.channel === 16 && isEncoder(source.number) &&
        (mode === "linear" || mode === "reverse") && !owners.has(source.number)) owners.set(source.number, binding);
    }
    encoders = [...owners.values()];
    if (!sysexEnabled) return;
    const next = new Map();
    buttonLabels = new Map();
    // A control shared by several bindings shows its first binding (for an
    // encoder, the same binding its position follows).
    for (const binding of bindings) {
      const { source, target } = binding;
      if (!isXlDawSource(source, input) || source.type !== "CC") continue;
      const display = source.channel === 16 && source.number >= 5 && source.number <= 36;
      if (display && (next.has(source.number) || (owners.has(source.number) && owners.get(source.number) !== binding))) continue;
      if (source.channel === 1 && buttonLabels.has(source.number)) continue;
      const displayLabel = (target.id && oledLabels.get(bindingLabel(target))) || oledLabels.get(target.label) || target.label;
      const name = displayLabel.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^ -~]/g, " ").trim();
      if (display) next.set(source.number, name);
      if (source.channel === 1) buttonLabels.set(source.number, { name, index: switchTargets.indexOf(target.id),
        transportStop: target.id === "recall:transport:stop-playback",
        octave: target.id === "recall:canvas:octave-up" || target.id === "recall:canvas:octave-down" });
    }
    for (let cc = 5; cc <= 36; cc++) {
      if (!next.get(cc)) next.set(cc, "Unassigned");
      if (labels.get(cc) !== next.get(cc)) writeLabel(cc, next.get(cc));
    }
    labels = next;
  };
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
  let pauseTimer = null;
  let stopState = running ? "playing" : "stopped";
  let pauseBright = false;
  let stopPressed = false;
  const paintStop = () => {
    if (stopPressed) {
      if (sysexEnabled) rgbLight(50, [127, 0, 0]);
      else light(50, 5);
    } else paintMomentary(50, stopState === "paused" ? pauseBright : stopState === "stopped");
  };
  const flashTimers = new Map();
  const paintArrow = cc => {
    const pressed = flashTimers.has(cc);
    if ((cc === 106 || cc === 107) && sysexEnabled) {
      rgbLight(cc, exquisOctaveButtonRgb(octave, cc === 106 ? 1 : -1, pressed));
    } else paintMomentary(cc, pressed);
  };
  const flashArrow = cc => {
    clearTimeout(flashTimers.get(cc));
    flashTimers.set(cc, setTimeout(() => {
      flashTimers.delete(cc);
      paintArrow(cc);
    }, 120));
    paintArrow(cc);
  };
  const switchEnabled = i => Boolean(switchMask & (1 << i));
  const paintSwitch = i => light(37 + i, switchEnabled(i) ? 22 : 0);
  let pendingButton;
  let displayTimer;
  const showButton = button => {
    let name = button.octave ? `Octave ${octave > 0 ? "+" : ""}${octave}` : button.name;
    if (button.transportStop) {
      if (stopState === "playing") return;
      name = stopState === "paused" ? "Paused" : "Stopped";
    }
    if (button.index >= 0) {
      const enabled = switchEnabled(button.index);
      const { layer, name: switchName } = switches[button.index];
      const state = layer ? (enabled ? "unmute" : "mute") : (enabled ? "Unmuted" : "Muted");
      name = switchName + " " + state;
    }
    send([...header, 4, 54, 1, 0xf7]);
    send([...header, 6, 54, 0, ...Array.from(name, char => char.charCodeAt(0)), 0xf7]);
    send([...header, 6, 54, 1, 0xf7]);
    send([...header, 4, 54, 127, 0xf7]);
  };
  const paint = () => {
    if (sysexEnabled) for (const cc of knobColours.keys()) paintKnob(cc, values.get(cc) ?? 0);
    for (const cc of flashes.keys()) {
      if ([102, 103, 106, 107].includes(cc)) paintArrow(cc);
      else if (cc === 50) paintStop();
      else paintMomentary(cc, false);
    }
    paintPlay(116, sidePlayPressed);
    for (let i = 0; i < 8; i++) paintSwitch(i);
    paintPlay(51, playing);
  };
  // The surface reports mode changes (B6 1E <mode>). Only a change made while
  // this window has focus counts as the user's choice to leave DAW Control: a
  // report while unfocused may follow another host's request.
  let userLeftDawControl = false;
  const receive = ({ data: [status, cc, value] }) => {
    if (status === 0xb6 && cc === 30) {
      const focused = typeof document === "undefined" || document.hasFocus?.() !== false;
      userLeftDawControl = focused && value !== 2;
      debugLog("xl3", "surface mode report", value, focused ? "(focused)" : "(unfocused)");
    }
    if (status === 0xbf && isEncoder(cc)) turned.set(cc, performance.now());
    if (status === 0xbf && isEncoder(cc) && values.get(cc) !== value) {
      values.set(cc, value);
      if (sysexEnabled && knobColours.has(cc)) paintKnob(cc, value);
    }
    if (status === 0xb6 && cc === 30 && value === 2) {
      paint();
      for (const [target, name] of labels) writeLabel(target, name);
    }
    if (status === 0xb0 && value > 0 && buttonLabels.has(cc)) {
      clearTimeout(displayTimer);
      const button = buttonLabels.get(cc);
      pendingButton = button.transportStop || button.octave || button.index >= 0 ? button : null;
      if (pendingButton) {
        // A synchronous binding can update the mask before or after this listener.
        displayTimer = setTimeout(() => {
          showButton(button);
          pendingButton = null;
        }, 32);
      } else showButton(button);
    }
    if (status === 0xb0 && [102, 103, 106, 107].includes(cc)) {
      if (value > 0) flashArrow(cc);
    } else if (status === 0xb0 && cc === 116) {
      sidePlayPressed = value > 0;
      paintPlay(116, sidePlayPressed);
    } else if (status === 0xb0 && cc === 50) {
      stopPressed = value > 0;
      paintStop();
    } else if (status === 0xb0 && flashes.has(cc)) paintMomentary(cc, value > 0);
  };
  input.addEventListener("midimessage", receive);
  const activate = () => {
    userLeftDawControl = false;
    // Another host may have moved the encoders: place them all again.
    for (let cc = 13; cc <= 36; cc++) values.delete(cc);
    placed.clear();
    debugLog("xl3", "enter DAW Control", { input: input.name, output: output.name, outputState: output.state });
    send([0x9f, 12, 127]);
    send([0xb6, 30, 2]);
    paint();
    for (const [target, name] of labels) writeLabel(target, name);
  };
  activate();
  // DAW mode has no keepalive: it lasts until a host disables it, for example
  // another Hexatone window closing or a DAW taking the port. Re-enter it when
  // this page returns, unless the user chose another mode on the unit here.
  const recover = reason => {
    if (userLeftDawControl) {
      debugLog("xl3", "recovery skipped: mode chosen on the unit", reason);
      return;
    }
    debugLog("xl3", "recovery", reason);
    activate();
  };
  // Endless encoders adopt a position the host sends, so a knob continues
  // from its parameter's current value instead of jumping or picking up.
  // An encoder is placed when its parameter or its position changed since it
  // was last placed (or its position is unknown) and it has been still for
  // KNOB_QUIET_MS: a
  // value read while it turns may lag its latest steps and pull it back. A
  // change made while it turns stays pending until it is still. readValue
  // gives a binding's parameter value; positionFor(binding, value, current)
  // the CC position for it. Returns the [source, position] pairs sent.
  const placeEncoders = (readValue, positionFor, now = performance.now()) => {
    const moved = [];
    for (const binding of encoders) {
      const cc = binding.source.number;
      if (now - (turned.get(cc) ?? -Infinity) < KNOB_QUIET_MS) continue;
      const value = readValue(binding);
      const current = values.get(cc) ?? null;
      const last = placed.get(cc);
      if (current != null && last?.binding === binding && Object.is(last.value, value) && last.position === current) continue;
      const position = positionFor(binding, value, current);
      if (position == null) continue;
      placed.set(cc, { binding, value, position });
      if (position === current) continue;
      values.set(cc, position);
      send([0xbf, cc, position]);
      if (sysexEnabled && knobColours.has(cc)) paintKnob(cc, position);
      moved.push([binding.source, position]);
    }
    return moved;
  };
  return { activate, recover, setBindings, placeEncoders, knobValue: cc => values.get(cc) ?? null, setOctave(next) {
    if (octave === next) return;
    octave = next;
    if (pendingButton?.octave) {
      clearTimeout(displayTimer);
      showButton(pendingButton);
      pendingButton = null;
    }
    paintArrow(106);
    paintArrow(107);
  }, setStopState(next) {
    if (next === stopState) return;
    stopState = next;
    const stopButton = buttonLabels.get(50);
    if (pendingButton?.transportStop || stopButton?.transportStop) {
      if (pendingButton?.transportStop) {
        clearTimeout(displayTimer);
        pendingButton = null;
      }
      showButton({ transportStop: true });
    }
    clearInterval(pauseTimer);
    pauseBright = next === "paused";
    paintStop();
    pauseTimer = pauseBright ? setInterval(() => {
      pauseBright = !pauseBright;
      paintStop();
    }, 350) : null;
  }, setPlaying(value) {
    if (playing !== value) { playing = value; paintPlay(51, playing); }
  }, setSnap(next) {
    if (snap === next) return;
    snap = next;
    paintPlay(51, playing);
    paintPlay(116, sidePlayPressed);
  }, setSwitchMask(next) {
    const changed = switchMask ^ next;
    switchMask = next;
    if (pendingButton && pendingButton.index >= 0 && (changed & (1 << pendingButton.index))) {
      clearTimeout(displayTimer);
      showButton(pendingButton);
      pendingButton = null;
    }
    for (let i = 0; i < 8; i++) if (changed & (1 << i)) paintSwitch(i);
  }, close() {
    debugLog("xl3", "leave DAW mode");
    clearInterval(pauseTimer);
    clearTimeout(displayTimer);
    for (const timer of flashTimers.values()) clearTimeout(timer);
    input.removeEventListener("midimessage", receive);
    send([0x9f, 12, 0]);
  } };
}

// The standalone custom mode the Bind tab offers for download, built from the
// same controls as the bindings: tools/controllers/write-xl3-layout.mjs writes it.
export function launchControlStandaloneLayout() {
  const knobs = new Map(encoders.map(knob => [knob.cc, knob]));
  const transport = new Map(standaloneButtons.map(([cc, action]) => [cc, oledLabels.get(transportButtons[action])]));
  const controls = [];
  for (let cc = 13; cc <= 36; cc++) {
    const knob = knobs.get(cc);
    controls.push({ control: cc + 3, cc, colour: COLOURS[knob?.colour ?? "off"].palette, label: knob ? `CC${cc} ${knob.short}` : "" });
  }
  mixer.forEach(({ short }, i) => controls.push({ control: 0x28 + i, cc: 5 + i, colour: 0, label: `CC${5 + i} ${short}` }));
  switches.forEach(({ short }, i) => controls.push({ control: 0x30 + i, cc: 37 + i, colour: SWITCH_PALETTE, button: true,
    label: `CC${37 + i} ${short} mute` }));
  for (let cc = 45; cc <= 52; cc++)
    controls.push({ control: cc + 11, cc, colour: buttonPalette.get(cc), button: true, label: `CC${cc} ${transport.get(cc)}` });
  return encodeCustomMode("HEXATONE", controls);
}
