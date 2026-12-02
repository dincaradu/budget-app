import { useEffect, useMemo, useState } from "react";
import { CalendarClock, CheckCircle2, Clock, Info, Lock, Repeat, X } from "lucide-react";
import { api, formatRon } from "../api";
import { addDaysIso } from "../utils/date";
import type {
  Card,
  Category,
  FxRate,
  RecurringExpense,
  RecurringExpenseDetail,
  RecurringExpenseType,
  RecurringFlowType,
  RecurringFrequency,
  RecurringIncomeType,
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

export const RECURRING_INCOME_TYPE_OPTIONS: Array<{ value: RecurringIncomeType; label: string }> = [
  { value: "salary", label: "Salary" },
  { value: "freelance", label: "Freelance / Retainer" },
  { value: "bonus", label: "Bonus / Commission" },
  { value: "rental", label: "Rental Income" },
  { value: "dividend", label: "Dividends & Interest" },
  { value: "pension", label: "Pension / Allowance" },
  { value: "other", label: "Other Income" },
];

export const RECURRING_INCOME_TYPE_LABELS: Record<RecurringIncomeType, string> = Object.fromEntries(
  RECURRING_INCOME_TYPE_OPTIONS.map((o) => [o.value, o.label])
) as Record<RecurringIncomeType, string>;

export function getRecurringSubtypeLabel(
  flowType: RecurringFlowType,
  expenseType: RecurringExpenseType,
  incomeType: RecurringIncomeType
): string {
  return flowType === "income"
    ? (RECURRING_INCOME_TYPE_LABELS[incomeType] ?? "Income")
    : (RECURRING_TYPE_LABELS[expenseType] ?? "Expense");
}

export const FREQUENCY_LABELS: Record<RecurringFrequency, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

function defaultCategoryForRule(
  flowType: RecurringFlowType,
  expenseType: RecurringExpenseType,
  incomeType: RecurringIncomeType,
  categories: Category[]
): string {
  const matching = categories.filter((c) => c.type === flowType);
  if (flowType === "income") {
    const preferredId =
      incomeType === "salary" || incomeType === "bonus"
        ? "cat_salary"
        : incomeType === "freelance"
          ? "cat_freelance"
          : "cat_other_income";
    return (
      matching.find((c) => c.id === preferredId || c.slug === preferredId)?.id ??
      matching.find((c) => c.id === "cat_other_income" || c.slug === "cat_other_income")?.id ??
      matching[0]?.id ??
      ""
    );
  }
  const preferredId =
    expenseType === "subscription"
      ? "cat_subscriptions"
      : expenseType === "rent" || expenseType === "hoa" || expenseType === "utility"
        ? "cat_housing"
        : expenseType === "service_charge"
          ? "cat_fees"
          : "cat_other";
  return (
    matching.find((c) => c.id === preferredId || c.slug === preferredId)?.id ??
    matching.find((c) => c.id === "cat_other" || c.slug === "cat_other")?.id ??
    matching[0]?.id ??
    ""
  );
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Modal for creating or editing a recurring income or expense configuration. */
export function RecurringFormModal({
  recurring,
  initialType = "expense",
  defaultMonth,
  cards,
  categories,
  onClose,
  onSaved,
}: {
  recurring?: RecurringExpense | null;
  initialType?: RecurringFlowType;
  defaultMonth: string;
  cards: Card[];
  categories: Category[];
  onClose: () => void;
  onSaved: (detail: RecurringExpenseDetail) => void;
}) {
  const isEdit = Boolean(recurring);
  const initialFlowType: RecurringFlowType = recurring?.type ?? initialType;

  const [flowType, setFlowType] = useState<RecurringFlowType>(initialFlowType);
  const [name, setName] = useState(recurring?.name ?? "");
  const [merchant, setMerchant] = useState(recurring?.merchant ?? "");
  const [expenseType, setExpenseType] = useState<RecurringExpenseType>(
    recurring?.expense_type ?? "subscription"
  );
  const [incomeType, setIncomeType] = useState<RecurringIncomeType>(
    recurring?.income_type ?? "salary"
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
      defaultCategoryForRule(
        initialFlowType,
        recurring?.expense_type ?? "subscription",
        recurring?.income_type ?? "salary",
        categories
      )
  );
  const [categoryTouched, setCategoryTouched] = useState<boolean>(isEdit);
  const [defaultCardId, setDefaultCardId] = useState(recurring?.default_card_id ?? "");
  const [canBePostponed, setCanBePostponed] = useState<boolean>(
    initialFlowType === "expense" && Boolean(recurring?.can_be_postponed)
  );
  const [maxPostponeDays, setMaxPostponeDays] = useState<string>(
    initialFlowType === "expense" &&
      recurring?.max_postpone_days !== null &&
      recurring?.max_postpone_days !== undefined
      ? String(recurring.max_postpone_days)
      : ""
  );
  const [color, setColor] = useState(
    recurring?.color ?? (initialFlowType === "income" ? "#10b981" : "#6366f1")
  );
  const [colorTouched, setColorTouched] = useState<boolean>(isEdit);
  const [notes, setNotes] = useState(recurring?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const flowCategories = useMemo(
    () => categories.filter((c) => c.type === flowType),
    [categories, flowType]
  );

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  function handleFlowTypeChange(nextFlowType: RecurringFlowType) {
    if (nextFlowType === flowType) return;
    setFlowType(nextFlowType);
    const nextMatching = categories.filter((c) => c.type === nextFlowType);
    const currentCatBelongs = nextMatching.some((c) => c.id === defaultCategoryId);
    if (!categoryTouched || !currentCatBelongs) {
      setDefaultCategoryId(
        defaultCategoryForRule(nextFlowType, expenseType, incomeType, categories)
      );
      setCategoryTouched(false);
    }
    if (!colorTouched) {
      setColor(nextFlowType === "income" ? "#10b981" : "#6366f1");
    }
    if (nextFlowType === "income") {
      setCanBePostponed(false);
      setMaxPostponeDays("");
    }
  }

  function handleExpenseTypeChange(nextType: RecurringExpenseType) {
    setExpenseType(nextType);
    if (!categoryTouched) {
      setDefaultCategoryId(defaultCategoryForRule("expense", nextType, incomeType, categories));
    }
    if (!isEdit && (nextType === "hoa" || nextType === "utility")) {
      setIsVariable(true);
    }
  }

  function handleIncomeTypeChange(nextType: RecurringIncomeType) {
    setIncomeType(nextType);
    if (!categoryTouched) {
      setDefaultCategoryId(defaultCategoryForRule("income", expenseType, nextType, categories));
    }
    if (!isEdit && nextType === "bonus") {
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
      setError(`${flowType === "income" ? "Payday" : "Billing day"} must be between 1 and 31.`);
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
    const isExpense = flowType === "expense";
    const trimmedMaxDays = maxPostponeDays.trim();
    const parsedMaxDays = trimmedMaxDays === "" ? null : Number(trimmedMaxDays);
    if (
      isExpense &&
      canBePostponed &&
      parsedMaxDays !== null &&
      (!Number.isInteger(parsedMaxDays) || parsedMaxDays < 1)
    ) {
      setError("Max postpone/delay days must be a whole number of at least 1.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        type: flowType,
        name: name.trim(),
        merchant: merchant.trim(),
        expenseType,
        incomeType,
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
        canBePostponed: isExpense ? canBePostponed : false,
        maxPostponeDays: isExpense && canBePostponed ? parsedMaxDays : null,
        color,
        notes: notes.trim(),
      };
      const detail = recurring
        ? await api.updateRecurringExpense(recurring.id, payload)
        : await api.createRecurringExpense(payload);
      onSaved(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save recurring rule");
    } finally {
      setSaving(false);
    }
  }

  const isIncome = flowType === "income";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 my-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Repeat
                className={`h-4 w-4 ${
                  isIncome
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-indigo-600 dark:text-indigo-400"
                }`}
              />
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {isEdit
                  ? isIncome
                    ? "Edit Recurring Income"
                    : "Edit Recurring Expense"
                  : isIncome
                    ? "New Recurring Income"
                    : "New Recurring Expense"}
              </h3>
            </div>
            <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => handleFlowTypeChange("expense")}
                className={`rounded-md px-3 py-1 transition ${
                  flowType === "expense"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                Expense
              </button>
              <button
                type="button"
                onClick={() => handleFlowTypeChange("income")}
                className={`rounded-md px-3 py-1 transition ${
                  flowType === "income"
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
              as {isIncome ? "received" : "billed"} remain locked at their confirmed amount.
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isIncome ? "Income Name" : "Expense Name"}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  isIncome
                    ? "e.g., Monthly Salary, Retainer, Apartment Rent Income"
                    : "e.g., Homeowners Association, Electricity, Netflix"
                }
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isIncome ? "Employer / Payer (optional)" : "Provider / Payee (optional)"}
              </label>
              <input
                type="text"
                value={merchant}
                onChange={(e) => setMerchant(e.target.value)}
                placeholder={
                  isIncome
                    ? "e.g., Acme Corp, Client SRL, Tenant"
                    : "e.g., Asociatia Bloc 4, Enel, Digi"
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isIncome ? "Income Type" : "Expense Type"}
              </label>
              {isIncome ? (
                <select
                  value={incomeType}
                  onChange={(e) => handleIncomeTypeChange(e.target.value as RecurringIncomeType)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                >
                  {RECURRING_INCOME_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  value={expenseType}
                  onChange={(e) => handleExpenseTypeChange(e.target.value as RecurringExpenseType)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                >
                  {RECURRING_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}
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
                  ? isIncome
                    ? "Simulates using this baseline estimate; adjust & confirm when received."
                    : "Simulates using this baseline estimate; adjust & confirm each bill when it arrives."
                  : isIncome
                    ? "Predictable fixed income simulated every cycle."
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
                  {isIncome ? "Payday (1–31)" : "Billing Day (1–31)"}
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
                {flowCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isIncome ? "Deposit To" : "Default Card"}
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
                    onClick={() => {
                      setColorTouched(true);
                      setColor(swatch);
                    }}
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

          {!isIncome && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={canBePostponed}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setCanBePostponed(checked);
                        if (!checked) setMaxPostponeDays("");
                      }}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Can be postponed/delayed</span>
                  </label>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Allow postponing settlement (confirming as billed-unsettled) for this payment.
                  </p>
                </div>
                {canBePostponed && (
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="recurring-max-postpone-days"
                      className="text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap"
                    >
                      Max postpone/delay days (optional)
                    </label>
                    <input
                      id="recurring-max-postpone-days"
                      type="number"
                      min={1}
                      step={1}
                      value={maxPostponeDays}
                      onChange={(e) => setMaxPostponeDays(e.target.value)}
                      placeholder="No limit"
                      className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={
                isIncome
                  ? "e.g., Paid on 15th; contract #..."
                  : "e.g., Winter heating makes Nov–Mar higher; contract #..."
              }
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
              className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                isIncome
                  ? "bg-emerald-600 hover:bg-emerald-500"
                  : "bg-indigo-600 hover:bg-indigo-500"
              }`}
            >
              {saving
                ? "Saving..."
                : isEdit
                  ? "Save Changes"
                  : isIncome
                    ? "Create Recurring Income"
                    : "Create Recurring Expense"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function getLocalTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Modal to adjust the actual amount (if needed) and confirm a simulated occurrence as billed/received, or edit an unsettled bill. */
export function ConfirmRecurringDialog({
  recurringId,
  occurrenceId,
  mode = "confirm",
  initialSettleNow,
  flowType = "expense",
  name,
  merchant,
  periodMonth,
  dueDate,
  configuredAmount,
  currency,
  isVariable,
  defaultCardId,
  defaultCategoryId,
  initialBilledAmount,
  initialBilledDate,
  initialCardId,
  initialCategoryId,
  initialCommissionRon,
  initialNotes,
  canBePostponed = false,
  maxPostponeDays,
  cards,
  categories,
  fxRates,
  onClose,
  onSaved,
}: {
  recurringId: string;
  occurrenceId: string;
  mode?: "confirm" | "edit_bill";
  initialSettleNow?: boolean;
  flowType?: RecurringFlowType;
  name: string;
  merchant: string;
  periodMonth: string;
  dueDate: string;
  configuredAmount: number;
  currency: string;
  isVariable: boolean;
  defaultCardId: string | null;
  defaultCategoryId: string | null;
  initialBilledAmount?: number;
  initialBilledDate?: string;
  initialCardId?: string | null;
  initialCategoryId?: string | null;
  initialCommissionRon?: number;
  initialNotes?: string;
  canBePostponed?: boolean;
  maxPostponeDays?: number | null;
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEditBill = mode === "edit_bill";
  const isIncome = flowType === "income";
  const allowPostpone = !isEditBill && !isIncome && Boolean(canBePostponed);
  const flowCategories = useMemo(
    () => categories.filter((c) => c.type === flowType),
    [categories, flowType]
  );
  const defaultRate = useMemo(() => {
    if (currency === "RON") return 1;
    return fxRates.find((r) => r.currency === currency)?.rate_to_ron ?? 1;
  }, [currency, fxRates]);

  const fallbackCatId = isIncome
    ? (flowCategories.find((c) => c.id === "cat_other_income" || c.slug === "cat_other_income")?.id ??
      flowCategories[0]?.id ??
      "")
    : (flowCategories.find((c) => c.id === "cat_other" || c.slug === "cat_other")?.id ??
      flowCategories[0]?.id ??
      "");

  const effectiveDefaultCat =
    initialCategoryId !== undefined ? initialCategoryId : defaultCategoryId;
  const effectiveDefaultCard =
    initialCardId !== undefined ? initialCardId : defaultCardId;

  const [amount, setAmount] = useState(String(initialBilledAmount ?? configuredAmount));
  const [billedDate, setBilledDate] = useState(initialBilledDate ?? dueDate);
  const [settleNow, setSettleNow] = useState(allowPostpone ? (initialSettleNow ?? true) : !isEditBill);
  const [settledDate, setSettledDate] = useState(initialBilledDate ?? dueDate);
  const [settledDateTouched, setSettledDateTouched] = useState(false);
  const [cardId, setCardId] = useState(effectiveDefaultCard ?? "");
  const [categoryId, setCategoryId] = useState(
    effectiveDefaultCat && flowCategories.some((c) => c.id === effectiveDefaultCat)
      ? effectiveDefaultCat
      : fallbackCatId
  );
  const [exchangeRate, setExchangeRate] = useState(String(defaultRate));
  const [rateTouched, setRateTouched] = useState(false);
  const [rateLookupInfo, setRateLookupInfo] = useState<{
    rateToRon: number;
    rateDate: string | null;
    source: string;
  } | null>(null);
  const [commissionRon, setCommissionRon] = useState(String(initialCommissionRon ?? 0));
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const shouldLookupRate = currency !== "RON" && !isEditBill && (isIncome || settleNow);
  const rateLookupDate = isIncome ? billedDate : settledDate;

  useEffect(() => {
    if (!shouldLookupRate || !rateLookupDate) return;
    let cancelled = false;
    api
      .lookupFxRate(currency, rateLookupDate)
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
  }, [currency, shouldLookupRate, rateLookupDate, rateTouched]);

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
  const totalRon = isIncome
    ? round2(Math.max(0, parsedAmount * parsedRate - parsedComm))
    : round2(parsedAmount * parsedRate + parsedComm);
  const delta = round2(parsedAmount - configuredAmount);

  function handleBilledDateChange(nextDate: string) {
    setBilledDate(nextDate);
    if (!settledDateTouched) {
      setSettledDate(nextDate);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError(`${isIncome ? "Received" : "Billed"} amount must be greater than 0.`);
      return;
    }
    if (!billedDate) {
      setError(`${isIncome ? "Received" : "Billed"} date is required.`);
      return;
    }
    if (!isEditBill && !isIncome && settleNow && !settledDate) {
      setError("Settlement date is required.");
      return;
    }
    setSaving(true);
    try {
      if (isEditBill) {
        await api.updateUnsettledRecurringBill(recurringId, occurrenceId, {
          amount: round2(parsedAmount),
          billedDate,
          cardId: cardId || null,
          categoryId: categoryId || null,
          commissionRon: parsedComm,
          notes: notes.trim(),
        });
      } else {
        await api.confirmRecurringOccurrence(recurringId, occurrenceId, {
          amount: round2(parsedAmount),
          billedDate,
          ...(isIncome
            ? {}
            : {
                settle: settleNow,
                settledDate: settleNow ? settledDate : undefined,
              }),
          cardId: cardId || null,
          categoryId: categoryId || null,
          exchangeRate:
            (isIncome || settleNow) && currency !== "RON" ? parsedRate : undefined,
          commissionRon: parsedComm,
          notes: notes.trim(),
        });
      }
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isEditBill
            ? "Failed to update bill details"
            : isIncome
              ? "Failed to confirm income"
              : "Failed to confirm bill"
      );
    } finally {
      setSaving(false);
    }
  }

  const showSettlementControls = allowPostpone;
  const isSettlingNow = isIncome || (!isEditBill && settleNow);
  const latestPostponeDate =
    allowPostpone && maxPostponeDays !== null && maxPostponeDays !== undefined && maxPostponeDays >= 1
      ? addDaysIso(dueDate, maxPostponeDays)
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 my-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {isEditBill || (showSettlementControls && !settleNow) ? (
              <Clock className="h-4 w-4 text-amber-500" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            )}
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isEditBill
                ? `Edit Billed Expense (${periodMonth})`
                : isIncome
                  ? `Confirm & Receive (${periodMonth})`
                  : `Confirm & Bill (${periodMonth})`}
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
            Simulated baseline: {configuredAmount.toFixed(2)} {currency} ·{" "}
            {isIncome ? "Net received:" : isSettlingNow ? "Settled:" : "Est. RON:"}{" "}
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {formatRon(totalRon)}
            </span>
          </div>
        </div>

        {showSettlementControls && (
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-1">
            <button
              type="button"
              onClick={() => setSettleNow(true)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                settleNow
                  ? "bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              Bill &amp; Settle Now
            </button>
            <button
              type="button"
              onClick={() => setSettleNow(false)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                !settleNow
                  ? "bg-white dark:bg-slate-900 text-amber-700 dark:text-amber-300 shadow-xs"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              Billed Only (Settle Later)
            </button>
          </div>
        )}

        {isSettlingNow ? (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 px-3 py-2 text-[11px] text-emerald-800 dark:text-emerald-200">
            <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
            <span>
              Confirming creates a real {isIncome ? "income" : "expense"} transaction on the{" "}
              {isIncome ? "received" : "settlement"} date, locks {periodMonth} at this amount, and
              updates your balance.
            </span>
          </div>
        ) : (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
            <Clock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <span>
              Locks the billed amount &amp; invoice date for {periodMonth} without deducting from
              your Timeline balance, cards, wallet, or reports until you settle it later.
              {latestPostponeDate && (
                <>
                  {" "}
                  Max grace window: <strong>{maxPostponeDays}</strong>{" "}
                  {maxPostponeDays === 1 ? "day" : "days"} (target by{" "}
                  <strong>{latestPostponeDate}</strong>).
                </>
              )}
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isIncome ? `Actual Received Amount (${currency})` : `Actual Billed Amount (${currency})`}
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
                    isIncome
                      ? delta > 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-amber-600 dark:text-amber-400"
                      : delta > 0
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
                {isIncome ? "Received Date" : "Billed Date"}
              </label>
              <input
                type="date"
                value={billedDate}
                onChange={(e) => handleBilledDateChange(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            {showSettlementControls && settleNow && (
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Settlement Date (deducts from balance on this date)
                </label>
                <input
                  type="date"
                  value={settledDate}
                  onChange={(e) => {
                    setSettledDateTouched(true);
                    setSettledDate(e.target.value);
                  }}
                  required
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isIncome ? "Deposit To" : "Card"}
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
                {flowCategories.map((c) => (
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

            {isSettlingNow && currency !== "RON" && (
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
              placeholder={
                isIncome
                  ? "e.g., Monthly bonus included, bank transfer ref"
                  : "e.g., Invoice #1234, winter heating adjustment"
              }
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
              className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                isEditBill || (showSettlementControls && !settleNow)
                  ? "bg-amber-600 hover:bg-amber-500"
                  : "bg-emerald-600 hover:bg-emerald-500"
              }`}
            >
              {saving
                ? isEditBill || (showSettlementControls && !settleNow)
                  ? "Saving..."
                  : "Confirming..."
                : isEditBill
                  ? "Save Bill Details"
                  : isIncome
                    ? "Confirm & Receive"
                    : settleNow
                      ? "Confirm & Settle"
                      : "Confirm as Billed (Unsettled)"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal to settle an already-billed unsettled recurring expense on a chosen settlement date. */
export function SettleRecurringDialog({
  recurringId,
  occurrenceId,
  name,
  merchant,
  periodMonth,
  billedDate,
  dueDate,
  billedAmount,
  currency,
  defaultCardId,
  defaultCategoryId,
  initialCommissionRon,
  initialNotes,
  maxPostponeDays,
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
  billedDate: string;
  dueDate?: string | null;
  billedAmount: number;
  currency: string;
  defaultCardId: string | null;
  defaultCategoryId: string | null;
  initialCommissionRon?: number;
  initialNotes?: string;
  maxPostponeDays?: number | null;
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

  const fallbackCatId =
    expenseCategories.find((c) => c.id === "cat_other" || c.slug === "cat_other")?.id ??
    expenseCategories[0]?.id ??
    "";

  const [amount, setAmount] = useState(String(billedAmount));
  const [settledDate, setSettledDate] = useState(() => {
    const today = getLocalTodayIso();
    return billedDate > today ? billedDate : today;
  });
  const [cardId, setCardId] = useState(defaultCardId ?? "");
  const [categoryId, setCategoryId] = useState(
    defaultCategoryId && expenseCategories.some((c) => c.id === defaultCategoryId)
      ? defaultCategoryId
      : fallbackCatId
  );
  const [exchangeRate, setExchangeRate] = useState(String(defaultRate));
  const [rateTouched, setRateTouched] = useState(false);
  const [rateLookupInfo, setRateLookupInfo] = useState<{
    rateToRon: number;
    rateDate: string | null;
    source: string;
  } | null>(null);
  const [commissionRon, setCommissionRon] = useState(String(initialCommissionRon ?? 0));
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (currency === "RON" || !settledDate) return;
    let cancelled = false;
    api
      .lookupFxRate(currency, settledDate)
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
  }, [currency, settledDate, rateTouched]);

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
  const latestPostponeDate =
    maxPostponeDays !== null && maxPostponeDays !== undefined && maxPostponeDays >= 1
      ? addDaysIso(dueDate || billedDate, maxPostponeDays)
      : null;
  const exceedsPostponeWindow = Boolean(
    latestPostponeDate && settledDate && settledDate > latestPostponeDate
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Amount must be greater than 0.");
      return;
    }
    if (!settledDate) {
      setError("Settlement date is required.");
      return;
    }
    setSaving(true);
    try {
      await api.settleRecurringOccurrence(recurringId, occurrenceId, {
        settledDate,
        amount: round2(parsedAmount),
        cardId: cardId || null,
        categoryId: categoryId || null,
        exchangeRate: currency !== "RON" ? parsedRate : undefined,
        commissionRon: parsedComm,
        notes: notes.trim(),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to settle bill");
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
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 my-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-emerald-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Settle Billed Expense ({periodMonth})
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
          <div className="font-semibold text-slate-800 dark:text-slate-200">{name}</div>
          {merchant && <div className="text-slate-500 dark:text-slate-400">{merchant}</div>}
          <div className="text-slate-500 dark:text-slate-400">
            Billed on {billedDate} ({billedAmount.toFixed(2)} {currency}) · Settled:{" "}
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {formatRon(totalRon)}
            </span>
          </div>
          {latestPostponeDate && (
            <div className="text-[11px] font-medium text-sky-700 dark:text-sky-300">
              Max postpone window: {maxPostponeDays} {maxPostponeDays === 1 ? "day" : "days"}{" "}
              (latest {latestPostponeDate})
            </div>
          )}
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 px-3 py-2 text-[11px] text-emerald-800 dark:text-emerald-200">
          <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          <span>
            Settling creates the real expense transaction on the chosen settlement date and deducts{" "}
            {formatRon(totalRon)} from your balance and selected card/wallet.
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Settled Amount ({currency})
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
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Settlement Date
              </label>
              <input
                type="date"
                value={settledDate}
                onChange={(e) => setSettledDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
              {exceedsPostponeWindow && (
                <div className="mt-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  After configured {maxPostponeDays}-day window ({latestPostponeDate})
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Paid With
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
              placeholder="e.g., Paid after salary, bank transfer ref"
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
              {saving ? "Settling..." : "Settle & Deduct Balance"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
