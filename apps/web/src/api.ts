import type {
  BankEntry,
  BankImport,
  Card,
  CardTransfer,
  Category,
  ColumnMapping,
  CustomInstallmentInput,
  FxRate,
  Loan,
  LoanDetail,
  LoanScheduleMode,
  LoanType,
  OverviewReport,
  PrepaymentPreview,
  PrepaymentStrategy,
  Receipt,
  SettingsStatus,
  Transaction,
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
  notes?: string;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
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

  getCards: () => jsonFetch<Card[]>("/api/cards"),
  createCard: (body: {
    name: string;
    cardType: "debit" | "credit";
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
      cardType?: "debit" | "credit";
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
  deleteTransaction: (id: string) =>
    jsonFetch<{ deleted: boolean }>(`/api/transactions/${id}`, { method: "DELETE" }),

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
    defaultCardId?: string | null;
    defaultCategoryId?: string | null;
    color?: string;
    notes?: string;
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
      defaultCardId?: string | null;
      defaultCategoryId?: string | null;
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
    jsonFetch<LoanDetail & { transaction: Transaction }>(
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
};

export function formatRon(value: number): string {
  const safe = Math.abs(value) < 0.0001 ? 0 : value;
  return `${safe.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} RON`;
}
