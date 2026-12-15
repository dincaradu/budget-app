import { type DbClient } from "../db";
import { round2, type FxRateLookup } from "./currency";
import {
  addDaysIso,
  generateAmortizationSchedule,
  recalculateForAprChange,
  recalculateForPrepayment,
  type LoanScheduleMode,
  type LoanType,
  type PrepaymentKind,
  type PrepaymentStrategy,
  type ScheduleInstallment,
} from "./loans";
import {
  normalizeCurrency,
  normalizeDate,
  normalizeText,
  parseNonNegativeNumber,
  parsePositiveNumber,
  requestAssistantModelJson,
  resolveCard,
  type WalletAssistantCardRecord,
  type WalletAssistantFxRateRecord,
} from "./walletAssistant";

export interface LoansAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface LoansAssistantImpact {
  label: string;
  color?: string;
  unit: string;
  kind: "currency" | "percent" | "months" | "date" | "text";
  before: number | string;
  after: number | string;
  delta?: number | null;
  sentiment?: "good" | "bad" | "neutral";
}

export type LoansAssistantAction =
  | {
      type: "pay_installment";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      installmentId: string;
      installmentNumber: number;
      scheduledDueDate: string;
      effectiveDueDate: string;
      paidDate: string;
      principalAmount: number;
      interestAmount: number;
      feeAmount: number;
      totalAmount: number;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      commissionRon: number;
      isHistoricalOnly: boolean;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "unpay_installment";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      installmentId: string;
      installmentNumber: number;
      previousPaidDate: string | null;
      previousCardId: string | null;
      previousNotes: string;
      totalAmount: number;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "delay_installment";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      installmentId: string;
      installmentNumber: number;
      scheduledDueDate: string;
      previousDelayedDueDate: string | null;
      previousNotes: string;
      delayedDueDate: string | null;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "prepay_loan";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      amount: number;
      feeAmount: number;
      kind: PrepaymentKind;
      strategy: PrepaymentStrategy;
      paymentDate: string;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      isHistoricalOnly: boolean;
      monthsSaved: number;
      interestSaved: number;
      previousMonthlyPayment: number;
      newMonthlyPayment: number;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "change_apr";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      previousApr: number;
      newApr: number;
      effectiveFromInstallment: number;
      effectiveDate: string;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "update_loan";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      patch: {
        name?: string;
        lender?: string;
        loanType?: LoanType;
        dueDay?: number;
        trackPaymentsFrom?: string | null;
        defaultCardId?: string | null;
        color?: string;
        notes?: string;
      };
      previous: {
        name: string;
        lender: string;
        loanType: LoanType;
        dueDay: number;
        trackPaymentsFrom: string | null;
        defaultCardId: string | null;
        color: string;
        notes: string;
      };
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "create_loan";
      title: string;
      summary: string;
      payload: {
        name: string;
        lender: string;
        loanType: LoanType;
        scheduleMode: "generated";
        principal: number;
        currency: string;
        annualInterestRate: number;
        termMonths: number;
        startDate: string;
        dueDay: number;
        trackPaymentsFrom: string | null;
        defaultCardId: string | null;
        color: string;
        notes: string;
      };
      estimatedMonthlyPayment: number;
      estimatedTotalInterest: number;
      impacts: LoansAssistantImpact[];
    };

export interface LoansAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: LoansAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export interface LoansAssistantInstallmentRecord {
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
  transaction_card_id?: string | null;
  notes: string;
}

export interface LoansAssistantRateChangeRecord {
  id: string;
  loan_id: string;
  effective_from_installment: number;
  effective_date: string;
  previous_apr: number;
  new_apr: number;
  notes: string;
  created_at: string;
}

export interface LoansAssistantPrepaymentRecord {
  id: string;
  loan_id: string;
  payment_date: string;
  amount: number;
  fee_amount: number;
  kind?: PrepaymentKind;
  strategy: PrepaymentStrategy;
  months_saved: number;
  interest_saved: number;
  card_id: string | null;
  card_name?: string | null;
  transaction_id: string | null;
  notes: string;
  created_at: string;
}

export interface LoansAssistantLoanRecord {
  id: string;
  name: string;
  lender: string;
  loan_type: LoanType;
  schedule_mode: LoanScheduleMode;
  principal: number;
  currency: string;
  annual_interest_rate: number;
  current_apr: number;
  term_months: number;
  start_date: string;
  due_day: number;
  track_payments_from: string | null;
  default_card_id: string | null;
  default_card_name?: string | null;
  default_card_color?: string | null;
  default_category_id: string | null;
  can_be_postponed?: boolean;
  max_postpone_days?: number | null;
  color: string;
  notes: string;
  fx_rate_to_ron: number;
  principal_ron: number;
  remaining_principal: number;
  remaining_principal_ron: number;
  total_paid_principal: number;
  total_prepaid_amount: number;
  total_storno_amount?: number;
  total_paid_interest: number;
  total_paid_fees: number;
  total_paid_amount: number;
  total_remaining_interest: number;
  total_remaining_fees: number;
  paid_installments_count: number;
  remaining_installments_count: number;
  total_installments_count: number;
  delayed_installments_count: number;
  next_installment: LoansAssistantInstallmentRecord | null;
  installments: LoansAssistantInstallmentRecord[];
  rateChanges: LoansAssistantRateChangeRecord[];
  prepayments: LoansAssistantPrepaymentRecord[];
}

export interface LoansAssistantSnapshot {
  today: string;
  month: string;
  selectedLoanId: string | null;
  loans: LoansAssistantLoanRecord[];
  cards: WalletAssistantCardRecord[];
  fxRates: WalletAssistantFxRateRecord[];
  fxLookup: FxRateLookup;
}

type LoanResolution =
  | { status: "matched"; loan: LoansAssistantLoanRecord }
  | { status: "ambiguous"; candidates: LoansAssistantLoanRecord[]; query: string }
  | { status: "missing"; query: string };

const DEFAULT_LOAN_COLORS: Record<LoanType, string> = {
  mortgage: "#e11d48",
  personal: "#6366f1",
  auto: "#0ea5e9",
  shopping: "#f59e0b",
  other: "#8b5cf6",
};

const LOAN_TYPE_SYNONYMS: Record<LoanType, string[]> = {
  mortgage: ["mortgage", "ipotecar", "ipoteca", "casa", "home loan", "apartament"],
  auto: ["auto", "car", "masina", "leasing"],
  personal: ["personal", "nevoi personale", "consum"],
  shopping: ["shopping", "bnpl", "cumparaturi", "rate"],
  other: ["other", "altul"],
};

function toScheduleInstallments(rows: LoansAssistantInstallmentRecord[]): ScheduleInstallment[] {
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
    notes: r.notes,
  }));
}

function toRon(amount: number, currency: string, date: string, fxLookup: FxRateLookup): number {
  const code = currency.toUpperCase();
  if (code === "RON") return round2(amount);
  return round2(amount * fxLookup.lookupForDate(code, date).rateToRon);
}

function convertCurrency(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  date: string,
  fxLookup: FxRateLookup
): number {
  const from = fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  if (from === to) return round2(amount);
  const fromRate = from === "RON" ? 1 : fxLookup.lookupForDate(from, date).rateToRon;
  const toRate = to === "RON" ? 1 : fxLookup.lookupForDate(to, date).rateToRon;
  const ronAmount = amount * fromRate;
  return round2(toRate > 0 ? ronAmount / toRate : ronAmount);
}

function formatMoney(amount: number, currency: string): string {
  return `${round2(amount).toFixed(2)} ${currency}`;
}

function normalizeLoanType(raw: unknown, fallback: LoanType = "personal"): LoanType {
  const s = normalizeText(String(raw ?? ""));
  if (!s) return fallback;
  if (s === "mortgage" || LOAN_TYPE_SYNONYMS.mortgage.some((k) => s.includes(k))) return "mortgage";
  if (s === "auto" || LOAN_TYPE_SYNONYMS.auto.some((k) => s.includes(k))) return "auto";
  if (s === "shopping" || LOAN_TYPE_SYNONYMS.shopping.some((k) => s.includes(k))) return "shopping";
  if (s === "personal" || LOAN_TYPE_SYNONYMS.personal.some((k) => s.includes(k))) return "personal";
  if (s === "other") return "other";
  return fallback;
}

function extractDayFromIsoDate(isoDate: string): number {
  const match = /^\d{4}-\d{2}-(\d{2})/.exec(isoDate);
  if (!match) return 1;
  return Math.min(31, Math.max(1, Number(match[1]) || 1));
}

