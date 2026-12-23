import { describe, expect, it } from "vitest";
import { createScaleWorkspace } from "./workspace.js";
import {
  clearAllTuningPreviews,
  createTuningPreviewState,
  getDegreeCentsFromFrequency,
  getDegreeDeviationCents,
  getEffectiveDegreeCents,
  getEffectiveFrequencyAtDegree,
  getEffectiveFundamentalHz,
  getEffectiveScaleRuntime,
  hasFundamentalPreview,
  isDegreeComparing,
  isFundamentalComparing,
  setDegreeComparing,
  setDegreePreview,
  setFundamentalComparing,
  setFundamentalPreview,
} from "./tuning-preview-runtime.js";

const workspace = createScaleWorkspace({
  fundamental: 440,
  reference_degree: 1,
  scale: ["100.", "200.", "1200."],
});

describe("tuning-preview-runtime", () => {
  it("starts empty", () => {
    const state = createTuningPreviewState();
    expect(hasFundamentalPreview(state)).toBe(false);
    expect(getEffectiveFundamentalHz(workspace, state)).toBe(440);
  });

  it("applies fundamental preview unless comparing", () => {
    let state = createTuningPreviewState();
    state = setFundamentalPreview(state, 100);

    expect(hasFundamentalPreview(state)).toBe(true);
    expect(getEffectiveFundamentalHz(workspace, state)).toBeCloseTo(
      440 * Math.pow(2, 100 / 1200),
      8,
    );

    state = setFundamentalComparing(state, true);
    expect(isFundamentalComparing(state)).toBe(true);
    expect(getEffectiveFundamentalHz(workspace, state)).toBe(440);
  });

  it("applies degree preview unless comparing", () => {
    let state = createTuningPreviewState();
    state = setDegreePreview(state, 1, 250);

    expect(getEffectiveDegreeCents(workspace, state, 1)).toBe(250);
    expect(getDegreeDeviationCents(workspace, state, 1)).toBe(150);

    state = setDegreeComparing(state, 1, true);
    expect(isDegreeComparing(state, 1)).toBe(true);
    expect(getEffectiveDegreeCents(workspace, state, 1)).toBe(100);
  });

  it("never previews the equave", () => {
    const state = setDegreePreview(createTuningPreviewState(), 3, 1400);
    expect(getEffectiveDegreeCents(workspace, state, 3)).toBe(1200);
    expect(getDegreeDeviationCents(workspace, state, 3)).toBeNull();
  });

  it("resolves effective frequencies from combined preview state", () => {
    let state = createTuningPreviewState();
    state = setFundamentalPreview(state, 50);
    state = setDegreePreview(state, 1, 250);

    const referenceFrequency = getEffectiveFrequencyAtDegree(workspace, state, 1);
    const degreeZeroFrequency = getEffectiveFrequencyAtDegree(workspace, state, 0);
    const untouchedDegreeFrequency = getEffectiveFrequencyAtDegree(workspace, state, 2);

    expect(referenceFrequency).toBeCloseTo(
      getEffectiveFundamentalHz(workspace, state) * Math.pow(2, (250 - 100) / 1200),
      8,
    );
    expect(degreeZeroFrequency).toBeCloseTo(
      getEffectiveFundamentalHz(workspace, state) * Math.pow(2, (0 - 100) / 1200),
      8,
    );
    expect(untouchedDegreeFrequency).toBeCloseTo(
      getEffectiveFundamentalHz(workspace, state) * Math.pow(2, (200 - 100) / 1200),
      8,
    );
  });

  it("moves degree 0 and the equave together during a degree-0 preview", () => {
    let state = createTuningPreviewState();
    state = setDegreePreview(state, 0, 30);

    const degreeZeroFrequency = getEffectiveFrequencyAtDegree(workspace, state, 0);
    const equaveFrequency = getEffectiveFrequencyAtDegree(workspace, state, 3);
    const untouchedDegreeFrequency = getEffectiveFrequencyAtDegree(workspace, state, 2);

    expect(degreeZeroFrequency).toBeCloseTo(440 * Math.pow(2, (30 - 100) / 1200), 8);
    expect(equaveFrequency).toBeCloseTo(440 * Math.pow(2, (1230 - 100) / 1200), 8);
    expect(untouchedDegreeFrequency).toBeCloseTo(440 * Math.pow(2, (200 - 100) / 1200), 8);
  });

  it("emits effective scale runtime for keyboard consumers", () => {
    let state = createTuningPreviewState();
    state = setFundamentalPreview(state, 25);
    state = setDegreePreview(state, 0, 10);

    const runtime = getEffectiveScaleRuntime(workspace, state);

    expect(runtime.scale).toEqual([10, 100, 200]);
    expect(runtime.equivInterval).toBe(1200);
    expect(runtime.fundamental).toBeCloseTo(440 * Math.pow(2, 25 / 1200), 8);
  });

  it("clears all preview state", () => {
    let state = createTuningPreviewState();
    state = setFundamentalComparing(setFundamentalPreview(state, 50), true);
    state = setDegreeComparing(setDegreePreview(state, 0, 10), 0, true);

    const cleared = clearAllTuningPreviews(state);
    expect(cleared).toEqual(createTuningPreviewState());
  });
});

