import { beforeEach, expect, it, vi } from "vitest";
import { LAST_SOUNDFONT_KEY, restoreLocalSoundfont, restorePerformanceSoundfonts, restoreSoundfontSession } from "./restore-local-soundfont.js";
import { readPerformanceBanks, rememberPerformanceBanks } from "./performance-banks.js";
import { SOUND_RESTORE_KEY } from "../../persistence/io-reload-policy.js";
const mocks = vi.hoisted(() => ({ read: vi.fn(), load: vi.fn(), peek: vi.fn(), unpin: vi.fn() }));
vi.mock("./soundfont-storage.js", async importOriginal => ({
  readOfflineSoundfont: mocks.read,
  readWorkingSoundfont: mocks.read,
  soundfontStorageKey: (await importOriginal()).soundfontStorageKey,
}));
vi.mock("./index.js", () => ({ loadFluidSynthSoundFont: mocks.load, peekFluidSynthEngine: mocks.peek,
  clearPreparedSoundfonts: mocks.unpin }));
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetAllMocks();
  mocks.read.mockResolvedValue(undefined);
  localStorage.setItem(LAST_SOUNDFONT_KEY, JSON.stringify({ name: "Organ.sf2", url: "" }));
});
it("restores a locally saved bank with its saved preset and no network", async () => {
  mocks.read.mockResolvedValue({ blob: new Blob(["font"]) });
  localStorage.setItem("fluidsynth_bank_presets", JSON.stringify({ "local:Organ.sf2": "0:3" }));
  const engine = { selectedPreset: { bank: 0, program: 3 }, setVolume: vi.fn() };
  mocks.peek.mockReturnValue(engine);
  mocks.load.mockResolvedValue({ presets: [engine.selectedPreset] });
  expect((await restoreLocalSoundfont()).selectedPreset).toEqual(engine.selectedPreset);
  expect(mocks.read).toHaveBeenCalledWith("local:Organ.sf2");
  expect(mocks.load).toHaveBeenCalledWith(expect.objectContaining({ name: "Organ.sf2", arrayBuffer: expect.any(Function) }),
    expect.objectContaining({ preferredPreset: "0:3" }));
});
it.each(["missing", "denied"])("does not download when local storage is %s", async (state) => {
  if (state === "denied") mocks.read.mockRejectedValue(new Error("denied"));
  expect(await restoreLocalSoundfont()).toBeNull();
  expect(mocks.load).not.toHaveBeenCalled();
});
it("finishes explicit startup when the requested SoundFont has no browser copy", async () => {
  mocks.read.mockResolvedValue(null);
  await expect(restoreLocalSoundfont({ forceSelectedSound: true })).resolves.toBeNull();
  expect(mocks.load).not.toHaveBeenCalled();
});

it("propagates a real player failure when the requested bank exists", async () => {
  mocks.read.mockResolvedValue({ blob: new Blob(["bank"]) });
  mocks.load.mockRejectedValue(new Error("Worklet initialization failed"));
  await expect(restoreLocalSoundfont({ forceSelectedSound: true })).rejects.toThrow("Worklet initialization failed");
});

it("does not replace a font already loaded manually", async () => {
  mocks.peek.mockReturnValue({ soundfontId: 1 });
  expect(await restoreLocalSoundfont()).toBeNull();
  expect(mocks.read).not.toHaveBeenCalled();
});

it("restores a local Hexatone bank using its shared identity and old local preset", async () => {
  localStorage.setItem(LAST_SOUNDFONT_KEY, JSON.stringify({ name: "PlainsoundOrgan.sf2", url: "" }));
  localStorage.setItem("fluidsynth_bank_presets", JSON.stringify({ "local:PlainsoundOrgan.sf2": "0:2" }));
  mocks.read.mockResolvedValue({ blob: new Blob(["font"]) });
  mocks.load.mockResolvedValue({ presets: [] });
  await restoreLocalSoundfont();
  expect(mocks.read).toHaveBeenCalledWith("https://soundfonts.plainsound.org/PlainsoundOrgan.sf2");
  expect(mocks.load).toHaveBeenCalledWith(expect.objectContaining({ name: "PlainsoundOrgan.sf2" }),
    expect.objectContaining({ preferredPreset: "0:2" }));
});

it("restores the remembered preload set in order, skipping budget failures and unpinned banks", async () => {
  const banks = rememberPerformanceBanks([], [{ name: "Organ.sf2" }, { name: "Big.sf2" }, { name: "Lute.sf2" }], true);
  rememberPerformanceBanks(banks, [{ name: "Unpinned.sf2" }], false);
  mocks.read.mockResolvedValue({ blob: new Blob(["font"]) });
  mocks.load.mockImplementation(async source => {
    if (source.name === "Big.sf2") throw new Error("SoundFont memory budget exceeded");
  });
  const result = await restorePerformanceSoundfonts();
  expect(mocks.load.mock.calls.map(([source, options]) => [source.name, options.prepareOnly]))
    .toEqual([["Organ.sf2", true], ["Big.sf2", true], ["Lute.sf2", true]]);
  expect(result).toEqual({ phase: "complete", prepared: 2,
    unavailable: [{ name: "Big.sf2", reason: "SoundFont memory budget exceeded" }] });
});

