import { expect, it } from "vitest";
import { adjacentRecord, bindingLabel, bindingMenuNames, menuTargets } from "./workspace-bindings.js";

it.each(["sound", "builtin", "user"].map(group => [group, bindingMenuNames[group]]))("identifies the %s menu in both directions and in existing assignments", (group, menu) => {
  const choices = menuTargets(group);
  expect(choices.map(choice => choice.label)).toEqual([menu + ": Next", menu + ": Previous"]);
  for (const choice of choices) expect(bindingLabel({ ...choice, label: "Old label" })).toBe(choice.label);
});

it("wraps within the chosen library and enters it from either end", () => {
  const records = ["A", "B"];
  expect(adjacentRecord(records, 1, "next")).toBe("A");
  expect(adjacentRecord(records, 0, "previous")).toBe("B");
  expect(adjacentRecord(records, -1, "previous")).toBe("B");
  expect(adjacentRecord([], -1, "next")).toBeUndefined();
});

it.each([["builtin:0", "Default", "builtin"], ["user:My: Organ", "My: Organ", "user"]])(
  "offers named recall before stepping for sound selection %s", (value, name, library) => {
    const options = menuTargets("sound", value, name);
    expect(options.map(option => option.label)).toEqual([
      "Recall User Sound · " + name, "User Sounds Menu: Next", "User Sounds Menu: Previous",
    ]);
    expect(options[0].id).toBe(`recall:${library}:${name}`);
  },
);

it("offers all three OCT actions in the same binding menu", () => {
  expect(menuTargets("octave").map(option => option.id)).toEqual([
    "recall:canvas:octave-down", "recall:canvas:octave-state", "recall:canvas:octave-up",
  ]);
});

it("offers Prev and Next for the chosen one-based modulation slot", () => {
  expect(menuTargets("modulation", "3").map(({ id, label }) => [id, label])).toEqual([
    ["recall:modulation:3:prev", "Modulation History 3: Prev"],
    ["recall:modulation:3:next", "Modulation History 3: Next"],
  ]);
});
