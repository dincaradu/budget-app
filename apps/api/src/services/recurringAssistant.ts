import { type DbClient } from "../db";
import { round2, type FxRateLookup } from "./currency";
import {
  normalizeMonthlyEquivalent,
  type RecurringExpenseType,
  type RecurringFlowType,
  type RecurringFrequency,
  type RecurringIncomeType,
  type RecurringOccurrenceStatus,
} from "./recurring";
import type {
  TimelineAssistantCategoryRecord,
} from "./timelineAssistant";
import { resolveCategory } from "./timelineAssistant";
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

export interface RecurringAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface RecurringAssistantImpact {
  label: string;
  color?: string;
  unit: string;
  kind: "currency" | "months" | "date" | "text";
  before: number | string;
  after: number | string;
  delta?: number | null;
  sentiment?: "good" | "bad" | "neutral";
}

export type RecurringAssistantAction =
  | {
      type: "confirm_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      occurrenceId: string;
      periodMonth: string;
      dueDate: string;
      amount: number;
      currency: string;
      amountRon: number;
      billedDate: string;
      settledDate: string;
      settle: boolean;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      categoryId: string | null;
      categoryName: string | null;
      commissionRon: number;
      notes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "settle_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      occurrenceId: string;
      periodMonth: string;
      settledDate: string;
      amount: number;
      currency: string;
      amountRon: number;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      categoryId: string | null;
      categoryName: string | null;
      commissionRon: number;
      notes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "unsettle_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      previousSettledDate: string | null;
      previousAmount: number;
      previousCardId: string | null;
      previousCategoryId: string | null;
      previousCommissionRon: number;
      previousNotes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "unconfirm_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      previousAmount: number;
      previousBilledDate: string | null;
      previousSettledDate: string | null;
      previousWasSettled: boolean;
      previousCardId: string | null;
      previousCategoryId: string | null;
      previousCommissionRon: number;
      previousNotes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "skip_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      dueDate: string;
      amount: number;
      currency: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "unskip_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      dueDate: string;
      amount: number;
      currency: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "toggle_recurring_active";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      isActive: boolean;
      previousIsActive: boolean;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "update_recurring";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      patch: {
        type?: RecurringFlowType;
        name?: string;
        merchant?: string;
        expenseType?: RecurringExpenseType;
        incomeType?: RecurringIncomeType;
        isVariable?: boolean;
        amount?: number;
        currency?: string;
        frequency?: RecurringFrequency;
        billingDay?: number;
        startDate?: string;
        endDate?: string | null;
        isActive?: boolean;
        defaultCategoryId?: string | null;
        defaultCardId?: string | null;
        canBePostponed?: boolean;
        maxPostponeDays?: number | null;
        color?: string;
        notes?: string;
      };
      previous: {
        type: RecurringFlowType;
        name: string;
        merchant: string;
        expenseType: RecurringExpenseType;
        incomeType: RecurringIncomeType;
        isVariable: boolean;
        amount: number;
        currency: string;
        frequency: RecurringFrequency;
        billingDay: number;
        startDate: string;
        endDate: string | null;
        isActive: boolean;
        defaultCategoryId: string | null;
        defaultCardId: string | null;
        canBePostponed: boolean;
        maxPostponeDays: number | null;
        color: string;
        notes: string;
      };
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "create_recurring";
      title: string;
      summary: string;
      payload: {
        type: RecurringFlowType;
        name: string;
        merchant: string;
        expenseType: RecurringExpenseType;
        incomeType: RecurringIncomeType;
        isVariable: boolean;
        amount: number;
        currency: string;
        frequency: RecurringFrequency;
        billingDay: number;
        startDate: string;
        endDate: string | null;
        isActive: boolean;
        defaultCategoryId: string | null;
        defaultCardId: string | null;
        canBePostponed: boolean;
        maxPostponeDays: number | null;
        color: string;
        notes: string;
      };
      monthlyEquivalentRon: number;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "delete_recurring";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      monthlyEquivalentRon: number;
      impacts: RecurringAssistantImpact[];
    };

export interface RecurringAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: RecurringAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export interface RecurringAssistantOccurrenceRecord {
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
  is_settled: boolean;
  effective_amount: number;
  effective_date: string;
  amount_ron: number;
}

export interface RecurringAssistantRuleRecord {
  id: string;
  type: RecurringFlowType;
  name: string;
  merchant: string;
  expense_type: RecurringExpenseType;
  income_type: RecurringIncomeType;
  is_variable: boolean;
  amount: number;
  currency: string;
  frequency: RecurringFrequency;
  billing_day: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
  default_category_id: string | null;
  default_category_name?: string | null;
  default_card_id: string | null;
  default_card_name?: string | null;
  can_be_postponed: boolean;
  max_postpone_days: number | null;
  color: string;
  notes: string;
  fx_rate_to_ron: number;
  amount_ron: number;
  monthly_equivalent_ron: number;
  billed_count: number;
  settled_count?: number;
  unsettled_count?: number;
  simulated_count: number;
  skipped_count: number;
  current_month_occurrence: RecurringAssistantOccurrenceRecord | null;
  next_occurrence: RecurringAssistantOccurrenceRecord | null;
  occurrences: RecurringAssistantOccurrenceRecord[];
}

export interface RecurringAssistantSnapshot {
  today: string;
  month: string;
  selectedRecurringId: string | null;
  rules: RecurringAssistantRuleRecord[];
  cards: WalletAssistantCardRecord[];
  categories: TimelineAssistantCategoryRecord[];
  fxRates: WalletAssistantFxRateRecord[];
  fxLookup: FxRateLookup;
}

type RuleResolution =
  | { status: "matched"; rule: RecurringAssistantRuleRecord }
  | { status: "ambiguous"; candidates: RecurringAssistantRuleRecord[]; query: string }
  | { status: "missing"; query: string };

type OccurrenceResolution =
  | { ok: true; occurrence: RecurringAssistantOccurrenceRecord }
  | { ok: false; clarifyReply: string; quickReplies?: string[] };

const DEFAULT_RULE_COLORS: Record<RecurringFlowType, string> = {
  expense: "#6366f1",
  income: "#10b981",
};

const EXPENSE_TYPE_SYNONYMS: Record<RecurringExpenseType, string[]> = {
  subscription: ["subscription", "abonament", "netflix", "spotify", "icloud", "gym", "sala"],
  rent: ["rent", "chirie"],
  tax: ["tax", "impozit", "taxa"],
  service_charge: ["service charge", "mentenanta", "service"],
  hoa: ["hoa", "intretinere", "asociatie"],
  utility: ["utility", "utilities", "utilitati", "curent", "gaz", "apa", "internet", "telefon", "enel", "digi"],
  insurance: ["insurance", "asigurare", "rca", "casco"],
  other: ["other", "altele"],
};

const INCOME_TYPE_SYNONYMS: Record<RecurringIncomeType, string[]> = {
  salary: ["salary", "salariu", "paycheck"],
  freelance: ["freelance", "consulting", "pfa"],
  bonus: ["bonus", "prima"],
  rental: ["rental", "chirie incasata"],
  dividend: ["dividend", "dividende"],
  pension: ["pension", "pensie"],
  other: ["other", "altele"],
};

function toRon(amount: number, currency: string, date: string, fxLookup: FxRateLookup): number {
  const code = currency.toUpperCase();
  if (code === "RON") return round2(amount);
  return round2(amount * fxLookup.lookupForDate(code, date).rateToRon);
}

function formatMoney(amount: number, currency: string): string {
  return `${round2(amount).toFixed(2)} ${currency}`;
}

function normalizeFrequency(raw: unknown, fallback: RecurringFrequency = "monthly"): RecurringFrequency {
  const s = normalizeText(String(raw ?? ""));
  if (!s) return fallback;
  if (s === "quarterly" || /\b(quarter|quarterly|trimestrial|trimestru)\b/.test(s)) return "quarterly";
  if (s === "yearly" || /\b(year|yearly|annual|anual|anuala)\b/.test(s)) return "yearly";
  if (s === "monthly" || /\b(month|monthly|lunar|lunara)\b/.test(s)) return "monthly";
  return fallback;
}

function normalizeExpenseType(
  raw: unknown,
  fallback: RecurringExpenseType = "subscription"
): RecurringExpenseType {
  const s = normalizeText(String(raw ?? ""));
  if (!s) return fallback;
  for (const [k, syns] of Object.entries(EXPENSE_TYPE_SYNONYMS) as Array<[RecurringExpenseType, string[]]>) {
    if (s === k || syns.some((syn) => s.includes(syn))) return k;
  }
  return fallback;
}

function normalizeIncomeType(
  raw: unknown,
  fallback: RecurringIncomeType = "salary"
): RecurringIncomeType {
  const s = normalizeText(String(raw ?? ""));
  if (!s) return fallback;
  for (const [k, syns] of Object.entries(INCOME_TYPE_SYNONYMS) as Array<[RecurringIncomeType, string[]]>) {
    if (s === k || syns.some((syn) => s.includes(syn))) return k;
  }
  return fallback;
}

