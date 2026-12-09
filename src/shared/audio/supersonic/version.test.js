import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SUPERSONIC_VERSION } from "./version.js";

// Tests run from the repository root, as other repository-file tests assume.
const read = (path) => JSON.parse(readFileSync(`vendor/supersonic/${path}`, "utf8"));

describe("SUPERSONIC_VERSION", () => {
  it("matches the vendored client, core and manifest", () => {
    const majorMinor = (version) => version.split(".").slice(0, 2).join(".");
    expect(majorMinor(read("client/package.json").version)).toBe(SUPERSONIC_VERSION);
    expect(majorMinor(read("core/package.json").version)).toBe(SUPERSONIC_VERSION);
    expect(majorMinor(read("manifest.json").version)).toBe(SUPERSONIC_VERSION);
  });
});