it("finishes session restore only after the worklet confirms the saved banks", async () => {
  rememberPerformanceBanks([], [{ name: "Organ.sf2" }, { name: "Lute.sf2" }, { name: "Missing.sf2" }], true);
  mocks.read.mockImplementation(async key => key.endsWith("Missing.sf2") ? null : { blob: new Blob(["font"]) });
  const engine = { selectedPreset: { bank: 0, program: 3 }, setVolume: vi.fn() };
  mocks.peek.mockReturnValue(engine);
  let finishLute;
  mocks.load.mockImplementation(async (source, options) => {
    if (!options.prepareOnly) engine.soundfontCache = { keys: ["local:Organ.sf2"] };
    if (source.name === "Lute.sf2") {
      options.onWaitingForSilence();
      await new Promise(resolve => { finishLute = resolve; });
    }
    return { presets: [engine.selectedPreset] };
  });
  const onProgress = vi.fn(), complete = vi.fn(), onActiveReady = vi.fn();
  const restoring = restoreSoundfontSession({ onProgress, onActiveReady }).then(complete);
  await vi.waitFor(() => expect(finishLute).toBeTypeOf("function"));
  expect(onActiveReady).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ selectedPreset: engine.selectedPreset }));
  expect(complete).not.toHaveBeenCalled();
  expect(onProgress).toHaveBeenLastCalledWith({ phase: "waiting", name: "Lute.sf2", index: 2, total: 3 });
  expect(mocks.read.mock.calls.map(([key]) => key)).toEqual(["local:Organ.sf2", "local:Lute.sf2"]);
  finishLute();
  await restoring;
  expect(onProgress).toHaveBeenLastCalledWith({ phase: "complete", prepared: 2,
    unavailable: [] });
  expect(complete).toHaveBeenCalledWith(expect.objectContaining({ selectedPreset: engine.selectedPreset }));
});

it("forgets an evicted bank across reloads while retaining banks with temporary errors", async () => {
  rememberPerformanceBanks([], [{ name: "Lost.sf2" }, { name: "Blocked.sf2" }], true);
  localStorage.setItem(LAST_SOUNDFONT_KEY, JSON.stringify({ name: "Lost.sf2" }));
  const lost = localStorage.getItem(LAST_SOUNDFONT_KEY);
  localStorage.setItem("hexatone_sound_session", JSON.stringify({
    instrument: "MKII", [LAST_SOUNDFONT_KEY]: lost, hexatone_manual_soundfont: lost,
  }));
  mocks.read.mockImplementation(async key => {
    if (key === "local:Blocked.sf2") throw new Error("storage blocked");
    return null;
  });
  const result = await restorePerformanceSoundfonts();
  expect(result.unavailable).toEqual([{ name: "Blocked.sf2", reason: "storage blocked" }]);
  expect(readPerformanceBanks().map(bank => bank.name)).toEqual(["Blocked.sf2"]);
  expect(localStorage.getItem(LAST_SOUNDFONT_KEY)).toBeNull();
  expect(JSON.parse(localStorage.getItem("hexatone_sound_session"))).toEqual({ instrument: "MKII" });
  mocks.read.mockClear();
  await restoreSoundfontSession();
  expect(mocks.read.mock.calls).toEqual([["local:Blocked.sf2"]]);
});

it("retains library references with Restore SOUND settings off and does not read the files", async () => {
  rememberPerformanceBanks([], [{ name: "Organ.sf2" }], true);
  localStorage.setItem(SOUND_RESTORE_KEY, "false");
  expect(await restoreLocalSoundfont()).toBeNull();
  await restorePerformanceSoundfonts();
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.load).not.toHaveBeenCalled();
});

it("lets an explicit recall supersede active-bank restore while completing saved preparation", async () => {
  rememberPerformanceBanks([], [{ name: "Lute.sf2" }], true);
  mocks.read.mockResolvedValue({ blob: new Blob(["font"]) });
  const controller = new AbortController();
  let finishActive;
  const engine = { setVolume: vi.fn() };
  mocks.peek.mockReturnValue(engine);
  mocks.load.mockImplementation(async (source, options) => {
    if (!options.prepareOnly) {
      expect(source.name).toBe("Organ.sf2");
      expect(options.signal).toBe(controller.signal);
      await new Promise(resolve => { finishActive = resolve; });
    }
    return { presets: [] };
  });

  const restores = restoreSoundfontSession({ activeSignal: controller.signal });
  await vi.waitFor(() => expect(finishActive).toBeTypeOf("function"));
  controller.abort();
  finishActive();
  expect(await restores).toBeUndefined();
  expect(engine.setVolume).not.toHaveBeenCalled();
  expect(mocks.load.mock.calls.map(([source, options]) => [source.name, !!options.prepareOnly]))
    .toEqual([["Organ.sf2", false], ["Lute.sf2", true]]);
});

