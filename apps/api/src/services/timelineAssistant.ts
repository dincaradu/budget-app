import { type DbClient } from "../db";
import { round2, type FxRateLookup } from "./currency";
import type { WalletSummary } from "./wallet";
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

export interface TimelineAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface TimelineAssistantImpact {
  label: string;
  color?: string;
  unit: string;
  kind: "currency" | "date" | "text";
  before: number | string;
  after: number | string;
  delta?: number | null;
  sentiment?: "good" | "bad" | "neutral";
}

export type TimelineAssistantAction =
  | {
      type: "create_transaction";
      title: string;
      summary: string;
      payload: {
        type: "income" | "expense";
        date: string;
        description: string;
        merchant: string;
        categoryId: string | null;
        cardId: string | null;
        originalAmount: number;
        originalCurrency: string;
        commissionRon: number;
        isUnsettled: boolean;
        notes: string;
      };
      categoryName: string | null;
      categoryColor?: string;
      cardName: string | null;
      cardColor?: string;
      amountRon: number;
      totalRon: number;
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "update_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      patch: {
        type?: "income" | "expense";
        date?: string;
        description?: string;
        merchant?: string;
        categoryId?: string | null;
        cardId?: string | null;
        originalAmount?: number;
        originalCurrency?: string;
        commissionRon?: number;
        isUnsettled?: boolean;
        notes?: string;
      };
      previous: {
        type: "income" | "expense";
        date: string;
        description: string;
        merchant: string;
        categoryId: string | null;
        cardId: string | null;
        originalAmount: number;
        originalCurrency: string;
        commissionRon: number;
        isUnsettled: boolean;
        notes: string;
      };
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "delete_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      date: string;
      amountRon: number;
      previousPayload: {
        type: "income" | "expense";
        date: string;
        description: string;
        merchant: string;
        categoryId: string | null;
        cardId: string | null;
        originalAmount: number;
        originalCurrency: string;
        commissionRon: number;
        isUnsettled: boolean;
        notes: string;
      };
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "settle_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      settledDate: string;
      amount: number;
      currency: string;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      categoryId: string | null;
      categoryName: string | null;
      commissionRon: number;
      notes: string;
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "unsettle_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      previousSettledDate: string;
      previousAmount: number;
      previousCardId: string | null;
      previousCategoryId: string | null;
      previousCommissionRon: number;
      previousNotes: string;
      impacts: TimelineAssistantImpact[];
    };

export interface TimelineAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: TimelineAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export interface TimelineAssistantTransactionRecord {
  id: string;
  type: "income" | "expense";
  date: string;
  description: string;
  merchant: string;
  category_id: string | null;
  category_name?: string | null;
  category_color?: string | null;
  card_id: string | null;
  card_name?: string | null;
  card_color?: string | null;
  original_amount: number;
  original_currency: string;
  amount_ron: number;
  exchange_rate: number;
  commission_ron: number;
  total_ron: number;
  source: string;
  reconciliation_status: string;
  is_planned?: number | boolean;
  is_unsettled?: number | boolean;
  billed_date?: string | null;
  loan_id?: string | null;
  loan_installment_id?: string | null;
  recurring_expense_id?: string | null;
  recurring_occurrence_id?: string | null;
  notes: string;
}

export interface TimelineAssistantCategoryRecord {
  id: string;
  name: string;
  type: "income" | "expense";
  color: string;
}

export interface TimelineAssistantSnapshot {
  today: string;
  month: string;
  fromMonth: string;
  toMonth: string;
  transactions: TimelineAssistantTransactionRecord[];
  categories: TimelineAssistantCategoryRecord[];
  cards: WalletAssistantCardRecord[];
  wallet: WalletSummary;
  fxRates: WalletAssistantFxRateRecord[];
  fxLookup: FxRateLookup;
}

type CategoryResolution =
  | { status: "matched"; category: TimelineAssistantCategoryRecord }
  | { status: "ambiguous"; candidates: TimelineAssistantCategoryRecord[]; query: string }
  | { status: "missing"; query: string };

type TransactionResolution =
  | { status: "matched"; transaction: TimelineAssistantTransactionRecord }
  | { status: "ambiguous"; candidates: TimelineAssistantTransactionRecord[]; query: string }
  | { status: "planned_only"; candidates: TimelineAssistantTransactionRecord[]; query: string }
  | { status: "missing"; query: string };

function isPlannedTx(tx: TimelineAssistantTransactionRecord): boolean {
  return Boolean(tx.is_planned);
}

function isUnsettledTx(tx: TimelineAssistantTransactionRecord): boolean {
  return Boolean(tx.is_unsettled) && !isPlannedTx(tx);
}

function toRon(amount: number, currency: string, date: string, fxLookup: FxRateLookup): number {
  const code = currency.toUpperCase();
  if (code === "RON") return round2(amount);
  return round2(amount * fxLookup.lookupForDate(code, date).rateToRon);
}

function formatMoney(amount: number, currency: string): string {
  return `${round2(amount).toFixed(2)} ${currency}`;
}

function txLabel(tx: TimelineAssistantTransactionRecord): string {
  const title = tx.description || tx.merchant || (tx.type === "income" ? "Income" : "Expense");
  const amt = `${round2(tx.original_amount).toFixed(2)} ${tx.original_currency}`;
  return `${title} (${amt}, ${tx.date})`;
}

/**
 * Resolves a category by ID, exact normalized name, or substring/token overlap,
 * preferring categories whose `type` matches `txType` when disambiguating.
 */
export function resolveCategory(
  categories: TimelineAssistantCategoryRecord[],
  query: string,
  txType?: "income" | "expense"
): CategoryResolution {
  const trimmed = query.trim();
  if (!trimmed) return { status: "missing", query };

  const byId = categories.find((c) => c.id === trimmed);
  if (byId) return { status: "matched", category: byId };

  const normQuery = normalizeText(trimmed);
  if (!normQuery) return { status: "missing", query: trimmed };

  const pickByType = (matches: TimelineAssistantCategoryRecord[]) => {
    if (matches.length <= 1 || !txType) return matches;
    const typed = matches.filter((c) => c.type === txType);
    return typed.length > 0 ? typed : matches;
  };

  const exact = pickByType(categories.filter((c) => normalizeText(c.name) === normQuery));
  if (exact.length === 1) return { status: "matched", category: exact[0] };
  if (exact.length > 1) return { status: "ambiguous", candidates: exact, query: trimmed };

  const sub = pickByType(
    categories.filter((c) => {
      const nName = normalizeText(c.name);
      return nName.includes(normQuery) || (nName.length >= 3 && normQuery.includes(nName));
    })
  );
  if (sub.length === 1) return { status: "matched", category: sub[0] };
  if (sub.length > 1) return { status: "ambiguous", candidates: sub, query: trimmed };

  const stopWords = new Set(["category", "categorie", "cat", "the", "la", "de", "pe", "for"]);
  const tokens = normQuery.split(" ").filter((t) => t.length >= 2 && !stopWords.has(t));
  if (tokens.length > 0) {
    const tokMatches = pickByType(
      categories.filter((c) => {
        const nName = normalizeText(c.name);
        return tokens.every((tok) => nName.includes(tok));
      })
    );
    if (tokMatches.length === 1) return { status: "matched", category: tokMatches[0] };
    if (tokMatches.length > 1) return { status: "ambiguous", candidates: tokMatches, query: trimmed };
  }

  return { status: "missing", query: trimmed };
}

