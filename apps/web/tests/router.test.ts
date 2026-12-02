import { describe, expect, test } from "bun:test";
import {
  buildRouteUrl,
  createDefaultRoute,
  isValidMonth,
  normalizeExcludedCategoryIds,
  parseRoute,
  TAB_TITLES,
} from "../src/router";

const DEFAULT_MONTH = "2026-11";

describe("URL router helpers", () => {
  test("validates YYYY-MM month strings", () => {
    expect(isValidMonth("2026-11")).toBe(true);
    expect(isValidMonth("2026-01")).toBe(true);
    expect(isValidMonth("2026-12")).toBe(true);
    expect(isValidMonth("2026-00")).toBe(false);
    expect(isValidMonth("2026-13")).toBe(false);
    expect(isValidMonth("2026-1")).toBe(false);
    expect(isValidMonth("")).toBe(false);
    expect(isValidMonth(null)).toBe(false);
  });

  test("parses canonical paths and /overview alias", () => {
    expect(parseRoute("/", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("overview", DEFAULT_MONTH)
    );
    expect(parseRoute("/overview", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("overview", DEFAULT_MONTH)
    );
    expect(parseRoute("/overview/", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("overview", DEFAULT_MONTH)
    );
    expect(parseRoute("/timeline", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("transactions", DEFAULT_MONTH)
    );
    expect(parseRoute("/timeline/", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("transactions", DEFAULT_MONTH)
    );
    expect(parseRoute("/transactions/", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("transactions", DEFAULT_MONTH)
    );
    expect(parseRoute("/wallet", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("cards", DEFAULT_MONTH)
    );
    expect(parseRoute("/wallet/", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("cards", DEFAULT_MONTH)
    );
    expect(parseRoute("/cards", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("cards", DEFAULT_MONTH)
    );
    expect(parseRoute("/loans", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("loans", DEFAULT_MONTH)
    );
    expect(parseRoute("/loans/people", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("loans", DEFAULT_MONTH),
      loansSection: "personal",
      personalLoanId: null,
    });
    expect(parseRoute("/loans/people/ploan_123", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("loans", DEFAULT_MONTH),
      loansSection: "personal",
      personalLoanId: "ploan_123",
    });
    expect(parseRoute("/loans/people/ploan%201%2B2", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("loans", DEFAULT_MONTH),
      loansSection: "personal",
      personalLoanId: "ploan 1+2",
    });
    expect(parseRoute("/recurring", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("recurring", DEFAULT_MONTH)
    );
    expect(parseRoute("/recurring/rec_123", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("recurring", DEFAULT_MONTH),
      recurringId: "rec_123",
    });
    expect(parseRoute("/bank", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("bank", DEFAULT_MONTH)
    );
    expect(parseRoute("/receipts", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("receipts", DEFAULT_MONTH)
    );
    expect(parseRoute("/rates", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("rates", DEFAULT_MONTH)
    );
    expect(parseRoute("/settings", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("settings", DEFAULT_MONTH)
    );
    expect(TAB_TITLES.transactions).toBe("Timeline");
    expect(TAB_TITLES.cards).toBe("Wallet");
    expect(TAB_TITLES.settings).toBe("Settings");
  });

  test("parses receipt IDs including URL-encoded characters and rejects blank IDs", () => {
    expect(parseRoute("/receipts/rcp_123", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("receipts", DEFAULT_MONTH),
      receiptId: "rcp_123",
    });

    expect(parseRoute("/receipts/rcp%201%2B2", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("receipts", DEFAULT_MONTH),
      receiptId: "rcp 1+2",
    });

    expect(parseRoute("/receipts/%20%20", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("receipts", DEFAULT_MONTH),
      receiptId: null,
    });

    // Malformed percent-encoding should not throw
    expect(parseRoute("/receipts/%E0%A4%A", "", DEFAULT_MONTH)).toEqual({
      ...createDefaultRoute("receipts", DEFAULT_MONTH),
      receiptId: "%E0%A4%A",
    });
  });

  test("falls back to overview for unknown paths while keeping valid month", () => {
    expect(parseRoute("/unknown/nested/path", "?month=2025-05", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("overview", "2025-05")
    );
    expect(parseRoute("/receipts/a/b", "", DEFAULT_MONTH)).toEqual(
      createDefaultRoute("overview", DEFAULT_MONTH)
    );
  });

  test("parses query params, validates values, and isolates cross-tab params", () => {
    expect(
      parseRoute(
        "/timeline",
        "?month=2026-08&type=expense&status=unmatched&card=card_ing&q=coffee%20shop",
        DEFAULT_MONTH
      )
    ).toEqual({
      tab: "transactions",
      month: "2026-08",
      receiptId: null,
      loanId: null,
      loansSection: "bank",
      personalLoanId: null,
      recurringId: null,
      txType: "expense",
      txStatus: "unmatched",
      txCardId: "card_ing",
      txSearch: "coffee shop",
      txExcludedCategoryIds: [],
      bankStatus: "unmatched",
    });

    expect(
      parseRoute("/timeline", "?status=unsettled", DEFAULT_MONTH).txStatus
    ).toBe("unsettled");

    // Invalid values fall back to defaults
    expect(
      parseRoute(
        "/timeline",
        "?month=invalid&type=bogus&status=unknown",
        DEFAULT_MONTH
      )
    ).toEqual(createDefaultRoute("transactions", DEFAULT_MONTH));

    // Cross-tab params are ignored on other tabs
    expect(
      parseRoute("/bank", "?type=income&q=test&status=matched", DEFAULT_MONTH)
    ).toEqual({
      ...createDefaultRoute("bank", DEFAULT_MONTH),
      bankStatus: "matched",
    });

    expect(parseRoute("/bank", "?status=all", DEFAULT_MONTH).bankStatus).toBe("all");
    expect(parseRoute("/bank", "?status=bogus", DEFAULT_MONTH).bankStatus).toBe("unmatched");
  });

  test("buildRouteUrl omits defaults and preserves non-defaults and spaces in q", () => {
    expect(buildRouteUrl(createDefaultRoute("overview", DEFAULT_MONTH), DEFAULT_MONTH)).toBe("/");
    expect(buildRouteUrl(createDefaultRoute("cards", DEFAULT_MONTH), DEFAULT_MONTH)).toBe("/wallet");
    expect(
      buildRouteUrl(createDefaultRoute("transactions", DEFAULT_MONTH), DEFAULT_MONTH)
    ).toBe("/timeline");
    expect(buildRouteUrl(createDefaultRoute("bank", DEFAULT_MONTH), DEFAULT_MONTH)).toBe("/bank");
    expect(buildRouteUrl(createDefaultRoute("receipts", DEFAULT_MONTH), DEFAULT_MONTH)).toBe(
      "/receipts"
    );
    expect(buildRouteUrl(createDefaultRoute("rates", DEFAULT_MONTH), DEFAULT_MONTH)).toBe(
      "/rates"
    );
    expect(buildRouteUrl(createDefaultRoute("settings", DEFAULT_MONTH), DEFAULT_MONTH)).toBe(
      "/settings"
    );

    expect(
      buildRouteUrl(
        {
          ...createDefaultRoute("transactions", "2026-09"),
          txType: "income",
          txStatus: "matched",
          txCardId: "card_123",
          txSearch: "mega ",
        },
        DEFAULT_MONTH
      )
    ).toBe("/timeline?month=2026-09&type=income&status=matched&card=card_123&q=mega+");

    expect(
      buildRouteUrl(
        {
          ...createDefaultRoute("receipts", "2026-09"),
          receiptId: "rcp/1 2",
        },
        DEFAULT_MONTH
      )
    ).toBe("/receipts/rcp%2F1%202?month=2026-09");
  });

  test("round-trip idempotence between parseRoute and buildRouteUrl", () => {
    const urls = [
      "/",
      "/?month=2026-03",
      "/wallet",
      "/wallet?month=2026-03",
      "/loans",
      "/loans/loan_abc_123?month=2026-04",
      "/loans/people",
      "/loans/people/ploan_abc_123?month=2026-04",
      "/recurring",
      "/recurring/rec_abc_123?month=2026-04",
      "/timeline",
      "/timeline?month=2026-05&type=expense&status=unmatched&card=card_1&q=mega+image",
      "/timeline?month=2026-05&excludeCategories=cat_food%2Cuncategorized",
      "/timeline?status=unsettled",
      "/bank",
      "/bank?month=2026-05&status=all",
      "/receipts",
      "/receipts/rcp_abc_123?month=2026-04",
      "/rates",
      "/rates?month=2026-01",
      "/settings?month=2026-01",
    ];

    for (const url of urls) {
      const [pathname, search = ""] = url.split("?");
      const parsed = parseRoute(pathname, search ? `?${search}` : "", DEFAULT_MONTH);
      const rebuilt = buildRouteUrl(parsed, DEFAULT_MONTH);
      expect(rebuilt).toBe(url);
    }
  });

  test("parses, normalizes, isolates, and serializes excludeCategories on timeline routes", () => {
    expect(
      normalizeExcludedCategoryIds([" cat_food ", "", "cat_rent", "cat_food", "uncategorized"])
    ).toEqual(["cat_food", "cat_rent", "uncategorized"]);

    const parsed = parseRoute(
      "/timeline",
      "?excludeCategories=cat_rent%2C%20cat_food%2C%2Ccat_rent&excludeCategories=uncategorized",
      DEFAULT_MONTH
    );
    expect(parsed.txExcludedCategoryIds).toEqual([
      "cat_food",
      "cat_rent",
      "uncategorized",
    ]);
    expect(buildRouteUrl(parsed, DEFAULT_MONTH)).toBe(
      "/timeline?excludeCategories=cat_food%2Ccat_rent%2Cuncategorized"
    );

    // Empty exclusions are omitted
    expect(
      buildRouteUrl(
        {
          ...createDefaultRoute("transactions", DEFAULT_MONTH),
          txExcludedCategoryIds: [" ", ""],
        },
        DEFAULT_MONTH
      )
    ).toBe("/timeline");

    // Ignored on other tabs
    const bankParsed = parseRoute(
      "/bank",
      "?excludeCategories=cat_food,uncategorized&status=matched",
      DEFAULT_MONTH
    );
    expect(bankParsed.txExcludedCategoryIds).toEqual([]);
    expect(buildRouteUrl(bankParsed, DEFAULT_MONTH)).toBe("/bank?status=matched");
  });
});
