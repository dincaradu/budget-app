import type { DbClient } from "../db";
import { getRateToRon, round2, round4 } from "./currency";

export interface BankEntryRecord {
  id: string;
  booking_date: string;
  description: string;
  direction: "debit" | "credit";
  settled_ron: number;
  original_amount: number | null;
  original_currency: string;
  fee_ron: number;
  is_fee_entry: number;
  status: string;
  card_id?: string | null;
}

export interface TransactionCandidateRow {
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
  total_ron: number;
  source: string;
  reconciliation_status: string;
}

export interface MatchSuggestion {
  transaction: TransactionCandidateRow;
  score: number;
  reasons: string[];
  impliedExchangeRate: number;
  referenceRate: number;
  estimatedSpreadRon: number;
}

function daysBetween(dateA: string, dateB: string): number {
  const msA = Date.parse(dateA);
  const msB = Date.parse(dateB);
  if (Number.isNaN(msA) || Number.isNaN(msB)) return 999;
  return Math.abs(Math.round((msA - msB) / 86_400_000));
}

function tokenOverlapScore(a: string, b: string): number {
  const stopWords = new Set(["pos", "plata", "card", "ron", "eur", "usd", "ro", "the", "and"]);
  const tokenize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !stopWords.has(t));

  const tokensA = new Set(tokenize(a));
  const tokensB = new Set(tokenize(b));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  return overlap / Math.min(tokensA.size, tokensB.size);
}

/** Suggests manual or receipt transactions that likely correspond to an unmatched bank entry. */
export async function findMatchSuggestions(
  db: DbClient,
  entry: BankEntryRecord,
  budgetId: string,
  limit = 5
): Promise<MatchSuggestion[]> {
  const targetType = entry.direction === "debit" ? "expense" : "income";

  const candidates = await db.queryAll<TransactionCandidateRow>(
    `SELECT id, type, date, description, merchant, category_id, card_id,
            original_amount, original_currency, amount_ron, exchange_rate,
            commission_ron, total_ron, source, reconciliation_status
     FROM transactions
     WHERE budget_id = $1 AND type = $2 AND reconciliation_status = 'unmatched' AND is_unsettled = 0
     ORDER BY date DESC`,
    [budgetId, targetType]
  );

  const rateCache = new Map<string, number>();
  const getCachedRate = async (currency: string, date?: string): Promise<number> => {
    const code = currency.trim().toUpperCase() || "RON";
    const key = `${code}:${date ?? ""}`;
    const cached = rateCache.get(key);
    if (cached !== undefined) return cached;
    const rate = await getRateToRon(db, code, date);
    rateCache.set(key, rate);
    return rate;
  };

  const scored: MatchSuggestion[] = [];

  for (const tx of candidates) {
    const dayDiff = daysBetween(entry.booking_date, tx.date);
    if (dayDiff > 14) continue;

    let score = 0;
    const reasons: string[] = [];

    // Date score (up to 25 pts)
    if (dayDiff === 0) {
      score += 25;
      reasons.push("Exact date match");
    } else if (dayDiff <= 2) {
      score += 20;
      reasons.push(`Within ${dayDiff}d`);
    } else if (dayDiff <= 5) {
      score += 12;
      reasons.push(`Within ${dayDiff}d`);
    } else {
      score += 4;
    }

    const referenceRate = await getCachedRate(tx.original_currency, tx.date);
    const impliedExchangeRate =
      tx.original_amount > 0 ? round4(entry.settled_ron / tx.original_amount) : 1;
    const expectedRonAtRef = round2(tx.original_amount * referenceRate);
    const estimatedSpreadRon = round2(entry.settled_ron - expectedRonAtRef);

    // Amount & currency score (up to 60 pts)
    const sameForeignCurrency =
      tx.original_currency !== "RON" &&
      entry.original_currency === tx.original_currency &&
      entry.original_amount !== null;

    if (sameForeignCurrency && entry.original_amount !== null) {
      const foreignDiff = Math.abs(entry.original_amount - tx.original_amount);
      if (foreignDiff <= 0.05) {
        score += 60;
        reasons.push(`Exact ${tx.original_currency} amount (${tx.original_amount})`);
      } else if (foreignDiff / Math.max(1, tx.original_amount) <= 0.03) {
        score += 45;
        reasons.push(`Close ${tx.original_currency} amount`);
      }
    } else if (tx.original_currency === "RON") {
      const ronDiff = Math.abs(entry.settled_ron - tx.amount_ron);
      const pctDiff = ronDiff / Math.max(1, tx.amount_ron);
      if (ronDiff <= 0.05) {
        score += 60;
        reasons.push("Exact RON amount match");
      } else if (pctDiff <= 0.02) {
        score += 45;
        reasons.push("Within 2% RON amount");
      } else if (pctDiff <= 0.06) {
        score += 28;
        reasons.push("Possible match incl. fee/tip");
      }
    } else {
      // Cross-currency matching: manual foreign expense vs RON settled bank debit
      const diffVsRef = Math.abs(entry.settled_ron - expectedRonAtRef);
      const pctVsRef = diffVsRef / Math.max(1, expectedRonAtRef);
      if (pctVsRef <= 0.015) {
        score += 55;
        reasons.push(`Matches ${tx.original_amount} ${tx.original_currency} -> RON`);
      } else if (pctVsRef <= 0.06) {
        score += 45;
        reasons.push(`FX match (${tx.original_currency} -> RON, ~${(pctVsRef * 100).toFixed(1)}% spread)`);
      } else if (pctVsRef <= 0.12) {
        score += 22;
        reasons.push(`Loose FX match (${tx.original_currency} -> RON)`);
      }
    }

    // Text similarity (up to 15 pts)
    const txLabel = `${tx.merchant} ${tx.description}`.trim();
    const overlap = tokenOverlapScore(entry.description, txLabel);
    if (overlap >= 0.5) {
      score += 15;
      reasons.push("Merchant/description match");
    } else if (overlap > 0) {
      score += 8;
      reasons.push("Partial text match");
    }

    // Card match adjustment
    if (entry.card_id && tx.card_id) {
      if (entry.card_id === tx.card_id) {
        score += 10;
        reasons.push("Same card");
      } else {
        score -= 25;
        reasons.push("Different card");
      }
    }

    if (score >= 30) {
      scored.push({
        transaction: tx,
        score: Math.min(100, Math.round(score)),
        reasons,
        impliedExchangeRate,
        referenceRate,
        estimatedSpreadRon,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
