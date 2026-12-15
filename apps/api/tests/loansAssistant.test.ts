import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { createDatabase, type DbClient } from "../src/db";
import { recalculateForPrepayment } from "../src/services/loans";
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
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-loans-assistant-test-"));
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

async function seedLoansAndCards(app: ReturnType<typeof createApp>) {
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
        initialBalanceRon: 15000,
      }),
    })
  ).data;

  const mortgage = (
    await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Home Mortgage",
        lender: "BCR",
        loanType: "mortgage",
        scheduleMode: "generated",
        principal: 100000,
        currency: "RON",
        annualInterestRate: 6,
        termMonths: 24,
        startDate: "2026-11-01",
        dueDay: 15,
        defaultCardId: ing.id,
        canBePostponed: true,
      }),
    })
  ).data;

  const customShopping = (
    await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Retail Laptop",
        lender: "Oney",
        loanType: "shopping",
        scheduleMode: "custom",
        principal: 2400,
        currency: "RON",
        startDate: "2026-11-01",
        dueDay: 20,
        canBePostponed: true,
        customInstallments: [
          {
            scheduledDueDate: "2026-11-20",
            principalAmount: 800,
            interestAmount: 0,
            feeAmount: 0,
          },
          {
            scheduledDueDate: "2026-12-20",
            principalAmount: 800,
            interestAmount: 0,
            feeAmount: 0,
          },
          {
            scheduledDueDate: "2027-01-20",
            principalAmount: 800,
            interestAmount: 0,
            feeAmount: 0,
          },
        ],
      }),
    })
  ).data;

  return { ing, mortgage, customShopping };
}

