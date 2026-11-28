import { describe, expect, test } from "bun:test";
import { getDefaultMonth } from "../src/router";
import {
  formatMonthLabel,
  formatYearMonth,
  parseYearMonth,
  shiftMonth,
} from "../src/components/MonthPicker";

describe("MonthPicker helpers", () => {
  test("parseYearMonth parses valid YYYY-MM and falls back on invalid input", () => {
    expect(parseYearMonth("2026-11")).toEqual({ year: 2026, month: 11 });
    expect(parseYearMonth("2025-01")).toEqual({ year: 2025, month: 1 });

    const fallback = getDefaultMonth();
    const [expectedYear, expectedMonth] = fallback.split("-").map(Number);
    expect(parseYearMonth("invalid")).toEqual({
      year: expectedYear,
      month: expectedMonth,
    });
    expect(parseYearMonth("2026-13")).toEqual({
      year: expectedYear,
      month: expectedMonth,
    });
  });

  test("formatYearMonth zero-pads single-digit months and 4-digit years", () => {
    expect(formatYearMonth(2026, 1)).toBe("2026-01");
    expect(formatYearMonth(2026, 9)).toBe("2026-09");
    expect(formatYearMonth(2026, 12)).toBe("2026-12");
  });

  test("shiftMonth steps across months and year boundaries", () => {
    expect(shiftMonth("2026-06", 1)).toBe("2026-07");
    expect(shiftMonth("2026-06", -1)).toBe("2026-05");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-03", 14)).toBe("2027-05");
    expect(shiftMonth("2026-03", -15)).toBe("2024-12");
  });

  test("formatMonthLabel formats readable short month and year", () => {
    expect(formatMonthLabel("2026-11")).toBe("Nov 2026");
    expect(formatMonthLabel("2026-01")).toBe("Jan 2026");
    expect(formatMonthLabel("2025-12")).toBe("Dec 2025");
  });
});
