/**
 * Tests for src/hooks/use-query.js
 *
 * Covers the Extract class and the live named extractors.
 * The useQuery hook itself is integration-level and relies on
 * window.location / localStorage / history — tested via jsdom.
 */

import { act, render } from "@testing-library/preact";
import { h } from "preact";
import { useEffect } from "preact/hooks";
import {
  Extract,
  ExtractString,
  ExtractModulationLibrary,
  ExtractJoinedString,
  ExtractFloat,
  ExtractInt,
  ExtractBool,
  ExtractTuningFilters,
  useQuery,
} from "./use-query.js";

import { buildQuerySpec } from "../persistence/settings-registry.js";
import { createScaleWorkspace, normalizeWorkspaceForKeys } from "../tuning/workspace.js";

it.each(["fixed_do", "moveable_do"])("round-trips %s and tuning metadata with a shared tritave", style => {
  const spec = buildQuerySpec({ int: ExtractInt, float: ExtractFloat, bool: ExtractBool,
    string: ExtractString, joined: ExtractJoinedString, modulation: ExtractModulationLibrary });
  const fields = { scale: ["5/3", "3/1"], short_description: "Étude & étude", modulation_style: style,
    exquis_rsteps: -2, exquis_drsteps: 3, exquis_anchor_note: 0, haken_anchor_note: 64,
    lumatone_anchor_note: 60, lumatone_anchor_channel: 7, linnstrument_anchor_note: 53,
    linnstrument_anchor_channel: 4 };
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) spec[key].insert(query, key, value);
  spec.modulation_library.insert(query, "modulation_library", [{ sourceDegree: 0, targetDegree: 1, count: 2 }]);
  const received = new URLSearchParams(query.toString());
  for (const [key, value] of Object.entries(fields)) expect(spec[key].extract(received, key)).toEqual(value);
  expect(spec.modulation_library.extract(received, "modulation_library")[0]).toMatchObject({
    sourceDegree: 0, targetDegree: 1, count: 0 });
  expect(received.has("equivInterval")).toBe(false);
  const workspace = createScaleWorkspace({ scale: spec.scale.extract(received, "scale") });
  expect(normalizeWorkspaceForKeys(workspace).equivInterval).toBeCloseTo(1200 * Math.log2(3), 8);
});

// ── Extract class ─────────────────────────────────────────────────────────────

describe("Extract", () => {
  const ex = new Extract(
    (x) => parseInt(x),
    (x) => x.toString(),
  );

  describe("extract()", () => {
    it("returns parsed value when key is present", () => {
      const q = new URLSearchParams("foo=42");
      expect(ex.extract(q, "foo")).toBe(42);
    });

    it("returns null when key is absent", () => {
      const q = new URLSearchParams("");
      expect(ex.extract(q, "foo")).toBeNull();
    });
  });

  describe("insert()", () => {
    it("serialises value into the query string", () => {
      const q = new URLSearchParams();
      ex.insert(q, "foo", 99);
      expect(q.get("foo")).toBe("99");
    });
  });

  describe("store() / restore()", () => {
    it("round-trips a value through localStorage", () => {
      ex.store("mykey", 7);
      expect(ex.restore("mykey")).toBe(7);
    });
  });
});

// ── Falsy-value round-trip tests ──────────────────────────────────────────────
// Guards against the localStorage.getItem(key) truthiness check that drops
// valid stored values of 0, false, and empty string.

describe("ExtractInt falsy round-trip", () => {
  it("restores 0 correctly (not collapsed to null)", () => {
    ExtractInt.store("int_zero", 0);
    expect(ExtractInt.restore("int_zero")).toBe(0);
  });
});

describe("ExtractFloat falsy round-trip", () => {
  it("restores 0.0 correctly (not collapsed to null)", () => {
    ExtractFloat.store("float_zero", 0.0);
    expect(ExtractFloat.restore("float_zero")).toBe(0);
  });
});

describe("ExtractBool falsy round-trip", () => {
  it("restores false correctly (not collapsed to null)", () => {
    ExtractBool.store("bool_false", false);
    expect(ExtractBool.restore("bool_false")).toBe(false);
  });
});

