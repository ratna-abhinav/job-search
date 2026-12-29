import type { Job, TriageResult } from "../types.js";
import type { Llm } from "../llm/client.js";
import { TriageBatchSchema } from "../llm/schemas.js";
import { TRIAGE_SYSTEM, triageUserMessage } from "../llm/prompts.js";

export interface TriageOptions {
  batchSize?: number;
  model?: string;
  onBatch?: (results: TriageResult[]) => void;
}

/**
 * Step 7. Cheap pass over the excerpt: "is this worth a full read?"
 *
 * Fails OPEN: if the model errors or returns a partial list, the affected
 * postings are promoted to evaluation. Nothing is ever dropped here.
 */
export async function triageJobs(
  llm: Llm | null,
  jobs: Job[],
  profileBrief: string,
  opts: TriageOptions = {},
): Promise<TriageResult[]> {
  if (jobs.length === 0) return [];

  if (!llm) {
    return jobs.map((job) => ({
      key: job.key,
      worthEvaluating: true,
      reason: "no LLM configured — promoted to evaluation",
      confidence: 0,
    }));
  }

  const batchSize = opts.batchSize ?? 8;
  const out: TriageResult[] = [];

  for (let i = 0; i < jobs.length; i += batchSize) {
    const batch = jobs.slice(i, i + batchSize);
    try {
      const res = await llm.object(TriageBatchSchema, {
        system: TRIAGE_SYSTEM,
        user: triageUserMessage(profileBrief, batch),
        model: opts.model,
        maxValidationRetries: 1,
      });

      const byIndex = new Map(res.results.map((r) => [r.index, r]));
      const results: TriageResult[] = batch.map((job, idx) => {
        const r = byIndex.get(idx);
        return {
          key: job.key,
          worthEvaluating: r?.worthEvaluating ?? true,
          reason: r?.reason ?? "missing from model output — promoted",
          confidence: r?.confidence ?? 0,
        };
      });
      out.push(...results);
      opts.onBatch?.(results);
    } catch (err) {
      // Fail open: a broken triage must not cost the candidate a role.
      const cause = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 160);
      const results: TriageResult[] = batch.map((job) => ({
        key: job.key,
        worthEvaluating: true,
        reason: `triage failed (${cause}) — promoted to evaluation`,
        confidence: 0,
      }));
      out.push(...results);
      opts.onBatch?.(results);
    }
  }

  return out;
}
