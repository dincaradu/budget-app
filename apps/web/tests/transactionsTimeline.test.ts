import { describe, expect, test } from "bun:test";
import {
  getDefaultTimelineRange,
  getMonthsDescending,
  getTimelinePostponeInfo,
  getTransactionCategoryFilterKey,
  groupTransactionsByMonth,
  isTransactionExcludedByCategory,
  mergeTimelineRanges,
  shouldShowFloatingAddButton,
  UNCATEGORIZED_CATEGORY_FILTER_ID,
} from "../src/components/TransactionsTab";
import { addDaysIso } from "../src/utils/date";
import type { Transaction } from "../src/types";

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: "tx_1",
    type: "expense",
    date: "2026-11-15",
    description: "Test tx",
    merchant: "",
    category_id: null,
    card_id: null,
    original_amount: 100,
    original_currency: "RON",
    amount_ron: 100,
    exchange_rate: 1,
    commission_ron: 0,
    total_ron: 100,
    source: "manual",
    reconciliation_status: "unmatched",
    receipt_id: null,
    bank_entry_id: null,
    notes: "",
    ...overrides,
  };
}

describe("TransactionsTab timeline helpers", () => {
  test("getDefaultTimelineRange returns previous through following month across year boundaries", () => {
    const novRange = getDefaultTimelineRange("2026-11");
    expect(novRange).toEqual({ fromMonth: "2026-10", toMonth: "2026-12" });
    expect(getMonthsDescending(novRange.fromMonth, novRange.toMonth)).toEqual([
      "2026-12",
      "2026-11",
      "2026-10",
    ]);

    const janRange = getDefaultTimelineRange("2026-01");
    expect(janRange).toEqual({ fromMonth: "2025-12", toMonth: "2026-02" });
    expect(getMonthsDescending(janRange.fromMonth, janRange.toMonth)).toEqual([
      "2026-02",
      "2026-01",
      "2025-12",
    ]);

    const decRange = getDefaultTimelineRange("2026-12");
    expect(decRange).toEqual({ fromMonth: "2026-11", toMonth: "2027-01" });
    expect(getMonthsDescending(decRange.fromMonth, decRange.toMonth)).toEqual([
      "2027-01",
      "2026-12",
      "2026-11",
    ]);
  });

  test("getMonthsDescending returns single month, multi-month across year boundaries, and inverted fallback", () => {
    expect(getMonthsDescending("2026-11", "2026-11")).toEqual(["2026-11"]);
    expect(getMonthsDescending("2026-10", "2027-02")).toEqual([
      "2027-02",
      "2027-01",
      "2026-12",
      "2026-11",
      "2026-10",
    ]);
    expect(getMonthsDescending("2027-03", "2026-11")).toEqual(["2026-11"]);
  });

  test("groupTransactionsByMonth groups by YYYY-MM, preserves empty months, and sums income/expense totals", () => {
    const months = getMonthsDescending("2026-10", "2026-12");
    const txs: Transaction[] = [
      makeTx({ id: "tx_dec_1", type: "expense", date: "2026-12-10", total_ron: 250 }),
      makeTx({ id: "tx_dec_2", type: "income", date: "2026-12-05", total_ron: 4000 }),
      makeTx({ id: "tx_dec_unsettled", type: "expense", date: "2026-12-08", total_ron: 310, is_unsettled: 1, recurring_expense_id: "rec_1" }),
      makeTx({ id: "tx_dec_dentist", type: "expense", date: "2026-12-09", description: "Dentist", total_ron: 190, is_unsettled: 1 }),
      makeTx({ id: "tx_oct_1", type: "expense", date: "2026-10-20", total_ron: 120.5 }),
      makeTx({ id: "tx_oct_2", type: "expense", date: "2026-10-03", total_ron: 79.5 }),
      makeTx({ id: "tx_sep_ignored", type: "expense", date: "2026-09-30", total_ron: 999 }),
    ];

    const groups = groupTransactionsByMonth(txs, months);
    expect(groups.map((g) => g.month)).toEqual(["2026-12", "2026-11", "2026-10"]);

    expect(groups[0].transactions.map((t) => t.id)).toEqual([
      "tx_dec_1",
      "tx_dec_2",
      "tx_dec_unsettled",
      "tx_dec_dentist",
    ]);
    expect(groups[0].incomeRon).toBe(4000);
    expect(groups[0].expenseRon).toBe(250);
    expect(groups[0].unsettledExpenseRon).toBe(500);
    expect(groups[0].unsettledCount).toBe(2);

    expect(groups[1].transactions).toEqual([]);
    expect(groups[1].incomeRon).toBe(0);
    expect(groups[1].expenseRon).toBe(0);
    expect(groups[1].unsettledExpenseRon).toBe(0);
    expect(groups[1].unsettledCount).toBe(0);

    expect(groups[2].transactions.map((t) => t.id)).toEqual(["tx_oct_1", "tx_oct_2"]);
    expect(groups[2].incomeRon).toBe(0);
    expect(groups[2].expenseRon).toBe(200);
    expect(groups[2].unsettledExpenseRon).toBe(0);
    expect(groups[2].unsettledCount).toBe(0);
  });

  test("mergeTimelineRanges extends forward when advancing month without resetting earlier loaded months", () => {
    const current = getDefaultTimelineRange("2026-11"); // 2026-10 .. 2026-12
    const nextRequired = getDefaultTimelineRange("2026-12"); // 2026-11 .. 2027-01
    expect(mergeTimelineRanges(current, nextRequired)).toEqual({
      fromMonth: "2026-10",
      toMonth: "2027-01",
      expandedDirection: "next",
    });
  });

  test("mergeTimelineRanges extends backward when moving to an earlier month without resetting later loaded months", () => {
    const current = getDefaultTimelineRange("2026-11"); // 2026-10 .. 2026-12
    const prevRequired = getDefaultTimelineRange("2026-10"); // 2026-09 .. 2026-11
    expect(mergeTimelineRanges(current, prevRequired)).toEqual({
      fromMonth: "2026-09",
      toMonth: "2026-12",
      expandedDirection: "prev",
    });
  });

  test("mergeTimelineRanges keeps range unchanged when the new month window is already loaded", () => {
    const current = { fromMonth: "2026-09", toMonth: "2027-01" };
    const required = getDefaultTimelineRange("2026-11"); // 2026-10 .. 2026-12
    expect(mergeTimelineRanges(current, required)).toEqual({
      fromMonth: "2026-09",
      toMonth: "2027-01",
      expandedDirection: null,
    });
  });

  test("mergeTimelineRanges preserves already-loaded months when jumping across gaps and year boundaries", () => {
    const current = { fromMonth: "2026-10", toMonth: "2026-12" };
    expect(mergeTimelineRanges(current, getDefaultTimelineRange("2027-03"))).toEqual({
      fromMonth: "2026-10",
      toMonth: "2027-04",
      expandedDirection: "next",
    });
    expect(mergeTimelineRanges(current, getDefaultTimelineRange("2026-01"))).toEqual({
      fromMonth: "2025-12",
      toMonth: "2026-12",
      expandedDirection: "prev",
    });
  });

  test("shouldShowFloatingAddButton triggers once inline button scrolls past sticky header", () => {
    expect(shouldShowFloatingAddButton(180, 108)).toBe(false);
    expect(shouldShowFloatingAddButton(108, 108)).toBe(true);
    expect(shouldShowFloatingAddButton(60, 108)).toBe(true);
    expect(shouldShowFloatingAddButton(-10, 108)).toBe(true);

    expect(shouldShowFloatingAddButton(10, 0)).toBe(false);
    expect(shouldShowFloatingAddButton(0, 0)).toBe(true);
    expect(shouldShowFloatingAddButton(10, -20)).toBe(false);
    expect(shouldShowFloatingAddButton(-1, -20)).toBe(true);
  });

  test("getTransactionCategoryFilterKey and isTransactionExcludedByCategory handle categorized and uncategorized rows", () => {
    expect(getTransactionCategoryFilterKey({ category_id: "cat_food" })).toBe("cat_food");
    expect(getTransactionCategoryFilterKey({ category_id: null })).toBe(
      UNCATEGORIZED_CATEGORY_FILTER_ID
    );
    expect(getTransactionCategoryFilterKey({ category_id: "  " })).toBe(
      UNCATEGORIZED_CATEGORY_FILTER_ID
    );

    const excluded = new Set(["cat_food", UNCATEGORIZED_CATEGORY_FILTER_ID]);
    expect(isTransactionExcludedByCategory({ category_id: "cat_food" }, excluded)).toBe(true);
    expect(isTransactionExcludedByCategory({ category_id: null }, excluded)).toBe(true);
    expect(isTransactionExcludedByCategory({ category_id: "cat_rent" }, excluded)).toBe(false);
    expect(isTransactionExcludedByCategory({ category_id: "cat_food" }, new Set())).toBe(false);
  });

  test("groupTransactionsByMonth hides excluded categories without altering monthly totals or row balances", () => {
    const months = getMonthsDescending("2026-10", "2026-12");
    const txs: Transaction[] = [
      makeTx({
        id: "tx_dec_food",
        type: "expense",
        date: "2026-12-10",
        category_id: "cat_food",
        total_ron: 250,
        balance_after_ron: 3750,
        card_balance_after_ron: 750,
      }),
      makeTx({
        id: "tx_dec_salary",
        type: "income",
        date: "2026-12-05",
        category_id: "cat_salary",
        total_ron: 4000,
        balance_after_ron: 4000,
        card_balance_after_ron: 1000,
      }),
      makeTx({
        id: "tx_dec_uncat_unsettled",
        type: "expense",
        date: "2026-12-08",
        category_id: null,
        total_ron: 310,
        is_unsettled: 1,
        balance_after_ron: null,
        card_balance_after_ron: null,
      }),
      makeTx({
        id: "tx_oct_food",
        type: "expense",
        date: "2026-10-20",
        category_id: "cat_food",
        total_ron: 120.5,
        balance_after_ron: 879.5,
      }),
    ];

    const baseline = groupTransactionsByMonth(txs, months);
    const filtered = groupTransactionsByMonth(txs, months, [
      "cat_food",
      UNCATEGORIZED_CATEGORY_FILTER_ID,
    ]);

    // December keeps only salary visible, but keeps full monthly totals
    expect(filtered[0].transactions.map((t) => t.id)).toEqual(["tx_dec_salary"]);
    expect(filtered[0].totalCount).toBe(3);
    expect(filtered[0].hiddenCount).toBe(2);
    expect(filtered[0].incomeRon).toBe(baseline[0].incomeRon);
    expect(filtered[0].expenseRon).toBe(baseline[0].expenseRon);
    expect(filtered[0].unsettledExpenseRon).toBe(baseline[0].unsettledExpenseRon);
    expect(filtered[0].unsettledCount).toBe(baseline[0].unsettledCount);
    expect(filtered[0].transactions[0].balance_after_ron).toBe(4000);
    expect(filtered[0].transactions[0].card_balance_after_ron).toBe(1000);

    // November stays empty with 0 hidden
    expect(filtered[1].transactions).toEqual([]);
    expect(filtered[1].totalCount).toBe(0);
    expect(filtered[1].hiddenCount).toBe(0);

    // October hides all rows while preserving expenseRon
    expect(filtered[2].transactions).toEqual([]);
    expect(filtered[2].totalCount).toBe(1);
    expect(filtered[2].hiddenCount).toBe(1);
    expect(filtered[2].expenseRon).toBe(120.5);
  });

  test("addDaysIso shifts calendar dates across month-ends, leap years, and ignores invalid inputs", () => {
    expect(addDaysIso("2026-11-15", 10)).toBe("2026-11-25");
    expect(addDaysIso("2026-11-25", 10)).toBe("2026-12-05");
    expect(addDaysIso("2024-02-27", 2)).toBe("2024-02-29");
    expect(addDaysIso("2026-02-27", 2)).toBe("2026-03-01");
    expect(addDaysIso("invalid", 5)).toBe("invalid");
  });

  test("getTimelinePostponeInfo marks upcoming scheduled loans/recurring expenses and ignores already-postponed or settled payments", () => {
    // 1. Scheduled loan (default non-postponable)
    expect(
      getTimelinePostponeInfo(
        makeTx({
          is_planned: 1,
          loan_id: "loan_1",
          loan_installment_id: "li_1",
          loan_installment_status: "scheduled",
          loan_scheduled_due_date: "2026-12-15",
          can_be_postponed: 0,
          max_postpone_days: null,
        })
      )
    ).toEqual({
      applicable: true,
      canBePostponed: false,
      maxPostponeDays: null,
      latestAllowedDate: null,
    });

    // 2. Scheduled loan (postponable without limit)
    expect(
      getTimelinePostponeInfo(
        makeTx({
          is_planned: 1,
          loan_id: "loan_1",
          loan_installment_id: "li_1",
          loan_installment_status: "scheduled",
          loan_scheduled_due_date: "2026-12-15",
          can_be_postponed: 1,
          max_postpone_days: null,
        })
      )
    ).toEqual({
      applicable: true,
      canBePostponed: true,
      maxPostponeDays: null,
      latestAllowedDate: null,
    });

    // 3. Scheduled loan (postponable with max days)
    expect(
      getTimelinePostponeInfo(
        makeTx({
          is_planned: 1,
          loan_id: "loan_1",
          loan_installment_id: "li_1",
          loan_installment_status: "scheduled",
          loan_scheduled_due_date: "2026-12-15",
          can_be_postponed: 1,
          max_postpone_days: 10,
        })
      )
    ).toEqual({
      applicable: true,
      canBePostponed: true,
      maxPostponeDays: 10,
      latestAllowedDate: "2026-12-25",
    });

    // 4. Already-delayed loan installment -> ignored in timeline
    expect(
      getTimelinePostponeInfo(
        makeTx({
          is_planned: 1,
          loan_id: "loan_1",
          loan_installment_id: "li_1",
          loan_installment_status: "delayed",
          loan_scheduled_due_date: "2026-12-15",
          date: "2026-12-22",
          can_be_postponed: 1,
          max_postpone_days: 10,
        })
      ).applicable
    ).toBe(false);

    // 5. Paid / settled loan installment -> ignored in timeline
    expect(
      getTimelinePostponeInfo(
        makeTx({
          is_planned: 0,
          loan_id: "loan_1",
          loan_installment_id: "li_1",
          loan_installment_status: "paid",
          can_be_postponed: 1,
          max_postpone_days: 10,
        })
      ).applicable
    ).toBe(false);

    // 6. Simulated recurring expense (non-postponable & postponable)
    expect(
      getTimelinePostponeInfo(
        makeTx({
          type: "expense",
          date: "2026-12-05",
          is_planned: 1,
          recurring_expense_id: "rec_1",
          recurring_occurrence_id: "ro_1",
          can_be_postponed: 0,
          max_postpone_days: null,
        })
      )
    ).toEqual({
      applicable: true,
      canBePostponed: false,
      maxPostponeDays: null,
      latestAllowedDate: null,
    });

    expect(
      getTimelinePostponeInfo(
        makeTx({
          type: "expense",
          date: "2026-12-05",
          is_planned: 1,
          recurring_expense_id: "rec_1",
          recurring_occurrence_id: "ro_1",
          can_be_postponed: 1,
          max_postpone_days: 14,
        })
      )
    ).toEqual({
      applicable: true,
      canBePostponed: true,
      maxPostponeDays: 14,
      latestAllowedDate: "2026-12-19",
    });

    // 7. Simulated recurring income -> ignored
    expect(
      getTimelinePostponeInfo(
        makeTx({
          type: "income",
          date: "2026-12-25",
          is_planned: 1,
          recurring_expense_id: "rec_inc",
          recurring_occurrence_id: "ro_inc",
          can_be_postponed: 0,
        })
      ).applicable
    ).toBe(false);

    // 8. Already-postponed (unsettled) recurring expense -> ignored
    expect(
      getTimelinePostponeInfo(
        makeTx({
          type: "expense",
          is_planned: 0,
          is_unsettled: 1,
          recurring_expense_id: "rec_1",
          recurring_occurrence_id: "ro_1",
          can_be_postponed: 1,
          max_postpone_days: 14,
        })
      ).applicable
    ).toBe(false);

    // 9. Already-settled recurring expense -> ignored
    expect(
      getTimelinePostponeInfo(
        makeTx({
          type: "expense",
          is_planned: 0,
          is_unsettled: 0,
          recurring_expense_id: "rec_1",
          recurring_occurrence_id: "ro_1",
          can_be_postponed: 1,
          max_postpone_days: 14,
        })
      ).applicable
    ).toBe(false);

    // 10. Regular manual / unsettled transactions -> ignored
    expect(
      getTimelinePostponeInfo(
        makeTx({
          is_planned: 0,
          is_unsettled: 0,
          can_be_postponed: null,
        })
      ).applicable
    ).toBe(false);
    expect(
      getTimelinePostponeInfo(
        makeTx({
          is_planned: 0,
          is_unsettled: 1,
          can_be_postponed: null,
        })
      ).applicable
    ).toBe(false);
  });
});
