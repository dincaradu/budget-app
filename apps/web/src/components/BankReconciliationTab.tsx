import { useRef, useState } from "react";
import {
  Check,
  Download,
  FileSpreadsheet,
  Filter,
  Link2,
  PlusCircle,
  Sparkles,
  Trash2,
  Unlink,
  Upload,
  X,
} from "lucide-react";
import { api, formatRon } from "../api";
import type { BankStatusFilter } from "../router";
import {
  formatCardType,
  type BankEntry,
  type BankImport,
  type Card,
  type Category,
  type ColumnMapping,
  type Transaction,
} from "../types";

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BankReconciliationTab({
  entries,
  bankImports,
  unmatchedTransactions,
  categories,
  cards,
  statusFilter,
  onStatusFilterChange,
  onChanged,
}: {
  entries: BankEntry[];
  bankImports: BankImport[];
  unmatchedTransactions: Transaction[];
  categories: Category[];
  cards: Card[];
  statusFilter: BankStatusFilter;
  onStatusFilterChange: (status: BankStatusFilter) => void;
  onChanged: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [csvText, setCsvText] = useState("");
  const [selectedCardId, setSelectedCardId] = useState("");
  const [bankName, setBankName] = useState("Romanian Bank CSV");
  const [bankNameCustomized, setBankNameCustomized] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.previewBankCsv>> | null>(
    null
  );
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // Entry list filters
  const [cardFilter, setCardFilter] = useState("all");
  const [importFilterId, setImportFilterId] = useState<string | null>(null);

  // Match modal state
  const [matchingEntry, setMatchingEntry] = useState<BankEntry | null>(null);
  const [selectedTxId, setSelectedTxId] = useState("");
  const [matchCardId, setMatchCardId] = useState("");
  const [settledRonInput, setSettledRonInput] = useState("");
  const [commissionInput, setCommissionInput] = useState("0");
  const [updateDate, setUpdateDate] = useState(true);

  async function handleFileSelect(file: File) {
    setImportError(null);
    setImportMessage(null);
    const text = await file.text();
    setSelectedFile(file);
    setCsvText(text);
    try {
      const res = await api.previewBankCsv(text);
      setPreview(res);
      setMapping(res.mapping);
    } catch (err) {
      setPreview(null);
      setMapping(null);
      setImportError(err instanceof Error ? err.message : "Failed to preview CSV file");
    }
  }

  function clearSelectedFile() {
    setSelectedFile(null);
    setCsvText("");
    setPreview(null);
    setMapping(null);
    setImportError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function handleCardSelection(nextCardId: string) {
    setSelectedCardId(nextCardId);
    if (!bankNameCustomized) {
      const card = cards.find((c) => c.id === nextCardId);
      if (card) {
        setBankName(card.bank_name || card.name);
      } else {
        setBankName("Romanian Bank CSV");
      }
    }
  }

  async function handlePreview(customMapping?: Partial<ColumnMapping>) {
    if (!csvText.trim()) return;
    const res = await api.previewBankCsv(csvText, undefined, customMapping ?? mapping ?? undefined);
    setPreview(res);
    setMapping(res.mapping);
  }

  async function handleImport() {
    if (!selectedFile) return;
    setImporting(true);
    setImportError(null);
    try {
      const res = await api.importBankFile({
        file: selectedFile,
        bankName,
        cardId: selectedCardId || null,
        delimiter: preview?.delimiter,
        mapping: mapping ?? undefined,
      });
      setImportMessage(
        `Saved "${res.filename}" (${formatFileSize(res.fileSize)}) and imported ${res.insertedCount} new bank entries (${res.duplicateCount} duplicates skipped).`
      );
      clearSelectedFile();
      onChanged();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Failed to import bank statement");
    } finally {
      setImporting(false);
    }
  }

  function openMatchModal(entry: BankEntry, preselectedTxId?: string) {
    setMatchingEntry(entry);
    const firstSuggestion = entry.suggestions[0];
    const txId =
      preselectedTxId ??
      firstSuggestion?.transaction.id ??
      unmatchedTransactions.find((t) =>
        entry.direction === "debit" ? t.type === "expense" : t.type === "income"
      )?.id ??
      "";
    setSelectedTxId(txId);
    const txObj =
      entry.suggestions.find((s) => s.transaction.id === txId)?.transaction ??
      unmatchedTransactions.find((t) => t.id === txId);
    setMatchCardId(txObj?.card_id ?? entry.card_id ?? "");
    setSettledRonInput(String(entry.settled_ron));
    setCommissionInput(String(entry.fee_ron || 0));
  }

  async function submitMatch() {
    if (!matchingEntry || !selectedTxId) return;
    await api.matchBankEntry(matchingEntry.id, {
      transactionId: selectedTxId,
      cardId: matchCardId || null,
      amountRon: Number(settledRonInput) || matchingEntry.settled_ron,
      commissionRon: Number(commissionInput) || 0,
      updateDate,
    });
    setMatchingEntry(null);
    onChanged();
  }

  async function handleQuickCreate(entry: BankEntry) {
    const preferredSlug =
      entry.is_fee_entry === 1
        ? "cat_fees"
        : entry.direction === "credit"
        ? "cat_other_income"
        : "cat_other";
    const defaultCat =
      categories.find((c) => c.id === preferredSlug || c.slug === preferredSlug)?.id ??
      categories.find((c) => c.type === (entry.direction === "credit" ? "income" : "expense"))?.id;
    await api.createTxFromBankEntry(entry.id, {
      categoryId: defaultCat,
      cardId: entry.card_id ?? null,
      commissionRon: entry.fee_ron,
    });
    onChanged();
  }

  async function handleAttachFee(entry: BankEntry, targetTxId: string) {
    if (!targetTxId) return;
    await api.createTxFromBankEntry(entry.id, {
      attachCommissionToTransactionId: targetTxId,
    });
    onChanged();
  }

  const visibleEntries = entries.filter((e) => {
    if (statusFilter !== "all" && e.status !== statusFilter) return false;
    if (importFilterId && e.import_id !== importFilterId) return false;
    if (cardFilter === "unassigned" && e.card_id) return false;
    if (cardFilter !== "all" && cardFilter !== "unassigned" && e.card_id !== cardFilter) {
      return false;
    }
    return true;
  });

  const selectedTx =
    matchingEntry?.suggestions.find((s) => s.transaction.id === selectedTxId)?.transaction ??
    unmatchedTransactions.find((t) => t.id === selectedTxId);

  const activeImport = importFilterId
    ? bankImports.find((imp) => imp.id === importFilterId) ?? null
    : null;

  return (
    <div className="space-y-6">
      {/* File-Only CSV Import Panel */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              Upload Bank Statement File
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Upload your bank statement CSV, associate it with a card, and keep the original file saved for future download.
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.txt"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFileSelect(file);
          }}
        />

        {!selectedFile ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const file = e.dataTransfer.files?.[0];
              if (file) handleFileSelect(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition ${
              dragActive
                ? "border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30"
                : "border-slate-200 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-500 bg-slate-50/60 dark:bg-slate-800/40"
            }`}
          >
            <Upload className="h-7 w-7 mx-auto text-indigo-500 dark:text-indigo-400 mb-2" />
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Click to choose a bank statement file or drag & drop it here
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              Supports CSV / TXT exports (ING, BT, Revolut, BCR, etc.) · File is archived and downloadable later
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/50 dark:bg-indigo-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <FileSpreadsheet className="h-5 w-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {selectedFile.name}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {formatFileSize(selectedFile.size)}
                  {preview ? ` · ${preview.totalRows} rows detected` : ""}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                Change File
              </button>
              <button
                type="button"
                onClick={clearSelectedFile}
                aria-label="Clear selected file"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end">
          <label className="block text-xs">
            <span className="font-medium text-slate-500 dark:text-slate-400">Associated Card</span>
            <select
              value={selectedCardId}
              onChange={(e) => handleCardSelection(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs"
            >
              <option value="">No specific card</option>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({formatCardType(c.card_type)}
                  {c.last4 ? ` •••• ${c.last4}` : ""})
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs">
            <span className="font-medium text-slate-500 dark:text-slate-400">Bank / Statement Label</span>
            <input
              type="text"
              value={bankName}
              onChange={(e) => {
                setBankName(e.target.value);
                setBankNameCustomized(true);
              }}
              placeholder="e.g. ING, BT, Revolut"
              className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 text-xs"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            {preview && selectedFile && (
              <button
                type="button"
                disabled={importing}
                onClick={handleImport}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {importing
                  ? "Saving & Importing..."
                  : `Import ${preview.totalRows} Rows & Save File`}
              </button>
            )}
          </div>
        </div>

        {importError && (
          <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {importError}
          </div>
        )}

        {importMessage && (
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            {importMessage}
          </div>
        )}

        {preview && mapping && (
          <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4">
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Column Mapping (Detected delimiter: <code>{preview.delimiter === "\t" ? "TAB" : preview.delimiter}</code>)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2 text-xs">
              {(
                [
                  ["date", "Date"],
                  ["description", "Description"],
                  ["amount", "Signed Amount"],
                  ["debit", "Debit"],
                  ["credit", "Credit"],
                  ["currency", "Currency"],
                  ["settledRon", "Settled RON"],
                  ["originalAmount", "Orig Amount"],
                  ["feeRon", "Fee / Commission"],
                ] as Array<[keyof ColumnMapping, string]>
              ).map(([field, label]) => (
                <label key={field} className="block">
                  <span className="text-slate-500 dark:text-slate-400">{label}</span>
                  <select
                    value={mapping[field]}
                    onChange={(e) => {
                      const next = { ...mapping, [field]: Number(e.target.value) };
                      setMapping(next);
                      handlePreview(next);
                    }}
                    className="mt-1 w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1"
                  >
                    <option value={-1}>— None —</option>
                    {preview.headers.map((h, i) => (
                      <option key={`${h}-${i}`} value={i}>
                        {h || `Col ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>

            <div className="overflow-x-auto max-h-48">
              <table className="w-full text-xs bg-white dark:bg-slate-900 rounded-lg overflow-hidden">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-left text-slate-400 dark:text-slate-500">
                    <th className="p-2">Date</th>
                    <th className="p-2">Description</th>
                    <th className="p-2">Dir</th>
                    <th className="p-2 text-right">Settled RON</th>
                    <th className="p-2 text-right">Foreign Hint</th>
                    <th className="p-2 text-right">Fee RON</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {preview.previewRows.slice(0, 8).map((r, i) => (
                    <tr key={i}>
                      <td className="p-2 whitespace-nowrap text-slate-600 dark:text-slate-400">{r.bookingDate}</td>
                      <td className="p-2 text-slate-800 dark:text-slate-200">{r.description}</td>
                      <td className="p-2 text-slate-600 dark:text-slate-400">{r.direction}</td>
                      <td className="p-2 text-right font-semibold text-slate-900 dark:text-slate-100">{r.settledRon.toFixed(2)}</td>
                      <td className="p-2 text-right text-indigo-600 dark:text-indigo-400">
                        {r.originalAmount && r.originalCurrency !== "RON"
                          ? `${r.originalAmount} ${r.originalCurrency}`
                          : "—"}
                      </td>
                      <td className="p-2 text-right text-rose-600 dark:text-rose-400">
                        {r.feeRon > 0 ? r.feeRon.toFixed(2) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Saved Bank Statements Archive */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Saved Bank Statements ({bankImports.length})
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Uploaded statement files are archived here so you can download them or update their associated card.
            </p>
          </div>
        </div>

        {bankImports.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400 dark:text-slate-500">
            No bank statements uploaded yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {bankImports.map((imp) => {
              const isFiltered = importFilterId === imp.id;
              return (
                <div
                  key={imp.id}
                  className={`px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 ${
                    isFiltered ? "bg-indigo-50/40 dark:bg-indigo-950/20" : ""
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-xs text-slate-900 dark:text-slate-100">
                        {imp.filename}
                      </span>
                      <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                        {imp.bank_name}
                      </span>
                      {imp.file_size > 0 && (
                        <span className="text-[11px] text-slate-400 dark:text-slate-500">
                          {formatFileSize(imp.file_size)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                      <span>Uploaded {imp.imported_at.slice(0, 10)}</span>
                      <span>· {imp.total_entries} entries</span>
                      <span>· {imp.matched_count} matched</span>
                      <span>· {imp.unmatched_count} pending</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Card for ${imp.filename}`}
                      value={imp.card_id ?? ""}
                      onChange={async (e) => {
                        await api.updateBankImport(imp.id, {
                          cardId: e.target.value || null,
                        });
                        onChanged();
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1 text-xs"
                    >
                      <option value="">No card</option>
                      {cards.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({formatCardType(c.card_type)})
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={() => setImportFilterId(isFiltered ? null : imp.id)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                        isFiltered
                          ? "border-indigo-500 bg-indigo-600 text-white"
                          : "border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      }`}
                    >
                      <Filter className="h-3 w-3" />
                      {isFiltered ? "Showing Entries" : "View Entries"}
                    </button>

                    {imp.has_file && (
                      <a
                        href={api.getBankImportDownloadUrl(imp.id)}
                        download={imp.filename}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteBankImport(imp.id);
                        if (importFilterId === imp.id) setImportFilterId(null);
                        onChanged();
                      }}
                      aria-label={`Delete statement ${imp.filename}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Reconciliation Queue */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Bank Statement Entries & Matching ({visibleEntries.length})
            </h3>
            {activeImport && (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                File: {activeImport.filename}
                <button
                  type="button"
                  onClick={() => setImportFilterId(null)}
                  className="hover:text-indigo-900 dark:hover:text-indigo-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={cardFilter}
              onChange={(e) => setCardFilter(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1 text-xs"
            >
              <option value="all">All cards</option>
              <option value="unassigned">Unassigned statements</option>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
              {(["unmatched", "matched", "all"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => onStatusFilterChange(s)}
                  className={`rounded-md px-3 py-1 capitalize transition ${
                    statusFilter === s
                      ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {visibleEntries.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-400 dark:text-slate-500">
              No {statusFilter === "all" ? "" : statusFilter} bank entries yet.
            </div>
          ) : (
            visibleEntries.map((entry) => (
              <div key={entry.id} className="p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400">{entry.booking_date}</span>
                      <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                        {entry.description}
                      </span>
                      {entry.card_name && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-700 dark:text-slate-200">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: entry.card_color ?? "#6366f1" }}
                          />
                          {entry.card_name}
                        </span>
                      )}
                      {entry.import_filename && (
                        <span className="text-[11px] text-slate-400 dark:text-slate-500">
                          ({entry.import_filename})
                        </span>
                      )}
                      {entry.is_fee_entry === 1 && (
                        <span className="rounded-full bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                          Fee / Commission
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400">
                      <span>
                        Settled:{" "}
                        <strong
                          className={
                            entry.direction === "credit" ? "text-emerald-600 dark:text-emerald-400" : "text-slate-900 dark:text-slate-100"
                          }
                        >
                          {entry.direction === "credit" ? "+" : "-"}
                          {formatRon(entry.settled_ron)}
                        </strong>
                      </span>
                      {entry.original_amount && entry.original_currency !== "RON" && (
                        <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                          Original: {entry.original_amount.toFixed(2)} {entry.original_currency} (implied{" "}
                          {(entry.settled_ron / entry.original_amount).toFixed(4)} RON/
                          {entry.original_currency})
                        </span>
                      )}
                      {entry.fee_ron > 0 && (
                        <span className="text-rose-600 dark:text-rose-400 font-medium">
                          Statement fee: {formatRon(entry.fee_ron)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {entry.status === "unmatched" ? (
                      <>
                        <button
                          onClick={() => openMatchModal(entry)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                        >
                          <Link2 className="h-3.5 w-3.5" /> Match Expense
                        </button>
                        <button
                          onClick={() => handleQuickCreate(entry)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <PlusCircle className="h-3.5 w-3.5" /> Create Tx
                        </button>
                        <button
                          onClick={() => api.ignoreBankEntry(entry.id).then(onChanged)}
                          className="rounded-lg p-1.5 text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200"
                          title="Ignore line"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </>
                    ) : entry.status === "matched" ? (
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-1 rounded-full">
                          <Check className="h-3.5 w-3.5" />
                          Matched: {entry.matched_tx_description ?? "Transaction"}
                        </span>
                        <button
                          onClick={() => api.unmatchBankEntry(entry.id).then(onChanged)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <Unlink className="h-3 w-3" /> Unmatch
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400 dark:text-slate-500">Ignored</span>
                    )}
                  </div>
                </div>

                {/* Smart Suggestions */}
                {entry.status === "unmatched" && entry.suggestions.length > 0 && (
                  <div className="rounded-xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900/60 p-3 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-800 dark:text-indigo-300">
                      <Sparkles className="h-3.5 w-3.5" /> Suggested Matches
                    </div>
                    {entry.suggestions.map((sug) => (
                      <div
                        key={sug.transaction.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 px-3 py-2 text-xs border border-indigo-100 dark:border-indigo-900/60"
                      >
                        <div>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {sug.transaction.description}
                          </span>{" "}
                          <span className="text-slate-500 dark:text-slate-400">
                            ({sug.transaction.date} · {sug.transaction.original_amount}{" "}
                            {sug.transaction.original_currency})
                          </span>
                          <div className="text-[11px] text-indigo-600 dark:text-indigo-400 mt-0.5">
                            Score {sug.score}% · {sug.reasons.join(" · ")}
                            {sug.transaction.original_currency !== "RON" && (
                              <>
                                {" "}
                                · Implied {sug.impliedExchangeRate} vs ref {sug.referenceRate} (
                                {sug.estimatedSpreadRon >= 0 ? "+" : ""}
                                {sug.estimatedSpreadRon} RON)
                              </>
                            )}
                          </div>
                        </div>
                        <button
                          onClick={() => openMatchModal(entry, sug.transaction.id)}
                          className="rounded-md bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-500"
                        >
                          Review & Match
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Separate fee entry quick attach */}
                {entry.status === "unmatched" &&
                  entry.is_fee_entry === 1 &&
                  unmatchedTransactions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-xs bg-rose-50/70 dark:bg-rose-950/30 border border-rose-100 dark:border-rose-900/60 rounded-lg p-2.5">
                      <span className="font-medium text-rose-800 dark:text-rose-300">
                        Attach this {formatRon(entry.settled_ron)} fee as commission to:
                      </span>
                      <select
                        defaultValue=""
                        onChange={(e) => {
                          if (e.target.value) handleAttachFee(entry, e.target.value);
                        }}
                        className="rounded border border-rose-200 dark:border-rose-800/70 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1 text-xs"
                      >
                        <option value="">Select transaction...</option>
                        {unmatchedTransactions.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.date} — {t.description} ({formatRon(t.total_ron)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Match & Commission Modal */}
      {matchingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Match Bank Entry & Set RON / Commissions
              </h3>
              <button
                onClick={() => setMatchingEntry(null)}
                className="rounded p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3 text-xs space-y-1 border border-slate-200 dark:border-slate-700">
              <div className="font-semibold text-slate-800 dark:text-slate-200">{matchingEntry.description}</div>
              <div className="text-slate-600 dark:text-slate-400">
                Date: {matchingEntry.booking_date} · Bank settled:{" "}
                <strong className="text-slate-900 dark:text-slate-100">{formatRon(matchingEntry.settled_ron)}</strong>
                {matchingEntry.fee_ron > 0 && ` · Bank fee: ${formatRon(matchingEntry.fee_ron)}`}
                {matchingEntry.card_name && ` · Card: ${matchingEntry.card_name}`}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Target Manual / Receipt Transaction
              </label>
              <select
                value={selectedTxId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedTxId(nextId);
                  const txObj = unmatchedTransactions.find((t) => t.id === nextId);
                  setMatchCardId(txObj?.card_id ?? matchingEntry.card_id ?? "");
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                {unmatchedTransactions
                  .filter((t) =>
                    matchingEntry.direction === "debit" ? t.type === "expense" : t.type === "income"
                  )
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.date} — {t.description} ({t.original_amount} {t.original_currency})
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Card Assignment
              </label>
              <select
                value={matchCardId}
                onChange={(e) => setMatchCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                <option value="">No card / Cash</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatCardType(c.card_type)})
                  </option>
                ))}
              </select>
            </div>

            {selectedTx && selectedTx.original_currency !== "RON" && (
              <div className="rounded-xl bg-indigo-50 dark:bg-indigo-950/50 p-3 text-xs text-indigo-900 dark:text-indigo-200 space-y-1">
                <div>
                  Original payment:{" "}
                  <strong>
                    {selectedTx.original_amount} {selectedTx.original_currency}
                  </strong>{" "}
                  (manual estimate: {formatRon(selectedTx.amount_ron)})
                </div>
                <div>
                  Bank implied rate:{" "}
                  <strong>
                    {((Number(settledRonInput) || matchingEntry.settled_ron) /
                      selectedTx.original_amount).toFixed(4)}
                  </strong>{" "}
                  RON/{selectedTx.original_currency}
                </div>
                {matchingEntry.settled_ron > selectedTx.amount_ron && (
                  <button
                    type="button"
                    onClick={() => {
                      const spread = Math.max(
                        0,
                        Math.round((matchingEntry.settled_ron - selectedTx.amount_ron) * 100) / 100
                      );
                      setSettledRonInput(String(selectedTx.amount_ron));
                      setCommissionInput(String(spread + (matchingEntry.fee_ron || 0)));
                    }}
                    className="mt-1 inline-block font-semibold text-indigo-700 dark:text-indigo-300 underline"
                  >
                    Split difference ({formatRon(matchingEntry.settled_ron - selectedTx.amount_ron)}) into FX commission
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Settled Principal (RON)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={settledRonInput}
                  onChange={(e) => setSettledRonInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Commission / Fee (RON)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={commissionInput}
                  onChange={(e) => setCommissionInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
              <input
                type="checkbox"
                checked={updateDate}
                onChange={(e) => setUpdateDate(e.target.checked)}
              />
              Update transaction date to bank booking date ({matchingEntry.booking_date})
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setMatchingEntry(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                onClick={submitMatch}
                disabled={!selectedTxId}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                Confirm Match
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
