import { describe, it, expect, vi } from "vitest";
import { create_composite_synth } from "./index.js";

describe("composite_synth controller-state replay", () => {
  it("keeps sounding patch voices through release and uses the new patch on attack", () => {
    const oldVoice = { noteOn: vi.fn(), noteOff: vi.fn() };
    const nextVoice = { noteOn: vi.fn(), noteOff: vi.fn() };
    const next = { makeHex: vi.fn(() => nextVoice) };
    const note = create_composite_synth([{ makeHex: () => oldVoice }]).makeHex(null, 300);
    note.noteOn(100);
    note.reconcileSynths([next], 200, "preserve");
    expect(oldVoice.noteOff).not.toHaveBeenCalled();
    expect(next.makeHex).not.toHaveBeenCalled();
    note.noteOff(64, 250);
    expect(oldVoice.noteOff).toHaveBeenCalledExactlyOnceWith(64, 250);
    note.noteOn(300);
    expect(nextVoice.noteOn).toHaveBeenCalledExactlyOnceWith(300);
  });

  it("rearticulates on the same engine and reapplies current per-note expression", () => {
    const oldVoice = { noteOn: vi.fn(), noteOff: vi.fn() };
    const nextVoice = { noteOn: vi.fn(), noteOff: vi.fn(), retune: vi.fn(), polyTimbre: vi.fn() };
    const engine = { makeHex: vi.fn().mockReturnValueOnce(oldVoice).mockReturnValueOnce(nextVoice) };
    const note = create_composite_synth([engine]).makeHex(null, 300);
    note.noteOn(100);
    note.retune(420);
    note.polyTimbre(92);
    note.reconcileSynths([engine], 200, "rearticulate");
    expect(oldVoice.noteOff).toHaveBeenCalledExactlyOnceWith(0, 200, 5);
    expect(nextVoice.retune).toHaveBeenCalledExactlyOnceWith(420, true);
    expect(nextVoice.noteOn).toHaveBeenCalledExactlyOnceWith(205);
    expect(nextVoice.polyTimbre).toHaveBeenCalledExactlyOnceWith(92, null);
  });

  it.each(["sample", "fluidsynth"])("rearticulates only the selected %s instrument", scope => {
    const engines = ["sample", "fluidsynth", "dsf", "osc"].map(audioBackend => ({
      audioBackend, family: audioBackend, makeHex: vi.fn(() => ({ noteOn: vi.fn(), noteOff: vi.fn() })),
    }));
    const held = create_composite_synth(engines).makeHex(null, 300);
    held.noteOn(100);
    held.reconcileSynths(engines, 200, "rearticulate", { scope });
    for (const engine of engines) {
      const first = engine.makeHex.mock.results[0].value;
      if (engine.audioBackend === scope) {
        expect(first.noteOff).toHaveBeenCalledWith(0, 200, 5);
        expect(engine.makeHex.mock.results[1].value.noteOn).toHaveBeenCalledWith(200);
      } else {
        expect(first.noteOff).not.toHaveBeenCalled();
        expect(engine.makeHex).toHaveBeenCalledOnce();
      }
    }
  });

  it("uses the new patch for a future sequence attack at its original time", () => {
    const oldVoice = { noteOn: vi.fn(), noteOff: vi.fn(), cancelPendingEvents: vi.fn() };
    const nextVoice = { noteOn: vi.fn(), noteOff: vi.fn() };
    const midiVoice = { noteOn: vi.fn(), noteOff: vi.fn() };
    const midi = { family: "mpe", makeHex: () => midiVoice };
    const note = create_composite_synth([{ makeHex: () => oldVoice }, midi]).makeHex(null, 300);
    note.noteOn(800);
    note.reconcileSynths([{ makeHex: () => nextVoice }, midi], 500, "preserve");
    expect(oldVoice.cancelPendingEvents).toHaveBeenCalledOnce();
    expect(oldVoice.noteOff).toHaveBeenCalledExactlyOnceWith(0, 500);
    expect(nextVoice.noteOn).toHaveBeenCalledExactlyOnceWith(800);
    expect(midiVoice.noteOn).toHaveBeenCalledExactlyOnceWith(800);
    expect(midiVoice.noteOff).not.toHaveBeenCalled();
  });

  it("rejoins held notes after recovery even when the engine identity is unchanged", () => {
    const voices = [];
    const recovered = { family: "sample", makeHex: vi.fn(() => {
      const child = { noteOn: vi.fn(), noteOff: vi.fn() }; voices.push(child); return child;
    }) };
    const midi = { makeHex: vi.fn(() => ({ noteOn: vi.fn(), noteOff: vi.fn() })) };
    const held = create_composite_synth([recovered, midi]).makeHex(null, 0);
    held.noteOn();
    held.rejoinRecoveredSynths([recovered], 120);
    expect(recovered.makeHex).toHaveBeenCalledTimes(2);
    expect(voices[1].noteOn).toHaveBeenCalledWith(120);
    expect(midi.makeHex).toHaveBeenCalledOnce();
    expect(midi.makeHex.mock.results[0].value.noteOff).not.toHaveBeenCalled();
  });
  it("replaces only the sample child of a sustaining snapshot without reattacking other outputs", () => {
    const makeEngine = (family) => {
      const hex = { noteOn: vi.fn(), noteOff: vi.fn(), retune: vi.fn(),
        applyNormalizedSnapshotPressure: vi.fn(), applyNormalizedSnapshotTimbre: vi.fn() };
      return { family, makeHex: vi.fn(() => hex), hex };
    };
    const old = makeEngine("sample");
    const next = makeEngine("sample");
    const latest = makeEngine("sample");
    const ss = makeEngine("osc");
    const fluid = makeEngine("fluidsynth");
    const args = [null, 0];
    args[11] = { absoluteMidicents: 69, deferNoteOn: true };
    const voice = create_composite_synth([old, ss, fluid]).makeHex(...args);
    voice.noteOn(100);
    voice.applyNormalizedSnapshotPressure(0.25);
    voice.applyNormalizedSnapshotTimbre(0.5);
    voice.reconcileSynths([next, ss, fluid], 120);
    expect(old.hex.noteOff).toHaveBeenCalledWith(0, 120);
    expect(next.hex.noteOn).toHaveBeenCalledWith(120);
    expect(next.hex.applyNormalizedSnapshotPressure).toHaveBeenCalledWith(0.25);
    expect(next.hex.applyNormalizedSnapshotTimbre).toHaveBeenCalledWith(0.5);
    voice.reconcileSynths([latest, ss, fluid], 140);
    expect(next.hex.noteOff).toHaveBeenCalledWith(0, 140);
    expect(latest.hex.noteOn).toHaveBeenCalledWith(140);
    voice.reconcileSynths([latest, ss, fluid], 160);
    expect(latest.hex.noteOn).toHaveBeenCalledOnce();
    for (const engine of [ss, fluid]) {
      expect(engine.hex.noteOn).toHaveBeenCalledOnce();
      expect(engine.hex.noteOff).not.toHaveBeenCalled();
    }
    voice.noteOff(32, 200);
    expect(latest.hex.noteOff).toHaveBeenCalledWith(32, 200);
  });

  it("restarts only an ended local child and primes expression before the attack", () => {
    let ended = false;
    const calls = [];
    const original = { noteOn: vi.fn(), noteOff: vi.fn(),
      needsRetainedVoiceRecovery: () => ended };
    const replacement = {
      noteOn: vi.fn(time => calls.push(["attack", time])),
      prepareNormalizedSnapshotPressure: vi.fn(value => calls.push(["pressure", value])),
      needsRetainedVoiceRecovery: () => false,
    };
    const samples = { family: "sample", makeHex: vi.fn()
      .mockReturnValueOnce(original).mockReturnValue(replacement) };
    const healthy = { noteOn: vi.fn(), noteOff: vi.fn() };
    const voice = create_composite_synth([samples, { makeHex: () => healthy }]).makeHex(null, 0);
    voice.noteOn(100);
    expect(voice.needsRetainedVoiceRecovery()).toBe(false);
    ended = true;
    expect(voice.needsRetainedVoiceRecovery()).toBe(true);
    expect(voice.recoverRetainedVoice({ expression: { pressure: 0.25, timbre: 0.5 } }, 200)).toBe(true);
    expect(calls).toEqual([["pressure", 0.25], ["attack", 200]]);
    expect(healthy.noteOn).toHaveBeenCalledTimes(1);
    expect(healthy.noteOff).not.toHaveBeenCalled();
    expect(voice.needsRetainedVoiceRecovery()).toBe(false);
    voice.recoverRetainedVoice({}, 201);
    expect(replacement.noteOn).toHaveBeenCalledOnce();
  });

  it("keeps held sample voices through repeated sound changes and uses the latest sound on reattack", () => {
    const makeEngine = (family) => {
      const hex = { noteOn: vi.fn(), noteOff: vi.fn(), retune: vi.fn(), aftertouch: vi.fn() };
      return { family, makeHex: vi.fn(() => hex), hex };
    };
    const old = makeEngine("sample");
    const intermediate = makeEngine("sample");
    const latest = makeEngine("sample");
    const midi = makeEngine("mpe");
    const voice = create_composite_synth([old, midi]).makeHex(null, 100);
    voice.noteOn(1000);
    voice.reconcileSynths([intermediate, midi], 1020);
    voice.reconcileSynths([latest, midi], 1040);
    voice.aftertouch(64);
    expect(old.hex.noteOff).not.toHaveBeenCalled();
    expect(old.hex.aftertouch).toHaveBeenCalledWith(64, null);
    expect(intermediate.makeHex).not.toHaveBeenCalled();
    expect(latest.makeHex).not.toHaveBeenCalled();
    expect(midi.hex.noteOn).toHaveBeenCalledTimes(1);
    voice.noteOff(32, 1100);
    expect(old.hex.noteOff).toHaveBeenCalledWith(32, 1100);
    voice.noteOn(1200);
    expect(latest.hex.noteOn).toHaveBeenCalledWith(1200);
    expect(old.hex.noteOn).toHaveBeenCalledTimes(1);
    expect(intermediate.makeHex).not.toHaveBeenCalled();
  });

  it("releases a retained sample when its output is disabled", () => {
    const oldHex = { noteOn: vi.fn(), noteOff: vi.fn() };
    const old = { family: "sample", makeHex: () => oldHex };
    const replacement = { family: "sample", makeHex: vi.fn() };
    const voice = create_composite_synth([old]).makeHex();
    voice.noteOn();
    voice.reconcileSynths([replacement], 100);
    voice.reconcileSynths([], 200);
    expect(oldHex.noteOff).toHaveBeenCalledWith(0, 200);
    expect(replacement.makeHex).not.toHaveBeenCalled();
  });

  it("keeps volume and panic connected to retiring samples and prunes completed tails", () => {
    const old = { hasVoices: vi.fn(() => true), setVolume: vi.fn(), allSoundOff: vi.fn() };
    const ended = { hasVoices: () => false, setVolume: vi.fn() };
    const current = { family: "sample", makeHex: vi.fn(() => ({})), allSoundOff: vi.fn() };
    const retired = new Set([old, ended]);
    const synth = create_composite_synth([current], retired);
    synth.makeHex();
    expect(current.makeHex).toHaveBeenCalledOnce();
    synth.setVolume(0.5);
    expect(old.setVolume).toHaveBeenCalledWith(0.5);
    expect(ended.setVolume).not.toHaveBeenCalled();
    expect(retired.has(ended)).toBe(false);
    synth.allSoundOff();
    expect(old.allSoundOff).toHaveBeenCalledOnce();
    expect(current.allSoundOff).toHaveBeenCalledOnce();
    expect(retired.size).toBe(0);
  });

  it("exposes child velocities on the wrapper hex for snapshot capture", () => {
    const aHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      release: false,
      note_played: 60,
      velocity: 96,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
    };
    const bHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      release: false,
      note_played: 60,
      velocity_played: 117,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
    };
    const synth = create_composite_synth([
      { makeHex: vi.fn(() => aHex) },
      { makeHex: vi.fn(() => bHex) },
    ]);

    const hex = synth.makeHex();

    expect(hex.velocity_played).toBe(117);
    expect(hex.velocity).toBe(96);
  });

  it("fans out remembered and replayed controller state to child synths", () => {
    const a = {
      rememberControllerState: vi.fn(),
      applyControllerState: vi.fn(),
    };
    const b = {
      rememberControllerState: vi.fn(),
      applyControllerState: vi.fn(),
    };
    const state = {
      ccValues: { 1: 96, 64: 127 },
      channelPressure: 55,
      pitchBend14: 9216,
    };

    const synth = create_composite_synth([a, b]);
    synth.rememberControllerState(state);
    synth.applyControllerState(state);

    expect(a.rememberControllerState).toHaveBeenCalledWith(state);
    expect(b.rememberControllerState).toHaveBeenCalledWith(state);
    expect(a.applyControllerState).toHaveBeenCalledWith(state);
    expect(b.applyControllerState).toHaveBeenCalledWith(state);
  });

  it("fans out a zone-wide Mod Wheel update once per capable child synth", () => {
    const sample = { applyZoneModwheel: vi.fn() };
    const osc = { applyZoneModwheel: vi.fn() };
    const mpe = {};
    const synth = create_composite_synth([sample, osc, mpe]);

    synth.applyZoneModwheel(91);

    expect(sample.applyZoneModwheel).toHaveBeenCalledOnce();
    expect(sample.applyZoneModwheel).toHaveBeenCalledWith(91);
    expect(osc.applyZoneModwheel).toHaveBeenCalledOnce();
    expect(osc.applyZoneModwheel).toHaveBeenCalledWith(91);
  });

  it("allows stored sequence timbre to override a preceding zone-wide Mod Wheel update", () => {
    const noteModwheel = vi.fn();
    const applyZoneModwheel = vi.fn();
    const synth = create_composite_synth([
      {
        applyZoneModwheel,
        makeHex: vi.fn(() => ({
          coords: { x: 0, y: 0 },
          cents: 0,
          modwheel: noteModwheel,
        })),
      },
    ]);
    const hex = synth.makeHex();

    hex.modwheel(80);
    synth.applyZoneModwheel(127);
    hex.modwheel(80);

    expect(applyZoneModwheel).toHaveBeenCalledWith(127);
    expect(noteModwheel.mock.calls).toEqual([[80], [80]]);
  });

  it("deduplicates repeated zone-wide expression emitted through different chord voices", () => {
    const mpeModwheel = vi.fn();
    const mpeExpression = vi.fn();
    const synth = create_composite_synth([
      {
        makeHex: vi.fn(() => ({
          coords: { x: 0, y: 0 },
          cents: 0,
          modwheel: mpeModwheel,
          expression: mpeExpression,
        })),
      },
    ]);
    const first = synth.makeHex();
    const second = synth.makeHex();

    first.modwheel(73);
    second.modwheel(73);
    second.modwheel(74);
    first.expression(91);
    second.expression(91);

    expect(mpeModwheel.mock.calls).toEqual([[73], [74]]);
    expect(mpeExpression.mock.calls).toEqual([[91]]);
  });

  it("forwards a shared chord timestamp to every child note-on", () => {
    const firstNoteOn = vi.fn();
    const secondNoteOn = vi.fn();
    const wrapper = create_composite_synth([
      {
        makeHex: () => ({ coords: { x: 0, y: 0 }, cents: 0, noteOn: firstNoteOn }),
      },
      {
        makeHex: () => ({ coords: { x: 0, y: 0 }, cents: 0, noteOn: secondNoteOn }),
      },
    ]).makeHex();

    wrapper.noteOn(1234.5);

    expect(firstNoteOn).toHaveBeenCalledWith(1234.5);
    expect(secondNoteOn).toHaveBeenCalledWith(1234.5);
  });

  it("adds a newly enabled output to an already sounding voice", () => {
    const firstHex = {
      coords: { x: 0, y: 0 },
      cents: 100,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
      applySnapshotPressure: vi.fn(),
      polyTimbre: vi.fn(),
    };
    const secondHex = {
      coords: { x: 0, y: 0 },
      cents: 100,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
      applySnapshotPressure: vi.fn(),
      polyTimbre: vi.fn(),
    };
    const first = { makeHex: vi.fn(() => firstHex) };
    const second = { makeHex: vi.fn(() => secondHex) };
    const wrapper = create_composite_synth([first]).makeHex(null, 100);

    wrapper.noteOn(1000);
    wrapper.applySnapshotPressure(73);
    wrapper.polyTimbre(81);
    wrapper.reconcileSynths([first, second], 1020);

    expect(firstHex.noteOn).toHaveBeenCalledOnce();
    expect(second.makeHex).toHaveBeenCalledOnce();
    expect(secondHex.noteOn).toHaveBeenCalledWith(1020);
    expect(secondHex.applySnapshotPressure).toHaveBeenCalledWith(73, null);
    expect(secondHex.polyTimbre).toHaveBeenCalledWith(81, null);
  });

  it("lets a silent logical voice join an output enabled later", () => {
    const childHex = {
      coords: { x: 1, y: 2 },
      cents: 300,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      retune: vi.fn(),
    };
    const output = { makeHex: vi.fn(() => childHex) };
    const wrapper = create_composite_synth([]).makeHex({ x: 1, y: 2 }, 300);

    wrapper.noteOn(1000);
    wrapper.reconcileSynths([output], 1020);

    expect(output.makeHex).toHaveBeenCalledOnce();
    expect(childHex.noteOn).toHaveBeenCalledWith(1020);
  });

  it("removes a disabled output without reattacking retained outputs", () => {
    const firstHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
    };
    const secondHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      noteOn: vi.fn(),
      noteOff: vi.fn(),
    };
    const first = { makeHex: () => firstHex };
    const second = { makeHex: () => secondHex };
    const wrapper = create_composite_synth([first, second]).makeHex();

    wrapper.noteOn(1000);
    wrapper.reconcileSynths([first], 1020);

    expect(firstHex.noteOn).toHaveBeenCalledOnce();
    expect(firstHex.noteOff).not.toHaveBeenCalled();
    expect(secondHex.noteOff).toHaveBeenCalledWith(0, 1020);
  });

  it("routes polyphonic timbre only to non-MTS child outputs", () => {
    const mpeHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      release: false,
      note_played: 60,
      polyTimbre: vi.fn(),
    };
    const mtsHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      release: false,
      note_played: 60,
      isMtsOutput: true,
      cc74: vi.fn(),
    };
    const sampleHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      release: false,
      note_played: 60,
      cc74: vi.fn(),
    };
    const synth = create_composite_synth([
      { makeHex: vi.fn(() => mpeHex) },
      { makeHex: vi.fn(() => mtsHex) },
      { makeHex: vi.fn(() => sampleHex) },
    ]);

    const hex = synth.makeHex();
    hex.polyTimbre(91, 12000);

    expect(mpeHex.polyTimbre).toHaveBeenCalledWith(91, 12000);
    expect(mtsHex.cc74).not.toHaveBeenCalled();
    expect(sampleHex.cc74).toHaveBeenCalledWith(91, 12000);
  });

  it("uses the snapshot-pressure hook only on children that provide it", () => {
    const first = {
      coords: { x: 0, y: 0 },
      cents: 0,
      note_played: 60,
      applySnapshotPressure: vi.fn(),
    };
    const second = {
      coords: { x: 0, y: 0 },
      cents: 0,
      note_played: 60,
      aftertouch: vi.fn(),
    };
    const wrapper = create_composite_synth([
      { makeHex: () => first },
      { makeHex: () => second },
    ]).makeHex();

    wrapper.applySnapshotPressure(0, null);

    expect(first.applySnapshotPressure).toHaveBeenCalledWith(0, null);
    expect(second.aftertouch).toHaveBeenCalledWith(0, null);
  });

  it("recovers only a displaced child output", () => {
    const recover = vi.fn(() => true);
    const mpeHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      hasDisplacedVoice: () => true,
      displacedVoiceAt: () => 42,
      recoverDisplacedVoice: recover,
    };
    const mtsHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      noteOn: vi.fn(),
    };
    const wrapper = create_composite_synth([
      { makeHex: () => mpeHex },
      { makeHex: () => mtsHex },
    ]).makeHex();
    const note = { midicents: 76, attackVelocity: 66 };

    expect(wrapper.hasDisplacedVoice()).toBe(true);
    expect(wrapper.displacedVoiceAt()).toBe(42);
    expect(wrapper.recoverDisplacedVoice(note, 1234)).toBe(true);
    expect(recover).toHaveBeenCalledWith(note, 1234);
    expect(mtsHex.noteOn).not.toHaveBeenCalled();
  });

  it("exposes child families and forwards onset mod state", () => {
    const oscSetMod = vi.fn();
    const sampleSetMod = vi.fn();
    const synth = create_composite_synth([
      {
        family: "osc",
        makeHex: vi.fn(() => ({
          coords: { x: 0, y: 0 },
          cents: 0,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
        })),
        setMod: oscSetMod,
      },
      {
        family: "sample",
        makeHex: vi.fn(() => ({
          coords: { x: 0, y: 0 },
          cents: 0,
          noteOn: vi.fn(),
          noteOff: vi.fn(),
        })),
        setMod: sampleSetMod,
      },
    ]);

    expect(synth.family).toBe("composite");
    expect(synth.families).toEqual(["osc", "sample"]);
    expect(synth.containsFamily("osc")).toBe(true);
    expect(synth.containsFamily("mpe")).toBe(false);

    synth.setMod(1.75);
    expect(oscSetMod).toHaveBeenCalledWith(1.75);
    expect(sampleSetMod).toHaveBeenCalledWith(1.75);
  });

  it("falls back to child retune for standard wheel fan-out when a child lacks standardWheelRetune", () => {
    const sampleHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      release: false,
      note_played: 60,
      standardWheelRetune: vi.fn(),
    };
    const mtsOrOscHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      release: false,
      note_played: 60,
      retune: vi.fn(),
    };
    const synth = create_composite_synth([
      { makeHex: vi.fn(() => sampleHex) },
      { makeHex: vi.fn(() => mtsOrOscHex) },
    ]);

    const hex = synth.makeHex();
    hex.standardWheelRetune(1234);

    expect(sampleHex.standardWheelRetune).toHaveBeenCalledWith(1234);
    expect(mtsOrOscHex.retune).toHaveBeenCalledWith(1234, true);
  });

  it("sends absolute sequencer targets to every child without wheel passthrough", () => {
    const mpeHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      note_played: 60,
      retune: vi.fn(),
    };
    const mtsHex = {
      coords: { x: 0, y: 0 },
      cents: 0,
      note_played: 60,
      sequenceRetune: vi.fn(),
    };
    const wrapper = create_composite_synth([
      { makeHex: vi.fn(() => mpeHex) },
      { makeHex: vi.fn(() => mtsHex) },
    ]).makeHex();

    wrapper.sequenceRetune(147);

    expect(mpeHex.retune).toHaveBeenCalledWith(147, true);
    expect(mtsHex.sequenceRetune).toHaveBeenCalledWith(147);
  });

  it("rebuilds the shared sample AudioContext before waking dependent outputs", async () => {
    let contextReady = false;
    const sampleRebuild = vi.fn(async () => {
      contextReady = true;
    });
    const fluidsynthRebuild = vi.fn(async () => {
      expect(contextReady).toBe(true);
    });
    const synth = create_composite_synth([
      { family: "mts", forceAudioRebuild: fluidsynthRebuild },
      { family: "sample", forceAudioRebuild: sampleRebuild },
    ]);

    await synth.forceAudioRebuild();

    expect(sampleRebuild).toHaveBeenCalledOnce();
    expect(fluidsynthRebuild).toHaveBeenCalledOnce();
  });
});

