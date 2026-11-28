import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { createDatabase } from "../src/db";
import { extractForeignCurrencyHint, parseCsvText, parseFlexibleNumber } from "../src/services/csv";

function makeTestApp() {
  const db = createDatabase(":memory:");
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-test-uploads-"));
  const app = createApp(db, { uploadsDir });
  return { db, app, uploadsDir };
}

async function req(
  app: ReturnType<typeof createApp>,
  path: string,
  init?: RequestInit
) {
  const res = await app.handle(new Request(`http://localhost${path}`, init));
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
    const { app } = makeTestApp();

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
    const { app } = makeTestApp();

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
    const { app } = makeTestApp();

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
    const { app } = makeTestApp();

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
    const { app } = makeTestApp();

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
});
