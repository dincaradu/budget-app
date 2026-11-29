import { useEffect, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Coins,
  CreditCard,
  Landmark,
  Pencil,
  Plus,
  Ticket,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { api, formatCurrency, formatRon } from "../api";
import {
  formatCardType,
  isBenefitCardType,
  type Card,
  type CardTransfer,
  type CardType,
  type CurrencyExchange,
  type FxRate,
  type SettingsStatus,
  type WalletCurrencyHolding,
  type WalletSummary,
} from "../types";
import { WalletAssistantBar } from "./WalletAssistantBar";
import { CurrencyExchangeModal, WalletBalanceModal } from "./WalletModals";

const CARD_COLORS = [
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#ef4444",
  "#14b8a6",
];

const DEFAULT_CARD_COLORS: Record<CardType, string> = {
  debit: "#6366f1",
  credit: "#ec4899",
  meal_ticket: "#f59e0b",
  vacation: "#0ea5e9",
};

const CARD_TYPE_OPTIONS: Array<{ value: CardType; label: string }> = [
  { value: "debit", label: "Debit Card" },
  { value: "credit", label: "Credit Card" },
  { value: "meal_ticket", label: "Meal Ticket" },
  { value: "vacation", label: "Vacation" },
];

const CARD_TYPE_BADGE_CLASS: Record<CardType, string> = {
  debit: "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300",
  credit: "bg-pink-50 dark:bg-pink-950/60 text-pink-700 dark:text-pink-300",
  meal_ticket: "bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300",
  vacation: "bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300",
};

const CARD_CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF", "BGN"];

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function CardFormModal({
  card,
  onClose,
  onSaved,
}: {
  card?: Card;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = Boolean(card);
  const [name, setName] = useState(card?.name ?? "");
  const [cardType, setCardType] = useState<CardType>(card?.card_type ?? "debit");
  const [bankName, setBankName] = useState(card?.bank_name ?? "");
  const [last4, setLast4] = useState(card?.last4 ?? "");
  const [currency, setCurrency] = useState(card?.currency ?? "RON");
  const [initialBalanceRon, setInitialBalanceRon] = useState(
    card ? String(card.initial_balance_ron) : "0"
  );
  const [creditLimitRon, setCreditLimitRon] = useState(
    card?.credit_limit_ron !== null && card?.credit_limit_ron !== undefined
      ? String(card.credit_limit_ron)
      : ""
  );
  const [color, setColor] = useState(card?.color ?? DEFAULT_CARD_COLORS[card?.card_type ?? "debit"]);
  const [customColorPicked, setCustomColorPicked] = useState(Boolean(card));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("Card name is required.");
      return;
    }
    const parsedBalance = Number(initialBalanceRon);
    if (!Number.isFinite(parsedBalance)) {
      setError("Starting balance must be a valid number.");
      return;
    }
    const parsedLimit =
      cardType === "credit" && creditLimitRon.trim() !== ""
        ? Number(creditLimitRon)
        : null;
    if (parsedLimit !== null && (!Number.isFinite(parsedLimit) || parsedLimit < 0)) {
      setError("Credit limit must be 0 or greater.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        cardType,
        bankName: bankName.trim(),
        last4: last4.trim(),
        currency,
        initialBalanceRon: parsedBalance,
        creditLimitRon: parsedLimit,
        color,
      };
      if (card) {
        await api.updateCard(card.id, payload);
      } else {
        await api.createCard(payload);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save card");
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
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isEdit ? "Edit Card" : "Declare New Card"}
          </h3>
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
          <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
            {CARD_TYPE_OPTIONS.map((typeOpt) => (
              <button
                key={typeOpt.value}
                type="button"
                onClick={() => {
                  setCardType(typeOpt.value);
                  if (!customColorPicked) {
                    setColor(DEFAULT_CARD_COLORS[typeOpt.value]);
                  }
                }}
                className={`rounded-md px-3 py-1.5 transition ${
                  cardType === typeOpt.value
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                {typeOpt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Card Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  cardType === "meal_ticket"
                    ? "e.g. Edenred Ticket Restaurant, Pluxee Gusto, Up Dejun"
                    : cardType === "vacation"
                      ? "e.g. Edenred Vacation, Pluxee Turist, Up Vacanță"
                      : "e.g. ING Debit RON, Revolut Main, BT Star Forte"
                }
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Bank / Issuer
              </label>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder={
                  cardType === "meal_ticket" || cardType === "vacation"
                    ? "e.g. Edenred, Pluxee, Up Romania"
                    : "e.g. ING, Banca Transilvania, Revolut"
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Last 4 Digits
                </label>
                <input
                  type="text"
                  maxLength={4}
                  value={last4}
                  onChange={(e) => setLast4(e.target.value.replace(/[^0-9a-zA-Z]/g, "").slice(0, 4))}
                  placeholder="1234"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Currency
                </label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 text-sm"
                >
                  {CARD_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isEdit ? "Opening Balance (RON)" : "Current / Starting Money (RON)"}
              </label>
              <input
                type="number"
                step="0.01"
                value={initialBalanceRon}
                onChange={(e) => setInitialBalanceRon(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            {cardType === "credit" && (
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Credit Limit (RON, optional)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={creditLimitRon}
                  onChange={(e) => setCreditLimitRon(e.target.value)}
                  placeholder="e.g. 10000"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                />
              </div>
            )}
          </div>

          {card && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
              Current live balance (incl. transactions & transfers):{" "}
              <strong className="text-slate-900 dark:text-slate-100">
                {formatRon(
                  card.current_balance_ron -
                    card.initial_balance_ron +
                    (Number(initialBalanceRon) || 0)
                )}
              </strong>
            </div>
          )}

          <div>
            <span className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
              Card Color
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {CARD_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setColor(c);
                    setCustomColorPicked(true);
                  }}
                  aria-label={`Select color ${c}`}
                  className={`h-7 w-7 rounded-full border-2 transition ${
                    color === c
                      ? "border-slate-900 dark:border-white scale-110"
                      : "border-transparent"
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
              <input
                type="color"
                value={color}
                onChange={(e) => {
                  setColor(e.target.value);
                  setCustomColorPicked(true);
                }}
                className="h-7 w-9 cursor-pointer rounded border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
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
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? "Saving..." : isEdit ? "Save Card" : "Add Card"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function TransferModal({
  cards,
  initialFromCardId,
  onClose,
  onSaved,
}: {
  cards: Card[];
  initialFromCardId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const defaultFrom = initialFromCardId || cards[0]?.id || "";
  const defaultTo = cards.find((c) => c.id !== defaultFrom)?.id ?? "";
  const [fromCardId, setFromCardId] = useState(defaultFrom);
  const [toCardId, setToCardId] = useState(defaultTo);
  const [date, setDate] = useState(todayIso);
  const [amountRon, setAmountRon] = useState("");
  const [feeRon, setFeeRon] = useState("0");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const fromCard = cards.find((c) => c.id === fromCardId);
  const toCard = cards.find((c) => c.id === toCardId);
  const parsedAmount = Number(amountRon) || 0;
  const parsedFee = Number(feeRon) || 0;

  function swapCards() {
    setFromCardId(toCardId);
    setToCardId(fromCardId);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!fromCardId || !toCardId) {
      setError("Please select both source and destination cards.");
      return;
    }
    if (fromCardId === toCardId) {
      setError("Source and destination cards must be different.");
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Amount must be greater than 0.");
      return;
    }
    if (!Number.isFinite(parsedFee) || parsedFee < 0) {
      setError("Fee cannot be negative.");
      return;
    }

    setSaving(true);
    try {
      await api.createCardTransfer({
        fromCardId,
        toCardId,
        date,
        amountRon: parsedAmount,
        feeRon: parsedFee,
        description: description.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to transfer money");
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
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Transfer Money Between Cards
          </h3>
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
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-2 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                From Card
              </label>
              <select
                value={fromCardId}
                onChange={(e) => setFromCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatRon(c.current_balance_ron)})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={swapCards}
              title="Swap cards"
              className="rounded-lg border border-slate-200 dark:border-slate-700 p-2 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 self-end justify-self-center"
            >
              <ArrowLeftRight className="h-4 w-4" />
            </button>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                To Card
              </label>
              <select
                value={toCardId}
                onChange={(e) => setToCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatRon(c.current_balance_ron)})
                  </option>
                ))}
              </select>
            </div>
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
                Amount (RON)
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amountRon}
                onChange={(e) => setAmountRon(e.target.value)}
                placeholder="0.00"
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Transfer Fee (RON)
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
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Description (optional)
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Top up Revolut, pay credit card balance"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes (optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
            />
          </div>

          {fromCard && toCard && parsedAmount > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-400">{fromCard.name} after:</span>
                <strong className="text-slate-900 dark:text-slate-100">
                  {formatRon(fromCard.current_balance_ron - parsedAmount - parsedFee)}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-400">{toCard.name} after:</span>
                <strong className="text-emerald-600 dark:text-emerald-400">
                  {formatRon(toCard.current_balance_ron + parsedAmount)}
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
              {saving ? "Transferring..." : "Transfer Money"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function CardsTab({
  cards,
  transfers,
  wallet,
  exchanges,
  fxRates,
  settings,
  onViewCardTransactions,
  onChanged,
}: {
  cards: Card[];
  transfers: CardTransfer[];
  wallet: WalletSummary | null;
  exchanges: CurrencyExchange[];
  fxRates: FxRate[];
  settings?: SettingsStatus | null;
  onViewCardTransactions: (cardId: string) => void;
  onChanged: () => void | Promise<void>;
}) {
  const [addingCard, setAddingCard] = useState(false);
  const [editingCard, setEditingCard] = useState<Card | null>(null);
  const [transferFromId, setTransferFromId] = useState<string | null>(null);

  const [addingWalletCurrency, setAddingWalletCurrency] = useState(false);
  const [editingHolding, setEditingHolding] = useState<WalletCurrencyHolding | null>(null);
  const [exchangeConfig, setExchangeConfig] = useState<{
    fromSource?: "wallet" | "card";
    fromCurrency?: string;
    fromCardId?: string;
    toSource?: "wallet" | "card";
    toCurrency?: string;
  } | null>(null);

  const debitCards = cards.filter((c) => c.card_type === "debit");
  const creditCards = cards.filter((c) => c.card_type === "credit");
  const mealTicketCards = cards.filter((c) => c.card_type === "meal_ticket");
  const vacationCards = cards.filter((c) => c.card_type === "vacation");
  const benefitCards = [...mealTicketCards, ...vacationCards];
  const liquidCards = cards.filter((c) => !isBenefitCardType(c.card_type));
  const debitBalance = debitCards.reduce((s, c) => s + c.current_balance_ron, 0);
  const creditBalance = creditCards.reduce((s, c) => s + c.current_balance_ron, 0);
  const liquidCardBalance = debitBalance + creditBalance;
  const mealTicketBalance = mealTicketCards.reduce((s, c) => s + c.current_balance_ron, 0);
  const vacationBalance = vacationCards.reduce((s, c) => s + c.current_balance_ron, 0);
  const benefitBalance = mealTicketBalance + vacationBalance;
  const walletTotalRon = wallet?.totalBalanceRon ?? 0;
  const totalLiquidityRon = liquidCardBalance + walletTotalRon;
  const holdings = wallet?.holdings ?? [];

  return (
    <div className="space-y-6">
      {/* KPI Summary */}
      <div
        className={`grid grid-cols-1 sm:grid-cols-2 ${
          benefitCards.length > 0 ? "lg:grid-cols-5" : "lg:grid-cols-4"
        } gap-4`}
      >
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Total Liquidity (Cards + Cash)</span>
            <Wallet className="h-4 w-4 text-indigo-500" />
          </div>
          <div
            className={`mt-2 text-2xl font-bold ${
              totalLiquidityRon < 0
                ? "text-rose-600 dark:text-rose-400"
                : "text-slate-900 dark:text-slate-100"
            }`}
          >
            {formatRon(totalLiquidityRon)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {liquidCards.length} liquid cards · {holdings.length} wallet currencies
          </div>
          {benefitCards.length > 0 && (
            <div className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">
              + {formatRon(benefitBalance)} in benefits
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Cash Wallet ({holdings.length})</span>
            <Coins className="h-4 w-4 text-emerald-500" />
          </div>
          <div
            className={`mt-2 text-2xl font-bold ${
              walletTotalRon < 0
                ? "text-rose-600 dark:text-rose-400"
                : "text-slate-900 dark:text-slate-100"
            }`}
          >
            {formatRon(walletTotalRon)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Multi-currency physical cash
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Debit Cards ({debitCards.length})</span>
            <Landmark className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {formatRon(debitBalance)}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Credit Cards ({creditCards.length})</span>
            <CreditCard className="h-4 w-4 text-pink-500" />
          </div>
          <div
            className={`mt-2 text-2xl font-bold ${
              creditBalance < 0
                ? "text-rose-600 dark:text-rose-400"
                : "text-slate-900 dark:text-slate-100"
            }`}
          >
            {formatRon(creditBalance)}
          </div>
        </div>

        {benefitCards.length > 0 && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
              <span>Benefit Cards ({benefitCards.length})</span>
              <Ticket className="h-4 w-4 text-amber-500" />
            </div>
            <div
              className={`mt-2 text-2xl font-bold ${
                benefitBalance < 0
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-slate-900 dark:text-slate-100"
              }`}
            >
              {formatRon(benefitBalance)}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Meal: {formatRon(mealTicketBalance)} · Vacation: {formatRon(vacationBalance)}
            </div>
          </div>
        )}
      </div>

      {/* Expanding Cards & Wallet Assistant */}
      <WalletAssistantBar
        cards={cards}
        wallet={wallet}
        settings={settings}
        onChanged={onChanged}
      />

      {/* Cash Wallet Section */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Cash Wallet (Multi-Currency)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Hold cash across currencies, exchange between currencies or cards, and cover future foreign-currency bills automatically.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setExchangeConfig({ fromSource: "wallet", toSource: "wallet" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Coins className="h-4 w-4 text-indigo-500" />
              Exchange Currency
            </button>
            <button
              type="button"
              onClick={() => setAddingWalletCurrency(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Plus className="h-4 w-4" />
              Add Currency
            </button>
          </div>
        </div>

        {holdings.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-8 text-center space-y-2.5">
            <Wallet className="h-8 w-8 mx-auto text-slate-300 dark:text-slate-600" />
            <div className="text-sm font-medium text-slate-700 dark:text-slate-200">
              Your Cash Wallet is empty
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Add starting cash in RON, EUR, USD, or any currency, or withdraw/exchange from a card. Simulated cash payments in foreign currencies will automatically check your wallet first.
            </p>
            <div className="pt-1 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => setAddingWalletCurrency(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Plus className="h-3.5 w-3.5" />
                Set Opening Cash
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {holdings.map((h) => (
              <div
                key={h.currency}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden flex flex-col justify-between"
              >
                <div className="h-1.5 w-full bg-emerald-500" />
                <div className="p-5 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          {h.currency} Cash
                        </span>
                        <span className="rounded-full bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-700 dark:text-emerald-300">
                          Wallet
                        </span>
                      </div>
                      {h.notes && (
                        <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {h.notes}
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] uppercase tracking-wide text-slate-400 dark:text-slate-500">
                      Available Cash
                    </div>
                    <div
                      className={`mt-0.5 text-2xl font-bold tabular-nums ${
                        h.current_balance < 0
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-slate-900 dark:text-slate-100"
                      }`}
                    >
                      {formatCurrency(h.current_balance, h.currency)}
                    </div>
                    {h.currency !== "RON" && (
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        ≈ {formatRon(h.current_balance_ron)} (@{h.fx_rate_to_ron})
                      </div>
                    )}
                  </div>

                  <div className="text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-2.5 flex flex-wrap gap-x-3 gap-y-1">
                    <span>Opening: {formatCurrency(h.initial_balance, h.currency)}</span>
                    {h.exchanges_in > 0 && (
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{h.exchanges_in.toFixed(2)} exch in
                      </span>
                    )}
                    {h.exchanges_out > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">
                        -{h.exchanges_out.toFixed(2)} exch out
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExchangeConfig({
                            fromSource: "wallet",
                            fromCurrency: h.currency,
                            toSource: "wallet",
                            toCurrency: h.currency === "EUR" ? "RON" : "EUR",
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Coins className="h-3 w-3" /> Exchange
                      </button>
                      <button
                        type="button"
                        onClick={() => onViewCardTransactions("unassigned")}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                      >
                        Cash Tx
                      </button>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setEditingHolding(h)}
                        aria-label={`Edit ${h.currency} wallet`}
                        className="rounded p-1.5 text-slate-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-600 dark:hover:text-indigo-400"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      {h.updated_at !== null && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteWalletBalance(h.currency);
                            onChanged();
                          }}
                          aria-label={`Reset ${h.currency} opening balance`}
                          title="Remove opening balance entry"
                          className="rounded p-1.5 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Your Cards
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Track balances per card, assign transactions and bank statements, and move money between cards.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={cards.length < 2}
            onClick={() => setTransferFromId(cards[0]?.id ?? "")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <ArrowLeftRight className="h-4 w-4" />
            Transfer Money
          </button>
          <button
            type="button"
            onClick={() => setAddingCard(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
            Add Card
          </button>
        </div>
      </div>

      {/* Cards Grid */}
      {cards.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <CreditCard className="h-10 w-10 mx-auto text-slate-300 dark:text-slate-600" />
          <div className="text-sm font-medium text-slate-700 dark:text-slate-200">
            No cards declared yet
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Add your debit, credit, meal ticket, and vacation cards with their current balances so you can assign transactions, transfer funds between cards, and link uploaded bank statements.
          </p>
          <button
            type="button"
            onClick={() => setAddingCard(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
            Declare First Card
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {cards.map((card) => (
            <div
              key={card.id}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden flex flex-col justify-between"
            >
              <div className="h-1.5 w-full" style={{ backgroundColor: card.color }} />
              <div className="p-5 space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                        {card.name}
                      </h3>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          CARD_TYPE_BADGE_CLASS[card.card_type] ?? CARD_TYPE_BADGE_CLASS.debit
                        }`}
                      >
                        {formatCardType(card.card_type)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      {card.bank_name && <span>{card.bank_name}</span>}
                      {card.last4 && <span className="font-mono">•••• {card.last4}</span>}
                      {card.currency !== "RON" && (
                        <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold">
                          {card.currency}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="text-[11px] uppercase tracking-wide text-slate-400 dark:text-slate-500">
                    Current Balance
                  </div>
                  <div
                    className={`mt-0.5 text-2xl font-bold tabular-nums ${
                      card.current_balance_ron < 0
                        ? "text-rose-600 dark:text-rose-400"
                        : "text-slate-900 dark:text-slate-100"
                    }`}
                  >
                    {formatRon(card.current_balance_ron)}
                  </div>
                  {card.credit_limit_ron !== null && (
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Credit limit: {formatRon(card.credit_limit_ron)}
                    </div>
                  )}
                </div>

                <div className="text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-3 flex flex-wrap gap-x-3 gap-y-1">
                  <span>Opening: {formatRon(card.initial_balance_ron)}</span>
                  <span>{card.tx_count} tx</span>
                  <span>{card.statement_count} statements</span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1.5">
                    {cards.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => setTransferFromId(card.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <ArrowLeftRight className="h-3 w-3" /> Transfer
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onViewCardTransactions(card.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                    >
                      Transactions
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingCard(card)}
                      aria-label={`Edit ${card.name}`}
                      className="rounded p-1.5 text-slate-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteCard(card.id);
                        onChanged();
                      }}
                      aria-label={`Delete ${card.name}`}
                      className="rounded p-1.5 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Currency Exchanges & Cash Movements History */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Currency Exchanges &amp; Cash Movements ({exchanges.length})
          </h3>
        </div>

        {exchanges.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400 dark:text-slate-500">
            No currency exchanges or cash withdrawals recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Route</th>
                  <th className="px-4 py-2.5">Description</th>
                  <th className="px-4 py-2.5 text-right">Out</th>
                  <th className="px-4 py-2.5 text-right">In</th>
                  <th className="px-4 py-2.5 text-right">Fee</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {exchanges.map((ex) => (
                  <tr key={ex.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/60">
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {ex.date}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            backgroundColor:
                              ex.from_source_type === "wallet"
                                ? "#10b981"
                                : ex.from_card_color ?? "#64748b",
                          }}
                        />
                        {ex.from_source_type === "wallet"
                          ? `${ex.from_currency} Wallet`
                          : ex.from_card_name || "Card"}
                        <ArrowRight className="h-3 w-3 text-slate-400" />
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            backgroundColor:
                              ex.to_source_type === "wallet"
                                ? "#10b981"
                                : ex.to_card_color ?? "#64748b",
                          }}
                        />
                        {ex.to_source_type === "wallet"
                          ? `${ex.to_currency} Wallet`
                          : ex.to_card_name || "Card"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      <div>{ex.description}</div>
                      {ex.from_currency !== ex.to_currency && (
                        <div className="text-[11px] text-slate-400 dark:text-slate-500">
                          1 {ex.from_currency} = {ex.exchange_rate} {ex.to_currency}
                          {ex.notes ? ` · ${ex.notes}` : ""}
                        </div>
                      )}
                      {ex.from_currency === ex.to_currency && ex.notes && (
                        <div className="text-[11px] text-slate-400 dark:text-slate-500">
                          {ex.notes}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      -{formatCurrency(ex.from_amount, ex.from_currency)}
                    </td>
                    <td className="px-4 py-3 text-right text-xs font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                      +{formatCurrency(ex.to_amount, ex.to_currency)}
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-rose-600 dark:text-rose-400 whitespace-nowrap">
                      {ex.fee_ron > 0 ? formatRon(ex.fee_ron) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteExchange(ex.id);
                          onChanged();
                        }}
                        aria-label={`Delete exchange ${ex.description}`}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Transfers History */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Card Transfers ({transfers.length})
          </h3>
        </div>

        {transfers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400 dark:text-slate-500">
            No transfers between cards recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Route</th>
                  <th className="px-4 py-2.5">Description</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-4 py-2.5 text-right">Fee</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {transfers.map((trf) => (
                  <tr key={trf.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/60">
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {trf.date}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: trf.from_card_color ?? "#64748b" }}
                        />
                        {trf.from_card_name}
                        <ArrowRight className="h-3 w-3 text-slate-400" />
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: trf.to_card_color ?? "#64748b" }}
                        />
                        {trf.to_card_name}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      <div>{trf.description}</div>
                      {trf.notes && (
                        <div className="text-[11px] text-slate-400 dark:text-slate-500">
                          {trf.notes}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {formatRon(trf.amount_ron)}
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-rose-600 dark:text-rose-400 whitespace-nowrap">
                      {trf.fee_ron > 0 ? formatRon(trf.fee_ron) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteCardTransfer(trf.id);
                          onChanged();
                        }}
                        aria-label={`Delete transfer ${trf.description}`}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {addingCard && (
        <CardFormModal
          onClose={() => setAddingCard(false)}
          onSaved={() => {
            setAddingCard(false);
            onChanged();
          }}
        />
      )}

      {editingCard && (
        <CardFormModal
          card={editingCard}
          onClose={() => setEditingCard(null)}
          onSaved={() => {
            setEditingCard(null);
            onChanged();
          }}
        />
      )}

      {transferFromId !== null && cards.length >= 2 && (
        <TransferModal
          cards={cards}
          initialFromCardId={transferFromId}
          onClose={() => setTransferFromId(null)}
          onSaved={() => {
            setTransferFromId(null);
            onChanged();
          }}
        />
      )}

      {(addingWalletCurrency || editingHolding) && (
        <WalletBalanceModal
          holding={editingHolding ?? undefined}
          existingCurrencies={holdings.map((h) => h.currency)}
          onClose={() => {
            setAddingWalletCurrency(false);
            setEditingHolding(null);
          }}
          onSaved={() => {
            setAddingWalletCurrency(false);
            setEditingHolding(null);
            onChanged();
          }}
        />
      )}

      {exchangeConfig !== null && (
        <CurrencyExchangeModal
          wallet={wallet}
          cards={cards}
          fxRates={fxRates}
          initialFromSource={exchangeConfig.fromSource}
          initialFromCurrency={exchangeConfig.fromCurrency}
          initialFromCardId={exchangeConfig.fromCardId}
          initialToSource={exchangeConfig.toSource}
          initialToCurrency={exchangeConfig.toCurrency}
          onClose={() => setExchangeConfig(null)}
          onSaved={() => {
            setExchangeConfig(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