describe("composite_synth failure isolation", () => {
  it("keeps every other output's attack, release, expression and panic when one output throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fail = () => { throw new Error("port disconnected"); };
    const broken = { makeHex: () => ({ noteOn: fail, noteOff: fail, aftertouch: fail }), allSoundOff: fail };
    const voice = { noteOn: vi.fn(), noteOff: vi.fn(), aftertouch: vi.fn() };
    const healthy = { makeHex: () => voice, allSoundOff: vi.fn() };
    const synth = create_composite_synth([broken, healthy]);
    const note = synth.makeHex(null, 0);
    note.noteOn();
    note.aftertouch(40);
    note.aftertouch(41);
    note.noteOff(0);
    synth.allSoundOff();
    expect(voice.noteOn).toHaveBeenCalledTimes(1);
    expect(voice.aftertouch).toHaveBeenCalledTimes(2);
    expect(voice.noteOff).toHaveBeenCalledTimes(1);
    expect(healthy.allSoundOff).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1); // reported once, not per message
    error.mockRestore();
  });

  it("reports the same error once for each failing MIDI port", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failingVoice = (id) => ({
      midi_output: { id },
      noteOn: () => { throw new DOMException("port closed", "InvalidStateError"); },
    });
    const synth = create_composite_synth([
      { makeHex: () => failingVoice("mpe-port") },
      { makeHex: () => failingVoice("mts-port") },
    ]);
    synth.makeHex(null, 0).noteOn();
    synth.makeHex(null, 0).noteOn();
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it("names each failing engine and reports the same panic error once per engine", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failingEngine = (diagnosticId) => ({
      family: "mpe",
      diagnosticId,
      makeHex: () => ({ diagnosticId, noteOn: vi.fn() }),
      allSoundOff: () => { throw new DOMException("panic failed", "InvalidStateError"); },
    });
    const synth = create_composite_synth([
      failingEngine("MPE Out on Port A, channel 2–8"),
      failingEngine("MPE Out on Port B, channel 2–8"),
    ]);
    synth.allSoundOff();
    synth.allSoundOff();
    expect(error.mock.calls.map(([message]) => message)).toEqual([
      "Hexatone output failed (MPE Out on Port A, channel 2–8); other outputs continue",
      "Hexatone output failed (MPE Out on Port B, channel 2–8); other outputs continue",
    ]);
    error.mockRestore();
  });

  it("still plays the other outputs when one cannot create its voice", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const voice = { noteOn: vi.fn(), noteOff: vi.fn() };
    const synth = create_composite_synth([
      { makeHex: () => { throw new Error("no voice for this output"); } },
      { makeHex: () => voice },
    ]);
    synth.makeHex(null, 0).noteOn();
    expect(voice.noteOn).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
