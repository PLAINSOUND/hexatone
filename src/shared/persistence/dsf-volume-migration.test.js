import { expect, it } from "vitest";
import { migrateDsfVolumeSetting } from "./dsf-volume-migration.js";

const storage = values => {
  const map = new Map(Object.entries(values));
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), map };
};

it("converts the stored DSF Volume level to its fader position once", () => {
  const store = storage({ dsf_volume: "0.0875" });
  migrateDsfVolumeSetting(store);
  expect(Number(store.map.get("dsf_volume"))).toBeCloseTo(0.5, 12);
  migrateDsfVolumeSetting(store);
  expect(Number(store.map.get("dsf_volume"))).toBeCloseTo(0.5, 12);
});

it("leaves an unset DSF Volume to the default", () => {
  const store = storage({});
  migrateDsfVolumeSetting(store);
  expect(store.map.has("dsf_volume")).toBe(false);
  expect(store.map.get("hexatone_dsf_volume_fader")).toBe("true");
});
