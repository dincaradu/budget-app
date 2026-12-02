import { newId, type DbClient } from "../db";
import { resolveSelfHostedUrls, type AiProvider } from "./aiModels";

export interface RateLimitSnapshot {
  remainingRequests: string | null;
  limitRequests: string | null;
  remainingTokens: string | null;
  limitTokens: string | null;
}

export interface AiUsageSummary {
  provider: AiProvider;
  local: {
    todayRequests: number;
    todayTokens: number;
    last30DaysRequests: number;
    last30DaysTokens: number;
    totalRequests: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalTokens: number;
    errorCount30Days: number;
    lastRequestAt: string | null;
    lastModel: string | null;
  };
  rateLimits: (RateLimitSnapshot & { observedAt: string }) | null;
  providerUsage: {
    available: boolean;
    summary: string | null;
    loadedModels?: Array<{
      name: string;
      sizeBytes: number;
      sizeVramBytes: number;
    }>;
    note: string | null;
    dashboardUrl: string | null;
  };
}

async function getSetting(db: DbClient, key: string): Promise<string> {
  const row = await db.queryOne<{ value: string }>(
    "SELECT value FROM settings WHERE key = $1",
    [key]
  );
  return row?.value?.trim() ?? "";
}

/** Extracts standard OpenAI-compatible rate-limit headers when exposed by the provider. */
export function extractRateLimitHeaders(headers: Headers): RateLimitSnapshot {
  const getHeader = (name: string): string | null => {
    const val = headers.get(name)?.trim();
    return val ? val : null;
  };
  return {
    remainingRequests: getHeader("x-ratelimit-remaining-requests"),
    limitRequests: getHeader("x-ratelimit-limit-requests"),
    remainingTokens: getHeader("x-ratelimit-remaining-tokens"),
    limitTokens: getHeader("x-ratelimit-limit-tokens"),
  };
}

