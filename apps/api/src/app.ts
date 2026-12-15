import { cors } from "@elysiajs/cors";
import { Elysia, t } from "elysia";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { isBenefitCardType, newId, type CardType, type DbClient } from "./db";
import { createAuthRoutes } from "./routes/authRoutes";
import {
  canWriteBudget,
  isValidCsrfOrigin,
  resolveAuthContext,
} from "./services/auth";
import { getBnrSyncStatus, syncBnrRates } from "./services/bnr";
import {
  buildFxRateLookup,
  computeTotalRon,
  getRateInfoForDate,
  getRateToRon,
  normalizeToRon,
  round2,
  round4,
  round6,
  type ExchangeRateSource,
  type FxRateLookup,
} from "./services/currency";
import {
  applyDynamicSimulationToTimeline,
  getWalletSummary,
  type DynamicTimelineRow,
  type TimelineBalanceEvent,
  type TimelineCardOpening,
  type TimelineRowInput,
  type WalletSummary,
} from "./services/wallet";
import {
  inferColumnMapping,
  normalizeBankRows,
  parseCsvText,
  type ColumnMapping,
} from "./services/csv";
import {
  addDaysIso,
  computeDueDate,
  generateAmortizationSchedule,
  mergeLoanSchedule,
  normalizeCustomSchedule,
  recalculateForAprChange,
  recalculateForPrepayment,
  type LoanScheduleMode,
  type LoanType,
  type PrepaymentKind,
  type PrepaymentStrategy,
  type ScheduleInstallment,
} from "./services/loans";
import { findMatchSuggestions, type BankEntryRecord } from "./services/reconciliation";
import {
  parseLoanScheduleWithAi,
  type ExistingLoanParserContext,
  type UploadedScheduleFile,
} from "./services/loanScheduleParser";
import {
  clearLoanAiMemory,
  getLoanAiMemorySummary,
  recordLoanAiFeedback,
} from "./services/loanAiLearning";
import { fetchProviderModels } from "./services/aiModels";
import { getAiUsageSummary } from "./services/aiUsage";
import { parseReceiptWithAi } from "./services/receiptAi";
import {
  runWalletAssistant,
  type WalletAssistantCardRecord,
  type WalletAssistantExchangeRecord,
  type WalletAssistantFxRateRecord,
  type WalletAssistantTransferRecord,
} from "./services/walletAssistant";
import {
  runLoansAssistant,
  type LoansAssistantInstallmentRecord,
  type LoansAssistantLoanRecord,
  type LoansAssistantPrepaymentRecord,
  type LoansAssistantRateChangeRecord,
} from "./services/loansAssistant";
import {
  runTimelineAssistant,
  type TimelineAssistantCategoryRecord,
  type TimelineAssistantTransactionRecord,
} from "./services/timelineAssistant";
import {
  runRecurringAssistant,
  type RecurringAssistantOccurrenceRecord,
  type RecurringAssistantRuleRecord,
} from "./services/recurringAssistant";
import {
  addMonthsYm,
  computeOccurrencesForRule,
  normalizeMonthlyEquivalent,
  parseYearMonth,
  type RecurringExpenseType,
  type RecurringFlowType,
  type RecurringFrequency,
  type RecurringIncomeType,
  type RecurringOccurrenceStatus,
} from "./services/recurring";
import {
  buildInitialTransactionDescription,
  buildRepaymentTransactionDescription,
  computeNextPersonalLoanStatus,
  computePersonalLoanMetrics,
  computePersonalLoansOverview,
  getInitialTransactionType,
  getRepaymentTransactionType,
  sortPersonalLoans,
  type EnrichedPersonalLoan,
  type PersonalLoanDirection,
  type PersonalLoanPaymentRow,
  type PersonalLoanRow,
} from "./services/personalLoans";

export interface AppOptions {
  uploadsDir?: string;
  statementsDir?: string;
  webDistDir?: string;
  bnrFetch?: typeof fetch;
  aiFetch?: typeof fetch;
}