describe("Loans Assistant API", () => {
  test("answers loan questions via Gemini and records ai_usage_logs with feature loans_assistant", async () => {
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
                      reply: "Your total remaining loan debt is 102,400.00 RON across 2 active loans.",
                      action: null,
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 210,
            candidatesTokenCount: 45,
            totalTokenCount: 255,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const { db, app } = await makeTestApp(mockFetch);
    await seedLoansAndCards(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
        geminiModel: "gemini-2.5-flash",
      }),
    });

    const res = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is my total remaining debt?",
        today: "2026-11-29",
        month: "2026-11",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("answer");
    expect(res.data.provider).toBe("gemini");
    expect(res.data.aiConfigured).toBe(true);
    expect(res.data.action).toBeNull();
    expect(res.data.reply).toContain("102,400.00 RON");
    expect(capturedBody).not.toBeNull();

    const usageRow = await db.queryOne<{
      provider: string;
      feature: string;
      total_tokens: number;
      status: string;
    }>("SELECT provider, feature, total_tokens, status FROM ai_usage_logs ORDER BY created_at DESC LIMIT 1");
    expect(usageRow).toEqual({
      provider: "gemini",
      feature: "loans_assistant",
      total_tokens: 255,
      status: "success",
    });
  });

  test("proposes validated pay_installment and executing updates loan principal and card balance", async () => {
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
                      reply: "Ready to mark installment #1 of Home Mortgage as paid via ING Debit.",
                      action: {
                        type: "pay_installment",
                        loanId: "Home Mortgage",
                        installmentNumber: 1,
                        paidDate: "2026-11-29",
                        cardId: "ING",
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
    const { ing, mortgage } = await seedLoansAndCards(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
      }),
    });

    const firstInst = mortgage.installments[0];
    const res = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Pay installment #1 on Home Mortgage with ING",
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("propose_action");
    expect(res.data.action.type).toBe("pay_installment");
    expect(res.data.action.loanId).toBe(mortgage.loan.id);
    expect(res.data.action.installmentId).toBe(firstInst.id);
    expect(res.data.action.cardId).toBe(ing.id);
    expect(res.data.action.impacts.length).toBe(2);
    expect(res.data.action.impacts[0].after).toBeCloseTo(
      100000 - firstInst.principal_amount,
      2
    );
    expect(res.data.action.impacts[1].after).toBeCloseTo(
      15000 - firstInst.total_amount,
      2
    );

    const execRes = await req(
      app,
      `/api/loans/${mortgage.loan.id}/installments/${firstInst.id}/pay`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paidDate: res.data.action.paidDate,
          cardId: res.data.action.cardId,
          commissionRon: res.data.action.commissionRon,
        }),
      }
    );
    expect(execRes.status).toBe(200);
    expect(execRes.data.loan.paid_installments_count).toBe(1);
    expect(execRes.data.loan.remaining_principal).toBeCloseTo(
      100000 - firstInst.principal_amount,
      2
    );

    const cards = (await req(app, "/api/cards")).data;
    const updatedIng = cards.find((c: { id: string }) => c.id === ing.id);
    expect(updatedIng.current_balance_ron).toBeCloseTo(
      15000 - firstInst.total_amount,
      2
    );
  });

  test("proposes validated prepay_loan with exact recalculation and cross-currency RON->EUR conversion", async () => {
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
                      reply: "Prepared advance repayment of 10,000 RON (2,000 EUR) on Euro Auto.",
                      action: {
                        type: "prepay_loan",
                        loanId: "Euro Auto",
                        amount: 10000,
                        amountCurrency: "RON",
                        strategy: "reduce_term",
                        paymentDate: "2026-11-29",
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
    await req(app, "/api/fx-rates/EUR", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rateToRon: 5.0 }),
    });
    const eurLoan = (
      await req(app, "/api/loans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Euro Auto",
          lender: "UniCredit",
          loanType: "auto",
          scheduleMode: "generated",
          principal: 10000,
          currency: "EUR",
          annualInterestRate: 6,
          termMonths: 24,
          startDate: "2026-11-01",
          dueDay: 10,
        }),
      })
    ).data;

    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "gemini",
        geminiApiKey: "test-gemini-key",
      }),
    });

    const expectedCalc = recalculateForPrepayment({
      scheduleMode: "generated",
      installments: eurLoan.installments.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        installmentNumber: Number(r.installment_number),
        scheduledDueDate: String(r.scheduled_due_date),
        delayedDueDate: r.delayed_due_date ? String(r.delayed_due_date) : null,
        effectiveDueDate: String(r.effective_due_date),
        principalAmount: Number(r.principal_amount),
        interestAmount: Number(r.interest_amount),
        feeAmount: Number(r.fee_amount),
        totalAmount: Number(r.total_amount),
        remainingBalance: Number(r.remaining_balance),
        aprApplied: Number(r.apr_applied),
        status: r.status as "scheduled" | "delayed" | "paid",
        paidDate: r.paid_date ? String(r.paid_date) : null,
        transactionId: r.transaction_id ? String(r.transaction_id) : null,
        notes: String(r.notes ?? ""),
      })),
      prepaymentAmount: 2000,
      strategy: "reduce_term",
      startDate: "2026-11-01",
      dueDay: 10,
      currentApr: 6,
    });

    const res = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "prepay 10000 RON on Euro Auto",
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("propose_action");
    expect(res.data.action.type).toBe("prepay_loan");
    expect(res.data.action.amount).toBe(2000);
    expect(res.data.action.currency).toBe("EUR");
    expect(res.data.action.monthsSaved).toBe(expectedCalc.monthsSaved);
    expect(res.data.action.interestSaved).toBe(expectedCalc.interestSaved);
    expect(res.data.action.impacts[0].after).toBe(expectedCalc.newRemainingPrincipal);

    const execRes = await req(app, `/api/loans/${eurLoan.loan.id}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: res.data.action.amount,
        feeAmount: res.data.action.feeAmount,
        paymentDate: res.data.action.paymentDate,
        strategy: res.data.action.strategy,
      }),
    });
    expect(execRes.status).toBe(200);
    expect(execRes.data.loan.remaining_principal).toBe(expectedCalc.newRemainingPrincipal);
  });

  test("proposes delay_installment and change_apr, and clarifies/rejects change_apr on custom loan", async () => {
    let callIdx = 0;
    const mockFetch: typeof fetch = (async () => {
      callIdx += 1;
      const action =
        callIdx === 1
          ? {
              type: "delay_installment",
              loanId: "Home Mortgage",
              installmentNumber: 1,
              delayedDueDate: "2026-11-28",
            }
          : callIdx === 2
            ? {
                type: "change_apr",
                loanId: "Home Mortgage",
                newApr: 5.5,
              }
            : callIdx === 3
              ? {
                  type: "change_apr",
                  loanId: "Retail Laptop",
                  newApr: 4.5,
                }
              : callIdx === 4
                ? {
                    type: "delay_installment",
                    loanId: "Home Mortgage",
                    installmentNumber: 1,
                    delayedDueDate: "2026-11-28",
                  }
                : {
                    type: "delay_installment",
                    loanId: "Home Mortgage",
                    installmentNumber: 1,
                    delayedDueDate: "2026-11-25",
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
                      reply: "Prepared action.",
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
    const { mortgage, customShopping } = await seedLoansAndCards(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aiProvider: "gemini", geminiApiKey: "test-gemini-key" }),
    });

    const delayRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "delay Home Mortgage #1 to 2026-11-28", today: "2026-11-29" }),
    });
    expect(delayRes.status).toBe(200);
    expect(delayRes.data.kind).toBe("propose_action");
    expect(delayRes.data.action.type).toBe("delay_installment");
    expect(delayRes.data.action.delayedDueDate).toBe("2026-11-28");
    expect(delayRes.data.action.installmentId).toBe(mortgage.installments[0].id);

    const aprRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "change APR on Home Mortgage to 5.5%", today: "2026-11-29" }),
    });
    expect(aprRes.status).toBe(200);
    expect(aprRes.data.kind).toBe("propose_action");
    expect(aprRes.data.action.type).toBe("change_apr");
    expect(aprRes.data.action.previousApr).toBe(6);
    expect(aprRes.data.action.newApr).toBe(5.5);

    const customAprRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `change APR on ${customShopping.loan.name} to 4.5%`,
        today: "2026-11-29",
      }),
    });
    expect(customAprRes.status).toBe(200);
    expect(customAprRes.data.kind).toBe("clarify");
    expect(customAprRes.data.action).toBeNull();
    expect(customAprRes.data.reply).toContain("custom");

    // Non-postponable loan or exceeding max_postpone_days returns clarify with action=null
    await req(app, `/api/loans/${mortgage.loan.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canBePostponed: false }),
    });
    const nonPostponableDelay = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "delay Home Mortgage #1 to 2026-11-28", today: "2026-11-29" }),
    });
    expect(nonPostponableDelay.status).toBe(200);
    expect(nonPostponableDelay.data.kind).toBe("clarify");
    expect(nonPostponableDelay.data.action).toBeNull();

    await req(app, `/api/loans/${mortgage.loan.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canBePostponed: true, maxPostponeDays: 5 }),
    });
    const exceedMaxDelay = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "delay Home Mortgage #1 to 2026-11-25", today: "2026-11-29" }),
    });
    expect(exceedMaxDelay.status).toBe(200);
    expect(exceedMaxDelay.data.kind).toBe("clarify");
    expect(exceedMaxDelay.data.action).toBeNull();
    expect(exceedMaxDelay.data.reply).toContain("5 days");
  });

  test("defaults to selectedLoanId when loan name is omitted and returns clarify on ambiguous match", async () => {
    let callIdx = 0;
    const mockFetch: typeof fetch = (async () => {
      callIdx += 1;
      const action =
        callIdx === 1
          ? {
              type: "pay_installment",
              paidDate: "2026-11-29",
            }
          : {
              type: "pay_installment",
              loanId: "Visa",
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
                      reply: "Prepared.",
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
    const loanA = (
      await req(app, "/api/loans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Visa Loan A",
          principal: 5000,
          annualInterestRate: 5,
          termMonths: 12,
          startDate: "2026-11-01",
          dueDay: 10,
        }),
      })
    ).data;
    await req(app, "/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Visa Loan B",
        principal: 8000,
        annualInterestRate: 5,
        termMonths: 12,
        startDate: "2026-11-01",
        dueDay: 10,
      }),
    });
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aiProvider: "gemini", geminiApiKey: "test-gemini-key" }),
    });

    const scopedRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "pay next installment",
        selectedLoanId: loanA.loan.id,
        today: "2026-11-29",
      }),
    });
    expect(scopedRes.status).toBe(200);
    expect(scopedRes.data.kind).toBe("propose_action");
    expect(scopedRes.data.action.loanId).toBe(loanA.loan.id);

    const ambRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "pay next installment on Visa",
        today: "2026-11-29",
      }),
    });
    expect(ambRes.status).toBe(200);
    expect(ambRes.data.kind).toBe("clarify");
    expect(ambRes.data.action).toBeNull();
    expect(ambRes.data.quickReplies).toHaveLength(2);
    expect(ambRes.data.quickReplies).toContain("Visa Loan A");
    expect(ambRes.data.quickReplies).toContain("Visa Loan B");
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
                  reply: "Paying installment #1 on Home Mortgage.",
                  action: {
                    type: "pay_installment",
                    loanId: "Home Mortgage",
                    installmentNumber: 1,
                    paidDate: "2026-11-29",
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 110, completion_tokens: 35, total_tokens: 145 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const { app } = await makeTestApp(mockFetch);
    const { mortgage } = await seedLoansAndCards(app);
    await req(app, "/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiProvider: "openai",
        openaiApiKey: "sk-test-openai",
        openaiModel: "gpt-4o-mini",
      }),
    });

    const res = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Home Mortgage",
        history: [
          { role: "user", content: "pay next installment" },
          { role: "assistant", content: "Which loan would you like to apply this to?" },
        ],
        today: "2026-11-29",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.data.provider).toBe("openai");
    expect(res.data.kind).toBe("propose_action");
    expect(res.data.action.loanId).toBe(mortgage.loan.id);
    expect(seenMessages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });

  test("heuristic fallback handles Q&A, prepayment simulation, Romanian/English commands, clarification, and scope guard", async () => {
    const { app } = await makeTestApp();
    const { mortgage, customShopping } = await seedLoansAndCards(app);

    // 1. Q&A summary
    const qaRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is my total remaining debt?",
        today: "2026-11-29",
        month: "2026-11",
      }),
    });
    expect(qaRes.status).toBe(200);
    expect(qaRes.data.provider).toBe("heuristic");
    expect(qaRes.data.aiConfigured).toBe(false);
    expect(qaRes.data.kind).toBe("answer");
    expect(qaRes.data.reply).toContain("102400.00 RON");

    // 2. What-if prepayment simulation (both strategies)
    const simRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "simulate prepaying 20000 RON on Home Mortgage",
        today: "2026-11-29",
      }),
    });
    expect(simRes.status).toBe(200);
    expect(simRes.data.kind).toBe("answer");
    expect(simRes.data.reply).toContain("Reduce Term");
    expect(simRes.data.reply).toContain("Lower Installment");

    // 3. Clarification + multi-turn follow-up
    const clarifyPay = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "pay next installment", today: "2026-11-29" }),
    });
    expect(clarifyPay.status).toBe(200);
    expect(clarifyPay.data.kind).toBe("clarify");
    expect(clarifyPay.data.quickReplies).toContain("Home Mortgage");

    const followUpPay = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Home Mortgage",
        history: [
          { role: "user", content: "pay next installment" },
          { role: "assistant", content: clarifyPay.data.reply },
        ],
        today: "2026-11-29",
      }),
    });
    expect(followUpPay.status).toBe(200);
    expect(followUpPay.data.kind).toBe("propose_action");
    expect(followUpPay.data.action.type).toBe("pay_installment");
    expect(followUpPay.data.action.loanId).toBe(mortgage.loan.id);

    // 4. Romanian delay command
    const roDelay = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "amana rata #1 la Retail Laptop pe 2026-12-05",
        today: "2026-11-29",
      }),
    });
    expect(roDelay.status).toBe(200);
    expect(roDelay.data.kind).toBe("propose_action");
    expect(roDelay.data.action.type).toBe("delay_installment");
    expect(roDelay.data.action.loanId).toBe(customShopping.loan.id);
    expect(roDelay.data.action.delayedDueDate).toBe("2026-12-05");

    // 5. Romanian prepayment command
    const roPrepay = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "ramburseaza 10000 lei la Home Mortgage",
        today: "2026-11-29",
      }),
    });
    expect(roPrepay.status).toBe(200);
    expect(roPrepay.data.kind).toBe("propose_action");
    expect(roPrepay.data.action.type).toBe("prepay_loan");
    expect(roPrepay.data.action.amount).toBe(10000);

    // 5b. Storno commands (English & Romanian) -> kind: "storno", no card impact
    const enStorno = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "storno 200 RON on Retail Laptop for next installments",
        today: "2026-11-29",
      }),
    });
    expect(enStorno.status).toBe(200);
    expect(enStorno.data.kind).toBe("propose_action");
    expect(enStorno.data.action.type).toBe("prepay_loan");
    expect(enStorno.data.action.kind).toBe("storno");
    expect(enStorno.data.action.strategy).toBe("reduce_next_installments");
    expect(enStorno.data.action.amount).toBe(200);
    expect(enStorno.data.action.cardId).toBeNull();
    expect(
      enStorno.data.action.impacts.some((imp: { unit: string }) => imp.unit === "RON" && imp.label === "Main Debit")
    ).toBe(false);

    const roStorno = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "storno 250 lei la Retail Laptop",
        today: "2026-11-29",
      }),
    });
    expect(roStorno.status).toBe(200);
    expect(roStorno.data.kind).toBe("propose_action");
    expect(roStorno.data.action.type).toBe("prepay_loan");
    expect(roStorno.data.action.kind).toBe("storno");
    expect(roStorno.data.action.amount).toBe(250);
    expect(roStorno.data.action.cardId).toBeNull();

    // 6. APR update command
    const aprCmd = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "change APR on Home Mortgage to 5.25%",
        today: "2026-11-29",
      }),
    });
    expect(aprCmd.status).toBe(200);
    expect(aprCmd.data.kind).toBe("propose_action");
    expect(aprCmd.data.action.type).toBe("change_apr");
    expect(aprCmd.data.action.newApr).toBe(5.25);

    // 7. Out-of-scope guard
    const oosRes = await req(app, "/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "withdraw cash 100 lei from ING ATM",
        today: "2026-11-29",
      }),
    });
    expect(oosRes.status).toBe(200);
    expect(oosRes.data.kind).toBe("answer");
    expect(oosRes.data.action).toBeNull();
    expect(oosRes.data.reply).toContain("Loans");
  });
});
