import { describe, expect, it, vi } from "vitest";
import { WebMidi } from "webmidi";
import { applyMpePitchBend, applyTimbreCC74, getControllerState, passthroughCC, passthroughChannelPressure,
  passthroughPitchBend } from "./keys-expression-runtime.js";
import { routeLumatoneTimbre } from "./lumatone-timbre.js";

describe("MPE pitch bend direction", () => {
  it.each(["scale", "hex_layout"])("bends up for values above centre in %s mode", target => {
    const keys = { controller: { id: "exquis" },
      inputRuntime: { target, mpeInput: true, bendRange: "1200." },
      _normalizePitchBend14: value => value, _mpeInputBendByChannel: new Map() };
    const hex = { cents: 6000, _baseCents: 6000, retune: vi.fn() };
    const entry = { hex, baseCents: 6000 };
    applyMpePitchBend.call(keys, entry, 2, 12288);
    expect(hex.retune).toHaveBeenLastCalledWith(6600, true);
    applyMpePitchBend.call(keys, entry, 2, 4096);
    expect(hex.retune).toHaveBeenLastCalledWith(5400, true);
    applyMpePitchBend.call(keys, entry, 2, 8192);
    expect(hex.retune).toHaveBeenLastCalledWith(6000, true);
  });
});

describe("input/keys-expression-runtime timbre routing", () => {
  it("shapes only Exquis Y around the live brightness fader without a reattack", () => {
    const hex = { release: false, polyTimbre: vi.fn(), noteOn: vi.fn() };
    const keys = { controller: { id: "exquis" }, inputRuntime: { mpeInput: true },
      exquisExpressionYCenter: 0.2 };
    applyTimbreCC74.call(keys, hex, 64);
    expect(hex.polyTimbre).toHaveBeenLastCalledWith(expect.closeTo(25.4));
    expect(hex._exquisRawCC74).toBe(64);
    keys.exquisExpressionYCenter = 0.8;
    applyTimbreCC74.call(keys, hex, hex._exquisRawCC74);
    expect(hex.polyTimbre).toHaveBeenLastCalledWith(expect.closeTo(101.6));
    expect(hex.noteOn).not.toHaveBeenCalled();
  });
  it("routes MPE-input CC74 through polyTimbre instead of generic cc74", () => {
    const polyTimbre = vi.fn();
    const cc74 = vi.fn();
    const hex = {
      release: false,
      polyTimbre,
      cc74,
    };

    applyTimbreCC74.call({ inputRuntime: { mpeInput: true } }, hex, 91, 12000);

    expect(hex._lastCC74).toBe(91);
    expect(hex._lastCC7414).toBe(12000);
    expect(polyTimbre).toHaveBeenCalledWith(91, 12000);
    expect(cc74).not.toHaveBeenCalled();
  });

  it("reverses Haken Expression Y for both 7-bit and 14-bit MPE+ values", () => {
    const polyTimbre = vi.fn();
    const hex = { release: false, polyTimbre };
    const keys = { controller: { id: "hakenaudio" }, inputRuntime: { mpeInput: true, hakenReverseY: true } };

    applyTimbreCC74.call(keys, hex, 20, 2560);

    expect(hex._lastCC74).toBe(107);
    expect(hex._lastCC7414).toBe(13696);
    expect(polyTimbre).toHaveBeenCalledWith(107, 13696);
  });

  it("keeps non-MPE CC74 on the generic cc74 path", () => {
    const polyTimbre = vi.fn();
    const cc74 = vi.fn();
    const hex = {
      release: false,
      polyTimbre,
      cc74,
    };

    applyTimbreCC74.call({ inputRuntime: { mpeInput: false } }, hex, 72);

    expect(hex._lastCC74).toBe(72);
    expect(hex._lastCC7414).toBeNull();
    expect(polyTimbre).not.toHaveBeenCalled();
    expect(cc74).toHaveBeenCalledWith(72);
  });
});

