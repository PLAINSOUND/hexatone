import { expect, it } from "vitest";
import { alignDsfExpressionProfiles, dsfExpressionProfileFromControls, dsfExpressionProfileKeys,
  readDsfExpressionProfiles, writeDsfExpressionProfiles } from "./expression-profiles.js";

it("keeps Pressure profiles limited to controls active in Pressure mode", () => {
  const pressure = dsfExpressionProfileFromControls({ expressionMode: "pressure",
    volumeEnvelope: true, timbreEnvelope: true, attack: 333, timbreAttack: 444,
    velocityToVolume: .7, velocityToTimbre: .8, velocityToAttack: .9,
    releaseVelocityToRelease: .6, pressureToVolume: 1.5, pressureToVolumeCurve: .8,
    pressureToTimbre: .25 });
  expect(Object.keys(pressure)).toEqual(dsfExpressionProfileKeys("pressure"));
  expect(pressure).toMatchObject({ velocityToVolume: .7, velocityToTimbre: .8,
    pressureToVolume: 1.5, pressureToVolumeCurve: .8, pressureToTimbre: .25 });
  for (const unused of ["volumeEnvelope", "timbreEnvelope", "attack", "timbreAttack",
    "velocityToAttack", "releaseVelocityToRelease"])
    expect(pressure).not.toHaveProperty(unused);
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
