import { round2 } from "./currency";

export type LoanType = "mortgage" | "personal" | "auto" | "shopping" | "other";
export type LoanScheduleMode = "generated" | "custom";
export type PrepaymentKind = "repayment" | "storno";
export type PrepaymentStrategy =
  | "reduce_term"
  | "reduce_installment"
  | "reduce_next_installments";
export type InstallmentStatus = "scheduled" | "delayed" | "paid";

export interface ScheduleInstallment {
  id?: string;
  installmentNumber: number;
  scheduledDueDate: string;
  delayedDueDate: string | null;
  effectiveDueDate: string;
  principalAmount: number;
  interestAmount: number;
  feeAmount: number;
  totalAmount: number;
  remainingBalance: number;
  aprApplied: number;
  status: InstallmentStatus;
  paidDate?: string | null;
  transactionId?: string | null;
  notes: string;
}

export interface CustomInstallmentInput {
  installmentNumber?: number;
  scheduledDueDate: string;
  delayedDueDate?: string | null;
  principalAmount: number;
  interestAmount: number;
  feeAmount?: number;
  aprApplied?: number;
  status?: InstallmentStatus;
  paidDate?: string | null;
  notes?: string;
}

/** Adds `days` calendar days to a YYYY-MM-DD date string using UTC arithmetic. */
export function addDaysIso(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day + Math.trunc(days)));
  return dt.toISOString().slice(0, 10);
}

/** Computes a YYYY-MM-DD due date for installment `monthOffset` (0-indexed), clamping `dueDay` to the target month's length. */
export function computeDueDate(startDate: string, monthOffset: number, dueDay: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(startDate.trim());
  const baseYear = match ? Number(match[1]) : new Date().getUTCFullYear();
  const baseMonth = match ? Number(match[2]) : new Date().getUTCMonth() + 1;
  const startDay = match ? Number(match[3]) : 1;

  const clampedDueDay = Math.min(31, Math.max(1, Math.floor(dueDay || 1)));
  const extraInitialMonth = startDay > clampedDueDay ? 1 : 0;
  const zeroBasedMonth = baseMonth - 1 + extraInitialMonth + Math.max(0, monthOffset);

  const targetYear = baseYear + Math.floor(zeroBasedMonth / 12);
  const targetMonthIndex = ((zeroBasedMonth % 12) + 12) % 12; // 0..11
  const daysInMonth = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const finalDay = Math.min(clampedDueDay, daysInMonth);

  return `${targetYear}-${String(targetMonthIndex + 1).padStart(2, "0")}-${String(finalDay).padStart(2, "0")}`;
}

/** Standard annuity monthly payment formula (handles 0% APR cleanly). */
export function calculateMonthlyPayment(
  principal: number,
  annualApr: number,
  termMonths: number
): number {
  const safePrincipal = Math.max(0, Number(principal) || 0);
  const safeTerm = Math.max(1, Math.floor(Number(termMonths) || 1));
  const safeApr = Math.max(0, Number(annualApr) || 0);

  if (safePrincipal <= 0) return 0;
  if (safeApr === 0) {
    return round2(safePrincipal / safeTerm);
  }

  const monthlyRate = safeApr / 100 / 12;
  const factor = Math.pow(1 + monthlyRate, safeTerm);
  if (!Number.isFinite(factor) || factor <= 1) {
    return round2(safePrincipal / safeTerm);
  }
  return round2((safePrincipal * (monthlyRate * factor)) / (factor - 1));
}

