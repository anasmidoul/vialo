/**
 * Exact money arithmetic for the fare engine.
 *
 * Prices are integer cents. Derived amounts (a tenth of a 10-journey card, a 90-day pass spread over
 * 30 days) are kept as exact fractions of a cent (`CentsRatio`) and are rounded only when presented:
 * half-up to whole cents (all amounts here are non-negative), e.g. 4550/3 = 1516.67 → 1517 → "€15.17".
 */

/** An exact non-negative amount of cents: num/den, den > 0, reduced. */
export interface CentsRatio {
  num: number;
  den: number;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

export function ratio(num: number, den = 1): CentsRatio {
  if (!Number.isInteger(num) || !Number.isInteger(den) || den === 0) {
    throw new Error(`invalid cents ratio ${num}/${den}`);
  }
  if (den < 0) {
    num = -num;
    den = -den;
  }
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
}

export function add(a: CentsRatio, b: CentsRatio): CentsRatio {
  return ratio(a.num * b.den + b.num * a.den, a.den * b.den);
}

export function sub(a: CentsRatio, b: CentsRatio): CentsRatio {
  return ratio(a.num * b.den - b.num * a.den, a.den * b.den);
}

export function mul(a: CentsRatio, k: number, d = 1): CentsRatio {
  return ratio(a.num * k, a.den * d);
}

export function cmp(a: CentsRatio, b: CentsRatio): number {
  return a.num * b.den - b.num * a.den;
}

/** Half-up rounding to whole cents (presentation only). Negative values round half away from zero. */
export function roundCents(a: CentsRatio): number {
  const sign = a.num < 0 ? -1 : 1;
  const n = Math.abs(a.num);
  return sign * Math.floor((2 * n + a.den) / (2 * a.den));
}

/** The currency's symbol from Intl (e.g. "€", "£"), or the ISO code when Intl has none. */
function currencySymbol(currency: string): string {
  try {
    const sym = new Intl.NumberFormat("en", { style: "currency", currency }).formatToParts(0).find((p) => p.type === "currency")?.value;
    return sym && sym !== currency ? sym : `${currency} `;
  } catch {
    return `${currency} `; // invalid ISO code: show it as given
  }
}

const minorDigitsCache = new Map<string, number | null>();

/**
 * Minor-unit digits of an ISO 4217 currency, from Intl (EUR 2, JPY 0, KWD 3); null if the code is
 * not a well-formed currency code. All "cents" in this module are minor units of the currency.
 */
export function currencyMinorDigits(currency: string): number | null {
  let d = minorDigitsCache.get(currency);
  if (d === undefined) {
    try {
      d = /^[A-Z]{3}$/.test(currency)
        ? new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? null
        : null;
    } catch {
      d = null;
    }
    minorDigitsCache.set(currency, d);
  }
  return d;
}

/**
 * Parse a decimal amount string to integer minor units EXACTLY (no float, no rounding).
 * Rejects malformed values, negative amounts and more decimals than the currency allows.
 */
export function parseAmountExact(
  value: string,
  minorDigits: number,
): { ok: true; minor: number } | { ok: false; reason: "malformed" | "negative" | "too-many-decimals" } {
  const m = /^\s*([+-])?(\d*)(?:\.(\d*))?\s*$/.exec(value);
  if (!m || ((m[2] ?? "") === "" && (m[3] ?? "") === "")) return { ok: false, reason: "malformed" };
  const intPart = m[2] ?? "";
  const frac = (m[3] ?? "").replace(/0+$/, "");
  if (frac.length > minorDigits) return { ok: false, reason: "too-many-decimals" };
  const minor = Number(intPart || "0") * 10 ** minorDigits + Number(frac.padEnd(minorDigits, "0") || "0");
  if (!Number.isSafeInteger(minor)) return { ok: false, reason: "malformed" };
  if (m[1] === "-" && minor !== 0) return { ok: false, reason: "negative" };
  return { ok: true, minor };
}

/**
 * "€15.17" / "£1.65" / "¥210" / "KWD 0.725" presentation from integer minor units (no float
 * rounding); the number of decimals is the currency's minor-unit digits (2 when unknown).
 */
export function formatCents(cents: number, currency: string): string {
  const digits = currencyMinorDigits(currency) ?? 2;
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const scale = 10 ** digits;
  const body = digits === 0 ? String(abs) : `${Math.floor(abs / scale)}.${String(abs % scale).padStart(digits, "0")}`;
  const withCur = `${currencySymbol(currency)}${body}`;
  return neg ? `-${withCur}` : withCur;
}

export function formatRatio(a: CentsRatio, currency: string): string {
  return formatCents(roundCents(a), currency);
}

/** A decimal string of a ratio of plain numbers, half-up at `digits` (e.g. break-even 2280/130 → "17.54"). */
export function formatDecimal(num: number, den: number, digits = 2): string {
  const scale = 10 ** digits;
  const scaled = Math.floor((2 * num * scale + den) / (2 * den));
  const whole = Math.floor(scaled / scale);
  const frac = scaled % scale;
  return digits === 0 ? String(whole) : `${whole}.${String(frac).padStart(digits, "0")}`;
}

/** Money value with exact cents ratio plus its presentation. */
export interface MoneyAmount {
  exact: CentsRatio;
  /** Rounded half-up to whole cents. */
  cents: number;
  currency: string;
  display: string;
}

export function money(exact: CentsRatio, currency: string): MoneyAmount {
  const cents = roundCents(exact);
  return { exact, cents, currency, display: formatCents(cents, currency) };
}
