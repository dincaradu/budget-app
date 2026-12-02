import { newId, type DbClient } from "../db";
import type { ParsedLoanScheduleResult } from "./loanScheduleParser";
import type { LoanType } from "./loans";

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

interface LoanHistoryRow {
  id: string;
  name: string;
  lender: string;
  loan_type: string;
  currency: string;
  due_day: number;
  default_card_id: string | null;
  default_category_id: string | null;
  color: string | null;
  track_payments_from: string | null;
  created_at: string;
}

interface LoanAiMemoryRow {
  id: string;
  raw_lender_key: string;
  canonical_lender: string;
  loan_type: string;
  currency: string;
  due_day: number | null;
  default_card_id: string | null;
  default_category_id: string | null;
  color: string | null;
  track_from_mode: string;
  source_parser: string;
  raw_name: string;
  saved_name: string;
  had_paid_installments: number;
  created_at: string;
}

const VALID_LOAN_TYPES: LoanType[] = ["mortgage", "personal", "auto", "shopping", "other"];

const LENDER_STRIP_SINGLE_WORDS = new Set([
  "sa",
  "srl",
  "nv",
  "bank",
  "banca",
  "romania",
  "ifn",
  "credit",
  "group",
  "ltd",
  "inc",
  "gmbh",
]);

const DEFAULT_LOAN_COLOR = "#e11d48";

/** Returns lowercase, diacritic-free alphanumeric words separated by single spaces. */
export function exactLenderKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strips common legal/generic banking suffixes ("SA", "S.A.", "SRL", "Bank", "Banca", etc.)
 * from `exactLenderKey` whenever doing so leaves a non-empty core identifier.
 */
export function normalizeLenderKey(value: string): string {
  const exact = exactLenderKey(value);
  if (!exact) return "";

  const tokens = exact.split(" ");
  const filtered: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1];
    const next2 = tokens[i + 2];

    if (t === "s" && next === "a") {
      i += 1;
      continue;
    }
    if (t === "n" && next === "v") {
      i += 1;
      continue;
    }
    if (t === "s" && next === "r" && next2 === "l") {
      i += 2;
      continue;
    }
    if (LENDER_STRIP_SINGLE_WORDS.has(t)) {
      continue;
    }
    filtered.push(t);
  }

  return filtered.length > 0 ? filtered.join(" ") : exact;
}

function recencyBonus(createdAt: string): number {
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms)) return 0;
  // Tiny bounded tie-breaker [0, 0.05] so newer records break exact ties
  return Math.max(0, Math.min(0.05, ms / 1e15));
}

function pickWeightedWinner<T extends string | number>(
  entries: Array<{ value: T | null | undefined; weight: number }>
): { value: T; totalWeight: number } | null {
  const scores = new Map<T, number>();
  for (const entry of entries) {
    if (entry.value === null || entry.value === undefined || entry.value === "") continue;
    scores.set(entry.value, (scores.get(entry.value) ?? 0) + entry.weight);
  }
  if (scores.size === 0) return null;

  let bestValue: T | null = null;
  let bestScore = -1;
  for (const [value, score] of scores.entries()) {
    if (score > bestScore) {
      bestScore = score;
      bestValue = value;
    }
  }
  return bestValue !== null ? { value: bestValue, totalWeight: bestScore } : null;
}

/**
 * Returns up to `limit` canonical lender names already present in the user's loans or AI memory,
 * ranked by frequency so the AI can spell-match known lenders without bloating the prompt.
 */
export async function getKnownLenders(
  db: DbClient,
  limit = 15,
  budgetId?: string
): Promise<string[]> {
  const [loanRows, memRows] = await Promise.all([
    budgetId
      ? db.queryAll<{ lender: string }>(
          "SELECT lender FROM loans WHERE budget_id = $1 AND lender != ''",
          [budgetId]
        )
      : db.queryAll<{ lender: string }>("SELECT lender FROM loans WHERE lender != ''"),
    budgetId
      ? db.queryAll<{ canonical_lender: string }>(
          "SELECT canonical_lender FROM loan_ai_memory WHERE budget_id = $1 AND canonical_lender != ''",
          [budgetId]
        )
      : db.queryAll<{ canonical_lender: string }>(
          "SELECT canonical_lender FROM loan_ai_memory WHERE canonical_lender != ''"
        ),
  ]);

  const byKey = new Map<string, { label: string; score: number }>();

  const add = (raw: string, weight: number) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = exactLenderKey(trimmed);
    if (!key) return;
    const prev = byKey.get(key);
    if (prev) {
      prev.score += weight;
      // Prefer memory label over loan label if memory has a clean label
      if (weight >= 2) prev.label = trimmed;
    } else {
      byKey.set(key, { label: trimmed, score: weight });
    }
  };

  for (const r of loanRows) add(r.lender, 1);
  for (const r of memRows) add(r.canonical_lender, 2);

  return [...byKey.values()]
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, Math.max(1, limit))
    .map((x) => x.label);
}

