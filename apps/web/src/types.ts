export interface Category {
  id: string;
  slug?: string | null;
  name: string;
  type: "income" | "expense";
  color: string;
  monthly_limit_ron: number;
}

export interface FxRate {
  currency: string;
  rate_to_ron: number;
  rate_date?: string | null;
  source?: string;
  updated_at: string;
}

export interface FxRateHistoryRow {
  currency: string;
  rate_date: string;
  rate_to_ron: number;
  multiplier: number;
  source: string;
  fetched_at: string;
}

export interface FxRateLookupResult {
  currency: string;
  requestedDate: string | null;
  rateToRon: number;
  rateDate: string | null;
  source: "ron" | "bnr" | "manual" | "seed";
}

export interface BnrSyncStatus {
  lastSyncAt: string | null;
  latestRateDate: string | null;
  historyDaysCount: number;
  historyRecordsCount: number;
  currenciesCount: number;
}

export interface BnrSyncResult {
  mode: "daily" | "10days" | "year";
  year: number | null;
  cubesProcessed: number;
  ratesUpserted: number;
  latestDate: string;
  currenciesCount: number;
  syncedAt: string;
}

export type CardType = "debit" | "credit" | "meal_ticket" | "vacation";

export function isBenefitCardType(type: CardType | string | null | undefined): boolean {
  return type === "meal_ticket" || type === "vacation";
}

export function formatCardType(type: CardType | string | null | undefined): string {
  switch (type) {
    case "debit":
      return "Debit";
    case "credit":
      return "Credit";
    case "meal_ticket":
      return "Meal Tickets";
    case "vacation":
      return "Vacation";
    default:
      return type ?? "";
  }
}

export interface Card {
  id: string;
  owner_user_id?: string | null;
  name: string;
  card_type: CardType;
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
  exchanges_in_ron?: number;
  exchanges_out_ron?: number;
  statement_count: number;
  current_balance_ron: number;
  created_at: string;
  updated_at: string;
}

export type WalletCoverageStatus = "covered" | "partial" | "none";

export interface WalletCurrencyHolding {
  currency: string;
  initial_balance: number;
  cash_income: number;
  cash_expenses: number;
  exchanges_in: number;
  exchanges_out: number;
  fees_ron: number;
  current_balance: number;
  fx_rate_to_ron: number;
  current_balance_ron: number;
  notes: string;
  updated_at: string | null;
}

export interface WalletSummary {
  totalBalanceRon: number;
  currencyCount: number;
  holdings: WalletCurrencyHolding[];
}

export interface CurrencyExchange {
  id: string;
  date: string;
  from_source_type: "wallet" | "card";
  from_card_id: string | null;
  from_card_name: string;
  from_card_type?: CardType | null;
  from_card_color?: string | null;
  from_currency: string;
  from_amount: number;
  from_amount_ron: number;
  to_source_type: "wallet" | "card";
  to_card_id: string | null;
  to_card_name: string;
  to_card_type?: CardType | null;
  to_card_color?: string | null;
  to_currency: string;
  to_amount: number;
  to_amount_ron: number;
  exchange_rate: number;
  fee_ron: number;
  description: string;
  notes: string;
  created_at: string;
}

