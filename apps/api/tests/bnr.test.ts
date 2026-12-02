import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { createDatabase, type DbClient } from "../src/db";
import { parseBnrXml } from "../src/services/bnr";
import { withAuthCookie } from "./testAuth";

const SAMPLE_10DAYS_XML = `<?xml version="1.0" encoding="utf-8"?>
<DataSet xmlns="http://www.bnr.ro/xsd" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.bnr.ro/xsd nbrfxrates.xsd">
  <Header>
    <Publisher>National Bank of Romania</Publisher>
    <PublishingDate>2026-11-27</PublishingDate>
    <MessageType>DR</MessageType>
  </Header>
  <Body>
    <OrigCurrency>RON</OrigCurrency>
    <Cube date="2026-11-26">
      <Rate currency="EUR">4.9720</Rate>
      <Rate currency="USD">4.6110</Rate>
      <Rate multiplier="100" currency="HUF">1.2350</Rate>
    </Cube>
    <Cube date="2026-11-27">
      <Rate currency="EUR">4.9746</Rate>
      <Rate currency="USD">4.6305</Rate>
      <Rate currency="HUF" multiplier="100">1.2410</Rate>
      <Rate currency="JPY" multiplier="100">3.0250</Rate>
    </Cube>
  </Body>
</DataSet>`;

const SAMPLE_2025_XML = `<?xml version="1.0" encoding="utf-8"?>
<DataSet xmlns="http://www.bnr.ro/xsd">
  <Header>
    <PublishingDate>2025-12-31</PublishingDate>
  </Header>
  <Body>
    <OrigCurrency>RON</OrigCurrency>
    <Cube date="2025-12-30">
      <Rate currency="EUR">4.9500</Rate>
      <Rate currency="USD">4.5000</Rate>
    </Cube>
  </Body>
</DataSet>`;

const openDbs: DbClient[] = [];

afterEach(async () => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    if (db) await db.close();
  }
});

async function makeBnrTestApp() {
  const db = await createDatabase("sqlite://:memory:");
  openDbs.push(db);
  const uploadsDir = mkdtempSync(join(tmpdir(), "budget-bnr-test-"));
  const bnrFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("nbrfxrates2025.xml")) {
      return new Response(SAMPLE_2025_XML, { status: 200 });
    }
    return new Response(SAMPLE_10DAYS_XML, { status: 200 });
  }) as typeof fetch;
  const app = createApp(db, { uploadsDir, bnrFetch });
  return { db, app };
}

async function req(
  app: ReturnType<typeof createApp>,
  path: string,
  init?: RequestInit
) {
  const authedInit = await withAuthCookie(app, init);
  const res = await app.handle(new Request(`http://localhost${path}`, authedInit));
  const data = await res.json();
  return { status: res.status, data };
}