/** Records a single AI request's token usage and observed rate-limit headers without ever throwing. */
export async function recordAiUsage(
  db: DbClient,
  entry: {
    userId?: string | null;
    budgetId?: string | null;
    provider: AiProvider;
    model: string;
    feature:
      | "receipt"
      | "loan_schedule"
      | "wallet_assistant"
      | "loans_assistant"
      | "timeline_assistant"
      | "recurring_assistant";
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    status?: "success" | "error";
    errorMessage?: string;
    rateLimits?: RateLimitSnapshot;
    createdAt?: string;
  }
): Promise<void> {
  try {
    const promptTokens = Math.max(0, Math.floor(Number(entry.promptTokens) || 0));
    const completionTokens = Math.max(0, Math.floor(Number(entry.completionTokens) || 0));
    const totalTokens = Math.max(
      0,
      Math.floor(Number(entry.totalTokens) || promptTokens + completionTokens)
    );
    const createdAt = entry.createdAt ?? new Date().toISOString();
    await db.execute(
      `INSERT INTO ai_usage_logs (
        id, user_id, budget_id, provider, model, feature, prompt_tokens, completion_tokens, total_tokens,
        status, error_message,
        rate_limit_remaining_requests, rate_limit_limit_requests,
        rate_limit_remaining_tokens, rate_limit_limit_tokens,
        created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        newId("aiu"),
        entry.userId ?? null,
        entry.budgetId ?? null,
        entry.provider,
        entry.model,
        entry.feature,
        promptTokens,
        completionTokens,
        totalTokens,
        entry.status ?? "success",
        (entry.errorMessage ?? "").slice(0, 400),
        entry.rateLimits?.remainingRequests ?? null,
        entry.rateLimits?.limitRequests ?? null,
        entry.rateLimits?.remainingTokens ?? null,
        entry.rateLimits?.limitTokens ?? null,
        createdAt,
      ]
    );
  } catch {
    // Usage logging must never break primary AI parsing flows
  }
}

/**
 * Aggregates app-tracked token/request usage for the selected provider and queries
 * live provider usage/runtime details where the provider API supports it.
 */
export async function getAiUsageSummary(
  db: DbClient,
  params: {
    provider: AiProvider;
    apiKey?: string;
    baseUrl?: string;
    fetchFn?: typeof fetch;
  }
): Promise<AiUsageSummary> {
  const provider = params.provider;
  const fetchImpl = params.fetchFn ?? fetch;

  const now = new Date();
  const todayPrefix = now.toISOString().slice(0, 10);
  const thirtyDaysAgoIso = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const rows = await db.queryAll<{
    model: string;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    status: string;
    rate_limit_remaining_requests: string | null;
    rate_limit_limit_requests: string | null;
    rate_limit_remaining_tokens: string | null;
    rate_limit_limit_tokens: string | null;
    created_at: string;
  }>(
    `SELECT model, prompt_tokens, completion_tokens, total_tokens, status,
            rate_limit_remaining_requests, rate_limit_limit_requests,
            rate_limit_remaining_tokens, rate_limit_limit_tokens,
            created_at
     FROM ai_usage_logs
     WHERE provider = $1
     ORDER BY created_at DESC`,
    [provider]
  );

  let todayRequests = 0;
  let todayTokens = 0;
  let last30DaysRequests = 0;
  let last30DaysTokens = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalTokens = 0;
  let errorCount30Days = 0;
  let rateLimits: AiUsageSummary["rateLimits"] = null;

  for (const r of rows) {
    const promptT = Number(r.prompt_tokens) || 0;
    const compT = Number(r.completion_tokens) || 0;
    const totT = Number(r.total_tokens) || 0;
    totalPromptTokens += promptT;
    totalCompletionTokens += compT;
    totalTokens += totT;

    if (r.created_at.slice(0, 10) === todayPrefix) {
      todayRequests += 1;
      todayTokens += totT;
    }
    if (r.created_at >= thirtyDaysAgoIso) {
      last30DaysRequests += 1;
      last30DaysTokens += totT;
      if (r.status === "error") {
        errorCount30Days += 1;
      }
    }

    if (
      !rateLimits &&
      (r.rate_limit_remaining_requests !== null ||
        r.rate_limit_limit_requests !== null ||
        r.rate_limit_remaining_tokens !== null ||
        r.rate_limit_limit_tokens !== null)
    ) {
      rateLimits = {
        remainingRequests: r.rate_limit_remaining_requests,
        limitRequests: r.rate_limit_limit_requests,
        remainingTokens: r.rate_limit_remaining_tokens,
        limitTokens: r.rate_limit_limit_tokens,
        observedAt: r.created_at,
      };
    }
  }

  const local = {
    todayRequests,
    todayTokens,
    last30DaysRequests,
    last30DaysTokens,
    totalRequests: rows.length,
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens,
    errorCount30Days,
    lastRequestAt: rows[0]?.created_at ?? null,
    lastModel: rows[0]?.model ?? null,
  };

  let providerUsage: AiUsageSummary["providerUsage"];

  if (provider === "gemini") {
    providerUsage = {
      available: false,
      summary: null,
      note: "Google's Gemini API does not expose account-wide quota via API key. Totals above reflect usage from this app.",
      dashboardUrl: "https://aistudio.google.com/usage",
    };
  } else if (provider === "openai") {
    const apiKey =
      params.apiKey?.trim() ||
      (await getSetting(db, "openai_api_key")) ||
      process.env.OPENAI_API_KEY?.trim() ||
      "";
    const baseUrl =
      params.baseUrl?.trim() ||
      (await getSetting(db, "openai_base_url")) ||
      process.env.OPENAI_BASE_URL?.trim() ||
      "https://api.openai.com/v1";

    const isOfficial = /^https:\/\/api\.openai\.com\b/i.test(baseUrl);
    if (apiKey && isOfficial) {
      try {
        const startEpoch = Math.floor(
          (now.getTime() - 30 * 24 * 60 * 60 * 1000) / 1000
        );
        const res = await fetchImpl(
          `https://api.openai.com/v1/organization/costs?start_time=${startEpoch}&limit=31`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(3000),
          }
        );
        if (res.ok) {
          const data = (await res.json()) as {
            data?: Array<{
              results?: Array<{ amount?: { value?: number | string; currency?: string } }>;
            }>;
          };
          let totalUsd = 0;
          for (const bucket of data.data ?? []) {
            for (const item of bucket.results ?? []) {
              const val = Number(item.amount?.value);
              if (Number.isFinite(val)) totalUsd += val;
            }
          }
          providerUsage = {
            available: true,
            summary: `Last 30 days spend: $${totalUsd.toFixed(4)} USD`,
            note: null,
            dashboardUrl: "https://platform.openai.com/usage",
          };
        } else {
          providerUsage = {
            available: false,
            summary: null,
            note: "OpenAI billing requires an Admin API key; showing app usage and latest rate-limit headers.",
            dashboardUrl: "https://platform.openai.com/usage",
          };
        }
      } catch {
        providerUsage = {
          available: false,
          summary: null,
          note: "OpenAI billing requires an Admin API key; showing app usage and latest rate-limit headers.",
          dashboardUrl: "https://platform.openai.com/usage",
        };
      }
    } else {
      providerUsage = {
        available: false,
        summary: null,
        note: "OpenAI billing requires an Admin API key; showing app usage and latest rate-limit headers.",
        dashboardUrl: "https://platform.openai.com/usage",
      };
    }
  } else {
    // Self-hosted: probe Ollama /api/ps for currently loaded models & VRAM footprint
    const baseUrl =
      params.baseUrl?.trim() ||
      (await getSetting(db, "self_hosted_base_url")) ||
      process.env.SELF_HOSTED_BASE_URL?.trim() ||
      "";
    const apiKey =
      params.apiKey?.trim() ||
      (await getSetting(db, "self_hosted_api_key")) ||
      process.env.SELF_HOSTED_API_KEY?.trim() ||
      "";

    let loadedModels: Array<{ name: string; sizeBytes: number; sizeVramBytes: number }> | undefined;
    if (baseUrl) {
      try {
        const { ollamaTagsUrl } = resolveSelfHostedUrls(baseUrl);
        const psUrl = ollamaTagsUrl.replace(/\/api\/tags$/, "/api/ps");
        const headers: Record<string, string> = {};
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const res = await fetchImpl(psUrl, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(3000),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            models?: Array<{
              name?: string;
              model?: string;
              size?: number;
              size_vram?: number;
            }>;
          };
          if (Array.isArray(data.models)) {
            loadedModels = data.models
              .map((m) => ({
                name: String(m.name ?? m.model ?? "").trim(),
                sizeBytes: Number(m.size) || 0,
                sizeVramBytes: Number(m.size_vram) || 0,
              }))
              .filter((m) => m.name.length > 0);
          }
        }
      } catch {
        // Non-Ollama or offline server; fall back cleanly below
      }
    }

    if (loadedModels !== undefined) {
      providerUsage = {
        available: true,
        summary: `${loadedModels.length} model${loadedModels.length === 1 ? "" : "s"} loaded in memory`,
        loadedModels,
        note: null,
        dashboardUrl: null,
      };
    } else {
      providerUsage = {
        available: false,
        summary: null,
        note: "Showing requests and tokens tracked by this app for your self-hosted server.",
        dashboardUrl: null,
      };
    }
  }

  return {
    provider,
    local,
    rateLimits,
    providerUsage,
  };
}
