import type { DbClient } from "../db";

export type AiProvider = "gemini" | "openai" | "self_hosted";
export type AiModelTier = "free" | "paid" | "local" | "unknown";

export interface AiModelOption {
  id: string;
  label: string;
  tier: AiModelTier;
  description?: string;
}

/**
 * Classifies whether a model belongs to a provider's free tier, requires paid billing,
 * or runs locally on a self-hosted server.
 */
export function classifyModelTier(
  provider: AiProvider,
  modelId: string,
  baseUrl?: string
): AiModelTier {
  if (provider === "self_hosted") return "local";

  if (provider === "openai") {
    if (!baseUrl || /^https:\/\/api\.openai\.com\b/i.test(baseUrl.trim())) {
      return "paid";
    }
    return "unknown";
  }

  const id = modelId.trim().toLowerCase();
  if (!id) return "unknown";

  if (id.startsWith("gemma-")) {
    return "free";
  }

  const isPaidSpecialized =
    id.includes("image") ||
    id.includes("tts") ||
    id.includes("computer-use") ||
    id.includes("audio") ||
    id.includes("live") ||
    id.includes("robotics") ||
    id.includes("deep-research") ||
    id.includes("imagen") ||
    id.includes("veo");

  if (isPaidSpecialized || /^gemini-.*pro\b/.test(id)) {
    return "paid";
  }

  if (/^gemini-.*flash/.test(id)) {
    return "free";
  }

  return "unknown";
}

export interface AiModelsResponse {
  provider: AiProvider;
  source: "provider" | "fallback";
  models: AiModelOption[];
  warning: string | null;
}

/**
 * Resolves OpenAI-compatible chat/models endpoints and Ollama native `/api/tags`
 * from a user-supplied self-hosted base URL (e.g. `http://localhost:11434` or `http://localhost:11434/v1`).
 */
export function resolveSelfHostedUrls(rawBaseUrl: string): {
  chatCompletionsUrl: string;
  modelsUrls: string[];
  ollamaTagsUrl: string;
} {
  let base = rawBaseUrl.trim().replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) {
    base = base.slice(0, -"/chat/completions".length);
  }
  let origin = base;
  let pathname = "";
  try {
    const parsed = new URL(base);
    origin = parsed.origin;
    pathname = parsed.pathname.replace(/\/+$/, "");
  } catch {
    // Keep string fallback if URL is relative/malformed
  }

  const hasApiPath = Boolean(pathname && pathname !== "/");
  if (hasApiPath) {
    return {
      chatCompletionsUrl: `${base}/chat/completions`,
      modelsUrls: [`${base}/models`],
      ollamaTagsUrl: `${origin}/api/tags`,
    };
  }

  return {
    chatCompletionsUrl: `${base}/v1/chat/completions`,
    modelsUrls: [`${base}/v1/models`, `${base}/models`],
    ollamaTagsUrl: `${origin}/api/tags`,
  };
}

export const DEFAULT_GEMINI_MODELS: AiModelOption[] = [
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (gemini-2.5-flash)", tier: "free" },
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (gemini-2.5-pro)", tier: "paid" },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite (gemini-2.5-flash-lite)", tier: "free" },
  { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash (gemini-2.0-flash)", tier: "free" },
];

export const DEFAULT_OPENAI_MODELS: AiModelOption[] = [
  { id: "gpt-4o-mini", label: "GPT-4o mini (gpt-4o-mini)", tier: "paid" },
  { id: "gpt-4o", label: "GPT-4o (gpt-4o)", tier: "paid" },
  { id: "gpt-4.1-mini", label: "GPT-4.1 mini (gpt-4.1-mini)", tier: "paid" },
  { id: "gpt-4.1", label: "GPT-4.1 (gpt-4.1)", tier: "paid" },
];

async function getSetting(db: DbClient, key: string): Promise<string> {
  const row = await db.queryOne<{ value: string }>(
    "SELECT value FROM settings WHERE key = $1",
    [key]
  );
  return row?.value?.trim() ?? "";
}

function isNonChatOpenAiModel(id: string): boolean {
  const lower = id.toLowerCase();
  return (
    lower.includes("embedding") ||
    lower.includes("whisper") ||
    lower.includes("tts") ||
    lower.includes("dall-e") ||
    lower.includes("moderation") ||
    lower.includes("babbage") ||
    lower.includes("davinci") ||
    lower.includes("transcribe") ||
    lower.includes("realtime") ||
    lower.includes("audio") ||
    lower.includes("sora") ||
    lower.includes("image") ||
    lower.includes("search")
  );
}