describe("ExtractString falsy round-trip", () => {
  it("restores empty string correctly (not collapsed to null)", () => {
    ExtractString.store("str_empty", "");
    expect(ExtractString.restore("str_empty")).toBe("");
  });
});

// ── Named extractors ──────────────────────────────────────────────────────────

describe("ExtractString", () => {
  it("round-trips a string", () => {
    const q = new URLSearchParams("s=hello");
    expect(ExtractString.extract(q, "s")).toBe("hello");
  });
});

describe("ExtractJoinedString", () => {
  it("round-trips the application's scale array through localStorage", () => {
    const scale = ["1/1", "3/2", "1200.0", "7\\12"];
    ExtractJoinedString.store("scale", scale);
    expect(ExtractJoinedString.restore("scale")).toEqual(scale);
    localStorage.removeItem("scale");
  });
  it("splits comma-separated values on extract", () => {
    const q = new URLSearchParams("k=a%2Cb%2Cc");
    expect(ExtractJoinedString.extract(q, "k")).toEqual(["a", "b", "c"]);
  });

  it("joins array with comma on insert", () => {
    const q = new URLSearchParams();
    ExtractJoinedString.insert(q, "k", ["x", "y", "z"]);
    expect(q.get("k")).toBe("x,y,z");
  });
});

describe("ExtractFloat", () => {
  it("parses a float", () => {
    const q = new URLSearchParams("f=3.14");
    expect(ExtractFloat.extract(q, "f")).toBeCloseTo(3.14);
  });

  it("serialises to string", () => {
    const q = new URLSearchParams();
    ExtractFloat.insert(q, "f", 2.718);
    expect(q.get("f")).toBe("2.718");
  });
});

describe("ExtractInt", () => {
  it("parses an integer", () => {
    const q = new URLSearchParams("i=42");
    expect(ExtractInt.extract(q, "i")).toBe(42);
  });

  it("truncates floats", () => {
    const q = new URLSearchParams("i=9.9");
    expect(ExtractInt.extract(q, "i")).toBe(9);
  });
});

describe("ExtractBool", () => {
  it('parses "true" as true', () => {
    const q = new URLSearchParams("b=true");
    expect(ExtractBool.extract(q, "b")).toBe(true);
  });

  it("parses anything else as false", () => {
    const q = new URLSearchParams("b=false");
    expect(ExtractBool.extract(q, "b")).toBe(false);
    const q2 = new URLSearchParams("b=1");
    expect(ExtractBool.extract(q2, "b")).toBe(false);
  });

  it("serialises true/false to string", () => {
    const q = new URLSearchParams();
    ExtractBool.insert(q, "b", true);
    expect(q.get("b")).toBe("true");
  });
});

const UseQueryHarness = ({ capture }) => {
  const [values, setValues] = useQuery(
    {
      boolFlag: ExtractBool,
      zeroValue: ExtractInt,
      emptyLabel: ExtractString,
    },
    {
      boolFlag: true,
      zeroValue: 7,
      emptyLabel: "filled",
    },
  );

  useEffect(() => {
    capture({ values, setValues });
  }, [values, setValues, capture]);

  return null;
};

