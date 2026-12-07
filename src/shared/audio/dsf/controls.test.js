import { expect, it } from "vitest";
import { DSF_DEFAULTS, dsfControlsFromSettings, normalizeDsfControls } from "./controls.js";
import { REGISTRY_BY_KEY } from "../../persistence/settings-registry.js";
it("uses the requested DSF preset consistently in the engine and saved settings", () => {
  expect(DSF_DEFAULTS).toEqual({ volume: 0.25, partials: 1024, timbre: 0.25, timbreTiltFrequency: 1000, timbreTiltAmount: 0, timbreLag: 0, releaseAmount: 0, releaseSpeed: 8, releaseDuration: 180,
    volumeEnvelope: true, timbreEnvelope: true,
    timbrePeakOffset: -0.5, timbreAttack: 750, timbreDecay: 5000, timbreSustainOffset: -0.75, timbreRelease: 2,
    attack: 12, decay: 1500, sustain: 1.5, release: 120, velocity: true, velocityToVolume: .5, velocityToTimbre: .5, velocityToAttack: .5, releaseVelocity: true, releaseVelocityToRelease: .5, pressureToVolume: .5, pressureToVolumeCurve: .5, pressureToTimbre: .5, expressionY: .5, iso226: 0, expressionMode: "envelopes", bypassEnvelopesAndVelocity: false, generateYZ: false });
  expect(normalizeDsfControls()).toEqual(DSF_DEFAULTS);
  expect(dsfControlsFromSettings()).toEqual(DSF_DEFAULTS);
  expect(REGISTRY_BY_KEY.output_dsf.default).toBe(true);
  for (const [key, value] of Object.entries(DSF_DEFAULTS))
    expect(REGISTRY_BY_KEY[`dsf_${key}`].default).toBe(value);
});
it("bounds the Timbre Tilt frequency and bipolar amount", () => {
  expect(normalizeDsfControls({ timbreTiltFrequency: 1, timbreTiltAmount: -1 }))
    .toMatchObject({ timbreTiltFrequency: 20, timbreTiltAmount: -0.5 });
  expect(normalizeDsfControls({ timbreTiltFrequency: 30000, timbreTiltAmount: 1 }))
    .toMatchObject({ timbreTiltFrequency: 20000, timbreTiltAmount: 0.5 });
  expect(dsfControlsFromSettings({ dsf_timbreTiltFrequency: 432, dsf_timbreTiltAmount: -0.25 }))
    .toMatchObject({ timbreTiltFrequency: 432, timbreTiltAmount: -0.25 });
});
it("preserves saved zero times and disabled response options", () => {
  expect(dsfControlsFromSettings({ dsf_attack: 0, dsf_release: 0, dsf_velocity: false,
    dsf_pressureToVolume: false, dsf_pressureToTimbre: false, dsf_expressionY: false, dsf_iso226: false })).toMatchObject({
    attack: 0, release: 0, velocity: false, pressureToVolume: 0, pressureToTimbre: .5, expressionY: 0, iso226: 0,
  });
});
it("normalizes the functional expression modes and migrates the legacy bypass flag", () => {
  expect(normalizeDsfControls()).toMatchObject({ expressionMode: "envelopes", bypassEnvelopesAndVelocity: false });
  expect(normalizeDsfControls({ expressionMode: "bypass" }))
    .toMatchObject({ expressionMode: "bypass", bypassEnvelopesAndVelocity: true });
  expect(normalizeDsfControls({ bypassEnvelopesAndVelocity: true }))
    .toMatchObject({ expressionMode: "bypass", bypassEnvelopesAndVelocity: true });
  expect(normalizeDsfControls({ expressionMode: "envelopes", bypassEnvelopesAndVelocity: true }))
    .toMatchObject({ expressionMode: "envelopes", bypassEnvelopesAndVelocity: false });
  expect(normalizeDsfControls({ expressionMode: "handoff" }))
    .toMatchObject({ expressionMode: "handoff", bypassEnvelopesAndVelocity: false });
});
it("keeps the Pressure mode curve centered on a linear response and bounds it", () => {
  expect(normalizeDsfControls().pressureToVolumeCurve).toBe(.5);
  expect(dsfControlsFromSettings({ dsf_pressureToVolumeCurve: .5 }).pressureToVolumeCurve).toBe(.5);
  expect(normalizeDsfControls({ pressureToVolumeCurve: -1 }).pressureToVolumeCurve).toBe(0);
  expect(normalizeDsfControls({ pressureToVolumeCurve: 2 }).pressureToVolumeCurve).toBe(1);
});
it("bounds ADSR values and preserves a saved zero sustain", () => {
  expect(normalizeDsfControls({ decay: 6000, sustain: -1 })).toMatchObject({ decay: 5000, sustain: 0 });
  expect(normalizeDsfControls({ decay: -1, sustain: 3 })).toMatchObject({ decay: 0, sustain: 2 });
  expect(dsfControlsFromSettings({ dsf_decay: 15, dsf_sustain: 0 })).toMatchObject({ decay: 15, sustain: 0 });
});
it("accepts ISO amounts and the previous checkbox values", () => {
  for (const [value, expected] of [[true, 1], [false, 0], ["true", 1], ["false", 0], [.35, .35], [-1, 0], [2, 1]])
    expect(normalizeDsfControls({ iso226: value }).iso226).toBe(expected);
});
it.each(["pressureToVolume", "pressureToTimbre", "expressionY"])("migrates and bounds the %s amount", key => {
  const disabled = key === "pressureToTimbre" ? .5 : 0;
  for (const [value, expected] of [[true, 1], [false, disabled], ["true", 1], ["false", disabled], [.35, .35], [-1, 0],
    [3, key === "pressureToVolume" ? 2 : 1]]) {
    expect(normalizeDsfControls({ [key]: value })[key]).toBe(expected);
    expect(dsfControlsFromSettings({ [`dsf_${key}`]: value })[key]).toBe(expected);
  }
});
it("bounds and restores the independent timbre ADSR", () => {
  expect(normalizeDsfControls({ timbrePeakOffset: -2, timbreAttack: -1, timbreDecay: 6000,
    timbreSustainOffset: 3, timbreRelease: -1 })).toMatchObject({ timbrePeakOffset: -1, timbreAttack: 0,
    timbreDecay: 5000, timbreSustainOffset: 1, timbreRelease: 0 });
  expect(dsfControlsFromSettings({ dsf_timbrePeakOffset: -.4, dsf_timbreAttack: 0,
    dsf_timbreSustainOffset: 0 })).toMatchObject({ timbrePeakOffset: -.4, timbreAttack: 0, timbreSustainOffset: 0 });
});
it("restores the DSF Generate YZ setting", () => {
  expect(normalizeDsfControls({ generateYZ: true })).toHaveProperty("generateYZ", true);
});

it("migrates the release switch and bounds the independent release amount", () => {
  expect(dsfControlsFromSettings({ dsf_releaseVelocity: false }).releaseVelocityToRelease).toBe(0);
  expect(dsfControlsFromSettings({ dsf_velocity: false, dsf_releaseVelocity: true }).releaseVelocityToRelease).toBe(1);
  expect(dsfControlsFromSettings({ dsf_releaseVelocity: false, dsf_releaseVelocityToRelease: .5 }))
    .toMatchObject({ releaseVelocity: true, releaseVelocityToRelease: .5 });
  expect(normalizeDsfControls({ releaseVelocityToRelease: -1 }).releaseVelocityToRelease).toBe(0);
  expect(normalizeDsfControls({ releaseVelocityToRelease: 2 }).releaseVelocityToRelease).toBe(1);
});
