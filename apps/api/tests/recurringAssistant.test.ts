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
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-recurring-assistant-test-"));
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

async function seedRecurringData(app: ReturnType<typeof createApp>) {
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
        initialBalanceRon: 10000,
      }),
    })
  ).data;

  const netflix = (
    await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        name: "Netflix",
        merchant: "Netflix",
        expenseType: "subscription",
        amount: 55,
        currency: "RON",
        frequency: "monthly",
        billingDay: 15,
        startDate: "2026-11-01",
        defaultCardId: ing.id,
        canBePostponed: true,
      }),
    })
  ).data;

  const rent = (
    await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        name: "Apartment Rent",
        merchant: "Landlord",
        expenseType: "rent",
        amount: 2000,
        currency: "RON",
        frequency: "monthly",
        billingDay: 5,
        startDate: "2026-11-01",
        defaultCardId: ing.id,
        canBePostponed: true,
      }),
    })
  ).data;

  const salary = (
    await req(app, "/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "income",
        name: "Main Salary",
        merchant: "Employer",
        incomeType: "salary",
        amount: 9000,
        currency: "RON",
        frequency: "monthly",
        billingDay: 10,
        startDate: "2026-11-01",
        defaultCardId: ing.id,
      }),
    })
  ).data;

  return { ing, netflix, rent, salary };
}

