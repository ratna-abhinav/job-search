import type { z } from "zod";
import type { Settings } from "../config.js";
import { toJsonSchema } from "./schema.js";

/**
 * Provider-agnostic structured-output client.
 *
 * Deliberately dependency-free: Gemini's REST API and the OpenAI-compatible
 * chat-completions shape cover Gemini, Groq, OpenRouter and OpenAI, so the
 * whole app stays portable and cheap to run.
 */

export interface LlmUsage {
  calls: number;
  tokensIn: number;
  tokensOut: number;
  failures: number;
}

export interface LlmCallOptions {
  system: string;
  user: string;
  model?: string;
  temperature?: number;
  /** Validation retries after a bad response (not network retries). */
  maxValidationRetries?: number;
}

export interface LlmClientOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  log?: (msg: string, meta?: unknown) => void;
  /** Minimum spacing between request starts, to respect free-tier RPM caps. */
  minIntervalMs?: number;
  concurrency?: number;
}

type Provider = "gemini" | "groq" | "openrouter";

interface ProviderConfig {
  name: Provider;
  key: string;
  model: string;
  call: (args: { system: string; user: string; model: string; schema: z.ZodTypeAny; temperature: number }) => Promise<{ text: string; tokensIn: number; tokensOut: number }>;
}

export class Llm {
  readonly usage: LlmUsage = { calls: 0, tokensIn: 0, tokensOut: 0, failures: 0 };
  private readonly providers: ProviderConfig[];
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (msg: string, meta?: unknown) => void;
  private readonly minIntervalMs: number;
  private nextSlot = 0;
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly maxConcurrent: number;

  constructor(cfg: Settings["llm"], opts: LlmClientOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = opts.log ?? (() => {});
    this.minIntervalMs = opts.minIntervalMs ?? cfg.minIntervalMs;
    this.maxConcurrent = Math.max(1, opts.concurrency ?? cfg.concurrency);
    this.providers = buildProviders(cfg, this.fetchImpl);
    if (this.providers.length === 0) {
      throw new Error(
        "No LLM provider configured. Set GOOGLE_GENERATIVE_AI_API_KEY (or GROQ_API_KEY / OPENROUTER_API_KEY) in .env",
      );
    }
  }

  get available(): boolean {
    return this.providers.length > 0;
  }

  async object<T>(schema: z.ZodType<T>, opts: LlmCallOptions): Promise<T> {
    const retries = opts.maxValidationRetries ?? 1;
    let lastError: unknown;

    // Providers are tried in order. Each gets `retries + 1` attempts so that a
    // transient provider error (Gemini free-tier 429/503 "high demand") is
    // retried on the SAME provider before falling through — a 503 spike is
    // far more likely to clear in a few seconds than a schema-mismatch is to
    // be fixed by a different provider.
    for (const provider of this.providers) {
      // Per-call models are Gemini model names (GEMINI_TRIAGE_MODEL /
      // GEMINI_EVAL_MODEL). A fallback provider must use its own model, or the
      // request fails with "model not found" on the very provider that was
      // supposed to rescue the call.
      const model = provider.name === "gemini" ? (opts.model ?? provider.model) : provider.model;
      let user = opts.user;

      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          await this.acquire();
          const started = Date.now();
          const { text, tokensIn, tokensOut } = await provider.call({
            system: opts.system,
            user,
            model,
            schema,
            temperature: opts.temperature ?? 0,
          });
          this.usage.calls++;
          this.usage.tokensIn += tokensIn;
          this.usage.tokensOut += tokensOut;
          this.log(`llm ${provider.name}/${model} ok`, { ms: Date.now() - started, tokensIn, tokensOut });

          const parsed = schema.safeParse(extractJson(text));
          if (parsed.success) return parsed.data;

          lastError = parsed.error;
          this.usage.failures++;
          this.log(`llm schema mismatch (${provider.name}, attempt ${attempt + 1}): ${parsed.error.issues[0]?.message ?? "invalid"}`);
          user = `${user}\n\nYour previous response was invalid: ${JSON.stringify(parsed.error.issues.slice(0, 4))}. Return JSON that matches the schema exactly.`;
        } catch (err) {
          lastError = err;
          this.usage.failures++;
          this.log(`llm provider error (${provider.name}/${model}, attempt ${attempt + 1}): ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          this.release();
        }
      }
    }

    throw new Error(`LLM call failed after trying ${this.providers.length} provider(s): ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }

  private async acquire(): Promise<void> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;

    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.minIntervalMs;
    if (slot > now) await this.sleep(slot - now);
  }

  private release(): void {
    this.active--;
    const next = this.waiters.shift();
    if (next) next();
  }
}

function buildProviders(cfg: Settings["llm"], fetchImpl: typeof fetch): ProviderConfig[] {
  const out: ProviderConfig[] = [];
  if (cfg.geminiKey) out.push(geminiProvider(cfg.geminiKey, cfg.triageModel, fetchImpl));
  if (cfg.groqKey) out.push(openAiCompatible("groq", cfg.groqKey, "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", fetchImpl));
  if (cfg.openrouterKey) {
    out.push(openAiCompatible("openrouter", cfg.openrouterKey, "https://openrouter.ai/api/v1", cfg.openrouterModel, fetchImpl));
  }
  // Prefer the configured provider first.
  const preferred = cfg.provider;
  return out.sort((a, b) => (a.name === preferred ? -1 : b.name === preferred ? 1 : 0));
}

function geminiProvider(key: string, defaultModel: string, fetchImpl: typeof fetch): ProviderConfig {
  return {
    name: "gemini",
    key,
    model: defaultModel,
    async call({ system, user, model, schema, temperature }) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: {
            temperature,
            responseMimeType: "application/json",
            responseSchema: toJsonSchema(schema),
            maxOutputTokens: 4096,
          },
        }),
        signal: AbortSignal.timeout(120_000),
      });

      const body = await res.text();
      if (!res.ok) throw new Error(`gemini HTTP ${res.status}: ${body.slice(0, 300)}`);

      const json = JSON.parse(body) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      if (!text) throw new Error("gemini returned no text (possibly blocked by safety filters)");
      return {
        text,
        tokensIn: json.usageMetadata?.promptTokenCount ?? 0,
        tokensOut: json.usageMetadata?.candidatesTokenCount ?? 0,
      };
    },
  };
}

function openAiCompatible(
  name: Provider,
  key: string,
  baseUrl: string,
  defaultModel: string,
  fetchImpl: typeof fetch,
): ProviderConfig {
  return {
    name,
    key,
    model: defaultModel,
    async call({ system, user, model, schema, temperature }) {
      const res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          temperature,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: `${system}\n\nRespond with JSON only, matching this schema:\n${JSON.stringify(toJsonSchema(schema))}`,
            },
            { role: "user", content: user },
          ],
        }),
        signal: AbortSignal.timeout(120_000),
      });

      const body = await res.text();
      if (!res.ok) throw new Error(`${name} HTTP ${res.status}: ${body.slice(0, 300)}`);

      const json = JSON.parse(body) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = json.choices?.[0]?.message?.content ?? "";
      if (!text) throw new Error(`${name} returned no text`);
      return { text, tokensIn: json.usage?.prompt_tokens ?? 0, tokensOut: json.usage?.completion_tokens ?? 0 };
    },
  };
}

/** Models sometimes wrap JSON in prose or fences despite instructions. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.search(/[[{]/);
    if (start === -1) return undefined;
    const open = candidate[start];
    const close = open === "{" ? "}" : "]";
    const end = candidate.lastIndexOf(close);
    if (end <= start) return undefined;
    try {
      return JSON.parse(candidate.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}
