import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpDown, Calendar, Download, History, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { BnrSyncStatus, FxRate, FxRateHistoryRow } from "../types";

type HistoryRange = "7d" | "1m" | "3m" | "6m" | "ytd" | "1y" | "all" | "custom";

const RANGE_OPTIONS: Array<{ id: HistoryRange; label: string }> = [
  { id: "7d", label: "7D" },
  { id: "1m", label: "1M" },
  { id: "3m", label: "3M" },
  { id: "6m", label: "6M" },
  { id: "ytd", label: "YTD" },
  { id: "1y", label: "1Y" },
  { id: "all", label: "All" },
  { id: "custom", label: "Custom" },
];

const QUICK_CURRENCIES = ["EUR", "USD", "GBP", "CHF"];

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getHistoryQueryParams(
  range: HistoryRange,
  customFrom: string,
  customTo: string
): { from?: string; to?: string; limit: number } {
  const today = new Date();
  if (range === "7d") {
    const d = new Date(today);
    d.setDate(d.getDate() - 7);
    return { from: formatLocalDate(d), limit: 30 };
  }
  if (range === "1m") {
    const d = new Date(today);
    d.setMonth(d.getMonth() - 1);
    return { from: formatLocalDate(d), limit: 60 };
  }
  if (range === "3m") {
    const d = new Date(today);
    d.setMonth(d.getMonth() - 3);
    return { from: formatLocalDate(d), limit: 120 };
  }
  if (range === "6m") {
    const d = new Date(today);
    d.setMonth(d.getMonth() - 6);
    return { from: formatLocalDate(d), limit: 250 };
  }
  if (range === "ytd") {
    return { from: `${today.getFullYear()}-01-01`, limit: 400 };
  }
  if (range === "1y") {
    const d = new Date(today);
    d.setFullYear(d.getFullYear() - 1);
    return { from: formatLocalDate(d), limit: 400 };
  }
  if (range === "all") {
    return { limit: 1000 };
  }

  let from = customFrom.trim() || undefined;
  let to = customTo.trim() || undefined;
  if (from && to && from > to) {
    [from, to] = [to, from];
  }
  return { from, to, limit: 1000 };
}

const SVG_WIDTH = 640;
const SVG_HEIGHT = 130;
const SVG_PAD_X = 8;
const SVG_PAD_Y = 12;