describe("POST /api/recurring-assistant", () => {
  test("heuristic Q&A handles monthly summary, due in month, scoped rule, and scope guard", async () => {
    const { app } = await makeTestApp();
    const { netflix } = await seedRecurringData(app);

    const summaryRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is my monthly recurring summary?",
        today: "2026-11-12",
        month: "2026-11",
      }),
    });
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.data.provider).toBe("heuristic");
    expect(summaryRes.data.kind).toBe("answer");
    expect(summaryRes.data.reply).toContain("+9000.00 RON");
    expect(summaryRes.data.reply).toContain("2055.00 RON");

    const scopedRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is the status?",
        selectedRecurringId: netflix.recurring.id,
        today: "2026-11-12",
        month: "2026-11",
      }),
    });
    expect(scopedRes.status).toBe(200);
    expect(scopedRes.data.reply).toContain("Netflix");
    expect(scopedRes.data.reply).toContain("55.00 RON");

    const scopeRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Change APR to 6.5% on my mortgage",
        today: "2026-11-12",
        month: "2026-11",
      }),
    });
    expect(scopeRes.status).toBe(200);
    expect(scopeRes.data.kind).toBe("answer");
    expect(scopeRes.data.action).toBeNull();
  });

  test("heuristic actions support confirm, unsettle, settle, unconfirm, skip, unskip, pause, update, create, delete", async () => {
    const { app } = await makeTestApp();
    const { netflix, rent } = await seedRecurringData(app);

    // 1. Confirm Netflix for 2026-11 (unsettled) then settle via assistant
    const confirmUnsettled = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "confirm Netflix for 2026-11 unsettled",
        today: "2026-11-15",
        month: "2026-11",
      }),
    });
    expect(confirmUnsettled.status).toBe(200);
    expect(confirmUnsettled.data.kind).toBe("propose_action");
    expect(confirmUnsettled.data.action.type).toBe("confirm_occurrence");
    expect(confirmUnsettled.data.action.settle).toBe(false);

    const netflixNovId = confirmUnsettled.data.action.occurrenceId;
    const execConfirm = await req(
      app,
      `/api/recurring-expenses/${netflix.recurring.id}/occurrences/${netflixNovId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: confirmUnsettled.data.action.amount,
          billedDate: confirmUnsettled.data.action.billedDate,
          settle: false,
          cardId: confirmUnsettled.data.action.cardId,
        }),
      }
    );
    expect(execConfirm.status).toBe(200);

    // 2. Q&A unsettled bills
    const unsettledQa = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Which recurring bills are unsettled?",
        today: "2026-11-15",
        month: "2026-11",
      }),
    });
    expect(unsettledQa.status).toBe(200);
    expect(unsettledQa.data.reply).toContain("Netflix (2026-11)");

    // 3. Settle occurrence
    const settleRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "settle Netflix for 2026-11 on 2026-11-16",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(settleRes.status).toBe(200);
    expect(settleRes.data.kind).toBe("propose_action");
    expect(settleRes.data.action.type).toBe("settle_occurrence");

    const execSettle = await req(
      app,
      `/api/recurring-expenses/${netflix.recurring.id}/occurrences/${netflixNovId}/settle`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settledDate: settleRes.data.action.settledDate,
          amount: settleRes.data.action.amount,
          cardId: settleRes.data.action.cardId,
        }),
      }
    );
    expect(execSettle.status).toBe(200);

    // 4. Unsettle and unconfirm
    const unsettleRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "unsettle Netflix for 2026-11",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(unsettleRes.data.kind).toBe("propose_action");
    expect(unsettleRes.data.action.type).toBe("unsettle_occurrence");

    const unconfirmRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "unconfirm Netflix for 2026-11",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(unconfirmRes.data.kind).toBe("propose_action");
    expect(unconfirmRes.data.action.type).toBe("unconfirm_occurrence");

    // 5. Skip & unskip Apartment Rent
    const skipRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "skip Apartment Rent for 2026-11",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(skipRes.data.kind).toBe("propose_action");
    expect(skipRes.data.action.type).toBe("skip_occurrence");

    const execSkip = await req(
      app,
      `/api/recurring-expenses/${rent.recurring.id}/occurrences/${skipRes.data.action.occurrenceId}/skip`,
      { method: "POST" }
    );
    expect(execSkip.status).toBe(200);

    const unskipRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "unskip Apartment Rent for 2026-11",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(unskipRes.data.kind).toBe("propose_action");
    expect(unskipRes.data.action.type).toBe("unskip_occurrence");

    // 6. Pause, update, create, delete
    const pauseRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "pause Netflix",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(pauseRes.data.kind).toBe("propose_action");
    expect(pauseRes.data.action.type).toBe("toggle_recurring_active");
    expect(pauseRes.data.action.isActive).toBe(false);

    const updateRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "update Netflix to 65 RON",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(updateRes.data.kind).toBe("propose_action");
    expect(updateRes.data.action.type).toBe("update_recurring");
    expect(updateRes.data.action.patch.amount).toBe(65);

    const createRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: 'add recurring subscription "Spotify" 24 RON monthly on day 18',
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(createRes.data.kind).toBe("propose_action");
    expect(createRes.data.action.type).toBe("create_recurring");
    expect(createRes.data.action.payload.name).toBe("Spotify");
    expect(createRes.data.action.payload.amount).toBe(24);
    expect(createRes.data.action.payload.billingDay).toBe(18);

    const deleteRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "delete Netflix",
        today: "2026-11-16",
        month: "2026-11",
      }),
    });
    expect(deleteRes.data.kind).toBe("propose_action");
    expect(deleteRes.data.action.type).toBe("delete_recurring");
    expect(deleteRes.data.action.recurringId).toBe(netflix.recurring.id);
  });

  test("validates Gemini AI provider response, logs usage with recurring_assistant feature, and falls back on error", async () => {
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
                        reply: "I prepared confirming Netflix for 2026-11.",
                        action: {
                          type: "confirm_occurrence",
                          recurringId: "Netflix",
                          periodMonth: "2026-11",
                          amount: 55,
                          settle: true,
                          billedDate: "2026-11-15",
                          settledDate: "2026-11-15",
                        },
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 180,
              candidatesTokenCount: 50,
              totalTokenCount: 230,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Upstream error", { status: 503 });
    }) as unknown as typeof fetch;

    const { db, app } = await makeTestApp(mockFetch);
    const { netflix } = await seedRecurringData(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aiProvider: "gemini", geminiApiKey: "test-key" }),
    });

    const aiRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Confirm Netflix for November",
        today: "2026-11-15",
        month: "2026-11",
      }),
    });
    expect(aiRes.status).toBe(200);
    expect(aiRes.data.provider).toBe("gemini");
    expect(aiRes.data.aiConfigured).toBe(true);
    expect(aiRes.data.kind).toBe("propose_action");
    expect(aiRes.data.action.recurringId).toBe(netflix.recurring.id);

    const usageRow = await db.queryOne<{ feature: string; total_tokens: number; status: string }>(
      "SELECT feature, total_tokens, status FROM ai_usage_logs WHERE feature = 'recurring_assistant' ORDER BY created_at DESC LIMIT 1"
    );
    expect(usageRow?.feature).toBe("recurring_assistant");
    expect(usageRow?.total_tokens).toBe(230);
    expect(usageRow?.status).toBe("success");

    const fallbackRes = await req(app, "/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is my monthly recurring summary?",
        today: "2026-11-15",
        month: "2026-11",
      }),
    });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.data.provider).toBe("heuristic");
    expect(fallbackRes.data.aiConfigured).toBe(true);
    expect(fallbackRes.data.warning).toContain("503");
  });
});
