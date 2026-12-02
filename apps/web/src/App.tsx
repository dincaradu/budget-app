import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Banknote,
  BarChart3,
  Check,
  ChevronDown,
  Coins,
  Landmark,
  LogOut,
  Plus,
  Receipt,
  Repeat,
  Settings,
  Shield,
  User as UserIcon,
  Wallet,
} from "lucide-react";
import { api, setUnauthorizedHandler } from "./api";
import { AuthScreen } from "./components/AuthScreen";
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
  AuthStatusResponse,
  AuthUser,
  BankEntry,
  BankImport,
  BudgetInfo,
  Card,
  CardTransfer,
  Category,
  CurrencyExchange,
  FxRate,
  Loan,
  OverviewReport,
  PersonalLoan,
  Receipt as ReceiptType,
  RecurringExpense,
  SettingsStatus,
  Transaction,
  WalletSummary,
} from "./types";

function extractInviteTokenFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/invite\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded || null;
  } catch {
    return match[1].trim() || null;
  }
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    extractInviteTokenFromPath(window.location.pathname)
  );

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthStatus((prev) => ({
        initialized: prev?.initialized ?? true,
        authenticated: false,
        user: null,
        activeBudget: null,
        budgets: [],
      }));
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .getAuthStatus()
      .then((res) => {
        if (!cancelled) setAuthStatus(res);
      })
      .catch(() => {
        if (!cancelled) {
          setAuthStatus({
            initialized: true,
            authenticated: false,
            user: null,
            activeBudget: null,
            budgets: [],
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleClearInvite = useCallback(() => {
    setInviteToken(null);
    if (window.location.pathname.startsWith("/invite/")) {
      window.history.replaceState(null, "", "/");
    }
  }, []);

  const handleAuthenticated = useCallback(
    (payload: { user: AuthUser; activeBudget: BudgetInfo; budgets: BudgetInfo[] }) => {
      if (window.location.pathname.startsWith("/invite/")) {
        window.history.replaceState(null, "", "/");
      }
      setInviteToken(null);
      setAuthStatus({
        initialized: true,
        authenticated: true,
        user: payload.user,
        activeBudget: payload.activeBudget,
        budgets: payload.budgets,
      });
    },
    []
  );

  const handleSignedOut = useCallback(() => {
    setAuthStatus((prev) => ({
      initialized: prev?.initialized ?? true,
      authenticated: false,
      user: null,
      activeBudget: null,
      budgets: [],
    }));
  }, []);

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 flex items-center justify-center text-xs">
        Loading Budget RON...
      </div>
    );
  }

  if (!authStatus.authenticated || !authStatus.user || !authStatus.activeBudget) {
    return (
      <AuthScreen
        initialized={authStatus.initialized}
        inviteToken={inviteToken}
        onClearInvite={handleClearInvite}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <AuthenticatedApp
      user={authStatus.user}
      activeBudget={authStatus.activeBudget}
      budgets={authStatus.budgets}
      onUserUpdated={(nextUser) =>
        setAuthStatus((prev) => (prev ? { ...prev, user: nextUser } : prev))
      }
      onBudgetsChanged={(nextActive, nextBudgets) =>
        setAuthStatus((prev) =>
          prev ? { ...prev, activeBudget: nextActive, budgets: nextBudgets } : prev
        )
      }
      onSignedOut={handleSignedOut}
    />
  );
}

function AuthenticatedApp({
  user,
  activeBudget,
  budgets,
  onUserUpdated,
  onBudgetsChanged,
  onSignedOut,
}: {
  user: AuthUser;
  activeBudget: BudgetInfo;
  budgets: BudgetInfo[];
  onUserUpdated: (nextUser: AuthUser) => void;
  onBudgetsChanged: (nextActive: BudgetInfo, nextBudgets: BudgetInfo[]) => void;
  onSignedOut: () => void;
}) {
  const { theme, setTheme } = useTheme();
  const {
    route,
    navigate,
    navigateToTab,
    setMonth,
    setReceiptId,
    setLoanId,
    setLoansSection,
    setPersonalLoanId,
    setRecurringId,
    setTransactionFilters,
    setBankStatus,
    hrefForTab,
    hrefForReceipt,
    hrefForLoan,
    hrefForLoansSection,
    hrefForPersonalLoan,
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
  const [personalLoans, setPersonalLoans] = useState<PersonalLoan[]>([]);
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringExpense[]>([]);
  const [fxRates, setFxRates] = useState<FxRate[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [allUnmatchedTx, setAllUnmatchedTx] = useState<Transaction[]>([]);
  const [bankEntries, setBankEntries] = useState<BankEntry[]>([]);
  const [bankImports, setBankImports] = useState<BankImport[]>([]);
  const [receipts, setReceipts] = useState<ReceiptType[]>([]);
  const [receiptsLoaded, setReceiptsLoaded] = useState(false);
  const [settings, setSettings] = useState<SettingsStatus | null>(null);

  const [budgetMenuOpen, setBudgetMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const budgetMenuRef = useRef<HTMLDivElement | null>(null);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (e: globalThis.MouseEvent) => {
      if (budgetMenuRef.current && !budgetMenuRef.current.contains(e.target as Node)) {
        setBudgetMenuOpen(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBudgetMenuOpen(false);
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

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
      personalLoanList,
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
      api.getPersonalLoans(),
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
    setPersonalLoans(personalLoanList);
    setRecurringExpenses(recurringList);
    setFxRates(rates);
    setTransactions(txs);
    setAllUnmatchedTx(unmatchedTxs);
    setBankEntries(bank);
    setBankImports(imports);
    setReceipts(rcps);
    setReceiptsLoaded(true);
    setSettings(st);
  }, [month, activeBudget.id]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleBudgetsUpdated = useCallback(
    (nextActive: BudgetInfo, nextBudgets: BudgetInfo[], switched: boolean) => {
      if (switched && (route.loanId || route.personalLoanId || route.receiptId || route.recurringId)) {
        navigateToTab(route.tab, { replace: true });
      }
      onBudgetsChanged(nextActive, nextBudgets);
    },
    [
      route.loanId,
      route.personalLoanId,
      route.receiptId,
      route.recurringId,
      route.tab,
      navigateToTab,
      onBudgetsChanged,
    ]
  );

  async function handleSwitchBudgetFromHeader(budgetId: string) {
    setBudgetMenuOpen(false);
    if (budgetId === activeBudget.id) return;
    const res = await api.switchBudget(budgetId);
    handleBudgetsUpdated(res.activeBudget, res.budgets, true);
  }

  async function handleLogout() {
    setUserMenuOpen(false);
    try {
      await api.logout();
    } finally {
      onSignedOut();
    }
  }

  const unmatchedBankCount = bankEntries.filter((b) => b.status === "unmatched").length;
  const activeLoansCount = loans.filter((l) => l.remaining_installments_count > 0).length;
  const openPersonalLoansCount = personalLoans.filter((l) => l.status === "open").length;
  const totalLoansBadge = activeLoansCount + openPersonalLoansCount;
  const activeRecurringCount = recurringExpenses.filter((r) => r.is_active).length;

  const navItems: Array<{ id: TabId; label: string; icon: typeof BarChart3; badge?: number }> = [
    { id: "overview", label: "Charts & Reports", icon: BarChart3 },
    { id: "transactions", label: "Timeline", icon: ArrowLeftRight },
    { id: "recurring", label: "Recurring", icon: Repeat, badge: activeRecurringCount || undefined },
    { id: "cards", label: "Wallet", icon: Wallet, badge: cards.length || undefined },
    { id: "loans", label: "Loans", icon: Banknote, badge: totalLoansBadge || undefined },
    { id: "bank", label: "Bank Matching", icon: Landmark, badge: unmatchedBankCount },
    { id: "receipts", label: "Receipts & Items", icon: Receipt },
    { id: "rates", label: "Exchange Rates", icon: Coins },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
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
                <h1 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-tight">
                  Budget RON
                </h1>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Multi-currency tracking · Bank reconciliation · AI receipt items
                </p>
              </div>
            </a>

            {/* Budget Switcher */}
            <div ref={budgetMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setBudgetMenuOpen((v) => !v);
                  setUserMenuOpen(false);
                }}
                className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                aria-haspopup="menu"
                aria-expanded={budgetMenuOpen}
              >
                <span className="max-w-[140px] truncate">{activeBudget.name}</span>
                {activeBudget.role === "viewer" && (
                  <span className="rounded bg-slate-200 dark:bg-slate-700 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                    View only
                  </span>
                )}
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>

              {budgetMenuOpen && (
                <div
                  role="menu"
                  className="absolute left-0 mt-1.5 w-64 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1.5 z-50"
                >
                  <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    Switch Budget
                  </div>
                  <div className="max-h-56 overflow-y-auto">
                    {budgets.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        role="menuitem"
                        onClick={() => void handleSwitchBudgetFromHeader(b.id)}
                        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800/70"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {b.name}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 capitalize">
                            {b.role} · {b.currency}
                          </div>
                        </div>
                        {b.id === activeBudget.id && (
                          <Check className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                        )}
                      </button>
                    ))}
                  </div>
                  <div className="mt-1 border-t border-slate-100 dark:border-slate-800 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setBudgetMenuOpen(false);
                        navigateToTab("settings");
                      }}
                      className="w-full flex items-center gap-1.5 px-3 py-2 text-left text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Manage / New Budget
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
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

            {/* User Menu */}
            <div ref={userMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setUserMenuOpen((v) => !v);
                  setBudgetMenuOpen(false);
                }}
                aria-label="User menu"
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                className="h-8 inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 pl-1.5 pr-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-indigo-600 text-[10px] font-bold text-white">
                  {getInitials(user.name)}
                </span>
                <span className="hidden sm:inline max-w-[110px] truncate">{user.name}</span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-60 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1.5 z-50"
                >
                  <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {user.name}
                      </span>
                      {user.isAdmin && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                          <Shield className="h-2.5 w-2.5" /> Admin
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {user.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      navigateToTab("settings");
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                  >
                    <UserIcon className="h-3.5 w-3.5 text-slate-400" />
                    Account &amp; Security
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign out
                  </button>
                </div>
              )}
            </div>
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
            personalLoans={personalLoans}
            hrefForTab={hrefForTab}
            hrefForLoan={hrefForLoan}
            hrefForLoansSection={hrefForLoansSection}
            hrefForPersonalLoan={hrefForPersonalLoan}
            onNavigate={navigateToTab}
            onOpenLoan={(id) =>
              navigate({ ...createDefaultRoute("loans", month), loansSection: "bank", loanId: id })
            }
            onOpenLoansSection={(section) => setLoansSection(section)}
            onOpenPersonalLoan={(id) => setPersonalLoanId(id)}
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
              navigate({ ...createDefaultRoute("loans", month), loansSection: "bank", loanId: id })
            }
            hrefForPersonalLoan={hrefForPersonalLoan}
            onOpenPersonalLoan={(id) => setPersonalLoanId(id)}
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
            personalLoans={personalLoans}
            cards={cards}
            categories={categories}
            fxRates={fxRates}
            settings={settings}
            loansSection={route.loansSection}
            selectedLoanId={route.loanId}
            selectedPersonalLoanId={route.personalLoanId}
            hrefForLoansSection={hrefForLoansSection}
            hrefForLoan={hrefForLoan}
            hrefForPersonalLoan={hrefForPersonalLoan}
            onSelectLoansSection={setLoansSection}
            onSelectLoan={setLoanId}
            onSelectPersonalLoan={setPersonalLoanId}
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
            user={user}
            activeBudget={activeBudget}
            onUserUpdated={onUserUpdated}
            onBudgetsChanged={handleBudgetsUpdated}
            onSignedOut={onSignedOut}
            onChanged={refreshAll}
          />
        )}
      </main>
    </div>
  );
}
