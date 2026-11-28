import { cors } from "@elysiajs/cors";
import { Elysia, t } from "elysia";
import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createDatabase, newId } from "./db";
import { computeTotalRon, normalizeToRon, round2, round4 } from "./services/currency";
import {
  inferColumnMapping,
  normalizeBankRows,
  parseCsvText,
  type ColumnMapping,
} from "./services/csv";
import { findMatchSuggestions, type BankEntryRecord } from "./services/reconciliation";
import { parseReceiptWithAi } from "./services/receiptAi";

export interface AppOptions {
  uploadsDir?: string;
}

const TRANSACTION_LEDGER_CTE = `
  WITH ledger AS (
    SELECT t.*,
           ROUND(
             SUM(CASE WHEN t.type = 'income' THEN t.total_ron ELSE -t.total_ron END)
             OVER (
               ORDER BY t.date ASC, t.created_at ASC, t.id ASC
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
             ),
             2
           ) as balance_after_ron
    FROM transactions t
  )
`;

function hashBankEntry(
  bookingDate: string,
  direction: string,
  settledRon: number,
  description: string,
  occurrenceIndex: number
): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(`${bookingDate}|${direction}|${settledRon.toFixed(2)}|${description}|${occurrenceIndex}`);
  return hasher.digest("hex");
}