// The frequency a degree shows, entered back, gives the cents it shows:
// display and entry read one context, whatever is being previewed.
describe("frequency entry is the inverse of the displayed frequency", () => {
  const tunings = {
    "octave, reference degree 0": { fundamental: 440, reference_degree: 0, scale: ["200.", "700.", "1200."] },
    "non-zero reference degree": { fundamental: 440, reference_degree: 1, scale: ["200.", "700.", "1200."] },
    "non-octave equave": { fundamental: 261.6, reference_degree: 2, scale: ["146.3", "292.6", "438.9", "1901.955"] },
  };
  const states = {
    ordinary: () => createTuningPreviewState(),
    "fundamental preview": () => setFundamentalPreview(createTuningPreviewState(), 31),
    "fundamental comparing": () => setFundamentalComparing(setFundamentalPreview(createTuningPreviewState(), 31), true),
    "reference degree preview": () => setDegreePreview(createTuningPreviewState(), 1, 225),
    "degree 0 preview": () => setDegreePreview(createTuningPreviewState(), 0, 12),
    "degree 0 comparing": () => setDegreeComparing(setDegreePreview(createTuningPreviewState(), 0, 12), 0, true),
    "other degree preview": () => setDegreePreview(createTuningPreviewState(), 2, 690),
    "every preview": () => setDegreePreview(setDegreePreview(setDegreePreview(
      setFundamentalPreview(createTuningPreviewState(), -17), 0, 12), 1, 225), 2, 690),
  };
  for (const [tuningName, settings] of Object.entries(tunings)) {
    const source = createScaleWorkspace(settings);
    const degrees = settings.scale.length;
    for (const [stateName, make] of Object.entries(states)) {
      for (const modulationTranspositionCents of [0, 386.31]) {
        it(`${tuningName}, ${stateName}, modulation ${modulationTranspositionCents}`, () => {
          const state = make();
          for (let degree = 0; degree <= degrees; degree++) {
            const frequency = getEffectiveFrequencyAtDegree(source, state, degree, { modulationTranspositionCents });
            const cents = getDegreeCentsFromFrequency(source, state, degree, frequency, { modulationTranspositionCents });
            // Each degree's own cents: its preview unless comparing; for the
            // equave, its committed size.
            expect(cents).toBeCloseTo(getEffectiveDegreeCents(source, state, degree), 9);
          }
        });
      }
    }
  }

  it("matches the review's case: a 25 cent reference preview no longer adds 25 cents", () => {
    const source = createScaleWorkspace({ fundamental: 440, reference_degree: 1, scale: ["200.", "700.", "1200."] });
    const state = setDegreePreview(createTuningPreviewState(), 1, 225);
    const frequency = getEffectiveFrequencyAtDegree(source, state, 2);
    expect(frequency).toBeCloseTo(587.3295358, 6);
    expect(getDegreeCentsFromFrequency(source, state, 2, frequency)).toBeCloseTo(700, 9);
  });
});