function addDaysToIso(isoDate: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  const dt = m
    ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    : new Date();
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/**
 * Resolves a loan reference from user or LLM input, falling back to `selectedLoanId`
 * or the single existing loan when `query` is omitted.
 */
export function resolveLoan(
  loans: LoansAssistantLoanRecord[],
  query: string,
  selectedLoanId: string | null = null
): LoanResolution {
  const trimmed = query.trim();

  if (!trimmed) {
    if (selectedLoanId) {
      const selected = loans.find((l) => l.id === selectedLoanId);
      if (selected) return { status: "matched", loan: selected };
    }
    if (loans.length === 1) {
      return { status: "matched", loan: loans[0] };
    }
    return { status: "missing", query: "" };
  }

  // 1. Exact ID match
  const byId = loans.find((l) => l.id === trimmed);
  if (byId) return { status: "matched", loan: byId };

  const normQuery = normalizeText(trimmed);
  if (!normQuery) {
    return { status: "missing", query: trimmed };
  }

  // 2. Exact normalized name match
  const exactName = loans.filter((l) => normalizeText(l.name) === normQuery);
  if (exactName.length === 1) return { status: "matched", loan: exactName[0] };
  if (exactName.length > 1) return { status: "ambiguous", candidates: exactName, query: trimmed };

  // 3. Exact normalized lender match
  const exactLender = loans.filter((l) => l.lender && normalizeText(l.lender) === normQuery);
  if (exactLender.length === 1) return { status: "matched", loan: exactLender[0] };
  if (exactLender.length > 1) return { status: "ambiguous", candidates: exactLender, query: trimmed };

  // 4. Loan type synonym match (when exact or unambiguous)
  for (const [loanType, synonyms] of Object.entries(LOAN_TYPE_SYNONYMS) as Array<[LoanType, string[]]>) {
    if (synonyms.some((syn) => normQuery === syn || normQuery.includes(syn))) {
      const typeMatches = loans.filter((l) => l.loan_type === loanType);
      if (typeMatches.length === 1) return { status: "matched", loan: typeMatches[0] };
      if (typeMatches.length > 1 && synonyms.some((syn) => normQuery === syn)) {
        return { status: "ambiguous", candidates: typeMatches, query: trimmed };
      }
    }
  }

  // 5. Substring match on name, lender, or combined `${name} ${lender}`
  const substringMatches = loans.filter((l) => {
    const nName = normalizeText(l.name);
    const nLender = normalizeText(l.lender);
    const combined = `${nName} ${nLender}`.trim();
    return (
      nName.includes(normQuery) ||
      (nLender.length > 0 && nLender.includes(normQuery)) ||
      combined.includes(normQuery) ||
      (nName.length >= 3 && normQuery.includes(nName))
    );
  });
  if (substringMatches.length === 1) return { status: "matched", loan: substringMatches[0] };
  if (substringMatches.length > 1) {
    return { status: "ambiguous", candidates: substringMatches, query: trimmed };
  }

  // 6. Token overlap fallback
  const stopWords = new Set([
    "loan",
    "loans",
    "credit",
    "creditul",
    "imprumut",
    "imprumutul",
    "rata",
    "my",
    "the",
    "la",
    "de",
    "pe",
  ]);
  const tokens = normQuery.split(" ").filter((t) => t.length >= 2 && !stopWords.has(t));
  if (tokens.length > 0) {
    const tokenMatches = loans.filter((l) => {
      const combined = normalizeText(`${l.name} ${l.lender} ${l.loan_type}`);
      return tokens.every((tok) => combined.includes(tok));
    });
    if (tokenMatches.length === 1) return { status: "matched", loan: tokenMatches[0] };
    if (tokenMatches.length > 1) {
      return { status: "ambiguous", candidates: tokenMatches, query: trimmed };
    }
  }

  return { status: "missing", query: trimmed };
}

type InstallmentResolution =
  | { ok: true; installment: LoansAssistantInstallmentRecord }
  | { ok: false; clarifyReply: string; quickReplies?: string[] };

/**
 * Resolves a target installment on a loan by ID, installment number, or due month/date,
 * or falls back to the earliest unpaid / latest paid installment.
 */
export function resolveInstallment(
  loan: LoansAssistantLoanRecord,
  mode: "unpaid" | "paid",
  opts: {
    installmentId?: string | null;
    installmentNumber?: number | null;
    dueMonthOrDate?: string | null;
  } = {}
): InstallmentResolution {
  const sorted = [...loan.installments].sort((a, b) => a.installment_number - b.installment_number);
  const unpaid = sorted.filter((i) => i.status !== "paid");
  const paid = sorted.filter((i) => i.status === "paid");

  const byId = opts.installmentId
    ? sorted.find((i) => i.id === String(opts.installmentId).trim())
    : undefined;
  const byNumber =
    opts.installmentNumber && Number.isFinite(opts.installmentNumber)
      ? sorted.find((i) => i.installment_number === Math.floor(opts.installmentNumber!))
      : undefined;
  const datePrefix = opts.dueMonthOrDate ? String(opts.dueMonthOrDate).trim().slice(0, 10) : "";
  const byDate = datePrefix
    ? sorted.find(
        (i) =>
          i.effective_due_date.startsWith(datePrefix) || i.scheduled_due_date.startsWith(datePrefix)
      )
    : undefined;

  const explicit = byId ?? byNumber ?? byDate;
  if (explicit) {
    if (mode === "unpaid" && explicit.status === "paid") {
      return {
        ok: false,
        clarifyReply: `Installment #${explicit.installment_number} on ${loan.name} is already marked as paid (${explicit.paid_date ?? explicit.effective_due_date}).`,
      };
    }
    if (mode === "paid" && explicit.status !== "paid") {
      return {
        ok: false,
        clarifyReply: `Installment #${explicit.installment_number} on ${loan.name} is not paid yet (due ${explicit.effective_due_date}).`,
      };
    }
    return { ok: true, installment: explicit };
  }

  if (opts.installmentId || opts.installmentNumber || datePrefix) {
    return {
      ok: false,
      clarifyReply: `I couldn't find that installment on ${loan.name}. Which installment number should I use?`,
      quickReplies: (mode === "unpaid" ? unpaid : [...paid].reverse())
        .slice(0, 4)
        .map((i) => `#${i.installment_number}`),
    };
  }

  if (mode === "unpaid") {
    const nextUnpaid = [...unpaid].sort(
      (a, b) =>
        a.effective_due_date.localeCompare(b.effective_due_date) ||
        a.installment_number - b.installment_number
    )[0];
    if (!nextUnpaid) {
      return {
        ok: false,
        clarifyReply: `${loan.name} has no unpaid installments remaining.`,
      };
    }
    return { ok: true, installment: nextUnpaid };
  }

  const lastPaid = [...paid].sort((a, b) => {
    const da = a.paid_date ?? a.effective_due_date;
    const db = b.paid_date ?? b.effective_due_date;
    return db.localeCompare(da) || b.installment_number - a.installment_number;
  })[0];

  if (!lastPaid) {
    return {
      ok: false,
      clarifyReply: `${loan.name} has no paid installments to revert.`,
    };
  }
  return { ok: true, installment: lastPaid };
}

export type LoanActionValidationResult =
  | { ok: true; action: LoansAssistantAction }
  | { ok: false; clarifyReply: string; quickReplies?: string[] };

/**
 * Validates and normalizes a proposed loan action against live DB state,
 * computing exact amortization/prepayment/APR outcomes and balance impacts.
 */
export function normalizeAndValidateLoanAction(
  rawAction: unknown,
  snapshot: LoansAssistantSnapshot
): LoanActionValidationResult {
  if (!rawAction || typeof rawAction !== "object") {
    return {
      ok: false,
      clarifyReply: "Could you clarify which loan operation you would like to perform?",
    };
  }

  const raw = rawAction as Record<string, unknown>;
  const actionType = String(raw.type ?? "").trim();
  const notes = String(raw.notes ?? "").trim();

  const resolveLoanField = ():
    | { ok: true; loan: LoansAssistantLoanRecord }
    | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    if (snapshot.loans.length === 0) {
      return {
        ok: false,
        clarifyReply: "You don't have any loans tracked yet. Would you like to add a new loan first?",
      };
    }
    const query = String(raw.loanId ?? raw.loanRef ?? raw.loanName ?? "").trim();
    const res = resolveLoan(snapshot.loans, query, snapshot.selectedLoanId);
    if (res.status === "matched") return { ok: true, loan: res.loan };
    if (res.status === "ambiguous") {
      return {
        ok: false,
        clarifyReply: `Multiple loans match "${res.query}". Which loan do you mean?`,
        quickReplies: res.candidates.map((l) => l.name).slice(0, 6),
      };
    }
    if (!query) {
      return {
        ok: false,
        clarifyReply: "Which loan would you like to apply this to?",
        quickReplies: snapshot.loans.map((l) => l.name).slice(0, 6),
      };
    }
    return {
      ok: false,
      clarifyReply: `I couldn't find a loan matching "${res.query}". Which loan should I use?`,
      quickReplies: snapshot.loans.map((l) => l.name).slice(0, 6),
    };
  };

  const resolveOptionalCard = (
    explicitValue: unknown,
    fallbackCardId: string | null
  ):
    | { ok: true; card: WalletAssistantCardRecord | null }
    | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    if (explicitValue === null) return { ok: true, card: null };
    if (explicitValue !== undefined) {
      const q = String(explicitValue).trim();
      if (!q || /^(none|cash|no card|fara card)$/i.test(q)) {
        return { ok: true, card: null };
      }
      const res = resolveCard(snapshot.cards, q);
      if (res.status === "matched") return { ok: true, card: res.card };
      if (res.status === "ambiguous") {
        return {
          ok: false,
          clarifyReply: `Multiple cards match "${res.query}". Which card should pay for this?`,
          quickReplies: res.candidates.map((c) => c.name).slice(0, 6),
        };
      }
      return {
        ok: false,
        clarifyReply: `I couldn't find a card matching "${res.query}". Which card should I use?`,
        quickReplies: snapshot.cards.map((c) => c.name).slice(0, 6),
      };
    }
    if (fallbackCardId) {
      const card = snapshot.cards.find((c) => c.id === fallbackCardId) ?? null;
      return { ok: true, card };
    }
    return { ok: true, card: null };
  };

  if (actionType === "pay_installment") {
    const loanRes = resolveLoanField();
    if (!loanRes.ok) return loanRes;
    const loan = loanRes.loan;

    const instNum = raw.installmentNumber !== undefined ? Number(raw.installmentNumber) : null;
    const instRes = resolveInstallment(loan, "unpaid", {
      installmentId: raw.installmentId ? String(raw.installmentId) : null,
      installmentNumber: Number.isFinite(instNum) ? instNum : null,
      dueMonthOrDate: raw.dueDate ? String(raw.dueDate) : raw.dueMonth ? String(raw.dueMonth) : null,
    });
    if (!instRes.ok) return instRes;
    const inst = instRes.installment;

    const paidDate = normalizeDate(raw.paidDate ?? raw.date, inst.effective_due_date);
    const isHistoricalOnly = Boolean(
      loan.track_payments_from && paidDate < loan.track_payments_from
    );

    const cardInput =
      raw.cardId !== undefined
        ? raw.cardId
        : raw.cardRef !== undefined
          ? raw.cardRef
          : raw.cardName !== undefined
            ? raw.cardName
            : undefined;
    const cardRes = isHistoricalOnly
      ? { ok: true as const, card: null }
      : resolveOptionalCard(cardInput, loan.default_card_id);
    if (!cardRes.ok) return cardRes;
    const card = cardRes.card;

    const baseAmount = round2(inst.principal_amount + inst.interest_amount);
    const baseRon = toRon(baseAmount, loan.currency, paidDate, snapshot.fxLookup);
    const defaultCommRon = toRon(inst.fee_amount, loan.currency, paidDate, snapshot.fxLookup);
    const commissionRon = isHistoricalOnly
      ? 0
      : parseNonNegativeNumber(raw.commissionRon, defaultCommRon);
    const totalOutRon = round2(baseRon + commissionRon);

    const remBefore = round2(loan.remaining_principal);
    const remAfter = round2(Math.max(0, remBefore - inst.principal_amount));

    const impacts: LoansAssistantImpact[] = [
      {
        label: `${loan.name} Remaining Principal`,
        color: loan.color,
        unit: loan.currency,
        kind: "currency",
        before: remBefore,
        after: remAfter,
        delta: round2(remAfter - remBefore),
        sentiment: "good",
      },
    ];

    if (card && !isHistoricalOnly) {
      const cardBefore = round2(card.current_balance_ron);
      const cardAfter = round2(cardBefore - totalOutRon);
      impacts.push({
        label: card.name,
        color: card.color,
        unit: "RON",
        kind: "currency",
        before: cardBefore,
        after: cardAfter,
        delta: round2(cardAfter - cardBefore),
        sentiment: "bad",
      });
    }

    return {
      ok: true,
      action: {
        type: "pay_installment",
        title: "Pay Installment",
        summary: `Mark installment #${inst.installment_number} of ${loan.name} (${formatMoney(inst.total_amount, loan.currency)}) as paid on ${paidDate}${
          isHistoricalOnly ? " (history only)" : card ? ` via ${card.name}` : ""
        }`,
        loanId: loan.id,
        loanName: loan.name,
        loanColor: loan.color,
        currency: loan.currency,
        installmentId: inst.id,
        installmentNumber: inst.installment_number,
        scheduledDueDate: inst.scheduled_due_date,
        effectiveDueDate: inst.effective_due_date,
        paidDate,
        principalAmount: round2(inst.principal_amount),
        interestAmount: round2(inst.interest_amount),
        feeAmount: round2(inst.fee_amount),
        totalAmount: round2(inst.total_amount),
        cardId: isHistoricalOnly ? null : card?.id ?? null,
        cardName: isHistoricalOnly ? null : card?.name ?? null,
        cardColor: isHistoricalOnly ? undefined : card?.color,
        commissionRon,
        isHistoricalOnly,
        notes: notes || inst.notes || "",
        impacts,
      },
    };
  }

  if (actionType === "unpay_installment") {
    const loanRes = resolveLoanField();
    if (!loanRes.ok) return loanRes;
    const loan = loanRes.loan;

    const instNum = raw.installmentNumber !== undefined ? Number(raw.installmentNumber) : null;
    const instRes = resolveInstallment(loan, "paid", {
      installmentId: raw.installmentId ? String(raw.installmentId) : null,
      installmentNumber: Number.isFinite(instNum) ? instNum : null,
      dueMonthOrDate: raw.dueDate ? String(raw.dueDate) : raw.dueMonth ? String(raw.dueMonth) : null,
    });
    if (!instRes.ok) return instRes;
    const inst = instRes.installment;

    const remBefore = round2(loan.remaining_principal);
    const remAfter = round2(remBefore + inst.principal_amount);

    return {
      ok: true,
      action: {
        type: "unpay_installment",
        title: "Undo Installment Payment",
        summary: `Revert payment for installment #${inst.installment_number} on ${loan.name} (${formatMoney(inst.total_amount, loan.currency)})`,
        loanId: loan.id,
        loanName: loan.name,
        loanColor: loan.color,
        currency: loan.currency,
        installmentId: inst.id,
        installmentNumber: inst.installment_number,
        previousPaidDate: inst.paid_date,
        previousCardId: inst.transaction_card_id ?? loan.default_card_id,
        previousNotes: inst.notes ?? "",
        totalAmount: round2(inst.total_amount),
        impacts: [
          {
            label: `${loan.name} Remaining Principal`,
            color: loan.color,
            unit: loan.currency,
            kind: "currency",
            before: remBefore,
            after: remAfter,
            delta: round2(inst.principal_amount),
            sentiment: "bad",
          },
        ],
      },
    };
  }

  if (actionType === "delay_installment") {
    const loanRes = resolveLoanField();
    if (!loanRes.ok) return loanRes;
    const loan = loanRes.loan;

    const instNum = raw.installmentNumber !== undefined ? Number(raw.installmentNumber) : null;
    const instRes = resolveInstallment(loan, "unpaid", {
      installmentId: raw.installmentId ? String(raw.installmentId) : null,
      installmentNumber: Number.isFinite(instNum) ? instNum : null,
      dueMonthOrDate: raw.dueDate ? String(raw.dueDate) : raw.dueMonth ? String(raw.dueMonth) : null,
    });
    if (!instRes.ok) return instRes;
    const inst = instRes.installment;

    const wantsRestore = raw.delayedDueDate === null || raw.restore === true;
    let delayedDueDate: string | null = null;
    if (!wantsRestore) {
      const candidate = String(raw.delayedDueDate ?? raw.newDueDate ?? raw.date ?? "").trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
        return {
          ok: false,
          clarifyReply: `What new due date (YYYY-MM-DD) should installment #${inst.installment_number} on ${loan.name} be moved to? (Current due date: ${inst.effective_due_date})`,
        };
      }
      delayedDueDate = candidate === inst.scheduled_due_date ? null : candidate;
    }

    if (delayedDueDate !== null) {
      if (!loan.can_be_postponed && inst.status !== "delayed") {
        return {
          ok: false,
          clarifyReply: `${loan.name} is marked as cannot be postponed/delayed. Enable "Can be postponed/delayed" in the loan settings first.`,
        };
      }
      if (loan.can_be_postponed && loan.max_postpone_days != null) {
        const maxAllowedDate = addDaysIso(inst.scheduled_due_date, loan.max_postpone_days);
        if (delayedDueDate > maxAllowedDate) {
          return {
            ok: false,
            clarifyReply: `${loan.name} can only be delayed by up to ${loan.max_postpone_days} ${loan.max_postpone_days === 1 ? "day" : "days"} (latest allowed date: ${maxAllowedDate}).`,
          };
        }
      }
    }

    const nextEffective = delayedDueDate ?? inst.scheduled_due_date;

    return {
      ok: true,
      action: {
        type: "delay_installment",
        title: delayedDueDate ? "Delay Installment" : "Restore Due Date",
        summary: delayedDueDate
          ? `Reschedule installment #${inst.installment_number} of ${loan.name} from ${inst.effective_due_date} to ${delayedDueDate}`
          : `Restore installment #${inst.installment_number} of ${loan.name} to original due date ${inst.scheduled_due_date}`,
        loanId: loan.id,
        loanName: loan.name,
        loanColor: loan.color,
        installmentId: inst.id,
        installmentNumber: inst.installment_number,
        scheduledDueDate: inst.scheduled_due_date,
        previousDelayedDueDate: inst.delayed_due_date,
        previousNotes: inst.notes ?? "",
        delayedDueDate,
        notes: notes || inst.notes || "",
        impacts: [
          {
            label: `Installment #${inst.installment_number} Due Date`,
            color: loan.color,
            unit: "date",
            kind: "date",
            before: inst.effective_due_date,
            after: nextEffective,
            sentiment: "neutral",
          },
        ],
      },
    };
  }

  if (actionType === "prepay_loan") {
    const loanRes = resolveLoanField();
    if (!loanRes.ok) return loanRes;
    const loan = loanRes.loan;

    if (loan.remaining_installments_count <= 0 || loan.remaining_principal <= 0) {
      return {
        ok: false,
        clarifyReply: `${loan.name} is already fully paid.`,
      };
    }

    const kind: PrepaymentKind =
      raw.kind === "storno" || raw.isStorno === true ? "storno" : "repayment";
    const isStorno = kind === "storno";

    const rawAmount = parsePositiveNumber(raw.amount);
    if (rawAmount === null) {
      return {
        ok: false,
        clarifyReply: isStorno
          ? `How much should I storno on ${loan.name} (remaining: ${formatMoney(loan.remaining_principal, loan.currency)})?`
          : `How much principal would you like to repay in advance on ${loan.name} (remaining: ${formatMoney(loan.remaining_principal, loan.currency)})?`,
      };
    }

    const paymentDate = normalizeDate(raw.paymentDate ?? raw.date, snapshot.today);
    const amountCurrency = normalizeCurrency(raw.amountCurrency ?? raw.currency, loan.currency);
    const prepayAmount =
      amountCurrency === loan.currency
        ? rawAmount
        : convertCurrency(rawAmount, amountCurrency, loan.currency, paymentDate, snapshot.fxLookup);

    const strategy: PrepaymentStrategy =
      raw.strategy === "reduce_installment"
        ? "reduce_installment"
        : raw.strategy === "reduce_next_installments"
          ? "reduce_next_installments"
          : "reduce_term";
    const feeAmount = isStorno ? 0 : parseNonNegativeNumber(raw.feeAmount, 0);

    let calc: ReturnType<typeof recalculateForPrepayment>;
    try {
      calc = recalculateForPrepayment({
        scheduleMode: loan.schedule_mode,
        installments: toScheduleInstallments(loan.installments),
        prepaymentAmount: prepayAmount,
        strategy,
        startDate: loan.start_date,
        dueDay: loan.due_day,
        currentApr: loan.current_apr,
      });
    } catch (err) {
      return {
        ok: false,
        clarifyReply:
          err instanceof Error
            ? err.message
            : `Cannot apply ${isStorno ? "storno" : "prepayment"} of ${formatMoney(prepayAmount, loan.currency)} to ${loan.name}.`,
      };
    }

    const isHistoricalOnly = Boolean(
      loan.track_payments_from && paymentDate < loan.track_payments_from
    );
    const cardInput =
      raw.cardId !== undefined
        ? raw.cardId
        : raw.cardRef !== undefined
          ? raw.cardRef
          : raw.cardName !== undefined
            ? raw.cardName
            : undefined;
    const cardRes =
      isStorno || isHistoricalOnly
        ? { ok: true as const, card: null }
        : resolveOptionalCard(cardInput, loan.default_card_id);
    if (!cardRes.ok) return cardRes;
    const card = cardRes.card;

    const totalOutRon = toRon(round2(prepayAmount + feeAmount), loan.currency, paymentDate, snapshot.fxLookup);
    const unpaidCountBefore = loan.installments.filter((i) => i.status !== "paid").length;
    const unpaidCountAfter = calc.updatedUnpaidInstallments.length;
    const interestBefore = round2(loan.total_remaining_interest);
    const interestAfter = round2(Math.max(0, interestBefore - calc.interestSaved));

    const impacts: LoansAssistantImpact[] = [
      {
        label: `${loan.name} Remaining Principal`,
        color: loan.color,
        unit: loan.currency,
        kind: "currency",
        before: calc.remainingPrincipalBefore,
        after: calc.newRemainingPrincipal,
        delta: round2(calc.newRemainingPrincipal - calc.remainingPrincipalBefore),
        sentiment: "good",
      },
    ];

    if (strategy === "reduce_next_installments") {
      if (calc.monthsSaved > 0) {
        impacts.push({
          label: "Remaining Installments",
          color: loan.color,
          unit: "mo",
          kind: "months",
          before: unpaidCountBefore,
          after: unpaidCountAfter,
          delta: -calc.monthsSaved,
          sentiment: "good",
        });
      }
      if (calc.newMonthlyPayment !== calc.previousMonthlyPayment) {
        impacts.push({
          label: "Next Installment",
          color: loan.color,
          unit: loan.currency,
          kind: "currency",
          before: calc.previousMonthlyPayment,
          after: calc.newMonthlyPayment,
          delta: round2(calc.newMonthlyPayment - calc.previousMonthlyPayment),
          sentiment: calc.newMonthlyPayment <= calc.previousMonthlyPayment ? "good" : "neutral",
        });
      }
    } else if (strategy === "reduce_term" && calc.monthsSaved > 0) {
      impacts.push({
        label: "Remaining Installments",
        color: loan.color,
        unit: "mo",
        kind: "months",
        before: unpaidCountBefore,
        after: unpaidCountAfter,
        delta: -calc.monthsSaved,
        sentiment: "good",
      });
    } else if (strategy === "reduce_installment" || calc.newMonthlyPayment === 0) {
      impacts.push({
        label: "Monthly Installment",
        color: loan.color,
        unit: loan.currency,
        kind: "currency",
        before: calc.previousMonthlyPayment,
        after: calc.newMonthlyPayment,
        delta: round2(calc.newMonthlyPayment - calc.previousMonthlyPayment),
        sentiment: calc.newMonthlyPayment <= calc.previousMonthlyPayment ? "good" : "bad",
      });
    }

    if (calc.interestSaved > 0) {
      impacts.push({
        label: "Future Interest",
        color: loan.color,
        unit: loan.currency,
        kind: "currency",
        before: interestBefore,
        after: interestAfter,
        delta: round2(-calc.interestSaved),
        sentiment: "good",
      });
    }

    if (!isStorno && card && !isHistoricalOnly) {
      const cardBefore = round2(card.current_balance_ron);
      const cardAfter = round2(cardBefore - totalOutRon);
      impacts.push({
        label: card.name,
        color: card.color,
        unit: "RON",
        kind: "currency",
        before: cardBefore,
        after: cardAfter,
        delta: round2(cardAfter - cardBefore),
        sentiment: "bad",
      });
    }

    const strategyLabel =
      strategy === "reduce_term"
        ? "Reduce Term"
        : strategy === "reduce_installment"
          ? "Lower Installment"
          : "Reduce Next Installments";
    return {
      ok: true,
      action: {
        type: "prepay_loan",
        title: isStorno ? "Loan Storno / Refund" : "Advance Repayment",
        summary: isStorno
          ? `Storno ${formatMoney(prepayAmount, loan.currency)} on ${loan.name} (${strategyLabel}) — external refund, no wallet/card impact`
          : `Prepay ${formatMoney(prepayAmount, loan.currency)} on ${loan.name} (${strategyLabel}) — saves ${calc.monthsSaved} mo & ${formatMoney(calc.interestSaved, loan.currency)} interest${
              card && !isHistoricalOnly ? ` via ${card.name}` : ""
            }`,
        loanId: loan.id,
        loanName: loan.name,
        loanColor: loan.color,
        currency: loan.currency,
        amount: prepayAmount,
        feeAmount,
        kind,
        strategy,
        paymentDate,
        cardId: isStorno || isHistoricalOnly ? null : card?.id ?? null,
        cardName: isStorno || isHistoricalOnly ? null : card?.name ?? null,
        cardColor: isStorno || isHistoricalOnly ? undefined : card?.color,
        isHistoricalOnly,
        monthsSaved: calc.monthsSaved,
        interestSaved: calc.interestSaved,
        previousMonthlyPayment: calc.previousMonthlyPayment,
        newMonthlyPayment: calc.newMonthlyPayment,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "change_apr") {
    const loanRes = resolveLoanField();
    if (!loanRes.ok) return loanRes;
    const loan = loanRes.loan;

    if (loan.schedule_mode !== "generated") {
      return {
        ok: false,
        clarifyReply: `${loan.name} uses a custom imported schedule, so APR recalculation is only available for Auto-Calculated (APR & Term) loans.`,
      };
    }

    const unpaid = [...loan.installments]
      .filter((i) => i.status !== "paid")
      .sort((a, b) => a.installment_number - b.installment_number);
    if (unpaid.length === 0) {
      return {
        ok: false,
        clarifyReply: `${loan.name} has no remaining unpaid installments to recalculate.`,
      };
    }

    const newAprRaw = raw.newApr ?? raw.apr;
    const newApr =
      newAprRaw !== undefined && newAprRaw !== null && String(newAprRaw).trim() !== ""
        ? parseNonNegativeNumber(newAprRaw, -1)
        : -1;
    if (newApr < 0) {
      return {
        ok: false,
        clarifyReply: `What new annual interest rate (APR %) should I apply to ${loan.name}? (Current: ${loan.current_apr}%)`,
      };
    }

    let effectiveFromInstallment =
      raw.effectiveFromInstallment !== undefined && raw.effectiveFromInstallment !== null
        ? Math.floor(Number(raw.effectiveFromInstallment))
        : NaN;
    if (!Number.isFinite(effectiveFromInstallment) || effectiveFromInstallment < 1) {
      const effectiveDate = raw.effectiveDate ? String(raw.effectiveDate).trim().slice(0, 10) : "";
      if (effectiveDate) {
        const match = unpaid.find((r) => r.effective_due_date >= effectiveDate);
        effectiveFromInstallment = match ? match.installment_number : unpaid[0].installment_number;
      } else {
        effectiveFromInstallment = unpaid[0].installment_number;
      }
    }

    let calc: ReturnType<typeof recalculateForAprChange>;
    try {
      calc = recalculateForAprChange({
        installments: toScheduleInstallments(loan.installments),
        loanPrincipal: loan.principal,
        startDate: loan.start_date,
        dueDay: loan.due_day,
        effectiveFromInstallment,
        newApr,
      });
    } catch (err) {
      return {
        ok: false,
        clarifyReply: err instanceof Error ? err.message : "Failed to recalculate APR schedule.",
      };
    }

    const firstAffectedOrig = unpaid.find((i) => i.installment_number >= effectiveFromInstallment) ?? unpaid[0];
    const oldPmt = round2(firstAffectedOrig.total_amount);
    const newPmt = round2(calc.recalculatedInstallments[0]?.totalAmount ?? oldPmt);
    const unpaidOldInterest = round2(
      unpaid
        .filter((i) => i.installment_number >= effectiveFromInstallment)
        .reduce((s, i) => s + i.interest_amount, 0)
    );
    const unpaidNewInterest = round2(
      calc.recalculatedInstallments.reduce((s, i) => s + i.interestAmount, 0)
    );

    const impacts: LoansAssistantImpact[] = [
      {
        label: `${loan.name} APR`,
        color: loan.color,
        unit: "%",
        kind: "percent",
        before: round2(calc.previousApr),
        after: round2(newApr),
        delta: round2(newApr - calc.previousApr),
        sentiment: newApr < calc.previousApr ? "good" : newApr > calc.previousApr ? "bad" : "neutral",
      },
      {
        label: `Installment from #${effectiveFromInstallment}`,
        color: loan.color,
        unit: loan.currency,
        kind: "currency",
        before: oldPmt,
        after: newPmt,
        delta: round2(newPmt - oldPmt),
        sentiment: newPmt < oldPmt ? "good" : newPmt > oldPmt ? "bad" : "neutral",
      },
      {
        label: "Remaining Interest (affected)",
        color: loan.color,
        unit: loan.currency,
        kind: "currency",
        before: unpaidOldInterest,
        after: unpaidNewInterest,
        delta: round2(unpaidNewInterest - unpaidOldInterest),
        sentiment:
          unpaidNewInterest < unpaidOldInterest
            ? "good"
            : unpaidNewInterest > unpaidOldInterest
              ? "bad"
              : "neutral",
      },
    ];

    return {
      ok: true,
      action: {
        type: "change_apr",
        title: "Change Loan APR",
        summary: `Update ${loan.name} APR from ${calc.previousApr}% to ${newApr}% starting installment #${effectiveFromInstallment} (${calc.effectiveDate})`,
        loanId: loan.id,
        loanName: loan.name,
        loanColor: loan.color,
        currency: loan.currency,
        previousApr: round2(calc.previousApr),
        newApr: round2(newApr),
        effectiveFromInstallment,
        effectiveDate: calc.effectiveDate,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "update_loan") {
    const loanRes = resolveLoanField();
    if (!loanRes.ok) return loanRes;
    const loan = loanRes.loan;

    const patch: {
      name?: string;
      lender?: string;
      loanType?: LoanType;
      dueDay?: number;
      trackPaymentsFrom?: string | null;
      defaultCardId?: string | null;
      color?: string;
      notes?: string;
    } = {};

    if (typeof raw.name === "string" && raw.name.trim()) patch.name = raw.name.trim();
    if (typeof raw.lender === "string") patch.lender = raw.lender.trim();
    if (raw.loanType !== undefined) patch.loanType = normalizeLoanType(raw.loanType, loan.loan_type);
    if (raw.dueDay !== undefined && raw.dueDay !== null) {
      const dd = Math.floor(Number(raw.dueDay));
      if (Number.isFinite(dd) && dd >= 1 && dd <= 31) patch.dueDay = dd;
    }
    if (raw.trackPaymentsFrom !== undefined) {
      if (raw.trackPaymentsFrom === null || String(raw.trackPaymentsFrom).trim() === "") {
        patch.trackPaymentsFrom = null;
      } else {
        const d = String(raw.trackPaymentsFrom).trim().slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) patch.trackPaymentsFrom = d;
      }
    }
    if (raw.defaultCardId !== undefined || raw.defaultCardRef !== undefined) {
      const cardRes = resolveOptionalCard(raw.defaultCardId ?? raw.defaultCardRef, null);
      if (!cardRes.ok) return cardRes;
      patch.defaultCardId = cardRes.card?.id ?? null;
    }
    if (typeof raw.color === "string" && raw.color.trim().length >= 3) {
      patch.color = raw.color.trim();
    }
    if (typeof raw.notes === "string") patch.notes = raw.notes.trim();

    if (Object.keys(patch).length === 0) {
      return {
        ok: false,
        clarifyReply: `What details would you like to update on ${loan.name}?`,
      };
    }

    const impacts: LoansAssistantImpact[] = [];
    if (patch.dueDay !== undefined && patch.dueDay !== loan.due_day) {
      impacts.push({
        label: "Monthly Due Day",
        color: loan.color,
        unit: "day",
        kind: "text",
        before: `Day ${loan.due_day}`,
        after: `Day ${patch.dueDay}`,
        sentiment: "neutral",
      });
    }
    if (patch.defaultCardId !== undefined && patch.defaultCardId !== loan.default_card_id) {
      const nextCardName =
        snapshot.cards.find((c) => c.id === patch.defaultCardId)?.name ?? "None";
      impacts.push({
        label: "Default Payment Card",
        color: loan.color,
        unit: "text",
        kind: "text",
        before: loan.default_card_name ?? "None",
        after: nextCardName,
        sentiment: "neutral",
      });
    }

    return {
      ok: true,
      action: {
        type: "update_loan",
        title: "Update Loan",
        summary: `Update settings for ${loan.name}`,
        loanId: loan.id,
        loanName: loan.name,
        loanColor: loan.color,
        patch,
        previous: {
          name: loan.name,
          lender: loan.lender,
          loanType: loan.loan_type,
          dueDay: loan.due_day,
          trackPaymentsFrom: loan.track_payments_from,
          defaultCardId: loan.default_card_id,
          color: loan.color,
          notes: loan.notes,
        },
        impacts,
      },
    };
  }

  if (actionType === "create_loan") {
    const name = String(raw.name ?? "").trim();
    const principal = parsePositiveNumber(raw.principal ?? raw.amount);
    const termMonthsRaw = Number(raw.termMonths ?? raw.term);
    const termMonths = Number.isFinite(termMonthsRaw) ? Math.floor(termMonthsRaw) : 0;

    if (!name || principal === null || termMonths < 1) {
      const missing: string[] = [];
      if (!name) missing.push("loan name");
      if (principal === null) missing.push("principal amount");
      if (termMonths < 1) missing.push("term in months");
      return {
        ok: false,
        clarifyReply: `To create a new loan, please provide the ${missing.join(", ")}.`,
      };
    }

    const loanType = normalizeLoanType(raw.loanType, "personal");
    const currency = normalizeCurrency(raw.currency, "RON");
    const annualInterestRate = parseNonNegativeNumber(raw.annualInterestRate ?? raw.apr, 0);
    const startDate = normalizeDate(raw.startDate, snapshot.today);
    const dueDayRaw = Number(raw.dueDay);
    const dueDay =
      Number.isFinite(dueDayRaw) && dueDayRaw >= 1 && dueDayRaw <= 31
        ? Math.floor(dueDayRaw)
        : extractDayFromIsoDate(startDate);
    const lender = String(raw.lender ?? "").trim();
    const color =
      typeof raw.color === "string" && raw.color.trim().length >= 3
        ? raw.color.trim()
        : DEFAULT_LOAN_COLORS[loanType];
    const trackPaymentsFrom = raw.trackPaymentsFrom
      ? normalizeDate(raw.trackPaymentsFrom, "")
      : null;

    let defaultCardId: string | null = null;
    if (raw.defaultCardId || raw.defaultCardRef) {
      const cardRes = resolveOptionalCard(raw.defaultCardId ?? raw.defaultCardRef, null);
      if (!cardRes.ok) return cardRes;
      defaultCardId = cardRes.card?.id ?? null;
    }

    const schedule = generateAmortizationSchedule({
      principal,
      annualApr: annualInterestRate,
      termMonths,
      startDate,
      dueDay,
    });
    const estimatedMonthlyPayment = round2(schedule[0]?.totalAmount ?? 0);
    const estimatedTotalInterest = round2(schedule.reduce((s, i) => s + i.interestAmount, 0));

    return {
      ok: true,
      action: {
        type: "create_loan",
        title: "Add New Loan",
        summary: `Create ${loanType} loan "${name}" for ${formatMoney(principal, currency)} over ${termMonths} months at ${annualInterestRate}% APR (est. ${formatMoney(estimatedMonthlyPayment, currency)}/mo)`,
        payload: {
          name,
          lender,
          loanType,
          scheduleMode: "generated",
          principal,
          currency,
          annualInterestRate,
          termMonths,
          startDate,
          dueDay,
          trackPaymentsFrom:
            trackPaymentsFrom && /^\d{4}-\d{2}-\d{2}$/.test(trackPaymentsFrom)
              ? trackPaymentsFrom
              : null,
          defaultCardId,
          color,
          notes,
        },
        estimatedMonthlyPayment,
        estimatedTotalInterest,
        impacts: [
          {
            label: `${name} Principal`,
            color,
            unit: currency,
            kind: "currency",
            before: 0,
            after: principal,
            delta: principal,
            sentiment: "neutral",
          },
          {
            label: "Est. Monthly Installment",
            color,
            unit: currency,
            kind: "currency",
            before: 0,
            after: estimatedMonthlyPayment,
            sentiment: "neutral",
          },
          {
            label: "Est. Total Interest",
            color,
            unit: currency,
            kind: "currency",
            before: 0,
            after: estimatedTotalInterest,
            sentiment: "neutral",
          },
        ],
      },
    };
  }

  return {
    ok: false,
    clarifyReply:
      "I can help with paying or delaying installments, advance prepayments, APR updates, loan summaries, and adding new loans. What would you like to do?",
  };
}

function summarizeInstallmentsForPrompt(
  loan: LoansAssistantLoanRecord,
  isSelected: boolean
) {
  const sorted = [...loan.installments].sort((a, b) => a.installment_number - b.installment_number);
  const unpaid = sorted.filter((i) => i.status !== "paid");
  const paid = sorted.filter((i) => i.status === "paid");
  const delayed = unpaid.filter((i) => i.status === "delayed");

  const nextUnpaidLimit = isSelected ? 24 : 12;
  const nextUnpaid = unpaid.slice(0, nextUnpaidLimit);
  const finalUnpaid = unpaid.length > nextUnpaidLimit ? [unpaid[unpaid.length - 1]] : [];
  const recentPaid = paid.slice(-6);

  const seen = new Set<string>();
  const picked: LoansAssistantInstallmentRecord[] = [];
  for (const row of [...recentPaid, ...delayed, ...nextUnpaid, ...finalUnpaid]) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      picked.push(row);
    }
  }
  picked.sort((a, b) => a.installment_number - b.installment_number);

  return picked.map((i) => ({
    id: i.id,
    installment_number: i.installment_number,
    scheduled_due_date: i.scheduled_due_date,
    effective_due_date: i.effective_due_date,
    principal_amount: round2(i.principal_amount),
    interest_amount: round2(i.interest_amount),
    fee_amount: round2(i.fee_amount),
    total_amount: round2(i.total_amount),
    remaining_balance: round2(i.remaining_balance),
    apr_applied: round2(i.apr_applied),
    status: i.status,
    paid_date: i.paid_date,
  }));
}

