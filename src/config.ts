import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { AtsKind } from "./types.js";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CompanySchema = z.object({
  company: z.string().min(1),
  ats: z.enum([
    "greenhouse",
    "lever",
    "ashby",
    "workday",
    "amazon",
    "icims",
    "jobvite",
    "eightfold",
    "rippling",
    "wayfair",
    "apple",
    "html",
    "unknown",
  ]),
  slug: z.string().optional(),
  tenant: z.string().optional(),
  site: z.string().optional(),
  wd: z.string().optional(),
  baseUrl: z.string().optional(),
  extractor: z.string().optional(),
  tier: z.enum(["api", "best_effort", "unverified"]).default("api"),
  note: z.string().optional(),
});

export type CompanyConfig = z.infer<typeof CompanySchema>;

const CompaniesFileSchema = z.object({
  version: z.number(),
  companies: z.array(CompanySchema),
});

export function loadCompanies(path = resolve(ROOT, "config/companies.json")): CompanyConfig[] {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const parsed = CompaniesFileSchema.parse(raw);
  const seen = new Set<string>();
  for (const c of parsed.companies) {
    if (seen.has(c.company)) throw new Error(`Duplicate company in companies.json: ${c.company}`);
    seen.add(c.company);
    if (
      (c.ats === "greenhouse" || c.ats === "lever" || c.ats === "ashby" || c.ats === "jobvite" || c.ats === "eightfold") &&
      !c.slug
    ) {
      throw new Error(`${c.company}: ats=${c.ats} requires a slug`);
    }
    if (c.ats === "workday" && (!c.tenant || !c.site)) {
      throw new Error(`${c.company}: workday requires tenant + site`);
    }
    if (c.ats === "icims" && !c.baseUrl) {
      throw new Error(`${c.company}: icims requires baseUrl`);
    }
    if (c.ats === "html" && !c.extractor) {
      throw new Error(`${c.company}: html requires an extractor name`);
    }
  }
  return parsed.companies;
}

export function atsOf(c: CompanyConfig): AtsKind {
  return c.ats as AtsKind;
}

// ── Settings ────────────────────────────────────────────────────────────────

export interface Settings {
  alertTo: string;
  alertFrom: string;
  resendKey?: string;
  llm: {
    provider: "gemini" | "groq" | "openrouter" | "none";
    geminiKey?: string;
    groqKey?: string;
    openrouterKey?: string;
    triageModel: string;
    evalModel: string;
    openrouterModel: string;
    concurrency: number;
    minIntervalMs: number;
  };
  budgets: { maxLlmJobsPerRun: number; maxReplayJobs: number };
  behaviour: { dryRun: boolean; stateTtlDays: number; repostWindowDays: number; heartbeatDays: number };
}

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  return {
    alertTo: env.ALERT_TO ?? "",
    alertFrom: env.ALERT_FROM ?? "onboarding@resend.dev",
    resendKey: env.RESEND_API_KEY || undefined,
    llm: {
      provider: (env.LLM_PROVIDER as Settings["llm"]["provider"]) || "gemini",
      geminiKey: env.GOOGLE_GENERATIVE_AI_API_KEY || env.GEMINI_API_KEY || undefined,
      groqKey: env.GROQ_API_KEY || undefined,
      openrouterKey: env.OPENROUTER_API_KEY || undefined,
      triageModel: env.GEMINI_TRIAGE_MODEL || "gemini-2.5-flash-lite",
      evalModel: env.GEMINI_EVAL_MODEL || "gemini-2.5-flash",
      // OpenRouter's catalog rotates; check https://openrouter.ai/models if the
      // fallback stops working (a 404 "no provider serves this model" error).
      // Chosen from the free tier that does NOT ride Google's upstream, so a
      // Google-side outage doesn't throttle the fallback too.
      openrouterModel: env.OPENROUTER_MODEL || "nvidia/nemotron-3.5-lightning",
      concurrency: num(env.LLM_CONCURRENCY, 2),
      minIntervalMs: num(env.LLM_MIN_INTERVAL_MS, 6000),
    },
    budgets: {
      maxLlmJobsPerRun: num(env.MAX_LLM_JOBS_PER_RUN, 120),
      maxReplayJobs: num(env.MAX_REPLAY_JOBS, 60),
    },
    behaviour: {
      dryRun: env.DRY_RUN === "1",
      stateTtlDays: num(env.STATE_TTL_DAYS, 60),
      repostWindowDays: num(env.REPOST_WINDOW_DAYS, 30),
      heartbeatDays: num(env.HEARTBEAT_DAYS, 3),
    },
  };
}

/** Load .env when present. Node >= 20.12 exposes process.loadEnvFile. */
export function loadDotEnv(dir = ROOT): void {
  const file = resolve(dir, ".env");
  if (!existsSync(file)) return;
  try {
    process.loadEnvFile(file);
  } catch {
    /* older node: rely on real env vars */
  }
}
