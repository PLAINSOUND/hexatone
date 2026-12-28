import { parseIntervalToken } from "./interval-syntax.js";
export { classifyIntervalText } from "./interval-syntax.js";
// This module owns exact interval parsing and monzo conversion for Hexatone.
// It is the core tuning syntax layer used by workspace parsing, HEJI logic,
// rationalisation, and export, independent of UI or live playback state.

import {
  Fraction,
  PRIMES,
  monzoToCents,
  primeLimit as xenPrimeLimit,
  toMonzo,
} from "xen-dev-utils";

export const DEFAULT_MONZO_BASIS = [2, 3, 5, 7, 11, 13, 17, 19, 23];

export const EXTENDED_MONZO_BASIS = [
  2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59,
];

// Canonical exact basis for future HEJI / modulation work.
export const CANONICAL_MONZO_BASIS = EXTENDED_MONZO_BASIS;

function cloneBasis(basis) {
  return [...basis];
}

function isBasisPrefixOfPrimes(basis) {
  return basis.every((prime, index) => PRIMES[index] === prime);
}

function fractionFromRatioParts(numerator, denominator) {
  return new Fraction(Number(numerator), Number(denominator));
}

function unityFraction() {
  return new Fraction(1, 1);
}

function multiplyPrimePower(acc, prime, power) {
  if (!power) return acc;
  const factor = new Fraction(Number(prime), 1).pow(Math.abs(power));
  return power > 0 ? acc.mul(factor) : acc.div(factor);
}

export function residualFractionFromMonzo(fullMonzo, basis = CANONICAL_MONZO_BASIS) {
  const residual = fullMonzo.slice(basis.length);
  if (!residual.length || residual.every((power) => power === 0)) return null;

  let out = unityFraction();
  for (let index = 0; index < residual.length; index += 1) {
    out = multiplyPrimePower(out, PRIMES[basis.length + index], residual[index]);
  }
  return out;
}

export function expandMonzoToBasis(fullMonzo, basis = CANONICAL_MONZO_BASIS) {
  if (!isBasisPrefixOfPrimes(basis)) {
    throw new Error("Monzo basis must be a prefix of xen-dev-utils PRIMES.");
  }
  const projected = new Array(basis.length).fill(0);
  for (let index = 0; index < basis.length; index += 1) {
    projected[index] = fullMonzo[index] ?? 0;
  }
  return projected;
}

export function monzoToFractionOnBasis(monzo, basis = CANONICAL_MONZO_BASIS) {
  let out = unityFraction();
  for (let index = 0; index < basis.length; index += 1) {
    out = multiplyPrimePower(out, basis[index], monzo[index] ?? 0);
  }
  return out;
}

export function monzoFitsSafeIntegerFraction(monzo, basis = CANONICAL_MONZO_BASIS) {
  // Math.log cannot tell 2^53 from MAX_SAFE_INTEGER (2^53 − 1): keep a margin
  // so a numerator or denominator of 2^53 fails here, not in Fraction.
  const limit = Math.log(Number.MAX_SAFE_INTEGER) - 1e-9;
  let numeratorLog = 0;
  let denominatorLog = 0;
  for (let index = 0; index < basis.length; index += 1) {
    const exponent = Number(monzo?.[index] ?? 0);
    if (!Number.isFinite(exponent) || !Number.isInteger(exponent)) return false;
    const contribution = Math.abs(exponent) * Math.log(basis[index]);
    if (exponent > 0) numeratorLog += contribution;
    else denominatorLog += contribution;
    if (numeratorLog > limit || denominatorLog > limit) return false;
  }
  return true;
}

export function monzoToSafeFractionOnBasis(monzo, basis = CANONICAL_MONZO_BASIS) {
  if (!monzoFitsSafeIntegerFraction(monzo, basis)) return null;
  return monzoToFractionOnBasis(monzo, basis);
}

export function monzoToCentsOnBasis(monzo, basis = CANONICAL_MONZO_BASIS) {
  if (!isBasisPrefixOfPrimes(basis)) {
    throw new Error("Monzo basis must be a prefix of xen-dev-utils PRIMES.");
  }
  return monzoToCents(monzo);
}

export function ratioToMonzoParts(ratio, basis = CANONICAL_MONZO_BASIS) {
  const fullMonzo = toMonzo(ratio);
  const monzo = expandMonzoToBasis(fullMonzo, basis);
  const residual = residualFractionFromMonzo(fullMonzo, basis);
  return {
    basis: cloneBasis(basis),
    monzo,
    residual,
    fullMonzo,
  };
}

export function parseExactInterval(sourceText, options = {}) {
  const basis = options.basis ?? CANONICAL_MONZO_BASIS;
  const token = parseIntervalToken(sourceText);
  const kind = token?.kind ?? "unknown";
  // BigInt terms (past 2^53) carry cents only: no exact ratio arithmetic.
  if ((kind === "ratio" || kind === "integer") && typeof token.numerator === "number") {
    const ratio = fractionFromRatioParts(token.numerator, token.denominator);
    const { monzo, residual, fullMonzo } = ratioToMonzoParts(ratio, basis);
    return {
      sourceText,
      kind,
      exact: true,
      cents: monzoToCents(fullMonzo),
      ratio,
      monzo,
      basis: cloneBasis(basis),
      residual,
      edo: null,
      primeLimit: xenPrimeLimit(ratio),
    };
  }

  return {
    sourceText,
    kind,
    exact: false,
    cents: token?.cents ?? null,
    ratio: null,
    monzo: null,
    basis: cloneBasis(basis),
    residual: null,
    edo: kind === "edo" ? { steps: token.steps, edo: token.divisions } : null,
    primeLimit: null,
  };
}

export function intervalToCents(interval) {
  return interval?.cents ?? null;
}

export function intervalHasExactMonzo(interval) {
  return Array.isArray(interval?.monzo);
}

export function intervalResidualToString(interval) {
  return interval?.residual ? interval.residual.toFraction() : null;
}