/** Generates a full month-by-month amortization schedule using standard reducing-balance annuity math. */
export function generateAmortizationSchedule(params: {
  principal: number;
  annualApr: number;
  termMonths: number;
  startDate: string;
  dueDay: number;
  startInstallmentNumber?: number;
  startMonthOffset?: number;
  existingByNumber?: Map<
    number,
    { id?: string; delayedDueDate?: string | null; scheduledDueDate?: string; notes?: string }
  >;
  fixedMonthlyPayment?: number;
}): ScheduleInstallment[] {
  const safePrincipal = round2(Math.max(0, params.principal));
  const safeTerm = Math.max(1, Math.floor(params.termMonths));
  const safeApr = Math.max(0, params.annualApr);
  const monthlyRate = safeApr / 100 / 12;
  const startInstallmentNumber = params.startInstallmentNumber ?? 1;
  const startMonthOffset = params.startMonthOffset ?? 0;

  if (safePrincipal <= 0) return [];

  const computedPmt = calculateMonthlyPayment(safePrincipal, safeApr, safeTerm);
  const targetPmt =
    params.fixedMonthlyPayment && params.fixedMonthlyPayment > round2(safePrincipal * monthlyRate)
      ? round2(params.fixedMonthlyPayment)
      : computedPmt;

  const schedule: ScheduleInstallment[] = [];
  let balance = safePrincipal;

  for (let i = 0; i < safeTerm; i++) {
    if (balance <= 0.005) break;

    const installmentNumber = startInstallmentNumber + i;
    const existing = params.existingByNumber?.get(installmentNumber);
    const scheduledDueDate = computeDueDate(params.startDate, startMonthOffset + i, params.dueDay);
    const delayedDueDate = existing?.delayedDueDate ?? null;
    const effectiveDueDate = delayedDueDate ?? scheduledDueDate;

    const interestAmount = safeApr > 0 ? round2(balance * monthlyRate) : 0;
    const isFinalAllowed = i === safeTerm - 1;
    const finishesEarlyWithFixed =
      params.fixedMonthlyPayment !== undefined && balance + interestAmount <= targetPmt + 0.01;

    let principalAmount: number;
    if (isFinalAllowed || finishesEarlyWithFixed) {
      principalAmount = round2(balance);
      balance = 0;
    } else {
      principalAmount = round2(Math.max(0, Math.min(balance, targetPmt - interestAmount)));
      balance = round2(Math.max(0, balance - principalAmount));
    }

    const totalAmount = round2(principalAmount + interestAmount);
    schedule.push({
      id: existing?.id,
      installmentNumber,
      scheduledDueDate,
      delayedDueDate,
      effectiveDueDate,
      principalAmount,
      interestAmount,
      feeAmount: 0,
      totalAmount,
      remainingBalance: balance,
      aprApplied: round2(safeApr),
      status: delayedDueDate ? "delayed" : "scheduled",
      paidDate: null,
      transactionId: null,
      notes: existing?.notes ?? "",
    });
  }

  return schedule;
}

/**
 * Recalculates an existing generated schedule starting at `effectiveFromInstallment` with `newApr`.
 * Paid rows and unpaid rows before `effectiveFromInstallment` are preserved untouched.
 */
export function recalculateForAprChange(params: {
  installments: ScheduleInstallment[];
  loanPrincipal: number;
  startDate: string;
  dueDay: number;
  effectiveFromInstallment: number;
  newApr: number;
}): {
  preservedInstallments: ScheduleInstallment[];
  recalculatedInstallments: ScheduleInstallment[];
  previousApr: number;
  effectiveDate: string;
} {
  const sorted = [...params.installments].sort(
    (a, b) => a.installmentNumber - b.installmentNumber
  );

  const unpaidFromTarget = sorted.filter(
    (row) => row.status !== "paid" && row.installmentNumber >= params.effectiveFromInstallment
  );

  if (unpaidFromTarget.length === 0) {
    throw new Error("No unpaid installments found from the selected installment onward");
  }

  const firstTarget = unpaidFromTarget[0];
  const previousApr = firstTarget.aprApplied;

  const preservedBefore = sorted.filter(
    (row) => row.status === "paid" || row.installmentNumber < firstTarget.installmentNumber
  );

  // Determine remaining principal right before firstTarget
  const paidPrincipalBefore = preservedBefore.reduce((sum, r) => sum + r.principalAmount, 0);
  const unpaidTotalPrincipal = sorted
    .filter((row) => row.status !== "paid")
    .reduce((sum, r) => sum + r.principalAmount, 0);
  const unpaidKeptPrincipal = preservedBefore
    .filter((row) => row.status !== "paid")
    .reduce((sum, r) => sum + r.principalAmount, 0);

  const remainingPrincipalAtTarget = round2(
    Math.max(
      0,
      unpaidTotalPrincipal > 0
        ? unpaidTotalPrincipal - unpaidKeptPrincipal
        : params.loanPrincipal - paidPrincipalBefore
    )
  );

  const existingByNumber = new Map(
    unpaidFromTarget.map((row) => [
      row.installmentNumber,
      {
        id: row.id,
        delayedDueDate: row.delayedDueDate,
        scheduledDueDate: row.scheduledDueDate,
        notes: row.notes,
      },
    ])
  );

  // Maintain exact scheduled due dates of the existing unpaid rows
  const generated = generateAmortizationSchedule({
    principal: remainingPrincipalAtTarget,
    annualApr: params.newApr,
    termMonths: unpaidFromTarget.length,
    startDate: params.startDate,
    dueDay: params.dueDay,
    startInstallmentNumber: firstTarget.installmentNumber,
    startMonthOffset: firstTarget.installmentNumber - 1,
    existingByNumber,
  }).map((row, idx) => {
    const orig = unpaidFromTarget[idx];
    const scheduledDueDate = orig ? orig.scheduledDueDate : row.scheduledDueDate;
    const delayedDueDate = orig ? orig.delayedDueDate : row.delayedDueDate;
    return {
      ...row,
      scheduledDueDate,
      delayedDueDate,
      effectiveDueDate: delayedDueDate ?? scheduledDueDate,
    };
  });

  return {
    preservedInstallments: preservedBefore,
    recalculatedInstallments: generated,
    previousApr,
    effectiveDate: firstTarget.effectiveDueDate,
  };
}

