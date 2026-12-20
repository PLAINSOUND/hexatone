import { fullBankEdition } from "../../shared/audio/fluidsynth/soundfont-catalog.js";
import { isMobileDevice } from "../../shared/ui/device.js";
import registry from "./preset-sounds/preset-registry.json";

export const DEFAULT_BUILTIN_SOUND_ID = "hexatone.default";

const files = import.meta.glob(["./preset-sounds/*.json", "!./preset-sounds/preset-registry.json"], {
  import: "default",
  eager: true,
});

// Registry order defines the menu. Sound IDs remain stable across reordering.
const presets = registry.map(slug => {
  const sound = files[`./preset-sounds/${slug}.json`];
  if (!sound) throw new Error(`Missing built-in sound file: ${slug}`);
  return sound;
});

export function builtinSoundDefinitions(device = globalThis.navigator) {
  const compact = isMobileDevice(device);
  return presets.map(sound => {
    if (!sound.soundfont?.fallback) return sound;
    // Factory files list the full bank first and the single register second.
    const { name, preset, fallback, ...controls } = sound.soundfont;
    const full = { name: fullBankEdition(name, device), preset };
    const banks = compact ? { ...fallback, fallback: full } : { ...full, fallback };
    return { ...sound, soundfont: { ...controls, ...banks } };
  });
}
