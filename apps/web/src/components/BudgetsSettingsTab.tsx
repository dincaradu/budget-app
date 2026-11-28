import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, History, KeyRound, Plus, RefreshCw, Save } from "lucide-react";
import { api } from "../api";
import type {
  BnrSyncStatus,
  Category,
  FxRate,
  FxRateHistoryRow,
  SettingsStatus,
} from "../types";

export function BudgetsSettingsTab({
  categories,
  fxRates,
  settings,
  onChanged,
}: {
  categories: Category[];
  fxRates: FxRate[];
  settings: SettingsStatus | null;
  onChanged: () => void;
}) {
  const [newCatName, setNewCatName] = useState("");
  const [newCatType, setNewCatType] = useState<"expense" | "income">("expense");
  const [newCatColor, setNewCatColor] = useState("#0ea5e9");
  const [newCatLimit, setNewCatLimit] = useState("500");

  const [aiProviderOverride, setAiProviderOverride] = useState<string | null>(null);
  const aiProvider = aiProviderOverride ?? settings?.aiProvider ?? "gemini";
  const [geminiKey, setGeminiKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // BNR sync & history state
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
  const [historyCurrency, setHistoryCurrency] = useState("EUR");
  const [historyLimit, setHistoryLimit] = useState(90);
  const [historyRows, setHistoryRows] = useState<FxRateHistoryRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const activeHistoryCurrency = nonRonCurrencies.includes(historyCurrency)
    ? historyCurrency
    : nonRonCurrencies[0] ?? "EUR";

  const loadBnrData = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const [status, rows] = await Promise.all([
        api.getFxSyncStatus(),
        api.getFxRateHistory({ currency: activeHistoryCurrency, limit: historyLimit }),
      ]);
      setBnrStatus(status);
      setHistoryRows(rows);
    } finally {
      setLoadingHistory(false);
    }
  }, [activeHistoryCurrency, historyLimit]);

  useEffect(() => {
    void loadBnrData();
  }, [loadBnrData]);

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
      await loadBnrData();
    } catch (err) {
      setSyncNotice({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to sync BNR feed",
      });
    } finally {
      setSyncingBnr(false);
    }
  }

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCatName.trim()) return;
    await api.createCategory({
      name: newCatName,
      type: newCatType,
      color: newCatColor,
      monthlyLimitRon: Number(newCatLimit) || 0,
    });
    setNewCatName("");
    onChanged();
  }

  async function handleSaveAi(e: React.FormEvent) {
    e.preventDefault();
    const payload: Record<string, string> = { aiProvider };
    if (geminiKey.trim()) payload.geminiApiKey = geminiKey.trim();
    if (openaiKey.trim()) payload.openaiApiKey = openaiKey.trim();
    await api.saveSettings(payload);
    setGeminiKey("");
    setOpenaiKey("");
    setSavedNotice("AI settings saved.");
    onChanged();
  }

  // Chronological points for SVG sparkline
  const chartPoints = useMemo(() => [...historyRows].reverse(), [historyRows]);
  const chartStats = useMemo(() => {
    if (chartPoints.length === 0) return null;
    const values = chartPoints.map((p) => Number(p.rate_to_ron));
    const min = Math.min(...values);
    const max = Math.max(...values);
    const latest = values[values.length - 1];
    const first = values[0];
    const deltaPct = first > 0 ? ((latest - first) / first) * 100 : 0;
    return { min, max, latest, deltaPct };
  }, [chartPoints]);

  const svgPolyline = useMemo(() => {
    if (chartPoints.length < 2 || !chartStats) return "";
    const width = 640;
    const height = 130;
    const padX = 8;
    const padY = 12;
    const span = Math.max(1e-6, chartStats.max - chartStats.min);
    return chartPoints
      .map((pt, idx) => {
        const x = padX + (idx / (chartPoints.length - 1)) * (width - padX * 2);
        const y =
          height - padY - ((Number(pt.rate_to_ron) - chartStats.min) / span) * (height - padY * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [chartPoints, chartStats]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Categories & Monthly Limits */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-4">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Categories & Monthly Budget Limits (RON)
        </h3>

        <form onSubmit={handleAddCategory} className="grid grid-cols-12 gap-2 text-xs">
          <input
            type="text"
            placeholder="Category name"
            value={newCatName}
            onChange={(e) => setNewCatName(e.target.value)}
            className="col-span-5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2.5 py-2"
          />
          <select
            value={newCatType}
            onChange={(e) => setNewCatType(e.target.value as "expense" | "income")}
            className="col-span-3 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
          >
            <option value="expense">Expense</option>
            <option value="income">Income</option>
          </select>
          <input
            type="number"
            value={newCatLimit}
            onChange={(e) => setNewCatLimit(e.target.value)}
            placeholder="Limit RON"
            className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2 py-2"
          />
          <input
            type="color"
            value={newCatColor}
            onChange={(e) => setNewCatColor(e.target.value)}
            className="col-span-1 h-9 w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5"
          />
          <button
            type="submit"
            className="col-span-1 flex items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
          </button>
        </form>

        <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
          {categories.map((cat) => (
            <div key={cat.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-3 w-3 rounded-full" style={{ backgroundColor: cat.color }} />
                <span className="font-medium text-slate-800 dark:text-slate-200">{cat.name}</span>
                <span className="text-[10px] uppercase text-slate-400 dark:text-slate-500">{cat.type}</span>
              </div>
              {cat.type === "expense" && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    defaultValue={cat.monthly_limit_ron}
                    onBlur={(e) => {
                      const val = Number(e.target.value) || 0;
                      if (val !== cat.monthly_limit_ron) {
                        api.updateCategory(cat.id, { monthlyLimitRon: val }).then(onChanged);
                      }
                    }}
                    className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1 text-right"
                  />
                  <span className="text-slate-400 dark:text-slate-500">RON</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* FX Rates & AI Settings */}
      <div className="space-y-6">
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

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto pr-0.5">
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

        <form
          onSubmit={handleSaveAi}
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-3"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              AI Receipt Vision Configuration
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Status:{" "}
            <strong className={settings?.aiConfigured ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}>
              {settings?.aiConfigured ? "Configured" : "Not configured (manual fallback active)"}
            </strong>
          </p>

          <div className="space-y-2.5 text-xs">
            <label className="block">
              <span className="text-slate-600 dark:text-slate-400">Preferred Provider</span>
              <select
                value={aiProvider}
                onChange={(e) => setAiProviderOverride(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              >
                <option value="gemini">Google Gemini ({settings?.geminiModel})</option>
                <option value="openai">OpenAI / Compatible ({settings?.openaiModel})</option>
              </select>
            </label>

            <label className="block">
              <span className="text-slate-600 dark:text-slate-400">
                Gemini API Key {settings?.hasGeminiKey ? "(saved)" : ""}
              </span>
              <input
                type="password"
                placeholder="Paste new GEMINI_API_KEY..."
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
            </label>

            <label className="block">
              <span className="text-slate-600 dark:text-slate-400">
                OpenAI API Key {settings?.hasOpenaiKey ? "(saved)" : ""}
              </span>
              <input
                type="password"
                placeholder="Paste new OPENAI_API_KEY..."
                value={openaiKey}
                onChange={(e) => setOpenaiKey(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
            </label>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-emerald-600 dark:text-emerald-400">{savedNotice}</span>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-indigo-500"
            >
              <Save className="h-3.5 w-3.5" /> Save AI Settings
            </button>
          </div>
        </form>
      </div>

      {/* Exchange Rate History (BNR) */}
      <div className="lg:col-span-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Exchange Rate History (BNR)
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label="History currency"
              value={activeHistoryCurrency}
              onChange={(e) => setHistoryCurrency(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
            >
              {nonRonCurrencies.map((c) => (
                <option key={c} value={c}>
                  {c} → RON
                </option>
              ))}
            </select>

            <select
              aria-label="History days"
              value={historyLimit}
              onChange={(e) => setHistoryLimit(Number(e.target.value))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
            >
              <option value={30}>Last 30 records</option>
              <option value={90}>Last 90 records</option>
              <option value={365}>Last 365 records</option>
            </select>
          </div>
        </div>

        {loadingHistory && historyRows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
            Loading BNR rate history...
          </div>
        ) : historyRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No BNR history stored for {activeHistoryCurrency} yet. Click{" "}
            <strong className="text-slate-700 dark:text-slate-200">Sync BNR Now</strong> or{" "}
            <strong className="text-slate-700 dark:text-slate-200">Import Year</strong> above to download historical rates.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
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
                  viewBox="0 0 640 130"
                  className="w-full h-36 overflow-visible"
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
                    <th className="px-3 py-2 text-left font-medium">Date</th>
                    <th className="px-3 py-2 text-right font-medium">1 {activeHistoryCurrency}</th>
                    <th className="px-3 py-2 text-right font-medium">Src</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {historyRows.map((row) => (
                    <tr key={`${row.currency}-${row.rate_date}`}>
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
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
