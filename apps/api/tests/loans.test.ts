import { describe, expect, test } from "bun:test";
import {
  calculateMonthlyPayment,
  computeDueDate,
  generateAmortizationSchedule,
  mergeLoanSchedule,
  normalizeCustomSchedule,
  recalculateForAprChange,
  recalculateForPrepayment,
  type ScheduleInstallment,
} from "../src/services/loans";
import { parseLoanScheduleHeuristic } from "../src/services/loanScheduleParser";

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

  test("normalizes custom schedule with pre-marked paid installments and paidDate", () => {
    const custom = normalizeCustomSchedule(
      [
        {
          scheduledDueDate: "2026-10-12",
          principalAmount: 40,
          interestAmount: 0,
          feeAmount: 5.2,
          status: "paid",
          paidDate: "2026-10-12",
        },
        {
          scheduledDueDate: "2026-11-11",
          principalAmount: 38,
          interestAmount: 8.5,
          feeAmount: 0,
          status: "paid",
        },
        {
          scheduledDueDate: "2026-12-12",
          principalAmount: 34,
          interestAmount: 0,
          feeAmount: 0,
          status: "scheduled",
        },
      ],
      112
    );
    expect(custom.installments[0].status).toBe("paid");
    expect(custom.installments[0].paidDate).toBe("2026-10-12");
    expect(custom.installments[1].status).toBe("paid");
    expect(custom.installments[1].paidDate).toBe("2026-11-11");
    expect(custom.installments[2].status).toBe("scheduled");
    expect(custom.installments[2].paidDate).toBeNull();
    expect(custom.installments[2].remainingBalance).toBe(0);
  });

  test("recalculates reduce_next_installments for 0% shopping loan (partial, multi-row, and full payoff)", () => {
    const base = generateAmortizationSchedule({
      principal: 1200,
      annualApr: 0,
      termMonths: 4,
      startDate: "2026-10-01",
      dueDay: 15,
    }).map((row, idx) => ({ ...row, id: `li_${idx + 1}` }));

    // Partial reduction of installment #1 (100 out of 300)
    const partialHead = recalculateForPrepayment({
      scheduleMode: "generated",
      installments: base,
      prepaymentAmount: 100,
      strategy: "reduce_next_installments",
      startDate: "2026-10-01",
      dueDay: 15,
      currentApr: 0,
    });
    expect(partialHead.newRemainingPrincipal).toBe(1100);
    expect(partialHead.monthsSaved).toBe(0);
    expect(partialHead.removedInstallmentIds).toEqual([]);
    expect(partialHead.updatedUnpaidInstallments.length).toBe(4);
    expect(partialHead.updatedUnpaidInstallments[0].principalAmount).toBe(200);
    expect(partialHead.updatedUnpaidInstallments[0].remainingBalance).toBe(900);
    expect(partialHead.updatedUnpaidInstallments[1].principalAmount).toBe(300);
    expect(partialHead.nextDueDateAfter).toBe("2026-10-15");

    // Covers installment #1 (300) + half of #2 (150) => 450 total
    const multiHead = recalculateForPrepayment({
      scheduleMode: "generated",
      installments: base,
      prepaymentAmount: 450,
      strategy: "reduce_next_installments",
      startDate: "2026-10-01",
      dueDay: 15,
      currentApr: 0,
    });
    expect(multiHead.newRemainingPrincipal).toBe(750);
    expect(multiHead.monthsSaved).toBe(1);
    expect(multiHead.removedInstallmentIds).toEqual(["li_1"]);
    expect(multiHead.updatedUnpaidInstallments.length).toBe(2 + 1); // #2 (150), #3 (300), #4 (300)
    expect(multiHead.updatedUnpaidInstallments[0].installmentNumber).toBe(2);
    expect(multiHead.updatedUnpaidInstallments[0].principalAmount).toBe(150);
    expect(multiHead.updatedUnpaidInstallments[0].remainingBalance).toBe(600);
    expect(multiHead.updatedUnpaidInstallments[2].remainingBalance).toBe(0);
    expect(multiHead.nextDueDateAfter).toBe("2026-11-15");

    // Subsequent reduce_term on the shrunk head should still use full regular payment (300), not 150
    const followUpTerm = recalculateForPrepayment({
      scheduleMode: "generated",
      installments: multiHead.updatedUnpaidInstallments,
      prepaymentAmount: 300,
      strategy: "reduce_term",
      startDate: "2026-10-01",
      dueDay: 15,
      currentApr: 0,
    });
    expect(followUpTerm.newRemainingPrincipal).toBe(450);
    expect(followUpTerm.updatedUnpaidInstallments.length).toBe(2);
    expect(followUpTerm.updatedUnpaidInstallments[0].principalAmount).toBe(300);
    expect(followUpTerm.updatedUnpaidInstallments[1].principalAmount).toBe(150);

    // Full payoff
    const full = recalculateForPrepayment({
      scheduleMode: "generated",
      installments: base,
      prepaymentAmount: 1200,
      strategy: "reduce_next_installments",
      startDate: "2026-10-01",
      dueDay: 15,
      currentApr: 0,
    });
    expect(full.newRemainingPrincipal).toBe(0);
    expect(full.updatedUnpaidInstallments).toEqual([]);
    expect(full.removedInstallmentIds.length).toBe(4);
    expect(full.nextDueDateAfter).toBeNull();
  });

  test("recalculates reduce_next_installments on custom schedule with interest and fees", () => {
    const custom = normalizeCustomSchedule(
      [
        { scheduledDueDate: "2026-11-20", principalAmount: 400, interestAmount: 20, feeAmount: 10 },
        { scheduledDueDate: "2026-12-20", principalAmount: 400, interestAmount: 15, feeAmount: 10 },
        { scheduledDueDate: "2027-01-20", principalAmount: 400, interestAmount: 10, feeAmount: 10 },
      ],
      1200
    ).installments.map((row, idx) => ({ ...row, id: `ci_${idx + 1}` }));

    // Storno 600: clears row 1 (400) + half of row 2 (200)
    const res = recalculateForPrepayment({
      scheduleMode: "custom",
      installments: custom,
      prepaymentAmount: 600,
      strategy: "reduce_next_installments",
      startDate: "2026-11-01",
      dueDay: 20,
      currentApr: 0,
    });
    expect(res.newRemainingPrincipal).toBe(600);
    expect(res.removedInstallmentIds).toEqual(["ci_1"]);
    expect(res.updatedUnpaidInstallments.length).toBe(2);
    expect(res.updatedUnpaidInstallments[0].principalAmount).toBe(200);
    expect(res.updatedUnpaidInstallments[0].interestAmount).toBe(7.5);
    expect(res.updatedUnpaidInstallments[0].feeAmount).toBe(10);
    expect(res.updatedUnpaidInstallments[0].totalAmount).toBe(217.5);
    expect(res.updatedUnpaidInstallments[0].remainingBalance).toBe(400);
    expect(res.updatedUnpaidInstallments[1].principalAmount).toBe(400);
    expect(res.updatedUnpaidInstallments[1].remainingBalance).toBe(0);
    expect(res.interestSaved).toBe(27.5); // 20 from ci_1 + 7.5 from ci_2
  });
});

