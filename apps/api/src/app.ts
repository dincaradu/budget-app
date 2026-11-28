import { cors } from "@elysiajs/cors";
import { Elysia, t } from "elysia";
import { mkdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { newId, type DbClient } from "./db";
import { getBnrSyncStatus, syncBnrRates } from "./services/bnr";
import {
  computeTotalRon,
  getRateInfoForDate,
  getRateToRon,
  normalizeToRon,
  round2,
  round4,
  type ExchangeRateSource,
} from "./services/currency";
import {
  inferColumnMapping,
  normalizeBankRows,
  parseCsvText,
  type ColumnMapping,
} from "./services/csv";
import {
  computeDueDate,
  generateAmortizationSchedule,
  normalizeCustomSchedule,
  recalculateForAprChange,
  recalculateForPrepayment,
  type LoanScheduleMode,
  type LoanType,
  type PrepaymentStrategy,
  type ScheduleInstallment,
} from "./services/loans";
import { findMatchSuggestions, type BankEntryRecord } from "./services/reconciliation";
import { parseReceiptWithAi } from "./services/receiptAi";
import {
  addMonthsYm,
  computeOccurrencesForRule,
  normalizeMonthlyEquivalent,
  parseYearMonth,
  type RecurringExpenseType,
  type RecurringFrequency,
  type RecurringOccurrenceStatus,
} from "./services/recurring";

export interface AppOptions {
  uploadsDir?: string;
  statementsDir?: string;
  bnrFetch?: typeof fetch;
}

const TRANSACTION_LEDGER_CTE = `
  WITH ledger AS (
    SELECT t.*,
           0 as is_planned,
           li_paid.status as loan_installment_status,
           li_paid.scheduled_due_date as loan_scheduled_due_date,
           li_paid.installment_number as loan_installment_number,
           ro_billed.status as recurring_occurrence_status,
           re_billed.is_variable as recurring_is_variable,
           re_billed.expense_type as recurring_expense_type,
           ro_billed.period_month as recurring_period_month,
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
    LEFT JOIN loan_installments li_paid ON li_paid.id = t.loan_installment_id
    LEFT JOIN recurring_occurrences ro_billed ON ro_billed.id = t.recurring_occurrence_id
    LEFT JOIN recurring_expenses re_billed ON re_billed.id = t.recurring_expense_id
  )
`;

const TIMELINE_LEDGER_CTE = `
  WITH combined AS (
    SELECT t.id,
           t.type,
           t.date,
           t.description,
           t.merchant,
           t.category_id,
           t.card_id,
           t.original_amount,
           t.original_currency,
           t.amount_ron,
           t.exchange_rate,
           t.exchange_rate_source,
           t.exchange_rate_date,
           t.commission_ron,
           t.total_ron,
           t.source,
           t.reconciliation_status,
           t.receipt_id,
           t.bank_entry_id,
           t.loan_id,
           t.loan_installment_id,
           t.loan_prepayment_id,
           t.recurring_expense_id,
           t.recurring_occurrence_id,
           t.notes,
           t.created_at,
           t.updated_at,
           0 as is_planned,
           li_paid.status as loan_installment_status,
           li_paid.scheduled_due_date as loan_scheduled_due_date,
           li_paid.installment_number as loan_installment_number,
           ro_billed.status as recurring_occurrence_status,
           re_billed.is_variable as recurring_is_variable,
           re_billed.expense_type as recurring_expense_type,
           ro_billed.period_month as recurring_period_month
    FROM transactions t
    LEFT JOIN loan_installments li_paid ON li_paid.id = t.loan_installment_id
    LEFT JOIN recurring_occurrences ro_billed ON ro_billed.id = t.recurring_occurrence_id
    LEFT JOIN recurring_expenses re_billed ON re_billed.id = t.recurring_expense_id
    UNION ALL
    SELECT ('plan_' || li.id) as id,
           'expense' as type,
           li.effective_due_date as date,
           (l.name || ' — Installment #' || CAST(li.installment_number AS TEXT)) as description,
           l.lender as merchant,
           COALESCE(l.default_category_id, 'cat_loans') as category_id,
           l.default_card_id as card_id,
           CAST(ROUND(CAST(li.principal_amount + li.interest_amount AS NUMERIC), 2) AS DOUBLE PRECISION) as original_amount,
           l.currency as original_currency,
           CAST(ROUND(CAST((li.principal_amount + li.interest_amount) * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as amount_ron,
           CAST(COALESCE(fx.rate_to_ron, 1) AS DOUBLE PRECISION) as exchange_rate,
           COALESCE(fx.source, 'manual') as exchange_rate_source,
           fx.rate_date as exchange_rate_date,
           CAST(ROUND(CAST(li.fee_amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as commission_ron,
           CAST(ROUND(CAST(li.total_amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as total_ron,
           'manual' as source,
           'unmatched' as reconciliation_status,
           CAST(NULL AS TEXT) as receipt_id,
           CAST(NULL AS TEXT) as bank_entry_id,
           l.id as loan_id,
           li.id as loan_installment_id,
           CAST(NULL AS TEXT) as loan_prepayment_id,
           CAST(NULL AS TEXT) as recurring_expense_id,
           CAST(NULL AS TEXT) as recurring_occurrence_id,
           li.notes as notes,
           li.created_at as created_at,
           li.updated_at as updated_at,
           1 as is_planned,
           li.status as loan_installment_status,
           li.scheduled_due_date as loan_scheduled_due_date,
           li.installment_number as loan_installment_number,
           CAST(NULL AS TEXT) as recurring_occurrence_status,
           CAST(NULL AS INTEGER) as recurring_is_variable,
           CAST(NULL AS TEXT) as recurring_expense_type,
           CAST(NULL AS TEXT) as recurring_period_month
    FROM loan_installments li
    JOIN loans l ON l.id = li.loan_id
    LEFT JOIN fx_rates fx ON fx.currency = l.currency
    WHERE li.status IN ('scheduled', 'delayed')
    UNION ALL
    SELECT ('rec_' || ro.id) as id,
           'expense' as type,
           ro.due_date as date,
           re.name as description,
           re.merchant as merchant,
           COALESCE(re.default_category_id, 'cat_other') as category_id,
           re.default_card_id as card_id,
           CAST(ROUND(CAST(re.amount AS NUMERIC), 2) AS DOUBLE PRECISION) as original_amount,
           re.currency as original_currency,
           CAST(ROUND(CAST(re.amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as amount_ron,
           CAST(COALESCE(fx.rate_to_ron, 1) AS DOUBLE PRECISION) as exchange_rate,
           COALESCE(fx.source, 'manual') as exchange_rate_source,
           fx.rate_date as exchange_rate_date,
           CAST(0 AS DOUBLE PRECISION) as commission_ron,
           CAST(ROUND(CAST(re.amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as total_ron,
           'manual' as source,
           'unmatched' as reconciliation_status,
           CAST(NULL AS TEXT) as receipt_id,
           CAST(NULL AS TEXT) as bank_entry_id,
           CAST(NULL AS TEXT) as loan_id,
           CAST(NULL AS TEXT) as loan_installment_id,
           CAST(NULL AS TEXT) as loan_prepayment_id,
           re.id as recurring_expense_id,
           ro.id as recurring_occurrence_id,
           ro.notes as notes,
           ro.created_at as created_at,
           ro.updated_at as updated_at,
           1 as is_planned,
           CAST(NULL AS TEXT) as loan_installment_status,
           CAST(NULL AS TEXT) as loan_scheduled_due_date,
           CAST(NULL AS INTEGER) as loan_installment_number,
           ro.status as recurring_occurrence_status,
           re.is_variable as recurring_is_variable,
           re.expense_type as recurring_expense_type,
           ro.period_month as recurring_period_month
    FROM recurring_occurrences ro
    JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
    LEFT JOIN fx_rates fx ON fx.currency = re.currency
    WHERE ro.status = 'simulated' AND re.is_active = 1
  ),
  ledger AS (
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
    FROM combined t
  )
`;

const OVERVIEW_FLOWS_CTE = `
  WITH timeline_flows AS (
    SELECT t.id,
           t.type,
           t.date,
           t.description,
           t.merchant,
           t.category_id,
           t.original_amount,
           t.original_currency,
           t.amount_ron,
           t.commission_ron,
           t.total_ron,
           t.reconciliation_status,
           0 as is_planned
    FROM transactions t
    UNION ALL
    SELECT ('plan_' || li.id) as id,
           'expense' as type,
           li.effective_due_date as date,
           (l.name || ' — Installment #' || CAST(li.installment_number AS TEXT)) as description,
           CASE WHEN TRIM(l.lender) != '' THEN l.lender ELSE l.name END as merchant,
           COALESCE(l.default_category_id, 'cat_loans') as category_id,
           CAST(ROUND(CAST(li.principal_amount + li.interest_amount AS NUMERIC), 2) AS DOUBLE PRECISION) as original_amount,
           l.currency as original_currency,
           CAST(ROUND(CAST((li.principal_amount + li.interest_amount) * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as amount_ron,
           CAST(ROUND(CAST(li.fee_amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as commission_ron,
           CAST(ROUND(CAST(li.total_amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as total_ron,
           'unmatched' as reconciliation_status,
           1 as is_planned
    FROM loan_installments li
    JOIN loans l ON l.id = li.loan_id
    LEFT JOIN fx_rates fx ON fx.currency = l.currency
    WHERE li.status IN ('scheduled', 'delayed')
    UNION ALL
    SELECT ('rec_' || ro.id) as id,
           'expense' as type,
           ro.due_date as date,
           re.name as description,
           CASE WHEN TRIM(re.merchant) != '' THEN re.merchant ELSE re.name END as merchant,
           COALESCE(re.default_category_id, 'cat_other') as category_id,
           CAST(ROUND(CAST(re.amount AS NUMERIC), 2) AS DOUBLE PRECISION) as original_amount,
           re.currency as original_currency,
           CAST(ROUND(CAST(re.amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as amount_ron,
           CAST(0 AS DOUBLE PRECISION) as commission_ron,
           CAST(ROUND(CAST(re.amount * COALESCE(fx.rate_to_ron, 1) AS NUMERIC), 2) AS DOUBLE PRECISION) as total_ron,
           'unmatched' as reconciliation_status,
           1 as is_planned
    FROM recurring_occurrences ro
    JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
    LEFT JOIN fx_rates fx ON fx.currency = re.currency
    WHERE ro.status = 'simulated' AND re.is_active = 1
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

  async function categoryExists(categoryId: string): Promise<boolean> {
    const row = await db.queryOne("SELECT 1 as ok FROM categories WHERE id = $1", [categoryId]);
    return Boolean(row);
  }

  async function resolveLoanCategoryId(requestedId?: string | null): Promise<string | null> {
    if (requestedId && requestedId.trim()) {
      return requestedId.trim();
    }
    if (await categoryExists("cat_loans")) return "cat_loans";
    if (await categoryExists("cat_other")) return "cat_other";
    const fallback = await db.queryOne<{ id: string }>(
      "SELECT id FROM categories WHERE type = 'expense' ORDER BY name ASC LIMIT 1"
    );
    return fallback?.id ?? null;
  }

  interface LoanRow {
    id: string;
    name: string;
    lender: string;
    loan_type: LoanType;
    schedule_mode: LoanScheduleMode;
    principal: number;
    currency: string;
    annual_interest_rate: number;
    term_months: number;
    start_date: string;
    due_day: number;
    default_card_id: string | null;
    default_category_id: string | null;
    color: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  interface LoanInstallmentRow {
    id: string;
    loan_id: string;
    installment_number: number;
    scheduled_due_date: string;
    delayed_due_date: string | null;
    effective_due_date: string;
    principal_amount: number;
    interest_amount: number;
    fee_amount: number;
    total_amount: number;
    remaining_balance: number;
    apr_applied: number;
    status: "scheduled" | "delayed" | "paid";
    paid_date: string | null;
    transaction_id: string | null;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  function toScheduleInstallments(rows: LoanInstallmentRow[]): ScheduleInstallment[] {
    return rows.map((r) => ({
      id: r.id,
      installmentNumber: Number(r.installment_number),
      scheduledDueDate: r.scheduled_due_date,
      delayedDueDate: r.delayed_due_date,
      effectiveDueDate: r.effective_due_date,
      principalAmount: Number(r.principal_amount),
      interestAmount: Number(r.interest_amount),
      feeAmount: Number(r.fee_amount),
      totalAmount: Number(r.total_amount),
      remainingBalance: Number(r.remaining_balance),
      aprApplied: Number(r.apr_applied),
      status: r.status,
      paidDate: r.paid_date,
      transactionId: r.transaction_id,
      notes: r.notes ?? "",
    }));
  }

  async function insertLoanInstallments(
    loanId: string,
    rows: ScheduleInstallment[],
    now: string
  ): Promise<void> {
    for (const row of rows) {
      await db.execute(
        `INSERT INTO loan_installments (
          id, loan_id, installment_number, scheduled_due_date, delayed_due_date, effective_due_date,
          principal_amount, interest_amount, fee_amount, total_amount, remaining_balance,
          apr_applied, status, paid_date, transaction_id, notes, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [
          row.id || newId("li"),
          loanId,
          row.installmentNumber,
          row.scheduledDueDate,
          row.delayedDueDate,
          row.effectiveDueDate,
          round2(row.principalAmount),
          round2(row.interestAmount),
          round2(row.feeAmount),
          round2(row.totalAmount),
          round2(row.remainingBalance),
          round2(row.aprApplied),
          row.status,
          row.paidDate ?? null,
          row.transactionId ?? null,
          row.notes ?? "",
          now,
          now,
        ]
      );
    }
  }

  async function buildLoanSummary(
    loan: LoanRow & {
      default_card_name?: string | null;
      default_card_color?: string | null;
      default_category_name?: string | null;
      default_category_color?: string | null;
    }
  ) {
    const installments = await db.queryAll<LoanInstallmentRow>(
      "SELECT * FROM loan_installments WHERE loan_id = $1 ORDER BY installment_number ASC",
      [loan.id]
    );
    const prepayments = await db.queryAll<{ amount: number; fee_amount: number }>(
      "SELECT amount, fee_amount FROM loan_prepayments WHERE loan_id = $1",
      [loan.id]
    );
    const fxRateToRon = await getRateToRon(db, loan.currency);

    const paid = installments.filter((i) => i.status === "paid");
    const unpaid = installments.filter((i) => i.status !== "paid");
    const delayed = installments.filter((i) => i.status === "delayed");
    const nextInstallment =
      [...unpaid].sort(
        (a, b) =>
          a.effective_due_date.localeCompare(b.effective_due_date) ||
          a.installment_number - b.installment_number
      )[0] ?? null;

    const remainingPrincipal = round2(
      unpaid.reduce((sum, i) => sum + Number(i.principal_amount), 0)
    );
    const totalPaidPrincipal = round2(
      paid.reduce((sum, i) => sum + Number(i.principal_amount), 0)
    );
    const totalPaidInterest = round2(
      paid.reduce((sum, i) => sum + Number(i.interest_amount), 0)
    );
    const totalPaidFees = round2(paid.reduce((sum, i) => sum + Number(i.fee_amount), 0));
    const totalPrepaidAmount = round2(
      prepayments.reduce((sum, p) => sum + Number(p.amount), 0)
    );
    const totalPaidAmount = round2(
      paid.reduce((sum, i) => sum + Number(i.total_amount), 0) +
        prepayments.reduce((sum, p) => sum + Number(p.amount) + Number(p.fee_amount), 0)
    );
    const totalRemainingInterest = round2(
      unpaid.reduce((sum, i) => sum + Number(i.interest_amount), 0)
    );
    const totalRemainingFees = round2(
      unpaid.reduce((sum, i) => sum + Number(i.fee_amount), 0)
    );
    const currentApr = nextInstallment
      ? Number(nextInstallment.apr_applied)
      : Number(loan.annual_interest_rate);

    return {
      ...loan,
      current_apr: currentApr,
      fx_rate_to_ron: fxRateToRon,
      principal_ron: round2(Number(loan.principal) * fxRateToRon),
      remaining_principal: remainingPrincipal,
      remaining_principal_ron: round2(remainingPrincipal * fxRateToRon),
      total_paid_principal: totalPaidPrincipal,
      total_prepaid_amount: totalPrepaidAmount,
      total_paid_interest: totalPaidInterest,
      total_paid_fees: totalPaidFees,
      total_paid_amount: totalPaidAmount,
      total_remaining_interest: totalRemainingInterest,
      total_remaining_fees: totalRemainingFees,
      paid_installments_count: paid.length,
      remaining_installments_count: unpaid.length,
      total_installments_count: installments.length,
      delayed_installments_count: delayed.length,
      next_installment: nextInstallment,
    };
  }

  async function listLoansEnriched() {
    const loans = await db.queryAll<
      LoanRow & {
        default_card_name: string | null;
        default_card_color: string | null;
        default_category_name: string | null;
        default_category_color: string | null;
      }
    >(
      `SELECT l.*,
              c.name as default_card_name,
              c.color as default_card_color,
              cat.name as default_category_name,
              cat.color as default_category_color
       FROM loans l
       LEFT JOIN cards c ON c.id = l.default_card_id
       LEFT JOIN categories cat ON cat.id = l.default_category_id
       ORDER BY l.created_at DESC, l.name ASC`
    );
    return Promise.all(loans.map((loan) => buildLoanSummary(loan)));
  }

  async function getLoanDetail(id: string) {
    const loanRow = await db.queryOne<
      LoanRow & {
        default_card_name: string | null;
        default_card_color: string | null;
        default_category_name: string | null;
        default_category_color: string | null;
      }
    >(
      `SELECT l.*,
              c.name as default_card_name,
              c.color as default_card_color,
              cat.name as default_category_name,
              cat.color as default_category_color
       FROM loans l
       LEFT JOIN cards c ON c.id = l.default_card_id
       LEFT JOIN categories cat ON cat.id = l.default_category_id
       WHERE l.id = $1`,
      [id]
    );
    if (!loanRow) return null;

    const [loan, installments, rateChanges, prepayments] = await Promise.all([
      buildLoanSummary(loanRow),
      db.queryAll<LoanInstallmentRow>(
        "SELECT * FROM loan_installments WHERE loan_id = $1 ORDER BY installment_number ASC",
        [id]
      ),
      db.queryAll(
        "SELECT * FROM loan_rate_changes WHERE loan_id = $1 ORDER BY effective_from_installment ASC, created_at ASC",
        [id]
      ),
      db.queryAll(
        `SELECT lp.*, c.name as card_name, c.color as card_color
         FROM loan_prepayments lp
         LEFT JOIN cards c ON c.id = lp.card_id
         WHERE lp.loan_id = $1
         ORDER BY lp.payment_date DESC, lp.created_at DESC`,
        [id]
      ),
    ]);

    return { loan, installments, rateChanges, prepayments };
  }

  interface RecurringExpenseRow {
    id: string;
    name: string;
    merchant: string;
    expense_type: RecurringExpenseType;
    is_variable: number;
    amount: number;
    currency: string;
    frequency: RecurringFrequency;
    billing_day: number;
    start_date: string;
    end_date: string | null;
    is_active: number;
    default_category_id: string | null;
    default_card_id: string | null;
    color: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  interface RecurringOccurrenceRow {
    id: string;
    recurring_expense_id: string;
    period_month: string;
    due_date: string;
    status: RecurringOccurrenceStatus;
    billed_amount: number | null;
    billed_date: string | null;
    transaction_id: string | null;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  async function resolveRecurringCategoryId(
    expenseType: RecurringExpenseType,
    requestedId?: string | null
  ): Promise<string | null> {
    if (requestedId && requestedId.trim()) {
      return requestedId.trim();
    }
    const preferred =
      expenseType === "subscription"
        ? "cat_subscriptions"
        : expenseType === "rent" || expenseType === "hoa" || expenseType === "utility"
          ? "cat_housing"
          : expenseType === "service_charge"
            ? "cat_fees"
            : "cat_other";
    if (await categoryExists(preferred)) return preferred;
    if (await categoryExists("cat_other")) return "cat_other";
    const fallback = await db.queryOne<{ id: string }>(
      "SELECT id FROM categories WHERE type = 'expense' ORDER BY name ASC LIMIT 1"
    );
    return fallback?.id ?? null;
  }

  async function ensureRecurringOccurrencesUpTo(
    upToMonth: string,
    onlyRuleId?: string
  ): Promise<void> {
    if (!parseYearMonth(upToMonth)) return;
    const rules = onlyRuleId
      ? await db.queryAll<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1 AND is_active = 1",
          [onlyRuleId]
        )
      : await db.queryAll<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE is_active = 1"
        );

    if (rules.length === 0) return;
    const now = new Date().toISOString();

    for (const rule of rules) {
      const computed = computeOccurrencesForRule(
        {
          start_date: rule.start_date,
          end_date: rule.end_date,
          frequency: rule.frequency,
          billing_day: Number(rule.billing_day),
        },
        upToMonth
      );
      for (const occ of computed) {
        await db.execute(
          `INSERT INTO recurring_occurrences (
            id, recurring_expense_id, period_month, due_date, status,
            billed_amount, billed_date, transaction_id, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, 'simulated', NULL, NULL, NULL, '', $5, $6)
          ON CONFLICT (recurring_expense_id, period_month) DO NOTHING`,
          [newId("ro"), rule.id, occ.periodMonth, occ.dueDate, now, now]
        );
      }
    }
  }

  function formatOccurrenceWithRule(
    occ: RecurringOccurrenceRow,
    rule: RecurringExpenseRow,
    fxRateToRon: number
  ) {
    const effectiveAmount =
      occ.status === "billed" && occ.billed_amount !== null
        ? round2(Number(occ.billed_amount))
        : round2(Number(rule.amount));
    const effectiveDate = occ.status === "billed" && occ.billed_date ? occ.billed_date : occ.due_date;
    return {
      ...occ,
      effective_amount: effectiveAmount,
      effective_date: effectiveDate,
      currency: rule.currency,
      fx_rate_to_ron: fxRateToRon,
      amount_ron: round2(effectiveAmount * fxRateToRon),
    };
  }

  async function buildRecurringSummary(
    rule: RecurringExpenseRow & {
      default_card_name?: string | null;
      default_card_color?: string | null;
      default_category_name?: string | null;
      default_category_color?: string | null;
    },
    targetMonth: string
  ) {
    const [occurrences, fxRateToRon] = await Promise.all([
      db.queryAll<RecurringOccurrenceRow>(
        "SELECT * FROM recurring_occurrences WHERE recurring_expense_id = $1 ORDER BY period_month ASC",
        [rule.id]
      ),
      getRateToRon(db, rule.currency),
    ]);

    const enrichedOccurrences = occurrences.map((occ) =>
      formatOccurrenceWithRule(occ, rule, fxRateToRon)
    );
    const billedCount = enrichedOccurrences.filter((o) => o.status === "billed").length;
    const simulatedCount = enrichedOccurrences.filter((o) => o.status === "simulated").length;
    const skippedCount = enrichedOccurrences.filter((o) => o.status === "skipped").length;
    const currentMonthOccurrence =
      enrichedOccurrences.find((o) => o.period_month === targetMonth) ?? null;
    const nextOccurrence =
      enrichedOccurrences.find(
        (o) => o.status === "simulated" && o.period_month >= targetMonth
      ) ??
      enrichedOccurrences.find((o) => o.status === "simulated") ??
      null;

    const amount = round2(Number(rule.amount));
    const amountRon = round2(amount * fxRateToRon);
    const monthlyEquivalentRon = round2(
      normalizeMonthlyEquivalent(amount, rule.frequency) * fxRateToRon
    );

    return {
      ...rule,
      is_variable: Boolean(rule.is_variable),
      is_active: Boolean(rule.is_active),
      amount,
      fx_rate_to_ron: fxRateToRon,
      amount_ron: amountRon,
      monthly_equivalent_ron: monthlyEquivalentRon,
      billed_count: billedCount,
      simulated_count: simulatedCount,
      skipped_count: skippedCount,
      current_month_occurrence: currentMonthOccurrence,
      next_occurrence: nextOccurrence,
    };
  }

  async function listRecurringEnriched(targetMonth: string) {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const defaultHorizon = addMonthsYm(currentMonth, 6);
    const horizon = targetMonth > defaultHorizon ? targetMonth : defaultHorizon;
    await ensureRecurringOccurrencesUpTo(horizon);

    const rules = await db.queryAll<
      RecurringExpenseRow & {
        default_card_name: string | null;
        default_card_color: string | null;
        default_category_name: string | null;
        default_category_color: string | null;
      }
    >(
      `SELECT re.*,
              c.name as default_card_name,
              c.color as default_card_color,
              cat.name as default_category_name,
              cat.color as default_category_color
       FROM recurring_expenses re
       LEFT JOIN cards c ON c.id = re.default_card_id
       LEFT JOIN categories cat ON cat.id = re.default_category_id
       ORDER BY re.is_active DESC, re.billing_day ASC, re.name ASC`
    );

    return Promise.all(rules.map((r) => buildRecurringSummary(r, targetMonth)));
  }

  async function getRecurringDetail(id: string, targetMonth?: string) {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const effectiveTarget = targetMonth && parseYearMonth(targetMonth) ? targetMonth : currentMonth;
    const defaultHorizon = addMonthsYm(currentMonth, 12);
    const horizon = effectiveTarget > defaultHorizon ? effectiveTarget : defaultHorizon;
    await ensureRecurringOccurrencesUpTo(horizon, id);

    const ruleRow = await db.queryOne<
      RecurringExpenseRow & {
        default_card_name: string | null;
        default_card_color: string | null;
        default_category_name: string | null;
        default_category_color: string | null;
      }
    >(
      `SELECT re.*,
              c.name as default_card_name,
              c.color as default_card_color,
              cat.name as default_category_name,
              cat.color as default_category_color
       FROM recurring_expenses re
       LEFT JOIN cards c ON c.id = re.default_card_id
       LEFT JOIN categories cat ON cat.id = re.default_category_id
       WHERE re.id = $1`,
      [id]
    );
    if (!ruleRow) return null;

    const [recurring, rawOccurrences, fxRateToRon] = await Promise.all([
      buildRecurringSummary(ruleRow, effectiveTarget),
      db.queryAll<RecurringOccurrenceRow>(
        "SELECT * FROM recurring_occurrences WHERE recurring_expense_id = $1 ORDER BY period_month DESC",
        [id]
      ),
      getRateToRon(db, ruleRow.currency),
    ]);

    const occurrences = rawOccurrences.map((occ) =>
      formatOccurrenceWithRule(occ, ruleRow, fxRateToRon)
    );

    return { recurring, occurrences };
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
    .get("/api/fx-rates/status", async () => {
      return getBnrSyncStatus(db);
    })
    .post(
      "/api/fx-rates/sync",
      async ({ body, set }) => {
        try {
          return await syncBnrRates(db, {
            mode: body?.mode,
            year: body?.year,
            fetchImpl: options?.bnrFetch,
          });
        } catch (err) {
          set.status = 502;
          return {
            error: err instanceof Error ? err.message : "Failed to sync BNR exchange rates",
          };
        }
      },
      {
        body: t.Optional(
          t.Object({
            mode: t.Optional(t.Union([t.Literal("daily"), t.Literal("10days"), t.Literal("year")])),
            year: t.Optional(t.Integer({ minimum: 2005, maximum: 2100 })),
          })
        ),
      }
    )
    .get("/api/fx-rates/lookup", async ({ query }) => {
      const currency = (query.currency || "RON").trim().toUpperCase() || "RON";
      const requestedDate = query.date?.trim() || null;
      const info = await getRateInfoForDate(db, currency, requestedDate ?? undefined);
      return {
        currency: info.currency,
        requestedDate,
        rateToRon: info.rateToRon,
        rateDate: info.rateDate,
        source: info.source,
      };
    })
    .get("/api/fx-rates/history", async ({ query }) => {
      const clauses: string[] = [];
      const params: Array<string | number> = [];

      if (query.currency) {
        params.push(query.currency.trim().toUpperCase());
        clauses.push(`currency = $${params.length}`);
      }
      if (query.from) {
        params.push(query.from.trim());
        clauses.push(`rate_date >= $${params.length}`);
      }
      if (query.to) {
        params.push(query.to.trim());
        clauses.push(`rate_date <= $${params.length}`);
      }

      const rawLimit = Number(query.limit ?? 90);
      const limit = Number.isFinite(rawLimit)
        ? Math.min(1000, Math.max(1, Math.floor(rawLimit)))
        : 90;
      params.push(limit);

      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return db.queryAll(
        `SELECT currency, rate_date, rate_to_ron, multiplier, source, fetched_at
         FROM fx_rate_history
         ${where}
         ORDER BY rate_date DESC, currency ASC
         LIMIT $${params.length}`,
        params
      );
    })
    .put(
      "/api/fx-rates/:currency",
      async ({ params, body }) => {
        const currency = params.currency.trim().toUpperCase();
        const now = new Date().toISOString();
        const rateDate = currency === "RON" ? null : now.slice(0, 10);
        const source = currency === "RON" ? "ron" : "manual";
        await db.execute(
          `INSERT INTO fx_rates (currency, rate_to_ron, rate_date, source, updated_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (currency) DO UPDATE SET
             rate_to_ron = excluded.rate_to_ron,
             rate_date = excluded.rate_date,
             source = excluded.source,
             updated_at = excluded.updated_at`,
          [currency, body.rateToRon, rateDate, source, now]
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

    // ---------------- Loans & Amortization ----------------
    .get("/api/loans", async () => {
      return listLoansEnriched();
    })
    .get("/api/loans/:id", async ({ params, set }) => {
      const detail = await getLoanDetail(params.id);
      if (!detail) {
        set.status = 404;
        return { error: "Loan not found" };
      }
      return detail;
    })
    .post(
      "/api/loans",
      async ({ body, set }) => {
        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Loan name is required" };
        }
        const defaultCardId = normalizeCardId(body.defaultCardId);
        if (defaultCardId && !(await cardExists(defaultCardId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        const defaultCategoryId = await resolveLoanCategoryId(body.defaultCategoryId);
        if (body.defaultCategoryId && !(await categoryExists(body.defaultCategoryId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }

        const scheduleMode: LoanScheduleMode = body.scheduleMode ?? "generated";
        const currency = (body.currency ?? "RON").trim().toUpperCase() || "RON";
        const dueDay = Math.min(31, Math.max(1, Math.floor(body.dueDay ?? 1)));
        const startDate = body.startDate;
        const annualInterestRate = round2(Math.max(0, body.annualInterestRate ?? 0));
        const loanType: LoanType = body.loanType ?? "personal";
        const color = (body.color ?? "#e11d48").trim();
        const now = new Date().toISOString();
        const loanId = newId("loan");

        let installments: ScheduleInstallment[];
        let principal = round2(body.principal);
        let termMonths = Math.max(1, Math.floor(body.termMonths ?? 1));

        if (scheduleMode === "generated") {
          if (!body.termMonths || body.termMonths < 1) {
            set.status = 400;
            return { error: "Term months must be at least 1 for auto-calculated loans" };
          }
          installments = generateAmortizationSchedule({
            principal,
            annualApr: annualInterestRate,
            termMonths,
            startDate,
            dueDay,
          });
        } else {
          if (!body.customInstallments || body.customInstallments.length === 0) {
            set.status = 400;
            return { error: "Custom schedule requires at least one installment" };
          }
          try {
            const normalized = normalizeCustomSchedule(body.customInstallments, principal);
            installments = normalized.installments;
            termMonths = installments.length;
            if (principal <= 0) {
              principal = normalized.totalPrincipal;
            }
          } catch (err) {
            set.status = 400;
            return { error: err instanceof Error ? err.message : "Invalid custom schedule" };
          }
        }

        await db.execute(
          `INSERT INTO loans (
            id, name, lender, loan_type, schedule_mode, principal, currency,
            annual_interest_rate, term_months, start_date, due_day,
            default_card_id, default_category_id, color, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [
            loanId,
            name,
            (body.lender ?? "").trim(),
            loanType,
            scheduleMode,
            principal,
            currency,
            annualInterestRate,
            termMonths,
            startDate,
            dueDay,
            defaultCardId,
            defaultCategoryId,
            color,
            (body.notes ?? "").trim(),
            now,
            now,
          ]
        );

        await insertLoanInstallments(loanId, installments, now);
        return getLoanDetail(loanId);
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1 }),
          lender: t.Optional(t.String()),
          loanType: t.Optional(
            t.Union([
              t.Literal("mortgage"),
              t.Literal("personal"),
              t.Literal("auto"),
              t.Literal("shopping"),
              t.Literal("other"),
            ])
          ),
          scheduleMode: t.Optional(t.Union([t.Literal("generated"), t.Literal("custom")])),
          principal: t.Number({ minimum: 0.01 }),
          currency: t.Optional(t.String()),
          annualInterestRate: t.Optional(t.Number({ minimum: 0 })),
          termMonths: t.Optional(t.Integer({ minimum: 1 })),
          startDate: t.String({ minLength: 10 }),
          dueDay: t.Optional(t.Integer({ minimum: 1, maximum: 31 })),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          color: t.Optional(t.String({ minLength: 3 })),
          notes: t.Optional(t.String()),
          customInstallments: t.Optional(
            t.Array(
              t.Object({
                installmentNumber: t.Optional(t.Integer({ minimum: 1 })),
                scheduledDueDate: t.String({ minLength: 10 }),
                delayedDueDate: t.Optional(t.Nullable(t.String())),
                principalAmount: t.Number({ minimum: 0 }),
                interestAmount: t.Number({ minimum: 0 }),
                feeAmount: t.Optional(t.Number({ minimum: 0 })),
                aprApplied: t.Optional(t.Number({ minimum: 0 })),
                notes: t.Optional(t.String()),
              })
            )
          ),
        }),
      }
    )
    .patch(
      "/api/loans/:id",
      async ({ params, body, set }) => {
        const existing = await db.queryOne<LoanRow>("SELECT * FROM loans WHERE id = $1", [params.id]);
        if (!existing) {
          set.status = 404;
          return { error: "Loan not found" };
        }
        if (body.name !== undefined && body.name.trim().length === 0) {
          set.status = 400;
          return { error: "Loan name cannot be empty" };
        }

        const nextCardId =
          body.defaultCardId !== undefined
            ? normalizeCardId(body.defaultCardId)
            : existing.default_card_id;
        if (nextCardId && !(await cardExists(nextCardId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        const nextCategoryId =
          body.defaultCategoryId !== undefined
            ? body.defaultCategoryId
            : existing.default_category_id;
        if (nextCategoryId && !(await categoryExists(nextCategoryId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }

        const now = new Date().toISOString();
        const nextDueDay =
          body.dueDay !== undefined
            ? Math.min(31, Math.max(1, Math.floor(body.dueDay)))
            : existing.due_day;
        let nextTermMonths = existing.term_months;

        if (body.customInstallments && existing.schedule_mode === "custom") {
          const allInsts = await db.queryAll<LoanInstallmentRow>(
            "SELECT * FROM loan_installments WHERE loan_id = $1 ORDER BY installment_number ASC",
            [params.id]
          );
          const paid = allInsts.filter((r) => r.status === "paid");
          const maxPaidNum = paid.reduce(
            (m, r) => Math.max(m, Number(r.installment_number)),
            0
          );
          const paidPrincipal = paid.reduce((s, r) => s + Number(r.principal_amount), 0);
          const remainingInit = round2(Math.max(0, Number(existing.principal) - paidPrincipal));
          try {
            const normalized = normalizeCustomSchedule(
              body.customInstallments,
              existing.principal,
              maxPaidNum + 1,
              remainingInit > 0 ? remainingInit : undefined
            );
            await db.execute(
              "DELETE FROM loan_installments WHERE loan_id = $1 AND status != 'paid'",
              [params.id]
            );
            await insertLoanInstallments(params.id, normalized.installments, now);
            nextTermMonths = paid.length + normalized.installments.length;
          } catch (err) {
            set.status = 400;
            return { error: err instanceof Error ? err.message : "Invalid custom schedule" };
          }
        } else if (body.dueDay !== undefined && nextDueDay !== existing.due_day) {
          const unpaid = await db.queryAll<LoanInstallmentRow>(
            "SELECT * FROM loan_installments WHERE loan_id = $1 AND status != 'paid' ORDER BY installment_number ASC",
            [params.id]
          );
          for (const inst of unpaid) {
            const newScheduled = computeDueDate(
              existing.start_date,
              Number(inst.installment_number) - 1,
              nextDueDay
            );
            const newEffective = inst.delayed_due_date ?? newScheduled;
            await db.execute(
              "UPDATE loan_installments SET scheduled_due_date = $1, effective_due_date = $2, updated_at = $3 WHERE id = $4",
              [newScheduled, newEffective, now, inst.id]
            );
          }
        }

        await db.execute(
          `UPDATE loans SET
            name = $1, lender = $2, loan_type = $3, due_day = $4,
            default_card_id = $5, default_category_id = $6, color = $7, notes = $8,
            term_months = $9, updated_at = $10
           WHERE id = $11`,
          [
            body.name?.trim() ?? existing.name,
            body.lender !== undefined ? body.lender.trim() : existing.lender,
            body.loanType ?? existing.loan_type,
            nextDueDay,
            nextCardId,
            nextCategoryId,
            body.color?.trim() ?? existing.color,
            body.notes !== undefined ? body.notes.trim() : existing.notes,
            nextTermMonths,
            now,
            params.id,
          ]
        );

        return getLoanDetail(params.id);
      },
      {
        body: t.Object({
          name: t.Optional(t.String({ minLength: 1 })),
          lender: t.Optional(t.String()),
          loanType: t.Optional(
            t.Union([
              t.Literal("mortgage"),
              t.Literal("personal"),
              t.Literal("auto"),
              t.Literal("shopping"),
              t.Literal("other"),
            ])
          ),
          dueDay: t.Optional(t.Integer({ minimum: 1, maximum: 31 })),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          color: t.Optional(t.String({ minLength: 3 })),
          notes: t.Optional(t.String()),
          customInstallments: t.Optional(
            t.Array(
              t.Object({
                installmentNumber: t.Optional(t.Integer({ minimum: 1 })),
                scheduledDueDate: t.String({ minLength: 10 }),
                delayedDueDate: t.Optional(t.Nullable(t.String())),
                principalAmount: t.Number({ minimum: 0 }),
                interestAmount: t.Number({ minimum: 0 }),
                feeAmount: t.Optional(t.Number({ minimum: 0 })),
                aprApplied: t.Optional(t.Number({ minimum: 0 })),
                notes: t.Optional(t.String()),
              })
            )
          ),
        }),
      }
    )
    .delete("/api/loans/:id", async ({ params }) => {
      await db.execute(
        "UPDATE transactions SET loan_id = NULL, loan_installment_id = NULL, loan_prepayment_id = NULL WHERE loan_id = $1",
        [params.id]
      );
      await db.execute("DELETE FROM loans WHERE id = $1", [params.id]);
      return { deleted: true };
    })
    .post(
      "/api/loans/:id/rate-change",
      async ({ params, body, set }) => {
        const loan = await db.queryOne<LoanRow>("SELECT * FROM loans WHERE id = $1", [params.id]);
        if (!loan) {
          set.status = 404;
          return { error: "Loan not found" };
        }
        if (loan.schedule_mode !== "generated") {
          set.status = 400;
          return { error: "APR recalculation is only available for auto-calculated loans" };
        }

        const rows = await db.queryAll<LoanInstallmentRow>(
          "SELECT * FROM loan_installments WHERE loan_id = $1 ORDER BY installment_number ASC",
          [params.id]
        );
        const unpaid = rows.filter((r) => r.status !== "paid");
        if (unpaid.length === 0) {
          set.status = 400;
          return { error: "No unpaid installments remaining to update" };
        }

        let effectiveFromInstallment = body.effectiveFromInstallment;
        if (!effectiveFromInstallment && body.effectiveDate) {
          const match = unpaid.find((r) => r.effective_due_date >= body.effectiveDate!);
          effectiveFromInstallment = match?.installment_number;
        }
        if (!effectiveFromInstallment) {
          effectiveFromInstallment = unpaid[0].installment_number;
        }

        let recalculated: ReturnType<typeof recalculateForAprChange>;
        try {
          recalculated = recalculateForAprChange({
            installments: toScheduleInstallments(rows),
            loanPrincipal: Number(loan.principal),
            startDate: loan.start_date,
            dueDay: loan.due_day,
            effectiveFromInstallment,
            newApr: round2(body.newApr),
          });
        } catch (err) {
          set.status = 400;
          return { error: err instanceof Error ? err.message : "Failed to recalculate APR" };
        }

        const now = new Date().toISOString();
        for (const inst of recalculated.recalculatedInstallments) {
          if (inst.id) {
            await db.execute(
              `UPDATE loan_installments SET
                principal_amount = $1, interest_amount = $2, fee_amount = $3, total_amount = $4,
                remaining_balance = $5, apr_applied = $6, updated_at = $7
               WHERE id = $8`,
              [
                round2(inst.principalAmount),
                round2(inst.interestAmount),
                round2(inst.feeAmount),
                round2(inst.totalAmount),
                round2(inst.remainingBalance),
                round2(inst.aprApplied),
                now,
                inst.id,
              ]
            );
          }
        }

        await db.execute(
          `INSERT INTO loan_rate_changes (
            id, loan_id, effective_from_installment, effective_date, previous_apr, new_apr, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            newId("lrc"),
            loan.id,
            effectiveFromInstallment,
            recalculated.effectiveDate,
            round2(recalculated.previousApr),
            round2(body.newApr),
            (body.notes ?? "").trim(),
            now,
          ]
        );

        await db.execute(
          "UPDATE loans SET annual_interest_rate = $1, updated_at = $2 WHERE id = $3",
          [round2(body.newApr), now, loan.id]
        );

        return getLoanDetail(loan.id);
      },
      {
        body: t.Object({
          newApr: t.Number({ minimum: 0 }),
          effectiveFromInstallment: t.Optional(t.Integer({ minimum: 1 })),
          effectiveDate: t.Optional(t.String()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/loans/:id/prepay",
      async ({ params, body, set }) => {
        const loan = await db.queryOne<LoanRow>("SELECT * FROM loans WHERE id = $1", [params.id]);
        if (!loan) {
          set.status = 404;
          return { error: "Loan not found" };
        }

        const rows = await db.queryAll<LoanInstallmentRow>(
          "SELECT * FROM loan_installments WHERE loan_id = $1 ORDER BY installment_number ASC",
          [params.id]
        );
        const strategy: PrepaymentStrategy = body.strategy ?? "reduce_term";

        let result: ReturnType<typeof recalculateForPrepayment>;
        try {
          result = recalculateForPrepayment({
            scheduleMode: loan.schedule_mode,
            installments: toScheduleInstallments(rows),
            prepaymentAmount: round2(body.amount),
            strategy,
            startDate: loan.start_date,
            dueDay: loan.due_day,
            currentApr: Number(loan.annual_interest_rate),
          });
        } catch (err) {
          set.status = 400;
          return { error: err instanceof Error ? err.message : "Prepayment failed" };
        }

        if (body.previewOnly) {
          return {
            preview: {
              remainingPrincipalBefore: result.remainingPrincipalBefore,
              newRemainingPrincipal: result.newRemainingPrincipal,
              monthsSaved: result.monthsSaved,
              interestSaved: result.interestSaved,
              previousMonthlyPayment: result.previousMonthlyPayment,
              newMonthlyPayment: result.newMonthlyPayment,
              remainingInstallmentsAfter: result.updatedUnpaidInstallments.length,
            },
          };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : loan.default_card_id;
        if (cardId && !(await cardExists(cardId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        const categoryId =
          body.categoryId !== undefined
            ? body.categoryId
            : await resolveLoanCategoryId(loan.default_category_id);

        const now = new Date().toISOString();
        const paymentDate = body.paymentDate || now.slice(0, 10);
        const prepayAmount = round2(body.amount);
        const feeAmount = round2(body.feeAmount ?? 0);

        for (const removedId of result.removedInstallmentIds) {
          await db.execute("DELETE FROM loan_installments WHERE id = $1", [removedId]);
        }
        for (const inst of result.updatedUnpaidInstallments) {
          if (inst.id) {
            await db.execute(
              `UPDATE loan_installments SET
                principal_amount = $1, interest_amount = $2, fee_amount = $3, total_amount = $4,
                remaining_balance = $5, apr_applied = $6, updated_at = $7
               WHERE id = $8`,
              [
                round2(inst.principalAmount),
                round2(inst.interestAmount),
                round2(inst.feeAmount),
                round2(inst.totalAmount),
                round2(inst.remainingBalance),
                round2(inst.aprApplied),
                now,
                inst.id,
              ]
            );
          }
        }

        const prepayId = newId("lp");
        const txId = newId("tx");
        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(db, prepayAmount, loan.currency, undefined, undefined, paymentDate);
        const commissionRon = round2(feeAmount * exchangeRate);
        const totalRon = computeTotalRon("expense", amountRon, commissionRon);
        const description = `${loan.name} — Advance Repayment (${
          strategy === "reduce_term" ? "Reduce Term" : "Reduce Installment"
        })`;

        await db.execute(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, loan_id, loan_installment_id, loan_prepayment_id,
            notes, created_at, updated_at
          ) VALUES ($1, 'expense', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'manual', 'unmatched', NULL, NULL, $15, NULL, $16, $17, $18, $19)`,
          [
            txId,
            paymentDate,
            description,
            loan.lender,
            categoryId,
            cardId,
            prepayAmount,
            loan.currency,
            amountRon,
            exchangeRate,
            exchangeRateSource,
            exchangeRateDate,
            commissionRon,
            totalRon,
            loan.id,
            prepayId,
            (body.notes ?? "").trim(),
            now,
            now,
          ]
        );

        await db.execute(
          `INSERT INTO loan_prepayments (
            id, loan_id, payment_date, amount, fee_amount, strategy,
            months_saved, interest_saved, card_id, transaction_id, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            prepayId,
            loan.id,
            paymentDate,
            prepayAmount,
            feeAmount,
            strategy,
            result.monthsSaved,
            result.interestSaved,
            cardId,
            txId,
            (body.notes ?? "").trim(),
            now,
          ]
        );

        await db.execute(
          "UPDATE loans SET term_months = $1, updated_at = $2 WHERE id = $3",
          [
            result.paidInstallments.length + result.updatedUnpaidInstallments.length,
            now,
            loan.id,
          ]
        );

        const detail = await getLoanDetail(loan.id);
        return {
          ...detail,
          prepayment: await db.queryOne("SELECT * FROM loan_prepayments WHERE id = $1", [prepayId]),
          transaction: await getTransactionById(txId),
        };
      },
      {
        body: t.Object({
          amount: t.Number({ minimum: 0.01 }),
          feeAmount: t.Optional(t.Number({ minimum: 0 })),
          paymentDate: t.Optional(t.String()),
          strategy: t.Optional(t.Union([t.Literal("reduce_term"), t.Literal("reduce_installment")])),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          previewOnly: t.Optional(t.Boolean()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/loans/:id/installments/:installmentId/delay",
      async ({ params, body, set }) => {
        const inst = await db.queryOne<LoanInstallmentRow>(
          "SELECT * FROM loan_installments WHERE id = $1 AND loan_id = $2",
          [params.installmentId, params.id]
        );
        if (!inst) {
          set.status = 404;
          return { error: "Installment not found" };
        }
        if (inst.status === "paid") {
          set.status = 400;
          return { error: "Cannot delay an installment that is already paid" };
        }

        const now = new Date().toISOString();
        const trimmedDelay = body.delayedDueDate ? body.delayedDueDate.trim() : "";
        if (trimmedDelay && !/^\d{4}-\d{2}-\d{2}$/.test(trimmedDelay)) {
          set.status = 400;
          return { error: "Invalid delayed due date (expected YYYY-MM-DD)" };
        }

        const delayedDueDate = trimmedDelay || null;
        const effectiveDueDate = delayedDueDate ?? inst.scheduled_due_date;
        const nextStatus = delayedDueDate ? "delayed" : "scheduled";
        const nextNotes = body.notes !== undefined ? body.notes.trim() : inst.notes;

        await db.execute(
          `UPDATE loan_installments SET
            delayed_due_date = $1, effective_due_date = $2, status = $3, notes = $4, updated_at = $5
           WHERE id = $6`,
          [delayedDueDate, effectiveDueDate, nextStatus, nextNotes, now, inst.id]
        );

        return getLoanDetail(params.id);
      },
      {
        body: t.Object({
          delayedDueDate: t.Nullable(t.String()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/loans/:id/installments/:installmentId/pay",
      async ({ params, body, set }) => {
        const loan = await db.queryOne<LoanRow>("SELECT * FROM loans WHERE id = $1", [params.id]);
        if (!loan) {
          set.status = 404;
          return { error: "Loan not found" };
        }
        const inst = await db.queryOne<LoanInstallmentRow>(
          "SELECT * FROM loan_installments WHERE id = $1 AND loan_id = $2",
          [params.installmentId, params.id]
        );
        if (!inst) {
          set.status = 404;
          return { error: "Installment not found" };
        }
        if (inst.status === "paid") {
          set.status = 400;
          return { error: "Installment is already paid" };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : loan.default_card_id;
        if (cardId && !(await cardExists(cardId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        const categoryId =
          body.categoryId !== undefined
            ? body.categoryId
            : await resolveLoanCategoryId(loan.default_category_id);

        const now = new Date().toISOString();
        const paidDate = body.paidDate?.trim() || inst.effective_due_date;
        const originalAmount = round2(Number(inst.principal_amount) + Number(inst.interest_amount));
        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(
            db,
            originalAmount,
            loan.currency,
            body.amountRon,
            body.exchangeRate,
            paidDate
          );
        const defaultFeeRon = round2(Number(inst.fee_amount) * exchangeRate);
        const commissionRon =
          body.commissionRon !== undefined ? round2(body.commissionRon) : defaultFeeRon;
        const totalRon = computeTotalRon("expense", amountRon, commissionRon);
        const txId = newId("tx");

        await db.execute(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, loan_id, loan_installment_id, loan_prepayment_id,
            notes, created_at, updated_at
          ) VALUES ($1, 'expense', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'manual', 'unmatched', NULL, NULL, $15, $16, NULL, $17, $18, $19)`,
          [
            txId,
            paidDate,
            `${loan.name} — Installment #${inst.installment_number}`,
            loan.lender,
            categoryId,
            cardId,
            originalAmount,
            loan.currency,
            amountRon,
            exchangeRate,
            exchangeRateSource,
            exchangeRateDate,
            commissionRon,
            totalRon,
            loan.id,
            inst.id,
            (body.notes ?? inst.notes ?? "").trim(),
            now,
            now,
          ]
        );

        await db.execute(
          `UPDATE loan_installments SET
            status = 'paid', paid_date = $1, transaction_id = $2, updated_at = $3
           WHERE id = $4`,
          [paidDate, txId, now, inst.id]
        );

        return {
          ...(await getLoanDetail(loan.id)),
          transaction: await getTransactionById(txId),
        };
      },
      {
        body: t.Object({
          paidDate: t.Optional(t.String()),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post("/api/loans/:id/installments/:installmentId/unpay", async ({ params, set }) => {
      const inst = await db.queryOne<LoanInstallmentRow>(
        "SELECT * FROM loan_installments WHERE id = $1 AND loan_id = $2",
        [params.installmentId, params.id]
      );
      if (!inst) {
        set.status = 404;
        return { error: "Installment not found" };
      }
      if (inst.status !== "paid") {
        set.status = 400;
        return { error: "Installment is not paid" };
      }

      if (inst.transaction_id) {
        await db.execute(
          "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1",
          [inst.transaction_id]
        );
        await db.execute("DELETE FROM transactions WHERE id = $1", [inst.transaction_id]);
      }

      const now = new Date().toISOString();
      const revertedStatus = inst.delayed_due_date ? "delayed" : "scheduled";
      await db.execute(
        `UPDATE loan_installments SET
          status = $1, paid_date = NULL, transaction_id = NULL, updated_at = $2
         WHERE id = $3`,
        [revertedStatus, now, inst.id]
      );

      return getLoanDetail(params.id);
    })

    // ---------------- Recurring Expenses ----------------
    .get("/api/recurring-expenses", async ({ query }) => {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const targetMonth =
        query.month && parseYearMonth(query.month) ? query.month : currentMonth;
      return listRecurringEnriched(targetMonth);
    })
    .get("/api/recurring-expenses/:id", async ({ params, query, set }) => {
      const detail = await getRecurringDetail(params.id, query.month);
      if (!detail) {
        set.status = 404;
        return { error: "Recurring expense not found" };
      }
      return detail;
    })
    .post(
      "/api/recurring-expenses",
      async ({ body, set }) => {
        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Recurring expense name is required" };
        }
        const defaultCardId = normalizeCardId(body.defaultCardId);
        if (defaultCardId && !(await cardExists(defaultCardId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        if (body.defaultCategoryId && !(await categoryExists(body.defaultCategoryId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }
        const expenseType: RecurringExpenseType = body.expenseType ?? "subscription";
        const defaultCategoryId = await resolveRecurringCategoryId(
          expenseType,
          body.defaultCategoryId
        );
        const frequency: RecurringFrequency = body.frequency ?? "monthly";
        const billingDay = Math.min(31, Math.max(1, Math.floor(body.billingDay ?? 1)));
        const currency = (body.currency ?? "RON").trim().toUpperCase() || "RON";
        const amount = round2(body.amount);
        const isVariable = body.isVariable ? 1 : 0;
        const isActive = body.isActive === false ? 0 : 1;
        const endDate = body.endDate && body.endDate.trim() ? body.endDate.trim() : null;
        if (endDate && endDate < body.startDate) {
          set.status = 400;
          return { error: "End date must be on or after start date" };
        }
        const color = (body.color ?? "#6366f1").trim();
        const now = new Date().toISOString();
        const id = newId("rec");

        await db.execute(
          `INSERT INTO recurring_expenses (
            id, name, merchant, expense_type, is_variable, amount, currency,
            frequency, billing_day, start_date, end_date, is_active,
            default_category_id, default_card_id, color, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
          [
            id,
            name,
            (body.merchant ?? "").trim(),
            expenseType,
            isVariable,
            amount,
            currency,
            frequency,
            billingDay,
            body.startDate.trim(),
            endDate,
            isActive,
            defaultCategoryId,
            defaultCardId,
            color,
            (body.notes ?? "").trim(),
            now,
            now,
          ]
        );

        return getRecurringDetail(id);
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1 }),
          merchant: t.Optional(t.String()),
          expenseType: t.Optional(
            t.Union([
              t.Literal("subscription"),
              t.Literal("rent"),
              t.Literal("tax"),
              t.Literal("service_charge"),
              t.Literal("hoa"),
              t.Literal("utility"),
              t.Literal("insurance"),
              t.Literal("other"),
            ])
          ),
          isVariable: t.Optional(t.Boolean()),
          amount: t.Number({ minimum: 0.01 }),
          currency: t.Optional(t.String()),
          frequency: t.Optional(
            t.Union([t.Literal("monthly"), t.Literal("quarterly"), t.Literal("yearly")])
          ),
          billingDay: t.Optional(t.Integer({ minimum: 1, maximum: 31 })),
          startDate: t.String({ minLength: 10 }),
          endDate: t.Optional(t.Nullable(t.String())),
          isActive: t.Optional(t.Boolean()),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          color: t.Optional(t.String({ minLength: 3 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .patch(
      "/api/recurring-expenses/:id",
      async ({ params, body, set }) => {
        const existing = await db.queryOne<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1",
          [params.id]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Recurring expense not found" };
        }
        if (body.name !== undefined && body.name.trim().length === 0) {
          set.status = 400;
          return { error: "Name cannot be empty" };
        }
        const nextCardId =
          body.defaultCardId !== undefined
            ? normalizeCardId(body.defaultCardId)
            : existing.default_card_id;
        if (nextCardId && !(await cardExists(nextCardId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        if (body.defaultCategoryId && !(await categoryExists(body.defaultCategoryId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }

        const nextName = body.name !== undefined ? body.name.trim() : existing.name;
        const nextMerchant =
          body.merchant !== undefined ? body.merchant.trim() : existing.merchant;
        const nextExpenseType = body.expenseType ?? existing.expense_type;
        const nextIsVariable =
          body.isVariable !== undefined ? (body.isVariable ? 1 : 0) : existing.is_variable;
        const nextAmount =
          body.amount !== undefined ? round2(body.amount) : Number(existing.amount);
        const nextCurrency =
          body.currency !== undefined
            ? body.currency.trim().toUpperCase() || "RON"
            : existing.currency;
        const nextFrequency = body.frequency ?? existing.frequency;
        const nextBillingDay =
          body.billingDay !== undefined
            ? Math.min(31, Math.max(1, Math.floor(body.billingDay)))
            : Number(existing.billing_day);
        const nextStartDate =
          body.startDate !== undefined ? body.startDate.trim() : existing.start_date;
        const nextEndDate =
          body.endDate !== undefined
            ? body.endDate && body.endDate.trim()
              ? body.endDate.trim()
              : null
            : existing.end_date;
        if (nextEndDate && nextEndDate < nextStartDate) {
          set.status = 400;
          return { error: "End date must be on or after start date" };
        }
        const nextIsActive =
          body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
        const nextCategoryId =
          body.defaultCategoryId !== undefined
            ? body.defaultCategoryId
            : existing.default_category_id;
        const nextColor = body.color !== undefined ? body.color.trim() : existing.color;
        const nextNotes = body.notes !== undefined ? body.notes.trim() : existing.notes;

        const scheduleChanged =
          nextStartDate !== existing.start_date ||
          nextEndDate !== existing.end_date ||
          nextFrequency !== existing.frequency ||
          nextBillingDay !== Number(existing.billing_day) ||
          nextIsActive !== Number(existing.is_active);

        const now = new Date().toISOString();
        await db.execute(
          `UPDATE recurring_expenses SET
            name = $1, merchant = $2, expense_type = $3, is_variable = $4,
            amount = $5, currency = $6, frequency = $7, billing_day = $8,
            start_date = $9, end_date = $10, is_active = $11,
            default_category_id = $12, default_card_id = $13, color = $14, notes = $15, updated_at = $16
           WHERE id = $17`,
          [
            nextName,
            nextMerchant,
            nextExpenseType,
            nextIsVariable,
            nextAmount,
            nextCurrency,
            nextFrequency,
            nextBillingDay,
            nextStartDate,
            nextEndDate,
            nextIsActive,
            nextCategoryId,
            nextCardId,
            nextColor,
            nextNotes,
            now,
            params.id,
          ]
        );

        if (scheduleChanged) {
          // Only delete unconfirmed simulated occurrences; billed & skipped occurrences stay untouched!
          await db.execute(
            "DELETE FROM recurring_occurrences WHERE recurring_expense_id = $1 AND status = 'simulated'",
            [params.id]
          );
        }

        return getRecurringDetail(params.id);
      },
      {
        body: t.Object({
          name: t.Optional(t.String({ minLength: 1 })),
          merchant: t.Optional(t.String()),
          expenseType: t.Optional(
            t.Union([
              t.Literal("subscription"),
              t.Literal("rent"),
              t.Literal("tax"),
              t.Literal("service_charge"),
              t.Literal("hoa"),
              t.Literal("utility"),
              t.Literal("insurance"),
              t.Literal("other"),
            ])
          ),
          isVariable: t.Optional(t.Boolean()),
          amount: t.Optional(t.Number({ minimum: 0.01 })),
          currency: t.Optional(t.String()),
          frequency: t.Optional(
            t.Union([t.Literal("monthly"), t.Literal("quarterly"), t.Literal("yearly")])
          ),
          billingDay: t.Optional(t.Integer({ minimum: 1, maximum: 31 })),
          startDate: t.Optional(t.String({ minLength: 10 })),
          endDate: t.Optional(t.Nullable(t.String())),
          isActive: t.Optional(t.Boolean()),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          color: t.Optional(t.String({ minLength: 3 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/recurring-expenses/:id", async ({ params }) => {
      await db.execute("DELETE FROM recurring_expenses WHERE id = $1", [params.id]);
      return { deleted: true };
    })
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/confirm",
      async ({ params, body, set }) => {
        const rule = await db.queryOne<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1",
          [params.id]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring expense not found" };
        }
        const occ = await db.queryOne<RecurringOccurrenceRow>(
          "SELECT * FROM recurring_occurrences WHERE id = $1 AND recurring_expense_id = $2",
          [params.occurrenceId, params.id]
        );
        if (!occ) {
          set.status = 404;
          return { error: "Occurrence not found" };
        }
        if (occ.status === "billed") {
          set.status = 400;
          return { error: "Occurrence is already confirmed as billed" };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : rule.default_card_id;
        if (cardId && !(await cardExists(cardId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId))) {
          set.status = 400;
          return { error: "Category not found" };
        }
        const categoryId =
          body.categoryId !== undefined
            ? body.categoryId
            : await resolveRecurringCategoryId(rule.expense_type, rule.default_category_id);

        const now = new Date().toISOString();
        const billedDate = body.billedDate?.trim() || occ.due_date;
        const originalAmount = round2(
          body.amount !== undefined ? body.amount : Number(rule.amount)
        );
        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(
            db,
            originalAmount,
            rule.currency,
            body.amountRon,
            body.exchangeRate,
            billedDate
          );
        const commissionRon = round2(body.commissionRon ?? 0);
        const totalRon = computeTotalRon("expense", amountRon, commissionRon);
        const txId = newId("tx");
        const notes = (body.notes ?? occ.notes ?? rule.notes ?? "").trim();

        await db.execute(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, recurring_expense_id, recurring_occurrence_id,
            notes, created_at, updated_at
          ) VALUES ($1, 'expense', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'manual', 'unmatched', NULL, NULL, $15, $16, $17, $18, $19)`,
          [
            txId,
            billedDate,
            rule.name,
            rule.merchant,
            categoryId,
            cardId,
            originalAmount,
            rule.currency,
            amountRon,
            exchangeRate,
            exchangeRateSource,
            exchangeRateDate,
            commissionRon,
            totalRon,
            rule.id,
            occ.id,
            notes,
            now,
            now,
          ]
        );

        await db.execute(
          `UPDATE recurring_occurrences SET
            status = 'billed',
            billed_amount = $1,
            billed_date = $2,
            transaction_id = $3,
            notes = $4,
            updated_at = $5
           WHERE id = $6`,
          [originalAmount, billedDate, txId, notes, now, occ.id]
        );

        return {
          ...(await getRecurringDetail(rule.id)),
          transaction: await getTransactionById(txId),
        };
      },
      {
        body: t.Object({
          amount: t.Optional(t.Number({ minimum: 0.01 })),
          billedDate: t.Optional(t.String()),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/unconfirm",
      async ({ params, set }) => {
        const occ = await db.queryOne<RecurringOccurrenceRow>(
          "SELECT * FROM recurring_occurrences WHERE id = $1 AND recurring_expense_id = $2",
          [params.occurrenceId, params.id]
        );
        if (!occ) {
          set.status = 404;
          return { error: "Occurrence not found" };
        }
        if (occ.status !== "billed") {
          set.status = 400;
          return { error: "Occurrence is not billed" };
        }

        if (occ.transaction_id) {
          await db.execute(
            "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1",
            [occ.transaction_id]
          );
          await db.execute("DELETE FROM transactions WHERE id = $1", [occ.transaction_id]);
        }

        const now = new Date().toISOString();
        await db.execute(
          `UPDATE recurring_occurrences SET
            status = 'simulated',
            billed_amount = NULL,
            billed_date = NULL,
            transaction_id = NULL,
            updated_at = $1
           WHERE id = $2`,
          [now, occ.id]
        );

        return getRecurringDetail(params.id);
      }
    )
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/skip",
      async ({ params, set }) => {
        const occ = await db.queryOne<RecurringOccurrenceRow>(
          "SELECT * FROM recurring_occurrences WHERE id = $1 AND recurring_expense_id = $2",
          [params.occurrenceId, params.id]
        );
        if (!occ) {
          set.status = 404;
          return { error: "Occurrence not found" };
        }
        if (occ.status !== "simulated") {
          set.status = 400;
          return { error: "Only simulated occurrences can be skipped" };
        }
        const now = new Date().toISOString();
        await db.execute(
          "UPDATE recurring_occurrences SET status = 'skipped', updated_at = $1 WHERE id = $2",
          [now, occ.id]
        );
        return getRecurringDetail(params.id);
      }
    )
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/unskip",
      async ({ params, set }) => {
        const occ = await db.queryOne<RecurringOccurrenceRow>(
          "SELECT * FROM recurring_occurrences WHERE id = $1 AND recurring_expense_id = $2",
          [params.occurrenceId, params.id]
        );
        if (!occ) {
          set.status = 404;
          return { error: "Occurrence not found" };
        }
        if (occ.status !== "skipped") {
          set.status = 400;
          return { error: "Occurrence is not skipped" };
        }
        const now = new Date().toISOString();
        await db.execute(
          "UPDATE recurring_occurrences SET status = 'simulated', updated_at = $1 WHERE id = $2",
          [now, occ.id]
        );
        return getRecurringDetail(params.id);
      }
    )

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
      const includePlanned = query.includePlanned !== "false" && query.status !== "matched";
      if (includePlanned) {
        const targetMonth =
          query.month && parseYearMonth(query.month)
            ? query.month
            : new Date().toISOString().slice(0, 7);
        await ensureRecurringOccurrencesUpTo(targetMonth);
      }
      const cte = includePlanned ? TIMELINE_LEDGER_CTE : TRANSACTION_LEDGER_CTE;
      return db.queryAll(
        `${cte}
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
        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(
            db,
            body.originalAmount,
            currency,
            body.amountRon,
            body.exchangeRate,
            body.date
          );
        const commissionRon = round2(body.commissionRon ?? 0);
        const totalRon = computeTotalRon(body.type, amountRon, commissionRon);

        await db.execute(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'unmatched', NULL, NULL, $17, $18, $19)`,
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
            exchangeRateSource,
            exchangeRateDate,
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
          exchange_rate_source: string;
          exchange_rate_date: string | null;
          commission_ron: number;
          recurring_occurrence_id: string | null;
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
        const nextDate = body.date ?? existing.date;
        const nextOriginalAmount = round2(Math.abs(body.originalAmount ?? existing.original_amount));
        const nextCurrency = (body.originalCurrency ?? existing.original_currency).trim().toUpperCase();

        let amountRon: number;
        let exchangeRate: number;
        let exchangeRateSource: ExchangeRateSource;
        let exchangeRateDate: string | null;

        if (nextCurrency === "RON") {
          ({ amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
            await normalizeToRon(db, nextOriginalAmount, "RON", body.amountRon, 1, nextDate));
        } else if (body.amountRon !== undefined || body.exchangeRate !== undefined) {
          ({ amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
            await normalizeToRon(
              db,
              nextOriginalAmount,
              nextCurrency,
              body.amountRon,
              body.exchangeRate,
              nextDate
            ));
        } else if (nextCurrency === existing.original_currency) {
          if (nextOriginalAmount === existing.original_amount) {
            amountRon = existing.amount_ron;
            exchangeRate = existing.exchange_rate;
            exchangeRateSource = (existing.exchange_rate_source as ExchangeRateSource) || "manual";
            exchangeRateDate = existing.exchange_rate_date ?? null;
          } else {
            ({ amountRon, exchangeRate } = await normalizeToRon(
              db,
              nextOriginalAmount,
              nextCurrency,
              undefined,
              existing.exchange_rate,
              nextDate
            ));
            exchangeRateSource = (existing.exchange_rate_source as ExchangeRateSource) || "manual";
            exchangeRateDate = existing.exchange_rate_date ?? null;
          }
        } else {
          ({ amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
            await normalizeToRon(db, nextOriginalAmount, nextCurrency, undefined, undefined, nextDate));
        }

        const commissionRon = round2(body.commissionRon ?? existing.commission_ron);
        const totalRon = computeTotalRon(nextType, amountRon, commissionRon);
        const now = new Date().toISOString();

        await db.execute(
          `UPDATE transactions SET
            type = $1, date = $2, description = $3, merchant = $4, category_id = $5, card_id = $6,
            original_amount = $7, original_currency = $8, amount_ron = $9, exchange_rate = $10,
            exchange_rate_source = $11, exchange_rate_date = $12,
            commission_ron = $13, total_ron = $14, notes = $15, updated_at = $16
           WHERE id = $17`,
          [
            nextType,
            nextDate,
            body.description?.trim() ?? existing.description,
            body.merchant?.trim() ?? existing.merchant,
            body.categoryId !== undefined ? body.categoryId : existing.category_id,
            nextCardId,
            nextOriginalAmount,
            nextCurrency,
            amountRon,
            exchangeRate,
            exchangeRateSource,
            exchangeRateDate,
            commissionRon,
            totalRon,
            body.notes?.trim() ?? existing.notes,
            now,
            params.id,
          ]
        );

        if (existing.recurring_occurrence_id) {
          await db.execute(
            `UPDATE recurring_occurrences SET
              billed_amount = $1, billed_date = $2, notes = $3, updated_at = $4
             WHERE id = $5`,
            [
              nextOriginalAmount,
              nextDate,
              body.notes?.trim() ?? existing.notes,
              now,
              existing.recurring_occurrence_id,
            ]
          );
        }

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
      const tx = await db.queryOne<{
        loan_installment_id: string | null;
        recurring_occurrence_id: string | null;
      }>(
        "SELECT loan_installment_id, recurring_occurrence_id FROM transactions WHERE id = $1",
        [params.id]
      );
      if (tx?.loan_installment_id) {
        const now = new Date().toISOString();
        await db.execute(
          `UPDATE loan_installments SET
            status = CASE WHEN delayed_due_date IS NOT NULL THEN 'delayed' ELSE 'scheduled' END,
            paid_date = NULL,
            transaction_id = NULL,
            updated_at = $1
           WHERE id = $2`,
          [now, tx.loan_installment_id]
        );
      }
      if (tx?.recurring_occurrence_id) {
        const now = new Date().toISOString();
        await db.execute(
          `UPDATE recurring_occurrences SET
            status = 'simulated',
            billed_amount = NULL,
            billed_date = NULL,
            transaction_id = NULL,
            updated_at = $1
           WHERE id = $2`,
          [now, tx.recurring_occurrence_id]
        );
      }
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
        const exchangeRateSource = tx.original_currency === "RON" ? "ron" : "bank";
        const totalRon = computeTotalRon(tx.type, amountRon, commissionRon);
        const now = new Date().toISOString();

        await db.execute(
          `UPDATE transactions SET
            amount_ron = $1, exchange_rate = $2, exchange_rate_source = $3, exchange_rate_date = NULL,
            commission_ron = $4, total_ron = $5,
            date = $6, card_id = $7, reconciliation_status = 'matched', bank_entry_id = $8, updated_at = $9
           WHERE id = $10`,
          [
            amountRon,
            exchangeRate,
            exchangeRateSource,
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
        const exchangeRateSource = originalCurrency === "RON" ? "ron" : "bank";
        const commissionRon = round2(body.commissionRon ?? entry.fee_ron ?? 0);
        const totalRon = computeTotalRon(txType, amountRon, commissionRon);
        const txId = newId("tx");

        await db.execute(
          `INSERT INTO transactions (
            id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL, $13, $14, 'bank_import', 'matched', NULL, $15, $16, $17, $18)`,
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
            exchangeRateSource,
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
        const { amountRon } = await normalizeToRon(
          db,
          parsed.total,
          parsed.currency,
          undefined,
          undefined,
          parsed.receiptDate
        );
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
        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(
            db,
            total,
            currency,
            body.totalRon,
            undefined,
            body.receiptDate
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
                exchange_rate_source = $10, exchange_rate_date = $11,
                total_ron = $12, notes = $13, updated_at = $14
               WHERE id = $15`,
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
                exchangeRateSource,
                exchangeRateDate,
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
                exchange_rate_source, exchange_rate_date,
                commission_ron, total_ron, source, reconciliation_status,
                receipt_id, bank_entry_id, notes, created_at, updated_at
              ) VALUES ($1, 'expense', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, $13, 'receipt', 'unmatched', $14, NULL, $15, $16, $17)`,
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
                exchangeRateSource,
                exchangeRateDate,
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
      if (parseYearMonth(month)) {
        await ensureRecurringOccurrencesUpTo(month);
      }

      const summaryRow = (await db.queryOne<{
        income_ron: number;
        expense_principal_ron: number;
        commissions_ron: number;
        expenses_total_ron: number;
        tx_count: number;
        unmatched_tx_count: number;
      }>(
        `${OVERVIEW_FLOWS_CTE}
         SELECT
          COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
          COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_ron ELSE 0 END), 0) as expense_principal_ron,
          COALESCE(SUM(commission_ron), 0) as commissions_ron,
          COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expenses_total_ron,
          CAST(COUNT(*) AS INTEGER) as tx_count,
          CAST(COALESCE(SUM(CASE WHEN is_planned = 0 AND reconciliation_status = 'unmatched' THEN 1 ELSE 0 END), 0) AS INTEGER) as unmatched_tx_count
         FROM timeline_flows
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
        `${OVERVIEW_FLOWS_CTE}
         SELECT c.id, c.name, c.color, c.monthly_limit_ron as "limitRon",
                COALESCE(SUM(t.total_ron), 0) as "spentRon",
                COALESCE(SUM(t.commission_ron), 0) as "commissionsRon",
                CAST(COUNT(t.id) AS INTEGER) as "txCount"
         FROM categories c
         LEFT JOIN timeline_flows t ON t.category_id = c.id AND t.type = 'expense' AND t.date LIKE $1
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
        `${OVERVIEW_FLOWS_CTE}
         SELECT date,
                COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
                COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expense_ron,
                COALESCE(SUM(commission_ron), 0) as commission_ron
         FROM timeline_flows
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
            `${OVERVIEW_FLOWS_CTE}
             SELECT
              COALESCE(SUM(CASE WHEN type = 'income' THEN total_ron ELSE 0 END), 0) as income_ron,
              COALESCE(SUM(CASE WHEN type = 'expense' THEN total_ron ELSE 0 END), 0) as expense_ron,
              COALESCE(SUM(commission_ron), 0) as commission_ron
             FROM timeline_flows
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
        `${OVERVIEW_FLOWS_CTE}
         SELECT original_currency as currency,
                CAST(ROUND(CAST(SUM(original_amount) AS NUMERIC), 2) AS DOUBLE PRECISION) as "originalTotal",
                CAST(ROUND(CAST(SUM(amount_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "amountRon",
                CAST(ROUND(CAST(SUM(commission_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "commissionRon",
                CAST(ROUND(CAST(SUM(total_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalRon",
                CAST(COUNT(*) AS INTEGER) as "txCount"
         FROM timeline_flows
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
        `${OVERVIEW_FLOWS_CTE}
         SELECT MIN(CASE WHEN TRIM(merchant) != '' THEN merchant ELSE description END) as name,
                CAST(ROUND(CAST(SUM(total_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalRon",
                CAST(COUNT(*) AS INTEGER) as "txCount"
         FROM timeline_flows
         WHERE type = 'expense' AND date LIKE $1
         GROUP BY LOWER(CASE WHEN TRIM(merchant) != '' THEN merchant ELSE description END)
         ORDER BY "totalRon" DESC
         LIMIT 8`,
        [monthLike]
      );

      const loansOverview = (await db.queryOne<{
        loan_count: number;
        total_remaining_ron: number;
        monthly_due_ron: number;
        delayed_count: number;
      }>(
        `SELECT
          (SELECT CAST(COUNT(*) AS INTEGER) FROM loans) as loan_count,
          COALESCE((
            SELECT CAST(ROUND(CAST(SUM(li.principal_amount * COALESCE(fx.rate_to_ron, 1)) AS NUMERIC), 2) AS DOUBLE PRECISION)
            FROM loan_installments li
            JOIN loans l ON l.id = li.loan_id
            LEFT JOIN fx_rates fx ON fx.currency = l.currency
            WHERE li.status != 'paid'
          ), 0) as total_remaining_ron,
          COALESCE((
            SELECT CAST(ROUND(CAST(SUM(li.total_amount * COALESCE(fx.rate_to_ron, 1)) AS NUMERIC), 2) AS DOUBLE PRECISION)
            FROM loan_installments li
            JOIN loans l ON l.id = li.loan_id
            LEFT JOIN fx_rates fx ON fx.currency = l.currency
            WHERE li.status != 'paid' AND li.effective_due_date LIKE $1
          ), 0) as monthly_due_ron,
          COALESCE((
            SELECT CAST(COUNT(*) AS INTEGER) FROM loan_installments WHERE status = 'delayed'
          ), 0) as delayed_count`,
        [monthLike]
      ))!;

      const loansSummary = {
        loanCount: Number(loansOverview.loan_count) || 0,
        totalRemainingRon: round2(Number(loansOverview.total_remaining_ron) || 0),
        monthlyInstallmentsDueRon: round2(Number(loansOverview.monthly_due_ron) || 0),
        delayedCount: Number(loansOverview.delayed_count) || 0,
      };

      const recurringOverview = (await db.queryOne<{
        active_count: number;
        simulated_count: number;
        billed_count: number;
        monthly_total_ron: number;
      }>(
        `SELECT
          (SELECT CAST(COUNT(*) AS INTEGER) FROM recurring_expenses WHERE is_active = 1) as active_count,
          COALESCE((
            SELECT CAST(COUNT(*) AS INTEGER)
            FROM recurring_occurrences ro
            JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
            WHERE re.is_active = 1 AND ro.period_month = $1 AND ro.status = 'simulated'
          ), 0) as simulated_count,
          COALESCE((
            SELECT CAST(COUNT(*) AS INTEGER)
            FROM recurring_occurrences ro
            WHERE ro.period_month = $1 AND ro.status = 'billed'
          ), 0) as billed_count,
          COALESCE((
            SELECT CAST(ROUND(CAST(SUM(
              CASE
                WHEN ro.status = 'billed' THEN COALESCE(tx.total_ron, COALESCE(ro.billed_amount, re.amount) * COALESCE(fx.rate_to_ron, 1))
                ELSE re.amount * COALESCE(fx.rate_to_ron, 1)
              END
            ) AS NUMERIC), 2) AS DOUBLE PRECISION)
            FROM recurring_occurrences ro
            JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
            LEFT JOIN fx_rates fx ON fx.currency = re.currency
            LEFT JOIN transactions tx ON tx.id = ro.transaction_id
            WHERE ro.period_month = $1
              AND ((ro.status = 'simulated' AND re.is_active = 1) OR ro.status = 'billed')
          ), 0) as monthly_total_ron`,
        [month]
      ))!;

      const recurringSummary = {
        activeCount: Number(recurringOverview.active_count) || 0,
        monthlyTotalRon: round2(Number(recurringOverview.monthly_total_ron) || 0),
        simulatedCount: Number(recurringOverview.simulated_count) || 0,
        billedCount: Number(recurringOverview.billed_count) || 0,
      };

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
        loansSummary,
        recurringSummary,
        categoryBreakdown,
        dailySeries,
        monthlySeries,
        currencyBreakdown,
        topReceiptItems,
        topMerchants,
      };
    });
}
