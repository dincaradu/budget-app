import { Fragment, useEffect, useRef, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  EyeOff,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SkipForward,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { api, formatCurrency, formatRon } from "../api";
import { addDaysIso } from "../utils/date";
import { isPlainLeftClick, type TxStatusFilter, type TxTypeFilter } from "../router";
import { type Card, type Category, type FxRate, type Loan, type SettingsStatus, type Transaction, type WalletSummary } from "../types";
import {
  CategoryExcludeFilter,
  UNCATEGORIZED_CATEGORY_FILTER_ID,
} from "./CategoryExcludeFilter";
import { DelayLoanInstallmentDialog, PayLoanInstallmentDialog } from "./LoanModals";
import { formatMonthLabel, shiftMonth } from "./MonthPicker";
import { ConfirmRecurringDialog, SettleRecurringDialog } from "./RecurringModals";
import { TimelineAssistantBar } from "./TimelineAssistantBar";
import { SettleTransactionDialog, TransactionModal } from "./TransactionModal";

export { UNCATEGORIZED_CATEGORY_FILTER_ID };

export interface MonthlyTransactionGroup {
  month: string;
  transactions: Transaction[];
  incomeRon: number;
  expenseRon: number;
  unsettledExpenseRon: number;
  unsettledCount: number;
  totalCount: number;
  hiddenCount: number;
}

export interface TimelineRange {
  fromMonth: string;
  toMonth: string;
}

/** Returns the default 3-month timeline window (previous, selected, and following month). */
export function getDefaultTimelineRange(month: string): TimelineRange {
  return {
    fromMonth: shiftMonth(month, -1),
    toMonth: shiftMonth(month, 1),
  };
}

/** Merges a required timeline window into the current range without shrinking already-loaded months. */
export function mergeTimelineRanges(
  current: TimelineRange,
  required: TimelineRange
): TimelineRange & { expandedDirection: "next" | "prev" | null } {
  const fromMonth = required.fromMonth < current.fromMonth ? required.fromMonth : current.fromMonth;
  const toMonth = required.toMonth > current.toMonth ? required.toMonth : current.toMonth;
  const expandedDirection =
    toMonth > current.toMonth ? "next" : fromMonth < current.fromMonth ? "prev" : null;
  return { fromMonth, toMonth, expandedDirection };
}

/** Returns every YYYY-MM month from `toMonth` down to `fromMonth` inclusive in descending order. */
export function getMonthsDescending(fromMonth: string, toMonth: string): string[] {
  if (fromMonth > toMonth) {
    return [toMonth];
  }
  const months: string[] = [];
  let cursor = toMonth;
  while (cursor >= fromMonth) {
    months.push(cursor);
    cursor = shiftMonth(cursor, -1);
  }
  return months;
}

/** Returns the filter key for a transaction's category, falling back to UNCATEGORIZED_CATEGORY_FILTER_ID. */
export function getTransactionCategoryFilterKey(
  tx: Pick<Transaction, "category_id">
): string {
  return tx.category_id && tx.category_id.trim().length > 0
    ? tx.category_id
    : UNCATEGORIZED_CATEGORY_FILTER_ID;
}

/** Returns true when a transaction's category is in the excluded set. */
export function isTransactionExcludedByCategory(
  tx: Pick<Transaction, "category_id">,
  excludedCategoryIds: ReadonlySet<string>
): boolean {
  return (
    excludedCategoryIds.size > 0 &&
    excludedCategoryIds.has(getTransactionCategoryFilterKey(tx))
  );
}

/**
 * Groups transactions by YYYY-MM month in the given descending month order with monthly totals.
 * Excluded categories are omitted from `group.transactions` while leaving monthly totals unchanged.
 */
export function groupTransactionsByMonth(
  transactions: Transaction[],
  monthsDescending: string[],
  excludedCategoryIds?: Iterable<string>
): MonthlyTransactionGroup[] {
  const excludedSet = new Set(excludedCategoryIds);
  const byMonth = new Map<string, MonthlyTransactionGroup>();
  for (const m of monthsDescending) {
    byMonth.set(m, {
      month: m,
      transactions: [],
      incomeRon: 0,
      expenseRon: 0,
      unsettledExpenseRon: 0,
      unsettledCount: 0,
      totalCount: 0,
      hiddenCount: 0,
    });
  }

  for (const tx of transactions) {
    const txMonth = tx.date.slice(0, 7);
    const group = byMonth.get(txMonth);
    if (!group) continue;
    group.totalCount += 1;
    if (tx.is_unsettled) {
      group.unsettledExpenseRon += tx.total_ron;
      group.unsettledCount += 1;
    } else if (tx.type === "income") {
      group.incomeRon += tx.total_ron;
    } else {
      group.expenseRon += tx.total_ron;
    }
    if (isTransactionExcludedByCategory(tx, excludedSet)) {
      group.hiddenCount += 1;
    } else {
      group.transactions.push(tx);
    }
  }

  return monthsDescending.map((m) => byMonth.get(m)!);
}

/** Returns true when the inline Add Transaction button has scrolled up past the sticky header (or viewport top). */
export function shouldShowFloatingAddButton(
  buttonBottom: number,
  stickyHeaderBottom: number
): boolean {
  return buttonBottom <= Math.max(0, stickyHeaderBottom);
}

export interface TimelinePostponeInfo {
  applicable: boolean;
  canBePostponed: boolean;
  maxPostponeDays: number | null;
  latestAllowedDate: string | null;
}

const NOT_APPLICABLE_POSTPONE_INFO: TimelinePostponeInfo = {
  applicable: false,
  canBePostponed: false,
  maxPostponeDays: null,
  latestAllowedDate: null,
};

/**
 * Computes Timeline postpone/delay metadata for upcoming scheduled loan installments
 * and simulated recurring expenses, ignoring already-postponed and/or already-settled payments.
 */
export function getTimelinePostponeInfo(
  tx: Pick<
    Transaction,
    | "type"
    | "date"
    | "is_planned"
    | "is_unsettled"
    | "loan_id"
    | "loan_installment_id"
    | "loan_installment_status"
    | "loan_scheduled_due_date"
    | "recurring_expense_id"
    | "recurring_occurrence_id"
    | "can_be_postponed"
    | "max_postpone_days"
  >
): TimelinePostponeInfo {
  const isPlanned = Boolean(tx.is_planned);
  const isUnsettled = Boolean(tx.is_unsettled);

  // Ignore already-settled and/or already-postponed (unsettled / delayed) payments
  if (!isPlanned || isUnsettled) {
    return NOT_APPLICABLE_POSTPONE_INFO;
  }

  const isScheduledLoan =
    Boolean(tx.loan_id && tx.loan_installment_id) && tx.loan_installment_status !== "delayed";
  const isSimulatedRecurringExpense =
    Boolean(tx.recurring_expense_id && tx.recurring_occurrence_id) && tx.type === "expense";

  if (!isScheduledLoan && !isSimulatedRecurringExpense) {
    return NOT_APPLICABLE_POSTPONE_INFO;
  }

  const canBePostponed = Boolean(tx.can_be_postponed);
  const rawMax = tx.max_postpone_days;
  const maxPostponeDays =
    canBePostponed && rawMax !== null && rawMax !== undefined && Number(rawMax) >= 1
      ? Math.floor(Number(rawMax))
      : null;
  const baseDate = isScheduledLoan ? (tx.loan_scheduled_due_date ?? tx.date) : tx.date;
  const latestAllowedDate =
    maxPostponeDays !== null && baseDate ? addDaysIso(baseDate, maxPostponeDays) : null;

  return {
    applicable: true,
    canBePostponed,
    maxPostponeDays,
    latestAllowedDate,
  };
}

export function TransactionsTab({
  month,
  transactions,
  categories,
  cards,
  wallet: _wallet,
  fxRates,
  loans,
  settings,
  filterType,
  filterStatus,
  filterCardId,
  search,
  excludedCategoryIds,
  onFilterChange,
  hrefForReceipt,
  onOpenReceipt,
  hrefForLoan,
  onOpenLoan,
  hrefForPersonalLoan,
  onOpenPersonalLoan,
  hrefForRecurring,
  onOpenRecurring,
  onChanged,
}: {
  month: string;
  transactions: Transaction[];
  categories: Category[];
  cards: Card[];
  wallet?: WalletSummary | null;
  fxRates: FxRate[];
  loans: Loan[];
  settings?: SettingsStatus | null;
  filterType: TxTypeFilter;
  filterStatus: TxStatusFilter;
  filterCardId: string;
  search: string;
  excludedCategoryIds: string[];
  onFilterChange: (
    patch: Partial<{
      txType: TxTypeFilter;
      txStatus: TxStatusFilter;
      txCardId: string;
      txSearch: string;
      txExcludedCategoryIds: string[];
    }>
  ) => void;
  hrefForReceipt: (id: string) => string;
  onOpenReceipt: (id: string) => void;
  hrefForLoan: (id: string) => string;
  onOpenLoan: (id: string) => void;
  hrefForPersonalLoan?: (id: string) => string;
  onOpenPersonalLoan?: (id: string) => void;
  hrefForRecurring: (id: string) => string;
  onOpenRecurring: (id: string) => void;
  onChanged: () => void | Promise<void>;
}) {
  const [addingTx, setAddingTx] = useState(false);
  const [showFloatingAdd, setShowFloatingAdd] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [delayTx, setDelayTx] = useState<Transaction | null>(null);
  const [payTx, setPayTx] = useState<Transaction | null>(null);
  const [confirmRecurringTx, setConfirmRecurringTx] = useState<Transaction | null>(null);
  const [confirmRecurringSettleNow, setConfirmRecurringSettleNow] = useState(true);
  const [editBillRecurringTx, setEditBillRecurringTx] = useState<Transaction | null>(null);
  const [settleRecurringTx, setSettleRecurringTx] = useState<Transaction | null>(null);
  const [settleTx, setSettleTx] = useState<Transaction | null>(null);

  const defaultRange = getDefaultTimelineRange(month);
  const [fromMonth, setFromMonth] = useState(defaultRange.fromMonth);
  const [toMonth, setToMonth] = useState(defaultRange.toMonth);
  const [rangeTransactions, setRangeTransactions] = useState<Transaction[] | null>(null);
  const [loadingDirection, setLoadingDirection] = useState<"next" | "prev" | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const loadedRangeRef = useRef<TimelineRange>({ fromMonth, toMonth });
  const targetRangeRef = useRef<TimelineRange>({ fromMonth, toMonth });
  const transactionsRef = useRef(transactions);
  const prevMonthRef = useRef(month);

  loadedRangeRef.current = { fromMonth, toMonth };
  transactionsRef.current = transactions;

  useEffect(() => {
    function updateFloatingAddVisibility() {
      const buttonEl = addButtonRef.current;
      if (!buttonEl) return;
      const headerEl = document.querySelector("header");
      const stickyHeaderBottom = headerEl ? headerEl.getBoundingClientRect().bottom : 0;
      setShowFloatingAdd(
        shouldShowFloatingAddButton(buttonEl.getBoundingClientRect().bottom, stickyHeaderBottom)
      );
    }

    updateFloatingAddVisibility();
    window.addEventListener("scroll", updateFloatingAddVisibility, { passive: true });
    window.addEventListener("resize", updateFloatingAddVisibility);
    return () => {
      window.removeEventListener("scroll", updateFloatingAddVisibility);
      window.removeEventListener("resize", updateFloatingAddVisibility);
    };
  }, []);

  useEffect(() => {
    if (prevMonthRef.current === month) return;
    prevMonthRef.current = month;

    const nextDefault = getDefaultTimelineRange(month);
    const merged = mergeTimelineRanges(targetRangeRef.current, nextDefault);
    if (merged.expandedDirection !== null) {
      setRangeTransactions((prev) => prev ?? transactionsRef.current);
      void fetchRange(merged.fromMonth, merged.toMonth, merged.expandedDirection);
    }
  }, [month]);

  const isExpanded =
    fromMonth !== defaultRange.fromMonth || toMonth !== defaultRange.toMonth;

  async function fetchRange(
    nextFrom: string,
    nextTo: string,
    direction: "next" | "prev" | null
  ) {
    const requestId = ++requestIdRef.current;
    targetRangeRef.current = { fromMonth: nextFrom, toMonth: nextTo };
    if (direction !== null) {
      setLoadingDirection(direction);
    }
    setLoadError(null);
    try {
      const txs = await api.getTransactions({ fromMonth: nextFrom, toMonth: nextTo });
      if (requestId !== requestIdRef.current) return;
      setFromMonth(nextFrom);
      setToMonth(nextTo);
      setRangeTransactions(txs);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      targetRangeRef.current = loadedRangeRef.current;
      setLoadError(err instanceof Error ? err.message : "Failed to load transactions");
    } finally {
      if (requestId === requestIdRef.current) {
        setLoadingDirection(null);
      }
    }
  }

  function handleLoadNextMonth() {
    void fetchRange(fromMonth, shiftMonth(toMonth, 1), "next");
  }

  function handleLoadPreviousMonth() {
    void fetchRange(shiftMonth(fromMonth, -1), toMonth, "prev");
  }

  function handleResetRange() {
    const nextDefault = getDefaultTimelineRange(month);
    requestIdRef.current += 1;
    targetRangeRef.current = nextDefault;
    setFromMonth(nextDefault.fromMonth);
    setToMonth(nextDefault.toMonth);
    setRangeTransactions(null);
    setLoadingDirection(null);
    setLoadError(null);
  }

  async function handleMutated() {
    const tasks: Array<Promise<unknown>> = [Promise.resolve(onChanged())];
    if (isExpanded) {
      tasks.push(fetchRange(fromMonth, toMonth, null));
    }
    await Promise.all(tasks);
  }

  async function handleDelete(id: string) {
    await api.deleteTransaction(id);
    if (editingTx?.id === id) {
      setEditingTx(null);
    }
    await handleMutated();
  }

  async function handleSkipRecurring(tx: Transaction) {
    if (!tx.recurring_expense_id || !tx.recurring_occurrence_id) return;
    await api.skipRecurringOccurrence(tx.recurring_expense_id, tx.recurring_occurrence_id);
    await handleMutated();
  }

  async function handleUnconfirmRecurring(tx: Transaction) {
    if (!tx.recurring_expense_id || !tx.recurring_occurrence_id) return;
    await api.unconfirmRecurringOccurrence(tx.recurring_expense_id, tx.recurring_occurrence_id);
    await handleMutated();
  }

  async function handleUnsettleRecurring(tx: Transaction) {
    if (!tx.recurring_expense_id || !tx.recurring_occurrence_id) return;
    await api.unsettleRecurringOccurrence(tx.recurring_expense_id, tx.recurring_occurrence_id);
    await handleMutated();
  }

  async function handleUnsettleTransaction(tx: Transaction) {
    await api.unsettleTransaction(tx.id);
    await handleMutated();
  }

  const selectedFilterCard = cards.find((c) => c.id === filterCardId);
  const filteringSpecificCard = Boolean(selectedFilterCard);

  const activeTransactions =
    isExpanded && rangeTransactions !== null ? rangeTransactions : transactions;

  const baseFilteredTransactions = activeTransactions.filter((t) => {
    if (filterType !== "all" && t.type !== filterType) return false;
    if (filterStatus === "unsettled") {
      if (!t.is_unsettled) return false;
    } else if (filterStatus !== "all" && t.reconciliation_status !== filterStatus) {
      return false;
    }
    if (filterCardId === "unassigned" && t.card_id !== null) return false;
    if (filterCardId !== "all" && filterCardId !== "unassigned" && t.card_id !== filterCardId) {
      return false;
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        t.description.toLowerCase().includes(q) ||
        t.merchant.toLowerCase().includes(q) ||
        (t.category_name ?? "").toLowerCase().includes(q) ||
        (t.card_name ?? "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const categoryCounts = new Map<string, number>();
  for (const tx of baseFilteredTransactions) {
    const key = getTransactionCategoryFilterKey(tx);
    categoryCounts.set(key, (categoryCounts.get(key) ?? 0) + 1);
  }

  const categoryById = new Map(categories.map((c) => [c.id, c]));

  const monthsDescending = getMonthsDescending(fromMonth, toMonth);
  const monthGroups = groupTransactionsByMonth(
    baseFilteredTransactions,
    monthsDescending,
    excludedCategoryIds
  );
  const nextMonthToLoad = shiftMonth(toMonth, 1);
  const prevMonthToLoad = shiftMonth(fromMonth, -1);

  return (
    <div className="space-y-6">
      {/* Expanding Timeline Assistant */}
      <TimelineAssistantBar
        month={month}
        fromMonth={fromMonth}
        toMonth={toMonth}
        transactions={activeTransactions}
        categories={categories}
        cards={cards}
        settings={settings}
        onChanged={handleMutated}
      />

      {/* Filters & Ledger */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-2xl border-b border-slate-200 dark:border-slate-800 p-4">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400 dark:text-slate-500" />
            <input
              type="text"
              placeholder="Search description, merchant, category..."
              value={search}
              onChange={(e) => onFilterChange({ txSearch: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 pl-9 pr-3 py-1.5 text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <CategoryExcludeFilter
              categories={categories}
              excludedCategoryIds={excludedCategoryIds}
              categoryCounts={categoryCounts}
              onChange={(nextExcludedIds) =>
                onFilterChange({ txExcludedCategoryIds: nextExcludedIds })
              }
            />

            <select
              value={filterType}
              onChange={(e) => onFilterChange({ txType: e.target.value as TxTypeFilter })}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
            >
              <option value="all">All types</option>
              <option value="expense">Expenses</option>
              <option value="income">Income</option>
            </select>

            <select
              value={filterStatus}
              onChange={(e) => onFilterChange({ txStatus: e.target.value as TxStatusFilter })}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
            >
              <option value="all">All statuses</option>
              <option value="matched">Bank Matched</option>
              <option value="unmatched">Unmatched</option>
              <option value="unsettled">Unsettled Expenses</option>
            </select>

            <select
              value={filterCardId}
              onChange={(e) => onFilterChange({ txCardId: e.target.value })}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
            >
              <option value="all">All cards &amp; wallet</option>
              <option value="unassigned">Cash Wallet</option>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <button
              ref={addButtonRef}
              type="button"
              onClick={() => setAddingTx(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 transition"
            >
              <Plus className="h-4 w-4" />
              Add Transaction
            </button>
          </div>
        </div>

        {excludedCategoryIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 px-4 py-2 text-xs">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">
              <EyeOff className="h-3.5 w-3.5" />
              Hidden from view (balances unchanged):
            </span>
            {excludedCategoryIds.map((id) => {
              const cat = categoryById.get(id);
              const label =
                id === UNCATEGORIZED_CATEGORY_FILTER_ID
                  ? "Uncategorized"
                  : (cat?.name ?? id);
              const color =
                id === UNCATEGORIZED_CATEGORY_FILTER_ID
                  ? "#64748b"
                  : (cat?.color ?? "#64748b");
              return (
                <span
                  key={id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 pl-2 pr-1 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-200"
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <span>{label}</span>
                  <button
                    type="button"
                    aria-label={`Show ${label} again`}
                    onClick={() =>
                      onFilterChange({
                        txExcludedCategoryIds: excludedCategoryIds.filter((x) => x !== id),
                      })
                    }
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200 transition"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })}
            <button
              type="button"
              onClick={() => onFilterChange({ txExcludedCategoryIds: [] })}
              className="ml-auto text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              Clear all
            </button>
          </div>
        )}

        {/* Next Period Timeline Bar */}
        <div className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 px-4 py-2.5 grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2">
          <div className="flex items-center justify-center sm:justify-start min-h-0">
            {loadError && (
              <span className="text-xs text-rose-600 dark:text-rose-400">{loadError}</span>
            )}
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              disabled={loadingDirection !== null}
              onClick={handleLoadNextMonth}
              className="w-full sm:w-96 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:pointer-events-none transition shadow-2xs"
            >
              {loadingDirection === "next" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
              )}
              Load next month ({formatMonthLabel(nextMonthToLoad)})
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-center sm:justify-end gap-2.5 text-xs text-slate-500 dark:text-slate-400">
            <span>
              {formatMonthLabel(fromMonth)} – {formatMonthLabel(toMonth)} ·{" "}
              {monthsDescending.length} months
            </span>
            {isExpanded && (
              <button
                type="button"
                onClick={handleResetRange}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition"
              >
                <RotateCcw className="h-3 w-3" />
                Reset range
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="px-4 py-3 whitespace-nowrap">Date</th>
                <th className="px-4 py-3 whitespace-nowrap">Description</th>
                <th className="px-4 py-3 whitespace-nowrap">Category</th>
                <th className="px-4 py-3 whitespace-nowrap">Card</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Original</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Total (RON)</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">
                  {selectedFilterCard ? "Card Balance (RON)" : "Balance (RON)"}
                </th>
                <th className="px-4 py-3 text-center whitespace-nowrap">Bank</th>
                <th className="px-4 py-3 whitespace-nowrap" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {monthGroups.map((group) => (
                <Fragment key={group.month}>
                  <tr
                    className="bg-slate-50/90 dark:bg-slate-800/50 border-y border-slate-200/70 dark:border-slate-700/70"
                  >
                    <td colSpan={9} className="px-4 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold tracking-wide text-slate-700 dark:text-slate-200">
                            {formatMonthLabel(group.month)}
                          </span>
                          {monthsDescending.length > 1 && group.month === month && (
                            <span className="rounded-full bg-indigo-100 dark:bg-indigo-950/70 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                              Selected
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400 dark:text-slate-500">
                            {group.hiddenCount > 0
                              ? `${group.transactions.length} of ${group.totalCount} ${
                                  group.totalCount === 1 ? "item" : "items"
                                } (${group.hiddenCount} hidden)`
                              : `${group.transactions.length} ${
                                  group.transactions.length === 1 ? "item" : "items"
                                }`}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-xs font-semibold tabular-nums">
                          {group.incomeRon > 0 && (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +{formatRon(group.incomeRon)}
                            </span>
                          )}
                          {group.expenseRon > 0 && (
                            <span className="text-slate-700 dark:text-slate-300">
                              -{formatRon(group.expenseRon)}
                            </span>
                          )}
                          {group.unsettledExpenseRon > 0 && (
                            <span
                              className="rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300"
                              title="Billed expenses not yet deducted from balance"
                            >
                              {formatRon(group.unsettledExpenseRon)} unsettled
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                  {group.transactions.length === 0 ? (
                    <tr key={`empty-${group.month}`}>
                      <td
                        colSpan={9}
                        className="px-4 py-6 text-center text-xs text-slate-400 dark:text-slate-500"
                      >
                        {group.hiddenCount > 0
                          ? `All ${group.hiddenCount} ${
                              group.hiddenCount === 1 ? "transaction" : "transactions"
                            } for ${formatMonthLabel(group.month)} hidden by excluded categories.`
                          : `No transactions found for ${formatMonthLabel(group.month)}.`}
                      </td>
                    </tr>
                  ) : (
                    group.transactions.map((tx) => {
                      const displayedBalanceRaw = filteringSpecificCard
                        ? tx.card_balance_after_ron
                        : tx.balance_after_ron;
                      const hasDisplayedBalance =
                        displayedBalanceRaw !== null && displayedBalanceRaw !== undefined;
                      const balanceAfter =
                        hasDisplayedBalance && Math.abs(displayedBalanceRaw) < 0.0001
                          ? 0
                          : (displayedBalanceRaw ?? 0);
                      const isPlanned = Boolean(tx.is_planned);
                      const isDelayed = tx.loan_installment_status === "delayed";
                      const isUnsettled = Boolean(tx.is_unsettled);
                      const isSimulatedRecurring = Boolean(isPlanned && tx.recurring_expense_id);
                      const isUnsettledRecurring = Boolean(isUnsettled && tx.recurring_expense_id);
                      const isUnsettledTransaction = Boolean(isUnsettled && !tx.recurring_expense_id);
                      const isSettledRecurring = Boolean(
                        !isPlanned && !isUnsettled && tx.recurring_expense_id
                      );
                      const postponeInfo = getTimelinePostponeInfo(tx);
                      return (
                        <tr
                          key={tx.id}
                          className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/60 ${
                            isUnsettled
                              ? "bg-amber-50/30 dark:bg-amber-950/15"
                              : isPlanned
                                ? "bg-indigo-50/25 dark:bg-indigo-950/15"
                                : ""
                          }`}
                        >
                          <td className="px-4 py-3 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400">
                            <div>{tx.date}</div>
                            {isDelayed && tx.loan_scheduled_due_date && (
                              <div className="text-[10px] text-amber-600 dark:text-amber-400">
                                was {tx.loan_scheduled_due_date}
                              </div>
                            )}
                            {isSettledRecurring &&
                              tx.recurring_billed_date &&
                              tx.recurring_billed_date !== tx.date && (
                                <div className="text-[10px] text-slate-400 dark:text-slate-500">
                                  billed {tx.recurring_billed_date}
                                </div>
                              )}
                            {!isPlanned &&
                              !isUnsettled &&
                              !tx.recurring_expense_id &&
                              tx.billed_date &&
                              tx.billed_date !== tx.date && (
                                <div className="text-[10px] text-slate-400 dark:text-slate-500">
                                  billed {tx.billed_date}
                                </div>
                              )}
                          </td>
                          <td className="px-4 py-3 min-w-[220px] max-w-[360px]">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {tx.description}
                            </div>
                            <div className="text-xs text-slate-400 dark:text-slate-500 flex flex-wrap items-center gap-2">
                              {tx.merchant && <span>{tx.merchant}</span>}
                              {isSimulatedRecurring ? (
                                <>
                                  <span className="uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300">
                                    Simulated
                                  </span>
                                  {Boolean(tx.recurring_is_variable) && (
                                    <span className="uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300">
                                      Variable
                                    </span>
                                  )}
                                </>
                              ) : isUnsettledRecurring ? (
                                <span className="inline-flex items-center gap-1 uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300">
                                  <Clock className="h-2.5 w-2.5" />
                                  Billed · Unsettled
                                </span>
                              ) : isUnsettledTransaction ? (
                                <span className="inline-flex items-center gap-1 uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300">
                                  <Clock className="h-2.5 w-2.5" />
                                  Unsettled
                                </span>
                              ) : isPlanned ? (
                                <span
                                  className={`uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold ${
                                    isDelayed
                                      ? "bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300"
                                      : "bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300"
                                  }`}
                                >
                                  {isDelayed ? "Delayed Loan" : "Scheduled Loan"}
                                </span>
                              ) : isSettledRecurring ? (
                                <span className="inline-flex items-center gap-1 uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300">
                                  <Lock className="h-2.5 w-2.5" />
                                  {tx.type === "income" ? "Received" : "Settled"}
                                </span>
                              ) : (
                                <span className="uppercase text-[10px] rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-slate-600 dark:text-slate-300">
                                  {tx.source}
                                </span>
                              )}
                              {postponeInfo.applicable &&
                                (postponeInfo.canBePostponed ? (
                                  <span
                                    className="uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300"
                                    title={
                                      postponeInfo.maxPostponeDays
                                        ? `Can be postponed/delayed by up to ${postponeInfo.maxPostponeDays} ${
                                            postponeInfo.maxPostponeDays === 1 ? "day" : "days"
                                          }${postponeInfo.latestAllowedDate ? ` (latest ${postponeInfo.latestAllowedDate})` : ""}`
                                        : "Can be postponed/delayed"
                                    }
                                  >
                                    Can postpone
                                    {postponeInfo.maxPostponeDays
                                      ? ` · ≤${postponeInfo.maxPostponeDays}d`
                                      : ""}
                                  </span>
                                ) : (
                                  <span
                                    className="uppercase text-[10px] rounded px-1.5 py-0.5 font-medium bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400"
                                    title="Marked as cannot be postponed/delayed"
                                  >
                                    Cannot postpone
                                  </span>
                                ))}
                              {tx.recurring_expense_id && (
                                <a
                                  href={hrefForRecurring(tx.recurring_expense_id)}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      onOpenRecurring(tx.recurring_expense_id!);
                                    }
                                  }}
                                  className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                                >
                                  View recurring
                                </a>
                              )}
                              {tx.loan_id && (
                                <a
                                  href={hrefForLoan(tx.loan_id)}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      onOpenLoan(tx.loan_id!);
                                    }
                                  }}
                                  className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                                >
                                  View loan
                                </a>
                              )}
                              {tx.personal_loan_id && (
                                <>
                                  <span
                                    className={`uppercase text-[10px] rounded px-1.5 py-0.5 font-semibold ${
                                      tx.personal_loan_payment_id
                                        ? "bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300"
                                        : tx.personal_loan_direction === "lent"
                                          ? "bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300"
                                          : "bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300"
                                    }`}
                                  >
                                    {tx.personal_loan_payment_id
                                      ? "Repayment"
                                      : tx.personal_loan_direction === "lent"
                                        ? "Lent"
                                        : "Borrowed"}
                                  </span>
                                  {hrefForPersonalLoan && onOpenPersonalLoan && (
                                    <a
                                      href={hrefForPersonalLoan(tx.personal_loan_id)}
                                      onClick={(e) => {
                                        if (isPlainLeftClick(e)) {
                                          e.preventDefault();
                                          onOpenPersonalLoan(tx.personal_loan_id!);
                                        }
                                      }}
                                      className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                                    >
                                      View IOU
                                    </a>
                                  )}
                                </>
                              )}
                              {tx.receipt_item_count ? (
                                tx.receipt_id ? (
                                  <a
                                    href={hrefForReceipt(tx.receipt_id)}
                                    onClick={(e) => {
                                      if (isPlainLeftClick(e)) {
                                        e.preventDefault();
                                        onOpenReceipt(tx.receipt_id!);
                                      }
                                    }}
                                    className="text-indigo-600 dark:text-indigo-400 hover:underline"
                                  >
                                    {tx.receipt_item_count} receipt items
                                  </a>
                                ) : (
                                  <span className="text-indigo-600 dark:text-indigo-400">
                                    {tx.receipt_item_count} receipt items
                                  </span>
                                )
                              ) : null}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: tx.category_color ?? "#64748b" }}
                              />
                              {tx.category_name ?? "Uncategorized"}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {tx.card_name ? (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:text-slate-200">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: tx.card_color ?? "#6366f1" }}
                                />
                                {tx.card_name}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                                <Wallet className="h-3 w-3" />
                                Cash Wallet
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap text-xs text-slate-600 dark:text-slate-400">
                            <div>
                              {tx.original_amount.toFixed(2)} {tx.original_currency}
                            </div>
                            {tx.commission_ron > 0 && (
                              <div
                                className="text-[10px] font-medium text-rose-600 dark:text-rose-400 tabular-nums"
                                title="Commission"
                              >
                                +{formatRon(tx.commission_ron)}
                              </div>
                            )}
                            {tx.original_currency !== "RON" && (
                              <div
                                className="text-[10px] text-slate-400 dark:text-slate-500 flex flex-col items-end gap-0.5"
                                title={
                                  tx.exchange_rate_date
                                    ? `Closest ${tx.exchange_rate_source === "bnr" ? "BNR" : "ref"} rate from ${tx.exchange_rate_date}`
                                    : tx.exchange_rate_source === "bank"
                                      ? "Bank settled FX rate"
                                      : tx.exchange_rate_source === "custom"
                                        ? "Custom transaction FX rate"
                                        : "Reference FX rate"
                                }
                              >
                                <div className="flex items-center justify-end gap-1">
                                  <span>@{tx.exchange_rate}</span>
                                  {isPlanned && tx.wallet_coverage_status === "covered" ? (
                                    <span className="rounded bg-emerald-100 dark:bg-emerald-950/60 px-1.5 py-0.2 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      {tx.original_currency} Wallet
                                    </span>
                                  ) : isPlanned && tx.wallet_coverage_status === "partial" ? (
                                    <span className="rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.2 text-[9px] font-semibold text-amber-700 dark:text-amber-300">
                                      Partial Wallet
                                    </span>
                                  ) : isPlanned && tx.wallet_coverage_status === "none" ? (
                                    <span className="rounded bg-indigo-100/80 dark:bg-indigo-950/60 px-1.5 py-0.2 text-[9px] font-semibold text-indigo-700 dark:text-indigo-300">
                                      Auto FX{tx.exchange_rate_date ? ` (${tx.exchange_rate_date})` : ""}
                                    </span>
                                  ) : tx.exchange_rate_source === "bnr" ? (
                                    <span className="rounded bg-emerald-100/80 dark:bg-emerald-950/60 px-1 py-0.2 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      BNR
                                    </span>
                                  ) : tx.exchange_rate_source === "custom" ? (
                                    <span className="rounded bg-amber-100/80 dark:bg-amber-950/60 px-1 py-0.2 text-[9px] font-semibold text-amber-700 dark:text-amber-300">
                                      Custom
                                    </span>
                                  ) : tx.exchange_rate_source === "bank" ? (
                                    <span className="rounded bg-indigo-100/80 dark:bg-indigo-950/60 px-1 py-0.2 text-[9px] font-semibold text-indigo-700 dark:text-indigo-300">
                                      Bank
                                    </span>
                                  ) : null}
                                </div>
                                {isPlanned && tx.wallet_coverage_status === "partial" && (
                                  <span className="text-[9px] text-amber-700 dark:text-amber-300">
                                    {tx.wallet_covered_amount?.toFixed(2)} {tx.original_currency} wallet +{" "}
                                    {tx.wallet_uncovered_amount?.toFixed(2)} {tx.original_currency} FX
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td
                            className={`px-4 py-3 text-right whitespace-nowrap font-semibold ${
                              isUnsettled
                                ? "text-amber-700 dark:text-amber-300"
                                : tx.type === "income"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-slate-900 dark:text-slate-100"
                            }`}
                          >
                            {isPlanned &&
                            tx.original_currency !== "RON" &&
                            tx.wallet_coverage_status === "covered" ? (
                              <div>
                                <div className="text-emerald-700 dark:text-emerald-300">
                                  -{formatCurrency(tx.original_amount, tx.original_currency)}
                                </div>
                                <div className="text-[10px] font-normal text-slate-400 dark:text-slate-500">
                                  ≈ {formatRon(tx.total_ron)}
                                </div>
                              </div>
                            ) : isPlanned &&
                              tx.original_currency !== "RON" &&
                              tx.wallet_coverage_status === "partial" ? (
                              <div>
                                <div>
                                  -{formatCurrency(tx.wallet_covered_amount ?? 0, tx.original_currency)} +{" "}
                                  {formatRon(tx.uncovered_ron ?? 0)}
                                </div>
                                <div className="text-[10px] font-normal text-slate-400 dark:text-slate-500">
                                  Full equiv: {formatRon(tx.total_ron)}
                                </div>
                              </div>
                            ) : (
                              <>
                                {tx.type === "income" ? "+" : "-"}
                                {formatRon(tx.total_ron)}
                              </>
                            )}
                          </td>
                          <td
                            className={`px-4 py-3 text-right whitespace-nowrap font-semibold tabular-nums ${
                              !hasDisplayedBalance
                                ? "text-slate-400 dark:text-slate-500 font-normal"
                                : balanceAfter < 0
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-slate-800 dark:text-slate-200"
                            }`}
                          >
                            {hasDisplayedBalance ? (
                              formatRon(balanceAfter)
                            ) : (
                              <span
                                title={
                                  isUnsettled
                                    ? "Unsettled — excluded from balance until settled"
                                    : "Benefit card — excluded from liquid balance"
                                }
                              >
                                —
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-center whitespace-nowrap">
                            {isSimulatedRecurring ? (
                              <span className="inline-flex items-center gap-1 text-xs text-indigo-600 dark:text-indigo-400 font-medium">
                                <CalendarClock className="h-3.5 w-3.5" /> Simulated
                              </span>
                            ) : isUnsettled ? (
                              <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400 font-medium">
                                <Clock className="h-3.5 w-3.5" /> Unsettled
                              </span>
                            ) : isPlanned ? (
                              <span className="inline-flex items-center gap-1 text-xs text-indigo-600 dark:text-indigo-400 font-medium">
                                <CalendarClock className="h-3.5 w-3.5" /> Planned
                              </span>
                            ) : tx.reconciliation_status === "matched" ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Matched
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                                <Clock className="h-3.5 w-3.5" /> Pending
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            {isSimulatedRecurring && tx.recurring_expense_id && tx.recurring_occurrence_id ? (
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleSkipRecurring(tx)}
                                  title="Skip this occurrence"
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <SkipForward className="h-3 w-3" />
                                  Skip
                                </button>
                                {tx.type === "expense" && postponeInfo.canBePostponed && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmRecurringSettleNow(false);
                                      setConfirmRecurringTx(tx);
                                    }}
                                    title="Postpone settlement (mark as unsettled)"
                                    className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                                  >
                                    <CalendarClock className="h-3 w-3" />
                                    Postpone
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmRecurringSettleNow(true);
                                    setConfirmRecurringTx(tx);
                                  }}
                                  title={
                                    tx.type === "income"
                                      ? "Adjust amount & confirm as received"
                                      : "Adjust amount & confirm as billed"
                                  }
                                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Confirm
                                </button>
                              </div>
                            ) : isPlanned && tx.loan_id && tx.loan_installment_id ? (
                              <div className="inline-flex items-center justify-end gap-1">
                                {(isDelayed || postponeInfo.canBePostponed) && (
                                  <button
                                    type="button"
                                    onClick={() => setDelayTx(tx)}
                                    title="Delay / reschedule installment"
                                    className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                                  >
                                    <CalendarClock className="h-3 w-3" />
                                    Delay
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setPayTx(tx)}
                                  title="Mark installment paid"
                                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Pay
                                </button>
                              </div>
                            ) : isUnsettledRecurring && tx.recurring_expense_id && tx.recurring_occurrence_id ? (
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => setSettleRecurringTx(tx)}
                                  title="Settle bill & deduct from balance"
                                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Settle
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditBillRecurringTx(tx)}
                                  title="Edit billed amount or date"
                                  aria-label={`Edit ${tx.description}`}
                                  className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-600 dark:hover:text-indigo-400"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleUnconfirmRecurring(tx)}
                                  title="Revert to simulated"
                                  aria-label={`Revert ${tx.description}`}
                                  className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-amber-50 dark:hover:bg-amber-950/60 hover:text-amber-600 dark:hover:text-amber-400"
                                >
                                  <RotateCcw className="h-4 w-4" />
                                </button>
                              </div>
                            ) : isUnsettledTransaction ? (
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => setSettleTx(tx)}
                                  title="Settle expense & deduct from balance"
                                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Settle
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingTx(tx)}
                                  title="Edit transaction"
                                  aria-label={`Edit ${tx.description}`}
                                  className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-600 dark:hover:text-indigo-400"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDelete(tx.id)}
                                  title="Delete transaction"
                                  aria-label={`Delete ${tx.description}`}
                                  className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center justify-end gap-1">
                                {tx.type === "expense" && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (tx.recurring_expense_id && tx.recurring_occurrence_id) {
                                        void handleUnsettleRecurring(tx);
                                      } else {
                                        void handleUnsettleTransaction(tx);
                                      }
                                    }}
                                    title="Mark as unsettled (postpone settlement)"
                                    aria-label={`Unsettle ${tx.description}`}
                                    className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-amber-50 dark:hover:bg-amber-950/60 hover:text-amber-600 dark:hover:text-amber-400"
                                  >
                                    <CalendarClock className="h-4 w-4" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setEditingTx(tx)}
                                  title="Edit transaction"
                                  aria-label={`Edit ${tx.description}`}
                                  className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-600 dark:hover:text-indigo-400"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDelete(tx.id)}
                                  title="Delete transaction"
                                  aria-label={`Delete ${tx.description}`}
                                  className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>

        {/* Previous Period Timeline Bar */}
        <div className="rounded-b-2xl border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 px-4 py-2.5 flex items-center justify-center">
          <button
            type="button"
            disabled={loadingDirection !== null}
            onClick={handleLoadPreviousMonth}
            className="w-full sm:w-96 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:pointer-events-none transition shadow-2xs"
          >
            {loadingDirection === "prev" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
            )}
            Load previous month ({formatMonthLabel(prevMonthToLoad)})
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setAddingTx(true)}
        aria-label="Add Transaction"
        title="Add Transaction"
        aria-hidden={!showFloatingAdd}
        tabIndex={showFloatingAdd ? 0 : -1}
        className={`fixed bottom-6 right-6 z-40 inline-flex h-12 w-12 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg shadow-indigo-600/25 dark:shadow-indigo-950/60 hover:bg-indigo-500 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:focus-visible:outline-indigo-400 transition-all duration-200 ${
          showFloatingAdd
            ? "opacity-100 translate-y-0 scale-100"
            : "opacity-0 translate-y-2 scale-95 pointer-events-none"
        }`}
      >
        <Plus className="h-6 w-6" />
      </button>

      {addingTx && (
        <TransactionModal
          key={`add-${month}`}
          defaultMonth={month}
          categories={categories}
          cards={cards}
          fxRates={fxRates}
          onClose={() => setAddingTx(false)}
          onSaved={() => {
            setAddingTx(false);
            void handleMutated();
          }}
        />
      )}

      {editingTx && (
        <TransactionModal
          key={editingTx.id}
          transaction={editingTx}
          categories={categories}
          cards={cards}
          fxRates={fxRates}
          onClose={() => setEditingTx(null)}
          onSaved={() => {
            setEditingTx(null);
            void handleMutated();
          }}
        />
      )}

      {delayTx && delayTx.loan_id && delayTx.loan_installment_id && (
        <DelayLoanInstallmentDialog
          loanId={delayTx.loan_id}
          installmentId={delayTx.loan_installment_id}
          loanName={loans.find((l) => l.id === delayTx.loan_id)?.name ?? delayTx.description}
          currency={delayTx.original_currency}
          installmentNumber={delayTx.loan_installment_number ?? 1}
          scheduledDueDate={delayTx.loan_scheduled_due_date ?? delayTx.date}
          currentEffectiveDueDate={delayTx.date}
          totalAmount={
            delayTx.exchange_rate > 0
              ? Math.round((delayTx.total_ron / delayTx.exchange_rate) * 100) / 100
              : delayTx.original_amount
          }
          isDelayed={delayTx.loan_installment_status === "delayed"}
          maxPostponeDays={delayTx.can_be_postponed ? (delayTx.max_postpone_days ?? null) : null}
          initialNotes={delayTx.notes}
          onClose={() => setDelayTx(null)}
          onSaved={() => {
            setDelayTx(null);
            void handleMutated();
          }}
        />
      )}

      {payTx && payTx.loan_id && payTx.loan_installment_id && (
        <PayLoanInstallmentDialog
          loanId={payTx.loan_id}
          installmentId={payTx.loan_installment_id}
          loanName={loans.find((l) => l.id === payTx.loan_id)?.name ?? payTx.description}
          currency={payTx.original_currency}
          installmentNumber={payTx.loan_installment_number ?? 1}
          effectiveDueDate={payTx.date}
          principalAmount={payTx.original_amount}
          interestAmount={0}
          feeAmount={
            payTx.exchange_rate > 0
              ? Math.round((payTx.commission_ron / payTx.exchange_rate) * 100) / 100
              : 0
          }
          defaultCardId={payTx.card_id}
          defaultCategoryId={payTx.category_id}
          cards={cards}
          categories={categories}
          fxRates={fxRates}
          onClose={() => setPayTx(null)}
          onSaved={() => {
            setPayTx(null);
            void handleMutated();
          }}
        />
      )}

      {confirmRecurringTx &&
        confirmRecurringTx.recurring_expense_id &&
        confirmRecurringTx.recurring_occurrence_id && (
          <ConfirmRecurringDialog
            initialSettleNow={confirmRecurringSettleNow}
            recurringId={confirmRecurringTx.recurring_expense_id}
            occurrenceId={confirmRecurringTx.recurring_occurrence_id}
            flowType={confirmRecurringTx.type}
            name={confirmRecurringTx.description}
            merchant={confirmRecurringTx.merchant}
            periodMonth={
              confirmRecurringTx.recurring_period_month ?? confirmRecurringTx.date.slice(0, 7)
            }
            dueDate={confirmRecurringTx.date}
            configuredAmount={confirmRecurringTx.original_amount}
            currency={confirmRecurringTx.original_currency}
            isVariable={Boolean(confirmRecurringTx.recurring_is_variable)}
            defaultCardId={confirmRecurringTx.card_id}
            defaultCategoryId={confirmRecurringTx.category_id}
            canBePostponed={Boolean(confirmRecurringTx.can_be_postponed)}
            maxPostponeDays={
              confirmRecurringTx.can_be_postponed
                ? (confirmRecurringTx.max_postpone_days ?? null)
                : null
            }
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setConfirmRecurringTx(null)}
            onSaved={() => {
              setConfirmRecurringTx(null);
              void handleMutated();
            }}
          />
        )}

      {editBillRecurringTx &&
        editBillRecurringTx.recurring_expense_id &&
        editBillRecurringTx.recurring_occurrence_id && (
          <ConfirmRecurringDialog
            mode="edit_bill"
            recurringId={editBillRecurringTx.recurring_expense_id}
            occurrenceId={editBillRecurringTx.recurring_occurrence_id}
            flowType={editBillRecurringTx.type}
            name={editBillRecurringTx.description}
            merchant={editBillRecurringTx.merchant}
            periodMonth={
              editBillRecurringTx.recurring_period_month ?? editBillRecurringTx.date.slice(0, 7)
            }
            dueDate={editBillRecurringTx.date}
            configuredAmount={editBillRecurringTx.original_amount}
            currency={editBillRecurringTx.original_currency}
            isVariable={Boolean(editBillRecurringTx.recurring_is_variable)}
            defaultCardId={editBillRecurringTx.card_id}
            defaultCategoryId={editBillRecurringTx.category_id}
            initialBilledAmount={editBillRecurringTx.original_amount}
            initialBilledDate={editBillRecurringTx.recurring_billed_date ?? editBillRecurringTx.date}
            initialCardId={editBillRecurringTx.card_id}
            initialCategoryId={editBillRecurringTx.category_id}
            initialCommissionRon={editBillRecurringTx.commission_ron}
            initialNotes={editBillRecurringTx.notes}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setEditBillRecurringTx(null)}
            onSaved={() => {
              setEditBillRecurringTx(null);
              void handleMutated();
            }}
          />
        )}

      {settleRecurringTx &&
        settleRecurringTx.recurring_expense_id &&
        settleRecurringTx.recurring_occurrence_id && (
          <SettleRecurringDialog
            recurringId={settleRecurringTx.recurring_expense_id}
            occurrenceId={settleRecurringTx.recurring_occurrence_id}
            name={settleRecurringTx.description}
            merchant={settleRecurringTx.merchant}
            periodMonth={
              settleRecurringTx.recurring_period_month ?? settleRecurringTx.date.slice(0, 7)
            }
            billedDate={settleRecurringTx.recurring_billed_date ?? settleRecurringTx.date}
            billedAmount={settleRecurringTx.original_amount}
            currency={settleRecurringTx.original_currency}
            defaultCardId={settleRecurringTx.card_id}
            defaultCategoryId={settleRecurringTx.category_id}
            initialCommissionRon={settleRecurringTx.commission_ron}
            initialNotes={settleRecurringTx.notes}
            maxPostponeDays={
              settleRecurringTx.can_be_postponed
                ? (settleRecurringTx.max_postpone_days ?? null)
                : null
            }
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setSettleRecurringTx(null)}
            onSaved={() => {
              setSettleRecurringTx(null);
              void handleMutated();
            }}
          />
        )}
      {settleTx && (
        <SettleTransactionDialog
          transaction={settleTx}
          cards={cards}
          categories={categories}
          fxRates={fxRates}
          onClose={() => setSettleTx(null)}
          onSaved={() => {
            setSettleTx(null);
            void handleMutated();
          }}
        />
      )}
    </div>
  );
}
