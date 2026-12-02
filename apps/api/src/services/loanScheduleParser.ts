import { inflateSync } from "node:zlib";
import type { DbClient } from "../db";
import { resolveSelfHostedUrls } from "./aiModels";
import { extractRateLimitHeaders, recordAiUsage } from "./aiUsage";
import { parseCsvText, parseFlexibleNumber } from "./csv";
import { round2 } from "./currency";
import {
  computeDueDate,
  generateAmortizationSchedule,
  type LoanType,
} from "./loans";
import {
  applyLoanLearning,
  getKnownLenders,
  type FieldConfidence,
  type LoanAiPrefillSnapshot,
  type LoanFieldConfidence,
  type LoanPrefillAdjustment,
} from "./loanAiLearning";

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

export interface UploadedScheduleFile {
  bytes: Uint8Array;
  filename: string;
  mimeType?: string;
}

export interface ExistingLoanParserContext {
  name: string;
  lender: string;
  currency: string;
  dueDay: number;
  startDate: string;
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

const VALID_LOAN_TYPES: LoanType[] = ["mortgage", "personal", "auto", "shopping", "other"];
const KNOWN_CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF", "BGN"];
const STANDARD_TERMS = [3, 4, 6, 9, 10, 12, 15, 18, 24, 36, 48, 60];

const MONTH_ALIASES: Record<string, number> = {
  ian: 1,
  ianuarie: 1,
  jan: 1,
  january: 1,
  feb: 2,
  februarie: 2,
  february: 2,
  mar: 3,
  martie: 3,
  march: 3,
  apr: 4,
  aprilie: 4,
  april: 4,
  mai: 5,
  may: 5,
  iun: 6,
  iunie: 6,
  jun: 6,
  june: 6,
  iul: 7,
  iulie: 7,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  septembrie: 9,
  september: 9,
  oct: 10,
  octombrie: 10,
  october: 10,
  nov: 11,
  noi: 11,
  noiembrie: 11,
  november: 11,
  dec: 12,
  decembrie: 12,
  december: 12,
};

const KNOWN_LENDERS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /\bheyblu\b/i, name: "HeyBlu" },
  { pattern: /\btbi\b/i, name: "tbi bank" },
  { pattern: /\bemag\b/i, name: "eMAG" },
  { pattern: /\boney\b/i, name: "Oney" },
  { pattern: /\bbanca\s+transilvania\b|\b\bBT\b/i, name: "Banca Transilvania" },
  { pattern: /\bing\b/i, name: "ING" },
  { pattern: /\bbcr\b/i, name: "BCR" },
  { pattern: /\bbrd\b/i, name: "BRD" },
  { pattern: /\braiffeisen\b/i, name: "Raiffeisen Bank" },
  { pattern: /\bunicredit\b/i, name: "UniCredit" },
  { pattern: /\bcec\b/i, name: "CEC Bank" },
  { pattern: /\brevolut\b/i, name: "Revolut" },
  { pattern: /\bgaranti\b/i, name: "Garanti BBVA" },
  { pattern: /\botp\b/i, name: "OTP Bank" },
  { pattern: /\bsalt\b/i, name: "Salt Bank" },
  { pattern: /\blibra\b/i, name: "Libra Bank" },
  { pattern: /\balpha\s*bank\b/i, name: "Alpha Bank" },
];

async function getSetting(db: DbClient, key: string): Promise<string> {
  const row = await db.queryOne<{ value: string }>(
    "SELECT value FROM settings WHERE key = $1",
    [key]
  );
  return row?.value?.trim() ?? "";
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return match ? match[1].trim() : trimmed;
}

function stripDiacritics(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[șş]/gi, "s")
    .replace(/[țţ]/gi, "t")
    .replace(/[ăâ]/gi, "a")
    .replace(/[î]/gi, "i");
}

function isoDateValid(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return null;
}

function todayIso(referenceDate?: string): string {
  const valid = isoDateValid(referenceDate);
  if (valid) return valid;
  return new Date().toISOString().slice(0, 10);
}

function formatDateYmd(year: number, month: number, day: number): string {
  const safeM = Math.min(12, Math.max(1, month));
  const daysInMonth = new Date(Date.UTC(year, safeM, 0)).getUTCDate();
  const safeD = Math.min(daysInMonth, Math.max(1, day));
  return `${year}-${String(safeM).padStart(2, "0")}-${String(safeD).padStart(2, "0")}`;
}

function addMonthsExact(baseIso: string, deltaMonths: number, preferredDueDay?: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  const y = match ? Number(match[1]) : Number(todayIso().slice(0, 4));
  const m = match ? Number(match[2]) : Number(todayIso().slice(5, 7));
  const d = preferredDueDay ?? (match ? Number(match[3]) : 15);
  const zeroMonth = m - 1 + deltaMonths;
  const targetY = y + Math.floor(zeroMonth / 12);
  const targetM = (((zeroMonth % 12) + 12) % 12) + 1;
  return formatDateYmd(targetY, targetM, d);
}

function inferDueDayFromDates(dates: string[]): number {
  const counts = new Map<number, number>();
  const days: number[] = [];
  for (const iso of dates) {
    const match = /^\d{4}-\d{2}-(\d{2})$/.exec(iso);
    if (!match) continue;
    const d = Number(match[1]);
    days.push(d);
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  if (days.length === 0) return 15;
  let bestDay = days[0];
  let bestCount = 0;
  for (const [day, count] of counts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      bestDay = day;
    }
  }
  if (bestCount > 1) return bestDay;
  const sorted = [...days].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function inferLoanType(text: string): LoanType {
  const norm = stripDiacritics(text).toLowerCase();
  if (/\b(mortgage|ipotecar|imobiliar|prima casa|noua casa)\b/.test(norm)) return "mortgage";
  if (/\b(auto|car|vehicle|masina|leasing)\b/.test(norm)) return "auto";
  if (
    /\b(rata|plan de rate|shopping|bnpl|emag|heyblu|oney|tbi|achitat|comision de acordare)\b/.test(
      norm
    )
  ) {
    return "shopping";
  }
  if (/\b(personal|nevoi personale)\b/.test(norm)) return "personal";
  return "personal";
}

function inferLender(text: string): string {
  for (const item of KNOWN_LENDERS) {
    if (item.pattern.test(text)) return item.name;
  }
  return "";
}

function inferCurrency(text: string, fallback = "RON"): string {
  const upper = text.toUpperCase();
  for (const c of KNOWN_CURRENCIES) {
    if (new RegExp(`\\b${c}\\b`).test(upper)) return c;
  }
  if (/\bLEI\b/i.test(text)) return "RON";
  if (/€/.test(text)) return "EUR";
  if (/\$/.test(text)) return "USD";
  if (/£/.test(text)) return "GBP";
  return fallback;
}

function inferLoanName(text: string, filename?: string, lender?: string, loanType?: LoanType): string {
  if (filename) {
    const cleaned = filename
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[_-]+/g, " ")
      .trim();
    if (cleaned.length >= 3 && !/^schedule$/i.test(cleaned)) {
      return cleaned.slice(0, 80);
    }
  }
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines.slice(0, 5)) {
    if (
      line.length >= 4 &&
      line.length <= 60 &&
      !/^(detalii plan de rate|rata\s*\d+|installment\s*\d+|#?\s*date|scadenta)/i.test(line) &&
      !/^\d{4}-\d{2}-\d{2}/.test(line)
    ) {
      return line;
    }
  }
  if (lender) {
    return loanType === "shopping" ? `${lender} Installment Plan` : `${lender} Loan`;
  }
  return loanType === "shopping" ? "Imported Installment Plan" : "Imported Loan";
}

