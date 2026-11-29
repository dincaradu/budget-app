import { useEffect, useRef, useState } from "react";
import { ChevronDown, EyeOff } from "lucide-react";
import type { Category } from "../types";

export const UNCATEGORIZED_CATEGORY_FILTER_ID = "uncategorized";

interface CategoryFilterOption {
  id: string;
  name: string;
  color: string;
}

interface CategoryFilterGroup {
  label: string;
  options: CategoryFilterOption[];
}

/**
 * Popover multi-select filter for excluding specific categories from the Timeline view
 * without modifying balances or monthly totals.
 */
export function CategoryExcludeFilter({
  categories,
  excludedCategoryIds,
  categoryCounts,
  onChange,
}: {
  categories: Category[];
  excludedCategoryIds: string[];
  categoryCounts: ReadonlyMap<string, number>;
  onChange: (nextExcludedIds: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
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

  const excludedSet = new Set(excludedCategoryIds);
  const expenseCategories = categories.filter((c) => c.type === "expense");
  const incomeCategories = categories.filter((c) => c.type === "income");

  const groups: CategoryFilterGroup[] = [
    ...(expenseCategories.length > 0
      ? [{ label: "Expense Categories", options: expenseCategories }]
      : []),
    ...(incomeCategories.length > 0
      ? [{ label: "Income Categories", options: incomeCategories }]
      : []),
    {
      label: "Other",
      options: [
        {
          id: UNCATEGORIZED_CATEGORY_FILTER_ID,
          name: "Uncategorized",
          color: "#64748b",
        },
      ],
    },
  ];

  function toggleCategory(id: string) {
    const next = new Set(excludedSet);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    onChange(Array.from(next));
  }

  const excludedCount = excludedCategoryIds.length;
  const hasExclusions = excludedCount > 0;

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
          hasExclusions
            ? "border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300"
            : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/70"
        }`}
      >
        <EyeOff className="h-3.5 w-3.5 shrink-0" />
        <span>{hasExclusions ? `Excluded (${excludedCount})` : "Exclude categories"}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Exclude categories from view"
          className="absolute left-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg"
        >
          <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-slate-800 px-3 py-2.5">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Exclude categories
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                Hides rows from this view only — balances and totals stay unchanged.
              </p>
            </div>
            {hasExclusions && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition"
              >
                Clear
              </button>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5 space-y-2">
            {groups.map((group) => (
              <div key={group.label}>
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.options.map((option) => {
                    const isExcluded = excludedSet.has(option.id);
                    const count = categoryCounts.get(option.id) ?? 0;
                    return (
                      <label
                        key={option.id}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/70 transition"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isExcluded}
                            onChange={() => toggleCategory(option.id)}
                            className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500 dark:bg-slate-800"
                          />
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: option.color }}
                          />
                          <span
                            className={`truncate ${
                              isExcluded
                                ? "text-slate-400 dark:text-slate-500 line-through"
                                : "text-slate-700 dark:text-slate-200"
                            }`}
                          >
                            {option.name}
                          </span>
                        </span>
                        <span className="shrink-0 tabular-nums text-[11px] text-slate-400 dark:text-slate-500">
                          {count}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 px-3 py-2">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {hasExclusions ? `${excludedCount} excluded` : "All categories shown"}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!hasExclusions}
                onClick={() => onChange([])}
                className="rounded-md px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition"
              >
                Clear all
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 transition"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
