export const snapBinding = {
  "data-binding-target": "sequencer:snap",
  "data-binding-label": "Snap to Current Tuning",
};

export const canvasControls = {
  "octave-down": "Octave down",
  "octave-state": "Toggle immediate octave transposition",
  "octave-up": "Octave up",
  sustain: "Toggle sustain",
  mod: "Arm Modulation",
  panic: "Panic",
  snapshot: "Take snapshot",
};

export const transportButtons = {
  "snap-off": "Snap to Current Tuning: Off",
  "snap-on": "Snap to Current Tuning: On",
  "step-back": "previous sequence step",
  "step-forward": "next sequence step",
  "marker-back": "previous sequence marker",
  "marker-forward": "next sequence marker",
  start: "move sequence playhead to start",
  play: "play current sequence position",
  "play-snapshot": "Play current snapshot",
  stop: "stop sequence playback",
  end: "move sequence playhead to end",
  "timed-start": "move timed transport to start",
  "timed-play": "Timed Playback: Play/Pause",
  "stop-playback": "Pause playback / Return to start or handoff",
  "timed-stop": "stop timed transport",
  "timed-end": "move timed transport to end",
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
  if (target.id === "recall:transport:timed-play") return transportButtons["timed-play"];
  if (kind === "recall" && action === "canvas") return canvasControls[group] ?? target.label;
  if (kind === "recall" && action === "tuning" && ["builtin", "user"].includes(group))
    return tuningRecallLabel(group, name.join(":"));
  if (target.id.startsWith("recall:") && action === "step" && bindingMenuNames[group]) {
    return menuTargets(group).find(choice => choice.id === target.id)?.label ?? target.label;
  }
  return target.label;
}
