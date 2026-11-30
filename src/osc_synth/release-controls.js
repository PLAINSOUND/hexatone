export const releaseControls = {
  osc_quick_release: {
    label: "Release Envelope", ariaLabel: "Release Override Amount",
    min: 0, max: 1, step: 0.01, defaultValue: 0.5,
    format: value => Math.round(value * 100) + "%",
    hint: "Blend between velocity-based release and Release Time",
  },
  osc_quick_release_time: {
    label: "Release Time", ariaLabel: "Release Time",
    min: 0.01, max: 4, step: 0.005, defaultValue: 0.25,
    format: value => Math.round(value * 1000) + " ms",
  },
};
