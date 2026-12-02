import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { createDatabase, type DbClient } from "../src/db";
import { extractSessionCookie } from "./testAuth";

const openDbs: DbClient[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    if (db) {
      await db.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function makeAuthTestApp() {
  const dir = mkdtempSync(join(tmpdir(), "budget-auth-test-"));
  tempDirs.push(dir);
  const db = await createDatabase(":memory:");
  openDbs.push(db);
  const app = createApp(db, {
    uploadsDir: join(dir, "uploads"),
    statementsDir: join(dir, "statements"),
  });
  return { app, db, dir };
}

async function callJson<T = any>(
  app: ReturnType<typeof createApp>,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
): Promise<{ status: number; data: T; headers: Headers }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      body = options.body;
    } else {
      if (!headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
      body = JSON.stringify(options.body);
    }
  }
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body,
    })
  );
  const text = await res.text();
  let data: T;
  try {
    data = (text ? JSON.parse(text) : null) as T;
  } catch {
    data = text as unknown as T;
  }
  return { status: res.status, data, headers: res.headers };
}

describe("Authentication, Authorization & Multi-Budget Isolation", () => {
  test("blocks protected endpoints with 401 while keeping /api/health and /api/auth/status public", async () => {
    const { app } = await makeAuthTestApp();

    const health = await callJson(app, "/api/health");
    expect(health.status).toBe(200);
    expect(health.data.ok).toBe(true);

    const status = await callJson(app, "/api/auth/status");
    expect(status.status).toBe(200);
    expect(status.data).toEqual({
      initialized: false,
      authenticated: false,
      user: null,
      activeBudget: null,
      budgets: [],
    });

    const protectedPaths = [
      "/api/transactions",
      "/api/categories",
      "/api/cards",
      "/api/loans",
      "/api/recurring-expenses",
      "/api/receipts",
      "/api/bank/imports",
      "/api/wallet",
      "/api/reports/overview",
      "/api/settings",
      "/api/budgets",
      "/api/admin/users",
    ];
    for (const path of protectedPaths) {
      const res = await callJson(app, path);
      expect(res.status).toBe(401);
    }
  });

  test("first-run setup claims pre-auth legacy data and rejects duplicate setup with 409", async () => {
    const { app, db } = await makeAuthTestApp();
    const now = "2026-11-01T10:00:00.000Z";

    // Simulate a legacy database upgraded before initial user setup
    await db.execute(
      `INSERT INTO categories (id, name, type, color, monthly_limit_ron, created_at)
       VALUES ('cat_legacy_custom', 'Legacy Custom', 'expense', '#112233', 500, $1)`,
      [now]
    );
    await db.execute(
      `INSERT INTO cards (id, name, card_type, bank_name, last4, currency, initial_balance_ron, credit_limit_ron, color, created_at, updated_at)
       VALUES ('card_legacy_1', 'Legacy Debit', 'debit', 'ING', '1234', 'RON', 1000, NULL, '#0ea5e9', $1, $2)`,
      [now, now]
    );
    await db.execute(
      `INSERT INTO transactions (
        id, type, date, description, merchant, category_id, card_id,
        original_amount, original_currency, amount_ron, exchange_rate,
        exchange_rate_source, exchange_rate_date, commission_ron, total_ron,
        source, reconciliation_status, notes, created_at, updated_at
      ) VALUES (
        'tx_legacy_1', 'expense', '2026-11-05', 'Legacy Expense', 'Shop', 'cat_legacy_custom', 'card_legacy_1',
        125, 'RON', 125, 1, 'ron', NULL, 0, 125, 'manual', 'unmatched', '', $1, $2
      )`,
      [now, now]
    );
    await db.execute(
      `INSERT INTO wallet_balances (budget_id, currency, initial_balance, notes, updated_at)
       VALUES ('', 'RON', 450, 'Legacy wallet', $1)`,
      [now]
    );
    await db.execute(
      `INSERT INTO loans (
        id, name, lender, loan_type, schedule_mode, principal, currency,
        annual_interest_rate, term_months, start_date, due_day,
        default_card_id, default_category_id, color, notes, created_at, updated_at
      ) VALUES (
        'loan_legacy_1', 'Legacy Auto Loan', 'BCR', 'auto', 'generated', 12000, 'RON',
        5.5, 12, '2026-11-01', 15, 'card_legacy_1', 'cat_legacy_custom', '#e11d48', '', $1, $2
      )`,
      [now, now]
    );
    await db.execute(
      `INSERT INTO recurring_expenses (
        id, name, type, merchant, expense_type, amount, currency, frequency, billing_day,
        start_date, is_active, default_category_id, default_card_id, color, notes, created_at, updated_at
      ) VALUES (
        'rec_legacy_1', 'Legacy Internet', 'expense', 'Digi', 'utility', 50, 'RON', 'monthly', 10,
        '2026-11-01', 1, 'cat_legacy_custom', 'card_legacy_1', '#6366f1', '', $1, $2
      )`,
      [now, now]
    );

    const setupRes = await app.handle(
      new Request("http://localhost/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Admin Owner",
          email: "owner@example.com",
          password: "StrongPassword123!",
          budgetName: "Household RON",
        }),
      })
    );
    expect(setupRes.status).toBe(200);
    const cookie = extractSessionCookie(setupRes);
    const setupJson = await setupRes.json();
    expect(setupJson.user.isAdmin).toBe(true);
    expect(setupJson.activeBudget.name).toBe("Household RON");
    expect(setupJson.activeBudget.role).toBe("owner");

    // Verify all legacy records are visible under the claimed initial budget
    const [txs, cards, wallet, loans, recurring, cats] = await Promise.all([
      callJson(app, "/api/transactions?month=2026-11", { cookie }),
      callJson(app, "/api/cards", { cookie }),
      callJson(app, "/api/wallet", { cookie }),
      callJson(app, "/api/loans", { cookie }),
      callJson(app, "/api/recurring-expenses", { cookie }),
      callJson(app, "/api/categories", { cookie }),
    ]);

    expect(txs.data.some((t: { id: string }) => t.id === "tx_legacy_1")).toBe(true);
    expect(cards.data.some((c: { id: string }) => c.id === "card_legacy_1")).toBe(true);
    expect(
      wallet.data.holdings.find((h: { currency: string }) => h.currency === "RON")?.initial_balance
    ).toBe(450);
    expect(loans.data.some((l: { id: string }) => l.id === "loan_legacy_1")).toBe(true);
    expect(recurring.data.some((r: { id: string }) => r.id === "rec_legacy_1")).toBe(true);
    expect(cats.data.some((c: { id: string }) => c.id === "cat_legacy_custom")).toBe(true);

    // Duplicate setup fails cleanly
    const secondSetup = await callJson(app, "/api/auth/setup", {
      body: {
        name: "Another",
        email: "another@example.com",
        password: "StrongPassword123!",
      },
    });
    expect(secondSetup.status).toBe(409);
  });

  test("handles login, rate limiting, logout, profile edit, session revocation, and password change", async () => {
    const { app } = await makeAuthTestApp();

    const setupRes = await app.handle(
      new Request("http://localhost/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Radu",
          email: "radu@example.com",
          password: "InitialPassword123!",
        }),
      })
    );
    expect(setupRes.status).toBe(200);
    const setupCookie = extractSessionCookie(setupRes);

    // Bad password returns 401; after 10 failures from same IP+email, 11th returns 429
    for (let i = 0; i < 10; i++) {
      const bad = await callJson(app, "/api/auth/login", {
        headers: { "x-forwarded-for": "203.0.113.10" },
        body: { email: "radu@example.com", password: "WrongPassword!" },
      });
      expect(bad.status).toBe(401);
    }
    const throttled = await callJson(app, "/api/auth/login", {
      headers: { "x-forwarded-for": "203.0.113.10" },
      body: { email: "radu@example.com", password: "InitialPassword123!" },
    });
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThan(0);

    // Valid login from a distinct client IP succeeds and sets session cookie
    const loginRes1 = await app.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.20",
        },
        body: JSON.stringify({
          email: "radu@example.com",
          password: "InitialPassword123!",
        }),
      })
    );
    expect(loginRes1.status).toBe(200);
    const cookie1 = extractSessionCookie(loginRes1);

    const loginRes2 = await app.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.21",
        },
        body: JSON.stringify({
          email: "radu@example.com",
          password: "InitialPassword123!",
        }),
      })
    );
    expect(loginRes2.status).toBe(200);
    const cookie2 = extractSessionCookie(loginRes2);

    const status = await callJson(app, "/api/auth/status", { cookie: cookie1 });
    expect(status.status).toBe(200);
    expect(status.data.authenticated).toBe(true);
    expect(status.data.user.email).toBe("radu@example.com");

    // Profile edit
    const patchMe = await callJson(app, "/api/auth/me", {
      method: "PATCH",
      cookie: cookie1,
      body: { name: "Radu Updated" },
    });
    expect(patchMe.status).toBe(200);
    expect(patchMe.data.user.name).toBe("Radu Updated");

    // Sessions list shows setupCookie + cookie1 + cookie2
    const sessionsList = await callJson<Array<{ id: string; current: boolean }>>(
      app,
      "/api/auth/sessions",
      { cookie: cookie1 }
    );
    expect(sessionsList.status).toBe(200);
    expect(sessionsList.data.length).toBe(3);

    const nonCurrent = sessionsList.data.find((s) => !s.current)!;
    const revokeOne = await callJson(app, `/api/auth/sessions/${nonCurrent.id}`, {
      method: "DELETE",
      cookie: cookie1,
    });
    expect(revokeOne.status).toBe(200);

    // Revoke others from cookie1 leaves only cookie1 active
    const revokeOthers = await callJson(app, "/api/auth/sessions/revoke-others", {
      cookie: cookie1,
      body: {},
    });
    expect(revokeOthers.status).toBe(200);
    expect((await callJson(app, "/api/auth/me", { cookie: setupCookie })).status).toBe(401);
    expect((await callJson(app, "/api/auth/me", { cookie: cookie2 })).status).toBe(401);

    // Login again to test change-password revoking other sessions
    const loginRes3 = await app.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.22",
        },
        body: JSON.stringify({
          email: "radu@example.com",
          password: "InitialPassword123!",
        }),
      })
    );
    const cookie3 = extractSessionCookie(loginRes3);

    const changePw = await callJson(app, "/api/auth/change-password", {
      cookie: cookie1,
      body: {
        currentPassword: "InitialPassword123!",
        newPassword: "RotatedPassword456!",
      },
    });
    expect(changePw.status).toBe(200);

    // cookie3 was revoked; cookie1 remains valid
    expect((await callJson(app, "/api/auth/me", { cookie: cookie3 })).status).toBe(401);
    expect((await callJson(app, "/api/auth/me", { cookie: cookie1 })).status).toBe(200);

    // Old password fails; new password works; logout destroys session
    const oldPwLogin = await callJson(app, "/api/auth/login", {
      headers: { "x-forwarded-for": "203.0.113.23" },
      body: { email: "radu@example.com", password: "InitialPassword123!" },
    });
    expect(oldPwLogin.status).toBe(401);

    const newPwLogin = await app.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.24",
        },
        body: JSON.stringify({
          email: "radu@example.com",
          password: "RotatedPassword456!",
        }),
      })
    );
    expect(newPwLogin.status).toBe(200);
    const freshCookie = extractSessionCookie(newPwLogin);

    const logoutRes = await callJson(app, "/api/auth/logout", {
      cookie: freshCookie,
      body: {},
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
    expect((await callJson(app, "/api/auth/me", { cookie: freshCookie })).status).toBe(401);
  });

  test("enforces strict multi-budget CRUD and complete cross-budget data & file isolation", async () => {
    const { app } = await makeAuthTestApp();

    const setupRes = await app.handle(
      new Request("http://localhost/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Multi Budget Owner",
          email: "multi@example.com",
          password: "Password12345!",
          budgetName: "Budget A",
        }),
      })
    );
    const cookie = extractSessionCookie(setupRes);
    const setupData = await setupRes.json();
    const budgetAId = setupData.activeBudget.id as string;

    // Cannot delete last remaining budget
    const deleteLast = await callJson(app, `/api/budgets/${budgetAId}`, {
      method: "DELETE",
      cookie,
    });
    expect(deleteLast.status).toBe(400);

    // Populate Budget A across every domain
    const catA = await callJson(app, "/api/categories", {
      cookie,
      body: { name: "Budget A Secret Cat", type: "expense", color: "#ff0000", monthlyLimitRon: 100 },
    });
    expect(catA.status).toBe(200);

    const cardA = await callJson(app, "/api/cards", {
      cookie,
      body: { name: "Card A", cardType: "debit", bankName: "BCR", last4: "9999", initialBalanceRon: 500 },
    });
    expect(cardA.status).toBe(200);

    const txA = await callJson(app, "/api/transactions", {
      cookie,
      body: {
        type: "expense",
        date: "2026-11-10",
        description: "Budget A Purchase",
        categoryId: catA.data.id,
        cardId: cardA.data.id,
        originalAmount: 200,
        originalCurrency: "RON",
      },
    });
    expect(txA.status).toBe(200);

    const walletA = await callJson(app, "/api/wallet/balances/RON", {
      method: "PUT",
      cookie,
      body: { initialBalance: 777 },
    });
    expect(walletA.status).toBe(200);

    const loanA = await callJson(app, "/api/loans", {
      cookie,
      body: {
        name: "Budget A Loan",
        lender: "ING",
        principal: 10000,
        annualInterestRate: 5,
        termMonths: 12,
        startDate: "2026-11-01",
      },
    });
    expect(loanA.status).toBe(200);

    const recA = await callJson(app, "/api/recurring-expenses", {
      cookie,
      body: {
        name: "Budget A Rent",
        type: "expense",
        amount: 1500,
        startDate: "2026-11-01",
        billingDay: 5,
      },
    });
    expect(recA.status).toBe(200);

    const receiptForm = new FormData();
    receiptForm.append(
      "file",
      new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], "secret-a.jpg", {
        type: "image/jpeg",
      })
    );
    receiptForm.append("merchant", "Mega Image A");
    receiptForm.append("date", "2026-11-10");
    receiptForm.append("totalAmount", "42.5");
    const receiptA = await callJson(app, "/api/receipts/upload", {
      cookie,
      body: receiptForm,
    });
    expect(receiptA.status).toBe(200);
    const uploadedFilename = receiptA.data.receipt.image_path as string;

    // Verify receipt file works in Budget A
    const uploadOk = await app.handle(
      new Request(`http://localhost/api/uploads/${uploadedFilename}`, {
        headers: { cookie },
      })
    );
    expect(uploadOk.status).toBe(200);

    const bankA = await callJson(app, "/api/bank/import", {
      cookie,
      body: {
        filename: "bank-a.csv",
        bankName: "ING",
        csvText: "Date;Description;Amount;Currency\n2026-11-10;Store A;-50;RON\n",
      },
    });
    expect(bankA.status).toBe(200);
    const importAId = bankA.data.importId as string;

    // Create Budget B and switch to it
    const createB = await callJson(app, "/api/budgets", {
      cookie,
      body: { name: "Budget B", currency: "RON", switchTo: true },
    });
    expect(createB.status).toBe(200);
    const budgetBId = createB.data.budget.id as string;
    expect(createB.data.activeBudget.id).toBe(budgetBId);

    // Rename Budget B
    const renameB = await callJson(app, `/api/budgets/${budgetBId}`, {
      method: "PATCH",
      cookie,
      body: { name: "Budget B Renamed" },
    });
    expect(renameB.status).toBe(200);
    expect(renameB.data.budget.name).toBe("Budget B Renamed");

    // Verify Budget B sees none of Budget A's records or overview totals
    const [catsB, cardsB, txsB, walletB, loansB, recsB, receiptsB, importsB, entriesB, overviewB] =
      await Promise.all([
        callJson(app, "/api/categories", { cookie }),
        callJson(app, "/api/cards", { cookie }),
        callJson(app, "/api/transactions?month=2026-11", { cookie }),
        callJson(app, "/api/wallet", { cookie }),
        callJson(app, "/api/loans", { cookie }),
        callJson(app, "/api/recurring-expenses", { cookie }),
        callJson(app, "/api/receipts", { cookie }),
        callJson(app, "/api/bank/imports", { cookie }),
        callJson(app, "/api/bank/entries", { cookie }),
        callJson(app, "/api/reports/overview?month=2026-11", { cookie }),
      ]);

    expect(catsB.data.some((c: { id: string }) => c.id === catA.data.id)).toBe(false);
    expect(catsB.data.some((c: { slug?: string }) => c.slug === "cat_groceries")).toBe(true);
    expect(cardsB.data.length).toBe(0);
    expect(txsB.data.length).toBe(0);
    expect(walletB.data.holdings.length).toBe(0);
    expect(loansB.data.length).toBe(0);
    expect(recsB.data.length).toBe(0);
    expect(receiptsB.data.length).toBe(0);
    expect(importsB.data.length).toBe(0);
    expect(entriesB.data.length).toBe(0);
    expect(overviewB.data.summary.expensesRon).toBe(0);

    // Direct cross-budget access by Budget A resource IDs or filename returns 404
    expect((await callJson(app, `/api/uploads/${uploadedFilename}`, { cookie })).status).toBe(404);
    expect(
      (await callJson(app, `/api/transactions/${txA.data.id}`, { method: "PATCH", cookie, body: { description: "Hack" } })).status
    ).toBe(404);
    expect(
      (await callJson(app, `/api/transactions/${txA.data.id}`, { method: "DELETE", cookie })).status
    ).toBe(404);
    expect(
      (await callJson(app, `/api/cards/${cardA.data.id}`, { method: "DELETE", cookie })).status
    ).toBe(404);
    expect((await callJson(app, `/api/loans/${loanA.data.id}`, { cookie })).status).toBe(404);
    expect(
      (await callJson(app, `/api/recurring-expenses/${recA.data.id}`, { cookie })).status
    ).toBe(404);
    expect((await callJson(app, `/api/receipts/${receiptA.data.receipt.id}`, { cookie })).status).toBe(404);
    expect(
      (await callJson(app, `/api/bank/imports/${importAId}/download`, { cookie })).status
    ).toBe(404);

    // X-Budget-Id header overrides active budget without mutating session's activeBudget
    const headerTxs = await callJson(app, "/api/transactions?month=2026-11", {
      cookie,
      headers: { "X-Budget-Id": budgetAId },
    });
    expect(headerTxs.status).toBe(200);
    expect(headerTxs.data.some((t: { id: string }) => t.id === txA.data.id)).toBe(true);

    const statusStillB = await callJson(app, "/api/auth/status", { cookie });
    expect(statusStillB.data.activeBudget.id).toBe(budgetBId);

    // Explicit switch back to Budget A, then delete Budget B
    const switchA = await callJson(app, "/api/budgets/switch", {
      cookie,
      body: { budgetId: budgetAId },
    });
    expect(switchA.status).toBe(200);
    expect(switchA.data.activeBudget.id).toBe(budgetAId);

    const deleteB = await callJson(app, `/api/budgets/${budgetBId}`, {
      method: "DELETE",
      cookie,
    });
    expect(deleteB.status).toBe(200);
    expect(deleteB.data.deleted).toBe(true);
  });

  test("enforces invitations, viewer/editor/owner/admin RBAC, member guards, user deactivation, and CSRF origin", async () => {
    const { app, db } = await makeAuthTestApp();

    const setupRes = await app.handle(
      new Request("http://localhost/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Primary Admin",
          email: "admin@example.com",
          password: "AdminPassword123!",
          budgetName: "Shared Budget",
        }),
      })
    );
    const adminCookie = extractSessionCookie(setupRes);
    const setupData = await setupRes.json();
    const sharedBudgetId = setupData.activeBudget.id as string;

    // Create Viewer, Editor, and Personal invites
    const invViewer = await callJson(app, "/api/admin/invitations", {
      cookie: adminCookie,
      body: {
        email: "viewer@example.com",
        budgetId: sharedBudgetId,
        budgetRole: "viewer",
      },
    });
    expect(invViewer.status).toBe(200);

    const invEditor = await callJson(app, "/api/admin/invitations", {
      cookie: adminCookie,
      body: {
        email: "editor@example.com",
        budgetId: sharedBudgetId,
        budgetRole: "editor",
      },
    });
    expect(invEditor.status).toBe(200);

    const invPersonal = await callJson(app, "/api/admin/invitations", {
      cookie: adminCookie,
      body: { email: "personal@example.com" },
    });
    expect(invPersonal.status).toBe(200);

    // Expired invite returns 410
    const invExpired = await callJson(app, "/api/admin/invitations", {
      cookie: adminCookie,
      body: { email: "expired@example.com" },
    });
    await db.execute("UPDATE invitations SET expires_at = $1 WHERE id = $2", [
      "2020-01-01T00:00:00.000Z",
      invExpired.data.invitation.id,
    ]);
    expect((await callJson(app, `/api/auth/invite/${invExpired.data.inviteToken}`)).status).toBe(410);

    // Preview & accept Viewer invite
    const previewViewer = await callJson(app, `/api/auth/invite/${invViewer.data.inviteToken}`);
    expect(previewViewer.status).toBe(200);
    expect(previewViewer.data.budgetRole).toBe("viewer");

    const acceptViewerRes = await app.handle(
      new Request("http://localhost/api/auth/accept-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: invViewer.data.inviteToken,
          name: "Viewer User",
          password: "ViewerPassword123!",
        }),
      })
    );
    expect(acceptViewerRes.status).toBe(200);
    const viewerCookie = extractSessionCookie(acceptViewerRes);
    const viewerData = await acceptViewerRes.json();
    const viewerUserId = viewerData.user.id as string;

    // Reusing invite fails with 410
    const reuseInvite = await callJson(app, "/api/auth/accept-invite", {
      body: {
        token: invViewer.data.inviteToken,
        name: "Replay",
        password: "ReplayPassword123!",
      },
    });
    expect(reuseInvite.status).toBe(410);

    // Accept Editor & Personal invites
    const acceptEditorRes = await app.handle(
      new Request("http://localhost/api/auth/accept-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: invEditor.data.inviteToken,
          name: "Editor User",
          password: "EditorPassword123!",
        }),
      })
    );
    expect(acceptEditorRes.status).toBe(200);
    const editorCookie = extractSessionCookie(acceptEditorRes);
    const editorData = await acceptEditorRes.json();
    const editorUserId = editorData.user.id as string;

    const acceptPersonalRes = await app.handle(
      new Request("http://localhost/api/auth/accept-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: invPersonal.data.inviteToken,
          name: "Personal User",
          password: "PersonalPassword123!",
        }),
      })
    );
    expect(acceptPersonalRes.status).toBe(200);
    const personalCookie = extractSessionCookie(acceptPersonalRes);
    const personalData = await acceptPersonalRes.json();
    const personalBudgetId = personalData.activeBudget.id as string;

    // Unauthorized X-Budget-Id returns 403
    const crossHeader = await callJson(app, "/api/transactions", {
      cookie: viewerCookie,
      headers: { "X-Budget-Id": personalBudgetId },
    });
    expect(crossHeader.status).toBe(403);

    // Viewer can read budget data (200) but cannot mutate (403)
    expect((await callJson(app, "/api/transactions", { cookie: viewerCookie })).status).toBe(200);
    expect(
      (
        await callJson(app, "/api/transactions", {
          cookie: viewerCookie,
          body: { type: "expense", date: "2026-11-05", description: "Nope", originalAmount: 10 },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callJson(app, "/api/cards", {
          cookie: viewerCookie,
          body: { name: "Nope", cardType: "debit" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callJson(app, "/api/wallet/balances/RON", {
          method: "PUT",
          cookie: viewerCookie,
          body: { initialBalance: 100 },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callJson(app, `/api/budgets/${sharedBudgetId}`, {
          method: "PATCH",
          cookie: viewerCookie,
          body: { name: "Hijack" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callJson(app, "/api/settings", {
          method: "PUT",
          cookie: viewerCookie,
          body: { aiProvider: "gemini" },
        })
      ).status
    ).toBe(403);
    expect((await callJson(app, "/api/admin/users", { cookie: viewerCookie })).status).toBe(403);

    // Editor can write budget data & records ownership, but fails owner/admin actions
    const editorCard = await callJson(app, "/api/cards", {
      cookie: editorCookie,
      body: { name: "Editor Card", cardType: "debit" },
    });
    expect(editorCard.status).toBe(200);
    expect(editorCard.data.owner_user_id).toBe(editorUserId);

    const editorTx = await callJson(app, "/api/transactions", {
      cookie: editorCookie,
      body: {
        type: "expense",
        date: "2026-11-08",
        description: "Editor Tx",
        cardId: editorCard.data.id,
        originalAmount: 45,
      },
    });
    expect(editorTx.status).toBe(200);
    expect(editorTx.data.created_by_user_id).toBe(editorUserId);

    expect(
      (
        await callJson(app, `/api/budgets/${sharedBudgetId}`, {
          method: "PATCH",
          cookie: editorCookie,
          body: { name: "Editor Rename" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callJson(app, `/api/budgets/${sharedBudgetId}/members/${viewerUserId}`, {
          method: "PATCH",
          cookie: editorCookie,
          body: { role: "editor" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await callJson(app, "/api/settings", {
          method: "PUT",
          cookie: editorCookie,
          body: { aiProvider: "gemini" },
        })
      ).status
    ).toBe(403);
    expect((await callJson(app, "/api/admin/users", { cookie: editorCookie })).status).toBe(403);

    // Owner manages members and cannot demote/remove last owner
    const members = await callJson<Array<{ userId: string; role: string }>>(
      app,
      `/api/budgets/${sharedBudgetId}/members`,
      { cookie: adminCookie }
    );
    expect(members.status).toBe(200);
    expect(members.data.length).toBe(3);

    const promoteViewer = await callJson(
      app,
      `/api/budgets/${sharedBudgetId}/members/${viewerUserId}`,
      {
        method: "PATCH",
        cookie: adminCookie,
        body: { role: "editor" },
      }
    );
    expect(promoteViewer.status).toBe(200);
    expect(promoteViewer.data.updated).toBe(true);

    const demoteLastOwner = await callJson(
      app,
      `/api/budgets/${sharedBudgetId}/members/${setupData.user.id}`,
      {
        method: "PATCH",
        cookie: adminCookie,
        body: { role: "editor" },
      }
    );
    expect(demoteLastOwner.status).toBe(400);

    const removeLastOwner = await callJson(
      app,
      `/api/budgets/${sharedBudgetId}/members/${setupData.user.id}`,
      {
        method: "DELETE",
        cookie: adminCookie,
      }
    );
    expect(removeLastOwner.status).toBe(400);

    // Admin deactivates editor -> immediately revokes sessions & blocks login
    const deactivateEditor = await callJson(app, `/api/admin/users/${editorUserId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { isActive: false },
    });
    expect(deactivateEditor.status).toBe(200);
    expect(deactivateEditor.data.isActive).toBe(false);

    expect((await callJson(app, "/api/transactions", { cookie: editorCookie })).status).toBe(401);
    const deactivatedLogin = await callJson(app, "/api/auth/login", {
      body: { email: "editor@example.com", password: "EditorPassword123!" },
    });
    expect(deactivatedLogin.status).toBe(401);

    // CSRF Origin enforcement: mismatched Origin -> 403, matching Origin -> 200
    const badOrigin = await callJson(app, "/api/transactions", {
      cookie: personalCookie,
      headers: { Origin: "https://evil.example" },
      body: { type: "expense", date: "2026-11-11", description: "CSRF", originalAmount: 10 },
    });
    expect(badOrigin.status).toBe(403);

    const goodOrigin = await callJson(app, "/api/transactions", {
      cookie: personalCookie,
      headers: { Origin: "http://localhost" },
      body: { type: "expense", date: "2026-11-11", description: "Safe Origin", originalAmount: 10 },
    });
    expect(goodOrigin.status).toBe(200);
  });
});