/**
 * Recalculates unpaid installments after an advance principal prepayment or storno,
 * supporting both `generated` and `custom` schedules and `reduce_term`, `reduce_installment`,
 * and `reduce_next_installments` strategies.
 */
export function recalculateForPrepayment(params: {
  scheduleMode: LoanScheduleMode;
  installments: ScheduleInstallment[];
  prepaymentAmount: number;
  strategy: PrepaymentStrategy;
  startDate: string;
  dueDay: number;
  currentApr: number;
}): {
  paidInstallments: ScheduleInstallment[];
  updatedUnpaidInstallments: ScheduleInstallment[];
  removedInstallmentIds: string[];
  monthsSaved: number;
  interestSaved: number;
  remainingPrincipalBefore: number;
  newRemainingPrincipal: number;
  previousMonthlyPayment: number;
  newMonthlyPayment: number;
  nextDueDateAfter: string | null;
} {
  const sorted = [...params.installments].sort(
    (a, b) => a.installmentNumber - b.installmentNumber
  );
  const paidInstallments = sorted.filter((r) => r.status === "paid");
  const unpaidBefore = sorted.filter((r) => r.status !== "paid");

  if (unpaidBefore.length === 0) {
    throw new Error("Loan is already fully paid");
  }

  const remainingPrincipalBefore = round2(
    unpaidBefore.reduce((sum, r) => sum + r.principalAmount, 0)
  );
  if (params.prepaymentAmount <= 0) {
    throw new Error("Prepayment amount must be greater than 0");
  }
  if (params.prepaymentAmount > remainingPrincipalBefore + 0.01) {
    throw new Error(
      `Prepayment amount (${params.prepaymentAmount.toFixed(2)}) exceeds remaining principal (${remainingPrincipalBefore.toFixed(2)})`
    );
  }

  const appliedPrepay = round2(Math.min(params.prepaymentAmount, remainingPrincipalBefore));
  const newRemainingPrincipal = round2(Math.max(0, remainingPrincipalBefore - appliedPrepay));
  const interestBefore = round2(unpaidBefore.reduce((sum, r) => sum + r.interestAmount, 0));
  const previousMonthlyPayment = unpaidBefore[0].totalAmount;

  if (newRemainingPrincipal <= 0.005) {
    return {
      paidInstallments,
      updatedUnpaidInstallments: [],
      removedInstallmentIds: unpaidBefore.map((r) => r.id).filter(Boolean) as string[],
      monthsSaved: unpaidBefore.length,
      interestSaved: interestBefore,
      remainingPrincipalBefore,
      newRemainingPrincipal: 0,
      previousMonthlyPayment,
      newMonthlyPayment: 0,
      nextDueDateAfter: null,
    };
  }

  let updatedUnpaid: ScheduleInstallment[] = [];

  if (params.strategy === "reduce_next_installments") {
    let toReduce = appliedPrepay;
    const keptRows: ScheduleInstallment[] = [];
    for (const row of unpaidBefore) {
      if (toReduce <= 0.005 || row.principalAmount <= 0.005) {
        keptRows.push({ ...row });
      } else if (row.principalAmount <= toReduce + 0.005) {
        toReduce = round2(Math.max(0, toReduce - row.principalAmount));
      } else {
        const oldP = row.principalAmount;
        const newP = round2(oldP - toReduce);
        const ratio = oldP > 0 ? newP / oldP : 1;
        const newInterest = round2(row.interestAmount * ratio);
        const totalAmount = round2(newP + newInterest + row.feeAmount);
        keptRows.push({
          ...row,
          principalAmount: newP,
          interestAmount: newInterest,
          totalAmount,
        });
        toReduce = 0;
      }
    }
    let running = newRemainingPrincipal;
    updatedUnpaid = keptRows.map((row) => {
      running = round2(Math.max(0, running - row.principalAmount));
      return {
        ...row,
        remainingBalance: running,
      };
    });
  } else if (params.scheduleMode === "generated") {
    const firstUnpaid = unpaidBefore[0];
    const apr = firstUnpaid.aprApplied ?? params.currentApr;
    const existingByNumber = new Map(
      unpaidBefore.map((row) => [
        row.installmentNumber,
        {
          id: row.id,
          delayedDueDate: row.delayedDueDate,
          scheduledDueDate: row.scheduledDueDate,
          notes: row.notes,
        },
      ])
    );

    const currentPmt = Math.max(
      ...unpaidBefore.map((r) => round2(r.principalAmount + r.interestAmount))
    );
    const fixedMonthlyPayment = params.strategy === "reduce_term" ? currentPmt : undefined;

    updatedUnpaid = generateAmortizationSchedule({
      principal: newRemainingPrincipal,
      annualApr: apr,
      termMonths: unpaidBefore.length,
      startDate: params.startDate,
      dueDay: params.dueDay,
      startInstallmentNumber: firstUnpaid.installmentNumber,
      startMonthOffset: firstUnpaid.installmentNumber - 1,
      existingByNumber,
      fixedMonthlyPayment,
    }).map((row, idx) => {
      const orig = unpaidBefore[idx];
      const scheduledDueDate = orig ? orig.scheduledDueDate : row.scheduledDueDate;
      const delayedDueDate = orig ? orig.delayedDueDate : row.delayedDueDate;
      return {
        ...row,
        scheduledDueDate,
        delayedDueDate,
        effectiveDueDate: delayedDueDate ?? scheduledDueDate,
      };
    });
  } else {
    // Custom schedule mode
    if (params.strategy === "reduce_term") {
      const working = unpaidBefore.map((r) => ({ ...r }));
      let toReduce = appliedPrepay;
      while (working.length > 0 && toReduce > 0.005) {
        const tail = working[working.length - 1];
        if (tail.principalAmount <= toReduce + 0.005) {
          toReduce = round2(Math.max(0, toReduce - tail.principalAmount));
          working.pop();
        } else {
          const oldP = tail.principalAmount;
          const newP = round2(oldP - toReduce);
          const ratio = oldP > 0 ? newP / oldP : 1;
          tail.principalAmount = newP;
          tail.interestAmount = round2(tail.interestAmount * ratio);
          tail.totalAmount = round2(tail.principalAmount + tail.interestAmount + tail.feeAmount);
          toReduce = 0;
        }
      }
      let running = newRemainingPrincipal;
      updatedUnpaid = working.map((row) => {
        running = round2(Math.max(0, running - row.principalAmount));
        return {
          ...row,
          remainingBalance: running,
        };
      });
    } else {
      // reduce_installment in custom mode: scale remaining principal & interest proportionally across remaining installments
      const ratio = remainingPrincipalBefore > 0 ? newRemainingPrincipal / remainingPrincipalBefore : 0;
      let allocatedPrincipal = 0;
      let running = newRemainingPrincipal;
      updatedUnpaid = unpaidBefore.map((row, idx) => {
        const isLast = idx === unpaidBefore.length - 1;
        const principalAmount = isLast
          ? round2(Math.max(0, newRemainingPrincipal - allocatedPrincipal))
          : round2(row.principalAmount * ratio);
        allocatedPrincipal = round2(allocatedPrincipal + principalAmount);
        const interestAmount = round2(row.interestAmount * ratio);
        const totalAmount = round2(principalAmount + interestAmount + row.feeAmount);
        running = round2(Math.max(0, running - principalAmount));
        return {
          ...row,
          principalAmount,
          interestAmount,
          totalAmount,
          remainingBalance: running,
        };
      });
    }
  }

  const keptIds = new Set(updatedUnpaid.map((r) => r.id).filter(Boolean));
  const removedInstallmentIds = unpaidBefore
    .map((r) => r.id)
    .filter((id): id is string => Boolean(id) && !keptIds.has(id));

  const interestAfter = round2(updatedUnpaid.reduce((sum, r) => sum + r.interestAmount, 0));
  const monthsSaved = Math.max(0, unpaidBefore.length - updatedUnpaid.length);
  const interestSaved = round2(Math.max(0, interestBefore - interestAfter));
  const newMonthlyPayment = updatedUnpaid[0]?.totalAmount ?? 0;
  const nextDueDateAfter = updatedUnpaid[0]?.effectiveDueDate ?? null;

  return {
    paidInstallments,
    updatedUnpaidInstallments: updatedUnpaid,
    removedInstallmentIds,
    monthsSaved,
    interestSaved,
    remainingPrincipalBefore,
    newRemainingPrincipal,
    previousMonthlyPayment,
    newMonthlyPayment,
    nextDueDateAfter,
  };
}

