import { fireEvent, render, screen } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ScaleDegreeFilters from "./scale-degree-filters.jsx";
import { LUMATONE_COLOR_FILTER_LIBRARY_KEY } from "../shared/controllers/lumatone-color-filters.js";
import { CONTINUUM_RASTER_FILTER_LIBRARY_KEY } from "../shared/controllers/continuum-raster-filters.js";
import { DEGREE_FILTER_SELECTED_KEY } from "../shared/controllers/active-degree-filter.js";

const twelve = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100];

// Settings and the tuning's filters live in state, as in the app.
function renderFilters({ filters = [{ name: "Subset", degrees: [0, 4] }], settings = {}, snapshots = [], includeZero } = {}) {
  const onSave = vi.fn();
  const onDegreeFilterChange = vi.fn();
  function Live() {
    const [state, setState] = useState({ degree_filter_mode: "all", degree_filter: "", ...settings });
    const [list, setList] = useState(filters);
    return (
      <ScaleDegreeFilters
        settings={{ ...state, degree_filters: list }}
        snapshots={snapshots}
        includeZero={includeZero}
        onSaveTuningFilters={(next) => { onSave(next); setList(next); }}
        onDegreeFilterChange={(updates) => {
          onDegreeFilterChange(updates);
          setState((current) => ({ ...current, ...updates }));
        }}
      />
    );
  }
  render(<Live />);
  return { onSave, onDegreeFilterChange };
}

const menu = () => screen.getByRole("combobox", { name: "Scale Degree Filters" });
const nameField = () => screen.getByLabelText("Scale degree filter name");
const degreesField = () => screen.getByLabelText("Scale degree filter scale degrees");
const button = (name) => screen.getByRole("button", { name });
const optionLabels = () => [...menu().querySelectorAll("option")].map((option) => option.textContent);

