import type {
  AdminInvitationInfo,
  AdminUserInfo,
  AiModelsResponse,
  AiProvider,
  AiUsageSummary,
  AuthStatusResponse,
  AuthUser,
  BankEntry,
  BankImport,
  BnrSyncResult,
  BnrSyncStatus,
  BudgetInfo,
  BudgetListItem,
  BudgetMemberInfo,
  BudgetRole,
  Card,
  CardTransfer,
  CardType,
  Category,
  ColumnMapping,
  CurrencyExchange,
  CustomInstallmentInput,
  FxRate,
  FxRateHistoryRow,
  FxRateLookupResult,
  InviteInfoResponse,
  Loan,
  LoanAiPrefillSnapshot,
  LoanDetail,
  LoanScheduleMergeResponse,
  LoanScheduleMode,
  LoanType,
  LoansAssistantHistoryItem,
  LoansAssistantResponse,
  OverviewReport,
  ParsedLoanScheduleResult,
  PersonalLoan,
  PersonalLoanDetail,
  PersonalLoanDirection,
  PersonalLoanPayment,
  PersonalLoanStatus,
  PrepaymentKind,
  PrepaymentPreview,
  PrepaymentStrategy,
  Receipt,
  RecurringAssistantHistoryItem,
  RecurringAssistantResponse,
  RecurringExpense,
  RecurringExpenseDetail,
  RecurringExpenseType,
  RecurringFlowType,
  RecurringFrequency,
  RecurringIncomeType,
  SessionInfo,
  SettingsStatus,
  TimelineAssistantHistoryItem,
  TimelineAssistantResponse,
  Transaction,
  WalletAssistantHistoryItem,
  WalletAssistantResponse,
  WalletSummary,
} from "./types";

export interface CreateTransactionPayload {
  type: "income" | "expense";
  date: string;
  description: string;
  merchant?: string;
  categoryId?: string | null;
  cardId?: string | null;
  originalAmount: number;
  originalCurrency?: string;
  amountRon?: number;
  exchangeRate?: number;
  commissionRon?: number;
  source?: "manual" | "receipt" | "bank_import";
  isUnsettled?: boolean;
  notes?: string;
}