function extractDayFromIsoDate(isoDate: string): number {
  const match = /^\d{4}-\d{2}-(\d{2})/.exec(isoDate);
  if (!match) return 1;
  return Math.min(31, Math.max(1, Number(match[1]) || 1));
}

/**
 * Resolves a recurring rule by ID, name, or merchant, falling back to `selectedRecurringId`
 * or the single existing rule when `query` is omitted.
 */
export function resolveRecurringRule(
  rules: RecurringAssistantRuleRecord[],
  query: string,
  selectedRecurringId: string | null = null
): RuleResolution {
  const trimmed = query.trim();

  if (!trimmed) {
    if (selectedRecurringId) {
      const selected = rules.find((r) => r.id === selectedRecurringId);
      if (selected) return { status: "matched", rule: selected };
    }
    if (rules.length === 1) return { status: "matched", rule: rules[0] };
    return { status: "missing", query: "" };
  }

  const byId = rules.find((r) => r.id === trimmed);
  if (byId) return { status: "matched", rule: byId };

  const normQuery = normalizeText(trimmed);
  if (!normQuery) return { status: "missing", query: trimmed };

  const exactName = rules.filter((r) => normalizeText(r.name) === normQuery);
  if (exactName.length === 1) return { status: "matched", rule: exactName[0] };
  if (exactName.length > 1) return { status: "ambiguous", candidates: exactName, query: trimmed };

  const exactMerchant = rules.filter((r) => r.merchant && normalizeText(r.merchant) === normQuery);
  if (exactMerchant.length === 1) return { status: "matched", rule: exactMerchant[0] };
  if (exactMerchant.length > 1) return { status: "ambiguous", candidates: exactMerchant, query: trimmed };

  const sub = rules.filter((r) => {
    const nName = normalizeText(r.name);
    const nMerch = normalizeText(r.merchant);
    const combined = `${nName} ${nMerch}`.trim();
    return (
      nName.includes(normQuery) ||
      (nMerch.length > 0 && nMerch.includes(normQuery)) ||
      combined.includes(normQuery) ||
      (nName.length >= 3 && normQuery.includes(nName))
    );
  });
  if (sub.length === 1) return { status: "matched", rule: sub[0] };
  if (sub.length > 1) return { status: "ambiguous", candidates: sub, query: trimmed };

  const stopWords = new Set([
    "recurring",
    "subscription",
    "bill",
    "rule",
    "abonament",
    "abonamentul",
    "recurent",
    "plata",
    "factura",
    "the",
    "la",
    "de",
    "pe",
    "for",
  ]);
  const tokens = normQuery.split(" ").filter((t) => t.length >= 2 && !stopWords.has(t));
  if (tokens.length > 0) {
    const tokMatches = rules.filter((r) => {
      const combined = normalizeText(`${r.name} ${r.merchant} ${r.expense_type} ${r.income_type}`);
      return tokens.every((tok) => combined.includes(tok));
    });
    if (tokMatches.length === 1) return { status: "matched", rule: tokMatches[0] };
    if (tokMatches.length > 1) return { status: "ambiguous", candidates: tokMatches, query: trimmed };
  }

  return { status: "missing", query: trimmed };
}

/**
 * Resolves a recurring occurrence for a given state transition mode.
 */
export function resolveOccurrence(
  rule: RecurringAssistantRuleRecord,
  mode: "simulated" | "unsettled" | "settled" | "billed" | "skipped",
  opts: {
    occurrenceId?: string | null;
    periodMonth?: string | null;
    defaultMonth?: string | null;
  } = {}
): OccurrenceResolution {
  const sorted = [...rule.occurrences].sort((a, b) => a.period_month.localeCompare(b.period_month));

  const matchesMode = (o: RecurringAssistantOccurrenceRecord): boolean => {
    if (mode === "simulated") return o.status !== "billed";
    if (mode === "unsettled") return o.status === "billed" && !o.is_settled;
    if (mode === "settled") return o.status === "billed" && o.is_settled;
    if (mode === "billed") return o.status === "billed";
    if (mode === "skipped") return o.status === "skipped";
    return false;
  };

  const byId = opts.occurrenceId
    ? sorted.find((o) => o.id === String(opts.occurrenceId).trim())
    : undefined;
  const periodPrefix = opts.periodMonth ? String(opts.periodMonth).trim().slice(0, 7) : "";
  const byPeriod = periodPrefix
    ? sorted.find((o) => o.period_month === periodPrefix)
    : undefined;

  const explicit = byId ?? byPeriod;
  if (explicit) {
    if (!matchesMode(explicit)) {
      const statusText =
        explicit.status === "billed"
          ? explicit.is_settled
            ? "already settled"
            : "billed (unsettled)"
          : explicit.status;
      return {
        ok: false,
        clarifyReply: `${rule.name} for ${explicit.period_month} is currently ${statusText}.`,
      };
    }
    return { ok: true, occurrence: explicit };
  }

  if (opts.occurrenceId || periodPrefix) {
    const candidates = sorted.filter(matchesMode).slice(0, 4);
    return {
      ok: false,
      clarifyReply: `I couldn't find that occurrence on ${rule.name}. Which period should I use?`,
      quickReplies: candidates.map((o) => o.period_month),
    };
  }

  const matching = sorted.filter(matchesMode);
  if (matching.length === 0) {
    return {
      ok: false,
      clarifyReply: `${rule.name} has no matching ${mode} occurrences.`,
    };
  }

  if (opts.defaultMonth) {
    const inDefault = matching.find((o) => o.period_month === opts.defaultMonth);
    if (inDefault) return { ok: true, occurrence: inDefault };
    const upcoming = matching.find((o) => o.period_month >= opts.defaultMonth!);
    if (upcoming && (mode === "simulated" || mode === "skipped")) {
      return { ok: true, occurrence: upcoming };
    }
  }

  if (mode === "settled" || mode === "billed" || mode === "unsettled") {
    return { ok: true, occurrence: matching[matching.length - 1] };
  }
  return { ok: true, occurrence: matching[0] };
}

export type RecurringActionValidationResult =
  | { ok: true; action: RecurringAssistantAction }
  | { ok: false; clarifyReply: string; quickReplies?: string[] };

/**
 * Validates and normalizes a proposed Recurring action against live DB state.
 */
