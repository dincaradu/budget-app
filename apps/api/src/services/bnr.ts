import type { DbClient } from "../db";
import { round6 } from "./currency";

export const BNR_DAILY_URL = "https://curs.bnr.ro/nbrfxrates.xml";
export const BNR_10DAYS_URL = "https://curs.bnr.ro/nbrfxrates10days.xml";

export function bnrYearUrl(year: number): string {
  return `https://curs.bnr.ro/files/xml/years/nbrfxrates${year}.xml`;
}

export type BnrSyncMode = "daily" | "10days" | "year";

export interface BnrParsedRate {
  currency: string;
  rawValue: number;
  multiplier: number;
  rateToRon: number;
}

export interface BnrCube {
  date: string;
  rates: BnrParsedRate[];
}

export interface ParsedBnrFeed {
  publishingDate: string | null;
  cubes: BnrCube[];
}

export interface BnrSyncResult {
  mode: BnrSyncMode;
  year: number | null;
  cubesProcessed: number;
  ratesUpserted: number;
  latestDate: string;
  currenciesCount: number;
  syncedAt: string;
}

export interface BnrSyncStatus {
  lastSyncAt: string | null;
  latestRateDate: string | null;
  historyDaysCount: number;
  historyRecordsCount: number;
  currenciesCount: number;
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrText)) !== null) {
    attrs[match[1]] = match[2] ?? match[3] ?? "";
  }
  return attrs;
}

/**
 * Parses a BNR XML exchange rates document (daily, 10-day, or annual archive).
 * Handles `<Rate currency="HUF" multiplier="100">` by normalizing to 1-unit RON rates.
 */
export function parseBnrXml(xml: string): ParsedBnrFeed {
  const pubMatch = /<PublishingDate>\s*([^<\s]+)\s*<\/PublishingDate>/i.exec(xml);
  const publishingDate = pubMatch ? pubMatch[1].trim() : null;

  const cubeMap = new Map<string, Map<string, BnrParsedRate>>();
  const cubeRegex = /<Cube\b([^>]*)>([\s\S]*?)<\/Cube>/gi;
  let cubeMatch: RegExpExecArray | null;

  while ((cubeMatch = cubeRegex.exec(xml)) !== null) {
    const cubeAttrs = parseAttributes(cubeMatch[1]);
    const date = (cubeAttrs.date ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      continue;
    }

    const rateBody = cubeMatch[2];
    let ratesForDay = cubeMap.get(date);
    if (!ratesForDay) {
      ratesForDay = new Map<string, BnrParsedRate>();
      cubeMap.set(date, ratesForDay);
    }

    const rateRegex = /<Rate\b([^>]*)>([^<]*)<\/Rate>/gi;
    let rateMatch: RegExpExecArray | null;
    while ((rateMatch = rateRegex.exec(rateBody)) !== null) {
      const rateAttrs = parseAttributes(rateMatch[1]);
      const currency = (rateAttrs.currency ?? "").trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) continue;

      const rawValue = Number(rateMatch[2].trim().replace(",", "."));
      if (!Number.isFinite(rawValue) || rawValue <= 0) continue;

      const parsedMultiplier = rateAttrs.multiplier ? Number(rateAttrs.multiplier) : 1;
      const multiplier =
        Number.isFinite(parsedMultiplier) && parsedMultiplier > 0
          ? Math.round(parsedMultiplier)
          : 1;

      const rateToRon = round6(rawValue / multiplier);
      if (!Number.isFinite(rateToRon) || rateToRon <= 0) continue;

      ratesForDay.set(currency, {
        currency,
        rawValue,
        multiplier,
        rateToRon,
      });
    }
  }

  const cubes: BnrCube[] = Array.from(cubeMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, rates]) => ({
      date,
      rates: Array.from(rates.values()),
    }))
    .filter((cube) => cube.rates.length > 0);

  return { publishingDate, cubes };
}

async function upsertSetting(db: DbClient, key: string, value: string, now: string): Promise<void> {
  await db.execute(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, now]
  );
}

