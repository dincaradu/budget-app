import { isBenefitCardType, type DbClient } from "../db";
import { buildFxRateLookup, computeTotalRon, round2, type FxRateLookup } from "./currency";

export type WalletCoverageStatus = "covered" | "partial" | "none";

export interface WalletCurrencyHolding {
  currency: string;
  initial_balance: number;
  cash_income: number;
  cash_expenses: number;
  exchanges_in: number;
  exchanges_out: number;
  fees_ron: number;
  current_balance: number;
  fx_rate_to_ron: number;
  current_balance_ron: number;
  notes: string;
  updated_at: string | null;
}

export interface WalletSummary {
  totalBalanceRon: number;
  currencyCount: number;
  holdings: WalletCurrencyHolding[];
}

export interface TimelineRowInput {
  id: string;
  budget_id?: string | null;
  created_by_user_id?: string | null;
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
  total_ron: number;
  source: string;
  reconciliation_status: string;
  receipt_id: string | null;
  bank_entry_id: string | null;
  loan_id: string | null;
  loan_installment_id: string | null;
  loan_prepayment_id: string | null;
  recurring_expense_id: string | null;
  recurring_occurrence_id: string | null;
  personal_loan_id?: string | null;
  personal_loan_payment_id?: string | null;
  personal_loan_direction?: "lent" | "borrowed" | null;
  personal_loan_person?: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
  is_planned: number;
  is_unsettled?: number;
  billed_date?: string | null;
  loan_installment_status: string | null;
  loan_scheduled_due_date: string | null;
  loan_installment_number: number | null;
  can_be_postponed?: number | null;
  max_postpone_days?: number | null;
  recurring_occurrence_status: string | null;
  recurring_is_variable: number | null;
  recurring_expense_type: string | null;
  recurring_income_type: string | null;
  recurring_period_month: string | null;
  recurring_billed_date?: string | null;
  recurring_settled_date?: string | null;
  recurring_is_settled?: number | null;
  category_name?: string | null;
  category_color?: string | null;
  card_name?: string | null;
  card_type?: string | null;
  card_color?: string | null;
  card_last4?: string | null;
  receipt_item_count?: number;
  raw_fee_amount?: number;
}

export interface DynamicTimelineRow extends Omit<TimelineRowInput, "raw_fee_amount"> {
  balance_after_ron: number | null;
  card_balance_after_ron: number | null;
  wallet_coverage_status: WalletCoverageStatus | null;
  wallet_covered_amount: number | null;
  wallet_uncovered_amount: number | null;
  wallet_available_before: number | null;
  uncovered_ron: number | null;
}

export interface TimelineCardOpening {
  id: string;
  card_type: string;
  initial_balance_ron: number;
}

export interface TimelineBalanceEvent {
  id: string;
  date: string;
  created_at: string;
  liquid_delta_ron: number;
  card_deltas: Array<{ card_id: string; delta_ron: number }>;
}

/**
 * Aggregates live cash holdings per currency across opening balances,
 * cash transactions (`card_id IS NULL`), and currency exchanges.
 */
