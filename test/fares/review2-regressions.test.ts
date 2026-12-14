/** Regression tests for review cycle 2 findings (fares). */
import { describe, expect, it } from "vitest";
import { currencyMinorDigits, formatCents, parseAmountExact } from "../../src/fares/index.js";
import { money, ratio } from "../../src/fares/money.js";

describe("#2/#3 currency minor units and exact amounts", () => {
  it("minor-unit digits come from Intl", () => {
    expect(currencyMinorDigits("EUR")).toBe(2);
    expect(currencyMinorDigits("JPY")).toBe(0);
    expect(currencyMinorDigits("KWD")).toBe(3);
    expect(currencyMinorDigits("euro")).toBeNull();
  });
  it("formats with the currency's decimals; EUR unchanged", () => {
    expect(formatCents(1517, "EUR")).toBe("€15.17");
    expect(formatCents(0, "EUR")).toBe("€0.00");
    expect(formatCents(210, "JPY")).toBe("¥210");
    expect(formatCents(725, "KWD")).toBe("KWD 0.725");
    expect(money(ratio(4550, 3), "EUR").display).toBe("€15.17");
  });
  it.each([
    ["13.00", 2, 1300],
    ["2.9", 2, 290],
    ["1.650", 2, 165],
    ["210", 0, 210],
    ["0.725", 3, 725],
    ["0.29", 2, 29],
  ])("%s with %i decimals → %i", (s, d, minor) => {
    expect(parseAmountExact(s, d)).toEqual({ ok: true, minor });
  });
  it.each([
    ["0.725", 2, "too-many-decimals"],
    ["210.5", 0, "too-many-decimals"],
    ["-2.00", 2, "negative"],
    ["1,50", 2, "malformed"],
    ["1e3", 2, "malformed"],
    ["", 2, "malformed"],
  ])("%s with %i decimals → rejected (%s)", (s, d, reason) => {
    expect(parseAmountExact(s, d)).toEqual({ ok: false, reason });
  });
});
