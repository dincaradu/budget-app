import { describe, expect, test } from "bun:test";
import {
  addMonthsYm,
  clampDayToMonth,
  computeOccurrencesForRule,
  normalizeMonthlyEquivalent,
  parseYearMonth,
} from "../src/services/recurring";

describe("Recurring schedule helpers", () => {
  test("parses year-month and shifts calendar months cleanly", () => {
    expect(parseYearMonth("2026-11")).toEqual({ year: 2026, month: 11 });
    expect(parseYearMonth("2026-00")).toBeNull();
    expect(parseYearMonth("2026-13")).toBeNull();
    expect(addMonthsYm("2026-11", 2)).toBe("2027-01");
    expect(addMonthsYm("2026-02", -3)).toBe("2025-11");
  });

  test("clamps billing day to shorter months including leap years", () => {
    expect(clampDayToMonth(2026, 2, 31)).toBe("2026-02-28");
    expect(clampDayToMonth(2024, 2, 31)).toBe("2024-02-29");
    expect(clampDayToMonth(2026, 4, 31)).toBe("2026-04-30");
  });

  test("generates monthly occurrences respecting start_date, billing_day, and end_date", () => {
    const occurrences = computeOccurrencesForRule(
      {
        start_date: "2026-11-20",
        end_date: "2027-02-25",
        frequency: "monthly",
        billing_day: 15,
      },
      "2027-06"
    );
    // 2026-11-15 < 2026-11-20, so first occurrence starts in 2026-12
    expect(occurrences).toEqual([
      { periodMonth: "2026-12", dueDate: "2026-12-15" },
      { periodMonth: "2027-01", dueDate: "2027-01-15" },
      { periodMonth: "2027-02", dueDate: "2027-02-15" },
    ]);
  });

  test("generates quarterly and yearly occurrences accurately", () => {
    const quarterly = computeOccurrencesForRule(
      {
        start_date: "2026-01-01",
        end_date: null,
        frequency: "quarterly",
        billing_day: 31,
      },
      "2026-11"
    );
    expect(quarterly).toEqual([
      { periodMonth: "2026-01", dueDate: "2026-01-31" },
      { periodMonth: "2026-04", dueDate: "2026-04-30" },
      { periodMonth: "2026-07", dueDate: "2026-07-31" },
      { periodMonth: "2026-10", dueDate: "2026-10-31" },
    ]);

    const yearly = computeOccurrencesForRule(
      {
        start_date: "2026-03-01",
        end_date: null,
        frequency: "yearly",
        billing_day: 10,
      },
      "2028-06"
    );
    expect(yearly).toEqual([
      { periodMonth: "2026-03", dueDate: "2026-03-10" },
      { periodMonth: "2027-03", dueDate: "2027-03-10" },
      { periodMonth: "2028-03", dueDate: "2028-03-10" },
    ]);
  });

  test("normalizes monthly equivalents for monthly, quarterly, and yearly rules", () => {
    expect(normalizeMonthlyEquivalent(300, "monthly")).toBe(300);
    expect(normalizeMonthlyEquivalent(300, "quarterly")).toBe(100);
    expect(normalizeMonthlyEquivalent(1200, "yearly")).toBe(100);
  });
});
