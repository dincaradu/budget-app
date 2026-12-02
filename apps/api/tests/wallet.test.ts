import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { createDatabase, type DbClient } from "../src/db";
import { withAuthCookie } from "./testAuth";

const openDbs: DbClient[] = [];

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    if (db) await db.close();
  }
});

async function makeTestApp() {
  const db = await createDatabase("sqlite://:memory:");
  openDbs.push(db);
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-wallet-test-"));
  const app = createApp(db, { uploadsDir });
  return { db, app };
}

async function req(
  app: ReturnType<typeof createApp>,
  path: string,
  init?: RequestInit
) {
  const authedInit = await withAuthCookie(app, init);
  const res = await app.handle(new Request(`http://localhost${path}`, authedInit));
  const data = await res.json();
  return { status: res.status, data };
}

describe("Cash Wallet, Currency Exchange & Dynamic Simulation", () => {
  test("manages opening wallet balances and reflects cash transactions across currencies", async () => {
    const { app } = await makeTestApp();

    const emptyWallet = await req(app, "/api/wallet");
    expect(emptyWallet.status).toBe(200);
    expect(emptyWallet.data.holdings).toEqual([]);
    expect(emptyWallet.data.totalBalanceRon).toBe(0);

    // Set RON and EUR opening balances
    const setRon = await req(app, "/api/wallet/balances/ron", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 1500, notes: "Home envelope" }),
    });
    expect(setRon.status).toBe(200);
    expect(setRon.data.holdings.find((h: { currency: string }) => h.currency === "RON").current_balance).toBe(1500);

    const setEur = await req(app, "/api/wallet/balances/EUR", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 200 }),
    });
    expect(setEur.status).toBe(200);
    const eurHolding = setEur.data.holdings.find((h: { currency: string }) => h.currency === "EUR");
    expect(eurHolding.current_balance).toBe(200);
    expect(eurHolding.current_balance_ron).toBe(996); // 200 * 4.98 default

    // Add cash transactions (cardId = null) and a card transaction (should not affect wallet)
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-05",
        description: "Cash groceries",
        originalAmount: 120,
        originalCurrency: "RON",
      }),
    });
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-06",
        description: "Cash EUR taxi",
        originalAmount: 30,
        originalCurrency: "EUR",
      }),
    });

    const card = (
      await req(app, "/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "ING Debit",
          cardType: "debit",
          initialBalanceRon: 3000,
        }),
      })
    ).data;

    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-07",
        description: "Card dinner",
        cardId: card.id,
        originalAmount: 200,
        originalCurrency: "RON",
      }),
    });

    const walletAfterTx = await req(app, "/api/wallet");
    expect(walletAfterTx.status).toBe(200);
    const ronAfter = walletAfterTx.data.holdings.find((h: { currency: string }) => h.currency === "RON");
    const eurAfter = walletAfterTx.data.holdings.find((h: { currency: string }) => h.currency === "EUR");
    expect(ronAfter.current_balance).toBe(1380); // 1500 - 120
    expect(eurAfter.current_balance).toBe(170); // 200 - 30

    // Delete EUR opening balance -> reverts opening to 0 while keeping cash expense (-30)
    const afterDel = await req(app, "/api/wallet/balances/EUR", { method: "DELETE" });
    expect(afterDel.status).toBe(200);
    const eurDeleted = afterDel.data.holdings.find((h: { currency: string }) => h.currency === "EUR");
    expect(eurDeleted.initial_balance).toBe(0);
    expect(eurDeleted.current_balance).toBe(-30);
  });

  test("records currency exchanges across Wallet and Cards without distorting income/expenses and reverts on delete", async () => {
    const { app } = await makeTestApp();

    const card = (
      await req(app, "/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Main Debit",
          cardType: "debit",
          initialBalanceRon: 5000,
        }),
      })
    ).data;

    await req(app, "/api/wallet/balances/RON", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 3000 }),
    });

    // Reject same-currency wallet->wallet exchange
    const invalidRes = await req(app, "/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-10",
        fromSourceType: "wallet",
        fromCurrency: "RON",
        fromAmount: 500,
        toSourceType: "wallet",
        toCurrency: "RON",
        toAmount: 500,
      }),
    });
    expect(invalidRes.status).toBe(400);

    // 1. Wallet RON -> Wallet EUR (2500 RON -> 500 EUR, fee 10 RON)
    const ex1 = await req(app, "/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-10",
        fromSourceType: "wallet",
        fromCurrency: "RON",
        fromAmount: 2500,
        toSourceType: "wallet",
        toCurrency: "EUR",
        toAmount: 500,
        feeRon: 10,
      }),
    });
    expect(ex1.status).toBe(200);
    const ron1 = ex1.data.wallet.holdings.find((h: { currency: string }) => h.currency === "RON");
    const eur1 = ex1.data.wallet.holdings.find((h: { currency: string }) => h.currency === "EUR");
    expect(ron1.current_balance).toBe(490); // 3000 - 2500 - 10
    expect(eur1.current_balance).toBe(500);

    // 2. Card RON -> Wallet RON (ATM withdrawal 1000 RON + 5 RON fee)
    const ex2 = await req(app, "/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-11",
        fromSourceType: "card",
        fromCardId: card.id,
        fromCurrency: "RON",
        fromAmount: 1000,
        toSourceType: "wallet",
        toCurrency: "RON",
        toAmount: 1000,
        feeRon: 5,
      }),
    });
    expect(ex2.status).toBe(200);

    // 3. Wallet EUR -> Card EUR/RON (deposit 100 EUR into card)
    const ex3 = await req(app, "/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-12",
        fromSourceType: "wallet",
        fromCurrency: "EUR",
        fromAmount: 100,
        toSourceType: "card",
        toCardId: card.id,
        toCurrency: "EUR",
        toAmount: 100,
      }),
    });
    expect(ex3.status).toBe(200);

    // Check card balance: 5000 - (1000 + 5) + (100 * 4.98) = 4493
    const cardsRes = await req(app, "/api/cards");
    expect(cardsRes.data[0].current_balance_ron).toBe(4493);

    // Check wallet balances: RON = 490 + 1000 = 1490, EUR = 500 - 100 = 400
    const walletRes = await req(app, "/api/wallet");
    expect(walletRes.data.holdings.find((h: { currency: string }) => h.currency === "RON").current_balance).toBe(1490);
    expect(walletRes.data.holdings.find((h: { currency: string }) => h.currency === "EUR").current_balance).toBe(400);

    // Overview income/expenses remain 0 (exchanges are not income/expense)
    const ov = await req(app, "/api/reports/overview?month=2026-11");
    expect(ov.status).toBe(200);
    expect(ov.data.summary.incomeRon).toBe(0);
    expect(ov.data.summary.expensesRon).toBe(0);
    expect(ov.data.walletSummary.currencyCount).toBe(2);

    // Delete ex1 -> balances revert cleanly
    const delRes = await req(app, `/api/exchanges/${ex1.data.exchange.id}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    const walletAfterDel = await req(app, "/api/wallet");
    expect(walletAfterDel.data.holdings.find((h: { currency: string }) => h.currency === "RON").current_balance).toBe(4000); // 3000 + 1000
    expect(walletAfterDel.data.holdings.find((h: { currency: string }) => h.currency === "EUR").current_balance).toBe(-100);
  });

  test("dynamically simulates foreign-currency rent using wallet coverage and closest FX rates at show time", async () => {
    const { db, app } = await makeTestApp();

    // Seed historical BNR rates so Nov 15 uses 4.9500 and Dec 15 uses 5.0500 (closest on or before)
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO fx_rate_history (currency, rate_date, rate_to_ron, multiplier, source, fetched_at)
       VALUES ('EUR', '2026-11-10', 4.9500, 1, 'bnr', $1),
              ('EUR', '2026-12-10', 5.0500, 1, 'bnr', $1)`,
      [now]
    );

    // Create monthly EUR rent (500 EUR, no card -> Cash Wallet) starting 2026-11-01 on day 15
    const created = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Apartment Rent",
        merchant: "Landlord",
        expenseType: "rent",
        amount: 500,
        currency: "EUR",
        frequency: "monthly",
        billingDay: 15,
        startDate: "2026-11-01",
      }),
    });
    expect(created.status).toBe(200);
    const ruleId = created.data.recurring.id;

    // Step 1: 0 EUR in wallet -> both Nov & Dec simulated occurrences are uncovered ('none')
    // and converted using closest date rate (4.95 for Nov 15, 5.05 for Dec 15)
    const novTx1 = await req(app, "/api/transactions?month=2026-11");
    const decTx1 = await req(app, "/api/transactions?month=2026-12");
    const novRent1 = novTx1.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === ruleId);
    const decRent1 = decTx1.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === ruleId);

    expect(novRent1.wallet_coverage_status).toBe("none");
    expect(novRent1.wallet_covered_amount).toBe(0);
    expect(novRent1.wallet_uncovered_amount).toBe(500);
    expect(novRent1.exchange_rate).toBe(4.95);
    expect(novRent1.exchange_rate_date).toBe("2026-11-10");
    expect(novRent1.total_ron).toBe(2475); // 500 * 4.95

    expect(decRent1.wallet_coverage_status).toBe("none");
    expect(decRent1.exchange_rate).toBe(5.05);
    expect(decRent1.exchange_rate_date).toBe("2026-12-10");
    expect(decRent1.total_ron).toBe(2525); // 500 * 5.05

    // Overview for Nov should match 2475 RON
    const ov1 = await req(app, "/api/reports/overview?month=2026-11");
    expect(ov1.data.summary.expensesRon).toBe(2475);

    // Step 2: Exchange 2500 RON -> 500 EUR into wallet -> Nov becomes 'covered', Dec stays 'none'
    await req(app, "/api/wallet/balances/RON", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 3000 }),
    });
    const exRes = await req(app, "/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-12",
        fromSourceType: "wallet",
        fromCurrency: "RON",
        fromAmount: 2500,
        toSourceType: "wallet",
        toCurrency: "EUR",
        toAmount: 500,
      }),
    });
    expect(exRes.status).toBe(200);

    const novTx2 = await req(app, "/api/transactions?month=2026-11");
    const decTx2 = await req(app, "/api/transactions?month=2026-12");
    const novRent2 = novTx2.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === ruleId);
    const decRent2 = decTx2.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === ruleId);

    expect(novRent2.wallet_coverage_status).toBe("covered");
    expect(novRent2.wallet_covered_amount).toBe(500);
    expect(novRent2.wallet_uncovered_amount).toBe(0);
    expect(novRent2.uncovered_ron).toBe(0);

    expect(decRent2.wallet_coverage_status).toBe("none");
    expect(decRent2.wallet_covered_amount).toBe(0);
    expect(decRent2.wallet_uncovered_amount).toBe(500);

    // Step 3: Change recurring rent amount from 500 EUR to 700 EUR -> Nov dynamically becomes 'partial'
    const patchRes = await req(app, `/api/recurring-expenses/${ruleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: 700 }),
    });
    expect(patchRes.status).toBe(200);

    const novTx3 = await req(app, "/api/transactions?month=2026-11");
    const novRent3 = novTx3.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === ruleId);
    expect(novRent3.original_amount).toBe(700);
    expect(novRent3.wallet_coverage_status).toBe("partial");
    expect(novRent3.wallet_covered_amount).toBe(500);
    expect(novRent3.wallet_uncovered_amount).toBe(200);
    expect(novRent3.uncovered_ron).toBe(990); // 200 * 4.95
    expect(novRent3.total_ron).toBe(3465); // 700 * 4.95

    // Recurring detail occurrences also reflect the dynamic coverage
    const detailRes = await req(app, `/api/recurring-expenses/${ruleId}?month=2026-11`);
    const novOcc = detailRes.data.occurrences.find((o: { period_month: string }) => o.period_month === "2026-11");
    expect(novOcc.wallet_coverage_status).toBe("partial");
    expect(novOcc.wallet_covered_amount).toBe(500);
    expect(novOcc.wallet_uncovered_amount).toBe(200);

    // Step 4: Confirm Nov occurrence as billed (500 EUR) -> deducts 500 EUR from wallet & locks tx
    const confirmRes = await req(
      app,
      `/api/recurring-expenses/${ruleId}/occurrences/${novOcc.id}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 500,
          billedDate: "2026-11-15",
          cardId: null,
        }),
      }
    );
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.data.transaction.exchange_rate).toBe(4.95);

    const walletFinal = await req(app, "/api/wallet");
    const eurFinal = walletFinal.data.holdings.find((h: { currency: string }) => h.currency === "EUR");
    expect(eurFinal.current_balance).toBe(0); // 500 exchanged - 500 billed

    // Dec simulated occurrence remains uncovered at 700 EUR
    const decTx4 = await req(app, "/api/transactions?month=2026-12");
    const decRent4 = decTx4.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === ruleId);
    expect(decRent4.original_amount).toBe(700);
    expect(decRent4.wallet_coverage_status).toBe("none");
  });

  test("simulated foreign-currency Cash Wallet recurring income covers subsequent simulated cash expenses and updates wallet on confirm", async () => {
    const { app } = await makeTestApp();

    // 1. Recurring EUR cash income on day 5 (600 EUR, cardId = null -> Cash Wallet)
    const incomeRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        name: "Cash EUR Rent Income",
        incomeType: "rental",
        amount: 600,
        currency: "EUR",
        frequency: "monthly",
        billingDay: 5,
        startDate: "2026-11-01",
        defaultCardId: null,
      }),
    });
    expect(incomeRes.status).toBe(200);
    const incomeRuleId = incomeRes.data.recurring.id as string;

    // 2. Recurring EUR cash rent expense on day 15 (500 EUR, cardId = null -> Cash Wallet)
    const expenseRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        name: "Cash EUR Rent Expense",
        expenseType: "rent",
        amount: 500,
        currency: "EUR",
        frequency: "monthly",
        billingDay: 15,
        startDate: "2026-11-01",
        defaultCardId: null,
      }),
    });
    expect(expenseRes.status).toBe(200);
    const expenseRuleId = expenseRes.data.recurring.id as string;

    // Day 5 simulated EUR cash income covers Day 15 simulated EUR cash expense
    const novTx = await req(app, "/api/transactions?month=2026-11");
    expect(novTx.status).toBe(200);
    const novIncome = novTx.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === incomeRuleId);
    const novExpense = novTx.data.find((t: { recurring_expense_id: string }) => t.recurring_expense_id === expenseRuleId);

    expect(novIncome.type).toBe("income");
    expect(novIncome.wallet_coverage_status).toBeNull();
    expect(novExpense.wallet_coverage_status).toBe("covered");
    expect(novExpense.wallet_covered_amount).toBe(500);
    expect(novExpense.wallet_uncovered_amount).toBe(0);

    // Confirming the EUR cash income updates live wallet cash_income and current_balance
    const confirmInc = await req(
      app,
      `/api/recurring-expenses/${incomeRuleId}/occurrences/${novIncome.recurring_occurrence_id}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 600,
          billedDate: "2026-11-05",
          cardId: null,
        }),
      }
    );
    expect(confirmInc.status).toBe(200);

    const walletAfter = await req(app, "/api/wallet");
    const eurHolding = walletAfter.data.holdings.find((h: { currency: string }) => h.currency === "EUR");
    expect(eurHolding.cash_income).toBe(600);
    expect(eurHolding.current_balance).toBe(600);
  });
});
