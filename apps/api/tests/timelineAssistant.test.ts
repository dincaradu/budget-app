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

async function makeTestApp(aiFetch?: typeof fetch) {
  const db = await createDatabase("sqlite://:memory:");
  openDbs.push(db);
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-timeline-assistant-test-"));
  const app = createApp(db, { uploadsDir, aiFetch });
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

async function seedTimelineData(app: ReturnType<typeof createApp>) {
  const ing = (
    await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ING Debit",
        cardType: "debit",
        bankName: "ING",
        last4: "1122",
        currency: "RON",
        initialBalanceRon: 6000,
      }),
    })
  ).data;

  const catsRes = await req(app, "/api/categories");
  const categories = catsRes.data as Array<{ id: string; name: string; type: string }>;
  const groceries = categories.find((c) => c.name === "Groceries") ?? categories.find((c) => c.type === "expense")!;
  const salary = categories.find((c) => c.type === "income")!;

  const txSalary = (
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        date: "2026-11-05",
        description: "November Salary",
        merchant: "Employer SRL",
        categoryId: salary.id,
        cardId: ing.id,
        originalAmount: 8500,
        originalCurrency: "RON",
      }),
    })
  ).data;

  const txGroceries = (
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-12",
        description: "Mega Image Groceries",
        merchant: "Mega Image",
        categoryId: groceries.id,
        cardId: ing.id,
        originalAmount: 240,
        originalCurrency: "RON",
      }),
    })
  ).data;

  const txUnsettled = (
    await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-20",
        description: "Electric Bill Pending",
        merchant: "Enel",
        categoryId: groceries.id,
        cardId: ing.id,
        originalAmount: 180,
        originalCurrency: "RON",
        isUnsettled: true,
      }),
    })
  ).data;

  return { ing, groceries, salary, txSalary, txGroceries, txUnsettled };
}