/** Extracts readable text from a PDF buffer using `pdftotext` when available, with a pure-TS FlateDecode fallback. */
export function extractPdfText(bytes: Uint8Array): string {
  try {
    const res = Bun.spawnSync(["pdftotext", "-layout", "-", "-"], {
      stdin: bytes,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode === 0) {
      const text = new TextDecoder("utf-8").decode(res.stdout).trim();
      if (text.length > 0) return text;
    }
  } catch {
    // Fallback below if pdftotext is unavailable in runtime environment.
  }

  // Pure-TS fallback: decompress FlateDecode PDF content streams and extract Tj/TJ string literals.
  const rawLatin = Buffer.from(bytes).toString("latin1");
  const chunks: string[] = [];

  const extractPdfStringOperators = (source: string) => {
    const parensMatches = source.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")/g);
    for (const m of parensMatches) {
      const decoded = m[1]
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, " ")
        .replace(/\\t/g, "\t")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\");
      if (decoded.trim()) chunks.push(decoded);
    }

    const tjArrayMatches = source.matchAll(/\[((?:[^[\]]|\([^)]*\))*)\]\s*TJ/g);
    for (const m of tjArrayMatches) {
      const inner = [...m[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)]
        .map((p) =>
          p[1]
            .replace(/\\\(/g, "(")
            .replace(/\\\)/g, ")")
            .replace(/\\\\/g, "\\")
        )
        .join("");
      if (inner.trim()) chunks.push(inner);
    }
  };

  let offset = 0;
  while (offset < rawLatin.length) {
    const streamIdx = rawLatin.indexOf("stream", offset);
    if (streamIdx === -1) break;
    const afterKeyword = streamIdx + 6;
    let dataStart = afterKeyword;
    if (rawLatin[dataStart] === "\r" && rawLatin[dataStart + 1] === "\n") {
      dataStart += 2;
    } else if (rawLatin[dataStart] === "\n" || rawLatin[dataStart] === "\r") {
      dataStart += 1;
    } else {
      offset = afterKeyword;
      continue;
    }
    const endIdx = rawLatin.indexOf("endstream", dataStart);
    if (endIdx === -1) break;

    const dictHeader = rawLatin.slice(Math.max(0, streamIdx - 300), streamIdx);
    const streamSlice = bytes.subarray(dataStart, endIdx);
    let textStream = "";
    if (/\/FlateDecode\b/.test(dictHeader)) {
      try {
        textStream = inflateSync(streamSlice).toString("latin1");
      } catch {
        textStream = "";
      }
    } else {
      textStream = rawLatin.slice(dataStart, endIdx);
    }
    if (textStream) extractPdfStringOperators(textStream);
    offset = endIdx + 9;
  }

  if (chunks.length === 0) {
    extractPdfStringOperators(rawLatin);
  }

  return chunks.join("\n").trim();
}

/**
 * Parses explicit day + month name (Romanian or English), optionally with year,
 * returning day/month/year components.
 */
function parseDayMonthText(raw: string): { day: number; month: number; year: number | null } | null {
  const norm = stripDiacritics(raw).toLowerCase().trim();
  const iso = norm.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (iso) {
    return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  }
  const numeric = norm.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/);
  if (numeric) {
    return { day: Number(numeric[1]), month: Number(numeric[2]), year: Number(numeric[3]) };
  }
  const named = norm.match(/\b(\d{1,2})\s+([a-z]{3,12})(?:\s+(\d{4}))?\b/);
  if (named) {
    const day = Number(named[1]);
    const month = MONTH_ALIASES[named[2]];
    const year = named[3] ? Number(named[3]) : null;
    if (month && day >= 1 && day <= 31) {
      return { day, month, year };
    }
  }
  return null;
}

/**
 * Resolves chronological YYYY-MM-DD dates for month/day items that may omit the year.
 * Paid items are anchored on or before `refDate`; unpaid items step forward chronologically.
 */
function resolveChronologicalDates(
  entries: Array<{
    parsedDate: { day: number; month: number; year: number | null } | null;
    isPaid: boolean;
  }>,
  refDate: string
): { dates: string[]; dueDay: number } {
  const refYear = Number(refDate.slice(0, 4));
  const resolved: Array<string | null> = entries.map(() => null);

  // First pass: assign explicit-year dates
  for (let i = 0; i < entries.length; i++) {
    const pd = entries[i].parsedDate;
    if (pd?.year) {
      resolved[i] = formatDateYmd(pd.year, pd.month, pd.day);
    }
  }

  // Second pass: infer missing years for paid/explicit month+day entries chronologically
  const paidIndices = entries
    .map((e, i) => ({ e, i }))
    .filter(({ e, i }) => e.parsedDate && !resolved[i]);

  if (paidIndices.length > 0) {
    // Work backwards from last paid entry (or reference date) so paid dates sit <= refDate
    const lastEntry = paidIndices[paidIndices.length - 1];
    if (lastEntry.e.parsedDate) {
      let y = refYear;
      let candidate = formatDateYmd(y, lastEntry.e.parsedDate.month, lastEntry.e.parsedDate.day);
      if (lastEntry.e.isPaid && candidate > refDate) {
        y -= 1;
        candidate = formatDateYmd(y, lastEntry.e.parsedDate.month, lastEntry.e.parsedDate.day);
      }
      resolved[lastEntry.i] = candidate;

      for (let k = paidIndices.length - 2; k >= 0; k--) {
        const cur = paidIndices[k];
        const nextIso = resolved[paidIndices[k + 1].i]!;
        if (!cur.e.parsedDate) continue;
        let curY = Number(nextIso.slice(0, 4));
        let curIso = formatDateYmd(curY, cur.e.parsedDate.month, cur.e.parsedDate.day);
        if (curIso > nextIso) {
          curY -= 1;
          curIso = formatDateYmd(curY, cur.e.parsedDate.month, cur.e.parsedDate.day);
        }
        resolved[cur.i] = curIso;
      }
    }
  }

  const knownDates = resolved.filter((d): d is string => Boolean(d));
  const dueDay = inferDueDayFromDates(knownDates);

  // Third pass: fill any remaining undated installments by stepping forward month-by-month
  for (let i = 0; i < entries.length; i++) {
    if (resolved[i]) continue;
    let prevKnownIdx = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (resolved[j]) {
        prevKnownIdx = j;
        break;
      }
    }
    if (prevKnownIdx >= 0) {
      resolved[i] = addMonthsExact(resolved[prevKnownIdx]!, i - prevKnownIdx, dueDay);
    } else {
      let nextKnownIdx = -1;
      for (let j = i + 1; j < entries.length; j++) {
        if (resolved[j]) {
          nextKnownIdx = j;
          break;
        }
      }
      if (nextKnownIdx >= 0) {
        resolved[i] = addMonthsExact(resolved[nextKnownIdx]!, i - nextKnownIdx, dueDay);
      } else {
        resolved[i] = computeDueDate(refDate, i, dueDay);
      }
    }
  }

  return {
    dates: resolved.map((d, i) => d ?? computeDueDate(refDate, i, dueDay)),
    dueDay,
  };
}

/**
 * Detects whether a block-style schedule uses superscript-concatenated cents
 * (e.g., HTML `45<sup>20</sup> lei` pasted as `4520 lei`, `000 lei` = `0.00`, `075 lei` = `0.75`).
 */
function detectSuperscriptCentsEncoding(text: string): boolean {
  // Leading-zero 3+ digit currency tokens like "000 lei" or "075 lei" are an unmistakable sign.
  if (/(?:^|[^\d.,])0\d{2,3}\s*(?:lei|ron|eur|usd|gbp|chf)\b/im.test(text)) {
    return true;
  }
  return false;
}

function parseBlockAmount(rawToken: string, superscriptCents: boolean): number | null {
  const cleaned = rawToken.trim();
  if (!cleaned) return null;
  const hasDecimalSep = /[.,]\d{1,2}\b/.test(cleaned);
  const num = parseFlexibleNumber(cleaned);
  if (num === null) return null;
  if (superscriptCents && !hasDecimalSep && /^\d+$/.test(cleaned.replace(/\s+/g, ""))) {
    return round2(num / 100);
  }
  return round2(num);
}

function findSnappedTotalTerm(estimatedTotal: number): number {
  const rounded = Math.max(2, Math.round(estimatedTotal));
  for (const std of STANDARD_TERMS) {
    if (Math.abs(std - estimatedTotal) / std <= 0.15) {
      return std;
    }
  }
  return rounded;
}

function extractTermHintFromText(text: string): number | null {
  const norm = stripDiacritics(text).toLowerCase();
  const match = norm.match(
    /\b(?:din|of|total)?\s*(\d{1,3})\s*(?:rate|installments|instalments|luni|months|payments)\b/
  );
  if (!match) return null;
  const n = Number(match[1]);
  return n >= 2 && n <= 600 ? n : null;
}

/**
 * Detects when the final unpaid row collapses all remaining principal into a single lump sum
 * (common when lenders only show the next payment + total remaining principal) and expands it
 * into estimated monthly installments using reducing-balance amortization.
 */
