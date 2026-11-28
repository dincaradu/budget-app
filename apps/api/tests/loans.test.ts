import { describe, expect, test } from "bun:test";
import {
  calculateMonthlyPayment,
  computeDueDate,
  generateAmortizationSchedule,
  normalizeCustomSchedule,
  recalculateForAprChange,
  recalculateForPrepayment,
} from "../src/services/loans";

describe("Loan amortization & prepayment helpers", () => {
  test("clamps due dates to shorter months and advances initial month when start day > due day", () => {
    expect(computeDueDate("2026-01-05", 0, 31)).toBe("2026-01-31");
    expect(computeDueDate("2026-01-05", 1, 31)).toBe("2026-02-28");
    expect(computeDueDate("2028-01-05", 1, 31)).toBe("2028-02-29"); // leap year
    expect(computeDueDate("2026-01-20", 0, 15)).toBe("2026-02-15");
    expect(computeDueDate("2026-01-20", 1, 15)).toBe("2026-03-15");
  });

  test("generates zero-APR and interest-bearing schedules ending at 0 remaining balance", () => {
    expect(calculateMonthlyPayment(1200, 0, 12)).toBe(100);
    const zeroApr = generateAmortizationSchedule({
      principal: 1000,
      annualApr: 0,
      termMonths: 3,
      startDate: "2026-01-01",
      dueDay: 10,
    });
    expect(zeroApr.length).toBe(3);
    expect(zeroApr[2].remainingBalance).toBe(0);
    const sumPrincipal = zeroApr.reduce((s, r) => s + r.principalAmount, 0);
    expect(Math.round(sumPrincipal * 100) / 100).toBe(1000);

    const mortgage = generateAmortizationSchedule({
      principal: 100000,
      annualApr: 6,
      termMonths: 24,
      startDate: "2026-01-01",
      dueDay: 15,
    });
    expect(mortgage.length).toBe(24);
    expect(mortgage[0].interestAmount).toBe(500);
    expect(mortgage[23].remainingBalance).toBe(0);
    const totalPrincipal = mortgage.reduce((s, r) => s + r.principalAmount, 0);
    expect(Math.round(totalPrincipal * 100) / 100).toBe(100000);
  });

  test("recalculates APR mid-loan while preserving paid and earlier installments", () => {
    const initial = generateAmortizationSchedule({
      principal: 12000,
      annualApr: 6,
      termMonths: 12,
      startDate: "2026-01-01",
      dueDay: 15,
    }).map((row, idx) =>
      idx < 2 ? { ...row, id: `li_${idx + 1}`, status: "paid" as const } : { ...row, id: `li_${idx + 1}` }
    );

    const res = recalculateForAprChange({
      installments: initial,
      loanPrincipal: 12000,
      startDate: "2026-01-01",
      dueDay: 15,
      effectiveFromInstallment: 3,
      newApr: 9,
    });

    expect(res.preservedInstallments.length).toBe(2);
    expect(res.recalculatedInstallments.length).toBe(10);
    expect(res.previousApr).toBe(6);
    expect(res.recalculatedInstallments[0].aprApplied).toBe(9);
    expect(res.recalculatedInstallments[9].remainingBalance).toBe(0);
  });

  test("recalculates prepayment with reduce_term and reduce_installment strategies", () => {
    const base = generateAmortizationSchedule({
      principal: 12000,
      annualApr: 6,
      termMonths: 12,
      startDate: "2026-01-01",
      dueDay: 15,
    }).map((row, idx) => ({ ...row, id: `li_${idx + 1}` }));

    const reduceTerm = recalculateForPrepayment({
      scheduleMode: "generated",
      installments: base,
      prepaymentAmount: 4000,
      strategy: "reduce_term",
      startDate: "2026-01-01",
      dueDay: 15,
      currentApr: 6,
    });
    expect(reduceTerm.newRemainingPrincipal).toBe(8000);
    expect(reduceTerm.monthsSaved).toBeGreaterThan(0);
    expect(reduceTerm.interestSaved).toBeGreaterThan(0);
    expect(
      reduceTerm.updatedUnpaidInstallments[reduceTerm.updatedUnpaidInstallments.length - 1]
        .remainingBalance
    ).toBe(0);

    const reduceInstallment = recalculateForPrepayment({
      scheduleMode: "generated",
      installments: base,
      prepaymentAmount: 4000,
      strategy: "reduce_installment",
      startDate: "2026-01-01",
      dueDay: 15,
      currentApr: 6,
    });
    expect(reduceInstallment.monthsSaved).toBe(0);
    expect(reduceInstallment.updatedUnpaidInstallments.length).toBe(12);
    expect(reduceInstallment.newMonthlyPayment).toBeLessThan(
      reduceInstallment.previousMonthlyPayment
    );
    expect(reduceInstallment.interestSaved).toBeGreaterThan(0);
  });

  test("normalizes custom shopping loan schedules preserving exact breakdown and fees", () => {
    const custom = normalizeCustomSchedule(
      [
        { scheduledDueDate: "2026-12-10", principalAmount: 500, interestAmount: 25, feeAmount: 15 },
        { scheduledDueDate: "2027-01-10", principalAmount: 500, interestAmount: 20, feeAmount: 15 },
      ],
      1000
    );
    expect(custom.totalPrincipal).toBe(1000);
    expect(custom.installments[0].totalAmount).toBe(540);
    expect(custom.installments[0].remainingBalance).toBe(500);
    expect(custom.installments[1].totalAmount).toBe(535);
    expect(custom.installments[1].remainingBalance).toBe(0);
  });
});
