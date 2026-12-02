import { fullBankEdition } from "../fluidsynth_synth/soundfont-catalog.js";
import { isMobileDevice } from "../ui/device.js";

// Factory definitions are data, independent of browser sound preferences.
export function builtinSoundDefinitions(device = globalThis.navigator) {
  const preferCompactSoundfont = isMobileDevice(device);
  const soundfontVariants = (full, compact) => {
    const edition = { ...full, name: fullBankEdition(full.name, device) };
    return preferCompactSoundfont ? { ...compact, fallback: edition } : { ...edition, fallback: compact };
  };
  return [
    {
      name: "Default",
      settings: { useInternalSounds: false, internalInstrument: "MKII" },
      soundfont: soundfontVariants(
        { name: "PlainsoundOrgan.sf2", preset: "0:1" },
        { name: "PlainsoundOrganGedackt.sf2", preset: "0:1" },
      ),
    },
    {
      name: "Reed Organ",
      settings: {
        useInternalSounds: true,
        internalInstrument: "Reed (9 Harmonics)",
        sc_pluck: 0,
        dsf_attackMs: 70,
        dsf_decayMs: 500,
        dsf_sustainPercent: 200,
        dsf_releaseMs: 4,
        dsf_timbrePeakOffsetPercent: 30,
        dsf_timbreAttackMs: 300,
        dsf_timbreDecayMs: 5000,
        dsf_timbreSustainOffsetPercent: 40,
        dsf_timbreReleaseMs: 15,
      },
      soundfont: {
        name: "PlainsoundSrutibox.sf2",
        preset: "0:1",
        smoothing: { pressureMs: 80, expressionMs: 0, minimumMs: 20 },
      },
    },
    {
      name: "Hammond",
      settings: {
        useDsfOscillator: true,
        useInternalSounds: true,
        internalInstrument: "Hammond (9 Harmonics)",
        useFluidSynth: false,
        useSuperCollider: false,
        dsf_iso226Percent: 75,
        dsf_partials: 9,
        dsf_volume: 0.2,
        dsf_timbre: 0.4,
        dsf_attackMs: 1,
        dsf_decayMs: 3000,
        dsf_sustainPercent: 150,
        dsf_releaseMs: 3,
        dsf_timbrePeakOffsetPercent: 50,
        dsf_timbreAttackMs: 0,
        dsf_timbreDecayMs: 5,
        dsf_timbreSustainOffsetPercent: 20,
        dsf_timbreReleaseMs: 14,
        dsf_expressionYPercent: 50,
      },
    },
    {
      name: "Baroque Organ",
      settings: {
        useDsfOscillator: true,
        useInternalSounds: false,
        useFluidSynth: true,
        useSuperCollider: true,
        dsf_iso226Percent: 50,
        dsf_attackMs: 60,
        dsf_decayMs: 1500,
        dsf_sustainPercent: 150,
        dsf_releaseMs: 120,
        dsf_partials: 1024,
        dsf_timbre: 0.25,
        dsf_timbrePeakOffsetPercent: 15,
        dsf_timbreAttackMs: 60,
        dsf_timbreDecayMs: 200,
        dsf_timbreSustainOffsetPercent: -50,
        dsf_timbreReleaseMs: 30,
        dsf_velocityToVolumePercent: 0,
        dsf_velocityToTimbrePercent: 0,
        dsf_velocityToAttackPercent: 50,
        dsf_releaseVelocityToReleasePercent: 50,
        dsf_pressureZPercent: 35,
        dsf_expressionYPercent: 0,
        sc_pluck: 0,
        sc_buzz: 0,
        sc_formant: 0.5,
        sc_saw: 0.2,
      },
      soundfont: soundfontVariants(
        { name: "PlainsoundOrgan.sf2", preset: "0:3" },
        { name: "PlainsoundOrganPrincipal.sf2", preset: "0:3" },
      ),
    },
    {
      name: "Harpsichord",
      settings: {
        sc_releaseTimeMs: 2000,
        useDsfOscillator: false,
        useInternalSounds: false,
        useFluidSynth: true,
        useSuperCollider: true,
        sc_pluck: 0.65,
        sc_buzz: 0,
        sc_formant: 0,
        sc_saw: 0,
      },
      soundfont: soundfontVariants(
        { name: "PlainsoundHarpsichord.sf2", preset: "0:3" },
        { name: "PlainsoundHarpsichordLute.sf2", preset: "0:0" },
      ),
    },
    {
      name: "Test Tone",
      settings: {
        useDsfOscillator: true,
        useInternalSounds: false,
        useFluidSynth: false,
        useSuperCollider: false,
        dsf_volume: 0.5,
        dsf_iso226Percent: 50,
        dsf_partials: 24,
        dsf_timbre: 0,
        dsf_volumeEnvelope: false,
        dsf_timbreEnvelope: false,
        dsf_velocityToVolumePercent: 0,
        dsf_velocityToTimbrePercent: 0,
        dsf_velocityToAttackPercent: 0,
        dsf_releaseVelocityToReleasePercent: 0,
        dsf_pressureZPercent: 0,
        dsf_expressionYPercent: 0,
      },
    },
  ];
}
