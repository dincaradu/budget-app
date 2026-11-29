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

export interface CategoryRow {
  id: string;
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

  const db: DbClient = {
    dialect,
    async queryAll<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
      const rows = await sql.unsafe(query, params);
      return Array.from(rows) as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      query: string,
      params: unknown[] = []
    ): Promise<T | null> {
      const rows = await sql.unsafe(query, params);
      return (rows[0] as T | undefined) ?? null;
    },
    async execute(query: string, params: unknown[] = []): Promise<void> {
      await sql.unsafe(query, params);
    },
    async close(): Promise<void> {
      await sql.close();
    },
  };

  if (dialect === "sqlite") {
    await db.execute("PRAGMA foreign_keys = ON;");
  }

  const tableStatements = [
    `CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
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
      currency TEXT PRIMARY KEY,
      initial_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS currency_exchanges (
      id TEXT PRIMARY KEY,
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
      import_id TEXT NOT NULL REFERENCES bank_imports(id) ON DELETE CASCADE,
      booking_date TEXT NOT NULL,
      description TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
      settled_ron DOUBLE PRECISION NOT NULL,
      original_amount DOUBLE PRECISION,
      original_currency TEXT NOT NULL DEFAULT 'RON',
      fee_ron DOUBLE PRECISION NOT NULL DEFAULT 0,
      is_fee_entry INTEGER NOT NULL DEFAULT 0,
      entry_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'ignored')),
      matched_transaction_id TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS loans (
      id TEXT PRIMARY KEY,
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
      strategy TEXT NOT NULL DEFAULT 'reduce_term' CHECK (strategy IN ('reduce_term', 'reduce_installment')),
      months_saved INTEGER NOT NULL DEFAULT 0,
      interest_saved DOUBLE PRECISION NOT NULL DEFAULT 0,
      card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      transaction_id TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS recurring_expenses (
      id TEXT PRIMARY KEY,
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
    `CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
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
      is_unsettled INTEGER NOT NULL DEFAULT 0,
      billed_date TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS ai_usage_logs (
      id TEXT PRIMARY KEY,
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
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exchange_rate_source TEXT NOT NULL DEFAULT 'manual'",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exchange_rate_date TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS card_id TEXT REFERENCES cards(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS loan_id TEXT REFERENCES loans(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS loan_installment_id TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS loan_prepayment_id TEXT",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_expense_id TEXT REFERENCES recurring_expenses(id) ON DELETE SET NULL",
      "ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_occurrence_id TEXT",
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
      "ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_card_type_check",
      "ALTER TABLE cards ADD CONSTRAINT cards_card_type_check CHECK (card_type IN ('debit', 'credit', 'meal_ticket', 'vacation'))",
    ];
    for (const stmt of alterStatements) {
      await db.execute(stmt);
    }
  } else {
    await ensureSqliteColumn(db, "fx_rates", "rate_date", "TEXT");
    await ensureSqliteColumn(db, "fx_rates", "source", "TEXT NOT NULL DEFAULT 'seed'");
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
          id, name, card_type, bank_name, last4, currency,
          initial_balance_ron, credit_limit_ron, color, created_at, updated_at
        )
        SELECT
          id, name, card_type, bank_name, last4, currency,
          initial_balance_ron, credit_limit_ron, color, created_at, updated_at
        FROM cards`
      );
      await db.execute("DROP TABLE cards");
      await db.execute("ALTER TABLE cards_new RENAME TO cards");
      await db.execute("PRAGMA foreign_keys = ON");
    }
  }

  await db.execute(
    "UPDATE recurring_occurrences SET settled_date = billed_date WHERE status = 'billed' AND transaction_id IS NOT NULL AND settled_date IS NULL"
  );

  const indexStatements = [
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
    "CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_provider_created ON ai_usage_logs(provider, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_loan_ai_memory_lender ON loan_ai_memory(raw_lender_key, canonical_lender)",
  ];

  for (const stmt of indexStatements) {
    await db.execute(stmt);
  }

  const now = new Date().toISOString();

  const categoryCount = await db.queryOne<{ count: number }>(
    "SELECT CAST(COUNT(*) AS INTEGER) as count FROM categories"
  );
  if (!categoryCount || categoryCount.count === 0) {
    for (const cat of DEFAULT_CATEGORIES) {
      await db.execute(
        "INSERT INTO categories (id, name, type, color, monthly_limit_ron, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [cat.id, cat.name, cat.type, cat.color, cat.monthly_limit_ron, now]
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

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}