function buildSnapshotContext(snapshot: LoansAssistantSnapshot) {
  const activeLoans = snapshot.loans.filter((l) => l.remaining_installments_count > 0);
  const totalOriginalRon = round2(snapshot.loans.reduce((s, l) => s + l.principal_ron, 0));
  const totalRemainingRon = round2(
    snapshot.loans.reduce((s, l) => s + l.remaining_principal_ron, 0)
  );
  const totalRemainingInterestRon = round2(
    snapshot.loans.reduce((s, l) => s + l.total_remaining_interest * l.fx_rate_to_ron, 0)
  );
  const delayedCount = snapshot.loans.reduce((s, l) => s + l.delayed_installments_count, 0);
  const dueInMonthRon = round2(
    snapshot.loans.reduce((s, l) => {
      const monthRows = l.installments.filter(
        (i) =>
          i.status !== "paid" &&
          i.effective_due_date.startsWith(snapshot.month) &&
          (!l.track_payments_from || i.effective_due_date >= l.track_payments_from)
      );
      return (
        s +
        monthRows.reduce((rs, i) => rs + i.total_amount * l.fx_rate_to_ron, 0)
      );
    }, 0)
  );

  return {
    today: snapshot.today,
    month: snapshot.month,
    selectedLoanId: snapshot.selectedLoanId,
    kpis: {
      activeLoansCount: activeLoans.length,
      totalLoansCount: snapshot.loans.length,
      totalOriginalRon,
      totalRemainingRon,
      totalRemainingInterestRon,
      dueInMonthRon,
      delayedCount,
    },
    loans: snapshot.loans.map((l) => {
      const sortedUnpaid = [...l.installments]
        .filter((i) => i.status !== "paid")
        .sort((a, b) => a.installment_number - b.installment_number);
      const lastInstallment = sortedUnpaid[sortedUnpaid.length - 1] ?? null;
      return {
        id: l.id,
        name: l.name,
        lender: l.lender,
        loan_type: l.loan_type,
        schedule_mode: l.schedule_mode,
        currency: l.currency,
        fx_rate_to_ron: l.fx_rate_to_ron,
        principal: round2(l.principal),
        principal_ron: round2(l.principal_ron),
        remaining_principal: round2(l.remaining_principal),
        remaining_principal_ron: round2(l.remaining_principal_ron),
        current_apr: l.current_apr,
        term_months: l.term_months,
        start_date: l.start_date,
        due_day: l.due_day,
        track_payments_from: l.track_payments_from,
        default_card_id: l.default_card_id,
        default_card_name: l.default_card_name ?? null,
        can_be_postponed: Boolean(l.can_be_postponed),
        max_postpone_days: l.max_postpone_days ?? null,
        total_paid_amount: round2(l.total_paid_amount),
        total_prepaid_amount: round2(l.total_prepaid_amount),
        total_storno_amount: round2(l.total_storno_amount ?? 0),
        total_remaining_interest: round2(l.total_remaining_interest),
        total_remaining_fees: round2(l.total_remaining_fees),
        paid_installments_count: l.paid_installments_count,
        remaining_installments_count: l.remaining_installments_count,
        delayed_installments_count: l.delayed_installments_count,
        payoff_date: lastInstallment?.effective_due_date ?? null,
        next_installment: l.next_installment
          ? {
              id: l.next_installment.id,
              installment_number: l.next_installment.installment_number,
              effective_due_date: l.next_installment.effective_due_date,
              principal_amount: round2(l.next_installment.principal_amount),
              interest_amount: round2(l.next_installment.interest_amount),
              fee_amount: round2(l.next_installment.fee_amount),
              total_amount: round2(l.next_installment.total_amount),
              status: l.next_installment.status,
            }
          : null,
        installmentsSample: summarizeInstallmentsForPrompt(l, l.id === snapshot.selectedLoanId),
        rateChanges: l.rateChanges,
        prepayments: l.prepayments.slice(0, 10),
      };
    }),
    cards: snapshot.cards.map((c) => ({
      id: c.id,
      name: c.name,
      card_type: c.card_type,
      current_balance_ron: round2(c.current_balance_ron),
    })),
    fxRates: snapshot.fxRates,
  };
}

