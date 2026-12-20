import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Blob } from "node:buffer";
const storage = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./soundfont-storage.js", async importOriginal => ({
  soundfontStorageKey: (await importOriginal()).soundfontStorageKey,
  readWorkingSoundfont: storage.read,
}));
import { createSoundfontSource, recallCandidates, resolveSoundfontRecall } from "./soundfont-source.js";

const url = "https://soundfonts.plainsound.org/PlainsoundOrgan.sf2";
const make = (options) => createSoundfontSource({ name: "PlainsoundOrgan.sf2", url, ...options });
beforeEach(() => {
  vi.stubGlobal("Blob", Blob);
  storage.read.mockReset();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

it.each([true, false])(
  "reuses a stored bank without changing its offline preference (%s)",
  async (offline) => {
    const bank = { offline, blob: new Blob([new Uint8Array([1, 2, 3])]) };
    storage.read.mockResolvedValue(bank);
    const source = make();
    expect(new Uint8Array(await source.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(source.cachedBankKey).toBe(url);
    expect(source.offline).toBe(offline);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("uses the bank already checked by recall instead of reading storage again", async () => {
  const source = make({ cachedBank: { blob: new Blob(["bank"]) } });
  await source.arrayBuffer();
  expect(storage.read).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("never falls back to a download during automatic recall", async () => {
  storage.read.mockResolvedValue(null);
  await expect(make().arrayBuffer()).rejects.toThrow("no copy in this browser");
  storage.read.mockRejectedValue(new Error("Storage denied"));
  await expect(make().arrayBuffer()).rejects.toThrow("copy unavailable");
  expect(fetch).not.toHaveBeenCalled();
});

it("downloads only when explicitly allowed and reports streamed progress", async () => {
  storage.read.mockResolvedValue(null);
  fetch.mockResolvedValue(
    new Response(new Uint8Array([1, 2, 3]), { headers: { "content-length": "3" } }),
  );
  const onPhase = vi.fn(),
    progress = vi.fn();
  const source = make({ allowDownload: true, onPhase });
  expect(new Uint8Array(await source.arrayBuffer(progress))).toEqual(new Uint8Array([1, 2, 3]));
  expect(onPhase).toHaveBeenCalledWith("Downloading");
  expect(progress).toHaveBeenLastCalledWith({ loaded: 3, total: 3 });
  expect(source.cachedBankKey).toBeNull();
});

it("does not download if canceled while checking the cache", async () => {
  let finish;
  storage.read.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const pending = make({ allowDownload: true, signal: controller.signal }).arrayBuffer();
  controller.abort();
  finish(null);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects incomplete downloads and releases their stream reader", async () => {
  storage.read.mockResolvedValue(null);
  const response = new Response(new Uint8Array([1, 2]), { headers: { "content-length": "3" } });
  fetch.mockResolvedValue(response);
  await expect(make({ allowDownload: true }).arrayBuffer()).rejects.toThrow(
    "download incomplete",
  );
  expect(response.body.locked).toBe(false);
});

it("uses the prepared compact fallback without reading a cold primary bank", async () => {
  const fallback = { name: "PlainsoundOrganPrincipal.sf2", preset: "0:3" };
  const key = "https://soundfonts.plainsound.org/PlainsoundOrganPrincipal.sf2";
  const engine = { soundfontCache: { keys: [key], preparedKeys: [key] } };
  const result = await resolveSoundfontRecall({ name: "PlainsoundOrgan.sf2", preset: "0:3", fallback },
    () => engine, () => true);
  expect(result).toMatchObject({ candidate: fallback, source: { name: fallback.name, url: key } });
  expect(storage.read).not.toHaveBeenCalled();
});

it("keeps the playing full Organ on a laptop even when Principal is resident", async () => {
  const fallback = { name: "PlainsoundOrganPrincipal.sf2", preset: "0:3" };
  const principalKey = "https://soundfonts.plainsound.org/PlainsoundOrganPrincipal.sf2";
  const engine = { soundfontSource: { name: "PlainsoundOrgan.sf2" }, soundfontCache: { keys: [url, principalKey] } };
  const result = await resolveSoundfontRecall({ name: "PlainsoundOrgan.sf2", preset: "0:3", fallback },
    () => engine, () => true);
  expect(result).toMatchObject({ candidate: { name: "PlainsoundOrgan.sf2" }, active: engine });
  expect(storage.read).not.toHaveBeenCalled();
});

it("orders the full bank first on laptops and the slim bank first on phones", () => {
  const reference = { name: "PlainsoundOrgan.sf2", preset: "0:3",
    fallback: { name: "PlainsoundOrganPrincipal.sf2", preset: "0:3" } };
  const names = device => recallCandidates(reference, device).map(bank => bank.name);
  expect(names({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 }))
    .toEqual(["PlainsoundOrgan.sf2", "PlainsoundOrgan16.sf2", "PlainsoundOrganPrincipal.sf2"]);
  expect(names({ userAgent: "Mozilla/5.0 (Linux; Android 14)" }))
    .toEqual(["PlainsoundOrganPrincipal.sf2", "PlainsoundOrgan16.sf2", "PlainsoundOrgan.sf2"]);
  expect(names({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" }))
    .toEqual(["PlainsoundOrganPrincipal.sf2", "PlainsoundOrgan16.sf2", "PlainsoundOrgan.sf2"]);
});

it("reuses a resident full bank before reading a slim bank from disk", async () => {
  const preset = { name: "PlainsoundOrganPrincipal.sf2", preset: "0:3",
    fallback: { name: "PlainsoundOrgan.sf2", preset: "0:3" } };
  storage.read.mockResolvedValue({ blob: new Blob([1]) });
  const engine = { soundfontCache: { keys: [url] } };
  const result = await resolveSoundfontRecall(preset, () => engine, () => true);
  expect(result).toMatchObject({ candidate: preset.fallback, source: { url } });
  expect(storage.read).not.toHaveBeenCalled();
});

it("reports an allocation failure reading a browser copy without downloading it again", async () => {
  const error = new RangeError("Array buffer allocation failed");
  storage.read.mockResolvedValue({ blob: { arrayBuffer: async () => { throw error; } } });
  await expect(make({ allowDownload: true }).arrayBuffer()).rejects.toBe(error);
  expect(fetch).not.toHaveBeenCalled();
});

it("waits for memory admission using HEAD before downloading the first byte", async () => {
  let release;
  const beforeRead = vi.fn(() => new Promise(resolve => { release = resolve; }));
  fetch.mockResolvedValueOnce(new Response(null, { headers: { "content-length": "3" } }))
    .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { headers: { "content-length": "3" } }));
  const reading = make({ allowDownload: true }).arrayBuffer(undefined, beforeRead);
  await vi.waitFor(() => expect(beforeRead).toHaveBeenCalledWith(3));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].method).toBe("HEAD");
  release();
  expect((await reading).byteLength).toBe(3);
  expect(beforeRead).toHaveBeenCalledTimes(1);
});

it("checks GET headers before consuming the body when HEAD is unavailable", async () => {
  fetch.mockResolvedValueOnce(new Response(null, { status: 405 }))
    .mockResolvedValueOnce(new Response(new Uint8Array(4), { headers: { "content-length": "4" } }));
  const beforeRead = vi.fn();
  expect((await make({ allowDownload: true }).arrayBuffer(undefined, beforeRead)).byteLength).toBe(4);
  expect(beforeRead).toHaveBeenCalledWith(4);
});

it.each(["PlainsoundOrgan", "PlainsoundOrgan16"])("prefers loaded %s over active Gedackt on desktop Safari", async name => {
  vi.stubGlobal("navigator", { userAgent: "Macintosh AppleWebKit/605.1.15 Safari/605.1.15" });
  const slim = { name: "PlainsoundOrganGedackt.sf2", preset: "0:1" };
  const engine = { soundfontSource: slim, soundfontCache: { keys: [url.replace("PlainsoundOrgan", name)] } };
  const result = await resolveSoundfontRecall({ name: "PlainsoundOrgan.sf2", preset: "0:1", fallback: slim },
    () => engine, () => true);
  expect(result.candidate).toMatchObject({ name: name + ".sf2", preset: "0:1" });
  expect(storage.read).not.toHaveBeenCalled();
});

it("uses the full Harpsichord program from a phone sound on a desktop with only the 24-bit bank loaded", async () => {
  const reference = { name: "PlainsoundHarpsichordLute.sf2", preset: "0:0",
    fallback: { name: "PlainsoundHarpsichord16.sf2", preset: "0:3" } };
  const engine = { soundfontCache: { keys: [url.replace("Organ", "Harpsichord")] } };
  const result = await resolveSoundfontRecall(reference, () => engine, () => true);
  expect(result.candidate).toMatchObject({ name: "PlainsoundHarpsichord.sf2", preset: "0:3" });
  expect(storage.read).not.toHaveBeenCalled();
});

it.each([["PlainsoundOrgan16", 299_875_088], ["PlainsoundHarpsichord16", 284_153_510]])(
  "uses the catalog byte count for %s before GET and rechecks the actual download size", async (bank, bytes) => {
    fetch.mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(4), { headers: { "content-length": "4" } }));
    const beforeRead = vi.fn();
    const source = make({ name: bank + ".sf2", url: url.replace("PlainsoundOrgan", bank), allowDownload: true });
    await source.arrayBuffer(undefined, beforeRead);
    expect(beforeRead.mock.calls).toEqual([[bytes], [4]]);
  });