export function normalizeAndValidateRecurringAction(
  rawAction: unknown,
  snapshot: RecurringAssistantSnapshot
): RecurringActionValidationResult {
  if (!rawAction || typeof rawAction !== "object") {
    return {
      ok: false,
      clarifyReply: "Could you clarify which recurring action you would like to perform?",
    };
  }

  const raw = rawAction as Record<string, unknown>;
  const actionType = String(raw.type ?? "").trim();

  const resolveRuleField = ():
    | { ok: true; rule: RecurringAssistantRuleRecord }
    | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    if (snapshot.rules.length === 0) {
      return {
        ok: false,
        clarifyReply: "You don't have any recurring rules yet. Would you like to create one?",
      };
    }
    const query = String(raw.recurringId ?? raw.recurringRef ?? raw.recurringName ?? raw.name ?? "").trim();
    const res = resolveRecurringRule(snapshot.rules, query, snapshot.selectedRecurringId);
    if (res.status === "matched") return { ok: true, rule: res.rule };
    if (res.status === "ambiguous") {
      return {
        ok: false,
        clarifyReply: `Multiple recurring rules match "${res.query}". Which one do you mean?`,
        quickReplies: res.candidates.map((r) => r.name).slice(0, 6),
      };
    }
    return {
      ok: false,
      clarifyReply: query
        ? `I couldn't find a recurring rule matching "${query}". Which one should I use?`
        : "Which recurring rule would you like to apply this to?",
      quickReplies: snapshot.rules.map((r) => r.name).slice(0, 6),
    };
  };

  const resolveOptionalCard = (
    input: unknown,
    fallbackCardId: string | null
  ):
    | { ok: true; card: WalletAssistantCardRecord | null }
    | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    if (input === null) return { ok: true, card: null };
    if (input === undefined) {
      if (!fallbackCardId) return { ok: true, card: null };
      return { ok: true, card: snapshot.cards.find((c) => c.id === fallbackCardId) ?? null };
    }
    const q = String(input).trim();
    if (!q || /^(none|cash|wallet|portofel|numerar|no card|fara card)$/i.test(q)) {
      return { ok: true, card: null };
    }
    const res = resolveCard(snapshot.cards, q);
    if (res.status === "matched") return { ok: true, card: res.card };
    if (res.status === "ambiguous") {
      return {
        ok: false,
        clarifyReply: `Multiple cards match "${res.query}". Which card should I use?`,
        quickReplies: [...res.candidates.map((c) => c.name), "Cash Wallet"].slice(0, 6),
      };
    }
    return {
      ok: false,
      clarifyReply: `I couldn't find a card matching "${res.query}". Which card should I use?`,
      quickReplies: [...snapshot.cards.map((c) => c.name), "Cash Wallet"].slice(0, 6),
    };
  };

  const resolveOptionalCategory = (
    input: unknown,
    flowType: RecurringFlowType,
    fallbackCatId: string | null
  ):
    | { ok: true; category: TimelineAssistantCategoryRecord | null }
    | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    if (input === null) return { ok: true, category: null };
    if (input === undefined) {
      if (!fallbackCatId) return { ok: true, category: null };
      return { ok: true, category: snapshot.categories.find((c) => c.id === fallbackCatId) ?? null };
    }
    const q = String(input).trim();
    if (!q || /^(none|uncategorized)$/i.test(q)) {
      return { ok: true, category: null };
    }
    const res = resolveCategory(snapshot.categories, q, flowType);
    if (res.status === "matched") return { ok: true, category: res.category };
    if (res.status === "ambiguous") {
      return {
        ok: false,
        clarifyReply: `Multiple categories match "${res.query}". Which category do you mean?`,
        quickReplies: res.candidates.map((c) => c.name).slice(0, 6),
      };
    }
    return {
      ok: false,
      clarifyReply: `I couldn't find a category matching "${res.query}".`,
      quickReplies: snapshot.categories
        .filter((c) => c.type === flowType)
        .map((c) => c.name)
        .slice(0, 6),
    };
  };

  if (actionType === "confirm_occurrence") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;

    const occRes = resolveOccurrence(rule, "simulated", {
      occurrenceId: raw.occurrenceId ? String(raw.occurrenceId) : null,
      periodMonth: raw.periodMonth ? String(raw.periodMonth) : null,
      defaultMonth: snapshot.month,
    });
    if (!occRes.ok) return occRes;
    const occ = occRes.occurrence;

    const settle = raw.settle !== false;
    if (rule.type === "income" && !settle) {
      return {
        ok: false,
        clarifyReply: `Only recurring expenses can be confirmed as unsettled ("${rule.name}" is income).`,
      };
    }
    if (!settle && !rule.can_be_postponed) {
      return {
        ok: false,
        clarifyReply: `"${rule.name}" cannot be confirmed as unsettled because postponing is disabled on this rule.`,
      };
    }

    const amount = parsePositiveNumber(raw.amount) ?? round2(rule.amount);
    const billedDate = normalizeDate(raw.billedDate ?? raw.date, occ.due_date);
    const settledDate = normalizeDate(raw.settledDate ?? raw.date, billedDate);
    const commissionRon = parseNonNegativeNumber(raw.commissionRon, 0);
    const notes = raw.notes !== undefined ? String(raw.notes).trim() : occ.notes || rule.notes || "";

    const cardInput =
      raw.cardId !== undefined
        ? raw.cardId
        : raw.cardRef !== undefined
          ? raw.cardRef
          : raw.cardName !== undefined
            ? raw.cardName
            : undefined;
    const cardRes = resolveOptionalCard(cardInput, rule.default_card_id);
    if (!cardRes.ok) return cardRes;
    const card = cardRes.card;

    const catInput =
      raw.categoryId !== undefined
        ? raw.categoryId
        : raw.categoryRef !== undefined
          ? raw.categoryRef
          : raw.categoryName !== undefined
            ? raw.categoryName
            : undefined;
    const catRes = resolveOptionalCategory(catInput, rule.type, rule.default_category_id);
    if (!catRes.ok) return catRes;
    const category = catRes.category;

    const amountRon = toRon(amount, rule.currency, settle ? settledDate : billedDate, snapshot.fxLookup);
    const totalOutRon = round2(amountRon + (rule.type === "expense" ? commissionRon : -commissionRon));
    const impacts: RecurringAssistantImpact[] = [
      {
        label: `${rule.name} (${occ.period_month})`,
        color: rule.color,
        unit: "",
        kind: "text",
        before: occ.status,
        after: settle ? (rule.type === "income" ? "received" : "settled") : "unsettled",
        sentiment: "good",
      },
    ];
    if (settle && card) {
      const before = round2(card.current_balance_ron);
      const delta = rule.type === "income" ? totalOutRon : -totalOutRon;
      impacts.push({
        label: card.name,
        color: card.color,
        unit: "RON",
        kind: "currency",
        before,
        after: round2(before + delta),
        delta: round2(delta),
        sentiment: rule.type === "income" ? "good" : "bad",
      });
    }

    return {
      ok: true,
      action: {
        type: "confirm_occurrence",
        title: rule.type === "income" ? "Confirm Recurring Income" : settle ? "Confirm & Settle Bill" : "Confirm Unsettled Bill",
        summary: `${settle ? (rule.type === "income" ? "Confirm receipt" : "Confirm & settle") : "Confirm unsettled"} ${rule.name} (${occ.period_month}) for ${formatMoney(amount, rule.currency)}${
          settle && card ? ` via ${card.name}` : ""
        }`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        flowType: rule.type,
        occurrenceId: occ.id,
        periodMonth: occ.period_month,
        dueDate: occ.due_date,
        amount,
        currency: rule.currency,
        amountRon,
        billedDate,
        settledDate,
        settle,
        cardId: card?.id ?? null,
        cardName: card?.name ?? null,
        cardColor: card?.color,
        categoryId: category?.id ?? null,
        categoryName: category?.name ?? null,
        commissionRon,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "settle_occurrence") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;

    const occRes = resolveOccurrence(rule, "unsettled", {
      occurrenceId: raw.occurrenceId ? String(raw.occurrenceId) : null,
      periodMonth: raw.periodMonth ? String(raw.periodMonth) : null,
      defaultMonth: snapshot.month,
    });
    if (!occRes.ok) return occRes;
    const occ = occRes.occurrence;

    const settledDate = normalizeDate(raw.settledDate ?? raw.date, snapshot.today);
    const amount = parsePositiveNumber(raw.amount) ?? round2(occ.billed_amount ?? rule.amount);
    const commissionRon = parseNonNegativeNumber(raw.commissionRon, round2(occ.billed_commission_ron));
    const notes = raw.notes !== undefined ? String(raw.notes).trim() : occ.notes || rule.notes || "";

    const cardInput =
      raw.cardId !== undefined
        ? raw.cardId
        : raw.cardRef !== undefined
          ? raw.cardRef
          : raw.cardName !== undefined
            ? raw.cardName
            : undefined;
    const cardRes = resolveOptionalCard(cardInput, occ.billed_card_id ?? rule.default_card_id);
    if (!cardRes.ok) return cardRes;
    const card = cardRes.card;

    const catInput =
      raw.categoryId !== undefined
        ? raw.categoryId
        : raw.categoryRef !== undefined
          ? raw.categoryRef
          : raw.categoryName !== undefined
            ? raw.categoryName
            : undefined;
    const catRes = resolveOptionalCategory(catInput, rule.type, occ.billed_category_id ?? rule.default_category_id);
    if (!catRes.ok) return catRes;
    const category = catRes.category;

    const amountRon = toRon(amount, rule.currency, settledDate, snapshot.fxLookup);
    const totalOutRon = round2(amountRon + commissionRon);
    const impacts: RecurringAssistantImpact[] = [
      {
        label: `${rule.name} (${occ.period_month})`,
        color: rule.color,
        unit: "",
        kind: "text",
        before: "unsettled",
        after: "settled",
        sentiment: "good",
      },
    ];
    if (card) {
      const before = round2(card.current_balance_ron);
      impacts.push({
        label: card.name,
        color: card.color,
        unit: "RON",
        kind: "currency",
        before,
        after: round2(before - totalOutRon),
        delta: round2(-totalOutRon),
        sentiment: "bad",
      });
    }

    return {
      ok: true,
      action: {
        type: "settle_occurrence",
        title: "Settle Recurring Bill",
        summary: `Settle ${rule.name} (${occ.period_month}) for ${formatMoney(amount, rule.currency)} on ${settledDate}${
          card ? ` via ${card.name}` : ""
        }`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        flowType: rule.type,
        occurrenceId: occ.id,
        periodMonth: occ.period_month,
        settledDate,
        amount,
        currency: rule.currency,
        amountRon,
        cardId: card?.id ?? null,
        cardName: card?.name ?? null,
        cardColor: card?.color,
        categoryId: category?.id ?? null,
        categoryName: category?.name ?? null,
        commissionRon,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "unsettle_occurrence") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;
    if (rule.type === "income") {
      return {
        ok: false,
        clarifyReply: `Only recurring expenses can be marked as unsettled ("${rule.name}" is income).`,
      };
    }

    const occRes = resolveOccurrence(rule, "settled", {
      occurrenceId: raw.occurrenceId ? String(raw.occurrenceId) : null,
      periodMonth: raw.periodMonth ? String(raw.periodMonth) : null,
      defaultMonth: snapshot.month,
    });
    if (!occRes.ok) return occRes;
    const occ = occRes.occurrence;

    const impacts: RecurringAssistantImpact[] = [
      {
        label: `${rule.name} (${occ.period_month})`,
        color: rule.color,
        unit: "",
        kind: "text",
        before: "settled",
        after: "unsettled",
        sentiment: "neutral",
      },
    ];

    return {
      ok: true,
      action: {
        type: "unsettle_occurrence",
        title: "Mark Occurrence Unsettled",
        summary: `Mark ${rule.name} (${occ.period_month}) as unsettled`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        occurrenceId: occ.id,
        periodMonth: occ.period_month,
        previousSettledDate: occ.settled_date,
        previousAmount: round2(occ.billed_amount ?? rule.amount),
        previousCardId: occ.billed_card_id,
        previousCategoryId: occ.billed_category_id,
        previousCommissionRon: round2(occ.billed_commission_ron),
        previousNotes: occ.notes,
        impacts,
      },
    };
  }

  if (actionType === "unconfirm_occurrence") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;

    const occRes = resolveOccurrence(rule, "billed", {
      occurrenceId: raw.occurrenceId ? String(raw.occurrenceId) : null,
      periodMonth: raw.periodMonth ? String(raw.periodMonth) : null,
      defaultMonth: snapshot.month,
    });
    if (!occRes.ok) return occRes;
    const occ = occRes.occurrence;

    return {
      ok: true,
      action: {
        type: "unconfirm_occurrence",
        title: "Revert to Simulated",
        summary: `Revert ${rule.name} (${occ.period_month}) back to simulated`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        occurrenceId: occ.id,
        periodMonth: occ.period_month,
        previousAmount: round2(occ.billed_amount ?? rule.amount),
        previousBilledDate: occ.billed_date,
        previousSettledDate: occ.settled_date,
        previousWasSettled: occ.is_settled,
        previousCardId: occ.billed_card_id,
        previousCategoryId: occ.billed_category_id,
        previousCommissionRon: round2(occ.billed_commission_ron),
        previousNotes: occ.notes,
        impacts: [
          {
            label: `${rule.name} (${occ.period_month})`,
            color: rule.color,
            unit: "",
            kind: "text",
            before: occ.is_settled ? "settled" : "unsettled",
            after: "simulated",
            sentiment: "neutral",
          },
        ],
      },
    };
  }

  if (actionType === "skip_occurrence") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;

    const occRes = resolveOccurrence(rule, "simulated", {
      occurrenceId: raw.occurrenceId ? String(raw.occurrenceId) : null,
      periodMonth: raw.periodMonth ? String(raw.periodMonth) : null,
      defaultMonth: snapshot.month,
    });
    if (!occRes.ok) return occRes;
    const occ = occRes.occurrence;
    if (occ.status !== "simulated") {
      return {
        ok: false,
        clarifyReply: `${rule.name} for ${occ.period_month} is already ${occ.status}.`,
      };
    }

    return {
      ok: true,
      action: {
        type: "skip_occurrence",
        title: "Skip Occurrence",
        summary: `Skip ${rule.name} for ${occ.period_month} (${formatMoney(occ.effective_amount, rule.currency)})`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        occurrenceId: occ.id,
        periodMonth: occ.period_month,
        dueDate: occ.due_date,
        amount: round2(occ.effective_amount),
        currency: rule.currency,
        impacts: [
          {
            label: `${rule.name} (${occ.period_month})`,
            color: rule.color,
            unit: "",
            kind: "text",
            before: "simulated",
            after: "skipped",
            sentiment: "neutral",
          },
        ],
      },
    };
  }

  if (actionType === "unskip_occurrence") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;

    const occRes = resolveOccurrence(rule, "skipped", {
      occurrenceId: raw.occurrenceId ? String(raw.occurrenceId) : null,
      periodMonth: raw.periodMonth ? String(raw.periodMonth) : null,
      defaultMonth: snapshot.month,
    });
    if (!occRes.ok) return occRes;
    const occ = occRes.occurrence;

    return {
      ok: true,
      action: {
        type: "unskip_occurrence",
        title: "Restore Skipped Occurrence",
        summary: `Restore ${rule.name} for ${occ.period_month} back to simulated`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        occurrenceId: occ.id,
        periodMonth: occ.period_month,
        dueDate: occ.due_date,
        amount: round2(occ.effective_amount),
        currency: rule.currency,
        impacts: [
          {
            label: `${rule.name} (${occ.period_month})`,
            color: rule.color,
            unit: "",
            kind: "text",
            before: "skipped",
            after: "simulated",
            sentiment: "neutral",
          },
        ],
      },
    };
  }

  if (actionType === "toggle_recurring_active") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;
    const nextActive = typeof raw.isActive === "boolean" ? raw.isActive : !rule.is_active;
    if (nextActive === rule.is_active) {
      return {
        ok: false,
        clarifyReply: `"${rule.name}" is already ${rule.is_active ? "active" : "paused"}.`,
      };
    }

    return {
      ok: true,
      action: {
        type: "toggle_recurring_active",
        title: nextActive ? "Resume Recurring Rule" : "Pause Recurring Rule",
        summary: `${nextActive ? "Resume" : "Pause"} ${rule.name} (${formatMoney(rule.amount, rule.currency)} / ${rule.frequency})`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        flowType: rule.type,
        isActive: nextActive,
        previousIsActive: rule.is_active,
        impacts: [
          {
            label: rule.name,
            color: rule.color,
            unit: "",
            kind: "text",
            before: rule.is_active ? "active" : "paused",
            after: nextActive ? "active" : "paused",
            sentiment: "neutral",
          },
        ],
      },
    };
  }

  if (actionType === "update_recurring") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;

    const patch: RecurringAssistantAction & { type: "update_recurring" } extends { patch: infer P }
      ? P
      : never = {};

    if (raw.flowType === "income" || raw.flowType === "expense") patch.type = raw.flowType;
    const nextFlow = patch.type ?? rule.type;
    if (typeof raw.newName === "string" && raw.newName.trim()) patch.name = raw.newName.trim();
    if (typeof raw.merchant === "string") patch.merchant = raw.merchant.trim();
    if (raw.expenseType !== undefined) {
      patch.expenseType = normalizeExpenseType(raw.expenseType, rule.expense_type);
    }
    if (raw.incomeType !== undefined) {
      patch.incomeType = normalizeIncomeType(raw.incomeType, rule.income_type);
    }
    if (typeof raw.isVariable === "boolean") patch.isVariable = raw.isVariable;
    if (raw.amount !== undefined) {
      const amt = parsePositiveNumber(raw.amount);
      if (amt !== null) patch.amount = amt;
    }
    if (typeof raw.currency === "string" && raw.currency.trim()) {
      patch.currency = normalizeCurrency(raw.currency, rule.currency);
    }
    if (raw.frequency !== undefined) {
      patch.frequency = normalizeFrequency(raw.frequency, rule.frequency);
    }
    if (raw.billingDay !== undefined) {
      const d = Number(raw.billingDay);
      if (Number.isFinite(d) && d >= 1 && d <= 31) patch.billingDay = Math.floor(d);
    }
    if (typeof raw.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.startDate.trim())) {
      patch.startDate = raw.startDate.trim();
    }
    if (raw.endDate !== undefined) {
      patch.endDate =
        raw.endDate === null || raw.endDate === ""
          ? null
          : normalizeDate(raw.endDate, snapshot.today);
    }
    if (typeof raw.isActive === "boolean") patch.isActive = raw.isActive;
    if (typeof raw.canBePostponed === "boolean") patch.canBePostponed = raw.canBePostponed;
    if (raw.maxPostponeDays !== undefined) {
      patch.maxPostponeDays =
        raw.maxPostponeDays === null ? null : Math.max(1, Math.floor(Number(raw.maxPostponeDays) || 1));
    }
    if (typeof raw.notes === "string") patch.notes = raw.notes.trim();

    const cardInput =
      raw.defaultCardId !== undefined
        ? raw.defaultCardId
        : raw.cardId !== undefined
          ? raw.cardId
          : raw.cardRef !== undefined
            ? raw.cardRef
            : undefined;
    if (cardInput !== undefined) {
      const cardRes = resolveOptionalCard(cardInput, rule.default_card_id);
      if (!cardRes.ok) return cardRes;
      patch.defaultCardId = cardRes.card?.id ?? null;
    }

    const catInput =
      raw.defaultCategoryId !== undefined
        ? raw.defaultCategoryId
        : raw.categoryId !== undefined
          ? raw.categoryId
          : raw.categoryRef !== undefined
            ? raw.categoryRef
            : undefined;
    if (catInput !== undefined) {
      const catRes = resolveOptionalCategory(catInput, nextFlow, rule.default_category_id);
      if (!catRes.ok) return catRes;
      patch.defaultCategoryId = catRes.category?.id ?? null;
    }

    if (Object.keys(patch).length === 0) {
      return {
        ok: false,
        clarifyReply: `What changes would you like to make to ${rule.name}?`,
      };
    }

    const newAmount = patch.amount ?? rule.amount;
    const newCurrency = patch.currency ?? rule.currency;
    const newFreq = patch.frequency ?? rule.frequency;
    const fxRate = newCurrency === "RON" ? 1 : snapshot.fxLookup.lookupForDate(newCurrency).rateToRon;
    const newMonthlyEquivRon = round2(normalizeMonthlyEquivalent(newAmount, newFreq) * fxRate);

    const impacts: RecurringAssistantImpact[] = [];
    if (Math.abs(newMonthlyEquivRon - rule.monthly_equivalent_ron) > 0.01) {
      impacts.push({
        label: "Monthly Equivalent",
        color: rule.color,
        unit: "RON",
        kind: "currency",
        before: round2(rule.monthly_equivalent_ron),
        after: newMonthlyEquivRon,
        delta: round2(newMonthlyEquivRon - rule.monthly_equivalent_ron),
        sentiment:
          rule.type === "income"
            ? newMonthlyEquivRon >= rule.monthly_equivalent_ron
              ? "good"
              : "bad"
            : newMonthlyEquivRon <= rule.monthly_equivalent_ron
              ? "good"
              : "bad",
      });
    }

    return {
      ok: true,
      action: {
        type: "update_recurring",
        title: "Update Recurring Rule",
        summary: `Update ${rule.name}${
          patch.amount !== undefined ? ` to ${formatMoney(patch.amount, newCurrency)}` : ""
        }${patch.frequency !== undefined ? ` (${patch.frequency})` : ""}`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        patch,
        previous: {
          type: rule.type,
          name: rule.name,
          merchant: rule.merchant,
          expenseType: rule.expense_type,
          incomeType: rule.income_type,
          isVariable: rule.is_variable,
          amount: round2(rule.amount),
          currency: rule.currency,
          frequency: rule.frequency,
          billingDay: rule.billing_day,
          startDate: rule.start_date,
          endDate: rule.end_date,
          isActive: rule.is_active,
          defaultCategoryId: rule.default_category_id,
          defaultCardId: rule.default_card_id,
          canBePostponed: rule.can_be_postponed,
          maxPostponeDays: rule.max_postpone_days,
          color: rule.color,
          notes: rule.notes,
        },
        impacts,
      },
    };
  }

  if (actionType === "create_recurring") {
    const flowType: RecurringFlowType =
      raw.flowType === "income" || raw.ruleType === "income" ? "income" : "expense";
    const name = String(raw.name ?? raw.recurringName ?? "").trim();
    if (!name) {
      return {
        ok: false,
        clarifyReply: `What should the new recurring ${flowType} be named?`,
      };
    }
    const amount = parsePositiveNumber(raw.amount);
    if (amount === null) {
      return {
        ok: false,
        clarifyReply: `What is the amount for "${name}"?`,
      };
    }

    const currency = normalizeCurrency(raw.currency, "RON");
    const frequency = normalizeFrequency(raw.frequency, "monthly");
    const startDate = normalizeDate(raw.startDate, snapshot.today);
    const endDate =
      raw.endDate && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.endDate).trim())
        ? String(raw.endDate).trim()
        : null;
    const billingDayRaw = Number(raw.billingDay);
    const billingDay =
      Number.isFinite(billingDayRaw) && billingDayRaw >= 1 && billingDayRaw <= 31
        ? Math.floor(billingDayRaw)
        : extractDayFromIsoDate(startDate);
    const merchant = String(raw.merchant ?? "").trim();
    const expenseType = normalizeExpenseType(raw.expenseType, "subscription");
    const incomeType = normalizeIncomeType(raw.incomeType, "salary");
    const isVariable = Boolean(raw.isVariable);
    const isActive = raw.isActive !== false;
    const canBePostponed = flowType === "income" ? false : Boolean(raw.canBePostponed);
    const maxPostponeDays =
      flowType === "income" || !canBePostponed || raw.maxPostponeDays === undefined || raw.maxPostponeDays === null
        ? null
        : Math.max(1, Math.floor(Number(raw.maxPostponeDays) || 1));
    const color =
      typeof raw.color === "string" && raw.color.trim().length >= 3
        ? raw.color.trim()
        : DEFAULT_RULE_COLORS[flowType];
    const notes = String(raw.notes ?? "").trim();

    const cardInput =
      raw.defaultCardId !== undefined
        ? raw.defaultCardId
        : raw.cardId !== undefined
          ? raw.cardId
          : raw.cardRef !== undefined
            ? raw.cardRef
            : undefined;
    const cardRes = resolveOptionalCard(cardInput, null);
    if (!cardRes.ok) return cardRes;

    const catInput =
      raw.defaultCategoryId !== undefined
        ? raw.defaultCategoryId
        : raw.categoryId !== undefined
          ? raw.categoryId
          : raw.categoryRef !== undefined
            ? raw.categoryRef
            : undefined;
    const catRes = resolveOptionalCategory(catInput, flowType, null);
    if (!catRes.ok) return catRes;

    const fxRate = currency === "RON" ? 1 : snapshot.fxLookup.lookupForDate(currency, startDate).rateToRon;
    const monthlyEquivalentRon = round2(normalizeMonthlyEquivalent(amount, frequency) * fxRate);

    return {
      ok: true,
      action: {
        type: "create_recurring",
        title: flowType === "income" ? "New Recurring Income" : "New Recurring Expense",
        summary: `Create ${frequency} recurring ${flowType} "${name}" (${formatMoney(amount, currency)}, day ${billingDay})`,
        payload: {
          type: flowType,
          name,
          merchant,
          expenseType,
          incomeType,
          isVariable,
          amount,
          currency,
          frequency,
          billingDay,
          startDate,
          endDate,
          isActive,
          defaultCategoryId: catRes.category?.id ?? null,
          defaultCardId: cardRes.card?.id ?? null,
          canBePostponed,
          maxPostponeDays,
          color,
          notes,
        },
        monthlyEquivalentRon,
        impacts: [
          {
            label: `Monthly Recurring ${flowType === "income" ? "Income" : "Expenses"}`,
            color,
            unit: "RON",
            kind: "currency",
            before: round2(
              snapshot.rules
                .filter((r) => r.is_active && r.type === flowType)
                .reduce((s, r) => s + r.monthly_equivalent_ron, 0)
            ),
            after: round2(
              snapshot.rules
                .filter((r) => r.is_active && r.type === flowType)
                .reduce((s, r) => s + r.monthly_equivalent_ron, 0) + monthlyEquivalentRon
            ),
            delta: monthlyEquivalentRon,
            sentiment: flowType === "income" ? "good" : "bad",
          },
        ],
      },
    };
  }

  if (actionType === "delete_recurring") {
    const ruleRes = resolveRuleField();
    if (!ruleRes.ok) return ruleRes;
    const rule = ruleRes.rule;

    return {
      ok: true,
      action: {
        type: "delete_recurring",
        title: "Delete Recurring Rule",
        summary: `Delete recurring ${rule.type} "${rule.name}" (${formatMoney(rule.amount, rule.currency)} / ${rule.frequency})`,
        recurringId: rule.id,
        recurringName: rule.name,
        recurringColor: rule.color,
        flowType: rule.type,
        monthlyEquivalentRon: round2(rule.monthly_equivalent_ron),
        impacts: [
          {
            label: rule.name,
            color: rule.color,
            unit: "RON",
            kind: "currency",
            before: round2(rule.monthly_equivalent_ron),
            after: 0,
            delta: round2(-rule.monthly_equivalent_ron),
            sentiment: rule.type === "expense" ? "good" : "bad",
          },
        ],
      },
    };
  }

  return {
    ok: false,
    clarifyReply:
      "I can confirm, settle, unsettle, unconfirm, skip, pause/resume, edit, create, or delete recurring rules. What would you like to do?",
  };
}

