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
  const kind = fraction ? "ratio" : "integer";
  const numerator = Number(fraction ? fraction[1] : text);
  const denominator = fraction ? Number(fraction[2]) : 1;
  if (Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator)) {
    return numerator && denominator ? { kind, numerator, denominator } : null;
  }
  // Scala allows terms past 2^53 (high powers of 3, say). They stay a ratio
  // with BigInt terms and exact-enough cents, but take no exact arithmetic.
  const big = [fraction ? fraction[1] : text, fraction ? fraction[2] : "1"].map(BigInt);
  if (!big[0] || !big[1]) return null;
  return { kind, numerator: big[0], denominator: big[1], cents: 1200 * (log2BigInt(big[0]) - log2BigInt(big[1])) };
}

// log2 of a positive BigInt: the top 53 bits through Math.log2, plus the shift.
function log2BigInt(value) {
  const shift = Math.max(0, value.toString(2).length - 53);
  return shift + Math.log2(Number(value >> BigInt(shift)));
}

export function classifyIntervalText(source) {
  return parseIntervalToken(source)?.kind ?? "unknown";
}

export function tokenCents(token) {
  if (!token) return NaN;
  return token.cents ?? (1200 * Math.log(token.numerator / token.denominator)) / Math.log(2);
}
