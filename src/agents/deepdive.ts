import type { DeepDive, Job } from "../types.js";
import type { Llm } from "../llm/client.js";
import { DeepDiveBatchSchema } from "../llm/schemas.js";
import { DEEPDIVE_SYSTEM, deepDiveUserMessage } from "../llm/prompts.js";

export interface DeepDiveOptions {
  batchSize?: number;
  model?: string;
  onBatch?: (results: DeepDive[]) => void;
}

/**
 * Step 10. Verify the listing is real and enrich it (comp, team, posted date).
 * Page text is fetched deterministically by the orchestrator; this only reads it.
 */
export async function deepDiveJobs(
  llm: Llm | null,
  items: Array<{ job: Job; pageText: string }>,
  profileBrief: string,
  opts: DeepDiveOptions = {},
): Promise<DeepDive[]> {
  if (items.length === 0) return [];

  if (!llm) {
    return items.map(({ job }) => ({
      key: job.key,
      stillOpen: true,
      indiaEligible: job.isIndia === true ? "yes" : job.isRemote ? "unclear" : "unclear",
      notes: "not verified — no LLM configured",
    }));
  }

  const batchSize = opts.batchSize ?? 3;
  const out: DeepDive[] = [];

  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    try {
      const res = await llm.object(DeepDiveBatchSchema, {
        system: DEEPDIVE_SYSTEM,
        user: deepDiveUserMessage(profileBrief, batch),
        model: opts.model,
        maxValidationRetries: 1,
      });

      const byIndex = new Map(res.results.map((r) => [r.index, r]));
      const results: DeepDive[] = batch.map(({ job }, idx) => {
        const r = byIndex.get(idx);
        if (!r) {
          return { key: job.key, stillOpen: true, indiaEligible: "unclear" as const, notes: "not verified" };
        }
        return {
          key: job.key,
          stillOpen: r.stillOpen,
          ...(r.compBand ? { compBand: r.compBand } : {}),
          ...(r.team ? { team: r.team } : {}),
          ...(r.postedAt ? { postedAt: r.postedAt } : {}),
          indiaEligible: r.indiaEligible,
          ...(r.notes ? { notes: r.notes } : {}),
        };
      });
      out.push(...results);
      opts.onBatch?.(results);
    } catch (err) {
      const cause = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 160);
      const results: DeepDive[] = batch.map(({ job }) => ({
        key: job.key,
        stillOpen: true,
        indiaEligible: "unclear" as const,
        notes: `verification failed (${cause}) — treated as open`,
      }));
      out.push(...results);
      opts.onBatch?.(results);
    }
  }

  return out;
}
