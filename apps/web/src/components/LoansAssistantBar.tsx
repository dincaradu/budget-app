import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  CalendarClock,
  Check,
  ChevronUp,
  Landmark,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import { api, formatCurrency } from "../api";
import type {
  Loan,
  LoansAssistantAction,
  LoansAssistantHistoryItem,
  LoansAssistantImpact,
  SettingsStatus,
} from "../types";

type ActionStatus = "pending" | "executing" | "executed" | "undone" | "cancelled" | "error";

interface UndoHandle {
  undo: () => Promise<void>;
}

interface AssistantChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  action?: LoansAssistantAction | null;
  actionStatus?: ActionStatus;
  actionError?: string | null;
  undoHandle?: UndoHandle | null;
  quickReplies?: string[];
  warning?: string | null;
  provider?: "gemini" | "openai" | "self_hosted" | "heuristic";
}

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function makeMsgId(): string {
  return `lmsg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function actionBadgeLabel(type: LoansAssistantAction["type"]): string {
  switch (type) {
    case "pay_installment":
      return "Pay Installment";
    case "unpay_installment":
      return "Undo Payment";
    case "delay_installment":
      return "Reschedule";
    case "prepay_loan":
      return "Prepayment";
    case "change_apr":
      return "Change APR";
    case "update_loan":
      return "Update Loan";
    case "create_loan":
      return "New Loan";
  }
}

function actionDateLabel(action: LoansAssistantAction): string | null {
  switch (action.type) {
    case "pay_installment":
      return action.paidDate;
    case "prepay_loan":
      return action.paymentDate;
    case "delay_installment":
      return action.delayedDueDate ?? action.scheduledDueDate;
    case "change_apr":
      return action.effectiveDate;
    case "create_loan":
      return action.payload.startDate;
    default:
      return null;
  }
}

function formatImpactValue(val: number | string, impact: LoansAssistantImpact): string {
  if (typeof val === "string") return val;
  switch (impact.kind) {
    case "currency":
      return formatCurrency(val, impact.unit);
    case "percent":
      return `${val.toFixed(2)}%`;
    case "months":
      return `${Math.round(val)} ${impact.unit}`;
    default:
      return String(val);
  }
}

function formatImpactDelta(delta: number, impact: LoansAssistantImpact): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "-" : "";
  const absVal = Math.abs(delta);
  switch (impact.kind) {
    case "currency":
      return `${sign}${formatCurrency(absVal, impact.unit)}`;
    case "percent":
      return `${sign}${absVal.toFixed(2)}%`;
    case "months":
      return `${sign}${Math.round(absVal)} ${impact.unit}`;
    default:
      return `${sign}${absVal}`;
  }
}

function impactDeltaClass(impact: LoansAssistantImpact): string {
  if (impact.sentiment === "good") {
    return "text-emerald-600 dark:text-emerald-400";
  }
  if (impact.sentiment === "bad") {
    return "text-rose-600 dark:text-rose-400";
  }
  return "text-slate-500 dark:text-slate-400";
}

async function executeLoanAssistantAction(
  action: LoansAssistantAction
): Promise<UndoHandle | null> {
  switch (action.type) {
    case "pay_installment": {
      await api.payLoanInstallment(action.loanId, action.installmentId, {
        paidDate: action.paidDate,
        cardId: action.isHistoricalOnly ? null : action.cardId,
        commissionRon: action.isHistoricalOnly ? undefined : action.commissionRon,
        notes: action.notes || undefined,
      });
      return {
        undo: async () => {
          await api.unpayLoanInstallment(action.loanId, action.installmentId);
        },
      };
    }

    case "unpay_installment": {
      await api.unpayLoanInstallment(action.loanId, action.installmentId);
      return {
        undo: async () => {
          await api.payLoanInstallment(action.loanId, action.installmentId, {
            paidDate: action.previousPaidDate ?? undefined,
            cardId: action.previousCardId,
            notes: action.previousNotes || undefined,
          });
        },
      };
    }

    case "delay_installment": {
      await api.delayLoanInstallment(action.loanId, action.installmentId, {
        delayedDueDate: action.delayedDueDate,
        notes: action.notes || undefined,
      });
      return {
        undo: async () => {
          await api.delayLoanInstallment(action.loanId, action.installmentId, {
            delayedDueDate: action.previousDelayedDueDate,
            notes: action.previousNotes || undefined,
          });
        },
      };
    }

    case "prepay_loan": {
      const isStorno = action.kind === "storno";
      await api.prepayLoan(action.loanId, {
        kind: action.kind ?? "repayment",
        amount: action.amount,
        feeAmount: isStorno ? 0 : action.feeAmount,
        paymentDate: action.paymentDate,
        strategy: action.strategy,
        cardId: isStorno || action.isHistoricalOnly ? null : action.cardId,
        notes: action.notes || undefined,
      });
      return null;
    }

    case "change_apr": {
      await api.changeLoanApr(action.loanId, {
        newApr: action.newApr,
        effectiveFromInstallment: action.effectiveFromInstallment,
        effectiveDate: action.effectiveDate,
        notes: action.notes || undefined,
      });
      return null;
    }

    case "update_loan": {
      await api.updateLoan(action.loanId, action.patch);
      return {
        undo: async () => {
          await api.updateLoan(action.loanId, action.previous);
        },
      };
    }

    case "create_loan": {
      const created = await api.createLoan(action.payload);
      return {
        undo: async () => {
          await api.deleteLoan(created.loan.id);
        },
      };
    }
  }
}

export function LoansAssistantBar({
  loans,
  selectedLoan,
  month,
  settings,
  onChanged,
}: {
  loans: Loan[];
  selectedLoan?: Loan | null;
  month: string;
  settings?: SettingsStatus | null;
  onChanged: () => void | Promise<void>;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<AssistantChatMessage[]>([]);
  const [loading, setLoading] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pointerInsideRef = useRef(false);
  const lastInternalPointerDownRef = useRef(0);

  const pendingCount = useMemo(
    () => messages.filter((m) => m.action && m.actionStatus === "pending").length,
    [messages]
  );

  const activeLoans = useMemo(
    () => loans.filter((l) => l.remaining_installments_count > 0),
    [loans]
  );

  const suggestions = useMemo(() => {
    if (selectedLoan) {
      const items: Array<{ label: string; prompt: string; mode: "submit" | "prefill" }> = [
        {
          label: "Payoff summary & remaining interest",
          prompt: `What is the payoff status, remaining principal, and future interest on ${selectedLoan.name}?`,
          mode: "submit",
        },
      ];
      if (selectedLoan.next_installment) {
        items.push({
          label: `Pay installment #${selectedLoan.next_installment.installment_number}`,
          prompt: `Pay installment #${selectedLoan.next_installment.installment_number} on ${selectedLoan.name}`,
          mode: "prefill",
        });
        items.push({
          label: `Delay #${selectedLoan.next_installment.installment_number}`,
          prompt: `Delay installment #${selectedLoan.next_installment.installment_number} on ${selectedLoan.name} to YYYY-MM-DD`,
          mode: "prefill",
        });
      }
      if (selectedLoan.remaining_principal > 0) {
        items.push({
          label: `Prepay 5,000 ${selectedLoan.currency}`,
          prompt: `Prepay 5000 ${selectedLoan.currency} on ${selectedLoan.name}`,
          mode: "prefill",
        });
      }
      if (
        selectedLoan.schedule_mode === "generated" &&
        selectedLoan.remaining_installments_count > 0
      ) {
        items.push({
          label: "Change APR",
          prompt: `Change APR on ${selectedLoan.name} to 6.5%`,
          mode: "prefill",
        });
      }
      return items;
    }

    if (loans.length === 0) {
      return [
        {
          label: "Add a new loan",
          prompt: 'Add loan "Personal Loan" 20000 RON for 36 months at 7.5%',
          mode: "prefill" as const,
        },
      ];
    }

    const firstActive = activeLoans[0] ?? loans[0];
    const items: Array<{ label: string; prompt: string; mode: "submit" | "prefill" }> = [
      {
        label: "Total debt & remaining interest?",
        prompt: "What is my total remaining loan debt and future interest?",
        mode: "submit",
      },
      {
        label: `Installments due in ${month}`,
        prompt: `Which loan installments are due in ${month}?`,
        mode: "submit",
      },
      {
        label: `Pay next installment (${firstActive.name})`,
        prompt: `Pay next installment on ${firstActive.name}`,
        mode: "prefill",
      },
      {
        label: `Simulate prepaying 5,000 ${firstActive.currency}`,
        prompt: `Simulate prepaying 5000 ${firstActive.currency} on ${firstActive.name}`,
        mode: "prefill",
      },
    ];
    return items;
  }, [activeLoans, loans, month, selectedLoan]);

  useEffect(() => {
    function clearPointerInside() {
      pointerInsideRef.current = false;
    }
    window.addEventListener("pointerup", clearPointerInside);
    window.addEventListener("pointercancel", clearPointerInside);
    return () => {
      window.removeEventListener("pointerup", clearPointerInside);
      window.removeEventListener("pointercancel", clearPointerInside);
    };
  }, []);

  useEffect(() => {
    if (!isExpanded) return;
    function handleOutsidePointerDown(e: PointerEvent) {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(e.target as Node)) {
        setIsExpanded(false);
        const active = document.activeElement as HTMLElement | null;
        if (active && containerRef.current.contains(active)) {
          active.blur();
        }
      }
    }
    document.addEventListener("pointerdown", handleOutsidePointerDown);
    return () => document.removeEventListener("pointerdown", handleOutsidePointerDown);
  }, [isExpanded]);

  useEffect(() => {
    if (isExpanded && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [isExpanded, messages, loading]);

  function handleContainerBlur(e: React.FocusEvent<HTMLDivElement>) {
    if (pointerInsideRef.current) return;
    if (e.relatedTarget && containerRef.current?.contains(e.relatedTarget as Node)) {
      return;
    }
    requestAnimationFrame(() => {
      if (!containerRef.current) return;
      if (pointerInsideRef.current) return;
      const active = document.activeElement;
      if (active && containerRef.current.contains(active)) return;
      if (
        (!active || active === document.body) &&
        Date.now() - lastInternalPointerDownRef.current < 250
      ) {
        return;
      }
      setIsExpanded(false);
    });
  }

  function collapseAndBlur() {
    setIsExpanded(false);
    const active = document.activeElement as HTMLElement | null;
    if (active && containerRef.current?.contains(active)) {
      active.blur();
    }
  }

  async function sendMessage(rawText?: string) {
    const text = (rawText ?? input).trim();
    if (!text || loading) return;

    setIsExpanded(true);
    if (!rawText) setInput("");

    const historyPayload: LoansAssistantHistoryItem[] = messages
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: AssistantChatMessage = {
      id: makeMsgId(),
      role: "user",
      content: text,
    };
    setMessages((prev) => [...prev, userMsg]);
    setLoading(true);

    try {
      const res = await api.loansAssistant({
        message: text,
        history: historyPayload,
        today: todayIso(),
        month,
        selectedLoanId: selectedLoan?.id ?? null,
      });

      const assistantMsg: AssistantChatMessage = {
        id: makeMsgId(),
        role: "assistant",
        content: res.reply,
        action: res.action,
        actionStatus: res.action ? "pending" : undefined,
        quickReplies: res.quickReplies,
        warning: res.warning,
        provider: res.provider,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const errText = err instanceof Error ? err.message : "Failed to reach assistant";
      setMessages((prev) => [
        ...prev,
        {
          id: makeMsgId(),
          role: "assistant",
          content: `Could not process request: ${errText}`,
        },
      ]);
    } finally {
      setLoading(false);
      inputRef.current?.focus();
    }
  }

  async function handleConfirmAction(msgId: string, action: LoansAssistantAction) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId ? { ...m, actionStatus: "executing", actionError: null } : m
      )
    );
    try {
      const undoHandle = await executeLoanAssistantAction(action);
      await onChanged();
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, actionStatus: "executed", actionError: null, undoHandle }
            : m
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to execute operation";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId ? { ...m, actionStatus: "error", actionError: msg } : m
        )
      );
    } finally {
      inputRef.current?.focus();
    }
  }

  async function handleUndoAction(msgId: string, undoHandle: UndoHandle) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId ? { ...m, actionStatus: "executing", actionError: null } : m
      )
    );
    try {
      await undoHandle.undo();
      await onChanged();
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, actionStatus: "undone", actionError: null, undoHandle: null }
            : m
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to undo operation";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId ? { ...m, actionStatus: "executed", actionError: msg } : m
        )
      );
    } finally {
      inputRef.current?.focus();
    }
  }

  function handleCancelAction(msgId: string) {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, actionStatus: "cancelled" } : m))
    );
    inputRef.current?.focus();
  }

  const providerLabel = settings?.aiConfigured
    ? settings.aiProvider === "gemini"
      ? "Gemini"
      : settings.aiProvider === "openai"
        ? "OpenAI"
        : settings.aiProvider === "self_hosted"
          ? "Local AI"
          : "AI Ready"
    : "Smart Parser";

  const placeholderText = selectedLoan
    ? `Ask about ${selectedLoan.name} or run an action (e.g. pay next installment, prepay 5000, delay #${selectedLoan.next_installment?.installment_number ?? 1}, change APR)...`
    : "Ask about loans or describe an action (e.g. pay next installment on Mortgage, simulate prepaying 5000 lei)...";

  return (
    <div className="relative h-12">
      <div
        ref={containerRef}
        onPointerDownCapture={() => {
          pointerInsideRef.current = true;
          lastInternalPointerDownRef.current = Date.now();
        }}
        onBlur={handleContainerBlur}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            collapseAndBlur();
          }
        }}
        className={`absolute inset-x-0 top-0 transition-shadow duration-150 ${
          isExpanded
            ? "z-20 rounded-2xl border border-indigo-500/40 dark:border-indigo-400/40 bg-white dark:bg-slate-900 shadow-2xl ring-2 ring-indigo-500/20 dark:ring-indigo-400/20"
            : "z-10 h-12 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs hover:border-slate-300 dark:hover:border-slate-700"
        }`}
      >
        {/* Top Input Row */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className={`flex h-12 items-center gap-2.5 px-3.5 ${
            isExpanded ? "border-b border-slate-100 dark:border-slate-800" : ""
          }`}
        >
          <Sparkles
            className={`h-4 w-4 shrink-0 ${
              isExpanded || loading
                ? "text-indigo-500 dark:text-indigo-400"
                : "text-slate-400 dark:text-slate-500"
            }`}
          />

          <input
            ref={inputRef}
            type="text"
            value={input}
            onFocus={() => setIsExpanded(true)}
            onChange={(e) => setInput(e.target.value)}
            placeholder={placeholderText}
            aria-label="Loans Assistant"
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
          />

          {!isExpanded && pendingCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setIsExpanded(true);
                inputRef.current?.focus();
              }}
              className="hidden sm:inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300"
            >
              {pendingCount} pending
            </button>
          )}

          {!isExpanded && messages.length > 0 && pendingCount === 0 && (
            <button
              type="button"
              onClick={() => {
                setIsExpanded(true);
                inputRef.current?.focus();
              }}
              className="hidden sm:inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400"
            >
              {messages.length} msg
            </button>
          )}

          {isExpanded && messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                inputRef.current?.focus();
              }}
              title="Clear conversation"
              aria-label="Clear conversation"
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}

          <button
            type="submit"
            disabled={loading || !input.trim()}
            aria-label="Send message"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed transition"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{loading ? "Thinking" : "Ask / Run"}</span>
          </button>

          {isExpanded && (
            <button
              type="button"
              onClick={collapseAndBlur}
              title="Collapse (Esc)"
              aria-label="Collapse assistant"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
          )}
        </form>

        {/* Expanded Hovering Body */}
        {isExpanded && (
          <div className="flex flex-col">
            <div
              ref={scrollRef}
              className="max-h-[min(65vh,460px)] overflow-y-auto px-4 py-3 space-y-3"
            >
              {messages.length === 0 ? (
                <div className="space-y-3 py-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    {selectedLoan ? (
                      <span>
                        Scoped to{" "}
                        <strong className="text-slate-700 dark:text-slate-200">
                          {selectedLoan.name}
                        </strong>{" "}
                        ({selectedLoan.remaining_installments_count} installments left) — ask about
                        payoff &amp; interest, or pay, delay, prepay, or change APR.
                      </span>
                    ) : (
                      <span>
                        Ask anything about your{" "}
                        <strong className="text-slate-700 dark:text-slate-200">
                          {loans.length} {loans.length === 1 ? "loan" : "loans"}
                        </strong>{" "}
                        ({activeLoans.length} active), simulate prepayments, or pay, delay, or
                        update schedules.
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {suggestions.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          if (item.mode === "submit") {
                            sendMessage(item.prompt);
                          } else {
                            setInput(item.prompt);
                            inputRef.current?.focus();
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/40 transition"
                      >
                        {item.mode === "submit" ? (
                          <Landmark className="h-3 w-3 text-emerald-500" />
                        ) : item.label.startsWith("Delay") ? (
                          <CalendarClock className="h-3 w-3 text-amber-500" />
                        ) : (
                          <Banknote className="h-3 w-3 text-indigo-500" />
                        )}
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {messages.map((msg) => {
                    const dateBadge = msg.action ? actionDateLabel(msg.action) : null;
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${
                          msg.role === "user" ? "items-end" : "items-start"
                        } space-y-2`}
                      >
                        <div
                          className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                            msg.role === "user"
                              ? "bg-indigo-600 text-white"
                              : "border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/70 text-slate-800 dark:text-slate-100"
                          }`}
                        >
                          {msg.content}
                        </div>

                        {msg.warning && (
                          <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1 text-[11px] text-amber-700 dark:text-amber-300">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            <span>{msg.warning}</span>
                          </div>
                        )}

                        {msg.quickReplies && msg.quickReplies.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {msg.quickReplies.map((qr) => (
                              <button
                                key={qr}
                                type="button"
                                disabled={loading}
                                onClick={() => sendMessage(qr)}
                                className="rounded-full border border-indigo-200 dark:border-indigo-700/60 bg-indigo-50/70 dark:bg-indigo-950/40 px-2.5 py-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition"
                              >
                                {qr}
                              </button>
                            ))}
                          </div>
                        )}

                        {msg.action && (
                          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-xs space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="rounded-full bg-indigo-50 dark:bg-indigo-950/70 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
                                  {actionBadgeLabel(msg.action.type)}
                                </span>
                                {dateBadge && (
                                  <span className="text-[11px] text-slate-400 dark:text-slate-500">
                                    {dateBadge}
                                  </span>
                                )}
                              </div>

                              {msg.actionStatus === "executed" && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  <Check className="h-3 w-3" /> Done
                                </span>
                              )}
                              {msg.actionStatus === "undone" && (
                                <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-400">
                                  Undone
                                </span>
                              )}
                              {msg.actionStatus === "cancelled" && (
                                <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                  Cancelled
                                </span>
                              )}
                            </div>

                            <div className="text-xs font-medium text-slate-800 dark:text-slate-100">
                              {msg.action.summary}
                            </div>

                            {msg.action.impacts.length > 0 && (
                              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 p-2.5 space-y-1.5">
                                {msg.action.impacts.map((imp, idx) => (
                                  <div
                                    key={`${imp.label}-${idx}`}
                                    className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                                  >
                                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                                      <span
                                        className="h-2 w-2 rounded-full shrink-0"
                                        style={{ backgroundColor: imp.color ?? "#6366f1" }}
                                      />
                                      {imp.label}
                                    </span>
                                    <span className="inline-flex items-center gap-1.5 tabular-nums text-slate-600 dark:text-slate-300">
                                      <span>{formatImpactValue(imp.before, imp)}</span>
                                      <ArrowRight className="h-3 w-3 text-slate-400" />
                                      <strong className="text-slate-900 dark:text-slate-100">
                                        {formatImpactValue(imp.after, imp)}
                                      </strong>
                                      {imp.delta !== undefined && imp.delta !== null && (
                                        <span className={`font-semibold ${impactDeltaClass(imp)}`}>
                                          ({formatImpactDelta(imp.delta, imp)})
                                        </span>
                                      )}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {msg.actionError && (
                              <div className="rounded-lg border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                                {msg.actionError}
                              </div>
                            )}

                            {(msg.actionStatus === "pending" ||
                              msg.actionStatus === "executing" ||
                              msg.actionStatus === "error") && (
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={msg.actionStatus === "executing"}
                                  onClick={() => handleCancelAction(msg.id)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                                >
                                  <X className="h-3.5 w-3.5" />
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={msg.actionStatus === "executing"}
                                  onClick={() => handleConfirmAction(msg.id, msg.action!)}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                >
                                  {msg.actionStatus === "executing" ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Check className="h-3.5 w-3.5" />
                                  )}
                                  {msg.actionStatus === "error"
                                    ? "Retry"
                                    : msg.actionStatus === "executing"
                                      ? "Applying..."
                                      : "Confirm & Execute"}
                                </button>
                              </div>
                            )}

                            {msg.actionStatus === "executed" && msg.undoHandle && (
                              <div className="flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => handleUndoAction(msg.id, msg.undoHandle!)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                                >
                                  <Undo2 className="h-3 w-3" />
                                  Undo
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {loading && (
                    <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500 px-1">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                      <span>Checking loans...</span>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 px-4 py-2 text-[11px] text-slate-400 dark:text-slate-500">
              <span>
                {selectedLoan ? `Loans scope · ${selectedLoan.name}` : "Loans scope"} ·{" "}
                {providerLabel}
              </span>
              <span>Enter to send · Esc or click outside to collapse</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
