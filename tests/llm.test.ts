import { describe, expect, it } from "vitest";
import { z } from "zod";
import { extractJson } from "../src/llm/client.js";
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