function buildSnapshotContext(snapshot: RecurringAssistantSnapshot) {
  const active = snapshot.rules.filter((r) => r.is_active);
  const monthlyIncomeEquivRon = round2(
    active.filter((r) => r.type === "income").reduce((s, r) => s + r.monthly_equivalent_ron, 0)
  );
  const monthlyExpenseEquivRon = round2(
    active.filter((r) => r.type !== "income").reduce((s, r) => s + r.monthly_equivalent_ron, 0)
  );
  const netMonthlyEquivRon = round2(monthlyIncomeEquivRon - monthlyExpenseEquivRon);

  let monthConfirmedRon = 0;
  let monthUnsettledRon = 0;
  let monthUnsettledCount = 0;
  let monthSimulatedRon = 0;
  let monthSimulatedCount = 0;

  for (const r of snapshot.rules) {
    const occ = r.current_month_occurrence;
    if (!occ) continue;
    if (occ.status === "billed") {
      if (!occ.is_settled) {
        monthUnsettledRon += occ.amount_ron;
        monthUnsettledCount += 1;
      } else {
        monthConfirmedRon += occ.amount_ron;
      }
    } else if (occ.status === "simulated" && r.is_active) {
      monthSimulatedRon += occ.amount_ron;
      monthSimulatedCount += 1;
    }
  }

  return {
    today: snapshot.today,
    month: snapshot.month,
    selectedRecurringId: snapshot.selectedRecurringId,
    kpis: {
      totalRules: snapshot.rules.length,
      activeCount: active.length,
      pausedCount: snapshot.rules.length - active.length,
      monthlyIncomeEquivRon,
      monthlyExpenseEquivRon,
      netMonthlyEquivRon,
      monthConfirmedRon: round2(monthConfirmedRon),
      monthUnsettledRon: round2(monthUnsettledRon),
      monthUnsettledCount,
      monthSimulatedRon: round2(monthSimulatedRon),
      monthSimulatedCount,
    },
    rules: snapshot.rules.map((r) => {
      const relevantOccurrences = r.occurrences
        .filter(
          (o) =>
            o.period_month === snapshot.month ||
            (o.status === "billed" && !o.is_settled) ||
            r.id === snapshot.selectedRecurringId
        )
        .slice(-16)
        .map((o) => ({
          id: o.id,
          period_month: o.period_month,
          due_date: o.due_date,
          status: o.status,
          is_settled: o.is_settled,
          effective_amount: round2(o.effective_amount),
          effective_date: o.effective_date,
          amount_ron: round2(o.amount_ron),
        }));

      return {
        id: r.id,
        type: r.type,
        name: r.name,
        merchant: r.merchant,
        expense_type: r.expense_type,
        income_type: r.income_type,
        is_variable: r.is_variable,
        amount: round2(r.amount),
        currency: r.currency,
        frequency: r.frequency,
        billing_day: r.billing_day,
        start_date: r.start_date,
        end_date: r.end_date,
        is_active: r.is_active,
        default_card_id: r.default_card_id,
        default_card_name: r.default_card_name ?? null,
        default_category_id: r.default_category_id,
        default_category_name: r.default_category_name ?? null,
        can_be_postponed: r.can_be_postponed,
        monthly_equivalent_ron: round2(r.monthly_equivalent_ron),
        current_month_occurrence: r.current_month_occurrence,
        next_occurrence: r.next_occurrence,
        occurrences: relevantOccurrences,
      };
    }),
    cards: snapshot.cards.map((c) => ({
      id: c.id,
      name: c.name,
      card_type: c.card_type,
      current_balance_ron: round2(c.current_balance_ron),
    })),
    categories: snapshot.categories.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
    })),
    fxRates: snapshot.fxRates,
  };
}

