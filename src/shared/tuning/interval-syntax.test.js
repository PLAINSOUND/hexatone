import { describe, expect, it } from "vitest";
import { parseExactInterval } from "./interval.js";
import { normaliseHejiAnchorRatio, parseScale, parseScalaInterval, scalaToCents } from "./parse-scale.js";
import { parseCalculatorInterval } from "../../calc_tab/runtime.js";
import { normaliseSequencePlaybackPitchInput, parseSequencePlaybackPitchInput } from "../../sequencer_tab/transport/playback-modifiers-runtime.js";

describe("shared Scala grammar", () => {
  it("reads a ratio with terms past 2^53 as cents, without exact arithmetic", () => {
    // 3^41 / 2^64: the 41-fifth comma above 2^65, about 19.84 cents.
    const text = `${3n ** 41n}/${2n ** 64n}`;
    const cents = 1200 * (41 * Math.log2(3) - 64);
    expect(scalaToCents(text)).toBeCloseTo(cents, 9);
    expect(parseScalaInterval(text).valid).toBe(true);
    expect(parseExactInterval(text)).toMatchObject({ kind: "ratio", exact: false, ratio: null });
    expect(parseExactInterval(text).cents).toBeCloseTo(cents, 9);
    expect(normaliseSequencePlaybackPitchInput(`${2n ** 60n}`)).toBe(`${2n ** 60n}/1`);
  });

  it.each(["3/2x", "700.5abc", "1/0", "0/1", "3/2/1", "7\\0", "-28/27", "1.2.3"])(
    "rejects the whole invalid entry %s across editors", text => {
      expect(scalaToCents(text)).toBeNaN();
      expect(parseExactInterval(text).kind).toBe("unknown");
      expect(parseCalculatorInterval(text).valid).toBe(false);
      expect(parseSequencePlaybackPitchInput(text)).toBeNull();
      expect(normaliseHejiAnchorRatio(text)).toBeNull();
      expect(parseScalaInterval(text, "bend").valid).toBe(false);
    },
  );

  it.each(["3/2", "27/28", "700.", "-1.25", "7\\12", "0", "2"])(
    "agrees on the pitch of %s", text => {
      const expected = scalaToCents(text);
      expect(parseExactInterval(text).cents).toBeCloseTo(expected, 9);
      expect(parseScalaInterval(text, "bend").cents).toBeCloseTo(expected, 9);
      expect(parseSequencePlaybackPitchInput(text)).toBeCloseTo(expected, 9);
    },
  );

  it("keeps labels and colours separate from Scala file pitches", () => {
    const data = parseScale("Example\n2\n3/2 Perfect Fifth #BADA55\n2/1");
    expect(data.scale).toEqual(["3/2", "2/1"]);
    expect(data.labels[0]).toBe("Perfect Fifth");
    expect(data.colors[0]).toBe("#bada55");
  });
});
