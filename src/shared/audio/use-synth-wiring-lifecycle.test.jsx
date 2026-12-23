// Exercise the real wiring hook with controllable backend creation/preparation.
import { act, cleanup, render, waitFor } from "@testing-library/preact";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import useSynthWiring from "./use-synth-wiring.js";
import { smoothOutputToggle } from "./output-toggle.js";
import { WebMidi } from "../midi/webmidi-runtime.js";

const factories = vi.hoisted(() => ({ dsf: vi.fn(), sample: vi.fn(), osc: vi.fn(), local: vi.fn(), mpe: vi.fn(), mts: vi.fn(), fluid: vi.fn() }));
const fluid = vi.hoisted(() => ({ engine: null }));
vi.mock("./fluidsynth/index.js", () => ({ peekFluidSynthEngine: () => fluid.engine, subscribeFluidSynthEngine: listener => { fluid.notify = listener; return () => { fluid.notify = null; }; } }));
vi.mock("./fluidsynth/synth.js", () => ({ createFluidSynth: factories.fluid }));
vi.mock("./supersonic/index.js", () => ({ create_supersonic_synth: factories.local }));
vi.mock("./dsf/index.js", () => ({ createDsfSynth: factories.dsf }));
vi.mock("./sample/index.js", () => ({ create_sample_synth: factories.sample }));
vi.mock("./osc/index.js", () => ({ create_osc_synth: factories.osc }));
vi.mock("./mpe/index.js", () => ({ default: factories.mpe }));
vi.mock("./mts/index.js", () => ({ create_mts_synth: factories.mts }));
vi.mock("../midi/webmidi-runtime.js", () => ({ WebMidi: { enabled: false }, loadWebMidi: async () => {} }));
vi.mock("./composite/index.js", () => ({
  create_composite_synth: children => ({ children, setVolume: vi.fn() }),
}));

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const engine = () => ({ shutdown: vi.fn(), allSoundOff: vi.fn() });
const scale = ["2/1"];
const base = { fundamental: 440, reference_degree: 0, scale, instrument: "A", output_sample: true, midi_velocity: 72 };
let current;
const keysRef = { current: { updateLiveOutputState: vi.fn(), disconnectMidiInput: vi.fn() } };
const synthRef = { current: null };
const setSettings = vi.fn();
function Harness({ settings = base, userHasInteracted = true, patchTransitionRef }) {
  current = useSynthWiring(settings, setSettings, { ready: true, userHasInteracted, keysRef, synthRef, patchTransitionRef });
  return null;
}
it("does not reload Exquis mode preferences when only MPE processing changes", async () => {
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map([["exquis", { id: "exquis", name: "Exquis" }]]), outputs: new Map() };
  const settings = { ...base, output_sample: false, midiin_device: "exquis",
    midiin_controller_override: "exquis", midiin_mapping_target: "scale", midiin_mpe_input: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  setSettings.mockClear();
  view.rerender(<Harness settings={{ ...settings, midiin_mpe_input: false }} />);
  expect(setSettings).not.toHaveBeenCalled();
  view.rerender(<Harness settings={settings} />);
  expect(setSettings).not.toHaveBeenCalled();
});
it("server OFF disposes a parked SuperSonic engine and creates no bridge", async () => {
  const dispose = vi.fn();
  const local = smoothOutputToggle({ local: true, shutdown: dispose, allSoundOff: vi.fn(),
    makeHex: () => ({ noteOn: vi.fn() }) },
    { mute: vi.fn(), fadeIn: vi.fn(), keepWarm: true });
  factories.local.mockResolvedValue(local);
  const settings = { ...base, output_sample: false, output_osc: true, osc_local: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  view.rerender(<Harness settings={{ ...settings, output_osc: false }} />);
  await waitFor(() => expect(local.isOutputPaused()).toBe(true));
  view.rerender(<Harness settings={{ ...settings, osc_server_off: true }} />);
  await waitFor(() => expect(dispose).toHaveBeenCalledWith({ naturalRelease: true }));
  await waitFor(() => expect(current.synth?.children).toEqual([]));
  expect(factories.osc).not.toHaveBeenCalled();
  expect(factories.local).toHaveBeenCalledOnce();
});
it("shows startup for a cold SuperSonic patch and reuses its engine across warm patch changes", async () => {
  const start = deferred();
  const local = { ...engine(), local: true, resumeOutput: vi.fn() };
  factories.local.mockReturnValue(start.promise);
  const off = { ...base, output_sample: false, output_osc: false, osc_local: true };
  const on = { ...off, output_osc: true };
  const transition = { current: null };
  const view = render(<Harness settings={off} patchTransitionRef={transition} />);
  const select = settings => {
    transition.current = { policy: "preserve" };
    view.rerender(<Harness settings={settings} patchTransitionRef={transition} />);
  };
  select(on);
  await waitFor(() => expect(current.startingPatchAudio).toBe(true));
  start.resolve(local);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  expect(current.startingPatchAudio).toBe(false);
  select(off);
  await waitFor(() => expect(current.synth?.children).toEqual([]));
  select(on);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  expect(factories.local).toHaveBeenCalledTimes(1);
  expect(local.shutdown).not.toHaveBeenCalled();
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  factories.dsf.mockReset();
  factories.sample.mockReset();
  factories.osc.mockReset();
  factories.local.mockReset();
  factories.mpe.mockReset();
  factories.mts.mockReset();
  factories.fluid.mockReset();
  fluid.engine = null;
  WebMidi.enabled = false;
  WebMidi.interface = null;
  WebMidi.disable = vi.fn(async () => { WebMidi.enabled = false; WebMidi.interface = null; });
});
afterEach(cleanup);

it("does not show a page spinner while fresh local audio waits for its first gesture", async () => {
  const pending = deferred();
  const local = { ...engine(), local: true };
  factories.local.mockReturnValue(pending.promise);
  const settings = { ...base, scale: null, fundamental: null,
    output_sample: false, output_osc: true, osc_local: true };
  const view = render(<Harness settings={settings} userHasInteracted={false} />);
  await waitFor(() => expect(factories.local).toHaveBeenCalledOnce());
  expect(current.loading).toBe(0);
  expect(current.enginesLoading).toBeGreaterThan(0);
  view.rerender(<Harness settings={settings} userHasInteracted={true} />);
  await waitFor(() => expect(current.loading).toBeGreaterThan(0));
  await act(async () => pending.resolve(local));
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  expect(current.loading).toBe(0);
  expect(current.enginesLoading).toBe(0);
});

it("prepares a sample engine built before the first gesture once the user interacts", async () => {
  let prepared = false;
  const sample = { ...engine(), prepare: vi.fn(), isPrepared: () => prepared,
    ensureAwake: vi.fn(async () => { prepared = true; }) };
  factories.sample.mockResolvedValue(sample);
  const view = render(<Harness userHasInteracted={false} />);
  await waitFor(() => expect(current.synth?.children).toEqual([sample]));
  expect(sample.prepare).not.toHaveBeenCalled();
  expect(sample.ensureAwake).not.toHaveBeenCalled();
  // The same instrument is retained, so no new candidate prepares it.
  view.rerender(<Harness userHasInteracted={true} />);
  await waitFor(() => expect(sample.ensureAwake).toHaveBeenCalledOnce());
  expect(factories.sample).toHaveBeenCalledOnce();
  view.rerender(<Harness userHasInteracted={true} settings={{ ...base, midi_velocity: 80 }} />);
  await act(async () => {});
  expect(sample.ensureAwake).toHaveBeenCalledOnce();
});

it("broadcasts brightness only to scsynth and mirrors controller input without resending it", async () => {
  const sample = { ...engine(), applyZoneModwheel: vi.fn() };
  const local = { ...engine(), local: true, applyZoneModwheel: vi.fn() };
  factories.sample.mockResolvedValue(sample);
  factories.local.mockResolvedValue(local);
  render(<Harness settings={{ ...base, output_osc: true, osc_local: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([sample, local]));
  act(() => current.onOscBrightnessChange(1));
  expect(local.applyZoneModwheel).toHaveBeenCalledWith(127);
  expect(sample.applyZoneModwheel).not.toHaveBeenCalled();
  expect(current.oscBrightness.value).toBe(1);
  expect(localStorage.getItem("osc_brightness")).toBeNull();
  local.applyZoneModwheel.mockClear();
  act(() => current.onOscBrightnessChange(64 / 127, false));
  expect(current.oscBrightness.value).toBeCloseTo(64 / 127);
  expect(local.applyZoneModwheel).not.toHaveBeenCalled();
  expect(localStorage.getItem("osc_brightness")).toBeNull();
});

it("reuses a muted SuperSonic engine without foreground Loading on re-enable", async () => {
  const local = smoothOutputToggle({ ...engine(), local: true,
    makeHex: () => ({ noteOn: vi.fn() }) },
    { mute: vi.fn(), fadeIn: vi.fn(), cutOnShutdown: true, keepWarm: true });
  factories.local.mockResolvedValue(local);
  const settings = { ...base, output_sample: false, output_osc: true, osc_local: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  view.rerender(<Harness settings={{ ...settings, output_osc: false }} />);
  await waitFor(() => expect(local.isOutputPaused()).toBe(true));
  await waitFor(() => expect(current.synth?.children).toEqual([]));
  view.rerender(<Harness settings={settings} />);
  expect(current.loading).toBe(0);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  expect(factories.local).toHaveBeenCalledOnce();
  view.unmount();
  local.shutdown({ panic: true });
});
it("reclaims local audio from the bridge within its retirement window", async () => {
  const dispose = vi.fn();
  const fadeIn = vi.fn();
  const local = smoothOutputToggle({ local: true, shutdown: dispose,
    makeHex: () => ({ noteOn: vi.fn() }), allSoundOff: vi.fn() },
    { mute: vi.fn(), fadeIn, cutOnShutdown: true, reuseWindowMs: 5000, keepWarm: true });
  const bridge = engine();
  factories.local.mockResolvedValue(local);
  factories.osc.mockResolvedValue(bridge);
  const settings = { ...base, output_sample: false, output_osc: true, osc_local: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  view.rerender(<Harness settings={{ ...settings, osc_local: false }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([bridge]));
  expect(dispose).not.toHaveBeenCalled();
  view.rerender(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  expect(bridge.shutdown).toHaveBeenCalledExactlyOnceWith();
  expect(factories.local).toHaveBeenCalledOnce();
  expect(fadeIn).toHaveBeenLastCalledWith({ delayMs: 0, durationMs: 5 });
  view.unmount();
});

it.each([null, "0", "0.73"])("initializes brightness from the saved preference (%s), or 20 percent", async (saved) => {
  if (saved !== null) localStorage.setItem("osc_brightness", saved);
  const local = { ...engine(), local: true, applyZoneModwheel: vi.fn() };
  factories.local.mockResolvedValue(local);
  render(<Harness settings={{ ...base, output_sample: false, output_osc: true, osc_local: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  const expected = saved === null ? 0.2 : Number(saved);
  expect(current.oscBrightness.value).toBe(expected);
  expect(local.applyZoneModwheel).toHaveBeenCalledWith(Math.round(expected * 127));
});

it("includes a loaded internal SoundFont without a canvas tuning", async () => {
  const selected = engine();
  fluid.engine = { soundfontId: 1, output: { id: "internal-fluid" } };
  factories.fluid.mockResolvedValue(selected);
  render(<Harness settings={{ ...base, output_sample: false,
    output_fluidsynth: true, scale: null, fundamental: null }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(factories.fluid.mock.calls[0][0].tuningContext).toMatchObject({
    fundamental: 440, scale: [0], degree0toRefAsArray: [0, 1],
  });
});
it.each(["fluidsynth", "mpe", "mts"])("retains a sounding %s output through an input-anchor change", async backend => {
  WebMidi.enabled = true;
  const output = { id: "port" };
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", output]]) };
  const selected = engine();
  const factory = backend === "mpe" ? factories.mpe : backend === "fluidsynth" ? factories.fluid : factories.mts;
  factory.mockResolvedValue(selected);
  if (backend === "fluidsynth") fluid.engine = { soundfontId: 1, output };
  const settings = { ...base, output_sample: false, [`output_${backend}`]: true,
    midiin_anchor_note: 26, mpe_device: "port", mpe_lo_ch: 2, mpe_hi_ch: 8,
    midi_device: "port", midi_channel: 0, midi_mapping: "MTS1" };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  const publications = keysRef.current.updateLiveOutputState.mock.calls.length;
  view.rerender(<Harness settings={{ ...settings, midiin_anchor_note: 31,
    midiin_anchor_channel: 4, exquis_anchor_note: 31 }} />);
  await waitFor(() => expect(keysRef.current.updateLiveOutputState.mock.calls.length).toBeGreaterThan(publications));
  expect(current.synth?.children).toEqual([selected]);
  expect(factory).toHaveBeenCalledOnce();
  expect(selected.shutdown).not.toHaveBeenCalled();
  expect(selected.allSoundOff).not.toHaveBeenCalled();
});

it("keeps the FluidSynth child and held notes when selecting a sound on the same transport", async () => {
  const first = { ...engine(), audioBackend: "fluidsynth" };
  const reloaded = { ...engine(), audioBackend: "fluidsynth" };
  fluid.engine = { soundfontId: 1, output: { id: "internal-fluid" } };
  factories.fluid.mockResolvedValueOnce(first).mockResolvedValueOnce(reloaded);
  const settings = { ...base, output_sample: false, output_fluidsynth: true };
  render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([first]));
  act(() => { fluid.engine.soundfontId = 2; fluid.notify(fluid.engine, "bank-selected"); });
  await waitFor(() => expect(current.synth?.children).toEqual([first]));
  expect(factories.fluid).toHaveBeenCalledTimes(1);
  expect(first.shutdown).not.toHaveBeenCalled();
  expect(first.allSoundOff).not.toHaveBeenCalled();
});

it("reconnects a retained FluidSynth output before publishing the patch after Hammond", async () => {
  const wake = deferred();
  const retained = { ...engine(), pauseOutput: vi.fn(), rejoinOutput: vi.fn(() => wake.promise) };
  const sample = engine();
  factories.sample.mockResolvedValue(sample);
  factories.fluid.mockResolvedValue(retained);
  fluid.engine = { soundfontId: 1, output: { id: "internal-fluid" } };
  const organ = { ...base, output_sample: false, output_fluidsynth: true };
  const patchTransitionRef = { current: null };
  const view = render(<Harness settings={organ} patchTransitionRef={patchTransitionRef} />);
  await waitFor(() => expect(current.synth?.children).toEqual([retained]));
  patchTransitionRef.current = { policy: "preserve" };
  view.rerender(<Harness settings={{ ...base, instrument: "hammond", output_fluidsynth: false }}
    patchTransitionRef={patchTransitionRef} />);
  await waitFor(() => expect(current.synth?.children).toEqual([sample]));
  expect(retained.pauseOutput).not.toHaveBeenCalled();
  patchTransitionRef.current = { policy: "preserve", bankReady: Promise.resolve(true) };
  view.rerender(<Harness settings={organ} patchTransitionRef={patchTransitionRef} />);
  await waitFor(() => expect(retained.rejoinOutput).toHaveBeenCalled());
  expect(current.synth.children).toEqual([sample]);
  wake.resolve();
  await waitFor(() => expect(current.synth?.children).toEqual([retained]));
  expect(factories.fluid).toHaveBeenCalledTimes(1);
});

it("attaches a first downloaded bank alongside an already playing SuperSonic output", async () => {
  const local = { ...engine(), local: true };
  const internal = { ...engine(), audioBackend: "fluidsynth" };
  factories.local.mockResolvedValue(local);
  factories.fluid.mockResolvedValue(internal);
  render(<Harness settings={{ ...base, output_sample: false, output_osc: true, osc_local: true, output_fluidsynth: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  act(() => {
    fluid.engine = { soundfontId: 1, output: { id: "internal-fluid" } };
    fluid.notify(fluid.engine);
  });
  await waitFor(() => expect(current.synth?.children).toEqual(expect.arrayContaining([internal, local])));
});

it("keeps built-in FluidSynth when MIDI access closes and releases both maps on unmount", async () => {
  WebMidi.enabled = true;
  const output = { id: "port" };
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", output]]) };
  fluid.engine = { soundfontId: 1, output: { id: "internal-fluid" } };
  const internal = { ...engine(), audioBackend: "fluidsynth" };
  const external = engine();
  factories.fluid.mockResolvedValue(internal);
  factories.mts.mockResolvedValue(external);
  const view = render(<Harness settings={{ ...base, output_sample: false,
    output_fluidsynth: true, output_mts: true, midi_device: "port", midi_channel: 0,
    midi_mapping: "MTS1" }} />);
  await waitFor(() => expect(current.synth?.children).toEqual(expect.arrayContaining([internal, external])));

  await act(async () => { await current.disableWebMidi(); });
  await waitFor(() => expect(current.synth?.children).toEqual([internal]));
  expect(external.shutdown).toHaveBeenCalledOnce();
  expect(internal.shutdown).not.toHaveBeenCalled();
  expect(factories.fluid).toHaveBeenCalledOnce();

  view.unmount();
  expect(internal.shutdown).toHaveBeenCalledOnce();
});

it("includes samples and SuperSonic without a canvas tuning or fundamental", async () => {
  const sample = engine();
  const local = { ...engine(), local: true };
  factories.sample.mockResolvedValue(sample);
  factories.local.mockResolvedValue(local);
  render(<Harness settings={{ ...base, scale: null, fundamental: null,
    output_osc: true, osc_local: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([sample, local]));
  expect(factories.sample.mock.calls[0][0]).toEqual("A");
  expect(factories.sample.mock.calls[0][1]).toBe(440);
  expect(factories.local.mock.calls[0][6]).toBe(440);
  expect(factories.local.mock.calls[0][8]).toEqual([0]);
});

it("retains SuperSonic through the first tuning preset and later tuning changes", async () => {
  const local = { ...engine(), local: true, setTuningReference: vi.fn() };
  factories.local.mockResolvedValue(local);
  const initial = { ...base, output_sample: false, scale: null, fundamental: null,
    output_osc: true, osc_local: true };
  const view = render(<Harness settings={initial} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  view.rerender(<Harness settings={{ ...initial, scale: ["3/2", "2/1"],
    reference_degree: 1, fundamental: 432 }} />);
  await waitFor(() => expect(local.setTuningReference).toHaveBeenLastCalledWith(432));
  expect(factories.local).toHaveBeenCalledOnce();
  expect(local.shutdown).not.toHaveBeenCalled();
  expect(local.allSoundOff).not.toHaveBeenCalled();
});

it("abandons a cancelled initialisation and allows a fresh retry", async () => {
  factories.osc.mockRejectedValueOnce(new Error("startup failed"));
  render(<Harness settings={{ ...base, output_sample: false, output_osc: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([]));
  const stuck = deferred();
  factories.osc.mockReturnValueOnce(stuck.promise);
  const controller = new AbortController();
  let first;
  act(() => { first = current.retryAudioOutputs(controller.signal); });
  await waitFor(() => expect(factories.osc).toHaveBeenCalledTimes(2));
  controller.abort();
  expect((await first).errors).toHaveLength(1);
  const selected = engine();
  factories.osc.mockResolvedValueOnce(selected);
  let second;
  act(() => { second = current.retryAudioOutputs(); });
  await expect(second).resolves.toEqual({ errors: [] });
  expect(synthRef.current.children).toEqual([selected]);
  stuck.resolve(engine());
  await act(async () => { await stuck.promise; });
  expect(synthRef.current.children).toEqual([selected]);
});

it("explicitly retries an empty failed graph without changing settings", async () => {
  const selected = engine();
  factories.osc.mockRejectedValueOnce(new Error("startup failed")).mockResolvedValueOnce(selected);
  render(<Harness settings={{ ...base, output_sample: false, output_osc: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([]));
  let retry;
  act(() => { retry = current.retryAudioOutputs(); });
  await expect(retry).resolves.toEqual({ errors: [] });
  expect(synthRef.current.children).toEqual([selected]);
  expect(factories.osc).toHaveBeenCalledTimes(2);
});

it("returns startup errors when the explicit retry also fails", async () => {
  factories.osc.mockRejectedValue(new Error("startup failed"));
  render(<Harness settings={{ ...base, output_sample: false, output_osc: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([]));
  let retry;
  act(() => { retry = current.retryAudioOutputs(); });
  expect((await retry).errors).toContainEqual(expect.objectContaining({ error: "startup failed" }));
});

it("retains all four live OSC mix levels across articulation toggles and engine switches", async () => {
  const old = { ...engine(), setLayerVolume: vi.fn(), setRetriggerBuzzFormant: vi.fn() };
  const local = { ...engine(), local: true, setLayerVolume: vi.fn() };
  factories.osc.mockResolvedValue(old);
  factories.local.mockResolvedValue(local);
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  const mix = [0.12, 0.23, 0.34, 0.45];
  act(() => mix.forEach((value, index) => current.onOscLayerVolumeChange(index, value)));
  old.setLayerVolume.mockClear();
  const toggled = { ...settings, osc_sustain_buzz_formant: true, osc_retrigger_buzz_formant: true };
  view.rerender(<Harness settings={toggled} />);
  await waitFor(() => expect(old.setRetriggerBuzzFormant).toHaveBeenLastCalledWith(true));
  expect(old.setLayerVolume).not.toHaveBeenCalled();
  view.rerender(<Harness settings={{ ...toggled, osc_local: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  mix.forEach((value, index) => expect(local.setLayerVolume).toHaveBeenCalledWith(index, value));
});

it("gently releases the old OSC destination and adopts local output only after it is ready", async () => {
  const old = engine(), local = { ...engine(), local: true };
  const pending = deferred();
  factories.osc.mockResolvedValue(old);
  factories.local.mockReturnValue(pending.promise);
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  view.rerender(<Harness settings={{ ...settings, osc_local: true }} />);
  await waitFor(() => expect(factories.local).toHaveBeenCalledOnce());
  expect(old.shutdown).toHaveBeenCalledExactlyOnceWith();
  await act(async () => pending.resolve(local));
  await waitFor(() => expect(current.synth?.children).toEqual([local]));
  expect(keysRef.current.updateLiveOutputState).toHaveBeenLastCalledWith(null, current.synth);
  view.rerender(<Harness settings={settings} />);
  await waitFor(() => expect(local.shutdown).toHaveBeenCalledExactlyOnceWith({ engineSwitch: true }));
});

it("still closes MIDI permissions after queue clearing and engine shutdown fail", async () => {
  const first = { id: "port", clear: vi.fn(() => { throw new Error("disconnected port"); }) };
  const second = { id: "other", clear: vi.fn() };
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", first], ["other", second]]) };
  const old = { shutdown: vi.fn(() => { throw new Error("release failed"); }) };
  factories.mpe.mockResolvedValue(old);
  const settings = { ...base, output_sample: false, output_mpe: true,
    mpe_device: "port", mpe_lo_ch: 2, mpe_hi_ch: 8 };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  await act(async () => current.disableWebMidi());
  expect(second.clear).toHaveBeenCalledOnce();
  expect(old.shutdown).toHaveBeenCalledExactlyOnceWith({ disconnected: true });
  expect(keysRef.current.disconnectMidiInput).toHaveBeenCalledOnce();
  expect(WebMidi.disable).toHaveBeenCalledOnce();
  expect(current.midi).toBeNull();
  view.unmount();
  expect(old.shutdown).toHaveBeenCalledOnce();
});

it("installs a replacement even when the previous OSC engine cannot shut down cleanly", async () => {
  const old = { shutdown: vi.fn(() => { throw new Error("closed bridge"); }) };
  const next = engine();
  factories.osc.mockResolvedValueOnce(old).mockResolvedValueOnce(next);
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  view.rerender(<Harness settings={{ ...settings, osc_bridge_url: "ws://localhost:8099" }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([next]));
  expect(old.shutdown).toHaveBeenCalledOnce();
  expect(current.loading).toBe(0);
});

it("releases retired samples only once when disabling sample alongside another output", async () => {
  const old = { ...engine(), hasVoices: () => true };
  const next = engine(), osc = engine();
  factories.sample.mockResolvedValueOnce(old).mockResolvedValueOnce(next);
  factories.osc.mockResolvedValue(osc);
  const settings = { ...base, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old, osc]));
  view.rerender(<Harness settings={{ ...settings, instrument: "B" }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([next, osc]));
  expect(old.shutdown).not.toHaveBeenCalled();
  view.rerender(<Harness settings={{ ...settings, instrument: "B", output_sample: false }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([osc]));
  expect(old.shutdown).toHaveBeenCalledOnce();
  expect(next.shutdown).toHaveBeenCalledOnce();
  view.unmount();
  expect(old.shutdown).toHaveBeenCalledOnce();
  expect(old.allSoundOff).not.toHaveBeenCalled();
  expect(next.shutdown).toHaveBeenCalledOnce();
});

it("finishes loading after a reconciliation error and retries using the cached engine", async () => {
  const selected = engine();
  factories.osc.mockResolvedValue(selected);
  keysRef.current.updateLiveOutputState.mockImplementationOnce(() => { throw new Error("handoff failed"); });
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(keysRef.current.updateLiveOutputState).toHaveBeenCalledOnce());
  await waitFor(() => expect(current.loading).toBe(0));
  expect(current.synth).toBeNull();
  expect(selected.shutdown).not.toHaveBeenCalled();
  view.rerender(<Harness settings={{ ...settings, instrument: "B" }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(factories.osc).toHaveBeenCalledOnce();
});

it("detaches old output children when every replacement fails", async () => {
  const old = engine();
  factories.osc.mockResolvedValueOnce(old).mockRejectedValueOnce(new Error("offline"));
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  view.rerender(<Harness settings={{ ...settings, osc_bridge_url: "ws://localhost:8099" }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([]));
  expect(keysRef.current.updateLiveOutputState.mock.calls.at(-1)[1].children).toEqual([]);
  expect(current.loading).toBe(0);
  expect(old.shutdown).toHaveBeenCalledOnce();
});

it("shares pending OSC creation and applies live controls before installing it", async () => {
  const pending = deferred();
  factories.osc.mockReturnValue(pending.promise);
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(factories.osc).toHaveBeenCalledOnce());
  act(() => {
    current.onOscLayerVolumeChange(1, 0.17);
    current.onOscReleaseEnvelopeChange(0.8);
    current.onOscReleaseTimeChange(0.12);
    current.onOscReleaseRasterOnlyChange(false);
  });
  view.rerender(<Harness settings={{ ...settings, instrument: "B" }} />);
  await act(async () => {});
  const selected = { ...engine(), setLayerVolume: vi.fn(), setReleaseEnvelope: vi.fn(),
    setReleaseTime: vi.fn(), setReleaseRasterOnly: vi.fn() };
  keysRef.current.updateLiveOutputState.mockImplementationOnce(() => {
    expect(selected.setLayerVolume).toHaveBeenCalledWith(1, 0.17);
    expect(selected.setReleaseEnvelope).toHaveBeenLastCalledWith(0.8);
  });
  await act(async () => pending.resolve(selected));
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(factories.osc).toHaveBeenCalledOnce();
  expect(selected.setReleaseTime).toHaveBeenLastCalledWith(0.12);
  expect(selected.setReleaseRasterOnly).toHaveBeenLastCalledWith(false);
  expect(selected.shutdown).not.toHaveBeenCalled();
});

it("applies OSC mode changes made while creation is pending without rebuilding", async () => {
  const pending = deferred();
  factories.osc.mockReturnValue(pending.promise);
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(factories.osc).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...settings, osc_sustain_buzz_formant: true,
    osc_retrigger_buzz_formant: true }} />);
  await act(async () => {});
  const selected = { ...engine(), setRetriggerBuzzFormant: vi.fn() };
  await act(async () => pending.resolve(selected));
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(selected.setRetriggerBuzzFormant).toHaveBeenLastCalledWith(true);
  expect(factories.osc).toHaveBeenCalledOnce();
});

it("rebuilds OSC for a changed bridge URL and rejects the obsolete pending result", async () => {
  const a = deferred(), b = deferred();
  factories.osc.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const settings = { ...base, output_sample: false, output_osc: true, osc_bridge_url: "ws://localhost:8089" };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(factories.osc).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...settings, osc_bridge_url: "ws://localhost:8090" }} />);
  await waitFor(() => expect(factories.osc).toHaveBeenCalledTimes(2));
  const old = engine(), selected = engine();
  await act(async () => { b.resolve(selected); a.resolve(old); });
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(factories.osc.mock.calls[1][0]).toBe("ws://localhost:8090");
  expect(old.shutdown).toHaveBeenCalledOnce();
  expect(selected.shutdown).not.toHaveBeenCalled();
});

it("rebuilds MTS when its pitch-bend range changes", async () => {
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", { id: "port" }]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const old = engine(), next = engine();
  factories.mts.mockResolvedValueOnce(old).mockResolvedValueOnce(next);
  const on = { ...off, output_mts: true, midi_device: "port", midi_channel: 0,
    midi_mapping: "MTS1", midi_wheel_semitones: 2 };
  view.rerender(<Harness settings={on} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  view.rerender(<Harness settings={{ ...on, midi_wheel_semitones: 12 }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([next]));
  expect(factories.mts.mock.calls[1][0].outputMode.pitchBendRange).toBe(12);
  expect(old.shutdown).toHaveBeenCalledOnce();
});

it("applies current MPE expression options when pending creation completes", async () => {
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", { id: "port" }]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const pending = deferred();
  factories.mpe.mockReturnValue(pending.promise);
  const on = { ...off, output_mpe: true, mpe_device: "port", mpe_lo_ch: 2, mpe_hi_ch: 8 };
  view.rerender(<Harness settings={on} />);
  await waitFor(() => expect(factories.mpe).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...on, mpe_plus_output: true, mpe_auto_generate_yz: true }} />);
  await act(async () => {});
  const selected = { ...engine(), setMpePlusPitchBendEnabled: vi.fn(), setAutoGenerateMpeYzEnabled: vi.fn() };
  await act(async () => pending.resolve(selected));
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(selected.setMpePlusPitchBendEnabled).toHaveBeenLastCalledWith(true);
  expect(selected.setAutoGenerateMpeYzEnabled).toHaveBeenLastCalledWith(true);
  expect(factories.mpe).toHaveBeenCalledOnce();
});

it.each(["mpe", "mts"])("shares pending %s construction across unrelated graph rebuilds", async family => {
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", { id: "port" }]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const pending = deferred();
  factories[family].mockReturnValue(pending.promise);
  const on = { ...off, [`output_${family}`]: true, mpe_device: "port", mpe_lo_ch: 2,
    mpe_hi_ch: 8, midi_device: "port", midi_channel: 0, midi_mapping: "MTS1" };
  view.rerender(<Harness settings={on} />);
  await waitFor(() => expect(factories[family]).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...on, instrument: "B" }} />);
  await act(async () => {});
  const selected = engine();
  await act(async () => pending.resolve(selected));
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(factories[family]).toHaveBeenCalledOnce();
  expect(selected.shutdown).not.toHaveBeenCalled();
  expect(current.loading).toBe(0);
});

it.each(["mpe", "mts"])("does not share pending %s construction across replaced port objects", async family => {
  const original = { id: "port" }, replacement = { id: "port" };
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", original]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const a = deferred(), b = deferred();
  factories[family].mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const on = { ...off, [`output_${family}`]: true, mpe_device: "port", mpe_lo_ch: 2,
    mpe_hi_ch: 8, midi_device: "port", midi_channel: 0, midi_mapping: "MTS1" };
  view.rerender(<Harness settings={on} />);
  await waitFor(() => expect(factories[family]).toHaveBeenCalledOnce());
  WebMidi.interface.outputs.set("port", replacement);
  view.rerender(<Harness settings={{ ...on, instrument: "B" }} />);
  await waitFor(() => expect(factories[family]).toHaveBeenCalledTimes(2));
  const old = engine(), selected = engine();
  await act(async () => { b.resolve(selected); a.resolve(old); });
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(old.shutdown).toHaveBeenCalledOnce();
  expect(selected.shutdown).not.toHaveBeenCalled();
});

it("releases owned MIDI voices and controller state before closing permission", async () => {
  const order = [];
  const port = { id: "port", clear: vi.fn(() => order.push("clear")) };
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", port]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const mpe = engine();
  mpe.shutdown.mockImplementation(() => order.push("release"));
  factories.mpe.mockResolvedValue(mpe);
  view.rerender(<Harness settings={{ ...off, output_mpe: true, mpe_device: "port", mpe_lo_ch: 2, mpe_hi_ch: 8 }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([mpe]));
  keysRef.current.disconnectMidiInput.mockImplementationOnce(() => order.push("input"));
  WebMidi.disable.mockImplementationOnce(async () => {
    order.push("close");
    WebMidi.enabled = false;
    WebMidi.interface = null;
  });
  await act(async () => current.disableWebMidi());
  expect(order).toEqual(["clear", "release", "input", "close"]);
  expect(mpe.shutdown).toHaveBeenCalledExactlyOnceWith({ disconnected: true });
  expect(mpe.allSoundOff).not.toHaveBeenCalled();
});

it("waits for permission close before attempting reactivation", async () => {
  const closing = deferred();
  const access = { inputs: new Map(), outputs: new Map() };
  WebMidi.enabled = true;
  WebMidi.interface = access;
  WebMidi.disable.mockImplementation(() => closing.promise.then(() => {
    WebMidi.enabled = false;
    WebMidi.interface = null;
  }));
  WebMidi.enable = vi.fn(async () => {
    WebMidi.enabled = true;
    WebMidi.interface = access;
    return WebMidi;
  });
  WebMidi.addListener = vi.fn(() => ({ remove: vi.fn() }));
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "requestMIDIAccess");
  Object.defineProperty(navigator, "requestMIDIAccess", { configurable: true, value: vi.fn() });
  try {
    render(<Harness settings={{ ...base, output_sample: false }} />);
    await waitFor(() => expect(current.midi).toBe(access));
    let stopping, starting;
    act(() => {
      stopping = current.disableWebMidi();
      starting = current.enableWebMidi();
    });
    expect(WebMidi.enable).not.toHaveBeenCalled();
    await act(async () => { closing.resolve(); await stopping; await starting; });
    expect(WebMidi.enable).toHaveBeenCalledOnce();
    await waitFor(() => expect(current.midi).toBe(access));
  } finally {
    if (descriptor) Object.defineProperty(navigator, "requestMIDIAccess", descriptor);
    else delete navigator.requestMIDIAccess;
  }
});

it.each(["mpe", "osc"])("releases the previous %s engine before constructing a changed route", async family => {
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", { id: "port" }]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const on = { ...off, [`output_${family}`]: true, mpe_device: "port", mpe_lo_ch: 2, mpe_hi_ch: 8 };
  const old = engine(), next = engine();
  factories[family].mockResolvedValueOnce(old).mockImplementationOnce(async () => {
    expect(old.shutdown).toHaveBeenCalledOnce();
    return next;
  });
  view.rerender(<Harness settings={on} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  view.rerender(<Harness settings={{ ...on,
    ...(family === "osc" ? { osc_bridge_url: "ws://changed" } : { fundamental: 442 }) }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([next]));
  expect(old.shutdown).toHaveBeenCalledOnce();
  expect(old.allSoundOff).not.toHaveBeenCalled();
});

it.each(["mpe", "mts"])("rebuilds %s for a replacement port with the same ID", async family => {
  const originalPort = { id: "port" }, replacementPort = { id: "port" };
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", originalPort]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const on = { ...off, [`output_${family}`]: true, mpe_device: "port",
    mpe_lo_ch: 2, mpe_hi_ch: 8, midi_device: "port", midi_channel: 0, midi_mapping: "MTS1" };
  const old = engine(), next = engine();
  factories[family].mockResolvedValueOnce(old).mockResolvedValueOnce(next);
  view.rerender(<Harness settings={on} />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  // Force a graph reconsideration without changing this output's musical key.
  view.rerender(<Harness settings={{ ...on, instrument: "B" }} />);
  await act(async () => {});
  expect(factories[family]).toHaveBeenCalledOnce();
  WebMidi.interface.outputs.set("port", replacementPort);
  view.rerender(<Harness settings={{ ...on, instrument: "C" }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([next]));
  expect(factories[family]).toHaveBeenCalledTimes(2);
  const args = factories[family].mock.calls[1];
  expect(family === "mpe" ? args[0] : args[0].outputMode.output).toBe(replacementPort);
  expect(old.shutdown).toHaveBeenCalledOnce();
  expect(old.allSoundOff).not.toHaveBeenCalled();
  expect(next.shutdown).not.toHaveBeenCalled();
});

it.each(["mpe", "mts"])("rejects late %s creation for an already replaced port", async family => {
  const port = { id: "port" };
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", port]]) };
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const pending = deferred();
  factories[family].mockReturnValue(pending.promise);
  view.rerender(<Harness settings={{ ...off, [`output_${family}`]: true,
    mpe_device: "port", mpe_lo_ch: 2, mpe_hi_ch: 8,
    midi_device: "port", midi_channel: 0, midi_mapping: "MTS1" }} />);
  await waitFor(() => expect(factories[family]).toHaveBeenCalledOnce());
  // The port map can change before the statechange-triggered effect executes.
  WebMidi.interface.outputs.set("port", { id: "port" });
  const stale = engine();
  await act(async () => pending.resolve(stale));
  await waitFor(() => expect(stale.shutdown).toHaveBeenCalledOnce());
  expect(current.synth?.children ?? []).not.toContain(stale);
});

it("shares pending sample construction across unrelated output changes", async () => {
  const pending = deferred();
  const sample = engine(), osc = engine();
  factories.sample.mockReturnValue(pending.promise);
  factories.osc.mockResolvedValue(osc);
  const view = render(<Harness />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...base, output_osc: true }} />);
  await waitFor(() => expect(factories.osc).toHaveBeenCalledOnce());
  await act(async () => pending.resolve(sample));
  await waitFor(() => expect(current.synth?.children).toEqual([sample, osc]));
  expect(factories.sample).toHaveBeenCalledOnce();
  expect(sample.shutdown).not.toHaveBeenCalled();
  expect(current.loading).toBe(0);
});

it("shares sample preparation and adopts it for the latest routing selection", async () => {
  const preparation = deferred();
  const sample = { ...engine(), prepare: vi.fn(() => preparation.promise) };
  const osc = engine();
  factories.sample.mockResolvedValue(sample);
  factories.osc.mockResolvedValue(osc);
  const view = render(<Harness />);
  await waitFor(() => expect(sample.prepare).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...base, output_osc: true }} />);
  await waitFor(() => expect(factories.osc).toHaveBeenCalledOnce());
  await act(async () => preparation.resolve());
  await waitFor(() => expect(current.synth?.children).toEqual([sample, osc]));
  expect(factories.sample).toHaveBeenCalledOnce();
  expect(sample.prepare).toHaveBeenCalledOnce();
  expect(sample.shutdown).not.toHaveBeenCalled();
});

it("reclaims pending A after A/B/A selection without installing B", async () => {
  const a = deferred(), b = deferred();
  factories.sample.mockImplementation(name => name === "A" ? a.promise : b.promise);
  const view = render(<Harness />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledTimes(1));
  view.rerender(<Harness settings={{ ...base, instrument: "B" }} />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledTimes(2));
  view.rerender(<Harness />);
  await act(async () => {});
  const selected = engine(), stale = engine();
  await act(async () => { a.resolve(selected); b.resolve(stale); });
  await waitFor(() => expect(current.synth?.children).toEqual([selected]));
  expect(factories.sample).toHaveBeenCalledTimes(2);
  expect(selected.shutdown).not.toHaveBeenCalled();
  expect(stale.shutdown).toHaveBeenCalledOnce();
});

it("disposes a superseded sample that finishes after the selected replacement", async () => {
  const a = deferred(), b = deferred();
  factories.sample.mockImplementation(name => name === "A" ? a.promise : b.promise);
  const view = render(<Harness />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledTimes(1));
  view.rerender(<Harness settings={{ ...base, instrument: "B" }} />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledTimes(2));
  const selected = engine(), stale = engine();
  await act(async () => b.resolve(selected));
  await waitFor(() => expect(current.synth.children).toEqual([selected]));
  await act(async () => a.resolve(stale));
  await waitFor(() => expect(current.loading).toBe(0));
  expect(stale.shutdown).toHaveBeenCalledOnce();
  expect(selected.shutdown).not.toHaveBeenCalled();
  expect(current.synth.children).toEqual([selected]);
  expect(current.loading).toBe(0);
});

it("releases a candidate when its preparation fails", async () => {
  const preparation = deferred();
  const candidate = { ...engine(), prepare: vi.fn(() => preparation.promise) };
  factories.sample.mockResolvedValue(candidate);
  render(<Harness />);
  await waitFor(() => expect(candidate.prepare).toHaveBeenCalledOnce());
  await act(async () => preparation.reject(new Error("decode failed")));
  await waitFor(() => expect(current.loading).toBe(0));
  expect(candidate.shutdown).toHaveBeenCalledOnce();
  expect(current.loading).toBe(0);
});

it("disposes late OSC creation after routing is disabled", async () => {
  const pending = deferred();
  factories.osc.mockReturnValue(pending.promise);
  const settings = { ...base, output_sample: false, output_osc: true };
  const view = render(<Harness settings={settings} />);
  await waitFor(() => expect(factories.osc).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...settings, output_osc: false }} />);
  const candidate = engine();
  await act(async () => pending.resolve(candidate));
  // The OSC module loads on demand, so its factory settles a few ticks later.
  await waitFor(() => expect(candidate.shutdown).toHaveBeenCalledOnce());
  expect(candidate.allSoundOff).not.toHaveBeenCalled();
  expect(current.synth.children).toEqual([]);
});

it("disposes creation that finishes after unmount without installing it", async () => {
  const pending = deferred();
  factories.sample.mockReturnValue(pending.promise);
  const view = render(<Harness />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledOnce());
  view.unmount();
  keysRef.current.updateLiveOutputState.mockClear();
  const candidate = engine();
  await act(async () => pending.resolve(candidate));
  await waitFor(() => expect(candidate.shutdown).toHaveBeenCalledOnce());
  expect(keysRef.current.updateLiveOutputState).not.toHaveBeenCalled();
});

it("waits for cancelled preparation to settle, then releases its engine", async () => {
  const preparation = deferred();
  const candidate = { ...engine(), prepare: vi.fn(() => preparation.promise) };
  factories.sample.mockResolvedValue(candidate);
  const view = render(<Harness />);
  await waitFor(() => expect(candidate.prepare).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...base, output_sample: false }} />);
  await waitFor(() => expect(current.synth.children).toEqual([]));
  expect(candidate.shutdown).not.toHaveBeenCalled();
  expect(current.loading).toBe(0);
  await act(async () => preparation.resolve());
  expect(candidate.shutdown).toHaveBeenCalledOnce();
  expect(current.loading).toBe(0);
});

it("does not dispose a cached OSC engine reused by a superseding build", async () => {
  const osc = engine();
  factories.osc.mockResolvedValue(osc);
  const a = deferred(), b = deferred();
  factories.sample.mockImplementation(name => name === "A" ? a.promise : b.promise);
  const view = render(<Harness settings={{ ...base, output_sample: false, output_osc: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([osc]));
  view.rerender(<Harness settings={{ ...base, output_osc: true }} />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledTimes(1));
  view.rerender(<Harness settings={{ ...base, output_osc: true, instrument: "B" }} />);
  await waitFor(() => expect(factories.sample).toHaveBeenCalledTimes(2));
  const stale = engine(), selected = engine();
  await act(async () => { a.resolve(stale); b.resolve(selected); });
  await waitFor(() => expect(current.synth.children).toEqual([selected, osc]));
  expect(stale.shutdown).toHaveBeenCalledOnce();
  expect(osc.shutdown).not.toHaveBeenCalled();
  expect(factories.osc).toHaveBeenCalledOnce();
  expect(current.synth.children).toEqual([selected, osc]);
});

it("clears installed outputs on unmount exactly once without a panic", async () => {
  const sample = engine(), osc = engine();
  factories.sample.mockResolvedValue(sample);
  factories.osc.mockResolvedValue(osc);
  const view = render(<Harness settings={{ ...base, output_osc: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([sample, osc]));
  view.unmount();
  for (const candidate of [sample, osc]) {
    expect(candidate.shutdown).toHaveBeenCalledOnce();
    expect(candidate.allSoundOff).not.toHaveBeenCalled();
  }
});

it("keeps the old sample playable during preparation and preserves its tails on handoff", async () => {
  const old = { ...engine(), hasVoices: () => true };
  const preparation = deferred();
  const next = { ...engine(), prepare: vi.fn(() => preparation.promise) };
  factories.sample.mockImplementation(async name => name === "A" ? old : next);
  const view = render(<Harness />);
  await waitFor(() => expect(current.synth?.children).toEqual([old]));
  view.rerender(<Harness settings={{ ...base, instrument: "B" }} />);
  await waitFor(() => expect(next.prepare).toHaveBeenCalledOnce());
  expect(current.synth.children).toEqual([old]);
  expect(current.loading).toBe(0);
  await act(async () => preparation.resolve());
  await waitFor(() => expect(current.synth.children).toEqual([next]));
  expect(old.shutdown).not.toHaveBeenCalled();
  expect(old.allSoundOff).not.toHaveBeenCalled();
});

it("installs a successful OSC output even if sample construction rejects", async () => {
  const osc = engine();
  factories.osc.mockResolvedValue(osc);
  factories.sample.mockRejectedValue(new Error("unavailable samples"));
  render(<Harness settings={{ ...base, output_osc: true }} />);
  await waitFor(() => expect(current.synth?.children).toEqual([osc]));
  expect(current.loading).toBe(0);
  expect(osc.shutdown).not.toHaveBeenCalled();
});

it.each(["mpe", "mts"])("disposes late %s creation when its route is disabled", async family => {
  const pending = deferred();
  factories[family].mockReturnValue(pending.promise);
  WebMidi.enabled = true;
  WebMidi.interface = { inputs: new Map(), outputs: new Map([["port", { id: "port" }]]) };
  // First settle port recovery without starting an output build.
  const off = { ...base, output_sample: false };
  const view = render(<Harness settings={off} />);
  await waitFor(() => expect(current.midi).toBe(WebMidi.interface));
  const on = { ...off, [`output_${family}`]: true, mpe_device: "port",
    mpe_lo_ch: 2, mpe_hi_ch: 8, midi_device: "port", midi_channel: 0, midi_mapping: "MTS1" };
  view.rerender(<Harness settings={on} />);
  await waitFor(() => expect(factories[family]).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={off} />);
  const candidate = engine();
  await act(async () => pending.resolve(candidate));
  await waitFor(() => expect(candidate.shutdown).toHaveBeenCalledOnce());
  expect(candidate.allSoundOff).not.toHaveBeenCalled();
  expect(current.synth.children).toEqual([]);
});

it("initializes a pending DSF patch with the latest ADSR switches", async () => {
  const opening = deferred();
  factories.dsf.mockReturnValue(opening.promise);
  const transition = { current: { policy: "preserve" } };
  const settings = { ...base, output_sample: false, output_dsf: true,
    dsf_volumeEnvelope: true, dsf_timbreEnvelope: true, dsf_attack: 92 };
  const view = render(<Harness settings={settings} patchTransitionRef={transition} />);
  await waitFor(() => expect(factories.dsf).toHaveBeenCalledOnce());
  view.rerender(<Harness settings={{ ...settings, dsf_volumeEnvelope: false, dsf_timbreEnvelope: false }}
    patchTransitionRef={transition} />);
  const dsf = { ...engine(), setControls: vi.fn() };
  opening.resolve(dsf);
  await waitFor(() => expect(current.synth?.children).toContain(dsf));
  expect(dsf.setControls).toHaveBeenLastCalledWith(expect.objectContaining({
    volumeEnvelope: false, timbreEnvelope: false, attack: 92,
  }));
});
