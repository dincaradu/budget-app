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
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-wallet-assistant-test-"));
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

async function seedCardsAndWallet(app: ReturnType<typeof createApp>) {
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
        initialBalanceRon: 1000,
      }),
    })
  ).data;

  const revolut = (
    await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Card Online Revolut",
        cardType: "debit",
        bankName: "Revolut",
        last4: "3344",
        currency: "RON",
        initialBalanceRon: 200,
      }),
    })
  ).data;

  await req(app, "/api/wallet/balances/RON", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initialBalance: 62, notes: "Pocket cash" }),
  });

  return { ing, revolut };
}

describe("Cards & Wallet Assistant API", () => {
  test("answers balance questions via Gemini and records ai_usage_logs", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const mockFetch: typeof fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: "answer",
                      reply: "Your total liquidity is 1,262.00 RON (1,200.00 RON on cards and 62.00 RON in cash).",
                      action: null,
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 120,
            candidatesTokenCount: 30,
            totalTokenCount: 150,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const { db, app } = await makeTestApp(mockFetch);
    await seedCardsAndWallet(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
        geminiModel: "gemini-2.5-flash",
      }),
    });

    const res = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is my total liquidity?",
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("answer");
    expect(res.data.provider).toBe("gemini");
    expect(res.data.aiConfigured).toBe(true);
    expect(res.data.action).toBeNull();
    expect(res.data.reply).toContain("1,262.00 RON");
    expect(capturedBody).not.toBeNull();

    const usageRow = await db.queryOne<{
      provider: string;
      feature: string;
      total_tokens: number;
      status: string;
    }>("SELECT provider, feature, total_tokens, status FROM ai_usage_logs ORDER BY created_at DESC LIMIT 1");
    expect(usageRow).toEqual({
      provider: "gemini",
      feature: "wallet_assistant",
      total_tokens: 150,
      status: "success",
    });
  });

  test("proposes validated card_transfer for 54.5 RON and executing updates both card balances", async () => {
    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: "propose_action",
                      reply: "Ready to transfer 54.50 RON from ING Debit to Card Online Revolut.",
                      action: {
                        type: "card_transfer",
                        fromCardId: "ING",
                        toCardId: "Revolut",
                        amountRon: 54.5,
                        feeRon: 0,
                        date: "2026-11-29",
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const { app } = await makeTestApp(mockFetch);
    const { ing, revolut } = await seedCardsAndWallet(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
      }),
    });

    const res = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "transfer 54.5 lei from ING to Revolut",
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("propose_action");
    expect(res.data.action.type).toBe("card_transfer");
    expect(res.data.action.fromCardId).toBe(ing.id);
    expect(res.data.action.toCardId).toBe(revolut.id);
    expect(res.data.action.amountRon).toBe(54.5);
    expect(res.data.action.impacts).toEqual([
      {
        label: "ING Debit",
        color: ing.color,
        currency: "RON",
        before: 1000,
        after: 945.5,
        delta: -54.5,
      },
      {
        label: "Card Online Revolut",
        color: revolut.color,
        currency: "RON",
        before: 200,
        after: 254.5,
        delta: 54.5,
      },
    ]);

    const execRes = await req(app, "/api/card-transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fromCardId: res.data.action.fromCardId,
        toCardId: res.data.action.toCardId,
        date: res.data.action.date,
        amountRon: res.data.action.amountRon,
        feeRon: res.data.action.feeRon,
        description: res.data.action.description,
      }),
    });
    expect(execRes.status).toBe(200);
    expect(execRes.data.fromCard.current_balance_ron).toBe(945.5);
    expect(execRes.data.toCard.current_balance_ron).toBe(254.5);
  });

  test("proposes validated cash_withdrawal for 30 RON and executing updates card and wallet balances", async () => {
    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: "propose_action",
                      reply: "Ready to withdraw 30.00 RON cash from ING Debit.",
                      action: {
                        type: "cash_withdrawal",
                        fromCardId: "1122",
                        fromCurrency: "RON",
                        toCurrency: "RON",
                        toAmount: 30,
                        feeRon: 0,
                        date: "2026-11-29",
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const { app } = await makeTestApp(mockFetch);
    const { ing } = await seedCardsAndWallet(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
      }),
    });

    const res = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "withdraw 30 lei in cash from 1122",
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("propose_action");
    expect(res.data.action.type).toBe("cash_withdrawal");
    expect(res.data.action.fromCardId).toBe(ing.id);
    expect(res.data.action.fromAmount).toBe(30);
    expect(res.data.action.toAmount).toBe(30);
    expect(res.data.action.impacts).toEqual([
      {
        label: "ING Debit",
        color: ing.color,
        currency: "RON",
        before: 1000,
        after: 970,
        delta: -30,
      },
      {
        label: "RON Cash Wallet",
        color: "#10b981",
        currency: "RON",
        before: 62,
        after: 92,
        delta: 30,
      },
    ]);

    const execRes = await req(app, "/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: res.data.action.date,
        fromSourceType: "card",
        fromCardId: res.data.action.fromCardId,
        fromCurrency: res.data.action.fromCurrency,
        fromAmount: res.data.action.fromAmount,
        toSourceType: "wallet",
        toCurrency: res.data.action.toCurrency,
        toAmount: res.data.action.toAmount,
        feeRon: res.data.action.feeRon,
        description: res.data.action.description,
      }),
    });
    expect(execRes.status).toBe(200);
    const ronHolding = execRes.data.wallet.holdings.find(
      (h: { currency: string }) => h.currency === "RON"
    );
    expect(ronHolding.current_balance).toBe(92);

    const cards = (await req(app, "/api/cards")).data;
    const updatedIng = cards.find((c: { id: string }) => c.id === ing.id);
    expect(updatedIng.current_balance_ron).toBe(970);
  });

  test("resolves FX conversion automatically for cross-currency cash withdrawal", async () => {
    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: "propose_action",
                      reply: "Withdrawing 50 EUR cash from ING Debit.",
                      action: {
                        type: "cash_withdrawal",
                        fromCardId: "ING Debit",
                        fromCurrency: "RON",
                        fromAmount: null,
                        toCurrency: "EUR",
                        toAmount: 50,
                        date: "2026-11-29",
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const { app } = await makeTestApp(mockFetch);
    await seedCardsAndWallet(app);
    await req(app, "/api/fx-rates/EUR", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rateToRon: 5.0 }),
    });
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
      }),
    });

    const res = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "withdraw 50 EUR cash from ING Debit",
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("propose_action");
    expect(res.data.action.fromCurrency).toBe("RON");
    expect(res.data.action.fromAmount).toBe(250);
    expect(res.data.action.toCurrency).toBe("EUR");
    expect(res.data.action.toAmount).toBe(50);
    expect(res.data.action.impacts[0].delta).toBe(-250);
    expect(res.data.action.impacts[1].after).toBe(50);
  });

  test("returns clarify with quickReplies for ambiguous card match or same-card transfer", async () => {
    let callIdx = 0;
    const mockFetch: typeof fetch = (async () => {
      callIdx += 1;
      const action =
        callIdx === 1
          ? {
              type: "cash_withdrawal",
              fromCardId: "Visa",
              toCurrency: "RON",
              toAmount: 30,
              date: "2026-11-29",
            }
          : {
              type: "card_transfer",
              fromCardId: "Visa Personal",
              toCardId: "Visa Personal",
              amountRon: 50,
              date: "2026-11-29",
            };

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: "propose_action",
                      reply: "Proposed",
                      action,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const { app } = await makeTestApp(mockFetch);
    await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Visa Personal", cardType: "debit", initialBalanceRon: 500 }),
    });
    await req(app, "/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Visa Business", cardType: "debit", initialBalanceRon: 800 }),
    });
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
      }),
    });

    const ambiguousRes = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "withdraw 30 lei from Visa", today: "2026-11-29" }),
    });
    expect(ambiguousRes.status).toBe(200);
    expect(ambiguousRes.data.kind).toBe("clarify");
    expect(ambiguousRes.data.action).toBeNull();
    expect(ambiguousRes.data.quickReplies).toEqual(["Visa Business", "Visa Personal"]);

    const sameCardRes = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "transfer 50 from Visa Personal to Visa Personal", today: "2026-11-29" }),
    });
    expect(sameCardRes.status).toBe(200);
    expect(sameCardRes.data.kind).toBe("clarify");
    expect(sameCardRes.data.action).toBeNull();
    expect(sameCardRes.data.quickReplies).toEqual(["Visa Business"]);
  });

  test("forwards multi-turn history and works with OpenAI provider", async () => {
    let seenMessages: Array<{ role: string; content: string }> = [];
    const mockFetch: typeof fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      seenMessages = body.messages ?? [];
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  kind: "propose_action",
                  reply: "Transferring 54.50 RON from ING Debit to Card Online Revolut.",
                  action: {
                    type: "card_transfer",
                    fromCardId: "ING Debit",
                    toCardId: "Card Online Revolut",
                    amountRon: 54.5,
                    date: "2026-11-29",
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 40, total_tokens: 130 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const { app } = await makeTestApp(mockFetch);
    await seedCardsAndWallet(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "openai",
        openaiApiKey: "sk-test-openai",
        openaiModel: "gpt-4o-mini",
      }),
    });

    const res = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Card Online Revolut",
        history: [
          { role: "user", content: "transfer 54.5 lei from ING Debit" },
          { role: "assistant", content: "Which destination card should I use?" },
        ],
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.provider).toBe("openai");
    expect(res.data.kind).toBe("propose_action");
    expect(res.data.action.amountRon).toBe(54.5);
    expect(seenMessages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });

  test("heuristic fallback handles Q&A, Romanian/English transfers, and cash withdrawals with clarification", async () => {
    const { app } = await makeTestApp();
    const { ing, revolut } = await seedCardsAndWallet(app);

    const qaRes = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What is my total liquidity?", today: "2026-11-29" }),
    });
    expect(qaRes.status).toBe(200);
    expect(qaRes.data.provider).toBe("heuristic");
    expect(qaRes.data.aiConfigured).toBe(false);
    expect(qaRes.data.kind).toBe("answer");
    expect(qaRes.data.reply).toContain("1262.00 RON");

    const roTransferRes = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "muta 54.5 lei de pe ING pe Revolut",
        today: "2026-11-29",
      }),
    });
    expect(roTransferRes.status).toBe(200);
    expect(roTransferRes.data.kind).toBe("propose_action");
    expect(roTransferRes.data.action.type).toBe("card_transfer");
    expect(roTransferRes.data.action.fromCardId).toBe(ing.id);
    expect(roTransferRes.data.action.toCardId).toBe(revolut.id);
    expect(roTransferRes.data.action.amountRon).toBe(54.5);

    const clarifyWithdrawRes = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "withdraw 30 lei in cash",
        today: "2026-11-29",
      }),
    });
    expect(clarifyWithdrawRes.status).toBe(200);
    expect(clarifyWithdrawRes.data.kind).toBe("clarify");
    expect(clarifyWithdrawRes.data.action).toBeNull();
    expect(clarifyWithdrawRes.data.quickReplies).toContain("ING Debit");

    const followUpWithdrawRes = await req(app, "/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "ING Debit",
        history: [
          { role: "user", content: "withdraw 30 lei in cash" },
          { role: "assistant", content: clarifyWithdrawRes.data.reply },
        ],
        today: "2026-11-29",
      }),
    });
    expect(followUpWithdrawRes.status).toBe(200);
    expect(followUpWithdrawRes.data.kind).toBe("propose_action");
    expect(followUpWithdrawRes.data.action.type).toBe("cash_withdrawal");
    expect(followUpWithdrawRes.data.action.fromCardId).toBe(ing.id);
    expect(followUpWithdrawRes.data.action.toAmount).toBe(30);
  });
});