it("makes Default's full Organ current on a laptop before preloading another window's remembered banks", async () => {
  const name = "PlainsoundOrgan.sf2";
  rememberPerformanceBanks([], [{ name: "Organ.sf2" }], true);
  mocks.read.mockResolvedValue({ blob: new Blob(["bank"]) });
  mocks.load.mockResolvedValue({ presets: [] });
  await restoreSoundfontSession({ restoreSelectedSound: true });
  expect(mocks.load.mock.calls.map(([source, options]) => [source.name, options.preferredPreset, !!options.prepareOnly]))
    .toEqual([[name, "0:1", false], ["Organ.sf2", undefined, true]]);
});

it("restores the edited current bank on same-window reload", async () => {
  const edited = JSON.stringify({ name: "Edited.sf2" });
  sessionStorage.setItem(LAST_SOUNDFONT_KEY, edited);
  sessionStorage.setItem("hexatone_manual_soundfont", edited);
  mocks.read.mockResolvedValue({ blob: new Blob(["bank"]) });
  await restoreSoundfontSession({ restoreSelectedSound: true, preferredPreset: "0:4" });
  expect(mocks.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "Edited.sf2" }),
    expect.objectContaining({ preferredPreset: "0:4" }));
});

it.each([false, true])("recalls Default with a stale Srutibox session entry and a resident organ (warm=%s)", async warm => {
  const stale = { name: "PlainsoundSrutibox.sf2" };
  sessionStorage.setItem(LAST_SOUNDFONT_KEY, JSON.stringify(stale));
  const organ = "PlainsoundOrgan.sf2";
  mocks.peek.mockReturnValue({
    soundfontId: warm ? 4 : null, soundfontSource: warm ? stale : null, setVolume: vi.fn(),
    soundfontCache: { keys: ["https://soundfonts.plainsound.org/" + organ] },
  });
  mocks.load.mockResolvedValue({ presets: [] });
  await restoreLocalSoundfont({ restoreSelectedSound: true });
  expect(mocks.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: organ }),
    expect.objectContaining({ preferredPreset: "0:1" }));
  expect(mocks.read).not.toHaveBeenCalled();
});

it("restores Default on the resident full organ even when Gedackt is active", async () => {
  const name = "PlainsoundOrgan16.sf2";
  mocks.peek.mockReturnValue({
    soundfontId: 2, soundfontSource: { name: "PlainsoundOrganGedackt.sf2" }, setVolume: vi.fn(),
    soundfontCache: { keys: ["https://soundfonts.plainsound.org/" + name] },
  });
  mocks.load.mockResolvedValue({ presets: [] });
  await restoreLocalSoundfont({ restoreSelectedSound: true });
  expect(mocks.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name }),
    expect.objectContaining({ preferredPreset: "0:1" }));
  expect(mocks.read).not.toHaveBeenCalled();
});

it.each(["0:1", "0:9"])("handles a missing manual Organ16 copy with program %s", async preferredPreset => {
  const name = "PlainsoundOrgan16.sf2";
  const other = "PlainsoundOrgan.sf2";
  const working = JSON.stringify({ name });
  sessionStorage.setItem(LAST_SOUNDFONT_KEY, working);
  sessionStorage.setItem("hexatone_manual_soundfont", working);
  rememberPerformanceBanks([], [{ name }, { name: other }], true);
  mocks.peek.mockReturnValue({ soundfontCache: { keys: ["https://soundfonts.plainsound.org/" + other] }, setVolume: vi.fn() });
  mocks.load.mockResolvedValue({ presets: [] });
  await restoreLocalSoundfont({ restoreSelectedSound: true, preferredPreset });
  expect(sessionStorage.getItem("hexatone_manual_soundfont")).toBeNull();
  expect(readPerformanceBanks().map(bank => bank.name)).toEqual([other]);
  expect(mocks.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: other }),
    expect.objectContaining({ preferredPreset }));
});

it("does not substitute Gedackt for an edited full-bank program", async () => {
  const working = JSON.stringify({ name: "PlainsoundOrgan16.sf2" });
  sessionStorage.setItem(LAST_SOUNDFONT_KEY, working);
  sessionStorage.setItem("hexatone_manual_soundfont", working);
  mocks.peek.mockReturnValue({ soundfontCache: { keys: ["https://soundfonts.plainsound.org/PlainsoundOrganGedackt.sf2"] } });
  await restoreLocalSoundfont({ restoreSelectedSound: true, preferredPreset: "0:9" });
  expect(mocks.load).not.toHaveBeenCalled();
});