/** Validates and normalizes user-supplied custom installments, preserving their principal/interest/fee breakdown as-is. */
export function normalizeCustomSchedule(
  rows: CustomInstallmentInput[],
  declaredPrincipal?: number,
  startInstallmentNumber = 1,
  initialRemainingBalance?: number
): {
  installments: ScheduleInstallment[];
  totalPrincipal: number;
} {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("Custom schedule must include at least one installment");
  }

  const totalRowPrincipal = round2(
    rows.reduce((sum, r) => sum + Math.max(0, Number(r.principalAmount) || 0), 0)
  );
  let runningBalance = round2(
    initialRemainingBalance !== undefined
      ? initialRemainingBalance
      : declaredPrincipal && declaredPrincipal > 0
        ? declaredPrincipal
        : totalRowPrincipal
  );

  const installments: ScheduleInstallment[] = rows.map((row, idx) => {
    const scheduledDueDate = String(row.scheduledDueDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDueDate)) {
      throw new Error(`Installment #${idx + 1} has an invalid due date (expected YYYY-MM-DD)`);
    }
    const principalAmount = round2(Math.max(0, Number(row.principalAmount) || 0));
    const interestAmount = round2(Math.max(0, Number(row.interestAmount) || 0));
    const feeAmount = round2(Math.max(0, Number(row.feeAmount) || 0));
    const totalAmount = round2(principalAmount + interestAmount + feeAmount);
    if (totalAmount <= 0) {
      throw new Error(`Installment #${idx + 1} total must be greater than 0`);
    }
    runningBalance = round2(Math.max(0, runningBalance - principalAmount));
    const delayedDueDate =
      row.delayedDueDate && /^\d{4}-\d{2}-\d{2}$/.test(row.delayedDueDate.trim())
        ? row.delayedDueDate.trim()
        : null;
    const effectiveDueDate = delayedDueDate ?? scheduledDueDate;
    const isPaid = row.status === "paid";
    const paidDate = isPaid
      ? row.paidDate && /^\d{4}-\d{2}-\d{2}$/.test(row.paidDate.trim())
        ? row.paidDate.trim()
        : scheduledDueDate
      : null;

    return {
      installmentNumber: row.installmentNumber ?? startInstallmentNumber + idx,
      scheduledDueDate,
      delayedDueDate,
      effectiveDueDate,
      principalAmount,
      interestAmount,
      feeAmount,
      totalAmount,
      remainingBalance: runningBalance,
      aprApplied: round2(Math.max(0, Number(row.aprApplied) || 0)),
      status: isPaid ? "paid" : delayedDueDate ? "delayed" : "scheduled",
      paidDate,
      transactionId: null,
      notes: (row.notes ?? "").trim(),
    };
  });

  return {
    installments,
    totalPrincipal: totalRowPrincipal,
  };
}

