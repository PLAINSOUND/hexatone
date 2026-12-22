// Construction identity must track pitch/connection changes, not live controls.
import { describe, expect, it } from "vitest";
import {
  monoOutputConfig,
  sampleOutputConfig,
  oscOutputConfig,
  mpeOutputConfig,
  mtsOutputConfig,
  fluidSynthOutputConfig,
} from "./output-config.js";
import { createOutputPortIdentity } from "./output-port-identity.js";

const settings = { fundamental: 440, instrument: "A", midiin_anchor_note: 60 };
const tuning = {
  referenceDegree: 1,
  centerDegree: 0,
  scale: ["3/2", "2/1"],
  equivSteps: 2,
  equivInterval: 1200,
};

describe("output construction plans", () => {
  it("retains internal FluidSynth and MPE identities when only the input anchor changes", () => {
    const output = {};
    const identity = createOutputPortIdentity();
    const changed = { ...settings, midiin_anchor_note: 31, midiin_anchor_channel: 4 };
    expect(fluidSynthOutputConfig(changed, tuning, output, identity).key)
      .toBe(fluidSynthOutputConfig(settings, tuning, output, identity).key);
    expect(mpeOutputConfig(changed, tuning, output, identity).key)
      .toBe(mpeOutputConfig(settings, tuning, output, identity).key);
    const realtime = { output, transportMode: "single_note_realtime", allocationMode: "mts1" };
    expect(mtsOutputConfig(changed, tuning, realtime, identity, null).key)
      .toBe(mtsOutputConfig(settings, tuning, realtime, identity, null).key);
    expect(fluidSynthOutputConfig({ ...changed, fundamental: 432 },
      { ...tuning, fundamental: 432 }, output, identity).key)
      .not.toBe(fluidSynthOutputConfig(settings, tuning, output, identity).key);
  });
  it("uses the sample constructor arguments as its identity", () => {
    const plan = sampleOutputConfig(settings, tuning);
    expect(JSON.parse(plan.key)).toEqual(plan.args);
    expect(sampleOutputConfig({ ...settings, instrument: "B" }, tuning).key).not.toBe(plan.key);
    expect(sampleOutputConfig(settings, { ...tuning, referenceDegree: 0 }).key).not.toBe(plan.key);
  });

  it("keeps mono live controls out of identity and normalises defaults", () => {
    const port = {},
      id = createOutputPortIdentity();
    const plan = monoOutputConfig(settings, tuning, port, id);
    const live = monoOutputConfig(
      {
        ...settings,
        mono_channel: 0,
        mono_bend_range: 2,
        midi_velocity: 72,
        mono_portamento: true,
        mono_portamento_time: 25,
        mono_expression_y_cc: 1,
      },
      tuning,
      port,
      id,
    );
    expect(live.key).toBe(plan.key);
    expect(live.args).toMatchObject({ portamento: true, time: 25, expressionYCc: 1 });
    expect(plan.args.referenceCents).toBeCloseTo(701.955, 3);
    expect(monoOutputConfig({ ...settings, mono_bend_range: 12 }, tuning, port, id).key).not.toBe(
      plan.key,
    );
    expect(monoOutputConfig(settings, tuning, {}, id).key).not.toBe(plan.key);
    expect(monoOutputConfig(settings, { ...tuning, referenceDegree: 0 }, port, id).key).not.toBe(
      plan.key,
    );
  });

  it("constructs OSC with current controls without changing connection/pitch identity", () => {
    const plan = oscOutputConfig(settings, tuning);
    const controls = {
      volumes: [1, 0, 0, 1],
      releaseEnvelope: 0.5,
      releaseTime: 0.1,
      rasterOnly: true,
      retrigger: false,
    };
    expect(plan.args(controls)).toEqual([
      "wss://127.0.0.1:8090",
      ["pluck", "string", "formant", "tone", "reed"],
      controls.volumes,
      0.5,
      0.1,
      true,
      440,
      1,
      tuning.scale,
      1,
      { retriggerBuzzFormant: false },
    ]);
    expect(oscOutputConfig({ ...settings, osc_releaseEnvelope: 1 }, tuning).key).toBe(plan.key);
    expect(oscOutputConfig({ ...settings, osc_bridge_url: "ws://other" }, tuning).key).not.toBe(
      plan.key,
    );
    expect(oscOutputConfig({ ...settings, osc_local: true }, tuning).key).not.toBe(plan.key);
    expect(oscOutputConfig(settings, { ...tuning, scale: ["2/1"] }).key).toBe(plan.key);
    expect(oscOutputConfig({ ...settings, fundamental: 432 }, tuning).key).toBe(plan.key);
  });

  it("preserves MPE argument order and sends the MIDI tab's own values", () => {
    const port = {},
      id = createOutputPortIdentity();
    const config = {
      ...settings,
      midiin_controller_override: "hakenaudio", // an input never configures the output
      midiin_mpe_manager_ch: "1",
      mpe_lo_ch: 2,
      mpe_hi_ch: 9,
      mpe_mode: "standard",
      mpe_pitchbend_range: 24,
    };
    const plan = mpeOutputConfig(config, tuning, port, id);
    expect(plan.args).toEqual([
      port, "1", 2, 9, 440, 1, 0, 60, tuning.scale, "standard", 24, 2, 2, 1200,
      undefined, undefined, false, false,
    ]);
    // Live expression flags do not rebuild the engine; pitch settings do.
    expect(mpeOutputConfig({ ...config, mpe_plus_output: true, mpe_auto_generate_yz: true },
      tuning, port, id).key).toBe(plan.key);
    expect(mpeOutputConfig({ ...config, mpe_pitchbend_range: 12 }, tuning, port, id).key).not.toBe(plan.key);
    expect(mpeOutputConfig(config, tuning, {}, id).key).not.toBe(plan.key);
    expect(mpeOutputConfig(config, { ...tuning, equivSteps: 3 }, port, id).key).not.toBe(plan.key);
  });

  it("plays the MPE zone the MIDI tab shows after the manager channel changes", () => {
    const port = {}, id = createOutputPortIdentity();
    // Members 2–16 saved under manager 1, then manager 16: 16 is no longer a member.
    const moved = mpeOutputConfig({ ...settings, midiin_mpe_manager_ch: "16", mpe_lo_ch: 2, mpe_hi_ch: 16 },
      tuning, port, id);
    expect(moved.args.slice(1, 4)).toEqual(["16", 2, 8]);
    const none = mpeOutputConfig({ ...settings, midiin_mpe_manager_ch: "-1", mpe_lo_ch: 1, mpe_hi_ch: 16 },
      tuning, port, id);
    expect(none.args.slice(1, 4)).toEqual(["-1", 1, 16]);
  });

  it("keys MTS by effective mode and tuning, excluding dynamic callbacks", () => {
    const port = {},
      id = createOutputPortIdentity();
    const mode = {
      output: port,
      transportMode: "bulk_dynamic_map",
      anchorNote: 64,
      pitchBendRange: 2,
    };
    const runtime = {
      fundamental: 440,
      scale: tuning.scale,
      degree0toRefAsArray: [3, 2],
      equivInterval: 1200,
      name: "A",
    };
    const callback = () => ({ mapNumber: 2 });
    const plan = mtsOutputConfig(settings, runtime, mode, id, callback);
    expect(plan.args.outputMode).toMatchObject({ anchorNote: 64, midiMapping: "MTS_BULK" });
    expect(plan.args.getDynamicBulkConfig).toBe(callback);
    expect(
      mtsOutputConfig({ ...settings, midiin_anchor_note: 70 }, runtime, mode, id, () => ({})).key,
    ).toBe(plan.key);
    expect(
      mtsOutputConfig(settings, { ...runtime, fundamental: 441 }, mode, id, callback).key,
    ).not.toBe(plan.key);
    expect(
      mtsOutputConfig(settings, runtime, { ...mode, pitchBendRange: 12 }, id, callback).key,
    ).not.toBe(plan.key);
    expect(mtsOutputConfig(settings, runtime, { ...mode, anchorNote: 65 }, id, callback).key)
      .not.toBe(plan.key);
    expect(mtsOutputConfig(settings, runtime, { ...mode, output: {} }, id, callback).key).not.toBe(
      plan.key,
    );
    const single = mtsOutputConfig(
      settings,
      runtime,
      { ...mode, transportMode: "single", allocationMode: "mts2" },
      id,
      callback,
    );
    expect(single.args.outputMode).toMatchObject({ anchorNote: 60, midiMapping: "MTS2" });
    expect(single.args.getDynamicBulkConfig).toBeNull();
  });

  it("builds internal FluidSynth independently of external MTS configuration", () => {
    const output = { id: "internal-fluid" };
    const runtime = {
      fundamental: 440,
      scale: tuning.scale,
      degree0toRefAsArray: [1, 1],
      equivInterval: 1200,
      name: "A",
    };
    const plan = fluidSynthOutputConfig(settings, runtime, output, createOutputPortIdentity());
    expect(plan.args.outputMode).toMatchObject({
      output,
      velocity: 72,
    });
    expect(plan.args.outputMode).not.toHaveProperty("midiMapping");
    expect(plan.args).not.toHaveProperty("legacyInput");
    expect(plan.args.tuningContext.scale).toBe(tuning.scale);
    expect(plan.args.outputMode.pitchBendRange).toBe(48);
    const continuum = fluidSynthOutputConfig({ ...settings, midiin_scale_bend_range: 96 },
      runtime, output, createOutputPortIdentity());
    expect(continuum.args.outputMode.pitchBendRange).toBe(96);
    expect(continuum.key).not.toBe(plan.key);
    const identity = createOutputPortIdentity();
    const before = fluidSynthOutputConfig(settings, runtime, output, identity);
    const narrow = fluidSynthOutputConfig({ ...settings, midiin_scale_bend_range: 1, midiin_bend_range: "4800." },
      runtime, output, identity);
    expect(narrow.key).toBe(before.key);
    const wide = fluidSynthOutputConfig({ ...settings, midiin_scale_bend_range: 1, midiin_bend_range: "-7200." },
      runtime, output, identity);
    expect(wide.args.outputMode.pitchBendRange).toBe(72);
    const reloaded = fluidSynthOutputConfig({ ...settings, fluidsynth_runtime_revision: 1 },
      runtime, output, identity);
    expect(reloaded.key).toBe(before.key);
    expect(reloaded.args.outputMode.output).toBe(output);
  });
});