/**
 * Resolves a real (non-planned) timeline transaction by ID, description, merchant, or notes.
 * Returns `planned_only` if the query matches only virtual planned rows so callers can guide the user.
 */
export function resolveTransaction(
  transactions: TimelineAssistantTransactionRecord[],
  query: string,
  opts: {
    onlyUnsettled?: boolean;
    onlySettledExpenses?: boolean;
    dateHint?: string | null;
    amountHint?: number | null;
  } = {}
): TransactionResolution {
  const trimmed = query.trim();

  const applyFilter = (list: TimelineAssistantTransactionRecord[]) => {
    let out = list;
    if (opts.onlyUnsettled) out = out.filter((t) => isUnsettledTx(t));
    if (opts.onlySettledExpenses) out = out.filter((t) => t.type === "expense" && !isUnsettledTx(t));
    if (opts.dateHint) {
      const narrowed = out.filter((t) => t.date.startsWith(opts.dateHint!));
      if (narrowed.length > 0) out = narrowed;
    }
    if (opts.amountHint !== undefined && opts.amountHint !== null) {
      const narrowed = out.filter(
        (t) =>
          Math.abs(round2(t.original_amount) - round2(opts.amountHint!)) < 0.02 ||
          Math.abs(round2(t.total_ron) - round2(opts.amountHint!)) < 0.02
      );
      if (narrowed.length > 0) out = narrowed;
    }
    return out;
  };

  const realTxs = applyFilter(transactions.filter((t) => !isPlannedTx(t)));
  const plannedTxs = transactions.filter((t) => isPlannedTx(t));

  if (!trimmed) {
    if (opts.onlyUnsettled && realTxs.length === 1) {
      return { status: "matched", transaction: realTxs[0] };
    }
    if (opts.onlyUnsettled && realTxs.length > 1) {
      return { status: "ambiguous", candidates: realTxs.slice(0, 6), query: "" };
    }
    return { status: "missing", query: "" };
  }

  const byIdReal = realTxs.find((t) => t.id === trimmed);
  if (byIdReal) return { status: "matched", transaction: byIdReal };
  const byIdPlanned = plannedTxs.find((t) => t.id === trimmed);
  if (byIdPlanned) return { status: "planned_only", candidates: [byIdPlanned], query: trimmed };

  const normQuery = normalizeText(trimmed);
  if (!normQuery) return { status: "missing", query: trimmed };

  const scoreMatch = (list: TimelineAssistantTransactionRecord[]) => {
    const exact = list.filter(
      (t) =>
        normalizeText(t.description) === normQuery ||
        (t.merchant && normalizeText(t.merchant) === normQuery)
    );
    if (exact.length > 0) return exact;

    const sub = list.filter((t) => {
      const desc = normalizeText(t.description);
      const merch = normalizeText(t.merchant);
      const combined = `${desc} ${merch} ${normalizeText(t.category_name ?? "")}`.trim();
      return (
        desc.includes(normQuery) ||
        (merch.length > 0 && merch.includes(normQuery)) ||
        combined.includes(normQuery) ||
        (desc.length >= 3 && normQuery.includes(desc)) ||
        (merch.length >= 3 && normQuery.includes(merch))
      );
    });
    if (sub.length > 0) return sub;

    const stopWords = new Set([
      "tx",
      "transaction",
      "tranzactia",
      "tranzactie",
      "expense",
      "income",
      "cheltuiala",
      "venit",
      "the",
      "on",
      "in",
      "at",
      "for",
      "with",
      "from",
      "via",
      "using",
      "la",
      "de",
      "pe",
      "din",
      "cu",
    ]);
    const tokens = normQuery.split(" ").filter((tok) => tok.length >= 2 && !stopWords.has(tok));
    if (tokens.length === 0) return [];
    return list.filter((t) => {
      const combined = normalizeText(
        `${t.description} ${t.merchant} ${t.category_name ?? ""} ${t.notes} ${t.date}`
      );
      return tokens.every((tok) => combined.includes(tok));
    });
  };

  const realMatches = scoreMatch(realTxs);
  if (realMatches.length === 1) return { status: "matched", transaction: realMatches[0] };
  if (realMatches.length > 1) {
    return { status: "ambiguous", candidates: realMatches.slice(0, 6), query: trimmed };
  }

  const plannedMatches = scoreMatch(plannedTxs);
  if (plannedMatches.length > 0) {
    return { status: "planned_only", candidates: plannedMatches.slice(0, 4), query: trimmed };
  }

  return { status: "missing", query: trimmed };
}

function getMonthTotals(snapshot: TimelineAssistantSnapshot, targetMonth: string) {
  let incomeRon = 0;
  let expenseRon = 0;
  let unsettledRon = 0;
  let unsettledCount = 0;
  let plannedCount = 0;
  for (const tx of snapshot.transactions) {
    if (!tx.date.startsWith(targetMonth)) continue;
    if (isPlannedTx(tx)) plannedCount += 1;
    if (isUnsettledTx(tx)) {
      unsettledRon += Number(tx.total_ron) || 0;
      unsettledCount += 1;
    } else if (tx.type === "income") {
      incomeRon += Number(tx.total_ron) || 0;
    } else {
      expenseRon += Number(tx.total_ron) || 0;
    }
  }
  return {
    incomeRon: round2(incomeRon),
    expenseRon: round2(expenseRon),
    netRon: round2(incomeRon - expenseRon),
    unsettledRon: round2(unsettledRon),
    unsettledCount,
    plannedCount,
  };
}

function getCashWalletBalance(wallet: WalletSummary, currency: string): number {
  const code = currency.toUpperCase();
  return round2(wallet.holdings.find((h) => h.currency === code)?.current_balance ?? 0);
}

export type TimelineActionValidationResult =
  | { ok: true; action: TimelineAssistantAction }
  | { ok: false; clarifyReply: string; quickReplies?: string[] };

/**
 * Validates and normalizes a proposed Timeline transaction action against live DB state,
 * computing FX conversions and card/wallet/monthly budget impacts.
 */
