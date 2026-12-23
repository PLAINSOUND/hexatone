import { importedSoundfonts, rememberImportedSoundfont } from "./fluidsynth/soundfont-storage.js";
import { ACTIVE_SOUND_KEY } from "../persistence/io-reload-policy.js";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import MissingSoundfontAlert from "./missing-soundfont-alert.jsx";

const bank = vi.hoisted(() => ({ engine: null, update: null }));
vi.mock("./fluidsynth/index.js", () => ({
  peekFluidSynthEngine: () => bank.engine,
  subscribeFluidSynthEngine(update) { bank.update = update; return () => {}; },
}));

it("waits for lookup, clears when a bank loads, and reports a missing requested preset bank", () => {
  const recall = { state: null, changes: new EventTarget(),
    dismissBankNotice(revision) {
      this.dismissedBankNotice = revision;
      this.changes.dispatchEvent(new Event("change"));
    } };
  const view = render(<MissingSoundfontAlert lookupComplete={false} recall={recall} />);
  expect(screen.queryByRole("status")).toBeNull();
  view.rerender(<MissingSoundfontAlert lookupComplete recall={recall} />);
  expect(screen.getByRole("status").textContent).toContain("FluidSynth has no SoundFont");
  act(() => { bank.engine = { soundfontId: 0, soundfontSource: { name: "PlainsoundOrganGedackt.sf2" } }; bank.update(); });
  expect(screen.queryByRole("status")).toBeNull();
  act(() => {
    recall.state = { phase: "missing", revision: 1, reference: { name: "PlainsoundOrganPrincipal.sf2" } };
    recall.changes.dispatchEvent(new Event("change"));
  });
  fireEvent.click(screen.getByText("Dismiss"));
  expect(screen.queryByRole("status")).toBeNull();
});

