import type { DbClient } from "../db";

/** Rounds a numeric amount to 2 decimal places. */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Rounds an FX rate to 4 decimal places. */
export function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

/** Rounds a unit FX rate to 6 decimal places (preserves multiplier=100 rates like HUF/JPY). */
export function round6(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000000) / 1000000;
}

export type ExchangeRateSource = "ron" | "bnr" | "custom" | "bank" | "manual" | "seed";

export interface RateLookupResult {
  currency: string;
  rateToRon: number;
  rateDate: string | null;
  source: "ron" | "bnr" | "manual" | "seed";
}

/**
 * Computes effective total in RON.
 * For expenses, commissions add to cost; for income, commissions reduce net proceeds.
 */
export function computeTotalRon(
  type: "income" | "expense",
  amountRon: number,
  commissionRon: number
): number {
  const safeAmount = Math.max(0, amountRon);
  const safeCommission = Math.max(0, commissionRon);
  return type === "expense"
    ? round2(safeAmount + safeCommission)
    : round2(Math.max(0, safeAmount - safeCommission));
}

/**
 * Looks up the reference rate to RON for a currency code and optional date (`YYYY-MM-DD`).
 * Prefers historical BNR rates on or before `date`, falling back to current `fx_rates`.
 */
export async function getRateInfoForDate(
  db: DbClient,
  currency: string,
  date?: string
): Promise<RateLookupResult> {
  const code = currency.trim().toUpperCase() || "RON";
  if (code === "RON") {
    return { currency: "RON", rateToRon: 1, rateDate: null, source: "ron" };
  }

  const normalizedDate = date?.trim().slice(0, 10);
  if (normalizedDate && /^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
    const historyRow = await db.queryOne<{
      rate_to_ron: number;
      rate_date: string;
      source: string;
    }>(
      `SELECT rate_to_ron, rate_date, source
       FROM fx_rate_history
       WHERE currency = $1 AND rate_date <= $2
       ORDER BY rate_date DESC
       LIMIT 1`,
      [code, normalizedDate]
    );
    if (historyRow) {
      return {
        currency: code,
        rateToRon: Number(historyRow.rate_to_ron),
        rateDate: historyRow.rate_date,
        source: historyRow.source === "bnr" ? "bnr" : "manual",
      };
    }
  }

  const row = await db.queryOne<{
    rate_to_ron: number;
    rate_date: string | null;
    source: string | null;
  }>("SELECT rate_to_ron, rate_date, source FROM fx_rates WHERE currency = $1", [code]);

  if (row) {
    const src =
      row.source === "bnr" ? "bnr" : row.source === "seed" ? "seed" : "manual";
    return {
      currency: code,
      rateToRon: Number(row.rate_to_ron),
      rateDate: row.rate_date ?? null,
      source: src,
    };
  }

  return { currency: code, rateToRon: 1, rateDate: null, source: "manual" };
}

/** Looks up the reference rate to RON for a currency code (and optional date). */
export async function getRateToRon(
  db: DbClient,
  currency: string,
  date?: string
): Promise<number> {
  const info = await getRateInfoForDate(db, currency, date);
  return info.rateToRon;
}

/** Normalizes an amount in any supported currency to RON using provided, historical BNR, or stored FX rate. */
export async function normalizeToRon(
  db: DbClient,
  originalAmount: number,
  originalCurrency: string,
  explicitAmountRon?: number,
  explicitRate?: number,
  date?: string
): Promise<{
  amountRon: number;
  exchangeRate: number;
  exchangeRateSource: ExchangeRateSource;
  exchangeRateDate: string | null;
}> {
  const code = originalCurrency.trim().toUpperCase() || "RON";
  const safeOriginal = Math.abs(originalAmount);

  if (code === "RON") {
    const amountRon = round2(explicitAmountRon ?? safeOriginal);
    return {
      amountRon,
      exchangeRate: 1,
      exchangeRateSource: "ron",
      exchangeRateDate: null,
    };
  }

  if (explicitAmountRon !== undefined && explicitAmountRon > 0 && safeOriginal > 0) {
    return {
      amountRon: round2(explicitAmountRon),
      exchangeRate: round4(explicitAmountRon / safeOriginal),
      exchangeRateSource: "custom",
      exchangeRateDate: null,
    };
  }

  const refInfo = await getRateInfoForDate(db, code, date);

  if (explicitRate && explicitRate > 0) {
    const roundedRate = round6(explicitRate);
    const matchesBnr =
      refInfo.source === "bnr" && Math.abs(roundedRate - refInfo.rateToRon) < 1e-6;
    return {
      amountRon: round2(safeOriginal * roundedRate),
      exchangeRate: roundedRate,
      exchangeRateSource: matchesBnr ? "bnr" : "custom",
      exchangeRateDate: matchesBnr ? refInfo.rateDate : null,
    };
  }

  const rate = refInfo.rateToRon;
  return {
    amountRon: round2(safeOriginal * rate),
    exchangeRate: round6(rate),
    exchangeRateSource: refInfo.source === "bnr" ? "bnr" : "manual",
    exchangeRateDate: refInfo.rateDate,
  };
}