function buildSystemPrompt(snapshot: RecurringAssistantSnapshot): string {
  const ctx = buildSnapshotContext(snapshot);
  return `You are the Recurring Assistant inside a Romanian personal budgeting app (base currency RON).

SCOPE STRICTNESS:
- You ONLY handle Recurring Income & Expenses questions and operations:
  1. Questions about active/paused recurring rules, monthly equivalent income/expenses/net, bills due in ${snapshot.month}, unsettled recurring bills, skipped/confirmed occurrences, and variable vs fixed subscriptions.
  2. Proposing Recurring operations:
     - "confirm_occurrence": confirm a simulated/skipped occurrence (settle=true logs transaction immediately; settle=false marks billed & unsettled)
     - "settle_occurrence": settle a billed-unsettled recurring occurrence
     - "unsettle_occurrence": revert a settled recurring expense back to unsettled
     - "unconfirm_occurrence": revert a billed occurrence back to simulated
     - "skip_occurrence": skip a simulated occurrence
     - "unskip_occurrence": restore a skipped occurrence back to simulated
     - "toggle_recurring_active": pause or resume a recurring rule
     - "update_recurring": update a recurring rule's amount, frequency, billing day, card, category, etc.
     - "create_recurring": create a new recurring income or expense rule
     - "delete_recurring": delete a recurring rule
- If the user asks about Wallet transfers/exchanges, Loans/mortgages/APR, or one-off Timeline transactions unrelated to recurring rules, politely decline and explain that you only handle Recurring rules & occurrences on this page (return kind="answer", action=null).

LANGUAGE & CONVENTIONS:
- Reply in the same language the user writes in (English or Romanian).
- Understand Romanian & English recurring terms naturally: "lei"/"leu" = "RON", "abonament" = subscription, "chirie" = rent, "lunar" = monthly, "anual" = yearly, "sari peste" = skip, "pauza" = pause.
- Never invent recurring rules or amounts; use ONLY the live snapshot JSON below.
- If "selectedRecurringId" is set and the user omits the rule name, assume they refer to that selected rule.
- If a required rule or detail is missing or ambiguous, return kind="clarify", action=null, and helpful "quickReplies".

OUTPUT FORMAT:
Return valid JSON only (no markdown code fences, no extra prose):
{
  "kind": "answer" | "propose_action" | "clarify",
  "reply": "Concise helpful message for the user",
  "action": null | {
    "type": "confirm_occurrence",
    "recurringId": "rule id or name",
    "periodMonth": "YYYY-MM or null",
    "amount": number | null,
    "settle": boolean,
    "billedDate": "YYYY-MM-DD",
    "settledDate": "YYYY-MM-DD",
    "cardId": "card id/name or null",
    "categoryId": "category id/name or null",
    "notes": "optional string"
  } | {
    "type": "settle_occurrence",
    "recurringId": "rule id or name",
    "periodMonth": "YYYY-MM or null",
    "amount": number | null,
    "settledDate": "YYYY-MM-DD",
    "cardId": "card id/name or null",
    "notes": "optional string"
  } | {
    "type": "unsettle_occurrence",
    "recurringId": "rule id or name",
    "periodMonth": "YYYY-MM or null"
  } | {
    "type": "unconfirm_occurrence",
    "recurringId": "rule id or name",
    "periodMonth": "YYYY-MM or null"
  } | {
    "type": "skip_occurrence",
    "recurringId": "rule id or name",
    "periodMonth": "YYYY-MM or null"
  } | {
    "type": "unskip_occurrence",
    "recurringId": "rule id or name",
    "periodMonth": "YYYY-MM or null"
  } | {
    "type": "toggle_recurring_active",
    "recurringId": "rule id or name",
    "isActive": boolean
  } | {
    "type": "update_recurring",
    "recurringId": "rule id or name",
    "newName": "optional string",
    "amount": number,
    "currency": "optional ISO code",
    "frequency": "monthly" | "quarterly" | "yearly",
    "billingDay": number,
    "defaultCardId": "optional card id/name or null",
    "defaultCategoryId": "optional category id/name or null",
    "isVariable": boolean,
    "notes": "optional string"
  } | {
    "type": "create_recurring",
    "flowType": "expense" | "income",
    "name": "string",
    "merchant": "optional string",
    "expenseType": "subscription" | "rent" | "tax" | "service_charge" | "hoa" | "utility" | "insurance" | "other",
    "incomeType": "salary" | "freelance" | "bonus" | "rental" | "dividend" | "pension" | "other",
    "amount": number,
    "currency": "ISO code",
    "frequency": "monthly" | "quarterly" | "yearly",
    "billingDay": number,
    "startDate": "YYYY-MM-DD",
    "defaultCardId": "optional card id/name or null",
    "defaultCategoryId": "optional category id/name or null"
  } | {
    "type": "delete_recurring",
    "recurringId": "rule id or name"
  },
  "quickReplies": ["optional short suggested follow-up chips"]
}

LIVE RECURRING SNAPSHOT:
${JSON.stringify(ctx)}`;
}