export function expandCollapsedRemainingBalance(params: {
  installments: ParsedLoanInstallment[];
  expectedInstallments?: number | null;
  textHint?: string;
  dueDay: number;
}): {
  installments: ParsedLoanInstallment[];
  hasEstimatedRows: boolean;
  impliedApr: number;
  warnings: string[];
} {
  const rows = params.installments.map((r) => ({ ...r }));
  if (rows.length < 3) {
    return { installments: rows, hasEstimatedRows: false, impliedApr: 0, warnings: [] };
  }

  const lastIdx = rows.length - 1;
  const last = rows[lastIdx];
  if (last.status === "paid") {
    return { installments: rows, hasEstimatedRows: false, impliedApr: 0, warnings: [] };
  }

  const prior = rows.slice(0, lastIdx);
  const priorPrincipals = prior.map((r) => r.principalAmount).filter((p) => p > 0);
  if (priorPrincipals.length < 2) {
    return { installments: rows, hasEstimatedRows: false, impliedApr: 0, warnings: [] };
  }

  const maxPrior = Math.max(...priorPrincipals);
  const sortedPrior = [...priorPrincipals].sort((a, b) => a - b);
  const medianPrior = sortedPrior[Math.floor(sortedPrior.length / 2)];

  const looksCollapsed =
    last.principalAmount >= maxPrior * 3 &&
    last.principalAmount >= medianPrior * 3.5 &&
    (last.principalAmount <= 0 || last.interestAmount / last.principalAmount <= 0.12);

  if (!looksCollapsed) {
    return { installments: rows, hasEstimatedRows: false, impliedApr: 0, warnings: [] };
  }

  const totalPrincipal = round2(rows.reduce((s, r) => s + r.principalAmount, 0));
  const priorCount = prior.length;

  let remainingMonths: number | null = null;
  let termSource = "";

  if (params.expectedInstallments && params.expectedInstallments > priorCount) {
    remainingMonths = params.expectedInstallments - priorCount;
    termSource = `requested total of ${params.expectedInstallments} installments`;
  } else {
    const textTerm = params.textHint ? extractTermHintFromText(params.textHint) : null;
    if (textTerm && textTerm > priorCount) {
      remainingMonths = textTerm - priorCount;
      termSource = `detected ${textTerm}-month term in document`;
    }
  }

  if (remainingMonths === null) {
    // Use early installments (e.g. first 2–3 principal amounts) to estimate original monthly principal slice
    const earlySample = priorPrincipals.slice(0, Math.min(3, priorPrincipals.length));
    const typicalPrincipal = Math.max(
      0.01,
      earlySample.reduce((s, v) => s + v, 0) / earlySample.length
    );
    const rawTerm = totalPrincipal / typicalPrincipal;
    const snappedTotal = Math.max(priorCount + 2, findSnappedTotalTerm(rawTerm));
    remainingMonths = snappedTotal - priorCount;
    termSource = `estimated ${snappedTotal}-installment total (${priorCount} paid + ${remainingMonths} remaining)`;
  }

  remainingMonths = Math.max(2, Math.min(360, remainingMonths));

  // Infer APR from the collapsed row's next-month interest vs remaining principal
  let monthlyRate = last.principalAmount > 0 ? last.interestAmount / last.principalAmount : 0;
  if (monthlyRate <= 0) {
    // Fallback: look at last paid row's interest over remaining principal
    const lastPaid = prior[prior.length - 1];
    if (lastPaid.interestAmount > 0 && last.principalAmount > 0) {
      monthlyRate = lastPaid.interestAmount / (last.principalAmount + lastPaid.principalAmount);
    }
  }
  const impliedApr = round2(Math.max(0, monthlyRate * 12 * 100));

  const generated = generateAmortizationSchedule({
    principal: last.principalAmount,
    annualApr: impliedApr,
    termMonths: remainingMonths,
    startDate: last.scheduledDueDate,
    dueDay: params.dueDay,
    startInstallmentNumber: last.installmentNumber,
    startMonthOffset: 0,
  });

  // Preserve the exact next-month interest & fee reported on the collapsed row for the first generated installment
  // when remainingMonths > 1 and the amortization interest is within a small rounding delta.
  const estimatedRows: ParsedLoanInstallment[] = generated.map((g, idx) => {
    const fee = idx === 0 ? last.feeAmount : 0;
    const interest =
      idx === 0 && last.interestAmount > 0 && Math.abs(g.interestAmount - last.interestAmount) <= 0.1
        ? last.interestAmount
        : g.interestAmount;
    const total = round2(g.principalAmount + interest + fee);
    return {
      installmentNumber: g.installmentNumber,
      scheduledDueDate: g.scheduledDueDate,
      principalAmount: g.principalAmount,
      interestAmount: interest,
      feeAmount: fee,
      totalAmount: total,
      status: "scheduled",
      paidDate: null,
      isEstimated: true,
      notes:
        idx === 0
          ? `Estimated split from collapsed remaining balance (${last.principalAmount.toFixed(2)} principal, ~${impliedApr}% APR)`
          : `Estimated remaining installment (~${impliedApr}% APR)`,
    };
  });

  const combined = [...prior, ...estimatedRows];
  const warning =
    `Installment #${last.installmentNumber} appeared to collapse the entire remaining principal (${last.principalAmount.toFixed(
      2
    )}) into one row. Estimated ${remainingMonths} remaining monthly installments (${termSource}, ~${impliedApr}% APR) — review and adjust if needed.`;

  return {
    installments: combined,
    hasEstimatedRows: true,
    impliedApr,
    warnings: [warning],
  };
}

