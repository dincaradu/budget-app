import {
  newId,
  seedDefaultCategoriesForBudget,
  type BudgetRole,
  type DbClient,
} from "../db";

export const SESSION_COOKIE_NAME = "budget_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
export const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

export interface AuthUserInfo {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
}

export interface AuthBudgetInfo {
  id: string;
  name: string;
  description: string;
  currency: string;
  role: BudgetRole;
}

export interface AuthContext {
  user: AuthUserInfo;
  sessionId: string;
  activeBudget: AuthBudgetInfo;
  budgets: AuthBudgetInfo[];
}

export interface ResolveAuthResult {
  auth: AuthContext | null;
  invalidBudgetHeader?: boolean;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let cachedDummyHash: string | null = null;

async function getDummyHash(): Promise<string> {
  if (!cachedDummyHash) {
    cachedDummyHash = await hashPassword("dummy-password-for-timing-normalization");
  }
  return cachedDummyHash;
}

/** Hashes a password with OWASP-recommended Argon2id parameters. */
export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, {
    algorithm: "argon2id",
    memoryCost: 19456,
    timeCost: 2,
  });
}

/** Verifies a plaintext password against an Argon2id hash. */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return Bun.password.verify(password, hash);
}

/** Performs a dummy password verification to normalize timing when a user record does not exist. */
export async function verifyDummyPassword(password: string): Promise<void> {
  const dummy = await getDummyHash();
  await Bun.password.verify(password, dummy).catch(() => false);
}

/** Normalizes an email address for lookup and storage. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Validates an email address format. */
export function validateEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  return normalized.length >= 3 && normalized.length <= 254 && EMAIL_PATTERN.test(normalized);
}

/** Validates password length constraints (8..128 characters). */
export function validatePassword(password: string): string | null {
  if (typeof password !== "string" || password.length < 8) {
    return "Password must be at least 8 characters long";
  }
  if (password.length > 128) {
    return "Password must be at most 128 characters long";
  }
  return null;
}

/** Generates a 256-bit URL-safe opaque random token. */
export function generateOpaqueToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

/** Hashes an opaque session or invite token with SHA-256. */
export function hashToken(rawToken: string): string {
  return new Bun.CryptoHasher("sha256").update(rawToken).digest("hex");
}

/** Parses a named cookie from a Cookie HTTP header. */
export function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      const value = part.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

/** Determines whether the incoming request was made over HTTPS (direct or proxied). */
export function isSecureRequest(request: Request): boolean {
  const envFlag = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (envFlag === "true") return true;
  if (envFlag === "false") return false;
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  return request.url.startsWith("https://");
}

/** Builds the Set-Cookie header value for an active session cookie. */
export function buildSessionCookie(
  token: string,
  request: Request,
  maxAgeSeconds = SESSION_TTL_SECONDS
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequest(request)) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

/** Builds the Set-Cookie header value that immediately clears the session cookie. */
export function buildClearSessionCookie(request: Request): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isSecureRequest(request)) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

/** Extracts the client IP address from reverse-proxy headers if available. */
export function getClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

/** Verifies same-origin for state-changing browser requests when an Origin header is supplied. */
export function isValidCsrfOrigin(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }
  const origin = request.headers.get("origin");
  if (!origin) {
    return true;
  }
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const hostHeader = request.headers.get("host")?.trim().toLowerCase();
  let requestHost = "";
  try {
    requestHost = new URL(request.url).host.toLowerCase();
  } catch {
    // ignore malformed URL
  }

  if (forwardedHost && originHost === forwardedHost) return true;
  if (hostHeader && originHost === hostHeader) return true;
  if (requestHost && originHost === requestHost) return true;
  return false;
}

/** Sliding-window failed login attempt limiter keyed by IP and email. */
export class LoginRateLimiter {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly attempts = new Map<string, number[]>();

