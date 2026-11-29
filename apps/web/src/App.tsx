import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeftRight,
  Banknote,
  BarChart3,
  Coins,
  Landmark,
  Receipt,
  Repeat,
  Settings,
  Wallet,
} from "lucide-react";
import { api } from "./api";
import { BankReconciliationTab } from "./components/BankReconciliationTab";
import { BudgetsSettingsTab } from "./components/BudgetsSettingsTab";
import { CardsTab } from "./components/CardsTab";
import { ExchangeRatesTab } from "./components/ExchangeRatesTab";
import { LoansTab } from "./components/LoansTab";
import { MonthPicker } from "./components/MonthPicker";
import { OverviewTab } from "./components/OverviewTab";
import { ReceiptsTab } from "./components/ReceiptsTab";
import { RecurringTab } from "./components/RecurringTab";
import { ThemeSelector } from "./components/ThemeSelector";
import { getDefaultTimelineRange, TransactionsTab } from "./components/TransactionsTab";
import {
  createDefaultRoute,
  isPlainLeftClick,
  useAppRoute,
  type TabId,
} from "./router";
import { useTheme } from "./theme";
import type {
  BankEntry,
  BankImport,
  Card,
  CardTransfer,
  Category,
  CurrencyExchange,
  FxRate,
  Loan,
  OverviewReport,
  Receipt as ReceiptType,
  RecurringExpense,
  SettingsStatus,
  Transaction,
  WalletSummary,
} from "./types";