interface ResolvedLenderCandidate {
  canonical: string;
  reason: string;
  exactKey: string;
  normKey: string;
}

function resolveCanonicalLender(
  rawLender: string,
  loanRows: LoanHistoryRow[],
  memRows: LoanAiMemoryRow[]
): ResolvedLenderCandidate | null {
  const rawExact = exactLenderKey(rawLender);
  const rawNorm = normalizeLenderKey(rawLender);
  if (!rawExact && !rawNorm) return null;

  // 1. Exact exactLenderKey match in loan_ai_memory (raw_lender_key or canonical_lender)
  const memExactMatches = memRows.filter(
    (m) =>
      (m.raw_lender_key && m.raw_lender_key === rawExact) ||
      exactLenderKey(m.canonical_lender) === rawExact
  );
  if (memExactMatches.length > 0) {
    const winner = pickWeightedWinner(
      memExactMatches.map((m) => ({
        value: m.canonical_lender.trim(),
        weight: 2 + recencyBonus(m.created_at),
      }))
    );
    if (winner?.value) {
      return {
        canonical: winner.value,
        reason: `Matched learned lender alias (${memExactMatches.length} saved import${memExactMatches.length === 1 ? "" : "s"})`,
        exactKey: exactLenderKey(winner.value),
        normKey: normalizeLenderKey(winner.value),
      };
    }
  }

  // 2. Normalized key match in loan_ai_memory
  if (rawNorm) {
    const memNormMatches = memRows.filter(
      (m) =>
        normalizeLenderKey(m.raw_lender_key) === rawNorm ||
        normalizeLenderKey(m.canonical_lender) === rawNorm
    );
    if (memNormMatches.length > 0) {
      const winner = pickWeightedWinner(
        memNormMatches.map((m) => ({
          value: m.canonical_lender.trim(),
          weight: 2 + recencyBonus(m.created_at),
        }))
      );
      if (winner?.value) {
        return {
          canonical: winner.value,
          reason: `Matched learned lender "${winner.value}"`,
          exactKey: exactLenderKey(winner.value),
          normKey: normalizeLenderKey(winner.value),
        };
      }
    }
  }

  // 3. Exact key match in existing loans
  const loanExactMatches = loanRows.filter((l) => l.lender && exactLenderKey(l.lender) === rawExact);
  if (loanExactMatches.length > 0) {
    const winner = pickWeightedWinner(
      loanExactMatches.map((l) => ({
        value: l.lender.trim(),
        weight: 1 + recencyBonus(l.created_at),
      }))
    );
    if (winner?.value) {
      return {
        canonical: winner.value,
        reason: `Matched existing loan lender "${winner.value}"`,
        exactKey: exactLenderKey(winner.value),
        normKey: normalizeLenderKey(winner.value),
      };
    }
  }

  // 4. Normalized key match in existing loans
  if (rawNorm) {
    const loanNormMatches = loanRows.filter(
      (l) => l.lender && normalizeLenderKey(l.lender) === rawNorm
    );
    if (loanNormMatches.length > 0) {
      const winner = pickWeightedWinner(
        loanNormMatches.map((l) => ({
          value: l.lender.trim(),
          weight: 1 + recencyBonus(l.created_at),
        }))
      );
      if (winner?.value) {
        return {
          canonical: winner.value,
          reason: `Normalized to existing loan lender "${winner.value}"`,
          exactKey: exactLenderKey(winner.value),
          normKey: normalizeLenderKey(winner.value),
        };
      }
    }
  }

  // 5. Substring containment fallback if both normalized keys have length >= 3
  if (rawNorm.length >= 3) {
    const combined: Array<{ label: string; weight: number; norm: string; source: string }> = [];
    for (const m of memRows) {
      const c = m.canonical_lender.trim();
      const norm = normalizeLenderKey(c);
      if (c && norm.length >= 3) {
        combined.push({ label: c, weight: 2 + recencyBonus(m.created_at), norm, source: "learned history" });
      }
    }
    for (const l of loanRows) {
      const c = l.lender.trim();
      const norm = normalizeLenderKey(c);
      if (c && norm.length >= 3) {
        combined.push({ label: c, weight: 1 + recencyBonus(l.created_at), norm, source: "existing loans" });
      }
    }

    const subMatches = combined.filter(
      (item) => rawNorm.includes(item.norm) || item.norm.includes(rawNorm)
    );
    if (subMatches.length > 0) {
      const winner = pickWeightedWinner(
        subMatches.map((s) => ({ value: s.label, weight: s.weight }))
      );
      if (winner?.value) {
        return {
          canonical: winner.value,
          reason: `Matched similar lender "${winner.value}"`,
          exactKey: exactLenderKey(winner.value),
          normKey: normalizeLenderKey(winner.value),
        };
      }
    }
  }

  return null;
}