function parseRomanianOrEnglishBlocks(
  text: string,
  refDate: string
): {
  entries: Array<{
    installmentNumber: number;
    parsedDate: { day: number; month: number; year: number | null } | null;
    isPaid: boolean;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    notes: string;
  }>;
  warnings: string[];
} | null {
  const blockHeaderRegex = /(?:^|\n)\s*(?:Rata|Installment|Payment)\s*#?\s*(\d+)/gi;
  const matches = [...text.matchAll(blockHeaderRegex)];
  if (matches.length < 1) return null;

  const superscriptCents = detectSuperscriptCentsEncoding(text);
  const warnings: string[] = [];
  if (superscriptCents) {
    warnings.push(
      "Detected superscript-formatted amounts (e.g. 4520 -> 45.20, 000 -> 0.00) and converted them to decimal values."
    );
  }

  const entries: Array<{
    installmentNumber: number;
    parsedDate: { day: number; month: number; year: number | null } | null;
    isPaid: boolean;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    notes: string;
  }> = [];

  for (let i = 0; i < matches.length; i++) {
    const startIdx = matches[i].index ?? 0;
    const endIdx = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const block = text.slice(startIdx, endIdx);
    const installmentNumber = Number(matches[i][1]) || i + 1;

    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const isPartiallyPaid = /pl[aă]tit\s+par[tț]ial|partially\s+paid/i.test(block);
    const paidOnLine = lines.find((l) => /(?:pl[aă]tit\s+la|paid\s+on)\b/i.test(l));
    const parsedDate = paidOnLine ? parseDayMonthText(paidOnLine) : null;
    const isFullyPaid =
      !isPartiallyPaid &&
      (Boolean(paidOnLine) || /\b(?:achitat|paid\s+in\s+full|settled)\b/i.test(block)) &&
      !/total\s+r[aă]mas\s+de\s+plat[aă]\s*[:\-]?\s*[1-9]/i.test(block);

    const extractLabeledAmount = (labelRegex: RegExp): number | null => {
      for (const line of lines) {
        const m = line.match(labelRegex);
        if (m && m[1]) {
          return parseBlockAmount(m[1], superscriptCents);
        }
      }
      return null;
    };

    let principal =
      extractLabeledAmount(/(?:valoare\s+principal|principal(?:\s+amount)?)\s*[:\-]?\s*([\d.,]+)/i) ??
      0;
    let fee =
      extractLabeledAmount(
        /(?:comision(?:\s+de\s+acordare\s+credit)?|fee|commission)\s*[:\-]?\s*([\d.,]+)/i
      ) ?? 0;
    let interest =
      extractLabeledAmount(/(?:dob[aâ]nd[aă]|interest(?:\s+amount)?)\s*[:\-]?\s*([\d.,]+)/i) ?? 0;

    const partialPaidExplicit = extractLabeledAmount(
      /(?:achitat|paid\s+so\s+far)\s*[:\-]\s*([\d.,]+)/i
    );
    const remainingDue = extractLabeledAmount(
      /(?:total\s+r[aă]mas\s+de\s+plat[aă]|remaining\s+(?:amount\s+)?due)\s*[:\-]?\s*([\d.,]+)/i
    );

    // Standalone amount line (e.g. "4520 lei" right above "Valoare principal...")
    let headlineTotal: number | null = null;
    for (const line of lines.slice(1)) {
      if (
        /(?:valoare\s+principal|comision|dob[aâ]nd|total\s+r[aă]mas|achitat|pl[aă]tit)/i.test(line)
      ) {
        continue;
      }
      const m = line.match(/^([\d.,]+)\s*(?:lei|ron|eur|usd|gbp|chf)?$/i);
      if (m) {
        headlineTotal = parseBlockAmount(m[1], superscriptCents);
        break;
      }
    }

    let notes = "";
    if (isPartiallyPaid || (partialPaidExplicit !== null && partialPaidExplicit > 0)) {
      const origTotal = round2(principal + interest + fee);
      const paidSoFar =
        partialPaidExplicit ??
        (remainingDue !== null && origTotal > remainingDue ? round2(origTotal - remainingDue) : 0);
      const targetRemaining =
        remainingDue ?? headlineTotal ?? round2(Math.max(0, origTotal - paidSoFar));

      if (paidSoFar > 0 && targetRemaining >= 0) {
        notes = `Partially paid (${paidSoFar.toFixed(2)} paid of ${origTotal.toFixed(2)}: ${principal.toFixed(2)} principal, ${interest.toFixed(2)} interest, ${fee.toFixed(2)} fee)`;
        // Waterfall partial payment across fee -> interest -> principal so remaining sums to targetRemaining
        let leftToApply = paidSoFar;
        const paidFee = Math.min(fee, leftToApply);
        fee = round2(fee - paidFee);
        leftToApply = round2(leftToApply - paidFee);

        const paidInterest = Math.min(interest, leftToApply);
        interest = round2(interest - paidInterest);
        leftToApply = round2(leftToApply - paidInterest);

        const paidPrincipal = Math.min(principal, leftToApply);
        principal = round2(Math.max(0, principal - paidPrincipal));

        const adjustedSum = round2(principal + interest + fee);
        if (Math.abs(adjustedSum - targetRemaining) > 0.02 && targetRemaining > 0) {
          principal = round2(Math.max(0, targetRemaining - interest - fee));
        }
      }
    }

    const total = round2(
      principal + interest + fee > 0
        ? principal + interest + fee
        : (remainingDue ?? headlineTotal ?? 0)
    );
    if (principal === 0 && interest === 0 && fee === 0 && total > 0) {
      principal = total;
    }

    if (total > 0 || isFullyPaid) {
      entries.push({
        installmentNumber,
        parsedDate,
        isPaid: isFullyPaid,
        principalAmount: round2(principal),
        interestAmount: round2(interest),
        feeAmount: round2(fee),
        totalAmount: round2(principal + interest + fee),
        notes,
      });
    }
  }

  if (entries.length === 0) return null;

  // Deduplicate overlapping installment numbers (e.g. from consecutive scrolled screenshots)
  const deduped = new Map<number, (typeof entries)[number]>();
  for (const entry of entries) {
    const existing = deduped.get(entry.installmentNumber);
    if (!existing) {
      deduped.set(entry.installmentNumber, entry);
      continue;
    }
    const existingScore =
      (existing.parsedDate ? 2 : 0) +
      (existing.principalAmount > 0 ? 1 : 0) +
      (existing.interestAmount > 0 ? 1 : 0) +
      (existing.notes ? 1 : 0);
    const nextScore =
      (entry.parsedDate ? 2 : 0) +
      (entry.principalAmount > 0 ? 1 : 0) +
      (entry.interestAmount > 0 ? 1 : 0) +
      (entry.notes ? 1 : 0);
    if (nextScore >= existingScore) {
      deduped.set(entry.installmentNumber, entry);
    }
  }

  const orderedEntries = [...deduped.values()].sort(
    (a, b) => a.installmentNumber - b.installmentNumber
  );
  return { entries: orderedEntries, warnings };
}

function parseTabularSchedule(
  text: string,
  refDate: string
): {
  entries: Array<{
    installmentNumber: number;
    parsedDate: { day: number; month: number; year: number | null } | null;
    rawIsoDate: string | null;
    isPaid: boolean;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    notes: string;
  }>;
  warnings: string[];
} | null {
  const HEADER_CELL_RE =
    /^(#|nr|no|rata|installment|date|data|scadenta|due|principal|capital|dobanda|interest|fee|comision|total|amount|suma|status|stare)/;

  const parsed = parseCsvText(text);
  let headers = parsed.headers;
  let rows = parsed.rows;
  let allRows = headers.length > 0 ? [headers, ...rows] : rows;
  if (allRows.length === 0) return null;

  const singleColCount = allRows.filter((r) => r.length <= 1).length;
  if (singleColCount >= Math.ceil(allRows.length * 0.7)) {
    const spaceRows = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => l.split(/\s{2,}/).map((c) => c.trim()))
      .filter((r) => r.length > 0);
    const multiColRows = spaceRows.filter((r) => r.length >= 3);
    if (multiColRows.length >= 2) {
      const headerIdx = spaceRows.findIndex(
        (r) =>
          r.length >= 3 &&
          r.some((c) => HEADER_CELL_RE.test(stripDiacritics(c).toLowerCase().trim()))
      );
      const tableRows = headerIdx >= 0 ? spaceRows.slice(headerIdx) : multiColRows;
      if (tableRows.length >= 2) {
        headers = tableRows[0];
        rows = tableRows.slice(1);
        allRows = tableRows;
      }
    }
  }

  const headerLower = headers.map((h) => stripDiacritics(h).toLowerCase().trim());
  const looksLikeHeader = headerLower.some((h) => HEADER_CELL_RE.test(h));

  const findCol = (patterns: RegExp[]) =>
    headerLower.findIndex((h) => patterns.some((p) => p.test(h)));

  let dataRows = looksLikeHeader ? rows : allRows;
  if (dataRows.length === 0) return null;

  let numCol = looksLikeHeader ? findCol([/^#$/, /^nr/, /^no$/, /installment/, /rata/]) : -1;
  let dateCol = looksLikeHeader ? findCol([/date/, /data/, /scadent/, /due/]) : -1;
  let principalCol = looksLikeHeader ? findCol([/principal/, /capital/]) : -1;
  let interestCol = looksLikeHeader ? findCol([/interest/, /doband/]) : -1;
  let feeCol = looksLikeHeader ? findCol([/fee/, /comision/, /commission/, /taxa/]) : -1;
  let totalCol = looksLikeHeader ? findCol([/total/, /amount/, /suma/, /payment/, /plata/]) : -1;
  let statusCol = looksLikeHeader ? findCol([/status/, /stare/, /paid/, /achitat/]) : -1;
  let notesCol = looksLikeHeader ? findCol([/note/, /observ/, /desc/]) : -1;

  if (!looksLikeHeader) {
    // Infer headerless CSV: check if first col is date or installment number
    const sample = dataRows[0];
    if (sample.length >= 2) {
      if (/^\d{4}-\d{2}-\d{2}|^\d{1,2}[./-]\d{1,2}[./-]\d{4}/.test(sample[0])) {
        dateCol = 0;
        principalCol = 1;
        interestCol = sample.length >= 3 ? 2 : -1;
        feeCol = sample.length >= 4 ? 3 : -1;
        notesCol = sample.length >= 5 ? 4 : -1;
      } else if (/^\d+$/.test(sample[0]) && sample.length >= 3) {
        numCol = 0;
        dateCol = 1;
        principalCol = 2;
        interestCol = sample.length >= 4 ? 3 : -1;
        feeCol = sample.length >= 5 ? 4 : -1;
      }
    }
  }

  if (dateCol < 0 && principalCol < 0 && totalCol < 0) return null;

  const warnings: string[] = [];
  let missingSplitWarned = false;
  const entries: Array<{
    installmentNumber: number;
    parsedDate: { day: number; month: number; year: number | null } | null;
    rawIsoDate: string | null;
    isPaid: boolean;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    notes: string;
  }> = [];

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    if (row.every((c) => !c.trim())) continue;

    const rawDate = dateCol >= 0 ? row[dateCol]?.trim() ?? "" : "";
    const parsedDate = rawDate ? parseDayMonthText(rawDate) : null;
    const rawIsoDate =
      parsedDate && parsedDate.year
        ? formatDateYmd(parsedDate.year, parsedDate.month, parsedDate.day)
        : null;

    let principal = principalCol >= 0 ? (parseFlexibleNumber(row[principalCol]) ?? 0) : 0;
    const interest = interestCol >= 0 ? (parseFlexibleNumber(row[interestCol]) ?? 0) : 0;
    const fee = feeCol >= 0 ? (parseFlexibleNumber(row[feeCol]) ?? 0) : 0;
    const explicitTotal = totalCol >= 0 ? (parseFlexibleNumber(row[totalCol]) ?? 0) : 0;

    if (principal <= 0 && explicitTotal > 0) {
      const derived = round2(Math.max(0, explicitTotal - interest - fee));
      principal = derived > 0 ? derived : explicitTotal;
      if (principalCol < 0 && interestCol < 0 && !missingSplitWarned) {
        missingSplitWarned = true;
        warnings.push(
          "Source table did not separate principal and interest; assigned payment totals to principal."
        );
      }
    }

    const total = round2(principal + interest + fee);
    if (total <= 0) continue;

    const statusStr = statusCol >= 0 ? stripDiacritics(row[statusCol] ?? "").toLowerCase() : "";
    const isPaid = /\b(paid|achitat|settled|yes|da|true|1)\b/.test(statusStr);
    const installmentNumber =
      numCol >= 0 ? Math.max(1, Math.floor(Number(row[numCol]) || i + 1)) : i + 1;
    const notes = notesCol >= 0 ? (row[notesCol] ?? "").trim() : "";

    entries.push({
      installmentNumber,
      parsedDate,
      rawIsoDate,
      isPaid,
      principalAmount: round2(Math.max(0, principal)),
      interestAmount: round2(Math.max(0, interest)),
      feeAmount: round2(Math.max(0, fee)),
      totalAmount: total,
      notes,
    });
  }

  if (entries.length === 0) return null;
  if (entries.every((e) => !e.rawIsoDate && !e.parsedDate)) {
    warnings.push(`Inferred due dates starting from ${refDate} because no date column was found.`);
  }
  return { entries, warnings };
}

function parseLineFallback(text: string): {
  entries: Array<{
    installmentNumber: number;
    parsedDate: { day: number; month: number; year: number | null } | null;
    isPaid: boolean;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    notes: string;
  }>;
  warnings: string[];
} | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const entries: Array<{
    installmentNumber: number;
    parsedDate: { day: number; month: number; year: number | null } | null;
    isPaid: boolean;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    notes: string;
  }> = [];

  for (const line of lines) {
    const parsedDate = parseDayMonthText(line);
    if (!parsedDate) continue;
    // Strip the matched date before looking for amounts
    const withoutDate = line
      .replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/, " ")
      .replace(/\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b/, " ")
      .replace(/\b\d{1,2}\s+[a-zA-Z]{3,12}(?:\s+\d{4})?\b/, " ");
    const nums = [...withoutDate.matchAll(/\b\d+(?:[.,]\d{1,2})?\b/g)]
      .map((m) => parseFlexibleNumber(m[0]))
      .filter((n): n is number => n !== null && n > 0);
    if (nums.length === 0) continue;

    const principal = nums[0];
    const interest = nums[1] ?? 0;
    const fee = nums[2] ?? 0;
    const isPaid = /\b(paid|achitat|platit|settled)\b/i.test(stripDiacritics(line));

    entries.push({
      installmentNumber: entries.length + 1,
      parsedDate,
      isPaid,
      principalAmount: round2(principal),
      interestAmount: round2(interest),
      feeAmount: round2(fee),
      totalAmount: round2(principal + interest + fee),
      notes: "",
    });
  }

  if (entries.length === 0) return null;
  return { entries, warnings: [] };
}