export interface CardTransfer {
  id: string;
  from_card_id: string | null;
  to_card_id: string | null;
  from_card_name: string;
  from_card_type?: CardType | null;
  from_card_color?: string | null;
  to_card_name: string;
  to_card_type?: CardType | null;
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
  card_type?: CardType | null;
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
  card_type?: CardType | null;
  card_color?: string | null;
  card_last4?: string | null;
  original_amount: number;
  original_currency: string;
  amount_ron: number;
  exchange_rate: number;
  exchange_rate_source?: string;
  exchange_rate_date?: string | null;
  commission_ron: number;
  total_ron: number;
  balance_after_ron?: number | null;
  card_balance_after_ron?: number | null;
  source: "manual" | "receipt" | "bank_import";
  reconciliation_status: "unmatched" | "matched";
  receipt_id: string | null;
  receipt_item_count?: number;
  bank_entry_id: string | null;
  loan_id?: string | null;
  loan_installment_id?: string | null;
  loan_prepayment_id?: string | null;
  is_planned?: number | boolean;
  is_unsettled?: number | boolean;
  billed_date?: string | null;
  loan_installment_status?: "scheduled" | "delayed" | "paid" | null;
  loan_scheduled_due_date?: string | null;
  loan_installment_number?: number | null;
  can_be_postponed?: number | boolean | null;
  max_postpone_days?: number | null;
  recurring_expense_id?: string | null;
  recurring_occurrence_id?: string | null;
  recurring_occurrence_status?: RecurringOccurrenceStatus | null;
  recurring_is_variable?: number | boolean | null;
  recurring_expense_type?: RecurringExpenseType | null;
  recurring_income_type?: RecurringIncomeType | null;
  recurring_period_month?: string | null;
  recurring_billed_date?: string | null;
  recurring_settled_date?: string | null;
  recurring_is_settled?: number | boolean | null;
  personal_loan_id?: string | null;
  personal_loan_payment_id?: string | null;
  personal_loan_direction?: PersonalLoanDirection | null;
  personal_loan_person?: string | null;
  wallet_coverage_status?: WalletCoverageStatus | null;
  wallet_covered_amount?: number | null;
  wallet_uncovered_amount?: number | null;
  wallet_available_before?: number | null;
  uncovered_ron?: number | null;
  notes: string;
}

export type RecurringFlowType = "income" | "expense";

export type RecurringExpenseType =
  | "subscription"
  | "rent"
  | "tax"
  | "service_charge"
  | "hoa"
  | "utility"
  | "insurance"
  | "other";

export type RecurringIncomeType =
  | "salary"
  | "freelance"
  | "bonus"
  | "rental"
  | "dividend"
  | "pension"
  | "other";

export type RecurringFrequency = "monthly" | "quarterly" | "yearly";

export type RecurringOccurrenceStatus = "simulated" | "billed" | "skipped";

export interface RecurringOccurrence {
  id: string;
  recurring_expense_id: string;
  period_month: string;
  due_date: string;
  status: RecurringOccurrenceStatus;
  billed_amount: number | null;
  billed_date: string | null;
  settled_date?: string | null;
  billed_card_id?: string | null;
  billed_category_id?: string | null;
  billed_commission_ron?: number;
  is_settled?: boolean;
  transaction_id: string | null;
  notes: string;
  effective_amount: number;
  effective_date: string;
  currency: string;
  fx_rate_to_ron: number;
  fx_rate_date?: string | null;
  fx_rate_source?: string | null;
  amount_ron: number;
  wallet_coverage_status?: WalletCoverageStatus | null;
  wallet_covered_amount?: number | null;
  wallet_uncovered_amount?: number | null;
  created_at: string;
  updated_at: string;
}

export interface RecurringExpense {
  id: string;
  type: RecurringFlowType;
  name: string;
  merchant: string;
  expense_type: RecurringExpenseType;
  income_type: RecurringIncomeType;
  is_variable: boolean;
  amount: number;
  currency: string;
  frequency: RecurringFrequency;
  billing_day: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
  default_category_id: string | null;
  default_category_name?: string | null;
  default_category_color?: string | null;
  default_card_id: string | null;
  default_card_name?: string | null;
  default_card_color?: string | null;
  can_be_postponed: boolean;
  max_postpone_days: number | null;
  color: string;
  notes: string;
  fx_rate_to_ron: number;
  amount_ron: number;
  monthly_equivalent_ron: number;
  billed_count: number;
  settled_count?: number;
  unsettled_count?: number;
  simulated_count: number;
  skipped_count: number;
  current_month_occurrence: RecurringOccurrence | null;
  next_occurrence: RecurringOccurrence | null;
  created_at: string;
  updated_at: string;
}