  constructor(maxFailures = 10, windowMs = 15 * 60 * 1000) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
  }

  private key(ip: string, email: string): string {
    return `${ip}|${normalizeEmail(email)}`;
  }

  private prune(timestamps: number[], now: number): number[] {
    const cutoff = now - this.windowMs;
    return timestamps.filter((ts) => ts > cutoff);
  }

  check(ip: string, email: string, now = Date.now()): { allowed: boolean; retryAfterSec?: number } {
    const key = this.key(ip, email);
    const active = this.prune(this.attempts.get(key) ?? [], now);
    if (active.length === 0) {
      this.attempts.delete(key);
      return { allowed: true };
    }
    this.attempts.set(key, active);
    if (active.length >= this.maxFailures) {
      const oldest = active[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true };
  }

  recordFailure(ip: string, email: string, now = Date.now()): void {
    const key = this.key(ip, email);
    const active = this.prune(this.attempts.get(key) ?? [], now);
    active.push(now);
    this.attempts.set(key, active);
  }

  clear(ip: string, email: string): void {
    this.attempts.delete(this.key(ip, email));
  }
}

/** Lists all budgets a user belongs to, ordered by role priority then creation time. */
export async function getUserBudgets(db: DbClient, userId: string): Promise<AuthBudgetInfo[]> {
  return db.queryAll<AuthBudgetInfo>(
    `SELECT b.id, b.name, b.description, b.currency, bm.role
     FROM budget_members bm
     JOIN budgets b ON b.id = bm.budget_id
     WHERE bm.user_id = $1
     ORDER BY CASE bm.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, b.created_at ASC`,
    [userId]
  );
}

