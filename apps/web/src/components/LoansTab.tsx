import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Eye,
  EyeOff,
  FastForward,
  HandCoins,
  Landmark,
  Pencil,
  Percent,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, formatRon } from "../api";
import { isPlainLeftClick, type LoansSection } from "../router";
import type {
  Card,
  Category,
  FxRate,
  Loan,
  LoanDetail,
  LoanInstallment,
  ParsedLoanScheduleResult,
  PersonalLoan,
  SettingsStatus,
} from "../types";
import { LoansAssistantBar } from "./LoansAssistantBar";
import {
  DelayLoanInstallmentDialog,
  LoanFormModal,
  LoanImportModal,
  LoanScheduleMergeModal,
  PayLoanInstallmentDialog,
  PrepaymentModal,
  RateChangeModal,
} from "./LoanModals";
import { PersonalLoansSection } from "./PersonalLoansSection";

type ScheduleFilter = "all" | "unpaid" | "delayed" | "paid";

/** Computes the percentage of an installment's total payment that goes toward interest. */
export function getInstallmentInterestSharePct(
  inst: Pick<LoanInstallment, "interest_amount" | "total_amount">
): number | null {
  if (
    !Number.isFinite(inst.total_amount) ||
    inst.total_amount <= 0 ||
    !Number.isFinite(inst.interest_amount)
  ) {
    return null;
  }
  const pct = (Math.max(0, inst.interest_amount) / inst.total_amount) * 100;
  return Math.min(100, Math.max(0, pct));
}

/** Formats an installment's interest share as a one-decimal percentage string (or "—" if unavailable). */
export function formatInstallmentInterestShare(
  inst: Pick<LoanInstallment, "interest_amount" | "total_amount">
): string {
  const pct = getInstallmentInterestSharePct(inst);
  return pct === null ? "—" : `${pct.toFixed(1)}%`;
}

/** Sorts loan installments chronologically by effective due date (falling back to scheduled due date), without mutating the input array. */
export function sortInstallmentsByDueDate<
  T extends Pick<
    LoanInstallment,
    "effective_due_date" | "scheduled_due_date" | "installment_number" | "id"
  >,
>(installments: readonly T[]): T[] {
  const compareDates = (a: string, b: string): number => {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    return a.localeCompare(b);
  };

  return [...installments].sort((a, b) => {
    const dueA = a.effective_due_date || a.scheduled_due_date || "";
    const dueB = b.effective_due_date || b.scheduled_due_date || "";
    return (
      compareDates(dueA, dueB) ||
      compareDates(a.scheduled_due_date || "", b.scheduled_due_date || "") ||
      a.installment_number - b.installment_number ||
      a.id.localeCompare(b.id)
    );
  });
}

export const SHOW_PAID_LOANS_STORAGE_KEY = "budget-loans-show-paid-in-full";

/** Returns true when a loan has no remaining installments and no remaining principal. */
export function isLoanPaidInFull(
  loan: Pick<Loan, "remaining_installments_count" | "remaining_principal">
): boolean {
  return loan.remaining_installments_count <= 0 && loan.remaining_principal <= 0;
}

/** Filters loans based on whether loans already paid in full should be shown, without mutating input. */
export function filterLoansByPaidInFull<
  T extends Pick<Loan, "remaining_installments_count" | "remaining_principal">,
>(loans: readonly T[], showPaidInFull: boolean): T[] {
  if (showPaidInFull) return [...loans];
  return loans.filter((loan) => !isLoanPaidInFull(loan));
}

/** Reads the persisted preference for showing paid-in-full loans, defaulting to false (hidden). */
export function getStoredShowPaidLoans(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SHOW_PAID_LOANS_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function setStoredShowPaidLoans(value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SHOW_PAID_LOANS_STORAGE_KEY, value ? "true" : "false");
  } catch {
    // Ignore storage write errors
  }
}

