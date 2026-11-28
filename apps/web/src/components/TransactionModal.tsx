import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Plus, RotateCcw, X } from "lucide-react";
import {
  api,
  formatRon,
  type CreateTransactionPayload,
  type UpdateTransactionPayload,
} from "../api";
import {
  formatCardType,
  type Card,
  type Category,
  type FxRate,
  type FxRateLookupResult,
  type Transaction,
} from "../types";

const BASE_CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF", "BGN"];

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function round6(v: number): number {
  return Math.round((v + Number.EPSILON) * 1000000) / 1000000;
}

function formatRateInput(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "1";
  return String(round6(rate));
}

function getDefaultDateForMonth(month?: string): string {
  const today = new Date();
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [yearStr, monthStr] = month.split("-");
    const year = Number(yearStr);
    const m = Number(monthStr);
    if (m >= 1 && m <= 12) {
      const maxDay = new Date(year, m, 0).getDate();
      const day = Math.min(today.getDate(), maxDay);
      return `${yearStr}-${monthStr}-${String(day).padStart(2, "0")}`;
    }
  }
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, "0");
  const d = String(today.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getDefaultCategoryId(categories: Category[], txType: "expense" | "income"): string {
  const matching = categories.filter((c) => c.type === txType);
  const preferredId = txType === "income" ? "cat_salary" : "cat_groceries";
  const preferred = matching.find((c) => c.id === preferredId);
  return preferred?.id ?? matching[0]?.id ?? "";
}

/** Modal dialog for adding a new or editing an existing income or expense transaction. */
export function TransactionModal({
  transaction,
  defaultMonth,
  categories,
  cards,
  fxRates,
  onClose,
  onSaved,
}: {
  transaction?: Transaction;
  defaultMonth?: string;
  categories: Category[];
  cards: Card[];
  fxRates: FxRate[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = Boolean(transaction);

  const [type, setType] = useState<"expense" | "income">(transaction?.type ?? "expense");
  const [date, setDate] = useState(
    () => transaction?.date ?? getDefaultDateForMonth(defaultMonth)
  );
  const [description, setDescription] = useState(transaction?.description ?? "");
  const [merchant, setMerchant] = useState(transaction?.merchant ?? "");
  const [categoryId, setCategoryId] = useState(() =>
    transaction ? (transaction.category_id ?? "") : getDefaultCategoryId(categories, "expense")
  );
  const [cardId, setCardId] = useState(transaction?.card_id ?? "");
  const [originalAmount, setOriginalAmount] = useState(
    transaction ? String(transaction.original_amount) : ""
  );
  const [originalCurrency, setOriginalCurrency] = useState(
    transaction?.original_currency || "RON"
  );
  const [exchangeRate, setExchangeRate] = useState(
    transaction ? String(transaction.exchange_rate || 1) : "1"
  );
  const [amountRonInput, setAmountRonInput] = useState(
    transaction && transaction.original_currency !== "RON"
      ? String(transaction.amount_ron)
      : ""
  );
  const [isCustomRate, setIsCustomRate] = useState(() =>
    Boolean(
      transaction &&
        transaction.original_currency !== "RON" &&
        (transaction.exchange_rate_source === "custom" ||
          transaction.exchange_rate_source === "bank")
    )
  );
  const [rateEditMode, setRateEditMode] = useState<"rate" | "amountRon">("rate");
  const [bnrLookup, setBnrLookup] = useState<FxRateLookupResult | null>(null);
  const [loadingRate, setLoadingRate] = useState(false);

  const [commissionRon, setCommissionRon] = useState(
    transaction ? String(transaction.commission_ron ?? 0) : "0"
  );
  const [notes, setNotes] = useState(transaction?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, saving]);

  const rateMap = useMemo(
    () => Object.fromEntries(fxRates.map((r) => [r.currency, r.rate_to_ron])),
    [fxRates]
  );

  const currencies = useMemo(() => {
    const set = new Set<string>([
      ...BASE_CURRENCIES,
      ...fxRates.map((r) => r.currency),
      ...(transaction?.original_currency ? [transaction.original_currency] : []),
    ]);
    return Array.from(set);
  }, [fxRates, transaction?.original_currency]);

  useEffect(() => {
    if (originalCurrency === "RON") {
      setBnrLookup(null);
      setLoadingRate(false);
      return;
    }

    let cancelled = false;
    setLoadingRate(true);

    api
      .lookupFxRate(originalCurrency, date)
      .then((lookup) => {
        if (cancelled) return;
        setBnrLookup(lookup);
        if (!isCustomRate) {
          const isInitialUntouchedEdit =
            Boolean(transaction) &&
            originalCurrency === transaction?.original_currency &&
            date === transaction?.date;
          if (!isInitialUntouchedEdit) {
            const nextRateStr = formatRateInput(lookup.rateToRon);
            setExchangeRate(nextRateStr);
            const orig = Number(originalAmount);
            if (orig > 0) {
              setAmountRonInput(round2(orig * lookup.rateToRon).toFixed(2));
            }
          }
        }
      })
      .catch(() => {
        if (!cancelled) setBnrLookup(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingRate(false);
      });

    return () => {
      cancelled = true;
    };
  }, [originalCurrency, date, isCustomRate]);

  const filteredCategories = categories.filter((c) => c.type === type);

  function handleTypeChange(nextType: "expense" | "income") {
    setType(nextType);
    const matchingCategories = categories.filter((c) => c.type === nextType);
    if (categoryId && !matchingCategories.some((c) => c.id === categoryId)) {
      setCategoryId(getDefaultCategoryId(categories, nextType));
    }
  }

  function handleCurrencyChange(nextCur: string) {
    setOriginalCurrency(nextCur);
    setRateEditMode("rate");
    if (nextCur === "RON") {
      setExchangeRate("1");
      setAmountRonInput("");
      setIsCustomRate(false);
    } else if (transaction && nextCur === transaction.original_currency && date === transaction.date) {
      const rate = transaction.exchange_rate || rateMap[nextCur] || 1;
      setExchangeRate(String(rate));
      const orig = Number(originalAmount) || 0;
      setAmountRonInput(orig > 0 ? round2(orig * rate).toFixed(2) : "");
      setIsCustomRate(
        transaction.exchange_rate_source === "custom" ||
          transaction.exchange_rate_source === "bank"
      );
    } else {
      const fallbackRate = rateMap[nextCur] ?? 1;
      setExchangeRate(String(fallbackRate));
      const orig = Number(originalAmount) || 0;
      setAmountRonInput(orig > 0 ? round2(orig * fallbackRate).toFixed(2) : "");
      setIsCustomRate(false);
    }
  }

  function handleOriginalAmountChange(val: string) {
    setOriginalAmount(val);
    const orig = Number(val);
    if (originalCurrency === "RON") return;

    if (rateEditMode === "amountRon") {
      const ron = Number(amountRonInput);
      if (orig > 0 && ron > 0) {
        setExchangeRate(formatRateInput(ron / orig));
      }
    } else {
      const rate = Number(exchangeRate);
      if (orig > 0 && rate > 0) {
        setAmountRonInput(round2(orig * rate).toFixed(2));
      } else {
        setAmountRonInput("");
      }
    }
  }

  function handleExchangeRateChange(val: string) {
    setExchangeRate(val);
    setRateEditMode("rate");
    setIsCustomRate(true);
    const rate = Number(val);
    const orig = Number(originalAmount);
    if (orig > 0 && rate > 0) {
      setAmountRonInput(round2(orig * rate).toFixed(2));
    }
  }

  function handleAmountRonChange(val: string) {
    setAmountRonInput(val);
    setRateEditMode("amountRon");
    setIsCustomRate(true);
    const ron = Number(val);
    const orig = Number(originalAmount);
    if (orig > 0 && ron > 0) {
      setExchangeRate(formatRateInput(ron / orig));
    }
  }

  function handleResetToBnrRate() {
    if (!bnrLookup || bnrLookup.rateToRon <= 0) return;
    setIsCustomRate(false);
    setRateEditMode("rate");
    setExchangeRate(formatRateInput(bnrLookup.rateToRon));
    const orig = Number(originalAmount);
    if (orig > 0) {
      setAmountRonInput(round2(orig * bnrLookup.rateToRon).toFixed(2));
    }
  }

  const parsedOrig = Number(originalAmount) || 0;
  const parsedRate = originalCurrency === "RON" ? 1 : Number(exchangeRate) || 0;
  const parsedAmountRon = Number(amountRonInput) || 0;
  const parsedComm = Number(commissionRon) || 0;

  const estimatedRon =
    originalCurrency === "RON"
      ? round2(parsedOrig)
      : rateEditMode === "amountRon" && parsedAmountRon > 0
        ? round2(parsedAmountRon)
        : round2(parsedOrig * parsedRate);
  const estimatedTotal =
    type === "expense"
      ? round2(estimatedRon + parsedComm)
      : round2(Math.max(0, estimatedRon - parsedComm));

  const rateDiffPct =
    bnrLookup && bnrLookup.rateToRon > 0 && parsedRate > 0
      ? ((parsedRate - bnrLookup.rateToRon) / bnrLookup.rateToRon) * 100
      : null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!description.trim()) {
      setError("Description cannot be empty.");
      return;
    }
    if (!date || date.length < 8) {
      setError("Please select a valid date.");
      return;
    }
    if (!Number.isFinite(parsedOrig) || parsedOrig <= 0) {
      setError("Amount must be greater than 0.");
      return;
    }
    if (!Number.isFinite(parsedComm) || parsedComm < 0) {
      setError("Commission cannot be negative.");
      return;
    }
    if (originalCurrency !== "RON" && (!Number.isFinite(parsedRate) || parsedRate <= 0)) {
      setError("Exchange rate must be greater than 0.");
      return;
    }

    setSaving(true);
    try {
      if (transaction) {
        const payload: UpdateTransactionPayload = {
          type,
          date,
          description: description.trim(),
          merchant: merchant.trim(),
          categoryId: categoryId || null,
          cardId: cardId || null,
          originalAmount: parsedOrig,
          originalCurrency,
          commissionRon: parsedComm,
          notes: notes.trim(),
        };

        if (originalCurrency !== "RON") {
          const rateOrRonChanged =
            originalCurrency !== transaction.original_currency ||
            parsedOrig !== transaction.original_amount ||
            parsedRate !== transaction.exchange_rate ||
            date !== transaction.date ||
            (rateEditMode === "amountRon" && parsedAmountRon !== transaction.amount_ron);

          if (rateOrRonChanged) {
            if (isCustomRate && rateEditMode === "amountRon" && parsedAmountRon > 0) {
              payload.amountRon = round2(parsedAmountRon);
            } else {
              payload.exchangeRate = parsedRate;
            }
          }
        }

        await api.updateTransaction(transaction.id, payload);
      } else {
        const payload: CreateTransactionPayload = {
          type,
          date,
          description: description.trim(),
          merchant: merchant.trim(),
          categoryId: categoryId || null,
          cardId: cardId || null,
          originalAmount: parsedOrig,
          originalCurrency,
          commissionRon: parsedComm,
          notes: notes.trim(),
        };

        if (originalCurrency !== "RON") {
          if (isCustomRate && rateEditMode === "amountRon" && parsedAmountRon > 0) {
            payload.amountRon = round2(parsedAmountRon);
          } else {
            payload.exchangeRate = parsedRate;
          }
        }

        await api.createTransaction(payload);
      }
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isEdit
            ? "Failed to update transaction"
            : "Failed to add transaction"
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tx-modal-title"
        className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 id="tx-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isEdit ? "Edit Transaction" : "Add Income or Expense"}
            </h3>
            <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => handleTypeChange("expense")}
                className={`rounded-md px-3 py-1 transition ${
                  type === "expense"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                Expense
              </button>
              <button
                type="button"
                onClick={() => handleTypeChange("income")}
                className={`rounded-md px-3 py-1 transition ${
                  type === "income"
                    ? "bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-400 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                Income
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close"
            className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {transaction?.reconciliation_status === "matched" && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              This transaction is linked to a matched bank entry. Saving edits keeps the link; unmatch from Bank Matching if needed.
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Category</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              >
                <option value="">Uncategorized</option>
                {filteredCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Description</label>
              <input
                type="text"
                placeholder={type === "income" ? "Monthly salary, freelance..." : "Dinner, hotel, groceries..."}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Merchant</label>
              <input
                type="text"
                placeholder="Optional"
                value={merchant}
                onChange={(e) => setMerchant(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Card</label>
              <select
                value={cardId}
                onChange={(e) => setCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              >
                <option value="">Cash Wallet</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatCardType(c.card_type)}
                    {c.last4 ? ` ••${c.last4}` : ""})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Amount</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                placeholder="0.00"
                value={originalAmount}
                onChange={(e) => handleOriginalAmountChange(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Currency</label>
              <select
                value={originalCurrency}
                onChange={(e) => handleCurrencyChange(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              >
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            {originalCurrency !== "RON" && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Exchange Rate (RON/{originalCurrency})
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.000001"
                    value={exchangeRate}
                    onChange={(e) => handleExchangeRateChange(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Converted Amount (RON)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder={estimatedRon > 0 ? estimatedRon.toFixed(2) : "0.00"}
                    value={amountRonInput}
                    onChange={(e) => handleAmountRonChange(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2">
                  <div className="text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-2">
                    {loadingRate ? (
                      <span>Looking up BNR rate for {date}...</span>
                    ) : bnrLookup ? (
                      <>
                        <span>
                          {bnrLookup.source === "bnr" ? "BNR" : "Ref"}
                          {bnrLookup.rateDate ? ` (${bnrLookup.rateDate})` : ""}:{" "}
                          <strong className="font-mono text-slate-900 dark:text-slate-100">
                            {bnrLookup.rateToRon}
                          </strong>{" "}
                          RON/{originalCurrency}
                        </span>
                        {isCustomRate && rateDiffPct !== null && Math.abs(rateDiffPct) >= 0.005 ? (
                          <span
                            className={`rounded px-1.5 py-0.5 font-semibold ${
                              rateDiffPct > 0
                                ? "bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300"
                                : "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300"
                            }`}
                          >
                            Custom ({rateDiffPct > 0 ? "+" : ""}
                            {rateDiffPct.toFixed(2)}% vs {bnrLookup.source === "bnr" ? "BNR" : "ref"})
                          </span>
                        ) : (
                          <span className="rounded bg-emerald-100 dark:bg-emerald-950/60 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                            {bnrLookup.source === "bnr" ? "Auto BNR" : "Reference"}
                          </span>
                        )}
                      </>
                    ) : (
                      <span>Using stored rate for {originalCurrency}</span>
                    )}
                  </div>

                  {isCustomRate && bnrLookup && bnrLookup.rateToRon > 0 && (
                    <button
                      type="button"
                      onClick={handleResetToBnrRate}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Use {bnrLookup.source === "bnr" ? "BNR" : "ref"} rate
                    </button>
                  )}
                </div>
              </>
            )}

            <div className={originalCurrency === "RON" ? "sm:col-span-2" : "sm:col-span-2"}>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Commission (RON)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={commissionRon}
                onChange={(e) => setCommissionRon(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Notes</label>
              <textarea
                rows={2}
                placeholder="Optional notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-lg px-3 py-2 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
            <span>
              Rate: <span className="font-semibold text-slate-900 dark:text-slate-100">{parsedRate}</span> RON/{originalCurrency}
            </span>
            <span>
              Estimated Total:{" "}
              <span className="font-semibold text-slate-900 dark:text-slate-100">{formatRon(estimatedTotal)}</span>
            </span>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {!isEdit && <Plus className="h-3.5 w-3.5" />}
              {saving
                ? "Saving..."
                : isEdit
                  ? "Save Changes"
                  : `Add ${type === "income" ? "Income" : "Expense"}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
