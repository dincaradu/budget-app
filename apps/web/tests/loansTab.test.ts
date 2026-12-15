import { describe, expect, test } from "bun:test";
import {
  filterLoansByPaidInFull,
  formatInstallmentInterestShare,
  getInstallmentInterestSharePct,
  isLoanPaidInFull,
  sortInstallmentsByDueDate,
} from "../src/components/LoansTab";
import { computeLoanMergePreview, type LoanMergeRowDraft } from "../src/components/LoanModals";
import type { LoanInstallment } from "../src/types";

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

describe("LoanModals computeLoanMergePreview helper", () => {
  const makeInst = (
    id: string,
    num: number,
    date: string,
    principal: number,
    interest: number,
    status: "scheduled" | "delayed" | "paid" = "scheduled",
    txId: string | null = null
  ): LoanInstallment => ({
    id,
    loan_id: "loan_1",
    installment_number: num,
    scheduled_due_date: date,
    delayed_due_date: null,
    effective_due_date: date,
    principal_amount: principal,
    interest_amount: interest,
    fee_amount: 0,
    total_amount: principal + interest,
    remaining_balance: 0,
    apr_applied: 5.5,
    status,
    paid_date: status === "paid" ? date : null,
    transaction_id: txId,
    notes: "",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  });

  const makeDraft = (
    date: string,
    principal: string,
    interest: string,
    status: "scheduled" | "paid",
    isPastCandidate = false
  ): LoanMergeRowDraft => ({
    key: date,
    scheduledDueDate: date,
    principalAmount: principal,
    interestAmount: interest,
    feeAmount: "0",
    status,
    paidDate: status === "paid" ? date : null,
    notes: "",
    isPastCandidate,
  });

  test("locks existing paid rows and classifies history-only past additions and future additions", () => {
    const existing = [
      makeInst("li_mar", 1, "2026-03-15", 800, 200, "paid", "tx_1"),
      makeInst("li_apr", 2, "2026-04-15", 810, 190, "scheduled"),
    ];
    const drafts = [
      makeDraft("2026-01-15", "780", "220", "paid", true),
      makeDraft("2026-02-15", "790", "210", "paid", true),
      makeDraft("2026-03-15", "999", "999", "paid", true),
      makeDraft("2026-04-15", "820", "180", "scheduled", false),
      makeDraft("2026-05-15", "830", "170", "scheduled", false),
    ];

    const preview = computeLoanMergePreview({
      existingInstallments: existing,
      drafts,
      referenceDate: "2026-04-01",
    });

    expect(preview.summary.keptPaidCount).toBe(1);
    expect(preview.summary.skippedPaidMatchesCount).toBe(1);
    expect(preview.summary.updatedCount).toBe(1);
    expect(preview.summary.addedCount).toBe(3);
    expect(preview.summary.addedPastPaidCount).toBe(2);
    expect(preview.summary.addedScheduledCount).toBe(1);

    const marRow = preview.rows.find((r) => r.scheduledDueDate === "2026-03-15");
    expect(marRow?.action).toBe("kept_paid");
    expect(marRow?.principalAmount).toBe(800); // untouched despite draft having 999
    expect(marRow?.hasTransaction).toBe(true);
  });

  test("handles future-only refinance preview with kept earlier unpaid and removed tail rows", () => {
    const existing = [
      makeInst("li_1", 1, "2026-01-15", 1000, 300, "paid", "tx_1"),
      makeInst("li_2", 2, "2026-02-15", 1000, 290, "scheduled"),
      makeInst("li_3", 3, "2026-03-15", 1000, 280, "scheduled"),
      makeInst("li_4", 4, "2026-04-15", 1000, 270, "scheduled"),
    ];
    const drafts = [makeDraft("2026-03-15", "2000", "150", "scheduled", false)];

    const preview = computeLoanMergePreview({
      existingInstallments: existing,
      drafts,
      referenceDate: "2026-02-01",
    });

    expect(preview.summary.keptPaidCount).toBe(1);
    expect(preview.summary.keptEarlierUnpaidCount).toBe(1);
    expect(preview.summary.updatedCount).toBe(1);
    expect(preview.summary.removedCount).toBe(1);
    expect(preview.summary.remainingPrincipalAfter).toBe(3000);
    expect(preview.rows.find((r) => r.scheduledDueDate === "2026-04-15")?.action).toBe("removed");
  });
});

describe("LoansTab paid-in-full filter helpers", () => {
  test("isLoanPaidInFull returns true only when remaining installments and remaining principal are zero", () => {
    expect(
      isLoanPaidInFull({
        remaining_installments_count: 0,
        remaining_principal: 0,
      })
    ).toBe(true);

    expect(
      isLoanPaidInFull({
        remaining_installments_count: 1,
        remaining_principal: 0,
      })
    ).toBe(false);

    expect(
      isLoanPaidInFull({
        remaining_installments_count: 0,
        remaining_principal: 150.5,
      })
    ).toBe(false);

    expect(
      isLoanPaidInFull({
        remaining_installments_count: 12,
        remaining_principal: 5000,
      })
    ).toBe(false);
  });

  test("filterLoansByPaidInFull hides paid-in-full loans when disabled and preserves order when enabled", () => {
    const loans = [
      { id: "loan_paid_1", remaining_installments_count: 0, remaining_principal: 0 },
      { id: "loan_active_1", remaining_installments_count: 5, remaining_principal: 1200 },
      { id: "loan_zero_principal_inst", remaining_installments_count: 1, remaining_principal: 0 },
      { id: "loan_paid_2", remaining_installments_count: 0, remaining_principal: 0 },
    ];

    const hidden = filterLoansByPaidInFull(loans, false);
    expect(hidden.map((l) => l.id)).toEqual(["loan_active_1", "loan_zero_principal_inst"]);

    const shown = filterLoansByPaidInFull(loans, true);
    expect(shown.map((l) => l.id)).toEqual([
      "loan_paid_1",
      "loan_active_1",
      "loan_zero_principal_inst",
      "loan_paid_2",
    ]);
    expect(shown).not.toBe(loans);
    expect(loans.map((l) => l.id)).toEqual([
      "loan_paid_1",
      "loan_active_1",
      "loan_zero_principal_inst",
      "loan_paid_2",
    ]);
  });

  test("filterLoansByPaidInFull returns empty array when all loans are paid in full and hidden", () => {
    const paidOnly = [
      { id: "loan_paid_1", remaining_installments_count: 0, remaining_principal: 0 },
      { id: "loan_paid_2", remaining_installments_count: 0, remaining_principal: 0 },
    ];

    expect(filterLoansByPaidInFull(paidOnly, false)).toEqual([]);
    expect(filterLoansByPaidInFull(paidOnly, true).map((l) => l.id)).toEqual([
      "loan_paid_1",
      "loan_paid_2",
    ]);
  });
});