export function normalizeAndValidateTimelineAction(
  rawAction: unknown,
  snapshot: TimelineAssistantSnapshot
): TimelineActionValidationResult {
  if (!rawAction || typeof rawAction !== "object") {
    return {
      ok: false,
      clarifyReply: "Could you clarify which transaction action you would like to run?",
    };
  }

  const raw = rawAction as Record<string, unknown>;
  const actionType = String(raw.type ?? "").trim();

  const resolveOptionalCard = (
    input: unknown,
    fallbackCardId: string | null = null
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
      clarifyReply: `I couldn't find a card matching "${res.query}". Which card or Cash Wallet should I use?`,
      quickReplies: [...snapshot.cards.map((c) => c.name), "Cash Wallet"].slice(0, 6),
    };
  };

  const resolveOptionalCategory = (
    input: unknown,
    txType: "income" | "expense",
    fallbackCatId: string | null = null
  ):
    | { ok: true; category: TimelineAssistantCategoryRecord | null }
    | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    if (input === null) return { ok: true, category: null };
    if (input === undefined) {
      if (!fallbackCatId) return { ok: true, category: null };
      return { ok: true, category: snapshot.categories.find((c) => c.id === fallbackCatId) ?? null };
    }
    const q = String(input).trim();
    if (!q || /^(none|uncategorized|fara categorie)$/i.test(q)) {
      return { ok: true, category: null };
    }
    const res = resolveCategory(snapshot.categories, q, txType);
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
      clarifyReply: `I couldn't find a category matching "${res.query}". Which category should I use?`,
      quickReplies: snapshot.categories
        .filter((c) => c.type === txType)
        .map((c) => c.name)
        .slice(0, 6),
    };
  };

  const resolveTargetTx = (
    opts: { onlyUnsettled?: boolean; onlySettledExpenses?: boolean } = {}
  ):
    | { ok: true; tx: TimelineAssistantTransactionRecord }
    | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    const query = String(
      raw.transactionId ?? raw.transactionRef ?? raw.description ?? raw.query ?? ""
    ).trim();
    const dateHint =
      typeof raw.targetDate === "string" && /^\d{4}-\d{2}/.test(raw.targetDate)
        ? raw.targetDate
        : null;
    const amountHint = parsePositiveNumber(raw.targetAmount);
    const res = resolveTransaction(snapshot.transactions, query, {
      ...opts,
      dateHint,
      amountHint,
    });
    if (res.status === "matched") return { ok: true, tx: res.transaction };
    if (res.status === "planned_only") {
      const sample = res.candidates[0];
      return {
        ok: false,
        clarifyReply: `"${sample.description}" (${sample.date}) is a virtual planned entry from ${
          sample.loan_id ? "Loans" : "Recurring"
        }, not a saved transaction yet. Confirm or pay it from the ${
          sample.loan_id ? "Loans" : "Recurring"
        } page (or click it in the timeline).`,
      };
    }
    if (res.status === "ambiguous") {
      return {
        ok: false,
        clarifyReply: `Multiple transactions match${res.query ? ` "${res.query}"` : ""}. Which one do you mean?`,
        quickReplies: res.candidates.map((t) => `${t.description} (${t.date})`).slice(0, 5),
      };
    }
    const realCandidates = snapshot.transactions
      .filter((t) => !isPlannedTx(t) && (!opts.onlyUnsettled || isUnsettledTx(t)))
      .slice(0, 5);
    return {
      ok: false,
      clarifyReply: query
        ? `I couldn't find a transaction matching "${query}" in the loaded timeline (${snapshot.fromMonth} to ${snapshot.toMonth}).`
        : "Which transaction would you like to modify?",
      quickReplies: realCandidates.map((t) => `${t.description} (${t.date})`),
    };
  };

  if (actionType === "create_transaction") {
    const txType: "income" | "expense" = raw.txType === "income" || raw.tx_type === "income" ? "income" : "expense";
    const originalAmount = parsePositiveNumber(raw.originalAmount ?? raw.amount);
    if (originalAmount === null) {
      return {
        ok: false,
        clarifyReply: `How much was this ${txType}?`,
      };
    }

    const description = String(raw.description ?? raw.title ?? "").trim();
    if (!description) {
      return {
        ok: false,
        clarifyReply: `What description should I use for this ${originalAmount.toFixed(2)} ${txType}?`,
      };
    }

    const date = normalizeDate(raw.date, snapshot.today);
    const originalCurrency = normalizeCurrency(raw.originalCurrency ?? raw.currency, "RON");
    const commissionRon = parseNonNegativeNumber(raw.commissionRon, 0);
    const isUnsettled = txType === "expense" && Boolean(raw.isUnsettled);
    const merchant = String(raw.merchant ?? "").trim();
    const notes = String(raw.notes ?? "").trim();

    const cardInput =
      raw.cardId !== undefined
        ? raw.cardId
        : raw.cardRef !== undefined
          ? raw.cardRef
          : raw.cardName !== undefined
            ? raw.cardName
            : undefined;
    const cardRes = resolveOptionalCard(cardInput, null);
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
    const catRes = resolveOptionalCategory(catInput, txType, null);
    if (!catRes.ok) return catRes;
    const category = catRes.category;

    const amountRon = toRon(originalAmount, originalCurrency, date, snapshot.fxLookup);
    const totalRon =
      txType === "income" ? round2(amountRon - commissionRon) : round2(amountRon + commissionRon);
    const txMonth = date.slice(0, 7);
    const monthTotals = getMonthTotals(snapshot, txMonth);

    const impacts: TimelineAssistantImpact[] = [];
    if (isUnsettled) {
      const before = monthTotals.unsettledRon;
      const after = round2(before + totalRon);
      impacts.push({
        label: `${txMonth} Unsettled Expenses`,
        color: "#f59e0b",
        unit: "RON",
        kind: "currency",
        before,
        after,
        delta: totalRon,
        sentiment: "neutral",
      });
    } else {
      if (txType === "expense") {
        const before = monthTotals.expenseRon;
        const after = round2(before + totalRon);
        impacts.push({
          label: `${txMonth} Expenses`,
          color: "#f43f5e",
          unit: "RON",
          kind: "currency",
          before,
          after,
          delta: totalRon,
          sentiment: "bad",
        });
      } else {
        const before = monthTotals.incomeRon;
        const after = round2(before + totalRon);
        impacts.push({
          label: `${txMonth} Income`,
          color: "#10b981",
          unit: "RON",
          kind: "currency",
          before,
          after,
          delta: totalRon,
          sentiment: "good",
        });
      }

      if (card) {
        const before = round2(card.current_balance_ron);
        const signedDelta = txType === "income" ? totalRon : -totalRon;
        const after = round2(before + signedDelta);
        impacts.push({
          label: card.name,
          color: card.color,
          unit: "RON",
          kind: "currency",
          before,
          after,
          delta: signedDelta,
          sentiment: txType === "income" ? "good" : "bad",
        });
      } else {
        const before = getCashWalletBalance(snapshot.wallet, originalCurrency);
        const signedOrig = txType === "income" ? originalAmount : -originalAmount;
        const after = round2(before + signedOrig);
        impacts.push({
          label: `${originalCurrency} Cash Wallet`,
          color: "#10b981",
          unit: originalCurrency,
          kind: "currency",
          before,
          after,
          delta: signedOrig,
          sentiment: txType === "income" ? "good" : "bad",
        });
      }
    }

    const sourceLabel = card ? card.name : `${originalCurrency} Cash Wallet`;
    return {
      ok: true,
      action: {
        type: "create_transaction",
        title: txType === "income" ? "Log Income" : isUnsettled ? "Log Unsettled Bill" : "Log Expense",
        summary: `${txType === "income" ? "+" : "-"}${formatMoney(originalAmount, originalCurrency)} "${description}" on ${date} (${
          isUnsettled ? "unsettled" : sourceLabel
        })${category ? ` · ${category.name}` : ""}`,
        payload: {
          type: txType,
          date,
          description,
          merchant,
          categoryId: category?.id ?? null,
          cardId: card?.id ?? null,
          originalAmount,
          originalCurrency,
          commissionRon,
          isUnsettled,
          notes,
        },
        categoryName: category?.name ?? null,
        categoryColor: category?.color,
        cardName: card?.name ?? null,
        cardColor: card?.color,
        amountRon,
        totalRon,
        impacts,
      },
    };
  }

  if (actionType === "settle_transaction") {
    const txRes = resolveTargetTx({ onlyUnsettled: true });
    if (!txRes.ok) return txRes;
    const tx = txRes.tx;
    if (!isUnsettledTx(tx)) {
      return {
        ok: false,
        clarifyReply: `"${txLabel(tx)}" is already settled.`,
      };
    }

    const settledDate = normalizeDate(raw.settledDate ?? raw.date, snapshot.today);
    const amount = parsePositiveNumber(raw.amount) ?? round2(tx.original_amount);
    const commissionRon = parseNonNegativeNumber(raw.commissionRon, round2(tx.commission_ron));
    const notes = raw.notes !== undefined ? String(raw.notes).trim() : tx.notes;

    const cardInput =
      raw.cardId !== undefined
        ? raw.cardId
        : raw.cardRef !== undefined
          ? raw.cardRef
          : raw.cardName !== undefined
            ? raw.cardName
            : undefined;
    const cardRes = resolveOptionalCard(cardInput, tx.card_id);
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
    const catRes = resolveOptionalCategory(catInput, "expense", tx.category_id);
    if (!catRes.ok) return catRes;
    const category = catRes.category;

    const amountRon = toRon(amount, tx.original_currency, settledDate, snapshot.fxLookup);
    const totalRon = round2(amountRon + commissionRon);
    const impacts: TimelineAssistantImpact[] = [];

    if (card) {
      const before = round2(card.current_balance_ron);
      const after = round2(before - totalRon);
      impacts.push({
        label: card.name,
        color: card.color,
        unit: "RON",
        kind: "currency",
        before,
        after,
        delta: round2(-totalRon),
        sentiment: "bad",
      });
    } else {
      const before = getCashWalletBalance(snapshot.wallet, tx.original_currency);
      const after = round2(before - amount);
      impacts.push({
        label: `${tx.original_currency} Cash Wallet`,
        color: "#10b981",
        unit: tx.original_currency,
        kind: "currency",
        before,
        after,
        delta: round2(-amount),
        sentiment: "bad",
      });
    }

    return {
      ok: true,
      action: {
        type: "settle_transaction",
        title: "Settle Expense",
        summary: `Settle "${tx.description}" (${formatMoney(amount, tx.original_currency)}) on ${settledDate} via ${
          card ? card.name : `${tx.original_currency} Cash Wallet`
        }`,
        transactionId: tx.id,
        transactionLabel: txLabel(tx),
        settledDate,
        amount,
        currency: tx.original_currency,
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

  if (actionType === "unsettle_transaction") {
    const txRes = resolveTargetTx({ onlySettledExpenses: true });
    if (!txRes.ok) return txRes;
    const tx = txRes.tx;
    if (tx.type !== "expense") {
      return {
        ok: false,
        clarifyReply: `Only expenses can be marked as unsettled ("${tx.description}" is income).`,
      };
    }
    if (tx.recurring_occurrence_id) {
      return {
        ok: false,
        clarifyReply: `"${tx.description}" is linked to a recurring occurrence. Use the Recurring page (or Recurring Assistant) to unsettle it.`,
      };
    }
    if (isUnsettledTx(tx)) {
      return {
        ok: false,
        clarifyReply: `"${txLabel(tx)}" is already unsettled.`,
      };
    }

    const impacts: TimelineAssistantImpact[] = [];
    if (tx.card_id) {
      const card = snapshot.cards.find((c) => c.id === tx.card_id);
      if (card) {
        const before = round2(card.current_balance_ron);
        const after = round2(before + tx.total_ron);
        impacts.push({
          label: card.name,
          color: card.color,
          unit: "RON",
          kind: "currency",
          before,
          after,
          delta: round2(tx.total_ron),
          sentiment: "good",
        });
      }
    }

    return {
      ok: true,
      action: {
        type: "unsettle_transaction",
        title: "Mark as Unsettled",
        summary: `Mark "${tx.description}" (${formatMoney(tx.original_amount, tx.original_currency)}) as unsettled`,
        transactionId: tx.id,
        transactionLabel: txLabel(tx),
        previousSettledDate: tx.date,
        previousAmount: round2(tx.original_amount),
        previousCardId: tx.card_id,
        previousCategoryId: tx.category_id,
        previousCommissionRon: round2(tx.commission_ron),
        previousNotes: tx.notes,
        impacts,
      },
    };
  }

  if (actionType === "update_transaction") {
    const txRes = resolveTargetTx();
    if (!txRes.ok) return txRes;
    const tx = txRes.tx;

    const patch: TimelineAssistantAction & { type: "update_transaction" } extends { patch: infer P }
      ? P
      : never = {};

    const nextType: "income" | "expense" =
      raw.txType === "income" || raw.txType === "expense" ? raw.txType : tx.type;
    if (raw.txType === "income" || raw.txType === "expense") {
      patch.type = raw.txType;
    }
    if (typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date.trim())) {
      patch.date = raw.date.trim();
    }
    if (typeof raw.description === "string" && raw.description.trim()) {
      patch.description = raw.description.trim();
    }
    if (typeof raw.merchant === "string") {
      patch.merchant = raw.merchant.trim();
    }
    if (raw.originalAmount !== undefined || raw.amount !== undefined) {
      const amt = parsePositiveNumber(raw.originalAmount ?? raw.amount);
      if (amt !== null) patch.originalAmount = amt;
    }
    if (raw.originalCurrency !== undefined || raw.currency !== undefined) {
      patch.originalCurrency = normalizeCurrency(
        raw.originalCurrency ?? raw.currency,
        tx.original_currency
      );
    }
    if (raw.commissionRon !== undefined) {
      patch.commissionRon = parseNonNegativeNumber(raw.commissionRon, 0);
    }
    if (typeof raw.isUnsettled === "boolean") {
      patch.isUnsettled = raw.isUnsettled;
    }
    if (typeof raw.notes === "string") {
      patch.notes = raw.notes.trim();
    }

    const cardInput =
      raw.cardId !== undefined
        ? raw.cardId
        : raw.cardRef !== undefined
          ? raw.cardRef
          : raw.cardName !== undefined
            ? raw.cardName
            : undefined;
    if (cardInput !== undefined) {
      const cardRes = resolveOptionalCard(cardInput, tx.card_id);
      if (!cardRes.ok) return cardRes;
      patch.cardId = cardRes.card?.id ?? null;
    }

    const catInput =
      raw.categoryId !== undefined
        ? raw.categoryId
        : raw.categoryRef !== undefined
          ? raw.categoryRef
          : raw.categoryName !== undefined
            ? raw.categoryName
            : undefined;
    if (catInput !== undefined) {
      const catRes = resolveOptionalCategory(catInput, nextType, tx.category_id);
      if (!catRes.ok) return catRes;
      patch.categoryId = catRes.category?.id ?? null;
    }

    if (Object.keys(patch).length === 0) {
      return {
        ok: false,
        clarifyReply: `What changes would you like to make to "${txLabel(tx)}"?`,
      };
    }

    const effectiveDate = patch.date ?? tx.date;
    const effectiveAmount = patch.originalAmount ?? round2(tx.original_amount);
    const effectiveCurrency = patch.originalCurrency ?? tx.original_currency;
    const effectiveCommission = patch.commissionRon ?? round2(tx.commission_ron);
    const newAmountRon = toRon(effectiveAmount, effectiveCurrency, effectiveDate, snapshot.fxLookup);
    const newTotalRon =
      nextType === "income"
        ? round2(newAmountRon - effectiveCommission)
        : round2(newAmountRon + effectiveCommission);

    const impacts: TimelineAssistantImpact[] = [];
    if (Math.abs(newTotalRon - tx.total_ron) > 0.005) {
      impacts.push({
        label: "Transaction Total",
        unit: "RON",
        kind: "currency",
        before: round2(tx.total_ron),
        after: newTotalRon,
        delta: round2(newTotalRon - tx.total_ron),
        sentiment: "neutral",
      });
    }
    if (patch.date && patch.date !== tx.date) {
      impacts.push({
        label: "Date",
        unit: "",
        kind: "date",
        before: tx.date,
        after: patch.date,
        sentiment: "neutral",
      });
    }

    return {
      ok: true,
      action: {
        type: "update_transaction",
        title: "Update Transaction",
        summary: `Update "${txLabel(tx)}"`,
        transactionId: tx.id,
        transactionLabel: txLabel(tx),
        patch,
        previous: {
          type: tx.type,
          date: tx.date,
          description: tx.description,
          merchant: tx.merchant,
          categoryId: tx.category_id,
          cardId: tx.card_id,
          originalAmount: round2(tx.original_amount),
          originalCurrency: tx.original_currency,
          commissionRon: round2(tx.commission_ron),
          isUnsettled: isUnsettledTx(tx),
          notes: tx.notes,
        },
        impacts,
      },
    };
  }

  if (actionType === "delete_transaction") {
    const txRes = resolveTargetTx();
    if (!txRes.ok) return txRes;
    const tx = txRes.tx;

    const impacts: TimelineAssistantImpact[] = [];
    if (!isUnsettledTx(tx) && tx.card_id) {
      const card = snapshot.cards.find((c) => c.id === tx.card_id);
      if (card) {
        const revertDelta = tx.type === "income" ? -tx.total_ron : tx.total_ron;
        impacts.push({
          label: card.name,
          color: card.color,
          unit: "RON",
          kind: "currency",
          before: round2(card.current_balance_ron),
          after: round2(card.current_balance_ron + revertDelta),
          delta: round2(revertDelta),
          sentiment: revertDelta >= 0 ? "good" : "bad",
        });
      }
    }

    return {
      ok: true,
      action: {
        type: "delete_transaction",
        title: "Delete Transaction",
        summary: `Delete "${txLabel(tx)}"`,
        transactionId: tx.id,
        transactionLabel: txLabel(tx),
        date: tx.date,
        amountRon: round2(tx.total_ron),
        previousPayload: {
          type: tx.type,
          date: tx.date,
          description: tx.description,
          merchant: tx.merchant,
          categoryId: tx.category_id,
          cardId: tx.card_id,
          originalAmount: round2(tx.original_amount),
          originalCurrency: tx.original_currency,
          commissionRon: round2(tx.commission_ron),
          isUnsettled: isUnsettledTx(tx),
          notes: tx.notes,
        },
        impacts,
      },
    };
  }

  return {
    ok: false,
    clarifyReply:
      "I can help log transactions, edit or delete entries, settle or unsettle bills, and answer questions about your timeline. What would you like to do?",
  };
}

function buildSnapshotContext(snapshot: TimelineAssistantSnapshot) {
  const monthTotals = getMonthTotals(snapshot, snapshot.month);

  const byCategoryMap = new Map<
    string,
    { categoryId: string | null; name: string; totalRon: number; count: number }
  >();
  for (const tx of snapshot.transactions) {
    if (!tx.date.startsWith(snapshot.month) || tx.type !== "expense" || isUnsettledTx(tx)) {
      continue;
    }
    const key = tx.category_id ?? "__uncategorized__";
    const existing = byCategoryMap.get(key) ?? {
      categoryId: tx.category_id,
      name: tx.category_name ?? "Uncategorized",
      totalRon: 0,
      count: 0,
    };
    existing.totalRon = round2(existing.totalRon + (Number(tx.total_ron) || 0));
    existing.count += 1;
    byCategoryMap.set(key, existing);
  }
  const categoryBreakdown = [...byCategoryMap.values()].sort((a, b) => b.totalRon - a.totalRon);

  const unsettledTransactions = snapshot.transactions
    .filter((t) => isUnsettledTx(t))
    .slice(0, 25)
    .map((t) => ({
      id: t.id,
      date: t.date,
      description: t.description,
      merchant: t.merchant,
      original_amount: round2(t.original_amount),
      original_currency: t.original_currency,
      total_ron: round2(t.total_ron),
      category_name: t.category_name ?? null,
      card_name: t.card_name ?? null,
    }));

  // Cap timeline transactions sent to the prompt to stay well within token budgets
  const sortedWindow = [...snapshot.transactions].sort((a, b) =>
    a.date !== b.date ? (a.date > b.date ? -1 : 1) : b.id.localeCompare(a.id)
  );
  const recentTransactions = sortedWindow.slice(0, 80).map((t) => ({
    id: t.id,
    type: t.type,
    date: t.date,
    description: t.description,
    merchant: t.merchant,
    category_id: t.category_id,
    category_name: t.category_name ?? null,
    card_id: t.card_id,
    card_name: t.card_name ?? null,
    original_amount: round2(t.original_amount),
    original_currency: t.original_currency,
    total_ron: round2(t.total_ron),
    is_planned: isPlannedTx(t),
    is_unsettled: isUnsettledTx(t),
  }));

  return {
    today: snapshot.today,
    month: snapshot.month,
    fromMonth: snapshot.fromMonth,
    toMonth: snapshot.toMonth,
    monthKpis: monthTotals,
    totalWindowTransactions: snapshot.transactions.length,
    categoryBreakdownMonth: categoryBreakdown,
    unsettledTransactions,
    recentTransactions,
    categories: snapshot.categories.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
    })),
    cards: snapshot.cards.map((c) => ({
      id: c.id,
      name: c.name,
      card_type: c.card_type,
      currency: c.currency,
      current_balance_ron: round2(c.current_balance_ron),
    })),
    fxRates: snapshot.fxRates,
  };
}

