export interface Category {
  id: string;
  name: string;
  type: "income" | "expense";
  color: string;
  monthly_limit_ron: number;
}

export interface FxRate {
  currency: string;
  rate_to_ron: number;
  updated_at: string;
}

export interface Transaction {
  id: string;
  type: "income" | "expense";
  date: string;
  description: string;
  merchant: string;
  category_id: string | null;
  category_name?: string | null;
  category_color?: string | null;
  original_amount: number;
  original_currency: string;
  amount_ron: number;
  exchange_rate: number;
  commission_ron: number;
  total_ron: number;
  balance_after_ron?: number;
  source: "manual" | "receipt" | "bank_import";
  reconciliation_status: "unmatched" | "matched";
  receipt_id: string | null;
  receipt_item_count?: number;
  bank_entry_id: string | null;
  notes: string;
}

export interface MatchSuggestion {
  transaction: Transaction;
  score: number;
  reasons: string[];
  impliedExchangeRate: number;
  referenceRate: number;
  estimatedSpreadRon: number;
}

export interface BankEntry {
  id: string;
  import_id: string;
  booking_date: string;
  description: string;
  direction: "debit" | "credit";
  settled_ron: number;
  original_amount: number | null;
  original_currency: string;
  fee_ron: number;
  is_fee_entry: number;
  status: "unmatched" | "matched" | "ignored";
  matched_transaction_id: string | null;
  matched_tx_description?: string | null;
  matched_tx_total_ron?: number | null;
  suggestions: MatchSuggestion[];
}

export interface ColumnMapping {
  date: number;
  description: number;
  amount: number;
  debit: number;
  credit: number;
  currency: number;
  settledRon: number;
  originalAmount: number;
  originalCurrency: number;
  feeRon: number;
}

export interface ReceiptItem {
  id?: string;
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  categoryTag: string;
  // snake_case fields from GET
  unit_price?: number;
  total_price?: number;
  category_tag?: string;
}

export interface Receipt {
  id: string;
  merchant: string;
  receipt_date: string;
  currency: string;
  subtotal: number | null;
  tax: number | null;
  total: number;
  total_ron: number;
  image_path: string;
  original_filename: string;
  ai_provider: string;
  status: "pending" | "approved";
  notes: string;
  transaction_id?: string | null;
  category_id?: string | null;
  items: ReceiptItem[];
}

export interface OverviewReport {
  month: string;
  summary: {
    incomeRon: number;
    expensesRon: number;
    expensePrincipalRon: number;
    commissionsRon: number;
    netRon: number;
    savingsRate: number;
    txCount: number;
    unmatchedTxCount: number;
    unmatchedBankCount: number;
    receiptsCount: number;
    receiptItemsCount: number;
  };
  categoryBreakdown: Array<{
    id: string;
    name: string;
    color: string;
    limitRon: number;
    spentRon: number;
    commissionsRon: number;
    txCount: number;
  }>;
  dailySeries: Array<{
    date: string;
    incomeRon: number;
    expenseRon: number;
    commissionRon: number;
    cumulativeExpenseRon: number;
  }>;
  monthlySeries: Array<{
    month: string;
    incomeRon: number;
    expenseRon: number;
    commissionRon: number;
    netRon: number;
  }>;
  currencyBreakdown: Array<{
    currency: string;
    originalTotal: number;
    amountRon: number;
    commissionRon: number;
    totalRon: number;
    txCount: number;
  }>;
  topReceiptItems: Array<{
    name: string;
    occurrences: number;
    totalQuantity: number;
    totalSpent: number;
    currency: string;
  }>;
  topMerchants: Array<{
    name: string;
    totalRon: number;
    txCount: number;
  }>;
}

export interface SettingsStatus {
  aiConfigured: boolean;
  aiProvider: string;
  hasGeminiKey: boolean;
  hasOpenaiKey: boolean;
  geminiModel: string;
  openaiModel: string;
  openaiBaseUrl: string;
}
