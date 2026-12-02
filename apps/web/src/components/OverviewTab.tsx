import {
  ArrowDownLeft,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  CreditCard,
  HandCoins,
  Landmark,
  Percent,
  Receipt,
  Scale,
  Wallet,
} from "lucide-react";
import { formatCurrency, formatRon } from "../api";
import { isPlainLeftClick, type LoansSection, type TabId } from "../router";
import {
  formatCardType,
  isBenefitCardType,
  type Card,
  type Loan,
  type OverviewReport,
  type PersonalLoan,
  type WalletSummary,
} from "../types";
import {
  CategoryDonutChart,
  DailySpendingTrendChart,
  MonthlyCashflowChart,
} from "./Charts";

export function OverviewTab({
  report,
  cards,
  wallet,
  loans,
  personalLoans = [],
  hrefForTab,
  hrefForLoan,
  hrefForLoansSection,
  hrefForPersonalLoan,
  onNavigate,
  onOpenLoan,
  onOpenLoansSection,
  onOpenPersonalLoan,
}: {
  report: OverviewReport | null;
  cards: Card[];
  wallet?: WalletSummary | null;
  loans: Loan[];
  personalLoans?: PersonalLoan[];
  hrefForTab: (tab: TabId) => string;
  hrefForLoan: (loanId: string) => string;
  hrefForLoansSection?: (section: LoansSection) => string;
  hrefForPersonalLoan?: (personalLoanId: string) => string;
  onNavigate: (tab: TabId) => void;
  onOpenLoan: (loanId: string) => void;
  onOpenLoansSection?: (section: LoansSection) => void;
  onOpenPersonalLoan?: (personalLoanId: string) => void;
}) {
  if (!report) {
    return <div className="py-16 text-center text-slate-500 dark:text-slate-400">Loading reports...</div>;
  }

  const { summary } = report;
  const effectiveWallet = wallet ?? report.walletSummary ?? null;

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Income ({report.month})</span>
            <ArrowUpRight className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {formatRon(summary.incomeRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Savings rate: <span className="font-semibold text-emerald-600 dark:text-emerald-400">{summary.savingsRate}%</span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Total Expenses</span>
            <ArrowDownRight className="h-4 w-4 text-indigo-500 dark:text-indigo-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {formatRon(summary.expensesRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Incl. {formatRon(summary.commissionsRon)} commissions
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Net Cashflow</span>
            <Scale className="h-4 w-4 text-slate-500 dark:text-slate-400" />
          </div>
          <div
            className={`mt-2 text-2xl font-bold ${
              summary.netRon >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {summary.netRon >= 0 ? "+" : ""}
            {formatRon(summary.netRon)}
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {summary.txCount} transactions · {summary.receiptsCount} receipts ({summary.receiptItemsCount} items)
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Reconciliation Queue</span>
            <Landmark className="h-4 w-4 text-amber-500 dark:text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {summary.unmatchedBankCount}
            <span className="ml-1.5 text-sm font-normal text-slate-500 dark:text-slate-400">bank lines</span>
          </div>
          <div className="mt-1 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">{summary.unmatchedTxCount} unmatched entries</span>
            <a
              href={hrefForTab("bank")}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onNavigate("bank");
                }
              }}
              className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              Match now →
            </a>
          </div>
        </div>
      </div>

      {/* Cards & Balances Strip */}
      {cards.length > 0 && (() => {
        const liquidCardsBalance = cards
          .filter((c) => !isBenefitCardType(c.card_type))
          .reduce((s, c) => s + c.current_balance_ron, 0);
        const benefitCards = cards.filter((c) => isBenefitCardType(c.card_type));
        const benefitCardsBalance = benefitCards.reduce((s, c) => s + c.current_balance_ron, 0);
        return (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex flex-wrap items-center gap-2">
              <CreditCard className="h-4 w-4 text-indigo-500 dark:text-indigo-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Cards & Balances ({formatRon(liquidCardsBalance)})
              </h3>
              {benefitCards.length > 0 && (
                <span className="rounded-full bg-amber-50 dark:bg-amber-950/60 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  + {formatRon(benefitCardsBalance)} benefits
                </span>
              )}
            </div>
            <a
              href={hrefForTab("cards")}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onNavigate("cards");
                }
              }}
              className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              Manage cards & transfers →
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {cards.map((card) => (
              <div
                key={card.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: card.color }}
                    />
                    <span className="truncate">{card.name}</span>
                  </div>
                  <div className="text-[10px] uppercase text-slate-400 dark:text-slate-500">
                    {formatCardType(card.card_type)}
                    {card.last4 ? ` · •••• ${card.last4}` : ""}
                  </div>
                </div>
                <div
                  className={`text-sm font-bold whitespace-nowrap tabular-nums ${
                    card.current_balance_ron < 0
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-slate-900 dark:text-slate-100"
                  }`}
                >
                  {formatRon(card.current_balance_ron)}
                </div>
              </div>
            ))}
          </div>
        </div>
        );
      })()}

      {/* Cash Wallet Strip */}
      {effectiveWallet && effectiveWallet.holdings.length > 0 && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Cash Wallet ({formatRon(effectiveWallet.totalBalanceRon)})
              </h3>
            </div>
            <a
              href={hrefForTab("cards")}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onNavigate("cards");
                }
              }}
              className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              Manage wallet &amp; exchanges →
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {effectiveWallet.holdings.map((h) => (
              <div
                key={h.currency}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                    <span>{h.currency} Cash</span>
                  </div>
                  <div className="text-[10px] text-slate-400 dark:text-slate-500">
                    {h.currency !== "RON" ? `≈ ${formatRon(h.current_balance_ron)}` : "Local cash"}
                  </div>
                </div>
                <div
                  className={`text-sm font-bold whitespace-nowrap tabular-nums ${
                    h.current_balance < 0
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-slate-900 dark:text-slate-100"
                  }`}
                >
                  {formatCurrency(h.current_balance, h.currency)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Loans & Debt Strip */}
      {loans.length > 0 && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Banknote className="h-4 w-4 text-rose-500 dark:text-rose-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Loans & Remaining Debt (
                {formatRon(
                  report.loansSummary?.totalRemainingRon ??
                    loans.reduce((s, l) => s + l.remaining_principal_ron, 0)
                )}
                )
              </h3>
              {report.loansSummary && report.loansSummary.monthlyInstallmentsDueRon > 0 && (
                <span className="rounded-full bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                  {formatRon(report.loansSummary.monthlyInstallmentsDueRon)} due in {report.month}
                </span>
              )}
            </div>
            <a
              href={hrefForTab("loans")}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onNavigate("loans");
                }
              }}
              className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              Manage loans & schedules →
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {loans.map((loan) => (
              <a
                key={loan.id}
                href={hrefForLoan(loan.id)}
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    onOpenLoan(loan.id);
                  }
                }}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5 flex items-center justify-between gap-2 hover:border-indigo-300 dark:hover:border-indigo-700 transition"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: loan.color }}
                    />
                    <span className="truncate">{loan.name}</span>
                  </div>
                  <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                    {loan.next_installment
                      ? `Next: ${loan.next_installment.effective_due_date}`
                      : "Paid in full"}
                  </div>
                </div>
                <div className="text-right whitespace-nowrap">
                  <div className="text-sm font-bold tabular-nums text-rose-600 dark:text-rose-400">
                    {loan.remaining_principal.toFixed(2)} {loan.currency}
                  </div>
                </div>
              </a>
            ))}
          </div>
        </div>
      )}

      {/* Lending & Borrowing Strip */}
      {personalLoans.length > 0 && (() => {
        const openPersonal = personalLoans.filter((p) => p.status === "open");
        const displayList = (openPersonal.length > 0 ? openPersonal : personalLoans).slice(0, 8);
        const lentRon =
          report.personalLoansSummary?.totalLentRemainingRon ??
          openPersonal
            .filter((p) => p.direction === "lent")
            .reduce((s, p) => s + p.remaining_amount_ron, 0);
        const borrowedRon =
          report.personalLoansSummary?.totalBorrowedRemainingRon ??
          openPersonal
            .filter((p) => p.direction === "borrowed")
            .reduce((s, p) => s + p.remaining_amount_ron, 0);
        const netRon = lentRon - borrowedRon;

        return (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex flex-wrap items-center gap-2">
                <HandCoins className="h-4 w-4 text-indigo-500 dark:text-indigo-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Lending &amp; Borrowing (
                  {netRon >= 0 ? "+" : ""}
                  {formatRon(netRon)} net)
                </h3>
                {lentRon > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    <ArrowUpRight className="h-3 w-3" />
                    Owed to you: {formatRon(lentRon)}
                  </span>
                )}
                {borrowedRon > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                    <ArrowDownLeft className="h-3 w-3" />
                    You owe: {formatRon(borrowedRon)}
                  </span>
                )}
              </div>
              <a
                href={hrefForLoansSection ? hrefForLoansSection("personal") : hrefForTab("loans")}
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    if (onOpenLoansSection) {
                      onOpenLoansSection("personal");
                    } else {
                      onNavigate("loans");
                    }
                  }
                }}
                className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
              >
                Manage lending &amp; borrowing →
              </a>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {displayList.map((item) => (
                <a
                  key={item.id}
                  href={hrefForPersonalLoan ? hrefForPersonalLoan(item.id) : hrefForTab("loans")}
                  onClick={(e) => {
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      if (onOpenPersonalLoan) {
                        onOpenPersonalLoan(item.id);
                      } else if (onOpenLoansSection) {
                        onOpenLoansSection("personal");
                      } else {
                        onNavigate("loans");
                      }
                    }
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5 flex items-center justify-between gap-2 hover:border-indigo-300 dark:hover:border-indigo-700 transition"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="truncate">{item.person_name}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                      {item.direction === "lent" ? "Lent" : "Borrowed"}
                      {item.title ? ` · ${item.title}` : ""}
                      {item.is_overdue ? " · Overdue" : ""}
                    </div>
                  </div>
                  <div className="text-right whitespace-nowrap">
                    <div
                      className={`text-sm font-bold tabular-nums ${
                        item.status !== "open"
                          ? "text-slate-500 dark:text-slate-400"
                          : item.direction === "lent"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {formatCurrency(
                        item.status === "open" ? item.remaining_amount : item.principal,
                        item.currency
                      )}
                    </div>
                  </div>
                </a>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Main Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            6-Month Income vs Expenses & Commissions
          </h3>
          <MonthlyCashflowChart data={report.monthlySeries} />
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Spending by Category ({report.month})
          </h3>
          <CategoryDonutChart categories={report.categoryBreakdown} />
        </div>
      </div>

      {/* Cumulative Daily Trend & Budget Limits */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Daily & Cumulative Spending ({report.month})
          </h3>
          <DailySpendingTrendChart series={report.dailySeries} />
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Category Budgets (RON)
            </h3>
            <a
              href={hrefForTab("settings")}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onNavigate("settings");
                }
              }}
              className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              Edit limits
            </a>
          </div>
          <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
            {report.categoryBreakdown
              .filter((c) => c.limitRon > 0 || c.spentRon > 0)
              .map((cat) => {
                const pct =
                  cat.limitRon > 0 ? Math.min(100, Math.round((cat.spentRon / cat.limitRon) * 100)) : 0;
                const over = cat.limitRon > 0 && cat.spentRon > cat.limitRon;
                return (
                  <div key={cat.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-300 flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: cat.color }}
                        />
                        {cat.name}
                      </span>
                      <span className={over ? "font-semibold text-rose-600 dark:text-rose-400" : "text-slate-600 dark:text-slate-400"}>
                        {formatRon(cat.spentRon)}
                        {cat.limitRon > 0 ? ` / ${formatRon(cat.limitRon)}` : ""}
                      </span>
                    </div>
                    {cat.limitRon > 0 && (
                      <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            over ? "bg-rose-500" : "bg-indigo-500"
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {/* Multi-currency breakdown + Top Receipt Items */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center gap-2 mb-3">
            <Percent className="h-4 w-4 text-slate-500 dark:text-slate-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Spending by Original Currency & Commissions
            </h3>
          </div>
          {report.currencyBreakdown.length === 0 ? (
            <p className="text-sm text-slate-400 dark:text-slate-500 py-6 text-center">No expenses this month.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-left text-slate-400 dark:text-slate-500">
                    <th className="py-2">Currency</th>
                    <th className="py-2 text-right">Original</th>
                    <th className="py-2 text-right">Settled (RON)</th>
                    <th className="py-2 text-right">Commissions</th>
                    <th className="py-2 text-right">Total RON</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.currencyBreakdown.map((row) => (
                    <tr key={row.currency}>
                      <td className="py-2 font-semibold text-slate-800 dark:text-slate-200">
                        {row.currency} <span className="text-slate-400 dark:text-slate-500 font-normal">({row.txCount})</span>
                      </td>
                      <td className="py-2 text-right text-slate-600 dark:text-slate-400">
                        {row.originalTotal.toFixed(2)} {row.currency}
                      </td>
                      <td className="py-2 text-right text-slate-700 dark:text-slate-300">{formatRon(row.amountRon)}</td>
                      <td className="py-2 text-right text-rose-600 dark:text-rose-400">{formatRon(row.commissionRon)}</td>
                      <td className="py-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                        {formatRon(row.totalRon)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Receipt className="h-4 w-4 text-slate-500 dark:text-slate-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Top Receipt Line Items ({report.month})
              </h3>
            </div>
            <a
              href={hrefForTab("receipts")}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onNavigate("receipts");
                }
              }}
              className="text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              View receipts →
            </a>
          </div>
          {report.topReceiptItems.length === 0 ? (
            <p className="text-sm text-slate-400 dark:text-slate-500 py-6 text-center">
              Upload a receipt photo to track individual items here.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-left text-slate-400 dark:text-slate-500">
                    <th className="py-2">Item</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Times</th>
                    <th className="py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.topReceiptItems.map((item, i) => (
                    <tr key={`${item.name}-${i}`}>
                      <td className="py-2 font-medium text-slate-800 dark:text-slate-200">{item.name}</td>
                      <td className="py-2 text-right text-slate-600 dark:text-slate-400">{item.totalQuantity}</td>
                      <td className="py-2 text-right text-slate-500 dark:text-slate-400">{item.occurrences}x</td>
                      <td className="py-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                        {item.totalSpent.toFixed(2)} {item.currency}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