function buildSystemPrompt(snapshot: TimelineAssistantSnapshot): string {
  const ctx = buildSnapshotContext(snapshot);
  return `You are the Timeline Assistant inside a Romanian personal budgeting app (base currency RON).

SCOPE STRICTNESS:
- You ONLY handle Timeline & Transactions questions and operations:
  1. Questions about income/expenses in ${snapshot.month} or across the loaded window (${snapshot.fromMonth}..${snapshot.toMonth}), category spending breakdowns, merchant totals, unsettled bills, planned items, and card vs cash spending.
  2. Proposing Timeline operations:
     - "create_transaction": log a new expense, income, or unsettled expense
     - "update_transaction": edit an existing saved transaction (never virtual planned entries where is_planned=true)
     - "delete_transaction": delete an existing saved transaction (never virtual planned entries)
     - "settle_transaction": mark an unsettled expense as settled/paid
     - "unsettle_transaction": mark a non-recurring expense as unsettled
- If the user asks for Wallet-only actions (card-to-card transfers, ATM cash withdrawals, cash deposits, currency exchanges) or Loans actions (APR changes, loan prepayments, installment rescheduling) or Recurring rule editing, politely decline and explain that you only handle Timeline transactions on this page (return kind="answer", action=null).

LANGUAGE & CONVENTIONS:
- Reply in the same language the user writes in (English or Romanian).
- Understand Romanian & English terms naturally: "lei"/"leu" = "RON", "euro" = "EUR", "cheltuiala" = expense, "venit" = income, "neplatita"/"nedecontata" = unsettled.
- Never invent numbers or transactions; use ONLY the live snapshot JSON below.
- If a required target transaction, amount, or ambiguous card/category is missing, do NOT guess; return kind="clarify", action=null, and helpful "quickReplies".

OUTPUT FORMAT:
Return valid JSON only (no markdown code fences, no extra prose):
{
  "kind": "answer" | "propose_action" | "clarify",
  "reply": "Concise helpful message for the user",
  "action": null | {
    "type": "create_transaction",
    "txType": "expense" | "income",
    "date": "YYYY-MM-DD",
    "description": "string",
    "merchant": "optional string",
    "originalAmount": number,
    "originalCurrency": "ISO code",
    "cardId": "card id/name or null for cash",
    "categoryId": "category id/name or null",
    "commissionRon": number,
    "isUnsettled": boolean,
    "notes": "optional string"
  } | {
    "type": "update_transaction",
    "transactionId": "id or search description",
    "txType": "optional expense|income",
    "date": "optional YYYY-MM-DD",
    "description": "optional string",
    "merchant": "optional string",
    "originalAmount": number,
    "originalCurrency": "optional ISO code",
    "cardId": "optional card id/name or null",
    "categoryId": "optional category id/name or null",
    "isUnsettled": boolean,
    "notes": "optional string"
  } | {
    "type": "delete_transaction",
    "transactionId": "id or search description"
  } | {
    "type": "settle_transaction",
    "transactionId": "id or search description",
    "settledDate": "YYYY-MM-DD",
    "amount": number,
    "cardId": "card id/name or null",
    "categoryId": "optional category id/name or null",
    "commissionRon": number,
    "notes": "optional string"
  } | {
    "type": "unsettle_transaction",
    "transactionId": "id or search description"
  },
  "quickReplies": ["optional short suggested follow-up chips"]
}

LIVE TIMELINE SNAPSHOT:
${JSON.stringify(ctx)}`;
}

