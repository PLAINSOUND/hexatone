import { HOSTED_SOUNDFONTS, offeredSoundfonts, hostedSoundfontUrl, soundfontVariantsFor } from "./soundfont-catalog.js";
import { soundfontStorageKey } from "./soundfont-storage.js";

// Both menus address banks by display name. If two references share that
// name, select the playable source first, then the available browser copy.
export function soundfontInventory({ cache, activeSource, storedKeys, localFiles, banks, remembered, sounds }) {
  const resident = new Set([...(cache?.keys ?? []), ...(cache?.preparedKeys ?? [])]);
  if (activeSource) resident.add(soundfontStorageKey(activeSource));
  const available = new Set([...storedKeys, ...Array.from(localFiles.values(), soundfontStorageKey)]);
  const rank = bank => {
    if (!bank) return 0;
    const key = soundfontStorageKey(bank);
    return resident.has(key) ? 2 : available.has(key) ? 1 : 0;
  };
  const presetOrigins = new Map(banks.filter(bank => bank.extractedFrom).map(bank => [bank.name, bank.extractedFrom]));
  const offered = offeredSoundfonts();
  // Reserve catalog positions before merging imported and resident sources.
  const playbackBanks = new Map(offered.map(name => [name, undefined]));
  const add = bank => {
    if (!bank?.name || presetOrigins.has(bank.name)) return;
    if (HOSTED_SOUNDFONTS.includes(bank.name) && !offered.includes(bank.name) && !rank(bank)) return;
    const previous = playbackBanks.get(bank.name);
    if (!previous || rank(bank) > rank(previous)) playbackBanks.set(bank.name, bank);
  };
  banks.forEach(add);
  remembered.forEach(add);
  add(activeSource);
  for (const key of [...available, ...resident]) {
    let name = key.slice(key.lastIndexOf("/") + 1);
    if (key.startsWith("local:")) name = key.slice(6);
    else { try { name = decodeURIComponent(name); } catch { /* Keep the original filename. */ } }
    add({ name, url: key });
  }
  for (const name of offered) add({ name, url: hostedSoundfontUrl(name) });
  for (const sound of sounds) {
    soundfontVariantsFor(sound.soundfont).forEach(add);
  }
  const bankState = bank => ["", "available", "loaded"][rank(bank)];
  const bankLabel = bank => {
    const state = bankState(bank);
    return state ? bank.name + " (" + state + ")" : bank.name;
  };
  return { playbackBanks, bankState, bankLabel, presetOrigins };
}
