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

export interface Card {
  id: string;
  name: string;
  card_type: "debit" | "credit";
  bank_name: string;
  last4: string;
  currency: string;
  initial_balance_ron: number;
  credit_limit_ron: number | null;
  color: string;
  income_ron: number;
  expenses_ron: number;
  tx_count: number;
  transfers_in_ron: number;
  transfers_out_ron: number;
  statement_count: number;
  current_balance_ron: number;
  created_at: string;
  updated_at: string;
}

export interface CardTransfer {
  id: string;
  from_card_id: string | null;
  to_card_id: string | null;
  from_card_name: string;
  from_card_type?: "debit" | "credit" | null;
  from_card_color?: string | null;
  to_card_name: string;
  to_card_type?: "debit" | "credit" | null;
  to_card_color?: string | null;
  date: string;
  amount_ron: number;
  fee_ron: number;
  description: string;
  notes: string;
  created_at: string;
}

export interface BankImport {
  id: string;
  filename: string;
  bank_name: string;
  row_count: number;
  imported_at: string;
  card_id: string | null;
  card_name?: string | null;
  card_type?: "debit" | "credit" | null;
  card_color?: string | null;
  card_last4?: string | null;
  stored_filename: string;
  mime_type: string;
  file_size: number;
  total_entries: number;
  matched_count: number;
  unmatched_count: number;
  ignored_count: number;
  has_file: boolean;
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
  card_id: string | null;
  card_name?: string | null;
  card_type?: "debit" | "credit" | null;
  card_color?: string | null;
  card_last4?: string | null;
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
  import_filename?: string;
  bank_name?: string;
  card_id?: string | null;
  card_name?: string | null;
  card_type?: "debit" | "credit" | null;
  card_color?: string | null;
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
  card_id?: string | null;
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
  cardsSummary?: {
    cardCount: number;
    totalBalanceRon: number;
    debitBalanceRon: number;
    creditBalanceRon: number;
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