/**
 * Applies confidence-gated post-processing to loan metadata using existing loans and
 * past user edits (`loan_ai_memory`). Never modifies `parsed.installments`.
 */
export async function applyLoanLearning(
  db: DbClient,
  parsed: ParsedLoanScheduleResult,
  options?: { fieldConfidence?: LoanFieldConfidence; budgetId?: string }
): Promise<ParsedLoanScheduleResult> {
  const fieldConfidence: LoanFieldConfidence = options?.fieldConfidence ?? parsed.fieldConfidence ?? {};
  const budgetId = options?.budgetId;
  const hadPaidInstallments = parsed.installments.some((i) => i.status === "paid");
  const firstUnpaidDueDate =
    parsed.installments.find((i) => i.status !== "paid")?.scheduledDueDate ?? null;

  const rawPrefill: LoanAiPrefillSnapshot = {
    parser: parsed.parser,
    rawLender: parsed.lender.trim(),
    rawName: parsed.name.trim(),
    rawLoanType: parsed.loanType,
    rawCurrency: parsed.currency,
    rawDueDay: parsed.dueDay,
    hadPaidInstallments,
    firstUnpaidDueDate,
  };

  const [loanRows, memRows, cardRows, categoryRows] = await Promise.all([
    budgetId
      ? db.queryAll<LoanHistoryRow>(
          "SELECT id, name, lender, loan_type, currency, due_day, default_card_id, default_category_id, color, track_payments_from, created_at FROM loans WHERE budget_id = $1",
          [budgetId]
        )
      : db.queryAll<LoanHistoryRow>(
          "SELECT id, name, lender, loan_type, currency, due_day, default_card_id, default_category_id, color, track_payments_from, created_at FROM loans"
        ),
    budgetId
      ? db.queryAll<LoanAiMemoryRow>(
          "SELECT id, raw_lender_key, canonical_lender, loan_type, currency, due_day, default_card_id, default_category_id, color, track_from_mode, source_parser, raw_name, saved_name, had_paid_installments, created_at FROM loan_ai_memory WHERE budget_id = $1",
          [budgetId]
        )
      : db.queryAll<LoanAiMemoryRow>(
          "SELECT id, raw_lender_key, canonical_lender, loan_type, currency, due_day, default_card_id, default_category_id, color, track_from_mode, source_parser, raw_name, saved_name, had_paid_installments, created_at FROM loan_ai_memory"
        ),
    budgetId
      ? db.queryAll<{ id: string }>("SELECT id FROM cards WHERE budget_id = $1", [budgetId])
      : db.queryAll<{ id: string }>("SELECT id FROM cards"),
    budgetId
      ? db.queryAll<{ id: string }>("SELECT id FROM categories WHERE budget_id = $1", [budgetId])
      : db.queryAll<{ id: string }>("SELECT id FROM categories"),
  ]);

  const validCardIds = new Set(cardRows.map((c) => c.id));
  const validCategoryIds = new Set(categoryRows.map((c) => c.id));

  const adjustments: LoanPrefillAdjustment[] = [];
  let lender = parsed.lender.trim();
  let loanType: LoanType = parsed.loanType;
  let currency = parsed.currency;
  let dueDay = parsed.dueDay;
  let defaultCardId: string | null = parsed.defaultCardId ?? null;
  let defaultCategoryId: string | null = parsed.defaultCategoryId ?? null;
  let color: string | undefined = parsed.color;
  let trackPaymentsFrom: string | null = parsed.trackPaymentsFrom ?? null;

  const resolved = resolveCanonicalLender(lender, loanRows, memRows);
  if (resolved && resolved.canonical !== lender) {
    adjustments.push({
      field: "lender",
      previousValue: lender,
      adjustedValue: resolved.canonical,
      reason: resolved.reason,
    });
    lender = resolved.canonical;
  }

  const targetExact = exactLenderKey(lender);
  const targetNorm = normalizeLenderKey(lender);

  const matchingMem = targetExact || targetNorm
    ? memRows.filter(
        (m) =>
          (targetExact && (m.raw_lender_key === targetExact || exactLenderKey(m.canonical_lender) === targetExact)) ||
          (targetNorm && (normalizeLenderKey(m.raw_lender_key) === targetNorm || normalizeLenderKey(m.canonical_lender) === targetNorm))
      )
    : [];

  const matchingLoans = targetExact || targetNorm
    ? loanRows.filter(
        (l) =>
          l.lender &&
          ((targetExact && exactLenderKey(l.lender) === targetExact) ||
            (targetNorm && normalizeLenderKey(l.lender) === targetNorm))
      )
    : [];

  const matchedLenderHistoryCount = matchingMem.length + matchingLoans.length;

  if (matchedLenderHistoryCount > 0) {
    const historyTag = `${matchedLenderHistoryCount} past ${lender || "lender"} record${matchedLenderHistoryCount === 1 ? "" : "s"}`;

    // 1. loanType: only refine if not high confidence and generic default / low confidence / heuristic
    const canRefineLoanType =
      fieldConfidence.loanType !== "high" &&
      (loanType === "personal" || fieldConfidence.loanType === "low" || parsed.parser === "heuristic");

    if (canRefineLoanType) {
      const typeWinner = pickWeightedWinner([
        ...matchingMem.map((m) => ({
          value: VALID_LOAN_TYPES.includes(m.loan_type as LoanType) ? (m.loan_type as LoanType) : null,
          weight: 2 + recencyBonus(m.created_at),
        })),
        ...matchingLoans.map((l) => ({
          value: VALID_LOAN_TYPES.includes(l.loan_type as LoanType) ? (l.loan_type as LoanType) : null,
          weight: 1 + recencyBonus(l.created_at),
        })),
      ]);
      if (typeWinner && typeWinner.value !== loanType) {
        adjustments.push({
          field: "loanType",
          previousValue: loanType,
          adjustedValue: typeWinner.value,
          reason: `Prefilled from ${historyTag}`,
        });
        loanType = typeWinner.value;
      }
    }

    // 2. currency: never overwrite explicit high or medium document currency
    if (fieldConfidence.currency === "low" || !currency) {
      const currencyWinner = pickWeightedWinner([
        ...matchingMem.map((m) => ({
          value: m.currency.trim().toUpperCase(),
          weight: 2 + recencyBonus(m.created_at),
        })),
        ...matchingLoans.map((l) => ({
          value: l.currency.trim().toUpperCase(),
          weight: 1 + recencyBonus(l.created_at),
        })),
      ]);
      if (currencyWinner && currencyWinner.value !== currency) {
        adjustments.push({
          field: "currency",
          previousValue: currency || null,
          adjustedValue: currencyWinner.value,
          reason: `Prefilled from ${historyTag} (document currency uncertain)`,
        });
        currency = currencyWinner.value;
      }
    }

    // 3. dueDay: only when document dueDay is low confidence AND all rows are estimated
    if (
      fieldConfidence.dueDay === "low" &&
      parsed.installments.length > 0 &&
      parsed.installments.every((i) => i.isEstimated)
    ) {
      const dueDayWinner = pickWeightedWinner([
        ...matchingMem.map((m) => ({
          value: m.due_day && m.due_day >= 1 && m.due_day <= 31 ? m.due_day : null,
          weight: 2 + recencyBonus(m.created_at),
        })),
        ...matchingLoans.map((l) => ({
          value: l.due_day >= 1 && l.due_day <= 31 ? l.due_day : null,
          weight: 1 + recencyBonus(l.created_at),
        })),
      ]);
      if (dueDayWinner && dueDayWinner.value !== dueDay) {
        adjustments.push({
          field: "dueDay",
          previousValue: dueDay,
          adjustedValue: dueDayWinner.value,
          reason: `Prefilled from ${historyTag} (estimated dates)`,
        });
        dueDay = dueDayWinner.value;
      }
    }

    // 4. defaultCardId (only valid existing card IDs)
    const cardWinner = pickWeightedWinner([
      ...matchingMem.map((m) => ({
        value: m.default_card_id && validCardIds.has(m.default_card_id) ? m.default_card_id : null,
        weight: 2 + recencyBonus(m.created_at),
      })),
      ...matchingLoans.map((l) => ({
        value: l.default_card_id && validCardIds.has(l.default_card_id) ? l.default_card_id : null,
        weight: 1 + recencyBonus(l.created_at),
      })),
    ]);
    if (cardWinner && cardWinner.value !== defaultCardId) {
      adjustments.push({
        field: "defaultCardId",
        previousValue: defaultCardId,
        adjustedValue: cardWinner.value,
        reason: `Default payment card from ${historyTag}`,
      });
      defaultCardId = cardWinner.value;
    }

    // 5. defaultCategoryId (only valid existing category IDs)
    const catWinner = pickWeightedWinner([
      ...matchingMem.map((m) => ({
        value:
          m.default_category_id && validCategoryIds.has(m.default_category_id)
            ? m.default_category_id
            : null,
        weight: 2 + recencyBonus(m.created_at),
      })),
      ...matchingLoans.map((l) => ({
        value:
          l.default_category_id && validCategoryIds.has(l.default_category_id)
            ? l.default_category_id
            : null,
        weight: 1 + recencyBonus(l.created_at),
      })),
    ]);
    if (catWinner && catWinner.value !== defaultCategoryId) {
      adjustments.push({
        field: "defaultCategoryId",
        previousValue: defaultCategoryId,
        adjustedValue: catWinner.value,
        reason: `Default category from ${historyTag}`,
      });
      defaultCategoryId = catWinner.value;
    }

    // 6. color (skip generic default #e11d48 unless weighted >= 2)
    const colorWinner = pickWeightedWinner([
      ...matchingMem.map((m) => ({
        value: m.color?.trim() || null,
        weight: 2 + recencyBonus(m.created_at),
      })),
      ...matchingLoans.map((l) => ({
        value: l.color?.trim() || null,
        weight: 1 + recencyBonus(l.created_at),
      })),
    ]);
    if (
      colorWinner &&
      (colorWinner.value.toLowerCase() !== DEFAULT_LOAN_COLOR || colorWinner.totalWeight >= 2) &&
      colorWinner.value !== (color ?? DEFAULT_LOAN_COLOR)
    ) {
      adjustments.push({
        field: "color",
        previousValue: color ?? DEFAULT_LOAN_COLOR,
        adjustedValue: colorWinner.value,
        reason: `Accent color from ${historyTag}`,
      });
      color = colorWinner.value;
    }
  }

  // 7. trackPaymentsFrom: suggest firstUnpaidDueDate when schedule already has paid rows and history prefers tracking cutoff
  if (hadPaidInstallments && firstUnpaidDueDate && !trackPaymentsFrom) {
    const lenderSignals: Array<{ mode: "first_unpaid" | "none"; weight: number }> = [
      ...matchingMem
        .filter((m) => m.had_paid_installments === 1)
        .map((m) => ({
          mode: (m.track_from_mode !== "none" ? "first_unpaid" : "none") as "first_unpaid" | "none",
          weight: 2 + recencyBonus(m.created_at),
        })),
      ...matchingLoans
        .filter((l) => Boolean(l.track_payments_from))
        .map((l) => ({
          mode: "first_unpaid" as const,
          weight: 1 + recencyBonus(l.created_at),
        })),
    ];

    const poolSignals =
      lenderSignals.length > 0
        ? lenderSignals
        : [
            ...memRows
              .filter((m) => m.had_paid_installments === 1)
              .map((m) => ({
                mode: (m.track_from_mode !== "none" ? "first_unpaid" : "none") as "first_unpaid" | "none",
                weight: 2 + recencyBonus(m.created_at),
              })),
            ...loanRows
              .filter((l) => Boolean(l.track_payments_from))
              .map((l) => ({
                mode: "first_unpaid" as const,
                weight: 1 + recencyBonus(l.created_at),
              })),
          ];

    let positiveWeight = 0;
    let noneWeight = 0;
    let positiveSignals = 0;
    for (const s of poolSignals) {
      if (s.mode === "first_unpaid") {
        positiveWeight += s.weight;
        positiveSignals += 1;
      } else {
        noneWeight += s.weight;
      }
    }

    if (positiveSignals >= 1 && positiveWeight > noneWeight) {
      trackPaymentsFrom = firstUnpaidDueDate;
      adjustments.push({
        field: "trackPaymentsFrom",
        previousValue: null,
        adjustedValue: firstUnpaidDueDate,
        reason:
          lenderSignals.length > 0
            ? `Set budget cutoff before first unpaid installment based on past ${lender || "lender"} loans`
            : "Set budget cutoff before first unpaid installment based on your past in-progress loans",
      });
    }
  }

  return {
    ...parsed,
    lender,
    loanType,
    currency,
    dueDay,
    defaultCardId,
    defaultCategoryId,
    color,
    trackPaymentsFrom,
    fieldConfidence,
    adjustments,
    matchedLenderHistoryCount,
    rawPrefill,
  };
}

