import { z } from "zod";

/**
 * Minimal Zod -> JSON Schema for the subset this project uses.
 * Gemini accepts an OpenAPI-subset `responseSchema`, which is what makes the
 * structured output reliable instead of hoping the model emits valid JSON.
 */
export function toJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  return convert(schema);
}

function convert(schema: z.ZodTypeAny): Record<string, unknown> {
  const def = schema._def as { typeName: string; [k: string]: unknown };
  const description = schema.description ? { description: schema.description } : {};

  switch (def.typeName) {
    case "ZodObject": {
      const shape = (def.shape as () => Record<string, z.ZodTypeAny>)();
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = convert(value);
        if (!isOptional(value)) required.push(key);
      }
      return { type: "object", properties, required, ...description };
    }
    case "ZodArray":
      return { type: "array", items: convert(def.type as z.ZodTypeAny), ...description };
    case "ZodString":
      return { type: "string", ...description };
    case "ZodNumber":
      return { type: "number", ...description };
    case "ZodBoolean":
      return { type: "boolean", ...description };
    case "ZodEnum":
      return { type: "string", enum: def.values as string[], ...description };
    case "ZodLiteral":
      return { type: typeof def.value === "number" ? "number" : "string", enum: [def.value], ...description };
    case "ZodNullable": {
      const inner = convert(def.innerType as z.ZodTypeAny);
      return { ...inner, nullable: true, ...description };
    }
    case "ZodOptional":
    case "ZodDefault":
      return { ...convert(def.innerType as z.ZodTypeAny), ...description };
    case "ZodEffects":
      return { ...convert(def.schema as z.ZodTypeAny), ...description };
    case "ZodUnion": {
      const options = def.options as z.ZodTypeAny[];
      const literals = options.filter((o) => o._def.typeName === "ZodLiteral");
      if (literals.length === options.length) {
        return { type: "string", enum: literals.map((o) => (o._def as { value: unknown }).value), ...description };
      }
      return { anyOf: options.map(convert), ...description };
    }
    case "ZodRecord":
      return { type: "object", additionalProperties: convert(def.valueType as z.ZodTypeAny), ...description };
    default:
      return { type: "string", ...description };
  }
}

function isOptional(schema: z.ZodTypeAny): boolean {
  const name = schema._def.typeName;
  return name === "ZodOptional" || name === "ZodDefault";
}