describe("input/keys-expression-runtime Eagan Matrix routing", () => {
  it("follows Lumatone pedal pickup without sending waiting values to Eagan", () => {
    const output = { sendControlChange: vi.fn() };
    const spy = vi.spyOn(WebMidi, "getOutputById").mockReturnValue(output);
    const runtime = {
      controller: { id: "lumatone" },
      settings: {
        midiin_device: "lumatone",
        lumatone_foot_timbre: true,
        output_mpe: true,
        mpe_device: "eagan",
        mpe_eagan_modwheel_brightness: true,
      },
      _controllerCCValues: new Map(),
    };
    for (const [cc, value] of [
      [1, 80],
      [4, 10],
      [4, 81],
    ]) {
      const mapped = routeLumatoneTimbre(runtime, cc, value);
      if (mapped != null) passthroughCC.call(runtime, mapped, value);
    }
    expect(output.sendControlChange.mock.calls).toEqual([
      [13, 80, { channels: 1 }],
      [83, 80, { channels: 1 }],
      [13, 81, { channels: 1 }],
      [83, 81, { channels: 1 }],
    ]);
    spy.mockRestore();
  });
  it("maps incoming CC1 to Brightness CC13 and Tilt EQ CC83 on the MPE manager channel", () => {
    const mpeOutput = { sendControlChange: vi.fn() };
    const getOutputSpy = vi.spyOn(WebMidi, "getOutputById").mockReturnValue(mpeOutput);

    passthroughCC.call(
      {
        midiout_data: null,
        settings: {
          output_mpe: true,
          mpe_device: "mpe-output",
          midiin_mpe_manager_ch: "16",
          mpe_eagan_modwheel_brightness: true,
        },
      },
      1,
      91,
    );

    expect(mpeOutput.sendControlChange).not.toHaveBeenCalledWith(1, 91, { channels: 16 });
    expect(mpeOutput.sendControlChange).toHaveBeenCalledWith(13, 91, { channels: 16 });
    expect(mpeOutput.sendControlChange).toHaveBeenCalledWith(83, 91, { channels: 16 });
    expect(sessionStorage.getItem("mpe_eagan_brightness")).toBe("91");
    expect(sessionStorage.getItem("mpe_eagan_tilt_eq")).toBe("91");

    getOutputSpy.mockRestore();
  });
});

describe("input/keys-expression-runtime controller state", () => {
  it("reuses the forwarded CC values until a CC changes", async () => {
    const { getControllerState } = await import("./keys-expression-runtime.js");
    const runtime = {
      controller: { id: "generic" },
      settings: {},
      inputRuntime: {},
      _controllerCCValues: new Map([[1, 40]]),
      _channelPressureValue: 0,
      _wheelValue14: 8192,
    };
    const first = getControllerState.call(runtime);
    expect(first.ccValues).toEqual({ 1: 40 });
    expect(getControllerState.call(runtime).ccValues).toBe(first.ccValues);
    expect(Object.isFrozen(first.ccValues)).toBe(true);
    runtime._controllerCCValues.set(1, 90);
    runtime._controllerCCVersion = 1;
    expect(getControllerState.call(runtime).ccValues).toEqual({ 1: 90 });
    runtime._controllerCCValues = new Map([[11, 5]]);
    expect(getControllerState.call(runtime).ccValues).toEqual({ 11: 5 });
  });
});

describe("MPE output manager forwarding", () => {
  it.each([["1", 1], ["16", 16], ["-1", null]])("forwards zone-wide messages to manager %s", (manager, channel) => {
    const out = { sendControlChange: vi.fn(), sendChannelAftertouch: vi.fn(), sendPitchBend: vi.fn() };
    const spy = vi.spyOn(WebMidi, "getOutputById").mockReturnValue(out);
    const keys = { controller: null, inputRuntime: { mpeInput: false },
      settings: { output_mpe: true, mpe_device: "mpe", midi_device: "OFF", midiin_mpe_manager_ch: manager } };
    passthroughCC.call(keys, 11, 90);
    passthroughChannelPressure.call(keys, 70);
    passthroughPitchBend.call(keys, 12288);
    const sent = [...out.sendControlChange.mock.calls, ...out.sendChannelAftertouch.mock.calls];
    if (channel == null) expect(sent).toEqual([]);
    else expect(sent.map(call => call.at(-1).channels)).toEqual([channel, channel]);
    // The pitch wheel bends MPE notes on their member channels, not the manager.
    expect(out.sendPitchBend).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("controller-state replay follows the live wheel owner", () => {
  const state = (inputRuntime) => getControllerState.call({
    inputRuntime, settings: {}, controller: null, _controllerCCValues: new Map(),
    _wheelValue14: 12288, _audibleWheelValue14: 12288 });
  it("replays the standard wheel as raw bend, not for MTS with an interval wheel", () => {
    expect(state({ wheelUsesInterval: false })).toMatchObject({ pitchBend14: 12288, mtsRawWheel: true });
    expect(state({ wheelUsesInterval: true })).toMatchObject({ pitchBend14: 12288, mtsRawWheel: false });
  });
  it("replays no raw bend for Most Recent Note or per-channel bends", () => {
    expect(state({ wheelToRecent: true }).pitchBend14).toBeUndefined();
    expect(state({ mpeInput: true }).pitchBend14).toBeUndefined();
  });
});
