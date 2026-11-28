import { useEffect, useRef, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { getDefaultMonth, isValidMonth } from "../router";

export const MONTH_SHORT_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Parses a YYYY-MM string into numeric year and 1-based month, falling back to the current month. */
export function parseYearMonth(value: string): { year: number; month: number } {
  const safeValue = isValidMonth(value) ? value : getDefaultMonth();
  const [yearStr, monthStr] = safeValue.split("-");
  return {
    year: Number(yearStr),
    month: Number(monthStr),
  };
}

/** Formats a numeric year and 1-based month into YYYY-MM. */
export function formatYearMonth(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

/** Shifts a YYYY-MM string by delta months, handling year rollovers cleanly. */
export function shiftMonth(value: string, delta: number): string {
  const { year, month } = parseYearMonth(value);
  const totalMonths = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = ((totalMonths % 12) + 12) % 12 + 1;
  return formatYearMonth(nextYear, nextMonth);
}

/** Formats a YYYY-MM string into a readable label such as "Nov 2026". */
export function formatMonthLabel(value: string): string {
  const { year, month } = parseYearMonth(value);
  return `${MONTH_SHORT_NAMES[month - 1]} ${year}`;
}

/**
 * Compact header month picker with previous/next step buttons and a month/year popover grid.
 */
export function MonthPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (month: string) => void;
}) {
  const parsed = parseYearMonth(value);
  const currentMonth = getDefaultMonth();
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(parsed.year);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setViewYear(parsed.year);
      }
      return next;
    });
  };

  const selectMonth = (monthValue: string) => {
    onChange(monthValue);
    setOpen(false);
  };

  const formattedLabel = formatMonthLabel(value);
  const isAlreadyCurrentMonth = formatYearMonth(parsed.year, parsed.month) === currentMonth;

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <div className="inline-flex h-8 items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 shadow-2xs">
        <button
          type="button"
          aria-label="Previous month"
          title="Previous month"
          onClick={() => onChange(shiftMonth(value, -1))}
          className="inline-flex h-full w-7 items-center justify-center rounded-l-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-slate-100 transition"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>

        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`Selected month: ${formattedLabel}. Choose month`}
          title="Choose month"
          onClick={toggleOpen}
          className="inline-flex h-full min-w-[6.75rem] items-center justify-center gap-1.5 border-x border-slate-200 dark:border-slate-700 px-2.5 hover:bg-slate-50 dark:hover:bg-slate-700/60 transition"
        >
          <Calendar className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <span>{formattedLabel}</span>
        </button>

        <button
          type="button"
          aria-label="Next month"
          title="Next month"
          onClick={() => onChange(shiftMonth(value, 1))}
          className="inline-flex h-full w-7 items-center justify-center rounded-r-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-slate-100 transition"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-label="Choose month and year"
          className="absolute left-0 sm:left-auto sm:right-0 top-full z-50 mt-2 w-60 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-lg"
        >
          <div className="mb-2.5 flex items-center justify-between">
            <button
              type="button"
              aria-label="Previous year"
              title="Previous year"
              onClick={() => setViewYear((y) => y - 1)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
              {viewYear}
            </span>
            <button
              type="button"
              aria-label="Next year"
              title="Next year"
              onClick={() => setViewYear((y) => y + 1)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {MONTH_SHORT_NAMES.map((name, idx) => {
              const monthNumber = idx + 1;
              const monthValue = formatYearMonth(viewYear, monthNumber);
              const isSelected = viewYear === parsed.year && monthNumber === parsed.month;
              const isCurrent = monthValue === currentMonth;

              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => selectMonth(monthValue)}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                    isSelected
                      ? "bg-indigo-600 text-white font-semibold shadow-xs"
                      : isCurrent
                        ? "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 ring-1 ring-indigo-200 dark:ring-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-900/60"
                        : "text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>

          <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 dark:border-slate-800 pt-2">
            <button
              type="button"
              disabled={isAlreadyCurrentMonth}
              onClick={() => selectMonth(currentMonth)}
              className="rounded-md px-2 py-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 disabled:opacity-40 disabled:pointer-events-none transition"
            >
              This month
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200 transition"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
