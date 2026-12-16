export const snapBinding = {
  "data-binding-target": "sequencer:snap",
  "data-binding-label": "Snap to Current Tuning",
};

export const canvasControls = {
  "octave-down": "Octave Down",
  "octave-state": "Toggle Immediate Octave Transposition",
  "octave-up": "Octave Up",
  sustain: "Toggle Sustain",
  mod: "Arm Modulation",
  panic: "Panic",
  snapshot: "Take Snapshot",
};

export const transportButtons = {
  "snap-off": "Snap to Current Tuning: Off",
  "snap-on": "Snap to Current Tuning: On",
  "step-back": "Previous Sequence Step",
  "step-forward": "Next Sequence Step",
  "marker-back": "Previous Sequence Marker",
  "marker-forward": "Next Sequence Marker",
  start: "Move Sequence Playhead to Start",
  play: "Play Current Sequence Position",
  "play-snapshot": "Play Current Snapshot",
  stop: "Stop Sequence Playback",
  end: "Move Sequence Playhead to End",
  "timed-start": "Move Timed Transport to Start",
  "timed-play": "Timed Playback: Play/Pause",
  "stop-playback": "Pause Playback / Return to Start or Handoff",
  "timed-stop": "Stop Timed Transport",
  "timed-end": "Move Timed Transport to End",
};

export const bindingMenuNames = {
  degree: "Scale Degree Filter",
  lumatone: "Lumatone Colour Filter",
  hakenaudio: "Continuum Raster Filter",
  octave: "OCT",
  modulation: "Modulation History",
  sound: "User Sounds Menu",
  builtin: "Built-in Tunings Menu",
  user: "User Tunings Menu",
};

const tuningRecallLabel = (group, name) =>
  `Recall ${group === "builtin" ? "Built-in Tuning" : "User Tuning"} · ${name}`;

export function menuTargets(group, value, soundName, custom) {
  if (group === "degree" || group === "lumatone" || group === "hakenaudio") {
    const menu = bindingMenuNames[group];
    const choices = ["next", "previous"].map(direction => ({
      id: `recall:filter:${group}:${direction}`, label: `${menu}: ${direction === "next" ? "Next" : "Previous"}`,
    }));
    if (value) choices.unshift({ id: `recall:filter:${group}:${custom === undefined ? "select:" + value : "custom:" + custom}`, label: `Recall ${menu} · ${soundName || value}` });
    return choices.map(choice => ({ ...choice, min: 0, max: 1, step: 1 }));
  }
  if (group === "modulation") return ["prev", "next"].map(direction => ({
    id: `recall:modulation:${value}:${direction}`,
    label: `Modulation History ${value}: ${direction === "prev" ? "Prev" : "Next"}`,
    min: 0, max: 1, step: 1,
  }));
  if (group === "octave") return Object.entries(canvasControls)
    .filter(([key]) => key.startsWith("octave-"))
    .map(([key, label]) => ({ id: "recall:canvas:" + key, label, min: 0, max: 1, step: 1 }));
  const targets = ["next", "previous"].map(direction => ({
    id: `recall:step:${group}:${direction}`,
    label: `${bindingMenuNames[group]}: ${direction === "next" ? "Next" : "Previous"}`,
  }));
  if (group === "sound" && soundName) targets.unshift({
    id: `recall:${value.startsWith("builtin:") ? "builtin" : "user"}:${soundName}`,
    label: `Recall User Sound · ${soundName}`,
  });
  if (group !== "sound" && value) targets.unshift({
    id: `recall:tuning:${group}:${value}`, label: tuningRecallLabel(group, value),
  });
  return targets.map(target => ({ ...target, min: 0, max: 1, step: 1 }));
}

export function adjacentRecord(records, currentIndex, direction) {
  if (!records.length) return;
  if (currentIndex < 0) return direction === "next" ? records[0] : records.at(-1);
  return records[(currentIndex + (direction === "next" ? 1 : -1) + records.length) % records.length];
}


export function bindingLabel(target) {
  const [kind, action, group, ...name] = target.id.split(":");
  if (kind === "recall" && action === "transport") return transportButtons[group] ?? target.label;
  if (kind === "recall" && action === "canvas") return canvasControls[group] ?? target.label;
  if (kind === "recall" && action === "tuning" && ["builtin", "user"].includes(group))
    return tuningRecallLabel(group, name.join(":"));
  if (target.id.startsWith("recall:") && action === "step" && bindingMenuNames[group]) {
    return menuTargets(group).find(choice => choice.id === target.id)?.label ?? target.label;
  }
  return target.label;
}