describe("Loan schedule parser heuristics", () => {
  test("parses clear Romanian schedule with superscript cents, paid rows, and partial payment", () => {
    const sample1 = `Detalii plan de rate
Rata 1
Plătit la 12 Oct
4520 lei
Valoare principal4000 lei
Comision de acordare credit520 lei
Dobândă000 lei
Total rămas de plată
Achitat
Rata 2
Plătit la 11 Nov
4650 lei
Valoare principal3800 lei
Comision de acordare credit000 lei
Dobândă850 lei
Total rămas de plată
Achitat
Rata 3Plătit parțial
Achitat: 12,50 lei
3400 lei
Valoare principal3880 lei
Comision de acordare credit000 lei
Dobândă770 lei
Total rămas de plată3400 lei
Rata 4
4650 lei
Valoare principal3960 lei
Comision de acordare credit000 lei
Dobândă690 lei
Total rămas de plată4650 lei
Rata 5
4650 lei
Valoare principal4040 lei
Comision de acordare credit000 lei
Dobândă610 lei
Total rămas de plată4650 lei
Rata 6
4650 lei
Valoare principal4120 lei
Comision de acordare credit000 lei
Dobândă530 lei
Total rămas de plată4650 lei
Rata 7
4650 lei
Valoare principal4200 lei
Comision de acordare credit000 lei
Dobândă450 lei
Total rămas de plată4650 lei
Rata 8
4650 lei
Valoare principal4280 lei
Comision de acordare credit000 lei
Dobândă370 lei
Total rămas de plată4650 lei
Rata 9
4650 lei
Valoare principal4360 lei
Comision de acordare credit000 lei
Dobândă290 lei
Total rămas de plată4650 lei
Rata 10
4650 lei
Valoare principal4440 lei
Comision de acordare credit000 lei
Dobândă210 lei
Total rămas de plată4650 lei
Rata 11
4650 lei
Valoare principal4520 lei
Comision de acordare credit000 lei
Dobândă130 lei
Total rămas de plată4650 lei
Rata 12
4650 lei
Valoare principal4575 lei
Comision de acordare credit000 lei
Dobândă075 lei
Total rămas de plată4650 lei`;

    const parsed = parseLoanScheduleHeuristic(sample1, { referenceDate: "2026-11-29" });
    expect(parsed.currency).toBe("RON");
    expect(parsed.hasEstimatedRows).toBe(false);
    expect(parsed.installments.length).toBe(12);

    // Rata 1: paid 12 Oct
    expect(parsed.installments[0].status).toBe("paid");
    expect(parsed.installments[0].scheduledDueDate).toBe("2026-10-12");
    expect(parsed.installments[0].principalAmount).toBe(40);
    expect(parsed.installments[0].feeAmount).toBe(5.2);
    expect(parsed.installments[0].interestAmount).toBe(0);
    expect(parsed.installments[0].totalAmount).toBe(45.2);

    // Rata 2: paid 11 Nov
    expect(parsed.installments[1].status).toBe("paid");
    expect(parsed.installments[1].scheduledDueDate).toBe("2026-11-11");
    expect(parsed.installments[1].principalAmount).toBe(38);
    expect(parsed.installments[1].interestAmount).toBe(8.5);

    // Rata 3: partially paid 12.50 -> remaining 34.00
    expect(parsed.installments[2].status).toBe("scheduled");
    expect(parsed.installments[2].totalAmount).toBe(34);
    expect(parsed.installments[2].principalAmount).toBe(34);
    expect(parsed.installments[2].interestAmount).toBe(0);
    expect(parsed.installments[2].notes).toContain("12.50");

    // Rata 12: 45.75 principal + 0.75 interest = 46.50
    expect(parsed.installments[11].status).toBe("scheduled");
    expect(parsed.installments[11].principalAmount).toBe(45.75);
    expect(parsed.installments[11].interestAmount).toBe(0.75);
    expect(parsed.installments[11].totalAmount).toBe(46.5);
    expect(parsed.principal).toBe(496.95);
  });

  test("detects collapsed lump-sum remaining balance and estimates remaining monthly installments", () => {
    const sample2 = `Detalii plan de rate
Rata 1
Plătit la 15 Iun
3300 lei
Valoare principal3000 lei
Comision de acordare credit300 lei
Dobândă000 lei
Total rămas de plată
Achitat
Rata 2
Plătit la 15 Iul
3300 lei
Valoare principal2700 lei
Comision de acordare credit000 lei
Dobândă600 lei
Total rămas de plată
Achitat
Rata 3
Plătit la 16 Aug
3300 lei
Valoare principal2750 lei
Comision de acordare credit000 lei
Dobândă550 lei
Total rămas de plată
Achitat
Rata 4
Plătit la 15 Sept
1700 lei
Valoare principal1200 lei
Comision de acordare credit000 lei
Dobândă500 lei
Total rămas de plată
Achitat
Rata 5
Plătit la 14 Oct
1720 lei
Valoare principal1200 lei
Comision de acordare credit000 lei
Dobândă520 lei
Total rămas de plată
Achitat
Rata 6
Plătit la 15 Nov
1690 lei
Valoare principal1200 lei
Comision de acordare credit000 lei
Dobândă490 lei
Total rămas de plată
Achitat
Rata 7
24600 lei
Valoare principal24000 lei
Comision de acordare credit000 lei
Dobândă600 lei
Total rămas de plată24600 lei`;

    const parsed = parseLoanScheduleHeuristic(sample2, { referenceDate: "2026-11-29" });
    expect(parsed.hasEstimatedRows).toBe(true);
    expect(parsed.installments.length).toBe(12);
    expect(parsed.installments.slice(0, 6).every((r) => r.status === "paid" && !r.isEstimated)).toBe(
      true
    );
    expect(
      parsed.installments.slice(6).every((r) => r.status === "scheduled" && r.isEstimated)
    ).toBe(true);

    // Total principal conserved: 30.00 + 27.00 + 27.50 + 12.00*3 + 240.00 = 360.50
    expect(parsed.principal).toBe(360.5);
    expect(parsed.installments[6].interestAmount).toBe(6);
    expect(parsed.installments[6].scheduledDueDate).toBe("2026-12-15");
    expect(parsed.installments[11].scheduledDueDate).toBe("2027-05-15");

    // Explicit expectedInstallments override (e.g., 10 total installments)
    const customTerm = parseLoanScheduleHeuristic(sample2, {
      referenceDate: "2026-11-29",
      expectedInstallments: 10,
    });
    expect(customTerm.installments.length).toBe(10);
    expect(customTerm.principal).toBe(360.5);
    expect(customTerm.installments.slice(6).every((r) => r.isEstimated)).toBe(true);
  });

  test("parses standard CSV schedules without dividing normal integer amounts by 100", () => {
    const csv = `Due Date,Principal,Interest,Fee,Status
2026-10-15,1500,120,10,paid
2026-11-15,1550,110,10,scheduled
2026-12-15,1600,100,10,scheduled`;

    const parsed = parseLoanScheduleHeuristic(csv, {
      filename: "car_loan.csv",
      referenceDate: "2026-11-01",
    });
    expect(parsed.installments.length).toBe(3);
    expect(parsed.hasEstimatedRows).toBe(false);
    expect(parsed.principal).toBe(4650);
    expect(parsed.installments[0].status).toBe("paid");
    expect(parsed.installments[0].principalAmount).toBe(1500);
    expect(parsed.installments[0].interestAmount).toBe(120);
    expect(parsed.installments[0].feeAmount).toBe(10);
    expect(parsed.installments[1].status).toBe("scheduled");
    expect(parsed.installments[2].totalAmount).toBe(1710);
  });

  test("deduplicates overlapping installment blocks when multiple parts are merged", () => {
    const combined = `Rata 1
Plătit la 12 Oct
4520 lei
Valoare principal4000 lei
Comision de acordare credit520 lei
Dobândă000 lei
Achitat
Rata 2
Plătit la 11 Nov
4650 lei
Valoare principal3800 lei
Comision de acordare credit000 lei
Dobândă850 lei
Achitat

Rata 2
Plătit la 11 Nov
4650 lei
Valoare principal3800 lei
Comision de acordare credit000 lei
Dobândă850 lei
Achitat
Rata 3
4650 lei
Valoare principal3960 lei
Comision de acordare credit000 lei
Dobândă690 lei`;

    const parsed = parseLoanScheduleHeuristic(combined, { referenceDate: "2026-11-29" });
    expect(parsed.installments.length).toBe(3);
    expect(parsed.installments.map((r) => r.installmentNumber)).toEqual([1, 2, 3]);
    expect(parsed.principal).toBe(117.6);
  });

  test("parses space-aligned tabular PDF text cleanly", () => {
    const pdfText = `Banca Transilvania - Grafic de rambursare
Nr   Data scadenta   Principal   Dobanda   Comision   Total
1    2026-01-15      1000.00     500.00    10.00      1510.00
2    2026-02-15      1010.00     490.00    10.00      1510.00
3    2026-03-15      1020.00     480.00    10.00      1510.00`;

    const parsed = parseLoanScheduleHeuristic(pdfText, { referenceDate: "2026-02-01" });
    expect(parsed.installments.length).toBe(3);
    expect(parsed.installments[0]).toMatchObject({
      scheduledDueDate: "2026-01-15",
      principalAmount: 1000,
      interestAmount: 500,
      feeAmount: 10,
      totalAmount: 1510,
    });
    expect(parsed.installments[2].principalAmount).toBe(1020);
  });
});

