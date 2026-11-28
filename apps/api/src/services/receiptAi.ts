import type { DbClient } from "../db";

export interface ParsedReceiptItem {
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  categoryTag: string;
}

export interface ParsedReceiptResult {
  merchant: string;
  receiptDate: string;
  currency: string;
  subtotal: number | null;
  tax: number | null;
  total: number;
  suggestedCategory: string;
  items: ParsedReceiptItem[];
  aiProvider: "gemini" | "openai" | "manual";
  aiConfigured: boolean;
  warning?: string;
  rawJson?: string;
}

const RECEIPT_PROMPT = `You are a receipt OCR and structured extraction assistant.
Extract the receipt details and every line item into valid JSON only (no markdown fences, no commentary).
Schema:
{
  "merchant": "string",
  "receiptDate": "YYYY-MM-DD",
  "currency": "3-letter ISO currency code, default RON if Romanian receipt or unclear",
  "subtotal": number or null,
  "tax": number or null,
  "total": number,
  "suggestedCategory": "one of: Groceries, Dining & Coffee, Housing & Utilities, Transport, Shopping, Health & Pharmacy, Subscriptions, Travel, Other",
  "items": [
    {
      "name": "string",
      "quantity": number,
      "unitPrice": number,
      "totalPrice": number,
      "categoryTag": "short tag like Produce, Dairy, Coffee, Household, etc."
    }
  ]
}`;

async function getSetting(db: DbClient, key: string): Promise<string> {
  const row = await db.queryOne<{ value: string }>(
    "SELECT value FROM settings WHERE key = $1",
    [key]
  );
  return row?.value?.trim() ?? "";
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return match ? match[1].trim() : trimmed;
}

function normalizeParsedPayload(
  raw: Record<string, unknown>,
  provider: "gemini" | "openai",
  rawJson: string
): ParsedReceiptResult {
  const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
  const items: ParsedReceiptItem[] = itemsRaw
    .map((item) => {
      const rec = (item ?? {}) as Record<string, unknown>;
      const qty = Number(rec.quantity) || 1;
      const totalPrice = Number(rec.totalPrice ?? rec.total_price) || 0;
      const unitPrice = Number(rec.unitPrice ?? rec.unit_price) || (qty > 0 ? totalPrice / qty : totalPrice);
      return {
        name: String(rec.name ?? "Item").trim() || "Item",
        quantity: Math.max(0.01, qty),
        unitPrice: Math.round(unitPrice * 100) / 100,
        totalPrice: Math.round(totalPrice * 100) / 100,
        categoryTag: String(rec.categoryTag ?? rec.category_tag ?? "").trim(),
      };
    })
    .filter((i) => i.name.length > 0);

  const itemsSum = Math.round(items.reduce((acc, i) => acc + i.totalPrice, 0) * 100) / 100;
  const total = Number(raw.total) > 0 ? Math.round(Number(raw.total) * 100) / 100 : itemsSum;
  const today = new Date().toISOString().slice(0, 10);
  const dateStr = typeof raw.receiptDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.receiptDate)
    ? raw.receiptDate
    : today;

  return {
    merchant: String(raw.merchant ?? "").trim() || "Uploaded Receipt",
    receiptDate: dateStr,
    currency: String(raw.currency ?? "RON").trim().toUpperCase() || "RON",
    subtotal: raw.subtotal !== null && raw.subtotal !== undefined ? Number(raw.subtotal) || null : null,
    tax: raw.tax !== null && raw.tax !== undefined ? Number(raw.tax) || null : null,
    total,
    suggestedCategory: String(raw.suggestedCategory ?? "Groceries").trim() || "Groceries",
    items,
    aiProvider: provider,
    aiConfigured: true,
    rawJson,
  };
}

/** Parses an uploaded receipt image using Gemini or OpenAI Vision if configured. */
export async function parseReceiptWithAi(
  db: DbClient,
  imageBytes: Uint8Array,
  mimeType: string
): Promise<ParsedReceiptResult> {
  const geminiKey = process.env.GEMINI_API_KEY || (await getSetting(db, "gemini_api_key"));
  const geminiModel =
    process.env.GEMINI_MODEL || (await getSetting(db, "gemini_model")) || "gemini-2.5-flash";

  const openaiKey = process.env.OPENAI_API_KEY || (await getSetting(db, "openai_api_key"));
  const openaiBaseUrl =
    process.env.OPENAI_BASE_URL ||
    (await getSetting(db, "openai_base_url")) ||
    "https://api.openai.com/v1";
  const openaiModel =
    process.env.OPENAI_MODEL || (await getSetting(db, "openai_model")) || "gpt-4o-mini";

  const preferred =
    (await getSetting(db, "ai_provider")) || (geminiKey ? "gemini" : openaiKey ? "openai" : "");
  const base64 = Buffer.from(imageBytes).toString("base64");
  const today = new Date().toISOString().slice(0, 10);

  if (preferred === "gemini" && geminiKey) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        geminiModel
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: RECEIPT_PROMPT },
                { inline_data: { mime_type: mimeType, data: base64 } },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.1,
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini API returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      const jsonText = stripJsonFences(rawText);
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      return normalizeParsedPayload(parsed, "gemini", jsonText);
    } catch (err) {
      return {
        merchant: "",
        receiptDate: today,
        currency: "RON",
        subtotal: null,
        tax: null,
        total: 0,
        suggestedCategory: "Groceries",
        items: [],
        aiProvider: "manual",
        aiConfigured: true,
        warning: `AI parsing failed (${err instanceof Error ? err.message : "unknown error"}). Please fill or edit the receipt manually.`,
      };
    }
  }

  if ((preferred === "openai" || (!geminiKey && openaiKey)) && openaiKey) {
    try {
      const res = await fetch(`${openaiBaseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model: openaiModel,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: RECEIPT_PROMPT },
                {
                  type: "image_url",
                  image_url: { url: `data:${mimeType};base64,${base64}` },
                },
              ],
            },
          ],
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`OpenAI API returned ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawText = data.choices?.[0]?.message?.content ?? "";
      const jsonText = stripJsonFences(rawText);
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      return normalizeParsedPayload(parsed, "openai", jsonText);
    } catch (err) {
      return {
        merchant: "",
        receiptDate: today,
        currency: "RON",
        subtotal: null,
        tax: null,
        total: 0,
        suggestedCategory: "Groceries",
        items: [],
        aiProvider: "manual",
        aiConfigured: true,
        warning: `AI parsing failed (${err instanceof Error ? err.message : "unknown error"}). Please fill or edit the receipt manually.`,
      };
    }
  }

  return {
    merchant: "",
    receiptDate: today,
    currency: "RON",
    subtotal: null,
    tax: null,
    total: 0,
    suggestedCategory: "Groceries",
    items: [],
    aiProvider: "manual",
    aiConfigured: false,
    warning:
      "No AI Vision API key is configured yet. Add GEMINI_API_KEY or OPENAI_API_KEY in Settings (or .env) for automatic extraction, or enter the receipt items below.",
  };
}
