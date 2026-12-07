import { expect, it } from "vitest";
import { DSF_DEFAULTS, DSF_EXPRESSION_MODES } from "./controls.js";
import { alignDsfExpressionProfiles, dsfExpressionProfileFromControls, dsfExpressionProfileKeys,
  DSF_EXPRESSION_PROFILE_SCHEMA, prepareDsfExpressionModeChange,
  readDsfExpressionProfiles, writeDsfExpressionProfiles } from "./expression-profiles.js";

it("declares a valid profile schema for each mode that stores a profile", () => {
  expect(Object.keys(DSF_EXPRESSION_PROFILE_SCHEMA))
    .toEqual(DSF_EXPRESSION_MODES.filter(mode => mode !== "bypass"));
  for (const keys of Object.values(DSF_EXPRESSION_PROFILE_SCHEMA)) {
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every(key => Object.hasOwn(DSF_DEFAULTS, key))).toBe(true);
  }
});

it("keeps Pressure profiles limited to controls active in Pressure mode", () => {
  const pressure = dsfExpressionProfileFromControls({ expressionMode: "pressure",
    volumeEnvelope: true, timbreEnvelope: true, attack: 333, timbreAttack: 444,
    velocityToVolume: .7, velocityToTimbre: .8, velocityToAttack: .9,
    releaseVelocityToRelease: .6, pressureToVolume: 1.5, pressureToVolumeCurve: .8,
    pressureToTimbre: .25 });
  expect(Object.keys(pressure)).toEqual(dsfExpressionProfileKeys("pressure"));
  expect(pressure).toMatchObject({ velocityToVolume: .7, velocityToTimbre: .8,
    releaseVelocityToRelease: .6, pressureToVolume: 1.5, pressureToVolumeCurve: .8,
    pressureToTimbre: .25 });
  for (const unused of ["volumeEnvelope", "timbreEnvelope", "attack", "timbreAttack",
    "velocityToAttack"])
    expect(pressure).not.toHaveProperty(unused);
});
it("does not assign expression profile controls to Bypass", () => {
  expect(dsfExpressionProfileKeys("bypass")).toEqual([]);
  expect(dsfExpressionProfileKeys("toString")).toEqual([]);
});

it("round-trips Pressure settings without envelope parameters while retaining Envelopes settings", () => {
  const initial = {
    envelopes: { attack: 321, timbreAttack: 456, volumeEnvelope: true, timbreEnvelope: false },
    pressure: { velocityToVolume: .8, velocityToTimbre: .2, pressureToVolume: 1.2, pressureToVolumeCurve: .7,
      volumeEnvelope: false, attack: 987, velocityToAttack: 1 },
  };
  const encoded = writeDsfExpressionProfiles(initial);
  const decoded = readDsfExpressionProfiles(encoded);
  expect(decoded.envelopes).toMatchObject({ attack: 321, timbreAttack: 456,
    volumeEnvelope: true, timbreEnvelope: false });
  expect(decoded.pressure).toMatchObject({ velocityToVolume: .8, velocityToTimbre: .2,
    pressureToVolume: 1.2, pressureToVolumeCurve: .7 });
  expect(decoded.pressure).not.toHaveProperty("volumeEnvelope");
  expect(decoded.pressure).not.toHaveProperty("attack");
  expect(decoded.pressure).not.toHaveProperty("velocityToAttack");
});

it("keeps ADSR and pressure controls in the Handoff profile", () => {
  const handoff = dsfExpressionProfileFromControls({ expressionMode: "handoff", attack: 180,
    decay: 320, sustain: .4, release: 600, pressureToVolume: 1, pressureToVolumeCurve: .7,
    pressureToTimbre: .75 });
  expect(Object.keys(handoff)).toEqual(dsfExpressionProfileKeys("handoff"));
  expect(handoff).toMatchObject({ attack: 180, decay: 320, sustain: .4, release: 600,
    pressureToVolume: 1, pressureToVolumeCurve: .7, pressureToTimbre: .75 });
});

