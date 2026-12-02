import { isMobileDevice } from "../../ui/device.js";
import { MANUAL_SOUNDFONT_KEY } from "../../persistence/io-reload-policy.js";

const sixteenBitEditions = new Map([
  ["PlainsoundOrgan.sf2", "PlainsoundOrgan16.sf2"],
  ["PlainsoundHarpsichord.sf2", "PlainsoundHarpsichord16.sf2"],
]);

function prefers16BitBanks(device) {
  const ua = device?.userAgent ?? "";
  // Blink desktops also advertise AppleWebKit for compatibility.
  return isMobileDevice(device) || (/AppleWebKit\//i.test(ua) && /Safari\/|Macintosh/i.test(ua) && !/(?:Chrome|Chromium)\//i.test(ua));
}

export function fullBankEdition(name, device = globalThis.navigator) {
  return prefers16BitBanks(device) ? sixteenBitEditions.get(name) ?? name : name;
}

export function offeredSoundfonts(device = globalThis.navigator) {
  const alternate = prefers16BitBanks(device) ? sixteenBitEditions.keys() : sixteenBitEditions.values();
  const excluded = new Set(alternate);
  return HOSTED_SOUNDFONTS.filter(name => !excluded.has(name));
}

export const HOSTED_SOUNDFONTS = Object.freeze([
  "PlainsoundOrgan.sf2",
  "PlainsoundOrgan16.sf2",
  "PlainsoundOrganGedackt.sf2",
  "PlainsoundOrganSpielFl.sf2",
  "PlainsoundOrganPrincipal.sf2",
  "PlainsoundOrganTrommeten.sf2",
  "PlainsoundHarpsichord.sf2",
  "PlainsoundHarpsichord16.sf2",
  "PlainsoundHarpsichordBlanchet_I.sf2",
  "PlainsoundHarpsichordBlanchet_II.sf2",
  "PlainsoundHarpsichordLute.sf2",
  "PlainsoundSrutibox.sf2",
]);

// Finder reports decimal MB rounded to one decimal place.
const downloadMB = {
  "PlainsoundHarpsichord.sf2": 426.2,
  "PlainsoundHarpsichordBlanchet_I.sf2": 102.5,
  "PlainsoundHarpsichordBlanchet_II.sf2": 100.8,
  "PlainsoundHarpsichordLute.sf2": 121.3,
  "PlainsoundOrgan.sf2": 449.8,
  "PlainsoundOrganGedackt.sf2": 86.5,
  "PlainsoundOrganPrincipal.sf2": 98.7,
  "PlainsoundOrganSpielFl.sf2": 90.3,
  "PlainsoundOrganTrommeten.sf2": 81.7,
  "PlainsoundSrutibox.sf2": 83.1,
};

export const catalogDownloadMB = name => downloadMB[name];

// These full editions are roughly 400 MB each, before FluidSynth allocations.
export const isLargeHostedSoundfont = name =>
  sixteenBitEditions.has(name) || [...sixteenBitEditions.values()].includes(name);

// User Sounds declare a primary bank and an optional equivalent bank. Each
// entry carries its own bank:program, even when both provide the same timbre.
export function soundfontVariantsFor(reference) {
  return [reference, reference?.fallback].filter(bank => bank?.name);
}

export function matchSoundfontVariant(reference, name) {
  return soundfontVariantsFor(reference).find(bank => bank.name === name);
}

const SLIM_SOUNDFONTS = new Set([
  "PlainsoundOrganGedackt.sf2", "PlainsoundOrganSpielFl.sf2",
  "PlainsoundOrganPrincipal.sf2", "PlainsoundHarpsichordLute.sf2",
]);
export const isSlimSoundfont = name => SLIM_SOUNDFONTS.has(name);

export const hostedSoundfontUrl = name => new URL(encodeURIComponent(name), "https://soundfonts.plainsound.org/").href;

// A matching local file is the user's copy of this menu bank. Arbitrary names
// and other URLs retain their own identities; browsing the menu is not a link.
export function canonicalSoundfontKey(key) {
  if (!key?.startsWith("local:")) return key;
  const name = key.slice(6);
  return HOSTED_SOUNDFONTS.includes(name) ? hostedSoundfontUrl(name) : key;
}

// Older pages kept local and hosted copies/preset choices under separate keys.
export function legacyLocalSoundfontKey(key) {
  const name = HOSTED_SOUNDFONTS.find(name => hostedSoundfontUrl(name) === key);
  return name ? `local:${name}` : undefined;
}


export const LAST_SOUNDFONT_KEY = "fluidsynth_last_soundfont_source";

export function readRememberedSoundfont(storage = localStorage) {
  try {
    const source = JSON.parse(storage.getItem(LAST_SOUNDFONT_KEY) || "null");
    if (typeof source?.name === "string" && source.name) return source;
    const name = storage.getItem(LAST_BANK_KEY);
    return name ? { name, url: hostedSoundfontUrl(name) } : null;
  } catch { return null; }
}

// Only a deliberate Current SoundFont or preset edit overrides the User Sound.
export function readManualSoundfont() {
  try {
    const source = sessionStorage.getItem(LAST_SOUNDFONT_KEY);
    if (!source || source !== sessionStorage.getItem(MANUAL_SOUNDFONT_KEY)) return null;
    return readRememberedSoundfont(sessionStorage);
  } catch { return null; }
}

export const LAST_BANK_KEY = "fluidsynth_last_hosted_soundfont";
export const BANK_PRESETS_KEY = "fluidsynth_bank_presets";

export function rememberBankPreset(key, value) {
  try {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(BANK_PRESETS_KEY) || "{}"); } catch { saved = {}; }
    localStorage.setItem(BANK_PRESETS_KEY, JSON.stringify({ ...saved, [key]: value }));
  } catch { /* Storage restrictions must not interrupt playback. */ }
}
