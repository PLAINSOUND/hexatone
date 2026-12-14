import { beforeEach, expect, it, vi } from "vitest";
import { rememberFilterSelection, resolveFilterBinding, resolveSnapshotFilter } from "./filter-keybindings.js";
import { writeContinuumRasterFilterLibrary } from "./continuum-raster-filters.js";
import { writeLumatoneColorFilterLibrary } from "./lumatone-color-filters.js";
import { applyMidiBindingSetting, readMidiBindingSetting } from "../input/midi-setting-bindings.js";
import { menuTargets } from "../input/workspace-bindings.js";

beforeEach(() => localStorage.clear());

it.each([
  ["lumatone", "lumatone_degree_filter"],
  ["hakenaudio", "hakenaudio_raster_filter"],
])("recalls and steps through %s filters without a mounted menu", (group, prefix) => {
  // Filters belong to the tuning: the same list serves both controllers.
  const settings = { [prefix + "_snapshots"]: true, fundamental: 440,
    degree_filters: [{ name: "Third: fifth", degrees: [2, 4] }] };
  const snapshots = [{ notes: [{ frequency: 440 }] }];
  const tuning = { scale: [0, 700], equivInterval: 1200 };
  const run = (action, value) => {
    const choice = resolveFilterBinding(group, action, value, settings, snapshots, tuning);
    if (choice) {
      rememberFilterSelection(choice.selectionKey, choice.name);
      Object.assign(settings, choice.updates);
    }
    return choice;
  };
  expect(menuTargets(group, "Third: fifth").map(t => t.id)).toEqual([
    `recall:filter:${group}:select:Third: fifth`, `recall:filter:${group}:next`, `recall:filter:${group}:previous`,
  ]);
  // Menu order: All Degrees, (All Keys Dark), the tuning's filters, then snapshot filters.
  expect(run("select", "Third: fifth").updates[prefix]).toBe("2,4");
  expect(run("next").name).toBe("Snapshot 1");
  expect(run("next").name).toBe("all");
  expect(run("previous").name).toBe("Snapshot 1");
  expect(run("previous").name).toBe("Third: fifth");
  expect(run("previous").name).toBe(group === "lumatone" ? "dark" : "all");
  expect(run("custom", "4,2").updates[prefix]).toBe("2,4");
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

it("resolves one snapshot's filter for Send with Snapshot", () => {
  const settings = { fundamental: 440, reference_degree: 0 };
  const tuning = { scale: [0, 400, 700], equivInterval: 1200 };
  const snapshots = [
    { notes: [{ frequency: 440 }, { frequency: 440 * 2 ** (7 / 12) }] },
    { notes: [] },
  ];
  expect(resolveSnapshotFilter("lumatone", 0, settings, snapshots, tuning)).toEqual({
    selectionKey: "hexatone_lumatone_color_filter_selected",
    name: "Snapshot 1",
    updates: { lumatone_degree_filter_mode: "filter", lumatone_degree_filter: "0,2" },
  });
  // No mappable notes or no snapshot: the current filter stays.
  expect(resolveSnapshotFilter("lumatone", 1, settings, snapshots, tuning)).toBeUndefined();
  expect(resolveSnapshotFilter("lumatone", 5, settings, snapshots, tuning)).toBeUndefined();
  expect(resolveSnapshotFilter("exquis", 0, settings, snapshots, tuning)).toBeUndefined();
});

it.each([
  ["lumatone", "lumatone_degree_filter", writeLumatoneColorFilterLibrary],
  ["hakenaudio", "hakenaudio_raster_filter", writeContinuumRasterFilterLibrary],
])("steps from the tuning's %s filters to the older global ones", (group, prefix, write) => {
  write([{ name: "Third: fifth", filter: "1" }]);
  const settings = { degree_filters: [{ name: "Third: fifth", degrees: [2, 4] }] };
  const tuning = { scale: [0, 700], equivInterval: 1200 };
  const select = resolveFilterBinding(group, "select", "Third: fifth", settings, [], tuning);
  expect(select.updates[prefix]).toBe("2,4");
  rememberFilterSelection(select.selectionKey, select.name);
  Object.assign(settings, select.updates);
  const next = resolveFilterBinding(group, "next", undefined, settings, [], tuning);
  expect(next).toMatchObject({ name: "legacy:Third: fifth", updates: { [prefix]: "1" } });
});
