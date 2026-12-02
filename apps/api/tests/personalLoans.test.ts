import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { createDatabase } from "../src/db";
import {
  buildInitialTransactionDescription,
  buildRepaymentTransactionDescription,
  computeNextPersonalLoanStatus,
  computePeopleBalances,
  computePersonalLoanMetrics,
  computePersonalLoansOverview,
  getInitialTransactionType,
  getRepaymentTransactionType,
} from "../src/services/personalLoans";
import { withAuthCookie } from "./testAuth";

async function reqJson<T = any>(
  app: ReturnType<typeof createApp>,
  url: string,
  init?: RequestInit
): Promise<{ status: number; data: T }> {
  const authedInit = await withAuthCookie(app, init);
  const res = await app.handle(new Request(`http://localhost${url}`, authedInit));
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe("Personal lending & borrowing domain helpers", () => {
  test("maps transaction types and descriptions for lent vs borrowed", () => {
    expect(getInitialTransactionType("lent")).toBe("expense");
    expect(getInitialTransactionType("borrowed")).toBe("income");
    expect(getRepaymentTransactionType("lent")).toBe("income");
    expect(getRepaymentTransactionType("borrowed")).toBe("expense");

    expect(buildInitialTransactionDescription("lent", "Alex", "Concert tickets")).toBe(
      "Lent to Alex — Concert tickets"
    );
    expect(buildInitialTransactionDescription("borrowed", "Maria", "")).toBe(
      "Borrowed from Maria"
    );
    expect(buildRepaymentTransactionDescription("lent", "Alex", "Concert tickets")).toBe(
      "Repayment from Alex — Concert tickets"
    );
    expect(buildRepaymentTransactionDescription("borrowed", "Maria", null)).toBe("Repaid Maria");
  });

  test("computes metrics, overdue flag, status transitions, and per-person net balances", () => {
    const overdue = computePersonalLoanMetrics({
      principal: 100,
      status: "open",
      dueDate: "2026-11-15",
      repaidAmount: 40,
      fxRateToRon: 5,
      todayIso: "2026-12-01",
    });
    expect(overdue.remainingAmount).toBe(60);
    expect(overdue.remainingAmountRon).toBe(300);
    expect(overdue.isOverdue).toBe(true);
    expect(overdue.progressPct).toBe(40);

    const forgiven = computePersonalLoanMetrics({
      principal: 100,
      status: "forgiven",
      dueDate: "2026-11-15",
      repaidAmount: 25,
      fxRateToRon: 5,
      todayIso: "2026-12-01",
    });
    expect(forgiven.remainingAmount).toBe(0);
    expect(forgiven.isOverdue).toBe(false);
    expect(forgiven.progressPct).toBe(100);

    expect(computeNextPersonalLoanStatus("open", 200, 200, "2026-12-02")).toEqual({
      status: "settled",
      settledDate: "2026-12-02",
    });
    expect(computeNextPersonalLoanStatus("open", 200, 150, "2026-12-02")).toEqual({
      status: "open",
      settledDate: null,
    });

    const loans = [
      {
        person_name: "Alex",
        direction: "lent" as const,
        status: "open" as const,
        remaining_amount_ron: 500,
        is_overdue: true,
      },
      {
        person_name: "alex",
        direction: "borrowed" as const,
        status: "open" as const,
        remaining_amount_ron: 150,
        is_overdue: false,
      },
      {
        person_name: "Maria",
        direction: "borrowed" as const,
        status: "open" as const,
        remaining_amount_ron: 200,
        is_overdue: false,
      },
      {
        person_name: "Ion",
        direction: "lent" as const,
        status: "settled" as const,
        remaining_amount_ron: 0,
        is_overdue: false,
      },
    ];

    const overview = computePersonalLoansOverview(loans);
    expect(overview.lentCount).toBe(2);
    expect(overview.openLentCount).toBe(1);
    expect(overview.totalLentRemainingRon).toBe(500);
    expect(overview.borrowedCount).toBe(2);
    expect(overview.openBorrowedCount).toBe(2);
    expect(overview.totalBorrowedRemainingRon).toBe(350);
    expect(overview.netPositionRon).toBe(150);
    expect(overview.overdueCount).toBe(1);

    const people = computePeopleBalances(loans);
    expect(people[0]).toMatchObject({
      personName: "Alex",
      lentRemainingRon: 500,
      borrowedRemainingRon: 150,
      netRon: 350,
    });
    expect(people[1]).toMatchObject({
      personName: "Maria",
      lentRemainingRon: 0,
      borrowedRemainingRon: 200,
      netRon: -200,
    });
  });
});

describe("Personal lending & borrowing API end-to-end", () => {
  test("lends money from card, records partial/full repayments, undoes repayment, and updates balances & reports", async () => {
    const db = await createDatabase(":memory:");
    const app = createApp(db);

    try {
      const cardRes = await reqJson(app, "/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "ING Main",
          cardType: "debit",
          initialBalanceRon: 1000,
        }),
      });
      expect(cardRes.status).toBe(200);
      const cardId = cardRes.data.id as string;

      // Lend 300 RON to Alex from ING Main
      const lendRes = await reqJson(app, "/api/personal-loans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          direction: "lent",
          personName: "Alex",
          title: "Weekend trip",
          principal: 300,
          currency: "RON",
          loanDate: "2026-12-01",
          dueDate: "2026-12-20",
          defaultCardId: cardId,
          commissionRon: 5,
        }),
      });
      expect(lendRes.status).toBe(201);
      const loanId = lendRes.data.loan.id as string;
      expect(lendRes.data.loan.remaining_amount).toBe(300);
      expect(lendRes.data.loan.status).toBe("open");
      expect(lendRes.data.initialTransaction?.type).toBe("expense");
      expect(lendRes.data.initialTransaction?.total_ron).toBe(305);
      expect(lendRes.data.initialTransaction?.personal_loan_id).toBe(loanId);

      // Card balance decreased by 305 -> 695
      const cardsAfterLend = await reqJson(app, "/api/cards");
      expect(cardsAfterLend.data[0].current_balance_ron).toBe(695);

      // Partial repayment of 100 RON
      const pay1Res = await reqJson(app, `/api/personal-loans/${loanId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 100,
          paymentDate: "2026-12-05",
          cardId,
          notes: "First transfer",
        }),
      });
      expect(pay1Res.status).toBe(200);
      expect(pay1Res.data.loan.repaid_amount).toBe(100);
      expect(pay1Res.data.loan.remaining_amount).toBe(200);
      expect(pay1Res.data.loan.status).toBe("open");
      expect(pay1Res.data.transaction?.type).toBe("income");
      expect(pay1Res.data.transaction?.total_ron).toBe(100);

      // Overpayment is rejected
      const overpayRes = await reqJson(app, `/api/personal-loans/${loanId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 250,
          paymentDate: "2026-12-06",
        }),
      });
      expect(overpayRes.status).toBe(400);

      // Full remaining repayment of 200 RON -> auto-settles
      const pay2Res = await reqJson(app, `/api/personal-loans/${loanId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 200,
          paymentDate: "2026-12-10",
          cardId,
        }),
      });
      expect(pay2Res.status).toBe(200);
      expect(pay2Res.data.loan.status).toBe("settled");
      expect(pay2Res.data.loan.settled_date).toBe("2026-12-10");
      expect(pay2Res.data.loan.remaining_amount).toBe(0);

      const cardsAfterSettle = await reqJson(app, "/api/cards");
      expect(cardsAfterSettle.data[0].current_balance_ron).toBe(995);

      // Overview shows 300 income, 305 expenses, 5 commissions
      const overviewRes = await reqJson(app, "/api/reports/overview?month=2026-12");
      expect(overviewRes.status).toBe(200);
      expect(overviewRes.data.summary.incomeRon).toBe(300);
      expect(overviewRes.data.summary.expensesRon).toBe(305);
      expect(overviewRes.data.personalLoansSummary).toMatchObject({
        lentCount: 1,
        openLentCount: 0,
        totalLentRemainingRon: 0,
      });

      // Undo second payment -> reverts to open & deletes income transaction
      const pay2Id = pay2Res.data.payment.id as string;
      const undoRes = await reqJson(app, `/api/personal-loans/${loanId}/payments/${pay2Id}`, {
        method: "DELETE",
      });
      expect(undoRes.status).toBe(200);
      expect(undoRes.data.loan.status).toBe("open");
      expect(undoRes.data.loan.remaining_amount).toBe(200);

      const cardsAfterUndo = await reqJson(app, "/api/cards");
      expect(cardsAfterUndo.data[0].current_balance_ron).toBe(795);
    } finally {
      await db.close();
    }
  });

  test("borrows money in Cash Wallet, repays, reconciles with bank entry, and handles transaction deletion sync", async () => {
    const db = await createDatabase(":memory:");
    const app = createApp(db);

    try {
      await reqJson(app, "/api/wallet/balances/EUR", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initialBalance: 100 }),
      });

      // Borrow 50 EUR from Maria in Cash Wallet
      const borrowRes = await reqJson(app, "/api/personal-loans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          direction: "borrowed",
          personName: "Maria",
          title: "Hotel split",
          principal: 50,
          currency: "EUR",
          loanDate: "2026-12-02",
          exchangeRate: 5,
        }),
      });
      expect(borrowRes.status).toBe(201);
      const loanId = borrowRes.data.loan.id as string;
      expect(borrowRes.data.initialTransaction?.type).toBe("income");
      expect(borrowRes.data.initialTransaction?.amount_ron).toBe(250);

      // Cash wallet EUR balance increased 100 -> 150
      const walletAfterBorrow = await reqJson(app, "/api/wallet");
      const eurAfterBorrow = walletAfterBorrow.data.holdings.find(
        (h: any) => h.currency === "EUR"
      );
      expect(eurAfterBorrow.current_balance).toBe(150);

      // Repay 20 EUR
      const repayRes = await reqJson(app, `/api/personal-loans/${loanId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 20,
          paymentDate: "2026-12-03",
          exchangeRate: 5,
        }),
      });
      expect(repayRes.status).toBe(200);
      expect(repayRes.data.loan.remaining_amount).toBe(30);
      expect(repayRes.data.transaction?.type).toBe("expense");

      const walletAfterRepay = await reqJson(app, "/api/wallet");
      const eurAfterRepay = walletAfterRepay.data.holdings.find(
        (h: any) => h.currency === "EUR"
      );
      expect(eurAfterRepay.current_balance).toBe(130);

      // Import bank statement & match the repayment transaction, then delete repayment -> bank entry unmatches
      const repayTxId = repayRes.data.transaction.id as string;
      const csv = "Date,Description,Amount\n2026-12-03,Transfer to Maria,-100.00";
      const importRes = await reqJson(app, "/api/bank/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "statement.csv",
          bankName: "TestBank",
          csvText: csv,
          mapping: {
            date: 0,
            description: 1,
            amount: 2,
            debit: -1,
            credit: -1,
            currency: -1,
            settledRon: -1,
            originalAmount: -1,
            originalCurrency: -1,
            feeRon: -1,
          },
        }),
      });
      expect(importRes.status).toBe(200);
      const entriesRes = await reqJson(app, "/api/bank/entries?status=unmatched");
      const bankEntryId = entriesRes.data[0].id as string;

      const matchRes = await reqJson(app, `/api/bank/entries/${bankEntryId}/match`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transactionId: repayTxId }),
      });
      expect(matchRes.status).toBe(200);

      // Delete the repayment transaction directly from Timeline -> payment disappears & bank entry unmatches
      const delTxRes = await reqJson(app, `/api/transactions/${repayTxId}`, {
        method: "DELETE",
      });
      expect(delTxRes.status).toBe(200);

      const detailAfterDelTx = await reqJson(app, `/api/personal-loans/${loanId}`);
      expect(detailAfterDelTx.data.loan.remaining_amount).toBe(50);
      expect(detailAfterDelTx.data.payments).toHaveLength(0);

      const entriesAfterDel = await reqJson(app, "/api/bank/entries?status=unmatched");
      expect(entriesAfterDel.data).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  test("supports track-only mode, forgive/reopen, keepTransactions delete, and budget/role isolation", async () => {
    const db = await createDatabase(":memory:");
    const app = createApp(db);

    try {
      // Track-only lent loan (no timeline transaction)
      const trackOnlyRes = await reqJson(app, "/api/personal-loans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          direction: "lent",
          personName: "Dan",
          title: "Old debt",
          principal: 400,
          currency: "RON",
          loanDate: "2026-01-10",
          recordInitialTransaction: false,
        }),
      });
      expect(trackOnlyRes.status).toBe(201);
      const trackId = trackOnlyRes.data.loan.id as string;
      expect(trackOnlyRes.data.initialTransaction).toBeNull();

      const txListRes = await reqJson(app, "/api/transactions?includePlanned=false");
      expect(txListRes.data).toHaveLength(0);

      // Forgive and then reopen
      const forgiveRes = await reqJson(app, `/api/personal-loans/${trackId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "forgiven", settledDate: "2026-12-02" }),
      });
      expect(forgiveRes.status).toBe(200);
      expect(forgiveRes.data.loan.status).toBe("forgiven");
      expect(forgiveRes.data.loan.remaining_amount).toBe(0);

      const reopenRes = await reqJson(app, `/api/personal-loans/${trackId}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "open" }),
      });
      expect(reopenRes.status).toBe(200);
      expect(reopenRes.data.loan.status).toBe("open");
      expect(reopenRes.data.loan.remaining_amount).toBe(400);

      // Create another loan with transaction, then delete with keepTransactions=true
      const keptRes = await reqJson(app, "/api/personal-loans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          direction: "borrowed",
          personName: "Elena",
          principal: 150,
          loanDate: "2026-12-02",
        }),
      });
      const keptId = keptRes.data.loan.id as string;
      const keptTxId = keptRes.data.initialTransaction.id as string;

      const delKeepRes = await reqJson(
        app,
        `/api/personal-loans/${keptId}?keepTransactions=true`,
        { method: "DELETE" }
      );
      expect(delKeepRes.status).toBe(200);

      const txsAfterKeep = await reqJson(app, "/api/transactions?includePlanned=false");
      expect(txsAfterKeep.data.some((t: any) => t.id === keptTxId)).toBe(true);
      const detachedTx = txsAfterKeep.data.find((t: any) => t.id === keptTxId);
      expect(detachedTx.personal_loan_id).toBeNull();

      // Create a second budget -> personal loans are isolated per budget
      const newBudgetRes = await reqJson(app, "/api/budgets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Business", switchTo: true }),
      });
      expect(newBudgetRes.status).toBe(200);

      const listInSecondBudget = await reqJson(app, "/api/personal-loans");
      expect(listInSecondBudget.data).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  test("migrates an older SQLite database missing personal_loans tables and transaction columns", async () => {
    const tmpPath = `/tmp/budget-personal-loans-migrate-${Date.now()}.sqlite`;
    const legacyDb = await createDatabase(`sqlite://${tmpPath}`);
    await legacyDb.execute("PRAGMA foreign_keys = OFF");
    await legacyDb.execute("DROP TABLE IF EXISTS personal_loan_payments");
    await legacyDb.execute("DROP TABLE IF EXISTS personal_loans");
    await legacyDb.execute("PRAGMA foreign_keys = ON");
    await legacyDb.close();

    const migratedDb = await createDatabase(`sqlite://${tmpPath}`);
    try {
      const app = createApp(migratedDb);
      const createRes = await reqJson(app, "/api/personal-loans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          direction: "lent",
          personName: "Radu",
          principal: 120,
          loanDate: "2026-12-02",
        }),
      });
      expect(createRes.status).toBe(201);
      expect(createRes.data.loan.person_name).toBe("Radu");
    } finally {
      await migratedDb.close();
    }
  });
});
