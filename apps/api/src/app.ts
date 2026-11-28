import { cors } from "@elysiajs/cors";
import { Elysia, t } from "elysia";
import type { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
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
  statementsDir?: string;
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

const CARDS_ENRICHED_SELECT = `
  SELECT c.*,
         COALESCE(tx.income_ron, 0) as income_ron,
         COALESCE(tx.expenses_ron, 0) as expenses_ron,
         COALESCE(tx.tx_count, 0) as tx_count,
         COALESCE(tin.transfers_in_ron, 0) as transfers_in_ron,
         COALESCE(tout.transfers_out_ron, 0) as transfers_out_ron,
         COALESCE(bi.statement_count, 0) as statement_count,
         ROUND(
           c.initial_balance_ron
           + COALESCE(tx.income_ron, 0)
           - COALESCE(tx.expenses_ron, 0)
           + COALESCE(tin.transfers_in_ron, 0)
           - COALESCE(tout.transfers_out_ron, 0),
           2
         ) as current_balance_ron
  FROM cards c
  LEFT JOIN (
    SELECT card_id,
           ROUND(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 2) as income_ron,
           ROUND(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 2) as expenses_ron,
           COUNT(*) as tx_count
    FROM transactions
    WHERE card_id IS NOT NULL
    GROUP BY card_id
  ) tx ON tx.card_id = c.id
  LEFT JOIN (
    SELECT to_card_id as card_id,
           ROUND(SUM(amount_ron), 2) as transfers_in_ron
    FROM card_transfers
    WHERE to_card_id IS NOT NULL
    GROUP BY to_card_id
  ) tin ON tin.card_id = c.id
  LEFT JOIN (
    SELECT from_card_id as card_id,
           ROUND(SUM(amount_ron + fee_ron), 2) as transfers_out_ron
    FROM card_transfers
    WHERE from_card_id IS NOT NULL
    GROUP BY from_card_id
  ) tout ON tout.card_id = c.id
  LEFT JOIN (
    SELECT card_id, COUNT(*) as statement_count
    FROM bank_imports
    WHERE card_id IS NOT NULL
    GROUP BY card_id
  ) bi ON bi.card_id = c.id
`;

const BANK_IMPORTS_ENRICHED_SELECT = `
  SELECT bi.*,
         c.name as card_name,
         c.card_type as card_type,
         c.color as card_color,
         c.last4 as card_last4,
         COALESCE(be.total_entries, 0) as total_entries,
         COALESCE(be.matched_count, 0) as matched_count,
         COALESCE(be.unmatched_count, 0) as unmatched_count,
         COALESCE(be.ignored_count, 0) as ignored_count,
         CASE WHEN TRIM(bi.stored_filename) != '' THEN 1 ELSE 0 END as has_file
  FROM bank_imports bi
  LEFT JOIN cards c ON c.id = bi.card_id
  LEFT JOIN (
    SELECT import_id,
           COUNT(*) as total_entries,
           SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END) as matched_count,
           SUM(CASE WHEN status = 'unmatched' THEN 1 ELSE 0 END) as unmatched_count,
           SUM(CASE WHEN status = 'ignored' THEN 1 ELSE 0 END) as ignored_count
    FROM bank_entries
    GROUP BY import_id
  ) be ON be.import_id = bi.id
`;

function hashBankEntry(
  bookingDate: string,
  direction: string,
  settledRon: number,
  description: string,
  occurrenceIndex: number,
  cardId: string | null = null
): string {
  const hasher = new Bun.CryptoHasher("sha256");
  const cardPart = cardId ? `${cardId}|` : "";
  hasher.update(`${cardPart}${bookingDate}|${direction}|${settledRon.toFixed(2)}|${description}|${occurrenceIndex}`);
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
  const statementsDir =
    options?.statementsDir ??
    (options?.uploadsDir
      ? join(options.uploadsDir, "statements")
      : resolve(import.meta.dir, "../uploads/statements"));
  mkdirSync(uploadsDir, { recursive: true });
  mkdirSync(statementsDir, { recursive: true });

  function normalizeCardId(cardId?: string | null): string | null {
    if (!cardId) return null;
    const trimmed = cardId.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  function cardExists(cardId: string): boolean {
    return Boolean(db.query("SELECT 1 FROM cards WHERE id = ?").get(cardId));
  }

  function getCardById(id: string) {
    return db.query(`${CARDS_ENRICHED_SELECT} WHERE c.id = ?`).get(id);
  }

  function getBankImportById(id: string) {
    const row = db
      .query<Record<string, unknown>, [string]>(`${BANK_IMPORTS_ENRICHED_SELECT} WHERE bi.id = ?`)
      .get(id);
    if (!row) return null;
    return { ...row, has_file: Boolean(row.has_file) };
  }

  function getTransferById(id: string) {
    return db
      .query(
        `SELECT ct.*,
                COALESCE(fc.name, ct.from_card_name) as from_card_name,
                fc.card_type as from_card_type,
                fc.color as from_card_color,
                COALESCE(tc.name, ct.to_card_name) as to_card_name,
                tc.card_type as to_card_type,
                tc.color as to_card_color
         FROM card_transfers ct
         LEFT JOIN cards fc ON fc.id = ct.from_card_id
         LEFT JOIN cards tc ON tc.id = ct.to_card_id
         WHERE ct.id = ?`
      )
      .get(id);
  }

  function getTransactionById(id: string) {
    return db
      .query(
        `${TRANSACTION_LEDGER_CTE}
         SELECT t.*,
                c.name as category_name,
                c.color as category_color,
                card.name as card_name,
                card.card_type as card_type,
                card.color as card_color,
                card.last4 as card_last4,
                (SELECT COUNT(*) FROM receipt_items ri WHERE ri.receipt_id = t.receipt_id) as receipt_item_count
         FROM ledger t
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN cards card ON card.id = t.card_id
         WHERE t.id = ?`
      )
      .get(id);
  }

  async function processBankStatementImport(params: {
    rawBytes: Uint8Array;
    csvText: string;
    filename: string;
    bankName: string;
    mimeType: string;
    cardId: string | null;
    delimiter?: string;
    mapping?: Partial<ColumnMapping>;
  }) {
    const parsed = parseCsvText(params.csvText, params.delimiter);
    const normalized = normalizeBankRows(parsed, params.mapping);
    const importId = newId("imp");
    const now = new Date().toISOString();
    const safeOrigName = basename(params.filename || "statement.csv") || "statement.csv";
    const ext =
      (safeOrigName.split(".").pop() || "csv").replace(/[^a-z0-9]/gi, "").slice(0, 8) || "csv";
    const storedFilename = `${importId}.${ext}`;
    const diskPath = join(statementsDir, storedFilename);
    await Bun.write(diskPath, params.rawBytes);

    db.prepare(
      `INSERT INTO bank_imports (
        id, filename, bank_name, row_count, imported_at,
        card_id, stored_filename, mime_type, file_size
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      importId,
      safeOrigName,
      params.bankName || "Bank CSV",
      normalized.length,
      now,
      params.cardId,
      storedFilename,
      params.mimeType || "text/csv",
      params.rawBytes.byteLength
    );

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

      const hash = hashBankEntry(
        row.bookingDate,
        row.direction,
        row.settledRon,
        row.description,
        occ,
        params.cardId
      );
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

    return {
      importId,
      filename: safeOrigName,
      storedFilename,
      fileSize: params.rawBytes.byteLength,
      cardId: params.cardId,
      totalParsed: normalized.length,
      insertedCount,
      duplicateCount,
    };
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

    // ---------------- Cards & Transfers ----------------
    .get("/api/cards", () => {
      return db
        .query(`${CARDS_ENRICHED_SELECT} ORDER BY c.card_type ASC, c.name ASC`)
        .all();
    })
    .post(
      "/api/cards",
      ({ body, set }) => {
        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Card name cannot be empty" };
        }
        const id = newId("card");
        const now = new Date().toISOString();
        const last4 = (body.last4 ?? "").replace(/[^a-zA-Z0-9]/g, "").slice(-4);
        const currency = (body.currency ?? "RON").trim().toUpperCase() || "RON";
        const initialBalanceRon = round2(body.initialBalanceRon ?? 0);
        const creditLimitRon =
          body.creditLimitRon !== undefined && body.creditLimitRon !== null
            ? round2(body.creditLimitRon)
            : null;
        const color = (body.color ?? (body.cardType === "credit" ? "#ec4899" : "#6366f1")).trim();

        db.prepare(
          `INSERT INTO cards (
            id, name, card_type, bank_name, last4, currency,
            initial_balance_ron, credit_limit_ron, color, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          name,
          body.cardType,
          (body.bankName ?? "").trim(),
          last4,
          currency,
          initialBalanceRon,
          creditLimitRon,
          color,
          now,
          now
        );

        return getCardById(id);
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1 }),
          cardType: t.Union([t.Literal("debit"), t.Literal("credit")]),
          bankName: t.Optional(t.String()),
          last4: t.Optional(t.String()),
          currency: t.Optional(t.String()),
          initialBalanceRon: t.Optional(t.Number()),
          creditLimitRon: t.Optional(t.Nullable(t.Number({ minimum: 0 }))),
          color: t.Optional(t.String({ minLength: 3 })),
        }),
      }
    )
    .patch(
      "/api/cards/:id",
      ({ params, body, set }) => {
        const existing = db
          .query<{
            id: string;
            name: string;
            card_type: "debit" | "credit";
            bank_name: string;
            last4: string;
            currency: string;
            initial_balance_ron: number;
            credit_limit_ron: number | null;
            color: string;
          }, [string]>("SELECT * FROM cards WHERE id = ?")
          .get(params.id);

        if (!existing) {
          set.status = 404;
          return { error: "Card not found" };
        }
        if (body.name !== undefined && body.name.trim().length === 0) {
          set.status = 400;
          return { error: "Card name cannot be empty" };
        }

        const now = new Date().toISOString();
        const nextName = body.name?.trim() ?? existing.name;
        const nextType = body.cardType ?? existing.card_type;
        const nextBank = body.bankName !== undefined ? body.bankName.trim() : existing.bank_name;
        const nextLast4 =
          body.last4 !== undefined
            ? body.last4.replace(/[^a-zA-Z0-9]/g, "").slice(-4)
            : existing.last4;
        const nextCurrency =
          body.currency !== undefined
            ? body.currency.trim().toUpperCase() || "RON"
            : existing.currency;
        const nextInitialBalance =
          body.initialBalanceRon !== undefined
            ? round2(body.initialBalanceRon)
            : existing.initial_balance_ron;
        const nextCreditLimit =
          body.creditLimitRon !== undefined
            ? body.creditLimitRon === null
              ? null
              : round2(body.creditLimitRon)
            : existing.credit_limit_ron;
        const nextColor = body.color?.trim() ?? existing.color;

        db.prepare(
          `UPDATE cards SET
            name = ?, card_type = ?, bank_name = ?, last4 = ?, currency = ?,
            initial_balance_ron = ?, credit_limit_ron = ?, color = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          nextName,
          nextType,
          nextBank,
          nextLast4,
          nextCurrency,
          nextInitialBalance,
          nextCreditLimit,
          nextColor,
          now,
          params.id
        );

        return getCardById(params.id);
      },
      {
        body: t.Object({
          name: t.Optional(t.String({ minLength: 1 })),
          cardType: t.Optional(t.Union([t.Literal("debit"), t.Literal("credit")])),
          bankName: t.Optional(t.String()),
          last4: t.Optional(t.String()),
          currency: t.Optional(t.String()),
          initialBalanceRon: t.Optional(t.Number()),
          creditLimitRon: t.Optional(t.Nullable(t.Number({ minimum: 0 }))),
          color: t.Optional(t.String({ minLength: 3 })),
        }),
      }
    )
    .delete("/api/cards/:id", ({ params }) => {
      db.prepare("DELETE FROM cards WHERE id = ?").run(params.id);
      return { deleted: true };
    })
    .get("/api/card-transfers", ({ query }) => {
      const clauses: string[] = [];
      const params: string[] = [];
      if (query.cardId) {
        clauses.push("(ct.from_card_id = ? OR ct.to_card_id = ?)");
        params.push(query.cardId, query.cardId);
      }
      if (query.month) {
        clauses.push("ct.date LIKE ?");
        params.push(`${query.month}%`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return db
        .query(
          `SELECT ct.*,
                  COALESCE(fc.name, ct.from_card_name) as from_card_name,
                  fc.card_type as from_card_type,
                  fc.color as from_card_color,
                  COALESCE(tc.name, ct.to_card_name) as to_card_name,
                  tc.card_type as to_card_type,
                  tc.color as to_card_color
           FROM card_transfers ct
           LEFT JOIN cards fc ON fc.id = ct.from_card_id
           LEFT JOIN cards tc ON tc.id = ct.to_card_id
           ${where}
           ORDER BY ct.date DESC, ct.created_at DESC, ct.id DESC`
        )
        .all(...params);
    })
    .post(
      "/api/card-transfers",
      ({ body, set }) => {
        if (body.fromCardId === body.toCardId) {
          set.status = 400;
          return { error: "Source and destination cards must be different" };
        }

        const fromCard = db
          .query<{ id: string; name: string }, [string]>("SELECT id, name FROM cards WHERE id = ?")
          .get(body.fromCardId);
        if (!fromCard) {
          set.status = 404;
          return { error: "Source card not found" };
        }

        const toCard = db
          .query<{ id: string; name: string }, [string]>("SELECT id, name FROM cards WHERE id = ?")
          .get(body.toCardId);
        if (!toCard) {
          set.status = 404;
          return { error: "Destination card not found" };
        }

        const id = newId("trf");
        const now = new Date().toISOString();
        const amountRon = round2(body.amountRon);
        const feeRon = round2(body.feeRon ?? 0);
        const description =
          (body.description ?? "").trim() || `Transfer: ${fromCard.name} -> ${toCard.name}`;

        db.prepare(
          `INSERT INTO card_transfers (
            id, from_card_id, to_card_id, from_card_name, to_card_name,
            date, amount_ron, fee_ron, description, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          fromCard.id,
          toCard.id,
          fromCard.name,
          toCard.name,
          body.date,
          amountRon,
          feeRon,
          description,
          (body.notes ?? "").trim(),
          now
        );

        return {
          transfer: getTransferById(id),
          fromCard: getCardById(fromCard.id),
          toCard: getCardById(toCard.id),
        };
      },
      {
        body: t.Object({
          fromCardId: t.String({ minLength: 1 }),
          toCardId: t.String({ minLength: 1 }),
          date: t.String({ minLength: 8 }),
          amountRon: t.Number({ minimum: 0.01 }),
          feeRon: t.Optional(t.Number({ minimum: 0 })),
          description: t.Optional(t.String()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/card-transfers/:id", ({ params }) => {
      db.prepare("DELETE FROM card_transfers WHERE id = ?").run(params.id);
      return { deleted: true };
    })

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
      if (query.cardId) {
        if (query.cardId === "unassigned") {
          clauses.push("t.card_id IS NULL");
        } else {
          clauses.push("t.card_id = ?");
          params.push(query.cardId);
        }
      }
      if (query.status && (query.status === "matched" || query.status === "unmatched")) {
        clauses.push("t.reconciliation_status = ?");
        params.push(query.status);
      }
      if (query.search) {
        clauses.push(
          "(LOWER(t.description) LIKE ? OR LOWER(t.merchant) LIKE ? OR LOWER(t.notes) LIKE ? OR LOWER(COALESCE(card.name, '')) LIKE ?)"
        );
        const needle = `%${query.search.toLowerCase()}%`;
        params.push(needle, needle, needle, needle);
      }

      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return db
        .query(
          `${TRANSACTION_LEDGER_CTE}
           SELECT t.*,
                  c.name as category_name,
                  c.color as category_color,
                  card.name as card_name,
                  card.card_type as card_type,
                  card.color as card_color,
                  card.last4 as card_last4,
                  (SELECT COUNT(*) FROM receipt_items ri WHERE ri.receipt_id = t.receipt_id) as receipt_item_count
           FROM ledger t
           LEFT JOIN categories c ON c.id = t.category_id
           LEFT JOIN cards card ON card.id = t.card_id
           ${where}
           ORDER BY t.date DESC, t.created_at DESC, t.id DESC`
        )
        .all(...params);
    })
    .post(
      "/api/transactions",
      ({ body, set }) => {
        const cardId = normalizeCardId(body.cardId);
        if (cardId && !cardExists(cardId)) {
          set.status = 400;
          return { error: "Card not found" };
        }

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
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', NULL, NULL, ?, ?, ?)`
        ).run(
          id,
          body.type,
          body.date,
          body.description.trim(),
          (body.merchant ?? "").trim(),
          body.categoryId ?? null,
          cardId,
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
          cardId: t.Optional(t.Nullable(t.String())),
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
            card_id: string | null;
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

        const nextCardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : existing.card_id;
        if (nextCardId && !cardExists(nextCardId)) {
          set.status = 400;
          return { error: "Card not found" };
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
            type = ?, date = ?, description = ?, merchant = ?, category_id = ?, card_id = ?,
            original_amount = ?, original_currency = ?, amount_ron = ?, exchange_rate = ?,
            commission_ron = ?, total_ron = ?, notes = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          nextType,
          body.date ?? existing.date,
          body.description?.trim() ?? existing.description,
          body.merchant?.trim() ?? existing.merchant,
          body.categoryId !== undefined ? body.categoryId : existing.category_id,
          nextCardId,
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
          cardId: t.Optional(t.Nullable(t.String())),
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
      async ({ body, set }) => {
        const cardId = normalizeCardId(body.cardId);
        if (cardId && !cardExists(cardId)) {
          set.status = 400;
          return { error: "Card not found" };
        }
        const rawBytes = new TextEncoder().encode(body.csvText);
        return processBankStatementImport({
          rawBytes,
          csvText: body.csvText,
          filename: body.filename || "statement.csv",
          bankName: body.bankName || "Bank CSV",
          mimeType: "text/csv",
          cardId,
          delimiter: body.delimiter,
          mapping: body.mapping as Partial<ColumnMapping> | undefined,
        });
      },
      {
        body: t.Object({
          csvText: t.String(),
          filename: t.Optional(t.String()),
          bankName: t.Optional(t.String()),
          cardId: t.Optional(t.Nullable(t.String())),
          delimiter: t.Optional(t.String()),
          mapping: t.Optional(t.Record(t.String(), t.Number())),
        }),
      }
    )
    .post(
      "/api/bank/import-file",
      async ({ body, set }) => {
        const file = body.file;
        if (!file) {
          set.status = 400;
          return { error: "Missing bank statement file" };
        }
        const cardId = normalizeCardId(body.cardId);
        if (cardId && !cardExists(cardId)) {
          set.status = 400;
          return { error: "Card not found" };
        }

        let parsedMapping: Partial<ColumnMapping> | undefined;
        if (body.mapping && body.mapping.trim().length > 0) {
          try {
            parsedMapping = JSON.parse(body.mapping) as Partial<ColumnMapping>;
          } catch {
            set.status = 400;
            return { error: "Invalid column mapping JSON" };
          }
        }

        const rawBytes = new Uint8Array(await file.arrayBuffer());
        const csvText = new TextDecoder("utf-8").decode(rawBytes);

        return processBankStatementImport({
          rawBytes,
          csvText,
          filename: file.name || "statement.csv",
          bankName: (body.bankName ?? "").trim() || "Bank CSV",
          mimeType: file.type || "text/csv",
          cardId,
          delimiter: body.delimiter || undefined,
          mapping: parsedMapping,
        });
      },
      {
        body: t.Object({
          file: t.File(),
          bankName: t.Optional(t.String()),
          cardId: t.Optional(t.String()),
          delimiter: t.Optional(t.String()),
          mapping: t.Optional(t.String()),
        }),
      }
    )
    .get("/api/bank/imports", () => {
      const rows = db
        .query<Record<string, unknown>, []>(
          `${BANK_IMPORTS_ENRICHED_SELECT} ORDER BY bi.imported_at DESC`
        )
        .all();
      return rows.map((row) => ({ ...row, has_file: Boolean(row.has_file) }));
    })
    .get("/api/bank/imports/:id/download", async ({ params, set }) => {
      const row = db
        .query<{ filename: string; stored_filename: string; mime_type: string }, [string]>(
          "SELECT filename, stored_filename, mime_type FROM bank_imports WHERE id = ?"
        )
        .get(params.id);
      if (!row || !row.stored_filename) {
        set.status = 404;
        return { error: "Saved bank statement file not found" };
      }
      const safeStored = basename(row.stored_filename);
      const diskPath = join(statementsDir, safeStored);
      const file = Bun.file(diskPath);
      if (!(await file.exists())) {
        set.status = 404;
        return { error: "Statement file not found on disk" };
      }
      const downloadName = basename(row.filename || safeStored).replace(/["\r\n]/g, "_");
      return new Response(file, {
        headers: {
          "Content-Type": row.mime_type || "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${downloadName}"`,
        },
      });
    })
    .patch(
      "/api/bank/imports/:id",
      ({ params, body, set }) => {
        const existing = db
          .query<{ id: string; bank_name: string; card_id: string | null }, [string]>(
            "SELECT id, bank_name, card_id FROM bank_imports WHERE id = ?"
          )
          .get(params.id);
        if (!existing) {
          set.status = 404;
          return { error: "Bank statement import not found" };
        }
        const nextCardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : existing.card_id;
        if (nextCardId && !cardExists(nextCardId)) {
          set.status = 400;
          return { error: "Card not found" };
        }
        const nextBankName =
          body.bankName !== undefined ? body.bankName.trim() || existing.bank_name : existing.bank_name;

        db.prepare("UPDATE bank_imports SET card_id = ?, bank_name = ? WHERE id = ?").run(
          nextCardId,
          nextBankName,
          params.id
        );
        return getBankImportById(params.id);
      },
      {
        body: t.Object({
          cardId: t.Optional(t.Nullable(t.String())),
          bankName: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/bank/imports/:id", ({ params, set }) => {
      const existing = db
        .query<{ id: string; stored_filename: string }, [string]>(
          "SELECT id, stored_filename FROM bank_imports WHERE id = ?"
        )
        .get(params.id);
      if (!existing) {
        set.status = 404;
        return { error: "Bank statement import not found" };
      }

      db.prepare(
        `UPDATE transactions
         SET reconciliation_status = 'unmatched', bank_entry_id = NULL
         WHERE bank_entry_id IN (SELECT id FROM bank_entries WHERE import_id = ?)`
      ).run(params.id);
      db.prepare("DELETE FROM bank_imports WHERE id = ?").run(params.id);

      if (existing.stored_filename) {
        rmSync(join(statementsDir, basename(existing.stored_filename)), { force: true });
      }
      return { deleted: true };
    })
    .get("/api/bank/entries", ({ query }) => {
      const clauses: string[] = [];
      const params: string[] = [];
      if (query.status && query.status !== "all") {
        clauses.push("be.status = ?");
        params.push(query.status);
      }
      if (query.cardId) {
        if (query.cardId === "unassigned") {
          clauses.push("bi.card_id IS NULL");
        } else {
          clauses.push("bi.card_id = ?");
          params.push(query.cardId);
        }
      }
      if (query.importId) {
        clauses.push("be.import_id = ?");
        params.push(query.importId);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const entries = db
        .query<BankEntryRecord & { matched_tx_description?: string }, string[]>(
          `SELECT be.*,
                  bi.filename as import_filename,
                  bi.bank_name as bank_name,
                  bi.card_id as card_id,
                  c.name as card_name,
                  c.card_type as card_type,
                  c.color as card_color,
                  t.description as matched_tx_description,
                  t.total_ron as matched_tx_total_ron,
                  t.original_amount as matched_tx_original_amount,
                  t.original_currency as matched_tx_original_currency
           FROM bank_entries be
           JOIN bank_imports bi ON bi.id = be.import_id
           LEFT JOIN cards c ON c.id = bi.card_id
           LEFT JOIN transactions t ON t.id = be.matched_transaction_id
           ${where}
           ORDER BY be.booking_date DESC, be.created_at DESC`
        )
        .all(...params);

      return entries.map((entry) => ({
        ...entry,
        suggestions: entry.status === "unmatched" ? findMatchSuggestions(db, entry) : [],
      }));
    })
    .post(
      "/api/bank/entries/:id/match",
      ({ params, body, set }) => {
        const entry = db
          .query<BankEntryRecord & { import_card_id: string | null }, [string]>(
            `SELECT be.*, bi.card_id as import_card_id
             FROM bank_entries be
             JOIN bank_imports bi ON bi.id = be.import_id
             WHERE be.id = ?`
          )
          .get(params.id);
        if (!entry) {
          set.status = 404;
          return { error: "Bank entry not found" };
        }

        const tx = db
          .query<{
            id: string;
            type: "income" | "expense";
            card_id: string | null;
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

        let nextCardId = tx.card_id;
        if (body.cardId !== undefined) {
          nextCardId = normalizeCardId(body.cardId);
          if (nextCardId && !cardExists(nextCardId)) {
            set.status = 400;
            return { error: "Card not found" };
          }
        } else if (tx.card_id === null && entry.import_card_id) {
          nextCardId = entry.import_card_id;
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
            date = ?, card_id = ?, reconciliation_status = 'matched', bank_entry_id = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          amountRon,
          exchangeRate,
          commissionRon,
          totalRon,
          body.updateDate ? entry.booking_date : tx.date,
          nextCardId,
          entry.id,
          now,
          tx.id
        );

        db.prepare(
          "UPDATE bank_entries SET status = 'matched', matched_transaction_id = ? WHERE id = ?"
        ).run(tx.id, entry.id);

        return {
          matched: true,
          transaction: getTransactionById(tx.id),
          bankEntry: db.query("SELECT * FROM bank_entries WHERE id = ?").get(entry.id),
        };
      },
      {
        body: t.Object({
          transactionId: t.String(),
          cardId: t.Optional(t.Nullable(t.String())),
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
          .query<BankEntryRecord & { import_card_id: string | null }, [string]>(
            `SELECT be.*, bi.card_id as import_card_id
             FROM bank_entries be
             JOIN bank_imports bi ON bi.id = be.import_id
             WHERE be.id = ?`
          )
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
            transaction: getTransactionById(targetTx.id),
          };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : entry.import_card_id;
        if (cardId && !cardExists(cardId)) {
          set.status = 400;
          return { error: "Card not found" };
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
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'bank_import', 'matched', NULL, ?, ?, ?, ?)`
        ).run(
          txId,
          txType,
          entry.booking_date,
          (body.description ?? entry.description).trim(),
          (body.merchant ?? "").trim(),
          body.categoryId ?? defaultCat,
          cardId,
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
          transaction: getTransactionById(txId),
        };
      },
      {
        body: t.Object({
          categoryId: t.Optional(t.String()),
          cardId: t.Optional(t.Nullable(t.String())),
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
          `SELECT r.*, t.id as transaction_id, t.category_id as category_id, t.card_id as card_id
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
          `SELECT r.*, t.id as transaction_id, t.category_id as category_id, t.card_id as card_id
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

        const cardId = normalizeCardId(body.cardId);
        if (cardId && !cardExists(cardId)) {
          set.status = 400;
          return { error: "Card not found" };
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
                date = ?, description = ?, merchant = ?, category_id = ?, card_id = ?,
                original_amount = ?, original_currency = ?, amount_ron = ?, exchange_rate = ?,
                total_ron = ?, notes = ?, updated_at = ?
               WHERE id = ?`
            ).run(
              body.receiptDate,
              description,
              body.merchant.trim(),
              body.categoryId ?? "cat_groceries",
              cardId,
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
                id, type, date, description, merchant, category_id, card_id,
                original_amount, original_currency, amount_ron, exchange_rate,
                commission_ron, total_ron, source, reconciliation_status,
                receipt_id, bank_entry_id, notes, created_at, updated_at
              ) VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'receipt', 'unmatched', ?, NULL, ?, ?, ?)`
            ).run(
              linkedTxId,
              body.receiptDate,
              description,
              body.merchant.trim(),
              body.categoryId ?? "cat_groceries",
              cardId,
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
          cardId: t.Optional(t.Nullable(t.String())),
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

      const cardBalances = db
        .query<{ card_type: "debit" | "credit"; current_balance_ron: number }, []>(
          `SELECT c.card_type,
                  ROUND(
                    c.initial_balance_ron
                    + COALESCE(tx.income_ron, 0)
                    - COALESCE(tx.expenses_ron, 0)
                    + COALESCE(tin.transfers_in_ron, 0)
                    - COALESCE(tout.transfers_out_ron, 0),
                    2
                  ) as current_balance_ron
           FROM cards c
           LEFT JOIN (
             SELECT card_id,
                    ROUND(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 2) as income_ron,
                    ROUND(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 2) as expenses_ron
             FROM transactions
             WHERE card_id IS NOT NULL
             GROUP BY card_id
           ) tx ON tx.card_id = c.id
           LEFT JOIN (
             SELECT to_card_id as card_id, ROUND(SUM(amount_ron), 2) as transfers_in_ron
             FROM card_transfers WHERE to_card_id IS NOT NULL GROUP BY to_card_id
           ) tin ON tin.card_id = c.id
           LEFT JOIN (
             SELECT from_card_id as card_id, ROUND(SUM(amount_ron + fee_ron), 2) as transfers_out_ron
             FROM card_transfers WHERE from_card_id IS NOT NULL GROUP BY from_card_id
           ) tout ON tout.card_id = c.id`
        )
        .all();

      const cardsSummary = {
        cardCount: cardBalances.length,
        totalBalanceRon: round2(
          cardBalances.reduce((sum, c) => sum + (Number(c.current_balance_ron) || 0), 0)
        ),
        debitBalanceRon: round2(
          cardBalances
            .filter((c) => c.card_type === "debit")
            .reduce((sum, c) => sum + (Number(c.current_balance_ron) || 0), 0)
        ),
        creditBalanceRon: round2(
          cardBalances
            .filter((c) => c.card_type === "credit")
            .reduce((sum, c) => sum + (Number(c.current_balance_ron) || 0), 0)
        ),
      };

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
        cardsSummary,
        categoryBreakdown,
        dailySeries,
        monthlySeries,
        currencyBreakdown,
        topReceiptItems,
        topMerchants,
      };
    });
}
