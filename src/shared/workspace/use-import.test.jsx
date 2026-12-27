import { render } from "@testing-library/preact";
import { beforeEach, describe, expect, it, vi } from "vitest";
import useImport from "./use-import.js";
import { isTemperedOnlyScale, settingsToAbletonScala } from "../tuning/parse-scale.js";
import { loadGenericKeyboardAnchor } from "../input/controller-anchor.js";

const SCALA = "! test.scl\nTest\n2\n!\n700.0\n2/1\n";

const ROUTES = [{ sourceDegree: 0, targetDegree: 1, count: 1 }];
const importWith = (options, onNewTuning = vi.fn()) => {
  const settings = { scale_import: SCALA, scale: ["2/1"], degree_filters: [{ name: "Fifth", degrees: [0, 1] }],
    modulation_library: ROUTES };
  const setSettings = vi.fn();
  let onImport;
  const Harness = () => {
    ({ onImport } = useImport(settings, setSettings, { onReady: vi.fn(), onUserInteraction: vi.fn(), onNewTuning }));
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

describe("useImport and the HISTORY routes", () => {
  it("keeps them when the tuning's own Scala text is rebuilt", () => {
    const onNewTuning = vi.fn();
    expect(importWith(undefined, onNewTuning).modulation_library).toEqual(ROUTES);
    expect(onNewTuning).not.toHaveBeenCalled();
  });

  it("clears them, and the live modulation, for a newly opened file", () => {
    const onNewTuning = vi.fn();
    expect(importWith({ newTuning: true }, onNewTuning).modulation_library).toBeNull();
    expect(onNewTuning).toHaveBeenCalledOnce();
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

describe("useImport colours and HEJI anchor", () => {
  const HEJI_ANCHOR = { heji_anchor_ratio: "386.314", heji_anchor_label: "nA",
    heji_anchor_root_label: "nF", heji_anchor_frequency: "440" };
  const importText = (text, previous = {}) => {
    const settings = { scale: ["2/1"], key_colors_mode: "spectrum", auto_colors: false,
      spectrum_colors: true, ...HEJI_ANCHOR, ...previous };
    const setSettings = vi.fn();
    let onImport;
    const Harness = () => {
      ({ onImport } = useImport(settings, setSettings, { onReady: vi.fn(), onUserInteraction: vi.fn() }));
      return null;
    };
    render(<Harness />);
    onImport(text);
    return setSettings.mock.calls.at(-1)[0](settings);
  };
  const JUST = "! just.scl\nJust\n3\n5/4\n3/2\n2/1\n";

  it("switches a just scale to Auto colours, whatever the previous mode", () => {
    for (const key_colors_mode of ["spectrum", "manual"]) {
      expect(importText(JUST, { key_colors_mode })).toMatchObject({
        key_colors_mode: "auto", auto_colors: true, spectrum_colors: false, key_labels: "heji" });
    }
  });

  it("gives an equal-division or cents-only scale spectrum colours", () => {
    expect(importText("! e.scl\nE\n3\n400.\n800.\n2/1\n", { key_colors_mode: "manual" }))
      .toMatchObject({ key_colors_mode: "spectrum", spectrum_colors: true, auto_colors: false });
    expect(isTemperedOnlyScale(["100.0", "3\\12", "2/1"])).toBe(true);
    expect(isTemperedOnlyScale(["9/8", "200.0", "2/1"])).toBe(false);
    expect(isTemperedOnlyScale(["3", "4"])).toBe(false);
  });

  it("keeps the file's colours as manual colours", () => {
    const text = `${JUST}! HEXATONE_NOTE_COLORS #ffffff, #dddddd, #bbbbbb\n`;
    expect(importText(text)).toMatchObject({ key_colors_mode: "manual", auto_colors: false,
      spectrum_colors: false });
  });

  it("drops the previous tuning's HEJI anchor when the file has no names", () => {
    expect(importText(JUST)).toMatchObject({ heji_anchor_ratio: "", heji_anchor_label: "",
      heji_anchor_root_label: "", heji_anchor_frequency: "" });
  });

  it("keeps the HEJI anchor when the file brings its own names", () => {
    expect(importText(`${JUST}! HEXATONE_NOTE_NAMES nC, nE, nG\n`)).toMatchObject(HEJI_ANCHOR);
  });
});