export interface RecurringExpenseDetail {
  recurring: RecurringExpense;
  occurrences: RecurringOccurrence[];
}

export type LoanType = "mortgage" | "personal" | "auto" | "shopping" | "other";
export type LoanScheduleMode = "generated" | "custom";
export type PrepaymentKind = "repayment" | "storno";
export type PrepaymentStrategy =
  | "reduce_term"
  | "reduce_installment"
  | "reduce_next_installments";

export interface CustomInstallmentInput {
  installmentNumber?: number;
  scheduledDueDate: string;
  delayedDueDate?: string | null;
  principalAmount: number;
  interestAmount: number;
  feeAmount?: number;
  aprApplied?: number;
  status?: "scheduled" | "delayed" | "paid";
  paidDate?: string | null;
  notes?: string;
}

export interface ParsedLoanInstallment {
  installmentNumber: number;
  scheduledDueDate: string;
  principalAmount: number;
  interestAmount: number;
  feeAmount: number;
  totalAmount: number;
  status: "scheduled" | "paid";
  paidDate: string | null;
  isEstimated: boolean;
  notes: string;
}

export interface ParsedLoanScheduleResult {
  name: string;
  lender: string;
  loanType: LoanType;
  scheduleMode: "custom";
  currency: string;
  principal: number;
  annualInterestRate: number;
  termMonths: number;
  startDate: string;
  dueDay: number;
  notes: string;
  installments: ParsedLoanInstallment[];
  parser: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  hasEstimatedRows: boolean;
  warnings: string[];
  sourceLabel: string;
  defaultCardId?: string | null;
  defaultCategoryId?: string | null;
  color?: string;
  trackPaymentsFrom?: string | null;
  fieldConfidence?: LoanFieldConfidence;
  adjustments?: LoanPrefillAdjustment[];
  matchedLenderHistoryCount?: number;
  rawPrefill?: LoanAiPrefillSnapshot;
}

export type FieldConfidence = "high" | "medium" | "low";

export type LoanFieldConfidence = Partial<
  Record<"name" | "lender" | "loanType" | "currency" | "annualInterestRate" | "dueDay", FieldConfidence>
>;

export type LoanAdjustmentField =
  | "lender"
  | "loanType"
  | "currency"
  | "dueDay"
  | "defaultCardId"
  | "defaultCategoryId"
  | "color"
  | "trackPaymentsFrom"
  | "name";

export interface LoanPrefillAdjustment {
  field: LoanAdjustmentField;
  previousValue: string | number | null;
  adjustedValue: string | number | null;
  reason: string;
}

export interface LoanAiPrefillSnapshot {
  parser: "gemini" | "openai" | "self_hosted" | "heuristic";
  rawLender: string;
  rawName: string;
  rawLoanType: LoanType;
  rawCurrency: string;
  rawDueDay: number;
  hadPaidInstallments: boolean;
  firstUnpaidDueDate: string | null;
}

