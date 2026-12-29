import { z } from "zod";

export const TriageBatchSchema = z.object({
  results: z.array(
    z.object({
      index: z.number().int().describe("0-based index of the posting in the input list"),
      worthEvaluating: z.boolean().describe("true if this posting deserves a full read"),
      reason: z.string().describe("one short sentence explaining the decision"),
      confidence: z.number().min(0).max(1),
    }),
  ),
});

export type TriageBatch = z.infer<typeof TriageBatchSchema>;

export const EvaluationBatchSchema = z.object({
  results: z.array(
    z.object({
      index: z.number().int().describe("0-based index of the posting in the input list"),
      verdict: z.enum(["strong_match", "match", "stretch", "no_match", "needs_review"]),
      fitScore: z.number().int().min(0).max(100).describe("overall fit for this specific candidate"),
      roleFamily: z.string().describe("SDE, MTS, Forward Deployed Engineer, AI Engineer, Backend, Data/Platform, or other"),
      minYearsRequired: z
        .number()
        .nullable()
        .describe("minimum years of experience stated in the posting; null if the posting does not state one"),
      yearsEvidence: z
        .string()
        .describe("verbatim quote from the posting that states the experience requirement; empty string if none"),
      seniority: z.enum(["entry", "mid", "senior", "staff", "unclear"]),
      locationFit: z.enum([
        "india",
        "remote_india",
        "global_remote",
        "relocation_required",
        "not_eligible",
        "unclear",
      ]),
      matchedSkills: z.array(z.string()).describe("candidate skills that the posting explicitly asks for"),
      gaps: z.array(z.string()).describe("requirements the candidate does not clearly meet"),
      reasoning: z.string().describe("2-3 sentences, specific to this posting"),
      redFlags: z.array(z.string()).describe("e.g. requires 5+ years, US work authorization, on-call 24/7"),
    }),
  ),
});

export type EvaluationBatch = z.infer<typeof EvaluationBatchSchema>;

export const DeepDiveBatchSchema = z.object({
  results: z.array(
    z.object({
      index: z.number().int().describe("0-based index of the posting in the input list"),
      stillOpen: z.boolean().describe("false if the page shows the role is closed or no longer accepting applications"),
      compBand: z.string().nullable().describe("compensation range if stated, else null"),
      team: z.string().nullable().describe("team or org if stated, else null"),
      postedAt: z.string().nullable().describe("posting date as written on the page, else null"),
      indiaEligible: z.enum(["yes", "no", "unclear"]).describe("whether the role can be done from India"),
      notes: z.string().nullable(),
    }),
  ),
});

export type DeepDiveBatch = z.infer<typeof DeepDiveBatchSchema>;
