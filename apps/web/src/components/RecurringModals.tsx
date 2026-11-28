import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Info, Lock, Repeat, X } from "lucide-react";
import { api, formatRon } from "../api";
import type {
  Card,
  Category,
  FxRate,
  RecurringExpense,
  RecurringExpenseDetail,
  RecurringExpenseType,
  RecurringFrequency,
} from "../types";

const RECURRING_COLORS = [
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#e11d48",
  "#14b8a6",
];

const CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF", "BGN"];

export const RECURRING_TYPE_OPTIONS: Array<{ value: RecurringExpenseType; label: string }> = [
  { value: "subscription", label: "Subscription" },
  { value: "rent", label: "Rent" },
  { value: "tax", label: "Taxes" },
  { value: "service_charge", label: "Service Charge" },
  { value: "hoa", label: "HOA Fees" },
  { value: "utility", label: "Utilities" },
  { value: "insurance", label: "Insurance" },
  { value: "other", label: "Other" },
];

export const RECURRING_TYPE_LABELS: Record<RecurringExpenseType, string> = Object.fromEntries(
  RECURRING_TYPE_OPTIONS.map((o) => [o.value, o.label])
) as Record<RecurringExpenseType, string>;

export const FREQUENCY_LABELS: Record<RecurringFrequency, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