export async function recordLoanAiFeedback(
  db: DbClient,
  input: {
    budgetId?: string;
    prefill: LoanAiPrefillSnapshot;
    saved: {
      name: string;
      lender: string;
      loanType: LoanType;
      currency: string;
      dueDay: number;
      defaultCardId: string | null;
      defaultCategoryId: string | null;
      color: string;
      trackPaymentsFrom: string | null;
    };
  }
): Promise<void> {
  const rawLenderKey = exactLenderKey(input.prefill.rawLender || input.saved.lender);
  const canonicalLender = input.saved.lender.trim() || input.prefill.rawLender.trim();

  if (!rawLenderKey && !canonicalLender && !input.prefill.hadPaidInstallments) {
    return;
  }

  const trackFromMode = !input.saved.trackPaymentsFrom
    ? "none"
    : input.prefill.firstUnpaidDueDate &&
        input.saved.trackPaymentsFrom === input.prefill.firstUnpaidDueDate
      ? "first_unpaid"
      : "custom";

  const now = new Date().toISOString();

  await db.execute(
    `INSERT INTO loan_ai_memory (
      id, budget_id, raw_lender_key, canonical_lender, loan_type, currency, due_day,
      default_card_id, default_category_id, color, track_from_mode,
      source_parser, raw_name, saved_name, had_paid_installments, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [
      newId("laim"),
      input.budgetId ?? null,
      rawLenderKey,
      canonicalLender,
      input.saved.loanType,
      input.saved.currency.trim().toUpperCase() || "RON",
      Math.min(31, Math.max(1, Math.floor(input.saved.dueDay || 1))),
      input.saved.defaultCardId || null,
      input.saved.defaultCategoryId || null,
      input.saved.color?.trim() || null,
      trackFromMode,
      input.prefill.parser,
      input.prefill.rawName.trim(),
      input.saved.name.trim(),
      input.prefill.hadPaidInstallments ? 1 : 0,
      now,
    ]
  );
}

export async function getLoanAiMemorySummary(db: DbClient, budgetId?: string) {
  const rows = budgetId
    ? await db.queryAll<LoanAiMemoryRow>(
        "SELECT id, raw_lender_key, canonical_lender, loan_type, currency, due_day, default_card_id, default_category_id, color, track_from_mode, source_parser, raw_name, saved_name, had_paid_installments, created_at FROM loan_ai_memory WHERE budget_id = $1",
        [budgetId]
      )
    : await db.queryAll<LoanAiMemoryRow>(
        "SELECT id, raw_lender_key, canonical_lender, loan_type, currency, due_day, default_card_id, default_category_id, color, track_from_mode, source_parser, raw_name, saved_name, had_paid_installments, created_at FROM loan_ai_memory"
      );
  const sorted = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const lendersMap = new Map<string, { canonicalLender: string; count: number; loanTypes: string[] }>();

  for (const r of sorted) {
    if (!r.canonical_lender) continue;
    const key = exactLenderKey(r.canonical_lender);
    const existing = lendersMap.get(key);
    if (existing) {
      existing.count += 1;
      if (!existing.loanTypes.includes(r.loan_type)) {
        existing.loanTypes.push(r.loan_type);
      }
    } else {
      lendersMap.set(key, {
        canonicalLender: r.canonical_lender,
        count: 1,
        loanTypes: [r.loan_type],
      });
    }
  }

  return {
    totalRecords: sorted.length,
    learnedLenders: [...lendersMap.values()],
    recentRecords: sorted.slice(0, 20),
  };
}

export async function clearLoanAiMemory(db: DbClient, budgetId?: string): Promise<void> {
  if (budgetId) {
    await db.execute("DELETE FROM loan_ai_memory WHERE budget_id = $1", [budgetId]);
  } else {
    await db.execute("DELETE FROM loan_ai_memory");
  }
}