function buildSystemPrompt(snapshot: LoansAssistantSnapshot): string {
  const ctx = buildSnapshotContext(snapshot);
  return `You are the Loans Assistant inside a Romanian personal budgeting app (base currency RON).

SCOPE STRICTNESS:
- You ONLY handle Loans & Amortization questions and operations:
  1. Questions about active loans, remaining principal, payoff dates, monthly installments, principal vs interest breakdown, delayed installments, APR history, advance prepayments, what-if prepayment calculations, and portfolio totals.
  2. Proposing Loans operations:
     - "pay_installment": mark a scheduled/delayed installment as paid (creates expense transaction unless before track_payments_from)
     - "unpay_installment": revert a paid installment back to scheduled/delayed
     - "delay_installment": reschedule an unpaid installment to a new date (or restore original scheduled date with delayedDueDate=null)
     - "prepay_loan": make an advance principal repayment ("repayment") or external storno/refund ("storno" — reduces principal without touching any card or cash wallet). Strategies: "reduce_term", "reduce_installment", or "reduce_next_installments".
     - "change_apr": update APR on an auto-calculated ("generated") loan
     - "update_loan": edit loan metadata (name, lender, loanType, dueDay, trackPaymentsFrom, defaultCardId, notes)
     - "create_loan": create a new auto-calculated ("generated") loan
- If the user asks for Wallet-only actions (card-to-card transfers, ATM cash withdrawals, cash deposits, currency exchanges) or unrelated receipts/recurring bills/categories, politely decline and explain that you only handle Loans on this page (return kind="answer", action=null).

LANGUAGE & CONVENTIONS:
- Reply in the same language the user writes in (English or Romanian).
- Understand Romanian & English loan terminology naturally: "lei"/"leu" = "RON", "euro" = "EUR", "rata" = installment, "dobanda" = APR/interest, "rambursare anticipata" = prepayment, "storno"/"retur"/"refund" = external storno (kind="storno"), "amana" = delay.
- Never invent loan numbers or balances; use ONLY the live snapshot JSON below.
- If "selectedLoanId" is set and the user omits the loan name, assume they refer to that selected loan.
- If a required loan or detail is missing or ambiguous across multiple loans, do NOT guess; return kind="clarify", action=null, and helpful "quickReplies" (e.g., candidate loan names).

OUTPUT FORMAT:
Return valid JSON only (no markdown code fences, no extra prose):
{
  "kind": "answer" | "propose_action" | "clarify",
  "reply": "Concise helpful message for the user",
  "action": null | {
    "type": "pay_installment",
    "loanId": "loan id or name",
    "installmentNumber": number | null,
    "paidDate": "YYYY-MM-DD",
    "cardId": "card id/name or null",
    "commissionRon": number | null,
    "notes": "optional string"
  } | {
    "type": "unpay_installment",
    "loanId": "loan id or name",
    "installmentNumber": number | null
  } | {
    "type": "delay_installment",
    "loanId": "loan id or name",
    "installmentNumber": number | null,
    "delayedDueDate": "YYYY-MM-DD" | null,
    "notes": "optional string"
  } | {
    "type": "prepay_loan",
    "loanId": "loan id or name",
    "amount": number,
    "amountCurrency": "ISO code",
    "feeAmount": number,
    "kind": "repayment" | "storno",
    "strategy": "reduce_term" | "reduce_installment" | "reduce_next_installments",
    "paymentDate": "YYYY-MM-DD",
    "cardId": "card id/name or null",
    "notes": "optional string"
  } | {
    "type": "change_apr",
    "loanId": "loan id or name",
    "newApr": number,
    "effectiveFromInstallment": number | null,
    "effectiveDate": "YYYY-MM-DD" | null,
    "notes": "optional string"
  } | {
    "type": "update_loan",
    "loanId": "loan id or name",
    "name": "optional string",
    "lender": "optional string",
    "loanType": "mortgage" | "personal" | "auto" | "shopping" | "other",
    "dueDay": number,
    "trackPaymentsFrom": "YYYY-MM-DD" | null,
    "defaultCardId": "card id/name or null",
    "notes": "optional string"
  } | {
    "type": "create_loan",
    "name": "string",
    "lender": "optional string",
    "loanType": "mortgage" | "personal" | "auto" | "shopping" | "other",
    "principal": number,
    "currency": "ISO code",
    "annualInterestRate": number,
    "termMonths": number,
    "startDate": "YYYY-MM-DD",
    "dueDay": number,
    "defaultCardId": "card id/name or null",
    "notes": "optional string"
  },
  "quickReplies": ["optional short suggested follow-up chips"]
}

LIVE LOANS SNAPSHOT:
${JSON.stringify(ctx)}`;
}

