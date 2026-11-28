import { round2 } from "./currency";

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

export interface RecurringRuleScheduleInput {
  start_date: string;
  end_date: string | null;
  frequency: RecurringFrequency;
  billing_day: number;
}

export interface ComputedRecurringOccurrence {
  periodMonth: string;
  dueDate: string;
}

const YM_REGEX = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MAX_OCCURRENCES_CAP = 240;

/** Parses a YYYY-MM string into { year, month } (1-based month), or null if invalid. */
export function parseYearMonth(ym: string): { year: number; month: number } | null {
  const match = YM_REGEX.exec((ym ?? "").trim());
  if (!match) return null;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
  };
}

/** Formats numeric year and 1-based month into YYYY-MM. */
export function formatYearMonth(year: number, month: number): string {
  const zeroBased = (year * 12 + (month - 1));
  const normYear = Math.floor(zeroBased / 12);
  const normMonth = ((zeroBased % 12) + 12) % 12 + 1;
  return `${String(normYear).padStart(4, "0")}-${String(normMonth).padStart(2, "0")}`;
}

/** Shifts a YYYY-MM month string by `delta` calendar months. */
export function addMonthsYm(ym: string, delta: number): string {
  const parsed = parseYearMonth(ym);
  if (!parsed) {
    const now = new Date();
    return formatYearMonth(now.getUTCFullYear(), now.getUTCMonth() + 1 + delta);
  }
  return formatYearMonth(parsed.year, parsed.month + delta);
}

/** Returns YYYY-MM-DD for the given year & 1-based month, clamping `day` to the month's length. */
export function clampDayToMonth(year: number, month: number, day: number): string {
  const clampedDay = Math.min(31, Math.max(1, Math.floor(day || 1)));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const finalDay = Math.min(clampedDay, daysInMonth);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(finalDay).padStart(2, "0")}`;
}

function stepMonthsForFrequency(frequency: RecurringFrequency): number {
  if (frequency === "quarterly") return 3;
  if (frequency === "yearly") return 12;
  return 1;
}

/**
 * Generates scheduled occurrence periods and due dates for a recurring expense rule
 * up through `upToMonth` (YYYY-MM), respecting `start_date`, `end_date`, `frequency`, and `billing_day`.
 */
export function computeOccurrencesForRule(
  rule: RecurringRuleScheduleInput,
  upToMonth: string
): ComputedRecurringOccurrence[] {
  const startDate = (rule.start_date ?? "").trim();
  const startMatch = /^(\d{4})-(0[1-9]|1[0-2])-(\d{2})$/.exec(startDate);
  if (!startMatch) return [];

  const upToParsed = parseYearMonth(upToMonth);
  if (!upToParsed) return [];

  const startYear = Number(startMatch[1]);
  const startMonth = Number(startMatch[2]);
  const startYm = formatYearMonth(startYear, startMonth);

  const endDate = rule.end_date ? rule.end_date.trim() : null;
  const endYm = endDate && endDate.length >= 7 ? endDate.slice(0, 7) : null;
  if (endYm && !parseYearMonth(endYm)) return [];

  const effectiveEndMonth = endYm && endYm < upToMonth ? endYm : upToMonth;
  if (effectiveEndMonth < startYm) return [];

  const stepMonths = stepMonthsForFrequency(rule.frequency);
  let currentYm = startYm;
  const firstParsed = parseYearMonth(currentYm)!;
  const firstCandidateDate = clampDayToMonth(firstParsed.year, firstParsed.month, rule.billing_day);
  if (firstCandidateDate < startDate) {
    currentYm = addMonthsYm(currentYm, stepMonths);
  }

  const out: ComputedRecurringOccurrence[] = [];
  while (currentYm <= effectiveEndMonth && out.length < MAX_OCCURRENCES_CAP) {
    const parsed = parseYearMonth(currentYm);
    if (!parsed) break;
    const dueDate = clampDayToMonth(parsed.year, parsed.month, rule.billing_day);
    if (endDate && dueDate > endDate) {
      break;
    }
    out.push({
      periodMonth: currentYm,
      dueDate,
    });
    currentYm = addMonthsYm(currentYm, stepMonths);
  }

  return out;
}

/** Normalizes a recurring amount to its monthly equivalent in the same currency. */
export function normalizeMonthlyEquivalent(
  amount: number,
  frequency: RecurringFrequency
): number {
  const safe = Math.max(0, Number(amount) || 0);
  if (frequency === "quarterly") return round2(safe / 3);
  if (frequency === "yearly") return round2(safe / 12);
  return round2(safe);
}
