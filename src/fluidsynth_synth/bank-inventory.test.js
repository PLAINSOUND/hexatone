import { expect, it } from "vitest";
import { soundfontInventory } from "./bank-inventory.js";

it("shows one entry for a filename and selects its resident source over an available copy", () => {
  const name = "Organ.sf2";
  const current = { name, url: "/banks/Organ.sf2" };
  const library = soundfontInventory({ banks: [{ name, url: "" }], activeSource: current,
    storedKeys: ["local:" + name], localFiles: new Map(), sounds: [], remembered: [] });
  expect(library.playbackBanks.get(name)).toEqual(current);
  expect(library.bankLabel(library.playbackBanks.get(name))).toBe("Organ.sf2 (loaded)");
  expect(library.bankState(undefined)).toBe("");
});

it("keeps the loaded Lute register immediately after Blanchet II", () => {
  const name = "PlainsoundHarpsichordLute.sf2";
  const { playbackBanks } = soundfontInventory({ banks: [{ name }], activeSource: { name },
    storedKeys: [], localFiles: new Map(), sounds: [], remembered: [] });
  const names = [...playbackBanks.keys()];
  expect(names[names.indexOf(name) - 1]).toBe("PlainsoundHarpsichordBlanchet_II.sf2");
});
