import { round2 } from "./currency";

export type PersonalLoanDirection = "lent" | "borrowed";
export type PersonalLoanStatus = "open" | "settled" | "forgiven";

export interface PersonalLoanRow {
  id: string;
  budget_id: string | null;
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
  default_category_id: string | null;
  initial_transaction_id: string | null;
  color: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface PersonalLoanPaymentRow {
  id: string;
  personal_loan_id: string;
  payment_date: string;
  amount: number;
  card_id: string | null;
  category_id: string | null;
  commission_ron: number;
  transaction_id: string | null;
  notes: string;
  created_at: string;
}

export interface EnrichedPersonalLoan extends PersonalLoanRow {
  default_card_name?: string | null;
  default_card_color?: string | null;
  default_category_name?: string | null;
  default_category_color?: string | null;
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
}

export interface PersonBalanceSummary {
  personName: string;
  lentRemainingRon: number;
  borrowedRemainingRon: number;
  netRon: number;
  openCount: number;
  totalCount: number;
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

/** Returns the budget transaction type for recording the initial lend/borrow transfer. */
export function getInitialTransactionType(direction: PersonalLoanDirection): "expense" | "income" {
  return direction === "lent" ? "expense" : "income";
}

/** Returns the budget transaction type for recording a repayment on a personal loan. */
export function getRepaymentTransactionType(direction: PersonalLoanDirection): "income" | "expense" {
  return direction === "lent" ? "income" : "expense";
}

/** Builds a human-readable transaction description for the initial lend/borrow entry. */
export function buildInitialTransactionDescription(
  direction: PersonalLoanDirection,
  personName: string,
  title?: string | null
): string {
  const cleanPerson = personName.trim();
  const cleanTitle = (title ?? "").trim();
  const prefix = direction === "lent" ? `Lent to ${cleanPerson}` : `Borrowed from ${cleanPerson}`;
  return cleanTitle ? `${prefix} — ${cleanTitle}` : prefix;
}

/** Builds a human-readable transaction description for a personal loan repayment entry. */
export function buildRepaymentTransactionDescription(
  direction: PersonalLoanDirection,
  personName: string,
  title?: string | null
): string {
  const cleanPerson = personName.trim();
  const cleanTitle = (title ?? "").trim();
  const prefix =
    direction === "lent" ? `Repayment from ${cleanPerson}` : `Repaid ${cleanPerson}`;
  return cleanTitle ? `${prefix} — ${cleanTitle}` : prefix;
}

/** Computes remaining balance, RON equivalents, overdue state, and progress percentage for a personal loan. */
export function computePersonalLoanMetrics(params: {
  principal: number;
  status: PersonalLoanStatus;
  dueDate: string | null;
  repaidAmount: number;
  fxRateToRon: number;
  todayIso: string;
}): {
  repaidAmount: number;
  remainingAmount: number;
  principalRon: number;
  repaidAmountRon: number;
  remainingAmountRon: number;
  isOverdue: boolean;
  progressPct: number;
} {
  const safePrincipal = round2(Math.max(0, Number(params.principal) || 0));
  const safeRate = Number(params.fxRateToRon) > 0 ? Number(params.fxRateToRon) : 1;
  const repaidAmount = round2(Math.max(0, Number(params.repaidAmount) || 0));

  let remainingAmount =
    params.status === "forgiven" ? 0 : round2(Math.max(0, safePrincipal - repaidAmount));
  if (remainingAmount <= 0.005) {
    remainingAmount = 0;
  }

  const principalRon = round2(safePrincipal * safeRate);
  const repaidAmountRon = round2(repaidAmount * safeRate);
  const remainingAmountRon = round2(remainingAmount * safeRate);
  const isOverdue =
    params.status === "open" &&
    Boolean(params.dueDate && params.dueDate.trim()) &&
    params.dueDate!.trim() < params.todayIso;

  const effectiveProgressAmount = params.status === "forgiven" ? safePrincipal : repaidAmount;
  const progressPct =
    safePrincipal > 0
      ? Math.min(100, Math.round((effectiveProgressAmount / safePrincipal) * 100))
      : 0;

  return {
    repaidAmount,
    remainingAmount,
    principalRon,
    repaidAmountRon,
    remainingAmountRon,
    isOverdue,
    progressPct,
  };
}

/** Computes the next status and settled date based on principal vs repaid amount. */
export function computeNextPersonalLoanStatus(
  currentStatus: PersonalLoanStatus,
  principal: number,
  repaidAmount: number,
  latestPaymentDate: string | null
): { status: PersonalLoanStatus; settledDate: string | null } {
  if (currentStatus === "forgiven") {
    return { status: "forgiven", settledDate: latestPaymentDate };
  }
  const remaining = round2(Math.max(0, principal) - Math.max(0, repaidAmount));
  if (remaining <= 0.005) {
    return { status: "settled", settledDate: latestPaymentDate };
  }
  return { status: "open", settledDate: null };
}

const STATUS_RANK: Record<PersonalLoanStatus, number> = {
  open: 0,
  settled: 1,
  forgiven: 2,
};

/** Sorts personal loans: open (overdue first, earliest due date, newest loan date) then settled/forgiven newest first. */
export function sortPersonalLoans<
  T extends Pick<
    EnrichedPersonalLoan,
    "status" | "is_overdue" | "due_date" | "loan_date" | "settled_date" | "created_at"
  >,
>(loans: T[]): T[] {
  return [...loans].sort((a, b) => {
    const rankDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;

    if (a.status === "open") {
      if (a.is_overdue !== b.is_overdue) return a.is_overdue ? -1 : 1;
      const aDue = a.due_date?.trim() || null;
      const bDue = b.due_date?.trim() || null;
      if (aDue && bDue && aDue !== bDue) return aDue < bDue ? -1 : 1;
      if (aDue && !bDue) return -1;
      if (!aDue && bDue) return 1;
      if (a.loan_date !== b.loan_date) return a.loan_date > b.loan_date ? -1 : 1;
      if (a.created_at !== b.created_at) return a.created_at > b.created_at ? -1 : 1;
      return 0;
    }

    const aClosed = a.settled_date || a.loan_date;
    const bClosed = b.settled_date || b.loan_date;
    if (aClosed !== bClosed) return aClosed > bClosed ? -1 : 1;
    if (a.created_at !== b.created_at) return a.created_at > b.created_at ? -1 : 1;
    return 0;
  });
}

/** Aggregates portfolio totals across lent and borrowed personal loans. */
export function computePersonalLoansOverview(
  loans: Array<
    Pick<EnrichedPersonalLoan, "direction" | "status" | "remaining_amount_ron" | "is_overdue">
  >
): PersonalLoansOverviewSummary {
  let lentCount = 0;
  let openLentCount = 0;
  let totalLentRemainingRon = 0;
  let borrowedCount = 0;
  let openBorrowedCount = 0;
  let totalBorrowedRemainingRon = 0;
  let overdueCount = 0;

  for (const loan of loans) {
    if (loan.is_overdue) overdueCount += 1;
    if (loan.direction === "lent") {
      lentCount += 1;
      if (loan.status === "open") {
        openLentCount += 1;
        totalLentRemainingRon += Number(loan.remaining_amount_ron) || 0;
      }
    } else {
      borrowedCount += 1;
      if (loan.status === "open") {
        openBorrowedCount += 1;
        totalBorrowedRemainingRon += Number(loan.remaining_amount_ron) || 0;
      }
    }
  }

  const lentRon = round2(totalLentRemainingRon);
  const borrowedRon = round2(totalBorrowedRemainingRon);

  return {
    lentCount,
    openLentCount,
    totalLentRemainingRon: lentRon,
    borrowedCount,
    openBorrowedCount,
    totalBorrowedRemainingRon: borrowedRon,
    netPositionRon: round2(lentRon - borrowedRon),
    overdueCount,
  };
}

/** Aggregates per-person net balances (lent remaining minus borrowed remaining). */
export function computePeopleBalances(
  loans: Array<
    Pick<EnrichedPersonalLoan, "person_name" | "direction" | "status" | "remaining_amount_ron">
  >
): PersonBalanceSummary[] {
  const byPerson = new Map<
    string,
    {
      personName: string;
      lentRemainingRon: number;
      borrowedRemainingRon: number;
      openCount: number;
      totalCount: number;
    }
  >();

  for (const loan of loans) {
    const cleanName = loan.person_name.trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const cur = byPerson.get(key) ?? {
      personName: cleanName,
      lentRemainingRon: 0,
      borrowedRemainingRon: 0,
      openCount: 0,
      totalCount: 0,
    };
    cur.totalCount += 1;
    if (loan.status === "open") {
      cur.openCount += 1;
      const rem = Number(loan.remaining_amount_ron) || 0;
      if (loan.direction === "lent") {
        cur.lentRemainingRon += rem;
      } else {
        cur.borrowedRemainingRon += rem;
      }
    }
    byPerson.set(key, cur);
  }

  return Array.from(byPerson.values())
    .map((p) => {
      const lent = round2(p.lentRemainingRon);
      const borrowed = round2(p.borrowedRemainingRon);
      return {
        personName: p.personName,
        lentRemainingRon: lent,
        borrowedRemainingRon: borrowed,
        netRon: round2(lent - borrowed),
        openCount: p.openCount,
        totalCount: p.totalCount,
      };
    })
    .sort((a, b) => {
      const absDiff = Math.abs(b.netRon) - Math.abs(a.netRon);
      if (Math.abs(absDiff) > 0.001) return absDiff;
      return a.personName.localeCompare(b.personName);
    });
}
