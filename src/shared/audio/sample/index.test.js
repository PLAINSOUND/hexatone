import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create_sample_synth, sampleLayoutFor } from "./index.js";
import { instruments } from "./instruments.js";
import { create_composite_synth } from "../composite/index.js";

class MockAudioContext {
  constructor() {
    this.state = "running";
    this.currentTime = 0;
    this.destination = {};
    this.createdGains = [];
    this.createdConstantSources = [];
    this.resume = vi.fn(async () => {
      this.state = "running";
    });
  }

  async close() {
    this.state = "closed";
  }

  async decodeAudioData(buffer) {
    return { decoded: buffer.byteLength };
  }

  createGain() {
    const node = {
      gain: {
        value: 0,
        setTargetAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    this.createdGains.push(node);
    return node;
  }

  createConstantSource() {
    const node = {
      offset: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      disconnect: vi.fn(),
    };
    this.createdConstantSources.push(node);
    return node;
  }

  createBufferSource() {
    return {
      buffer: null,
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      playbackRate: {
        value: 1,
        setTargetAtTime: vi.fn(),
        setValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
  }

  createBiquadFilter() {
    return {
      type: "lowpass",
      Q: { value: 0 },
      frequency: {
        value: 0,
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }
}

describe("sample_synth modwheel", () => {
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    // These tests check the node graph engine; sample-worklet.test.js checks the worklet.
    vi.stubGlobal("localStorage", { getItem: key => key === "hexatone_sample_engine" ? "nodes" : null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        arrayBuffer: async () => new ArrayBuffer(8),
      })),
    );
    vi.stubGlobal("window", {
      AudioContext: MockAudioContext,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("navigator", {
      userAgent: "test",
      platform: "test",
      maxTouchPoints: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalNavigator) {
      vi.stubGlobal("navigator", originalNavigator);
    }
  });

  it("sets the output gain from the Volume fader's squared law", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const master = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1).masterGain;
    for (const [position, gain] of [[0.5, 0.5], [0.25, 0.125], [1, 2], [0, 0]]) {
      synth.setVolume(position);
      expect(master.gain.setTargetAtTime.mock.lastCall[0]).toBe(gain);
    }
  });

  it("opens the gate before starting both samples of a fresh chord", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const first = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    const gate = first.masterGain.connect.mock.calls[0][0];
    expect(gate.gain.value).toBe(0);
    expect(gate.gain.linearRampToValueAtTime).not.toHaveBeenCalled();
    const context = synth.getAudioContext();
    const previousTime = context.currentTime;
    context.currentTime = 2;
    vi.spyOn(performance, "now").mockReturnValue(100);
    first.noteOn();
    expect(first.source.start).toHaveBeenCalledWith(2.005);
    expect(gate.gain.setValueAtTime).toHaveBeenCalledWith(0, 2);
    expect(gate.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 2.005);
    const second = synth.makeHex(null, 100, 1, 0, 12, null, null, 61, 96, 0, 1);
    second.noteOn();
    expect(second.source.start).toHaveBeenCalledWith(2.005);
    vi.mocked(performance.now).mockRestore();
    expect(gate.gain.linearRampToValueAtTime).toHaveBeenCalledOnce();
    synth.allSoundOff();
    context.currentTime = previousTime;
  });

  it("recovers a cue allocated before sample preparation without replaying healthy outputs", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    const makeHex = vi.spyOn(synth, "makeHex");
    const healthy = { noteOn: vi.fn(), noteOff: vi.fn() };
    const voice = create_composite_synth([synth, { makeHex: () => healthy }])
      .makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    voice.noteOn();
    expect(makeHex.mock.results[0].value.source).toBeUndefined();
    expect(voice.needsRetainedVoiceRecovery()).toBe(true);
    await synth.prepare();
    voice.recoverRetainedVoice({ expression: { pressure: 0, timbre: 0.5 } });
    const repaired = makeHex.mock.results[1].value;
    expect(repaired.source.start).toHaveBeenCalledOnce();
    expect(voice.needsRetainedVoiceRecovery()).toBe(false);
    expect(healthy.noteOn).toHaveBeenCalledOnce();
    expect(healthy.noteOff).not.toHaveBeenCalled();
  });

  it("uses decoded buffers when an already allocated voice finally attacks", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    await synth.prepare();
    hex.noteOn();
    expect(hex.source.start).toHaveBeenCalledOnce();
    expect(hex.needsRetainedVoiceRecovery()).toBe(false);
  });

  it("builds no filter node for instruments without a filter", async () => {
    const synth = await create_sample_synth("rhodes", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();
    expect(hex.filterNode).toBeNull();
    expect(hex.patchGate).toBeTruthy();
    expect(() => hex.modwheel(127)).not.toThrow();
  });

  it("applies CC1 to the active voice filter on filter-capable instruments", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();

    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();
    const initialFrequency = hex.filterNode.frequency.value;

    hex.modwheel(127);

    expect(hex.filterNode.frequency.setTargetAtTime).toHaveBeenCalledTimes(1);
    expect(hex.filterNode.frequency.setTargetAtTime.mock.calls[0][0]).toBeGreaterThan(
      initialFrequency,
    );
  });

  it("keeps MIDI aftertouch automation separate from the sample attack envelope", async () => {
    const synth = await create_sample_synth("rhodes", 440, 0, [0, 100, 200]);
    await synth.prepare();

    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();
    hex.aftertouch(96, 96 << 7);
    hex.aftertouch(112, 112 << 7);

    if (hex.sampleAttack > 0) {
      expect(hex.envelopeNode.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
        1,
        hex.attackTime + hex.sampleAttack,
      );
    } else {
      expect(hex.envelopeNode.gain.setValueAtTime).toHaveBeenCalledWith(1, hex.attackTime);
      expect(hex.envelopeNode.gain.linearRampToValueAtTime).not.toHaveBeenCalled();
    }
    expect(hex.envelopeNode.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(hex.gainNode.gain.setTargetAtTime).toHaveBeenCalledTimes(2);
  });

  it("starts release at the current aftertouch level and ignores later pressure changes", async () => {
    const synth = await create_sample_synth("rhodes", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const context = synth.getAudioContext();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();

    hex.aftertouch(127);
    context.currentTime += 0.01;
    const firstPressureState = { ...hex.expressionGainState };
    const firstPressureElapsed = Math.max(0, context.currentTime - firstPressureState.startTime);
    const expectedBetweenPressures = firstPressureState.target +
      (firstPressureState.from - firstPressureState.target) *
        Math.exp(-firstPressureElapsed / firstPressureState.timeConstant);
    hex.aftertouch(32);
    expect(hex.gainNode.gain.setValueAtTime).toHaveBeenLastCalledWith(
      expectedBetweenPressures,
      context.currentTime,
    );

    context.currentTime += 0.02;
    const releaseStart = context.currentTime;
    const pressureState = { ...hex.expressionGainState };
    const elapsed = Math.max(0, releaseStart - pressureState.startTime);
    const expectedReleaseStart = pressureState.target +
      (pressureState.from - pressureState.target) * Math.exp(-elapsed / pressureState.timeConstant);

    hex.noteOff(0);

    expect(hex.gainNode.gain.cancelScheduledValues).toHaveBeenLastCalledWith(releaseStart);
    expect(hex.gainNode.gain.setValueAtTime).toHaveBeenLastCalledWith(
      expectedReleaseStart,
      releaseStart,
    );
    expect(hex.expressionGainState.from).toBe(expectedReleaseStart);
    expect(hex.expressionGainState.target).toBe(expectedReleaseStart);
    const pressureEventsAtRelease = hex.gainNode.gain.setTargetAtTime.mock.calls.length;
    hex.aftertouch(0);
    expect(hex.gainNode.gain.setTargetAtTime).toHaveBeenCalledTimes(pressureEventsAtRelease);
    expect(hex.patchGate.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      0,
      releaseStart + hex.sampleRelease,
    );

    synth.allSoundOff();
  });

  it("applies one zone-wide CC1 dispatch to every active sample voice", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();

    const first = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    const second = synth.makeHex(null, 100, 0, 0, 12, null, null, 61, 96, 0, 1);
    first.noteOn();
    second.noteOn();

    synth.applyZoneModwheel(100);

    expect(first.filterNode.frequency.setTargetAtTime).toHaveBeenCalledOnce();
    expect(second.filterNode.frequency.setTargetAtTime).toHaveBeenCalledOnce();
  });

  it("cancels a superseded patch attack before onset and fades a sounding one to zero", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const context = synth.getAudioContext();
    const controller = new AbortController();
    const voice = () => synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1,
      { patchAttack: true, patchSignal: controller.signal });
    const immediate = voice();
    immediate.noteOn();
    expect(immediate.attackTime).toBe(context.currentTime);
    const first = voice();
    first.noteOn(performance.now() + 5);
    expect(first.patchGate.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, first.attackTime + 0.001);
    controller.abort();
    expect(first.source.stop).toHaveBeenCalledExactlyOnceWith(context.currentTime);
    const latest = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    latest.noteOn();
    const previous = context.currentTime;
    context.currentTime = latest.attackTime + 0.1;
    latest.noteOff(0, undefined, 5);
    expect(latest.patchGate.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, context.currentTime + 0.005);
    expect(latest.source.stop).toHaveBeenCalledWith(context.currentTime + 0.005);
    context.currentTime = previous;
  });

