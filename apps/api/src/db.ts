import { SQL } from "bun";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_DATABASE_URL = "postgres://budget:budget@localhost:5432/budget";

export interface DbClient {
  readonly dialect: "postgres" | "sqlite";
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<void>;
  close(): Promise<void>;
}

export type BudgetRole = "owner" | "editor" | "viewer";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  is_admin: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetRow {
  id: string;
  name: string;
  description: string;
  currency: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface BudgetMemberRow {
  id: string;
  budget_id: string;
  user_id: string;
  role: BudgetRole;
  created_at: string;
  updated_at: string;
}

export interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  active_budget_id: string | null;
  user_agent: string;
  ip_address: string;
  expires_at: string;
  last_seen_at: string;
  created_at: string;
}

export interface InvitationRow {
  id: string;
  email: string;
  token_hash: string;
  is_admin: number;
  budget_id: string | null;
  budget_role: BudgetRole | null;
  invited_by: string | null;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
}

export interface CategoryRow {
  id: string;
  budget_id?: string | null;
  slug?: string | null;
  name: string;
  type: "income" | "expense";
  color: string;
  monthly_limit_ron: number;
  created_at: string;
}

export interface FxRateRow {
  currency: string;
  rate_to_ron: number;
  rate_date?: string | null;
  source?: string;
  updated_at: string;
}

export type CardType = "debit" | "credit" | "meal_ticket" | "vacation";

export function isBenefitCardType(type: CardType | string | null | undefined): boolean {
  return type === "meal_ticket" || type === "vacation";
}

export interface CardRow {
  id: string;
  budget_id?: string | null;
  owner_user_id?: string | null;
  name: string;
  card_type: CardType;
  bank_name: string;
  last4: string;
  currency: string;
  initial_balance_ron: number;
  credit_limit_ron: number | null;
  color: string;
  created_at: string;
  updated_at: string;
}

export const DEFAULT_CATEGORIES: Array<{
  id: string;
  name: string;
  type: "income" | "expense";
  color: string;
  monthly_limit_ron: number;
}> = [
  { id: "cat_salary", name: "Salary", type: "income", color: "#10b981", monthly_limit_ron: 0 },
  { id: "cat_freelance", name: "Freelance", type: "income", color: "#06b6d4", monthly_limit_ron: 0 },
  { id: "cat_other_income", name: "Other Income", type: "income", color: "#34d399", monthly_limit_ron: 0 },
  { id: "cat_groceries", name: "Groceries", type: "expense", color: "#f59e0b", monthly_limit_ron: 2000 },
  { id: "cat_dining", name: "Dining & Coffee", type: "expense", color: "#f97316", monthly_limit_ron: 900 },
  { id: "cat_housing", name: "Housing & Utilities", type: "expense", color: "#6366f1", monthly_limit_ron: 2800 },
  { id: "cat_transport", name: "Transport", type: "expense", color: "#3b82f6", monthly_limit_ron: 700 },
  { id: "cat_shopping", name: "Shopping", type: "expense", color: "#ec4899", monthly_limit_ron: 800 },
  { id: "cat_health", name: "Health & Pharmacy", type: "expense", color: "#14b8a6", monthly_limit_ron: 500 },
  { id: "cat_subscriptions", name: "Subscriptions", type: "expense", color: "#8b5cf6", monthly_limit_ron: 300 },
  { id: "cat_travel", name: "Travel", type: "expense", color: "#0ea5e9", monthly_limit_ron: 1200 },
  { id: "cat_fees", name: "Bank Fees & Commissions", type: "expense", color: "#ef4444", monthly_limit_ron: 150 },
  { id: "cat_loans", name: "Loans & Debt", type: "expense", color: "#e11d48", monthly_limit_ron: 0 },
  { id: "cat_other", name: "Other", type: "expense", color: "#64748b", monthly_limit_ron: 500 },
];

export const DEFAULT_FX_RATES: Record<string, number> = {
  RON: 1,
  EUR: 4.98,
  USD: 4.62,
  GBP: 5.88,
  CHF: 5.32,
  PLN: 1.15,
  HUF: 0.0124,
  BGN: 2.55,
};