export async function getWalletSummary(
  db: DbClient,
  budgetId: string,
  providedFxLookup?: FxRateLookup
): Promise<WalletSummary> {
  const fxLookup = providedFxLookup ?? (await buildFxRateLookup(db));

  const [openingRows, cashTxRows, exchangesInRows, exchangesOutRows, exchangeFeeRow] =
    await Promise.all([
      db.queryAll<{
        currency: string;
        initial_balance: number;
        notes: string;
        updated_at: string;
      }>("SELECT currency, initial_balance, notes, updated_at FROM wallet_balances WHERE budget_id = $1", [
        budgetId,
      ]),
      db.queryAll<{
        currency: string;
        cash_income: number;
        cash_expenses: number;
      }>(
        `SELECT original_currency as currency,
                CAST(ROUND(CAST(SUM(CASE WHEN type = 'income' THEN (CASE WHEN original_currency = 'RON' THEN total_ron ELSE original_amount END) ELSE 0 END) AS NUMERIC), 2) AS DOUBLE PRECISION) as cash_income,
                CAST(ROUND(CAST(SUM(CASE WHEN type = 'expense' THEN (CASE WHEN original_currency = 'RON' THEN total_ron ELSE original_amount END) ELSE 0 END) AS NUMERIC), 2) AS DOUBLE PRECISION) as cash_expenses
         FROM transactions
         WHERE budget_id = $1 AND card_id IS NULL AND is_unsettled = 0
         GROUP BY original_currency`,
        [budgetId]
      ),
      db.queryAll<{
        currency: string;
        exchanges_in: number;
      }>(
        `SELECT to_currency as currency,
                CAST(ROUND(CAST(SUM(to_amount) AS NUMERIC), 2) AS DOUBLE PRECISION) as exchanges_in
         FROM currency_exchanges
         WHERE budget_id = $1 AND to_source_type = 'wallet'
         GROUP BY to_currency`,
        [budgetId]
      ),
      db.queryAll<{
        currency: string;
        exchanges_out: number;
      }>(
        `SELECT from_currency as currency,
                CAST(ROUND(CAST(SUM(from_amount) AS NUMERIC), 2) AS DOUBLE PRECISION) as exchanges_out
         FROM currency_exchanges
         WHERE budget_id = $1 AND from_source_type = 'wallet'
         GROUP BY from_currency`,
        [budgetId]
      ),
      db.queryOne<{ fees_ron: number }>(
        `SELECT COALESCE(CAST(ROUND(CAST(SUM(fee_ron) AS NUMERIC), 2) AS DOUBLE PRECISION), 0) as fees_ron
         FROM currency_exchanges
         WHERE budget_id = $1 AND from_source_type = 'wallet'`,
        [budgetId]
      ),
    ]);

  const currencies = new Set<string>();
  const openingMap = new Map<
    string,
    { initial_balance: number; notes: string; updated_at: string }
  >();
  for (const r of openingRows) {
    const code = r.currency.trim().toUpperCase() || "RON";
    currencies.add(code);
    openingMap.set(code, {
      initial_balance: Number(r.initial_balance) || 0,
      notes: r.notes ?? "",
      updated_at: r.updated_at,
    });
  }

  const txMap = new Map<string, { cash_income: number; cash_expenses: number }>();
  for (const r of cashTxRows) {
    const code = r.currency.trim().toUpperCase() || "RON";
    currencies.add(code);
    txMap.set(code, {
      cash_income: Number(r.cash_income) || 0,
      cash_expenses: Number(r.cash_expenses) || 0,
    });
  }

  const inMap = new Map<string, number>();
  for (const r of exchangesInRows) {
    const code = r.currency.trim().toUpperCase() || "RON";
    currencies.add(code);
    inMap.set(code, Number(r.exchanges_in) || 0);
  }

  const outMap = new Map<string, number>();
  for (const r of exchangesOutRows) {
    const code = r.currency.trim().toUpperCase() || "RON";
    currencies.add(code);
    outMap.set(code, Number(r.exchanges_out) || 0);
  }

  const walletFeesRon = Number(exchangeFeeRow?.fees_ron) || 0;
  if (walletFeesRon > 0) {
    currencies.add("RON");
  }

  const holdings: WalletCurrencyHolding[] = [];
  for (const currency of currencies) {
    const opening = openingMap.get(currency);
    const tx = txMap.get(currency);
    const initialBalance = round2(opening?.initial_balance ?? 0);
    const cashIncome = round2(tx?.cash_income ?? 0);
    const cashExpenses = round2(tx?.cash_expenses ?? 0);
    const exchangesIn = round2(inMap.get(currency) ?? 0);
    const exchangesOut = round2(outMap.get(currency) ?? 0);
    const feesRon = currency === "RON" ? round2(walletFeesRon) : 0;

    const currentBalance = round2(
      initialBalance + cashIncome - cashExpenses + exchangesIn - exchangesOut - feesRon
    );
    const fxRateToRon = fxLookup.lookupForDate(currency).rateToRon;
    const currentBalanceRon = round2(currentBalance * fxRateToRon);

    holdings.push({
      currency,
      initial_balance: initialBalance,
      cash_income: cashIncome,
      cash_expenses: cashExpenses,
      exchanges_in: exchangesIn,
      exchanges_out: exchangesOut,
      fees_ron: feesRon,
      current_balance: currentBalance,
      fx_rate_to_ron: fxRateToRon,
      current_balance_ron: currentBalanceRon,
      notes: opening?.notes ?? "",
      updated_at: opening?.updated_at ?? null,
    });
  }

  holdings.sort((a, b) => {
    if (a.currency === "RON" && b.currency !== "RON") return -1;
    if (b.currency === "RON" && a.currency !== "RON") return 1;
    const absDiff = Math.abs(b.current_balance_ron) - Math.abs(a.current_balance_ron);
    if (Math.abs(absDiff) > 0.001) return absDiff;
    return a.currency.localeCompare(b.currency);
  });

  const totalBalanceRon = round2(
    holdings.reduce((sum, h) => sum + h.current_balance_ron, 0)
  );

  return {
    totalBalanceRon,
    currencyCount: holdings.length,
    holdings,
  };
}