/**
 * Deterministic heuristic parser for loan installment lists in pasted text, CSVs, or extracted PDF text.
 */
export function parseLoanScheduleHeuristic(
  text: string,
  options?: {
    filename?: string;
    sourceLabel?: string;
    expectedInstallments?: number | null;
    referenceDate?: string;
    fallbackCurrency?: string;
  }
): ParsedLoanScheduleResult {
  const refDate = todayIso(options?.referenceDate);
  const warnings: string[] = [];
  const trimmed = text.trim();

  let rawEntries: Array<{
    installmentNumber: number;
    parsedDate: { day: number; month: number; year: number | null } | null;
    isPaid: boolean;
    principalAmount: number;
    interestAmount: number;
    feeAmount: number;
    totalAmount: number;
    notes: string;
  }> = [];

  const blockResult = parseRomanianOrEnglishBlocks(trimmed, refDate);
  if (blockResult) {
    rawEntries = blockResult.entries;
    warnings.push(...blockResult.warnings);
  } else {
    const tableResult = parseTabularSchedule(trimmed, refDate);
    if (tableResult) {
      rawEntries = tableResult.entries;
      warnings.push(...tableResult.warnings);
    } else {
      const lineResult = parseLineFallback(trimmed);
      if (lineResult) {
        rawEntries = lineResult.entries;
        warnings.push(...lineResult.warnings);
      }
    }
  }

  const { dates, dueDay } = resolveChronologicalDates(
    rawEntries.map((e) => ({ parsedDate: e.parsedDate, isPaid: e.isPaid })),
    refDate
  );

  let installments: ParsedLoanInstallment[] = rawEntries.map((entry, idx) => {
    const dueDate = dates[idx];
    return {
      installmentNumber: idx + 1,
      scheduledDueDate: dueDate,
      principalAmount: entry.principalAmount,
      interestAmount: entry.interestAmount,
      feeAmount: entry.feeAmount,
      totalAmount: round2(entry.principalAmount + entry.interestAmount + entry.feeAmount),
      status: entry.isPaid ? "paid" : "scheduled",
      paidDate: entry.isPaid ? dueDate : null,
      isEstimated: false,
      notes: entry.notes,
    };
  });

  const expanded = expandCollapsedRemainingBalance({
    installments,
    expectedInstallments: options?.expectedInstallments,
    textHint: trimmed,
    dueDay,
  });
  installments = expanded.installments;
  warnings.push(...expanded.warnings);

  const lender = inferLender(trimmed);
  const loanType = inferLoanType(trimmed);
  const currency = inferCurrency(trimmed, options?.fallbackCurrency || "RON");
  const name = inferLoanName(trimmed, options?.filename, lender, loanType);
  const principal = round2(installments.reduce((s, r) => s + r.principalAmount, 0));
  const startDate = installments[0]?.scheduledDueDate ?? refDate;

  return {
    name,
    lender,
    loanType,
    scheduleMode: "custom",
    currency,
    principal,
    annualInterestRate: expanded.impliedApr,
    termMonths: installments.length,
    startDate,
    dueDay,
    notes: options?.filename ? `Imported from ${options.filename}` : "Imported from schedule",
    installments,
    parser: "heuristic",
    aiConfigured: false,
    hasEstimatedRows: expanded.hasEstimatedRows,
    warnings,
    sourceLabel: options?.sourceLabel || options?.filename || "Pasted text",
  };
}

function buildSourceLabel(files: UploadedScheduleFile[], fallback = "Pasted text"): string {
  if (files.length === 0) return fallback;
  if (files.length === 1) return files[0].filename || "Uploaded file";
  const preview = files
    .slice(0, 2)
    .map((f) => f.filename)
    .join(", ");
  const extra = files.length > 2 ? ` +${files.length - 2} more` : "";
  return `${files.length} files (${preview}${extra})`;
}