export function App() {
  const { theme, setTheme } = useTheme();
  const {
    route,
    navigate,
    navigateToTab,
    setMonth,
    setReceiptId,
    setLoanId,
    setRecurringId,
    setTransactionFilters,
    setBankStatus,
    hrefForTab,
    hrefForReceipt,
    hrefForLoan,
    hrefForRecurring,
  } = useAppRoute();
  const tab = route.tab;
  const month = route.month;

  const [report, setReport] = useState<OverviewReport | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [cardTransfers, setCardTransfers] = useState<CardTransfer[]>([]);
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [exchanges, setExchanges] = useState<CurrencyExchange[]>([]);
  const [loans, setLoans] = useState<Loan[]>([]);
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringExpense[]>([]);
  const [fxRates, setFxRates] = useState<FxRate[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [allUnmatchedTx, setAllUnmatchedTx] = useState<Transaction[]>([]);
  const [bankEntries, setBankEntries] = useState<BankEntry[]>([]);
  const [bankImports, setBankImports] = useState<BankImport[]>([]);
  const [receipts, setReceipts] = useState<ReceiptType[]>([]);
  const [receiptsLoaded, setReceiptsLoaded] = useState(false);
  const [settings, setSettings] = useState<SettingsStatus | null>(null);

  const refreshAll = useCallback(async () => {
    const { fromMonth, toMonth } = getDefaultTimelineRange(month);
    const [
      ov,
      cats,
      cardList,
      transfers,
      walletSummary,
      exchangeList,
      loanList,
      recurringList,
      rates,
      txs,
      unmatchedTxs,
      bank,
      imports,
      rcps,
      st,
    ] = await Promise.all([
      api.getOverview(month),
      api.getCategories(),
      api.getCards(),
      api.getCardTransfers(),
      api.getWallet(),
      api.getExchanges(),
      api.getLoans(),
      api.getRecurringExpenses(month),
      api.getFxRates(),
      api.getTransactions({ fromMonth, toMonth }),
      api.getTransactions({ status: "unmatched", includePlanned: "false" }),
      api.getBankEntries("all"),
      api.getBankImports(),
      api.getReceipts(),
      api.getSettings(),
    ]);
    setReport(ov);
    setCategories(cats);
    setCards(cardList);
    setCardTransfers(transfers);
    setWallet(walletSummary);
    setExchanges(exchangeList);
    setLoans(loanList);
    setRecurringExpenses(recurringList);
    setFxRates(rates);
    setTransactions(txs);
    setAllUnmatchedTx(unmatchedTxs);
    setBankEntries(bank);
    setBankImports(imports);
    setReceipts(rcps);
    setReceiptsLoaded(true);
    setSettings(st);
  }, [month]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const unmatchedBankCount = bankEntries.filter((b) => b.status === "unmatched").length;
  const activeLoansCount = loans.filter((l) => l.remaining_installments_count > 0).length;
  const activeRecurringCount = recurringExpenses.filter((r) => r.is_active).length;

  const navItems: Array<{ id: TabId; label: string; icon: typeof BarChart3; badge?: number }> = [
    { id: "overview", label: "Charts & Reports", icon: BarChart3 },
    { id: "transactions", label: "Timeline", icon: ArrowLeftRight },
    { id: "recurring", label: "Recurring", icon: Repeat, badge: activeRecurringCount || undefined },
    { id: "cards", label: "Wallet", icon: Wallet, badge: cards.length || undefined },
    { id: "loans", label: "Loans", icon: Banknote, badge: activeLoansCount || undefined },
    { id: "bank", label: "Bank Matching", icon: Landmark, badge: unmatchedBankCount },
    { id: "receipts", label: "Receipts & Items", icon: Receipt },
    { id: "rates", label: "Exchange Rates", icon: Coins },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-4">
          <a
            href={hrefForTab("overview")}
            onClick={(e) => {
              if (isPlainLeftClick(e)) {
                e.preventDefault();
                navigateToTab("overview");
              }
            }}
            className="flex items-center gap-3"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <Wallet className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-tight">Budget RON</h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Multi-currency tracking · Bank reconciliation · AI receipt items
              </p>
            </div>
          </a>

          <div className="flex flex-wrap items-center gap-3">
            <MonthPicker value={month} onChange={setMonth} />
            <ThemeSelector theme={theme} onChange={setTheme} />
            <a
              href={hrefForTab("settings")}
              aria-label="Settings"
              title="Settings"
              aria-current={tab === "settings" ? "page" : undefined}
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  navigateToTab("settings");
                }
              }}
              className={`h-8 w-8 inline-flex items-center justify-center rounded-lg border transition ${
                tab === "settings"
                  ? "border-indigo-600 bg-indigo-50 text-indigo-600 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-400"
                  : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-slate-100"
              }`}
            >
              <Settings className="h-4 w-4" />
            </a>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav aria-label="Main navigation" className="mx-auto max-w-7xl px-4 sm:px-6 flex gap-1 overflow-x-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <a
                key={item.id}
                href={hrefForTab(item.id)}
                aria-current={active ? "page" : undefined}
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    navigateToTab(item.id);
                  }
                }}
                className={`inline-flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap transition ${
                  active
                    ? "border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400"
                    : "border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
                {item.badge ? (
                  <span className="rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                    {item.badge}
                  </span>
                ) : null}
              </a>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main
        className={
          tab === "transactions"
            ? "mx-auto w-fit min-w-[min(100%,80rem)] max-w-full px-4 sm:px-6 py-6"
            : "mx-auto max-w-7xl px-4 sm:px-6 py-6"
        }
      >
        {tab === "overview" && (
          <OverviewTab
            report={report}
            cards={cards}
            wallet={wallet}
            loans={loans}
            hrefForTab={hrefForTab}
            hrefForLoan={hrefForLoan}
            onNavigate={navigateToTab}
            onOpenLoan={(id) =>
              navigate({ ...createDefaultRoute("loans", month), loanId: id })
            }
          />
        )}
        {tab === "transactions" && (
          <TransactionsTab
            month={month}
            transactions={transactions}
            categories={categories}
            cards={cards}
            wallet={wallet}
            fxRates={fxRates}
            loans={loans}
            filterType={route.txType}
            filterStatus={route.txStatus}
            filterCardId={route.txCardId}
            search={route.txSearch}
            excludedCategoryIds={route.txExcludedCategoryIds}
            onFilterChange={setTransactionFilters}
            hrefForReceipt={hrefForReceipt}
            onOpenReceipt={(id) =>
              navigate({ ...createDefaultRoute("receipts", month), receiptId: id })
            }
            hrefForLoan={hrefForLoan}
            onOpenLoan={(id) =>
              navigate({ ...createDefaultRoute("loans", month), loanId: id })
            }
            hrefForRecurring={hrefForRecurring}
            onOpenRecurring={(id) =>
              navigate({ ...createDefaultRoute("recurring", month), recurringId: id })
            }
            onChanged={refreshAll}
          />
        )}
        {tab === "recurring" && (
          <RecurringTab
            month={month}
            recurringExpenses={recurringExpenses}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            selectedRecurringId={route.recurringId}
            hrefForRecurring={hrefForRecurring}
            onSelectRecurring={setRecurringId}
            onChanged={refreshAll}
          />
        )}
        {tab === "cards" && (
          <CardsTab
            cards={cards}
            transfers={cardTransfers}
            wallet={wallet}
            exchanges={exchanges}
            fxRates={fxRates}
            settings={settings}
            onViewCardTransactions={(cardId) =>
              navigate({ ...createDefaultRoute("transactions", month), txCardId: cardId })
            }
            onChanged={refreshAll}
          />
        )}
        {tab === "loans" && (
          <LoansTab
            month={month}
            loans={loans}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            settings={settings}
            selectedLoanId={route.loanId}
            hrefForLoan={hrefForLoan}
            onSelectLoan={setLoanId}
            onChanged={refreshAll}
          />
        )}
        {tab === "bank" && (
          <BankReconciliationTab
            entries={bankEntries}
            bankImports={bankImports}
            unmatchedTransactions={allUnmatchedTx}
            categories={categories}
            cards={cards}
            statusFilter={route.bankStatus}
            onStatusFilterChange={setBankStatus}
            onChanged={refreshAll}
          />
        )}
        {tab === "receipts" && (
          <ReceiptsTab
            receipts={receipts}
            receiptsLoaded={receiptsLoaded}
            categories={categories}
            cards={cards}
            selectedReceiptId={route.receiptId}
            hrefForReceipt={hrefForReceipt}
            onSelectReceipt={setReceiptId}
            onChanged={refreshAll}
          />
        )}
        {tab === "rates" && (
          <ExchangeRatesTab fxRates={fxRates} onChanged={refreshAll} />
        )}
        {tab === "settings" && (
          <BudgetsSettingsTab
            categories={categories}
            settings={settings}
            onChanged={refreshAll}
          />
        )}
      </main>
    </div>
  );
}