  it("hard-stops a sample release tail when PANIC calls allSoundOff", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();

    const context = synth.getAudioContext();
    const previous = context.currentTime;
    context.currentTime = hex.attackTime + 0.1;
    hex.noteOff(0);
    expect(hex.source.stop.mock.calls[0][0]).toBeCloseTo(context.currentTime + 0.01, 12);

    synth.allSoundOff();

    expect(hex.source.stop).toHaveBeenLastCalledWith(context.currentTime);
    expect(hex.gainNode.gain.cancelScheduledValues).toHaveBeenLastCalledWith(context.currentTime);
    expect(hex.gainNode.gain.setValueAtTime).toHaveBeenLastCalledWith(0, context.currentTime);
    context.currentTime = previous;
  });

  it("uses the configured release as a full linear fade for ten rapid same-note retriggers", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const context = synth.getAudioContext();
    const voices = [];
    const releaseEnds = [];

    for (let index = 0; index < 10; index++) {
      context.currentTime = index * 0.02;
      const voice = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
      voice.sampleRelease = 0.5;
      voice.noteOn();
      context.currentTime += 0.005;
      releaseEnds.push(context.currentTime + voice.sampleRelease);
      voice.noteOff(0);
      voices.push(voice);
    }

    expect(voices).toHaveLength(10);
    for (const [index, voice] of voices.entries()) {
      const releaseEnd = releaseEnds[index];
      expect(voice.source.start).toHaveBeenCalledOnce();
      expect(voice.patchGate.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, releaseEnd);
      expect(voice.gainNode.gain.exponentialRampToValueAtTime).not.toHaveBeenCalled();
      expect(voice.source.stop).toHaveBeenCalledWith(releaseEnd);
    }

    synth.allSoundOff();
  });

  it("treats a configured zero release as immediate silence", async () => {
    const synth = await create_sample_synth("hammond", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const voice = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    voice.sampleRelease = 0;
    voice.noteOn();
    const context = synth.getAudioContext();
    context.currentTime = voice.attackTime + 0.01;

    voice.noteOff(0);

    expect(voice.patchGate.gain.setValueAtTime).toHaveBeenLastCalledWith(0, context.currentTime);
    expect(voice.source.stop).toHaveBeenCalledWith(context.currentTime);
    expect(voice.patchGate.gain.linearRampToValueAtTime).not.toHaveBeenCalled();
    expect(voice.gainNode.gain.exponentialRampToValueAtTime).not.toHaveBeenCalled();
    synth.allSoundOff();
  });

  it("pitch-tracks the Reed filter around its unchanged 400 Hz reference", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 400, 0, [0, 100, 200]);
    await synth.prepare();
    const referenceVoice = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    const octaveVoice = synth.makeHex(null, 1200, 0, 0, 12, null, null, 72, 96, 0, 1);
    referenceVoice.noteOn();
    octaveVoice.noteOn();

    synth.applyZoneModwheel(64);

    const referenceCutoff = referenceVoice.filterNode.frequency.setTargetAtTime.mock.calls[0][0];
    const octaveCutoff = octaveVoice.filterNode.frequency.setTargetAtTime.mock.calls[0][0];
    expect(referenceCutoff).toBeCloseTo(2200, 8);
    expect(octaveCutoff).toBeCloseTo(4400, 8);
  });

  it.each([
    ["WMRI3LST", 1],
    ["WMRI5LST", 1],
    ["WMRI7LST", 1],
    ["WMRI11LST", 1],
    ["WMRI13LST", 1],
    ["hammond", 1],
    ["sruti", 0.33],
  ])(
    "applies %s pitch tracking without changing its 400 Hz wheel curve",
    async (fileName, tracking) => {
      const synth = await create_sample_synth(fileName, 400, 0, [0, 100, 200]);
      await synth.prepare();
      const referenceVoice = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
      const octaveVoice = synth.makeHex(null, 1200, 0, 0, 12, null, null, 72, 96, 0, 1);
      referenceVoice.noteOn();
      octaveVoice.noteOn();

      synth.applyZoneModwheel(64);

      const referenceCutoff = referenceVoice.filterNode.frequency.setTargetAtTime.mock.calls[0][0];
      const octaveCutoff = octaveVoice.filterNode.frequency.setTargetAtTime.mock.calls[0][0];
      expect(octaveCutoff / referenceCutoff).toBeCloseTo(2 ** tracking, 8);
    },
  );

  it.each(instruments[0].instruments)("softens only the upper filter endpoint of $fileName", async instrument => {
    const synth = await create_sample_synth(instrument.fileName, 400, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();
    hex.cc74(0); hex.cc74(64); hex.cc74(127);
    const targets = hex.filterNode.frequency.setTargetAtTime.mock.calls.map(call => call[0]);
    expect(targets[0]).toBeCloseTo(instrument.filter_low, 8);
    expect(targets[1]).toBeCloseTo(instrument.filter_mid, 8);
    const topScale = ["WMRI7LST", "WMRI11LST"].includes(instrument.fileName) ? .65 : .75;
    expect(targets[2]).toBeCloseTo(instrument.filter_high * topScale, 8);
  });

  it("distributes the Hammond wheel across its audible harmonic range", async () => {
    const synth = await create_sample_synth("hammond", 400, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();

    expect(hex.filterNode.frequency.value).toBeCloseTo(1000, 8);
    hex.cc74(64);
    hex.cc74(127);

    expect(hex.filterNode.frequency.setTargetAtTime.mock.calls[0][0]).toBeCloseTo(2400, 8);
    expect(hex.filterNode.frequency.setTargetAtTime.mock.calls[1][0]).toBeCloseTo(4500, 8);
  });

  it("keeps the Srutibox wheel top while using a brighter minimum", async () => {
    const synth = await create_sample_synth("sruti", 400, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();

    expect(hex.filterNode.frequency.value).toBeCloseTo(2000, 8);
    hex.cc74(64);
    hex.cc74(127);

    expect(hex.filterNode.frequency.setTargetAtTime.mock.calls[0][0]).toBeCloseTo(3600, 8);
    expect(hex.filterNode.frequency.setTargetAtTime.mock.calls[1][0]).toBeCloseTo(10000, 8);
  });

  it("updates the Reed cutoff when a held voice is retuned", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 400, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();
    hex.cc74(64);
    hex.filterNode.frequency.setTargetAtTime.mockClear();

    hex.retune(1200);

    expect(hex.filterNode.frequency.setTargetAtTime).toHaveBeenCalledOnce();
    expect(hex.filterNode.frequency.setTargetAtTime.mock.calls[0][0]).toBeCloseTo(4400, 8);
    expect(hex.filterNode.frequency.setTargetAtTime.mock.calls[0][2]).toBe(0.005);
  });

  it("corrects each sample by its measured tuning", async () => {
    const cello = instruments.flatMap(group => group.instruments).find(sound => sound.fileName === "cello-viola");
    expect(sampleLayoutFor(cello).frequencies[0]).toBeCloseTo(110 * 2 ** (cello.tuning[0] / 1200), 9);
    // fundamental 110 Hz: the 110 Hz sample, which sounds 12.9 cents flat, plays that much faster.
    const synth = await create_sample_synth("cello-viola", 110, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 45, 96, 0, 1);
    hex.noteOn();
    expect(hex.source.playbackRate.value).toBeCloseTo(2 ** (-cello.tuning[0] / 1200), 9);
  });

  it.each([100, -100])("starts a pre-bent sample at %s cents without a pitch ramp", async (bendCents) => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.retune(bendCents, true);
    expect(hex.cents).toBe(bendCents);
    hex.noteOn();
    expect(hex.source.playbackRate.value).toBeCloseTo(2 ** (bendCents / 1200), 8);
    expect(hex.source.playbackRate.setTargetAtTime).not.toHaveBeenCalled();
    expect(hex.source.start).toHaveBeenCalledOnce();
  });

  it("retunes the active voice playback rate for standard wheel bend", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();

    const hex = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1);
    hex.noteOn();

    hex.standardWheelRetune(700);

    expect(hex.source.playbackRate.setValueAtTime).toHaveBeenCalledTimes(1);
    expect(hex.source.playbackRate.setValueAtTime.mock.calls[0][0]).toBeGreaterThan(1);
  });

  it("uses the unshifted cue layer so absolute live retune matches retrigger", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();
    const sourceCents = 550;
    const targetCents = sourceCents + 147;
    const sourceOptions = { playbackSourceCents: sourceCents };

    const held = synth.makeHex(
      null,
      sourceCents,
      0,
      0,
      12,
      null,
      null,
      60,
      96,
      0,
      1,
      sourceOptions,
    );
    held.noteOn();
    held.sequenceRetune(targetCents);
    const heldRate = held.source.playbackRate.setTargetAtTime.mock.calls.at(-1)[0];

    const retriggered = synth.makeHex(
      null,
      targetCents,
      0,
      0,
      12,
      null,
      null,
      60,
      96,
      0,
      1,
      sourceOptions,
    );
    retriggered.noteOn();

    expect(held.sampleFreq).toBe(440);
    expect(retriggered.sampleFreq).toBe(440);
    expect(retriggered.source.playbackRate.value).toBeCloseTo(heldRate, 12);
  });

  it("wakes a suspended audio context without rebuilding decoded buffers", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();

    const stateBefore = globalThis.window.AudioContext.prototype;
    void stateBefore;

    const context = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1).audioContext;
    context.state = "suspended";

    await synth.ensureAwake();

    expect(context.resume).toHaveBeenCalledTimes(1);
    expect(context.state).toBe("running");
  });

  it("creates a non-zero keepalive signal so the context stays active while idle", async () => {
    const synth = await create_sample_synth("WMRIByzantineST", 440, 0, [0, 100, 200]);
    await synth.prepare();

    const context = synth.makeHex(null, 0, 0, 0, 12, null, null, 60, 96, 0, 1).audioContext;
    expect(context.createdGains.some((node) => node.gain.value === 0.000001)).toBe(true);
    expect(context.createdConstantSources.some((node) => node.offset.value === 1)).toBe(true);
  });
});