/**
 * Dynamically recalculates simulated/planned timeline entries at show time:
 * - Resolves closest FX rate to each planned entry's date
 * - Checks live Cash Wallet holdings sequentially for foreign-currency wallet payments
 * - Seeds running balances from liquid cards and Cash Wallet opening balances
 * - Applies chronological card transfers and currency exchanges between transactions
 * - Computes running `balance_after_ron` and per-card `card_balance_after_ron`
 */
export function applyDynamicSimulationToTimeline(
  rows: TimelineRowInput[],
  walletSummary: WalletSummary,
  fxLookup: FxRateLookup,
  cards: TimelineCardOpening[] = [],
  balanceEvents: TimelineBalanceEvent[] = []
): DynamicTimelineRow[] {
  type TimelineItem =
    | { kind: "row"; date: string; created_at: string; id: string; row: TimelineRowInput }
    | { kind: "event"; date: string; created_at: string; id: string; event: TimelineBalanceEvent };

  const timelineItems: TimelineItem[] = [
    ...rows.map((row) => ({
      kind: "row" as const,
      date: row.date,
      created_at: row.created_at,
      id: row.id,
      row,
    })),
    ...balanceEvents.map((event) => ({
      kind: "event" as const,
      date: event.date,
      created_at: event.created_at,
      id: event.id,
      event,
    })),
  ].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });

  const remainingWallet = new Map<string, number>();
  for (const h of walletSummary.holdings) {
    remainingWallet.set(h.currency, Math.max(0, round2(h.current_balance)));
  }

  const cardBalance = new Map<string, number>();
  let initialLiquidCardsRon = 0;
  for (const c of cards) {
    const opening = round2(Number(c.initial_balance_ron) || 0);
    cardBalance.set(c.id, opening);
    if (!isBenefitCardType(c.card_type)) {
      initialLiquidCardsRon = round2(initialLiquidCardsRon + opening);
    }
  }

  let initialWalletRon = 0;
  for (const h of walletSummary.holdings) {
    initialWalletRon = round2(
      initialWalletRon + round2((Number(h.initial_balance) || 0) * (Number(h.fx_rate_to_ron) || 1))
    );
  }

  let runningBalanceRon = round2(initialLiquidCardsRon + initialWalletRon);
  const result: DynamicTimelineRow[] = [];

  function applyRunningDelta(cardId: string | null, isBenefitCard: boolean, signedRon: number) {
    let balanceAfterRon: number | null = null;
    let cardBalanceAfterRon: number | null = null;

    if (isBenefitCard) {
      if (cardId) {
        const next = round2((cardBalance.get(cardId) ?? 0) + signedRon);
        cardBalance.set(cardId, next);
        cardBalanceAfterRon = next;
      }
      return { balanceAfterRon, cardBalanceAfterRon };
    }

    runningBalanceRon = round2(runningBalanceRon + signedRon);
    balanceAfterRon = runningBalanceRon;
    if (cardId) {
      const next = round2((cardBalance.get(cardId) ?? 0) + signedRon);
      cardBalance.set(cardId, next);
      cardBalanceAfterRon = next;
    }
    return { balanceAfterRon, cardBalanceAfterRon };
  }

  for (const item of timelineItems) {
    if (item.kind === "event") {
      runningBalanceRon = round2(runningBalanceRon + item.event.liquid_delta_ron);
      for (const delta of item.event.card_deltas) {
        cardBalance.set(
          delta.card_id,
          round2((cardBalance.get(delta.card_id) ?? 0) + delta.delta_ron)
        );
      }
      continue;
    }

    const input = item.row;
    const { raw_fee_amount, ...base } = input;
    const isPlanned = Boolean(base.is_planned);
    const isUnsettled = Boolean(base.is_unsettled);
    const isBenefitCard = isBenefitCardType(base.card_type);

    if (isUnsettled) {
      const currency = (base.original_currency || "RON").trim().toUpperCase() || "RON";
      const originalAmount = round2(Number(base.original_amount) || 0);
      const commissionRon = round2(Number(base.commission_ron) || 0);
      const preserveCustomRate =
        base.exchange_rate_source === "custom" &&
        Number(base.exchange_rate) > 0 &&
        Number(base.amount_ron) > 0;
      const rateInfo = preserveCustomRate ? null : fxLookup.lookupForDate(currency, base.date);
      const exchangeRate = preserveCustomRate
        ? Number(base.exchange_rate)
        : rateInfo!.rateToRon;
      const exchangeRateSource = preserveCustomRate
        ? base.exchange_rate_source
        : rateInfo!.source;
      const exchangeRateDate = preserveCustomRate
        ? (base.exchange_rate_date ?? null)
        : rateInfo!.rateDate;
      const amountRon = preserveCustomRate
        ? round2(Number(base.amount_ron))
        : round2(originalAmount * exchangeRate);
      const totalRon = computeTotalRon(base.type, amountRon, commissionRon);

      result.push({
        ...base,
        original_currency: currency,
        original_amount: originalAmount,
        amount_ron: amountRon,
        exchange_rate: exchangeRate,
        exchange_rate_source: exchangeRateSource,
        exchange_rate_date: exchangeRateDate,
        commission_ron: commissionRon,
        total_ron: totalRon,
        balance_after_ron: null,
        card_balance_after_ron: null,
        wallet_coverage_status: null,
        wallet_covered_amount: null,
        wallet_uncovered_amount: null,
        wallet_available_before: null,
        uncovered_ron: null,
      });
      continue;
    }

    if (!isPlanned) {
      const signed = base.type === "income" ? Number(base.total_ron) : -Number(base.total_ron);
      const { balanceAfterRon, cardBalanceAfterRon } = applyRunningDelta(
        base.card_id,
        isBenefitCard,
        signed
      );

      result.push({
        ...base,
        balance_after_ron: balanceAfterRon,
        card_balance_after_ron: cardBalanceAfterRon,
        wallet_coverage_status: null,
        wallet_covered_amount: null,
        wallet_uncovered_amount: null,
        wallet_available_before: null,
        uncovered_ron: null,
      });
      continue;
    }

    const currency = (base.original_currency || "RON").trim().toUpperCase() || "RON";
    const rateInfo = fxLookup.lookupForDate(currency, base.date);
    const feeOriginal = Number(raw_fee_amount) || 0;
    const originalAmount = round2(Number(base.original_amount) || 0);

    const amountRon = round2(originalAmount * rateInfo.rateToRon);
    const commissionRon = round2(feeOriginal * rateInfo.rateToRon);
    const totalRon = computeTotalRon(base.type, amountRon, commissionRon);

    let walletCoverageStatus: WalletCoverageStatus | null = null;
    let walletCoveredAmount: number | null = null;
    let walletUncoveredAmount: number | null = null;
    let walletAvailableBefore: number | null = null;
    let uncoveredRon: number | null = null;

    if (currency !== "RON" && base.card_id === null) {
      if (base.type === "income") {
        const available = Math.max(0, round2(remainingWallet.get(currency) ?? 0));
        remainingWallet.set(currency, round2(available + Math.max(0, originalAmount)));
      } else if (base.type === "expense") {
        const available = Math.max(0, round2(remainingWallet.get(currency) ?? 0));
        const needed = round2(originalAmount + feeOriginal);
        const covered = round2(Math.min(available, needed));
        const uncovered = round2(Math.max(0, needed - covered));
        remainingWallet.set(currency, round2(available - covered));

        walletCoverageStatus =
          uncovered <= 0.001 ? "covered" : covered > 0.001 ? "partial" : "none";
        walletAvailableBefore = available;
        walletCoveredAmount = covered;
        walletUncoveredAmount = uncovered;
        uncoveredRon = round2(uncovered * rateInfo.rateToRon);
      }
    }

    const signed = base.type === "income" ? totalRon : -totalRon;
    const { balanceAfterRon, cardBalanceAfterRon } = applyRunningDelta(
      base.card_id,
      isBenefitCard,
      signed
    );

    result.push({
      ...base,
      original_currency: currency,
      original_amount: originalAmount,
      amount_ron: amountRon,
      exchange_rate: rateInfo.rateToRon,
      exchange_rate_source: rateInfo.source,
      exchange_rate_date: rateInfo.rateDate,
      commission_ron: commissionRon,
      total_ron: totalRon,
      balance_after_ron: balanceAfterRon,
      card_balance_after_ron: cardBalanceAfterRon,
      wallet_coverage_status: walletCoverageStatus,
      wallet_covered_amount: walletCoveredAmount,
      wallet_uncovered_amount: walletUncoveredAmount,
      wallet_available_before: walletAvailableBefore,
      uncovered_ron: uncoveredRon,
    });
  }

  return result;
}
