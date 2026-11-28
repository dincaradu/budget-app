import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Coins, Wallet, X } from "lucide-react";
import { api, formatCurrency, formatRon } from "../api";
import type {
  Card,
  FxRate,
  FxRateLookupResult,
  WalletCurrencyHolding,
  WalletSummary,
} from "../types";

const WALLET_CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF", "BGN"];

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function round6(v: number): number {
  return Math.round((v + Number.EPSILON) * 1000000) / 1000000;
}

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function WalletBalanceModal({
  holding,
  existingCurrencies = [],
  onClose,
  onSaved,
}: {
  holding?: WalletCurrencyHolding;
  existingCurrencies?: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = Boolean(holding);
  const defaultNewCurrency =
    WALLET_CURRENCIES.find((c) => !existingCurrencies.includes(c)) ?? "EUR";

  const [currency, setCurrency] = useState(holding?.currency ?? defaultNewCurrency);
  const [customCurrency, setCustomCurrency] = useState("");
  const [initialBalance, setInitialBalance] = useState(
    holding ? String(holding.initial_balance) : "0"
  );
  const [notes, setNotes] = useState(holding?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const effectiveCurrency = (
    currency === "OTHER" ? customCurrency.trim().toUpperCase() : currency
  ).trim();
  const parsedBalance = Number(initialBalance);
  const previewLiveBalance = holding
    ? round2(
        holding.current_balance -
          holding.initial_balance +
          (Number.isFinite(parsedBalance) ? parsedBalance : 0)
      )
    : Number.isFinite(parsedBalance)
      ? round2(parsedBalance)
      : 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!effectiveCurrency || effectiveCurrency.length > 10) {
      setError("Please provide a valid currency code (e.g., RON, EUR, USD).");
      return;
    }
    if (!Number.isFinite(parsedBalance)) {
      setError("Opening balance must be a valid number.");
      return;
    }

    setSaving(true);
    try {
      await api.setWalletBalance(effectiveCurrency, {
        initialBalance: round2(parsedBalance),
        notes: notes.trim(),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save wallet balance");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isEdit ? `Edit ${holding?.currency} Cash Balance` : "Add Cash Currency"}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!isEdit && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Currency
                </label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                >
                  {WALLET_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                  <option value="OTHER">Other code...</option>
                </select>
              </div>
              {currency === "OTHER" && (
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Currency Code
                  </label>
                  <input
                    type="text"
                    maxLength={8}
                    value={customCurrency}
                    onChange={(e) => setCustomCurrency(e.target.value.toUpperCase())}
                    placeholder="e.g. JPY, SEK"
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm uppercase font-mono"
                  />
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              {isEdit ? `Opening Cash Balance (${effectiveCurrency})` : `Starting Cash (${effectiveCurrency})`}
            </label>
            <input
              type="number"
              step="0.01"
              value={initialBalance}
              onChange={(e) => setInitialBalance(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
            />
          </div>

          {holding && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs text-slate-600 dark:text-slate-300 flex items-center justify-between">
              <span>Live cash balance after edit:</span>
              <strong className="text-slate-900 dark:text-slate-100">
                {formatCurrency(previewLiveBalance, holding.currency)}
              </strong>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes (optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Cash envelope at home, travel cash"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? "Saving..." : isEdit ? "Save Balance" : "Add to Wallet"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function CurrencyExchangeModal({
  wallet,
  cards,
  fxRates,
  initialFromSource = "wallet",
  initialFromCurrency = "RON",
  initialFromCardId = "",
  initialToSource = "wallet",
  initialToCurrency = "EUR",
  onClose,
  onSaved,
}: {
  wallet: WalletSummary | null;
  cards: Card[];
  fxRates: FxRate[];
  initialFromSource?: "wallet" | "card";
  initialFromCurrency?: string;
  initialFromCardId?: string;
  initialToSource?: "wallet" | "card";
  initialToCurrency?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(todayIso);
  const [fromSourceType, setFromSourceType] = useState<"wallet" | "card">(initialFromSource);
  const [fromCardId, setFromCardId] = useState(initialFromCardId || cards[0]?.id || "");
  const [fromCurrency, setFromCurrency] = useState(initialFromCurrency || "RON");
  const [fromAmount, setFromAmount] = useState("");

  const [toSourceType, setToSourceType] = useState<"wallet" | "card">(initialToSource);
  const [toCardId, setToCardId] = useState(cards[0]?.id || "");
  const [toCurrency, setToCurrency] = useState(
    initialToCurrency === initialFromCurrency && initialToSource === "wallet" && initialFromSource === "wallet"
      ? initialFromCurrency === "EUR"
        ? "RON"
        : "EUR"
      : initialToCurrency || "EUR"
  );
  const [toAmount, setToAmount] = useState("");

  const [feeRon, setFeeRon] = useState("0");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [customToAmount, setCustomToAmount] = useState(false);

  const [fromRateLookup, setFromRateLookup] = useState<FxRateLookupResult | null>(null);
  const [toRateLookup, setToRateLookup] = useState<FxRateLookupResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const currencies = useMemo(() => {
    const set = new Set<string>([
      ...WALLET_CURRENCIES,
      ...fxRates.map((r) => r.currency),
      ...(wallet?.holdings.map((h) => h.currency) ?? []),
    ]);
    return Array.from(set);
  }, [fxRates, wallet]);

  useEffect(() => {
    if (fromSourceType === "card" && !fromCardId && cards[0]) {
      setFromCardId(cards[0].id);
      setFromCurrency(cards[0].currency || "RON");
    }
  }, [fromSourceType, fromCardId, cards]);

  useEffect(() => {
    if (toSourceType === "card" && !toCardId && cards[0]) {
      setToCardId(cards[0].id);
      setToCurrency(cards[0].currency || "RON");
    }
  }, [toSourceType, toCardId, cards]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fromCurrency === "RON"
        ? Promise.resolve<FxRateLookupResult>({
            currency: "RON",
            requestedDate: date,
            rateToRon: 1,
            rateDate: null,
            source: "ron",
          })
        : api.lookupFxRate(fromCurrency, date),
      toCurrency === "RON"
        ? Promise.resolve<FxRateLookupResult>({
            currency: "RON",
            requestedDate: date,
            rateToRon: 1,
            rateDate: null,
            source: "ron",
          })
        : api.lookupFxRate(toCurrency, date),
    ])
      .then(([fromRes, toRes]) => {
        if (cancelled) return;
        setFromRateLookup(fromRes);
        setToRateLookup(toRes);
        if (!customToAmount) {
          const parsedFrom = Number(fromAmount);
          if (parsedFrom > 0 && fromRes.rateToRon > 0 && toRes.rateToRon > 0) {
            const computedTo = round2((parsedFrom * fromRes.rateToRon) / toRes.rateToRon);
            setToAmount(computedTo > 0 ? computedTo.toFixed(2) : "");
          }
        }
      })
      .catch(() => {
        // Keep manual inputs intact on lookup error
      });
    return () => {
      cancelled = true;
    };
  }, [fromCurrency, toCurrency, date, customToAmount]);

  const refCrossRate = useMemo(() => {
    const fRate =
      fromCurrency === "RON"
        ? 1
        : fromRateLookup?.rateToRon ??
          fxRates.find((r) => r.currency === fromCurrency)?.rate_to_ron ??
          1;
    const tRate =
      toCurrency === "RON"
        ? 1
        : toRateLookup?.rateToRon ??
          fxRates.find((r) => r.currency === toCurrency)?.rate_to_ron ??
          1;
    return tRate > 0 ? fRate / tRate : 1;
  }, [fromCurrency, toCurrency, fromRateLookup, toRateLookup, fxRates]);

  function handleFromAmountChange(val: string) {
    setFromAmount(val);
    const parsedFrom = Number(val);
    if (parsedFrom > 0 && refCrossRate > 0) {
      if (!customToAmount) {
        setToAmount(round2(parsedFrom * refCrossRate).toFixed(2));
      }
    } else if (!customToAmount) {
      setToAmount("");
    }
  }

  function handleToAmountChange(val: string) {
    setToAmount(val);
    setCustomToAmount(true);
  }

  function handleApplyRefRate() {
    setCustomToAmount(false);
    const parsedFrom = Number(fromAmount);
    if (parsedFrom > 0 && refCrossRate > 0) {
      setToAmount(round2(parsedFrom * refCrossRate).toFixed(2));
    }
  }

  function handleSwap() {
    setFromSourceType(toSourceType);
    setToSourceType(fromSourceType);
    setFromCardId(toCardId);
    setToCardId(fromCardId);
    setFromCurrency(toCurrency);
    setToCurrency(fromCurrency);
    setFromAmount(toAmount);
    setToAmount(fromAmount);
    setCustomToAmount(false);
  }

  const parsedFrom = Number(fromAmount) || 0;
  const parsedTo = Number(toAmount) || 0;
  const parsedFee = Number(feeRon) || 0;
  const impliedRate = parsedFrom > 0 && parsedTo > 0 ? round6(parsedTo / parsedFrom) : 0;

  const fromWalletHolding = wallet?.holdings.find((h) => h.currency === fromCurrency);
  const toWalletHolding = wallet?.holdings.find((h) => h.currency === toCurrency);
  const fromCard = cards.find((c) => c.id === fromCardId);
  const toCard = cards.find((c) => c.id === toCardId);

  const fromBalanceRonPreview =
    fromCurrency === "RON"
      ? parsedFrom
      : round2(parsedFrom * (fromRateLookup?.rateToRon ?? 1));
  const toBalanceRonPreview =
    toCurrency === "RON"
      ? parsedTo
      : fromCurrency === "RON"
        ? fromBalanceRonPreview
        : round2(parsedTo * (toRateLookup?.rateToRon ?? 1));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (fromSourceType === "card" && !fromCardId) {
      setError("Please select a source card.");
      return;
    }
    if (toSourceType === "card" && !toCardId) {
      setError("Please select a destination card.");
      return;
    }
    if (
      fromSourceType === "wallet" &&
      toSourceType === "wallet" &&
      fromCurrency === toCurrency
    ) {
      setError("Source and destination currencies must be different for wallet exchanges.");
      return;
    }
    if (
      fromSourceType === "card" &&
      toSourceType === "card" &&
      fromCardId === toCardId &&
      fromCurrency === toCurrency
    ) {
      setError("Source and destination must be different.");
      return;
    }
    if (!Number.isFinite(parsedFrom) || parsedFrom <= 0) {
      setError("Source amount must be greater than 0.");
      return;
    }
    if (!Number.isFinite(parsedTo) || parsedTo <= 0) {
      setError("Destination amount must be greater than 0.");
      return;
    }
    if (!Number.isFinite(parsedFee) || parsedFee < 0) {
      setError("Fee cannot be negative.");
      return;
    }

    setSaving(true);
    try {
      await api.createExchange({
        date,
        fromSourceType,
        fromCardId: fromSourceType === "card" ? fromCardId : null,
        fromCurrency,
        fromAmount: round2(parsedFrom),
        toSourceType,
        toCardId: toSourceType === "card" ? toCardId : null,
        toCurrency,
        toAmount: round2(parsedTo),
        feeRon: round2(parsedFee),
        description: description.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record exchange");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Coins className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Currency Exchange &amp; Cash Movement
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-3 items-start">
            {/* FROM */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  From (Source)
                </span>
                <div className="inline-flex rounded-md bg-slate-200/70 dark:bg-slate-800 p-0.5 text-[11px] font-medium">
                  {(["wallet", "card"] as const).map((src) => (
                    <button
                      key={src}
                      type="button"
                      disabled={src === "card" && cards.length === 0}
                      onClick={() => {
                        setFromSourceType(src);
                        if (src === "card" && cards[0]) {
                          const target = cards.find((c) => c.id === fromCardId) ?? cards[0];
                          setFromCardId(target.id);
                          setFromCurrency(target.currency || "RON");
                        }
                      }}
                      className={`rounded px-2 py-0.5 capitalize transition disabled:opacity-40 ${
                        fromSourceType === src
                          ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                          : "text-slate-600 dark:text-slate-400"
                      }`}
                    >
                      {src === "wallet" ? "Cash Wallet" : "Card"}
                    </button>
                  ))}
                </div>
              </div>

              {fromSourceType === "card" && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Source Card
                  </label>
                  <select
                    value={fromCardId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setFromCardId(nextId);
                      const c = cards.find((item) => item.id === nextId);
                      if (c) setFromCurrency(c.currency || "RON");
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-xs"
                  >
                    {cards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({formatRon(c.current_balance_ron)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-[1fr_92px] gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Amount Out
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={fromAmount}
                    onChange={(e) => handleFromAmountChange(e.target.value)}
                    placeholder="0.00"
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Currency
                  </label>
                  <select
                    value={fromCurrency}
                    onChange={(e) => {
                      setFromCurrency(e.target.value);
                      setCustomToAmount(false);
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1.5 text-sm"
                  >
                    {currencies.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {fromSourceType === "wallet" ? (
                  <>
                    Current {fromCurrency} cash:{" "}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {formatCurrency(fromWalletHolding?.current_balance ?? 0, fromCurrency)}
                    </strong>
                  </>
                ) : (
                  fromCard && (
                    <>
                      Current card balance:{" "}
                      <strong className="text-slate-800 dark:text-slate-200">
                        {formatRon(fromCard.current_balance_ron)}
                      </strong>
                    </>
                  )
                )}
              </div>
            </div>

            {/* SWAP */}
            <button
              type="button"
              onClick={handleSwap}
              title="Swap source and destination"
              className="rounded-lg border border-slate-200 dark:border-slate-700 p-2 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 self-center justify-self-center"
            >
              <ArrowLeftRight className="h-4 w-4" />
            </button>

            {/* TO */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  To (Destination)
                </span>
                <div className="inline-flex rounded-md bg-slate-200/70 dark:bg-slate-800 p-0.5 text-[11px] font-medium">
                  {(["wallet", "card"] as const).map((src) => (
                    <button
                      key={src}
                      type="button"
                      disabled={src === "card" && cards.length === 0}
                      onClick={() => {
                        setToSourceType(src);
                        if (src === "card" && cards[0]) {
                          const target = cards.find((c) => c.id === toCardId) ?? cards[0];
                          setToCardId(target.id);
                          setToCurrency(target.currency || "RON");
                        }
                      }}
                      className={`rounded px-2 py-0.5 capitalize transition disabled:opacity-40 ${
                        toSourceType === src
                          ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                          : "text-slate-600 dark:text-slate-400"
                      }`}
                    >
                      {src === "wallet" ? "Cash Wallet" : "Card"}
                    </button>
                  ))}
                </div>
              </div>

              {toSourceType === "card" && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Destination Card
                  </label>
                  <select
                    value={toCardId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setToCardId(nextId);
                      const c = cards.find((item) => item.id === nextId);
                      if (c) setToCurrency(c.currency || "RON");
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-xs"
                  >
                    {cards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({formatRon(c.current_balance_ron)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-[1fr_92px] gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Amount Received
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={toAmount}
                    onChange={(e) => handleToAmountChange(e.target.value)}
                    placeholder="0.00"
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Currency
                  </label>
                  <select
                    value={toCurrency}
                    onChange={(e) => {
                      setToCurrency(e.target.value);
                      setCustomToAmount(false);
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1.5 text-sm"
                  >
                    {currencies.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {toSourceType === "wallet" ? (
                  <>
                    Current {toCurrency} cash:{" "}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {formatCurrency(toWalletHolding?.current_balance ?? 0, toCurrency)}
                    </strong>
                  </>
                ) : (
                  toCard && (
                    <>
                      Current card balance:{" "}
                      <strong className="text-slate-800 dark:text-slate-200">
                        {formatRon(toCard.current_balance_ron)}
                      </strong>
                    </>
                  )
                )}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="text-slate-600 dark:text-slate-300">
              {impliedRate > 0 ? (
                <>
                  Applied rate:{" "}
                  <strong className="font-mono text-slate-900 dark:text-slate-100">
                    1 {fromCurrency} = {impliedRate} {toCurrency}
                  </strong>
                  {fromCurrency !== toCurrency && parsedTo > 0 && (
                    <span className="ml-2 text-slate-400">
                      (1 {toCurrency} = {round6(parsedFrom / parsedTo)} {fromCurrency})
                    </span>
                  )}
                </>
              ) : (
                <span>
                  Reference rate: 1 {fromCurrency} ≈ {round6(refCrossRate)} {toCurrency}
                </span>
              )}
            </div>
            {customToAmount && (
              <button
                type="button"
                onClick={handleApplyRefRate}
                className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Use closest ref rate
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Date
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Exchange / ATM Fee (RON)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={feeRon}
                onChange={(e) => setFeeRon(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Description (optional)
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="e.g. Exchange EUR for rent"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes (optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes (exchange house, ATM location...)"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
            />
          </div>

          {parsedFrom > 0 && parsedTo > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-400">
                  {fromSourceType === "wallet"
                    ? `${fromCurrency} Wallet after:`
                    : `${fromCard?.name ?? "Source Card"} after:`}
                </span>
                <strong className="text-slate-900 dark:text-slate-100">
                  {fromSourceType === "wallet"
                    ? formatCurrency(
                        (fromWalletHolding?.current_balance ?? 0) -
                          parsedFrom -
                          (fromCurrency === "RON" ? parsedFee : 0),
                        fromCurrency
                      )
                    : formatRon(
                        (fromCard?.current_balance_ron ?? 0) - fromBalanceRonPreview - parsedFee
                      )}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-400">
                  {toSourceType === "wallet"
                    ? `${toCurrency} Wallet after:`
                    : `${toCard?.name ?? "Destination Card"} after:`}
                </span>
                <strong className="text-emerald-600 dark:text-emerald-400">
                  {toSourceType === "wallet"
                    ? formatCurrency(
                        (toWalletHolding?.current_balance ?? 0) + parsedTo,
                        toCurrency
                      )
                    : formatRon((toCard?.current_balance_ron ?? 0) + toBalanceRonPreview)}
                </strong>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? "Recording..." : "Record Exchange"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
