import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, KeyRound, Plus, Save, Tag, Trash2, X } from "lucide-react";
import { api, formatRon } from "../api";
import type { Category, SettingsStatus } from "../types";

const COLOR_PRESETS = [
  "#10b981",
  "#06b6d4",
  "#0ea5e9",
  "#6366f1",
  "#8b5cf6",
  "#ec4899",
  "#f59e0b",
  "#ef4444",
];

function CategoryRow({
  cat,
  onChanged,
}: {
  cat: Category;
  onChanged: () => void;
}) {
  const [limitInput, setLimitInput] = useState(String(cat.monthly_limit_ron));
  const [savingLimit, setSavingLimit] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLimitInput(String(cat.monthly_limit_ron));
  }, [cat.monthly_limit_ron]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  async function commitLimit() {
    if (cat.type !== "expense") return;
    const parsed = Number(limitInput);
    const nextVal = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    setLimitInput(String(nextVal));
    if (nextVal === cat.monthly_limit_ron) return;

    setSavingLimit(true);
    setRowError(null);
    try {
      await api.updateCategory(cat.id, { monthlyLimitRon: nextVal });
      setSavedFlag(true);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => setSavedFlag(false), 1500);
      onChanged();
    } catch (err) {
      setRowError(err instanceof Error ? err.message : "Failed to update limit");
      setLimitInput(String(cat.monthly_limit_ron));
    } finally {
      setSavingLimit(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    setRowError(null);
    try {
      await api.deleteCategory(cat.id);
      onChanged();
    } catch (err) {
      setRowError(err instanceof Error ? err.message : "Failed to delete category");
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <div className="py-2.5 px-1.5 rounded-lg hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
      <div className="flex items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15"
            style={{ backgroundColor: cat.color }}
          />
          <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
            {cat.name}
          </span>
          {savedFlag && (
            <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              <Check className="h-3 w-3" /> Saved
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {cat.type === "expense" && (
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min="0"
                step="10"
                aria-label={`${cat.name} monthly limit in RON`}
                value={limitInput}
                disabled={savingLimit}
                onChange={(e) => setLimitInput(e.target.value)}
                onBlur={commitLimit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    setLimitInput(String(cat.monthly_limit_ron));
                    e.currentTarget.blur();
                  }
                }}
                className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1 text-right font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500/40 disabled:opacity-60"
              />
              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 w-7">
                RON
              </span>
            </div>
          )}

          {confirmDelete ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleDelete}
                disabled={deleting}
                className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {deleting ? "..." : "Delete"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
                aria-label={`Cancel deleting ${cat.name}`}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label={`Delete ${cat.name}`}
              title={`Delete ${cat.name}`}
              className="rounded-md p-1 text-slate-400 dark:text-slate-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {rowError && (
        <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{rowError}</p>
      )}
    </div>
  );
}

