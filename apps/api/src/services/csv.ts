import { round2 } from "./currency";

export interface ParsedCsv {
  delimiter: string;
  headers: string[];
  rows: string[][];
}

export interface ColumnMapping {
  date: number;
  description: number;
  amount: number; // single signed or unsigned amount column (-1 if split debit/credit)
  debit: number;
  credit: number;
  currency: number;
  settledRon: number;
  originalAmount: number;
  originalCurrency: number;
  feeRon: number;
}

export interface NormalizedBankRow {
  bookingDate: string;
  description: string;
  direction: "debit" | "credit";
  settledRon: number;
  originalAmount: number | null;
  originalCurrency: string;
  feeRon: number;
  isFeeEntry: boolean;
  raw: Record<string, string>;
}

/** Detects the most likely delimiter from the header/first lines of a CSV. */
export function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  const candidates = [",", ";", "\t"];
  let best = ",";
  let bestCount = -1;
  for (const delim of candidates) {
    const count = firstLine.split(delim).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

/** Parses CSV text supporting quoted values, escaped quotes, and custom delimiters. */
export function parseCsvText(input: string, forcedDelimiter?: string): ParsedCsv {
  const cleaned = input.replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    return { delimiter: ",", headers: [], rows: [] };
  }

  const delimiter = forcedDelimiter || detectDelimiter(cleaned);
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) records.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) records.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c.length > 0)) records.push(row);

  if (records.length === 0) {
    return { delimiter, headers: [], rows: [] };
  }

  const [headers, ...rows] = records;
  return { delimiter, headers, rows };
}

/** Parses European/Romanian and US number formats into a JS number. */
export function parseFlexibleNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  let cleaned = raw
    .replace(/\s+/g, "")
    .replace(/[A-Z]{3}/gi, "")
    .replace(/lei/gi, "")
    .replace(/[€$£]/g, "")
    .trim();

  if (!cleaned) return null;

  // Handle parentheses negative like (120.50)
  let negative = false;
  if (cleaned.startsWith("(") && cleaned.endsWith(")")) {
    negative = true;
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.startsWith("-")) {
    negative = true;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith("+")) {
    cleaned = cleaned.slice(1);
  }

  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");

  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // 1.234,56 -> 1234.56
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      // 1,234.56 -> 1234.56
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (lastComma > -1) {
    const decimals = cleaned.length - lastComma - 1;
    if (decimals <= 2) {
      cleaned = cleaned.replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  }

  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return negative ? -num : num;
}

/** Normalizes common bank date formats (YYYY-MM-DD, DD.MM.YYYY, DD/MM/YYYY) to YYYY-MM-DD. */
export function normalizeDate(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return new Date().toISOString().slice(0, 10);

  const isoMatch = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  const euMatch = value.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (euMatch) {
    const [, d, m, y] = euMatch;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }

  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return new Date().toISOString().slice(0, 10);
}

/** Infers column indices from header names (English + Romanian bank statements). */
export function inferColumnMapping(headers: string[]): ColumnMapping {
  const lower = headers.map((h) => h.toLowerCase().trim());
  const findIdx = (patterns: RegExp[]) =>
    lower.findIndex((h) => patterns.some((p) => p.test(h)));

  return {
    date: Math.max(0, findIdx([/date/, /data/, /booking/, /zi/, /completed/])),
    description: Math.max(
      0,
      findIdx([/desc/, /detalii/, /merchant/, /beneficiar/, /narrative/, /explicat/, /memo/])
    ),
    amount: findIdx([/^amount$/, /^suma$/, /^valoare$/, /^value$/]),
    debit: findIdx([/debit/, /iesiri/, /outflow/, /plata/, /cheltu/]),
    credit: findIdx([/credit/, /intrari/, /inflow/, /incas/]),
    currency: findIdx([/^currency$/, /^valuta$/, /^moneda$/, /^ccy$/]),
    settledRon: findIdx([/ron/, /settled/, /lei/, /amount.?ron/, /suma.?ron/]),
    originalAmount: findIdx([/orig.*amount/, /foreign.*amount/, /suma.?valuta/]),
    originalCurrency: findIdx([/orig.*curr/, /foreign.*curr/, /valuta.?orig/]),
    feeRon: findIdx([/fee/, /comision/, /commission/, /taxa/]),
  };
}