it("allows FluidSynth to start with an empty bank when Hammond is selected", () => {
  sessionStorage.setItem(ACTIVE_SOUND_KEY, JSON.stringify({ builtinName: "Hammond" }));
  bank.engine = {};
  const recall = { state: null, changes: new EventTarget() };
  render(<MissingSoundfontAlert enabled lookupComplete recall={recall} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("reports missing Principal after restoring Baroque Organ with only Gedackt resident", () => {
  sessionStorage.setItem(ACTIVE_SOUND_KEY, JSON.stringify({ builtinName: "Baroque Organ" }));
  const recall = { state: null, changes: new EventTarget() };
  bank.engine = { soundfontId: 1, soundfontSource: { name: "PlainsoundOrganGedackt.sf2" } };
  render(<MissingSoundfontAlert lookupComplete recall={recall}>
    <span role="status">Audio is not ready</span>
  </MissingSoundfontAlert>);
  expect(screen.getByRole("status").textContent).toContain("PlainsoundOrgan");
  act(() => { bank.engine.soundfontSource.name = "PlainsoundOrgan.sf2"; bank.update(); });
  expect(screen.getByRole("status").textContent).toBe("Audio is not ready");
});

it("offers sustain release while waiting and removes the action when loading begins", () => {
  const recall = { state: { phase: "waiting", revision: 1 }, changes: new EventTarget() };
  const release = vi.fn();
  render(<MissingSoundfontAlert recall={recall} onReleaseSustain={release} />);
  fireEvent.click(screen.getByRole("button", { name: "Release Sustain" }));
  expect(release).toHaveBeenCalledTimes(1);
  act(() => {
    recall.state = { ...recall.state, phase: "loading", name: "Organ.sf2" };
    recall.changes.dispatchEvent(new Event("change"));
  });
  expect(screen.queryByRole("button", { name: "Release Sustain" })).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("Organ.sf2");
});

it("offers Load Now while waiting for notes to end, and not once loading begins", async () => {
  const { silenceWaitOverridden, endSilenceOverride } = await import("./audio-suspension.js");
  const recall = { state: { phase: "waiting", revision: 1 }, changes: new EventTarget() };
  render(<MissingSoundfontAlert recall={recall} />);
  fireEvent.click(screen.getByRole("button", { name: "Load Now" }));
  expect(silenceWaitOverridden()).toBe(true);
  endSilenceOverride();
  act(() => {
    recall.state = { ...recall.state, phase: "loading", name: "Organ.sf2" };
    recall.changes.dispatchEvent(new Event("change"));
  });
  expect(screen.queryByRole("button", { name: "Load Now" })).toBeNull();
});

it("names Load Now Stop Playback & Load while playing, and pauses before the load goes ahead", async () => {
  const { setLoadNowPreparation, setLoadNowStopsPlayback, silenceWaitOverridden, endSilenceOverride } =
    await import("./audio-suspension.js");
  const order = [];
  const prepare = vi.fn(() => order.push(silenceWaitOverridden() ? "after" : "before"));
  const removePreparation = setLoadNowPreparation(prepare);
  try {
    const recall = { state: { phase: "waiting", revision: 1 }, changes: new EventTarget() };
    render(<MissingSoundfontAlert recall={recall} />);
    act(() => setLoadNowStopsPlayback(true));
    fireEvent.click(screen.getByRole("button", { name: "Stop Playback & Load" }));
    // Playback pauses and notes are released before any wait is skipped.
    expect(order).toEqual(["before"]);
    expect(silenceWaitOverridden()).toBe(true);
    act(() => setLoadNowStopsPlayback(false));
    expect(screen.getByRole("button", { name: "Load Now" })).toBeTruthy();
  } finally { removePreparation(); endSilenceOverride(); }
});

it("reports a failed recall, not only in the FluidSynth settings", () => {
  const recall = { state: { phase: "failed", revision: 3,
    message: "Couldn't load PlainsoundHarpsichord.sf2: not enough memory" }, changes: new EventTarget(),
    dismissBankNotice(revision) {
      this.dismissedBankNotice = revision;
      this.changes.dispatchEvent(new Event("change"));
    } };
  render(<MissingSoundfontAlert lookupComplete recall={recall} />);
  expect(screen.getByRole("status").textContent).toContain("Couldn't load PlainsoundHarpsichord.sf2: not enough memory");
  fireEvent.click(screen.getByText("Dismiss"));
  expect(screen.queryByRole("status")).toBeNull();
});

it("identifies a cold restore waiting on held notes during startup", () => {
  const recall = { state: null, changes: new EventTarget() };
  const release = vi.fn();
  const view = render(<MissingSoundfontAlert recall={recall} waitingForRestore startingAudio onReleaseSustain={release} />);
  expect(screen.getByRole("status").textContent).toContain("Waiting for notes to end");
  fireEvent.click(screen.getByRole("button", { name: "Release Sustain" }));
  expect(release).toHaveBeenCalledOnce();
  view.rerender(<MissingSoundfontAlert recall={recall} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("shows engine startup while FluidSynth output is off and clears on completion", () => {
  const recall = { state: { phase: "complete", revision: 2 }, changes: new EventTarget() };
  const view = render(<MissingSoundfontAlert recall={recall} enabled={false} startingAudio />);
  expect(screen.getByRole("status").textContent).toBe("Starting audio…");
  view.rerender(<MissingSoundfontAlert recall={recall} enabled={false} startingAudio={false} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("dismisses a missing bank notice when the required file becomes available without loading the engine", async () => {
  bank.engine = null;
  const name = "Wanted.sf2";
  const recall = { state: { phase: "missing", reference: { name } }, changes: new EventTarget() };
  try {
    render(<MissingSoundfontAlert recall={recall} />);
    expect(screen.getByRole("status").textContent).toBe("FluidSynth has no SoundFont (Wanted.sf2) in this browser.");
    act(() => rememberImportedSoundfont(new File([], name)));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  } finally {
    importedSoundfonts.delete(name);
  }
});

it("opens the loader once when requested from the missing-bank alert", () => {
  bank.engine = null;
  const recall = { state: { phase: "missing", revision: 3 }, changes: new EventTarget(), dismissBankNotice: vi.fn() };
  const open = vi.fn();
  render(<MissingSoundfontAlert recall={recall} onLoadSoundfonts={open} />);
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Load SoundFonts" }));
  expect(open).toHaveBeenCalledOnce();
  expect(recall.dismissBankNotice).toHaveBeenCalledWith(3);
});
