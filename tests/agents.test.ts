import { describe, expect, it } from "vitest";
import type { Llm } from "../src/llm/client.js";
import { triageJobs } from "../src/agents/triage.js";
import { evaluateJobs, heuristicEvaluation } from "../src/agents/evaluate.js";
import { deepDiveJobs } from "../src/agents/deepdive.js";
import type { Job } from "../src/types.js";

function job(i: number, over: Partial<Job> = {}): Job {
  return {
    key: `c:gh:${i}`,
    company: "Stripe",
    ats: "greenhouse",
    atsId: String(i),
    title: `Software Engineer ${i}`,
    titleNorm: `software engineer ${i}`,
    locationRaw: "Hyderabad, India",
    city: "Hyderabad",
    isIndia: true,
    isRemote: false,
    url: `https://x/${i}`,
    summary: "We need 2+ years of backend experience.",
    contentHash: `h${i}`,
    softKey: `stripe|software engineer ${i}|hyderabad`,
    fetchedAt: "2026-11-28T00:00:00.000Z",
    jdText: "We need 2+ years of backend experience.",
    ...over,
  };
}

/** Minimal duck-typed Llm that records calls. */
function fakeLlm(responder: (call: number) => unknown): { llm: Llm; calls: () => number } {
  let calls = 0;
  const llm = {
    async object() {
      calls++;
      return responder(calls);
    },
  } as unknown as Llm;
  return { llm, calls: () => calls };
}

const brief = "# Candidate\nName: Test\nFull-time experience: 1.3 years";

describe("triageJobs", () => {
  it("batches 8 per call and maps by index", async () => {
    const { llm, calls } = fakeLlm((n) => ({
      results: Array.from({ length: 8 }, (_, i) => ({
        index: i,
        worthEvaluating: n === 1 ? i < 4 : true,
        reason: `r${i}`,
        confidence: 0.8,
      })),
    }));

    const jobs = Array.from({ length: 16 }, (_, i) => job(i));
    const out = await triageJobs(llm, jobs, brief);

    expect(calls()).toBe(2);
    expect(out).toHaveLength(16);
    expect(out[0]!.worthEvaluating).toBe(true);
    expect(out[5]!.worthEvaluating).toBe(false);
    expect(out[8]!.worthEvaluating).toBe(true);
  });

  it("promotes postings the model omitted", async () => {
    const { llm } = fakeLlm(() => ({ results: [{ index: 0, worthEvaluating: false, reason: "sales", confidence: 0.9 }] }));
    const out = await triageJobs(llm, [job(0), job(1)], brief);
    expect(out[0]!.worthEvaluating).toBe(false);
    expect(out[1]!.worthEvaluating).toBe(true);
    expect(out[1]!.reason).toContain("missing");
  });

  it("fails open when the model errors", async () => {
    const { llm } = fakeLlm(() => {
      throw new Error("429");
    });
    const out = await triageJobs(llm, [job(0), job(1)], brief);
    expect(out.every((r) => r.worthEvaluating)).toBe(true);
  });

  it("works with no LLM at all", async () => {
    const out = await triageJobs(null, [job(0)], brief);
    expect(out[0]!.worthEvaluating).toBe(true);
  });
});

describe("evaluateJobs", () => {
  const baseResult = {
    index: 0,
    verdict: "match",
    fitScore: 72,
    roleFamily: "SDE",
    minYearsRequired: 2,
    yearsEvidence: "2+ years of experience",
    seniority: "mid",
    locationFit: "india",
    matchedSkills: ["Java"],
    gaps: [],
    reasoning: "Good fit.",
    redFlags: [],
  };

  it("batches 5 per call", async () => {
    const { llm, calls } = fakeLlm(() => ({ results: [baseResult] }));
    await evaluateJobs(llm, Array.from({ length: 11 }, (_, i) => job(i)), brief);
    expect(calls()).toBe(3);
  });

  it("clamps out-of-range scores", async () => {
    const { llm } = fakeLlm(() => ({ results: [{ ...baseResult, fitScore: 250 }] }));
    const out = await evaluateJobs(llm, [job(0)], brief);
    expect(out[0]!.fitScore).toBe(100);
  });

  it("routes omitted postings to needs_review, never no_match", async () => {
    const { llm } = fakeLlm(() => ({ results: [] }));
    const out = await evaluateJobs(llm, [job(0), job(1)], brief);
    expect(out.every((e) => e.verdict === "needs_review")).toBe(true);
  });

  it("routes failures to needs_review", async () => {
    const { llm } = fakeLlm(() => {
      throw new Error("boom");
    });
    const out = await evaluateJobs(llm, [job(0)], brief);
    expect(out[0]!.verdict).toBe("needs_review");
    expect(out[0]!.reasoning).toContain("manual look");
  });

  it("keeps the years evidence quote", async () => {
    const { llm } = fakeLlm(() => ({ results: [baseResult] }));
    const out = await evaluateJobs(llm, [job(0)], brief);
    expect(out[0]!.yearsEvidence).toBe("2+ years of experience");
    expect(out[0]!.minYearsRequired).toBe(2);
  });
});

describe("deepDiveJobs", () => {
  it("batches 3 per call and keeps verification failures open", async () => {
    const { llm, calls } = fakeLlm(() => ({
      results: [
        { index: 0, stillOpen: false, compBand: null, team: null, postedAt: null, indiaEligible: "yes", notes: null },
      ],
    }));
    const items = Array.from({ length: 4 }, (_, i) => ({ job: job(i), pageText: "page" }));
    const out = await deepDiveJobs(llm, items, brief);

    expect(calls()).toBe(2);
    expect(out[0]!.stillOpen).toBe(false);
    expect(out[1]!.stillOpen).toBe(true);
    expect(out[1]!.notes).toContain("not verified");
  });
});

describe("heuristicEvaluation", () => {
  it("never claims a strong match", () => {
    const e = heuristicEvaluation(job(0), "no llm");
    expect(e.verdict).toBe("needs_review");
    expect(e.fitScore).toBeLessThanOrEqual(45);
    expect(e.redFlags.join(" ")).toContain("heuristic");
  });
});