/**
 * Fetches exchange rates from the public BNR XML feeds, stores full daily history
 * in `fx_rate_history`, and updates `fx_rates` when the fetched cube is at least as recent.
 */
export async function syncBnrRates(
  db: DbClient,
  options?: {
    mode?: BnrSyncMode;
    year?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<BnrSyncResult> {
  const mode: BnrSyncMode = options?.mode ?? "10days";
  const maxYear = new Date().getFullYear() + 1;
  let url: string;
  let resolvedYear: number | null = null;

  if (mode === "daily") {
    url = BNR_DAILY_URL;
  } else if (mode === "year") {
    const year = options?.year;
    if (
      year === undefined ||
      !Number.isInteger(year) ||
      year < 2005 ||
      year > maxYear
    ) {
      throw new Error(`Invalid BNR archive year (expected integer between 2005 and ${maxYear})`);
    }
    resolvedYear = year;
    url = bnrYearUrl(year);
  } else {
    url = BNR_10DAYS_URL;
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const response = await fetchFn(url, {
    headers: {
      Accept: "application/xml, text/xml;q=0.9, */*;q=0.8",
      "User-Agent": "BudgetRON/1.0",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`BNR feed request failed (${response.status} ${response.statusText}) for ${url}`);
  }

  const xml = await response.text();
  const parsed = parseBnrXml(xml);
  if (parsed.cubes.length === 0) {
    throw new Error("BNR XML feed did not contain any valid exchange rate cubes");
  }

  const now = new Date().toISOString();
  let ratesUpserted = 0;

  for (const cube of parsed.cubes) {
    for (const rate of cube.rates) {
      await db.execute(
        `INSERT INTO fx_rate_history (currency, rate_date, rate_to_ron, multiplier, source, fetched_at)
         VALUES ($1, $2, $3, $4, 'bnr', $5)
         ON CONFLICT (currency, rate_date) DO UPDATE SET
           rate_to_ron = excluded.rate_to_ron,
           multiplier = excluded.multiplier,
           source = excluded.source,
           fetched_at = excluded.fetched_at`,
        [rate.currency, cube.date, rate.rateToRon, rate.multiplier, now]
      );
      ratesUpserted++;
    }
  }

  const latestCube = parsed.cubes[parsed.cubes.length - 1];
  for (const rate of latestCube.rates) {
    const existing = await db.queryOne<{ rate_date: string | null }>(
      "SELECT rate_date FROM fx_rates WHERE currency = $1",
      [rate.currency]
    );
    if (!existing) {
      await db.execute(
        `INSERT INTO fx_rates (currency, rate_to_ron, rate_date, source, updated_at)
         VALUES ($1, $2, $3, 'bnr', $4)`,
        [rate.currency, rate.rateToRon, latestCube.date, now]
      );
    } else if (!existing.rate_date || existing.rate_date <= latestCube.date) {
      await db.execute(
        `UPDATE fx_rates
         SET rate_to_ron = $1, rate_date = $2, source = 'bnr', updated_at = $3
         WHERE currency = $4`,
        [rate.rateToRon, latestCube.date, now, rate.currency]
      );
    }
  }

  await db.execute(
    `INSERT INTO fx_rates (currency, rate_to_ron, rate_date, source, updated_at)
     VALUES ('RON', 1, NULL, 'ron', $1)
     ON CONFLICT (currency) DO UPDATE SET rate_to_ron = 1, source = 'ron'`,
    [now]
  );

  const maxHistoryRow = await db.queryOne<{ max_date: string | null }>(
    "SELECT MAX(rate_date) as max_date FROM fx_rate_history"
  );
  const overallLatestDate = maxHistoryRow?.max_date ?? latestCube.date;

  await upsertSetting(db, "bnr_last_sync_at", now, now);
  await upsertSetting(db, "bnr_latest_rate_date", overallLatestDate, now);

  return {
    mode,
    year: resolvedYear,
    cubesProcessed: parsed.cubes.length,
    ratesUpserted,
    latestDate: latestCube.date,
    currenciesCount: latestCube.rates.length,
    syncedAt: now,
  };
}

/** Returns summary metadata about stored BNR exchange rate history and last sync time. */
export async function getBnrSyncStatus(db: DbClient): Promise<BnrSyncStatus> {
  const [settingsRows, statsRow] = await Promise.all([
    db.queryAll<{ key: string; value: string }>(
      "SELECT key, value FROM settings WHERE key IN ('bnr_last_sync_at', 'bnr_latest_rate_date')"
    ),
    db.queryOne<{
      days_count: number;
      records_count: number;
      currencies_count: number;
      max_date: string | null;
    }>(
      `SELECT CAST(COUNT(DISTINCT rate_date) AS INTEGER) as days_count,
              CAST(COUNT(*) AS INTEGER) as records_count,
              CAST(COUNT(DISTINCT currency) AS INTEGER) as currencies_count,
              MAX(rate_date) as max_date
       FROM fx_rate_history`
    ),
  ]);

  const map = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));

  return {
    lastSyncAt: map.bnr_last_sync_at ?? null,
    latestRateDate: statsRow?.max_date ?? map.bnr_latest_rate_date ?? null,
    historyDaysCount: Number(statsRow?.days_count ?? 0),
    historyRecordsCount: Number(statsRow?.records_count ?? 0),
    currenciesCount: Number(statsRow?.currencies_count ?? 0),
  };
}

function getBucharestDateParts(now = new Date()): {
  dateStr: string;
  weekday: string;
  minutesSinceMidnight: number;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Bucharest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((p) => [p.type, p.value])
  );
  const hour = Number(parts.hour ?? 0) % 24;
  const minute = Number(parts.minute ?? 0);
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday ?? "",
    minutesSinceMidnight: hour * 60 + minute,
  };
}

