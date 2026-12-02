import { isBenefitCardType, type CardType, type DbClient } from "../db";
import { resolveSelfHostedUrls, type AiProvider } from "./aiModels";
import { extractRateLimitHeaders, recordAiUsage } from "./aiUsage";
import { round2, type FxRateLookup } from "./currency";
import type { WalletSummary } from "./wallet";

export interface WalletAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface WalletAssistantBalanceImpact {
  label: string;
  color?: string;
  currency: string;
  before: number;
  after: number;
  delta: number;
}

export type WalletAssistantAction =
  | {
      type: "card_transfer";
      title: string;
      summary: string;
      fromCardId: string;
      fromCardName: string;
      fromCardColor?: string;
      toCardId: string;
      toCardName: string;
      toCardColor?: string;
      amountRon: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "cash_withdrawal";
      title: string;
      summary: string;
      fromCardId: string;
      fromCardName: string;
      fromCardColor?: string;
      fromCurrency: string;
      fromAmount: number;
      toCurrency: string;
      toAmount: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "cash_deposit";
      title: string;
      summary: string;
      fromCurrency: string;
      fromAmount: number;
      toCardId: string;
      toCardName: string;
      toCardColor?: string;
      toCurrency: string;
      toAmount: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "currency_exchange";
      title: string;
      summary: string;
      fromSourceType: "wallet" | "card";
      fromCardId: string | null;
      fromCardName: string;
      fromCardColor?: string;
      fromCurrency: string;
      fromAmount: number;
      toSourceType: "wallet" | "card";
      toCardId: string | null;
      toCardName: string;
      toCardColor?: string;
      toCurrency: string;
      toAmount: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "set_wallet_balance";
      title: string;
      summary: string;
      currency: string;
      initialBalance: number;
      previousInitialBalance: number;
      previousNotes: string;
      hadOpeningEntry: boolean;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "update_card";
      title: string;
      summary: string;
      cardId: string;
      cardName: string;
      cardColor?: string;
      patch: {
        name?: string;
        cardType?: CardType;
        bankName?: string;
        last4?: string;
        currency?: string;
        initialBalanceRon?: number;
        creditLimitRon?: number | null;
        color?: string;
      };
      previous: {
        name: string;
        cardType: CardType;
        bankName: string;
        last4: string;
        currency: string;
        initialBalanceRon: number;
        creditLimitRon: number | null;
        color: string;
      };
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "create_card";
      title: string;
      summary: string;
      payload: {
        name: string;
        cardType: CardType;
        bankName: string;
        last4: string;
        currency: string;
        initialBalanceRon: number;
        creditLimitRon: number | null;
        color: string;
      };
      impacts: WalletAssistantBalanceImpact[];
    };

export interface WalletAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: WalletAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export interface WalletAssistantCardRecord {
  id: string;
  name: string;
  card_type: CardType;
  bank_name: string;
  last4: string;
  currency: string;
  initial_balance_ron: number;
  credit_limit_ron: number | null;
  color: string;
  income_ron: number;
  expenses_ron: number;
  tx_count: number;
  transfers_in_ron: number;
  transfers_out_ron: number;
  exchanges_in_ron?: number;
  exchanges_out_ron?: number;
  statement_count: number;
  current_balance_ron: number;
}

export interface WalletAssistantTransferRecord {
  id: string;
  date: string;
  from_card_id: string | null;
  to_card_id: string | null;
  from_card_name: string;
  to_card_name: string;
  amount_ron: number;
  fee_ron: number;
  description: string;
  notes: string;
}

export interface WalletAssistantExchangeRecord {
  id: string;
  date: string;
  from_source_type: "wallet" | "card";
  from_card_id: string | null;
  from_card_name: string;
  from_currency: string;
  from_amount: number;
  from_amount_ron: number;
  to_source_type: "wallet" | "card";
  to_card_id: string | null;
  to_card_name: string;
  to_currency: string;
  to_amount: number;
  to_amount_ron: number;
  exchange_rate: number;
  fee_ron: number;
  description: string;
  notes: string;
}

export interface WalletAssistantFxRateRecord {
  currency: string;
  rate_to_ron: number;
  rate_date?: string | null;
  source?: string;
}

export interface WalletAssistantSnapshot {
  today: string;
  cards: WalletAssistantCardRecord[];
  wallet: WalletSummary;
  recentTransfers: WalletAssistantTransferRecord[];
  recentExchanges: WalletAssistantExchangeRecord[];
  fxRates: WalletAssistantFxRateRecord[];
  fxLookup: FxRateLookup;
}

type CardResolution =
  | { status: "matched"; card: WalletAssistantCardRecord }
  | { status: "ambiguous"; candidates: WalletAssistantCardRecord[]; query: string }
  | { status: "missing"; query: string };

const DEFAULT_CARD_COLORS: Record<CardType, string> = {
  debit: "#6366f1",
  credit: "#ec4899",
  meal_ticket: "#f59e0b",
  vacation: "#0ea5e9",
};

const CURRENCY_ALIASES: Record<string, string> = {
  LEI: "RON",
  LEU: "RON",
  RON: "RON",
  EURO: "EUR",
  EUR: "EUR",
  DOLARI: "USD",
  DOLAR: "USD",
  DOLLAR: "USD",
  DOLLARS: "USD",
  USD: "USD",
  LIRE: "GBP",
  POUND: "GBP",
  POUNDS: "GBP",
  GBP: "GBP",
  FRANCI: "CHF",
  FRANC: "CHF",
  CHF: "CHF",
  ZLOTI: "PLN",
  PLN: "PLN",
  FORINTI: "HUF",
  HUF: "HUF",
  LEVA: "BGN",
  BGN: "BGN",
};

export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeCurrency(raw: unknown, fallback = "RON"): string {
  const cleaned = String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
  if (!cleaned) return fallback;
  return CURRENCY_ALIASES[cleaned] ?? cleaned;
}

export function normalizeDate(raw: unknown, fallbackToday: string): string {
  const s = String(raw ?? "").trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return fallbackToday;
}

export function parsePositiveNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? round2(raw) : null;
  }
  if (typeof raw === "string") {
    const cleaned = raw.trim().replace(",", ".");
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? round2(num) : null;
  }
  return null;
}

export function parseNonNegativeNumber(raw: unknown, fallback = 0): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const num = typeof raw === "string" ? Number(raw.trim().replace(",", ".")) : Number(raw);
  return Number.isFinite(num) && num >= 0 ? round2(num) : fallback;
}

export function parseAnyNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? round2(raw) : null;
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const num = Number(raw.trim().replace(",", "."));
    return Number.isFinite(num) ? round2(num) : null;
  }
  return null;
}

function formatAmount(amount: number, currency: string): string {
  return `${round2(amount).toFixed(2)} ${currency}`;
}

