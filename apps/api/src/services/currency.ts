import type { Database } from "bun:sqlite";

/** Rounds a numeric amount to 2 decimal places. */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Rounds an FX rate to 4 decimal places. */
export function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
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

/** Looks up the reference rate to RON for a currency code. */
export function getRateToRon(db: Database, currency: string): number {
  const code = currency.trim().toUpperCase() || "RON";
  if (code === "RON") return 1;
  const row = db
    .query<{ rate_to_ron: number }, [string]>(
      "SELECT rate_to_ron FROM fx_rates WHERE currency = ?"
    )
    .get(code);
  return row ? row.rate_to_ron : 1;
}

/** Normalizes an amount in any supported currency to RON using provided or stored FX rate. */
export function normalizeToRon(
  db: Database,
  originalAmount: number,
  originalCurrency: string,
  explicitAmountRon?: number,
  explicitRate?: number
): { amountRon: number; exchangeRate: number } {
  const code = originalCurrency.trim().toUpperCase() || "RON";
  const safeOriginal = Math.abs(originalAmount);

  if (code === "RON") {
    const amountRon = round2(explicitAmountRon ?? safeOriginal);
    return { amountRon, exchangeRate: 1 };
  }

  if (explicitAmountRon !== undefined && explicitAmountRon > 0 && safeOriginal > 0) {
    return {
      amountRon: round2(explicitAmountRon),
      exchangeRate: round4(explicitAmountRon / safeOriginal),
    };
  }

  const rate = explicitRate && explicitRate > 0 ? explicitRate : getRateToRon(db, code);
  return {
    amountRon: round2(safeOriginal * rate),
    exchangeRate: round4(rate),
  };
}