describe("mergeLoanSchedule helper", () => {
  const makeExisting = (
    id: string,
    num: number,
    date: string,
    principal: number,
    interest: number,
    status: "scheduled" | "delayed" | "paid" = "scheduled",
    opts?: {
      delayedDueDate?: string | null;
      paidDate?: string | null;
      transactionId?: string | null;
    }
  ): ScheduleInstallment => ({
    id,
    installmentNumber: num,
    scheduledDueDate: date,
    delayedDueDate: opts?.delayedDueDate ?? null,
    effectiveDueDate: opts?.delayedDueDate ?? date,
    principalAmount: principal,
    interestAmount: interest,
    feeAmount: 0,
    totalAmount: principal + interest,
    remainingBalance: 0,
    aprApplied: 5.5,
    status,
    paidDate: opts?.paidDate ?? (status === "paid" ? date : null),
    transactionId: opts?.transactionId ?? null,
    notes: status === "paid" ? "Settled via card" : "",
  });

  test("backfills historical & future installments while keeping paid rows completely untouched", () => {
    const existing: ScheduleInstallment[] = [
      makeExisting("li_paid_mar", 1, "2026-03-15", 999, 111, "paid", {
        paidDate: "2026-03-16",
        transactionId: "tx_settled_1",
      }),
      makeExisting("li_unpaid_apr", 2, "2026-04-15", 1000, 400, "scheduled"),
    ];

    const res = mergeLoanSchedule({
      existingInstallments: existing,
      referenceDate: "2026-05-01",
      markUnrecordedPastAsPaid: true,
      incomingInstallments: [
        { scheduledDueDate: "2026-01-15", principalAmount: 950, interestAmount: 450, feeAmount: 0 },
        { scheduledDueDate: "2026-02-15", principalAmount: 960, interestAmount: 440, feeAmount: 0 },
        { scheduledDueDate: "2026-03-15", principalAmount: 970, interestAmount: 430, feeAmount: 0 },
        { scheduledDueDate: "2026-04-15", principalAmount: 980, interestAmount: 420, feeAmount: 5 },
        { scheduledDueDate: "2026-05-15", principalAmount: 990, interestAmount: 410, feeAmount: 5 },
        { scheduledDueDate: "2026-06-15", principalAmount: 1000, interestAmount: 400, feeAmount: 5 },
      ],
    });

    expect(res.summary.keptPaidCount).toBe(1);
    expect(res.summary.skippedPaidMatchesCount).toBe(1);
    expect(res.summary.updatedCount).toBe(1);
    expect(res.summary.addedCount).toBe(4);
    expect(res.summary.addedPastPaidCount).toBe(2);
    expect(res.summary.addedScheduledCount).toBe(2);
    expect(res.summary.removedCount).toBe(0);
    expect(res.mergedInstallments.length).toBe(6);

    // Sequential numbering 1..6
    expect(res.mergedInstallments.map((r) => r.installmentNumber)).toEqual([1, 2, 3, 4, 5, 6]);

    // Unrecorded past rows (Jan, Feb) defaulted to history-only paid with transactionId: null
    expect(res.mergedInstallments[0]).toMatchObject({
      scheduledDueDate: "2026-01-15",
      status: "paid",
      paidDate: "2026-01-15",
      transactionId: null,
      principalAmount: 950,
    });
    expect(res.mergedInstallments[1]).toMatchObject({
      scheduledDueDate: "2026-02-15",
      status: "paid",
      paidDate: "2026-02-15",
      transactionId: null,
      principalAmount: 960,
    });

    // Existing paid row (Mar) kept untouched with original amounts, paidDate, and transactionId
    expect(res.mergedInstallments[2]).toMatchObject({
      id: "li_paid_mar",
      scheduledDueDate: "2026-03-15",
      principalAmount: 999,
      interestAmount: 111,
      status: "paid",
      paidDate: "2026-03-16",
      transactionId: "tx_settled_1",
      notes: "Settled via card",
    });

    // Existing unpaid row (Apr) updated in-place
    expect(res.mergedInstallments[3]).toMatchObject({
      id: "li_unpaid_apr",
      scheduledDueDate: "2026-04-15",
      principalAmount: 980,
      interestAmount: 420,
      feeAmount: 5,
      totalAmount: 1405,
      status: "scheduled",
    });

    // Future rows (May, Jun) added as scheduled
    expect(res.mergedInstallments[4].status).toBe("scheduled");
    expect(res.mergedInstallments[5].status).toBe("scheduled");
    expect(res.mergedInstallments[5].remainingBalance).toBe(0);
    expect(res.mergedInstallments[0].remainingBalance).toBe(960 + 999 + 980 + 990 + 1000);
  });

  test("supports future-only refinance upload: preserves paid and earlier unpaid rows, trims shorter tail", () => {
    const existing: ScheduleInstallment[] = [
      makeExisting("li_1", 1, "2026-01-15", 1000, 500, "paid", { transactionId: "tx_1" }),
      makeExisting("li_2", 2, "2026-02-15", 1000, 490, "scheduled"),
      makeExisting("li_3", 3, "2026-03-15", 1000, 480, "scheduled"),
      makeExisting("li_4", 4, "2026-04-15", 1000, 470, "scheduled"),
      makeExisting("li_5", 5, "2026-05-15", 1000, 460, "scheduled"),
    ];

    const res = mergeLoanSchedule({
      existingInstallments: existing,
      referenceDate: "2026-02-01",
      incomingInstallments: [
        { scheduledDueDate: "2026-03-15", principalAmount: 1500, interestAmount: 300, feeAmount: 0 },
        { scheduledDueDate: "2026-04-15", principalAmount: 1500, interestAmount: 290, feeAmount: 0 },
      ],
    });

    expect(res.summary.keptPaidCount).toBe(1);
    expect(res.summary.keptEarlierUnpaidCount).toBe(1);
    expect(res.summary.updatedCount).toBe(2);
    expect(res.summary.removedCount).toBe(1);
    expect(res.removedInstallmentIds).toEqual(["li_5"]);
    expect(res.mergedInstallments.length).toBe(4);
    expect(res.mergedInstallments[1]).toMatchObject({
      id: "li_2",
      principalAmount: 1000,
      interestAmount: 490,
      status: "scheduled",
    });
    expect(res.mergedInstallments[2]).toMatchObject({
      id: "li_3",
      principalAmount: 1500,
      interestAmount: 300,
    });
    expect(res.mergedInstallments[3].remainingBalance).toBe(0);
  });

  test("preserves valid delayedDueDate on matched unpaid delayed installment", () => {
    const existing: ScheduleInstallment[] = [
      makeExisting("li_delayed", 1, "2026-06-15", 1000, 200, "delayed", {
        delayedDueDate: "2026-06-25",
      }),
    ];

    const res = mergeLoanSchedule({
      existingInstallments: existing,
      referenceDate: "2026-06-01",
      incomingInstallments: [
        { scheduledDueDate: "2026-06-15", principalAmount: 1100, interestAmount: 180, feeAmount: 0 },
      ],
    });

    expect(res.mergedInstallments[0]).toMatchObject({
      id: "li_delayed",
      scheduledDueDate: "2026-06-15",
      delayedDueDate: "2026-06-25",
      effectiveDueDate: "2026-06-25",
      status: "delayed",
      principalAmount: 1100,
      interestAmount: 180,
    });
  });

  test("keeps unrecorded past rows as scheduled when markUnrecordedPastAsPaid is false", () => {
    const res = mergeLoanSchedule({
      existingInstallments: [],
      referenceDate: "2026-05-01",
      markUnrecordedPastAsPaid: false,
      incomingInstallments: [
        { scheduledDueDate: "2026-01-15", principalAmount: 500, interestAmount: 50, feeAmount: 0 },
        { scheduledDueDate: "2026-06-15", principalAmount: 500, interestAmount: 45, feeAmount: 0 },
      ],
    });

    expect(res.summary.addedPastPaidCount).toBe(0);
    expect(res.summary.addedScheduledCount).toBe(2);
    expect(res.mergedInstallments[0].status).toBe("scheduled");
    expect(res.mergedInstallments[0].paidDate).toBeNull();
  });
});
