import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";

export type TabId =
  | "overview"
  | "transactions"
  | "recurring"
  | "cards"
  | "loans"
  | "bank"
  | "receipts"
  | "rates"
  | "settings";
export type LoansSection = "bank" | "personal";
export type TxTypeFilter = "all" | "income" | "expense";
export type TxStatusFilter = "all" | "matched" | "unmatched" | "unsettled";
export type BankStatusFilter = "unmatched" | "matched" | "all";

export interface AppRoute {
  tab: TabId;
  month: string;
  receiptId: string | null;
  loanId: string | null;
  loansSection: LoansSection;
  personalLoanId: string | null;
  recurringId: string | null;
  txType: TxTypeFilter;
  txStatus: TxStatusFilter;
  txCardId: string;
  txSearch: string;
  txExcludedCategoryIds: string[];
  bankStatus: BankStatusFilter;
}

export const TAB_TITLES: Record<TabId, string> = {
  overview: "Charts & Reports",
  transactions: "Timeline",
  recurring: "Recurring",
  cards: "Wallet",
  loans: "Loans",
  bank: "Bank Matching",
  receipts: "Receipts & Items",
  rates: "Exchange Rates",
  settings: "Settings",
};

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Returns the current month formatted as YYYY-MM. */
export function getDefaultMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** Checks whether a string is a valid YYYY-MM calendar month. */
export function isValidMonth(value: string | null | undefined): value is string {
  return typeof value === "string" && MONTH_PATTERN.test(value);
}

/** Normalizes excluded category IDs by trimming, dropping empty entries, deduplicating, and sorting. */
export function normalizeExcludedCategoryIds(ids: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const id of ids) {
    const trimmed = id.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique).sort();
}

/** Creates a default route state for the given tab and month. */
export function createDefaultRoute(tab: TabId, month: string): AppRoute {
  return {
    tab,
    month: isValidMonth(month) ? month : getDefaultMonth(),
    receiptId: null,
    loanId: null,
    loansSection: "bank",
    personalLoanId: null,
    recurringId: null,
    txType: "all",
    txStatus: "all",
    txCardId: "all",
    txSearch: "",
    txExcludedCategoryIds: [],
    bankStatus: "unmatched",
  };
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Parses pathname and search query into a normalized AppRoute. */
export function parseRoute(
  pathname: string,
  search: string,
  defaultMonth = getDefaultMonth()
): AppRoute {
  const trimmed = pathname.replace(/\/+$/, "");
  const segments = trimmed === "" ? [] : trimmed.split("/").filter(Boolean);

  let tab: TabId = "overview";
  let receiptId: string | null = null;
  let loanId: string | null = null;
  let loansSection: LoansSection = "bank";
  let personalLoanId: string | null = null;
  let recurringId: string | null = null;

  if (segments.length === 0 || (segments.length === 1 && segments[0] === "overview")) {
    tab = "overview";
  } else if (segments[0] === "recurring" && segments.length <= 2) {
    tab = "recurring";
    if (segments.length === 2) {
      const decoded = safeDecodeSegment(segments[1]);
      recurringId = decoded.trim().length > 0 ? decoded : null;
    }
  } else if (
    segments.length === 1 &&
    (segments[0] === "wallet" || segments[0] === "cards")
  ) {
    tab = "cards";
  } else if (segments[0] === "loans" && segments[1] === "people" && segments.length <= 3) {
    tab = "loans";
    loansSection = "personal";
    if (segments.length === 3) {
      const decoded = safeDecodeSegment(segments[2]);
      personalLoanId = decoded.trim().length > 0 ? decoded : null;
    }
  } else if (segments[0] === "loans" && segments.length <= 2) {
    tab = "loans";
    loansSection = "bank";
    if (segments.length === 2) {
      const decoded = safeDecodeSegment(segments[1]);
      loanId = decoded.trim().length > 0 ? decoded : null;
    }
  } else if (
    segments.length === 1 &&
    (segments[0] === "timeline" || segments[0] === "transactions")
  ) {
    tab = "transactions";
  } else if (segments.length === 1 && segments[0] === "bank") {
    tab = "bank";
  } else if (segments[0] === "receipts" && segments.length <= 2) {
    tab = "receipts";
    if (segments.length === 2) {
      const decoded = safeDecodeSegment(segments[1]);
      receiptId = decoded.trim().length > 0 ? decoded : null;
    }
  } else if (segments.length === 1 && segments[0] === "rates") {
    tab = "rates";
  } else if (segments.length === 1 && segments[0] === "settings") {
    tab = "settings";
  }

  const params = new URLSearchParams(search);
  const rawMonth = params.get("month");
  const month = isValidMonth(rawMonth) ? rawMonth : defaultMonth;

  const route = createDefaultRoute(tab, month);
  route.receiptId = tab === "receipts" ? receiptId : null;
  route.loansSection = tab === "loans" ? loansSection : "bank";
  route.loanId = tab === "loans" && loansSection === "bank" ? loanId : null;
  route.personalLoanId = tab === "loans" && loansSection === "personal" ? personalLoanId : null;
  route.recurringId = tab === "recurring" ? recurringId : null;

  if (tab === "transactions") {
    const rawType = params.get("type");
    if (rawType === "income" || rawType === "expense") {
      route.txType = rawType;
    }
    const rawStatus = params.get("status");
    if (rawStatus === "matched" || rawStatus === "unmatched" || rawStatus === "unsettled") {
      route.txStatus = rawStatus;
    }
    const rawCard = params.get("card");
    if (rawCard && rawCard.trim().length > 0) {
      route.txCardId = rawCard.trim();
    }
    route.txSearch = params.get("q") ?? "";
    route.txExcludedCategoryIds = normalizeExcludedCategoryIds(
      params.getAll("excludeCategories").flatMap((value) => value.split(","))
    );
  } else if (tab === "bank") {
    const rawStatus = params.get("status");
    if (rawStatus === "matched" || rawStatus === "all") {
      route.bankStatus = rawStatus;
    }
  }

  return route;
}

/** Serializes an AppRoute into a canonical relative URL path and query string. */
export function buildRouteUrl(route: AppRoute, defaultMonth = getDefaultMonth()): string {
  let pathname = "/";
  if (route.tab === "recurring") {
    pathname = route.recurringId
      ? `/recurring/${encodeURIComponent(route.recurringId)}`
      : "/recurring";
  } else if (route.tab === "cards") {
    pathname = "/wallet";
  } else if (route.tab === "loans") {
    if (route.loansSection === "personal") {
      pathname = route.personalLoanId
        ? `/loans/people/${encodeURIComponent(route.personalLoanId)}`
        : "/loans/people";
    } else {
      pathname = route.loanId ? `/loans/${encodeURIComponent(route.loanId)}` : "/loans";
    }
  } else if (route.tab === "transactions") {
    pathname = "/timeline";
  } else if (route.tab === "bank") {
    pathname = "/bank";
  } else if (route.tab === "receipts") {
    pathname = route.receiptId
      ? `/receipts/${encodeURIComponent(route.receiptId)}`
      : "/receipts";
  } else if (route.tab === "rates") {
    pathname = "/rates";
  } else if (route.tab === "settings") {
    pathname = "/settings";
  }

  const params = new URLSearchParams();
  if (isValidMonth(route.month) && route.month !== defaultMonth) {
    params.set("month", route.month);
  }

  if (route.tab === "transactions") {
    if (route.txType !== "all") {
      params.set("type", route.txType);
    }
    if (route.txStatus !== "all") {
      params.set("status", route.txStatus);
    }
    if (route.txCardId && route.txCardId !== "all") {
      params.set("card", route.txCardId);
    }
    if (route.txSearch.length > 0) {
      params.set("q", route.txSearch);
    }
    const normalizedExcluded = normalizeExcludedCategoryIds(route.txExcludedCategoryIds);
    if (normalizedExcluded.length > 0) {
      params.set("excludeCategories", normalizedExcluded.join(","));
    }
  } else if (route.tab === "bank") {
    if (route.bankStatus !== "unmatched") {
      params.set("status", route.bankStatus);
    }
  }

  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/** Returns true only for unmodified primary-button clicks that should trigger SPA navigation. */
export function isPlainLeftClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey
  );
}

