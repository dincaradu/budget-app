import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  HandCoins,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  UserCheck,
  Wallet,
  XCircle,
} from "lucide-react";
import { api, formatCurrency, formatRon } from "../api";
import { isPlainLeftClick } from "../router";
import type {
  Card,
  Category,
  FxRate,
  PersonalLoan,
  PersonalLoanDetail,
  PersonalLoanDirection,
  PersonalLoanStatus,
} from "../types";
import {
  DeletePersonalLoanDialog,
  PersonalLoanFormModal,
  RecordRepaymentModal,
} from "./PersonalLoanModals";

type DirectionFilter = "all" | PersonalLoanDirection;
type StatusFilter = "all" | PersonalLoanStatus;

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

/** Lending & Borrowing portfolio + detail view inside the Loans tab. */
export function PersonalLoansSection({
  personalLoans,
  cards,
  categories,
  fxRates,
  selectedPersonalLoanId,
  hrefForPersonalLoan,
  onSelectPersonalLoan,
  onChanged,
}: {
  personalLoans: PersonalLoan[];
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  selectedPersonalLoanId: string | null;
  hrefForPersonalLoan: (id: string) => string;
  onSelectPersonalLoan: (id: string | null) => void;
  onChanged: () => void | Promise<void>;
}) {
  const [detail, setDetail] = useState<PersonalLoanDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [search, setSearch] = useState("");

  const [creatingDirection, setCreatingDirection] = useState<PersonalLoanDirection | null>(null);
  const [editingLoan, setEditingLoan] = useState<PersonalLoan | null>(null);
  const [repayTarget, setRepayTarget] = useState<PersonalLoan | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PersonalLoan | null>(null);

  const loadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await api.getPersonalLoanDetail(id);
      setDetail(res);
    } catch (err) {
      setDetail(null);
      setDetailError(err instanceof Error ? err.message : "Failed to load details");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (selectedPersonalLoanId) {
      void loadDetail(selectedPersonalLoanId);
    } else {
      setDetail(null);
      setDetailError(null);
    }
  }, [selectedPersonalLoanId, loadDetail]);

  const stats = useMemo(() => {
    let lentRemainingRon = 0;
    let openLentCount = 0;
    let borrowedRemainingRon = 0;
    let openBorrowedCount = 0;
    let overdueCount = 0;
    let settledCount = 0;

    for (const loan of personalLoans) {
      if (loan.is_overdue) overdueCount += 1;
      if (loan.status === "settled" || loan.status === "forgiven") settledCount += 1;
      if (loan.direction === "lent" && loan.status === "open") {
        openLentCount += 1;
        lentRemainingRon += loan.remaining_amount_ron;
      } else if (loan.direction === "borrowed" && loan.status === "open") {
        openBorrowedCount += 1;
        borrowedRemainingRon += loan.remaining_amount_ron;
      }
    }

    const lentRon = round2(lentRemainingRon);
    const borrowedRon = round2(borrowedRemainingRon);
    return {
      lentRemainingRon: lentRon,
      openLentCount,
      borrowedRemainingRon: borrowedRon,
      openBorrowedCount,
      netPositionRon: round2(lentRon - borrowedRon),
      overdueCount,
      settledCount,
    };
  }, [personalLoans]);

  const peopleBalances = useMemo(() => {
    const byPerson = new Map<
      string,
      {
        personName: string;
        lentRemainingRon: number;
        borrowedRemainingRon: number;
        openCount: number;
      }
    >();

    for (const loan of personalLoans) {
      if (loan.status !== "open") continue;
      const cleanName = loan.person_name.trim();
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      const cur = byPerson.get(key) ?? {
        personName: cleanName,
        lentRemainingRon: 0,
        borrowedRemainingRon: 0,
        openCount: 0,
      };
      cur.openCount += 1;
      if (loan.direction === "lent") {
        cur.lentRemainingRon += loan.remaining_amount_ron;
      } else {
        cur.borrowedRemainingRon += loan.remaining_amount_ron;
      }
      byPerson.set(key, cur);
    }

    return Array.from(byPerson.values())
      .map((p) => ({
        personName: p.personName,
        netRon: round2(p.lentRemainingRon - p.borrowedRemainingRon),
        openCount: p.openCount,
      }))
      .sort((a, b) => Math.abs(b.netRon) - Math.abs(a.netRon) || a.personName.localeCompare(b.personName));
  }, [personalLoans]);

  const existingPeople = useMemo(() => {
    const unique = new Set<string>();
    for (const l of personalLoans) {
      if (l.person_name.trim()) unique.add(l.person_name.trim());
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b));
  }, [personalLoans]);

  const filteredLoans = useMemo(() => {
    const q = search.trim().toLowerCase();
    return personalLoans.filter((loan) => {
      if (directionFilter !== "all" && loan.direction !== directionFilter) return false;
      if (statusFilter !== "all" && loan.status !== statusFilter) return false;
      if (q) {
        const hay = `${loan.person_name} ${loan.title} ${loan.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [personalLoans, directionFilter, statusFilter, search]);

  async function handleStatusToggle(loan: PersonalLoan, nextStatus: "forgiven" | "open") {
    const updated = await api.updatePersonalLoanStatus(loan.id, { status: nextStatus });
    if (detail && detail.loan.id === loan.id) {
      setDetail(updated);
    }
    await onChanged();
  }

  async function handleUndoPayment(loanId: string, paymentId: string) {
    const updated = await api.deletePersonalLoanPayment(loanId, paymentId);
    setDetail(updated);
    await onChanged();
  }

  // ---------------- Detail View ----------------
  if (selectedPersonalLoanId) {
    if (loadingDetail && !detail) {
      return (
        <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
          Loading lending &amp; borrowing details...
        </div>
      );
    }

    if (detailError || !detail) {
      return (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
          <p className="text-sm text-rose-600 dark:text-rose-400">
            {detailError || "Item not found"}
          </p>
          <button
            type="button"
            onClick={() => onSelectPersonalLoan(null)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Lending &amp; Borrowing
          </button>
        </div>
      );
    }

    const { loan, payments, initialTransaction } = detail;

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onSelectPersonalLoan(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All Lending &amp; Borrowing
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ backgroundColor: loan.color }}
                />
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {loan.person_name}
                  {loan.title ? ` — ${loan.title}` : ""}
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                    loan.direction === "lent"
                      ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                      : "bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {loan.direction === "lent" ? (
                    <ArrowUpRight className="h-3 w-3" />
                  ) : (
                    <ArrowDownLeft className="h-3 w-3" />
                  )}
                  {loan.direction === "lent" ? "Lent" : "Borrowed"}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                    loan.status === "settled"
                      ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                      : loan.status === "forgiven"
                        ? "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                        : loan.is_overdue
                          ? "bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300"
                          : "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300"
                  }`}
                >
                  {loan.status === "open" && loan.is_overdue ? "Overdue" : loan.status}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Date {loan.loan_date}
                {loan.due_date ? ` · Due ${loan.due_date}` : ""}
                {loan.settled_date ? ` · Closed ${loan.settled_date}` : ""}
                {loan.default_card_name ? ` · Account: ${loan.default_card_name}` : " · Cash Wallet"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {loan.status === "open" && (
              <>
                <button
                  type="button"
                  onClick={() => setRepayTarget(loan)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Record Repayment
                </button>
                <button
                  type="button"
                  onClick={() => void handleStatusToggle(loan, "forgiven")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/60"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  {loan.direction === "lent" ? "Write Off / Forgive" : "Mark Forgiven"}
                </button>
              </>
            )}
            {loan.status === "forgiven" && (
              <button
                type="button"
                onClick={() => void handleStatusToggle(loan, "open")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reopen
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditingLoan(loan)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => setDeleteTarget(loan)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900/70 px-3 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Original Amount
            </div>
            <div className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              {formatCurrency(loan.principal, loan.currency)}
            </div>
            {loan.currency !== "RON" && (
              <div className="mt-0.5 text-xs text-slate-400">≈ {formatRon(loan.principal_ron)}</div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Total Repaid ({loan.payment_count})
            </div>
            <div className="mt-1.5 text-xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {formatCurrency(loan.repaid_amount, loan.currency)}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {loan.progress_pct}% completed
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Remaining Balance
            </div>
            <div
              className={`mt-1.5 text-xl font-bold tabular-nums ${
                loan.remaining_amount === 0
                  ? "text-emerald-600 dark:text-emerald-400"
                  : loan.direction === "lent"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-rose-600 dark:text-rose-400"
              }`}
            >
              {formatCurrency(loan.remaining_amount, loan.currency)}
            </div>
            {loan.currency !== "RON" && (
              <div className="mt-0.5 text-xs text-slate-400">
                ≈ {formatRon(loan.remaining_amount_ron)}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Initial Timeline Transaction
            </div>
            <div className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
              {initialTransaction ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                  <Lock className="h-3.5 w-3.5" />
                  Recorded ({initialTransaction.type === "income" ? "+" : "-"}
                  {formatRon(initialTransaction.total_ron)})
                </span>
              ) : loan.initial_transaction_id ? (
                <span className="text-slate-500 dark:text-slate-400">Linked</span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">Tracked only (no tx)</span>
              )}
            </div>
            {loan.notes && (
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                {loan.notes}
              </div>
            )}
          </div>
        </div>

        {/* Repayments Table */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Repayment History
            </h3>
            {loan.status === "open" && (
              <button
                type="button"
                onClick={() => setRepayTarget(loan)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Repayment
              </button>
            )}
          </div>

          {payments.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No repayments recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-left text-slate-500 dark:text-slate-400">
                    <th className="px-4 py-2.5 font-medium">Date</th>
                    <th className="px-4 py-2.5 font-medium">Account</th>
                    <th className="px-4 py-2.5 font-medium text-right">Amount</th>
                    <th className="px-4 py-2.5 font-medium text-right">Commission</th>
                    <th className="px-4 py-2.5 font-medium">Notes</th>
                    <th className="px-4 py-2.5 font-medium text-center">Timeline</th>
                    <th className="px-4 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {payments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-2.5 whitespace-nowrap font-medium text-slate-800 dark:text-slate-200">
                        {p.payment_date}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {p.card_name ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-200">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: p.card_color ?? "#6366f1" }}
                            />
                            {p.card_name}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            <Wallet className="h-3 w-3" />
                            Cash Wallet
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {formatCurrency(p.amount, loan.currency)}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap text-slate-500 dark:text-slate-400 tabular-nums">
                        {p.commission_ron > 0 ? formatRon(p.commission_ron) : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300 max-w-xs truncate">
                        {p.notes || "—"}
                      </td>
                      <td className="px-4 py-2.5 text-center whitespace-nowrap">
                        {p.transaction_id ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" />
                            Recorded
                          </span>
                        ) : (
                          <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Track only
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleUndoPayment(loan.id, p.id)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Undo
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {editingLoan && (
          <PersonalLoanFormModal
            loan={editingLoan}
            existingPeople={existingPeople}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setEditingLoan(null)}
            onSaved={(updated) => {
              setEditingLoan(null);
              setDetail(updated);
              void onChanged();
            }}
          />
        )}

        {repayTarget && (
          <RecordRepaymentModal
            loan={repayTarget}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            onClose={() => setRepayTarget(null)}
            onSaved={(updated) => {
              setRepayTarget(null);
              setDetail(updated);
              void onChanged();
            }}
          />
        )}

        {deleteTarget && (
          <DeletePersonalLoanDialog
            loan={deleteTarget}
            onClose={() => setDeleteTarget(null)}
            onDeleted={() => {
              setDeleteTarget(null);
              onSelectPersonalLoan(null);
              void onChanged();
            }}
          />
        )}
      </div>
    );
  }

  // ---------------- Portfolio View ----------------
  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Owed to You (Lent)</span>
            <ArrowUpRight className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
            {formatRon(stats.lentRemainingRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {stats.openLentCount} open lent {stats.openLentCount === 1 ? "item" : "items"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>You Owe (Borrowed)</span>
            <ArrowDownLeft className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-rose-600 dark:text-rose-400 tabular-nums">
            {formatRon(stats.borrowedRemainingRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {stats.openBorrowedCount} open borrowed{" "}
            {stats.openBorrowedCount === 1 ? "item" : "items"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Net Position</span>
            <HandCoins className="h-4 w-4 text-indigo-500" />
          </div>
          <div
            className={`mt-1.5 text-2xl font-bold tabular-nums ${
              stats.netPositionRon >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {stats.netPositionRon >= 0 ? "+" : ""}
            {formatRon(stats.netPositionRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Lent remaining minus borrowed
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Overdue / Closed</span>
            <AlertTriangle className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {stats.overdueCount}
            <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
              overdue
            </span>
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {stats.settledCount} settled or forgiven
          </div>
        </div>
      </div>

      {/* People Net Balances */}
      {peopleBalances.length > 0 && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <UserCheck className="h-4 w-4 text-indigo-500" />
            <span>Net Balance by Person</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {peopleBalances.map((p) => {
              const active = search.trim().toLowerCase() === p.personName.toLowerCase();
              return (
                <button
                  key={p.personName}
                  type="button"
                  onClick={() => {
                    setStatusFilter("open");
                    setDirectionFilter("all");
                    setSearch(active ? "" : p.personName);
                  }}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200"
                      : "border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 text-slate-700 dark:text-slate-200 hover:border-indigo-300 dark:hover:border-indigo-700"
                  }`}
                >
                  <span className="font-semibold">{p.personName}</span>
                  <span
                    className={`tabular-nums font-bold ${
                      p.netRon > 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : p.netRon < 0
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-slate-500"
                    }`}
                  >
                    {p.netRon > 0
                      ? `owes you ${formatRon(p.netRon)}`
                      : p.netRon < 0
                        ? `you owe ${formatRon(Math.abs(p.netRon))}`
                        : "settled"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Header + Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Lending &amp; Borrowing
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Track money lent to friends or borrowed from others. Payments flow into your Timeline,
            card/cash balances, and Bank Matching.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCreatingDirection("lent")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition"
          >
            <ArrowUpRight className="h-4 w-4" />
            Lend Money
          </button>
          <button
            type="button"
            onClick={() => setCreatingDirection("borrowed")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition"
          >
            <ArrowDownLeft className="h-4 w-4" />
            Borrow Money
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
            {(["all", "lent", "borrowed"] as DirectionFilter[]).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirectionFilter(dir)}
                className={`rounded-md px-3 py-1 capitalize transition ${
                  directionFilter === dir
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                {dir === "all" ? "All" : dir === "lent" ? "Lent" : "Borrowed"}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
            {(["open", "settled", "forgiven", "all"] as StatusFilter[]).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-md px-3 py-1 capitalize transition ${
                  statusFilter === st
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="relative min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by person or reason..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Cards Grid */}
      {filteredLoans.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <HandCoins className="mx-auto h-10 w-10 text-slate-400" />
          <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            {personalLoans.length === 0
              ? "No personal lending or borrowing tracked yet"
              : "No items match your current filters"}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Record money you lent to someone or borrowed from someone, track partial repayments,
            and keep your balances synced automatically.
          </p>
          {personalLoans.length === 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreatingDirection("lent")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <ArrowUpRight className="h-4 w-4" />
                Lend Money
              </button>
              <button
                type="button"
                onClick={() => setCreatingDirection("borrowed")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                <ArrowDownLeft className="h-4 w-4" />
                Borrow Money
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredLoans.map((loan) => (
            <div
              key={loan.id}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs flex flex-col justify-between gap-4 hover:border-indigo-300 dark:hover:border-indigo-700 transition"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <a
                    href={hrefForPersonalLoan(loan.id)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectPersonalLoan(loan.id);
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
                        {loan.person_name}
                      </h3>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                      {loan.title || (loan.direction === "lent" ? "Money lent" : "Money borrowed")} ·{" "}
                      {loan.loan_date}
                    </p>
                  </a>

                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        loan.direction === "lent"
                          ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                          : "bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300"
                      }`}
                    >
                      {loan.direction === "lent" ? "Lent" : "Borrowed"}
                    </span>
                    {loan.is_overdue && (
                      <span className="rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                        Overdue
                      </span>
                    )}
                    {loan.status !== "open" && (
                      <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600 dark:text-slate-300">
                        {loan.status}
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {loan.status === "open" ? "Remaining" : "Original"}
                    </span>
                    <span
                      className={`text-base font-bold tabular-nums ${
                        loan.status !== "open"
                          ? "text-slate-700 dark:text-slate-300"
                          : loan.direction === "lent"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {formatCurrency(
                        loan.status === "open" ? loan.remaining_amount : loan.principal,
                        loan.currency
                      )}
                    </span>
                  </div>
                  {loan.currency !== "RON" && (
                    <div className="text-right text-[11px] text-slate-400">
                      ≈{" "}
                      {formatRon(
                        loan.status === "open" ? loan.remaining_amount_ron : loan.principal_ron
                      )}
                    </div>
                  )}
                  <div className="mt-2 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${loan.progress_pct}%`, backgroundColor: loan.color }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span>{loan.progress_pct}% repaid</span>
                    <span>
                      {formatCurrency(loan.repaid_amount, loan.currency)} /{" "}
                      {formatCurrency(loan.principal, loan.currency)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-between gap-2 text-xs">
                <div className="text-slate-500 dark:text-slate-400 truncate">
                  {loan.status === "open"
                    ? loan.due_date
                      ? `Due ${loan.due_date}`
                      : loan.default_card_name || "Cash Wallet"
                    : `Closed ${loan.settled_date ?? loan.loan_date}`}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {loan.status === "open" && (
                    <button
                      type="button"
                      onClick={() => setRepayTarget(loan)}
                      className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      Repay
                    </button>
                  )}
                  <a
                    href={hrefForPersonalLoan(loan.id)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectPersonalLoan(loan.id);
                      }
                    }}
                    className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
                  >
                    Details →
                  </a>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {creatingDirection && (
        <PersonalLoanFormModal
          initialDirection={creatingDirection}
          existingPeople={existingPeople}
          cards={cards}
          categories={categories}
          fxRates={fxRates}
          onClose={() => setCreatingDirection(null)}
          onSaved={(saved) => {
            setCreatingDirection(null);
            void onChanged();
            onSelectPersonalLoan(saved.loan.id);
          }}
        />
      )}

      {repayTarget && (
        <RecordRepaymentModal
          loan={repayTarget}
          cards={cards}
          categories={categories}
          fxRates={fxRates}
          onClose={() => setRepayTarget(null)}
          onSaved={() => {
            setRepayTarget(null);
            void onChanged();
          }}
        />
      )}
    </div>
  );
}