export function ExchangeRatesTab({
  fxRates,
  onChanged,
}: {
  fxRates: FxRate[];
  onChanged: () => void;
}) {
  const currentYear = new Date().getFullYear();
  const yearOptions = [currentYear, currentYear - 1, currentYear - 2, currentYear - 3];
  const [bnrStatus, setBnrStatus] = useState<BnrSyncStatus | null>(null);
  const [syncingBnr, setSyncingBnr] = useState(false);
  const [syncYear, setSyncYear] = useState(currentYear);
  const [syncNotice, setSyncNotice] = useState<{ type: "ok" | "error"; text: string } | null>(
    null
  );

  const nonRonCurrencies = useMemo(
    () => fxRates.filter((r) => r.currency !== "RON").map((r) => r.currency),
    [fxRates]
  );
  const quickCurrencies = useMemo(() => {
    const preferred = QUICK_CURRENCIES.filter((c) => nonRonCurrencies.includes(c));
    return preferred.length > 0 ? preferred : nonRonCurrencies.slice(0, 4);
  }, [nonRonCurrencies]);

  const [historyCurrency, setHistoryCurrency] = useState("EUR");
  const [historyRange, setHistoryRange] = useState<HistoryRange>("3m");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [tableSort, setTableSort] = useState<"desc" | "asc">("desc");
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [historyRows, setHistoryRows] = useState<FxRateHistoryRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const historyReqIdRef = useRef(0);

  const activeHistoryCurrency = nonRonCurrencies.includes(historyCurrency)
    ? historyCurrency
    : nonRonCurrencies[0] ?? "EUR";

  const loadBnrStatus = useCallback(async () => {
    const status = await api.getFxSyncStatus();
    setBnrStatus(status);
  }, []);

  const loadHistory = useCallback(async () => {
    const reqId = ++historyReqIdRef.current;
    setLoadingHistory(true);
    try {
      const query = getHistoryQueryParams(historyRange, customFrom, customTo);
      const rows = await api.getFxRateHistory({
        currency: activeHistoryCurrency,
        from: query.from,
        to: query.to,
        limit: query.limit,
      });
      if (reqId === historyReqIdRef.current) {
        setHistoryRows(rows);
        setHoveredIndex(null);
      }
    } finally {
      if (reqId === historyReqIdRef.current) {
        setLoadingHistory(false);
      }
    }
  }, [activeHistoryCurrency, historyRange, customFrom, customTo]);

  useEffect(() => {
    void loadBnrStatus();
  }, [loadBnrStatus]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function handleSyncBnr(mode: "10days" | "year") {
    setSyncingBnr(true);
    setSyncNotice(null);
    try {
      const res = await api.syncBnrRates(
        mode === "year" ? { mode: "year", year: syncYear } : { mode: "10days" }
      );
      setSyncNotice({
        type: "ok",
        text: `Synced ${res.cubesProcessed} banking days (${res.ratesUpserted} rates, latest ${res.latestDate}).`,
      });
      onChanged();
      await Promise.all([loadBnrStatus(), loadHistory()]);
    } catch (err) {
      setSyncNotice({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to sync BNR feed",
      });
    } finally {
      setSyncingBnr(false);
    }
  }

  function handleSelectRange(range: HistoryRange) {
    if (range === "custom" && !customFrom && !customTo) {
      const today = new Date();
      const start = new Date(today);
      start.setDate(start.getDate() - 30);
      setCustomFrom(formatLocalDate(start));
      setCustomTo(formatLocalDate(today));
    }
    setHistoryRange(range);
  }

  function handleExportCsv() {
    if (historyRows.length === 0) return;
    const header = "date,currency,rate_to_ron,source";
    const lines = sortedHistoryRows.map(
      (r) => `${r.rate_date},${r.currency},${r.rate_to_ron},${r.source}`
    );
    const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${activeHistoryCurrency}-RON-bnr-history.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  // Chronological points for SVG sparkline
  const chartPoints = useMemo(() => [...historyRows].reverse(), [historyRows]);
  const sortedHistoryRows = useMemo(
    () => (tableSort === "desc" ? historyRows : [...historyRows].reverse()),
    [historyRows, tableSort]
  );

  const chartStats = useMemo(() => {
    if (chartPoints.length === 0) return null;
    const values = chartPoints.map((p) => Number(p.rate_to_ron));
    const min = Math.min(...values);
    const max = Math.max(...values);
    const avg = values.reduce((sum, v) => sum + v, 0) / values.length;
    const latest = values[values.length - 1];
    const first = values[0];
    const deltaPct = first > 0 ? ((latest - first) / first) * 100 : 0;
    return { min, max, avg, latest, deltaPct };
  }, [chartPoints]);

  const chartCoords = useMemo(() => {
    if (chartPoints.length === 0 || !chartStats) return [];
    const span = Math.max(1e-6, chartStats.max - chartStats.min);
    const denom = Math.max(1, chartPoints.length - 1);
    return chartPoints.map((pt, idx) => {
      const x =
        chartPoints.length === 1
          ? SVG_WIDTH / 2
          : SVG_PAD_X + (idx / denom) * (SVG_WIDTH - SVG_PAD_X * 2);
      const y =
        SVG_HEIGHT -
        SVG_PAD_Y -
        ((Number(pt.rate_to_ron) - chartStats.min) / span) * (SVG_HEIGHT - SVG_PAD_Y * 2);
      return { x, y, pt };
    });
  }, [chartPoints, chartStats]);

  const svgPolyline = useMemo(() => {
    if (chartCoords.length < 2) return "";
    return chartCoords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  }, [chartCoords]);

  const safeHoveredIndex =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < chartCoords.length
      ? hoveredIndex
      : null;
  const hoveredCoord = safeHoveredIndex !== null ? chartCoords[safeHoveredIndex] : null;

  function handleChartMouseMove(e: React.MouseEvent<SVGSVGElement>) {
    if (chartCoords.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * SVG_WIDTH;
    const usable = SVG_WIDTH - SVG_PAD_X * 2;
    const ratio = Math.min(1, Math.max(0, (relX - SVG_PAD_X) / usable));
    const idx = Math.round(ratio * (chartCoords.length - 1));
    setHoveredIndex(idx);
  }

  return (
    <div className="space-y-6">
      {/* BNR & Reference Exchange Rates */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              BNR & Reference Exchange Rates (1 Currency → RON)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Synced from public BNR XML feeds and used for date-aware conversions. You can still override any rate per transaction.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 px-3 py-2 text-[11px]">
          <div className="text-slate-600 dark:text-slate-300 space-y-0.5">
            <div>
              Latest BNR date:{" "}
              <strong className="text-slate-900 dark:text-slate-100">
                {bnrStatus?.latestRateDate ?? "Not synced yet"}
              </strong>
              {bnrStatus && bnrStatus.historyDaysCount > 0 && (
                <span className="ml-2 text-slate-500 dark:text-slate-400">
                  ({bnrStatus.historyDaysCount} days · {bnrStatus.currenciesCount} currencies)
                </span>
              )}
            </div>
            {bnrStatus?.lastSyncAt && (
              <div className="text-[10px] text-slate-400 dark:text-slate-500">
                Last synced: {new Date(bnrStatus.lastSyncAt).toLocaleString()}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingBnr}
              onClick={() => handleSyncBnr("10days")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingBnr ? "animate-spin" : ""}`} />
              Sync BNR Now
            </button>

            <div className="inline-flex items-center gap-1">
              <select
                aria-label="BNR archive year"
                value={syncYear}
                onChange={(e) => setSyncYear(Number(e.target.value))}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1.5 text-xs"
              >
                {yearOptions.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={syncingBnr}
                onClick={() => handleSyncBnr("year")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Import Year
              </button>
            </div>
          </div>
        </div>

        {syncNotice && (
          <div
            className={`rounded-lg px-3 py-2 text-xs border ${
              syncNotice.type === "ok"
                ? "border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                : "border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
            }`}
          >
            {syncNotice.text}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 max-h-80 overflow-y-auto pr-0.5">
          {fxRates
            .filter((r) => r.currency !== "RON")
            .map((rate) => (
              <label
                key={`${rate.currency}-${rate.rate_to_ron}-${rate.updated_at}`}
                className="flex flex-col gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">{rate.currency}</span>
                  <span
                    className={`rounded px-1 py-0.2 text-[9px] font-semibold uppercase ${
                      rate.source === "bnr"
                        ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                        : "bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300"
                    }`}
                    title={rate.rate_date ? `Date: ${rate.rate_date}` : undefined}
                  >
                    {rate.source === "bnr" ? "BNR" : "Manual"}
                  </span>
                </div>
                <input
                  type="number"
                  step="0.0001"
                  defaultValue={rate.rate_to_ron}
                  onBlur={(e) => {
                    const val = Number(e.target.value);
                    if (val > 0 && val !== rate.rate_to_ron) {
                      api.updateFxRate(rate.currency, val).then(onChanged);
                    }
                  }}
                  className="w-full bg-transparent text-right font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
                />
              </label>
            ))}
        </div>
      </div>

      {/* Exchange Rate History (BNR) */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Exchange Rate History (BNR)
            </h3>
            {historyRows.length > 0 && (
              <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                {historyRows.length} records
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setTableSort((s) => (s === "desc" ? "asc" : "desc"))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
              title="Toggle table date sort order"
            >
              <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
              {tableSort === "desc" ? "Newest" : "Oldest"}
            </button>

            <button
              type="button"
              disabled={historyRows.length === 0}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>

            <button
              type="button"
              disabled={loadingHistory}
              onClick={() => void loadHistory()}
              aria-label="Refresh history"
              title="Refresh history"
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingHistory ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* History Filter Controls Bar */}
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {quickCurrencies.map((currency) => {
                const active = activeHistoryCurrency === currency;
                return (
                  <button
                    key={currency}
                    type="button"
                    onClick={() => setHistoryCurrency(currency)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      active
                        ? "bg-indigo-600 text-white shadow-xs"
                        : "bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                    }`}
                  >
                    {currency}
                  </button>
                );
              })}

              <select
                aria-label="History currency"
                value={activeHistoryCurrency}
                onChange={(e) => setHistoryCurrency(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1 text-xs font-medium"
              >
                {nonRonCurrencies.map((c) => (
                  <option key={c} value={c}>
                    {c} → RON
                  </option>
                ))}
              </select>
            </div>

            <div
              role="group"
              aria-label="History timeframe"
              className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 p-0.5"
            >
              {RANGE_OPTIONS.map((opt) => {
                const active = historyRange === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectRange(opt.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                      active
                        ? "bg-indigo-600 text-white"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {historyRange === "custom" && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-700/80 text-xs">
              <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 font-medium">
                <Calendar className="h-3.5 w-3.5" />
                Range:
              </span>
              <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span>From</span>
                <input
                  type="date"
                  aria-label="History start date"
                  value={customFrom}
                  max={customTo || undefined}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span>To</span>
                <input
                  type="date"
                  aria-label="History end date"
                  value={customTo}
                  min={customFrom || undefined}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-slate-900 dark:text-slate-100"
                />
              </label>
              {(customFrom || customTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomFrom("");
                    setCustomTo("");
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                >
                  Clear
                </button>
              )}
            </div>
          )}
        </div>

        {loadingHistory && historyRows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
            Loading BNR rate history...
          </div>
        ) : historyRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 p-6 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
            {historyRange === "all" ? (
              <p>
                No BNR history stored for {activeHistoryCurrency} yet. Click{" "}
                <strong className="text-slate-700 dark:text-slate-200">Sync BNR Now</strong> or{" "}
                <strong className="text-slate-700 dark:text-slate-200">Import Year</strong> above to download historical rates.
              </p>
            ) : (
              <>
                <p>
                  No BNR records found for {activeHistoryCurrency} in the selected timeframe.
                </p>
                <button
                  type="button"
                  onClick={() => setHistoryRange("all")}
                  className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-slate-50 dark:hover:bg-slate-700"
                >
                  Show All Available History
                </button>
              </>
            )}
          </div>
        ) : (
          <div
            className={`grid grid-cols-1 lg:grid-cols-3 gap-4 items-start transition-opacity ${
              loadingHistory ? "opacity-60" : "opacity-100"
            }`}
          >
            <div className="lg:col-span-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3">
              {chartStats && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1 font-mono">
                      Latest: <strong>{chartStats.latest}</strong>
                    </span>
                    <span className="rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1 font-mono text-slate-600 dark:text-slate-300">
                      Min: {chartStats.min}
                    </span>
                    <span className="rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1 font-mono text-slate-600 dark:text-slate-300">
                      Max: {chartStats.max}
                    </span>
                    <span className="rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1 font-mono text-slate-600 dark:text-slate-300">
                      Avg: {chartStats.avg.toFixed(4)}
                    </span>
                    {hoveredCoord && (
                      <span className="rounded-md bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 px-2 py-1 font-mono text-indigo-700 dark:text-indigo-300">
                        {hoveredCoord.pt.rate_date}: <strong>{hoveredCoord.pt.rate_to_ron}</strong>
                      </span>
                    )}
                  </div>
                  <span
                    className={`font-mono font-semibold ${
                      chartStats.deltaPct > 0
                        ? "text-rose-600 dark:text-rose-400"
                        : chartStats.deltaPct < 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-slate-500"
                    }`}
                  >
                    {chartStats.deltaPct >= 0 ? "+" : ""}
                    {chartStats.deltaPct.toFixed(2)}% over {chartPoints.length} days
                  </span>
                </div>
              )}

              {chartPoints.length >= 2 ? (
                <svg
                  viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
                  onMouseMove={handleChartMouseMove}
                  onMouseLeave={() => setHoveredIndex(null)}
                  className="w-full h-36 overflow-visible cursor-crosshair"
                  role="img"
                  aria-label={`${activeHistoryCurrency} to RON BNR rate chart`}
                >
                  <polyline
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="text-indigo-600 dark:text-indigo-400"
                    points={svgPolyline}
                  />
                  {hoveredCoord && (
                    <g>
                      <line
                        x1={hoveredCoord.x}
                        y1={SVG_PAD_Y / 2}
                        x2={hoveredCoord.x}
                        y2={SVG_HEIGHT - SVG_PAD_Y / 2}
                        stroke="currentColor"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                        className="text-slate-400 dark:text-slate-500"
                      />
                      <circle
                        cx={hoveredCoord.x}
                        cy={hoveredCoord.y}
                        r="4.5"
                        className="fill-indigo-600 dark:fill-indigo-400 stroke-white dark:stroke-slate-900"
                        strokeWidth="2"
                      />
                    </g>
                  )}
                </svg>
              ) : (
                <div className="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
                  At least 2 daily records are needed to draw the trend line.
                </div>
              )}

              <div className="flex justify-between text-[10px] text-slate-400 dark:text-slate-500 font-mono">
                <span>{chartPoints[0]?.rate_date}</span>
                <span>{chartPoints[chartPoints.length - 1]?.rate_date}</span>
              </div>
            </div>

            <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-100 dark:border-slate-800">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">
                      <button
                        type="button"
                        onClick={() => setTableSort((s) => (s === "desc" ? "asc" : "desc"))}
                        className="inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200"
                      >
                        Date
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-3 py-2 text-right font-medium">1 {activeHistoryCurrency}</th>
                    <th className="px-3 py-2 text-right font-medium">Src</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {sortedHistoryRows.map((row) => {
                    const isHovered = hoveredCoord?.pt.rate_date === row.rate_date;
                    return (
                      <tr
                        key={`${row.currency}-${row.rate_date}`}
                        className={
                          isHovered ? "bg-indigo-50/80 dark:bg-indigo-950/40" : undefined
                        }
                      >
                        <td className="px-3 py-1.5 font-mono text-slate-600 dark:text-slate-300">
                          {row.rate_date}
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {row.rate_to_ron}
                        </td>
                        <td className="px-3 py-1.5 text-right uppercase text-[10px] text-emerald-600 dark:text-emerald-400">
                          {row.source}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