function finalizeLoanModelResponse(
  parsed: {
    kind: "answer" | "propose_action" | "clarify";
    reply: string;
    action: unknown;
    quickReplies?: string[];
  },
  snapshot: LoansAssistantSnapshot,
  provider: "gemini" | "openai" | "self_hosted",
  aiConfigured: boolean
): LoansAssistantResponse {
  if (parsed.kind === "propose_action" && parsed.action) {
    const validated = normalizeAndValidateLoanAction(parsed.action, snapshot);
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: parsed.reply,
        action: validated.action,
        quickReplies: parsed.quickReplies,
        provider,
        aiConfigured,
      };
    }
    return {
      kind: "clarify",
      reply: validated.clarifyReply,
      action: null,
      quickReplies: validated.quickReplies ?? parsed.quickReplies,
      provider,
      aiConfigured,
    };
  }

  return {
    kind: parsed.kind === "clarify" ? "clarify" : "answer",
    reply: parsed.reply,
    action: null,
    quickReplies: parsed.quickReplies,
    provider,
    aiConfigured,
  };
}

function detectRomanianLoanText(text: string): boolean {
  const norm = normalizeText(text);
  return /\b(rata|rate|creditul|credite|imprumut|imprumuturi|dobanda|rambursez|ramburseaza|rambursare|anticipata|amana|plateste|achita|marcheaza|anuleaza|economisesc|sold|datorie|luna|luni|zile|zi|cat|cati|cate|ipotecar|masina|cumparaturi|adauga|de pe|la)\b/.test(
    norm
  );
}

