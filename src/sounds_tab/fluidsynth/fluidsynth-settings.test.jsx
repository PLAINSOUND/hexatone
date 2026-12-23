import { source as fluidSynthSource } from "../../../vendor/fluidsynth/manifest.json";
import { formatMB, formatMemory } from "./prepare-soundfonts.jsx";
import { Blob as FileBlob, Buffer } from "node:buffer";
import { sineSoundfont } from "../../../tools/fluidsynth/sine-soundfont.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MissingSoundfontAlert from "../../shared/audio/missing-soundfont-alert.jsx";
import { importedSoundfonts, soundfontCopiesChanged, workingSoundfontKeys } from "../../shared/audio/fluidsynth/soundfont-storage.js";
import { act, fireEvent, render, screen, within } from "@testing-library/preact";
import { answerPageDialog, mountPageDialogHost } from "../../shared/test-utils/page-dialog.js";

const fluidsynthMock = vi.hoisted(() => ({ engine: null, load: vi.fn(), stop: vi.fn(async () => {}), listeners: new Set() }));
const storageMock = vi.hoisted(() => ({ read: vi.fn(), store: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock("../../shared/audio/fluidsynth/soundfont-storage.js", async importOriginal => ({
  ...(await importOriginal()),
  workingSoundfontKeys: vi.fn(async () => []),
  readOfflineSoundfont: storageMock.read,
  readWorkingSoundfont: storageMock.read,
  storeSoundfontCopy: storageMock.store,
  removeSoundfontCopy: storageMock.remove,
  saveSoundfontFile: storageMock.save,
}));
vi.mock("../../shared/audio/fluidsynth/index.js", async importOriginal => ({
  waitForColdBankGap: (await importOriginal()).waitForColdBankGap,
  getFluidSynthEngine: vi.fn(async () => (fluidsynthMock.engine ??= {})),
  ensureFluidSynthEngineAwake: vi.fn(async () => true),
  loadFluidSynthSoundFont: fluidsynthMock.load,
  clearPreparedSoundfonts: fluidsynthMock.stop,
  stopFluidSynthEngine: fluidsynthMock.stop,
  peekFluidSynthEngine: () => fluidsynthMock.engine,
  subscribeFluidSynthEngine: (listener) => {
    fluidsynthMock.listeners.add(listener);
    return () => fluidsynthMock.listeners.delete(listener);
  },
}));

import { useLayoutEffect, useState } from "preact/hooks";
import { useSoundSession } from "../../shared/audio/use-sound-session.js";
import { applyMixerParameter } from "../../shared/audio/sound-mixer.js";
import { createSoundRecall } from "../../shared/audio/sound-recall.js";
import UserSounds from "../user-sounds.jsx";
import FluidSynthSettingsView from "./fluidsynth-settings.jsx";
import { fluidSynthDeclined, setFluidSynthDeclined, ACTIVE_SOUND_KEY, SOUND_RESTORE_KEY } from "../../shared/persistence/io-reload-policy.js";
import { captureUserSound, BUILTIN_USER_SOUNDS, saveUserSounds } from "../../shared/persistence/user-sounds.js";
import { readPerformanceBanks, rememberPerformanceBanks } from "../../shared/audio/fluidsynth/performance-banks.js";

// Drive the same runtime used by App without mounting the whole workspace.
function FluidSynthSettings({ soundRecall: reference, onPatch, ...props }) {
  const session = useSoundSession(props.settings, () => {}, null, {
    applyMixer: (key, value) => applyMixerParameter(key, value, { recall }),
  });
  const [recall] = useState(() => createSoundRecall(() => ({
    discardEdits: session.discardEdits,
    changeFluidProgram(value, policy) { onPatch?.({ fluidsynth_preset: value }, policy); },
    beginPatch(updates, policy, ready, mix) {
      onPatch?.(updates, policy);
      void ready?.then(loaded => {
        if (loaded) fluidsynthMock.engine?.setVolume?.(mix.volume);
      });
    },
    updateBank(value) { props.onChange("fluidsynth_preset", value); },
  })));
  useLayoutEffect(() => {
    if (!reference) return;
    const sound = captureUserSound("Test sound", { output_fluidsynth: true });
    recall.recall({ ...sound, soundfont: reference });
  }, [recall, reference]);
  return <FluidSynthSettingsView {...props} soundSession={session} soundRecall={recall} />;
}

const hostedUrl = name => "https://soundfonts.plainsound.org/" + name;
// Current SoundFont lists a bank once its browser copy is known (loaded async).
async function chooseCurrent(name) {
  const menu = await screen.findByLabelText("Current SoundFont");
  await vi.waitFor(() => expect([...menu.options].some(option => option.value === name)).toBe(true));
  fireEvent.change(menu, { target: { value: name } });
  return menu;
}

describe("FluidSynth settings", () => {
  it("clears the dirty star after loading Default's full bank and still detects a program edit", async () => {
    const sound = BUILTIN_USER_SOUNDS.find(item => item.name === "Default");
    const name = "PlainsoundOrgan16.sf2";
    workingSoundfontKeys.mockResolvedValue([hostedUrl(name)]);
    const engine = fluidsynthMock.engine = {
      soundfontSource: { name: "Other.sf2" }, soundfontId: 1, reverb: 65,
      selectedPreset: { bank: 0, program: 9 },
      setReverb(value) { this.reverb = value; },
    };
    const presets = [{ bank: 0, program: 1 }, { bank: 0, program: 3 }];
    fluidsynthMock.load.mockImplementation(async source => {
      Object.assign(engine, { soundfontSource: source, selectedPreset: presets[0], presets });
      fluidsynthMock.listeners.forEach(listener => listener(engine, "bank-selected"));
      return { presets, selectedPreset: presets[0] };
    });
    const changes = new EventTarget();
    render(<>
      <UserSounds settings={sound.settings} onApply={vi.fn()} workingSoundChanges={changes} />
      <FluidSynthSettings settings={sound.settings} onChange={vi.fn()}
        onWorkingChange={() => changes.dispatchEvent(new Event("change"))} />
    </>);
    expect(screen.getByLabelText("Sound name").value).toBe("Default *");
    await chooseCurrent(name);
    await vi.waitFor(() => expect(screen.getByLabelText("Sound name").value).toBe("Default"));
    expect(engine.reverb).toBe(sound.soundfont.reverb);
    engine.selectedPreset = presets[1];
    changes.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(screen.getByLabelText("Sound name").value).toBe("Default *"));
  });

  it.each(["Download to Hexatone", "local file"])("selects Default's newly resident bank and program after %s", async action => {
    const name = "PlainsoundOrganGedackt.sf2";
    const engine = { soundfontCache: { keys: [], preparedKeys: [] } };
    fluidsynthMock.engine = engine;
    const preset = { name: "Gedackt", bank: 0, program: 1 };
    fluidsynthMock.load.mockImplementation(async (source, options) => {
      if (options.prepareOnly) {
        engine.soundfontCache.keys = ["https://soundfonts.plainsound.org/" + name];
      } else {
        Object.assign(engine, { soundfontId: 1, soundfontSource: source, selectedPreset: preset, presets: [preset] });
      }
      return { presets: [preset], selectedPreset: preset };
    });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    if (action === "Download to Hexatone") {
      fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: name } });
      fireEvent.click(screen.getByRole("button", { name: "Download to Hexatone" }));
    } else {
      fireEvent.change(screen.getByLabelText("Local SoundFonts to load"), {
        target: { files: [new File(["bank"], name)] },
      });
    }
    await vi.waitFor(() => expect(screen.getByLabelText("Current SoundFont").value).toBe(name));
    expect(fluidsynthMock.load).toHaveBeenLastCalledWith(expect.objectContaining({ name }),
      expect.objectContaining({ preferredPreset: "0:1" }));
    await vi.waitFor(() => expect(screen.getByLabelText("FluidSynth preset").value).toBe("0:1"));
  });

  it("re-enables a declined player with the current sound’s available bank and program", async () => {
    setFluidSynthDeclined(true);
    storageMock.read.mockResolvedValue({ blob: new Blob(["bank"]) });
    const onChange = vi.fn();
    const picker = vi.spyOn(HTMLInputElement.prototype, "click");
    try {
      render(<FluidSynthSettings settings={{ output_fluidsynth: false }} onChange={onChange} />);
      fireEvent.click(screen.getByLabelText("Use FluidSynth output"));
      await vi.waitFor(() => expect(fluidsynthMock.engine).toBeTruthy());
      expect(onChange).toHaveBeenCalledWith("output_fluidsynth", true);
      expect(fluidSynthDeclined()).toBe(false);
      await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalledWith(
        expect.objectContaining({ name: "PlainsoundOrgan.sf2" }), expect.objectContaining({ preferredPreset: "0:1" })));
      expect(picker).not.toHaveBeenCalled();
    } finally { picker.mockRestore(); }
  });

  it("applies Srutibox pressure defaults when selected from Current SoundFont", async () => {
    const name = "PlainsoundSrutibox.sf2";
    const presets = [{ bank: 0, program: 1 }];
    const setSmoothing = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "Other.sf2" }, presets, setSmoothing };
    fluidsynthMock.load.mockImplementation(async source => {
      fluidsynthMock.engine.soundfontSource = source;
      return { presets };
    });
    workingSoundfontKeys.mockResolvedValue([hostedUrl(name)]);
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    await chooseCurrent(name);
    await vi.waitFor(() => expect(setSmoothing).toHaveBeenCalledWith({ pressureMs: 80, minimumMs: 20, expressionMs: 0 }));
    expect(screen.getByRole("slider", { name: "Minimum Smoothing (ms)" }).getAttribute("aria-valuenow")).toBe("20");
  });

  it.each([
    ["Default", "PlainsoundOrganGedackt.sf2", "PlainsoundOrgan.sf2", 1],
    ["Default", "PlainsoundOrgan.sf2", "PlainsoundOrganGedackt.sf2", 1],
    ["Harpsichord", "PlainsoundHarpsichordLute.sf2", "PlainsoundHarpsichord.sf2", 3],
    ["Harpsichord", "PlainsoundHarpsichord.sf2", "PlainsoundHarpsichordLute.sf2", 0],
  ])("switches %s from %s to %s with its assigned program %i", async (sound, from, to, program) => {
    sessionStorage.setItem(ACTIVE_SOUND_KEY, JSON.stringify({ builtinName: sound }));
    localStorage.setItem("fluidsynth_bank_presets", JSON.stringify({ ["https://soundfonts.plainsound.org/" + to]: "0:9" }));
    const presets = [{ bank: 0, program: 9 }, { bank: 0, program }];
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: from }, presets };
    fluidsynthMock.load.mockImplementation(async source => {
      fluidsynthMock.engine.soundfontSource = source;
      return { presets };
    });
    const cancelRestore = vi.fn();
    workingSoundfontKeys.mockResolvedValue([hostedUrl(to)]);
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} cancelStartupRestore={cancelRestore} onChange={vi.fn()} />);
    await chooseCurrent(to);
    expect(cancelRestore).toHaveBeenCalledOnce();
    const expected = "0:" + program;
    await vi.waitFor(() => expect(screen.getByLabelText("FluidSynth preset").value).toBe(expected));
    expect(fluidsynthMock.load).toHaveBeenCalledWith(expect.objectContaining({ name: to }),
      expect.objectContaining({ preferredPreset: expected }));
  });

  it("selects a custom sound's declared fallback program without a factory bank entry", async () => {
    const record = captureUserSound("Concert", { output_fluidsynth: true });
    record.soundfont = { ...record.soundfont, name: "Custom full.sf2", preset: "1:9",
      fallback: { name: "Custom small.sf2", preset: "2:17" } };
    saveUserSounds([record]);
    sessionStorage.setItem(ACTIVE_SOUND_KEY, JSON.stringify({ selection: "user:Concert" }));
    const presets = [{ bank: 0, program: 0 }, { bank: 2, program: 17 }];
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: record.soundfont.name }, presets };
    fluidsynthMock.load.mockImplementation(async source => {
      fluidsynthMock.engine.soundfontSource = source;
      return { presets };
    });
    workingSoundfontKeys.mockResolvedValue(["local:Custom small.sf2"]);
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    await chooseCurrent(record.soundfont.fallback.name);
    await vi.waitFor(() => expect(screen.getByLabelText("FluidSynth preset").value).toBe("2:17"));
    expect(fluidsynthMock.load).toHaveBeenCalledWith(expect.objectContaining({ name: "Custom small.sf2" }),
      expect.objectContaining({ preferredPreset: "2:17" }));
  });

  it("accepts multiple local files and finishes preparing them while offline storage is pending", async () => {
    const files = ["PlainsoundOrgan.sf2", "PlainsoundHarpsichord.sf2", "PlainsoundSrutibox.sf2"]
      .map(name => new File(["test bank"], name));
    storageMock.store.mockImplementation(() => new Promise(() => {}));
    fluidsynthMock.load.mockResolvedValue({ soundfontId: 1 });
    const onChange = vi.fn();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    const picker = screen.getByLabelText("Local SoundFonts to load");
    expect(picker.multiple).toBe(true);
    fireEvent.change(picker, { target: { files: { ...files, length: files.length } } });
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalledTimes(4));
    act(() => {
      fluidsynthMock.engine = { soundfontCache: {
        preparedKeys: files.map(file => `https://soundfonts.plainsound.org/${file.name}`),
        estimatedBytes: 15 * 1024 ** 2,
        budgetBytes: 512 * 1024 ** 2,
      } };
      fluidsynthMock.listeners.forEach(listener => listener(fluidsynthMock.engine));
    });
    expect(await screen.findByText(`Loaded: ${files.map(file => file.name).join(", ")}`)).toBeTruthy();
    expect(screen.getByLabelText("Load SoundFonts").value).toBe(files.at(-1).name);
    expect(screen.getByText(/^Memory: 15 MB of /)).toBeTruthy();
    expect(screen.queryByText(/Selected files:|ready for patch changes/)).toBeNull();
    expect(fluidsynthMock.load.mock.calls.filter(([, options]) => options.prepareOnly).map(([file]) => file)).toEqual(files);
    expect(fluidsynthMock.load.mock.lastCall[0].name).toBe("PlainsoundOrgan.sf2");
    expect(storageMock.store).toHaveBeenCalledTimes(3);
    expect(fetch).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows only the on/off row when shut down, and worklet memory once an engine runs with output off", () => {
    const onChange = vi.fn();
    render(<FluidSynthSettings settings={{ output_fluidsynth: false }} onChange={onChange} />);
    expect(screen.getByLabelText("Use FluidSynth output")).toBeTruthy();
    expect(screen.getByText(`(${fluidSynthSource.release})`).classList.contains("settings-form__feedback")).toBe(true);
    expect(screen.queryByText("Loaded: None")).toBeNull();
    expect(screen.queryByLabelText("Load SoundFonts")).toBeNull();
    const mib = 1024 * 1024;
    act(() => {
      fluidsynthMock.engine = { soundfontCache: { estimatedBytes: 200 * mib, preparedBytes: 100 * mib, budgetBytes: 384 * mib,
        wasmHeapCapacityBytes: 120 * mib, preparedKeys: [] } };
      fluidsynthMock.listeners.forEach(listener => listener(fluidsynthMock.engine));
    });
    expect(screen.getByText(/^Memory: 200 MB of /)).toBeTruthy();
    expect(screen.queryByText(/WASM heap capacity/)).toBeNull();
    expect(screen.getByRole("button", { name: "Download to Hexatone" }).closest(".fluidsynth-settings__load-row")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Prepare Organ, Harpsichord and Srutibox" })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows Unload All and Remove All in the Memory row only when they would act, and removes every copy after confirming", async () => {
    const view = render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Unload All" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove All" })).toBeNull();
    view.unmount();

    const names = ["PlainsoundOrganGedackt.sf2", "PlainsoundSrutibox.sf2"];
    workingSoundfontKeys.mockResolvedValue(names.map(hostedUrl));
    fluidsynthMock.engine = { soundfontCache: { keys: [hostedUrl(names[0])], preparedKeys: [hostedUrl(names[0])], estimatedBytes: 0, budgetBytes: 1 } };
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const removeAll = await screen.findByRole("button", { name: "Remove All" });
    expect(screen.getByRole("button", { name: "Unload All" })).toBeTruthy();
    expect(removeAll.closest(".fluidsynth-settings__summary-line").textContent).toContain("Memory:");

    mountPageDialogHost();
    fireEvent.click(removeAll);
    expect(await answerPageDialog("Cancel")).toBe("Remove all 2 SoundFonts from this browser?");
    expect(storageMock.remove).not.toHaveBeenCalled();
    fireEvent.click(removeAll);
    await answerPageDialog("Remove");
    await vi.waitFor(() => expect(storageMock.remove).toHaveBeenCalledTimes(names.length));
    workingSoundfontKeys.mockResolvedValue([]);
    storageMock.remove.mockReset();
  });

  it("offers the hosted Trommeten bank in Load SoundFonts, and in Current SoundFont once it has a copy", async () => {
    const name = "PlainsoundOrganTrommeten.sf2";
    const view = render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    expect(within(screen.getByLabelText("Load SoundFonts")).getByRole("option", { name })).toBeTruthy();
    // Nothing loaded or available: no Current SoundFont menu at all.
    expect(screen.queryByLabelText("Current SoundFont")).toBeNull();
    view.unmount();
    workingSoundfontKeys.mockResolvedValue([hostedUrl(name)]);
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    expect(await within(await screen.findByLabelText("Current SoundFont")).findByRole("option", { name: name + " (available)" })).toBeTruthy();
  });

  it("distinguishes saved references, banks waiting for silence and banks ready after restore", () => {
    rememberPerformanceBanks([], [{ name: "Organ.sf2" }, { name: "Missing.sf2" }], true);
    const props = { settings: { output_fluidsynth: true }, onChange: vi.fn() };
    const view = render(<FluidSynthSettings {...props}
      restoreProgress={{ phase: "waiting", name: "Organ.sf2", index: 1, total: 2 }} />);
    const loadMenu = screen.getByLabelText("Load SoundFonts");
    expect(screen.getByRole("status").textContent).toContain("Organ.sf2 loads when notes stop");
    // A saved reference with no copy here is not choosable: no Current SoundFont yet.
    expect(screen.queryByLabelText("Current SoundFont")).toBeNull();
    expect(within(loadMenu).getByRole("option", { name: "Organ.sf2" })).toBeTruthy();
    fluidsynthMock.engine = { soundfontCache: { keys: ["local:Organ.sf2"], preparedKeys: ["local:Organ.sf2"] } };
    act(() => fluidsynthMock.listeners.forEach(listener => listener(fluidsynthMock.engine)));
    view.rerender(<FluidSynthSettings {...props} restoreProgress={{ phase: "complete", prepared: 1,
      unavailable: [{ name: "Missing.sf2", reason: "Database unavailable" }] }} />);
    expect(within(screen.getByLabelText("Current SoundFont")).getByRole("option", { name: "Organ.sf2 (loaded)" })).toBeTruthy();
    expect(within(loadMenu).getByRole("option", { name: "Organ.sf2 (loaded)" })).toBeTruthy();
    expect(screen.getByText("Loaded: Organ.sf2")).toBeTruthy();
    expect(screen.getByText("Couldn't reload Missing.sf2")).toBeTruthy();
  });

  it("discovers an unlisted browser copy and consolidates phone allocation failures across both menus", async () => {
    const names = Array.from({ length: 5 }, (_, i) => `Bank${i}.sf2`);
    rememberPerformanceBanks([], names.slice(0, 4).map(name => ({ name })), true);
    workingSoundfontKeys.mockResolvedValueOnce(names.map(name => `local:${name}`));
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      restoreProgress={{ phase: "complete", unavailable: names.slice(0, 4).map(name =>
        ({ name, reason: "RangeError: Out of memory" })) }} />);
    for (const label of ["Load SoundFonts", "Current SoundFont"]) {
      const menu = within(screen.getByLabelText(label));
      for (const name of names) expect(await menu.findByRole("option", { name: name + " (available)" })).toBeTruthy();
    }
    expect(screen.getByText("Couldn't reload " + names.slice(0, 4).join(", "))).toBeTruthy();
    expect(screen.queryByText(/RangeError/)).toBeNull();
  });

  it("downloads another bank without replacing the selected sound's playing bank, and shows the playing bank afterwards", async () => {
    sessionStorage.removeItem("hexatone_fluidsynth_collapsed");
    fluidsynthMock.engine = { soundfontSource: { name: "PlainsoundOrgan.sf2" }, soundfontId: 1,
      presets: [], soundfontCache: { preparedKeys: [] } };
    fluidsynthMock.load.mockResolvedValue({ soundfontId: 2 });
    const onChange = vi.fn();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Show SoundFont Player settings" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), {
      target: { value: "PlainsoundHarpsichord.sf2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Download to Hexatone" }));
    await vi.waitFor(() => expect(screen.getByLabelText("Load SoundFonts").value).toBe("PlainsoundOrgan.sf2"));
    expect(fluidsynthMock.load).toHaveBeenCalledOnce();
    expect(fluidsynthMock.load).toHaveBeenCalledWith(expect.objectContaining({ name: "PlainsoundHarpsichord.sf2" }),
      expect.objectContaining({ prepareOnly: true }));
    expect(screen.getByLabelText("Current SoundFont").value).toBe("PlainsoundOrgan.sf2");
  });

  it("lists only choosable banks in Current SoundFont, with the same labels, and switches to a resident bank directly", async () => {
    const name = "PlainsoundHarpsichord.sf2";
    const url = `https://soundfonts.plainsound.org/${name}`;
    rememberPerformanceBanks([], [{ name, url }], true);
    fluidsynthMock.engine = { soundfontId: null, soundfontCache: { keys: [url], preparedKeys: [url] } };
    fluidsynthMock.load.mockResolvedValue({ presets: [{ bank: 0, program: 3 }] });
    const onChange = vi.fn();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    const playback = screen.getByLabelText("Current SoundFont");
    const options = menu => [...menu.options].slice(1).map(option => [option.value, option.textContent]);
    expect(options(playback)).toEqual(options(screen.getByLabelText("Load SoundFonts"))
      .filter(([, label]) => / \((loaded|available)\)$/.test(label)));
    expect(within(playback).queryByRole("option", { name: "PlainsoundSrutibox.sf2" })).toBeNull();
    expect(within(screen.getByLabelText("Load SoundFonts")).getByRole("option", { name: "PlainsoundSrutibox.sf2" })).toBeTruthy();
    expect(within(playback).getByRole("option", { name: name + " (loaded)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load Hexatone SoundFont" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose Local File" })).toBeNull();
    fireEvent.change(playback, { target: { value: name } });
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith("fluidsynth_preset", "0:3"));
    expect(fluidsynthMock.load).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("hands full-size phone downloads to the browser without starting FluidSynth", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    fetch.mockResolvedValue(new Response(null, { headers: { "content-length": "123456789" } }));
    const name = "PlainsoundOrgan16.sf2";
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const options = within(screen.getByLabelText("Load SoundFonts"));
    expect(options.queryByRole("option", { name: "PlainsoundOrgan.sf2" })).toBeNull();
    expect(options.queryByRole("option", { name: "PlainsoundHarpsichord16.sf2" })).toBeNull();
    expect(options.getByRole("option", { name: "PlainsoundHarpsichord.sf2" })).toBeTruthy();
    expect(options.getByRole("option", { name: "NorrfjardenChurchOrgan-Hauptwerk.sf2" })).toBeTruthy();
    for (const suffix of ["_I", "_II"]) {
      expect(options.getByRole("option", { name: "PlainsoundHarpsichordBlanchet" + suffix + ".sf2" })).toBeTruthy();
    }
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: name } });
    const button = screen.getByRole("button", { name: "Download to Device" });
    let link;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () { link = this; });
    fireEvent.click(button);
    click.mockRestore();
    expect(link.href).toBe("https://soundfonts.plainsound.org/" + name);
    expect(link.target).toBe("_blank");
    expect(screen.queryByRole("button", { name: "Download to Hexatone" })).toBeNull();
    expect(await screen.findByText("Download ca. 123 MB")).toBeTruthy();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(link.href, expect.objectContaining({ method: "HEAD" }));
    expect(fluidsynthMock.load).not.toHaveBeenCalled();
  });

  it("also offers a direct device download for single registers on phone", () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    const name = "PlainsoundHarpsichordBlanchet_II.sf2";
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: name } });
    expect(screen.getByText("Download ca. 93 MB")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download to Device" }).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Download to Hexatone" }).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Download to Device" }));
    expect(readPerformanceBanks().find(bank => bank.name === name)?.deviceCopy).toBe(true);
    act(() => {
      fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name }, presets: [{ bank: 0, program: 0 }] };
      fluidsynthMock.listeners.forEach(listener => listener(fluidsynthMock.engine));
    });
    expect(screen.queryByRole("button", { name: "Save Current SoundFont" })).toBeNull();
  });

  it("keeps an oversized SF2 browsable while loading a single preset and after allocation fails", async () => {
    const name = "PlainsoundHarpsichord.sf2";
    const url = "https://soundfonts.plainsound.org/" + name;
    const fixture = sineSoundfont();
    const padding = Buffer.alloc(65536);
    padding.write("JUNK");
    padding.writeUInt32LE(padding.length - 8, 4);
    fixture.writeUInt32LE(fixture.length + padding.length - 8, 4);
    const blob = new FileBlob([fixture, padding]);
    const readWholeBank = vi.spyOn(blob, "arrayBuffer");
    storageMock.read.mockResolvedValue({ blob });
    workingSoundfontKeys.mockResolvedValue([url]);
    fluidsynthMock.engine = { soundfontCache: { budgetBytes: 24000, keys: [], estimatedBytes: 0 } };
    let rejectLoad;
    fluidsynthMock.load.mockImplementation(async (source, options) => {
      if (options.prepareOnly) await source.arrayBuffer();
      await options.onBytesReady(source, new ArrayBuffer(4));
      return new Promise((resolve, reject) => { rejectLoad = reject; });
    });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: name } });
    fireEvent.click(await screen.findByRole("button", { name: "Load" }));
    const menu = await screen.findByLabelText("FluidSynth preset");
    await within(menu).findByRole("option", { name: "Sine (bank 0, program 0)" });
    act(() => fluidsynthMock.listeners.forEach(notify => notify(fluidsynthMock.engine)));
    expect(screen.getByLabelText("Current SoundFont").value).toBe(name);
    fireEvent.change(menu, { target: { value: "0:0" } });
    await vi.waitFor(() => expect(fluidsynthMock.load.mock.lastCall[0]).toBeInstanceOf(File));
    const [selected, options] = fluidsynthMock.load.mock.lastCall;
    expect(selected.size * 2).toBeLessThan(24000);
    expect(options.preferredPreset).toBe("0:0");
    for (const label of ["Load SoundFonts", "Current SoundFont"]) {
      const bankMenu = screen.getByLabelText(label);
      expect(bankMenu.value).toBe(name);
      expect(within(bankMenu).queryByRole("option", { name: / – Sine/ })).toBeNull();
      expect(within(bankMenu).getByRole("option", { name: name + " (available)" })).toBeTruthy();
    }
    expect(within(menu).getByRole("option", { name: "Sine (bank 0, program 0)" })).toBeTruthy();
    expect(menu.disabled).toBe(false);
    expect(storageMock.store).not.toHaveBeenCalled();
    await act(async () => rejectLoad(new RangeError("Out of memory")));
    expect(menu.disabled).toBe(false);
    expect(screen.getByLabelText("Current SoundFont").value).toBe(name);
    expect(readWholeBank).not.toHaveBeenCalled();
  });

  it("keeps an oversized hosted bank available to save without loading it into the player", async () => {
    const name = "PlainsoundHarpsichord.sf2";
    const url = "https://soundfonts.plainsound.org/" + name;
    fluidsynthMock.engine = { soundfontCache: { budgetBytes: 4, estimatedBytes: 0 } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))));
    storageMock.store.mockImplementationOnce(async (_source, blob) => {
      storageMock.read.mockResolvedValue({ blob });
      workingSoundfontKeys.mockResolvedValue([url]);
      soundfontCopiesChanged.dispatchEvent(new Event("change"));
    });
    const nativeLoad = vi.fn();
    fluidsynthMock.load.mockImplementation(async source => nativeLoad(await source.arrayBuffer()));
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "Download to Hexatone" }));
    await screen.findByText(/too large to preload/);
    expect(nativeLoad).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save Selected SoundFont" }));
    await vi.waitFor(() => expect(storageMock.save).toHaveBeenCalledWith(name, expect.objectContaining({ size: 3 })));
  });

  it("shows Lute download progress and only its own budget warning after a failed Principal restore", async () => {
    const principal = "PlainsoundOrganPrincipal.sf2";
    const lute = "PlainsoundHarpsichordLute.sf2";
    const reason = "SoundFont memory budget exceeded";
    rememberPerformanceBanks([], [{ name: principal }], true);
    let finish;
    const release = new Promise(resolve => { finish = resolve; });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(new Uint8Array(2));
        await release;
        controller.close();
      },
    }), { headers: { "content-length": "4" } })));
    fluidsynthMock.load.mockImplementation(async (source, options) => {
      await source.arrayBuffer(options.onDownloadProgress).catch(() => {});
      throw new Error(reason);
    });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      restoreProgress={{ phase: "complete", unavailable: [{ name: principal, reason }] }} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: lute } });
    fireEvent.click(screen.getByRole("button", { name: "Download to Hexatone" }));
    await vi.waitFor(() => expect(screen.getByRole("progressbar").value).toBe(50));
    expect(screen.getByRole("button", { name: "Cancel Download" }).disabled).toBe(false);
    expect(screen.queryByText(/Principal.sf2 exceeds/)).toBeNull();
    finish();
    await screen.findByText(/Memory full; /);
    expect(screen.getAllByText(/Memory full; /)).toHaveLength(1);
  });

  it("hides an earlier missing Principal recall when a manual Lute preload fails", async () => {
    const principal = "PlainsoundOrganPrincipal.sf2";
    const lute = "PlainsoundHarpsichordLute.sf2";
    fluidsynthMock.load.mockRejectedValue(new Error("SoundFont memory budget exceeded"));
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={{ name: principal, preset: "0:3" }} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: lute } });
    fireEvent.click(screen.getByRole("button", { name: "Download to Hexatone" }));
    await screen.findByText(`Memory full; ${lute} loads when chosen`);
    // The missing Principal is the FluidSynth notice's to report, not the panel's.
    expect(screen.queryAllByRole("status").some(status => status.textContent.includes(principal))).toBe(false);
  });

  it("replaces a restore warning with one readable failure when the same bank is retried", async () => {
    const name = "Extra.sf2";
    const reason = "RuntimeError: Aborted(RangeError: allocation failed)";
    rememberPerformanceBanks([], [{ name, url: "" }], true);
    fluidsynthMock.load.mockRejectedValueOnce(new Error(reason));
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      restoreProgress={{ phase: "complete", unavailable: [{ name, reason }] }} />);
    const message = /too large to preload/;
    expect(screen.getByText("Couldn't reload " + name)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Local SoundFonts to load"), {
      target: { files: [new File(["bank"], name)] },
    });
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalled());
    await screen.findByText(message);
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.queryByText(/RuntimeError/i)).toBeNull();
  });

  it("starts the shut-down player with the remembered bank and preset from the collapsed fieldset", async () => {
    sessionStorage.setItem("hexatone_fluidsynth_collapsed", "true");
    const name = "Extra.sf2";
    sessionStorage.setItem("fluidsynth_last_soundfont_source", JSON.stringify({ name }));
    sessionStorage.setItem("hexatone_manual_soundfont", JSON.stringify({ name }));
    localStorage.setItem("fluidsynth_bank_presets", JSON.stringify({ "local:Extra.sf2": "0:4" }));
    storageMock.read.mockResolvedValue({ blob: new Blob(["bank"]) });
    fluidsynthMock.load.mockResolvedValue({ presets: [{ bank: 0, program: 4 }] });
    const onChange = vi.fn();
    render(<FluidSynthSettings settings={{ output_fluidsynth: false }} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Shut Down FluidSynth" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Use FluidSynth output"));
    expect(onChange).toHaveBeenCalledWith("output_fluidsynth", true);
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalledWith(expect.objectContaining({ name }),
      expect.objectContaining({ preferredPreset: "0:4" })));
  });

  it("activates resident PlainsoundOrgan for Default after Gedackt unloads, without reading the available file", async () => {
    const compact = "PlainsoundOrganGedackt.sf2";
    const full = "PlainsoundOrgan.sf2";
    const url = name => "https://soundfonts.plainsound.org/" + name;
    workingSoundfontKeys.mockResolvedValue([url(compact), url(full)]);
    const preset = { bank: 0, program: 1, name: "Gedackt" };
    const engine = { soundfontId: 2, soundfontSource: { name: compact, url: url(compact) },
      presets: [preset], selectedPreset: preset, soundfontCache: { keys: [url(compact), url(full)] } };
    fluidsynthMock.engine = engine;
    fluidsynthMock.load.mockImplementation(async (source, options) => {
      expect(source.name).toBe(full);
      expect(options.preferredPreset).toBe("0:1");
      Object.assign(engine, { soundfontSource: source, soundfontId: 1, selectedPreset: preset, presets: [preset] });
      return { presets: [preset], selectedPreset: preset };
    });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: compact } });
    fireEvent.click(screen.getByRole("button", { name: "Unload" }));
    act(() => {
      Object.assign(engine, { soundfontId: null, soundfontSource: null, presets: [], selectedPreset: null,
        soundfontCache: { keys: [url(full)] } });
      fluidsynthMock.listeners.forEach(notify => notify(engine));
    });
    await vi.waitFor(() => expect(screen.getByLabelText("FluidSynth preset").value).toBe("0:1"));
    expect(screen.getByLabelText("Current SoundFont").value).toBe(full);
    expect(fluidsynthMock.load).toHaveBeenCalledTimes(1);
    expect(storageMock.read).not.toHaveBeenCalled();
  });

  it("keeps an available bank's known programs selectable after unloading its samples", async () => {
    const name = "PlainsoundOrganGedackt.sf2";
    const url = "https://soundfonts.plainsound.org/" + name;
    const presets = [{ name: "Gedackt", bank: 0, program: 1 }, { name: "Alternate", bank: 1, program: 2 }];
    workingSoundfontKeys.mockResolvedValue([url]);
    fluidsynthMock.engine = { soundfontId: 3, soundfontSource: { name, url }, presets, selectedPreset: presets[0] };
    const view = render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "Unload" }));
    act(() => {
      fluidsynthMock.engine = { soundfontId: null, presets: [] };
      fluidsynthMock.listeners.forEach(notify => notify(fluidsynthMock.engine));
    });
    view.unmount();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const choice = await screen.findByRole("option", { name: "Alternate (bank 1, program 2)" });
    expect(fluidsynthMock.load).not.toHaveBeenCalled();
    fluidsynthMock.load.mockImplementation(async source => {
      Object.assign(fluidsynthMock.engine, { soundfontId: 1, soundfontSource: source, selectedPreset: presets[1], presets });
      return { presets, selectedPreset: presets[1] };
    });
    fireEvent.change(screen.getByLabelText("FluidSynth preset"), { target: { value: choice.value } });
    await vi.waitFor(() => expect(screen.getByLabelText("FluidSynth preset").value).toBe("1:2"));
    expect(fluidsynthMock.load).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name }),
      expect.objectContaining({ preferredPreset: "1:2" }));
  });

  it("keeps the unloaded sound selected and offers a fresh dismissible notice when its copy is removed", async () => {
    const name = "PlainsoundOrganGedackt.sf2";
    const url = "https://soundfonts.plainsound.org/" + name;
    workingSoundfontKeys.mockResolvedValue([url]);
    const recall = createSoundRecall(() => ({}));
    recall.dismissBankNotice(0);
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name, url }, presets: [] };
    const settings = { output_fluidsynth: true };
    render(<><FluidSynthSettingsView settings={settings} onChange={vi.fn()} soundRecall={recall} />
      <MissingSoundfontAlert lookupComplete recall={recall} /></>);
    const menu = await screen.findByLabelText("Current SoundFont");
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "Unload" }));
    const warning = name + " unloads when notes stop";
    expect(screen.getByText(warning)).toBeTruthy();
    act(() => {
      fluidsynthMock.engine = { soundfontId: null, presets: [] };
      for (const notify of fluidsynthMock.listeners) notify(fluidsynthMock.engine);
    });
    await vi.waitFor(() => expect(menu.selectedOptions[0].textContent).toBe(name + " (available)"));
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    storageMock.remove.mockImplementationOnce(async () => {
      workingSoundfontKeys.mockResolvedValue([]);
      soundfontCopiesChanged.dispatchEvent(new Event("change"));
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    // Nothing loaded or available any more: the menu is gone, not left on a stale bank.
    expect(menu.isConnected ? menu.value : "").toBe("");
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("clears the playing bank, leaving it in Load SoundFonts but not in Current SoundFont", async () => {
    const name = "Organ.sf2";
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name }, presets: [{ bank: 0, program: 0 }] };
    fluidsynthMock.stop.mockImplementationOnce(async () => {
      fluidsynthMock.engine = null;
      for (const notify of fluidsynthMock.listeners) notify(null);
    });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const picker = screen.getByLabelText("Current SoundFont");
    expect(picker.value).toBe(name);
    fireEvent.click(screen.getByRole("button", { name: "Shut Down FluidSynth" }));
    await vi.waitFor(() => expect(picker.value).toBe(""));
    expect(within(picker).queryByRole("option", { name })).toBeNull();
    expect(within(screen.getByLabelText("Load SoundFonts")).getByRole("option", { name })).toBeTruthy();
  });

  it("keeps an oversized local bank in the library and loads it on playback selection", async () => {
    const name = "Extra.sf2";
    const file = new File(["bank"], name);
    fluidsynthMock.load.mockRejectedValueOnce(new Error("SoundFont memory budget exceeded"));
    fluidsynthMock.load.mockResolvedValueOnce({ presets: [{ bank: 0, program: 2 }] });
    const onChange = vi.fn();
    const view = render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Local SoundFonts to load"), { target: { files: [file] } });
    expect(await screen.findByText(`Memory full; ${name} loads when chosen`)).toBeTruthy();
    expect(storageMock.store).toHaveBeenCalledWith(file, file);
    expect(readPerformanceBanks()).toEqual([{ name, url: "", preload: true, deviceCopy: true }]);
    expect(onChange).not.toHaveBeenCalled();
    view.unmount();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    const playback = screen.getByLabelText("Current SoundFont");
    expect(within(playback).getByRole("option", { name: `${name} (available)` })).toBeTruthy();
    fireEvent.change(playback, { target: { value: name } });
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith("fluidsynth_preset", "0:2"));
    expect(fluidsynthMock.load.mock.lastCall[0].url).toBe(`local:${name}`);
    expect(fluidsynthMock.load.mock.lastCall[1].prepareOnly).toBeUndefined();
  });

  it("switches an available bank to Current after held notes release when preloading exceeds memory", async () => {
    const name = "PlainsoundHarpsichordLute.sf2";
    const url = "https://soundfonts.plainsound.org/" + name;
    workingSoundfontKeys.mockResolvedValueOnce([url]);
    fluidsynthMock.engine = { soundfontCache: { estimatedBytes: 80, budgetBytes: 100 } };
    fluidsynthMock.load.mockImplementation(async source => {
      await source.arrayBuffer();
      return { presets: [{ bank: 0, program: 0 }] };
    });
    storageMock.read.mockResolvedValue({ blob: new FileBlob([new Uint8Array(20)]) });
    let idle = false;
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      keysRef={{ current: { isSoundInteractionIdle: () => idle } }} />);
    const menu = screen.getByLabelText("Load SoundFonts");
    await within(menu).findByRole("option", { name: name + " (available)" });
    fireEvent.change(menu, { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await vi.waitFor(() => expect(storageMock.read).toHaveBeenCalledWith(url));
    expect(fluidsynthMock.stop).not.toHaveBeenCalled();
    idle = true;
    await vi.waitFor(() => expect(screen.getByLabelText("Current SoundFont").value).toBe(name));
    expect(fluidsynthMock.stop).not.toHaveBeenCalled();
  });

  it("removes an imported custom bank from both menus and its restore list", async () => {
    fluidsynthMock.load.mockResolvedValue({ presets: [] });
    const name = "Custom.sf2";
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Local SoundFonts to load"), {
      target: { files: [new File(["font"], name)] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await vi.waitFor(() => expect(screen.getByLabelText("Load SoundFonts").value).toBe(""));
    expect(storageMock.remove).toHaveBeenCalledWith("local:" + name);
    expect(fluidsynthMock.stop).toHaveBeenCalledWith("local:" + name);
    expect(readPerformanceBanks().some(bank => bank.name === name)).toBe(false);
    expect(within(screen.getByLabelText("Load SoundFonts")).queryByRole("option", { name: /Custom.sf2/ })).toBeNull();
    // Nothing else is choosable, so Current SoundFont is gone; if shown, it has no Custom.sf2.
    const current = screen.queryByLabelText("Current SoundFont");
    if (current) expect(within(current).queryByRole("option", { name: /Custom.sf2/ })).toBeNull();
  });

  it("unpins one bank without removing the library entry or changing playback", () => {
    rememberPerformanceBanks([], [{ name: "Local.sf2" }, { name: "Other.sf2" }], true);
    fluidsynthMock.engine = { soundfontCache: { preparedKeys: ["local:Local.sf2"] } };
    const onChange = vi.fn();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Load SoundFonts"), { target: { value: "Local.sf2" } });
    fireEvent.click(screen.getByRole("button", { name: "Unload" }));
    expect(fluidsynthMock.stop).toHaveBeenCalledWith("local:Local.sf2");
    expect(readPerformanceBanks().map(({ preload }) => preload)).toEqual([false, true]);
    expect(within(screen.getByLabelText("Current SoundFont"))
      .getByRole("option", { name: /Local.sf2/ })).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("cancels an on-demand load while it waits for silence and returns to the playing bank", async () => {
    rememberPerformanceBanks([], [{ name: "Next.sf2" }], false);
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "Current.sf2" }, presets: [{ bank: 0, program: 0 }] };
    fluidsynthMock.load.mockImplementation((_source, { signal, onWaitingForSilence }) => {
      onWaitingForSilence();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    workingSoundfontKeys.mockResolvedValue(["local:Next.sf2"]);
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const playback = await chooseCurrent("Next.sf2");
    fireEvent.click(await screen.findByRole("button", { name: "Cancel Load" }));
    expect(playback.value).toBe("Current.sf2");
    expect(screen.queryByText(/loads when notes stop/)).toBeNull();
  });

  it("does not save a temporary working bank as offline again during recall", async () => {
    const bytes = new ArrayBuffer(3);
    storageMock.read.mockResolvedValue({ offline: false, blob: { size: 3, arrayBuffer: async () => bytes } });
    fluidsynthMock.load.mockImplementation(async source => {
      await source.arrayBuffer();
      return { presets: [] };
    });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={BUILTIN_USER_SOUNDS[0].soundfont} />);
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveResolved());
    expect(storageMock.store).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retains the latest volume when an asynchronous recalled bank finishes loading", async () => {
    let finishLoad;
    storageMock.read.mockResolvedValue({ blob: new Blob([new Uint8Array([1])]) });
    fluidsynthMock.load.mockImplementation(() => new Promise(resolve => { finishLoad = resolve; }));
    const setVolume = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "Previous.sf2" },
      presets: [{ bank: 0, program: 0 }], setVolume };
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={{ name: "PlainsoundOrgan.sf2", preset: "0:4", volume: 30, reverb: 15,
        smoothing: { pressureMs: 0, expressionMs: 0, minimumMs: 0 } }} />);
    await vi.waitFor(() => expect(finishLoad).toBeTypeOf("function"));
    fireEvent.keyDown(screen.getByRole("slider", { name: "FluidSynth volume" }), { key: "ArrowRight" });
    await act(async () => { finishLoad({ presets: [{ bank: 0, program: 4 }] }); });
    expect(setVolume).toHaveBeenLastCalledWith(31);
    expect(screen.getByRole("slider", { name: "FluidSynth volume" }).getAttribute("aria-valuenow")).toBe("31");
  });

  it("can recall the active backup bank even when browser storage fails", async () => {
    storageMock.read.mockRejectedValue(new Error("Storage unavailable"));
    const selectPreset = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "PlainsoundOrganGedackt.sf2" }, selectPreset };
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={BUILTIN_USER_SOUNDS[0].soundfont} />);
    await vi.waitFor(() => expect(selectPreset).toHaveBeenCalledWith({ bank: 0, program: 1 }, { deferAttackProgram: true }));
    expect(fluidsynthMock.load).not.toHaveBeenCalled();
  });

  it("preserves edited patch and controls across off/on and still allows explicit recall", () => {
    sessionStorage.setItem("hexatone_fluidsynth_collapsed", "false");
    const selectPreset = vi.fn(preset => { fluidsynthMock.engine.selectedPreset = preset; });
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "Organ.sf2" },
      presets: [{ bank: 0, program: 1, name: "One" }, { bank: 0, program: 2, name: "Two" }],
      selectPreset, setVolume: vi.fn(), setReverb: vi.fn(), setSmoothing: vi.fn() };
    const soundRecall = { name: "Organ.sf2", preset: "0:1", volume: 30, reverb: 15,
      smoothing: { pressureMs: 80, expressionMs: 0, minimumMs: 20 } };
    const props = { onChange: vi.fn(), soundRecall };
    const view = render(<FluidSynthSettings {...props} settings={{ output_fluidsynth: true }} />);
    fireEvent.change(screen.getByLabelText("FluidSynth preset"), { target: { value: "0:2" } });
    for (const label of ["FluidSynth volume", "FluidSynth reverb", "Pressure Smoothing (ms)", "Minimum Smoothing (ms)"])
      fireEvent.keyDown(screen.getByRole("slider", { name: label }), { key: "ArrowRight" });
    view.rerender(<FluidSynthSettings {...props} settings={{ output_fluidsynth: false }} />);
    view.rerender(<FluidSynthSettings {...props} settings={{ output_fluidsynth: true }} />);
    expect(selectPreset).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("FluidSynth preset").value).toBe("0:2");
    for (const [label, value] of [["FluidSynth volume", 31], ["FluidSynth reverb", 16],
      ["Pressure Smoothing (ms)", 81], ["Minimum Smoothing (ms)", 21]])
      expect(screen.getByRole("slider", { name: label }).getAttribute("aria-valuenow")).toBe(String(value));
    view.rerender(<FluidSynthSettings {...props} soundRecall={{ ...soundRecall }} settings={{ output_fluidsynth: true }} />);
    expect(selectPreset).toHaveBeenLastCalledWith({ bank: 0, program: 1 }, { deferAttackProgram: true });
    expect(screen.getByRole("slider", { name: "FluidSynth volume" }).getAttribute("aria-valuenow")).toBe("30");
  });

  it("loads the full Organ for Baroque Organ on a laptop when both files are stored but cold", async () => {
    storageMock.read.mockResolvedValue({ blob: new Blob([new Uint8Array([1])]) });
    fluidsynthMock.load.mockResolvedValue({ presets: [{ bank: 0, program: 3 }] });
    const sound = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Baroque Organ");
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={sound.soundfont} />);
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalled());
    expect(fluidsynthMock.load.mock.calls[0][0].name).toBe("PlainsoundOrgan.sf2");
    expect(fluidsynthMock.load.mock.calls[0][1].preferredPreset).toBe("0:3");
  });

  it("recalls the cached full Organ if the slim Gedackt bank is unavailable", async () => {
    storageMock.read.mockImplementation(async key => key.endsWith("PlainsoundOrgan.sf2")
      ? { blob: new Blob([new Uint8Array([1])]) } : undefined);
    fluidsynthMock.load.mockResolvedValue({ presets: [{ bank: 0, program: 1 }] });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={BUILTIN_USER_SOUNDS[0].soundfont} />);
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalled());
    await vi.waitFor(() => expect(screen.getByLabelText("Load SoundFonts").value).toBe("PlainsoundOrgan.sf2"));
    expect(fluidsynthMock.load.mock.calls[0][0].name).toBe("PlainsoundOrgan.sf2");
    expect(fluidsynthMock.load.mock.calls[0][1].preferredPreset).toBe("0:1");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the active slim Harpsichord bank even when the full bank is stored", async () => {
    storageMock.read.mockResolvedValue({ blob: new Blob([new Uint8Array([1])]) });
    const selectPreset = vi.fn(), onChange = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "PlainsoundHarpsichordLute.sf2" }, selectPreset };
    const sound = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Harpsichord");
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange}
      soundRecall={sound.soundfont} />);
    await vi.waitFor(() => expect(selectPreset).toHaveBeenCalledWith({ bank: 0, program: 0 }, { deferAttackProgram: true }));
    expect(onChange).toHaveBeenCalledWith("fluidsynth_preset", "0:0");
    expect(fluidsynthMock.load).not.toHaveBeenCalled();
  });

  it.each([["PlainsoundHarpsichord.sf2", 3], ["PlainsoundHarpsichordLute.sf2", 0]])(
    "selects Lute when %s is supplied after a pending Harpsichord recall", async (name, program) => {
      const sound = BUILTIN_USER_SOUNDS.find(sound => sound.name === "Harpsichord");
      const onChange = vi.fn();
      fluidsynthMock.load.mockResolvedValue({ presets: [{ bank: 0, program }] });
      render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange}
        soundRecall={sound.soundfont} />);
      const library = screen.getByLabelText("Load SoundFonts");
      await vi.waitFor(() => expect(library.value).toBe("PlainsoundHarpsichord.sf2"));
      fireEvent.change(library, { target: { value: name } });
      expect(library.value).toBe(name);
      fireEvent.change(screen.getByLabelText("Local SoundFonts to load"), {
        target: { files: [new File(["soundfont"], name)] },
      });
      await vi.waitFor(() => expect(screen.getByRole("button", { name: "Import Local SoundFont(s)" }).disabled).toBe(false));
      fireEvent.change(screen.getByLabelText("Current SoundFont"), { target: { value: name } });
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith("fluidsynth_preset", `0:${program}`));
      expect(fluidsynthMock.load).toHaveBeenCalledWith(expect.objectContaining({ name }),
        expect.objectContaining({ preferredPreset: `0:${program}` }));
    },
  );

  it("recalls a user sound preset on the current bank without loading it again", () => {
    const selectPreset = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "Organ.sf2" },
      presets: [{ bank: 0, program: 4, name: "Stop" }], selectPreset };
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={{ name: "Organ.sf2", preset: "0:4", volume: 30, reverb: 15,
        smoothing: { pressureMs: 100, expressionMs: 80, minimumMs: 10 } }} />);
    expect(selectPreset).toHaveBeenCalledWith({ bank: 0, program: 4 }, { deferAttackProgram: true });
    expect(fluidsynthMock.load).not.toHaveBeenCalled();
    expect(screen.getByLabelText("FluidSynth volume").getAttribute("aria-valuenow")).toBe("30");
  });

  it("recalls a cached bank with the saved preset, overriding the last used preset", async () => {
    storageMock.read.mockResolvedValue({ blob: new Blob([new Uint8Array([1])]) });
    fluidsynthMock.load.mockResolvedValue({ presets: [{ bank: 0, program: 4 }] });
    const props = { onChange: vi.fn(), soundRecall: { name: "PlainsoundOrgan.sf2", preset: "0:4", volume: 30, reverb: 15,
      smoothing: { pressureMs: 100, expressionMs: 80, minimumMs: 10 } } };
    const view = render(<FluidSynthSettings {...props} settings={{ output_fluidsynth: true }} />);
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalled());
    expect(fluidsynthMock.load.mock.calls[0][1].preferredPreset).toBe("0:4");
    expect(fetch).not.toHaveBeenCalled();
    view.rerender(<FluidSynthSettings {...props} settings={{ output_fluidsynth: false }} />);
    view.rerender(<FluidSynthSettings {...props} settings={{ output_fluidsynth: true }} />);
    expect(fluidsynthMock.load).toHaveBeenCalledTimes(1);
  });

  it("asks for a missing bank instead of downloading during user sound recall", async () => {
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()}
      soundRecall={{ name: "Missing.sf2", preset: "0:4", volume: 30, reverb: 15,
        smoothing: { pressureMs: 100, expressionMs: 80, minimumMs: 10 } }} />);
    await act(async () => {});
    // The FluidSynth notice reports the missing bank; the panel stays quiet.
    expect(screen.queryByText(/Missing.sf2/)).toBeNull();
    expect(fluidsynthMock.load).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("hides the bank library while the player is off and collapsed", () => {
    sessionStorage.setItem("hexatone_fluidsynth_collapsed", "true");
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "MyOrgan.sf2" },
      presets: [{ bank: 0, program: 0, name: "Organ" }] };
    const view = render(<FluidSynthSettings settings={{ output_fluidsynth: false }} onChange={vi.fn()} />);
    expect(screen.getByLabelText("Use FluidSynth output")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Import Local SoundFont(s)" })).toBeNull();
    expect(screen.queryByLabelText("Load SoundFonts")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show SoundFont Player settings" }));
    expect(screen.getByRole("button", { name: "Import Local SoundFont(s)" })).toBeTruthy();
    expect(screen.getByLabelText("Load SoundFonts")).toBeTruthy();
    view.unmount();
    sessionStorage.setItem("hexatone_fluidsynth_collapsed", "true");
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Import Local SoundFont(s)" })).toBeTruthy();
  });

  it("collapses only smoothing with the shared toggle and remembers the choice", () => {
    sessionStorage.removeItem("hexatone_fluidsynth_collapsed");
    localStorage.setItem("fluidsynth_internal_smoothing", JSON.stringify({ pressureMs: 100, expressionMs: 80, minimumMs: 20 }));
    const setSmoothing = vi.fn(), onChange = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "MyOrgan.sf2" },
      presets: [{ bank: 0, program: 0, name: "Organ" }], setSmoothing };
    const settings = { output_fluidsynth: true };
    const view = render(<FluidSynthSettings settings={settings} onChange={onChange} />);
    const toggle = screen.getByRole("button", { name: "Show SoundFont Player settings" });
    expect(toggle.classList.contains("section-collapse-toggle")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.querySelector(".disclosure-toggle-glyph--collapsed")).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "Pressure Smoothing (ms)" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Expression Y Smoothing (ms)" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Minimum Smoothing (ms)" })).toBeNull();
    expect(screen.getByRole("slider", { name: "FluidSynth volume" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "FluidSynth reverb" })).toBeTruthy();
    expect(screen.getByLabelText("Current SoundFont")).toBeTruthy();
    expect(screen.getByLabelText("FluidSynth preset")).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.getByRole("slider", { name: "Pressure Smoothing (ms)" }).getAttribute("aria-valuenow")).toBe("100");
    expect(sessionStorage.getItem("hexatone_fluidsynth_collapsed")).toBe("false");
    view.unmount();
    render(<FluidSynthSettings settings={settings} onChange={onChange} />);
    expect(screen.getByRole("slider", { name: "Minimum Smoothing (ms)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide SoundFont Player settings" }));
    expect(screen.queryByRole("slider", { name: "Pressure Smoothing (ms)" })).toBeNull();
    expect(setSmoothing).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("floors enabled smoothing times at the shared minimum, listed first, and persists them", () => {
    localStorage.setItem("fluidsynth_internal_smoothing", JSON.stringify({ pressureMs: 100, expressionMs: 0, minimumMs: 20 }));
    const setSmoothing = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "MyOrgan.sf2" },
      presets: [{ bank: 0, program: 0, name: "Organ" }], setSmoothing };
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const names = screen.getAllByRole("slider").map(slider => slider.getAttribute("aria-label"));
    expect(names.indexOf("Minimum Smoothing (ms)")).toBe(names.indexOf("Pressure Smoothing (ms)") - 1);
    const minimum = screen.getByRole("slider", { name: "Minimum Smoothing (ms)" });
    const pressure = screen.getByRole("slider", { name: "Pressure Smoothing (ms)" });
    expect(minimum.getAttribute("aria-valuemax")).toBe("100");
    // Raising the minimum lifts the enabled time and stores it lifted.
    fireEvent.keyDown(minimum, { key: "End" });
    expect(setSmoothing).toHaveBeenLastCalledWith({ pressureMs: 100, expressionMs: 0, minimumMs: 100 });
    expect(JSON.parse(localStorage.getItem("fluidsynth_internal_smoothing")).pressureMs).toBe(100);
    fireEvent.keyDown(minimum, { key: "Home" });
    expect(pressure.getAttribute("aria-valuenow")).toBe("100");
    // An enabled time cannot go below the minimum; 0 is still off.
    for (let i = 0; i < 30; i++) fireEvent.keyDown(minimum, { key: "ArrowRight" });
    const floor = 30;
    expect(minimum.getAttribute("aria-valuenow")).toBe("30");
    pressure.focus();
    for (let i = 0; i < 600; i++) fireEvent.keyDown(pressure, { key: "ArrowLeft" });
    expect(pressure.getAttribute("aria-valuenow")).toBe(String(floor));
    fireEvent.keyDown(pressure, { key: "Home" });
    expect(setSmoothing).toHaveBeenLastCalledWith({ pressureMs: 0, expressionMs: 0, minimumMs: floor });
    // With both times off the minimum is greyed, reads "off" and is disabled.
    expect(minimum.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Minimum Smoothing (ms)").className).toBe("smoothing-off");
    expect(minimum.closest("label").textContent).toContain("off");
    fireEvent.keyDown(screen.getByRole("slider", { name: "Expression Y Smoothing (ms)" }), { key: "ArrowRight" });
    expect(setSmoothing).toHaveBeenLastCalledWith({ pressureMs: 0, expressionMs: floor, minimumMs: floor });
    expect(minimum.getAttribute("aria-disabled")).not.toBe("true");
  });
  it("persists independent smoothing faders and greys their labels only at zero", () => {
    const setSmoothing = vi.fn();
    fluidsynthMock.engine = { soundfontId: 1, soundfontSource: { name: "MyOrgan.sf2" },
      presets: [{ bank: 0, program: 0, name: "Organ" }], setSmoothing };
    const view = render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const pressure = screen.getByRole("slider", { name: "Pressure Smoothing (ms)" });
    const expression = screen.getByRole("slider", { name: "Expression Y Smoothing (ms)" });
    expect(screen.getByText("Pressure Smoothing (ms)").className).toBe("smoothing-off");
    expect(pressure.getAttribute("aria-valuemax")).toBe("500");
    fireEvent.keyDown(pressure, { key: "End" });
    fireEvent.keyDown(expression, { key: "ArrowRight" });
    expect(setSmoothing).toHaveBeenLastCalledWith({ pressureMs: 500, expressionMs: 1, minimumMs: 0 });
    expect(screen.getByText("Pressure Smoothing (ms)").className).toBe("");
    view.unmount();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    expect(screen.getByRole("slider", { name: "Pressure Smoothing (ms)" }).getAttribute("aria-valuenow")).toBe("500");
    fireEvent.keyDown(screen.getByRole("slider", { name: "Pressure Smoothing (ms)" }), { key: "Home" });
    expect(setSmoothing).toHaveBeenLastCalledWith({ pressureMs: 0, expressionMs: 1, minimumMs: 0 });
    expect(screen.getByText("Pressure Smoothing (ms)").className).toBe("smoothing-off");
  });
  afterEach(() => vi.unstubAllGlobals());
  it("uses the shared output fader styling", () => {
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    expect(screen.getByText("Built-in SoundFont Player").closest("fieldset").classList.contains("output-routing-fieldset")).toBe(true);
  });
  beforeEach(() => {
    importedSoundfonts.clear();
    workingSoundfontKeys.mockReset().mockResolvedValue([]);
    fluidsynthMock.stop.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
    })));
    localStorage.clear();
    sessionStorage.clear();
    sessionStorage.setItem("hexatone_fluidsynth_collapsed", "false");
    fluidsynthMock.engine = null;
    fluidsynthMock.load.mockReset();
    fluidsynthMock.listeners.clear();
    storageMock.read.mockReset().mockResolvedValue(null);
    storageMock.store.mockReset().mockResolvedValue(undefined);
    storageMock.save.mockReset();
  });

  it.each([true, false])("exports the file with Restore set to %s and hides browser copy controls", async restore => {
    localStorage.setItem(SOUND_RESTORE_KEY, String(restore));
    const source = { name: "PlainsoundOrgan.sf2", url: "https://soundfonts.plainsound.org/PlainsoundOrgan.sf2" };
    const blob = new Blob(["bank"]);
    storageMock.read.mockResolvedValue({ blob });
    fluidsynthMock.engine = { soundfontId: 1, presets: [{ bank: 0, program: 0 }], soundfontSource: source };
    const onChange = vi.fn();
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Save Current SoundFont" }));
    await vi.waitFor(() => expect(storageMock.save).toHaveBeenCalledWith(source.name, blob));
    expect(screen.queryByRole("button", { name: "Remove Offline Copy" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep for Offline Use" })).toBeNull();
    expect(screen.queryByText(/Available offline in this browser/)).toBeNull();
    expect(storageMock.store).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(["clear", "disable", "unmount"])("cancels pending playback loading on %s", async action => {
    fluidsynthMock.load.mockImplementation((_source, { signal }) => new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })));
    const onChange = vi.fn();
    workingSoundfontKeys.mockResolvedValue([hostedUrl("PlainsoundOrgan.sf2")]);
    const view = render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={onChange} />);
    await chooseCurrent("PlainsoundOrgan.sf2");
    const signal = fluidsynthMock.load.mock.lastCall[1].signal;
    if (action === "clear") fireEvent.click(screen.getByRole("button", { name: "Shut Down FluidSynth" }));
    else if (action === "disable") view.rerender(<FluidSynthSettings settings={{ output_fluidsynth: false }} onChange={onChange} />);
    else view.unmount();
    expect(signal.aborted).toBe(true);
    expect(onChange).not.toHaveBeenCalledWith("fluidsynth_preset", expect.anything());
  });

  it("enables preset, output, and volume controls once a bank is loaded", async () => {
    const selectPreset = vi.fn();
    const setVolume = vi.fn();
    const setReverb = vi.fn();
    fluidsynthMock.engine = {
      soundfontId: 1,
      presets: [
        { name: "Gedackt", bank: 0, program: 0 },
        { name: "Principal", bank: 0, program: 1 },
      ],
      selectPreset,
      setVolume,
      setReverb,
    };
    const onChange = vi.fn();
    const onPatch = vi.fn();
    render(
      <FluidSynthSettings
        settings={{ output_fluidsynth: true, fluidsynth_preset: "0:0" }}
        onChange={onChange}
        onPatch={onPatch}
      />,
    );

    const preset = screen.getByLabelText("FluidSynth preset");
    expect(preset.disabled).toBe(false);
    fireEvent.change(preset, { target: { value: "0:1" } });
    expect(selectPreset).toHaveBeenCalledWith({ name: "Principal", bank: 0, program: 1 });
    expect(onPatch).toHaveBeenCalledWith(expect.objectContaining({ fluidsynth_preset: "0:1" }), "preserve");

    fireEvent.keyDown(screen.getByRole("slider", { name: "FluidSynth volume" }), {
      key: "ArrowRight",
    });
    expect(setVolume).toHaveBeenCalledWith(101);

    fireEvent.keyDown(screen.getByRole("slider", { name: "FluidSynth reverb" }), { key: "ArrowRight" });
    expect(setReverb).toHaveBeenCalledWith(21);
    await vi.waitFor(() => expect(localStorage.getItem("fluidsynth_internal_reverb")).toBe("21"));
    expect(localStorage.getItem("fluidsynth_internal_volume")).toBe("101");
    expect(screen.getByLabelText("Local SoundFonts to load").disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Load Hexatone SoundFont" })).toBeNull();
  });

  it("restores the hosted SoundFont selection from the active engine", () => {
    fluidsynthMock.engine = {
      soundfontId: 1,
      presets: [{ name: "Organ", bank: 0, program: 0 }],
      soundfontSource: { name: "PlainsoundOrgan.sf2" },
    };

    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);

    expect(screen.getByLabelText("Current SoundFont").value).toBe(
      "PlainsoundOrgan.sf2",
    );
    expect(screen.getByText("Loaded: PlainsoundOrgan.sf2")).toBeTruthy();
  });

  it("refreshes the preset controls when a recovered worklet reloads its SoundFont", async () => {
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    // Nothing loaded yet: no preset or sound controls.
    expect(screen.queryByLabelText("FluidSynth preset")).toBeNull();
    expect(screen.queryByLabelText("FluidSynth volume")).toBeNull();

    fluidsynthMock.engine = {
      soundfontId: 1,
      presets: [{ name: "Organ", bank: 0, program: 0 }],
      soundfontSource: { name: "Organ.sf2" },
    };
    fluidsynthMock.listeners.forEach((listener) => listener(fluidsynthMock.engine));

    await vi.waitFor(() => expect(screen.getByLabelText("FluidSynth preset").disabled).toBe(false));
    expect(screen.getByLabelText("FluidSynth volume")).toBeTruthy();
    expect(screen.getByLabelText("Current SoundFont").value).toBe("Organ.sf2");
  });

  it("leaves the native picker unrestricted and accepts generic-MIME SoundFonts", async () => {
    fluidsynthMock.load.mockResolvedValue({ presets: [] });
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    const input = screen.getByLabelText("Local SoundFonts to load");
    expect(input.hasAttribute("accept")).toBe(false);
    const file = new File([new Uint8Array([1])], "Organ.SF3", { type: "application/octet-stream" });
    fireEvent.change(input, { target: { files: [file] } });
    await vi.waitFor(() => expect(fluidsynthMock.load).toHaveBeenCalledWith(file, expect.any(Object)));
  });

  it("rejects other file types without changing the loaded engine", () => {
    render(<FluidSynthSettings settings={{ output_fluidsynth: true }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Local SoundFonts to load"), {
      target: { files: [new File(["text"], "notes.txt")] },
    });
    expect(screen.getByText("Only .sf2 and .sf3 files")).toBeTruthy();
    expect(fluidsynthMock.load).not.toHaveBeenCalled();
  });
});

describe("formatMemory", () => {
  it("shows the limit in MB below 1 GB and GB above, and use in MB", () => {
    const mib = 1024 * 1024;
    expect(formatMB(1830 * mib)).toBe("1,830 MB");
    expect(formatMemory(1536 * mib)).toBe("1.5 GB");
    expect(formatMemory(3072 * mib)).toBe("3 GB");
    expect(formatMemory(200.2 * mib)).toBe("201 MB");
  });
});