describe("POST /api/timeline-assistant", () => {
  test("heuristic Q&A handles monthly summary, category breakdown, unsettled expenses, and scope guard", async () => {
    const { app } = await makeTestApp();
    await seedTimelineData(app);

    const summaryRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is my summary for this month?",
        today: "2026-11-25",
        month: "2026-11",
        fromMonth: "2026-10",
        toMonth: "2026-12",
      }),
    });
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.data.provider).toBe("heuristic");
    expect(summaryRes.data.aiConfigured).toBe(false);
    expect(summaryRes.data.kind).toBe("answer");
    expect(summaryRes.data.reply).toContain("8500.00 RON");
    expect(summaryRes.data.reply).toContain("240.00 RON");
    expect(summaryRes.data.reply).toContain("180.00 RON");

    const catRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Break down spending by category",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(catRes.status).toBe(200);
    expect(catRes.data.kind).toBe("answer");
    expect(catRes.data.reply).toContain("240.00 RON");

    const unsettledRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Which expenses are currently unsettled?",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(unsettledRes.status).toBe(200);
    expect(unsettledRes.data.kind).toBe("answer");
    expect(unsettledRes.data.reply).toContain("Electric Bill Pending");

    const scopeRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Prepay 5000 RON on my mortgage",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(scopeRes.status).toBe(200);
    expect(scopeRes.data.kind).toBe("answer");
    expect(scopeRes.data.action).toBeNull();
  });

  test("heuristic actions support create, settle, unsettle, update, and delete transactions end-to-end", async () => {
    const { app } = await makeTestApp();
    const { ing, txGroceries, txUnsettled } = await seedTimelineData(app);

    // 1. Create expense
    const createRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: 'Add 65.50 lei expense for "Coffee Shop" with ING Debit',
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.data.kind).toBe("propose_action");
    expect(createRes.data.action.type).toBe("create_transaction");
    expect(createRes.data.action.payload.originalAmount).toBe(65.5);
    expect(createRes.data.action.payload.cardId).toBe(ing.id);

    const execCreate = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createRes.data.action.payload),
    });
    expect(execCreate.status).toBe(200);

    // 2. Settle unsettled expense
    const settleRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "settle Electric Bill Pending on 2026-11-26 with ING Debit",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(settleRes.status).toBe(200);
    expect(settleRes.data.kind).toBe("propose_action");
    expect(settleRes.data.action.type).toBe("settle_transaction");
    expect(settleRes.data.action.transactionId).toBe(txUnsettled.id);

    const execSettle = await req(app, `/api/transactions/${txUnsettled.id}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settledDate: settleRes.data.action.settledDate,
        amount: settleRes.data.action.amount,
        cardId: settleRes.data.action.cardId,
      }),
    });
    expect(execSettle.status).toBe(200);
    expect(execSettle.data.is_unsettled).toBe(0);

    // 3. Unsettle settled expense
    const unsettleRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "unsettle Mega Image Groceries",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(unsettleRes.status).toBe(200);
    expect(unsettleRes.data.kind).toBe("propose_action");
    expect(unsettleRes.data.action.type).toBe("unsettle_transaction");
    expect(unsettleRes.data.action.transactionId).toBe(txGroceries.id);

    // 4. Update transaction amount
    const updateRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "update Mega Image Groceries to 310 RON",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.data.kind).toBe("propose_action");
    expect(updateRes.data.action.type).toBe("update_transaction");
    expect(updateRes.data.action.patch.originalAmount).toBe(310);

    // 5. Delete transaction
    const deleteRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "delete Coffee Shop",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.data.kind).toBe("propose_action");
    expect(deleteRes.data.action.type).toBe("delete_transaction");
  });

  test("rejects modifying virtual planned rows with helpful clarification", async () => {
    const { app } = await makeTestApp();
    const { ing, groceries } = await seedTimelineData(app);

    await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        name: "Fiber Internet",
        amount: 50,
        currency: "RON",
        frequency: "monthly",
        billingDay: 18,
        startDate: "2026-11-01",
        defaultCardId: ing.id,
        defaultCategoryId: groceries.id,
      }),
    });

    const delPlanned = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "delete Fiber Internet",
        today: "2026-11-10",
        month: "2026-11",
      }),
    });
    expect(delPlanned.status).toBe(200);
    expect(delPlanned.data.kind).toBe("clarify");
    expect(delPlanned.data.action).toBeNull();
    expect(delPlanned.data.reply).toContain("virtual planned entry");
  });

  test("validates Gemini AI provider response, logs usage with timeline_assistant feature, and falls back on error", async () => {
    let callCount = 0;
    const mockFetch: typeof fetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        kind: "propose_action",
                        reply: "I prepared the 120 RON groceries expense on ING Debit.",
                        action: {
                          type: "create_transaction",
                          txType: "expense",
                          date: "2026-11-25",
                          description: "Lidl Market",
                          originalAmount: 120,
                          originalCurrency: "RON",
                          cardId: "ING Debit",
                          categoryId: "Groceries",
                          isUnsettled: false,
                        },
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 200,
              candidatesTokenCount: 60,
              totalTokenCount: 260,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Upstream error", { status: 502 });
    }) as unknown as typeof fetch;

    const { db, app } = await makeTestApp(mockFetch);
    const { ing, groceries } = await seedTimelineData(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aiProvider: "gemini", geminiApiKey: "test-key" }),
    });

    const aiRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Log 120 lei at Lidl Market on ING",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(aiRes.status).toBe(200);
    expect(aiRes.data.provider).toBe("gemini");
    expect(aiRes.data.aiConfigured).toBe(true);
    expect(aiRes.data.kind).toBe("propose_action");
    expect(aiRes.data.action.payload.cardId).toBe(ing.id);
    expect(aiRes.data.action.payload.categoryId).toBe(groceries.id);

    const usageRow = await db.queryOne<{ feature: string; total_tokens: number; status: string }>(
      "SELECT feature, total_tokens, status FROM ai_usage_logs WHERE feature = 'timeline_assistant' ORDER BY created_at DESC LIMIT 1"
    );
    expect(usageRow?.feature).toBe("timeline_assistant");
    expect(usageRow?.total_tokens).toBe(260);
    expect(usageRow?.status).toBe("success");

    const fallbackRes = await req(app, "/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is my summary for this month?",
        today: "2026-11-25",
        month: "2026-11",
      }),
    });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.data.provider).toBe("heuristic");
    expect(fallbackRes.data.aiConfigured).toBe(true);
    expect(fallbackRes.data.warning).toContain("502");
  });
});
