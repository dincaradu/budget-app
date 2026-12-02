import { round2 } from "./currency";

export type LoanType = "mortgage" | "personal" | "auto" | "shopping" | "other";
export type LoanScheduleMode = "generated" | "custom";
export type PrepaymentStrategy = "reduce_term" | "reduce_installment";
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
 * Recalculates unpaid installments after an advance principal prepayment,
 * supporting both `generated` and `custom` schedules and both `reduce_term` and `reduce_installment`.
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
    };
  }

  let updatedUnpaid: ScheduleInstallment[] = [];

  if (params.scheduleMode === "generated") {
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

    const currentPmt = round2(firstUnpaid.principalAmount + firstUnpaid.interestAmount);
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