function defaultCategoryForType(
  expenseType: RecurringExpenseType,
  expenseCategories: Category[]
): string {
  const preferredId =
    expenseType === "subscription"
      ? "cat_subscriptions"
      : expenseType === "rent" || expenseType === "hoa" || expenseType === "utility"
        ? "cat_housing"
        : expenseType === "service_charge"
          ? "cat_fees"
          : "cat_other";
  return (
    expenseCategories.find((c) => c.id === preferredId)?.id ??
    expenseCategories.find((c) => c.id === "cat_other")?.id ??
    expenseCategories[0]?.id ??
    ""
  );
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Modal for creating or editing a recurring expense configuration. */
export function RecurringFormModal({
  recurring,
  defaultMonth,
  cards,
  categories,
  onClose,
  onSaved,
}: {
  recurring?: RecurringExpense | null;
  defaultMonth: string;
  cards: Card[];
  categories: Category[];
  onClose: () => void;
  onSaved: (detail: RecurringExpenseDetail) => void;
}) {
  const isEdit = Boolean(recurring);
  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "expense"),
    [categories]
  );

  const [name, setName] = useState(recurring?.name ?? "");
  const [merchant, setMerchant] = useState(recurring?.merchant ?? "");
  const [expenseType, setExpenseType] = useState<RecurringExpenseType>(
    recurring?.expense_type ?? "subscription"
  );
  const [isVariable, setIsVariable] = useState<boolean>(recurring?.is_variable ?? false);
  const [amount, setAmount] = useState(recurring ? String(recurring.amount) : "");
  const [currency, setCurrency] = useState(recurring?.currency ?? "RON");
  const [frequency, setFrequency] = useState<RecurringFrequency>(
    recurring?.frequency ?? "monthly"
  );
  const [billingDay, setBillingDay] = useState(recurring ? String(recurring.billing_day) : "1");
  const [startDate, setStartDate] = useState(recurring?.start_date ?? `${defaultMonth}-01`);
  const [endDate, setEndDate] = useState(recurring?.end_date ?? "");
  const [isActive, setIsActive] = useState<boolean>(recurring?.is_active ?? true);
  const [defaultCategoryId, setDefaultCategoryId] = useState<string>(
    recurring?.default_category_id ??
      defaultCategoryForType(recurring?.expense_type ?? "subscription", expenseCategories)
  );
  const [categoryTouched, setCategoryTouched] = useState<boolean>(isEdit);
  const [defaultCardId, setDefaultCardId] = useState(recurring?.default_card_id ?? "");
  const [color, setColor] = useState(recurring?.color ?? "#6366f1");
  const [notes, setNotes] = useState(recurring?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  function handleTypeChange(nextType: RecurringExpenseType) {
    setExpenseType(nextType);
    if (!categoryTouched) {
      setDefaultCategoryId(defaultCategoryForType(nextType, expenseCategories));
    }
    if (!isEdit && (nextType === "hoa" || nextType === "utility")) {
      setIsVariable(true);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("Name is required.");
      return;
    }
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Amount must be greater than 0.");
      return;
    }
    const parsedDay = Math.floor(Number(billingDay));
    if (!Number.isFinite(parsedDay) || parsedDay < 1 || parsedDay > 31) {
      setError("Billing day must be between 1 and 31.");
      return;
    }
    if (!startDate) {
      setError("Start date is required.");
      return;
    }
    if (endDate && endDate < startDate) {
      setError("End date must be on or after start date.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        merchant: merchant.trim(),
        expenseType,
        isVariable,
        amount: round2(parsedAmount),
        currency,
        frequency,
        billingDay: parsedDay,
        startDate,
        endDate: endDate.trim() || null,
        isActive,
        defaultCategoryId: defaultCategoryId || null,
        defaultCardId: defaultCardId || null,
        color,
        notes: notes.trim(),
      };
      const detail = recurring
        ? await api.updateRecurringExpense(recurring.id, payload)
        : await api.createRecurringExpense(payload);
      onSaved(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save recurring expense");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 my-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Repeat className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isEdit ? "Edit Recurring Expense" : "New Recurring Expense"}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {isEdit && (
          <div className="flex items-start gap-2 rounded-xl border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/70 dark:bg-indigo-950/30 px-3.5 py-2.5 text-xs text-indigo-800 dark:text-indigo-200">
            <Info className="h-4 w-4 shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400" />
            <span>
              Changing the configured amount automatically updates all{" "}
              <strong>unconfirmed simulated</strong> months. Months already adjusted &amp; confirmed
              as billed remain locked at their billed amount.
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Expense Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Homeowners Association, Electricity, Netflix"
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Provider / Payee (optional)
              </label>
              <input
                type="text"
                value={merchant}
                onChange={(e) => setMerchant(e.target.value)}
                placeholder="e.g., Asociatia Bloc 4, Enel, Digi"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Expense Type
              </label>
              <select
                value={expenseType}
                onChange={(e) => handleTypeChange(e.target.value as RecurringExpenseType)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                {RECURRING_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Amount Behavior
              </label>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-1">
                <button
                  type="button"
                  onClick={() => setIsVariable(false)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                    !isVariable
                      ? "bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                  }`}
                >
                  Fixed
                </button>
                <button
                  type="button"
                  onClick={() => setIsVariable(true)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                    isVariable
                      ? "bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                  }`}
                >
                  Variable Monthly
                </button>
              </div>
              <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
                {isVariable
                  ? "Simulates using this baseline estimate; adjust & confirm each bill when it arrives."
                  : "Predictable fixed amount simulated every billing cycle."}
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isVariable ? "Baseline / Estimated Amount" : "Amount"}
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  required
                  className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                />
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-2 text-sm"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Frequency
                </label>
                <select
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as RecurringFrequency)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                >
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Billing Day (1–31)
                </label>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={billingDay}
                  onChange={(e) => setBillingDay(e.target.value)}
                  required
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Start Date
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                End Date (optional)
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Category
              </label>
              <select
                value={defaultCategoryId}
                onChange={(e) => {
                  setCategoryTouched(true);
                  setDefaultCategoryId(e.target.value);
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                <option value="">Uncategorized</option>
                {expenseCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Default Card
              </label>
              <select
                value={defaultCardId}
                onChange={(e) => setDefaultCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                <option value="">Cash Wallet</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Color Tag
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {RECURRING_COLORS.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setColor(swatch)}
                    aria-label={`Color ${swatch}`}
                    className={`h-6 w-6 rounded-full border-2 transition ${
                      color === swatch
                        ? "border-slate-900 dark:border-white scale-110"
                        : "border-transparent"
                    }`}
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </div>
            </div>

            {isEdit && (
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Active (simulate future months)
              </label>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Winter heating makes Nov–Mar higher; contract #..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
            />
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
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? "Saving..." : isEdit ? "Save Changes" : "Create Recurring Expense"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal to adjust the actual bill amount (if needed) and confirm a simulated occurrence as billed. */
export function ConfirmRecurringDialog({
  recurringId,
  occurrenceId,
  name,
  merchant,
  periodMonth,
  dueDate,
  configuredAmount,
  currency,
  isVariable,
  defaultCardId,
  defaultCategoryId,
  cards,
  categories,
  fxRates,
  onClose,
  onSaved,
}: {
  recurringId: string;
  occurrenceId: string;
  name: string;
  merchant: string;
  periodMonth: string;
  dueDate: string;
  configuredAmount: number;
  currency: string;
  isVariable: boolean;
  defaultCardId: string | null;
  defaultCategoryId: string | null;
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "expense"),
    [categories]
  );
  const defaultRate = useMemo(() => {
    if (currency === "RON") return 1;
    return fxRates.find((r) => r.currency === currency)?.rate_to_ron ?? 1;
  }, [currency, fxRates]);

  const [amount, setAmount] = useState(String(configuredAmount));
  const [billedDate, setBilledDate] = useState(dueDate);
  const [cardId, setCardId] = useState(defaultCardId ?? "");
  const [categoryId, setCategoryId] = useState(
    defaultCategoryId ?? expenseCategories.find((c) => c.id === "cat_other")?.id ?? ""
  );
  const [exchangeRate, setExchangeRate] = useState(String(defaultRate));
  const [rateTouched, setRateTouched] = useState(false);
  const [rateLookupInfo, setRateLookupInfo] = useState<{
    rateToRon: number;
    rateDate: string | null;
    source: string;
  } | null>(null);
  const [commissionRon, setCommissionRon] = useState("0");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (currency === "RON" || !billedDate) return;
    let cancelled = false;
    api
      .lookupFxRate(currency, billedDate)
      .then((res) => {
        if (cancelled) return;
        setRateLookupInfo({
          rateToRon: res.rateToRon,
          rateDate: res.rateDate,
          source: res.source,
        });
        if (!rateTouched && res.rateToRon > 0) {
          setExchangeRate(String(res.rateToRon));
        }
      })
      .catch(() => {
        // Fallback to stored rate
      });
    return () => {
      cancelled = true;
    };
  }, [currency, billedDate, rateTouched]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const parsedAmount = Number(amount) || 0;
  const parsedRate = currency === "RON" ? 1 : Number(exchangeRate) || 1;
  const parsedComm = Number(commissionRon) || 0;
  const totalRon = round2(parsedAmount * parsedRate + parsedComm);
  const delta = round2(parsedAmount - configuredAmount);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Billed amount must be greater than 0.");
      return;
    }
    if (!billedDate) {
      setError("Billed date is required.");
      return;
    }
    setSaving(true);
    try {
      await api.confirmRecurringOccurrence(recurringId, occurrenceId, {
        amount: round2(parsedAmount),
        billedDate,
        cardId: cardId || null,
        categoryId: categoryId || null,
        exchangeRate: currency !== "RON" ? parsedRate : undefined,
        commissionRon: parsedComm,
        notes: notes.trim(),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to confirm bill");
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
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Confirm &amp; Bill ({periodMonth})
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5 text-xs space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-800 dark:text-slate-200">{name}</span>
            {isVariable && (
              <span className="rounded bg-amber-100 dark:bg-amber-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                Variable
              </span>
            )}
          </div>
          {merchant && <div className="text-slate-500 dark:text-slate-400">{merchant}</div>}
          <div className="text-slate-500 dark:text-slate-400">
            Simulated baseline: {configuredAmount.toFixed(2)} {currency} · Settled:{" "}
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {formatRon(totalRon)}
            </span>
          </div>
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 px-3 py-2 text-[11px] text-emerald-800 dark:text-emerald-200">
          <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          <span>
            Confirming creates a real transaction and locks {periodMonth} at this billed amount so
            future changes to the rule won&apos;t overwrite it.
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Actual Billed Amount ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
              {delta !== 0 && (
                <div
                  className={`mt-0.5 text-[10px] font-medium ${
                    delta > 0
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-emerald-600 dark:text-emerald-400"
                  }`}
                >
                  {delta > 0 ? "+" : ""}
                  {delta.toFixed(2)} {currency} vs baseline
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Billed Date
              </label>
              <input
                type="date"
                value={billedDate}
                onChange={(e) => setBilledDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Card
              </label>
              <select
                value={cardId}
                onChange={(e) => setCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                <option value="">Cash Wallet</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Category
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                {expenseCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Commission / Fee (RON)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={commissionRon}
                onChange={(e) => setCommissionRon(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            {currency !== "RON" && (
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  FX Rate ({currency} → RON)
                </label>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  value={exchangeRate}
                  onChange={(e) => {
                    setRateTouched(true);
                    setExchangeRate(e.target.value);
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                />
                {rateLookupInfo && (
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    Closest {rateLookupInfo.source === "bnr" ? "BNR" : "ref"} rate
                    {rateLookupInfo.rateDate ? ` (${rateLookupInfo.rateDate})` : ""}:{" "}
                    {rateLookupInfo.rateToRon}
                  </div>
                )}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Invoice #1234, winter heating adjustment"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
            />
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
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? "Confirming..." : "Confirm & Bill"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