/** Adds a column to an existing SQLite table if it does not already exist. */
async function ensureSqliteColumn(
  db: DbClient,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  const columns = (await db.queryAll<{ name: string }>(`PRAGMA table_info(${table})`)).map(
    (c) => c.name
  );
  if (!columns.includes(column)) {
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function translateSqlitePlaceholders(
  query: string,
  params: unknown[]
): { query: string; params: unknown[] } {
  if (!query.includes("$")) {
    return { query, params };
  }
  let out = "";
  const mappedParams: unknown[] = [];
  let replacedAny = false;
  let i = 0;

  while (i < query.length) {
    const ch = query[i];

    // Single-quoted SQL literal ('...' with '' escapes)
    if (ch === "'") {
      out += ch;
      i += 1;
      while (i < query.length) {
        out += query[i];
        if (query[i] === "'") {
          if (query[i + 1] === "'") {
            out += query[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Double-quoted SQL identifier ("..." with "" escapes)
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < query.length) {
        out += query[i];
        if (query[i] === '"') {
          if (query[i + 1] === '"') {
            out += query[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Line comment (-- ...)
    if (ch === "-" && query[i + 1] === "-") {
      while (i < query.length && query[i] !== "\n") {
        out += query[i];
        i += 1;
      }
      continue;
    }

    // Block comment (/* ... */)
    if (ch === "/" && query[i + 1] === "*") {
      out += "/*";
      i += 2;
      while (i < query.length) {
        if (query[i] === "*" && query[i + 1] === "/") {
          out += "*/";
          i += 2;
          break;
        }
        out += query[i];
        i += 1;
      }
      continue;
    }

    // Positional placeholder ($1, $2, ...)
    if (ch === "$" && i + 1 < query.length && query[i + 1] >= "1" && query[i + 1] <= "9") {
      const prev = i > 0 ? query[i - 1] : "";
      if (!/[a-zA-Z0-9_]/.test(prev)) {
        let j = i + 1;
        while (j < query.length && query[j] >= "0" && query[j] <= "9") {
          j += 1;
        }
        const index = Number.parseInt(query.slice(i + 1, j), 10);
        if (index >= 1 && index <= params.length) {
          out += "?";
          mappedParams.push(params[index - 1]);
          replacedAny = true;
          i = j;
          continue;
        }
      }
    }

    out += ch;
    i += 1;
  }

  return replacedAny ? { query: out, params: mappedParams } : { query, params };
}

/** Opens and initializes the database (PostgreSQL by default, or SQLite for tests) with schema and default seed data. */
export async function createDatabase(connectionUrl?: string): Promise<DbClient> {
  const url = connectionUrl ?? process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
  const dialect: "postgres" | "sqlite" =
    url.startsWith("sqlite:") || url === ":memory:" ? "sqlite" : "postgres";
  const resolvedUrl = url === ":memory:" ? "sqlite://:memory:" : url;

  if (dialect === "sqlite" && resolvedUrl.startsWith("sqlite://") && resolvedUrl !== "sqlite://:memory:") {
    const filePath = resolvedUrl.slice("sqlite://".length);
    if (filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
    }
  }

  const sql = new SQL(resolvedUrl);

  const prepare = (query: string, params: unknown[]) =>
    dialect === "sqlite" ? translateSqlitePlaceholders(query, params) : { query, params };

  const db: DbClient = {
    dialect,
    async queryAll<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
      const prepared = prepare(query, params);
      const rows = await sql.unsafe(prepared.query, prepared.params);
      return Array.from(rows) as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      query: string,
      params: unknown[] = []
    ): Promise<T | null> {
      const prepared = prepare(query, params);
      const rows = await sql.unsafe(prepared.query, prepared.params);
      return (rows[0] as T | undefined) ?? null;
    },
    async execute(query: string, params: unknown[] = []): Promise<void> {
      const prepared = prepare(query, params);
      await sql.unsafe(prepared.query, prepared.params);
    },
    async close(): Promise<void> {
      await sql.close();
    },
  };

  if (dialect === "sqlite") {
    await db.execute("PRAGMA foreign_keys = ON;");
  }

  const tableStatements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS budgets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'RON',
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS budget_members (
      id TEXT PRIMARY KEY,
      budget_id TEXT NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (budget_id, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      active_budget_id TEXT REFERENCES budgets(id) ON DELETE SET NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      is_admin INTEGER NOT NULL DEFAULT 0,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      budget_role TEXT CHECK (budget_role IS NULL OR budget_role IN ('owner', 'editor', 'viewer')),
      invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      expires_at TEXT NOT NULL,
      accepted_at TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      slug TEXT,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
      color TEXT NOT NULL,
      monthly_limit_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS fx_rates (
      currency TEXT PRIMARY KEY,
      rate_to_ron DOUBLE PRECISION NOT NULL,
      rate_date TEXT,
      source TEXT NOT NULL DEFAULT 'seed',
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS fx_rate_history (
      currency TEXT NOT NULL,
      rate_date TEXT NOT NULL,
      rate_to_ron DOUBLE PRECISION NOT NULL,
      multiplier INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'bnr',
      fetched_at TEXT NOT NULL,
      PRIMARY KEY (currency, rate_date)
    )`,
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      card_type TEXT NOT NULL CHECK (card_type IN ('debit', 'credit', 'meal_ticket', 'vacation')),
      bank_name TEXT NOT NULL DEFAULT '',
      last4 TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'RON',
      initial_balance_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      credit_limit_ron DOUBLE PRECISION,
      color TEXT NOT NULL DEFAULT '#6366f1',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS card_transfers (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      from_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      to_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      from_card_name TEXT NOT NULL DEFAULT '',
      to_card_name TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      amount_ron DOUBLE PRECISION NOT NULL,
      fee_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS wallet_balances (
      budget_id TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL,
      initial_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (budget_id, currency)
    )`,
    `CREATE TABLE IF NOT EXISTS currency_exchanges (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      from_source_type TEXT NOT NULL CHECK (from_source_type IN ('wallet', 'card')),
      from_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      from_card_name TEXT NOT NULL DEFAULT '',
      from_currency TEXT NOT NULL DEFAULT 'RON',
      from_amount DOUBLE PRECISION NOT NULL,
      from_amount_ron DOUBLE PRECISION NOT NULL,
      to_source_type TEXT NOT NULL CHECK (to_source_type IN ('wallet', 'card')),
      to_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      to_card_name TEXT NOT NULL DEFAULT '',
      to_currency TEXT NOT NULL DEFAULT 'EUR',
      to_amount DOUBLE PRECISION NOT NULL,
      to_amount_ron DOUBLE PRECISION NOT NULL,
      exchange_rate DOUBLE PRECISION NOT NULL,
      fee_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      merchant TEXT NOT NULL DEFAULT '',
      receipt_date TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'RON',
      subtotal DOUBLE PRECISION,
      tax DOUBLE PRECISION,
      total DOUBLE PRECISION NOT NULL DEFAULT 0,
      total_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      image_path TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      ai_provider TEXT NOT NULL DEFAULT 'manual',
      ai_raw_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS receipt_items (
      id TEXT PRIMARY KEY,
      receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      quantity DOUBLE PRECISION NOT NULL DEFAULT 1,
      unit_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      total_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      category_tag TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS bank_imports (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      bank_name TEXT NOT NULL DEFAULT 'Custom CSV',
      row_count INTEGER NOT NULL DEFAULT 0,
      imported_at TEXT NOT NULL,
      card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      stored_filename TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT 'text/csv',
      file_size INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS bank_entries (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      import_id TEXT NOT NULL REFERENCES bank_imports(id) ON DELETE CASCADE,
      booking_date TEXT NOT NULL,
      description TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
      settled_ron DOUBLE PRECISION NOT NULL,
      original_amount DOUBLE PRECISION,
      original_currency TEXT NOT NULL DEFAULT 'RON',
      fee_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      is_fee_entry INTEGER NOT NULL DEFAULT 0,
      entry_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'ignored')),
      matched_transaction_id TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS loans (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      lender TEXT NOT NULL DEFAULT '',
      loan_type TEXT NOT NULL DEFAULT 'personal' CHECK (loan_type IN ('mortgage', 'personal', 'auto', 'shopping', 'other')),
      schedule_mode TEXT NOT NULL DEFAULT 'generated' CHECK (schedule_mode IN ('generated', 'custom')),
      principal DOUBLE PRECISION NOT NULL,
      currency TEXT NOT NULL DEFAULT 'RON',
      annual_interest_rate DOUBLE PRECISION NOT NULL DEFAULT 0,
      term_months INTEGER NOT NULL DEFAULT 1,
      start_date TEXT NOT NULL,
      due_day INTEGER NOT NULL DEFAULT 1,
      track_payments_from TEXT,
      default_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      default_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      can_be_postponed INTEGER NOT NULL DEFAULT 0,
      max_postpone_days INTEGER,
      color TEXT NOT NULL DEFAULT '#e11d48',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS loan_installments (
      id TEXT PRIMARY KEY,
      loan_id TEXT NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      installment_number INTEGER NOT NULL,
      scheduled_due_date TEXT NOT NULL,
      delayed_due_date TEXT,
      effective_due_date TEXT NOT NULL,
      principal_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      interest_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      fee_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      total_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      remaining_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
      apr_applied DOUBLE PRECISION NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'delayed', 'paid')),
      paid_date TEXT,
      transaction_id TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS loan_rate_changes (
      id TEXT PRIMARY KEY,
      loan_id TEXT NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      effective_from_installment INTEGER NOT NULL,
      effective_date TEXT NOT NULL,
      previous_apr DOUBLE PRECISION NOT NULL DEFAULT 0,
      new_apr DOUBLE PRECISION NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS loan_prepayments (
      id TEXT PRIMARY KEY,
      loan_id TEXT NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      payment_date TEXT NOT NULL,
      amount DOUBLE PRECISION NOT NULL,
      fee_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      strategy TEXT NOT NULL DEFAULT 'reduce_term' CHECK (strategy IN ('reduce_term', 'reduce_installment', 'reduce_next_installments')),
      kind TEXT NOT NULL DEFAULT 'repayment' CHECK (kind IN ('repayment', 'storno')),
      months_saved INTEGER NOT NULL DEFAULT 0,
      interest_saved DOUBLE PRECISION NOT NULL DEFAULT 0,
      card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      transaction_id TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS recurring_expenses (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'expense' CHECK (type IN ('income', 'expense')),
      name TEXT NOT NULL,
      merchant TEXT NOT NULL DEFAULT '',
      expense_type TEXT NOT NULL DEFAULT 'subscription' CHECK (expense_type IN ('subscription', 'rent', 'tax', 'service_charge', 'hoa', 'utility', 'insurance', 'other')),
      income_type TEXT NOT NULL DEFAULT 'salary' CHECK (income_type IN ('salary', 'freelance', 'bonus', 'rental', 'dividend', 'pension', 'other')),
      is_variable INTEGER NOT NULL DEFAULT 0,
      amount DOUBLE PRECISION NOT NULL,
      currency TEXT NOT NULL DEFAULT 'RON',
      frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
      billing_day INTEGER NOT NULL DEFAULT 1,
      start_date TEXT NOT NULL,
      end_date TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      default_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      default_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      can_be_postponed INTEGER NOT NULL DEFAULT 0,
      max_postpone_days INTEGER,
      color TEXT NOT NULL DEFAULT '#6366f1',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS recurring_occurrences (
      id TEXT PRIMARY KEY,
      recurring_expense_id TEXT NOT NULL REFERENCES recurring_expenses(id) ON DELETE CASCADE,
      period_month TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'simulated' CHECK (status IN ('simulated', 'billed', 'skipped')),
      billed_amount DOUBLE PRECISION,
      billed_date TEXT,
      settled_date TEXT,
      billed_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      billed_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      billed_commission_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      transaction_id TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (recurring_expense_id, period_month)
    )`,
    `CREATE TABLE IF NOT EXISTS personal_loans (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      direction TEXT NOT NULL CHECK (direction IN ('lent', 'borrowed')),
      person_name TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      principal DOUBLE PRECISION NOT NULL,
      currency TEXT NOT NULL DEFAULT 'RON',
      loan_date TEXT NOT NULL,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'forgiven')),
      settled_date TEXT,
      default_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      default_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      initial_transaction_id TEXT,
      color TEXT NOT NULL DEFAULT '#10b981',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS personal_loan_payments (
      id TEXT PRIMARY KEY,
      personal_loan_id TEXT NOT NULL REFERENCES personal_loans(id) ON DELETE CASCADE,
      payment_date TEXT NOT NULL,
      amount DOUBLE PRECISION NOT NULL,
      card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      commission_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      transaction_id TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      merchant TEXT NOT NULL DEFAULT '',
      category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      original_amount DOUBLE PRECISION NOT NULL,
      original_currency TEXT NOT NULL DEFAULT 'RON',
      amount_ron DOUBLE PRECISION NOT NULL,
      exchange_rate DOUBLE PRECISION NOT NULL DEFAULT 1,
      exchange_rate_source TEXT NOT NULL DEFAULT 'manual',
      exchange_rate_date TEXT,
      commission_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      total_ron DOUBLE PRECISION NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'receipt', 'bank_import')),
      reconciliation_status TEXT NOT NULL DEFAULT 'unmatched' CHECK (reconciliation_status IN ('unmatched', 'matched')),
      receipt_id TEXT REFERENCES receipts(id) ON DELETE SET NULL,
      bank_entry_id TEXT REFERENCES bank_entries(id) ON DELETE SET NULL,
      loan_id TEXT REFERENCES loans(id) ON DELETE SET NULL,
      loan_installment_id TEXT,
      loan_prepayment_id TEXT,
      recurring_expense_id TEXT REFERENCES recurring_expenses(id) ON DELETE SET NULL,
      recurring_occurrence_id TEXT,
      personal_loan_id TEXT REFERENCES personal_loans(id) ON DELETE SET NULL,
      personal_loan_payment_id TEXT,
      is_unsettled INTEGER NOT NULL DEFAULT 0,
      billed_date TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS ai_usage_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      budget_id TEXT REFERENCES budgets(id) ON DELETE SET NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      feature TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'success',
      error_message TEXT NOT NULL DEFAULT '',
      rate_limit_remaining_requests TEXT,
      rate_limit_limit_requests TEXT,
      rate_limit_remaining_tokens TEXT,
      rate_limit_limit_tokens TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS loan_ai_memory (
      id TEXT PRIMARY KEY,
      budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
      raw_lender_key TEXT NOT NULL,
      canonical_lender TEXT NOT NULL,
      loan_type TEXT NOT NULL DEFAULT 'personal',
      currency TEXT NOT NULL DEFAULT 'RON',
      due_day INTEGER,
      default_card_id TEXT,
      default_category_id TEXT,
      color TEXT,
      track_from_mode TEXT NOT NULL DEFAULT 'none',
      source_parser TEXT NOT NULL DEFAULT 'ai',
      raw_name TEXT NOT NULL DEFAULT '',
      saved_name TEXT NOT NULL DEFAULT '',
      had_paid_installments INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
  ];

  for (const stmt of tableStatements) {
    await db.execute(stmt);
  }

  if (dialect === "postgres") {
    const alterStatements = [
      "ALTER TABLE fx_rates ADD COLUMN IF NOT EXISTS rate_date TEXT",
      "ALTER TABLE fx_rates ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'seed'",
      "ALTER TABLE categories ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE categories ADD COLUMN IF NOT EXISTS slug TEXT",
      "ALTER TABLE cards ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE cards ADD COLUMN IF NOT EXISTS owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL",
      "ALTER TABLE card_transfers ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE wallet_balances ADD COLUMN IF NOT EXISTS budget_id TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE currency_exchanges ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE receipts ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE bank_imports ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE bank_entries ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE bank_entries DROP CONSTRAINT IF EXISTS bank_entries_entry_hash_key",
      "ALTER TABLE loans ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE recurring_expenses ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL",
      "ALTER TABLE loan_ai_memory ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE",
      "ALTER TABLE ai_usage_logs ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE SET NULL",
      "ALTER TABLE ai_usage_logs ADD COLUMN IF NOT EXISTS budget_id TEXT REFERENCES budgets(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exchange_rate_source TEXT NOT NULL DEFAULT 'manual'",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exchange_rate_date TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS card_id TEXT REFERENCES cards(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS loan_id TEXT REFERENCES loans(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS loan_installment_id TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS loan_prepayment_id TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_expense_id TEXT REFERENCES recurring_expenses(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_occurrence_id TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS personal_loan_id TEXT REFERENCES personal_loans(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS personal_loan_payment_id TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_unsettled INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS billed_date TEXT",
      "ALTER TABLE recurring_expenses ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'expense' CHECK (type IN ('income', 'expense'))",
      "ALTER TABLE recurring_expenses ADD COLUMN IF NOT EXISTS income_type TEXT NOT NULL DEFAULT 'salary' CHECK (income_type IN ('salary', 'freelance', 'bonus', 'rental', 'dividend', 'pension', 'other'))",
      "ALTER TABLE recurring_occurrences ADD COLUMN IF NOT EXISTS settled_date TEXT",
      "ALTER TABLE recurring_occurrences ADD COLUMN IF NOT EXISTS billed_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL",
      "ALTER TABLE recurring_occurrences ADD COLUMN IF NOT EXISTS billed_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL",
      "ALTER TABLE recurring_occurrences ADD COLUMN IF NOT EXISTS billed_commission_ron DOUBLE PRECISION NOT NULL DEFAULT 0",
      "ALTER TABLE bank_imports ADD COLUMN IF NOT EXISTS card_id TEXT REFERENCES cards(id) ON DELETE SET NULL",
      "ALTER TABLE bank_imports ADD COLUMN IF NOT EXISTS stored_filename TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE bank_imports ADD COLUMN IF NOT EXISTS mime_type TEXT NOT NULL DEFAULT 'text/csv'",
      "ALTER TABLE bank_imports ADD COLUMN IF NOT EXISTS file_size INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE loans ADD COLUMN IF NOT EXISTS track_payments_from TEXT",
      "ALTER TABLE loans ADD COLUMN IF NOT EXISTS can_be_postponed INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE loans ADD COLUMN IF NOT EXISTS max_postpone_days INTEGER",
      "ALTER TABLE recurring_expenses ADD COLUMN IF NOT EXISTS can_be_postponed INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE recurring_expenses ADD COLUMN IF NOT EXISTS max_postpone_days INTEGER",
      "ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_card_type_check",
      "ALTER TABLE cards ADD CONSTRAINT cards_card_type_check CHECK (card_type IN ('debit', 'credit', 'meal_ticket', 'vacation'))",
      "ALTER TABLE loan_prepayments ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'repayment'",
      "ALTER TABLE loan_prepayments DROP CONSTRAINT IF EXISTS loan_prepayments_kind_check",
      "ALTER TABLE loan_prepayments ADD CONSTRAINT loan_prepayments_kind_check CHECK (kind IN ('repayment', 'storno'))",
      "ALTER TABLE loan_prepayments DROP CONSTRAINT IF EXISTS loan_prepayments_strategy_check",
      "ALTER TABLE loan_prepayments ADD CONSTRAINT loan_prepayments_strategy_check CHECK (strategy IN ('reduce_term', 'reduce_installment', 'reduce_next_installments'))",
    ];
    for (const stmt of alterStatements) {
      await db.execute(stmt);
    }

    const walletPkCols = await db.queryAll<{ column_name: string }>(
      `SELECT kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
       WHERE tc.table_name = 'wallet_balances'
         AND tc.table_schema = current_schema()
         AND tc.constraint_type = 'PRIMARY KEY'`
    );
    if (walletPkCols.length > 0 && !walletPkCols.some((c) => c.column_name === "budget_id")) {
      await db.execute("ALTER TABLE wallet_balances DROP CONSTRAINT IF EXISTS wallet_balances_pkey");
      await db.execute("ALTER TABLE wallet_balances ADD PRIMARY KEY (budget_id, currency)");
    }
  } else {
    await ensureSqliteColumn(db, "fx_rates", "rate_date", "TEXT");
    await ensureSqliteColumn(db, "fx_rates", "source", "TEXT NOT NULL DEFAULT 'seed'");
    await ensureSqliteColumn(
      db,
      "categories",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(db, "categories", "slug", "TEXT");
    await ensureSqliteColumn(
      db,
      "cards",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "cards",
      "owner_user_id",
      "TEXT REFERENCES users(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(
      db,
      "card_transfers",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "currency_exchanges",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "receipts",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "bank_imports",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "bank_entries",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "loans",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "recurring_expenses",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "transactions",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "transactions",
      "created_by_user_id",
      "TEXT REFERENCES users(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(
      db,
      "loan_ai_memory",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE CASCADE"
    );
    await ensureSqliteColumn(
      db,
      "ai_usage_logs",
      "user_id",
      "TEXT REFERENCES users(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(
      db,
      "ai_usage_logs",
      "budget_id",
      "TEXT REFERENCES budgets(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(
      db,
      "transactions",
      "exchange_rate_source",
      "TEXT NOT NULL DEFAULT 'manual'"
    );
    await ensureSqliteColumn(db, "transactions", "exchange_rate_date", "TEXT");
    await ensureSqliteColumn(
      db,
      "transactions",
      "card_id",
      "TEXT REFERENCES cards(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(
      db,
      "transactions",
      "loan_id",
      "TEXT REFERENCES loans(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(db, "transactions", "loan_installment_id", "TEXT");
    await ensureSqliteColumn(db, "transactions", "loan_prepayment_id", "TEXT");
    await ensureSqliteColumn(
      db,
      "transactions",
      "recurring_expense_id",
      "TEXT REFERENCES recurring_expenses(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(db, "transactions", "recurring_occurrence_id", "TEXT");
    await ensureSqliteColumn(
      db,
      "transactions",
      "personal_loan_id",
      "TEXT REFERENCES personal_loans(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(db, "transactions", "personal_loan_payment_id", "TEXT");
    await ensureSqliteColumn(db, "transactions", "is_unsettled", "INTEGER NOT NULL DEFAULT 0");
    await ensureSqliteColumn(db, "transactions", "billed_date", "TEXT");
    await ensureSqliteColumn(
      db,
      "recurring_expenses",
      "type",
      "TEXT NOT NULL DEFAULT 'expense' CHECK (type IN ('income', 'expense'))"
    );
    await ensureSqliteColumn(
      db,
      "recurring_expenses",
      "income_type",
      "TEXT NOT NULL DEFAULT 'salary' CHECK (income_type IN ('salary', 'freelance', 'bonus', 'rental', 'dividend', 'pension', 'other'))"
    );
    await ensureSqliteColumn(db, "recurring_occurrences", "settled_date", "TEXT");
    await ensureSqliteColumn(
      db,
      "recurring_occurrences",
      "billed_card_id",
      "TEXT REFERENCES cards(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(
      db,
      "recurring_occurrences",
      "billed_category_id",
      "TEXT REFERENCES categories(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(
      db,
      "recurring_occurrences",
      "billed_commission_ron",
      "DOUBLE PRECISION NOT NULL DEFAULT 0"
    );
    await ensureSqliteColumn(
      db,
      "bank_imports",
      "card_id",
      "TEXT REFERENCES cards(id) ON DELETE SET NULL"
    );
    await ensureSqliteColumn(db, "bank_imports", "stored_filename", "TEXT NOT NULL DEFAULT ''");
    await ensureSqliteColumn(db, "bank_imports", "mime_type", "TEXT NOT NULL DEFAULT 'text/csv'");
    await ensureSqliteColumn(db, "bank_imports", "file_size", "INTEGER NOT NULL DEFAULT 0");
    await ensureSqliteColumn(db, "receipt_items", "sort_order", "INTEGER NOT NULL DEFAULT 0");
    await ensureSqliteColumn(db, "loans", "track_payments_from", "TEXT");
    await ensureSqliteColumn(db, "loans", "can_be_postponed", "INTEGER NOT NULL DEFAULT 0");
    await ensureSqliteColumn(db, "loans", "max_postpone_days", "INTEGER");
    await ensureSqliteColumn(db, "recurring_expenses", "can_be_postponed", "INTEGER NOT NULL DEFAULT 0");
    await ensureSqliteColumn(db, "recurring_expenses", "max_postpone_days", "INTEGER");

    const cardsSchema = await db.queryOne<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cards'"
    );
    if (
      cardsSchema?.sql &&
      (!cardsSchema.sql.includes("'meal_ticket'") || !cardsSchema.sql.includes("'vacation'"))
    ) {
      await db.execute("PRAGMA foreign_keys = OFF");
      await db.execute(`CREATE TABLE cards_new (
        id TEXT PRIMARY KEY,
        budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
        owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        card_type TEXT NOT NULL CHECK (card_type IN ('debit', 'credit', 'meal_ticket', 'vacation')),
        bank_name TEXT NOT NULL DEFAULT '',
        last4 TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL DEFAULT 'RON',
        initial_balance_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
        credit_limit_ron DOUBLE PRECISION,
        color TEXT NOT NULL DEFAULT '#6366f1',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      await db.execute(
        `INSERT INTO cards_new (
          id, budget_id, owner_user_id, name, card_type, bank_name, last4, currency,
          initial_balance_ron, credit_limit_ron, color, created_at, updated_at
        )
        SELECT
          id, budget_id, owner_user_id, name, card_type, bank_name, last4, currency,
          initial_balance_ron, credit_limit_ron, color, created_at, updated_at
        FROM cards`
      );
      await db.execute("DROP TABLE cards");
      await db.execute("ALTER TABLE cards_new RENAME TO cards");
      await db.execute("PRAGMA foreign_keys = ON");
    }

    const walletCols = (
      await db.queryAll<{ name: string }>("PRAGMA table_info(wallet_balances)")
    ).map((c) => c.name);
    if (!walletCols.includes("budget_id")) {
      await db.execute("PRAGMA foreign_keys = OFF");
      await db.execute(`CREATE TABLE wallet_balances_new (
        budget_id TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL,
        initial_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (budget_id, currency)
      )`);
      await db.execute(
        `INSERT INTO wallet_balances_new (budget_id, currency, initial_balance, notes, updated_at)
         SELECT '', currency, initial_balance, notes, updated_at FROM wallet_balances`
      );
      await db.execute("DROP TABLE wallet_balances");
      await db.execute("ALTER TABLE wallet_balances_new RENAME TO wallet_balances");
      await db.execute("PRAGMA foreign_keys = ON");
    }

    const bankEntriesSchema = await db.queryOne<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bank_entries'"
    );
    if (
      bankEntriesSchema?.sql &&
      /entry_hash\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(bankEntriesSchema.sql)
    ) {
      await db.execute("PRAGMA foreign_keys = OFF");
      await db.execute(`CREATE TABLE bank_entries_new (
        id TEXT PRIMARY KEY,
        budget_id TEXT REFERENCES budgets(id) ON DELETE CASCADE,
        import_id TEXT NOT NULL REFERENCES bank_imports(id) ON DELETE CASCADE,
        booking_date TEXT NOT NULL,
        description TEXT NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
        settled_ron DOUBLE PRECISION NOT NULL,
        original_amount DOUBLE PRECISION,
        original_currency TEXT NOT NULL DEFAULT 'RON',
        fee_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
        is_fee_entry INTEGER NOT NULL DEFAULT 0,
        entry_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'ignored')),
        matched_transaction_id TEXT,
        raw_json TEXT,
        created_at TEXT NOT NULL
      )`);
      await db.execute(
        `INSERT INTO bank_entries_new (
          id, budget_id, import_id, booking_date, description, direction, settled_ron,
          original_amount, original_currency, fee_ron, is_fee_entry, entry_hash,
          status, matched_transaction_id, raw_json, created_at
        )
        SELECT
          id, budget_id, import_id, booking_date, description, direction, settled_ron,
          original_amount, original_currency, fee_ron, is_fee_entry, entry_hash,
          status, matched_transaction_id, raw_json, created_at
        FROM bank_entries`
      );
      await db.execute("DROP TABLE bank_entries");
      await db.execute("ALTER TABLE bank_entries_new RENAME TO bank_entries");
      await db.execute("PRAGMA foreign_keys = ON");
    }

    await ensureSqliteColumn(
      db,
      "loan_prepayments",
      "kind",
      "TEXT NOT NULL DEFAULT 'repayment'"
    );

    const loanPrepaymentsSchema = await db.queryOne<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'loan_prepayments'"
    );
    if (
      loanPrepaymentsSchema?.sql &&
      (!loanPrepaymentsSchema.sql.includes("'reduce_next_installments'") ||
        !loanPrepaymentsSchema.sql.includes("'storno'"))
    ) {
      await db.execute("PRAGMA foreign_keys = OFF");
      await db.execute(`CREATE TABLE loan_prepayments_new (
        id TEXT PRIMARY KEY,
        loan_id TEXT NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
        payment_date TEXT NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        fee_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        strategy TEXT NOT NULL DEFAULT 'reduce_term' CHECK (strategy IN ('reduce_term', 'reduce_installment', 'reduce_next_installments')),
        kind TEXT NOT NULL DEFAULT 'repayment' CHECK (kind IN ('repayment', 'storno')),
        months_saved INTEGER NOT NULL DEFAULT 0,
        interest_saved DOUBLE PRECISION NOT NULL DEFAULT 0,
        card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
        transaction_id TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )`);
      await db.execute(
        `INSERT INTO loan_prepayments_new (
          id, loan_id, payment_date, amount, fee_amount, strategy, kind,
          months_saved, interest_saved, card_id, transaction_id, notes, created_at
        )
        SELECT
          id, loan_id, payment_date, amount, fee_amount, strategy, COALESCE(kind, 'repayment'),
          months_saved, interest_saved, card_id, transaction_id, notes, created_at
        FROM loan_prepayments`
      );
      await db.execute("DROP TABLE loan_prepayments");
      await db.execute("ALTER TABLE loan_prepayments_new RENAME TO loan_prepayments");
      await db.execute("PRAGMA foreign_keys = ON");
    }
  }

  await db.execute(
    "UPDATE categories SET slug = id WHERE slug IS NULL AND id LIKE 'cat_%'"
  );

  await db.execute(
    "UPDATE recurring_occurrences SET settled_date = billed_date WHERE status = 'billed' AND transaction_id IS NOT NULL AND settled_date IS NULL"
  );

  const indexStatements = [
    "CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)",
    "CREATE INDEX IF NOT EXISTS idx_budget_members_user ON budget_members(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_budget_members_budget ON budget_members(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_invitations_email ON invitations(email)",
    "CREATE INDEX IF NOT EXISTS idx_categories_budget ON categories(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_cards_budget ON cards(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_card_transfers_budget ON card_transfers(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_currency_exchanges_budget ON currency_exchanges(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_receipts_budget ON receipts(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_bank_imports_budget ON bank_imports(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_bank_entries_budget ON bank_entries(budget_id)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_entries_budget_hash ON bank_entries(budget_id, entry_hash)",
    "CREATE INDEX IF NOT EXISTS idx_loans_budget ON loans(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_recurring_expenses_budget ON recurring_expenses(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_budget ON transactions(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_loan_ai_memory_budget ON loan_ai_memory(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_fx_rate_history_date ON fx_rate_history(rate_date DESC)",
    "CREATE INDEX IF NOT EXISTS idx_fx_rate_history_currency_date ON fx_rate_history(currency, rate_date DESC)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_card ON transactions(card_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_loan ON transactions(loan_id)",
    "CREATE INDEX IF NOT EXISTS idx_bank_imports_card ON bank_imports(card_id)",
    "CREATE INDEX IF NOT EXISTS idx_bank_entries_date ON bank_entries(booking_date)",
    "CREATE INDEX IF NOT EXISTS idx_bank_entries_status ON bank_entries(status)",
    "CREATE INDEX IF NOT EXISTS idx_receipt_items_receipt ON receipt_items(receipt_id)",
    "CREATE INDEX IF NOT EXISTS idx_card_transfers_date ON card_transfers(date)",
    "CREATE INDEX IF NOT EXISTS idx_currency_exchanges_date ON currency_exchanges(date)",
    "CREATE INDEX IF NOT EXISTS idx_currency_exchanges_from_card ON currency_exchanges(from_card_id)",
    "CREATE INDEX IF NOT EXISTS idx_currency_exchanges_to_card ON currency_exchanges(to_card_id)",
    "CREATE INDEX IF NOT EXISTS idx_loan_installments_loan ON loan_installments(loan_id)",
    "CREATE INDEX IF NOT EXISTS idx_loan_installments_due ON loan_installments(effective_due_date)",
    "CREATE INDEX IF NOT EXISTS idx_loan_installments_status ON loan_installments(status)",
    "CREATE INDEX IF NOT EXISTS idx_loan_rate_changes_loan ON loan_rate_changes(loan_id)",
    "CREATE INDEX IF NOT EXISTS idx_loan_prepayments_loan ON loan_prepayments(loan_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_recurring ON transactions(recurring_expense_id)",
    "CREATE INDEX IF NOT EXISTS idx_recurring_expenses_type ON recurring_expenses(type)",
    "CREATE INDEX IF NOT EXISTS idx_recurring_occurrences_expense ON recurring_occurrences(recurring_expense_id)",
    "CREATE INDEX IF NOT EXISTS idx_recurring_occurrences_due ON recurring_occurrences(due_date)",
    "CREATE INDEX IF NOT EXISTS idx_recurring_occurrences_status ON recurring_occurrences(status)",
    "CREATE INDEX IF NOT EXISTS idx_personal_loans_budget ON personal_loans(budget_id)",
    "CREATE INDEX IF NOT EXISTS idx_personal_loans_direction ON personal_loans(direction)",
    "CREATE INDEX IF NOT EXISTS idx_personal_loans_status ON personal_loans(status)",
    "CREATE INDEX IF NOT EXISTS idx_personal_loan_payments_loan ON personal_loan_payments(personal_loan_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_personal_loan ON transactions(personal_loan_id)",
    "CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_provider_created ON ai_usage_logs(provider, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_loan_ai_memory_lender ON loan_ai_memory(raw_lender_key, canonical_lender)",
  ];

  for (const stmt of indexStatements) {
    await db.execute(stmt);
  }

  const now = new Date().toISOString();

  const [categoryCount, userCount] = await Promise.all([
    db.queryOne<{ count: number }>(
      "SELECT CAST(COUNT(*) AS INTEGER) as count FROM categories"
    ),
    db.queryOne<{ count: number }>(
      "SELECT CAST(COUNT(*) AS INTEGER) as count FROM users"
    ),
  ]);
  if ((!categoryCount || categoryCount.count === 0) && (!userCount || userCount.count === 0)) {
    for (const cat of DEFAULT_CATEGORIES) {
      await db.execute(
        "INSERT INTO categories (id, budget_id, slug, name, type, color, monthly_limit_ron, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [cat.id, null, cat.id, cat.name, cat.type, cat.color, cat.monthly_limit_ron, now]
      );
    }
  }

  for (const [currency, rate] of Object.entries(DEFAULT_FX_RATES)) {
    const source = currency === "RON" ? "ron" : "seed";
    await db.execute(
      "INSERT INTO fx_rates (currency, rate_to_ron, source, updated_at) VALUES ($1, $2, $3, $4) ON CONFLICT (currency) DO NOTHING",
      [currency, rate, source, now]
    );
  }

  return db;
}

/** Seeds the default category set for a newly created budget. */
export async function seedDefaultCategoriesForBudget(
  db: DbClient,
  budgetId: string,
  useCanonicalIds = false
): Promise<void> {
  const now = new Date().toISOString();
  for (const cat of DEFAULT_CATEGORIES) {
    const id = useCanonicalIds ? cat.id : newId("cat");
    await db.execute(
      `INSERT INTO categories (id, budget_id, slug, name, type, color, monthly_limit_ron, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [id, budgetId, cat.id, cat.name, cat.type, cat.color, cat.monthly_limit_ron, now]
    );
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}