const CARDS_ENRICHED_SELECT = `
  SELECT c.*,
         COALESCE(tx.income_ron, 0) as income_ron,
         COALESCE(tx.expenses_ron, 0) as expenses_ron,
         COALESCE(tx.tx_count, 0) as tx_count,
         COALESCE(tin.transfers_in_ron, 0) as transfers_in_ron,
         COALESCE(tout.transfers_out_ron, 0) as transfers_out_ron,
         COALESCE(ein.exchanges_in_ron, 0) as exchanges_in_ron,
         COALESCE(eout.exchanges_out_ron, 0) as exchanges_out_ron,
         COALESCE(bi.statement_count, 0) as statement_count,
         CAST(
           ROUND(
             CAST(
               c.initial_balance_ron
               + COALESCE(tx.income_ron, 0)
               - COALESCE(tx.expenses_ron, 0)
               + COALESCE(tin.transfers_in_ron, 0)
               - COALESCE(tout.transfers_out_ron, 0)
               + COALESCE(ein.exchanges_in_ron, 0)
               - COALESCE(eout.exchanges_out_ron, 0)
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
    WHERE card_id IS NOT NULL AND is_unsettled = 0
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
    SELECT to_card_id as card_id,
           CAST(ROUND(CAST(SUM(to_amount_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as exchanges_in_ron
    FROM currency_exchanges
    WHERE to_source_type = 'card' AND to_card_id IS NOT NULL
    GROUP BY to_card_id
  ) ein ON ein.card_id = c.id
  LEFT JOIN (
    SELECT from_card_id as card_id,
           CAST(ROUND(CAST(SUM(from_amount_ron + fee_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as exchanges_out_ron
    FROM currency_exchanges
    WHERE from_source_type = 'card' AND from_card_id IS NOT NULL
    GROUP BY from_card_id
  ) eout ON eout.card_id = c.id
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
  const webDistDir = resolve(
    options?.webDistDir ??
      (process.env.WEB_DIST_DIR || resolve(import.meta.dir, "../../web/dist"))
  );
  const indexHtmlPath = join(webDistDir, "index.html");
  const hasWebDist = existsSync(indexHtmlPath);

  function normalizeCardId(cardId?: string | null): string | null {
    if (!cardId) return null;
    const trimmed = cardId.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  async function cardExists(cardId: string, budgetId: string): Promise<boolean> {
    const row = await db.queryOne("SELECT 1 as ok FROM cards WHERE id = $1 AND budget_id = $2", [
      cardId,
      budgetId,
    ]);
    return Boolean(row);
  }

  async function getCardById(id: string, budgetId: string) {
    return db.queryOne(`${CARDS_ENRICHED_SELECT} WHERE c.id = $1 AND c.budget_id = $2`, [
      id,
      budgetId,
    ]);
  }

  async function getBankImportById(id: string, budgetId: string) {
    const row = await db.queryOne<Record<string, unknown>>(
      `${BANK_IMPORTS_ENRICHED_SELECT} WHERE bi.id = $1 AND bi.budget_id = $2`,
      [id, budgetId]
    );
    if (!row) return null;
    return { ...row, has_file: Boolean(row.has_file) };
  }

  async function getTransferById(id: string, budgetId: string) {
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
       WHERE ct.id = $1 AND ct.budget_id = $2`,
      [id, budgetId]
    );
  }

  async function getTransactionById(id: string, budgetId: string) {
    const { rows } = await loadDynamicTimeline(budgetId, false);
    return rows.find((r) => r.id === id) ?? null;
  }

  async function categoryExists(categoryId: string, budgetId: string): Promise<boolean> {
    const row = await db.queryOne(
      "SELECT 1 as ok FROM categories WHERE id = $1 AND budget_id = $2",
      [categoryId, budgetId]
    );
    return Boolean(row);
  }

  async function resolveCategoryBySlugOrId(
    budgetId: string,
    slugOrId: string
  ): Promise<string | null> {
    const row = await db.queryOne<{ id: string }>(
      "SELECT id FROM categories WHERE budget_id = $1 AND (id = $2 OR slug = $2) LIMIT 1",
      [budgetId, slugOrId]
    );
    return row?.id ?? null;
  }

  async function resolveLoanCategoryId(
    budgetId: string,
    requestedId?: string | null
  ): Promise<string | null> {
    if (requestedId && requestedId.trim()) {
      return requestedId.trim();
    }
    const loansCat = await resolveCategoryBySlugOrId(budgetId, "cat_loans");
    if (loansCat) return loansCat;
    const otherCat = await resolveCategoryBySlugOrId(budgetId, "cat_other");
    if (otherCat) return otherCat;
    const fallback = await db.queryOne<{ id: string }>(
      "SELECT id FROM categories WHERE budget_id = $1 AND type = 'expense' ORDER BY name ASC LIMIT 1",
      [budgetId]
    );
    return fallback?.id ?? null;
  }

  async function resolvePersonalLoanCategoryId(
    budgetId: string,
    txType: "income" | "expense",
    requestedId?: string | null
  ): Promise<string | null> {
    if (requestedId && requestedId.trim()) {
      return requestedId.trim();
    }
    if (txType === "expense") {
      return resolveLoanCategoryId(budgetId, null);
    }
    const otherIncome = await resolveCategoryBySlugOrId(budgetId, "cat_other_income");
    if (otherIncome) return otherIncome;
    const fallback = await db.queryOne<{ id: string }>(
      "SELECT id FROM categories WHERE budget_id = $1 AND type = 'income' ORDER BY name ASC LIMIT 1",
      [budgetId]
    );
    return fallback?.id ?? null;
  }

  async function recomputePersonalLoanStatus(
    personalLoanId: string,
    budgetId: string,
    forceReopen = false
  ): Promise<void> {
    const loan = await db.queryOne<PersonalLoanRow>(
      "SELECT * FROM personal_loans WHERE id = $1 AND budget_id = $2",
      [personalLoanId, budgetId]
    );
    if (!loan) return;

    const agg = await db.queryOne<{ repaid: number; last_date: string | null }>(
      `SELECT COALESCE(SUM(amount), 0) as repaid, MAX(payment_date) as last_date
       FROM personal_loan_payments
       WHERE personal_loan_id = $1`,
      [personalLoanId]
    );
    const repaidAmount = round2(Number(agg?.repaid) || 0);
    const currentStatus = forceReopen ? "open" : loan.status;
    const next = computeNextPersonalLoanStatus(
      currentStatus,
      Number(loan.principal) || 0,
      repaidAmount,
      agg?.last_date ?? loan.settled_date ?? null
    );
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE personal_loans SET status = $1, settled_date = $2, updated_at = $3 WHERE id = $4 AND budget_id = $5`,
      [next.status, next.settledDate, now, personalLoanId, budgetId]
    );
  }

  async function listPersonalLoansEnriched(
    budgetId: string,
    providedFxLookup?: FxRateLookup
  ): Promise<EnrichedPersonalLoan[]> {
    const fxLookup = providedFxLookup ?? (await buildFxRateLookup(db));
    const [loanRows, paymentAggRows] = await Promise.all([
      db.queryAll<
        PersonalLoanRow & {
          default_card_name: string | null;
          default_card_color: string | null;
          default_category_name: string | null;
          default_category_color: string | null;
        }
      >(
        `SELECT pl.*,
                c.name as default_card_name,
                c.color as default_card_color,
                cat.name as default_category_name,
                cat.color as default_category_color
         FROM personal_loans pl
         LEFT JOIN cards c ON c.id = pl.default_card_id
         LEFT JOIN categories cat ON cat.id = pl.default_category_id
         WHERE pl.budget_id = $1`,
        [budgetId]
      ),
      db.queryAll<{
        personal_loan_id: string;
        repaid_amount: number;
        payment_count: number;
        last_payment_date: string | null;
      }>(
        `SELECT p.personal_loan_id,
                CAST(ROUND(CAST(SUM(p.amount) AS NUMERIC), 2) AS DOUBLE PRECISION) as repaid_amount,
                CAST(COUNT(*) AS INTEGER) as payment_count,
                MAX(p.payment_date) as last_payment_date
         FROM personal_loan_payments p
         JOIN personal_loans pl ON pl.id = p.personal_loan_id
         WHERE pl.budget_id = $1
         GROUP BY p.personal_loan_id`,
        [budgetId]
      ),
    ]);

    const aggByLoan = new Map(paymentAggRows.map((a) => [a.personal_loan_id, a]));
    const todayIso = new Date().toISOString().slice(0, 10);

    const enriched: EnrichedPersonalLoan[] = loanRows.map((row) => {
      const agg = aggByLoan.get(row.id);
      const fxRateToRon = fxLookup.lookupForDate(row.currency).rateToRon;
      const metrics = computePersonalLoanMetrics({
        principal: Number(row.principal) || 0,
        status: row.status,
        dueDate: row.due_date,
        repaidAmount: Number(agg?.repaid_amount) || 0,
        fxRateToRon,
        todayIso,
      });

      return {
        ...row,
        principal: round2(Number(row.principal) || 0),
        fx_rate_to_ron: fxRateToRon,
        principal_ron: metrics.principalRon,
        repaid_amount: metrics.repaidAmount,
        repaid_amount_ron: metrics.repaidAmountRon,
        remaining_amount: metrics.remainingAmount,
        remaining_amount_ron: metrics.remainingAmountRon,
        payment_count: Number(agg?.payment_count) || 0,
        last_payment_date: agg?.last_payment_date ?? null,
        is_overdue: metrics.isOverdue,
        progress_pct: metrics.progressPct,
      };
    });

    return sortPersonalLoans(enriched);
  }

  async function getPersonalLoanDetail(id: string, budgetId: string) {
    const loans = await listPersonalLoansEnriched(budgetId);
    const loan = loans.find((l) => l.id === id);
    if (!loan) return null;

    const [payments, initialTransaction] = await Promise.all([
      db.queryAll<
        PersonalLoanPaymentRow & {
          card_name: string | null;
          card_color: string | null;
          category_name: string | null;
          category_color: string | null;
        }
      >(
        `SELECT p.*,
                c.name as card_name,
                c.color as card_color,
                cat.name as category_name,
                cat.color as category_color
         FROM personal_loan_payments p
         LEFT JOIN cards c ON c.id = p.card_id
         LEFT JOIN categories cat ON cat.id = p.category_id
         WHERE p.personal_loan_id = $1
         ORDER BY p.payment_date DESC, p.created_at DESC`,
        [id]
      ),
      loan.initial_transaction_id
        ? getTransactionById(loan.initial_transaction_id, budgetId)
        : Promise.resolve(null),
    ]);

    return {
      loan,
      payments,
      initialTransaction,
    };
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
    track_payments_from: string | null;
    default_card_id: string | null;
    default_category_id: string | null;
    can_be_postponed: number;
    max_postpone_days: number | null;
    color: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  function normalizeOptionalIsoDate(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      throw new Error("Invalid date format (expected YYYY-MM-DD)");
    }
    return trimmed;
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
    const prepayments = await db.queryAll<{ amount: number; fee_amount: number; kind?: string }>(
      "SELECT amount, fee_amount, kind FROM loan_prepayments WHERE loan_id = $1",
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
    const repayments = prepayments.filter((p) => p.kind !== "storno");
    const stornos = prepayments.filter((p) => p.kind === "storno");
    const totalPrepaidAmount = round2(
      repayments.reduce((sum, p) => sum + Number(p.amount), 0)
    );
    const totalStornoAmount = round2(
      stornos.reduce((sum, p) => sum + Number(p.amount), 0)
    );
    const totalPaidAmount = round2(
      paid.reduce((sum, i) => sum + Number(i.total_amount), 0) +
        repayments.reduce((sum, p) => sum + Number(p.amount) + Number(p.fee_amount), 0)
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
      can_be_postponed: Boolean(loan.can_be_postponed),
      max_postpone_days:
        loan.can_be_postponed &&
        loan.max_postpone_days !== null &&
        loan.max_postpone_days !== undefined
          ? Number(loan.max_postpone_days)
          : null,
      current_apr: currentApr,
      fx_rate_to_ron: fxRateToRon,
      principal_ron: round2(Number(loan.principal) * fxRateToRon),
      remaining_principal: remainingPrincipal,
      remaining_principal_ron: round2(remainingPrincipal * fxRateToRon),
      total_paid_principal: totalPaidPrincipal,
      total_prepaid_amount: totalPrepaidAmount,
      total_storno_amount: totalStornoAmount,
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

  async function listLoansEnriched(budgetId: string) {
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
       WHERE l.budget_id = $1
       ORDER BY l.created_at DESC, l.name ASC`,
      [budgetId]
    );
    return Promise.all(loans.map((loan) => buildLoanSummary(loan)));
  }

  async function getLoanDetail(id: string, budgetId: string) {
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
       WHERE l.id = $1 AND l.budget_id = $2`,
      [id, budgetId]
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
    type: RecurringFlowType;
    name: string;
    merchant: string;
    expense_type: RecurringExpenseType;
    income_type: RecurringIncomeType;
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
    can_be_postponed: number;
    max_postpone_days: number | null;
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
    settled_date: string | null;
    billed_card_id: string | null;
    billed_category_id: string | null;
    billed_commission_ron: number;
    transaction_id: string | null;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  async function resolveRecurringCategoryId(
    budgetId: string,
    flowType: RecurringFlowType,
    expenseType: RecurringExpenseType,
    incomeType: RecurringIncomeType,
    requestedId?: string | null
  ): Promise<string | null> {
    if (requestedId && requestedId.trim()) {
      return requestedId.trim();
    }
    if (flowType === "income") {
      const preferred =
        incomeType === "salary" || incomeType === "bonus"
          ? "cat_salary"
          : incomeType === "freelance"
            ? "cat_freelance"
            : "cat_other_income";
      const preferredId = await resolveCategoryBySlugOrId(budgetId, preferred);
      if (preferredId) return preferredId;
      const otherIncomeId = await resolveCategoryBySlugOrId(budgetId, "cat_other_income");
      if (otherIncomeId) return otherIncomeId;
      const fallback = await db.queryOne<{ id: string }>(
        "SELECT id FROM categories WHERE budget_id = $1 AND type = 'income' ORDER BY name ASC LIMIT 1",
        [budgetId]
      );
      return fallback?.id ?? null;
    }
    const preferred =
      expenseType === "subscription"
        ? "cat_subscriptions"
        : expenseType === "rent" || expenseType === "hoa" || expenseType === "utility"
          ? "cat_housing"
          : expenseType === "service_charge"
            ? "cat_fees"
            : "cat_other";
    const preferredId = await resolveCategoryBySlugOrId(budgetId, preferred);
    if (preferredId) return preferredId;
    const otherId = await resolveCategoryBySlugOrId(budgetId, "cat_other");
    if (otherId) return otherId;
    const fallback = await db.queryOne<{ id: string }>(
      "SELECT id FROM categories WHERE budget_id = $1 AND type = 'expense' ORDER BY name ASC LIMIT 1",
      [budgetId]
    );
    return fallback?.id ?? null;
  }

  async function ensureRecurringOccurrencesUpTo(
    budgetId: string,
    upToMonth: string,
    onlyRuleId?: string
  ): Promise<void> {
    if (!parseYearMonth(upToMonth)) return;
    const rules = onlyRuleId
      ? await db.queryAll<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1 AND budget_id = $2 AND is_active = 1",
          [onlyRuleId, budgetId]
        )
      : await db.queryAll<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE budget_id = $1 AND is_active = 1",
          [budgetId]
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

  async function loadDynamicTimeline(
    budgetId: string,
    includePlanned: boolean,
    providedFxLookup?: FxRateLookup,
    providedWalletSummary?: WalletSummary
  ): Promise<{
    rows: DynamicTimelineRow[];
    fxLookup: FxRateLookup;
    walletSummary: WalletSummary;
  }> {
    const fxLookup = providedFxLookup ?? (await buildFxRateLookup(db));
    const walletSummary =
      providedWalletSummary ?? (await getWalletSummary(db, budgetId, fxLookup));

    const [allCards, transferRows, exchangeRows, realRows] = await Promise.all([
      db.queryAll<TimelineCardOpening>(
        "SELECT id, card_type, initial_balance_ron FROM cards WHERE budget_id = $1",
        [budgetId]
      ),
      db.queryAll<{
        id: string;
        date: string;
        created_at: string;
        from_card_id: string | null;
        to_card_id: string | null;
        amount_ron: number;
        fee_ron: number;
      }>(
        "SELECT id, date, created_at, from_card_id, to_card_id, amount_ron, fee_ron FROM card_transfers WHERE budget_id = $1",
        [budgetId]
      ),
      db.queryAll<{
        id: string;
        date: string;
        created_at: string;
        from_source_type: string;
        from_card_id: string | null;
        from_currency: string;
        from_amount: number;
        from_amount_ron: number;
        to_source_type: string;
        to_card_id: string | null;
        to_currency: string;
        to_amount: number;
        to_amount_ron: number;
        fee_ron: number;
      }>(
        `SELECT id, date, created_at, from_source_type, from_card_id, from_currency, from_amount, from_amount_ron,
                to_source_type, to_card_id, to_currency, to_amount, to_amount_ron, fee_ron
         FROM currency_exchanges
         WHERE budget_id = $1`,
        [budgetId]
      ),
      db.queryAll<TimelineRowInput>(
        `SELECT t.id,
              t.budget_id,
              t.created_by_user_id,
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
              t.personal_loan_id,
              t.personal_loan_payment_id,
              pl.direction as personal_loan_direction,
              pl.person_name as personal_loan_person,
              t.notes,
              t.created_at,
              t.updated_at,
              0 as is_planned,
              t.is_unsettled as is_unsettled,
              t.billed_date as billed_date,
              li_paid.status as loan_installment_status,
              li_paid.scheduled_due_date as loan_scheduled_due_date,
              li_paid.installment_number as loan_installment_number,
              CASE
                WHEN t.loan_id IS NOT NULL THEN l_paid.can_be_postponed
                WHEN t.recurring_expense_id IS NOT NULL AND re_billed.type = 'expense' THEN re_billed.can_be_postponed
                ELSE CAST(NULL AS INTEGER)
              END as can_be_postponed,
              CASE
                WHEN t.loan_id IS NOT NULL THEN l_paid.max_postpone_days
                WHEN t.recurring_expense_id IS NOT NULL AND re_billed.type = 'expense' THEN re_billed.max_postpone_days
                ELSE CAST(NULL AS INTEGER)
              END as max_postpone_days,
              ro_billed.status as recurring_occurrence_status,
              re_billed.is_variable as recurring_is_variable,
              re_billed.expense_type as recurring_expense_type,
              re_billed.income_type as recurring_income_type,
              ro_billed.period_month as recurring_period_month,
              ro_billed.billed_date as recurring_billed_date,
              ro_billed.settled_date as recurring_settled_date,
              CASE WHEN ro_billed.id IS NOT NULL THEN 1 ELSE NULL END as recurring_is_settled,
              c.name as category_name,
              c.color as category_color,
              card.name as card_name,
              card.card_type as card_type,
              card.color as card_color,
              card.last4 as card_last4,
              (SELECT CAST(COUNT(*) AS INTEGER) FROM receipt_items ri WHERE ri.receipt_id = t.receipt_id) as receipt_item_count
       FROM transactions t
       LEFT JOIN loans l_paid ON l_paid.id = t.loan_id
       LEFT JOIN loan_installments li_paid ON li_paid.id = t.loan_installment_id
       LEFT JOIN recurring_occurrences ro_billed ON ro_billed.id = t.recurring_occurrence_id
       LEFT JOIN recurring_expenses re_billed ON re_billed.id = t.recurring_expense_id
       LEFT JOIN personal_loans pl ON pl.id = t.personal_loan_id
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN cards card ON card.id = t.card_id
       WHERE t.budget_id = $1`,
        [budgetId]
      ),
    ]);

    const cardTypeById = new Map(allCards.map((c) => [c.id, c.card_type]));
    const balanceEvents: TimelineBalanceEvent[] = [];

    for (const tr of transferRows) {
      const amount = Number(tr.amount_ron) || 0;
      const fee = Number(tr.fee_ron) || 0;
      const card_deltas: Array<{ card_id: string; delta_ron: number }> = [];
      let liquidDelta = 0;

      if (tr.from_card_id) {
        const outRon = round2(amount + fee);
        card_deltas.push({ card_id: tr.from_card_id, delta_ron: -outRon });
        if (cardTypeById.has(tr.from_card_id) && !isBenefitCardType(cardTypeById.get(tr.from_card_id))) {
          liquidDelta -= outRon;
        }
      }
      if (tr.to_card_id) {
        const inRon = round2(amount);
        card_deltas.push({ card_id: tr.to_card_id, delta_ron: inRon });
        if (cardTypeById.has(tr.to_card_id) && !isBenefitCardType(cardTypeById.get(tr.to_card_id))) {
          liquidDelta += inRon;
        }
      }

      balanceEvents.push({
        id: tr.id,
        date: tr.date,
        created_at: tr.created_at,
        liquid_delta_ron: round2(liquidDelta),
        card_deltas,
      });
    }

    for (const ex of exchangeRows) {
      const fromAmount = Number(ex.from_amount) || 0;
      const fromAmountRon = Number(ex.from_amount_ron) || 0;
      const toAmount = Number(ex.to_amount) || 0;
      const toAmountRon = Number(ex.to_amount_ron) || 0;
      const fee = Number(ex.fee_ron) || 0;
      const card_deltas: Array<{ card_id: string; delta_ron: number }> = [];
      let liquidDelta = 0;

      if (ex.from_source_type === "wallet") {
        const fromRate = fxLookup.lookupForDate(ex.from_currency).rateToRon;
        liquidDelta -= round2(fromAmount * fromRate) + fee;
      } else if (ex.from_source_type === "card" && ex.from_card_id) {
        const outRon = round2(fromAmountRon + fee);
        card_deltas.push({ card_id: ex.from_card_id, delta_ron: -outRon });
        if (cardTypeById.has(ex.from_card_id) && !isBenefitCardType(cardTypeById.get(ex.from_card_id))) {
          liquidDelta -= outRon;
        }
      }

      if (ex.to_source_type === "wallet") {
        const toRate = fxLookup.lookupForDate(ex.to_currency).rateToRon;
        liquidDelta += round2(toAmount * toRate);
      } else if (ex.to_source_type === "card" && ex.to_card_id) {
        const inRon = round2(toAmountRon);
        card_deltas.push({ card_id: ex.to_card_id, delta_ron: inRon });
        if (cardTypeById.has(ex.to_card_id) && !isBenefitCardType(cardTypeById.get(ex.to_card_id))) {
          liquidDelta += inRon;
        }
      }

      balanceEvents.push({
        id: ex.id,
        date: ex.date,
        created_at: ex.created_at,
        liquid_delta_ron: round2(liquidDelta),
        card_deltas,
      });
    }

    if (!includePlanned) {
      return {
        rows: applyDynamicSimulationToTimeline(
          realRows,
          walletSummary,
          fxLookup,
          allCards,
          balanceEvents
        ),
        fxLookup,
        walletSummary,
      };
    }

    const [loanFallbackCatId, recIncomeFallbackCatId, recExpenseFallbackCatId] = await Promise.all([
      resolveLoanCategoryId(budgetId, null),
      resolveCategoryBySlugOrId(budgetId, "cat_other_income"),
      resolveCategoryBySlugOrId(budgetId, "cat_other"),
    ]);

    const [loanRows, recurringRows, unsettledRecurringRows] = await Promise.all([
      db.queryAll<TimelineRowInput>(
        `SELECT ('plan_' || li.id) as id,
                'expense' as type,
                li.effective_due_date as date,
                (l.name || ' — Installment #' || CAST(li.installment_number AS TEXT)) as description,
                l.lender as merchant,
                COALESCE(l.default_category_id, CAST($2 AS TEXT)) as category_id,
                l.default_card_id as card_id,
                CAST(ROUND(CAST(li.principal_amount + li.interest_amount AS NUMERIC), 2) AS DOUBLE PRECISION) as original_amount,
                l.currency as original_currency,
                CAST(0 AS DOUBLE PRECISION) as amount_ron,
                CAST(1 AS DOUBLE PRECISION) as exchange_rate,
                'manual' as exchange_rate_source,
                CAST(NULL AS TEXT) as exchange_rate_date,
                CAST(0 AS DOUBLE PRECISION) as commission_ron,
                CAST(0 AS DOUBLE PRECISION) as total_ron,
                li.fee_amount as raw_fee_amount,
                'manual' as source,
                'unmatched' as reconciliation_status,
                CAST(NULL AS TEXT) as receipt_id,
                CAST(NULL AS TEXT) as bank_entry_id,
                l.id as loan_id,
                li.id as loan_installment_id,
                CAST(NULL AS TEXT) as loan_prepayment_id,
                CAST(NULL AS TEXT) as recurring_expense_id,
                CAST(NULL AS TEXT) as recurring_occurrence_id,
                CAST(NULL AS TEXT) as personal_loan_id,
                CAST(NULL AS TEXT) as personal_loan_payment_id,
                CAST(NULL AS TEXT) as personal_loan_direction,
                CAST(NULL AS TEXT) as personal_loan_person,
                li.notes as notes,
                li.created_at as created_at,
                li.updated_at as updated_at,
                1 as is_planned,
                0 as is_unsettled,
                CAST(NULL AS TEXT) as billed_date,
                li.status as loan_installment_status,
                li.scheduled_due_date as loan_scheduled_due_date,
                li.installment_number as loan_installment_number,
                l.can_be_postponed as can_be_postponed,
                l.max_postpone_days as max_postpone_days,
                CAST(NULL AS TEXT) as recurring_occurrence_status,
                CAST(NULL AS INTEGER) as recurring_is_variable,
                CAST(NULL AS TEXT) as recurring_expense_type,
                CAST(NULL AS TEXT) as recurring_income_type,
                CAST(NULL AS TEXT) as recurring_period_month,
                CAST(NULL AS TEXT) as recurring_billed_date,
                CAST(NULL AS TEXT) as recurring_settled_date,
                CAST(NULL AS INTEGER) as recurring_is_settled,
                c.name as category_name,
                c.color as category_color,
                card.name as card_name,
                card.card_type as card_type,
                card.color as card_color,
                card.last4 as card_last4,
                0 as receipt_item_count
         FROM loan_installments li
         JOIN loans l ON l.id = li.loan_id
         LEFT JOIN categories c ON c.id = COALESCE(l.default_category_id, CAST($2 AS TEXT))
         LEFT JOIN cards card ON card.id = l.default_card_id
         WHERE l.budget_id = $1
           AND li.status IN ('scheduled', 'delayed')
           AND (l.track_payments_from IS NULL OR li.effective_due_date >= l.track_payments_from)`,
        [budgetId, loanFallbackCatId]
      ),
      db.queryAll<TimelineRowInput>(
        `SELECT ('rec_' || ro.id) as id,
                re.type as type,
                ro.due_date as date,
                re.name as description,
                re.merchant as merchant,
                COALESCE(re.default_category_id, CASE WHEN re.type = 'income' THEN CAST($2 AS TEXT) ELSE CAST($3 AS TEXT) END) as category_id,
                re.default_card_id as card_id,
                CAST(ROUND(CAST(re.amount AS NUMERIC), 2) AS DOUBLE PRECISION) as original_amount,
                re.currency as original_currency,
                CAST(0 AS DOUBLE PRECISION) as amount_ron,
                CAST(1 AS DOUBLE PRECISION) as exchange_rate,
                'manual' as exchange_rate_source,
                CAST(NULL AS TEXT) as exchange_rate_date,
                CAST(0 AS DOUBLE PRECISION) as commission_ron,
                CAST(0 AS DOUBLE PRECISION) as total_ron,
                CAST(0 AS DOUBLE PRECISION) as raw_fee_amount,
                'manual' as source,
                'unmatched' as reconciliation_status,
                CAST(NULL AS TEXT) as receipt_id,
                CAST(NULL AS TEXT) as bank_entry_id,
                CAST(NULL AS TEXT) as loan_id,
                CAST(NULL AS TEXT) as loan_installment_id,
                CAST(NULL AS TEXT) as loan_prepayment_id,
                re.id as recurring_expense_id,
                ro.id as recurring_occurrence_id,
                CAST(NULL AS TEXT) as personal_loan_id,
                CAST(NULL AS TEXT) as personal_loan_payment_id,
                CAST(NULL AS TEXT) as personal_loan_direction,
                CAST(NULL AS TEXT) as personal_loan_person,
                ro.notes as notes,
                ro.created_at as created_at,
                ro.updated_at as updated_at,
                1 as is_planned,
                0 as is_unsettled,
                CAST(NULL AS TEXT) as billed_date,
                CAST(NULL AS TEXT) as loan_installment_status,
                CAST(NULL AS TEXT) as loan_scheduled_due_date,
                CAST(NULL AS INTEGER) as loan_installment_number,
                CASE WHEN re.type = 'expense' THEN re.can_be_postponed ELSE 0 END as can_be_postponed,
                CASE WHEN re.type = 'expense' THEN re.max_postpone_days ELSE CAST(NULL AS INTEGER) END as max_postpone_days,
                ro.status as recurring_occurrence_status,
                re.is_variable as recurring_is_variable,
                re.expense_type as recurring_expense_type,
                re.income_type as recurring_income_type,
                ro.period_month as recurring_period_month,
                CAST(NULL AS TEXT) as recurring_billed_date,
                CAST(NULL AS TEXT) as recurring_settled_date,
                CAST(NULL AS INTEGER) as recurring_is_settled,
                c.name as category_name,
                c.color as category_color,
                card.name as card_name,
                card.card_type as card_type,
                card.color as card_color,
                card.last4 as card_last4,
                0 as receipt_item_count
         FROM recurring_occurrences ro
         JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
         LEFT JOIN categories c ON c.id = COALESCE(re.default_category_id, CASE WHEN re.type = 'income' THEN CAST($2 AS TEXT) ELSE CAST($3 AS TEXT) END)
         LEFT JOIN cards card ON card.id = re.default_card_id
         WHERE re.budget_id = $1 AND ro.status = 'simulated' AND re.is_active = 1`,
        [budgetId, recIncomeFallbackCatId, recExpenseFallbackCatId]
      ),
      db.queryAll<TimelineRowInput>(
        `SELECT ('unsettled_' || ro.id) as id,
                re.type as type,
                COALESCE(ro.billed_date, ro.due_date) as date,
                re.name as description,
                re.merchant as merchant,
                COALESCE(ro.billed_category_id, re.default_category_id, CASE WHEN re.type = 'income' THEN CAST($2 AS TEXT) ELSE CAST($3 AS TEXT) END) as category_id,
                ro.billed_card_id as card_id,
                CAST(ROUND(CAST(COALESCE(ro.billed_amount, re.amount) AS NUMERIC), 2) AS DOUBLE PRECISION) as original_amount,
                re.currency as original_currency,
                CAST(0 AS DOUBLE PRECISION) as amount_ron,
                CAST(1 AS DOUBLE PRECISION) as exchange_rate,
                'manual' as exchange_rate_source,
                CAST(NULL AS TEXT) as exchange_rate_date,
                CAST(ROUND(CAST(COALESCE(ro.billed_commission_ron, 0) AS NUMERIC), 2) AS DOUBLE PRECISION) as commission_ron,
                CAST(0 AS DOUBLE PRECISION) as total_ron,
                CAST(0 AS DOUBLE PRECISION) as raw_fee_amount,
                'manual' as source,
                'unmatched' as reconciliation_status,
                CAST(NULL AS TEXT) as receipt_id,
                CAST(NULL AS TEXT) as bank_entry_id,
                CAST(NULL AS TEXT) as loan_id,
                CAST(NULL AS TEXT) as loan_installment_id,
                CAST(NULL AS TEXT) as loan_prepayment_id,
                re.id as recurring_expense_id,
                ro.id as recurring_occurrence_id,
                CAST(NULL AS TEXT) as personal_loan_id,
                CAST(NULL AS TEXT) as personal_loan_payment_id,
                CAST(NULL AS TEXT) as personal_loan_direction,
                CAST(NULL AS TEXT) as personal_loan_person,
                ro.notes as notes,
                ro.created_at as created_at,
                ro.updated_at as updated_at,
                0 as is_planned,
                1 as is_unsettled,
                CAST(NULL AS TEXT) as billed_date,
                CAST(NULL AS TEXT) as loan_installment_status,
                CAST(NULL AS TEXT) as loan_scheduled_due_date,
                CAST(NULL AS INTEGER) as loan_installment_number,
                CASE WHEN re.type = 'expense' THEN re.can_be_postponed ELSE 0 END as can_be_postponed,
                CASE WHEN re.type = 'expense' THEN re.max_postpone_days ELSE CAST(NULL AS INTEGER) END as max_postpone_days,
                ro.status as recurring_occurrence_status,
                re.is_variable as recurring_is_variable,
                re.expense_type as recurring_expense_type,
                re.income_type as recurring_income_type,
                ro.period_month as recurring_period_month,
                ro.billed_date as recurring_billed_date,
                ro.settled_date as recurring_settled_date,
                0 as recurring_is_settled,
                c.name as category_name,
                c.color as category_color,
                card.name as card_name,
                card.card_type as card_type,
                card.color as card_color,
                card.last4 as card_last4,
                0 as receipt_item_count
         FROM recurring_occurrences ro
         JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
         LEFT JOIN categories c ON c.id = COALESCE(ro.billed_category_id, re.default_category_id, CASE WHEN re.type = 'income' THEN CAST($2 AS TEXT) ELSE CAST($3 AS TEXT) END)
         LEFT JOIN cards card ON card.id = ro.billed_card_id
         WHERE re.budget_id = $1 AND ro.status = 'billed' AND ro.transaction_id IS NULL`,
        [budgetId, recIncomeFallbackCatId, recExpenseFallbackCatId]
      ),
    ]);

    const rows = applyDynamicSimulationToTimeline(
      [...realRows, ...loanRows, ...recurringRows, ...unsettledRecurringRows],
      walletSummary,
      fxLookup,
      allCards,
      balanceEvents
    );
    return { rows, fxLookup, walletSummary };
  }

  function formatOccurrenceWithRule(
    occ: RecurringOccurrenceRow,
    rule: RecurringExpenseRow,
    fxLookup: FxRateLookup,
    simulatedMap: Map<string, DynamicTimelineRow>,
    unsettledMap: Map<string, DynamicTimelineRow>,
    billedTxMap: Map<string, { amount_ron: number; exchange_rate: number; exchange_rate_date: string | null; exchange_rate_source: string }>
  ) {
    const isSettled = occ.status === "billed" && Boolean(occ.transaction_id);
    const baseExtra = {
      is_settled: isSettled,
      settled_date: occ.settled_date ?? null,
      billed_card_id: occ.billed_card_id ?? null,
      billed_category_id: occ.billed_category_id ?? null,
      billed_commission_ron: round2(Number(occ.billed_commission_ron) || 0),
    };

    const sim = simulatedMap.get(occ.id);
    if (occ.status === "simulated" && sim) {
      return {
        ...occ,
        ...baseExtra,
        effective_amount: sim.original_amount,
        effective_date: sim.date,
        currency: rule.currency,
        fx_rate_to_ron: sim.exchange_rate,
        fx_rate_date: sim.exchange_rate_date,
        fx_rate_source: sim.exchange_rate_source,
        amount_ron: sim.amount_ron,
        wallet_coverage_status: sim.wallet_coverage_status,
        wallet_covered_amount: sim.wallet_covered_amount,
        wallet_uncovered_amount: sim.wallet_uncovered_amount,
      };
    }

    if (occ.status === "billed" && !occ.transaction_id) {
      const unsettled = unsettledMap.get(occ.id);
      const effectiveAmount =
        occ.billed_amount !== null ? round2(Number(occ.billed_amount)) : round2(Number(rule.amount));
      const effectiveDate = occ.billed_date ?? occ.due_date;
      const rateInfo = fxLookup.lookupForDate(rule.currency, effectiveDate);
      const fxRateToRon = unsettled ? Number(unsettled.exchange_rate) : rateInfo.rateToRon;
      const amountRon = unsettled
        ? round2(Number(unsettled.amount_ron))
        : round2(effectiveAmount * fxRateToRon);
      return {
        ...occ,
        ...baseExtra,
        effective_amount: effectiveAmount,
        effective_date: effectiveDate,
        currency: rule.currency,
        fx_rate_to_ron: fxRateToRon,
        fx_rate_date: unsettled ? unsettled.exchange_rate_date : rateInfo.rateDate,
        fx_rate_source: unsettled ? unsettled.exchange_rate_source : rateInfo.source,
        amount_ron: amountRon,
        wallet_coverage_status: null,
        wallet_covered_amount: null,
        wallet_uncovered_amount: null,
      };
    }

    const effectiveAmount =
      occ.status === "billed" && occ.billed_amount !== null
        ? round2(Number(occ.billed_amount))
        : round2(Number(rule.amount));
    const effectiveDate =
      occ.status === "billed"
        ? (occ.settled_date ?? occ.billed_date ?? occ.due_date)
        : occ.due_date;
    const billedTx = occ.transaction_id ? billedTxMap.get(occ.transaction_id) : undefined;
    const rateInfo = fxLookup.lookupForDate(rule.currency, effectiveDate);
    const fxRateToRon = billedTx ? Number(billedTx.exchange_rate) : rateInfo.rateToRon;
    const amountRon = billedTx ? round2(Number(billedTx.amount_ron)) : round2(effectiveAmount * fxRateToRon);
    return {
      ...occ,
      ...baseExtra,
      effective_amount: effectiveAmount,
      effective_date: effectiveDate,
      currency: rule.currency,
      fx_rate_to_ron: fxRateToRon,
      fx_rate_date: billedTx ? billedTx.exchange_rate_date : rateInfo.rateDate,
      fx_rate_source: billedTx ? billedTx.exchange_rate_source : rateInfo.source,
      amount_ron: amountRon,
      wallet_coverage_status: null,
      wallet_covered_amount: null,
      wallet_uncovered_amount: null,
    };
  }

  async function buildRecurringSummary(
    rule: RecurringExpenseRow & {
      default_card_name?: string | null;
      default_card_color?: string | null;
      default_category_name?: string | null;
      default_category_color?: string | null;
    },
    targetMonth: string,
    fxLookup: FxRateLookup,
    simulatedMap: Map<string, DynamicTimelineRow>,
    unsettledMap: Map<string, DynamicTimelineRow>,
    billedTxMap: Map<string, { amount_ron: number; exchange_rate: number; exchange_rate_date: string | null; exchange_rate_source: string }>
  ) {
    const occurrences = await db.queryAll<RecurringOccurrenceRow>(
      "SELECT * FROM recurring_occurrences WHERE recurring_expense_id = $1 ORDER BY period_month ASC",
      [rule.id]
    );
    const fxRateToRon = fxLookup.lookupForDate(rule.currency).rateToRon;

    const enrichedOccurrences = occurrences.map((occ) =>
      formatOccurrenceWithRule(occ, rule, fxLookup, simulatedMap, unsettledMap, billedTxMap)
    );
    const billedCount = enrichedOccurrences.filter((o) => o.status === "billed").length;
    const settledCount = enrichedOccurrences.filter((o) => o.status === "billed" && o.is_settled).length;
    const unsettledCount = enrichedOccurrences.filter((o) => o.status === "billed" && !o.is_settled).length;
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
      type: rule.type === "income" ? "income" : "expense",
      income_type: rule.income_type || "salary",
      is_variable: Boolean(rule.is_variable),
      is_active: Boolean(rule.is_active),
      can_be_postponed: rule.type === "income" ? false : Boolean(rule.can_be_postponed),
      max_postpone_days:
        rule.type === "income" ||
        !rule.can_be_postponed ||
        rule.max_postpone_days === null ||
        rule.max_postpone_days === undefined
          ? null
          : Number(rule.max_postpone_days),
      amount,
      fx_rate_to_ron: fxRateToRon,
      amount_ron: amountRon,
      monthly_equivalent_ron: monthlyEquivalentRon,
      billed_count: billedCount,
      settled_count: settledCount,
      unsettled_count: unsettledCount,
      simulated_count: simulatedCount,
      skipped_count: skippedCount,
      current_month_occurrence: currentMonthOccurrence,
      next_occurrence: nextOccurrence,
    };
  }

  async function buildRecurringSimulationContext(budgetId: string) {
    const { rows, fxLookup } = await loadDynamicTimeline(budgetId, true);
    const simulatedMap = new Map<string, DynamicTimelineRow>();
    const unsettledMap = new Map<string, DynamicTimelineRow>();
    const billedTxMap = new Map<
      string,
      {
        amount_ron: number;
        exchange_rate: number;
        exchange_rate_date: string | null;
        exchange_rate_source: string;
      }
    >();
    for (const r of rows) {
      if (r.is_planned && r.recurring_occurrence_id) {
        simulatedMap.set(r.recurring_occurrence_id, r);
      } else if (r.is_unsettled && r.recurring_occurrence_id) {
        unsettledMap.set(r.recurring_occurrence_id, r);
      } else if (!r.is_planned && !r.is_unsettled && r.recurring_occurrence_id) {
        billedTxMap.set(r.id, {
          amount_ron: r.amount_ron,
          exchange_rate: r.exchange_rate,
          exchange_rate_date: r.exchange_rate_date,
          exchange_rate_source: r.exchange_rate_source,
        });
      }
    }
    return { fxLookup, simulatedMap, unsettledMap, billedTxMap };
  }

  async function listRecurringEnriched(
    budgetId: string,
    targetMonth: string,
    flowTypeFilter?: RecurringFlowType
  ) {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const defaultHorizon = addMonthsYm(currentMonth, 6);
    const horizon = targetMonth > defaultHorizon ? targetMonth : defaultHorizon;
    await ensureRecurringOccurrencesUpTo(budgetId, horizon);

    const whereClause = flowTypeFilter
      ? "WHERE re.budget_id = $1 AND re.type = $2"
      : "WHERE re.budget_id = $1";
    const queryParams = flowTypeFilter ? [budgetId, flowTypeFilter] : [budgetId];

    const [rules, ctx] = await Promise.all([
      db.queryAll<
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
         ${whereClause}
         ORDER BY re.is_active DESC, re.billing_day ASC, re.name ASC`,
        queryParams
      ),
      buildRecurringSimulationContext(budgetId),
    ]);

    return Promise.all(
      rules.map((r) =>
        buildRecurringSummary(
          r,
          targetMonth,
          ctx.fxLookup,
          ctx.simulatedMap,
          ctx.unsettledMap,
          ctx.billedTxMap
        )
      )
    );
  }

  async function getRecurringDetail(id: string, budgetId: string, targetMonth?: string) {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const effectiveTarget = targetMonth && parseYearMonth(targetMonth) ? targetMonth : currentMonth;
    const defaultHorizon = addMonthsYm(currentMonth, 12);
    const horizon = effectiveTarget > defaultHorizon ? effectiveTarget : defaultHorizon;
    await ensureRecurringOccurrencesUpTo(budgetId, horizon, id);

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
       WHERE re.id = $1 AND re.budget_id = $2`,
      [id, budgetId]
    );
    if (!ruleRow) return null;

    const [ctx, rawOccurrences] = await Promise.all([
      buildRecurringSimulationContext(budgetId),
      db.queryAll<RecurringOccurrenceRow>(
        "SELECT * FROM recurring_occurrences WHERE recurring_expense_id = $1 ORDER BY period_month DESC",
        [id]
      ),
    ]);

    const recurring = await buildRecurringSummary(
      ruleRow,
      effectiveTarget,
      ctx.fxLookup,
      ctx.simulatedMap,
      ctx.unsettledMap,
      ctx.billedTxMap
    );

    const occurrences = rawOccurrences.map((occ) =>
      formatOccurrenceWithRule(
        occ,
        ruleRow,
        ctx.fxLookup,
        ctx.simulatedMap,
        ctx.unsettledMap,
        ctx.billedTxMap
      )
    );

    return { recurring, occurrences };
  }

  async function processBankStatementImport(params: {
    budgetId: string;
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
        id, budget_id, filename, bank_name, row_count, imported_at,
        card_id, stored_filename, mime_type, file_size
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        importId,
        params.budgetId,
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
          id, budget_id, import_id, booking_date, description, direction, settled_ron,
          original_amount, original_currency, fee_ron, is_fee_entry,
          entry_hash, status, matched_transaction_id, raw_json, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'unmatched', NULL, $13, $14)
        ON CONFLICT (budget_id, entry_hash) DO NOTHING
        RETURNING id`,
        [
          newId("be"),
          params.budgetId,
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

  const app = new Elysia()
    .use(cors({ credentials: true, origin: true }))
    .get("/api/health", () => ({ ok: true, timestamp: new Date().toISOString() }))
    .use(createAuthRoutes(db));

  const protectedApi = new Elysia()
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
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
        if (!isValidCsrfOrigin(request)) {
          set.status = 403;
          return { error: "Invalid request origin" };
        }
        const pathname = new URL(request.url).pathname;
        if (
          pathname === "/api/settings" ||
          pathname === "/api/settings/ai-models" ||
          pathname === "/api/settings/ai-usage"
        ) {
          if (!auth.user.isAdmin) {
            set.status = 403;
            return { error: "Admin access required" };
          }
        } else if (!canWriteBudget(auth.activeBudget.role)) {
          set.status = 403;
          return { error: "Read-only access: editor or owner role required" };
        }
      }
    })

    // ---------------- Categories ----------------
    .get("/api/categories", async ({ auth }) => {
      return db.queryAll(
        "SELECT * FROM categories WHERE budget_id = $1 ORDER BY type ASC, name ASC",
        [auth!.activeBudget.id]
      );
    })
    .post(
      "/api/categories",
      async ({ auth, body }) => {
        const budgetId = auth!.activeBudget.id;
        const id = newId("cat");
        const now = new Date().toISOString();
        await db.execute(
          "INSERT INTO categories (id, budget_id, slug, name, type, color, monthly_limit_ron, created_at) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7)",
          [id, budgetId, body.name.trim(), body.type, body.color, body.monthlyLimitRon ?? 0, now]
        );
        return db.queryOne("SELECT * FROM categories WHERE id = $1 AND budget_id = $2", [
          id,
          budgetId,
        ]);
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
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<{
          id: string;
          name: string;
          color: string;
          monthly_limit_ron: number;
        }>(
          "SELECT id, name, color, monthly_limit_ron FROM categories WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Category not found" };
        }
        await db.execute(
          "UPDATE categories SET name = $1, color = $2, monthly_limit_ron = $3 WHERE id = $4 AND budget_id = $5",
          [
            body.name?.trim() ?? existing.name,
            body.color ?? existing.color,
            body.monthlyLimitRon ?? existing.monthly_limit_ron,
            params.id,
            budgetId,
          ]
        );
        return db.queryOne("SELECT * FROM categories WHERE id = $1 AND budget_id = $2", [
          params.id,
          budgetId,
        ]);
      },
      {
        body: t.Object({
          name: t.Optional(t.String({ minLength: 1 })),
          color: t.Optional(t.String({ minLength: 3 })),
          monthlyLimitRon: t.Optional(t.Number({ minimum: 0 })),
        }),
      }
    )
    .delete("/api/categories/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM categories WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Category not found" };
      }
      await db.execute("DELETE FROM categories WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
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
      const hasGeminiKey = Boolean(map.gemini_api_key || process.env.GEMINI_API_KEY);
      const hasOpenaiKey = Boolean(map.openai_api_key || process.env.OPENAI_API_KEY);
      const selfHostedBaseUrl =
        map.self_hosted_base_url || process.env.SELF_HOSTED_BASE_URL || "";
      const selfHostedModel =
        map.self_hosted_model || process.env.SELF_HOSTED_MODEL || "";
      const hasSelfHostedKey = Boolean(
        map.self_hosted_api_key || process.env.SELF_HOSTED_API_KEY
      );
      const hasSelfHostedConfig = Boolean(selfHostedBaseUrl && selfHostedModel);
      return {
        aiConfigured: hasGeminiKey || hasOpenaiKey || hasSelfHostedConfig,
        aiProvider:
          map.ai_provider ||
          (hasGeminiKey
            ? "gemini"
            : hasOpenaiKey
              ? "openai"
              : hasSelfHostedConfig
                ? "self_hosted"
                : "gemini"),
        hasGeminiKey,
        hasOpenaiKey,
        hasSelfHostedKey,
        hasSelfHostedConfig,
        geminiModel: map.gemini_model || process.env.GEMINI_MODEL || "gemini-2.5-flash",
        openaiModel: map.openai_model || process.env.OPENAI_MODEL || "gpt-4o-mini",
        openaiBaseUrl:
          map.openai_base_url || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
        selfHostedBaseUrl,
        selfHostedModel,
      };
    })
    .put(
      "/api/settings",
      async ({ body }) => {
        const now = new Date().toISOString();
        const keyFields = new Set(["gemini_api_key", "openai_api_key", "self_hosted_api_key"]);
        const fields: Array<[string, string | undefined]> = [
          ["ai_provider", body.aiProvider],
          ["gemini_api_key", body.geminiApiKey],
          ["gemini_model", body.geminiModel],
          ["openai_api_key", body.openaiApiKey],
          ["openai_model", body.openaiModel],
          ["openai_base_url", body.openaiBaseUrl],
          ["self_hosted_base_url", body.selfHostedBaseUrl],
          ["self_hosted_api_key", body.selfHostedApiKey],
          ["self_hosted_model", body.selfHostedModel],
        ];
        for (const [key, val] of fields) {
          if (val !== undefined) {
            const trimmed = val.trim();
            if (keyFields.has(key) && trimmed.length === 0) continue;
            await db.execute(
              `INSERT INTO settings (key, value, updated_at)
               VALUES ($1, $2, $3)
               ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
              [key, trimmed, now]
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
          selfHostedBaseUrl: t.Optional(t.String()),
          selfHostedApiKey: t.Optional(t.String()),
          selfHostedModel: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/settings/ai-models",
      async ({ body }) => {
        return fetchProviderModels(db, {
          provider: body.provider,
          apiKey: body.apiKey,
          baseUrl: body.baseUrl,
        });
      },
      {
        body: t.Object({
          provider: t.Union([t.Literal("gemini"), t.Literal("openai"), t.Literal("self_hosted")]),
          apiKey: t.Optional(t.String()),
          baseUrl: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/settings/ai-usage",
      async ({ body }) => {
        return getAiUsageSummary(db, {
          provider: body.provider,
          apiKey: body.apiKey,
          baseUrl: body.baseUrl,
        });
      },
      {
        body: t.Object({
          provider: t.Union([t.Literal("gemini"), t.Literal("openai"), t.Literal("self_hosted")]),
          apiKey: t.Optional(t.String()),
          baseUrl: t.Optional(t.String()),
        }),
      }
    )

    // ---------------- Cards & Transfers ----------------
    .get("/api/cards", async ({ auth }) => {
      return db.queryAll(
        `${CARDS_ENRICHED_SELECT}
         WHERE c.budget_id = $1
         ORDER BY CASE c.card_type
           WHEN 'debit' THEN 1
           WHEN 'credit' THEN 2
           WHEN 'meal_ticket' THEN 3
           WHEN 'vacation' THEN 4
           ELSE 5
         END, c.name ASC`,
        [auth!.activeBudget.id]
      );
    })
    .post(
      "/api/cards",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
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
          body.cardType === "credit" &&
          body.creditLimitRon !== undefined &&
          body.creditLimitRon !== null
            ? round2(body.creditLimitRon)
            : null;
        const defaultCardColor: Record<CardType, string> = {
          debit: "#6366f1",
          credit: "#ec4899",
          meal_ticket: "#f59e0b",
          vacation: "#0ea5e9",
        };
        const color = (body.color ?? defaultCardColor[body.cardType]).trim();

        await db.execute(
          `INSERT INTO cards (
            id, budget_id, owner_user_id, name, card_type, bank_name, last4, currency,
            initial_balance_ron, credit_limit_ron, color, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            id,
            budgetId,
            auth!.user.id,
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

        return getCardById(id, budgetId);
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1 }),
          cardType: t.Union([
            t.Literal("debit"),
            t.Literal("credit"),
            t.Literal("meal_ticket"),
            t.Literal("vacation"),
          ]),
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
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<{
          id: string;
          name: string;
          card_type: CardType;
          bank_name: string;
          last4: string;
          currency: string;
          initial_balance_ron: number;
          credit_limit_ron: number | null;
          color: string;
        }>("SELECT * FROM cards WHERE id = $1 AND budget_id = $2", [params.id, budgetId]);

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
          nextType !== "credit"
            ? null
            : body.creditLimitRon !== undefined
              ? body.creditLimitRon === null
                ? null
                : round2(body.creditLimitRon)
              : existing.credit_limit_ron;
        const nextColor = body.color?.trim() ?? existing.color;

        await db.execute(
          `UPDATE cards SET
            name = $1, card_type = $2, bank_name = $3, last4 = $4, currency = $5,
            initial_balance_ron = $6, credit_limit_ron = $7, color = $8, updated_at = $9
           WHERE id = $10 AND budget_id = $11`,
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
            budgetId,
          ]
        );

        return getCardById(params.id, budgetId);
      },
      {
        body: t.Object({
          name: t.Optional(t.String({ minLength: 1 })),
          cardType: t.Optional(
            t.Union([
              t.Literal("debit"),
              t.Literal("credit"),
              t.Literal("meal_ticket"),
              t.Literal("vacation"),
            ])
          ),
          bankName: t.Optional(t.String()),
          last4: t.Optional(t.String()),
          currency: t.Optional(t.String()),
          initialBalanceRon: t.Optional(t.Number()),
          creditLimitRon: t.Optional(t.Nullable(t.Number({ minimum: 0 }))),
          color: t.Optional(t.String({ minLength: 3 })),
        }),
      }
    )
    .delete("/api/cards/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM cards WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Card not found" };
      }
      await db.execute("DELETE FROM cards WHERE id = $1 AND budget_id = $2", [params.id, budgetId]);
      return { deleted: true };
    })
    .get("/api/card-transfers", async ({ auth, query }) => {
      const budgetId = auth!.activeBudget.id;
      const clauses: string[] = ["ct.budget_id = $1"];
      const params: string[] = [budgetId];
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
      const where = `WHERE ${clauses.join(" AND ")}`;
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
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        if (body.fromCardId === body.toCardId) {
          set.status = 400;
          return { error: "Source and destination cards must be different" };
        }

        const fromCard = await db.queryOne<{ id: string; name: string }>(
          "SELECT id, name FROM cards WHERE id = $1 AND budget_id = $2",
          [body.fromCardId, budgetId]
        );
        if (!fromCard) {
          set.status = 404;
          return { error: "Source card not found" };
        }

        const toCard = await db.queryOne<{ id: string; name: string }>(
          "SELECT id, name FROM cards WHERE id = $1 AND budget_id = $2",
          [body.toCardId, budgetId]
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
            id, budget_id, from_card_id, to_card_id, from_card_name, to_card_name,
            date, amount_ron, fee_ron, description, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            id,
            budgetId,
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
          transfer: await getTransferById(id, budgetId),
          fromCard: await getCardById(fromCard.id, budgetId),
          toCard: await getCardById(toCard.id, budgetId),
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
    .delete("/api/card-transfers/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM card_transfers WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Transfer not found" };
      }
      await db.execute("DELETE FROM card_transfers WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
      return { deleted: true };
    })

    // ---------------- Cash Wallet & Currency Exchanges ----------------
    .get("/api/wallet", async ({ auth }) => {
      return getWalletSummary(db, auth!.activeBudget.id);
    })
    .put(
      "/api/wallet/balances/:currency",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const currency = params.currency.trim().toUpperCase();
        if (!currency || currency.length > 10) {
          set.status = 400;
          return { error: "Invalid currency code" };
        }
        const now = new Date().toISOString();
        const initialBalance = round2(body.initialBalance);
        const notes = (body.notes ?? "").trim();

        await db.execute(
          `INSERT INTO wallet_balances (budget_id, currency, initial_balance, notes, updated_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (budget_id, currency) DO UPDATE SET
             initial_balance = excluded.initial_balance,
             notes = excluded.notes,
             updated_at = excluded.updated_at`,
          [budgetId, currency, initialBalance, notes, now]
        );

        return getWalletSummary(db, budgetId);
      },
      {
        body: t.Object({
          initialBalance: t.Number(),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/wallet/balances/:currency", async ({ auth, params }) => {
      const budgetId = auth!.activeBudget.id;
      const currency = params.currency.trim().toUpperCase();
      await db.execute("DELETE FROM wallet_balances WHERE budget_id = $1 AND currency = $2", [
        budgetId,
        currency,
      ]);
      return getWalletSummary(db, budgetId);
    })
    .get("/api/exchanges", async ({ auth, query }) => {
      const budgetId = auth!.activeBudget.id;
      const clauses: string[] = ["ce.budget_id = $1"];
      const params: string[] = [budgetId];
      if (query.currency) {
        const cur = query.currency.trim().toUpperCase();
        params.push(cur);
        const p1 = `$${params.length}`;
        params.push(cur);
        const p2 = `$${params.length}`;
        clauses.push(`(ce.from_currency = ${p1} OR ce.to_currency = ${p2})`);
      }
      if (query.month) {
        params.push(`${query.month}%`);
        clauses.push(`ce.date LIKE $${params.length}`);
      }
      if (query.cardId) {
        params.push(query.cardId);
        const p1 = `$${params.length}`;
        params.push(query.cardId);
        const p2 = `$${params.length}`;
        clauses.push(`(ce.from_card_id = ${p1} OR ce.to_card_id = ${p2})`);
      }
      const where = `WHERE ${clauses.join(" AND ")}`;
      return db.queryAll(
        `SELECT ce.*,
                COALESCE(fc.name, ce.from_card_name) as from_card_name,
                fc.card_type as from_card_type,
                fc.color as from_card_color,
                COALESCE(tc.name, ce.to_card_name) as to_card_name,
                tc.card_type as to_card_type,
                tc.color as to_card_color
         FROM currency_exchanges ce
         LEFT JOIN cards fc ON fc.id = ce.from_card_id
         LEFT JOIN cards tc ON tc.id = ce.to_card_id
         ${where}
         ORDER BY ce.date DESC, ce.created_at DESC, ce.id DESC`,
        params
      );
    })
    .post(
      "/api/exchanges",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        let fromCardId: string | null = null;
        let fromCardName = "";
        let fromCurrency = (body.fromCurrency ?? "RON").trim().toUpperCase() || "RON";

        if (body.fromSourceType === "card") {
          fromCardId = normalizeCardId(body.fromCardId);
          if (!fromCardId) {
            set.status = 400;
            return { error: "Source card is required" };
          }
          const card = await db.queryOne<{ id: string; name: string; currency: string }>(
            "SELECT id, name, currency FROM cards WHERE id = $1 AND budget_id = $2",
            [fromCardId, budgetId]
          );
          if (!card) {
            set.status = 404;
            return { error: "Source card not found" };
          }
          fromCardName = card.name;
          if (!body.fromCurrency) {
            fromCurrency = (card.currency || "RON").trim().toUpperCase();
          }
        }

        let toCardId: string | null = null;
        let toCardName = "";
        let toCurrency = (body.toCurrency ?? "RON").trim().toUpperCase() || "RON";

        if (body.toSourceType === "card") {
          toCardId = normalizeCardId(body.toCardId);
          if (!toCardId) {
            set.status = 400;
            return { error: "Destination card is required" };
          }
          const card = await db.queryOne<{ id: string; name: string; currency: string }>(
            "SELECT id, name, currency FROM cards WHERE id = $1 AND budget_id = $2",
            [toCardId, budgetId]
          );
          if (!card) {
            set.status = 404;
            return { error: "Destination card not found" };
          }
          toCardName = card.name;
          if (!body.toCurrency) {
            toCurrency = (card.currency || "RON").trim().toUpperCase();
          }
        }

        if (
          body.fromSourceType === "wallet" &&
          body.toSourceType === "wallet" &&
          fromCurrency === toCurrency
        ) {
          set.status = 400;
          return { error: "Source and destination currencies must be different for wallet exchanges" };
        }
        if (
          body.fromSourceType === "card" &&
          body.toSourceType === "card" &&
          fromCardId === toCardId &&
          fromCurrency === toCurrency
        ) {
          set.status = 400;
          return { error: "Source and destination must be different" };
        }

        const fromAmount = round2(body.fromAmount);
        const toAmount = round2(body.toAmount);
        const feeRon = round2(body.feeRon ?? 0);
        const date = body.date.trim();

        const fromAmountRon =
          fromCurrency === "RON"
            ? fromAmount
            : round2(fromAmount * (await getRateToRon(db, fromCurrency, date)));

        const toAmountRon =
          toCurrency === "RON"
            ? toAmount
            : fromCurrency === "RON"
              ? fromAmountRon
              : round2(toAmount * (await getRateToRon(db, toCurrency, date)));

        const exchangeRate = round6(toAmount / fromAmount);

        const fromLabel =
          body.fromSourceType === "wallet" ? `${fromCurrency} Wallet` : fromCardName;
        const toLabel =
          body.toSourceType === "wallet" ? `${toCurrency} Wallet` : toCardName;
        const defaultDesc =
          fromCurrency === toCurrency
            ? `Move ${fromAmount.toFixed(2)} ${fromCurrency}: ${fromLabel} -> ${toLabel}`
            : `Exchange ${fromAmount.toFixed(2)} ${fromCurrency} -> ${toAmount.toFixed(2)} ${toCurrency}`;
        const description = (body.description ?? "").trim() || defaultDesc;

        const id = newId("ex");
        const now = new Date().toISOString();

        await db.execute(
          `INSERT INTO currency_exchanges (
            id, budget_id, date, from_source_type, from_card_id, from_card_name, from_currency,
            from_amount, from_amount_ron, to_source_type, to_card_id, to_card_name,
            to_currency, to_amount, to_amount_ron, exchange_rate, fee_ron,
            description, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
          [
            id,
            budgetId,
            date,
            body.fromSourceType,
            fromCardId,
            fromCardName,
            fromCurrency,
            fromAmount,
            fromAmountRon,
            body.toSourceType,
            toCardId,
            toCardName,
            toCurrency,
            toAmount,
            toAmountRon,
            exchangeRate,
            feeRon,
            description,
            (body.notes ?? "").trim(),
            now,
          ]
        );

        const exchange = await db.queryOne(
          `SELECT ce.*,
                  COALESCE(fc.name, ce.from_card_name) as from_card_name,
                  fc.card_type as from_card_type,
                  fc.color as from_card_color,
                  COALESCE(tc.name, ce.to_card_name) as to_card_name,
                  tc.card_type as to_card_type,
                  tc.color as to_card_color
           FROM currency_exchanges ce
           LEFT JOIN cards fc ON fc.id = ce.from_card_id
           LEFT JOIN cards tc ON tc.id = ce.to_card_id
           WHERE ce.id = $1 AND ce.budget_id = $2`,
          [id, budgetId]
        );

        return {
          exchange,
          wallet: await getWalletSummary(db, budgetId),
        };
      },
      {
        body: t.Object({
          date: t.String({ minLength: 8 }),
          fromSourceType: t.Union([t.Literal("wallet"), t.Literal("card")]),
          fromCardId: t.Optional(t.Nullable(t.String())),
          fromCurrency: t.Optional(t.String()),
          fromAmount: t.Number({ minimum: 0.01 }),
          toSourceType: t.Union([t.Literal("wallet"), t.Literal("card")]),
          toCardId: t.Optional(t.Nullable(t.String())),
          toCurrency: t.Optional(t.String()),
          toAmount: t.Number({ minimum: 0.01 }),
          feeRon: t.Optional(t.Number({ minimum: 0 })),
          description: t.Optional(t.String()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/exchanges/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM currency_exchanges WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Exchange not found" };
      }
      await db.execute("DELETE FROM currency_exchanges WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
      return { deleted: true };
    })
    .post(
      "/api/wallet-assistant",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const message = body.message.trim();
        if (!message) {
          set.status = 400;
          return { error: "Message cannot be empty" };
        }
        const today =
          body.today && /^\d{4}-\d{2}-\d{2}$/.test(body.today.trim())
            ? body.today.trim()
            : new Date().toISOString().slice(0, 10);

        const fxLookup = await buildFxRateLookup(db);
        const [cards, wallet, recentTransfers, recentExchanges, fxRates] = await Promise.all([
          db.queryAll<WalletAssistantCardRecord>(
            `${CARDS_ENRICHED_SELECT}
             WHERE c.budget_id = $1
             ORDER BY CASE c.card_type
               WHEN 'debit' THEN 1
               WHEN 'credit' THEN 2
               WHEN 'meal_ticket' THEN 3
               WHEN 'vacation' THEN 4
               ELSE 5
             END, c.name ASC`,
            [budgetId]
          ),
          getWalletSummary(db, budgetId, fxLookup),
          db.queryAll<WalletAssistantTransferRecord>(
            `SELECT ct.id, ct.date, ct.from_card_id, ct.to_card_id,
                    COALESCE(fc.name, ct.from_card_name) as from_card_name,
                    COALESCE(tc.name, ct.to_card_name) as to_card_name,
                    ct.amount_ron, ct.fee_ron, ct.description, ct.notes
             FROM card_transfers ct
             LEFT JOIN cards fc ON fc.id = ct.from_card_id
             LEFT JOIN cards tc ON tc.id = ct.to_card_id
             WHERE ct.budget_id = $1
             ORDER BY ct.date DESC, ct.created_at DESC, ct.id DESC
             LIMIT 20`,
            [budgetId]
          ),
          db.queryAll<WalletAssistantExchangeRecord>(
            `SELECT ce.id, ce.date, ce.from_source_type, ce.from_card_id,
                    COALESCE(fc.name, ce.from_card_name) as from_card_name,
                    ce.from_currency, ce.from_amount, ce.from_amount_ron,
                    ce.to_source_type, ce.to_card_id,
                    COALESCE(tc.name, ce.to_card_name) as to_card_name,
                    ce.to_currency, ce.to_amount, ce.to_amount_ron,
                    ce.exchange_rate, ce.fee_ron, ce.description, ce.notes
             FROM currency_exchanges ce
             LEFT JOIN cards fc ON fc.id = ce.from_card_id
             LEFT JOIN cards tc ON tc.id = ce.to_card_id
             WHERE ce.budget_id = $1
             ORDER BY ce.date DESC, ce.created_at DESC, ce.id DESC
             LIMIT 20`,
            [budgetId]
          ),
          db.queryAll<WalletAssistantFxRateRecord>(
            "SELECT currency, rate_to_ron, rate_date, source FROM fx_rates ORDER BY currency ASC"
          ),
        ]);

        return runWalletAssistant(db, {
          message,
          history: body.history,
          today,
          snapshot: {
            today,
            cards,
            wallet,
            recentTransfers,
            recentExchanges,
            fxRates,
            fxLookup,
          },
          fetchFn: options?.aiFetch,
        });
      },
      {
        body: t.Object({
          message: t.String({ minLength: 1 }),
          history: t.Optional(
            t.Array(
              t.Object({
                role: t.Union([t.Literal("user"), t.Literal("assistant")]),
                content: t.String(),
              })
            )
          ),
          today: t.Optional(t.String()),
        }),
      }
    )

    // ---------------- Loans & Amortization ----------------
    .post(
      "/api/timeline-assistant",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const message = body.message.trim();
        if (!message) {
          set.status = 400;
          return { error: "Message cannot be empty" };
        }
        const today =
          body.today && /^\d{4}-\d{2}-\d{2}$/.test(body.today.trim())
            ? body.today.trim()
            : new Date().toISOString().slice(0, 10);
        const month =
          body.month && /^\d{4}-\d{2}$/.test(body.month.trim())
            ? body.month.trim()
            : today.slice(0, 7);
        const fromMonth =
          body.fromMonth && parseYearMonth(body.fromMonth)
            ? body.fromMonth.trim()
            : addMonthsYm(month, -1);
        const toMonth =
          body.toMonth && parseYearMonth(body.toMonth)
            ? body.toMonth.trim()
            : addMonthsYm(month, 1);

        const horizon = toMonth >= fromMonth ? toMonth : fromMonth;
        await ensureRecurringOccurrencesUpTo(budgetId, horizon);

        const [{ rows, fxLookup, walletSummary }, categories, cards, fxRates] = await Promise.all([
          loadDynamicTimeline(budgetId, true),
          db.queryAll<TimelineAssistantCategoryRecord>(
            "SELECT id, name, type, color FROM categories WHERE budget_id = $1 ORDER BY type ASC, name ASC",
            [budgetId]
          ),
          db.queryAll<WalletAssistantCardRecord>(
            `${CARDS_ENRICHED_SELECT}
             WHERE c.budget_id = $1
             ORDER BY CASE c.card_type
               WHEN 'debit' THEN 1
               WHEN 'credit' THEN 2
               WHEN 'meal_ticket' THEN 3
               WHEN 'vacation' THEN 4
               ELSE 5
             END, c.name ASC`,
            [budgetId]
          ),
          db.queryAll<WalletAssistantFxRateRecord>(
            "SELECT currency, rate_to_ron, rate_date, source FROM fx_rates ORDER BY currency ASC"
          ),
        ]);

        const minMonth = fromMonth <= toMonth ? fromMonth : toMonth;
        const maxMonth = fromMonth <= toMonth ? toMonth : fromMonth;
        const windowTransactions: TimelineAssistantTransactionRecord[] = rows
          .filter((r) => {
            const m = r.date.slice(0, 7);
            return m >= minMonth && m <= maxMonth;
          })
          .map((r) => ({
            id: r.id,
            type: r.type,
            date: r.date,
            description: r.description,
            merchant: r.merchant,
            category_id: r.category_id,
            category_name: r.category_name ?? null,
            category_color: r.category_color ?? null,
            card_id: r.card_id,
            card_name: r.card_name ?? null,
            card_color: r.card_color ?? null,
            original_amount: r.original_amount,
            original_currency: r.original_currency,
            amount_ron: r.amount_ron,
            exchange_rate: r.exchange_rate,
            commission_ron: r.commission_ron,
            total_ron: r.total_ron,
            source: r.source,
            reconciliation_status: r.reconciliation_status,
            is_planned: r.is_planned,
            is_unsettled: r.is_unsettled,
            billed_date: r.billed_date,
            loan_id: r.loan_id,
            loan_installment_id: r.loan_installment_id,
            recurring_expense_id: r.recurring_expense_id,
            recurring_occurrence_id: r.recurring_occurrence_id,
            notes: r.notes,
          }));

        return runTimelineAssistant(db, {
          message,
          history: body.history,
          today,
          month,
          fromMonth: minMonth,
          toMonth: maxMonth,
          snapshot: {
            today,
            month,
            fromMonth: minMonth,
            toMonth: maxMonth,
            transactions: windowTransactions,
            categories,
            cards,
            wallet: walletSummary,
            fxRates,
            fxLookup,
          },
          fetchFn: options?.aiFetch,
        });
      },
      {
        body: t.Object({
          message: t.String({ minLength: 1 }),
          history: t.Optional(
            t.Array(
              t.Object({
                role: t.Union([t.Literal("user"), t.Literal("assistant")]),
                content: t.String(),
              })
            )
          ),
          today: t.Optional(t.String()),
          month: t.Optional(t.String()),
          fromMonth: t.Optional(t.String()),
          toMonth: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/recurring-assistant",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const message = body.message.trim();
        if (!message) {
          set.status = 400;
          return { error: "Message cannot be empty" };
        }
        const today =
          body.today && /^\d{4}-\d{2}-\d{2}$/.test(body.today.trim())
            ? body.today.trim()
            : new Date().toISOString().slice(0, 10);
        const month =
          body.month && /^\d{4}-\d{2}$/.test(body.month.trim())
            ? body.month.trim()
            : today.slice(0, 7);
        const selectedRecurringId = body.selectedRecurringId?.trim() || null;

        const [enrichedRules, simCtx, rawOccurrences, cards, categories, fxRates] =
          await Promise.all([
            listRecurringEnriched(budgetId, month),
            buildRecurringSimulationContext(budgetId),
            db.queryAll<RecurringOccurrenceRow>(
              `SELECT ro.*
               FROM recurring_occurrences ro
               JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
               WHERE re.budget_id = $1
               ORDER BY ro.period_month ASC`,
              [budgetId]
            ),
            db.queryAll<WalletAssistantCardRecord>(
              `${CARDS_ENRICHED_SELECT}
               WHERE c.budget_id = $1
               ORDER BY CASE c.card_type
                 WHEN 'debit' THEN 1
                 WHEN 'credit' THEN 2
                 WHEN 'meal_ticket' THEN 3
                 WHEN 'vacation' THEN 4
                 ELSE 5
               END, c.name ASC`,
              [budgetId]
            ),
            db.queryAll<TimelineAssistantCategoryRecord>(
              "SELECT id, name, type, color FROM categories WHERE budget_id = $1 ORDER BY type ASC, name ASC",
              [budgetId]
            ),
            db.queryAll<WalletAssistantFxRateRecord>(
              "SELECT currency, rate_to_ron, rate_date, source FROM fx_rates ORDER BY currency ASC"
            ),
          ]);

        const ruleById = new Map(enrichedRules.map((r) => [r.id, r]));
        const occsByRule = new Map<string, RecurringAssistantOccurrenceRecord[]>();
        for (const occ of rawOccurrences) {
          const r = ruleById.get(occ.recurring_expense_id);
          if (!r) continue;
          const formatted = formatOccurrenceWithRule(
            occ,
            r as unknown as RecurringExpenseRow,
            simCtx.fxLookup,
            simCtx.simulatedMap,
            simCtx.unsettledMap,
            simCtx.billedTxMap
          );
          const list = occsByRule.get(occ.recurring_expense_id);
          if (list) list.push(formatted as RecurringAssistantOccurrenceRecord);
          else occsByRule.set(occ.recurring_expense_id, [formatted as RecurringAssistantOccurrenceRecord]);
        }

        const rules: RecurringAssistantRuleRecord[] = enrichedRules.map((r) => ({
          ...(r as unknown as RecurringAssistantRuleRecord),
          occurrences: occsByRule.get(r.id) ?? [],
        }));

        return runRecurringAssistant(db, {
          message,
          history: body.history,
          today,
          month,
          selectedRecurringId,
          snapshot: {
            today,
            month,
            selectedRecurringId,
            rules,
            cards,
            categories,
            fxRates,
            fxLookup: simCtx.fxLookup,
          },
          fetchFn: options?.aiFetch,
        });
      },
      {
        body: t.Object({
          message: t.String({ minLength: 1 }),
          history: t.Optional(
            t.Array(
              t.Object({
                role: t.Union([t.Literal("user"), t.Literal("assistant")]),
                content: t.String(),
              })
            )
          ),
          today: t.Optional(t.String()),
          month: t.Optional(t.String()),
          selectedRecurringId: t.Optional(t.Nullable(t.String())),
        }),
      }
    )
    .post(
      "/api/loans-assistant",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const message = body.message.trim();
        if (!message) {
          set.status = 400;
          return { error: "Message cannot be empty" };
        }
        const today =
          body.today && /^\d{4}-\d{2}-\d{2}$/.test(body.today.trim())
            ? body.today.trim()
            : new Date().toISOString().slice(0, 10);
        const month =
          body.month && /^\d{4}-\d{2}$/.test(body.month.trim())
            ? body.month.trim()
            : today.slice(0, 7);
        const selectedLoanId = body.selectedLoanId?.trim() || null;

        const fxLookup = await buildFxRateLookup(db);
        const [
          loansSummary,
          allInstallments,
          allRateChanges,
          allPrepayments,
          cards,
          fxRates,
        ] = await Promise.all([
          listLoansEnriched(budgetId),
          db.queryAll<LoansAssistantInstallmentRecord>(
            `SELECT li.id, li.loan_id, li.installment_number, li.scheduled_due_date,
                    li.delayed_due_date, li.effective_due_date, li.principal_amount,
                    li.interest_amount, li.fee_amount, li.total_amount, li.remaining_balance,
                    li.apr_applied, li.status, li.paid_date, li.transaction_id,
                    tx.card_id as transaction_card_id, li.notes
             FROM loan_installments li
             JOIN loans l ON l.id = li.loan_id
             LEFT JOIN transactions tx ON tx.id = li.transaction_id
             WHERE l.budget_id = $1
             ORDER BY li.installment_number ASC`,
            [budgetId]
          ),
          db.queryAll<LoansAssistantRateChangeRecord>(
            `SELECT lrc.id, lrc.loan_id, lrc.effective_from_installment, lrc.effective_date,
                    lrc.previous_apr, lrc.new_apr, lrc.notes, lrc.created_at
             FROM loan_rate_changes lrc
             JOIN loans l ON l.id = lrc.loan_id
             WHERE l.budget_id = $1
             ORDER BY lrc.effective_from_installment ASC, lrc.created_at ASC`,
            [budgetId]
          ),
          db.queryAll<LoansAssistantPrepaymentRecord>(
            `SELECT lp.id, lp.loan_id, lp.payment_date, lp.amount, lp.fee_amount,
                    lp.strategy, lp.months_saved, lp.interest_saved, lp.card_id,
                    c.name as card_name, lp.transaction_id, lp.notes, lp.created_at
             FROM loan_prepayments lp
             JOIN loans l ON l.id = lp.loan_id
             LEFT JOIN cards c ON c.id = lp.card_id
             WHERE l.budget_id = $1
             ORDER BY lp.payment_date DESC, lp.created_at DESC`,
            [budgetId]
          ),
          db.queryAll<WalletAssistantCardRecord>(
            `${CARDS_ENRICHED_SELECT}
             WHERE c.budget_id = $1
             ORDER BY CASE c.card_type
               WHEN 'debit' THEN 1
               WHEN 'credit' THEN 2
               WHEN 'meal_ticket' THEN 3
               WHEN 'vacation' THEN 4
               ELSE 5
             END, c.name ASC`,
            [budgetId]
          ),
          db.queryAll<WalletAssistantFxRateRecord>(
            "SELECT currency, rate_to_ron, rate_date, source FROM fx_rates ORDER BY currency ASC"
          ),
        ]);

        const instByLoan = new Map<string, LoansAssistantInstallmentRecord[]>();
        for (const row of allInstallments) {
          const list = instByLoan.get(row.loan_id);
          if (list) list.push(row);
          else instByLoan.set(row.loan_id, [row]);
        }

        const rcByLoan = new Map<string, LoansAssistantRateChangeRecord[]>();
        for (const row of allRateChanges) {
          const list = rcByLoan.get(row.loan_id);
          if (list) list.push(row);
          else rcByLoan.set(row.loan_id, [row]);
        }

        const ppByLoan = new Map<string, LoansAssistantPrepaymentRecord[]>();
        for (const row of allPrepayments) {
          const list = ppByLoan.get(row.loan_id);
          if (list) list.push(row);
          else ppByLoan.set(row.loan_id, [row]);
        }

        const loans: LoansAssistantLoanRecord[] = loansSummary.map((l) => ({
          ...l,
          installments: instByLoan.get(l.id) ?? [],
          rateChanges: rcByLoan.get(l.id) ?? [],
          prepayments: ppByLoan.get(l.id) ?? [],
        }));

        return runLoansAssistant(db, {
          message,
          history: body.history,
          today,
          month,
          selectedLoanId,
          snapshot: {
            today,
            month,
            selectedLoanId,
            loans,
            cards,
            fxRates,
            fxLookup,
          },
          fetchFn: options?.aiFetch,
        });
      },
      {
        body: t.Object({
          message: t.String({ minLength: 1 }),
          history: t.Optional(
            t.Array(
              t.Object({
                role: t.Union([t.Literal("user"), t.Literal("assistant")]),
                content: t.String(),
              })
            )
          ),
          today: t.Optional(t.String()),
          month: t.Optional(t.String()),
          selectedLoanId: t.Optional(t.Nullable(t.String())),
        }),
      }
    )
    .get("/api/loans", async ({ auth }) => {
      return listLoansEnriched(auth!.activeBudget.id);
    })
    .post(
      "/api/loans/parse-schedule",
      async ({ auth, body, set }) => {
        const text = typeof body.text === "string" ? body.text.trim() : "";

        type IncomingFileLike = {
          name?: string;
          type?: string;
          size?: number;
          arrayBuffer?: () => Promise<ArrayBuffer>;
        };
        const collectFiles = (val: unknown): IncomingFileLike[] => {
          if (!val) return [];
          const arr = Array.isArray(val) ? val : [val];
          return arr.filter(
            (item): item is IncomingFileLike =>
              Boolean(item && typeof (item as IncomingFileLike).arrayBuffer === "function")
          );
        };

        const rawFiles = [...collectFiles(body.file), ...collectFiles(body.files)];

        if (!text && rawFiles.length === 0) {
          set.status = 400;
          return { error: "Provide pasted schedule text or upload at least one document file." };
        }

        if (rawFiles.length > 12) {
          set.status = 400;
          return { error: "You can upload up to 12 files at once." };
        }

        const maxFileBytes = 15 * 1024 * 1024;
        const maxTotalBytes = 30 * 1024 * 1024;
        let totalBytes = 0;
        const uploadedFiles: UploadedScheduleFile[] = [];

        for (const [idx, rawFile] of rawFiles.entries()) {
          if (typeof rawFile.size === "number" && rawFile.size > maxFileBytes) {
            set.status = 400;
            return { error: `File "${rawFile.name || `#${idx + 1}`}" exceeds the 15 MB limit.` };
          }
          const buf = await rawFile.arrayBuffer!();
          if (buf.byteLength > maxFileBytes) {
            set.status = 400;
            return { error: `File "${rawFile.name || `#${idx + 1}`}" exceeds the 15 MB limit.` };
          }
          totalBytes += buf.byteLength;
          if (totalBytes > maxTotalBytes) {
            set.status = 400;
            return { error: "Total uploaded file size exceeds the 30 MB limit." };
          }
          if (buf.byteLength > 0) {
            uploadedFiles.push({
              bytes: new Uint8Array(buf),
              filename: rawFile.name || `schedule_${idx + 1}`,
              mimeType: rawFile.type || undefined,
            });
          }
        }

        if (!text && uploadedFiles.length === 0) {
          set.status = 400;
          return { error: "Uploaded files are empty." };
        }

        let expectedInstallments: number | null = null;
        if (body.expectedInstallments !== undefined && body.expectedInstallments !== null) {
          const parsedNum = Number(body.expectedInstallments);
          if (Number.isFinite(parsedNum) && parsedNum >= 1 && parsedNum <= 600) {
            expectedInstallments = Math.floor(parsedNum);
          }
        }

        let existingLoanContext: ExistingLoanParserContext | undefined;
        const rawLoanId = typeof body.loanId === "string" ? body.loanId.trim() : "";
        if (rawLoanId) {
          const targetLoan = await db.queryOne<{
            name: string;
            lender: string;
            currency: string;
            due_day: number;
            start_date: string;
          }>(
            "SELECT name, lender, currency, due_day, start_date FROM loans WHERE id = $1 AND budget_id = $2",
            [rawLoanId, auth!.activeBudget.id]
          );
          if (!targetLoan) {
            set.status = 404;
            return { error: "Loan not found" };
          }
          existingLoanContext = {
            name: targetLoan.name,
            lender: targetLoan.lender,
            currency: targetLoan.currency,
            dueDay: Number(targetLoan.due_day),
            startDate: targetLoan.start_date,
          };
        }

        const result = await parseLoanScheduleWithAi(db, {
          budgetId: auth!.activeBudget.id,
          userId: auth!.user.id,
          text: text || undefined,
          files: uploadedFiles.length > 0 ? uploadedFiles : undefined,
          expectedInstallments,
          existingLoanContext,
        });

        if (result.installments.length === 0) {
          set.status = 422;
          return {
            error:
              result.warnings[0] ||
              "Could not extract any loan installments from the provided input.",
          };
        }

        return result;
      },
      {
        body: t.Object({
          text: t.Optional(t.String()),
          file: t.Optional(t.Any()),
          files: t.Optional(t.Any()),
          expectedInstallments: t.Optional(t.Union([t.String(), t.Number()])),
          loanId: t.Optional(t.String()),
        }),
      }
    )
    .get("/api/loans/ai-memory", async ({ auth }) => {
      return getLoanAiMemorySummary(db, auth!.activeBudget.id);
    })
    .delete("/api/loans/ai-memory", async ({ auth }) => {
      await clearLoanAiMemory(db, auth!.activeBudget.id);
      return { ok: true };
    })
    .get("/api/loans/:id", async ({ auth, params, set }) => {
      const detail = await getLoanDetail(params.id, auth!.activeBudget.id);
      if (!detail) {
        set.status = 404;
        return { error: "Loan not found" };
      }
      return detail;
    })
    .post(
      "/api/loans",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Loan name is required" };
        }
        const defaultCardId = normalizeCardId(body.defaultCardId);
        if (defaultCardId && !(await cardExists(defaultCardId, budgetId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        if (body.defaultCategoryId && !(await categoryExists(body.defaultCategoryId, budgetId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }
        const defaultCategoryId = await resolveLoanCategoryId(budgetId, body.defaultCategoryId);

        const scheduleMode: LoanScheduleMode = body.scheduleMode ?? "generated";
        const currency = (body.currency ?? "RON").trim().toUpperCase() || "RON";
        const dueDay = Math.min(31, Math.max(1, Math.floor(body.dueDay ?? 1)));
        const startDate = body.startDate;
        let trackPaymentsFrom: string | null = null;
        try {
          trackPaymentsFrom = normalizeOptionalIsoDate(body.trackPaymentsFrom);
        } catch (err) {
          set.status = 400;
          return {
            error:
              err instanceof Error
                ? err.message
                : "Invalid trackPaymentsFrom date (expected YYYY-MM-DD)",
          };
        }
        const annualInterestRate = round2(Math.max(0, body.annualInterestRate ?? 0));
        const loanType: LoanType = body.loanType ?? "personal";
        const canBePostponed = body.canBePostponed ? 1 : 0;
        const maxPostponeDays =
          canBePostponed === 1 && body.maxPostponeDays !== null && body.maxPostponeDays !== undefined
            ? Math.max(1, Math.floor(body.maxPostponeDays))
            : null;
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

        if (body.markPastAsPaid && trackPaymentsFrom) {
          installments = installments.map((inst) =>
            inst.status !== "paid" && inst.effectiveDueDate < trackPaymentsFrom!
              ? {
                  ...inst,
                  status: "paid",
                  paidDate: inst.effectiveDueDate,
                  transactionId: null,
                }
              : inst
          );
        }

        await db.execute(
          `INSERT INTO loans (
            id, budget_id, name, lender, loan_type, schedule_mode, principal, currency,
            annual_interest_rate, term_months, start_date, due_day, track_payments_from,
            default_card_id, default_category_id, can_be_postponed, max_postpone_days,
            color, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
          [
            loanId,
            budgetId,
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
            trackPaymentsFrom,
            defaultCardId,
            defaultCategoryId,
            canBePostponed,
            maxPostponeDays,
            color,
            (body.notes ?? "").trim(),
            now,
            now,
          ]
        );

        await insertLoanInstallments(loanId, installments, now);
        if (body.aiPrefillFeedback) {
          await recordLoanAiFeedback(db, {
            budgetId,
            prefill: body.aiPrefillFeedback,
            saved: {
              name,
              lender: (body.lender ?? "").trim(),
              loanType,
              currency,
              dueDay,
              defaultCardId,
              defaultCategoryId,
              color,
              trackPaymentsFrom,
            },
          });
        }
        return getLoanDetail(loanId, budgetId);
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
          trackPaymentsFrom: t.Optional(t.Nullable(t.String())),
          markPastAsPaid: t.Optional(t.Boolean()),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          canBePostponed: t.Optional(t.Boolean()),
          maxPostponeDays: t.Optional(t.Nullable(t.Integer({ minimum: 1 }))),
          color: t.Optional(t.String({ minLength: 3 })),
          notes: t.Optional(t.String()),
          aiPrefillFeedback: t.Optional(
            t.Object({
              parser: t.Union([
                t.Literal("gemini"),
                t.Literal("openai"),
                t.Literal("self_hosted"),
                t.Literal("heuristic"),
              ]),
              rawLender: t.String(),
              rawName: t.String(),
              rawLoanType: t.Union([
                t.Literal("mortgage"),
                t.Literal("personal"),
                t.Literal("auto"),
                t.Literal("shopping"),
                t.Literal("other"),
              ]),
              rawCurrency: t.String(),
              rawDueDay: t.Number(),
              hadPaidInstallments: t.Boolean(),
              firstUnpaidDueDate: t.Nullable(t.String()),
            })
          ),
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
                status: t.Optional(
                  t.Union([t.Literal("scheduled"), t.Literal("delayed"), t.Literal("paid")])
                ),
                paidDate: t.Optional(t.Nullable(t.String())),
                notes: t.Optional(t.String()),
              })
            )
          ),
        }),
      }
    )
    .patch(
      "/api/loans/:id",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<LoanRow>(
          "SELECT * FROM loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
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
        if (nextCardId && !(await cardExists(nextCardId, budgetId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        const nextCategoryId =
          body.defaultCategoryId !== undefined
            ? body.defaultCategoryId
            : existing.default_category_id;
        if (nextCategoryId && !(await categoryExists(nextCategoryId, budgetId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }

        const now = new Date().toISOString();
        const nextDueDay =
          body.dueDay !== undefined
            ? Math.min(31, Math.max(1, Math.floor(body.dueDay)))
            : existing.due_day;
        let nextTrackPaymentsFrom = existing.track_payments_from ?? null;
        if (body.trackPaymentsFrom !== undefined) {
          try {
            nextTrackPaymentsFrom = normalizeOptionalIsoDate(body.trackPaymentsFrom);
          } catch (err) {
            set.status = 400;
            return {
              error:
                err instanceof Error
                  ? err.message
                  : "Invalid trackPaymentsFrom date (expected YYYY-MM-DD)",
            };
          }
        }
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

        if (nextTrackPaymentsFrom) {
          // Detach & delete any previously created budget transactions before the cutoff date,
          // keeping the paid installments and advance repayments in this loan's own history.
          const preCutoffInsts = await db.queryAll<{ id: string; transaction_id: string }>(
            `SELECT id, transaction_id
             FROM loan_installments
             WHERE loan_id = $1
               AND transaction_id IS NOT NULL
               AND COALESCE(paid_date, effective_due_date) < $2`,
            [params.id, nextTrackPaymentsFrom]
          );
          for (const row of preCutoffInsts) {
            await db.execute(
              "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
              [row.transaction_id, budgetId]
            );
            await db.execute("DELETE FROM transactions WHERE id = $1 AND budget_id = $2", [
              row.transaction_id,
              budgetId,
            ]);
            await db.execute(
              "UPDATE loan_installments SET transaction_id = NULL, updated_at = $1 WHERE id = $2",
              [now, row.id]
            );
          }

          const preCutoffPrepays = await db.queryAll<{ id: string; transaction_id: string }>(
            `SELECT id, transaction_id
             FROM loan_prepayments
             WHERE loan_id = $1
               AND transaction_id IS NOT NULL
               AND payment_date < $2`,
            [params.id, nextTrackPaymentsFrom]
          );
          for (const row of preCutoffPrepays) {
            await db.execute(
              "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
              [row.transaction_id, budgetId]
            );
            await db.execute("DELETE FROM transactions WHERE id = $1 AND budget_id = $2", [
              row.transaction_id,
              budgetId,
            ]);
            await db.execute(
              "UPDATE loan_prepayments SET card_id = NULL, transaction_id = NULL WHERE id = $1",
              [row.id]
            );
          }
        }

        const nextCanBePostponed =
          body.canBePostponed !== undefined
            ? body.canBePostponed
              ? 1
              : 0
            : existing.can_be_postponed;
        const nextMaxPostponeDays =
          nextCanBePostponed === 0
            ? null
            : body.maxPostponeDays !== undefined
              ? body.maxPostponeDays !== null
                ? Math.max(1, Math.floor(body.maxPostponeDays))
                : null
              : existing.max_postpone_days;

        await db.execute(
          `UPDATE loans SET
            name = $1, lender = $2, loan_type = $3, due_day = $4, track_payments_from = $5,
            default_card_id = $6, default_category_id = $7, can_be_postponed = $8, max_postpone_days = $9,
            color = $10, notes = $11, term_months = $12, updated_at = $13
           WHERE id = $14 AND budget_id = $15`,
          [
            body.name?.trim() ?? existing.name,
            body.lender !== undefined ? body.lender.trim() : existing.lender,
            body.loanType ?? existing.loan_type,
            nextDueDay,
            nextTrackPaymentsFrom,
            nextCardId,
            nextCategoryId,
            nextCanBePostponed,
            nextMaxPostponeDays,
            body.color?.trim() ?? existing.color,
            body.notes !== undefined ? body.notes.trim() : existing.notes,
            nextTermMonths,
            now,
            params.id,
            budgetId,
          ]
        );

        return getLoanDetail(params.id, budgetId);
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
          trackPaymentsFrom: t.Optional(t.Nullable(t.String())),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          canBePostponed: t.Optional(t.Boolean()),
          maxPostponeDays: t.Optional(t.Nullable(t.Integer({ minimum: 1 }))),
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
                status: t.Optional(
                  t.Union([t.Literal("scheduled"), t.Literal("delayed"), t.Literal("paid")])
                ),
                paidDate: t.Optional(t.Nullable(t.String())),
                notes: t.Optional(t.String()),
              })
            )
          ),
        }),
      }
    )
    .delete("/api/loans/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM loans WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Loan not found" };
      }
      await db.execute(
        "UPDATE transactions SET loan_id = NULL, loan_installment_id = NULL, loan_prepayment_id = NULL WHERE loan_id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      await db.execute("DELETE FROM loans WHERE id = $1 AND budget_id = $2", [params.id, budgetId]);
      return { deleted: true };
    })
    .post(
      "/api/loans/:id/import-schedule",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const loan = await db.queryOne<LoanRow>(
          "SELECT * FROM loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!loan) {
          set.status = 404;
          return { error: "Loan not found" };
        }

        const [rows, prepayRow] = await Promise.all([
          db.queryAll<LoanInstallmentRow>(
            "SELECT * FROM loan_installments WHERE loan_id = $1 ORDER BY installment_number ASC",
            [loan.id]
          ),
          db.queryOne<{ total: number }>(
            "SELECT COALESCE(SUM(amount), 0) as total FROM loan_prepayments WHERE loan_id = $1",
            [loan.id]
          ),
        ]);

        let result: ReturnType<typeof mergeLoanSchedule>;
        try {
          result = mergeLoanSchedule({
            existingInstallments: toScheduleInstallments(rows),
            incomingInstallments: body.installments,
            totalPrepaidPrincipal: Number(prepayRow?.total ?? 0),
            trackPaymentsFrom: loan.track_payments_from,
            referenceDate: body.referenceDate,
            markUnrecordedPastAsPaid: body.markUnrecordedPastAsPaid ?? true,
          });
        } catch (err) {
          set.status = 400;
          return { error: err instanceof Error ? err.message : "Invalid schedule update" };
        }

        if (body.preview === true) {
          return {
            summary: result.summary,
            items: result.items,
          };
        }

        const now = new Date().toISOString();

        for (const removedId of result.removedInstallmentIds) {
          await db.execute(
            "DELETE FROM loan_installments WHERE id = $1 AND loan_id = $2 AND status != 'paid'",
            [removedId, loan.id]
          );
        }

        for (const item of result.items) {
          if (item.action === "removed") continue;
          const inst = item.installment;
          if (item.action === "kept_paid") {
            if (inst.id) {
              await db.execute(
                "UPDATE loan_installments SET installment_number = $1, remaining_balance = $2, updated_at = $3 WHERE id = $4 AND loan_id = $5 AND status = 'paid'",
                [inst.installmentNumber, round2(inst.remainingBalance), now, inst.id, loan.id]
              );
            }
          } else if (item.action === "kept_unpaid") {
            if (inst.id) {
              await db.execute(
                "UPDATE loan_installments SET installment_number = $1, remaining_balance = $2, updated_at = $3 WHERE id = $4 AND loan_id = $5 AND status != 'paid'",
                [inst.installmentNumber, round2(inst.remainingBalance), now, inst.id, loan.id]
              );
            }
          } else if (item.action === "updated") {
            if (inst.id) {
              await db.execute(
                `UPDATE loan_installments SET
                  installment_number = $1, scheduled_due_date = $2, delayed_due_date = $3, effective_due_date = $4,
                  principal_amount = $5, interest_amount = $6, fee_amount = $7, total_amount = $8,
                  remaining_balance = $9, apr_applied = $10, status = $11, paid_date = $12, notes = $13, updated_at = $14
                 WHERE id = $15 AND loan_id = $16 AND status != 'paid'`,
                [
                  inst.installmentNumber,
                  inst.scheduledDueDate,
                  inst.delayedDueDate,
                  inst.effectiveDueDate,
                  round2(inst.principalAmount),
                  round2(inst.interestAmount),
                  round2(inst.feeAmount),
                  round2(inst.totalAmount),
                  round2(inst.remainingBalance),
                  round2(inst.aprApplied),
                  inst.status,
                  inst.paidDate ?? null,
                  inst.notes ?? "",
                  now,
                  inst.id,
                  loan.id,
                ]
              );
            }
          } else if (item.action === "added") {
            await insertLoanInstallments(loan.id, [inst], now);
          }
        }

        const nextPrincipal =
          result.summary.newPrincipal > 0 ? result.summary.newPrincipal : Number(loan.principal);
        const nextStartDate =
          result.summary.earliestStartDate && result.summary.earliestStartDate < loan.start_date
            ? result.summary.earliestStartDate
            : loan.start_date;
        const nextDueDay =
          body.dueDay !== undefined
            ? Math.min(31, Math.max(1, Math.floor(body.dueDay)))
            : loan.due_day;
        const nextApr =
          body.annualInterestRate !== undefined && body.annualInterestRate > 0
            ? round2(body.annualInterestRate)
            : Number(loan.annual_interest_rate);

        await db.execute(
          `UPDATE loans SET
            schedule_mode = 'custom', principal = $1, term_months = $2, start_date = $3,
            due_day = $4, annual_interest_rate = $5, updated_at = $6
           WHERE id = $7 AND budget_id = $8`,
          [
            nextPrincipal,
            result.mergedInstallments.length,
            nextStartDate,
            nextDueDay,
            nextApr,
            now,
            loan.id,
            budgetId,
          ]
        );

        const detail = await getLoanDetail(loan.id, budgetId);
        return {
          ...detail!,
          mergeSummary: result.summary,
        };
      },
      {
        body: t.Object({
          installments: t.Array(
            t.Object({
              installmentNumber: t.Optional(t.Integer({ minimum: 1 })),
              scheduledDueDate: t.String({ minLength: 10 }),
              principalAmount: t.Number({ minimum: 0 }),
              interestAmount: t.Number({ minimum: 0 }),
              feeAmount: t.Optional(t.Number({ minimum: 0 })),
              aprApplied: t.Optional(t.Number({ minimum: 0 })),
              status: t.Optional(t.Union([t.Literal("scheduled"), t.Literal("paid")])),
              paidDate: t.Optional(t.Nullable(t.String())),
              notes: t.Optional(t.String()),
            }),
            { minLength: 1 }
          ),
          markUnrecordedPastAsPaid: t.Optional(t.Boolean()),
          referenceDate: t.Optional(t.String()),
          dueDay: t.Optional(t.Integer({ minimum: 1, maximum: 31 })),
          annualInterestRate: t.Optional(t.Number({ minimum: 0 })),
          preview: t.Optional(t.Boolean()),
        }),
      }
    )
    .post(
      "/api/loans/:id/rate-change",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const loan = await db.queryOne<LoanRow>(
          "SELECT * FROM loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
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
          "UPDATE loans SET annual_interest_rate = $1, updated_at = $2 WHERE id = $3 AND budget_id = $4",
          [round2(body.newApr), now, loan.id, budgetId]
        );

        return getLoanDetail(loan.id, budgetId);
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
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const loan = await db.queryOne<LoanRow>(
          "SELECT * FROM loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!loan) {
          set.status = 404;
          return { error: "Loan not found" };
        }

        const rows = await db.queryAll<LoanInstallmentRow>(
          "SELECT * FROM loan_installments WHERE loan_id = $1 ORDER BY installment_number ASC",
          [params.id]
        );
        const strategy: PrepaymentStrategy = body.strategy ?? "reduce_term";
        const kind: PrepaymentKind = body.kind ?? "repayment";
        const isStorno = kind === "storno";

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
              nextDueDateAfter: result.nextDueDateAfter,
            },
          };
        }

        let cardId: string | null = null;
        let categoryId: string | null = null;
        if (!isStorno) {
          cardId =
            body.cardId !== undefined ? normalizeCardId(body.cardId) : loan.default_card_id;
          if (cardId && !(await cardExists(cardId, budgetId))) {
            set.status = 400;
            return { error: "Card not found" };
          }
          if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
            set.status = 400;
            return { error: "Category not found" };
          }
          categoryId =
            body.categoryId !== undefined
              ? body.categoryId
              : await resolveLoanCategoryId(budgetId, loan.default_category_id);
        }

        const now = new Date().toISOString();
        const paymentDate = body.paymentDate || now.slice(0, 10);
        const prepayAmount = round2(body.amount);
        const feeAmount = isStorno ? 0 : round2(body.feeAmount ?? 0);
        const isHistoricalOnly = Boolean(
          loan.track_payments_from && paymentDate < loan.track_payments_from
        );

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
        let txId: string | null = null;
        if (!isStorno && !isHistoricalOnly) {
          txId = newId("tx");
          const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
            await normalizeToRon(db, prepayAmount, loan.currency, undefined, undefined, paymentDate);
          const commissionRon = round2(feeAmount * exchangeRate);
          const totalRon = computeTotalRon("expense", amountRon, commissionRon);
          const strategyLabel =
            strategy === "reduce_term"
              ? "Reduce Term"
              : strategy === "reduce_installment"
                ? "Reduce Installment"
                : "Reduce Next Installments";
          const description = `${loan.name} — Advance Repayment (${strategyLabel})`;

          await db.execute(
            `INSERT INTO transactions (
              id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
              original_amount, original_currency, amount_ron, exchange_rate,
              exchange_rate_source, exchange_rate_date,
              commission_ron, total_ron, source, reconciliation_status,
              receipt_id, bank_entry_id, loan_id, loan_installment_id, loan_prepayment_id,
              notes, created_at, updated_at
            ) VALUES ($1, $2, $3, 'expense', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'manual', 'unmatched', NULL, NULL, $17, NULL, $18, $19, $20, $21)`,
            [
              txId,
              budgetId,
              auth!.user.id,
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
        }

        await db.execute(
          `INSERT INTO loan_prepayments (
            id, loan_id, payment_date, amount, fee_amount, strategy, kind,
            months_saved, interest_saved, card_id, transaction_id, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            prepayId,
            loan.id,
            paymentDate,
            prepayAmount,
            feeAmount,
            strategy,
            kind,
            result.monthsSaved,
            result.interestSaved,
            isStorno || isHistoricalOnly ? null : cardId,
            txId,
            (body.notes ?? "").trim(),
            now,
          ]
        );

        await db.execute(
          "UPDATE loans SET term_months = $1, updated_at = $2 WHERE id = $3 AND budget_id = $4",
          [
            result.paidInstallments.length + result.updatedUnpaidInstallments.length,
            now,
            loan.id,
            budgetId,
          ]
        );

        const detail = await getLoanDetail(loan.id, budgetId);
        return {
          ...detail,
          prepayment: await db.queryOne("SELECT * FROM loan_prepayments WHERE id = $1", [prepayId]),
          transaction: txId ? await getTransactionById(txId, budgetId) : null,
        };
      },
      {
        body: t.Object({
          amount: t.Number({ minimum: 0.01 }),
          feeAmount: t.Optional(t.Number({ minimum: 0 })),
          paymentDate: t.Optional(t.String()),
          kind: t.Optional(t.Union([t.Literal("repayment"), t.Literal("storno")])),
          strategy: t.Optional(
            t.Union([
              t.Literal("reduce_term"),
              t.Literal("reduce_installment"),
              t.Literal("reduce_next_installments"),
            ])
          ),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          previewOnly: t.Optional(t.Boolean()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/loans/:id/installments/:installmentId/delay",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const loan = await db.queryOne<{
          id: string;
          can_be_postponed: number;
          max_postpone_days: number | null;
        }>(
          "SELECT id, can_be_postponed, max_postpone_days FROM loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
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
          return { error: "Cannot delay an installment that is already paid" };
        }

        const now = new Date().toISOString();
        const trimmedDelay = body.delayedDueDate ? body.delayedDueDate.trim() : "";
        if (trimmedDelay && !/^\d{4}-\d{2}-\d{2}$/.test(trimmedDelay)) {
          set.status = 400;
          return { error: "Invalid delayed due date (expected YYYY-MM-DD)" };
        }

        const delayedDueDate =
          trimmedDelay && trimmedDelay !== inst.scheduled_due_date ? trimmedDelay : null;
        if (delayedDueDate !== null) {
          if (!loan.can_be_postponed && inst.status !== "delayed") {
            set.status = 400;
            return { error: "This loan is marked as cannot be postponed/delayed" };
          }
          if (
            loan.can_be_postponed &&
            loan.max_postpone_days !== null &&
            loan.max_postpone_days !== undefined
          ) {
            const maxDays = Number(loan.max_postpone_days);
            const maxAllowedDate = addDaysIso(inst.scheduled_due_date, maxDays);
            if (delayedDueDate > maxAllowedDate) {
              set.status = 400;
              return {
                error: `Delayed due date cannot be more than ${maxDays} ${maxDays === 1 ? "day" : "days"} after the scheduled due date (latest allowed: ${maxAllowedDate})`,
              };
            }
          }
        }
        const effectiveDueDate = delayedDueDate ?? inst.scheduled_due_date;
        const nextStatus = delayedDueDate ? "delayed" : "scheduled";
        const nextNotes = body.notes !== undefined ? body.notes.trim() : inst.notes;

        await db.execute(
          `UPDATE loan_installments SET
            delayed_due_date = $1, effective_due_date = $2, status = $3, notes = $4, updated_at = $5
           WHERE id = $6`,
          [delayedDueDate, effectiveDueDate, nextStatus, nextNotes, now, inst.id]
        );

        return getLoanDetail(params.id, budgetId);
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
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const loan = await db.queryOne<LoanRow>(
          "SELECT * FROM loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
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
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }
        const categoryId =
          body.categoryId !== undefined
            ? body.categoryId
            : await resolveLoanCategoryId(budgetId, loan.default_category_id);

        const now = new Date().toISOString();
        const paidDate = body.paidDate?.trim() || inst.effective_due_date;
        const isHistoricalOnly = Boolean(
          loan.track_payments_from && paidDate < loan.track_payments_from
        );

        if (isHistoricalOnly) {
          const nextNotes = body.notes !== undefined ? body.notes.trim() : inst.notes;
          await db.execute(
            `UPDATE loan_installments SET
              status = 'paid', paid_date = $1, transaction_id = NULL, notes = $2, updated_at = $3
             WHERE id = $4`,
            [paidDate, nextNotes, now, inst.id]
          );
          return {
            ...(await getLoanDetail(loan.id, budgetId)),
            transaction: null,
          };
        }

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
            id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, loan_id, loan_installment_id, loan_prepayment_id,
            notes, created_at, updated_at
          ) VALUES ($1, $2, $3, 'expense', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'manual', 'unmatched', NULL, NULL, $17, $18, NULL, $19, $20, $21)`,
          [
            txId,
            budgetId,
            auth!.user.id,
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
          ...(await getLoanDetail(loan.id, budgetId)),
          transaction: await getTransactionById(txId, budgetId),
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
    .post("/api/loans/:id/installments/:installmentId/unpay", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const loan = await db.queryOne<{ id: string }>(
        "SELECT id FROM loans WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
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
      if (inst.status !== "paid") {
        set.status = 400;
        return { error: "Installment is not paid" };
      }

      if (inst.transaction_id) {
        await db.execute(
          "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
          [inst.transaction_id, budgetId]
        );
        await db.execute("DELETE FROM transactions WHERE id = $1 AND budget_id = $2", [
          inst.transaction_id,
          budgetId,
        ]);
      }

      const now = new Date().toISOString();
      const revertedStatus = inst.delayed_due_date ? "delayed" : "scheduled";
      await db.execute(
        `UPDATE loan_installments SET
          status = $1, paid_date = NULL, transaction_id = NULL, updated_at = $2
         WHERE id = $3`,
        [revertedStatus, now, inst.id]
      );

      return getLoanDetail(params.id, budgetId);
    })

    // ---------------- Personal Lending & Borrowing ----------------
    .get("/api/personal-loans", async ({ auth, query }) => {
      const budgetId = auth!.activeBudget.id;
      let items = await listPersonalLoansEnriched(budgetId);
      if (query.direction === "lent" || query.direction === "borrowed") {
        items = items.filter((l) => l.direction === query.direction);
      }
      if (
        query.status === "open" ||
        query.status === "settled" ||
        query.status === "forgiven"
      ) {
        items = items.filter((l) => l.status === query.status);
      }
      return items;
    })
    .get("/api/personal-loans/:id", async ({ auth, params, set }) => {
      const detail = await getPersonalLoanDetail(params.id, auth!.activeBudget.id);
      if (!detail) {
        set.status = 404;
        return { error: "Personal loan not found" };
      }
      return detail;
    })
    .post(
      "/api/personal-loans",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const personName = body.personName.trim();
        if (!personName) {
          set.status = 400;
          return { error: "Person name is required" };
        }
        const principal = round2(body.principal);
        if (!Number.isFinite(principal) || principal <= 0) {
          set.status = 400;
          return { error: "Amount must be greater than 0" };
        }

        const direction: PersonalLoanDirection = body.direction;
        const currency = (body.currency ?? "RON").trim().toUpperCase() || "RON";
        const loanDate = body.loanDate.trim() || new Date().toISOString().slice(0, 10);
        const dueDate = body.dueDate && body.dueDate.trim() ? body.dueDate.trim() : null;
        const title = (body.title ?? "").trim();
        const defaultCardId = normalizeCardId(body.defaultCardId);

        if (defaultCardId && !(await cardExists(defaultCardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.defaultCategoryId && !(await categoryExists(body.defaultCategoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }

        const txType = getInitialTransactionType(direction);
        const categoryId = await resolvePersonalLoanCategoryId(
          budgetId,
          txType,
          body.defaultCategoryId ?? null
        );
        const defaultColor = direction === "lent" ? "#10b981" : "#f43f5e";
        const color = body.color?.trim() || defaultColor;
        const notes = (body.notes ?? "").trim();
        const now = new Date().toISOString();
        const id = newId("ploan");
        const recordInitial = body.recordInitialTransaction !== false;

        await db.execute(
          `INSERT INTO personal_loans (
            id, budget_id, direction, person_name, title, principal, currency,
            loan_date, due_date, status, settled_date, default_card_id, default_category_id,
            initial_transaction_id, color, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open', NULL, $10, $11, NULL, $12, $13, $14, $15)`,
          [
            id,
            budgetId,
            direction,
            personName,
            title,
            principal,
            currency,
            loanDate,
            dueDate,
            defaultCardId,
            categoryId,
            color,
            notes,
            now,
            now,
          ]
        );

        if (recordInitial) {
          const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
            await normalizeToRon(
              db,
              principal,
              currency,
              body.amountRon,
              body.exchangeRate,
              loanDate
            );
          const commissionRon = round2(body.commissionRon ?? 0);
          const totalRon = computeTotalRon(txType, amountRon, commissionRon);
          const txId = newId("tx");
          const description = buildInitialTransactionDescription(direction, personName, title);

          await db.execute(
            `INSERT INTO transactions (
              id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
              original_amount, original_currency, amount_ron, exchange_rate,
              exchange_rate_source, exchange_rate_date,
              commission_ron, total_ron, source, reconciliation_status,
              receipt_id, bank_entry_id, loan_id, loan_installment_id, loan_prepayment_id,
              personal_loan_id, personal_loan_payment_id,
              notes, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'manual', 'unmatched', NULL, NULL, NULL, NULL, NULL, $18, NULL, $19, $20, $21)`,
            [
              txId,
              budgetId,
              auth!.user.id,
              txType,
              loanDate,
              description,
              personName,
              categoryId,
              defaultCardId,
              principal,
              currency,
              amountRon,
              exchangeRate,
              exchangeRateSource,
              exchangeRateDate,
              commissionRon,
              totalRon,
              id,
              notes,
              now,
              now,
            ]
          );

          await db.execute(
            "UPDATE personal_loans SET initial_transaction_id = $1 WHERE id = $2 AND budget_id = $3",
            [txId, id, budgetId]
          );
        }

        set.status = 201;
        return getPersonalLoanDetail(id, budgetId);
      },
      {
        body: t.Object({
          direction: t.Union([t.Literal("lent"), t.Literal("borrowed")]),
          personName: t.String({ minLength: 1 }),
          title: t.Optional(t.String()),
          principal: t.Number({ minimum: 0.01 }),
          currency: t.Optional(t.String()),
          loanDate: t.String({ minLength: 4 }),
          dueDate: t.Optional(t.Nullable(t.String())),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          recordInitialTransaction: t.Optional(t.Boolean()),
          color: t.Optional(t.String()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .patch(
      "/api/personal-loans/:id",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<PersonalLoanRow>(
          "SELECT * FROM personal_loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Personal loan not found" };
        }

        const personName =
          body.personName !== undefined ? body.personName.trim() : existing.person_name;
        if (!personName) {
          set.status = 400;
          return { error: "Person name is required" };
        }

        const nextPrincipal =
          body.principal !== undefined ? round2(body.principal) : round2(Number(existing.principal));
        if (!Number.isFinite(nextPrincipal) || nextPrincipal <= 0) {
          set.status = 400;
          return { error: "Amount must be greater than 0" };
        }

        const agg = await db.queryOne<{ repaid: number }>(
          "SELECT COALESCE(SUM(amount), 0) as repaid FROM personal_loan_payments WHERE personal_loan_id = $1",
          [existing.id]
        );
        const repaidAmount = round2(Number(agg?.repaid) || 0);
        if (nextPrincipal + 0.005 < repaidAmount) {
          set.status = 400;
          return {
            error: `Principal (${nextPrincipal.toFixed(2)}) cannot be less than already repaid amount (${repaidAmount.toFixed(2)})`,
          };
        }

        const nextDefaultCardId =
          body.defaultCardId !== undefined
            ? normalizeCardId(body.defaultCardId)
            : existing.default_card_id;
        if (nextDefaultCardId && !(await cardExists(nextDefaultCardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }

        const nextDefaultCategoryId =
          body.defaultCategoryId !== undefined
            ? body.defaultCategoryId || null
            : existing.default_category_id;
        if (nextDefaultCategoryId && !(await categoryExists(nextDefaultCategoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }

        const nextTitle = body.title !== undefined ? body.title.trim() : existing.title;
        const nextLoanDate =
          body.loanDate !== undefined && body.loanDate.trim()
            ? body.loanDate.trim()
            : existing.loan_date;
        const nextDueDate =
          body.dueDate !== undefined
            ? body.dueDate && body.dueDate.trim()
              ? body.dueDate.trim()
              : null
            : existing.due_date;
        const nextColor =
          body.color !== undefined && body.color.trim() ? body.color.trim() : existing.color;
        const nextNotes = body.notes !== undefined ? body.notes.trim() : existing.notes;
        const now = new Date().toISOString();

        await db.execute(
          `UPDATE personal_loans SET
            person_name = $1,
            title = $2,
            principal = $3,
            loan_date = $4,
            due_date = $5,
            default_card_id = $6,
            default_category_id = $7,
            color = $8,
            notes = $9,
            updated_at = $10
           WHERE id = $11 AND budget_id = $12`,
          [
            personName,
            nextTitle,
            nextPrincipal,
            nextLoanDate,
            nextDueDate,
            nextDefaultCardId,
            nextDefaultCategoryId,
            nextColor,
            nextNotes,
            now,
            existing.id,
            budgetId,
          ]
        );

        await recomputePersonalLoanStatus(existing.id, budgetId);
        return getPersonalLoanDetail(existing.id, budgetId);
      },
      {
        body: t.Object({
          personName: t.Optional(t.String()),
          title: t.Optional(t.String()),
          principal: t.Optional(t.Number({ minimum: 0.01 })),
          loanDate: t.Optional(t.String()),
          dueDate: t.Optional(t.Nullable(t.String())),
          defaultCardId: t.Optional(t.Nullable(t.String())),
          defaultCategoryId: t.Optional(t.Nullable(t.String())),
          color: t.Optional(t.String()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/personal-loans/:id/payments",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const loan = await db.queryOne<PersonalLoanRow>(
          "SELECT * FROM personal_loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!loan) {
          set.status = 404;
          return { error: "Personal loan not found" };
        }
        if (loan.status !== "open") {
          set.status = 400;
          return { error: `Cannot record repayment on a ${loan.status} item` };
        }

        const agg = await db.queryOne<{ repaid: number }>(
          "SELECT COALESCE(SUM(amount), 0) as repaid FROM personal_loan_payments WHERE personal_loan_id = $1",
          [loan.id]
        );
        const repaidBefore = round2(Number(agg?.repaid) || 0);
        const remainingBefore = round2(Math.max(0, Number(loan.principal) - repaidBefore));
        const requestedAmount = round2(body.amount);

        if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
          set.status = 400;
          return { error: "Repayment amount must be greater than 0" };
        }
        if (requestedAmount > remainingBefore + 0.01) {
          set.status = 400;
          return {
            error: `Repayment amount (${requestedAmount.toFixed(2)}) exceeds remaining balance (${remainingBefore.toFixed(2)})`,
          };
        }

        const appliedAmount = round2(Math.min(requestedAmount, remainingBefore));
        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : loan.default_card_id;
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }

        const txType = getRepaymentTransactionType(loan.direction);
        const categoryId = await resolvePersonalLoanCategoryId(
          budgetId,
          txType,
          body.categoryId !== undefined ? body.categoryId : null
        );
        const paymentDate =
          body.paymentDate?.trim() || new Date().toISOString().slice(0, 10);
        const commissionRon = round2(body.commissionRon ?? 0);
        const notes = (body.notes ?? "").trim();
        const now = new Date().toISOString();
        const paymentId = newId("plpay");
        const recordTx = body.recordTransaction !== false;
        let txId: string | null = null;

        if (recordTx) {
          const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
            await normalizeToRon(
              db,
              appliedAmount,
              loan.currency,
              body.amountRon,
              body.exchangeRate,
              paymentDate
            );
          const totalRon = computeTotalRon(txType, amountRon, commissionRon);
          txId = newId("tx");
          const description = buildRepaymentTransactionDescription(
            loan.direction,
            loan.person_name,
            loan.title
          );

          await db.execute(
            `INSERT INTO transactions (
              id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
              original_amount, original_currency, amount_ron, exchange_rate,
              exchange_rate_source, exchange_rate_date,
              commission_ron, total_ron, source, reconciliation_status,
              receipt_id, bank_entry_id, loan_id, loan_installment_id, loan_prepayment_id,
              personal_loan_id, personal_loan_payment_id,
              notes, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'manual', 'unmatched', NULL, NULL, NULL, NULL, NULL, $18, $19, $20, $21, $22)`,
            [
              txId,
              budgetId,
              auth!.user.id,
              txType,
              paymentDate,
              description,
              loan.person_name,
              categoryId,
              cardId,
              appliedAmount,
              loan.currency,
              amountRon,
              exchangeRate,
              exchangeRateSource,
              exchangeRateDate,
              commissionRon,
              totalRon,
              loan.id,
              paymentId,
              notes,
              now,
              now,
            ]
          );
        }

        await db.execute(
          `INSERT INTO personal_loan_payments (
            id, personal_loan_id, payment_date, amount, card_id, category_id,
            commission_ron, transaction_id, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            paymentId,
            loan.id,
            paymentDate,
            appliedAmount,
            cardId,
            categoryId,
            commissionRon,
            txId,
            notes,
            now,
          ]
        );

        await recomputePersonalLoanStatus(loan.id, budgetId);

        const detail = await getPersonalLoanDetail(loan.id, budgetId);
        const payment = detail?.payments.find((p) => p.id === paymentId) ?? null;
        const transaction = txId ? await getTransactionById(txId, budgetId) : null;
        return {
          ...detail,
          payment,
          transaction,
        };
      },
      {
        body: t.Object({
          amount: t.Number({ minimum: 0.01 }),
          paymentDate: t.Optional(t.String()),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          recordTransaction: t.Optional(t.Boolean()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete(
      "/api/personal-loans/:id/payments/:paymentId",
      async ({ auth, params, set }) => {
        const budgetId = auth!.activeBudget.id;
        const loan = await db.queryOne<{ id: string }>(
          "SELECT id FROM personal_loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!loan) {
          set.status = 404;
          return { error: "Personal loan not found" };
        }
        const payment = await db.queryOne<PersonalLoanPaymentRow>(
          "SELECT * FROM personal_loan_payments WHERE id = $1 AND personal_loan_id = $2",
          [params.paymentId, params.id]
        );
        if (!payment) {
          set.status = 404;
          return { error: "Repayment not found" };
        }

        if (payment.transaction_id) {
          await db.execute(
            "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
            [payment.transaction_id, budgetId]
          );
          await db.execute("DELETE FROM transactions WHERE id = $1 AND budget_id = $2", [
            payment.transaction_id,
            budgetId,
          ]);
        }

        await db.execute(
          "DELETE FROM personal_loan_payments WHERE id = $1 AND personal_loan_id = $2",
          [payment.id, loan.id]
        );
        await recomputePersonalLoanStatus(loan.id, budgetId);
        return getPersonalLoanDetail(loan.id, budgetId);
      }
    )
    .post(
      "/api/personal-loans/:id/status",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<PersonalLoanRow>(
          "SELECT * FROM personal_loans WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Personal loan not found" };
        }

        const now = new Date().toISOString();
        if (body.status === "forgiven") {
          if (existing.status !== "open") {
            set.status = 400;
            return { error: `Only open items can be forgiven (current: ${existing.status})` };
          }
          const settledDate =
            body.settledDate && body.settledDate.trim()
              ? body.settledDate.trim()
              : now.slice(0, 10);
          const nextNotes =
            body.notes !== undefined ? body.notes.trim() : existing.notes;
          await db.execute(
            `UPDATE personal_loans SET status = 'forgiven', settled_date = $1, notes = $2, updated_at = $3
             WHERE id = $4 AND budget_id = $5`,
            [settledDate, nextNotes, now, existing.id, budgetId]
          );
          return getPersonalLoanDetail(existing.id, budgetId);
        }

        if (existing.status !== "forgiven") {
          set.status = 400;
          return { error: "Only forgiven items can be reopened" };
        }
        await recomputePersonalLoanStatus(existing.id, budgetId, true);
        return getPersonalLoanDetail(existing.id, budgetId);
      },
      {
        body: t.Object({
          status: t.Union([t.Literal("forgiven"), t.Literal("open")]),
          settledDate: t.Optional(t.Nullable(t.String())),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/personal-loans/:id", async ({ auth, params, query, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM personal_loans WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Personal loan not found" };
      }

      const keepTransactions = query.keepTransactions === "true";
      if (keepTransactions) {
        await db.execute(
          "UPDATE transactions SET personal_loan_id = NULL, personal_loan_payment_id = NULL WHERE personal_loan_id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
      } else {
        const linkedTxs = await db.queryAll<{ id: string }>(
          "SELECT id FROM transactions WHERE personal_loan_id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        for (const tx of linkedTxs) {
          await db.execute(
            "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
            [tx.id, budgetId]
          );
        }
        await db.execute(
          "DELETE FROM transactions WHERE personal_loan_id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
      }

      await db.execute("DELETE FROM personal_loans WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
      return { deleted: true };
    })

    // ---------------- Recurring Expenses & Income ----------------
    .get("/api/recurring-expenses", async ({ auth, query }) => {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const targetMonth =
        query.month && parseYearMonth(query.month) ? query.month : currentMonth;
      const flowTypeFilter: RecurringFlowType | undefined =
        query.type === "income" || query.type === "expense" ? query.type : undefined;
      return listRecurringEnriched(auth!.activeBudget.id, targetMonth, flowTypeFilter);
    })
    .get("/api/recurring-expenses/:id", async ({ auth, params, query, set }) => {
      const detail = await getRecurringDetail(params.id, auth!.activeBudget.id, query.month);
      if (!detail) {
        set.status = 404;
        return { error: "Recurring rule not found" };
      }
      return detail;
    })
    .post(
      "/api/recurring-expenses",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const name = body.name.trim();
        if (!name) {
          set.status = 400;
          return { error: "Recurring rule name is required" };
        }
        const defaultCardId = normalizeCardId(body.defaultCardId);
        if (defaultCardId && !(await cardExists(defaultCardId, budgetId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        if (body.defaultCategoryId && !(await categoryExists(body.defaultCategoryId, budgetId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }
        const flowType: RecurringFlowType = body.type === "income" ? "income" : "expense";
        const expenseType: RecurringExpenseType =
          body.expenseType ?? (flowType === "income" ? "other" : "subscription");
        const incomeType: RecurringIncomeType = body.incomeType ?? "salary";
        const defaultCategoryId =
          body.defaultCategoryId === null
            ? null
            : await resolveRecurringCategoryId(
                budgetId,
                flowType,
                expenseType,
                incomeType,
                body.defaultCategoryId
              );
        const frequency: RecurringFrequency = body.frequency ?? "monthly";
        const billingDay = Math.min(31, Math.max(1, Math.floor(body.billingDay ?? 1)));
        const currency = (body.currency ?? "RON").trim().toUpperCase() || "RON";
        const amount = round2(body.amount);
        const isVariable = body.isVariable ? 1 : 0;
        const isActive = body.isActive === false ? 0 : 1;
        const canBePostponed = flowType === "expense" && body.canBePostponed ? 1 : 0;
        const maxPostponeDays =
          canBePostponed === 1 && body.maxPostponeDays !== null && body.maxPostponeDays !== undefined
            ? Math.max(1, Math.floor(body.maxPostponeDays))
            : null;
        const endDate = body.endDate && body.endDate.trim() ? body.endDate.trim() : null;
        if (endDate && endDate < body.startDate) {
          set.status = 400;
          return { error: "End date must be on or after start date" };
        }
        const color = (body.color ?? (flowType === "income" ? "#10b981" : "#6366f1")).trim();
        const now = new Date().toISOString();
        const id = newId("rec");

        await db.execute(
          `INSERT INTO recurring_expenses (
            id, budget_id, type, name, merchant, expense_type, income_type, is_variable, amount, currency,
            frequency, billing_day, start_date, end_date, is_active,
            default_category_id, default_card_id, can_be_postponed, max_postpone_days,
            color, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
          [
            id,
            budgetId,
            flowType,
            name,
            (body.merchant ?? "").trim(),
            expenseType,
            incomeType,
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
            canBePostponed,
            maxPostponeDays,
            color,
            (body.notes ?? "").trim(),
            now,
            now,
          ]
        );

        return getRecurringDetail(id, budgetId);
      },
      {
        body: t.Object({
          type: t.Optional(t.Union([t.Literal("income"), t.Literal("expense")])),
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
          incomeType: t.Optional(
            t.Union([
              t.Literal("salary"),
              t.Literal("freelance"),
              t.Literal("bonus"),
              t.Literal("rental"),
              t.Literal("dividend"),
              t.Literal("pension"),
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
          canBePostponed: t.Optional(t.Boolean()),
          maxPostponeDays: t.Optional(t.Nullable(t.Integer({ minimum: 1 }))),
          color: t.Optional(t.String({ minLength: 3 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .patch(
      "/api/recurring-expenses/:id",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Recurring rule not found" };
        }
        if (body.name !== undefined && body.name.trim().length === 0) {
          set.status = 400;
          return { error: "Name cannot be empty" };
        }
        const nextCardId =
          body.defaultCardId !== undefined
            ? normalizeCardId(body.defaultCardId)
            : existing.default_card_id;
        if (nextCardId && !(await cardExists(nextCardId, budgetId))) {
          set.status = 400;
          return { error: "Default card not found" };
        }
        if (body.defaultCategoryId && !(await categoryExists(body.defaultCategoryId, budgetId))) {
          set.status = 400;
          return { error: "Default category not found" };
        }

        const existingType: RecurringFlowType =
          existing.type === "income" ? "income" : "expense";
        const nextType: RecurringFlowType = body.type ?? existingType;
        const nextName = body.name !== undefined ? body.name.trim() : existing.name;
        const nextMerchant =
          body.merchant !== undefined ? body.merchant.trim() : existing.merchant;
        const nextExpenseType = body.expenseType ?? existing.expense_type;
        const nextIncomeType: RecurringIncomeType =
          body.incomeType ?? existing.income_type ?? "salary";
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
        let nextCategoryId =
          body.defaultCategoryId !== undefined
            ? body.defaultCategoryId
            : existing.default_category_id;
        if (
          body.defaultCategoryId === undefined &&
          nextType !== existingType &&
          existing.default_category_id
        ) {
          const existingCat = await db.queryOne<{ type: "income" | "expense" }>(
            "SELECT type FROM categories WHERE id = $1 AND budget_id = $2",
            [existing.default_category_id, budgetId]
          );
          if (existingCat && existingCat.type !== nextType) {
            nextCategoryId = await resolveRecurringCategoryId(
              budgetId,
              nextType,
              nextExpenseType,
              nextIncomeType
            );
          }
        }
        const nextColor = body.color !== undefined ? body.color.trim() : existing.color;
        const nextNotes = body.notes !== undefined ? body.notes.trim() : existing.notes;
        const nextCanBePostponed =
          nextType === "income"
            ? 0
            : body.canBePostponed !== undefined
              ? body.canBePostponed
                ? 1
                : 0
              : existing.can_be_postponed;
        const nextMaxPostponeDays =
          nextType === "income" || nextCanBePostponed === 0
            ? null
            : body.maxPostponeDays !== undefined
              ? body.maxPostponeDays !== null
                ? Math.max(1, Math.floor(body.maxPostponeDays))
                : null
              : existing.max_postpone_days;

        const scheduleChanged =
          nextStartDate !== existing.start_date ||
          nextEndDate !== existing.end_date ||
          nextFrequency !== existing.frequency ||
          nextBillingDay !== Number(existing.billing_day) ||
          nextIsActive !== Number(existing.is_active);

        const now = new Date().toISOString();
        await db.execute(
          `UPDATE recurring_expenses SET
            type = $1, name = $2, merchant = $3, expense_type = $4, income_type = $5, is_variable = $6,
            amount = $7, currency = $8, frequency = $9, billing_day = $10,
            start_date = $11, end_date = $12, is_active = $13,
            default_category_id = $14, default_card_id = $15, can_be_postponed = $16, max_postpone_days = $17,
            color = $18, notes = $19, updated_at = $20
           WHERE id = $21 AND budget_id = $22`,
          [
            nextType,
            nextName,
            nextMerchant,
            nextExpenseType,
            nextIncomeType,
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
            nextCanBePostponed,
            nextMaxPostponeDays,
            nextColor,
            nextNotes,
            now,
            params.id,
            budgetId,
          ]
        );

        if (scheduleChanged) {
          // Only delete unconfirmed simulated occurrences; billed & skipped occurrences stay untouched!
          await db.execute(
            "DELETE FROM recurring_occurrences WHERE recurring_expense_id = $1 AND status = 'simulated'",
            [params.id]
          );
        }

        return getRecurringDetail(params.id, budgetId);
      },
      {
        body: t.Object({
          type: t.Optional(t.Union([t.Literal("income"), t.Literal("expense")])),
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
          incomeType: t.Optional(
            t.Union([
              t.Literal("salary"),
              t.Literal("freelance"),
              t.Literal("bonus"),
              t.Literal("rental"),
              t.Literal("dividend"),
              t.Literal("pension"),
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
          canBePostponed: t.Optional(t.Boolean()),
          maxPostponeDays: t.Optional(t.Nullable(t.Integer({ minimum: 1 }))),
          color: t.Optional(t.String({ minLength: 3 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/recurring-expenses/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Recurring rule not found" };
      }
      await db.execute("DELETE FROM recurring_expenses WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
      return { deleted: true };
    })
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/confirm",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const rule = await db.queryOne<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring rule not found" };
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
          return { error: "Occurrence is already confirmed" };
        }

        const flowType: RecurringFlowType = rule.type === "income" ? "income" : "expense";
        const shouldSettle = body.settle !== false;
        if (flowType === "income" && !shouldSettle) {
          set.status = 400;
          return { error: "Only recurring expenses can be confirmed as unsettled" };
        }
        if (!shouldSettle && !rule.can_be_postponed) {
          set.status = 400;
          return { error: "This recurring payment is marked as cannot be postponed/delayed" };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : rule.default_card_id;
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }
        const categoryId =
          body.categoryId !== undefined
            ? body.categoryId
            : await resolveRecurringCategoryId(
                budgetId,
                flowType,
                rule.expense_type,
                rule.income_type ?? "salary",
                rule.default_category_id
              );

        const now = new Date().toISOString();
        const billedDate = body.billedDate?.trim() || occ.due_date;
        const originalAmount = round2(
          body.amount !== undefined ? body.amount : Number(rule.amount)
        );
        const commissionRon = round2(body.commissionRon ?? 0);
        const notes = (body.notes ?? occ.notes ?? rule.notes ?? "").trim();

        if (!shouldSettle) {
          await db.execute(
            `UPDATE recurring_occurrences SET
              status = 'billed',
              billed_amount = $1,
              billed_date = $2,
              settled_date = NULL,
              transaction_id = NULL,
              billed_card_id = $3,
              billed_category_id = $4,
              billed_commission_ron = $5,
              notes = $6,
              updated_at = $7
             WHERE id = $8`,
            [originalAmount, billedDate, cardId, categoryId, commissionRon, notes, now, occ.id]
          );

          return {
            ...(await getRecurringDetail(rule.id, budgetId)),
            transaction: null,
          };
        }

        const settledDate = body.settledDate?.trim() || billedDate;
        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(
            db,
            originalAmount,
            rule.currency,
            body.amountRon,
            body.exchangeRate,
            settledDate
          );
        const totalRon = computeTotalRon(flowType, amountRon, commissionRon);
        const txId = newId("tx");

        await db.execute(
          `INSERT INTO transactions (
            id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, recurring_expense_id, recurring_occurrence_id,
            notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'manual', 'unmatched', NULL, NULL, $18, $19, $20, $21, $22)`,
          [
            txId,
            budgetId,
            auth!.user.id,
            flowType,
            settledDate,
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
            settled_date = $3,
            transaction_id = $4,
            billed_card_id = $5,
            billed_category_id = $6,
            billed_commission_ron = $7,
            notes = $8,
            updated_at = $9
           WHERE id = $10`,
          [
            originalAmount,
            billedDate,
            settledDate,
            txId,
            cardId,
            categoryId,
            commissionRon,
            notes,
            now,
            occ.id,
          ]
        );

        return {
          ...(await getRecurringDetail(rule.id, budgetId)),
          transaction: await getTransactionById(txId, budgetId),
        };
      },
      {
        body: t.Object({
          amount: t.Optional(t.Number({ minimum: 0.01 })),
          billedDate: t.Optional(t.String()),
          settledDate: t.Optional(t.String()),
          settle: t.Optional(t.Boolean()),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .patch(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/bill",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const rule = await db.queryOne<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring rule not found" };
        }
        const occ = await db.queryOne<RecurringOccurrenceRow>(
          "SELECT * FROM recurring_occurrences WHERE id = $1 AND recurring_expense_id = $2",
          [params.occurrenceId, params.id]
        );
        if (!occ) {
          set.status = 404;
          return { error: "Occurrence not found" };
        }
        if (occ.status !== "billed" || occ.transaction_id) {
          set.status = 400;
          return { error: "Only billed unsettled occurrences can be edited via bill endpoint" };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : occ.billed_card_id;
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }
        const categoryId =
          body.categoryId !== undefined ? body.categoryId : occ.billed_category_id;
        const originalAmount =
          body.amount !== undefined
            ? round2(body.amount)
            : round2(Number(occ.billed_amount ?? rule.amount));
        const billedDate = body.billedDate?.trim() || occ.billed_date || occ.due_date;
        const commissionRon =
          body.commissionRon !== undefined
            ? round2(body.commissionRon)
            : round2(Number(occ.billed_commission_ron ?? 0));
        const notes = body.notes !== undefined ? body.notes.trim() : occ.notes;
        const now = new Date().toISOString();

        await db.execute(
          `UPDATE recurring_occurrences SET
            billed_amount = $1,
            billed_date = $2,
            billed_card_id = $3,
            billed_category_id = $4,
            billed_commission_ron = $5,
            notes = $6,
            updated_at = $7
           WHERE id = $8`,
          [originalAmount, billedDate, cardId, categoryId, commissionRon, notes, now, occ.id]
        );

        return getRecurringDetail(rule.id, budgetId);
      },
      {
        body: t.Object({
          amount: t.Optional(t.Number({ minimum: 0.01 })),
          billedDate: t.Optional(t.String()),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/settle",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const rule = await db.queryOne<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring rule not found" };
        }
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
          return { error: "Occurrence must be billed before settling" };
        }
        if (occ.transaction_id) {
          set.status = 400;
          return { error: "Occurrence is already settled" };
        }

        const flowType: RecurringFlowType = rule.type === "income" ? "income" : "expense";
        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : occ.billed_card_id;
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }
        const categoryId =
          body.categoryId !== undefined
            ? body.categoryId
            : (occ.billed_category_id ??
              (await resolveRecurringCategoryId(
                budgetId,
                flowType,
                rule.expense_type,
                rule.income_type ?? "salary",
                rule.default_category_id
              )));

        const now = new Date().toISOString();
        const settledDate = body.settledDate?.trim() || new Date().toISOString().slice(0, 10);
        const originalAmount = round2(
          body.amount !== undefined
            ? body.amount
            : Number(occ.billed_amount ?? rule.amount)
        );
        const commissionRon = round2(
          body.commissionRon !== undefined
            ? body.commissionRon
            : Number(occ.billed_commission_ron ?? 0)
        );
        const notes = (body.notes ?? occ.notes ?? rule.notes ?? "").trim();

        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(
            db,
            originalAmount,
            rule.currency,
            body.amountRon,
            body.exchangeRate,
            settledDate
          );
        const totalRon = computeTotalRon(flowType, amountRon, commissionRon);
        const txId = newId("tx");

        await db.execute(
          `INSERT INTO transactions (
            id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, recurring_expense_id, recurring_occurrence_id,
            notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'manual', 'unmatched', NULL, NULL, $18, $19, $20, $21, $22)`,
          [
            txId,
            budgetId,
            auth!.user.id,
            flowType,
            settledDate,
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
            billed_amount = $1,
            settled_date = $2,
            transaction_id = $3,
            billed_card_id = $4,
            billed_category_id = $5,
            billed_commission_ron = $6,
            notes = $7,
            updated_at = $8
           WHERE id = $9`,
          [
            originalAmount,
            settledDate,
            txId,
            cardId,
            categoryId,
            commissionRon,
            notes,
            now,
            occ.id,
          ]
        );

        return {
          ...(await getRecurringDetail(rule.id, budgetId)),
          transaction: await getTransactionById(txId, budgetId),
        };
      },
      {
        body: t.Object({
          settledDate: t.Optional(t.String()),
          amount: t.Optional(t.Number({ minimum: 0.01 })),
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
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/unsettle",
      async ({ auth, params, set }) => {
        const budgetId = auth!.activeBudget.id;
        const rule = await db.queryOne<RecurringExpenseRow>(
          "SELECT * FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring rule not found" };
        }
        if (rule.type === "income") {
          set.status = 400;
          return { error: "Only recurring expenses can be marked as unsettled" };
        }
        const occ = await db.queryOne<RecurringOccurrenceRow>(
          "SELECT * FROM recurring_occurrences WHERE id = $1 AND recurring_expense_id = $2",
          [params.occurrenceId, params.id]
        );
        if (!occ) {
          set.status = 404;
          return { error: "Occurrence not found" };
        }
        if (occ.status !== "billed" || !occ.transaction_id) {
          set.status = 400;
          return { error: "Occurrence is not currently settled" };
        }

        const existingTx = await db.queryOne<{
          original_amount: number;
          card_id: string | null;
          category_id: string | null;
          commission_ron: number;
          notes: string;
        }>(
          "SELECT original_amount, card_id, category_id, commission_ron, notes FROM transactions WHERE id = $1 AND budget_id = $2",
          [occ.transaction_id, budgetId]
        );

        await db.execute(
          "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
          [occ.transaction_id, budgetId]
        );
        await db.execute("DELETE FROM transactions WHERE id = $1 AND budget_id = $2", [
          occ.transaction_id,
          budgetId,
        ]);

        const now = new Date().toISOString();
        const billedAmount =
          existingTx !== null
            ? round2(Number(existingTx.original_amount))
            : occ.billed_amount !== null
              ? round2(Number(occ.billed_amount))
              : round2(Number(rule.amount));
        const billedCardId = existingTx ? existingTx.card_id : occ.billed_card_id;
        const billedCategoryId = existingTx ? existingTx.category_id : occ.billed_category_id;
        const billedCommissionRon = existingTx
          ? round2(Number(existingTx.commission_ron))
          : round2(Number(occ.billed_commission_ron ?? 0));
        const notes = existingTx ? existingTx.notes : occ.notes;

        await db.execute(
          `UPDATE recurring_occurrences SET
            status = 'billed',
            billed_amount = $1,
            settled_date = NULL,
            transaction_id = NULL,
            billed_card_id = $2,
            billed_category_id = $3,
            billed_commission_ron = $4,
            notes = $5,
            updated_at = $6
           WHERE id = $7`,
          [billedAmount, billedCardId, billedCategoryId, billedCommissionRon, notes, now, occ.id]
        );

        return getRecurringDetail(params.id, budgetId);
      }
    )
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/unconfirm",
      async ({ auth, params, set }) => {
        const budgetId = auth!.activeBudget.id;
        const rule = await db.queryOne<{ id: string }>(
          "SELECT id FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring rule not found" };
        }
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
            "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
            [occ.transaction_id, budgetId]
          );
          await db.execute("DELETE FROM transactions WHERE id = $1 AND budget_id = $2", [
            occ.transaction_id,
            budgetId,
          ]);
        }

        const now = new Date().toISOString();
        await db.execute(
          `UPDATE recurring_occurrences SET
            status = 'simulated',
            billed_amount = NULL,
            billed_date = NULL,
            settled_date = NULL,
            billed_card_id = NULL,
            billed_category_id = NULL,
            billed_commission_ron = 0,
            transaction_id = NULL,
            updated_at = $1
           WHERE id = $2`,
          [now, occ.id]
        );

        return getRecurringDetail(params.id, budgetId);
      }
    )
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/skip",
      async ({ auth, params, set }) => {
        const budgetId = auth!.activeBudget.id;
        const rule = await db.queryOne<{ id: string }>(
          "SELECT id FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring rule not found" };
        }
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
        return getRecurringDetail(params.id, budgetId);
      }
    )
    .post(
      "/api/recurring-expenses/:id/occurrences/:occurrenceId/unskip",
      async ({ auth, params, set }) => {
        const budgetId = auth!.activeBudget.id;
        const rule = await db.queryOne<{ id: string }>(
          "SELECT id FROM recurring_expenses WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!rule) {
          set.status = 404;
          return { error: "Recurring rule not found" };
        }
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
        return getRecurringDetail(params.id, budgetId);
      }
    )

    // ---------------- Transactions ----------------
    .get("/api/transactions", async ({ auth, query }) => {
      const budgetId = auth!.activeBudget.id;
      const includePlanned = query.includePlanned !== "false" && query.status !== "matched";
      const validMonth = query.month && parseYearMonth(query.month) ? query.month : null;
      const validFromMonth =
        query.fromMonth && parseYearMonth(query.fromMonth) ? query.fromMonth : null;
      const validToMonth = query.toMonth && parseYearMonth(query.toMonth) ? query.toMonth : null;

      if (includePlanned) {
        let targetMonth =
          validToMonth ?? validMonth ?? validFromMonth ?? new Date().toISOString().slice(0, 7);
        if (validFromMonth && validToMonth && validFromMonth > validToMonth) {
          targetMonth = validFromMonth;
        }
        await ensureRecurringOccurrencesUpTo(budgetId, targetMonth);
      }

      const { rows } = await loadDynamicTimeline(budgetId, includePlanned);

      const filtered = rows.filter((t) => {
        if (query.month && !t.date.startsWith(query.month)) return false;
        const txMonth = t.date.slice(0, 7);
        if (validFromMonth && txMonth < validFromMonth) return false;
        if (validToMonth && txMonth > validToMonth) return false;
        if (query.type && (query.type === "income" || query.type === "expense") && t.type !== query.type) {
          return false;
        }
        if (query.categoryId && t.category_id !== query.categoryId) return false;
        if (query.cardId) {
          if (query.cardId === "unassigned") {
            if (t.card_id !== null) return false;
          } else if (t.card_id !== query.cardId) {
            return false;
          }
        }
        if (query.status === "unsettled") {
          if (!t.is_unsettled) return false;
        } else if (
          query.status &&
          (query.status === "matched" || query.status === "unmatched") &&
          t.reconciliation_status !== query.status
        ) {
          return false;
        }
        if (query.search) {
          const needle = query.search.toLowerCase();
          const hit =
            t.description.toLowerCase().includes(needle) ||
            t.merchant.toLowerCase().includes(needle) ||
            t.notes.toLowerCase().includes(needle) ||
            (t.card_name ?? "").toLowerCase().includes(needle);
          if (!hit) return false;
        }
        return true;
      });

      filtered.sort((a, b) => {
        if (a.date !== b.date) return a.date > b.date ? -1 : 1;
        if (a.created_at !== b.created_at) return a.created_at > b.created_at ? -1 : 1;
        if (a.id !== b.id) return a.id > b.id ? -1 : 1;
        return 0;
      });

      return filtered;
    })
    .post(
      "/api/transactions",
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        if (body.isUnsettled && body.type !== "expense") {
          set.status = 400;
          return { error: "Only expenses can be marked as unsettled" };
        }
        const cardId = normalizeCardId(body.cardId);
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }

        const id = newId("tx");
        const now = new Date().toISOString();
        const isUnsettled = body.isUnsettled ? 1 : 0;
        const billedDate = isUnsettled ? body.date : null;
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
            id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, is_unsettled, billed_date, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'unmatched', NULL, NULL, $19, $20, $21, $22, $23)`,
          [
            id,
            budgetId,
            auth!.user.id,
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
            isUnsettled,
            billedDate,
            (body.notes ?? "").trim(),
            now,
            now,
          ]
        );

        return getTransactionById(id, budgetId);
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
          isUnsettled: t.Optional(t.Boolean()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .patch(
      "/api/transactions/:id",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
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
          reconciliation_status: "unmatched" | "matched";
          bank_entry_id: string | null;
          recurring_occurrence_id: string | null;
          is_unsettled: number;
          billed_date: string | null;
          notes: string;
        }>("SELECT * FROM transactions WHERE id = $1 AND budget_id = $2", [params.id, budgetId]);

        if (!existing) {
          set.status = 404;
          return { error: "Transaction not found" };
        }

        if (body.description !== undefined && body.description.trim().length === 0) {
          set.status = 400;
          return { error: "Description cannot be empty" };
        }

        const nextType = body.type ?? existing.type;
        const nextIsUnsettled =
          body.isUnsettled !== undefined
            ? body.isUnsettled
              ? 1
              : 0
            : Number(existing.is_unsettled ?? 0);

        if (nextIsUnsettled && nextType !== "expense") {
          set.status = 400;
          return { error: "Only expenses can be marked as unsettled" };
        }
        if (body.isUnsettled !== undefined && existing.recurring_occurrence_id) {
          set.status = 400;
          return {
            error: "Use the recurring occurrence endpoints to change settlement status for recurring expenses",
          };
        }

        const nextCardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : existing.card_id;
        if (nextCardId && !(await cardExists(nextCardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }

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

        const wasUnsettled = Number(existing.is_unsettled ?? 0) === 1;
        let nextReconciliationStatus = existing.reconciliation_status;
        let nextBankEntryId = existing.bank_entry_id;
        let nextBilledDate = existing.billed_date ?? null;

        if (!wasUnsettled && nextIsUnsettled === 1) {
          await db.execute(
            "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
            [params.id, budgetId]
          );
          nextReconciliationStatus = "unmatched";
          nextBankEntryId = null;
          nextBilledDate = nextDate;
        } else if (nextIsUnsettled === 1) {
          nextBilledDate = nextDate;
        } else if (wasUnsettled && nextIsUnsettled === 0) {
          nextBilledDate = existing.billed_date ?? existing.date;
        }

        await db.execute(
          `UPDATE transactions SET
            type = $1, date = $2, description = $3, merchant = $4, category_id = $5, card_id = $6,
            original_amount = $7, original_currency = $8, amount_ron = $9, exchange_rate = $10,
            exchange_rate_source = $11, exchange_rate_date = $12,
            commission_ron = $13, total_ron = $14,
            reconciliation_status = $15, bank_entry_id = $16,
            is_unsettled = $17, billed_date = $18, notes = $19, updated_at = $20
           WHERE id = $21 AND budget_id = $22`,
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
            nextReconciliationStatus,
            nextBankEntryId,
            nextIsUnsettled,
            nextBilledDate,
            body.notes?.trim() ?? existing.notes,
            now,
            params.id,
            budgetId,
          ]
        );

        if (existing.recurring_occurrence_id) {
          const nextCatId =
            body.categoryId !== undefined ? body.categoryId : existing.category_id;
          await db.execute(
            `UPDATE recurring_occurrences SET
              billed_amount = $1,
              billed_date = CASE WHEN billed_date IS NULL OR billed_date = settled_date THEN $2 ELSE billed_date END,
              settled_date = $2,
              billed_card_id = $3,
              billed_category_id = $4,
              billed_commission_ron = $5,
              notes = $6,
              updated_at = $7
             WHERE id = $8`,
            [
              nextOriginalAmount,
              nextDate,
              nextCardId,
              nextCatId,
              commissionRon,
              body.notes?.trim() ?? existing.notes,
              now,
              existing.recurring_occurrence_id,
            ]
          );
        }

        return getTransactionById(params.id, budgetId);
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
          isUnsettled: t.Optional(t.Boolean()),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .post("/api/transactions/:id/unsettle", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{
        id: string;
        type: "income" | "expense";
        date: string;
        recurring_occurrence_id: string | null;
        is_unsettled: number;
      }>(
        "SELECT id, type, date, recurring_occurrence_id, is_unsettled FROM transactions WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Transaction not found" };
      }
      if (existing.type !== "expense") {
        set.status = 400;
        return { error: "Only expenses can be marked as unsettled" };
      }
      if (existing.recurring_occurrence_id) {
        set.status = 400;
        return { error: "Use the recurring occurrence unsettle endpoint for recurring expenses" };
      }
      if (Number(existing.is_unsettled) === 1) {
        set.status = 400;
        return { error: "Transaction is already unsettled" };
      }

      await db.execute(
        "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );

      const now = new Date().toISOString();
      await db.execute(
        `UPDATE transactions SET
          is_unsettled = 1,
          billed_date = COALESCE(billed_date, date),
          reconciliation_status = 'unmatched',
          bank_entry_id = NULL,
          updated_at = $1
         WHERE id = $2 AND budget_id = $3`,
        [now, params.id, budgetId]
      );

      return getTransactionById(params.id, budgetId);
    })
    .post(
      "/api/transactions/:id/settle",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<{
          id: string;
          type: "income" | "expense";
          date: string;
          category_id: string | null;
          card_id: string | null;
          original_amount: number;
          original_currency: string;
          commission_ron: number;
          is_unsettled: number;
          notes: string;
        }>(
          `SELECT id, type, date, category_id, card_id, original_amount, original_currency,
                  commission_ron, is_unsettled, notes
           FROM transactions
           WHERE id = $1 AND budget_id = $2`,
          [params.id, budgetId]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Transaction not found" };
        }
        if (existing.type !== "expense") {
          set.status = 400;
          return { error: "Only expenses can be settled" };
        }
        if (!Number(existing.is_unsettled)) {
          set.status = 400;
          return { error: "Transaction is already settled" };
        }

        const settledDate = body.settledDate?.trim() || new Date().toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(settledDate)) {
          set.status = 400;
          return { error: "Settlement date must be YYYY-MM-DD" };
        }

        const nextCardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : existing.card_id;
        if (nextCardId && !(await cardExists(nextCardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }
        const nextCategoryId =
          body.categoryId !== undefined ? body.categoryId : existing.category_id;

        const nextOriginalAmount = round2(
          body.amount !== undefined ? body.amount : Number(existing.original_amount)
        );
        const nextCommissionRon = round2(
          body.commissionRon !== undefined ? body.commissionRon : Number(existing.commission_ron)
        );
        const nextNotes = (body.notes !== undefined ? body.notes : existing.notes).trim();

        const { amountRon, exchangeRate, exchangeRateSource, exchangeRateDate } =
          await normalizeToRon(
            db,
            nextOriginalAmount,
            existing.original_currency,
            body.amountRon,
            body.exchangeRate,
            settledDate
          );
        const totalRon = computeTotalRon("expense", amountRon, nextCommissionRon);
        const now = new Date().toISOString();

        await db.execute(
          `UPDATE transactions SET
            date = $1,
            billed_date = COALESCE(billed_date, date),
            is_unsettled = 0,
            card_id = $2,
            category_id = $3,
            original_amount = $4,
            amount_ron = $5,
            exchange_rate = $6,
            exchange_rate_source = $7,
            exchange_rate_date = $8,
            commission_ron = $9,
            total_ron = $10,
            notes = $11,
            updated_at = $12
           WHERE id = $13 AND budget_id = $14`,
          [
            settledDate,
            nextCardId,
            nextCategoryId,
            nextOriginalAmount,
            amountRon,
            exchangeRate,
            exchangeRateSource,
            exchangeRateDate,
            nextCommissionRon,
            totalRon,
            nextNotes,
            now,
            params.id,
            budgetId,
          ]
        );

        return getTransactionById(params.id, budgetId);
      },
      {
        body: t.Object({
          settledDate: t.Optional(t.String()),
          amount: t.Optional(t.Number({ minimum: 0.01 })),
          cardId: t.Optional(t.Nullable(t.String())),
          categoryId: t.Optional(t.Nullable(t.String())),
          amountRon: t.Optional(t.Number({ minimum: 0 })),
          exchangeRate: t.Optional(t.Number({ minimum: 0 })),
          commissionRon: t.Optional(t.Number({ minimum: 0 })),
          notes: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/transactions/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const tx = await db.queryOne<{
        id: string;
        loan_installment_id: string | null;
        recurring_occurrence_id: string | null;
        personal_loan_id: string | null;
        personal_loan_payment_id: string | null;
      }>(
        "SELECT id, loan_installment_id, recurring_occurrence_id, personal_loan_id, personal_loan_payment_id FROM transactions WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!tx) {
        set.status = 404;
        return { error: "Transaction not found" };
      }
      if (tx.loan_installment_id) {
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
      if (tx.recurring_occurrence_id) {
        const now = new Date().toISOString();
        await db.execute(
          `UPDATE recurring_occurrences SET
            status = 'simulated',
            billed_amount = NULL,
            billed_date = NULL,
            settled_date = NULL,
            billed_card_id = NULL,
            billed_category_id = NULL,
            billed_commission_ron = 0,
            transaction_id = NULL,
            updated_at = $1
           WHERE id = $2`,
          [now, tx.recurring_occurrence_id]
        );
      }
      if (tx.personal_loan_payment_id) {
        await db.execute("DELETE FROM personal_loan_payments WHERE id = $1", [
          tx.personal_loan_payment_id,
        ]);
        if (tx.personal_loan_id) {
          await recomputePersonalLoanStatus(tx.personal_loan_id, budgetId);
        }
      } else if (tx.personal_loan_id) {
        const now = new Date().toISOString();
        await db.execute(
          "UPDATE personal_loans SET initial_transaction_id = NULL, updated_at = $1 WHERE id = $2 AND initial_transaction_id = $3 AND budget_id = $4",
          [now, tx.personal_loan_id, tx.id, budgetId]
        );
      }
      await db.execute(
        "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE matched_transaction_id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      await db.execute("DELETE FROM transactions WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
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
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const cardId = normalizeCardId(body.cardId);
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        const rawBytes = new TextEncoder().encode(body.csvText);
        return processBankStatementImport({
          budgetId,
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
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const file = body.file;
        if (!file) {
          set.status = 400;
          return { error: "Missing bank statement file" };
        }
        const cardId = normalizeCardId(body.cardId);
        if (cardId && !(await cardExists(cardId, budgetId))) {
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
          budgetId,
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
    .get("/api/bank/imports", async ({ auth }) => {
      const rows = await db.queryAll<Record<string, unknown>>(
        `${BANK_IMPORTS_ENRICHED_SELECT} WHERE bi.budget_id = $1 ORDER BY bi.imported_at DESC`,
        [auth!.activeBudget.id]
      );
      return rows.map((row) => ({ ...row, has_file: Boolean(row.has_file) }));
    })
    .get("/api/bank/imports/:id/download", async ({ auth, params, set }) => {
      const row = await db.queryOne<{
        filename: string;
        stored_filename: string;
        mime_type: string;
      }>(
        "SELECT filename, stored_filename, mime_type FROM bank_imports WHERE id = $1 AND budget_id = $2",
        [params.id, auth!.activeBudget.id]
      );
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
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<{
          id: string;
          bank_name: string;
          card_id: string | null;
        }>(
          "SELECT id, bank_name, card_id FROM bank_imports WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Bank statement import not found" };
        }
        const nextCardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : existing.card_id;
        if (nextCardId && !(await cardExists(nextCardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        const nextBankName =
          body.bankName !== undefined ? body.bankName.trim() || existing.bank_name : existing.bank_name;

        await db.execute(
          "UPDATE bank_imports SET card_id = $1, bank_name = $2 WHERE id = $3 AND budget_id = $4",
          [nextCardId, nextBankName, params.id, budgetId]
        );
        return getBankImportById(params.id, budgetId);
      },
      {
        body: t.Object({
          cardId: t.Optional(t.Nullable(t.String())),
          bankName: t.Optional(t.String()),
        }),
      }
    )
    .delete("/api/bank/imports/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string; stored_filename: string }>(
        "SELECT id, stored_filename FROM bank_imports WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Bank statement import not found" };
      }

      await db.execute(
        `UPDATE transactions
         SET reconciliation_status = 'unmatched', bank_entry_id = NULL
         WHERE budget_id = $1
           AND bank_entry_id IN (SELECT id FROM bank_entries WHERE import_id = $2 AND budget_id = $1)`,
        [budgetId, params.id]
      );
      await db.execute("DELETE FROM bank_imports WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);

      if (existing.stored_filename) {
        rmSync(join(statementsDir, basename(existing.stored_filename)), { force: true });
      }
      return { deleted: true };
    })
    .get("/api/bank/entries", async ({ auth, query }) => {
      const budgetId = auth!.activeBudget.id;
      const clauses: string[] = ["be.budget_id = $1"];
      const params: string[] = [budgetId];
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
      const where = `WHERE ${clauses.join(" AND ")}`;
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
          suggestions:
            entry.status === "unmatched" ? await findMatchSuggestions(db, entry, budgetId) : [],
        }))
      );
    })
    .post(
      "/api/bank/entries/:id/match",
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const entry = await db.queryOne<BankEntryRecord & { import_card_id: string | null }>(
          `SELECT be.*, bi.card_id as import_card_id
           FROM bank_entries be
           JOIN bank_imports bi ON bi.id = be.import_id
           WHERE be.id = $1 AND be.budget_id = $2`,
          [params.id, budgetId]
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
        }>("SELECT * FROM transactions WHERE id = $1 AND budget_id = $2", [
          body.transactionId,
          budgetId,
        ]);

        if (!tx) {
          set.status = 404;
          return { error: "Transaction not found" };
        }

        let nextCardId = tx.card_id;
        if (body.cardId !== undefined) {
          nextCardId = normalizeCardId(body.cardId);
          if (nextCardId && !(await cardExists(nextCardId, budgetId))) {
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
           WHERE id = $10 AND budget_id = $11`,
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
            budgetId,
          ]
        );

        await db.execute(
          "UPDATE bank_entries SET status = 'matched', matched_transaction_id = $1 WHERE id = $2 AND budget_id = $3",
          [tx.id, entry.id, budgetId]
        );

        return {
          matched: true,
          transaction: await getTransactionById(tx.id, budgetId),
          bankEntry: await db.queryOne(
            "SELECT * FROM bank_entries WHERE id = $1 AND budget_id = $2",
            [entry.id, budgetId]
          ),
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
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const entry = await db.queryOne<BankEntryRecord & { import_card_id: string | null }>(
          `SELECT be.*, bi.card_id as import_card_id
           FROM bank_entries be
           JOIN bank_imports bi ON bi.id = be.import_id
           WHERE be.id = $1 AND be.budget_id = $2`,
          [params.id, budgetId]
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
          }>(
            "SELECT id, type, amount_ron, commission_ron FROM transactions WHERE id = $1 AND budget_id = $2",
            [body.attachCommissionToTransactionId, budgetId]
          );

          if (!targetTx) {
            set.status = 404;
            return { error: "Target transaction not found" };
          }

          const nextCommission = round2(targetTx.commission_ron + entry.settled_ron);
          const nextTotal = computeTotalRon(targetTx.type, targetTx.amount_ron, nextCommission);
          await db.execute(
            "UPDATE transactions SET commission_ron = $1, total_ron = $2, updated_at = $3 WHERE id = $4 AND budget_id = $5",
            [nextCommission, nextTotal, now, targetTx.id, budgetId]
          );

          await db.execute(
            "UPDATE bank_entries SET status = 'matched', matched_transaction_id = $1 WHERE id = $2 AND budget_id = $3",
            [targetTx.id, entry.id, budgetId]
          );

          return {
            attachedAsCommission: true,
            transaction: await getTransactionById(targetTx.id, budgetId),
          };
        }

        const cardId =
          body.cardId !== undefined ? normalizeCardId(body.cardId) : entry.import_card_id;
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
        }

        // Option B: create a brand new transaction from the bank line
        const txType: "income" | "expense" = entry.direction === "credit" ? "income" : "expense";
        const defaultSlug =
          entry.is_fee_entry === 1
            ? "cat_fees"
            : txType === "income"
            ? "cat_other_income"
            : "cat_other";
        const resolvedCatId = body.categoryId ?? (await resolveCategoryBySlugOrId(budgetId, defaultSlug));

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
            id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            exchange_rate_source, exchange_rate_date,
            commission_ron, total_ron, source, reconciliation_status,
            receipt_id, bank_entry_id, notes, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NULL, $15, $16, 'bank_import', 'matched', NULL, $17, $18, $19, $20)`,
          [
            txId,
            budgetId,
            auth!.user.id,
            txType,
            entry.booking_date,
            (body.description ?? entry.description).trim(),
            (body.merchant ?? "").trim(),
            resolvedCatId,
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
          "UPDATE bank_entries SET status = 'matched', matched_transaction_id = $1 WHERE id = $2 AND budget_id = $3",
          [txId, entry.id, budgetId]
        );

        return {
          created: true,
          transaction: await getTransactionById(txId, budgetId),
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
    .post("/api/bank/entries/:id/ignore", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM bank_entries WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Bank entry not found" };
      }
      await db.execute("UPDATE bank_entries SET status = 'ignored' WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
      return { ignored: true };
    })
    .post("/api/bank/entries/:id/unmatch", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const entry = await db.queryOne<{ id: string; matched_transaction_id: string | null }>(
        "SELECT id, matched_transaction_id FROM bank_entries WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!entry) {
        set.status = 404;
        return { error: "Bank entry not found" };
      }

      if (entry.matched_transaction_id) {
        await db.execute(
          "UPDATE transactions SET reconciliation_status = 'unmatched', bank_entry_id = NULL WHERE id = $1 AND budget_id = $2",
          [entry.matched_transaction_id, budgetId]
        );
      }
      await db.execute(
        "UPDATE bank_entries SET status = 'unmatched', matched_transaction_id = NULL WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      return { unmatched: true };
    })

    // ---------------- Receipts & AI Parsing ----------------
    .get("/api/receipts", async ({ auth }) => {
      const budgetId = auth!.activeBudget.id;
      const receipts = await db.queryAll<Record<string, unknown>>(
        `SELECT r.*, t.id as transaction_id, t.category_id as category_id, t.card_id as card_id
         FROM receipts r
         LEFT JOIN transactions t ON t.receipt_id = r.id
         WHERE r.budget_id = $1
         ORDER BY r.receipt_date DESC, r.created_at DESC`,
        [budgetId]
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
    .get("/api/receipts/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const receipt = await db.queryOne<Record<string, unknown>>(
        `SELECT r.*, t.id as transaction_id, t.category_id as category_id, t.card_id as card_id
         FROM receipts r
         LEFT JOIN transactions t ON t.receipt_id = r.id
         WHERE r.id = $1 AND r.budget_id = $2`,
        [params.id, budgetId]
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
      async ({ auth, body, set }) => {
        const budgetId = auth!.activeBudget.id;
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
            id, budget_id, merchant, receipt_date, currency, subtotal, tax, total, total_ron,
            image_path, original_filename, mime_type, ai_provider, ai_raw_json, status, notes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending', '', $15)`,
          [
            receiptId,
            budgetId,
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
          "SELECT id FROM categories WHERE budget_id = $1 AND type = 'expense' AND LOWER(name) = LOWER($2)",
          [budgetId, parsed.suggestedCategory]
        );
        const fallbackCatId =
          suggestedCat?.id ?? (await resolveCategoryBySlugOrId(budgetId, "cat_groceries"));

        return {
          receipt: await db.queryOne("SELECT * FROM receipts WHERE id = $1 AND budget_id = $2", [
            receiptId,
            budgetId,
          ]),
          items: await db.queryAll(
            "SELECT * FROM receipt_items WHERE receipt_id = $1 ORDER BY sort_order ASC, id ASC",
            [receiptId]
          ),
          suggestedCategoryId: fallbackCatId,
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
      async ({ auth, params, body, set }) => {
        const budgetId = auth!.activeBudget.id;
        const existing = await db.queryOne<{ id: string }>(
          "SELECT id FROM receipts WHERE id = $1 AND budget_id = $2",
          [params.id, budgetId]
        );
        if (!existing) {
          set.status = 404;
          return { error: "Receipt not found" };
        }

        const cardId = normalizeCardId(body.cardId);
        if (cardId && !(await cardExists(cardId, budgetId))) {
          set.status = 400;
          return { error: "Card not found" };
        }
        if (body.categoryId && !(await categoryExists(body.categoryId, budgetId))) {
          set.status = 400;
          return { error: "Category not found" };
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
           WHERE id = $10 AND budget_id = $11`,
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
            budgetId,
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
          const resolvedCategoryId =
            body.categoryId ?? (await resolveCategoryBySlugOrId(budgetId, "cat_groceries"));
          const existingTx = await db.queryOne<{ id: string; commission_ron: number }>(
            "SELECT id, commission_ron FROM transactions WHERE receipt_id = $1 AND budget_id = $2",
            [params.id, budgetId]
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
               WHERE id = $15 AND budget_id = $16`,
              [
                body.receiptDate,
                description,
                body.merchant.trim(),
                resolvedCategoryId,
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
                budgetId,
              ]
            );
            linkedTxId = existingTx.id;
          } else {
            linkedTxId = newId("tx");
            await db.execute(
              `INSERT INTO transactions (
                id, budget_id, created_by_user_id, type, date, description, merchant, category_id, card_id,
                original_amount, original_currency, amount_ron, exchange_rate,
                exchange_rate_source, exchange_rate_date,
                commission_ron, total_ron, source, reconciliation_status,
                receipt_id, bank_entry_id, notes, created_at, updated_at
              ) VALUES ($1, $2, $3, 'expense', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 0, $15, 'receipt', 'unmatched', $16, NULL, $17, $18, $19)`,
              [
                linkedTxId,
                budgetId,
                auth!.user.id,
                body.receiptDate,
                description,
                body.merchant.trim(),
                resolvedCategoryId,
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
          receipt: await db.queryOne("SELECT * FROM receipts WHERE id = $1 AND budget_id = $2", [
            params.id,
            budgetId,
          ]),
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
    .delete("/api/receipts/:id", async ({ auth, params, set }) => {
      const budgetId = auth!.activeBudget.id;
      const existing = await db.queryOne<{ id: string }>(
        "SELECT id FROM receipts WHERE id = $1 AND budget_id = $2",
        [params.id, budgetId]
      );
      if (!existing) {
        set.status = 404;
        return { error: "Receipt not found" };
      }
      await db.execute("DELETE FROM transactions WHERE receipt_id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
      await db.execute("DELETE FROM receipts WHERE id = $1 AND budget_id = $2", [
        params.id,
        budgetId,
      ]);
      return { deleted: true };
    })
    .get("/api/uploads/:filename", async ({ auth, params, set }) => {
      const safeName = basename(params.filename);
      const owned = await db.queryOne<{ id: string }>(
        "SELECT id FROM receipts WHERE image_path = $1 AND budget_id = $2",
        [safeName, auth!.activeBudget.id]
      );
      if (!owned) {
        set.status = 404;
        return { error: "File not found" };
      }
      const filePath = join(uploadsDir, safeName);
      const file = Bun.file(filePath);
      if (!file.size) {
        set.status = 404;
        return { error: "File not found" };
      }
      return file;
    })

    // ---------------- Charts & Spending Reports ----------------
    .get("/api/reports/overview", async ({ auth, query }) => {
      const budgetId = auth!.activeBudget.id;
      const month = query.month || new Date().toISOString().slice(0, 7);
      const monthLike = `${month}%`;
      if (parseYearMonth(month)) {
        await ensureRecurringOccurrencesUpTo(budgetId, month);
      }

      const fxLookup = await buildFxRateLookup(db);
      const walletSummary = await getWalletSummary(db, budgetId, fxLookup);
      const { rows: timeline } = await loadDynamicTimeline(budgetId, true, fxLookup, walletSummary);
      const settledOrPlannedTimeline = timeline.filter((t) => !t.is_unsettled);
      const monthFlows = settledOrPlannedTimeline.filter((t) => t.date.startsWith(month));

      let incomeRonRaw = 0;
      let expensePrincipalRonRaw = 0;
      let commissionsRonRaw = 0;
      let expensesTotalRonRaw = 0;
      let unmatchedTxCount = 0;

      for (const t of monthFlows) {
        if (t.type === "income") {
          incomeRonRaw += t.total_ron;
        } else {
          expensePrincipalRonRaw += t.amount_ron;
          expensesTotalRonRaw += t.total_ron;
        }
        commissionsRonRaw += t.commission_ron;
        if (!t.is_planned && t.reconciliation_status === "unmatched") {
          unmatchedTxCount++;
        }
      }

      const incomeRonSummary = round2(incomeRonRaw);
      const expensesTotalSummary = round2(expensesTotalRonRaw);

      const bankStats = (await db.queryOne<{ unmatched_bank_count: number }>(
        "SELECT CAST(COUNT(*) AS INTEGER) as unmatched_bank_count FROM bank_entries WHERE budget_id = $1 AND status = 'unmatched'",
        [budgetId]
      ))!;

      const receiptStats = (await db.queryOne<{ receipts_count: number; items_count: number }>(
        `SELECT CAST(COUNT(DISTINCT r.id) AS INTEGER) as receipts_count,
                CAST(COUNT(ri.id) AS INTEGER) as items_count
         FROM receipts r
         LEFT JOIN receipt_items ri ON ri.receipt_id = r.id
         WHERE r.budget_id = $1 AND r.receipt_date LIKE $2`,
        [budgetId, monthLike]
      ))!;

      const expenseCategories = await db.queryAll<{
        id: string;
        name: string;
        color: string;
        monthly_limit_ron: number;
      }>(
        "SELECT id, name, color, monthly_limit_ron FROM categories WHERE budget_id = $1 AND type = 'expense'",
        [budgetId]
      );

      const catAgg = new Map<string, { spentRon: number; commissionsRon: number; txCount: number }>();
      for (const t of monthFlows) {
        if (t.type !== "expense" || !t.category_id) continue;
        const cur = catAgg.get(t.category_id) ?? { spentRon: 0, commissionsRon: 0, txCount: 0 };
        cur.spentRon += t.total_ron;
        cur.commissionsRon += t.commission_ron;
        cur.txCount += 1;
        catAgg.set(t.category_id, cur);
      }

      const categoryBreakdown = expenseCategories
        .map((c) => {
          const hit = catAgg.get(c.id);
          return {
            id: c.id,
            name: c.name,
            color: c.color,
            limitRon: Number(c.monthly_limit_ron) || 0,
            spentRon: round2(hit?.spentRon ?? 0),
            commissionsRon: round2(hit?.commissionsRon ?? 0),
            txCount: hit?.txCount ?? 0,
          };
        })
        .sort((a, b) => b.spentRon - a.spentRon || a.name.localeCompare(b.name));

      const dailyMap = new Map<
        string,
        { income_ron: number; expense_ron: number; commission_ron: number }
      >();
      for (const t of monthFlows) {
        const cur = dailyMap.get(t.date) ?? { income_ron: 0, expense_ron: 0, commission_ron: 0 };
        if (t.type === "income") cur.income_ron += t.total_ron;
        else cur.expense_ron += t.total_ron;
        cur.commission_ron += t.commission_ron;
        dailyMap.set(t.date, cur);
      }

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
        let mIncome = 0;
        let mExpense = 0;
        let mCommission = 0;
        for (const t of settledOrPlannedTimeline) {
          if (!t.date.startsWith(m)) continue;
          if (t.type === "income") mIncome += t.total_ron;
          else mExpense += t.total_ron;
          mCommission += t.commission_ron;
        }
        const incomeRon = round2(mIncome);
        const expenseRon = round2(mExpense);
        return {
          month: m,
          incomeRon,
          expenseRon,
          commissionRon: round2(mCommission),
          netRon: round2(incomeRon - expenseRon),
        };
      });

      const currencyAgg = new Map<
        string,
        { originalTotal: number; amountRon: number; commissionRon: number; totalRon: number; txCount: number }
      >();
      for (const t of monthFlows) {
        if (t.type !== "expense") continue;
        const cur = currencyAgg.get(t.original_currency) ?? {
          originalTotal: 0,
          amountRon: 0,
          commissionRon: 0,
          totalRon: 0,
          txCount: 0,
        };
        cur.originalTotal += t.original_amount;
        cur.amountRon += t.amount_ron;
        cur.commissionRon += t.commission_ron;
        cur.totalRon += t.total_ron;
        cur.txCount += 1;
        currencyAgg.set(t.original_currency, cur);
      }
      const currencyBreakdown = Array.from(currencyAgg.entries())
        .map(([currency, agg]) => ({
          currency,
          originalTotal: round2(agg.originalTotal),
          amountRon: round2(agg.amountRon),
          commissionRon: round2(agg.commissionRon),
          totalRon: round2(agg.totalRon),
          txCount: agg.txCount,
        }))
        .sort((a, b) => b.totalRon - a.totalRon);

      const topReceiptItems = await db.queryAll(
        `SELECT MIN(ri.name) as name,
                CAST(COUNT(*) AS INTEGER) as occurrences,
                CAST(ROUND(CAST(SUM(ri.quantity) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalQuantity",
                CAST(ROUND(CAST(SUM(ri.total_price) AS NUMERIC), 2) AS DOUBLE PRECISION) as "totalSpent",
                r.currency as currency
         FROM receipt_items ri
         JOIN receipts r ON r.id = ri.receipt_id
         WHERE r.budget_id = $1 AND r.receipt_date LIKE $2
         GROUP BY LOWER(ri.name), r.currency
         ORDER BY "totalSpent" DESC
         LIMIT 12`,
        [budgetId, monthLike]
      );

      const merchantAgg = new Map<string, { name: string; totalRon: number; txCount: number }>();
      for (const t of monthFlows) {
        if (t.type !== "expense") continue;
        const rawName = t.merchant.trim() ? t.merchant : t.description;
        const key = rawName.toLowerCase();
        const cur = merchantAgg.get(key);
        if (!cur) {
          merchantAgg.set(key, { name: rawName, totalRon: t.total_ron, txCount: 1 });
        } else {
          if (rawName < cur.name) cur.name = rawName;
          cur.totalRon += t.total_ron;
          cur.txCount += 1;
        }
      }
      const topMerchants = Array.from(merchantAgg.values())
        .map((m) => ({
          name: m.name,
          totalRon: round2(m.totalRon),
          txCount: m.txCount,
        }))
        .sort((a, b) => b.totalRon - a.totalRon)
        .slice(0, 8);

      const unpaidLoanRows = await db.queryAll<{
        principal_amount: number;
        total_amount: number;
        effective_due_date: string;
        status: string;
        currency: string;
        track_payments_from: string | null;
      }>(
        `SELECT li.principal_amount, li.total_amount, li.effective_due_date, li.status, l.currency, l.track_payments_from
         FROM loan_installments li
         JOIN loans l ON l.id = li.loan_id
         WHERE l.budget_id = $1 AND li.status != 'paid'`,
        [budgetId]
      );
      const loanCountRow = (await db.queryOne<{ count: number }>(
        "SELECT CAST(COUNT(*) AS INTEGER) as count FROM loans WHERE budget_id = $1",
        [budgetId]
      ))!;
      let totalRemainingRon = 0;
      let monthlyDueRon = 0;
      let delayedCount = 0;
      for (const li of unpaidLoanRows) {
        const rate = fxLookup.lookupForDate(li.currency, li.effective_due_date).rateToRon;
        totalRemainingRon += Number(li.principal_amount) * rate;
        const isTracked = !li.track_payments_from || li.effective_due_date >= li.track_payments_from;
        if (isTracked) {
          if (li.effective_due_date.startsWith(month)) {
            monthlyDueRon += Number(li.total_amount) * rate;
          }
          if (li.status === "delayed") delayedCount++;
        }
      }

      const loansSummary = {
        loanCount: Number(loanCountRow.count) || 0,
        totalRemainingRon: round2(totalRemainingRon),
        monthlyInstallmentsDueRon: round2(monthlyDueRon),
        delayedCount,
      };

      const recurringCountsRow = (await db.queryOne<{
        active_count: number;
        active_income_count: number;
        active_expense_count: number;
        simulated_count: number;
        billed_count: number;
        unsettled_count: number;
      }>(
        `SELECT
          (SELECT CAST(COUNT(*) AS INTEGER) FROM recurring_expenses WHERE budget_id = $1 AND is_active = 1) as active_count,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM recurring_expenses WHERE budget_id = $1 AND is_active = 1 AND type = 'income') as active_income_count,
          (SELECT CAST(COUNT(*) AS INTEGER) FROM recurring_expenses WHERE budget_id = $1 AND is_active = 1 AND type = 'expense') as active_expense_count,
          COALESCE((
            SELECT CAST(COUNT(*) AS INTEGER)
            FROM recurring_occurrences ro
            JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
            WHERE re.budget_id = $1 AND re.is_active = 1 AND ro.period_month = $2 AND ro.status = 'simulated'
          ), 0) as simulated_count,
          COALESCE((
            SELECT CAST(COUNT(*) AS INTEGER)
            FROM recurring_occurrences ro
            JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
            WHERE re.budget_id = $1 AND ro.period_month = $2 AND ro.status = 'billed'
          ), 0) as billed_count,
          COALESCE((
            SELECT CAST(COUNT(*) AS INTEGER)
            FROM recurring_occurrences ro
            JOIN recurring_expenses re ON re.id = ro.recurring_expense_id
            WHERE re.budget_id = $1 AND ro.period_month = $2 AND ro.status = 'billed' AND ro.transaction_id IS NULL
          ), 0) as unsettled_count`,
        [budgetId, month]
      ))!;
      let recurringMonthlyIncomeRon = 0;
      let recurringMonthlyExpensesRon = 0;
      let recurringMonthlyUnsettledRon = 0;
      for (const t of timeline) {
        if (t.recurring_expense_id && t.recurring_period_month === month) {
          if (t.is_unsettled) {
            recurringMonthlyUnsettledRon += t.total_ron;
          } else if (t.type === "income") {
            recurringMonthlyIncomeRon += t.total_ron;
          } else {
            recurringMonthlyExpensesRon += t.total_ron;
          }
        }
      }

      const recurringSummary = {
        activeCount: Number(recurringCountsRow.active_count) || 0,
        activeIncomeCount: Number(recurringCountsRow.active_income_count) || 0,
        activeExpenseCount: Number(recurringCountsRow.active_expense_count) || 0,
        monthlyIncomeRon: round2(recurringMonthlyIncomeRon),
        monthlyExpensesRon: round2(recurringMonthlyExpensesRon),
        monthlyNetRon: round2(recurringMonthlyIncomeRon - recurringMonthlyExpensesRon),
        monthlyTotalRon: round2(recurringMonthlyExpensesRon),
        simulatedCount: Number(recurringCountsRow.simulated_count) || 0,
        billedCount: Number(recurringCountsRow.billed_count) || 0,
        unsettledCount: Number(recurringCountsRow.unsettled_count) || 0,
        unsettledRon: round2(recurringMonthlyUnsettledRon),
      };

      const netRon = round2(incomeRonSummary - expensesTotalSummary);
      const savingsRate =
        incomeRonSummary > 0
          ? round2((netRon / incomeRonSummary) * 100)
          : 0;

      const cardBalances = await db.queryAll<{
        card_type: CardType;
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
                      + COALESCE(ein.exchanges_in_ron, 0)
                      - COALESCE(eout.exchanges_out_ron, 0)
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
           WHERE budget_id = $1 AND card_id IS NOT NULL AND is_unsettled = 0
           GROUP BY card_id
         ) tx ON tx.card_id = c.id
         LEFT JOIN (
           SELECT to_card_id as card_id, CAST(ROUND(CAST(SUM(amount_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as transfers_in_ron
           FROM card_transfers WHERE budget_id = $1 AND to_card_id IS NOT NULL GROUP BY to_card_id
         ) tin ON tin.card_id = c.id
         LEFT JOIN (
           SELECT from_card_id as card_id, CAST(ROUND(CAST(SUM(amount_ron + fee_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as transfers_out_ron
           FROM card_transfers WHERE budget_id = $1 AND from_card_id IS NOT NULL GROUP BY from_card_id
         ) tout ON tout.card_id = c.id
         LEFT JOIN (
           SELECT to_card_id as card_id, CAST(ROUND(CAST(SUM(to_amount_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as exchanges_in_ron
           FROM currency_exchanges WHERE budget_id = $1 AND to_source_type = 'card' AND to_card_id IS NOT NULL GROUP BY to_card_id
         ) ein ON ein.card_id = c.id
         LEFT JOIN (
           SELECT from_card_id as card_id, CAST(ROUND(CAST(SUM(from_amount_ron + fee_ron) AS NUMERIC), 2) AS DOUBLE PRECISION) as exchanges_out_ron
           FROM currency_exchanges WHERE budget_id = $1 AND from_source_type = 'card' AND from_card_id IS NOT NULL GROUP BY from_card_id
         ) eout ON eout.card_id = c.id
         WHERE c.budget_id = $1`,
        [budgetId]
      );

      const debitBalanceRon = round2(
        cardBalances
          .filter((c) => c.card_type === "debit")
          .reduce((sum, c) => sum + (Number(c.current_balance_ron) || 0), 0)
      );
      const creditBalanceRon = round2(
        cardBalances
          .filter((c) => c.card_type === "credit")
          .reduce((sum, c) => sum + (Number(c.current_balance_ron) || 0), 0)
      );
      const mealTicketBalanceRon = round2(
        cardBalances
          .filter((c) => c.card_type === "meal_ticket")
          .reduce((sum, c) => sum + (Number(c.current_balance_ron) || 0), 0)
      );
      const vacationBalanceRon = round2(
        cardBalances
          .filter((c) => c.card_type === "vacation")
          .reduce((sum, c) => sum + (Number(c.current_balance_ron) || 0), 0)
      );
      const benefitBalanceRon = round2(mealTicketBalanceRon + vacationBalanceRon);

      const cardsSummary = {
        cardCount: cardBalances.length,
        totalBalanceRon: round2(debitBalanceRon + creditBalanceRon),
        debitBalanceRon,
        creditBalanceRon,
        mealTicketBalanceRon,
        vacationBalanceRon,
        benefitBalanceRon,
      };

      const personalLoansList = await listPersonalLoansEnriched(budgetId, fxLookup);
      const personalLoansSummary = computePersonalLoansOverview(personalLoansList);

      return {
        month,
        summary: {
          incomeRon: incomeRonSummary,
          expensesRon: expensesTotalSummary,
          expensePrincipalRon: round2(expensePrincipalRonRaw),
          commissionsRon: round2(commissionsRonRaw),
          netRon,
          savingsRate,
          txCount: monthFlows.length,
          unmatchedTxCount,
          unmatchedBankCount: bankStats.unmatched_bank_count,
          receiptsCount: receiptStats.receipts_count,
          receiptItemsCount: receiptStats.items_count,
        },
        cardsSummary,
        walletSummary,
        loansSummary,
        personalLoansSummary,
        recurringSummary,
        categoryBreakdown,
        dailySeries,
        monthlySeries,
        currencyBreakdown,
        topReceiptItems,
        topMerchants,
      };
    });

  app.use(protectedApi);

  if (hasWebDist) {
    const serveWebApp = ({
      request,
      set,
    }: {
      request: Request;
      set: { status?: number | string; headers: Record<string, string | number> };
    }) => {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/api" || pathname.startsWith("/api/")) {
        set.status = 404;
        return { error: "Not found" };
      }

      let decoded: string;
      try {
        decoded = decodeURIComponent(pathname);
      } catch {
        set.status = 400;
        return { error: "Invalid path" };
      }

      const rel = decoded.replace(/^\/+/, "");
      if (rel.length > 0) {
        const candidate = resolve(webDistDir, rel);
        if (!candidate.startsWith(webDistDir + sep)) {
          set.status = 403;
          return { error: "Forbidden" };
        }
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          set.headers["cache-control"] = rel.startsWith("assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache";
          return Bun.file(candidate);
        }
        if (rel.startsWith("assets/") || /\.[a-z0-9]{1,8}$/i.test(rel)) {
          set.status = 404;
          return { error: "Not found" };
        }
      }

      set.headers["cache-control"] = "no-cache";
      return Bun.file(indexHtmlPath);
    };

    app.get("/", serveWebApp).get("/*", serveWebApp);
  }

  return app;
}
