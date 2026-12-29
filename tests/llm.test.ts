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
    concurrency: 1,
    minIntervalMs: 0,
  };

  it("sends the caller's Gemini model override to Gemini", async () => {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const llm = new Llm(cfg, {
      sleep: async () => {},
      fetchImpl: async (input, init) => {
        seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }), { status: 200 });
      },
    });
    const out = await llm.object(z.object({ ok: z.boolean() }), { system: "s", user: "u", model: cfg.evalModel });
    expect(out).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toContain("/models/gemini-2.5-flash:generateContent");
  });

  it("uses the fallback provider's own model when Gemini fails", async () => {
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
    expect(seen).toHaveLength(2);
    expect(seen[1]!.url).toContain("api.groq.com");
    expect(seen[1]!.body.model).toBe("llama-3.3-70b-versatile");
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