export interface LoanInstallment {
  id: string;
  loan_id: string;
  installment_number: number;
  scheduled_due_date: string;
  delayed_due_date: string | null;
  effective_due_date: string;
  principal_amount: number;
  interest_amount: number;
  fee_amount: number;
  total_amount: number;
  remaining_balance: number;
  apr_applied: number;
  status: "scheduled" | "delayed" | "paid";
  paid_date: string | null;
  transaction_id: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface LoanRateChange {
  id: string;
  loan_id: string;
  effective_from_installment: number;
  effective_date: string;
  previous_apr: number;
  new_apr: number;
  notes: string;
  created_at: string;
}

export interface LoanPrepayment {
  id: string;
  loan_id: string;
  payment_date: string;
  amount: number;
  fee_amount: number;
  kind?: PrepaymentKind;
  strategy: PrepaymentStrategy;
  months_saved: number;
  interest_saved: number;
  card_id: string | null;
  card_name?: string | null;
  card_color?: string | null;
  transaction_id: string | null;
  notes: string;
  created_at: string;
}

export interface Loan {
  id: string;
  name: string;
  lender: string;
  loan_type: LoanType;
  schedule_mode: LoanScheduleMode;
  principal: number;
  currency: string;
  annual_interest_rate: number;
  current_apr: number;
  term_months: number;
  start_date: string;
  due_day: number;
  track_payments_from: string | null;
  default_card_id: string | null;
  default_card_name?: string | null;
  default_card_color?: string | null;
  default_category_id: string | null;
  default_category_name?: string | null;
  default_category_color?: string | null;
  can_be_postponed: boolean;
  max_postpone_days: number | null;
  color: string;
  notes: string;
  fx_rate_to_ron: number;
  principal_ron: number;
  remaining_principal: number;
  remaining_principal_ron: number;
  total_paid_principal: number;
  total_prepaid_amount: number;
  total_storno_amount: number;
  total_paid_interest: number;
  total_paid_fees: number;
  total_paid_amount: number;
  total_remaining_interest: number;
  total_remaining_fees: number;
  paid_installments_count: number;
  remaining_installments_count: number;
  total_installments_count: number;
  delayed_installments_count: number;
  next_installment: LoanInstallment | null;
  created_at: string;
  updated_at: string;
}

export interface LoanDetail {
  loan: Loan;
  installments: LoanInstallment[];
  rateChanges: LoanRateChange[];
  prepayments: LoanPrepayment[];
}

export interface LoanScheduleMergeSummary {
  keptPaidCount: number;
  skippedPaidMatchesCount: number;
  keptEarlierUnpaidCount: number;
  updatedCount: number;
  addedCount: number;
  addedPastPaidCount: number;
  addedScheduledCount: number;
  removedCount: number;
  totalInstallmentsBefore: number;
  totalInstallmentsAfter: number;
  remainingPrincipalBefore: number;
  remainingPrincipalAfter: number;
  remainingInterestBefore: number;
  remainingInterestAfter: number;
  newPrincipal: number;
  earliestStartDate: string | null;
}

export type LoanScheduleMergeResponse = LoanDetail & {
  mergeSummary: LoanScheduleMergeSummary;
};

export type PersonalLoanDirection = "lent" | "borrowed";
export type PersonalLoanStatus = "open" | "settled" | "forgiven";

export interface PersonalLoanPayment {
  id: string;
  personal_loan_id: string;
  payment_date: string;
  amount: number;
  card_id: string | null;
  card_name?: string | null;
  card_color?: string | null;
  category_id: string | null;
  category_name?: string | null;
  category_color?: string | null;
  commission_ron: number;
  transaction_id: string | null;
  notes: string;
  created_at: string;
}

export interface PersonalLoan {
  id: string;
  direction: PersonalLoanDirection;
  person_name: string;
  title: string;
  principal: number;
  currency: string;
  loan_date: string;
  due_date: string | null;
  status: PersonalLoanStatus;
  settled_date: string | null;
  default_card_id: string | null;
  default_card_name?: string | null;
  default_card_color?: string | null;
  default_category_id: string | null;
  default_category_name?: string | null;
  default_category_color?: string | null;
  initial_transaction_id: string | null;
  color: string;
  notes: string;
  fx_rate_to_ron: number;
  principal_ron: number;
  repaid_amount: number;
  repaid_amount_ron: number;
  remaining_amount: number;
  remaining_amount_ron: number;
  payment_count: number;
  last_payment_date: string | null;
  is_overdue: boolean;
  progress_pct: number;
  created_at: string;
  updated_at: string;
}

export interface PersonalLoanDetail {
  loan: PersonalLoan;
  payments: PersonalLoanPayment[];
  initialTransaction: Transaction | null;
}

export interface PersonalLoansOverviewSummary {
  lentCount: number;
  openLentCount: number;
  totalLentRemainingRon: number;
  borrowedCount: number;
  openBorrowedCount: number;
  totalBorrowedRemainingRon: number;
  netPositionRon: number;
  overdueCount: number;
}

export interface PrepaymentPreview {
  remainingPrincipalBefore: number;
  newRemainingPrincipal: number;
  monthsSaved: number;
  interestSaved: number;
  previousMonthlyPayment: number;
  newMonthlyPayment: number;
  remainingInstallmentsAfter: number;
  nextDueDateAfter?: string | null;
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
  card_type?: CardType | null;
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
    mealTicketBalanceRon?: number;
    vacationBalanceRon?: number;
    benefitBalanceRon?: number;
  };
  walletSummary?: WalletSummary;
  loansSummary?: {
    loanCount: number;
    totalRemainingRon: number;
    monthlyInstallmentsDueRon: number;
    delayedCount: number;
  };
  personalLoansSummary?: PersonalLoansOverviewSummary;
  recurringSummary?: {
    activeCount: number;
    activeIncomeCount?: number;
    activeExpenseCount?: number;
    monthlyIncomeRon?: number;
    monthlyExpensesRon?: number;
    monthlyNetRon?: number;
    monthlyTotalRon: number;
    simulatedCount: number;
    billedCount: number;
    unsettledCount?: number;
    unsettledRon?: number;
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

export type AiProvider = "gemini" | "openai" | "self_hosted";
export type AiModelTier = "free" | "paid" | "local" | "unknown";

export interface SettingsStatus {
  aiConfigured: boolean;
  aiProvider: string;
  hasGeminiKey: boolean;
  hasOpenaiKey: boolean;
  hasSelfHostedKey: boolean;
  hasSelfHostedConfig: boolean;
  geminiModel: string;
  openaiModel: string;
  openaiBaseUrl: string;
  selfHostedBaseUrl: string;
  selfHostedModel: string;
}

export interface AiModelOption {
  id: string;
  label: string;
  tier?: AiModelTier;
  description?: string;
}

export interface AiModelsResponse {
  provider: AiProvider;
  source: "provider" | "fallback";
  models: AiModelOption[];
  warning: string | null;
}

export interface AiUsageSummary {
  provider: AiProvider;
  local: {
    todayRequests: number;
    todayTokens: number;
    last30DaysRequests: number;
    last30DaysTokens: number;
    totalRequests: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalTokens: number;
    errorCount30Days: number;
    lastRequestAt: string | null;
    lastModel: string | null;
  };
  rateLimits: {
    remainingRequests: string | null;
    limitRequests: string | null;
    remainingTokens: string | null;
    limitTokens: string | null;
    observedAt: string;
  } | null;
  providerUsage: {
    available: boolean;
    summary: string | null;
    loadedModels?: Array<{
      name: string;
      sizeBytes: number;
      sizeVramBytes: number;
    }>;
    note: string | null;
    dashboardUrl: string | null;
  };
}

export interface WalletAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface WalletAssistantBalanceImpact {
  label: string;
  color?: string;
  currency: string;
  before: number;
  after: number;
  delta: number;
}

export type WalletAssistantAction =
  | {
      type: "card_transfer";
      title: string;
      summary: string;
      fromCardId: string;
      fromCardName: string;
      fromCardColor?: string;
      toCardId: string;
      toCardName: string;
      toCardColor?: string;
      amountRon: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "cash_withdrawal";
      title: string;
      summary: string;
      fromCardId: string;
      fromCardName: string;
      fromCardColor?: string;
      fromCurrency: string;
      fromAmount: number;
      toCurrency: string;
      toAmount: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "cash_deposit";
      title: string;
      summary: string;
      fromCurrency: string;
      fromAmount: number;
      toCardId: string;
      toCardName: string;
      toCardColor?: string;
      toCurrency: string;
      toAmount: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "currency_exchange";
      title: string;
      summary: string;
      fromSourceType: "wallet" | "card";
      fromCardId: string | null;
      fromCardName: string;
      fromCardColor?: string;
      fromCurrency: string;
      fromAmount: number;
      toSourceType: "wallet" | "card";
      toCardId: string | null;
      toCardName: string;
      toCardColor?: string;
      toCurrency: string;
      toAmount: number;
      feeRon: number;
      date: string;
      description: string;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "set_wallet_balance";
      title: string;
      summary: string;
      currency: string;
      initialBalance: number;
      previousInitialBalance: number;
      previousNotes: string;
      hadOpeningEntry: boolean;
      notes: string;
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "update_card";
      title: string;
      summary: string;
      cardId: string;
      cardName: string;
      cardColor?: string;
      patch: {
        name?: string;
        cardType?: CardType;
        bankName?: string;
        last4?: string;
        currency?: string;
        initialBalanceRon?: number;
        creditLimitRon?: number | null;
        color?: string;
      };
      previous: {
        name: string;
        cardType: CardType;
        bankName: string;
        last4: string;
        currency: string;
        initialBalanceRon: number;
        creditLimitRon: number | null;
        color: string;
      };
      impacts: WalletAssistantBalanceImpact[];
    }
  | {
      type: "create_card";
      title: string;
      summary: string;
      payload: {
        name: string;
        cardType: CardType;
        bankName: string;
        last4: string;
        currency: string;
        initialBalanceRon: number;
        creditLimitRon: number | null;
        color: string;
      };
      impacts: WalletAssistantBalanceImpact[];
    };

export interface WalletAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: WalletAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export interface LoansAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface LoansAssistantImpact {
  label: string;
  color?: string;
  unit: string;
  kind: "currency" | "percent" | "months" | "date" | "text";
  before: number | string;
  after: number | string;
  delta?: number | null;
  sentiment?: "good" | "bad" | "neutral";
}

export type LoansAssistantAction =
  | {
      type: "pay_installment";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      installmentId: string;
      installmentNumber: number;
      scheduledDueDate: string;
      effectiveDueDate: string;
      paidDate: string;
      principalAmount: number;
      interestAmount: number;
      feeAmount: number;
      totalAmount: number;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      commissionRon: number;
      isHistoricalOnly: boolean;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "unpay_installment";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      installmentId: string;
      installmentNumber: number;
      previousPaidDate: string | null;
      previousCardId: string | null;
      previousNotes: string;
      totalAmount: number;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "delay_installment";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      installmentId: string;
      installmentNumber: number;
      scheduledDueDate: string;
      previousDelayedDueDate: string | null;
      previousNotes: string;
      delayedDueDate: string | null;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "prepay_loan";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      amount: number;
      feeAmount: number;
      kind?: PrepaymentKind;
      strategy: PrepaymentStrategy;
      paymentDate: string;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      isHistoricalOnly: boolean;
      monthsSaved: number;
      interestSaved: number;
      previousMonthlyPayment: number;
      newMonthlyPayment: number;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "change_apr";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      currency: string;
      previousApr: number;
      newApr: number;
      effectiveFromInstallment: number;
      effectiveDate: string;
      notes: string;
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "update_loan";
      title: string;
      summary: string;
      loanId: string;
      loanName: string;
      loanColor?: string;
      patch: {
        name?: string;
        lender?: string;
        loanType?: LoanType;
        dueDay?: number;
        trackPaymentsFrom?: string | null;
        defaultCardId?: string | null;
        color?: string;
        notes?: string;
      };
      previous: {
        name: string;
        lender: string;
        loanType: LoanType;
        dueDay: number;
        trackPaymentsFrom: string | null;
        defaultCardId: string | null;
        color: string;
        notes: string;
      };
      impacts: LoansAssistantImpact[];
    }
  | {
      type: "create_loan";
      title: string;
      summary: string;
      payload: {
        name: string;
        lender: string;
        loanType: LoanType;
        scheduleMode: "generated";
        principal: number;
        currency: string;
        annualInterestRate: number;
        termMonths: number;
        startDate: string;
        dueDay: number;
        trackPaymentsFrom: string | null;
        defaultCardId: string | null;
        color: string;
        notes: string;
      };
      estimatedMonthlyPayment: number;
      estimatedTotalInterest: number;
      impacts: LoansAssistantImpact[];
    };

export interface LoansAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: LoansAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export interface TimelineAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface TimelineAssistantImpact {
  label: string;
  color?: string;
  unit: string;
  kind: "currency" | "date" | "text";
  before: number | string;
  after: number | string;
  delta?: number | null;
  sentiment?: "good" | "bad" | "neutral";
}

export type TimelineAssistantAction =
  | {
      type: "create_transaction";
      title: string;
      summary: string;
      payload: {
        type: "income" | "expense";
        date: string;
        description: string;
        merchant: string;
        categoryId: string | null;
        cardId: string | null;
        originalAmount: number;
        originalCurrency: string;
        commissionRon: number;
        isUnsettled: boolean;
        notes: string;
      };
      categoryName: string | null;
      categoryColor?: string;
      cardName: string | null;
      cardColor?: string;
      amountRon: number;
      totalRon: number;
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "update_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      patch: {
        type?: "income" | "expense";
        date?: string;
        description?: string;
        merchant?: string;
        categoryId?: string | null;
        cardId?: string | null;
        originalAmount?: number;
        originalCurrency?: string;
        commissionRon?: number;
        isUnsettled?: boolean;
        notes?: string;
      };
      previous: {
        type: "income" | "expense";
        date: string;
        description: string;
        merchant: string;
        categoryId: string | null;
        cardId: string | null;
        originalAmount: number;
        originalCurrency: string;
        commissionRon: number;
        isUnsettled: boolean;
        notes: string;
      };
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "delete_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      date: string;
      amountRon: number;
      previousPayload: {
        type: "income" | "expense";
        date: string;
        description: string;
        merchant: string;
        categoryId: string | null;
        cardId: string | null;
        originalAmount: number;
        originalCurrency: string;
        commissionRon: number;
        isUnsettled: boolean;
        notes: string;
      };
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "settle_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      settledDate: string;
      amount: number;
      currency: string;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      categoryId: string | null;
      categoryName: string | null;
      commissionRon: number;
      notes: string;
      impacts: TimelineAssistantImpact[];
    }
  | {
      type: "unsettle_transaction";
      title: string;
      summary: string;
      transactionId: string;
      transactionLabel: string;
      previousSettledDate: string;
      previousAmount: number;
      previousCardId: string | null;
      previousCategoryId: string | null;
      previousCommissionRon: number;
      previousNotes: string;
      impacts: TimelineAssistantImpact[];
    };

export interface TimelineAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: TimelineAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export interface RecurringAssistantHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface RecurringAssistantImpact {
  label: string;
  color?: string;
  unit: string;
  kind: "currency" | "months" | "date" | "text";
  before: number | string;
  after: number | string;
  delta?: number | null;
  sentiment?: "good" | "bad" | "neutral";
}

export type RecurringAssistantAction =
  | {
      type: "confirm_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      occurrenceId: string;
      periodMonth: string;
      dueDate: string;
      amount: number;
      currency: string;
      amountRon: number;
      billedDate: string;
      settledDate: string;
      settle: boolean;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      categoryId: string | null;
      categoryName: string | null;
      commissionRon: number;
      notes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "settle_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      occurrenceId: string;
      periodMonth: string;
      settledDate: string;
      amount: number;
      currency: string;
      amountRon: number;
      cardId: string | null;
      cardName: string | null;
      cardColor?: string;
      categoryId: string | null;
      categoryName: string | null;
      commissionRon: number;
      notes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "unsettle_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      previousSettledDate: string | null;
      previousAmount: number;
      previousCardId: string | null;
      previousCategoryId: string | null;
      previousCommissionRon: number;
      previousNotes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "unconfirm_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      previousAmount: number;
      previousBilledDate: string | null;
      previousSettledDate: string | null;
      previousWasSettled: boolean;
      previousCardId: string | null;
      previousCategoryId: string | null;
      previousCommissionRon: number;
      previousNotes: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "skip_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      dueDate: string;
      amount: number;
      currency: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "unskip_occurrence";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      occurrenceId: string;
      periodMonth: string;
      dueDate: string;
      amount: number;
      currency: string;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "toggle_recurring_active";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      isActive: boolean;
      previousIsActive: boolean;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "update_recurring";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      patch: {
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
      };
      previous: {
        type: RecurringFlowType;
        name: string;
        merchant: string;
        expenseType: RecurringExpenseType;
        incomeType: RecurringIncomeType;
        isVariable: boolean;
        amount: number;
        currency: string;
        frequency: RecurringFrequency;
        billingDay: number;
        startDate: string;
        endDate: string | null;
        isActive: boolean;
        defaultCategoryId: string | null;
        defaultCardId: string | null;
        canBePostponed: boolean;
        maxPostponeDays: number | null;
        color: string;
        notes: string;
      };
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "create_recurring";
      title: string;
      summary: string;
      payload: {
        type: RecurringFlowType;
        name: string;
        merchant: string;
        expenseType: RecurringExpenseType;
        incomeType: RecurringIncomeType;
        isVariable: boolean;
        amount: number;
        currency: string;
        frequency: RecurringFrequency;
        billingDay: number;
        startDate: string;
        endDate: string | null;
        isActive: boolean;
        defaultCategoryId: string | null;
        defaultCardId: string | null;
        canBePostponed: boolean;
        maxPostponeDays: number | null;
        color: string;
        notes: string;
      };
      monthlyEquivalentRon: number;
      impacts: RecurringAssistantImpact[];
    }
  | {
      type: "delete_recurring";
      title: string;
      summary: string;
      recurringId: string;
      recurringName: string;
      recurringColor?: string;
      flowType: RecurringFlowType;
      monthlyEquivalentRon: number;
      impacts: RecurringAssistantImpact[];
    };

export interface RecurringAssistantResponse {
  kind: "answer" | "propose_action" | "clarify";
  reply: string;
  action: RecurringAssistantAction | null;
  quickReplies?: string[];
  provider: "gemini" | "openai" | "self_hosted" | "heuristic";
  aiConfigured: boolean;
  warning?: string | null;
}

export type BudgetRole = "owner" | "editor" | "viewer";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
}

export interface BudgetInfo {
  id: string;
  name: string;
  description: string;
  currency: string;
  role: BudgetRole;
}

export interface BudgetListItem extends BudgetInfo {
  memberCount: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  activeBudget: BudgetInfo | null;
  budgets: BudgetInfo[];
}

export interface InviteInfoResponse {
  valid: boolean;
  email: string;
  isAdmin: boolean;
  budgetId: string | null;
  budgetName: string | null;
  budgetRole: BudgetRole | null;
  expiresAt: string;
}

export interface SessionInfo {
  id: string;
  activeBudgetId: string | null;
  userAgent: string;
  ipAddress: string;
  expiresAt: string;
  lastSeenAt: string;
  createdAt: string;
  isCurrent: boolean;
}

export interface BudgetMemberInfo {
  userId: string;
  email: string;
  name: string;
  role: BudgetRole;
  createdAt: string;
}

export interface AdminUserInfo {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  isActive: boolean;
  createdAt: string;
  budgetCount: number;
}

export interface AdminInvitationInfo {
  id: string;
  email: string;
  isAdmin: boolean;
  budgetId: string | null;
  budgetName: string | null;
  budgetRole: BudgetRole | null;
  invitedBy: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
}
