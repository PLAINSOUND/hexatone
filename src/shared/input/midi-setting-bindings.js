// Factors convert the displayed slider units to stored settings (Lumatone uses percentages).
export const midiSettingBindings = {
  lumatone_led_brightness: { label: "Lumatone LED Brightness", fallback: 1, factor: 100 },
  lumatone_led_saturation: { label: "Lumatone LED Saturation", fallback: 1, factor: 100 },
  exquis_led_luminosity: { label: "Exquis LED Brightness", fallback: 15 },
  exquis_led_saturation: { label: "Exquis LED Saturation", fallback: 1.3 },
  wheel_portamento_time: { label: "Pitch Wheel Portamento Time", fallback: 60 },
  pressure_fade_time: { label: "Pressure Fade", fallback: 100 },
  midiin_bend_bypass: { label: "Bypass Bend", fallback: false },
  midiin_incoming_snap: { label: "Snap Incoming MIDI to Current Hexatone Tuning", fallback: false },
  midiin_incoming_drift: { label: "Incoming MIDI Chord Drift", fallback: 30 },
  midiin_incoming_deviation: { label: "Incoming MIDI Interval Deviation", fallback: 36 },
  midiin_incoming_stability: { label: "Incoming MIDI Stability", fallback: 0 },
  midiin_incoming_mod_depth: { label: "Incoming MIDI Modulation Depth", fallback: 100 },
  midiin_incoming_mod_cost: { label: "Incoming MIDI Modulation Cost", fallback: 0.25 },
  midiin_incoming_homeward: { label: "Incoming MIDI Pull Home", fallback: 1 },
  midiin_incoming_first_pull: { label: "Incoming MIDI First Note Pull", fallback: 6 },
  midiin_incoming_substitute: { label: "Incoming MIDI Enharmonic Substitution", fallback: 6 },
  midiin_incoming_window: { label: "Incoming MIDI Chord Window", fallback: 0 },
  mono_portamento_time: { label: "Monophonic MIDI Portamento Time", fallback: 80 },
};

export const midiSettingSwitches = new Set(["midiin_bend_bypass", "midiin_incoming_snap"]);

export function readMidiBindingSetting(key, settings) {
  const { fallback, factor = 1 } = midiSettingBindings[key];
  return Number(settings[key] ?? fallback) * factor;
}

export function applyMidiBindingSetting(key, value, onChange, exquis) {
  const next = midiSettingSwitches.has(key) ? Boolean(value) : value / (midiSettingBindings[key].factor ?? 1);
  onChange(key, next);
  if (key.startsWith("lumatone_led_") || key.startsWith("exquis_led_")) localStorage.setItem(key, String(next));
  if (key === "exquis_led_luminosity") exquis?.setLuminosity(next);
  if (key === "exquis_led_saturation") exquis?.setSaturation(next);
}