describe("ScaleDegreeFilters", () => {
  beforeEach(() => localStorage.clear());

  it("shows the menu, name and degree fields with Save and Save as new", () => {
    renderFilters();
    expect(screen.getByText("Scale Degree Filters")).toBeTruthy();
    expect(optionLabels()).toEqual(["All Degrees", "──────── User Filters ────────", "Subset"]);
    expect(screen.getByText("Filter Name")).toBeTruthy();
    expect(screen.getByText("Filtered Scale Degrees")).toBeTruthy();
    expect(button("Save as new")).toBeTruthy();
    expect(button("Save").disabled).toBe(true);
  });

  it("makes a chosen filter the one active filter", () => {
    const { onDegreeFilterChange } = renderFilters({ filters: [{ name: "Triad", degrees: [7, 0, 4] }] });
    fireEvent.change(menu(), { target: { value: "Triad" } });
    expect(onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_mode: "filter", degree_filter: "0,4,7" });
    expect(localStorage.getItem(DEGREE_FILTER_SELECTED_KEY)).toBe("Triad");
    expect(degreesField().value).toBe("0,4,7");
    fireEvent.change(menu(), { target: { value: "all" } });
    expect(onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_mode: "all", degree_filter: "" });
    expect(degreesField().value).toBe("");
  });

  it("saves as new under the next free User Filter number and selects it", () => {
    const { onSave } = renderFilters({ filters: [{ name: "User Filter 1", degrees: [0] }, { name: "User Filter 3", degrees: [4] }] });
    expect(nameField().placeholder).toBe("User Filter 2");
    fireEvent.input(degreesField(), { target: { value: "0, 7" } });
    fireEvent.click(button("Save as new"));
    expect(onSave.mock.lastCall[0].map((entry) => entry.name)).toEqual(["User Filter 1", "User Filter 3", "User Filter 2"]);
    expect(menu().value).toBe("User Filter 2");
    expect(nameField().value).toBe("User Filter 2");
    expect(button("Delete")).toBeTruthy();
  });

  it("saves edits and a rename into the selected filter", () => {
    const { onSave } = renderFilters();
    fireEvent.change(menu(), { target: { value: "Subset" } });
    expect(nameField().value).toBe("Subset");
    fireEvent.input(degreesField(), { target: { value: "0, 7" } });
    fireEvent.keyDown(degreesField(), { key: "Enter" });
    // The edited filter stays selected until it is saved or reverted.
    expect(menu().value).toBe("Subset");
    fireEvent.input(nameField(), { target: { value: "Fifth" } });
    fireEvent.click(button("Save"));
    expect(onSave.mock.lastCall[0]).toEqual([{ name: "Fifth", degrees: [0, 7] }]);
    expect(menu().value).toBe("Fifth");
    expect(button("Save").disabled).toBe(true);
  });

  it("refuses a name another filter uses", () => {
    const { onSave } = renderFilters({ filters: [{ name: "Subset", degrees: [0, 4] }, { name: "Other", degrees: [2] }] });
    fireEvent.change(menu(), { target: { value: "Subset" } });
    fireEvent.input(nameField(), { target: { value: "Other" } });
    expect(screen.getByText("Name already used")).toBeTruthy();
    expect(button("Save").disabled).toBe(true);
    expect(button("Save as new").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("asks inline before Clear All, in place of the save buttons", () => {
    const { onSave } = renderFilters();
    fireEvent.click(button("Clear All"));
    expect(screen.getByText("Clear all user filters?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save as new" })).toBeNull();
    fireEvent.click(button("Cancel"));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(button("Clear All"));
    fireEvent.click(button("Yes, clear"));
    expect(onSave).toHaveBeenLastCalledWith([]);
    expect(screen.queryByRole("button", { name: "Clear All" })).toBeNull();
  });

  it("offers to trim filters after the scale shrinks, deleting any left empty", () => {
    const { onSave } = renderFilters({ settings: { scale: twelve }, filters: [
      { name: "Keep", degrees: [0, 4] }, { name: "Mixed", degrees: [0, 13] }, { name: "Gone", degrees: [14] },
    ] });
    expect(screen.getByText("2 filters use degrees above 11")).toBeTruthy();
    fireEvent.click(button("Trim"));
    fireEvent.click(button("Yes, trim"));
    expect(onSave).toHaveBeenLastCalledWith([{ name: "Keep", degrees: [0, 4] }, { name: "Mixed", degrees: [0] }]);
    expect(screen.queryByText(/degrees above/)).toBeNull();
  });

  it("lists older filters of both controllers once and moves one into the tuning", () => {
    localStorage.setItem(LUMATONE_COLOR_FILTER_LIBRARY_KEY, JSON.stringify([{ name: "Old", degrees: [2] }]));
    localStorage.setItem(CONTINUUM_RASTER_FILTER_LIBRARY_KEY,
      JSON.stringify([{ name: "Old", degrees: [3] }, { name: "Raster", degrees: [1] }]));
    const { onSave } = renderFilters();
    expect(optionLabels()).toEqual([
      "All Degrees", "──────── User Filters ────────", "Subset",
      "──── Older filters (all tunings) ────", "Old", "Raster",
    ]);
    fireEvent.change(menu(), { target: { value: "legacy:Old" } });
    expect(nameField().value).toBe("Old");
    fireEvent.click(button("Save as new"));
    expect(onSave.mock.lastCall[0]).toEqual([{ name: "Subset", degrees: [0, 4] }, { name: "Old", degrees: [2] }]);
    expect(JSON.parse(localStorage.getItem(LUMATONE_COLOR_FILTER_LIBRARY_KEY))).toEqual([]);
    expect(JSON.parse(localStorage.getItem(CONTINUUM_RASTER_FILTER_LIBRARY_KEY))).toEqual([{ name: "Raster", degrees: [1] }]);
    expect(optionLabels().slice(-2)).toEqual(["──── Older filters (all tunings) ────", "Raster"]);
  });

  it("reorders the tuning's filters", () => {
    localStorage.setItem(DEGREE_FILTER_SELECTED_KEY, "Second");
    renderFilters({
      filters: [{ name: "First", degrees: [0] }, { name: "Second", degrees: [7] }],
      settings: { degree_filter_mode: "filter", degree_filter: "7" },
    });
    fireEvent.click(button("Move filter up"));
    expect(optionLabels()).toEqual(["All Degrees", "──────── User Filters ────────", "Second", "First"]);
  });

  it("adds snapshot filters when Auto-Generate is on, using the controller's degree-0 choice", () => {
    const snapshots = [{ id: 1, notes: [{ midicents: 64 }, { midicents: 67 }] }];
    const settings = { scale: twelve, equivInterval: 1200, reference_degree: 9, fundamental: 440 };
    const { onDegreeFilterChange } = renderFilters({ filters: [], settings, snapshots, includeZero: true });
    expect(optionLabels()).toEqual(["All Degrees"]);
    expect(screen.queryByLabelText("Select with Snapshot")).toBeNull();
    fireEvent.click(screen.getByLabelText("Auto-Generate from Snapshots"));
    expect(onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_snapshots: true });
    expect(optionLabels()).toEqual(["All Degrees", "──────── Snapshots ────────", "Snapshot 1"]);
    fireEvent.change(menu(), { target: { value: "__snapshot__:1" } });
    expect(onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_mode: "filter", degree_filter: "0,4,7" });
    fireEvent.click(screen.getByLabelText("Select with Snapshot"));
    expect(onDegreeFilterChange).toHaveBeenLastCalledWith({ degree_filter_send_with_snapshot: true });
  });
});