export function resolveCard(
  cards: WalletAssistantCardRecord[],
  query: string
): CardResolution {
  const trimmed = query.trim();
  if (!trimmed) {
    return { status: "missing", query };
  }

  // 1. Exact ID match
  const byId = cards.find((c) => c.id === trimmed);
  if (byId) return { status: "matched", card: byId };

  const normQuery = normalizeText(trimmed);
  if (!normQuery) {
    return { status: "missing", query };
  }

  // 2. Exact normalized name match
  const exactNameMatches = cards.filter((c) => normalizeText(c.name) === normQuery);
  if (exactNameMatches.length === 1) return { status: "matched", card: exactNameMatches[0] };
  if (exactNameMatches.length > 1) {
    return { status: "ambiguous", candidates: exactNameMatches, query: trimmed };
  }

  // 3. Exact last4 match (4 alphanumeric chars)
  const rawCompact = trimmed.replace(/\s+/g, "");
  if (/^[a-zA-Z0-9]{4}$/.test(rawCompact)) {
    const last4Matches = cards.filter(
      (c) => c.last4 && c.last4.toLowerCase() === rawCompact.toLowerCase()
    );
    if (last4Matches.length === 1) return { status: "matched", card: last4Matches[0] };
    if (last4Matches.length > 1) {
      return { status: "ambiguous", candidates: last4Matches, query: trimmed };
    }
  }

  // 4. Exact normalized bank_name match (when unique)
  const exactBankMatches = cards.filter(
    (c) => c.bank_name && normalizeText(c.bank_name) === normQuery
  );
  if (exactBankMatches.length === 1) return { status: "matched", card: exactBankMatches[0] };
  if (exactBankMatches.length > 1) {
    return { status: "ambiguous", candidates: exactBankMatches, query: trimmed };
  }

  // 5. Substring match against name, bank_name, or combined `${name} ${bank_name}`
  const substringMatches = cards.filter((c) => {
    const nName = normalizeText(c.name);
    const nBank = normalizeText(c.bank_name);
    const combined = `${nName} ${nBank}`.trim();
    return (
      nName.includes(normQuery) ||
      (nBank.length > 0 && nBank.includes(normQuery)) ||
      combined.includes(normQuery) ||
      (nName.length >= 3 && normQuery.includes(nName))
    );
  });

  if (substringMatches.length === 1) return { status: "matched", card: substringMatches[0] };
  if (substringMatches.length > 1) {
    return { status: "ambiguous", candidates: substringMatches, query: trimmed };
  }

  // 6. Token overlap fallback (ignoring generic words like card/bank/account)
  const stopWords = new Set(["card", "cardul", "bank", "banca", "cont", "contul", "my"]);
  const tokens = normQuery.split(" ").filter((t) => t.length >= 2 && !stopWords.has(t));
  if (tokens.length > 0) {
    const tokenMatches = cards.filter((c) => {
      const combined = normalizeText(`${c.name} ${c.bank_name} ${c.last4}`);
      return tokens.every((tok) => combined.includes(tok));
    });
    if (tokenMatches.length === 1) return { status: "matched", card: tokenMatches[0] };
    if (tokenMatches.length > 1) {
      return { status: "ambiguous", candidates: tokenMatches, query: trimmed };
    }
  }

  return { status: "missing", query: trimmed };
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

function toRon(amount: number, currency: string, date: string, fxLookup: FxRateLookup): number {
  const code = currency.toUpperCase();
  if (code === "RON") return round2(amount);
  return round2(amount * fxLookup.lookupForDate(code, date).rateToRon);
}

function getWalletHoldingBalance(wallet: WalletSummary, currency: string): number {
  const code = currency.toUpperCase();
  return round2(wallet.holdings.find((h) => h.currency === code)?.current_balance ?? 0);
}

function cardCandidatesList(cards: WalletAssistantCardRecord[]): string[] {
  return cards.map((c) => c.name);
}

export type ValidationResult =
  | { ok: true; action: WalletAssistantAction }
  | { ok: false; clarifyReply: string; quickReplies?: string[] };

/**
 * Validates and normalizes an LLM- or heuristic-proposed action against live DB state.
 * Computes exact FX conversions and projected before/after balance impacts.
 */
export function normalizeAndValidateAction(
  rawAction: unknown,
  snapshot: WalletAssistantSnapshot
): ValidationResult {
  if (!rawAction || typeof rawAction !== "object") {
    return {
      ok: false,
      clarifyReply: "Could you clarify the operation details (amounts and cards/wallet)?",
    };
  }

  const raw = rawAction as Record<string, unknown>;
  const actionType = String(raw.type ?? "").trim();
  const date = normalizeDate(raw.date, snapshot.today);
  const feeRon = parseNonNegativeNumber(raw.feeRon ?? raw.fee_ron, 0);
  const notes = String(raw.notes ?? "").trim();

  const resolveCardField = (
    idRaw: unknown,
    refRaw: unknown,
    roleLabel: string
  ): { ok: true; card: WalletAssistantCardRecord } | { ok: false; clarifyReply: string; quickReplies?: string[] } => {
    const query = String(idRaw ?? refRaw ?? "").trim();
    if (!query) {
      return {
        ok: false,
        clarifyReply: `Which ${roleLabel} card should I use?`,
        quickReplies: cardCandidatesList(snapshot.cards).slice(0, 6),
      };
    }
    const res = resolveCard(snapshot.cards, query);
    if (res.status === "matched") {
      return { ok: true, card: res.card };
    }
    if (res.status === "ambiguous") {
      return {
        ok: false,
        clarifyReply: `Multiple cards match "${res.query}". Which one do you mean?`,
        quickReplies: res.candidates.map((c) => c.name),
      };
    }
    return {
      ok: false,
      clarifyReply: `I couldn't find a card matching "${res.query}". Which card should I use?`,
      quickReplies: cardCandidatesList(snapshot.cards).slice(0, 6),
    };
  };

  if (actionType === "card_transfer") {
    if (snapshot.cards.length < 2) {
      return {
        ok: false,
        clarifyReply: "You need at least two declared cards to make a card-to-card transfer.",
      };
    }
    const fromRes = resolveCardField(raw.fromCardId, raw.fromCardRef ?? raw.fromCardName, "source");
    if (!fromRes.ok) return fromRes;

    const toRes = resolveCardField(raw.toCardId, raw.toCardRef ?? raw.toCardName, "destination");
    if (!toRes.ok) return toRes;

    const fromCard = fromRes.card;
    const toCard = toRes.card;
    if (fromCard.id === toCard.id) {
      return {
        ok: false,
        clarifyReply: `Source and destination cards cannot both be "${fromCard.name}". Which destination card should receive the transfer?`,
        quickReplies: snapshot.cards.filter((c) => c.id !== fromCard.id).map((c) => c.name).slice(0, 6),
      };
    }

    const currency = normalizeCurrency(raw.currency, "RON");
    const rawAmount = parsePositiveNumber(raw.amountRon ?? raw.amount_ron ?? raw.amount);
    if (rawAmount === null) {
      return {
        ok: false,
        clarifyReply: `How much would you like to transfer from ${fromCard.name} to ${toCard.name}?`,
      };
    }
    const amountRon = currency === "RON" ? rawAmount : toRon(rawAmount, currency, date, snapshot.fxLookup);
    const totalOut = round2(amountRon + feeRon);
    const description =
      String(raw.description ?? "").trim() || `Transfer: ${fromCard.name} -> ${toCard.name}`;

    const fromAfter = round2(fromCard.current_balance_ron - totalOut);
    const toAfter = round2(toCard.current_balance_ron + amountRon);

    const impacts: WalletAssistantBalanceImpact[] = [
      {
        label: fromCard.name,
        color: fromCard.color,
        currency: "RON",
        before: round2(fromCard.current_balance_ron),
        after: fromAfter,
        delta: round2(-totalOut),
      },
      {
        label: toCard.name,
        color: toCard.color,
        currency: "RON",
        before: round2(toCard.current_balance_ron),
        after: toAfter,
        delta: amountRon,
      },
    ];

    return {
      ok: true,
      action: {
        type: "card_transfer",
        title: "Card Transfer",
        summary: `Transfer ${formatAmount(amountRon, "RON")} from ${fromCard.name} to ${toCard.name}${feeRon > 0 ? ` (fee ${formatAmount(feeRon, "RON")})` : ""}`,
        fromCardId: fromCard.id,
        fromCardName: fromCard.name,
        fromCardColor: fromCard.color,
        toCardId: toCard.id,
        toCardName: toCard.name,
        toCardColor: toCard.color,
        amountRon,
        feeRon,
        date,
        description,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "cash_withdrawal") {
    if (snapshot.cards.length === 0) {
      return {
        ok: false,
        clarifyReply: "You don't have any cards declared yet to withdraw cash from.",
      };
    }
    const fromRes = resolveCardField(raw.fromCardId, raw.fromCardRef ?? raw.fromCardName, "source");
    if (!fromRes.ok) return fromRes;
    const fromCard = fromRes.card;

    const fromCurrency = normalizeCurrency(raw.fromCurrency ?? fromCard.currency, "RON");
    const toCurrency = normalizeCurrency(raw.toCurrency ?? raw.currency, fromCurrency);

    const explicitFrom = parsePositiveNumber(raw.fromAmount);
    const explicitTo = parsePositiveNumber(raw.toAmount ?? raw.amount);

    let fromAmount = explicitFrom;
    let toAmount = explicitTo;
    if (toAmount !== null && fromAmount === null) {
      fromAmount = convertCurrency(toAmount, toCurrency, fromCurrency, date, snapshot.fxLookup);
    } else if (fromAmount !== null && toAmount === null) {
      toAmount = convertCurrency(fromAmount, fromCurrency, toCurrency, date, snapshot.fxLookup);
    }

    if (fromAmount === null || toAmount === null || fromAmount <= 0 || toAmount <= 0) {
      return {
        ok: false,
        clarifyReply: `How much cash would you like to withdraw from ${fromCard.name}?`,
      };
    }

    const fromAmountRon = toRon(fromAmount, fromCurrency, date, snapshot.fxLookup);
    const cardDelta = round2(-(fromAmountRon + feeRon));
    const walletBefore = getWalletHoldingBalance(snapshot.wallet, toCurrency);
    const walletAfter = round2(walletBefore + toAmount);

    const description =
      String(raw.description ?? "").trim() ||
      (fromCurrency === toCurrency
        ? `Withdraw ${toAmount.toFixed(2)} ${toCurrency} cash from ${fromCard.name}`
        : `Withdraw ${toAmount.toFixed(2)} ${toCurrency} cash from ${fromCard.name} (${fromAmount.toFixed(2)} ${fromCurrency})`);

    const impacts: WalletAssistantBalanceImpact[] = [
      {
        label: fromCard.name,
        color: fromCard.color,
        currency: "RON",
        before: round2(fromCard.current_balance_ron),
        after: round2(fromCard.current_balance_ron + cardDelta),
        delta: cardDelta,
      },
      {
        label: `${toCurrency} Cash Wallet`,
        color: "#10b981",
        currency: toCurrency,
        before: walletBefore,
        after: walletAfter,
        delta: toAmount,
      },
    ];

    return {
      ok: true,
      action: {
        type: "cash_withdrawal",
        title: "Cash Withdrawal",
        summary: `Withdraw ${formatAmount(toAmount, toCurrency)} cash from ${fromCard.name}${fromCurrency !== toCurrency ? ` (${formatAmount(fromAmount, fromCurrency)})` : ""}${feeRon > 0 ? ` · fee ${formatAmount(feeRon, "RON")}` : ""}`,
        fromCardId: fromCard.id,
        fromCardName: fromCard.name,
        fromCardColor: fromCard.color,
        fromCurrency,
        fromAmount,
        toCurrency,
        toAmount,
        feeRon,
        date,
        description,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "cash_deposit") {
    if (snapshot.cards.length === 0) {
      return {
        ok: false,
        clarifyReply: "You don't have any cards declared yet to deposit cash onto.",
      };
    }
    const toRes = resolveCardField(raw.toCardId, raw.toCardRef ?? raw.toCardName, "destination");
    if (!toRes.ok) return toRes;
    const toCard = toRes.card;

    const fromCurrency = normalizeCurrency(raw.fromCurrency ?? raw.currency, "RON");
    const toCurrency = normalizeCurrency(raw.toCurrency ?? toCard.currency, fromCurrency);

    const explicitFrom = parsePositiveNumber(raw.fromAmount ?? raw.amount);
    const explicitTo = parsePositiveNumber(raw.toAmount);

    let fromAmount = explicitFrom;
    let toAmount = explicitTo;
    if (fromAmount !== null && toAmount === null) {
      toAmount = convertCurrency(fromAmount, fromCurrency, toCurrency, date, snapshot.fxLookup);
    } else if (toAmount !== null && fromAmount === null) {
      fromAmount = convertCurrency(toAmount, toCurrency, fromCurrency, date, snapshot.fxLookup);
    }

    if (fromAmount === null || toAmount === null || fromAmount <= 0 || toAmount <= 0) {
      return {
        ok: false,
        clarifyReply: `How much cash would you like to deposit to ${toCard.name}?`,
      };
    }

    const fromAmountRon = toRon(fromAmount, fromCurrency, date, snapshot.fxLookup);
    const toAmountRon =
      toCurrency === "RON"
        ? toAmount
        : fromCurrency === "RON"
          ? fromAmountRon
          : toRon(toAmount, toCurrency, date, snapshot.fxLookup);

    const walletBefore = getWalletHoldingBalance(snapshot.wallet, fromCurrency);
    const walletFeeDeduction = fromCurrency === "RON" ? feeRon : 0;
    const walletDelta = round2(-(fromAmount + walletFeeDeduction));
    const walletAfter = round2(walletBefore + walletDelta);

    const impacts: WalletAssistantBalanceImpact[] = [
      {
        label: `${fromCurrency} Cash Wallet`,
        color: "#10b981",
        currency: fromCurrency,
        before: walletBefore,
        after: walletAfter,
        delta: walletDelta,
      },
    ];
    if (feeRon > 0 && fromCurrency !== "RON") {
      const ronBefore = getWalletHoldingBalance(snapshot.wallet, "RON");
      impacts.push({
        label: "RON Cash Wallet (Fee)",
        color: "#10b981",
        currency: "RON",
        before: ronBefore,
        after: round2(ronBefore - feeRon),
        delta: round2(-feeRon),
      });
    }
    impacts.push({
      label: toCard.name,
      color: toCard.color,
      currency: "RON",
      before: round2(toCard.current_balance_ron),
      after: round2(toCard.current_balance_ron + toAmountRon),
      delta: toAmountRon,
    });

    const description =
      String(raw.description ?? "").trim() ||
      `Deposit ${fromAmount.toFixed(2)} ${fromCurrency} cash to ${toCard.name}`;

    return {
      ok: true,
      action: {
        type: "cash_deposit",
        title: "Cash Deposit",
        summary: `Deposit ${formatAmount(fromAmount, fromCurrency)} cash onto ${toCard.name}${fromCurrency !== toCurrency ? ` (${formatAmount(toAmount, toCurrency)})` : ""}`,
        fromCurrency,
        fromAmount,
        toCardId: toCard.id,
        toCardName: toCard.name,
        toCardColor: toCard.color,
        toCurrency,
        toAmount,
        feeRon,
        date,
        description,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "currency_exchange") {
    const fromSourceType = raw.fromSourceType === "card" ? "card" : "wallet";
    const toSourceType = raw.toSourceType === "card" ? "card" : "wallet";

    let fromCard: WalletAssistantCardRecord | null = null;
    if (fromSourceType === "card") {
      const fromRes = resolveCardField(raw.fromCardId, raw.fromCardRef ?? raw.fromCardName, "source");
      if (!fromRes.ok) return fromRes;
      fromCard = fromRes.card;
    }

    let toCard: WalletAssistantCardRecord | null = null;
    if (toSourceType === "card") {
      const toRes = resolveCardField(raw.toCardId, raw.toCardRef ?? raw.toCardName, "destination");
      if (!toRes.ok) return toRes;
      toCard = toRes.card;
    }

    const fromCurrency = normalizeCurrency(
      raw.fromCurrency ?? (fromCard ? fromCard.currency : "RON"),
      "RON"
    );
    const toCurrency = normalizeCurrency(
      raw.toCurrency ?? (toCard ? toCard.currency : "EUR"),
      fromCurrency === "EUR" ? "RON" : "EUR"
    );

    if (fromSourceType === "wallet" && toSourceType === "wallet" && fromCurrency === toCurrency) {
      return {
        ok: false,
        clarifyReply: `Source and destination wallet currencies are both ${fromCurrency}. Which target currency do you want to exchange into?`,
      };
    }

    if (
      fromSourceType === "card" &&
      toSourceType === "card" &&
      fromCard &&
      toCard &&
      fromCard.id === toCard.id &&
      fromCurrency === toCurrency
    ) {
      return {
        ok: false,
        clarifyReply: "Source and destination card and currency cannot be identical.",
      };
    }

    const explicitFrom = parsePositiveNumber(raw.fromAmount ?? raw.amount);
    const explicitTo = parsePositiveNumber(raw.toAmount);

    let fromAmount = explicitFrom;
    let toAmount = explicitTo;
    if (fromAmount !== null && toAmount === null) {
      toAmount = convertCurrency(fromAmount, fromCurrency, toCurrency, date, snapshot.fxLookup);
    } else if (toAmount !== null && fromAmount === null) {
      fromAmount = convertCurrency(toAmount, toCurrency, fromCurrency, date, snapshot.fxLookup);
    }

    if (fromAmount === null || toAmount === null || fromAmount <= 0 || toAmount <= 0) {
      return {
        ok: false,
        clarifyReply: "What amount would you like to exchange?",
      };
    }

    const fromAmountRon = toRon(fromAmount, fromCurrency, date, snapshot.fxLookup);
    const toAmountRon =
      toCurrency === "RON"
        ? toAmount
        : fromCurrency === "RON"
          ? fromAmountRon
          : toRon(toAmount, toCurrency, date, snapshot.fxLookup);

    const impacts: WalletAssistantBalanceImpact[] = [];
    if (fromSourceType === "card" && fromCard) {
      const cardDelta = round2(-(fromAmountRon + feeRon));
      impacts.push({
        label: fromCard.name,
        color: fromCard.color,
        currency: "RON",
        before: round2(fromCard.current_balance_ron),
        after: round2(fromCard.current_balance_ron + cardDelta),
        delta: cardDelta,
      });
    } else {
      const walletBefore = getWalletHoldingBalance(snapshot.wallet, fromCurrency);
      const feePart = fromCurrency === "RON" ? feeRon : 0;
      const delta = round2(-(fromAmount + feePart));
      impacts.push({
        label: `${fromCurrency} Cash Wallet`,
        color: "#10b981",
        currency: fromCurrency,
        before: walletBefore,
        after: round2(walletBefore + delta),
        delta,
      });
      if (feeRon > 0 && fromCurrency !== "RON") {
        const ronBefore = getWalletHoldingBalance(snapshot.wallet, "RON");
        impacts.push({
          label: "RON Cash Wallet (Fee)",
          color: "#10b981",
          currency: "RON",
          before: ronBefore,
          after: round2(ronBefore - feeRon),
          delta: round2(-feeRon),
        });
      }
    }

    if (toSourceType === "card" && toCard) {
      impacts.push({
        label: toCard.name,
        color: toCard.color,
        currency: "RON",
        before: round2(toCard.current_balance_ron),
        after: round2(toCard.current_balance_ron + toAmountRon),
        delta: toAmountRon,
      });
    } else {
      const walletBefore = getWalletHoldingBalance(snapshot.wallet, toCurrency);
      impacts.push({
        label: `${toCurrency} Cash Wallet`,
        color: "#10b981",
        currency: toCurrency,
        before: walletBefore,
        after: round2(walletBefore + toAmount),
        delta: toAmount,
      });
    }

    const fromLabel = fromCard ? fromCard.name : `${fromCurrency} Wallet`;
    const toLabel = toCard ? toCard.name : `${toCurrency} Wallet`;
    const description =
      String(raw.description ?? "").trim() ||
      (fromCurrency === toCurrency
        ? `Move ${fromAmount.toFixed(2)} ${fromCurrency}: ${fromLabel} -> ${toLabel}`
        : `Exchange ${fromAmount.toFixed(2)} ${fromCurrency} -> ${toAmount.toFixed(2)} ${toCurrency}`);

    return {
      ok: true,
      action: {
        type: "currency_exchange",
        title: "Currency Exchange",
        summary: `${fromLabel} (-${formatAmount(fromAmount, fromCurrency)}) -> ${toLabel} (+${formatAmount(toAmount, toCurrency)})`,
        fromSourceType,
        fromCardId: fromCard?.id ?? null,
        fromCardName: fromCard?.name ?? "",
        fromCardColor: fromCard?.color,
        fromCurrency,
        fromAmount,
        toSourceType,
        toCardId: toCard?.id ?? null,
        toCardName: toCard?.name ?? "",
        toCardColor: toCard?.color,
        toCurrency,
        toAmount,
        feeRon,
        date,
        description,
        notes,
        impacts,
      },
    };
  }

  if (actionType === "set_wallet_balance") {
    const currency = normalizeCurrency(raw.currency, "RON");
    const targetAmount = parseAnyNumber(raw.targetAmount ?? raw.initialBalance ?? raw.amount);
    if (targetAmount === null) {
      return {
        ok: false,
        clarifyReply: `What ${currency} cash balance would you like to set?`,
      };
    }

    const existing = snapshot.wallet.holdings.find((h) => h.currency === currency);
    const balanceMode = raw.balanceMode === "opening" ? "opening" : "current";
    const existingDelta = existing ? round2(existing.current_balance - existing.initial_balance) : 0;
    const initialBalance =
      balanceMode === "opening" ? targetAmount : round2(targetAmount - existingDelta);
    const before = existing ? round2(existing.current_balance) : 0;
    const after =
      balanceMode === "opening" ? round2(initialBalance + existingDelta) : targetAmount;

    return {
      ok: true,
      action: {
        type: "set_wallet_balance",
        title: "Set Cash Wallet Balance",
        summary: `Set ${currency} cash balance to ${formatAmount(after, currency)}`,
        currency,
        initialBalance,
        previousInitialBalance: existing ? round2(existing.initial_balance) : 0,
        previousNotes: existing?.notes ?? "",
        hadOpeningEntry: existing ? existing.updated_at !== null : false,
        notes: notes || existing?.notes || "",
        impacts: [
          {
            label: `${currency} Cash Wallet`,
            color: "#10b981",
            currency,
            before,
            after,
            delta: round2(after - before),
          },
        ],
      },
    };
  }

  if (actionType === "update_card") {
    const cardRes = resolveCardField(raw.cardId, raw.cardRef ?? raw.cardName, "target");
    if (!cardRes.ok) return cardRes;
    const card = cardRes.card;

    const patch: WalletAssistantAction & { type: "update_card" } extends { patch: infer P } ? P : never = {};
    if (typeof raw.name === "string" && raw.name.trim()) patch.name = raw.name.trim();
    if (
      raw.cardType === "debit" ||
      raw.cardType === "credit" ||
      raw.cardType === "meal_ticket" ||
      raw.cardType === "vacation"
    ) {
      patch.cardType = raw.cardType;
    }
    if (typeof raw.bankName === "string") patch.bankName = raw.bankName.trim();
    if (typeof raw.last4 === "string") {
      patch.last4 = raw.last4.replace(/[^a-zA-Z0-9]/g, "").slice(-4);
    }
    if (typeof raw.currency === "string" && raw.currency.trim()) {
      patch.currency = normalizeCurrency(raw.currency, card.currency);
    }
    if (raw.creditLimitRon !== undefined) {
      patch.creditLimitRon =
        raw.creditLimitRon === null ? null : parseNonNegativeNumber(raw.creditLimitRon, 0);
    }
    if (typeof raw.color === "string" && raw.color.trim().length >= 3) {
      patch.color = raw.color.trim();
    }

    const targetCurrent = parseAnyNumber(raw.targetCurrentBalanceRon ?? raw.currentBalanceRon);
    const explicitOpening = parseAnyNumber(raw.initialBalanceRon);
    const activityDelta = round2(card.current_balance_ron - card.initial_balance_ron);

    let afterBalance = round2(card.current_balance_ron);
    if (targetCurrent !== null) {
      patch.initialBalanceRon = round2(targetCurrent - activityDelta);
      afterBalance = targetCurrent;
    } else if (explicitOpening !== null) {
      patch.initialBalanceRon = explicitOpening;
      afterBalance = round2(explicitOpening + activityDelta);
    }

    if (Object.keys(patch).length === 0) {
      return {
        ok: false,
        clarifyReply: `What changes would you like to make to ${card.name}?`,
      };
    }

    const impacts: WalletAssistantBalanceImpact[] =
      Math.abs(afterBalance - card.current_balance_ron) > 0.001
        ? [
            {
              label: patch.name ?? card.name,
              color: patch.color ?? card.color,
              currency: "RON",
              before: round2(card.current_balance_ron),
              after: afterBalance,
              delta: round2(afterBalance - card.current_balance_ron),
            },
          ]
        : [];

    return {
      ok: true,
      action: {
        type: "update_card",
        title: "Update Card",
        summary: `Update ${card.name}${impacts.length ? ` balance to ${formatAmount(afterBalance, "RON")}` : ""}`,
        cardId: card.id,
        cardName: card.name,
        cardColor: card.color,
        patch,
        previous: {
          name: card.name,
          cardType: card.card_type,
          bankName: card.bank_name,
          last4: card.last4,
          currency: card.currency,
          initialBalanceRon: round2(card.initial_balance_ron),
          creditLimitRon: card.credit_limit_ron,
          color: card.color,
        },
        impacts,
      },
    };
  }

  if (actionType === "create_card") {
    const name = String(raw.name ?? "").trim();
    if (!name) {
      return {
        ok: false,
        clarifyReply: "What should the new card be named?",
      };
    }
    const cardType: CardType =
      raw.cardType === "credit" ||
      raw.cardType === "meal_ticket" ||
      raw.cardType === "vacation"
        ? raw.cardType
        : "debit";
    const bankName = String(raw.bankName ?? "").trim();
    const last4 = String(raw.last4 ?? "").replace(/[^a-zA-Z0-9]/g, "").slice(-4);
    const currency = normalizeCurrency(raw.currency, "RON");
    const initialBalanceRon = parseAnyNumber(raw.initialBalanceRon ?? raw.balance) ?? 0;
    const creditLimitRon =
      cardType === "credit" && raw.creditLimitRon !== undefined && raw.creditLimitRon !== null
        ? parseNonNegativeNumber(raw.creditLimitRon, 0)
        : null;
    const color =
      typeof raw.color === "string" && raw.color.trim().length >= 3
        ? raw.color.trim()
        : DEFAULT_CARD_COLORS[cardType];

    return {
      ok: true,
      action: {
        type: "create_card",
        title: "Add New Card",
        summary: `Create ${cardType.replace("_", " ")} card "${name}" with ${formatAmount(initialBalanceRon, "RON")}`,
        payload: {
          name,
          cardType,
          bankName,
          last4,
          currency,
          initialBalanceRon,
          creditLimitRon,
          color,
        },
        impacts: [
          {
            label: name,
            color,
            currency: "RON",
            before: 0,
            after: initialBalanceRon,
            delta: initialBalanceRon,
          },
        ],
      },
    };
  }

  return {
    ok: false,
    clarifyReply:
      "I can help with card transfers, cash withdrawals/deposits, currency exchanges, and card or wallet balance updates. What would you like to do?",
  };
}

function buildSnapshotContext(snapshot: WalletAssistantSnapshot) {
  const debitCards = snapshot.cards.filter((c) => c.card_type === "debit");
  const creditCards = snapshot.cards.filter((c) => c.card_type === "credit");
  const mealTicketCards = snapshot.cards.filter((c) => c.card_type === "meal_ticket");
  const vacationCards = snapshot.cards.filter((c) => c.card_type === "vacation");
  const liquidCards = snapshot.cards.filter((c) => !isBenefitCardType(c.card_type));

  const debitBalanceRon = round2(debitCards.reduce((s, c) => s + c.current_balance_ron, 0));
  const creditBalanceRon = round2(creditCards.reduce((s, c) => s + c.current_balance_ron, 0));
  const liquidCardBalanceRon = round2(debitBalanceRon + creditBalanceRon);
  const mealTicketBalanceRon = round2(mealTicketCards.reduce((s, c) => s + c.current_balance_ron, 0));
  const vacationBalanceRon = round2(vacationCards.reduce((s, c) => s + c.current_balance_ron, 0));
  const benefitBalanceRon = round2(mealTicketBalanceRon + vacationBalanceRon);
  const walletTotalRon = round2(snapshot.wallet.totalBalanceRon);
  const totalLiquidityRon = round2(liquidCardBalanceRon + walletTotalRon);

  return {
    today: snapshot.today,
    kpis: {
      totalLiquidityRon,
      walletTotalRon,
      debitBalanceRon,
      creditBalanceRon,
      liquidCardBalanceRon,
      mealTicketBalanceRon,
      vacationBalanceRon,
      benefitBalanceRon,
    },
    cards: snapshot.cards.map((c) => ({
      id: c.id,
      name: c.name,
      card_type: c.card_type,
      bank_name: c.bank_name,
      last4: c.last4,
      currency: c.currency,
      initial_balance_ron: round2(c.initial_balance_ron),
      current_balance_ron: round2(c.current_balance_ron),
      credit_limit_ron: c.credit_limit_ron,
      available_credit_ron:
        c.card_type === "credit" && c.credit_limit_ron !== null
          ? round2(c.credit_limit_ron + c.current_balance_ron)
          : null,
      income_ron: round2(c.income_ron),
      expenses_ron: round2(c.expenses_ron),
      transfers_in_ron: round2(c.transfers_in_ron),
      transfers_out_ron: round2(c.transfers_out_ron),
      exchanges_in_ron: round2(c.exchanges_in_ron ?? 0),
      exchanges_out_ron: round2(c.exchanges_out_ron ?? 0),
      tx_count: c.tx_count,
      statement_count: c.statement_count,
    })),
    walletHoldings: snapshot.wallet.holdings.map((h) => ({
      currency: h.currency,
      initial_balance: round2(h.initial_balance),
      cash_income: round2(h.cash_income),
      cash_expenses: round2(h.cash_expenses),
      exchanges_in: round2(h.exchanges_in),
      exchanges_out: round2(h.exchanges_out),
      fees_ron: round2(h.fees_ron),
      current_balance: round2(h.current_balance),
      fx_rate_to_ron: h.fx_rate_to_ron,
      current_balance_ron: round2(h.current_balance_ron),
      notes: h.notes,
    })),
    recentTransfers: snapshot.recentTransfers.slice(0, 20),
    recentExchanges: snapshot.recentExchanges.slice(0, 20),
    fxRates: snapshot.fxRates,
    liquidCardCount: liquidCards.length,
  };
}

function buildSystemPrompt(snapshot: WalletAssistantSnapshot): string {
  const ctx = buildSnapshotContext(snapshot);
  return `You are the Wallet Assistant inside a Romanian personal budgeting app (base currency RON).

SCOPE STRICTNESS:
- You ONLY handle Wallet questions and operations (cards and cash):
  1. Questions about card balances, credit limits, available credit, total liquidity, cash wallet holdings by currency, debit/credit/benefit totals, FX rates, and recent card transfers or currency exchanges/withdrawals.
  2. Proposing Wallet operations:
     - "card_transfer": transfer money between two cards
     - "cash_withdrawal": withdraw cash from a card into the Cash Wallet
     - "cash_deposit": deposit cash from the Cash Wallet onto a card
     - "currency_exchange": exchange currencies across wallet/cards (or move cash/card funds across currencies)
     - "set_wallet_balance": set or adjust a Cash Wallet currency balance
     - "update_card": edit a card's details or balance
     - "create_card": declare a new card
- If the user asks about loans, installments, recurring bills, receipts, regular income/expense transactions, or categories outside Wallet (cards & cash), politely decline and explain that you only handle Wallet (cards & cash) on this page (return kind="answer", action=null).

LANGUAGE & CONVENTIONS:
- Reply in the same language the user writes in (English or Romanian).
- Understand Romanian & English currency words naturally: "lei" / "leu" = "RON", "euro" = "EUR", "dolari" = "USD".
- Never invent numbers or card balances; use ONLY the live snapshot JSON below.
- If a required card or detail is missing or ambiguous across multiple cards, do NOT guess; return kind="clarify", action=null, and helpful "quickReplies" (for example, candidate card names).

OUTPUT FORMAT:
Return valid JSON only (no markdown code fences, no extra prose):
{
  "kind": "answer" | "propose_action" | "clarify",
  "reply": "Concise helpful message for the user",
  "action": null | {
    "type": "card_transfer",
    "fromCardId": "card id or name",
    "toCardId": "card id or name",
    "amountRon": number,
    "feeRon": number,
    "date": "YYYY-MM-DD",
    "description": "optional string",
    "notes": "optional string"
  } | {
    "type": "cash_withdrawal",
    "fromCardId": "card id or name",
    "fromCurrency": "ISO code",
    "fromAmount": number | null,
    "toCurrency": "ISO code",
    "toAmount": number,
    "feeRon": number,
    "date": "YYYY-MM-DD",
    "description": "optional string",
    "notes": "optional string"
  } | {
    "type": "cash_deposit",
    "fromCurrency": "ISO code",
    "fromAmount": number,
    "toCardId": "card id or name",
    "toCurrency": "ISO code",
    "toAmount": number | null,
    "feeRon": number,
    "date": "YYYY-MM-DD",
    "description": "optional string",
    "notes": "optional string"
  } | {
    "type": "currency_exchange",
    "fromSourceType": "wallet" | "card",
    "fromCardId": "card id/name if card else null",
    "fromCurrency": "ISO code",
    "fromAmount": number,
    "toSourceType": "wallet" | "card",
    "toCardId": "card id/name if card else null",
    "toCurrency": "ISO code",
    "toAmount": number | null,
    "feeRon": number,
    "date": "YYYY-MM-DD",
    "description": "optional string",
    "notes": "optional string"
  } | {
    "type": "set_wallet_balance",
    "currency": "ISO code",
    "targetAmount": number,
    "balanceMode": "current" | "opening",
    "notes": "optional string"
  } | {
    "type": "update_card",
    "cardId": "card id or name",
    "name": "optional string",
    "cardType": "debit" | "credit" | "meal_ticket" | "vacation",
    "bankName": "optional string",
    "last4": "optional 4 chars",
    "currency": "optional ISO code",
    "targetCurrentBalanceRon": number,
    "creditLimitRon": number | null,
    "color": "optional hex"
  } | {
    "type": "create_card",
    "name": "string",
    "cardType": "debit" | "credit" | "meal_ticket" | "vacation",
    "bankName": "optional string",
    "last4": "optional 4 chars",
    "currency": "ISO code",
    "initialBalanceRon": number,
    "creditLimitRon": number | null
  },
  "quickReplies": ["optional short suggested follow-up chips"]
}

LIVE CARDS & WALLET SNAPSHOT:
${JSON.stringify(ctx)}`;
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return match ? match[1].trim() : trimmed;
}

export function parseJsonResponse(rawText: string): {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: unknown;
  quickReplies?: string[];
} {
  const cleaned = stripJsonFences(rawText);
  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  const kindRaw = String(parsed.kind ?? "").trim();
  const kind: "answer" | "propose_action" | "clarify" =
    kindRaw === "propose_action" || kindRaw === "clarify" ? kindRaw : "answer";
  const reply = String(parsed.reply ?? "").trim() || "Done.";
  const quickReplies = Array.isArray(parsed.quickReplies)
    ? parsed.quickReplies.map((q) => String(q).trim()).filter(Boolean).slice(0, 6)
    : undefined;
  return {
    kind,
    reply,
    action: parsed.action ?? null,
    quickReplies: quickReplies && quickReplies.length > 0 ? quickReplies : undefined,
  };
}

function finalizeModelResponse(
  parsed: ReturnType<typeof parseJsonResponse>,
  snapshot: WalletAssistantSnapshot,
  provider: "gemini" | "openai" | "self_hosted",
  aiConfigured: boolean
): WalletAssistantResponse {
  if (parsed.kind === "propose_action" && parsed.action) {
    const validated = normalizeAndValidateAction(parsed.action, snapshot);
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

function detectRomanian(text: string): boolean {
  const norm = normalizeText(text);
  return /\b(lei|leu|sold|cat|cati|cate|am|pe|de pe|din|in|spre|catre|muta|transfera|scoate|retrage|depune|schimba|numerar|portofel|cardul|carduri|banca)\b/.test(
    norm
  );
}

function extractAmountAndCurrency(text: string): { amount: number | null; currency: string } {
  const match = text.match(
    /(\d+(?:[.,]\d+)?)\s*(ron|lei|leu|eur|euro|usd|dolari|dolar|dollars?|gbp|lire|pounds?|chf|franci?|pln|zloti|huf|forinti|bgn|leva)?\b/i
  );
  if (!match) return { amount: null, currency: "RON" };
  const amount = parsePositiveNumber(match[1]);
  const currency = match[2] ? normalizeCurrency(match[2], "RON") : "RON";
  return { amount, currency };
}

function findCardsMentionedInText(
  text: string,
  cards: WalletAssistantCardRecord[]
): WalletAssistantCardRecord[] {
  const norm = normalizeText(text);
  const found: WalletAssistantCardRecord[] = [];
  for (const c of cards) {
    const nName = normalizeText(c.name);
    const nBank = normalizeText(c.bank_name);
    if (
      (nName && norm.includes(nName)) ||
      (nBank && norm.includes(nBank)) ||
      (c.last4 && norm.includes(c.last4.toLowerCase()))
    ) {
      found.push(c);
    }
  }
  return found;
}

/**
 * Deterministic fallback assistant used when no AI provider is configured or if the AI call fails.
 */
export function runHeuristicAssistant(
  message: string,
  snapshot: WalletAssistantSnapshot,
  history: WalletAssistantHistoryItem[] = []
): WalletAssistantResponse {
  const trimmed = message.trim();
  const norm = normalizeText(trimmed);
  const isRo = detectRomanian(trimmed);
  const ctx = buildSnapshotContext(snapshot);

  const respondAnswer = (reply: string, quickReplies?: string[]): WalletAssistantResponse => ({
    kind: "answer",
    reply,
    action: null,
    quickReplies,
    provider: "heuristic",
    aiConfigured: false,
  });

  const respondClarify = (reply: string, quickReplies?: string[]): WalletAssistantResponse => ({
    kind: "clarify",
    reply,
    action: null,
    quickReplies,
    provider: "heuristic",
    aiConfigured: false,
  });

  // Check if previous assistant message asked a clarification and user replied with a card name
  const lastAssistant = [...history].reverse().find((h) => h.role === "assistant");
  const lastUser = [...history].reverse().find((h) => h.role === "user");
  const directCard = resolveCard(snapshot.cards, trimmed);
  if (
    directCard.status === "matched" &&
    lastAssistant &&
    lastUser &&
    /\b(which|card|care)\b/i.test(lastAssistant.content) &&
    !/\b(balance|sold|how much|cat)\b/i.test(norm)
  ) {
    const combinedPrompt = `${lastUser.content} ${trimmed}`;
    return runHeuristicAssistant(combinedPrompt, snapshot, []);
  }

  // Scope guard for non-Cards/Wallet topics
  const outOfScopeRe =
    /\b(loan|loans|mortgage|installment|credit rata|imprumut|recurring|subscription|abonament|receipt|bon|factura|category|categories|budget limit|timeline)\b/i;
  const walletCardWordsRe =
    /\b(card|wallet|cash|numerar|portofel|transfer|withdraw|retrage|scoate|deposit|depune|exchange|schimb|liquidity|lichiditate|balance|sold)\b/i;
  if (outOfScopeRe.test(norm) && !walletCardWordsRe.test(norm)) {
    return respondAnswer(
      isRo
        ? "Pe această pagină mă ocup doar de Portofel (solduri carduri și cash, transferuri între carduri, retrageri/depuneri cash și schimburi valutare)."
        : "I only handle Wallet questions and operations on this page (card balances, card transfers, cash withdrawals/deposits, and currency exchanges)."
    );
  }

  // 1. Transfer between cards
  const transferVerb = /\b(transfer|transfera|muta|move|send|trimite)\b/i.test(norm);
  const fromToMatch = trimmed.match(
    /(?:from|de pe|din)\s+(.+?)\s+(?:to|pe|in|catre|spre)\s+(.+?)$/i
  );
  if (transferVerb || fromToMatch) {
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    let fromQuery = "";
    let toQuery = "";

    const routeMatch = trimmed.match(
      /(?:from|de pe|din)\s+([a-zA-Z0-9\s._-]+?)\s+(?:to|pe|in|catre|spre)\s+([a-zA-Z0-9\s._-]+?)(?:\s+(?:on|for|with|cu|pentru)|$)/i
    );
    if (routeMatch) {
      fromQuery = routeMatch[1].trim();
      toQuery = routeMatch[2].trim();
    } else {
      const mentioned = findCardsMentionedInText(trimmed, snapshot.cards);
      if (mentioned.length >= 2) {
        fromQuery = mentioned[0].id;
        toQuery = mentioned[1].id;
      } else if (mentioned.length === 1) {
        fromQuery = mentioned[0].id;
      }
    }

    if (amount === null) {
      return respondClarify(
        isRo
          ? "Ce sumă vrei să transferi între carduri?"
          : "How much would you like to transfer between cards?"
      );
    }

    const validated = normalizeAndValidateAction(
      {
        type: "card_transfer",
        fromCardRef: fromQuery,
        toCardRef: toQuery,
        amountRon: amount,
        currency,
        date: snapshot.today,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? `Am pregătit transferul de ${amount.toFixed(2)} ${currency}. Verifică detaliile și confirmă:`
          : `I prepared the transfer of ${amount.toFixed(2)} ${currency}. Review the preview and confirm:`,
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 2. Cash withdrawal
  if (/\b(withdraw|withdrawal|atm|cash out|scoate|retrage|retragere)\b/i.test(norm)) {
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    if (amount === null) {
      return respondClarify(
        isRo ? "Ce sumă vrei să retragi cash?" : "How much cash would you like to withdraw?"
      );
    }
    const fromMatch = trimmed.match(
      /(?:from|de pe|din)\s+([a-zA-Z0-9\s._-]+?)(?:\s+(?:in|on|for|pentru)|$)/i
    );
    let fromRef = fromMatch ? fromMatch[1].trim() : "";
    if (!fromRef) {
      const mentioned = findCardsMentionedInText(trimmed, snapshot.cards);
      if (mentioned.length === 1) fromRef = mentioned[0].id;
    }

    const validated = normalizeAndValidateAction(
      {
        type: "cash_withdrawal",
        fromCardRef: fromRef,
        toCurrency: currency,
        toAmount: amount,
        date: snapshot.today,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? `Am pregătit retragerea de ${amount.toFixed(2)} ${currency} în portofelul cash. Confirmă mai jos:`
          : `I prepared the ${amount.toFixed(2)} ${currency} cash withdrawal. Review and confirm below:`,
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 3. Cash deposit
  if (/\b(deposit|depune|depunere|put cash|add cash to)\b/i.test(norm)) {
    const { amount, currency } = extractAmountAndCurrency(trimmed);
    if (amount === null) {
      return respondClarify(
        isRo ? "Ce sumă cash vrei să depui pe card?" : "How much cash would you like to deposit?"
      );
    }
    const toMatch = trimmed.match(
      /(?:to|onto|pe|in)\s+([a-zA-Z0-9\s._-]+?)(?:\s+(?:on|for|pentru)|$)/i
    );
    let toRef = toMatch ? toMatch[1].trim() : "";
    if (!toRef) {
      const mentioned = findCardsMentionedInText(trimmed, snapshot.cards);
      if (mentioned.length === 1) toRef = mentioned[0].id;
    }

    const validated = normalizeAndValidateAction(
      {
        type: "cash_deposit",
        fromCurrency: currency,
        fromAmount: amount,
        toCardRef: toRef,
        date: snapshot.today,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? `Am pregătit depunerea cash de ${amount.toFixed(2)} ${currency}. Confirmă mai jos:`
          : `I prepared the ${amount.toFixed(2)} ${currency} cash deposit. Review and confirm below:`,
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 4. Currency exchange (wallet <-> wallet or general exchange)
  if (/\b(exchange|convert|swap|schimba|schimb|converteste)\b/i.test(norm)) {
    const pairMatch = trimmed.match(
      /(\d+(?:[.,]\d+)?)\s*(ron|lei|leu|eur|euro|usd|dolari|dolar|gbp|chf|pln|huf|bgn)\s+(?:to|into|in)\s+(ron|lei|leu|eur|euro|usd|dolari|dolar|gbp|chf|pln|huf|bgn)/i
    );
    if (!pairMatch) {
      return respondClarify(
        isRo
          ? "Spune-mi suma și monedele, de exemplu: „schimbă 500 RON în EUR”."
          : 'Please specify the amount and currencies, e.g. "exchange 500 RON to EUR".'
      );
    }
    const fromAmount = parsePositiveNumber(pairMatch[1]);
    const fromCurrency = normalizeCurrency(pairMatch[2], "RON");
    const toCurrency = normalizeCurrency(pairMatch[3], "EUR");
    const validated = normalizeAndValidateAction(
      {
        type: "currency_exchange",
        fromSourceType: "wallet",
        fromCurrency,
        fromAmount,
        toSourceType: "wallet",
        toCurrency,
        date: snapshot.today,
      },
      snapshot
    );
    if (validated.ok) {
      return {
        kind: "propose_action",
        reply: isRo
          ? "Am pregătit schimbul valutar în portofelul cash. Confirmă mai jos:"
          : "I prepared the wallet currency exchange. Review and confirm below:",
        action: validated.action,
        provider: "heuristic",
        aiConfigured: false,
      };
    }
    return respondClarify(validated.clarifyReply, validated.quickReplies);
  }

  // 5. Balance & summary questions
  if (/\b(total|liquidity|lichiditate|all|overview|summary|sumar|cat am|how much)\b/i.test(norm)) {
    const holdingsSummary =
      ctx.walletHoldings.length > 0
        ? ctx.walletHoldings
            .map((h) => `${h.current_balance.toFixed(2)} ${h.currency}`)
            .join(", ")
        : "0.00 RON";
    const cardsList =
      ctx.cards.length > 0
        ? ctx.cards
            .map((c) => `• ${c.name} (${c.card_type}): ${c.current_balance_ron.toFixed(2)} RON`)
            .join("\n")
        : "• No cards declared yet";

    return respondAnswer(
      isRo
        ? `Lichiditate totală (carduri lichide + cash): ${ctx.kpis.totalLiquidityRon.toFixed(2)} RON\n• Portofel Cash: ${ctx.kpis.walletTotalRon.toFixed(2)} RON (${holdingsSummary})\n• Carduri Debit: ${ctx.kpis.debitBalanceRon.toFixed(2)} RON\n• Carduri Credit: ${ctx.kpis.creditBalanceRon.toFixed(2)} RON${ctx.kpis.benefitBalanceRon > 0 ? `\n• Beneficii (masă/vacanță): ${ctx.kpis.benefitBalanceRon.toFixed(2)} RON` : ""}\n\nCarduri:\n${cardsList}`
        : `Total Liquidity (liquid cards + cash): ${ctx.kpis.totalLiquidityRon.toFixed(2)} RON\n• Cash Wallet: ${ctx.kpis.walletTotalRon.toFixed(2)} RON (${holdingsSummary})\n• Debit Cards: ${ctx.kpis.debitBalanceRon.toFixed(2)} RON\n• Credit Cards: ${ctx.kpis.creditBalanceRon.toFixed(2)} RON${ctx.kpis.benefitBalanceRon > 0 ? `\n• Benefit Cards: ${ctx.kpis.benefitBalanceRon.toFixed(2)} RON` : ""}\n\nCards:\n${cardsList}`
    );
  }

  if (/\b(cash|wallet|portofel|numerar)\b/i.test(norm)) {
    if (ctx.walletHoldings.length === 0) {
      return respondAnswer(
        isRo ? "Portofelul cash este momentan gol (0.00 RON)." : "Your Cash Wallet is currently empty (0.00 RON)."
      );
    }
    const lines = ctx.walletHoldings.map((h) =>
      h.currency === "RON"
        ? `• RON: ${h.current_balance.toFixed(2)} RON`
        : `• ${h.currency}: ${h.current_balance.toFixed(2)} ${h.currency} (≈ ${h.current_balance_ron.toFixed(2)} RON)`
    );
    return respondAnswer(
      `${isRo ? "Portofel Cash" : "Cash Wallet"} (${ctx.kpis.walletTotalRon.toFixed(2)} RON):\n${lines.join("\n")}`
    );
  }

  const mentionedCards = findCardsMentionedInText(trimmed, snapshot.cards);
  if (mentionedCards.length > 0) {
    const lines = mentionedCards.map((c) => {
      const creditNote =
        c.card_type === "credit" && c.credit_limit_ron !== null
          ? ` (limit: ${c.credit_limit_ron.toFixed(2)} RON, available: ${(c.credit_limit_ron + c.current_balance_ron).toFixed(2)} RON)`
          : "";
      return `• ${c.name} [${c.card_type}]: ${c.current_balance_ron.toFixed(2)} RON${creditNote}`;
    });
    return respondAnswer(lines.join("\n"));
  }

  if (/\b(card|cards|carduri|debit|credit|benefit|beneficii|meal|vacant)\b/i.test(norm)) {
    if (ctx.cards.length === 0) {
      return respondAnswer(
        isRo ? "Nu ai niciun card declarat încă." : "You don't have any cards declared yet."
      );
    }
    const lines = ctx.cards.map(
      (c) => `• ${c.name} (${c.card_type}): ${c.current_balance_ron.toFixed(2)} RON`
    );
    return respondAnswer(
      `${isRo ? "Solduri carduri" : "Card balances"}:\n${lines.join("\n")}`
    );
  }

  return respondAnswer(
    isRo
      ? `Pot răspunde la întrebări despre soldurile cardurilor și portofelului cash, sau pot pregăti transferuri, retrageri/depuneri cash și schimburi valutare. (Lichiditate curentă: ${ctx.kpis.totalLiquidityRon.toFixed(2)} RON)`
      : `I can answer questions about your card & cash balances, or prepare transfers, cash withdrawals/deposits, and currency exchanges. (Current liquidity: ${ctx.kpis.totalLiquidityRon.toFixed(2)} RON)`
  );
}

async function getSetting(db: DbClient, key: string): Promise<string> {
  const row = await db.queryOne<{ value: string }>(
    "SELECT value FROM settings WHERE key = $1",
    [key]
  );
  return row?.value?.trim() ?? "";
}

/**
 * Shared AI provider dispatcher for page assistants (Wallet, Loans).
 * Calls the configured Gemini, OpenAI, or Self-Hosted model, logs AI usage,
 * and returns parsed JSON or falls back cleanly when unconfigured or on error.
 */
export async function requestAssistantModelJson(
  db: DbClient,
  params: {
    feature: "wallet_assistant" | "loans_assistant" | "timeline_assistant" | "recurring_assistant";
    systemPrompt: string;
    message: string;
    history?: WalletAssistantHistoryItem[];
    fetchFn?: typeof fetch;
  }
): Promise<
  | {
      ok: true;
      provider: "gemini" | "openai" | "self_hosted";
      parsed: ReturnType<typeof parseJsonResponse>;
    }
  | {
      ok: false;
      aiConfigured: boolean;
      warning?: string;
    }
> {
  const fetchImpl = params.fetchFn ?? fetch;
  const history = (params.history ?? []).slice(-8);

  const geminiKey = (await getSetting(db, "gemini_api_key")) || process.env.GEMINI_API_KEY || "";
  const geminiModel =
    (await getSetting(db, "gemini_model")) || process.env.GEMINI_MODEL || "gemini-2.5-flash";

  const openaiKey = (await getSetting(db, "openai_api_key")) || process.env.OPENAI_API_KEY || "";
  const openaiBaseUrl =
    (await getSetting(db, "openai_base_url")) ||
    process.env.OPENAI_BASE_URL ||
    "https://api.openai.com/v1";
  const openaiModel =
    (await getSetting(db, "openai_model")) || process.env.OPENAI_MODEL || "gpt-4o-mini";

  const selfHostedBaseUrl =
    (await getSetting(db, "self_hosted_base_url")) || process.env.SELF_HOSTED_BASE_URL || "";
  const selfHostedApiKey =
    (await getSetting(db, "self_hosted_api_key")) || process.env.SELF_HOSTED_API_KEY || "";
  const selfHostedModel =
    (await getSetting(db, "self_hosted_model")) || process.env.SELF_HOSTED_MODEL || "";
  const hasSelfHostedConfig = Boolean(selfHostedBaseUrl && selfHostedModel);

  const preferred =
    (await getSetting(db, "ai_provider")) ||
    (geminiKey ? "gemini" : openaiKey ? "openai" : hasSelfHostedConfig ? "self_hosted" : "");

  if (preferred === "gemini" && geminiKey) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        geminiModel
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;

      const contents = [
        ...history.map((h) => ({
          role: h.role === "assistant" ? "model" : "user",
          parts: [{ text: h.content }],
        })),
        { role: "user", parts: [{ text: params.message }] },
      ];

      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: params.systemPrompt }] },
          contents,
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.1,
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini API returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };

      await recordAiUsage(db, {
        provider: "gemini",
        model: geminiModel,
        feature: params.feature,
        promptTokens: data.usageMetadata?.promptTokenCount,
        completionTokens: data.usageMetadata?.candidatesTokenCount,
        totalTokens: data.usageMetadata?.totalTokenCount,
        status: "success",
        rateLimits: extractRateLimitHeaders(res.headers),
      });

      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      return { ok: true, provider: "gemini", parsed: parseJsonResponse(rawText) };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "unknown error";
      await recordAiUsage(db, {
        provider: "gemini",
        model: geminiModel,
        feature: params.feature,
        status: "error",
        errorMessage: errMsg,
      });
      return {
        ok: false,
        aiConfigured: true,
        warning: `AI assistant error (${errMsg}). Using offline fallback.`,
      };
    }
  }

  if ((preferred === "openai" || (!geminiKey && openaiKey)) && openaiKey) {
    try {
      const messages = [
        { role: "system", content: params.systemPrompt },
        ...history.map((h) => ({ role: h.role, content: h.content })),
        { role: "user", content: params.message },
      ];

      const res = await fetchImpl(`${openaiBaseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model: openaiModel,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`OpenAI API returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };

      await recordAiUsage(db, {
        provider: "openai",
        model: openaiModel,
        feature: params.feature,
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens,
        status: "success",
        rateLimits: extractRateLimitHeaders(res.headers),
      });

      const rawText = data.choices?.[0]?.message?.content ?? "";
      return { ok: true, provider: "openai", parsed: parseJsonResponse(rawText) };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "unknown error";
      await recordAiUsage(db, {
        provider: "openai",
        model: openaiModel,
        feature: params.feature,
        status: "error",
        errorMessage: errMsg,
      });
      return {
        ok: false,
        aiConfigured: true,
        warning: `AI assistant error (${errMsg}). Using offline fallback.`,
      };
    }
  }

  if (
    (preferred === "self_hosted" || (!geminiKey && !openaiKey && hasSelfHostedConfig)) &&
    hasSelfHostedConfig
  ) {
    try {
      const { chatCompletionsUrl } = resolveSelfHostedUrls(selfHostedBaseUrl);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (selfHostedApiKey) {
        headers.Authorization = `Bearer ${selfHostedApiKey}`;
      }
      const messages = [
        { role: "system", content: params.systemPrompt },
        ...history.map((h) => ({ role: h.role, content: h.content })),
        { role: "user", content: params.message },
      ];

      let res = await fetchImpl(chatCompletionsUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: selfHostedModel,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages,
        }),
      });

      if (res.status === 400 || res.status === 422) {
        res = await fetchImpl(chatCompletionsUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: selfHostedModel,
            temperature: 0.1,
            messages,
          }),
        });
      }

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Self-hosted AI returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };

      await recordAiUsage(db, {
        provider: "self_hosted",
        model: selfHostedModel,
        feature: params.feature,
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens,
        status: "success",
        rateLimits: extractRateLimitHeaders(res.headers),
      });

      const rawText = data.choices?.[0]?.message?.content ?? "";
      return { ok: true, provider: "self_hosted", parsed: parseJsonResponse(rawText) };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "unknown error";
      await recordAiUsage(db, {
        provider: "self_hosted",
        model: selfHostedModel,
        feature: params.feature,
        status: "error",
        errorMessage: errMsg,
      });
      return {
        ok: false,
        aiConfigured: true,
        warning: `AI assistant error (${errMsg}). Using offline fallback.`,
      };
    }
  }

  return { ok: false, aiConfigured: false };
}

/**
 * Runs the Wallet assistant against the configured AI provider (Gemini, OpenAI, or Self-Hosted),
 * validating any proposed operation against live DB state and falling back to deterministic heuristics if unconfigured.
 */
export async function runWalletAssistant(
  db: DbClient,
  params: {
    message: string;
    history?: WalletAssistantHistoryItem[];
    today?: string;
    snapshot: WalletAssistantSnapshot;
    fetchFn?: typeof fetch;
  }
): Promise<WalletAssistantResponse> {
  const history = (params.history ?? []).slice(-8);
  const systemPrompt = buildSystemPrompt(params.snapshot);

  const result = await requestAssistantModelJson(db, {
    feature: "wallet_assistant",
    systemPrompt,
    message: params.message,
    history,
    fetchFn: params.fetchFn,
  });

  if (result.ok) {
    return finalizeModelResponse(result.parsed, params.snapshot, result.provider, true);
  }

  const fallback = runHeuristicAssistant(params.message, params.snapshot, history);
  return {
    ...fallback,
    aiConfigured: result.aiConfigured,
    ...(result.warning ? { warning: result.warning } : {}),
  };
}