/**
 * Starts non-blocking background BNR synchronization:
 * - On startup if no history exists or last sync was > 6h ago.
 * - Hourly check after 13:15 Europe/Bucharest on weekdays if today's rate isn't stored yet.
 */
export function startBnrAutoSync(db: DbClient): () => void {
  let syncing = false;
  let stopped = false;

  const runSync = async (reason: string) => {
    if (syncing || stopped) return;
    syncing = true;
    try {
      const res = await syncBnrRates(db, { mode: "10days" });
      console.log(
        `[BNR] Synced ${res.cubesProcessed} days (${res.ratesUpserted} rates, latest ${res.latestDate}) [${reason}]`
      );
    } catch (err) {
      console.warn(
        `[BNR] Auto-sync failed (${reason}):`,
        err instanceof Error ? err.message : err
      );
    } finally {
      syncing = false;
    }
  };

  void (async () => {
    try {
      const status = await getBnrSyncStatus(db);
      const lastMs = status.lastSyncAt ? Date.parse(status.lastSyncAt) : NaN;
      const sixHoursAgo = Date.now() - 6 * 3_600_000;
      if (status.historyRecordsCount === 0 || Number.isNaN(lastMs) || lastMs < sixHoursAgo) {
        await runSync("startup");
      }
    } catch (err) {
      console.warn("[BNR] Startup status check failed:", err instanceof Error ? err.message : err);
    }
  })();

  const interval = setInterval(() => {
    if (stopped) return;
    void (async () => {
      try {
        const bucharest = getBucharestDateParts();
        const isWeekday = bucharest.weekday !== "Sat" && bucharest.weekday !== "Sun";
        // BNR publishes daily rates shortly after 13:00 EET/EEST
        if (!isWeekday || bucharest.minutesSinceMidnight < 13 * 60 + 15) {
          return;
        }
        const status = await getBnrSyncStatus(db);
        if (!status.latestRateDate || status.latestRateDate < bucharest.dateStr) {
          await runSync("daily-schedule");
        }
      } catch (err) {
        console.warn("[BNR] Scheduled check failed:", err instanceof Error ? err.message : err);
      }
    })();
  }, 3_600_000);

  return () => {
    stopped = true;
    clearInterval(interval);
  };
}