function finalizeTimelineModelResponse(
  parsed: {
    kind: "answer" | "propose_action" | "clarify";
    reply: string;
    action: unknown;
    quickReplies?: string[];
  },
  snapshot: TimelineAssistantSnapshot,
  provider: "gemini" | "openai" | "self_hosted",
  aiConfigured: boolean
): TimelineAssistantResponse {
  if (parsed.kind === "propose_action" && parsed.action) {
    const validated = normalizeAndValidateTimelineAction(parsed.action, snapshot);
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

function detectRomanianTimelineText(text: string): boolean {
  const norm = normalizeText(text);
  return /\b(cheltuiala|cheltuieli|venit|venituri|tranzactie|tranzactii|luna|cat|cati|cate|pe|din|de pe|cu|lei|leu|adauga|sterge|modifica|achita|plateste|neplatite|planificate|categorie|categorii|cash|numerar)\b/.test(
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

function extractCardRefFromText(
  text: string,
  cards: WalletAssistantCardRecord[]
): string | null | undefined {
  const norm = normalizeText(text);
  if (/\b(cash|wallet|portofel|numerar)\b/i.test(norm)) {
    return null;
  }
  const m = text.match(
    /\b(?:with|from|via|using|on|onto|cu|de pe|din|pe)\s+([a-zA-Z0-9\s._-]+?)(?:\s+(?:on|in|for|la|pe|pentru|category|categorie)\b|$)/i
  );
  if (m) {
    const res = resolveCard(cards, m[1].trim());
    if (res.status === "matched") return res.card.id;
  }
  for (const c of cards) {
    const nName = normalizeText(c.name);
    if (nName && norm.includes(nName)) return c.id;
  }
  return undefined;
}

function extractCategoryRefFromText(
  text: string,
  categories: TimelineAssistantCategoryRecord[],
  txType: "income" | "expense"
): string | undefined {
  const norm = normalizeText(text);
  const inCat = text.match(/\b(?:in|under|category|categorie|la)\s+([a-zA-Z0-9\s&._-]+?)(?:\s+(?:with|from|on|via|cu|pe|de pe)\b|$)/i);
  if (inCat) {
    const res = resolveCategory(categories, inCat[1].trim(), txType);
    if (res.status === "matched") return res.category.id;
  }
  const ordered = [...categories].sort((a, b) => b.name.length - a.name.length);
  for (const cat of ordered) {
    const nName = normalizeText(cat.name);
    if (nName.length >= 3 && norm.includes(nName)) {
      return cat.id;
    }
  }
  return undefined;
}

/**
 * Deterministic fallback assistant for the Timeline page when no AI provider is configured
 * or when an AI provider request fails.
 */
export function runTimelineHeuristicAssistant(
  message: string,
  snapshot: TimelineAssistantSnapshot,
  history: TimelineAssistantHistoryItem[] = []
): TimelineAssistantResponse {
  const trimmed = message.trim();
  const norm = normalizeText(trimmed);
  const isRo = detectRomanianTimelineText(trimmed);
  const ctx = buildSnapshotContext(snapshot);

  const respondAnswer = (reply: string, quickReplies?: string[]): TimelineAssistantResponse => ({
    kind: "answer",
    reply,
    action: null,
    quickReplies,
    provider: "heuristic",
    aiConfigured: false,
  });

  const respondClarify = (reply: string, quickReplies?: string[]): TimelineAssistantResponse => ({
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
    const cardFollowUp = resolveCard(snapshot.cards, trimmed);
    if (
      cardFollowUp.status === "matched" &&
      /\b(which card|card or cash|care card)\b/i.test(lastAssistant.content)
    ) {
      return runTimelineHeuristicAssistant(`${lastUser.content} via ${cardFollowUp.card.name}`, snapshot, []);
    }
    const txFollowUp = resolveTransaction(snapshot.transactions, trimmed.replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, ""));
    if (
      txFollowUp.status === "matched" &&
      /\b(which transaction|multiple transactions|care tranzactie)\b/i.test(lastAssistant.content)
    ) {
      return runTimelineHeuristicAssistant(`${lastUser.content} ${txFollowUp.transaction.id}`, snapshot, []);
    }
  }

  // Scope guard
  const outOfScopeRe =
    /\b(card transfer|transfer between cards|cash withdrawal|withdraw cash|cash deposit|deposit cash|currency exchange|prepay|prepayment|apr|installment|change apr|rambursare anticipata|schimba dobanda|schimb valutar|retragere cash)\b/i;
  const timelineWordsRe =
    /\b(transaction|transactions|expense|income|timeline|spent|spending|unsettled|cheltuiala|venit|tranzactie)\b/i;
  if (outOfScopeRe.test(norm) && !timelineWordsRe.test(norm)) {
    return respondAnswer(
      isRo
        ? "Pe această pagină mă ocup doar de Timeline & Tranzacții (rezumate lunare, categorii, cheltuieli/venituri, tranzacții nedecontate)."
        : "I only handle Timeline transactions and spending summaries on this page (logging, updating, deleting, settling, and Q&A)."
    );
  }

  // 1. Settle transaction
  if (/\b(settle|mark paid|achita|achită|deconteaza|marcheaza platita)\b/i.test(norm) && !/\b(unsettle|unpaid)\b/i.test(norm)) {
    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const cardRef = extractCardRefFromText(trimmed, snapshot.cards);
    const { amount } = extractAmountAndCurrency(trimmed);
    const idMatch = trimmed.match(/\b(tx_[a-zA-Z0-9_-]+)\b/);
    let query = idMatch ? idMatch[1] : trimmed
      .replace(/\b(settle|mark|as|paid|achita|deconteaza|the|transaction|expense|bill|tranzactia)\b/gi, " ")
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (cardRef) {
      const c = snapshot.cards.find((card) => card.id === cardRef);
      if (c) {
        query = query.replace(new RegExp(`\\b(?:via|with|from|on|cu|de pe|pe)\\s+${c.name}\\b`, "i"), "").trim();
      }
    }

    const validated = normalizeAndValidateTimelineAction(
      {
        type: "settle_transaction",
        transactionId: query,
        settledDate: isoMatch ? isoMatch[1] : snapshot.today,
        amount: amount ?? undefined,
        cardId: cardRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit decontarea cheltuielii. Confirmă mai jos:"
          : "I prepared the expense settlement. Review and confirm below:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 2. Unsettle transaction
  if (/\b(unsettle|mark unsettled|nedecontata|neplatita|anuleaza decontarea)\b/i.test(norm)) {
    const idMatch = trimmed.match(/\b(tx_[a-zA-Z0-9_-]+)\b/);
    const query = idMatch
      ? idMatch[1]
      : trimmed
          .replace(/\b(unsettle|mark|as|unsettled|nedecontata|neplatita|the|transaction|expense)\b/gi, " ")
          .replace(/\s+/g, " ")
          .trim();
    const validated = normalizeAndValidateTimelineAction(
      {
        type: "unsettle_transaction",
        transactionId: query,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit marcarea ca nedecontată. Confirmă mai jos:"
          : "I prepared marking the transaction as unsettled. Review and confirm below:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 3. Delete transaction
  if (/\b(delete|remove|sterge|șterge|elimina)\b/i.test(norm)) {
    const idMatch = trimmed.match(/\b(tx_[a-zA-Z0-9_-]+)\b/);
    const query = idMatch
      ? idMatch[1]
      : trimmed
          .replace(/\b(delete|remove|sterge|elimina|the|transaction|expense|income|tranzactia|cheltuiala)\b/gi, " ")
          .replace(/\s+/g, " ")
          .trim();
    const validated = normalizeAndValidateTimelineAction(
      {
        type: "delete_transaction",
        transactionId: query,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit ștergerea tranzacției. Confirmă mai jos:"
          : "I prepared the transaction deletion. Review and confirm below:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 4. Update transaction (amount or description/category/date)
  if (/\b(update|edit|change|rename|modifica|schimba|editeaza)\b/i.test(norm)) {
    const idMatch = trimmed.match(/\b(tx_[a-zA-Z0-9_-]+)\b/);
    const { amount } = extractAmountAndCurrency(trimmed);
    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const cardRef = extractCardRefFromText(trimmed, snapshot.cards);
    const catRef = extractCategoryRefFromText(trimmed, snapshot.categories, "expense");

    const toAmountMatch = trimmed.match(/\bto\s+(\d+(?:[.,]\d+)?)\b/i);
    const newAmount = toAmountMatch ? parsePositiveNumber(toAmountMatch[1]) : amount;

    let query = idMatch ? idMatch[1] : "";
    if (!query) {
      const targetMatch = trimmed.match(
        /\b(?:update|edit|change|rename|modifica|schimba|editeaza)\s+(?:transaction|expense|income|tranzactia)?\s*["']?([^"']+?)["']?(?:\s+(?:to|la|amount|date|category|with)\b|$)/i
      );
      query = targetMatch ? targetMatch[1].trim() : "";
    }

    const validated = normalizeAndValidateTimelineAction(
      {
        type: "update_transaction",
        transactionId: query,
        originalAmount: newAmount ?? undefined,
        date: isoMatch ? isoMatch[1] : undefined,
        cardId: cardRef,
        categoryId: catRef,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit actualizarea tranzacției. Confirmă mai jos:"
          : "I prepared the transaction update. Review and confirm below:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 5. Log / Create transaction
  const isCreateIntent =
    /\b(add|log|record|create|spent|paid|bought|received|earned|adauga|adaugă|inregistreaza|cheltuit|platit|primit|incasat)\b/i.test(
      norm
    );
  const { amount: createAmt, currency: createCurr } = extractAmountAndCurrency(trimmed);
  if (isCreateIntent || (createAmt !== null && /\b(for|on|at|la|pe|pentru)\b/i.test(norm))) {
    const isIncome = /\b(income|salary|bonus|freelance|received|earned|venit|salariu|primit|incasat)\b/i.test(
      norm
    );
    const txType: "income" | "expense" = isIncome ? "income" : "expense";
    const isUnsettled =
      txType === "expense" && /\b(unsettled|unpaid|pending|nedecontat|neplatit)\b/i.test(norm);

    const isoMatch = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const date = isoMatch ? isoMatch[1] : snapshot.today;
    const cardRef = extractCardRefFromText(trimmed, snapshot.cards);
    const catRef = extractCategoryRefFromText(trimmed, snapshot.categories, txType);

    // Extract description after "for"/"on"/"at" or quoted text, stripping card/amount phrases
    let description = "";
    const quoted = trimmed.match(/["']([^"']+)["']/);
    if (quoted) {
      description = quoted[1].trim();
    } else {
      const forMatch = trimmed.match(
        /\b(?:for|at|la|pentru)\s+([a-zA-Z0-9\s._&-]+?)(?:\s+(?:with|from|via|using|on|in|category|categorie|cu|de pe|din)\b|$)/i
      );
      if (forMatch) {
        description = forMatch[1].trim();
      }
    }
    if (!description && catRef) {
      description = snapshot.categories.find((c) => c.id === catRef)?.name ?? "";
    }
    if (!description && createAmt !== null) {
      description = trimmed
        .replace(
          /\b(add|log|record|create|spent|paid|bought|received|earned|an?|expense|income|unsettled|adauga|inregistreaza|cheltuit|platit|primit|incasat|venit|cheltuiala)\b/gi,
          " "
        )
        .replace(/(\d[\d\s]*(?:[.,]\d+)?)\s*(ron|lei|leu|eur|euro|usd|dolari|dolar|gbp|chf|pln|huf|bgn)?/gi, " ")
        .replace(/\b(?:with|from|via|using|cu|de pe|din)\s+[a-zA-Z0-9\s._-]+$/i, " ")
        .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }

    const validated = normalizeAndValidateTimelineAction(
      {
        type: "create_transaction",
        txType,
        date,
        description,
        originalAmount: createAmt,
        originalCurrency: createCurr ?? "RON",
        cardId: cardRef,
        categoryId: catRef,
        isUnsettled,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit tranzacția. Verifică detaliile și confirmă:"
          : "I prepared the transaction. Review and confirm below:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 6. Q&A: Unsettled transactions
  if (/\b(unsettled|unpaid|pending bills|nedecontate|neplatite|facturi neplatite)\b/i.test(norm)) {
    const unsettled = snapshot.transactions.filter((t) => isUnsettledTx(t));
    if (unsettled.length === 0) {
      return respondAnswer(
        isRo
          ? "Nu ai nicio cheltuială nedecontată în intervalul încărcat."
          : "You have no unsettled expenses in the loaded timeline window."
      );
    }
    const totalRon = round2(unsettled.reduce((s, t) => s + (Number(t.total_ron) || 0), 0));
    const lines = unsettled
      .slice(0, 12)
      .map((t) => `• ${t.date} · ${t.description}: ${formatMoney(t.original_amount, t.original_currency)}`);
    return respondAnswer(
      `${isRo ? "Cheltuieli nedecontate" : "Unsettled expenses"} (${unsettled.length}, ${totalRon.toFixed(2)} RON):\n${lines.join("\n")}`
    );
  }

  // 7. Q&A: Planned transactions
  if (/\b(planned|upcoming|scheduled|planificate|viitoare|urmeaza)\b/i.test(norm)) {
    const planned = snapshot.transactions.filter(
      (t) => isPlannedTx(t) && t.date.startsWith(snapshot.month)
    );
    if (planned.length === 0) {
      return respondAnswer(
        isRo
          ? `Nu există intrări planificate pentru ${snapshot.month}.`
          : `There are no planned entries remaining in ${snapshot.month}.`
      );
    }
    const lines = planned
      .slice(0, 12)
      .map(
        (t) =>
          `• ${t.date} · ${t.description}: ${t.type === "income" ? "+" : "-"}${formatMoney(t.original_amount, t.original_currency)}`
      );
    return respondAnswer(
      `${isRo ? `Intrări planificate în ${snapshot.month}` : `Planned entries in ${snapshot.month}`} (${planned.length}):\n${lines.join("\n")}`
    );
  }

  // 8. Q&A: Specific category breakdown or top categories
  for (const cat of snapshot.categories) {
    const nCat = normalizeText(cat.name);
    if (nCat && norm.includes(nCat)) {
      const catTxs = snapshot.transactions.filter(
        (t) => t.date.startsWith(snapshot.month) && t.category_id === cat.id && !isUnsettledTx(t)
      );
      const total = round2(catTxs.reduce((s, t) => s + (Number(t.total_ron) || 0), 0));
      if (catTxs.length === 0) {
        return respondAnswer(
          isRo
            ? `Nu există tranzacții pentru categoria ${cat.name} în ${snapshot.month}.`
            : `No transactions recorded in "${cat.name}" for ${snapshot.month}.`
        );
      }
      const lines = catTxs
        .slice(0, 8)
        .map((t) => `• ${t.date} · ${t.description}: ${round2(t.total_ron).toFixed(2)} RON`);
      return respondAnswer(
        `${cat.name} (${snapshot.month}): ${total.toFixed(2)} RON across ${catTxs.length} ${
          catTxs.length === 1 ? "entry" : "entries"
        }\n${lines.join("\n")}`
      );
    }
  }

  if (/\b(categor|breakdown|top|where|pe ce|unde s-au dus)\b/i.test(norm)) {
    if (ctx.categoryBreakdownMonth.length === 0) {
      return respondAnswer(
        isRo
          ? `Nu există cheltuieli înregistrate pentru ${snapshot.month}.`
          : `No expenses recorded in ${snapshot.month} yet.`
      );
    }
    const lines = ctx.categoryBreakdownMonth
      .slice(0, 10)
      .map((c) => `• ${c.name}: ${c.totalRon.toFixed(2)} RON (${c.count})`);
    return respondAnswer(
      `${isRo ? `Cheltuieli pe categorii în ${snapshot.month}` : `Spending by category in ${snapshot.month}`} (total ${ctx.monthKpis.expenseRon.toFixed(2)} RON):\n${lines.join("\n")}`
    );
  }

  // 9. Q&A: Card or Cash spending in month
  const mentionedCard = snapshot.cards.find((c) => norm.includes(normalizeText(c.name)));
  if (mentionedCard) {
    const cardTxs = snapshot.transactions.filter(
      (t) => t.date.startsWith(snapshot.month) && t.card_id === mentionedCard.id && !isUnsettledTx(t)
    );
    const spent = round2(
      cardTxs.filter((t) => t.type === "expense").reduce((s, t) => s + t.total_ron, 0)
    );
    const inc = round2(
      cardTxs.filter((t) => t.type === "income").reduce((s, t) => s + t.total_ron, 0)
    );
    return respondAnswer(
      `${mentionedCard.name} in ${snapshot.month}: ${spent.toFixed(2)} RON expenses, ${inc.toFixed(2)} RON income (${cardTxs.length} entries).`
    );
  }

  // 10. Default: Month summary
  return respondAnswer(
    isRo
      ? `Sumar ${snapshot.month}:\n• Venituri: ${ctx.monthKpis.incomeRon.toFixed(2)} RON\n• Cheltuieli: ${ctx.monthKpis.expenseRon.toFixed(2)} RON\n• Sold net: ${ctx.monthKpis.netRon.toFixed(2)} RON${
          ctx.monthKpis.unsettledCount > 0
            ? `\n• Nedecontate: ${ctx.monthKpis.unsettledCount} (${ctx.monthKpis.unsettledRon.toFixed(2)} RON)`
            : ""
        }${
          ctx.monthKpis.plannedCount > 0
            ? `\n• Planificate: ${ctx.monthKpis.plannedCount}`
            : ""
        }`
      : `${snapshot.month} Timeline Summary:\n• Income: ${ctx.monthKpis.incomeRon.toFixed(2)} RON\n• Expenses: ${ctx.monthKpis.expenseRon.toFixed(2)} RON\n• Net: ${ctx.monthKpis.netRon.toFixed(2)} RON${
          ctx.monthKpis.unsettledCount > 0
            ? `\n• Unsettled: ${ctx.monthKpis.unsettledCount} (${ctx.monthKpis.unsettledRon.toFixed(2)} RON)`
            : ""
        }${
          ctx.monthKpis.plannedCount > 0
            ? `\n• Planned items: ${ctx.monthKpis.plannedCount}`
            : ""
        }`
  );
}

/**
 * Runs the Timeline assistant against the configured AI provider (Gemini, OpenAI, or Self-Hosted),
 * validating proposed actions against live DB state and falling back to deterministic heuristics if unconfigured.
 */
export async function runTimelineAssistant(
  db: DbClient,
  params: {
    message: string;
    history?: TimelineAssistantHistoryItem[];
    today?: string;
    month?: string;
    fromMonth?: string;
    toMonth?: string;
    snapshot: TimelineAssistantSnapshot;
    fetchFn?: typeof fetch;
  }
): Promise<TimelineAssistantResponse> {
  const history = (params.history ?? []).slice(-8);
  const systemPrompt = buildSystemPrompt(params.snapshot);

  const result = await requestAssistantModelJson(db, {
    feature: "timeline_assistant",
    systemPrompt,
    message: params.message,
    history,
    fetchFn: params.fetchFn,
  });

  if (result.ok) {
    return finalizeTimelineModelResponse(
      result.parsed,
      params.snapshot,
      result.provider,
      true
    );
  }

  const fallback = runTimelineHeuristicAssistant(params.message, params.snapshot, history);
  return {
    ...fallback,
    aiConfigured: result.aiConfigured,
    ...(result.warning ? { warning: result.warning } : {}),
  };
}
