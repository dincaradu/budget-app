import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Plus,
  ReceiptText,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, formatRon } from "../api";
import { isPlainLeftClick } from "../router";
import { formatCardType, type Card, type Category, type Receipt } from "../types";

interface EditableItem {
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  categoryTag: string;
}

export function ReceiptsTab({
  receipts,
  receiptsLoaded,
  categories,
  cards,
  selectedReceiptId,
  hrefForReceipt,
  onSelectReceipt,
  onChanged,
}: {
  receipts: Receipt[];
  receiptsLoaded: boolean;
  categories: Category[];
  cards: Card[];
  selectedReceiptId: string | null;
  hrefForReceipt: (id: string) => string;
  onSelectReceipt: (id: string | null, options?: { replace?: boolean }) => void;
  onChanged: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [selected, setSelected] = useState<Receipt | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const loadedReceiptIdRef = useRef<string | null>(null);

  // Editor state
  const [merchant, setMerchant] = useState("");
  const [receiptDate, setReceiptDate] = useState("");
  const [currency, setCurrency] = useState("RON");
  const [total, setTotal] = useState("0");
  const expenseCategories = categories.filter((c) => c.type === "expense");
  const defaultGroceriesCatId =
    expenseCategories.find((c) => c.id === "cat_groceries" || c.slug === "cat_groceries")?.id ??
    expenseCategories[0]?.id ??
    "";
  const [categoryId, setCategoryId] = useState(defaultGroceriesCatId);
  const [cardId, setCardId] = useState("");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<EditableItem[]>([]);
  const [saving, setSaving] = useState(false);

  const loadIntoEditor = useCallback(
    (r: Receipt, suggestedCat?: string) => {
      setSelected(r);
      setMerchant(r.merchant);
      setReceiptDate(r.receipt_date);
      setCurrency(r.currency || "RON");
      setTotal(String(r.total || 0));
      setCategoryId(suggestedCat ?? r.category_id ?? defaultGroceriesCatId);
    setCardId(r.card_id ?? "");
    setNotes(r.notes || "");
    setItems(
      (r.items ?? []).map((it) => ({
        name: it.name,
        quantity: Number(it.quantity) || 1,
        unitPrice: Number(it.unitPrice ?? it.unit_price ?? 0),
        totalPrice: Number(it.totalPrice ?? it.total_price ?? 0),
        categoryTag: it.categoryTag ?? it.category_tag ?? "",
      }))
    );
  }, [defaultGroceriesCatId]);

  useEffect(() => {
    if (!selectedReceiptId) {
      loadedReceiptIdRef.current = null;
      setSelected(null);
      return;
    }
    if (loadedReceiptIdRef.current !== selectedReceiptId) {
      const match = receipts.find((r) => r.id === selectedReceiptId);
      if (match) {
        loadedReceiptIdRef.current = match.id;
        loadIntoEditor(match);
      } else if (receiptsLoaded) {
        loadedReceiptIdRef.current = null;
        setSelected(null);
      }
    }
  }, [selectedReceiptId, receipts, receiptsLoaded, loadIntoEditor]);

  async function handleUpload(file: File) {
    setUploading(true);
    setWarning(null);
    try {
      const res = await api.uploadReceipt(file);
      if (res.warning) setWarning(res.warning);
      const fullReceipt: Receipt = {
        ...res.receipt,
        items: res.items,
      };
      loadedReceiptIdRef.current = fullReceipt.id;
      loadIntoEditor(fullReceipt, res.suggestedCategoryId);
      onSelectReceipt(fullReceipt.id);
      onChanged();
    } finally {
      setUploading(false);
    }
  }

  function updateItem(idx: number, patch: Partial<EditableItem>) {
    setItems((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const next = { ...item, ...patch };
        if (patch.quantity !== undefined || patch.unitPrice !== undefined) {
          next.totalPrice = Math.round(next.quantity * next.unitPrice * 100) / 100;
        }
        return next;
      })
    );
  }

  function addItemRow() {
    setItems((prev) => [
      ...prev,
      { name: "", quantity: 1, unitPrice: 0, totalPrice: 0, categoryTag: "" },
    ]);
  }

  async function handleSave(approveToBudget: boolean) {
    if (!selected) return;
    setSaving(true);
    try {
      const itemsSum = Math.round(items.reduce((s, i) => s + (Number(i.totalPrice) || 0), 0) * 100) / 100;
      const numericTotal = Number(total) > 0 ? Number(total) : itemsSum;
      const res = await api.saveReceipt(selected.id, {
        merchant,
        receiptDate,
        currency,
        total: numericTotal,
        categoryId,
        cardId: cardId || null,
        notes,
        approveToBudget,
        items: items.filter((i) => i.name.trim().length > 0),
      });
      loadIntoEditor({ ...res.receipt, items: res.items }, categoryId);
      onChanged();
    } finally {
      setSaving(false);
    }
  }

  const itemsSum = Math.round(items.reduce((s, i) => s + (Number(i.totalPrice) || 0), 0) * 100) / 100;

  return (
    <div className="space-y-6">
      {/* Upload Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            AI Receipt Scanner & Line-Item Tracker
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Upload a receipt photo to extract total + individual items, then add the total to your budget.
          </p>
        </div>

        <label className="cursor-pointer inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500">
          <Camera className="h-4 w-4" />
          {uploading ? "Scanning receipt..." : "Upload Receipt Photo"}
          <input
            type="file"
            accept="image/*"
            className="hidden"
            disabled={uploading}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleUpload(f);
            }}
          />
        </label>
      </div>

      {warning && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{warning}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Saved Receipts List */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 dark:border-slate-800 px-4 py-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
            Uploaded Receipts ({receipts.length})
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[540px] overflow-y-auto">
            {receipts.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400 dark:text-slate-500">
                No receipts uploaded yet.
              </div>
            ) : (
              receipts.map((r) => (
                <a
                  key={r.id}
                  href={hrefForReceipt(r.id)}
                  onClick={(e) => {
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      loadedReceiptIdRef.current = r.id;
                      loadIntoEditor(r);
                      onSelectReceipt(r.id);
                    }
                  }}
                  className={`w-full text-left p-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition flex items-start justify-between gap-2 ${
                    selected?.id === r.id ? "bg-indigo-50/70 dark:bg-indigo-950/40" : ""
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                      {r.merchant || r.original_filename}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {r.receipt_date} · {r.items?.length ?? 0} items
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      {r.total.toFixed(2)} {r.currency}
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-medium ${
                        r.status === "approved" ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {r.status === "approved" ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" /> In Budget
                        </>
                      ) : (
                        "Draft"
                      )}
                    </span>
                  </div>
                </a>
              ))
            )}
          </div>
        </div>

        {/* Receipt & Line Items Editor */}
        <div className="lg:col-span-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs">
          {!selected ? (
            <div className="flex flex-col items-center justify-center py-20 text-slate-400 dark:text-slate-500 text-sm">
              <ReceiptText className="h-10 w-10 mb-2 text-slate-300 dark:text-slate-600" />
              {selectedReceiptId && !receiptsLoaded
                ? "Loading receipt..."
                : selectedReceiptId
                  ? "Receipt not found. Select or upload a receipt to review its total and line items."
                  : "Select or upload a receipt to review its total and line items."}
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Receipt Details & Items
                  </h4>
                  <span className="text-[11px] text-slate-400 dark:text-slate-500">
                    Parsed via: {selected.ai_provider} · File: {selected.original_filename}
                  </span>
                </div>
                <button
                  onClick={async () => {
                    await api.deleteReceipt(selected.id);
                    loadedReceiptIdRef.current = null;
                    setSelected(null);
                    onSelectReceipt(null, { replace: true });
                    onChanged();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-800/70 px-2.5 py-1 text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 overflow-hidden flex items-center justify-center max-h-64">
                  <img
                    src={`/api/uploads/${encodeURIComponent(selected.image_path)}`}
                    alt={selected.original_filename}
                    className="max-h-64 object-contain"
                  />
                </div>

                <div className="md:col-span-2 grid grid-cols-2 gap-3 text-xs">
                  <div className="col-span-2">
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Merchant</label>
                    <input
                      type="text"
                      value={merchant}
                      onChange={(e) => setMerchant(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Date</label>
                    <input
                      type="date"
                      value={receiptDate}
                      onChange={(e) => setReceiptDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Category</label>
                    <select
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    >
                      {expenseCategories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Receipt Total</label>
                    <input
                      type="number"
                      step="0.01"
                      value={total}
                      onChange={(e) => setTotal(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Currency</label>
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    >
                      {["RON", "EUR", "USD", "GBP", "CHF"].map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Card (when approved to budget)</label>
                    <select
                      value={cardId}
                      onChange={(e) => setCardId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    >
                      <option value="">No card / Cash</option>
                      {cards.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({formatCardType(c.card_type)}
                          {c.last4 ? ` ••${c.last4}` : ""})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-2 text-slate-500 dark:text-slate-400">
                    RON Value: <strong className="text-slate-900 dark:text-slate-100">{formatRon(selected.total_ron)}</strong> ·
                    Sum of items:{" "}
                    <strong className="text-indigo-700 dark:text-indigo-400">
                      {itemsSum.toFixed(2)} {currency}
                    </strong>
                    {itemsSum > 0 && Number(total) !== itemsSum && (
                      <button
                        type="button"
                        onClick={() => setTotal(String(itemsSum))}
                        className="ml-2 text-indigo-600 dark:text-indigo-400 underline"
                      >
                        Use items sum
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Line items editor */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Line Items ({items.length})
                  </span>
                  <button
                    type="button"
                    onClick={addItemRow}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Item
                  </button>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                        <th className="p-2">Item Name</th>
                        <th className="p-2 w-20">Qty</th>
                        <th className="p-2 w-24">Unit Price</th>
                        <th className="p-2 w-24">Total</th>
                        <th className="p-2 w-28">Tag</th>
                        <th className="p-2 w-8" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {items.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="p-4 text-center text-slate-400 dark:text-slate-500">
                            No items yet. Click "Add Item" to record products on this receipt.
                          </td>
                        </tr>
                      ) : (
                        items.map((item, idx) => (
                          <tr key={idx}>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={item.name}
                                placeholder="Item name"
                                onChange={(e) => updateItem(idx, { name: e.target.value })}
                                className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2 py-1"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="number"
                                step="0.01"
                                value={item.quantity}
                                onChange={(e) =>
                                  updateItem(idx, { quantity: Number(e.target.value) || 0 })
                                }
                                className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="number"
                                step="0.01"
                                value={item.unitPrice}
                                onChange={(e) =>
                                  updateItem(idx, { unitPrice: Number(e.target.value) || 0 })
                                }
                                className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="number"
                                step="0.01"
                                value={item.totalPrice}
                                onChange={(e) =>
                                  updateItem(idx, { totalPrice: Number(e.target.value) || 0 })
                                }
                                className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1 font-semibold"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={item.categoryTag}
                                placeholder="e.g. Dairy"
                                onChange={(e) => updateItem(idx, { categoryTag: e.target.value })}
                                className="w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2 py-1"
                              />
                            </td>
                            <td className="p-1.5 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setItems((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSave(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Save Draft
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSave(true)}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  {selected.status === "approved"
                    ? "Update Receipt & Budget Entry"
                    : "Approve & Add Total to Budget"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