export interface UpdateTransactionPayload {
  type?: "income" | "expense";
  date?: string;
  description?: string;
  merchant?: string;
  categoryId?: string | null;
  cardId?: string | null;
  originalAmount?: number;
  originalCurrency?: string;
  amountRon?: number;
  exchangeRate?: number;
  commissionRon?: number;
  isUnsettled?: boolean;
  notes?: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

function extractErrorMessage(text: string, status: number): string {
  if (!text) return `HTTP ${status}`;
  try {
    const parsed = JSON.parse(text) as { error?: string; message?: string };
    if (parsed.error) return parsed.error;
    if (parsed.message) return parsed.message;
  } catch {
    // use raw text
  }
  return text;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, credentials: "same-origin" });
  if (!res.ok) {
    const text = await res.text();
    const message = extractErrorMessage(text, res.status);
    if (res.status === 401 && !url.startsWith("/api/auth/") && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(res.status, message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getOverview: (month: string) =>
    jsonFetch<OverviewReport>(`/api/reports/overview?month=${encodeURIComponent(month)}`),

  getCategories: () => jsonFetch<Category[]>("/api/categories"),
  createCategory: (body: { name: string; type: "income" | "expense"; color: string; monthlyLimitRon: number }) =>
    jsonFetch<Category>("/api/categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateCategory: (id: string, body: { name?: string; color?: string; monthlyLimitRon?: number }) =>
    jsonFetch<Category>(`/api/categories/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteCategory: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/categories/${id}`, { method: "DELETE" }),

  getFxRates: () => jsonFetch<FxRate[]>("/api/fx-rates"),
  getFxSyncStatus: () => jsonFetch<BnrSyncStatus>("/api/fx-rates/status"),
  syncBnrRates: (body?: { mode?: "daily" | "10days" | "year"; year?: number }) =>
    jsonFetch<BnrSyncResult>("/api/fx-rates/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? { mode: "10days" }),
    }),
  lookupFxRate: (currency: string, date?: string) => {
    const params = new URLSearchParams({ currency });
    if (date) params.set("date", date);
    return jsonFetch<FxRateLookupResult>(`/api/fx-rates/lookup?${params.toString()}`);
  },
  getFxRateHistory: (params?: { currency?: string; from?: string; to?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.currency) qs.set("currency", params.currency);
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    if (params?.limit) qs.set("limit", String(params.limit));
    const query = qs.toString();
    return jsonFetch<FxRateHistoryRow[]>(`/api/fx-rates/history${query ? `?${query}` : ""}`);
  },
  updateFxRate: (currency: string, rateToRon: number) =>
    jsonFetch<FxRate>(`/api/fx-rates/${currency}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rateToRon }),
    }),

  getSettings: () => jsonFetch<SettingsStatus>("/api/settings"),
  saveSettings: (body: Record<string, string>) =>
    jsonFetch<{ saved: boolean }>("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  listAiModels: (body: { provider: AiProvider; apiKey?: string; baseUrl?: string }) =>
    jsonFetch<AiModelsResponse>("/api/settings/ai-models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getAiUsage: (body: { provider: AiProvider; apiKey?: string; baseUrl?: string }) =>
    jsonFetch<AiUsageSummary>("/api/settings/ai-usage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getCards: () => jsonFetch<Card[]>("/api/cards"),
  createCard: (body: {
    name: string;
    cardType: CardType;
    bankName?: string;
    last4?: string;
    currency?: string;
    initialBalanceRon?: number;
    creditLimitRon?: number | null;
    color?: string;
  }) =>
    jsonFetch<Card>("/api/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateCard: (
    id: string,
    body: {
      name?: string;
      cardType?: CardType;
      bankName?: string;
      last4?: string;
      currency?: string;
      initialBalanceRon?: number;
      creditLimitRon?: number | null;
      color?: string;
    }
  ) =>
    jsonFetch<Card>(`/api/cards/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteCard: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/cards/${id}`, { method: "DELETE" }),

  getCardTransfers: (params?: { cardId?: string; month?: string }) => {
    const qs = new URLSearchParams(
      Object.entries(params ?? {}).filter(([, v]) => Boolean(v)) as Array<[string, string]>
    ).toString();
    return jsonFetch<CardTransfer[]>(`/api/card-transfers${qs ? `?${qs}` : ""}`);
  },
  createCardTransfer: (body: {
    fromCardId: string;
    toCardId: string;
    date: string;
    amountRon: number;
    feeRon?: number;
    description?: string;
    notes?: string;
  }) =>
    jsonFetch<{ transfer: CardTransfer; fromCard: Card; toCard: Card }>("/api/card-transfers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteCardTransfer: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/card-transfers/${id}`, { method: "DELETE" }),

  getWallet: () => jsonFetch<WalletSummary>("/api/wallet"),
  setWalletBalance: (currency: string, body: { initialBalance: number; notes?: string }) =>
    jsonFetch<WalletSummary>(`/api/wallet/balances/${encodeURIComponent(currency)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteWalletBalance: (currency: string) =>
    jsonFetch<WalletSummary>(`/api/wallet/balances/${encodeURIComponent(currency)}`, {
      method: "DELETE",
    }),

  getExchanges: (params?: { currency?: string; month?: string; cardId?: string }) => {
    const qs = new URLSearchParams(
      Object.entries(params ?? {}).filter(([, v]) => Boolean(v)) as Array<[string, string]>
    ).toString();
    return jsonFetch<CurrencyExchange[]>(`/api/exchanges${qs ? `?${qs}` : ""}`);
  },
  createExchange: (body: {
    date: string;
    fromSourceType: "wallet" | "card";
    fromCardId?: string | null;
    fromCurrency?: string;
    fromAmount: number;
    toSourceType: "wallet" | "card";
    toCardId?: string | null;
    toCurrency?: string;
    toAmount: number;
    feeRon?: number;
    description?: string;
    notes?: string;
  }) =>
    jsonFetch<{ exchange: CurrencyExchange; wallet: WalletSummary }>("/api/exchanges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteExchange: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/exchanges/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  walletAssistant: (body: {
    message: string;
    history?: WalletAssistantHistoryItem[];
    today?: string;
  }) =>
    jsonFetch<WalletAssistantResponse>("/api/wallet-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getTransactions: (params: Record<string, string>) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== "" && v !== "all")
    ).toString();
    return jsonFetch<Transaction[]>(`/api/transactions${qs ? `?${qs}` : ""}`);
  },
  createTransaction: (body: CreateTransactionPayload) =>
    jsonFetch<Transaction>("/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateTransaction: (id: string, body: UpdateTransactionPayload) =>
    jsonFetch<Transaction>(`/api/transactions/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  unsettleTransaction: (id: string) =>
    jsonFetch<Transaction>(`/api/transactions/${encodeURIComponent(id)}/unsettle`, {
      method: "POST",
    }),
  settleTransaction: (
    id: string,
    body: {
      settledDate?: string;
      amount?: number;
      cardId?: string | null;
      categoryId?: string | null;
      amountRon?: number;
      exchangeRate?: number;
      commissionRon?: number;
      notes?: string;
    }
  ) =>
    jsonFetch<Transaction>(`/api/transactions/${encodeURIComponent(id)}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteTransaction: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/transactions/${id}`, { method: "DELETE" }),
  timelineAssistant: (body: {
    message: string;
    history?: TimelineAssistantHistoryItem[];
    today?: string;
    month?: string;
    fromMonth?: string;
    toMonth?: string;
  }) =>
    jsonFetch<TimelineAssistantResponse>("/api/timeline-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  previewBankCsv: (csvText: string, delimiter?: string, mapping?: Partial<ColumnMapping>) =>
    jsonFetch<{
      delimiter: string;
      headers: string[];
      mapping: ColumnMapping;
      totalRows: number;
      previewRows: Array<{
        bookingDate: string;
        description: string;
        direction: "debit" | "credit";
        settledRon: number;
        originalAmount: number | null;
        originalCurrency: string;
        feeRon: number;
        isFeeEntry: boolean;
      }>;
    }>("/api/bank/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ csvText, delimiter, mapping }),
    }),
  importBankCsv: (body: {
    csvText: string;
    filename: string;
    bankName: string;
    cardId?: string | null;
    delimiter?: string;
    mapping?: Partial<ColumnMapping>;
  }) =>
    jsonFetch<{ importId: string; totalParsed: number; insertedCount: number; duplicateCount: number }>(
      "/api/bank/import",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  importBankFile: async (body: {
    file: File;
    bankName?: string;
    cardId?: string | null;
    delimiter?: string;
    mapping?: Partial<ColumnMapping>;
  }) => {
    const form = new FormData();
    form.append("file", body.file);
    if (body.bankName) form.append("bankName", body.bankName);
    if (body.cardId) form.append("cardId", body.cardId);
    if (body.delimiter) form.append("delimiter", body.delimiter);
    if (body.mapping) form.append("mapping", JSON.stringify(body.mapping));
    return jsonFetch<{
      importId: string;
      filename: string;
      storedFilename: string;
      fileSize: number;
      cardId: string | null;
      totalParsed: number;
      insertedCount: number;
      duplicateCount: number;
    }>("/api/bank/import-file", {
      method: "POST",
      body: form,
    });
  },
  getBankImports: () => jsonFetch<BankImport[]>("/api/bank/imports"),
  updateBankImport: (id: string, body: { cardId?: string | null; bankName?: string }) =>
    jsonFetch<BankImport>(`/api/bank/imports/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteBankImport: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/bank/imports/${id}`, { method: "DELETE" }),
  getBankImportDownloadUrl: (id: string) =>
    `/api/bank/imports/${encodeURIComponent(id)}/download`,
  getBankEntries: (status = "all") =>
    jsonFetch<BankEntry[]>(`/api/bank/entries?status=${encodeURIComponent(status)}`),
  matchBankEntry: (
    entryId: string,
    body: {
      transactionId: string;
      cardId?: string | null;
      amountRon?: number;
      commissionRon?: number;
      updateDate?: boolean;
    }
  ) =>
    jsonFetch(`/api/bank/entries/${entryId}/match`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  createTxFromBankEntry: (
    entryId: string,
    body: {
      categoryId?: string;
      cardId?: string | null;
      description?: string;
      merchant?: string;
      commissionRon?: number;
      attachCommissionToTransactionId?: string;
    }
  ) =>
    jsonFetch(`/api/bank/entries/${entryId}/create-transaction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  ignoreBankEntry: (entryId: string) =>
    jsonFetch(`/api/bank/entries/${entryId}/ignore`, { method: "POST" }),
  unmatchBankEntry: (entryId: string) =>
    jsonFetch(`/api/bank/entries/${entryId}/unmatch`, { method: "POST" }),

  getReceipts: () => jsonFetch<Receipt[]>("/api/receipts"),
  uploadReceipt: async (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return jsonFetch<{
      receipt: Receipt;
      items: Receipt["items"];
      suggestedCategoryId: string;
      aiConfigured: boolean;
      warning: string | null;
    }>("/api/receipts/upload", { method: "POST", body: form });
  },
  saveReceipt: (
    id: string,
    body: {
      merchant: string;
      receiptDate: string;
      currency: string;
      subtotal?: number | null;
      tax?: number | null;
      total: number;
      totalRon?: number;
      categoryId?: string;
      cardId?: string | null;
      notes?: string;
      approveToBudget: boolean;
      items: Array<{
        name: string;
        quantity: number;
        unitPrice: number;
        totalPrice: number;
        categoryTag: string;
      }>;
    }
  ) =>
    jsonFetch<{ receipt: Receipt; items: Receipt["items"]; transactionId: string | null }>(
      `/api/receipts/${id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  deleteReceipt: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/receipts/${id}`, { method: "DELETE" }),

  getLoans: () => jsonFetch<Loan[]>("/api/loans"),
  getLoanDetail: (id: string) => jsonFetch<LoanDetail>(`/api/loans/${encodeURIComponent(id)}`),
  parseLoanSchedule: async (body: {
    text?: string;
    file?: File | null;
    files?: File[];
    expectedInstallments?: number | null;
    loanId?: string;
  }): Promise<ParsedLoanScheduleResult> => {
    const form = new FormData();
    if (body.text && body.text.trim()) {
      form.append("text", body.text);
    }
    if (body.files && body.files.length > 0) {
      for (const f of body.files) {
        form.append("files", f);
      }
    } else if (body.file) {
      form.append("file", body.file);
    }
    if (body.expectedInstallments && body.expectedInstallments > 0) {
      form.append("expectedInstallments", String(body.expectedInstallments));
    }
    if (body.loanId && body.loanId.trim()) {
      form.append("loanId", body.loanId.trim());
    }
    const res = await fetch("/api/loans/parse-schedule", {
      method: "POST",
      body: form,
      credentials: "same-origin",
    });
    if (!res.ok) {
      const text = await res.text();
      const message = extractErrorMessage(text, res.status);
      if (res.status === 401 && unauthorizedHandler) {
        unauthorizedHandler();
      }
      throw new ApiError(res.status, message);
    }
    return res.json() as Promise<ParsedLoanScheduleResult>;
  },
  importLoanSchedule: (
    loanId: string,
    body: {
      installments: CustomInstallmentInput[];
      markUnrecordedPastAsPaid?: boolean;
      referenceDate?: string;
      dueDay?: number;
      annualInterestRate?: number;
      preview?: boolean;
    }
  ) =>
    jsonFetch<LoanScheduleMergeResponse>(`/api/loans/${encodeURIComponent(loanId)}/import-schedule`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  createLoan: (body: {
    name: string;
    lender?: string;
    loanType?: LoanType;
    scheduleMode?: LoanScheduleMode;
    principal: number;
    currency?: string;
    annualInterestRate?: number;
    termMonths?: number;
    startDate: string;
    dueDay?: number;
    trackPaymentsFrom?: string | null;
    markPastAsPaid?: boolean;
    defaultCardId?: string | null;
    defaultCategoryId?: string | null;
    canBePostponed?: boolean;
    maxPostponeDays?: number | null;
    color?: string;
    notes?: string;
    aiPrefillFeedback?: LoanAiPrefillSnapshot;
    customInstallments?: CustomInstallmentInput[];
  }) =>
    jsonFetch<LoanDetail>("/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateLoan: (
    id: string,
    body: {
      name?: string;
      lender?: string;
      loanType?: LoanType;
      dueDay?: number;
      trackPaymentsFrom?: string | null;
      defaultCardId?: string | null;
      defaultCategoryId?: string | null;
      canBePostponed?: boolean;
      maxPostponeDays?: number | null;
      color?: string;
      notes?: string;
      customInstallments?: CustomInstallmentInput[];
    }
  ) =>
    jsonFetch<LoanDetail>(`/api/loans/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteLoan: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/loans/${encodeURIComponent(id)}`, { method: "DELETE" }),
  changeLoanApr: (
    id: string,
    body: {
      newApr: number;
      effectiveFromInstallment?: number;
      effectiveDate?: string;
      notes?: string;
    }
  ) =>
    jsonFetch<LoanDetail>(`/api/loans/${encodeURIComponent(id)}/rate-change`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  previewLoanPrepayment: (
    id: string,
    body: {
      amount: number;
      strategy: PrepaymentStrategy;
    }
  ) =>
    jsonFetch<{ preview: PrepaymentPreview }>(`/api/loans/${encodeURIComponent(id)}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, previewOnly: true }),
    }),
  prepayLoan: (
    id: string,
    body: {
      amount: number;
      feeAmount?: number;
      paymentDate?: string;
      kind?: PrepaymentKind;
      strategy: PrepaymentStrategy;
      cardId?: string | null;
      categoryId?: string | null;
      notes?: string;
    }
  ) =>
    jsonFetch<LoanDetail>(`/api/loans/${encodeURIComponent(id)}/prepay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  delayLoanInstallment: (
    loanId: string,
    installmentId: string,
    body: { delayedDueDate: string | null; notes?: string }
  ) =>
    jsonFetch<LoanDetail>(
      `/api/loans/${encodeURIComponent(loanId)}/installments/${encodeURIComponent(installmentId)}/delay`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  payLoanInstallment: (
    loanId: string,
    installmentId: string,
    body: {
      paidDate?: string;
      cardId?: string | null;
      categoryId?: string | null;
      amountRon?: number;
      exchangeRate?: number;
      commissionRon?: number;
      notes?: string;
    }
  ) =>
    jsonFetch<LoanDetail & { transaction: Transaction | null }>(
      `/api/loans/${encodeURIComponent(loanId)}/installments/${encodeURIComponent(installmentId)}/pay`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  unpayLoanInstallment: (loanId: string, installmentId: string) =>
    jsonFetch<LoanDetail>(
      `/api/loans/${encodeURIComponent(loanId)}/installments/${encodeURIComponent(installmentId)}/unpay`,
      { method: "POST" }
    ),
  loansAssistant: (body: {
    message: string;
    history?: LoansAssistantHistoryItem[];
    today?: string;
    month?: string;
    selectedLoanId?: string | null;
  }) =>
    jsonFetch<LoansAssistantResponse>("/api/loans-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getPersonalLoans: (params?: { direction?: PersonalLoanDirection; status?: PersonalLoanStatus }) => {
    const qs = new URLSearchParams(
      Object.entries(params ?? {}).filter(([, v]) => Boolean(v)) as Array<[string, string]>
    ).toString();
    return jsonFetch<PersonalLoan[]>(`/api/personal-loans${qs ? `?${qs}` : ""}`);
  },
  getPersonalLoanDetail: (id: string) =>
    jsonFetch<PersonalLoanDetail>(`/api/personal-loans/${encodeURIComponent(id)}`),
  createPersonalLoan: (body: {
    direction: PersonalLoanDirection;
    personName: string;
    title?: string;
    principal: number;
    currency?: string;
    loanDate: string;
    dueDate?: string | null;
    defaultCardId?: string | null;
    defaultCategoryId?: string | null;
    amountRon?: number;
    exchangeRate?: number;
    commissionRon?: number;
    recordInitialTransaction?: boolean;
    color?: string;
    notes?: string;
  }) =>
    jsonFetch<PersonalLoanDetail>("/api/personal-loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updatePersonalLoan: (
    id: string,
    body: {
      personName?: string;
      title?: string;
      principal?: number;
      loanDate?: string;
      dueDate?: string | null;
      defaultCardId?: string | null;
      defaultCategoryId?: string | null;
      color?: string;
      notes?: string;
    }
  ) =>
    jsonFetch<PersonalLoanDetail>(`/api/personal-loans/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  recordPersonalLoanPayment: (
    id: string,
    body: {
      amount: number;
      paymentDate?: string;
      cardId?: string | null;
      categoryId?: string | null;
      amountRon?: number;
      exchangeRate?: number;
      commissionRon?: number;
      recordTransaction?: boolean;
      notes?: string;
    }
  ) =>
    jsonFetch<
      PersonalLoanDetail & {
        payment: PersonalLoanPayment | null;
        transaction: Transaction | null;
      }
    >(`/api/personal-loans/${encodeURIComponent(id)}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deletePersonalLoanPayment: (id: string, paymentId: string) =>
    jsonFetch<PersonalLoanDetail>(
      `/api/personal-loans/${encodeURIComponent(id)}/payments/${encodeURIComponent(paymentId)}`,
      { method: "DELETE" }
    ),
  updatePersonalLoanStatus: (
    id: string,
    body: { status: "forgiven" | "open"; settledDate?: string | null; notes?: string }
  ) =>
    jsonFetch<PersonalLoanDetail>(`/api/personal-loans/${encodeURIComponent(id)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deletePersonalLoan: (id: string, options?: { keepTransactions?: boolean }) =>
    jsonFetch<{ deleted: boolean }>(
      `/api/personal-loans/${encodeURIComponent(id)}${
        options?.keepTransactions ? "?keepTransactions=true" : ""
      }`,
      { method: "DELETE" }
    ),

  getRecurringExpenses: (month?: string) =>
    jsonFetch<RecurringExpense[]>(
      `/api/recurring-expenses${month ? `?month=${encodeURIComponent(month)}` : ""}`
    ),
  getRecurringExpenseDetail: (id: string, month?: string) =>
    jsonFetch<RecurringExpenseDetail>(
      `/api/recurring-expenses/${encodeURIComponent(id)}${
        month ? `?month=${encodeURIComponent(month)}` : ""
      }`
    ),
  createRecurringExpense: (body: {
    type?: RecurringFlowType;
    name: string;
    merchant?: string;
    expenseType?: RecurringExpenseType;
    incomeType?: RecurringIncomeType;
    isVariable?: boolean;
    amount: number;
    currency?: string;
    frequency?: RecurringFrequency;
    billingDay?: number;
    startDate: string;
    endDate?: string | null;
    isActive?: boolean;
    defaultCategoryId?: string | null;
    defaultCardId?: string | null;
    canBePostponed?: boolean;
    maxPostponeDays?: number | null;
    color?: string;
    notes?: string;
  }) =>
    jsonFetch<RecurringExpenseDetail>("/api/recurring-expenses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateRecurringExpense: (
    id: string,
    body: {
      type?: RecurringFlowType;
      name?: string;
      merchant?: string;
      expenseType?: RecurringExpenseType;
      incomeType?: RecurringIncomeType;
      isVariable?: boolean;
      amount?: number;
      currency?: string;
      frequency?: RecurringFrequency;
      billingDay?: number;
      startDate?: string;
      endDate?: string | null;
      isActive?: boolean;
      defaultCategoryId?: string | null;
      defaultCardId?: string | null;
      canBePostponed?: boolean;
      maxPostponeDays?: number | null;
      color?: string;
      notes?: string;
    }
  ) =>
    jsonFetch<RecurringExpenseDetail>(`/api/recurring-expenses/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteRecurringExpense: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/recurring-expenses/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  confirmRecurringOccurrence: (
    recurringId: string,
    occurrenceId: string,
    body: {
      amount?: number;
      billedDate?: string;
      settledDate?: string;
      settle?: boolean;
      cardId?: string | null;
      categoryId?: string | null;
      amountRon?: number;
      exchangeRate?: number;
      commissionRon?: number;
      notes?: string;
    }
  ) =>
    jsonFetch<RecurringExpenseDetail & { transaction: Transaction | null }>(
      `/api/recurring-expenses/${encodeURIComponent(recurringId)}/occurrences/${encodeURIComponent(occurrenceId)}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  updateUnsettledRecurringBill: (
    recurringId: string,
    occurrenceId: string,
    body: {
      amount?: number;
      billedDate?: string;
      cardId?: string | null;
      categoryId?: string | null;
      commissionRon?: number;
      notes?: string;
    }
  ) =>
    jsonFetch<RecurringExpenseDetail>(
      `/api/recurring-expenses/${encodeURIComponent(recurringId)}/occurrences/${encodeURIComponent(occurrenceId)}/bill`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  settleRecurringOccurrence: (
    recurringId: string,
    occurrenceId: string,
    body: {
      settledDate?: string;
      amount?: number;
      cardId?: string | null;
      categoryId?: string | null;
      amountRon?: number;
      exchangeRate?: number;
      commissionRon?: number;
      notes?: string;
    }
  ) =>
    jsonFetch<RecurringExpenseDetail & { transaction: Transaction }>(
      `/api/recurring-expenses/${encodeURIComponent(recurringId)}/occurrences/${encodeURIComponent(occurrenceId)}/settle`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  unsettleRecurringOccurrence: (recurringId: string, occurrenceId: string) =>
    jsonFetch<RecurringExpenseDetail>(
      `/api/recurring-expenses/${encodeURIComponent(recurringId)}/occurrences/${encodeURIComponent(occurrenceId)}/unsettle`,
      { method: "POST" }
    ),
  unconfirmRecurringOccurrence: (recurringId: string, occurrenceId: string) =>
    jsonFetch<RecurringExpenseDetail>(
      `/api/recurring-expenses/${encodeURIComponent(recurringId)}/occurrences/${encodeURIComponent(occurrenceId)}/unconfirm`,
      { method: "POST" }
    ),
  skipRecurringOccurrence: (recurringId: string, occurrenceId: string) =>
    jsonFetch<RecurringExpenseDetail>(
      `/api/recurring-expenses/${encodeURIComponent(recurringId)}/occurrences/${encodeURIComponent(occurrenceId)}/skip`,
      { method: "POST" }
    ),
  unskipRecurringOccurrence: (recurringId: string, occurrenceId: string) =>
    jsonFetch<RecurringExpenseDetail>(
      `/api/recurring-expenses/${encodeURIComponent(recurringId)}/occurrences/${encodeURIComponent(occurrenceId)}/unskip`,
      { method: "POST" }
    ),
  recurringAssistant: (body: {
    message: string;
    history?: RecurringAssistantHistoryItem[];
    today?: string;
    month?: string;
    selectedRecurringId?: string | null;
  }) =>
    jsonFetch<RecurringAssistantResponse>("/api/recurring-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // ---------------- Auth, Sessions, Budgets & Admin ----------------
  getAuthStatus: () => jsonFetch<AuthStatusResponse>("/api/auth/status"),
  setupAuth: (body: { name: string; email: string; password: string; budgetName?: string }) =>
    jsonFetch<{ user: AuthUser; activeBudget: BudgetInfo; budgets: BudgetInfo[] }>("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string }) =>
    jsonFetch<{ user: AuthUser; activeBudget: BudgetInfo; budgets: BudgetInfo[] }>("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  logout: () =>
    jsonFetch<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
    }),
  getInvite: (token: string) =>
    jsonFetch<InviteInfoResponse>(`/api/auth/invite/${encodeURIComponent(token)}`),
  acceptInvite: (body: { token: string; name: string; password: string }) =>
    jsonFetch<{ user: AuthUser; activeBudget: BudgetInfo; budgets: BudgetInfo[] }>(
      "/api/auth/accept-invite",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  updateProfile: (body: { name?: string; email?: string }) =>
    jsonFetch<{ user: AuthUser }>("/api/auth/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    jsonFetch<{ ok: boolean }>("/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getSessions: () => jsonFetch<SessionInfo[]>("/api/auth/sessions"),
  revokeSession: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/auth/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  revokeOtherSessions: () =>
    jsonFetch<{ ok: boolean }>("/api/auth/sessions/revoke-others", {
      method: "POST",
    }),

  getBudgets: () => jsonFetch<BudgetListItem[]>("/api/budgets"),
  createBudget: (body: { name: string; description?: string; currency?: string; switchTo?: boolean }) =>
    jsonFetch<{ budget: BudgetInfo; activeBudget: BudgetInfo; budgets: BudgetInfo[] }>("/api/budgets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  switchBudget: (budgetId: string) =>
    jsonFetch<{ activeBudget: BudgetInfo; budgets: BudgetInfo[] }>("/api/budgets/switch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ budgetId }),
    }),
  updateBudget: (id: string, body: { name?: string; description?: string; currency?: string }) =>
    jsonFetch<{ budget: BudgetInfo; activeBudget: BudgetInfo; budgets: BudgetInfo[] }>(
      `/api/budgets/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),
  deleteBudget: (id: string) =>
    jsonFetch<{ deleted: boolean; activeBudget: BudgetInfo; budgets: BudgetInfo[] }>(
      `/api/budgets/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),
  getBudgetMembers: (id: string) =>
    jsonFetch<BudgetMemberInfo[]>(`/api/budgets/${encodeURIComponent(id)}/members`),
  updateBudgetMemberRole: (budgetId: string, userId: string, role: BudgetRole) =>
    jsonFetch<{ updated: boolean }>(
      `/api/budgets/${encodeURIComponent(budgetId)}/members/${encodeURIComponent(userId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      }
    ),
  removeBudgetMember: (budgetId: string, userId: string) =>
    jsonFetch<{ deleted: boolean }>(
      `/api/budgets/${encodeURIComponent(budgetId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    ),

  getAdminUsers: () => jsonFetch<AdminUserInfo[]>("/api/admin/users"),
  updateAdminUser: (id: string, body: { isActive?: boolean; isAdmin?: boolean }) =>
    jsonFetch<AdminUserInfo>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getAdminInvitations: () => jsonFetch<AdminInvitationInfo[]>("/api/admin/invitations"),
  createAdminInvitation: (body: {
    email: string;
    isAdmin?: boolean;
    budgetId?: string | null;
    budgetRole?: BudgetRole | null;
    expiresInDays?: number;
  }) =>
    jsonFetch<{
      invitation: AdminInvitationInfo;
      inviteToken: string;
      invitePath: string;
    }>("/api/admin/invitations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteAdminInvitation: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/admin/invitations/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
};

export function formatRon(value: number): string {
  const safe = Math.abs(value) < 0.0001 ? 0 : value;
  return `${safe.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} RON`;
}

export function formatCurrency(value: number, currency: string): string {
  const safe = Math.abs(value) < 0.0001 ? 0 : value;
  return `${safe.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${currency}`;
}
