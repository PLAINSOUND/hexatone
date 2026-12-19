// One whole-token grammar for editors, Scala import and exact notation.
// No fraction construction or prime factorisation on the cents-only path.
const ratio = /^(\d+)\s*\/\s*(\d+)$/;
const edo = /^([+-]?\d+)\s*\\\s*(\d+)$/;
const decimal = /^[+-]?(?:\d+\.\d*|\.\d+)$/;
const integer = /^\d+$/;

export function parseIntervalToken(source) {
  if (typeof source !== "string") return null;
  const text = source.trim();
  if (text === "0" || decimal.test(text)) {
    const cents = Number(text);
    return Number.isFinite(cents) ? { kind: "cents", cents } : null;
  }
  const division = edo.exec(text);
  if (division) {
    const steps = Number(division[1]);
    const divisions = Number(division[2]);
    if (!Number.isSafeInteger(steps) || !Number.isSafeInteger(divisions) || !divisions) return null;
    return { kind: "edo", steps, divisions, cents: steps * 1200 / divisions };
  }
  const fraction = ratio.exec(text);
  if (!fraction && !integer.test(text)) return null;
  const numerator = Number(fraction ? fraction[1] : text);
  const denominator = fraction ? Number(fraction[2]) : 1;
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) ||
      !numerator || !denominator) return null;
  return { kind: fraction ? "ratio" : "integer", numerator, denominator };
}

export function classifyIntervalText(source) {
  return parseIntervalToken(source)?.kind ?? "unknown";
}

export function tokenCents(token) {
  if (!token) return NaN;
  return token.cents ?? (1200 * Math.log(token.numerator / token.denominator)) / Math.log(2);
}