describe("BNR XML parsing & daily FX history", () => {
  test("parses multi-cube BNR XML with multiplier=100 and varied attribute order", () => {
    const parsed = parseBnrXml(SAMPLE_10DAYS_XML);
    expect(parsed.publishingDate).toBe("2026-11-27");
    expect(parsed.cubes.length).toBe(2);

    const day1 = parsed.cubes[0];
    expect(day1.date).toBe("2026-11-26");
    expect(day1.rates.find((r) => r.currency === "EUR")?.rateToRon).toBe(4.972);
    expect(day1.rates.find((r) => r.currency === "HUF")).toEqual({
      currency: "HUF",
      rawValue: 1.235,
      multiplier: 100,
      rateToRon: 0.01235,
    });

    const day2 = parsed.cubes[1];
    expect(day2.date).toBe("2026-11-27");
    expect(day2.rates.find((r) => r.currency === "JPY")?.rateToRon).toBe(0.03025);
  });

  test("syncs BNR rates, preserves newer fx_rates on historical backfill, and looks up weekend fallback", async () => {
    const { app } = await makeBnrTestApp();

    // 1. Sync 10-day BNR feed
    const syncRes = await req(app, "/api/fx-rates/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "10days" }),
    });
    expect(syncRes.status).toBe(200);
    expect(syncRes.data.cubesProcessed).toBe(2);
    expect(syncRes.data.latestDate).toBe("2026-11-27");
    expect(syncRes.data.ratesUpserted).toBe(7);

    // 2. Backfill 2025 archive — should NOT overwrite 2026-11-27 in fx_rates
    const backfillRes = await req(app, "/api/fx-rates/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "year", year: 2025 }),
    });
    expect(backfillRes.status).toBe(200);
    expect(backfillRes.data.latestDate).toBe("2025-12-30");

    const ratesRes = await req(app, "/api/fx-rates");
    expect(ratesRes.status).toBe(200);
    const eurRate = ratesRes.data.find((r: { currency: string }) => r.currency === "EUR");
    expect(eurRate.rate_to_ron).toBe(4.9746);
    expect(eurRate.rate_date).toBe("2026-11-27");
    expect(eurRate.source).toBe("bnr");

    // 3. Status & history endpoints
    const statusRes = await req(app, "/api/fx-rates/status");
    expect(statusRes.status).toBe(200);
    expect(statusRes.data.latestRateDate).toBe("2026-11-27");
    expect(statusRes.data.historyDaysCount).toBe(3);
    expect(statusRes.data.historyRecordsCount).toBe(9);

    const historyRes = await req(app, "/api/fx-rates/history?currency=EUR&limit=10");
    expect(historyRes.status).toBe(200);
    expect(historyRes.data.map((r: { rate_date: string }) => r.rate_date)).toEqual([
      "2026-11-27",
      "2026-11-26",
      "2025-12-30",
    ]);

    // 4. Date lookup: exact banking day & Saturday weekend fallback
    const exactLookup = await req(app, "/api/fx-rates/lookup?currency=EUR&date=2026-11-26");
    expect(exactLookup.status).toBe(200);
    expect(exactLookup.data.rateToRon).toBe(4.972);
    expect(exactLookup.data.rateDate).toBe("2026-11-26");
    expect(exactLookup.data.source).toBe("bnr");

    const weekendLookup = await req(app, "/api/fx-rates/lookup?currency=EUR&date=2026-11-28");
    expect(weekendLookup.status).toBe(200);
    expect(weekendLookup.data.rateToRon).toBe(4.9746);
    expect(weekendLookup.data.rateDate).toBe("2026-11-27");
    expect(weekendLookup.data.source).toBe("bnr");
  });

  test("auto-converts foreign transactions by date BNR rate and supports per-transaction custom rate/RON overrides", async () => {
    const { app } = await makeBnrTestApp();

    await req(app, "/api/fx-rates/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "10days" }),
    });

    // 1. Auto-convert EUR transaction on 2026-11-26 using BNR rate 4.9720
    const autoTxRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-26",
        description: "SaaS Subscription",
        categoryId: "cat_subscriptions",
        originalAmount: 100,
        originalCurrency: "EUR",
      }),
    });
    expect(autoTxRes.status).toBe(200);
    expect(autoTxRes.data.exchange_rate).toBe(4.972);
    expect(autoTxRes.data.amount_ron).toBe(497.2);
    expect(autoTxRes.data.exchange_rate_source).toBe("bnr");
    expect(autoTxRes.data.exchange_rate_date).toBe("2026-11-26");

    // 2. Create transaction with custom shop/bank rate without altering BNR history
    const customTxRes = await req(app, "/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "expense",
        date: "2026-11-28",
        description: "Airport Duty Free",
        categoryId: "cat_shopping",
        originalAmount: 50,
        originalCurrency: "EUR",
        exchangeRate: 5.12,
      }),
    });
    expect(customTxRes.status).toBe(200);
    expect(customTxRes.data.exchange_rate).toBe(5.12);
    expect(customTxRes.data.amount_ron).toBe(256);
    expect(customTxRes.data.exchange_rate_source).toBe("custom");
    expect(customTxRes.data.exchange_rate_date).toBeNull();

    // 3. Patch auto transaction with exact bank-charged amountRon -> switches source to 'custom'
    const patchCustomRon = await req(app, `/api/transactions/${autoTxRes.data.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amountRon: 505,
      }),
    });
    expect(patchCustomRon.status).toBe(200);
    expect(patchCustomRon.data.amount_ron).toBe(505);
    expect(patchCustomRon.data.exchange_rate).toBe(5.05);
    expect(patchCustomRon.data.exchange_rate_source).toBe("custom");
    expect(patchCustomRon.data.exchange_rate_date).toBeNull();

    // 4. Verify stored BNR history for 2026-11-26 & 2026-11-27 is unchanged
    const historyCheck = await req(app, "/api/fx-rates/lookup?currency=EUR&date=2026-11-26");
    expect(historyCheck.data.rateToRon).toBe(4.972);
    expect(historyCheck.data.source).toBe("bnr");
  });
});
