import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  FastForward,
  FileText,
  Loader2,
  Lock,
  Percent,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, formatRon } from "../api";
import { addDaysIso } from "../utils/date";
import type {
  Card,
  Category,
  CustomInstallmentInput,
  FxRate,
  Loan,
  LoanDetail,
  LoanInstallment,
  LoanPrefillAdjustment,
  LoanScheduleMergeSummary,
  LoanScheduleMode,
  LoanType,
  ParsedLoanScheduleResult,
  PrepaymentKind,
  PrepaymentPreview,
  PrepaymentStrategy,
} from "../types";

const ADJUSTMENT_FIELD_LABELS: Record<LoanPrefillAdjustment["field"], string> = {
  lender: "Lender",
  loanType: "Loan Type",
  currency: "Currency",
  dueDay: "Due Day",
  defaultCardId: "Payment Card",
  defaultCategoryId: "Category",
  color: "Color",
  trackPaymentsFrom: "Budget Cutoff",
  name: "Loan Name",
};

const LOAN_COLORS = [
  "#e11d48",
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
];

const LOAN_CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF", "BGN"];

const LOAN_TYPE_OPTIONS: Array<{ value: LoanType; label: string }> = [
  { value: "mortgage", label: "Mortgage" },
  { value: "personal", label: "Personal Loan" },
  { value: "auto", label: "Auto Loan" },
  { value: "shopping", label: "Shopping / BNPL" },
  { value: "other", label: "Other" },
];

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addMonthsToDate(baseDate: string, monthsToAdd: number, dueDay: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(baseDate);
  const y = match ? Number(match[1]) : new Date().getFullYear();
  const m = match ? Number(match[2]) : new Date().getMonth() + 1;
  const startDay = match ? Number(match[3]) : 1;
  const clampedDay = Math.min(31, Math.max(1, Math.floor(dueDay || 1)));
  const extra = startDay > clampedDay ? 1 : 0;
  const totalMonth = m - 1 + extra + monthsToAdd;
  const targetY = y + Math.floor(totalMonth / 12);
  const targetM = ((totalMonth % 12) + 12) % 12;
  const daysInMonth = new Date(Date.UTC(targetY, targetM + 1, 0)).getUTCDate();
  const finalDay = Math.min(clampedDay, daysInMonth);
  return `${targetY}-${String(targetM + 1).padStart(2, "0")}-${String(finalDay).padStart(2, "0")}`;
}

