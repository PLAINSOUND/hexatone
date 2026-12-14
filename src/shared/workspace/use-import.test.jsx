import { render } from "@testing-library/preact";
import { beforeEach, describe, expect, it, vi } from "vitest";
import useImport from "./use-import.js";
import { settingsToAbletonScala } from "../tuning/parse-scale.js";
import { loadGenericKeyboardAnchor } from "../input/controller-anchor.js";

const SCALA = "! test.scl\nTest\n2\n!\n700.0\n2/1\n";

const importWith = (options) => {
  const settings = { scale_import: SCALA, scale: ["2/1"], degree_filters: [{ name: "Fifth", degrees: [0, 1] }] };
  const setSettings = vi.fn();
  let onImport;
  const Harness = () => {
    ({ onImport } = useImport(settings, setSettings, { onReady: vi.fn(), onUserInteraction: vi.fn() }));
    return null;
  };
  render(<Harness />);
  onImport(SCALA, options);
  return setSettings.mock.calls.at(-1)[0](settings);
};

describe("useImport and the tuning's filters", () => {
  it("keeps them when the tuning's own Scala text is rebuilt", () => {
    expect(importWith().degree_filters).toEqual([{ name: "Fifth", degrees: [0, 1] }]);
  });

  it("clears them when the Scala text came from a newly opened file", () => {
    expect(importWith({ newTuning: true }).degree_filters).toEqual([]);
  });
});

describe("useImport of an exported .ascl", () => {
  const tuning = { name: "Tritave", scale: ["9/7", "7/5", "5/3", "9/5", "15/7", "7/3", "25/9", "3/1"],
    reference_degree: 3, fundamental: 300, center_degree: 2 };
  const importAscl = (anchorNote, { controllerId, centerDegree = 2 } = {}) => {
    const settings = { scale: ["2/1"], center_degree: centerDegree, midiin_anchor_note: 60, fundamental: 440, reference_degree: 0 };
    const setSettings = vi.fn();
    let onImport;
    const Harness = () => {
      ({ onImport } = useImport(settings, setSettings, { onReady: vi.fn(), onUserInteraction: vi.fn(),
        getActiveControllerId: () => controllerId }));
      return null;
    };
    render(<Harness />);
    onImport(settingsToAbletonScala(tuning, anchorNote));
    return setSettings.mock.calls.at(-1)[0](settings);
  };
  beforeEach(() => localStorage.clear());

  it("restores the reference pitch and sets a generic keyboard's anchor", () => {
    expect(importAscl(48)).toMatchObject({ reference_degree: 3, fundamental: 300, midiin_anchor_note: 48 });
    expect(loadGenericKeyboardAnchor()).toBe(48);
  });

  it("keeps a Lumatone's anchor and stores the mapping for the Generic Keyboard", () => {
    expect(importAscl(48, { controllerId: "lumatone" })).toMatchObject({ fundamental: 300, midiin_anchor_note: 60 });
    expect(loadGenericKeyboardAnchor()).toBe(48);
  });

  it("leaves the anchor alone when the centre degree would put it outside 0-127", () => {
    // The 1/1 sits on key 120; a centre degree of 20 would need key 140.
    expect(importAscl(120, { centerDegree: 20 }).midiin_anchor_note).toBe(60);
    expect(loadGenericKeyboardAnchor()).toBe(60);
  });
});