it("aligns controls shared by expression modes while keeping inactive controls out", () => {
  const old = {
    envelopes: { attack: 321, velocityToVolume: .2, pressureToVolume: .4, pressureToVolumeCurve: .1 },
    pressure: { velocityToVolume: .3, pressureToVolume: .5, pressureToVolumeCurve: .2 },
    handoff: { attack: 654, velocityToVolume: .4, pressureToVolume: .6, pressureToVolumeCurve: .3 },
  };
  const aligned = alignDsfExpressionProfiles(old, { expressionMode: "pressure", attack: 321,
    velocityToVolume: .8, pressureToVolume: 1.5, pressureToVolumeCurve: .75,
    volumeEnvelope: true });
  expect(aligned.envelopes).toMatchObject({ attack: 321, velocityToVolume: .8, pressureToVolume: 1.5 });
  expect(aligned.pressure).toMatchObject({ velocityToVolume: .8, pressureToVolume: 1.5, pressureToVolumeCurve: .75 });
  expect(aligned.handoff).toMatchObject({ attack: 654, velocityToVolume: .8, pressureToVolume: 1.5, pressureToVolumeCurve: .75 });
  expect(aligned.pressure).not.toHaveProperty("attack");
  expect(aligned.envelopes).not.toHaveProperty("pressureToVolumeCurve");
});

it("uses the active shared settings to align legacy profiles when Bypass is selected", () => {
  const aligned = alignDsfExpressionProfiles({ envelopes: { attack: 100 }, pressure: { pressureToVolume: .2 },
    handoff: { attack: 300, pressureToVolume: .7 } }, { expressionMode: "bypass", attack: 250,
    velocityToVolume: .9, pressureToVolume: 1.4, pressureToVolumeCurve: .8 });
  expect(aligned.envelopes).toMatchObject({ attack: 250, velocityToVolume: .9, pressureToVolume: 1.4 });
  expect(aligned.pressure).toMatchObject({ velocityToVolume: .9, pressureToVolume: 1.4, pressureToVolumeCurve: .8 });
  expect(aligned.handoff).toMatchObject({ attack: 250, velocityToVolume: .9,
    pressureToVolume: 1.4, pressureToVolumeCurve: .8 });
  expect(aligned.pressure).not.toHaveProperty("attack");
});

it("shares envelope settings between Envelopes and Handoff", () => {
  const aligned = alignDsfExpressionProfiles({ envelopes: { attack: 100 }, handoff: { attack: 900 } },
    { expressionMode: "envelopes", attack: 250, timbreAttack: 400,
      velocityToAttack: .75, releaseVelocityToRelease: .8 });
  expect(aligned.envelopes).toMatchObject({ attack: 250, timbreAttack: 400,
    velocityToAttack: .75, releaseVelocityToRelease: .8 });
  expect(aligned.handoff).toMatchObject({ attack: 250, timbreAttack: 400,
    velocityToAttack: .75, releaseVelocityToRelease: .8 });
  expect(aligned.pressure).not.toHaveProperty("attack");
  expect(aligned.pressure).not.toHaveProperty("velocityToAttack");
});

it("prepares a mode change by aligning shared values and restoring mode-specific values", () => {
  const change = prepareDsfExpressionModeChange({
    envelopes: { attack: 100, pressureToVolume: .2 },
    pressure: { pressureToVolume: .4, pressureToVolumeCurve: .8 },
  }, { expressionMode: "envelopes", attack: 350, pressureToVolume: 1.6,
    pressureToVolumeCurve: .5 }, "pressure");

  expect(change.expressionMode).toBe("pressure");
  expect(change.activeProfile).toMatchObject({ pressureToVolume: 1.6, pressureToVolumeCurve: .8 });
  expect(change.activeProfile).not.toHaveProperty("attack");
  expect(change.profiles.envelopes).toMatchObject({ attack: 350, pressureToVolume: 1.6 });
  expect(change.profiles.pressure).toMatchObject({ pressureToVolume: 1.6, pressureToVolumeCurve: .8 });
});

it("rejects an unsupported expression mode before preparing a transition", () => {
  expect(() => prepareDsfExpressionModeChange({}, { expressionMode: "envelopes" }, "invalid"))
    .toThrow("Unsupported DSF expression mode: invalid");
});