describe("useQuery", () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState({}, "", "http://localhost/");
  });

  it.each([["?debugMidiRestore=1", 42], ["?debugMidiRestore=1&zeroValue=9", 9]])(
    "preserves diagnostics and chooses the correct settings source for %s", (search, expected) => {
      history.replaceState({}, "", search);
      localStorage.setItem("zeroValue", "42");
      let latest;
      render(h(UseQueryHarness, { capture: value => { latest = value; } }));
      expect(latest.values.zeroValue).toBe(expected);
      latest.setValues(prev => ({ ...prev, zeroValue: 3 }));
      expect(new URLSearchParams(location.search).get("debugMidiRestore")).toBe("1");
    });

  it("keeps false, 0, and empty string in the URL and localStorage", () => {
    let latest = null;
    const capture = (value) => {
      latest = value;
    };

    const { unmount } = render(h(UseQueryHarness, { capture }));

    latest.setValues((prev) => ({
      ...prev,
      boolFlag: false,
      zeroValue: 0,
      emptyLabel: "",
    }));

    const query = new URLSearchParams(window.location.search);
    expect(query.get("boolFlag")).toBe("false");
    expect(query.get("zeroValue")).toBe("0");
    expect(query.get("emptyLabel")).toBe("");
    expect(localStorage.getItem("boolFlag")).toBe("false");
    expect(localStorage.getItem("zeroValue")).toBe("0");
    expect(localStorage.getItem("emptyLabel")).toBe("");

    unmount();
  });

  it("keeps locally skipped preset fields in the URL while omitting localStorage restore", () => {
    let latest = null;
    const capture = (value) => {
      latest = value;
    };

    const PresetHarness = ({ capture: onCapture }) => {
      const [values, setValues] = useQuery(
        {
          scale: ExtractJoinedString,
          fundamental: ExtractFloat,
        },
        {
          scale: null,
          fundamental: 440,
        },
        [],
        ["scale", "fundamental"],
      );

      useEffect(() => {
        onCapture({ values, setValues });
      }, [values, setValues, onCapture]);

      return null;
    };

    const { unmount } = render(h(PresetHarness, { capture }));

    latest.setValues((prev) => ({
      ...prev,
      scale: ["3/2", "2/1"],
      fundamental: 432,
    }));

    const query = new URLSearchParams(window.location.search);
    expect(query.get("scale")).toBe("3/2,2/1");
    expect(query.get("fundamental")).toBe("432");
    expect(localStorage.getItem("scale")).toBeNull();
    expect(localStorage.getItem("fundamental")).toBeNull();

    unmount();
  });

  it("can update state without writing to the URL", () => {
    let latest = null;
    const capture = (value) => {
      latest = value;
    };

    const { unmount } = render(h(UseQueryHarness, { capture }));

    latest.setValues(
      (prev) => ({
        ...prev,
        boolFlag: false,
        zeroValue: 0,
      }),
      { updateUrl: false },
    );

    expect(window.location.search).toBe("");
    expect(localStorage.getItem("boolFlag")).toBe("false");
    expect(localStorage.getItem("zeroValue")).toBe("0");

    unmount();
  });
});

describe("useQuery history navigation", () => {
  const Harness = ({ capture }) => {
    const [values, setValues] = useQuery(
      { zeroValue: ExtractInt, emptyLabel: ExtractString },
      { zeroValue: 7, emptyLabel: "filled", localOnly: "kept" },
    );
    useEffect(() => { capture({ values, setValues }); }, [values, setValues, capture]);
    return null;
  };

  let latest, view;
  beforeEach(() => {
    localStorage.clear();
    history.replaceState({}, "", "http://localhost/");
    view = render(h(Harness, { capture: value => { latest = value; } }));
  });
  afterEach(() => view.unmount());

  it("keeps every setting when Back crosses a hash link", () => {
    act(() => latest.setValues(prev => ({ ...prev, zeroValue: 3, localOnly: "edited" })));
    history.pushState({}, "", "#manual-sounds");
    history.replaceState({}, "", location.pathname + location.search);
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(latest.values).toEqual({ zeroValue: 3, emptyLabel: "filled", localOnly: "edited" });
  });

  it("keeps settings that the URL does not mention", () => {
    act(() => latest.setValues(prev => ({ ...prev, zeroValue: 3 })));
    history.replaceState({}, "", "http://localhost/");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(latest.values).toEqual({ zeroValue: 3, emptyLabel: "filled", localOnly: "kept" });
  });

  it("applies a URL value that differs from the current one", () => {
    act(() => latest.setValues(prev => ({ ...prev, zeroValue: 3 })));
    history.replaceState({}, "", "?zeroValue=9");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(latest.values).toEqual({ zeroValue: 9, emptyLabel: "filled", localOnly: "kept" });
    act(() => latest.setValues(prev => ({ ...prev, emptyLabel: "x" })));
    expect(localStorage.getItem("zeroValue")).toBe("9");
  });

  it("empties filters that a settings URL leaves out, but not on a hash link", () => {
    view.unmount();
    const Filters = ({ capture }) => {
      const [values, setValues] = useQuery({ zeroValue: ExtractInt, degree_filters: ExtractTuningFilters },
        { zeroValue: 7, degree_filters: [] });
      useEffect(() => { capture({ values, setValues }); }, [values, setValues, capture]);
      return null;
    };
    view = render(h(Filters, { capture: value => { latest = value; } }));
    const triad = [{ name: "Triad", degrees: [0, 4, 7] }];
    act(() => latest.setValues(prev => ({ ...prev, degree_filters: triad })));
    history.replaceState({}, "", "http://localhost/");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(latest.values.degree_filters).toEqual(triad);
    history.replaceState({}, "", "?zeroValue=7");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(latest.values.degree_filters).toEqual([]);
  });
});

