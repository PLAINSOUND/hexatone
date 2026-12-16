import { exquisOctaveButtonRgb } from "../input/exquis-control-bindings.js";
import { layerSwitches } from "../audio/layer-switches.js";
import { masterVolume, masterFloor, masterMute } from "../audio/master-output.js";
import { bindingLabel, canvasControls, transportButtons } from "../input/workspace-bindings.js";
import { debugLog } from "../../debug/logging.js";

const mixer = [
  ["dsf_volume", "DSF Volume"], ["synth_volume", "Internal Sounds Volume"],
  ["fluidsynth_internal_volume", "FluidSynth Volume", 0, 127, 1],
  ...["Pluck", "Buzz", "Formant", "Saw"].map(name => ["osc_volume_" + name.toLowerCase(), "SuperSonic " + name]),
  [masterVolume, "Master Volume", masterFloor, 12, 0.1],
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
  ["Internal Sounds Volume", "Int Samples Vol"],
  ["Speed", "Seq Speed"],
  ["Pitch", "Seq Pitch"],
  ["Internal Sound", "Choose Instrument"],
  ["Release Envelope", "Release Env Mix"],
  ["Release Time", "Release Env Time"],
]);
const encoders = [
  [13, "dsf_partials", "DSF Partials", 1, 1024, 1],
  [21, "dsf_timbre", "DSF Timbre", 0, 1, 0.001],
  [14, "select:instrument", "Internal Sound", 0, 127, 1],
  [15, "select:fluid-program", "FluidSynth Preset", 0, 127, 1],
  [23, "fluidsynth_internal_reverb", "FluidSynth Reverb", 0, 127, 1],
  [24, "osc_brightness", "SuperSonic Brightness", 0, 1, 0.01],
  [17, "osc_releaseEnvelope", "Release Envelope", 0, 1, 0.01],
  [20, "transport:speed", "Speed", -1, 1, 0.001],
  [28, "transport:pitch", "Pitch", -1200, 1200, 1],
  [25, "osc_releaseTime", "Release Time", 0.01, 4, 0.005],
];
const switchTargets = ["output_dsf", "output_sample", "output_fluidsynth", ...layerSwitches, masterMute];
const switchNames = ["DSF Osc", "Int Samples", "FluidSynth", "Pluck", "Buzz", "Formant", "Saw", "Master"];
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
  const switches = [["output_dsf", "DSF Oscillator"], ["output_sample", "Internal Samples"], ["output_fluidsynth", "FluidSynth"],
    ...layerSwitches.map((id, i) => [id, "SuperSonic " + layers[i] + " Enabled"]), [masterMute, "Master Mute"]];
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
      "Button 14 — Pause playback, then press again to return to the start or handoff point",
      ...(daw ? ["Button 14 LED — bright red when stopped, dim while playing, flashing while paused"] : []),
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

export function isXlDawSource(source, input) {
  return source?.controller === "xl3-daw" || (input != null && source?.port === input.id);
}

export function openXlDaw(input, output, running, sysexEnabled, switchMask = 0, snap = false, octave = 0) {
  const send = bytes => { if (output.state !== "disconnected") output.send(bytes); };
  let playing = running;
  const light = (cc, colour) => send([0xb0, cc, colour]);
  const rgbLight = (cc, rgb) => send([0xf0, 0, 32, 41, 2, 21, 1, 83, cc, ...rgb, 0xf7]);
  const values = new Map();
  const header = [0xf0, 0, 32, 41, 2, 21];
  let labels = new Map();
  let buttonLabels = new Map();
  const writeLabel = (cc, name) => {
    // Arrangement 4 keeps the native numeric value. Touch and movement reveal it.
    send([...header, 4, cc, 0x64, 0xf7]);
    send([...header, 6, cc, 0, ...Array.from(name, char => char.charCodeAt(0)), 0xf7]);
  };
  const setBindings = bindings => {
    if (!sysexEnabled) return;
    const next = new Map();
    buttonLabels = new Map();
    for (const { source, target } of bindings) {
      if (!isXlDawSource(source, input) || source.type !== "CC") continue;
      const displayLabel = (target.id && oledLabels.get(bindingLabel(target))) || oledLabels.get(target.label) || target.label;
      const name = displayLabel.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^ -~]/g, " ").trim();
      if (source.channel === 16 && source.number >= 5 && source.number <= 36) next.set(source.number, name);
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
  const switchEnabled = i => Boolean(switchMask & (1 << i)) !== (i === 7);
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
      const layer = layerSwitches.includes(switchTargets[button.index]);
      const state = layer ? (enabled ? "unmute" : "mute") : (enabled ? "Unmuted" : "Muted");
      name = switchNames[button.index] + " " + state;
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
    if (sysexEnabled && status === 0xbf && knobColours.has(cc) && values.get(cc) !== value) {
      values.set(cc, value);
      paintKnob(cc, value);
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
  return { activate, recover, setBindings, setOctave(next) {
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