/** Persists a new session row with a hashed opaque token. */
export async function createSession(
  db: DbClient,
  params: {
    userId: string;
    activeBudgetId: string | null;
    userAgent?: string;
    ipAddress?: string;
  }
): Promise<{ sessionId: string; token: string; expiresAt: string }> {
  const sessionId = newId("ses");
  const token = generateOpaqueToken();
  const tokenHash = hashToken(token);
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

  await db.execute(
    `INSERT INTO sessions (
      id, user_id, token_hash, active_budget_id, user_agent, ip_address, expires_at, last_seen_at, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      sessionId,
      params.userId,
      tokenHash,
      params.activeBudgetId,
      (params.userAgent ?? "").slice(0, 500),
      (params.ipAddress ?? "").slice(0, 128),
      expiresAt,
      createdAt,
      createdAt,
    ]
  );

  return { sessionId, token, expiresAt };
}

/** Resolves the authenticated user, session, and active budget from an HTTP request. */
export async function resolveAuthContext(
  db: DbClient,
  request: Request
): Promise<ResolveAuthResult> {
  const rawToken = parseCookie(request.headers.get("cookie"), SESSION_COOKIE_NAME);
  if (!rawToken) {
    return { auth: null };
  }

  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();

  const row = await db.queryOne<{
    session_id: string;
    active_budget_id: string | null;
    last_seen_at: string;
    user_id: string;
    email: string;
    name: string;
    is_admin: number;
  }>(
    `SELECT s.id as session_id,
            s.active_budget_id,
            s.last_seen_at,
            u.id as user_id,
            u.email,
            u.name,
            u.is_admin
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND u.is_active = 1
       AND s.expires_at > $2`,
    [tokenHash, nowIso]
  );

  if (!row) {
    return { auth: null };
  }

  const budgets = await getUserBudgets(db, row.user_id);
  if (budgets.length === 0) {
    return { auth: null };
  }

  const requestedBudgetId = request.headers.get("x-budget-id")?.trim();
  let activeBudget: AuthBudgetInfo | undefined;
  if (requestedBudgetId) {
    activeBudget = budgets.find((b) => b.id === requestedBudgetId);
    if (!activeBudget) {
      return { auth: null, invalidBudgetHeader: true };
    }
  } else {
    activeBudget =
      (row.active_budget_id ? budgets.find((b) => b.id === row.active_budget_id) : undefined) ??
      budgets[0];
    if (activeBudget.id !== row.active_budget_id) {
      await db.execute("UPDATE sessions SET active_budget_id = $1 WHERE id = $2", [
        activeBudget.id,
        row.session_id,
      ]);
    }
  }

  const lastSeenMs = Date.parse(row.last_seen_at);
  if (Number.isNaN(lastSeenMs) || Date.now() - lastSeenMs > LAST_SEEN_THROTTLE_MS) {
    await db.execute("UPDATE sessions SET last_seen_at = $1 WHERE id = $2", [
      nowIso,
      row.session_id,
    ]);
  }

  return {
    auth: {
      user: {
        id: row.user_id,
        email: row.email,
        name: row.name,
        isAdmin: Boolean(row.is_admin),
      },
      sessionId: row.session_id,
      activeBudget,
      budgets,
    },
  };
}

/** Returns true when a budget role allows modifying budget data. */
export function canWriteBudget(role: BudgetRole): boolean {
  return role === "owner" || role === "editor";
}

/** Returns true when a budget role has full ownership privileges on the budget. */
export function isBudgetOwner(role: BudgetRole): boolean {
  return role === "owner";
}

const LEGACY_BUDGET_TABLES = [
  "categories",
  "cards",
  "card_transfers",
  "currency_exchanges",
  "receipts",
  "bank_imports",
  "bank_entries",
  "loans",
  "personal_loans",
  "recurring_expenses",
  "transactions",
  "loan_ai_memory",
] as const;

/** Claims all pre-auth legacy rows (budget_id IS NULL) into the initial admin's budget. */
export async function claimLegacyDataForBudget(
  db: DbClient,
  budgetId: string,
  ownerUserId: string
): Promise<void> {
  for (const table of LEGACY_BUDGET_TABLES) {
    await db.execute(`UPDATE ${table} SET budget_id = $1 WHERE budget_id IS NULL`, [budgetId]);
  }
  await db.execute("UPDATE wallet_balances SET budget_id = $1 WHERE budget_id = ''", [budgetId]);
  await db.execute("UPDATE cards SET owner_user_id = $1 WHERE owner_user_id IS NULL", [ownerUserId]);
  await db.execute(
    "UPDATE transactions SET created_by_user_id = $1 WHERE created_by_user_id IS NULL",
    [ownerUserId]
  );

  const catCount = await db.queryOne<{ count: number }>(
    "SELECT CAST(COUNT(*) AS INTEGER) as count FROM categories WHERE budget_id = $1",
    [budgetId]
  );
  if (!catCount || catCount.count === 0) {
    await seedDefaultCategoriesForBudget(db, budgetId, true);
  }
}

/** Creates a budget, assigns the creator as owner, and seeds default categories. */
export async function createBudgetWithDefaults(
  db: DbClient,
  params: {
    name: string;
    description?: string;
    currency?: string;
    ownerUserId: string;
    useCanonicalCategoryIds?: boolean;
  }
): Promise<AuthBudgetInfo> {
  const budgetId = newId("bdg");
  const now = new Date().toISOString();
  const name = params.name.trim() || "Personal Budget";
  const description = (params.description ?? "").trim();
  const currency = (params.currency ?? "RON").trim().toUpperCase() || "RON";

  await db.execute(
    `INSERT INTO budgets (id, name, description, currency, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [budgetId, name, description, currency, params.ownerUserId, now, now]
  );

  await db.execute(
    `INSERT INTO budget_members (id, budget_id, user_id, role, created_at, updated_at)
     VALUES ($1, $2, $3, 'owner', $4, $5)`,
    [newId("bm"), budgetId, params.ownerUserId, now, now]
  );

  await seedDefaultCategoriesForBudget(db, budgetId, params.useCanonicalCategoryIds ?? false);

  return {
    id: budgetId,
    name,
    description,
    currency,
    role: "owner",
  };
}
