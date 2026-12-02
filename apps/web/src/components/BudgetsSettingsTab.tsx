import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  ChevronDown,
  ExternalLink,
  KeyRound,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { api, formatRon } from "../api";
import type { ThemeMode } from "../theme";
import type {
  AiModelOption,
  AiModelTier,
  AiProvider,
  AiUsageSummary,
  AuthUser,
  BudgetInfo,
  Category,
  SettingsStatus,
} from "../types";
import { AccountSecuritySection } from "./AccountSecuritySection";
import { ThemeSelector } from "./ThemeSelector";

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatGb(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 GB";
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatTierSuffix(tier?: AiModelTier): string {
  switch (tier) {
    case "free":
      return " — Free tier";
    case "paid":
      return " — Paid";
    case "local":
      return " — Free (Local)";
    default:
      return "";
  }
}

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
  readOnly,
  onChanged,
}: {
  cat: Category;
  readOnly: boolean;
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
                disabled={savingLimit || readOnly}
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

          {!readOnly && (confirmDelete ? (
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
          ))}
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
  user,
  activeBudget,
  theme,
  onThemeChange,
  onUserUpdated,
  onBudgetsChanged,
  onSignedOut,
  onChanged,
}: {
  categories: Category[];
  settings: SettingsStatus | null;
  user: AuthUser;
  activeBudget: BudgetInfo;
  theme: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onUserUpdated: (nextUser: AuthUser) => void;
  onBudgetsChanged: (nextActive: BudgetInfo, nextBudgets: BudgetInfo[], switched: boolean) => void;
  onSignedOut: () => void;
  onChanged: () => void;
}) {
  const isViewer = activeBudget.role === "viewer";
  const isAdmin = user.isAdmin;
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatType, setNewCatType] = useState<"expense" | "income">("expense");
  const [newCatColor, setNewCatColor] = useState("#0ea5e9");
  const [newCatLimit, setNewCatLimit] = useState("500");
  const [addingCategory, setAddingCategory] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [catNotice, setCatNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [aiProviderOverride, setAiProviderOverride] = useState<AiProvider | null>(null);
  const rawProvider = aiProviderOverride ?? settings?.aiProvider ?? "gemini";
  const activeProvider: AiProvider =
    rawProvider === "openai" || rawProvider === "self_hosted" ? rawProvider : "gemini";

  const [geminiModelOverride, setGeminiModelOverride] = useState<string | null>(null);
  const [openaiModelOverride, setOpenaiModelOverride] = useState<string | null>(null);
  const [selfHostedModelOverride, setSelfHostedModelOverride] = useState<string | null>(null);
  const [selfHostedBaseUrlOverride, setSelfHostedBaseUrlOverride] = useState<string | null>(null);
  const [customModelModeByProvider, setCustomModelModeByProvider] = useState<
    Record<AiProvider, boolean>
  >({
    gemini: false,
    openai: false,
    self_hosted: false,
  });

  const geminiModel = geminiModelOverride ?? settings?.geminiModel ?? "gemini-2.5-flash";
  const openaiModel = openaiModelOverride ?? settings?.openaiModel ?? "gpt-4o-mini";
  const selfHostedModel = selfHostedModelOverride ?? settings?.selfHostedModel ?? "";
  const selfHostedBaseUrl = selfHostedBaseUrlOverride ?? settings?.selfHostedBaseUrl ?? "";
  const activeModel =
    activeProvider === "gemini"
      ? geminiModel
      : activeProvider === "openai"
        ? openaiModel
        : selfHostedModel;

  const [geminiKey, setGeminiKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [selfHostedKey, setSelfHostedKey] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [modelsByProvider, setModelsByProvider] = useState<Record<AiProvider, AiModelOption[]>>({
    gemini: [],
    openai: [],
    self_hosted: [],
  });
  const [modelsSource, setModelsSource] = useState<
    Record<AiProvider, "provider" | "fallback" | null>
  >({
    gemini: null,
    openai: null,
    self_hosted: null,
  });
  const [modelsNotice, setModelsNotice] = useState<Record<AiProvider, string | null>>({
    gemini: null,
    openai: null,
    self_hosted: null,
  });
  const [loadingModels, setLoadingModels] = useState(false);

  const [usageByProvider, setUsageByProvider] = useState<
    Record<AiProvider, AiUsageSummary | null>
  >({
    gemini: null,
    openai: null,
    self_hosted: null,
  });
  const [loadingUsage, setLoadingUsage] = useState(false);

  const geminiKeyRef = useRef("");
  const openaiKeyRef = useRef("");
  const selfHostedKeyRef = useRef("");
  const selfHostedBaseUrlRef = useRef(selfHostedBaseUrl);
  geminiKeyRef.current = geminiKey;
  openaiKeyRef.current = openaiKey;
  selfHostedKeyRef.current = selfHostedKey;
  selfHostedBaseUrlRef.current = selfHostedBaseUrl;

  const getKeyAndBaseForProvider = useCallback(
    (provider: AiProvider, overrideKey?: string, overrideBaseUrl?: string) => {
      const keyToSend =
        overrideKey !== undefined
          ? overrideKey
          : provider === "gemini"
            ? geminiKeyRef.current.trim()
            : provider === "openai"
              ? openaiKeyRef.current.trim()
              : selfHostedKeyRef.current.trim();
      const baseUrlToSend =
        provider === "self_hosted"
          ? (overrideBaseUrl !== undefined ? overrideBaseUrl : selfHostedBaseUrlRef.current).trim()
          : undefined;
      return {
        apiKey: keyToSend || undefined,
        baseUrl: baseUrlToSend || undefined,
      };
    },
    []
  );

  const loadProviderModels = useCallback(
    async (provider: AiProvider, overrideKey?: string, overrideBaseUrl?: string) => {
      setLoadingModels(true);
      try {
        const { apiKey, baseUrl } = getKeyAndBaseForProvider(
          provider,
          overrideKey,
          overrideBaseUrl
        );
        const res = await api.listAiModels({ provider, apiKey, baseUrl });
        setModelsByProvider((prev) => ({ ...prev, [provider]: res.models }));
        setModelsSource((prev) => ({ ...prev, [provider]: res.source }));
        setModelsNotice((prev) => ({ ...prev, [provider]: res.warning }));
      } catch (err) {
        setModelsNotice((prev) => ({
          ...prev,
          [provider]: err instanceof Error ? err.message : "Failed to load models from provider",
        }));
      } finally {
        setLoadingModels(false);
      }
    },
    [getKeyAndBaseForProvider]
  );

  const loadProviderUsage = useCallback(
    async (provider: AiProvider, overrideKey?: string, overrideBaseUrl?: string) => {
      setLoadingUsage(true);
      try {
        const { apiKey, baseUrl } = getKeyAndBaseForProvider(
          provider,
          overrideKey,
          overrideBaseUrl
        );
        const res = await api.getAiUsage({ provider, apiKey, baseUrl });
        setUsageByProvider((prev) => ({ ...prev, [provider]: res }));
      } catch {
        // Keep previous usage snapshot if probe fails
      } finally {
        setLoadingUsage(false);
      }
    },
    [getKeyAndBaseForProvider]
  );

  useEffect(() => {
    if (!isAdmin) return;
    void loadProviderModels(activeProvider);
    void loadProviderUsage(activeProvider);
  }, [
    isAdmin,
    activeProvider,
    settings?.hasGeminiKey,
    settings?.hasOpenaiKey,
    settings?.hasSelfHostedKey,
    settings?.selfHostedBaseUrl,
    loadProviderModels,
    loadProviderUsage,
  ]);

  const activeUsage = usageByProvider[activeProvider];

  const activeModelOptions = useMemo(() => {
    const list = modelsByProvider[activeProvider];
    if (!activeModel || list.some((m) => m.id === activeModel)) {
      return list;
    }
    return [
      {
        id: activeModel,
        label: `${activeModel} (current)`,
        tier: activeProvider === "self_hosted" ? ("local" as const) : ("unknown" as const),
      },
      ...list,
    ];
  }, [modelsByProvider, activeProvider, activeModel]);

  const groupedModelOptions = useMemo(() => {
    const free = activeModelOptions.filter((m) => m.tier === "free");
    const paid = activeModelOptions.filter((m) => m.tier === "paid");
    const local = activeModelOptions.filter((m) => m.tier === "local");
    const other = activeModelOptions.filter(
      (m) => m.tier !== "free" && m.tier !== "paid" && m.tier !== "local"
    );
    return { free, paid, local, other };
  }, [activeModelOptions]);

  const selectedModelTier: AiModelTier | undefined = useMemo(() => {
    const found = activeModelOptions.find((m) => m.id === activeModel);
    if (found?.tier) return found.tier;
    if (activeProvider === "self_hosted" && activeModel.trim()) return "local";
    return undefined;
  }, [activeModelOptions, activeModel, activeProvider]);

  const isCustomModelInputVisible =
    customModelModeByProvider[activeProvider] ||
    (activeProvider === "self_hosted" && activeModelOptions.length === 0);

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

  function setActiveModel(nextVal: string) {
    if (activeProvider === "gemini") {
      setGeminiModelOverride(nextVal);
    } else if (activeProvider === "openai") {
      setOpenaiModelOverride(nextVal);
    } else {
      setSelfHostedModelOverride(nextVal);
    }
  }

  async function handleSaveAi(e: React.FormEvent) {
    e.preventDefault();
    const enteredGeminiKey = geminiKey.trim();
    const enteredOpenaiKey = openaiKey.trim();
    const enteredSelfHostedKey = selfHostedKey.trim();
    const payload: Record<string, string> = {
      aiProvider: activeProvider,
      geminiModel: geminiModel.trim() || "gemini-2.5-flash",
      openaiModel: openaiModel.trim() || "gpt-4o-mini",
      selfHostedBaseUrl: selfHostedBaseUrl.trim(),
      selfHostedModel: selfHostedModel.trim(),
    };
    if (enteredGeminiKey) payload.geminiApiKey = enteredGeminiKey;
    if (enteredOpenaiKey) payload.openaiApiKey = enteredOpenaiKey;
    if (enteredSelfHostedKey) payload.selfHostedApiKey = enteredSelfHostedKey;
    await api.saveSettings(payload);
    setGeminiKey("");
    setOpenaiKey("");
    setSelfHostedKey("");
    setCustomModelModeByProvider((prev) => ({ ...prev, [activeProvider]: false }));
    setSavedNotice("AI settings saved.");
    onChanged();
    if (
      enteredGeminiKey ||
      enteredOpenaiKey ||
      enteredSelfHostedKey ||
      (activeProvider === "self_hosted" && payload.selfHostedBaseUrl)
    ) {
      const nextKey =
        activeProvider === "gemini"
          ? enteredGeminiKey || undefined
          : activeProvider === "openai"
            ? enteredOpenaiKey || undefined
            : enteredSelfHostedKey || undefined;
      const nextBase = activeProvider === "self_hosted" ? payload.selfHostedBaseUrl : undefined;
      void loadProviderModels(activeProvider, nextKey, nextBase);
      void loadProviderUsage(activeProvider, nextKey, nextBase);
    }
  }

  return (
    <div className="space-y-6">
      {/* Appearance */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-2.5">
          <Palette className="h-4 w-4 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Appearance
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Choose how Budget RON looks on this device — light, dark, or synced with your system theme.
            </p>
          </div>
        </div>
        <ThemeSelector theme={theme} onChange={onThemeChange} showLabels />
      </div>

      <AccountSecuritySection
        user={user}
        activeBudget={activeBudget}
        onUserUpdated={onUserUpdated}
        onBudgetsChanged={onBudgetsChanged}
        onSignedOut={onSignedOut}
      />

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
                {isViewer
                  ? "View-only access: category limits cannot be modified."
                  : "Create categories and set monthly spending limits in RON."}
              </p>
            </div>
          </div>

          <span className="inline-flex items-center rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 tabular-nums">
            Total budget: {formatRon(totalMonthlyBudget)}
          </span>
        </div>

        {/* Collapsible Add New Category Panel */}
        {!isViewer && (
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
        )}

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
                  <CategoryRow key={cat.id} cat={cat} readOnly={isViewer} onChanged={onChanged} />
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
                  <CategoryRow key={cat.id} cat={cat} readOnly={isViewer} onChanged={onChanged} />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* AI Settings */}
      {!isAdmin ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              AI Configuration (Receipts &amp; Loans)
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Status:{" "}
            <strong
              className={
                settings?.aiConfigured
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-amber-600 dark:text-amber-400"
              }
            >
              {settings?.aiConfigured ? "Configured" : "Not configured (manual fallback active)"}
            </strong>
          </p>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-3 text-xs text-slate-600 dark:text-slate-300">
            AI provider settings and API keys are managed by an administrator.
            {settings?.aiConfigured && (
              <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                Active provider:{" "}
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {settings.aiProvider}
                </span>
              </div>
            )}
          </div>
        </div>
      ) : (
      <form
        onSubmit={handleSaveAi}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-3"
      >
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            AI Configuration (Receipts &amp; Loans)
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
              value={activeProvider}
              onChange={(e) => setAiProviderOverride(e.target.value as AiProvider)}
              className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            >
              <option value="gemini">Google Gemini</option>
              <option value="openai">OpenAI</option>
              <option value="self_hosted">
                Self-Hosted (Ollama / LM Studio / OpenAI-compatible)
              </option>
            </select>
          </label>

          {activeProvider === "gemini" && (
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
          )}

          {activeProvider === "openai" && (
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
          )}

          {activeProvider === "self_hosted" && (
            <>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="settings-self-hosted-url"
                    className="text-slate-600 dark:text-slate-400"
                  >
                    Server Base URL
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const url = "http://localhost:11434/v1";
                        setSelfHostedBaseUrlOverride(url);
                        void loadProviderModels("self_hosted", undefined, url);
                        void loadProviderUsage("self_hosted", undefined, url);
                      }}
                      className="rounded border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Ollama
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const url = "http://localhost:1234/v1";
                        setSelfHostedBaseUrlOverride(url);
                        void loadProviderModels("self_hosted", undefined, url);
                        void loadProviderUsage("self_hosted", undefined, url);
                      }}
                      className="rounded border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      LM Studio
                    </button>
                  </div>
                </div>
                <input
                  id="settings-self-hosted-url"
                  type="url"
                  placeholder="http://localhost:11434/v1"
                  value={selfHostedBaseUrl}
                  onChange={(e) => setSelfHostedBaseUrlOverride(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono text-xs"
                />
              </div>

              <label className="block">
                <span className="text-slate-600 dark:text-slate-400">
                  API Key / Bearer Token (Optional){" "}
                  {settings?.hasSelfHostedKey ? "(saved)" : ""}
                </span>
                <input
                  type="password"
                  placeholder="Leave blank if your local server does not require auth"
                  value={selfHostedKey}
                  onChange={(e) => setSelfHostedKey(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
                />
              </label>
            </>
          )}

          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="settings-ai-model"
                  className="text-slate-600 dark:text-slate-400"
                >
                  Model (
                  {activeProvider === "gemini"
                    ? "Gemini"
                    : activeProvider === "openai"
                      ? "OpenAI"
                      : "Self-Hosted"}
                  )
                </label>
                {selectedModelTier === "free" && (
                  <span className="rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                    Free tier
                  </span>
                )}
                {selectedModelTier === "paid" && (
                  <span className="rounded-full bg-amber-100 dark:bg-amber-950/70 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                    Paid
                  </span>
                )}
                {selectedModelTier === "local" && (
                  <span className="rounded-full bg-emerald-100 dark:bg-emerald-950/70 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                    Free · Local
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void loadProviderModels(activeProvider)}
                disabled={loadingModels}
                title="Query provider for available models"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${loadingModels ? "animate-spin" : ""}`} />
                {loadingModels ? "Loading..." : "Refresh models"}
              </button>
            </div>
            <select
              id="settings-ai-model"
              value={isCustomModelInputVisible ? "__custom__" : activeModel}
              onChange={(e) => {
                const val = e.target.value;
                if (val === "__custom__") {
                  setCustomModelModeByProvider((prev) => ({ ...prev, [activeProvider]: true }));
                  return;
                }
                setCustomModelModeByProvider((prev) => ({ ...prev, [activeProvider]: false }));
                setActiveModel(val);
              }}
              className="mt-1 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            >
              {groupedModelOptions.free.length > 0 && (
                <optgroup label="Free Tier (rate-limited)">
                  {groupedModelOptions.free.map((m) => (
                    <option key={m.id} value={m.id} title={m.description}>
                      {m.label}
                      {formatTierSuffix(m.tier)}
                    </option>
                  ))}
                </optgroup>
              )}
              {groupedModelOptions.paid.length > 0 && (
                <optgroup label="Paid Tier (billing required)">
                  {groupedModelOptions.paid.map((m) => (
                    <option key={m.id} value={m.id} title={m.description}>
                      {m.label}
                      {formatTierSuffix(m.tier)}
                    </option>
                  ))}
                </optgroup>
              )}
              {groupedModelOptions.local.length > 0 && (
                <optgroup label="Free · Local Server">
                  {groupedModelOptions.local.map((m) => (
                    <option key={m.id} value={m.id} title={m.description}>
                      {m.label}
                      {formatTierSuffix(m.tier)}
                    </option>
                  ))}
                </optgroup>
              )}
              {groupedModelOptions.other.length > 0 &&
                (groupedModelOptions.free.length > 0 ||
                groupedModelOptions.paid.length > 0 ||
                groupedModelOptions.local.length > 0 ? (
                  <optgroup label="Other">
                    {groupedModelOptions.other.map((m) => (
                      <option key={m.id} value={m.id} title={m.description}>
                        {m.label}
                        {formatTierSuffix(m.tier)}
                      </option>
                    ))}
                  </optgroup>
                ) : (
                  groupedModelOptions.other.map((m) => (
                    <option key={m.id} value={m.id} title={m.description}>
                      {m.label}
                      {formatTierSuffix(m.tier)}
                    </option>
                  ))
                ))}
              <option value="__custom__">Custom model ID...</option>
            </select>

            {isCustomModelInputVisible && (
              <input
                type="text"
                placeholder={
                  activeProvider === "gemini"
                    ? "Enter Gemini model ID (e.g. gemini-2.5-pro)"
                    : activeProvider === "openai"
                      ? "Enter OpenAI model ID (e.g. gpt-4.1)"
                      : "Enter model ID (e.g. qwen2.5:14b, llama3.2-vision)"
                }
                value={activeModel}
                onChange={(e) => setActiveModel(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono text-xs"
              />
            )}

            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {modelsSource[activeProvider] === "provider"
                ? `Loaded ${modelsByProvider[activeProvider].length} models from ${
                    activeProvider === "gemini"
                      ? "Google Gemini"
                      : activeProvider === "openai"
                        ? "OpenAI"
                        : "your self-hosted server"
                  }.`
                : modelsNotice[activeProvider] ||
                  "Select a model or refresh to load models from your provider."}
              {activeProvider !== "self_hosted" &&
                " Free-tier indicators reflect standard provider tiers and are subject to rate limits & region."}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                <Activity className="h-3.5 w-3.5 text-indigo-500" />
                <span>Usage &amp; Limits</span>
              </div>
              <button
                type="button"
                onClick={() => void loadProviderUsage(activeProvider)}
                disabled={loadingUsage}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${loadingUsage ? "animate-spin" : ""}`} />
                {loadingUsage ? "Checking..." : "Refresh"}
              </button>
            </div>

            {activeUsage ? (
              <>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-white dark:bg-slate-900/70 px-2.5 py-1.5">
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">Today</div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      {activeUsage.local.todayRequests} req
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatCompactTokens(activeUsage.local.todayTokens)} tok
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-white dark:bg-slate-900/70 px-2.5 py-1.5">
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      Last 30 days
                    </div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      {activeUsage.local.last30DaysRequests} req
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatCompactTokens(activeUsage.local.last30DaysTokens)} tok
                    </div>
                  </div>
                  <div
                    title={`Input: ${activeUsage.local.totalPromptTokens.toLocaleString()} tokens · Output: ${activeUsage.local.totalCompletionTokens.toLocaleString()} tokens`}
                    className="rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-white dark:bg-slate-900/70 px-2.5 py-1.5"
                  >
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">All time</div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                      {activeUsage.local.totalRequests} req
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatCompactTokens(activeUsage.local.totalTokens)} tok
                    </div>
                  </div>
                </div>

                {activeUsage.rateLimits && (
                  <div className="rounded-lg border border-indigo-200/70 dark:border-indigo-900/60 bg-indigo-50/60 dark:bg-indigo-950/30 px-2.5 py-1.5 text-[11px] text-indigo-800 dark:text-indigo-200">
                    <span className="font-medium">Latest rate limits: </span>
                    {activeUsage.rateLimits.remainingRequests && (
                      <span>
                        {activeUsage.rateLimits.remainingRequests}
                        {activeUsage.rateLimits.limitRequests
                          ? `/${activeUsage.rateLimits.limitRequests}`
                          : ""}{" "}
                        req remaining
                      </span>
                    )}
                    {activeUsage.rateLimits.remainingRequests &&
                      activeUsage.rateLimits.remainingTokens && <span> · </span>}
                    {activeUsage.rateLimits.remainingTokens && (
                      <span>
                        {activeUsage.rateLimits.remainingTokens}
                        {activeUsage.rateLimits.limitTokens
                          ? `/${activeUsage.rateLimits.limitTokens}`
                          : ""}{" "}
                        tokens remaining
                      </span>
                    )}
                  </div>
                )}

                {activeUsage.providerUsage.available && activeUsage.providerUsage.summary && (
                  <div className="rounded-lg border border-emerald-200/70 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/30 px-2.5 py-1.5 text-[11px] text-emerald-800 dark:text-emerald-200 space-y-1">
                    <div className="font-medium">{activeUsage.providerUsage.summary}</div>
                    {activeUsage.providerUsage.loadedModels &&
                      activeUsage.providerUsage.loadedModels.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {activeUsage.providerUsage.loadedModels.map((lm) => (
                            <span
                              key={lm.name}
                              className="rounded bg-white/80 dark:bg-slate-900/70 px-1.5 py-0.5 font-mono text-[10px] border border-emerald-200 dark:border-emerald-800"
                            >
                              {lm.name}
                              {lm.sizeVramBytes > 0
                                ? ` (${formatGb(lm.sizeVramBytes)} VRAM)`
                                : lm.sizeBytes > 0
                                  ? ` (${formatGb(lm.sizeBytes)})`
                                  : ""}
                            </span>
                          ))}
                        </div>
                      )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    {activeUsage.providerUsage.note ??
                      (activeUsage.local.lastModel
                        ? `Last used: ${activeUsage.local.lastModel}`
                        : "Tracked locally from AI requests in this app.")}
                  </span>
                  {activeUsage.providerUsage.dashboardUrl && (
                    <a
                      href={activeUsage.providerUsage.dashboardUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                    >
                      Usage dashboard
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              </>
            ) : (
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Loading usage metrics...
              </div>
            )}
          </div>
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
      )}
      </div>
    </div>
  );
}