export function BudgetsSettingsTab({
  categories,
  settings,
  onChanged,
}: {
  categories: Category[];
  settings: SettingsStatus | null;
  onChanged: () => void;
}) {
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatType, setNewCatType] = useState<"expense" | "income">("expense");
  const [newCatColor, setNewCatColor] = useState("#0ea5e9");
  const [newCatLimit, setNewCatLimit] = useState("500");
  const [addingCategory, setAddingCategory] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [catNotice, setCatNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [aiProviderOverride, setAiProviderOverride] = useState<string | null>(null);
  const aiProvider = aiProviderOverride ?? settings?.aiProvider ?? "gemini";
  const [geminiKey, setGeminiKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const expenseCategories = useMemo(
    () =>
      categories
        .filter((c) => c.type === "expense")
        .sort((a, b) => a.name.localeCompare(b.name)),
    [categories]
  );

  const incomeCategories = useMemo(
    () =>
      categories
        .filter((c) => c.type === "income")
        .sort((a, b) => a.name.localeCompare(b.name)),
    [categories]
  );

  const totalMonthlyBudget = useMemo(
    () => expenseCategories.reduce((sum, c) => sum + (Number(c.monthly_limit_ron) || 0), 0),
    [expenseCategories]
  );

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newCatName.trim();
    if (!trimmed) return;

    setAddingCategory(true);
    setCatError(null);
    setCatNotice(null);
    try {
      const parsedLimit = Number(newCatLimit);
      const monthlyLimitRon =
        newCatType === "expense" && Number.isFinite(parsedLimit) && parsedLimit >= 0
          ? parsedLimit
          : 0;

      await api.createCategory({
        name: trimmed,
        type: newCatType,
        color: newCatColor,
        monthlyLimitRon,
      });
      setNewCatName("");
      setCatNotice(`Added "${trimmed}"`);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = setTimeout(() => setCatNotice(null), 3000);
      onChanged();
    } catch (err) {
      setCatError(err instanceof Error ? err.message : "Failed to create category");
    } finally {
      setAddingCategory(false);
    }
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

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
      {/* Categories & Monthly Limits */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Tag className="h-4 w-4 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Categories & Monthly Budget Limits
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Create categories and set monthly spending limits in RON.
              </p>
            </div>
          </div>

          <span className="inline-flex items-center rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
            Total budget: {formatRon(totalMonthlyBudget)}
          </span>
        </div>

        {/* Collapsible Add New Category Panel */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/40 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAddCategory((prev) => !prev)}
            aria-expanded={showAddCategory}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-slate-100/70 dark:hover:bg-slate-800/80 transition-colors"
          >
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
              <Plus className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
              Add New Category
            </span>

            <span className="inline-flex items-center gap-2">
              {!showAddCategory && catNotice && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3 w-3" /> {catNotice}
                </span>
              )}
              <ChevronDown
                className={`h-4 w-4 text-slate-400 transition-transform ${
                  showAddCategory ? "rotate-180" : ""
                }`}
              />
            </span>
          </button>

          {showAddCategory && (
            <form
              onSubmit={handleAddCategory}
              className="border-t border-slate-200/80 dark:border-slate-700/80 p-3.5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Type
                </span>

                <div
                  role="group"
                  aria-label="New category type"
                  className="inline-flex rounded-lg bg-slate-200/70 dark:bg-slate-900/80 p-0.5 text-xs font-medium"
                >
                  <button
                    type="button"
                    onClick={() => setNewCatType("expense")}
                    className={`rounded-md px-2.5 py-1 transition ${
                      newCatType === "expense"
                        ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                        : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                    }`}
                  >
                    Expense
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewCatType("income")}
                    className={`rounded-md px-2.5 py-1 transition ${
                      newCatType === "income"
                        ? "bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-400 shadow-xs"
                        : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                    }`}
                  >
                    Income
                  </button>
                </div>
              </div>

              <div
                className={`grid grid-cols-1 gap-3 ${
                  newCatType === "expense" ? "sm:grid-cols-12" : ""
                }`}
              >
                <div className={newCatType === "expense" ? "sm:col-span-7" : ""}>
                  <label
                    htmlFor="new-category-name"
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    Category Name
                  </label>
                  <div className="relative flex items-center">
                    <span
                      className="pointer-events-none absolute left-3 h-2.5 w-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                      style={{ backgroundColor: newCatColor }}
                    />
                    <input
                      id="new-category-name"
                      type="text"
                      placeholder={
                        newCatType === "income"
                          ? "e.g. Refunds, Bonus, Dividends..."
                          : "e.g. Gym, Pets, Gifts..."
                      }
                      value={newCatName}
                      onChange={(e) => setNewCatName(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 pl-7 pr-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                    />
                  </div>
                </div>

                {newCatType === "expense" && (
                  <div className="sm:col-span-5">
                    <label
                      htmlFor="new-category-limit"
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      Monthly Limit (RON)
                    </label>
                    <div className="relative flex items-center">
                      <input
                        id="new-category-limit"
                        type="number"
                        min="0"
                        step="10"
                        value={newCatLimit}
                        onChange={(e) => setNewCatLimit(e.target.value)}
                        placeholder="0 (no limit)"
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 pl-3 pr-11 py-2 text-xs font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                      />
                      <span className="pointer-events-none absolute right-3 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                        RON
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                  Color
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {COLOR_PRESETS.map((preset) => {
                    const selected = newCatColor.toLowerCase() === preset.toLowerCase();
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setNewCatColor(preset)}
                        aria-label={`Select color ${preset}`}
                        aria-pressed={selected}
                        className={`h-6 w-6 rounded-full transition-transform ${
                          selected
                            ? "ring-2 ring-indigo-500 ring-offset-2 ring-offset-slate-50 dark:ring-offset-slate-900 scale-105"
                            : "hover:scale-105 opacity-85 hover:opacity-100"
                        }`}
                        style={{ backgroundColor: preset }}
                      />
                    );
                  })}

                  <label className="ml-1 inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer">
                    <input
                      type="color"
                      aria-label="Custom category color"
                      value={newCatColor}
                      onChange={(e) => setNewCatColor(e.target.value)}
                      className="h-6 w-7 cursor-pointer rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5"
                    />
                    <span>Custom</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="min-h-[1rem] text-xs">
                  {catError && (
                    <span className="text-rose-600 dark:text-rose-400">{catError}</span>
                  )}
                  {!catError && catNotice && (
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <Check className="h-3.5 w-3.5" /> {catNotice}
                    </span>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={!newCatName.trim() || addingCategory}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {addingCategory
                    ? "Adding..."
                    : newCatType === "income"
                      ? "Add Income Category"
                      : "Add Expense Category"}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Grouped Category Lists */}
        <div className="max-h-[28rem] overflow-y-auto pr-3 space-y-5">
          <section className="space-y-1.5">
            <div className="flex items-center justify-between px-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              <span>Expense Categories ({expenseCategories.length})</span>
              <span>Monthly Limit</span>
            </div>

            {expenseCategories.length === 0 ? (
              <p className="px-1.5 py-3 text-xs text-slate-400 dark:text-slate-500">
                No expense categories yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {expenseCategories.map((cat) => (
                  <CategoryRow key={cat.id} cat={cat} onChanged={onChanged} />
                ))}
              </div>
            )}
          </section>

          <section className="space-y-1.5">
            <div className="flex items-center justify-between px-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              <span>Income Categories ({incomeCategories.length})</span>
              <span className="normal-case font-normal">No monthly limit</span>
            </div>

            {incomeCategories.length === 0 ? (
              <p className="px-1.5 py-3 text-xs text-slate-400 dark:text-slate-500">
                No income categories yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {incomeCategories.map((cat) => (
                  <CategoryRow key={cat.id} cat={cat} onChanged={onChanged} />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* AI Settings */}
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
  );
}