/** Extracts foreign currency amount/code hints from bank descriptions (e.g. "EUR 42.50" or "42,50 USD"). */
export function extractForeignCurrencyHint(description: string): {
  amount: number;
  currency: string;
} | null {
  const prefixMatch = description.match(/\b(EUR|USD|GBP|CHF|PLN|HUF|BGN)\s+(\d+(?:[.,]\d{1,2})?)\b/i);
  if (prefixMatch) {
    const amount = parseFlexibleNumber(prefixMatch[2]);
    if (amount && amount > 0) {
      return { amount: round2(amount), currency: prefixMatch[1].toUpperCase() };
    }
  }

  const suffixMatch = description.match(/\b(\d+(?:[.,]\d{1,2})?)\s*(EUR|USD|GBP|CHF|PLN|HUF|BGN)\b/i);
  if (suffixMatch) {
    const amount = parseFlexibleNumber(suffixMatch[1]);
    if (amount && amount > 0) {
      return { amount: round2(amount), currency: suffixMatch[2].toUpperCase() };
    }
  }

  return null;
}

export function looksLikeFeeDescription(description: string): boolean {
  return /\b(comision|commission|fee|taxa|fx\s*markup|admin\s*fee|card\s*fee|atm\s*fee)\b/i.test(
    description
  );
}

/** Converts parsed CSV rows into normalized bank entries using the provided or inferred mapping. */
export function normalizeBankRows(
  parsed: ParsedCsv,
  overrideMapping?: Partial<ColumnMapping>
): NormalizedBankRow[] {
  const mapping: ColumnMapping = {
    ...inferColumnMapping(parsed.headers),
    ...overrideMapping,
  };

  const results: NormalizedBankRow[] = [];

  for (const row of parsed.rows) {
    const rawObj: Record<string, string> = {};
    parsed.headers.forEach((h, i) => {
      rawObj[h || `col_${i}`] = row[i] ?? "";
    });

    const bookingDate = normalizeDate(row[mapping.date]);
    const description = (row[mapping.description] ?? "").trim() || "Bank transaction";

    let direction: "debit" | "credit" = "debit";
    let baseAmount: number | null = null;

    if (mapping.debit >= 0 || mapping.credit >= 0) {
      const debitVal = mapping.debit >= 0 ? parseFlexibleNumber(row[mapping.debit]) : null;
      const creditVal = mapping.credit >= 0 ? parseFlexibleNumber(row[mapping.credit]) : null;
      if (creditVal !== null && Math.abs(creditVal) > 0) {
        direction = "credit";
        baseAmount = Math.abs(creditVal);
      } else if (debitVal !== null && Math.abs(debitVal) > 0) {
        direction = "debit";
        baseAmount = Math.abs(debitVal);
      }
    }

    if (baseAmount === null && mapping.amount >= 0) {
      const amtVal = parseFlexibleNumber(row[mapping.amount]);
      if (amtVal !== null && amtVal !== 0) {
        direction = amtVal < 0 ? "debit" : "credit";
        baseAmount = Math.abs(amtVal);
      }
    }

    const settledColVal =
      mapping.settledRon >= 0 ? parseFlexibleNumber(row[mapping.settledRon]) : null;
    if (baseAmount === null && settledColVal !== null && settledColVal !== 0) {
      direction = settledColVal < 0 ? "debit" : "credit";
      baseAmount = Math.abs(settledColVal);
    }

    if (baseAmount === null || baseAmount === 0) {
      continue;
    }

    const settledRon =
      settledColVal !== null && settledColVal !== 0
        ? round2(Math.abs(settledColVal))
        : round2(baseAmount);

    const rowCurrency =
      mapping.currency >= 0 && row[mapping.currency]
        ? row[mapping.currency].trim().toUpperCase()
        : "RON";

    let originalCurrency =
      mapping.originalCurrency >= 0 && row[mapping.originalCurrency]
        ? row[mapping.originalCurrency].trim().toUpperCase()
        : rowCurrency;

    let originalAmount =
      mapping.originalAmount >= 0
        ? parseFlexibleNumber(row[mapping.originalAmount])
        : null;

    if (originalAmount !== null) {
      originalAmount = round2(Math.abs(originalAmount));
    } else if (rowCurrency !== "RON") {
      originalAmount = round2(baseAmount);
    }

    // Fallback: parse FX hints from description (e.g. "POS WIEN EUR 42.50")
    if (!originalAmount || originalCurrency === "RON") {
      const hint = extractForeignCurrencyHint(description);
      if (hint) {
        originalAmount = hint.amount;
        originalCurrency = hint.currency;
      }
    }

    const feeRaw = mapping.feeRon >= 0 ? parseFlexibleNumber(row[mapping.feeRon]) : null;
    const feeRon = feeRaw ? round2(Math.abs(feeRaw)) : 0;

    results.push({
      bookingDate,
      description,
      direction,
      settledRon,
      originalAmount,
      originalCurrency: originalCurrency || "RON",
      feeRon,
      isFeeEntry: direction === "debit" && looksLikeFeeDescription(description),
      raw: rawObj,
    });
  }

  return results;
}
