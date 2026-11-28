import { useState } from "react";
import { KeyRound, Plus, Save } from "lucide-react";
import { api } from "../api";
import type { Category, FxRate, SettingsStatus } from "../types";

export function BudgetsSettingsTab({
  categories,
  fxRates,
  settings,
  onChanged,
}: {
  categories: Category[];
  fxRates: FxRate[];
  settings: SettingsStatus | null;
  onChanged: () => void;
}) {
  const [newCatName, setNewCatName] = useState("");
  const [newCatType, setNewCatType] = useState<"expense" | "income">("expense");
  const [newCatColor, setNewCatColor] = useState("#0ea5e9");
  const [newCatLimit, setNewCatLimit] = useState("500");

  const [aiProviderOverride, setAiProviderOverride] = useState<string | null>(null);
  const aiProvider = aiProviderOverride ?? settings?.aiProvider ?? "gemini";
  const [geminiKey, setGeminiKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCatName.trim()) return;
    await api.createCategory({
      name: newCatName,
      type: newCatType,
      color: newCatColor,
      monthlyLimitRon: Number(newCatLimit) || 0,
    });
    setNewCatName("");
    onChanged();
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
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Categories & Monthly Limits */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-4">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Categories & Monthly Budget Limits (RON)
        </h3>

        <form onSubmit={handleAddCategory} className="grid grid-cols-12 gap-2 text-xs">
          <input
            type="text"
            placeholder="Category name"
            value={newCatName}
            onChange={(e) => setNewCatName(e.target.value)}
            className="col-span-5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2.5 py-2"
          />
          <select
            value={newCatType}
            onChange={(e) => setNewCatType(e.target.value as "expense" | "income")}
            className="col-span-3 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
          >
            <option value="expense">Expense</option>
            <option value="income">Income</option>
          </select>
          <input
            type="number"
            value={newCatLimit}
            onChange={(e) => setNewCatLimit(e.target.value)}
            placeholder="Limit RON"
            className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2 py-2"
          />
          <input
            type="color"
            value={newCatColor}
            onChange={(e) => setNewCatColor(e.target.value)}
            className="col-span-1 h-9 w-full rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5"
          />
          <button
            type="submit"
            className="col-span-1 flex items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
          </button>
        </form>

        <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
          {categories.map((cat) => (
            <div key={cat.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-3 w-3 rounded-full" style={{ backgroundColor: cat.color }} />
                <span className="font-medium text-slate-800 dark:text-slate-200">{cat.name}</span>
                <span className="text-[10px] uppercase text-slate-400 dark:text-slate-500">{cat.type}</span>
              </div>
              {cat.type === "expense" && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    defaultValue={cat.monthly_limit_ron}
                    onBlur={(e) => {
                      const val = Number(e.target.value) || 0;
                      if (val !== cat.monthly_limit_ron) {
                        api.updateCategory(cat.id, { monthlyLimitRon: val }).then(onChanged);
                      }
                    }}
                    className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1 text-right"
                  />
                  <span className="text-slate-400 dark:text-slate-500">RON</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* FX Rates & AI Settings */}
      <div className="space-y-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Reference Exchange Rates (1 Currency → RON)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Used for initial RON estimates and cross-currency bank matching suggestions.
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {fxRates
              .filter((r) => r.currency !== "RON")
              .map((rate) => (
                <label
                  key={rate.currency}
                  className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 px-3 py-2 text-xs"
                >
                  <span className="font-semibold text-slate-700 dark:text-slate-300">{rate.currency}</span>
                  <input
                    type="number"
                    step="0.0001"
                    defaultValue={rate.rate_to_ron}
                    onBlur={(e) => {
                      const val = Number(e.target.value);
                      if (val > 0 && val !== rate.rate_to_ron) {
                        api.updateFxRate(rate.currency, val).then(onChanged);
                      }
                    }}
                    className="w-20 bg-transparent text-right font-mono text-slate-900 dark:text-slate-100 focus:outline-none"
                  />
                </label>
              ))}
          </div>
        </div>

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
    </div>
  );
}
