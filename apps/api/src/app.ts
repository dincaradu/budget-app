import { cors } from "@elysiajs/cors";
import { Elysia, t } from "elysia";
import { mkdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { newId, type DbClient } from "./db";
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
           CAST(
             ROUND(
               CAST(
                 SUM(CASE WHEN t.type = 'income' THEN t.total_ron ELSE -t.total_ron END)
                 OVER (
                   ORDER BY t.date ASC, t.created_at ASC, t.id ASC
                   ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                 ) AS NUMERIC
               ),
               2
             ) AS DOUBLE PRECISION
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
         CAST(
           ROUND(
             CAST(
               c.initial_balance_ron
               + COALESCE(tx.income_ron, 0)
               - COALESCE(tx.expenses_ron, 0)
               + COALESCE(tin.transfers_in_ron, 0)
               - COALESCE(tout.transfers_out_ron, 0)
               AS NUMERIC
             ),
             2
           ) AS DOUBLE PRECISION
         ) as current_balance_ron
  FROM cards c
  LEFT JOIN (
    SELECT card_id,
           CAST(ROUND(CAST(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END) AS NUMERIC), 2) AS DOUBLE PRECISION) as income_ron,
           CAST(ROUND(CAST(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END) AS NUMERIC), 2) AS DOUBLE PRECISION) as expenses_ron,
           CAST(COUNT(*) AS INTEGER) as tx_count
    FROM transactions
    WHERE card_id IS NOT NULL
    GROUP BY card_id
  ) tx ON tx.card_id = c.id
  LEFT JOIN (
    SELECT to_card_id as card_id,
           CAST(ROUND(CAST(SUM(amount_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as transfers_in_ron
    FROM card_transfers
    WHERE to_card_id IS NOT NULL
    GROUP BY to_card_id
  ) tin ON tin.card_id = c.id
  LEFT JOIN (
    SELECT from_card_id as card_id,
           CAST(ROUND(CAST(SUM(amount_ron + fee_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as transfers_out_ron
    FROM card_transfers
    WHERE from_card_id IS NOT NULL
    GROUP BY from_card_id
  ) tout ON tout.card_id = c.id
  LEFT JOIN (
    SELECT card_id, CAST(COUNT(*) AS INTEGER) as statement_count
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
           CAST(COUNT(*) AS INTEGER) as total_entries,
           CAST(SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END) AS INTEGER) as matched_count,
           CAST(SUM(CASE WHEN status = 'unmatched' THEN 1 ELSE 0 END) AS INTEGER) as unmatched_count,
           CAST(SUM(CASE WHEN status = 'ignored' THEN 1 ELSE 0 END) AS INTEGER) as ignored_count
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
export function createApp(db: DbClient, options?: AppOptions) {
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

  async function cardExists(cardId: string): Promise<boolean> {
    const row = await db.queryOne("SELECT 1 as ok FROM cards WHERE id = $1", [cardId]);
    return Boolean(row);
  }

  async function getCardById(id: string) {
    return db.queryOne(`${CARDS_ENRICHED_SELECT} WHERE c.id = $1`, [id]);
  }

  async function getBankImportById(id: string) {
    const row = await db.queryOne<Record<string, unknown>>(
      `${BANK_IMPORTS_ENRICHED_SELECT} WHERE bi.id = $1`,
      [id]
    );
    if (!row) return null;
    return { ...row, has_file: Boolean(row.has_file) };
  }

  async function getTransferById(id: string) {
    return db.queryOne(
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
       WHERE ct.id = $1`,
      [id]
    );
  }

  async function getTransactionById(id: string) {
    return db.queryOne(
      `${TRANSACTION_LEDGER_CTE}
       SELECT t.*,
              c.name as category_name,
              c.color as category_color,
              card.name as card_name,
              card.card_type as card_type,
              card.color as card_color,
              card.last4 as card_last4,
              (SELECT CAST(COUNT(*) AS INTEGER) FROM receipt_items ri WHERE ri.receipt_id = t.receipt_id) as receipt_item_count
       FROM ledger t
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN cards card ON card.id = t.card_id
       WHERE t.id = $1`,
      [id]
    );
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

    await db.execute(
      `INSERT INTO bank_imports (
        id, filename, bank_name, row_count, imported_at,
        card_id, stored_filename, mime_type, file_size
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        importId,
        safeOrigName,
        params.bankName || "Bank CSV",
        normalized.length,
        now,
        params.cardId,
        storedFilename,
        params.mimeType || "text/csv",
        params.rawBytes.byteLength,
      ]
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
      const inserted = await db.queryOne<{ id: string }>(
        `INSERT INTO bank_entries (
          id, import_id, booking_date, description, direction, settled_ron,
          original_amount, original_currency, fee_ron, is_fee_entry,
          entry_hash, status, matched_transaction_id, raw_json, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'unmatched', NULL, $12, $13)
        ON CONFLICT (entry_hash) DO NOTHING
        RETURNING id`,
        [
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
          now,
        ]
      );
      if (inserted) insertedCount++;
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
    .get("/api/categories", async () => {
      return db.queryAll("SELECT * FROM categories ORDER BY type ASC, name ASC");
    })
    .post(
      "/api/categories",
      async ({ body }) => {
        const id = newId("cat");
        const now = new Date().toISOString();
        await db.execute(
          "INSERT INTO categories (id, name, type, color, monthly_limit_ron, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
          [id, body.name.trim(), body.type, body.color, body.monthlyLimitRon ?? 0, now]
        );
        return db.queryOne("SELECT * FROM categories WHERE id = $1", [id]);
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
      async ({ params, body, set }) => {
        const existing = await db.queryOne<{
          id: string;
          name: string;
          color: string;
          monthly_limit_ron: number;
        }>("SELECT id, name, color, monthly_limit_ron FROM categories WHERE id = $1", [params.id]);
        if (!existing) {
          set.status = 404;
          return { error: "Category not found" };
        }
        await db.execute(
          "UPDATE categories SET name = $1, color = $2, monthly_limit_ron = $3 WHERE id = $4",
          [
            body.name?.trim() ?? existing.name,
            body.color ?? existing.color,
            body.monthlyLimitRon ?? existing.monthly_limit_ron,
            params.id,
          ]
        );
        return db.queryOne("SELECT * FROM categories WHERE id = $1", [params.id]);
      },
      {
        body: t.Object({
          name: t.Optional(t.String({ minLength: 1 })),
          color: t.Optional(t.String({ minLength: 3 })),
          monthlyLimitRon: t.Optional(t.Number({ minimum: 0 })),
        }),
      }
    )
    .delete("/api/categories/:id", async ({ params }) => {
      await db.execute("DELETE FROM categories WHERE id = $1", [params.id]);
      return { deleted: true };
    })

    // ---------------- FX Rates & Settings ----------------
    .get("/api/fx-rates", async () => {
      return db.queryAll("SELECT * FROM fx_rates ORDER BY currency ASC");
    })
    .put(
      "/api/fx-rates/:currency",
      async ({ params, body }) => {
        const currency = params.currency.trim().toUpperCase();
        const now = new Date().toISOString();
        await db.execute(
          `INSERT INTO fx_rates (currency, rate_to_ron, updated_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (currency) DO UPDATE SET rate_to_ron = excluded.rate_to_ron, updated_at = excluded.updated_at`,
          [currency, body.rateToRon, now]
        );
        return db.queryOne("SELECT * FROM fx_rates WHERE currency = $1", [currency]);
      },
      {
        body: t.Object({
          rateToRon: t.Number({ minimum: 0.0001 }),
        }),
      }
    )
    .get("/api/settings", async () => {
      const rows = await db.queryAll<{ key: string; value: string }>(
        "SELECT key, value FROM settings"
      );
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
        openaiBaseUrl:
          process.env.OPENAI_BASE_URL || map.openai_base_url || "https://api.openai.com/v1",
      };
    })
    .put(
      "/api/settings",
      async ({ body }) => {
        const now = new Date().toISOString();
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
            await db.execute(
              `INSERT INTO settings (key, value, updated_at)
               VALUES ($1, $2, $3)
               ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
              [key, val.trim(), now]
            );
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
    .get("/api/cards", async () => {
      return db.queryAll(`${CARDS_ENRICHED_SELECT} ORDER BY c.card_type ASC, c.name ASC`);
    })
    .post(
      "/api/cards",
      async ({ body, set }) => {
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

        await db.execute(
          `INSERT INTO cards (
            id, name, card_type, bank_name, last4, currency,
            initial_balance_ron, credit_limit_ron, color, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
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
            now,
          ]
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
      async ({ params, body, set }) => {
        const existing = await db.queryOne<{
          id: string;
          name: string;
          card_type: "debit" | "credit";
          bank_name: string;
          last4: string;
          currency: string;
          initial_balance_ron: number;
          credit_limit_ron: number | null;
          color: string;
        }>("SELECT * FROM cards WHERE id = $1", [params.id]);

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

        await db.execute(
          `UPDATE cards SET
            name = $1, card_type = $2, bank_name = $3, last4 = $4, currency = $5,
            initial_balance_ron = $6, credit_limit_ron = $7, color = $8, updated_at = $9
           WHERE id = $10`,
          [
            nextName,
            nextType,
            nextBank,
            nextLast4,
            nextCurrency,
            nextInitialBalance,
            nextCreditLimit,
            nextColor,
            now,
            params.id,
          ]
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
    .delete("/api/cards/:id", async ({ params }) => {
      await db.execute("DELETE FROM cards WHERE id = $1", [params.id]);
      return { deleted: true };
    })
    .get("/api/card-transfers", async ({ query }) => {
      const clauses: string[] = [];
      const params: string[] = [];
      if (query.cardId) {
        params.push(query.cardId);
        const p1 = `$${params.length}`;
        params.push(query.cardId);
        const p2 = `$${params.length}`;
        clauses.push(`(ct.from_card_id = ${p1} OR ct.to_card_id = ${p2})`);
      }
      if (query.month) {
        params.push(`${query.month}%`);
        clauses.push(`ct.date LIKE $${params.length}`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return db.queryAll(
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
         ORDER BY ct.date DESC, ct.created_at DESC, ct.id DESC`,
        params
      );
    })
    .post(
      "/api/card-transfers",
      async ({ body, set }) => {
        if (body.fromCardId === body.toCardId) {
          set.status = 400;
          return { error: "Source and destination cards must be different" };
        }

        const fromCard = await db.queryOne<{ id: string; name: string }>(
          "SELECT id, name FROM cards WHERE id = $1",
          [body.fromCardId]
        );
        if (!fromCard) {
          set.status = 404;
          return { error: "Source card not found" };
        }

        const toCard = await db.queryOne<{ id: string; name: string }>(
          "SELECT id, name FROM cards WHERE id = $1",
          [body.toCardId]
        );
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

        await db.execute(
          `INSERT INTO card_transfers (
            id, from_card_id, to_card_id, from_card_name, to_card_name,
            date, amount_ron, fee_ron, description, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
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
            now,
          ]
        );

        return {
          transfer: await getTransferById(id),
          fromCard: await getCardById(fromCard.id),
          toCard: await getCardById(toCard.id),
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
    .delete("/api/card-transfers/:id", async ({ params }) => {
      await db.execute("DELETE FROM card_transfers WHERE id = $1", [params.id]);
      return { deleted: true };
    })

    // ---------------- Transactions ----------------
    .get("/api/transactions", async ({ query }) => {
      const clauses: string[] = [];
      const params: (string | number)[] = [];

      if (query.month) {
        params.push(`${query.month}%`);
        clauses.push(`t.date LIKE $${params.length}`);
      }
      if (query.type && (query.type === "income" || query.type === "expense")) {
        params.push(query.type);
        clauses.push(`t.type = $${params.length}`);
      }
      if (query.categoryId) {
        params.push(query.categoryId);
        clauses.push(`t.category_id = $${params.length}`);
      }
      if (query.cardId) {
        if (query.cardId === "unassigned") {
          clauses.push("t.card_id IS NULL");
        } else {
          params.push(query.cardId);
          clauses.push(`t.card_id = $${params.length}`);
        }
      }
      if (query.status && (query.status === "matched" || query.status === "unmatched")) {
        params.push(query.status);
        clauses.push(`t.reconciliation_status = $${params.length}`);
      }
      if (query.search) {
        const needle = `%${query.search.toLowerCase()}%`;
        params.push(needle);
        const p1 = `$${params.length}`;
        params.push(needle);
        const p2 = `$${params.length}`;
        params.push(needle);
        const p3 = `$${params.length}`;
        params.push(needle);
        const p4 = `$${params.length}`;
        clauses.push(
          `(LOWER(t.description) LIKE ${p1} OR LOWER(t.merchant) LIKE ${p2} OR LOWER(t.notes) LIKE ${p3} OR LOWER(COALESCE(card.name, '')) LIKE ${p4})`
        );
      }

      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return db.queryAll(
        `${TRANSACTION_LEDGER_CTE}
         SELECT t.*,
                c.name as category_name,
                c.color as category_color,
                card.name as card_name,
                card.card_type as card_type,
                card.color as card_color,
                card.last4 as card_last4,
                (SELECT CAST(COUNT(*) AS INTEGER) FROM receipt_items ri WHERE ri.receipt_id = t.receipt_id) as receipt_item_count
         FROM ledger t
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN cards card ON card.id = t.card_id
         ${where}
         ORDER BY t.date DESC, t.created_at DESC, t.id DESC`,
        params
      );
    })
    .post(
      "/api/transactions",
      async ({ body, set }) => {
        const cardId = normalizeCardId(body.cardId);
        if (cardId && !(await cardExists(cardId))) {
          set.status = 400;
          return { error: "Card not found" };
        }

        const id = newId("tx");
        const now = new Date().toISOString();
        const currency = (body.originalCurrency ?? "RON").trim().toUpperCase();
        const { amountRon, exchangeRate } = await normalizeToRon(
          db,
          body.originalAmount,
          currency,
          body.amountRon,
          body.exchangeRate
        );
        const commissionRon = round2(body.commissionRon ?? 0);
        const totalRon = computeTotalRon(body.type, amountRon, commissionRon);

        await db.execute(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'unmatched', NULL, NULL, $15, $16, $17)`,
          [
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
            now,
          ]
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
      async ({ params, body, set }) => {
        const existing = await db.queryOne<{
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
        }>("SELECT * FROM transactions WHERE id = $1", [params.id]);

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
        if (nextCardId && !(await cardExists(nextCardId))) {
          set.status = 400;
          return { error: "Card not found" };
        }

        const nextType = body.type ?? existing.type;
        const nextOriginalAmount = round2(Math.abs(body.originalAmount ?? existing.original_amount));
        const nextCurrency = (body.originalCurrency ?? existing.original_currency).trim().toUpperCase();

        let amountRon: number;
        let exchangeRate: number;

        if (nextCurrency === "RON") {
          ({ amountRon, exchangeRate } = await normalizeToRon(
            db,
            nextOriginalAmount,
            "RON",
            body.amountRon,
            1
          ));
        } else if (body.amountRon !== undefined || body.exchangeRate !== undefined) {
          ({ amountRon, exchangeRate } = await normalizeToRon(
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
            ({ amountRon, exchangeRate } = await normalizeToRon(
              db,
              nextOriginalAmount,
              nextCurrency,
              undefined,
              existing.exchange_rate
            ));
          }
        } else {
          ({ amountRon, exchangeRate } = await normalizeToRon(db, nextOriginalAmount, nextCurrency));
        }

        const commissionRon = round2(body.commissionRon ?? existing.commission_ron);
        const totalRon = computeTotalRon(nextType, amountRon, commissionRon);
        const now = new Date().toISOString();

        await db.execute(
          `UPDATE transactions SET
            type = $1, date = $2, description = $3, merchant = $4, category_id = $5, card_id = $6,
            original_amount = $7, original_currency = $8, amount_ron = $9, exchange_rate = $10,
            commission_ron = $11, total_ron = $12, notes = $13, updated_at = $14
           WHERE id = $15`,
          [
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
            params.id,
          ]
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
    .delete("/api/transactions/:id", async ({ params }) => {
      await db.execute(
        "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1",
        [params.id]
      );
      await db.execute("DELETE FROM transactions WHERE id = $1", [params.id]);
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
        if (cardId && !(await cardExists(cardId))) {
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
        if (cardId && !(await cardExists(cardId))) {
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
    .get("/api/bank/imports", async () => {
      const rows = await db.queryAll<Record<string, unknown>>(
        `${BANK_IMPORTS_ENRICHED_SELECT} ORDER BY bi.imported_at DESC`
      );
      return rows.map((row) => ({ ...row, has_file: Boolean(row.has_file) }));
    })
    .get("/api/bank/imports/:id/download", async ({ params, set }) => {
      const row = await db.queryOne<{
        filename: string;
        stored_filename: string;
        mime_type: string;
      }>("SELECT filename, stored_filename, mime_type FROM bank_imports WHERE id = $1", [params.id]);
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
      async ({ params, body, set }) => {
        const existing = await db.queryOne<{
          id: string;
          bank_name: string;
          card_id: string | null;
        }>("SELECT id, bank_name, card_id FROM bank_imports WHERE id = $1", [params.id]);
        if (!existing) {
          set.status = 404;
          return { error: "Bank statement import not found" };
        }
        const nextCardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : existing.card_id;
        if (nextCardId && !(await cardExists(nextCardId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        const nextBankName =
          body.bankName !== undefined ? body.bankName.trim() || existing.bank_name : existing.bank_name;

        await db.execute("UPDATE bank_imports SET card_id = $1, bank_name = $2 WHERE id = $3", [
          nextCardId,
          nextBankName,
          params.id,
        ]);
        return getBankImportById(params.id);
      },
      {
        body: t.Object({
          cardId: t.Optional(t.Nullable(t.String())),
          bankName: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/bank/imports/:id", async ({ params, set }) => {
      const existing = await db.queryOne<{ id: string; stored_filename: string }>(
        "SELECT id, stored_filename FROM bank_imports WHERE id = $1",
        [params.id]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Bank statement import not found" };
      }

      await db.execute(
        `UPDATE transactions
         SET reconciliation_status = 'unmatched', bank_entry_id = NULL
         WHERE bank_entry_id IN (SELECT id FROM bank_entries WHERE import_id = $1)`,
        [params.id]
      );
      await db.execute("DELETE FROM bank_imports WHERE id = $1", [params.id]);

      if (existing.stored_filename) {
        rmSync(join(statementsDir, basename(existing.stored_filename)), { force: true });
      }
      return { deleted: true };
    })
    .get("/api/bank/entries", async ({ query }) => {
      const clauses: string[] = [];
      const params: string[] = [];
      if (query.status && query.status !== "all") {
        params.push(query.status);
        clauses.push(`be.status = $${params.length}`);
      }
      if (query.cardId) {
        if (query.cardId === "unassigned") {
          clauses.push("bi.card_id IS NULL");
        } else {
          params.push(query.cardId);
          clauses.push(`bi.card_id = $${params.length}`);
        }
      }
      if (query.importId) {
        params.push(query.importId);
        clauses.push(`be.import_id = $${params.length}`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const entries = await db.queryAll<BankEntryRecord & { matched_tx_description?: string }>(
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
         ORDER BY be.booking_date DESC, be.created_at DESC`,
        params
      );

      return Promise.all(
        entries.map(async (entry) => ({
          ...entry,
          suggestions: entry.status === "unmatched" ? await findMatchSuggestions(db, entry) : [],
        }))
      );
    })
    .post(
      "/api/bank/entries/:id/match",
      async ({ params, body, set }) => {
        const entry = await db.queryOne<BankEntryRecord & { import_card_id: string | null }>(
          `SELECT be.*, bi.card_id as import_card_id
           FROM bank_entries be
           JOIN bank_imports bi ON bi.id = be.import_id
           WHERE be.id = $1`,
          [params.id]
        );
        if (!entry) {
          set.status = 404;
          return { error: "Bank entry not found" };
        }

        const tx = await db.queryOne<{
          id: string;
          type: "income" | "expense";
          card_id: string | null;
          original_amount: number;
          original_currency: string;
          amount_ron: number;
          commission_ron: number;
          date: string;
        }>("SELECT * FROM transactions WHERE id = $1", [body.transactionId]);

        if (!tx) {
          set.status = 404;
          return { error: "Transaction not found" };
        }

        let nextCardId = tx.card_id;
        if (body.cardId !== undefined) {
          nextCardId = normalizeCardId(body.cardId);
          if (nextCardId && !(await cardExists(nextCardId))) {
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

        await db.execute(
          `UPDATE transactions SET
            amount_ron = $1, exchange_rate = $2, commission_ron = $3, total_ron = $4,
            date = $5, card_id = $6, reconciliation_status = 'matched', bank_entry_id = $7, updated_at = $8
           WHERE id = $9`,
          [
            amountRon,
            exchangeRate,
            commissionRon,
            totalRon,
            body.updateDate ? entry.booking_date : tx.date,
            nextCardId,
            entry.id,
            now,
            tx.id,
          ]
        );

        await db.execute(
          "UPDATE bank_entries SET status = 'matched', matched_transaction_id = $1 WHERE id = $2",
          [tx.id, entry.id]
        );

        return {
          matched: true,
          transaction: await getTransactionById(tx.id),
          bankEntry: await db.queryOne("SELECT * FROM bank_entries WHERE id = $1", [entry.id]),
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
      async ({ params, body, set }) => {
        const entry = await db.queryOne<BankEntryRecord & { import_card_id: string | null }>(
          `SELECT be.*, bi.card_id as import_card_id
           FROM bank_entries be
           JOIN bank_imports bi ON bi.id = be.import_id
           WHERE be.id = $1`,
          [params.id]
        );
        if (!entry) {
          set.status = 404;
          return { error: "Bank entry not found" };
        }

        const now = new Date().toISOString();

        // Option A: attach a separate bank commission row onto an existing transaction
        if (body.attachCommissionToTransactionId) {
          const targetTx = await db.queryOne<{
            id: string;
            type: "income" | "expense";
            amount_ron: number;
            commission_ron: number;
          }>("SELECT id, type, amount_ron, commission_ron FROM transactions WHERE id = $1", [
            body.attachCommissionToTransactionId,
          ]);

          if (!targetTx) {
            set.status = 404;
            return { error: "Target transaction not found" };
          }

          const nextCommission = round2(targetTx.commission_ron + entry.settled_ron);
          const nextTotal = computeTotalRon(targetTx.type, targetTx.amount_ron, nextCommission);
          await db.execute(
            "UPDATE transactions SET commission_ron = $1, total_ron = $2, updated_at = $3 WHERE id = $4",
            [nextCommission, nextTotal, now, targetTx.id]
          );

          await db.execute(
            "UPDATE bank_entries SET status = 'matched', matched_transaction_id = $1 WHERE id = $2",
            [targetTx.id, entry.id]
          );

          return {
            attachedAsCommission: true,
            transaction: await getTransactionById(targetTx.id),
          };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : entry.import_card_id;
        if (cardId && !(await cardExists(cardId))) {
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

        await db.execute(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'bank_import', 'matched', NULL, $14, $15, $16, $17)`,
          [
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
            now,
          ]
        );

        await db.execute(
          "UPDATE bank_entries SET status = 'matched', matched_transaction_id = $1 WHERE id = $2",
          [txId, entry.id]
        );

        return {
          created: true,
          transaction: await getTransactionById(txId),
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
    .post("/api/bank/entries/:id/ignore", async ({ params }) => {
      await db.execute("UPDATE bank_entries SET status = 'ignored' WHERE id = $1", [params.id]);
      return { ignored: true };
    })
    .post("/api/bank/entries/:id/unmatch", async ({ params }) => {
      const entry = await db.queryOne<{ matched_transaction_id: string | null }>(
        "SELECT matched_transaction_id FROM bank_entries WHERE id = $1",
        [params.id]
      );

      if (entry?.matched_transaction_id) {
        await db.execute(
          "UPDATE transactions SET reconciliation_status = 'unmatched', bank_entry_id = NULL WHERE id = $1",
          [entry.matched_transaction_id]
        );
      }
      await db.execute(
        "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE id = $1",
        [params.id]
      );
      return { unmatched: true };
    })

    // ---------------- Receipts & AI Parsing ----------------
    .get("/api/receipts", async () => {
      const receipts = await db.queryAll<Record<string, unknown>>(
        `SELECT r.*, t.id as transaction_id, t.category_id as category_id, t.card_id as card_id
         FROM receipts r
         LEFT JOIN transactions t ON t.receipt_id = r.id
         ORDER BY r.receipt_date DESC, r.created_at DESC`
      );

      return Promise.all(
        receipts.map(async (r) => ({
          ...r,
          items: await db.queryAll(
            "SELECT * FROM receipt_items WHERE receipt_id = $1 ORDER BY sort_order ASC, id ASC",
            [String(r.id)]
          ),
        }))
      );
    })
    .get("/api/receipts/:id", async ({ params, set }) => {
      const receipt = await db.queryOne<Record<string, unknown>>(
        `SELECT r.*, t.id as transaction_id, t.category_id as category_id, t.card_id as card_id
         FROM receipts r
         LEFT JOIN transactions t ON t.receipt_id = r.id
         WHERE r.id = $1`,
        [params.id]
      );
      if (!receipt) {
        set.status = 404;
        return { error: "Receipt not found" };
      }
      const items = await db.queryAll(
        "SELECT * FROM receipt_items WHERE receipt_id = $1 ORDER BY sort_order ASC, id ASC",
        [params.id]
      );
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
        const { amountRon } = await normalizeToRon(db, parsed.total, parsed.currency);
        const now = new Date().toISOString();

        await db.execute(
          `INSERT INTO receipts (
            id, merchant, receipt_date, currency, subtotal, tax, total, total_ron,
            image_path, original_filename, mime_type, ai_provider, ai_raw_json, status, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending', '', $14)`,
          [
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
            now,
          ]
        );

        for (const [idx, item] of parsed.items.entries()) {
          await db.execute(
            "INSERT INTO receipt_items (id, receipt_id, name, quantity, unit_price, total_price, category_tag, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            [
              newId("ri"),
              receiptId,
              item.name,
              item.quantity,
              item.unitPrice,
              item.totalPrice,
              item.categoryTag,
              idx,
            ]
          );
        }

        // Resolve suggested category id
        const suggestedCat = await db.queryOne<{ id: string }>(
          "SELECT id FROM categories WHERE type = 'expense' AND LOWER(name) = LOWER($1)",
          [parsed.suggestedCategory]
        );

        return {
          receipt: await db.queryOne("SELECT * FROM receipts WHERE id = $1", [receiptId]),
          items: await db.queryAll(
            "SELECT * FROM receipt_items WHERE receipt_id = $1 ORDER BY sort_order ASC, id ASC",
            [receiptId]
          ),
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
      async ({ params, body, set }) => {
        const existing = await db.queryOne<{ id: string }>(
          "SELECT id FROM receipts WHERE id = $1",
          [params.id]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Receipt not found" };
        }

        const cardId = normalizeCardId(body.cardId);
        if (cardId && !(await cardExists(cardId))) {
          set.status = 400;
          return { error: "Card not found" };
        }

        const currency = (body.currency || "RON").trim().toUpperCase();
        const itemsSum = round2(
          body.items.reduce((sum, item) => sum + (Number(item.totalPrice) || 0), 0)
        );
        const total = round2(body.total > 0 ? body.total : itemsSum);
        const { amountRon, exchangeRate } = await normalizeToRon(
          db,
          total,
          currency,
          body.totalRon
        );

        const nextStatus = body.approveToBudget ? "approved" : body.status ?? "pending";
        const now = new Date().toISOString();

        await db.execute(
          `UPDATE receipts SET
            merchant = $1, receipt_date = $2, currency = $3, subtotal = $4, tax = $5,
            total = $6, total_ron = $7, status = $8, notes = $9
           WHERE id = $10`,
          [
            body.merchant.trim(),
            body.receiptDate,
            currency,
            body.subtotal ?? null,
            body.tax ?? null,
            total,
            amountRon,
            nextStatus,
            (body.notes ?? "").trim(),
            params.id,
          ]
        );

        await db.execute("DELETE FROM receipt_items WHERE receipt_id = $1", [params.id]);
        for (const [idx, item] of body.items.entries()) {
          const qty = Math.max(0.01, Number(item.quantity) || 1);
          const totalPrice = round2(Number(item.totalPrice) || 0);
          const unitPrice = round2(Number(item.unitPrice) || totalPrice / qty);
          await db.execute(
            "INSERT INTO receipt_items (id, receipt_id, name, quantity, unit_price, total_price, category_tag, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            [
              newId("ri"),
              params.id,
              item.name.trim() || "Item",
              qty,
              unitPrice,
              totalPrice,
              (item.categoryTag ?? "").trim(),
              idx,
            ]
          );
        }

        let linkedTxId: string | null = null;
        if (body.approveToBudget) {
          const existingTx = await db.queryOne<{ id: string; commission_ron: number }>(
            "SELECT id, commission_ron FROM transactions WHERE receipt_id = $1",
            [params.id]
          );

          const description = `${body.merchant.trim() || "Receipt"} (${body.items.length} items)`;

          if (existingTx) {
            const totalRonWithComm = computeTotalRon("expense", amountRon, existingTx.commission_ron);
            await db.execute(
              `UPDATE transactions SET
                date = $1, description = $2, merchant = $3, category_id = $4, card_id = $5,
                original_amount = $6, original_currency = $7, amount_ron = $8, exchange_rate = $9,
                total_ron = $10, notes = $11, updated_at = $12
               WHERE id = $13`,
              [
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
                existingTx.id,
              ]
            );
            linkedTxId = existingTx.id;
          } else {
            linkedTxId = newId("tx");
            await db.execute(
              `INSERT INTO transactions (
                id, type, date, description, merchant, category_id, card_id,
                original_amount, original_currency, amount_ron, exchange_rate,
                commission_ron, total_ron, source, reconciliation_status,
                receipt_id, bank_entry_id, notes, created_at, updated_at
              ) VALUES ($1, 'expense', $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11, 'receipt', 'unmatched', $12, NULL, $13, $14, $15)`,
              [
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
                now,
              ]
            );
          }
        }

        return {
          receipt: await db.queryOne("SELECT * FROM receipts WHERE id = $1", [params.id]),
          items: await db.queryAll(
            "SELECT * FROM receipt_items WHERE receipt_id = $1 ORDER BY sort_order ASC, id ASC",
            [params.id]
          ),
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
    .delete("/api/receipts/:id", async ({ params }) => {
      await db.execute("DELETE FROM transactions WHERE receipt_id = $1", [params.id]);
      await db.execute("DELETE FROM receipts WHERE id = $1", [params.id]);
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
    .get("/api/reports/overview", async ({ query }) => {
      const month = query.month || new Date().toISOString().slice(0, 7);
      const monthLike = `${month}%`;

      const summaryRow = (await db.queryOne<{
        income_ron: number;
        expense_principal_ron: number;
        commissions_ron: number;
        expenses_total_ron: number;
        tx_count: number;
        unmatched_tx_count: number;
      }>(
        `SELECT
          COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
          COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_ron ELSE 0 END), 0) as expense_principal_ron,
          COALESCE(SUM(commission_ron), 0) as commissions_ron,
          COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expenses_total_ron,
          CAST(COUNT(*) AS INTEGER) as tx_count,
          CAST(COALESCE(SUM(CASE WHEN reconciliation_status = 'unmatched' THEN 1 ELSE 0 END), 0) AS INTEGER) as unmatched_tx_count
         FROM transactions
         WHERE date LIKE $1`,
        [monthLike]
      ))!;

      const bankStats = (await db.queryOne<{ unmatched_bank_count: number }>(
        "SELECT CAST(COUNT(*) AS INTEGER) as unmatched_bank_count FROM bank_entries WHERE status = 'unmatched'"
      ))!;

      const receiptStats = (await db.queryOne<{ receipts_count: number; items_count: number }>(
        `SELECT CAST(COUNT(DISTINCT r.id) AS INTEGER) as receipts_count,
                CAST(COUNT(ri.id) AS INTEGER) as items_count
         FROM receipts r
         LEFT JOIN receipt_items ri ON ri.receipt_id = r.id
         WHERE r.receipt_date LIKE $1`,
        [monthLike]
      ))!;

      const categoryBreakdown = await db.queryAll(
        `SELECT c.id, c.name, c.color, c.monthly_limit_ron as "limitRon",
                COALESCE(SUM(t.total_ron), 0) as "spentRon",
                COALESCE(SUM(t.commission_ron), 0) as "commissionsRon",
                CAST(COUNT(t.id) AS INTEGER) as "txCount"
         FROM categories c
         LEFT JOIN transactions t ON t.category_id = c.id AND t.type = 'expense' AND t.date LIKE $1
         WHERE c.type = 'expense'
         GROUP BY c.id, c.name, c.color, c.monthly_limit_ron
         ORDER BY "spentRon" DESC, c.name ASC`,
        [monthLike]
      );

      const dailyRows = await db.queryAll<{
        date: string;
        income_ron: number;
        expense_ron: number;
        commission_ron: number;
      }>(
        `SELECT date,
                COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
                COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expense_ron,
                COALESCE(SUM(commission_ron), 0) as commission_ron
         FROM transactions
         WHERE date LIKE $1
         GROUP BY date`,
        [monthLike]
      );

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
      const monthlySeries = await Promise.all(
        recentMonths.map(async (m) => {
          const row = (await db.queryOne<{
            income_ron: number;
            expense_ron: number;
            commission_ron: number;
          }>(
            `SELECT
              COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
              COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expense_ron,
              COALESCE(SUM(commission_ron), 0) as commission_ron
             FROM transactions
             WHERE date LIKE $1`,
            [`${m}%`]
          ))!;
          const incomeRon = round2(row.income_ron);
          const expenseRon = round2(row.expense_ron);
          return {
            month: m,
            incomeRon,
            expenseRon,
            commissionRon: round2(row.commission_ron),
            netRon: round2(incomeRon - expenseRon),
          };
        })
      );

      const currencyBreakdown = await db.queryAll(
        `SELECT original_currency as currency,
                CAST(ROUND(CAST(SUM(original_amount) AS NUMERIC), 2) AS DOUBLE PRECISION) as "originalTotal",
                CAST(ROUND(CAST(SUM(amount_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "amountRon",
                CAST(ROUND(CAST(SUM(commission_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "commissionRon",
                CAST(ROUND(CAST(SUM(total_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalRon",
                CAST(COUNT(*) AS INTEGER) as "txCount"
         FROM transactions
         WHERE type = 'expense' AND date LIKE $1
         GROUP BY original_currency
         ORDER BY "totalRon" DESC`,
        [monthLike]
      );

      const topReceiptItems = await db.queryAll(
        `SELECT MIN(ri.name) as name,
                CAST(COUNT(*) AS INTEGER) as occurrences,
                CAST(ROUND(CAST(SUM(ri.quantity) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalQuantity",
                CAST(ROUND(CAST(SUM(ri.total_price) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalSpent",
                r.currency as currency
         FROM receipt_items ri
         JOIN receipts r ON r.id = ri.receipt_id
         WHERE r.receipt_date LIKE $1
         GROUP BY LOWER(ri.name), r.currency
         ORDER BY "totalSpent" DESC
         LIMIT 12`,
        [monthLike]
      );

      const topMerchants = await db.queryAll(
        `SELECT MIN(CASE WHEN TRIM(merchant) != '' THEN merchant ELSE description END) as name,
                CAST(ROUND(CAST(SUM(total_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalRon",
                CAST(COUNT(*) AS INTEGER) as "txCount"
         FROM transactions
         WHERE type = 'expense' AND date LIKE $1
         GROUP BY LOWER(CASE WHEN TRIM(merchant) != '' THEN merchant ELSE description END)
         ORDER BY "totalRon" DESC
         LIMIT 8`,
        [monthLike]
      );

      const netRon = round2(summaryRow.income_ron - summaryRow.expenses_total_ron);
      const savingsRate =
        summaryRow.income_ron > 0
          ? round2((netRon / summaryRow.income_ron) * 100)
          : 0;

      const cardBalances = await db.queryAll<{
        card_type: "debit" | "credit";
        current_balance_ron: number;
      }>(
        `SELECT c.card_type,
                CAST(
                  ROUND(
                    CAST(
                      c.initial_balance_ron
                      + COALESCE(tx.income_ron, 0)
                      - COALESCE(tx.expenses_ron, 0)
                      + COALESCE(tin.transfers_in_ron, 0)
                      - COALESCE(tout.transfers_out_ron, 0)
                      AS NUMERIC
                    ),
                    2
                  ) AS DOUBLE PRECISION
                ) as current_balance_ron
         FROM cards c
         LEFT JOIN (
           SELECT card_id,
                  CAST(ROUND(CAST(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END) AS NUMERIC), 2) AS DOUBLE PRECISION) as income_ron,
                  CAST(ROUND(CAST(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END) AS NUMERIC), 2) AS DOUBLE PRECISION) as expenses_ron
           FROM transactions
           WHERE card_id IS NOT NULL
           GROUP BY card_id
         ) tx ON tx.card_id = c.id
         LEFT JOIN (
           SELECT to_card_id as card_id, CAST(ROUND(CAST(SUM(amount_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as transfers_in_ron
           FROM card_transfers WHERE to_card_id IS NOT NULL GROUP BY to_card_id
         ) tin ON tin.card_id = c.id
         LEFT JOIN (
           SELECT from_card_id as card_id, CAST(ROUND(CAST(SUM(amount_ron + fee_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as transfers_out_ron
           FROM card_transfers WHERE from_card_id IS NOT NULL GROUP BY from_card_id
         ) tout ON tout.card_id = c.id`
      );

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
