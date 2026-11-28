import { describe, expect, test } from "bun:test";
import {
  getDefaultTimelineRange,
  getMonthsDescending,
  groupTransactionsByMonth,
} from "../src/components/TransactionsTab";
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
      makeTx({ id: "tx_oct_1", type: "expense", date: "2026-10-20", total_ron: 120.5 }),
      makeTx({ id: "tx_oct_2", type: "expense", date: "2026-10-03", total_ron: 79.5 }),
      makeTx({ id: "tx_sep_ignored", type: "expense", date: "2026-09-30", total_ron: 999 }),
    ];

    const groups = groupTransactionsByMonth(txs, months);
    expect(groups.map((g) => g.month)).toEqual(["2026-12", "2026-11", "2026-10"]);

    expect(groups[0].transactions.map((t) => t.id)).toEqual(["tx_dec_1", "tx_dec_2"]);
    expect(groups[0].incomeRon).toBe(4000);
    expect(groups[0].expenseRon).toBe(250);

    expect(groups[1].transactions).toEqual([]);
    expect(groups[1].incomeRon).toBe(0);
    expect(groups[1].expenseRon).toBe(0);

    expect(groups[2].transactions.map((t) => t.id)).toEqual(["tx_oct_1", "tx_oct_2"]);
    expect(groups[2].incomeRon).toBe(0);
    expect(groups[2].expenseRon).toBe(200);
  });
});
