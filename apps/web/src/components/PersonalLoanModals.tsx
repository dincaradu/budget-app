import { useEffect, useMemo, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Lock, RotateCcw, Trash2, X } from "lucide-react";
import { api, formatCurrency, formatRon } from "../api";
import {
  formatCardType,
  type Card,
  type Category,
  type FxRate,
  type FxRateLookupResult,
  type PersonalLoan,
  type PersonalLoanDetail,
  type PersonalLoanDirection,
} from "../types";

const BASE_CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF", "BGN"];
const LOAN_COLORS = [
  "#10b981",
  "#f43f5e",
  "#6366f1",
  "#0ea5e9",
  "#f59e0b",
  "#8b5cf6",
  "#14b8a6",
  "#ec4899",
];

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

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

function getDefaultPersonalLoanCategoryId(
  categories: Category[],
  txType: "income" | "expense"
): string {
  const matching = categories.filter((c) => c.type === txType);
  if (txType === "expense") {
    const preferred =
      matching.find((c) => c.id === "cat_loans" || c.slug === "cat_loans") ??
      matching.find((c) => c.id === "cat_other" || c.slug === "cat_other");
    return preferred?.id ?? matching[0]?.id ?? "";
  }
  const preferred = matching.find(
    (c) => c.id === "cat_other_income" || c.slug === "cat_other_income"
  );
  return preferred?.id ?? matching[0]?.id ?? "";
}