function buildLoanAiPrompt(
  referenceDate: string,
  expectedInstallments?: number | null,
  knownLenders?: string[],
  existingLoanContext?: ExistingLoanParserContext
): string {
  const knownLendersHint =
    knownLenders && knownLenders.length > 0
      ? `\nKnown lenders already in the user's app (use exact spelling if the document matches one): ${knownLenders.join(", ")}`
      : "";
  const existingContextHint = existingLoanContext
    ? `\nExisting loan being updated:
- Loan name: ${existingLoanContext.name}
- Lender: ${existingLoanContext.lender || "(not specified)"}
- Currency: ${existingLoanContext.currency}
- Due day: ${existingLoanContext.dueDay}
- Start date: ${existingLoanContext.startDate}
Extract EVERY installment row (both past and future) without summarizing or omitting any rows, and leave "notes" as "" unless there is an important remark.`
    : "";
  return `You are a financial loan installment extraction assistant.
Extract the loan metadata and every month-by-month installment into valid JSON ONLY (no markdown fences, no commentary).
Reference date (today): ${referenceDate}
${expectedInstallments ? `User hint - expected total installments: ${expectedInstallments}` : ""}${knownLendersHint}${existingContextHint}

Rules:
1. Support Romanian and English loan schedules (e.g. "Detalii plan de rate", "Rata 1", "Valoare principal", "Comision de acordare credit", "Dobândă", "Total rămas de plată", "Achitat", "Plătit parțial", CSV tables, bank PDFs).
2. Watch carefully for superscript-formatted decimals copied without a decimal point: if you see tokens like "000 lei", "075 lei", "4520 lei" alongside "Achitat: 12,50 lei", those integer tokens are in bani/cents (4520 -> 45.20, 000 -> 0.00, 075 -> 0.75, 24600 -> 246.00). Do NOT divide normal whole amounts by 100 when there is no superscript-cents pattern.
3. For partially paid installments (e.g. "Plătit parțial", "Achitat: 12,50 lei", "Total rămas de plată 34,00 lei"), set status="scheduled", set principalAmount/interestAmount/feeAmount to the remaining unpaid portion summing to the remaining due amount, and explain the original amounts & partial payment in notes.
4. For dates missing a year (e.g. "Plătit la 12 Oct", "15 Iun"), infer the year chronologically relative to ${referenceDate} so paid installments are <= ${referenceDate}, and step future unpaid installments forward month by month on the inferred dueDay.
5. IMPORTANT: If the final unpaid installment collapses the entire remaining principal into one huge lump sum (e.g., after small monthly payments of ~12-30, the final row shows 240.00 principal + 6.00 interest), expand that lump sum into estimated monthly reducing-balance installments using the implied monthly interest rate (nextInterest / remainingPrincipal) and either the user's expected total installments (${expectedInstallments ?? "auto-infer from totalPrincipal / initialPrincipal, snapping to common terms like 6, 12, 18, 24, 36"}). Mark those estimated rows with "isEstimated": true and add an explanatory message in "warnings".
6. Multiple uploaded images or documents may represent consecutive pages or overlapping screenshots of the same loan schedule. Combine all installments across all files in chronological / installmentNumber order and deduplicate any overlapping rows shown at the boundary between screenshots.

Schema:
{
  "name": "string (descriptive loan name)",
  "lender": "string (bank or BNPL provider if detectable, else empty string)",
  "loanType": "mortgage | personal | auto | shopping | other",
  "currency": "3-letter ISO code (use RON for lei)",
  "annualInterestRate": number,
  "dueDay": integer 1..31,
  "notes": "string",
  "warnings": ["string"],
  "fieldConfidence": {
    "lender": "high | medium | low",
    "loanType": "high | medium | low",
    "currency": "high | medium | low",
    "annualInterestRate": "high | medium | low",
    "dueDay": "high | medium | low"
  },
  "installments": [
    {
      "installmentNumber": integer starting at 1,
      "scheduledDueDate": "YYYY-MM-DD",
      "principalAmount": number,
      "interestAmount": number,
      "feeAmount": number,
      "status": "paid | scheduled",
      "paidDate": "YYYY-MM-DD or null",
      "isEstimated": boolean,
      "notes": "string"
    }
  ]
}`;
}

function normalizeConfidenceValue(val: unknown): FieldConfidence | undefined {
  const s = typeof val === "string" ? val.trim().toLowerCase() : "";
  if (s === "high" || s === "medium" || s === "low") return s;
  return undefined;
}

function normalizeAiLoanPayload(
  raw: Record<string, unknown>,
  provider: "gemini" | "openai" | "self_hosted",
  options: {
    filename?: string;
    sourceLabel?: string;
    expectedInstallments?: number | null;
    referenceDate: string;
    rawTextHint?: string;
    fallbackCurrency?: string;
  }
): ParsedLoanScheduleResult {
  const refDate = options.referenceDate;
  const rawInstallments = Array.isArray(raw.installments) ? raw.installments : [];
  const warnings: string[] = Array.isArray(raw.warnings)
    ? raw.warnings.map((w) => String(w ?? "").trim()).filter(Boolean)
    : [];

  const preliminary: ParsedLoanInstallment[] = rawInstallments
    .map((item, idx) => {
      const rec = (item ?? {}) as Record<string, unknown>;
      const principalAmount = round2(Math.max(0, Number(rec.principalAmount ?? rec.principal) || 0));
      const interestAmount = round2(Math.max(0, Number(rec.interestAmount ?? rec.interest) || 0));
      const feeAmount = round2(Math.max(0, Number(rec.feeAmount ?? rec.fee) || 0));
      const totalAmount = round2(principalAmount + interestAmount + feeAmount);
      const isPaid = String(rec.status ?? "").toLowerCase() === "paid";
      const dueDate = isoDateValid(String(rec.scheduledDueDate ?? "")) ?? "";
      const paidDate = isPaid ? (isoDateValid(String(rec.paidDate ?? "")) ?? (dueDate || null)) : null;

      return {
        installmentNumber: Math.max(1, Math.floor(Number(rec.installmentNumber) || idx + 1)),
        scheduledDueDate: dueDate,
        principalAmount,
        interestAmount,
        feeAmount,
        totalAmount,
        status: isPaid ? ("paid" as const) : ("scheduled" as const),
        paidDate,
        isEstimated: Boolean(rec.isEstimated),
        notes: String(rec.notes ?? "").trim(),
      };
    })
    .filter((r) => r.totalAmount > 0 || r.status === "paid");

  const knownDates = preliminary.map((r) => r.scheduledDueDate).filter(Boolean);
  const dueDay =
    Number(raw.dueDay) >= 1 && Number(raw.dueDay) <= 31
      ? Math.floor(Number(raw.dueDay))
      : inferDueDayFromDates(knownDates);

  // Fill any missing dates sequentially
  for (let i = 0; i < preliminary.length; i++) {
    if (!preliminary[i].scheduledDueDate) {
      if (i > 0 && preliminary[i - 1].scheduledDueDate) {
        preliminary[i].scheduledDueDate = addMonthsExact(preliminary[i - 1].scheduledDueDate, 1, dueDay);
      } else {
        preliminary[i].scheduledDueDate = computeDueDate(refDate, i, dueDay);
      }
    }
    if (preliminary[i].status === "paid" && !preliminary[i].paidDate) {
      preliminary[i].paidDate = preliminary[i].scheduledDueDate;
    }
    preliminary[i].installmentNumber = i + 1;
  }

  const expanded = expandCollapsedRemainingBalance({
    installments: preliminary,
    expectedInstallments: options.expectedInstallments,
    textHint: options.rawTextHint,
    dueDay,
  });
  const installments = expanded.installments;
  for (const w of expanded.warnings) {
    if (!warnings.includes(w)) warnings.push(w);
  }

  const hasEstimatedRows = expanded.hasEstimatedRows || installments.some((r) => r.isEstimated);
  const rawLoanType = String(raw.loanType ?? "personal").toLowerCase() as LoanType;
  const loanType: LoanType = VALID_LOAN_TYPES.includes(rawLoanType) ? rawLoanType : "personal";
  const rawCurrencyStr = String(raw.currency ?? "").trim().toUpperCase();
  const currency =
    rawCurrencyStr === "LEI" ? "RON" : rawCurrencyStr || options.fallbackCurrency || "RON";
  const lenderStr = String(raw.lender ?? "").trim();
  const principal = round2(installments.reduce((s, r) => s + r.principalAmount, 0));
  const apr = round2(Math.max(0, Number(raw.annualInterestRate) || expanded.impliedApr || 0));

  const rawConf =
    raw.fieldConfidence && typeof raw.fieldConfidence === "object"
      ? (raw.fieldConfidence as Record<string, unknown>)
      : {};
  const fieldConfidence: LoanFieldConfidence = {
    lender: normalizeConfidenceValue(rawConf.lender) ?? (lenderStr ? "medium" : "low"),
    loanType:
      normalizeConfidenceValue(rawConf.loanType) ??
      (VALID_LOAN_TYPES.includes(rawLoanType) && rawLoanType !== "personal" ? "medium" : "low"),
    currency: normalizeConfidenceValue(rawConf.currency) ?? (rawCurrencyStr ? "high" : "low"),
    annualInterestRate:
      normalizeConfidenceValue(rawConf.annualInterestRate) ??
      (Number.isFinite(Number(raw.annualInterestRate)) ? "medium" : "low"),
    dueDay:
      normalizeConfidenceValue(rawConf.dueDay) ??
      (Number(raw.dueDay) >= 1 && Number(raw.dueDay) <= 31
        ? "high"
        : knownDates.length > 0
          ? "medium"
          : "low"),
  };

  return {
    name: String(raw.name ?? "").trim() || inferLoanName(options.rawTextHint ?? "", options.filename, lenderStr, loanType),
    lender: lenderStr,
    loanType,
    scheduleMode: "custom",
    currency,
    principal,
    annualInterestRate: apr,
    termMonths: installments.length,
    startDate: installments[0]?.scheduledDueDate ?? refDate,
    dueDay,
    notes: String(raw.notes ?? "").trim(),
    installments,
    parser: provider,
    aiConfigured: true,
    hasEstimatedRows,
    warnings,
    sourceLabel: options.sourceLabel || options.filename || "Pasted text",
    fieldConfidence,
  };
}

