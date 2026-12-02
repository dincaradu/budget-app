import { Elysia, t } from "elysia";
import { newId, type BudgetRole, type DbClient, type UserRow } from "../db";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  claimLegacyDataForBudget,
  createBudgetWithDefaults,
  createSession,
  generateOpaqueToken,
  getClientIp,
  getUserBudgets,
  hashPassword,
  hashToken,
  isBudgetOwner,
  isValidCsrfOrigin,
  LoginRateLimiter,
  normalizeEmail,
  parseCookie,
  resolveAuthContext,
  SESSION_COOKIE_NAME,
  validateEmail,
  validatePassword,
  verifyDummyPassword,
  verifyPassword,
} from "../services/auth";

export function createAuthRoutes(db: DbClient) {
  const loginLimiter = new LoginRateLimiter();

  const publicAuthRoutes = new Elysia()
    .get("/api/auth/status", async ({ request }) => {
      const countRow = await db.queryOne<{ count: number }>(
        "SELECT CAST(COUNT(*) AS INTEGER) as count FROM users"
      );
      const initialized = (countRow?.count ?? 0) > 0;
      const { auth } = await resolveAuthContext(db, request);
      return {
        initialized,
        authenticated: Boolean(auth),
        user: auth?.user ?? null,
        activeBudget: auth?.activeBudget ?? null,
        budgets: auth?.budgets ?? [],
      };
    })
    .post(
      "/api/auth/setup",
      async ({ body, request, set }) => {
        if (!isValidCsrfOrigin(request)) {
          set.status = 403;
          return { error: "Invalid request origin" };
        }

        const countRow = await db.queryOne<{ count: number }>(
          "SELECT CAST(COUNT(*) AS INTEGER) as count FROM users"
        );
        if ((countRow?.count ?? 0) > 0) {
          set.status = 409;
          return { error: "Setup has already been completed" };
        }

        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Name is required" };
        }

        const email = normalizeEmail(body.email);
        if (!validateEmail(email)) {
          set.status = 400;
          return { error: "A valid email address is required" };
        }

        const passwordErr = validatePassword(body.password);
        if (passwordErr) {
          set.status = 400;
          return { error: passwordErr };
        }

        const userId = newId("usr");
        const passwordHash = await hashPassword(body.password);
        const now = new Date().toISOString();

        await db.execute(
          `INSERT INTO users (id, email, name, password_hash, is_admin, is_active, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 1, 1, $5, $6)`,
          [userId, email, name, passwordHash, now, now]
        );

        const budgetName = body.budgetName?.trim() || "Personal Budget";
        const budgetId = newId("bdg");
        await db.execute(
          `INSERT INTO budgets (id, name, description, currency, created_by, created_at, updated_at)
           VALUES ($1, $2, '', 'RON', $3, $4, $5)`,
          [budgetId, budgetName, userId, now, now]
        );
        await db.execute(
          `INSERT INTO budget_members (id, budget_id, user_id, role, created_at, updated_at)
           VALUES ($1, $2, $3, 'owner', $4, $5)`,
          [newId("bm"), budgetId, userId, now, now]
        );

        await claimLegacyDataForBudget(db, budgetId, userId);

        const budgets = await getUserBudgets(db, userId);
        const activeBudget = budgets[0];

        const { token } = await createSession(db, {
          userId,
          activeBudgetId: activeBudget.id,
          userAgent: request.headers.get("user-agent") ?? "",
          ipAddress: getClientIp(request),
        });

        set.headers["set-cookie"] = buildSessionCookie(token, request);
        return {
          user: { id: userId, email, name, isAdmin: true },
          activeBudget,
          budgets,
        };
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1 }),
          email: t.String({ minLength: 3 }),
          password: t.String({ minLength: 1 }),
          budgetName: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/auth/login",
      async ({ body, request, set }) => {
        if (!isValidCsrfOrigin(request)) {
          set.status = 403;
          return { error: "Invalid request origin" };
        }

        const email = normalizeEmail(body.email);
        const ip = getClientIp(request);
        const rateCheck = loginLimiter.check(ip, email);
        if (!rateCheck.allowed) {
          set.status = 429;
          set.headers["retry-after"] = String(rateCheck.retryAfterSec ?? 60);
          return { error: "Too many failed login attempts. Please try again later." };
        }

        const user = await db.queryOne<UserRow>(
          "SELECT * FROM users WHERE email = $1",
          [email]
        );
        if (!user) {
          await verifyDummyPassword(body.password);
          loginLimiter.recordFailure(ip, email);
          set.status = 401;
          return { error: "Invalid email or password" };
        }

        const valid = await verifyPassword(body.password, user.password_hash);
        if (!valid || !user.is_active) {
          loginLimiter.recordFailure(ip, email);
          set.status = 401;
          return {
            error: !user.is_active
              ? "Your account has been deactivated"
              : "Invalid email or password",
          };
        }

        loginLimiter.clear(ip, email);

        let budgets = await getUserBudgets(db, user.id);
        if (budgets.length === 0) {
          await createBudgetWithDefaults(db, {
            name: "Personal Budget",
            ownerUserId: user.id,
            useCanonicalCategoryIds: false,
          });
          budgets = await getUserBudgets(db, user.id);
        }

        const activeBudget = budgets[0];
        const { token } = await createSession(db, {
          userId: user.id,
          activeBudgetId: activeBudget.id,
          userAgent: request.headers.get("user-agent") ?? "",
          ipAddress: ip,
        });

        set.headers["set-cookie"] = buildSessionCookie(token, request);
        return {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            isAdmin: Boolean(user.is_admin),
          },
          activeBudget,
          budgets,
        };
      },
      {
        body: t.Object({
          email: t.String({ minLength: 1 }),
          password: t.String({ minLength: 1 }),
        }),
      }
    )
    .post("/api/auth/logout", async ({ request, set }) => {
      if (!isValidCsrfOrigin(request)) {
        set.status = 403;
        return { error: "Invalid request origin" };
      }

      const rawToken = parseCookie(request.headers.get("cookie"), SESSION_COOKIE_NAME);
      if (rawToken) {
        await db.execute("DELETE FROM sessions WHERE token_hash = $1", [hashToken(rawToken)]);
      }

      set.headers["set-cookie"] = buildClearSessionCookie(request);
      return { ok: true };
    })
    .get("/api/auth/invite/:token", async ({ params, set }) => {
      const tokenHash = hashToken(params.token);
      const invite = await db.queryOne<{
        id: string;
        email: string;
        is_admin: number;
        budget_id: string | null;
        budget_role: BudgetRole | null;
        budget_name: string | null;
        expires_at: string;
        accepted_at: string | null;
      }>(
        `SELECT i.id, i.email, i.is_admin, i.budget_id, i.budget_role,
                b.name as budget_name, i.expires_at, i.accepted_at
         FROM invitations i
         LEFT JOIN budgets b ON b.id = i.budget_id
         WHERE i.token_hash = $1`,
        [tokenHash]
      );

      if (!invite) {
        set.status = 404;
        return { error: "Invitation not found" };
      }
      if (invite.accepted_at) {
        set.status = 410;
        return { error: "Invitation has already been accepted" };
      }
      if (invite.expires_at <= new Date().toISOString()) {
        set.status = 410;
        return { error: "Invitation has expired" };
      }

      return {
        valid: true,
        email: invite.email,
        isAdmin: Boolean(invite.is_admin),
        budgetId: invite.budget_id,
        budgetName: invite.budget_name,
        budgetRole: invite.budget_role,
        expiresAt: invite.expires_at,
      };
    })
    .post(
      "/api/auth/accept-invite",
      async ({ body, request, set }) => {
        if (!isValidCsrfOrigin(request)) {
          set.status = 403;
          return { error: "Invalid request origin" };
        }

        const tokenHash = hashToken(body.token.trim());
        const invite = await db.queryOne<{
          id: string;
          email: string;
          is_admin: number;
          budget_id: string | null;
          budget_role: BudgetRole | null;
          expires_at: string;
          accepted_at: string | null;
        }>("SELECT * FROM invitations WHERE token_hash = $1", [tokenHash]);

        if (!invite) {
          set.status = 404;
          return { error: "Invitation not found" };
        }
        if (invite.accepted_at) {
          set.status = 410;
          return { error: "Invitation has already been accepted" };
        }
        const now = new Date().toISOString();
        if (invite.expires_at <= now) {
          set.status = 410;
          return { error: "Invitation has expired" };
        }

        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Name is required" };
        }
        const passwordErr = validatePassword(body.password);
        if (passwordErr) {
          set.status = 400;
          return { error: passwordErr };
        }

        const existingUser = await db.queryOne<{ id: string }>(
          "SELECT id FROM users WHERE email = $1",
          [normalizeEmail(invite.email)]
        );
        if (existingUser) {
          set.status = 409;
          return { error: "An account with this email already exists" };
        }

        const userId = newId("usr");
        const passwordHash = await hashPassword(body.password);
        const email = normalizeEmail(invite.email);

        await db.execute(
          `INSERT INTO users (id, email, name, password_hash, is_admin, is_active, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 1, $6, $7)`,
          [userId, email, name, passwordHash, invite.is_admin ? 1 : 0, now, now]
        );

        let joinedTargetBudget = false;
        if (invite.budget_id) {
          const targetBudget = await db.queryOne<{ id: string }>(
            "SELECT id FROM budgets WHERE id = $1",
            [invite.budget_id]
          );
          if (targetBudget) {
            await db.execute(
              `INSERT INTO budget_members (id, budget_id, user_id, role, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [
                newId("bm"),
                targetBudget.id,
                userId,
                invite.budget_role ?? "editor",
                now,
                now,
              ]
            );
            joinedTargetBudget = true;
          }
        }

        if (!joinedTargetBudget) {
          await createBudgetWithDefaults(db, {
            name: `${name}'s Budget`,
            ownerUserId: userId,
            useCanonicalCategoryIds: false,
          });
        }

        await db.execute("UPDATE invitations SET accepted_at = $1 WHERE id = $2", [
          now,
          invite.id,
        ]);

        const budgets = await getUserBudgets(db, userId);
        const activeBudget = budgets[0];

        const { token } = await createSession(db, {
          userId,
          activeBudgetId: activeBudget.id,
          userAgent: request.headers.get("user-agent") ?? "",
          ipAddress: getClientIp(request),
        });

        set.headers["set-cookie"] = buildSessionCookie(token, request);
        return {
          user: {
            id: userId,
            email,
            name,
            isAdmin: Boolean(invite.is_admin),
          },
          activeBudget,
          budgets,
        };
      },
      {
        body: t.Object({
          token: t.String({ minLength: 1 }),
          name: t.String({ minLength: 1 }),
          password: t.String({ minLength: 1 }),
        }),
      }
    );

  const authedAuthRoutes = new Elysia()
    .derive(async ({ request }) => {
      const resolved = await resolveAuthContext(db, request);
      return {
        auth: resolved.auth,
        invalidBudgetHeader: resolved.invalidBudgetHeader,
      };
    })
    .onBeforeHandle(({ auth, invalidBudgetHeader, request, set }) => {
      if (invalidBudgetHeader) {
        set.status = 403;
        return { error: "Access denied to requested budget" };
      }
      if (!auth) {
        set.status = 401;
        return { error: "Authentication required" };
      }
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && !isValidCsrfOrigin(request)) {
        set.status = 403;
        return { error: "Invalid request origin" };
      }
    })
    .get("/api/auth/me", ({ auth }) => ({
      user: auth!.user,
      activeBudget: auth!.activeBudget,
      budgets: auth!.budgets,
      currentSessionId: auth!.sessionId,
    }))
    .patch(
      "/api/auth/me",
      async ({ auth, body, set }) => {
        const current = auth!.user;
        const nextName = body.name !== undefined ? body.name.trim() : current.name;
        if (!nextName) {
          set.status = 400;
          return { error: "Name cannot be empty" };
        }
        const nextEmail = body.email !== undefined ? normalizeEmail(body.email) : current.email;
        if (!validateEmail(nextEmail)) {
          set.status = 400;
          return { error: "A valid email address is required" };
        }

        if (nextEmail !== current.email) {
          const conflict = await db.queryOne<{ id: string }>(
            "SELECT id FROM users WHERE email = $1 AND id != $2",
            [nextEmail, current.id]
          );
          if (conflict) {
            set.status = 409;
            return { error: "Email is already in use" };
          }
        }

        const now = new Date().toISOString();
        await db.execute(
          "UPDATE users SET name = $1, email = $2, updated_at = $3 WHERE id = $4",
          [nextName, nextEmail, now, current.id]
        );

        return {
          user: {
            id: current.id,
            name: nextName,
            email: nextEmail,
            isAdmin: current.isAdmin,
          },
        };
      },
      {
        body: t.Object({
          name: t.Optional(t.String()),
          email: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/auth/change-password",
      async ({ auth, body, set }) => {
        const userRow = await db.queryOne<{ password_hash: string }>(
          "SELECT password_hash FROM users WHERE id = $1",
          [auth!.user.id]
        );
        if (!userRow) {
          set.status = 404;
          return { error: "User not found" };
        }

        const matches = await verifyPassword(body.currentPassword, userRow.password_hash);
        if (!matches) {
          set.status = 400;
          return { error: "Current password is incorrect" };
        }

        const passwordErr = validatePassword(body.newPassword);
        if (passwordErr) {
          set.status = 400;
          return { error: passwordErr };
        }

        const nextHash = await hashPassword(body.newPassword);
        const now = new Date().toISOString();
        await db.execute("UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3", [
          nextHash,
          now,
          auth!.user.id,
        ]);
        await db.execute("DELETE FROM sessions WHERE user_id = $1 AND id != $2", [
          auth!.user.id,
          auth!.sessionId,
        ]);

        return { ok: true };
      },
      {
        body: t.Object({
          currentPassword: t.String({ minLength: 1 }),
          newPassword: t.String({ minLength: 1 }),
        }),
      }
    )
    .get("/api/auth/sessions", async ({ auth }) => {
      const nowIso = new Date().toISOString();
      const rows = await db.queryAll<{
        id: string;
        active_budget_id: string | null;
        user_agent: string;
        ip_address: string;
        expires_at: string;
        last_seen_at: string;
        created_at: string;
      }>(
        `SELECT id, active_budget_id, user_agent, ip_address, expires_at, last_seen_at, created_at
         FROM sessions
         WHERE user_id = $1 AND expires_at > $2
         ORDER BY last_seen_at DESC`,
        [auth!.user.id, nowIso]
      );

      return rows.map((row) => ({
        id: row.id,
        activeBudgetId: row.active_budget_id,
        userAgent: row.user_agent,
        ipAddress: row.ip_address,
        expiresAt: row.expires_at,
        lastSeenAt: row.last_seen_at,
        createdAt: row.created_at,
        isCurrent: row.id === auth!.sessionId,
      }));
    })
    .delete("/api/auth/sessions/:id", async ({ auth, params, request, set }) => {
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM sessions WHERE id = $1 AND user_id = $2",
        [params.id, auth!.user.id]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Session not found" };
      }

      await db.execute("DELETE FROM sessions WHERE id = $1 AND user_id = $2", [
        params.id,
        auth!.user.id,
      ]);

      if (params.id === auth!.sessionId) {
        set.headers["set-cookie"] = buildClearSessionCookie(request);
      }
      return { deleted: true };
    })
    .post("/api/auth/sessions/revoke-others", async ({ auth }) => {
      await db.execute("DELETE FROM sessions WHERE user_id = $1 AND id != $2", [
        auth!.user.id,
        auth!.sessionId,
      ]);
      return { ok: true };
    })

    // ---------------- Budgets & Members ----------------
    .get("/api/budgets", async ({ auth }) => {
      const rows = await db.queryAll<{
        id: string;
        name: string;
        description: string;
        currency: string;
        role: BudgetRole;
        created_at: string;
        updated_at: string;
        member_count: number;
      }>(
        `SELECT b.id, b.name, b.description, b.currency, bm.role, b.created_at, b.updated_at,
                (SELECT CAST(COUNT(*) AS INTEGER) FROM budget_members bm2 WHERE bm2.budget_id = b.id) as member_count
         FROM budget_members bm
         JOIN budgets b ON b.id = bm.budget_id
         WHERE bm.user_id = $1
         ORDER BY CASE bm.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, b.created_at ASC`,
        [auth!.user.id]
      );

      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        currency: row.currency,
        role: row.role,
        memberCount: Number(row.member_count) || 1,
        isActive: row.id === auth!.activeBudget.id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    })
    .post(
      "/api/budgets",
      async ({ auth, body, set }) => {
        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Budget name is required" };
        }

        const budget = await createBudgetWithDefaults(db, {
          name,
          description: body.description,
          currency: body.currency,
          ownerUserId: auth!.user.id,
          useCanonicalCategoryIds: false,
        });

        const shouldSwitch = body.switchTo !== false;
        if (shouldSwitch) {
          await db.execute("UPDATE sessions SET active_budget_id = $1 WHERE id = $2", [
            budget.id,
            auth!.sessionId,
          ]);
        }

        const budgets = await getUserBudgets(db, auth!.user.id);
        const activeBudget = shouldSwitch
          ? budgets.find((b) => b.id === budget.id) ?? auth!.activeBudget
          : auth!.activeBudget;

        return { budget, activeBudget, budgets };
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1 }),
          description: t.Optional(t.String()),
          currency: t.Optional(t.String()),
          switchTo: t.Optional(t.Boolean()),
        }),
      }
    )
    .post(
      "/api/budgets/switch",
      async ({ auth, body, set }) => {
        const target = auth!.budgets.find((b) => b.id === body.budgetId);
        if (!target) {
          set.status = 403;
          return { error: "You do not have access to this budget" };
        }

        await db.execute("UPDATE sessions SET active_budget_id = $1 WHERE id = $2", [
          target.id,
          auth!.sessionId,
        ]);

        return { activeBudget: target, budgets: auth!.budgets };
      },
      {
        body: t.Object({
          budgetId: t.String({ minLength: 1 }),
        }),
      }
    )
    .patch(
      "/api/budgets/:id",
      async ({ auth, params, body, set }) => {
        const membership = auth!.budgets.find((b) => b.id === params.id);
        if (!membership || !isBudgetOwner(membership.role)) {
          set.status = 403;
          return { error: "Owner role required to update budget settings" };
        }

        const existing = await db.queryOne<{
          id: string;
          name: string;
          description: string;
          currency: string;
        }>("SELECT id, name, description, currency FROM budgets WHERE id = $1", [params.id]);
        if (!existing) {
          set.status = 404;
          return { error: "Budget not found" };
        }

        const nextName = body.name !== undefined ? body.name.trim() : existing.name;
        if (!nextName) {
          set.status = 400;
          return { error: "Budget name cannot be empty" };
        }
        const nextDesc =
          body.description !== undefined ? body.description.trim() : existing.description;
        const nextCurrency =
          body.currency !== undefined
            ? body.currency.trim().toUpperCase() || existing.currency
            : existing.currency;
        const now = new Date().toISOString();

        await db.execute(
          "UPDATE budgets SET name = $1, description = $2, currency = $3, updated_at = $4 WHERE id = $5",
          [nextName, nextDesc, nextCurrency, now, params.id]
        );

        const budgets = await getUserBudgets(db, auth!.user.id);
        const activeBudget = budgets.find((b) => b.id === auth!.activeBudget.id) ?? budgets[0];
        return {
          budget: budgets.find((b) => b.id === params.id),
          activeBudget,
          budgets,
        };
      },
      {
        body: t.Object({
          name: t.Optional(t.String()),
          description: t.Optional(t.String()),
          currency: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/budgets/:id", async ({ auth, params, set }) => {
      const membership = auth!.budgets.find((b) => b.id === params.id);
      if (!membership || !isBudgetOwner(membership.role)) {
        set.status = 403;
        return { error: "Owner role required to delete budget" };
      }

      if (auth!.budgets.length <= 1) {
        set.status = 400;
        return { error: "Cannot delete your only remaining budget" };
      }

      await db.execute("DELETE FROM budgets WHERE id = $1", [params.id]);

      const budgets = await getUserBudgets(db, auth!.user.id);
      const nextActive =
        budgets.find((b) => b.id === auth!.activeBudget.id) ?? budgets[0];

      await db.execute("UPDATE sessions SET active_budget_id = $1 WHERE id = $2", [
        nextActive.id,
        auth!.sessionId,
      ]);

      return { deleted: true, activeBudget: nextActive, budgets };
    })
    .get("/api/budgets/:id/members", async ({ auth, params, set }) => {
      const membership = auth!.budgets.find((b) => b.id === params.id);
      if (!membership) {
        set.status = 403;
        return { error: "Access denied to this budget" };
      }

      const rows = await db.queryAll<{
        user_id: string;
        email: string;
        name: string;
        role: BudgetRole;
        created_at: string;
      }>(
        `SELECT bm.user_id, u.email, u.name, bm.role, bm.created_at
         FROM budget_members bm
         JOIN users u ON u.id = bm.user_id
         WHERE bm.budget_id = $1
         ORDER BY CASE bm.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.name ASC`,
        [params.id]
      );

      return rows.map((row) => ({
        userId: row.user_id,
        email: row.email,
        name: row.name,
        role: row.role,
        createdAt: row.created_at,
      }));
    })
    .patch(
      "/api/budgets/:id/members/:userId",
      async ({ auth, params, body, set }) => {
        const membership = auth!.budgets.find((b) => b.id === params.id);
        if (!membership || !isBudgetOwner(membership.role)) {
          set.status = 403;
          return { error: "Owner role required to manage members" };
        }

        const target = await db.queryOne<{ id: string; role: BudgetRole }>(
          "SELECT id, role FROM budget_members WHERE budget_id = $1 AND user_id = $2",
          [params.id, params.userId]
        );
        if (!target) {
          set.status = 404;
          return { error: "Member not found" };
        }

        if (target.role === "owner" && body.role !== "owner") {
          const owners = await db.queryOne<{ count: number }>(
            "SELECT CAST(COUNT(*) AS INTEGER) as count FROM budget_members WHERE budget_id = $1 AND role = 'owner'",
            [params.id]
          );
          if ((owners?.count ?? 0) <= 1) {
            set.status = 400;
            return { error: "Budget must have at least one owner" };
          }
        }

        await db.execute(
          "UPDATE budget_members SET role = $1, updated_at = $2 WHERE id = $3",
          [body.role, new Date().toISOString(), target.id]
        );
        return { updated: true };
      },
      {
        body: t.Object({
          role: t.Union([t.Literal("owner"), t.Literal("editor"), t.Literal("viewer")]),
        }),
      }
    )
    .delete("/api/budgets/:id/members/:userId", async ({ auth, params, set }) => {
      const membership = auth!.budgets.find((b) => b.id === params.id);
      const isSelfLeave = params.userId === auth!.user.id;
      if (!membership || (!isBudgetOwner(membership.role) && !isSelfLeave)) {
        set.status = 403;
        return { error: "Owner role required to remove members" };
      }

      const target = await db.queryOne<{ id: string; role: BudgetRole }>(
        "SELECT id, role FROM budget_members WHERE budget_id = $1 AND user_id = $2",
        [params.id, params.userId]
      );
      if (!target) {
        set.status = 404;
        return { error: "Member not found" };
      }

      if (target.role === "owner") {
        const owners = await db.queryOne<{ count: number }>(
          "SELECT CAST(COUNT(*) AS INTEGER) as count FROM budget_members WHERE budget_id = $1 AND role = 'owner'",
          [params.id]
        );
        if ((owners?.count ?? 0) <= 1) {
          set.status = 400;
          return { error: "Cannot remove the last owner of a budget" };
        }
      }

      await db.execute("DELETE FROM budget_members WHERE id = $1", [target.id]);
      return { deleted: true };
    });

  const adminAuthRoutes = new Elysia()
    .derive(async ({ request }) => {
      const resolved = await resolveAuthContext(db, request);
      return {
        auth: resolved.auth,
        invalidBudgetHeader: resolved.invalidBudgetHeader,
      };
    })
    .onBeforeHandle(({ auth, invalidBudgetHeader, request, set }) => {
      if (invalidBudgetHeader) {
        set.status = 403;
        return { error: "Access denied to requested budget" };
      }
      if (!auth) {
        set.status = 401;
        return { error: "Authentication required" };
      }
      if (!auth.user.isAdmin) {
        set.status = 403;
        return { error: "Admin access required" };
      }
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && !isValidCsrfOrigin(request)) {
        set.status = 403;
        return { error: "Invalid request origin" };
      }
    })
    .get("/api/admin/users", async () => {
      const rows = await db.queryAll<{
        id: string;
        email: string;
        name: string;
        is_admin: number;
        is_active: number;
        created_at: string;
        budget_count: number;
      }>(
        `SELECT u.id, u.email, u.name, u.is_admin, u.is_active, u.created_at,
                (SELECT CAST(COUNT(*) AS INTEGER) FROM budget_members bm WHERE bm.user_id = u.id) as budget_count
         FROM users u
         ORDER BY u.created_at ASC`
      );

      return rows.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        isAdmin: Boolean(u.is_admin),
        isActive: Boolean(u.is_active),
        createdAt: u.created_at,
        budgetCount: Number(u.budget_count) || 0,
      }));
    })
    .patch(
      "/api/admin/users/:id",
      async ({ auth, params, body, set }) => {
        const target = await db.queryOne<UserRow>(
          "SELECT * FROM users WHERE id = $1",
          [params.id]
        );
        if (!target) {
          set.status = 404;
          return { error: "User not found" };
        }

        const nextIsActive =
          body.isActive !== undefined ? body.isActive : Boolean(target.is_active);
        const nextIsAdmin =
          body.isAdmin !== undefined ? body.isAdmin : Boolean(target.is_admin);

        if (target.id === auth!.user.id && !nextIsActive) {
          set.status = 400;
          return { error: "You cannot deactivate your own account" };
        }
        if (target.id === auth!.user.id && !nextIsAdmin) {
          set.status = 400;
          return { error: "You cannot remove your own admin privileges" };
        }

        if (Boolean(target.is_admin) && (!nextIsAdmin || !nextIsActive)) {
          const activeAdmins = await db.queryOne<{ count: number }>(
            "SELECT CAST(COUNT(*) AS INTEGER) as count FROM users WHERE is_admin = 1 AND is_active = 1"
          );
          if ((activeAdmins?.count ?? 0) <= 1) {
            set.status = 400;
            return { error: "At least one active administrator is required" };
          }
        }

        const now = new Date().toISOString();
        await db.execute(
          "UPDATE users SET is_active = $1, is_admin = $2, updated_at = $3 WHERE id = $4",
          [nextIsActive ? 1 : 0, nextIsAdmin ? 1 : 0, now, target.id]
        );

        if (!nextIsActive) {
          await db.execute("DELETE FROM sessions WHERE user_id = $1", [target.id]);
        }

        const budgetCountRow = await db.queryOne<{ count: number }>(
          "SELECT CAST(COUNT(*) AS INTEGER) as count FROM budget_members WHERE user_id = $1",
          [target.id]
        );

        return {
          id: target.id,
          email: target.email,
          name: target.name,
          isAdmin: nextIsAdmin,
          isActive: nextIsActive,
          createdAt: target.created_at,
          budgetCount: budgetCountRow?.count ?? 0,
        };
      },
      {
        body: t.Object({
          isActive: t.Optional(t.Boolean()),
          isAdmin: t.Optional(t.Boolean()),
        }),
      }
    )
    .get("/api/admin/invitations", async () => {
      const rows = await db.queryAll<{
        id: string;
        email: string;
        is_admin: number;
        budget_id: string | null;
        budget_role: BudgetRole | null;
        budget_name: string | null;
        invited_by: string | null;
        expires_at: string;
        accepted_at: string | null;
        created_at: string;
      }>(
        `SELECT i.id, i.email, i.is_admin, i.budget_id, i.budget_role,
                b.name as budget_name, i.invited_by, i.expires_at, i.accepted_at, i.created_at
         FROM invitations i
         LEFT JOIN budgets b ON b.id = i.budget_id
         ORDER BY i.created_at DESC`
      );

      return rows.map((row) => ({
        id: row.id,
        email: row.email,
        isAdmin: Boolean(row.is_admin),
        budgetId: row.budget_id,
        budgetName: row.budget_name,
        budgetRole: row.budget_role,
        invitedBy: row.invited_by,
        expiresAt: row.expires_at,
        acceptedAt: row.accepted_at,
        createdAt: row.created_at,
      }));
    })
    .post(
      "/api/admin/invitations",
      async ({ auth, body, set }) => {
        const email = normalizeEmail(body.email);
        if (!validateEmail(email)) {
          set.status = 400;
          return { error: "A valid email address is required" };
        }

        const existingUser = await db.queryOne<{ id: string }>(
          "SELECT id FROM users WHERE email = $1",
          [email]
        );
        if (existingUser) {
          set.status = 409;
          return { error: "A user with this email already exists" };
        }

        let budgetId: string | null = body.budgetId?.trim() || null;
        let budgetName: string | null = null;
        let budgetRole: BudgetRole | null = null;

        if (budgetId) {
          const budget = await db.queryOne<{ id: string; name: string }>(
            "SELECT id, name FROM budgets WHERE id = $1",
            [budgetId]
          );
          if (!budget) {
            set.status = 404;
            return { error: "Target budget not found" };
          }
          budgetName = budget.name;
          budgetRole = body.budgetRole ?? "editor";
        }

        const rawDays = body.expiresInDays ?? 7;
        const expiresInDays = Math.min(30, Math.max(1, Math.floor(rawDays)));
        const now = new Date();
        const createdAt = now.toISOString();
        const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

        const id = newId("inv");
        const inviteToken = generateOpaqueToken();
        const tokenHash = hashToken(inviteToken);
        const isAdmin = Boolean(body.isAdmin);

        await db.execute(
          `INSERT INTO invitations (
            id, email, token_hash, is_admin, budget_id, budget_role, invited_by, expires_at, accepted_at, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9)`,
          [id, email, tokenHash, isAdmin ? 1 : 0, budgetId, budgetRole, auth!.user.id, expiresAt, createdAt]
        );

        return {
          invitation: {
            id,
            email,
            isAdmin,
            budgetId,
            budgetName,
            budgetRole,
            invitedBy: auth!.user.id,
            expiresAt,
            acceptedAt: null,
            createdAt,
          },
          inviteToken,
          invitePath: `/invite/${inviteToken}`,
        };
      },
      {
        body: t.Object({
          email: t.String({ minLength: 3 }),
          isAdmin: t.Optional(t.Boolean()),
          budgetId: t.Optional(t.Nullable(t.String())),
          budgetRole: t.Optional(
            t.Nullable(t.Union([t.Literal("owner"), t.Literal("editor"), t.Literal("viewer")]))
          ),
          expiresInDays: t.Optional(t.Number({ minimum: 1, maximum: 30 })),
        }),
      }
    )
    .delete("/api/admin/invitations/:id", async ({ params, set }) => {
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM invitations WHERE id = $1",
        [params.id]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Invitation not found" };
      }
      await db.execute("DELETE FROM invitations WHERE id = $1", [params.id]);
      return { deleted: true };
    });

  return new Elysia()
    .use(publicAuthRoutes)
    .use(authedAuthRoutes)
    .use(adminAuthRoutes);
}
