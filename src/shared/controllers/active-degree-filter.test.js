import { beforeEach, describe, expect, it } from "vitest";
import {
  DEGREE_FILTER_SELECTED_KEY, controllerDegreeFilter, includeZeroFor, migrateDegreeFilterSettings,
} from "./active-degree-filter.js";

describe("controllerDegreeFilter", () => {
  const active = { degree_filter_mode: "filter", degree_filter: "0,4,7" };

  it("gives each controller the one active filter unless it is switched off there", () => {
    expect(controllerDegreeFilter(active, "lumatone")).toEqual({ mode: "filter", filter: "0,4,7" });
    expect(controllerDegreeFilter(active, "hakenaudio")).toEqual({ mode: "filter", filter: "0,4,7" });
    expect(controllerDegreeFilter({ ...active, lumatone_apply_degree_filter: false }, "lumatone"))
      .toEqual({ mode: "all", filter: "" });
    expect(controllerDegreeFilter({ ...active, hakenaudio_apply_raster_filter: false }, "hakenaudio"))
      .toEqual({ mode: "all", filter: "" });
    expect(controllerDegreeFilter({ degree_filter_mode: "all", degree_filter: "0,4" }, "lumatone"))
      .toEqual({ mode: "all", filter: "" });
  });

  it("reads Include Degree 0 per controller", () => {
    const settings = { lumatone_degree_filter_include_zero: true, hakenaudio_raster_filter_include_zero: false };
    expect(includeZeroFor(settings, "lumatone")).toBe(true);
    expect(includeZeroFor(settings, "hakenaudio")).toBe(false);
    expect(includeZeroFor(settings, "generic")).toBe(false);
  });
});

describe("migrateDegreeFilterSettings", () => {
  beforeEach(() => localStorage.clear());

  it("takes the Lumatone's active filter first and removes the old keys", () => {
    localStorage.setItem("lumatone_degree_filter_mode", "filter");
    localStorage.setItem("lumatone_degree_filter", "0,4,7");
    localStorage.setItem("hexatone_lumatone_color_filter_selected", "Triad");
    localStorage.setItem("lumatone_degree_filter_snapshots", "true");
    localStorage.setItem("lumatone_degree_filter_send_with_snapshot", "true");
    localStorage.setItem("lumatone_degree_filter_include_zero", "true");
    localStorage.setItem("hakenaudio__layout2d__hakenaudio_raster_filter_mode", "filter");
    localStorage.setItem("hakenaudio__layout2d__hakenaudio_raster_filter", "0,7");
    migrateDegreeFilterSettings();
    expect(localStorage.getItem("degree_filter_mode")).toBe("filter");
    expect(localStorage.getItem("degree_filter")).toBe("0,4,7");
    expect(localStorage.getItem(DEGREE_FILTER_SELECTED_KEY)).toBe("Triad");
    expect(localStorage.getItem("degree_filter_snapshots")).toBe("true");
    expect(localStorage.getItem("degree_filter_send_with_snapshot")).toBe("true");
    // Include Degree 0 keeps its per-controller key.
    expect(localStorage.getItem("lumatone_degree_filter_include_zero")).toBe("true");
    for (const key of ["lumatone_degree_filter_mode", "lumatone_degree_filter", "hexatone_lumatone_color_filter_selected",
      "hakenaudio__layout2d__hakenaudio_raster_filter_mode", "hakenaudio__layout2d__hakenaudio_raster_filter"])
      expect(localStorage.getItem(key)).toBeNull();
  });

  it("falls back to the Continuum's filter and turns Lumatone dark mode into its own setting", () => {
    localStorage.setItem("lumatone_degree_filter_mode", "dark");
    localStorage.setItem("hakenaudio_hakenaudio_raster_filter_mode", "filter");
    localStorage.setItem("hakenaudio_hakenaudio_raster_filter", "0,7");
    localStorage.setItem("hexatone_continuum_raster_filter_selected", "Fifth");
    localStorage.setItem("hakenaudio__bypass__hakenaudio_raster_filter_snapshots", "true");
    migrateDegreeFilterSettings();
    expect(localStorage.getItem("degree_filter")).toBe("0,7");
    expect(localStorage.getItem(DEGREE_FILTER_SELECTED_KEY)).toBe("Fifth");
    expect(localStorage.getItem("lumatone_degree_filter_dark")).toBe("true");
    expect(localStorage.getItem("degree_filter_snapshots")).toBe("true");
  });

  it("runs once", () => {
    migrateDegreeFilterSettings();
    localStorage.setItem("lumatone_degree_filter_mode", "filter");
    localStorage.setItem("lumatone_degree_filter", "1");
    migrateDegreeFilterSettings();
    expect(localStorage.getItem("degree_filter")).toBeNull();
  });
});
