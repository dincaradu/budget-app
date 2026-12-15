import { afterEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { createDatabase, type DbClient } from "../src/db";
import { fetchProviderModels } from "../src/services/aiModels";
import { getAiUsageSummary, recordAiUsage } from "../src/services/aiUsage";
import { applyLoanLearning, exactLenderKey, normalizeLenderKey } from "../src/services/loanAiLearning";
import { type ParsedLoanScheduleResult } from "../src/services/loanScheduleParser";
import { extractForeignCurrencyHint, parseCsvText, parseFlexibleNumber } from "../src/services/csv";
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
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-test-uploads-"));
  const app = createApp(db, { uploadsDir });
  return { db, app, uploadsDir };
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

describe("CSV & FX parsing helpers", () => {
  test("parses Romanian and US numbers accurately", () => {
    expect(parseFlexibleNumber("1.234,56 RON")).toBe(1234.56);
    expect(parseFlexibleNumber("-48,90")).toBe(-48.9);
    expect(parseFlexibleNumber("1,250.75")).toBe(1250.75);
    expect(parseFlexibleNumber("(50.00)")).toBe(-50);
  });

  test("extracts foreign currency hints from bank descriptions", () => {
    expect(extractForeignCurrencyHint("POS VIENNA CAFE EUR 24.50")).toEqual({
      amount: 24.5,
      currency: "EUR",
    });
    expect(extractForeignCurrencyHint("CARD AMAZON 19,99 USD")).toEqual({
      amount: 19.99,
      currency: "USD",
    });
  });

  test("parses semicolon CSV bank statements", () => {
    const csv = "Data;Detalii;Debit;Credit;Comision\n2026-11-10;Mega Image;124,50;;0\n2026-11-11;Salariu;;8500,00;0";
    const parsed = parseCsvText(csv);
    expect(parsed.delimiter).toBe(";");
    expect(parsed.rows.length).toBe(2);
  });
});

describe("Budget API end-to-end flows", () => {
  test("creates multi-currency expense, imports bank statement, suggests match, and reconciles with commission", async () => {
    const { app } = await makeTestApp();

    // 1. Create manual income in RON and manual expense in EUR
    const incomeRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-01",
        description: "Monthly Salary",
        categoryId: "cat_salary",
        originalAmount: 10000,
        originalCurrency: "RON",
      }),
    });
    expect(incomeRes.status).toBe(200);
    expect(incomeRes.data.total_ron).toBe(10000);

    const eurExpenseRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-12",
        description: "Hotel Booking Vienna",
        merchant: "Booking.com",
        categoryId: "cat_travel",
        originalAmount: 100,
        originalCurrency: "EUR",
      }),
    });
    expect(eurExpenseRes.status).toBe(200);
    expect(eurExpenseRes.data.amount_ron).toBe(498); // default 4.98 EUR/RON

    // 2. Import CSV bank statement with RON settled amount + explicit fee + separate commission row
    const csvText = [
      "Date,Description,Amount,Currency,Fee",
      "2026-11-13,POS BOOKING.COM VIENNA EUR 100.00,-502.50,RON,5.00",
      "2026-11-14,Comision administrare cont,-12.00,RON,0",
    ].join("\n");

    const importRes = await req(app, "/api/bank/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ csvText, filename: "november.csv", bankName: "ING" }),
    });
    expect(importRes.status).toBe(200);
    expect(importRes.data.insertedCount).toBe(2);

    // 3. Verify match suggestions find the 100 EUR expense for the 502.50 RON bank debit
    const entriesRes = await req(app, "/api/bank/entries?status=unmatched");
    expect(entriesRes.status).toBe(200);
    const bookingEntry = entriesRes.data.find((e: { description: string }) =>
      e.description.includes("BOOKING.COM")
    );
    expect(bookingEntry).toBeDefined();
    expect(bookingEntry.suggestions.length).toBeGreaterThan(0);
    expect(bookingEntry.suggestions[0].transaction.id).toBe(eurExpenseRes.data.id);

    // 4. Match & reconcile with bank settled RON and commission
    const matchRes = await req(app, `/api/bank/entries/${bookingEntry.id}/match`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transactionId: eurExpenseRes.data.id,
        amountRon: 502.5,
        commissionRon: 5.0,
        updateDate: true,
      }),
    });
    expect(matchRes.status).toBe(200);
    expect(matchRes.data.transaction.reconciliation_status).toBe("matched");
    expect(matchRes.data.transaction.exchange_rate).toBe(5.025);
    expect(matchRes.data.transaction.commission_ron).toBe(5);
    expect(matchRes.data.transaction.total_ron).toBe(507.5);

    // 5. Create fee transaction from remaining bank fee entry
    const feeEntry = entriesRes.data.find((e: { is_fee_entry: number }) => e.is_fee_entry === 1);
    const feeCreateRes = await req(app, `/api/bank/entries/${feeEntry.id}/create-transaction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(feeCreateRes.status).toBe(200);
    expect(feeCreateRes.data.transaction.category_id).toBe("cat_fees");

    // 6. Verify overview report totals
    const reportRes = await req(app, "/api/reports/overview?month=2026-11");
    expect(reportRes.status).toBe(200);
    expect(reportRes.data.summary.incomeRon).toBe(10000);
    expect(reportRes.data.summary.expensesRon).toBe(519.5); // 507.5 + 12.0
    expect(reportRes.data.summary.commissionsRon).toBe(5);
    expect(reportRes.data.summary.unmatchedBankCount).toBe(0);
  });

  test("uploads receipt, saves line items, and adds total to budget", async () => {
    const { app } = await makeTestApp();

    const form = new FormData();
    const fakePng = new File([new Uint8Array([137, 80, 78, 71])], "receipt.png", {
      type: "image/png",
    });
    form.append("file", fakePng);

    const uploadRes = await req(app, "/api/receipts/upload", {
      method: "POST",
      body: form,
    });
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.data.receipt.id).toBeDefined();
    expect(uploadRes.data.aiConfigured).toBe(false);

    const receiptId = uploadRes.data.receipt.id;
    const saveRes = await req(app, `/api/receipts/${receiptId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        merchant: "Lidl Romania",
        receiptDate: "2026-11-20",
        currency: "RON",
        total: 68.5,
        categoryId: "cat_groceries",
        approveToBudget: true,
        items: [
          { name: "Lapte 3.5%", quantity: 2, unitPrice: 7.5, totalPrice: 15, categoryTag: "Dairy" },
          { name: "Mere Golden", quantity: 1.5, unitPrice: 6, totalPrice: 9, categoryTag: "Produce" },
          { name: "Cafea Boabe", quantity: 1, unitPrice: 44.5, totalPrice: 44.5, categoryTag: "Beverages" },
        ],
      }),
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.data.receipt.status).toBe("approved");
    expect(saveRes.data.items.length).toBe(3);
    expect(saveRes.data.transactionId).toBeDefined();

    const reportRes = await req(app, "/api/reports/overview?month=2026-11");
    expect(reportRes.status).toBe(200);
    expect(reportRes.data.summary.expensesRon).toBe(68.5);
    expect(reportRes.data.topReceiptItems.length).toBe(3);
    expect(reportRes.data.topReceiptItems[0].name).toBe("Cafea Boabe");
  });

  test("edits an existing salary transaction and updates overview totals", async () => {
    const { app } = await makeTestApp();

    const createRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-01",
        description: "Monthly Salary",
        merchant: "Acme Corp",
        categoryId: "cat_salary",
        originalAmount: 8000,
        originalCurrency: "RON",
      }),
    });
    expect(createRes.status).toBe(200);
    const txId = createRes.data.id;

    const patchRes = await req(app, `/api/transactions/${txId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-05",
        description: "November Salary (Corrected)",
        originalAmount: 10500,
        commissionRon: 15,
        notes: "Fixed typo in salary amount",
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.data.original_amount).toBe(10500);
    expect(patchRes.data.amount_ron).toBe(10500);
    expect(patchRes.data.commission_ron).toBe(15);
    expect(patchRes.data.total_ron).toBe(10485);
    expect(patchRes.data.date).toBe("2026-11-05");
    expect(patchRes.data.description).toBe("November Salary (Corrected)");
    expect(patchRes.data.notes).toBe("Fixed typo in salary amount");
    expect(patchRes.data.category_name).toBe("Salary");
    expect(patchRes.data.receipt_item_count).toBe(0);

    const reportRes = await req(app, "/api/reports/overview?month=2026-11");
    expect(reportRes.status).toBe(200);
    expect(reportRes.data.summary.incomeRon).toBe(10485);
  });

  test("preserves reconciled FX rate on metadata edit, supports currency/type changes, and validates errors", async () => {
    const { app } = await makeTestApp();

    // 1. Create EUR expense and reconcile with custom bank settled amount/rate
    const eurTx = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-10",
        description: "Software License",
        categoryId: "cat_subscriptions",
        originalAmount: 100,
        originalCurrency: "EUR",
      }),
    });
    expect(eurTx.status).toBe(200);

    const importRes = await req(app, "/api/bank/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        csvText: "Date,Description,Amount,Currency,Fee\n2026-11-10,POS SOFTWARE EUR 100.00,-505.00,RON,0",
        filename: "fx.csv",
        bankName: "ING",
      }),
    });
    expect(importRes.status).toBe(200);

    const entriesRes = await req(app, "/api/bank/entries?status=unmatched");
    const entryId = entriesRes.data[0].id;
    const matchRes = await req(app, `/api/bank/entries/${entryId}/match`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transactionId: eurTx.data.id,
        amountRon: 505,
        commissionRon: 0,
      }),
    });
    expect(matchRes.status).toBe(200);
    expect(matchRes.data.transaction.exchange_rate).toBe(5.05);

    // 2. Edit only metadata -> custom reconciled exchange_rate & amount_ron stay intact
    const metaPatch = await req(app, `/api/transactions/${eurTx.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: "Annual Software License",
        notes: "Reconciled with ING",
      }),
    });
    expect(metaPatch.status).toBe(200);
    expect(metaPatch.data.exchange_rate).toBe(5.05);
    expect(metaPatch.data.amount_ron).toBe(505);
    expect(metaPatch.data.total_ron).toBe(505);

    // 3. Change currency and type with explicit exchange rate
    const ronTx = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-12",
        description: "Bonus",
        categoryId: "cat_other_income",
        originalAmount: 1000,
        originalCurrency: "RON",
      }),
    });
    expect(ronTx.status).toBe(200);

    const switchRes = await req(app, `/api/transactions/${ronTx.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        categoryId: "cat_other",
        originalAmount: 200,
        originalCurrency: "EUR",
        exchangeRate: 5.1,
        commissionRon: 10,
      }),
    });
    expect(switchRes.status).toBe(200);
    expect(switchRes.data.type).toBe("expense");
    expect(switchRes.data.original_currency).toBe("EUR");
    expect(switchRes.data.exchange_rate).toBe(5.1);
    expect(switchRes.data.amount_ron).toBe(1020);
    expect(switchRes.data.total_ron).toBe(1030);

    // 4. Error cases: 404 on unknown id, 400 on whitespace description
    const notFoundRes = await req(app, "/api/transactions/tx_does_not_exist", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: "Nope" }),
    });
    expect(notFoundRes.status).toBe(404);

    const blankDescRes = await req(app, `/api/transactions/${ronTx.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: "   " }),
    });
    expect(blankDescRes.status).toBe(400);
  });

  test("computes cumulative balance_after_ron across months, filters, edits, and deletes", async () => {
    const { app } = await makeTestApp();

    // 1. October income with commission: net total_ron = 1000 - 10 = 990
    const octIncome = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-10-28",
        description: "October Freelance",
        categoryId: "cat_freelance",
        originalAmount: 1000,
        originalCurrency: "RON",
        commissionRon: 10,
      }),
    });
    expect(octIncome.status).toBe(200);
    expect(octIncome.data.total_ron).toBe(990);
    expect(octIncome.data.balance_after_ron).toBe(990);

    // 2. November expense exceeding carry-over balance (goes negative): 990 - 1200 = -210
    const novBigExpense = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-02",
        description: "Rent",
        categoryId: "cat_housing",
        originalAmount: 1200,
        originalCurrency: "RON",
      }),
    });
    expect(novBigExpense.status).toBe(200);
    expect(novBigExpense.data.balance_after_ron).toBe(-210);

    // 3. Same-day subsequent income & expense (small delay ensures distinct created_at)
    const novSalary = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-05",
        description: "Salary",
        categoryId: "cat_salary",
        originalAmount: 2000,
        originalCurrency: "RON",
      }),
    });
    expect(novSalary.status).toBe(200);
    expect(novSalary.data.balance_after_ron).toBe(1790);

    await Bun.sleep(2);

    const novCoffee = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-05",
        description: "Coffee",
        categoryId: "cat_dining",
        originalAmount: 25.5,
        originalCurrency: "RON",
        commissionRon: 1.5,
      }),
    });
    expect(novCoffee.status).toBe(200);
    expect(novCoffee.data.total_ron).toBe(27);
    expect(novCoffee.data.balance_after_ron).toBe(1763);

    // 4. Query November transactions: newest-first order with carry-over balance
    const novList = await req(app, "/api/transactions?month=2026-11");
    expect(novList.status).toBe(200);
    expect(novList.data.map((t: { id: string }) => t.id)).toEqual([
      novCoffee.data.id,
      novSalary.data.id,
      novBigExpense.data.id,
    ]);
    expect(novList.data.map((t: { balance_after_ron: number }) => t.balance_after_ron)).toEqual([
      1763,
      1790,
      -210,
    ]);

    // 5. Filtering by type preserves each row's true ledger balance_after_ron
    const novExpenses = await req(app, "/api/transactions?month=2026-11&type=expense");
    expect(novExpenses.status).toBe(200);
    expect(novExpenses.data.map((t: { id: string }) => t.id)).toEqual([
      novCoffee.data.id,
      novBigExpense.data.id,
    ]);
    expect(novExpenses.data.map((t: { balance_after_ron: number }) => t.balance_after_ron)).toEqual([
      1763,
      -210,
    ]);

    // 6. Edit October income and delete Rent -> downstream November balances update
    const octPatch = await req(app, `/api/transactions/${octIncome.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ originalAmount: 1500, commissionRon: 0 }),
    });
    expect(octPatch.status).toBe(200);
    expect(octPatch.data.balance_after_ron).toBe(1500);

    const delRent = await req(app, `/api/transactions/${novBigExpense.data.id}`, {
      method: "DELETE",
    });
    expect(delRent.status).toBe(200);

    const novAfterUpdate = await req(app, "/api/transactions?month=2026-11");
    expect(novAfterUpdate.status).toBe(200);
    expect(novAfterUpdate.data.map((t: { id: string }) => t.id)).toEqual([
      novCoffee.data.id,
      novSalary.data.id,
    ]);
    expect(novAfterUpdate.data.map((t: { balance_after_ron: number }) => t.balance_after_ron)).toEqual([
      3473, // 1500 + 2000 - 27
      3500, // 1500 + 2000
    ]);
  });

  test("declares debit/credit cards, assigns transactions, and computes live card balances", async () => {
    const { app } = await makeTestApp();

    // Create debit and credit cards
    const debitRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ING Debit",
        cardType: "debit",
        bankName: "ING",
        last4: "4821",
        initialBalanceRon: 1500,
        color: "#6366f1",
      }),
    });
    expect(debitRes.status).toBe(200);
    expect(debitRes.data.current_balance_ron).toBe(1500);
    expect(debitRes.data.last4).toBe("4821");

    const creditRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "BT Star Credit",
        cardType: "credit",
        bankName: "Banca Transilvania",
        last4: "9001",
        initialBalanceRon: 0,
        creditLimitRon: 10000,
      }),
    });
    expect(creditRes.status).toBe(200);
    expect(creditRes.data.card_type).toBe("credit");
    expect(creditRes.data.credit_limit_ron).toBe(10000);

    // Edit card metadata & opening balance
    const patchCardRes = await req(app, `/api/cards/${debitRes.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ING Personal Debit",
        initialBalanceRon: 2000,
      }),
    });
    expect(patchCardRes.status).toBe(200);
    expect(patchCardRes.data.name).toBe("ING Personal Debit");
    expect(patchCardRes.data.current_balance_ron).toBe(2000);

    // Assign income (+3000) and expense (-250 - 5 commission = -255) to debit card
    const salaryTx = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-05",
        description: "Salary",
        categoryId: "cat_salary",
        cardId: debitRes.data.id,
        originalAmount: 3000,
        originalCurrency: "RON",
      }),
    });
    expect(salaryTx.status).toBe(200);
    expect(salaryTx.data.card_id).toBe(debitRes.data.id);
    expect(salaryTx.data.card_name).toBe("ING Personal Debit");

    const groceryTx = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-06",
        description: "Mega Image",
        categoryId: "cat_groceries",
        cardId: debitRes.data.id,
        originalAmount: 250,
        originalCurrency: "RON",
        commissionRon: 5,
      }),
    });
    expect(groceryTx.status).toBe(200);

    // Verify debit card balance = 2000 + 3000 - 255 = 4745
    let cardsList = await req(app, "/api/cards");
    let debitCard = cardsList.data.find((c: { id: string }) => c.id === debitRes.data.id);
    expect(debitCard.current_balance_ron).toBe(4745);
    expect(debitCard.tx_count).toBe(2);

    // Filter transactions by cardId
    const filteredByCard = await req(app, `/api/transactions?cardId=${debitRes.data.id}`);
    expect(filteredByCard.status).toBe(200);
    expect(filteredByCard.data.length).toBe(2);

    // Reassign groceryTx to credit card -> debit becomes 5000, credit becomes -255
    const moveTxRes = await req(app, `/api/transactions/${groceryTx.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cardId: creditRes.data.id }),
    });
    expect(moveTxRes.status).toBe(200);
    expect(moveTxRes.data.card_id).toBe(creditRes.data.id);

    cardsList = await req(app, "/api/cards");
    debitCard = cardsList.data.find((c: { id: string }) => c.id === debitRes.data.id);
    let creditCard = cardsList.data.find((c: { id: string }) => c.id === creditRes.data.id);
    expect(debitCard.current_balance_ron).toBe(5000);
    expect(creditCard.current_balance_ron).toBe(-255);

    // Delete groceryTx -> credit balance returns to 0
    await req(app, `/api/transactions/${groceryTx.data.id}`, { method: "DELETE" });
    cardsList = await req(app, "/api/cards");
    creditCard = cardsList.data.find((c: { id: string }) => c.id === creditRes.data.id);
    expect(creditCard.current_balance_ron).toBe(0);
  });

  test("transfers money between cards without distorting income/expense reports and preserves surviving card balance on delete", async () => {
    const { app } = await makeTestApp();

    const cardA = (
      await req(app, "/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Main Debit",
          cardType: "debit",
          initialBalanceRon: 4000,
        }),
      })
    ).data;

    const cardB = (
      await req(app, "/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Credit Card",
          cardType: "credit",
          initialBalanceRon: -500,
          creditLimitRon: 5000,
        }),
      })
    ).data;

    // Validation: same card rejected 400, missing card rejected 404
    const sameCardRes = await req(app, "/api/card-transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromCardId: cardA.id,
        toCardId: cardA.id,
        date: "2026-11-10",
        amountRon: 100,
      }),
    });
    expect(sameCardRes.status).toBe(400);

    const missingCardRes = await req(app, "/api/card-transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromCardId: cardA.id,
        toCardId: "card_missing",
        date: "2026-11-10",
        amountRon: 100,
      }),
    });
    expect(missingCardRes.status).toBe(404);

    // Transfer 600 RON + 5 RON fee from Main Debit to Credit Card
    const trfRes = await req(app, "/api/card-transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromCardId: cardA.id,
        toCardId: cardB.id,
        date: "2026-11-12",
        amountRon: 600,
        feeRon: 5,
        description: "Pay off credit card",
      }),
    });
    expect(trfRes.status).toBe(200);
    expect(trfRes.data.fromCard.current_balance_ron).toBe(3395); // 4000 - 600 - 5
    expect(trfRes.data.toCard.current_balance_ron).toBe(100); // -500 + 600

    // Overview income/expenses remain 0 (transfers do not count as income/expenses)
    const overview = await req(app, "/api/reports/overview?month=2026-11");
    expect(overview.status).toBe(200);
    expect(overview.data.summary.incomeRon).toBe(0);
    expect(overview.data.summary.expensesRon).toBe(0);
    expect(overview.data.cardsSummary.totalBalanceRon).toBe(3495);

    // Delete transfer -> balances revert
    const delTrfRes = await req(app, `/api/card-transfers/${trfRes.data.transfer.id}`, {
      method: "DELETE",
    });
    expect(delTrfRes.status).toBe(200);

    const cardsAfterDel = await req(app, "/api/cards");
    expect(
      cardsAfterDel.data.find((c: { id: string }) => c.id === cardA.id).current_balance_ron
    ).toBe(4000);
    expect(
      cardsAfterDel.data.find((c: { id: string }) => c.id === cardB.id).current_balance_ron
    ).toBe(-500);

    // Re-create transfer and delete cardA -> cardB keeps its +500 balance from transfer
    await req(app, "/api/card-transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromCardId: cardA.id,
        toCardId: cardB.id,
        date: "2026-11-13",
        amountRon: 500,
      }),
    });
    await req(app, `/api/cards/${cardA.id}`, { method: "DELETE" });

    const cardsAfterCardDel = await req(app, "/api/cards");
    expect(cardsAfterCardDel.data.length).toBe(1);
    expect(cardsAfterCardDel.data[0].current_balance_ron).toBe(0);

    const transfersList = await req(app, "/api/card-transfers");
    expect(transfersList.data.length).toBe(1);
    expect(transfersList.data[0].from_card_id).toBeNull();
    expect(transfersList.data[0].from_card_name).toBe("Main Debit");
  });

  test("uploads bank statement file with card association, saves raw bytes for download, propagates card to transactions, and cleans up on delete", async () => {
    const { app, uploadsDir } = await makeTestApp();
    const statementsDir = join(uploadsDir, "statements");

    const card = (
      await req(app, "/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Revolut Card",
          cardType: "debit",
          bankName: "Revolut",
          initialBalanceRon: 1000,
        }),
      })
    ).data;

    // Create an unmatched manual transaction with no card yet
    const manualTx = (
      await req(app, "/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "expense",
          date: "2026-11-15",
          description: "Coffee Shop",
          categoryId: "cat_dining",
          originalAmount: 25,
          originalCurrency: "RON",
        }),
      })
    ).data;
    expect(manualTx.card_id).toBeNull();

    // Upload CSV statement file via multipart FormData
    const csvContent = [
      "Date,Description,Amount,Currency,Fee",
      "2026-11-15,POS COFFEE SHOP,-25.00,RON,0",
      "2026-11-16,CARREFOUR MARKET,-120.00,RON,0",
    ].join("\n");

    const form = new FormData();
    form.append(
      "file",
      new File([csvContent], "revolut-nov.csv", { type: "text/csv" })
    );
    form.append("bankName", "Revolut");
    form.append("cardId", card.id);

    const uploadRes = await req(app, "/api/bank/import-file", {
      method: "POST",
      body: form,
    });
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.data.filename).toBe("revolut-nov.csv");
    expect(uploadRes.data.cardId).toBe(card.id);
    expect(uploadRes.data.insertedCount).toBe(2);
    expect(existsSync(join(statementsDir, uploadRes.data.storedFilename))).toBe(true);

    // List saved bank imports
    const importsRes = await req(app, "/api/bank/imports");
    expect(importsRes.status).toBe(200);
    expect(importsRes.data.length).toBe(1);
    expect(importsRes.data[0].card_id).toBe(card.id);
    expect(importsRes.data[0].card_name).toBe("Revolut Card");
    expect(importsRes.data[0].has_file).toBe(true);

    // Download the saved statement file and verify exact raw contents & header
    const downloadRaw = await app.handle(
      new Request(
        `http://localhost/api/bank/imports/${uploadRes.data.importId}/download`,
        await withAuthCookie(app)
      )
    );
    expect(downloadRaw.status).toBe(200);
    expect(downloadRaw.headers.get("content-disposition")).toContain('filename="revolut-nov.csv"');
    expect(await downloadRaw.text()).toBe(csvContent);

    // Match manualTx to coffee entry -> inherits statement's card
    const entriesRes = await req(app, "/api/bank/entries?status=unmatched");
    expect(entriesRes.status).toBe(200);
    const coffeeEntry = entriesRes.data.find((e: { description: string }) =>
      e.description.includes("COFFEE")
    );
    const marketEntry = entriesRes.data.find((e: { description: string }) =>
      e.description.includes("CARREFOUR")
    );
    expect(coffeeEntry.card_id).toBe(card.id);

    const matchRes = await req(app, `/api/bank/entries/${coffeeEntry.id}/match`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transactionId: manualTx.id }),
    });
    expect(matchRes.status).toBe(200);
    expect(matchRes.data.transaction.card_id).toBe(card.id);

    // Create transaction from market entry -> inherits statement's card
    const createRes = await req(app, `/api/bank/entries/${marketEntry.id}/create-transaction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryId: "cat_groceries" }),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.data.transaction.card_id).toBe(card.id);

    // Card balance updated: 1000 - 25 - 120 = 855
    const cardsList = await req(app, "/api/cards");
    expect(cardsList.data[0].current_balance_ron).toBe(855);
    expect(cardsList.data[0].statement_count).toBe(1);

    // Delete bank import -> removes disk file and unmatches linked transactions
    const delImportRes = await req(app, `/api/bank/imports/${uploadRes.data.importId}`, {
      method: "DELETE",
    });
    expect(delImportRes.status).toBe(200);
    expect(existsSync(join(statementsDir, uploadRes.data.storedFilename))).toBe(false);

    const downloadAfterDel = await app.handle(
      new Request(
        `http://localhost/api/bank/imports/${uploadRes.data.importId}/download`,
        await withAuthCookie(app)
      )
    );
    expect(downloadAfterDel.status).toBe(404);

    const txAfterDel = await req(app, "/api/transactions");
    const unmatchedManual = txAfterDel.data.find((t: { id: string }) => t.id === manualTx.id);
    expect(unmatchedManual.reconciliation_status).toBe("unmatched");
    expect(unmatchedManual.bank_entry_id).toBeNull();
  });

  test("migrates an older database missing cards tables and new columns cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "budget-migrate-"));
    const dbPath = join(dir, "legacy.db");
    const dbUrl = `sqlite://${dbPath}`;
    const legacy = new SQL(dbUrl);
    await legacy.unsafe(`
      CREATE TABLE categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        color TEXT NOT NULL,
        monthly_limit_ron REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )
    `);
    await legacy.unsafe(`
      CREATE TABLE bank_imports (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        bank_name TEXT NOT NULL DEFAULT 'Custom CSV',
        row_count INTEGER NOT NULL DEFAULT 0,
        imported_at TEXT NOT NULL
      )
    `);
    await legacy.unsafe(`
      CREATE TABLE transactions (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        date TEXT NOT NULL,
        description TEXT NOT NULL,
        merchant TEXT NOT NULL DEFAULT '',
        category_id TEXT,
        original_amount REAL NOT NULL,
        original_currency TEXT NOT NULL DEFAULT 'RON',
        amount_ron REAL NOT NULL,
        exchange_rate REAL NOT NULL DEFAULT 1,
        commission_ron REAL NOT NULL DEFAULT 0,
        total_ron REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        reconciliation_status TEXT NOT NULL DEFAULT 'unmatched',
        receipt_id TEXT,
        bank_entry_id TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacy.close();

    const migrated = await createDatabase(dbUrl);
    openDbs.push(migrated);
    const txCols = (await migrated.queryAll<{ name: string }>("PRAGMA table_info(transactions)")).map(
      (c) => c.name
    );
    const impCols = (await migrated.queryAll<{ name: string }>("PRAGMA table_info(bank_imports)")).map(
      (c) => c.name
    );
    const tables = (
      await migrated.queryAll<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table'"
      )
    ).map((t) => t.name);

    expect(txCols).toContain("card_id");
    expect(txCols).toContain("loan_id");
    expect(txCols).toContain("loan_installment_id");
    expect(txCols).toContain("loan_prepayment_id");
    expect(impCols).toContain("card_id");
    expect(impCols).toContain("stored_filename");
    expect(impCols).toContain("mime_type");
    expect(impCols).toContain("file_size");
    expect(tables).toContain("cards");
    expect(tables).toContain("card_transfers");
    expect(tables).toContain("loans");
    expect(tables).toContain("loan_installments");
    expect(tables).toContain("loan_rate_changes");
    expect(tables).toContain("loan_prepayments");
  });

  test("manages generated mortgage loan, APR reset, timeline/overview inclusion, delay, pay/unpay, and advance repayment", async () => {
    const { app } = await makeTestApp();

    // Create a card with 10,000 RON initial balance
    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ING Debit",
        cardType: "debit",
        initialBalanceRon: 10000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    // Create a 12-month generated loan at 6% APR starting 2026-11-01 due on day 15
    const createRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Home Mortgage",
        lender: "ING Bank",
        loanType: "mortgage",
        scheduleMode: "generated",
        principal: 12000,
        currency: "RON",
        annualInterestRate: 6,
        termMonths: 12,
        startDate: "2026-11-01",
        dueDay: 15,
        defaultCardId: cardId,
        canBePostponed: true,
      }),
    });
    expect(createRes.status).toBe(200);
    const loanId = createRes.data.loan.id as string;
    expect(createRes.data.installments.length).toBe(12);
    expect(createRes.data.installments[0].scheduled_due_date).toBe("2026-11-15");
    expect(createRes.data.installments[11].remaining_balance).toBe(0);

    // Unpaid planned installment appears in 2026-11 timeline and overview, but NOT in card balance or includePlanned=false
    const novTxRes = await req(app, "/api/transactions?month=2026-11");
    expect(novTxRes.status).toBe(200);
    expect(novTxRes.data.length).toBe(1);
    expect(novTxRes.data[0].is_planned).toBe(1);
    expect(novTxRes.data[0].loan_id).toBe(loanId);

    const realOnlyRes = await req(app, "/api/transactions?month=2026-11&includePlanned=false");
    expect(realOnlyRes.data.length).toBe(0);

    const cardsBeforePay = await req(app, "/api/cards");
    expect(cardsBeforePay.data[0].current_balance_ron).toBe(10000);

    const ovBeforePay = await req(app, "/api/reports/overview?month=2026-11");
    const firstInstallmentTotal = createRes.data.installments[0].total_amount as number;
    expect(ovBeforePay.data.summary.expensesRon).toBe(firstInstallmentTotal);
    expect(ovBeforePay.data.loansSummary.loanCount).toBe(1);
    expect(ovBeforePay.data.loansSummary.monthlyInstallmentsDueRon).toBe(firstInstallmentTotal);

    // Pay installment #1 -> creates real transaction & deducts from card balance
    const inst1Id = createRes.data.installments[0].id as string;
    const payRes = await req(app, `/api/loans/${loanId}/installments/${inst1Id}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paidDate: "2026-11-15" }),
    });
    expect(payRes.status).toBe(200);
    expect(payRes.data.loan.paid_installments_count).toBe(1);
    expect(payRes.data.transaction.loan_installment_id).toBe(inst1Id);

    const cardsAfterPay = await req(app, "/api/cards");
    expect(cardsAfterPay.data[0].current_balance_ron).toBe(
      Math.round((10000 - firstInstallmentTotal) * 100) / 100
    );

    // Change APR mid-loan starting from installment #2 (from 6% to 9%)
    const aprRes = await req(app, `/api/loans/${loanId}/rate-change`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        newApr: 9,
        effectiveFromInstallment: 2,
        notes: "Fixed promo ended",
      }),
    });
    expect(aprRes.status).toBe(200);
    expect(aprRes.data.rateChanges.length).toBe(1);
    expect(aprRes.data.installments[0].apr_applied).toBe(6); // paid installment untouched
    expect(aprRes.data.installments[1].apr_applied).toBe(9);
    expect(aprRes.data.installments[11].remaining_balance).toBe(0);

    // Delay installment #2 from 2026-12-15 to 2027-01-05
    const inst2Id = aprRes.data.installments[1].id as string;
    const delayRes = await req(app, `/api/loans/${loanId}/installments/${inst2Id}/delay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delayedDueDate: "2027-01-05", notes: "Salary delayed" }),
    });
    expect(delayRes.status).toBe(200);
    expect(delayRes.data.installments[1].status).toBe("delayed");
    expect(delayRes.data.installments[1].effective_due_date).toBe("2027-01-05");

    // 2026-12 should now have 0 installments; 2027-01 should have 2 (delayed #2 + scheduled #3)
    const decTx = await req(app, "/api/transactions?month=2026-12");
    expect(decTx.data.length).toBe(0);
    const janTx = await req(app, "/api/transactions?month=2027-01");
    expect(janTx.data.length).toBe(2);

    // Reset delay back to original date
    const resetDelayRes = await req(app, `/api/loans/${loanId}/installments/${inst2Id}/delay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delayedDueDate: null }),
    });
    expect(resetDelayRes.status).toBe(200);
    expect(resetDelayRes.data.installments[1].status).toBe("scheduled");
    expect(resetDelayRes.data.installments[1].effective_due_date).toBe("2026-12-15");

    // Preview and execute advance repayment (reduce_term)
    const previewRes = await req(app, `/api/loans/${loanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: 3000, strategy: "reduce_term", previewOnly: true }),
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.data.preview.monthsSaved).toBeGreaterThan(0);
    expect(previewRes.data.preview.interestSaved).toBeGreaterThan(0);

    const prepayRes = await req(app, `/api/loans/${loanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: 3000,
        feeAmount: 30,
        paymentDate: "2026-11-20",
        strategy: "reduce_term",
        cardId,
      }),
    });
    expect(prepayRes.status).toBe(200);
    expect(prepayRes.data.prepayments.length).toBe(1);
    expect(prepayRes.data.installments.length).toBeLessThan(12);
    expect(prepayRes.data.transaction.commission_ron).toBe(30);

    // Unpay installment #1 -> reverts status & restores card balance for that installment
    const unpayRes = await req(app, `/api/loans/${loanId}/installments/${inst1Id}/unpay`, {
      method: "POST",
    });
    expect(unpayRes.status).toBe(200);
    expect(unpayRes.data.installments[0].status).toBe("scheduled");
  });

  test("supports custom shopping loan schedule saved as-is with commissions and reduce_installment prepayment", async () => {
    const { app } = await makeTestApp();

    const customRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Electronics Store 3 Rates",
        lender: "tbi bank",
        loanType: "shopping",
        scheduleMode: "custom",
        principal: 1200,
        currency: "RON",
        startDate: "2026-11-01",
        dueDay: 20,
        customInstallments: [
          { scheduledDueDate: "2026-11-20", principalAmount: 400, interestAmount: 20, feeAmount: 10 },
          { scheduledDueDate: "2026-12-20", principalAmount: 400, interestAmount: 15, feeAmount: 10 },
          { scheduledDueDate: "2027-01-20", principalAmount: 400, interestAmount: 10, feeAmount: 10 },
        ],
      }),
    });
    expect(customRes.status).toBe(200);
    expect(customRes.data.installments.length).toBe(3);
    expect(customRes.data.installments[0].total_amount).toBe(430);
    expect(customRes.data.installments[0].fee_amount).toBe(10);

    const ovRes = await req(app, "/api/reports/overview?month=2026-11");
    expect(ovRes.data.summary.expensesRon).toBe(430);
    expect(ovRes.data.summary.commissionsRon).toBe(10);

    // Prepay 600 with reduce_installment on custom schedule
    const loanId = customRes.data.loan.id as string;
    const prepayRes = await req(app, `/api/loans/${loanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: 600,
        paymentDate: "2026-11-10",
        strategy: "reduce_installment",
      }),
    });
    expect(prepayRes.status).toBe(200);
    expect(prepayRes.data.installments.length).toBe(3);
    expect(prepayRes.data.loan.remaining_principal).toBe(600);
    expect(prepayRes.data.installments[0].principal_amount).toBe(200);
  });

  test("applies storno / external refund on shopping and generated loans without touching cards, cash wallet, transactions, or total_paid_amount", async () => {
    const { app } = await makeTestApp();

    // Seed card + cash wallet balance + verify initial transaction count
    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Shopping Card",
        cardType: "debit",
        initialBalanceRon: 2500,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    const walletRes = await req(app, "/api/wallet/balances/RON", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 500 }),
    });
    expect(walletRes.status).toBe(200);

    const txBeforeRes = await req(app, "/api/transactions");
    const realTxCountBefore = txBeforeRes.data.filter(
      (t: { is_planned?: boolean | number }) => !t.is_planned
    ).length;

    // 1. Custom 0% shopping loan of 1200 RON across 4 installments of 300 RON
    const shopLoanRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "eMAG Order",
        lender: "HeyBlu",
        loanType: "shopping",
        scheduleMode: "custom",
        principal: 1200,
        currency: "RON",
        startDate: "2026-11-01",
        dueDay: 15,
        defaultCardId: cardId,
        customInstallments: [
          { scheduledDueDate: "2026-11-15", principalAmount: 300, interestAmount: 0, feeAmount: 0 },
          { scheduledDueDate: "2026-12-15", principalAmount: 300, interestAmount: 0, feeAmount: 0 },
          { scheduledDueDate: "2027-01-15", principalAmount: 300, interestAmount: 0, feeAmount: 0 },
          { scheduledDueDate: "2027-02-15", principalAmount: 300, interestAmount: 0, feeAmount: 0 },
        ],
      }),
    });
    expect(shopLoanRes.status).toBe(200);
    const shopLoanId = shopLoanRes.data.loan.id as string;

    // Preview storno with reduce_next_installments
    const previewRes = await req(app, `/api/loans/${shopLoanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "storno",
        amount: 450,
        strategy: "reduce_next_installments",
        previewOnly: true,
      }),
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.data.preview.newRemainingPrincipal).toBe(750);
    expect(previewRes.data.preview.monthsSaved).toBe(1);
    expect(previewRes.data.preview.nextDueDateAfter).toBe("2026-12-15");

    // Apply storno (even if caller passes a cardId/feeAmount, storno must ignore them and create no transaction)
    const stornoNextRes = await req(app, `/api/loans/${shopLoanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "storno",
        amount: 450,
        feeAmount: 25,
        paymentDate: "2026-11-10",
        strategy: "reduce_next_installments",
        cardId,
        notes: "Returned keyboard",
      }),
    });
    expect(stornoNextRes.status).toBe(200);
    expect(stornoNextRes.data.transaction).toBeNull();
    expect(stornoNextRes.data.prepayment.kind).toBe("storno");
    expect(stornoNextRes.data.prepayment.card_id).toBeNull();
    expect(stornoNextRes.data.prepayment.transaction_id).toBeNull();
    expect(stornoNextRes.data.prepayment.fee_amount).toBe(0);
    expect(stornoNextRes.data.loan.remaining_principal).toBe(750);
    expect(stornoNextRes.data.loan.total_storno_amount).toBe(450);
    expect(stornoNextRes.data.loan.total_prepaid_amount).toBe(0);
    expect(stornoNextRes.data.loan.total_paid_amount).toBe(0);
    expect(stornoNextRes.data.installments.length).toBe(3);
    expect(stornoNextRes.data.installments[0].principal_amount).toBe(150);

    // Apply a second storno with reduce_installment and a third with reduce_term
    const stornoLowerRes = await req(app, `/api/loans/${shopLoanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "storno",
        amount: 150,
        paymentDate: "2026-11-12",
        strategy: "reduce_installment",
        notes: "Returned mouse",
      }),
    });
    expect(stornoLowerRes.status).toBe(200);
    expect(stornoLowerRes.data.transaction).toBeNull();
    expect(stornoLowerRes.data.loan.remaining_principal).toBe(600);
    expect(stornoLowerRes.data.loan.total_storno_amount).toBe(600);
    expect(stornoLowerRes.data.loan.total_paid_amount).toBe(0);

    const stornoTermRes = await req(app, `/api/loans/${shopLoanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "storno",
        amount: 240,
        paymentDate: "2026-11-14",
        strategy: "reduce_term",
      }),
    });
    expect(stornoTermRes.status).toBe(200);
    expect(stornoTermRes.data.transaction).toBeNull();
    expect(stornoTermRes.data.loan.remaining_principal).toBe(360);
    expect(stornoTermRes.data.loan.total_storno_amount).toBe(840);
    expect(stornoTermRes.data.loan.total_paid_amount).toBe(0);

    // 2. Also verify storno works on a non-shopping (generated personal) loan
    const personalLoanRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Personal Credit",
        lender: "ING",
        loanType: "personal",
        scheduleMode: "generated",
        principal: 6000,
        currency: "RON",
        annualInterestRate: 6,
        termMonths: 6,
        startDate: "2026-11-01",
        dueDay: 10,
        defaultCardId: cardId,
      }),
    });
    expect(personalLoanRes.status).toBe(200);
    const personalStornoRes = await req(
      app,
      `/api/loans/${personalLoanRes.data.loan.id}/prepay`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "storno",
          amount: 1000,
          paymentDate: "2026-11-15",
          strategy: "reduce_term",
        }),
      }
    );
    expect(personalStornoRes.status).toBe(200);
    expect(personalStornoRes.data.transaction).toBeNull();
    expect(personalStornoRes.data.loan.remaining_principal).toBe(5000);
    expect(personalStornoRes.data.loan.total_storno_amount).toBe(1000);
    expect(personalStornoRes.data.loan.total_paid_amount).toBe(0);

    // Confirm transactions, card balance, and cash wallet balance are completely unchanged
    const [txAfterRes, cardsAfterRes, walletAfterRes] = await Promise.all([
      req(app, "/api/transactions"),
      req(app, "/api/cards"),
      req(app, "/api/wallet"),
    ]);
    const realTxAfter = txAfterRes.data.filter(
      (t: { is_planned?: boolean | number }) => !t.is_planned
    );
    expect(realTxAfter.length).toBe(realTxCountBefore);
    const cardAfter = cardsAfterRes.data.find((c: { id: string }) => c.id === cardId);
    expect(cardAfter.current_balance_ron).toBe(2500);
    expect(walletAfterRes.data.totalBalanceRon).toBe(500);
  });

  test("simulates recurring expenses month-by-month, updates only unconfirmed simulated items on amount change, and locks confirmed billed occurrences", async () => {
    const { app } = await makeTestApp();

    // Create a card to test default card assignment and live balance impact upon confirmation
    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Main Debit",
        cardType: "debit",
        initialBalanceRon: 5000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    // 1. Create a variable HOA recurring expense (baseline 450 RON) starting 2026-11-01
    const hoaRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Homeowners Association",
        merchant: "Asociatia Bloc 4",
        expenseType: "hoa",
        isVariable: true,
        amount: 450,
        currency: "RON",
        frequency: "monthly",
        billingDay: 15,
        startDate: "2026-11-01",
        defaultCategoryId: "cat_housing",
        defaultCardId: cardId,
      }),
    });
    expect(hoaRes.status).toBe(200);
    const hoaId = hoaRes.data.recurring.id as string;
    expect(hoaRes.data.recurring.is_variable).toBe(true);

    // 2. Create a fixed subscription in EUR (20 EUR -> 99.60 RON at seeded 4.98)
    const subRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Cloud Storage",
        merchant: "CloudCo",
        expenseType: "subscription",
        isVariable: false,
        amount: 20,
        currency: "EUR",
        frequency: "monthly",
        billingDay: 5,
        startDate: "2026-11-01",
      }),
    });
    expect(subRes.status).toBe(200);
    const subId = subRes.data.recurring.id as string;

    // 3. Verify simulated rows appear in GET /api/transactions for 2026-11 and 2026-12, and in Overview
    const txNov1 = await req(app, "/api/transactions?month=2026-11");
    expect(txNov1.status).toBe(200);
    const hoaNov1 = txNov1.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === hoaId);
    const subNov1 = txNov1.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === subId);
    expect(hoaNov1).toBeTruthy();
    expect(hoaNov1.is_planned).toBe(1);
    expect(hoaNov1.total_ron).toBe(450);
    expect(hoaNov1.recurring_occurrence_status).toBe("simulated");
    expect(hoaNov1.recurring_is_variable).toBe(1);
    expect(subNov1.total_ron).toBe(99.6);

    const ovNov1 = await req(app, "/api/reports/overview?month=2026-11");
    expect(ovNov1.data.summary.expensesRon).toBe(549.6);
    expect(ovNov1.data.recurringSummary.activeCount).toBe(2);
    expect(ovNov1.data.recurringSummary.simulatedCount).toBe(2);
    expect(ovNov1.data.recurringSummary.billedCount).toBe(0);

    // Simulated items must NOT affect live card balance until confirmed as billed
    const cardsBeforeConfirm = await req(app, "/api/cards");
    expect(cardsBeforeConfirm.data[0].current_balance_ron).toBe(5000);

    // 4. Update HOA baseline from 450 -> 500 BEFORE confirming any month: both Nov & Dec simulated rows update
    const patchRes1 = await req(app, `/api/recurring-expenses/${hoaId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: 500 }),
    });
    expect(patchRes1.status).toBe(200);

    const txNov2 = await req(app, "/api/transactions?month=2026-11");
    const txDec1 = await req(app, "/api/transactions?month=2026-12");
    const hoaNov2 = txNov2.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === hoaId);
    const hoaDec1 = txDec1.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === hoaId);
    expect(hoaNov2.total_ron).toBe(500);
    expect(hoaDec1.total_ron).toBe(500);

    // 5. Adjust & confirm Nov 2026 HOA bill at 720 RON (e.g., winter heating)
    const novOccId = hoaNov2.recurring_occurrence_id as string;
    const confirmNov = await req(
      app,
      `/api/recurring-expenses/${hoaId}/occurrences/${novOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 720,
          billedDate: "2026-11-18",
          notes: "Winter heating adjustment",
        }),
      }
    );
    expect(confirmNov.status).toBe(200);
    expect(confirmNov.data.transaction.total_ron).toBe(720);
    expect(confirmNov.data.transaction.date).toBe("2026-11-18");
    expect(confirmNov.data.transaction.recurring_occurrence_status).toBe("billed");

    // Card balance now reflects the confirmed 720 RON transaction
    const cardsAfterConfirm = await req(app, "/api/cards");
    expect(cardsAfterConfirm.data[0].current_balance_ron).toBe(4280);

    // 6. Now change HOA configured amount from 500 -> 600:
    //    - Nov 2026 (adjusted & confirmed as billed) MUST STAY 720 RON!
    //    - Dec 2026 & Jan 2027 (still simulated) MUST UPDATE to 600 RON!
    const patchRes2 = await req(app, `/api/recurring-expenses/${hoaId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: 600 }),
    });
    expect(patchRes2.status).toBe(200);

    const txNov3 = await req(app, "/api/transactions?month=2026-11");
    const txDec2 = await req(app, "/api/transactions?month=2026-12");
    const txJan1 = await req(app, "/api/transactions?month=2027-01");

    const hoaNov3 = txNov3.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === hoaId);
    const hoaDec2 = txDec2.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === hoaId);
    const hoaJan1 = txJan1.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === hoaId);

    expect(hoaNov3.is_planned).toBe(0);
    expect(hoaNov3.total_ron).toBe(720);
    expect(hoaDec2.is_planned).toBe(1);
    expect(hoaDec2.total_ron).toBe(600);
    expect(hoaJan1.is_planned).toBe(1);
    expect(hoaJan1.total_ron).toBe(600);

    const ovNovAfter = await req(app, "/api/reports/overview?month=2026-11");
    expect(ovNovAfter.data.recurringSummary.billedCount).toBe(1);
    expect(ovNovAfter.data.recurringSummary.simulatedCount).toBe(1);
    expect(ovNovAfter.data.recurringSummary.monthlyTotalRon).toBe(819.6); // 720 + 99.60

    // 7. Skip Dec 2026 Cloud Storage, verify omitted from Dec transactions, then unskip
    const subDec = txDec2.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === subId);
    const skipRes = await req(
      app,
      `/api/recurring-expenses/${subId}/occurrences/${subDec.recurring_occurrence_id}/skip`,
      { method: "POST" }
    );
    expect(skipRes.status).toBe(200);
    const txDecSkipped = await req(app, "/api/transactions?month=2026-12");
    expect(
      txDecSkipped.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === subId)
    ).toBeUndefined();

    const unskipRes = await req(
      app,
      `/api/recurring-expenses/${subId}/occurrences/${subDec.recurring_occurrence_id}/unskip`,
      { method: "POST" }
    );
    expect(unskipRes.status).toBe(200);
    const txDecRestored = await req(app, "/api/transactions?month=2026-12");
    expect(
      txDecRestored.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === subId)
    ).toBeTruthy();

    // 8. Pause subscription -> removes simulated rows from transactions while keeping rule
    const pauseRes = await req(app, `/api/recurring-expenses/${subId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: false }),
    });
    expect(pauseRes.status).toBe(200);
    const txDecPaused = await req(app, "/api/transactions?month=2026-12");
    expect(
      txDecPaused.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === subId)
    ).toBeUndefined();

    // 9. Delete HOA rule -> removes future simulated rows, preserves billed Nov 2026 transaction
    const delHoa = await req(app, `/api/recurring-expenses/${hoaId}`, { method: "DELETE" });
    expect(delHoa.status).toBe(200);

    const txNovAfterDel = await req(app, "/api/transactions?month=2026-11");
    const txDecAfterDel = await req(app, "/api/transactions?month=2026-12");
    expect(txNovAfterDel.data.find((t: { id: string }) => t.id === hoaNov3.id)?.total_ron).toBe(720);
    expect(
      txDecAfterDel.data.find((t: { description: string }) => t.description === "Homeowners Association")
    ).toBeUndefined();

    // 10. Unconfirm flow test on a fresh rule: deleting the billed tx reverts occurrence to simulated
    const elecRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Electricity",
        expenseType: "utility",
        isVariable: true,
        amount: 250,
        currency: "RON",
        frequency: "monthly",
        billingDay: 10,
        startDate: "2026-11-01",
      }),
    });
    const elecId = elecRes.data.recurring.id as string;
    const elecNovOcc = elecRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-11"
    );
    const elecConfirm = await req(
      app,
      `/api/recurring-expenses/${elecId}/occurrences/${elecNovOcc.id}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 310 }),
      }
    );
    const elecTxId = elecConfirm.data.transaction.id as string;
    await req(app, `/api/transactions/${elecTxId}`, { method: "DELETE" });

    const elecDetailAfterDelTx = await req(app, `/api/recurring-expenses/${elecId}?month=2026-11`);
    const revertedOcc = elecDetailAfterDelTx.data.occurrences.find(
      (o: { id: string }) => o.id === elecNovOcc.id
    );
    expect(revertedOcc.status).toBe("simulated");
    expect(revertedOcc.effective_amount).toBe(250);
  });

  test("simulates recurring income (fixed salary & variable freelance), deducts commissions on confirm, locks confirmed months, and migrates legacy recurring_expenses", async () => {
    const { app } = await makeTestApp();

    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Salary Debit",
        cardType: "debit",
        initialBalanceRon: 1000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    // 1. Create a fixed monthly Salary recurring income (8000 RON on day 10)
    const salaryRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        name: "Monthly Salary",
        merchant: "Acme Corp",
        incomeType: "salary",
        isVariable: false,
        amount: 8000,
        currency: "RON",
        frequency: "monthly",
        billingDay: 10,
        startDate: "2026-11-01",
        defaultCardId: cardId,
      }),
    });
    expect(salaryRes.status).toBe(200);
    const salaryId = salaryRes.data.recurring.id as string;
    expect(salaryRes.data.recurring.type).toBe("income");
    expect(salaryRes.data.recurring.income_type).toBe("salary");
    expect(salaryRes.data.recurring.default_category_id).toBe("cat_salary");

    // 2. Create a variable EUR Freelance retainer (500 EUR -> 2490 RON at 4.98) on day 20
    const freelanceRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        name: "Consulting Retainer",
        merchant: "EU Client",
        incomeType: "freelance",
        isVariable: true,
        amount: 500,
        currency: "EUR",
        frequency: "monthly",
        billingDay: 20,
        startDate: "2026-11-01",
        defaultCardId: cardId,
      }),
    });
    expect(freelanceRes.status).toBe(200);
    const freelanceId = freelanceRes.data.recurring.id as string;
    expect(freelanceRes.data.recurring.default_category_id).toBe("cat_freelance");

    // Verify GET /api/recurring-expenses?type=income & ?type=expense filtering
    const incomeOnly = await req(app, "/api/recurring-expenses?month=2026-11&type=income");
    expect(incomeOnly.status).toBe(200);
    expect(incomeOnly.data.length).toBe(2);
    const expenseOnly = await req(app, "/api/recurring-expenses?month=2026-11&type=expense");
    expect(expenseOnly.status).toBe(200);
    expect(expenseOnly.data.length).toBe(0);

    // 3. Simulated income appears in GET /api/transactions?type=income and increases balance_after_ron
    const txNov = await req(app, "/api/transactions?month=2026-11&type=income");
    expect(txNov.status).toBe(200);
    const simSalary = txNov.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === salaryId);
    const simFreelance = txNov.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === freelanceId);
    expect(simSalary.type).toBe("income");
    expect(simSalary.is_planned).toBe(1);
    expect(simSalary.total_ron).toBe(8000);
    expect(simSalary.balance_after_ron).toBe(9000);
    expect(simFreelance.total_ron).toBe(2490);
    expect(simFreelance.balance_after_ron).toBe(11490);

    // Overview reflects simulated recurring income
    const ov1 = await req(app, "/api/reports/overview?month=2026-11");
    expect(ov1.status).toBe(200);
    expect(ov1.data.summary.incomeRon).toBe(10490);
    expect(ov1.data.summary.netRon).toBe(10490);
    expect(ov1.data.recurringSummary.activeIncomeCount).toBe(2);
    expect(ov1.data.recurringSummary.activeExpenseCount).toBe(0);
    expect(ov1.data.recurringSummary.monthlyIncomeRon).toBe(10490);
    expect(ov1.data.recurringSummary.monthlyExpensesRon).toBe(0);

    // Simulated income does NOT affect live card balance until confirmed
    const cardsBefore = await req(app, "/api/cards");
    expect(cardsBefore.data[0].current_balance_ron).toBe(1000);

    // 4. Update freelance baseline 500 -> 600 EUR before confirmation -> simulated Nov & Dec update
    const patch1 = await req(app, `/api/recurring-expenses/${freelanceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: 600 }),
    });
    expect(patch1.status).toBe(200);
    const txNov2 = await req(app, "/api/transactions?month=2026-11");
    const txDec1 = await req(app, "/api/transactions?month=2026-12");
    expect(txNov2.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === freelanceId).total_ron).toBe(2988);
    expect(txDec1.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === freelanceId).total_ron).toBe(2988);

    // 5. Confirm Nov salary at 8500 RON with 10 RON bank commission -> net 8490 RON
    const salOccId = simSalary.recurring_occurrence_id as string;
    const confirmSal = await req(
      app,
      `/api/recurring-expenses/${salaryId}/occurrences/${salOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 8500,
          billedDate: "2026-11-10",
          commissionRon: 10,
          notes: "Includes performance bonus",
        }),
      }
    );
    expect(confirmSal.status).toBe(200);
    expect(confirmSal.data.transaction.type).toBe("income");
    expect(confirmSal.data.transaction.total_ron).toBe(8490);

    // Card balance now reflects confirmed 8490 RON income
    const cardsAfter = await req(app, "/api/cards");
    expect(cardsAfter.data[0].current_balance_ron).toBe(9490);

    // 6. Change salary baseline 8000 -> 9000 -> Nov stays locked at 8490, Dec updates to 9000
    const patchSal = await req(app, `/api/recurring-expenses/${salaryId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: 9000 }),
    });
    expect(patchSal.status).toBe(200);
    const txNov3 = await req(app, "/api/transactions?month=2026-11");
    const txDec2 = await req(app, "/api/transactions?month=2026-12");
    const novSal3 = txNov3.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === salaryId);
    const decSal2 = txDec2.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === salaryId);
    expect(novSal3.is_planned).toBe(0);
    expect(novSal3.total_ron).toBe(8490);
    expect(decSal2.is_planned).toBe(1);
    expect(decSal2.total_ron).toBe(9000);

    // 7. Unconfirm Nov salary -> reverts card balance and restores simulated 9000 RON occurrence
    const unconfirmSal = await req(
      app,
      `/api/recurring-expenses/${salaryId}/occurrences/${salOccId}/unconfirm`,
      { method: "POST" }
    );
    expect(unconfirmSal.status).toBe(200);
    const cardsAfterUnconfirm = await req(app, "/api/cards");
    expect(cardsAfterUnconfirm.data[0].current_balance_ron).toBe(1000);
    const txNov4 = await req(app, "/api/transactions?month=2026-11");
    const novSal4 = txNov4.data.find((t: { recurring_expense_id?: string }) => t.recurring_expense_id === salaryId);
    expect(novSal4.is_planned).toBe(1);
    expect(novSal4.total_ron).toBe(9000);

    // 8. Legacy recurring_expenses migration (missing type & income_type columns, original CHECK on expense_type)
    const dir = mkdtempSync(join(tmpdir(), "budget-migrate-rec-"));
    const dbPath = join(dir, "legacy-rec.db");
    const legacySql = new SQL(`sqlite://${dbPath}`);
    await legacySql.unsafe(`
      CREATE TABLE recurring_expenses (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        merchant TEXT NOT NULL DEFAULT '',
        expense_type TEXT NOT NULL DEFAULT 'subscription' CHECK (expense_type IN ('subscription', 'rent', 'tax', 'service_charge', 'hoa', 'utility', 'insurance', 'other')),
        is_variable INTEGER NOT NULL DEFAULT 0,
        amount DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL DEFAULT 'RON',
        frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
        billing_day INTEGER NOT NULL DEFAULT 1,
        start_date TEXT NOT NULL,
        end_date TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        default_category_id TEXT,
        default_card_id TEXT,
        color TEXT NOT NULL DEFAULT '#6366f1',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(
      `INSERT INTO recurring_expenses (id, name, expense_type, amount, start_date, created_at, updated_at)
       VALUES ('rec_legacy_1', 'Legacy Netflix', 'subscription', 55, '2026-11-01', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
    );
    await legacySql.close();

    const migratedDb = await createDatabase(`sqlite://${dbPath}`);
    openDbs.push(migratedDb);
    const migratedApp = createApp(migratedDb, {
      uploadsDir: mkdtempSync(join(tmpdir(), "budget-mig-rec-up-")),
    });

    const listLegacy = await req(migratedApp, "/api/recurring-expenses?month=2026-11");
    expect(listLegacy.status).toBe(200);
    expect(listLegacy.data[0].type).toBe("expense");

    const createIncomeOnMigrated = await req(migratedApp, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        name: "Migrated Salary",
        incomeType: "salary",
        amount: 7500,
        startDate: "2026-11-01",
      }),
    });
    expect(createIncomeOnMigrated.status).toBe(200);
    expect(createIncomeOnMigrated.data.recurring.type).toBe("income");
    expect(createIncomeOnMigrated.data.recurring.income_type).toBe("salary");
  });

  test("supports meal_ticket and vacation cards with balances, transactions, and overview summary", async () => {
    const { app } = await makeTestApp();

    const mealRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Edenred Ticket Restaurant",
        cardType: "meal_ticket",
        bankName: "Edenred",
        last4: "4321",
        initialBalanceRon: 600,
        creditLimitRon: 1000, // ignored for non-credit cards
      }),
    });
    expect(mealRes.status).toBe(200);
    expect(mealRes.data.card_type).toBe("meal_ticket");
    expect(mealRes.data.color).toBe("#f59e0b");
    expect(mealRes.data.credit_limit_ron).toBeNull();
    expect(mealRes.data.current_balance_ron).toBe(600);

    const vacationRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Pluxee Turist",
        cardType: "vacation",
        bankName: "Pluxee",
        last4: "9876",
        initialBalanceRon: 1450,
      }),
    });
    expect(vacationRes.status).toBe(200);
    expect(vacationRes.data.card_type).toBe("vacation");
    expect(vacationRes.data.color).toBe("#0ea5e9");
    expect(vacationRes.data.credit_limit_ron).toBeNull();
    expect(vacationRes.data.current_balance_ron).toBe(1450);

    // Add a debit card and a liquid salary + expense to verify benefit cards don't shift liquid balances
    const debitRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Main Debit",
        cardType: "debit",
        initialBalanceRon: 0,
      }),
    });
    expect(debitRes.status).toBe(200);

    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-05",
        description: "Monthly Salary",
        categoryId: "cat_salary",
        cardId: debitRes.data.id,
        originalAmount: 5000,
        originalCurrency: "RON",
      }),
    });

    // Spend on meal ticket card & top up vacation card
    const groceryRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-10",
        description: "Supermarket groceries",
        merchant: "Mega Image",
        categoryId: "cat_groceries",
        cardId: mealRes.data.id,
        originalAmount: 180,
        originalCurrency: "RON",
      }),
    });
    expect(groceryRes.status).toBe(200);

    const voucherBonusRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-12",
        description: "Annual holiday voucher",
        categoryId: "cat_other_income",
        cardId: vacationRes.data.id,
        originalAmount: 550,
        originalCurrency: "RON",
      }),
    });
    expect(voucherBonusRes.status).toBe(200);

    const rentRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-15",
        description: "Rent",
        categoryId: "cat_housing",
        cardId: debitRes.data.id,
        originalAmount: 2000,
        originalCurrency: "RON",
      }),
    });
    expect(rentRes.status).toBe(200);

    // Check overview summary: totalBalanceRon includes only liquid (debit+credit), while benefits are reported separately,
    // and category spending still includes groceries paid with meal tickets
    const overview = await req(app, "/api/reports/overview?month=2026-11");
    expect(overview.status).toBe(200);
    expect(overview.data.cardsSummary.cardCount).toBe(3);
    expect(overview.data.cardsSummary.debitBalanceRon).toBe(3000);
    expect(overview.data.cardsSummary.totalBalanceRon).toBe(3000);
    expect(overview.data.cardsSummary.mealTicketBalanceRon).toBe(420);
    expect(overview.data.cardsSummary.vacationBalanceRon).toBe(2000);
    expect(overview.data.cardsSummary.benefitBalanceRon).toBe(2420);
    const groceriesCat = overview.data.categoryBreakdown.find(
      (c: { id: string }) => c.id === "cat_groceries"
    );
    expect(groceriesCat?.spentRon).toBe(180);

    // Check timeline running balances: liquid balance ignores benefit card transactions, while card_balance_after_ron tracks each card
    const txList = await req(app, "/api/transactions?month=2026-11");
    expect(txList.status).toBe(200);
    const salaryTx = txList.data.find((t: { description: string }) => t.description === "Monthly Salary");
    const groceryTx = txList.data.find((t: { description: string }) => t.description === "Supermarket groceries");
    const voucherTx = txList.data.find((t: { description: string }) => t.description === "Annual holiday voucher");
    const rentTx = txList.data.find((t: { description: string }) => t.description === "Rent");
    expect(salaryTx.balance_after_ron).toBe(5000);
    expect(salaryTx.card_balance_after_ron).toBe(5000);
    expect(groceryTx.balance_after_ron).toBeNull();
    expect(groceryTx.card_balance_after_ron).toBe(420);
    expect(voucherTx.balance_after_ron).toBeNull();
    expect(voucherTx.card_balance_after_ron).toBe(2000);
    expect(rentTx.balance_after_ron).toBe(3000);
    expect(rentTx.card_balance_after_ron).toBe(3000);

    // Update card type via PATCH (e.g. credit card -> vacation clears credit_limit_ron)
    const creditRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Temp Card",
        cardType: "credit",
        initialBalanceRon: 100,
        creditLimitRon: 5000,
      }),
    });
    expect(creditRes.status).toBe(200);
    expect(creditRes.data.credit_limit_ron).toBe(5000);

    const patched = await req(app, `/api/cards/${creditRes.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cardType: "vacation",
      }),
    });
    expect(patched.status).toBe(200);
    expect(patched.data.card_type).toBe("vacation");
    expect(patched.data.credit_limit_ron).toBeNull();
  });

  test("migrates legacy cards table CHECK constraint to support meal_ticket and vacation cards", async () => {
    const dir = mkdtempSync(join(tmpdir(), "budget-migrate-cards-"));
    const dbPath = join(dir, "legacy-cards.db");
    const legacySql = new SQL(`sqlite://${dbPath}`);
    await legacySql.unsafe(`
      CREATE TABLE cards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        card_type TEXT NOT NULL CHECK (card_type IN ('debit', 'credit')),
        bank_name TEXT NOT NULL DEFAULT '',
        last4 TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL DEFAULT 'RON',
        initial_balance_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
        credit_limit_ron DOUBLE PRECISION,
        color TEXT NOT NULL DEFAULT '#6366f1',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(
      `INSERT INTO cards (id, name, card_type, bank_name, last4, currency, initial_balance_ron, color, created_at, updated_at)
       VALUES ('card_legacy_1', 'ING Debit', 'debit', 'ING', '1111', 'RON', 2500, '#6366f1', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
    );
    await legacySql.close();

    const migratedDb = await createDatabase(`sqlite://${dbPath}`);
    openDbs.push(migratedDb);
    const migratedApp = createApp(migratedDb, {
      uploadsDir: mkdtempSync(join(tmpdir(), "budget-mig-cards-up-")),
    });

    const listBefore = await req(migratedApp, "/api/cards");
    expect(listBefore.status).toBe(200);
    expect(listBefore.data.length).toBe(1);
    expect(listBefore.data[0].id).toBe("card_legacy_1");
    expect(listBefore.data[0].current_balance_ron).toBe(2500);

    const mealRes = await req(migratedApp, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Up Dejun",
        cardType: "meal_ticket",
        bankName: "Up Romania",
        initialBalanceRon: 800,
      }),
    });
    expect(mealRes.status).toBe(200);
    expect(mealRes.data.card_type).toBe("meal_ticket");

    const vacationRes = await req(migratedApp, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Up Vacanta",
        cardType: "vacation",
        bankName: "Up Romania",
        initialBalanceRon: 1600,
      }),
    });
    expect(vacationRes.status).toBe(200);
    expect(vacationRes.data.card_type).toBe("vacation");
  });

  test("supports fromMonth and toMonth range queries on GET /api/transactions with cumulative balances and simulated recurring occurrences", async () => {
    const { app } = await makeTestApp();

    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Timeline Debit",
        cardType: "debit",
        initialBalanceRon: 1000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    // Transactions across Sep, Oct, Nov, and Dec 2026
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-09-25",
        description: "September Coffee",
        categoryId: "cat_dining",
        cardId,
        originalAmount: 50,
        originalCurrency: "RON",
      }),
    });
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-10-10",
        description: "October Bonus",
        categoryId: "cat_salary",
        cardId,
        originalAmount: 500,
        originalCurrency: "RON",
      }),
    });
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-12",
        description: "November Groceries",
        categoryId: "cat_groceries",
        cardId,
        originalAmount: 200,
        originalCurrency: "RON",
      }),
    });
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-12-03",
        description: "December Gift",
        categoryId: "cat_shopping",
        cardId,
        originalAmount: 100,
        originalCurrency: "RON",
      }),
    });

    // Monthly recurring subscription starting in Nov 2026 -> simulated occurrence generated up to toMonth (2026-12)
    const recRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        name: "Streaming Plan",
        expenseType: "subscription",
        amount: 60,
        currency: "RON",
        frequency: "monthly",
        billingDay: 15,
        startDate: "2026-11-01",
        defaultCardId: cardId,
      }),
    });
    expect(recRes.status).toBe(200);

    const rangeRes = await req(app, "/api/transactions?fromMonth=2026-10&toMonth=2026-12");
    expect(rangeRes.status).toBe(200);
    const items = rangeRes.data as Array<{
      date: string;
      description: string;
      balance_after_ron: number;
      is_planned?: number;
    }>;

    // Sorted descending by date and excludes September and anything outside [2026-10, 2026-12]
    expect(items.map((t) => `${t.date}:${t.description}`)).toEqual([
      "2026-12-15:Streaming Plan",
      "2026-12-03:December Gift",
      "2026-11-15:Streaming Plan",
      "2026-11-12:November Groceries",
      "2026-10-10:October Bonus",
    ]);

    // Cumulative balances start from 950 prior to October (1000 card opening - 50 September Coffee):
    // Oct 10 +500 => 1450
    // Nov 12 -200 => 1250
    // Nov 15 -60 (simulated) => 1190
    // Dec 03 -100 => 1090
    // Dec 15 -60 (simulated) => 1030
    expect(items.map((t) => t.balance_after_ron)).toEqual([1030, 1090, 1190, 1250, 1450]);
    expect(items[0].is_planned).toBe(1);
    expect(items[2].is_planned).toBe(1);
  });

  test("supports confirming recurring expenses as billed-unsettled, editing bill details, settling at a later date (same or next month), unsettling, and legacy DB backfill", async () => {
    const { app } = await makeTestApp();

    // Seed card + cash wallet + November salary on the 25th
    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Raiffeisen Debit",
        cardType: "debit",
        initialBalanceRon: 200,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    await req(app, "/api/wallet/balances/RON", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 500 }),
    });

    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-25",
        description: "November Salary",
        categoryId: "cat_salary",
        cardId,
        originalAmount: 5000,
        originalCurrency: "RON",
      }),
    });

    // Create two recurring expenses billed on Nov 12 and Nov 16, plus a recurring income
    const orangeRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Abonament Orange",
        merchant: "Orange",
        expenseType: "subscription",
        isVariable: true,
        amount: 400,
        currency: "RON",
        frequency: "monthly",
        billingDay: 12,
        startDate: "2026-11-01",
        defaultCardId: cardId,
        canBePostponed: true,
      }),
    });
    const orangeId = orangeRes.data.recurring.id as string;
    const orangeNovOccId = orangeRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-11"
    ).id as string;

    const powerRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Curent Bucuresti",
        merchant: "Hidroelectrica",
        expenseType: "utility",
        isVariable: true,
        amount: 250,
        currency: "RON",
        frequency: "monthly",
        billingDay: 16,
        startDate: "2026-11-01",
        defaultCardId: null,
        canBePostponed: true,
      }),
    });
    const powerId = powerRes.data.recurring.id as string;
    const powerNovOccId = powerRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-11"
    ).id as string;

    const incomeRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        name: "Side Retainer",
        incomeType: "freelance",
        amount: 1000,
        currency: "RON",
        frequency: "monthly",
        billingDay: 10,
        startDate: "2026-11-01",
        defaultCardId: cardId,
      }),
    });
    const incomeId = incomeRes.data.recurring.id as string;
    const incomeNovOccId = incomeRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-11"
    ).id as string;

    // Income cannot be confirmed as unsettled
    const invalidIncomeConfirm = await req(
      app,
      `/api/recurring-expenses/${incomeId}/occurrences/${incomeNovOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 1000, billedDate: "2026-11-10", settle: false }),
      }
    );
    expect(invalidIncomeConfirm.status).toBe(400);

    // 1. Confirm Orange Nov bill as billed-only (unsettled) at 431.44 RON on 2026-11-12
    const confirmUnsettled = await req(
      app,
      `/api/recurring-expenses/${orangeId}/occurrences/${orangeNovOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 431.44,
          billedDate: "2026-11-12",
          settle: false,
          cardId,
          notes: "Wait for Nov 25 salary",
        }),
      }
    );
    expect(confirmUnsettled.status).toBe(200);
    expect(confirmUnsettled.data.transaction).toBeNull();
    const unsettledOcc = confirmUnsettled.data.occurrences.find(
      (o: { id: string }) => o.id === orangeNovOccId
    );
    expect(unsettledOcc.status).toBe("billed");
    expect(unsettledOcc.is_settled).toBe(false);
    expect(unsettledOcc.effective_amount).toBe(431.44);
    expect(unsettledOcc.billed_date).toBe("2026-11-12");
    expect(unsettledOcc.settled_date).toBeNull();
    expect(confirmUnsettled.data.recurring.unsettled_count).toBe(1);
    expect(confirmUnsettled.data.recurring.settled_count).toBe(0);

    // Verify Timeline shows the unsettled bill with balance_after_ron = null and does NOT deduct from salary/day-to-day balance
    const txNov1 = await req(app, "/api/transactions?month=2026-11");
    const orangeRow1 = txNov1.data.find(
      (t: { recurring_occurrence_id?: string }) => t.recurring_occurrence_id === orangeNovOccId
    );
    const salaryRow1 = txNov1.data.find(
      (t: { description: string }) => t.description === "November Salary"
    );
    expect(orangeRow1.is_unsettled).toBe(1);
    expect(orangeRow1.is_planned).toBe(0);
    expect(orangeRow1.total_ron).toBe(431.44);
    expect(orangeRow1.balance_after_ron).toBeNull();
    // Day-to-day balance at Nov 25 salary: 200 (card) + 500 (wallet) + 5000 (salary) + 1000 (sim income) - 250 (sim power) = 6450 (Orange 431.44 NOT deducted!)
    expect(salaryRow1.balance_after_ron).toBe(6450);

    // Status filter 'unsettled' returns only unsettled bills
    const unsettledOnly = await req(app, "/api/transactions?month=2026-11&status=unsettled");
    expect(unsettledOnly.status).toBe(200);
    expect(unsettledOnly.data.length).toBe(1);
    expect(unsettledOnly.data[0].recurring_occurrence_id).toBe(orangeNovOccId);

    // Card balance & Cash Wallet & Overview exclude unsettled bill
    const cards1 = await req(app, "/api/cards");
    expect(cards1.data[0].current_balance_ron).toBe(5200); // 200 + 5000

    const ov1 = await req(app, "/api/reports/overview?month=2026-11");
    // Overview expensesRon includes simulated Power (250) ONLY, NOT unsettled Orange (431.44)
    expect(ov1.data.summary.expensesRon).toBe(250);
    expect(ov1.data.recurringSummary.unsettledCount).toBe(1);
    expect(ov1.data.recurringSummary.unsettledRon).toBe(431.44);

    // 2. Edit unsettled bill via PATCH .../bill (preserving Cash Wallet null if changed or amount edit)
    const editBillRes = await req(
      app,
      `/api/recurring-expenses/${orangeId}/occurrences/${orangeNovOccId}/bill`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 435,
          billedDate: "2026-11-13",
          commissionRon: 5,
          notes: "Updated invoice amount",
        }),
      }
    );
    expect(editBillRes.status).toBe(200);
    const editedOcc = editBillRes.data.occurrences.find(
      (o: { id: string }) => o.id === orangeNovOccId
    );
    expect(editedOcc.effective_amount).toBe(435);
    expect(editedOcc.billed_date).toBe("2026-11-13");
    expect(editedOcc.billed_commission_ron).toBe(5);

    // 3. Settle Orange on 2026-11-27 (same month after payday) -> creates transaction on 2026-11-27 and deducts balance
    const settleOrange = await req(
      app,
      `/api/recurring-expenses/${orangeId}/occurrences/${orangeNovOccId}/settle`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settledDate: "2026-11-27",
        }),
      }
    );
    expect(settleOrange.status).toBe(200);
    expect(settleOrange.data.transaction).toBeTruthy();
    expect(settleOrange.data.transaction.date).toBe("2026-11-27");
    expect(settleOrange.data.transaction.total_ron).toBe(440); // 435 + 5 commission
    expect(settleOrange.data.transaction.recurring_billed_date).toBe("2026-11-13");
    expect(settleOrange.data.transaction.recurring_settled_date).toBe("2026-11-27");
    expect(settleOrange.data.transaction.recurring_is_settled).toBe(1);

    const cards2 = await req(app, "/api/cards");
    expect(cards2.data[0].current_balance_ron).toBe(4760); // 5200 - 440

    const txNov2 = await req(app, "/api/transactions?month=2026-11");
    const orangeRow2 = txNov2.data.find(
      (t: { recurring_occurrence_id?: string }) => t.recurring_occurrence_id === orangeNovOccId
    );
    const salaryRow2 = txNov2.data.find(
      (t: { description: string }) => t.description === "November Salary"
    );
    // On Nov 25 salary, Orange hasn't settled yet (settles Nov 27)! So Nov 25 balance is STILL 6450, and Nov 27 drops to 6010!
    expect(salaryRow2.balance_after_ron).toBe(6450);
    expect(orangeRow2.balance_after_ron).toBe(6010);

    // 4. Confirm Power Nov bill as unsettled (Cash Wallet = null), then settle in NEXT month (2026-12-02)
    await req(
      app,
      `/api/recurring-expenses/${powerId}/occurrences/${powerNovOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 251.42,
          billedDate: "2026-11-16",
          settle: false,
          cardId: null,
        }),
      }
    );

    // Wallet still has 500 RON before settlement
    const walletBefore = await req(app, "/api/wallet");
    expect(walletBefore.data.holdings[0].current_balance).toBe(500);

    const settlePowerDec = await req(
      app,
      `/api/recurring-expenses/${powerId}/occurrences/${powerNovOccId}/settle`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settledDate: "2026-12-02",
        }),
      }
    );
    expect(settlePowerDec.status).toBe(200);
    expect(settlePowerDec.data.transaction.date).toBe("2026-12-02");
    expect(settlePowerDec.data.transaction.card_id).toBeNull();
    expect(settlePowerDec.data.transaction.recurring_billed_date).toBe("2026-11-16");

    // Wallet now reflects -251.42; Nov overview does NOT include Dec-settled Power; Dec overview DOES include it
    const walletAfter = await req(app, "/api/wallet");
    expect(walletAfter.data.holdings[0].current_balance).toBe(248.58);

    const ovNovAfterPower = await req(app, "/api/reports/overview?month=2026-11");
    expect(ovNovAfterPower.data.summary.expensesRon).toBe(440); // Only Orange settled in Nov

    const ovDecAfterPower = await req(app, "/api/reports/overview?month=2026-12");
    // Dec has Power settled Dec 2 (251.42) + Dec simulated Orange (400) + Dec simulated Power (250) = 901.42
    expect(ovDecAfterPower.data.summary.expensesRon).toBe(901.42);

    // 5. Unsettle Orange -> deletes tx, restores card balance to 5200, keeps Orange billed at 435 on 2026-11-13
    const unsettleOrange = await req(
      app,
      `/api/recurring-expenses/${orangeId}/occurrences/${orangeNovOccId}/unsettle`,
      { method: "POST" }
    );
    expect(unsettleOrange.status).toBe(200);
    const orangeAfterUnsettle = unsettleOrange.data.occurrences.find(
      (o: { id: string }) => o.id === orangeNovOccId
    );
    expect(orangeAfterUnsettle.status).toBe("billed");
    expect(orangeAfterUnsettle.is_settled).toBe(false);
    expect(orangeAfterUnsettle.effective_amount).toBe(435);
    expect(orangeAfterUnsettle.billed_date).toBe("2026-11-13");
    expect(orangeAfterUnsettle.settled_date).toBeNull();

    const cardsAfterUnsettle = await req(app, "/api/cards");
    expect(cardsAfterUnsettle.data[0].current_balance_ron).toBe(5200);

    // Unsettle on recurring income must be rejected (400)
    await req(
      app,
      `/api/recurring-expenses/${incomeId}/occurrences/${incomeNovOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 1000, billedDate: "2026-11-10" }),
      }
    );
    const unsettleIncome = await req(
      app,
      `/api/recurring-expenses/${incomeId}/occurrences/${incomeNovOccId}/unsettle`,
      { method: "POST" }
    );
    expect(unsettleIncome.status).toBe(400);

    // 6. Confirm with settle: true and explicit settledDate !== billedDate
    const orangeDecOcc = orangeRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-12"
    );
    const confirmWithSplitDates = await req(
      app,
      `/api/recurring-expenses/${orangeId}/occurrences/${orangeDecOcc.id}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: 410,
          billedDate: "2026-12-12",
          settledDate: "2026-12-20",
          settle: true,
        }),
      }
    );
    expect(confirmWithSplitDates.status).toBe(200);
    expect(confirmWithSplitDates.data.transaction.date).toBe("2026-12-20");
    expect(confirmWithSplitDates.data.transaction.recurring_billed_date).toBe("2026-12-12");
    expect(confirmWithSplitDates.data.transaction.recurring_settled_date).toBe("2026-12-20");

    // 7. Legacy recurring_occurrences migration adds new columns and backfills settled_date = billed_date
    const dir = mkdtempSync(join(tmpdir(), "budget-migrate-ro-"));
    const dbPath = join(dir, "legacy-ro.db");
    const legacySql = new SQL(`sqlite://${dbPath}`);
    await legacySql.unsafe(`
      CREATE TABLE recurring_expenses (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL DEFAULT 'expense',
        name TEXT NOT NULL,
        merchant TEXT NOT NULL DEFAULT '',
        expense_type TEXT NOT NULL DEFAULT 'subscription',
        income_type TEXT NOT NULL DEFAULT 'salary',
        is_variable INTEGER NOT NULL DEFAULT 0,
        amount DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL DEFAULT 'RON',
        frequency TEXT NOT NULL DEFAULT 'monthly',
        billing_day INTEGER NOT NULL DEFAULT 1,
        start_date TEXT NOT NULL,
        end_date TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        default_category_id TEXT,
        default_card_id TEXT,
        color TEXT NOT NULL DEFAULT '#6366f1',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(`
      CREATE TABLE recurring_occurrences (
        id TEXT PRIMARY KEY,
        recurring_expense_id TEXT NOT NULL,
        period_month TEXT NOT NULL,
        due_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'simulated',
        billed_amount DOUBLE PRECISION,
        billed_date TEXT,
        transaction_id TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(
      `INSERT INTO recurring_expenses (id, name, amount, start_date, created_at, updated_at)
       VALUES ('rec_old', 'Old Sub', 50, '2026-11-01', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
    );
    await legacySql.unsafe(
      `INSERT INTO recurring_occurrences (id, recurring_expense_id, period_month, due_date, status, billed_amount, billed_date, transaction_id, created_at, updated_at)
       VALUES ('ro_old_billed', 'rec_old', '2026-11', '2026-11-05', 'billed', 50, '2026-11-05', 'tx_old_1', '2026-11-01T00:00:00Z', '2026-11-05T00:00:00Z')`
    );
    await legacySql.close();

    const migratedDb = await createDatabase(`sqlite://${dbPath}`);
    openDbs.push(migratedDb);
    const backfilled = await migratedDb.queryOne<{ settled_date: string | null }>(
      "SELECT settled_date FROM recurring_occurrences WHERE id = 'ro_old_billed'"
    );
    expect(backfilled?.settled_date).toBe("2026-11-05");
  });

  test("supports unsettling and settling any non-recurring expense (e.g. Dentist), unlinking matched bank entries, and legacy transactions migration", async () => {
    const db = await createDatabase(":memory:");
    openDbs.push(db);
    const app = createApp(db);

    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "BCR Debit",
        cardType: "debit",
        initialBalanceRon: 1000,
      }),
    });
    const cardId = cardRes.data.id as string;

    await req(app, "/api/wallet/balances/RON", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 500 }),
    });

    // Salary on Nov 25
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-25",
        description: "Salary",
        cardId,
        originalAmount: 2000,
        originalCurrency: "RON",
      }),
    });

    // Regular expense "Dentist" on Nov 12 on BCR Debit
    const dentistRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-12",
        description: "Dentist",
        merchant: "Dentist Clinic",
        categoryId: "cat_other",
        cardId,
        originalAmount: 450,
        originalCurrency: "RON",
      }),
    });
    expect(dentistRes.status).toBe(200);
    const dentistId = dentistRes.data.id as string;

    // Import & match a bank entry with Dentist first to test automatic unmatch on unsettle
    const importRes = await req(app, "/api/bank/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "nov.csv",
        bankName: "BCR",
        cardId,
        csvText: "Date,Description,Amount\n2026-11-12,Dentist Clinic,-450.00\n",
      }),
    });
    expect(importRes.status).toBe(200);
    const entriesRes = await req(app, "/api/bank/entries");
    const bankEntryId = entriesRes.data[0].id as string;

    const matchRes = await req(app, `/api/bank/entries/${bankEntryId}/match`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transactionId: dentistId }),
    });
    expect(matchRes.status).toBe(200);
    expect(matchRes.data.transaction.reconciliation_status).toBe("matched");

    // 1. Unsettle Dentist
    const unsettleRes = await req(app, `/api/transactions/${dentistId}/unsettle`, {
      method: "POST",
    });
    expect(unsettleRes.status).toBe(200);
    expect(unsettleRes.data.is_unsettled).toBe(1);
    expect(unsettleRes.data.billed_date).toBe("2026-11-12");
    expect(unsettleRes.data.balance_after_ron).toBeNull();
    expect(unsettleRes.data.reconciliation_status).toBe("unmatched");
    expect(unsettleRes.data.bank_entry_id).toBeNull();

    // Bank entry is unmatched again, and unsettled tx is NOT suggested
    const entriesAfterUnsettle = await req(app, "/api/bank/entries");
    expect(entriesAfterUnsettle.data[0].status).toBe("unmatched");
    expect(entriesAfterUnsettle.data[0].matched_transaction_id).toBeNull();
    expect(entriesAfterUnsettle.data[0].suggestions.length).toBe(0);

    // Card balance (1000 + 2000 = 3000), timeline running balance, and overview exclude Dentist
    const cards1 = await req(app, "/api/cards");
    expect(cards1.data[0].current_balance_ron).toBe(3000);

    const tl1 = await req(app, "/api/transactions?month=2026-11");
    const salary1 = tl1.data.find((t: { description: string }) => t.description === "Salary");
    const dentist1 = tl1.data.find((t: { id: string }) => t.id === dentistId);
    expect(salary1.balance_after_ron).toBe(3500); // 1000 card + 500 wallet + 2000 salary (unsettled Dentist 450 NOT deducted)
    expect(salary1.card_balance_after_ron).toBe(3000);
    expect(dentist1.is_unsettled).toBe(1);
    expect(dentist1.balance_after_ron).toBeNull();

    const unsettledFilter = await req(app, "/api/transactions?month=2026-11&status=unsettled");
    expect(unsettledFilter.data.length).toBe(1);
    expect(unsettledFilter.data[0].id).toBe(dentistId);

    const ov1 = await req(app, "/api/reports/overview?month=2026-11");
    expect(ov1.data.summary.expensesRon).toBe(0);

    // 2. Settle Dentist on 2026-12-03 (next month) for 460 RON via Cash Wallet
    const settleRes = await req(app, `/api/transactions/${dentistId}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settledDate: "2026-12-03",
        amount: 460,
        cardId: null,
        notes: "Paid in December",
      }),
    });
    expect(settleRes.status).toBe(200);
    expect(settleRes.data.is_unsettled).toBe(0);
    expect(settleRes.data.date).toBe("2026-12-03");
    expect(settleRes.data.billed_date).toBe("2026-11-12");
    expect(settleRes.data.total_ron).toBe(460);
    expect(settleRes.data.card_id).toBeNull();

    const walletAfter = await req(app, "/api/wallet");
    expect(walletAfter.data.holdings[0].current_balance).toBe(40); // 500 - 460

    const ovNov = await req(app, "/api/reports/overview?month=2026-11");
    expect(ovNov.data.summary.expensesRon).toBe(0);
    const ovDec = await req(app, "/api/reports/overview?month=2026-12");
    expect(ovDec.data.summary.expensesRon).toBe(460);

    // 3. Create cash expense directly as unsettled, verify excluded from wallet, then settle via PATCH isUnsettled: false
    const directUnsettledRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-18",
        description: "Lab Tests",
        cardId: null,
        originalAmount: 100,
        originalCurrency: "RON",
        isUnsettled: true,
      }),
    });
    expect(directUnsettledRes.status).toBe(200);
    expect(directUnsettledRes.data.is_unsettled).toBe(1);
    expect(directUnsettledRes.data.billed_date).toBe("2026-11-18");

    const walletStill40 = await req(app, "/api/wallet");
    expect(walletStill40.data.holdings[0].current_balance).toBe(40);

    const toggleSettledRes = await req(app, `/api/transactions/${directUnsettledRes.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-28",
        isUnsettled: false,
      }),
    });
    expect(toggleSettledRes.status).toBe(200);
    expect(toggleSettledRes.data.is_unsettled).toBe(0);
    expect(toggleSettledRes.data.billed_date).toBe("2026-11-18");

    const walletNegative60 = await req(app, "/api/wallet");
    expect(walletNegative60.data.holdings[0].current_balance).toBe(-60);

    // 4. Reject unsettling income or recurring-linked transactions
    const salaryUnsettleRes = await req(app, `/api/transactions/${salary1.id}/unsettle`, {
      method: "POST",
    });
    expect(salaryUnsettleRes.status).toBe(400);

    const incomeUnsettledCreate = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-18",
        description: "Bonus",
        originalAmount: 100,
        isUnsettled: true,
      }),
    });
    expect(incomeUnsettledCreate.status).toBe(400);

    const recRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Internet",
        amount: 50,
        currency: "RON",
        frequency: "monthly",
        billingDay: 5,
        startDate: "2026-11-01",
      }),
    });
    const recOccId = recRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-11"
    ).id as string;
    const recConfirm = await req(
      app,
      `/api/recurring-expenses/${recRes.data.recurring.id}/occurrences/${recOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 50, billedDate: "2026-11-05", settle: true }),
      }
    );
    const recTxId = recConfirm.data.transaction.id as string;
    const recTxUnsettleRes = await req(app, `/api/transactions/${recTxId}/unsettle`, {
      method: "POST",
    });
    expect(recTxUnsettleRes.status).toBe(400);

    // 5. Legacy transactions table migration adds is_unsettled and billed_date cleanly
    const dir = mkdtempSync(join(tmpdir(), "budget-migrate-tx-"));
    const dbPath = join(dir, "legacy-tx.db");
    const legacySql = new SQL(`sqlite://${dbPath}`);
    await legacySql.unsafe(`
      CREATE TABLE transactions (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        date TEXT NOT NULL,
        description TEXT NOT NULL,
        merchant TEXT NOT NULL DEFAULT '',
        category_id TEXT,
        card_id TEXT,
        original_amount DOUBLE PRECISION NOT NULL,
        original_currency TEXT NOT NULL DEFAULT 'RON',
        amount_ron DOUBLE PRECISION NOT NULL,
        exchange_rate DOUBLE PRECISION NOT NULL DEFAULT 1,
        commission_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
        total_ron DOUBLE PRECISION NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        reconciliation_status TEXT NOT NULL DEFAULT 'unmatched',
        receipt_id TEXT,
        bank_entry_id TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(
      `INSERT INTO transactions (
        id, type, date, description, original_amount, amount_ron, total_ron, created_at, updated_at
      ) VALUES ('tx_legacy', 'expense', '2026-11-01', 'Legacy Expense', 75, 75, 75, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
    );
    await legacySql.close();

    const migratedDb = await createDatabase(`sqlite://${dbPath}`);
    openDbs.push(migratedDb);
    const row = await migratedDb.queryOne<{ is_unsettled: number; billed_date: string | null }>(
      "SELECT is_unsettled, billed_date FROM transactions WHERE id = 'tx_legacy'"
    );
    expect(row?.is_unsettled).toBe(0);
    expect(row?.billed_date).toBeNull();
  });

  test("parses pasted and uploaded loan schedules via POST /api/loans/parse-schedule and creates prefilled loans", async () => {
    const { app } = await makeTestApp();

    // 1. Multipart form-data with pasted Romanian schedule text
    const formText = new FormData();
    formText.append(
      "text",
      `Detalii plan de rate
Rata 1
Plătit la 12 Oct
4520 lei
Valoare principal4000 lei
Comision de acordare credit520 lei
Dobândă000 lei
Total rămas de plată
Achitat
Rata 2
4650 lei
Valoare principal3800 lei
Comision de acordare credit000 lei
Dobândă850 lei
Total rămas de plată4650 lei`
    );

    const parseTextRes = await req(app, "/api/loans/parse-schedule", {
      method: "POST",
      body: formText,
    });
    expect(parseTextRes.status).toBe(200);
    expect(parseTextRes.data.installments.length).toBe(2);
    expect(parseTextRes.data.installments[0].status).toBe("paid");
    expect(parseTextRes.data.installments[1].status).toBe("scheduled");
    expect(parseTextRes.data.principal).toBe(78);

    // Create the prefilled loan with pre-paid installment
    const createRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: parseTextRes.data.name,
        lender: parseTextRes.data.lender,
        loanType: parseTextRes.data.loanType,
        scheduleMode: "custom",
        principal: parseTextRes.data.principal,
        currency: parseTextRes.data.currency,
        startDate: parseTextRes.data.startDate,
        dueDay: parseTextRes.data.dueDay,
        customInstallments: parseTextRes.data.installments.map((inst: {
          installmentNumber: number;
          scheduledDueDate: string;
          principalAmount: number;
          interestAmount: number;
          feeAmount: number;
          status: "paid" | "scheduled";
          paidDate: string | null;
          notes: string;
        }) => ({
          installmentNumber: inst.installmentNumber,
          scheduledDueDate: inst.scheduledDueDate,
          principalAmount: inst.principalAmount,
          interestAmount: inst.interestAmount,
          feeAmount: inst.feeAmount,
          status: inst.status,
          paidDate: inst.paidDate,
          notes: inst.notes,
        })),
      }),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.data.loan.paid_installments_count).toBe(1);
    expect(createRes.data.loan.remaining_installments_count).toBe(1);
    expect(createRes.data.loan.remaining_principal).toBe(38);
    expect(createRes.data.loan.next_installment.total_amount).toBe(46.5);

    // 2. Multipart form-data with uploaded CSV file
    const csvContent = [
      "Due Date,Principal,Interest,Fee,Status",
      "2026-11-15,500,25,5,paid",
      "2026-12-15,500,20,5,scheduled",
      "2027-01-15,500,15,5,scheduled",
    ].join("\n");
    const formFile = new FormData();
    formFile.append(
      "file",
      new File([csvContent], "laptop_schedule.csv", { type: "text/csv" })
    );

    const parseFileRes = await req(app, "/api/loans/parse-schedule", {
      method: "POST",
      body: formFile,
    });
    expect(parseFileRes.status).toBe(200);
    expect(parseFileRes.data.installments.length).toBe(3);
    expect(parseFileRes.data.principal).toBe(1500);
    expect(parseFileRes.data.installments[0].status).toBe("paid");

    // 3. JSON body request works as well, and empty input returns 400
    const jsonRes = await req(app, "/api/loans/parse-schedule", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "2026-12-10, 400, 20, 0\n2027-01-10, 400, 15, 0",
        expectedInstallments: 2,
      }),
    });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.data.installments.length).toBe(2);
    expect(jsonRes.data.principal).toBe(800);

    const emptyRes = await req(app, "/api/loans/parse-schedule", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "" }),
    });
    expect(emptyRes.status).toBe(400);

    // 4. Multiple uploaded files via "files" field with overlapping installment boundary
    const part1 = `Rata 1
Plătit la 12 Oct
4520 lei
Valoare principal4000 lei
Comision de acordare credit520 lei
Dobândă000 lei
Achitat
Rata 2
4650 lei
Valoare principal3800 lei
Comision de acordare credit000 lei
Dobândă850 lei`;

    const part2 = `Rata 2
4650 lei
Valoare principal3800 lei
Comision de acordare credit000 lei
Dobândă850 lei
Rata 3
4650 lei
Valoare principal3960 lei
Comision de acordare credit000 lei
Dobândă690 lei`;

    const multiForm = new FormData();
    multiForm.append("files", new File([part1], "screen_1.txt", { type: "text/plain" }));
    multiForm.append("files", new File([part2], "screen_2.txt", { type: "text/plain" }));

    const multiRes = await req(app, "/api/loans/parse-schedule", {
      method: "POST",
      body: multiForm,
    });
    expect(multiRes.status).toBe(200);
    expect(multiRes.data.installments.length).toBe(3);
    expect(multiRes.data.principal).toBe(117.6);
    expect(multiRes.data.sourceLabel).toBe("2 files (screen_1.txt, screen_2.txt)");
  });

  test("tracks pre-cutoff loan payments & prepayments in loan history only without affecting balances, timeline, or reports", async () => {
    const { app } = await makeTestApp();

    // Create a debit card with 5000 RON opening balance
    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Main Checking",
        cardType: "debit",
        initialBalanceRon: 5000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    // 1. Create an in-progress loan starting 2026-08-01 with trackPaymentsFrom = 2026-11-01
    const createRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "In-Progress Personal Loan",
        lender: "ING",
        loanType: "personal",
        scheduleMode: "custom",
        principal: 5000,
        currency: "RON",
        startDate: "2026-08-01",
        dueDay: 15,
        trackPaymentsFrom: "2026-11-01",
        defaultCardId: cardId,
        customInstallments: [
          { scheduledDueDate: "2026-08-15", principalAmount: 1000, interestAmount: 50, status: "paid", paidDate: "2026-08-15" },
          { scheduledDueDate: "2026-09-15", principalAmount: 1000, interestAmount: 40 },
          { scheduledDueDate: "2026-10-15", principalAmount: 1000, interestAmount: 30 },
          { scheduledDueDate: "2026-11-15", principalAmount: 1000, interestAmount: 20 },
          { scheduledDueDate: "2026-12-15", principalAmount: 1000, interestAmount: 10 },
        ],
      }),
    });
    expect(createRes.status).toBe(200);
    const loanId = createRes.data.loan.id as string;
    expect(createRes.data.loan.track_payments_from).toBe("2026-11-01");
    expect(createRes.data.loan.paid_installments_count).toBe(1);
    expect(createRes.data.loan.remaining_principal).toBe(4000);

    // Pre-cutoff planned installments (Aug, Sep, Oct) must NOT appear in timeline or overview
    for (const m of ["2026-08", "2026-09", "2026-10"]) {
      const txRes = await req(app, `/api/transactions?month=${m}`);
      expect(txRes.data.length).toBe(0);
      const ovRes = await req(app, `/api/reports/overview?month=${m}`);
      expect(ovRes.data.summary.expensesRon).toBe(0);
      expect(ovRes.data.loansSummary.monthlyInstallmentsDueRon).toBe(0);
    }

    // Post-cutoff planned installments (Nov, Dec) DO appear in timeline & overview
    const novPlanTx = await req(app, "/api/transactions?month=2026-11");
    expect(novPlanTx.data.length).toBe(1);
    expect(novPlanTx.data[0].is_planned).toBe(1);
    const novPlanOv = await req(app, "/api/reports/overview?month=2026-11");
    expect(novPlanOv.data.summary.expensesRon).toBe(1020);
    expect(novPlanOv.data.loansSummary.monthlyInstallmentsDueRon).toBe(1020);

    // 2. Pay the Sep installment (before 2026-11-01) -> history only, no transaction, card stays 5000
    const sepInstId = createRes.data.installments[1].id as string;
    const paySepRes = await req(app, `/api/loans/${loanId}/installments/${sepInstId}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paidDate: "2026-09-15", cardId }),
    });
    expect(paySepRes.status).toBe(200);
    expect(paySepRes.data.transaction).toBeNull();
    expect(paySepRes.data.loan.paid_installments_count).toBe(2);
    expect(paySepRes.data.loan.remaining_principal).toBe(3000);

    const sepTxAfter = await req(app, "/api/transactions?month=2026-09");
    expect(sepTxAfter.data.length).toBe(0);
    const sepOvAfter = await req(app, "/api/reports/overview?month=2026-09");
    expect(sepOvAfter.data.summary.expensesRon).toBe(0);
    const cardAfterSep = await req(app, "/api/cards");
    expect(cardAfterSep.data.find((c: { id: string }) => c.id === cardId).current_balance_ron).toBe(5000);

    // 3. Record an advance prepayment before 2026-11-01 -> updates loan schedule & history only
    const prepayOctRes = await req(app, `/api/loans/${loanId}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: 500,
        paymentDate: "2026-10-20",
        strategy: "reduce_term",
        cardId,
      }),
    });
    expect(prepayOctRes.status).toBe(200);
    expect(prepayOctRes.data.transaction).toBeNull();
    expect(prepayOctRes.data.prepayments.length).toBe(1);
    expect(prepayOctRes.data.loan.remaining_principal).toBe(2500);

    const octTxAfter = await req(app, "/api/transactions?month=2026-10");
    expect(octTxAfter.data.length).toBe(0);
    const octOvAfter = await req(app, "/api/reports/overview?month=2026-10");
    expect(octOvAfter.data.summary.expensesRon).toBe(0);
    const cardAfterOct = await req(app, "/api/cards");
    expect(cardAfterOct.data.find((c: { id: string }) => c.id === cardId).current_balance_ron).toBe(5000);

    // 4. Pay the Nov installment (on/after 2026-11-01) -> creates real transaction & deducts card balance
    const novInst = prepayOctRes.data.installments.find(
      (i: { scheduled_due_date: string }) => i.scheduled_due_date === "2026-11-15"
    );
    const payNovRes = await req(app, `/api/loans/${loanId}/installments/${novInst.id}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paidDate: "2026-11-15", cardId }),
    });
    expect(payNovRes.status).toBe(200);
    expect(payNovRes.data.transaction).not.toBeNull();
    expect(payNovRes.data.transaction.total_ron).toBe(1020);

    const cardAfterNov = await req(app, "/api/cards");
    expect(cardAfterNov.data.find((c: { id: string }) => c.id === cardId).current_balance_ron).toBe(3980);

    // 5. Move trackPaymentsFrom forward to 2026-12-01 -> deletes Nov transaction & reverts card balance,
    //    while keeping Nov installment marked paid in loan history
    const moveCutoffRes = await req(app, `/api/loans/${loanId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trackPaymentsFrom: "2026-12-01" }),
    });
    expect(moveCutoffRes.status).toBe(200);
    expect(moveCutoffRes.data.loan.track_payments_from).toBe("2026-12-01");
    const novInstAfterCutoff = moveCutoffRes.data.installments.find(
      (i: { id: string }) => i.id === novInst.id
    );
    expect(novInstAfterCutoff.status).toBe("paid");
    expect(novInstAfterCutoff.transaction_id).toBeNull();

    const novTxAfterCutoff = await req(app, "/api/transactions?month=2026-11");
    expect(novTxAfterCutoff.data.length).toBe(0);
    const novOvAfterCutoff = await req(app, "/api/reports/overview?month=2026-11");
    expect(novOvAfterCutoff.data.summary.expensesRon).toBe(0);
    const cardAfterCutoff = await req(app, "/api/cards");
    expect(cardAfterCutoff.data.find((c: { id: string }) => c.id === cardId).current_balance_ron).toBe(5000);

    // 6. Creating a generated loan with markPastAsPaid: true auto-marks pre-cutoff rows as paid (history only)
    const autoPastRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Auto Past Paid Loan",
        loanType: "personal",
        scheduleMode: "generated",
        principal: 6000,
        currency: "RON",
        annualInterestRate: 0,
        termMonths: 6,
        startDate: "2026-08-01",
        dueDay: 10,
        trackPaymentsFrom: "2026-11-01",
        markPastAsPaid: true,
        defaultCardId: cardId,
      }),
    });
    expect(autoPastRes.status).toBe(200);
    expect(autoPastRes.data.loan.paid_installments_count).toBe(3); // Aug, Sep, Oct
    expect(autoPastRes.data.loan.remaining_installments_count).toBe(3); // Nov, Dec, Jan
    expect(autoPastRes.data.loan.remaining_principal).toBe(3000);
    const cardFinal = await req(app, "/api/cards");
    expect(cardFinal.data.find((c: { id: string }) => c.id === cardId).current_balance_ron).toBe(5000);

    // 7. Legacy loans table missing track_payments_from migrates cleanly
    const dir = mkdtempSync(join(tmpdir(), "budget-migrate-loans-"));
    const dbPath = join(dir, "legacy-loans.db");
    const legacySql = new SQL(`sqlite://${dbPath}`);
    await legacySql.unsafe(`
      CREATE TABLE loans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lender TEXT NOT NULL DEFAULT '',
        loan_type TEXT NOT NULL DEFAULT 'personal',
        schedule_mode TEXT NOT NULL DEFAULT 'generated',
        principal DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL DEFAULT 'RON',
        annual_interest_rate DOUBLE PRECISION NOT NULL DEFAULT 0,
        term_months INTEGER NOT NULL DEFAULT 1,
        start_date TEXT NOT NULL,
        due_day INTEGER NOT NULL DEFAULT 1,
        default_card_id TEXT,
        default_category_id TEXT,
        color TEXT NOT NULL DEFAULT '#e11d48',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(
      `INSERT INTO loans (id, name, principal, start_date, created_at, updated_at)
       VALUES ('loan_legacy', 'Legacy Loan', 1000, '2026-01-01', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
    );
    await legacySql.close();

    const migratedDb = await createDatabase(`sqlite://${dbPath}`);
    openDbs.push(migratedDb);
    const migratedLoan = await migratedDb.queryOne<{ track_payments_from: string | null }>(
      "SELECT track_payments_from FROM loans WHERE id = 'loan_legacy'"
    );
    expect(migratedLoan?.track_payments_from).toBeNull();
  });

  test("discovers AI models from Gemini and OpenAI providers, falls back gracefully, and persists model selection", async () => {
    const { db, app } = await makeTestApp();

    // 1. Gemini model discovery filters generateContent and strips models/ prefix
    const geminiRes = await fetchProviderModels(db, {
      provider: "gemini",
      apiKey: "test-gemini-key",
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                name: "models/embedding-001",
                displayName: "Embedding 001",
                supportedGenerationMethods: ["embedContent"],
              },
              {
                name: "models/gemini-2.0-flash",
                displayName: "Gemini 2.0 Flash",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemma-3-27b-it",
                displayName: "Gemma 3 27B",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as unknown as typeof fetch,
    });
    expect(geminiRes.source).toBe("provider");
    expect(geminiRes.warning).toBeNull();
    expect(geminiRes.models.map((m) => m.id)).toEqual([
      "gemini-2.5-pro",
      "gemini-2.0-flash",
      "gemma-3-27b-it",
    ]);
    expect(geminiRes.models.find((m) => m.id === "gemini-2.5-pro")?.tier).toBe("paid");
    expect(geminiRes.models.find((m) => m.id === "gemini-2.0-flash")?.tier).toBe("free");
    expect(geminiRes.models.find((m) => m.id === "gemma-3-27b-it")?.tier).toBe("free");

    // 2. OpenAI discovery filters utility models on api.openai.com, keeps all on custom baseUrl
    const openaiOfficial = await fetchProviderModels(db, {
      provider: "openai",
      apiKey: "test-openai-key",
      baseUrl: "https://api.openai.com/v1",
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "gpt-4o-mini" },
              { id: "gpt-4.1" },
              { id: "text-embedding-3-small" },
              { id: "whisper-1" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as unknown as typeof fetch,
    });
    expect(openaiOfficial.source).toBe("provider");
    expect(openaiOfficial.models.map((m) => m.id)).toEqual(["gpt-4.1", "gpt-4o-mini"]);
    expect(openaiOfficial.models.every((m) => m.tier === "paid")).toBe(true);

    const customOpenAi = await fetchProviderModels(db, {
      provider: "openai",
      apiKey: "test-local-key",
      baseUrl: "http://localhost:11434/v1",
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            data: [{ id: "qwen2.5:14b" }, { id: "nomic-embed-text" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as unknown as typeof fetch,
    });
    expect(customOpenAi.source).toBe("provider");
    expect(customOpenAi.models.map((m) => m.id)).toEqual(["nomic-embed-text", "qwen2.5:14b"]);

    // 3. Error from provider falls back cleanly to curated defaults
    const failedRes = await fetchProviderModels(db, {
      provider: "gemini",
      apiKey: "bad-key",
      fetchFn: (async () => new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch,
    });
    expect(failedRes.source).toBe("fallback");
    expect(failedRes.models.length).toBeGreaterThan(0);
    expect(failedRes.warning).toContain("401");

    // 4. POST /api/settings/ai-models returns fallback cleanly when no key is set
    const routeFallback = await req(app, "/api/settings/ai-models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "gemini" }),
    });
    expect(routeFallback.status).toBe(200);
    expect(routeFallback.data.source).toBe("fallback");
    expect(routeFallback.data.models.some((m: { id: string }) => m.id === "gemini-2.5-flash")).toBe(
      true
    );

    // 5. PUT /api/settings persists chosen geminiModel & openaiModel and GET /api/settings returns them
    const saveRes = await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiModel: "gemini-2.5-pro",
        openaiModel: "gpt-4.1",
      }),
    });
    expect(saveRes.status).toBe(200);

    const getRes = await req(app, "/api/settings");
    expect(getRes.status).toBe(200);
    expect(getRes.data.aiProvider).toBe("gemini");
    expect(getRes.data.geminiModel).toBe("gemini-2.5-pro");
    expect(getRes.data.openaiModel).toBe("gpt-4.1");

    // 6. Self-hosted provider works without an API key (OpenAI-compatible /models + Ollama /api/tags fallback)
    const selfHostedOpenAiCompat = await fetchProviderModels(db, {
      provider: "self_hosted",
      baseUrl: "http://localhost:1234/v1",
      fetchFn: (async (url: string, init?: RequestInit) => {
        expect(url).toBe("http://localhost:1234/v1/models");
        expect((init?.headers as Record<string, string>)?.Authorization).toBeUndefined();
        return new Response(
          JSON.stringify({ data: [{ id: "qwen2.5-vl-7b" }, { id: "llama-3.2-11b-vision" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as unknown as typeof fetch,
    });
    expect(selfHostedOpenAiCompat.source).toBe("provider");
    expect(selfHostedOpenAiCompat.models.map((m) => m.id)).toEqual([
      "llama-3.2-11b-vision",
      "qwen2.5-vl-7b",
    ]);
    expect(selfHostedOpenAiCompat.models.every((m) => m.tier === "local")).toBe(true);

    const selfHostedOllamaFallback = await fetchProviderModels(db, {
      provider: "self_hosted",
      baseUrl: "http://localhost:11434",
      fetchFn: (async (url: string) => {
        if (url.endsWith("/api/tags")) {
          return new Response(
            JSON.stringify({ models: [{ name: "llama3.2-vision:latest" }, { name: "gemma3:12b" }] }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as unknown as typeof fetch,
    });
    expect(selfHostedOllamaFallback.source).toBe("provider");
    expect(selfHostedOllamaFallback.models.map((m) => m.id)).toEqual([
      "gemma3:12b",
      "llama3.2-vision:latest",
    ]);

    // 7. Saving self-hosted config marks aiConfigured=true without keys, and switching providers preserves all saved keys/fields
    const saveKeysAndSelfHosted = await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "self_hosted",
        geminiApiKey: "g-secret",
        openaiApiKey: "o-secret",
        selfHostedBaseUrl: "http://localhost:11434/v1",
        selfHostedModel: "gemma3:12b",
      }),
    });
    expect(saveKeysAndSelfHosted.status).toBe(200);

    const statusSelfHosted = await req(app, "/api/settings");
    expect(statusSelfHosted.data.aiConfigured).toBe(true);
    expect(statusSelfHosted.data.aiProvider).toBe("self_hosted");
    expect(statusSelfHosted.data.hasSelfHostedConfig).toBe(true);
    expect(statusSelfHosted.data.hasGeminiKey).toBe(true);
    expect(statusSelfHosted.data.hasOpenaiKey).toBe(true);
    expect(statusSelfHosted.data.selfHostedBaseUrl).toBe("http://localhost:11434/v1");
    expect(statusSelfHosted.data.selfHostedModel).toBe("gemma3:12b");

    // Switching back to gemini with empty key fields must NOT wipe saved keys or self-hosted config
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "",
        openaiApiKey: "",
        selfHostedApiKey: "",
      }),
    });
    const statusAfterSwitch = await req(app, "/api/settings");
    expect(statusAfterSwitch.data.aiProvider).toBe("gemini");
    expect(statusAfterSwitch.data.hasGeminiKey).toBe(true);
    expect(statusAfterSwitch.data.hasOpenaiKey).toBe(true);
    expect(statusAfterSwitch.data.hasSelfHostedConfig).toBe(true);
    expect(statusAfterSwitch.data.selfHostedBaseUrl).toBe("http://localhost:11434/v1");
    expect(statusAfterSwitch.data.selfHostedModel).toBe("gemma3:12b");
  });

  test("tracks app AI token usage and queries live provider usage/rate-limits", async () => {
    const { db, app } = await makeTestApp();
    const nowIso = new Date().toISOString();
    const tenDaysAgoIso = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const fortyDaysAgoIso = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();

    await recordAiUsage(db, {
      provider: "openai",
      model: "gpt-4o-mini",
      feature: "receipt",
      promptTokens: 500,
      completionTokens: 120,
      totalTokens: 620,
      status: "success",
      rateLimits: {
        remainingRequests: "499",
        limitRequests: "500",
        remainingTokens: "199380",
        limitTokens: "200000",
      },
      createdAt: nowIso,
    });
    await recordAiUsage(db, {
      provider: "openai",
      model: "gpt-4o-mini",
      feature: "loan_schedule",
      promptTokens: 800,
      completionTokens: 200,
      totalTokens: 1000,
      status: "error",
      errorMessage: "timeout",
      createdAt: tenDaysAgoIso,
    });
    await recordAiUsage(db, {
      provider: "openai",
      model: "gpt-4o",
      feature: "receipt",
      promptTokens: 300,
      completionTokens: 100,
      totalTokens: 400,
      status: "success",
      createdAt: fortyDaysAgoIso,
    });

    // 1. OpenAI live spend (200) + aggregated local metrics & latest rate-limit headers
    const openaiWithSpend = await getAiUsageSummary(db, {
      provider: "openai",
      apiKey: "sk-admin-test",
      baseUrl: "https://api.openai.com/v1",
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            data: [
              { results: [{ amount: { value: 0.125, currency: "usd" } }] },
              { results: [{ amount: { value: 0.375, currency: "usd" } }] },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as unknown as typeof fetch,
    });
    expect(openaiWithSpend.local.todayRequests).toBe(1);
    expect(openaiWithSpend.local.todayTokens).toBe(620);
    expect(openaiWithSpend.local.last30DaysRequests).toBe(2);
    expect(openaiWithSpend.local.last30DaysTokens).toBe(1620);
    expect(openaiWithSpend.local.totalRequests).toBe(3);
    expect(openaiWithSpend.local.totalPromptTokens).toBe(1600);
    expect(openaiWithSpend.local.totalCompletionTokens).toBe(420);
    expect(openaiWithSpend.local.totalTokens).toBe(2020);
    expect(openaiWithSpend.local.errorCount30Days).toBe(1);
    expect(openaiWithSpend.rateLimits?.remainingRequests).toBe("499");
    expect(openaiWithSpend.rateLimits?.limitRequests).toBe("500");
    expect(openaiWithSpend.providerUsage.available).toBe(true);
    expect(openaiWithSpend.providerUsage.summary).toBe("Last 30 days spend: $0.5000 USD");

    // 2. OpenAI 403 Admin-key required falls back cleanly
    const openaiForbidden = await getAiUsageSummary(db, {
      provider: "openai",
      apiKey: "sk-standard-test",
      baseUrl: "https://api.openai.com/v1",
      fetchFn: (async () => new Response("Forbidden", { status: 403 })) as unknown as typeof fetch,
    });
    expect(openaiForbidden.providerUsage.available).toBe(false);
    expect(openaiForbidden.providerUsage.dashboardUrl).toBe("https://platform.openai.com/usage");
    expect(openaiForbidden.local.totalRequests).toBe(3);

    // 3. Self-hosted Ollama /api/ps probe returns loaded models & VRAM usage
    const selfHostedPs = await getAiUsageSummary(db, {
      provider: "self_hosted",
      baseUrl: "http://localhost:11434/v1",
      fetchFn: (async (url: string) => {
        expect(url).toBe("http://localhost:11434/api/ps");
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "llama3.2-vision:11b",
                size: 7500000000,
                size_vram: 7200000000,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as unknown as typeof fetch,
    });
    expect(selfHostedPs.providerUsage.available).toBe(true);
    expect(selfHostedPs.providerUsage.summary).toBe("1 model loaded in memory");
    expect(selfHostedPs.providerUsage.loadedModels?.[0].name).toBe("llama3.2-vision:11b");
    expect(selfHostedPs.providerUsage.loadedModels?.[0].sizeVramBytes).toBe(7200000000);

    // 4. POST /api/settings/ai-usage route works for Gemini
    await recordAiUsage(db, {
      provider: "gemini",
      model: "gemini-2.5-flash",
      feature: "receipt",
      promptTokens: 250,
      completionTokens: 80,
      totalTokens: 330,
      status: "success",
      createdAt: nowIso,
    });
    const routeRes = await req(app, "/api/settings/ai-usage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "gemini" }),
    });
    expect(routeRes.status).toBe(200);
    expect(routeRes.data.provider).toBe("gemini");
    expect(routeRes.data.local.todayRequests).toBe(1);
    expect(routeRes.data.local.totalTokens).toBe(330);
    expect(routeRes.data.providerUsage.dashboardUrl).toBe("https://aistudio.google.com/usage");
  });

  test("loan AI post-processing canonicalizes lender and prefills defaults from existing loans", async () => {
    const { db, app } = await makeTestApp();

    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "BT Gold Debit",
        cardType: "debit",
        bankName: "Banca Transilvania",
        initialBalanceRon: 5000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    const catsRes = await req(app, "/api/categories");
    expect(catsRes.status).toBe(200);
    const shoppingCat = (catsRes.data as Array<{ id: string; name: string }>).find(
      (c) => c.name.toLowerCase().includes("shop") || c.name.toLowerCase().includes("loan")
    ) ?? catsRes.data[0];

    expect(exactLenderKey("Banca Transilvania S.A.")).toBe("banca transilvania s a");
    expect(normalizeLenderKey("BANCA TRANSILVANIA S.A.")).toBe("transilvania");

    // Create an existing in-progress loan with Banca Transilvania
    const createExisting = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Laptop BT 12 Rates",
        lender: "Banca Transilvania",
        loanType: "shopping",
        scheduleMode: "generated",
        principal: 3600,
        currency: "RON",
        annualInterestRate: 0,
        termMonths: 12,
        startDate: "2026-08-15",
        dueDay: 15,
        trackPaymentsFrom: "2026-11-15",
        defaultCardId: cardId,
        defaultCategoryId: shoppingCat.id,
        color: "#0ea5e9",
      }),
    });
    expect(createExisting.status).toBe(200);

    const parsedInput: ParsedLoanScheduleResult = {
      name: "Telefon 6 rate",
      lender: "BANCA TRANSILVANIA S.A.",
      loanType: "personal",
      scheduleMode: "custom",
      currency: "RON",
      principal: 1800,
      annualInterestRate: 0,
      termMonths: 2,
      startDate: "2026-10-15",
      dueDay: 15,
      notes: "",
      installments: [
        {
          installmentNumber: 1,
          scheduledDueDate: "2026-10-15",
          principalAmount: 900,
          interestAmount: 0,
          feeAmount: 0,
          totalAmount: 900,
          status: "paid",
          paidDate: "2026-10-15",
          isEstimated: false,
          notes: "",
        },
        {
          installmentNumber: 2,
          scheduledDueDate: "2026-11-15",
          principalAmount: 900,
          interestAmount: 0,
          feeAmount: 0,
          totalAmount: 900,
          status: "scheduled",
          paidDate: null,
          isEstimated: false,
          notes: "",
        },
      ],
      parser: "gemini",
      aiConfigured: true,
      hasEstimatedRows: false,
      warnings: [],
      sourceLabel: "schedule.png",
    };

    const adjusted = await applyLoanLearning(db, parsedInput, {
      fieldConfidence: {
        lender: "medium",
        loanType: "low",
        currency: "high",
        dueDay: "high",
      },
    });

    expect(adjusted.lender).toBe("Banca Transilvania");
    expect(adjusted.loanType).toBe("shopping");
    expect(adjusted.defaultCardId).toBe(cardId);
    expect(adjusted.defaultCategoryId).toBe(shoppingCat.id);
    expect(adjusted.color).toBe("#0ea5e9");
    expect(adjusted.trackPaymentsFrom).toBe("2026-11-15");
    expect(adjusted.matchedLenderHistoryCount).toBe(1);
    expect(adjusted.installments).toEqual(parsedInput.installments);
    expect(adjusted.rawPrefill?.rawLender).toBe("BANCA TRANSILVANIA S.A.");
    expect(adjusted.adjustments?.map((a) => a.field)).toContain("lender");
    expect(adjusted.adjustments?.map((a) => a.field)).toContain("loanType");
  });

  test("loan AI confidence gating never overwrites high-confidence document currency or loanType and preserves installments", async () => {
    const { db, app } = await makeTestApp();

    await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ING Shopping",
        lender: "ING",
        loanType: "shopping",
        scheduleMode: "generated",
        principal: 1200,
        currency: "RON",
        annualInterestRate: 0,
        termMonths: 6,
        startDate: "2026-06-10",
        dueDay: 10,
      }),
    });

    const highConfInput: ParsedLoanScheduleResult = {
      name: "ING Car Lease",
      lender: "ING Bank",
      loanType: "auto",
      scheduleMode: "custom",
      currency: "EUR",
      principal: 15000,
      annualInterestRate: 6.5,
      termMonths: 2,
      startDate: "2026-11-20",
      dueDay: 20,
      notes: "",
      installments: [
        {
          installmentNumber: 1,
          scheduledDueDate: "2026-11-20",
          principalAmount: 500,
          interestAmount: 80,
          feeAmount: 5,
          totalAmount: 585,
          status: "scheduled",
          paidDate: null,
          isEstimated: false,
          notes: "",
        },
        {
          installmentNumber: 2,
          scheduledDueDate: "2026-12-20",
          principalAmount: 505,
          interestAmount: 75,
          feeAmount: 5,
          totalAmount: 585,
          status: "scheduled",
          paidDate: null,
          isEstimated: false,
          notes: "",
        },
      ],
      parser: "gemini",
      aiConfigured: true,
      hasEstimatedRows: false,
      warnings: [],
      sourceLabel: "car_lease.pdf",
    };

    const result = await applyLoanLearning(db, highConfInput, {
      fieldConfidence: {
        lender: "medium",
        loanType: "high",
        currency: "high",
        dueDay: "high",
      },
    });

    expect(result.lender).toBe("ING");
    expect(result.loanType).toBe("auto");
    expect(result.currency).toBe("EUR");
    expect(result.dueDay).toBe(20);
    expect(result.installments).toEqual(highConfInput.installments);
  });

  test("loan AI end-to-end feedback loop persists learned alias and clears on DELETE /api/loans/ai-memory", async () => {
    const { app } = await makeTestApp();

    const catRes = await req(app, "/api/categories");
    const shoppingCat = (catRes.data as Array<{ id: string }>)[0];

    // Save a loan with aiPrefillFeedback where rawLender was messy and user normalized it to "tbi bank"
    const saveRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Phone tbi 12m",
        lender: "tbi bank",
        loanType: "shopping",
        scheduleMode: "generated",
        principal: 2400,
        currency: "RON",
        annualInterestRate: 0,
        termMonths: 12,
        startDate: "2026-09-05",
        dueDay: 5,
        trackPaymentsFrom: "2026-11-05",
        defaultCategoryId: shoppingCat.id,
        color: "#10b981",
        aiPrefillFeedback: {
          parser: "gemini",
          rawLender: "TBI CREDIT IFN SA",
          rawName: "Credit 12 rate",
          rawLoanType: "personal",
          rawCurrency: "RON",
          rawDueDay: 5,
          hadPaidInstallments: true,
          firstUnpaidDueDate: "2026-11-05",
        },
      }),
    });
    expect(saveRes.status).toBe(200);

    const memRes = await req(app, "/api/loans/ai-memory");
    expect(memRes.status).toBe(200);
    expect(memRes.data.totalRecords).toBe(1);
    expect(memRes.data.learnedLenders[0].canonicalLender).toBe("tbi bank");

    // Configure OpenAI with mocked fetch to verify knownLenders prompt injection + post-processing
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "openai",
        openaiApiKey: "sk-test-loan-learn",
        openaiModel: "gpt-4o-mini",
      }),
    });

    const originalFetch = globalThis.fetch;
    let capturedPrompt = "";
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ content?: Array<{ text?: string }> }>;
      };
      capturedPrompt = parsedBody.messages?.[0]?.content?.[0]?.text ?? "";
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  name: "TV 6 rate",
                  lender: "TBI CREDIT IFN SA",
                  loanType: "personal",
                  currency: "RON",
                  annualInterestRate: 0,
                  dueDay: 5,
                  notes: "",
                  warnings: [],
                  fieldConfidence: {
                    lender: "medium",
                    loanType: "low",
                    currency: "high",
                    dueDay: "high",
                  },
                  installments: [
                    {
                      installmentNumber: 1,
                      scheduledDueDate: "2026-10-05",
                      principalAmount: 500,
                      interestAmount: 0,
                      feeAmount: 0,
                      status: "paid",
                      paidDate: "2026-10-05",
                      isEstimated: false,
                      notes: "",
                    },
                    {
                      installmentNumber: 2,
                      scheduledDueDate: "2026-11-05",
                      principalAmount: 500,
                      interestAmount: 0,
                      feeAmount: 0,
                      status: "scheduled",
                      paidDate: null,
                      isEstimated: false,
                      notes: "",
                    },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    try {
      const form = new FormData();
      form.append("text", "TBI CREDIT IFN SA schedule");
      const parseRes = await app.handle(
        new Request(
          "http://localhost/api/loans/parse-schedule",
          await withAuthCookie(app, {
            method: "POST",
            body: form,
          })
        )
      );
      expect(parseRes.status).toBe(200);
      const parseData = (await parseRes.json()) as ParsedLoanScheduleResult;

      expect(capturedPrompt).toContain("tbi bank");
      expect(parseData.lender).toBe("tbi bank");
      expect(parseData.loanType).toBe("shopping");
      expect(parseData.defaultCategoryId).toBe(shoppingCat.id);
      expect(parseData.color).toBe("#10b981");
      expect(parseData.trackPaymentsFrom).toBe("2026-11-05");
      expect(parseData.installments.length).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const delRes = await req(app, "/api/loans/ai-memory", { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect(delRes.data.ok).toBe(true);

    const afterClear = await req(app, "/api/loans/ai-memory");
    expect(afterClear.status).toBe(200);
    expect(afterClear.data.totalRecords).toBe(0);
  });

  test("includes liquid card and Cash Wallet starting money in timeline balance_after_ron and per-card card_balance_after_ron", async () => {
    const { app } = await makeTestApp();

    const revolutRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Card Online Revolut",
        cardType: "debit",
        bankName: "Revolut",
        last4: "1254",
        initialBalanceRon: 7.67,
      }),
    });
    expect(revolutRes.status).toBe(200);
    const revolutId = revolutRes.data.id as string;

    const mainDebitRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Main Debit",
        cardType: "debit",
        initialBalanceRon: 0,
      }),
    });
    expect(mainDebitRes.status).toBe(200);
    const mainDebitId = mainDebitRes.data.id as string;

    const mealRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Pluxee Gusto",
        cardType: "meal_ticket",
        initialBalanceRon: 24.03,
      }),
    });
    expect(mealRes.status).toBe(200);
    const mealId = mealRes.data.id as string;

    await req(app, "/api/wallet/balances/RON", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalance: 62 }),
    });

    // 1. Unsettled expense on Revolut (excluded from running balances)
    const unsettledRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-20",
        description: "Dentist",
        cardId: revolutId,
        originalAmount: 400,
        originalCurrency: "RON",
        isUnsettled: true,
        billedDate: "2026-11-20",
      }),
    });
    expect(unsettledRes.status).toBe(200);
    expect(unsettledRes.data.balance_after_ron).toBeNull();
    expect(unsettledRes.data.card_balance_after_ron).toBeNull();

    // 2. Salary on Main Debit on Nov 27: 7.67 + 62 + 1000 = 1069.67 global; 1000 on Main Debit
    const salaryRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-27",
        description: "Salary",
        categoryId: "cat_salary",
        cardId: mainDebitId,
        originalAmount: 1000,
        originalCurrency: "RON",
      }),
    });
    expect(salaryRes.status).toBe(200);
    expect(salaryRes.data.balance_after_ron).toBe(1069.67);
    expect(salaryRes.data.card_balance_after_ron).toBe(1000);

    // 3. Revolut income +225 on Nov 28: global 1294.67, Revolut 7.67 + 225 = 232.67
    const bonusRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-28",
        description: "Bonus recomandare",
        categoryId: "cat_other_income",
        cardId: revolutId,
        originalAmount: 225,
        originalCurrency: "RON",
      }),
    });
    expect(bonusRes.status).toBe(200);
    expect(bonusRes.data.balance_after_ron).toBe(1294.67);
    expect(bonusRes.data.card_balance_after_ron).toBe(232.67);

    // 4. Card transfer Main Debit -> Revolut (100 RON + 2 RON fee) on Nov 28 after bonus
    await Bun.sleep(2);
    const trfRes = await req(app, "/api/card-transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromCardId: mainDebitId,
        toCardId: revolutId,
        date: "2026-11-28",
        amountRon: 100,
        feeRon: 2,
      }),
    });
    expect(trfRes.status).toBe(200);

    // 5. ATM cash withdrawal Main Debit -> RON Wallet (50 RON + 5 RON fee) on Nov 28
    await Bun.sleep(2);
    const exRes = await req(app, "/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: "2026-11-28",
        fromSourceType: "card",
        fromCardId: mainDebitId,
        fromCurrency: "RON",
        fromAmount: 50,
        toSourceType: "wallet",
        toCurrency: "RON",
        toAmount: 50,
        feeRon: 5,
      }),
    });
    expect(exRes.status).toBe(200);

    // 6. Meal ticket expense -10 on Nov 29 (does NOT shift liquid balance, updates meal card: 24.03 - 10 = 14.03)
    const mealTxRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-29",
        description: "Lunch",
        categoryId: "cat_groceries",
        cardId: mealId,
        originalAmount: 10,
        originalCurrency: "RON",
      }),
    });
    expect(mealTxRes.status).toBe(200);
    expect(mealTxRes.data.balance_after_ron).toBeNull();
    expect(mealTxRes.data.card_balance_after_ron).toBe(14.03);

    // 7. Revolut expense -120.58 on Nov 29
    // Global: 1294.67 - 2 (trf fee) - 5 (ATM fee) - 120.58 = 1167.09
    // Revolut: 232.67 + 100 (transfer in) - 120.58 = 212.09
    const revExpRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-29",
        description: "Transfer Raluca",
        categoryId: "cat_other",
        cardId: revolutId,
        originalAmount: 120.58,
        originalCurrency: "RON",
      }),
    });
    expect(revExpRes.status).toBe(200);
    expect(revExpRes.data.balance_after_ron).toBe(1167.09);
    expect(revExpRes.data.card_balance_after_ron).toBe(212.09);

    // Verify end balances match live cards + wallet totals
    const [cardsRes, walletRes] = await Promise.all([
      req(app, "/api/cards"),
      req(app, "/api/wallet"),
    ]);
    const revolutCard = cardsRes.data.find((c: { id: string }) => c.id === revolutId);
    const mainDebitCard = cardsRes.data.find((c: { id: string }) => c.id === mainDebitId);
    expect(revolutCard.current_balance_ron).toBe(212.09);
    expect(mainDebitCard.current_balance_ron).toBe(843); // 1000 - 102 - 55
    const totalLiquidity =
      revolutCard.current_balance_ron +
      mainDebitCard.current_balance_ron +
      walletRes.data.totalBalanceRon;
    expect(Math.round(totalLiquidity * 100) / 100).toBe(1167.09);

    // PATCH transaction updates returned balance_after_ron and card_balance_after_ron
    const patchTx = await req(app, `/api/transactions/${revExpRes.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ originalAmount: 100.58 }),
    });
    expect(patchTx.status).toBe(200);
    expect(patchTx.data.balance_after_ron).toBe(1187.09);
    expect(patchTx.data.card_balance_after_ron).toBe(232.09);

    // Updating Revolut's starting money via PATCH /api/cards/:id immediately updates timeline balances
    const patchCard = await req(app, `/api/cards/${revolutId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initialBalanceRon: 107.67 }),
    });
    expect(patchCard.status).toBe(200);
    expect(patchCard.data.current_balance_ron).toBe(332.09);

    const tlAfterCardPatch = await req(app, `/api/transactions?month=2026-11&cardId=${revolutId}`);
    expect(tlAfterCardPatch.status).toBe(200);
    const revRowAfter = tlAfterCardPatch.data.find(
      (t: { id: string }) => t.id === revExpRes.data.id
    );
    expect(revRowAfter.balance_after_ron).toBe(1287.09);
    expect(revRowAfter.card_balance_after_ron).toBe(332.09);
  });

  test("defaults can_be_postponed to false on loans & recurring, enforces delay/postpone limits, exposes fields on timeline, and migrates legacy DBs", async () => {
    const db = await createDatabase(":memory:");
    openDbs.push(db);
    const app = createApp(db);

    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Main Debit",
        cardType: "debit",
        initialBalanceRon: 5000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    // 1. Loan defaults to can_be_postponed = false, max_postpone_days = null
    const loanRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Strict Mortgage",
        lender: "BCR",
        loanType: "mortgage",
        scheduleMode: "generated",
        principal: 12000,
        currency: "RON",
        annualInterestRate: 6,
        termMonths: 12,
        startDate: "2026-11-01",
        dueDay: 15,
        defaultCardId: cardId,
      }),
    });
    expect(loanRes.status).toBe(200);
    expect(loanRes.data.loan.can_be_postponed).toBe(false);
    expect(loanRes.data.loan.max_postpone_days).toBeNull();

    const loanId = loanRes.data.loan.id as string;
    const inst1Id = loanRes.data.installments[0].id as string; // 2026-11-15

    // Attempting to delay while can_be_postponed is false -> 400
    const blockedDelay = await req(app, `/api/loans/${loanId}/installments/${inst1Id}/delay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delayedDueDate: "2026-11-20" }),
    });
    expect(blockedDelay.status).toBe(400);

    // Enable postponing with max 10 days (2026-11-15 -> latest 2026-11-25)
    const patchLoanEnable = await req(app, `/api/loans/${loanId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canBePostponed: true, maxPostponeDays: 10 }),
    });
    expect(patchLoanEnable.status).toBe(200);
    expect(patchLoanEnable.data.loan.can_be_postponed).toBe(true);
    expect(patchLoanEnable.data.loan.max_postpone_days).toBe(10);

    // Delay by 11 days -> 400
    const tooFarDelay = await req(app, `/api/loans/${loanId}/installments/${inst1Id}/delay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delayedDueDate: "2026-11-26" }),
    });
    expect(tooFarDelay.status).toBe(400);

    // Delay by exactly 10 days -> 200
    const validDelay = await req(app, `/api/loans/${loanId}/installments/${inst1Id}/delay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delayedDueDate: "2026-11-25", notes: "Grace window" }),
    });
    expect(validDelay.status).toBe(200);
    expect(validDelay.data.installments[0].status).toBe("delayed");
    expect(validDelay.data.installments[0].effective_due_date).toBe("2026-11-25");

    // Disable postponing -> clears max_postpone_days, but resetting already-delayed installment still succeeds
    const patchLoanDisable = await req(app, `/api/loans/${loanId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canBePostponed: false }),
    });
    expect(patchLoanDisable.status).toBe(200);
    expect(patchLoanDisable.data.loan.can_be_postponed).toBe(false);
    expect(patchLoanDisable.data.loan.max_postpone_days).toBeNull();

    const resetAfterDisable = await req(
      app,
      `/api/loans/${loanId}/installments/${inst1Id}/delay`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delayedDueDate: null }),
      }
    );
    expect(resetAfterDisable.status).toBe(200);
    expect(resetAfterDisable.data.installments[0].status).toBe("scheduled");

    // Re-enable with maxPostponeDays: 10 so timeline reflects it on planned rows
    await req(app, `/api/loans/${loanId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canBePostponed: true, maxPostponeDays: 10 }),
    });

    // 2. Recurring expense defaults to can_be_postponed = false, max_postpone_days = null
    const recRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Strict Rent",
        merchant: "Landlord",
        expenseType: "rent",
        amount: 1500,
        currency: "RON",
        frequency: "monthly",
        billingDay: 5,
        startDate: "2026-11-01",
        defaultCardId: cardId,
      }),
    });
    expect(recRes.status).toBe(200);
    expect(recRes.data.recurring.can_be_postponed).toBe(false);
    expect(recRes.data.recurring.max_postpone_days).toBeNull();

    const recId = recRes.data.recurring.id as string;
    const novOccId = recRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-11"
    ).id as string;
    const decOccId = recRes.data.occurrences.find(
      (o: { period_month: string }) => o.period_month === "2026-12"
    ).id as string;

    // Confirming with settle: false while can_be_postponed is false -> 400
    const blockedPostpone = await req(
      app,
      `/api/recurring-expenses/${recId}/occurrences/${novOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 1500, billedDate: "2026-11-05", settle: false }),
      }
    );
    expect(blockedPostpone.status).toBe(400);

    // Confirming with settle: true succeeds
    const settleNov = await req(
      app,
      `/api/recurring-expenses/${recId}/occurrences/${novOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 1500, billedDate: "2026-11-05", settle: true }),
      }
    );
    expect(settleNov.status).toBe(200);

    // Enable canBePostponed with maxPostponeDays: 14, then postpone Dec occurrence
    const patchRecEnable = await req(app, `/api/recurring-expenses/${recId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canBePostponed: true, maxPostponeDays: 14 }),
    });
    expect(patchRecEnable.status).toBe(200);
    expect(patchRecEnable.data.recurring.can_be_postponed).toBe(true);
    expect(patchRecEnable.data.recurring.max_postpone_days).toBe(14);

    // Recurring income ignores canBePostponed=true and forces false/null
    const recIncomeRes = await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        name: "Salary",
        incomeType: "salary",
        amount: 6000,
        currency: "RON",
        frequency: "monthly",
        billingDay: 25,
        startDate: "2026-11-01",
        defaultCardId: cardId,
        canBePostponed: true,
        maxPostponeDays: 7,
      }),
    });
    expect(recIncomeRes.status).toBe(200);
    expect(recIncomeRes.data.recurring.can_be_postponed).toBe(false);
    expect(recIncomeRes.data.recurring.max_postpone_days).toBeNull();

    // 3. Timeline exposes can_be_postponed and max_postpone_days on planned rows
    const tlDec = await req(app, "/api/transactions?month=2026-12");
    expect(tlDec.status).toBe(200);
    const loanDecRow = tlDec.data.find((t: { loan_id?: string }) => t.loan_id === loanId);
    const recDecRow = tlDec.data.find(
      (t: { recurring_occurrence_id?: string }) => t.recurring_occurrence_id === decOccId
    );
    const incomeDecRow = tlDec.data.find(
      (t: { recurring_expense_id?: string }) =>
        t.recurring_expense_id === recIncomeRes.data.recurring.id
    );
    expect(loanDecRow.can_be_postponed).toBe(1);
    expect(loanDecRow.max_postpone_days).toBe(10);
    expect(recDecRow.can_be_postponed).toBe(1);
    expect(recDecRow.max_postpone_days).toBe(14);
    expect(incomeDecRow.can_be_postponed).toBe(0);
    expect(incomeDecRow.max_postpone_days).toBeNull();

    // Postponing Dec recurring occurrence succeeds once enabled
    const postponeDec = await req(
      app,
      `/api/recurring-expenses/${recId}/occurrences/${decOccId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 1500, billedDate: "2026-12-05", settle: false }),
      }
    );
    expect(postponeDec.status).toBe(200);

    // 4. Legacy SQLite DB migration adds can_be_postponed=0 and max_postpone_days=NULL
    const dir = mkdtempSync(join(tmpdir(), "budget-migrate-postpone-"));
    const dbPath = join(dir, "legacy-postpone.db");
    const legacySql = new SQL(`sqlite://${dbPath}`);
    await legacySql.unsafe(`
      CREATE TABLE loans (
        id TEXT PRIMARY KEY,
        budget_id TEXT,
        name TEXT NOT NULL,
        lender TEXT NOT NULL DEFAULT '',
        loan_type TEXT NOT NULL DEFAULT 'personal',
        schedule_mode TEXT NOT NULL DEFAULT 'generated',
        principal DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL DEFAULT 'RON',
        annual_interest_rate DOUBLE PRECISION NOT NULL DEFAULT 0,
        term_months INTEGER NOT NULL DEFAULT 1,
        start_date TEXT NOT NULL,
        due_day INTEGER NOT NULL DEFAULT 1,
        default_card_id TEXT,
        default_category_id TEXT,
        color TEXT NOT NULL DEFAULT '#e11d48',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(`
      CREATE TABLE recurring_expenses (
        id TEXT PRIMARY KEY,
        budget_id TEXT,
        name TEXT NOT NULL,
        merchant TEXT NOT NULL DEFAULT '',
        expense_type TEXT NOT NULL DEFAULT 'subscription',
        is_variable INTEGER NOT NULL DEFAULT 0,
        amount DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL DEFAULT 'RON',
        frequency TEXT NOT NULL DEFAULT 'monthly',
        billing_day INTEGER NOT NULL DEFAULT 1,
        start_date TEXT NOT NULL,
        end_date TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        default_category_id TEXT,
        default_card_id TEXT,
        color TEXT NOT NULL DEFAULT '#6366f1',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await legacySql.unsafe(
      `INSERT INTO loans (id, name, principal, start_date, created_at, updated_at)
       VALUES ('loan_legacy', 'Legacy Loan', 5000, '2026-01-01', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
    );
    await legacySql.unsafe(
      `INSERT INTO recurring_expenses (id, name, amount, start_date, created_at, updated_at)
       VALUES ('rec_legacy', 'Legacy Sub', 100, '2026-01-01', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
    );
    await legacySql.close();

    const migratedDb = await createDatabase(`sqlite://${dbPath}`);
    openDbs.push(migratedDb);
    const migratedLoan = await migratedDb.queryOne<{
      can_be_postponed: number;
      max_postpone_days: number | null;
    }>("SELECT can_be_postponed, max_postpone_days FROM loans WHERE id = 'loan_legacy'");
    const migratedRec = await migratedDb.queryOne<{
      can_be_postponed: number;
      max_postpone_days: number | null;
    }>("SELECT can_be_postponed, max_postpone_days FROM recurring_expenses WHERE id = 'rec_legacy'");
    expect(migratedLoan?.can_be_postponed).toBe(0);
    expect(migratedLoan?.max_postpone_days).toBeNull();
    expect(migratedRec?.can_be_postponed).toBe(0);
    expect(migratedRec?.max_postpone_days).toBeNull();
  });

  test("POST /api/loans/:id/import-schedule backfills past/future installments without touching paid rows or card balances, and supports refinance updates", async () => {
    const { app, db } = await makeTestApp();

    const cardRes = await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Mortgage Card",
        cardType: "debit",
        initialBalanceRon: 10000,
      }),
    });
    expect(cardRes.status).toBe(200);
    const cardId = cardRes.data.id as string;

    // 1. Create a generated mortgage with only 3 installments configured starting 2026-06-01
    const createRes = await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Home Mortgage",
        lender: "ING",
        loanType: "mortgage",
        scheduleMode: "generated",
        principal: 3000,
        currency: "RON",
        annualInterestRate: 6,
        termMonths: 3,
        startDate: "2026-06-01",
        dueDay: 15,
        defaultCardId: cardId,
      }),
    });
    expect(createRes.status).toBe(200);
    const loanId = createRes.data.loan.id as string;
    const juneInst = createRes.data.installments[0];
    expect(juneInst.scheduled_due_date).toBe("2026-06-15");

    // Pay June installment via card -> creates transaction and reduces card balance
    const payRes = await req(app, `/api/loans/${loanId}/installments/${juneInst.id}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paidDate: "2026-06-16",
        cardId,
      }),
    });
    expect(payRes.status).toBe(200);
    const paidJuneBefore = payRes.data.installments.find(
      (i: { id: string }) => i.id === juneInst.id
    );
    expect(paidJuneBefore.status).toBe("paid");
    expect(paidJuneBefore.transaction_id).toBeTruthy();

    const cardsBefore = await req(app, "/api/cards");
    const cardBefore = cardsBefore.data.find((c: { id: string }) => c.id === cardId);
    const balanceBefore = cardBefore.current_balance_ron as number;
    const txCountBefore = (
      await db.queryOne<{ count: number }>("SELECT CAST(COUNT(*) AS INTEGER) as count FROM transactions")
    )!.count;

    // 2. Parse schedule with loanId context
    const form = new FormData();
    form.append("loanId", loanId);
    form.append(
      "text",
      `Due Date,Principal,Interest,Fee
2026-04-15,900,150,10
2026-05-15,910,140,10
2026-06-15,920,130,10
2026-07-15,930,120,10
2026-08-15,940,110,10
2026-09-15,950,100,10`
    );
    const parseRes = await req(app, "/api/loans/parse-schedule", {
      method: "POST",
      body: form,
    });
    expect(parseRes.status).toBe(200);
    expect(parseRes.data.installments.length).toBe(6);

    const incomingPayload = parseRes.data.installments.map(
      (inst: {
        scheduledDueDate: string;
        principalAmount: number;
        interestAmount: number;
        feeAmount: number;
      }) => ({
        scheduledDueDate: inst.scheduledDueDate,
        principalAmount: inst.principalAmount,
        interestAmount: inst.interestAmount,
        feeAmount: inst.feeAmount,
      })
    );

    // 3. Preview merge without mutating DB
    const previewRes = await req(app, `/api/loans/${loanId}/import-schedule`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        installments: incomingPayload,
        referenceDate: "2026-07-01",
        preview: true,
      }),
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.data.summary.keptPaidCount).toBe(1);
    expect(previewRes.data.summary.skippedPaidMatchesCount).toBe(1);
    expect(previewRes.data.summary.updatedCount).toBe(2);
    expect(previewRes.data.summary.addedCount).toBe(3);
    expect(previewRes.data.summary.addedPastPaidCount).toBe(2);
    expect(previewRes.data.summary.addedScheduledCount).toBe(1);

    // 4. Apply merge
    const applyRes = await req(app, `/api/loans/${loanId}/import-schedule`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        installments: incomingPayload,
        referenceDate: "2026-07-01",
        annualInterestRate: 5.5,
      }),
    });
    expect(applyRes.status).toBe(200);
    expect(applyRes.data.loan.schedule_mode).toBe("custom");
    expect(applyRes.data.loan.start_date).toBe("2026-04-15");
    expect(applyRes.data.installments.length).toBe(6);

    // Paid June row remained completely untouched
    const paidJuneAfter = applyRes.data.installments.find(
      (i: { id: string }) => i.id === juneInst.id
    );
    expect(paidJuneAfter.principal_amount).toBe(paidJuneBefore.principal_amount);
    expect(paidJuneAfter.interest_amount).toBe(paidJuneBefore.interest_amount);
    expect(paidJuneAfter.paid_date).toBe("2026-06-16");
    expect(paidJuneAfter.transaction_id).toBe(paidJuneBefore.transaction_id);

    // Backfilled April & May rows are paid in history with transaction_id = null
    const aprRow = applyRes.data.installments[0];
    const mayRow = applyRes.data.installments[1];
    expect(aprRow.status).toBe("paid");
    expect(aprRow.transaction_id).toBeNull();
    expect(mayRow.status).toBe("paid");
    expect(mayRow.transaction_id).toBeNull();

    // Card balance & transactions count did NOT change
    const cardsAfter = await req(app, "/api/cards");
    const cardAfter = cardsAfter.data.find((c: { id: string }) => c.id === cardId);
    expect(cardAfter.current_balance_ron).toBe(balanceBefore);
    const txCountAfter = (
      await db.queryOne<{ count: number }>("SELECT CAST(COUNT(*) AS INTEGER) as count FROM transactions")
    )!.count;
    expect(txCountAfter).toBe(txCountBefore);

    // 5. Refinance upload starting 2026-08-15 (updates Aug, drops Sep, leaves Jul unpaid & Apr-Jun paid untouched)
    const refiRes = await req(app, `/api/loans/${loanId}/import-schedule`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        referenceDate: "2026-07-01",
        installments: [
          {
            scheduledDueDate: "2026-08-15",
            principalAmount: 1890,
            interestAmount: 65,
            feeAmount: 0,
          },
        ],
      }),
    });
    expect(refiRes.status).toBe(200);
    expect(refiRes.data.mergeSummary.keptPaidCount).toBe(3);
    expect(refiRes.data.mergeSummary.keptEarlierUnpaidCount).toBe(1); // 2026-07-15
    expect(refiRes.data.mergeSummary.updatedCount).toBe(1); // 2026-08-15
    expect(refiRes.data.mergeSummary.removedCount).toBe(1); // 2026-09-15
    expect(refiRes.data.installments.length).toBe(5);
    expect(refiRes.data.installments[3].principal_amount).toBe(930); // Jul untouched
    expect(refiRes.data.installments[4].principal_amount).toBe(1890); // Aug updated
    expect(refiRes.data.installments[4].remaining_balance).toBe(0);
  });
});