function finalizeRecurringModelResponse(
  parsed: {
    kind: "answer" | "propose_action" | "clarify";
    reply: string;
    action: unknown;
    quickReplies?: string[];
  },
  snapshot: RecurringAssistantSnapshot,
  provider: "gemini" | "openai" | "self_hosted",
  aiConfigured: boolean
): RecurringAssistantResponse {
  if (parsed.kind === "propose_action" && parsed.action) {
    const validated = normalizeAndValidateRecurringAction(parsed.action, snapshot);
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

function detectRomanianRecurringText(text: string): boolean {
  const norm = normalizeText(text);
  return /\b(abonament|abonamente|recurent|recurente|chirie|utilitati|luna|lunar|anual|confirma|confirmă|achita|achită|sari|pauza|reia|adauga|sterge|modifica|cat|cati|cate|lei|leu|neplatite|nedecontate|venit|cheltuieli)\b/.test(
    norm
  );
}

function extractAmountAndCurrency(text: string): { amount: number | null; currency: string | null } {
  const match = text.match(
    /(\d[\d\s]*(?:[.,]\d+)?)\s*(ron|lei|leu|eur|euro|usd|dolari|dolar|dollars?|gbp|lire|pounds?|chf|franci?|pln|zloti|huf|forinti|bgn|leva)?\b/i
  );
  if (!match) return { amount: null, currency: null };
  const amount = parsePositiveNumber(match[1].replace(/\s+/g, ""));
  const currency = match[2] ? normalizeCurrency(match[2], "RON") : null;
  return { amount, currency };
}

function findRulesMentionedInText(
  text: string,
  rules: RecurringAssistantRuleRecord[]
): RecurringAssistantRuleRecord[] {
  const norm = normalizeText(text);
  const found: RecurringAssistantRuleRecord[] = [];
  for (const r of rules) {
    const nName = normalizeText(r.name);
    const nMerch = normalizeText(r.merchant);
    if ((nName && norm.includes(nName)) || (nMerch && nMerch.length >= 3 && norm.includes(nMerch))) {
      found.push(r);
    }
  }
  return found;
}

function extractPeriodMonth(text: string): string | null {
  const m = text.match(/\b(20\d{2}-(?:0[1-9]|1[0-2]))\b/);
  return m ? m[1] : null;
}

function extractOptionalCardRef(
  text: string,
  cards: WalletAssistantCardRecord[]
): string | undefined {
  const m = text.match(/\b(?:with|from|via|using|cu|de pe|din)\s+([a-zA-Z0-9\s._-]+?)(?:\s+(?:on|for|pe|pentru)\b|$)/i);
  if (m) {
    const res = resolveCard(cards, m[1].trim());
    if (res.status === "matched") return res.card.id;
  }
  const norm = normalizeText(text);
  for (const c of cards) {
    const nName = normalizeText(c.name);
    if (nName && norm.includes(nName)) return c.id;
  }
  return undefined;
}

/**
 * Deterministic fallback assistant for the Recurring page when no AI provider is configured
 * or when an AI provider request fails.
 */
export function runRecurringHeuristicAssistant(
  message: string,
  snapshot: RecurringAssistantSnapshot,
  history: RecurringAssistantHistoryItem[] = []
): RecurringAssistantResponse {
  const trimmed = message.trim();
  const norm = normalizeText(trimmed);
  const isRo = detectRomanianRecurringText(trimmed);
  const ctx = buildSnapshotContext(snapshot);

  const respondAnswer = (reply: string, quickReplies?: string[]): RecurringAssistantResponse => ({
    kind: "answer",
    reply,
    action: null,
    quickReplies,
    provider: "heuristic",
    aiConfigured: false,
  });

  const respondClarify = (reply: string, quickReplies?: string[]): RecurringAssistantResponse => ({
    kind: "clarify",
    reply,
    action: null,
    quickReplies,
    provider: "heuristic",
    aiConfigured: false,
  });

  // Multi-turn clarification follow-up
  const lastAssistant = [...history].reverse().find((h) => h.role === "assistant");
  const lastUser = [...history].reverse().find((h) => h.role === "user");
  if (lastAssistant && lastUser) {
    const ruleFollow = resolveRecurringRule(snapshot.rules, trimmed, null);
    if (
      ruleFollow.status === "matched" &&
      /\b(which recurring|which one|care abonament|care regula)\b/i.test(lastAssistant.content)
    ) {
      return runRecurringHeuristicAssistant(`${lastUser.content} ${ruleFollow.rule.name}`, snapshot, []);
    }
    const pm = extractPeriodMonth(trimmed);
    if (pm && /\b(which period|period|care luna)\b/i.test(lastAssistant.content)) {
      return runRecurringHeuristicAssistant(`${lastUser.content} ${pm}`, snapshot, []);
    }
  }

  // Scope guard
  const outOfScopeRe =
    /\b(card transfer|cash withdrawal|withdraw cash|cash deposit|currency exchange|prepay|prepayment|apr|installment|mortgage|rambursare anticipata|schimba dobanda|credit ipotecar|schimb valutar)\b/i;
  const recurringWordsRe =
    /\b(recurring|subscription|subscriptions|bill|bills|abonament|recurent|chirie|salariu|salary)\b/i;
  if (outOfScopeRe.test(norm) && !recurringWordsRe.test(norm)) {
    return respondAnswer(
      isRo
        ? "Pe această pagină mă ocup doar de Venituri & Cheltuieli Recurente (reguli, confirmări, decontări, sărirea unei luni, pauză/reluare)."
        : "I only handle Recurring rules and occurrences on this page (confirming, settling, skipping, pausing/resuming, editing, and summaries)."
    );
  }

  const resolveMentionedRuleRef = (): string => {
    const mentioned = findRulesMentionedInText(trimmed, snapshot.rules);
    if (mentioned.length === 1) return mentioned[0].id;
    if (mentioned.length > 1) return mentioned[0].name;
    return snapshot.selectedRecurringId ?? "";
  };

  const periodMonth = extractPeriodMonth(trimmed);

  // 1. Unskip
  if (/\b(unskip|restore skipped|anuleaza sarirea|reactiveaza luna)\b/i.test(norm)) {
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "unskip_occurrence",
        recurringRef: resolveMentionedRuleRef(),
        periodMonth,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit restaurarea apariției:" : "I prepared restoring the skipped occurrence:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 2. Skip
  if (/\b(skip|sari|sari peste|omiti|omite)\b/i.test(norm)) {
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "skip_occurrence",
        recurringRef: resolveMentionedRuleRef(),
        periodMonth,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit sărirea apariției:" : "I prepared skipping the occurrence:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 3. Unconfirm
  if (/\b(unconfirm|revert.*simulated|anuleaza confirmarea|revino la simulat)\b/i.test(norm)) {
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "unconfirm_occurrence",
        recurringRef: resolveMentionedRuleRef(),
        periodMonth,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit revenirea la simulat:" : "I prepared reverting the occurrence to simulated:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 4. Unsettle
  if (/\b(unsettle|mark unsettled|marcheaza nedecontat|anuleaza decontarea)\b/i.test(norm)) {
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "unsettle_occurrence",
        recurringRef: resolveMentionedRuleRef(),
        periodMonth,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit marcarea ca nedecontată:" : "I prepared marking the occurrence as unsettled:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 5. Settle existing billed-unsettled occurrence
  if (/\b(settle|deconteaza|achita factura)\b/i.test(norm) && !/\b(confirm|confirma)\b/i.test(norm)) {
    const { amount } = extractAmountAndCurrency(trimmed);
    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const cardRef = extractOptionalCardRef(trimmed, snapshot.cards);
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "settle_occurrence",
        recurringRef: resolveMentionedRuleRef(),
        periodMonth,
        amount: amount ?? undefined,
        settledDate: isoMatch ? isoMatch[1] : snapshot.today,
        cardId: cardRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit decontarea facturii recurente:" : "I prepared settling the recurring bill:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 6. Confirm occurrence
  if (/\b(confirm|confirma|confirmă|mark paid|plateste|achita|received|incaseaza)\b/i.test(norm)) {
    const { amount } = extractAmountAndCurrency(trimmed);
    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const cardRef = extractOptionalCardRef(trimmed, snapshot.cards);
    const settleFalse = /\b(unsettled|nedecontat|fara decontare)\b/i.test(norm);
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "confirm_occurrence",
        recurringRef: resolveMentionedRuleRef(),
        periodMonth,
        amount: amount ?? undefined,
        settle: !settleFalse,
        billedDate: isoMatch ? isoMatch[1] : undefined,
        settledDate: isoMatch ? isoMatch[1] : undefined,
        cardId: cardRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit confirmarea apariției recurente:" : "I prepared confirming the recurring occurrence:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 7. Pause / Resume
  if (/\b(pause|resume|activate|deactivate|pauza|pune pe pauza|reia|activeaza|dezactiveaza)\b/i.test(norm)) {
    const wantsResume = /\b(resume|activate|reia|activeaza)\b/i.test(norm);
    const wantsPause = /\b(pause|deactivate|pauza|dezactiveaza)\b/i.test(norm);
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "toggle_recurring_active",
        recurringRef: resolveMentionedRuleRef(),
        ...(wantsResume ? { isActive: true } : wantsPause ? { isActive: false } : {}),
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit actualizarea stării regulii:" : "I prepared toggling the recurring rule status:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 8. Delete rule
  if (/\b(delete|remove|sterge|șterge)\b/i.test(norm)) {
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "delete_recurring",
        recurringRef: resolveMentionedRuleRef(),
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit ștergerea regulii recurente:" : "I prepared deleting the recurring rule:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 9. Update rule amount/frequency/day
  if (/\b(update|edit|change|modifica|schimba|editeaza)\b/i.test(norm)) {
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    const dayMatch = trimmed.match(/\bday\s+(\d{1,2})\b/i);
    const freq = /\b(quarterly|trimestrial)\b/i.test(norm)
      ? "quarterly"
      : /\b(yearly|annual|anual)\b/i.test(norm)
        ? "yearly"
        : /\b(monthly|lunar)\b/i.test(norm)
          ? "monthly"
          : undefined;
    const cardRef = extractOptionalCardRef(trimmed, snapshot.cards);
    const validated = normalizeAndValidateRecurringAction(
      {
        type: "update_recurring",
        recurringRef: resolveMentionedRuleRef(),
        amount: amount ?? undefined,
        currency: currency ?? undefined,
        frequency: freq,
        billingDay: dayMatch ? Number(dayMatch[1]) : undefined,
        defaultCardId: cardRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit actualizarea regulii recurente:" : "I prepared updating the recurring rule:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 10. Create rule
  if (
    /\b(add|create|new)\s+(?:recurring|subscription|income|expense|bill)\b|\b(adauga|creeaza)\s+(?:abonament|recurent|regula|chirie|salariu)\b/i.test(
      norm
    )
  ) {
    const isIncome = /\b(income|salary|freelance|venit|salariu)\b/i.test(norm);
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    const quoted = trimmed.match(/["']([^"']+)["']/);
    let name = quoted ? quoted[1].trim() : "";
    if (!name) {
      const nameMatch = trimmed.match(
        /\b(?:named|called|subscription|expense|income|bill|abonament|regula)\s+([a-zA-Z0-9\s._-]+?)(?:\s+(?:\d|monthly|quarterly|yearly|every|on|for|cu|de|la)\b|$)/i
      );
      if (nameMatch) name = nameMatch[1].trim();
    }
    const dayMatch = trimmed.match(/\bday\s+(\d{1,2})\b/i);
    const freq = normalizeFrequency(trimmed, "monthly");
    const cardRef = extractOptionalCardRef(trimmed, snapshot.cards);

    const validated = normalizeAndValidateRecurringAction(
      {
        type: "create_recurring",
        flowType: isIncome ? "income" : "expense",
        name,
        amount,
        currency: currency ?? "RON",
        frequency: freq,
        billingDay: dayMatch ? Number(dayMatch[1]) : undefined,
        startDate: snapshot.today,
        defaultCardId: cardRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo ? "Am pregătit noua regulă recurentă:" : "I prepared the new recurring rule:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 11. Q&A: Unsettled recurring bills
  if (/\b(unsettled|unpaid|nedecontate|neplatite)\b/i.test(norm)) {
    const unsettledList: string[] = [];
    for (const r of snapshot.rules) {
      for (const o of r.occurrences) {
        if (o.status === "billed" && !o.is_settled) {
          unsettledList.push(
            `• ${r.name} (${o.period_month}): ${formatMoney(o.effective_amount, r.currency)} (due ${o.due_date})`
          );
        }
      }
    }
    if (unsettledList.length === 0) {
      return respondAnswer(
        isRo ? "Nu ai facturi recurente nedecontate." : "You have no unsettled recurring bills."
      );
    }
    return respondAnswer(
      `${isRo ? "Facturi recurente nedecontate" : "Unsettled recurring bills"} (${unsettledList.length}):\n${unsettledList.join("\n")}`
    );
  }

  // 12. Q&A: Paused rules
  if (/\b(paused|inactive|pauza|inactive)\b/i.test(norm)) {
    const paused = snapshot.rules.filter((r) => !r.is_active);
    if (paused.length === 0) {
      return respondAnswer(
        isRo ? "Toate regulile recurente sunt active." : "All recurring rules are currently active."
      );
    }
    const lines = paused.map((r) => `• ${r.name}: ${formatMoney(r.amount, r.currency)} (${r.frequency})`);
    return respondAnswer(
      `${isRo ? "Reguli pe pauză" : "Paused recurring rules"} (${paused.length}):\n${lines.join("\n")}`
    );
  }

  // 13. Q&A: Due / upcoming in selected month
  if (/\b(due|upcoming|simulated|this month|in\s+20\d{2}|luna|scadent|urmeaza)\b/i.test(norm)) {
    const monthRows: string[] = [];
    for (const r of snapshot.rules) {
      const occ = r.current_month_occurrence;
      if (!occ) continue;
      if (occ.status === "simulated" && r.is_active) {
        monthRows.push(
          `• ${r.name}: ${r.type === "income" ? "+" : "-"}${formatMoney(occ.effective_amount, r.currency)} on ${occ.effective_date} (simulated)`
        );
      } else if (occ.status === "billed") {
        monthRows.push(
          `• ${r.name}: ${r.type === "income" ? "+" : "-"}${formatMoney(occ.effective_amount, r.currency)} on ${occ.effective_date} (${
            occ.is_settled ? "settled" : "unsettled"
          })`
        );
      }
    }
    if (monthRows.length === 0) {
      return respondAnswer(
        isRo
          ? `Nu există apariții recurente în ${snapshot.month}.`
          : `No recurring occurrences scheduled in ${snapshot.month}.`
      );
    }
    return respondAnswer(
      `${isRo ? `Recurente în ${snapshot.month}` : `Recurring schedule for ${snapshot.month}`}:\n${monthRows.join("\n")}`
    );
  }

  // 14. Q&A: Specific rule or selected rule
  const mentionedRules = findRulesMentionedInText(trimmed, snapshot.rules);
  const targetRule =
    mentionedRules.length === 1
      ? mentionedRules[0]
      : mentionedRules.length === 0 && snapshot.selectedRecurringId && !/\b(all|summary|total|toate)\b/i.test(norm)
        ? snapshot.rules.find((r) => r.id === snapshot.selectedRecurringId) ?? null
        : null;

  if (targetRule) {
    const cur = targetRule.current_month_occurrence;
    const curText = cur
      ? `${cur.period_month}: ${formatMoney(cur.effective_amount, targetRule.currency)} (${
          cur.status === "billed" ? (cur.is_settled ? "settled" : "unsettled") : cur.status
        })`
      : "none in selected month";
    return respondAnswer(
      `${targetRule.name} (${targetRule.type}, ${targetRule.frequency}, day ${targetRule.billing_day}${
        targetRule.is_active ? "" : ", PAUSED"
      }):\n• Amount: ${formatMoney(targetRule.amount, targetRule.currency)} (≈ ${targetRule.monthly_equivalent_ron.toFixed(2)} RON/mo)\n• ${snapshot.month}: ${curText}\n• Counts: ${targetRule.settled_count ?? targetRule.billed_count} settled, ${targetRule.unsettled_count ?? 0} unsettled, ${targetRule.simulated_count} simulated, ${targetRule.skipped_count} skipped`
    );
  }

  // 15. Default summary
  if (snapshot.rules.length === 0) {
    return respondAnswer(
      isRo
        ? "Nu ai nicio regulă recurentă configurată încă."
        : "You don't have any recurring rules yet. Ask me to add a subscription, rent, utility, or salary!"
    );
  }

  const ruleLines = snapshot.rules
    .slice(0, 12)
    .map(
      (r) =>
        `• ${r.name}${r.is_active ? "" : " [paused]"}: ${r.type === "income" ? "+" : "-"}${formatMoney(r.amount, r.currency)} (${r.frequency})`
    );
  return respondAnswer(
    isRo
      ? `Sumar Recurente (${ctx.kpis.activeCount} active, ${ctx.kpis.pausedCount} pe pauză):\n• Venit lunar echivalent: +${ctx.kpis.monthlyIncomeEquivRon.toFixed(2)} RON\n• Cheltuieli lunare echivalente: ${ctx.kpis.monthlyExpenseEquivRon.toFixed(2)} RON\n• Net lunar: ${ctx.kpis.netMonthlyEquivRon.toFixed(2)} RON\n• În ${snapshot.month}: ${ctx.kpis.monthSimulatedCount} simulate (${ctx.kpis.monthSimulatedRon.toFixed(2)} RON), ${ctx.kpis.monthUnsettledCount} nedecontate\n\nReguli:\n${ruleLines.join("\n")}`
      : `Recurring Summary (${ctx.kpis.activeCount} active, ${ctx.kpis.pausedCount} paused):\n• Monthly Income Equiv: +${ctx.kpis.monthlyIncomeEquivRon.toFixed(2)} RON\n• Monthly Expense Equiv: ${ctx.kpis.monthlyExpenseEquivRon.toFixed(2)} RON\n• Net Monthly Recurring: ${ctx.kpis.netMonthlyEquivRon.toFixed(2)} RON\n• In ${snapshot.month}: ${ctx.kpis.monthSimulatedCount} simulated (${ctx.kpis.monthSimulatedRon.toFixed(2)} RON), ${ctx.kpis.monthUnsettledCount} unsettled\n\nRules:\n${ruleLines.join("\n")}`
  );
}

/**
 * Runs the Recurring assistant against the configured AI provider (Gemini, OpenAI, or Self-Hosted),
 * validating proposed operations against live DB state and falling back to deterministic heuristics if unconfigured.
 */
export async function runRecurringAssistant(
  db: DbClient,
  params: {
    message: string;
    history?: RecurringAssistantHistoryItem[];
    today?: string;
    month?: string;
    selectedRecurringId?: string | null;
    snapshot: RecurringAssistantSnapshot;
    fetchFn?: typeof fetch;
  }
): Promise<RecurringAssistantResponse> {
  const history = (params.history ?? []).slice(-8);
  const systemPrompt = buildSystemPrompt(params.snapshot);

  const result = await requestAssistantModelJson(db, {
    feature: "recurring_assistant",
    systemPrompt,
    message: params.message,
    history,
    fetchFn: params.fetchFn,
  });

  if (result.ok) {
    return finalizeRecurringModelResponse(
      result.parsed,
      params.snapshot,
      result.provider,
      true
    );
  }

  const fallback = runRecurringHeuristicAssistant(params.message, params.snapshot, history);
  return {
    ...fallback,
    aiConfigured: result.aiConfigured,
    ...(result.warning ? { warning: result.warning } : {}),
  };
}