function getAllDaysInMonth(month: string): string[] {
  const [yStr, mStr] = month.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m || m < 1 || m > 12) return [];
  const days = new Date(y, m, 0).getDate();
  const out: string[] = [];
  for (let d = 1; d <= days; d++) {
    out.push(`${yStr}-${mStr.padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }
  return out;
}

function getRecentMonths(endMonth: string, count: number): string[] {
  const [yStr, mStr] = endMonth.split("-");
  let year = Number(yStr);
  let month = Number(mStr);
  if (!year || !month) {
    const now = new Date();
    year = now.getFullYear();
    month = now.getMonth() + 1;
  }
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(year, month - 1 - i, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    result.push(`${y}-${m}`);
  }
  return result;
}

/** Creates the configured Elysia application instance. */
export function createApp(dbInstance?: Database, options?: AppOptions) {
  const db = dbInstance ?? createDatabase();
  const uploadsDir =
    options?.uploadsDir ?? resolve(import.meta.dir, "../uploads/receipts");
  mkdirSync(uploadsDir, { recursive: true });

  function getTransactionById(id: string) {
    return db
      .query(
        `${TRANSACTION_LEDGER_CTE}
         SELECT t.*,
                c.name as category_name,
                c.color as category_color,
                (SELECT COUNT(*) FROM receipt_items ri WHERE ri.receipt_id = t.receipt_id) as receipt_item_count
         FROM ledger t
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.id = ?`
      )
      .get(id);
  }

  return new Elysia()
    .use(cors())
    .get("/api/health", () => ({ ok: true, timestamp: new Date().toISOString() }))

    // ---------------- Categories ----------------
    .get("/api/categories", () => {
      return db
        .query("SELECT * FROM categories ORDER BY type ASC, name ASC")
        .all();
    })
    .post(
      "/api/categories",
      ({ body }) => {
        const id = newId("cat");
        const now = new Date().toISOString();
        db.prepare(
          "INSERT INTO categories (id, name, type, color, monthly_limit_ron, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(id, body.name.trim(), body.type, body.color, body.monthlyLimitRon ?? 0, now);
        return db.query("SELECT * FROM categories WHERE id = ?").get(id);
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1 }),
          type: t.Union([t.Literal("income"), t.Literal("expense")]),
          color: t.String({ minLength: 3 }),
          monthlyLimitRon: t.Optional(t.Number({ minimum: 0 })),
        }),
      }
    )
    .patch(
      "/api/categories/:id",
      ({ params, body, set }) => {
        const existing = db
          .query<{ id: string; name: string; color: string; monthly_limit_ron: number }, [string]>(
            "SELECT id, name, color, monthly_limit_ron FROM categories WHERE id = ?"
          )
          .get(params.id);
        if (!existing) {
          set.status = 404;
          return { error: "Category not found" };
        }
        db.prepare(
          "UPDATE categories SET name = ?, color = ?, monthly_limit_ron = ? WHERE id = ?"
        ).run(
          body.name?.trim() ?? existing.name,
          body.color ?? existing.color,
          body.monthlyLimitRon ?? existing.monthly_limit_ron,
          params.id
        );
        return db.query("SELECT * FROM categories WHERE id = ?").get(params.id);
      },
      {
        body: t.Object({
          name: t.Optional(t.String({ minLength: 1 })),
          color: t.Optional(t.String({ minLength: 3 })),
          monthlyLimitRon: t.Optional(t.Number({ minimum: 0 })),
        }),
      }
    )
    .delete("/api/categories/:id", ({ params }) => {
      db.prepare("DELETE FROM categories WHERE id = ?").run(params.id);
      return { deleted: true };
    })

    // ---------------- FX Rates & Settings ----------------
    .get("/api/fx-rates", () => {
      return db.query("SELECT * FROM fx_rates ORDER BY currency ASC").all();
    })
    .put(
      "/api/fx-rates/:currency",
      ({ params, body }) => {
        const currency = params.currency.trim().toUpperCase();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO fx_rates (currency, rate_to_ron, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(currency) DO UPDATE SET rate_to_ron = excluded.rate_to_ron, updated_at = excluded.updated_at`
        ).run(currency, body.rateToRon, now);
        return db.query("SELECT * FROM fx_rates WHERE currency = ?").get(currency);
      },
      {
        body: t.Object({
          rateToRon: t.Number({ minimum: 0.0001 }),
        }),
      }
    )
    .get("/api/settings", () => {
      const rows = db.query<{ key: string; value: string }, []>("SELECT key, value FROM settings").all();
      const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY || map.gemini_api_key);
      const hasOpenaiKey = Boolean(process.env.OPENAI_API_KEY || map.openai_api_key);
      return {
        aiConfigured: hasGeminiKey || hasOpenaiKey,
        aiProvider: map.ai_provider || (hasGeminiKey ? "gemini" : hasOpenaiKey ? "openai" : "gemini"),
        hasGeminiKey,
        hasOpenaiKey,
        geminiModel: process.env.GEMINI_MODEL || map.gemini_model || "gemini-2.5-flash",
        openaiModel: process.env.OPENAI_MODEL || map.openai_model || "gpt-4o-mini",
        openaiBaseUrl: process.env.OPENAI_BASE_URL || map.openai_base_url || "https://api.openai.com/v1",
      };
    })
    .put(
      "/api/settings",
      ({ body }) => {
        const now = new Date().toISOString();
        const upsert = db.prepare(
          `INSERT INTO settings (key, value, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        );
        const fields: Array<[string, string | undefined]> = [
          ["ai_provider", body.aiProvider],
          ["gemini_api_key", body.geminiApiKey],
          ["gemini_model", body.geminiModel],
          ["openai_api_key", body.openaiApiKey],
          ["openai_model", body.openaiModel],
          ["openai_base_url", body.openaiBaseUrl],
        ];
        for (const [key, val] of fields) {
          if (val !== undefined) {
            upsert.run(key, val.trim(), now);
          }
        }
        return { saved: true };
      },
      {
        body: t.Object({
          aiProvider: t.Optional(t.String()),
          geminiApiKey: t.Optional(t.String()),
          geminiModel: t.Optional(t.String()),
          openaiApiKey: t.Optional(t.String()),
          openaiModel: t.Optional(t.String()),
          openaiBaseUrl: t.Optional(t.String()),
        }),
      }
    )

    // ---------------- Transactions ----------------
    .get("/api/transactions", ({ query }) => {
      const clauses: string[] = [];
      const params: (string | number)[] = [];

      if (query.month) {
        clauses.push("t.date LIKE ?");
        params.push(`${query.month}%`);
      }
      if (query.type && (query.type === "income" || query.type === "expense")) {
        clauses.push("t.type = ?");
        params.push(query.type);
      }
      if (query.categoryId) {
        clauses.push("t.category_id = ?");
        params.push(query.categoryId);
      }
      if (query.status && (query.status === "matched" || query.status === "unmatched")) {
        clauses.push("t.reconciliation_status = ?");
        params.push(query.status);
      }
      if (query.search) {
        clauses.push("(LOWER(t.description) LIKE ? OR LOWER(t.merchant) LIKE ? OR LOWER(t.notes) LIKE ?)");
        const needle = `%${query.search.toLowerCase()}%`;
        params.push(needle, needle, needle);
      }

      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return db
        .query(
          `${TRANSACTION_LEDGER_CTE}
           SELECT t.*,
                  c.name as category_name,
                  c.color as category_color,
                  (SELECT COUNT(*) FROM receipt_items ri WHERE ri.receipt_id = t.receipt_id) as receipt_item_count
           FROM ledger t
           LEFT JOIN categories c ON c.id = t.category_id
           ${where}
           ORDER BY t.date DESC, t.created_at DESC, t.id DESC`
        )
        .all(...params);
    })
    .post(
      "/api/transactions",
      ({ body }) => {
        const id = newId("tx");
        const now = new Date().toISOString();
        const currency = (body.originalCurrency ?? "RON").trim().toUpperCase();
        const { amountRon, exchangeRate } = normalizeToRon(
          db,
          body.originalAmount,
          currency,
          body.amountRon,
          body.exchangeRate
        );
        const commissionRon = round2(body.commissionRon ?? 0);
        const totalRon = computeTotalRon(body.type, amountRon, commissionRon);

        db.prepare(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', NULL, NULL, ?, ?, ?)`
        ).run(
          id,
          body.type,
          body.date,
          body.description.trim(),
          (body.merchant ?? "").trim(),
          body.categoryId ?? null,
          round2(Math.abs(body.originalAmount)),
          currency,
          amountRon,
          exchangeRate,
          commissionRon,
          totalRon,
          body.source ?? "manual",
          (body.notes ?? "").trim(),
          now,
          now
        );

        return getTransactionById(id);
      },
      {
        body: t.Object({
          type: t.Union([t.Literal("income"), t.Literal("expense")]),
          date: t.String({ minLength: 8 }),
          description: t.String({ minLength: 1 }),
          merchant: t.Optional(t.String()),
          categoryId: t.Optional(t.Nullable(t.String())),
          originalAmount: t.Number({ minimum: 0.01 }),
          originalCurrency: t.Optional(t.String()),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          source: t.Optional(t.Union([t.Literal("manual"), t.Literal("receipt"), t.Literal("bank_import")])),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .patch(
      "/api/transactions/:id",
      ({ params, body, set }) => {
        const existing = db
          .query<{
            id: string;
            type: "income" | "expense";
            date: string;
            description: string;
            merchant: string;
            category_id: string | null;
            original_amount: number;
            original_currency: string;
            amount_ron: number;
            exchange_rate: number;
            commission_ron: number;
            notes: string;
          }, [string]>("SELECT * FROM transactions WHERE id = ?")
          .get(params.id);

        if (!existing) {
          set.status = 404;
          return { error: "Transaction not found" };
        }

        if (body.description !== undefined && body.description.trim().length === 0) {
          set.status = 400;
          return { error: "Description cannot be empty" };
        }

        const nextType = body.type ?? existing.type;
        const nextOriginalAmount = round2(Math.abs(body.originalAmount ?? existing.original_amount));
        const nextCurrency = (body.originalCurrency ?? existing.original_currency).trim().toUpperCase();

        let amountRon: number;
        let exchangeRate: number;

        if (nextCurrency === "RON") {
          ({ amountRon, exchangeRate } = normalizeToRon(db, nextOriginalAmount, "RON", body.amountRon, 1));
        } else if (body.amountRon !== undefined || body.exchangeRate !== undefined) {
          ({ amountRon, exchangeRate } = normalizeToRon(
            db,
            nextOriginalAmount,
            nextCurrency,
            body.amountRon,
            body.exchangeRate
          ));
        } else if (nextCurrency === existing.original_currency) {
          if (nextOriginalAmount === existing.original_amount) {
            amountRon = existing.amount_ron;
            exchangeRate = existing.exchange_rate;
          } else {
            ({ amountRon, exchangeRate } = normalizeToRon(
              db,
              nextOriginalAmount,
              nextCurrency,
              undefined,
              existing.exchange_rate
            ));
          }
        } else {
          ({ amountRon, exchangeRate } = normalizeToRon(db, nextOriginalAmount, nextCurrency));
        }

        const commissionRon = round2(body.commissionRon ?? existing.commission_ron);
        const totalRon = computeTotalRon(nextType, amountRon, commissionRon);
        const now = new Date().toISOString();

        db.prepare(
          `UPDATE transactions SET
            type = ?, date = ?, description = ?, merchant = ?, category_id = ?,
            original_amount = ?, original_currency = ?, amount_ron = ?, exchange_rate = ?,
            commission_ron = ?, total_ron = ?, notes = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          nextType,
          body.date ?? existing.date,
          body.description?.trim() ?? existing.description,
          body.merchant?.trim() ?? existing.merchant,
          body.categoryId !== undefined ? body.categoryId : existing.category_id,
          nextOriginalAmount,
          nextCurrency,
          amountRon,
          exchangeRate,
          commissionRon,
          totalRon,
          body.notes?.trim() ?? existing.notes,
          now,
          params.id
        );

        return getTransactionById(params.id);
      },
      {
        body: t.Object({
          type: t.Optional(t.Union([t.Literal("income"), t.Literal("expense")])),
          date: t.Optional(t.String({ minLength: 8 })),
          description: t.Optional(t.String({ minLength: 1 })),
          merchant: t.Optional(t.String()),
          categoryId: t.Optional(t.Nullable(t.String())),
          originalAmount: t.Optional(t.Number({ minimum: 0.01 })),
          originalCurrency: t.Optional(t.String()),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/transactions/:id", ({ params }) => {
      db.prepare(
        "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = ?"
      ).run(params.id);
      db.prepare("DELETE FROM transactions WHERE id = ?").run(params.id);
      return { deleted: true };
    })

    // ---------------- Bank Statement Import & Reconciliation ----------------
    .post(
      "/api/bank/preview",
      ({ body }) => {
        const parsed = parseCsvText(body.csvText, body.delimiter);
        const inferred = inferColumnMapping(parsed.headers);
        const mapping: ColumnMapping = { ...inferred, ...body.mapping };
        const normalized = normalizeBankRows(parsed, mapping);
        return {
          delimiter: parsed.delimiter,
          headers: parsed.headers,
          mapping,
          totalRows: normalized.length,
          previewRows: normalized.slice(0, 30),
        };
      },
      {
        body: t.Object({
          csvText: t.String(),
          delimiter: t.Optional(t.String()),
          mapping: t.Optional(t.Record(t.String(), t.Number())),
        }),
      }
    )
    .post(
      "/api/bank/import",
      ({ body }) => {
        const parsed = parseCsvText(body.csvText, body.delimiter);
        const normalized = normalizeBankRows(parsed, body.mapping as Partial<ColumnMapping>);
        const importId = newId("imp");
        const now = new Date().toISOString();

        db.prepare(
          "INSERT INTO bank_imports (id, filename, bank_name, row_count, imported_at) VALUES (?, ?, ?, ?, ?)"
        ).run(importId, body.filename || "statement.csv", body.bankName || "Bank CSV", normalized.length, now);

        const insertEntry = db.prepare(
          `INSERT OR IGNORE INTO bank_entries (
            id, import_id, booking_date, description, direction, settled_ron,
            original_amount, original_currency, fee_ron, is_fee_entry,
            entry_hash, status, matched_transaction_id, raw_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', NULL, ?, ?)`
        );

        // Track occurrences within the same statement so two identical coffees on the same day aren't dropped
        const seenInBatch = new Map<string, number>();
        let insertedCount = 0;
        let duplicateCount = 0;

        for (const row of normalized) {
          const baseKey = `${row.bookingDate}|${row.direction}|${row.settledRon.toFixed(2)}|${row.description}`;
          const occ = (seenInBatch.get(baseKey) ?? 0) + 1;
          seenInBatch.set(baseKey, occ);

          const hash = hashBankEntry(row.bookingDate, row.direction, row.settledRon, row.description, occ);
          const result = insertEntry.run(
            newId("be"),
            importId,
            row.bookingDate,
            row.description,
            row.direction,
            row.settledRon,
            row.originalAmount,
            row.originalCurrency,
            row.feeRon,
            row.isFeeEntry ? 1 : 0,
            hash,
            JSON.stringify(row.raw),
            now
          );
          if (result.changes > 0) insertedCount++;
          else duplicateCount++;
        }

        return { importId, totalParsed: normalized.length, insertedCount, duplicateCount };
      },
      {
        body: t.Object({
          csvText: t.String(),
          filename: t.Optional(t.String()),
          bankName: t.Optional(t.String()),
          delimiter: t.Optional(t.String()),
          mapping: t.Optional(t.Record(t.String(), t.Number())),
        }),
      }
    )
    .get("/api/bank/entries", ({ query }) => {
      const statusFilter = query.status;
      const where =
        statusFilter && statusFilter !== "all" ? "WHERE be.status = ?" : "";
      const entries = (
        statusFilter && statusFilter !== "all"
          ? db
              .query<BankEntryRecord & { matched_tx_description?: string }, [string]>(
                `SELECT be.*, t.description as matched_tx_description, t.total_ron as matched_tx_total_ron,
                        t.original_amount as matched_tx_original_amount, t.original_currency as matched_tx_original_currency
                 FROM bank_entries be
                 LEFT JOIN transactions t ON t.id = be.matched_transaction_id
                 ${where}
                 ORDER BY be.booking_date DESC, be.created_at DESC`
              )
              .all(statusFilter)
          : db
              .query<BankEntryRecord & { matched_tx_description?: string }, []>(
                `SELECT be.*, t.description as matched_tx_description, t.total_ron as matched_tx_total_ron,
                        t.original_amount as matched_tx_original_amount, t.original_currency as matched_tx_original_currency
                 FROM bank_entries be
                 LEFT JOIN transactions t ON t.id = be.matched_transaction_id
                 ORDER BY be.booking_date DESC, be.created_at DESC`
              )
              .all()
      );

      return entries.map((entry) => ({
        ...entry,
        suggestions: entry.status === "unmatched" ? findMatchSuggestions(db, entry) : [],
      }));
    })
    .post(
      "/api/bank/entries/:id/match",
      ({ params, body, set }) => {
        const entry = db
          .query<BankEntryRecord, [string]>("SELECT * FROM bank_entries WHERE id = ?")
          .get(params.id);
        if (!entry) {
          set.status = 404;
          return { error: "Bank entry not found" };
        }

        const tx = db
          .query<{
            id: string;
            type: "income" | "expense";
            original_amount: number;
            original_currency: string;
            amount_ron: number;
            commission_ron: number;
            date: string;
          }, [string]>("SELECT * FROM transactions WHERE id = ?")
          .get(body.transactionId);

        if (!tx) {
          set.status = 404;
          return { error: "Transaction not found" };
        }

        const amountRon = round2(body.amountRon ?? entry.settled_ron);
        const commissionRon = round2(body.commissionRon ?? entry.fee_ron ?? 0);
        const exchangeRate =
          tx.original_currency === "RON"
            ? 1
            : tx.original_amount > 0
            ? round4(amountRon / tx.original_amount)
            : 1;
        const totalRon = computeTotalRon(tx.type, amountRon, commissionRon);
        const now = new Date().toISOString();

        db.prepare(
          `UPDATE transactions SET
            amount_ron = ?, exchange_rate = ?, commission_ron = ?, total_ron = ?,
            date = ?, reconciliation_status = 'matched', bank_entry_id = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          amountRon,
          exchangeRate,
          commissionRon,
          totalRon,
          body.updateDate ? entry.booking_date : tx.date,
          entry.id,
          now,
          tx.id
        );

        db.prepare(
          "UPDATE bank_entries SET status = 'matched', matched_transaction_id = ? WHERE id = ?"
        ).run(tx.id, entry.id);

        return {
          matched: true,
          transaction: db.query("SELECT * FROM transactions WHERE id = ?").get(tx.id),
          bankEntry: db.query("SELECT * FROM bank_entries WHERE id = ?").get(entry.id),
        };
      },
      {
        body: t.Object({
          transactionId: t.String(),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          updateDate: t.Optional(t.Boolean()),
        }),
      }
    )
    .post(
      "/api/bank/entries/:id/create-transaction",
      ({ params, body, set }) => {
        const entry = db
          .query<BankEntryRecord, [string]>("SELECT * FROM bank_entries WHERE id = ?")
          .get(params.id);
        if (!entry) {
          set.status = 404;
          return { error: "Bank entry not found" };
        }

        const now = new Date().toISOString();

        // Option A: attach a separate bank commission row onto an existing transaction
        if (body.attachCommissionToTransactionId) {
          const targetTx = db
            .query<{
              id: string;
              type: "income" | "expense";
              amount_ron: number;
              commission_ron: number;
            }, [string]>("SELECT id, type, amount_ron, commission_ron FROM transactions WHERE id = ?")
            .get(body.attachCommissionToTransactionId);

          if (!targetTx) {
            set.status = 404;
            return { error: "Target transaction not found" };
          }

          const nextCommission = round2(targetTx.commission_ron + entry.settled_ron);
          const nextTotal = computeTotalRon(targetTx.type, targetTx.amount_ron, nextCommission);
          db.prepare(
            "UPDATE transactions SET commission_ron = ?, total_ron = ?, updated_at = ? WHERE id = ?"
          ).run(nextCommission, nextTotal, now, targetTx.id);

          db.prepare(
            "UPDATE bank_entries SET status = 'matched', matched_transaction_id = ? WHERE id = ?"
          ).run(targetTx.id, entry.id);

          return {
            attachedAsCommission: true,
            transaction: db.query("SELECT * FROM transactions WHERE id = ?").get(targetTx.id),
          };
        }

        // Option B: create a brand new transaction from the bank line
        const txType: "income" | "expense" = entry.direction === "credit" ? "income" : "expense";
        const defaultCat =
          entry.is_fee_entry === 1
            ? "cat_fees"
            : txType === "income"
            ? "cat_other_income"
            : "cat_other";

        const originalCurrency = entry.original_currency || "RON";
        const originalAmount =
          entry.original_amount && entry.original_amount > 0
            ? round2(entry.original_amount)
            : entry.settled_ron;
        const amountRon = entry.settled_ron;
        const exchangeRate =
          originalCurrency === "RON"
            ? 1
            : originalAmount > 0
            ? round4(amountRon / originalAmount)
            : 1;
        const commissionRon = round2(body.commissionRon ?? entry.fee_ron ?? 0);
        const totalRon = computeTotalRon(txType, amountRon, commissionRon);
        const txId = newId("tx");

        db.prepare(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'bank_import', 'matched', NULL, ?, ?, ?, ?)`
        ).run(
          txId,
          txType,
          entry.booking_date,
          (body.description ?? entry.description).trim(),
          (body.merchant ?? "").trim(),
          body.categoryId ?? defaultCat,
          originalAmount,
          originalCurrency,
          amountRon,
          exchangeRate,
          commissionRon,
          totalRon,
          entry.id,
          (body.notes ?? "").trim(),
          now,
          now
        );

        db.prepare(
          "UPDATE bank_entries SET status = 'matched', matched_transaction_id = ? WHERE id = ?"
        ).run(txId, entry.id);

        return {
          created: true,
          transaction: db.query("SELECT * FROM transactions WHERE id = ?").get(txId),
        };
      },
      {
        body: t.Object({
          categoryId: t.Optional(t.String()),
          description: t.Optional(t.String()),
          merchant: t.Optional(t.String()),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          notes: t.Optional(t.String()),
          attachCommissionToTransactionId: t.Optional(t.String()),
        }),
      }
    )
    .post("/api/bank/entries/:id/ignore", ({ params }) => {
      db.prepare("UPDATE bank_entries SET status = 'ignored' WHERE id = ?").run(params.id);
      return { ignored: true };
    })
    .post("/api/bank/entries/:id/unmatch", ({ params }) => {
      const entry = db
        .query<{ matched_transaction_id: string | null }, [string]>(
          "SELECT matched_transaction_id FROM bank_entries WHERE id = ?"
        )
        .get(params.id);

      if (entry?.matched_transaction_id) {
        db.prepare(
          "UPDATE transactions SET reconciliation_status = 'unmatched', bank_entry_id = NULL WHERE id = ?"
        ).run(entry.matched_transaction_id);
      }
      db.prepare(
        "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE id = ?"
      ).run(params.id);
      return { unmatched: true };
    })

    // ---------------- Receipts & AI Parsing ----------------
    .get("/api/receipts", () => {
      const receipts = db
        .query<Record<string, unknown>, []>(
          `SELECT r.*, t.id as transaction_id, t.category_id as category_id
           FROM receipts r
           LEFT JOIN transactions t ON t.receipt_id = r.id
           ORDER BY r.receipt_date DESC, r.created_at DESC`
        )
        .all();

      const itemStmt = db.prepare("SELECT * FROM receipt_items WHERE receipt_id = ? ORDER BY rowid ASC");
      return receipts.map((r) => ({
        ...r,
        items: itemStmt.all(String(r.id)),
      }));
    })
    .get("/api/receipts/:id", ({ params, set }) => {
      const receipt = db
        .query<Record<string, unknown>, [string]>(
          `SELECT r.*, t.id as transaction_id, t.category_id as category_id
           FROM receipts r
           LEFT JOIN transactions t ON t.receipt_id = r.id
           WHERE r.id = ?`
        )
        .get(params.id);
      if (!receipt) {
        set.status = 404;
        return { error: "Receipt not found" };
      }
      const items = db
        .query("SELECT * FROM receipt_items WHERE receipt_id = ? ORDER BY rowid ASC")
        .all(params.id);
      return { ...receipt, items };
    })
    .post(
      "/api/receipts/upload",
      async ({ body, set }) => {
        const file = body.file;
        if (!file) {
          set.status = 400;
          return { error: "Missing receipt image file" };
        }

        const ext = (file.name.split(".").pop() || "jpg").replace(/[^a-z0-9]/gi, "").slice(0, 8) || "jpg";
        const receiptId = newId("rcp");
        const storedFilename = `${receiptId}.${ext}`;
        const diskPath = join(uploadsDir, storedFilename);
        const bytes = new Uint8Array(await file.arrayBuffer());
        await Bun.write(diskPath, bytes);

        const mimeType = file.type || "image/jpeg";
        const parsed = await parseReceiptWithAi(db, bytes, mimeType);
        const { amountRon } = normalizeToRon(db, parsed.total, parsed.currency);
        const now = new Date().toISOString();

        db.prepare(
          `INSERT INTO receipts (
            id, merchant, receipt_date, currency, subtotal, tax, total, total_ron,
            image_path, original_filename, mime_type, ai_provider, ai_raw_json, status, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?)`
        ).run(
          receiptId,
          parsed.merchant,
          parsed.receiptDate,
          parsed.currency,
          parsed.subtotal,
          parsed.tax,
          parsed.total,
          amountRon,
          storedFilename,
          file.name,
          mimeType,
          parsed.aiProvider,
          parsed.rawJson ?? null,
          now
        );

        const insertItem = db.prepare(
          "INSERT INTO receipt_items (id, receipt_id, name, quantity, unit_price, total_price, category_tag) VALUES (?, ?, ?, ?, ?, ?, ?)"
        );
        for (const item of parsed.items) {
          insertItem.run(
            newId("ri"),
            receiptId,
            item.name,
            item.quantity,
            item.unitPrice,
            item.totalPrice,
            item.categoryTag
          );
        }

        // Resolve suggested category id
        const suggestedCat = db
          .query<{ id: string }, [string]>(
            "SELECT id FROM categories WHERE type = 'expense' AND LOWER(name) = LOWER(?)"
          )
          .get(parsed.suggestedCategory);

        return {
          receipt: db.query("SELECT * FROM receipts WHERE id = ?").get(receiptId),
          items: db.query("SELECT * FROM receipt_items WHERE receipt_id = ?").all(receiptId),
          suggestedCategoryId: suggestedCat?.id ?? "cat_groceries",
          aiConfigured: parsed.aiConfigured,
          warning: parsed.warning ?? null,
        };
      },
      {
        body: t.Object({
          file: t.File(),
        }),
      }
    )
    .put(
      "/api/receipts/:id",
      ({ params, body, set }) => {
        const existing = db
          .query<{ id: string }, [string]>("SELECT id FROM receipts WHERE id = ?")
          .get(params.id);
        if (!existing) {
          set.status = 404;
          return { error: "Receipt not found" };
        }

        const currency = (body.currency || "RON").trim().toUpperCase();
        const itemsSum = round2(
          body.items.reduce((sum, item) => sum + (Number(item.totalPrice) || 0), 0)
        );
        const total = round2(body.total > 0 ? body.total : itemsSum);
        const { amountRon, exchangeRate } = normalizeToRon(
          db,
          total,
          currency,
          body.totalRon
        );

        const nextStatus = body.approveToBudget ? "approved" : body.status ?? "pending";
        const now = new Date().toISOString();

        db.prepare(
          `UPDATE receipts SET
            merchant = ?, receipt_date = ?, currency = ?, subtotal = ?, tax = ?,
            total = ?, total_ron = ?, status = ?, notes = ?
           WHERE id = ?`
        ).run(
          body.merchant.trim(),
          body.receiptDate,
          currency,
          body.subtotal ?? null,
          body.tax ?? null,
          total,
          amountRon,
          nextStatus,
          (body.notes ?? "").trim(),
          params.id
        );

        db.prepare("DELETE FROM receipt_items WHERE receipt_id = ?").run(params.id);
        const insertItem = db.prepare(
          "INSERT INTO receipt_items (id, receipt_id, name, quantity, unit_price, total_price, category_tag) VALUES (?, ?, ?, ?, ?, ?, ?)"
        );
        for (const item of body.items) {
          const qty = Math.max(0.01, Number(item.quantity) || 1);
          const totalPrice = round2(Number(item.totalPrice) || 0);
          const unitPrice = round2(Number(item.unitPrice) || totalPrice / qty);
          insertItem.run(
            newId("ri"),
            params.id,
            item.name.trim() || "Item",
            qty,
            unitPrice,
            totalPrice,
            (item.categoryTag ?? "").trim()
          );
        }

        let linkedTxId: string | null = null;
        if (body.approveToBudget) {
          const existingTx = db
            .query<{ id: string; commission_ron: number }, [string]>(
              "SELECT id, commission_ron FROM transactions WHERE receipt_id = ?"
            )
            .get(params.id);

          const description = `${body.merchant.trim() || "Receipt"} (${body.items.length} items)`;

          if (existingTx) {
            const totalRonWithComm = computeTotalRon("expense", amountRon, existingTx.commission_ron);
            db.prepare(
              `UPDATE transactions SET
                date = ?, description = ?, merchant = ?, category_id = ?,
                original_amount = ?, original_currency = ?, amount_ron = ?, exchange_rate = ?,
                total_ron = ?, notes = ?, updated_at = ?
               WHERE id = ?`
            ).run(
              body.receiptDate,
              description,
              body.merchant.trim(),
              body.categoryId ?? "cat_groceries",
              total,
              currency,
              amountRon,
              exchangeRate,
              totalRonWithComm,
              (body.notes ?? "").trim(),
              now,
              existingTx.id
            );
            linkedTxId = existingTx.id;
          } else {
            linkedTxId = newId("tx");
            db.prepare(
              `INSERT INTO transactions (
                id, type, date, description, merchant, category_id,
                original_amount, original_currency, amount_ron, exchange_rate,
                commission_ron, total_ron, source, reconciliation_status,
                receipt_id, bank_entry_id, notes, created_at, updated_at
              ) VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'receipt', 'unmatched', ?, NULL, ?, ?, ?)`
            ).run(
              linkedTxId,
              body.receiptDate,
              description,
              body.merchant.trim(),
              body.categoryId ?? "cat_groceries",
              total,
              currency,
              amountRon,
              exchangeRate,
              amountRon,
              params.id,
              (body.notes ?? "").trim(),
              now,
              now
            );
          }
        }

        return {
          receipt: db.query("SELECT * FROM receipts WHERE id = ?").get(params.id),
          items: db.query("SELECT * FROM receipt_items WHERE receipt_id = ?").all(params.id),
          transactionId: linkedTxId,
        };
      },
      {
        body: t.Object({
          merchant: t.String(),
          receiptDate: t.String(),
          currency: t.String(),
          subtotal: t.Optional(t.Nullable(t.Number())),
          tax: t.Optional(t.Nullable(t.Number())),
          total: t.Number({ minimum: 0 }),
          totalRon: t.Optional(t.Number({ minimum: 0 })),
          categoryId: t.Optional(t.String()),
          status: t.Optional(t.Union([t.Literal("pending"), t.Literal("approved")])),
          notes: t.Optional(t.String()),
          approveToBudget: t.Optional(t.Boolean()),
          items: t.Array(
            t.Object({
              name: t.String(),
              quantity: t.Number(),
              unitPrice: t.Number(),
              totalPrice: t.Number(),
              categoryTag: t.Optional(t.String()),
            })
          ),
        }),
      }
    )
    .delete("/api/receipts/:id", ({ params }) => {
      db.prepare("DELETE FROM transactions WHERE receipt_id = ?").run(params.id);
      db.prepare("DELETE FROM receipts WHERE id = ?").run(params.id);
      return { deleted: true };
    })
    .get("/api/uploads/:filename", ({ params, set }) => {
      const safeName = basename(params.filename);
      const filePath = join(uploadsDir, safeName);
      const file = Bun.file(filePath);
      if (!file.size) {
        set.status = 404;
        return { error: "File not found" };
      }
      return file;
    })

    // ---------------- Charts & Spending Reports ----------------
    .get("/api/reports/overview", ({ query }) => {
      const month = query.month || new Date().toISOString().slice(0, 7);
      const monthLike = `${month}%`;

      const summaryRow = db
        .query<{
          income_ron: number;
          expense_principal_ron: number;
          commissions_ron: number;
          expenses_total_ron: number;
          tx_count: number;
          unmatched_tx_count: number;
        }, [string]>(
          `SELECT
            COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_ron ELSE 0 END), 0) as expense_principal_ron,
            COALESCE(SUM(commission_ron), 0) as commissions_ron,
            COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expenses_total_ron,
            COUNT(*) as tx_count,
            COALESCE(SUM(CASE WHEN reconciliation_status = 'unmatched' THEN 1 ELSE 0 END), 0) as unmatched_tx_count
           FROM transactions
           WHERE date LIKE ?`
        )
        .get(monthLike)!;

      const bankStats = db
        .query<{ unmatched_bank_count: number }, []>(
          "SELECT COUNT(*) as unmatched_bank_count FROM bank_entries WHERE status = 'unmatched'"
        )
        .get()!;

      const receiptStats = db
        .query<{ receipts_count: number; items_count: number }, [string]>(
          `SELECT COUNT(DISTINCT r.id) as receipts_count, COUNT(ri.id) as items_count
           FROM receipts r
           LEFT JOIN receipt_items ri ON ri.receipt_id = r.id
           WHERE r.receipt_date LIKE ?`
        )
        .get(monthLike)!;

      const categoryBreakdown = db
        .query(
          `SELECT c.id, c.name, c.color, c.monthly_limit_ron as limitRon,
                  COALESCE(SUM(t.total_ron), 0) as spentRon,
                  COALESCE(SUM(t.commission_ron), 0) as commissionsRon,
                  COUNT(t.id) as txCount
           FROM categories c
           LEFT JOIN transactions t ON t.category_id = c.id AND t.type = 'expense' AND t.date LIKE ?
           WHERE c.type = 'expense'
           GROUP BY c.id
           ORDER BY spentRon DESC, c.name ASC`
        )
        .all(monthLike);

      const dailyRows = db
        .query<{
          date: string;
          income_ron: number;
          expense_ron: number;
          commission_ron: number;
        }, [string]>(
          `SELECT date,
                  COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
                  COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expense_ron,
                  COALESCE(SUM(commission_ron), 0) as commission_ron
           FROM transactions
           WHERE date LIKE ?
           GROUP BY date`
        )
        .all(monthLike);

      const dailyMap = new Map(dailyRows.map((d) => [d.date, d]));
      let cumulativeExpense = 0;
      const dailySeries = getAllDaysInMonth(month).map((date) => {
        const hit = dailyMap.get(date);
        const incomeRon = round2(hit?.income_ron ?? 0);
        const expenseRon = round2(hit?.expense_ron ?? 0);
        const commissionRon = round2(hit?.commission_ron ?? 0);
        cumulativeExpense = round2(cumulativeExpense + expenseRon);
        return { date, incomeRon, expenseRon, commissionRon, cumulativeExpenseRon: cumulativeExpense };
      });

      const recentMonths = getRecentMonths(month, 6);
      const monthlySeries = recentMonths.map((m) => {
        const row = db
          .query<{
            income_ron: number;
            expense_ron: number;
            commission_ron: number;
          }, [string]>(
            `SELECT
              COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
              COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expense_ron,
              COALESCE(SUM(commission_ron), 0) as commission_ron
             FROM transactions
             WHERE date LIKE ?`
          )
          .get(`${m}%`)!;
        const incomeRon = round2(row.income_ron);
        const expenseRon = round2(row.expense_ron);
        return {
          month: m,
          incomeRon,
          expenseRon,
          commissionRon: round2(row.commission_ron),
          netRon: round2(incomeRon - expenseRon),
        };
      });

      const currencyBreakdown = db
        .query(
          `SELECT original_currency as currency,
                  ROUND(SUM(original_amount), 2) as originalTotal,
                  ROUND(SUM(amount_ron), 2) as amountRon,
                  ROUND(SUM(commission_ron), 2) as commissionRon,
                  ROUND(SUM(total_ron), 2) as totalRon,
                  COUNT(*) as txCount
           FROM transactions
           WHERE type = 'expense' AND date LIKE ?
           GROUP BY original_currency
           ORDER BY totalRon DESC`
        )
        .all(monthLike);

      const topReceiptItems = db
        .query(
          `SELECT ri.name,
                  COUNT(*) as occurrences,
                  ROUND(SUM(ri.quantity), 2) as totalQuantity,
                  ROUND(SUM(ri.total_price), 2) as totalSpent,
                  r.currency as currency
           FROM receipt_items ri
           JOIN receipts r ON r.id = ri.receipt_id
           WHERE r.receipt_date LIKE ?
           GROUP BY LOWER(ri.name), r.currency
           ORDER BY totalSpent DESC
           LIMIT 12`
        )
        .all(monthLike);

      const topMerchants = db
        .query(
          `SELECT CASE WHEN TRIM(merchant) != '' THEN merchant ELSE description END as name,
                  ROUND(SUM(total_ron), 2) as totalRon,
                  COUNT(*) as txCount
           FROM transactions
           WHERE type = 'expense' AND date LIKE ?
           GROUP BY LOWER(name)
           ORDER BY totalRon DESC
           LIMIT 8`
        )
        .all(monthLike);

      const netRon = round2(summaryRow.income_ron - summaryRow.expenses_total_ron);
      const savingsRate =
        summaryRow.income_ron > 0
          ? round2((netRon / summaryRow.income_ron) * 100)
          : 0;

      return {
        month,
        summary: {
          incomeRon: round2(summaryRow.income_ron),
          expensesRon: round2(summaryRow.expenses_total_ron),
          expensePrincipalRon: round2(summaryRow.expense_principal_ron),
          commissionsRon: round2(summaryRow.commissions_ron),
          netRon,
          savingsRate,
          txCount: summaryRow.tx_count,
          unmatchedTxCount: summaryRow.unmatched_tx_count,
          unmatchedBankCount: bankStats.unmatched_bank_count,
          receiptsCount: receiptStats.receipts_count,
          receiptItemsCount: receiptStats.items_count,
        },
        categoryBreakdown,
        dailySeries,
        monthlySeries,
        currencyBreakdown,
        topReceiptItems,
        topMerchants,
      };
    });
}