/** Modal for creating or editing a personal lent/borrowed loan (IOU). */
export function PersonalLoanFormModal({
  loan,
  initialDirection = "lent",
  existingPeople,
  cards,
  categories,
  fxRates,
  onClose,
  onSaved,
}: {
  loan?: PersonalLoan;
  initialDirection?: PersonalLoanDirection;
  existingPeople: string[];
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  onClose: () => void;
  onSaved: (detail: PersonalLoanDetail) => void;
}) {
  const isEdit = Boolean(loan);
  const [direction, setDirection] = useState<PersonalLoanDirection>(
    loan?.direction ?? initialDirection
  );
  const [personName, setPersonName] = useState(loan?.person_name ?? "");
  const [title, setTitle] = useState(loan?.title ?? "");
  const [principal, setPrincipal] = useState(loan ? String(loan.principal) : "");
  const [currency, setCurrency] = useState(loan?.currency ?? "RON");
  const [loanDate, setLoanDate] = useState(loan?.loan_date ?? todayIso());
  const [dueDate, setDueDate] = useState(loan?.due_date ?? "");
  const [defaultCardId, setDefaultCardId] = useState(loan?.default_card_id ?? "");
  const initialTxType = direction === "lent" ? "expense" : "income";
  const [defaultCategoryId, setDefaultCategoryId] = useState(() =>
    loan
      ? (loan.default_category_id ?? "")
      : getDefaultPersonalLoanCategoryId(categories, initialTxType)
  );
  const [commissionRon, setCommissionRon] = useState("0");
  const [recordInitialTransaction, setRecordInitialTransaction] = useState(true);
  const [color, setColor] = useState(
    loan?.color ?? (direction === "lent" ? "#10b981" : "#f43f5e")
  );
  const [customColorPicked, setCustomColorPicked] = useState(Boolean(loan));
  const [notes, setNotes] = useState(loan?.notes ?? "");

  const [exchangeRate, setExchangeRate] = useState("1");
  const [amountRonInput, setAmountRonInput] = useState("");
  const [isCustomRate, setIsCustomRate] = useState(false);
  const [rateEditMode, setRateEditMode] = useState<"rate" | "amountRon">("rate");
  const [bnrLookup, setBnrLookup] = useState<FxRateLookupResult | null>(null);
  const [loadingRate, setLoadingRate] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const currencies = useMemo(() => {
    const set = new Set<string>([
      ...BASE_CURRENCIES,
      ...fxRates.map((r) => r.currency),
      ...(loan?.currency ? [loan.currency] : []),
    ]);
    return Array.from(set);
  }, [fxRates, loan?.currency]);

  const rateMap = useMemo(
    () => Object.fromEntries(fxRates.map((r) => [r.currency, r.rate_to_ron])),
    [fxRates]
  );

  useEffect(() => {
    if (isEdit || !recordInitialTransaction || currency === "RON") {
      setBnrLookup(null);
      setLoadingRate(false);
      return;
    }

    let cancelled = false;
    setLoadingRate(true);
    api
      .lookupFxRate(currency, loanDate)
      .then((lookup) => {
        if (cancelled) return;
        setBnrLookup(lookup);
        if (!isCustomRate) {
          setExchangeRate(formatRateInput(lookup.rateToRon));
          const orig = Number(principal);
          if (orig > 0) {
            setAmountRonInput(round2(orig * lookup.rateToRon).toFixed(2));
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
  }, [isEdit, recordInitialTransaction, currency, loanDate, isCustomRate, principal]);

  const activeCategoryType: "income" | "expense" = direction === "lent" ? "expense" : "income";
  const filteredCategories = categories.filter((c) => c.type === activeCategoryType);

  function handleDirectionChange(nextDir: PersonalLoanDirection) {
    setDirection(nextDir);
    if (!customColorPicked) {
      setColor(nextDir === "lent" ? "#10b981" : "#f43f5e");
    }
    const nextType = nextDir === "lent" ? "expense" : "income";
    const matching = categories.filter((c) => c.type === nextType);
    if (!defaultCategoryId || !matching.some((c) => c.id === defaultCategoryId)) {
      setDefaultCategoryId(getDefaultPersonalLoanCategoryId(categories, nextType));
    }
  }

  function handleCurrencyChange(nextCur: string) {
    setCurrency(nextCur);
    setRateEditMode("rate");
    if (nextCur === "RON") {
      setExchangeRate("1");
      setAmountRonInput("");
      setIsCustomRate(false);
    } else {
      const fallbackRate = rateMap[nextCur] ?? 1;
      setExchangeRate(String(fallbackRate));
      const orig = Number(principal) || 0;
      setAmountRonInput(orig > 0 ? round2(orig * fallbackRate).toFixed(2) : "");
      setIsCustomRate(false);
    }
  }

  function handlePrincipalChange(val: string) {
    setPrincipal(val);
    const orig = Number(val);
    if (currency === "RON") return;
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
    const orig = Number(principal);
    if (orig > 0 && rate > 0) {
      setAmountRonInput(round2(orig * rate).toFixed(2));
    }
  }

  function handleAmountRonChange(val: string) {
    setAmountRonInput(val);
    setRateEditMode("amountRon");
    setIsCustomRate(true);
    const ron = Number(val);
    const orig = Number(principal);
    if (orig > 0 && ron > 0) {
      setExchangeRate(formatRateInput(ron / orig));
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const cleanPerson = personName.trim();
    if (!cleanPerson) {
      setError("Person name is required.");
      return;
    }
    const parsedPrincipal = Number(principal);
    if (!Number.isFinite(parsedPrincipal) || parsedPrincipal <= 0) {
      setError("Amount must be greater than 0.");
      return;
    }
    if (!loanDate) {
      setError("Date is required.");
      return;
    }

    setSaving(true);
    try {
      if (loan) {
        const updated = await api.updatePersonalLoan(loan.id, {
          personName: cleanPerson,
          title: title.trim(),
          principal: parsedPrincipal,
          loanDate,
          dueDate: dueDate.trim() ? dueDate.trim() : null,
          defaultCardId: defaultCardId || null,
          defaultCategoryId: defaultCategoryId || null,
          color,
          notes: notes.trim(),
        });
        onSaved(updated);
      } else {
        const parsedCommission = Number(commissionRon) || 0;
        const parsedRate = Number(exchangeRate);
        const parsedRon = Number(amountRonInput);
        const created = await api.createPersonalLoan({
          direction,
          personName: cleanPerson,
          title: title.trim(),
          principal: parsedPrincipal,
          currency,
          loanDate,
          dueDate: dueDate.trim() ? dueDate.trim() : null,
          defaultCardId: defaultCardId || null,
          defaultCategoryId: defaultCategoryId || null,
          commissionRon: recordInitialTransaction ? parsedCommission : 0,
          exchangeRate:
            recordInitialTransaction && currency !== "RON" && isCustomRate && parsedRate > 0
              ? parsedRate
              : undefined,
          amountRon:
            recordInitialTransaction &&
            currency !== "RON" &&
            isCustomRate &&
            rateEditMode === "amountRon" &&
            parsedRon > 0
              ? parsedRon
              : undefined,
          recordInitialTransaction,
          color,
          notes: notes.trim(),
        });
        onSaved(created);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save item");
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
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isEdit
              ? `Edit ${direction === "lent" ? "Lent" : "Borrowed"} Money`
              : direction === "lent"
                ? "Lend Money to Someone"
                : "Borrow Money from Someone"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {isEdit ? (
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
                  direction === "lent"
                    ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                    : "bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300"
                }`}
              >
                {direction === "lent" ? (
                  <ArrowUpRight className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownLeft className="h-3.5 w-3.5" />
                )}
                {direction === "lent" ? "You Lent (Owed to you)" : "You Borrowed (You owe)"}
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
              <button
                type="button"
                onClick={() => handleDirectionChange("lent")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  direction === "lent"
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                }`}
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                I Lent Money
              </button>
              <button
                type="button"
                onClick={() => handleDirectionChange("borrowed")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  direction === "borrowed"
                    ? "bg-rose-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                }`}
              >
                <ArrowDownLeft className="h-3.5 w-3.5" />
                I Borrowed Money
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {direction === "lent" ? "Person (Borrower)" : "Person (Lender)"}
              </label>
              <input
                type="text"
                list="personal-loan-people-list"
                value={personName}
                onChange={(e) => setPersonName(e.target.value)}
                placeholder="e.g. Alex Popescu"
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
              {existingPeople.length > 0 && (
                <datalist id="personal-loan-people-list">
                  {existingPeople.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Reason / Title (optional)
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Concert tickets, Car repair"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Amount
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={principal}
                onChange={(e) => handlePrincipalChange(e.target.value)}
                placeholder="0.00"
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Currency
              </label>
              <select
                value={currency}
                disabled={isEdit}
                onChange={(e) => handleCurrencyChange(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm disabled:opacity-60"
              >
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Date
              </label>
              <input
                type="date"
                value={loanDate}
                onChange={(e) => setLoanDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Due Date (optional)
              </label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isEdit ? "Default Account / Card" : "Account / Card"}
              </label>
              <select
                value={defaultCardId}
                onChange={(e) => setDefaultCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                <option value="">Cash Wallet</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatCardType(c.card_type)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Category ({activeCategoryType === "expense" ? "Expense" : "Income"})
              </label>
              <select
                value={defaultCategoryId}
                onChange={(e) => setDefaultCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                <option value="">Auto</option>
                {filteredCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!isEdit && recordInitialTransaction && currency !== "RON" && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  FX Conversion to RON
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {loadingRate
                    ? "Looking up BNR rate..."
                    : bnrLookup
                      ? `BNR ${bnrLookup.rateDate ?? ""}: 1 ${currency} = ${bnrLookup.rateToRon} RON`
                      : `Reference rate: ${exchangeRate}`}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Exchange Rate
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    value={exchangeRate}
                    onChange={(e) => handleExchangeRateChange(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Amount in RON
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={amountRonInput}
                    onChange={(e) => handleAmountRonChange(e.target.value)}
                    placeholder="Auto"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
              {isCustomRate && (
                <button
                  type="button"
                  onClick={() => {
                    setIsCustomRate(false);
                    setRateEditMode("rate");
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset to BNR rate
                </button>
              )}
            </div>
          )}

          {!isEdit && (
            <div className="space-y-2">
              <label className="flex items-start gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2.5 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={recordInitialTransaction}
                  onChange={(e) => setRecordInitialTransaction(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-indigo-600"
                />
                <span>
                  <strong className="block font-semibold">
                    Record transaction in Timeline &amp; update balance
                  </strong>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {direction === "lent"
                      ? "Creates an expense transaction and subtracts this amount from your selected card/cash wallet."
                      : "Creates an income transaction and adds this amount to your selected card/cash wallet."}
                  </span>
                </span>
              </label>

              {recordInitialTransaction && (
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Transfer Fee / Commission (RON, optional)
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
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
              Color Tag
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {LOAN_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setColor(c);
                    setCustomColorPicked(true);
                  }}
                  className={`h-6 w-6 rounded-full border-2 transition ${
                    color === c
                      ? "border-slate-900 dark:border-white scale-110"
                      : "border-transparent"
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`Color ${c}`}
                />
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes (optional)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Any agreed repayment terms or reminders..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
            />
          </div>

          {error && (
            <div className="rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className={`rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60 ${
                direction === "lent"
                  ? "bg-emerald-600 hover:bg-emerald-500"
                  : "bg-rose-600 hover:bg-rose-500"
              }`}
            >
              {saving
                ? "Saving..."
                : isEdit
                  ? "Save Changes"
                  : direction === "lent"
                    ? "Record Lent Money"
                    : "Record Borrowed Money"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal for recording a partial or full repayment on a lent or borrowed item. */
export function RecordRepaymentModal({
  loan,
  cards,
  categories,
  fxRates,
  onClose,
  onSaved,
}: {
  loan: PersonalLoan;
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  onClose: () => void;
  onSaved: (detail: PersonalLoanDetail) => void;
}) {
  const [amount, setAmount] = useState(String(round2(loan.remaining_amount)));
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [cardId, setCardId] = useState(loan.default_card_id ?? "");
  const repaymentTxType: "income" | "expense" = loan.direction === "lent" ? "income" : "expense";
  const [categoryId, setCategoryId] = useState(() =>
    getDefaultPersonalLoanCategoryId(categories, repaymentTxType)
  );
  const [commissionRon, setCommissionRon] = useState("0");
  const [recordTransaction, setRecordTransaction] = useState(true);
  const [notes, setNotes] = useState("");

  const [exchangeRate, setExchangeRate] = useState(String(loan.fx_rate_to_ron || 1));
  const [amountRonInput, setAmountRonInput] = useState(
    loan.currency !== "RON"
      ? round2(loan.remaining_amount * (loan.fx_rate_to_ron || 1)).toFixed(2)
      : ""
  );
  const [isCustomRate, setIsCustomRate] = useState(false);
  const [rateEditMode, setRateEditMode] = useState<"rate" | "amountRon">("rate");
  const [bnrLookup, setBnrLookup] = useState<FxRateLookupResult | null>(null);
  const [loadingRate, setLoadingRate] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  useEffect(() => {
    if (!recordTransaction || loan.currency === "RON") {
      setBnrLookup(null);
      setLoadingRate(false);
      return;
    }

    let cancelled = false;
    setLoadingRate(true);
    api
      .lookupFxRate(loan.currency, paymentDate)
      .then((lookup) => {
        if (cancelled) return;
        setBnrLookup(lookup);
        if (!isCustomRate) {
          setExchangeRate(formatRateInput(lookup.rateToRon));
          const orig = Number(amount);
          if (orig > 0) {
            setAmountRonInput(round2(orig * lookup.rateToRon).toFixed(2));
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
  }, [recordTransaction, loan.currency, paymentDate, isCustomRate, amount]);

  const filteredCategories = categories.filter((c) => c.type === repaymentTxType);
  const fallbackRate =
    fxRates.find((r) => r.currency === loan.currency)?.rate_to_ron ?? loan.fx_rate_to_ron ?? 1;

  function handleAmountChange(val: string) {
    setAmount(val);
    const orig = Number(val);
    if (loan.currency === "RON") return;
    if (rateEditMode === "amountRon") {
      const ron = Number(amountRonInput);
      if (orig > 0 && ron > 0) {
        setExchangeRate(formatRateInput(ron / orig));
      }
    } else {
      const rate = Number(exchangeRate) || fallbackRate;
      if (orig > 0 && rate > 0) {
        setAmountRonInput(round2(orig * rate).toFixed(2));
      } else {
        setAmountRonInput("");
      }
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Repayment amount must be greater than 0.");
      return;
    }
    if (parsedAmount > loan.remaining_amount + 0.01) {
      setError(
        `Repayment exceeds remaining balance (${formatCurrency(loan.remaining_amount, loan.currency)}).`
      );
      return;
    }

    setSaving(true);
    try {
      const parsedRate = Number(exchangeRate);
      const parsedRon = Number(amountRonInput);
      const detail = await api.recordPersonalLoanPayment(loan.id, {
        amount: parsedAmount,
        paymentDate,
        cardId: cardId || null,
        categoryId: categoryId || null,
        commissionRon: recordTransaction ? Number(commissionRon) || 0 : 0,
        exchangeRate:
          recordTransaction && loan.currency !== "RON" && isCustomRate && parsedRate > 0
            ? parsedRate
            : undefined,
        amountRon:
          recordTransaction &&
          loan.currency !== "RON" &&
          isCustomRate &&
          rateEditMode === "amountRon" &&
          parsedRon > 0
            ? parsedRon
            : undefined,
        recordTransaction,
        notes: notes.trim(),
      });
      onSaved(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record repayment");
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
        className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {loan.direction === "lent"
                ? `Receive Repayment from ${loan.person_name}`
                : `Repay ${loan.person_name}`}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Remaining: <strong>{formatCurrency(loan.remaining_amount, loan.currency)}</strong>
              {loan.currency !== "RON" ? ` (≈ ${formatRon(loan.remaining_amount_ron)})` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Amount ({loan.currency})
                </label>
                <button
                  type="button"
                  onClick={() => handleAmountChange(String(round2(loan.remaining_amount)))}
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Full
                </button>
              </div>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => handleAmountChange(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Repayment Date
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Account / Card
              </label>
              <select
                value={cardId}
                onChange={(e) => setCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                <option value="">Cash Wallet</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatCardType(c.card_type)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Category ({repaymentTxType === "income" ? "Income" : "Expense"})
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                <option value="">Auto</option>
                {filteredCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {recordTransaction && loan.currency !== "RON" && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  FX Conversion to RON
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {loadingRate
                    ? "Looking up BNR rate..."
                    : bnrLookup
                      ? `BNR ${bnrLookup.rateDate ?? ""}: ${bnrLookup.rateToRon}`
                      : `Rate: ${exchangeRate}`}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    Exchange Rate
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    value={exchangeRate}
                    onChange={(e) => {
                      setExchangeRate(e.target.value);
                      setRateEditMode("rate");
                      setIsCustomRate(true);
                      const r = Number(e.target.value);
                      const a = Number(amount);
                      if (r > 0 && a > 0) setAmountRonInput(round2(a * r).toFixed(2));
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    Amount in RON
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={amountRonInput}
                    onChange={(e) => {
                      setAmountRonInput(e.target.value);
                      setRateEditMode("amountRon");
                      setIsCustomRate(true);
                      const ron = Number(e.target.value);
                      const a = Number(amount);
                      if (ron > 0 && a > 0) setExchangeRate(formatRateInput(ron / a));
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          <label className="flex items-start gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2.5 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={recordTransaction}
              onChange={(e) => setRecordTransaction(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-indigo-600"
            />
            <span>
              <strong className="block font-semibold">
                Record transaction in Timeline &amp; update balance
              </strong>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {loan.direction === "lent"
                  ? "Creates an income transaction and adds to your selected card/cash wallet."
                  : "Creates an expense transaction and subtracts from your selected card/cash wallet."}
              </span>
            </span>
          </label>

          {recordTransaction && (
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Fee / Commission (RON, optional)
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
          )}

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes (optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Partial bank transfer"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
            />
          </div>

          {error && (
            <div className="rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
            >
              {saving ? "Recording..." : "Save Repayment"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Confirmation dialog for deleting a personal loan with option to delete or keep linked transactions. */
export function DeletePersonalLoanDialog({
  loan,
  onClose,
  onDeleted,
}: {
  loan: PersonalLoan;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [deleteLinkedTransactions, setDeleteLinkedTransactions] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !deleting) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, deleting]);

  async function handleDelete() {
    setDeleting(true);
    setError(null);
    try {
      await api.deletePersonalLoan(loan.id, {
        keepTransactions: !deleteLinkedTransactions,
      });
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete");
      setDeleting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Delete {loan.direction === "lent" ? "Lent" : "Borrowed"} Item?
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {loan.person_name}
              {loan.title ? ` — ${loan.title}` : ""} ({formatCurrency(loan.principal, loan.currency)})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <label className="flex items-start gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2.5 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={deleteLinkedTransactions}
            onChange={(e) => setDeleteLinkedTransactions(e.target.checked)}
            className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-rose-600"
          />
          <span>
            <strong className="block font-semibold">
              Also delete linked transactions from Timeline &amp; revert card/cash balances
            </strong>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Uncheck if you want to keep the recorded cashflow transactions as standalone history.
            </span>
          </span>
        </label>

        {error && (
          <div className="rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={deleting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {deleting ? "Deleting..." : "Delete"}
          </button>
        </div>
      </div>
    </div>
  );
}
