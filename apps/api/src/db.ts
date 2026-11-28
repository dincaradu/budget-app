import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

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
  updated_at: string;
}

export interface CardRow {
  id: string;
  name: string;
  card_type: "debit" | "credit";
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
function ensureColumn(db: Database, table: string, column: string, definition: string): void {
  const columns = db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => c.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/** Opens and initializes the SQLite database with schema and default seed data. */
export function createDatabase(dbPath?: string): Database {
  const resolvedPath =
    dbPath ?? process.env.BUDGET_DB_PATH ?? resolve(import.meta.dir, "../data/budget.db");

  if (resolvedPath !== ":memory:") {
    mkdirSync(dirname(resolvedPath), { recursive: true });
  }

  const db = new Database(resolvedPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
      color TEXT NOT NULL,
      monthly_limit_ron REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fx_rates (
      currency TEXT PRIMARY KEY,
      rate_to_ron REAL NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      card_type TEXT NOT NULL CHECK (card_type IN ('debit', 'credit')),
      bank_name TEXT NOT NULL DEFAULT '',
      last4 TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'RON',
      initial_balance_ron REAL NOT NULL DEFAULT 0,
      credit_limit_ron REAL,
      color TEXT NOT NULL DEFAULT '#6366f1',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS card_transfers (
      id TEXT PRIMARY KEY,
      from_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      to_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      from_card_name TEXT NOT NULL DEFAULT '',
      to_card_name TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      amount_ron REAL NOT NULL,
      fee_ron REAL NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY,
      merchant TEXT NOT NULL DEFAULT '',
      receipt_date TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'RON',
      subtotal REAL,
      tax REAL,
      total REAL NOT NULL DEFAULT 0,
      total_ron REAL NOT NULL DEFAULT 0,
      image_path TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      ai_provider TEXT NOT NULL DEFAULT 'manual',
      ai_raw_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS receipt_items (
      id TEXT PRIMARY KEY,
      receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      total_price REAL NOT NULL DEFAULT 0,
      category_tag TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS bank_imports (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      bank_name TEXT NOT NULL DEFAULT 'Custom CSV',
      row_count INTEGER NOT NULL DEFAULT 0,
      imported_at TEXT NOT NULL,
      card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      stored_filename TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT 'text/csv',
      file_size INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS bank_entries (
      id TEXT PRIMARY KEY,
      import_id TEXT NOT NULL REFERENCES bank_imports(id) ON DELETE CASCADE,
      booking_date TEXT NOT NULL,
      description TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
      settled_ron REAL NOT NULL,
      original_amount REAL,
      original_currency TEXT NOT NULL DEFAULT 'RON',
      fee_ron REAL NOT NULL DEFAULT 0,
      is_fee_entry INTEGER NOT NULL DEFAULT 0,
      entry_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'ignored')),
      matched_transaction_id TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      merchant TEXT NOT NULL DEFAULT '',
      category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
      original_amount REAL NOT NULL,
      original_currency TEXT NOT NULL DEFAULT 'RON',
      amount_ron REAL NOT NULL,
      exchange_rate REAL NOT NULL DEFAULT 1,
      commission_ron REAL NOT NULL DEFAULT 0,
      total_ron REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'receipt', 'bank_import')),
      reconciliation_status TEXT NOT NULL DEFAULT 'unmatched' CHECK (reconciliation_status IN ('unmatched', 'matched')),
      receipt_id TEXT REFERENCES receipts(id) ON DELETE SET NULL,
      bank_entry_id TEXT REFERENCES bank_entries(id) ON DELETE SET NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  ensureColumn(db, "transactions", "card_id", "TEXT REFERENCES cards(id) ON DELETE SET NULL");
  ensureColumn(db, "bank_imports", "card_id", "TEXT REFERENCES cards(id) ON DELETE SET NULL");
  ensureColumn(db, "bank_imports", "stored_filename", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "bank_imports", "mime_type", "TEXT NOT NULL DEFAULT 'text/csv'");
  ensureColumn(db, "bank_imports", "file_size", "INTEGER NOT NULL DEFAULT 0");

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
    CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_card ON transactions(card_id);
    CREATE INDEX IF NOT EXISTS idx_bank_imports_card ON bank_imports(card_id);
    CREATE INDEX IF NOT EXISTS idx_bank_entries_date ON bank_entries(booking_date);
    CREATE INDEX IF NOT EXISTS idx_bank_entries_status ON bank_entries(status);
    CREATE INDEX IF NOT EXISTS idx_receipt_items_receipt ON receipt_items(receipt_id);
    CREATE INDEX IF NOT EXISTS idx_card_transfers_date ON card_transfers(date);
  `);

  const now = new Date().toISOString();

  const categoryCount = db.query<{ count: number }, []>("SELECT COUNT(*) as count FROM categories").get();
  if (!categoryCount || categoryCount.count === 0) {
    const insertCategory = db.prepare(
      "INSERT INTO categories (id, name, type, color, monthly_limit_ron, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const cat of DEFAULT_CATEGORIES) {
      insertCategory.run(cat.id, cat.name, cat.type, cat.color, cat.monthly_limit_ron, now);
    }
  }

  const insertRate = db.prepare(
    "INSERT OR IGNORE INTO fx_rates (currency, rate_to_ron, updated_at) VALUES (?, ?, ?)"
  );
  for (const [currency, rate] of Object.entries(DEFAULT_FX_RATES)) {
    insertRate.run(currency, rate, now);
  }

  return db;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}
