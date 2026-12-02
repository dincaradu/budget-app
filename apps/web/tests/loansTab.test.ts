import { describe, expect, test } from "bun:test";
import {
  formatInstallmentInterestShare,
  getInstallmentInterestSharePct,
  sortInstallmentsByDueDate,
} from "../src/components/LoansTab";

describe("LoansTab installment interest share helpers", () => {
  test("computes and formats typical amortization installment interest percentage", () => {
    const pct = getInstallmentInterestSharePct({
      interest_amount: 1626.67,
      total_amount: 2311.08,
    });
    expect(pct).not.toBeNull();
    expect(pct!).toBeCloseTo(70.3857, 3);
    expect(
      formatInstallmentInterestShare({
        interest_amount: 1626.67,
        total_amount: 2311.08,
      })
    ).toBe("70.4%");
  });

  test("computes interest share against total installment amount including fees", () => {
    expect(
      getInstallmentInterestSharePct({
        interest_amount: 50,
        total_amount: 200,
      })
    ).toBe(25);
    expect(
      formatInstallmentInterestShare({
        interest_amount: 50,
        total_amount: 200,
      })
    ).toBe("25.0%");
  });

  test("handles zero-interest and interest-only installments", () => {
    expect(
      getInstallmentInterestSharePct({
        interest_amount: 0,
        total_amount: 500,
      })
    ).toBe(0);
    expect(
      formatInstallmentInterestShare({
        interest_amount: 0,
        total_amount: 500,
      })
    ).toBe("0.0%");

    expect(
      getInstallmentInterestSharePct({
        interest_amount: 300,
        total_amount: 300,
      })
    ).toBe(100);
    expect(
      formatInstallmentInterestShare({
        interest_amount: 300,
        total_amount: 300,
      })
    ).toBe("100.0%");
  });

  test("guards invalid or non-positive totals and clamps out-of-range values", () => {
    expect(
      getInstallmentInterestSharePct({
        interest_amount: 50,
        total_amount: 0,
      })
    ).toBeNull();
    expect(
      formatInstallmentInterestShare({
        interest_amount: 50,
        total_amount: 0,
      })
    ).toBe("—");

    expect(
      getInstallmentInterestSharePct({
        interest_amount: 50,
        total_amount: -100,
      })
    ).toBeNull();
    expect(
      formatInstallmentInterestShare({
        interest_amount: 50,
        total_amount: -100,
      })
    ).toBe("—");

    expect(
      getInstallmentInterestSharePct({
        interest_amount: -10,
        total_amount: 100,
      })
    ).toBe(0);
    expect(
      formatInstallmentInterestShare({
        interest_amount: -10,
        total_amount: 100,
      })
    ).toBe("0.0%");

    expect(
      getInstallmentInterestSharePct({
        interest_amount: 150,
        total_amount: 100,
      })
    ).toBe(100);
    expect(
      formatInstallmentInterestShare({
        interest_amount: 150,
        total_amount: 100,
      })
    ).toBe("100.0%");

    expect(
      getInstallmentInterestSharePct({
        interest_amount: Number.NaN,
        total_amount: 100,
      })
    ).toBeNull();
    expect(
      formatInstallmentInterestShare({
        interest_amount: 50,
        total_amount: Number.POSITIVE_INFINITY,
      })
    ).toBe("—");
  });
});

describe("LoansTab sortInstallmentsByDueDate helper", () => {
  test("sorts out-of-order installments chronologically by effective_due_date without mutating input", () => {
    const input = [
      {
        id: "inst_3",
        installment_number: 3,
        scheduled_due_date: "2027-03-15",
        effective_due_date: "2027-03-15",
      },
      {
        id: "inst_1",
        installment_number: 1,
        scheduled_due_date: "2027-01-15",
        effective_due_date: "2027-01-15",
      },
      {
        id: "inst_2",
        installment_number: 2,
        scheduled_due_date: "2027-02-15",
        effective_due_date: "2027-02-15",
      },
    ];

    const sorted = sortInstallmentsByDueDate(input);
    expect(sorted.map((i) => i.id)).toEqual(["inst_1", "inst_2", "inst_3"]);
    expect(input.map((i) => i.id)).toEqual(["inst_3", "inst_1", "inst_2"]);
  });

  test("repositions delayed installments according to effective_due_date", () => {
    const input = [
      {
        id: "inst_1",
        installment_number: 1,
        scheduled_due_date: "2027-01-15",
        effective_due_date: "2027-01-15",
      },
      {
        id: "inst_2",
        installment_number: 2,
        scheduled_due_date: "2027-02-15",
        effective_due_date: "2027-04-01",
      },
      {
        id: "inst_3",
        installment_number: 3,
        scheduled_due_date: "2027-03-15",
        effective_due_date: "2027-03-15",
      },
    ];

    const sorted = sortInstallmentsByDueDate(input);
    expect(sorted.map((i) => i.id)).toEqual(["inst_1", "inst_3", "inst_2"]);
  });

  test("breaks ties using scheduled_due_date, then installment_number, then id", () => {
    const input = [
      {
        id: "b",
        installment_number: 4,
        scheduled_due_date: "2027-03-15",
        effective_due_date: "2027-04-15",
      },
      {
        id: "a",
        installment_number: 5,
        scheduled_due_date: "2027-02-15",
        effective_due_date: "2027-04-15",
      },
      {
        id: "d",
        installment_number: 2,
        scheduled_due_date: "2027-04-15",
        effective_due_date: "2027-04-15",
      },
      {
        id: "c",
        installment_number: 2,
        scheduled_due_date: "2027-04-15",
        effective_due_date: "2027-04-15",
      },
    ];

    const sorted = sortInstallmentsByDueDate(input);
    expect(sorted.map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
  });

  test("falls back to scheduled_due_date when effective_due_date is empty and places missing dates last", () => {
    const input = [
      {
        id: "missing",
        installment_number: 1,
        scheduled_due_date: "",
        effective_due_date: "",
      },
      {
        id: "sched_later",
        installment_number: 2,
        scheduled_due_date: "2027-05-10",
        effective_due_date: "",
      },
      {
        id: "sched_earlier",
        installment_number: 3,
        scheduled_due_date: "2027-04-10",
        effective_due_date: "",
      },
    ];

    const sorted = sortInstallmentsByDueDate(input);
    expect(sorted.map((i) => i.id)).toEqual(["sched_earlier", "sched_later", "missing"]);
  });
});