export type MergeInstallmentAction =
  | "kept_paid"
  | "kept_unpaid"
  | "updated"
  | "added"
  | "removed";

export interface MergedInstallmentItem {
  action: MergeInstallmentAction;
  installment: ScheduleInstallment;
  previousInstallment?: ScheduleInstallment | null;
  isPast?: boolean;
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

export interface MergeLoanScheduleParams {
  existingInstallments: ScheduleInstallment[];
  incomingInstallments: CustomInstallmentInput[];
  totalPrepaidPrincipal?: number;
  trackPaymentsFrom?: string | null;
  referenceDate?: string;
  markUnrecordedPastAsPaid?: boolean;
}

export interface MergeLoanScheduleResult {
  mergedInstallments: ScheduleInstallment[];
  items: MergedInstallmentItem[];
  removedInstallmentIds: string[];
  summary: LoanScheduleMergeSummary;
}

function validIsoDateOrNull(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

/**
 * Merges an incoming month-by-month installment breakdown into an existing loan's installments.
 * - Existing `paid` installments are always locked and preserved untouched.
 * - Existing unpaid installments strictly earlier than the incoming schedule's start month are preserved untouched (supports refinance updates).
 * - Matching unpaid installments from the incoming start month onward are updated (preserving valid delayed due dates).
 * - Unmatched incoming installments are added (defaulting unrecorded past months to history-only paid with `transactionId: null`).
 * - Unmatched existing unpaid installments from the incoming start month onward are marked for removal.
 */
export function mergeLoanSchedule(params: MergeLoanScheduleParams): MergeLoanScheduleResult {
  if (!Array.isArray(params.incomingInstallments) || params.incomingInstallments.length === 0) {
    throw new Error("Incoming schedule must include at least one installment");
  }

  const refDate =
    validIsoDateOrNull(params.referenceDate) ?? new Date().toISOString().slice(0, 10);
  const trackPaymentsFrom = validIsoDateOrNull(params.trackPaymentsFrom);
  const markUnrecordedPastAsPaid = params.markUnrecordedPastAsPaid ?? true;

  type NormalizedIncoming = {
    scheduledDueDate: string;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    aprApplied?: number;
    status?: InstallmentStatus;
    paidDate: string | null;
    notes?: string;
  };

  const dedupedByDate = new Map<string, NormalizedIncoming>();
  params.incomingInstallments.forEach((row, idx) => {
    const scheduledDueDate = String(row.scheduledDueDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDueDate)) {
      throw new Error(`Incoming installment #${idx + 1} has an invalid due date (expected YYYY-MM-DD)`);
    }
    const principalAmount = round2(Math.max(0, Number(row.principalAmount) || 0));
    const interestAmount = round2(Math.max(0, Number(row.interestAmount) || 0));
    const feeAmount = round2(Math.max(0, Number(row.feeAmount) || 0));
    const totalAmount = round2(principalAmount + interestAmount + feeAmount);
    if (totalAmount <= 0 && row.status !== "paid") {
      throw new Error(`Incoming installment #${idx + 1} total must be greater than 0`);
    }
    const paidDate = validIsoDateOrNull(row.paidDate);
    dedupedByDate.set(scheduledDueDate, {
      scheduledDueDate,
      principalAmount,
      interestAmount,
      feeAmount,
      totalAmount,
      aprApplied:
        row.aprApplied !== undefined ? round2(Math.max(0, Number(row.aprApplied) || 0)) : undefined,
      status: row.status,
      paidDate,
      notes: row.notes !== undefined ? String(row.notes).trim() : undefined,
    });
  });

  const incoming = [...dedupedByDate.values()].sort((a, b) =>
    a.scheduledDueDate.localeCompare(b.scheduledDueDate)
  );
  const firstIncomingMonth = incoming[0].scheduledDueDate.slice(0, 7);

  const existingSorted = [...params.existingInstallments].sort(
    (a, b) =>
      a.scheduledDueDate.localeCompare(b.scheduledDueDate) ||
      a.installmentNumber - b.installmentNumber
  );

  const existingPaid = existingSorted.filter((r) => r.status === "paid");
  const existingUnpaidBefore = existingSorted.filter(
    (r) => r.status !== "paid" && r.scheduledDueDate.slice(0, 7) < firstIncomingMonth
  );
  const existingUnpaidInRange = existingSorted.filter(
    (r) => r.status !== "paid" && r.scheduledDueDate.slice(0, 7) >= firstIncomingMonth
  );

  interface PoolEntry {
    row: ScheduleInstallment;
    used: boolean;
  }

  const buildPool = (rows: ScheduleInstallment[]) => {
    const byDate = new Map<string, PoolEntry[]>();
    const byMonth = new Map<string, PoolEntry[]>();
    const entries: PoolEntry[] = rows.map((row) => ({ row, used: false }));
    for (const entry of entries) {
      const dateKey = entry.row.scheduledDueDate;
      const monthKey = dateKey.slice(0, 7);
      const dateList = byDate.get(dateKey);
      if (dateList) dateList.push(entry);
      else byDate.set(dateKey, [entry]);
      const monthList = byMonth.get(monthKey);
      if (monthList) monthList.push(entry);
      else byMonth.set(monthKey, [entry]);
    }
    return { entries, byDate, byMonth };
  };

  const consumeMatch = (
    pool: ReturnType<typeof buildPool>,
    dueDate: string
  ): ScheduleInstallment | null => {
    const exactList = pool.byDate.get(dueDate);
    if (exactList) {
      for (const entry of exactList) {
        if (!entry.used) {
          entry.used = true;
          return entry.row;
        }
      }
    }
    const monthList = pool.byMonth.get(dueDate.slice(0, 7));
    if (monthList) {
      for (const entry of monthList) {
        if (!entry.used) {
          entry.used = true;
          return entry.row;
        }
      }
    }
    return null;
  };

  const paidPool = buildPool(existingPaid);
  const unpaidPool = buildPool(existingUnpaidInRange);

  const survivingItems: MergedInstallmentItem[] = [];
  for (const row of existingPaid) {
    survivingItems.push({
      action: "kept_paid",
      installment: { ...row },
      previousInstallment: row,
    });
  }
  for (const row of existingUnpaidBefore) {
    survivingItems.push({
      action: "kept_unpaid",
      installment: { ...row },
      previousInstallment: row,
    });
  }

  let skippedPaidMatchesCount = 0;
  let updatedCount = 0;
  let addedCount = 0;
  let addedPastPaidCount = 0;
  let addedScheduledCount = 0;

  for (const inc of incoming) {
    const paidMatch = consumeMatch(paidPool, inc.scheduledDueDate);
    if (paidMatch) {
      skippedPaidMatchesCount++;
      continue;
    }

    const unpaidMatch = consumeMatch(unpaidPool, inc.scheduledDueDate);
    if (unpaidMatch) {
      updatedCount++;
      if (inc.status === "paid") {
        const paidDate = inc.paidDate ?? inc.scheduledDueDate;
        survivingItems.push({
          action: "updated",
          previousInstallment: unpaidMatch,
          installment: {
            id: unpaidMatch.id,
            installmentNumber: unpaidMatch.installmentNumber,
            scheduledDueDate: inc.scheduledDueDate,
            delayedDueDate: null,
            effectiveDueDate: inc.scheduledDueDate,
            principalAmount: inc.principalAmount,
            interestAmount: inc.interestAmount,
            feeAmount: inc.feeAmount,
            totalAmount: inc.totalAmount,
            remainingBalance: 0,
            aprApplied: inc.aprApplied ?? unpaidMatch.aprApplied,
            status: "paid",
            paidDate,
            transactionId: null,
            notes: inc.notes !== undefined ? inc.notes : unpaidMatch.notes,
          },
        });
      } else {
        const keptDelay =
          unpaidMatch.delayedDueDate && unpaidMatch.delayedDueDate >= inc.scheduledDueDate
            ? unpaidMatch.delayedDueDate
            : null;
        const effectiveDueDate = keptDelay ?? inc.scheduledDueDate;
        survivingItems.push({
          action: "updated",
          previousInstallment: unpaidMatch,
          installment: {
            id: unpaidMatch.id,
            installmentNumber: unpaidMatch.installmentNumber,
            scheduledDueDate: inc.scheduledDueDate,
            delayedDueDate: keptDelay,
            effectiveDueDate,
            principalAmount: inc.principalAmount,
            interestAmount: inc.interestAmount,
            feeAmount: inc.feeAmount,
            totalAmount: inc.totalAmount,
            remainingBalance: 0,
            aprApplied: inc.aprApplied ?? unpaidMatch.aprApplied,
            status: keptDelay ? "delayed" : "scheduled",
            paidDate: null,
            transactionId: null,
            notes: inc.notes !== undefined ? inc.notes : unpaidMatch.notes,
          },
        });
      }
      continue;
    }

    const isPast =
      inc.scheduledDueDate < refDate ||
      Boolean(trackPaymentsFrom && inc.scheduledDueDate < trackPaymentsFrom);
    const shouldBePaid = inc.status === "paid" || (markUnrecordedPastAsPaid && isPast);
    const paidDate = shouldBePaid ? (inc.paidDate ?? inc.scheduledDueDate) : null;

    addedCount++;
    if (shouldBePaid) addedPastPaidCount++;
    else addedScheduledCount++;

    survivingItems.push({
      action: "added",
      isPast,
      installment: {
        installmentNumber: 0,
        scheduledDueDate: inc.scheduledDueDate,
        delayedDueDate: null,
        effectiveDueDate: inc.scheduledDueDate,
        principalAmount: inc.principalAmount,
        interestAmount: inc.interestAmount,
        feeAmount: inc.feeAmount,
        totalAmount: inc.totalAmount,
        remainingBalance: 0,
        aprApplied: inc.aprApplied ?? 0,
        status: shouldBePaid ? "paid" : "scheduled",
        paidDate,
        transactionId: null,
        notes: inc.notes ?? "",
      },
    });
  }

  const removedItems: MergedInstallmentItem[] = [];
  const removedInstallmentIds: string[] = [];
  for (const entry of unpaidPool.entries) {
    if (!entry.used) {
      removedItems.push({
        action: "removed",
        installment: { ...entry.row },
        previousInstallment: entry.row,
      });
      if (entry.row.id) {
        removedInstallmentIds.push(entry.row.id);
      }
    }
  }

  survivingItems.sort(
    (a, b) =>
      a.installment.scheduledDueDate.localeCompare(b.installment.scheduledDueDate) ||
      a.installment.effectiveDueDate.localeCompare(b.installment.effectiveDueDate) ||
      a.installment.installmentNumber - b.installment.installmentNumber ||
      (a.installment.id ?? "").localeCompare(b.installment.id ?? "")
  );

  for (let i = 0; i < survivingItems.length; i++) {
    survivingItems[i].installment.installmentNumber = i + 1;
  }

  let runningBalance = 0;
  for (let i = survivingItems.length - 1; i >= 0; i--) {
    survivingItems[i].installment.remainingBalance = round2(runningBalance);
    runningBalance = round2(runningBalance + survivingItems[i].installment.principalAmount);
  }

  const mergedInstallments = survivingItems.map((item) => item.installment);

  const allItems = [...survivingItems, ...removedItems].sort(
    (a, b) =>
      a.installment.scheduledDueDate.localeCompare(b.installment.scheduledDueDate) ||
      a.installment.effectiveDueDate.localeCompare(b.installment.effectiveDueDate) ||
      a.installment.installmentNumber - b.installment.installmentNumber
  );

  const remainingPrincipalBefore = round2(
    existingSorted
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + r.principalAmount, 0)
  );
  const remainingPrincipalAfter = round2(
    mergedInstallments
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + r.principalAmount, 0)
  );
  const remainingInterestBefore = round2(
    existingSorted
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + r.interestAmount, 0)
  );
  const remainingInterestAfter = round2(
    mergedInstallments
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + r.interestAmount, 0)
  );
  const newPrincipal = round2(
    mergedInstallments.reduce((sum, r) => sum + r.principalAmount, 0) +
      Math.max(0, Number(params.totalPrepaidPrincipal) || 0)
  );

  return {
    mergedInstallments,
    items: allItems,
    removedInstallmentIds,
    summary: {
      keptPaidCount: existingPaid.length,
      skippedPaidMatchesCount,
      keptEarlierUnpaidCount: existingUnpaidBefore.length,
      updatedCount,
      addedCount,
      addedPastPaidCount,
      addedScheduledCount,
      removedCount: removedItems.length,
      totalInstallmentsBefore: existingSorted.length,
      totalInstallmentsAfter: mergedInstallments.length,
      remainingPrincipalBefore,
      remainingPrincipalAfter,
      remainingInterestBefore,
      remainingInterestAfter,
      newPrincipal,
      earliestStartDate: mergedInstallments[0]?.scheduledDueDate ?? null,
    },
  };
}