function isImageMime(mimeType: string, filename?: string): boolean {
  if (mimeType.startsWith("image/")) return true;
  return /\.(png|jpe?g|webp|gif|bmp|heic)$/i.test(filename ?? "");
}

function isPdfMime(mimeType: string, filename?: string): boolean {
  if (mimeType === "application/pdf") return true;
  return /\.pdf$/i.test(filename ?? "");
}

/**
 * Parses a pasted loan schedule or one or more uploaded documents (PDF, CSV, TXT, or screenshots)
 * using configured AI (Gemini or OpenAI) with deterministic heuristic fallback.
 */
export async function parseLoanScheduleWithAi(
  db: DbClient,
  input: {
    budgetId?: string;
    userId?: string;
    text?: string;
    fileBytes?: Uint8Array;
    filename?: string;
    mimeType?: string;
    files?: UploadedScheduleFile[];
    expectedInstallments?: number | null;
    referenceDate?: string;
    existingLoanContext?: ExistingLoanParserContext;
  }
): Promise<ParsedLoanScheduleResult> {
  const refDate = todayIso(input.referenceDate);
  const pastedText = (input.text ?? "").trim();

  const uploadedFiles: UploadedScheduleFile[] = [];
  if (Array.isArray(input.files) && input.files.length > 0) {
    for (const f of input.files) {
      if (f.bytes && f.bytes.length > 0) {
        uploadedFiles.push({
          bytes: f.bytes,
          filename: f.filename?.trim() || `file_${uploadedFiles.length + 1}`,
          mimeType: (f.mimeType ?? "").trim().toLowerCase(),
        });
      }
    }
  } else if (input.fileBytes && input.fileBytes.length > 0) {
    uploadedFiles.push({
      bytes: input.fileBytes,
      filename: input.filename?.trim() || "schedule",
      mimeType: (input.mimeType ?? "").trim().toLowerCase(),
    });
  }

  const primaryFilename = uploadedFiles.length === 1 ? uploadedFiles[0].filename : undefined;
  const sourceLabel = buildSourceLabel(uploadedFiles, "Pasted text");

  const preparedFiles = uploadedFiles.map((f) => {
    const mime = f.mimeType ?? "";
    const isPdf = isPdfMime(mime, f.filename);
    const isImage = isImageMime(mime, f.filename);
    let extractedText = "";
    if (isPdf) {
      extractedText = extractPdfText(f.bytes);
    } else if (!isImage) {
      extractedText = new TextDecoder("utf-8").decode(f.bytes).trim();
    }
    return {
      ...f,
      mimeType: mime,
      isPdf,
      isImage,
      extractedText,
    };
  });

  const hasAnyPdf = preparedFiles.some((f) => f.isPdf);
  const hasAnyImage = preparedFiles.some((f) => f.isImage);
  const extractedDocTexts = preparedFiles.map((f) => f.extractedText).filter(Boolean);
  const combinedText = [pastedText, ...extractedDocTexts].filter(Boolean).join("\n\n").trim();

  const geminiKey = (await getSetting(db, "gemini_api_key")) || process.env.GEMINI_API_KEY;
  const geminiModel =
    (await getSetting(db, "gemini_model")) || process.env.GEMINI_MODEL || "gemini-2.5-flash";

  const openaiKey = (await getSetting(db, "openai_api_key")) || process.env.OPENAI_API_KEY;
  const openaiBaseUrl =
    (await getSetting(db, "openai_base_url")) ||
    process.env.OPENAI_BASE_URL ||
    "https://api.openai.com/v1";
  const openaiModel =
    (await getSetting(db, "openai_model")) || process.env.OPENAI_MODEL || "gpt-4o-mini";

  const selfHostedBaseUrl =
    (await getSetting(db, "self_hosted_base_url")) || process.env.SELF_HOSTED_BASE_URL || "";
  const selfHostedApiKey =
    (await getSetting(db, "self_hosted_api_key")) || process.env.SELF_HOSTED_API_KEY || "";
  const selfHostedModel =
    (await getSetting(db, "self_hosted_model")) || process.env.SELF_HOSTED_MODEL || "";
  const hasSelfHostedConfig = Boolean(selfHostedBaseUrl && selfHostedModel);

  const preferred =
    (await getSetting(db, "ai_provider")) ||
    (geminiKey ? "gemini" : openaiKey ? "openai" : hasSelfHostedConfig ? "self_hosted" : "");

  const knownLenders = await getKnownLenders(db, 15, input.budgetId);
  const prompt = buildLoanAiPrompt(
    refDate,
    input.expectedInstallments,
    knownLenders,
    input.existingLoanContext
  );
  let aiError: string | null = null;

  // Try Gemini first if configured & preferred (supports native PDF + multiple images via inline_data)
  if ((preferred === "gemini" || (!openaiKey && geminiKey)) && geminiKey) {
    try {
      const parts: Array<Record<string, unknown>> = [{ text: prompt }];
      if (pastedText) {
        parts.push({ text: `Pasted schedule text:\n${pastedText}` });
      }
      for (const [idx, f] of preparedFiles.entries()) {
        if (f.isPdf || f.isImage) {
          if (preparedFiles.length > 1) {
            parts.push({ text: `File ${idx + 1} (${f.filename}):` });
          }
          const inlineMime = f.isPdf ? "application/pdf" : f.mimeType || "image/png";
          parts.push({
            inline_data: {
              mime_type: inlineMime,
              data: Buffer.from(f.bytes).toString("base64"),
            },
          });
        } else if (f.extractedText) {
          parts.push({
            text: `Uploaded file ${idx + 1} (${f.filename}):\n${f.extractedText}`,
          });
        }
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        geminiModel
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.1,
            maxOutputTokens: 65536,
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini API returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };
      await recordAiUsage(db, {
        userId: input.userId,
        budgetId: input.budgetId,
        provider: "gemini",
        model: geminiModel,
        feature: "loan_schedule",
        promptTokens: data.usageMetadata?.promptTokenCount,
        completionTokens: data.usageMetadata?.candidatesTokenCount,
        totalTokens: data.usageMetadata?.totalTokenCount,
        status: "success",
        rateLimits: extractRateLimitHeaders(res.headers),
      });
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      const parsed = JSON.parse(stripJsonFences(rawText)) as Record<string, unknown>;
      const normalized = normalizeAiLoanPayload(parsed, "gemini", {
        filename: primaryFilename,
        sourceLabel,
        expectedInstallments: input.expectedInstallments,
        referenceDate: refDate,
        rawTextHint: combinedText,
        fallbackCurrency: input.existingLoanContext?.currency,
      });
      if (normalized.installments.length > 0) {
        if (input.existingLoanContext) return normalized;
        return applyLoanLearning(db, normalized, {
          fieldConfidence: normalized.fieldConfidence,
          budgetId: input.budgetId,
        });
      }
      aiError = "AI returned 0 installments";
    } catch (err) {
      aiError = err instanceof Error ? err.message : "Gemini extraction failed";
      await recordAiUsage(db, {
        userId: input.userId,
        budgetId: input.budgetId,
        provider: "gemini",
        model: geminiModel,
        feature: "loan_schedule",
        status: "error",
        errorMessage: aiError,
      });
    }
  }

  // Try OpenAI if configured
  if ((preferred === "openai" || (!geminiKey && openaiKey)) && openaiKey) {
    try {
      const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
      if (pastedText) {
        content.push({ type: "text", text: `Pasted schedule text:\n${pastedText}` });
      }
      let hasVisionOrTextContent = Boolean(pastedText);
      for (const [idx, f] of preparedFiles.entries()) {
        if (f.isImage) {
          hasVisionOrTextContent = true;
          const imageMime = f.mimeType || "image/png";
          if (preparedFiles.length > 1) {
            content.push({ type: "text", text: `Image ${idx + 1} (${f.filename}):` });
          }
          content.push({
            type: "image_url",
            image_url: {
              url: `data:${imageMime};base64,${Buffer.from(f.bytes).toString("base64")}`,
            },
          });
        } else if (f.extractedText) {
          hasVisionOrTextContent = true;
          content.push({
            type: "text",
            text: `Uploaded file ${idx + 1} (${f.filename}):\n${f.extractedText}`,
          });
        }
      }

      if (!hasVisionOrTextContent && hasAnyPdf) {
        throw new Error(
          "Could not extract text from scanned PDF for OpenAI text input. Try Gemini or copy-paste the schedule text."
        );
      }

      const res = await fetch(`${openaiBaseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model: openaiModel,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content }],
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`OpenAI API returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };
      await recordAiUsage(db, {
        userId: input.userId,
        budgetId: input.budgetId,
        provider: "openai",
        model: openaiModel,
        feature: "loan_schedule",
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens,
        status: "success",
        rateLimits: extractRateLimitHeaders(res.headers),
      });
      const rawText = data.choices?.[0]?.message?.content ?? "";
      const parsed = JSON.parse(stripJsonFences(rawText)) as Record<string, unknown>;
      const normalized = normalizeAiLoanPayload(parsed, "openai", {
        filename: primaryFilename,
        sourceLabel,
        expectedInstallments: input.expectedInstallments,
        referenceDate: refDate,
        rawTextHint: combinedText,
        fallbackCurrency: input.existingLoanContext?.currency,
      });
      if (normalized.installments.length > 0) {
        if (input.existingLoanContext) return normalized;
        return applyLoanLearning(db, normalized, {
          fieldConfidence: normalized.fieldConfidence,
          budgetId: input.budgetId,
        });
      }
      aiError = "AI returned 0 installments";
    } catch (err) {
      aiError = err instanceof Error ? err.message : "OpenAI extraction failed";
      await recordAiUsage(db, {
        userId: input.userId,
        budgetId: input.budgetId,
        provider: "openai",
        model: openaiModel,
        feature: "loan_schedule",
        status: "error",
        errorMessage: aiError,
      });
    }
  }

  // Try Self-Hosted OpenAI-compatible server if configured
  if (
    (preferred === "self_hosted" || (!geminiKey && !openaiKey && hasSelfHostedConfig)) &&
    hasSelfHostedConfig
  ) {
    try {
      const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
      if (pastedText) {
        content.push({ type: "text", text: `Pasted schedule text:\n${pastedText}` });
      }
      let hasVisionOrTextContent = Boolean(pastedText);
      for (const [idx, f] of preparedFiles.entries()) {
        if (f.isImage) {
          hasVisionOrTextContent = true;
          const imageMime = f.mimeType || "image/png";
          if (preparedFiles.length > 1) {
            content.push({ type: "text", text: `Image ${idx + 1} (${f.filename}):` });
          }
          content.push({
            type: "image_url",
            image_url: {
              url: `data:${imageMime};base64,${Buffer.from(f.bytes).toString("base64")}`,
            },
          });
        } else if (f.extractedText) {
          hasVisionOrTextContent = true;
          content.push({
            type: "text",
            text: `Uploaded file ${idx + 1} (${f.filename}):\n${f.extractedText}`,
          });
        }
      }

      if (!hasVisionOrTextContent && hasAnyPdf) {
        throw new Error(
          "Could not extract text from scanned PDF for self-hosted text input. Try pasting text or uploading screenshots."
        );
      }

      const { chatCompletionsUrl } = resolveSelfHostedUrls(selfHostedBaseUrl);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (selfHostedApiKey) {
        headers.Authorization = `Bearer ${selfHostedApiKey}`;
      }

      let res = await fetch(chatCompletionsUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: selfHostedModel,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content }],
        }),
      });

      if (res.status === 400 || res.status === 422) {
        res = await fetch(chatCompletionsUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: selfHostedModel,
            temperature: 0.1,
            messages: [{ role: "user", content }],
          }),
        });
      }

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Self-hosted AI returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };
      await recordAiUsage(db, {
        userId: input.userId,
        budgetId: input.budgetId,
        provider: "self_hosted",
        model: selfHostedModel,
        feature: "loan_schedule",
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens,
        status: "success",
        rateLimits: extractRateLimitHeaders(res.headers),
      });
      const rawText = data.choices?.[0]?.message?.content ?? "";
      const parsed = JSON.parse(stripJsonFences(rawText)) as Record<string, unknown>;
      const normalized = normalizeAiLoanPayload(parsed, "self_hosted", {
        filename: primaryFilename,
        sourceLabel,
        expectedInstallments: input.expectedInstallments,
        referenceDate: refDate,
        rawTextHint: combinedText,
        fallbackCurrency: input.existingLoanContext?.currency,
      });
      if (normalized.installments.length > 0) {
        if (input.existingLoanContext) return normalized;
        return applyLoanLearning(db, normalized, {
          fieldConfidence: normalized.fieldConfidence,
          budgetId: input.budgetId,
        });
      }
      aiError = "AI returned 0 installments";
    } catch (err) {
      aiError = err instanceof Error ? err.message : "Self-hosted extraction failed";
      await recordAiUsage(db, {
        userId: input.userId,
        budgetId: input.budgetId,
        provider: "self_hosted",
        model: selfHostedModel,
        feature: "loan_schedule",
        status: "error",
        errorMessage: aiError,
      });
    }
  }

  const aiConfigured = Boolean(geminiKey || openaiKey || hasSelfHostedConfig);

  // Heuristic fallback for text / CSV / extracted PDF text
  if (combinedText.length > 0) {
    const heuristic = parseLoanScheduleHeuristic(combinedText, {
      filename: primaryFilename,
      sourceLabel,
      expectedInstallments: input.expectedInstallments,
      referenceDate: refDate,
      fallbackCurrency: input.existingLoanContext?.currency,
    });
    heuristic.aiConfigured = aiConfigured;
    if (aiError) {
      heuristic.warnings.unshift(
        `AI extraction fell back to smart parser (${aiError}). Please review the prefilled rows.`
      );
    } else if (!aiConfigured) {
      heuristic.warnings.push(
        "Parsed locally without an AI API key. Configure GEMINI_API_KEY or OPENAI_API_KEY in Settings for scanned PDFs/images or unstructured documents."
      );
    }
    if (heuristic.installments.length > 0) {
      if (input.existingLoanContext) return heuristic;
      return applyLoanLearning(db, heuristic, {
        budgetId: input.budgetId,
        fieldConfidence: {
          lender: heuristic.lender ? "medium" : "low",
          loanType: heuristic.loanType === "personal" ? "low" : "medium",
          currency: heuristic.currency ? "high" : "low",
          dueDay: heuristic.hasEstimatedRows ? "low" : "medium",
        },
      });
    }
    return heuristic;
  }

  // No extractable text (e.g. images or scanned PDFs without AI key)
  const emptyReason = !aiConfigured
    ? hasAnyImage || hasAnyPdf
      ? "No AI API key is configured to read images or scanned PDFs. Add GEMINI_API_KEY or OPENAI_API_KEY in Settings, or copy-paste the schedule text."
      : "No readable text found in the provided input."
    : aiError || "Could not extract any installments from the uploaded documents.";

  return {
    name: input.existingLoanContext?.name || inferLoanName("", primaryFilename, "", "personal"),
    lender: input.existingLoanContext?.lender || "",
    loanType: "personal",
    scheduleMode: "custom",
    currency: input.existingLoanContext?.currency || "RON",
    principal: 0,
    annualInterestRate: 0,
    termMonths: 0,
    startDate: refDate,
    dueDay: 15,
    notes: "",
    installments: [],
    parser: "heuristic",
    aiConfigured,
    hasEstimatedRows: false,
    warnings: [emptyReason],
    sourceLabel,
  };
}
