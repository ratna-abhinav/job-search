import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Settings } from "../src/config.js";
import { extractJson, Llm } from "../src/llm/client.js";
import { toJsonSchema } from "../src/llm/schema.js";
import { EvaluationBatchSchema, TriageBatchSchema } from "../src/llm/schemas.js";

describe("toJsonSchema", () => {
  it("converts objects, arrays, enums and nullables", () => {
    const schema = z.object({
      name: z.string(),
      score: z.number(),
      ok: z.boolean(),
      kind: z.enum(["a", "b"]),
      note: z.string().nullable(),
      optional: z.string().optional(),
      items: z.array(z.object({ id: z.number() })),
    });

    const json = toJsonSchema(schema) as Record<string, any>;
    expect(json.type).toBe("object");
    expect(json.properties.name).toEqual({ type: "string" });
    expect(json.properties.kind.enum).toEqual(["a", "b"]);
    expect(json.properties.note.nullable).toBe(true);
    expect(json.properties.items.type).toBe("array");
    expect(json.properties.items.items.type).toBe("object");
    expect(json.required).toEqual(["name", "score", "ok", "kind", "note", "items"]);
  });

  it("converts the real evaluation schema without throwing", () => {
    const json = toJsonSchema(EvaluationBatchSchema) as Record<string, any>;
    expect(json.type).toBe("object");
    expect(json.properties.results.type).toBe("array");
    const item = json.properties.results.items;
    expect(item.properties.verdict.enum).toContain("strong_match");
    expect(item.properties.minYearsRequired.nullable).toBe(true);
  });

  it("converts the triage schema", () => {
    const json = toJsonSchema(TriageBatchSchema) as Record<string, any>;
    expect(json.properties.results.items.properties.worthEvaluating.type).toBe("boolean");
  });
});

describe("Llm provider fallback", () => {
  const cfg: Settings["llm"] = {
    provider: "gemini",
    geminiKey: "g-key",
    groqKey: "q-key",
    openrouterKey: "o-key",
    triageModel: "gemini-2.5-flash-lite",
    evalModel: "gemini-2.5-flash",
    openrouterModel: "google/gemma-4-31b-it:free",
    concurrency: 1,
    minIntervalMs: 0,
  };

  const geminiOk = (text = '{"ok":true}') =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });

  it("sends the caller's Gemini model override to Gemini", async () => {
    const seen: string[] = [];
    const llm = new Llm(cfg, {
      sleep: async () => {},
      fetchImpl: async (input) => {
        seen.push(String(input));
        return geminiOk();
      },
    });
    const out = await llm.object(z.object({ ok: z.boolean() }), { system: "s", user: "u", model: cfg.evalModel });
    expect(out).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("/models/gemini-2.5-flash:generateContent");
  });

  it("retries a transient provider error on the same provider before falling back", async () => {
    const seen: string[] = [];
    const llm = new Llm(cfg, {
      sleep: async () => {},
      fetchImpl: async (input) => {
        seen.push(String(input));
        // First call: transient 503 "high demand"; second: success.
        return seen.length === 1 ? new Response("overloaded", { status: 503 }) : geminiOk();
      },
    });
    const out = await llm.object(z.object({ ok: z.boolean() }), { system: "s", user: "u", model: cfg.evalModel });
    expect(out).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
    expect(seen.every((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true);
  });

  it("retries a schema mismatch on the same provider with feedback", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const llm = new Llm(cfg, {
      sleep: async () => {},
      fetchImpl: async (input, init) => {
        seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        return seen.length === 1 ? geminiOk("not json at all") : geminiOk();
      },
    });
    const out = await llm.object(z.object({ ok: z.boolean() }), { system: "s", user: "u" });
    expect(out).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
    expect(seen.every((r) => r.url.includes("generativelanguage.googleapis.com"))).toBe(true);
    expect(JSON.stringify(seen[1]!.body.contents)).toContain("Your previous response was invalid");
  });

  it("uses the fallback provider's own model when its provider keeps failing", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const llm = new Llm(cfg, {
      sleep: async () => {},
      fetchImpl: async (input, init) => {
        seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        if (String(input).includes("generativelanguage.googleapis.com")) {
          return new Response("overloaded", { status: 503 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
      },
    });
    const out = await llm.object(z.object({ ok: z.boolean() }), { system: "s", user: "u", model: cfg.triageModel });
    expect(out).toEqual({ ok: true });
    // Gemini is tried twice (per-provider retry), then Groq rescues the call.
    expect(seen).toHaveLength(3);
    expect(seen.slice(0, 2).every((r) => r.url.includes("generativelanguage.googleapis.com"))).toBe(true);
    expect(seen[2]!.url).toContain("api.groq.com");
    expect(seen[2]!.body.model).toBe("llama-3.3-70b-versatile");
  });

  it("sends the configured OpenRouter model, not the Gemini model", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const llm = new Llm(
      { ...cfg, geminiKey: undefined, groqKey: undefined, provider: "openrouter" },
      {
        sleep: async () => {},
        fetchImpl: async (input, init) => {
          seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
          return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
        },
      },
    );
    const out = await llm.object(z.object({ ok: z.boolean() }), { system: "s", user: "u", model: cfg.evalModel });
    expect(out).toEqual({ ok: true });
    expect(seen[0]!.body.model).toBe("google/gemma-4-31b-it:free");
  });
});

describe("extractJson", () => {
  it("parses plain json", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("parses fenced json", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("parses json embedded in prose", () => {
    expect(extractJson('Here you go:\n{"a": [1,2]}\nHope that helps')).toEqual({ a: [1, 2] });
  });

  it("returns undefined for junk", () => {
    expect(extractJson("no json here")).toBeUndefined();
  });
});