function estimateMonthlyPayment(principal: number, apr: number, termMonths: number): number {
  if (principal <= 0 || termMonths <= 0) return 0;
  if (apr <= 0) return Math.round((principal / termMonths) * 100) / 100;
  const r = apr / 100 / 12;
  const factor = Math.pow(1 + r, termMonths);
  if (!Number.isFinite(factor) || factor <= 1) return Math.round((principal / termMonths) * 100) / 100;
  return Math.round(((principal * (r * factor)) / (factor - 1)) * 100) / 100;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

interface EditableCustomRow {
  scheduledDueDate: string;
  principalAmount: string;
  interestAmount: string;
  feeAmount: string;
  status: "scheduled" | "paid";
  paidDate: string | null;
  isEstimated?: boolean;
  notes: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Modal to paste loan schedule text or upload one or more PDF/CSV/TXT/image documents for AI extraction & prefill. */
export function LoanImportModal({
  targetLoan,
  onClose,
  onParsed,
}: {
  targetLoan?: { id: string; name: string } | null;
  onClose: () => void;
  onParsed: (result: ParsedLoanScheduleResult) => void;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [expectedInstallments, setExpectedInstallments] = useState("");
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !parsing) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, parsing]);

  function handleAddFiles(incoming: FileList | File[] | null) {
    if (!incoming || incoming.length === 0) return;
    setError(null);
    const list = Array.from(incoming);
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}:${f.lastModified}`));
      const next = [...prev];
      for (const f of list) {
        const key = `${f.name}:${f.size}:${f.lastModified}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push(f);
        }
      }
      if (next.length > 12) {
        setError("You can upload up to 12 files at once.");
        return next.slice(0, 12);
      }
      return next;
    });
  }

  function handleRemoveFile(index: number) {
    setError(null);
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() && files.length === 0) {
      setError("Paste a loan schedule or upload at least one document first.");
      return;
    }
    setError(null);
    setParsing(true);
    try {
      const parsedCount = Number(expectedInstallments);
      const result = await api.parseLoanSchedule({
        text: text.trim() || undefined,
        files,
        expectedInstallments:
          Number.isFinite(parsedCount) && parsedCount >= 1 ? Math.floor(parsedCount) : null,
        loanId: targetLoan?.id,
      });
      onParsed(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to extract loan schedule");
    } finally {
      setParsing(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !parsing) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[92vh] overflow-y-auto"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {targetLoan ? `Update Schedule with AI — ${targetLoan.name}` : "Import Loan Schedule"}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {targetLoan
                  ? "Paste a month-by-month breakdown or upload PDFs, CSVs, TXT files, or screenshots. Already paid/settled installments stay untouched, and unrecorded past rows default to history-only."
                  : "Paste a month-by-month payment list or upload one or more PDFs, CSVs, TXT files, or screenshots to extract and prefill your loan."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={parsing}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="loan-import-text"
              className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
            >
              Paste Installment List / Schedule Text
            </label>
            <textarea
              id="loan-import-text"
              rows={8}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                "Paste text from your banking app, BNPL portal, or statement...\ne.g. Detalii plan de rate / Rata 1 / Plătit la 05 Oct / Valoare principal..."
              }
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2.5 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleAddFiles(e.dataTransfer.files);
            }}
            className={`rounded-xl border border-dashed p-3.5 space-y-2.5 transition ${
              dragging
                ? "border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30"
                : "border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.csv,.txt,.tsv,.json,.md,.png,.jpg,.jpeg,.webp,application/pdf,text/csv,text/plain,image/*"
              className="hidden"
              onChange={(e) => {
                handleAddFiles(e.target.files);
                e.target.value = "";
              }}
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {files.length > 0
                    ? `${files.length} file${files.length > 1 ? "s" : ""} attached (supports multiple screenshots/pages)`
                    : "Or drag & drop multiple screenshots, PDFs, CSVs, or TXT files here"}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {files.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setFiles([]);
                    }}
                    disabled={parsing}
                    className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                  >
                    Clear all
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={parsing}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {files.length > 0 ? "Add More Files" : "Upload Documents"}
                </button>
              </div>
            </div>

            {files.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {files.map((f, idx) => (
                  <div
                    key={`${f.name}-${f.size}-${f.lastModified}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-xs max-w-full"
                  >
                    <span className="truncate max-w-[200px] font-medium text-slate-800 dark:text-slate-200">
                      {f.name}
                    </span>
                    <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                      ({formatBytes(f.size)})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveFile(idx)}
                      disabled={parsing}
                      aria-label={`Remove ${f.name}`}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-700"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 px-3.5 py-2.5">
            <div className="min-w-0">
              <label
                htmlFor="loan-import-expected-count"
                className="block text-xs font-medium text-slate-700 dark:text-slate-200"
              >
                Total installments (optional)
              </label>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Helps estimate remaining months if the document collapses future payments into one
                balance.
              </p>
            </div>
            <input
              id="loan-import-expected-count"
              type="number"
              min={1}
              max={600}
              value={expectedInstallments}
              onChange={(e) => setExpectedInstallments(e.target.value)}
              placeholder="Auto-detect"
              className="w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={parsing}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={parsing || (!text.trim() && files.length === 0)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 transition"
            >
              {parsing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Processing...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  {targetLoan ? "Extract & Preview Update" : "Extract & Prefill Loan"}
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal for creating a new loan (auto-calculated or custom schedule) or editing loan settings. */
export function LoanFormModal({
  loanDetail,
  initialPrefill,
  cards,
  categories,
  onClose,
  onSaved,
}: {
  loanDetail?: LoanDetail | null;
  initialPrefill?: ParsedLoanScheduleResult | null;
  cards: Card[];
  categories: Category[];
  onClose: () => void;
  onSaved: (detail: LoanDetail) => void;
}) {
  const existingLoan = loanDetail?.loan;
  const isEdit = Boolean(existingLoan);
  const prefill = !isEdit ? initialPrefill ?? null : null;
  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "expense"),
    [categories]
  );

  const defaultCatId =
    existingLoan?.default_category_id ??
    expenseCategories.find((c) => c.id === "cat_loans" || c.slug === "cat_loans")?.id ??
    expenseCategories[0]?.id ??
    "";

  const currencyOptions = useMemo(() => {
    if (prefill?.currency && !LOAN_CURRENCIES.includes(prefill.currency)) {
      return [prefill.currency, ...LOAN_CURRENCIES];
    }
    return LOAN_CURRENCIES;
  }, [prefill?.currency]);

  const [name, setName] = useState(existingLoan?.name ?? prefill?.name ?? "");
  const [lender, setLender] = useState(existingLoan?.lender ?? prefill?.lender ?? "");
  const [loanType, setLoanType] = useState<LoanType>(
    existingLoan?.loan_type ?? prefill?.loanType ?? "mortgage"
  );
  const [scheduleMode, setScheduleMode] = useState<LoanScheduleMode>(
    existingLoan?.schedule_mode ?? (prefill ? "custom" : "generated")
  );
  const [principal, setPrincipal] = useState(
    existingLoan ? String(existingLoan.principal) : prefill ? String(prefill.principal) : ""
  );
  const [currency, setCurrency] = useState(
    existingLoan?.currency ?? prefill?.currency ?? "RON"
  );
  const [apr, setApr] = useState(
    existingLoan
      ? String(existingLoan.annual_interest_rate)
      : prefill
        ? String(prefill.annualInterestRate)
        : "5.9"
  );
  const [termMonths, setTermMonths] = useState(
    existingLoan
      ? String(existingLoan.term_months)
      : prefill
        ? String(prefill.termMonths || prefill.installments.length || 12)
        : "60"
  );
  const [startDate, setStartDate] = useState(
    existingLoan?.start_date ?? prefill?.startDate ?? todayIso()
  );
  const [dueDay, setDueDay] = useState(
    existingLoan ? String(existingLoan.due_day) : prefill ? String(prefill.dueDay) : "15"
  );
  const [trackPaymentsFrom, setTrackPaymentsFrom] = useState(
    existingLoan?.track_payments_from ?? prefill?.trackPaymentsFrom ?? ""
  );
  const [markPastAsPaid, setMarkPastAsPaid] = useState(false);
  const [defaultCardId, setDefaultCardId] = useState(
    existingLoan?.default_card_id ?? prefill?.defaultCardId ?? ""
  );
  const [defaultCategoryId, setDefaultCategoryId] = useState(
    existingLoan?.default_category_id ?? prefill?.defaultCategoryId ?? defaultCatId
  );
  const [canBePostponed, setCanBePostponed] = useState<boolean>(
    Boolean(existingLoan?.can_be_postponed)
  );
  const [maxPostponeDays, setMaxPostponeDays] = useState<string>(
    existingLoan?.max_postpone_days !== null && existingLoan?.max_postpone_days !== undefined
      ? String(existingLoan.max_postpone_days)
      : ""
  );
  const [color, setColor] = useState(existingLoan?.color ?? prefill?.color ?? "#e11d48");
  const [notes, setNotes] = useState(existingLoan?.notes ?? prefill?.notes ?? "");
  const [revertedFields, setRevertedFields] = useState<Set<string>>(() => new Set());

  const [customRows, setCustomRows] = useState<EditableCustomRow[]>(() => {
    if (loanDetail && loanDetail.loan.schedule_mode === "custom") {
      const unpaid = loanDetail.installments.filter((i) => i.status !== "paid");
      if (unpaid.length > 0) {
        return unpaid.map((i) => ({
          scheduledDueDate: i.scheduled_due_date,
          principalAmount: String(i.principal_amount),
          interestAmount: String(i.interest_amount),
          feeAmount: String(i.fee_amount),
          status: "scheduled",
          paidDate: null,
          notes: i.notes ?? "",
        }));
      }
    }
    if (prefill && prefill.installments.length > 0) {
      return prefill.installments.map((inst) => ({
        scheduledDueDate: inst.scheduledDueDate,
        principalAmount: String(inst.principalAmount),
        interestAmount: String(inst.interestAmount),
        feeAmount: String(inst.feeAmount),
        status: inst.status === "paid" ? "paid" : "scheduled",
        paidDate: inst.paidDate ?? null,
        isEstimated: inst.isEstimated,
        notes: inst.notes ?? "",
      }));
    }
    const base = todayIso();
    return [
      {
        scheduledDueDate: addMonthsToDate(base, 0, 15),
        principalAmount: "400",
        interestAmount: "30",
        feeAmount: "10",
        status: "scheduled",
        paidDate: null,
        notes: "",
      },
      {
        scheduledDueDate: addMonthsToDate(base, 1, 15),
        principalAmount: "400",
        interestAmount: "25",
        feeAmount: "10",
        status: "scheduled",
        paidDate: null,
        notes: "",
      },
    ];
  });
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const parsedPrincipal = Number(principal) || 0;
  const parsedApr = Number(apr) || 0;
  const parsedTerm = Math.max(1, Math.floor(Number(termMonths) || 0));
  const parsedDueDay = Math.min(31, Math.max(1, Math.floor(Number(dueDay) || 1)));

  const estimatedPmt = estimateMonthlyPayment(parsedPrincipal, parsedApr, parsedTerm);
  const estimatedTotalRepay = round2(estimatedPmt * parsedTerm);
  const estimatedInterest = round2(Math.max(0, estimatedTotalRepay - parsedPrincipal));

  const customTotals = useMemo(() => {
    return customRows.reduce(
      (acc, r) => {
        const p = Math.max(0, Number(r.principalAmount) || 0);
        const intr = Math.max(0, Number(r.interestAmount) || 0);
        const fee = Math.max(0, Number(r.feeAmount) || 0);
        const isPaid = r.status === "paid";
        return {
          principal: round2(acc.principal + p),
          interest: round2(acc.interest + intr),
          fee: round2(acc.fee + fee),
          total: round2(acc.total + p + intr + fee),
          paidCount: acc.paidCount + (isPaid ? 1 : 0),
          remainingCount: acc.remainingCount + (isPaid ? 0 : 1),
        };
      },
      { principal: 0, interest: 0, fee: 0, total: 0, paidCount: 0, remainingCount: 0 }
    );
  }, [customRows]);

  function handleRevertAdjustment(adj: LoanPrefillAdjustment) {
    switch (adj.field) {
      case "lender":
        setLender(String(adj.previousValue ?? ""));
        break;
      case "loanType":
        if (adj.previousValue) {
          setLoanType(adj.previousValue as LoanType);
        }
        break;
      case "currency":
        if (adj.previousValue) {
          setCurrency(String(adj.previousValue));
        }
        break;
      case "dueDay":
        setDueDay(String(adj.previousValue ?? "15"));
        break;
      case "defaultCardId":
        setDefaultCardId(adj.previousValue ? String(adj.previousValue) : "");
        break;
      case "defaultCategoryId":
        setDefaultCategoryId(adj.previousValue ? String(adj.previousValue) : defaultCatId);
        break;
      case "color":
        setColor(adj.previousValue ? String(adj.previousValue) : "#e11d48");
        break;
      case "trackPaymentsFrom":
        setTrackPaymentsFrom(adj.previousValue ? String(adj.previousValue) : "");
        break;
      case "name":
        setName(String(adj.previousValue ?? ""));
        break;
    }
    setRevertedFields((prev) => {
      const next = new Set(prev);
      next.add(adj.field);
      return next;
    });
  }

  function handleAddCustomRow() {
    const lastDate = customRows[customRows.length - 1]?.scheduledDueDate || startDate;
    const nextDate = addMonthsToDate(lastDate, 1, parsedDueDay);
    setCustomRows((prev) => [
      ...prev,
      {
        scheduledDueDate: nextDate,
        principalAmount: "0",
        interestAmount: "0",
        feeAmount: "0",
        status: "scheduled",
        paidDate: null,
        notes: "",
      },
    ]);
  }

  function handleImportPastedRows() {
    const lines = pasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed: EditableCustomRow[] = [];
    for (const line of lines) {
      const parts = line.split(/[;\t,]+/).map((p) => p.trim());
      if (parts.length < 2) continue;
      const dateStr = parts[0];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
      const p = Number(parts[1]) || 0;
      const intr = Number(parts[2] ?? 0) || 0;
      const fee = Number(parts[3] ?? 0) || 0;
      const rowNotes = parts[4] ?? "";
      parsed.push({
        scheduledDueDate: dateStr,
        principalAmount: String(round2(p)),
        interestAmount: String(round2(intr)),
        feeAmount: String(round2(fee)),
        status: "scheduled",
        paidDate: null,
        notes: rowNotes,
      });
    }
    if (parsed.length === 0) {
      setError(
        "Could not parse any rows. Format each line as: YYYY-MM-DD, principal, interest, fee"
      );
      return;
    }
    setError(null);
    setCustomRows(parsed);
    if (!principal || Number(principal) <= 0) {
      const sumP = round2(parsed.reduce((s, r) => s + (Number(r.principalAmount) || 0), 0));
      if (sumP > 0) setPrincipal(String(sumP));
    }
    setPasteOpen(false);
    setPasteText("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("Loan name is required.");
      return;
    }
    if (!isEdit && (!Number.isFinite(parsedPrincipal) || parsedPrincipal <= 0)) {
      setError("Principal must be greater than 0.");
      return;
    }
    if (!isEdit && scheduleMode === "generated") {
      if (!Number.isFinite(parsedApr) || parsedApr < 0) {
        setError("APR must be 0 or greater.");
        return;
      }
      if (!Number.isFinite(parsedTerm) || parsedTerm < 1) {
        setError("Term must be at least 1 month.");
        return;
      }
    }

    const trimmedMaxDays = maxPostponeDays.trim();
    const parsedMaxDays = trimmedMaxDays === "" ? null : Number(trimmedMaxDays);
    if (
      canBePostponed &&
      parsedMaxDays !== null &&
      (!Number.isInteger(parsedMaxDays) || parsedMaxDays < 1)
    ) {
      setError("Max postpone/delay days must be a whole number of at least 1.");
      return;
    }

    let customInstallmentsPayload: CustomInstallmentInput[] | undefined;
    if (scheduleMode === "custom") {
      if (customRows.length === 0) {
        setError("Custom schedule requires at least one installment row.");
        return;
      }
      customInstallmentsPayload = customRows.map((row, idx) => ({
        installmentNumber: idx + 1,
        scheduledDueDate: row.scheduledDueDate.trim(),
        principalAmount: Math.max(0, Number(row.principalAmount) || 0),
        interestAmount: Math.max(0, Number(row.interestAmount) || 0),
        feeAmount: Math.max(0, Number(row.feeAmount) || 0),
        ...(!isEdit
          ? {
              status: row.status,
              paidDate: row.status === "paid" ? row.paidDate || row.scheduledDueDate.trim() : null,
            }
          : {}),
        notes: row.notes.trim(),
      }));
    }

    setSaving(true);
    try {
      let saved: LoanDetail;
      if (existingLoan) {
        saved = await api.updateLoan(existingLoan.id, {
          name: name.trim(),
          lender: lender.trim(),
          loanType,
          dueDay: parsedDueDay,
          trackPaymentsFrom: trackPaymentsFrom.trim() || null,
          defaultCardId: defaultCardId || null,
          defaultCategoryId: defaultCategoryId || null,
          canBePostponed,
          maxPostponeDays: canBePostponed ? parsedMaxDays : null,
          color,
          notes: notes.trim(),
          ...(existingLoan.schedule_mode === "custom"
            ? { customInstallments: customInstallmentsPayload }
            : {}),
        });
      } else {
        saved = await api.createLoan({
          name: name.trim(),
          lender: lender.trim(),
          loanType,
          scheduleMode,
          principal: parsedPrincipal,
          currency,
          annualInterestRate: scheduleMode === "generated" ? parsedApr : 0,
          termMonths: scheduleMode === "generated" ? parsedTerm : customRows.length,
          startDate,
          dueDay: parsedDueDay,
          trackPaymentsFrom: trackPaymentsFrom.trim() || null,
          markPastAsPaid: Boolean(trackPaymentsFrom.trim() && markPastAsPaid),
          defaultCardId: defaultCardId || null,
          defaultCategoryId: defaultCategoryId || null,
          canBePostponed,
          maxPostponeDays: canBePostponed ? parsedMaxDays : null,
          color,
          notes: notes.trim(),
          ...(prefill?.rawPrefill ? { aiPrefillFeedback: prefill.rawPrefill } : {}),
          customInstallments: customInstallmentsPayload,
        });
      }
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save loan");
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
        className="w-full max-w-3xl rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[92vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isEdit ? `Edit Loan — ${existingLoan?.name}` : "Add New Loan"}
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
          {prefill && (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-semibold text-indigo-800 dark:text-indigo-200">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Prefilled from {prefill.sourceLabel}: {prefill.installments.length} installments
                    ({customTotals.paidCount} paid · {customTotals.remainingCount} remaining)
                  </span>
                </div>
                <span className="rounded-full bg-white/80 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold uppercase text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                  {prefill.parser === "gemini"
                    ? "Gemini AI"
                    : prefill.parser === "openai"
                      ? "OpenAI"
                      : prefill.parser === "self_hosted"
                        ? "Self-Hosted AI"
                        : "Smart Parser"}
                </span>
              </div>
              {prefill.adjustments && prefill.adjustments.length > 0 && (
                <div className="rounded-lg bg-white/75 dark:bg-slate-900/60 border border-indigo-200/80 dark:border-indigo-800/60 px-2.5 py-2 space-y-1.5">
                  <div className="text-[11px] font-medium text-indigo-800 dark:text-indigo-200">
                    Smart adjustments from your loan history (installments unchanged):
                  </div>
                  <div className="space-y-1">
                    {prefill.adjustments.map((adj) => {
                      const isReverted = revertedFields.has(adj.field);
                      return (
                        <div
                          key={adj.field}
                          className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-800 dark:text-slate-100">
                              {ADJUSTMENT_FIELD_LABELS[adj.field]}:
                            </span>{" "}
                            <span className={isReverted ? "line-through opacity-60" : ""}>
                              {adj.reason}
                            </span>
                            {isReverted && (
                              <span className="ml-1.5 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                (Reverted to raw AI)
                              </span>
                            )}
                          </div>
                          {!isReverted && (
                            <button
                              type="button"
                              onClick={() => handleRevertAdjustment(adj)}
                              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Revert
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {prefill.warnings.length > 0 && (
                <div className="space-y-1">
                  {prefill.warnings.map((w, i) => (
                    <div
                      key={i}
                      className="flex items-start gap-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300"
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {!isEdit && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setScheduleMode("generated")}
                  className={`rounded-md px-3.5 py-1.5 transition ${
                    scheduleMode === "generated"
                      ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  Auto-Calculated (APR & Term)
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleMode("custom")}
                  className={`rounded-md px-3.5 py-1.5 transition ${
                    scheduleMode === "custom"
                      ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  Custom Schedule (Shopping / Exact)
                </button>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {scheduleMode === "generated"
                  ? "Generates month-by-month amortization; supports APR changes later."
                  : "Save exact monthly principal, interest & commissions as-is."}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div className="sm:col-span-2 lg:col-span-2">
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Loan Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Home Mortgage, Car Lease, Laptop 12 Rates"
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Loan Type
              </label>
              <select
                value={loanType}
                onChange={(e) => setLoanType(e.target.value as LoanType)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                {LOAN_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Lender / Bank
              </label>
              <input
                type="text"
                value={lender}
                onChange={(e) => setLender(e.target.value)}
                placeholder="e.g. ING, Banca Transilvania, tbi"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            {!isEdit && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Principal Amount
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={principal}
                      onChange={(e) => setPrincipal(e.target.value)}
                      placeholder="100000"
                      required
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                    />
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 text-sm"
                    >
                      {currencyOptions.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Start Date
                  </label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Monthly Due Day (1–31)
              </label>
              <input
                type="number"
                min={1}
                max={31}
                value={dueDay}
                onChange={(e) => setDueDay(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              />
            </div>

            {!isEdit && scheduleMode === "generated" && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Annual Interest Rate (APR %)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={apr}
                    onChange={(e) => setApr(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Term (Months)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={600}
                    value={termMonths}
                    onChange={(e) => setTermMonths(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Default Card (for Payments)
              </label>
              <select
                value={defaultCardId}
                onChange={(e) => setDefaultCardId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                <option value="">No default card</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Timeline Expense Category
              </label>
              <select
                value={defaultCategoryId}
                onChange={(e) => setDefaultCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
              >
                {expenseCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="loan-track-payments-from"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  Track in Budget From (Optional)
                </label>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Payments before this date stay in this loan&apos;s history only and are excluded
                  from balances, timeline, and reports.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  id="loan-track-payments-from"
                  type="date"
                  value={trackPaymentsFrom}
                  onChange={(e) => setTrackPaymentsFrom(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-xs"
                />
                {trackPaymentsFrom && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrackPaymentsFrom("");
                      setMarkPastAsPaid(false);
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {!isEdit && trackPaymentsFrom && (
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 pt-1">
                <input
                  type="checkbox"
                  checked={markPastAsPaid}
                  onChange={(e) => setMarkPastAsPaid(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>
                  Mark installments before {trackPaymentsFrom} as paid (history only)
                </span>
              </label>
            )}

            {isEdit &&
              trackPaymentsFrom &&
              trackPaymentsFrom !== (existingLoan?.track_payments_from ?? "") && (
                <div className="flex items-start gap-1.5 rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>
                    Any previously recorded loan transactions before {trackPaymentsFrom} will be
                    removed from balances &amp; reports while remaining in this loan&apos;s history.
                  </span>
                </div>
              )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={canBePostponed}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setCanBePostponed(checked);
                      if (!checked) setMaxPostponeDays("");
                    }}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Can be postponed/delayed</span>
                </label>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Allow rescheduling upcoming installments in Timeline and the loan schedule.
                </p>
              </div>
              {canBePostponed && (
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="loan-max-postpone-days"
                    className="text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap"
                  >
                    Max postpone/delay days (optional)
                  </label>
                  <input
                    id="loan-max-postpone-days"
                    type="number"
                    min={1}
                    step={1}
                    value={maxPostponeDays}
                    onChange={(e) => setMaxPostponeDays(e.target.value)}
                    placeholder="No limit"
                    className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 text-xs"
                  />
                </div>
              )}
            </div>
          </div>

          {!isEdit && scheduleMode === "generated" && parsedPrincipal > 0 && (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 px-4 py-3 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Estimated Monthly Installment</div>
                <div className="text-base font-bold text-indigo-700 dark:text-indigo-300">
                  {estimatedPmt.toFixed(2)} {currency}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Total Interest ({parsedTerm} mo)</div>
                <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  {estimatedInterest.toFixed(2)} {currency}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">First Scheduled Due Date</div>
                <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  {addMonthsToDate(startDate, 0, parsedDueDay)}
                </div>
              </div>
            </div>
          )}

          {scheduleMode === "custom" && (
            <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {isEdit ? "Unpaid Custom Installments" : "Month-by-Month Schedule"} ({customRows.length} rows)
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Total Principal: {customTotals.principal.toFixed(2)} · Interest:{" "}
                    {customTotals.interest.toFixed(2)} · Fees/Commissions: {customTotals.fee.toFixed(2)} ·{" "}
                    <strong>Sum: {customTotals.total.toFixed(2)} {currency}</strong>
                    {!isEdit && customTotals.paidCount > 0
                      ? ` · ${customTotals.paidCount} paid, ${customTotals.remainingCount} upcoming`
                      : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPasteOpen((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Paste CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleAddCustomRow}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-900 dark:bg-slate-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Month
                  </button>
                </div>
              </div>

              {pasteOpen && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
                  <div className="text-[11px] text-slate-600 dark:text-slate-300">
                    Paste lines formatted as <code>YYYY-MM-DD, principal, interest, fee</code> (comma,
                    semicolon, or tab separated):
                  </div>
                  <textarea
                    rows={4}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder={"2026-12-15, 400.00, 35.00, 12.50\n2027-01-15, 400.00, 30.00, 12.50"}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-800 dark:text-slate-200"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPasteOpen(false)}
                      className="rounded-lg px-2.5 py-1 text-xs text-slate-500 hover:text-slate-700"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={handleImportPastedRows}
                      className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      Import Rows
                    </button>
                  </div>
                </div>
              )}

              <div className="max-h-60 overflow-y-auto overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-1.5 pr-2">#</th>
                      <th className="py-1.5 pr-2">Due Date</th>
                      <th className="py-1.5 pr-2">Principal</th>
                      <th className="py-1.5 pr-2">Interest</th>
                      <th className="py-1.5 pr-2">Fee / Comm.</th>
                      {!isEdit && <th className="py-1.5 pr-2 text-center">Paid</th>}
                      <th className="py-1.5 pr-2 text-right">Total</th>
                      <th className="py-1.5" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {customRows.map((row, idx) => {
                      const rowTotal = round2(
                        (Number(row.principalAmount) || 0) +
                          (Number(row.interestAmount) || 0) +
                          (Number(row.feeAmount) || 0)
                      );
                      return (
                        <tr
                          key={idx}
                          className={row.status === "paid" ? "opacity-75" : ""}
                        >
                          <td className="py-1.5 pr-2 text-slate-400 whitespace-nowrap">
                            <span>{idx + 1}</span>
                            {row.isEstimated && (
                              <span
                                title={row.notes || "Estimated remaining installment"}
                                className="ml-1 rounded bg-amber-100 dark:bg-amber-950/70 px-1 py-0.5 text-[9px] font-semibold text-amber-700 dark:text-amber-300"
                              >
                                Est.
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="date"
                              value={row.scheduledDueDate}
                              onChange={(e) =>
                                setCustomRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, scheduledDueDate: e.target.value } : r
                                  )
                                )
                              }
                              className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={row.principalAmount}
                              onChange={(e) =>
                                setCustomRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, principalAmount: e.target.value } : r
                                  )
                                )
                              }
                              className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={row.interestAmount}
                              onChange={(e) =>
                                setCustomRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, interestAmount: e.target.value } : r
                                  )
                                )
                              }
                              className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={row.feeAmount}
                              onChange={(e) =>
                                setCustomRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, feeAmount: e.target.value } : r
                                  )
                                )
                              }
                              className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs"
                            />
                          </td>
                          {!isEdit && (
                            <td className="py-1.5 pr-2 text-center">
                              <input
                                type="checkbox"
                                checked={row.status === "paid"}
                                aria-label={`Mark installment ${idx + 1} as paid`}
                                onChange={(e) =>
                                  setCustomRows((prev) =>
                                    prev.map((r, i) =>
                                      i === idx
                                        ? {
                                            ...r,
                                            status: e.target.checked ? "paid" : "scheduled",
                                            paidDate: e.target.checked
                                              ? r.paidDate || r.scheduledDueDate
                                              : null,
                                          }
                                        : r
                                    )
                                  )
                                }
                                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                              />
                            </td>
                          )}
                          <td className="py-1.5 pr-2 text-right font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                            {rowTotal.toFixed(2)}
                          </td>
                          <td className="py-1.5 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setCustomRows((prev) => prev.filter((_, i) => i !== idx))
                              }
                              disabled={customRows.length <= 1}
                              className="rounded p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
            <div>
              <span className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                Accent Color
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {LOAN_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`h-6 w-6 rounded-full border-2 transition ${
                      color === c ? "border-slate-900 dark:border-white scale-110" : "border-transparent"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Notes
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Fixed 3 years at 5.9%, then IRCC + 2.5%"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-sm"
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
              {saving ? "Saving..." : isEdit ? "Save Changes" : "Create Loan"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal to set a new APR from a chosen unpaid installment onward. */
export function RateChangeModal({
  loan,
  installments,
  onClose,
  onSaved,
}: {
  loan: Loan;
  installments: LoanInstallment[];
  onClose: () => void;
  onSaved: (detail: LoanDetail) => void;
}) {
  const unpaid = useMemo(
    () => installments.filter((i) => i.status !== "paid"),
    [installments]
  );
  const [newApr, setNewApr] = useState(String(loan.current_apr));
  const [effectiveFromInstallment, setEffectiveFromInstallment] = useState(
    String(unpaid[0]?.installment_number ?? 1)
  );
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsedApr = Number(newApr);
    if (!Number.isFinite(parsedApr) || parsedApr < 0) {
      setError("APR must be 0 or greater.");
      return;
    }
    setSaving(true);
    try {
      const updated = await api.changeLoanApr(loan.id, {
        newApr: parsedApr,
        effectiveFromInstallment: Number(effectiveFromInstallment),
        notes: notes.trim(),
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update APR");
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
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Percent className="h-4 w-4 text-indigo-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Set New Interest Rate (APR)
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Re-amortize remaining installments from the selected month onward. Already paid installments
          stay untouched.
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              New Annual Interest Rate (APR %)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={newApr}
              onChange={(e) => setNewApr(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Effective From Installment
            </label>
            <select
              value={effectiveFromInstallment}
              onChange={(e) => setEffectiveFromInstallment(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
            >
              {unpaid.map((inst) => (
                <option key={inst.id} value={inst.installment_number}>
                  #{inst.installment_number} · {inst.effective_due_date} (currently {inst.apr_applied}%)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Reason / Note
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Fixed 3-year promo ended, IRCC reset"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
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
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {saving ? "Recalculating..." : "Apply New APR"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal to repay loan principal in advance with live savings preview. */
export function PrepaymentModal({
  loan,
  cards,
  categories,
  onClose,
  onSaved,
}: {
  loan: Loan;
  cards: Card[];
  categories: Category[];
  onClose: () => void;
  onSaved: (detail: LoanDetail) => void;
}) {
  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "expense"),
    [categories]
  );
  const [kind, setKind] = useState<PrepaymentKind>("repayment");
  const isStorno = kind === "storno";
  const [strategy, setStrategy] = useState<PrepaymentStrategy>("reduce_term");
  const [amount, setAmount] = useState(
    String(Math.min(loan.remaining_principal, Math.round(loan.remaining_principal * 0.1 * 100) / 100 || 100))
  );
  const [feeAmount, setFeeAmount] = useState("0");
  const [paymentDate, setPaymentDate] = useState(todayIso);
  const [cardId, setCardId] = useState(loan.default_card_id ?? "");
  const [categoryId, setCategoryId] = useState(
    loan.default_category_id ??
      expenseCategories.find((c) => c.id === "cat_loans" || c.slug === "cat_loans")?.id ??
      ""
  );
  const [notes, setNotes] = useState("");
  const [preview, setPreview] = useState<PrepaymentPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isHistoryOnly = Boolean(
    !isStorno && loan.track_payments_from && paymentDate && paymentDate < loan.track_payments_from
  );

  useEffect(() => {
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await api.previewLoanPrepayment(loan.id, {
          amount: parsed,
          strategy,
        });
        if (!cancelled) {
          setPreview(res.preview);
          setPreviewError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(err instanceof Error ? err.message : "Invalid amount");
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [amount, strategy, loan.id]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsedAmount = Number(amount);
    const parsedFee = isStorno ? 0 : Number(feeAmount) || 0;
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError(
        isStorno
          ? "Storno / refund amount must be greater than 0."
          : "Advance repayment amount must be greater than 0."
      );
      return;
    }
    setSaving(true);
    try {
      const updated = await api.prepayLoan(loan.id, {
        kind,
        amount: parsedAmount,
        feeAmount: parsedFee,
        paymentDate,
        strategy,
        cardId: isStorno || isHistoryOnly ? null : cardId || null,
        categoryId: isStorno || isHistoryOnly ? null : categoryId || null,
        notes: notes.trim(),
      });
      onSaved(updated);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isStorno
            ? "Failed to apply storno"
            : "Failed to apply prepayment"
      );
    } finally {
      setSaving(false);
    }
  }

  const strategyDescription =
    strategy === "reduce_term"
      ? "Shortens the loan by removing installments from the end."
      : strategy === "reduce_installment"
        ? "Lowers each remaining monthly installment proportionally across the same term."
        : "Covers or reduces your next upcoming installment(s) first, leaving later installments unchanged.";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {isStorno ? (
              <RotateCcw className="h-4 w-4 text-sky-500" />
            ) : (
              <FastForward className="h-4 w-4 text-emerald-500" />
            )}
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isStorno ? "Storno / Refund" : "Repay in Advance"}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {/* Mode toggle: Advance Repayment vs Storno / Refund */}
          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-semibold w-full">
            <button
              type="button"
              onClick={() => setKind("repayment")}
              className={`flex-1 rounded-md px-3 py-1.5 transition ${
                !isStorno
                  ? "bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-300 shadow-xs"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              Advance Repayment
            </button>
            <button
              type="button"
              onClick={() => setKind("storno")}
              className={`flex-1 rounded-md px-3 py-1.5 transition ${
                isStorno
                  ? "bg-white dark:bg-slate-700 text-sky-700 dark:text-sky-300 shadow-xs"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              Storno / Refund
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium w-full">
              <button
                type="button"
                onClick={() => setStrategy("reduce_term")}
                className={`flex-1 rounded-md px-2.5 py-1.5 transition ${
                  strategy === "reduce_term"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                Reduce Term
              </button>
              <button
                type="button"
                onClick={() => setStrategy("reduce_installment")}
                className={`flex-1 rounded-md px-2.5 py-1.5 transition ${
                  strategy === "reduce_installment"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                Lower Monthly
              </button>
              <button
                type="button"
                onClick={() => setStrategy("reduce_next_installments")}
                className={`flex-1 rounded-md px-2.5 py-1.5 transition ${
                  strategy === "reduce_next_installments"
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                Next Installments
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 px-0.5">
              {strategyDescription}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isStorno
                  ? `Storno / Refund Amount (${loan.currency})`
                  : `Principal Amount (${loan.currency})`}
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={loan.remaining_principal}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
              <span className="text-[11px] text-slate-400">
                Remaining: {loan.remaining_principal.toFixed(2)} {loan.currency}
              </span>
            </div>

            {!isStorno && (
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Early Repayment Fee ({loan.currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={feeAmount}
                  onChange={(e) => setFeeAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                {isStorno ? "Storno Date" : "Payment Date"}
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            {!isStorno && !isHistoryOnly && (
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Pay From Card
                </label>
                <select
                  value={cardId}
                  onChange={(e) => setCardId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                >
                  <option value="">No card / Cash</option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {isStorno ? (
            <div className="rounded-xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/30 px-3.5 py-2.5 text-xs text-sky-900 dark:text-sky-200 space-y-2">
              <div>
                External storno / merchant refund: lowers remaining principal and updates this
                loan&apos;s schedule without creating a transaction or affecting your cards or cash
                wallet.
              </div>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional note (e.g. Returned item from order)"
                className="w-full rounded-lg border border-sky-200 dark:border-sky-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
          ) : isHistoryOnly ? (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 px-3.5 py-2.5 text-xs text-indigo-800 dark:text-indigo-200 space-y-1.5">
              <div>
                Recorded before <strong>{loan.track_payments_from}</strong>: this advance repayment
                updates this loan&apos;s schedule and history only without affecting balances or
                reports.
              </div>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional note"
                className="w-full rounded-lg border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Category & Notes
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                >
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional note"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          {preview && (
            <div
              className={`rounded-xl border p-3.5 grid grid-cols-2 gap-2.5 text-xs ${
                isStorno
                  ? "border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/30"
                  : "border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30"
              }`}
            >
              <div>
                <div className="text-slate-500 dark:text-slate-400">New Remaining Principal</div>
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  {preview.newRemainingPrincipal.toFixed(2)} {loan.currency}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Interest Saved</div>
                <div
                  className={`font-bold ${
                    isStorno
                      ? "text-sky-700 dark:text-sky-400"
                      : "text-emerald-700 dark:text-emerald-400"
                  }`}
                >
                  {preview.interestSaved.toFixed(2)} {loan.currency}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">
                  {strategy === "reduce_next_installments" ? "Installments Cleared" : "Months Saved"}
                </div>
                <div
                  className={`font-bold ${
                    isStorno
                      ? "text-sky-700 dark:text-sky-400"
                      : "text-emerald-700 dark:text-emerald-400"
                  }`}
                >
                  {preview.monthsSaved} months ({preview.remainingInstallmentsAfter} left)
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">
                  {strategy === "reduce_next_installments" ? "Next Installment" : "Monthly Installment"}
                </div>
                <div className="font-bold text-slate-900 dark:text-slate-100">
                  {preview.previousMonthlyPayment.toFixed(2)} → {preview.newMonthlyPayment.toFixed(2)}{" "}
                  {loan.currency}
                  {strategy === "reduce_next_installments" && preview.nextDueDateAfter
                    ? ` (${preview.nextDueDateAfter})`
                    : ""}
                </div>
              </div>
            </div>
          )}

          {(previewError || error) && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error || previewError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || Boolean(previewError)}
              className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                isStorno
                  ? "bg-sky-600 hover:bg-sky-500"
                  : "bg-emerald-600 hover:bg-emerald-500"
              }`}
            >
              {saving ? "Applying..." : isStorno ? "Confirm Storno" : "Confirm Repayment"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal to delay an unpaid installment to a new date or restore its original schedule date. */
export function DelayLoanInstallmentDialog({
  loanId,
  installmentId,
  loanName,
  currency,
  installmentNumber,
  scheduledDueDate,
  currentEffectiveDueDate,
  totalAmount,
  isDelayed,
  maxPostponeDays,
  initialNotes,
  onClose,
  onSaved,
}: {
  loanId: string;
  installmentId: string;
  loanName: string;
  currency: string;
  installmentNumber: number;
  scheduledDueDate: string;
  currentEffectiveDueDate: string;
  totalAmount: number;
  isDelayed: boolean;
  maxPostponeDays?: number | null;
  initialNotes?: string;
  onClose: () => void;
  onSaved: (detail: LoanDetail) => void;
}) {
  const [delayedDueDate, setDelayedDueDate] = useState(currentEffectiveDueDate);
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const maxAllowedDate =
    maxPostponeDays !== null && maxPostponeDays !== undefined && maxPostponeDays >= 1
      ? addDaysIso(scheduledDueDate, maxPostponeDays)
      : null;

  async function submitDate(targetDate: string | null) {
    setError(null);
    if (targetDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      setError("Please select a valid date.");
      return;
    }
    if (targetDate !== null && maxAllowedDate && targetDate > maxAllowedDate) {
      setError(
        `Cannot delay by more than ${maxPostponeDays} ${maxPostponeDays === 1 ? "day" : "days"} (latest allowed: ${maxAllowedDate}).`
      );
      return;
    }
    setSaving(true);
    try {
      const updated = await api.delayLoanInstallment(loanId, installmentId, {
        delayedDueDate: targetDate,
        notes: notes.trim(),
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delay installment");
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
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-amber-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Reschedule Installment #{installmentNumber}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5 text-xs space-y-1">
          <div className="font-semibold text-slate-800 dark:text-slate-200">{loanName}</div>
          <div className="text-slate-500 dark:text-slate-400">
            Original due date: <strong>{scheduledDueDate}</strong> · Amount:{" "}
            <strong>
              {totalAmount.toFixed(2)} {currency}
            </strong>
          </div>
          {maxAllowedDate && (
            <div className="text-[11px] font-medium text-sky-700 dark:text-sky-300">
              Max delay: {maxPostponeDays} {maxPostponeDays === 1 ? "day" : "days"} (latest{" "}
              {maxAllowedDate})
            </div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitDate(delayedDueDate === scheduledDueDate ? null : delayedDueDate);
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              New Payment Date
            </label>
            <input
              type="date"
              value={delayedDueDate}
              max={maxAllowedDate ?? undefined}
              onChange={(e) => setDelayedDueDate(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Reason / Note
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Waiting for salary on the 25th"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex flex-wrap justify-between gap-2 pt-2">
            {isDelayed ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => submitDate(null)}
                className="rounded-lg border border-amber-200 dark:border-amber-800 px-3 py-2 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
              >
                Reset to {scheduledDueDate}
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save Date"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Modal to mark a scheduled or delayed installment as paid and create the linked expense transaction. */
export function PayLoanInstallmentDialog({
  loanId,
  installmentId,
  loanName,
  currency,
  installmentNumber,
  effectiveDueDate,
  principalAmount,
  interestAmount,
  feeAmount,
  trackPaymentsFrom,
  defaultCardId,
  defaultCategoryId,
  cards,
  categories,
  fxRates,
  onClose,
  onSaved,
}: {
  loanId: string;
  installmentId: string;
  loanName: string;
  currency: string;
  installmentNumber: number;
  effectiveDueDate: string;
  principalAmount: number;
  interestAmount: number;
  feeAmount: number;
  trackPaymentsFrom?: string | null;
  defaultCardId: string | null;
  defaultCategoryId: string | null;
  cards: Card[];
  categories: Category[];
  fxRates: FxRate[];
  onClose: () => void;
  onSaved: (detail: LoanDetail) => void;
}) {
  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "expense"),
    [categories]
  );
  const defaultRate = useMemo(() => {
    if (currency === "RON") return 1;
    return fxRates.find((r) => r.currency === currency)?.rate_to_ron ?? 1;
  }, [currency, fxRates]);

  const baseAmount = round2(principalAmount + interestAmount);
  const [paidDate, setPaidDate] = useState(effectiveDueDate);
  const [cardId, setCardId] = useState(defaultCardId ?? "");
  const [categoryId, setCategoryId] = useState(
    defaultCategoryId ??
      expenseCategories.find((c) => c.id === "cat_loans" || c.slug === "cat_loans")?.id ??
      ""
  );
  const [exchangeRate, setExchangeRate] = useState(String(defaultRate));
  const [commissionRon, setCommissionRon] = useState(String(round2(feeAmount * defaultRate)));
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedRate = currency === "RON" ? 1 : Number(exchangeRate) || 1;
  const parsedComm = Number(commissionRon) || 0;
  const totalRon = round2(baseAmount * parsedRate + parsedComm);
  const isHistoryOnly = Boolean(
    trackPaymentsFrom && paidDate && paidDate < trackPaymentsFrom
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const updated = await api.payLoanInstallment(loanId, installmentId, {
        paidDate,
        cardId: isHistoryOnly ? null : cardId || null,
        categoryId: isHistoryOnly ? null : categoryId || null,
        exchangeRate: !isHistoryOnly && currency !== "RON" ? parsedRate : undefined,
        commissionRon: isHistoryOnly ? undefined : parsedComm,
        notes: notes.trim(),
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record payment");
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
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Mark Installment #{installmentNumber} Paid
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5 text-xs space-y-1">
          <div className="font-semibold text-slate-800 dark:text-slate-200">{loanName}</div>
          <div className="text-slate-500 dark:text-slate-400">
            Principal {principalAmount.toFixed(2)} + Interest {interestAmount.toFixed(2)}
            {feeAmount > 0 ? ` + Fee ${feeAmount.toFixed(2)}` : ""} {currency}
          </div>
          {!isHistoryOnly && (
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Total settled: {formatRon(totalRon)}
            </div>
          )}
        </div>

        {isHistoryOnly && (
          <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 px-3.5 py-2 text-xs text-indigo-800 dark:text-indigo-200">
            Payment date is before <strong>{trackPaymentsFrom}</strong>: this payment will be
            recorded in this loan&apos;s history only (no transaction created, no card, wallet, or
            report impact).
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className={isHistoryOnly ? "sm:col-span-2" : ""}>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Payment Date
              </label>
              <input
                type="date"
                value={paidDate}
                onChange={(e) => setPaidDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            {!isHistoryOnly && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Paid From Card
                  </label>
                  <select
                    value={cardId}
                    onChange={(e) => setCardId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                  >
                    <option value="">No card / Cash</option>
                    {cards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Category
                  </label>
                  <select
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                  >
                    {expenseCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Commission / Fee (RON)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={commissionRon}
                    onChange={(e) => setCommissionRon(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                  />
                </div>

                {currency !== "RON" && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Exchange Rate ({currency} → RON)
                    </label>
                    <input
                      type="number"
                      step="0.0001"
                      min="0.0001"
                      value={exchangeRate}
                      onChange={(e) => setExchangeRate(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                    />
                  </div>
                )}
              </>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Notes
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional payment note"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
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
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? "Recording..." : isHistoryOnly ? "Record in History" : "Mark Paid"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface LoanMergeRowDraft {
  key: string;
  scheduledDueDate: string;
  principalAmount: string;
  interestAmount: string;
  feeAmount: string;
  status: "scheduled" | "paid";
  paidDate: string | null;
  isEstimated?: boolean;
  notes: string;
  isPastCandidate: boolean;
}

export type LoanMergePreviewAction =
  | "kept_paid"
  | "kept_unpaid"
  | "updated"
  | "added"
  | "removed";

export interface LoanMergePreviewRow {
  action: LoanMergePreviewAction;
  draftIndex: number | null;
  existingInstallment: LoanInstallment | null;
  scheduledDueDate: string;
  effectiveDueDate: string;
  principalAmount: number;
  interestAmount: number;
  feeAmount: number;
  totalAmount: number;
  remainingBalance: number;
  status: "scheduled" | "delayed" | "paid";
  paidDate: string | null;
  hasTransaction: boolean;
  isEstimated?: boolean;
  isPast?: boolean;
}

export interface LoanMergePreviewResult {
  rows: LoanMergePreviewRow[];
  summary: LoanScheduleMergeSummary;
}

/**
 * Pure client-side preview calculation mirroring backend `mergeLoanSchedule` rules
 * so edits and history-only toggles update diff counts and balances immediately.
 */
export function computeLoanMergePreview(params: {
  existingInstallments: LoanInstallment[];
  drafts: LoanMergeRowDraft[];
  totalPrepaidPrincipal?: number;
  trackPaymentsFrom?: string | null;
  referenceDate?: string;
}): LoanMergePreviewResult {
  const refDate = params.referenceDate ?? todayIso();
  const trackPaymentsFrom = params.trackPaymentsFrom?.trim() || null;

  const existingSorted = [...params.existingInstallments].sort(
    (a, b) =>
      a.scheduled_due_date.localeCompare(b.scheduled_due_date) ||
      a.installment_number - b.installment_number
  );

  const validDrafts = params.drafts
    .map((draft, draftIndex) => ({ draft, draftIndex }))
    .filter(({ draft }) => /^\d{4}-\d{2}-\d{2}$/.test(draft.scheduledDueDate.trim()));

  const dedupedByDate = new Map<string, { draft: LoanMergeRowDraft; draftIndex: number }>();
  for (const item of validDrafts) {
    dedupedByDate.set(item.draft.scheduledDueDate.trim(), item);
  }

  const incoming = [...dedupedByDate.values()].sort((a, b) =>
    a.draft.scheduledDueDate.localeCompare(b.draft.scheduledDueDate)
  );

  const remainingPrincipalBefore = round2(
    existingSorted
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + Number(r.principal_amount), 0)
  );
  const remainingInterestBefore = round2(
    existingSorted
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + Number(r.interest_amount), 0)
  );

  if (incoming.length === 0) {
    const keptRows: LoanMergePreviewRow[] = existingSorted.map((r) => ({
      action: r.status === "paid" ? "kept_paid" : "kept_unpaid",
      draftIndex: null,
      existingInstallment: r,
      scheduledDueDate: r.scheduled_due_date,
      effectiveDueDate: r.effective_due_date,
      principalAmount: round2(Number(r.principal_amount)),
      interestAmount: round2(Number(r.interest_amount)),
      feeAmount: round2(Number(r.fee_amount)),
      totalAmount: round2(Number(r.total_amount)),
      remainingBalance: round2(Number(r.remaining_balance)),
      status: r.status,
      paidDate: r.paid_date,
      hasTransaction: Boolean(r.transaction_id),
    }));
    const newPrincipal = round2(
      keptRows.reduce((sum, r) => sum + r.principalAmount, 0) +
        Math.max(0, Number(params.totalPrepaidPrincipal) || 0)
    );
    return {
      rows: keptRows,
      summary: {
        keptPaidCount: keptRows.filter((r) => r.action === "kept_paid").length,
        skippedPaidMatchesCount: 0,
        keptEarlierUnpaidCount: keptRows.filter((r) => r.action === "kept_unpaid").length,
        updatedCount: 0,
        addedCount: 0,
        addedPastPaidCount: 0,
        addedScheduledCount: 0,
        removedCount: 0,
        totalInstallmentsBefore: existingSorted.length,
        totalInstallmentsAfter: keptRows.length,
        remainingPrincipalBefore,
        remainingPrincipalAfter: remainingPrincipalBefore,
        remainingInterestBefore,
        remainingInterestAfter: remainingInterestBefore,
        newPrincipal,
        earliestStartDate: keptRows[0]?.scheduledDueDate ?? null,
      },
    };
  }

  const firstIncomingMonth = incoming[0].draft.scheduledDueDate.slice(0, 7);
  const existingPaid = existingSorted.filter((r) => r.status === "paid");
  const existingUnpaidBefore = existingSorted.filter(
    (r) => r.status !== "paid" && r.scheduled_due_date.slice(0, 7) < firstIncomingMonth
  );
  const existingUnpaidInRange = existingSorted.filter(
    (r) => r.status !== "paid" && r.scheduled_due_date.slice(0, 7) >= firstIncomingMonth
  );

  interface PoolEntry {
    row: LoanInstallment;
    used: boolean;
  }

  const buildPool = (rows: LoanInstallment[]) => {
    const byDate = new Map<string, PoolEntry[]>();
    const byMonth = new Map<string, PoolEntry[]>();
    const entries: PoolEntry[] = rows.map((row) => ({ row, used: false }));
    for (const entry of entries) {
      const dateKey = entry.row.scheduled_due_date;
      const monthKey = dateKey.slice(0, 7);
      const dateList = byDate.get(dateKey);
      if (dateList) dateList.push(entry);
      else byDate.set(dateKey, [entry]);
      const monthList = byMonth.get(monthKey);
      if (monthList) monthList.push(entry);
      else byMonth.set(monthKey, [entry]);
    }
    return { entries, byDate, byMonth };
  };

  const consumeMatch = (
    pool: ReturnType<typeof buildPool>,
    dueDate: string
  ): LoanInstallment | null => {
    const exactList = pool.byDate.get(dueDate);
    if (exactList) {
      for (const entry of exactList) {
        if (!entry.used) {
          entry.used = true;
          return entry.row;
        }
      }
    }
    const monthList = pool.byMonth.get(dueDate.slice(0, 7));
    if (monthList) {
      for (const entry of monthList) {
        if (!entry.used) {
          entry.used = true;
          return entry.row;
        }
      }
    }
    return null;
  };

  const paidPool = buildPool(existingPaid);
  const unpaidPool = buildPool(existingUnpaidInRange);

  const survivingRows: LoanMergePreviewRow[] = [];

  for (const r of existingPaid) {
    survivingRows.push({
      action: "kept_paid",
      draftIndex: null,
      existingInstallment: r,
      scheduledDueDate: r.scheduled_due_date,
      effectiveDueDate: r.effective_due_date,
      principalAmount: round2(Number(r.principal_amount)),
      interestAmount: round2(Number(r.interest_amount)),
      feeAmount: round2(Number(r.fee_amount)),
      totalAmount: round2(Number(r.total_amount)),
      remainingBalance: 0,
      status: "paid",
      paidDate: r.paid_date,
      hasTransaction: Boolean(r.transaction_id),
    });
  }

  for (const r of existingUnpaidBefore) {
    survivingRows.push({
      action: "kept_unpaid",
      draftIndex: null,
      existingInstallment: r,
      scheduledDueDate: r.scheduled_due_date,
      effectiveDueDate: r.effective_due_date,
      principalAmount: round2(Number(r.principal_amount)),
      interestAmount: round2(Number(r.interest_amount)),
      feeAmount: round2(Number(r.fee_amount)),
      totalAmount: round2(Number(r.total_amount)),
      remainingBalance: 0,
      status: r.status,
      paidDate: null,
      hasTransaction: Boolean(r.transaction_id),
    });
  }

  let skippedPaidMatchesCount = 0;
  let updatedCount = 0;
  let addedCount = 0;
  let addedPastPaidCount = 0;
  let addedScheduledCount = 0;

  for (const { draft, draftIndex } of incoming) {
    const dueDate = draft.scheduledDueDate.trim();
    const principalAmount = round2(Math.max(0, Number(draft.principalAmount) || 0));
    const interestAmount = round2(Math.max(0, Number(draft.interestAmount) || 0));
    const feeAmount = round2(Math.max(0, Number(draft.feeAmount) || 0));
    const totalAmount = round2(principalAmount + interestAmount + feeAmount);

    const paidMatch = consumeMatch(paidPool, dueDate);
    if (paidMatch) {
      skippedPaidMatchesCount++;
      continue;
    }

    const unpaidMatch = consumeMatch(unpaidPool, dueDate);
    if (unpaidMatch) {
      updatedCount++;
      if (draft.status === "paid") {
        survivingRows.push({
          action: "updated",
          draftIndex,
          existingInstallment: unpaidMatch,
          scheduledDueDate: dueDate,
          effectiveDueDate: dueDate,
          principalAmount,
          interestAmount,
          feeAmount,
          totalAmount,
          remainingBalance: 0,
          status: "paid",
          paidDate: draft.paidDate || dueDate,
          hasTransaction: false,
          isEstimated: draft.isEstimated,
        });
      } else {
        const keptDelay =
          unpaidMatch.delayed_due_date && unpaidMatch.delayed_due_date >= dueDate
            ? unpaidMatch.delayed_due_date
            : null;
        survivingRows.push({
          action: "updated",
          draftIndex,
          existingInstallment: unpaidMatch,
          scheduledDueDate: dueDate,
          effectiveDueDate: keptDelay ?? dueDate,
          principalAmount,
          interestAmount,
          feeAmount,
          totalAmount,
          remainingBalance: 0,
          status: keptDelay ? "delayed" : "scheduled",
          paidDate: null,
          hasTransaction: false,
          isEstimated: draft.isEstimated,
        });
      }
      continue;
    }

    const isPast =
      dueDate < refDate || Boolean(trackPaymentsFrom && dueDate < trackPaymentsFrom);
    addedCount++;
    if (draft.status === "paid") addedPastPaidCount++;
    else addedScheduledCount++;

    survivingRows.push({
      action: "added",
      draftIndex,
      existingInstallment: null,
      scheduledDueDate: dueDate,
      effectiveDueDate: dueDate,
      principalAmount,
      interestAmount,
      feeAmount,
      totalAmount,
      remainingBalance: 0,
      status: draft.status,
      paidDate: draft.status === "paid" ? draft.paidDate || dueDate : null,
      hasTransaction: false,
      isEstimated: draft.isEstimated,
      isPast,
    });
  }

  const removedRows: LoanMergePreviewRow[] = [];
  for (const entry of unpaidPool.entries) {
    if (!entry.used) {
      const r = entry.row;
      removedRows.push({
        action: "removed",
        draftIndex: null,
        existingInstallment: r,
        scheduledDueDate: r.scheduled_due_date,
        effectiveDueDate: r.effective_due_date,
        principalAmount: round2(Number(r.principal_amount)),
        interestAmount: round2(Number(r.interest_amount)),
        feeAmount: round2(Number(r.fee_amount)),
        totalAmount: round2(Number(r.total_amount)),
        remainingBalance: round2(Number(r.remaining_balance)),
        status: r.status,
        paidDate: r.paid_date,
        hasTransaction: Boolean(r.transaction_id),
      });
    }
  }

  survivingRows.sort(
    (a, b) =>
      a.scheduledDueDate.localeCompare(b.scheduledDueDate) ||
      a.effectiveDueDate.localeCompare(b.effectiveDueDate) ||
      (a.existingInstallment?.installment_number ?? 0) -
        (b.existingInstallment?.installment_number ?? 0)
  );

  let runningBalance = 0;
  for (let i = survivingRows.length - 1; i >= 0; i--) {
    survivingRows[i].remainingBalance = round2(runningBalance);
    runningBalance = round2(runningBalance + survivingRows[i].principalAmount);
  }

  const allRows = [...survivingRows, ...removedRows].sort(
    (a, b) =>
      a.scheduledDueDate.localeCompare(b.scheduledDueDate) ||
      a.effectiveDueDate.localeCompare(b.effectiveDueDate)
  );

  const remainingPrincipalAfter = round2(
    survivingRows
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + r.principalAmount, 0)
  );
  const remainingInterestAfter = round2(
    survivingRows
      .filter((r) => r.status !== "paid")
      .reduce((sum, r) => sum + r.interestAmount, 0)
  );
  const newPrincipal = round2(
    survivingRows.reduce((sum, r) => sum + r.principalAmount, 0) +
      Math.max(0, Number(params.totalPrepaidPrincipal) || 0)
  );

  return {
    rows: allRows,
    summary: {
      keptPaidCount: existingPaid.length,
      skippedPaidMatchesCount,
      keptEarlierUnpaidCount: existingUnpaidBefore.length,
      updatedCount,
      addedCount,
      addedPastPaidCount,
      addedScheduledCount,
      removedCount: removedRows.length,
      totalInstallmentsBefore: existingSorted.length,
      totalInstallmentsAfter: survivingRows.length,
      remainingPrincipalBefore,
      remainingPrincipalAfter,
      remainingInterestBefore,
      remainingInterestAfter,
      newPrincipal,
      earliestStartDate: survivingRows[0]?.scheduledDueDate ?? null,
    },
  };
}

type MergePreviewFilter = "all" | "changes" | "kept_paid" | "added" | "updated" | "removed";

/** Review and edit modal before applying an AI-extracted schedule update onto an existing loan. */
export function LoanScheduleMergeModal({
  loanDetail,
  parsed,
  onClose,
  onBack,
  onApplied,
}: {
  loanDetail: LoanDetail;
  parsed: ParsedLoanScheduleResult;
  onClose: () => void;
  onBack: () => void;
  onApplied: (updated: LoanDetail) => void;
}) {
  const { loan, installments: existingInstallments } = loanDetail;
  const refDate = useMemo(() => todayIso(), []);
  const trackPaymentsFrom = loan.track_payments_from ?? null;

  const [markPastAsHistoryPaid, setMarkPastAsHistoryPaid] = useState(true);
  const [filter, setFilter] = useState<MergePreviewFilter>("all");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<LoanMergeRowDraft[]>(() => {
    const unpaidPool = existingInstallments
      .filter((r) => r.status !== "paid")
      .map((r) => ({
        date: r.scheduled_due_date,
        month: r.scheduled_due_date.slice(0, 7),
        used: false,
      }));
    const matchesExistingUnpaid = (dueDate: string): boolean => {
      const exact = unpaidPool.find((e) => !e.used && e.date === dueDate);
      if (exact) {
        exact.used = true;
        return true;
      }
      const ym = dueDate.slice(0, 7);
      const byMonth = unpaidPool.find((e) => !e.used && e.month === ym);
      if (byMonth) {
        byMonth.used = true;
        return true;
      }
      return false;
    };

    return parsed.installments.map((inst, idx) => {
      const inPast =
        inst.scheduledDueDate < refDate ||
        Boolean(trackPaymentsFrom && inst.scheduledDueDate < trackPaymentsFrom);
      const isExistingUnpaid = matchesExistingUnpaid(inst.scheduledDueDate);
      const isPastCandidate = inPast && !isExistingUnpaid;
      const initialStatus: "scheduled" | "paid" =
        inst.status === "paid" || isPastCandidate ? "paid" : "scheduled";
      return {
        key: `${inst.scheduledDueDate}_${idx}`,
        scheduledDueDate: inst.scheduledDueDate,
        principalAmount: String(inst.principalAmount),
        interestAmount: String(inst.interestAmount),
        feeAmount: String(inst.feeAmount),
        status: initialStatus,
        paidDate: initialStatus === "paid" ? inst.paidDate || inst.scheduledDueDate : null,
        isEstimated: inst.isEstimated,
        notes: inst.notes ?? "",
        isPastCandidate,
      };
    });
  });

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  const preview = useMemo(
    () =>
      computeLoanMergePreview({
        existingInstallments,
        drafts,
        totalPrepaidPrincipal: loan.total_prepaid_amount,
        trackPaymentsFrom,
        referenceDate: refDate,
      }),
    [existingInstallments, drafts, loan.total_prepaid_amount, trackPaymentsFrom, refDate]
  );

  const filteredRows = useMemo(() => {
    return preview.rows.filter((row) => {
      if (filter === "changes") {
        return row.action === "added" || row.action === "updated" || row.action === "removed";
      }
      if (filter === "kept_paid") return row.action === "kept_paid";
      if (filter === "added") return row.action === "added";
      if (filter === "updated") return row.action === "updated";
      if (filter === "removed") return row.action === "removed";
      return true;
    });
  }, [preview.rows, filter]);

  function handleToggleMasterPastPaid(checked: boolean) {
    setMarkPastAsHistoryPaid(checked);
    setDrafts((prev) =>
      prev.map((d) => {
        if (!d.isPastCandidate) return d;
        const nextStatus: "scheduled" | "paid" = checked ? "paid" : "scheduled";
        return {
          ...d,
          status: nextStatus,
          paidDate: nextStatus === "paid" ? d.paidDate || d.scheduledDueDate : null,
        };
      })
    );
  }

  async function handleApply() {
    setError(null);
    if (drafts.length === 0) {
      setError("At least one installment row is required.");
      return;
    }

    const payloadInstallments: CustomInstallmentInput[] = [];
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i];
      const dueDate = d.scheduledDueDate.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
        setError(`Row #${i + 1} has an invalid due date (expected YYYY-MM-DD).`);
        return;
      }
      const p = Math.max(0, Number(d.principalAmount) || 0);
      const intr = Math.max(0, Number(d.interestAmount) || 0);
      const fee = Math.max(0, Number(d.feeAmount) || 0);
      if (p + intr + fee <= 0 && d.status !== "paid") {
        setError(`Row #${i + 1} (${dueDate}) must have a total greater than 0.`);
        return;
      }
      payloadInstallments.push({
        installmentNumber: i + 1,
        scheduledDueDate: dueDate,
        principalAmount: round2(p),
        interestAmount: round2(intr),
        feeAmount: round2(fee),
        status: d.status,
        paidDate: d.status === "paid" ? d.paidDate || dueDate : null,
        notes: d.notes.trim(),
      });
    }

    setSaving(true);
    try {
      const updated = await api.importLoanSchedule(loan.id, {
        installments: payloadInstallments,
        markUnrecordedPastAsPaid: false,
        referenceDate: refDate,
        annualInterestRate:
          parsed.annualInterestRate > 0 ? parsed.annualInterestRate : undefined,
      });
      onApplied(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply schedule update");
    } finally {
      setSaving(false);
    }
  }

  const { summary } = preview;
  const parserLabel =
    parsed.parser === "gemini"
      ? "Gemini AI"
      : parsed.parser === "openai"
        ? "OpenAI"
        : parsed.parser === "self_hosted"
          ? "Self-Hosted AI"
          : "Smart Parser";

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
        className="w-full max-w-5xl rounded-2xl bg-white dark:bg-slate-900 dark:border dark:border-slate-800 p-6 shadow-xl space-y-4 max-h-[92vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Review Schedule Update — {loan.name}
                </h3>
                <span className="rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 px-2 py-0.5 text-[10px] font-semibold uppercase text-indigo-700 dark:text-indigo-300">
                  {parserLabel}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Extracted {parsed.installments.length} rows from {parsed.sourceLabel}. Review how
                they merge with your existing schedule before applying.
              </p>
            </div>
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

        {/* Notices & Warnings */}
        <div className="space-y-2 shrink-0">
          {loan.schedule_mode === "generated" && (
            <div className="flex items-start gap-2 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 px-3 py-2 text-xs text-indigo-800 dark:text-indigo-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400" />
              <span>
                Applying an exact uploaded breakdown will switch this loan from{" "}
                <strong>Auto Amortization</strong> to <strong>Custom Schedule</strong>.
              </span>
            </div>
          )}

          {parsed.warnings.length > 0 && (
            <div className="space-y-1 max-h-24 overflow-y-auto">
              {parsed.warnings.map((w, i) => (
                <div
                  key={i}
                  className="flex items-start gap-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Diff Badges + Before/After Summary */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-3 shrink-0">
          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2.5 py-0.5 text-emerald-800 dark:text-emerald-300">
              <Lock className="h-3 w-3" />
              {summary.keptPaidCount} paid kept untouched
              {summary.skippedPaidMatchesCount > 0
                ? ` (${summary.skippedPaidMatchesCount} matched in upload skipped)`
                : ""}
            </span>
            {summary.updatedCount > 0 && (
              <span className="rounded-full bg-indigo-100 dark:bg-indigo-950/70 px-2.5 py-0.5 text-indigo-800 dark:text-indigo-300">
                {summary.updatedCount} unpaid updated
              </span>
            )}
            {summary.addedPastPaidCount > 0 && (
              <span className="rounded-full bg-sky-100 dark:bg-sky-950/70 px-2.5 py-0.5 text-sky-800 dark:text-sky-300">
                +{summary.addedPastPaidCount} past added (history-only)
              </span>
            )}
            {summary.addedScheduledCount > 0 && (
              <span className="rounded-full bg-sky-100 dark:bg-sky-950/70 px-2.5 py-0.5 text-sky-800 dark:text-sky-300">
                +{summary.addedScheduledCount} upcoming added
              </span>
            )}
            {summary.keptEarlierUnpaidCount > 0 && (
              <span className="rounded-full bg-slate-200 dark:bg-slate-700 px-2.5 py-0.5 text-slate-700 dark:text-slate-200">
                {summary.keptEarlierUnpaidCount} earlier unpaid kept
              </span>
            )}
            {summary.removedCount > 0 && (
              <span className="rounded-full bg-rose-100 dark:bg-rose-950/70 px-2.5 py-0.5 text-rose-700 dark:text-rose-300">
                -{summary.removedCount} removed
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Installments</div>
              <div className="mt-0.5 flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                <span>{summary.totalInstallmentsBefore}</span>
                <ArrowRight className="h-3 w-3 text-slate-400" />
                <span>{summary.totalInstallmentsAfter}</span>
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Remaining Principal ({loan.currency})
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                <span>{summary.remainingPrincipalBefore.toFixed(2)}</span>
                <ArrowRight className="h-3 w-3 text-slate-400" />
                <span>{summary.remainingPrincipalAfter.toFixed(2)}</span>
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Remaining Interest ({loan.currency})
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                <span>{summary.remainingInterestBefore.toFixed(2)}</span>
                <ArrowRight className="h-3 w-3 text-slate-400" />
                <span>{summary.remainingInterestAfter.toFixed(2)}</span>
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 pt-1 border-t border-slate-200/80 dark:border-slate-700/70">
            <input
              type="checkbox"
              checked={markPastAsHistoryPaid}
              onChange={(e) => handleToggleMasterPastPaid(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>
              Mark newly added past installments as Paid (history only — no card transactions or
              balance impact)
            </span>
          </label>
        </div>

        {/* Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex flex-wrap rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium">
            {(
              [
                { id: "all", label: `All (${preview.rows.length})` },
                {
                  id: "changes",
                  label: `Changes (${summary.addedCount + summary.updatedCount + summary.removedCount})`,
                },
                { id: "kept_paid", label: `Locked Paid (${summary.keptPaidCount})` },
                { id: "added", label: `Added (${summary.addedCount})` },
                { id: "updated", label: `Updated (${summary.updatedCount})` },
                { id: "removed", label: `Removed (${summary.removedCount})` },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilter(pill.id)}
                className={`rounded-md px-2.5 py-1 transition ${
                  filter === pill.id
                    ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Paid rows are locked and cannot be overwritten.
          </span>
        </div>

        {/* Editable Merge Preview Table */}
        <div className="flex-1 min-h-[200px] max-h-80 overflow-y-auto overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-left text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-3 py-2">Merge</th>
                <th className="px-3 py-2">Due Date</th>
                <th className="px-3 py-2 text-right">Principal</th>
                <th className="px-3 py-2 text-right">Interest</th>
                <th className="px-3 py-2 text-right">Fee</th>
                <th className="px-3 py-2 text-center">Paid (history)</th>
                <th className="px-3 py-2 text-right">Total ({loan.currency})</th>
                <th className="px-3 py-2 text-right">Remaining</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                    No installments match this filter.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row, idx) => {
                  const isEditable =
                    (row.action === "added" || row.action === "updated") && row.draftIndex !== null;
                  const draft = row.draftIndex !== null ? drafts[row.draftIndex] : null;
                  const rowKey = draft ? draft.key : `${row.action}_${row.existingInstallment?.id ?? idx}`;

                  return (
                    <tr
                      key={rowKey}
                      className={
                        row.action === "removed"
                          ? "bg-rose-50/40 dark:bg-rose-950/20 opacity-65 line-through"
                          : row.action === "kept_paid"
                            ? "bg-emerald-50/30 dark:bg-emerald-950/15"
                            : row.action === "added"
                              ? "bg-sky-50/30 dark:bg-sky-950/15"
                              : row.action === "updated"
                                ? "bg-indigo-50/25 dark:bg-indigo-950/15"
                                : ""
                      }
                    >
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        {row.action === "kept_paid" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            <Lock className="h-2.5 w-2.5" />
                            Paid · Locked
                          </span>
                        )}
                        {row.action === "kept_unpaid" && (
                          <span className="inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                            Kept (earlier)
                          </span>
                        )}
                        {row.action === "updated" && (
                          <span className="inline-flex items-center rounded-full bg-indigo-100 dark:bg-indigo-950/70 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                            Updated
                          </span>
                        )}
                        {row.action === "added" && (
                          <span className="inline-flex items-center rounded-full bg-sky-100 dark:bg-sky-950/70 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                            Added{row.isEstimated ? " (est.)" : ""}
                          </span>
                        )}
                        {row.action === "removed" && (
                          <span className="inline-flex items-center rounded-full bg-rose-100 dark:bg-rose-950/70 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                            Removed
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-1.5 whitespace-nowrap">
                        {isEditable && draft ? (
                          <input
                            type="date"
                            value={draft.scheduledDueDate}
                            onChange={(e) => {
                              const dIdx = row.draftIndex!;
                              const val = e.target.value;
                              setDrafts((prev) =>
                                prev.map((item, i) =>
                                  i === dIdx ? { ...item, scheduledDueDate: val } : item
                                )
                              );
                            }}
                            className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs"
                          />
                        ) : (
                          <div>
                            <div className="font-medium text-slate-800 dark:text-slate-200">
                              {row.effectiveDueDate}
                            </div>
                            {row.action === "kept_paid" && row.paidDate && (
                              <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                                Paid {row.paidDate}
                                {row.hasTransaction ? " · Card tx" : " · History"}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-1.5 text-right tabular-nums">
                        {isEditable && draft ? (
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={draft.principalAmount}
                            onChange={(e) => {
                              const dIdx = row.draftIndex!;
                              const val = e.target.value;
                              setDrafts((prev) =>
                                prev.map((item, i) =>
                                  i === dIdx ? { ...item, principalAmount: val } : item
                                )
                              );
                            }}
                            className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-right"
                          />
                        ) : (
                          <span className="text-slate-700 dark:text-slate-300">
                            {row.principalAmount.toFixed(2)}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-1.5 text-right tabular-nums">
                        {isEditable && draft ? (
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={draft.interestAmount}
                            onChange={(e) => {
                              const dIdx = row.draftIndex!;
                              const val = e.target.value;
                              setDrafts((prev) =>
                                prev.map((item, i) =>
                                  i === dIdx ? { ...item, interestAmount: val } : item
                                )
                              );
                            }}
                            className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-right"
                          />
                        ) : (
                          <span className="text-slate-600 dark:text-slate-400">
                            {row.interestAmount.toFixed(2)}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-1.5 text-right tabular-nums">
                        {isEditable && draft ? (
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={draft.feeAmount}
                            onChange={(e) => {
                              const dIdx = row.draftIndex!;
                              const val = e.target.value;
                              setDrafts((prev) =>
                                prev.map((item, i) =>
                                  i === dIdx ? { ...item, feeAmount: val } : item
                                )
                              );
                            }}
                            className="w-20 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-right"
                          />
                        ) : (
                          <span className="text-slate-600 dark:text-slate-400">
                            {row.feeAmount.toFixed(2)}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-1.5 text-center">
                        {isEditable && draft ? (
                          <input
                            type="checkbox"
                            checked={draft.status === "paid"}
                            aria-label={`Mark ${draft.scheduledDueDate} as paid in history`}
                            onChange={(e) => {
                              const dIdx = row.draftIndex!;
                              const checked = e.target.checked;
                              setDrafts((prev) =>
                                prev.map((item, i) =>
                                  i === dIdx
                                    ? {
                                        ...item,
                                        status: checked ? "paid" : "scheduled",
                                        paidDate: checked
                                          ? item.paidDate || item.scheduledDueDate
                                          : null,
                                      }
                                    : item
                                )
                              );
                            }}
                            className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                        ) : row.status === "paid" ? (
                          <CheckCircle2 className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="px-3 py-1.5 text-right font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        {row.totalAmount.toFixed(2)}
                      </td>

                      <td className="px-3 py-1.5 text-right tabular-nums text-slate-500 dark:text-slate-400">
                        {row.action === "removed" ? "—" : row.remainingBalance.toFixed(2)}
                      </td>

                      <td className="px-2 py-1.5 text-right">
                        {isEditable && (
                          <button
                            type="button"
                            disabled={drafts.length <= 1 || saving}
                            onClick={() => {
                              const dIdx = row.draftIndex!;
                              setDrafts((prev) => prev.filter((_, i) => i !== dIdx));
                            }}
                            title="Remove row from upload"
                            className="rounded p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 shrink-0">
            {error}
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 shrink-0">
          <button
            type="button"
            onClick={onBack}
            disabled={saving}
            className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Back
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={saving || drafts.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 transition"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Applying...
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Apply Schedule Update
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