function sortGeminiModels(models: AiModelOption[]): AiModelOption[] {
  const score = (id: string): number => {
    const lower = id.toLowerCase();
    let s = 0;
    if (lower.startsWith("gemini-")) s += 1000;
    const verMatch = lower.match(/gemini-(\d+(?:\.\d+)?)/);
    if (verMatch) s += Number(verMatch[1]) * 100;
    if (lower.includes("flash") && !lower.includes("lite")) s += 20;
    if (lower.includes("pro")) s += 15;
    if (lower.includes("lite")) s += 10;
    if (lower.includes("exp") || lower.includes("preview")) s -= 5;
    return s;
  };

  return [...models].sort((a, b) => {
    const diff = score(b.id) - score(a.id);
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Interrogates the selected AI provider (Google Gemini, OpenAI/compatible, or Self-Hosted)
 * for available models, falling back cleanly to curated defaults if unconfigured or unreachable.
 */
export async function fetchProviderModels(
  db: DbClient,
  params: {
    provider: AiProvider;
    apiKey?: string;
    baseUrl?: string;
    fetchFn?: typeof fetch;
  }
): Promise<AiModelsResponse> {
  const fetchImpl = params.fetchFn ?? fetch;
  const provider = params.provider;
  const defaults =
    provider === "gemini"
      ? DEFAULT_GEMINI_MODELS
      : provider === "openai"
        ? DEFAULT_OPENAI_MODELS
        : [];

  if (provider === "gemini") {
    const apiKey =
      params.apiKey?.trim() ||
      (await getSetting(db, "gemini_api_key")) ||
      process.env.GEMINI_API_KEY?.trim() ||
      "";

    if (!apiKey) {
      return {
        provider,
        source: "fallback",
        models: defaults,
        warning: "Enter or save an API key to load available models from the provider.",
      };
    }

    try {
      const seen = new Map<string, AiModelOption>();
      let pageToken: string | undefined;
      for (let page = 0; page < 3; page++) {
        const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
        url.searchParams.set("key", apiKey);
        url.searchParams.set("pageSize", "200");
        if (pageToken) url.searchParams.set("pageToken", pageToken);

        const res = await fetchImpl(url.toString(), { method: "GET" });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Gemini API returned ${res.status}: ${errText.slice(0, 160)}`);
        }

        const data = (await res.json()) as {
          models?: Array<{
            name?: string;
            displayName?: string;
            description?: string;
            supportedGenerationMethods?: string[];
          }>;
          nextPageToken?: string;
        };

        for (const item of data.models ?? []) {
          const methods = item.supportedGenerationMethods ?? [];
          if (!methods.includes("generateContent")) continue;
          const id = String(item.name ?? "").replace(/^models\//, "").trim();
          if (!id || seen.has(id)) continue;
          const display = String(item.displayName ?? "").trim();
          const label = display && display.toLowerCase() !== id.toLowerCase()
            ? `${display} (${id})`
            : id;
          seen.set(id, {
            id,
            label,
            tier: classifyModelTier("gemini", id),
            description: item.description?.trim() || undefined,
          });
        }

        if (!data.nextPageToken) break;
        pageToken = data.nextPageToken;
      }

      const list = sortGeminiModels(Array.from(seen.values()));
      if (list.length === 0) {
        return {
          provider,
          source: "fallback",
          models: defaults,
          warning: "Provider returned no generateContent models; showing defaults.",
        };
      }

      return {
        provider,
        source: "provider",
        models: list,
        warning: null,
      };
    } catch (err) {
      return {
        provider,
        source: "fallback",
        models: defaults,
        warning: `Could not fetch models from Gemini (${err instanceof Error ? err.message : "request failed"}); showing defaults.`,
      };
    }
  }

  if (provider === "self_hosted") {
    const baseUrl =
      params.baseUrl?.trim() ||
      (await getSetting(db, "self_hosted_base_url")) ||
      process.env.SELF_HOSTED_BASE_URL?.trim() ||
      "";

    if (!baseUrl) {
      return {
        provider,
        source: "fallback",
        models: [],
        warning: "Enter your self-hosted server URL (e.g. http://localhost:11434/v1) to load models.",
      };
    }

    const apiKey =
      params.apiKey?.trim() ||
      (await getSetting(db, "self_hosted_api_key")) ||
      process.env.SELF_HOSTED_API_KEY?.trim() ||
      "";

    const headers: Record<string, string> = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const { modelsUrls, ollamaTagsUrl } = resolveSelfHostedUrls(baseUrl);
    let lastError = "";

    // 1. Try OpenAI-compatible /models endpoints
    for (const modelsUrl of modelsUrls) {
      try {
        const res = await fetchImpl(modelsUrl, { method: "GET", headers });
        if (!res.ok) {
          const errText = await res.text();
          lastError = `HTTP ${res.status}: ${errText.slice(0, 120)}`;
          continue;
        }
        const data = (await res.json()) as {
          data?: Array<{ id?: string }>;
          models?: Array<{ id?: string; name?: string }>;
        };
        const seen = new Map<string, AiModelOption>();
        for (const item of data.data ?? []) {
          const id = String(item.id ?? "").trim();
          if (id && !seen.has(id)) seen.set(id, { id, label: id, tier: "local" });
        }
        for (const item of data.models ?? []) {
          const id = String(item.id ?? item.name ?? "").trim();
          if (id && !seen.has(id)) seen.set(id, { id, label: id, tier: "local" });
        }
        const list = Array.from(seen.values()).sort((a, b) => a.id.localeCompare(b.id));
        if (list.length > 0) {
          return { provider, source: "provider", models: list, warning: null };
        }
        lastError = "Server returned 0 models";
      } catch (err) {
        lastError = err instanceof Error ? err.message : "request failed";
      }
    }

    // 2. Fallback to Ollama native /api/tags
    try {
      const res = await fetchImpl(ollamaTagsUrl, { method: "GET", headers });
      if (res.ok) {
        const data = (await res.json()) as {
          models?: Array<{ name?: string; model?: string }>;
        };
        const seen = new Map<string, AiModelOption>();
        for (const item of data.models ?? []) {
          const id = String(item.name ?? item.model ?? "").trim();
          if (id && !seen.has(id)) seen.set(id, { id, label: id, tier: "local" });
        }
        const list = Array.from(seen.values()).sort((a, b) => a.id.localeCompare(b.id));
        if (list.length > 0) {
          return { provider, source: "provider", models: list, warning: null };
        }
        lastError = "Server returned 0 models";
      } else {
        const errText = await res.text();
        lastError = `HTTP ${res.status}: ${errText.slice(0, 120)}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : "request failed";
    }

    return {
      provider,
      source: "fallback",
      models: [],
      warning: `Could not reach self-hosted server (${lastError || "connection failed"}). Start the server and click Refresh, or enter a custom model ID.`,
    };
  }

  // OpenAI / OpenAI-compatible
  const apiKey =
    params.apiKey?.trim() ||
    (await getSetting(db, "openai_api_key")) ||
    process.env.OPENAI_API_KEY?.trim() ||
    "";

  if (!apiKey) {
    return {
      provider,
      source: "fallback",
      models: defaults,
      warning: "Enter or save an API key to load available models from the provider.",
    };
  }

  const baseUrl =
    params.baseUrl?.trim() ||
    (await getSetting(db, "openai_base_url")) ||
    process.env.OPENAI_BASE_URL?.trim() ||
    "https://api.openai.com/v1";

  try {
    const cleanedBase = baseUrl.replace(/\/$/, "");
    const res = await fetchImpl(`${cleanedBase}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenAI API returned ${res.status}: ${errText.slice(0, 160)}`);
    }

    const data = (await res.json()) as {
      data?: Array<{ id?: string; owned_by?: string }>;
    };
    const isOfficialOpenAi = /^https:\/\/api\.openai\.com\b/i.test(cleanedBase);
    const seen = new Map<string, AiModelOption>();

    for (const item of data.data ?? []) {
      const id = String(item.id ?? "").trim();
      if (!id || seen.has(id)) continue;
      if (isOfficialOpenAi && isNonChatOpenAiModel(id)) continue;
      seen.set(id, {
        id,
        label: id,
        tier: classifyModelTier("openai", id, cleanedBase),
      });
    }

    const list = Array.from(seen.values()).sort((a, b) => a.id.localeCompare(b.id));
    if (list.length === 0) {
      return {
        provider,
        source: "fallback",
        models: defaults,
        warning: "Provider returned no compatible models; showing defaults.",
      };
    }

    return {
      provider,
      source: "provider",
      models: list,
      warning: null,
    };
  } catch (err) {
    return {
      provider,
      source: "fallback",
      models: defaults,
      warning: `Could not fetch models from OpenAI (${err instanceof Error ? err.message : "request failed"}); showing defaults.`,
    };
  }
}