/** Loans portfolio view and detailed month-by-month amortization schedule manager. */
export function LoansTab({
  month,
  loans,
  personalLoans,
  cards,
  categories,
  fxRates,
  settings,
  loansSection,
  selectedLoanId,
  selectedPersonalLoanId,
  hrefForLoansSection,
  hrefForLoan,
  hrefForPersonalLoan,
  onSelectLoansSection,
  onSelectLoan,
  onSelectPersonalLoan,
  onChanged,
}: {
  month: string;
  loans: Loan[];
  personalLoans: PersonalLoan[];
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  settings?: SettingsStatus | null;
  loansSection: LoansSection;
  selectedLoanId: string | null;
  selectedPersonalLoanId: string | null;
  hrefForLoansSection: (section: LoansSection) => string;
  hrefForLoan: (loanId: string) => string;
  hrefForPersonalLoan: (personalLoanId: string) => string;
  onSelectLoansSection: (section: LoansSection) => void;
  onSelectLoan: (loanId: string | null) => void;
  onSelectPersonalLoan: (personalLoanId: string | null) => void;
  onChanged: () => void | Promise<void>;
}) {
  const [detail, setDetail] = useState<LoanDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [scheduleFilter, setScheduleFilter] = useState<ScheduleFilter>("all");
  const [showPaidInFull, setShowPaidInFull] = useState<boolean>(() => getStoredShowPaidLoans());

  useEffect(() => {
    setStoredShowPaidLoans(showPaidInFull);
  }, [showPaidInFull]);

  const [creatingLoan, setCreatingLoan] = useState(false);
  const [importingLoan, setImportingLoan] = useState(false);
  const [prefilledLoan, setPrefilledLoan] = useState<ParsedLoanScheduleResult | null>(null);
  const [updatingScheduleWithAi, setUpdatingScheduleWithAi] = useState(false);
  const [parsedScheduleUpdate, setParsedScheduleUpdate] =
    useState<ParsedLoanScheduleResult | null>(null);
  const [editingDetail, setEditingDetail] = useState<LoanDetail | null>(null);
  const [changingApr, setChangingApr] = useState(false);
  const [prepaying, setPrepaying] = useState(false);
  const [delayTarget, setDelayTarget] = useState<LoanInstallment | null>(null);
  const [payTarget, setPayTarget] = useState<LoanInstallment | null>(null);

  const loadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await api.getLoanDetail(id);
      setDetail(res);
    } catch (err) {
      setDetail(null);
      setDetailError(err instanceof Error ? err.message : "Failed to load loan details");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    setUpdatingScheduleWithAi(false);
    setParsedScheduleUpdate(null);
    if (selectedLoanId) {
      loadDetail(selectedLoanId);
    } else {
      setDetail(null);
      setDetailError(null);
    }
  }, [selectedLoanId, loadDetail]);

  const portfolioStats = useMemo(() => {
    const totalRemainingRon = loans.reduce((s, l) => s + l.remaining_principal_ron, 0);
    const totalOriginalRon = loans.reduce((s, l) => s + l.principal_ron, 0);
    const delayedCount = loans.reduce((s, l) => s + l.delayed_installments_count, 0);
    const nextMonthDueRon = loans.reduce((s, l) => {
      if (
        l.next_installment &&
        l.next_installment.effective_due_date.startsWith(month) &&
        (!l.track_payments_from || l.next_installment.effective_due_date >= l.track_payments_from)
      ) {
        return s + l.next_installment.total_amount * l.fx_rate_to_ron;
      }
      return s;
    }, 0);
    return { totalRemainingRon, totalOriginalRon, delayedCount, nextMonthDueRon };
  }, [loans, month]);

  async function handleDeleteLoan(id: string) {
    await api.deleteLoan(id);
    if (selectedLoanId === id) {
      onSelectLoan(null);
    }
    onChanged();
  }

  async function handleUnpay(inst: LoanInstallment) {
    if (!detail) return;
    const updated = await api.unpayLoanInstallment(detail.loan.id, inst.id);
    setDetail(updated);
    onChanged();
  }

  const paidInFullCount = useMemo(
    () => loans.filter((l) => isLoanPaidInFull(l)).length,
    [loans]
  );
  const activeBankCount = loans.length - paidInFullCount;
  const visibleLoans = useMemo(
    () => filterLoansByPaidInFull(loans, showPaidInFull),
    [loans, showPaidInFull]
  );
  const openPersonalCount = personalLoans.filter((l) => l.status === "open").length;
  const showPersonalSection = loansSection === "personal" || Boolean(selectedPersonalLoanId);

  const sectionSwitcher = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800/90 p-1 text-xs font-semibold">
        <a
          href={hrefForLoansSection("bank")}
          onClick={(e) => {
            if (isPlainLeftClick(e)) {
              e.preventDefault();
              onSelectLoansSection("bank");
            }
          }}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 transition ${
            !showPersonalSection
              ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
          }`}
        >
          <Landmark className="h-3.5 w-3.5" />
          Bank &amp; Scheduled Loans
          {activeBankCount > 0 && (
            <span className="rounded-full bg-slate-200/80 dark:bg-slate-700 px-1.5 py-0.2 text-[10px] font-bold">
              {activeBankCount}
            </span>
          )}
        </a>
        <a
          href={hrefForLoansSection("personal")}
          onClick={(e) => {
            if (isPlainLeftClick(e)) {
              e.preventDefault();
              onSelectLoansSection("personal");
            }
          }}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 transition ${
            showPersonalSection
              ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
              : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
          }`}
        >
          <HandCoins className="h-3.5 w-3.5" />
          Lending &amp; Borrowing
          {openPersonalCount > 0 && (
            <span className="rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.2 text-[10px] font-bold">
              {openPersonalCount}
            </span>
          )}
        </a>
      </div>
    </div>
  );

  if (showPersonalSection) {
    return (
      <div className="space-y-6">
        {sectionSwitcher}
        <PersonalLoansSection
          personalLoans={personalLoans}
          cards={cards}
          categories={categories}
          fxRates={fxRates}
          selectedPersonalLoanId={selectedPersonalLoanId}
          hrefForPersonalLoan={hrefForPersonalLoan}
          onSelectPersonalLoan={onSelectPersonalLoan}
          onChanged={onChanged}
        />
      </div>
    );
  }

  // ---------------- Detail View ----------------
  if (selectedLoanId) {
    if (loadingDetail && !detail) {
      return (
        <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
          Loading loan schedule...
        </div>
      );
    }

    if (detailError || !detail) {
      return (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
          <p className="text-sm text-rose-600 dark:text-rose-400">
            {detailError || "Loan not found"}
          </p>
          <button
            type="button"
            onClick={() => onSelectLoan(null)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Loans
          </button>
        </div>
      );
    }

    const { loan, installments, rateChanges, prepayments } = detail;
    const paidPct =
      loan.principal > 0
        ? Math.min(100, Math.round(((loan.principal - loan.remaining_principal) / loan.principal) * 100))
        : 0;

    const visibleInstallments = sortInstallmentsByDueDate(installments).filter((inst) => {
      if (scheduleFilter === "unpaid") return inst.status !== "paid";
      if (scheduleFilter === "delayed") return inst.status === "delayed";
      if (scheduleFilter === "paid") return inst.status === "paid";
      return true;
    });

    return (
      <div className="space-y-6">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onSelectLoan(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All Loans
            </button>
            <div>
              <div className="flex items-center gap-2">
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ backgroundColor: loan.color }}
                />
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {loan.name}
                </h2>
                <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-300">
                  {loan.loan_type}
                </span>
                <span className="rounded-full bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 text-[10px] font-semibold uppercase text-indigo-700 dark:text-indigo-300">
                  {loan.schedule_mode === "generated" ? "Auto Amortization" : "Custom Schedule"}
                </span>
                {loan.can_be_postponed ? (
                  <span className="rounded-full bg-sky-100 dark:bg-sky-950/60 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                    Can postpone
                    {loan.max_postpone_days ? ` · ≤${loan.max_postpone_days}d` : ""}
                  </span>
                ) : (
                  <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                    Cannot postpone
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {loan.lender ? `${loan.lender} · ` : ""}
                Started {loan.start_date} · Due day {loan.due_day}
                {loan.track_payments_from ? ` · Budget tracking from ${loan.track_payments_from}` : ""}
                {loan.default_card_name ? ` · Default card: ${loan.default_card_name}` : ""}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setParsedScheduleUpdate(null);
                setUpdatingScheduleWithAi(true);
              }}
              title="Update Schedule from Text or Document (AI)"
              aria-label="Update Loan Schedule from Text or Document"
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 hover:border-indigo-300 dark:hover:border-indigo-600 transition"
            >
              <Sparkles className="h-3.5 w-3.5" />
            </button>
            {loan.schedule_mode === "generated" && loan.remaining_installments_count > 0 && (
              <button
                type="button"
                onClick={() => setChangingApr(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50"
              >
                <Percent className="h-3.5 w-3.5" />
                Change APR
              </button>
            )}
            {loan.remaining_principal > 0 && (
              <button
                type="button"
                onClick={() => setPrepaying(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <FastForward className="h-3.5 w-3.5" />
                Repay / Storno
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditingDetail(detail)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => handleDeleteLoan(loan.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900/70 px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </div>

        {/* Loan KPI strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Remaining Principal
            </div>
            <div className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100">
              {loan.remaining_principal.toFixed(2)} {loan.currency}
            </div>
            {loan.currency !== "RON" && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                ≈ {formatRon(loan.remaining_principal_ron)}
              </div>
            )}
            <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${paidPct}%`, backgroundColor: loan.color }}
              />
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {paidPct}% {loan.total_storno_amount > 0 ? "cleared" : "repaid"} of{" "}
              {loan.principal.toFixed(2)} {loan.currency}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Current APR & Progress
            </div>
            <div className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100">
              {loan.schedule_mode === "generated" ? `${loan.current_apr}% APR` : "Custom"}
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {loan.paid_installments_count} paid · {loan.remaining_installments_count} remaining
              {loan.delayed_installments_count > 0
                ? ` · ${loan.delayed_installments_count} delayed`
                : ""}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Next Installment Due
            </div>
            {loan.next_installment ? (
              <>
                <div className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100">
                  {loan.next_installment.total_amount.toFixed(2)} {loan.currency}
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Due {loan.next_installment.effective_due_date} (#
                  {loan.next_installment.installment_number})
                </div>
              </>
            ) : (
              <div className="mt-1.5 text-base font-bold text-emerald-600 dark:text-emerald-400">
                Fully Paid
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Total Paid / Remaining Interest
            </div>
            <div className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100">
              {loan.total_paid_amount.toFixed(2)} {loan.currency}
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Future interest: {loan.total_remaining_interest.toFixed(2)} {loan.currency}
              {loan.total_remaining_fees > 0
                ? ` · Fees: ${loan.total_remaining_fees.toFixed(2)}`
                : ""}
              {loan.total_storno_amount > 0
                ? ` · Storno: ${loan.total_storno_amount.toFixed(2)} ${loan.currency}`
                : ""}
            </div>
          </div>
        </div>

        {/* Expanding Loans Assistant (scoped to selected loan) */}
        <LoansAssistantBar
          loans={loans}
          selectedLoan={loan}
          month={month}
          settings={settings}
          onChanged={async () => {
            await Promise.all([loadDetail(loan.id), onChanged()]);
          }}
        />

        {/* History panels if any */}
        {(rateChanges.length > 0 || prepayments.length > 0) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {rateChanges.length > 0 && (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2.5">
                  APR Change History
                </h3>
                <div className="space-y-2 text-xs">
                  {rateChanges.map((rc) => (
                    <div
                      key={rc.id}
                      className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2"
                    >
                      <div>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {rc.previous_apr}% → {rc.new_apr}%
                        </span>{" "}
                        <span className="text-slate-500 dark:text-slate-400">
                          from #{rc.effective_from_installment} ({rc.effective_date})
                        </span>
                        {rc.notes && (
                          <div className="text-[11px] text-slate-400">{rc.notes}</div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {prepayments.length > 0 && (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2.5">
                  {prepayments.some((p) => p.kind === "storno")
                    ? "Advance Repayments & Stornos"
                    : "Advance Repayments"}
                </h3>
                <div className="space-y-2 text-xs">
                  {prepayments.map((lp) => {
                    const isStorno = lp.kind === "storno";
                    const isPreCutoff = Boolean(
                      !isStorno &&
                        loan.track_payments_from &&
                        lp.payment_date < loan.track_payments_from
                    );
                    const strategyLabel =
                      lp.strategy === "reduce_term"
                        ? "Reduced term"
                        : lp.strategy === "reduce_installment"
                          ? "Lowered installment"
                          : "Reduced next installments";
                    return (
                      <div
                        key={lp.id}
                        className={`flex items-center justify-between rounded-lg px-3 py-2 ${
                          isStorno
                            ? "bg-sky-50/70 dark:bg-sky-950/30"
                            : "bg-emerald-50/70 dark:bg-emerald-950/30"
                        }`}
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              {lp.amount.toFixed(2)} {loan.currency}
                            </span>
                            {isStorno && (
                              <span
                                title="No wallet impact"
                                className="rounded-full bg-sky-100 dark:bg-sky-900/60 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300"
                              >
                                Storno
                              </span>
                            )}
                            <span className="text-slate-500 dark:text-slate-400">
                              on {lp.payment_date} · {strategyLabel}
                            </span>
                            {isPreCutoff && (
                              <span className="rounded-full bg-slate-200/80 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                                History only
                              </span>
                            )}
                          </div>
                          {lp.notes && (
                            <div className="text-[11px] text-slate-400">{lp.notes}</div>
                          )}
                        </div>
                        <div
                          className={`text-right font-semibold ${
                            isStorno
                              ? "text-sky-700 dark:text-sky-400"
                              : "text-emerald-700 dark:text-emerald-400"
                          }`}
                        >
                          -{lp.months_saved} mo · {lp.interest_saved.toFixed(2)} int. saved
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Amortization Schedule Table */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Month-by-Month Amortization Schedule ({visibleInstallments.length})
            </h3>
            <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
              {(["all", "unpaid", "delayed", "paid"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setScheduleFilter(f)}
                  className={`rounded-md px-2.5 py-1 capitalize transition ${
                    scheduleFilter === f
                      ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400"
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-left font-medium text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-2.5">#</th>
                  <th className="px-4 py-2.5">Due Date</th>
                  <th className="px-4 py-2.5 text-right">Principal</th>
                  <th className="px-4 py-2.5 text-right">Interest</th>
                  <th
                    className="px-4 py-2.5 text-right whitespace-nowrap"
                    title="Share of installment going to interest"
                  >
                    Interest %
                  </th>
                  <th className="px-4 py-2.5 text-right">Fees</th>
                  <th className="px-4 py-2.5 text-right">Total ({loan.currency})</th>
                  <th className="px-4 py-2.5 text-right">Remaining</th>
                  <th className="px-4 py-2.5 text-center">APR</th>
                  <th className="px-4 py-2.5 text-center">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visibleInstallments.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                      No installments match this filter.
                    </td>
                  </tr>
                ) : (
                  visibleInstallments.map((inst) => (
                    <tr
                      key={inst.id}
                      className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/50 ${
                        inst.status === "paid" ? "opacity-75" : ""
                      }`}
                    >
                      <td className="px-4 py-2.5 font-mono text-slate-500">
                        {inst.installment_number}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {inst.effective_due_date}
                        </div>
                        {inst.delayed_due_date && (
                          <div className="text-[10px] text-amber-600 dark:text-amber-400">
                            Original: {inst.scheduled_due_date}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-300">
                        {inst.principal_amount.toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-600 dark:text-slate-400">
                        {inst.interest_amount.toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatInstallmentInterestShare(inst)}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-rose-600 dark:text-rose-400">
                        {inst.fee_amount > 0 ? inst.fee_amount.toFixed(2) : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        {inst.total_amount.toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-500 dark:text-slate-400">
                        {inst.remaining_balance.toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5 text-center text-slate-500">
                        {loan.schedule_mode === "generated" ? `${inst.apr_applied}%` : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <div className="inline-flex flex-wrap items-center justify-center gap-1">
                          {inst.status === "paid" ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" /> Paid {inst.paid_date}
                            </span>
                          ) : inst.status === "delayed" ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                              <CalendarClock className="h-3 w-3" /> Delayed
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                              Scheduled
                            </span>
                          )}
                          {((loan.track_payments_from &&
                            (inst.paid_date ?? inst.effective_due_date) <
                              loan.track_payments_from) ||
                            (inst.status === "paid" && !inst.transaction_id)) && (
                            <span
                              title={
                                loan.track_payments_from &&
                                (inst.paid_date ?? inst.effective_due_date) <
                                  loan.track_payments_from
                                  ? `Excluded from balances & reports (before ${loan.track_payments_from})`
                                  : "Recorded in loan history only (no card transaction)"
                              }
                              className="inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400"
                            >
                              History only
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {inst.status === "paid" ? (
                          <button
                            type="button"
                            onClick={() => handleUnpay(inst)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Undo
                          </button>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            {(loan.can_be_postponed || inst.status === "delayed") && (
                              <button
                                type="button"
                                onClick={() => setDelayTarget(inst)}
                                className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                              >
                                <CalendarClock className="h-3 w-3" />
                                Delay
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setPayTarget(inst)}
                              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              Pay
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {editingDetail && (
          <LoanFormModal
            loanDetail={editingDetail}
            cards={cards}
            categories={categories}
            onClose={() => setEditingDetail(null)}
            onSaved={(updated) => {
              setEditingDetail(null);
              setDetail(updated);
              onChanged();
            }}
          />
        )}

        {changingApr && (
          <RateChangeModal
            loan={loan}
            installments={installments}
            onClose={() => setChangingApr(false)}
            onSaved={(updated) => {
              setChangingApr(false);
              setDetail(updated);
              onChanged();
            }}
          />
        )}

        {prepaying && (
          <PrepaymentModal
            loan={loan}
            cards={cards}
            categories={categories}
            onClose={() => setPrepaying(false)}
            onSaved={(updated) => {
              setPrepaying(false);
              setDetail(updated);
              onChanged();
            }}
          />
        )}

        {delayTarget && (
          <DelayLoanInstallmentDialog
            loanId={loan.id}
            installmentId={delayTarget.id}
            loanName={loan.name}
            currency={loan.currency}
            installmentNumber={delayTarget.installment_number}
            scheduledDueDate={delayTarget.scheduled_due_date}
            currentEffectiveDueDate={delayTarget.effective_due_date}
            totalAmount={delayTarget.total_amount}
            isDelayed={delayTarget.status === "delayed"}
            maxPostponeDays={loan.can_be_postponed ? loan.max_postpone_days : null}
            initialNotes={delayTarget.notes}
            onClose={() => setDelayTarget(null)}
            onSaved={(updated) => {
              setDelayTarget(null);
              setDetail(updated);
              onChanged();
            }}
          />
        )}

        {payTarget && (
          <PayLoanInstallmentDialog
            loanId={loan.id}
            installmentId={payTarget.id}
            loanName={loan.name}
            currency={loan.currency}
            installmentNumber={payTarget.installment_number}
            effectiveDueDate={payTarget.effective_due_date}
            principalAmount={payTarget.principal_amount}
            interestAmount={payTarget.interest_amount}
            feeAmount={payTarget.fee_amount}
            trackPaymentsFrom={loan.track_payments_from}
            defaultCardId={loan.default_card_id}
            defaultCategoryId={loan.default_category_id}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setPayTarget(null)}
            onSaved={(updated) => {
              setPayTarget(null);
              setDetail(updated);
              onChanged();
            }}
          />
        )}

        {updatingScheduleWithAi && (
          <LoanImportModal
            targetLoan={{ id: loan.id, name: loan.name }}
            onClose={() => setUpdatingScheduleWithAi(false)}
            onParsed={(result) => {
              setUpdatingScheduleWithAi(false);
              setParsedScheduleUpdate(result);
            }}
          />
        )}

        {parsedScheduleUpdate && (
          <LoanScheduleMergeModal
            loanDetail={detail}
            parsed={parsedScheduleUpdate}
            onClose={() => setParsedScheduleUpdate(null)}
            onBack={() => {
              setParsedScheduleUpdate(null);
              setUpdatingScheduleWithAi(true);
            }}
            onApplied={(updated) => {
              setParsedScheduleUpdate(null);
              setDetail(updated);
              onChanged();
            }}
          />
        )}
      </div>
    );
  }

  // ---------------- Portfolio List View ----------------
  return (
    <div className="space-y-6">
      {sectionSwitcher}
      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Loans</div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {activeBankCount}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {paidInFullCount > 0 ? `${paidInFullCount} paid in full · ` : ""}
            Original: {formatRon(portfolioStats.totalOriginalRon)}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Total Remaining Debt
          </div>
          <div className="mt-1.5 text-2xl font-bold text-rose-600 dark:text-rose-400">
            {formatRon(portfolioStats.totalRemainingRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Across all currencies (RON eq.)
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Due in {month}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {formatRon(portfolioStats.nextMonthDueRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Included in cashflow timeline
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Delayed Installments
          </div>
          <div className="mt-1.5 text-2xl font-bold text-amber-600 dark:text-amber-400">
            {portfolioStats.delayedCount}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Rescheduled to custom dates
          </div>
        </div>
      </div>

      {/* Expanding Loans Assistant */}
      <LoansAssistantBar
        loans={loans}
        month={month}
        settings={settings}
        onChanged={onChanged}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Loans & Amortization Schedules
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Track mortgages, personal loans, and shopping installments. Scheduled payments flow into
            your monthly timeline & reports automatically.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {loans.length > 0 && (
            <button
              type="button"
              aria-pressed={showPaidInFull}
              onClick={() => setShowPaidInFull((prev) => !prev)}
              title={
                showPaidInFull
                  ? "Hide loans already paid in full"
                  : "Show loans already paid in full"
              }
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                showPaidInFull
                  ? "border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                  : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              }`}
            >
              {showPaidInFull ? (
                <EyeOff className="h-3.5 w-3.5" />
              ) : (
                <Eye className="h-3.5 w-3.5" />
              )}
              {showPaidInFull ? "Hide paid in full" : "Show paid in full"}
              {paidInFullCount > 0 && (
                <span className="rounded-full bg-slate-200/80 dark:bg-slate-700 px-1.5 py-0.2 text-[10px] font-bold text-slate-700 dark:text-slate-200">
                  {paidInFullCount}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setImportingLoan(true)}
            title="Import Loan from Text or Document (AI)"
            aria-label="Import Loan from Text or Document"
            className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 hover:border-indigo-300 dark:hover:border-indigo-600 transition"
          >
            <Sparkles className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setPrefilledLoan(null);
              setCreatingLoan(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 transition"
          >
            <Plus className="h-4 w-4" />
            Add Loan
          </button>
        </div>
      </div>

      {loans.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <Landmark className="mx-auto h-10 w-10 text-slate-400" />
          <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            No loans tracked yet
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Add a mortgage with auto-calculated amortization (supporting future APR changes) or a
            shopping loan with your exact month-by-month breakdown.
          </p>
          <button
            type="button"
            onClick={() => setCreatingLoan(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
            Add Your First Loan
          </button>
        </div>
      ) : visibleLoans.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-500" />
          <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            All loans are paid in full
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {paidInFullCount} paid-in-full {paidInFullCount === 1 ? "loan is" : "loans are"}{" "}
            currently hidden.
          </p>
          <button
            type="button"
            onClick={() => setShowPaidInFull(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
          >
            <Eye className="h-4 w-4" />
            Show Paid-in-Full Loans
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleLoans.map((loan) => {
            const paidInFull = isLoanPaidInFull(loan);
            const pct =
              loan.principal > 0
                ? Math.min(
                    100,
                    Math.round(((loan.principal - loan.remaining_principal) / loan.principal) * 100)
                  )
                : 0;
            return (
              <div
                key={loan.id}
                className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs flex flex-col justify-between gap-4 hover:border-indigo-300 dark:hover:border-indigo-700 transition ${
                  paidInFull ? "opacity-85 hover:opacity-100" : ""
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <a
                      href={hrefForLoan(loan.id)}
                      onClick={(e) => {
                        if (isPlainLeftClick(e)) {
                          e.preventDefault();
                          onSelectLoan(loan.id);
                        }
                      }}
                      className="min-w-0 group"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: loan.color }}
                        />
                        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 truncate">
                          {loan.name}
                        </h3>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                        {loan.lender || loan.loan_type} ·{" "}
                        {loan.schedule_mode === "generated"
                          ? `${loan.current_apr}% APR`
                          : "Custom schedule"}
                      </p>
                    </a>
                    <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                      {paidInFull && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Paid in full
                        </span>
                      )}
                      {!paidInFull && loan.can_be_postponed && (
                        <span className="rounded-full bg-sky-100 dark:bg-sky-950/60 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                          Can postpone
                          {loan.max_postpone_days ? ` · ≤${loan.max_postpone_days}d` : ""}
                        </span>
                      )}
                      {loan.delayed_installments_count > 0 && (
                        <span className="rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                          {loan.delayed_installments_count} delayed
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-baseline justify-between">
                      <span className="text-xs text-slate-500 dark:text-slate-400">Remaining</span>
                      <span className="text-base font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                        {loan.remaining_principal.toFixed(2)} {loan.currency}
                      </span>
                    </div>
                    {loan.currency !== "RON" && (
                      <div className="text-right text-[11px] text-slate-400">
                        ≈ {formatRon(loan.remaining_principal_ron)}
                      </div>
                    )}
                    <div className="mt-2 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${pct}%`, backgroundColor: loan.color }}
                      />
                    </div>
                    <div className="mt-1 flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>{pct}% repaid</span>
                      <span>
                        {loan.paid_installments_count}/{loan.total_installments_count} installments
                      </span>
                    </div>
                  </div>
                </div>

                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-between gap-2 text-xs">
                  <div className="text-slate-600 dark:text-slate-400">
                    {loan.next_installment ? (
                      <>
                        Next: <strong>{loan.next_installment.effective_due_date}</strong> ·{" "}
                        {loan.next_installment.total_amount.toFixed(2)} {loan.currency}
                      </>
                    ) : (
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                        Paid in full
                      </span>
                    )}
                  </div>
                  <a
                    href={hrefForLoan(loan.id)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectLoan(loan.id);
                      }
                    }}
                    className="shrink-0 font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
                  >
                    Schedule →
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {importingLoan && (
        <LoanImportModal
          onClose={() => setImportingLoan(false)}
          onParsed={(result) => {
            setImportingLoan(false);
            setPrefilledLoan(result);
            setCreatingLoan(true);
          }}
        />
      )}

      {creatingLoan && (
        <LoanFormModal
          initialPrefill={prefilledLoan}
          cards={cards}
          categories={categories}
          onClose={() => {
            setCreatingLoan(false);
            setPrefilledLoan(null);
          }}
          onSaved={(saved) => {
            setCreatingLoan(false);
            setPrefilledLoan(null);
            onChanged();
            onSelectLoan(saved.loan.id);
          }}
        />
      )}
    </div>
  );
}
