import type { Evaluation, Job, Verdict } from "../types.js";
import type { Llm } from "../llm/client.js";
import { EvaluationBatchSchema } from "../llm/schemas.js";
import { EVALUATE_SYSTEM, evaluateUserMessage } from "../llm/prompts.js";

export interface EvaluateOptions {
  batchSize?: number;
  model?: string;
  onBatch?: (results: Evaluation[]) => void;
}

/**
 * Step 9. The actual judgement: read the full JD, decide fit and required years.
 *
 * Fails open to `needs_review`, never to `no_match` — a failed evaluation
 * surfaces in the email's "needs a manual look" section.
 */
export async function evaluateJobs(
  llm: Llm | null,
  jobs: Job[],
  profileBrief: string,
  opts: EvaluateOptions = {},
): Promise<Evaluation[]> {
  if (jobs.length === 0) return [];

  if (!llm) return jobs.map((job) => heuristicEvaluation(job, "no LLM configured"));

  const batchSize = opts.batchSize ?? 5;
  const out: Evaluation[] = [];

  for (let i = 0; i < jobs.length; i += batchSize) {
    const batch = jobs.slice(i, i + batchSize);
    try {
      const res = await llm.object(EvaluationBatchSchema, {
        system: EVALUATE_SYSTEM,
        user: evaluateUserMessage(profileBrief, batch),
        model: opts.model,
        maxValidationRetries: 1,
      });

      const byIndex = new Map(res.results.map((r) => [r.index, r]));
      const results: Evaluation[] = batch.map((job, idx) => {
        const r = byIndex.get(idx);
        if (!r) {
          return {
            key: job.key,
            verdict: "needs_review" as Verdict,
            fitScore: 0,
            roleFamily: "unknown",
            minYearsRequired: null,
            yearsEvidence: "",
            seniority: "unclear" as const,
            locationFit: "unclear" as const,
            matchedSkills: [],
            gaps: [],
            reasoning: "model omitted this posting from its response",
            redFlags: ["evaluation incomplete"],
          };
        }
        return {
          key: job.key,
          verdict: r.verdict,
          fitScore: clampScore(r.fitScore),
          roleFamily: r.roleFamily,
          minYearsRequired: r.minYearsRequired,
          yearsEvidence: r.yearsEvidence ?? "",
          seniority: r.seniority,
          locationFit: r.locationFit,
          matchedSkills: r.matchedSkills ?? [],
          gaps: r.gaps ?? [],
          reasoning: r.reasoning,
          redFlags: r.redFlags ?? [],
        };
      });
      out.push(...results);
      opts.onBatch?.(results);
    } catch (err) {
      // Fail open — but keep the cause visible in the digest/audit so a
      // provider outage (429/503) is diagnosable from the email itself.
      const cause = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 160);
      const results: Evaluation[] = batch.map((job) =>
        heuristicEvaluation(job, `evaluation failed (${cause}) — needs a manual look`),
      );
      out.push(...results);
      opts.onBatch?.(results);
    }
  }

  return out;
}

function clampScore(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * Last-resort scorer used only when the LLM is unavailable. Deliberately
 * conservative: it never claims a strong match, and it always routes to review.
 */
export function heuristicEvaluation(job: Job, reason: string): Evaluation {
  const text = `${job.title} ${job.summary}`.toLowerCase();
  const roleHits = ["software engineer", "sde", "backend", "platform", "data engineer", "ai engineer", "member of technical"].filter((k) =>
    text.includes(k),
  ).length;

  return {
    key: job.key,
    verdict: "needs_review",
    fitScore: Math.min(45, 20 + roleHits * 5),
    roleFamily: "unknown",
    minYearsRequired: null,
    yearsEvidence: "",
    seniority: "unclear",
    locationFit: job.isIndia === true ? "india" : job.isRemote ? "global_remote" : "unclear",
    matchedSkills: [],
    gaps: [],
    reasoning: reason,
    redFlags: ["heuristic only — no LLM verdict"],
  };
}