it("restores once and skips identical settings writes", () => {
  localStorage.clear();
  history.replaceState({}, "", "http://localhost/");
  let latest;
  const capture = (value) => {
    latest = value;
  };
  const read = vi.spyOn(Storage.prototype, "getItem");
  const write = vi.spyOn(Storage.prototype, "setItem");
  const url = vi.spyOn(history, "replaceState");
  const view = render(h(UseQueryHarness, { capture }));
  try {
    const initialReads = read.mock.calls.length;
    latest.setValues((prev) => ({ ...prev }));
    const initialWrites = write.mock.calls.length;
    expect(initialWrites).toBeGreaterThan(0);
    latest.setValues((prev) => ({ ...prev }));
    view.rerender(h(UseQueryHarness, { capture }));
    expect(read).toHaveBeenCalledTimes(initialReads);
    expect(write).toHaveBeenCalledTimes(initialWrites);
    expect(url).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    read.mockRestore();
    write.mockRestore();
    url.mockRestore();
  }
});

describe("useQuery keys kept out of the URL", () => {
  const Harness = ({ capture }) => {
    const [values, setValues] = useQuery(
      { fundamental: ExtractFloat, midiin_anchor_note: ExtractInt },
      { fundamental: 440, midiin_anchor_note: 60 },
      [], [], ["midiin_anchor_note"],
    );
    useEffect(() => { capture({ values, setValues }); }, [values, setValues, capture]);
    return null;
  };
  let latest, view;
  afterEach(() => {
    view?.unmount();
    localStorage.clear();
    history.replaceState({}, "", "http://localhost/");
  });

  it("keeps the player's MIDI setup when opening a link, and removes it from old links", () => {
    localStorage.setItem("midiin_anchor_note", "48");
    history.replaceState({}, "", "http://localhost/?fundamental=432&midiin_anchor_note=72");
    view = render(h(Harness, { capture: value => { latest = value; } }));
    expect(latest.values).toMatchObject({ fundamental: 432, midiin_anchor_note: 48 });

    act(() => latest.setValues(current => ({ ...current, midiin_anchor_note: 50 })));
    const query = new URLSearchParams(location.search);
    expect(query.get("fundamental")).toBe("432");
    expect(query.has("midiin_anchor_note")).toBe(false);
    expect(localStorage.getItem("midiin_anchor_note")).toBe("50");
  });

  it("does not treat a link with only MIDI setup as a shared tuning", () => {
    localStorage.setItem("fundamental", "415");
    history.replaceState({}, "", "http://localhost/?midiin_anchor_note=72");
    view = render(h(Harness, { capture: value => { latest = value; } }));
    expect(latest.values).toMatchObject({ fundamental: 415, midiin_anchor_note: 60 });
  });
});

describe("ExtractTuningFilters", () => {
  const filters = [{ name: "Triad", degrees: [0, 4, 7] }, { name: "Fifth & more", degrees: [0, 7] }];

  it("round-trips a tuning's filters in a compact form", () => {
    const query = new URLSearchParams();
    ExtractTuningFilters.insert(query, "degree_filters", filters);
    expect(query.get("degree_filters")).toBe('[["Triad",0,4,7],["Fifth & more",0,7]]');
    const received = new URLSearchParams(query.toString());
    expect(ExtractTuningFilters.extract(received, "degree_filters")).toEqual(filters);
  });

  it("leaves the URL without filters when the tuning has none, and ignores bad text", () => {
    const query = new URLSearchParams();
    ExtractTuningFilters.insert(query, "degree_filters", []);
    expect(query.has("degree_filters")).toBe(false);
    expect(ExtractTuningFilters.extract(new URLSearchParams("degree_filters=%5Bbroken"), "degree_filters")).toEqual([]);
  });
});
