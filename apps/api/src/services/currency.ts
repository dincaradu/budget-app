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

export interface FxRateLookup {
  lookupForDate(currency: string, date?: string): RateLookupResult;
}

/**
 * Looks up the reference rate to RON for a currency code and optional date (`YYYY-MM-DD`).
 * Prefers historical BNR rates on or before `date`, then closest future BNR rate after `date`,
 * falling back to current `fx_rates`.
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

    const futureHistoryRow = await db.queryOne<{
      rate_to_ron: number;
      rate_date: string;
      source: string;
    }>(
      `SELECT rate_to_ron, rate_date, source
       FROM fx_rate_history
       WHERE currency = $1 AND rate_date > $2
       ORDER BY rate_date ASC
       LIMIT 1`,
      [code, normalizedDate]
    );
    if (futureHistoryRow) {
      return {
        currency: code,
        rateToRon: Number(futureHistoryRow.rate_to_ron),
        rateDate: futureHistoryRow.rate_date,
        source: futureHistoryRow.source === "bnr" ? "bnr" : "manual",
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

/**
 * Loads `fx_rates` and `fx_rate_history` into memory once for fast synchronous
 * closest-date lookups across timelines and reports.
 */
export async function buildFxRateLookup(db: DbClient): Promise<FxRateLookup> {
  const [rateRows, historyRows] = await Promise.all([
    db.queryAll<{
      currency: string;
      rate_to_ron: number;
      rate_date: string | null;
      source: string | null;
    }>("SELECT currency, rate_to_ron, rate_date, source FROM fx_rates"),
    db.queryAll<{
      currency: string;
      rate_date: string;
      rate_to_ron: number;
      source: string;
    }>(
      "SELECT currency, rate_date, rate_to_ron, source FROM fx_rate_history ORDER BY currency ASC, rate_date ASC"
    ),
  ]);

  const currentMap = new Map<
    string,
    { rateToRon: number; rateDate: string | null; source: "bnr" | "manual" | "seed" }
  >();
  for (const r of rateRows) {
    const code = r.currency.trim().toUpperCase();
    const src = r.source === "bnr" ? "bnr" : r.source === "seed" ? "seed" : "manual";
    currentMap.set(code, {
      rateToRon: Number(r.rate_to_ron),
      rateDate: r.rate_date ?? null,
      source: src,
    });
  }

  const historyByCurrency = new Map<
    string,
    Array<{ rateDate: string; rateToRon: number; source: "bnr" | "manual" }>
  >();
  for (const h of historyRows) {
    const code = h.currency.trim().toUpperCase();
    let list = historyByCurrency.get(code);
    if (!list) {
      list = [];
      historyByCurrency.set(code, list);
    }
    list.push({
      rateDate: h.rate_date,
      rateToRon: Number(h.rate_to_ron),
      source: h.source === "bnr" ? "bnr" : "manual",
    });
  }

  return {
    lookupForDate(currency: string, date?: string): RateLookupResult {
      const code = currency.trim().toUpperCase() || "RON";
      if (code === "RON") {
        return { currency: "RON", rateToRon: 1, rateDate: null, source: "ron" };
      }

      const normalizedDate = date?.trim().slice(0, 10);
      const history = historyByCurrency.get(code);
      if (history && history.length > 0 && normalizedDate && /^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
        // Binary search for latest entry with rateDate <= normalizedDate
        let lo = 0;
        let hi = history.length - 1;
        let bestBeforeIdx = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (history[mid].rateDate <= normalizedDate) {
            bestBeforeIdx = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        if (bestBeforeIdx >= 0) {
          const hit = history[bestBeforeIdx];
          return {
            currency: code,
            rateToRon: hit.rateToRon,
            rateDate: hit.rateDate,
            source: hit.source,
          };
        }
        // Fallback to earliest historical rate after normalizedDate
        const firstAfter = history[0];
        return {
          currency: code,
          rateToRon: firstAfter.rateToRon,
          rateDate: firstAfter.rateDate,
          source: firstAfter.source,
        };
      }

      const cur = currentMap.get(code);
      if (cur) {
        return {
          currency: code,
          rateToRon: cur.rateToRon,
          rateDate: cur.rateDate,
          source: cur.source,
        };
      }

      return { currency: code, rateToRon: 1, rateDate: null, source: "manual" };
    },
  };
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