/** Synchronizes application navigation state with the browser History API. */
export function useAppRoute() {
  const defaultMonth = useMemo(() => getDefaultMonth(), []);
  const [route, setRoute] = useState<AppRoute>(() =>
    parseRoute(window.location.pathname, window.location.search, defaultMonth)
  );
  const routeRef = useRef(route);
  routeRef.current = route;

  useEffect(() => {
    const initial = parseRoute(window.location.pathname, window.location.search, defaultMonth);
    const canonicalUrl = buildRouteUrl(initial, defaultMonth);
    const currentUrl = window.location.pathname + window.location.search;
    if (currentUrl !== canonicalUrl) {
      window.history.replaceState(null, "", canonicalUrl);
    }
  }, [defaultMonth]);

  useEffect(() => {
    const handlePopState = () => {
      const next = parseRoute(window.location.pathname, window.location.search, defaultMonth);
      routeRef.current = next;
      setRoute(next);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [defaultMonth]);

  useEffect(() => {
    document.title = `${TAB_TITLES[route.tab]} — Budget RON`;
  }, [route.tab]);

  const navigate = useCallback(
    (next: AppRoute, options?: { replace?: boolean }) => {
      const canonical = parseRoute(
        buildRouteUrl(next, defaultMonth).split("?")[0],
        buildRouteUrl(next, defaultMonth).includes("?")
          ? `?${buildRouteUrl(next, defaultMonth).split("?")[1]}`
          : "",
        defaultMonth
      );
      const nextUrl = buildRouteUrl(canonical, defaultMonth);
      const currentUrl = window.location.pathname + window.location.search;
      if (nextUrl !== currentUrl) {
        if (options?.replace) {
          window.history.replaceState(null, "", nextUrl);
        } else {
          window.history.pushState(null, "", nextUrl);
        }
      }
      routeRef.current = canonical;
      setRoute(canonical);
    },
    [defaultMonth]
  );

  const navigateToTab = useCallback(
    (tab: TabId, options?: { replace?: boolean }) => {
      navigate(createDefaultRoute(tab, routeRef.current.month), options);
    },
    [navigate]
  );

  const setMonth = useCallback(
    (month: string) => {
      const normalizedMonth = isValidMonth(month) ? month : defaultMonth;
      navigate({ ...routeRef.current, month: normalizedMonth });
    },
    [defaultMonth, navigate]
  );

  const setReceiptId = useCallback(
    (receiptId: string | null, options?: { replace?: boolean }) => {
      navigate(
        {
          ...createDefaultRoute("receipts", routeRef.current.month),
          receiptId,
        },
        options
      );
    },
    [navigate]
  );

  const setLoanId = useCallback(
    (loanId: string | null, options?: { replace?: boolean }) => {
      navigate(
        {
          ...createDefaultRoute("loans", routeRef.current.month),
          loansSection: "bank",
          loanId,
        },
        options
      );
    },
    [navigate]
  );

  const setLoansSection = useCallback(
    (loansSection: LoansSection, options?: { replace?: boolean }) => {
      navigate(
        {
          ...createDefaultRoute("loans", routeRef.current.month),
          loansSection,
        },
        options
      );
    },
    [navigate]
  );

  const setPersonalLoanId = useCallback(
    (personalLoanId: string | null, options?: { replace?: boolean }) => {
      navigate(
        {
          ...createDefaultRoute("loans", routeRef.current.month),
          loansSection: "personal",
          personalLoanId,
        },
        options
      );
    },
    [navigate]
  );

  const setRecurringId = useCallback(
    (recurringId: string | null, options?: { replace?: boolean }) => {
      navigate(
        {
          ...createDefaultRoute("recurring", routeRef.current.month),
          recurringId,
        },
        options
      );
    },
    [navigate]
  );

  const setTransactionFilters = useCallback(
    (
      patch: Partial<{
        txType: TxTypeFilter;
        txStatus: TxStatusFilter;
        txCardId: string;
        txSearch: string;
        txExcludedCategoryIds: string[];
      }>
    ) => {
      const current = routeRef.current;
      navigate(
        {
          ...current,
          tab: "transactions",
          receiptId: null,
          loanId: null,
          loansSection: "bank",
          personalLoanId: null,
          recurringId: null,
          txType: patch.txType ?? current.txType,
          txStatus: patch.txStatus ?? current.txStatus,
          txCardId: patch.txCardId ?? current.txCardId,
          txSearch: patch.txSearch ?? current.txSearch,
          txExcludedCategoryIds: normalizeExcludedCategoryIds(
            patch.txExcludedCategoryIds ?? current.txExcludedCategoryIds
          ),
        },
        { replace: true }
      );
    },
    [navigate]
  );

  const setBankStatus = useCallback(
    (bankStatus: BankStatusFilter) => {
      navigate(
        {
          ...routeRef.current,
          tab: "bank",
          receiptId: null,
          loanId: null,
          loansSection: "bank",
          personalLoanId: null,
          recurringId: null,
          bankStatus,
        },
        { replace: true }
      );
    },
    [navigate]
  );

  const hrefForTab = useCallback(
    (tab: TabId) => buildRouteUrl(createDefaultRoute(tab, route.month), defaultMonth),
    [defaultMonth, route.month]
  );

  const hrefForReceipt = useCallback(
    (receiptId: string) =>
      buildRouteUrl(
        {
          ...createDefaultRoute("receipts", route.month),
          receiptId,
        },
        defaultMonth
      ),
    [defaultMonth, route.month]
  );

  const hrefForLoan = useCallback(
    (loanId: string) =>
      buildRouteUrl(
        {
          ...createDefaultRoute("loans", route.month),
          loansSection: "bank",
          loanId,
        },
        defaultMonth
      ),
    [defaultMonth, route.month]
  );

  const hrefForLoansSection = useCallback(
    (loansSection: LoansSection) =>
      buildRouteUrl(
        {
          ...createDefaultRoute("loans", route.month),
          loansSection,
        },
        defaultMonth
      ),
    [defaultMonth, route.month]
  );

  const hrefForPersonalLoan = useCallback(
    (personalLoanId: string) =>
      buildRouteUrl(
        {
          ...createDefaultRoute("loans", route.month),
          loansSection: "personal",
          personalLoanId,
        },
        defaultMonth
      ),
    [defaultMonth, route.month]
  );

  const hrefForRecurring = useCallback(
    (recurringId: string) =>
      buildRouteUrl(
        {
          ...createDefaultRoute("recurring", route.month),
          recurringId,
        },
        defaultMonth
      ),
    [defaultMonth, route.month]
  );

  return {
    route,
    navigate,
    navigateToTab,
    setMonth,
    setReceiptId,
    setLoanId,
    setLoansSection,
    setPersonalLoanId,
    setRecurringId,
    setTransactionFilters,
    setBankStatus,
    hrefForTab,
    hrefForReceipt,
    hrefForLoan,
    hrefForLoansSection,
    hrefForPersonalLoan,
    hrefForRecurring,
  };
}