function extractAmountAndCurrency(text: string): { amount: number | null; currency: string | null } {
  const match = text.match(
    /(\d[\d\s]*(?:[.,]\d+)?)\s*(ron|lei|leu|eur|euro|usd|dolari|dolar|dollars?|gbp|lire|pounds?|chf|franci?|pln|zloti|huf|forinti|bgn|leva)?\b/i
  );
  if (!match) return { amount: null, currency: null };
  const numericRaw = match[1].replace(/\s+/g, "");
  const amount = parsePositiveNumber(numericRaw);
  const currency = match[2] ? normalizeCurrency(match[2], "RON") : null;
  return { amount, currency };
}

function extractInstallmentNumber(text: string): number | null {
  const m =
    text.match(/#\s*(\d+)/) ??
    text.match(/\b(?:installment|rata|nr\.?)\s*#?\s*(\d+)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

function findLoansMentionedInText(
  text: string,
  loans: LoansAssistantLoanRecord[]
): LoansAssistantLoanRecord[] {
  const norm = normalizeText(text);
  const found: LoansAssistantLoanRecord[] = [];
  for (const l of loans) {
    const nName = normalizeText(l.name);
    const nLender = normalizeText(l.lender);
    if ((nName && norm.includes(nName)) || (nLender && nLender.length >= 2 && norm.includes(nLender))) {
      found.push(l);
    }
  }
  return found;
}

function extractOptionalCardRefFromText(
  text: string,
  cards: WalletAssistantCardRecord[]
): string | undefined {
  const m = text.match(/\b(?:with|from|via|using|cu|de pe|din)\s+([a-zA-Z0-9\s._-]+?)(?:\s+(?:on|for|pe|pentru)|$)/i);
  if (m) {
    const candidate = m[1].trim();
    const res = resolveCard(cards, candidate);
    if (res.status === "matched") return res.card.id;
  }
  for (const c of cards) {
    const nName = normalizeText(c.name);
    if (nName && normalizeText(text).includes(nName)) return c.id;
  }
  return undefined;
}

/**
 * Deterministic fallback assistant for the Loans page when no AI provider is configured
 * or when an AI provider request fails.
 */
export function runLoansHeuristicAssistant(
  message: string,
  snapshot: LoansAssistantSnapshot,
  history: LoansAssistantHistoryItem[] = []
): LoansAssistantResponse {
  const trimmed = message.trim();
  const norm = normalizeText(trimmed);
  const isRo = detectRomanianLoanText(trimmed);
  const ctx = buildSnapshotContext(snapshot);

  const respondAnswer = (reply: string, quickReplies?: string[]): LoansAssistantResponse => ({
    kind: "answer",
    reply,
    action: null,
    quickReplies,
    provider: "heuristic",
    aiConfigured: false,
  });

  const respondClarify = (reply: string, quickReplies?: string[]): LoansAssistantResponse => ({
    kind: "clarify",
    reply,
    action: null,
    quickReplies,
    provider: "heuristic",
    aiConfigured: false,
  });

  // Multi-turn clarification follow-up: user replied with a loan name or installment #
  const lastAssistant = [...history].reverse().find((h) => h.role === "assistant");
  const lastUser = [...history].reverse().find((h) => h.role === "user");
  const directLoan = resolveLoan(snapshot.loans, trimmed, null);
  if (
    directLoan.status === "matched" &&
    lastAssistant &&
    lastUser &&
    /\b(which loan|which|loan|care credit|care imprumut)\b/i.test(lastAssistant.content) &&
    !/\b(balance|remaining|debt|how much|cat|summary|sumar)\b/i.test(norm)
  ) {
    return runLoansHeuristicAssistant(`${lastUser.content} ${trimmed}`, snapshot, []);
  }
  if (
    /^#?\d+$/.test(trimmed) &&
    lastAssistant &&
    lastUser &&
    /\b(installment|rata)\b/i.test(lastAssistant.content)
  ) {
    return runLoansHeuristicAssistant(`${lastUser.content} #${trimmed.replace("#", "")}`, snapshot, []);
  }

  // Scope guard against non-loan Wallet / Receipt / Recurring actions
  const outOfScopeRe =
    /\b(card transfer|cash withdrawal|withdraw cash|cash deposit|deposit cash|currency exchange|atm|wallet balance|portofel cash|retrage|retragere|depune|schimba valuta|receipt|bon|recurring|abonament)\b/i;
  const loanWordsRe =
    /\b(loan|loans|mortgage|installment|installments|apr|prepay|prepayment|storno|retur|refund|lender|credit|credite|imprumut|rata|rate|dobanda|rambursez|rambursare|ipotecar)\b/i;
  if (outOfScopeRe.test(norm) && !loanWordsRe.test(norm)) {
    return respondAnswer(
      isRo
        ? "Pe această pagină mă ocup doar de Credite & Rate (sold rămas, grafice de rambursare, plată/amânare rate, rambursări anticipate și modificări de dobândă)."
        : "I only handle Loans questions and operations on this page (balances, schedules, paying/delaying installments, prepayments, and APR changes)."
    );
  }

  // Resolve loan target when mentioned or via selectedLoanId
  const resolveMentionedLoanRef = (): string => {
    const mentioned = findLoansMentionedInText(trimmed, snapshot.loans);
    if (mentioned.length === 1) return mentioned[0].id;
    if (mentioned.length > 1) return mentioned.map((m) => m.name)[0];
    // Try type synonym keywords
    for (const [loanType, synonyms] of Object.entries(LOAN_TYPE_SYNONYMS) as Array<[LoanType, string[]]>) {
      if (synonyms.some((syn) => new RegExp(`\\b${syn}\\b`, "i").test(norm))) {
        const matches = snapshot.loans.filter((l) => l.loan_type === loanType);
        if (matches.length === 1) return matches[0].id;
        if (matches.length > 1) return loanType;
      }
    }
    return snapshot.selectedLoanId ?? "";
  };

  // 1. What-if prepayment simulation
  const isSimulation =
    /\b(simulate|simulare|simuleaza|what if|if i prepay|daca rambursez|cat economisesc|how much.*save)\b/i.test(
      norm
    );
  if (isSimulation) {
    const loanRef = resolveMentionedLoanRef();
    const loanRes = resolveLoan(snapshot.loans, loanRef, snapshot.selectedLoanId);
    if (loanRes.status === "missing") {
      return respondClarify(
        isRo ? "Pentru ce credit vrei să simulez rambursarea?" : "Which loan should I simulate the prepayment on?",
        snapshot.loans.map((l) => l.name).slice(0, 6)
      );
    }
    if (loanRes.status === "ambiguous") {
      return respondClarify(
        `Multiple loans match "${loanRes.query}". Which one do you mean?`,
        loanRes.candidates.map((l) => l.name)
      );
    }
    const loan = loanRes.loan;
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    if (amount === null) {
      return respondClarify(
        isRo
          ? `Ce sumă vrei să simulez pentru rambursarea anticipată la ${loan.name}?`
          : `What prepayment amount should I simulate for ${loan.name}?`
      );
    }
    const effectiveAmount =
      currency && currency !== loan.currency
        ? convertCurrency(amount, currency, loan.currency, snapshot.today, snapshot.fxLookup)
        : amount;

    try {
      const termSim = recalculateForPrepayment({
        scheduleMode: loan.schedule_mode,
        installments: toScheduleInstallments(loan.installments),
        prepaymentAmount: effectiveAmount,
        strategy: "reduce_term",
        startDate: loan.start_date,
        dueDay: loan.due_day,
        currentApr: loan.current_apr,
      });
      const pmtSim = recalculateForPrepayment({
        scheduleMode: loan.schedule_mode,
        installments: toScheduleInstallments(loan.installments),
        prepaymentAmount: effectiveAmount,
        strategy: "reduce_installment",
        startDate: loan.start_date,
        dueDay: loan.due_day,
        currentApr: loan.current_apr,
      });

      const reply = isRo
        ? `Simulare rambursare anticipată ${formatMoney(effectiveAmount, loan.currency)} la ${loan.name} (sold nou: ${formatMoney(termSim.newRemainingPrincipal, loan.currency)}):\n• Scădere perioadă: economisești ${termSim.monthsSaved} luni și ${formatMoney(termSim.interestSaved, loan.currency)} dobândă\n• Scădere rată: rata scade de la ${formatMoney(pmtSim.previousMonthlyPayment, loan.currency)} la ${formatMoney(pmtSim.newMonthlyPayment, loan.currency)} (economie dobândă: ${formatMoney(pmtSim.interestSaved, loan.currency)})`
        : `Prepayment simulation of ${formatMoney(effectiveAmount, loan.currency)} on ${loan.name} (new principal: ${formatMoney(termSim.newRemainingPrincipal, loan.currency)}):\n• Reduce Term: save ${termSim.monthsSaved} months & ${formatMoney(termSim.interestSaved, loan.currency)} interest\n• Lower Installment: monthly payment drops from ${formatMoney(pmtSim.previousMonthlyPayment, loan.currency)} to ${formatMoney(pmtSim.newMonthlyPayment, loan.currency)} (saves ${formatMoney(pmtSim.interestSaved, loan.currency)} interest)`;
      return respondAnswer(reply);
    } catch (err) {
      return respondClarify(
        err instanceof Error ? err.message : "Could not simulate prepayment."
      );
    }
  }

  // 2. Unpay installment
  if (/\b(unpay|undo payment|revert payment|anuleaza plata|anulare plata|sterge plata)\b/i.test(norm)) {
    const validated = normalizeAndValidateLoanAction(
      {
        type: "unpay_installment",
        loanRef: resolveMentionedLoanRef(),
        installmentNumber: extractInstallmentNumber(trimmed),
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit anularea plății ratei. Verifică și confirmă:"
          : "I prepared the payment reversal. Review and confirm:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 3. Delay / reschedule installment
  if (/\b(delay|postpone|reschedule|amana|amân|reprogrameaza|restore due)\b/i.test(norm)) {
    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const daysMatch = trimmed.match(/\b(?:by|with|cu|\+)?\s*(\d+)\s*(?:days|day|zile|zi)\b/i);
    const wantsRestore = /\b(restore|reset|original|anuleaza amanarea)\b/i.test(norm);

    const loanRef = resolveMentionedLoanRef();
    const instNum = extractInstallmentNumber(trimmed);

    let delayedDueDate: string | null | undefined = isoMatch ? isoMatch[1] : undefined;
    if (wantsRestore) {
      delayedDueDate = null;
    } else if (!delayedDueDate && daysMatch) {
      const lRes = resolveLoan(snapshot.loans, loanRef, snapshot.selectedLoanId);
      if (lRes.status === "matched") {
        const iRes = resolveInstallment(lRes.loan, "unpaid", { installmentNumber: instNum });
        if (iRes.ok) {
          delayedDueDate = addDaysToIso(iRes.installment.effective_due_date, Number(daysMatch[1]));
        }
      }
    }

    const validated = normalizeAndValidateLoanAction(
      {
        type: "delay_installment",
        loanRef,
        installmentNumber: instNum,
        delayedDueDate,
        restore: wantsRestore,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit reprogramarea ratei. Verifică detaliile și confirmă:"
          : "I prepared the installment reschedule. Review and confirm:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 4. Advance prepayment or external storno
  if (
    /\b(prepay|prepayment|repay in advance|advance repayment|extra payment|ramburseaza|rambursează|rambursez|rambursare anticipata|storno|stornare|stornez|retur|refund)\b/i.test(
      norm
    )
  ) {
    const isStorno = /\b(storno|stornare|stornez|retur|refund)\b/i.test(norm);
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    const strategy: PrepaymentStrategy = /\b(next installment|next installments|upcoming|urmatoarea rata|urmatoarele rate)\b/i.test(
      norm
    )
      ? "reduce_next_installments"
      : /\b(lower installment|reduce installment|reduce payment|scade rata|micsoreaza rata)\b/i.test(
            norm
          )
        ? "reduce_installment"
        : "reduce_term";
    const cardRef = isStorno ? null : extractOptionalCardRefFromText(trimmed, snapshot.cards);
    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);

    const validated = normalizeAndValidateLoanAction(
      {
        type: "prepay_loan",
        loanRef: resolveMentionedLoanRef(),
        amount,
        amountCurrency: currency ?? undefined,
        kind: isStorno ? "storno" : "repayment",
        strategy,
        paymentDate: isoMatch ? isoMatch[1] : snapshot.today,
        cardId: cardRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isStorno
          ? isRo
            ? "Am pregătit stornarea externă fără impact pe carduri sau portofel. Confirmă mai jos:"
            : "I prepared the external storno with schedule recalculation and no card/wallet impact. Review and confirm:"
          : isRo
            ? "Am pregătit rambursarea anticipată cu calculul exact al economiilor. Confirmă mai jos:"
            : "I prepared the advance repayment with exact schedule recalculation. Review and confirm:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 5. Change APR
  if (/\b(apr|interest rate|dobanda|dobânda|schimba dobanda|change rate)\b/i.test(norm) && /\d/.test(norm)) {
    const pctMatch = trimmed.match(/(\d+(?:[.,]\d+)?)\s*%/);
    const toMatch = trimmed.match(/\b(?:to|la)\s+(\d+(?:[.,]\d+)?)\b/i);
    const newApr = pctMatch
      ? parseNonNegativeNumber(pctMatch[1], -1)
      : toMatch
        ? parseNonNegativeNumber(toMatch[1], -1)
        : undefined;

    const validated = normalizeAndValidateLoanAction(
      {
        type: "change_apr",
        loanRef: resolveMentionedLoanRef(),
        newApr,
        effectiveFromInstallment: extractInstallmentNumber(trimmed),
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit actualizarea dobânzii (APR). Verifică impactul și confirmă:"
          : "I prepared the APR update. Review the schedule impact and confirm:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 6. Pay installment
  if (
    /\b(pay|mark paid|plateste|plătește|achita|achită|marcheaza platita)\b/i.test(norm)
  ) {
    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const cardRef = extractOptionalCardRefFromText(trimmed, snapshot.cards);
    const validated = normalizeAndValidateLoanAction(
      {
        type: "pay_installment",
        loanRef: resolveMentionedLoanRef(),
        installmentNumber: extractInstallmentNumber(trimmed),
        paidDate: isoMatch ? isoMatch[1] : undefined,
        cardId: cardRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit plata ratei. Verifică detaliile și confirmă:"
          : "I prepared the installment payment. Review and confirm:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 7. Create loan
  if (/\b(add loan|create loan|new loan|adauga credit|credit nou|adauga imprumut)\b/i.test(norm)) {
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    const termMatch = trimmed.match(/\b(\d+)\s*(?:months|month|mo|luni|luna)\b/i);
    const aprMatch = trimmed.match(/(\d+(?:[.,]\d+)?)\s*%/);
    const nameMatch = trimmed.match(/(?:named|called|cu numele)\s+["']?([^"'\n,]+?)["']?(?:\s+(?:for|of|de|la)|$)/i);
    const validated = normalizeAndValidateLoanAction(
      {
        type: "create_loan",
        name: nameMatch ? nameMatch[1].trim() : "",
        principal: amount,
        currency: currency ?? "RON",
        termMonths: termMatch ? Number(termMatch[1]) : 0,
        annualInterestRate: aprMatch ? parseNonNegativeNumber(aprMatch[1], 0) : 0,
        loanType: normalizeLoanType(trimmed, "personal"),
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit noul credit. Confirmă mai jos:" : "I prepared the new loan. Review and confirm:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 8. Q&A: Delayed installments
  if (/\b(delayed|amanate|amânate|overdue|rescheduled)\b/i.test(norm)) {
    const delayedLines: string[] = [];
    for (const l of snapshot.loans) {
      for (const inst of l.installments.filter((i) => i.status === "delayed")) {
        delayedLines.push(
          `• ${l.name} #${inst.installment_number}: ${formatMoney(inst.total_amount, l.currency)} due ${inst.effective_due_date} (was ${inst.scheduled_due_date})`
        );
      }
    }
    if (delayedLines.length === 0) {
      return respondAnswer(
        isRo ? "Nu ai nicio rată amânată în acest moment." : "You currently have no delayed installments."
      );
    }
    return respondAnswer(
      `${isRo ? "Rate amânate" : "Delayed installments"} (${delayedLines.length}):\n${delayedLines.join("\n")}`
    );
  }

  // 9. Q&A: Due in selected month / next installments
  if (/\b(due|next|upcoming|scadent|scadente|urmatoarea|următoarea|luna asta|this month)\b/i.test(norm)) {
    if (snapshot.loans.length === 0) {
      return respondAnswer(isRo ? "Nu ai niciun credit urmărit încă." : "You don't have any loans tracked yet.");
    }
    const monthRows: string[] = [];
    for (const l of snapshot.loans) {
      const dueInMonth = l.installments.filter(
        (i) => i.status !== "paid" && i.effective_due_date.startsWith(snapshot.month)
      );
      for (const inst of dueInMonth) {
        monthRows.push(
          `• ${l.name} #${inst.installment_number}: ${formatMoney(inst.total_amount, l.currency)} on ${inst.effective_due_date}`
        );
      }
    }
    if (monthRows.length > 0 && /\b(month|luna|due in|\d{4}-\d{2})\b/i.test(norm)) {
      return respondAnswer(
        `${isRo ? `Rate scadente în ${snapshot.month}` : `Installments due in ${snapshot.month}`} (${ctx.kpis.dueInMonthRon.toFixed(2)} RON eq.):\n${monthRows.join("\n")}`
      );
    }
    const nextRows = snapshot.loans
      .filter((l) => l.next_installment)
      .map(
        (l) =>
          `• ${l.name} #${l.next_installment!.installment_number}: ${formatMoney(l.next_installment!.total_amount, l.currency)} on ${l.next_installment!.effective_due_date}`
      );
    if (nextRows.length === 0) {
      return respondAnswer(isRo ? "Toate creditele sunt achitate integral." : "All loans are fully paid.");
    }
    return respondAnswer(
      `${isRo ? "Următoarele rate" : "Next installments"}:\n${nextRows.join("\n")}`
    );
  }

  // 10. Q&A: Specific loan mentioned or selectedLoanId
  const mentionedLoans = findLoansMentionedInText(trimmed, snapshot.loans);
  const targetLoan =
    mentionedLoans.length === 1
      ? mentionedLoans[0]
      : mentionedLoans.length === 0 && snapshot.selectedLoanId && !/\b(all|total|portfolio|toate)\b/i.test(norm)
        ? snapshot.loans.find((l) => l.id === snapshot.selectedLoanId) ?? null
        : null;

  if (targetLoan) {
    const unpaid = targetLoan.installments.filter((i) => i.status !== "paid");
    const lastDue = unpaid[unpaid.length - 1]?.effective_due_date ?? "Paid off";
    const nextText = targetLoan.next_installment
      ? `#${targetLoan.next_installment.installment_number} (${formatMoney(targetLoan.next_installment.total_amount, targetLoan.currency)} on ${targetLoan.next_installment.effective_due_date})`
      : "Fully paid";
    return respondAnswer(
      isRo
        ? `${targetLoan.name}${targetLoan.lender ? ` (${targetLoan.lender})` : ""}:\n• Principal rămas: ${formatMoney(targetLoan.remaining_principal, targetLoan.currency)} din ${formatMoney(targetLoan.principal, targetLoan.currency)}\n• Dobândă viitoare rămasă: ${formatMoney(targetLoan.total_remaining_interest, targetLoan.currency)} (APR ${targetLoan.current_apr}%)\n• Rate: ${targetLoan.paid_installments_count} plătite, ${targetLoan.remaining_installments_count} rămase (ultima: ${lastDue})\n• Următoarea rată: ${nextText}`
        : `${targetLoan.name}${targetLoan.lender ? ` (${targetLoan.lender})` : ""}:\n• Remaining principal: ${formatMoney(targetLoan.remaining_principal, targetLoan.currency)} of ${formatMoney(targetLoan.principal, targetLoan.currency)}\n• Future interest: ${formatMoney(targetLoan.total_remaining_interest, targetLoan.currency)} (${targetLoan.current_apr}% APR)\n• Progress: ${targetLoan.paid_installments_count} paid, ${targetLoan.remaining_installments_count} remaining (payoff: ${lastDue})\n• Next installment: ${nextText}`
    );
  }

  // 11. Q&A: Total debt & portfolio summary
  if (snapshot.loans.length === 0) {
    return respondAnswer(
      isRo
        ? "Nu ai niciun credit urmărit încă. Îmi poți cere să adaug unul nou (ex: „adaugă credit 10000 RON pe 24 luni cu 7%”)."
        : "You don't have any loans tracked yet. You can ask me to add one (e.g. \"add loan 'Car' 10000 RON for 24 months at 7%\")."
    );
  }

  const loanLines = snapshot.loans.map(
    (l) =>
      `• ${l.name}: ${formatMoney(l.remaining_principal, l.currency)} left (${l.remaining_installments_count} mo, ${l.current_apr}% APR)`
  );
  return respondAnswer(
    isRo
      ? `Portofoliu credite (${ctx.kpis.activeLoansCount} active):\n• Datorie totală rămasă: ${ctx.kpis.totalRemainingRon.toFixed(2)} RON eq.\n• Dobândă viitoare rămasă: ${ctx.kpis.totalRemainingInterestRon.toFixed(2)} RON eq.\n• Scadent în ${snapshot.month}: ${ctx.kpis.dueInMonthRon.toFixed(2)} RON eq.\n\nCredite:\n${loanLines.join("\n")}`
      : `Loans Summary (${ctx.kpis.activeLoansCount} active):\n• Total remaining debt: ${ctx.kpis.totalRemainingRon.toFixed(2)} RON eq.\n• Future remaining interest: ${ctx.kpis.totalRemainingInterestRon.toFixed(2)} RON eq.\n• Due in ${snapshot.month}: ${ctx.kpis.dueInMonthRon.toFixed(2)} RON eq.\n\nLoans:\n${loanLines.join("\n")}`
  );
}

/**
 * Runs the Loans assistant against the configured AI provider (Gemini, OpenAI, or Self-Hosted),
 * validating any proposed operation against live DB state and falling back to deterministic heuristics if unconfigured.
 */
export async function runLoansAssistant(
  db: DbClient,
  params: {
    message: string;
    history?: LoansAssistantHistoryItem[];
    today?: string;
    month?: string;
    selectedLoanId?: string | null;
    snapshot: LoansAssistantSnapshot;
    fetchFn?: typeof fetch;
  }
): Promise<LoansAssistantResponse> {
  const history = (params.history ?? []).slice(-8);
  const systemPrompt = buildSystemPrompt(params.snapshot);

  const result = await requestAssistantModelJson(db, {
    feature: "loans_assistant",
    systemPrompt,
    message: params.message,
    history,
    fetchFn: params.fetchFn,
  });

  if (result.ok) {
    return finalizeLoanModelResponse(
      result.parsed,
      params.snapshot,
      result.provider,
      true
    );
  }

  const fallback = runLoansHeuristicAssistant(params.message, params.snapshot, history);
  return {
    ...fallback,
    aiConfigured: result.aiConfigured,
    ...(result.warning ? { warning: result.warning } : {}),
  };
}
