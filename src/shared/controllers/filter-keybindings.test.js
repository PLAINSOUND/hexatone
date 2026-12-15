import { beforeEach, expect, it, vi } from "vitest";
import { rememberFilterSelection, resolveFilterBinding, resolveSnapshotFilter } from "./filter-keybindings.js";
import { writeContinuumRasterFilterLibrary } from "./continuum-raster-filters.js";
import { writeLumatoneColorFilterLibrary } from "./lumatone-color-filters.js";
import { applyMidiBindingSetting, readMidiBindingSetting } from "../input/midi-setting-bindings.js";
import { menuTargets } from "../input/workspace-bindings.js";

beforeEach(() => localStorage.clear());

it.each(["degree", "lumatone", "hakenaudio"])("offers recall targets for the %s menu", (group) => {
  expect(menuTargets(group, "Third: fifth").map(t => t.id)).toEqual([
    `recall:filter:${group}:select:Third: fifth`, `recall:filter:${group}:next`, `recall:filter:${group}:previous`,
  ]);
});

it("recalls and steps through the one active filter without a mounted menu", () => {
  const settings = { degree_filter_snapshots: true, fundamental: 440,
    degree_filters: [{ name: "Third: fifth", degrees: [2, 4] }] };
  const snapshots = [{ notes: [{ frequency: 440 }] }];
  const tuning = { scale: [0, 700], equivInterval: 1200 };
  const run = (action, value) => {
    const choice = resolveFilterBinding(action, value, settings, snapshots, tuning);
    if (choice) {
      rememberFilterSelection(choice.selectionKey, choice.name);
      Object.assign(settings, choice.updates);
    }
    return choice;
  };
  // Menu order: All Degrees, the tuning's filters, then snapshot filters.
  expect(run("select", "Third: fifth").updates).toEqual({ degree_filter_mode: "filter", degree_filter: "2,4" });
  expect(run("next").name).toBe("Snapshot 1");
  expect(run("next").name).toBe("all");
  expect(run("previous").name).toBe("Snapshot 1");
  expect(run("previous").name).toBe("Third: fifth");
  expect(run("previous").name).toBe("all");
  expect(run("custom", "4,2").updates.degree_filter).toBe("2,4");
  expect(run("select", "Missing")).toBeUndefined();
});

it("uses the slider units for Lumatone LEDs and boolean state for bypass", () => {
  const onChange = vi.fn();
  applyMidiBindingSetting("lumatone_led_brightness", 150, onChange);
  expect(onChange).toHaveBeenCalledWith("lumatone_led_brightness", 1.5);
  expect(readMidiBindingSetting("lumatone_led_brightness", { lumatone_led_brightness: 1.5 })).toBe(150);
  applyMidiBindingSetting("midiin_bend_bypass", 1, onChange);
  expect(onChange).toHaveBeenCalledWith("midiin_bend_bypass", true);
});

it("resolves one snapshot's filter for Select with Snapshot, with the controller's degree-0 choice", () => {
  const settings = { fundamental: 440, reference_degree: 0 };
  const tuning = { scale: [0, 400, 700], equivInterval: 1200 };
  const fifth = 440 * 2 ** (7 / 12);
  const snapshots = [
    { notes: [{ frequency: 440 }, { frequency: fifth }] },
    { notes: [] },
    { notes: [{ frequency: fifth }] },
  ];
  expect(resolveSnapshotFilter(0, settings, snapshots, tuning)).toEqual({
    selectionKey: "hexatone_degree_filter_selected",
    name: "Snapshot 1",
    updates: { degree_filter_mode: "filter", degree_filter: "0,2" },
  });
  expect(resolveSnapshotFilter(2, settings, snapshots, tuning).updates.degree_filter).toBe("2");
  expect(resolveSnapshotFilter(2, settings, snapshots, tuning, { includeZero: true }).updates.degree_filter)
    .toBe("0,2");
  // No mappable notes or no snapshot: the current filter stays.
  expect(resolveSnapshotFilter(1, settings, snapshots, tuning)).toBeUndefined();
  expect(resolveSnapshotFilter(5, settings, snapshots, tuning)).toBeUndefined();
});

it("steps from the tuning's filters to the older global ones of both controllers", () => {
  writeLumatoneColorFilterLibrary([{ name: "Third: fifth", filter: "1" }]);
  writeContinuumRasterFilterLibrary([{ name: "Third: fifth", filter: "3" }, { name: "Raster", filter: "0,1" }]);
  const settings = { degree_filters: [{ name: "Third: fifth", degrees: [2, 4] }] };
  const tuning = { scale: [0, 700], equivInterval: 1200 };
  const step = (action, value) => {
    const choice = resolveFilterBinding(action, value, settings, [], tuning);
    rememberFilterSelection(choice.selectionKey, choice.name);
    Object.assign(settings, choice.updates);
    return choice;
  };
  expect(step("select", "Third: fifth").updates.degree_filter).toBe("2,4");
  // An older name kept by both controllers is listed once, the Lumatone's first.
  expect(step("next")).toMatchObject({ name: "legacy:Third: fifth", updates: { degree_filter: "1" } });
  expect(step("next")).toMatchObject({ name: "legacy:Raster", updates: { degree_filter: "0,1" } });
});
