export const releaseControls = {
  osc_releaseEnvelope: {
    label: "Release Envelope",
    min: 0, max: 1, step: 0.01, defaultValue: 0.5,
    format: value => Math.round(value * 100) + "%",
    hint: "Blend between velocity-based release and Release Time",
  },
  osc_releaseTime: {
    label: "Release Time",
    min: 0.01, max: 4, step: 0.005, defaultValue: 0.25,
    // Shift: 5 ms steps along the whole range.
    fineStep: 0.005,
    format: value => Math.round(value * 1000) + " ms",
  },
};
