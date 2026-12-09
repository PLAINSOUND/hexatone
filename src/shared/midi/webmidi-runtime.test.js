import { expect, it, vi } from "vitest";

it("reports no MIDI until WebMidi.js loads, and loads it on enable", async () => {
  vi.resetModules();
  const runtime = await import("./webmidi-runtime.js");
  expect(runtime.isWebMidiLoaded()).toBe(false);
  expect(runtime.WebMidi.enabled).toBe(false);
  expect(runtime.WebMidi.getInputById("x")).toBe(false);
  expect(runtime.WebMidi.outputs).toEqual([]);
  expect(typeof runtime.WebMidi.addListener("portschanged", () => {}).remove).toBe("function");

  const { WebMidi: library } = await import("webmidi");
  const enable = vi.spyOn(library, "enable").mockResolvedValue(library);
  await expect(runtime.WebMidi.enable({ sysex: true })).resolves.toBe(library);
  expect(enable).toHaveBeenCalledWith({ sysex: true });
  expect(runtime.isWebMidiLoaded()).toBe(true);
  expect(runtime.WebMidi.getInputById).not.toBe(undefined);
  enable.mockRestore();
});
