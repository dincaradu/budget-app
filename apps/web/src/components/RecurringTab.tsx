import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  Lock,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  SkipForward,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { api, formatRon } from "../api";
import { isPlainLeftClick } from "../router";
import type {
  Card,
  Category,
  FxRate,
  RecurringExpense,
  RecurringExpenseDetail,
  RecurringFlowType,
  RecurringOccurrence,
  SettingsStatus,
} from "../types";
import { RecurringAssistantBar } from "./RecurringAssistantBar";
import {
  ConfirmRecurringDialog,
  FREQUENCY_LABELS,
  getRecurringSubtypeLabel,
  RECURRING_INCOME_TYPE_OPTIONS,
  RECURRING_TYPE_OPTIONS,
  RecurringFormModal,
  SettleRecurringDialog,
} from "./RecurringModals";

type OccurrenceFilter = "all" | "simulated" | "unsettled" | "settled" | "skipped";

/** Recurring income & expenses manager with month-by-month simulation and confirmed-occurrence locking. */
export function RecurringTab({
  month,
  recurringExpenses,
  cards,
  categories,
  fxRates,
  settings,
  selectedRecurringId,
  hrefForRecurring,
  onSelectRecurring,
  onChanged,
}: {
  month: string;
  recurringExpenses: RecurringExpense[];
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  settings?: SettingsStatus | null;
  selectedRecurringId: string | null;
  hrefForRecurring: (recurringId: string) => string;
  onSelectRecurring: (recurringId: string | null) => void;
  onChanged: () => void | Promise<void>;
}) {
  const [detail, setDetail] = useState<RecurringExpenseDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [occurrenceFilter, setOccurrenceFilter] = useState<OccurrenceFilter>("all");

  const [search, setSearch] = useState("");
  const [flowFilter, setFlowFilter] = useState<"all" | RecurringFlowType>("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [variabilityFilter, setVariabilityFilter] = useState<"all" | "fixed" | "variable">("all");
  const [activeFilter, setActiveFilter] = useState<"all" | "active" | "paused">("all");

  const [creatingType, setCreatingType] = useState<RecurringFlowType | null>(null);
  const [editingRule, setEditingRule] = useState<RecurringExpense | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{
    rule: RecurringExpense;
    occurrence: RecurringOccurrence;
  } | null>(null);
  const [confirmSettleNow, setConfirmSettleNow] = useState(true);
  const [editBillTarget, setEditBillTarget] = useState<{
    rule: RecurringExpense;
    occurrence: RecurringOccurrence;
  } | null>(null);
  const [settleTarget, setSettleTarget] = useState<{
    rule: RecurringExpense;
    occurrence: RecurringOccurrence;
  } | null>(null);

  const loadDetail = useCallback(
    async (id: string) => {
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const res = await api.getRecurringExpenseDetail(id, month);
        setDetail(res);
      } catch (err) {
        setDetail(null);
        setDetailError(
          err instanceof Error ? err.message : "Failed to load recurring expense details"
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    [month]
  );

  useEffect(() => {
    if (selectedRecurringId) {
      loadDetail(selectedRecurringId);
    } else {
      setDetail(null);
      setDetailError(null);
    }
  }, [selectedRecurringId, loadDetail]);

  const stats = useMemo(() => {
    const active = recurringExpenses.filter((r) => r.is_active);
    const activeIncome = active.filter((r) => r.type === "income");
    const activeExpenses = active.filter((r) => r.type !== "income");

    const monthlyIncomeEquivRon = activeIncome.reduce((s, r) => s + r.monthly_equivalent_ron, 0);
    const monthlyExpenseEquivRon = activeExpenses.reduce((s, r) => s + r.monthly_equivalent_ron, 0);
    const netMonthlyEquivRon = monthlyIncomeEquivRon - monthlyExpenseEquivRon;

    let monthIncomeTotalRon = 0;
    let monthExpenseTotalRon = 0;
    let monthConfirmedCount = 0;
    let monthUnsettledCount = 0;
    let monthSimulatedCount = 0;
    for (const r of recurringExpenses) {
      const occ = r.current_month_occurrence;
      if (!occ) continue;
      if (occ.status === "billed") {
        if (occ.is_settled === false) {
          monthUnsettledCount++;
        } else {
          if (r.type === "income") monthIncomeTotalRon += occ.amount_ron;
          else monthExpenseTotalRon += occ.amount_ron;
          monthConfirmedCount++;
        }
      } else if (occ.status === "simulated" && r.is_active) {
        if (r.type === "income") monthIncomeTotalRon += occ.amount_ron;
        else monthExpenseTotalRon += occ.amount_ron;
        monthSimulatedCount++;
      }
    }

    return {
      activeCount: active.length,
      incomeCount: activeIncome.length,
      expenseCount: activeExpenses.length,
      monthlyIncomeEquivRon,
      monthlyExpenseEquivRon,
      netMonthlyEquivRon,
      monthIncomeTotalRon,
      monthExpenseTotalRon,
      monthConfirmedCount,
      monthUnsettledCount,
      monthSimulatedCount,
    };
  }, [recurringExpenses]);

  const visibleRules = useMemo(() => {
    return recurringExpenses.filter((r) => {
      const ruleFlow: RecurringFlowType = r.type === "income" ? "income" : "expense";
      if (flowFilter !== "all" && ruleFlow !== flowFilter) return false;
      if (typeFilter !== "all") {
        if (typeFilter.startsWith("income:")) {
          if (ruleFlow !== "income" || r.income_type !== typeFilter.slice("income:".length)) {
            return false;
          }
        } else if (typeFilter.startsWith("expense:")) {
          if (ruleFlow !== "expense" || r.expense_type !== typeFilter.slice("expense:".length)) {
            return false;
          }
        }
      }
      if (variabilityFilter === "fixed" && r.is_variable) return false;
      if (variabilityFilter === "variable" && !r.is_variable) return false;
      if (activeFilter === "active" && !r.is_active) return false;
      if (activeFilter === "paused" && r.is_active) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const subtypeLabel = getRecurringSubtypeLabel(ruleFlow, r.expense_type, r.income_type);
        return (
          r.name.toLowerCase().includes(q) ||
          r.merchant.toLowerCase().includes(q) ||
          (r.default_category_name ?? "").toLowerCase().includes(q) ||
          subtypeLabel.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [recurringExpenses, flowFilter, typeFilter, variabilityFilter, activeFilter, search]);

  async function handleToggleActive(rule: RecurringExpense) {
    const updated = await api.updateRecurringExpense(rule.id, { isActive: !rule.is_active });
    if (detail?.recurring.id === rule.id) {
      setDetail(updated);
    }
    onChanged();
  }

  async function handleDeleteRule(id: string) {
    await api.deleteRecurringExpense(id);
    if (selectedRecurringId === id) {
      onSelectRecurring(null);
    }
    onChanged();
  }

  async function handleUnconfirm(ruleId: string, occurrenceId: string) {
    const updated = await api.unconfirmRecurringOccurrence(ruleId, occurrenceId);
    setDetail(updated);
    onChanged();
  }

  async function handleUnsettle(ruleId: string, occurrenceId: string) {
    const updated = await api.unsettleRecurringOccurrence(ruleId, occurrenceId);
    setDetail(updated);
    onChanged();
  }

  async function handleSkip(ruleId: string, occurrenceId: string) {
    const updated = await api.skipRecurringOccurrence(ruleId, occurrenceId);
    setDetail(updated);
    onChanged();
  }

  async function handleUnskip(ruleId: string, occurrenceId: string) {
    const updated = await api.unskipRecurringOccurrence(ruleId, occurrenceId);
    setDetail(updated);
    onChanged();
  }

  // ---------------- Detail View ----------------
  if (selectedRecurringId) {
    if (loadingDetail && !detail) {
      return (
        <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
          Loading recurring schedule...
        </div>
      );
    }

    if (detailError || !detail) {
      return (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
          <p className="text-sm text-rose-600 dark:text-rose-400">
            {detailError || "Recurring expense not found"}
          </p>
          <button
            type="button"
            onClick={() => onSelectRecurring(null)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Recurring
          </button>
        </div>
      );
    }

    const { recurring, occurrences } = detail;
    const isIncome = recurring.type === "income";
    const subtypeLabel = getRecurringSubtypeLabel(
      recurring.type,
      recurring.expense_type,
      recurring.income_type
    );
    const visibleOccurrences = occurrences.filter((occ) => {
      if (occurrenceFilter === "all") return true;
      if (occurrenceFilter === "unsettled") return occ.status === "billed" && occ.is_settled === false;
      if (occurrenceFilter === "settled") return occ.status === "billed" && occ.is_settled !== false;
      return occ.status === occurrenceFilter;
    });

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onSelectRecurring(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All Recurring
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ backgroundColor: recurring.color }}
                />
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {recurring.name}
                </h2>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                    isIncome
                      ? "bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300"
                      : "bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {isIncome ? "Income" : "Expense"}
                </span>
                <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-300">
                  {subtypeLabel}
                </span>
                {recurring.is_variable ? (
                  <span className="rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-300">
                    Variable Monthly
                  </span>
                ) : (
                  <span className="rounded-full bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 text-[10px] font-semibold uppercase text-indigo-700 dark:text-indigo-300">
                    Fixed
                  </span>
                )}
                {!recurring.is_active && (
                  <span className="rounded-full bg-slate-200 dark:bg-slate-700 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-300">
                    Paused
                  </span>
                )}
                {!isIncome &&
                  (recurring.can_be_postponed ? (
                    <span className="rounded-full bg-sky-100 dark:bg-sky-950/60 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                      Can postpone
                      {recurring.max_postpone_days ? ` · ≤${recurring.max_postpone_days}d` : ""}
                    </span>
                  ) : (
                    <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Cannot postpone
                    </span>
                  ))}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {recurring.merchant ? `${recurring.merchant} · ` : ""}
                {FREQUENCY_LABELS[recurring.frequency]} on day {recurring.billing_day} · Since{" "}
                {recurring.start_date}
                {recurring.end_date ? ` until ${recurring.end_date}` : ""}
                {recurring.default_card_name
                  ? ` · ${isIncome ? "Deposit" : "Card"}: ${recurring.default_card_name}`
                  : ""}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleToggleActive(recurring)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {recurring.is_active ? (
                <>
                  <PauseCircle className="h-3.5 w-3.5 text-amber-500" />
                  Pause
                </>
              ) : (
                <>
                  <PlayCircle className="h-3.5 w-3.5 text-emerald-500" />
                  Resume
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => setEditingRule(recurring)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit Rule / Amount
            </button>
            <button
              type="button"
              onClick={() => handleDeleteRule(recurring.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900/70 px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {recurring.is_variable ? "Simulated Baseline Amount" : "Configured Amount"}
            </div>
            <div
              className={`mt-1.5 text-xl font-bold ${
                isIncome
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-slate-900 dark:text-slate-100"
              }`}
            >
              {isIncome ? "+" : ""}
              {recurring.amount.toFixed(2)} {recurring.currency}
            </div>
            {recurring.currency !== "RON" && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                ≈ {formatRon(recurring.amount_ron)} ({FREQUENCY_LABELS[recurring.frequency]})
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Monthly Equivalent
            </div>
            <div className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100">
              {formatRon(recurring.monthly_equivalent_ron)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {recurring.default_category_name ?? "Uncategorized"}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Occurrences Status
            </div>
            <div className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100">
              {recurring.settled_count ?? recurring.billed_count} {isIncome ? "received" : "settled"}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {recurring.unsettled_count ? `${recurring.unsettled_count} unsettled · ` : ""}
              {recurring.simulated_count} simulated · {recurring.skipped_count} skipped
            </div>
          </div>
        </div>

        {recurring.notes && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-800 dark:text-slate-200">Notes: </span>
            {recurring.notes}
          </div>
        )}

        {/* Expanding Recurring Assistant (scoped to selected rule) */}
        <RecurringAssistantBar
          recurringExpenses={recurringExpenses}
          selectedRecurring={recurring}
          month={month}
          settings={settings}
          onDeletedRule={(id) => {
            if (selectedRecurringId === id) {
              onSelectRecurring(null);
            }
          }}
          onChanged={async (info) => {
            if (info?.deletedRuleId === recurring.id) {
              await Promise.resolve(onChanged());
              return;
            }
            await Promise.all([loadDetail(recurring.id), Promise.resolve(onChanged())]);
          }}
        />

        {/* Occurrences table */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Month-by-Month Schedule
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Simulated months follow the rule&apos;s current amount ({recurring.amount.toFixed(2)}{" "}
                {recurring.currency}); {isIncome ? "received" : "billed"} months stay locked at
                their confirmed amount.
              </p>
            </div>
            <div className="flex items-center gap-1 text-xs">
              {(isIncome
                ? (["all", "simulated", "settled", "skipped"] as const)
                : (["all", "simulated", "unsettled", "settled", "skipped"] as const)
              ).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setOccurrenceFilter(f)}
                  className={`rounded-lg px-2.5 py-1 font-medium capitalize transition ${
                    occurrenceFilter === f
                      ? "bg-indigo-600 text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  {f === "settled" && isIncome ? "received" : f}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-3">Period</th>
                  <th className="px-4 py-3">Effective Date</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">RON Equiv.</th>
                  <th className="px-4 py-3">Notes</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visibleOccurrences.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-8 text-center text-xs text-slate-400 dark:text-slate-500"
                    >
                      No occurrences matching this filter.
                    </td>
                  </tr>
                ) : (
                  visibleOccurrences.map((occ) => {
                    const isBilled = occ.status === "billed";
                    const isSettled = isBilled && occ.is_settled !== false;
                    const isUnsettled = isBilled && occ.is_settled === false;
                    const isSimulated = occ.status === "simulated";
                    const isSkipped = occ.status === "skipped";
                    const diffFromRule =
                      isBilled && occ.billed_amount !== null
                        ? Math.round((occ.effective_amount - recurring.amount) * 100) / 100
                        : 0;
                    return (
                      <tr
                        key={occ.id}
                        className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/50 ${
                          occ.period_month === month
                            ? "bg-indigo-50/30 dark:bg-indigo-950/20"
                            : ""
                        }`}
                      >
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {occ.period_month}
                          {occ.period_month === month && (
                            <span className="ml-2 rounded bg-indigo-100 dark:bg-indigo-950/80 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                              Selected
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {occ.effective_date}
                          {isSettled && occ.billed_date && occ.billed_date !== occ.effective_date ? (
                            <span className="ml-1.5 text-[10px] text-slate-400">
                              (billed {occ.billed_date})
                            </span>
                          ) : isBilled && occ.effective_date !== occ.due_date ? (
                            <span className="ml-1.5 text-[10px] text-slate-400">
                              (due {occ.due_date})
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {isSettled ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                              <Lock className="h-3 w-3" />
                              {isIncome ? "Received (Locked)" : "Settled (Locked)"}
                            </span>
                          ) : isUnsettled ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/70 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                              <Clock className="h-3 w-3" />
                              Billed · Unsettled
                            </span>
                          ) : isSkipped ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              <SkipForward className="h-3 w-3" />
                              Skipped
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 dark:bg-indigo-950/70 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                              <CalendarClock className="h-3 w-3" />
                              Simulated
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap font-semibold text-slate-900 dark:text-slate-100">
                          <div>
                            {occ.effective_amount.toFixed(2)} {occ.currency}
                          </div>
                          {isSimulated && occ.currency !== "RON" && occ.wallet_coverage_status && (
                            <div className="mt-0.5 flex items-center justify-end gap-1">
                              {occ.wallet_coverage_status === "covered" ? (
                                <span className="rounded bg-emerald-100 dark:bg-emerald-950/60 px-1.5 py-0.2 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  {occ.currency} Wallet
                                </span>
                              ) : occ.wallet_coverage_status === "partial" ? (
                                <span className="rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.2 text-[9px] font-semibold text-amber-700 dark:text-amber-300">
                                  Partial ({occ.wallet_covered_amount?.toFixed(2)} wallet)
                                </span>
                              ) : (
                                <span className="rounded bg-indigo-100 dark:bg-indigo-950/60 px-1.5 py-0.2 text-[9px] font-semibold text-indigo-700 dark:text-indigo-300">
                                  Auto FX{occ.fx_rate_date ? ` (${occ.fx_rate_date})` : ""}
                                </span>
                              )}
                            </div>
                          )}
                          {diffFromRule !== 0 && (
                            <div
                              className={`text-[10px] font-medium ${
                                diffFromRule > 0
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-emerald-600 dark:text-emerald-400"
                              }`}
                            >
                              {diffFromRule > 0 ? "+" : ""}
                              {diffFromRule.toFixed(2)} vs rule
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap text-xs text-slate-600 dark:text-slate-300">
                          <div>{formatRon(occ.amount_ron)}</div>
                          {occ.currency !== "RON" && (
                            <div className="text-[10px] text-slate-400 dark:text-slate-500">
                              @{occ.fx_rate_to_ron}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 max-w-xs truncate">
                          {occ.notes || "—"}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {isSimulated && (
                            <div className="inline-flex items-center gap-1">
                              {!isIncome && recurring.can_be_postponed && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmSettleNow(false);
                                    setConfirmTarget({ rule: recurring, occurrence: occ });
                                  }}
                                  title="Confirm as unsettled (postpone settlement)"
                                  className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                                >
                                  <CalendarClock className="h-3 w-3" />
                                  Postpone
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmSettleNow(true);
                                  setConfirmTarget({ rule: recurring, occurrence: occ });
                                }}
                                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                {isIncome ? "Adjust & Receive" : "Adjust & Confirm"}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSkip(recurring.id, occ.id)}
                                title="Skip this period"
                                className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <SkipForward className="h-3 w-3" />
                                Skip
                              </button>
                            </div>
                          )}
                          {isUnsettled && (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setSettleTarget({ rule: recurring, occurrence: occ })}
                                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                Settle
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditBillTarget({ rule: recurring, occurrence: occ })}
                                title="Edit billed details"
                                className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <Pencil className="h-3 w-3" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUnconfirm(recurring.id, occ.id)}
                                className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Revert
                              </button>
                            </div>
                          )}
                          {isSettled && (
                            <div className="inline-flex items-center gap-1">
                              {!isIncome && recurring.can_be_postponed && (
                                <button
                                  type="button"
                                  onClick={() => handleUnsettle(recurring.id, occ.id)}
                                  title="Mark as unsettled (postpone settlement)"
                                  className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                                >
                                  <CalendarClock className="h-3 w-3" />
                                  Unsettle
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleUnconfirm(recurring.id, occ.id)}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Revert to Simulated
                              </button>
                            </div>
                          )}
                          {isSkipped && (
                            <button
                              type="button"
                              onClick={() => handleUnskip(recurring.id, occ.id)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Restore
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {editingRule && (
          <RecurringFormModal
            recurring={editingRule}
            defaultMonth={month}
            cards={cards}
            categories={categories}
            onClose={() => setEditingRule(null)}
            onSaved={(updated) => {
              setEditingRule(null);
              setDetail(updated);
              onChanged();
            }}
          />
        )}

        {confirmTarget && (
          <ConfirmRecurringDialog
            initialSettleNow={confirmSettleNow}
            recurringId={confirmTarget.rule.id}
            occurrenceId={confirmTarget.occurrence.id}
            flowType={confirmTarget.rule.type}
            name={confirmTarget.rule.name}
            merchant={confirmTarget.rule.merchant}
            periodMonth={confirmTarget.occurrence.period_month}
            dueDate={confirmTarget.occurrence.due_date}
            configuredAmount={confirmTarget.rule.amount}
            currency={confirmTarget.rule.currency}
            isVariable={confirmTarget.rule.is_variable}
            defaultCardId={confirmTarget.rule.default_card_id}
            defaultCategoryId={confirmTarget.rule.default_category_id}
            canBePostponed={confirmTarget.rule.can_be_postponed}
            maxPostponeDays={
              confirmTarget.rule.can_be_postponed ? confirmTarget.rule.max_postpone_days : null
            }
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setConfirmTarget(null)}
            onSaved={() => {
              setConfirmTarget(null);
              loadDetail(recurring.id);
              onChanged();
            }}
          />
        )}

        {editBillTarget && (
          <ConfirmRecurringDialog
            mode="edit_bill"
            recurringId={editBillTarget.rule.id}
            occurrenceId={editBillTarget.occurrence.id}
            flowType={editBillTarget.rule.type}
            name={editBillTarget.rule.name}
            merchant={editBillTarget.rule.merchant}
            periodMonth={editBillTarget.occurrence.period_month}
            dueDate={editBillTarget.occurrence.due_date}
            configuredAmount={editBillTarget.rule.amount}
            currency={editBillTarget.rule.currency}
            isVariable={editBillTarget.rule.is_variable}
            defaultCardId={editBillTarget.rule.default_card_id}
            defaultCategoryId={editBillTarget.rule.default_category_id}
            initialBilledAmount={editBillTarget.occurrence.effective_amount}
            initialBilledDate={
              editBillTarget.occurrence.billed_date ?? editBillTarget.occurrence.due_date
            }
            initialCardId={editBillTarget.occurrence.billed_card_id}
            initialCategoryId={editBillTarget.occurrence.billed_category_id}
            initialCommissionRon={editBillTarget.occurrence.billed_commission_ron}
            initialNotes={editBillTarget.occurrence.notes}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setEditBillTarget(null)}
            onSaved={() => {
              setEditBillTarget(null);
              loadDetail(recurring.id);
              onChanged();
            }}
          />
        )}

        {settleTarget && (
          <SettleRecurringDialog
            recurringId={settleTarget.rule.id}
            occurrenceId={settleTarget.occurrence.id}
            name={settleTarget.rule.name}
            merchant={settleTarget.rule.merchant}
            periodMonth={settleTarget.occurrence.period_month}
            billedDate={settleTarget.occurrence.billed_date ?? settleTarget.occurrence.due_date}
            dueDate={settleTarget.occurrence.due_date}
            billedAmount={settleTarget.occurrence.effective_amount}
            currency={settleTarget.rule.currency}
            maxPostponeDays={
              settleTarget.rule.can_be_postponed ? settleTarget.rule.max_postpone_days : null
            }
            defaultCardId={
              settleTarget.occurrence.billed_card_id !== undefined
                ? settleTarget.occurrence.billed_card_id
                : settleTarget.rule.default_card_id
            }
            defaultCategoryId={
              settleTarget.occurrence.billed_category_id ?? settleTarget.rule.default_category_id
            }
            initialCommissionRon={settleTarget.occurrence.billed_commission_ron}
            initialNotes={settleTarget.occurrence.notes}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setSettleTarget(null)}
            onSaved={() => {
              setSettleTarget(null);
              loadDetail(recurring.id);
              onChanged();
            }}
          />
        )}
      </div>
    );
  }

  // ---------------- List View ----------------
  return (
    <div className="space-y-6">
      {/* KPI strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Active Recurring Rules
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {stats.activeCount}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {stats.incomeCount} income · {stats.expenseCount} expenses
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Monthly Recurring Income
          </div>
          <div className="mt-1.5 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            +{formatRon(stats.monthlyIncomeEquivRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {formatRon(stats.monthIncomeTotalRon)} in {month}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Monthly Recurring Expenses
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
            -{formatRon(stats.monthlyExpenseEquivRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {formatRon(stats.monthExpenseTotalRon)} in {month}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Net Recurring Baseline
          </div>
          <div
            className={`mt-1.5 text-2xl font-bold ${
              stats.netMonthlyEquivRon >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {stats.netMonthlyEquivRon >= 0 ? "+" : ""}
            {formatRon(stats.netMonthlyEquivRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {stats.monthConfirmedCount} confirmed ·{" "}
            {stats.monthUnsettledCount ? `${stats.monthUnsettledCount} unsettled · ` : ""}
            {stats.monthSimulatedCount} simulated in {month}
          </div>
        </div>
      </div>

      {/* Expanding Recurring Assistant */}
      <RecurringAssistantBar
        recurringExpenses={recurringExpenses}
        month={month}
        settings={settings}
        onChanged={onChanged}
      />

      {/* Filters & Action Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400 dark:text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search salary, freelance, rent, subscriptions, HOA..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 pl-9 pr-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-0.5">
            {(
              [
                { value: "all", label: "All" },
                { value: "income", label: "Income" },
                { value: "expense", label: "Expenses" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  setFlowFilter(opt.value);
                  setTypeFilter("all");
                }}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  flowFilter === opt.value
                    ? "bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-slate-900 dark:text-slate-100"
          >
            <option value="all">All subtypes</option>
            {flowFilter !== "expense" && (
              <optgroup label="Recurring Income">
                {RECURRING_INCOME_TYPE_OPTIONS.map((opt) => (
                  <option key={`income:${opt.value}`} value={`income:${opt.value}`}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            )}
            {flowFilter !== "income" && (
              <optgroup label="Recurring Expenses">
                {RECURRING_TYPE_OPTIONS.map((opt) => (
                  <option key={`expense:${opt.value}`} value={`expense:${opt.value}`}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <select
            value={variabilityFilter}
            onChange={(e) =>
              setVariabilityFilter(e.target.value as "all" | "fixed" | "variable")
            }
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-slate-900 dark:text-slate-100"
          >
            <option value="all">Fixed &amp; Variable</option>
            <option value="fixed">Fixed only</option>
            <option value="variable">Variable only</option>
          </select>

          <select
            value={activeFilter}
            onChange={(e) => setActiveFilter(e.target.value as "all" | "active" | "paused")}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-slate-900 dark:text-slate-100"
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
          </select>

          <button
            type="button"
            onClick={() => setCreatingType("income")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition"
          >
            <Plus className="h-4 w-4" />
            Add Income
          </button>

          <button
            type="button"
            onClick={() => setCreatingType("expense")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 transition"
          >
            <Plus className="h-4 w-4" />
            Add Expense
          </button>
        </div>
      </div>

      {/* Rules Grid */}
      {visibleRules.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <Repeat className="h-8 w-8 mx-auto text-slate-400" />
          <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            {recurringExpenses.length === 0
              ? "No recurring income or expenses configured yet"
              : "No recurring rules match your filters"}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Add salary, freelance retainers, rent, subscriptions, HOA fees, utilities, or taxes.
            They will be simulated month-by-month in Timeline until confirmed.
          </p>
          {recurringExpenses.length === 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setCreatingType("income")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Plus className="h-4 w-4" />
                Add Recurring Income
              </button>
              <button
                type="button"
                onClick={() => setCreatingType("expense")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                <Plus className="h-4 w-4" />
                Add Recurring Expense
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {visibleRules.map((rule) => {
            const monthOcc = rule.current_month_occurrence;
            const isIncome = rule.type === "income";
            const subtypeLabel = getRecurringSubtypeLabel(
              rule.type,
              rule.expense_type,
              rule.income_type
            );
            return (
              <div
                key={rule.id}
                className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-4 transition ${
                  !rule.is_active ? "opacity-70" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: rule.color }}
                      />
                      <a
                        href={hrefForRecurring(rule.id)}
                        onClick={(e) => {
                          if (isPlainLeftClick(e)) {
                            e.preventDefault();
                            onSelectRecurring(rule.id);
                          }
                        }}
                        className="text-sm font-bold text-slate-900 dark:text-slate-100 hover:text-indigo-600 dark:hover:text-indigo-400 truncate"
                      >
                        {rule.name}
                      </a>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          isIncome
                            ? "bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300"
                            : "bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300"
                        }`}
                      >
                        {isIncome ? "Income" : "Expense"}
                      </span>
                      <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                        {subtypeLabel}
                      </span>
                      {rule.is_variable ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                          <SlidersHorizontal className="h-2.5 w-2.5" />
                          Variable
                        </span>
                      ) : (
                        <span className="rounded-full bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                          Fixed
                        </span>
                      )}
                      {!rule.is_active && (
                        <span className="rounded-full bg-slate-200 dark:bg-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                          Paused
                        </span>
                      )}
                      {!isIncome && rule.can_be_postponed && (
                        <span className="rounded-full bg-sky-100 dark:bg-sky-950/60 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                          Can postpone
                          {rule.max_postpone_days ? ` · ≤${rule.max_postpone_days}d` : ""}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {rule.merchant ? `${rule.merchant} · ` : ""}
                      {FREQUENCY_LABELS[rule.frequency]} · Day {rule.billing_day}
                    </p>
                  </div>

                  <div className="text-right shrink-0">
                    <div
                      className={`text-base font-bold ${
                        isIncome
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-slate-900 dark:text-slate-100"
                      }`}
                    >
                      {isIncome ? "+" : ""}
                      {rule.amount.toFixed(2)} {rule.currency}
                    </div>
                    {rule.currency !== "RON" && (
                      <div className="text-[11px] text-slate-400">
                        ≈ {formatRon(rule.amount_ron)}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {rule.default_category_name && (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-slate-700 dark:text-slate-200">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: rule.default_category_color ?? "#64748b" }}
                      />
                      {rule.default_category_name}
                    </span>
                  )}
                  {rule.default_card_name && (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-slate-700 dark:text-slate-200">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: rule.default_card_color ?? "#6366f1" }}
                      />
                      {rule.default_card_name}
                    </span>
                  )}
                </div>

                {/* Selected month status bar */}
                <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  {monthOcc ? (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="text-slate-500 dark:text-slate-400">{month}:</span>
                        {monthOcc.status === "billed" && monthOcc.is_settled === false ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300">
                            <Clock className="h-3 w-3" />
                            Billed · Unsettled {monthOcc.effective_amount.toFixed(2)}{" "}
                            {monthOcc.currency}
                          </span>
                        ) : monthOcc.status === "billed" ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                            <Lock className="h-3 w-3" />
                            {isIncome ? "Received" : "Settled"} {monthOcc.effective_amount.toFixed(2)}{" "}
                            {monthOcc.currency}
                          </span>
                        ) : monthOcc.status === "skipped" ? (
                          <span className="font-medium text-slate-500 dark:text-slate-400">
                            Skipped
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-700 dark:text-indigo-300">
                            <CalendarClock className="h-3 w-3" />
                            Simulated {monthOcc.effective_amount.toFixed(2)} {monthOcc.currency}
                            {monthOcc.currency !== "RON" &&
                              monthOcc.wallet_coverage_status === "covered" && (
                                <span className="rounded bg-emerald-100 dark:bg-emerald-950/60 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  {monthOcc.currency} Wallet
                                </span>
                              )}
                            {monthOcc.currency !== "RON" &&
                              monthOcc.wallet_coverage_status === "partial" && (
                                <span className="rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[9px] font-semibold text-amber-700 dark:text-amber-300">
                                  Partial Wallet
                                </span>
                              )}
                            {monthOcc.currency !== "RON" &&
                              monthOcc.wallet_coverage_status === "none" && (
                                <span className="rounded bg-indigo-100 dark:bg-indigo-950/60 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700 dark:text-indigo-300">
                                  Auto FX
                                </span>
                              )}
                          </span>
                        )}
                      </div>
                      {monthOcc.status === "billed" && monthOcc.is_settled === false && (
                        <button
                          type="button"
                          onClick={() => setSettleTarget({ rule, occurrence: monthOcc })}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Settle
                        </button>
                      )}
                      {monthOcc.status === "simulated" && rule.is_active && (
                        <div className="inline-flex items-center gap-1.5">
                          {!isIncome && rule.can_be_postponed && (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmSettleNow(false);
                                setConfirmTarget({ rule, occurrence: monthOcc });
                              }}
                              title="Confirm as unsettled (postpone settlement)"
                              className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                            >
                              <CalendarClock className="h-3 w-3" />
                              Postpone
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmSettleNow(true);
                              setConfirmTarget({ rule, occurrence: monthOcc });
                            }}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            {isIncome ? "Confirm & Receive" : "Confirm & Bill"}
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-500">
                      Not scheduled in {month}
                    </span>
                  )}
                </div>

                {/* Footer actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                  <a
                    href={hrefForRecurring(rule.id)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectRecurring(rule.id);
                      }
                    }}
                    className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                  >
                    View schedule ({rule.settled_count ?? rule.billed_count}{" "}
                    {isIncome ? "received" : "settled"}
                    {rule.unsettled_count ? ` · ${rule.unsettled_count} unsettled` : ""} ·{" "}
                    {rule.simulated_count} simulated) →
                  </a>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingRule(rule)}
                      title={isIncome ? "Edit recurring income" : "Edit recurring expense"}
                      className="rounded p-1.5 text-slate-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleActive(rule)}
                      title={rule.is_active ? "Pause" : "Resume"}
                      className="rounded p-1.5 text-slate-400 hover:bg-amber-50 dark:hover:bg-amber-950/60 hover:text-amber-600 dark:hover:text-amber-400"
                    >
                      {rule.is_active ? (
                        <PauseCircle className="h-3.5 w-3.5" />
                      ) : (
                        <PlayCircle className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteRule(rule.id)}
                      title={isIncome ? "Delete recurring income" : "Delete recurring expense"}
                      className="rounded p-1.5 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {creatingType && (
        <RecurringFormModal
          initialType={creatingType}
          defaultMonth={month}
          cards={cards}
          categories={categories}
          onClose={() => setCreatingType(null)}
          onSaved={() => {
            setCreatingType(null);
            onChanged();
          }}
        />
      )}

      {editingRule && (
        <RecurringFormModal
          recurring={editingRule}
          defaultMonth={month}
          cards={cards}
          categories={categories}
          onClose={() => setEditingRule(null)}
          onSaved={() => {
            setEditingRule(null);
            onChanged();
          }}
        />
      )}

      {confirmTarget && (
        <ConfirmRecurringDialog
          initialSettleNow={confirmSettleNow}
          recurringId={confirmTarget.rule.id}
          occurrenceId={confirmTarget.occurrence.id}
          flowType={confirmTarget.rule.type}
          name={confirmTarget.rule.name}
          merchant={confirmTarget.rule.merchant}
          periodMonth={confirmTarget.occurrence.period_month}
          dueDate={confirmTarget.occurrence.due_date}
          configuredAmount={confirmTarget.rule.amount}
          currency={confirmTarget.rule.currency}
          isVariable={confirmTarget.rule.is_variable}
          defaultCardId={confirmTarget.rule.default_card_id}
          defaultCategoryId={confirmTarget.rule.default_category_id}
          canBePostponed={confirmTarget.rule.can_be_postponed}
          maxPostponeDays={
            confirmTarget.rule.can_be_postponed ? confirmTarget.rule.max_postpone_days : null
          }
          cards={cards}
          categories={categories}
          fxRates={fxRates}
          onClose={() => setConfirmTarget(null)}
          onSaved={() => {
            setConfirmTarget(null);
            onChanged();
          }}
        />
      )}

      {settleTarget && (
        <SettleRecurringDialog
          recurringId={settleTarget.rule.id}
          occurrenceId={settleTarget.occurrence.id}
          name={settleTarget.rule.name}
          merchant={settleTarget.rule.merchant}
          periodMonth={settleTarget.occurrence.period_month}
          billedDate={settleTarget.occurrence.billed_date ?? settleTarget.occurrence.due_date}
          dueDate={settleTarget.occurrence.due_date}
          billedAmount={settleTarget.occurrence.effective_amount}
          currency={settleTarget.rule.currency}
          maxPostponeDays={
            settleTarget.rule.can_be_postponed ? settleTarget.rule.max_postpone_days : null
          }
          defaultCardId={
            settleTarget.occurrence.billed_card_id !== undefined
              ? settleTarget.occurrence.billed_card_id
              : settleTarget.rule.default_card_id
          }
          defaultCategoryId={
            settleTarget.occurrence.billed_category_id ?? settleTarget.rule.default_category_id
          }
          initialCommissionRon={settleTarget.occurrence.billed_commission_ron}
          initialNotes={settleTarget.occurrence.notes}
          cards={cards}
          categories={categories}
          fxRates={fxRates}
          onClose={() => setSettleTarget(null)}
          onSaved={() => {
            setSettleTarget(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
